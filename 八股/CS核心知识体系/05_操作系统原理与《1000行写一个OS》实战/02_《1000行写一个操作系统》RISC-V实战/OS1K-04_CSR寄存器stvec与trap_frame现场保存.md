---
id: OS1K-04
title: CSR 寄存器、stvec 与 trap_frame 现场保存
aliases:
  - OS1K-04
  - RISC-V异常处理
  - stvec与trap_frame
module: 05_操作系统原理与《1000行写一个OS》实战/02_《1000行写一个操作系统》RISC-V实战
source_books:
  - "《Operating System in 1,000 Lines》Ch.7 Exception"
  - "《The RISC-V Privileged Architecture》Ch.4 Supervisor-Level ISA"
prerequisites:
  - "[[OS-01_受限直接执行用户态与内核态切换]]"
  - "[[OS1K-03_SBI串口手写printf与PANIC宏]]"
status: todo
estimated_minutes: 40
tags:
  - OS1K
  - CSR
  - stvec
  - sscratch
  - trap_frame
  - 异常处理
---

# OS1K-04：CSR 寄存器、stvec 与 trap_frame 现场保存

> [!abstract] 🧭 本课定位
> 学完本课，你将为内核装上“黑匣子与防弹衣”——注册 `stvec` 异常向量入口，写出 `kernel_entry` 裸汇编垫片把全部 31 个通用寄存器无损拍进 `trap_frame`，并用 `llvm-addr2line` 精确定位异常案发行号。
> - **上一课**：[[OS1K-03_SBI串口手写printf与PANIC宏]] ｜ **下一课**：[[OS1K-05_物理页分配器与Sv32两级页表映射]]
> - **跨学科联动**：[[OS-01_受限直接执行用户态与内核态切换]] | [[OS1K-08_ecall系统调用分发与sepc加4铁律]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

当程序运行到一半突然遇到非法指令、缺页异常或者 `ecall` 系统调用时，CPU 硬件的职责非常克制：它只记录“出事指令在哪里、出什么事了”，然后立刻把 `PC` 强行扭转到内核注册好的 `stvec` 地址。

在这个瞬间，开发者最容易踩中三个致命误区：

1. **误以为硬件会自动保存寄存器**：RISC-V 硬件**不会保存任何通用寄存器**！如果内核处理函数动用了 `t0` 或 `a0`，原来正在运行的代码里的计算中间值就会被永久覆盖。
2. **直接把 `stvec` 指向普通 C 函数**：普通 C 函数一进来，编译器就会自动插入序言指令去改写 `sp` 和栈内存，案发现场的原始寄存器瞬间面目全非。
3. **只保存部分寄存器**：函数调用可以靠约定只保存 `s0~s11`，但异常可以在**任意两条指令之间突然降临**，被打断的代码完全不知情，它的 `t0~t6` 和 `a0~a7` 里正装着关键数据，必须全部 31 个一个不落地救下来。

因此，本课用一段**纯裸汇编垫片 `kernel_entry`** 充当“时间胶囊”，原封不动把 31 个寄存器拍进内核栈上的 `struct trap_frame`，再交给 C 函数 `handle_trap()` 从容诊断。

> [!summary] ⚡ 核心结论
> 1. **硬件 4 连击**：陷入 S-Mode 异常时，CPU 自动写入 `sepc`（出错 PC）、`scause`（原因码）、`stval`（附加诊断值）、`sstatus.SPP`（原特权级）并关中断 `sstatus.SIE=0`，随后跳入 `stvec`。
> 2. **软件 31 寄存器快照（`trap_frame`）**：硬件不存通用寄存器！必须在 `kernel_entry` 开辟 `31 × 4 = 124` 字节栈帧全部 `sw` 压栈，再把帧指针放进 `a0` 传给 `handle_trap(f)`。
> 3. **`sscratch` 零损耗换栈**：在用户态引入后，用 `csrrw sp, sscratch, sp` 单指令原子交换切到安全内核栈，防止恶意用户 `sp` 砸毁内核。
> 4. **`stvec` 4 字节对齐铁律**：`stvec` 最低 2 位是模式位（`00` = Direct 直接模式），因此 `kernel_entry` 必须同时加 `naked` 和 `aligned(4)`。

---

## 二、核心原理分步讲透

### 2.1 异常陷入与 `sret` 返回全链路

```mermaid
flowchart TD
    TRIG["1. 异常触发 (非法指令 / 缺页 / ecall)"] --> HW["2. 硬件自动动作:<br/>写 sepc, scause, stval<br/>置 sstatus.SPP 并关 SIE 中断<br/>PC 跳转至 stvec"]
    HW --> ASM1["3. kernel_entry 汇编入口:<br/>暂存原始 sp 到 sscratch<br/>addi sp, sp, -124<br/>sw 保存全部 31 个通用寄存器"]
    ASM1 --> C["4. 调用 handle_trap(sp):<br/>读取 CSR 诊断或处理系统调用"]
    C --> ASM2["5. 汇编恢复路径:<br/>lw 逆序还原前 30 个寄存器<br/>最后一条 lw 还原 sp<br/>sret 跳回 sepc 并还原特权级"]
```

当 `handle_trap()` 读取 `scause` 时，最高位 `bit 31 == 0` 代表同步异常，常见编码如下：

| `scause` 值 | 异常名称 | 典型触发场景 |
| :--- | :--- | :--- |
| `0x00000002` | Illegal instruction | 执行 `unimp`（`0x00000000`），或低特权级越权读写高特权级 CSR |
| `0x00000008` | Environment call from U-mode | 用户程序执行 `ecall` 发起系统调用 |
| `0x0000000c` | Instruction page fault | 取指地址未映射到物理页，或页表项无 `X` 可执行权限 |
| `0x0000000d` | Load page fault | 读数据地址未映射，或页表项无 `R` 可读权限 |
| `0x0000000f` | Store/AMO page fault | 写数据地址未映射，或页表项无 `W` 可写权限 |

### 2.2 模块一：CSR 读写宏（`READ_CSR` 与 `WRITE_CSR`）

CSR（Control and Status Register）不能用普通内存地址指针去读写，必须使用特权指令 `csrr` 和 `csrw`。我们用两个宏把它们包装成类似 C 函数的调用方式：

```c
#define READ_CSR(reg)                                            \
    ({                                                           \
        uint32_t __tmp;                                          \
        __asm__ __volatile__("csrr %0, " #reg : "=r"(__tmp));    \
        __tmp;                                                   \
    })

#define WRITE_CSR(reg, value)                                    \
    do {                                                         \
        uint32_t __tmp = (value);                                \
        __asm__ __volatile__("csrw " #reg ", %0" ::"r"(__tmp));  \
    } while (0)
```

- **`#reg` 字符串化拼接**：`#` 运算符会把传入的标识符（如 `scause`）自动变成字符串 `"scause"`，与前面拼成 `"csrr %0, scause"`。
- **`({ ... __tmp; })` 语句表达式**：这是 Clang/GCC 支持的 GNU C 扩展，代码块最后一行表达式的值会作为整个宏的返回值，于是我们可以直接写 `uint32_t scause = READ_CSR(scause);`。

### 2.3 模块二：`struct trap_frame` 与 124 字节精确布局

汇编代码在栈上压入 31 个 32 位寄存器（`x0` 恒为 0 不需要保存），总共占用 `31 × 4 = 124` 字节。C 端必须定义字段顺序和偏移量 **100% 咬合** 的结构体来读取它们：

```c
struct trap_frame {
    uint32_t ra, gp, tp;                                      // 偏移 0, 4, 8
    uint32_t t0, t1, t2, t3, t4, t5, t6;                      // 偏移 12 .. 36
    uint32_t a0, a1, a2, a3, a4, a5, a6, a7;                  // 偏移 40 .. 68
    uint32_t s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11;// 偏移 72 .. 116
    uint32_t sp;                                              // 偏移 120 (4 * 30)
} __attribute__((packed));
```

- **为什么必须加 `__attribute__((packed))`？** 禁止编译器在结构体字段之间插入任何对齐填充字节（Padding），死死保证 `f->t0` 就在 `sp + 12`、`f->sp` 就在 `sp + 120`。

### 2.4 模块三：`kernel_entry` 汇编垫片与 `sscratch` 枢纽

为了看清核心机理，我们把 `kernel_entry` 拆成**保存现场**与**恢复现场**两段来读（完整 31 条 `sw`/`lw` 见第 3 节）：

```c
__attribute__((naked))
__attribute__((aligned(4)))
void kernel_entry(void) {
    __asm__ __volatile__(
        "csrw sscratch, sp\n"     // 1. 先把案发时的原始 sp 暂存进 sscratch
        "addi sp, sp, -4 * 31\n"  // 2. 在栈上向下开辟 124 字节 trap_frame
        "sw ra,  4 * 0(sp)\n"     // 3. 依次把 ra..s11 共 30 个寄存器压栈
        /* ... 中间省略 gp, tp, t0..t6, a0..a7, s0..s11 共 29 条 sw ... */
        "csrr a0, sscratch\n"     // 4. 此时 a0 已安全压栈，放心借用 a0 中转原始 sp
        "sw a0,  4 * 30(sp)\n"    // 5. 把原始 sp 存入偏移 120 字节处 (f->sp)
        "mv a0, sp\n"             // 6. 将 trap_frame 首地址作为第 1 个参数传给 C 函数
        "call handle_trap\n"      // 7. 跳入 C 语言异常处理中心
        /* ... 恢复阶段：依次 lw 还原 ra..s11 共 30 个寄存器 ... */
        "lw sp,  4 * 30(sp)\n"    // 8. 必须放最后一条！前面所有 lw 都依赖当前 sp 寻址
        "sret\n"                  // 9. 硬件跳回 sepc 并恢复特权级与 SIE 中断开关
    );
}
```

这里有三个**死都不能改**的设计细节：
1. **为什么必须加 `__attribute__((aligned(4)))`？** `stvec` 寄存器的最低 2 位 `[1:0]` 用于编码异常向量模式（`00` = Direct 直接跳到入口地址，`01` = Vectored 向量表）。如果开启了压缩指令集（RVC），函数地址可能是 2 字节对齐（末尾为 `2` 或 `6`），写进 `stvec` 会导致模式位错乱或硬件截断低位跳偏！
2. **为什么要绕一圈借 `a0` 保存 `sp`？** RISC-V 的 `sw` 指令只能把通用寄存器写入内存，不能直接把 `sscratch`（CSR）写入内存；而且保存期间不能随便破坏其他寄存器，所以先等 `a0` 自己入栈保命后，再借 `a0` 把 `sscratch` 里的原始 `sp` 写进 `4 * 30(sp)`。
3. **为什么 `lw sp, 4 * 30(sp)` 必须放在 `sret` 前最后一条？** 因为前面 30 条 `lw` 全都以当前内核栈的 `sp` 作为基址计算 `4 * N(sp)`！如果提前把 `sp` 恢复成陷入前的旧栈指针，后面所有 `lw` 都会跑去旧栈读垃圾数据。

### 2.5 模块四：`handle_trap` 与 `unimp` 指纹验证

```c
void handle_trap(struct trap_frame *f) {
    uint32_t scause  = READ_CSR(scause);
    uint32_t stval   = READ_CSR(stval);
    uint32_t user_pc = READ_CSR(sepc);

    printf("Trap captured! saved f->t0=0x%x, saved f->sp=0x%x\n", f->t0, f->sp);
    PANIC("unexpected trap scause=%x, stval=%x, sepc=%x", scause, stval, user_pc);
}
```

在 `kernel_main()` 里，我们先用 `WRITE_CSR(stvec, (uint32_t)kernel_entry);` 注册好异常入口，然后故意用内联汇编把魔数 `0x12345678` 放进 `t0` 寄存器并执行一条非法指令 `unimp`（机器码全 `0`）。如果 `handle_trap` 打印出的 `f->t0` 精确等于 `0x12345678`，就铁证如山地证明我们的现场保存毫无损耗！

> [!note]- 🔎 进阶拓展：执行 `unimp` 时的硬件微步骤与浮点扩展边界
> - **硬件微步骤**：CPU 译码器遇到 `0x00000000`（`unimp`）时立即抑制寄存器写回，在单周期内原子更新：`sepc = unimp 地址`、`scause = 2`、`stval = 0`、`sstatus.SPP = 1`（原为 S-Mode）、`sstatus.SIE = 0`（硬件自动关中断，防止在 `kernel_entry` 还没保存完时又被嵌套中断砸烂现场），随后将 `PC` 置为 `stvec`。
> - **浮点/矢量扩展边界**：本课针对整数核（RV32I/IMAC）；若在 OS 中启用硬件浮点单元（RV32F/D），则需要在进程切换和异常中结合 `sstatus.FS` 脏位懒保存（Lazy Save）`f0~f31` 与 `fcsr`。

---

## 三、动手实践：分步拆解与可运行实验

### 3.1 完整可运行源码（拼装版）

本实验包含 `kernel.ld` 和自包含内核 `kernel_trap.c`。

**1. 链接脚本 `kernel.ld`**：

```ld
ENTRY(boot)

SECTIONS {
    . = 0x80200000;
    __kernel_base = .;

    .text : {
        KEEP(*(.text.boot));
        *(.text .text.*);
    }

    .rodata : ALIGN(4) { *(.rodata .rodata.*); }
    .data   : ALIGN(4) { *(.data .data.*); }

    .bss : ALIGN(4) {
        __bss = .;
        *(.bss .bss.* .sbss .sbss.*);
        __bss_end = .;
    }

    . = ALIGN(4);
    . += 128 * 1024;
    __stack_top = .;

    . = ALIGN(4096);
    __free_ram = .;
    . += 64 * 1024 * 1024;
    __free_ram_end = .;
}
```

**2. 异常捕获与现场验证内核 `kernel_trap.c`**：

```c
typedef unsigned char uint8_t;
typedef unsigned int  uint32_t;
typedef uint32_t      size_t;

#define va_list  __builtin_va_list
#define va_start __builtin_va_start
#define va_end   __builtin_va_end
#define va_arg   __builtin_va_arg

extern char __bss[], __bss_end[], __stack_top[];

#define READ_CSR(reg)                                            \
    ({                                                           \
        uint32_t __tmp;                                          \
        __asm__ __volatile__("csrr %0, " #reg : "=r"(__tmp));    \
        __tmp;                                                   \
    })

#define WRITE_CSR(reg, value)                                    \
    do {                                                         \
        uint32_t __tmp = (value);                                \
        __asm__ __volatile__("csrw " #reg ", %0" ::"r"(__tmp));  \
    } while (0)

struct sbiret { long error; long value; };

static struct sbiret sbi_call(long arg0, long arg1, long arg2, long arg3,
                              long arg4, long arg5, long fid, long eid) {
    register long a0 __asm__("a0") = arg0;
    register long a1 __asm__("a1") = arg1;
    register long a2 __asm__("a2") = arg2;
    register long a3 __asm__("a3") = arg3;
    register long a4 __asm__("a4") = arg4;
    register long a5 __asm__("a5") = arg5;
    register long a6 __asm__("a6") = fid;
    register long a7 __asm__("a7") = eid;
    __asm__ __volatile__("ecall"
                         : "+r"(a0), "+r"(a1)
                         : "r"(a2), "r"(a3), "r"(a4), "r"(a5), "r"(a6), "r"(a7)
                         : "memory");
    return (struct sbiret){ .error = a0, .value = a1 };
}

void putchar(char ch) { sbi_call((unsigned char)ch, 0, 0, 0, 0, 0, 0, 1); }

void printf(const char *fmt, ...) {
    va_list vargs;
    va_start(vargs, fmt);
    while (*fmt) {
        if (*fmt == '%') {
            fmt++;
            switch (*fmt) {
                case '\0': putchar('%'); goto end;
                case '%':  putchar('%'); break;
                case 's': {
                    const char *s = va_arg(vargs, const char *);
                    if (!s) s = "(null)";
                    while (*s) putchar(*s++);
                    break;
                }
                case 'd': {
                    int value = va_arg(vargs, int);
                    unsigned mag = (unsigned)value;
                    if (value < 0) { putchar('-'); mag = -mag; }
                    unsigned div = 1;
                    while (mag / div > 9) div *= 10;
                    while (div > 0) { putchar('0' + (char)(mag / div)); mag %= div; div /= 10; }
                    break;
                }
                case 'x': {
                    uint32_t value = va_arg(vargs, uint32_t);
                    for (int i = 7; i >= 0; i--)
                        putchar("0123456789abcdef"[(value >> (i * 4)) & 0xf]);
                    break;
                }
            }
        } else {
            putchar(*fmt);
        }
        fmt++;
    }
end:
    va_end(vargs);
}

#define PANIC(fmt, ...)                                                       \
    do {                                                                      \
        printf("PANIC: %s:%d: " fmt "\n", __FILE__, __LINE__, ##__VA_ARGS__); \
        for (;;) { __asm__ __volatile__("wfi"); }                             \
    } while (0)

void *memset(void *buf, int c, size_t n) {
    volatile uint8_t *p = (volatile uint8_t *)buf;
    while (n--) *p++ = (uint8_t)c;
    return buf;
}

struct trap_frame {
    uint32_t ra, gp, tp;
    uint32_t t0, t1, t2, t3, t4, t5, t6;
    uint32_t a0, a1, a2, a3, a4, a5, a6, a7;
    uint32_t s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11;
    uint32_t sp;
} __attribute__((packed));

void handle_trap(struct trap_frame *f) {
    uint32_t scause  = READ_CSR(scause);
    uint32_t stval   = READ_CSR(stval);
    uint32_t user_pc = READ_CSR(sepc);

    printf("Trap captured! saved f->t0=0x%x, saved f->sp=0x%x\n", f->t0, f->sp);
    PANIC("unexpected trap scause=%x, stval=%x, sepc=%x", scause, stval, user_pc);
}

__attribute__((naked))
__attribute__((aligned(4)))
void kernel_entry(void) {
    __asm__ __volatile__(
        "csrw sscratch, sp\n"
        "addi sp, sp, -4 * 31\n"
        "sw ra,  4 * 0(sp)\n"  "sw gp,  4 * 1(sp)\n"  "sw tp,  4 * 2(sp)\n"
        "sw t0,  4 * 3(sp)\n"  "sw t1,  4 * 4(sp)\n"  "sw t2,  4 * 5(sp)\n"
        "sw t3,  4 * 6(sp)\n"  "sw t4,  4 * 7(sp)\n"  "sw t5,  4 * 8(sp)\n"
        "sw t6,  4 * 9(sp)\n"  "sw a0,  4 * 10(sp)\n" "sw a1,  4 * 11(sp)\n"
        "sw a2,  4 * 12(sp)\n" "sw a3,  4 * 13(sp)\n" "sw a4,  4 * 14(sp)\n"
        "sw a5,  4 * 15(sp)\n" "sw a6,  4 * 16(sp)\n" "sw a7,  4 * 17(sp)\n"
        "sw s0,  4 * 18(sp)\n" "sw s1,  4 * 19(sp)\n" "sw s2,  4 * 20(sp)\n"
        "sw s3,  4 * 21(sp)\n" "sw s4,  4 * 22(sp)\n" "sw s5,  4 * 23(sp)\n"
        "sw s6,  4 * 24(sp)\n" "sw s7,  4 * 25(sp)\n" "sw s8,  4 * 26(sp)\n"
        "sw s9,  4 * 27(sp)\n" "sw s10, 4 * 28(sp)\n" "sw s11, 4 * 29(sp)\n"
        "csrr a0, sscratch\n"
        "sw a0,  4 * 30(sp)\n"
        "mv a0, sp\n"
        "call handle_trap\n"
        "lw ra,  4 * 0(sp)\n"  "lw gp,  4 * 1(sp)\n"  "lw tp,  4 * 2(sp)\n"
        "lw t0,  4 * 3(sp)\n"  "lw t1,  4 * 4(sp)\n"  "lw t2,  4 * 5(sp)\n"
        "lw t3,  4 * 6(sp)\n"  "lw t4,  4 * 7(sp)\n"  "lw t5,  4 * 8(sp)\n"
        "lw t6,  4 * 9(sp)\n"  "lw a0,  4 * 10(sp)\n" "lw a1,  4 * 11(sp)\n"
        "lw a2,  4 * 12(sp)\n" "lw a3,  4 * 13(sp)\n" "lw a4,  4 * 14(sp)\n"
        "lw a5,  4 * 15(sp)\n" "lw a6,  4 * 16(sp)\n" "lw a7,  4 * 17(sp)\n"
        "lw s0,  4 * 18(sp)\n" "lw s1,  4 * 19(sp)\n" "lw s2,  4 * 20(sp)\n"
        "lw s3,  4 * 21(sp)\n" "lw s4,  4 * 22(sp)\n" "lw s5,  4 * 23(sp)\n"
        "lw s6,  4 * 24(sp)\n" "lw s7,  4 * 25(sp)\n" "lw s8,  4 * 26(sp)\n"
        "lw s9,  4 * 27(sp)\n" "lw s10, 4 * 28(sp)\n" "lw s11, 4 * 29(sp)\n"
        "lw sp,  4 * 30(sp)\n"
        "sret\n"
    );
}

void kernel_main(void) {
    memset(__bss, 0, (size_t)(__bss_end - __bss));

    WRITE_CSR(stvec, (uint32_t)kernel_entry);
    printf("stvec registered at 0x%x. Triggering unimp...\n", READ_CSR(stvec));

    __asm__ __volatile__(
        "li t0, 0x12345678\n"
        "unimp\n"
        ::: "t0"
    );

    printf("unreachable!\n");
}

__attribute__((section(".text.boot")))
__attribute__((naked))
void boot(void) {
    __asm__ __volatile__("mv sp, %[st]\nj kernel_main\n" : : [st] "r" (__stack_top));
}
```

### 3.2 分步编译、验证与运行

#### 步骤 1：创建实验目录并保存两份源码

```bash
mkdir -p ~/cs-lab/os1k-04 && cd ~/cs-lab/os1k-04
```

- **操作提示**：将上方 **3.1** 的 `kernel.ld` 和 `kernel_trap.c` 分别写入当前目录。

#### 步骤 2：交叉编译链接生成带 `-g3` 调试符号的 `kernel.elf`

```bash
clang -std=c11 -O2 -g3 --target=riscv32-unknown-elf -ffreestanding -nostdlib -fno-stack-protector -fuse-ld=lld -Wl,-Tkernel.ld -o kernel.elf kernel_trap.c
```

- **特别提醒 `-g3` 的作用**：本步一定要带 `-g3` 把源码行号表嵌入 `kernel.elf`，后面的 `llvm-addr2line` 才能把崩溃的 `sepc` 地址精确翻译成 C 文件行号。
- **预期输出**：命令静默退出，当前目录生成 `kernel.elf`。

#### 步骤 3：核对 `kernel_entry` 入口地址对齐与裸函数开头

这一步干什么：用 `llvm-objdump` 查看 `<kernel_entry>:` 的前几行反汇编，确认它满足 4 字节对齐且第一条指令就是 `csrw sscratch, sp`。

```bash
llvm-objdump -d kernel.elf | grep -A 8 "<kernel_entry>:"
```

- **参数解释**：`-A 8`（After 8 lines）打印匹配行及随后的 8 行机器码。
- **预期输出**：
```text
80200210 <kernel_entry>:
80200210: 14011073     	csrw	sscratch, sp
80200214: f8410113     	addi	sp, sp, -124
80200218: 00112023     	sw	ra, 0(sp)
...
```
- **怎么看懂输出**：入口地址末尾为 `0`（4 的倍数，`stvec[1:0] == 00`），且没有任何多余压栈指令，直接开始 `csrw sscratch, sp` 与 `addi sp, sp, -124`。

#### 步骤 4：启动 QEMU 触发 `unimp` 并检验黑匣子快照

```bash
qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot -kernel kernel.elf
```

- **预期终端输出**：
```text
stvec registered at 0x80200210. Triggering unimp...
Trap captured! saved f->t0=0x12345678, saved f->sp=0x80220000
PANIC: kernel_trap.c:112: unexpected trap scause=00000002, stval=00000000, sepc=80200348
```
- **怎么看懂输出**：`f->t0=0x12345678` 一比特不差地还原了出来；`scause=00000002` 精准对应“非法指令异常”；`sepc=80200348` 记录了 `unimp` 所在的机器码地址（你的编译结果可能地址尾数略有差异）。按 **`Ctrl-A` 松手按 `X`** 退出 QEMU。

#### 步骤 5：用 `llvm-addr2line` 反查 `sepc` 对应的精确源码行号

这一步干什么：模拟线上内核崩溃排查——拿到日志里的 `sepc` 地址后，一键反查出它对应 `kernel_trap.c` 的第几行。

```bash
llvm-addr2line -e kernel.elf 0x80200348
```

> 请把 `0x80200348` 替换成你刚刚终端实际打印出的 `sepc` 值。

- **参数解释**：`-e kernel.elf` 指定包含 DWARF 调试信息的 ELF 可执行文件路径。
- **预期输出**：终端精准输出 `kernel_trap.c:180`（精确指到 `unimp` 所在的内联汇编行！）。

### 3.3 微实验：改一行看“恢复现场” vs “原地死循环”

1. **实验 A（优雅跳过异常并恢复执行）**：把 `handle_trap()` 里的 `PANIC(...)` 注释掉，加上一行 `WRITE_CSR(sepc, user_pc + 4);`（跳过占 4 字节的 `unimp` 指令），重新编译并启动 QEMU——你会看到内核在捕获异常后通过 `sret` 无损回到 `kernel_main()`，顺利打印出原本的 `"unreachable!"`！
2. **实验 B（不加 `user_pc + 4` 的致命原地死循环）**：保留 `PANIC` 注释，但删掉 `WRITE_CSR(sepc, user_pc + 4);` 再跑一次。因为 `sret` 会原封不动跳回刚才出事的 `sepc`，CPU 会再次踩到同一条 `unimp`，陷入疯狂刷屏 `Trap captured!` 的无限死循环！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：引入用户态后仍用 `csrw sscratch, sp` 沿用用户栈压帧

```diff
  void kernel_entry(void) {
      __asm__ __volatile__(
-         "csrw sscratch, sp\n"      // ❌ 仅限纯内核调试；若用户把 sp 设为 0x80200000 将踩烂内核
+         "csrrw sp, sscratch, sp\n" // ✅ 原子互换：切到安全内核栈，用户 sp 暂存进 sscratch
          "addi sp, sp, -4 * 31\n"
```

**原因分析**：用户态的 `sp` 完全由不可信的用户程序控制。恶意程序只需把 `sp` 指向内核代码区然后执行 `ecall`，如果内核直接往那个 `sp` 压入 124 字节 `trap_frame`，就会直接覆盖内核指令！因此进入用户态调度后，必须预先把当前进程的内核栈顶存入 `sscratch`，陷入第一句用 `csrrw` 原子换栈。

### 4.2 踩坑 2：坑位 2：漏写 `__attribute__((aligned(4)))` 导致 `stvec` 模式位错乱

```diff
  __attribute__((naked))
+ __attribute__((aligned(4))) // ✅ 强制保证 stvec[1:0] == 0b00 (Direct 直接跳转模式)
  void kernel_entry(void) {
```

**原因分析**：当编译器开启 RISC-V 压缩指令集（C 扩展，每条指令 2 字节）时，函数入口可能落在 2 字节对齐地址（如 `0x80200212`）。把这个地址写入 `stvec` 后，硬件会把最低两位 `10b` 当成非 Direct 模式或截断，跳到错误地址引发连环异常。

---

## 五、自测与面试追问

**1. 在 `kernel_entry` 恢复现场时，为什么 `lw sp, 4 * 30(sp)` 必须放在最后一条 `lw` 执行？**
**2. 为什么 `kernel_entry` 要保存全部 31 个通用寄存器，而不能像普通函数调用那样只保存 `s0~s11`？**
**3. `sscratch` 寄存器在 RISC-V 操作系统内核中解决了一个什么棘手矛盾？**
---

> [!tip]- 💡 点击查看解析
> 1. **基址强依赖**：在恢复 30 个寄存器的过程中，`sp` 一直指向内核栈上的 `trap_frame` 首地址，前面所有 `lw ra..s11, 4*N(sp)` 全都以 `sp` 为基址偏移读取内存。
>    - **提前覆盖必炸**：如果先把 `sp` 恢复成陷入前的旧栈指针，下一条 `lw` 就会去旧栈甚至非法内存读出垃圾数据，把即将返回执行的寄存器全部踩烂。
> 2. **随机打断无契约**：普通函数调用时，调用方提前知道要跳转，会自己先妥善处理 `t0~t6` 和 `a0~a7`（Caller-saved）；但异常与硬件中断可能在任意两条指令中间突然降临，被打断的代码完全不知情，这些寄存器里正装着实时运算结果。
>    - **完整无损承诺**：操作系统必须保证异常返回后，原程序除了约定的系统调用返回值外，所有寄存器与被中断前一刻一模一样。
> 3. **零可用寄存器的死锁**：S-Mode 陷入异常的那一瞬间，全部 31 个通用寄存器都装着用户态的现场数据，我们甚至找不出**哪怕 1 个空闲寄存器**来中转存放内核栈地址或保存旧 `sp`。
>    - **单周期原子交换枢纽**：平时由内核把当前进程的内核栈顶放进 `sscratch`；陷入第一条指令执行 `csrrw sp, sscratch, sp`，在不动用任何其他通用寄存器的前提下，单周期原子完成“切入安全内核栈 + 留住用户 `sp`”，随后等 `a0` 入栈后再把 `sscratch` 写入 `trap_frame`。

---

## 六、本课通关打卡

- [ ] 我记住了 RISC-V 异常四大核心 CSR（`stvec`、`scause`、`sepc`、`stval`）以及 `sscratch` 在换栈中的职责。
- [ ] 我已在 QEMU 中成功触发 `unimp`，观测到 `scause=00000002` 与无损快照 `saved f->t0=0x12345678`，并用 `llvm-addr2line` 反查出了精确源码行号。
- [ ] 我能清晰解释为什么必须保存全部 31 个寄存器、为什么 `kernel_entry` 要加 `naked` 与 `aligned(4)`，以及为什么 `lw sp` 必须放在 `sret` 前最后一条。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS1K-03_SBI串口手写printf与PANIC宏]]
- **下一课**：[[OS1K-05_物理页分配器与Sv32两级页表映射]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

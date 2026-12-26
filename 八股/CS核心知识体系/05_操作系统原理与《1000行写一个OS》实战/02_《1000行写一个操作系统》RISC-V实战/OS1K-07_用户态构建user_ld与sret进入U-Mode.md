---
id: OS1K-07
title: 用户态构建 user.ld 与 sret 进入 U-Mode
aliases: [OS1K-07, 用户态链接脚本user.ld, sret降权进入U-Mode]
module: 05_操作系统原理与《1000行写一个OS》实战/02_《1000行写一个操作系统》RISC-V实战
source_books:
  - "《Operating System in 1,000 Lines》Ch.11-12 Application & User Mode"
  - "《The RISC-V Privileged Architecture》Ch.4.1 Supervisor CSRs"
prerequisites: ["[[OS1K-05_物理页分配器与Sv32两级页表映射]]", "[[OS1K-06_PCB控制块switch_context与yield调度]]"]
status: todo
estimated_minutes: 45
tags: [OS1K, U-Mode, sret, user.ld, objcopy, RISC-V]
---

# OS1K-07：用户态构建 user.ld 与 sret 进入 U-Mode

> [!abstract] 🧭 本课定位
> 学完本课，你将通过 `user.ld` 与 `llvm-objcopy` 将独立编译的用户程序打包进内核，利用 `sret` 指令从 S-Mode 硬件降权进入 **U-Mode（用户态）**，并亲眼验证越权写内核内存被 MMU 当场击落。
> - **上一课**：[[OS1K-06_PCB控制块switch_context与yield调度]] ｜ **下一课**：[[OS1K-08_ecall系统调用分发与sepc加4铁律]]
> - **跨学科联动**：[[OS-01_受限直接执行用户态与内核态切换]] | [[OS1K-02_裸机链接脚本kernel_ld与boot入口]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 内核态裸跑的隐患：假多进程，真“超级管理员”

上一课我们虽然跑起了 `proc_a` 和 `proc_b`，但它们本质上只是**内核里的两个 C 函数**：
- 它们全部运行在特权级 **S-Mode（内核态）** 下，不仅能随意执行 `csrw satp` 篡改页表，而且因为 S-Mode 访问内存不受 `PAGE_U=0` 限制，任何一行 Bug 都能把整个操作系统夷为平地。
- 更现实的问题是：我们现在还没有写磁盘驱动和 ELF 加载器，怎么把一个独立在 `0x01000000` 地址编译的用户程序装进内存跑起来？

### 1.2 核心破局思路：二进制扁平嵌入 + `sret` 伪造异常返回降权

我们用两招极简但精妙的工程手段同时破局：
1. **无文件系统加载用户程序（`objcopy` 二进制嵌入）**：先把用户程序 `shell.c` 用独立链接脚本 `user.ld` 编译到虚拟基址 `0x01000000`，再用 `llvm-objcopy` 剥离 ELF 头变成纯机器码字节流 `shell.bin`，最后打包成目标文件 `shell.bin.o` 直接链接进内核的数据段！
2. **用 `sret` 单向降权进入 U-Mode**：RISC-V 没有专门的 `enter_user_mode` 指令，唯一能从 S-Mode 降级到 U-Mode 的指令就是异常返回指令 **`sret`**。只要我们把 `sepc` 设为 `0x01000000`、把 `sstatus.SPP` 设为 `0`（代表上一特权级是 U-Mode），执行 `sret` 就会被硬件“骗”进 U-Mode！

> [!summary] ⚡ 核心结论
> - **三步构建嵌入链**：`shell.c` 按 `user.ld`（基址 `0x01000000`）编译为 `shell.elf` $\rightarrow$ `llvm-objcopy` 提取纯机器码 `shell.bin`（必须实体化 `.bss` 栈） $\rightarrow$ 转为 `shell.bin.o` 导出 `_binary_shell_bin_start/size`。
> - **按页隔离拷贝与 `PAGE_U` 授权**：`create_process(image, size)` 逐页分配物理页并 `memcpy` 用户镜像，带 `PAGE_U | PAGE_R | PAGE_W | PAGE_X` 映射到进程页表的 `0x01000000+`。
> - **`user_entry` 降权三部曲**：`csrw sepc, 0x01000000` $\rightarrow$ `csrw sstatus, SSTATUS_SPIE`（此时 `SPP=0`） $\rightarrow$ `sret` 原子切换为 U-Mode 并跳入用户程序入口。
> - **`sscratch` 安全换栈不变式**：进入 U-Mode 后，`kernel_entry` 开头必须升级为 `csrrw sp, sscratch, sp` 原子切换到内核栈，严防恶意用户伪造 `sp` 踩毁内核！

---

## 二、核心原理分步讲透

### 2.1 用户程序从源码到 U-Mode 运行的全链路

```mermaid
flowchart TD
    SRC["1. shell.c\n(独立用户源码)"] -->|"clang -Wl,-Tuser.ld\n虚拟基址 0x01000000"| UELF["2. shell.elf\n(带 ELF 头)"]
    UELF -->|"llvm-objcopy -O binary\n--set-section-flags .bss=alloc,contents"| BIN["3. shell.bin\n(含 64KB 栈的纯机器码)"]
    BIN -->|"llvm-objcopy -Ibinary\n-Oelf32-littleriscv"| OBJ["4. shell.bin.o\n(导出 _binary_shell_bin_*)"]
    OBJ -->|"与 kernel.c 链接"| KELF["5. kernel.elf"]
    KELF -->|"create_process 逐页拷贝\nuser_entry 执行 sret"| UMODE["6. U-Mode (0x01000000)\n受限沙箱运行!"]
```

### 2.2 为什么 `sret` 能把 CPU 从 S-Mode 降权到 U-Mode？

当硬件从 U-Mode 发生异常陷入 S-Mode 时，CPU 自动做了三件事：把出错 PC 存入 `sepc`、把发生异常前的特权级（`0 = U-Mode`）存入 `sstatus.SPP` 位、关闭中断并将原中断使能位存入 `sstatus.SPIE`。
而当内核执行 **`sret`** 指令时，CPU 硬件会**完全逆向回放**上述动作：

| `sret` 硬件原子动作 | 读取的 CSR 字段 | 我们在 `user_entry` 中预设的值 | 最终硬件效果 |
| :--- | :--- | :--- | :--- |
| **1. 恢复特权级** | `sstatus.SPP` (bit 8) | `0`（因为只置了 `bit 5 SPIE`） | **CPU 特权级瞬间从 S-Mode 降为 U-Mode！** |
| **2. 恢复中断使能** | `sstatus.SPIE` (bit 5) | `1` (`SSTATUS_SPIE = 1 << 5`) | 开启中断使能 `SIE = 1` |
| **3. 跳转程序计数器** | `sepc` (32 位地址) | `USER_BASE` (`0x01000000`) | **`PC` 跳入 `0x01000000` 开始执行用户 `start()`！** |

### 2.3 为什么进入 U-Mode 后 `kernel_entry` 必须用 `csrrw` 换栈？

在 [[OS1K-04_CSR寄存器stvec与trap_frame现场保存]] 中，因为所有代码都在内核态，`sp` 永远是可信的内核栈，所以我们直接写 `csrw sscratch, sp` 然后在原地 `addi sp, sp, -4 * 31`。
**但一旦有了 U-Mode，用户程序可以任意修改 `sp` 寄存器！**
- 设想一个恶意用户程序故意执行 `li sp, 0x80200100`（指向内核代码段），然后触发一次异常陷入 `kernel_entry`。
- 如果 `kernel_entry` 不换栈就直接往 `sp` 压入 31 个寄存器（124 字节），**内核自己就会亲手用 `sw` 指令把 `0x80200080` 处的内核代码彻底覆盖掉！**

**破局方案（`sscratch` 栈顶不变式）**：
1. 在 `yield()` 切入进程前，先把该进程 8KB 内核栈的**最高地址**写入 `sscratch`。
2. 进程从 U-Mode 陷入 `kernel_entry` 的第一条指令执行 **`csrrw sp, sscratch, sp`**：一条指令原子完成“把 `sscratch` 里的安全内核栈顶装入 `sp`”和“把用户的 `sp` 暂存进 `sscratch`”！
3. 保存完 31 个寄存器后，立刻执行 `addi a0, sp, 4 * 31; csrw sscratch, a0` 把内核栈顶重新写回 `sscratch`，确保下一次从 U-Mode 陷入时 `sscratch` 依然就绪。

| 虚拟地址区间 | 所属区域 | 页表权限位 | U-Mode 访问后果 |
| :--- | :--- | :--- | :--- |
| `0x0100_0000` 起 | 用户代码 数据 + 64KB 用户栈 | <code>V &#124; R &#124; W &#124; X &#124; U=1</code> | 正常读写与执行 |
| 未映射空洞区 | `Unmapped Hole` | `V=0` | 触发 Page Fault 陷入内核 |
| `0x8020_0000` 起 | 内核代码段与 64MB 物理页池 | <code>V &#124; R &#124; W &#124; X &#124; U=0</code> | **无 `PAGE_U`，硬件 MMU 当场拦截 (`scause=0xf`)！** |

---

## 三、动手实践：分步拆解与可运行实验

### 3.1 核心模块逐段拆解

#### 模块 1：用户态专属链接脚本 `user.ld` 与入口 `shell.c`

```ld
ENTRY(start)
SECTIONS {
    . = 0x1000000; /* 所有用户程序统一从虚拟地址 0x01000000 起步 */
    .text   : { KEEP(*(.text.start)); *(.text .text.*); }
    .rodata : ALIGN(4) { *(.rodata .rodata.*); }
    .data   : ALIGN(4) { *(.data .data.*); }
    .bss    : ALIGN(4) { *(.bss .bss.* .sbss .sbss.*); }
    . = ALIGN(16);
    . += 64 * 1024; /* 在 .bss 末尾划出 64KB 用户态专属栈 */
    __stack_top = .;
    ASSERT(. < 0x1800000, "executable too large");
}
```

对应的 `shell.c` 在 `start()` 中设置好用户栈顶 `__stack_top`，然后跳入 `main()` 故意测试越权写内核地址 `0x80200000`：

```c
extern char __stack_top[];

__attribute__((section(".text.start"))) __attribute__((naked))
void start(void) {
    __asm__ __volatile__("mv sp, %[st]\ncall main\n1: j 1b\n" : : [st] "r" (__stack_top));
}

void main(void) {
    // 此时 CPU 处于 U-Mode！故意向 U=0 的内核首地址写入，检验 MMU 是否当场拦截
    *(volatile int *)0x80200000 = 0x1234;
    for (;;);
}
```

#### 模块 2：降权跳板函数 `user_entry()` 与镜像逐页映射

当调度器第一次通过 `switch_context` 切入新创建的用户进程时，`ret` 会先跳到内核态跳板函数 `user_entry()`，再由它执行 `sret` 降入 U-Mode：

```c
__attribute__((naked))
void user_entry(void) {
    __asm__ __volatile__(
        "csrw sepc, %[sepc]\n"       // 1. 设置返回目标地址为 0x01000000
        "csrw sstatus, %[sstatus]\n" // 2. 设置 SPP=0 (U-Mode), SPIE=1
        "sret\n"                     // 3. 硬件原子降权并跳往 0x01000000！
        : : [sepc] "r" (USER_BASE), [sstatus] "r" (SSTATUS_SPIE)
    );
}
```

而在 `create_process(image, image_size)` 中，不能直接把内核数据段里的 `_binary_shell_bin_start` 原地映射给用户（否则用户改全局变量就会改坏内核里的原始模板），必须**逐页分配新物理页并拷贝**：

```c
    for (uint32_t off = 0; off < image_size; off += PAGE_SIZE) {
        paddr_t page = alloc_pages(1);
        size_t remaining = image_size - off;
        size_t copy_size = PAGE_SIZE <= remaining ? PAGE_SIZE : remaining;
        memcpy((void *)page, (const uint8_t *)image + off, copy_size);
        // 关键：必须加上 PAGE_U 权限位，允许 U-Mode 访问！
        map_page(page_table, USER_BASE + off, page, PAGE_U | PAGE_R | PAGE_W | PAGE_X);
    }
```

---

### 3.2 完整可运行实验：分步命令与逐参数详解

> **注意**：本实验包含 5 条环环相扣的构建与运行命令。我们**绝不把它们糊在一个脚本里黑盒运行**，而是拆成 **步骤 1 ~ 步骤 6** 逐条执行、逐个参数看懂中间产物！

#### 步骤 1：创建实验目录并写入 4 个源码文件

- **这一步干什么**：创建 `~/cs-lab/os1k-07` 工作目录，并保存 `kernel.ld`、`user.ld`、`shell.c`、`kernel.c`。

```bash
mkdir -p ~/cs-lab/os1k-07 && cd ~/cs-lab/os1k-07
```

- **参数解释**：`-p` 自动创建多级目录，随后切入 `os1k-07`。

`user.ld` 与 `shell.c` 已在 3.1 节完整给出，`kernel.ld` 与上一课完全相同，下面给出完整 `kernel.c`：

```c
typedef unsigned char uint8_t;
typedef unsigned int  uint32_t;
typedef uint32_t      size_t;
typedef uint32_t      paddr_t;
typedef uint32_t      vaddr_t;

#define NULL ((void *)0)
#define va_list  __builtin_va_list
#define va_start __builtin_va_start
#define va_end   __builtin_va_end
#define va_arg   __builtin_va_arg
#define PAGE_SIZE    4096
#define SATP_SV32    (1u << 31)
#define PAGE_V       (1 << 0)
#define PAGE_R       (1 << 1)
#define PAGE_W       (1 << 2)
#define PAGE_X       (1 << 3)
#define PAGE_U       (1 << 4)
#define USER_BASE    0x1000000
#define SSTATUS_SPIE (1 << 5)
#define is_aligned(value, align) __builtin_is_aligned(value, align)

extern char __kernel_base[], __bss[], __bss_end[], __stack_top[], __free_ram[], __free_ram_end[];
extern char _binary_shell_bin_start[], _binary_shell_bin_size[];
#define READ_CSR(reg) ({ uint32_t __tmp; __asm__ __volatile__("csrr %0, " #reg : "=r"(__tmp)); __tmp; })
#define WRITE_CSR(reg, value) do { uint32_t __tmp = (value); __asm__ __volatile__("csrw " #reg ", %0" ::"r"(__tmp)); } while (0)

struct sbiret { long error; long value; };
static struct sbiret sbi_call(long a0_, long a1_, long a2_, long a3_, long a4_, long a5_, long fid, long eid) {
    register long a0 __asm__("a0") = a0_, a1 __asm__("a1") = a1_, a2 __asm__("a2") = a2_, a3 __asm__("a3") = a3_;
    register long a4 __asm__("a4") = a4_, a5 __asm__("a5") = a5_, a6 __asm__("a6") = fid, a7 __asm__("a7") = eid;
    __asm__ __volatile__("ecall" : "+r"(a0), "+r"(a1) : "r"(a2), "r"(a3), "r"(a4), "r"(a5), "r"(a6), "r"(a7) : "memory");
    return (struct sbiret){ .error = a0, .value = a1 };
}
void putchar(char ch) { sbi_call((unsigned char)ch, 0, 0, 0, 0, 0, 0, 1); }

void printf(const char *fmt, ...) {
    va_list vargs; va_start(vargs, fmt);
    while (*fmt) {
        if (*fmt == '%') {
            fmt++;
            switch (*fmt) {
                case '\0': putchar('%'); goto end;
                case '%':  putchar('%'); break;
                case 's': { const char *s = va_arg(vargs, const char *); while (*s) putchar(*s++); break; }
                case 'd': {
                    int val = va_arg(vargs, int); unsigned mag = (unsigned)val;
                    if (val < 0) { putchar('-'); mag = -mag; }
                    unsigned div = 1; while (mag / div > 9) div *= 10;
                    while (div > 0) { putchar('0' + (char)(mag / div)); mag %= div; div /= 10; }
                    break;
                }
                case 'x': {
                    uint32_t val = va_arg(vargs, uint32_t);
                    for (int i = 7; i >= 0; i--) putchar("0123456789abcdef"[(val >> (i * 4)) & 0xf]);
                    break;
                }
            }
        } else putchar(*fmt);
        fmt++;
    }
end: va_end(vargs);
}

#define PANIC(fmt, ...) do { printf("PANIC: %s:%d: " fmt "\n", __FILE__, __LINE__, ##__VA_ARGS__); for (;;) __asm__ __volatile__("wfi"); } while (0)
void *memset(void *buf, int c, size_t n) { volatile uint8_t *p = (volatile uint8_t *)buf; while (n--) *p++ = (uint8_t)c; return buf; }
void *memcpy(void *dst, const void *src, size_t n) { volatile uint8_t *d = (volatile uint8_t *)dst; const volatile uint8_t *s = (const volatile uint8_t *)src; while (n--) *d++ = *s++; return dst; }

struct trap_frame {
    uint32_t ra, gp, tp, t0, t1, t2, t3, t4, t5, t6, a0, a1, a2, a3, a4, a5, a6, a7;
    uint32_t s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, sp;
} __attribute__((packed));

void handle_trap(struct trap_frame *f) { (void)f; PANIC("unexpected trap scause=%x, stval=%x, sepc=%x", READ_CSR(scause), READ_CSR(stval), READ_CSR(sepc)); }

__attribute__((naked)) __attribute__((aligned(4)))
void kernel_entry(void) {
    __asm__ __volatile__(
        "csrrw sp, sscratch, sp\n" "addi sp, sp, -4 * 31\n"
        "sw ra, 4*0(sp)\n"  "sw gp, 4*1(sp)\n"  "sw tp, 4*2(sp)\n"  "sw t0, 4*3(sp)\n"  "sw t1, 4*4(sp)\n"  "sw t2, 4*5(sp)\n"
        "sw t3, 4*6(sp)\n"  "sw t4, 4*7(sp)\n"  "sw t5, 4*8(sp)\n"  "sw t6, 4*9(sp)\n"  "sw a0, 4*10(sp)\n" "sw a1, 4*11(sp)\n"
        "sw a2, 4*12(sp)\n" "sw a3, 4*13(sp)\n" "sw a4, 4*14(sp)\n" "sw a5, 4*15(sp)\n" "sw a6, 4*16(sp)\n" "sw a7, 4*17(sp)\n"
        "sw s0, 4*18(sp)\n" "sw s1, 4*19(sp)\n" "sw s2, 4*20(sp)\n" "sw s3, 4*21(sp)\n" "sw s4, 4*22(sp)\n" "sw s5, 4*23(sp)\n"
        "sw s6, 4*24(sp)\n" "sw s7, 4*25(sp)\n" "sw s8, 4*26(sp)\n" "sw s9, 4*27(sp)\n" "sw s10,4*28(sp)\n" "sw s11,4*29(sp)\n"
        "csrr a0, sscratch\n" "sw a0, 4*30(sp)\n" "addi a0, sp, 4 * 31\n" "csrw sscratch, a0\n"
        "mv a0, sp\n" "call handle_trap\n"
        "lw ra, 4*0(sp)\n"  "lw gp, 4*1(sp)\n"  "lw tp, 4*2(sp)\n"  "lw t0, 4*3(sp)\n"  "lw t1, 4*4(sp)\n"  "lw t2, 4*5(sp)\n"
        "lw t3, 4*6(sp)\n"  "lw t4, 4*7(sp)\n"  "lw t5, 4*8(sp)\n"  "lw t6, 4*9(sp)\n"  "lw a0, 4*10(sp)\n" "lw a1, 4*11(sp)\n"
        "lw a2, 4*12(sp)\n" "lw a3, 4*13(sp)\n" "lw a4, 4*14(sp)\n" "lw a5, 4*15(sp)\n" "lw a6, 4*16(sp)\n" "lw a7, 4*17(sp)\n"
        "lw s0, 4*18(sp)\n" "lw s1, 4*19(sp)\n" "lw s2, 4*20(sp)\n" "lw s3, 4*21(sp)\n" "lw s4, 4*22(sp)\n" "lw s5, 4*23(sp)\n"
        "lw s6, 4*24(sp)\n" "lw s7, 4*25(sp)\n" "lw s8, 4*26(sp)\n" "lw s9, 4*27(sp)\n" "lw s10,4*28(sp)\n" "lw s11,4*29(sp)\n"
        "lw sp, 4*30(sp)\n" "sret\n"
    );
}

paddr_t alloc_pages(uint32_t n) {
    static paddr_t next_paddr = (paddr_t)__free_ram;
    paddr_t paddr = next_paddr; next_paddr += n * PAGE_SIZE;
    if (next_paddr > (paddr_t)__free_ram_end) PANIC("out of memory");
    memset((void *)paddr, 0, n * PAGE_SIZE);
    return paddr;
}

void map_page(uint32_t *table1, uint32_t vaddr, paddr_t paddr, uint32_t flags) {
    if (!is_aligned(vaddr, PAGE_SIZE) || !is_aligned(paddr, PAGE_SIZE)) PANIC("unaligned address");
    uint32_t vpn1 = (vaddr >> 22) & 0x3ff;
    if ((table1[vpn1] & PAGE_V) == 0) { uint32_t pt_paddr = alloc_pages(1); table1[vpn1] = ((pt_paddr / PAGE_SIZE) << 10) | PAGE_V; }
    uint32_t vpn0 = (vaddr >> 12) & 0x3ff;
    uint32_t *table0 = (uint32_t *)((table1[vpn1] >> 10) * PAGE_SIZE);
    table0[vpn0] = ((paddr / PAGE_SIZE) << 10) | flags | PAGE_V;
}

#define PROCS_MAX     8
#define PROC_UNUSED   0
#define PROC_RUNNABLE 1
#define PROC_EXITED   2

struct process { int pid; int state; vaddr_t sp; uint32_t *page_table; uint8_t stack[8192]; };
static struct process procs[PROCS_MAX], *current_proc, *idle_proc;

__attribute__((naked))
void switch_context(uint32_t *prev_sp, uint32_t *next_sp) {
    __asm__ __volatile__(
        "addi sp, sp, -13 * 4\n" "sw ra,  0  * 4(sp)\n"
        "sw s0,  1  * 4(sp)\n" "sw s1,  2  * 4(sp)\n" "sw s2,  3  * 4(sp)\n" "sw s3,  4  * 4(sp)\n"
        "sw s4,  5  * 4(sp)\n" "sw s5,  6  * 4(sp)\n" "sw s6,  7  * 4(sp)\n" "sw s7,  8  * 4(sp)\n"
        "sw s8,  9  * 4(sp)\n" "sw s9,  10 * 4(sp)\n" "sw s10, 11 * 4(sp)\n" "sw s11, 12 * 4(sp)\n"
        "sw sp, (a0)\n" "lw sp, (a1)\n" "lw ra,  0  * 4(sp)\n"
        "lw s0,  1  * 4(sp)\n" "lw s1,  2  * 4(sp)\n" "lw s2,  3  * 4(sp)\n" "lw s3,  4  * 4(sp)\n"
        "lw s4,  5  * 4(sp)\n" "lw s5,  6  * 4(sp)\n" "lw s6,  7  * 4(sp)\n" "lw s7,  8  * 4(sp)\n"
        "lw s8,  9  * 4(sp)\n" "lw s9,  10 * 4(sp)\n" "lw s10, 11 * 4(sp)\n" "lw s11, 12 * 4(sp)\n"
        "addi sp, sp, 13 * 4\n" "ret\n"
    );
}

__attribute__((naked))
void user_entry(void) {
    __asm__ __volatile__("csrw sepc, %[sepc]\ncsrw sstatus, %[sstatus]\nsret\n"
                         : : [sepc] "r" (USER_BASE), [sstatus] "r" (SSTATUS_SPIE));
}

struct process *create_process(const void *image, size_t image_size) {
    struct process *proc = NULL; int i;
    for (i = 0; i < PROCS_MAX; i++) { if (procs[i].state == PROC_UNUSED) { proc = &procs[i]; break; } }
    if (!proc) PANIC("no free process slots");
    uint32_t *sp = (uint32_t *)&proc->stack[sizeof(proc->stack)];
    for (int k = 0; k < 12; k++) *--sp = 0;
    *--sp = (uint32_t)(image ? user_entry : NULL);

    uint32_t *page_table = (uint32_t *)alloc_pages(1);
    for (paddr_t p = (paddr_t)__kernel_base; p < (paddr_t)__free_ram_end; p += PAGE_SIZE)
        map_page(page_table, p, p, PAGE_R | PAGE_W | PAGE_X);

    for (uint32_t off = 0; off < image_size; off += PAGE_SIZE) {
        paddr_t page = alloc_pages(1);
        size_t remaining = image_size - off;
        size_t copy_size = PAGE_SIZE <= remaining ? PAGE_SIZE : remaining;
        memcpy((void *)page, (const uint8_t *)image + off, copy_size);
        map_page(page_table, USER_BASE + off, page, PAGE_U | PAGE_R | PAGE_W | PAGE_X);
    }
    proc->pid = i + 1; proc->state = PROC_RUNNABLE; proc->sp = (uint32_t)sp; proc->page_table = page_table;
    return proc;
}

void yield(void) {
    struct process *next = idle_proc;
    for (int i = 0; i < PROCS_MAX; i++) {
        struct process *p = &procs[(current_proc->pid + i) % PROCS_MAX];
        if (p->state == PROC_RUNNABLE && p->pid > 0) { next = p; break; }
    }
    if (next == current_proc) return;
    __asm__ __volatile__(
        "sfence.vma\ncsrw satp, %[satp]\nsfence.vma\ncsrw sscratch, %[sscratch]\n"
        : : [satp] "r" (SATP_SV32 | ((uint32_t)next->page_table / PAGE_SIZE)),
            [sscratch] "r" ((uint32_t)&next->stack[sizeof(next->stack)])
    );
    struct process *prev = current_proc; current_proc = next;
    switch_context(&prev->sp, &next->sp);
}

void kernel_main(void) {
    memset(__bss, 0, (size_t)(__bss_end - __bss));
    WRITE_CSR(stvec, (uint32_t)kernel_entry);
    idle_proc = create_process(NULL, 0); idle_proc->pid = 0; current_proc = idle_proc;
    create_process(_binary_shell_bin_start, (size_t)_binary_shell_bin_size);
    yield();
    PANIC("switched to idle process");
}

__attribute__((section(".text.boot"))) __attribute__((naked))
void boot(void) { __asm__ __volatile__("mv sp, %[st]\nj kernel_main\n" : : [st] "r" (__stack_top)); }
```

#### 步骤 2：单独编译用户程序 `shell.elf`

- **这一步干什么**：将 `shell.c` 按照 `user.ld` 的 `0x01000000` 虚拟地址布局编译链接成独立的 `shell.elf`。

```bash
clang -std=c11 -O2 -g3 --target=riscv32-unknown-elf -ffreestanding -nostdlib \
  -fno-stack-protector -fuse-ld=lld -Wl,-Tuser.ld -o shell.elf shell.c
```

- **参数逐个解释**：`-Wl,-Tuser.ld` 告诉 `lld` 链接器使用用户态专用的 `user.ld`（入口为 `start`，基址 `0x01000000`）；`-o shell.elf` 输出带 ELF 头和符号表的用户态可执行文件。

#### 步骤 3：剥离 ELF 头并实体化 `.bss` 生成纯机器码 `shell.bin`

- **这一步干什么**：用 `llvm-objcopy` 把 `shell.elf` 剥离成可直接按字节拷贝进内存的纯二进制镜像 `shell.bin`。

```bash
llvm-objcopy --set-section-flags .bss=alloc,contents -O binary shell.elf shell.bin
```

- **参数逐个解释**：
  - `--set-section-flags .bss=alloc,contents`：**最关键参数**！默认 ELF 的 `.bss`（含紧随其后的 64KB 用户栈）在文件中不占字节（`NOBITS`）；加上 `contents` 强制把 `.bss` 和 64KB 栈空间填零写入 `shell.bin`，这样内核按 `image_size` 循环分配物理页时才会把 64KB 用户栈也一并映射上！
  - `-O binary`：指定输出格式为不含任何 ELF 头的扁平原始二进制（Raw Binary）。

#### 步骤 4：将 `shell.bin` 打包成可链接目标文件 `shell.bin.o` 并查看导出符号

- **这一步干什么**：把纯二进制文件 `shell.bin` 封装成一个 RISC-V ELF 目标文件 `shell.bin.o`，并用 `llvm-nm` 查看它自动生成的三个边界符号。

```bash
llvm-objcopy -Ibinary -Oelf32-littleriscv shell.bin shell.bin.o && llvm-nm shell.bin.o
```

- **参数逐个解释**：`-Ibinary` 声明输入是原始二进制流；`-Oelf32-littleriscv` 指定输出为 32 位小端序 RISC-V 目标文件（`.o`）；`llvm-nm` 列出目标文件符号表。
- **预期输出与关键字段解读**：

```text
00000000 D _binary_shell_bin_start
00010020 D _binary_shell_bin_end
00010020 A _binary_shell_bin_size
```

- **输出怎么看**：`D _binary_shell_bin_start` 指向嵌入的 `shell.bin` 第一个字节；而 `A _binary_shell_bin_size` 的类型是 **`A`（Absolute 绝对符号）**，它的“地址数值本身”（`0x10020` = 65568 字节）就是镜像大小，所以在 C 代码里必须写 `(size_t)_binary_shell_bin_size` 取其地址值！

#### 步骤 5：将 `kernel.c` 与 `shell.bin.o` 合并链接为 `kernel.elf`

- **这一步干什么**：把内核源码与包含用户程序机器码的 `shell.bin.o` 一起按 `kernel.ld` 链接成最终内核镜像。

```bash
clang -std=c11 -O2 -g3 --target=riscv32-unknown-elf -ffreestanding -nostdlib \
  -fno-stack-protector -fuse-ld=lld -Wl,-Tkernel.ld -o kernel.elf kernel.c shell.bin.o
```

- **参数解释**：同时传入 `kernel.c` 和 `shell.bin.o`，链接器会把 `shell.bin.o` 的 `.data` 段放进内核数据区，并解析 `_binary_shell_bin_start` 符号引用。

#### 步骤 6：启动 QEMU 验证 `sret` 进入 U-Mode 与越权拦截

- **这一步干什么**：启动 QEMU 运行 `kernel.elf`，观察用户程序在 `0x01000000` 启动并因越权写内核地址 `0x80200000` 被硬件捕获。

```bash
qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot -kernel kernel.elf
```

- **预期输出与关键字段解读**：

```text
PANIC: kernel.c:69: unexpected trap scause=0000000f, stval=80200000, sepc=0100000c
```

- **输出怎么看**：
  - `sepc=0100000c`：触发异常的指令地址在 `0x0100000c`，证明 CPU 确实已经通过 `sret` 成功跳转到了 `0x01000000` 开头的用户虚拟地址空间！
  - `scause=0000000f, stval=80200000`：虽然 `0x80200000` 在页表中映射了 `PAGE_R | PAGE_W | PAGE_X`，但因为它没有 `PAGE_U`，处于 **U-Mode** 的用户程序一执行 `*(volatile int *)0x80200000 = 0x1234` 就被 MMU 硬件当场拦截为 **Store Page Fault (`0xf`)**！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：把绝对符号 `_binary_shell_bin_size` 声明为 `uint32_t` 变量直接读取

- **❌ 错误写法**：
  ```c
  extern uint32_t _binary_shell_bin_size; // 错误！编译器会生成去地址 0x10020 读内存的 lw 指令
  create_process(_binary_shell_bin_start, _binary_shell_bin_size);
  ```
- **✅ 正确写法**：
  ```c
  extern char _binary_shell_bin_size[];   // 正确：声明为数组，数组名退化为符号本身的地址值
  create_process(_binary_shell_bin_start, (size_t)_binary_shell_bin_size);
  ```
- **详细原因**：如步骤 4 `llvm-nm` 所示，`_binary_shell_bin_size` 是 `A`（绝对符号），符号的地址值 `0x10020` 就是字节长度，内存中根本不存在 `0x10020` 这个变量地址！若声明为 `uint32_t`，CPU 会去读地址 `0x10020` 处的内容，当场触发非法访存崩溃。

### 4.2 踩坑 2：坑位 2：`llvm-objcopy` 转 `shell.bin` 时漏加 `--set-section-flags .bss=alloc,contents`

- **❌ 错误命令**：`llvm-objcopy -O binary shell.elf shell.bin`
- **✅ 正确命令**：`llvm-objcopy --set-section-flags .bss=alloc,contents -O binary shell.elf shell.bin`
- **详细原因**：`user.ld` 中定义的 64KB 用户栈位于 `.bss` 之后。如果不把 `.bss` 标记为 `contents`，生成的 `shell.bin` 只有短短几十字节（仅 `.text`），`create_process` 只会映射 1 个 4KB 页（`0x01000000 ~ 0x01000fff`）。当用户 `start()` 把 `sp` 设为 `0x01010020` 并调用 `call main` 压栈时，就会因为栈地址未映射而当场崩溃！

---

## 五、自测与面试追问

**1. 如果把 `kernel.c` 中 `user_entry` 的 `SSTATUS_SPIE` 误写成了 `SSTATUS_SPIE | (1 << 8)`（即把 `SPP` 置为 1），运行结果会发生什么剧变？**
**2. 用户态程序如果在无限递归里把 64KB 用户栈用光了（Stack Overflow），会踩坏内核数据吗？**
**3. 为什么 `create_process` 不能直接把 `_binary_shell_bin_start` 所在的内核物理页映射给用户，而要先 `alloc_pages(1)` 再 `memcpy`？**
---

> [!tip]- 💡 点击查看解析
> 1. **`sret` 不会降权**：`sstatus.SPP`（bit 8）为 `1` 表示“返回到 S-Mode”，为 `0` 才表示“返回到 U-Mode”。
>    - **越权写内核竟然成功**：如果 `SPP=1`，执行 `sret` 后虽然 `PC` 跳到了 `0x01000000`，但 CPU 仍然处于 **S-Mode**！此时 `shell.c` 里的 `*(volatile int *)0x80200000 = 0x1234` 不会触发 Page Fault，而是直接把内核开头的代码改写掉，随后进入死循环！
> 2. **绝对不会踩坏内核**：用户栈顶在 `0x01010020` 左右，向低地址生长；一旦冲破 `0x01000000` 下界，就会踩进 `0x00ffffff` 的**未映射虚拟地址空洞（`PAGE_V = 0`）**。
>    - **硬件立即拦截**：MMU 当场触发 Store Page Fault 陷入 `kernel_entry`，而 `kernel_entry` 第一条指令 `csrrw sp, sscratch, sp` 会立刻切换到独立的 8KB 内核栈处理异常，内核毫发无损。
> 3. **第一，页对齐要求**：`_binary_shell_bin_start` 在内核 `.data` 段中的起始地址未必是 4096 字节对齐的，无法直接传给 `map_page`。
>    - **第二，保护原始镜像模板与内核隔离**：如果直接把内核数据段物理页加上 `PAGE_U | PAGE_W` 映射给用户进程，不仅该进程修改全局变量和压栈会污染原始镜像（导致无法再次创建第二个相同进程），而且等于把紧邻的内核 `.data` 数据暴露给了用户态。

---

## 六、本课通关打卡

- [ ] 我已亲手分步执行 `clang` 与两次 `llvm-objcopy` 命令，并用 `llvm-nm` 验证了 `_binary_shell_bin_size` 的绝对符号属性。
- [ ] 我理解了 `user_entry()` 如何通过设置 `sepc` 与 `sstatus.SPP=0` 借 `sret` 单向降权进入 U-Mode。
- [ ] 我已在 QEMU 中观察到 `sepc=0100000c` 处越权写 `0x80200000` 被硬件 MMU 拦截为 `scause=0000000f`。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS1K-06_PCB控制块switch_context与yield调度]]
- **下一课**：[[OS1K-08_ecall系统调用分发与sepc加4铁律]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

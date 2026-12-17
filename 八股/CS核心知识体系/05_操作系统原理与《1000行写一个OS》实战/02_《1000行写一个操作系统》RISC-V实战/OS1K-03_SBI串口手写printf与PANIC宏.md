---
id: OS1K-03
title: SBI 串口、手写 printf 与 PANIC 宏
aliases:
  - OS1K-03
  - OpenSBI串口输出
  - 裸机手写printf与PANIC
module: 05_操作系统原理与《1000行写一个OS》实战/02_《1000行写一个操作系统》RISC-V实战
source_books:
  - "《Operating System in 1,000 Lines》Ch.5-6 Hello World & C Standard Library"
  - "《RISC-V Supervisor Binary Interface Specification》"
prerequisites:
  - "[[OS1K-02_裸机链接脚本kernel_ld与boot入口]]"
status: todo
estimated_minutes: 35
tags:
  - OS1K
  - SBI
  - printf
  - PANIC
  - 内联汇编
---

# OS1K-03：SBI 串口、手写 printf 与 PANIC 宏

> [!abstract] 🧭 本课定位
> 学完本课，你将打通裸机内核的“第一双眼睛”——用内联汇编向 OpenSBI 借道打印字符，零依赖手写出能免疫 `INT_MIN` 溢出的 `printf`，并封装能报告精确文件名和行号的 `PANIC` 宏。
> - **上一课**：[[OS1K-02_裸机链接脚本kernel_ld与boot入口]] ｜ **下一课**：[[OS1K-04_CSR寄存器stvec与trap_frame现场保存]]
> - **跨学科联动**：[[OS-01_受限直接执行用户态与内核态切换]] | [[OS1K-08_ecall系统调用分发与sepc加4铁律]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在上一课中，我们只能通过 QEMU Monitor 的 `info registers` 盲猜内核有没有跑进 `wfi`。裸机内核没有 `<stdio.h>`，没有 `libc`，一旦逻辑复杂起来，没有日志打印就像蒙着眼睛写代码。

你可能会问：串口芯片 `UART0` 不就在物理地址 `0x10000000` 吗，为什么不直接写驱动？这里有两个现实痛点：
- **硬件芯片千差万别**：直接操作 16550A UART 寄存器需要配置波特率、FIFO 队列并轮询发送就绪位，换块开发板串口地址或芯片型号就会彻底哑巴。
- **分页开启后容易踩雷**：后面开启 Sv32 虚拟内存后，只要内核漏映射了 UART 的 MMIO 物理页，打印一句调试日志反而会触发连环缺页崩溃。

本课采用一条更优雅的路线：**向 M-Mode 固件（OpenSBI）借道打印**——把字符放进约定好的寄存器，敲一声 `ecall` 门铃，让 OpenSBI 代劳写串口；再借助编译器内置的变参原语，手搓零依赖 `printf()` 与 `PANIC()`。

> [!summary] ⚡ 核心结论
> 1. **SBI 调用约定**：S-Mode 内核把参数放 `a0~a5`，函数编号放 `a6`（FID），扩展编号放 `a7`（EID），执行 `ecall` 陷入 M-Mode；返回后错误码在 `a0`，结果值在 `a1`。
> 2. **裸机第一声啼哭 `putchar(ch)`**：调用 Legacy Console Putchar（`eid = 1, fid = 0, a0 = ch`），即可借 OpenSBI 把字符吐到屏幕。
> 3. **无 `libc` 可变参数**：`va_start` / `va_arg` / `va_end` 本质是编译器内置原语（`__builtin_va_*`），在 `-ffreestanding -nostdlib` 裸机下可直接展开使用。
> 4. **`PANIC(fmt, ...)` 宏铁律**：必须用 `do { ... } while (0)` 包裹，利用 `__FILE__`、`__LINE__` 和 `##__VA_ARGS__` 打印崩溃坐标并进入 `wfi` 锁死现场。

---

## 二、核心原理分步讲透

### 2.1 向 OpenSBI 借道打印的跨特权级时序

当你调用一次 `putchar('H')` 时，控制权会在 **S-Mode 内核** 与 **M-Mode OpenSBI** 之间完成一次精准的跨层往返：

```mermaid
sequenceDiagram
    participant K as "OS 内核 (S-Mode)"
    participant CPU as "RISC-V CPU"
    participant SBI as "OpenSBI 固件 (M-Mode)"
    participant UART as "UART0 串口 (0x10000000)"

    K->>K: "装填寄存器: a0='H', a6=0 (FID), a7=1 (EID)"
    K->>CPU: "执行 ecall 指令 (0x00000073)"
    CPU->>SBI: "保存 mepc/mcause，升至 M-Mode 跳入 mtvec"
    SBI->>UART: "轮询 LSR 就绪位并写入 THR='H'"
    SBI->>CPU: "置 a0=0 (成功), mepc += 4, 执行 mret"
    CPU->>K: "降回 S-Mode，继续执行下一条指令"
```

OpenSBI 规定了严格的 **RISC-V SBI 寄存器契约**，任何固件调用都遵循同一张表：

| 寄存器 | 传递方向 | 在 SBI 约定中的职责 | `putchar('H')` 示例值 |
| :--- | :--- | :--- | :--- |
| `a0` (`x10`) | 入参 / 出参 | 入参 0 / 返回错误码 `error`（`0` 代表成功） | 入 `'H'` (`0x48`) / 出 `0` |
| `a1` (`x11`) | 入参 / 出参 | 入参 1 / 返回结果值 `value` | 入 `0` / 出 未用 |
| `a2 ~ a5` | 入参 | 入参 2 ~ 入参 5（不用的填 `0`） | `0` |
| `a6` (`x16`) | 入参 | Function ID (`FID`)，标识扩展内的具体函数 | `0` |
| `a7` (`x17`) | 入参 | Extension ID (`EID`)，标识哪一类 SBI 扩展 | `1`（Legacy Console Putchar） |

### 2.2 模块一：`sbi_call` 与内联汇编三道护身符

把 `sbi_call` 与 `putchar` 从整份代码里单独拆出来，重点看懂每一行约束为什么不能少：

```c
struct sbiret {
    long error;
    long value;
};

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

void putchar(char ch) {
    sbi_call((unsigned char)ch, 0, 0, 0, 0, 0, 0, 1);
}
```

这里有**三道缺一不可的护身符**：
1. **`register long aX __asm__("aX")`**：普通 C 局部变量会被编译器随便塞进任意寄存器，加上 `__asm__("a0")` 后，Clang 必须把 `arg0` 精确放进物理寄存器 `a0`，满足 SBI 硬件约定。
2. **`__volatile__`**：像 `putchar` 根本不关心 `sbi_call` 返回的 `error/value`。如果没有 `__volatile__`，`-O2` 优化器会认为 `ecall` 的输出无人使用，直接把整条 `ecall` 指令删成空气！
3. **`"+r"(a0), "+r"(a1)` 与 `"memory"`**：`+r` 告诉编译器 `a0` 和 `a1` **既作输入又会被固件改写输出**（若写成只读输入 `"r"`，编译器会以为 `ecall` 后 `a0` 值没变）；`"memory"` 则充当内存屏障，禁止编译器把 `ecall` 前后的内存读写指令乱序重排。

### 2.3 模块二：无 `libc` 的 `printf` 与 `INT_MIN` 防溢出技巧

裸机下没有 `<stdarg.h>`，但变参函数（`...`）在 RISC-V 上前 8 个参数放 `a0~a7`、多出的放栈上，规则强耦合于编译器后端，我们直接映射 Clang 内置原语：

```c
#define va_list  __builtin_va_list
#define va_start __builtin_va_start
#define va_end   __builtin_va_end
#define va_arg   __builtin_va_arg
```

在实现 `%d`（有符号十进制整数）和 `%x`（32 位十六进制）时，最隐蔽的坑在于 **`INT_MIN`（`-2147483648`）取负溢出**：

```c
case 'd': {
    int value = va_arg(vargs, int);
    unsigned magnitude = (unsigned)value;
    if (value < 0) {
        putchar('-');
        magnitude = -magnitude;
    }
    unsigned divisor = 1;
    while (magnitude / divisor > 9) {
        divisor *= 10;
    }
    while (divisor > 0) {
        putchar('0' + (char)(magnitude / divisor));
        magnitude %= divisor;
        divisor /= 10;
    }
    break;
}
```

- **为什么不能直接写 `value = -value;`？** 32 位有符号 `int` 的最大值是 `+2147483647`，存不下 `+2147483648`！在 C 语言标准里，对 `INT_MIN` 取负属于**有符号溢出未定义行为（UB）**。开启 `-O2` 后，编译器会假设“正常程序绝不会发生有符号溢出”，从而错误地省略分支或输出乱码。
- **为什么转成 `unsigned magnitude` 就 100% 安全？** C 标准保证无符号整数算术严格按模 $2^{32}$ 回绕：`(unsigned)(-2147483648)` 是 `0x80000000`，对它执行 `-magnitude` 依然得到精确的无符号正值 `2147483648u`（`0x80000000u`），后续除法拆位毫无风险。

对于 `%x` 分支，则只需一个从高位到低位右移 `28, 24, ..., 0` 位的小循环，每次用 `& 0xf` 取出 4 位半字节（nibble），查表 `"0123456789abcdef"[nibble]` 打印 8 位十六进制字符即可。

### 2.4 模块三：`PANIC` 宏与基础库防坑细节

内核遇到致命错误（例如越权异常、物理内存耗尽）时，不能静默继续跑，必须立刻打印案发坐标并冻结现场：

```c
#define PANIC(fmt, ...)                                                         \
    do {                                                                        \
        printf("PANIC: %s:%d: " fmt "\n", __FILE__, __LINE__, ##__VA_ARGS__);   \
        for (;;) {                                                              \
            __asm__ __volatile__("wfi");                                        \
        }                                                                       \
    } while (0)
```

- **为什么套 `do { ... } while (0)`？** 如果直接用 `{ ... }` 包裹，展开 `if (err) PANIC("bad"); else ok();` 时会变成 `if (err) { ... }; else ok();`，大括号后面多出的 `;` 会提前终结 `if`，导致 `else` 直接编译报错；`do { ... } while (0)` 在语法上是单条完整语句，完美吃掉结尾分号且零运行开销。
- **为什么写 `##__VA_ARGS__`？** `##` 是 Clang/GCC 扩展：当你只写 `PANIC("halted")` 不传额外参数时，`##` 会自动吃掉前面的多余逗号，避免语法错误。
- **`__FILE__` 与 `__LINE__`**：为什么 `PANIC` 必须写成宏而不是普通函数？因为如果写成函数，`__FILE__` 和 `__LINE__` 永远只会打印出 `panic()` 函数自己定义的那一行，而不是**出错调用点**的文件名和行号！

> [!note]- 🔎 进阶拓展：Legacy SBI v0.1 vs 现代 SBI v2.0，以及 `ecall` 的双重身份
> - **Legacy Console vs DBCN**：本课使用的 `EID=1` 属于 SBI v0.1 Legacy 扩展，优点是只需 1 个寄存器就能打印字符、所有 QEMU 版本全兼容；现代生产内核则倾向使用 SBI v2.0 的 `DBCN`（Debug Console，`EID=0x4442434E`）一次批量输出整段内存字符串以减少陷入开销。
> - **同一个 `ecall` 为什么既能调固件又能做系统调用？** `ecall` 机器码永远是 `0x00000073`，硬件会根据**执行时所处的特权级**决定陷入哪里：在 **S-Mode** 执行时触发 `cause = 9` 固定陷入 **M-Mode OpenSBI**；在 **U-Mode** 执行时触发 `cause = 8`，因 OpenSBI 已用 `medeleg` 委托给内核，直接陷入 **S-Mode OS 的 `stvec`**。

---

## 三、动手实践：分步拆解与可运行实验

### 3.1 完整可运行源码（拼装版）

本实验包含 `kernel.ld` 和 `kernel_printf.c` 两个文件（其中 `kernel.ld` 沿用上一课的布局，额外导出 `__kernel_base`；`kernel_printf.c` 拼装了上述全部模块以及 `memcpy`/`strcmp` 基础库）。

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
    . += 128 * 1024; /* 128KB 内核启动栈 */
    __stack_top = .;

    . = ALIGN(4096);
    __free_ram = .;
    . += 64 * 1024 * 1024; /* 64MB 物理页池 */
    __free_ram_end = .;
}
```

**2. 裸机内核 `kernel_printf.c`**：

```c
typedef unsigned char uint8_t;
typedef unsigned int  uint32_t;
typedef uint32_t      size_t;

#define NULL ((void *)0)
#define va_list  __builtin_va_list
#define va_start __builtin_va_start
#define va_end   __builtin_va_end
#define va_arg   __builtin_va_arg

extern char __bss[], __bss_end[], __stack_top[];

struct sbiret {
    long error;
    long value;
};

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

void putchar(char ch) {
    sbi_call((unsigned char)ch, 0, 0, 0, 0, 0, 0, 1);
}

void printf(const char *fmt, ...) {
    va_list vargs;
    va_start(vargs, fmt);

    while (*fmt) {
        if (*fmt == '%') {
            fmt++;
            switch (*fmt) {
                case '\0':
                    putchar('%');
                    goto end;
                case '%':
                    putchar('%');
                    break;
                case 's': {
                    const char *s = va_arg(vargs, const char *);
                    if (!s) s = "(null)";
                    while (*s) putchar(*s++);
                    break;
                }
                case 'd': {
                    int value = va_arg(vargs, int);
                    unsigned magnitude = (unsigned)value;
                    if (value < 0) {
                        putchar('-');
                        magnitude = -magnitude;
                    }
                    unsigned divisor = 1;
                    while (magnitude / divisor > 9) {
                        divisor *= 10;
                    }
                    while (divisor > 0) {
                        putchar('0' + (char)(magnitude / divisor));
                        magnitude %= divisor;
                        divisor /= 10;
                    }
                    break;
                }
                case 'x': {
                    uint32_t value = va_arg(vargs, uint32_t);
                    for (int i = 7; i >= 0; i--) {
                        uint32_t nibble = (value >> (i * 4)) & 0xf;
                        putchar("0123456789abcdef"[nibble]);
                    }
                    break;
                }
                default:
                    putchar('%');
                    putchar(*fmt);
                    break;
            }
        } else {
            putchar(*fmt);
        }
        fmt++;
    }
end:
    va_end(vargs);
}

#define PANIC(fmt, ...)                                                         \
    do {                                                                        \
        printf("PANIC: %s:%d: " fmt "\n", __FILE__, __LINE__, ##__VA_ARGS__);   \
        for (;;) {                                                              \
            __asm__ __volatile__("wfi");                                        \
        }                                                                       \
    } while (0)

void *memset(void *buf, int c, size_t n) {
    volatile uint8_t *p = (volatile uint8_t *)buf;
    while (n--) *p++ = (uint8_t)c;
    return buf;
}

void *memcpy(void *dst, const void *src, size_t n) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    const volatile uint8_t *s = (const volatile uint8_t *)src;
    while (n--) *d++ = *s++;
    return dst;
}

int strcmp(const char *s1, const char *s2) {
    while (*s1 && *s1 == *s2) {
        s1++;
        s2++;
    }
    return *(const unsigned char *)s1 - *(const unsigned char *)s2;
}

void kernel_main(void) {
    memset(__bss, 0, (size_t)(__bss_end - __bss));

    printf("\n\nHello %s!\n", "RISC-V OS");
    printf("Boundary test: 1+2=%d, INT_MIN=%d, hex=0x%x, null=%s\n",
           1 + 2, -2147483647 - 1, 0x1234abcd, (const char *)NULL);

    PANIC("booted successfully, halting at line test (code=%d)!", 0);
}

__attribute__((section(".text.boot")))
__attribute__((naked))
void boot(void) {
    __asm__ __volatile__(
        "mv sp, %[st]\n"
        "j kernel_main\n"
        :
        : [st] "r" (__stack_top)
    );
}
```

### 3.2 分步编译、验证与运行

#### 步骤 1：创建实验目录并保存两份源码

```bash
mkdir -p ~/cs-lab/os1k-03 && cd ~/cs-lab/os1k-03
```

- **操作提示**：将上方 **3.1** 的 `kernel.ld` 和 `kernel_printf.c` 分别保存至当前目录。

#### 步骤 2：交叉编译链接生成 `kernel.elf`

这一步干什么：用裸机模式把 `kernel_printf.c` 与 `kernel.ld` 编译链接成最终内核镜像。

```bash
clang -std=c11 -O2 -g3 --target=riscv32-unknown-elf -ffreestanding -nostdlib -fno-stack-protector -fuse-ld=lld -Wl,-Tkernel.ld -o kernel.elf kernel_printf.c
```

- **参数回忆**：`--target=riscv32-unknown-elf -ffreestanding -nostdlib -fno-stack-protector` 是裸机四件套，`-fuse-ld=lld -Wl,-Tkernel.ld` 指定使用 `ld.lld` 按 `kernel.ld` 地址布局链接。
- **预期输出**：命令静默返回 0，当前目录生成 `kernel.elf`。

#### 步骤 3：反汇编确认 `ecall` 机器码已生成

这一步干什么：用 `llvm-objdump` 搜索内核里的 `ecall` 指令及其上下文，验证 `-O2` 优化器没有把 `sbi_call` 删掉。

```bash
llvm-objdump -d kernel.elf | grep -B 4 -A 2 "ecall"
```

- **参数解释**：
  - `-d`：反汇编 `.text` 代码段。
  - `grep -B 4 -A 2 "ecall"`：匹配包含 `ecall` 的行，并打印它**前面 4 行（`-B 4`）**和**后面 2 行（`-A 2`）**，方便看清寄存器是怎么装填的。
- **预期输出与关键字段解读**：
```text
8020003c: 00000813     	li	a6, 0
80200040: 00100893     	li	a7, 1
80200044: 00000073     	ecall
```
可以看到编译器老老实实把 `FID = 0` 装进 `a6`、把 `EID = 1` 装进 `a7`，随后发出机器码 `00000073`（`ecall`），没有任何指令被误优化删除。

#### 步骤 4：启动 QEMU 见证裸机打印与 `PANIC`

这一步干什么：在 QEMU `virt` 上运行 `kernel.elf`，验收 `Hello RISC-V OS!`、`INT_MIN` 边界以及 `PANIC` 行号打印。

```bash
qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot -kernel kernel.elf
```

- **预期终端输出**：
```text
OpenSBI v1.3.1
...
Domain0 Next Address      : 0x0000000080200000
Domain0 Next Mode         : S-mode

Hello RISC-V OS!
Boundary test: 1+2=3, INT_MIN=-2147483648, hex=0x1234abcd, null=(null)
PANIC: kernel_printf.c:143: booted successfully, halting at line test (code=0)!
```
- **怎么看懂输出**：`INT_MIN` 准确打印出 `-2147483648`，空指针安全回退成 `(null)`，最后一行精确报告出了 `kernel_printf.c` 中的调用行号，并停在 `wfi` 节能等待。按 **`Ctrl-A` 松手按 `X`** 退出 QEMU。

### 3.3 微实验：改一行看现象

1. **实验 A（验证 `##__VA_ARGS__` 吞逗号）**：把 `kernel_main()` 最后一行的 `PANIC("booted...", 0);` 改为不带额外参数的 `PANIC("halted");`，重新执行步骤 2 和步骤 4，确认依然零警告编译通过并正确输出 `PANIC: kernel_printf.c:143: halted`。
2. **实验 B（观察 `INT_MIN` 直接取负的后果）**：把 `%d` 分支里的 `unsigned magnitude = (unsigned)value;` 临时改成 `int magnitude = value;`，重新编译运行，观察 `-2147483648` 如何在 `-O2` 下输出异常乱码（验证完请改回 `unsigned`）。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：`%d` 对 `INT_MIN` 直接取反触发有符号溢出 UB

```diff
  case 'd': {
      int value = va_arg(vargs, int);
-     if (value < 0) { putchar('-'); value = -value; } // ❌ -(-2147483648) 超出 int 上限属未定义行为
+     unsigned magnitude = (unsigned)value;
+     if (value < 0) { putchar('-'); magnitude = -magnitude; } // ✅ 无符号模 2^32 取反 100% 安全
```

**原因分析**：32 位补码最大正数只有 `+2147483647`，直接对 `INT_MIN` 取负属于未定义行为，`-O2` 优化器会直接按“不会溢出”推理，导致打印出乱码或符号错乱。

### 4.2 踩坑 2：坑位 2：内联汇编漏写 `__volatile__`、`"+r"` 或 `"memory"` 约束

```diff
- __asm__("ecall" : "=r"(a0) : "r"(a0), "r"(a7)); // ❌ 漏 volatile、漏 a1 写声明、漏 memory 屏障
+ __asm__ __volatile__("ecall"
+                      : "+r"(a0), "+r"(a1)
+                      : "r"(a2), "r"(a3), "r"(a4), "r"(a5), "r"(a6), "r"(a7)
+                      : "memory");                // ✅ 禁止删指令，准确标记读写寄存器与内存屏障
```

**原因分析**：在 `putchar` 这类忽略返回值的调用中，漏写 `__volatile__` 会导致 `ecall` 被 `-O2` 整个删掉；漏写 `"+r"(a1)` 或 `"memory"` 则会让编译器使用被固件改写前的脏寄存器或重排内存访问。

---

## 五、自测与面试追问

**1. 为什么 `PANIC` 宏不能直接写成 `{ printf(...); while(1){} }`，非要套一层 `do { ... } while (0)`？**
**2. 为什么在 `-nostdlib` 裸机环境下，`__builtin_va_list` 依然能正常编译通过？**
**3. `sbi_call` 里的 `ecall` 和后续用户态系统调用里的 `ecall` 是同一条指令吗？CPU 怎么区分？**
---

> [!tip]- 💡 点击查看解析
> 1. **分号吞噬导致 `else` 语法崩塌**：若写成 `{ ... }`，当代码出现 `if (err) PANIC("bad"); else ok();` 时，宏展开为 `if (err) { ... }; else ok();`，大括号后的 `;` 会把 `if` 语句提前结束，编译器直接报 `expected expression before 'else'` 错误。
>    - **`do { ... } while (0)` 完美融合**：它在 C 语法上是一条完整单句，能安全吃掉结尾分号，内部还能声明局部变量，且编译器会彻底消除 `while(0)` 跳转，零运行开销。
> 2. **ABI 强耦合无法纯 C 手写**：RISC-V 变参调用中，前 8 个参数通过 `a0~a7` 寄存器传递、超出部分放在栈上，且 64 位参数涉及寄存器对齐规则，只有编译器后端最清楚寄存器分配布局。
>    - **编译期直接内联展开**：`__builtin_va_*` 是 Clang/GCC 内建原语，在编译期直接翻译为栈偏移与寄存器读取指令，完全不依赖任何外部 `.a`/`.so` 库文件。
> 3. **完全同一条硬件指令**：机器码都是 `0x00000073`，CPU 硬件根据**执行 `ecall` 当下所处的特权级**自动生成不同的 `cause` 异常码：
>    - **S-Mode 执行 `ecall`**：固定生成 `cause = 9`（不可委托给 S-Mode），CPU 硬件自动升权陷入 **M-Mode OpenSBI** 处理固件请求。
>    - **U-Mode 执行 `ecall`**：生成 `cause = 8`，由于 OpenSBI 启动时已设置 `medeleg` 把第 8 位委托给 S-Mode，硬件直接跳过 M-Mode 陷入 **S-Mode OS 内核的 `stvec`**。

---

## 六、本课通关打卡

- [ ] 我已在 QEMU 中成功打印出裸机 `Hello RISC-V OS!`、`INT_MIN=-2147483648`、十六进制与带文件名/行号的 `PANIC` 日志。
- [ ] 我记住了 RISC-V SBI 调用约定（`a0~a5` 入参、`a6` FID、`a7` EID、`a0/a1` 返回值）和 `sbi_call` 三道内联汇编护身符的作用。
- [ ] 我能徒手写出免疫 `INT_MIN` 溢出的 `%d` 解析逻辑，以及 `do { ... } while (0)` 安全 `PANIC` 宏。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS1K-02_裸机链接脚本kernel_ld与boot入口]]
- **下一课**：[[OS1K-04_CSR寄存器stvec与trap_frame现场保存]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

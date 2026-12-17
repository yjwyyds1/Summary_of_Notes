---
id: OS1K-08
title: ecall 系统调用分发与 sepc 加 4 铁律
aliases: [OS1K-08, RISC-V系统调用实现, ecall与sepc加4铁律]
module: 05_操作系统原理与《1000行写一个OS》实战/02_《1000行写一个操作系统》RISC-V实战
source_books:
  - "《Operating System in 1,000 Lines》Ch.13 System Call"
  - "《Operating Systems: Three Easy Pieces (OSTEP)》Ch.6 Limited Direct Execution"
prerequisites: ["[[OS1K-04_CSR寄存器stvec与trap_frame现场保存]]", "[[OS1K-07_用户态构建user_ld与sret进入U-Mode]]"]
status: todo
estimated_minutes: 45
tags: [OS1K, Syscall, ecall, sepc, RISC-V]
---

# OS1K-08：ecall 系统调用分发与 sepc 加 4 铁律

> [!abstract] 🧭 本课定位
> 学完本课，你将打通用户态与内核态之间的唯一合法受控通道——用 `ecall` 实现 `SYS_PUTCHAR`、`SYS_GETCHAR` 与 `SYS_EXIT` 三大系统调用，让 U-Mode 用户程序安全打印字符、读取键盘输入并优雅退出。
> - **上一课**：[[OS1K-07_用户态构建user_ld与sret进入U-Mode]] ｜ **下一课**：[[OS1K-09_VirtIO-Blk磁盘驱动与Virtqueue队列]]
> - **跨学科联动**：[[OS-01_受限直接执行用户态与内核态切换]] | [[OS1K-03_SBI串口手写printf与PANIC宏]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 被锁死在沙箱里的用户程序：连一个字符都打印不出来

上一课我们用 `sret` 和 `PAGE_U` 权限位把用户程序 `shell.c` 关进了安全的 U-Mode 沙箱，但也带来了新问题：
- 用户程序既不能直接访问内核的串口硬件寄存器（没有 `PAGE_U` 会当场 Page Fault），也不能直接调用 OpenSBI（OpenSBI 要求调用者至少处于 S-Mode）。
- 如果一个用户程序既不能输出字符、又不能读取键盘输入，甚至跑完了都没法通知内核销毁自己，那它就只是一个毫无用处的“黑盒孤岛”。

### 1.2 核心破局思路：硬件门铃 `ecall` + 内核柜台分发 `handle_syscall`

操作系统如何在**绝不放开硬件权限**的前提下，安全地替用户程序办事？答案是设立“银行防弹玻璃窗口”——**系统调用（System Call）**：
1. **用户态按门铃递单子（`ecall`）**：用户程序把“要办什么业务（系统调用号）”放进寄存器 `a3`，把参数放进 `a0~a2`，然后执行 **`ecall`** 指令。
2. **硬件自动提权并跳入固定入口**：CPU 硬件一看到 `ecall`，立刻将特权级从 U-Mode 提升到 S-Mode，把 `scause` 设为 `8`（Environment call from U-mode），把当前 `ecall` 指令地址存入 `sepc`，并强制跳往内核预设的唯一入口 `stvec`（`kernel_entry`）。
3. **内核办完事改写 `f->a0` 并 `sepc += 4` 返回**：内核检查 `scause == 8` 后转交 `handle_syscall(f)`，把结果写入栈上快照 `f->a0`，**手动将 `sepc` 加 4 跳过这条 `ecall` 指令**，最后 `sret` 退回 U-Mode！

> [!summary] ⚡ 核心结论
> - **用户态 `syscall()` 传参约定**：`a3` 传系统调用号（`sysno`），`a0~a2` 传最多 3 个参数，执行 `ecall` 触发 `scause == 8` 陷入 S-Mode 内核。
> - **`sepc += 4` 铁律**：RISC-V 硬件规定异常发生时 `sepc` 指向触发异常的 `ecall` 指令本身；系统调用完成后必须 `sepc += 4`，否则 `sret` 回去又会重复执行同一条 `ecall` 陷入无限死循环！
> - **返回值必须写进 `trap_frame->a0`**：`kernel_entry` 在 `sret` 前会从内核栈 `trap_frame` 恢复全部 31 个寄存器，因此系统调用返回值必须写进 `f->a0` 而非靠 C 函数 `return`。
> - **`sepc` 局部变量备份与协作等待**：`handle_trap` 一进来必须把 `READ_CSR(sepc)` 存入栈上局部变量 `user_pc`；`SYS_GETCHAR` 未读到按键时调 `yield()` 让出 CPU，避免单进程死等卡死整机。

---

## 二、核心原理分步讲透

### 2.1 一次 `putchar('H')` 系统调用的完整往返时序

```mermaid
sequenceDiagram
    participant U as "用户程序 (U-Mode)"
    participant HW as "RISC-V CPU 硬件"
    participant K as "OS 内核 (S-Mode)"

    U->>U: "装填寄存器: a0='H', a3=SYS_PUTCHAR(1)"
    U->>HW: "执行 ecall (假设位于 PC = 0x01000040)"
    HW->>K: "硬件原子动作: sepc=0x01000040, scause=8, 切 S-Mode 跳 stvec"
    K->>K: "kernel_entry: csrrw 换内核栈 -> 保存 31 个寄存器至 trap_frame"
    K->>K: "handle_trap: 读 sepc 存局部变量 user_pc -> 见 scause==8 调 handle_syscall"
    K->>K: "handle_syscall: 经 OpenSBI 打印 f->a0 ('H') -> 写回结果 f->a0 = 0"
    K->>K: "handle_trap: user_pc += 4 (0x01000044) -> 写回 sepc"
    K->>HW: "kernel_entry: 从 trap_frame 恢复 31 个寄存器 -> 执行 sret"
    HW->>U: "降权回 U-Mode, PC=0x01000044, a0=0 继续往下跑!"
```

### 2.2 为什么 `ecall` 必须 `sepc += 4`，而缺页异常 Page Fault 绝不能加 4？

在 RISC-V 架构中，无论是同步异常（Page Fault、非法指令）还是主动系统调用（`ecall`），硬件都会把 **`sepc` 设为当前那条指令本身的地址**。但内核在处理完之后是否要给 `sepc` 加 4，取决于**“返回用户态后，这条指令是应该跳过，还是应该重新执行一遍？”**

| 陷入类型 | `sepc` 记录的指令 | 触发原因 | 内核处理完后如何修改 `sepc` | `sret` 返回后的行为 |
| :--- | :--- | :--- | :--- | :--- |
| **系统调用 (`scause = 8`)** | `0x01000040: ecall` | 用户主动请求内核服务，**该指令使命已达成** | **必须 `sepc += 4`** (`0x01000044`) | 跳过 `ecall`，执行下一条指令读取返回值 `a0` |
| **缺页异常 (`scause = 12/13/15`)** | `0x01000080: lw a0, 0(t0)` | 页表尚未映射，**该条访存指令根本没执行成功** | **保持 `sepc` 不变** (`0x01000080`) | 内核补齐页表映射后，回到 `0x01000080` **重试这条 `lw`**！ |

### 2.3 为什么必须把 `sepc` 先存进局部变量 `user_pc`，再调 `handle_syscall`？

仔细观察 `handle_trap` 的写法：
```c
uint32_t user_pc = READ_CSR(sepc); // 1. 必须在调用 handle_syscall 之前读进局部变量！
if (scause == SCAUSE_ECALL) {
    handle_syscall(f);             // 2. 内部在 SYS_GETCHAR 时可能会调用 yield()！
    user_pc += 4;
}
WRITE_CSR(sepc, user_pc);          // 3. 返回前把局部变量写回硬件 sepc
```
- **背后的并发玄机**：CPU 里只有**唯一一个**硬件 `sepc` 寄存器！
- 当进程 A 调用 `SYS_GETCHAR` 等待键盘输入时，`handle_syscall` 会调用 `yield()` 切换到进程 B；而进程 B 在运行过程中如果也触发了 `ecall` 或异常，**硬件 `sepc` 就会被进程 B 的地址覆盖掉**！
- 因为每个进程都有自己独立的 8KB 内核栈，我们在 `yield()` 发生前先把 `sepc` 读入当前进程内核栈上的局部变量 `user_pc`，等将来切回进程 A 时再把 `user_pc + 4` 写回 `sepc`，就彻底免疫了多进程切换导致的 CSR 寄存器串台！

> [!note]- 🔎 进阶拓展：U $\rightarrow$ S $\rightarrow$ M 三级 `ecall` 嵌套为什么不会互相覆盖？
> - 细心的读者会发现：用户态 `putchar` 执行了 `ecall` 陷入 S-Mode 内核；而 S-Mode 内核在处理 `SYS_PUTCHAR` 时，又调用 `sbi_call` 执行了一条 `ecall` 陷入 M-Mode 的 OpenSBI！连续两条 `ecall` 为什么不会把返回地址冲掉？
> - **硬件分层的精妙之处**：U-Mode 执行 `ecall` 陷入 S-Mode 时，硬件写的是 **S-Mode CSR（`sepc`、`scause=8`、`sstatus.SPP=0`）**；而 S-Mode 执行 `ecall` 陷入 M-Mode 时，硬件写的是另一套物理独立的 **M-Mode CSR（`mepc`、`mcause=9`、`mstatus.MPP=1`）**！OpenSBI 执行 `mret` 读 `mepc` 回到内核，内核执行 `sret` 读 `sepc` 回到用户态，两层现场井水不犯河水。

---

## 三、动手实践：分步拆解与可运行实验

### 3.1 核心模块逐段拆解

#### 模块 1：用户态发起系统调用的门户函数 `syscall()`（`user.c`）

```c
int syscall(int sysno, int arg0, int arg1, int arg2) {
    register int a0 __asm__("a0") = arg0, a1 __asm__("a1") = arg1;
    register int a2 __asm__("a2") = arg2, a3 __asm__("a3") = sysno;

    __asm__ __volatile__("ecall"
                         : "+r"(a0)                  // "+r" 表示 a0 既是输入参数，又是被内核改写的输出返回值！
                         : "r"(a1), "r"(a2), "r"(a3) // a1, a2, a3 作为只读输入寄存器传入
                         : "memory");
    return a0;
}
```

- **为什么 `a0` 的约束必须写 `"+r"(a0)` 而不是 `": "r"(a0)"`？** 在 GCC/Clang 内联汇编中，`+r` 表示该寄存器**既读又写（Read-Write）**。如果写成只读输入 `"r"(a0)`，开启 `-O2` 优化的编译器会认为 `ecall` 不会改变 `a0` 的值，从而在 `return a0;` 时直接返回传入的旧 `arg0`，导致系统调用返回值彻底丢失！

#### 模块 2：同源 `printf` 在用户态与内核态的“多态复用”（`common.c`）

我们在 `common.c` 中只写了一份 `printf()`，它内部只依赖一个外部函数 `void putchar(char ch);`：
- 当 `common.c` 与 **`kernel.c`** 一起链接成 `kernel.elf` 时，`printf` 调的是 `kernel.c` 里的 `putchar`（通过 `sbi_call` 请求 OpenSBI 输出）。
- 当 `common.c` 与 **`user.c`** 一起链接成 `shell.elf` 时，`printf` 调的是 `user.c` 里的 `putchar`（通过 `syscall(SYS_PUTCHAR, ch, 0, 0)` 发起 `ecall`）！

#### 模块 3：内核态三大系统调用分发器 `handle_syscall()`（`kernel.c`）

```c
void handle_syscall(struct trap_frame *f) {
    switch (f->a3) {
        case SYS_PUTCHAR:
            putchar((char)f->a0);
            f->a0 = 0;
            break;
        case SYS_GETCHAR:
            while (1) {
                long ch = getchar_sbi();
                if (ch >= 0) { f->a0 = (uint32_t)ch; break; } // 读到按键写进 trap_frame->a0
                yield(); // 尚未按键（ch == -1）时主动让出 CPU，绝不死锁霸占单核
            }
            break;
        case SYS_EXIT:
            printf("process %d exited\n", current_proc->pid);
            current_proc->state = PROC_EXITED; // 标记为已退出，调度器将不再选中它
            yield();                           // 永久切走，永不返回！
            PANIC("unreachable after SYS_EXIT");
        default:
            PANIC("unexpected syscall a3=%x", f->a3);
    }
}
```

---

### 3.2 完整可运行实验：分步命令与逐参数详解

#### 步骤 1：创建实验目录与全部源码文件

- **这一步干什么**：建立 `~/cs-lab/os1k-08` 工作区，复制上一课的 `kernel.ld`、`user.ld`，并准备 `common.h`、`common.c`、`user.c`、`shell.c`、`kernel.c`。

```bash
mkdir -p ~/cs-lab/os1k-08 && cd ~/cs-lab/os1k-08
```

- **参数解释**：创建并进入本课独立实验目录（请先将上一课的 `kernel.ld` 与 `user.ld` 复制到当前目录）。

**1. 公共头文件 `common.h` 与公共库 `common.c`**：

```c
// common.h
#pragma once
typedef unsigned char uint8_t;
typedef unsigned int  uint32_t;
typedef uint32_t size_t, paddr_t, vaddr_t;
#define NULL ((void *)0)
#define va_list __builtin_va_list
#define va_start __builtin_va_start
#define va_end __builtin_va_end
#define va_arg __builtin_va_arg
#define is_aligned(value, align) __builtin_is_aligned(value, align)
#define PAGE_SIZE 4096
#define SYS_PUTCHAR 1
#define SYS_GETCHAR 2
#define SYS_EXIT 3
void putchar(char ch); void printf(const char *fmt, ...);
void *memset(void *buf, int c, size_t n); void *memcpy(void *dst, const void *src, size_t n);
```

```c
// common.c
#include "common.h"
void *memset(void *buf, int c, size_t n) { volatile uint8_t *p = (volatile uint8_t *)buf; while (n--) *p++ = (uint8_t)c; return buf; }
void *memcpy(void *dst, const void *src, size_t n) { volatile uint8_t *d = (volatile uint8_t *)dst; const volatile uint8_t *s = (const volatile uint8_t *)src; while (n--) *d++ = *s++; return dst; }

void printf(const char *fmt, ...) {
    va_list vargs; va_start(vargs, fmt);
    while (*fmt) {
        if (*fmt == '%') {
            fmt++;
            switch (*fmt) {
                case '\0': putchar('%'); goto end;
                case '%':  putchar('%'); break;
                case 'c':  putchar((char)va_arg(vargs, int)); break;
                case 's': { const char *s = va_arg(vargs, const char *); if (!s) s = "(null)"; while (*s) putchar(*s++); break; }
                case 'd': {
                    int val = va_arg(vargs, int); unsigned mag = (unsigned)val, div = 1;
                    if (val < 0) { putchar('-'); mag = -mag; }
                    while (mag / div > 9) div *= 10;
                    while (div > 0) { putchar('0' + (char)(mag / div)); mag %= div; div /= 10; }
                    break;
                }
                case 'x': { uint32_t val = va_arg(vargs, uint32_t); for (int i = 7; i >= 0; i--) putchar("0123456789abcdef"[(val >> (i * 4)) & 0xf]); break; }
            }
        } else putchar(*fmt);
        fmt++;
    }
end: va_end(vargs);
}
```

**2. 用户态系统调用封装库 `user.c` 与交互程序 `shell.c`**：

```c
// user.c
#include "common.h"
extern char __stack_top[];
int syscall(int sysno, int arg0, int arg1, int arg2) {
    register int a0 __asm__("a0") = arg0, a1 __asm__("a1") = arg1, a2 __asm__("a2") = arg2, a3 __asm__("a3") = sysno;
    __asm__ __volatile__("ecall" : "+r"(a0) : "r"(a1), "r"(a2), "r"(a3) : "memory"); return a0;
}
void putchar(char ch) { syscall(SYS_PUTCHAR, (unsigned char)ch, 0, 0); }
int  getchar(void)    { return syscall(SYS_GETCHAR, 0, 0, 0); }
__attribute__((noreturn)) void exit(void) { syscall(SYS_EXIT, 0, 0, 0); for (;;); }
__attribute__((section(".text.start"))) __attribute__((naked)) void start(void) { __asm__ __volatile__("mv sp, %[st]\ncall main\ncall exit\n" : : [st] "r" (__stack_top)); }
```

```c
// shell.c
#include "common.h"
int getchar(void); __attribute__((noreturn)) void exit(void);
void main(void) {
    printf("Hello World from User Mode (U-Mode) via ecall!\nPress any key in terminal to test SYS_GETCHAR: ");
    int ch = getchar();
    printf("\nGot char '%c' (ASCII=%d) from kernel! Exiting now...\n", (char)ch, ch); exit();
}
```

**3. 内核源码 `kernel.c`**：

```c
// kernel.c
#include "common.h"
#define SATP_SV32 (1u << 31)
#define PAGE_V 1
#define PAGE_R 2
#define PAGE_W 4
#define PAGE_X 8
#define PAGE_U 16
#define USER_BASE 0x1000000
#define SSTATUS_SPIE (1 << 5)
#define SCAUSE_ECALL 8
#define PROCS_MAX 8
enum { PROC_UNUSED = 0, PROC_RUNNABLE = 1, PROC_EXITED = 2 };

extern char __kernel_base[], __bss[], __bss_end[], __stack_top[], __free_ram[], __free_ram_end[], _binary_shell_bin_start[], _binary_shell_bin_size[];
#define READ_CSR(reg) ({ uint32_t __tmp; __asm__ __volatile__("csrr %0, " #reg : "=r"(__tmp)); __tmp; })
#define WRITE_CSR(reg, value) do { uint32_t __tmp = (value); __asm__ __volatile__("csrw " #reg ", %0" ::"r"(__tmp)); } while (0)
#define PANIC(fmt, ...) do { printf("PANIC: %s:%d: " fmt "\n", __FILE__, __LINE__, ##__VA_ARGS__); for (;;) __asm__ __volatile__("wfi"); } while (0)

struct sbiret { long error; long value; };
static struct sbiret sbi_call(long a0_, long a1_, long a2_, long a3_, long a4_, long a5_, long fid, long eid) {
    register long a0 __asm__("a0") = a0_, a1 __asm__("a1") = a1_, a2 __asm__("a2") = a2_, a3 __asm__("a3") = a3_;
    register long a4 __asm__("a4") = a4_, a5 __asm__("a5") = a5_, a6 __asm__("a6") = fid, a7 __asm__("a7") = eid;
    __asm__ __volatile__("ecall" : "+r"(a0), "+r"(a1) : "r"(a2), "r"(a3), "r"(a4), "r"(a5), "r"(a6), "r"(a7) : "memory");
    return (struct sbiret){ .error = a0, .value = a1 };
}
void putchar(char ch) { sbi_call((unsigned char)ch, 0, 0, 0, 0, 0, 0, 1); }
static long getchar_sbi(void) { return sbi_call(0, 0, 0, 0, 0, 0, 0, 2).error; }

paddr_t alloc_pages(uint32_t n) {
    static paddr_t next_paddr = (paddr_t)__free_ram;
    paddr_t paddr = next_paddr; next_paddr += n * PAGE_SIZE;
    if (next_paddr > (paddr_t)__free_ram_end) PANIC("out of memory");
    memset((void *)paddr, 0, n * PAGE_SIZE); return paddr;
}
void map_page(uint32_t *table1, uint32_t vaddr, paddr_t paddr, uint32_t flags) {
    if (!is_aligned(vaddr, PAGE_SIZE) || !is_aligned(paddr, PAGE_SIZE)) PANIC("unaligned address");
    uint32_t vpn1 = (vaddr >> 22) & 0x3ff;
    if ((table1[vpn1] & PAGE_V) == 0) { uint32_t pt_paddr = alloc_pages(1); table1[vpn1] = ((pt_paddr / PAGE_SIZE) << 10) | PAGE_V; }
    uint32_t vpn0 = (vaddr >> 12) & 0x3ff, *table0 = (uint32_t *)((table1[vpn1] >> 10) * PAGE_SIZE);
    table0[vpn0] = ((paddr / PAGE_SIZE) << 10) | flags | PAGE_V;
}
struct process { int pid; int state; vaddr_t sp; uint32_t *page_table; uint8_t stack[8192]; };
static struct process procs[PROCS_MAX], *current_proc, *idle_proc;
__attribute__((naked)) void switch_context(uint32_t *prev_sp, uint32_t *next_sp) {
    __asm__ __volatile__(
        "addi sp, sp, -13 * 4\n" "sw ra, 0*4(sp)\n"
        "sw s0, 1*4(sp)\n" "sw s1, 2*4(sp)\n" "sw s2, 3*4(sp)\n" "sw s3, 4*4(sp)\n" "sw s4, 5*4(sp)\n" "sw s5, 6*4(sp)\n"
        "sw s6, 7*4(sp)\n" "sw s7, 8*4(sp)\n" "sw s8, 9*4(sp)\n" "sw s9, 10*4(sp)\n" "sw s10,11*4(sp)\n" "sw s11,12*4(sp)\n"
        "sw sp, (a0)\n" "lw sp, (a1)\n" "lw ra, 0*4(sp)\n"
        "lw s0, 1*4(sp)\n" "lw s1, 2*4(sp)\n" "lw s2, 3*4(sp)\n" "lw s3, 4*4(sp)\n" "lw s4, 5*4(sp)\n" "lw s5, 6*4(sp)\n"
        "lw s6, 7*4(sp)\n" "lw s7, 8*4(sp)\n" "lw s8, 9*4(sp)\n" "lw s9, 10*4(sp)\n" "lw s10,11*4(sp)\n" "lw s11,12*4(sp)\n"
        "addi sp, sp, 13 * 4\n" "ret\n"
    );
}
void yield(void) {
    struct process *next = idle_proc;
    for (int i = 0; i < PROCS_MAX; i++) {
        struct process *p = &procs[(current_proc->pid + i) % PROCS_MAX];
        if (p->state == PROC_RUNNABLE && p->pid > 0) { next = p; break; }
    }
    if (next == current_proc) return;
    __asm__ __volatile__("sfence.vma\ncsrw satp, %[satp]\nsfence.vma\ncsrw sscratch, %[sscratch]\n"
        : : [satp] "r" (SATP_SV32 | ((uint32_t)next->page_table / PAGE_SIZE)), [sscratch] "r" ((uint32_t)&next->stack[sizeof(next->stack)]));
    struct process *prev = current_proc; current_proc = next; switch_context(&prev->sp, &next->sp);
}
struct trap_frame { uint32_t ra, gp, tp, t0, t1, t2, t3, t4, t5, t6, a0, a1, a2, a3, a4, a5, a6, a7, s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, sp; } __attribute__((packed));
void handle_syscall(struct trap_frame *f) {
    switch (f->a3) {
        case SYS_PUTCHAR: putchar((char)f->a0); f->a0 = 0; break;
        case SYS_GETCHAR: while (1) { long ch = getchar_sbi(); if (ch >= 0) { f->a0 = (uint32_t)ch; break; } yield(); } break;
        case SYS_EXIT: printf("process %d exited\n", current_proc->pid); current_proc->state = PROC_EXITED; yield(); PANIC("unreachable");
        default: PANIC("unexpected syscall a3=%x (pid=%d)", f->a3, current_proc->pid);
    }
}
void handle_trap(struct trap_frame *f) {
    uint32_t scause = READ_CSR(scause), stval = READ_CSR(stval), user_pc = READ_CSR(sepc);
    if (scause == SCAUSE_ECALL) { handle_syscall(f); user_pc += 4; }
    else PANIC("unexpected trap scause=%x, stval=%x, sepc=%x", scause, stval, user_pc);
    WRITE_CSR(sepc, user_pc);
}

__attribute__((naked)) __attribute__((aligned(4))) void kernel_entry(void) {
    __asm__ __volatile__(
        "csrrw sp, sscratch, sp\n" "addi sp, sp, -4 * 31\n"
        "sw ra, 4*0(sp)\n"  "sw gp, 4*1(sp)\n"  "sw tp, 4*2(sp)\n"  "sw t0, 4*3(sp)\n"  "sw t1, 4*4(sp)\n"  "sw t2, 4*5(sp)\n"
        "sw t3, 4*6(sp)\n"  "sw t4, 4*7(sp)\n"  "sw t5, 4*8(sp)\n"  "sw t6, 4*9(sp)\n"  "sw a0, 4*10(sp)\n" "sw a1, 4*11(sp)\n"
        "sw a2, 4*12(sp)\n" "sw a3, 4*13(sp)\n" "sw a4, 4*14(sp)\n" "sw a5, 4*15(sp)\n" "sw a6, 4*16(sp)\n" "sw a7, 4*17(sp)\n"
        "sw s0, 4*18(sp)\n" "sw s1, 4*19(sp)\n" "sw s2, 4*20(sp)\n" "sw s3, 4*21(sp)\n" "sw s4, 4*22(sp)\n" "sw s5, 4*23(sp)\n"
        "sw s6, 4*24(sp)\n" "sw s7, 4*25(sp)\n" "sw s8, 4*26(sp)\n" "sw s9, 4*27(sp)\n" "sw s10,4*28(sp)\n" "sw s11,4*29(sp)\n"
        "csrr a0, sscratch\n" "sw a0, 4*30(sp)\n" "addi a0, sp, 4 * 31\n" "csrw sscratch, a0\n" "mv a0, sp\n" "call handle_trap\n"
        "lw ra, 4*0(sp)\n"  "lw gp, 4*1(sp)\n"  "lw tp, 4*2(sp)\n"  "lw t0, 4*3(sp)\n"  "lw t1, 4*4(sp)\n"  "lw t2, 4*5(sp)\n"
        "lw t3, 4*6(sp)\n"  "lw t4, 4*7(sp)\n"  "lw t5, 4*8(sp)\n"  "lw t6, 4*9(sp)\n"  "lw a0, 4*10(sp)\n" "lw a1, 4*11(sp)\n"
        "lw a2, 4*12(sp)\n" "lw a3, 4*13(sp)\n" "lw a4, 4*14(sp)\n" "lw a5, 4*15(sp)\n" "lw a6, 4*16(sp)\n" "lw a7, 4*17(sp)\n"
        "lw s0, 4*18(sp)\n" "lw s1, 4*19(sp)\n" "lw s2, 4*20(sp)\n" "lw s3, 4*21(sp)\n" "lw s4, 4*22(sp)\n" "lw s5, 4*23(sp)\n"
        "lw s6, 4*24(sp)\n" "lw s7, 4*25(sp)\n" "lw s8, 4*26(sp)\n" "lw s9, 4*27(sp)\n" "lw s10,4*28(sp)\n" "lw s11,4*29(sp)\n"
        "lw sp, 4*30(sp)\n" "sret\n"
    );
}

__attribute__((naked)) void user_entry(void) { __asm__ __volatile__("csrw sepc, %[sepc]\ncsrw sstatus, %[sstatus]\nsret\n" : : [sepc] "r" (USER_BASE), [sstatus] "r" (SSTATUS_SPIE)); }

struct process *create_process(const void *image, size_t image_size) {
    struct process *proc = NULL; int i;
    for (i = 0; i < PROCS_MAX; i++) { if (procs[i].state == PROC_UNUSED) { proc = &procs[i]; break; } }
    if (!proc) PANIC("no free process slots");
    uint32_t *sp = (uint32_t *)&proc->stack[sizeof(proc->stack)];
    for (int k = 0; k < 12; k++) *--sp = 0;
    *--sp = (uint32_t)(image ? user_entry : NULL);
    uint32_t *page_table = (uint32_t *)alloc_pages(1);
    for (paddr_t p = (paddr_t)__kernel_base; p < (paddr_t)__free_ram_end; p += PAGE_SIZE) map_page(page_table, p, p, PAGE_R | PAGE_W | PAGE_X);
    for (uint32_t off = 0; off < image_size; off += PAGE_SIZE) {
        paddr_t page = alloc_pages(1);
        size_t remaining = image_size - off, copy_size = PAGE_SIZE <= remaining ? PAGE_SIZE : remaining;
        memcpy((void *)page, (const uint8_t *)image + off, copy_size);
        map_page(page_table, USER_BASE + off, page, PAGE_U | PAGE_R | PAGE_W | PAGE_X);
    }
    proc->pid = i + 1; proc->state = PROC_RUNNABLE; proc->sp = (uint32_t)sp; proc->page_table = page_table; return proc;
}

void kernel_main(void) {
    memset(__bss, 0, (size_t)(__bss_end - __bss)); WRITE_CSR(stvec, (uint32_t)kernel_entry);
    idle_proc = create_process(NULL, 0); idle_proc->pid = 0; current_proc = idle_proc;
    create_process(_binary_shell_bin_start, (size_t)_binary_shell_bin_size); yield();
    PANIC("switched to idle process");
}
__attribute__((section(".text.boot"))) __attribute__((naked)) void boot(void) { __asm__ __volatile__("mv sp, %[st]\nj kernel_main\n" : : [st] "r" (__stack_top)); }
```

#### 步骤 2：编译用户态程序 `shell.elf` 并打包为 `shell.bin.o`

- **这一步干什么**：将用户态三件套 `shell.c`、`user.c`、`common.c` 编译链接到 `0x01000000`，并转化为可嵌入内核的 `shell.bin.o`。

```bash
clang -std=c11 -O2 -g3 --target=riscv32-unknown-elf -ffreestanding -nostdlib \
  -fno-stack-protector -fuse-ld=lld -Wl,-Tuser.ld -o shell.elf shell.c user.c common.c
```

- **参数解释**：把 `shell.c`（业务逻辑）、`user.c`（`ecall` 封装）、`common.c`（`printf` 实现）一起按 `user.ld` 链接为 `shell.elf`。

接着执行两步 `llvm-objcopy` 生成 `shell.bin.o`：

```bash
llvm-objcopy --set-section-flags .bss=alloc,contents -O binary shell.elf shell.bin && \
llvm-objcopy -Ibinary -Oelf32-littleriscv shell.bin shell.bin.o
```

- **参数解释**：第一条命令将 `.bss` 与 64KB 用户栈实体化提取为纯二进制 `shell.bin`；第二条命令将其封装为 32 位 RISC-V 目标文件 `shell.bin.o`。

#### 步骤 3：编译链接内核镜像 `kernel.elf`

- **这一步干什么**：把 `kernel.c`、`common.c` 与刚才生成的 `shell.bin.o` 链接成最终的 `kernel.elf`。

```bash
clang -std=c11 -O2 -g3 --target=riscv32-unknown-elf -ffreestanding -nostdlib \
  -fno-stack-protector -fuse-ld=lld -Wl,-Tkernel.ld -o kernel.elf kernel.c common.c shell.bin.o
```

- **参数解释**：注意这里 `common.c` 被再次编译并与 `kernel.c` 链接，此时 `common.c` 里的 `printf` 会自动绑定到 `kernel.c` 的 SBI 版 `putchar`。

#### 步骤 4：启动 QEMU 并敲击键盘验证三大系统调用

- **这一步干什么**：运行 `kernel.elf`，在终端敲入任意按键（如 `k`），验证 `SYS_PUTCHAR`、`SYS_GETCHAR` 与 `SYS_EXIT` 全流程。

```bash
qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot -kernel kernel.elf
```

- **预期输出与关键字段解读**（看到提示后按键盘 `k` 键）：

```text
Hello World from User Mode (U-Mode) via ecall!
Press any key in terminal to test SYS_GETCHAR: k
Got char 'k' (ASCII=107) from kernel! Exiting now...
process 1 exited
PANIC: kernel.c:160: switched to idle process
```

- **输出怎么看**：
  - `Hello World from User Mode...`：每一个字符都是 U-Mode 下的 `shell.c` 调用 `syscall(SYS_PUTCHAR)` 触发 `ecall` 请内核代为打印出来的！
  - `Got char 'k' (ASCII=107)`：当你按下 `k` 键时，内核 `SYS_GETCHAR` 从 OpenSBI 读到 `107` 并写入 `f->a0`，`sret` 返回后用户态 `getchar()` 准确拿到了返回值 `107`！
  - `process 1 exited` $\rightarrow$ `switched to idle process`：用户调用 `exit()` 触发 `SYS_EXIT`，内核将其状态标为 `PROC_EXITED` 并调 `yield()` 切回 0 号 `idle_proc`，生命周期完整闭环！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：漏写 `user_pc += 4`，导致 `sret` 后无限重发同一条 `ecall`

- **❌ 错误写法**：
  ```c
  if (scause == SCAUSE_ECALL) {
      handle_syscall(f); // 漏掉了 user_pc += 4;
  }
  WRITE_CSR(sepc, user_pc);
  ```
- **✅ 正确写法**：
  ```c
  if (scause == SCAUSE_ECALL) {
      handle_syscall(f);
      user_pc += 4; // 必须前进 4 字节，跳过当前这条 ecall 指令！
  }
  WRITE_CSR(sepc, user_pc);
  ```
- **详细原因**：`sepc` 保存的是触发陷入的那条 `ecall` 指令本身的地址。如果不加 4，`sret` 跳回用户态后 `PC` 仍然指着刚才那条 `ecall`，于是立刻再次触发 `SYS_PUTCHAR('H')`，终端屏幕会被无穷无尽的 `HHHHHHHHH...` 刷爆！

### 4.2 踩坑 2：坑位 2：在 `handle_syscall` 里直接用 C 函数 `return ch;` 返回结果

- **❌ 错误写法**：把 `handle_syscall` 改成 `int handle_syscall(...)` 并写 `return ch;`，以为硬件 `a0` 就能带回用户态。
- **✅ 正确写法**：直接修改传入的栈上陷阱帧结构体成员 `f->a0 = (uint32_t)ch;`。
- **详细原因**：看看 `kernel_entry` 汇编的后半段——在 `call handle_trap` 返回之后、`sret` 之前，有一条 `lw a0, 4 * 10(sp)`！它会用内核栈上 `trap_frame->a0` 的值**无情覆盖掉硬件寄存器 `a0`**。如果不改写 `f->a0`，用户态收到的永远是陷入前 `a0` 的旧值！

---

## 五、自测与面试追问

**1. 为什么在 `SYS_EXIT` 分支中，将 `current_proc->state = PROC_EXITED` 并调用 `yield()` 后，下一行的 `PANIC("unreachable")` 永远不会被执行？**
**2. 如果以后新增一个 `SYS_READFILE(const char *filename, char *buf, int len)` 系统调用，内核能不能直接往用户传进来的指针 `f->a1`（即 `buf`）里 `memcpy` 写数据？**
**3. RISC-V 的 `sstatus.SUM`（Permit Supervisor User Memory access）位在工业级内核中起什么作用？**
---

> [!tip]- 💡 点击查看解析
> 1. **调度器永久跳过 `PROC_EXITED`**：`yield()` 内部的环形扫描只挑选 `state == PROC_RUNNABLE` 的进程。
>    - **一去不复返的 `switch_context`**：当 `SYS_EXIT` 调用 `yield() -> switch_context()` 把 CPU 栈指针切换到其他进程（或 `idle_proc`）后，因为当前进程已经被标为 `PROC_EXITED`，调度器未来永远不会再切回它的内核栈，因此 `yield()` 下面的代码永远不可能被执行到。
> 2. **绝对不能盲目直接写（经典的 Confused Deputy 代理人攻击漏洞）**！
>    - **攻击手法**：恶意用户程序虽然自己在 U-Mode 下写不了 `0x80200000`，但它可以故意调用 `syscall(SYS_READFILE, "evil.bin", (char *)0x80200000, 4096)`！
>    - **防御铁律**：内核处于 S-Mode，拥有写 `0x80200000` 的最高权限。如果内核不校验指针范围就直接 `memcpy`，就会**替黑客把内核代码覆盖掉**！因此内核解引用任何用户态传入的指针前，必须严格校验 `[buf, buf + len)` 完全落在合法的用户虚拟地址区间（`[USER_BASE, 0x01800000)`）且无整数溢出回绕。
> 3. **默认禁止 S-Mode 直接碰 `PAGE_U=1` 的页**：在 RISC-V 中，当 `sstatus.SUM == 0`（默认值）时，哪怕 CPU 处于 S-Mode 内核态，只要直接读写带有 `PAGE_U` 标志的用户态虚拟页，硬件 MMU 也会立刻抛出 Page Fault！
>    - **防止内核空指针/野指针漏洞**：这相当于 x86 的 SMAP 保护。Linux 内核平时保持 `SUM=0`，只有当调用专门经过严格边界检查的 `copy_from_user()` / `copy_to_user()` 函数时，才在函数开头临时置 `SUM=1`，拷贝完立刻清零 `SUM=0`。

---

## 六、本课通关打卡

- [ ] 我已亲手编译运行本课实验，在终端敲击按键验证了 U-Mode 下 `printf`、`getchar` 与 `exit` 三大系统调用全流程。
- [ ] 我能清晰解释为什么 `ecall` 必须 `sepc += 4`、而 Page Fault 绝不能加 4。
- [ ] 我掌握了“通过 `f->a0` 写回返回值”、“把 `sepc` 提前存入栈上局部变量防 `yield()` 覆盖”以及“用户态指针边界校验”三条内核开发铁律。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS1K-07_用户态构建user_ld与sret进入U-Mode]]
- **下一课**：[[OS1K-09_VirtIO-Blk磁盘驱动与Virtqueue队列]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

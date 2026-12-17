---
id: OS1K-06
title: PCB 控制块、switch_context 与 yield 调度
aliases: [OS1K-06, 上下文切换switch_context, PCB进程控制块与yield调度]
module: 05_操作系统原理与《1000行写一个OS》实战/02_《1000行写一个操作系统》RISC-V实战
source_books:
  - "《Operating System in 1,000 Lines》Ch.9 Process"
  - "《Operating Systems: Three Easy Pieces (OSTEP)》Ch.4 The Abstraction: The Process"
prerequisites: ["[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]]", "[[OS1K-05_物理页分配器与Sv32两级页表映射]]"]
status: todo
estimated_minutes: 45
tags: [OS1K, PCB, 上下文切换, switch_context, yield, RISC-V]
---

# OS1K-06：PCB 控制块、switch_context 与 yield 调度

> [!abstract] 🧭 本课定位
> 学完本课，你将用 20 行裸函数汇编 `switch_context` 与一个 8 槽位进程控制块（PCB）数组，在单核 CPU 上跑出带独立 Sv32 页表的多进程交替打印 `BABABABAB` 与优雅退场。
> - **上一课**：[[OS1K-05_物理页分配器与Sv32两级页表映射]] ｜ **下一课**：[[OS1K-07_用户态构建user_ld与sret进入U-Mode]]
> - **跨学科联动**：[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]] | [[OS1K-04_CSR寄存器stvec与trap_frame现场保存]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 单执行流裸机的困境：一个死循环卡死整台机器

到上一课为止，我们的内核虽然有了异常处理和 Sv32 虚拟内存，但本质上仍然只有**一条顺序执行流**（共用唯一的启动栈 `__stack_top`）。
一旦 `kernel_main` 调用了某个任务函数 `proc_a()`，只要 `proc_a()` 不返回，第二个任务 `proc_b()` 就永远没有机会走上 CPU。

### 1.2 核心破局思路：一进程一内核栈 + 换栈借 `ret` 穿越

怎样在只有 1 个物理核的 CPU 上同时跑多个任务？核心秘诀只有两步：
1. **给每个进程发一套独立档案（PCB `struct process`）**：里面自带一块 **8KB 专属内核栈**、一个栈顶指针 `sp` 和一张独立 Sv32 页表 `page_table`。
2. **偷梁换柱式的 `switch_context`**：当进程 A 主动调用 `yield()` 让出 CPU 时，先把 A 的寄存器与返回地址 `ra` 压在 A 自己的内核栈上，然后**把 CPU 的 `sp` 寄存器瞬间换成进程 B 的栈顶**，最后从 B 的栈上弹出 `ra` 并执行 `ret`——CPU 以为自己只是从普通函数返回，实际上已经穿越到了进程 B 的世界！

> [!summary] ⚡ 核心结论
> - **PCB（`struct process`）五件套**：`pid`（进程号）、`state`（`UNUSED / RUNNABLE / EXITED`）、`sp`（保存切出瞬间的内核栈顶）、`page_table`（独立 Sv32 根页表）、`stack[8192]`（8KB 专属内核栈）。
> - **上下文切换 = 压旧栈 + 换 `sp` + 弹新栈 + `ret`**：`switch_context(&prev->sp, &next->sp)` 先将 `ra` 与 `s0~s11` 压入旧栈并保存旧 `sp`，再载入新 `sp`、弹出 13 个寄存器并执行 `ret`。
> - **为什么只存 13 个而非 31 个寄存器**：`switch_context` 是由 C 代码主动调用的函数，编译器在调用前已按 RISC-V ABI 妥善处理了 Caller-Saved 寄存器（`t0~t6, a0~a7`），被调用方只需负责 13 个 Callee-Saved 寄存器（`ra, s0~s11`）。
> - **伪造初始栈帧（Stack Forging）**：`create_process(pc)` 在新进程栈顶倒序预填 12 个 `0`（对应 `s11~s0`）和入口地址 `pc`（冒充 `ra`），让“新进程首次启动”与“老进程恢复运行”100% 复用同一套 `switch_context` 代码！

---

## 二、核心原理分步讲透

### 2.1 为什么 `switch_context` 只需保存 13 个寄存器？

很多同学会困惑：在 [[OS1K-04_CSR寄存器stvec与trap_frame现场保存]] 中，异常处理入口 `kernel_entry` 明明拼死保存了全部 **31 个通用寄存器**，为什么到了进程切换 `switch_context` 却只保存 **13 个**？

根本原因在于**“被动突袭”与“主动函数调用”的天壤之别**：
- **异常/中断是“被动突袭”**：硬件可能在任意两条汇编指令之间打断程序，此时临时寄存器 `t0~t6` 和参数寄存器 `a0~a7` 里全都是正在运算的中间结果，因此 `kernel_entry` 必须把 31 个寄存器一网打尽。
- **`switch_context` 是“主动 C 函数调用”**：进程通过调用 `yield() -> switch_context()` 主动让出 CPU。根据 RISC-V 调用约定（ABI），C 编译器在生成 `call switch_context` 指令时，**默认 `t0~t6` 和 `a0~a7` 会被子函数破坏**（Caller-Saved），早已把重要变量转移到了栈或 `s0~s11` 中。因此 `switch_context` 只要守规矩保住 **被调用者保存寄存器（`ra` + `s0~s11`，共 13 个）** 即可！

| 对比维度 | `kernel_entry` (`trap_frame`) | `switch_context` |
| :--- | :--- | :--- |
| **触发时机** | 异常或外部中断在任意指令处异步打断 | 内核代码主动调用 `yield()` 函数 |
| **需保存寄存器** | **31 个**（除 `zero` 外的全部通用寄存器） | **13 个**（返回地址 `ra` + 被调用者保存 `s0~s11`） |
| **跳转返回指令** | `sret`（恢复特权级并跳回 `sepc`） | `ret`（即 `jalr x0, ra, 0`，跳回 `ra` 指向处） |
| **是否切换地址空间** | 否（陷入内核仍沿用当前进程的 `satp`） | **是**（`yield()` 内切换 `satp` 与 `sscratch`） |

### 2.2 伪造初始栈帧（Stack Forging）：新进程第一次怎么跑起来？

对于一个已经运行过、在 `yield()` 里调 `switch_context` 暂停的老进程，它的内核栈顶自然整整齐齐躺着当时压进去的 13 个寄存器（`ra` 指向 `yield()` 里 `switch_context` 的下一行）。
但对于一个**刚通过 `create_process(pc)` 创建、还从来没跑过的新进程**，它怎么也能直接交给 `switch_context` 切进去呢？

**答案是“伪造现场”**：我们在 `create_process(pc)` 里手工在它空荡荡的 8KB 内核栈顶**提前压入 13 个 32 位字（52 字节）**，把入口函数地址 `pc` 放在最低地址 `0(sp)` 冒充 `ra`。这样当 `switch_context` 切到新进程栈并执行 13 条 `lw` 和 `ret` 时，就会顺理成章地跳进 `pc` 开始执行！

| 内核栈地址方向 | 相对 `proc->sp` 字节偏移 | `create_process` 预填值 | `switch_context` 恢复时的去向 |
| :--- | :--- | :--- | :--- |
| **高地址** (`&stack[8192]`) | `+52`（栈底边界） | 无（该地址会被写入 `sscratch`） | 退栈 `addi sp, sp, 52` 后的空栈顶 |
| $\downarrow$ 向低地址压栈 | `+48` (`12 * 4`) | `0` | `lw s11, 12 * 4(sp)` $\rightarrow$ `s11 = 0` |
| $\downarrow$ 向低地址压栈 | `+8 ~ +44` (`2*4 ~ 11*4`) | `0` ... `0` | 依次恢复至 `s1 ~ s10` |
| $\downarrow$ 向低地址压栈 | `+4` (`1 * 4`) | `0` | `lw s0, 1 * 4(sp)` $\rightarrow$ `s0 = 0` |
| **低地址** (`proc->sp`) | **`+0` (`0 * 4`)** | **`pc`（入口函数地址）** | **`lw ra, 0 * 4(sp)` $\rightarrow$ 随后 `ret` 跳入 `pc`！** |

### 2.3 `yield()` 轮转调度全景流程

```mermaid
flowchart TD
    A["Process A 运行中\n主动调用 yield()"] --> SCAN["环形扫描 procs[8]\n寻找下一个 RUNNABLE 且 pid > 0 的进程"]
    SCAN --> CSR["1. 切页表: sfence.vma + csrw satp(B)\n2. 更新内核栈底: csrw sscratch, &B->stack[8192]"]
    CSR --> SW["调用 switch_context(&A->sp, &B->sp)\n压 A 的 ra/s0..s11 -> 换 sp -> 弹 B 的 ra/s0..s11"]
    SW -->|"执行 ret (跳向 ra)"| B["Process B 无缝接棒运行!\n(首次上台进入口 pc / 老进程从上次 yield 返回)"]
```

> [!note]- 🔎 进阶拓展：0 号 `idle_proc` 的作用与协作式调度的演进边界
> - **为什么必须有一个 `pid = 0` 的 `idle_proc`？** 当 `boot -> kernel_main` 刚启动并第一次调用 `yield()` 时，需要有一个 `current_proc` 结构体来接收当前这条启动执行流被换下时的 `sp` 栈指针！把这条最初的执行流包装成 `idle_proc`（`pid = 0`），既避免了首次切换时的 `if (current_proc != NULL)` 特判，又能在所有业务进程退出后自动回退兜底。
> - **协作式 vs 抢占式调度边界**：本课通过进程主动调 `yield()` 让出 CPU，属于**协作式多任务（Cooperative Multitasking）**；如果某个恶意进程写 `while(1){}` 且不调 `yield()`，就会独占 CPU。工业级 OS 会开启硬件定时器中断（RISC-V `stie`），每隔 10ms 强制陷入 `handle_trap()` 并在其中调用 `yield()`，即升级为**抢占式调度**。

---

## 三、动手实践：分步拆解与可运行实验

我们先将多进程调度的 4 个核心代码模块拆开逐段剖析，再给出完整可编译源码与分步验证命令。

### 3.1 核心模块逐段拆解

#### 模块 1：进程控制块 `struct process`（PCB）定义

```c
#define PROCS_MAX     8   // 系统最大支持 8 个进程槽位
#define PROC_UNUSED   0   // 空闲槽位
#define PROC_RUNNABLE 1   // 就绪/运行态
#define PROC_EXITED   2   // 已退出态

struct process {
    int pid;              // 进程 ID（0 号固定留给 idle_proc，普通进程为 1~8）
    int state;            // 进程状态：UNUSED / RUNNABLE / EXITED
    vaddr_t sp;           // 进程被切出瞬间冻结的内核栈顶指针
    uint32_t *page_table; // 该进程专属的 Sv32 一级页表物理地址
    uint8_t stack[8192];  // 该进程专属的 8KB 内核栈（切忌在栈上放超大数组！）
};
```

- **为什么每个进程必须有自己的 `stack[8192]` 内核栈？** 如果两个进程共用同一个栈，进程 A 调用函数压了一半栈，切换到进程 B 后 B 又在同一个栈顶压栈或退栈，就会把 A 的调用链和局部变量彻底踩碎！

#### 模块 2：20 行灵魂汇编 `switch_context()`

```c
__attribute__((naked))
void switch_context(uint32_t *prev_sp, uint32_t *next_sp) {
    __asm__ __volatile__(
        // 1. 在当前进程（prev）的内核栈上开辟 13 * 4 = 52 字节，保存 ra 与 s0~s11
        "addi sp, sp, -13 * 4\n" "sw ra,  0  * 4(sp)\n"
        "sw s0,  1  * 4(sp)\n" "sw s1,  2  * 4(sp)\n" "sw s2,  3  * 4(sp)\n" "sw s3,  4  * 4(sp)\n"
        "sw s4,  5  * 4(sp)\n" "sw s5,  6  * 4(sp)\n" "sw s6,  7  * 4(sp)\n" "sw s7,  8  * 4(sp)\n"
        "sw s8,  9  * 4(sp)\n" "sw s9,  10 * 4(sp)\n" "sw s10, 11 * 4(sp)\n" "sw s11, 12 * 4(sp)\n"
        // 2. 把当前 sp 存入 *prev_sp (a0)，并从 *next_sp (a1) 加载目标进程的 sp！
        "sw sp, (a0)\n" "lw sp, (a1)\n"
        // 3. 此时 sp 已指向目标进程（next）的栈！弹出它的 ra 与 s0~s11 并退栈返回
        "lw ra,  0  * 4(sp)\n"
        "lw s0,  1  * 4(sp)\n" "lw s1,  2  * 4(sp)\n" "lw s2,  3  * 4(sp)\n" "lw s3,  4  * 4(sp)\n"
        "lw s4,  5  * 4(sp)\n" "lw s5,  6  * 4(sp)\n" "lw s6,  7  * 4(sp)\n" "lw s7,  8  * 4(sp)\n"
        "lw s8,  9  * 4(sp)\n" "lw s9,  10 * 4(sp)\n" "lw s10, 11 * 4(sp)\n" "lw s11, 12 * 4(sp)\n"
        "addi sp, sp, 13 * 4\n" "ret\n"
    );
}
```

- **为什么必须加 `__attribute__((naked))`？** 如果不加 `naked`，C 编译器会在函数开头自动生成它自己的压栈序言（Prologue），破坏我们精算好的 `13 * 4` 字节偏移布局！

#### 模块 3：创建进程与伪造初始栈帧 `create_process(pc)`

```c
struct process *create_process(uint32_t pc) {
    struct process *proc = NULL; int i;
    for (i = 0; i < PROCS_MAX; i++) {
        if (procs[i].state == PROC_UNUSED) { proc = &procs[i]; break; }
    }
    if (!proc) PANIC("no free process slots");

    // 关键：从 8KB 栈最高地址往下倒序压栈！先压 12 个 0 (s11..s0)，最后在栈顶 (offset 0) 压入 pc (ra)
    uint32_t *sp = (uint32_t *)&proc->stack[sizeof(proc->stack)];
    for (int k = 0; k < 12; k++) *--sp = 0;
    *--sp = (uint32_t)pc;

    uint32_t *page_table = (uint32_t *)alloc_pages(1);
    for (paddr_t p = (paddr_t)__kernel_base; p < (paddr_t)__free_ram_end; p += PAGE_SIZE)
        map_page(page_table, p, p, PAGE_R | PAGE_W | PAGE_X);

    proc->pid = i + 1; proc->state = PROC_RUNNABLE;
    proc->sp = (uint32_t)sp; proc->page_table = page_table;
    return proc;
}
```

#### 模块 4：轮转调度器 `yield()`

```c
void yield(void) {
    struct process *next = idle_proc;
    for (int i = 0; i < PROCS_MAX; i++) {
        struct process *p = &procs[(current_proc->pid + i) % PROCS_MAX];
        if (p->state == PROC_RUNNABLE && p->pid > 0) { next = p; break; }
    }
    if (next == current_proc) return;

    // 切换页表 satp，并将目标进程的内核栈最高地址写入 sscratch
    __asm__ __volatile__(
        "sfence.vma\ncsrw satp, %[satp]\nsfence.vma\ncsrw sscratch, %[sscratch]\n"
        : : [satp] "r" (SATP_SV32 | ((uint32_t)next->page_table / PAGE_SIZE)),
            [sscratch] "r" ((uint32_t)&next->stack[sizeof(next->stack)])
    );

    struct process *prev = current_proc; current_proc = next;
    switch_context(&prev->sp, &next->sp);
}
```

---

### 3.2 完整可运行实验：分步命令与逐参数详解

#### 步骤 1：创建实验目录并准备源码

- **这一步干什么**：建立 `~/cs-lab/os1k-06` 目录并写入 `kernel.ld`（与上一课完全相同）与 `kernel_proc.c`。

```bash
mkdir -p ~/cs-lab/os1k-06 && cd ~/cs-lab/os1k-06
```

- **参数解释**：`-p` 确保父目录存在且不报错，`&&` 在创建成功后立即切换工作目录。

在当前目录下保存上一课的 `kernel.ld` 与如下完整 `kernel_proc.c`：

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
#define PAGE_SIZE 4096
#define SATP_SV32 (1u << 31)
#define PAGE_V (1 << 0)
#define PAGE_R (1 << 1)
#define PAGE_W (1 << 2)
#define PAGE_X (1 << 3)
#define is_aligned(value, align) __builtin_is_aligned(value, align)

extern char __kernel_base[], __bss[], __bss_end[], __stack_top[], __free_ram[], __free_ram_end[];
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
struct trap_frame { uint32_t ra, gp, tp, t0, t1, t2, t3, t4, t5, t6, a0, a1, a2, a3, a4, a5, a6, a7, s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, sp; } __attribute__((packed));
void handle_trap(struct trap_frame *f) { (void)f; PANIC("unexpected trap scause=%x, stval=%x, sepc=%x", READ_CSR(scause), READ_CSR(stval), READ_CSR(sepc)); }

__attribute__((naked)) __attribute__((aligned(4))) void kernel_entry(void) {
    __asm__ __volatile__(
        "csrw sscratch, sp\n" "addi sp, sp, -4 * 31\n"
        "sw ra, 4*0(sp)\n"  "sw gp, 4*1(sp)\n"  "sw tp, 4*2(sp)\n"  "sw t0, 4*3(sp)\n"  "sw t1, 4*4(sp)\n"  "sw t2, 4*5(sp)\n"
        "sw t3, 4*6(sp)\n"  "sw t4, 4*7(sp)\n"  "sw t5, 4*8(sp)\n"  "sw t6, 4*9(sp)\n"  "sw a0, 4*10(sp)\n" "sw a1, 4*11(sp)\n"
        "sw a2, 4*12(sp)\n" "sw a3, 4*13(sp)\n" "sw a4, 4*14(sp)\n" "sw a5, 4*15(sp)\n" "sw a6, 4*16(sp)\n" "sw a7, 4*17(sp)\n"
        "sw s0, 4*18(sp)\n" "sw s1, 4*19(sp)\n" "sw s2, 4*20(sp)\n" "sw s3, 4*21(sp)\n" "sw s4, 4*22(sp)\n" "sw s5, 4*23(sp)\n"
        "sw s6, 4*24(sp)\n" "sw s7, 4*25(sp)\n" "sw s8, 4*26(sp)\n" "sw s9, 4*27(sp)\n" "sw s10,4*28(sp)\n" "sw s11,4*29(sp)\n"
        "csrr a0, sscratch\n" "sw a0, 4*30(sp)\n" "mv a0, sp\n" "call handle_trap\n"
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
    memset((void *)paddr, 0, n * PAGE_SIZE); return paddr;
}

void map_page(uint32_t *table1, uint32_t vaddr, paddr_t paddr, uint32_t flags) {
    if (!is_aligned(vaddr, PAGE_SIZE) || !is_aligned(paddr, PAGE_SIZE)) PANIC("unaligned address");
    uint32_t vpn1 = (vaddr >> 22) & 0x3ff;
    if ((table1[vpn1] & PAGE_V) == 0) { uint32_t pt_paddr = alloc_pages(1); table1[vpn1] = ((pt_paddr / PAGE_SIZE) << 10) | PAGE_V; }
    uint32_t vpn0 = (vaddr >> 12) & 0x3ff, *table0 = (uint32_t *)((table1[vpn1] >> 10) * PAGE_SIZE);
    table0[vpn0] = ((paddr / PAGE_SIZE) << 10) | flags | PAGE_V;
}

#define PROCS_MAX 8
#define PROC_UNUSED 0
#define PROC_RUNNABLE 1
#define PROC_EXITED 2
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

struct process *create_process(uint32_t pc) {
    struct process *proc = NULL; int i;
    for (i = 0; i < PROCS_MAX; i++) { if (procs[i].state == PROC_UNUSED) { proc = &procs[i]; break; } }
    if (!proc) PANIC("no free process slots");
    uint32_t *sp = (uint32_t *)&proc->stack[sizeof(proc->stack)];
    for (int k = 0; k < 12; k++) *--sp = 0;
    *--sp = (uint32_t)pc;
    uint32_t *page_table = (uint32_t *)alloc_pages(1);
    for (paddr_t p = (paddr_t)__kernel_base; p < (paddr_t)__free_ram_end; p += PAGE_SIZE)
        map_page(page_table, p, p, PAGE_R | PAGE_W | PAGE_X);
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

void proc_a_entry(void) {
    printf("starting process A (pid=%d)\n", current_proc->pid);
    for (int i = 0; i < 5; i++) { putchar('A'); yield(); }
    printf("\nprocess A finished, exiting...\n");
    current_proc->state = PROC_EXITED; yield();
}

void proc_b_entry(void) {
    printf("starting process B (pid=%d)\n", current_proc->pid);
    for (int i = 0; i < 5; i++) { putchar('B'); yield(); }
    printf("\nprocess B finished, exiting...\n");
    current_proc->state = PROC_EXITED; yield();
}

void kernel_main(void) {
    memset(__bss, 0, (size_t)(__bss_end - __bss));
    WRITE_CSR(stvec, (uint32_t)kernel_entry);
    idle_proc = create_process((uint32_t)NULL); idle_proc->pid = 0; current_proc = idle_proc;
    create_process((uint32_t)proc_a_entry); create_process((uint32_t)proc_b_entry);
    yield();
    PANIC("all runnable processes exited, back to idle_proc!");
}

__attribute__((section(".text.boot"))) __attribute__((naked))
void boot(void) { __asm__ __volatile__("mv sp, %[st]\nj kernel_main\n" : : [st] "r" (__stack_top)); }
```

#### 步骤 2：交叉编译多进程内核 ELF

- **这一步干什么**：将 `kernel_proc.c` 编译并按 `kernel.ld` 链接生成 `kernel.elf`。

```bash
clang -std=c11 -O2 -g3 --target=riscv32-unknown-elf -ffreestanding -nostdlib \
  -fno-stack-protector -fuse-ld=lld -Wl,-Tkernel.ld -o kernel.elf kernel_proc.c
```

- **参数逐个解释**：
  - `-O2 -g3`：开启二级优化并保留最完整的宏与调试符号信息。
  - `--target=riscv32-unknown-elf -ffreestanding -nostdlib`：以 32 位 RISC-V 裸机模式编译，禁用宿主标准库。
  - `-fuse-ld=lld -Wl,-Tkernel.ld`：指定 `lld` 链接器并传入自定义链接脚本 `kernel.ld`。
- **预期输出**：无报错返回，生成 `kernel.elf`。

#### 步骤 3：使用 `llvm-objdump` 检查 `switch_context` 生成的机器码

- **这一步干什么**：反汇编 `kernel.elf`，确认 `switch_context` 没有被编译器塞入多余的序言/尾声指令。

```bash
llvm-objdump -d kernel.elf | grep -A 32 "<switch_context>:"
```

- **参数与符号解释**：`llvm-objdump -d` 反汇编可执行代码段；`| grep -A 32 "<switch_context>:"` 找到 `<switch_context>:` 符号所在行并向后打印 32 行汇编。
- **预期输出关键点**：第一条指令就是 `addi sp, sp, -52`，中间是 `sw sp, 0(a0)` 与 `lw sp, 0(a1)`，最后一条是 `ret`，没有任何多余指令。

#### 步骤 4：启动 QEMU 观察多进程乒乓切换与优雅退出

- **这一步干什么**：在 QEMU 中启动 `kernel.elf`，观察 `proc_a` 与 `proc_b` 交替打印 `A` 和 `B`。

```bash
qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot -kernel kernel.elf
```

- **参数解释**：`-machine virt -bios default` 启动带 OpenSBI 的 RISC-V 虚拟机；`-nographic -serial mon:stdio` 在当前终端输出串口日志；`--no-reboot` 在停机时防止重启。
- **预期输出与关键字段解读**：

```text
starting process A (pid=1)
Astarting process B (pid=2)
BABABABAB
process A finished, exiting...

process B finished, exiting...
PANIC: kernel_proc.c:164: all runnable processes exited, back to idle_proc!
```

- **输出怎么看**：
  - `Astarting process B (pid=2)`：进程 A 打印完第一个 `'A'` 后立刻调 `yield()`，此时进程 B 是**第一次上台**，`switch_context` 弹出伪造栈帧里的 `ra = proc_b_entry`，于是直接跳进 B 的开头打印 `starting process B (pid=2)`！
  - `BABABABAB`：随后 B 和 A 在各自的 `for` 循环里每打印一个字符就 `yield()` 一次，每次都从对方上次 `switch_context` 的 `ret` 指令处精确恢复局部变量 `i`，交替输出 9 个字符。
  - `back to idle_proc!`：A 和 B 先后将状态设为 `PROC_EXITED` 并调 `yield()`，调度器找不到 `pid > 0` 的就绪进程，自动切回 `idle_proc`，完美闭环！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：`create_process` 伪造栈帧时把 `pc` 先压在了高地址

- **❌ 错误写法**：
  ```c
  uint32_t *sp = (uint32_t *)&proc->stack[sizeof(proc->stack)];
  *--sp = (uint32_t)pc;                   // 错误！先把 pc 压在了最高偏移 12*4(sp)
  for (int k = 0; k < 12; k++) *--sp = 0; // 后压的 0 反而占据了栈顶 0*4(sp)
  ```
- **✅ 正确写法**：
  ```c
  uint32_t *sp = (uint32_t *)&proc->stack[sizeof(proc->stack)];
  for (int k = 0; k < 12; k++) *--sp = 0; // 正确：先压高地址的 s11..s0
  *--sp = (uint32_t)pc;                   // 最后压入栈顶 0*4(sp)，对齐 lw ra, 0*4(sp)
  ```
- **详细原因**：栈是**从高地址向低地址**生长的（`*--sp` 每次让地址减小 4）。而在 `switch_context` 中，`lw ra, 0 * 4(sp)` 读的是最终栈顶（最低地址处）的值！如果先压 `pc` 后压 `0`，`0(sp)` 处就是 `0`，首次切换执行 `ret` 就会跳往地址 `0x0` 当场炸机。

### 4.2 踩坑 2：坑位 2：漏建 0 号 `idle_proc` 导致首次 `yield()` 空指针崩溃

- **❌ 错误写法**：在 `kernel_main` 里不初始化 `current_proc`（保持为 `NULL`），创建完 A 和 B 后直接调 `yield()`。
- **✅ 正确写法**：先用 `idle_proc = create_process((uint32_t)NULL); idle_proc->pid = 0; current_proc = idle_proc;` 包装当前启动执行流。
- **详细原因**：`yield()` 内部既要读取 `current_proc->pid` 作为环形扫描起点，又要把切出前的栈指针写进 `&prev->sp`。若 `current_proc` 为 `NULL`，第一次调 `yield()` 就会解引用空指针。

---

## 五、自测与面试追问

**1. 在 `yield()` 环形扫描时，判断条件为什么是 `p->state == PROC_RUNNABLE && p->pid > 0`？去掉 `p->pid > 0` 会怎样？**
**2. 如果在 `proc_a_entry` 里定义一个 16KB 的局部变量 `char buf[16384]`，会发生什么？**
**3. 面试高频：用户态协程（如 Go Goroutine / C++ 有栈协程）的切换和本课的 `switch_context` 有什么异同？**
---

> [!tip]- 💡 点击查看解析
> 1. **防止 `idle_proc` 抢跑**：`idle_proc` 被 `create_process` 创建出来时，它的 `state` 也是 `PROC_RUNNABLE`，唯一的区别是 `pid == 0`。
>    - **去掉的后果**：如果去掉 `p->pid > 0`，当进程 A 第一次调 `yield()` 时，环形扫描有可能直接选中 `idle_proc`，提前跳回 `kernel_main` 触发末尾 `PANIC`，导致进程 B 还没跑完就停机了。
> 2. **内核栈向下击穿 PCB**：在 `struct process` 结构体中，`uint8_t stack[8192]` 只有 8KB，且结构体前半部分紧挨着低地址的 `pid / state / sp / page_table` 字段。
>    - **静默内存损坏**：栈从高地址向低地址生长，16KB 局部变量会瞬间冲破 8KB 栈底，直接覆写当前进程的 `page_table` 指针乃至前一个进程的 PCB！这也是为什么 Linux 内核严格限制内核栈大小（通常 8KB~16KB）并严禁在内核栈上分配大数组。
> 3. **汇编核心完全相同**：有栈协程切换也是保存被调用者保存寄存器（`ra, s0~s11`）、交换栈指针 `sp`、执行 `ret` 跳转。
>    - **开销相差两个数量级**：进程切换需要陷入内核态，并在 `yield()` 中执行 `csrw satp` 切换页表和 `sfence.vma` 冲刷 TLB（带来大量缓存失效，耗时微秒级）；而协程切换全程在同一个进程的用户态虚拟地址空间内换栈，**不切 `satp`、不刷 TLB、不进内核**，单次切换仅需十几纳秒。

---

## 六、本课通关打卡

- [ ] 我能不看资料手写出 `switch_context` 的 4 个核心步骤（压 13 寄存器 $\rightarrow$ 存旧 `sp` $\rightarrow$ 载新 `sp` $\rightarrow$ 弹 13 寄存器并 `ret`）。
- [ ] 我已在 QEMU 中编译运行 `kernel_proc.c`，看到进程 A 与进程 B 交替打印 `BABABABAB` 并安全退出回到 `idle_proc`。
- [ ] 我能向面试官清晰解释“为什么 `switch_context` 只存 13 个寄存器”以及“如何通过伪造初始栈帧启动新进程”。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS1K-05_物理页分配器与Sv32两级页表映射]]
- **下一课**：[[OS1K-07_用户态构建user_ld与sret进入U-Mode]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

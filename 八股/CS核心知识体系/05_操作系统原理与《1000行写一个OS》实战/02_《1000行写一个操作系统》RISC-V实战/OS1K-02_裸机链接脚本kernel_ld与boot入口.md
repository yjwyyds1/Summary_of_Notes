---
id: OS1K-02
title: 裸机链接脚本 kernel.ld 与 boot 入口
aliases:
  - OS1K-02
  - 链接脚本kernel.ld
  - 裸机boot入口与BSS清零
module: 05_操作系统原理与《1000行写一个OS》实战/02_《1000行写一个操作系统》RISC-V实战
source_books:
  - "《Operating System in 1,000 Lines》Ch.4 Boot"
  - "《GNU ld Linker Script Manual》"
prerequisites:
  - "[[OS1K-01_RISC-V特权级与QEMU_OpenSBI启动]]"
status: todo
estimated_minutes: 35
tags:
  - OS1K
  - LinkerScript
  - Boot
  - BSS
  - RISC-V
---

# OS1K-02：裸机链接脚本 kernel.ld 与 boot 入口

> [!abstract] 🧭 本课定位
> 学完本课，你将逐行吃透裸机链接脚本 `kernel.ld` 与 `boot()` 启动垫片，掌握 C 语言读取链接器符号和清零 `.bss` 的底层原理，并在 QEMU 上亲手点亮第一颗 RISC-V 内核。
> - **上一课**：[[OS1K-01_RISC-V特权级与QEMU_OpenSBI启动]] ｜ **下一课**：[[OS1K-03_SBI串口手写printf与PANIC宏]]
> - **跨学科联动**：[[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]] | [[OS1K-05_物理页分配器与Sv32两级页表映射]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在普通 Linux 上写 C 程序，编译完 `./a.out` 就能直接运行。这是因为宿主机操作系统和 `glibc` 提前做完了三件脏活：把代码加载到约定虚拟地址、分配好合法的栈指针 `sp`、把未初始化全局变量所在的 `.bss` 段全部清零。

现在**我们自己就是操作系统**，OpenSBI 把接力棒交到 `0x80200000` 之后，没有任何人替我们做这三件事：

1. **没有默认内存布局**：如果不告诉链接器第一条指令放哪里，它可能按默认规则把代码放到 `0x10000`（OpenSBI 根本不会跳过去），或者把普通辅助函数排在入口函数前面。
2. **没有合法的栈指针 `sp`**：刚进入内核时 `sp` 里可能是残余地址。普通 C 函数一进来就会生成 `addi sp, sp, -16` 和 `sw` 压栈指令，直接往未知内存写数据而崩溃。
3. **`.bss` 内存里全是脏数据**：未初始化全局变量在 ELF 文件里不占体积，RAM 通电后可能留有随机比特；如果不手动清零，后续所有全局状态判断都会出错。

因此，本课用 **`kernel.ld`（施工蓝图） + `boot()`（纯汇编启动垫片） + `.bss` 清零** 三步曲，自己把 C 语言运行环境亲手搭起来。

> [!summary] ⚡ 核心结论
> 1. **`kernel.ld` 规划总布局**：用 `. = 0x80200000;` 锚定物理起始地址，用 `KEEP(*(.text.boot))` 把 `boot()` 钉死在首个字节，并导出 `__bss`、`__stack_top`、`__free_ram` 等边界符号。
> 2. **`__attribute__((naked))` 是保命符**：在 `sp` 初始化完成前，必须禁止编译器生成函数序言压栈指令，先用汇编设好 `sp` 再跳进 C 主函数。
> 3. **C 语言引用链接器符号铁律**：必须写成 `extern char __bss[];`（空数组声明），让符号名直接求值为地址，**绝不能写成 `extern char *__bss`**。
> 4. **进入 C 世界第一闸门**：在 `kernel_main()` 第一行调用防自递归优化的 `memset(__bss, 0, ...)` 清零全局变量，再停在低功耗 `wfi` 循环。

---

## 二、核心原理分步讲透

### 2.1 从链接脚本到 `kernel_main()` 的启动控制流

```mermaid
flowchart TD
    LD["1. kernel.ld 链接脚本<br/>定位 0x80200000 与各段边界"] -->|"ld.lld 链接生成"| ELF["2. kernel.elf<br/>入口符号 ENTRY(boot)"]
    ELF -->|"OpenSBI mret 跳至 0x80200000"| BOOT["3. boot() [naked 汇编]<br/>mv sp, __stack_top<br/>j kernel_main"]
    BOOT --> MAIN["4. kernel_main() [C 语言]<br/>memset 清零 .bss<br/>进入 wfi 低功耗待机"]
```

`kernel.ld` 把物理内存从低地址（`0x8020_0000`）向高地址依次划分为 7 块区域，各自承担明确职责：

| 物理地址区间 / 对齐 | 段 / 区域名 | 导出关键符号 | 作用与裸机处理方式 |
| :--- | :--- | :--- | :--- |
| `0x8020_0000` 起始 | **`.text.boot`** | `ENTRY(boot)` | `KEEP(*(.text.boot))` 强制钉死第一条指令 |
| 紧跟 `.text.boot` | **`.text`** | — | 内核全部可执行机器码 |
| `ALIGN(4)` | **`.rodata`** | — | 只读字符串字面量与 `const` 常量 |
| `ALIGN(4)` | **`.data`** | — | 有非零初值的全局变量 |
| `ALIGN(4)` | **`.bss` + `.sbss`** | `__bss` ~ `__bss_end` | 文件中 `NOBITS` 不占体积，启动时手动 `memset` 清零 |
| 紧跟 `+ 128 KB` | **内核启动栈** | `__stack_top` | `sp` 指向最高地址，向下（低地址）压栈 |
| `ALIGN(4096)` 后 `+ 64 MB` | **空闲物理页堆** | `__free_ram` ~ `__free_ram_end` | 按 4KB 页对齐，留给后续物理页分配器使用 |

### 2.2 拆解 `kernel.ld`：逐段看懂链接脚本

不要一次硬啃整份脚本，我们把 `kernel.ld` 拆成 **4 个小片段** 逐一讲透。

**片段 1：声明入口点与物理基址**

```ld
ENTRY(boot)

SECTIONS {
    . = 0x80200000;
```

- `ENTRY(boot)`：把 ELF 文件头里的入口地址字段指向 `boot` 符号。
- `. = 0x80200000;`：`.` 在链接脚本中叫**当前位置计数器（Location Counter）**。把它赋值为 `0x80200000`，表示后续所有代码和数据都从避开 OpenSBI 2MB 固件后的第一字节开始摆放。

**片段 2：把 `boot()` 死死钉在代码段最开头**

```ld
    .text : {
        KEEP(*(.text.boot));
        *(.text .text.*);
    }
```

- 为什么必须单独列 `*(.text.boot)`？C 源码里函数写的先后顺序**不决定**链接后的地址顺序，链接器可能把 `memset` 排在 `0x80200000`，把 `boot` 排到后面，导致 OpenSBI 跳错入口。
- 为什么要套一层 `KEEP(...)`？如果开启 `--gc-sections` 裁剪无用代码，由于没有任何 C 函数调用 `boot()`，链接器会误以为它是“死代码”而删掉；`KEEP` 强制保留它。

**片段 3：放置只读数据、已初始化数据与 `.bss` 边界**

```ld
    .rodata : ALIGN(4) { *(.rodata .rodata.*); }
    .data   : ALIGN(4) { *(.data .data.*); }

    .bss : ALIGN(4) {
        __bss = .;
        *(.bss .bss.* .sbss .sbss.*);
        __bss_end = .;
    }
```

- `ALIGN(4)`：强制将当前位置计数器 `.` 向上对齐到 4 字节边界，保证 RISC-V 32 位 `lw`/`sw` 访存指令不会触发非对齐访问异常。
- `.sbss` 是 RISC-V 工具链对小尺寸未初始化全局变量（Small BSS）的专属分段，必须和 `.bss` 一起收进来清零。
- `__bss = .;` 与 `__bss_end = .;` 会在 ELF 符号表里记录 `.bss` 段的起止物理地址，供 C 代码计算清零范围。

**片段 4：划分 128KB 启动栈与 4KB 对齐的物理页池**

```ld
    . = ALIGN(4);
    . += 128 * 1024;
    __stack_top = .;

    . = ALIGN(4096);
    __free_ram = .;
    . += 64 * 1024 * 1024;
    __free_ram_end = .;
}
```

- **为什么栈顶设在 `.bss` 末尾之后，而不是代码之前？** 因为 RISC-V 栈向**低地址**生长。把 128KB 栈放在 `.bss` 后面并取末尾 `__stack_top` 作为初始 `sp`，即使某天内核栈不幸溢出，也只会往低地址踩回自己的 `.bss`，而不会冲破 `0x80200000` 去撞上受 PMP 保护的 OpenSBI 固件（撞上即立刻崩溃，极难排查）。
- **为什么 `__free_ram` 要 `ALIGN(4096)`？** 物理内存页（Page）大小是 `4096` 字节（4KB），后续页表映射要求物理页基址低 12 位全为 `0`。

### 2.3 拆解 `kernel.c`：三大裸机保命技巧

**技巧 1：用空数组 `extern char __bss[]` 引用链接器符号**

```c
extern char __bss[], __bss_end[], __stack_top[];
```

为什么这里绝对不能写成 `extern char *__bss;`？两者的汇编级语义天差地别：

- **如果写成普通指针 `extern char *__bss`**：编译器认为内存地址 `0x80200800` 里**存放着一个 4 字节指针变量**，于是生成 `lw a0, (0x80200800)` 去读取里面的内容。但链接脚本里的 `__bss = .;` **并没有在内存里分配 4 字节存指针**，地址 `0x80200800` 里装的是你的第一个全局变量的脏数据！拿脏数据当地址去 `memset`，瞬间触发 Store Access Fault。
- **如果写成空数组 `extern char __bss[]`**：C 语言规定数组名在表达式中直接退化为首元素地址 `&__bss[0]`，编译器会生成 `la a0, __bss`，直接把符号表里的 `0x80200800` 装进寄存器 `a0`，零内存解引用！

**技巧 2：手写防自我递归优化的 `memset`**

```c
void *memset(void *buf, int c, size_t n) {
    volatile uint8_t *p = (volatile uint8_t *)buf;
    while (n--) {
        *p++ = (uint8_t)c;
    }
    return buf;
}
```

- **为什么要给 `p` 加 `volatile`？** 在 `-O2` 优化等级下，Clang/GCC 的循环惯用法识别器（Loop Idiom Recognition）发现你在写一个按字节赋值的循环，会“聪明地”把整个 `while` 循环替换成一条 `call memset` 指令！这会导致 `memset` **无限递归调用自己**，瞬间把 128KB 内核栈砸穿。加上 `volatile` 强制逐字节写内存，即可阻止编译器做这种替换。

**技巧 3：`naked` 启动垫片 `boot()` 与低功耗待机 `kernel_main()`**

```c
void kernel_main(void) {
    memset(__bss, 0, (size_t)(__bss_end - __bss));
    bss_probe[0] = 0xdeadbeef;
    for (;;) {
        __asm__ __volatile__("wfi");
    }
}

__attribute__((section(".text.boot")))
__attribute__((naked))
void boot(void) {
    __asm__ __volatile__(
        "mv sp, %[stack_top]\n"
        "j kernel_main\n"
        :
        : [stack_top] "r" (__stack_top)
    );
}
```

- `__attribute__((naked))`：命令编译器**不要在函数开头和结尾生成任何序言/尾声指令**（如压栈保存 `ra`/`s0`），让函数体完全由我们手写的两条内联汇编组成。
- 为什么用 `j kernel_main` 而不是 `call kernel_main`？因为 `boot()` 永不返回，不需要用 `call` 修改 `ra` 寄存器，直接无条件跳转过去即可。
- 为什么死循环里放 `wfi`（Wait For Interrupt）？空循环 `while(1){}` 会让 QEMU 死循环空转，把宿主机一颗 CPU 核烧到 100%；`wfi` 会让虚拟 CPU 挂起等待中断，宿主机占用率降为 0%。

> [!note]- 🔎 进阶拓展：恒等映射与高半核内核（VMA vs LMA）边界
> 现代 Linux 内核通常运行在虚拟地址高半核（如 `0xffffffff80000000`），而上电时物理内存加载地址（LMA）仍在低地址。那时 `kernel.ld` 需要用 `AT(...)` 分离虚拟运行地址（VMA）与物理加载地址（LMA），并在 `boot` 阶段先用 PC 相对寻址汇编开启 MMU 后再跳入高地址 C 代码。本系列先采用物理恒等映射（`VMA == LMA`），专注把内核主干机制跑通。

---

## 三、动手实践：分步拆解与可运行实验

### 3.1 完整可运行源码（拼装版）

理解了上面的每个片段后，我们将两份文件完整拼装如下。

**1. 链接脚本 `kernel.ld`**：

```ld
ENTRY(boot)

SECTIONS {
    . = 0x80200000;

    .text : {
        KEEP(*(.text.boot));
        *(.text .text.*);
    }

    .rodata : ALIGN(4) {
        *(.rodata .rodata.*);
    }

    .data : ALIGN(4) {
        *(.data .data.*);
    }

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

**2. 裸机内核 `kernel.c`**：

```c
typedef unsigned char uint8_t;
typedef unsigned int  uint32_t;
typedef uint32_t      size_t;

extern char __bss[], __bss_end[], __stack_top[];

static uint32_t bss_probe[4];

void *memset(void *buf, int c, size_t n) {
    volatile uint8_t *p = (volatile uint8_t *)buf;
    while (n--) {
        *p++ = (uint8_t)c;
    }
    return buf;
}

void kernel_main(void) {
    memset(__bss, 0, (size_t)(__bss_end - __bss));
    bss_probe[0] = 0xdeadbeef;

    for (;;) {
        __asm__ __volatile__("wfi");
    }
}

__attribute__((section(".text.boot")))
__attribute__((naked))
void boot(void) {
    __asm__ __volatile__(
        "mv sp, %[stack_top]\n"
        "j kernel_main\n"
        :
        : [stack_top] "r" (__stack_top)
    );
}
```

### 3.2 分步编译、验证与运行

#### 步骤 1：创建实验目录并保存两份源码

这一步干什么：建立本课独立实验目录，准备放入 `kernel.ld` 和 `kernel.c`。

```bash
mkdir -p ~/cs-lab/os1k-02 && cd ~/cs-lab/os1k-02
```

- **操作提示**：在当前目录分别创建 `kernel.ld` 和 `kernel.c`，将上方 **3.1** 的对应完整代码写入其中。

#### 步骤 2：交叉编译并按 `kernel.ld` 链接生成内核镜像

这一步干什么：使用 Clang 编译 `kernel.c`，并强制调用 `ld.lld` 按照 `kernel.ld` 的地址规则输出 `kernel.elf` 与内存映射清单 `kernel.map`。

```bash
clang -std=c11 -O2 -g3 --target=riscv32-unknown-elf -ffreestanding -nostdlib -fno-stack-protector -fuse-ld=lld -Wl,-Tkernel.ld -Wl,-Map=kernel.map -o kernel.elf kernel.c
```

- **参数逐个解释**：
  - `-g3`：保留最完整的 DWARF 调试符号与宏信息，方便后续 `llvm-addr2line` 和 GDB 定位源码行号。
  - `-fuse-ld=lld`：强制使用 LLVM 跨平台链接器 `ld.lld`，避免误用宿主机的 `ld`。
  - `-Wl,-Tkernel.ld`：`-Wl,` 表示把后面的参数透传给链接器，`-Tkernel.ld` 指定使用我们自己的链接脚本。
  - `-Wl,-Map=kernel.map`：让链接器额外生成一份可读的内存布局报告 `kernel.map`。
  - `-o kernel.elf`：输出最终的可执行 ELF 内核镜像。
- **预期输出**：命令静默退出（返回 0），当前目录多出 `kernel.elf` 和 `kernel.map`。

#### 步骤 3：用 `llvm-nm` 检查各段地址与对齐边界

这一步干什么：按地址从低到高列出 `kernel.elf` 里的所有符号，亲眼核对 128KB 栈空间和 4KB 页对齐是否准确生效。

```bash
llvm-nm -n kernel.elf
```

- **参数解释**：
  - `-n`（`--numeric-sort`）：不按字母排序，而是按符号的**物理地址由低到高**排序打印。
- **预期输出与关键字段解读**：
```text
80200000 T boot
8020000c T kernel_main
...
80200040 B __bss
80200040 b bss_probe
80200050 B __bss_end
80220050 B __stack_top
80221000 B __free_ram
84221000 B __free_ram_end
```
- **怎么看懂这些地址**：
  1. `boot` 精确位于 `0x80200000`，一个字节都没有偏。
  2. `bss_probe`（4 个 `uint32_t` 共 16 字节 `0x10`）被精准框在 `__bss`（`0x80200040`）和 `__bss_end`（`0x80200050`）之间。
  3. `__stack_top - __bss_end` = `0x80220050 - 0x80200050` = `0x20000`（正好 128 KB）。
  4. `__free_ram` = `0x80221000`，末三位为 `000`，严格满足 4096 字节（4KB）页对齐！

#### 步骤 4：用 `llvm-objdump` 验证 `boot()` 确实裸奔无压栈

这一步干什么：反汇编 `kernel.elf` 的前 15 行机器码，确认 `boot()` 里没有任何编译器私自插入的压栈指令。

```bash
llvm-objdump -d kernel.elf | head -n 15
```

- **参数解释**：
  - `-d`：反汇编代码段。
  - `| head -n 15`：只取输出的前 15 行，聚焦开头的 `boot()` 和 `kernel_main()`。
- **预期输出与关键字段解读**：
```text
kernel.elf:	file format elf32-littleriscv

Disassembly of section .text:

0000000080200000 <boot>:
80200000: 00021137     	lui	sp, 0x21
...
80200008: 0040006f     	j	0x8020000c <kernel_main>
```
可以看到 `<boot>` 第一条指令直接就在设置 `sp`，然后无条件 `j` 跳向 `kernel_main`，绝对干净。

#### 步骤 5：启动 QEMU 运行内核，并用 Monitor 核对寄存器

这一步干什么：把 `kernel.elf` 装载进 QEMU `virt` 开发板运行，然后切入 QEMU Monitor 控制台查看 CPU 真实的 `pc` 与 `sp` 寄存器。

```bash
qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot -kernel kernel.elf
```

- **新参数解释**：
  - `-kernel kernel.elf`：通知 QEMU 把我们的内核 ELF 各段加载到 `0x80200000`，让 OpenSBI 初始化完成后直接跳过去执行。
- **预期输出与 Monitor 核验操作**：
  OpenSBI 打印完 Banner 并停在 `Domain0 Next Address : 0x0000000080200000` 后，终端看似静止——其实内核正在 `wfi` 节能待机！此时按下 **`Ctrl-A`** 松手再按 **`C`** 切入 `(qemu)` 控制台，输入一条命令核对寄存器：
```text
(qemu) info registers
```
```text
pc       80200038    <-- 稳稳停在 kernel_main() 的 wfi 指令地址
sp       80220050    <-- 精准指向 llvm-nm 查到的 __stack_top 地址！
```
检查完毕后，在 `(qemu)` 控制台输入 `q` 回车（或按 `Ctrl-A -> X`）即可退出。

### 3.3 微实验：改一行亲眼看崩溃隐患

**实验：反证 `__attribute__((naked))` 为什么不能省**

把 `kernel.c` 里 `boot()` 头上的 `__attribute__((naked))` 删掉，改用 `-O0` 无优化编译一次并查看反汇编：

```bash
clang -std=c11 -O0 -g3 --target=riscv32-unknown-elf -ffreestanding -nostdlib -fno-stack-protector -fuse-ld=lld -Wl,-Tkernel.ld -o kernel_bad.elf kernel.c && llvm-objdump -d kernel_bad.elf | head -n 15
```

你会看到 `80200000 <boot>:` 开头立刻多出了 `addi sp, sp, -16` 和 `sw ra, 12(sp)`——编译器在 `sp` 还没赋值前，就先往旧的未知 `sp` 地址写内存了！验证完记得把 `__attribute__((naked))` 加回来。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：把链接器符号当成普通指针变量 `extern char *__bss;`

```diff
- // ❌ 错误：把符号地址里的随机脏数据当成指针地址去写，瞬间触发访问异常
- extern char *__bss;
- extern char *__bss_end;
- memset(__bss, 0, __bss_end - __bss);
+ // ✅ 正确：统一使用空数组 [] 声明，符号名直接求值为链接地址
+ extern char __bss[], __bss_end[];
+ memset(__bss, 0, (size_t)(__bss_end - __bss));
```

**原因分析**：链接器符号不占物理内存存指针值，只存在 ELF 符号表里；写成指针类型会导致编译器多生成一次 `lw` 内存解引用，把 `.bss` 里的第一份脏数据当成地址去清零。

### 4.2 踩坑 2：坑位 2：手写 `memset` 在 `-O2` 下被优化成“自我无限递归”

```diff
  void *memset(void *buf, int c, size_t n) {
-     uint8_t *p = (uint8_t *)buf; // ❌ 错误：-O2 识别成 memset 惯用法，替换成 call memset 无限递归
+     volatile uint8_t *p = (volatile uint8_t *)buf; // ✅ 正确：volatile 阻止循环折叠成库函数调用
      while (n--) *p++ = (uint8_t)c;
      return buf;
  }
```

**原因分析**：开启 `-O2` 时，Clang 会把标准字节赋值循环直接替换为对 `memset` 符号的调用，恰好我们自己就叫 `memset`，结果自己跳自己，瞬间把 128KB 栈压爆。

### 4.3 踩坑 3：坑位 3：在 `kernel.ld` 里漏掉 `KEEP(*(.text.boot));`

```diff
  .text : {
-     *(.text .text.*); // ❌ 错误：boot 可能被排到其他函数后面，或被 --gc-sections 删掉
+     KEEP(*(.text.boot));
+     *(.text .text.*); // ✅ 正确：强制把 boot() 钉死在 0x80200000 第一字节
  }
```

**原因分析**：OpenSBI 跳进 `0x80200000` 时不会去读 C 函数名，它只认地址；一旦 `memset()` 排到了最前面，CPU 就会把普通 C 函数当成入口执行而直接跑飞。

---

## 五、自测与面试追问

**1. 为什么 `kernel.ld` 把 128KB 内核栈放在 `.bss` 后面（往低地址增长），而不放在 `0x80200000` 之前？**
**2. 为什么在 `kernel_main()` 死循环里建议写 `wfi` 指令，而不是空循环 `while(1) {}`？**
**3. `.bss` 段在编译出的 `kernel.elf` 文件里占磁盘体积吗？为什么裸机启动必须自己清零 `.bss`？**
---

> [!tip]- 💡 点击查看解析
> 1. **`0x80200000` 以下是禁区**：`0x80000000 ~ 0x801FFFFF` 驻留着 M-Mode OpenSBI 固件并受 PMP 硬件写保护，往那里压栈会立刻触发 Store Access Fault。
>    - **控制爆炸半径**：把栈放在 `.bss` 之后、取最高地址为 `__stack_top`，就算将来内核发生栈溢出，最坏也只是往低地址覆盖掉 `.bss` 或 `.data`，不会立刻撞毁 OpenSBI 或空闲页池。
> 2. **避免宿主机空烧**：`while(1){}` 会让 QEMU 的模拟循环全速空转，持续吃满宿主机的一颗物理 CPU 核。
>    - **`wfi` 节能挂起**：`wfi`（Wait For Interrupt）提示 CPU 暂停取指直到下一个中断到来；QEMU 收到该指令后会让出宿主 CPU 时间片，CPU 占用率瞬间降回接近 0%。
> 3. **不占文件体积**：在 ELF 节头表中，`.bss` 的类型是 `SHT_NOBITS`，只记录起始地址和总字节数，磁盘文件里不保存任何全零字节，从而大幅缩小内核体积。
>    - **硬件不保证全零**：C 语言标准承诺所有未初始化全局/静态变量初值为 `0`。在 Linux 上由操作系统内核分配零页兑现这个承诺；在裸机上物理 RAM 通电后内容未定义，必须由内核自己在启动第一行代码手动 `memset` 清零。

---

## 六、本课通关打卡

- [ ] 我能手写 `kernel.ld` 的段布局（`.text.boot` → `.text` → `.rodata` → `.data` → `.bss` → 128KB 栈 → 4KB 对齐堆），并说清 `KEEP` 和 `ALIGN(4096)` 的目的。
- [ ] 我已编译出 `kernel.elf`，并用 `llvm-nm -n` 和 `llvm-objdump -d` 验证 `boot` 位于 `0x80200000`，且在 QEMU Monitor 用 `info registers` 核对了 `pc` 和 `sp`。
- [ ] 我彻底理解了 `extern char __bss[]` 与 `extern char *__bss` 的底层区别，以及 `naked` 属性和 `volatile` 防 `memset` 自递归的原理。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS1K-01_RISC-V特权级与QEMU_OpenSBI启动]]
- **下一课**：[[OS1K-03_SBI串口手写printf与PANIC宏]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

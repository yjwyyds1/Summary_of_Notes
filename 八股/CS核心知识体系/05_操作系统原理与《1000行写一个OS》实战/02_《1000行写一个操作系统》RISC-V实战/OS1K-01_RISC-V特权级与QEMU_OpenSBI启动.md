---
id: OS1K-01
title: RISC-V 特权级与 QEMU OpenSBI 启动
aliases:
  - OS1K-01
  - RISC-V特权级架构
  - QEMU与OpenSBI启动流程
module: 05_操作系统原理与《1000行写一个OS》实战/02_《1000行写一个操作系统》RISC-V实战
source_books:
  - "《Operating System in 1,000 Lines》Ch.1-3 Getting Started & RISC-V 101"
  - "《The RISC-V Instruction Set Manual, Vol. II: Privileged Architecture》"
prerequisites:
  - "[[OS-01_受限直接执行用户态与内核态切换]]"
status: todo
estimated_minutes: 30
tags:
  - OS1K
  - RISC-V
  - QEMU
  - OpenSBI
  - 裸机开发
---

# OS1K-01：RISC-V 特权级与 QEMU OpenSBI 启动

> [!abstract] 🧭 本课定位
> 学完本课，你将配齐 `clang + lld + qemu-system-riscv32` 裸机开发工具链，彻底搞懂 RISC-V 三级特权模型、物理内存映射，以及 OpenSBI 如何在通电后把控制权交到 `0x80200000`。
> - **上一课**：[[OS-07_VFS_inode页缓存与WAL崩溃一致性]] ｜ **下一课**：[[OS1K-02_裸机链接脚本kernel_ld与boot入口]]
> - **跨学科联动**：[[OS-01_受限直接执行用户态与内核态切换]] | [[OS1K-03_SBI串口手写printf与PANIC宏]] | [[OS1K-04_CSR寄存器stvec与trap_frame现场保存]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

平时写 C 语言程序时，我们只管写 `main()` 和 `printf()`，程序就能在终端输出文字。这背后是因为宿主操作系统和 `glibc` 充当了“全职保姆”：提前分配好了栈和内存，并把屏幕输出封装成了系统调用。

当我们要**从零写出自己的操作系统**时，没有任何宿主系统可以依赖，立刻会撞上两个最现实的拦路虎：

1. **谁来热身硬件**：CPU 刚通电时内存空空如也、串口还没初始化，如果连第一行开机代码都要自己摸透主板芯片手册，光点灯和串口驱动就会耗掉几千行代码。
2. **谁来隔离权力**：如果用户程序也能随意读写硬件寄存器或修改页表，一个死循环或野指针就能让整台机器彻底瘫痪。

为了解决这两个问题，RISC-V 与 QEMU 搭建了一套“**固件打底 + 三级分权**”的机制：

- **为什么用 RISC-V 起步而不是 x86**：x86 开机必须从 16 位实模式起步，手动打开 A20 地址线、构造 GDT 全局描述符表、切入 32 位保护模式，光引导程序就要写上千行；而 RISC-V 没有任何历史包袱，设计干净。
- **OpenSBI 充当“硬件保姆 + 固件服务员”**：它运行在最高权限层（M-Mode），上电后先把串口、中断委托和内存保护全部铺好，再降权跳转到 `0x80200000`，让你的 OS 内核一上场就能直接跑 C 代码。

> [!summary] ⚡ 核心结论
> 1. **RISC-V 三级特权级**：**M-Mode**（OpenSBI 固件） > **S-Mode**（我们的 OS 内核） > **U-Mode**（用户程序），层层隔离越权访问。
> 2. **QEMU `virt` 启动接力棒**：`0x1000` Boot ROM → `0x80000000` **OpenSBI（M-Mode）** → `mret` 降权跳转到 **`0x80200000`（S-Mode 内核）**。
> 3. **SBI 固件服务**：S-Mode 内核通过 `ecall` 向 M-Mode OpenSBI 请求打印字符、设定定时器或关机，还没写驱动就能先用串口输出调试日志。
> 4. **裸机编译铁律**：编译内核必须带上 `--target=riscv32-unknown-elf -ffreestanding -nostdlib -fno-stack-protector`，分别配置目标架构、独立环境、默认链接和栈保护；仍须提供编译器可能生成的运行时辅助函数。

---

## 二、核心原理分步讲透

### 2.1 RISC-V 三级特权级：为什么要把权力分成三层？

操作系统课常讲“内核态 vs 用户态”两级划分，但 RISC-V 专门在内核态之上又加了一层 **Machine Mode（机器模式，M-Mode）**，把软件栈拆成三层：

| RISC-V 特权级 | 硬件编码 | 对应 x86 概念 | 典型运行软件 | 核心特权 CSR 寄存器前缀 |
| :--- | :--- | :--- | :--- | :--- |
| **M-Mode (Machine)** | `3 (11b)` | BIOS / UEFI / SMM | OpenSBI / RustSBI 固件 | `mstatus`, `mtvec`, `mepc`, `mcause` |
| **S-Mode (Supervisor)** | `1 (01b)` | Ring 0 (Kernel) | Linux / 1000 行 OS 内核 | `sstatus`, `stvec`, `sepc`, `satp` |
| **U-Mode (User)** | `0 (00b)` | Ring 3 (User) | Shell、普通应用程序 | 无权访问特权 CSR（访问即触发异常） |

**为什么多出 M-Mode 这一层？** 不同厂商的 RISC-V 开发板，底层串口芯片、中断控制器和复位方式各不相同。把芯片原厂差异全部收口在 M-Mode 的 OpenSBI 固件里，S-Mode 的操作系统只需要调用统一的 **SBI（Supervisor Binary Interface）** 标准接口，就能一套内核代码通吃各种硬件板卡。

硬件如何在指令层面防越权？RISC-V 所有控制状态寄存器（CSR）的 12 位地址中，**第 `[9:8]` 位编码了访问所需的最低特权级**：例如 `mstatus` 地址是 `0x300`，`[9:8]` 位为 `11b`（即 3 = M-Mode）。当 S-Mode（`01b`）代码企图读写 `mstatus` 时，CPU 译码阶段直接判定越权，立刻触发 `scause = 2`（Illegal Instruction 非法指令异常）。

### 2.2 QEMU `virt` 加电启动接力全流程

当我们在 QEMU 里启动一块虚拟的 `virt` 开发板时，控制权会像接力赛一样经过四棒传递：

```mermaid
flowchart TD
    RST["1. CPU 复位上电<br/>M-Mode, PC = 0x1000"] --> ROM["2. QEMU Boot ROM<br/>准备 hartid/DTB 并跳转"]
    ROM --> SBI["3. OpenSBI 固件 (M-Mode)<br/>地址: 0x80000000 ~ 0x801FFFFF"]
    SBI -->|"设 medeleg 委托异常<br/>PMP 锁死前 2MB<br/>mret 降权至 S-Mode"| KERN["4. 我们的 OS 内核 (S-Mode)<br/>起始地址: 0x80200000"]
    KERN -->|"sret 降权至 U-Mode"| USER["5. 用户态进程 (U-Mode)<br/>隔离的虚拟地址空间"]
```

我们来逐一拆解 OpenSBI 在后台默默完成的四个关键动作：

1. **QEMU 装载内存镜像**：QEMU 默认为 `virt` 分配 128MB 物理内存（从 `0x80000000` 到 `0x88000000`），把 OpenSBI 固件装入 `0x80000000`，把我们的内核 `kernel.elf` 装入 `0x80200000`，并在高地址处生成描述硬件外设布局的设备树（**DTB**）。
2. **Boot ROM 交接硬件参数**：CPU 通电后在 M-Mode 从只读区 `0x1000` 启动，将当前 CPU 核编号 `hartid` 放入寄存器 `a0`、DTB 设备树地址放入 `a1`，随后跳往 `0x80000000`。
3. **OpenSBI 完成三项初始化**：
   - 初始化 `UART0` 串口（位于 `0x10000000`），在终端打印 OpenSBI 启动 Logo。
   - 设置 **`medeleg` / `mideleg` 委托寄存器**：告诉硬件“以后 U-Mode 触发的 `ecall` 系统调用和缺页异常，不要来烦 M-Mode，直接交给 S-Mode 内核处理”，从而避免每次系统调用多绕一次 M-Mode。
   - 配置 **PMP（物理内存保护）**：把 `0x80000000 ~ 0x801FFFFF` 这 2MB 固件内存锁死，禁止 S-Mode 和 U-Mode 读写或覆盖。
4. **`mret` 单指令原子降权**：OpenSBI 将 `mepc` 寄存器设为 `0x80200000`，把 `mstatus.MPP` 字段设为 `01`（代表 S-Mode），最后执行一条 `mret` 指令，CPU 瞬间降权到 S-Mode 并从 `0x80200000` 开始执行我们的第一条指令。

### 2.3 QEMU `virt` 物理内存映射图（Memory Map）

在 RISC-V 平台上，CPU 访问外设不像 x86 那样使用独立的 `in`/`out` 端口指令，而是采用 **MMIO（内存映射 I/O）**：外设寄存器和物理内存共用同一套 32 位物理地址空间，读写特定地址就是在操作对应硬件：

| 物理地址 | 大小 | 设备 / 区域 | 用途与访问权限说明 |
| :--- | :--- | :--- | :--- |
| `0x0000_1000` | `4 KB` | **Boot ROM** | 上电复位第一条指令，传 `hartid`/`dtb` 后跳往 `0x80000000` |
| `0x0200_0000` | `64 KB` | **CLINT** | 核心本地中断器与硬件定时器（`mtime` / `mtimecmp`） |
| `0x0C00_0000` | `4 MB` | **PLIC** | 平台级外设中断控制器（路由串口、磁盘等外部中断） |
| `0x1000_0000` | `256 B` | **UART0** | 16550 兼容串口 MMIO 寄存器，OpenSBI 替我们操作它打印字符 |
| `0x1000_1000` | `4 KB` | **VirtIO-MMIO** | 虚拟磁盘 / 网卡等半虚拟化设备槽位 |
| `0x8000_0000` | `2 MB` | **OpenSBI 固件** | M-Mode 常驻内存，受 PMP 硬件保护，S-Mode 无权读写 |
| `0x8020_0000` | `~126 MB` | **OS 内核与物理 RAM** | **我们的 `kernel.elf` 入口位置与内核可用物理内存池** |

> [!note]- 🔎 进阶拓展：RISC-V 通用寄存器 ABI 速查与无 MMU 单片机边界
> **1. 写汇编前必背：RISC-V 32 位通用寄存器 ABI 速查**
> | 编号 | 别名 | 用途与在 OS1K 实战中的角色 | 调用约定保存者 |
> | :--- | :--- | :--- | :--- |
> | `x0` | `zero` | 硬件恒为 `0`（清零源/丢弃写入结果，无需保存到栈） | — |
> | `x1` | `ra` | 返回地址（进程上下文切换时，通过改写栈上 `ra` 伪造入口） | Caller |
> | `x2` | `sp` | 栈指针（`boot()` 第一条指令必须先初始化它） | Callee |
> | `x3` / `x4` | `gp` / `tp` | 全局指针 / 线程指针（异常现场 `trap_frame` 全量保存） | — |
> | `x5~7, 28~31` | `t0~t6` | 临时寄存器（函数调用不保留，但异常 `trap_frame` 必须保存） | Caller |
> | `x8~9, 18~27` | `s0~s11` | 保留寄存器（任务切换 `switch_context` 必须保存这 12 个） | Callee |
> | `x10~x17` | `a0~a7` | 参数与返回值（SBI 规定 `a6`=FID, `a7`=EID, `a0/a1` 返回） | Caller |
>
> **2. 架构适用边界**：物联网低成本单片机（如无 MMU 的 RV32E 核心）通常只实现 M-Mode 和 U-Mode，根本没有 S-Mode 与虚拟内存硬件，这类芯片不跑 OpenSBI，而是直接把 FreeRTOS 等实时系统烧录在 M-Mode 运行。

---

## 三、动手实践：分步拆解与可运行实验

本节不塞一长串大脚本，我们把环境核验、RISC-V 交叉编译、反汇编验证和 QEMU 启动拆成 **7 个独立小步骤**，每跑一步就能亲眼看到对应原理的证据。

### 步骤 1：创建本课独立实验目录

这一步干什么：在宿主 Linux / WSL2 / macOS 终端下建立专属实验目录并进入该目录，避免污染其他项目文件。

```bash
mkdir -p ~/cs-lab/os1k-01 && cd ~/cs-lab/os1k-01
```

- **参数与符号解释**：
  - `mkdir -p`：创建目录；`-p` 表示若父目录 `~/cs-lab` 不存在则自动一并创建，且目录已存在时不报错。
  - `&&`：逻辑与连接符，只有左边建目录成功，才执行右边的 `cd` 切换路径。
- **预期输出**：命令静默退出（无输出即成功），终端提示符当前路径变为 `~/cs-lab/os1k-01`。

### 步骤 2：检查裸机交叉工具链与 QEMU 是否齐备

这一步干什么：一次性确认编译 RISC-V 内核所需的编译器、链接器、二进制分析工具和 QEMU 模拟器都已安装且在 `PATH` 中。

```bash
command -v clang ld.lld llvm-objdump llvm-nm llvm-objcopy qemu-system-riscv32
```

- **参数与符号解释**：
  - `command -v`：POSIX 标准命令，用于查找可执行文件的绝对路径（若全部找到则返回状态码 `0`，漏掉任意一个则后续需要安装）。
  - `clang`：自带多架构后端的 C 编译器（无需单独安装 `riscv32-unknown-elf-gcc`，靠 `--target` 即可交叉编译）。
  - `ld.lld`：LLVM 跨平台链接器，专门按 `kernel.ld` 布局 RISC-V ELF 文件（宿主机默认 `ld` 只认 x86/ARM64，不能用）。
  - `llvm-objdump` / `llvm-nm` / `llvm-objcopy`：分别用于反汇编机器码、查看符号地址表、裁剪二进制镜像。
  - `qemu-system-riscv32`：32 位 RISC-V 硬件全系统模拟器。
- **预期输出与安装补救**：终端会逐行打印这 6 个命令的绝对路径（如 `/usr/bin/clang`）。如果输出行数不足 6 行，请按系统补装：
  - Ubuntu / WSL2：`sudo apt update && sudo apt install -y clang lld llvm qemu-system-misc`
  - macOS（Homebrew）：`brew install llvm lld qemu`

### 步骤 3：验证 QEMU 支持 `virt` 开发板

这一步干什么：确认当前安装的 QEMU 模拟器内置了标准 `virt` 虚拟开发板型号（后续所有 OS1K 实验都运行在这块板子上）。

```bash
qemu-system-riscv32 -machine help | grep "^virt "
```

- **参数与符号解释**：
  - `-machine help`：让 QEMU 列出所有支持的虚拟主板型号后直接退出，不启动虚拟机。
  - `|`：管道符，把前一条命令的标准输出送给后一条命令作为输入。
  - `grep "^virt "`：按行过滤出以 `virt `（`virt` 后跟空格）开头的行，避免匹配到 `virtio` 等无关行。
- **预期输出**：
```text
virt                 RISC-V VirtIO board
```
看到这行即说明硬件模拟底座就绪。

### 步骤 4：编写极简 RV32 裸机冒烟测试文件 `smoke.c`

这一步干什么：创建一个不引用任何 `#include` 标准库头文件的极简 C 函数，用来测试裸机交叉编译。

```bash
cat << 'EOF' > smoke.c
int test_rv32(int a, int b) {
    return a + b + 42;
}
EOF
```

- **参数与符号解释**：
  - `cat << 'EOF' > smoke.c`：Here-Document 写法，把两个 `EOF` 之间的内容原封不动写入 `smoke.c`；给 `'EOF'` 加单引号可防止 Shell 误解析内部的 `$` 等特殊符号。
- **预期输出**：当前目录下生成 `smoke.c`，无标准输出。

### 步骤 5：用 Clang 交叉编译生成 RISC-V 目标文件

这一步干什么：在没有任何操作系统头文件的“裸机模式”下，把 `smoke.c` 编译成 32 位 RISC-V 目标文件 `smoke.o`。

```bash
clang -std=c11 -O2 --target=riscv32-unknown-elf -ffreestanding -fno-stack-protector -c smoke.c -o smoke.o
```

- **参数与符号解释**（**核心！以后编译内核全靠这组参数**）：
  - `-std=c11`：指定使用 C11 语言标准。
  - `-O2`：开启二级优化，消除冗余栈帧，让生成的 RISC-V 汇编干净紧凑。
  - `--target=riscv32-unknown-elf`：告诉 Clang 目标 CPU 是 **32 位 RISC-V**、无特定厂商（`unknown`）、输出裸机 **ELF** 格式。
  - `-ffreestanding`：告诉编译器当前是“独立裸机环境”（没有完整 `libc`，入口函数也不一定是 `main`），它不是“绝不生成 `memcpy`/`memset`”的保证；GCC 的独立环境仍要求提供 `memcpy`、`memmove`、`memset`、`memcmp`。
  - `-fno-stack-protector`：关闭栈溢出金丝雀保护（否则编译器会插入 `__stack_chk_fail` 调用，在没有 `libc` 的裸机里直接链接报错）。
  - `-c`：只编译生成目标文件（`.o`），暂不执行链接。
  - `-o smoke.o`：指定输出文件名。
- **预期输出**：命令静默成功，当前目录多出 `smoke.o`。

### 步骤 6：反汇编验证生成的确实是 RISC-V 指令

这一步干什么：用 `llvm-objdump` 打开 `smoke.o`，亲眼确认编译器生成的是货真价实的 RISC-V 机器码，顺便直观认识函数调用 ABI。

```bash
llvm-objdump -d smoke.o
```

- **参数与符号解释**：
  - `-d`（`--disassemble`）：对目标文件中的可执行代码段（`.text`）进行反汇编，把十六进制机器码翻译成汇编指令。
- **预期输出与关键字段解读**：
```text
smoke.o:	file format elf32-littleriscv

Disassembly of section .text:

00000000 <test_rv32>:
       0: 00b50533     	add	a0, a0, a1
       4: 02a50513     	addi	a0, a0, 42
       8: 00008067     	ret
```
- **怎么看懂这 3 行**：
  1. 第一行 `elf32-littleriscv` 确认文件格式是 **32 位小端序 RISC-V ELF**，而非宿主机的 `x86-64` 或 `aarch64`。
  2. `add a0, a0, a1`：第 1 个参数 `a` 在 `a0`，第 2 个参数 `b` 在 `a1`，两者相加结果存回 `a0`（RISC-V ABI 约定返回值也用 `a0`）。
  3. `addi a0, a0, 42`：给 `a0` 加上立即数 `42`，然后 `ret` 返回。因为开了 `-O2`，全程没动用内存栈！

### 步骤 7：启动空载 QEMU + OpenSBI 观察接力交接点

这一步干什么：不挂载任何内核，直接点亮 QEMU `virt` 开发板，观察内置 OpenSBI 固件从 `0x80000000` 启动并把接力棒指向 `0x80200000` 的全过程。

```bash
qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot
```

- **参数与符号解释**：
  - `-machine virt`：使用标准 RISC-V VirtIO 虚拟主板。
  - `-bios default`：加载 QEMU 内置的默认固件（即 M-Mode 的 **OpenSBI**）。
  - `-nographic`：关闭图形窗口，全部输入输出都走当前字符终端。
  - `-serial mon:stdio`：把虚拟机的串口 0（UART0）和 QEMU Monitor 控制台同时复用到当前终端的 `stdio`。
  - `--no-reboot`：如果以后我们的内核崩溃导致系统重启，直接停机而不是无限重启循环，方便保留案发现场。
- **预期输出与关键字段解读**：
```text
OpenSBI v1.3.1
   ____                    _____ ____ _____
  / __ \                  / ____|  _ \_   _|
...
Platform Name             : riscv-virtio,qemu
Boot HART ISA             : rv32imafdcsu
Domain0 Next Address      : 0x0000000080200000
Domain0 Next Mode         : S-mode
```
- **怎么看懂输出**：
  - `Boot HART ISA : rv32imafdcsu`：表示虚拟 CPU 支持 32 位整数（`i`）、乘除（`m`）、原子（`a`）、单双精度浮点（`f/d`）、压缩指令（`c`），以及 **S-Mode（`s`）和 U-Mode（`u`）**。
  - `Domain0 Next Address : 0x0000000080200000` 与 `Domain0 Next Mode : S-mode`：这正是 OpenSBI 宣布“硬件已就绪，即将以 **S-Mode** 跳往 **`0x80200000`** 执行下一阶段内核”（因为现在还没传 `-kernel`，所以跳过去会停住）。
- **如何退出 QEMU**：按 **`Ctrl-A`**（同时按住 Ctrl 和 A 后**全部松手**），再按 **`X`** 即可立刻退出虚拟机回到宿主机终端。

### 步骤 8（微实验）：改一个参数亲眼看变化

1. **实验 A（亲眼见证 `-O0` 如何偷偷操作 `sp` 栈指针）**：
   把步骤 5 的 `-O2` 改为 `-O0` 再编译一次，并反汇编对比：
   ```bash
   clang -std=c11 -O0 --target=riscv32-unknown-elf -ffreestanding -fno-stack-protector -c smoke.c -o smoke_o0.o && llvm-objdump -d smoke_o0.o
   ```
   你会看到函数开头立刻多出了 `addi sp, sp, -16` 和 `sw` 压栈指令。这直接证明了一个事实：在下一课 `boot()` 还没设好 `sp` 之前，如果允许编译器自己生成普通 C 函数序言，CPU 会瞬间往无效栈地址写数据而崩溃！
2. **实验 B（预演 GDB 冻结调试）**：
   在步骤 7 的命令末尾加上 `-s -S` 两个调试参数：
   ```bash
   qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot -s -S
   ```
   - `-s`：在宿主机 TCP `1234` 端口开启 GDB 远程调试服务端。
   - `-S`：启动 QEMU 后立刻冻结 CPU，停在第一条复位指令处等待调试器连接。
   终端会静默等待，此时你可以按 `Ctrl-A` 松手按 `X` 退出，后续调试内核卡死全靠它。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：裸机编译漏掉 `-ffreestanding`、`-fno-stack-protector` 或 `-fuse-ld=lld`

```diff
- # ❌ 错误：依赖宿主机默认配置，悄悄插入 __stack_chk_fail 或调用宿主机 x86 ld 链接失败
- clang -O2 --target=riscv32-unknown-elf kernel.c -o kernel.elf
+ # ✅ 正确：显式裸机参数，禁用栈保护与标准库假设，强制使用 lld 跨平台链接
+ clang -std=c11 -O2 -g3 -Wall -Wextra \
+   --target=riscv32-unknown-elf -ffreestanding -nostdlib \
+   -fno-stack-protector -fuse-ld=lld -Wl,-Tkernel.ld -o kernel.elf kernel.c
```

**原因分析**：如果不加 `-fuse-ld=lld`，Clang 在链接阶段可能调用宿主机的 `/usr/bin/ld`（它不认识 RISC-V 指令集）；如果不加 `-fno-stack-protector`，编译器会在函数里插入 `__stack_chk_fail` 符号检查，在没有 `libc` 的 `-nostdlib` 环境下直接报错 `undefined symbol`。

### 4.2 踩坑 2：坑位 2：在 QEMU 终端狂按 `Ctrl-C` 退不出来，或误传 `-bios none`

```diff
- # ❌ 错误：-bios none 会跳过 OpenSBI（导致串口无固件可用），且狂按 Ctrl-C 退不出 QEMU
- qemu-system-riscv32 -machine virt -bios none -nographic -kernel kernel.elf
+ # ✅ 正确：保留 -bios default 加载 OpenSBI；退出按 Ctrl-A 再按 X；崩溃不重启加 --no-reboot
+ qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot -kernel kernel.elf
```

**原因分析**：加了 `-serial mon:stdio` 后，`Ctrl-C` 会被原封不动当作 ASCII `0x03` 字符透传给虚拟机的串口，QEMU 本身不会退出；必须使用复用前缀 **`Ctrl-A -> X`** 退出，或者 **`Ctrl-A -> C`** 切入 QEMU Monitor 控制台查看寄存器。

---

## 五、自测与面试追问

**1. 如果在 S-Mode 的裸机内核代码里尝试读写 `mstatus`（M-Mode 寄存器），CPU 会发生什么？**
**2. 为什么 OpenSBI 占用了 `0x80000000 ~ 0x801FFFFF` 这 2MB 内存，内核不能放在 `0x80000000`？**
**3. 在裸机 OS 开发中，`-ffreestanding` 和 `-nostdlib` 分别作用于编译链接的哪个环节？**
---

> [!tip]- 💡 点击查看解析
> 1. **硬件比特位校验**：RISC-V 的 12 位 CSR 地址中，`[9:8]` 位编码了访问所需的最低特权级。`mstatus`（`0x300`）需要 `11b`（M-Mode），而当前 S-Mode 的特权级仅为 `01b`。
>    - **瞬间触发异常**：CPU 在译码阶段即刻拦截该越权访问，根本不会修改寄存器，而是直接触发 **`scause = 2`（Illegal Instruction 非法指令异常）**。
> 2. **固件需要常驻运行**：OpenSBI 并非一次性 Bootloader，在 OS 启动之后，内核每次通过 `ecall` 调用串口打印、设定时钟中断或关机，都要陷入 M-Mode 执行 OpenSBI 里的代码，因此它必须长期驻留内存。
>    - **硬件 PMP 物理隔离**：OpenSBI 初始化完成后会配置 **PMP（Physical Memory Protection）** 锁死前 2MB 内存，禁止 S-Mode 读写或执行；而 `0x80200000` 刚好避开这 2MB 且按 2MB 边界对齐。
> 3. **`-ffreestanding` 作用于编译器前端与优化器**：告知编译器没有完整标准库、入口也不一定是 `main`，不保证代码生成阶段不引入内存辅助函数调用；GCC 明确要求独立环境提供 `memcpy`、`memmove`、`memset`、`memcmp`（但仍允许使用 `<stdint.h>`、`<stdarg.h>` 等编译器自带独立头文件）。
>    - **`-nostdlib` 作用于链接器**：不自动链接默认启动文件及标准库；GCC 下也会省略通常的 libgcc。它不消除目标文件的未定义引用，所需辅助函数必须由内核实现或显式链接适合目标平台的运行时。

---

## 六、本课通关打卡

- [ ] 我已配齐 `clang`、`ld.lld`、`llvm-objdump`、`llvm-nm`、`llvm-objcopy` 和 `qemu-system-riscv32`，跑通了 `smoke.c` 交叉编译反汇编，并在空载 QEMU 中看到了 `Domain0 Next Address : 0x0000000080200000`。
- [ ] 我记住了 QEMU `virt` 核心物理地址（`0x1000`、`0x10000000`、`0x80000000`、`0x80200000`）以及 `Ctrl-A -> X` 退出、`Ctrl-A -> C` 切入 Monitor 的操作。
- [ ] 我能清晰说出 RISC-V M/S/U 三级特权模型、`medeleg` 异常委托，以及 `--target` / `-ffreestanding` / `-nostdlib` / `-fno-stack-protector` 每个参数的作用。


### 裸机内存辅助函数核对

`-ffreestanding` 在 GCC 中隐含 `-fno-builtin`，主要改变宿主环境与普通库函数名的假设，不能推导出“没有任何库调用”。Clang 是本课实际交叉编译器，具体产物仍须检查，不能把 GCC 文档当作 Clang 已运行证明。

```bash
# 检查目标文件引用；即使源码没有显式调用，也检查 memcpy/memset 等
llvm-nm -u smoke.o
llvm-objdump -dr smoke.o
# 内核链接后检查未定义符号，结合 kernel.map 核对辅助函数实现来源
llvm-nm -u kernel.elf
```

不能仅因简单 smoke.c 无未定义符号就断言任意程序都不需要运行时。结构体复制、大数组初始化、除法等代码及不同优化级别可能引入辅助调用；在目标工具链下分别核对。自写 memcpy/memset 的实现还要检查是否被编译回调用自身。


## 原始依据与本次核验

核验日期：2026-11-28。以下仅支持列出的修订点；`source_books` 是阅读线索，不表示已逐章核验。

- [GCC Standards §2.1](https://gcc.gnu.org/onlinedocs/gcc/Standards.html)：明确列出独立环境仍需提供的四个内存函数。
- [GCC C Dialect Options / -ffreestanding](https://gcc.gnu.org/onlinedocs/gcc/C-Dialect-Options.html)：独立环境及隐含 -fno-builtin 的含义。
- [GCC Link Options / -nostdlib](https://gcc.gnu.org/onlinedocs/gcc/Link-Options.html)：省略默认链接不代表编译器不生成辅助调用。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS-07_VFS_inode页缓存与WAL崩溃一致性]]
- **下一课**：[[OS1K-02_裸机链接脚本kernel_ld与boot入口]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

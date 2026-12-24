---
id: ENG-05
title: ASan与UBSan内存越界溢出秒抓实战
aliases:
  - ENG-05
  - ASan与UBSan实战
  - Sanitizer内存排错
module: 01_Linux与工程工具链 / 02_编译链接与调试器
source_books:
  - "Google Sanitizers Wiki (AddressSanitizer / UBSan)"
  - "MIT Missing Semester: Debugging and Profiling"
  - "GCC & Clang Instrumentation Options"
prerequisites:
  - "[[ENG-04_GDB调试器5分钟实战排错手册|ENG-04]]"
status: todo
estimated_minutes: 35
tags:
  - engineering
  - asan
  - ubsan
  - memory-safety
  - sanitizer
---

# ENG-05：ASan与UBSan内存越界溢出秒抓实战

> [!abstract] 🧭 本课定位
> 学完本课，你将掌握 Google AddressSanitizer（ASan）与 UndefinedBehaviorSanitizer（UBSan）的工作原理，在堆/栈越界、释放后使用或未定义行为发生的第一微秒直接报错并精准定位到行号。
> - **前置依赖**：[[ENG-04_GDB调试器5分钟实战排错手册|ENG-04 GDB 调试器实战]]
> - **跨课联动**：[[CPP-15_RAII资源获取即初始化与异常栈展开|C++ 智能指针与内存安全]] · [[ENG-08_GoogleTest单元测试与CTest回归锁死|ENG-08 CTest 自动化回归]]
> - **上一课**：[[ENG-04_GDB调试器5分钟实战排错手册|ENG-04]] ｜ **下一课**：[[ENG-06_Modern_CMake核心Target与属性传播|ENG-06 Modern CMake 核心：Target 与属性传播]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

C/C++ 为了追求极限运行效率，语言本身**既不检查数组下标越界，也不拦截释放后继续访问**。这在大型工程里会制造两类极难排查的灾难：

- **潜伏延迟爆炸（定时炸弹）**：数组写越界 1 个字节，或 `delete` 后又读了悬空指针（Use-After-Free），本地单测常常“绿灯全过”；然而踩坏的数据属于相邻对象，程序跑两小时后才在毫不相干的模块里随机段错误，用 GDB 看到的只是“死前最后现场”，早已找不到当初是谁踩坏了内存。
- **未定义行为被编译器“顺手删代码”**：有符号整数溢出（如 `INT_MAX + 1`）、空指针解引用、除零在 C++ 标准里属于**未定义行为（UB）**。开启 `-O2` 优化后，编译器默认假设“合法程序绝不会发生 UB”，甚至会把你的 `if (x + 1 < x)` 防溢出校验分支直接优化删掉！

传统的 `Valgrind` 虽然能查内存越界，但它是在虚拟机里逐条翻译执行机器码，**会把程序拖慢 15~30 倍**，跑大型服务和单元测试慢到不可接受。

**ASan + UBSan 就像在编译阶段给每块内存周围埋上“电子报警地雷”**：编译器直接在每次内存读写前自动插入几条极轻量的查表指令，**仅带来约 2 倍耗时开销**，一旦越界或溢出发生，第一微秒当场熔断并打印完整案发栈。

> [!summary] ⚡ 核心结论
> 1. **日常排查黄金编译参数**：`-g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all`。
> 2. **ASan 底层核心 = 1:8 影子内存 + 红区毒药 + 隔离队列**：每 8 字节应用内存对应 1 字节影子状态，对象两侧埋毒区、释放后推入隔离区延后复用，秒抓越界与 UAF 并打印三段式堆栈。
> 3. **UBSan 专治隐蔽未定义行为**：零误报捕获有符号溢出、除零、移位超界，必须搭配 `-fno-sanitize-recover=all` 让 CI 遇错立即返回非零退出码。

---

## 二、核心原理分步讲透

### 2.1 ASan 是如何做到只拖慢 2 倍就能拦截所有越界的？

ASan 之所以比 Valgrind 快 10 倍，关键在于它把校验逻辑直接**编译进原生机器码**，并通过数学映射 `1:8` 快速查账。

```mermaid
flowchart TD
    CODE["业务代码: *ptr = 42"] -->|"编译期自动插桩"| INST["计算影子地址: shadow = (ptr >> 3) + Offset"]
    INST --> CHK{"读取 *shadow == 0 ?"}
    CHK -->|"是 (这 8 字节全合法)"| OK["正常写入 *ptr = 42"]
    CHK -->|"否 (踩中红区或已释放毒药)"| TRAP["跳转 __asan_report_store4()"]
    TRAP --> REPORT["打印越界类型 + 案发栈 / 释放栈 / 分配栈并终止进程"]
```

整个拦截链路分为以下 **4 个步骤**：

1. **红区（Redzone）隔离**：当你在堆或栈上申请一块内存（比如 `int arr[4]` 占 16 字节）时，ASan 接管了内存分配器，悄悄在数组**前面和后面各多划出一圈禁止访问的保护区（Redzone）**。
2. **1:8 影子内存（Shadow Memory）映射**：系统在虚拟地址空间划出一块专用的“账本内存”。每 **8 字节**正常应用内存，只对应账本里的 **1 字节**影子字节（所以体积只需 1/8）。把指针右移 3 位（`ptr >> 3`）再加上固定基址偏移，一条 CPU 位移指令就能算出它对应的账本位置。
3. **编译期插桩查账**：只要代码里出现 `*ptr = 42` 这样的读写指令，编译器都会在前面自动插两行检查：读一下对应的影子字节是不是 `0`（全合法）。如果是 `0` 就直接放行；非 `0` 就说明踩进了红区或者踩中了尾部未对齐的残余毒区，立即调用报错函数。
4. **Quarantine 隔离队列（专治 Use-After-Free）**：普通 `free(p)` 会把地址立刻放回空闲链表，紧接着下一个 `malloc` 马上复用同一块地址，导致野指针复写新对象而不报错。ASan 接管 `free/delete` 后，**不急着归还地址**，而是把该区域影子字节涂成 `0xFD` 毒药，关进一个约 256MB 的先进先出（FIFO）隔离队列里，并记下当时是谁释放的，确保野指针只要回头读写必踩雷。

### 2.2 影子内存状态编码速查表

读懂影子字节的值，就能看懂 ASan 报告底部的内存地图（Shadow bytes around the buggy address）：

```mermaid
flowchart TD
    subgraph APP["应用内存空间 (每 8 字节对齐划分为 1 组)"]
        direction TB
        A1["左堆红区 (8B, 不可访问)"] --- A2["malloc(16) 前 8B (合法负载)"] --- A3["malloc(16) 后 8B (合法负载)"] --- A4["右堆红区 (8B, 不可访问)"] --- A5["已释放块前 8B (隔离区 UAF)"] --- A6["已释放块后 8B (隔离区 UAF)"]
    end

    subgraph SHD["影子内存账本 (每 1 字节记录对应 8 字节合法性)"]
        direction TB
        S1["0xFA (堆红区毒药)"] --- S2["0x00 (8B 全合法)"] --- S3["0x00 (8B 全合法)"] --- S4["0xFA (堆红区毒药)"] --- S5["0xFD (UAF 隔离毒药)"] --- S6["0xFD (UAF 隔离毒药)"]
    end

    A1 -->|"(addr >> 3) + Offset"| S1
    A2 -->|"(addr >> 3) + Offset"| S2
    A3 -->|"(addr >> 3) + Offset"| S3
    A4 -->|"(addr >> 3) + Offset"| S4
    A5 -->|"(addr >> 3) + Offset"| S5
    A6 -->|"(addr >> 3) + Offset"| S6
```

| 影子字节值 | 对应 8 字节应用内存含义 | 常见触发场景 |
| :---: | :--- | :--- |
| **`0x00`** | 8 字节全部合法可读写 | 正常已分配对象的对齐内部空间 |
| **`0x01` ~ `0x07`** | 仅前 `k` 字节合法，末尾 `8 - k` 字节有毒 | 如 `new char[5]` 对应 `0x05`，写 `buf[5]` 第 6 字节瞬间被抓 |
| **`0xFA`** | 堆对象左右红区（Heap left/right redzone） | `new`/`malloc` 出来的动态数组下标越界 |
| **`0xF1` / `0xF3`** | 栈对象左/右红区（Stack left/right redzone） | 栈上局部数组 `int arr[4]` 越界访问 `arr[4]` |
| **`0xFD`** | 已释放的堆内存（位于 Quarantine 隔离区） | 释放后使用（Use-After-Free）或重复释放（Double-Free） |

### 2.3 Sanitizer 家族工具选型与冲突规则

| 工具名称 | 编译与链接参数 | 专抓哪类 Bug | 运行开销 | 能否共存 |
| :--- | :--- | :--- | :---: | :--- |
| **ASan** | `-fsanitize=address` | 堆/栈/全局越界、UAF、Double-Free、内存泄漏（默认含 LSan） | ~2x | 可与 UBSan 同开 |
| **UBSan** | `-fsanitize=undefined` | 有符号整数溢出、除零、空指针解引用、移位超界、类型未对齐 | ~1.2x | 可与 ASan 或 TSan 同开 |
| **TSan** | `-fsanitize=thread` | 多线程数据竞争（Data Race）、死锁潜在顺序冲突 | ~5~15x | **严禁与 ASan 同开** |
| **MSan** | `-fsanitize=memory` (Clang) | 读取了未初始化的栈/堆内存 | ~3x | **严禁与 ASan 同开** |

> [!note]- 🔎 进阶拓展：汇编插桩指令、为什么选 `-O1` 与 ASan 的两个盲区
> - **ASan 编译期插桩长什么样？** 对于 `*p = 1`，开启 ASan 后编译器生成类似下面的 x86-64 汇编（只多 3 条指令，无系统调用开销）：
> ```asm
> mov  rax, rdi
> shr  rax, 3                         ; 计算 shadow_idx = ptr >> 3
> cmp  BYTE PTR [rax+0x7fff8000], 0   ; 查询对应影子字节是否为 0
> jne  __asan_report_store4           ; 非 0 则跳转至报警桩函数
> mov  DWORD PTR [rdi], 1             ; 合法，正常写入
> ```
> - **为什么官方推荐 `-O1 -fno-omit-frame-pointer` 而不是 `-O0`？**
>   - `-O0` 下编译器会生成大量冗余的局部变量读写指令，每条都会触发一次影子查表，既慢又臃肿；`-O1` 消除了多余栈操作，速度比 `-O0` 快 2~3 倍，同时又不会像 `-O2` 那样把函数全部内联导致堆栈看不清。
>   - `-fno-omit-frame-pointer` 强制保留 `RBP` 栈帧指针链表，让 ASan 每次 `malloc`/`free` 时都能在纳秒级完成快速栈回溯。
> - **ASan 的两大结构性盲区**：
>   - ① **大步长跨红区跳跃**：如果指针一下子偏移几百字节越过了红区，恰好落进另一个合法对象内部，ASan 看到目标影子字节是 `0x00` 就不会报警。
>   - ② **结构体内部相邻字段越界**：例如 `struct S { int a[4]; int b; };`，由于 C/C++ ABI 严格规定结构体成员内存必须紧挨着排布，ASan 不能在 `a` 和 `b` 之间插红区，写 `s.a[4]` 踩到 `s.b` 时需要配合 **`-fsanitize=bounds`** 来捕获。

---

## 本章用到的命令参数与接口速查

### 1. 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` | `coreutils` / Bash | 建实验目录并切入 | 不同 Sanitizer（如 ASan 与 TSan）建议各自建独立 `build-*` 目录 |
| `g++ -g -O1 -fno-omit-frame-pointer` | GCC / Clang | `-g` 留行号；`-O1` 消除多余栈访存（比 `-O0` 快 2~3x 且不像 `-O2` 过度内联）；`-fno-omit-frame-pointer` 保留 `RBP` 帧指针链表加速栈回溯 | Google Sanitizer 官方黄金基础组合 |
| `-fsanitize=address` | GCC / Clang (ASan) | 启用 AddressSanitizer（1:8 影子内存 + 红区 + 隔离队列），Linux 下默认附带 LSan 查内存泄漏 | **编译期和链接期都必须传此参数**；严禁与 `-fsanitize=thread` 或 `memory` 同开 |
| `-fsanitize=undefined` | GCC / Clang (UBSan) | 启用 UndefinedBehaviorSanitizer，抓有符号溢出、除零、空指针解引用、移位超界等 | 可与 ASan 合并写成 `-fsanitize=address,undefined`；结构体相邻字段越界可补 `-fsanitize=bounds` |
| `-fno-sanitize-recover=all` | GCC / Clang (CI 门禁) | 强制 UBSan 遇任意报错立刻终止并返回非零退出码 | **不加此项时 UBSan 打完报错仍会继续跑并返回 `0`**，让 CI 静默放行严重隐患 |
| `-fsanitize=thread` / `-fsanitize=memory` | GCC / Clang | TSan 抓多线程数据竞争；MSan（Clang）抓读未初始化内存 | 两者均与 ASan 互斥（争抢影子虚拟地址区） |
| `; echo "exit_code=$?"` | Bash 分隔符 / 退出码 | 不管前一条命令是否失败都继续执行并打印其退出码 `$?` | 不能用 `&&`，因为测试程序崩溃返回非零时会跳过 `echo` |
| `ulimit -v unlimited` | Bash 内置命令 | 解除进程虚拟地址空间上限 | ASan 启动须通过 `mmap` 保留约 16TB **虚拟地址**（非物理 RAM），受限时启动即报错 |
| `LSAN_OPTIONS=suppressions=lsan.supp` | LSan 运行时环境变量 | 屏蔽闭源三方库中的已知泄漏误报 | 尽量只针对确凿的三方库符号编写抑制规则 |

### 2. 头文件与 C++/编译器扩展速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `INT_MAX` | `<climits>` (C++ / C) | `int` 类型能表示的最大正整数值（常见 32 位为 `2147483647`） | `INT_MAX + 1` 属于有符号溢出（UB），并非保证回绕 |
| `volatile` | C++ 类型限定符 | 阻止编译器在编译期折叠/消除对该变量的读写 | **本课仅用来防编译器优化掉故意制造的溢出/越界实验**；多线程同步请用 `std::atomic` |
| `__attribute__((noinline))` | GCC / Clang 扩展 | 禁止编译器内联该函数，让 Sanitizer 报错调用栈层次更清晰 | MSVC 等价写法为 `__declspec(noinline)` |
| `std::cout` | `<iostream>` (C++98+) | 标准输出流 | 验证正常执行路径与 UBSan 软/硬模式差异 |
| `std::vector<int>` / `.at()` / `.size()` / `[]` | `<vector>` (C++98+) | 动态数组；`.at(i)` 带边界检查（越界抛 `std::out_of_range`）；`[]` 无检查（越界即 UB） | 对空容器调用 `size() - 1` 会无符号下溢，访问前先判 `empty()` |
| `std::out_of_range` | `<stdexcept>` (C++98+) | 标准越界异常类型 | 配合 `try ... catch (const std::out_of_range&)` 演示受检访问 |
| `assert(...)` | `<cassert>` (C++98+) | 运行期调试断言 | 定义 `NDEBUG` 会失效 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

为了让你彻底看清每种错误对应的报告长相，我们把 UBSan、ASan 栈越界、ASan 释放后使用拆成 **3 个独立的 15 行小实验**，逐个编译、运行并逐行读懂报告。

**步骤 1：创建实验目录**

```bash
mkdir -p ~/cs-lab/eng05_lab && cd ~/cs-lab/eng05_lab
```

- **作用**：创建并进入干净的 Sanitizer 实验目录。

### 3.1 实验一：UBSan 秒抓有符号整数溢出（及熔断开关验证）

创建文件 **`exp1_ub.cpp`**（刻意触发 `INT_MAX + 1` 有符号溢出）：

```cpp
#include <climits>
#include <iostream>

int main() {
    volatile int x = INT_MAX; // volatile 防止编译器在编译期直接折叠常量
    int y = x + 1;            // 第 6 行：有符号整数溢出属于未定义行为 (UB)
    std::cout << "y = " << y << "\n";
    return 0;
}
```

**步骤 2：用 UBSan 严格熔断模式编译 `exp1_ub.cpp`**

```bash
g++ -g -O1 -fno-omit-frame-pointer -fsanitize=undefined -fno-sanitize-recover=all exp1_ub.cpp -o exp1_ub
```

- **作用**：开启未定义行为检测，并强制遇错立刻中止程序。
- **参数逐个解释**：
  - `-g -O1 -fno-omit-frame-pointer`：保留精准源码行号与快速栈回溯能力，同时保证较高运行性能。
  - `-fsanitize=undefined`：启用 UBSan 运行时插桩（注意：**编译期和链接期都必须传此参数**）。
  - `-fno-sanitize-recover=all`：**极其关键的 CI 门禁参数！** 默认情况下 UBSan 打印完错误后会继续往下跑并返回退出码 `0`；加上它，一旦发现任何 UB 立刻中止进程并返回非零退出码。

**步骤 3：运行 `./exp1_ub` 并检查退出码**

```bash
./exp1_ub ; echo "exit_code=$?"
```

- **预期输出与关键字段解读**：
```text
exp1_ub.cpp:6:15: runtime error: signed integer overflow: 2147483647 + 1 cannot be represented in type 'int'
exit_code=1
```
  - `exp1_ub.cpp:6:15`：直接精确到文件名、第 6 行、第 15 列。
  - `exit_code=1`：进程被熔断终止，没有继续打印出错误的负数 `y`。

**对照小验证（去掉 `-fno-sanitize-recover=all` 会发生什么？）**：

```bash
g++ -g -O1 -fsanitize=undefined exp1_ub.cpp -o exp1_ub_soft && ./exp1_ub_soft ; echo "exit_code=$?"
```

- **预期现象**：终端虽然打了一行 `runtime error`，但程序依然往下执行并输出 `y = -2147483648`，最后 **`exit_code=0`**！如果跑在自动化测试或 CI 流水线里，测试框架会认为“退出码为 0 = 全部通过”，静默放行严重隐患。

### 3.2 实验二：ASan 秒抓栈缓冲区越界（Stack-Buffer-Overflow）

创建文件 **`exp2_stack.cpp`**：

```cpp
__attribute__((noinline))
void write_oob() {
    int arr[4] = {10, 20, 30, 40}; // 合法范围下标 0..3（共 16 字节）
    volatile int idx = 4;          // volatile 防止编译器优化消除已知越界
    arr[idx] = 99;                 // 第 5 行：越界写入紧邻 arr 末尾的栈红区
}

int main() {
    write_oob();                   // 第 9 行
    return 0;
}
```

- **代码设计说明**：`__attribute__((noinline))` 告诉编译器不要把 `write_oob` 内联进 `main`，确保报错调用栈清晰分明。

**步骤 4：启用 ASan 编译 `exp2_stack.cpp`**

```bash
g++ -g -O1 -fno-omit-frame-pointer -fsanitize=address exp2_stack.cpp -o exp2_stack
```

- **参数解释**：`-fsanitize=address` 自动打开地址消毒器插桩并链接 `libasan` 运行时库（在 Linux 下它同时默认附带了内存泄漏检查器 LSan）。

**步骤 5：运行 `./exp2_stack` 并逐段解剖 ASan 报告**

```bash
./exp2_stack
```

- **预期输出**：
```text
=================================================================
==12345==ERROR: AddressSanitizer: stack-buffer-overflow on address 0x7ffd12345030 at pc ...
WRITE of size 4 at 0x7ffd12345030 thread T0
    #0 0x... in write_oob() exp2_stack.cpp:5
    #1 0x... in main exp2_stack.cpp:9
Address 0x7ffd12345030 is located in stack of thread T0 at offset 48 in frame
    #0 0x... in write_oob() exp2_stack.cpp:2
  This frame has 1 object(s):
    [32, 48) 'arr' (line 3) <== Memory access at offset 48 overflows this variable
```
- **如何看懂这份报告的 4 个黄金字段**：
  1. `stack-buffer-overflow`：定性错误类型——栈缓冲区溢出。
  2. `WRITE of size 4 ... thread T0`：主线程 `T0` 在案发地址试图写入 4 字节（恰好是一个 `int` 的大小）。
  3. `#0 ... exp2_stack.cpp:5`：精准给出越界发生的那一行代码及调用路径。
  4. `[32, 48) 'arr' (line 3) <== Memory access at offset 48 overflows this variable`：最神的地方！ASan 直接画出了栈帧布局：变量 `arr` 在本栈帧的字节偏移 `[32, 48)`（共 16 字节），而你的代码刚好访问了紧挨着它的偏移 `48`（红区）。

### 3.3 实验三：ASan 抓释放后使用（Heap-Use-After-Free 三段式报告）

创建文件 **`exp3_uaf.cpp`**：

```cpp
#include <iostream>

__attribute__((noinline))
void bad_uaf() {
    int* p = new int(42);            // 第 5 行：堆上分配 4 字节
    delete p;                        // 第 6 行：释放后被 ASan 涂成 0xFD 关进隔离区
    std::cout << *p << "\n";         // 第 7 行：悬空指针读取已释放内存
}

int main() {
    bad_uaf();                       // 第 11 行
    return 0;
}
```

**步骤 6：先用普通参数编译运行，感受 UAF 的可怕隐蔽性**

```bash
g++ -g -O0 exp3_uaf.cpp -o exp3_plain && ./exp3_plain
```

- **预期现象**：大概率既不崩溃也不报错，甚至还会正常打印出 `42` 或某个数字后退出 `0`！因为普通分配器 `delete` 后并未立刻把物理内存还给内核，这正是线上 UAF 极其致命的原因。

**步骤 7：改用 ASan 编译并运行，查看“案发 + 释放 + 分配”三段式铁证**

```bash
g++ -g -O1 -fno-omit-frame-pointer -fsanitize=address exp3_uaf.cpp -o exp3_uaf && ./exp3_uaf
```

- **预期输出与三段式解读**：
```text
=================================================================
==12346==ERROR: AddressSanitizer: heap-use-after-free on address 0x602000000010 at pc ...
READ of size 4 at 0x602000000010 thread T0
    #0 0x... in bad_uaf() exp3_uaf.cpp:7
    #1 0x... in main exp3_uaf.cpp:11
freed by thread T0 here:
    #0 0x... in operator delete(void*, unsigned long)
    #1 0x... in bad_uaf() exp3_uaf.cpp:6
previously allocated by thread T0 here:
    #0 0x... in operator new(unsigned long)
    #1 0x... in bad_uaf() exp3_uaf.cpp:5
```
  - **第一段（案发栈）**：`READ of size 4` 告诉你谁在第 7 行非法读取了悬空指针。
  - **第二段（释放栈 `freed by`）**：告诉你这块内存是谁在第 6 行 `delete` 掉的（多线程下哪怕是 B 线程偷偷 `delete` 了 A 线程的对象也能一眼揪出）。
  - **第三段（分配栈 `previously allocated by`）**：告诉你这个对象最初是在第 5 行 `new` 出来的。三栈合一，几乎不用再进 GDB 就能直接改代码。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：分步编译时只在 `.o` 编译期加 `-fsanitize`，链接期忘了加（或漏了 `-fno-sanitize-recover=all`）

```diff
- g++ -g -O1 -fsanitize=address -c main.cpp -o main.o
- g++ main.o -o app                                    # 链接期未传 -fsanitize
+ g++ -g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all -c main.cpp -o main.o
+ g++ -fsanitize=address,undefined main.o -o app       # 链接期必须同样传入 -fsanitize
```

- **错误原因**：① `-fsanitize=address` 在编译期负责插桩，在链接期负责把 `libasan` 运行时库链接进来；链接期漏传会瞬间报错 `undefined reference to '__asan_init'`。② 漏掉 `-fno-sanitize-recover=all` 会导致 UBSan 在 CI 中发现未定义行为后仍返回 `0`。
- **正确做法**：在 CMake 或 Makefile 中同时把 `-fsanitize=...` 加到编译选项和链接选项上，并默认搭配 `-fno-sanitize-recover=all`。

### 4.2 踩坑 2：同时开启冲突的 ASan 与 TSan，或在限制虚拟内存 `ulimit -v` 的容器里直接跑 ASan

```diff
- g++ -fsanitize=address,thread app.cpp -o app
+ # 1. ASan + UBSan 放一个构建目录；TSan 线程竞争必须单独建另一个构建目录
+ ulimit -v unlimited
+ g++ -g -O1 -fsanitize=address,undefined -fno-sanitize-recover=all app.cpp -o app
```

- **错误原因**：① ASan 与 TSan 都需要垄断映射虚拟地址空间中的影子内存区，两者绝对不可在同一二进制中共存；② ASan 启动时需要通过 `mmap` 保留约 16TB 的**未提交虚拟地址映射区**（仅占虚拟地址编号，不消耗真实物理内存 RAM），一旦容器设置了 `ulimit -v` 限制，ASan 启动瞬间就会报 `Shadow memory range interleaves with an existing memory mapping`。
- **正确做法**：分设 `build-asan` 和 `build-tsan` 两套构建配置；容器内运行 ASan 前先确认放开 `ulimit -v`。

---

## 五、自测与面试追问

**1. ASan 的底层原理是什么？为什么比 Valgrind 快 10 倍以上，且官方推荐 `-O1 -fno-omit-frame-pointer`？**
**2. ASan 能自动捕获内存泄漏吗？它在工程中还有哪些结构性盲区？**
**3. ASan 能不能直接全量上线到生产环境？工业界是怎么落地的？**
---

> [!tip]- 💡 点击查看解析
> 1. **底层原理对比**：Valgrind 是在软件虚拟机里动态二进制翻译每一条机器指令，拖慢 **15~30 倍**；ASan 采用**编译期静态插桩 + 1:8 影子内存 + 红区毒药 + 隔离队列**，每次访存前仅增加一次右移、一次查表和条件跳转，开销仅约 **2 倍**。
>    - **参数原因**：`-O1` 消除 `-O0` 下多余的栈变量读写指令（提速 2~3 倍），又不会像 `-O2` 那样把函数全部内联吞掉堆栈；`-fno-omit-frame-pointer` 保留 `RBP` 链表，保证每次 `new/delete` 都能以极低代价记录完整调用栈。
> 2. **内存泄漏检测**：Linux 平台下 `-fsanitize=address` 默认内置了 **LSan（LeakSanitizer）**，在程序正常退出时从全局/栈根指针做可达性扫描，直接报告未释放的堆块及分配堆栈（三方闭源库误报可通过 `LSAN_OPTIONS=suppressions=lsan.supp` 屏蔽）。
>    - **两大结构性盲区**：① 指针大步长越界直接跳过了红区、恰好踩进另一个合法对象内部；② 同一个 `struct` 内部相邻成员变量之间的越界（因 C ABI 禁止在成员间插红区，需配合 `-fsanitize=bounds` 捕获）。
> 3. **不建议全量上核心生产节点**：~2x CPU 耗时、~2~3x 物理内存占用（红区与隔离队列消耗）以及 16TB 虚拟地址预留，对高并发在线服务压力较大。
>    - **工业落地三道防线**：① 本地开发 Debug/Preset 默认开启 `ASan + UBSan`；② CI/PR 门禁测试全量跑通 `-fsanitize=address,undefined -fno-sanitize-recover=all`；③ 遇到线上偶发顽固内存问题时，拉起单台灰度节点或影子流量回放节点开启 ASan 定点抓捕。

---

## 六、本课通关打卡

- [ ] 我记住了日常排查黄金编译参数：`-g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all`。
- [ ] 我理解 ASan 的 1:8 影子内存、红区编码（`0x00` / `0x01~0x07` / `0xFA` / `0xF1,0xF3` / `0xFD`）与 Quarantine 隔离机制。
- [ ] 我已亲手跑通 3 个独立小实验，看懂了 UBSan 熔断以及 ASan“案发栈 / 释放栈 / 分配栈”三段式报告。


<!-- roadmap135:begin -->
## P052

[返回 CPP-11 · 地址还在，对象还在吗](<../../02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>)　与主线对照，完成实验后回原课继续。

### 访问冲突与边界检查 · Access Violations

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

访问失效地址可能崩溃，也可能没有即时症状。先保存故障栈、访问地址与读写方向，再回查对象最后一次释放或扩容。不要把 C++ catch 当作恢复机制。

虚拟内存按页保护，错误索引仍可能落在可访问页里。语言层越界已经失去定义。受检查接口在访问之前验证逻辑范围，能稳定复现失败。本例不触发真实非法读写。

#### 执行图解

```mermaid
flowchart LR
    N0["下标等于长度"]
    N0 --> N1["at先检查"]
    N1 --> N2["抛out_of_range"]
    N2 --> N3["原数据保留"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <stdexcept>
#include <vector>

int main() {
    // at 在下标越界时抛出异常，示例不执行未定义的下标访问。
    std::vector<int> v{7};
    bool blocked = false;

    try {
        (void)v.at(v.size());
    } catch (const std::out_of_range &) {
        blocked = true;
    }

    // 预期结果　捕获越界异常后原值仍为 7
    assert(blocked && v[0] == 7);
}
```

**预期结果**　捕获越界异常后原值仍为 7。

#### 面试自测

**越界访问一定产生操作系统异常吗？**

> [!answer]- 展开参考回答
> 虚拟内存按页保护，错误索引仍可能落在可访问页里。结合程序说明时，at 在下标越界时抛出异常，示例不执行未定义的下标访问。

#### 实战练习

测试空数组、最后一项和恰好越界，分别核对返回值与异常类型。

> [!tip]- 验收思路与错误定位
> 给空容器调用 at(0)，再给非空容器调用 at(size-1) 和 at(size)。先检查空容器，避免在空情况下构造 size-1 的无符号下溢值。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。

<!-- roadmap135:end -->

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-04_GDB调试器5分钟实战排错手册]]
- **下一课**：[[ENG-06_Modern_CMake核心Target与属性传播]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

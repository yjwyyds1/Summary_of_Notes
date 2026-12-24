---
id: ENG-04
title: GDB调试器5分钟实战排错手册
aliases:
  - ENG-04
  - GDB调试器实战
  - CoreDump排查
module: 01_Linux与工程工具链 / 02_编译链接与调试器
source_books:
  - "Beej's Quick Guide to GDB"
  - "MIT Missing Semester: Debugging and Profiling"
  - "GNU GDB Documentation"
prerequisites:
  - "[[ENG-01_编译链接四阶段与nm_objdump符号透视|ENG-01]]"
status: todo
estimated_minutes: 35
tags:
  - engineering
  - gdb
  - debugging
  - coredump
  - linux
---

# ENG-04：GDB调试器5分钟实战排错手册

> [!abstract] 🧭 本课定位
> 学完本课，你将能用 GDB 精准定位段错误（SIGSEGV）、用硬件观察点 `watch` 秒抓变量暗中篡改，并通过 Core Dump 与 `gdb -p` 排查线上崩溃与多线程死锁。
> - **前置依赖**：[[ENG-01_编译链接四阶段与nm_objdump符号透视|ENG-01 编译链接四阶段]]
> - **跨课联动**：[[CSAPP-04_函数调用栈帧ABI与缓冲区溢出|CS:APP 栈帧结构]] · [[CSAPP-08_异常控制流中断进程与Linux信号安全|OS 信号与 SIGSEGV]]
> - **上一课**：[[ENG-03_静态库与动态库制作及链接排错|ENG-03]] ｜ **下一课**：[[ENG-05_ASan与UBSan内存越界溢出秒抓实战|ENG-05 ASan 与 UBSan 内存越界溢出秒抓实战]]
> - **最低通关**：能用人工期望写最小失败用例，用 GDB 在关键函数停下来核对 `first`/`last`/`count` 和上层传参，并能区分“构建”与“运行 CTest”；ASan/UBSan 与复杂多线程脚本可按需再看。

---

## 一、为什么需要这个设计？（从痛点到直觉）

线上或测试环境一旦出现段错误（`Segmentation fault`）或进程卡死，靠传统的“加 `printf` 重新编译”往往会陷入三个死胡同：

- **日志缓冲假象**：`std::cout` 或 `printf` 默认带用户态缓冲区，还没来得及刷盘进程就崩溃了，最后打印出来的那行日志其实是“几百行之前的旧现场”，直接把你误导到错误方向。
- **海森堡效应（Heisenbug）**：往代码里插几行打印，改变了栈帧大小与多线程调度时序，原本必现的野指针踩内存 Bug 反而“神奇消失”了。
- **循环与并发黑洞**：十万次循环里第 89,412 次有个指针悄悄踩坏了局部变量，或者两个线程互相持锁卡死在底层函数里，人工加日志和单步根本无从下手。

**GDB（GNU Debugger）就像给程序装上“时间暂停器 + 内存法医显微镜”**：它借助内核 `ptrace` 系统调用随时冻结目标进程，直接对照源码查看任意时刻的寄存器、内存和完整调用栈，还能把线上崩溃瞬间的内存快照（Core Dump）拉回本地离线复盘。

> [!summary] ⚡ 核心结论
> 1. **调试编译黄金搭档 `-g -O0`**：`-g` 写入 DWARF 源码行号与变量类型，`-O0` 关闭编译器优化，防止单步时行号乱跳和变量变成 `<optimized out>`。
> 2. **高频 8 剑客**：`b`（设断点）、`r`（运行）、`n`（步过不进函数）、`s`（步入函数）、`c`（继续运行）、`p`（打印变量）、`bt`（看调用栈）、`f N`（切栈帧）。
> 3. **三大排错杀手锏**：`watch var` 硬件抓篡改、`gdb ./app core` 离线尸检、`gdb -p PID` 配 `thread apply all bt` 一眼抓死锁。

---

## 二、核心原理分步讲透

### 2.1 不同异常场景的 GDB 排错决策流

遇到不同故障时，切忌盲目单步，应该按“**崩溃 / 篡改 / 死锁**”三条路径直击要害：

```mermaid
flowchart TD
    BUG["程序异常: 崩溃 / 数据暗改 / 死锁"] --> TYPE{"当前故障现象?"}
    TYPE -->|"段错误 / 异常退出"| CORE["开启 Core Dump 或在 GDB 内直接 run"]
    CORE --> BT["崩溃瞬间看 bt full → 切 frame 查传参"]
    TYPE -->|"变量值莫名被修改"| WATCH["先 b 到变量初始化后 → 下 watch var"]
    WATCH --> HIT["CPU 拦截写入瞬间 → 定格凶手行"]
    TYPE -->|"进程卡死 CPU 0%"| ATTACH["用 gdb -p PID 挂载运行中进程"]
    ATTACH --> THR["thread apply all bt 打印全线程调用栈"]
```

### 2.2 断点（`break`）与调用栈回溯（`bt`）是如何工作的？

```mermaid
flowchart TD
    subgraph BP["1. 软件断点原理 (b 17)"]
        RAW["原指令 0x401150: 48 89 e5"] -->|"ptrace 备份 0x48 并改写"| INT3["改为 CC 89 e5 (int 3 指令)"]
        INT3 -->|"CPU 执行踩中触发 SIGTRAP"| RESTORE["GDB 暂停进程并还原 0x48 回退 RIP"]
    end

    subgraph STACK["2. bt 沿栈帧向上回溯"]
        F0["#0 crash_fn (p=0x0) at crash.cpp:10"] --> F1["#1 main () at crash.cpp:16"]
    end
```

1. **为什么编译必须加 `-g -O0`？**
   - 机器码里本来没有“变量名”和“第几行”，只有内存地址。`-g` 会把源码文件路径、行号映射表、结构体成员偏移等 **DWARF 调试信息**塞进 ELF 文件，供 GDB 翻译。
   - 开启 `-O2` 优化后，编译器会把变量直接放进寄存器甚至优化删掉、把小函数内联进调用者，导致 GDB 打印变量时频繁显示 `<optimized out>`（已被优化掉）。
2. **软件断点（`b`）为何几乎没有数量限制？**
   - 你敲下 `b main.cpp:17` 时，GDB 通过 `ptrace` 把第 17 行对应机器指令的第一个字节临时改成 **`0xCC`**（x86 `int 3` 软中断指令）。CPU 执行到这一字节立刻触发 `SIGTRAP` 信号交由 GDB 接管，恢复原字节并等待你的指令。
3. **调用栈回溯（`bt`）与切换栈帧（`f N`）怎么看？**
   - `#0` 永远是最内层正在出错的函数，`#1` 是调用它的上一层函数，依此类推。
   - 很多时候 `#0` 只是“受害现场”（比如直接解引用了传入的空指针），真凶是 `#1` 或 `#2` 传错了参数，此时必须敲 `f 1`（`frame 1`）切回上一层栈帧才能打印调用者的局部变量。

### 2.3 GDB 核心命令分类速查表

| 分类 | 核心命令 | 实战作用与说明 |
| :--- | :--- | :--- |
| **启动与挂载** | `gdb --args ./app a b` / `gdb -p <PID>` | 带命令行参数启动 / 挂载正在运行或卡死的进程 |
| **断点与条件** | `b file.cpp:42` / `b loop if i==999` | 行号断点 / **条件断点**（跳过前 999 次无用循环） |
| **执行控制** | `r` / `n` / `s` / `finish` / `c` | 运行 / 步过（`next`） / 步入（`step`） / 跳出当前函数 / 继续（`continue`） |
| **数据透视** | `p var` / `p *arr@10` / `x/16xb ptr` | 打印表达式 / 打印动态数组前 10 个元素 / 十六进制查看原始字节 |
| **调用栈与线程** | `bt` / `bt full` / `f 1` / `thread apply all bt` | 打印调用栈 / 附带各层局部变量 / 切到 1 号帧 / 打印所有线程栈 |
| **高级抓凶** | `watch var` / `catch throw` | 变量被改写时立刻暂停 / 在 C++ 抛出异常瞬间拦截 |
| **源码分屏** | `layout src` / `Ctrl+X A` | 开启或关闭终端内的 TUI 源码分屏视图 |

> [!note]- 🔎 进阶拓展：DR0~DR3 硬件观察点、死锁查锁主与 `.gdbinit`
> - **为什么 `watch` 最多设 4 个，而 `b` 可以设几百个？**
>   - `watch` 是**硬件观察点**：GDB 把要监控的变量内存地址写入 x86 CPU 专用的 4 个调试寄存器 **`DR0`~`DR3`**，由 CPU 访存硬件零开销实时监控写入操作；如果强行超过 4 个，GDB 会退化为每条指令都单步检查，速度暴跌上万倍。
> - **多线程死锁如何精准揪出“持锁线程”？**
>   - 先用 `thread apply all bt` 找到卡在 `std::mutex::lock` / `__lll_lock_wait` 的线程，用 `thread <编号>` 切进去后 `f <帧号>` 进入业务代码，执行 `p mtx._M_mutex.__data.__owner` 即可直接看到当前霸占这把锁的内核线程 LWP ID，再对照 `info threads` 就能画出完整死锁环。
> - **一劳永逸的 `~/.gdbinit` 配置文件**：
>   - 在用户主目录新建 `~/.gdbinit` 并写入：`set print pretty on`（结构体自动缩进）、`set pagination off`（关闭长输出分页按回车提示）、`set history save on`（保存历史调试命令）、`skip -gfi /usr/include/c++/*`（按 `s` 单步时自动跳过标准库源码不迷路）。
> - **排错五步法（崩溃点 ≠ Bug 点）**：① 用 `-O0 -g`（需要调试宏时用 `-g3`）编译；② 复现停在崩溃行或条件断点（如 `break processData if idx >= 10`）；③ 现场取证（`bt`、`info args`、`info locals`、`p *arr@N` 或 `x/16xw`）；④ `frame N` 向上追溯错误参数源头，必要时用 `watch` 盯住被改写的内存；⑤ 修复后用自动化测试锁死回归。
> - **Linux core dump 概要**：`ulimit -c unlimited` 开启转储 → `cat /proc/sys/kernel/core_pattern` 确认路径 → `gdb ./app /tmp/core.<pid>` 后执行 `bt` 直接看崩溃栈；线上无调试器时靠带上下文的结构化日志定位。

---

## 本章用到的命令参数与接口速查

### 1. 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` | `coreutils` / Bash | 建实验目录并切入 | Windows MinGW 源码路径含中文时可能找不到源码行，宜放纯英文目录 |
| `g++ -g -O0` / `-g3` / `-g0` | GCC C++ 驱动 | `-g` 写入 DWARF 调试信息（`-g3` 含宏定义、`-g0` 无调试信息）；`-O0` 禁用优化防行号乱跳和 `<optimized out>` | 发布版可 `-O2 -g` 后分离 `.debug` 文件，别直接 `-O2 -s` 抹光符号 |
| `gdb -q ./app` / `gdb --args ./app a b` | GNU Debugger | `-q` 屏蔽版权启动横幅；`--args` 把后续参数原样传给被调试程序 | 交互常用：`b` 断点、`r` 运行、`n` 步过、`s` 步入、`finish` 跳出、`c` 继续、`p *arr@10` 打印数组、`x/16xb` 查字节、`bt full` 调用栈与局部变量、`f N` 切帧、`q` 退出 |
| `gdb -q -batch -ex "cmd1" -ex "cmd2" -p <PID>` | GNU Debugger | `-batch` 非交互批处理模式（跑完即退）；`-ex` 自动执行指定调试命令；`-p <PID>` 挂载运行中/卡死进程 | 查死锁神器：`sudo gdb -q -batch -ex "thread apply all bt" -p <PID>` |
| `gdb -q ./crash core -ex "bt full" -ex "quit"` | GNU Debugger | 同时加载可执行文件与 Core Dump 镜像离线复盘崩溃栈 | 也可在条件断点中写 `break net if amount==30` 跳过无关循环 |
| `watch secret` | GDB 硬件观察点 | 写入 CPU 调试寄存器 `DR0`~`DR3`，实时拦截变量内存被改写瞬间 | **须先 `n` 跨过局部变量初始化再设 `watch`**；x86 最多 4 个硬件观察点 |
| `ulimit -c unlimited` | Bash 内置命令 | 解除当前终端 Core Dump 文件大小上限（默认常为 `0` 禁止转储） | 仅对当前会话及其启动的子进程生效 |
| `cat /proc/sys/kernel/core_pattern` | Linux `procfs` | 查看 Core Dump 生成文件名模板或托管程序（如 `systemd-coredump`） | 若以 `\|` 开头表示交给管道处理器，可用 `coredumpctl gdb` 打开 |
| `objcopy --only-keep-debug` / `--add-gnu-debuglink` / `strip --strip-debug` | GNU Binutils | 生产分离调试符号（Split Debuginfo）：抽离 `.debug` 单独留档、给主程序瘦身并建立关联索引 | 既缩减发布体积，又保留崩溃后还原源码行号的能力 |
| `cmake --build build` / `ctest --test-dir build --output-on-failure` | CMake / CTest | 先重新编译改动源码，再运行回归测试并在失败时打印输出 | **只跑 `ctest` 不会自动重编源码**，必须先 `cmake --build` |
| `objdump -h with.o` | GNU Binutils `objdump` | 查看目标文件节头表（用于对比 `-g` 多出的 `.debug_info`/`.debug_line` 节） | 与 `nm -C` 配合可区分“链接符号”与“源码调试符号” |
| `cl /EHsc /Od /Zi /Fe: /link /DEBUG` | Windows MSVC | `/Od` 禁用优化（等价 `-O0`）；`/Zi` + `/DEBUG` 生成匹配 PDB | WinDbg 命令：`.sympath+ .`、`.reload /f`、`bu tax!calc`、`g`、`k`、`dv` |

### 2. 头文件与 C++ 接口速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::cout` / `std::cerr` / `std::cin` | `<iostream>` (C++98+) | 输出正常结果 / 失败诊断信息 / 从标准输入按目标类型提取数据 | 调试崩溃时 `cout` 有缓冲易误导现场，崩溃定位应看 `bt`；**注意 `std::cin >> ch`（`ch` 为 `char`）读取数字 `'1'` 得到的是 ASCII 码 `49` 而非整数 `1`** |
| `std::lower_bound` / `std::upper_bound` | `<algorithm>` (C++98+) | 在**已排序**半开区间 `[begin, end)` 上二分查找首个 `>= key` / `> key` 的迭代器 | 元素计数为 **`last - first`**，切勿误加 `1` |
| `std::size_t` | `<cstddef>` (C++98+) | 无符号大小与下标类型 | 与有符号整数混用或空容器 `size() - 1` 谨防下溢 |
| `std::string` | `<string>` (C++98+) | 解析命令行参数 `argv[1]`（如 `--buggy`） | 比较前先判 `argc > 1` 防越界 |
| `std::vector<int>` | `<vector>` (C++98+) | 动态连续数组，存测试输入用例集合 | 范围遍历用 `const Case&` 避免拷贝 |
| `std::initializer_list` | `<initializer_list>` (C++11+) | 支持 `for (int n : {10, 20, 30})` 花括号列表遍历 | 内部仅存只读引用，切勿返回局部列表 |
| `assert(...)` | `<cassert>` (C++98+) | 运行期调试断言 | 若定义 `NDEBUG` 会失效，回归门禁请用 CTest / GoogleTest |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

我们把最常用的场景拆成 **3 个独立小实验**，每个实验代码不超过 20 行，步步拆解命令与输出，建议亲手在终端交互运行。

**步骤 1：建立工作目录**

```bash
mkdir -p ~/cs-lab/eng04_lab && cd ~/cs-lab/eng04_lab
```

- **作用**：创建并进入本课实验目录 `~/cs-lab/eng04_lab`。

### 3.1 实验一：空指针段错误定位（`bt full` + `frame` 切帧）

创建第一个极简文件 **`crash.cpp`**（模拟外层构造了含空指针的结构体，内层函数解引用时崩溃）：

```cpp
#include <iostream>

struct Node {
    int id;
    int* payload;
};

void print_payload(Node* n) {
    std::cout << *n->payload << "\n"; // 第 9 行：解引用 nullptr 触发 SIGSEGV
}

int main() {
    Node node{42, nullptr};           // 第 13 行：凶手在这里传入了 nullptr
    print_payload(&node);             // 第 14 行
    return 0;
}
```

**步骤 2：以调试模式编译 `crash.cpp`**

```bash
g++ -g -O0 crash.cpp -o crash
```

- **作用**：生成包含完整 DWARF 调试信息的可执行文件 `crash`。
- **参数解释**：
  - `-g`：生成源码行号、变量名与结构体布局调试符号。
  - `-O0`：显式关闭编译器优化，保证每行源码和指令严格一一对应，变量不被优化消除。

**步骤 3：启动 GDB 并直接运行抓获崩溃现场**

```bash
gdb -q ./crash
```

- **作用**：加载 `crash` 进入交互式 GDB 命令行。
- **参数解释**：`-q`（quiet）屏蔽开头的长篇版权声明，让界面更清爽。

进入 `(gdb)` 提示符后，依次执行以下 4 条调试命令（每次一条，观察反馈）：

1. 输入 `r`（`run` 的缩写）启动程序，它会瞬间停在崩溃现场：
```text
Program received signal SIGSEGV, Segmentation fault.
0x000055555555518a in print_payload (n=0x7fffffffe3c0) at crash.cpp:9
9           std::cout << *n->payload << "\n";
```
   - **输出怎么看**：`SIGSEGV` 表示非法内存访问；GDB 直接告诉你是 `crash.cpp` 第 9 行出事。

2. 输入 `bt full` 查看完整调用栈以及每一层的局部变量：
```text
#0  0x000055555555518a in print_payload (n=0x7fffffffe3c0) at crash.cpp:9
No locals.
#1  0x00005555555551d4 in main () at crash.cpp:14
        node = {id = 42, payload = 0x0}
```
   - **输出怎么看**：`#0` 是崩溃点 `print_payload`，`#1` 是调用者 `main`，`bt full` 直接打出了 `#1` 里的 `node.payload = 0x0`。

3. 输入 `p *n` 验证当前帧参数指针指向的内容：
```text
$1 = {id = 42, payload = 0x0}
```
   - **输出怎么看**：`$1` 是 GDB 自动生成的历史结果编号，清晰确认 `payload` 为空指针 `0x0`。

4. 输入 `f 1`（`frame 1`）切回 `main` 栈帧检查上层现场，然后输入 `q` 退出 GDB：
```text
#1  0x00005555555551d4 in main () at crash.cpp:14
14          print_payload(&node);
```

### 3.2 实验二：用 `watch` 硬件观察点秒抓“变量暗中篡改”

很多 Bug 不会立刻崩溃，而是变量在不知不觉中被别的指针改坏。创建第二个极简文件 **`tamper.cpp`**：

```cpp
#include <iostream>

void sneaky_write(int* target) {
    *target = -9999;                  // 第 4 行：远端函数通过指针改写了栈变量
}

int main() {
    int secret = 100;                 // 第 8 行：先初始化局部变量
    for (int i = 0; i < 3; ++i) {
        if (i == 2) sneaky_write(&secret);
    }
    std::cout << "secret=" << secret << "\n";
    return 0;
}
```

**步骤 4：编译并用 `watch` 捕获改写瞬间**

```bash
g++ -g -O0 tamper.cpp -o tamper
```

进入 `gdb -q ./tamper` 后，按顺序敲入以下 5 个动作：

1. `b 8`：在 `int secret = 100;` 所在第 8 行下断点（因为**局部变量在进入作用域前栈地址还没稳定赋值**，必须停在它初始化附近）。
2. `r`：运行并在第 8 行停住。
3. `n`（`next`）：单步跨过第 8 行，让 `secret` 正式完成 `= 100` 的初始化。
4. `watch secret`：告诉 CPU 硬件调试寄存器盯紧 `secret` 的内存地址，只要有任何代码往这个地址写数据就立刻报警。
   - **预期输出**：`Hardware watchpoint 2: secret`
5. `c`（`continue`）：全速继续运行，无需人工单步循环，直到篡改发生！
   - **预期输出**：
```text
Hardware watchpoint 2: secret

Old value = 100
New value = -9999
sneaky_write (target=0x7fffffffe394) at tamper.cpp:5
5       }
```
   - **输出怎么看**：GDB 直接把你定格在刚执行完 `*target = -9999` 的瞬间，并贴心对比出修改前（`100`）与修改后（`-9999`）的值，凶手 `sneaky_write` 当场落网。输入 `q` 退出。

### 3.3 实验三：Core Dump 离线尸检（线上崩溃标准工作流）

线上服务崩溃时不可能让你守在旁边交互跑 GDB，标准做法是让内核转储一份 **Core Dump 内存镜像**，拉回本地分析。

**步骤 5：解除当前终端的 Core 文件大小限制并确认路径**

```bash
ulimit -c unlimited
```

- **作用**：允许进程崩溃时生成不限大小的 Core Dump 文件（Linux 默认软限制常为 `0`，即禁止生成）。

顺便检查系统把 Core 文件存到哪里：

```bash
cat /proc/sys/kernel/core_pattern
```

- **输出解读**：如果输出是 `core` 或 `/tmp/core.%p`，说明运行崩溃程序后当前目录或 `/tmp` 会直接出现 `core` 文件；如果输出以 `|/usr/lib/systemd/systemd-coredump` 开头（Ubuntu/Fedora 常见），后续则用 `coredumpctl gdb` 一键打开。

**步骤 6：运行实验一的 `./crash` 生成 Core 文件并离线加载分析**

```bash
./crash
```

- **预期输出**：`Segmentation fault (core dumped)`（看到括号里的 `core dumped` 说明转储成功）。

接着用 GDB 同时加载**原可执行文件**和 **Core 镜像**（假设生成在当前目录的 `core`）：

```bash
gdb -q ./crash core -ex "bt full" -ex "quit"
```

- **参数解释**：
  - `./crash core`：必须同时传程序和 Core 文件，前者提供符号表与代码，后者提供崩溃瞬间的内存与寄存器快照。
  - `-ex "bt full"`：免交互自动执行一条 GDB 命令并打印结果（批处理取证极好用）。
  - `-ex "quit"`：打印完自动退出 GDB。
- **补充（线上死锁排查命令模板）**：如果遇到线上进程 CPU 0% 卡死，只需用 `pgrep my_server` 拿到 PID，执行一条只读挂载命令即可瞬间拿到全线程栈并自动脱离：

```bash
sudo gdb -q -batch -ex "thread apply all bt" -p <PID>
```

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：线上发布直接 `-O2 -s` 剥离全部符号，崩溃后只剩十六进制地址

```diff
- g++ -O2 -s crash.cpp -o server_release
+ # 1. 编译时仍保留 -O2 性能并生成 -g 调试信息
+ g++ -O2 -g crash.cpp -o server_release
+ # 2. 把调试段单独抽离存成 .debug 文件（留档在符号服务器/发布包外）
+ objcopy --only-keep-debug server_release server_release.debug
+ # 3. 剥离主程序调试段实现瘦身，同时写入 debuglink 关联索引
+ strip --strip-debug server_release
+ objcopy --add-gnu-debuglink=server_release.debug server_release
```

- **错误原因**：`-s` 会在链接期直接丢光所有符号信息，既省不了多少磁盘，又导致一旦发生线上 Core Dump，`bt` 全部输出 `?? ()`，彻底丧失排查能力。
- **正确做法**：采用**分离调试符号（Split Debuginfo）**方案，生产跑瘦身后的 `server_release`，发生故障把 Core 拉回测试机，GDB 会自动读取关联的 `.debug` 文件还原行号和变量名。

### 4.2 踩坑 2：忘记在初始化后下 `watch`，或在动态数组指针上直接 `p arr`

```diff
- (gdb) watch secret          # 在函数刚入口处下 watch，且未初始化
- (gdb) p arr                 # arr 是 int* 指针，只打出 0x55555556aeb0
+ (gdb) n                     # 先单步跨过初始化语句 int secret = 100;
+ (gdb) watch secret          # 此时地址与初值均已就绪
+ (gdb) p *arr@10             # 明确告诉 GDB 按 int 步长打印前 10 个元素
```

- **错误原因**：① 局部变量未执行初始化前，甚至连栈帧还没建立好，`watch` 要么报错找不到符号，要么把初始化本身也算作一次篡改；② C/C++ 裸指针 `int*` 本身不携带数组长度元数据，GDB 无法猜你想看几个元素。
- **正确做法**：先 `n` 过初始化再 `watch`；查看动态数组用 `p *arr@N`（或内存十六进制查看 `x/10dw arr`）。

### 4.3 排错闭环补遗：中文路径与测试分工

- **Windows MinGW 中文路径提示**：若源文件绝对路径含中文，GDB 有时能读变量但提示找不到源码；把源码复制到纯英文临时目录再 `-g -O0` 编译调试即可恢复源码单步。
- **调试器 vs 测试 vs 净化器**：GDB 负责“单次观察状态”，自动化测试/CTest 负责“用人工期望锁定逻辑回归”（改完源码需先 `cmake --build` 再 `ctest`），ASan/UBSan（Linux GCC/Clang 下 `-fsanitize=address,undefined`）负责抓选定内存/UB 错误，**净化器安静不代表业务逻辑正确**。

### 4.4 新手高频 4 类静默/崩溃排错速查

除空指针解引用与逻辑越界外，初学阶段最常遇到的 4 个“看似诡异”的 Bug 可以用下表直接对号入座：

| 现象 / 异常信号 | 常见根因（典型错误写法） | GDB 第一时间排查动作 | 修复要点 |
| :--- | :--- | :--- | :--- |
| `SIGFPE`（Windows 退出码 `0xC0000094`） | 虽叫“浮点异常信号”，实战中**绝大多数是整数除以零**（如写 `x = readNumber(); x = readNumber();` 漏给 `y` 赋值，导致 `x / y` 除零） | 崩在 `x / y` 行时执行 `p x`、`p y` 核对除数是否为 `0` | 写对接收变量，除法前显式校验除数非零 |
| `SIGSEGV`（但无明显空指针解引用） | **无限递归导致栈溢出**（如 `a() → b() → c() → a()` 缺少终止条件，耗尽线程栈空间） | 执行 `bt` 会看到同一组函数名成百上千次循环重复（可用 `bt 10` 只看栈顶 10 帧） | 为递归补充明确退出条件，或改为迭代 |
| 结果突然大了 90 多（无报错） | **`char` 读入数字变 ASCII 码**：`char x{}; std::cin >> x; return x;`（函数返回 `int`）时，输入 `'1'`、`'2'` 实际相加 `49 + 50 = 99` | 在 `return x;` 处 `p x`（GDB 会同时显示字符与编码，如 `49 '1'`） | 需要数值时变量类型改成 `int`，或明确做 `x - '0'` 转换 |
| 第一次输入像被“吞掉”（无报错） | **按值传参且漏接返回值**：`readNumber(x);` 只改了形参副本，`main` 里的 `x` 仍是 `0`；随后 `x = x + readNumber(x);` 只保留第二次输入 | `b` 在两次调用之间，`p x` 即可发现第一次调用后 `x` 未变化 | 接收返回值 `x = readNumber();`，或按引用传参 `int& x` |

---

## 五、自测与面试追问

**1. 线上 C++ 服务突然死锁卡死（CPU 0%），怎么用 GDB 在 1 分钟内定位死锁代码？**
**2. GDB 的软件断点（`break`）和硬件观察点（`watch`）底层实现有何不同？**
**3. 为什么调试版本推荐用 `-g -O0`，而不推荐直接调试 `-O2` 编译出的程序？**
---

> [!tip]- 💡 点击查看解析
> 1. **一键全线程取证**：用 `pgrep` 找到进程 PID，执行 `sudo gdb -q -batch -ex "thread apply all bt" -p <PID>`，1 秒打印全部线程调用栈并自动脱离，不长时间阻塞业务。
>    - **锁定持锁链**：重点排查卡在 `std::mutex::lock` / `__lll_lock_wait` 的线程，切入对应线程栈帧打印互斥锁内部 `__owner` 字段（内核 LWP ID），对照 `info threads` 即可画出互相等待的死锁环。
> 2. **软件断点 `break`**：通过 `ptrace(PTRACE_POKETEXT)` 将目标机器指令的首字节临时替换为 **`0xCC`**（x86 `int 3` 软中断），执行踩中后触发 `SIGTRAP` 暂停并还原原字节，几乎无数量上限。
>    - **硬件观察点 `watch`**：把监控变量的数据地址写入 CPU 硬件调试寄存器 **`DR0`~`DR3`**，由硬件访存单元零开销实时监控写操作，但 x86-64 最多同时激活 4 个（超出退化为极慢的软件单步比对）。
> 3. `-g` 负责写入 DWARF 调试元数据（行号、局部变量偏移与类型），不加 `-g` 则只能看到汇编和地址。
>    - `-O2` 会触发大量激进优化：内联短函数、消除死代码、把局部变量放进寄存器或复用栈槽，导致 GDB 单步时行号来回乱跳，且大量核心变量显示为 `<optimized out>` 无法查看。

---

## 六、本课通关打卡

- [ ] 我已熟练掌握 GDB 高频命令（`b` / `r` / `n` / `s` / `c` / `p` / `bt full` / `f` / `watch`）。
- [ ] 我已亲手运行实验一与实验二，体验了 `bt full` + `f 1` 查空指针与 `watch` 秒抓内存篡改。
- [ ] 我掌握了 `ulimit -c unlimited` 离线分析 Core Dump、`thread apply all bt` 查死锁及生产分离 `.debug` 符号的方法。

---

## 巩固自测与动手改写

> [!note] 本节说明
> 以下 6 道检查题与 1 道调试/回归练习来自半开区间计数闭环（C++17 教学示例，故意用确定性逻辑错误 `--buggy` 演示排错流程，不触发未定义行为）。Linux ASan/UBSan 需在 Linux/WSL 环境另行验证，Windows MinGW 不得伪造运行结果。打分口径：`0`＝不会，`1`＝需答案，`2`＝主结论正确但漏边界，`3`＝能解释并完成变式。

### 动手前的单步预测

在下方 `count_equal` 的 `--buggy` 模式下，对 `{1, 4, 4, 7}` 查 `4`，已知 `first` 在下标 `1`，请手算 `last` 和错误返回值；再对 `{1, 2}` 查 `3`、对 `{4}` 查 `4` 写出两界与正确答案。**预测**：`--buggy` 模式能直接观察到后续用例吗？

> [!question]- 核对结果
> `{1, 4, 4, 7}` 查 `4` 时 `last` 在下标 `3`，错误返回 `(3 - 1) + 1 = 3`；`{1, 2}` 查 `3` 两界都在 `2`，正确答案 `0`；`{4}` 查 `4` 两界是 `0` 和 `1`，正确答案 `1`。`--buggy` 模式在第 0 组空输入就失败退出，后续用例要用正常模式观察。

### Q01 · 新学

> [!question] 检查 1/6
> 本课 `--buggy` 为何能稳定演示错误而不执行 UB？

> [!tip]- 回答后核对
> 它只把合法迭代器差值多加 `1`，没有越界读取或空迭代器解引用。小数据不会计数溢出，结果定义良好但违反计数合同，因此应由预期值测试判断。

- [ ] 能独立回答，并说明适用边界。

### Q02 · 巩固

> [!question] 检查 2/6
> 空输入 `lower_bound` 与 `upper_bound` 相同，正确计数为什么是 `0`？

> [!tip]- 回答后核对
> 半开范围 `[first, last)` 长度就是位置差，相同位置表示没有元素。加 `1` 是误用闭区间直觉，空输入恰能最小化暴露该错误。

- [ ] 能独立回答，并说明适用边界。

### Q03 · 新学

> [!question] 检查 3/6
> GDB 的 `next`、`step`、`bt` 各用于什么？

> [!tip]- 回答后核对
> `next` 执行到下一源码位置并通常跨过调用，`step` 可进入带调试信息的调用，`bt` 显示当前调用栈。它们观察当前执行，不是证明所有路径正确；优化和调试信息会影响展示。

- [ ] 能独立回答，并说明适用边界。

### Q04 · 新学

> [!question] 检查 4/6
> 只运行 `ctest` 能确保刚改的源码已经编译吗？

> [!tip]- 回答后核对
> 普通 CTest 流程不能如此假定。应先 `cmake --build`，再 `ctest --test-dir build --output-on-failure`，避免对旧二进制得出结论；进程非零退出表示失败。

- [ ] 能独立回答，并说明适用边界。

### Q05 · 复习

> [!question] 检查 5/6
> 为什么不能把测试期望也写成 `upper - lower + 1`？

> [!tip]- 回答后核对
> 那会复制实现错误，无法独立核对合同。应直接根据具体输入人工数出 `0`、`2`、`3`、`0`，测试目标是可观察行为而不是重写同一表达式。

- [ ] 能独立回答，并说明适用边界。

### Q06 · 新学

> [!question] 检查 6/6
> ASan、UBSan 没有报告，能说明计数逻辑正确吗？

> [!tip]- 回答后核对
> 不能。净化器检查选定运行时错误，并不知道业务期望数量。此类错误是定义良好的逻辑失配，必须由测试发现；正常测试通过也只覆盖实际执行输入。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手改写练习

> [!question] 改写任务
> 将下方程序与 `CMakeLists.txt` 保存到英文临时目录，扩展用例覆盖：**目标小于全部元素、目标大于全部元素、仅一个匹配、仅一个不匹配**。默认模式应输出 `PASS 8/8`（退出 `0`）；`--buggy` 仍应非零退出。并用 GDB 在 `count_equal` 停下，解释新增任一用例的两个边界（先 `next` 跨过初始化再 `print`）。

```cpp
// count_test.cpp (C++17 教学示例)
#include <algorithm>
#include <cstddef>
#include <iostream>
#include <string>
#include <vector>

std::size_t count_equal(const std::vector<int>& values, int key, bool buggy) {
    const auto first = std::lower_bound(values.begin(), values.end(), key);
    const auto last = std::upper_bound(values.begin(), values.end(), key);
    const auto count = static_cast<std::size_t>(last - first);
    return buggy ? count + 1 : count;  // 教学逻辑错误：不应加 1
}

struct Case {
    std::vector<int> values;
    int key;
    std::size_t expected;  // 从题意人工给出，不复制待测实现
};

int main(int argc, char* argv[]) {
    const bool buggy = argc > 1 && std::string(argv[1]) == "--buggy";
    const std::vector<Case> cases{
        {{}, 4, 0}, {{1, 4, 4, 7}, 4, 2},
        {{4, 4, 4}, 4, 3}, {{1, 3, 7}, 4, 0}
    };
    std::size_t passed = 0;
    for (const Case& test : cases) {
        const auto actual = count_equal(test.values, test.key, buggy);
        if (actual != test.expected) {
            std::cerr << "FAIL case=" << passed
                      << " expected=" << test.expected << " actual=" << actual << '\n';
            return 1;
        }
        ++passed;
    }
    std::cout << "PASS " << passed << '/' << cases.size() << '\n';
    return 0;
}
```

```cmake
# CMakeLists.txt
cmake_minimum_required(VERSION 3.16)
project(count_debug_lab LANGUAGES CXX)
add_executable(count_test count_test.cpp)
target_compile_features(count_test PRIVATE cxx_std_17)
enable_testing()
add_test(NAME equal_count COMMAND count_test)
```

> [!hint]- 卡住时先看提示
> 思路：给每个新用例先写明“预期返回几次匹配”，再跑默认模式与 `--buggy`。用 GDB 在 `count_equal` 下断点（第 5 次进入即新增的首个用例），分别在执行完 `lower_bound` 和 `upper_bound` 后看边界与 `count`。

> [!tip]- 参考方法与验收
> 追加 `{{1, 2}, 0, 0}`、`{{1, 2}, 3, 0}`、`{{4}, 4, 1}`、`{{3}, 4, 0}`。保持人工期望；默认输出 `PASS 8/8` 且退出 `0`，`--buggy` 模式首例仍退出 `1`。重新 `cmake --build` 后运行 `ctest --test-dir build --output-on-failure`，记录实际 GDB 观察，不伪造未运行的净化器验证。

### 轻量自测打分表

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| Q01 |  |  |  |
| Q02 |  |  |  |
| Q03 |  |  |  |
| Q04 |  |  |  |
| Q05 |  |  |  |
| Q06 |  |  |  |
| EX |  |  |  |

<!-- roadmap135:begin -->
## P093

[返回 CPP-06 · 把解析、校验与更新拆成函数](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-06_函数传参值与引用及悬空引用灾难.md>)　与主线对照，完成实验后回原课继续。

### 断点与调用栈 · Debuggers

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

用带符号的低优化构建复现，先设置断点再缩小首次错误范围。记录输入和线程，避免只凭最后崩溃行推断根因。

源行与机器指令并非一一映射，空行、声明、内联与优化可能让行号没有可停指令。确认加载的二进制和源文件一致后，在函数入口断下并单步观察。

#### 执行图解

```mermaid
flowchart LR
    N0["读取金额"]
    N0 --> N1["折扣函数"]
    N1 --> N2["保存局部结果"]
    N2 --> N3["主调方核验"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <initializer_list>

// 源行与机器指令并非一一映射，空行、声明、内联与优化可能让行号没有可停指令。
int net(int amount) {
    int discount = amount / 10;
    return amount - discount;
}

int main() {
    // 循环按三个固定金额调用，折扣后的金额依次是 9、18 和 27。
    int total = 0;

    for (int n : {10, 20, 30})
        total += net(n);

    // 预期结果　三个净额合计 54
    assert(total == 54);
}
```

**预期结果**　三个净额合计 54。

#### 配套操作

```text
g++ -g -O0 demo.cpp -o app
gdb -q -batch -ex "break net if amount==30" -ex run -ex "info args" -ex bt ./app
```

#### 面试自测

**断点为什么没停在指定行？**

> [!answer]- 展开参考回答
> 源行与机器指令并非一一映射，空行、声明、内联与优化可能让行号没有可停指令。结合程序说明时，循环按三个固定金额调用，折扣后的金额依次是 9、18 和 27。

#### 实战练习

对 net 设置条件 amount==30，循环调用三次，只在第三次停住。

> [!tip]- 验收思路与错误定位
> 断点在函数第一条语句前停下，此时 discount 可能还未初始化。先读 amount，再 next 越过初始化，预期读到 3，finish 应返回 27。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P094

[返回 CPP-11 · 地址还在，对象还在吗](<../../02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>)　与主线对照，完成实验后回原课继续。

### Windows转储分析 · WinDBg

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

WinDbg 打开 Windows 转储后用 .sympath 检查路径，.reload 加载符号，.ecxr 切换异常上下文，k 看栈。若只有模块加偏移，先核对 PDB 与构建匹配。

转储可能缺少内存页或对应模块的私有符号。调试器通过模块标识寻找匹配的 PDB，加载后才有机会解析内部函数和局部变量。小转储也不保证包含所有对象。

#### 执行图解

```mermaid
flowchart LR
    N0["加载匹配PDB"]
    N0 --> N1["定位函数"]
    N1 --> N2["查看局部变量"]
    N2 --> N3["返回调用者"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <iostream>

// 转储可能缺少内存页或对应模块的私有符号。
int calc(int price) {
    int tax = price / 5;
    return price + tax;
}

int main() {
    // 参数 25 与局部税额 5 可以在同一帧观察，返回值应为 30。
    int value = calc(25);

    std::cout << value << '\n';
    // 预期结果　税后总价 30
    assert(value == 30);
}
```

**预期结果**　税后总价 30。

#### 配套操作

```text
cl /EHsc /Od /Zi demo.cpp /Fe:tax.exe /link /DEBUG
# 在 WinDbg 打开 tax.exe，停在初始断点后执行以下调试器命令
.sympath+ .
.reload /f
bu tax!calc
g
k
dv
```

#### 面试自测

**为什么 Windows 转储只显示地址？**

> [!answer]- 展开参考回答
> 转储可能缺少内存页或对应模块的私有符号。结合程序说明时，参数 25 与局部税额 5 可以在同一帧观察，返回值应为 30。

#### 实战练习

用 WinDbg 在 calc 入口停住，执行 k 与 dv；比较移走本地 PDB 并禁用缓存后的结果。

> [!tip]- 验收思路与错误定位
> 如果符号加载正确却仍无法看到参数，检查是否启用优化以及当前栈帧是否属于 calc。不要对不匹配的符号强制套用结构偏移来解释现场变量。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P095

[返回 CPP-06 · 把解析、校验与更新拆成函数](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-06_函数传参值与引用及悬空引用灾难.md>)　与主线对照，完成实验后回原课继续。

### GDB条件断点 · GDB

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

用 gdb ./app，break main 后 run，next 越过调用，step 进入调用。异常终止后 bt 找调用链，frame 选择业务帧，info locals 检查局部状态。

源码单步结合行号表和调用栈决定下一停点。step 可以进入被调函数，next 尝试越过它；函数被内联后可观察的栈帧会变。

#### 执行图解

```mermaid
flowchart TD
    N0["break square"]
    N0 --> N1["run"]
    N1 --> N2["print n"]
    N2 --> N3["finish"]
    N3 --> N4["检查返回49"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 源码单步结合行号表和调用栈决定下一停点。
int square(int n) {
    return n * n;
}

int main() {
    // 固定参数 7，方便在调用前、函数内和函数返回后分别检查。
    int r = square(7);

    // 预期结果　函数返回 49
    assert(r == 49);
}
```

**预期结果**　函数返回 49。

#### 配套操作

```text
g++ -g -O0 demo.cpp -o app
gdb -q -batch -ex "break square" -ex run -ex "print n" -ex finish ./app
```

#### 面试自测

**step 与 next 为什么停在不同位置？**

> [!answer]- 展开参考回答
> 源码单步结合行号表和调用栈决定下一停点。结合程序说明时，固定参数 7，方便在调用前、函数内和函数返回后分别检查。

#### 实战练习

在 GDB 中给 square 设置 n==7 条件，执行 bt、info args 与 finish，记录返回值。

> [!tip]- 验收思路与错误定位
> 如果在 main 内使用 next 越过调用，通常只能看到返回后的结果。要观察 n 在被调函数中的值，应在入口下断点或使用 step。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P096

[返回 CPP-11 · 地址还在，对象还在吗](<../../02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>)　与主线对照，完成实验后回原课继续。

### 调试符号与源码行 · Debugging Symbols

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

符号把地址映射回函数、文件与行。GCC 用 -g 生成调试信息，MSVC 常用 /Zi 配合链接 /DEBUG。保留原始产物，重编得到的符号可能不匹配旧转储。

链接需要的符号能标识外部实体，源码级调试还依赖文件位置、类型、作用域和变量位置。去掉调试信息仍可能保留部分函数名。

#### 执行图解

```mermaid
flowchart LR
    N0["源码行"]
    N0 --> N1["调试信息"]
    N1 --> N2["机器地址"]
    N2 --> N3["还原调用位置"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 链接需要的符号能标识外部实体，源码级调试还依赖文件位置、类型、作用域和变量位置。
int adjust(int x) {
    int offset = 3;
    return x + offset;
}

int main() {
    // 把偏移量单独命名，便于对比有符号和无调试信息的目标文件。
    int n = adjust(8);

    // 预期结果　加偏移后为 11
    assert(n == 11);
}
```

**预期结果**　加偏移后为 11。

#### 配套操作

```sh
g++ -g -c demo.cpp -o with.o
g++ -g0 -c demo.cpp -o without.o
objdump -h with.o
objdump -h without.o
```

#### 面试自测

**符号表与行号信息等价吗？**

> [!answer]- 展开参考回答
> 链接需要的符号能标识外部实体，源码级调试还依赖文件位置、类型、作用域和变量位置。结合程序说明时，把偏移量单独命名，便于对比有符号和无调试信息的目标文件。

#### 实战练习

对比 -g 与 -g0 两个对象的 nm -C 及 objdump -h，找出调试节的差异。

> [!tip]- 验收思路与错误定位
> 比较两个目标文件的 .debug_info 与 .debug_line 等节，并核对 nm 输出。调试节缺失时链接仍可能成功，说明源码行映射与链接符号承担不同职责。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-03_静态库与动态库制作及链接排错]]
- **下一课**：[[ENG-05_ASan与UBSan内存越界溢出秒抓实战]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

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

# ENG-04：GDB 调试器实战排错手册

> [!abstract] 本课定位
> - **核心目标**：掌握 GDB 调试高频流程：用 `bt full` + `frame` 精准定位段错误、用条件断点与硬件观察点 `watch` 秒抓循环异常与变量暗改、用 Core Dump 离线复盘线上崩溃，以及用 `gdb -p` + `thread apply all bt` 一眼抓多线程死锁。
> - **先修**：[[ENG-01_编译链接四阶段与nm_objdump符号透视]]
> - **延伸阅读**：内存越界与 UB 秒抓见 [[ENG-05_ASan与UBSan内存越界溢出秒抓实战]]；栈帧结构见 [[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]]；更多命令见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。
> - **上一课**：[[ENG-03_静态库与动态库制作及链接排错]] ｜ **下一课**：[[ENG-05_ASan与UBSan内存越界溢出秒抓实战]]

---

## 一、为什么光靠 `printf` 查不出致命 Bug？

程序崩溃或卡死时，靠加 `printf` 重编往往掉进三个坑：

- **缓冲假象**：`std::cout` 与 `printf` 默认带用户态缓冲区，崩溃前没来得及刷盘，最后打印的那行其实远在“几百行之前”。
- **海森堡效应**：插日志改变栈帧与多线程调度时序，原本必现的野指针踩内存 Bug 反而临时消失。
- **循环与并发黑洞**：十万次循环里第 89,412 次指针悄悄改坏了变量，或两个线程互持锁死锁，人工打日志无从下手。

**GDB（GNU Debugger）**借助内核 `ptrace` 系统调用随时冻结进程，直接对照源码查看寄存器、内存和完整调用栈，还能把线上崩溃瞬间的 Core Dump 拉回本地离线分析。

---

## 二、异常排错决策流与核心底层原理

```mermaid
flowchart TD
    BUG["程序异常"] --> TYPE{"故障现象"}
    TYPE -->|"段错误 / 异常退出"| CORE["开启 Core Dump 或在 GDB 内 run"]
    CORE --> BT["bt full 看崩溃栈 -> f N 切回调用者帧查传参"]
    TYPE -->|"变量值莫名被篡改"| WATCH["先 b 到初始化后并 next 跨过 -> watch var"]
    WATCH --> HIT["CPU 硬件拦截写入瞬间定格凶手"]
    TYPE -->|"进程卡死 CPU 0%"| ATTACH["gdb -p PID 挂载运行中进程"]
    ATTACH --> THR["thread apply all bt 打印全线程调用栈"]
```

### P096

**1. 调试符号与链接符号不是一回事（`-g` + `-O0`）**

- 机器码里没有变量名和源码行号。`-g`（或含宏信息的 `-g3`）向 ELF 写入 `.debug_info` `.debug_line` 等 **DWARF 调试节**，供 GDB 把机器地址映射回源码。
- 去掉调试节（`-g0` 或 `strip --strip-debug`）后程序依然能正常链接和运行，但 GDB 只剩冷冰冰的十六进制地址。
- **为何调试必加 `-O0`**：开启 `-O2` 后编译器会内联短函数、把变量放进寄存器或优化掉，单步时行号来回乱跳，变量打印显示 **`<optimized out>`**。

**2. 软件断点 `break` vs 硬件观察点 `watch`（高频面试题）**

- **软件断点 `break`**：GDB 通过 `ptrace` 把目标指令首字节临时改成 **`0xCC`**（x86 `int 3` 软中断）。执行踩中后触发 `SIGTRAP`，GDB 暂停进程、还原原字节并回退 `RIP`。**几乎无数量限制**。
- **硬件观察点 `watch`**：把监控变量的地址写入 x86 CPU 专用的 4 个调试寄存器 **`DR0`~`DR3`**，由硬件访存单元零开销监控写入。**最多同时激活 4 个**，超出后会退化为极慢的软件单步比对。

**3. 生产环境分离调试符号（既瘦身又保命）**

不要用 `-O2 -s` 把线上二进制的符号全丢光。标准做法是**编译保留 `-O2 -g` → 抽离独立 `.debug` 文件存档 → 剥离主程序调试段并挂载索引**：

```bash
g++ -O2 -g main.cpp -o server_release
objcopy --only-keep-debug server_release server_release.debug
strip --strip-debug server_release
objcopy --add-gnu-debuglink=server_release.debug server_release
```

---

## 三、高频 10 个核心命令与经典场景

### P095

**单步与条件断点**（`next` vs `step` vs `finish`）：

```bash
g++ -std=c++20 -g -O0 demo.cpp -o app   # 编译保留完整调试信息且关闭优化
gdb -q ./app                            # -q 屏蔽长版权头（带参数用 gdb --args ./app a b）
```

进入 `(gdb)` 后最常用的控制与检查命令：

- **`b net if amount==30`**：条件断点。只在 `amount==30` 那一次停下，跳过前面无用循环；已建断点可用 `condition 1 expr` 追加条件。
- **`r` / `c`**：`run` 启动程序；`continue` 全速运行到下一个断点或崩溃。
- **`n`（`next`）**：单步步过（Step Over），**跨过函数调用不钻进去**。
- **`s`（`step`）**：单步步入（Step Into），钻进带调试信息的函数内部。
- **`finish`**：跑完当前函数并停在调用者下一行，同时打印返回值（误钻进 `std::string` 构造函数时立刻脱身）。
- **`p var` / `p *arr@10` / `x/16xb ptr`**：打印变量值；把裸指针 `arr` 当作 10 元素数组打印；以十六进制查看 `ptr` 起始 16 字节。
- **`bt` / `bt full` / `f 1` / `info locals`**：`bt` 看调用链；`bt full` 额外打印各层局部变量；`f 1` 切到 1 号调用者栈帧（**`#0` 常在 `libc` 里，真正案发点往往是 `#1` `#2`**）。
- **`layout src` / `Ctrl+X A`**：开启或退出终端 TUI 源码分屏视图。

### P093

**调用栈与批处理取证（无需交互界面）**：

```bash
# 免交互一次性执行条件断点、打印参数与调用栈（适合快速核验与自动化取证）
gdb -q -batch -ex "break net if amount==30" -ex run -ex "info args" -ex bt ./app
```

- **常见现象提示**：如果断点没停在指定行，先核对① 该行是否为空行、声明或已被内联优化掉；② 启动的二进制路径是不是旧版本。
- **推荐 `~/.gdbinit`**：`set print pretty on`（结构体缩进）、`set pagination off`（长输出不暂停按回车）、`skip -gfi /usr/include/c++/*`（按 `s` 自动跳过标准库源码）。

---

## 四、三大实战排障剧本（直接套用）

### 剧本 1：空指针与段错误（`SIGSEGV`）

1. 在 GDB 里 `r` 停在崩溃行，执行 **`bt full`**。
2. 跳过 `#0` 的 `libc` 内部帧（如 `strlen` `memcpy`），找到第一个属于自己代码的帧 `f N`。
3. 执行 `info args` `info locals` `p *ptr`，核对谁传了 `0x0` 或越界下标。

### 剧本 2：变量莫名被篡改（`watch` 硬件观察点）

1. 先 `b` 在变量初始化行并 `r` 停住。
2. **先敲 `n` 跨过初始化语句**（否则栈帧未就绪或把初始化误报为篡改）。
3. 下 **`watch secret`** 后敲 `c` 全速运行。一旦任何指针改写该地址，CPU 立刻定格凶手行并对比 `Old value` 与 `New value`。

### 剧本 3：线上 Core Dump 离线尸检与死锁抓锁主

- **开启并读取 Core Dump**：
```bash
ulimit -c unlimited                           # 解除当前 Shell 的 core 文件大小限制（默认常为 0）
cat /proc/sys/kernel/core_pattern             # 确认保存路径（若为 systemd-coredump 则用 coredumpctl debug）
gdb -q ./app core -ex "bt full" -ex "quit"    # 必须同时传入可执行文件与匹配的 core
```
- **线上死锁 CPU 0% 一键抓栈**：
```bash
gdb -q -batch -ex "thread apply all bt" -p <PID>   # 只读挂载打印所有线程调用栈并自动脱离
```
  - 重点查找卡在 `std::mutex::lock` `__lll_lock_wait` 的线程。切入该线程帧后打印 `p mtx._M_mutex.__data.__owner` 可直接看到霸占该锁的内核 LWP ID，对照 `info threads` 即可画出死锁环。

### P097

**读懂第一条调试诊断与倒查真正肇事帧**

调试器靠**三类独立映射**还原现场：指令地址 → 文件行号；栈展开信息 → 调用栈帧（`bt`）；位置表 → 变量落在寄存器还是栈槽。**能看到函数名不代表能看到行号，能看到行号也不代表能恢复每个变量。**

| 调试器提示 | 真实含义 | 下一步动作 |
| :--- | :--- | :--- |
| `No debugging symbols` | 二进制未带调试信息 | 加 `-g` 重编（发布版保留独立符号文件） |
| `No symbol ... in current context` | 当前选中栈帧不对（如函数已返回销毁） | 用 `bt` 与 `frame N` 切回变量所在帧 |
| `optimized out` | `-O2` 常量折叠 内联或复用寄存器导致无独立存储 | 用 `-O0 -g` 复现，或 `objdump -d -C` 看反汇编 |
| `Cannot access memory at address` | 指针为空 悬空或越界 | 沿调用链追查对象的分配 移动 释放点 |
| `pending` 断点 | 目标动态库尚未加载 | 确认模块加载时机与符号路径 |

- **查看优化后反汇编**：`objdump -d -C app_opt`（`-d` 反汇编代码段，`-C` 还原 C++ 修饰符号名）。`-O2` 下常量折叠可能直接消灭中间变量，看到 `optimized out` 并不代表代码未执行或变量未初始化。
- **错对同框（倒查肇事帧）**：
  - **错**：崩溃停在 `std::vector::at` 或 `memcpy` 栈顶帧里，就怀疑标准库有 Bug。
  - **对**：先敲 `bt` 看完整调用链，切到**最靠近故障的业务帧**（`frame <编号>`），再查 `info args` 与 `info locals`。真正的肇事者通常是传坏索引的上层循环，或提前释放了内存的所有者。
- **“加一行日志崩溃消失”的信号**：日志会改变代码布局、寄存器分配、优化决策甚至锁时序。`-O0` 或加日志后不复现只说明条件变了，**不代表 Bug 已修复**，往往是 UB 或数据竞争的典型特征，应配合 ASan UBSan TSan 排查。

### P094

> [!note]- 可选补充：Windows WinDbg 转储分析（了解即可）
> MSVC 编译需加 `/Od /Zi` 与链接选项 `/DEBUG` 生成 PDB 符号。用 WinDbg 打开 dump 后依次执行 `.sympath+ .`（指定符号路径）、`.reload /f`（强制重载）、`.ecxr`（切异常上下文）、`k`（看调用栈）、`dv`（看局部变量）。若只显示模块加偏移，多半是 PDB 与该二进制不匹配。

---

## 五、高频踩坑与静默 Bug 速查（错对同框）

```text
# 错 1：在函数刚入口（变量尚未初始化）时就下 watch secret
# 对：先 n 单步跨过 int secret = 100; 再执行 watch secret

# 错 2：对动态数组指针 int* arr 直接敲 p arr（只打印首地址 0x5555...）
# 对：敲 p *arr@10 明确按 int 步长打印前 10 个元素
```

| 现象 信号 | 常见隐藏根因 | GDB 第一时间动作 |
| :--- | :--- | :--- |
| `SIGFPE`（名叫浮点异常） | 实战绝大多数是**整数除以零** | 崩溃行 `p` 核对除数是否为 `0` |
| `SIGSEGV` 但无空指针 | **无限递归导致栈溢出** | `bt 10` 看同一组函数是否成百次重复 |
| 结果突然多了 90 多 | `char` 读入 `'1'` `'2'` 按 ASCII 相加 | `return x;` 处 `p x`（显示 `49 '1'`） |
| 第一次输入像被吞掉 | 按值传参 `read(x)` 漏接返回值 | 在两次调用之间 `p x` 核对是否仍为 `0` |

**重要分工**：GDB 负责**单次观察状态**；ASan/UBSan 负责**抓内存越界与 UB**；CTest 负责**用人工期望锁死业务逻辑回归**（改源码后必须先 `cmake --build` 再 `ctest`）。净化器安静不代表业务逻辑正确，更不要把测试期望抄成被测实现表达式。

---

## 六、记忆锚点速记卡

- **编译黄金搭档**：`-g -O0`（生产分离符号用 `-O2 -g` + `objcopy --only-keep-debug`）。
- **核心动作**：崩了看 `bt full` + `f N`；改坏用 `n` 过初始化再 `watch`；死锁用 `gdb -p PID` + `thread apply all bt`；循环跳着用 `b 行号 if 条件`。
- **底层对比**：`break` 改 `0xCC`（无限个）；`watch` 占 `DR0`~`DR3`（最多 4 个）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 调试版本为什么推荐 `-g -O0` 而不是直接调试 `-O2`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `-g` 写入 DWARF 源码行号、变量名与类型映射；`-O0` 关闭编译器优化，防止函数内联、代码重排和变量放入寄存器导致单步乱跳以及打印显示 `<optimized out>`。

### 2. [机制追问] 软件断点（`break`）和硬件观察点（`watch`）底层实现有什么不同？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `break` 通过 `ptrace` 把目标指令首字节改成 `0xCC`（x86 `int 3` 软中断），触发 `SIGTRAP` 后还原并暂停，几乎无数量上限；`watch` 将监控地址写入 CPU 调试寄存器 `DR0`~`DR3`，由硬件实时拦截写入，x86-64 最多同时激活 4 个（超出退化为极慢的软件单步）。

### 3. [基础必答] Linux 下怎么开启并分析段错误产生的 Core Dump？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 编译保留 `-g`；运行前 `ulimit -c unlimited` 解除大小上限并确认 `/proc/sys/kernel/core_pattern`（若由 `systemd-coredump` 接管则用 `coredumpctl debug`）；崩溃后执行 `gdb ./app core`，用 `bt full` 与 `f N` 定位业务调用帧和现场变量。

### 4. [工作高频] 线上 C++ 服务 CPU 0% 死锁卡死，怎么用 GDB 快速定位？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 用 `gdb -q -batch -ex "thread apply all bt" -p <PID>` 一次性打印全线程栈并自动脱离。找卡在 `std::mutex::lock` `__lll_lock_wait` 的线程，进入业务帧打印锁内部 `__owner`（LWP ID），对照 `info threads` 画出死锁环。

### 5. [易混辨析] GDB 的 `next` `step` `finish` 以及 `bt` `bt full` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `next` 步过函数调用，`step` 步入函数内部，`finish` 跑完当前函数并打印返回值。`bt` 只显示栈帧调用链和参数；`bt full` 额外打印各层栈帧内所有局部变量当前值。

### 6. [基础必答] 调试大循环里的偶发 Bug 怎么高效断下？为什么 `p` 裸指针只显示地址？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 使用条件断点 `b 文件:行号 if 条件`（如 `i == 999 || ptr == nullptr`），避免反复手动 `c`。裸指针 `int*` 不携带长度元数据，须用 `p *arr@N` 指定按元素类型打印前 N 项。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-03_静态库与动态库制作及链接排错]]
- **下一课**：[[ENG-05_ASan与UBSan内存越界溢出秒抓实战]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

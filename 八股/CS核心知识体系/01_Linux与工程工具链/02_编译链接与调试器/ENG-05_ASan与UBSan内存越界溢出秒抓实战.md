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

# ENG-05：ASan 与 UBSan 内存越界溢出秒抓实战

> [!abstract] 本课定位
> - **核心目标**：一次讲透 ASan 的 1:8 影子内存、红区毒药、隔离队列机制，掌握读懂“案发 释放 分配”三段式堆栈报告与 UBSan 熔断开关，区分 ASan UBSan TSan 的适用场景与共存禁区。
> - **说明**：ASan 与 TSan 主要在 Linux GCC Clang 环境下原生支持；Windows MinGW 不支持完整 ASan。
> - **先修**：[[ENG-04_GDB调试器5分钟实战排错手册]]
> - **延伸阅读**：智能指针与内存安全见 [[CPP-15_RAII资源获取即初始化与异常栈展开]]；接入自动化回归门禁见 [[ENG-08_GoogleTest单元测试与CTest回归锁死]]。
> - **上一课**：[[ENG-04_GDB调试器5分钟实战排错手册]] ｜ **下一课**：[[ENG-06_Modern_CMake核心Target与属性传播]]

---

## 一、为什么“跑着没崩”反而最危险？

C/C++ 为了零额外开销，默认不检查下标越界，也不拦截释放后读写，造成两类最难查的灾难：

- **延迟爆炸**：越界写坏 1 字节或 `delete` 后继续读（Use-After-Free），当时不崩溃，两小时后才在毫不相干的模块里随机段错误。
- **UB 被优化器删代码**：有符号整数溢出（`INT_MAX + 1`）、除零、空指针解引用属于未定义行为（UB）。`-O2` 下编译器有权假设 UB 绝不发生，甚至直接删掉你的 `if (x + 1 < x)` 防溢出检查！

`Valgrind` 靠虚拟机逐条翻译指令，拖慢 15~30 倍；**ASan + UBSan** 直接在编译期插桩，仅带来约 **2 倍开销**，越界或溢出的第一微秒就当场熔断并打印铁证堆栈。

### P052

**访问越界为什么不一定立刻触发段错误？** 虚拟内存按页保护，越界索引可能仍落在已映射的可访问页里。**不要把 C++ `try/catch` 当作恢复机制**，而应使用受检接口（如 `vector::at()`）提前验证逻辑范围，再配合 ASan 扫荡漏网越界：

```cpp
#include <cassert>   // assert
#include <stdexcept> // std::out_of_range
#include <vector>    // std::vector

int main() {
    std::vector<int> values{7}; // 有效下标只有 0
    bool blocked = false;
    try {
        // 先检查是否为空，避免对空容器计算 values.size() - 1 造成无符号下溢！
        (void)values.at(values.size()); // at() 越界会抛异常；operator[] 则直接触发 UB
    } catch (const std::out_of_range&) {
        blocked = true;
    }
    assert(blocked && values[0] == 7); // 抛异常后原数据完好无损
    return 0;
}
```

---

## 二、日常排查黄金编译参数（必须编译链接同时传）

```bash
# 黄金组合：ASan（含 Linux 默认 LSan 泄漏检测）+ UBSan 严格熔断
g++ -g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all app.cpp -o app
```

逐项记住为什么这样配：

- **`-O1`（而非 `-O0`）**：`-O0` 会生成大量多余栈变量读写，每次都触发影子查表拖慢 2~3 倍；`-O1` 消除了冗余读写，又不会像 `-O2` 那样把函数全部内联吞掉堆栈。
- **`-fno-omit-frame-pointer`**：保留 `RBP` 栈帧指针链表，让每次 `new` `delete` 都能以极低代价记录完整调用栈。
- **`-g` + `ASAN_OPTIONS=symbolize=1`**：默认开启符号化（依赖 `llvm-symbolizer`），把十六进制地址还原成可读函数名、文件名与行号。
- **`-fno-sanitize-recover=all`（CI 门禁关键）**：UBSan 默认打印 `runtime error` 后**继续往下跑并返回退出码 `0`**，CI 会误判测试全绿。加上它才会遇错立即非零中止！
- **编译与链接都必传**：编译期插桩，链接期负责链入 `libasan` 运行时库；链接期漏传会报 `undefined reference to '__asan_init'`。

---

## 三、ASan 底层原理：1:8 影子内存 + 红区 + 隔离队列

```mermaid
flowchart TD
    CODE["业务代码: *ptr = 42"] -->|"编译期自动插桩"| INST["shadow = (ptr >> 3) + Offset"]
    INST --> CHK{"读取 *shadow == 0 ?"}
    CHK -->|"是 (8 字节全合法)"| OK["正常写入 *ptr = 42"]
    CHK -->|"否 (踩中红区或释放毒药)"| TRAP["调用 __asan_report_store4()"]
    TRAP --> REPORT["打印三段式堆栈并立即终止进程"]
```

1. **红区（Redzone）**：在堆对象和栈数组两侧悄悄垫一圈禁止访问的保护区，抓**越界读写**。
2. **1:8 影子内存（Shadow Memory）**：每 8 字节正常应用内存对应 1 字节影子状态。右移 3 位（`ptr >> 3`）加固定偏移即可一条指令查账。
3. **Quarantine 隔离队列**：`free` `delete` 后不立即归还地址复用，而是涂成 `0xFD` 毒药并扣留在约 256MB 的 FIFO 队列里（同时记下释放栈），专抓 **Use-After-Free 与 Double-Free**。

### 读懂影子字节编码

| 影子字节 | 对应 8 字节内存含义 | 常见触发场景 |
| :---: | :--- | :--- |
| `0x00` | 8 字节全合法 | 正常分配对象内部 |
| `0x01`~`0x07` | 仅前 `k` 字节合法，末尾有毒 | `new char[5]` 对应 `0x05`，写 `buf[5]` 立刻报警 |
| `0xFA` | 堆红区毒药 | `new` `malloc` 动态数组越界 |
| `0xF1` `0xF3` | 栈左 右红区毒药 | 局部数组 `int arr[4]` 访问 `arr[4]` |
| `0xFD` | 已释放（隔离区） | Use-After-Free 或 Double-Free |

### 看懂 ASan“三段式铁证报告”

以 `heap-use-after-free` 为例，ASan 一口气给出三个调用栈，几乎不用进 GDB 就能改代码：

- **第一段（案发栈）**：`READ/WRITE of size 4 ...` 谁非法碰了悬空地址。
- **第二段（释放栈 `freed by`）**：是谁在哪一行把这块内存 `delete` `free` 掉的。
- **第三段（分配栈 `previously allocated by`）**：这块内存最初在哪一行 `new` `malloc` 出来的。

栈越界报告则会直接标出变量在栈帧内的字节区间，例如：`[32, 48) 'arr' (line 3) <== Memory access at offset 48 overflows this variable`。

### 读懂第一条诊断：定位真正源头而非案发末梢

- **先盯第一条报错，别被连锁反应带偏**：一次越界写或释放后写常常破坏邻近对象，后续报错多为受害者症状。拿到日志先看**第一条诊断**与它的三段堆栈，定位最早的非法访存。
- **结合 `at()` 与条件断点抓“首次违约处”**：调试逻辑越界时，可临时用受检接口 `v.at(i)` 在首次越界瞬间抛出 `std::out_of_range`，并在 GDB 中下条件断点（如 `break read_value if i == 2`），直接查看调用方为何传出坏索引。

```text
# 错：异常或崩溃停在 std::vector::at 或 memcpy 栈顶，就盯着库函数查原因
# 对：在 GDB 执行 bt -> frame N 切回最靠近故障的业务帧，查 info args 与 info locals
#     常见源头是循环边界 Off-by-One（i <= v.size() 而非 i < v.size()）或提前释放所有者
```

- **警惕“加日志就不崩”或“换 `-O0` 就不复现”**：日志会改变指令布局、寄存器分配乃至锁时序；`-O0` 下变量可见、`-O2` 下显示 `<optimized out>` 只是优化改变了存储映射。**症状消失绝不等于 Bug 已修复**，反而是 UB 或数据竞争的强烈信号，必须以 Sanitizer 零报错为准。

---

## 四、Sanitizer 家族分工与共存禁区

| 工具 | 参数 | 专抓哪类 Bug | 开销 | 共存规则 |
| :--- | :--- | :--- | :---: | :--- |
| **ASan** | `-fsanitize=address` | 堆 栈 全局越界 UAF Double-Free 泄漏（Linux 含 LSan） | ~2x | 可与 UBSan 同开 |
| **UBSan** | `-fsanitize=undefined` | 有符号溢出 除零 空解引用 移位超界 类型未对齐 | ~1.2x | 可与 ASan 或 TSan 同开 |
| **TSan** | `-fsanitize=thread` | 多线程数据竞争（Data Race） | ~5~15x | **严禁与 ASan 同开** |
| **MSan** | `-fsanitize=memory`（Clang） | 读取未初始化内存 | ~3x | **严禁与 ASan 同开** |

> [!note]- 可选补充：ASan 的两大结构性盲区与生产落地方式
> - **盲区 1（大步长跨红区）**：指针一次偏移几百字节直接跨过红区踩进另一个合法对象（影子字节为 `0x00`），ASan 不会报警。
> - **盲区 2（结构体相邻成员越界）**：`struct S { int a[4]; int b; };` 按 ABI 规定成员紧邻排布，不能插红区；写 `s.a[4]` 踩到 `s.b` 需加 `-fsanitize=bounds` 捕获。
> - **工业落地**：开发 Debug 与 CI 门禁全量开启 `ASan + UBSan`；TSan 单独建 `build-tsan` 目录；核心生产节点不建议全量开 ASan（~2x 耗时、~2~3x 内存、预留约 16TB 虚拟地址空间），遇疑难线上故障时用单台灰度节点或流量回放定点抓捕。

---

## 五、高频踩坑（错对同框）

```bash
# 错 1：只给编译期加 -fsanitize，链接期忘加（报 undefined reference to '__asan_init'）
g++ -g -O1 -fsanitize=address -c main.cpp -o main.o
g++ main.o -o app

# 对：编译与链接阶段都传 -fsanitize，并补上 -fno-sanitize-recover=all
g++ -g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all -c main.cpp -o main.o
g++ -fsanitize=address,undefined main.o -o app

# 错 2：把互斥的 ASan 和 TSan 写在同一条命令里，或在 ulimit -v 受限容器里强跑 ASan
g++ -fsanitize=address,thread app.cpp -o app

# 对：分建 build-asan 与 build-tsan；容器跑 ASan 前放开虚拟内存上限 ulimit -v unlimited
```

- **常见误区提醒**：
  - `volatile` **不解决**多线程数据竞争（只防编译器优化掉读写，同步必须用 `std::atomic` 或 `std::mutex`）。
  - 第三方闭源库偶发泄漏误报，可用 `LSAN_OPTIONS=suppressions=lsan.supp ./app` 精准屏蔽已核实条目。
  - **ASan 没报错不代表代码全对**：它只检查本次运行实际执行到的代码路径，且不懂业务期望值。

---

## 六、记忆锚点速记卡

- **一句话记黄金参数**：`-g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all`。
- **一句话记 ASan 原理**：1:8 影子内存 + 红区毒药（`0xFA` `0xF1` `0xF3`）+ 隔离队列（`0xFD`）。
- **一句话记互斥**：ASan 可配 UBSan；ASan TSan MSan **互不共存**。

更多编译与调试参数见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] ASan UBSan TSan 各自专门抓哪类 Bug？哪些不能同时开启？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> ASan 抓内存安全错误（堆 栈 全局越界 UAF Double-Free 以及 Linux 默认含 LSan 泄漏检测）；UBSan 抓未定义行为（有符号溢出 除零 移位超界 空解引用）；TSan 抓多线程数据竞争。ASan 与 UBSan 可同开，TSan 与 ASan（以及 Clang MSan）因争夺影子内存布局**严禁同时开启**。

### 2. [机制追问] ASan 的“红区（Redzone）”和“隔离队列（Quarantine）”分别抓什么问题？为何比 Valgrind 快很多？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 红区在合法对象两侧垫不可访问毒药字节，抓越界读写；隔离队列把刚释放内存涂毒（`0xFD`）延后复用，抓 UAF 和 Double-Free。Valgrind 在虚拟机里逐条翻译指令拖慢 15~30 倍；ASan 编译期静态插桩配合 1:8 影子内存（`ptr >> 3`），仅多几条指令，开销约 2 倍。

### 3. [基础必答] 为什么开启 ASan 推荐 `-O1 -fno-omit-frame-pointer`？UBSan 为什么必配 `-fno-sanitize-recover=all`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `-O1` 消除 `-O0` 的多余栈变量读写（提速 2~3 倍），又不像 `-O2` 那样大面积内联吞掉堆栈；`-fno-omit-frame-pointer` 保留栈帧指针供快速回溯。UBSan 默认打印错误后继续运行且返回退出码 `0`，加 `-fno-sanitize-recover=all` 才会立即非零中止，让 CI 门禁真正拦住 Bug。

### 4. [易混辨析] 数据竞争（Data Race）和竞态条件（Race Condition）有什么区别？`volatile` 能防数据竞争吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 数据竞争是 C++ 内存模型 UB：多线程并发访问同一内存、至少一写、无同步建立 happens-before 顺序（TSan 抓它）。竞态条件是更高层逻辑错误，即便加了两把锁无数据竞争，拆开“查余额”和“扣款”仍会出错。`volatile` 不提供原子性与同步语义，不能防数据竞争。

### 5. [进阶追问] ASan 有哪些结构性盲区？为什么容器里设置了 `ulimit -v` 启动 ASan 会失败？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 盲区一是大步长越界跳过红区恰巧落进另一合法对象；盲区二是同一 `struct` 相邻成员间因 ABI 禁止插红区（需配合 `-fsanitize=bounds`）。ASan 启动时需 `mmap` 保留约 16TB 未提交虚拟地址映射区，若 `ulimit -v` 限制了虚拟内存上限会直接启动失败。

### 6. [基础必答] 为什么 ASan 报错有时只打十六进制地址？编译链接阶段怎么防报错？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 缺少 `-g` 或 `llvm-symbolizer` 时无法将地址符号化还原为函数名和行号。`-fsanitize=address` 必须在**编译和链接两个阶段同时传入**，链接期漏传会报 `undefined reference to '__asan_init'`。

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

- **上一课**：[[ENG-04_GDB调试器5分钟实战排错手册]]
- **下一课**：[[ENG-06_Modern_CMake核心Target与属性传播]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CON-07
title: 六大内存序与 Happens-Before 同步图解
aliases:
  - CON-07
  - 六大内存序
  - Happens-Before与Acquire-Release
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.5.3 Synchronizing operations and enforcing ordering"
  - "ISO/IEC 14882:2020 [atomics.order]"
prerequisites:
  - "[[CON-06_C++内存模型atomic无锁判定与CAS循环]]"
status: todo
estimated_minutes: 50
tags:
  - cpp20
  - memory-order
  - happens-before
  - acquire-release
  - seq-cst
---

# CON-07：六大内存序与 Happens-Before 同步图解

> [!abstract] 🧭 本课定位
> 学完本课，你能从 CPU 写缓冲（Store Buffer）与编译器重排底层讲清指令乱序的根源，用 `Sequenced-Before` + `Synchronizes-With` $\implies$ `Happens-Before` 公式严格推导跨线程数据可见性，并熟练运用 `release/acquire`、释放序列（Release-Sequence）与 ThreadSanitizer 排查并发内存序 Bug。
> - **上一课**：[[CON-06_C++内存模型atomic无锁判定与CAS循环]] ｜ **下一课**：[[CON-08_细粒度双锁虚节点线程安全队列设计]]
> - **跨学科联动**：[[OS-06_死锁四大条件与锁序破环防线]] · [[CON-09_无锁栈Lock-Free与ABA问题拆解]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

很多同学学完 `std::atomic` 后会觉得：“既然 `std::atomic<bool> ready{false}` 读写是原子的，那我线程 A 先给普通变量 `payload = 42` 赋值，再把 `ready` 改成 `true`；线程 B 只要读到 `ready == true`，去读 `payload` 肯定就是 `42` 吧？”

**如果不加内存序约束（只用最弱的 `relaxed`），线程 B 完全可能在看到 `ready == true` 的同时，读出 `payload == 0` 的旧垃圾值！** 罪魁祸首有两个：

1. **第一重黑手：编译器指令重排（Compiler Reordering）**
   编译器在 `-O2` 优化单线程代码时，发现 `payload` 和 `ready` 是两个毫不相干的内存地址，为了迎合流水线或寄存器分配，完全有权生成“先写 `ready = true`、后写 `payload = 42`”的机器码。
2. **第二重黑手：多核 CPU 写缓冲（Store Buffer）与失效队列（Invalidate Queue）**
   哪怕编译器没重排，现代多核 CPU 为了不让写内存卡住流水线，Core 0 写 `payload = 42` 时可能还滞留在 Core 0 私有的写缓冲里，或者 Core 1 还没来得及处理缓存失效消息，导致 Core 1 先从 L3 缓存看到了 `ready == true`，转身却从自己私有的旧 L1 缓存里读出了 `payload == 0`！

**`std::memory_order` 的核心思路**：
它不是用来保护原子变量自身的（无论哪种内存序，原子变量自身的读写都不会撕裂），而是用来**以原子变量为“路标”，约束它周围的所有普通非原子内存读写，在跨核心之间的可见先后顺序**！

> [!summary] ⚡ 核心结论
> 1. **六大内存序归属三大阵营**：① **`seq_cst`（默认顺序一致）**：全局所有核看到完全相同的单一操作全序；② **`acquire / release / acq_rel`（获取-释放对）**：在特定读写线程对之间建立单向因果同步；③ **`relaxed`（松散序）**：只保证单变量原子性与自身修改顺序，无任何跨变量屏障。
> 2. **Happens-Before 黄金推导链**：同线程内的 `Sequenced-Before`（代码先后） + 跨线程的 `Synchronizes-With`（线程 A 的 `release` 写被线程 B 的 `acquire` 读看到） $\implies$ 跨线程绝对可见的 **`Happens-Before`**。
> 3. **释放序列（Release-Sequence）接力不断链**：`release` 写入之后，任意线程对该原子变量执行的连续 **RMW（读-改-写，如 `fetch_sub`）** 操作链（哪怕那些 RMW 是 `relaxed`），都能把最初的 `release` 同步效果一路接力传递给后续的 `acquire` 读者！
> 4. **工程严禁使用 `memory_order_consume`**：C++17 起标准委员会自己承认其规范存在缺陷，所有主流编译器（GCC/Clang/MSVC）均在底层直接将其静默升级为 `memory_order_acquire`。

---

## 二、核心原理分步讲透

### 2.1 `Acquire-Release` 如何铸造跨线程 Happens-Before 铁链？

这是 C++ 并发编程出镜率最高的一张图。假设线程 1 准备了一份非原子的数据 `payload = 42`，然后用 `release` 立起旗帜 `ready`；线程 2 用 `acquire` 循环等待旗帜立起后再读取 `payload`：

```mermaid
flowchart TD
    subgraph T1["Thread 1 (Core 0: 发布者 Publisher)"]
        A1["(1) 普通写: payload = 42"] -->|"Sequenced-Before<br/>(release 禁止前面的写往下越界)"| A2["(2) 原子写: ready.store(true, release)"]
    end

    subgraph T2["Thread 2 (Core 1: 订阅者 Subscriber)"]
        B1["(3) 原子读: while (!ready.load(acquire))"] -->|"Sequenced-Before<br/>(acquire 禁止后面的读往上越界)"| B2["(4) 普通读: assert(payload == 42)"]
    end

    A2 ==>|"Synchronizes-With (跨线程同步:<br/>当且仅当 acquire 读到了 release 写入的 true)"| B1
    A1 -.->|"传递律推导: (1) Happens-Before (4)<br/>结论: 100% 保证看到 payload == 42!"| B2
```

- **单向防越界口诀（半屏障 Half-Barrier）**：
  - **`memory_order_release`（向上托举）**：保证在本行 `store(release)` **之前**的所有读写（无论原子还是非原子），绝不能被重排到 `store(release)` **之后**，且在 `store` 生效前全部刷新出可见。
  - **`memory_order_acquire`（向下压制）**：保证在本行 `load(acquire)` **之后**的所有读写，绝不能被投机提前到 `load(acquire)` **之前**执行。
  - **两相咬合**：当 `(3)` 读到了 `(2)` 写入的 `true` 时，`(2)` **Synchronizes-With（同步于）** `(3)`。根据传递律 `(1) -> (2) -> (3) -> (4)`，必然有 `(1)` **Happens-Before（先行发生于）** `(4)`！

### 2.2 既然 `Acquire-Release` 这么好，为什么还需要更重的 `seq_cst`？

很多读者会问：“`acquire-release` 已经能保证生产者发的数据被消费者看见了，那默认的最强内存序 `memory_order_seq_cst` 到底多保证了什么？”

答案是：**当系统中有 2 个以上互相独立的原子变量由不同线程分别写入时，`acquire-release` 不保证所有观察者看到相同的“全局写入先后顺序”，而 `seq_cst` 强制所有 CPU 核心对所有 `seq_cst` 操作看到唯一一致的全局全序（Single Total Order）！**

请看 CCIA 书中最经典的 **4 线程交叉观测实验**（初始 `x = false, y = false, z = 0`）：

```mermaid
flowchart TD
    Init["初始状态: atomic<bool> x{false}, y{false}; atomic<int> z{0};"]
    Init --> T1["Thread 1 (Core 0):<br/>x.store(true, order)"]
    Init --> T2["Thread 2 (Core 1):<br/>y.store(true, order)"]
    T1 --> T3["Thread 3 (Core 2):<br/>1. 等 x.load(order) == true<br/>2. 若 y.load(order) == true 则 ++z"]
    T2 --> T4["Thread 4 (Core 3):<br/>1. 等 y.load(order) == true<br/>2. 若 x.load(order) == true 则 ++z"]
    T3 --> Res["4 线程结束后检查 z.load() 有没有可能等于 0 ?"]
    T4 --> Res
```

- **如果用 `release` `acquire`，`z` 有可能等于 `0` 吗？—— 有可能！**
  因为 T1 写 `x` 与 T2 写 `y` 之间没有任何因果关系：Core 2 可以先收到邻近 Core 0 的 `x == true`（此时 `y` 的广播还没传到 Core 2，所以 T3 读到 `y == false`）；与此同时，Core 3 可以先收到邻近 Core 1 的 `y == true`（此时 `x` 的广播还没传到 Core 3，所以 T4 读到 `x == false`）。最终两边都没执行 `++z`，导致 **`z == 0`**！
- **如果换成 `memory_order_seq_cst`，`z` 绝不可能等于 `0`（必有 `z >= 1`）！**
  因为 `seq_cst` 强制全系统达成唯一历史真相：要么全宇宙公认“`x = true` 发生在 `y = true` 之前”（此时等 `y == true` 的 T4 去看 `x` 必定已经是 `true`）；要么公认“`y = true` 发生在 `x = true` 之前”（此时 T3 去看 `y` 必定已经是 `true`）。

### 2.3 释放序列（Release-Sequence）：为什么多次 `fetch_sub` 不会弄断同步链？

假设生产者填好了 1000 个元素 `data[0..999]`，然后只执行了**一次** `count.store(1000, memory_order_release)`。
接着消费者 C1 执行 `count.fetch_sub(1, memory_order_acquire)` 读到了 `1000` 并把 `count` 改成了 `999`；紧接着消费者 C2 也执行 `count.fetch_sub(1, memory_order_acquire)`，此时 C2 读到的是 **C1 写入的 `999`**（而且 C1 的 `fetch_sub` 只是 `acquire` 并不是 `release`）！那 C2 还能看到生产者最初填的 `data` 数组吗？

**完全能！这就是 C++ 标准专门定义的“释放序列（Release-Sequence）”规则**：

| 序号 | 执行线程与操作 | `count` 值变化 | 为什么同步链没有断？ |
| :--- | :--- | :--- | :--- |
| **源头** | 生产者填完 `data[0..999]`，调 `count.store(1000, release)` | `0 -> 1000` | 建立以本次 `store(release)` 为首的释放序列 |
| **第 1 棒** | 消费者 C1 调 `count.fetch_sub(1, acquire)` | `1000 -> 999` | 读到源头 `1000`，且因 `fetch_sub` 是原子 **RMW 操作**，将 `999` 续接进同一个释放序列 |
| **第 2 棒** | 消费者 C2 调 `count.fetch_sub(1, acquire)` | `999 -> 998` | 读到处于释放序列中的 `999`，**直接与源头生产者的 `store(release)` 建立 `Synchronizes-With`！** |

> [!important] 释放序列的核心限制
> 接力链中间的所有修改**必须是原子 RMW（读-改-写）操作**（如 `fetch_add`、`fetch_sub`、`exchange`、`compare_exchange`）。如果中途有任何线程插入了一次普通的非 RMW 写操作（如 `count.store(500, relaxed)`），释放序列会当场断裂！

### 2.4 六大内存序与底层 CPU 指令映射全景表

| 内存序 | 允许的操作类型 | 语义与重排约束 | x86-64 机器指令 | ARM64 (AArch64) 机器指令 | 典型工程用例 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `relaxed` | `load` `store` RMW | 仅单变量原子，无跨变量屏障 | 普通 `mov` `lock xadd` | 普通 `ldr` `str` | 独立监控指标计数器、`shared_ptr` 增加引用计数 |
| `consume` | `load` | 仅约束数据依赖链（**已废弃**） | 同 `acquire` | 同 `acquire` | **严禁使用**（编译器一律按 `acquire` 处理） |
| `acquire` | `load` RMW | 禁止**后续**读写上移越过本行 | 普通 `mov`（x86 硬件天然保证） | **`ldar`**（Load-Acquire） | 自旋锁 `lock()`、读取就绪标志或原子指针 |
| `release` | `store` RMW | 禁止**先前**读写下移越过本行 | 普通 `mov`（x86 硬件天然保证） | **`stlr`**（Store-Release） | 自旋锁 `unlock()`、发布初始化完毕的数据 |
| `acq_rel` | 仅 RMW | 读阶段 `acquire` + 写阶段 `release` | `lock xadd` `lock cmpxchg` | `ldaxr` + `stlxr` `casal` | `shared_ptr` 递减引用计数、无锁链表 CAS 改指针 |
| `seq_cst` | `load` `store` RMW | `acq_rel` + 全局单一操作全序 | `load` 用 `mov`；**`store` 用 `xchg`** | `ldar` `stlr` | **默认内存序**；拿不准时的安全兜底、多变量对称同步 |

> [!note]- 🔎 进阶拓展：为什么代码在 x86 笔记本上跑得好好的，一上 ARM64 服务器就崩？
> 看上面表格的第 4、5 列就真相大白了！
> - **x86-64 是强内存模型（TSO，Total Store Order）**：x86 硬件天然不会对 `Load-Load`、`Load-Store`、`Store-Store` 做乱序，普通 `mov` 指令就已经自带了 `acquire` 和 `release` 的硬件效果！如果你在代码里把本该写 `acquire/release` 的地方错写成了 `relaxed`（只要刚好没触发编译器重排），在 x86 上跑一万次都不会出错。
> - **ARM64（Apple M 系列芯片 AWS Graviton 鲲鹏）是弱内存模型**：普通 `ldr` `str` 允许 CPU 核心随意乱序执行！错写成 `relaxed` 就不会生成 `ldar` `stlr` 硬件屏障指令，代码一迁移到 ARM64 云服务器上就会在高负载下随机爆出内存损坏！

---

## 本章用到的头文件、库接口与命令参数

> [!note] 通用容器、`std::jthread` `std::thread` 与 `assert` 用法见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]，编译与 TSan 参数见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### 六大内存序的核心契约

头文件均为 `<atomic>`（C++11），按同步强度由弱到强使用：

- `std::memory_order_relaxed`：仅保证单变量原子性与自身修改顺序，无跨变量屏障。适合独立计数器与 `shared_ptr` 增引用计数，绝不可用于数据发布标志。
- `std::memory_order_consume`：原意仅约束数据依赖链，但 GCC Clang MSVC 均在底层静默升级为 `acquire`，工程中**严禁使用**。
- `std::memory_order_acquire` `release` `acq_rel`：**双边契约**。写端 `release` 禁止前序读写下移，读端 `acquire` 禁止后序读写上移，`acq_rel` 仅用于读改写（RMW）。只在写端写 `release` 而读端写 `relaxed` 在 ARM64 上必定失效；CAS 的 `failure_order` 绝不能传 `release` `acq_rel`。
- `std::memory_order_seq_cst`：默认内存序，全局所有核观测到唯一一致的单一操作全序，拿不准或多变量对称同步时优先保留它。

### `fetch_sub` 与 `atomic_thread_fence`

用于延续 Release-Sequence 同步链或在不修改原子变量时补一道独立屏障：

```cpp
#include <atomic>

// Release-Sequence：RMW 操作可延续前序 release 发布的同步关系
int prev = ref_count.fetch_sub(1, std::memory_order_release);
if (prev == 1) {
    std::atomic_thread_fence(std::memory_order_acquire); // 仅归零时补 acquire
    delete ptr;
}
```

- 头文件：`<atomic>`（C++11）。`fetch_sub` 返回**修改前的旧值**；若中途插入普通非 RMW `store()`，释放序列会立刻断裂。`atomic_thread_fence` 必须搭配原子操作使用，不能单独保护非原子变量的读写竞争。

### 本章编译与 TSan 检测命令

```bash
mkdir -p ~/cs-lab/con-07 && cd ~/cs-lab/con-07
g++ -std=c++20 -O2 -pthread exp1_acq_rel_publish.cpp -o exp1 && ./exp1
g++ -std=c++20 -O1 -g -fsanitize=thread -pthread exp1_acq_rel_publish.cpp -o exp1_tsan && ./exp1_tsan
```

- `-fsanitize=thread`：开启 TSan（Linux macOS 支持）追踪向量时钟与 Happens-Before 边；临时把 `release` 改成 `relaxed` 可当场捕获 `data race`。
- 文末 `P027` Windows MinGW 编译命令：`g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe`，其中 `-pedantic-errors` 会把违反 ISO C++ 标准的扩展直接视为报错。
- 其余用到的 `std::jthread` `std::thread` `std::this_thread::yield()` `assert`（`NDEBUG` 下会被移除，勿放副作用调用）`std::cout` `std::string` `std::vector` 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 三、动手实践：分步拆解与可运行实验

我们将动手实践拆为 **2 个独立核心实验** + **1 个用 ThreadSanitizer（TSan）亲手抓捕内存序错误的攻防实验**。

### 3.1 实验准备：创建本课工作目录

```bash
mkdir -p ~/cs-lab/con-07 && cd ~/cs-lab/con-07
```

- **命令解释**：创建并切换至 `~/cs-lab/con-07` 实验目录。

---

### 3.2 实验 1：`Acquire-Release` 跨线程发布非原子对象 + TSan 动态检测

在本实验中，生产者线程在堆上 `new` 出一个**完全非原子**的 `Payload` 结构体并填充数据，然后仅靠一个 `std::atomic<bool> ready` 的 `release/acquire` 配对将其安全移交给消费者线程读取并 `delete`。

#### 步骤 1：编写 `exp1_acq_rel_publish.cpp`

将以下代码保存为 `~/cs-lab/con-07/exp1_acq_rel_publish.cpp`：

```cpp
// 文件名: exp1_acq_rel_publish.cpp
#include <atomic>
#include <cassert>
#include <iostream>
#include <string>
#include <thread>

struct Payload {
    int id;
    std::string text;
};

Payload* g_payload = nullptr;        // 普通非原子裸指针！
std::atomic<bool> g_ready{false};    // 充当同步路标的原子布尔标志

int main() {
    {
        std::jthread producer([] {
            // (1) 普通非原子内存写入：分配堆对象并初始化字段
            g_payload = new Payload{2026, "Happens-Before 跨核同步成功!"};

            // (2) Release 写入：作为上限屏障，确保 (1) 的所有内存写入绝不会越界到本行之后
            g_ready.store(true, std::memory_order_release);
        });

        std::jthread consumer([] {
            // (3) Acquire 读取：一旦读到 true，即与 (2) 建立 Synchronizes-With 同步关系
            while (!g_ready.load(std::memory_order_acquire)) {
                std::this_thread::yield();
            }

            // (4) 由于 (1) Happens-Before (4)，此处读取非原子的 g_payload 绝对无数据竞争
            assert(g_payload != nullptr && g_payload->id == 2026);
            std::cout << "[实验1] 消费者安全读到非原子对象: id=" << g_payload->id
                      << ", text=\"" << g_payload->text << "\"\n";
            delete g_payload;
        });
    }
    return 0;
}
```

#### 步骤 2：常规编译并运行实验 1

```bash
g++ -std=c++20 -O2 -pthread exp1_acq_rel_publish.cpp -o exp1 && ./exp1
```

- **预期输出**：

```text
[实验1] 消费者安全读到非原子对象: id=2026, text="Happens-Before 跨核同步成功!"
```

#### 步骤 3：开启 ThreadSanitizer（`-fsanitize=thread`）验证零数据竞争

在 x86 机器上肉眼很难看出 `relaxed` 和 `release` 的区别，但编译器自带的 **ThreadSanitizer（TSan）** 会追踪每一条 `Happens-Before` 边！只要缺少正确的 `release/acquire` 边，哪怕在 x86 上没崩，TSan 也会当场报警：

```bash
g++ -std=c++20 -O1 -g -fsanitize=thread -pthread exp1_acq_rel_publish.cpp -o exp1_tsan && ./exp1_tsan
```

- **编译参数逐个解释**：
  - `-O1 -g`：开启一级优化并保留源码调试行号（`-g`），让 TSan 报错时能精确打印出发生数据竞争的 `.cpp` 文件名和行号。
  - `-fsanitize=thread`：启用 ThreadSanitizer 线程数据竞争检测器，编译器会在每次内存读写处插入 happens-before 向量时钟检查代码。
- **预期输出**：正常打印 `[实验1] 消费者安全读到非原子对象...` 且**没有任何 WARNING 告警**，证明我们的 `release/acquire` 构成的 `Happens-Before` 链条完美通过了动态形式化检验！
- **亲手拆掉内存序看 TSan 抓虫**：如果你把第 23 行的 `std::memory_order_release` 临时改成 `std::memory_order_relaxed` 再跑一次上面的 `exp1_tsan`，TSan 会立刻打印出醒目的 **`WARNING: ThreadSanitizer: data race`**，并精准指出消费者读 `g_payload` 与生产者写 `g_payload` 之间缺失同步边！

---

### 3.3 实验 2：释放序列（Release-Sequence）单次发布、多消费者无锁抢槽位

本实验复现 CCIA Ch.5.3.4 的经典范式：生产者向非原子 `std::vector<int>` 填入 `1..1000`，仅在末尾调用 **1 次** `count.store(1000, release)`；随后 3 个消费者通过 `count.fetch_sub(1, acquire)` 形成释放序列接力，无锁瓜分全部 1000 个元素并校验总和等于 `500500`。

#### 步骤 1：编写 `exp2_release_sequence.cpp`

将以下代码保存为 `~/cs-lab/con-07/exp2_release_sequence.cpp`：

```cpp
// 文件名: exp2_release_sequence.cpp
#include <atomic>
#include <iostream>
#include <thread>
#include <vector>

int main() {
    constexpr int kItems = 1000;
    std::vector<int> shared_buf(kItems, 0); // 普通非原子 vector
    std::atomic<int> remaining{0};          // 剩余可消费槽位数
    std::atomic<bool> start_flag{false};    // 生产者填充完毕的启动标志
    std::atomic<long long> total_sum{0};

    {
        // 生产者：填满普通数组，然后用一次 release 写入 remaining = 1000
        std::jthread producer([&] {
            for (int i = 0; i < kItems; ++i) {
                shared_buf[i] = i + 1;
            }
            // 核心：作为 Release-Sequence 的源头，发布整个 shared_buf[0..999]
            remaining.store(kItems, std::memory_order_release);
            start_flag.store(true, std::memory_order_release);
        });

        // 启动 3 个消费者并发通过 fetch_sub 争抢槽位下标
        std::vector<std::jthread> consumers;
        for (int c = 0; c < 3; ++c) {
            consumers.emplace_back([&] {
                while (!start_flag.load(std::memory_order_acquire)) {
                    std::this_thread::yield();
                }
                while (true) {
                    // fetch_sub 是原子 RMW 操作：
                    // 每次递减都接力延续了 producer 的 Release-Sequence！
                    // 因此每个消费者拿到的 old_rem 都与 producer 的 remaining.store(release) 同步！
                    int old_rem = remaining.fetch_sub(1, std::memory_order_acquire);
                    if (old_rem <= 0) {
                        break; // 所有 1000 个槽位已被抢光，安全退出
                    }
                    // old_rem 范围是 1..1000，对应唯一数组下标 old_rem - 1
                    total_sum.fetch_add(shared_buf[old_rem - 1], std::memory_order_relaxed);
                }
            });
        }
    } // 自动 join 生产者与 3 个消费者

    std::cout << "[实验2] Release-Sequence 3 消费者无锁抢占合计 = "
              << total_sum.load() << " (高斯求和预期 = 500500)\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 2

```bash
g++ -std=c++20 -O2 -pthread exp2_release_sequence.cpp -o exp2 && ./exp2
```

- **预期输出与解读**：

```text
[实验2] Release-Sequence 3 消费者无锁抢占合计 = 500500 (高斯求和预期 = 500500)
```

- **结果解读**：3 个消费者在没有任何互斥锁的情况下，仅凭 `remaining.fetch_sub(1, acquire)` 构成的释放序列，既拿到了互不重叠的数组下标 `old_rem - 1`，又 100% 安全地看到了生产者写入非原子 `shared_buf` 的全部元素。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：半吊子配对——写端用了 `release`，读端却偷懒写 `relaxed`

- **原因分析**：`Synchronizes-With` 是一份**双边契约**！必须写端至少是 `memory_order_release`、**且**读端至少是 `memory_order_acquire`。如果只在写端写 `release`，而读端写成了 `relaxed`，在 ARM64 处理器上读端核心依然被允许在读 `ready` 之前就投机预读旧的 `payload` 缓存行！

```cpp
// ❌ 错误写法：单边使用 release，读端却用 relaxed，同步链彻底失效！
void publish_bad() {
    data = 100;
    ready.store(true, std::memory_order_release);
}
void consume_bad() {
    if (ready.load(std::memory_order_relaxed)) { // ❌ 缺少 acquire 下压屏障！
        assert(data == 100);                     // 💥 在 ARM64 上可能读到旧 data 触发断言失败！
    }
}

// ✅ 正确写法：写端 release 与读端 acquire 严格成对出现
void publish_good() {
    data = 100;
    ready.store(true, std::memory_order_release); // ✅ 上托屏障：data=100 绝不下移
}
void consume_good() {
    if (ready.load(std::memory_order_acquire)) {  // ✅ 下压屏障：读 data 绝不上移
        assert(data == 100);                      // ✅ Happens-Before 铁律保护
    }
}
```

### 4.2 踩坑 2：给 `compare_exchange` 的失败分支传入 `release` `acq_rel`，或把 `load` `store` 传错专属内存序

- **原因分析**：
  1. `load()` 是纯读操作，**不能传** `memory_order_release` 或 `memory_order_acq_rel`；同理，`store()` 是纯写操作，**不能传** `memory_order_acquire` 或 `memory_order_acq_rel`。
  2. 双内存序版本的 `compare_exchange_weak(exp, des, success_order, failure_order)` 中，**当 CAS 失败时根本没有发生任何内存写入**（只是重读了当前值），因此 C++ 标准规定 **`failure_order` 绝不能是 `release` 或 `acq_rel`**（C++17 前还要求 `failure_order` 不能强于 `success_order`）。

```cpp
// ❌ 错误写法：给 CAS 的 failure_order 传入了 release 或 acq_rel
while (!head.compare_exchange_weak(
    old_head, new_node,
    std::memory_order_release,
    std::memory_order_acq_rel)) { // ❌ 编译警告或运行期 UB：失败分支未发生写操作，不可含 release！
}

// ✅ 正确写法：成功分支根据业务选 release/acq_rel，失败分支仅重读旧值，用 relaxed 或 acquire
while (!head.compare_exchange_weak(
    old_head, new_node,
    std::memory_order_release,    // ✅ 成功挂入新节点时，用 release 发布 new_node 的字段内容
    std::memory_order_relaxed)) { // ✅ 失败时只把最新 head 读入 old_head 准备下一轮重试，relaxed 足矣
}
```

---

## 五、自测与面试追问

1. **`shared_ptr` 引用计数内存序（高频必考）**：在手写 `std::shared_ptr` 控制块时，为什么拷贝构造**增加**引用计数（`fetch_add`）可以用最弱的 `memory_order_relaxed`，而析构函数**减少**引用计数（`fetch_sub`）却必须用 `memory_order_acq_rel`？
2. **独立内存栅栏优化**：承接第 1 题，如果一个 `shared_ptr` 被拷贝了 100 次，前 99 次析构递减引用计数时其实根本不会销毁对象，只有最后 1 次从 `1` 减到 `0` 的线程才需要 `delete` 对象。如何用 `std::atomic_thread_fence` 把前 99 次递减的 `acquire` 开销也省掉？
3. **单变量修改顺序（Modification Order）**：如果两个线程只对同一个 `std::atomic<int> x{0}` 用最弱的 `memory_order_relaxed` 读写，且线程 A 先后执行了 `x.store(1, relaxed); x.store(2, relaxed);`，线程 B 有可能先读到 `x == 2`、过一会儿又读到 `x == 1` 吗？

> [!tip]- 💡 点击查看解析
> 1. **为什么 `shared_ptr` 增计数用 `relaxed`，减计数用 `acq_rel`**：
>    - **增加计数（`fetch_add(1, relaxed)`）**：能够拷贝 `shared_ptr` 的前提是当前线程已经合法持有一个有效的对象引用，增加计数这一动作本身不会发布任何新对象，也不会触发对象销毁，只需要保证计数器原子递增不丢数即可，因此 `relaxed` 足够。
>    - **减少计数（`fetch_sub(1, acq_rel)`）**：假设线程 A 先修改了托管对象的成员 `ptr->val = 99` 然后析构自己的 `shared_ptr`（计数从 2 减为 1），随后线程 B 析构最后一个 `shared_ptr`（计数从 1 减为 0）并调用 `delete ptr;`。为了防止线程 A 对 `ptr->val` 的读写被重排到线程 B 的 `delete ptr` 之后（造成 Use-After-Free 数据竞争），线程 A 递减计数必须带 **`release`**（发布自己此前对 `ptr` 的所有访问），而线程 B 递减到 0 时必须带 **`acquire`**（通过释放序列同步此前所有线程的 `release`，确保在 `delete` 前所有其他线程对对象的访问均已彻底完结）！因为无法预知谁是最后一个，合并起来就是 `acq_rel`。
> 2. **用 `std::atomic_thread_fence(acquire)` 优化 `shared_ptr` 析构**：
>    可以把递减写成只带 `release`，仅在发现自己真的是最后一个引用（`old_count == 1`）时，才在 `delete` 前补一道独立的 `acquire` 栅栏（这也是工业界 `boost::shared_ptr` 与 `libstdc++` 的经典写法）：
>    ```cpp
>    if (ref_count_.fetch_sub(1, std::memory_order_release) == 1) {
>        std::atomic_thread_fence(std::memory_order_acquire); // 仅归零线程执行一次 acquire 同步！
>        delete managed_ptr_;
>    }
>    ```
> 3. **单变量的修改顺序（Modification Order）与 Coherency（缓存一致性）**：
>    **绝不可能先读到 `2` 后又时光倒流读到 `1`！**
>    即使使用最弱的 `memory_order_relaxed`，C++ 内存模型依然保证**每一个独立的原子变量自身**拥有全局唯一的修改顺序（Modification Order），且满足 **Read-Read Coherence**：一旦某个线程观测到了该变量在修改序列中的新值（`2`），该线程后续的读取只能看到 `2` 或比 `2` 更新的值，绝不会倒退回已经被覆盖的旧值（`1`）。`relaxed` 允许乱序的仅仅是**不同变量之间**的相对顺序。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 为什么在多线程程序里会出现指令重排？只有编译器会重排吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：不止编译器，**CPU 硬件**（乱序执行、Store Buffer 写缓冲、Invalidate Queue）同样会重排内存访问的可见顺序，目的都是榨干单核性能与隐藏访存延迟。
> - **原理解释**：只要不改变**单线程**下的程序可观察结果（As-if 规则），编译器优化阶段（如 `-O2`）可以调整读写顺序；在 CPU 层面，尤其是 ARM PowerPC 等弱内存序架构，不同核看到的共享内存写入顺序甚至可能与执行顺序不同。因此多线程之间需要通过 `<atomic>` 的内存序语义（或互斥锁）同时约束编译器和 CPU，建立跨线程的 Happens-Before 顺序。
> - **常见误区**：认为“我在 x86 上测试几万次都没出问题，说明代码没有内存序 bug”；x86 是相对较强的内存模型（TSO），但它仍允许 Store-Load 重排，且代码一旦迁移到 ARM 服务器或换更高编译优化级别就会暴露。

### 2. [基础必答] `std::memory_order_relaxed` 保证了什么？不保证什么？适合什么场景？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`relaxed`（`<atomic>`，C++11）只保证该原子操作本身的**原子性**以及单个原子变量自身的修改顺序一致，**不提供**任何跨变量的同步与顺序约束。
> - **原理解释**：它不能用来传递“数据已准备好”的发布-订阅信号，因为编译器和 CPU 可以把前后的普通变量读写任意重排到它另一侧。它的典型合法场景是只关心最终数值累计而不依赖其他内存可见性的统计计数器（如并发请求计数 `req_count.fetch_add(1, std::memory_order_relaxed)`）、或者无需立即同步其他数据的停止标志轮询（配合最终 `join()` 同步）。
> - **常见误区**：用 `relaxed` 写 `ready.store(true, relaxed)` 通知消费者去读普通变量 `data`；即使 `ready` 变 `true`，消费者仍可能读到 `data` 的旧值或构成数据竞争。

### 3. [机制追问] `release` 和 `acquire` 是如何配对建立跨线程同步关系的？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：线程 A 对同一原子变量做 `memory_order_release` 写，线程 B 用 `memory_order_acquire` 读到了线程 A 写入的值，二者就建立了 **Synchronizes-With** 关系，进而保证 A 在 release 之前的所有写入对 B 在 acquire 之后全部可见。
> - **原理解释**：可以把 `release` 想象成一道“单向向下栅栏”：它前面的普通或原子读写不能被重排到它后面。把 `acquire` 想象成一道“单向向上栅栏”：它后面的读写不能被重排到它前面。当二者通过**同一个原子变量**成功交接时，就构成了经典的消息传递（Message Passing）同步模式——互斥锁的 `unlock`（类似 release）与 `lock`（类似 acquire）本质上就是这一语义。
> - **常见误区**：以为 `release` 和 `acquire` 各自单独存在就能生效；如果写端用了 `release` 而读端用了 `relaxed`，或者操作的是两个不同的原子变量，同步链就不会成立。

### 4. [易混辨析] `memory_order_seq_cst`（顺序一致性）比 `acquire release` 强在哪里？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`acquire release` 只在配对的两个线程与同一个原子变量间建立局部同步；`seq_cst` 在此基础上还额外保证所有 `seq_cst` 操作在**所有线程看来都符合同一个全局唯一的时间顺序**。
> - **原理解释**：在涉及两个或以上原子变量的经典 Dekker / Store-Buffering 模式中，仅靠 `acquire release` 仍可能出现两个线程各自都读到对方“还没写”的旧值；而换成 `seq_cst` 后就能彻底禁止这种反直觉结果。代价是在底层需要更重的内存屏障（如 x86 上对 `seq_cst` store 常用 `xchg` 或 `mfence`），在弱内存序 CPU 上开销更明显。`std::atomic` 所有操作的默认内存序就是 `seq_cst`。
> - **常见误区**：为了追求极限性能把默认 `seq_cst` 盲目全局替换成 `relaxed` 或 `acquire release`，结果引入极难复现的并发内存序 bug。

### 5. [基础必答] `memory_order_acq_rel` 通常用在什么类型的原子操作上？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：它只能用于**读-改-写（RMW）**操作（如 `fetch_add` `exchange` `compare_exchange_weak`），表示这次操作同时具备“读部分的 acquire 语义”和“写部分的 release 语义”。
> - **原理解释**：在普通 `load` 上不能传 `release` 或 `acq_rel`，在普通 `store` 上不能传 `acquire` 或 `acq_rel`。而在 RMW 操作（比如共享状态引用计数递减 `fetch_sub(1, std::memory_order_acq_rel)`）中，线程既要把自己先前对对象的修改“发布”出去，又要在归零负责析构时“获取”其他线程此前的修改，`acq_rel` 正好一次覆盖双向屏障。
> - **常见误区**：把 `memory_order_acq_rel` 误传给 `atomic::load()` 或 `atomic::store()`；在调试版标准库断言下这会直接触发错误或未定义行为。

## 六、本课通关打卡

- [ ] 能不看笔记画出 2.1 节的 `Acquire-Release` 四步推导图，写明哪里是 `Sequenced-Before`、哪里是 `Synchronizes-With`、最终谁 `Happens-Before` 谁
- [ ] 能向面试官清晰讲透 `std::shared_ptr` 引用计数“增用 `relaxed`、减用 `acq_rel`（或 `release` + 归零时 `acquire` 栅栏）”的根本原因
- [ ] 已在本地 `~/cs-lab/con-07` 编译跑通 `exp1`（含 `-fsanitize=thread` 抓虫验证）与 `exp2`（Release-Sequence 多消费者无锁抢占）


<!-- roadmap135:begin -->
## P027

[返回 CPP-27 · 把共享对象与控制块分开追踪](<../02_现代C++从零到工业级实战/04_智能指针与现代内存模型/CPP-27_shared_ptr控制块解剖与线程安全边界.md>)　与主线对照，完成实验后回原课继续。

### 跨线程发布对象 · Memory Model

#### 机制与边界

先区分存储期和并发可见性。单生产者写普通数据后 release 存储就绪标志，消费者 acquire 读到该次发布后才能读数据。生产者若继续覆盖数据还需下一轮同步。

读到对应发布值的 acquire 与 release 建立同步边，结合线程内的先后关系让普通写发生在普通读之前。relaxed 只保证标志本身的原子性。这里数据只写一次。

#### 执行图解

```mermaid
flowchart TD
    N0["写数据42"]
    N0 --> N1["release发布"]
    N1 --> N2["acquire读到真"]
    N2 --> N3["读数据42"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <atomic>
#include <cassert>
#include <thread>

int main() {
    // ready 是同步点，普通数据只能在观察到发布之后读取。
    int value = 0;
    std::atomic<bool> ready{false};

    std::thread t([&] {
        value = 42;
        ready.store(true, std::memory_order_release);
    });

    while (!ready.load(std::memory_order_acquire))
        std::this_thread::yield();

    // 预期结果　读线程读取已发布的 42
    assert(value == 42);
    t.join();
}
```

**预期结果**　读线程读取已发布的 42。

#### 面试自测

**为什么原子标志不能一律用 relaxed？**

> [!answer]- 展开参考回答
> 读到对应发布值的 acquire 与 release 建立同步边，结合线程内的先后关系让普通写发生在普通读之前。结合程序说明时，ready 是同步点，普通数据只能在观察到发布之后读取。

#### 实战练习

改成传递两个字段，验证二者一致；设计重复发送时加入消费确认，避免下一轮覆盖。

> [!tip]- 验收思路与错误定位
> 将发布的数据改成 value 与 checksum，两者都在 release 前写入。接收方读到 ready 后同时检查两者。要重复使用槽位，生产者下一轮还需等消费者发布已读状态。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。

<!-- roadmap135:end -->

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-06_C++内存模型atomic无锁判定与CAS循环]]
- **下一课**：[[CON-08_细粒度双锁虚节点线程安全队列设计]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

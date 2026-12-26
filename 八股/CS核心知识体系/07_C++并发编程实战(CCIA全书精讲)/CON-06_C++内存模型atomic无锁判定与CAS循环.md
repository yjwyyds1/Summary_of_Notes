---
id: CON-06
title: C++ 内存模型、atomic 无锁判定与 CAS 循环
aliases:
  - CON-06
  - C++内存模型与atomic
  - 无锁判定与CAS循环
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.5.1 - 5.2 Memory model basics & Atomic operations and types in C++"
  - "ISO/IEC 14882:2020 [intro.memory] & [atomics]"
prerequisites:
  - "[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - memory-model
  - atomic
  - cas
  - lock-free
---

# CON-06：C++ 内存模型、atomic 无锁判定与 CAS 循环

> [!abstract] 🧭 本课定位
> 学完本课，你能从 C++ 底层内存位置（Memory Location）定义出发精准判定数据竞争，用 `is_always_lock_free` 识别伪无锁大结构体，并写出跨 x86/ARM 零冗余的 `compare_exchange_weak` CAS 循环。
> - **上一课**：[[CON-05_future_promise_packaged_task与并发超时]] ｜ **下一课**：[[CON-07_六大内存序与Happens-Before同步图解]]
> - **跨学科联动**：[[CON-09_无锁栈Lock-Free与ABA问题拆解]] · [[CON-11_Cache伪共享对齐与并发性能剖析]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在进入无锁并发（Lock-Free）之前，初学者最容易被以下三个直觉误区坑惨：

- **误区 1：“两个线程改结构体里不同的字段，肯定不会冲突吧？”**
  不一定！CPU 读写内存的最小硬件粒度是字节或机器字（Word），绝不是单个比特（bit）。如果你在结构体里定义了相邻位域 `unsigned rx_ok:1; unsigned tx_ok:1;`，它们在底层挤在同一个字节里。线程 A 改 `rx_ok` 时必须“读出整字节 $\rightarrow$ 改第 0 位 $\rightarrow$ 写回整字节”，当场把线程 B 刚写入的 `tx_ok` 抹掉！
- **误区 2：“只要套上 `std::atomic<MyStruct>`，就一定是高性能无锁的！”**
  大错特错！现代 64 位 CPU 的原子指令最多只能一次改写 8 字节（或开启扩展指令集后的 16 字节）。如果你把一个 24 字节的结构体塞进 `std::atomic<T>`，编译器会在底层悄悄加一把全局互斥锁（`libatomic` 哈希锁池），并发性能比你自己用 `std::mutex` 还慢！
- **误区 3：“原子变量读出来算个新值再写回去，分两步写也是安全的！”**
  比如更新全局最大值：`if (val > max_v.load()) max_v.store(val);`。在 `load()` 和 `store()` 之间只要有别的线程插队写了更大的值，你的 `store()` 就会用较小的旧值把别人的最大值覆盖掉！

**核心破局思路**：
1. 由 **C++11 内存模型**严格界定“什么是一个独立的内存位置”；
2. 用 **`is_always_lock_free`** 在编译期验明硬件真无锁身份；
3. 用硬件原语 **CAS（Compare-And-Swap，`compare_exchange_weak`）** 把“比对旧值 + 写入新值”焊死为一条不可打断的 CPU 指令！

> [!summary] ⚡ 核心结论
> 1. **内存位置（Memory Location）边界**：每个标量变量独立占一个内存位置；但**连续的非零长度位域（Bit-fields）共享同一个内存位置**，多线程并发写相邻位域即构成数据竞争（Undefined Behavior）。
> 2. **`std::atomic<T>` 不等于真无锁**：全标准库仅 `std::atomic_flag` 强制保证永远无锁；其余 `std::atomic<T>` 必须用 `static_assert(std::atomic<T>::is_always_lock_free)` 校验。
> 3. **CAS 选型铁律（循环用 `weak`，单次用 `strong`）**：`compare_exchange_weak` 允许硬件虚假失败（Spurious Failure），但配合外部 `while` 循环可在 ARM64 等架构上避免“循环套循环”。
> 4. **CAS 失败自动回写 `expected`**：当 CAS 返回 `false` 时，硬件会自动把内存里的最新值覆盖写回第一个引用参数 `expected` 中，**循环体内严禁画蛇添足再次 `load()`**。

---

## 二、核心原理分步讲透

### 2.1 C++ 内存位置（Memory Location）与位域并发边界

C++ 标准规定，任何一个对象都被拆分为一个或多个**内存位置（Memory Location）**，遵循两条黄金法则：
- **法则 1**：每一个标量类型（算术类型、指针、枚举）变量，严格占据 **1 个**独立的内存位置。
- **法则 2**：一串**连续的非零长度位域（Bit-fields）**，无论声明了几个字段，只要中间没有被普通字段或零长度位域（`:0`）隔开，都**合并共享同一个内存位置**！

假设我们定义结构体：`struct PacketHdr { int id; char type; unsigned a:3; unsigned b:5; unsigned :0; unsigned c:4; };`，它的内存位置划分如下：

```mermaid
flowchart TD
    L1["Location 1<br/>int id (4B)"] --- L2["Location 2<br/>char type (1B)"]
    L2 --- L3["Location 3<br/>位域 a(3b) + b(5b)<br/>⚠️ 共享同一内存位置!"]
    L3 --- SEP["匿名位域 unsigned :0<br/>(强制推进到下一存储单元)"]
    SEP --- L4["Location 4<br/>位域 c(4b) (独立位置)"]
```

- **数据竞争判定**：线程 1 修改 `id` 的同时线程 2 修改 `type`，访问的是不同内存位置（Location 1 vs Location 2），**绝对安全**；但若线程 1 修改 `a`、线程 2 同时修改 `b`，由于 `a` 和 `b` 同属 **Location 3**，立刻触发**数据竞争（Data Race，未定义行为 UB）**！

### 2.2 哪些 `std::atomic<T>` 是真无锁？哪些是“披着羊皮的互斥锁”？

只要一个自定义结构体 `T` 满足**平凡可拷贝（Trivially Copyable，即可以用 `memcpy` 按字节安全复制）**，你就能声明 `std::atomic<T>`。但它底层到底是生成单条 CPU 指令，还是偷偷加锁，完全取决于 `sizeof(T)` 和对齐：

| 原子类型 | `sizeof(T)` | `is_always_lock_free` | x86-64 ARM64 底层真实行为 |
| :--- | :--- | :--- | :--- |
| `std::atomic_flag` | 1 B | **标准唯一强制 `true`** | 极简布尔标志，仅支持 `test_and_set` `clear` `wait` |
| `std::atomic<int>` `<T*>` | 4 B 8 B | `true` | 单条 `lock xadd` `lock cmpxchg`（ARM64 为 `ldaxr/stlxr` 或 LSE `cas`） |
| `std::atomic<Small8B>` | 8 B (`alignas(8)`) | `true` | 打包进单个 64 位通用寄存器，单条 64 位 CAS 指令原子替换 |
| `std::atomic<Mid16B>` | 16 B (`alignas(16)`) | 编译期常为 `false` | 需加 `-mcx16` 开启 `cmpxchg16b` 才在运行期 `is_lock_free() == true` |
| `std::atomic<Big24B>` | 24 B | **`false`（伪无锁！）** | 超出 CPU 寄存器极限，退化为调用 `libatomic.so` 全局哈希互斥锁池！ |

### 2.3 CAS（Compare-And-Swap）工作原理与双线程实战推演

`target.compare_exchange_weak(expected, desired)` 的硬件原子语义可以用下面三句话概括：
1. **比对**：拿目标原子变量 `target` 的当前内存值，与你传入的引用变量 `expected` 做按位比对；
2. **若相等（成功）**：把新值 `desired` 写入 `target`，函数返回 `true`；
3. **若不等（失败）**：**不修改 `target`，而是自动把 `target` 当前的最新内存值拷贝回写到 `expected` 变量里**，函数返回 `false`！

```mermaid
flowchart TD
    A["1. 循环外做唯一一次初读:<br/>int prev = target.load(relaxed)"] --> B{"2. 检查业务条件是否仍需更新:<br/>prev < candidate ?"}
    B -- "否 (别的线程已写入了 >= candidate 的值)" --> F["直接短路退出! 省掉一次昂贵的 CAS 指令"]
    B -- "是 (仍需尝试更新)" --> C{"3. 执行硬件原子比对并交换:<br/>target.compare_exchange_weak(prev, candidate)"}
    C -- "返回 true (期间无人插队修改)" --> D["candidate 已成功写入 target, 循环结束"]
    C -- "返回 false (被人抢改 或 LL/SC 虚假失败)" --> E["硬件自动把 target 最新值回写进 prev!<br/>(循环体保持为空，直接回到步骤 2)"]
    E --> B
```

为了让你彻底看懂**“失败自动回写 `prev`”**的妙处，我们推演两个线程同时对初始值 `target = 10` 调用 `atomic_fetch_max` 的全过程：

| 时刻 | 线程 T1（想写入 `candidate = 20`） | 线程 T2（想写入 `candidate = 30`） | 内存 `target` |
| :--- | :--- | :--- | :--- |
| **T1** | 循环外初读 `prev = 10`；判断 `10 < 20` 成立，准备执行 CAS | 循环外初读 `prev = 10`；判断 `10 < 30` 成立，准备执行 CAS | `10` |
| **T2** | 争抢缓存行稍慢一步，指令挂起等待 | **抢先执行 CAS**：比对 `target(10) == prev(10)` 成功！将 `30` 写入 `target` 并返回 `true` | **`30`** |
| **T3** | **执行 CAS 失败**：发现 `target(30) != prev(10)`，返回 `false`，且**硬件自动把 `prev` 改写为 `30`**！ | 已完成退出 | `30` |
| **T4** | 回到 `while` 头部复检：`prev(30) < candidate(20)` 为 `false`，**立刻短路退出**！ | — | `30` |

### 2.4 为什么有 `weak` 和 `strong` 两个版本？什么叫“虚假失败”？

很多只在 x86 上写代码的同学不知道：在 x86-64 上，`compare_exchange_weak` 和 `compare_exchange_strong` 编译出的机器码一模一样（都是 `lock cmpxchg`）。那标准为什么要发明 `weak`？

- **根源在 ARM PowerPC RISC-V 的 LL/SC（Load-Linked Store-Conditional）架构**：
  这些 CPU 把 CAS 拆成了两条指令：① `ldxr`（读取内存并在核内设立“独占监视器”标记该缓存行） $\rightarrow$ ② `stxr`（检查独占标记是否还在，在才写回）。
- **虚假失败（Spurious Failure）怎么来的？**
  如果在 `ldxr` 和 `stxr` 之间，恰好发生了一次操作系统时钟中断切换，或者另一个核改了**同一个 64 字节缓存行里的其他无关变量**，独占监视器就会被硬件清空！此时哪怕 `target` 的值根本没变，`stxr` 也会写入失败返回 `false`。
- **选型铁律**：
  - **只要本来就要套在 `while` 循环里重试，一律用 `compare_exchange_weak`**！因为虚假失败时顺着外层 `while` 再跑一轮就行；如果误用 `strong`，编译器不得不在 `strong` 内部再套一层小循环来屏蔽虚假失败，变成“外层 `while` 套内层小循环”。
  - **只有不带循环的单次原子状态切换**（如：`if (state.compare_exchange_strong(IDLE, BUSY))` 抢到就干活、抢不到就走人），才使用 `compare_exchange_strong`。

### 2.5 渐进过渡：为什么原子 `load + store` 仍会漏计数，以及如何安全发布一次数据

进入 CAS 循环前，先分清两件更容易混淆的事：**单变量原子读改写（`relaxed` 计数）** vs **跨对象安全发布（`release` `acquire`）**。

**第一件事：两次加一怎么只剩一？** 假设初值为 `0`，即使甲乙每一步都用 `std::atomic<int>` 的 `load()` 与 `store()`，把更新拆成两步依然合法地丢一次增量：

| 步骤 | 甲 | 乙 | 共享整数 |
| :--- | :--- | :--- | :--- |
| `1` | `load()` 读到 `0` | — | `0` |
| `2` | — | `load()` 读到 `0` | `0` |
| `3` | `store(1)` 写回自己算出的 `1` | — | `1` |
| `4` | — | `store(1)` 写回自己算出的 `1` | `1` |

换成 **`fetch_add(1, std::memory_order_relaxed)`**，读旧值和写新值合成一次不可分割的原子读改写（RMW），最终必定为 `2`；但 `relaxed` 只保这个整数本身，**不负责传递旁边普通对象的写入**。

**第二件事：什么时候能读取旁边的普通字符串 `payload`？** 生产者先写 `payload`（或捕获异常写 `producer_error`），再用 `ready.store(true, std::memory_order_release)` 发布“生产阶段已结束”；主线程只有当 **`ready.load(std::memory_order_acquire)` 确实读到 `true`**（建立 `synchronizes-with` → 传递出 `happens-before`）后，才能在 `join()` 之前安全读取 `producer_error` 与 `payload`。若探测 1000 次仍为 `false`，绝不能碰它们，直接回退到 `producer.join()` 由线程完成同步后再读。

**预测**：主线程已经做完自己的 1000 次 `fetch_add`，又碰巧用 `load(relaxed)` 读到计数 `2000`，却还没检查 `ready` 也没有 `join()`。此时能直接读 `payload` 吗？

> [!question]- 检查计数能证明什么
> **不能**。双方加法都计入了 `completed`，但 `relaxed` 计数没有为普通字符串 `payload` 建立跨线程 `happens-before` 同步。必须等 `acquire` 读到发布的 `true`，或等 `producer.join()` 返回。

**最低通关**：能手推两次 `load + store` 为何漏计数，并指出读取 `payload` 的两条安全路径（`acquire` 命中 `true` `join()` 返回后）。

> [!note]- 🔎 进阶拓展：自旋锁 TTAS 优化与 C++20 `std::atomic_ref<T>`
> - **自旋锁为什么要做 TTAS（Test-and-Test-And-Set）优化？**
>   直接写 `while (flag.test_and_set(acquire))` 时，由于 `test_and_set` 是**写操作**，等待锁的多个 CPU 核心会在总线上疯狂广播缓存行失效（MESI RFO 风暴），拖垮持锁核的运行速度。C++20 起可在循环体内加 `flag.wait(true, std::memory_order_relaxed);`（底层走 `futex` 或轻量休眠），或先用只读 `load(relaxed)` 自旋等待，观测到释放后再发 `test_and_set`。
> - **C++20 `std::atomic_ref<T>`**：如果第三方 C 库传给你一个普通非原子的 `int counter;`，你无法改它的类型声明，可以用 `std::atomic_ref<int> ref(counter); ref.fetch_add(1);` 对现有普通内存施加硬件原子操作。

---

## 本章用到的头文件、库接口与命令参数

> [!note] 重复出现的通用容器、线程与编译参数可查阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]，本节只补充本章新增或容易踩坑的原子接口与编译契约。

### `std::atomic<T>` 与无锁判定

用于将平凡可拷贝类型 `T` 包装为原子对象，并在编译期或运行期确认是否真正使用无锁硬件指令：

```cpp
#include <atomic>
#include <cstdint>
#include <iostream>

struct alignas(8) Packed { int32_t a; int32_t b; }; // 零填充 8B

std::atomic<Packed> p{};
static_assert(std::atomic<Packed>::is_always_lock_free); // 编译期判定（C++17）
std::cout << std::boolalpha << p.is_lock_free() << '\n'; // 运行期探测（C++11）
```

- 头文件与版本：`<atomic>`（`is_lock_free()` 为 C++11，`is_always_lock_free` 为 **C++17**）；`<cstdint>` 定宽整数；`<iostream>` 的 `std::boolalpha` 让布尔值打印为 `true` `false`。
- 关键注意点：`fetch_add` `fetch_or` 原子读改写返回**旧值**。切忌把 `volatile` 当原子变量；大结构体（如 24B）或未开 `-mcx16` 的 16B 结构体常会悄悄退化为 `libatomic` 哈希互斥锁池。

### `compare_exchange_weak` 与 `compare_exchange_strong`

硬件 CAS（比较并交换）原语：若 `*this == expected` 则写入 `desired` 并返回 `true`；否则不修改 `*this`，自动把最新值回写到 `expected` 并返回 `false`：

```cpp
int expected = cnt.load(std::memory_order_relaxed);
while (!cnt.compare_exchange_weak(expected, expected + 1, std::memory_order_relaxed)) {
    // 失败时 expected 已被自动更新为最新值，循环体内严禁再写 expected = cnt.load()
}
```

- 头文件：`<atomic>`（C++11）。
- 选型与易错点：**循环重试用 `weak`**（避免 ARM LL/SC 双重循环），单次判断用 `strong`。自定义 `struct` 必须零填充（如 `alignas(8)` + 定宽整数），否则 `struct { char; int; }` 中的 3B Padding 会导致按位比对永远失败。

### `std::atomic_flag` 与 C++20 `atomic_ref`

`std::atomic_flag` 是 C++ 标准唯一强制保证 100% 无锁的极简标志，适合实现自旋锁 `SpinLock`：

```cpp
#include <atomic>
#include <mutex> // std::lock_guard 可直接托管满足 BasicLockable 的 SpinLock

std::atomic_flag flag{}; // C++20 默认清零；C++17 需写 ATOMIC_FLAG_INIT
while (flag.test_and_set(std::memory_order_acquire)) {}
flag.clear(std::memory_order_release);
```

- 版本差异：`test_and_set` `clear` 为 C++11；默认清零构造及 `wait` `notify_one` 为 **C++20**（C++17 无）。`std::atomic_ref<T>` 也为 **C++20** 新增，可对无法修改声明的普通非原子对象施加临时原子视图。

### 本章编译与运行命令

```bash
mkdir -p ~/cs-lab/con-06 && cd ~/cs-lab/con-06
g++ -std=c++20 -O2 exp1_lock_free_check.cpp -o exp1 && ./exp1
g++ -std=c++20 -O2 -pthread exp2_spinlock.cpp -o exp2 && ./exp2
```

- `-std=c++20`：实验 2 3 使用 `atomic_flag::wait` 与 `std::jthread`；实验 4 的 Windows 对照版本改用 `-std=c++17 -O0 -g -Wall -Wextra -Wpedantic -pthread` 配合 `std::thread`。
- `-pthread`：实验 1 未创建线程可省略，多线程实验必须加上以链接 POSIX 线程库。
- `-mcx16`：x86-64 下启用 16 字节 `cmpxchg16b` 硬件双字 CAS 指令的编译选项（拓展提及）。
- 本章复用的 `std::memory_order_relaxed` `acquire` `release`、`std::this_thread::yield()`、`std::jthread`、`std::lock_guard`、`std::vector`、`std::exception_ptr`、`std::logic_error`、`std::string` 详见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 三、动手实践：分步拆解与可运行实验

我们把本课的三个核心技能拆成 **3 个短小精悍的独立实验**，让你每学完一点就能立刻编译运行看到证据。

### 3.1 实验准备：创建本课工作目录

```bash
mkdir -p ~/cs-lab/con-06 && cd ~/cs-lab/con-06
```

- **命令解释**：创建并进入 `~/cs-lab/con-06` 目录。

---

### 3.2 实验 1：探测不同大小结构体的硬件真无锁边界

本实验对比 `int`（4B）、`Small8B`（8B）与 `Big24B`（24B）在 `std::atomic<T>` 下的 `is_always_lock_free` 编译期属性。

#### 步骤 1：编写 `exp1_lock_free_check.cpp`

将以下代码保存为 `~/cs-lab/con-06/exp1_lock_free_check.cpp`：

```cpp
// 文件名: exp1_lock_free_check.cpp
#include <atomic>
#include <cstdint>
#include <iostream>

// 8 字节紧凑结构体：刚好装进一个 64 位寄存器，硬件单指令 CAS 原生支持
struct alignas(8) Small8B {
    int32_t a;
    int32_t b;
};

// 24 字节超大结构体：超出任何 64 位 CPU 原子指令宽度，必定退化为软件锁
struct Big24B {
    int64_t a;
    int64_t b;
    int64_t c;
};

int main() {
    std::cout << std::boolalpha; // 将布尔值打印为 true / false
    std::cout << "[实验1] atomic<int>     (4B)  is_always_lock_free = "
              << std::atomic<int>::is_always_lock_free << "\n";
    std::cout << "[实验1] atomic<Small8B> (8B)  is_always_lock_free = "
              << std::atomic<Small8B>::is_always_lock_free << "\n";
    std::cout << "[实验1] atomic<Big24B>  (24B) is_always_lock_free = "
              << std::atomic<Big24B>::is_always_lock_free << "\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 1

```bash
g++ -std=c++20 -O2 exp1_lock_free_check.cpp -o exp1 && ./exp1
```

- **参数解释**：`-std=c++20` 启用 C++20（`is_always_lock_free` 是 `constexpr` 静态成员，无需链接外部库即可在编译期求值）。
- **预期输出与关键字段解读**：

```text
[实验1] atomic<int>     (4B)  is_always_lock_free = true
[实验1] atomic<Small8B> (8B)  is_always_lock_free = true
[实验1] atomic<Big24B>  (24B) is_always_lock_free = false
```

- **结论验证**：`Big24B` 打印为 `false`，证明 24 字节结构体在硬件层面**根本无法无锁化**！工程中对自定义结构体用 `std::atomic` 时，务必加上 `static_assert(std::atomic<MyType>::is_always_lock_free);` 防线。

---

### 3.3 实验 2：用 `std::atomic_flag` 手写工业级自旋锁（SpinLock）

`std::atomic_flag` 是 C++ 标准唯一保证在所有平台上 100% 无锁的基础原语。本实验用它的 `test_and_set`（加锁）和 `clear`（解锁）配合 C++20 `wait` 实现一把极简自旋锁，并保护非原子计数器并发自增 40,000 次。

#### 步骤 1：编写 `exp2_spinlock.cpp`

将以下代码保存为 `~/cs-lab/con-06/exp2_spinlock.cpp`：

```cpp
// 文件名: exp2_spinlock.cpp
#include <atomic>
#include <iostream>
#include <mutex>
#include <thread>
#include <vector>

class SpinLock {
public:
    void lock() noexcept {
        // test_and_set 原子地将 flag_ 设为 true 并返回旧值：
        // - 若旧值为 false：说明之前没人持锁，当前线程抢锁成功，跳出 while！
        // - 若旧值为 true：说明锁正被别人占着，调用 C++20 wait(true) 等待其变为 false
        while (flag_.test_and_set(std::memory_order_acquire)) {
            flag_.wait(true, std::memory_order_relaxed);
        }
    }

    void unlock() noexcept {
        // 将 flag_ 重新清零为 false，并用 release 内存序确保临界区修改全部刷出可见
        flag_.clear(std::memory_order_release);
        flag_.notify_one(); // 唤醒正在 flag_.wait() 等待的线程
    }

private:
    std::atomic_flag flag_{}; // C++20 起默认初始化即为 clear (false) 状态
};

int main() {
    SpinLock spin;
    int shared_counter = 0; // 普通非原子变量，全靠 SpinLock 保护

    {
        std::vector<std::jthread> threads;
        for (int t = 0; t < 4; ++t) {
            threads.emplace_back([&] {
                for (int i = 0; i < 10000; ++i) {
                    // SpinLock 满足 BasicLockable 概念，可直接交给 std::lock_guard 自动管理！
                    std::lock_guard lk(spin);
                    ++shared_counter;
                }
            });
        }
    } // 4 个 jthread 自动 join

    std::cout << "[实验2] SpinLock 保护下 4 线程累加结果 = "
              << shared_counter << " (预期 = 40000)\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 2

```bash
g++ -std=c++20 -O2 -pthread exp2_spinlock.cpp -o exp2 && ./exp2
```

- **预期输出**：

```text
[实验2] SpinLock 保护下 4 线程累加结果 = 40000 (预期 = 40000)
```

---

### 3.4 实验 3：`compare_exchange_weak` 标准 CAS 循环求并发最大值

C++20 的 `std::atomic<int>` 虽然内置了 `fetch_add`，但没有内置 `fetch_max`（C++26 才加入）。本实验手写标准 `atomic_fetch_max` CAS 循环，由 4 个线程乱序并发冲击 `40,000` 次更新，验证零锁竞争下的精准更新。

#### 步骤 1：编写 `exp3_cas_fetch_max.cpp`

将以下代码保存为 `~/cs-lab/con-06/exp3_cas_fetch_max.cpp`：

```cpp
// 文件名: exp3_cas_fetch_max.cpp
#include <atomic>
#include <iostream>
#include <thread>
#include <vector>

void atomic_fetch_max(std::atomic<int>& target, int candidate) noexcept {
    // 1. 编译期强制校验真无锁
    static_assert(std::atomic<int>::is_always_lock_free);

    // 2. 循环外只做 1 次 load 初读
    int prev = target.load(std::memory_order_relaxed);

    // 3. 标准 CAS 循环：
    //    - 若 prev >= candidate，说明别人已经写入了更大的数，直接短路退出！
    //    - 若 compare_exchange_weak 失败，硬件自动把 target 最新值写回 prev，循环体保持为空！
    while (prev < candidate &&
           !target.compare_exchange_weak(prev, candidate,
                                         std::memory_order_relaxed)) {
        // 空循环体：严禁在此处写 prev = target.load()！
    }
}

int main() {
    std::atomic<int> global_max{0};
    {
        std::vector<std::jthread> workers;
        for (int t = 0; t < 4; ++t) {
            workers.emplace_back([t, &global_max] {
                for (int i = 1; i <= 10000; ++i) {
                    int val = t * 10000 + i; // 线程 0..3 分别冲击 1..10000 至 30001..40000
                    atomic_fetch_max(global_max, val);
                }
            });
        }
    }
    std::cout << "[实验3] 4 线程无锁 CAS 并发更新后 global_max = "
              << global_max.load() << " (预期 = 40000)\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 3

```bash
g++ -std=c++20 -O2 -pthread exp3_cas_fetch_max.cpp -o exp3 && ./exp3
```

- **预期输出**：

```text
[实验3] 4 线程无锁 CAS 并发更新后 global_max = 40000 (预期 = 40000)
```

---

### 3.5 实验 4（C++17 对照短例）：`relaxed` 计数 + `release/acquire` 一次性发布与 `join()` 回退

实验 1–3 中的 `atomic_flag::wait` 和 `std::jthread` 属于 **C++20 特性**。下面这段 **C++17 主线代码**使用 `std::thread`，演示：`completed` 仅计数用 `relaxed`，`ready` 负责发布普通 `payload` 与 `producer_error` 用 `release` `acquire`，配合有界探测（`yield()` 仅提示调度、不建立同步）与 `join()` 双路径兜底。注意 **`if (observed && !producer_error)` 的短路顺序绝不能对调**，否则会在同步未建立时先读普通错误槽。

```cpp
// C++17：原子计数不负责发布；release/acquire 发布一次不可变数据。
#include <atomic>
#include <exception>
#include <iostream>
#include <stdexcept>
#include <string>
#include <thread>

int main() {
    try {
        std::atomic<int> completed{0};
        std::atomic<bool> ready{false};
        std::string payload; // 普通对象，只有发布前写一次，之后只读。
        std::exception_ptr producer_error;
        std::thread producer([&] {
            try {
                payload = "published"; // 分配失败也会走下面的发布出口。
                for (int i = 0; i < 1000; ++i)
                    completed.fetch_add(1, std::memory_order_relaxed);
            } catch (...) {
                producer_error = std::current_exception();
            }
            ready.store(true, std::memory_order_release); // 成功或错误二选一地发布。
        });
        // 主线程同时做自己的有限工作，fetch_add 是一次读改写操作。
        for (int i = 0; i < 1000; ++i)
            completed.fetch_add(1, std::memory_order_relaxed);
        // 有界探测演示 acquire；不以无休止忙等代替条件变量队列。
        bool observed = false;
        for (int i = 0; i < 1000 && !observed; ++i) {
            observed = ready.load(std::memory_order_acquire);
            if (!observed) std::this_thread::yield(); // 提示调度，不建立同步关系。
        }
        bool payload_ok = false;
        if (observed && !producer_error) {
            // acquire 确实读到 release 写入的 true 后，才能在 join 前读 payload。
            payload_ok = payload == "published";
        }
        producer.join(); // 没探测到也有明确收尾；不是假定 1000 次后一定已发布。
        if (producer_error) std::rethrow_exception(producer_error);
        if (!observed) payload_ok = payload == "published"; // 此路径由 join 同步。
        const int count = completed.load(std::memory_order_relaxed);
        if (!payload_ok || count != 2000) throw std::logic_error("publication failed");
        // 不输出 observed，避免把调度差异变成不稳定的验收结果。
        std::cout << "count=" << count << " payload=" << payload << '\n';
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

**预期输出**（退出码 `0`）：`count=2000 payload=published`

| 阶段 代码位置 | `completed` | `ready` | `payload` `producer_error` 可见性 | 同步依据 |
| :--- | :--- | :--- | :--- | :--- |
| `producer` 写 `payload` 并累加 | 双方交错累加 | `false` | 仅 `producer` 访问，主线程不碰 | 发布尚未发生 |
| `ready.store(true, release)` | 主线程可能仍在累加 | `true` | 成功写 `payload`，失败写 `producer_error` | 发布合同为“生产结束，可读值或错” |
| 主线程 `acquire` 读到 `true` | 成功时 `2000`，失败时 `1000` | `true` | 可在 `join()` 前读错误槽与 `payload` | `release` 与观测到 `true` 的 `acquire` 同步 |
| 1000 次探测均读到 `false` | 视调度而定 | `false` `true` | **严禁**在 `join()` 前读 `payload` 或错误槽 | 读到 `false` 不建立同步 |
| `producer.join()` 返回后 | 成功 `2000`，失败 `1000` | `true` | 两路径合流，重抛错误或校验 `payload` | 线程完成同步（`join`） |

> [!note] 验证与硬件内存模型边界说明
> - **本机 Windows 已验证（C++17）**：`g++ (GCC) 13.1.0` 使用 `-std=c++17 -O0 -g -Wall -Wextra -Wpedantic -pthread` 编译运行通过（退出码 `0`）。
> - **验证范围**：探测命中时机由调度决定，单次运行不保证覆盖两条分支；未注入分配失败，也未在弱内存硬件（如 ARM）实测。**切忌因为 x86-64 强内存模型下把 `ready` 误改成 `relaxed` 仍恰好输出正确，就误以为替换安全。**

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：把 C/C++ 的 `volatile` 当成原子变量，或在 CAS 循环体内画蛇添足再次 `load()`

- **原因分析**：
  1. 在 C++ 中，`volatile` 的唯一作用是告诉编译器“不要把该变量的读写优化到寄存器里（用于映射硬件 MMIO 地址）”，它**既不保证读写原子性，也不提供任何多核 CPU 内存屏障**（与 Java 的 `volatile` 完全是两码事）！
  2. `compare_exchange_weak(prev, desired)` 失败时已经由 CPU 指令顺带把最新值写进了 `prev`，如果在循环体内再写一句 `prev = target.load()`，不仅白白多发一次内存读指令，还可能覆盖掉刚刚拿到的硬件快照。

```cpp
// ❌ 错误写法：用 volatile 充当并发计数器 + CAS 循环体内多余 load()
volatile int bad_cnt = 0; // ❌ 多核并发 ++bad_cnt 必定丢失计数（Data Race UB）

void cas_add_bad(std::atomic<int>& x, int delta) {
    int prev = x.load();
    while (!x.compare_exchange_weak(prev, prev + delta)) {
        prev = x.load(); // ❌ 画蛇添足！CAS 返回 false 时已经自动把最新 x 写进 prev 了！
    }
}

// ✅ 正确写法：使用 std::atomic + 保持 CAS 循环体为空
std::atomic<int> good_cnt{0};

void cas_add_good(std::atomic<int>& x, int delta) {
    int prev = x.load(std::memory_order_relaxed);
    while (!x.compare_exchange_weak(prev, prev + delta, std::memory_order_relaxed)) {
        // ✅ 循环体留空，直接复用硬件自动回写的 prev 重新计算 prev + delta
    }
}
```

### 4.2 踩坑 2：对含有未初始化填充字节（Padding Bytes）的结构体做 CAS，或并发写相邻位域

- **原因分析**：
  1. `std::atomic<MyStruct>::compare_exchange` 在底层是按**整个结构体的原始字节（如同 `memcmp`）**逐位比对的，而不是调用你的 `operator==`！如果 `struct { char tag; int val; }` 中间有 3 个字节的对齐填充空隙（Padding）残留着栈上随机垃圾值，硬件按位比对会认为值不相等，导致 **CAS 永远失败陷入死循环**！
  2. 相邻非零位域共享同一个内存位置，多线程分别写不同位域依然是未定义行为（UB）。

```cpp
// ❌ 错误写法：含 3 字节未清零 Padding 的结构体 + 并发写相邻位域
struct BadHeader {
    char tag; // 1B，后面跟着 3B 随机垃圾 Padding！栈上构造两个相同逻辑值的对象 CAS 会无限失败
    int  ver; // 4B
};
struct BadFlags {
    uint32_t rx_active : 1; // ❌ 与 tx_active 同属一个内存位置，双线程并发写即 UB！
    uint32_t tx_active : 1;
};

// ✅ 正确写法：消除 Padding 并显式对齐（或 C++20 起依赖编译器零填充） + 位域改用原子位掩码
struct alignas(8) GoodHeader {
    uint32_t tag{0}; // 4B + 4B = 8B，严丝合缝零 Padding，直接映射单条 64 位 CAS 指令
    uint32_t ver{0};
};
static_assert(std::atomic<GoodHeader>::is_always_lock_free);

struct GoodFlags {
    std::atomic<uint32_t> mask{0}; // ✅ 用 fetch_or(1u << 0) 和 fetch_or(1u << 1) 并发安全置位
};
```

---

## 五、自测与面试追问

1. **CAS 自动回写**：已知 `std::atomic<int> a{10}; int exp = 5; bool ok = a.compare_exchange_strong(exp, 20);`，执行完这行代码后，`ok`、`a.load()` 和 `exp` 的值分别是多少？
2. **`weak` vs `strong` 底层机制**：为什么 `compare_exchange_weak` 在 `a == exp` 时也可能返回 `false`？既然 `strong` 不会虚假失败，为什么我们在 `while` 循环里反而优先用 `weak`？
3. **无锁判定双接口**：`std::atomic<T>::is_always_lock_free` 和成员函数 `obj.is_lock_free()` 有什么区别？什么情况下前者是 `false` 而后者是 `true`？

> [!tip]- 💡 点击查看解析
> 1. **执行结果**：
>    `ok == false`，`a.load() == 10`，**`exp == 10`**。
>    因为比较阶段发现 `a` 的当前值（`10`）不等于 `exp`（`5`），CAS 失败不写入 `20`，并把 `a` 的当前真实值 `10` 自动回写覆盖到引用参数 `exp` 中。
> 2. **LL/SC 虚假失败与循环选型**：
>    - 在 ARM64（未开 LSE 时）、PowerPC、RISC-V 等采用 **LL/SC（Load-Linked Store-Conditional）** 指令对的 CPU 上，原子更新分两步：先加载并标记独占缓存行，再条件写入。若两步之间发生上下文切换或同一缓存行其他地址被写入，独占标记丢失，硬件就会放弃写入返回 `false`（即虚假失败）。
>    - `strong` 为了保证不虚假失败，在底层指令展开时自己内置了一个小重试循环；而我们的 CAS 更新逻辑本来就在外层套了 `while` 循环，直接用 `weak` 可以把两层循环合二为一，在 ARM 架构上生成更紧凑高效的机器码。
> 3. **编译期静态保证 vs 运行期 CPU 特性探测**：
>    - `is_always_lock_free` 是 C++17 引入的**编译期静态常量（`constexpr`）**，只有当目标架构下的**所有** CPU 型号都保证对该类型无锁时才为 `true`。
>    - `obj.is_lock_free()` 是**运行期成员函数**。最典型的例子是 x86-64 上的 16 字节结构体 `std::atomic<__int128>`：因为极早期 64 位 CPU 不支持 `cmpxchg16b` 指令，编译期在不加 `-mcx16` 时不敢打包票（`is_always_lock_free == false`），但程序跑在现代 CPU 上时，运行期库通过 `CPUID` 探测到支持 `cx16`，`obj.is_lock_free()` 就会返回 `true`。

---

## 六、本课通关打卡

- [ ] 能用 C++ 内存位置（Memory Location）定义解释为什么多线程同时写相邻非零位域属于未定义行为（UB）
- [ ] 能不看资料手写出带短路条件、循环体为空、使用 `compare_exchange_weak` 的 `atomic_fetch_max` 函数
- [ ] 已在 `~/cs-lab/con-06` 独立编译并跑通 `exp1`（无锁探测）、`exp2`（`atomic_flag` 自旋锁）、`exp3`（CAS 并发最大值）三个实验

## 巩固自测与动手改写

本节检查题均为教学自编，依据来自 C++17 工作草案 N4659（32.4 `atomics.order`、32.5 lock-free 属性、33.3.2 `join` 同步）。先独立作答，再展开核对。

### CON-06-Q01 · 新学

> [!question] 检查 1/6
> `std::atomic` 的 `load()` 加 `store()` 为什么不能替代 `fetch_add()`？

> [!tip]- 回答后核对
> 两个线程可以各自原子地读到同一个旧值，再各自原子地写同一个新值，逻辑上漏计一次；单次访问原子不意味着整个序列原子。`fetch_add()` 是一个不可分割的读改写操作，能保留每次增量，但仍不自动维护多个字段共同的不变量。

- [ ] 能独立回答，并说明适用边界。

### CON-06-Q02 · 新学

> [!question] 检查 2/6
> 为什么实验 4 中 `completed` 用 `relaxed`，而 `ready` 用 `release` `acquire`？

> [!tip]- 回答后核对
> `completed` 只统计独立增量，不为别的对象交接提供同步，所以 `relaxed` 的原子读改写足够；最终读取还发生在工作线程 `join()` 后。`ready` 要发布普通 `payload` 与错误槽，消费者在 `join()` 前读取它们必须通过观察该 `release` 的 `acquire` 建立同步关系，不能只靠标志原子性。

- [ ] 能独立回答，并说明适用边界。

### CON-06-Q03 · 巩固

> [!question] 检查 3/6
> 请完整说明 `payload` 的写入怎样先于 `join()` 前的读取。

> [!tip]- 回答后核对
> 生产者写 `payload`，顺序先于 `ready` 的 `release store`；主线程的 `acquire load` 确实读取该次 `store` 的 `true`，`release` 与 `acquire` 同步；主线程随后读取 `payload`，由传递关系建立 `happens-before`。读到 `false` 不满足这条链，生产者发布后继续写也会破坏一次交接协议。

- [ ] 能独立回答，并说明适用边界。

### CON-06-Q04 · 新学

> [!question] 检查 4/6
> 1000 次探测都没看到 `true` 时为什么仍正确？`std::this_thread::yield()` 起什么作用？

> [!tip]- 回答后核对
> 探测有界但不承诺调度时机，未观察到就不能在 `join()` 前读 `payload` 或错误槽；代码直接 `join()`，之后由线程完成同步读取。`yield()` 只是调度提示，不建立内存同步，不保证另一线程执行，不能替代 `acquire`、条件变量或 `join()`。

- [ ] 能独立回答，并说明适用边界。

### CON-06-Q05 · 复习

> [!question] 检查 5/6
> 生产者构造字符串失败后为什么也发布 `ready = true`？这会不会误报成功？

> [!tip]- 回答后核对
> `ready` 的合同是“生产阶段结束，可以检查值或错误”，不是无条件成功。`catch` 先写 `producer_error`，再 `release`；观察到的 `acquire` 同时发布错误槽，主线程先检查错误，错误路径最终在 `join()` 后重抛，不把未构造成功的字符串算业务成功。

- [ ] 能独立回答，并说明适用边界。

### CON-06-Q06 · 巩固

> [!question] 检查 6/6
> `std::atomic` 是否必然 `lock-free`？`seq_cst` 或 `volatile` 能否让双字段账本（`count_`、`total_`）自动一致？

> [!tip]- 回答后核对
> `std::atomic` 的具体 `lock-free` 性质依赖类型和实现，不能凭名字判断速度。`seq_cst` 提供较强的原子操作顺序，但不把跨字段更新变成事务；`volatile` 不提供这里所需的线程同步。需要一致账本快照时仍应把相关访问放在同一互斥锁内或设计完整不可变发布协议。

- [ ] 能独立回答，并说明适用边界。

### CON-06-EX · 动手改写练习

基于上文**实验 4（C++17 `relaxed` 计数 + `release/acquire` 发布示例）**的代码进行改写：

> [!question] 一个练习
> 增加普通 `int version = 0;`，在发布前写 `7`；消费者仅在观察到 `true` 或 `join()` 后同时验证 `version` 与 `payload`，并解释不能把 `ready` 的 `acquire` 改成 `relaxed`。

> [!hint]- 卡住时先看提示
> 思路：让生产者先写普通变量 `payload` 与 `version`，再用 `release` 写 `ready = true`；消费者用 `acquire` 读到 `ready == true` 后再读取 `version` 和 `payload`。想清楚改成 `relaxed` 会失去什么同步保证。

> [!tip]- 参考方法与验收
> 在 `main` 中定义 `int version = 0;`，生产者在 `payload` 成功赋值后、`ready.store(true, std::memory_order_release)` 之前执行 `version = 7;`；在 `observed && !producer_error` 的分支里比较字符串与 `version == 7`，未观察到的分支在 `join()` 后做相同比较。所有检查发生在交接后且生产者不再修改。异常路径仍先检查错误；`relaxed` 标志不能为普通 `version` 和 `payload` 建立跨线程 `happens-before`，不能拿本机恰好正常的输出证明替换安全。

### 自测记录

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| CON-06-Q01 |  |  |  |
| CON-06-Q02 |  |  |  |
| CON-06-Q03 |  |  |  |
| CON-06-Q04 |  |  |  |
| CON-06-Q05 |  |  |  |
| CON-06-Q06 |  |  |  |
| CON-06-EX |  |  |  |

0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] C++ 内存模型中“数据竞争（Data Race）”的严格定义是什么？后果是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：两个或以上线程并发访问同一个内存位置，且至少有一个是写操作、至少有一个不是原子操作且彼此没有同步顺序关系（Happens-Before），即构成数据竞争；在 C++ 中后果是**未定义行为（UB）**。
> - **原理解释**：未定义行为意味着不仅结果可能算错，编译器还可能基于“程序不存在数据竞争”的假设做激进优化（如把循环内的非原子变量读提到循环外），在 x86 上看似碰巧能跑的代码换到 ARM 或开启 `-O2` 就可能彻底死循环或崩溃。消除数据竞争的方法就是用互斥量（`<mutex>`）或原子操作（`<atomic>`）建立明确的同步关系。
> - **常见误区**：以为对一个 `bool` 或 `int` 的普通读写“在 CPU 上是一条指令所以不会撕裂，不算数据竞争”；C++ 语言标准层面不管底层指令宽度，未同步的并发读写就是 UB。

### 2. [易混辨析] `volatile` 和 `std::atomic<T>` 有什么本质区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`volatile` 只是告诉编译器不要把该变量缓存在寄存器里或删掉读写（用于硬件寄存器、MMIO 或信号处理），**不提供**原子性、线程可见性和防重排保证；多线程同步必须用 `std::atomic<T>`（`<atomic>`，C++11）。
> - **原理解释**：`volatile int cnt = 0; cnt++;` 在多线程下依然会丢更新（读 改 写三步不是原子的），且 CPU 和编译器仍可能把 `volatile` 读写与周围的普通变量读写重排。只有 `std::atomic<T>` 才保证单次操作不可分割，并在默认 `memory_order_seq_cst` 下提供跨线程的内存序约束（底层按平台生成锁指令或内存屏障）。
> - **常见误区**：受早年 Java 或 C# 教材影响，把 C++ 的 `volatile` 当成跨线程可见的标志位修饰符来用。

### 3. [易混辨析] 原子变量 `a = a + 1` 和 `++a`（或 `a.fetch_add(1)`）是一样的吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**不一样**。`++a` 和 `a.fetch_add(1)` 是单条原子的读-改-写（RMW）操作；而 `a = a + 1` 被拆成“先原子读、再算加法、最后原子写”三步，多线程下会丢失自增。
> - **原理解释**：假设初始 `a == 0`，两个线程同时执行 `a = a + 1`：双方可能都读到 `0`，各自算出 `1`，再分别写回 `1`，最终结果是 `1` 而不是 `2`。而 `fetch_add(1)`（以及重载的 `operator++` `operator+=`）在 x86 上通常编译为带 `lock` 前缀的原子指令（如 `lock xadd`），保证两次自增一定得到 `2`。
> - **常见误区**：以为只要变量声明成了 `std::atomic<int>`，包含它的任意表达式就自动变成了整体原子事务。

### 4. [基础必答] 什么样的类型 `T` 可以放进 `std::atomic<T>`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`T` 必须是**可平凡复制（Trivially Copyable）**的类型，且不能包含自定义的拷贝 移动 赋值或析构函数等复杂语义（如 `std::string` `std::vector` 不能直接放进 `std::atomic`）。
> - **原理解释**：因为 `std::atomic<T>` 需要按位比较和拷贝对象表示（如 `memcpy` `memcmp` 或硬件 CAS 指令），像包含堆指针管理的类无法安全地只靠按字节替换完成拷贝。需要注意：就算结构体满足 trivially copyable，如果其大小超过硬件原生支持的原子宽度（如超过 8 字节或 16 字节），`std::atomic<T>` 仍然能编译通过，但标准库底层可能会静默退化为**内部哈希锁表**保护（可用 `is_lock_free()` 检测）。
> - **常见误区**：以为 `std::atomic<BigStruct>` 一定无锁；很多时候它只是“编译过了”，性能却比显式 `std::mutex` 更差。

### 5. [机制追问] “阻塞（Blocking）”“无锁（Lock-Free）”“无等待（Wait-Free）”三者是什么关系？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：它们描述的是多线程并发进度保证（Progress Guarantee）：无等待强于无锁，无锁强于阻塞。
> - **原理解释**：**阻塞**（如互斥锁）下如果持锁线程被操作系统挂起，其他线程可能都无法推进。**无锁（Lock-Free）**保证只要有线程持续运行，整个系统在有限步内**至少有一个线程**能取得进展（如典型的 CAS 循环，单个线程可能反复重试但全局必有推进）。**无等待（Wait-Free）**更严格，保证**每一个线程**都能在有限步内完成自己的操作，不会饿死（例如 `fetch_add` 在支持硬件原子加的平台上）。
> - **常见误区**：把“代码里没写 `std::mutex`”等同于无锁；如果手写一个 `while (flag.exchange(true))` 自旋锁，虽然没用 `mutex`，但它本质上仍是**阻塞**的（持锁者挂起则全员卡死）。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-05_future_promise_packaged_task与并发超时]]
- **下一课**：[[CON-07_六大内存序与Happens-Before同步图解]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

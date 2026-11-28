---
id: CPP-25
title: 内存对齐、alignas、结构体填充与伪共享
aliases:
  - CPP-25
  - 内存对齐
  - alignas
  - 结构体填充
  - 伪共享
  - False Sharing
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《CS:APP (3rd)》Ch.3.9.3, Ch.6"
  - "《C++ Concurrency in Action (2nd)》Ch.8.2.3"
  - "《C++ Primer (5th)》Ch.19"
prerequisites:
  - "[[CPP-24_new_delete_placement_new与malloc区别]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - alignment
  - padding
  - false-sharing
  - cache-line
  - interview-high-freq
---

# CPP-25：内存对齐、alignas、结构体填充与伪共享

> [!abstract] 🧭 本课定位
> 学完本课后，你能徒手算出任意含嵌套字段结构体的 `sizeof` 与偏移量、通过字段重排省下 30%+ 内存，并能用 `alignas(64)` 精准消除多核并发下的伪共享（False Sharing）性能暴跌。
> - **上一课**：[[CPP-24_new_delete_placement_new与malloc区别]] ｜ **下一课**：[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]
> - **跨学科联动**：[[CSAPP-06_Cache_Line组相联映射与局部性优化]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在人类眼里，内存像一条连续平滑的字节长河；但在 CPU 硬件眼里，内存是一块块按固定宽度切分好的格子。CPU 从来不是按“1 字节”零售读写，而是按 **4/8 字节字长** 和 **64 字节缓存行（Cache Line）** 整箱批发。

- **单核视角（为什么编译器要插填充字节 Padding）**：如果一个 8 字节的 `double` 没有从 8 的倍数地址开始，而是横跨在 `0x04..0x0B` 两个 8 字节内存块之间，CPU 必须发起两次总线读取再做移位拼装；部分嵌入式或 ARM 平台甚至直接触发硬件 `SIGBUS` 崩溃。因此编译器宁愿插入空白填充字节，也要保证每个成员站在自然边界上。
- **多核视角（为什么无锁代码会越并发越慢）**：现代 CPU 多核之间通过 MESI 协议维护 L1 缓存一致性，而同步的最小粒度不是 1 个变量，而是一整条 **64 字节 Cache Line**。如果线程 1 只写 `a`、线程 2 只写 `b`，只要 `a` 和 `b` 挤在同一个 64 字节块里，两个核心的 L1 缓存就会像抢同一张办公桌一样反复把对方整条缓存行踢废，性能暴跌 5 倍以上。

> [!summary] ⚡ 核心结论
> 1. **结构体对齐两条铁律**：① 每个成员的起始偏移必须是其自身对齐值 `alignof(member)` 的整数倍；② 结构体总大小 `sizeof(S)` 必须是所有成员最大对齐值 `alignof(S)` 的整数倍。
> 2. **字段降序排列省空间**：按对齐值从大到小声明成员（`double`/指针 $\rightarrow$ `int` $\rightarrow$ `char`），可以消灭中间空洞（如 `24B` 缩为 `16B`），提高缓存行密度。
> 3. **伪共享本质**：多线程并发修改同一条 **64B Cache Line** 内的不同独立变量，没有数据竞争（结果全对），但会触发跨核缓存行乒乓失效（Cache Ping-Pong）。
> 4. **精准隔离热点写字段**：仅对多核高频修改的共享热点（如无锁队列 `head_`/`tail_`、分片计数器）加 `alignas(64)`，切忌给普通业务结构体盲目加 `alignas(64)` 导致体积暴涨。

---

## 二、核心原理分步讲透

### 2.1 结构体对齐两条铁律与手算实战

记住这两条放之四海而皆准的编译期规则，任何结构体大小都能 10 秒心算出来：

1. **成员起始偏移规则**：第 $i$ 个成员的起始偏移量，必须大于等于前一个成员的结束位置，且**必须是 `alignof(成员类型)` 的最小整数倍**；不够就往前垫空白字节（内部填充）。
2. **整体尾对齐规则**：结构体的对齐值 `alignof(S)` 等于所有成员对齐值的最大值（若加了 `alignas(N)` 则取更大者）；总大小 `sizeof(S)` 必须是 `alignof(S)` 的整数倍（不足就在末尾补齐尾填充，确保结构体数组 `S arr[2]` 的第二个元素也同样对齐）。

来看字段顺序改变带来的巨大差距：

```mermaid
flowchart TD
    subgraph Bad["BadOrder (char c, double d, int i) — sizeof = 24B, 浪费 11B 填充"]
        direction LR
        B1["0x00..0x00: char c (1B)"] --> B2["0x01..0x07: 内部填充 (7B)"]
        B2 --> B3["0x08..0x0F: double d (8B)"]
        B3 --> B4["0x10..0x13: int i (4B)"]
        B4 --> B5["0x14..0x17: 尾部填充 (4B)"]
    end
    subgraph Good["GoodOrder (double d, int i, char c) — sizeof = 16B, 节省 33% 内存"]
        direction LR
        G1["0x00..0x07: double d (8B)"] --> G2["0x08..0x0B: int i (4B)"]
        G2 --> G3["0x0C..0x0C: char c (1B)"]
        G3 --> G4["0x0D..0x0F: 尾部填充 (3B)"]
    end
```

| 结构体 | 字节偏移范围 | 占用字节 | 字段 / 填充内容 | 对齐规则依据 |
| :--- | :---: | :---: | :--- | :--- |
| **`BadOrder` (`24B`)** | `0x00` | 1 B | `char c` | `alignof(char) = 1` |
| | `0x01..0x07` | 7 B | *内部填充 (Padding)* | 为 `double d` 推进到 8 的倍数偏移 |
| | `0x08..0x0F` | 8 B | `double d` | `alignof(double) = 8` |
| | `0x10..0x13` | 4 B | `int i` | `alignof(int) = 4` |
| | `0x14..0x17` | 4 B | *尾部填充 (Tail Pad)* | 总大小圆整为 `alignof(BadOrder) = 8` 的倍数 |
| **`GoodOrder` (`16B`)** | `0x00..0x07` | 8 B | `double d` | `alignof(double) = 8` |
| | `0x08..0x0B` | 4 B | `int i` | `alignof(int) = 4`（`0x08` 天然对齐，零空洞） |
| | `0x0C` | 1 B | `char c` | `alignof(char) = 1` |
| | `0x0D..0x0F` | 3 B | *尾部填充 (Tail Pad)* | 总大小圆整为 `alignof(GoodOrder) = 8` 的倍数 |

#### 常见面试陷阱：嵌套结构体怎么算对齐？

```cpp
struct Inner { int x; double y; }; // x@0(4B) + 4B pad + y@8(8B) -> sizeof=16, alignof=8
struct Outer { char c; Inner in; short tail; };
```

很多同学会误以为 `in` 的大小是 16 就按 16 对齐，这是错的！**嵌套结构体成员按 `alignof(Inner)` 对齐（即 8），而不是 `sizeof(Inner)`（16）**：

- `c` 占 `0x00`（1 字节）；`in` 要求按 `alignof(Inner) == 8` 对齐，因此 `0x01..0x07` 补 7 字节，`in` 落在 `0x08..0x17`（16 字节）。
- `tail`（2 字节，`alignof == 2`）紧跟在 `0x18..0x19`，当前总长 26 字节。
- `alignof(Outer) = max(1, 8, 2) = 8`，26 向上圆整到 8 的倍数是 **32 字节**，因此 `sizeof(Outer) == 32`。

底层手写内存池时，如何用 $O(1)$ 位运算把任意大小 `sz` 向上圆整到 2 的幂 `align` 的倍数？记住这个公式：

```cpp
std::size_t aligned_size = (sz + align - 1) & ~(align - 1);
```

以 `sz = 9, align = 8` 为例：`9 + 7 = 16 (0b10000)`，`~(8 - 1) = ~0b00111 = ...11000`，按位与清掉低 3 位零头后精确得到 `16`。

### 2.2 多核伪共享（False Sharing）的 MESI 乒乓风暴

假设结构体 `TightCounters` 里挨着放了两个 8 字节原子计数器 `a` 和 `b`。在代码逻辑上，线程 1 只碰 `a`，线程 2 只碰 `b`，两者没有任何共享变量和数据竞争。

但在物理内存中，`a` 位于偏移 `0x00`，`b` 位于偏移 `0x08`，它们**共同落在了同一条 64 字节的 Cache Line #1 里**：

```mermaid
flowchart TD
    A["Core 0 修改 counters.a (位于 Cache Line #1)"] --> B["MESI: Core 0 发 RFO 抢占 Cache Line #1 为 M 态"]
    B --> C["Core 1 的整条 Cache Line #1 被迫标记为 Invalid!"]
    C --> D["Core 1 修改同缓存行内的 counters.b"]
    D --> E["Core 1 发生 L1 Cache Miss, 发 RFO 抢回整条 Line #1"]
    E --> F["Core 0 的 Line #1 被刷回并标记为 Invalid!"]
    F -.->|"高频循环 -> 缓存行在多核 L1 间剧烈乒乓, 性能暴跌 5~10x!"| A
```

只要给 `a` 和 `b` 分别加上 `alignas(64)`，编译器就会把 `b` 强制推到偏移 `0x40`（第 64 字节），让两个变量各自独占一条完整的 64 字节缓存行，两个 CPU 核心从此各干各的、互不失效。

### 2.3 现代 C++ 对齐工具箱与 `[[no_unique_address]]`

| 工具 / 关键字 | 引入标准 | 核心作用 | 使用边界与注意事项 |
| :--- | :---: | :--- | :--- |
| `alignof(T)` | C++11 | 编译期查询类型对齐字节数 | 结果必为 2 的正整数次幂 |
| `alignas(N)` | C++11 | 强制**增大**变量或类型的最小对齐值 | 只能增大，不能强行改小到低于自然对齐 |
| `offsetof(S, m)` | C/C++ | 编译期查询成员 `m` 相对结构体首地址的字节偏移 | 配合 `static_assert` 在编译期锁死缓存行隔离 |
| `#pragma pack(1)` | 编译器扩展 | 取消填充，按 1 字节紧凑排列 | 极易触发未对齐惩罚；仅限网络协议收包后立刻 `memcpy` 拆包 |
| `std::hardware_destructive_interference_size` | C++17 | 获取防伪共享的建议隔离字节数 | x86-64 通常为 64；跨编译器 ABI 稳定场景常直接写 `64` |
| `[[no_unique_address]]` | C++20 | 允许空成员（如无状态策略/删除器）占 **0 字节** | 取代繁琐的空基类优化（EBO），是下一课智能指针零开销的关键 |

> 补充说明：在 C++ 里，一个没有任何成员变量的空结构体 `struct Empty {};`，其 `sizeof(Empty)` 等于 **1**（为了保证 `Empty arr[2]` 两个元素地址不同）。但如果把它作为成员并加上 `[[no_unique_address]]`，编译器就可以把它压缩到 **0 字节**，不占任何空间。

> [!note]- 🔎 进阶拓展：过对齐堆分配、std::align 与 AoS vs SoA
> - **C++17 原生支持过对齐（Over-aligned）堆分配**：在 C++11/14 时代，`new` 默认只保证 `max_align_t`（通常 16B）对齐，堆上 `new Aligned64` 并不可靠；C++17 起编译器会自动调用 `operator new(size, std::align_val_t{64})`，确保栈上与堆上 `alignas(64)` 全部严格对齐。
> - **手写内存池游标对齐 `std::align`**：`<memory>` 中的 `std::align(align, size, ptr, space)` 可以自动把游标指针 `ptr` 往前推进到满足 `align` 对齐的位置并扣减剩余容量 `space`。
> - **AoS vs SoA 缓存局部性**：如果粒子系统每次遍历只读取坐标 `x`，把 `std::vector<Particle>`（AoS，结构体数组）重构为 `struct Particles { std::vector<float> x, y, z; };`（SoA，数组结构体），能让一条 64 字节缓存行装满 16 个连续 `float x`，直接解锁 AVX2/AVX-512 SIMD 向量化。
> - **`std::assume_aligned<64>(ptr)`（C++20）**：向编译器承诺某指针满足 64 字节对齐，消除自动向量化循环前后的边界对齐检查分支。

---

## 三、动手实践：分步拆解与可运行实验

下面拆成 **2 个独立代码实验 + 1 个 Linux `perf` 硬件指标验证**，把“静态布局计算”和“动态并发压测”彻底分开。

### 步骤 1：创建实验目录并进入

**这一步干什么**：建立独立实验目录 `~/cs-lab/cpp-25` 并切换工作目录。

```bash
mkdir -p ~/cs-lab/cpp-25 && cd ~/cs-lab/cpp-25
```

- `mkdir -p`：递归创建缺失父目录，目录已存在时不报错。
- `&&`：确保创建成功后立刻进入该目录。
- **预期输出**：无错误输出，当前路径变为 `~/cs-lab/cpp-25`。

---

### 实验 1：用 `sizeof`、`offsetof` 与 `static_assert` 透视内存布局

在当前目录创建 `exp1_layout.cpp`（26 行），专门在编译期和运行期验证字段重排、嵌套对齐以及 `alignas(64)` 隔离偏移：

```cpp
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <iostream>

struct BadOrder  { char c; double d; int i; };
struct GoodOrder { double d; int i; char c; };
struct Inner     { int x; double y; };
struct Outer     { char c; Inner in; short tail; };

struct AlignedCounters {
    alignas(64) std::atomic<std::uint64_t> a{0}; // 强制 64B 边界
    alignas(64) std::atomic<std::uint64_t> b{0}; // 被推到偏移 64 字节处
};
static_assert(offsetof(AlignedCounters, b) >= 64, "a and b must be cache-isolated!");

int main() {
    std::cout << "BadOrder : size=" << sizeof(BadOrder)  << ", align=" << alignof(BadOrder)  << "\n";
    std::cout << "GoodOrder: size=" << sizeof(GoodOrder) << ", align=" << alignof(GoodOrder) << "\n";
    std::cout << "Outer    : size=" << sizeof(Outer)
              << ", offset(in)=" << offsetof(Outer, in)
              << ", offset(tail)=" << offsetof(Outer, tail) << "\n";
    std::cout << "Aligned  : size=" << sizeof(AlignedCounters)
              << ", offset(b)=" << offsetof(AlignedCounters, b) << "\n";
    return 0;
}
```

#### 步骤 2：编译实验 1 源码

**这一步干什么**：用 `g++` 编译 `exp1_layout.cpp`，同时触发第 15 行的编译期静态断言检查。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_layout.cpp -o exp1_layout
```

- `-std=c++20`：启用 C++20 标准。
- `-O2`：开启二级优化。
- `-Wall -Wextra`：开启常见及严格编译警告（检查是否有潜在未对齐或截断风险）。
- `-o exp1_layout`：指定输出可执行文件名为 `exp1_layout`。
- **预期输出**：无警告无报错（`static_assert` 编译期已通过验证）。

#### 步骤 3：运行实验 1 并核对偏移数值

**这一步干什么**：运行 `exp1_layout`，用真实数字印证前面手算的全部结论。

```bash
./exp1_layout
```

- **预期输出与关键字段解读**：

```text
BadOrder : size=24, align=8
GoodOrder: size=16, align=8
Outer    : size=32, offset(in)=8, offset(tail)=24
Aligned  : size=128, offset(b)=64
```

- `BadOrder` 24 字节 vs `GoodOrder` 16 字节：仅仅调换字段声明顺序就省下 33% 内存。
- `Outer` 中 `offset(in)=8`：证实嵌套结构体按 `alignof(Inner)=8` 对齐，而非 `sizeof(Inner)=16`。
- `Aligned` 总大小 128 字节且 `offset(b)=64`：两个计数器彻底坐落在两条独立的 64 字节缓存行中。

---

### 实验 2：并发压测复现“伪共享” 5 倍性能暴跌

在当前目录创建 `exp2_false_sharing.cpp`（36 行），用两个线程各自循环执行 5000 万次原子自增，对比紧挨着放与 `alignas(64)` 隔离的耗时：

```cpp
#include <atomic>
#include <chrono>
#include <cstdint>
#include <iostream>
#include <thread>

struct TightCounters {
    std::atomic<std::uint64_t> a{0}; // 0x00: 与 b 挤在同一条 64B 缓存行!
    std::atomic<std::uint64_t> b{0}; // 0x08
};
struct AlignedCounters {
    alignas(64) std::atomic<std::uint64_t> a{0}; // 0x00: 独占第 1 条缓存行
    alignas(64) std::atomic<std::uint64_t> b{0}; // 0x40: 独占第 2 条缓存行
};

template <typename Counters>
long long bench(Counters& cnt) {
    constexpr std::uint64_t kIters = 50'000'000;
    auto t0 = std::chrono::steady_clock::now();
    std::thread th1([&] {
        for (std::uint64_t i = 0; i < kIters; ++i) cnt.a.fetch_add(1, std::memory_order_relaxed);
    });
    std::thread th2([&] {
        for (std::uint64_t i = 0; i < kIters; ++i) cnt.b.fetch_add(1, std::memory_order_relaxed);
    });
    th1.join();
    th2.join();
    auto t1 = std::chrono::steady_clock::now();
    return std::chrono::duration_cast<std::chrono::milliseconds>(t1 - t0).count();
}

int main() {
    TightCounters tight;
    AlignedCounters aligned;
    std::cout << "Tight   (False Sharing) : " << bench(tight) << " ms\n";
    std::cout << "Aligned (Cache Isolated): " << bench(aligned) << " ms\n";
    return 0;
}
```

#### 步骤 4：带线程库参数编译实验 2

**这一步干什么**：编译多线程压测代码（注意相比实验 1 新增了 `-pthread` 参数）。

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra exp2_false_sharing.cpp -o exp2_false_sharing
```

- `-pthread`：在 Linux/WSL 下同时向编译器和链接器开启 POSIX 线程支持，保证 `std::thread` 正常链接且运行时启用线程安全库实现。
- `-O2`：非常关键！不开优化时大量循环指令本身会掩盖缓存行乒乓的耗时比例；开启 `-O2` 才能真实暴露硬件缓存延迟。
- **预期输出**：零警告完成编译，生成 `exp2_false_sharing`。

#### 步骤 5：运行并发对比压测

**这一步干什么**：运行压测程序，观察相同计算量在有无伪共享情况下的耗时倍差。

```bash
./exp2_false_sharing
```

- **预期输出与关键字段解读**（毫秒数随多核 CPU 型号波动，但通常相差 3~8 倍）：

```text
Tight   (False Sharing) : 582 ms
Aligned (Cache Isolated): 118 ms
```

两个循环做的原子加次数、指令完全一模一样，仅仅因为在 `TightCounters` 里少了两行 `alignas(64)`，耗时就暴涨了近 5 倍！

---

### 实验 3（Linux 可选诊断）：用 `perf stat` 直击硬件缓存失效

如果你在原生 Linux 环境下（非虚拟机或已开启 PMU 权限的 WSL2/物理机），可以用 `perf` 直接读取 CPU 硬件性能计数器验证。

#### 步骤 6：采集 L1 缓存未命中指标

**这一步干什么**：通过 `perf stat` 挂载硬件事件监视 `./exp2_false_sharing` 运行期间的 L1 数据缓存失效情况。

```bash
perf stat -e L1-dcache-loads,L1-dcache-load-misses,cache-misses ./exp2_false_sharing
```

- `perf stat`：Linux 性能分析工具 `perf` 的统计子命令，在程序结束时汇总硬件事件总数。
- `-e`（events）：指定要采集的硬件计数器列表，逗号分隔：
  - `L1-dcache-loads`：L1 数据缓存读取总次数；
  - `L1-dcache-load-misses`：L1 数据缓存未命中（被其他核写失效或容量逐出）的次数；
  - `cache-misses`：末级缓存（LLC）未命中次数。
- **预期输出与关键字段解读**：
  - 在 `L1-dcache-load-misses` 一行右侧会看到类似 `# 8.42% of all L1-dcache accesses` 的比例。
  - 若单独把 `Tight` 与 `Aligned` 分开测，你会亲眼看到隔离之后 `L1-dcache-load-misses` 呈现断崖式下降。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：无锁环形队列把 `head_` 和 `tail_` 挨着定义

```diff
 template <typename T>
 class SpscRingBuffer {
-    std::atomic<std::size_t> head_{0};
-    std::atomic<std::size_t> tail_{0}; // ❌ 落入同一条 64B Cache Line, 吞吐腰斩!
+    alignas(64) std::atomic<std::size_t> head_{0}; // ✅ 消费者独占一条缓存行
+    alignas(64) std::atomic<std::size_t> tail_{0}; // ✅ 生产者独占一条缓存行
 };
```

- **原因**：在单生产者单消费者（SPSC）无锁队列中，生产者高频写 `tail_`、消费者高频写 `head_`。不加 `alignas(64)` 就会让这两个热点在两个核之间不停互相踢出缓存。

### 4.2 踩坑 2：用 `std::memcmp` 比较包含填充字节（Padding）的结构体

```diff
 struct Key { char k; int v; }; // k 与 v 之间有 3 字节未初始化 padding!
 Key a; a.k = 'A'; a.v = 1;
 Key b{'A', 1};
-bool same = (std::memcmp(&a, &b, sizeof(Key)) == 0); // ❌ 极大概率返回 false!
+// ✅ C++20 直接生成逐成员比较运算符：bool operator==(const Key&) const = default;
+bool same = (a.k == b.k && a.v == b.v);
```

- **原因**：栈上按字段赋值的结构体，中间 3 字节填充区保留的是栈上残留的随机垃圾数据。`std::memcmp` 逐字节比较会把垃圾字节也算进去，导致语义完全相等的两个对象比出 `false`。

### 4.3 踩坑 3：对网络协议包直接加 `#pragma pack(1)` 后强转指针就地读写

```diff
-#pragma pack(push, 1)
-struct PacketHeader { std::uint8_t flag; std::uint64_t seq; };
-#pragma pack(pop)
-const auto* hdr = reinterpret_cast<const PacketHeader*>(recv_buf + 1);
-std::uint64_t s = hdr->seq; // ❌ 若 recv_buf+1 非 8 字节对齐，ARM 直接 SIGBUS 且违背严格别名!
+// ✅ 正解：定义普通对齐结构体，再用 std::memcpy 从字节流安全拷出
+std::uint64_t seq_net{};
+std::memcpy(&seq_net, recv_buf + 1 + 1, sizeof(seq_net));
```

- **原因**：取消对齐不仅会触发严格别名（Strict Aliasing）未定义行为，在非 x86 架构上直接解引用未对齐的多字节整数指针更是会直接让进程崩溃。

---

## 五、自测与面试追问

1. **什么是伪共享（False Sharing）？它和数据竞争（Data Race）有什么本质区别？单核 CPU 会出现伪共享吗？**
2. **既然 `alignas(64)` 能消灭伪共享，能给工程里所有结构体都加上 `alignas(64)` 吗？**
3. **如果线程 A 全程只读字段 `x`、线程 B 高频写入同一条缓存行里的字段 `y`，会发生伪共享吗？**

> [!tip]- 💡 点击查看解析
> 1. **性能 Bug vs 正确性 Bug；单核不会出现**：
>    - **数据竞争**是多线程并发访问同一内存位置且至少有一方为写（无同步），属于未定义行为，会导致计算结果错乱或崩溃。
>    - **伪共享**修改的是同一条 64B Cache Line 内的**不同独立变量**，程序结果 100% 正确，只是因为硬件 MESI 缓存行反复失效导致吞吐量骤降。
>    - 单核只有一个物理 L1 Data Cache，线程切换复用同一份物理缓存，不会产生跨核缓存一致性抢占。
> 2. **绝对不能！**
>    - 过度对齐会让原本只有 8 字节的对象硬生生膨胀到 64 字节（体积扩大 8 倍）。如果放进 `std::vector` 遍历，L1 Cache 能装下的有效对象数量缩水 8 倍，缓存命中率会严重恶化。它只能精准用在多线程高频修改的共享热点字段上。
> 3. **会！而且在生产环境极为常见**：
>    - 只要有一方高频写入该缓存行，MESI 协议就会把只读核心 L1 中的整条缓存行置为 Invalid，迫使只读线程每次读 `x` 都发生 L1 Cache Miss 重新回主存或跨核拉取。因此**高频写字段不仅要和其他写字段隔离，也要和纯热读的配置字段隔离**。

---

## 六、本课通关打卡

- [ ] 能徒手算出任意含嵌套成员的结构体 `sizeof`、各字段偏移量，并能用位运算写出 $O(1)$ 对齐圆整公式。
- [ ] 已在本地分步编译运行 `exp1_layout.cpp` 与 `exp2_false_sharing.cpp`，亲眼确认 `alignas(64)` 带来的偏移变化与并发耗时差距。
- [ ] 牢记严禁用 `std::memcmp` 比较带 Padding 的结构体，且只在多核高频写热点上精准使用 `alignas(64)`。

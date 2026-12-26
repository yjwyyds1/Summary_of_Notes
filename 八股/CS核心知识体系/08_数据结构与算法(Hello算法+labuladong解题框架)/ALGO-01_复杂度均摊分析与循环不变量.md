---
id: ALGO-01
title: 复杂度均摊分析与循环不变量
aliases:
  - ALGO-01
  - 复杂度均摊分析
  - 循环不变量
  - 势能分析法
module: 08_数据结构与算法(Hello算法+labuladong解题框架)
source_books:
  - "《算法导论（CLRS）》第 2 章、第 17 章"
  - "《Hello 算法》第 2 章"
  - "《labuladong 的算法笔记》基础篇"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CSAPP-06_Cache_Line组相联映射与局部性优化]]"
status: todo
estimated_minutes: 40
tags:
  - 算法基础
  - 复杂度分析
  - 均摊分析
  - 循环不变量
---

# ALGO-01：复杂度均摊分析与循环不变量

> [!abstract] 🧭 本课定位
> 学完本课，你将能用势能法严格证明动态数组均摊 $O(1)$ 复杂度，并学会用“循环不变量三步契约”一次写对复杂的循环边界。
> - **上一课**：无（本模块起始课） ｜ **下一课**：[[ALGO-02_数组前缀和差分与双指针滑动窗口]]
> - **跨学科联动**：[[CSAPP-06_Cache_Line组相联映射与局部性优化]] · [[CPP-04_运算符优先级陷阱短路与求值顺序]] · [[CPP-15_RAII资源获取即初始化与异常栈展开]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 不用它，我们在分析和写代码时会栽在哪两大盲区？

1. **盲区一：把“单次最坏代价”误当成“整体真实吞吐”**
   初学者看到 `std::vector::push_back` 在容量满时要申请新内存并拷贝全部 $N$ 个旧元素（单次最坏 $O(N)$），就吓得不敢用，转头去用单次插入 $O(1)$ 的 `std::list` 链表。
   殊不知大搬家**极其罕见**（每翻倍才发生 1 次），把搬家成本分摊到前面每一次普通插入上，平均每次仅仅多花 `2` 次拷贝！配合连续内存的硬件 Cache 预取，`std::vector` 实测比 `std::list` 快一个数量级。
2. **盲区二：写循环靠“猜 `+1 / -1`”和肉眼单步碰运气**
   写二分查找、插入排序或数组搬移时，到底该写 `i < n` 还是 `i <= n`？退出循环时指针停在哪？
   没有**循环不变量（Loop Invariant）**做数学锚点，全凭感觉调边界，往往修好一个用例又崩掉空数组或单元素边界。

### 1.2 核心思路直觉与适用边界

- **均摊分析直觉（储蓄罐模型）**：`std::vector` 平时每插入 1 个元素，除了付 1 块钱写入费，还往储蓄罐里多存 2 块钱“搬家基金”；等到容量满要大搬家时，罐里的存款刚好够付清全部老元素的搬迁费，平均每次还是只花 3 块钱（$O(1)$）。
- **循环不变量直觉（三步保证书）**：在写 `for/while` 之前先定死一句断言——① **进循环前成立**；② **每走完一轮依然成立**；③ **循环退出时直接推出正确答案**。
- **适用边界（硬实时禁区）**：均摊 $O(1)$ 只保证**长序列总耗时**，不消除扩容那一刻的**单次延迟尖刺（Latency Spike）**。在自动驾驶飞控、高频交易撮合或 120FPS 游戏帧循环中，必须提前 `reserve()` 锁定容量，或改用渐进式扩容 环形缓冲区。

> [!summary] ⚡ 核心结论
> 1. **均摊 $\neq$ 平均情况**：平均情况依赖输入数据的概率分布（如随机快排）；均摊分析**不依赖任何概率假设**，对任意最坏操作序列都给出确定性上界。
> 2. **指数扩容是铁律**：只有按比例系数 $k > 1$（如 GCC 的 `2.0x` 或 MSVC 的 `1.5x`）几何级数扩容，均摊才是 $O(1)$；若每次固定增加常数 $+C$，均摊会退化为 $\Theta(N)$（总耗时 $\Theta(N^2)$）。
> 3. **势能法核心公式**：$\hat{c}_i = c_i + \Phi(D_i) - \Phi(D_{i-1})$，只要每一步势能 $\Phi(D_i) \ge \Phi(D_0)$，均摊代价总和 $\sum \hat{c}_i$ 就是真实总代价 $\sum c_i$ 的严格上界。
> 4. **循环不变量三步契约**：先写出区间在每轮开始前必须满足的性质，据此反推初始值、步进动作与终止条件，彻底消灭差一错误（Off-by-one Error）。

---

## 二、核心原理分步讲透

### 2.1 三大均摊分析方法与势能抵扣流转

《算法导论》给出了三种等价的均摊分析武器，其中**势能法（Potential Method）**最通用、最受大厂面试青睐：

```mermaid
flowchart TD
    A["连续 N 次操作序列"] --> B["1. 聚合分析 Aggregate"]
    A --> C["2. 核算法 Accounting"]
    A --> D["3. 势能法 Potential"]
    B --> B1["算总代价 sum(c_i) 再除以 N"]
    C --> C1["平时多存 2 元信用，扩容时抵扣搬迁费"]
    D --> D1["定义状态势能函数 Phi(D_i) >= 0"]
    D1 --> D2["单步均摊代价 = c_i + Phi(D_i) - Phi(D_prev)"]
    D2 --> E["vector 2x 扩容: Phi = 2*size - cap"]
    E --> F["普通插入: 1 + 2 = 3; 扩容插入: (n+1) + (2-n) = 3"]
```

### 2.2 手把手推导：用势能法严格证明 `vector` 2x 扩容均摊 $O(1)$

假设动态数组元素个数为 $s$（`size`），容量为 $c$（`cap`）。我们定义数据结构的**势能函数**：

$$\Phi(D) = 2s - c$$

为什么选这个公式？看它在关键节点上的表现：
- **刚扩容完的瞬间**：旧容量 $c_{\text{old}} = s$ 翻倍变成新容量 $c_{\text{new}} = 2s$，此时 $\Phi = 2s - 2s = 0$（势能释放归零）。
- **不断插入直到再次满容**：随着 $s$ 从 $c/2$ 增长到 $c$，势能 $\Phi = 2s - c$ 从 $0$ 稳步蓄积到 $c$（刚好攒够下一次搬迁 $c$ 个元素的能量！），且全程恒有 $\Phi \ge 0$。

现在我们分两种情况计算第 $i$ 次 `push_back` 的均摊代价 $\hat{c}_i = c_i + \Phi(D_i) - \Phi(D_{i-1})$：

1. **情况 A：未触发扩容（$s_{i-1} < c_{i-1}$）**
   - 真实代价 $c_i = 1$（只需在末尾写入 1 个新元素）。
   - 容量不变 $c_i = c_{i-1}$，元素数 $s_i = s_{i-1} + 1$。
   - 势能变化 $\Delta\Phi = (2(s_{i-1}+1) - c_{i-1}) - (2s_{i-1} - c_{i-1}) = +2$。
   - **均摊代价**：$\hat{c}_i = 1 + 2 = 3 = O(1)$。
2. **情况 B：触发 2x 扩容（插入前已满 $s_{i-1} = c_{i-1} = n$）**
   - 容量翻倍 $c_i = 2n$，元素数变为 $s_i = n + 1$。
   - 真实代价 $c_i = n + 1$（搬迁 $n$ 个旧元素 + 写入 $1$ 个新元素）。
   - 势能变化 $\Delta\Phi = \Phi(D_i) - \Phi(D_{i-1}) = (2(n+1) - 2n) - (2n - n) = 2 - n$（释放了 $n-2$ 点势能！）。
   - **均摊代价**：$\hat{c}_i = (n + 1) + (2 - n) = 3 = O(1)$。

**结论**：无论这一步扩不扩容，单步均摊代价恒为 `3`！连续 $N$ 次插入的总真实操作数严格 $\le 3N$。

### 2.3 动态数组 2x 扩容前 5 步势能逐帧推演表

| 操作步骤 | 动作说明 | 扩容前状态 | 扩容后状态与势能 $\Phi$ | 真实代价 $c_i$ | 势能变化 $\Delta\Phi$ | 均摊代价 $\hat{c}_i$ |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Step 1 | `push(1)` 无扩容 | `cap=1, size=0` | `cap=1, size=1, Phi=1` | `1`（写 1 次） | `+1`（起步特判） | `2 <= 3` |
| Step 2 | `push(2)` 扩容 `1->2` | `cap=1, size=1` | `cap=2, size=2, Phi=2` | `1 + 1 = 2`（拷 1 写 1） | `2 - 1 = +1` | `2 + 1 = 3` |
| Step 3 | `push(3)` 扩容 `2->4` | `cap=2, size=2` | `cap=4, size=3, Phi=2` | `2 + 1 = 3`（拷 2 写 1） | `2 - 2 = 0` | `3 + 0 = 3` |
| Step 4 | `push(4)` 无扩容 | `cap=4, size=3` | `cap=4, size=4, Phi=4` | `1`（写 1 次） | `4 - 2 = +2` | `1 + 2 = 3` |
| Step 5 | `push(5)` 扩容 `4->8` | `cap=4, size=4` | `cap=8, size=5, Phi=2` | `4 + 1 = 5`（拷 4 写 1） | `2 - 4 = -2` | `5 - 2 = 3` |

### 2.4 循环不变量（Loop Invariant）三步证明法

怎样确保一个复杂循环 100% 写对？以**插入排序（Insertion Sort）**外层循环 `for (size_t i = 1; i < n; ++i)` 为例，我们定义不变量：**“在第 `i` 轮循环开始前，子数组 `a[0 .. i-1]` 包含原数组前 `i` 个元素且已非递减有序”**。

| 契约阶段 | 检查时机 | 插入排序中的具体验证 | 工程防错意义 |
| :--- | :--- | :--- | :--- |
| **1. 初始化 (Initialization)** | 第 1 轮循环开始前（`i = 1`） | 子数组 `a[0 .. 0]` 只有 1 个元素，天然有序，不变量成立 | 确定循环变量 `i` 必须从 `1` 起步而非 `0` |
| **2. 保持 (Maintenance)** | 第 `i` 轮循环体执行期间 | 内层循环把 `key = a[i]` 插入到 `a[0..i-1]` 的正确位置，使 `a[0..i]` 有序，为下一轮 `i+1` 保持不变量 | 确定内层右移逻辑与落点 `a[j] = key` |
| **3. 终止 (Termination)** | 循环条件不满足退出时（`i == n`） | 将 `i = n` 代入不变量，立即得到“`a[0 .. n-1]` 整个数组有序” | 严格证明算法正确，绝不多跑或少跑一轮 |

### 2.5 四种复杂度分析维度对比

| 分析维度 | 核心定义 | 依赖输入概率？ | 典型代表 | 工程落地含义 |
| :--- | :--- | :--- | :--- | :--- |
| **最坏情况 (Worst-case)** | 任意规模 $N$ 输入的最大代价 | 否 | 归并排序 $O(N \log N)$ | 硬实时系统 SLA 尾延迟兜底 |
| **平均情况 (Average-case)** | 输入服从特定分布时的数学期望 | **是** | 随机化快排 $O(N \log N)$ | 通用吞吐优化，需防恶意构造数据 |
| **均摊分析 (Amortized)** | 最坏操作序列中单步操作的平均上界 | **否** | `vector` 扩容、双栈队列 | 高频调用下的确定性总耗时承诺 |
| **递归主定理 (Master)** | $T(N) = aT(N/b) + f(N)$ | 否 | 二分 $O(\log N)$、归并 | 快速心算分治与树递归复杂度 |

> [!note]- 🔎 进阶拓展：为什么 MSVC folly 选择 1.5x 而不是 GCC 的 2.0x 扩容？
> - **2.0x 扩容的内存空洞缺陷**：若按 2 倍增长（$1, 2, 4, 8, 16 \dots$），第 $m$ 次扩容前曾释放的所有旧内存块总和为 $1 + 2 + \dots + 2^{m-2} = 2^{m-1} - 1 < 2^m$。即使分配器把前面所有释放的旧块合并成一整块，也**永远不够下一次新申请的大小 $2^m$**，导致堆地址空间只能单向往高处涨，无法复用旧坑位。
> - **黄金分割阈值 $\phi \approx 1.618$**：数学上只要扩容因子 $1 < k < \frac{1+\sqrt{5}}{2} \approx 1.618$（如 `1.5x`），前面几次释放并合并的旧空闲块总和就能在常数步后大于等于新申请块，允许分配器**原地复用历史内存池**，且峰值空间浪费上限从 50% 降至 33%（代价是均摊常数从 `3` 微升至 `4`）。

---

## 本章用到的头文件、库接口与命令参数速查

以下短片段可放在 `main` 函数内运行，片段中列出的 `#include` 放在文件开头。标明「沿用」的片段接在前一个例子后面。

### `std::max` 选择较大的容量

`<algorithm>` 中的 `std::max` 比较两个值。这段 C++17 代码计算下一次至少需要多少容量。

```cpp
#include <algorithm>
#include <cstddef>

std::size_t old_capacity = 1;
std::size_t next = std::max<std::size_t>(old_capacity + 1, 1);
// next 为 2
```

`std::size_t` 来自 `<cstddef>`。尖括号指定比较所用类型，两个参数都转换为该类型。双参数版本返回较大实参的引用，例中立即复制到 `next`，避免保留对临时值的引用。比较较小值用 `std::min`。两个参数类型不同时也可以先转换到合适的共同类型再比较。

### `std::is_sorted` 检查排序结果

`<algorithm>` 的 `std::is_sorted` 从 C++11 起可用。

```cpp
#include <algorithm>
#include <vector>

std::vector<int> numbers{1, 2, 2, 4};
bool ordered = std::is_sorted(numbers.begin(), numbers.end());  // true
```

`begin()` 是起点，`end()` 是末尾之后的位置，检查范围包含起点但不包含终点。默认按非递减顺序判断，所以重复的 `2` 允许出现。第三个参数可以传入比较器，例如 `<functional>` 的 `std::greater<int>{}` 用于检查非递增顺序。

### `vector::push_back` 追加元素

`<vector>` 提供连续存储的动态数组。

```cpp
#include <vector>

std::vector<int> values;
values.push_back(7);
values.push_back(9);  // values 现在是 [7, 9]
```

`push_back` 接收要添加的值，放到尾部，没有返回值。连续多次尾插的均摊复杂度为常数，个别需要扩容的操作可能搬移已有元素。

### `vector::reserve` 提前预留容量

接着上面的 `values`。

```cpp
values.reserve(20);
// values.size() 仍为 2，values.capacity() 至少为 20
```

`size()` 是实际元素个数，`capacity()` 是当前无需重新分配即可容纳的元素数量。提前知道大致数量时可以预留容量。每次追加前都按当前长度加一调用 `reserve`，可能导致频繁重新分配。

### `vector::resize` 改变元素个数

```cpp
values.resize(4);  // [7, 9, 0, 0]
values.resize(1);  // [7]
```

沿用上面的 `values`。扩大时新增的 `int` 初始化为零，缩小时尾部元素被删除。`resize` 修改 `size()`。

### `vector::at` 检查访问下标

```cpp
int first = values.at(0);  // 7
// values.at(1) 会抛出 std::out_of_range
```

这里继续使用只含一个元素的 `values`。`at` 在下标越界时抛出异常，`values[0]` 可以访问同一元素，使用下标运算符时需要调用者保证下标有效。

### `vector::emplace_back` 在尾部构造元素

```cpp
#include <string>
#include <vector>

std::vector<std::string> words;
words.emplace_back(3, 'a');  // 构造出 "aaa"
```

参数传给 `std::string` 的构造函数，这里表示三个 `'a'`。简单追加已有值时，`push_back` 同样适用。

### `std::list` 在已知位置插入节点

`<list>` 提供双向链表。下面从 C++11 起可用。

```cpp
#include <list>

std::list<int> items{1, 3};
auto position = items.begin();
++position;                   // 指向 3
items.insert(position, 2);   // [1, 2, 3]
```

`insert` 在指定位置之前插入并返回新元素的迭代器。已知位置时单次插入是常数复杂度，寻找位置仍需要遍历。链表不支持 `items[1]`，可以用迭代器遍历；`splice` 可在满足其前提时转移节点。

### `assert` 检查不变量

`<cassert>` 提供 `assert` 宏。

```cpp
#include <cassert>
int count = 2;
assert(count >= 0);  // 成立，继续执行
```

条件为假时报告诊断并终止程序。编译时定义 `NDEBUG` 会禁用断言，因此不要把必须执行的修改操作写进断言条件。

### `std::cout` 输出状态

```cpp
#include <iostream>
std::cout << "count = " << count << '\n';  // count = 2
```

这段沿用上面的 `count`。`std::cout` 来自 `<iostream>`，`<<` 依次写出文字、数值和换行。使用 `std::endl` 会同时刷新流。

### `std::size_t` 与 `std::ptrdiff_t` 表示长度和差值

`<cstddef>` 定义这两种类型。

```cpp
#include <cstddef>
int data[]{10, 20, 30};
std::size_t count = 3;
std::ptrdiff_t distance = &data[2] - &data[0];  // 2
```

`size_t` 是无符号整数类型，`ptrdiff_t` 是有符号整数类型。无符号数不能用 `i >= 0` 判断倒序结束，可从 `count` 开始写 `while (i > 0) { --i; }`。

### `explicit` 限制构造时的隐式转换

```cpp
struct Capacity {
    explicit Capacity(int n) : value(n) {}
    int value;
};
Capacity cap{3};
// Capacity other = 3;  // 编译失败
```

此构造函数允许直接写 `Capacity{3}`，禁止上面注释中的隐式转换。

### `constexpr` 表示可用于常量表达式的值

```cpp
constexpr int initial_capacity = 4;
int data[initial_capacity]{};  // 固定长度为 4
```

`constexpr` 从 C++11 起可用，此处让数组长度在编译时确定。

### `static_cast` 显式转换类型

```cpp
double scaled = 3.8;
int truncated = static_cast<int>(scaled);  // 3
```

尖括号指定目标类型，圆括号中是原值。此例丢弃小数部分；显式转换仍需要确认值在目标类型可表示的范围内。

本节对照了 [std::max](https://en.cppreference.com/w/cpp/algorithm/max)、[vector::resize](https://en.cppreference.com/w/cpp/container/vector/resize) 和 [vector::reserve](https://en.cppreference.com/w/cpp/container/vector/reserve)，2026-12-24 核验。

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

为了让你彻底看清每一个知识点，我们将动手环节拆分为**两个完全独立、各自仅 30~45 行的迷你实验**，你可以逐个编译、逐个验证！

### 3.1 实验一：实测 `2.0x`、`1.5x` 与固定步长 `+100` 的均摊代价差异

#### 步骤 1：创建实验目录

- **这一步干什么**：创建本课专属的实验目录并切换进去。

```bash
mkdir -p ~/cs-lab/algo01-amortized && cd ~/cs-lab/algo01-amortized
```

- **参数与符号逐个解释**：
  - `mkdir` 创建目录，`-p` 补建缺失的父目录，目标目录已存在时也可继续。
  - `~` 展开为当前用户的家目录，`cd` 将当前终端的工作目录切换到指定路径。
  - `&&` 让前一条命令成功后再执行 `cd`。PowerShell 5.1 不支持该运算符，可分两条命令执行并确认创建成功。
- **预期输出**：无输出，当前路径变为 `~/cs-lab/algo01-amortized`。

#### 步骤 2：编写实验一源码（`exp1_growth_cost.cpp`）

- **这一步干什么**：手写一个带操作计数器的轻量模拟器 `TrackedArray`，对比连续插入 $N = 10000$ 次时三种扩容策略的总写入+搬迁次数。

```cpp
// 文件名：exp1_growth_cost.cpp
#include <algorithm>
#include <cassert>
#include <iostream>

class TrackedArray {
    size_t size_ = 0, cap_ = 1, total_ops_ = 0;
    double factor_;
    size_t step_; // step_ == 0 时按 factor_ 倍数扩容；step_ > 0 时按固定步长 +step_ 扩容
public:
    explicit TrackedArray(double factor, size_t step = 0) : factor_(factor), step_(step) {}

    void push_back() {
        if (size_ == cap_) {
            // std::max(cap_ + 1, ...) 防止 cap_=1 时 1 * 1.5 被整数截断成 1 导致死循环
            size_t new_cap = (step_ > 0) ? (cap_ + step_)
                           : std::max<size_t>(cap_ + 1, static_cast<size_t>(cap_ * factor_));
            total_ops_ += size_; // 记录搬迁全部 size_ 个旧元素的拷贝代价
            cap_ = new_cap;
        }
        ++size_;
        ++total_ops_; // 记录本次新元素的写入代价 1
    }
    size_t total_ops() const { return total_ops_; }
};

int main() {
    constexpr size_t N = 10000;
    TrackedArray arr_2x(2.0), arr_1_5x(1.5), arr_linear(1.0, 100);
    for (size_t i = 0; i < N; ++i) {
        arr_2x.push_back();
        arr_1_5x.push_back();
        arr_linear.push_back();
    }
    std::cout << "N = " << N << "\n"
              << "[2.0x Growth] total_ops = " << arr_2x.total_ops()
              << ", ops/N = " << static_cast<double>(arr_2x.total_ops()) / N << "\n"
              << "[1.5x Growth] total_ops = " << arr_1_5x.total_ops()
              << ", ops/N = " << static_cast<double>(arr_1_5x.total_ops()) / N << "\n"
              << "[+100 Linear] total_ops = " << arr_linear.total_ops()
              << ", ops/N = " << static_cast<double>(arr_linear.total_ops()) / N << "\n";
    assert(arr_2x.total_ops() <= 3 * N); // 严格符合势能法推导上界 3N！
    return 0;
}
```

#### 步骤 3：编译并运行实验一

- **这一步干什么**：用 `g++` 编译 `exp1_growth_cost.cpp` 并立刻运行查看三种扩容策略的实测均摊比值。

```bash
g++ -std=c++20 -O2 exp1_growth_cost.cpp -o exp1 && ./exp1
```

- **参数与符号逐个解释**：
  - `g++` 编译并链接源文件 `exp1_growth_cost.cpp`。
  - `-std=c++20`：启用 C++20 标准。
  - `-O2`：开启二级优化（注意未定义 `NDEBUG`，因此 `assert` 断言依然生效）。
  - `-o exp1` 指定输出文件名，`&&` 在编译成功后执行右侧，`./exp1` 运行当前目录中的程序。
- **预期输出与关键字段解读**：

```text
N = 10000
[2.0x Growth] total_ops = 26383, ops/N = 2.6383
[1.5x Growth] total_ops = 39815, ops/N = 3.9815
[+100 Linear] total_ops = 505000, ops/N = 50.5
```

- **怎么看输出**：
  - `[2.0x Growth]` 的 `ops/N = 2.6383 < 3.0`，与我们在 2.2 节用势能法算出的理论均摊上界 `3` 完美吻合！
  - `[1.5x Growth]` 的 `ops/N = 3.9815 < 4.0`，同样是常数级 $O(1)$。
  - `[+100 Linear]` 在 $N=10000$ 时单次均摊已暴涨到 `50.5`（总次数 $\approx \frac{N^2}{2 \times 100} = 505000$），直观展示了线性扩容退化为 $\Theta(N^2)$ 的灾难。

---

### 3.2 实验二：用代码断言（`assert`）把循环不变量锁进插入排序

#### 步骤 1：编写实验二源码（`exp2_loop_invariant.cpp`）

- **这一步干什么**：把 2.4 节推导的“初始化、保持、终止”三步契约直接写成 C++ `assert(std::is_sorted(...))`，让编译器和运行时替我们检验每一轮循环不变量。

```cpp
// 文件名：exp2_loop_invariant.cpp
#include <algorithm>
#include <cassert>
#include <iostream>
#include <vector>

void insertion_sort_verified(std::vector<int>& a) {
    for (size_t i = 1; i < a.size(); ++i) {
        // [契约 1 & 2：初始化与保持] 第 i 轮开始前，前缀区间 a[0 .. i) 必须已经严格有序！
        assert(std::is_sorted(a.begin(), a.begin() + static_cast<std::ptrdiff_t>(i)));

        int key = a[i]; // 暂存待插入牌，腾出 a[i] 作为空位
        size_t j = i;
        // 内层不变量：a[j+1 .. i] 均严格大于 key；注意必须先判 j > 0 防无符号下溢！
        while (j > 0 && a[j - 1] > key) {
            a[j] = a[j - 1];
            --j;
        }
        a[j] = key; // 退出时 j==0 或 a[j-1] <= key，j 即为唯一合法落点
    }
    // [契约 3：终止] i == a.size() 退出时，整个数组 a[0 .. n) 必然有序！
    assert(std::is_sorted(a.begin(), a.end()));
}

int main() {
    std::vector<int> sample = {9, 3, 7, 1, 5, 2, 8, 4, 6};
    insertion_sort_verified(sample);
    std::cout << "[Loop Invariant Verified] Sorted array: ";
    for (int x : sample) std::cout << x << " ";
    std::cout << "\n";
    return 0;
}
```

#### 步骤 2：开启地址消毒器（ASan）编译并运行实验二

- **这一步干什么**：带上 `-fsanitize=address` 内存越界检测器编译运行，既验证循环不变量断言，又监控有无任何数组下标越界。

```bash
g++ -std=c++20 -O1 -g -fsanitize=address exp2_loop_invariant.cpp -o exp2 && ./exp2
```

- **参数与符号逐个解释**：
  - `-O1` 开启一级优化，`-g` 加入调试信息，帮助诊断定位源码。
  - `-fsanitize=address` 启用 AddressSanitizer（ASan），在运行时检查许多越界及释放后使用错误。检测范围受构建方式和访问方式影响。
- **预期输出与关键字段解读**：

```text
[Loop Invariant Verified] Sorted array: 1 2 3 4 5 6 7 8 9 
```

- **怎么看输出**：全程零 `assert` 触发、零 ASan 越界告警，9 个乱序元素一次排好。
- **动手小改动**：把 `exp2_loop_invariant.cpp` 中第 15 行的 `while (j > 0 && a[j - 1] > key)` 左右两个条件对调成 `while (a[j - 1] > key && j > 0)`，再次运行上述命令——ASan 会立刻刷出红字 `heap-buffer-overflow`，因为 `j == 0` 时无符号 `j - 1` 下溢成了 `18446744073709551615`！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：缩容阈值与扩容阈值重合，引发满容边界 $O(N)$ 乒乓抖动

- **❌ 错误写法**：扩容在 `size == cap` 时翻倍，缩容在 `size == cap / 2` 时立刻减半。

```cpp
void pop_back() {
    --size_;
    if (size_ > 0 && size_ == cap_ / 2) {
        resize_buffer(cap_ / 2); // ❌ 刚扩容完立刻 pop 就会触发缩容，来回抖动！
    }
}
```

- **✅ 正确写法**：引入**迟滞区间（Hysteresis）**，等到元素数降到容量的 **`1/4`** 时才缩容到 `1/2`。

```cpp
void pop_back() {
    --size_;
    if (size_ > 0 && size_ == cap_ / 4) {
        resize_buffer(cap_ / 2); // ✅ 缩容后处于半满状态，留出双向缓冲空间
    }
}
```

- **为什么**：若在 `cap = 4, size = 4` 边界交替执行 `push_back()` 和 `pop_back()`，按 `1/2` 缩容会导致**每一次操作都触发整表分配与拷贝**，单步均摊从 $O(1)$ 彻底崩塌为最坏 $O(N)$！按 `1/4` 缩容后，数组回到 `size = cap / 2` 的舒适区，至少再经历 $N/2$ 次操作才可能再次触发扩缩容。

### 4.2 踩坑 2：用无符号 `size_t` 写倒序循环 `i >= 0`，导致死循环与越界

- **❌ 错误写法**：习惯性用 `size_t` 写 `for (size_t i = n - 1; i >= 0; --i)`。

```cpp
for (size_t i = a.size() - 1; i >= 0; --i) { // ❌ i >= 0 恒成立！且 a 为空时起步即下溢
    std::cout << a[i];
}
```

- **✅ 正确写法**：使用 `i-- > 0` 惯用法，或显式使用有符号 `std::ptrdiff_t`。

```cpp
for (size_t i = a.size(); i-- > 0; ) { // ✅ 先判断旧值 i > 0，进入循环体前恰好自减到 n-1 .. 0
    std::cout << a[i];
}
```

- **为什么**：`size_t` 是无符号整数，永远 $\ge 0$。当 `i == 0` 执行 `--i` 后，会模运算回绕成 `SIZE_MAX`（$2^{64}-1$），不仅循环永远不会停止，还会瞬间触发非法内存访问崩溃（详见 [[CPP-04_运算符优先级陷阱短路与求值顺序]]）。

### 4.3 踩坑 3：在循环体内调 `v.reserve(v.size() + 1)`，亲手废掉指数扩容

- **❌ 错误写法**：以为每次提前 `reserve` 一格是“精细化省内存”。

```cpp
for (int x : input) {
    v.reserve(v.size() + 1); // ❌ 强制每次只扩 1 格，指数扩容被废成 +1 线性扩容！
    v.push_back(x);
}
```

- **✅ 正确写法**：要么在循环外**一次性** `v.reserve(input.size())`，要么直接删掉 `reserve` 交给 `push_back` 自动指数扩容。
- **为什么**：`std::vector::reserve(new_cap)` 在 `new_cap > capacity()` 时往往按精确请求量分配内存。在循环里每次 `+1` 调用 `reserve`，等于强迫 `vector` 每插一个元素就全量搬家一次，时间复杂度直接恶化为 $\Theta(N^2)$！

---

## 五、自测与面试追问

1. **均摊时间复杂度和平均时间复杂度有什么本质区别？为什么硬实时系统不敢直接依赖均摊 $O(1)$？**
2. **用“两个栈实现一个队列（LeetCode 232）”时，如何用核算法（Accounting Method）证明 `push` 和 `pop` 均摊都是 $O(1)$？**
3. **快速心算：递归式 $T(N) = 2T(N/2) + O(N)$ 和 $T(N) = 2T(N/2) + O(1)$ 的时间复杂度分别是多少？**

> [!tip]- 💡 点击查看解析
> 1. **均摊 vs 平均 & 硬实时边界**：
>    - **平均复杂度**依赖输入数据的概率分布假设（如假设输入随机排列），一旦遇到恶意构造的最坏输入就会退化；**均摊复杂度**完全不依赖概率，它保证**在最坏操作序列下，平均每次操作的成本依然是常数**。
>    - 但均摊 $O(1)$ 是“平时 1 纳秒、偶尔 1 次扩容 10 毫秒”，硬实时系统（如航空飞控）无法容忍那 10 毫秒的单次尾延迟尖刺。
> 2. **双栈队列的核算法证明**：
>    - 设栈的单次压入或弹出真实成本为 `1` 元。我们在元素 `x` 入队 `enqueue(x)` 时预收 **`3` 元**：花 `1` 元把 `x` 压入输入栈 `in_stk`，把剩下的 **`2` 元存款**贴在 `x` 身上。
>    - 出队 `dequeue()` 时只收 **`1` 元**：若输出栈 `out_stk` 非空，直接花这 `1` 元弹出；若 `out_stk` 为空，需要把 `in_stk` 中的所有元素倒腾到 `out_stk`——此时每个元素正好花掉自己身上存的那 **`2` 元**（从 `in_stk` 弹出花 1 元 + 压入 `out_stk` 花 1 元）！全程存款余额永不为负，故单次操作均摊成本 $\le 3 = O(1)$。
> 3. **主定理（Master Theorem）秒算**：
>    - $T(N) = 2T(N/2) + O(N)$：递归树高 $\log_2 N$ 层，每层合并工作量之和都是 $O(N)$，总复杂度为 **$O(N \log N)$**（如归并排序）。
>    - $T(N) = 2T(N/2) + O(1)$：每层非递归工作量按 $1, 2, 4, \dots, N$ 等比放大，由最底层 $N$ 个叶子主导，总复杂度为 **$O(N)$**（如二叉树遍历）。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 为什么时间复杂度要忽略常数项和低阶项，只保留最高阶？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：大 $O$ 表示法描述的是输入规模 $N \to \infty$ 时的**渐近增长率**，而不是某台机器上的精确毫秒数。
> - **原理解释**：当 $N$ 足够大时，最高阶项的增长速度会彻底压倒低阶项（例如 $N^2 + 100N$ 中，当 $N=10^5$ 时低阶项占比不足千分之一）；常数项又高度依赖 CPU 频率、编译器优化和语言实现，忽略它们才能跨硬件公平比较算法伸缩性。
> - **常见误区**：误以为“复杂度同为 $O(N)$ 就一样快”。实际数据规模不大时，常数因子、缓存局部性和分支预测往往决定真实耗时（例如连续内存的 `std::vector` 顺序遍历通常远快于分散内存的链表遍历）。

### 2. [基础必答] 空间复杂度里，“额外空间”算不算输入数组本身？递归调用栈算不算？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**输入数据本身不算**额外空间（Auxiliary Space），但**递归调用栈**占用必须计入空间复杂度。
> - **原理解释**：算法运行期间每深入一层递归，进程就会在调用栈上压入一个栈帧（保存局部变量、形参和返回地址）。如果递归深度为 $h$，即使函数内部没有 `new` 任何数组，空间复杂度也是 $O(h)$（如链表长度为 $N$ 时递归反转链表，空间复杂度为 $O(N)$）。
> - **常见误区**：把“函数里没开 `std::vector`”直接等同于 $O(1)$ 空间，忽略了递归栈或返回值之外的临时容器（如 `std::unordered_map`）。

### 3. [易混辨析] 动态数组 `std::vector`（定义在 `<vector>`）每次扩容都要拷贝全部元素，为什么 `push_back` 仍是均摊 $O(1)$，而固定步长 `+100` 扩容却是均摊 $O(N)$？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**按比例几何扩容**（如 `1.5x` 或 `2x`）使扩容拷贝总次数构成等比级数，总和为 $O(N)$；**固定步长扩容**使拷贝总次数构成等差级数，总和为 $O(N^2)$。
> - **原理解释**：`push_back` 是在 `std::vector` 末尾追加一个元素；容量不足时会申请更大的新数组并搬迁旧元素。若每次容量翻倍，插入 $N$ 个元素的拷贝总量为 $1 + 2 + 4 + \dots + N < 2N$，平摊到每次插入仅 $O(1)$。若每次只增加固定值 `100`，则每插入 `100` 次就要搬迁已有元素，总量约为 $100 + 200 + \dots + N = \Theta(N^2)$，均摊到每次插入变成 $O(N)$。
> - **常见误区**：误以为 `std::vector::reserve(n)`（预留底层容量，不改变 `size()`）之后还是每次插入都可能重新分配。提前 `reserve` 能直接把已知上限的连续 `push_back` 变成严格单次 $O(1)$（不触发扩容和迭代器失效）。

### 4. [易混辨析] 最好、最坏、平均时间复杂度有什么区别？面试通常先答哪一个？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：最好、最坏、平均分别对应最顺、最差和按概率分布期望的输入表现；面试默认先给出**最坏时间复杂度**（若为哈希表或快排等结构则同时补充期望平均复杂度）。
> - **原理解释**：以线性查找为例，目标在首个位置为最好 $O(1)$，不在数组或位于末尾为最坏 $O(N)$，等概率出现时平均约检查 $N/2$ 次仍是 $O(N)$。工程上最坏复杂度决定系统在恶意或极端输入下的延迟上限，所以大 $O$ 分析默认采用上界视角。
> - **常见误区**：把“最好情况”当作算法能力宣传，或把“快速排序平均 $O(N \log N)$”误说成“最坏也是 $O(N \log N)$”（退化枢轴下最坏为 $O(N^2)$）。

### 5. [机制追问] 写循环边界时，为什么循环不变量能帮我们一次性消除“差一错误（Off-by-one）”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：循环不变量要求我们在写代码前先明确**“每一轮循环开始时一定成立的区间性质”**，所有变量更新都必须维护它。
> - **原理解释**：例如在原地过滤数组中，如果约定“左闭右开区间 `[0, slow)` 中全是合法元素，`[slow, fast)` 中全是已丢弃元素，`[fast, n)` 是未检查元素”，那么：初始化 `slow = 0, fast = 0` 时 `[0, 0)` 为空自然成立；每次检查 `nums[fast]`，合法就写入 `nums[slow++]` 再 `fast++`；循环结束 `fast == n` 时，`[0, slow)` 恰好就是全部合法结果。
> - **常见误区**：先写 `while` 条件再靠打印样例“凑 `+1` `-1`”，一旦输入换成空数组、单元素或全重复数组就会越界或漏判。

## 六、本课通关打卡

- [ ] 能不看笔记在白板上写出 `vector` 2x 扩容的势能函数 $\Phi = 2s - c$，并推导出普通插入与扩容插入的均摊代价均为 `3`。
- [ ] 已在本地分别编译运行 `exp1_growth_cost.cpp` 与 `exp2_loop_invariant.cpp`，亲眼对比了 `2.0x`、`1.5x` 与 `+100` 线性扩容的操作次数差异。
- [ ] 掌握了循环不变量“初始化、保持、终止”三步法，并记住了 `1/4` 缩容迟滞区间与 `size_t` 倒序循环防下溢写法。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-12_工作窃取线程池完整工程实现]]
- **下一课**：[[ALGO-02_数组前缀和差分与双指针滑动窗口]]
- **进度打勾**：[[00_学习总控台(MOC)#08. 数据结构与算法（10 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

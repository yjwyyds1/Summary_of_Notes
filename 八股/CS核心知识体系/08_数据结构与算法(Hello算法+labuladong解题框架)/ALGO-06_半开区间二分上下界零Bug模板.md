---
id: ALGO-06
title: 半开区间二分上下界零Bug模板
aliases:
  - ALGO-06
  - 二分查找模板
  - 红蓝染色法
  - 二分答案
module: 08_数据结构与算法(Hello算法+labuladong解题框架)
source_books:
  - "《labuladong 的算法笔记》二分查找专题"
  - "《Hello 算法》第 10 章"
  - "《代码随想录》数组二分章节"
prerequisites:
  - "[[ALGO-01_复杂度均摊分析与循环不变量]]"
status: todo
estimated_minutes: 45
tags:
  - 二分查找
  - 红蓝染色法
  - 二分答案
  - 循环不变量
---

# ALGO-06：半开区间二分上下界零Bug模板

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底告别死记多套二分模板的混乱，掌握唯一一套**左闭右开 `[lo, hi)` + 红蓝染色**模板，零 Bug 解决上下界查找、二分答案与旋转数组断点问题。
> - **关联阅读**：[[ALGO-01_复杂度均摊分析与循环不变量]]（用循环不变量证明终止性）、[[DB-03_B+树分裂合并聚簇索引与最左前缀]]（InnoDB 页目录槽位二分）
> - **上一课**：[[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]] ｜ **下一课**：[[ALGO-07_二叉树BST红黑树直觉与TopK堆]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

很多同学学完二分查找后，一上考场或白板面试还是心里发虚：到底写 `while (lo <= hi)` 还是 `while (lo < hi)`？缩边界到底写 `hi = mid - 1` 还是 `hi = mid`？求右边界时忘加 `+ 1` 还会瞬间陷入死循环。

造成这种痛苦的根源，是把二分查找狭隘地当成了“在有序数组里猜一个相等的数”，并试图为精确查找、左边界、右边界死记三套截然不同的下标微调规则。

**破局的核心直觉（红蓝染色法）**：假设有一排格子，左边全染成**红色（不满足条件 `false`）**，右边全染成**蓝色（满足条件 `true`）**。所有二分问题的本质，都是在单调分界的 `FFF...TTT` 序列中，**寻找红蓝交界处的第一个蓝格子**。

只要固定使用**左闭右开区间 `[lo, hi)`**（契约与 C++ 迭代器 `[begin, end)` 完全一致），四类上下界查询、二分答案乃至旋转数组搜最小值，都能全部归约到同一个 10 行函数 `first_true`。

- **适用边界（何时能用 / 何时不能用）**：待查空间必须具备**二段性**（前半全 `false`、后半全 `true`），且随机读取单点开销为 $O(1)$（或可快速判定）。非单调乱序数组，或不支持随机访问的 `std::list` 双向链表，均不能用二分提速。

> [!summary] ⚡ 核心结论
> 1. **唯一终极模型**：左闭右开 `[lo, hi)` 维护未染色待定区，永远求第一个令单调谓词 `pred(x) == true` 的位置（等价于 `std::lower_bound`）。
> 2. **死循环免疫机制**：`while (lo < hi)` 保证区间非空，向下取整 `mid = lo + ((hi - lo) >> 1)` 严格满足 `lo <= mid < hi`，无论走哪个分支区间长度必严格减小。
> 3. **四类边界一键归约**：`>= x` 直接求 `first_true(a[i] >= x)`；`> x` 求 `first_true(a[i] > x)`；`<= x` 是后者减 `1`；`< x` 是前者减 `1`。
> 4. **二分答案转换铁律**：若可行解闭区间为 `[min_ans, max_ans]`，套入半开模板时上界必须加一写成 `hi = max_ans + 1`。

---

## 二、核心原理分步讲透

### 2.1 左闭右开 `[lo, hi)` 循环不变量与终止证明

在 `[lo, hi)` 半开区间模型中，假设初始搜索范围为 `[0, n)`，我们在整个 `while` 循环的每一轮开始前和结束后，都死死守住以下三条**循环不变量**：

1. **红区契约**：区间 `[0, lo)` 内的所有下标都已经检验过，结果**全部为 `false`**。
2. **蓝区契约**：区间 `[hi, n)` 内的所有下标都已经检验过，结果**全部为 `true`**。
3. **待定区契约**：区间 `[lo, hi)` 是尚未染色的未知区域，区间长度 `L = hi - lo`。

```mermaid
flowchart TD
    A["初始化 lo = 0, hi = n (待定区 [0, n))"] --> B{"lo < hi ?"}
    B -->|"否 (lo == hi, 待定区为空)"| Z["终止并返回 lo (首个 true 下标)"]
    B -->|"是 (待定区至少含 1 个元素)"| C["取中点 mid = lo + ((hi - lo) >> 1)"]
    C --> D{"检验谓词 pred(mid)"}
    D -->|"true (mid 及右侧全蓝)"| E["hi = mid (待定区缩为 [lo, mid))"]
    D -->|"false (mid 及左侧全红)"| F["lo = mid + 1 (待定区缩为 [mid + 1, hi))"]
    E --> B
    F --> B
```

为什么这套写法**绝对不会死循环，也绝对不会漏掉答案**？我们逐步拆解每一行背后的数学保证：

1. **防溢出取中点**：若写成 `(lo + hi) / 2`，当 `lo = 1.5e9, hi = 2.0e9` 时两者相加超过 `INT_MAX`（约 $2.14 \times 10^9$），触发有符号整数溢出未定义行为（UB）。改写为 `lo + ((hi - lo) >> 1)` 后，差值 `hi - lo` 永不越界。
2. **为什么 `pred(mid)` 为真时写 `hi = mid`**：因为 `mid` 本身是蓝格子，它既可能是我们要找的**第一个**蓝格子，也可能是偏右的蓝格子；把新右开边界设为 `hi = mid`，正好把 `mid` 归入已知蓝区 `[mid, n)`，同时不丢弃它作为最终答案的资格。
3. **为什么 `pred(mid)` 为假时写 `lo = mid + 1`**：因为 `mid` 是红格子，由单调性可知 `mid` 及其左边绝不可能是答案；由于左边界 `lo` 是**闭区间**（包含在待定区内），必须写成 `mid + 1` 才能把已排除的 `mid` 划入红区 `[0, mid + 1)`。
4. **临界长度 `L = 1` 与 `L = 2` 必收敛**：由于 `lo < hi` 且向下取整，`mid` 永远满足 `lo <= mid < hi`。哪怕只剩 1 个元素（`hi = lo + 1`，`mid = lo`），走真分支得 `hi = lo`，走假分支得 `lo = lo + 1 = hi`，区间长度都会瞬间归零退出！

### 2.2 红蓝染色逐步收敛推演

以有序数组 `nums = [1, 2, 4, 5, 5, 5, 8]`（长度 `n = 7`）查找**第一个 `>= 5` 的下标**为例，观察待定区如何一步步夹逼出红蓝分界线：

| 轮次 | 待定区间 `[lo, hi)` | `mid` 下标与值 | `nums[mid] >= 5` | 边界更新动作 | 红区 `[0, lo)` \| 待定 \| 蓝区 `[hi, 7)` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **初始** | `[0, 7)` | — | — | — | 红 `∅` \| 待定 `[0..7)` \| 蓝 `∅` |
| **第 1 轮** | `[0, 7)` | `mid = 3` (`5`) | `true`（染蓝） | `hi = 3` | 红 `∅` \| 待定 `[0..3)` \| 蓝 `[3..7)` |
| **第 2 轮** | `[0, 3)` | `mid = 1` (`2`) | `false`（染红） | `lo = 2` | 红 `[0..2)` \| 待定 `[2..3)` \| 蓝 `[3..7)` |
| **第 3 轮** | `[2, 3)` | `mid = 2` (`4`) | `false`（染红） | `lo = 3` | 红 `[0..3)` \| 待定 `∅` \| 蓝 `[3..7)` |

当第 3 轮结束时，`lo == hi == 3`，循环立即终止：此时 `[0, 3)` 全红（均 `< 5`），`[3, 7)` 全蓝（均 `>= 5`），返回值 `3` 精准命中第一个 `5` 的下标！

### 2.3 四种上下界查询的统一归约表

工程中常见的四种不等号查找，根本不需要改写 `while` 循环内部逻辑，只需利用**互补与相邻下标偏移**全部归约到 `first_true`：

| 查找目标 | 等价红蓝分界思考 | 统一调用公式 | 不存在（越界）判定条件 |
| :--- | :--- | :--- | :--- |
| **第一个 `>= x`**（下界 `lower_bound`） | 蓝区定义为 `a[i] >= x` 的首位置 | `idx = first_true(0, n, a[i] >= x)` | `idx == n`（说明全数组都 `< x`） |
| **第一个 `> x`**（上界 `upper_bound`） | 蓝区定义为 `a[i] > x` 的首位置 | `idx = first_true(0, n, a[i] > x)` | `idx == n`（说明全数组都 `<= x`） |
| **最后一个 `<= x`**（右边界） | `> x` 的**第一个位置往左退 1 格** | `idx = first_true(0, n, a[i] > x) - 1` | `idx == -1`（说明全数组都 `> x`） |
| **最后一个 `< x`** | `>= x` 的**第一个位置往左退 1 格** | `idx = first_true(0, n, a[i] >= x) - 1` | `idx == -1`（说明全数组都 `>= x`） |
| **精确查找 `== x`** | 先找第一个 `>= x`，再验它是否等于 `x` | `idx = first_true(0, n, a[i] >= x)` | `idx == n \|\| a[idx] != x` |

这里有一个极易忽视的细节：求第一个 `> target` 时，请直接写谓词 `a[i] > target`，**千万不要抖机灵写成 `a[i] >= target + 1`**——一旦测试数据传入 `target == INT_MAX`，`target + 1` 会当场触发有符号整数溢出！

### 2.4 从下标二分推广到“二分答案”与“旋转数组”

当题目不再给你现成的有序数组，而是问**“满足某限制条件的最小开销/最大最小值是多少”**（如最小运载能力、爱吃香蕉的珂珂、分割数组最大值）时，按三步建模即可套用同一模板：

1. **找单调检验函数 `check(cap)`**：假设猜一个答案 `cap`，能否在 $O(N)$ 内贪心检验它可不可行？若 `cap` 越小越做不到（`false`）、`cap` 越大越容易做到（`true`），答案空间天然呈 `FFF...TTT` 分布。
2. **定闭区间上下界 `[min_ans, max_ans]`**：分析物理意义上的最小可能解 `min_ans` 与最宽松的最大可能解 `max_ans`。
3. **转半开区间传入模板**：调用 `first_true(min_ans, max_ans + 1, check)`——注意右端是开区间，**必须加 `1`**，否则当唯一合法解恰好等于 `max_ans` 时会被排除在搜索范围外！

同理，对于无重复元素的**旋转排序数组**（如 `[4, 5, 6, 7, 0, 1, 2]`），虽然整体不递增，但以末尾元素 `last = 2` 为参照物，左半段全 `> 2`（红 `false`），右半段全 `<= 2`（蓝 `true`），二段性依然完美成立！

> [!note]- 🔎 进阶拓展：CPU 分支预测惩罚与 Eytzinger 缓存行布局
> - **分支预测失误开销**：标准二分的 `if (pred(mid))` 在随机查询下左右跳转概率接近 50%/50%，CPU 分支预测器几乎沦为抛硬币，每次预测失败冲刷流水线约浪费 15~20 个时钟周期。
> - **无分支 `cmov` 与 Eytzinger 布局**：高频交易与数据库内核常将 `lo = pred ? lo : mid + 1` 编译为无分支条件传送指令 `cmov`，并把有序数组重排成完全二叉树层序（Eytzinger 布局），配合 `__builtin_prefetch` 预取左右孩子缓存行，实测吞吐可提升 2~3 倍。

---

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::max_element(first, last)` | `<algorithm>`（C++98） | 返回区间 `[first, last)` 最大元素的**迭代器**（需 `*` 解引用） | 同族有 `std::min_element`、`std::minmax_element`；空区间返回 `last`，解引用前须判非空 |
| `std::lower_bound` / `std::upper_bound`（正文/追问） | `<algorithm>`（C++98） | 分别返回首个 `>= x`、首个 `> x` 的迭代器；要求区间已按相同规则分区 | 均要求满足严格弱序；**传给 `std::list` 虽能编译，但 `std::advance` 导致指针移动总开销退化为 $O(N)$** |
| `std::accumulate(first, last, init)` | `<numeric>`（C++98） | 按从左到右累加区间元素，返回值类型由**第三参数 `init` 的类型**决定 | **高频坑**：必须写 **`0LL`** 而非 `0`，否则 32 位 `int` 累加会溢出；C++17 同族有 `std::reduce` |
| `std::pair<int, int>`（与结构化绑定 `auto [l1, r1]`） | `<utility>`（C++98；结构化绑定 C++17） | 轻量二元组，成员 `.first`/`.second` | 多返回值场景常用；亦可用 `std::tie`（`<tuple>`）解包 |
| `std::vector<int>`（`size()` / `back()`） | `<vector>`（C++98） | 连续数组，支持 $O(1)$ 随机下标访问（二分前提）；`back()` 取末元素 | 调用 `back()` 前须保证 `!empty()`；下标比较时注意 `size()` 为无符号 `size_t` |
| `std::cout` | `<iostream>`（C++98） | 标准输出流，打印区间边界与二分夹逼轨迹 | 批量输出用 `'\n'` 替代 `std::endl` |
| `std::list` / `std::advance` / `INT_MAX`（正文提及） | `<list>` / `<iterator>` / `<climits>` | 正文用于说明链表二分退化与 `target + 1` 溢出隐患 | 求首个 `> target` 务必直接写 `a[i] > target`，禁止写成 `a[i] >= target + 1` |

### 2. 命令与参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 常见误用与提示 |
| :--- | :--- | :--- |
| `mkdir -p ~/cs-lab/algo-06 && cd ...` | `-p` 递归创建目录且已存在不报错；`&&` 成功后切换目录 | PowerShell 5.1 下请拆开执行或用 `;` |
| `g++ -std=c++20 -O2 -Wall -Wextra` | 启用 C++20（支持结构化绑定等）、二级优化与常用+额外告警 | 写二分答案时建议保留 `-Wall -Wextra` 捕获符号混用 |
| `-O1 -g -fsanitize=undefined,address` | `-O1` 保留清晰栈帧；`-g` 写入源码行号；UBSan+ASan 实时捕获有符号溢出与越界访问 | `exp3_rotated.cpp` 若漏判 `lo == n` 越界访问，ASan 会当场报错 |
| `-o exp1_bounds` / `./exp1_bounds` | `-o` 指定可执行文件名；`./` 显式运行当前目录程序 | 避免覆盖默认 `a.out`，方便三个实验独立重跑 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

下面我们把三个核心应用场景拆成 **3 个互相独立、每个仅 25~30 行的最小可运行实验**，你可以逐个编写、逐个编译观察现象。

### 步骤 0：创建本地实验工作目录

这一步我们在家目录下建立专属的 `algo-06` 实验文件夹并切换进去。

```bash
mkdir -p ~/cs-lab/algo-06 && cd ~/cs-lab/algo-06
```

- **参数与符号解释**：`mkdir -p` 中的 `-p`（parents）表示若父目录 `~/cs-lab` 不存在则一并自动创建，且目录已存在时不报错；`&&` 表示前一条命令成功（退出码为 0）后才执行后面的 `cd` 切换目录。
- **预期效果**：终端当前工作路径变为 `~/cs-lab/algo-06`，无报错输出。

---

### 实验 1：用 `first_true` 统一求有序数组左右边界

把以下代码保存为 `exp1_bounds.cpp`，验证如何仅靠 `first_true` 同时求出重复目标值的起始与结束下标（对应 LeetCode 34）：

```cpp
// 文件：exp1_bounds.cpp
#include <iostream>
#include <utility>
#include <vector>

template <typename Pred>
long long first_true(long long lo, long long hi, Pred pred) {
    while (lo < hi) {
        long long mid = lo + ((hi - lo) >> 1);
        if (pred(mid)) hi = mid;      // mid 是蓝格子，保留 mid 并收缩右开边界
        else           lo = mid + 1;  // mid 是红格子，连同左侧一并丢弃
    }
    return lo;
}

std::pair<int, int> search_range(const std::vector<int>& nums, int target) {
    long long n = static_cast<long long>(nums.size());
    long long left = first_true(0, n, [&](long long i) { return nums[i] >= target; });
    if (left == n || nums[left] != target) return {-1, -1};  // 短路防越界 + 验相等
    long long right = first_true(0, n, [&](long long i) { return nums[i] > target; }) - 1;
    return {static_cast<int>(left), static_cast<int>(right)};
}

int main() {
    std::vector<int> nums = {5, 7, 7, 8, 8, 8, 10};
    auto [l1, r1] = search_range(nums, 8);
    auto [l2, r2] = search_range(nums, 6);
    std::cout << "target=8 -> [" << l1 << ", " << r1 << "]\n";
    std::cout << "target=6 -> [" << l2 << ", " << r2 << "]\n";
}
```

- **代码关键点解读**：
  1. 第 18 行先找第一个 `>= target` 的下标 `left`；第 19 行**必须先写 `left == n`**，利用逻辑或 `||` 短路保护后面的 `nums[left]`，防止全数组 `< target` 时越界崩溃。
  2. 第 20 行找第一个 `> target` 的位置再减 `1`，既然前面已确认 `target` 存在，这里减 `1` 必然精准落在最后一个 `target` 上。

#### 步骤 1.1：编译实验 1 源码

执行以下命令将 `exp1_bounds.cpp` 编译为可执行文件 `exp1_bounds`：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_bounds.cpp -o exp1_bounds
```

- **参数逐个解释**：`-std=c++20` 启用 C++20 标准（支持结构化绑定等现代特性）；`-O2` 开启二级编译优化；`-Wall -Wextra` 打开常用与额外编译警告以排查隐患；`-o exp1_bounds` 指定生成的二进制文件名。
- **预期输出**：编译静默完成，无任何 Warning 或 Error，目录下生成 `exp1_bounds`。

#### 步骤 1.2：运行实验 1 并核对输出

执行编译好的二进制程序：

```bash
./exp1_bounds
```

- **符号解释**：`./` 显式指定执行当前工作目录下的 `exp1_bounds` 程序（Linux 默认不把当前目录放入 `$PATH`）。
- **预期输出与解读**：
  ```text
  target=8 -> [3, 5]
  target=6 -> [-1, -1]
  ```
  第一行表明数组 `{5, 7, 7, 8, 8, 8, 10}` 中 `8` 占据下标 `3` 到 `5`；第二行表明不存在的元素 `6` 在 `nums[left] != target` 处被准确拦截返回 `[-1, -1]`。

---

### 实验 2：二分答案实战——打印最小运载能力的夹逼轨迹

把以下代码保存为 `exp2_answer_bs.cpp`，求解“在 5 天内按顺序运完包裹 `[1..10]` 所需的最小船载重”（LeetCode 1011），并打印每一轮二分的试探过程：

```cpp
// 文件：exp2_answer_bs.cpp
#include <algorithm>
#include <iostream>
#include <numeric>
#include <vector>

int main() {
    std::vector<int> weights = {1, 2, 3, 4, 5, 6, 7, 8, 9, 10};
    int limit_days = 5;
    long long lo = *std::max_element(weights.begin(), weights.end());       // 下界 10：至少装得下最重单件
    long long hi = std::accumulate(weights.begin(), weights.end(), 0LL) + 1; // 半开上界 55 + 1 = 56

    auto can_ship = [&](long long cap) {
        int days = 1;
        long long cur = 0;
        for (int w : weights) {
            if (cur + w > cap) { ++days; cur = 0; }
            cur += w;
        }
        return days <= limit_days;
    };

    while (lo < hi) {
        long long mid = lo + ((hi - lo) >> 1);
        bool ok = can_ship(mid);
        std::cout << "[" << lo << ", " << hi << ") mid=" << mid << " ok=" << ok << "\n";
        if (ok) hi = mid;
        else    lo = mid + 1;
    }
    std::cout << "Min ship capacity = " << lo << "\n";
}
```

- **代码关键点解读**：
  1. 第 10 行下界 `lo = 10`（船再小连 `10` 号包裹都装不上）；第 11 行 `0LL` 保证以 `long long` 累加防溢出，且闭区间上界 `55` **必须 `+ 1` 变成半开上界 `56`**。
  2. `can_ship(cap)` 具有明显单调性：载重 `< 15` 时 5 天运不完（`ok=0`），载重 `>= 15` 时都能运完（`ok=1`）。

#### 步骤 2.1：编译并运行实验 2

这里将编译与运行组合成紧耦合的 2 步命令：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_answer_bs.cpp -o exp2_answer_bs
./exp2_answer_bs
```

- **参数说明**：同实验 1，先生成可执行文件 `exp2_answer_bs`，随后在第二行直接运行它。
- **预期输出与关键字段解读**：
  ```text
  [10, 56) mid=33 ok=1
  [10, 33) mid=21 ok=1
  [10, 21) mid=15 ok=1
  [10, 15) mid=12 ok=0
  [13, 15) mid=14 ok=0
  Min ship capacity = 15
  ```
  重点看第 3 行到第 5 行：当 `mid=15` 测出 `ok=1` 时，`hi` 缩到 `15`（保留 `15` 在蓝区首端）；随后试探 `12` 和 `14` 均为 `ok=0`，`lo` 一路推到 `15` 与 `hi` 会合，6 次检验即从 46 个候选中锁定最优解 `15`。

---

### 实验 3：旋转排序数组搜最小值（附 UBSan 溢出检测器）

把以下代码保存为 `exp3_rotated.cpp`，验证用 `nums[i] <= nums.back()` 红蓝染色法统一处理已旋转和未旋转数组（LeetCode 153）：

```cpp
// 文件：exp3_rotated.cpp
#include <iostream>
#include <vector>

int find_min_rotated(const std::vector<int>& nums) {
    long long lo = 0, hi = static_cast<long long>(nums.size());
    int last = nums.back();  // 参照锚点：最小值右侧（含自身）全部 <= last
    while (lo < hi) {
        long long mid = lo + ((hi - lo) >> 1);
        if (nums[mid] <= last) hi = mid;
        else                   lo = mid + 1;
    }
    return nums[lo];
}

int main() {
    std::cout << "Rotated [4,5,6,7,0,1,2] min = " << find_min_rotated({4, 5, 6, 7, 0, 1, 2}) << "\n";
    std::cout << "Sorted  [1,2,3,4,5]     min = " << find_min_rotated({1, 2, 3, 4, 5}) << "\n";
}
```

- **代码关键点解读**：为什么选 `nums.back()` 而不选 `nums[0]` 当锚点？如果数组根本没旋转（如 `[1, 2, 3, 4, 5]`），所有元素都 `> nums[0]` 会导致分界混乱；而以 `last = 5` 为锚点时，全数组都满足 `<= 5`（全蓝），`first_true` 自然返回下标 `0`（即 `1`），无需任何特判！

#### 步骤 3.1：开启未定义行为检测器（UBSan）编译并运行

在调试下标与算术逻辑时，强烈建议挂上编译器的动态消毒器参数：

```bash
g++ -std=c++20 -O1 -g -fsanitize=undefined,address exp3_rotated.cpp -o exp3_rotated
./exp3_rotated
```

- **参数逐个解释**：`-g` 保留源码行号调试符号；`-fsanitize=undefined,address` 同时开启 **UBSan**（捕获有符号整数溢出、移位越界）和 **ASan**（捕获数组下标越界内存访问）；`-O1` 兼顾消毒器插桩与可读栈帧。
- **预期输出与解读**：
  ```text
  Rotated [4,5,6,7,0,1,2] min = 0
  Sorted  [1,2,3,4,5]     min = 1
  ```
  两类输入均零警告、零越界精准输出最小值。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：手写右边界二分直接抄 `lo = mid`，忘记向上取整导致死循环

```cpp
// ❌ 错误写法：找最后一个 <= target，当 lo = 2, hi = 3 且 a[2] <= target 时，mid 永远算得 2，死循环卡死！
while (lo < hi) {
    int mid = lo + (hi - lo) / 2;
    if (a[mid] <= target) lo = mid;
    else hi = mid - 1;
}

// ✅ 正确写法：绝不写第二套模板！统一归约成“第一个 > target 的下标减 1”
long long idx = first_true(0, n, [&](long long i) { return a[i] > target; }) - 1;
```

- **原因说明**：向下取整除法在区间长度剩 `2`（即 `hi = lo + 1`）时，算出的 `mid` 等于 `lo`；一旦分支执行 `lo = mid`，区间 `[lo, hi]` 纹丝不动陷入无限循环。归约到 `first_true(...) - 1` 可彻底绕开向上取整心智负担。

### 4.2 踩坑 2：拿到 `first_true` 返回值后不判 `idx == n` 直接访问数组

```cpp
// ❌ 错误写法：若数组中所有数都小于 target，first_true 合法返回 n，nums[left] 触发越界读取！
long long left = first_true(0, n, [&](long long i) { return nums[i] >= target; });
if (nums[left] != target) return -1;

// ✅ 正确写法：永远先把 left == n 放在逻辑或左侧拦截越界，再解引用 nums[left]
long long left = first_true(0, n, [&](long long i) { return nums[i] >= target; });
if (left == n || nums[left] != target) return -1;
```

- **原因说明**：半开区间 `[0, n)` 的合法返回范围是闭区间 `[0, n]` 共 `n + 1` 种结果，其中 `n` 代表“整个区间全红（无一满足谓词）”，并不是合法数组下标。

### 4.3 踩坑 3：二分答案把闭区间最大可能值直接传给半开参数 `hi`

```cpp
// ❌ 错误写法：若包裹只有一个 {10} 且 days = 1，真实答案就是 10，但 [10, 10) 为空直接不进循环（或漏掉上界）！
long long lo = max_w, hi = sum_w; // 当答案恰为 sum_w 时搜不到真值

// ✅ 正确写法：闭区间 [min_ans, max_ans] 转换成半开区间 [lo, hi) 时，hi 必须写 max_ans + 1
long long lo = max_w, hi = sum_w + 1;
```

- **原因说明**：在 `[lo, hi)` 模板里，`hi` 是开区间右端点，循环永远不会把 `mid` 取到初始 `hi` 上；若不 `+ 1`，当唯一可行解恰好等于最大上界时就会算错。

---

## 五、自测与面试追问

1. **自测题**：在实数域浮点数二分（例如求 $\sqrt{x}$ 精确到 $10^{-7}$）中，为什么老手不爱写 `while (hi - lo > 1e-8)`，而更喜欢固定循环次数 `for (int step = 0; step < 100; ++step)`？
2. **自测题**：无序数组 `nums` 满足相邻元素不相等，且边界外视为 $-\infty$，如何用 `first_true` 在 $O(\log N)$ 内找到任意一个局部峰值（LeetCode 162）？
3. **面试追问**：C++ 标准库的 `std::lower_bound(lst.begin(), lst.end(), x)` 传入 `std::list<int>` 能编译通过吗？时间复杂度是多少？

> [!tip]- 💡 点击查看解析
> 1. **浮点数二分精度卡死问题**：`double` 仅有 52 位尾数有效位，当待查数值较大（如 $10^{12}$）时，相邻两个可表示浮点数之间的最小间距（ULP）本身就大于 $10^{-8}$，导致算出的 `(lo + hi) / 2` 精确等于 `lo` 或 `hi`，`while` 条件永远无法退出。固定迭代 100 次能把区间缩小 $2^{100} \approx 10^{30}$ 倍，早已触及 IEEE 754 硬件精度极限且 100% 保证终止。
> 2. **寻找局部峰值归约**：对下标区间 `[0, n - 1)` 定义谓词 `pred(i): nums[i] > nums[i + 1]`。若 `nums[mid] > nums[mid + 1]` 说明 `mid` 处在下坡，左半区（含 `mid`）必存在峰顶，缩 `hi = mid`；反之处于上坡，右半区 `[mid + 1, n - 1]` 必存在峰顶，缩 `lo = mid + 1`。最终返回的 `lo` 必为峰值下标。
> 3. **`std::list` 调 `std::lower_bound` 陷阱**：**能编译通过**（因为 `std::lower_bound` 仅约束 `ForwardIterator` 前向迭代器），元素**比较次数**确实是 $O(\log N)$，但链表不支持随机跳转，每次取中点内部调用 `std::advance` 都要顺着指针一步步走，**指针移动总次数是 $O(N)$**，整体退化为线性时间！

---

## 六、本课通关打卡

- [ ] 我能默写出 10 行 `first_true(lo, hi, pred)` 半开区间模板，并用循环不变量解释为什么 `L = 1` 时不会死循环。
- [ ] 我已独立编译运行 `exp1_bounds`、`exp2_answer_bs`、`exp3_rotated` 三个实验，掌握了四类上下界归约公式与半开上界 `+ 1` 规则。
- [ ] 我记住了 `left == n` 短路防越界检查，以及绝不把 `> target` 改写成易溢出的 `>= target + 1`。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]]
- **下一课**：[[ALGO-07_二叉树BST红黑树直觉与TopK堆]]
- **进度打勾**：[[00_学习总控台(MOC)#08. 数据结构与算法（10 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

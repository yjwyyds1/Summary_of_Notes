---
id: ALGO-02
title: 数组前缀和差分与双指针滑动窗口
aliases:
  - ALGO-02
  - 前缀和与差分
  - 双指针
  - 滑动窗口模板
module: 08_数据结构与算法(Hello算法+labuladong解题框架)
source_books:
  - "《labuladong 的算法笔记》数组双指针篇"
  - "《代码随想录》数组章节"
  - "《Hello 算法》第 4 章"
prerequisites:
  - "[[ALGO-01_复杂度均摊分析与循环不变量]]"
status: todo
estimated_minutes: 45
tags:
  - 数组
  - 前缀和
  - 差分数组
  - 滑动窗口
  - 双指针
---

# ALGO-02：数组前缀和差分与双指针滑动窗口

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底掌握前缀和、差分数组与半开区间 `[left, right)` 滑动窗口三大 $O(N)$ 降维武器，明确各自的数学不变量与适用边界，独立手写零边界特判的工业级数组与子串模板。
> - **上一课**：[[ALGO-01_复杂度均摊分析与循环不变量]] ｜ **下一课**：[[ALGO-03_链表虚拟头节点与快慢指针环检测]]
> - **跨学科联动**：[[CSAPP-06_Cache_Line组相联映射与局部性优化]] · [[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在长度为 $N = 10^5$ 的数组上做区间统计或子串搜索时，最朴素的暴力双重循环往往直接触发超时（TLE）：

1. **高频区间求和痛点**：若有 $Q = 10^5$ 次查询，每次都用 `for` 循环把 `nums[l..r]` 累加一遍，总耗时高达 $O(N \times Q) = 10^{10}$ 次运算。**前缀和**预先花 $O(N)$ 记下“从头到每一天为止的累计总账”，此后查任意 3 月到 8 月的总开销，只需 `8月底累计 - 2月底累计` 一次减法 $O(1)$ 得出。
2. **高频区间增减痛点**：若要对区间 `[l, r]` 批量加减同一个数 $Q$ 次，每次逐格修改又是 $O(N \times Q)$。**差分数组**像“公交车上下客记录”：第 `l` 站上车 5 人、第 `r + 1` 站下车 5 人，每次只需改起止两个刻度（$O(1)$），最后从头累加一遍就能还原每站车上人数。
3. **子数组 子串搜索痛点**：枚举所有起止端点 `(l, r)` 有 $O(N^2)$ 种组合。当区间特征具备**单调性**（右扩必然更易满足条件、左缩必然更难满足条件）时，**滑动窗口**像一把只向右推的游标卡尺：左右指针绝不回退，最多各扫数组一遍，将时间复杂度死死压在 $O(N)$。

**适用边界（何时绝对不能硬套）**：
- **数组含负数时滑动窗口立刻失效**：滑入负数会让窗口和变小、滑出负数反而让窗口和变大，单调性彻底崩塌，此时必须改用**前缀和 + 哈希表**（求精确和 $K$）或**前缀和 + 单调队列**（求和 $\ge K$ 最短窗口）。
- **高频修改与高频查询交替出现时**：前缀和修改一次要重算后面全部元素（$O(N)$），差分查询一次要从头累加（$O(N)$）；若两者交替执行，必须升级为树状数组或线段树（读写均为 $O(\log N)$）。

> [!summary] ⚡ 核心结论
> 1. **前缀和与差分互为逆运算**：前缀和将静态数组的区间求和降至 $O(1)$；差分将离线批量区间加减降至 $O(1)$，对差分数组求前缀和即可还原原数组。
> 2. **数组开 `n + 1` 消除边界特判**：前缀和令 `pre[0] = 0`，任意闭区间 `[l, r]` 之和统一为 `pre[r + 1] - pre[l]`；差分多开第 `n` 号槽位，免去 `if (r + 1 < n)` 判断。
> 3. **滑动窗口必用左闭右开 `[left, right)`**：初始 `left = 0, right = 0` 时窗口长度 `right - left == 0` 恰好为空，扩张（`s[right++]`）与收缩（`s[left++]`）完全对称。
> 4. **更新答案的时机由目标决定**：求**最短**合法窗口，在收缩 `while` 循环**内部**（窗口刚达标、尚未破坏时）更新；求**最长**合法窗口，在收缩 `while` 循环**外部**（不合法元素刚踢完时）更新。

---

## 二、核心原理分步讲透

### 2.1 前缀和与差分：为什么统一开 `n + 1` 长度？

如果定义 `pre[i]` 为 `nums[0..i]` 之和，那么查询 `[0, r]` 时不能减 `pre[-1]`，每次都要写 `l == 0 ? pre[r] : pre[r] - pre[l - 1]`。工程上统一把 `pre` 数组长度开为 `n + 1`，规定 **`pre[i]` 表示前 `i` 个元素 `nums[0..i-1]` 之和**（即 `pre[0] = 0`）：

- 构造递推式：`pre[i + 1] = pre[i] + nums[i]`（$0 \le i < n$）。
- 闭区间 `[l, r]` 求和公式：`pre[r + 1] - pre[l]`。当 `l = 0` 时自动变成 `pre[r + 1] - pre[0]`，零分支特判！

同理，差分数组定义 `diff[0] = nums[0]`，`diff[i] = nums[i] - nums[i - 1]`。当我们把 `diff[l] += val` 时，对其求前缀和会让从下标 `l` 到末尾的所有元素全部抬高 `val`；为了把抬高范围截断在 `r`，只需在下一格执行 `diff[r + 1] -= val` 抵消增量。把 `diff` 开成 `n + 1` 长度后，即便 `r == n - 1`，写入 `diff[n]` 也完全合法：

```mermaid
flowchart TD
    subgraph Pre["前缀和 pre (长度 n+1 = 6): sum(1..3) = pre[4] - pre[1] = 9 - 3 = 6"]
        direction TB
        P0["pre[0]=0"] --> P1["pre[1]=3"] --> P2["pre[2]=4"] --> P3["pre[3]=8"] --> P4["pre[4]=9"] --> P5["pre[5]=14"]
    end
    subgraph Diff["差分增量 diff (长度 n+1 = 6): 对闭区间 [1, 3] 批量 +2"]
        direction TB
        D0["diff[0]=0"] --> D1["diff[1]=+2 (起点抬高)"] --> D2["diff[2]=0"] --> D3["diff[3]=0"] --> D4["diff[4]=-2 (r+1 处抵消)"] --> D5["diff[5]=0 (哨兵防越界)"]
    end
```

| 下标 `idx` | `0` | `1` | `2` | `3` | `4` | `5`（`n+1` 哨兵位） | 核心公式验证 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **原数组 `nums`** | `3` | `1` | `4` | `1` | `5` | — | 长度 $n = 5$ |
| **前缀和 `pre`** | `0` | `3` | `4` | `8` | `9` | `14` | `sum[1..3] = pre[4] - pre[1] = 6` |
| **差分对 `[1,3]` 加 2** | `0` | **`+2`** | `0` | `0` | **`-2`** | `0` | `diff[1] += 2, diff[4] -= 2` |

### 2.2 前缀和 + 哈希表：如何攻克含负数子数组求和？

假设 `nums = [1, -1, 2]`，求“和等于 `2` 的连续子数组个数”。如果硬套滑动窗口，当窗口吃进 `1, -1, 2` 凑够 `2` 后，左指针右移吐出 `1` 变成 `[-1, 2]`（和为 `1`），此时右指针已到尽头，算法提前结束，直接漏掉了 `[2]` 这个合法解！

正确的代数降维思路是：以当前遍历位置为右端点，记当前滚动前缀和为 `sum`。若历史上某个更早位置的前缀和 `pre_left` 满足：
$$\text{sum} - \text{pre\_left} = k \iff \text{pre\_left} = \text{sum} - k$$
就说明两者之间的子数组之和恰好等于 `k`。我们用一个哈希表 `prefix_cnt` 记录**每个历史前缀和出现过的次数**，每走到一个新元素只需严格按顺序做两件事：
1. **先查询**：查 `prefix_cnt` 中 `sum - k` 出现了几次，直接累加进答案（若先插入再查询，当 `k == 0` 时会把 `sum - 0 == sum` 自身匹配上，误把长度为 0 的空子数组算进去）。
2. **后登记**：执行 `++prefix_cnt[sum]`。循环开始前必须预置 **`prefix_cnt[0] = 1`**，代表“还没选任何元素时空前缀和为 0 出现过 1 次”，否则所有从下标 `0` 开始且和恰好等于 `k` 的子数组都会漏统计。

### 2.3 半开区间 `[left, right)` 滑动窗口状态机

```mermaid
flowchart TD
    A["初始化 left = 0, right = 0, valid = 0"] --> B{"right < s.size() ?"}
    B -- "否 (扫描完毕)" --> Z["返回全局最优子串"]
    B -- "是" --> C["右扩窗口: 取出 c = s[right], 执行 right++"]
    C --> D["更新窗口计数 win[c] 与达标种类数 valid"]
    D --> E{"满足收缩条件? (如 valid == required)"}
    E -- "是" --> F["求最短窗口: 在收缩前更新最优解 (right - left)"]
    F --> G["左缩窗口: 取出 d = s[left], 执行 left++"]
    G --> H["对称撤销计数 win[d] 与达标种类数 valid"]
    H --> E
    E -- "否" --> I["求最长窗口: 在不合法元素踢净后更新最优解"]
    I --> B
```

为什么强烈推荐左闭右开 `[left, right)` 而不是双闭 `[left, right]`？
- **初始状态自然**：`left = 0, right = 0` 表示区间 `[0, 0)` 不含任何字符，窗口长度公式恒为 **`right - left`**（无须到处 `+ 1`）。
- **进出严格镜像对称**：入窗写 `c = s[right++]`，先判定 `++win[c] == need[c]` 再 `++valid`；出窗写 `d = s[left++]`，先判定 `win[d]-- == need[d]` 再 `--valid`。只要这两段代码像照镜子一样对齐，状态统计绝不会错乱。

### 2.4 数组高频套路选型对比表

| 算法套路 | 典型适用问题 | 时间 空间复杂度 | 核心前提与工程红线 |
| :--- | :--- | :--- | :--- |
| **一维 二维前缀和** | 数组不变，多次查子区间或子矩阵和 | 预处理 $O(N)$，单次查询 $O(1)$ | 累加和必须用 `long long` 防止 `int` 溢出 |
| **差分数组** | 多次对区间 `[l, r]` 批量加减，最后统一看结果 | 单次修改 $O(1)$，还原 $O(N)$ | 数组长度开 `n + 1`，让 `diff[r + 1]` 永不越界 |
| **前缀和 + 哈希表** | 含负数数组中，和等于 $K$ 的子数组个数 | 时间 $O(N)$，空间 $O(N)$ | 必写 `prefix_cnt[0] = 1`，严格“先查后插” |
| **同向滑动窗口** | 最小覆盖子串、无重复字符的最长子串 | 时间 $O(N)$，空间 $O(\vert\Sigma\vert)$ | **必须满足单调性**（数值题要求元素非负） |
| **左右对撞双指针** | 有序数组两数之和、盛最多水的容器、接雨水 | 时间 $O(N)$，空间 $O(1)$ | 依赖数组有序性或两侧短板决定的淘汰单调性 |

> [!note]- 🔎 进阶拓展：L1 Cache 栈上桶优化与视觉二维积分图
> - **栈上定长数组替代哈希表**：做 ASCII 字符串滑窗时，不要用 `std::unordered_map<char, int>`（每次哈希计算加堆节点跳转易引发 Cache Miss）。直接在栈上开 `std::array<int, 256> win{}`（仅占 1 KB，16 条 Cache Line），全程命中 L1d Cache，实测吞吐快 10~20 倍（详见 [[CSAPP-06_Cache_Line组相联映射与局部性优化]]）。
> - **二维前缀和（Integral Image 积分图）**：图像处理中常把二维矩阵预处理成 `pre[i + 1][j + 1] = pre[i][j + 1] + pre[i + 1][j] - pre[i][j] + mat[i][j]`，此后任意大小矩形框的像素和都能用 4 个角点加减在 $O(1)$ 内算出。

---

## 本章用到的头文件、库接口与命令参数速查

以下短片段使用 C++17。列出的头文件放在程序开头，其余语句放进 `main` 函数。同一小节中说明「接着」的片段延续前面的变量。

### `std::array` 保存定长计数

`<array>` 从 C++11 起提供定长数组。下例为每个可能的字节值准备一个计数槽。

```cpp
#include <array>
std::array<int, 256> counts{};
unsigned char letter = static_cast<unsigned char>('A');
++counts[letter];  // 字符 A 对应槽位从 0 变成 1
```

`{}` 将全部 `int` 元素初始化为零。此例按 8 位字节环境设计。输入字符可能是负的 `char`，作为下标前转成 `unsigned char`。

### `std::vector` 建立前缀和

`<vector>` 提供动态数组。构造时指定元素个数和初始值。

```cpp
#include <vector>
std::vector<long long> prefix(4, 0);  // [0, 0, 0, 0]
prefix[1] = 2;
prefix[2] = prefix[1] + 3;
prefix[3] = prefix[2] + 4;          // [0, 2, 5, 9]
```

`(4, 0)` 创建四个初值为零的元素。原数组三个数多加一个空前缀后，可用 `prefix[3] - prefix[1]` 求下标 1 到 2 的和，结果为 7。宽整数扩大可表示范围，累加仍需保证不超出 `long long` 范围。比较两个相同元素类型的 `vector` 可以用 `==`，它按顺序比较元素。

### `unordered_map::find` 查询已有前缀和

`<unordered_map>` 从 C++11 起提供哈希映射。

```cpp
#include <unordered_map>
std::unordered_map<long long, int> frequency;
frequency.reserve(8);
frequency[0] = 1;
auto it = frequency.find(0);
int count = it != frequency.end() ? it->second : 0;  // 1
```

`reserve(8)` 为预计的元素个数安排桶容量。`find(0)` 查找键 `0`，找到时迭代器的 `second` 是对应次数，找不到则等于 `end()`。查询不会新增键。

### `unordered_map::operator[]` 更新次数

接着上面的 `frequency`。

```cpp
++frequency[5];  // 键 5 原来不存在，先创建值 0，再加到 1
++frequency[5];  // 值变为 2
```

方括号找不到键时会插入新项。只需要判断键是否存在时，使用 `find`，C++20 也可使用 `frequency.contains(5)`。

### `string::substr` 按起点和长度截取

`<string>` 提供字符串。

```cpp
#include <string>
std::string text = "abcdef";
std::string part = text.substr(1, 3);  // "bcd"
```

第一个参数是起点下标，第二个参数是长度。`text.size()` 返回字符单元个数，`substr` 返回新的字符串副本。C++17 的 `std::string_view` 可以借用原文字，但使用时原文字必须仍然有效。

### `INT_MAX` 表示当前平台的整数上界

`<climits>` 提供 `INT_MAX` 和 `INT_MIN`。

```cpp
#include <climits>
int best_length = INT_MAX;
// 找到长度 3 时，best_length = 3
```

`INT_MAX` 是当前实现中 `int` 的最大值，常见值为 2147483647。它可作为尚未找到答案的标记，不要在其上加一。同一头文件还提供 `LLONG_MAX` 和 `LLONG_MIN`，`<limits>` 则提供 `std::numeric_limits<int>::max()`。

本课使用的 `assert` 和 `std::cout` 已在 [[ALGO-01_复杂度均摊分析与循环不变量]] 介绍。

### 结构化绑定读取三个字段

```cpp
#include <array>
std::array<int, 3> update{1, 2, 5};
const auto& [left, right, value] = update;
// left 为 1，right 为 2，value 为 5
```

这是 C++17 语法，三个名字按数组下标顺序引用原数组的元素。此处用 `const` 进行只读访问。

### 带初始化的 `if` 限制变量作用域

接着前面的 `frequency` 例子。

```cpp
if (auto found = frequency.find(5); found != frequency.end()) {
    int count_for_five = found->second;  // 2
}
```

分号之前先执行查询，之后检查是否找到。变量 `found` 的作用域在整个 `if` 语句内。这种写法从 C++17 起可用。

本节对照了 [std::array](https://en.cppreference.com/w/cpp/container/array)、[unordered_map::find](https://en.cppreference.com/w/cpp/container/unordered_map/find) 和 [string::substr](https://en.cppreference.com/w/cpp/string/basic_string/substr)，2026-12-24 核验。

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

我们将本课三个核心算法拆分为 **3 个独立最小可运行实验**，每看懂一个模板就能立刻在终端编译验证。

### 步骤 1：创建本地实验工作目录

这一步在用户主目录下创建本课专属实验文件夹，并进入该目录准备编写源码。

```bash
mkdir -p ~/cs-lab/algo02-array-window && cd ~/cs-lab/algo02-array-window
```

- **参数与符号逐个解释**：
  - `mkdir -p`：创建目录，`-p`（parents）表示若父目录 `~/cs-lab` 不存在则一并自动创建，且目录已存在时不会报错。
  - `~`：展开为当前登录用户的家目录（如 `/home/ubuntu`）。
  - `&&`：逻辑与连接符，只有前一条 `mkdir` 执行成功（退出码为 `0`），才会继续执行后面的 `cd` 切换目录。
- **预期输出**：终端无报错输出，命令提示符路径变为 `~/cs-lab/algo02-array-window`。

---

### 实验 1：差分数组 $O(1)$ 区间增减与前缀和查询（`exp1_diff_array.cpp`）

在当前目录下新建 `exp1_diff_array.cpp`，演示如何对全 0 数组做 3 次区间增减，再用前缀和 $O(1)$ 查询任意区间和：

```cpp
#include <array>
#include <cassert>
#include <iostream>
#include <vector>

int main() {
    const int n = 5;
    // 1. 差分数组开 n + 1 = 6 长度，第 5 号下标充当右边界哨兵槽位
    std::vector<int> diff(n + 1, 0);
    const std::vector<std::array<int, 3>> updates = {{1, 3, 2}, {2, 4, 3}, {0, 2, -2}};

    for (const auto& [l, r, val] : updates) {
        diff[l] += val;      // 从下标 l 起整体抬高 val
        diff[r + 1] -= val;  // 从下标 r + 1 起撤销抬高，即使 r == 4 写 diff[5] 也不越界
    }

    // 2. 对 diff 求滚动前缀和还原真实数组 nums，同时构造 n + 1 长度的前缀和 pre
    std::vector<int> nums(n, 0);
    std::vector<long long> pre(n + 1, 0);
    for (int i = 0; i < n; ++i) {
        nums[i] = (i == 0 ? 0 : nums[i - 1]) + diff[i];
        pre[i + 1] = pre[i] + nums[i];
    }

    // 3. O(1) 查询闭区间 [1, 3] 的元素和：nums[1] + nums[2] + nums[3] = 0 + 3 + 5 = 8
    long long range_sum = pre[3 + 1] - pre[1];
    assert((nums == std::vector<int>{-2, 0, 3, 5, 3}) && range_sum == 8);

    std::cout << "Restored nums: ";
    for (int x : nums) std::cout << x << ' ';
    std::cout << "| sum[1..3] = " << range_sum << '\n';
    return 0;
}
```

- **代码逐段解读**：
  - `updates` 中的 `{2, 4, 3}` 直接触碰到数组最右端 `r = 4`。正因为 `diff` 开了 `n + 1 = 6` 个槽位，`diff[4 + 1] -= 3` 安全落入 `diff[5]`，省去了循环内的分支判断。
  - `pre` 同样采用 `n + 1` 长度，查询 `[1, 3]` 直接写 `pre[4] - pre[1]`，下标映射清晰统一。

#### 步骤 2：编译实验 1 源码

这一步调用 GCC 编译器将 `exp1_diff_array.cpp` 编译为可执行程序 `exp1`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_diff_array.cpp -o exp1
```

- **参数与符号逐个解释**：
  - `-std=c++20`：启用 C++20 标准（支持结构化绑定 `const auto& [l, r, val]` 等现代语法）。
  - `-O2`：开启二级编译优化，贴近线上真实运行性能。
  - `-Wall -Wextra`：打开常用与额外编译告警，帮助第一时间捕获符号混用或未初始化变量。
  - `-o exp1`：指定输出的二进制可执行文件名为 `exp1`（不加 `-o` 默认生成 `a.out`）。
- **预期输出**：终端无任何告警或报错，当前目录下生成可执行文件 `exp1`。

#### 步骤 3：运行实验 1 并核对输出

这一步运行刚才编译好的 `exp1` 二进制文件，验证差分还原结果与区间和。

```bash
./exp1
```

- **参数与符号逐个解释**：`./` 显式告诉 Shell 在当前工作目录下查找并执行 `exp1`（Linux 默认不会在当前目录搜索命令）。
- **预期输出与关键字段解读**：
  ```text
  Restored nums: -2 0 3 5 3 | sum[1..3] = 8
  ```
  - `Restored nums: -2 0 3 5 3`：初始 `[0,0,0,0,0]` 依次经历 `[1..3]+2`、`[2..4]+3`、`[0..2]-2` 叠加后的精确结果。
  - `sum[1..3] = 8`：`0 + 3 + 5 = 8`，验证了 `pre[r + 1] - pre[l]` 公式正确且 `assert` 断言全部通过。

---

### 实验 2：前缀和 + 哈希表攻克含负数数组（`exp2_prefix_hash.cpp`）

新建 `exp2_prefix_hash.cpp`，验证滑动窗口无法处理的含负数数组 `{1, -1, 2, 1, -1, 2}` 中和为 `2` 的子数组计数：

```cpp
#include <cassert>
#include <iostream>
#include <unordered_map>
#include <vector>

int subarray_sum_equals_k(const std::vector<int>& nums, int k) {
    std::unordered_map<long long, int> prefix_cnt;
    prefix_cnt.reserve(nums.size() + 1);
    prefix_cnt[0] = 1;  // 空前缀（前 0 个元素）和为 0，预置出现 1 次

    long long sum = 0;
    int ans = 0;
    for (int x : nums) {
        sum += x;
        // 先查历史前缀：寻找是否存在 pre_left == sum - k
        if (auto it = prefix_cnt.find(sum - k); it != prefix_cnt.end()) {
            ans += it->second;
        }
        // 后记当前前缀：绝不能放到 find 之前，否则 k == 0 时会把空子数组算进去
        ++prefix_cnt[sum];
    }
    return ans;
}

int main() {
    std::vector<int> nums = {1, -1, 2, 1, -1, 2};
    int cnt = subarray_sum_equals_k(nums, 2);
    assert(cnt == 7);
    std::cout << "Subarrays with sum == 2: count = " << cnt << '\n';
    return 0;
}
```

- **代码逐段解读**：
  - 7 个合法子数组分别是：`[1,-1,2]`（0..2）、`[1,-1,2,1,-1]`（0..4）、`[-1,2,1]`（1..3）、`[2]`（2..2）、`[2,1,-1]`（2..4）、`[1,-1,2]`（3..5）、`[2]`（5..5）。
  - **动手小验证**：若你把 `prefix_cnt[0] = 1;` 注释掉重跑，`cnt` 会变成 `5`（漏掉了 `0..2` 和 `0..4` 两个从头开始的子数组），触发 `assert` 失败。

#### 步骤 4：编译并运行实验 2

这一步将 `exp2_prefix_hash.cpp` 编译为 `exp2` 并在成功后立即运行。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_prefix_hash.cpp -o exp2 && ./exp2
```

- **参数与符号逐个解释**：前半段 `g++` 编译生成 `exp2`；`&&` 保证一旦编译出错则中止，绝不误跑旧版本二进制文件；`./exp2` 启动测试。
- **预期输出与关键字段解读**：
  ```text
  Subarrays with sum == 2: count = 7
  ```
  - `count = 7`：正负抵消产生的多个等和前缀被哈希表计数。

---

### 实验 3：半开区间滑动窗口求最小覆盖子串（`exp3_sliding_window.cpp`）

新建 `exp3_sliding_window.cpp`，实现 LeetCode 76 最小覆盖子串的栈上定长桶 $O(\vert s\vert + \vert t\vert)$ 模板：

```cpp
#include <array>
#include <cassert>
#include <climits>
#include <iostream>
#include <string>

std::string min_window(const std::string& s, const std::string& t) {
    std::array<int, 256> need{}, win{};
    int required = 0;  // t 中包含的不同字符种类数
    for (unsigned char c : t) {
        if (need[c]++ == 0) ++required;
    }

    int left = 0, right = 0, valid = 0;  // 半开区间 [left, right)
    int best_start = 0, best_len = INT_MAX;

    while (right < static_cast<int>(s.size())) {
        unsigned char c = static_cast<unsigned char>(s[right++]);
        if (need[c] > 0 && ++win[c] == need[c]) {
            ++valid;  // 字符 c 的数量恰好凑齐时，达标种类数 +1
        }

        while (valid == required) {
            if (right - left < best_len) {
                best_start = left;
                best_len = right - left;
            }
            unsigned char d = static_cast<unsigned char>(s[left++]);
            if (need[d] > 0 && win[d]-- == need[d]) {
                --valid;  // 字符 d 踢出前恰好压线达标，踢出后破坏达标态
            }
        }
    }
    return best_len == INT_MAX ? "" : s.substr(best_start, best_len);
}

int main() {
    std::string res = min_window("ADOBECODEBANC", "ABC");
    assert(res == "BANC");
    std::cout << "Min window cover: \"" << res << "\" (len = " << res.size() << ")\n";
    return 0;
}
```

- **代码逐段解读**：
  - 为什么用 `required` 和 `valid` 按“字符种类”计数？若 `t = "AABC"`，则 `required = 3`（A、B、C 三种）。当窗口内第 3 个 `'A'` 进来时，`++win['A']` 为 `3 != need['A'](2)`，`valid` 不会重复自增，保证 `valid == required` 充要等价于所有字符均已凑齐。

#### 步骤 5：挂载地址与未定义行为消毒器编译运行实验 3

这一步开启 ASan 与 UBSan 动态检测器编译并运行 `exp3`，严查数组下标越界与整数溢出。

```bash
g++ -std=c++20 -g -fsanitize=address,undefined exp3_sliding_window.cpp -o exp3 && ./exp3
```

- **参数与符号逐个解释**：
  - `-g`：写入调试符号表，一旦触发越界可打印精确到源码第几行的调用栈。
  - `-fsanitize=address,undefined`：同时挂载 AddressSanitizer（捕获栈 堆内存越界）和 UndefinedBehaviorSanitizer（捕获有符号溢出、负下标等未定义行为）。
- **预期输出与关键字段解读**：
  ```text
  Min window cover: "BANC" (len = 4)
  ```
  - 消毒器零报错退出，窗口从首个合法解 `"ADOBEC"`（长度 6）一路右推收缩，最终锁定全局最短子串 `"BANC"`（长度 4）。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：对含负数的数组硬套滑动窗口求区间和

- ❌ **错误写法**：
  ```cpp
  // 试图在含负数数组上维护 sum <= k 的窗口
  while (sum > k) { sum -= nums[left++]; }
  ```
- ✅ **正确写法**：
  ```cpp
  // 切换为前缀和 + 哈希表（精确和 == k）或前缀和 + 单调队列（和 >= k）
  if (auto it = prefix_cnt.find(sum - k); it != prefix_cnt.end()) ans += it->second;
  ```
- **原因说明**：滑动窗口得以在 $O(N)$ 工作的唯一根基是单调性。一旦数组里存在负数，当 `sum > k` 时移动 `left` 若踢出一个负数，`sum` 反而变得更大；或者后面还有一个 `-100` 能把当前超标的窗口直接拉回 `k`，提前右移 `left` 会永久漏掉最优解。

### 4.2 踩坑 2：直接拿有符号 `char` 充当计数数组下标导致栈越界

- ❌ **错误写法**：
  ```cpp
  int win[128] = {0};
  for (char c : s) { win[c]++; }  // 遇到非 ASCII 字节时 c < 0，直接写坏栈帧！
  ```
- ✅ **正确写法**：
  ```cpp
  std::array<int, 256> win{};
  for (unsigned char c : s) { win[c]++; }  // 严格落在 [0, 255] 安全区间
  ```
- **原因说明**：在 x86-64 Linux/Windows 上，`char` 默认是有符号类型（范围 `-128 ~ 127`）。如果输入字符串混入 UTF-8 中文字符或扩展字节，高位为 `1` 的字节会被当成负数，访问 `win[-60]` 直接改写数组前方的栈内存，触发隐蔽崩溃。

### 4.3 踩坑 3：前缀和累加器误用 32 位 `int` 触发有符号溢出 UB

- ❌ **错误写法**：
  ```cpp
  int sum = 0;  // 10^5 个 10^5 相加达 10^10，远超 INT_MAX (约 2.14 * 10^9)
  ```
- ✅ **正确写法**：
  ```cpp
  long long sum = 0;  // 64 位有符号整数上限约 9.22 * 10^18，彻底杜绝累加溢出
  ```
- **原因说明**：C++ 标准规定有符号整数溢出属于未定义行为（Undefined Behavior），开启 `-O2` 优化后编译器甚至可能据此直接删掉你的分支判断，线上偶发错解极难排查。

---

## 五、自测与面试追问

### 追问 1：在“和为 $K$ 的子数组”中，如果把 `++prefix_cnt[sum]` 写到 `find(sum - k)` 前面，什么输入下必错？
### 追问 2：同样是含负数数组，求“和等于 $K$ 的子数组个数”（LeetCode 560）与求“和至少为 $K$ 的最短子数组”（LeetCode 862）为什么解法不同？
### 追问 3：如何在 $O(1)$ 额外空间下，用快慢双指针原地删除有序数组中的重复项（LeetCode 26）？
---

> [!tip]- 💡 点击查看解析
> 1. 当目标 **`k == 0`** 时必错！
>    此时 `sum - k == sum`。若先把当前位置的 `sum` 插入哈希表再查询，刚插进去的自己立刻就会被 `find(sum)` 查出来，相当于把“从当前位置后一格到当前位置”的长度为 0 的**空子数组**算成了合法解，导致最终答案凭空多出 `nums.size()`。
> 2. **和等于 $K$（等式匹配）**：利用 `pre[l] == sum - K` 是点对点的精确键值查找，哈希表 $O(1)$ 即可命中。
>    - **和 $\ge K$（不等式匹配）**：条件变成 `pre[l] <= sum - K` 且要求 `r - l` 尽量小。哈希表无法高效回答“小于等于某值且下标最大的键在哪里”，因此需要用**单调递增双端队列**维护候选前缀和 `pre[l]`（若某旧前缀比新前缀更大且更靠左，它永无可能成为更优左端点，直接从队尾淘汰）。
> 3. 维护循环不变量：**闭区间 `nums[0..slow]` 始终是已去重的严格递增前缀**，`fast` 负责在前方探路寻找新元素：
>    ```cpp
>    int remove_duplicates(std::vector<int>& nums) {
>        if (nums.empty()) return 0;
>        int slow = 0;
>        for (int fast = 1; fast < static_cast<int>(nums.size()); ++fast) {
>            if (nums[fast] != nums[slow]) {
>                nums[++slow] = nums[fast];
>            }
>        }
>        return slow + 1;  // 新长度即为慢指针下标 + 1
>    }
>    ```

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 数组和链表在随机访问、头尾插删上的时间复杂度有什么区别？为什么数组缓存更友好？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：数组随机访问 $O(1)$、中间插删 $O(N)$；链表随机访问 $O(N)$、已知节点指针时插删 $O(1)$；数组因内存连续而对 CPU 缓存极度友好。
> - **原理解释**：数组元素在内存中紧挨着存放，下标访问只需 `base + i * sizeof(T)` 一次地址计算，CPU 预取器也会把相邻数据整条装入缓存行（Cache Line，常见 64 字节）。链表节点分散在堆内存中，靠指针逐跳追踪，容易触发缓存未命中（Cache Miss）。
> - **常见误区**：误以为“链表插入永远比数组快”。如果还得先花 $O(N)$ 查找插入位置，或者只是尾部插入，连续内存的 `std::vector` 往往更快。

### 2. [基础必答] 前缀和数组和差分数组分别适合解决什么问题？二者是什么关系？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：前缀和适合**数组不变、高频查询区间和**；差分数组适合**高频给区间加上同一个增量、最后统一还原**；二者互为逆运算。
> - **原理解释**：设前缀和 `pre[i]` 为前 `i` 个元素之和，则区间 `[l, r)` 的和只需 `pre[r] - pre[l]`（$O(1)$）。差分数组满足 `diff[i] = a[i] - a[i - 1]`，对 `[l, r]` 全部加 `delta` 只需 `diff[l] += delta` 和 `diff[r + 1] -= delta`（$O(1)$），最后对 `diff` 求一次前缀和即可还原整个数组。
> - **常见误区**：把前缀和直接用于“一边频繁单点修改、一边频繁区间求和”的场景——每次单点修改都得重算后面的前缀和，退化为 $O(N)$（这类场景应改用树状数组或线段树）。

### 3. [易混辨析] 对撞双指针和滑动窗口（同向双指针）各自的前提条件是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：对撞双指针（左右向中间夹逼）通常依赖**数组有序**或单调的边界贡献；滑动窗口要求**窗口扩张或收缩时满足单调性**。
> - **原理解释**：例如有序数组两数之和，若 `nums[l] + nums[r] > target`，因数组有序，唯一能减小总和的选择是 `r--`。而在滑动窗口求“最短满足和 $\ge K$ 的非负子数组”时，右移 `right` 必然让窗口和不减、左移 `left` 必然让窗口和不增，所以两个指针都不会回头，总时间复杂度 $O(N)$。
> - **常见误区**：在未排序数组上直接套用对撞双指针找两数之和，或在包含负数的数组上用滑动窗口维护窗口和。

### 4. [机制追问] 为什么滑动窗口明明有 `for` 里套 `while` 两层循环，时间复杂度却依然是 $O(N)$ 而不是 $O(N^2)$？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：因为 `left` 和 `right` 两个指针都**只向右单调移动、绝不回退**，每个元素最多进窗口一次、出窗口一次。
> - **原理解释**：复杂度不能只看代码缩进了几层循环，而要看核心操作的总执行次数。在整个 `for` 过程中，`right` 最多走 $N$ 步，内层 `while` 中 `left` 在所有外层轮次累加起来最多也只走 $N$ 步，因此总步数不超过 $2N$，即 $O(N)$。
> - **常见误区**：看到嵌套循环就脱口而出 $O(N^2)$，或者在内层不小心把 `left` 重置为 `0`，导致真退化成 $O(N^2)$。

### 5. [机制追问] 为什么构造前缀和数组时，大家普遍推荐多开一位（长度 `n + 1`，`pre[0] = 0`）？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：多开一位 `pre[0] = 0` 能把“从下标 0 开始的区间”和“普通区间”统一成同一个减法公式 `pre[r] - pre[l]`，免去特判。
> - **原理解释**：若 `pre[i]` 表示原数组左闭右开区间 `[0, i)` 的元素和，则 `pre[0] = 0`、`pre[i + 1] = pre[i] + nums[i]`。求原数组闭区间 `[l, r]` 的和统一写为 `pre[r + 1] - pre[l]`，即使 `l == 0` 也不会发生 `pre[-1]` 数组越界。
> - **常见误区**：写成 `pre[i] = sum(0..i)` 后在查询时漏写 `if (l == 0) return pre[r];`，导致访问非法下标 `-1`。

## 六、本课通关打卡

- [ ] 能不看笔记在 3 分钟内默写出左闭右开 `[left, right)` 滑动窗口模板，并讲清求最短窗口与最长窗口更新答案的位置差异。
- [ ] 在本地独立跑通 `exp1`、`exp2`、`exp3` 三个实验程序，并亲手注释 `prefix_cnt[0] = 1` 验证了断言失败现象。
- [ ] 能清晰复述“含负数子数组为何不能用滑动窗口”，以及 `unsigned char` 下标强转与 `long long` 防溢出的工程原因。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ALGO-01_复杂度均摊分析与循环不变量]]
- **下一课**：[[ALGO-03_链表虚拟头节点与快慢指针环检测]]
- **进度打勾**：[[00_学习总控台(MOC)#08. 数据结构与算法（10 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

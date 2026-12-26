---
id: ALGO-07
title: 二叉树BST红黑树直觉与TopK堆
aliases:
  - ALGO-07
  - 二叉树递归框架
  - 红黑树直觉
  - TopK堆与双堆中位数
module: 08_数据结构与算法(Hello算法+labuladong解题框架)
source_books:
  - "《labuladong 的算法笔记》二叉树纲领篇"
  - "《Hello 算法》第 7 章、第 8 章"
  - "《算法导论（CLRS）》第 6 章、第 12 章、第 13 章"
prerequisites:
  - "[[ALGO-06_半开区间二分上下界零Bug模板]]"
  - "[[ALGO-04_栈队列单调栈与单调队列模板]]"
status: todo
estimated_minutes: 55
tags:
  - 二叉树
  - BST与红黑树
  - 优先队列与堆
  - TopK问题
---

# ALGO-07：二叉树BST红黑树直觉与TopK堆

> [!abstract] 🧭 本课定位
> 学完本课，你能用“遍历 vs 分解”双思维写透二叉树递归，借助 2-3-4 树同构视角一眼看懂红黑树平衡本质，并用二叉堆解决海量流式 TopK 与动态中位数问题。
> - **关联阅读**：[[DB-03_B+树分裂合并聚簇索引与最左前缀]]（内存红黑树 vs 磁盘 B+ 树）、[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]]（Linux CFS 调度器红黑树）
> - **上一课**：[[ALGO-06_半开区间二分上下界零Bug模板]] ｜ **下一课**：[[ALGO-08_并查集Trie字典树与KMP字符串哈希]]

> [!note] 入门过渡与最低通关（接口契约与局部 TopK）
> 若刚从顺序遍历与基础比较过渡过来，可先从有序数组计数切入：面对升序序列 `{1, 4, 4, 7, 8, 9}`，左手停在第一个 `>= 4` 的下标 `1`（`lower_bound`），右手停在第一个 `> 4` 的下标 `3`（`upper_bound`），半开区间 `[1, 3)` 的长度 `3 - 1 = 2` 就是 `4` 的个数。
> - **最低通关**：能口算缺失值的两个二分边界；面对取前 K 项任务时，先写清“是否去重、K=0/N/>N 怎么处理、是否允许重排原数组”三项契约，再说明为什么 `nth_element` 分区后仍需排序前缀。
> - **可暂缓**：红黑树旋转细节与手写堆底层代码可先跳过，优先掌握本课的区间不变量与选型边界。

---

## 一、为什么需要这个设计？（从痛点到直觉）

在一维线性结构里，我们始终面临一个两难困境：有序数组二分查找只需 $O(\log N)$，但中间插入或删除一个元素要搬移 $O(N)$ 个数据；链表增删指针只需 $O(1)$，却无法随机跳转，查找瞬间退化回 $O(N)$。

树与堆的核心思想，是把一维长队立起来变成**二维分叉结构**：**平衡二叉搜索树（红黑树）**让查找、插入、删除同时稳定在 $O(\log N)$；**二叉堆（优先队列）**则放弃全局有序、只盯住极值，用连续数组实现 $O(1)$ 读极值、$O(\log N)$ 动态维护。

初学者在这一章最常栽在三个痛点上：① 写递归时试图在脑海里人肉压栈展开 10 层；② 死背红黑树 5 条拗口规则三天就忘；③ 遇到 10 亿条日志求前 100 大热门商品时全量排序直接撑爆内存（OOM）。

- **适用边界（工程选型分界线）**：内存级动态有序映射用**红黑树**（如 `std::map`）；百亿级落盘索引绝对不用红黑树（树高 25 层 = 25 次磁盘随机寻道），必须换矮胖多叉的 **B+ 树**；数据全在内存且允许打乱原数组的一次性 TopK，优先用 `std::nth_element`（期望 $O(N)$）。

> [!summary] ⚡ 核心结论
> 1. **二叉树递归总纲**：前序位置只能拿到父辈向下传递的约束；**后序位置**是唯一能同时汇总左右子树返回结果的地方。
> 2. **红黑树本质直觉**：红黑树是 **2-3-4 树**的二叉树编码（红边代表水平粘合进父节点），插入最多旋转 2 次、删除最多旋转 3 次，树高严格 $\le 2\log_2(N + 1)$。
> 3. **TopK 反直觉铁律**：在海量流中求**前 K 大**，必须维护一个**大小为 K 的小顶堆**当“门槛守门员”（时间 $O(N \log K)$，空间仅 $O(K)$）。
> 4. **动态中位数双堆法**：用大顶堆装较小一半、小顶堆装较大一半，死守“左堆顶 $\le$ 右堆顶”与“两堆大小差 $\le 1$”即可 $O(1)$ 取中位数。

---

## 二、核心原理分步讲透

### 2.1 二叉树递归双思维与前中后序的真正分工

写任何二叉树题目之前，不要急着敲代码，先回答一个核心问题：**这道题应该用“遍历思维”还是“分解思维”？**

1. **思维 A（遍历一遍 Traverse）**：能否定义一个递归辅助函数，带着外部变量或父节点传下来的参数把整棵树走一遍，边走边收集答案？（典型代表：前序传上下界验证 BST、回溯收集所有根到叶路径）。
2. **思维 B（分解子问题 Divide & Conquer）**：能否明确定义递归函数的**返回值语义**，假设左右子树的答案已经算好交到你手里，直接推导出当前整棵树的答案？（典型代表：求树高、二叉树直径、最近公共祖先 LCA）。

```mermaid
flowchart TD
    Root["拿到一道二叉树题"] --> Q1["思维 A: 遍历一遍 (自顶向下传参)"]
    Root --> Q2["思维 B: 分解子问题 (自底向上返回值)"]
    Q1 --> Pre["前序位置: 刚进节点, 携带父/祖父传下的区间约束"]
    Q1 --> In["中序位置: 左子树刚结束, BST 在此处天然按升序吐出节点"]
    Q2 --> Post["后序位置: 左右子树已返回! 唯一能同时汇总两侧情报的黄金决策点"]
```

很多教材把前、中、后序仅仅讲成“打印根节点在哪一行”，其实它们真正的本质区别是**代码所处的时空节点与能拿到的信息量**：

- **前序位置**（递归调用左右孩子之前）：你刚刚踏入当前节点，手头只有**父节点从参数里传下来的历史约束**，对下面左右子树长什么样一无所知。
- **后序位置**（左右孩子递归均已返回之后）：你即将离开当前节点，手里**同时握着左子树的汇报结果 `left` 和右子树的汇报结果 `right`**——凡是需要“综合左右子树信息做裁决”的题目（如判断平衡树、求 LCA），核心逻辑必然落在后序位置！

### 2.2 从普通 BST 退化到红黑树：2-3-4 树同构直觉

普通二叉搜索树（BST）满足“左子树所有节点 $<$ 根 $<$ 右子树所有节点”，理想情况下树高为 $\log_2 N$。但一旦按升序依次插入 `1, 2, 3, 4, 5`，每个新数都挂在最右端，BST 当场退化成高度为 $N$ 的单链表，查询跌落至 $O(N)$。

为了防止偏斜，计算机科学家发明了 **2-3-4 树**：允许一个大节点里并排存放 1、2 或 3 个有序键值（对应拥有 2、3 或 4 个孩子分支）；当大节点塞满第 4 个键时，正中间的键向父节点分裂上移，从而保证**所有叶子节点到根的层数永远一模一样**。

直接用多叉结构写 2-3-4 树需要频繁处理不同大小的节点内存，于是 Robert Sedgewick 揭示了**红黑树**的真相——**红黑树就是披着二叉树外衣的 2-3-4 树**，其中**红色边表示“我和上面的黑父节点原本挤在同一个大节点里”**：

| 红黑树教科书规则 | 翻译成 2-3-4 树直觉（一秒记牢） | 带来的工程效果 |
| :--- | :--- | :--- |
| **1. 节点非红即黑，根节点必黑** | 每个大节点必须有一个黑色“户主”代表它自己 | 树根对应顶层大节点户主 |
| **2. 红色节点的左右孩子必为黑色** | 一个黑户主最多左粘 1 个红节点、右粘 1 个红节点（不准连环粘） | 严禁出现 5-节点，每个大节点最多含 3 个键（4 分叉） |
| **3. 任意路径上黑色节点个数完全相等** | 把红节点缩回黑父节点后，**2-3-4 树所有叶子深度绝对相等** | 全黑路径最短为 $B$，红黑交替路径最长不超过 $2B$ |

由此立得核心结论：红黑树最坏高度不会超过理想平衡树的 2 倍（$\le 2\log_2(N + 1)$）。相比要求左右子树高度差 $\le 1$ 的 **AVL 树**（删除节点最坏需一路向上旋转 $O(\log N)$ 次），红黑树适度放宽平衡度，换来**插入最多 2 次旋转、删除最多 3 次旋转**的 $O(1)$ 调整上界，因此 C++ `std::map` `std::set`、Java `TreeMap` 与 Linux CFS 调度器清一色选择红黑树！

### 2.3 二叉堆数组映射、TopK 守门员与对顶双堆

**二叉堆（Binary Heap）**是一棵满足堆序性（如小顶堆要求任意父节点 $\le$ 左右孩子）的**完全二叉树**。因为完全二叉树中间绝无空洞，我们根本不需要分配左右指针，直接按层序放进 `std::vector` 连续数组即可：对于下标 `i`（从 `0` 开始），父节点为 `(i - 1) / 2`，左孩子为 `2 * i + 1`，右孩子为 `2 * i + 2`，CPU 缓存局部性极强。

为什么在 10 亿数据流里找**前 K 大**元素，要用**大小为 K 的小顶堆**而不是大顶堆？请把小顶堆想象成仅有 $K$ 个席位的 VIP 俱乐部，**堆顶就是这 $K$ 个人里实力最弱的“守门员（第 K 大门槛）”**：

- 每来一个新元素 `x`，先跟堆顶守门员比一下（$O(1)$）：若 `x <= top()`，说明连前 $K$ 名的最低门槛都进不去，直接淘汰跳过！
- 只有当 `x > top()` 时，才把最弱守门员踢出局（`pop`），让 `x` 入堆并重新选出新的最弱守门员（`push`，$O(\log K)$）。

| TopK 求解方案 | 核心机制 | 时间复杂度 | 额外空间复杂度 | 最佳工程适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **全局排序** | `std::sort` 全排后取前 $K$ | $O(N \log N)$ | $O(\log N)$ 栈空间 | $N$ 很小（如几千以内），写起来最快 |
| **大小 K 小顶堆** | 堆顶守门员动态淘汰弱者 | **$O(N \log K)$** | **$O(K)$** | **海量数据流 内存受限 实时榜单（$N \gg K$）** |
| **快速选择** | 快排 `partition` 只递归目标侧 | **期望 $O(N)$** | $O(1)$ | 数据全在内存且允许原地打乱（`std::nth_element`） |

更进一步，若要在源源不断到达的数据流中实时查询**中位数**，我们用**对顶双堆**把排序后的序列从正中间一刀劈开：

```mermaid
flowchart TD
    L["大顶堆 lo_max_ (存较小一半, 如 [1, 2, 3], 堆顶=3)"] -->|"有序不变量: lo_max_.top() <= hi_min_.top()"| R["小顶堆 hi_min_ (存较大一半, 如 [5, 8, 9], 堆顶=5)"]
    R -->|"平衡不变量: lo_size == hi_size 或 hi_size + 1"| M["奇数个取 lo_max_.top(); 偶数个取两堆顶均值"]
```

只要每次插入新数后维护好图中这两条不变量，整个数据流的正中间那 1 个（或 2 个）数就永远裸露在两个堆顶上，查询中位数只需 $O(1)$！

> [!note]- 🔎 进阶拓展：Floyd 自底向上建堆为什么是线性 $O(N)$？
> - 若把 $N$ 个元素逐个 `push` 上浮建堆，底部占总数一半的叶子节点可能一路上浮 $\log_2 N$ 层，总代价为 $O(N \log N)$。
> - **Floyd 原地建堆法**（如 `std::make_heap`）改为从最后一个非叶节点 `n / 2 - 1` 倒着往根做下沉 `sift_down`：占总数 $50\%$ 的底层叶子下沉 `0` 层，倒数第二层 $25\%$ 的节点最多下沉 `1` 层，倒数第三层 $12.5\%$ 最多下沉 `2` 层……由错位相减级数 $\sum_{h=0}^{\log N} \frac{N}{2^{h+1}} \cdot h < N$，总比较次数严格 $< 2N$，实现精确 $O(N)$ 线性建堆！

---

## 本章用到的头文件、库接口与命令参数速查

`vector`、整数边界、标准输出和编译命令见 [[ALGO-01_复杂度均摊分析与循环不变量]] 与 [[ALGO-02_数组前缀和差分与双指针滑动窗口]]。`lower_bound` 和 `upper_bound` 见 [[ALGO-06_半开区间二分上下界零Bug模板]]。`priority_queue` 的默认大顶堆见 [[ALGO-04_栈队列单调栈与单调队列模板]]。下面的片段使用 C++17，头文件放在文件开头，其余代码放进 `main`。

### 小顶堆保存当前最大的 K 个元素

```cpp
#include <functional>
#include <queue>
#include <vector>
std::priority_queue<int, std::vector<int>, std::greater<int>> heap;
heap.push(4);
heap.push(8);
heap.push(2);
int smallest = heap.top();  // 2
heap.pop();                 // 删除 2，top() 变成 4
```

`<queue>` 提供优先队列，`<functional>` 提供比较器 `std::greater<int>`。这里 `top()` 是最小值。维护 K 个最大的数时，堆大小超过 K 就删除堆顶。`pop()` 不返回元素，取值和删除前先用 `empty()` 判断非空。

### `std::nth_element` 把目标位置放到位

```cpp
#include <algorithm>
#include <vector>
std::vector<int> values{5, 1, 4, 2, 3};
auto middle = values.begin() + 2;
std::nth_element(values.begin(), middle, values.end());
// *middle 为 3，左边的元素不大于它
```

`<algorithm>` 的 `nth_element` 重排半开区间，使目标位置拥有排序后应有的值，两侧只保证分区关系，内部顺序不保证。按默认比较，平均复杂度为线性。需要有序结果时可以再用 `sort` 排序所需部分。

### `std::sort` 排序指定范围

```cpp
#include <algorithm>
#include <functional>
#include <vector>
std::vector<int> values{4, 1, 3};
std::sort(values.begin(), values.end(), std::greater<int>{});
// values 是 [4, 3, 1]
```

这里的 `std::greater<int>{}` 是比较器，结果为降序。比较器必须满足严格弱序，例如使用 `>` 而不是 `>=`。`sort` 需要随机访问迭代器。

### `std::make_heap` 将已有范围整理成堆

```cpp
#include <algorithm>
#include <vector>
std::vector<int> values{2, 5, 3};
std::make_heap(values.begin(), values.end());
// values.front() 是 5
```

`make_heap` 原地建立默认大顶堆，范围内其余元素并不保证完全排序。它与 `push_heap`、`pop_heap` 一起操作原容器，使用 `priority_queue` 时通常直接用适配器的 `push` 和 `pop`。

### `std::map` 保存有序键值对

```cpp
#include <map>
std::map<int, int> prices;
prices[3] = 30;
prices[1] = 10;
// prices.begin()->first 是 1
```

`<map>` 的 `map` 按键排序，查找和插入的复杂度为对数级。`<set>` 的 `std::set` 保存唯一的有序键，适合只关心键本身的情况。容器的具体内部结构由实现决定。

本节参考 [std::nth_element](https://en.cppreference.com/w/cpp/algorithm/nth_element)、[std::sort](https://en.cppreference.com/w/cpp/algorithm/sort) 和 [std::priority_queue](https://en.cppreference.com/w/cpp/container/priority_queue)，2026-12-24 核验。

---
## 三、动手实践：分步拆解与可运行实验

我们将本课的四大高频手写考点拆成 **3 个短小精悍、各自独立可运行的 C++20 实验**，边跑边看内部状态流转。

### 步骤 0：创建本地实验工作目录

先建立本课独立的实验目录 `~/cs-lab/algo-07` 并进入该目录：

```bash
mkdir -p ~/cs-lab/algo-07 && cd ~/cs-lab/algo-07
```

- **参数与符号解释**：`-p` 确保上层目录 `~/cs-lab` 缺失时自动补建，且重复执行不报错；`&&` 连接符保证创建成功后再切换工作目录。
- **预期效果**：当前终端路径切换至 `~/cs-lab/algo-07`。

---

### 实验 1：二叉树双思维实战——前序传区间验 BST vs 后序汇总求 LCA

将以下代码保存为 `exp1_bst_lca.cpp`，同台对比“前序向下传祖父约束”与“后序向上汇总子树返回值”两种范式（LeetCode 98 & 236）：

```cpp
// 文件：exp1_bst_lca.cpp
#include <climits>
#include <iostream>

struct TreeNode {
    int val;
    TreeNode *left = nullptr, *right = nullptr;
};

// 思维 A（前序遍历传参）：携带祖父传承下来的合法开区间 (lo, hi)
bool is_valid_bst(const TreeNode* root, long long lo = LLONG_MIN, long long hi = LLONG_MAX) {
    if (!root) return true;
    if (root->val <= lo || root->val >= hi) return false;  // 前序位置：违背祖先约束立即判死刑
    return is_valid_bst(root->left, lo, root->val) && is_valid_bst(root->right, root->val, hi);
}

// 思维 B（后序分解汇总）：返回子树中找到的 p、q 或它们的最近公共祖先
const TreeNode* find_lca(const TreeNode* root, const TreeNode* p, const TreeNode* q) {
    if (!root || root == p || root == q) return root;
    const TreeNode* left = find_lca(root->left, p, q);
    const TreeNode* right = find_lca(root->right, p, q);
    if (left && right) return root;  // 后序位置：p 和 q 分居左右两侧，当前节点必为 LCA！
    return left ? left : right;      // 仅单侧非空则向上透传该结果
}

int main() {
    TreeNode n2{2}, n4{4}, n6{6}, n8{8};
    TreeNode n3{3, &n2, &n4}, n7{7, &n6, &n8}, root{5, &n3, &n7};
    std::cout << "Valid BST initially? " << is_valid_bst(&root) << "\n";
    std::cout << "LCA(2, 4) val = " << find_lca(&root, &n2, &n4)->val << "\n";
    n6.val = 4;  // 故意把右子树 7 的左孩子改成 4（局部 4 < 7 合法，但跨层违反了 > 根 5！）
    std::cout << "Valid BST after n6=4? " << is_valid_bst(&root) << "\n";
}
```

- **代码关键点解读**：
  1. `is_valid_bst` 参数上下界刻意使用 `long long` 的 `LLONG_MIN / LLONG_MAX`，防止树中节点恰好取 `INT_MIN` 或 `INT_MAX` 时被 `<=` 误杀。
  2. 第 31 行把 `5` 的右孩子 `7` 的左孩子改为 `4`：往右走进入 `7` 时下界 `lo` 已被收紧为 `5`，因此 `4 <= 5` 在前序位置被当场揪出！

#### 步骤 1.1：编译实验 1 源码

运行 `g++` 编译命令生成可执行程序：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_bst_lca.cpp -o exp1_bst_lca
```

- **参数逐个解释**：`-std=c++20` 指定 C++20 语言标准；`-O2` 开启标准性能优化；`-Wall -Wextra` 开启严苛编译期告警检查；`-o exp1_bst_lca` 指定输出二进制名称。
- **预期输出**：无任何告警或报错信息，生成 `exp1_bst_lca`。

#### 步骤 1.2：运行实验 1 并解读输出

执行程序查看验证结果：

```bash
./exp1_bst_lca
```

- **预期输出与关键字段解读**：
  ```text
  Valid BST initially? 1
  LCA(2, 4) val = 3
  Valid BST after n6=4? 0
  ```
  初始树合法输出 `1`，节点 `2` 与 `4` 在节点 `3` 的后序位置首次左右会师得出 `LCA = 3`；将右左孙节点篡改为 `4` 后，跨层区间检查精准识别非法并返回 `0`。

---

### 实验 2：TopK 小顶堆守门员——实时打印淘汰门槛变化

将以下代码保存为 `exp2_topk_heap.cpp`，模拟在数据流 `{3, 2, 1, 5, 6, 4, 9, 7}` 中用大小为 `3` 的小顶堆筛选前 3 大元素：

```cpp
// 文件：exp2_topk_heap.cpp
#include <algorithm>
#include <functional>
#include <iostream>
#include <queue>
#include <vector>

int main() {
    std::vector<int> stream = {3, 2, 1, 5, 6, 4, 9, 7};
    size_t k = 3;
    // 第三个模板参数传 std::greater<int> 构造小顶堆（堆顶永远是当前前 K 大里最小的守门员）
    std::priority_queue<int, std::vector<int>, std::greater<int>> min_heap;

    for (int x : stream) {
        if (min_heap.size() < k) {
            min_heap.push(x);
        } else if (x > min_heap.top()) {
            std::cout << "New " << x << " kicks out gatekeeper " << min_heap.top() << "\n";
            min_heap.pop();
            min_heap.push(x);
        }
    }

    std::cout << "Final Top-3 (ascending from min-heap): ";
    while (!min_heap.empty()) {
        std::cout << min_heap.top() << " ";
        min_heap.pop();
    }
    std::cout << "\n";
}
```

- **代码关键点解读**：为什么 C++ 里传 `std::greater<int>` 反而是**小顶堆**？因为 `std::priority_queue` 内部判定 `comp(parent, child)` 为 `true` 时认为**父节点优先级更低、需要下沉**；当 `parent > child` 下沉时，更小的元素就被顶到了堆顶！

#### 步骤 2.1：编译并运行实验 2

执行以下 2 行紧耦合命令完成编译与观测：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_topk_heap.cpp -o exp2_topk_heap
./exp2_topk_heap
```

- **参数说明**：第一行开启 C++20 与 `-O2` 编译源码，第二行运行可执行文件打印淘汰日志。
- **预期输出与关键字段解读**：
  ```text
  New 5 kicks out gatekeeper 1
  New 6 kicks out gatekeeper 2
  New 9 kicks out gatekeeper 3
  New 7 kicks out gatekeeper 5
  Final Top-3 (ascending from min-heap): 6 7 9 
  ```
  前 3 个数 `{3, 2, 1}` 填满堆后守门员为 `1`；随后 `5` 踢掉 `1`、`6` 踢掉 `2`；注意中间的 `4` 因为不大于当时的守门员 `5` 被静默过滤；最后留下的恰好是全局最大的 `{6, 7, 9}`！

---

### 实验 3：动态数据流实时中位数——对顶双堆平衡器

将以下代码保存为 `exp3_median_heaps.cpp`，实现支持 $O(\log N)$ 动态插入、$O(1)$ 查中位数的 `MedianFinder`（LeetCode 295）：

```cpp
// 文件：exp3_median_heaps.cpp
#include <functional>
#include <iostream>
#include <queue>
#include <vector>

class MedianFinder {
public:
    void add_num(int num) {
        // 第一步（路由保序）：确保左半大顶堆所有数 <= 右半小顶堆所有数
        if (lo_max_.empty() || num <= lo_max_.top()) lo_max_.push(num);
        else                                         hi_min_.push(num);

        // 第二步（搬移保平衡）：维持 lo_max_.size() == hi_min_.size() 或多 1 个
        if (lo_max_.size() > hi_min_.size() + 1) {
            hi_min_.push(lo_max_.top());
            lo_max_.pop();
        } else if (hi_min_.size() > lo_max_.size()) {
            lo_max_.push(hi_min_.top());
            hi_min_.pop();
        }
    }

    double median() const {
        if (lo_max_.size() > hi_min_.size()) return static_cast<double>(lo_max_.top());
        return (static_cast<double>(lo_max_.top()) + static_cast<double>(hi_min_.top())) / 2.0;
    }

private:
    std::priority_queue<int> lo_max_;                                       // 较小一半（大顶堆）
    std::priority_queue<int, std::vector<int>, std::greater<int>> hi_min_;  // 较大一半（小顶堆）
};

int main() {
    MedianFinder mf;
    for (int x : {5, 2, 8, 1, 9}) mf.add_num(x);  // 有序视图 [1, 2, |5|, 8, 9]
    std::cout << "After 5 nums, median = " << mf.median() << "\n";
    mf.add_num(3);                                // 有序视图 [1, 2, |3, 5|, 8, 9]
    std::cout << "After adding 3, median = " << mf.median() << "\n";
}
```

- **代码关键点解读**：第 26 行求偶数中位数时，先把两个堆顶各自转为 `double` 再相加除以 `2.0`，既避免了整数除法截断小数 `.5`，又防止两个接近 `INT_MAX` 的大整数直接相加溢出。

#### 步骤 3.1：挂载 UBSan ASan 消毒器编译并运行

使用带运行时内存与算术检查的编译参数验证代码健壮性：

```bash
g++ -std=c++20 -O1 -g -fsanitize=undefined,address exp3_median_heaps.cpp -o exp3_median_heaps
./exp3_median_heaps
```

- **参数逐个解释**：`-g` 生成调试行号；`-fsanitize=undefined,address` 启用未定义行为与地址越界实时监控；`-O1` 保证可读回溯栈。
- **预期输出与解读**：
  ```text
  After 5 nums, median = 5
  After adding 3, median = 4
  ```
  5 个数时 `lo_max_` 含 `{1, 2, 5}`、`hi_min_` 含 `{8, 9}`，直接取左堆顶 `5`；插入 `3` 后左堆超载把 `5` 挤进右堆，两堆顶变为 `3` 和 `5`，平均值 `(3 + 5) / 2.0 = 4`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：验证 BST 只比对直接父子关系，漏掉祖父节点的跨层约束

```cpp
// ❌ 错误写法：只看眼前左孩子 < 根 < 右孩子，遇到 5 的右孩子 7 挂了一个左孩子 4 会误判为合法！
bool is_valid_bst_wrong(TreeNode* root) {
    if (!root) return true;
    if (root->left && root->left->val >= root->val) return false;
    if (root->right && root->right->val <= root->val) return false;
    return is_valid_bst_wrong(root->left) && is_valid_bst_wrong(root->right);
}

// ✅ 正确写法：前序向下传递开区间 (lo, hi)，左走收紧上界 hi，右走收紧下界 lo
bool is_valid_bst(TreeNode* root, long long lo = LLONG_MIN, long long hi = LLONG_MAX) {
    if (!root) return true;
    if (root->val <= lo || root->val >= hi) return false;
    return is_valid_bst(root->left, lo, root->val) && is_valid_bst(root->right, root->val, hi);
}
```

- **原因说明**：BST 定义要求根节点的右子树里**哪怕隔了十层的后代**也必须严格大于根节点，单看直接父子无法拦截跨层越界节点。

### 4.2 踩坑 2：TopK 把全量数据塞进大顶堆（OOM），或漏判 `k == 0` 导致空堆崩溃

```cpp
// ❌ 错误写法：一次性把 N 个元素全塞入大顶堆占 O(N) 内存；或者 k == 0 时调 min_heap.top() 当场段错误！
std::priority_queue<int> max_pq(nums.begin(), nums.end()); // 10 亿数据时直接 OOM

// ✅ 正确写法：入口第一行拦截 k == 0，全程只维护容量上限为 k 的小顶堆
if (k == 0) return {};
std::priority_queue<int, std::vector<int>, std::greater<int>> min_heap;
```

- **原因说明**：在 `k == 0` 时 `min_heap.size() < k` 为假，若不提前返回，代码会直接进入 `else if (x > min_heap.top())` 解引用空堆内存触发未定义行为崩溃。

### 4.3 踩坑 3：对顶双堆只按元素个数往少的一侧塞，不检查大小关系破坏有序不变量

```cpp
// ❌ 错误写法：看到左堆比右堆少就直接往左堆塞 num=100，导致左堆最大数 100 > 右堆最小数 8！
if (lo_max_.size() <= hi_min_.size()) lo_max_.push(num);

// ✅ 正确写法：必须先跟堆顶比大小选边（或先入左堆过滤出最大值再挪去右堆），绝对保证左堆 <= 右堆
lo_max_.push(num);
hi_min_.push(lo_max_.top());  // 先过筛：把左半区最大的挤去右半区
lo_max_.pop();
if (lo_max_.size() < hi_min_.size()) { lo_max_.push(hi_min_.top()); hi_min_.pop(); }
```

- **原因说明**：双堆法有两条生命线——**数值有序**与**规模平衡**。无论用 `if/else` 路由还是“过筛交换法”，都必须保证任何时刻 `lo_max_.top() <= hi_min_.top()`。

### 4.4 踩坑 4：违背严格弱序、忽略容器迭代器代价与混淆“插入点”与“命中”

- **违背严格弱序**：把比较器写成 `>=` 会破坏算法前提；升序排序后却用降序比较器做二分，或排序后插入元素破坏有序性，都会让二分结论失效。
- **在链表上依赖二分性能**：向 `std::lower_bound` 传入 `std::list` 迭代器时，比较次数虽为 `O(log N)`，但迭代器前进总开销可能达 `O(N)`。
- **非 `end()` 不等于一定找到**：在 `{1, 4, 4, 7, 8, 9}` 中查 `0`（均指 `begin`）、查 `10`（均指 `end`）、查 `5`（均指 `7`），上下界差均为 `0` 但插入位置不同；命中与否必须二次验证等价性（如 `it != end && *it == target`），不能把下标 `0` 当失败哨兵。
- **忽略预处理与复制成本**：百万条数据只查一次时，先 `O(N log N)` 排序未必比单次线性扫描划算；按值传参保留原数组虽安全，但本身带来 `O(N)` 复制与空间开销。

---

## 五、自测与面试追问

1. **自测题**：为什么 `std::sort(v.begin(), v.end(), std::greater<int>())` 排出来是**从大到小**，而 `std::priority_queue<int, std::vector<int>, std::greater<int>>` 堆顶反而是**最小值**？
2. **自测题**：如果线上环境的二叉树极端偏斜达到 50 万层（递归必爆线程栈），如何手写非递归的**迭代后序遍历**？
3. **面试追问**：有 10 亿个搜索词日志存于磁盘文件，机器内存限制 100MB，如何找出出现频率最高的 Top 100 热词？

> [!tip]- 💡 点击查看解析
> 1. **STL 比较器语义方向差异**：`std::sort` 把令 `comp(a, b) == true` 的元素 `a` 放在数组**前面**，所以 `greater` 让大数排前面（降序）；而优先队列底层用数组尾部或堆顶做极值，标准规定 `comp(parent, child) == true` 代表 `parent` 优先级**低于** `child` 需被换下去，因此传 `greater` 会把大数压进堆底、小数浮上堆顶！
> 2. **防爆栈迭代后序遍历**：最简工程写法是**“变形前序 + 反转”**——标准前序是 `根 -> 左 -> 右`，只需调整压栈顺序先走右再走左产出 `根 -> 右 -> 左` 序列，最后调一次 `std::reverse` 即可得到精确的 `左 -> 右 -> 根` 后序序列；若不允许保存全量结果，则用栈配合 `prev` 指针记录刚访问完的右孩子。
> 3. **100MB 内存求 10 亿热词 Top 100（分治哈希 + 小顶堆）**：10 亿个字符串去重统计词频无法一次性装入 100MB 哈希表。第一步：**哈希切分**，流式读大文件，对每个词计算 `hash(word) % 1024` 分流写入 1024 个磁盘小文件（相同的词必落入同一小文件）；第二步：逐个把每个小文件读进内存用 `unordered_map` 统计词频，并用容量 100 的小顶堆筛出各分片 Top 100；第三步：合并 1024 个分片的候选者得出全局 Top 100。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 二叉搜索树（BST）的查找时间复杂度一定是 $O(\log N)$ 吗？它和红黑树是什么关系？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：BST 平均是 $O(\log N)$，但极端按有序序列插入会**退化成单链表**，最坏变成 $O(N)$；**红黑树**是靠着色和旋转维持近似平衡的 BST，保证最坏也是 $O(\log N)$。
> - **原理解释**：红黑树通过约束“根为黑、无相邻红节点、任意节点到叶子的黑高相同”，确保最长路径不超过最短路径的 2 倍，因此树高恒为 $O(\log N)$。C++ 的 `std::map` 和 `std::set`（`<map>` `<set>`）通常就是用红黑树实现的。
> - **常见误区**：把“二叉搜索树”默认当成“平衡树”。没有自平衡机制的普通 BST 遇到递增主键插入就会立刻退化。

### 2. [易混辨析] 求数组前 $K$ 大元素（Top K）时，该维护“大顶堆”还是“小顶堆”？时间复杂度是多少？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：求前 $K$ **大**元素要维护大小为 $K$ 的**小顶堆**（门槛堆）；时间复杂度是 $O(N \log K)$，空间复杂度 $O(K)$。
> - **原理解释**：堆顶存放的是当前“已入选的 $K$ 个最大元素里**最小**的那个守门员”。新元素到来时，只有大于堆顶才能把守门员踢走并入堆。如果用大顶堆，每次只能看见最大元素，根本不知道该淘汰谁（除非把全部 $N$ 个元素都塞进堆，复杂度变成 $O(N \log N)$、空间 $O(N)$）。
> - **常见误区**：直觉上“找大就建大顶堆”，导致内存开销暴涨或写不出正确淘汰逻辑。

### 3. [机制追问] 为什么自底向上建堆（Heapify）的时间复杂度是 $O(N)$，而不是 $O(N \log N)$？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：因为绝大多数节点位于树底部，**下沉（Sift-down）距离极短**；逐层求和是一个收敛级数，总量为 $O(N)$。
> - **原理解释**：若把 $N$ 个元素依次 `push` 进空堆（上浮），越后插入的元素越多且高度越深，总复杂度是 $O(N \log N)$。而把整个数组原地从最后一个非叶子节点向前做下沉调整时，约一半的节点是叶子（下沉 0 层），1/4 节点最多下沉 1 层，唯一需要下沉 $\log N$ 层的只有根节点 1 个，求和 $\sum_{h=0}^{\log N} \frac{N}{2^{h+1}} \cdot O(h) = O(N)$。
> - **常见误区**：误以为“$N$ 个元素每个都可能调整 $\log N$ 次，所以建堆一定是 $O(N \log N)$”。

### 4. [基础必答] 二叉树的前序、中序、后序和层序遍历分别适合什么场景？哪一种遍历能得到 BST 的升序序列？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**中序遍历**（左 根 右）能得到 BST 的升序序列；前序适合序列化与复制树结构；后序适合自底向上汇总信息或释放整棵树；层序（BFS）适合按层统计或求最短深度。
> - **原理解释**：BST 满足“左子树全部小于根、右子树全部大于根”，所以中序访问天然升序。而在求树高、销毁树节点等操作中，必须先处理完左右子树再处理父节点，这正是后序遍历的依赖顺序。
> - **常见误区**：以为只靠“前序 + 后序”就能唯一还原任意二叉树。必须有**中序**搭配前序或后序（且无重复值），才能确定每个节点在左右子树中的分界。

### 5. [易混辨析] 同样是自平衡 BST，红黑树和 AVL 树有什么取舍？为什么 `std::map` 普遍选红黑树？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**AVL 树**严格平衡（左右子树高度差不超过 1），查询略快但插删旋转次数多；**红黑树**近似平衡，插删平均旋转更少，写多读也多的通用容器更均衡。
> - **原理解释**：红黑树插入最多旋转 2 次、删除最多旋转 3 次，调整代价是严格的 $O(1)$；而 AVL 树在删除时可能需要沿着整条祖先链一路旋转回根节点。因此标准库有序映射普遍偏爱综合表现稳健的红黑树。
> - **常见误区**：以为红黑树的查询速度比 AVL 树更快——在纯粹只读、不怎么修改的场景下，更矮的 AVL 树查找反而略快。

## 六、本课通关打卡

- [ ] 我已分清二叉树“前序传参遍历”与“后序汇总分解”双思维，并独立跑通了 `exp1_bst_lca` 跨层校验实验。
- [ ] 我能用 2-3-4 树粘合直觉解释红黑树为何树高不超过 $2\log_2(N+1)$，以及它与 AVL 树、B+ 树的选型边界。
- [ ] 我已编译运行 `exp2_topk_heap` 与 `exp3_median_heaps`，彻底掌握“前 K 大用小顶堆”和对顶双堆两条不变量。

---

## 巩固自测与动手改写

### 契约先行补充：半开区间二分与 `nth_element` TopK 对照（C++17）

下面这段独立的 C++17 短程序聚焦**接口契约**（允许重复、按值传参不改原数组、`K` 越界夹紧到 `N`）：在 `{7, 4, 9, 4, 1, 8}` 上，把切线放在下标 `3` 分区后，`7 9 8 | 4 4 1` 是允许的中间布局，必须再对 `[begin, begin + k)` 排序才得到 `{9, 8, 7}`。

**预测**：在升序序列 `{1, 4, 4, 7, 8, 9}` 中查 `5` 时，`lower_bound` 指向元素 `7`（下标 `3`），`upper_bound` 在哪里？如果改取**最小 3 项**，两处比较方向怎么改？空表取 `3`、六项取 `99` 分别怎么走？

> [!tip]- 先判断范围，再处理顺序
> 查 `5` 时两界都是下标 `3`，差为 `0`（无匹配元素）。取最小 3 项时，`nth_element` 与 `sort` 都改为 `a < b`，得到 `{1, 4, 4}`。空表将 `k` 裁到 `0` 后直接返回 `{}`；六项取 `99` 将 `k` 裁到 `6`，跳过 `nth_element` 分区，直接排序全部六项。

```cpp
// C++17 独立可运行对照代码（练习改写起点）
#include <algorithm>
#include <cstddef>   // size_t 表示容器长度
#include <iostream>
#include <vector>

bool larger_first(int a, int b) { return a > b; }

// 按值接收：允许内部重排，但调用者的原数据不变。
// K 超过数量时取全部；重复成绩作为不同元素保留。
std::vector<int> top_k(std::vector<int> values, std::size_t k) {
    k = std::min(k, values.size());
    if (k == 0) return {};
    // difference_type 用于合法迭代器位移。
    const auto boundary = values.begin()
        + static_cast<std::vector<int>::difference_type>(k);
    if (k < values.size()) {
        std::nth_element(values.begin(), boundary, values.end(), larger_first);
    }
    // 分区不等于排序，只对已选中的前缀排序。
    std::sort(values.begin(), boundary, larger_first);
    values.resize(k);
    return values;
}

int main() {
    const std::vector<int> original{7, 4, 9, 4, 1, 8};
    auto ordered = original;
    std::sort(ordered.begin(), ordered.end());
    const auto first = std::lower_bound(ordered.begin(), ordered.end(), 4);
    const auto last = std::upper_bound(ordered.begin(), ordered.end(), 4);
    std::cout << "count4=" << (last - first) << '\n';
    const auto best = top_k(original, 3);
    for (int score : best) std::cout << score << ' ';
    std::cout << '\n';
    std::cout << "k0=" << top_k(original, 0).size()
              << " k99=" << top_k(original, 99).size() << '\n';
    const bool ok = best == std::vector<int>{9, 8, 7}
        && top_k({}, 3).empty() && original[0] == 7;
    return ok ? 0 : 1;
}
```

| 执行阶段 | 关键语句 | 数据状态变化 | 结果 复杂度说明 |
| :--- | :--- | :--- | :--- |
| 1. 排序与二分 | `sort` + `lower_bound` `upper_bound` | `ordered` 变为 `{1, 4, 4, 7, 8, 9}` | `first` 下标 `1`，`last` 下标 `3`，输出 `count4=2` |
| 2. 边界夹紧 | `k = std::min(k, values.size())` | 对 `top_k(original, 3)` 夹紧为 `3` | 覆盖 `K > N` 与空输入 `N = 0`；`K == 0` 提前返回 `{}` |
| 3. 分区前缀 | `nth_element(begin, boundary, end, larger_first)` | 前 3 个位置汇集 `{9, 8, 7}`（内部不保证有序） | 平均线性复杂度，不承诺每次最坏线性 |
| 4. 前缀排序与裁剪 | `sort(begin, boundary, larger_first); resize(k);` | 前 3 项排成 `{9, 8, 7}`，截掉尾部 | `sort` 开销 `O(K log K)`；先 `resize(3)` 会提前丢掉 `9` 和 `8` |
| 5. 极端参数验收 | `top_k(original, 0 / 99)`、`top_k({}, 3)` | 返回长度 `0`、`6`、`0`；`original[0]` 仍为 `7` | 按值传参保护原数组，返回值 `ok` 验证结果 |

> [!info] 预期输出（`g++ -std=c++17 -O0 -g -Wall -Wextra -Wpedantic`，退出码 `0`）
> `count4=2`、`9 8 7 `、`k0=0 k99=6`

### 六道自测检查题（教学自编）

#### Q01 · 新学

> [!question] 检查 1/6
> `lower_bound` 返回不是 `end`，就一定查到目标了吗？

> [!tip]- 回答后核对
> 不一定。它返回首个不小于目标的位置，也可能指向更大的值；应再检查等价。本例整数可比 `==`，一般比较器检查双向都不领先，前提是范围按相同规则分区。

- [ ] 能独立回答，并说明适用边界。

#### Q02 · 巩固

> [!question] 检查 2/6
> 本例升序查询 `4` 时为什么 `upper_bound - lower_bound` 等于 `2`？

> [!tip]- 回答后核对
> 升序结果 `1, 4, 4, 7, 8, 9` 中，`lower_bound` 下标 `1`、`upper_bound` 下标 `3`。半开范围 `[1, 3)` 恰含两个 `4`；相减合法是因为位置来自同一 `vector`。

- [ ] 能独立回答，并说明适用边界。

#### Q03 · 新学

> [!question] 检查 3/6
> `nth_element` 之后为什么还要 `sort` 前缀？

> [!tip]- 回答后核对
> `nth_element` 只保证分区和边界秩，不保证分区内部有序。题目要求最大的 `K` 项降序输出，所以还要按相同比较器排序 `[begin, begin+K)`。

- [ ] 能独立回答，并说明适用边界。

#### Q04 · 新学

> [!question] 检查 4/6
> `K=0`、`K=N`、`K>N`、`N=0` 如何处理？

> [!tip]- 回答后核对
> 先夹 `K` 到 `N`；`K=0` 返回空，同时覆盖 `N=0`。`K=N` 时直接排序全部；`K>N` 按合同取全部，不构造越界迭代器。其他接口若选择拒绝 `K>N` 也可，但必须明说。

- [ ] 能独立回答，并说明适用边界。

#### Q05 · 复习

> [!question] 检查 5/6
> 把比较器改成 `>=`，或先 `resize` 再选，分别错在哪里？

> [!tip]- 回答后核对
> `>=` 违反严格弱序，破坏算法前提；先 `resize` 会提前丢掉可能更大的候选。前者是比较合同错误，后者是数据保留错误，不能靠多跑几次判断。

- [ ] 能独立回答，并说明适用边界。

#### Q06 · 新学

> [!question] 检查 6/6
> 一百万条数据只查询一次，与重复查询一万次，是否都应先排序？

> [!tip]- 回答后核对
> 单次查询可线性扫描，先排序的 `O(N log N)` 开销未必划算；多次查询可一次排序再多次二分。还要计入副本内存、更新频率与是否保留输入顺序。

- [ ] 能独立回答，并说明适用边界。

### 动手改写练习（EX）

> [!question] 改写任务
> 以上面内嵌的 C++17 `top_k` 程序为起点，把它改为 `bottom_k`，返回最小 `K` 项（升序并保留重复）。输入 `{7, 4, 9, 4, 1, 8}` 时，`K=3` 应得 `{1, 4, 4}`；补充空输入、`K=0`、`K=1`、`K=N` 和 `K>N` 检查，并验证原输入未改变。

> [!hint]- 卡住时先看提示
> 思路：保留原数组不修改（按值传参或先拷贝）；选最小 `K` 项时把比较规则换成升序（或维护容量为 `K` 的大顶堆）。最后把边界 `K=0`、`K=1`、`K=N`、`K>N` 与空输入逐一断言。

> [!tip]- 参考方法与验收
> 比较器改为 `a < b`，`nth_element` 与 `sort` 都使用它，裁剪逻辑保留。比较结果 `vector`：`K=1` 得 `{1}`；`K=6` 和 `99` 均得 `{1, 4, 4, 7, 8, 9}`。按值参数保证原输入不被重排，不要额外去重。

### 自测打分表（0–3 分）

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| :--- | :---: | :--- | :--- |
| Q01 |  |  |  |
| Q02 |  |  |  |
| Q03 |  |  |  |
| Q04 |  |  |  |
| Q05 |  |  |  |
| Q06 |  |  |  |
| EX |  |  |  |

> 0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ALGO-06_半开区间二分上下界零Bug模板]]
- **下一课**：[[ALGO-08_并查集Trie字典树与KMP字符串哈希]]
- **进度打勾**：[[00_学习总控台(MOC)#08. 数据结构与算法（10 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: ALGO-08
title: 并查集Trie字典树与KMP字符串哈希
aliases:
  - ALGO-08
  - 并查集UnionFind
  - Trie字典树
  - KMP与字符串哈希
module: 08_数据结构与算法(Hello算法+labuladong解题框架)
source_books:
  - "《算法导论（CLRS）》第 21 章、第 32 章"
  - "《labuladong 的算法笔记》并查集与字符串篇"
  - "《代码随想录》KMP 章节"
prerequisites:
  - "[[ALGO-01_复杂度均摊分析与循环不变量]]"
  - "[[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]]"
status: todo
estimated_minutes: 50
tags:
  - 并查集
  - Trie字典树
  - KMP算法
  - 字符串哈希
---

# ALGO-08：并查集Trie字典树与KMP字符串哈希

> [!abstract] 🧭 本课定位
> 学完本课，你能从痛点直觉出发彻底搞懂并查集（路径压缩 + 按大小合并）、数组池 Trie 字典树、KMP 最长真前后缀跳表以及双模滚动哈希的底层机理，并能独立拆解编写这四大工业级算法组件。
> - **关联阅读**：[[ALGO-09_图论BFS_DFS拓扑排序Dijkstra与MST]]（Kruskal 最小生成树判环）、[[NET-03_Socket全链路调用与SO_REUSEADDR复用]]（IP 路由最长前缀匹配基数树）
> - **上一课**：[[ALGO-07_二叉树BST红黑树直觉与TopK堆]] ｜ **下一课**：[[ALGO-09_图论BFS_DFS拓扑排序Dijkstra与MST]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在海量数据场景下，暴力算法的致命死穴只有一条：**每次失败或每次查询都把刚才算过的历史成果彻底扔掉，从头重算**。

### 1.1 四大典型痛点与破局直觉

1. **动态连通性的痛点（为什么不用 BFS/DFS？）**
   - 假设社交网络有 $10^6$ 个用户，每秒钟都在发生“两人加好友（连边）”，同时每秒有 $10^6$ 次查询“A 和 B 是否在同一个圈子”。
   - 如果每次查询都跑一遍 BFS/DFS，单次耗时 $O(V + E)$，百万次查询直接超时；而**并查集（DSU）**让每个圈子选一个“总老大（根节点）”，查老大时顺手把沿途所有小弟直接挂到总老大名下，把查询压到近乎 $O(1)$。
2. **前缀检索的痛点（为什么不用 `std::unordered_map`？）**
   - 哈希表查一个完整单词是 $O(L)$，但如果用户在搜索框输入 `"alg"`，想找出词库里所有以 `"alg"` 开头的候选词，哈希表因为把字符串打散成了随机整数，只能全表暴力遍历 $O(N \cdot L)$。
   - **Trie 字典树**按字符逐层分叉，让所有以 `"alg"` 开头的单词共享同一条树干路径，走完 3 步直接定位整个前缀子树，查询耗时仅取决于前缀长度 $O(L)$，与词库有 1 万词还是 1 亿词完全无关！
3. **单模式串匹配的痛点（为什么暴力匹配会退化到 $O(N \cdot M)$？）**
   - 在文本 `"aaaaaab"` 中找 `"aaab"`，暴力算法每次比到第 4 个字符失配，就把文本指针 `i` 退回起点下一格、模式串指针 `j` 清零重来。
   - **KMP 算法**发现：既然你已经比对成功了前面的 `"aaa"`，说明主串这一段长的什么样你早已知晓！预先算好模式串自己的**最长相等真前后缀（`lps` 表）**，失配时主串指针 `i` 一步都不退，只让模式串指针 `j` 滑到对齐位置继续比。
4. **任意子串比对的痛点（能不能像比两个 `int` 一样 $O(1)$ 比对两个长子串？）**
   - 如果要频繁判断长文本中任意两段子串 `s[l1..r1)` 和 `s[l2..r2)` 是否相等（例如二分求最长重复子串），逐字符对比每次都要 $O(L)$。
   - **双模滚动哈希（Rabin-Karp）**把字符串看成 $B$ 进制大整数，用 $O(N)$ 预处理出前缀哈希数组，之后任意一段子串的哈希值都能像“前缀和作差”一样在 $O(1)$ 内算出来。

> [!summary] ⚡ 核心结论
> 1. **并查集双擎优化**：同时开启**路径压缩**（查根顺手拍平）+ **按大小合并**（小树挂大树），单次操作均摊复杂度为反阿克曼函数 $O(\alpha(N))$（在宇宙原子数量内 $\alpha(N) \le 4$，工程上等同 $O(1)$）。
> 2. **Trie 工业级实现**：绝不用零散的 `new Node()`（每次分配耗时且指针占 8 字节），一律用 `std::vector<Node>` **连续数组池 + 4 字节整数下标**，零内存泄漏且 CPU Cache 命中率极高。
> 3. **KMP 唯一核心不变量**：`lps[k]` 定义为子串 `pat[0..k]` 的**最长相等真前缀与真后缀的长度**；主串指针 `i` 永不回退，失配或完整匹配后统一执行 `j = lps[j - 1]`。
> 4. **滚动哈希防碰撞铁律**：单模数 $10^9+7$ 在 $10^5$ 个子串两两比对时根据生日悖论**碰撞率接近 100%**；工程与竞赛必须采用**双模数哈希**，且无符号减法前必须先 `+ M` 防止下溢。

---

## 二、核心原理分步讲透

### 2.1 并查集（Disjoint Set Union）：为什么两招就能压到 $O(1)$？

```mermaid
flowchart TD
    subgraph Before["1. 路径压缩前 (链式退化树高=4)"]
        X1["节点 3"] --> P1["节点 2"] --> P2["节点 1"] --> R1["根节点 0"]
    end
    subgraph After["2. 执行 find(3) 路径压缩后 (扁平星形)"]
        X2["节点 3"] --> R2["根节点 0"]
        Q1["节点 2"] --> R2
        Q2["节点 1"] --> R2
    end
    Before -->|"parent[x] = find(parent[x])"| After
```

1. **初始状态（各自为政）**：
   - 开一个 `parent[n]` 数组，初始令 `parent[i] = i`，代表每个人自己就是自己的帮派老大，共有 $N$ 个独立连通分量。
2. **第一招：路径压缩（Path Compression，发生在 `find(x)` 中）**：
   - 当我们顺着 `parent` 往上找 `x` 的总根 `root` 时，递归回溯的一路上，把沿途经过的每一个节点的 `parent` 直接改写成 `root`。
   - 一行代码 `return parent[x] == x ? x : (parent[x] = find(parent[x]));` 就能把一条长链瞬间拍扁成一层菊花图，后续再查这条路上任何一个点都是 1 步直达。
3. **第二招：按大小合并（Union by Size，发生在 `unite(a, b)` 中）**：
   - 光有路径压缩还不够，如果合并时总是把“大帮派”挂到“小帮派”下面，还没被 `find` 扫到的分支依然会越来越深。
   - 我们额外维护 `sz[root]` 记录每个根节点统领的帮派总人数。合并两棵树时，**永远让小树的根认大树的根作父节点**（`sz[a] < sz[b]` 时先交换）。
   - 为什么小挂大能锁死树高？因为一个节点的深度每增加 1，它所在集合的总人数至少翻倍（$\ge 2 \times \text{原大小}$），所以 $N$ 个节点的树高即使完全不做路径压缩也严格 $\le \log_2 N$！
4. **适用边界**：
   - 标准并查集**只支持加边合并，不支持在线删边拆分**（一旦拍平路径，原本谁是谁的直接上级就已经丢失了；若需支持回滚撤销，只能去掉路径压缩，只保留按大小合并 + 栈记录历史）。

### 2.2 数组池 Trie 字典树：为什么不要用 `new` 指针？

```mermaid
flowchart TD
    R["节点 0 (root)"] -->|"'c' (next[2]=1)"| C["节点 1 ('c')"]
    R -->|"'d' (next[3]=5)"| D["节点 5 ('d')"]
    C -->|"'a' (next[0]=2)"| A["节点 2 ('a')"]
    A -->|"'t' (next[19]=3)"| T["节点 3 ('t', is_end=true) -> cat"]
    A -->|"'r' (next[17]=4)"| RR["节点 4 ('r', is_end=true) -> car"]
    D -->|"'o' (next[14]=6)"| O["节点 6 ('o')"]
    O -->|"'g' (next[6]=7)"| G["节点 7 ('g', is_end=true) -> dog"]
```

1. **传统指针写法的三大硬伤**：
   - 教科书常写 `struct Node { Node* next[26]; bool is_end; };`，在 64 位机器上，26 个指针就要占 $26 \times 8 = 208$ 字节。
   - 每次插入新字符都调用 `new Node()`，不仅系统堆分配器开销极大、析构时容易内存泄漏，而且各个节点散落在堆内存各处，顺着指针往下走每一步都是 CPU Cache Miss。
2. **工业级数组池（Flat Vector Pool）改造**：
   - 我们把所有节点紧凑地存进一个 `std::vector<Node> nodes_`，**下标 `0` 固定作为虚拟根节点**。
   - 每个节点内部用 `std::array<int, 26> next` 存储子节点的**数组下标**（初始化为 `-1` 表示空分支）。
   - 这样每个分支从 8 字节指针缩减为 4 字节 `int`（省一半内存），所有节点在内存中连续排列，释放时 `vector` 自动一次性回收，速度比裸指针快 3~5 倍。

### 2.3 KMP 算法：手把手推演 `lps` 表与失配跳转

1. **彻底搞懂 `lps[k]` 的定义**：
   - **真前缀**：不包含最后一个字符的所有前缀（如 `"aba"` 的真前缀是 `"a"`, `"ab"`）。
   - **真后缀**：不包含第一个字符的所有后缀（如 `"aba"` 的真后缀是 `"a"`, `"ba"`）。
   - `lps[k]`（Longest Proper Prefix which is also Suffix）就是模式串前缀 `pat[0..k]` 中，**既是最长真前缀、又是最长真后缀的子串长度**。
2. **以模式串 `pat = "ababac"` 为例，逐格手算 `lps` 表**：

| 下标 `k` | 前缀子串 `pat[0..k]` | 所有真前缀 | 所有真后缀 | 最长相等真前后缀 | `lps[k]` 值 |
| :---: | :--- | :--- | :--- | :---: | :---: |
| `0` | `"a"` | 无 | 无 | 无 | **`0`** |
| `1` | `"ab"` | `"a"` | `"b"` | 无 | **`0`** |
| `2` | `"aba"` | `"a"`, `"ab"` | `"a"`, `"ba"` | `"a"` | **`1`** |
| `3` | `"abab"` | `"a"`, `"ab"`, `"aba"` | `"b"`, `"ab"`, `"bab"` | `"ab"` | **`2`** |
| `4` | `"ababa"` | `"a"`, `"ab"`, `"aba"`, `"abab"` | `"a"`, `"ba"`, `"aba"`, `"baba"` | `"aba"` | **`3`** |
| `5` | `"ababac"` | `"a"`, `"ab"`, ... | `"c"`, `"ac"`, ... | 无 | **`0`** |

3. **为什么失配时令 `j = lps[j - 1]` 就能保证不漏解且 `i` 不回退？**
   - 假设主串当前位置 `text[i]` 与模式串 `pat[j]`（例如 `j = 5`, 即 `'c'`）失配了。
   - 能走到 `j = 5`，说明主串在 `i` 之前的 5 个字符，和模式串的前 5 个字符 `pat[0..4] = "ababa"` **已经完全相等**！
   - 查表得知 `lps[4] = 3`（即 `"ababa"` 的前 3 个字符 `"aba"` 和最后 3 个字符 `"aba"` 一模一样）。
   - 既然主串刚扫过的末尾 3 个字符就是 `"aba"`，那我们根本不需要把主串 `i` 退回去重新比这 3 个字符，直接把模式串指针 `j` 拉到下标 `3`（即 `j = lps[5 - 1] = 3`），继续拿 `text[i]` 和 `pat[3]` 比对即可！
4. **求 `lps` 表本身也是同一个逻辑**：
   - 求 `lps` 就是“拿模式串自己去匹配自己”：用快指针 `i` 从 `1` 扫到 `m - 1`，慢指针 `j` 记录当前匹配的前缀长度；若 `pat[i] != pat[j]`，同样不断回退 `j = lps[j - 1]`，直到相等或 `j == 0`。

### 2.4 双模滚动哈希（Rabin-Karp）：$B$ 进制前缀和怎么算？

1. **把字符串变成 $B$ 进制整数**：
   - 选一个大于字符集的质数底数 $B$（如 $B_1 = 131, B_2 = 13131$）和大质数模数 $M$（如 $M_1 = 10^9+7, M_2 = 10^9+9$）。
   - 定义前缀哈希 `h[i]` 为前 $i$ 个字符构成的 $B$ 进制数（同时预处理幂次表 $p[k] = B^k \bmod M$）：
     $$h[i] = (h[i - 1] \times B + \text{val}(s[i - 1])) \bmod M$$
2. **$O(1)$ 提取任意半开子串 `s[l..r)` 的哈希公式**：
   - 就像十进制数 `12345` 想提取中间的 `345`，只需用 $12345 - 12 \times 10^3 = 345$。
   - 同理，子串 `s[l..r)`（长度为 $r - l$）的哈希值等于 `h[r]` 减去 `h[l]` 左移 $(r - l)$ 位：
     $$\text{Hash}(l, r) = \bigl(h[r] + M - (h[l] \times p[r - l]) \bmod M\bigr) \bmod M$$
   - **为什么必须加一个 $+ M$？** 因为在取模运算下，$h[r]$ 的余数完全可能比 $(h[l] \times p[r - l]) \bmod M$ 小；直接相减在 C++ `uint64_t` 无符号整数下会瞬间下溢回绕成 $1.8 \times 10^{19}$ 的乱码！
   - **为什么字符映射要 `+ 1`（即 `ch = s[i] + 1`）？** 如果把 `'a'` 映射成 `0`，那么 `"a"`、`"aa"`、`"aaa"` 算出来的 $B$ 进制数值全都是 `0`，无法区分长度！

### 2.5 四大结构与算法横向对比

| 算法 结构 | 预处理耗时 | 单次操作耗时 | 空间复杂度 | 最核心适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **并查集 (DSU)** | $O(N)$ | 均摊 $O(\alpha(N)) \approx O(1)$ | $O(N)$ | 无向图动态连通性、Kruskal 最小生成树判环、朋友圈合并 |
| **数组池 Trie** | $O(\sum L)$ | 严格 $O(L)$ | $O(\sum L \cdot |\Sigma|)$ | 前缀自动补全、词频统计、01-Trie 最大异或对 |
| **KMP 算法** | $O(M)$ | 严格 $O(N)$ | $O(M)$ | 确定性单模式串匹配、判断字符串最小重复周期 |
| **双模滚动哈希** | $O(N)$ | 子串提取对比 $O(1)$ | $O(N)$ | 二分+哈希求最长重复子串、回文判定、大文本块查重 |

> [!note]- 🔎 进阶拓展：生日悖论碰撞率推算与压缩基数树（Radix Tree）
> - **为什么单模哈希必挂（生日悖论）**：在长为 $N = 10^5$ 的字符串中，不同子串数量高达 $\approx 5 \times 10^9$；哪怕只取 $K = 10^5$ 个子串两两比对，比对次数也有 $\frac{K^2}{2} = 5 \times 10^9$ 次。单模数 $M = 10^9 + 7$ 下不发生碰撞的概率约为 $e^{-K^2 / (2M)} = e^{-5} \approx 0.67\%$，即 **99.3% 概率发生哈希碰撞**！改用双模数 $(10^9+7, 10^9+9)$ 后，等效模数空间达 $10^{18}$，同规模下碰撞概率骤降至 $< 10^{-8}$。
> - **从 Trie 到 Radix Tree（基数树）**：当存储长 URL 或 IPv6 路由表时，很多单传分支（如 `a -> l -> g -> o -> r -> i -> t -> h -> m`）只有一个子节点，朴素 Trie 会浪费大量空数组。工业界（Linux 内核页缓存、Redis Cluster 槽路由）会将没有分叉的单链压缩合并为一个带字符串标签的节点，称为 **Radix Tree（或 Patricia Trie）**。

---

## 本章用到的头文件、库接口与命令参数速查

本课的 `vector`、`assert` 和 `std::cout` 见 [[ALGO-01_复杂度均摊分析与循环不变量]]，`array` 与 `string` 见 [[ALGO-02_数组前缀和差分与双指针滑动窗口]]，`pair` 见 [[ALGO-06_半开区间二分上下界零Bug模板]]。下列代码使用 C++17，头文件放在文件开头，其余语句放进 `main`。

### `std::iota` 填入连续编号

```cpp
#include <numeric>
#include <vector>
std::vector<int> parent(4);
std::iota(parent.begin(), parent.end(), 0);
// parent 是 [0, 1, 2, 3]
```

`<numeric>` 的 `iota` 从 C++11 起可用。前两个参数指定前闭后开范围，第三个是起始值。它依次写入 `0`、`1` 等编号，常用于初始化每个并查集节点的父节点为自身。

### `array::fill` 重置全部子节点

```cpp
#include <array>
std::array<int, 3> children{};
children.fill(-1);  // [-1, -1, -1]
```

`fill(value)` 将数组每个元素赋为 `value`，没有返回值。本课用 `-1` 表示还没有对应的子节点。

### `vector::assign` 重置长度和元素值

```cpp
#include <vector>
std::vector<int> links{1, 2};
links.assign(3, -1);  // [-1, -1, -1]
```

两个参数分别表示新的元素个数和初值。原有元素被替换，之前指向原元素的引用和迭代器不能再使用。

### 节点池扩容后重新取下标

```cpp
#include <vector>
struct Node { int next = -1; };
std::vector<Node> nodes(1);
int new_index = static_cast<int>(nodes.size());
nodes.emplace_back();
nodes[0].next = new_index;  // 第 0 个节点指向第 1 个节点
```

`emplace_back()` 可能触发扩容，原先指向 `nodes` 元素的引用和指针可能失效。记录整数下标后扩容，再用 `nodes[0]` 重新访问，可以避免沿用失效引用。实际程序还应保证下标可由 `int` 表示。

### `std::swap` 交换两个变量

```cpp
#include <utility>
int left = 2;
int right = 5;
std::swap(left, right);  // left 为 5，right 为 2
```

`<utility>` 的 `swap` 交换传入的两个值，没有返回值。按大小合并时，可以先比较两棵树的规模，再交换根编号。

### 使用无符号整数处理字节

```cpp
#include <cstdint>
char ch = 'a';
auto byte = static_cast<unsigned char>(ch);
std::uint64_t code = static_cast<std::uint64_t>(byte) + 1;
```

`<cstdint>` 的 `std::uint64_t` 在平台提供精确 64 位无符号类型时可用。先转成 `unsigned char` 能避免平台的有符号 `char` 将高位字节当成负值。滚动哈希相减前加模数的做法要求操作数范围和加法本身都不会超出所选整数类型。

本节对照 [std::iota](https://en.cppreference.com/w/cpp/algorithm/iota)、[array::fill](https://en.cppreference.com/w/cpp/container/array/fill) 和 [vector::assign](https://en.cppreference.com/w/cpp/container/vector/assign)，2026-12-24 核验。

---
## 三、动手实践：分步拆解与可运行实验

我们将四个核心组件拆分为**两个独立可编译运行的实验**：
- **实验 1**：聚焦树形索引——手写**并查集（DSU）**与**数组池 Trie 字典树**。
- **实验 2**：聚焦线性字符串——手写 **KMP 重叠匹配算法**与**双模滚动哈希**。

### 步骤 1：创建本地实验工作目录

1. **这一步干什么**：在本地建立独立的 `algo-08` 实验文件夹并切换进去。
2. **执行命令**：

```bash
mkdir -p ~/cs-lab/algo-08 && cd ~/cs-lab/algo-08
```

3. **参数与符号逐个解释**：
   - `mkdir`：创建目录（Make Directory）。
   - `-p`（`--parents`）：如果上级父目录 `~/cs-lab` 还不存在则自动递归创建，且目标目录已存在时不会报错。
   - `&&`：Shell 逻辑与连接符，仅当前一条 `mkdir` 命令返回成功（退出码 `0`）时，才继续执行后面的 `cd` 切换目录。
4. **预期效果**：终端当前工作路径变为 `~/cs-lab/algo-08`。

---

### 实验 1：并查集（路径压缩 + 按大小合并）与数组池 Trie

#### 1. 核心模块拆解说明

- 在 `DSU::unite(a, b)` 中，如果 `find(a) == find(b)` 说明两点原本就在同一连通分量中，此时再在它们之间连一条边**必然形成环**，直接返回 `false`。
- 在 `Trie::insert` 中，必须先用局部变量 `int new_idx = nodes_.size();` 记下新节点下标，再执行 `nodes_.emplace_back()`，最后才给 `nodes_[cur].next[idx] = new_idx` 赋值——因为 `emplace_back()` 一旦触发 `vector` 扩容搬家，任何在扩容前求出的 `nodes_[cur]` 内存引用都会瞬间变成悬空野指针！

#### 2. 写入实验 1 独立可运行源码 `exp1_dsu_trie.cpp`

```cpp
// [文件] exp1_dsu_trie.cpp
#include <array>
#include <cassert>
#include <iostream>
#include <numeric>
#include <string>
#include <vector>

// 模块 A：并查集（路径压缩 + 按大小合并）
struct DSU {
    std::vector<int> parent, sz;
    int components;  // 当前剩余的独立连通分量数

    explicit DSU(int n) : parent(n), sz(n, 1), components(n) {
        std::iota(parent.begin(), parent.end(), 0);  // 初始化 parent[i] = i
    }

    int find(int x) {
        return parent[x] == x ? x : (parent[x] = find(parent[x]));
    }

    bool unite(int a, int b) {
        a = find(a);
        b = find(b);
        if (a == b) return false;            // 已连通，若在加边则说明检测到环
        if (sz[a] < sz[b]) std::swap(a, b);  // 按大小合并：保证 a 是大树，把小树 b 挂到 a 下
        parent[b] = a;
        sz[a] += sz[b];
        --components;
        return true;
    }
};

// 模块 B：连续数组池 Trie 字典树
class ArrayTrie {
public:
    ArrayTrie() { nodes_.emplace_back(); }  // 下标 0 为根节点

    void insert(const std::string& word) {
        int cur = 0;
        for (char ch : word) {
            int idx = ch - 'a';
            assert(idx >= 0 && idx < 26);
            if (nodes_[cur].next[idx] == -1) {
                int new_idx = static_cast<int>(nodes_.size());
                nodes_.emplace_back();       // 先扩容分配，再通过下标访问，防止引用失效
                nodes_[cur].next[idx] = new_idx;
            }
            cur = nodes_[cur].next[idx];
        }
        nodes_[cur].is_end = true;
    }

    bool search(const std::string& word) const {
        int u = walk(word);
        return u != -1 && nodes_[u].is_end;
    }

    bool starts_with(const std::string& prefix) const {
        return walk(prefix) != -1;
    }

    size_t node_count() const { return nodes_.size(); }

private:
    struct Node {
        std::array<int, 26> next;
        bool is_end = false;
        Node() { next.fill(-1); }
    };
    std::vector<Node> nodes_;

    int walk(const std::string& s) const {
        int cur = 0;
        for (char ch : s) {
            int idx = ch - 'a';
            if (idx < 0 || idx >= 26 || nodes_[cur].next[idx] == -1) return -1;
            cur = nodes_[cur].next[idx];
        }
        return cur;
    }
};

int main() {
    DSU dsu(5);
    assert(dsu.unite(0, 1) == true);
    assert(dsu.unite(1, 2) == true);
    bool no_cycle = dsu.unite(0, 2);  // 0 和 2 已连通，再次合并返回 false
    std::cout << "[DSU] unite(0,2)=" << std::boolalpha << no_cycle
              << " | components=" << dsu.components
              << " | size_of_root=" << dsu.sz[dsu.find(0)] << "\n";

    ArrayTrie trie;
    trie.insert("cat");
    trie.insert("car");
    trie.insert("dog");
    std::cout << "[Trie] search('car')=" << trie.search("car")
              << " | search('ca')=" << trie.search("ca")
              << " | starts_with('ca')=" << trie.starts_with("ca")
              << " | total_nodes=" << trie.node_count() << "\n";
    return 0;
}
```

#### 3. 编译并运行实验 1

1. **这一步干什么**：用 C++20 标准开启二级优化编译 `exp1_dsu_trie.cpp` 并执行。
2. **执行命令**：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_dsu_trie.cpp -o exp1_dsu_trie && ./exp1_dsu_trie
```

3. **参数与符号逐个解释**：
   - `g++`：GNU C++ 编译器驱动程序。
   - `-std=c++20`：启用 ISO C++20 语言与标准库特性。
   - `-O2`：开启二级编译优化（内联小函数、展开循环，贴近生产构建性能）。
   - `-Wall -Wextra`：打开全部常规警告与额外隐患检查（如有符号 无符号混比、未使用变量）。
   - `-o exp1_dsu_trie`：指定生成的二进制可执行文件名为 `exp1_dsu_trie`。
   - `./exp1_dsu_trie`：运行当前目录下编译好的可执行文件。
4. **预期输出与关键字段解读**：

```text
[DSU] unite(0,2)=false | components=3 | size_of_root=3
[Trie] search('car')=true | search('ca')=false | starts_with('ca')=true | total_nodes=8
```

- **输出怎么看**：
  - `unite(0,2)=false`：证明 `0-1` 和 `1-2` 连通后，再连 `0-2` 被并查集当场识别为冗余成环边；`components=3` 代表 `{0,1,2}`、`{3}`、`{4}` 三个连通块；`size_of_root=3` 说明根节点的 `sz` 准确累计了 3 个成员。
  - `search('ca')=false` 而 `starts_with('ca')=true`：证明 `'a'` 节点虽然在路径上存在，但 `is_end` 为 `false`，精准区分了“前缀”与“完整单词”；`total_nodes=8` 恰好对应第 2.2 节图中的 `0~7` 共 8 个节点（`"cat"` 与 `"car"` 复用了 `'c'`, `'a'` 两个节点）。

---

### 实验 2：KMP 重叠匹配与双模滚动哈希

#### 1. 核心模块拆解说明

- **KMP 为什么在匹配成功 `j == pat.size()` 时不能写 `j = 0`？**
  - 假设在 `"ababa"` 中找 `"aba"`，第一次在下标 `0..2` 匹配成功时，末尾的 `'a'` 同时也是下一个 `"aba"` 的开头！因此匹配成功时必须视作一次虚拟失配，令 `j = lps[j - 1]`，才能继续捕获重叠出现的匹配。
- **双模滚动哈希如何杜绝无符号下溢？**
  - 在 `query(l, r)` 中计算 `(h1_[r] + M1 - (h1_[l] * p1_[r - l]) % M1) % M1`，由于减数已经先 `% M1`（严格 $< M_1$），被减数先加上 `M1` 后一定严格大于减数，彻底消灭无符号负数回绕。

#### 2. 写入实验 2 独立可运行源码 `exp2_kmp_hash.cpp`

```cpp
// [文件] exp2_kmp_hash.cpp
#include <cassert>
#include <cstdint>
#include <iostream>
#include <string>
#include <utility>
#include <vector>

// 模块 A：构建 KMP 的 LPS 最长相等真前后缀表 O(M)
std::vector<int> build_lps(const std::string& pat) {
    std::vector<int> lps(pat.size(), 0);
    for (size_t i = 1, j = 0; i < pat.size(); ++i) {
        while (j > 0 && pat[i] != pat[j]) {
            j = lps[j - 1];  // 失配回退到次长相等真前后缀
        }
        if (pat[i] == pat[j]) ++j;
        lps[i] = static_cast<int>(j);
    }
    return lps;
}

// 模块 B：KMP 主串搜索（支持重叠匹配，主串指针 i 永不回退）O(N)
std::vector<int> kmp_search(const std::string& text, const std::string& pat) {
    if (pat.empty()) return {};
    std::vector<int> lps = build_lps(pat);
    std::vector<int> matches;

    for (size_t i = 0, j = 0; i < text.size(); ++i) {
        while (j > 0 && text[i] != pat[j]) {
            j = lps[j - 1];
        }
        if (text[i] == pat[j]) ++j;
        if (j == pat.size()) {
            matches.push_back(static_cast<int>(i + 1 - pat.size()));
            j = lps[j - 1];  // 关键：回退到 lps[j-1] 以继续捕获重叠匹配
        }
    }
    return matches;
}

// 模块 C：双模滚动哈希（预处理 O(N)，任意子串 [l, r) 提取比对 O(1)）
class DoubleRollingHash {
public:
    explicit DoubleRollingHash(const std::string& s) {
        size_t n = s.size();
        h1_.assign(n + 1, 0); p1_.assign(n + 1, 1);
        h2_.assign(n + 1, 0); p2_.assign(n + 1, 1);
        for (size_t i = 0; i < n; ++i) {
            uint64_t ch = static_cast<unsigned char>(s[i]) + 1ULL;  // +1 防止前导零长度碰撞
            h1_[i + 1] = (h1_[i] * B1 + ch) % M1;
            p1_[i + 1] = (p1_[i] * B1) % M1;
            h2_[i + 1] = (h2_[i] * B2 + ch) % M2;
            p2_[i + 1] = (p2_[i] * B2) % M2;
        }
    }

    std::pair<uint64_t, uint64_t> query(size_t l, size_t r) const {
        assert(l <= r && r < h1_.size());
        uint64_t x1 = (h1_[r] + M1 - (h1_[l] * p1_[r - l]) % M1) % M1;
        uint64_t x2 = (h2_[r] + M2 - (h2_[l] * p2_[r - l]) % M2) % M2;
        return {x1, x2};
    }

private:
    static constexpr uint64_t B1 = 131, M1 = 1000000007ULL;
    static constexpr uint64_t B2 = 13131, M2 = 1000000009ULL;
    std::vector<uint64_t> h1_, p1_, h2_, p2_;
};

int main() {
    auto lps = build_lps("ababac");
    std::cout << "[LPS of 'ababac'] ";
    for (int v : lps) std::cout << v << ' ';
    std::cout << "\n";

    std::string text = "ababaababa";
    auto pos = kmp_search(text, "aba");
    std::cout << "[KMP matches of 'aba' in 'ababaababa'] indices: ";
    for (int idx : pos) std::cout << idx << ' ';
    std::cout << "\n";

    DoubleRollingHash rh(text);
    bool eq_same = (rh.query(0, 5) == rh.query(5, 10));  // "ababa" vs "ababa"
    bool eq_diff = (rh.query(0, 3) == rh.query(1, 4));   // "aba"   vs "bab"
    std::cout << "[RollingHash] sub[0..5)==sub[5..10): " << std::boolalpha << eq_same
              << " | sub[0..3)==sub[1..4): " << eq_diff << "\n";
    return 0;
}
```

#### 3. 编译并运行实验 2

1. **这一步干什么**：编译并运行 KMP 与双模滚动哈希实验程序。
2. **执行命令**：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_kmp_hash.cpp -o exp2_kmp_hash && ./exp2_kmp_hash
```

3. **参数与符号逐个解释**：
   - `-std=c++20 -O2 -Wall -Wextra`：同实验 1，开启 C++20 标准、二级优化与严格告警。
   - `-o exp2_kmp_hash`：输出可执行文件名为 `exp2_kmp_hash`。
4. **预期输出与关键字段解读**：

```text
[LPS of 'ababac'] 0 0 1 2 3 0 
[KMP matches of 'aba' in 'ababaababa'] indices: 0 2 5 7 
[RollingHash] sub[0..5)==sub[5..10): true | sub[0..3)==sub[1..4): false
```

- **输出怎么看**：
  - `LPS of 'ababac'` 输出 `0 0 1 2 3 0`：与我们在第 2.3 节手算的表格分毫不差！
  - `indices: 0 2 5 7`：在 `"ababaababa"` 中，下标 `0..2` (`"aba"`) 与下标 `2..4` (`"aba"`) 共享了下标 `2` 的 `'a'`，因为命中后执行了 `j = lps[j - 1]`，重叠的 `2` 和 `7` 被完整捕获。
  - `sub[0..5)==sub[5..10): true`：通过 $O(1)$ 前缀哈希减法，无需逐字符扫描即可判定前后两段 `"ababa"` 完全一致。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：滚动哈希无符号减法未先 `+ M` 导致下溢回绕

```diff
- // ❌ 错误写法：取模后的 h1_[r] 完全可能小于 (h1_[l] * p1_[r - l]) % M1
- // 在 uint64_t 下直接相减会瞬间下溢成接近 2^64 的错误大数！
- uint64_t x1 = (h1_[r] - (h1_[l] * p1_[r - l]) % M1) % M1;
+ // ✅ 正确写法：先给被减数加上一个 M1，确保括号内结果恒为正数后再对 M1 取模
+ uint64_t x1 = (h1_[r] + M1 - (h1_[l] * p1_[r - l]) % M1) % M1;
```

- **原因说明**：前缀哈希每一步都对 $M_1$ 取了模，`h1_[r]` 与 `h1_[l]` 之间不再有数值大小单调性；C++ 无符号整数减法一旦出现负数就会模 $2^{64}$ 回绕，而 $2^{64}$ 并不是 $M_1$ 的整数倍，后续 `% M1` 的余数彻底损坏。

### 4.2 踩坑 2：数组池 Trie 在同一条赋值语句里同时寻址与 `emplace_back()` 扩容

```diff
- // ❌ 错误写法：编译器可能先算出左侧 nodes_[cur].next[idx] 的内存地址，
- // 随后右侧 allocate_node() 触发 vector 扩容搬家，左侧直接写进已释放的旧野内存！
- nodes_[cur].next[idx] = allocate_node();
+ // ✅ 正确写法：先完成 vector 扩容并拿到新节点整数下标，再通过 nodes_[cur] 新缓冲区寻址赋值
+ int new_idx = static_cast<int>(nodes_.size());
+ nodes_.emplace_back();
+ nodes_[cur].next[idx] = new_idx;
```

- **原因说明**：`std::vector` 扩容时会重新分配一块更大的堆内存并释放旧内存；任何跨越 `emplace_back()` `push_back()` 的元素引用或左值求值都会导致 Undefined Behavior（UB）。

### 4.3 踩坑 3：并查集在 `unite(a, b)` 中忘了先 `find` 根节点就直接连 `parent[b] = a`

```diff
  bool unite(int a, int b) {
-     // ❌ 错误写法：直接把节点 b 的父指针改成 a，把原本 b 头顶上的整棵子树和老根全丢了！
-     if (find(a) == find(b)) return false;
-     parent[b] = a;
+     // ✅ 正确写法：先将 a 和 b 更新为各自集合的根节点，永远只让“根连根”！
+     a = find(a);
+     b = find(b);
+     if (a == b) return false;
+     if (sz[a] < sz[b]) std::swap(a, b);
+     parent[b] = a;
+     sz[a] += sz[b];
      return true;
  }
```

- **原因说明**：并查集合并的是两个**集合（两棵树）**，必须让一棵树的**根节点**指向另一棵树的**根节点**；如果只改某个底层叶子节点的 `parent`，相当于把这个节点从原集合强行叛逃出来，原集合其余节点依然不连通。

---

## 五、自测与面试追问

1. **自测 1**：并查集中如果只做“路径压缩”不做“按大小合并”，或者只做“按大小合并”不做“路径压缩”，单次操作的时间复杂度分别是多少？
2. **自测 2**：如何利用 KMP 的 `lps` 数组，在 $O(N)$ 时间内且不开辟拼接字符串的前提下，判断一个字符串 `s` 是否可以由某个子串重复多次构成（LeetCode 459）？
3. **面试追问**：如果要在一篇 10MB 的文章里同时检索 10,000 个违规敏感词，该用什么算法？为什么 Linux 的 `grep` 命令在单模式串搜索时往往优先用 Boyer-Moore（BM）而不是 KMP？

> [!tip]- 💡 点击查看解析
> 1. **并查集两项优化的复杂度拆解**：
>    - **仅按大小合并（无路径压缩）**：每次合并小树深度 $+1$ 时集合总节点数至少翻倍，树高严格 $\le \log_2 N$，单次 `find` 最坏与平均均为 $O(\log N)$（优点是**支持用栈按序回滚撤销合并**）。
>    - **仅路径压缩（无按大小合并）**：可以专门构造先合并成深树再只查顶层节点的序列，均摊复杂度为 $\Theta(\log N)$。
>    - **两者同时开启**：Tarjan 证明其均摊时间复杂度降至反阿克曼函数 $O(\alpha(N))$，对于一切实际可能的 $N$ 均有 $\alpha(N) \le 4$。
> 2. **KMP `lps` 巧解最小重复周期**：
>    - 对长度为 $n$ 的字符串 `s` 求完 `lps` 表后，最后一个位置 `len = lps[n - 1]` 代表整个字符串的最长相等真前后缀长度。
>    - 如果 `s` 是由长度为 $p$ 的最小周期子串重复 $k$ 次（$k \ge 2$）构成的，那么错开一个周期后，前 $(k - 1)$ 个周期与后 $(k - 1)$ 个周期必然完全重合，此时必然有 `len = (k - 1) * p > 0`，即最小周期长度就是 `p = n - lps[n - 1]`。
>    - 因此只需一行判定：`lps[n - 1] > 0 && n % (n - lps[n - 1]) == 0`。
> 3. **多模式串 AC 自动机与工业界 `grep` 选型**：
>    - **10,000 个敏感词同时匹配**：用 KMP 要扫 10,000 遍文章，耗时 $O(K \cdot N)$；标准解法是 **AC 自动机（Aho-Corasick）**——先把所有敏感词插入一棵 **Trie 字典树**，再在 Trie 上通过 BFS 构建类似 KMP `lps` 的 **失配指针（`fail` 指针）**，从而只需扫描文章 **1 遍**（$O(N + \text{命中数})$）即可抓出所有敏感词。
>    - **为什么 `grep` 偏爱 BM 算法**：KMP 从左往右比对，主串每个字符至少要读一遍，是严格的 $\Theta(N)$；而 **Boyer-Moore（BM）** 从模式串的**最后一个字符往前倒着比**，当发现主串当前位置的字符根本不在模式串里出现时（坏字符规则），主串指针可以直接一口气跳过 $M$ 个字符，在普通自然语言文本上平均时间复杂度达到**亚线性 $O(N / M)$**！

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 并查集（Union-Find）能解决什么问题？它不擅长解决什么问题？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：并查集擅长动态维护**等价类与连通分量**（合并两个集合、判断两点是否连通、统计集合个数）；它**不擅长**直接拆分已合并的集合，也不能直接给出两点间最短路径。
> - **原理解释**：底层只需一个 `parent` 数组（外加 `size` 或 `rank` 数组）。同时开启“路径压缩”和“按大小 按秩合并”后，单次操作均摊复杂度为反阿克曼函数 $O(\alpha(N))$，工程上可视为常数时间。
> - **常见误区**：试图在合并后的并查集里直接“断开一条边”。并查集压缩路径后已经丢失了原始边拓扑，无法直接撤销任意历史合并。

### 2. [基础必答] 字典树（Trie）相比哈希表，在字符串场景下的核心优势和代价是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：Trie 的核心优势是天然支持**前缀匹配**与按字典序遍历，查询耗时只与词长 $L$ 有关（$O(L)$）；代价是**节点指针内存开销大**且缓存局部性较差。
> - **原理解释**：哈希表虽然做“完整单词精确匹配”非常快，但无法高效回答“以 `pre` 开头的单词有哪些”。Trie 把公共前缀合并到同一条路径上，查前缀只需顺着字符往下走 $L$ 步；但如果每个节点固定开 26 个甚至 128 个子节点指针，稀疏字符串集合会浪费大量内存。
> - **常见误区**：只存节点分支而不设置 `is_end` 结束标记，导致插入 `"apple"` 后误判 `"app"` 也存在于字典中。

### 3. [机制追问] KMP 字符串匹配算法为什么能做到 $O(N + M)$，不用像暴力匹配那样回退主串指针？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：KMP 利用模式串自身的**最长相等前后缀表（`next` 或 `lps` 数组）**，在失配时把模式串滑到下一个可能对齐的位置，主串指针 `i` **永不回退**。
> - **原理解释**：当主串和模式串在模式串下标 `j` 处失配时，说明 `pattern[0..j-1]` 已经完全匹配了主串刚扫过的那段字符。`lps[j - 1]` 告诉我们这段已匹配前缀里最长的“前缀等于后缀”的长度，因此模式串直接跳到 `j = lps[j - 1]` 继续比较即可，跳过所有注定失败的对齐。
> - **常见误区**：背错了 `lps` 数组的含义——“最长相等前后缀”必须是**真前缀和真后缀**（不能等于子串自身全长），否则失配跳转时会原地死循环。

### 4. [易混辨析] 字符串滚动哈希（Rolling Hash）为什么有时候需要双哈希或大质数取模？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：为了把不同子串撞出相同哈希值的**碰撞概率降到可忽略**，防止在测试数据或恶意输入下发生误判。
> - **原理解释**：如果只使用单一模数（如 `1000000007`），根据生日悖论，只要比较约 $\sqrt{10^9} \approx 3 \times 10^4$ 个子串就很有可能发生至少一次碰撞。工程与算法题里常用“双哈希”（两组不同的基数和质数模数同时相等才算相等）或自然溢出配合二次逐字符核对来保证正确性。
> - **常见误区**：在把字符串哈希当成“绝对相等判定”的同时使用小模数，或忘记给负余数加回模数（`(x % mod + mod) % mod`）。

### 5. [易混辨析] 同样是做“子串查找”，工程中什么时候用 KMP，什么时候用双指针或直接用 `std::string::find`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：日常工程业务代码优先直接用标准库 `std::string::find`（`<string>`）；只有明确要求最坏线性时间 $O(N + M)$ 防退化、流式单遍扫描不回退主串时才手写 KMP 或 AC 自动机。
> - **原理解释**：`std::string::find` 底层经过高度优化且无需额外申请 `lps` 数组内存；但在需要严格防恶意构造输入（如 `aaaa...ab` 逼暴力算法退化到 $O(NM)$）或网络流逐字节匹配时，KMP 的最坏时间保证至关重要。
> - **常见误区**：在普通业务代码里过度炫技手写 KMP，反而引入了下标越界 bug 和更高的维护成本。

## 六、本课通关打卡

- [ ] 我能不看资料在 3 分钟内写出包含“路径压缩 + 按大小合并 + 连通分量计数”的 `DSU` 结构体，并解释 `unite` 返回 `false` 代表发现环。
- [ ] 我已独立编译并运行 `exp1_dsu_trie.cpp` 与 `exp2_kmp_hash.cpp`，理解为什么数组池 Trie 在 `emplace_back()` 时必须分两步赋值。
- [ ] 我能手算出 `"ababac"` 的 `lps` 数组，并说清楚双模滚动哈希中 `+ 1ULL`（防前导零碰撞）与 `+ M1`（防无符号减法下溢）的作用。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ALGO-07_二叉树BST红黑树直觉与TopK堆]]
- **下一课**：[[ALGO-09_图论BFS_DFS拓扑排序Dijkstra与MST]]
- **进度打勾**：[[00_学习总控台(MOC)#08. 数据结构与算法（10 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

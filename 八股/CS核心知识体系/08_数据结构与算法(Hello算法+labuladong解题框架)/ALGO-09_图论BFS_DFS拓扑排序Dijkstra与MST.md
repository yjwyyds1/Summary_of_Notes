---
id: ALGO-09
title: 图论BFS_DFS拓扑排序Dijkstra与MST
aliases:
  - ALGO-09
  - 图论最短路Dijkstra
  - 拓扑排序Kahn
  - 最小生成树Kruskal
module: 08_数据结构与算法(Hello算法+labuladong解题框架)
source_books:
  - "《算法导论（CLRS）》第 22 章、第 23 章、第 24 章"
  - "《labuladong 的算法笔记》图论专题"
  - "《Hello 算法》第 9 章"
prerequisites:
  - "[[ALGO-07_二叉树BST红黑树直觉与TopK堆]]"
  - "[[ALGO-08_并查集Trie字典树与KMP字符串哈希]]"
status: todo
estimated_minutes: 55
tags:
  - 图论
  - 拓扑排序
  - 最短路径Dijkstra
  - 最小生成树MST
---

# ALGO-09：图论BFS_DFS拓扑排序Dijkstra与MST

> [!abstract] 🧭 本课定位
> 学完本课，你能搞懂稀疏图邻接表建图、Kahn 拓扑排序与有向图三色 DFS 判环、堆优化 Dijkstra 的“懒删除”机制与负权边失效原因，以及 Kruskal 最小生成树，并能独立运行两大拆解实验。
> - **关联阅读**：[[NET-03_Socket全链路调用与SO_REUSEADDR复用]]（OSPF 路由协议底层即 Dijkstra）、[[DB-05_事务ACID隔离级别与MVCC_ReadView]]（InnoDB 死锁检测 Wait-for Graph 有向图判环）
> - **上一课**：[[ALGO-08_并查集Trie字典树与KMP字符串哈希]] ｜ **下一课**：[[ALGO-10_回溯剪枝与动态规划DP五步法]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

我们在 [[ALGO-07_二叉树BST红黑树直觉与TopK堆]] 学过的树，只是“每个节点至多一个父节点、且绝对无环”的温室特例；而真实世界的工程问题（高德导航路网、C++ 编译依赖、`systemd` 启动顺序、数据库事务死锁检测）全都是**允许任意多对多连接、存在有向环、且边上带有权重（代价）的图（Graph）**。

### 1.1 四大工程痛点与破局直觉

1. **建图痛点：为什么 10 万个节点的图开二维数组会当场内存爆炸（OOM）？**
   - 初学者喜欢开 `int graph[N][N]`（邻接矩阵），当顶点数 $V = 10^5$ 时，$10^5 \times 10^5 \times 4\text{B} \approx 40\text{GB}$ 内存直接崩盘！
   - 现实中的路网和社交网几乎都是**稀疏图**（每个路口只连着 3~4 条马路，$E \approx V \ll V^2$）。改用**邻接表** `vector<vector<pair<int, int>>> adj(V)`，每个人只拿一个动态小数组存自己真实连出去的邻居，内存从 40GB 骤降到几 MB（$O(V + E)$）。
2. **依赖调度与死锁痛点：1000 个微服务有先后依赖，怎么排启动顺序？怎么知道有没有循环死锁？**
   - 如果 A 等 B、B 等 C、C 又等 A，系统就会永远卡死。
   - **Kahn 拓扑排序（BFS 剥洋葱法）**统计每个任务的“入度（还有几个前置依赖没完成）”：每次只把**入度为 `0`** 的任务放进队列执行，执行完就把它的所有下游任务入度减 `1`；如果最后成功执行的任务总数 `< N`，说明剩下的任务互相咬尾形成了**有向环**！
3. **带权最短路痛点：为什么有了边权之后，普通 BFS 找出的“最少跳数”不再是最短路？**
   - 普通 BFS 按“跳数（层数）”一圈圈往外扩，只能保证经过的**边数最少**；但如果直达高速收费 100 元，而绕 2 条辅路只要 `1 + 2 = 3` 元，普通 BFS 就会在第一层错误锁定 100 元。
   - **堆优化 Dijkstra** 把普通队列换成**小顶堆（优先队列）**：每次永远挑当前距离起点**总路程最短**的节点 `u` 出队，并用它去松弛邻居（`dist[u] + w < dist[v]`）。只要全图**没有任何负权边**，当前最近的点不可能通过别的更远的点再绕一条正数边变得更近，因此出队瞬间就能**永久锁死最短路**！
4. **全网最低成本铺路痛点：要把 $N$ 个城市全部用光纤连起来，怎么选边总造价最低？**
   - $N$ 个城市连通只需要 $N - 1$ 条边（构成一棵生成树）。
   - **Kruskal 最小生成树（MST）**采用极致贪心：把所有候选光纤按造价**从小到大排序**，便宜的先挑；挑之前用 [[ALGO-08_并查集Trie字典树与KMP字符串哈希]] 的**并查集**看一眼两端城市是不是已经通了——没通就选上合并，已经通了就跳过（防止花冤枉钱修环路），凑够 $N - 1$ 条边直接收工。

> [!summary] ⚡ 核心结论
> 1. **建图铁律**：$V \le 500$ 的稠密图或跑 Floyd 才用邻接矩阵；$V > 1000$ 的工程与算法题一律用**邻接表**（空间 $O(V + E)$）。
> 2. **有向图判环双保险**：Kahn BFS 看最终出队节点数是否严格等于 $V$（`< V` 即有环）；DFS 判环严禁用单个 `bool visited[]`，必须用**三色标记法**（`0=未访`, `1=当前递归栈中`, `2=已彻底退栈`）。
> 3. **Dijkstra 两条生命线**：① **严禁存在负权边**（哪怕一条负权边也会击穿贪心前提，含负权需切 Bellman-Ford）；② 弹出堆顶必须立刻写 `if (d > dist[u]) continue;` **懒删除过滤过期旧记录**。
> 4. **区分 MST 与最短路径树（SPT）**：Kruskal 求的是“连通所有点的**全图总权值最小**”，Dijkstra 求的是“**起点到每个点的单源距离最短**”，两者优化的目标完全不同。

---

## 二、核心原理分步讲透

### 2.1 图论算法全景选型决策树

```mermaid
flowchart TD
    G["遇到图论问题"] --> Q1{"1. 求先后依赖顺序 / 有向图判环?"}
    G --> Q2{"2. 求两点/单源/全源最短路径?"}
    G --> Q3{"3. 求连通所有顶点的最小总成本?"}

    Q1 -->|"首选"| K1["Kahn BFS 拓扑排序 (维护入度 indeg[])"]
    Q1 -->|"备选"| K2["DFS 三色标记法 (0未访 / 1栈中 / 2已完成)"]

    Q2 --> W0["所有边权相等(或无权): 普通队列 BFS O(V+E)"]
    Q2 --> W01["边权只有 0 和 1: 双端队列 0-1 BFS O(V+E)"]
    Q2 --> W1["边权全为非负数 (w >= 0): 堆优化 Dijkstra O((V+E)logV)"]
    Q2 --> W2["存在负权边 / 需判负环: Bellman-Ford O(VE)"]
    Q2 --> W3["多源任意两点最短路 (V <= 400): Floyd 动态规划 O(V^3)"]

    Q3 -->|"稀疏图首选"| M1["Kruskal 算法: 边排序 + 并查集判环 O(E log E)"]
    Q3 -->|"稠密图备选"| M2["Prim 算法: 以点扩树 O(V^2) 或 O(E log V)"]
```

### 2.2 Kahn 拓扑排序 vs 有向图 DFS 三色标记：为什么单个 `bool visited` 会误判环？

1. **Kahn 算法（BFS 入度剥洋葱）的四步闭环**：
   - **第 1 步（统计入度）**：遍历所有有向边 `u -> v`，构建邻接表 `adj[u].push_back(v)`，同时令 `indeg[v]++`。
   - **第 2 步（零入度入队）**：扫描所有节点 $0 \dots V-1$，把所有 `indeg[i] == 0`（没有任何前置依赖）的节点推入队列 `q`。
   - **第 3 步（出队剥边）**：弹出队头 `u` 加入拓扑结果 `order`，遍历 `u` 的每个邻居 `v`，将 `--indeg[v]`；一旦某个 `v` 的入度减到 `0`，说明它的所有前置任务都做完了，立刻将 `v` 入队。
   - **第 4 步（判环）**：循环结束时，若 `order.size() == V` 则返回合法拓扑序列；若 `order.size() < V`，说明剩下的节点互相依赖导致入度永远 $\ge 1$，**图中必有有向环**！

2. **为什么有向图用 DFS 判环时，单个 `bool visited[]` 会把无环菱形图冤枉成有环？**

```mermaid
flowchart TD
    subgraph Diamond["无环菱形有向图 (DAG)"]
        A["节点 0"] --> B["节点 1"] --> D["汇点 3"]
        A --> C["节点 2"] --> D
    end
    subgraph Cycle["真有向环 (回边指向栈中祖先)"]
        X["节点 0 (color=1 栈中)"] --> Y["节点 1 (color=1 栈中)"] --> Z["节点 2 (color=1 栈中)"]
        Z -->|"回边指向 color==1 !"| X
    end
```

   - 看左边的无环菱形图 `0 -> 1 -> 3` 和 `0 -> 2 -> 3`：如果只用一个 `bool visited[]`，DFS 先顺着左分支 `0 -> 1 -> 3` 走到底，把 `3` 标为 `visited[3] = true` 并回溯退栈。
   - 接着 DFS 走右分支 `0 -> 2 -> 3`，在节点 `2` 看到邻居 `3` 的 `visited[3]` 已经是 `true` 了！如果此时认为“遇到已访问节点就是环”，就会把完全无环的菱形 DAG 误判为有环！
   - **三色标记法的正解**：必须区分“当前还在我头顶递归调用栈里的祖先”和“早就退栈走完的旁系分支”：
     - `color[u] = 0`（白色 White）：尚未访问。
     - `color[u] = 1`（灰色 Gray）：**正在当前 DFS 递归调用栈上**（我是你的祖先，还没退栈）。
     - `color[u] = 2`（黑色 Black）：以 `u` 为根的子树已经全部搜索完毕并安全退栈。
     - **判环铁律**：当从 `u` 遍历邻居 `v` 时，**只有遇到 `color[v] == 1`（灰色祖先，构成回边 Back Edge）才是真的有向环**；遇到 `color[v] == 2`（黑色旁系）说明别人早就安全走过了，直接跳过即可！

### 2.3 堆优化 Dijkstra：手把手推演“懒删除”与“负权边击穿反例”

1. **为什么 C++ `std::priority_queue` 需要“懒删除（Lazy Deletion）”？**
   - 标准库的小顶堆**不支持原地修改堆内某个元素的优先级（没有 `decrease_key` 接口）**。
   - 当我们发现一条到节点 `1` 更近的路（比如从 `dist[1] = 4` 缩减为 `dist[1] = 3`）时，我们只能把新的 `{3, 1}` 直接 `push` 进堆里，而原来那个过期的旧记录 `{4, 1}` 还留在堆底。
   - 等到未来某个时刻旧记录 `{4, 1}` 终于浮到堆顶被 `pop` 出来时，只需一行 **`if (d > dist[u]) continue;`**（发现弹出来的距离 `4` 比当前账本上的最优距离 `dist[1] = 3` 还要大），当场把它扔掉即可！

2. **四节点图逐帧手算推演**（边：`0->1(4)`, `0->2(1)`, `2->1(2)`, `2->3(5)`, `1->3(1)`）：

| 步数 | 弹出堆顶 `(d, u)` | 懒删除检查 `d > dist[u]` | 松弛邻居操作 `dist[u] + w < dist[v]` | 更新后 `dist[0..3]` | 此时小顶堆内元素 |
| :---: | :---: | :--- | :--- | :---: | :--- |
| **初始** | — | — | 起点 `dist[0] = 0` 入堆 | `[0, ∞, ∞, ∞]` | `[(0,0)]` |
| **Step 1** | `(0, 0)` | `0 == 0`（有效） | 更新 `1` 为 `4`，更新 `2` 为 `1` | `[0, 4, 1, ∞]` | `[(1,2), (4,1)]` |
| **Step 2** | `(1, 2)` | `1 == 1`（有效） | 经 `2->1` 得 `1+2=3 < 4` 更新 `1`；经 `2->3` 得 `6` | `[0, 3, 1, 6]` | `[(3,1), (4,1), (6,3)]` |
| **Step 3** | `(3, 1)` | `3 == 3`（有效） | 经 `1->3` 得 `3+1=4 < 6` 更新 `3` | `[0, 3, 1, 4]` | `[(4,1), (4,3), (6,3)]` |
| **Step 4** | **`(4, 1)`** | **`4 > dist[1](3)` 过期跳过！** | 不执行任何邻居扫描 | `[0, 3, 1, 4]` | `[(4,3), (6,3)]` |
| **Step 5** | `(4, 3)` | `4 == 4`（有效） | `3` 无出边；随后 `(6,3)` 因 `6 > 4` 被跳过 | **`[0, 3, 1, 4]`** | `[]`（结束） |

3. **为什么哪怕只有一条负权边，Dijkstra 也会算错？**

```mermaid
flowchart TD
    N0["起点 0"] -->|"w = 2 (第1步先被弹出并永久锁死 dist[1]=2)"| N1["终点 1"]
    N0 -->|"w = 5"| N2["中转点 2"]
    N2 -->|"w = -10 (实际绕道 0->2->1 总长 = 5 + (-10) = -5 !)"| N1
```

   - Dijkstra 的核心假设是：**“越走总路程一定不会变短（单调递增）”**。
   - 在上图中，起点 `0` 看一眼两个邻居：`1` 距离 `2`，`2` 距离 `5`；小顶堆毫不犹豫先弹出 `1`，并认为“既然连去 `2` 的第一步都要花 `5`，从 `2` 绕过来绝对不可能比 `2` 更短”。
   - 殊不知 `2 -> 1` 是一条 `-10` 的负权边，绕道 `0 -> 2 -> 1` 实际只需 `5 + (-10) = -5`！只要图中有负权边，贪心前提崩溃，必须改用允许反复松弛 $V - 1$ 轮的 **Bellman-Ford 算法**。

### 2.4 五大核心图论算法横向对比表

| 算法名称 | 核心解决问题 | 时间复杂度 | 空间复杂度 | 适用前提与工业落地场景 |
| :--- | :--- | :--- | :--- | :--- |
| **普通 BFS 0-1 BFS** | 无权图 0-1 权图单源最短路 | $O(V + E)$ | $O(V)$ | 边权全为 `1`（普通队列）或仅含 `0/1`（双端队列 `deque`） |
| **Kahn 拓扑排序** | DAG 依赖排序、有向图判环 | $O(V + E)$ | $O(V + E)$ | 仅限有向图；Make/Bazel 编译调度、任务流水线 |
| **堆优化 Dijkstra** | 非负权图单源最短路 | $O((V + E) \log V)$ | $O(V + E)$ | **所有边权必须 $\ge 0$**；OSPF 路由协议、地图导航 |
| **Bellman-Ford** | 含负权边单源最短路、判负环 | $O(V \cdot E)$ | $O(V)$ | 可含负权；第 $V$ 轮仍能松弛说明存在可无限刷钱的**负权环** |
| **Kruskal MST** | 无向连通图最小生成树 | $O(E \log E)$ | $O(V + E)$ | 无向图；城市光纤铺设、局域网最小代价组网 |

> [!note]- 🔎 进阶拓展：0-1 BFS 双端队列原理与 A* 启发式寻路
> - **0-1 BFS 为什么能省掉堆的 $\log V$**：当图中边权只有 `0` 和 `1` 时，队列中任意时刻的节点距离最多只相差 `1`（前半段全是 $d$，后半段全是 $d+1$）。我们改用双端队列 `std::deque`：从 `u` 走权值为 `0` 的边松弛成功时，新距离还是 $d$，直接 `push_front(v)` 插到队头；走权值为 `1` 的边松弛成功时，新距离是 $d+1$，直接 `push_back(v)` 放到队尾。这样无需堆排序就能天然维持队列单调递增，时间严格 $O(V + E)$！
> - **从 Dijkstra 到 A\* 寻路**：Dijkstra 像水波一样向四面八方盲目均匀扩散（优先级 $f(u) = g(u)$，即起点到 `u` 的实测距离）；而游戏与导航中的 **A\* 算法**给堆优先级加上了到终点的预估距离（如曼哈顿距离或欧氏距离）$f(u) = g(u) + h(u)$。只要预估函数 $h(u)$ 永远不超过真实剩余距离（可采纳性），A\* 就能像激光一样直奔终点且保证100%找到最短路。

---

## 本章用到的头文件、库接口与命令参数速查

`vector`、`assert`、`std::cout` 和命令参数见 [[ALGO-01_复杂度均摊分析与循环不变量]]，`array` 和整数上界见 [[ALGO-02_数组前缀和差分与双指针滑动窗口]]，`deque` 见 [[ALGO-04_栈队列单调栈与单调队列模板]]，`pair` 见 [[ALGO-06_半开区间二分上下界零Bug模板]]，排序与小顶堆见 [[ALGO-07_二叉树BST红黑树直觉与TopK堆]]，`iota` 见 [[ALGO-08_并查集Trie字典树与KMP字符串哈希]]。下列片段使用 C++17，头文件放在文件开头，其他语句放在 `main` 内。

### `std::queue` 按先进先出顺序访问顶点

```cpp
#include <queue>
std::queue<int> pending;
pending.push(2);
pending.push(5);
int first = pending.front();  // 2
pending.pop();                // 删除 2，队首变成 5
```

`<queue>` 提供普通队列。`push` 从队尾加入，`front` 查看队首，`pop` 删除队首且不返回值。取出或删除前先用 `empty()` 判断非空。广度优先遍历一般在入队时标记节点已经发现，避免重复入队。

### 用距离和顶点编号组成小顶堆元素

```cpp
#include <functional>
#include <queue>
#include <utility>
#include <vector>
using Entry = std::pair<long long, int>;
std::priority_queue<Entry, std::vector<Entry>, std::greater<Entry>> pending;
pending.push({8, 2});
pending.push({3, 5});
Entry next = pending.top();  // {3, 5}
```

`Entry` 的第一项表示距离，第二项表示顶点编号。`pair` 按字典序比较，因此先比较距离，距离相同时比较顶点编号。堆不会自动更新已有项，Dijkstra 实验将更短距离作为新项入堆，取出时再检查旧距离。

### `std::array` 表示加权边

```cpp
#include <algorithm>
#include <array>
#include <vector>
std::vector<std::array<int, 3>> edges{{5, 0, 1}, {2, 1, 2}};
std::sort(edges.begin(), edges.end());
// edges.front() 是 {2, 1, 2}
```

每条边依次保存权重、起点和终点。`array` 默认按字典序比较，所以 `sort` 首先按权重排序，权重相同时继续比较顶点编号。Kruskal 算法可以按这个顺序检查边。

### 选择无穷大标记时留出计算空间

```cpp
#include <climits>
long long inf = LLONG_MAX / 4;
```

`LLONG_MAX` 是当前实现中 `long long` 的最大值。用它的一部分作为不可达标记可以留出一定余量，但仍要约束输入权重与路径和的范围，再执行加法。未到达的顶点不应直接参与距离相加。

本节对照 [std::queue](https://en.cppreference.com/w/cpp/container/queue)、[std::priority_queue](https://en.cppreference.com/w/cpp/container/priority_queue) 和 [std::array 比较](https://en.cppreference.com/w/cpp/container/array/operator_cmp)，2026-12-24 核验。

---
## 三、动手实践：分步拆解与可运行实验

我们把图论核心算法拆分为**两个独立可编译运行的实验**：
- **实验 1**：聚焦有向图依赖与环检测——同时实现 **Kahn BFS 拓扑排序**与 **DFS 三色标记判环**，直观验证菱形 DAG 不会误报、真环精准拦截。
- **实验 2**：聚焦带权图优化——实现**堆优化 Dijkstra（带懒删除统计）**与 **Kruskal 最小生成树**。

### 步骤 1：创建本地实验工作目录

1. **这一步干什么**：建立独立的 `algo-09` 实验目录并进入该目录。
2. **执行命令**：

```bash
mkdir -p ~/cs-lab/algo-09 && cd ~/cs-lab/algo-09
```

3. **参数与符号逐个解释**：
   - `mkdir -p`：递归创建目录，若 `~/cs-lab/algo-09` 已存在则静默成功。
   - `&& cd ~/cs-lab/algo-09`：创建成功后立即切换工作目录。
4. **预期效果**：当前终端路径位于 `~/cs-lab/algo-09`。

---

### 实验 1：Kahn 拓扑排序 vs DFS 三色标记有向图判环

#### 1. 核心模块拆解说明

- `kahn_topo_sort`：通过 `indeg` 数组统计入度，每次弹出入度为 `0` 的节点并削减邻居入度；若最终 `order.size() < n`，直接返回空数组表示检测到有向环。
- `has_cycle_dfs_3color`：使用 `color` 数组（`0=未访问`, `1=正在当前递归栈中`, `2=已彻底退栈`）。注意在菱形图 `0->1->3, 0->2->3` 中，第二次遇到节点 `3` 时 `color[3] == 2`，安全跳过绝不误报！

#### 2. 写入实验 1 独立可运行源码 `exp1_topo_cycle.cpp`

```cpp
// [文件] exp1_topo_cycle.cpp
#include <cassert>
#include <iostream>
#include <queue>
#include <utility>
#include <vector>

// 模块 A：Kahn BFS 拓扑排序（返回拓扑序列；若有环则返回空 vector）
std::vector<int> kahn_topo_sort(int n, const std::vector<std::pair<int, int>>& edges) {
    std::vector<std::vector<int>> adj(n);
    std::vector<int> indeg(n, 0);
    for (auto [u, v] : edges) {
        adj[u].push_back(v);
        ++indeg[v];
    }

    std::queue<int> q;
    for (int i = 0; i < n; ++i) {
        if (indeg[i] == 0) q.push(i);
    }

    std::vector<int> order;
    order.reserve(n);
    while (!q.empty()) {
        int u = q.front();
        q.pop();
        order.push_back(u);
        for (int v : adj[u]) {
            if (--indeg[v] == 0) {
                q.push(v);
            }
        }
    }
    return static_cast<int>(order.size()) == n ? order : std::vector<int>{};
}

// 模块 B：DFS 三色标记法有向图判环（0=White未访, 1=Gray递归栈中, 2=Black已退栈）
bool has_cycle_dfs_3color(int n, const std::vector<std::pair<int, int>>& edges) {
    std::vector<std::vector<int>> adj(n);
    for (auto [u, v] : edges) adj[u].push_back(v);

    std::vector<int> color(n, 0);
    auto dfs = [&](auto&& self, int u) -> bool {
        color[u] = 1;  // 入栈染成灰色（代表当前递归链上的祖先）
        for (int v : adj[u]) {
            if (color[v] == 1) return true;                 // 撞上灰色祖先 = 抓到有向环！
            if (color[v] == 0 && self(self, v)) return true; // 白色未访问则继续深搜
            // 若 color[v] == 2 (黑色)，说明是早已退栈的其它分支，安全忽略
        }
        color[u] = 2;  // 退栈染成黑色
        return false;
    };

    for (int i = 0; i < n; ++i) {
        if (color[i] == 0 && dfs(dfs, i)) return true;
    }
    return false;
}

int main() {
    // 场景 1：菱形无环有向图 0->1->3, 0->2->3
    std::vector<std::pair<int, int>> dag_edges = {{0, 1}, {0, 2}, {1, 3}, {2, 3}};
    auto order = kahn_topo_sort(4, dag_edges);
    bool dag_cycle = has_cycle_dfs_3color(4, dag_edges);

    std::cout << "[Diamond DAG] Kahn order: ";
    for (int u : order) std::cout << u << ' ';
    std::cout << "| 3-Color DFS has_cycle=" << std::boolalpha << dag_cycle << "\n";

    // 场景 2：含环有向图 0->1->2->0
    std::vector<std::pair<int, int>> cycle_edges = {{0, 1}, {1, 2}, {2, 0}};
    auto cycle_order = kahn_topo_sort(3, cycle_edges);
    bool real_cycle = has_cycle_dfs_3color(3, cycle_edges);

    std::cout << "[Directed Cycle] Kahn order size=" << cycle_order.size()
              << " | 3-Color DFS has_cycle=" << real_cycle << "\n";
    return 0;
}
```

#### 3. 编译并运行实验 1

1. **这一步干什么**：编译并运行拓扑排序与三色 DFS 判环对比实验。
2. **执行命令**：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_topo_cycle.cpp -o exp1_topo_cycle && ./exp1_topo_cycle
```

3. **参数与符号逐个解释**：
   - `g++ -std=c++20 -O2 -Wall -Wextra`：使用 C++20 标准、O2 优化和全量编译警告。
   - `-o exp1_topo_cycle && ./exp1_topo_cycle`：生成可执行文件并立即运行。
4. **预期输出与关键字段解读**：

```text
[Diamond DAG] Kahn order: 0 1 2 3 | 3-Color DFS has_cycle=false
[Directed Cycle] Kahn order size=0 | 3-Color DFS has_cycle=true
```

- **输出怎么看**：
  - 在菱形图 `0->1->3, 0->2->3` 中，Kahn 输出合法拓扑序 `0 1 2 3`，三色 DFS 报告 `has_cycle=false`（节点 `3` 虽然被节点 `1` 和 `2` 两次访问，但第二次访问时 `color[3] == 2`，没有误判为环）。
  - 在环图 `0->1->2->0` 中，所有节点入度均为 `1`，没有任何节点能进入 Kahn 队列，故 `order size=0`；同时三色 DFS 在 `2 -> 0` 时发现 `color[0] == 1`，精准报告 `has_cycle=true`。

---

### 实验 2：堆优化 Dijkstra（带懒删除观测）与 Kruskal 最小生成树

#### 1. 核心模块拆解说明

- 在 `dijkstra` 中，`INF` 设为 `LLONG_MAX / 4`（约 $2.3 \times 10^{18}$），既远大于常规路径总和，又能彻底防止 `dist[u] + w` 发生有符号加法溢出。我们特意增加了 `skipped_stale` 计数器，让你亲眼看到懒删除 `if (d > dist[u]) continue;` 拦截了多少条过期堆记录。
- 在 `kruskal_mst` 中，边用 `std::array<int, 3>` 存成 `{weight, u, v}`，直接调用 `std::sort` 即可按权重升序排列；每选入一条连接两个不同连通分量的边，若 `++picked == n - 1` 则立即提前返回。

#### 2. 写入实验 2 独立可运行源码 `exp2_dijkstra_kruskal.cpp`

```cpp
// [文件] exp2_dijkstra_kruskal.cpp
#include <algorithm>
#include <array>
#include <cassert>
#include <climits>
#include <functional>
#include <iostream>
#include <numeric>
#include <queue>
#include <utility>
#include <vector>

// 模块 A：堆优化 Dijkstra（返回最短距离数组与懒删除拦截次数）
std::pair<std::vector<long long>, int> dijkstra(
    int n, const std::vector<std::vector<std::pair<int, int>>>& adj, int src) {
    constexpr long long INF = LLONG_MAX / 4;
    std::vector<long long> dist(n, INF);

    using P = std::pair<long long, int>;  // {当前累计距离, 顶点编号}
    std::priority_queue<P, std::vector<P>, std::greater<P>> pq;

    dist[src] = 0;
    pq.push({0, src});
    int skipped_stale = 0;

    while (!pq.empty()) {
        auto [d, u] = pq.top();
        pq.pop();

        // 懒删除核心防线：若弹出的旧距离严格大于当前已知最优距离，直接跳过！
        if (d > dist[u]) {
            ++skipped_stale;
            continue;
        }

        for (auto [v, w] : adj[u]) {
            assert(w >= 0);  // 契约检查：Dijkstra 严禁负权边
            if (dist[u] + w < dist[v]) {
                dist[v] = dist[u] + w;
                pq.push({dist[v], v});
            }
        }
    }
    return {dist, skipped_stale};
}

// 模块 B：Kruskal 最小生成树（返回 MST 总权重；若图不连通返回 -1）
long long kruskal_mst(int n, std::vector<std::array<int, 3>> edges) {
    if (n <= 1) return 0;  // 边界防线：0 或 1 个顶点需要 0 条边，总权为 0
    std::sort(edges.begin(), edges.end());  // 按第一元素 weight 升序排序

    std::vector<int> parent(n);
    std::iota(parent.begin(), parent.end(), 0);
    auto find = [&](auto&& self, int x) -> int {
        return parent[x] == x ? x : (parent[x] = self(self, parent[x]));
    };

    long long total_w = 0;
    int picked = 0;
    for (auto [w, u, v] : edges) {
        int ru = find(find, u), rv = find(find, v);
        if (ru != rv) {
            parent[ru] = rv;
            total_w += w;
            if (++picked == n - 1) return total_w;  // 凑够 n-1 条树边立即收工
        }
    }
    return -1;
}

int main() {
    // 复现 2.3 节四节点图：0->1(4), 0->2(1), 2->1(2), 2->3(5), 1->3(1)
    std::vector<std::vector<std::pair<int, int>>> adj(4);
    adj[0] = {{1, 4}, {2, 1}};
    adj[2] = {{1, 2}, {3, 5}};
    adj[1] = {{3, 1}};

    auto [dist, stale_cnt] = dijkstra(4, adj, 0);
    std::cout << "[Dijkstra] dist from 0: ";
    for (long long d : dist) std::cout << d << ' ';
    std::cout << "| skipped_stale_entries=" << stale_cnt << "\n";

    // 测试 Kruskal MST
    long long mst_w = kruskal_mst(4, {{1, 0, 1}, {4, 0, 2}, {2, 1, 2}, {3, 1, 3}, {5, 2, 3}});
    long long single_node_mst = kruskal_mst(1, {});
    std::cout << "[Kruskal] 4-node MST weight=" << mst_w
              << " | 1-node MST weight=" << single_node_mst << "\n";
    return 0;
}
```

#### 3. 编译并运行实验 2

1. **这一步干什么**：编译并运行 Dijkstra 与 Kruskal 实验程序。
2. **执行命令**：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_dijkstra_kruskal.cpp -o exp2_dijkstra_kruskal && ./exp2_dijkstra_kruskal
```

3. **参数与符号逐个解释**：
   - `-std=c++20 -O2 -Wall -Wextra`：开启 C++20、二级优化及编译期诊断警告。
   - `-o exp2_dijkstra_kruskal`：指定输出可执行文件名。
4. **预期输出与关键字段解读**：

```text
[Dijkstra] dist from 0: 0 3 1 4 | skipped_stale_entries=2
[Kruskal] 4-node MST weight=6 | 1-node MST weight=0
```

- **输出怎么看**：
  - `dist from 0: 0 3 1 4`：到节点 `1` 的最短路是 `0 -> 2 -> 1`（代价 `1 + 2 = 3`），到节点 `3` 的最短路是 `0 -> 2 -> 1 -> 3`（代价 `3 + 1 = 4`）。
  - `skipped_stale_entries=2`：与第 2.3 节推演表完全吻合！堆中旧的 `(4, 1)` 和 `(6, 3)` 两条过期记录在弹出时被 `if (d > dist[u]) continue;` 精准拦截。
  - `4-node MST weight=6`：Kruskal 依次挑中了权值为 `1`、`2`、`3` 的三条边（跳过了会成环的边 `(0, 2)=4`），总权重为 `6`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：普通 BFS 在“出队时”才标记 `visited = true`，导致同一节点被重复入队成千上万次

```diff
  while (!q.empty()) {
      int u = q.front();
      q.pop();
-     visited[u] = true;          // ❌ 致命错误！出队才标记，同一层多个邻居早就把 v 重复塞进队列几十次了！
      for (int v : adj[u]) {
-         if (!visited[v]) q.push(v);
+         if (!visited[v]) {
+             visited[v] = true;  // ✅ 正确写法：入队瞬间立刻盖章占位！保证每个节点严格只入队 1 次
+             q.push(v);
+         }
      }
  }
```

- **原因说明**：在网格图或稠密图中，假设第 $k$ 层有 100 个节点都连着第 $k+1$ 层的节点 `v`；如果在出队时才标记 `visited`，那么在第 $k$ 层扫描期间 `visited[v]` 一直是 `false`，`v` 会被重复推入队列 100 次，层数一深直接发生指数级队列爆炸（MLE TLE）。

### 4.2 踩坑 2：Dijkstra 用 `INT_MAX` 初始化 `dist` 数组，加法松弛时有符号整数溢出变负数

```diff
- // ❌ 错误写法：对于尚不可达的节点 dist[u] == INT_MAX，计算 dist[u] + w 会瞬间溢出成极大负数！
- std::vector<int> dist(n, INT_MAX);
- if (dist[u] + w < dist[v]) { ... }
+ // ✅ 正确写法：一律用 long long 防累加超限，并将 INF 设为 LLONG_MAX / 4 留出充足加法安全垫
+ constexpr long long INF = LLONG_MAX / 4;
+ std::vector<long long> dist(n, INF);
+ if (dist[u] + w < dist[v]) { ... }
```

- **原因说明**：C++ 有符号整数溢出不仅属于未定义行为（UB），而且 `INT_MAX + 正数` 会回绕为接近 $-2 \times 10^9$ 的负数，导致 `dist[u] + w < dist[v]` 恒成立，彻底污染整个最短路数组。

### 4.3 踩坑 3：Kruskal 最小生成树漏掉 `n == 1` 的单顶点图边界，误返回 `-1`（不连通）

```diff
  long long kruskal_mst(int n, std::vector<std::array<int, 3>> edges) {
+     if (n <= 1) return 0;  // ✅ 必须前置特判：1 个顶点本来就连通，需要 0 条边！
      std::sort(edges.begin(), edges.end());
      ...
      for (auto [w, u, v] : edges) {
          if (unite(u, v) && ++picked == n - 1) return total_w;
      }
-     return -1; // ❌ 若无开头特判，当 n == 1 且 edges 为空时，不进循环直接走到这里返回 -1！
+     return -1;
  }
```

- **原因说明**：1 个顶点的图需要 $1 - 1 = 0$ 条边就已经是一棵合法的生成树；如果把 `++picked == n - 1` 只放在遍历边的 `for` 循环内部，当 `n = 1` 且 `edges` 为空时根本不会进循环，直接掉到底部误判为图不连通 `-1`。

---

## 五、自测与面试追问

1. **自测 1**：为什么堆优化 Dijkstra 如果漏写了 `if (d > dist[u]) continue;` 这行懒删除代码，最终算出来的 `dist` 结果依然是对的，但在某些图上会直接超时（TLE）？
2. **自测 2**：无向图判环和有向图判环分别用什么算法最简单？为什么 Kahn 拓扑排序不能直接照搬去判无向图的环？
3. **面试追问**：最小生成树（MST）和最短路径树（SPT，即 Dijkstra 生成的路径树）是同一棵树吗？请举出一个 3 个节点的具体反例。

> [!tip]- 💡 点击查看解析
> 1. **漏写懒删除为什么会退化超时**：
>    - 因为 `dist[v]` 只记录最小值，过期的大距离 `d` 就算重新扫一遍邻居，算出来的 `d + w` 也一定比之前用更小 `dist[u]` 算出来的值大，不会破坏 `dist` 正确性。
>    - 但如果图中有节点被松弛了 $O(V)$ 次，堆里就会堆积 $O(V)$ 个同一个点的旧记录；如果不拦截，每次弹出都要把它的所有出边白白重扫一遍，最坏情况下会把 Dijkstra 退化到接近 $O(V \cdot E)$ 甚至更慢！
> 2. **无向图判环 vs 有向图判环**：
>    - **无向图判环**：最简单最快的是**并查集（DSU）**——遍历每条无向边 `(u, v)`，若 `unite(u, v)` 返回 `false` 即有环（或者用 DFS 记录父节点 `parent`，遇到已访问且 `v != parent` 即有环）。
>    - **有向图判环**：并查集不能直接判有向环（例如菱形 DAG `0->1, 0->2, 1->3, 2->3` 在无向视角下是个圈，并查集会误报有环，但在有向视角下完全无环！），因此有向图必须用 **Kahn 拓扑排序**或 **DFS 三色标记法**。
> 3. **MST 与 SPT 绝不是同一棵树（3 节点反例）**：
>    - 构造三角形无向图，三个顶点 `A, B, C`，边权分别为：`A-B = 5`，`A-C = 5`，`B-C = 2`。
>    - **以 `A` 为起点的最短路径树（SPT）**：为了保证 `A` 到 `B` 和 `A` 到 `C` 都最近（距离都是 `5`），Dijkstra 会选边 `(A, B)=5` 和 `(A, C)=5`，树的总权重为 $5 + 5 = 10$。
>    - **全图最小生成树（MST）**：Kruskal 会优先挑最便宜的 `(B, C)=2` 和 `(A, B)=5`，总权重仅 $2 + 5 = 7$（虽然此时从 `A` 到 `C` 沿着树走变成了 $5 + 2 = 7 > 5$）。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 图的两种存储方式“邻接矩阵”和“邻接表”各有什么优缺点？怎么选？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**邻接矩阵**空间 $O(V^2)$、判边 $O(1)$，适合点数少且稠密的图；**邻接表**空间 $O(V + E)$、遍历邻居高效，适合大多数**稀疏图**。
> - **原理解释**：当顶点数 $V = 10^5$、边数 $E = 2 \times 10^5$ 时，邻接矩阵需要 $10^{10}$ 个格子直接爆内存；而用 `std::vector<std::vector<int>>` 表示邻接表只需存储实际存在的边，空间和全图遍历时间都是 $O(V + E)$。
> - **常见误区**：没估算 $V^2$ 内存大小就盲目开二维数组 `g[V][V]`，导致直接内存超限或栈溢出。

### 2. [易混辨析] BFS 和 DFS 在求最短路径上有什么本质区别？BFS 为什么必须配合 `visited` 数组？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：在**无权图（每条边代价相同）**中，BFS 按层向外扩展，**第一次到达目标时一定是边数最短路径**；DFS 一条路走到黑，首次到达不一定最短；`visited` 用来防止重复入队和在环里死循环。
> - **原理解释**：BFS 借助队列维持“先入先出”，队列里的节点距离起点的步数天然非递减。一旦在**入队时刻**就标记 `visited[next] = true`，每个节点最多进队一次，复杂度保持 $O(V + E)$。
> - **常见误区**：把标记 `visited` 写在了**出队时刻**而不是**入队时刻**，会导致同一个节点在出队前被多个邻居重复塞进队列，在稠密网格中引发内存和时间爆炸。

### 3. [机制追问] 为什么 Dijkstra 算法不能处理带有**负权边**的图？如果存在负权边该换什么算法？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：Dijkstra 的贪心前提是“**已弹出最小距离的点，其最短路已彻底敲定**”；负权边会让后续绕远路再走一条负边得到更短距离，打破该前提。
> - **原理解释**：当边权全为非负数时，任何未确定点再去松弛已确定点都不可能变得更小。若允许负权边，则已敲定的点之后仍可能被更小的路径改写，但 Dijkstra 已不再扩展它。含负权边（且需检测负权环）时应改用 **Bellman-Ford** 或队列优化版 **SPFA**，时间复杂度最坏 $O(VE)$。
> - **常见误区**：以为只要“没有负权环，只有单条负权边”就能放心用 Dijkstra——哪怕只有一个负权边，无负权环也可能让 Dijkstra 得出错误答案。

### 4. [基础必答] 拓扑排序的前提是什么？如何判断一个有向图是否存在环？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：只有**有向无环图（DAG）**才存在拓扑排序；用 Kahn 算法（统计入度、把入度为 0 的点不断入队削减邻接点入度），如果最终**输出节点数少于总节点数 $V$**，就说明图里有环。
> - **原理解释**：环上的每个节点至少有一个前驱同样在环上，它们的入度永远降不到 0，因此永远不会进入队列。除了 Kahn 算法（BFS 思路），也可以用 DFS 的“三色标记法（未访问 访问中 已完成）”检测是否遇到“访问中”的祖先节点（即回边）来判环。
> - **常见误区**：以为拓扑排序的结果是唯一的。只要同一时刻队列里有两个及以上入度为 0 的节点，它们的相对先后顺序就是自由的（如工程里常用字典序最小优先队列固定输出）。

### 5. [易混辨析] 最小生成树（MST）的 Kruskal 和 Prim 两种算法分别适合什么图？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**Kruskal** 按边权排序 + 并查集加边，复杂度 $O(E \log E)$，适合**稀疏图**；**Prim** 从一点出发逐点扩展割边，堆优化复杂度 $O(E \log V)$（邻接矩阵版 $O(V^2)$），适合**稠密图**。
> - **原理解释**：两者都依赖“安全边 割性质”贪心选最小权重边。Kruskal 代码短、只需存边列表，在大多数工程和算法题的稀疏图里最顺手；Prim 结构与 Dijkstra 几乎一模一样，在边数接近 $V^2$ 时避免了对大量边全局排序。
> - **常见误区**：写 Kruskal 时忘记判连通（没用并查集检查是否成环），或者图本身不连通却忘记校验最终选中的边数是否等于 `V - 1`。

## 六、本课通关打卡

- [ ] 我能徒手写出 Kahn 拓扑排序（含 `order.size() == n` 判环）与有向图 DFS 三色标记判环，并能画出菱形 DAG 解释为什么单个 `bool visited` 会误判。
- [ ] 我已独立编译运行 `exp1_topo_cycle.cpp` 与 `exp2_dijkstra_kruskal.cpp`，理解 Dijkstra 懒删除 `if (d > dist[u]) continue;` 的必要性。
- [ ] 我能画出 3 节点负权边反例说明 Dijkstra 为何失效，并掌握 Kruskal 最小生成树（边排序 + 并查集 + `n <= 1` 边界特判）。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ALGO-08_并查集Trie字典树与KMP字符串哈希]]
- **下一课**：[[ALGO-10_回溯剪枝与动态规划DP五步法]]
- **进度打勾**：[[00_学习总控台(MOC)#08. 数据结构与算法（10 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

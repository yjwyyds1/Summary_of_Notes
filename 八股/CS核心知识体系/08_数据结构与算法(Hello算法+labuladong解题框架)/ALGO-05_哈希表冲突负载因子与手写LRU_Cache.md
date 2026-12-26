---
id: ALGO-05
title: 哈希表冲突负载因子与手写LRU_Cache
aliases:
  - ALGO-05
  - 哈希表冲突解决
  - 负载因子与Rehash
  - 手写LRU_Cache
module: 08_数据结构与算法(Hello算法+labuladong解题框架)
source_books:
  - "《Hello 算法》第 6 章"
  - "《labuladong 的算法笔记》数据结构设计篇"
  - "《算法导论（CLRS）》第 11 章"
prerequisites:
  - "[[ALGO-03_链表虚拟头节点与快慢指针环检测]]"
  - "[[CPP-04_运算符优先级陷阱短路与求值顺序]]"
status: todo
estimated_minutes: 45
tags:
  - 哈希表
  - 开放寻址
  - LRU缓存
  - 双向链表
---

# ALGO-05：哈希表冲突负载因子与手写LRU_Cache

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底搞懂哈希表两大冲突解决流派（链地址法 vs 开放寻址墓碑机制）的性能差异，并能按模块在 10 分钟内手写出零内存泄漏、抗哈希碰撞攻击的工业级 $O(1)$ LRU Cache。
> - **上一课**：[[ALGO-04_栈队列单调栈与单调队列模板]] ｜ **下一课**：[[ALGO-06_半开区间二分上下界零Bug模板]]
> - **跨学科联动**：[[DB-04_LSM-Tree_MemTable_SSTable与布隆过滤器]] · [[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]] · [[ALGO-03_链表虚拟头节点与快慢指针环检测]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 不用它会遇到什么具体问题？

在内存缓存系统（如 Redis、MySQL Buffer Pool、浏览器页面缓存）中，内存容量是有限的。
我们需要一个同时满足以下 3 个严苛指标的容器：
1. **按 `key` 查询必须 $O(1)$**：如果用数组或链表，每次查一个键都要 $O(N)$ 遍历；如果用红黑树（`std::map`），每次查询要 $O(\log N)$ 且伴随多次指针跳转 Cache Miss。
2. **记录访问先后顺序并把刚访问的项移到“最新端”必须 $O(1)$**：纯哈希表内部是无序的，根本不知道谁是“最近刚用过（MRU）”、谁是“最久没用过（LRU）”；如果用 `std::vector` 维护顺序，把中间某个被访问的元素挪到队头需要搬移大量元素，耗时 $O(N)$。
3. **满容淘汰最旧项必须 $O(1)$**：当缓存塞满时，需要一刀切掉“最久无人问津”的那一项。

### 1.2 它的核心破局思路是什么？

既然没有任何单一数据结构能同时做到“$O(1)$ 按键随机定位”和“$O(1)$ 顺序挪位”，那就把**哈希表**与**双向链表**强强联合，组合成 **HashLinkedList（哈希双向链表）**：
- **哈希表（`unordered_map<Key, Node*>`）负责 $O(1)$ 定位**：给你一个 `key`，直接算出桶号，一步拿到双向链表里对应节点 `Node*` 的内存地址。
- **双向链表（Doubly Linked List）负责 $O(1)$ 维护时间顺序**：约定靠近 `head_` 哨兵的是最新访问（MRU），靠近 `tail_` 哨兵的是最久未访问（LRU）。拿到 `Node*` 后，直接改前后 4 根指针就能原地摘除并插到 `head_` 后面，满容时直接摘掉 `tail_.prev`。

> [!summary] ⚡ 核心结论
> 1. **为什么必须用双向链表，单链表不行吗？**：拿到节点指针 `node` 要将它从链表中间摘除时，必须修改它前驱节点的 `next`（`node->prev->next = node->next`）。单链表没有 `prev` 指针，找前驱只能从头扫 $O(N)$！
> 2. **为什么链表 `Node` 里除了存 `val`，还必须冗余存一份 `key`？**：当缓存满容需要淘汰队尾节点 `old = tail_.prev` 时，必须同步删掉哈希表里的索引 `map_.erase(old->key)`。如果 `Node` 里没存 `key`，你拿着 `old` 指针根本不知道该去哈希表里删哪个键！
> 3. **开放寻址删除为什么必须留“墓碑（Tombstone）”？**：开放寻址发生冲突时会顺延探测下一个槽位；若删除元素直接标为 `EMPTY`，会截断后续冲突元素的探测链，导致明明存在的键查不到。
> 4. **适用边界**：哈希表不支持**范围查询**（如查找 `100 <= key <= 200`，必须用红黑树或 B+ 树）；纯 LRU 面对突发**全表扫描冷数据**会被瞬间污染洗劫，工业数据库（如 InnoDB）会改用 Young/Old 冷热双区 LRU 或 LRU-K。

---

## 二、核心原理分步讲透

### 2.1 LRU Cache 复合数据结构全景图

```mermaid
flowchart TD
    subgraph HT["哈希索引层 (unordered_map: Key -> Node*)"]
        K1["key = 1"]
        K2["key = 2"]
        K3["key = 3"]
    end

    subgraph DLL["双向链表顺序层 (头哨兵 MRU <--> 尾哨兵 LRU)"]
        H["head_ 哨兵"] <--> N2["Node(k=2, v=20) [最新 MRU]"]
        N2 <--> N1["Node(k=1, v=10)"]
        N1 <--> N3["Node(k=3, v=30) [最旧 LRU]"]
        N3 <--> T["tail_ 哨兵"]
    end

    K1 -. "O(1) 指针直达" .-> N1
    K2 -. "O(1) 指针直达" .-> N2
    K3 -. "O(1) 指针直达" .-> N3
```

### 2.2 分步机理一：哈希表两大冲突解决流派与负载因子 $\alpha$

哈希函数把庞大的键空间映射到有限的 $M$ 个槽位（`idx = hash(key) % M`），必然发生**哈希冲突（Collision）**。
衡量拥挤程度的核心指标是**负载因子（Load Factor）** $\alpha = \frac{N\text{（已存元素数）}}{M\text{（桶总数）}}$：

1. **链地址法（Separate Chaining，如 `std::unordered_map`）**：
   - **怎么工作**：每个桶是一个链表头指针，冲突的元素直接挂在同一个桶的链表上（Java `HashMap` 在链表长度 $\ge 8$ 且桶数 $\ge 64$ 时会转为红黑树）。
   - **优缺点**：对高负载因子极度宽容（$\alpha$ 默认阈值 `1.0`，甚至 $\alpha > 1$ 也能工作）；但每次插入都要在堆上单独 `new` 节点，节点散落在内存各处，顺着链表查找极易触发 **CPU Cache Miss**。
2. **开放寻址法（Open Addressing，如 Python `dict`、Google `absl::flat_hash_map`）**：
   - **怎么工作**：所有键值对直接存放在一块**物理连续的大数组**里！如果槽位 `idx` 被占了，就按固定步长往后探（线性探测 `idx + 1, idx + 2...` 或二次探测），直到找到空槽。
   - **墓碑机制（Tombstone）**：每个槽位有 3 种状态：`EMPTY`（从未用过）、`OCCUPIED`（占用中）、`DELETED`（墓碑）。**查找时**遇到 `DELETED` 不能停，必须继续往后探，直到遇到真正的 `EMPTY` 才能断定不存在；**插入时**遇到第一个 `DELETED` 可以直接复用该槽位。
   - **负载因子红线**：当 $\alpha > 0.7$ 时，连续占用的槽位会连成一片（一次聚集 Primary Clustering），探测步数呈指数级恶化，因此开放寻址通常在 $\alpha \ge 0.5 \sim 0.75$ 时立刻触发 **2 倍扩容 Rehash**。

### 2.3 分步机理二：四大机制横向对比表

| 机制 策略 | 底层物理布局 | 查找 更新耗时 | 内存与缓存表现 | 致命弱点与工程对策 |
| :--- | :--- | :--- | :--- | :--- |
| **链地址法 (`std::unordered_map`)** | 桶数组 + 堆上离散链表节点 | 均摊 $O(1)$，恶化 $O(N)$ | 节点含指针开销大，Cache Miss 高 | GCC `std::hash<int>` 是恒等映射，易遭同余碰撞攻击，需配 **SplitMix64** |
| **开放寻址 (`absl::flat_hash_map`)** | 单块连续键值对数组 + 状态字节 | 均摊 $O(1)$（常数极小） | 无链表指针，完美契合 L1/L2 Cache | Rehash 后原有元素地址全部失效；删除需维护 Tombstone 墓碑 |
| **标准 LRU (`Hash + DoublyList`)** | 哈希表定位 + 双哨兵双向链表 | `get / put` 严格 $O(1)$ | 满容后可直接复用旧节点零分配 | 突发全表扫描会冲刷掉真正的热点数据 |
| **InnoDB 冷热双区 LRU** | 5/8 Young 热区 + 3/8 Old 冷区 | `get / put` 严格 $O(1)$ | 隔离批处理扫描对热数据的污染 | 新读入页先插 Old 区头部，停留超 `1000ms` 再次被访问才晋升 Young 区 |

> [!note]- 🔎 进阶拓展：为什么 C++ `std::unordered_map` 被吐槽慢？Google SwissTable 是怎么用 SIMD 提速 4 倍的？
> - **引用稳定性**：`std::unordered_map` 重新分桶会使迭代器失效，但指向已有元素的指针和引用仍有效。移除元素时，指向该元素的引用和指针失效。标准规定这些可观察行为，具体存储结构由实现决定。
> - **开放寻址的实现选择**：一些哈希表把元素放入槽位并批量检查槽位状态，以改善查找局部性。不同实现的接口、指针稳定性和性能各有区别，实际速度需要结合数据、平台和编译设置测量。

---

## 本章用到的头文件、库接口与命令参数速查

本课使用的 `vector`、`assert`、`std::cout` 和编译命令可回看 [[ALGO-01_复杂度均摊分析与循环不变量]]。`unordered_map` 的 `reserve`、`find` 和 `operator[]` 见 [[ALGO-02_数组前缀和差分与双指针滑动窗口]]。本课进一步用映射保存节点地址。

### `unordered_map::erase` 删除指定键

`<unordered_map>` 从 C++11 提供无序映射。下面片段可放在 `main` 内，头文件放在文件开头。

```cpp
#include <unordered_map>
std::unordered_map<int, int> positions{{1, 10}, {2, 20}};
auto removed = positions.erase(1);  // removed 为 1
// positions.size() 是 1
```

按键删除时，`erase` 返回删除元素的数量。键不存在时返回零。LRU 淘汰节点时，要同步从映射中移除它的键。

### `unordered_map::try_emplace` 只在键不存在时插入

下面继续使用 `positions`，需要 C++17。

```cpp
auto result = positions.try_emplace(2, 99);
// result.second 为 false，已有的值仍是 20
```

返回值的 `first` 是指向对应元素的迭代器，`second` 表示是否插入。C++20 还可以用 `positions.contains(2)` 判断键是否存在。

### `std::unique_ptr` 保存独占所有权

`<memory>` 中的 `unique_ptr` 拥有一个对象。`make_unique` 从 C++14 起可用。

```cpp
#include <memory>
struct Node { int value; };
auto owner = std::make_unique<Node>(Node{42});
Node* borrowed = owner.get();  // borrowed->value 为 42
```

`get()` 返回观察用的裸指针，所有权仍由 `owner` 保持。`owner` 销毁或重置后，借用指针不能继续访问对象，也不能由借用者 `delete`。本课将 `unique_ptr<Node>` 放入 `vector`，即使 `vector` 重新分配，单独创建的节点地址也不因智能指针移动而改变。

### `std::list::splice` 移动已有节点

`<list>` 的 `splice` 能在相同链表中移动节点。

```cpp
#include <list>
std::list<int> order{1, 2, 3};
auto item = order.begin();
++item;                               // 指向 2
order.splice(order.begin(), order, item);  // order 变为 [2, 1, 3]
```

三个参数分别是目标位置、来源链表、要移动的节点。该操作将节点移到目标位置之前，移动后的 `item` 仍指向同一节点。LRU 可用它把刚访问的节点移到最近使用的一端。

### `std::chrono::steady_clock` 测量时间间隔

`<chrono>` 从 C++11 提供稳态时钟。

```cpp
#include <chrono>
auto start = std::chrono::steady_clock::now();
// 在这里执行需要测量的工作
auto elapsed = std::chrono::steady_clock::now() - start;
```

`now()` 返回时间点，两个时间点相减得到时间间隔。稳态时钟适合测量经过时间。若用 `time_since_epoch().count()` 获得计数，其起点与单位由时钟实现决定。

### `std::uint64_t` 表示 64 位无符号值

```cpp
#include <cstdint>
std::uint64_t value = 1;
value += 2;  // 3
```

`<cstdint>` 在实现提供精确 64 位无符号整数时定义该类型。其加减乘法按模 2 的 64 次方回绕。本课哈希函数利用这一无符号运算性质。

### `std::mutex` 保护共享修改

`<mutex>` 中的互斥量从 C++11 起可用。

```cpp
#include <mutex>
std::mutex mutex;
int counter = 0;
{
    std::lock_guard<std::mutex> lock(mutex);
    ++counter;
}  // 离开作用域时自动解锁
```

构造 `lock_guard` 时加锁，作用域结束时解锁。LRU 读取命中后会改变访问顺序，多个线程共享实例时这一步也要纳入同步范围。`std::shared_mutex` 位于 `<shared_mutex>`，从 C++17 起支持共享锁与独占锁。

本节参考 [list::splice](https://en.cppreference.com/w/cpp/container/list/splice)、[unique_ptr](https://en.cppreference.com/w/cpp/memory/unique_ptr) 和 [unordered_map::try_emplace](https://en.cppreference.com/w/cpp/container/unordered_map/try_emplace)，2026-12-24 核验。

---
## 三、动手实践：分步拆解与可运行实验

手写工业级 LRU Cache 是一道约 80 行的完整数据结构大题。我们**先按 3 个核心功能模块拆开逐段讲透每一行指针操作的生死顺序**，最后再拼装成完整可一键编译运行的程序！

### 步骤 1：创建本地实验工作目录

#### ① 这一步干什么
创建独立的 `algo05-lru-cache` 实验目录并切换进去。

#### ② 执行命令
```bash
mkdir -p ~/cs-lab/algo05-lru-cache && cd ~/cs-lab/algo05-lru-cache
```

#### ③ 参数与符号逐个解释
- `mkdir -p`：递归创建目录路径，已存在时不报错。
- `&& cd ...`：创建成功后立即进入该工作目录。

---

### 模块拆解 1：抗碰撞 Hasher 与双哨兵节点定义

#### ① 为什么要这么写？
- **防 Hash Flooding 攻击**：GCC 中 `std::hash<int>{}(x)` 直接返回 `x`。如果黑客精心构造一批对桶大小同余的整数键，所有键会全部撞进同一个桶，把 $O(1)$ 哈希表打退化成 $O(N)$ 单链表！因此我们引入带运行期随机时间戳盐值的 `SplitMix64` 混洗器。
- **双哨兵 `head_` 与 `tail_`**：直接在类内嵌两个固定栈上哨兵对象，初始化时让 `head_.next = &tail_; tail_.prev = &head_;`。从此链表里**任何真实节点都必然既有前驱又有后继**，彻底消灭 `if (head == nullptr)` 分支！

```cpp
// 模块 1A：SplitMix64 抗碰撞整数哈希函数
struct SafeIntHash {
    static uint64_t splitmix64(uint64_t x) {
        x += 0x9e3779b97f4a7c15ULL;
        x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
        x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
        return x ^ (x >> 31);
    }
    size_t operator()(int x) const noexcept {
        static const uint64_t FIXED_RANDOM =
            static_cast<uint64_t>(std::chrono::steady_clock::now().time_since_epoch().count());
        return static_cast<size_t>(splitmix64(static_cast<uint64_t>(x) + FIXED_RANDOM));
    }
};

// 模块 1B：双向链表节点（必须同时存 key 和 val！）
struct Node {
    int key = 0; // 淘汰 tail_.prev 时必须靠它执行 map_.erase(node->key)
    int val = 0;
    Node* prev = nullptr;
    Node* next = nullptr;
};
```

---

### 模块拆解 2：双向链表 $O(1)$ 摘除与头插的指针顺序铁律

#### ① 为什么要这么写？（不按这个顺序会怎样？）
在 `push_front(Node* x)` 把节点 `x` 插到 `head_` 与原首节点 `head_.next` 之间时：
- **铁律口诀：“先连新人的左右手，再改老人的旧连接”**。
- 如果你一上来先写了 `head_.next = x;`，那么原来挂在 `head_` 后面的第一个真实节点的地址瞬间丢失，整条链表当场断裂且内存泄漏！

```cpp
// 从双向链表中原地摘除节点 x（由于有 head_ 和 tail_ 哨兵护航，x->prev 和 x->next 永远非空！）
void remove_node(Node* x) {
    x->prev->next = x->next; // 让 x 的前驱直接跳过 x，指向 x 的后继
    x->next->prev = x->prev; // 让 x 的后继直接跳过 x，指向 x 的前驱
}

// 将节点 x 插入到 head_ 哨兵正后方（标记为最新访问 MRU）
void push_front(Node* x) {
    x->next = head_.next;    // 第 1 步：x 的右手拉住原来的第一个节点
    x->prev = &head_;        // 第 2 步：x 的左手拉住头哨兵 head_
    head_.next->prev = x;    // 第 3 步：原第一个节点的左手改拉 x（此时 head_.next 还没变！）
    head_.next = x;          // 第 4 步：最后才把 head_ 的右手改拉 x
}

// 刷新节点 x 为最近使用：先原地摘下，再插到头部
void move_to_front(Node* x) {
    remove_node(x);
    push_front(x);
}
```

---

### 模块拆解 3：`put(key, val)` 的“先查后淘”与“满容零分配节点复用”

#### ① 为什么要这么写？
1. **必须先判断 `key` 是否已存在**：如果缓存容量为 2，里面已经有 `{1, 2}`，此时调用 `put(1, 100)` 更新键 `1`。如果你先判断 `map_.size() == cap_` 去淘汰队尾，就会把无辜的键 `2` 误杀！
2. **满容时的零堆分配神技**：当 `map_.size() == cap_` 需要淘汰最旧节点 `tail_.prev` 时，**千万不要 `delete` 它再 `new` 一个新节点**！直接把 `tail_.prev` 摘下来，从哈希表抹掉它的旧 `key`，然后直接在它身上覆写新 `key` 和新 `val` 插回队头——整个稳态运行期 **0 次堆内存分配**！

```cpp
void put(int key, int val) {
    if (cap_ == 0) return;

    // 1. 铁律：先查 key 是否已存在！存在则原地改值并提至 MRU 队头，绝不触发淘汰
    if (auto it = map_.find(key); it != map_.end()) {
        Node* node = it->second;
        node->val = val;
        move_to_front(node);
        return;
    }

    // 2. 确认是全新 key：判断满容复用旧节点，还是未满分配新节点
    Node* node = nullptr;
    if (map_.size() == cap_) {
        node = tail_.prev;       // 锁定最久未使用的尾节点 (LRU)
        remove_node(node);       // 从链表摘除
        map_.erase(node->key);   // 靠节点保存的旧 key 反删哈希表记录
        node->key = key;         // 原地覆写新 key/val，零 new/delete 开销！
        node->val = val;
    } else {
        nodes_.push_back(std::make_unique<Node>(Node{key, val, nullptr, nullptr}));
        node = nodes_.back().get();
    }
    push_front(node);            // 挂入 MRU 队头
    map_[key] = node;            // 写入哈希索引
}
```

---

### 步骤 2：拼装完整源码 `algo05_lru_cache.cpp` 并编译验证

#### ① 写入完整可运行源码
将上述 3 个模块拼装为 `algo05_lru_cache.cpp`（含状态打印辅助函数 `debug_print`，让你亲眼看到每次操作后双向链表的实时顺序）：

```cpp
#include <cassert>
#include <chrono>
#include <cstdint>
#include <iostream>
#include <memory>
#include <unordered_map>
#include <vector>

struct SafeIntHash {
    static uint64_t splitmix64(uint64_t x) {
        x += 0x9e3779b97f4a7c15ULL;
        x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
        x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
        return x ^ (x >> 31);
    }
    size_t operator()(int x) const noexcept {
        static const uint64_t FIXED_RANDOM =
            static_cast<uint64_t>(std::chrono::steady_clock::now().time_since_epoch().count());
        return static_cast<size_t>(splitmix64(static_cast<uint64_t>(x) + FIXED_RANDOM));
    }
};

class LRUCache {
public:
    explicit LRUCache(size_t capacity) : cap_(capacity) {
        head_.next = &tail_;
        tail_.prev = &head_;
        map_.reserve(capacity * 2 + 1); // 预留 2 倍桶，保证负载因子 <= 0.5 不触发运行期 Rehash
        nodes_.reserve(capacity);
    }

    LRUCache(const LRUCache&) = delete;
    LRUCache& operator=(const LRUCache&) = delete;

    int get(int key) {
        auto it = map_.find(key);
        if (it == map_.end()) return -1;
        Node* node = it->second;
        move_to_front(node);
        return node->val;
    }

    void put(int key, int val) {
        if (cap_ == 0) return;
        if (auto it = map_.find(key); it != map_.end()) {
            Node* node = it->second;
            node->val = val;
            move_to_front(node);
            return;
        }

        Node* node = nullptr;
        if (map_.size() == cap_) {
            node = tail_.prev;
            remove_node(node);
            map_.erase(node->key);
            node->key = key;
            node->val = val;
        } else {
            nodes_.push_back(std::make_unique<Node>(Node{key, val, nullptr, nullptr}));
            node = nodes_.back().get();
        }
        push_front(node);
        map_[key] = node;
    }

    // 打印从最新 (MRU) 到最旧 (LRU) 的双向链表快照
    void dump_order(const char* tag) const {
        std::cout << tag << " | MRU -> ";
        for (Node* cur = head_.next; cur != &tail_; cur = cur->next) {
            std::cout << "[" << cur->key << ":" << cur->val << "] ";
        }
        std::cout << "-> LRU\n";
    }

private:
    struct Node {
        int key = 0;
        int val = 0;
        Node* prev = nullptr;
        Node* next = nullptr;
    };

    void remove_node(Node* x) {
        x->prev->next = x->next;
        x->next->prev = x->prev;
    }

    void push_front(Node* x) {
        x->next = head_.next;
        x->prev = &head_;
        head_.next->prev = x;
        head_.next = x;
    }

    void move_to_front(Node* x) {
        remove_node(x);
        push_front(x);
    }

    size_t cap_;
    Node head_{};
    Node tail_{};
    std::vector<std::unique_ptr<Node>> nodes_;
    std::unordered_map<int, Node*, SafeIntHash> map_;
};

int main() {
    LRUCache cache(2);
    cache.put(1, 10);
    cache.put(2, 20);
    cache.dump_order("After put(1,10), put(2,20)");

    assert(cache.get(1) == 10);
    cache.dump_order("After get(1)              ");

    cache.put(3, 30); // 满容淘汰最旧的 key=2
    cache.dump_order("After put(3,30) [evict 2] ");
    assert(cache.get(2) == -1);

    cache.put(3, 300); // 满容但更新已有 key=3，不应淘汰 key=1
    cache.dump_order("After put(3,300) [update] ");
    assert(cache.get(1) == 10 && cache.get(3) == 300);
    return 0;
}
```

#### ② 编译并运行程序
```bash
g++ -std=c++20 -O2 -Wall -Wextra algo05_lru_cache.cpp -o algo05 && ./algo05
```

#### ③ 参数与符号逐个解释
- `-std=c++20`：启用现代 C++20 标准。
- `-O2`：开启二级优化。
- `-Wall -Wextra`：开启严格编译告警，确保无未初始化成员或类型隐式截断。
- `-o algo05 && ./algo05`：生成可执行文件 `algo05` 并立即运行。

#### ④ 预期输出与每一行状态解读
```text
After put(1,10), put(2,20) | MRU -> [2:20] [1:10] -> LRU
After get(1)               | MRU -> [1:10] [2:20] -> LRU
After put(3,30) [evict 2]  | MRU -> [3:30] [1:10] -> LRU
After put(3,300) [update]  | MRU -> [3:300] [1:10] -> LRU
```
- **输出怎么看**：
  1. 第 1 行：后插入的 `[2:20]` 位于 MRU 队头，`[1:10]` 位于 LRU 队尾。
  2. 第 2 行：调用 `get(1)` 后，`[1:10]` 被立刻抽出来提拔到 MRU 队头，`[2:20]` 退居 LRU 队尾。
  3. 第 3 行：插入新键 `3` 时容量已满，直接摘掉队尾的 `[2:20]` 并原地改写成 `[3:30]` 放到队头。
  4. 第 4 行：满容状态下更新已存在的键 `3` 为 `300`，`[1:10]` 完好无损，没有发生误淘汰！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：`put` 先检查 `map_.size() == cap_` 淘汰，再去查 `key` 是否已存在

```diff
  void put(int key, int val) {
-     // ❌ 错误：如果 key 已经存在于缓存中，这里会先把另一个无辜的尾节点踢掉！
-     if (map_.size() == cap_) {
-         evict_tail();
-     }
      if (auto it = map_.find(key); it != map_.end()) {
          it->second->val = val;
          move_to_front(it->second);
          return;
      }
+     // ✅ 正确：只有确认是全新 key 且容量已满时，才执行淘汰
+     if (map_.size() == cap_) {
+         evict_tail();
+     }
      insert_new(key, val);
  }
```

- **原因分析**：更新一个已经存在的 `key` 并不会增加缓存中的元素总数（`size` 不变），因此必须在函数第一行优先拦截并原地更新。

### 4.2 踩坑 2：`push_front` 头插节点时先改了 `head_.next = x`，导致整条链表丢失

```diff
  void push_front(Node* x) {
-     // ❌ 错误：先把 head_.next 改成了 x，导致后面 x->next = head_.next 变成了自己指自己 (x->next = x) 死循环！
-     head_.next = x;
-     x->next = head_.next;
+     // ✅ 正确：先挂载新人 x 的 next 和 prev，再改原首节点 head_.next->prev，最后才改 head_.next
+     x->next = head_.next;
+     x->prev = &head_;
+     head_.next->prev = x;
+     head_.next = x;
  }
```

- **原因分析**：`head_.next` 是唯一记录原链表第一个节点的入口指针，在 `x->next` 和 `head_.next->prev` 交接完毕之前，绝不能覆盖 `head_.next`。

### 4.3 踩坑 3：开放寻址哈希表删除元素时直接置为 `EMPTY`，截断冲突探测链

```diff
- // ❌ 错误：直接清空槽位，导致当时因为冲突顺延存到 i+1 槽位的其他键在查找时提前遇到 EMPTY 而查不到！
- table[i].state = State::EMPTY;
+ // ✅ 正确：标记为墓碑 DELETED（查找遇到它继续往后探，插入遇到它可以复用）
+ table[i].state = State::DELETED;
```

- **原因分析**：开放寻址的冲突元素是共用同一条探测路径的，`EMPTY` 代表“后面绝对不可能有同哈希值的元素了”，所以删除只能放墓碑 `DELETED`，并在墓碑占比过高时通过 Rehash 彻底清理。

---

## 五、自测与面试追问

1. **如果不手写指针链表，如何用 C++ STL 的 `std::list` 在 15 行内写出严格 $O(1)$ 的 LRU Cache？**
2. **如何把我们刚写的单线程 `LRUCache` 改造成高并发线程安全版本？直接加一把全局 `std::shared_mutex`（读写锁）能提高并发读性能吗？**
3. **如果面试官追问“请把 LRU 改成 LFU（最不经常使用淘汰，LeetCode 460）”，数据结构该如何升级才能依然保持严格 $O(1)$？**

> [!tip]- 💡 点击查看解析
> 1. **`std::list::splice` 标准库写法**：
>    - 定义 `std::list<std::pair<int, int>> lst_;` 和 `std::unordered_map<int, decltype(lst_)::iterator> map_;`。
>    - 每次命中 `it` 时，调用 **`lst_.splice(lst_.begin(), lst_, it->second);`**。`splice` 只在底层把该链表节点的指针重新接驳到 `lst_.begin()`，**不拷贝数据、不重新分配内存、也不使哈希表里存的迭代器失效**，严格 $O(1)$。
> 2. **为什么读写锁对 LRU 无效 & 分片锁（Sharded LRU）架构**：
>    - **读写锁无效**：LRU 的 `get(key)` 虽然逻辑上是“读缓存”，但它**必须修改双向链表的指针顺序**（`move_to_front`）！这意味着每次 `get` 都是写操作，必须拿独占写锁，全局锁会让多核 CPU 退化成单线程排队。
>    - **工业界正解（LevelDB RocksDB ShardedLRUCache）**：将容量拆分为 $2^k$（如 16 或 64）个独立的子 `LRUCache` 分片，根据 `hash(key)` 的高 4 位路由到对应分片，每个分片各自持有一把 `std::mutex`，锁冲突直接降低 16~64 倍。
> 3. **LFU Cache 的双哈希表 + 频次桶双向链表设计**：
>    - 第一张哈希表 `key_to_node`：`key -> Node*`（存 `key, val, freq`）。
>    - 第二张哈希表 `freq_to_list`：`freq -> DoublyLinkedList`（把所有访问频次相同的节点挂在同一个双向链表桶里，桶内按最近访问顺序排列），同时维护一个标量 `min_freq`。
>    - 每次访问节点使其 `freq` 从 $f$ 升到 $f+1$ 时，从 `freq_to_list[f]` 摘下（若该桶变空且 $f == \text{min\_freq}$，则 `min_freq++`），头插到 `freq_to_list[f+1]`；满容淘汰时直接摘掉 `freq_to_list[min_freq]` 的尾节点，全程严格 $O(1)$！

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 为什么哈希冲突无法彻底避免？工程上最常见的两种冲突解决方式是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：根据**鸽巢原理（抽屉原理）**，可能的键空间远大于哈希表桶数组容量，所以冲突必然存在；主流解决方式是**拉链法（Chaining）**和**开放寻址法（Open Addressing）**。
> - **原理解释**：拉链法在每个桶里挂一条链表（节点过多时可升级为红黑树，避免恶意碰撞退化到 $O(N)$），删除简单、负载因子可大于 1。开放寻址法把所有元素直接存进连续数组，冲突时按线性探查或二次探查找下一个空槽，CPU 缓存局部性更好，但负载因子必须严格小于 1，且删除不能直接置空，需打“墓碑（DELETED）”标记以免截断探查链。
> - **常见误区**：误以为换一个“更好的哈希函数”就能让冲突率归零，或者在开放寻址法里直接把删除的槽位清空成 `EMPTY`。

### 2. [易混辨析] 负载因子（Load Factor）是什么？为什么过大时必须触发 Rehash（扩容重建）？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：负载因子 $\alpha = \text{元素总数} / \text{桶数量}$；它衡量哈希表的拥挤程度，过高会让平均链长或探查步数飙升，查找从 $O(1)$ 退化接近 $O(N)$。
> - **原理解释**：当 $\alpha$ 超过阈值（如 `std::unordered_map` 默认 `max_load_factor()` 为 `1.0`）时，容器会申请更大的新桶数组（通常约 2 倍或质数），并对旧表里的每个键重新按新桶数取模放入新桶。单次 `rehash` 是 $O(N)$，但均摊到多次插入仍是 $O(1)$。
> - **常见误区**：以为只要 `reserve(n)` 就绝对不发生哈希冲突。`reserve(n)` 只是提前留够桶避免扩容重算（以及由此导致的迭代器失效），并不能消除键之间的哈希碰撞。

### 3. [基础必答] 手写 LRU 缓存时，为什么必须用“哈希表 + 双向链表”，而不能用“哈希表 + 单向链表”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：哈希表提供 $O(1)$ 键到节点的定位，**双向链表**才能在已知节点指针时以 $O(1)$ 摘除节点并移动到链表头部。
> - **原理解释**：每次 `get(key)` 命中或 `put(key, val)` 更新已有键时，都要把对应节点从链表中间摘除并插到“最近使用”端。摘除节点必须修改其**前驱节点的 `next` 指针**；单向链表没有 `prev` 指针，只能从头遍历 $O(N)$ 查找前驱，而双向链表直接访问 `node->prev` 即可 $O(1)$ 完成。
> - **常见误区**：只存 `key -> value` 在哈希表里、另外维护一个只存 `key` 的链表，结果 `get` 时还得在链表里线性查找 `key`。正确做法是哈希表直接存 **`key -> 链表节点指针或迭代器`**。

### 4. [易混辨析] C++ 的 `std::unordered_map`（`<unordered_map>`）和 `std::map`（`<map>`）怎么选？`operator[]` 有什么常见陷阱？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：不需要键有序且追求平均 $O(1)$ 点查时用 `std::unordered_map`；需要键有序、范围查询（`lower_bound`）或最坏 $O(\log N)$ 稳定延迟时用 `std::map`（底层红黑树）。
> - **原理解释**：`std::unordered_map` 基于哈希表，`std::map` 基于平衡二叉搜索树。使用 `m[key]` 读取一个**不存在的键**时，两者都会**默认插入**一个 `(key, 默认值)` 新条目，既污染表大小又在 `const` 引用上无法编译！只做查询不希望插入时，应使用 `find(key)`（C++17 通用）或 `contains(key)`（C++20 新增）。
> - **常见误区**：把 `std::unordered_map::operator[]` 当成只读查询写进热路径或判断逻辑里，导致内存莫名增长。

### 5. [机制追问] 在手写 LRU 的双向链表中，为什么节点里除了 `val` 还要存 `key`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：当缓存满、需要淘汰链表尾部“最久未使用”的节点时，必须靠 `node->key` 反向去哈希表里删除对应条目。
> - **原理解释**：`put` 触发容量上限淘汰时，我们是直接通过 `tail->prev` 拿到最久未使用的链表节点。此时如果不把 `key` 存在节点结构体中，就没法知道要执行 `map.erase(evicted->key)`，哈希表里就会残留指向已释放节点的悬空指针。
> - **常见误区**：为了“省一个字段”不在节点里存 `key`，结果淘汰时无法同步清理哈希表。

## 六、本课通关打卡

- [ ] 能清晰复述为什么 LRU 的双向链表节点里必须同时存 `key` 和 `val`，以及 `push_front` 四步指针赋值的先后顺序。
- [ ] 已在本地编译运行 `algo05_lru_cache.cpp`，核对了 4 行 `MRU -> ... -> LRU` 状态流转输出。
- [ ] 能向面试官讲清楚链地址法与开放寻址法（墓碑机制、SwissTable SIMD）的优劣，以及高并发 Sharded LRU 为何不用读写锁。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ALGO-04_栈队列单调栈与单调队列模板]]
- **下一课**：[[ALGO-06_半开区间二分上下界零Bug模板]]
- **进度打勾**：[[00_学习总控台(MOC)#08. 数据结构与算法（10 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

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

| 机制 / 策略 | 底层物理布局 | 查找 / 更新耗时 | 内存与缓存表现 | 致命弱点与工程对策 |
| :--- | :--- | :--- | :--- | :--- |
| **链地址法 (`std::unordered_map`)** | 桶数组 + 堆上离散链表节点 | 均摊 $O(1)$，恶化 $O(N)$ | 节点含指针开销大，Cache Miss 高 | GCC `std::hash<int>` 是恒等映射，易遭同余碰撞攻击，需配 **SplitMix64** |
| **开放寻址 (`absl::flat_hash_map`)** | 单块连续键值对数组 + 状态字节 | 均摊 $O(1)$（常数极小） | 无链表指针，完美契合 L1/L2 Cache | Rehash 后原有元素地址全部失效；删除需维护 Tombstone 墓碑 |
| **标准 LRU (`Hash + DoublyList`)** | 哈希表定位 + 双哨兵双向链表 | `get / put` 严格 $O(1)$ | 满容后可直接复用旧节点零分配 | 突发全表扫描会冲刷掉真正的热点数据 |
| **InnoDB 冷热双区 LRU** | 5/8 Young 热区 + 3/8 Old 冷区 | `get / put` 严格 $O(1)$ | 隔离批处理扫描对热数据的污染 | 新读入页先插 Old 区头部，停留超 `1000ms` 再次被访问才晋升 Young 区 |

> [!note]- 🔎 进阶拓展：为什么 C++ `std::unordered_map` 被吐槽慢？Google SwissTable 是怎么用 SIMD 提速 4 倍的？
> - **C++ 标准的“引用稳定性”历史包袱**：C++ 标准强制规定 `std::unordered_map` 在触发 `rehash` 扩容后，指向原有元素的指针和引用**绝对不能失效**。这一条死规定直接判了开放寻址法死刑，迫使所有 STL 实现都只能为每个元素单独在堆上分配节点。
> - **Google SwissTable (`absl::flat_hash_map`) 的 SIMD 魔法**：它使用开放寻址，并把数组每 16 个槽位分为一组（Group），配套 16 字节的控制数组（Control Bytes，每字节存 `EMPTY/DELETED` 标志或 7 bit 哈希指纹 `H2`）。查找时，直接用一条 **SSE2 `_mm_cmpeq_epi8` SIMD 指令**，在 **1 个 CPU 时钟周期内同时比对 16 个槽位的哈希指纹**，吞吐量比 `std::unordered_map` 快 3~5 倍！

---

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::unordered_map<int, Node*, SafeIntHash>`（`reserve` / `find` / `end` / `erase` / `size` / `operator[]`） | `<unordered_map>`（C++11） | 链地址法哈希表；自定义第三个模板参数替换默认 `std::hash<int>` 防同余碰撞攻击 | `reserve(cap * 2 + 1)` 锁低负载因子防运行期 Rehash；`find` 未命中返回 `end()`；C++17 可用 `try_emplace`，C++20 可用 `contains`；**`operator[]` 查不到会默认插入** |
| `std::unique_ptr<Node>` / `std::make_unique<Node>(...)` / `.get()` | `<memory>`（C++14 提供 `make_unique`） | 独占式智能指针，节点放进 `vector` 由 RAII 自动释放；`.get()` 仅借用裸指针，**不转移所有权** | `nodes_.reserve(cap)` 后，即使外部存的是 `Node*`，因节点位于堆上独立地址，不会随 `vector` 内部指针搬迁而失效；但禁止外部 `delete node` |
| `std::vector<T>`（`reserve` / `push_back` / `back`） | `<vector>`（C++98） | 存储 `unique_ptr<Node>` 的所有权池，析构时自动回收全部节点 | 本类含 `Node head_, tail_` 自引用地址，故显式 `= delete` 拷贝构造与拷贝赋值，防浅拷贝破坏链表指针 |
| `std::chrono::steady_clock::now().time_since_epoch().count()` | `<chrono>`（C++11） | 取单调时钟时间戳作 `SplitMix64` 随机盐值 | 相比 `system_clock`，`steady_clock` 不会因系统校时回跳 |
| `uint64_t` | `<cstdint>`（C++11） | 固定 64 位无符号整数，保证 `splitmix64` 溢出回绕行为明确 | 无符号溢出是标准定义的模 $2^{64}$ 运算，区别于有符号 `int` 溢出的 UB |
| `assert(expr)` / `std::cout` | `<cassert>` / `<iostream>`（C++98） | 断言与标准输出流，用于验证 `get`/`put` 后链表顺序 | `dump_order` 打印时以 `'\n'` 结尾 |
| `std::list::splice` / `std::shared_mutex` / `std::mutex` / `std::hash`（正文追问） | `<list>` / `<shared_mutex>`（C++17）/ `<mutex>`（C++11）/ `<functional>`（C++11） | `splice(lst.begin(), lst, it)` 零拷贝移动节点且**不使迭代器失效**；分片锁用 `std::mutex` | LRU 的 `get()` 会修改链表顺序，属**写操作**，故 `shared_mutex` 读写锁无法提升并发读吞吐 |

### 2. 命令与参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 常见误用与提示 |
| :--- | :--- | :--- |
| `mkdir -p ~/cs-lab/algo05-lru-cache && cd ...` | `-p` 递归创建目录且已存在时不报错；`&&` 成功后切换目录 | PowerShell 5.1 下请用 `;` 替代 `&&` |
| `g++ -std=c++20 -O2 -Wall -Wextra` | C++20 编译、二级优化、开启常用与额外告警 | 本代码同样兼容 `-std=c++17`（使用了 C++17 `if (auto it = ...; ...)`） |
| `-o algo05 && ./algo05` | 指定输出二进制文件名为 `algo05`，编译成功后立刻运行 | `./` 显式从当前目录执行 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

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
>    - **工业界正解（LevelDB / RocksDB ShardedLRUCache）**：将容量拆分为 $2^k$（如 16 或 64）个独立的子 `LRUCache` 分片，根据 `hash(key)` 的高 4 位路由到对应分片，每个分片各自持有一把 `std::mutex`，锁冲突直接降低 16~64 倍。
> 3. **LFU Cache 的双哈希表 + 频次桶双向链表设计**：
>    - 第一张哈希表 `key_to_node`：`key -> Node*`（存 `key, val, freq`）。
>    - 第二张哈希表 `freq_to_list`：`freq -> DoublyLinkedList`（把所有访问频次相同的节点挂在同一个双向链表桶里，桶内按最近访问顺序排列），同时维护一个标量 `min_freq`。
>    - 每次访问节点使其 `freq` 从 $f$ 升到 $f+1$ 时，从 `freq_to_list[f]` 摘下（若该桶变空且 $f == \text{min\_freq}$，则 `min_freq++`），头插到 `freq_to_list[f+1]`；满容淘汰时直接摘掉 `freq_to_list[min_freq]` 的尾节点，全程严格 $O(1)$！

---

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

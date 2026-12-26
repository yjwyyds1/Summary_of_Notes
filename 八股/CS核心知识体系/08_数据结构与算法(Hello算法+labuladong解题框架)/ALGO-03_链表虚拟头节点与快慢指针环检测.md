---
id: ALGO-03
title: 链表虚拟头节点与快慢指针环检测
aliases:
  - ALGO-03
  - 链表虚拟头节点
  - 快慢指针
  - Floyd判圈算法
module: 08_数据结构与算法(Hello算法+labuladong解题框架)
source_books:
  - "《labuladong 的算法笔记》链表双指针篇"
  - "《代码随想录》链表章节"
  - "《Hello 算法》第 4 章"
prerequisites:
  - "[[ALGO-02_数组前缀和差分与双指针滑动窗口]]"
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
status: todo
estimated_minutes: 40
tags:
  - 链表
  - 虚拟头节点
  - 快慢指针
  - Floyd判圈
---

# ALGO-03：链表虚拟头节点与快慢指针环检测

> [!abstract] 🧭 本课定位
> 学完本课，你将掌握用栈上 `dummy` 哨兵彻底消灭链表头节点特判的工程范式，从数学与指针操作两个层面吃透三指针局部反转、K 个一组接力反转与 Floyd 快慢指针环入口定位。
> - **上一课**：[[ALGO-02_数组前缀和差分与双指针滑动窗口]] ｜ **下一课**：[[ALGO-04_栈队列单调栈与单调队列模板]]
> - **跨学科联动**：[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]] · [[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]] · [[CPP-15_RAII资源获取即初始化与异常栈展开]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在手写单向链表代码时，初学者最容易被三类问题折磨得满屏 Bug：

1. **头节点没有前驱导致分支爆炸**：在单链表中删除或插入某个节点，必须拿到它的**前驱节点**去改 `prev->next`。唯独第 1 个头节点 `head` 没有前驱！如果直接操作裸 `head`，删第 1 个节点、空链表合并、整组反转都要写一堆 `if (head == nullptr)` 特判。**虚拟头节点（Dummy Head）**相当于在队伍最前面固定立一块“迎宾牌”，让原头节点也拥有合法前驱，所有节点一视同仁。
2. **单向不可逆且未知总长**：单链表既不能用下标随机访问，也没法倒着走。想删“倒数第 $n$ 个节点”难道要先扫一遍求总长再扫第二遍？想查“链表有没有环”难道要开一个 $O(N)$ 的 `unordered_set` 存所有节点地址？**快慢双指针**通过设计精巧的“固定间距”或“相对速度差”，只用两个指针一趟扫描即可在严格 $O(1)$ 额外空间下解决。
3. **百万节点递归反转直接爆栈**：递归反转链表写起来短，但每层调用都要压栈保存返回地址与局部变量，空间复杂度为 $O(N)$；链表长度一旦达到 $10^5 \sim 10^6$ 就会触发 Stack Overflow 崩溃，工业代码必须掌握**三指针原地迭代反转**。

**适用边界（何时不该用单链表）**：
- **高频按下标随机读取**：单链表查第 `i` 个元素必须顺着指针跳 `i` 次（$O(N)$），且堆节点地址不连续极易引发 CPU 缓存未命中，此时应首选 `std::vector`。
- **已知某节点指针要求 $O(1)$ 原地摘除自己**：单链表拿不到前驱节点无法完成（除非拷贝后继的值再删后继，但对尾节点依然失效），此类场景（如手写 LRU Cache，见 [[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]]）必须使用**双向链表**。

> [!summary] ⚡ 核心结论
> 1. **栈上 `dummy` 消除特判与内存泄漏**：凡涉及链表头可能改变的操作（删除、合并、分组反转），统一在栈上构造 `ListNode dummy(0, head)`，函数结尾返回 `dummy.next`，零堆分配、零特判。
> 2. **局部反转 `reverse_range(head, tail)` 一步缝合**：反转左闭右开区间 `[head, tail)` 时，把 `prev` 直接初始化为 `tail`，循环结束时原区间头自动接死后续节点，无需二次找尾拼接。
> 3. **Floyd 判圈速度差铁律**：快指针每次走 2 步、慢指针走 1 步，入环后相对速度恒为 `1`，保证每轮追近 1 格且绝不会跳过慢指针；若改走 3 步，在偶数长度环中可能永久擦肩而过。
> 4. **环入口同速重逢定理**：快慢指针在环内首次相遇后，令新指针从 `head` 出发与 `slow` 每次各走 1 步，两者必定在**环入口节点**精准相撞。

---

## 二、核心原理分步讲透

### 2.1 栈上虚拟头节点（Dummy Head）：为什么绝不用 `new`？

很多教程习惯写 `ListNode* dummy = new ListNode(0);`，这在 C++ 工程里是典型坏味道：一旦函数中间提前 `return`，忘记 `delete dummy` 就会每次泄漏 16 字节堆内存，还平白增加一次堆分配器锁竞争开销。

遵循 [[CPP-15_RAII资源获取即初始化与异常栈展开]] 思想，直接在当前函数栈帧上创建局部对象 **`ListNode dummy(0, head);`**，用 `&dummy` 获取其地址作为前驱起点。函数无论从哪条分支返回，栈帧弹出时 `dummy` 自动销毁，既没有 `delete` 负担，也彻底消除了头节点变更特判。

### 2.2 三指针原地反转与左闭右开 `[head, tail)` 缝合术

反转单链表不能直接写 `cur->next = prev`，因为一旦覆盖了 `cur->next`，原本排在后面的链表瞬间“断链失联”。每次迭代必须严格执行四步口诀：**① 存后继 `nxt = cur->next` $\rightarrow$ ② 改指向 `cur->next = prev` $\rightarrow$ ③ 移前驱 `prev = cur` $\rightarrow$ ④ 移当前 `cur = nxt`**。

在进阶高频题“K 个一组反转链表”中，若要反转半开区间 `[head, tail)`（包含 `head`，不包含下一组起点 `tail`），最精妙的设计是**把 `prev` 的初始值设为 `tail` 而非 `nullptr`**：

```mermaid
flowchart TD
    subgraph S0["初始态: 反转左闭右开区间 head(1) ~ tail(3)，prev 初始直指下一组起点 3"]
        direction TB
        P0["prev 初始指向节点 3"] -.-> N0_3["节点 3 (tail)"]
        C0["cur 初始指向节点 1"] -.-> N0_1["节点 1 (head)"]
        N0_1 --> N0_2["节点 2"] --> N0_3 --> N0_4["节点 4"]
    end
    subgraph S1["第 1 轮: 暂存 nxt = 2; 令 1->next = prev(3); 更新 prev = 1, cur = 2"]
        direction TB
        N1_1["节点 1 (prev) — 原头节点已提前缝合下一组起点 3"] --> N1_3["节点 3 (tail)"] --> N1_4["节点 4"]
        N1_2["节点 2 (cur)"] -.->|"原后继 nxt = 3"| N1_3
    end
    subgraph S2["第 2 轮至终止态: 令 2->next = prev(1); cur == tail(3) 退出并返回新组头 prev(2)"]
        direction TB
        N2_2["节点 2 (新组头 prev)"] --> N2_1["节点 1 (新组尾)"] --> N2_3["节点 3 (cur == tail)"] --> N2_4["节点 4"]
    end
    S0 --> S1 --> S2
```

紧接着，外层只需把上一组的前驱 `group_prev->next` 指向返回的新组头 `[2]`，再把 `group_prev` 推进到原本的 `head`（即现在的组尾 `[1]`），就能无缝开启下一组 K 个节点的探路与反转。

### 2.3 Floyd 判圈算法：为什么必相遇？为什么回 `head` 能抓到环入口？

```mermaid
flowchart TD
    A["初始化 slow = head, fast = head"] --> B{"fast != nullptr 且 fast->next != nullptr ?"}
    B -- "否 (遇到链表尽头)" --> C["确认无环，返回 nullptr"]
    B -- "是" --> D["slow 走 1 步; fast 走 2 步"]
    D --> E{"slow == fast ?"}
    E -- "否" --> B
    E -- "是 (环内首次相遇)" --> F["派新指针 ptr = head"]
    F --> G{"ptr == slow ?"}
    G -- "否" --> H["ptr 走 1 步; slow 走 1 步"]
    H --> G
    G -- "是 (同速碰撞)" --> I["碰撞点即为环入口，返回 ptr"]
```

很多读者会背代码，却在面试官追问“数学上凭什么一定成立”时卡壳。我们分两步彻底推导清楚：

1. **第一问：为什么有环一定相遇，且快指针步长必须选 2 不能选 3？**
   当 `slow` 刚踏入环入口时，`fast` 早已在环内某处。以 `slow` 为参照系，`fast` 每轮以 $2 - 1 = 1$ 的相对速度逼近 `slow`，每轮追及距离严格减 `1`（绝不跳格），在 `slow` 走完第一圈之前必减为 `0` 相遇。
   若 `fast` 改走 3 步（相对速度为 `2`）：设环长 $L = 2$（`A <-> B`），当 `slow` 在 `A`、`fast` 落后 1 格在 `B` 时，下一轮追及距离仍为 $(1 - 2) \bmod 2 = 1$——每次都从 `slow` 头顶跨过去，永久死循环！
2. **第二问：为什么相遇后派 `ptr` 从 `head` 同速走，必在环入口相撞？**
   设从 `head` 到环入口距离为 $a$，环入口顺时针到首次相遇点弧长为 $b$，相遇点继续顺时针回到入口的剩余弧长为 $c$（环长 $L = b + c$）：
   ```mermaid
   flowchart TD
       H["head (链表起点)"] -->|"直道长 a"| E["Entry (环入口)"]
       E -->|"顺时针弧长 b"| M["Meet (首次相遇点)"]
       M -->|"剩余弧长 c (环长 L = b + c)"| E
   ```
   相遇时慢指针走了 $a + b$ 步，快指针多绕了 $k$ 整圈（$k \ge 1$）共走 $a + b + kL$ 步。由快指针步数是慢指针 2 倍得：
   $$a + b + kL = 2(a + b) \implies a + b = kL \implies a = (k - 1)L + c$$
   这意味着：`ptr` 从 `head` 走 $a$ 步抵达环入口时，`slow` 从相遇点出发恰好**先走 $c$ 步回到环入口，再原地绕 $(k - 1)$ 整圈稳稳停在环入口**，两者首次相撞点必为环入口！

### 2.4 链表高频双指针题型对比表

| 高频题型 | 核心指针技巧 | 循环继续条件 | 时间 空间 | 关键防错细节 |
| :--- | :--- | :--- | :--- | :--- |
| **删除倒数第 $n$ 个节点** | 栈上 `dummy` + `fast` 先走 $n + 1$ 步 | `fast != nullptr` | $O(N) / O(1)$ | 起步点设为 `&dummy`，停下时 `slow` 正好在目标前驱 |
| **寻找链表中点** | `slow` 走 1 步、`fast` 走 2 步 | `fast && fast->next` | $O(N) / O(1)$ | 链表归并排序切分时需停在偏左中点防止死递归 |
| **环检测与环入口** | Floyd 快 2 慢 1 + 相遇后回 `head` 同速 | `fast && fast->next` | $O(N) / O(1)$ | 必须先判 `fast` 非空再判 `fast->next`（短路求值） |
| **合并两个有序链表** | 栈上 `dummy` + 尾插游标 `tail` | `l1 && l2` | $O(N+M) / O(1)$ | 循环结束后直接 `tail->next = l1 ? l1 : l2` 挂接余链 |
| **K 个一组反转链表** | 栈上 `dummy` + `reverse_range` | 探路凑够 $k$ 个节点 | $O(N) / O(1)$ | 原组头 `group_head` 反转后变新组尾，接力充当下一组前驱 |

> [!note]- 🔎 进阶拓展：Pointer Chasing 缓存惩罚与 Linux 内核侵入式链表
> - **为什么现代 C++ 极少用 `std::list`**：每次 `new ListNode` 在堆上分配的地址毫无规律，遍历 `cur = cur->next` 时 CPU 硬件预取器猜不到下一跳物理地址（Pointer Chasing），每次跳转都可能触发 ~60 ns 主存停顿，遍历比 `std::vector` 慢一个数量级以上。
> - **Linux 内核 `struct list_head` 侵入式设计**：在进程调度队列（见 [[OS-03_CPU调度MLFQ与Linux_CFS红黑树]]）中，内核反过来把只含前后指针的 `list_head` 直接嵌进宿主 `task_struct` 内部，借助 `container_of` 零开销反推宿主指针，省去了独立节点堆分配。

---

## 本章用到的头文件、库接口与命令参数速查

本课用到的 `vector`、`list`、`assert`、`std::cout` 和 `explicit` 见 [[ALGO-01_复杂度均摊分析与循环不变量]]。编译参数和目录命令也可回看该课的实验步骤。

### 提前为节点池预留容量

下面的完整程序使用 `<vector>`，以 C++17 编译。先创建所有节点，再把节点地址连起来。

```cpp
#include <cassert>
#include <vector>

struct Node {
    int value;
    Node* next = nullptr;
};

int main() {
    std::vector<Node> pool;
    pool.reserve(2);
    pool.push_back(Node{10});
    pool.push_back(Node{20});
    pool[0].next = &pool[1];
    assert(pool[0].next->value == 20);
}
```

`reserve(2)` 为两个节点预留空间，`&pool[1]` 取第二个节点的地址。后续增加元素超过容量可能触发重新分配，已有指针和引用随之失效。安全使用时应确认地址建立后，容器不会再发生使地址失效的操作。

### `std::unordered_set` 记录走过的节点

`<unordered_set>` 从 C++11 起提供无序集合。将下面的语句放在上一程序的 `main` 中，并在文件开头加入 `#include <unordered_set>`。

```cpp
std::unordered_set<Node*> visited;
Node* current = &pool[0];
bool first_visit = visited.insert(current).second;   // true
bool second_visit = visited.insert(current).second;  // false
```

`insert` 返回一对值，`second` 表示这次是否插入了新元素。遍历链表时如果节点地址已经出现过，就能判定遇到环。这个办法需要额外空间，快慢指针判环使用常数额外空间。

### `nullptr` 表示空指针

```cpp
Node* current = nullptr;
if (current != nullptr && current->next != nullptr) {
    // 只有 current 非空才会计算右侧条件
}
```

此片段沿用上面的 `Node` 类型，并另放在一个函数内。`nullptr` 是 C++11 的空指针字面量。`&&` 从左向右短路，空指针不会被右侧解引用。

### 在销毁节点前保存下一跳

假设 `current` 指向由 `new Node` 创建的节点，可以这样释放。

```cpp
Node* next = current->next;
delete current;
current = next;
```

`delete` 后不能再读原节点的 `next`，所以先保存地址。示例中 `pool` 内的节点由 `vector` 管理，不能逐个 `delete`；函数内的局部哑节点也随作用域结束自动销毁。

本节对照了 [vector::reserve](https://en.cppreference.com/w/cpp/container/vector/reserve) 和 [unordered_set::insert](https://en.cppreference.com/w/cpp/container/unordered_set/insert)，2026-12-24 核验。

---
## 三、动手实践：分步拆解与可运行实验

我们将单链表三大高频难题拆分为 **3 个独立最小可运行实验**，每学透一个技巧就单独编译验证一次。

### 步骤 1：创建本地实验目录

这一步在用户主目录下创建 `ALGO-03` 实验文件夹并切换进去。

```bash
mkdir -p ~/cs-lab/algo03-linked-list && cd ~/cs-lab/algo03-linked-list
```

- **参数与符号逐个解释**：
  - `mkdir -p`：递归创建目录路径，父目录不存在时自动补建，目录已存在时不报错。
  - `&&`：前一条命令成功返回退出码 `0` 时，才继续执行后面的 `cd` 切换目录。
- **预期输出**：终端无报错，当前路径切换为 `~/cs-lab/algo03-linked-list`。

### 实验 1：栈上 `dummy` 零特判删除倒数第 $n$ 个节点（`exp1_dummy_remove.cpp`）

新建 `exp1_dummy_remove.cpp`，专门测试最苛刻的边界——删除整条链表的第 1 个头节点（倒数第 4 个）：

```cpp
#include <cassert>
#include <iostream>

struct ListNode {
    int val; ListNode* next;
    explicit ListNode(int v, ListNode* n = nullptr) : val(v), next(n) {}
};

ListNode* remove_nth_from_end(ListNode* head, int n) {
    ListNode dummy(0, head);  // 栈上哨兵：让原 head 也拥有合法前驱 &dummy
    ListNode *fast = &dummy, *slow = &dummy;
    for (int i = 0; i <= n; ++i) {  // 注意 i <= n，共先走 n + 1 步！
        assert(fast != nullptr);
        fast = fast->next;
    }
    while (fast != nullptr) { fast = fast->next; slow = slow->next; }
    slow->next = slow->next->next;  // slow 恰好停在待删节点的前驱上
    return dummy.next;
}

int main() {
    ListNode n4(40), n3(30, &n4), n2(20, &n3), n1(10, &n2);
    ListNode* head = remove_nth_from_end(&n1, 4);  // 删除倒数第 4 个（即原头节点 10）
    assert(head == &n2 && head->val == 20);
    for (ListNode* p = head; p != nullptr; p = p->next) std::cout << p->val << ' ';
    std::cout << '\n';
}
```

- **代码关键机理**：当 `fast` 停在末尾 `nullptr`（倒数第 0 位）时，要让 `slow` 停在待删节点的前驱（倒数第 `n + 1` 位），两者必须拉开 **`n + 1` 步**间距；若只走 `n` 步，`slow` 会停在被删节点自己身上而拿不到前驱。

#### 步骤 2：编译并运行实验 1

这一步编译 `exp1_dummy_remove.cpp` 并立即验证头节点删除结果。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_dummy_remove.cpp -o exp1 && ./exp1
```

- **参数与符号逐个解释**：`-std=c++20` 启用 C++20 标准；`-O2` 开启二级优化；`-Wall -Wextra` 打开完整编译警告；`-o exp1` 输出二进制名为 `exp1`；`&& ./exp1` 在编译成功后立即运行。
- **预期输出与关键字段解读**：输出 `20 30 40 `，原头节点 `10` 被干净摘除，`dummy.next` 自动返回新头节点 `20` 的地址。

### 实验 2：左闭右开区间反转与 K 个一组接力反转（`exp2_reverse_k.cpp`）

新建 `exp2_reverse_k.cpp`，验证 `prev = tail` 一步缝合技巧与末尾不足 `k` 个节点保留原序的行为：

```cpp
#include <cassert>
#include <iostream>
#include <vector>

struct ListNode {
    int val; ListNode* next;
    explicit ListNode(int v, ListNode* n = nullptr) : val(v), next(n) {}
};

ListNode* reverse_range(ListNode* head, ListNode* tail) {
    ListNode* prev = tail;  // 灵魂设计：反转后原 head->next 直接连死下一组起点 tail
    ListNode* cur = head;
    while (cur != tail) {
        ListNode* nxt = cur->next;
        cur->next = prev;
        prev = cur;
        cur = nxt;
    }
    return prev;
}

ListNode* reverse_k_group(ListNode* head, int k) {
    if (k <= 1 || !head) return head;
    ListNode dummy(0, head);
    ListNode* group_prev = &dummy;
    while (true) {
        ListNode* kth_next = group_prev->next;
        for (int i = 0; i < k; ++i) {
            if (!kth_next) return dummy.next;  // 剩余不足 k 个节点，保持原顺序返回
            kth_next = kth_next->next;
        }
        ListNode* group_head = group_prev->next;
        group_prev->next = reverse_range(group_head, kth_next);
        group_prev = group_head;  // 原组头已变新组尾，接力充当下一组的前驱
    }
}

int main() {
    ListNode n5(5), n4(4, &n5), n3(3, &n4), n2(2, &n3), n1(1, &n2);
    ListNode* head = reverse_k_group(&n1, 2);  // 可把 2 改为 3 观察输出变为 3 2 1 4 5
    std::vector<int> got;
    for (ListNode* p = head; p != nullptr; p = p->next) got.push_back(p->val);
    assert((got == std::vector<int>{2, 1, 4, 3, 5}));
    for (int x : got) std::cout << x << ' ';
    std::cout << '\n';
    return 0;
}
```

- **代码关键机理**：若 `reverse_range` 中写成 `prev = nullptr`，每组新尾巴都会与后续节点断联；写成 `prev = tail` 后，第 1 步翻转就把原组头连向了 `tail`，省去繁琐的二次接链。

#### 步骤 3：编译并运行实验 2

这一步将 `exp2_reverse_k.cpp` 编译为 `exp2` 并核验分组反转序列。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_reverse_k.cpp -o exp2 && ./exp2
```

- **参数与符号逐个解释**：同步骤 2，生成独立可执行文件 `exp2` 并运行测试断言。
- **预期输出与关键字段解读**：
  ```text
  2 1 4 3 5 
  ```
  - `[1, 2]` 与 `[3, 4]` 各自反转并首尾相接，落单的 `5` 不足 2 个节点保持原位。

---

### 实验 3：Floyd 快慢指针判圈与环入口定位（`exp3_floyd_cycle.cpp`）

新建 `exp3_floyd_cycle.cpp`，用 `std::vector` 对象池构造带环链表 `1 -> 2 -> 3 -> 4 -> 5 -> 3`，抓取环入口节点 `3`：

```cpp
#include <cassert>
#include <iostream>
#include <vector>

struct ListNode {
    int val;
    ListNode* next;
    explicit ListNode(int v, ListNode* n = nullptr) : val(v), next(n) {}
};

ListNode* detect_cycle_entry(ListNode* head) {
    ListNode *slow = head, *fast = head;
    while (fast != nullptr && fast->next != nullptr) {
        slow = slow->next;
        fast = fast->next->next;
        if (slow == fast) {        // 必须在移动之后再判等，否则初始 head == head 会误判
            ListNode* ptr = head;  // 派新指针回起点，与 slow 每次各走 1 步
            while (ptr != slow) {
                ptr = ptr->next;
                slow = slow->next;
            }
            return ptr;
        }
    }
    return nullptr;
}

int main() {
    std::vector<ListNode> pool;
    pool.reserve(5);  // 预留容量防止扩容搬迁导致既有节点地址失效
    for (int i = 1; i <= 5; ++i) pool.emplace_back(i);
    for (int i = 0; i < 4; ++i) pool[i].next = &pool[i + 1];
    pool[4].next = &pool[2];  // 尾节点 5 指回节点 3，形成环 3->4->5->3

    ListNode* entry = detect_cycle_entry(&pool[0]);
    assert(entry == &pool[2] && entry->val == 3);
    std::cout << "Cycle detected! Entry node val = " << entry->val << '\n';
    return 0;
}
```

#### 步骤 4：挂载 ASan/UBSan 内存消毒器编译运行实验 3

这一步开启地址与未定义行为消毒器编译并运行 `exp3`，检验指针跳转全过程零越界、零野指针。

```bash
g++ -std=c++20 -g -fsanitize=address,undefined exp3_floyd_cycle.cpp -o exp3 && ./exp3
```

- **参数与符号逐个解释**：
  - `-g`：生成源码级行号调试符号，供消毒器报错时打印精确行号。
  - `-fsanitize=address,undefined`：注入内存越界、悬垂指针（Use-After-Free）与空指针解引用实时检测桩代码。
- **预期输出与关键字段解读**：
  ```text
  Cycle detected! Entry node val = 3
  ```
  - 消毒器零告警通过，精准返回环入口节点值 `3`（若在边扩容边连指针时去掉 `pool.reserve`，ASan 会立即捕获 `heap-use-after-free`）。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：快指针循环只判 `fast != nullptr`，漏判 `fast->next`

- ❌ **错误写法**：
  ```cpp
  while (fast != nullptr) {
      slow = slow->next;
      fast = fast->next->next;  // 奇数长度无环链表在尾节点处 fast->next 为空，当场崩溃！
  }
  ```
- ✅ **正确写法**：
  ```cpp
  while (fast != nullptr && fast->next != nullptr) {
      slow = slow->next;
      fast = fast->next->next;
  }
  ```
- **原因说明**：`fast->next->next` 连续解引用两次，既要求 `fast` 非空，也要求 `fast->next` 非空。依赖 `&&` 从左到右短路求值，顺序绝不可颠倒。

### 4.2 踩坑 2：在堆上 `new` 虚拟头节点导致提前返回时内存泄漏

- ❌ **错误写法**：
  ```cpp
  ListNode* dummy = new ListNode(0, head);
  if (!head) return dummy->next;  // 忘记 delete dummy，每次调用泄漏 16 字节堆块
  ```
- ✅ **正确写法**：
  ```cpp
  ListNode dummy(0, head);  // 栈上局部对象，零堆分配开销，任意分支退出自动析构
  return dummy.next;
  ```
- **原因说明**：哨兵节点只在当前函数栈帧内存活，栈上构造天然具备 RAII 异常与多分支返回安全性。

### 4.3 踩坑 3：销毁或反转节点时先 `delete` 改指向，再读取 `cur->next`

- ❌ **错误写法**：
  ```cpp
  delete cur;
  cur = cur->next;  // 致命 Use-After-Free：读取已归还给堆分配器的野内存！
  ```
- ✅ **正确写法**：
  ```cpp
  ListNode* nxt = cur->next;  // 必须在销毁或覆盖前，先把下一跳地址备份到局部变量
  delete cur;
  cur = nxt;
  ```
- **原因说明**：执行 `delete cur` 或 `cur->next = prev` 后，原 `cur->next` 保存的后继地址立即失效或被覆盖，不提前备份必然引发崩溃或死循环。

---

## 五、自测与面试追问

### 追问 1：用快慢指针找链表中点时，遇到偶数长度 `1 -> 2 -> 3 -> 4`，如何精准控制停在偏左中点 `2` 还是偏右中点 `3`？为什么链表归并排序必须选偏左？
### 追问 2：如何在 $O(1)$ 空间、不用哈希表的前提下，找出两个无环单链表的第一个公共交点（LeetCode 160）？
### 追问 3：进阶变形——如果给定的两个单链表**自身都可能带环**，如何判断它们是否相交？
---

> [!tip]- 💡 点击查看解析
> 1. **停在偏右中点 `3`**（适合回文链表）：初始化 `slow = head, fast = head`，条件写 `while (fast && fast->next)`。
>    - **停在偏左中点 `2`**（适合**链表归并排序**切分）：条件提前一步刹车写 **`while (fast->next && fast->next->next)`**，再执行 `mid = slow->next; slow->next = nullptr;` 断开。
>    - **为什么归并排序选偏右会爆栈**：当子链表只剩 2 个节点 `1 -> 2` 时，若停在偏右节点 `2`，切分后左半段仍是 `1 -> 2`（长度未减小）、右半段为空，立刻陷入无限递归！
> 2. 设链表 A 独有前缀长 $a$、B 独有前缀长 $b$、共享尾部弧长 $c$。让 `pA` 走完 A 立刻跳到 `headB`，`pB` 走完 B 立刻跳到 `headA`：若相交，两人走过 $a + c + b$ 步后必在首个交点相遇；若不相交（$c = 0$），走完 $a + b$ 步后同时变为 `nullptr` 退出并返回 `nullptr`。
>    ```cpp
>    ListNode* get_intersection_node(ListNode* headA, ListNode* headB) {
>        ListNode *pA = headA, *pB = headB;
>        while (pA != pB) {
>            pA = (pA != nullptr) ? pA->next : headB;
>            pB = (pB != nullptr) ? pB->next : headA;
>        }
>        return pA;
>    }
>    ```
> 3. 分别调用 `detect_cycle_entry` 求出环入口 `loop1` 和 `loop2`：
>    1. **都为空**：退化为追问 2 的无环链表相交问题。
>    2. **一空一非空**：必不相交（单链表每个节点仅一个 `next`，相交后路径必然完全重合）。
>    3. **都非空**：若 `loop1 == loop2`，把 `loop1` 当虚拟终点套用追问 2 即可；若 `loop1 != loop2`，让游标从 `loop1->next` 绕环走一圈，能碰到 `loop2` 说明共用同一环（相交），碰不到则是两个独立环（不相交）。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 链表题中为什么经常引入虚拟头节点（Dummy Node / 哨兵节点）？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：虚拟头节点让原链表的**真实头节点拥有了一个合法的前驱节点**，从而把“删改头节点”和“删改普通节点”合并成同一套逻辑。
> - **原理解释**：如果不加虚拟头节点，在删除值为 `target` 的节点、合并两个有序链表、两两交换节点等题目中，头节点本身可能被删掉或替换，必须单独写 `if (head == nullptr)` 或 `if (head->val == target)`。在前面挂一个 `ListNode dummy(0, head);` 后，统一操作 `cur->next`，最后返回 `dummy.next` 即可。
> - **常见误区**：在堆上 `new ListNode(0)` 却忘记 `delete` 导致内存泄漏。在 C++ 中优先把 `dummy` 定义为**栈上局部对象**，函数返回时自动析构回收。

### 2. [基础必答] 快慢指针判环（Floyd 判圈算法）中，如果快指针一次走 2 步、慢指针一次走 1 步，它们一定会在环内相遇吗？会不会跳过？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**一定会在环内相遇，绝不会跳过**。
> - **原理解释**：当慢指针进入环后，快指针必然也在环内。此时以慢指针为参照系，快指针每轮相对慢指针前进 `2 - 1 = 1` 步。由于相对距离每次严格减 1，且环长度有限，距离必然归零，不会出现“一步跨过”的情况。
> - **常见误区**：误以为“快指针走得越快越好”。如果快指针每次走 3 步、慢指针走 1 步，相对速度为 2；在环长为偶数且初始距离为奇数时，二者可能会永远错开或需要绕多圈才能相遇。

### 3. [机制追问] 快慢指针相遇后，如何证明“一个指针回到头节点、另一个留在相遇点，同速前进必在环入口相遇”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：利用快指针路程是慢指针的 2 倍，可推出**头到入口的距离等于相遇点沿环走回入口的距离（加整数圈）**。
> - **原理解释**：设头节点到环入口距离为 $a$，入口到相遇点距离为 $b$，环剩余弧长为 $c$（环长 $L = b + c$）。首次相遇时，慢指针走了 $a + b$，快指针走了 $a + b + kL$（$k \ge 1$ 为多绕的圈数）。由 $2(a + b) = a + b + kL$ 化简得 $a = kL - b = (k - 1)L + c$。因此两指针同时以步长 1 分别从头节点与相遇点出发，走 $a$ 步后必定在环入口相遇。
> - **常见误区**：忘记快指针在环内可能已经转了不止一圈（漏掉 $kL$），导致公式推导只对“环很大”的特例成立。

### 4. [基础必答] 如何一次性找单链表的倒数第 $k$ 个节点？要注意哪些边界？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：使用**前后指针拉开固定间距 $k$**，只需遍历链表一遍（$O(N)$ 时间、$O(1)$ 空间）。
> - **原理解释**：让 `fast` 先走 $k$ 步（途中若提前遇到 `nullptr`，说明链表长度不足 $k$，直接返回空）；然后 `fast` 与 `slow` 同步每次走 1 步，直到 `fast == nullptr`，此时 `slow` 恰好停在倒数第 $k$ 个节点。若是“删除倒数第 $k$ 个节点”，则应让 `slow` 从虚拟头节点 `dummy` 出发并多拉开 1 步，方便停在待删节点的前驱。
> - **常见误区**：不检查 `k <= 0` 或 `k` 大于链表长度就直接解引用 `fast->next`，引发空指针崩溃。

### 5. [易混辨析] 反转单链表的迭代法和递归法有什么区别？工程代码通常选哪一种？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：迭代法用三个指针 `prev cur next` 原地改指针，空间 $O(1)$；递归法代码更短但占用 $O(N)$ 调用栈，**工程中首选迭代法**。
> - **原理解释**：迭代法的核心顺序是先保存 `ListNode* next = cur->next;`，再执行 `cur->next = prev;`（反转指针），然后整体右移 `prev = cur; cur = next;`。递归法在极端长链表（如几十万个节点）上可能直接触发栈溢出（Stack Overflow）。
> - **常见误区**：反转时先改了 `cur->next = prev` 却没提前保存原 `cur->next`，导致后续整条链表断链丢失。

## 六、本课通关打卡

- [ ] 能不看资料在白板上画出环结构并推导 $a = (k - 1)L + c$，同时用 $L = 2$ 反例讲清楚为什么快指针步长不能选 3。
- [ ] 已养成肌肉记忆：凡遇到头节点可能被删或换位的题目，第一行先写栈上 `ListNode dummy(0, head);`，绝不写 `new ListNode`。
- [ ] 已在本地独立编译跑通 `exp1`、`exp2`、`exp3` 三个实验程序，并把 `exp2` 中的 `k = 2` 改为 `3` 验证了剩余节点保序行为。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ALGO-02_数组前缀和差分与双指针滑动窗口]]
- **下一课**：[[ALGO-04_栈队列单调栈与单调队列模板]]
- **进度打勾**：[[00_学习总控台(MOC)#08. 数据结构与算法（10 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CON-09
title: 无锁栈 Lock-Free 与 ABA 问题拆解
aliases:
  - CON-09
  - 无锁栈与ABA问题
  - Treiber_Stack与Tagged_Pointer
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.7.1 - 7.2.2 Lock-free stack & ABA problem"
prerequisites:
  - "[[CON-06_C++内存模型atomic无锁判定与CAS循环]]"
  - "[[CON-07_六大内存序与Happens-Before同步图解]]"
status: todo
estimated_minutes: 50
tags:
  - cpp20
  - lock-free
  - treiber-stack
  - aba-problem
  - tagged-pointer
---

# CON-09：无锁栈 Lock-Free 与 ABA 问题拆解

> [!abstract] 🧭 本课定位
> 学完本课，你能分清无锁并发的三大进度保证（Obstruction-Free Lock-Free Wait-Free），徒手写出经典的 Treiber 无锁栈，并彻底看透且用 Tagged Pointer（带版本号指针 索引）根治无锁编程中最凶险的 ABA 地址复用灾难。
> - **上一课**：[[CON-08_细粒度双锁虚节点线程安全队列设计]] ｜ **下一课**：[[CON-10_Hazard_Pointers风险指针与无锁内存回收]]
> - **跨学科联动**：[[CON-06_C++内存模型atomic无锁判定与CAS循环]] · [[CON-07_六大内存序与Happens-Before同步图解]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在 [[CON-08_细粒度双锁虚节点线程安全队列设计]] 中，我们把临界区压缩到了只有 4 条指针赋值。
但这依然是**基于互斥锁（Blocking）**的设计：设想 16 个 CPU 核心同时操作一个栈，哪怕临界区只有 10 纳秒，**只要那个刚好拿到 `std::mutex` 的线程 T1 被操作系统时间片切走、或者遇到了缺页中断（Page Fault）被迫挂起几毫秒，剩下的 15 个线程就只能全部进入内核态陪着它干等！**
更糟的是，如果低优先级线程持锁被抢占，高优先级实时线程也只能干瞪眼（优先级反转）。

**无锁（Lock-Free）的核心思路：用“先在本地做好准备，再用一行硬件 CAS 原子提交”代替加锁！**
- 没人再能“锁大门”挡住别人。
- 如果线程 T1 准备好了新节点正要 CAS 提交时被 OS 切走了，线程 T2 根本不用等 T1，自己直接 CAS 修改栈顶 `head` 成功返回；等 T1 醒来时，CAS 发现 `head` 变了，自动刷新最新的 `head` 重试一次即可。

但当你满怀信心地用 CAS 写出无锁栈的 `pop()` 时，会撞上无锁并发领域最臭名昭著的幽灵——**ABA 问题**：
1. 栈里原本是 `A -> B -> C`，线程 T1 准备弹出 `A`：它先读出 `old_head = A` 和它的下一个节点 `next = B`，准备执行 `CAS(head, A, B)`（意思是：“如果栈顶还是 A，就把它改成 B”）。
2. 就在 T1 执行 CAS 前的一瞬间，T1 被操作系统挂起了！
3. 线程 T2 跑过来连续调用两次 `pop()`，把 `A` 和 `B` 全弹出来释放了（此时栈只剩 `C`，而 `B` 已经是悬空野指针）；紧接着 T2 又 `push()` 了一个新节点，**内存分配器恰好把刚刚释放的地址 `A` 复用给了这个新节点**（此时栈变成了 `A -> C`）。
4. T1 终于睡醒了！它执行 `CAS(head, expected=A, desired=B)`——硬件一看：当前 `head` 的地址确实等于 `A` 啊！**CAS 居然啪的一声成功了！**
5. **灾难降临**：栈顶 `head` 被 T1 强行改成了早已被释放销毁的野指针 `B`，而原本好端端挂在 `A` 后面的节点 `C` 瞬间人间蒸发（内存泄漏）！

> [!summary] ⚡ 核心结论
> 1. **三大无锁进度保证**：`Wait-Free`（每个线程都在有限步内完成，最强） > `Lock-Free`（每时每刻至少有一个线程向前推进，无死锁） > `Obstruction-Free`（仅在无其他线程干扰时保证有限步完成）。
> 2. **Treiber 无锁栈只靠 1 个原子 `head`**：`push()` 先令 `new_node->next = old_head` 再 CAS 更新 `head`；`pop()` 预读 `old_head->next` 再 CAS 更新 `head`。
> 3. **为什么只有 `pop()` 会中 ABA，`push()` 不会？**：`push()` 只要求新节点指向当时的栈顶 `A`，根本不在乎 `A->next` 变没变；而 `pop()` 预读并绑定了旧的 `A->next`（即 `B`），一旦 `A` 被复用，`A->next` 早已不是 `B`，CAS 成功就会把整条链表接错。
> 4. **根治 ABA 的工业标准方案**：**Tagged Pointer（指针 下标 + 单调递增版本号 `tag`）**——每次修改栈顶都强制让 `tag + 1`。哪怕节点地址 `A` 被复用了 100 次，`(A, tag=10)` 与 `(A, tag=13)` 在 CAS 眼里也完全不同，当场识破骗局！

---

## 二、核心原理分步讲透

### 2.1 无锁栈 `pop()` 遭遇 ABA 骗局的五步灾难时序

我们把上面描述的 ABA 惨剧画成精确的时序图，看清 T1 是如何在第 5 步被硬件 CAS “欺骗”的：

```mermaid
sequenceDiagram
    participant T1 as "Thread 1 (被抢占的 pop)"
    participant S as "无锁栈 (初始: A -> B -> C)"
    participant T2 as "Thread 2 (高频并发线程)"

    T1->>S: "1. 读出 old_head = A, 预读 desired = A->next (即 B)"
    Note over T1: "OS 时间片耗尽, T1 暂停在 CAS 指令前!"
    T2->>S: "2. pop() 弹出 A (栈变为: B -> C)"
    T2->>S: "3. pop() 弹出 B 并释放 B (栈变为: C)"
    T2->>S: "4. push(新数据) 内存池恰好复用地址 A! (栈变为: A -> C)"
    Note over T1: "T1 恢复运行, 手里仍握着旧快照 (expected=A, desired=B)"
    T1->>S: "5. 执行 CAS(head, A, B): 看到栈顶确实是 A, CAS 居然成功!"
    Note over S: "链表彻底损坏! head 指向已销毁的 B, 节点 C 永久丢失!"
```

### 2.2 Tagged Pointer（带版本号指针 索引）如何一招识破 ABA？

为什么裸指针 CAS 会上当？因为**裸指针只记录了“空间位置（地址是谁）”，却丢失了“时间历史（这是第几次变成它）”**。
只要我们把栈顶 `head` 从单一指针升级为 **`(节点位置, 版本号 tag)` 的复合结构**，并且规定**每次 CAS 修改都必须让 `tag + 1`**，时间维度就被焊死在原子变量里了：

```mermaid
flowchart TD
    S0["初始栈顶: (A, tag=10), 链表: A -> B -> C"] --> T1["T1 读取快照: old_head = (A, tag=10), 准备 CAS 改成 (B, tag=11)"]
    T1 --> T2["T1 挂起期间, T2 执行: pop(A) [tag=11] -> pop(B) [tag=12] -> 复用 A 并 push(A) [tag=13]"]
    T2 --> S1["此时栈顶已变为: (A, tag=13), 链表: A -> C"]
    S1 --> CAS{"T1 醒来执行 CAS: 当前 (A, 13) == 期望 (A, 10) ?"}
    CAS -- "False! 地址虽同为 A, 但 13 != 10" --> Retry["CAS 安全失败! 自动把 old_head 刷新为 (A, 13), 重新读取 next = C 再试!"]
```

### 2.3 无锁进度保证与三种防 ABA 工程方案对比

先看面试必考的**并发进度保证三级阶梯**：

| 级别 | 是否使用互斥锁 | 核心数学定义 | 抗线程挂起 死锁能力 | 典型数据结构代表 |
| :--- | :--- | :--- | :--- | :--- |
| **Blocking（阻塞）** | 是 | 持锁线程挂起时，所有等待线程无限期阻塞 | 弱（怕死锁、优先级反转、持锁缺页） | `std::mutex` + `std::queue`（CON-04/08） |
| **Obstruction-Free（无阻碍）** | 否 | 仅当**其他线程全部暂停不冲突**时，单线程有限步完成 | 中（无死锁，但冲突时可能活锁） | 依赖回滚重试的软件事务内存（STM） |
| **Lock-Free（无锁）** | 否 | 任何时刻**全系统至少有 1 个线程**在有限步内完成操作 | **强（单个线程挂起绝不阻塞其他线程）** | **Treiber 无锁栈（本课）、Michael-Scott 队列** |
| **Wait-Free（无等待）** | 否 | **每一个线程**都能在严格有界步数内完成操作（最强！） | **极强（零饥饿、硬实时上限保证）** | 基于 `fetch_add` 的计数器、SPSC 单生产单消费环形队列 |

再看 C++ 工业界根治 ABA 问题的**三种落地方案对比**：

| 方案名称 | 底层实现机制 | 硬件指令依赖 | 核心优缺点与适用场景 |
| :--- | :--- | :--- | :--- |
| **紧凑 64 位 `TaggedIndex`（本课主力实现）** | 用 32 位节点池数组下标 `int32_t index` 代替 64 位裸指针，与 `uint32_t tag` 拼成 **8 字节**结构体 | **所有 64 位 CPU 原生 `cmpxchg`** | **全平台 100% `is_always_lock_free`**，节点在池内复用零 `delete` UAF；适合固定容量高性能池 |
| **128 位 `TaggedPtr` (DWCAS)** | `64 位裸指针 + 64 位 tag` 共 16 字节，靠双字 CAS 原子替换 | x86-64 需 `-mcx16` (`cmpxchg16b`) ARM64 `CASP` | 支持全地址空间，64 位 `tag` 永不回绕；但未开 `-mcx16` 时可能退化为 `libatomic` 软件锁 |
| **Hazard Pointers RCU（CON-10）** | 只要有线程正盯着节点 `A`，就禁止释放和复用 `A` | 普通 64 位原子读写 | 从根源上阻止“在 T1 醒来前把 `A` 复用”，**同时消灭 UAF 和 ABA**，支持任意动态 `new/delete` |

> [!note]- 🔎 进阶拓展：x86-64 高 16 位指针折叠黑科技与高竞争下的退避策略
> - **x86-64 虚拟地址指针折叠（Pointer Packing）**：在现代 64 位操作系统（4 级页表）中，用户态虚拟地址实际上只用了**低 48 位**（`0x00000000'00000000` ~ `0x00007FFF'FFFFFFFF`），**高 16 位全为 0**！许多工业库（如 Boost.Lockfree、Folly）直接把 16 位版本号 `tag` 塞进 64 位指针的高 16 位，解引用前用掩码 `ptr & 0x0000FFFFFFFFFFFFULL` 还原地址，这样无需 128 位 DWCAS 就能在 8 字节内实现裸指针 Tagged Pointer（注：16 位 tag 在极端超高频复用下有 $2^{16}=65536$ 回绕小概率，不如 32/64 位 tag 彻底）。
> - **无锁 ≠ 32 核硬刚比锁快**：当 32 个线程同时无脑 CAS 同一个 `head_` 时，每一次赢家修改都会让其余 31 个核的 L1 缓存行失效并 CAS 失败重试，总线带宽会被失败的 `lock cmpxchg` 彻底打满。工业级超大规模无锁栈会引入**指数退避（Exponential Backoff）**或**消除数组（Elimination Backoff Stack，让并发的一对 `push` 和 `pop` 在旁路数组直接交换数据抵消掉，根本不碰栈顶 `head_`）**。

---

## 本章用到的头文件、库接口与命令参数

> [!note] 通用容器、`std::jthread` 与 `std::boolalpha` 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]，反汇编与编译参数见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `std::atomic<TaggedIndex>` 与零填充结构体

将 8 字节紧凑结构体 `{ int32_t index; uint32_t tag; }` 原子化，用版本号 `tag` 规避 ABA 问题：

```cpp
#include <atomic>
#include <cstdint>

struct TaggedIndex { int32_t index; uint32_t tag; }; // 4B + 4B = 8B，零填充
static_assert(std::atomic<TaggedIndex>::is_always_lock_free); // C++17 编译期断言
```

- 头文件与版本：`<atomic>`（`is_always_lock_free` 为 **C++17**）；`<cstdint>`（C++11）。
- 避坑：16B `TaggedPtr` 在 x86 未加 `-mcx16`（及按平台链接 `-latomic`）时可能退化为 `libatomic` 全局锁池；结构体若有未初始化 Padding 字节，按位 CAS 比对会永远失败。

### 双内存序 `compare_exchange_weak`

成功时发布或获取同步，失败时仅重读最新栈顶：

```cpp
head.compare_exchange_weak(
    old_head, next_head,
    std::memory_order_release, // success
    std::memory_order_relaxed  // failure：严禁传 release acq_rel
);
```

- 头文件：`<atomic>`（C++11）。
- 铁律：`pop()` 必须等 CAS 返回 `true` 夺取独占权后，才允许读或移动 `value`；空闲链表 `free_list_` 自己也必须带 `tag` 防 ABA。

### 本章编译与反汇编验证命令

```bash
mkdir -p ~/cs-lab/con-09 && cd ~/cs-lab/con-09
g++ -std=c++20 -O2 -pthread con09_lockfree_stack.cpp -o con09 && ./con09
objdump -d -C -M intel con09 | grep -C 3 "cmpxchg"
```

- `objdump -d -C -M intel`：`-d` 反汇编，`-C` demangle C++ 符号，`-M intel` 使用 Intel 汇编语法。
- `grep -C 3 "cmpxchg"`：打印匹配行上下各 3 行上下文，验证是否生成了 64 位 `QWORD` 硬件 `lock cmpxchg` 指令。
- 其余 `std::this_thread::yield()` `std::jthread` `std::vector` `std::boolalpha` 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 三、动手实践：分步拆解与可运行实验

为了让你在**任何平台（Linux WSL2 macOS Windows，无论是 x86 还是 ARM）无需特殊硬件编译参数**都能 100% 跑出硬件级无锁效果，同时避开直接 `delete` 裸指针引发的 Use-After-Free（那将在下一课 [[CON-10_Hazard_Pointers风险指针与无锁内存回收]] 专门解决），本课实现工业界在高频交易与游戏引擎中最常用的**“紧凑 64 位 `TaggedIndex` + 无锁节点池”**架构。

我们先把它拆成 **4 个核心代码模块**逐个吃透，再按步骤编译验证。

### 3.1 核心模块逐段拆解

#### 模块 1：8 字节紧凑 `TaggedIndex` 与编译期无锁强断言

```cpp
// 32 位下标 + 32 位版本号 = 刚好 8 字节（64 bits），且内部无任何字节对齐空洞（Padding）！
struct TaggedIndex {
    int32_t index; // 节点在预分配数组 pool_ 中的下标（-1 代表 nullptr 空指针）
    uint32_t tag;  // 单调递增版本号：每次 CAS 修改栈顶都无条件 +1
};

// 编译期铁律检查：确保编译器生成的 100% 是单条 64 位 CPU 硬件原子指令，绝不退化为隐藏互斥锁！
static_assert(std::atomic<TaggedIndex>::is_always_lock_free,
              "TaggedIndex must be 100% hardware lock-free!");
```

- **为什么自定义结构体放进 `std::atomic<T>` 必须保证“零 Padding 空洞”？**
  C++20 前后的 `compare_exchange` 对结构体按**底层原始字节（Bitwise `memcmp`）**比对。如果结构体里有两个成员之间夹了未初始化的对齐填充字节（Padding），哪怕两个成员的值完全相等，垃圾填充字节不同也会导致 CAS 莫名其妙失败！`int32_t` + `uint32_t` 紧密占满 8 字节，0 空洞，天然安全。

#### 模块 2：无锁空闲节点池（`alloc_node` 与 `free_node`）—— 为什么空闲链表自己也必须防 ABA？

```cpp
// 从 free_list_ 无锁弹出一个空闲槽位下标，并填入 val
int32_t alloc_node(int val) {
    TaggedIndex old_free = free_list_.load(std::memory_order_acquire);
    while (old_free.index != -1) {
        TaggedIndex next_free{pool_[old_free.index].next, old_free.tag + 1};
        if (free_list_.compare_exchange_weak(old_free, next_free,
                                             std::memory_order_acq_rel,
                                             std::memory_order_acquire)) {
            pool_[old_free.index].value = val;
            return old_free.index;
        }
    }
    return -1; // 池已满
}

// 将弹出的槽位下标 idx 无锁压回 free_list_ 供后续复用
void free_node(int32_t idx) {
    TaggedIndex old_free = free_list_.load(std::memory_order_relaxed);
    TaggedIndex new_free;
    do {
        pool_[idx].next = old_free.index;
        new_free = {idx, old_free.tag + 1};
    } while (!free_list_.compare_exchange_weak(old_free, new_free,
                                               std::memory_order_release,
                                               std::memory_order_relaxed));
}
```

- **为什么 `free_list_` 也必须是 `std::atomic<TaggedIndex>` 而不是普通 `std::atomic<int32_t>`？**
  仔细看 `alloc_node()` 和 `free_node()`：它俩本身就是对 `free_list_` 的无锁 `pop` 和无锁 `push`！如果 `free_list_` 不带 `tag`，多个线程并发分配和归还槽位时，`free_list_` 自己就会先中 ABA 陷阱，导致同一个槽位被同时分配给两个线程（Double Allocation）！

#### 模块 3：无锁压栈 `push()` —— Release 发布语义

```cpp
bool push(int val) {
    int32_t idx = alloc_node(val);
    if (idx == -1) return false;

    TaggedIndex old_head = head_.load(std::memory_order_relaxed);
    TaggedIndex new_head;
    do {
        pool_[idx].next = old_head.index;        // 1. 让新节点的 next 指向当前观察到的栈顶
        new_head = {idx, old_head.tag + 1};      // 2. 新栈顶下标为 idx，版本号 +1
    // 3. 成功时用 memory_order_release：确保上面写的 value 和 next 对随后 pop() 的线程 100% 可见！
    //    失败时用 memory_order_relaxed：CAS 失败只需把最新的 head_ 刷进 old_head 重来，无需同步屏障
    } while (!head_.compare_exchange_weak(old_head, new_head,
                                          std::memory_order_release,
                                          std::memory_order_relaxed));
    return true;
}
```

#### 模块 4：无锁弹栈 `pop()` —— 精确防御 ABA 与“先夺权、后取值”铁律

```cpp
bool pop(int& out) {
    // 1. 用 acquire 加载栈顶：与 push() 的 release 配对，保证读 pool_[old_head.index].next 不读到脏数据
    TaggedIndex old_head = head_.load(std::memory_order_acquire);
    while (old_head.index != -1) {
        // 2. 预读下一个节点下标，并构造期望的新栈顶（版本号 +1）
        //    哪怕此刻线程被挂起，别的线程把 old_head.index 弹出又复用压回，栈顶的 tag 也已经增加了至少 2！
        TaggedIndex new_head{pool_[old_head.index].next, old_head.tag + 1};

        // 3. 发起 64 位原子 CAS：同时比对 (index == old_head.index && tag == old_head.tag)
        if (head_.compare_exchange_weak(old_head, new_head,
                                        std::memory_order_acq_rel,
                                        std::memory_order_acquire)) {
            // 4. 关键铁律：只有 CAS 返回 true 彻底夺取该节点独占权后，才允许读取/移动 value 并归还节点！
            out = pool_[old_head.index].value;
            free_node(old_head.index);
            return true;
        }
        // 若 CAS 返回 false，old_head 已被硬件自动刷新为最新栈顶 (含最新 tag)，直接进下一轮循环
    }
    return false; // 空栈
}
```

---

### 3.2 分步动手实验（每步独立执行与解读）

#### 步骤 1：创建本课实验目录并进入

**这一步干什么**：创建独立的 `~/cs-lab/con-09` 目录并进入。

```bash
mkdir -p ~/cs-lab/con-09 && cd ~/cs-lab/con-09
```

- **参数与符号逐个解释**：
  - `-p`：若父目录 `~/cs-lab` 不存在则一并创建，已存在也不报错。
  - `&&`：前一条命令成功后再执行 `cd`。

#### 步骤 2：写入完整可运行源码 `con09_lockfree_stack.cpp`

**这一步干什么**：将上述 4 个模块拼装为完整程序，并用 **4096 个槽位承载 4 线程共 200,000 次并发 `push/pop`**（平均每个槽位地址被高频复用 ~50 次，正面硬刚 ABA 场景）。

```cpp
// 文件名：con09_lockfree_stack.cpp
#include <atomic>
#include <cstdint>
#include <iostream>
#include <thread>
#include <vector>

struct TaggedIndex {
    int32_t index;
    uint32_t tag;
};

template <size_t Capacity>
class LockFreeStackABAProof {
    struct Node {
        int value{0};
        int32_t next{-1};
    };

    Node pool_[Capacity];
    std::atomic<TaggedIndex> head_{{-1, 0}};
    std::atomic<TaggedIndex> free_list_{{0, 0}};

    int32_t alloc_node(int val) {
        TaggedIndex old_free = free_list_.load(std::memory_order_acquire);
        while (old_free.index != -1) {
            TaggedIndex next_free{pool_[old_free.index].next, old_free.tag + 1};
            if (free_list_.compare_exchange_weak(old_free, next_free,
                                                 std::memory_order_acq_rel,
                                                 std::memory_order_acquire)) {
                pool_[old_free.index].value = val;
                return old_free.index;
            }
        }
        return -1;
    }

    void free_node(int32_t idx) {
        TaggedIndex old_free = free_list_.load(std::memory_order_relaxed);
        TaggedIndex new_free;
        do {
            pool_[idx].next = old_free.index;
            new_free = {idx, old_free.tag + 1};
        } while (!free_list_.compare_exchange_weak(old_free, new_free,
                                                   std::memory_order_release,
                                                   std::memory_order_relaxed));
    }

public:
    LockFreeStackABAProof() {
        static_assert(std::atomic<TaggedIndex>::is_always_lock_free,
                      "TaggedIndex must be 100% hardware lock-free!");
        for (size_t i = 0; i + 1 < Capacity; ++i) {
            pool_[i].next = static_cast<int32_t>(i + 1);
        }
        pool_[Capacity - 1].next = -1;
    }

    bool push(int val) {
        int32_t idx = alloc_node(val);
        if (idx == -1) return false;
        TaggedIndex old_head = head_.load(std::memory_order_relaxed);
        TaggedIndex new_head;
        do {
            pool_[idx].next = old_head.index;
            new_head = {idx, old_head.tag + 1};
        } while (!head_.compare_exchange_weak(old_head, new_head,
                                              std::memory_order_release,
                                              std::memory_order_relaxed));
        return true;
    }

    bool pop(int& out) {
        TaggedIndex old_head = head_.load(std::memory_order_acquire);
        while (old_head.index != -1) {
            TaggedIndex new_head{pool_[old_head.index].next, old_head.tag + 1};
            if (head_.compare_exchange_weak(old_head, new_head,
                                            std::memory_order_acq_rel,
                                            std::memory_order_acquire)) {
                out = pool_[old_head.index].value;
                free_node(old_head.index);
                return true;
            }
        }
        return false;
    }
};

int main() {
    // 池容量仅 4096，4 线程共压入 200,000 次，强制制造近 50 倍的节点下标高频复用！
    static LockFreeStackABAProof<4096> st;
    constexpr int kOps = 50000;
    std::atomic<long long> pushed_sum{0}, popped_sum{0};

    {
        std::vector<std::jthread> threads;
        threads.reserve(4);
        for (int t = 0; t < 4; ++t) {
            threads.emplace_back([&] {
                for (int i = 1; i <= kOps; ++i) {
                    while (!st.push(i)) std::this_thread::yield();
                    pushed_sum.fetch_add(i, std::memory_order_relaxed);
                    int v = 0;
                    if (st.pop(v)) {
                        popped_sum.fetch_add(v, std::memory_order_relaxed);
                    }
                }
            });
        }
    }
    int rem = 0;
    while (st.pop(rem)) popped_sum.fetch_add(rem, std::memory_order_relaxed);

    std::cout << "[LockFreeStack] is_always_lock_free = "
              << std::boolalpha << std::atomic<TaggedIndex>::is_always_lock_free << "\n";
    std::cout << "[LockFreeStack] Push 总和 = " << pushed_sum.load()
              << ", Pop 总和 = " << popped_sum.load() << " (零丢失、零 ABA!)\n";
    return 0;
}
```

#### 步骤 3：编译并运行无锁栈 ABA 压力测试

**这一步干什么**：用 `-O2` 优化编译并执行，检验高并发复用下的 `is_always_lock_free` 属性与进出栈总和守恒。

```bash
g++ -std=c++20 -O2 -pthread con09_lockfree_stack.cpp -o con09 && ./con09
```

- **参数与符号逐个解释**：
  - `-std=c++20`：启用 C++20（支持 `std::jthread` 与原子结构体特化）。
  - `-O2`：开启二级优化，把 `compare_exchange_weak` 编译为紧凑的底层硬件 `lock cmpxchgq` 循环。
  - `-pthread`：链接 POSIX 线程库。
- **预期输出**：

```text
[LockFreeStack] is_always_lock_free = true
[LockFreeStack] Push 总和 = 5000100000, Pop 总和 = 5000100000 (零丢失、零 ABA!)
```

- **输出关键字段怎么看**：
  - `is_always_lock_free = true`：证实 8 字节 `TaggedIndex` 在当前 CPU 上 100% 由单条硬件 CAS 指令直接执行，没有任何隐藏锁。
  - `Push 总和 = 5000100000, Pop 总和 = 5000100000`：4 个线程各压入 $\sum_{i=1}^{50000} i = 1250025000$，合计 $4 \times 1250025000 = 5000100000$。如果发生哪怕 1 次 ABA 链表断链，部分节点就会永久丢失或死循环，Pop 总和绝不可能精确等于 `5000100000`。

#### 步骤 4：反汇编查看底层生成的硬件 `lock cmpxchgq` 指令

**这一步干什么**：用 `objdump` 查看编译器为 `TaggedIndex` 生成的真实机器指令，亲眼验证它是单条 64 位原子比较交换指令。

```bash
objdump -d -C -M intel con09 | grep -C 3 "cmpxchg"
```

- **参数与符号逐个解释**：
  - `objdump -d`：反汇编（Disassemble）可执行文件中的机器码段。
  - `-C`：将 C++ 修饰后的符号名（Mangled Symbols）还原为人类可读的函数名（Demangle）。
  - `-M intel`：使用清爽的 Intel 汇编语法格式（目标寄存器在前，源寄存器在后）。
  - `| grep -C 3 "cmpxchg"`：通过管道筛选包含 `cmpxchg` 的指令行，并连带打印它上下各 3 行（Context）上下文。
- **预期输出（节选）**：

```text
  4013a8:   48 8b 03                mov    rax,QWORD PTR [rbx]
  4013ab:   f0 48 0f b1 35 ...      lock cmpxchg QWORD PTR [rip+...],rsi
  4013b4:   75 e2                   jne    401398 <...>
```

- **输出关键字段怎么看**：
  - `lock cmpxchg QWORD PTR ...`：`QWORD` 代表 64 位（8 字节），CPU 把 32 位 `index` 和 32 位 `tag` 打包在同一个 64 位通用寄存器（`rax` `rsi`）里一次性原子比对并替换；若失败则 `jne`（Jump if Not Equal）跳回循环头部重试。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：在 `compare_exchange_weak` 成功之前就提前 `std::move` 走节点里的数据

- **错误原因**：在 `pop()` 的 `while` 循环里，执行 `compare_exchange_weak` 之前，可能有 3 个线程同时盯上了同一个栈顶节点 `old_head`。最终只有 1 个线程的 CAS 会返回 `true`，其余 2 个都会失败重试。如果你在 CAS **之前**就写了 `out = std::move(pool_[old_head.index].value)`，那么一个 CAS 失败的线程就会把真正获胜线程的数据提前“偷走掏空”（留下一具被 move 过的空壳 `std::string` 或 `std::vector`）！

```diff
  while (old_head.index != -1) {
-     out = std::move(pool_[old_head.index].value); // ❌ 大忌！CAS 还没赢就 move，会把真正赢家的数据掏空！
      TaggedIndex new_head{pool_[old_head.index].next, old_head.tag + 1};
      if (head_.compare_exchange_weak(old_head, new_head,
                                      std::memory_order_acq_rel,
                                      std::memory_order_acquire)) {
+         out = std::move(pool_[old_head.index].value); // ✅ 铁律：只有 CAS 返回 true 夺取独占权后，才能读/移走数据！
          free_node(old_head.index);
          return true;
      }
  }
```

### 4.2 踩坑 2：在裸指针无锁栈的 `pop()` 里 CAS 一成功就立刻 `delete old_head`

- **错误原因**：很多人初学 Treiber 栈时直接写 `Node* old_head = head_.load(); while (old_head && !head_.compare_exchange_weak(old_head, old_head->next)); delete old_head;`。
  想一想：当线程 B 刚刚读完 `old_head`，正准备在 `compare_exchange_weak` 的第二个参数里解引用 `old_head->next` 时，线程 A 恰好抢先完成了 CAS 并执行了 `delete old_head`！下一纳秒线程 B 解引用 `old_head->next` 直接触发 **Use-After-Free（UAF）段错误崩溃**，而且立刻重用的堆地址还会触发 ABA！

```diff
- bool broken_pop(T& out) {
-     Node* old_head = head_.load();
-     while (old_head && !head_.compare_exchange_weak(old_head, old_head->next)) {}
-     if (!old_head) return false;
-     out = std::move(old_head->data);
-     delete old_head; // ❌ 致命错误：此时其他并发 pop 线程可能正准备解引用 old_head->next！
-     return true;
- }
+ // ✅ 正确方案 1（本课）：使用不释放底层内存的预分配池 + TaggedIndex 版本号
+ // ✅ 正确方案 2（下一课 CON-10）：动态节点必须接入 Hazard Pointers / RCU 确认无人盯着后再 delete
```

### 4.3 踩坑 3：给 16 字节 `TaggedPtr` 用 `std::atomic` 却忘了检查 `is_lock_free()` 或漏加 `-mcx16`

- **错误原因**：如果你不用 8 字节 `TaggedIndex`，而是直接定义 16 字节的 `struct alignas(16) TaggedPtr { Node* ptr; uint64_t tag; };`，在 x86-64 GCC/Clang 默认编译选项下，编译器为了兼容二十年前不支持 `cmpxchg16b` 的老古董 CPU，**不会直接生成 16 字节硬件 CAS，而是悄悄调用 `libatomic` 里的全局哈希表自旋锁**！你以为写的是高大上的无锁栈，跑起来性能比 `std::mutex` 还慢！

```diff
  struct alignas(16) TaggedPtr {
      Node* ptr;
      uint64_t tag;
  };
+ // ✅ 每次把自定义复合结构体放进 std::atomic，必须加 static_assert 或运行时检查 is_lock_free()！
+ // 若在 x86-64 下使用 16B TaggedPtr，编译命令必须显式加上 -mcx16（且链接 -latomic）
```

---

## 五、自测与面试追问

1. **面试高频必考：为什么无锁栈的 `push()` 不会发生 ABA 问题，只有 `pop()` 会？**
2. **如果 `uint32_t tag` 递增了 $2^{32}$（约 42.9 亿）次发生无符号整数回绕（Wrap-around），会不会再次触发 ABA？**
3. **为什么写一个无锁栈（Treiber Stack）只需要 1 个原子变量 `head_`，而写一个无锁队列（Michael-Scott Queue）却难上好几倍？**
---

> [!tip]- 💡 点击查看解析
> 1. 核心在于**操作是否依赖 `old_head->next` 不变**：
>    - 在 `push(new_node)` 中，我们做的是 `new_node->next = old_head; CAS(head, old_head, new_node);`。我们唯一关心的就是“在我把 `new_node` 挂上去的那一刻，栈顶是不是 `A`”。就算中途栈经历了 `A -> B -> C` 变成 `A -> D`，当前栈顶依然是合法的 `A`，把 `new_node->next` 指向 `A` 完全正确，没有任何悬空指针！
>    - 而在 `pop()` 中，我们要把栈顶从 `old_head`（`A`）改成**事先读出来的 `old_head->next`（`B`）**。它的隐含假设是“只要栈顶还是 `A`，那么 `A` 的下一个节点就一定还是当年我读到的 `B`”。一旦经历了 ABA，`A` 被重新压栈时它的后继早已变成了 `C`（而 `B` 甚至已经被销毁了），此时 CAS 放行就会把早就失效的 `B` 写成新栈顶！
> 2. 理论上存在极其微小的概率，但达成条件极其苛刻：必须在线程 T1 被挂起的短短几毫秒内，**同一个节点下标 `A` 恰好被弹出又压入了整整 $2^{32} = 4,294,967,296$ 次（或它的整数倍）**，且最后一次恰好停在同一个下标 `A` 上！
>    在现代 CPU 上，42.9 亿次 CAS 至少需要数秒到数十秒，远超常规线程时间片。如果系统对极端停顿有绝对零容忍要求，可以使用 128 位 `TaggedPtr`（64 位 `tag` 即使每秒递增 10 亿次也需要 **584 年**才回绕一次），或者使用下一课的 **Hazard Pointers**（只要 T1 盯着 `A`，`A` 根本不允许被复用，从物理上消灭回绕可能）。
> 3. 因为**栈只在单端（`head_`）操作**，无论是 `push` 还是 `pop`，都只需要一次 `CAS(&head_, ...)` 就能把状态切换瞬间完成（这叫单点线性化 Single-word Linearization）。
>    而**无锁链表队列在队尾 `push` 需要修改两个地方**：
>    1. 先把当前尾节点的 `tail->next` 从 `nullptr` 改成 `new_node`；
>    2. 再把队尾指针 `tail` 移动到 `new_node`。
>    这两步无法用一条单字 CAS 同时完成！如果线程 T1 刚做完第 1 步（挂上了 `new_node`）就被 OS 挂起了，此时 `tail` 还没挪过去；如果不做特殊处理，后续所有线程都会因为 `tail->next != nullptr` 而卡死（违反 Lock-Free 定义）。因此 Michael-Scott 无锁队列必须引入**“协同帮助机制（Helping）”**：任何线程发现 `tail->next != nullptr`，都必须先主动发一条 CAS **帮挂起的 T1 把 `tail` 往前挪一格**，然后才能干自己的活！

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 什么是 ABA 问题？请用无锁栈 `pop()` 场景把过程讲清楚。
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：ABA 问题是指某个共享变量的值从 `A` 变为 `B` 后又变回 `A`，导致执行 CAS 的线程误以为“什么都没变”而成功通过比较，但底层对象或其 `next` 指针其实已经被彻底换掉了。
> - **原理解释**：在无锁栈中，线程 1 读取栈顶 `old_head = A`，并读出 `next = A->next`（假设为 `B`），随后线程 1 被抢占挂起。期间线程 2 弹出 `A` 并释放内存，再弹出 `B`，然后 `push` 新节点——操作系统的内存分配器恰好把刚才释放的地址 `A` 重新分配给了这个新节点（其 `next` 现在指向 `C`）。线程 1 恢复后执行 `head_.compare_exchange_weak(old_head, B)`，发现 `head_` 的地址还是 `A` 于是 CAS 成功，结果把已经被弹走甚至释放的 `B` 错误地当成新栈顶，破坏整个链表结构。
> - **常见误区**：以为 ABA 只会影响“值相等的整数”；其实对指针来说危险大得多，因为即使旧节点内容变了，只要地址被分配器复用就会骗过 CAS。

### 2. [基础必答] 在无锁栈的 `pop()` 里，为什么 CAS 成功后不能立刻 `delete old_head`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：因为可能还有另一个并发执行 `pop()` 的线程正持有 `old_head` 指针，且正准备解引用 `old_head->next`；立刻 `delete` 会造成严重的悬空指针访问（Use-After-Free）。
> - **原理解释**：虽然线程 1 的 CAS 赢了，说明它取得了摘除 `old_head` 的所有权，但线程 2 可能在线程 1 赢之前就已经执行完了 `Node* old = head_.load()`，只是还没来得及读 `old->next`。没有外部保护机制（如引用计数、Hazard Pointers 或 RCU/EBR）的情况下，无锁数据结构是不能随意释放被摘除节点的。
> - **常见误区**：以为“只要 `pop()` 成功摘除了节点，我就独占了它，直接 `delete` 肯定安全”；这忽略了其他线程在摘除前已经读到了同一节点指针。

### 3. [易混辨析] 带标签指针（Tagged Pointer）为什么能缓解 ABA 问题？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：它把“节点指针 + 单调递增的版本号（tag）”打包成一个整体一起做 CAS，即使地址 `A` 被释放后重用，版本号已经变成 `A+1` 或 `A+2`，旧线程手里的 `(A, v0)` 就会 CAS 失败。
> - **原理解释**：只要版本号位宽足够大（例如在 x86-64 下利用指针高 16 位未用空间或双字宽原子操作），在一次并发窗口内几乎不可能回绕到完全相同的 `(ptr, tag)` 组合。需要注意：Tagged Pointer 解决的是 **ABA 误判**，它本身**不解决**“另一个线程正在读取 `old_head->next` 时节点被 `delete`”的内存安全回收问题，通常仍需配合内存回收机制或节点池。
> - **常见误区**：以为用了 16 字节双字结构体放进 `std::atomic<TaggedPtr>` 就一定是硬件无锁的；必须用 `is_lock_free()` 确认目标平台支持双字 CAS（如 x86-64 的 `cmpxchg16b`）且编译器开启对应选项。

### 4. [易混辨析] 无锁（Lock-Free）程序一定比加锁程序更快吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：不一定。高竞争下大量线程对同一个原子变量反复 CAS 失败重试，往往比直接让互斥锁把线程挂起还要慢。
> - **原理解释**：无锁的核心优势在于**进度保证**（不会因为单个线程被操作系统抢占而拖死全体）以及低竞争下的极低延迟，而不是绝对吞吐量碾压。在高并发写同一个 `head_` 的场景下，几十个核心反复抢同一条缓存行并重试 CAS 会产生剧烈的总线流量和 CPU 空转。工程上一定要用真实并发负载做基准测试对比 `std::mutex` 与无锁方案。
> - **常见误区**：为了简历好看把所有简单队列都手写成无锁版本，既引入内存回收 bug，实测吞吐还不如细粒度锁或批量加锁。

### 5. [机制追问] `std::shared_ptr` 能直接用来安全实现无锁栈吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：不能盲目以为 `std::atomic<std::shared_ptr<Node>>`（C++20，`<memory>`）在所有标准库里都是真无锁的；很多实现底层依然使用了内部自旋锁或互斥量。
> - **原理解释**：虽然 C++20 引入了 `std::atomic<std::shared_ptr<T>>`（替代 C++11 易误用的自由函数 `std::atomic_load` `std::atomic_compare_exchange_weak`）来简化指针与引用计数的并发替换，但标准并**不强制**它必须 lock-free。写代码前应检查 `is_lock_free()`，在需要确定性无锁且极致性能的场景仍需专门的回收协议（如 Hazard Pointers 或 EBR）。
> - **常见误区**：把普通的 `std::shared_ptr<Node>` 当成线程安全对象去并发赋值和读写指针本身；标准只保证其**控制块引用计数**是线程安全的，并发读写同一个 `shared_ptr` 实例必须加锁或用原子包装。

## 六、本课通关打卡

- [ ] 能向面试官清晰画出 `pop()` 触发 ABA 的 5 步时序图，并解释为什么 `push()` 天然不受 ABA 影响。
- [ ] 能默写出 8 字节紧凑 `TaggedIndex` 的定义与 `static_assert(std::atomic<TaggedIndex>::is_always_lock_free)`，并讲清为何 `free_list_` 自己也必须带 `tag`。
- [ ] 已在本地按步骤 1~4 编译运行 `con09` 并用 `objdump` 查验了底层的 `lock cmpxchg` 64 位硬件原子指令。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-08_细粒度双锁虚节点线程安全队列设计]]
- **下一课**：[[CON-10_Hazard_Pointers风险指针与无锁内存回收]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

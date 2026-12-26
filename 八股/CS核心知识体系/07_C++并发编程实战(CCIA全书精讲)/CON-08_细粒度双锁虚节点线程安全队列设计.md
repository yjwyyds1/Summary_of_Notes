---
id: CON-08
title: 细粒度双锁虚节点线程安全队列设计
aliases:
  - CON-08
  - 细粒度双锁队列
  - 虚节点线程安全队列
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.6.2.3 A thread-safe queue with fine-grained locking and waiting"
prerequisites:
  - "[[CON-04_condition_variable防虚假唤醒与阻塞队列]]"
  - "[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - fine-grained-locking
  - dummy-node
  - concurrent-queue
  - ccia
---

# CON-08：细粒度双锁虚节点线程安全队列设计

> [!abstract] 🧭 本课定位
> 学完本课，你能彻底拆掉阻塞队列的单把全局大锁，用“虚节点（Dummy Node）+ 头尾双锁 + 锁外分配与锁外析构”实现生产者和消费者真正并行的工业级线程安全队列。
> - **上一课**：[[CON-07_六大内存序与Happens-Before同步图解]] ｜ **下一课**：[[CON-09_无锁栈Lock-Free与ABA问题拆解]]
> - **跨学科联动**：[[CON-04_condition_variable防虚假唤醒与阻塞队列]] · [[CON-11_Cache伪共享对齐与并发性能剖析]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在 [[CON-04_condition_variable防虚假唤醒与阻塞队列]] 中，我们用一把 `std::mutex` 保护整个 `std::queue<T>`。
这种单锁设计写起来极简，但在高并发场景下有一个致命瓶颈：**生产者往队尾放数据（`push`）和消费者从队头取数据（`pop`）明明操作的是队列的两端，却被迫排队争抢同一把锁！**

既然一个改队头 `head`、一个改队尾 `tail`，能不能直接把一把锁拆成 `head_mutex` 和 `tail_mutex` 两把锁？
如果你在普通单链表上直接拆双锁，会在**“0 个或 1 个元素”**的边界条件下当场撞车崩溃：

1. **单元素队列的读写撞车**：当队列里只有 1 个节点 `N` 时，`head` 和 `tail` 指向同一个节点 `N`。此时生产者锁住 `tail_mutex` 修改 `N->next`，消费者锁住 `head_mutex` 摘走并 `delete N`——两个线程持有不同的锁，却并发读写同一块内存，瞬间触发数据竞争（Data Race）与 Use-After-Free！
2. **空队列的双端互锁**：当队列为空（`head == tail == nullptr`）时，`push` 不仅要改 `tail`，还必须把 `head` 从 `nullptr` 改成新节点；这意味着 `push` 和 `pop` 都必须同时锁住 `head_mutex` 和 `tail_mutex`，双锁瞬间退化回单锁，稍有不慎还会引发 AB-BA 死锁。

**破局的核心思路：引入“虚节点（Dummy Node）” + “数据与节点分离（`shared_ptr<T>`）”**
- 我们在队列构造时，预先在队尾放一个**不存任何数据的空壳哨兵节点（Dummy Node）**。
- 每次 `push(x)` 时，先把数据填进当前的队尾虚节点（让旧虚节点“转正”为数据节点），再把一个提前分配好的新虚节点挂到后面作为新的 `tail`。
- 如此一来，**只要队列里有 $\ge 1$ 个真实数据，`head` 指向队头数据节点，而 `tail` 永远指向队尾那个空壳虚节点**——两者在物理内存上被彻底隔开，`push` 和 `pop` 就能 100% 并行不悖！

> [!summary] ⚡ 核心结论
> 1. **虚节点物理隔离 `head` 与 `tail`**：空队列时 `head.get() == get_tail()` 指向同一个 Dummy 节点；非空时 `push` 只改队尾虚节点、`pop` 只摘队头数据节点，读写完全并行。
> 2. **锁外分配 + 锁外析构**：`push` 在加锁前完成 `make_shared<T>` 和新虚节点分配；`pop` 把旧队头 `unique_ptr<node>` 移到锁外销毁，临界区仅剩几条 `noexcept` 指针赋值。
> 3. **单向锁序防死锁**：`push` 全程只锁 `tail_mutex`；`pop` 严格遵守 **`head_mutex` → `tail_mutex`**（仅在 `get_tail()` 瞬间读取尾指针），从结构上根除死锁。
> 4. **工程加固双保险**：两把锁必须加 `alignas(64)` 消除缓存伪共享；析构函数必须手写 `while` 迭代释放链表，防止队列积压百万节点时 `unique_ptr` 默认递归析构爆栈。

---

## 二、核心原理分步讲透

### 2.1 虚节点链表的状态演进（为什么永远不会撞车？）

我们先看队列从“初始空状态”到“插入 1 个元素”时，内存里的指针究竟发生了什么变化：

```mermaid
flowchart TD
    subgraph S1["状态 A: 初始空队列 (head.get() == tail)"]
        H1["head_ / tail_"] --> D0["Dummy 0 (data=null, next=null)"]
    end

    subgraph S2["状态 B: push(10) 后 (读写物理分离!)"]
        H2["head_ (消费者 pop 只动这里)"] --> N1["原 Dummy 0 转正 (data->10)"]
        N1 -->|"next"| D1["新 Dummy 1 (data=null, next=null)"]
        T2["tail_ (生产者 push 只动这里)"] --> D1
    end
```

为什么引入 Dummy 节点后，哪怕队列里只有 1 个元素（如状态 B），`push(99)` 和 `pop()` 同时进来也绝对不会冲突？
我们把这两个线程在同一纳秒的交错动作拆开推演：

| 时间步 | 消费者 C（持有 `head_mutex_`） | 生产者 P（持有 `tail_mutex_`） | 内存访问是否冲突？ |
| :--- | :--- | :--- | :--- |
| **第 1 步** | 调用 `get_tail()` 短暂读到 `D1`，发现 `head_(D0) != D1`，确认队列非空 | 在锁外分配好新数据 `99` 和新虚节点 `D2` | **无冲突**：P 尚未触碰共享链表 |
| **第 2 步** | 摘走队头 `D0`，把 `head_` 推进到 `D0->next`（即 `D1`） | 锁住 `tail_mutex_`，修改 `D1->data = 99` 并令 `D1->next = D2` | **零冲突！** C 读的是 `D0->next`，P 写的是 `D1->data` 和 `D1->next` |
| **第 3 步** | 解锁 `head_mutex_`，在锁外销毁 `D0` 并返回数据 `10` | 更新 `tail_ = D2`，解锁 `tail_mutex_` | **完美收敛**：队列平滑变为 `head_(D1:99) -> tail_(D2:Dummy)` |

### 2.2 为什么 `get_tail()` 释放锁后，消费者的非空判断依然 100% 有效？

很多同学看代码时会问：消费者在 `if (head_.get() == get_tail())` 中，`get_tail()` 只是短暂锁了一下 `tail_mutex_` 就立刻释放了；释放之后如果生产者立刻改了 `tail_`，消费者的判断会不会失效？

答案是**绝对不会失效**，原因有三条铁律：
1. **队头被死死钉住**：消费者在调用 `get_tail()` 前后，全程一直握着 `head_mutex_`，全系统没有任何其他线程能移动 `head_`。
2. **队尾只进不退（单调性）**：一旦 `get_tail()` 返回时的值不等于 `head_.get()`（说明队列此刻非空），随后哪怕有 100 个生产者并发 `push`，也只会让 `tail_` 往后走得更远，**绝不可能让非空队列倒退回空队列**。
3. **Happens-Before 内存可见性**：生产者 `push` 先写 `old_dummy->data` 和 `old_dummy->next`，最后才解锁 `tail_mutex_`（Release 语义）；消费者 `get_tail()` 加锁 `tail_mutex_`（Acquire 语义）读到新的 `tail_` 时，C++ 内存模型保证此前生产者对 `head_->data` 和 `head_->next` 的写入对消费者 **100% 可见**！

### 2.3 双锁并发 `push()` 与 `wait_and_pop()` 完整交互流

```mermaid
flowchart TD
    subgraph Push["生产者 push(val) — 全程仅锁 tail_mutex_"]
        P1["1. 锁外分配 new_data 与新虚节点 p"] --> P2["2. 加锁 tail_mutex_"]
        P2 --> P3["3. 旧虚节点填入 new_data 并挂接 p"]
        P3 --> P4["4. tail_ = p.get(), 解锁 tail_mutex_"]
        P4 --> P5["5. data_cond_.notify_one()"]
    end

    subgraph Pop["消费者 wait_and_pop() — 主锁 head_mutex_"]
        C1["1. 加锁 head_mutex_"] --> C2["2. cv.wait 判非空: head_.get() != get_tail()"]
        C2 --> C3["3. 摘下 old_head = move(head_)"]
        C3 --> C4["4. head_ = move(old_head->next), 提前解锁"]
        C4 --> C5["5. 锁外自动析构 old_head, 返回 data"]
    end
```

### 2.4 三种并发队列架构横向对比

| 队列架构 | 读写并发度 | 临界区耗时与异常安全 | 内存分配特征 | 核心适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **单锁阻塞队列（CON-04）** | 低（读写互斥串行） | 锁内拷贝 扩容，临界区较长 | 低（底层 `std::deque` 块分配） | 中低并发、代码要求极简的业务 |
| **细粒度双锁虚节点队列（本课）** | **高（生产与消费并行）** | **极高（分配 析构全在锁外，锁内仅指针赋值）** | 中（每元素 1 次 `node` 分配） | **高并发 MPMC 线程池、日志与消息总线** |
| **无锁队列（Michael-Scott 环形）** | 极高（无内核态阻塞） | 极高（依赖 CAS 与帮助推进机制） | 需配合 SMR 安全内存回收（CON-10） | 超低延迟高频交易撮合、硬实时音视频流 |

> [!note]- 🔎 进阶拓展：`wait_for_data()` 关联 `head_mutex_` 会有条件变量唤醒丢失吗？
> 在 CCIA 原书实现中，`data_cond_.wait(head_lock, ...)` 关联的是 `head_mutex_`，而生产者 `push()` 修改 `tail_` 时锁的却是 `tail_mutex_`。
> 这在极端时序下存在一个微小的理论窗口：
> - 消费者 C 在 `wait` 谓词中调用 `get_tail()` 发现队列为空，释放了 `tail_mutex_`，但**还没来得及执行内核睡眠挂起**；
> - 此时生产者 P 抢到 `tail_mutex_` 火速完成 `push()` 并调用了 `data_cond_.notify_one()`；
> - 随后消费者 C 才真正进入 `wait` 睡眠，导致这次 `notify_one()` 落空。
>
> **生产环境如何 100% 堵死这个窗口？**
> - **方案 A（最简兜底）**：消费者不用无限等待的 `wait()`，改用 `wait_for(head_lock, 1ms, ...)` 带超时重检。
> - **方案 B（精确加锁通知）**：生产者在 `tail_mutex_` 锁内判断这次 `push` 是否是**“让队列从空变成非空”**（或消费者在等待时置一个原子标记 `waiting_consumers_`）；若是，则在释放 `tail_mutex_` 后短暂获取一次 `head_mutex_` 再调用 `notify_one()`，即可在不影响常规热路径并发度的前提下 100% 根除唤醒丢失。

---

## 本章用到的头文件、库接口与命令参数

> [!note] 通用互斥锁、条件变量与容器用法见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]，编译与 TSan 参数见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `std::unique_ptr<node>` 与迭代析构

独占单向链表后继节点所有权；锁外预分配新虚节点，弹出后移至锁外销毁：

```cpp
// ~Queue() 中必须手写迭代释放，避免默认递归析构爆 8MB 线程栈
while (head_) {
    head_ = std::move(head_->next);
}
```

- 头文件：`<memory>`（`std::unique_ptr` C++11，`std::make_unique` C++14）。
- 配套 `std::shared_ptr<T>` `std::make_shared<T>`：存节点数据指针（虚节点为空无需默认构造 `T`），锁外分配并在 `pop` 时零异常移出返回值。

### 双锁 `alignas(64)` 与锁序铁律

让头尾两把 `std::mutex` 各自独占一条 64B 缓存行，消除高频并发加解锁引发的 MESI 伪共享乒乓（Apple Silicon 缓存行 128B，可用 `alignas(128)`）：

```cpp
alignas(64) std::mutex head_mutex_;
alignas(64) std::mutex tail_mutex_;
```

- 头文件：`<mutex>`（C++11，C++17 支持 `std::lock_guard` CTAD），`alignas` 为 C++11 关键字。
- 锁序铁律：`push` 只锁 `tail_mutex_`；`pop` 严格按 `head_mutex_` 再 `tail_mutex_` 加锁，**绝不能**在锁 `head_mutex_` 前先调用 `get_tail()`。
- `std::condition_variable`（`<condition_variable>`）：关联 `head_mutex_` 阻塞等待 `head_.get() != get_tail()`；`push` 解锁 `tail_mutex_` 后调 `notify_one()`。双锁分离在极端时序下存在唤醒丢失窗口，工程可用 `wait_for` 兜底或在空转非空时短暂持头锁通知。

### 本章编译与 TSan 命令

```bash
mkdir -p ~/cs-lab/con-08 && cd ~/cs-lab/con-08
g++ -std=c++20 -O2 -pthread con08_fine_queue.cpp -o con08 && ./con08
g++ -std=c++20 -O1 -g -fsanitize=thread -pthread con08_fine_queue.cpp -o con08_tsan && ./con08_tsan
```

- `-std=c++20` 启用 `std::jthread`（C++17 需改用 `std::thread` 并手动 `join()`）；`-fsanitize=thread` 在 Linux macOS 上验真零数据竞争与零死锁锁序逆转。
- 其余 `std::atomic<T>::fetch_add` `load`（`relaxed` 计数）、`std::vector::reserve` `emplace_back`、`std::cout` 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 三、动手实践：分步拆解与可运行实验

本课是一个**完整的工业级并发数据结构项目**。我们先按功能模块将它拆成 **4 个核心代码片段**逐个讲透“为什么这么写、不这么写会怎样”，然后再分步建目录、编译运行并用 ThreadSanitizer 做竞态验真。

### 3.1 核心模块逐段拆解

#### 模块 1：节点定义、缓存行对齐与防爆栈构造 析构

```cpp
struct node {
    std::shared_ptr<T> data;      // 存智能指针而非 T 本体：虚节点无需默认构造 T，且支持锁外分配
    std::unique_ptr<node> next;   // 独占后继节点所有权，形成单向所有权链
};

alignas(64) std::mutex head_mutex_; // 64B 缓存行对齐：防止消费者锁与生产者锁落入同一 Cache Line 伪共享
std::unique_ptr<node> head_;
alignas(64) std::mutex tail_mutex_;
node* tail_;                        // 裸指针观察者：指向队尾虚节点（所有权归前驱 next 或 head_）
std::condition_variable data_cond_;

// 构造时预置 1 个空壳虚节点，保证 head_ 和 tail_ 在整个生命周期内永不为 nullptr！
FineGrainedQueue() : head_(std::make_unique<node>()), tail_(head_.get()) {}

// 工业级防爆栈析构：手写 while 迭代摘除队头，严禁依赖 unique_ptr 默认递归析构！
~FineGrainedQueue() {
    while (head_) {
        head_ = std::move(head_->next);
    }
}
```

- **为什么 `~FineGrainedQueue()` 必须手写 `while` 循环？**
  如果不写这个析构函数，当队列里积压了 100 万个未消费节点时，销毁 `head_` 会触发 `~unique_ptr -> ~node -> next.~unique_ptr` 的 **100 万层递归函数调用**，直接撑爆 Linux 默认 8MB 线程栈引发 `Segmentation fault`！用 `head_ = std::move(head_->next)` 循环迭代每次都在栈顶原地释放旧节点，栈空间复杂度严格为 $O(1)$。

#### 模块 2：生产者 `push()` —— 锁外分配与虚节点“转正”

```cpp
void push(T new_value) {
    // 1. 锁外完成堆内存分配与 T 的移动构造（耗时且可能抛 bad_alloc，绝不放进锁内！）
    auto new_data = std::make_shared<T>(std::move(new_value));
    auto p = std::make_unique<node>(); // 提前分配好下一任空壳虚节点
    {
        // 2. 仅锁 tail_mutex_，临界区内只剩 4 条 noexcept 指针操作，耗时仅几纳秒
        std::lock_guard<std::mutex> tail_lock(tail_mutex_);
        tail_->data = std::move(new_data); // 旧虚节点“转正”，装入真实数据
        node* const new_tail = p.get();
        tail_->next = std::move(p);        // 挂上新虚节点
        tail_ = new_tail;                  // tail_ 指针挪到新虚节点上
    } // 3. 先退出作用域释放 tail_mutex_，再调用 notify_one，避免唤醒的消费者一醒来就撞在未释放的锁上
    data_cond_.notify_one();
}
```

- **为什么这能保证强异常安全（Strong Exception Guarantee）？**
  只有前两行 `make_shared` 和 `make_unique` 可能抛出内存不足异常，而此时**根本还没加锁，也没修改任何队列状态**；一旦进入 `tail_lock` 临界区，剩下的全部是 `noexcept` 的指针转移操作，绝不可能在改了一半链表时抛异常导致队列损坏。

#### 模块 3：辅助私有函数 —— 严格单向锁序与 `unique_lock` 所有权转移

```cpp
// 必须在已持有 head_mutex_ 的前提下调用！锁序永远是 head_mutex_ -> tail_mutex_
node* get_tail() {
    std::lock_guard<std::mutex> tail_lock(tail_mutex_);
    return tail_;
}

std::unique_ptr<node> pop_head() {
    auto old_head = std::move(head_);
    head_ = std::move(old_head->next); // head_ 前移一格
    return old_head;
}

std::unique_lock<std::mutex> wait_for_data() {
    std::unique_lock<std::mutex> head_lock(head_mutex_);
    data_cond_.wait(head_lock, [&] { return head_.get() != get_tail(); });
    return head_lock; // 将已加锁的 unique_lock 按移动语义返回给调用方，保持锁不断开！
}
```

- **为什么 `wait_for_data()` 要把 `head_lock` 返回出来？**
  因为当 `data_cond_.wait` 确认队列非空返回时，`head_lock` 正处于持有 `head_mutex_` 的状态；如果在这里解锁再重新加锁，中间一瞬间别的消费者就会把这唯一的元素抢走！把 `unique_lock` 移动返回给 `wait_and_pop()`，就能在**同一把锁的保护周期内**紧接着调用 `pop_head()` 安全摘走节点。

#### 模块 4：消费者 `wait_and_pop()` 与 `try_pop()` —— 锁外销毁旧节点

```cpp
std::shared_ptr<T> wait_and_pop() {
    auto head_lock = wait_for_data();
    auto old_head = pop_head();
    head_lock.unlock();      // 关键优化：摘下节点后立刻手动解锁！
    return old_head->data;   // 函数返回时 old_head 离开作用域，在锁外调用 free() 释放节点内存
}

std::shared_ptr<T> try_pop() {
    std::unique_ptr<node> old_head; // 声明在锁作用域外部！
    {
        std::lock_guard<std::mutex> head_lock(head_mutex_);
        if (head_.get() == get_tail()) return nullptr;
        old_head = pop_head();
    } // 离开花括号先释放 head_mutex_，随后在锁外析构 old_head
    return old_head->data;
}
```

---

### 3.2 分步动手实验（每步独立执行与解读）

#### 步骤 1：创建本课实验目录并进入

**这一步干什么**：在本地用户主目录下创建独立的 `~/cs-lab/con-08` 实验目录并切换过去。

```bash
mkdir -p ~/cs-lab/con-08 && cd ~/cs-lab/con-08
```

- **参数与符号逐个解释**：
  - `mkdir -p ~/cs-lab/con-08`：`-p`（parents）表示如果父目录 `~/cs-lab` 不存在则自动递归创建，且若目标目录已存在也不报错。
  - `&&`：逻辑与连接符，只有前一条 `mkdir` 成功（退出码为 0）时，才执行后面的 `cd` 切换目录。

#### 步骤 2：写入完整可运行源码 `con08_fine_queue.cpp`

**这一步干什么**：把上面 4 个核心模块与多线程压测 `main()` 拼装为完整的 `con08_fine_queue.cpp` 源文件。

```cpp
// 文件名：con08_fine_queue.cpp
#include <atomic>
#include <condition_variable>
#include <iostream>
#include <memory>
#include <mutex>
#include <thread>
#include <vector>

template <typename T>
class FineGrainedQueue {
    struct node {
        std::shared_ptr<T> data;
        std::unique_ptr<node> next;
    };

    alignas(64) std::mutex head_mutex_;
    std::unique_ptr<node> head_;
    alignas(64) std::mutex tail_mutex_;
    node* tail_;
    std::condition_variable data_cond_;

    node* get_tail() {
        std::lock_guard<std::mutex> tail_lock(tail_mutex_);
        return tail_;
    }

    std::unique_ptr<node> pop_head() {
        auto old_head = std::move(head_);
        head_ = std::move(old_head->next);
        return old_head;
    }

    std::unique_lock<std::mutex> wait_for_data() {
        std::unique_lock<std::mutex> head_lock(head_mutex_);
        data_cond_.wait(head_lock, [&] { return head_.get() != get_tail(); });
        return head_lock;
    }

public:
    FineGrainedQueue() : head_(std::make_unique<node>()), tail_(head_.get()) {}
    FineGrainedQueue(const FineGrainedQueue&) = delete;
    FineGrainedQueue& operator=(const FineGrainedQueue&) = delete;

    ~FineGrainedQueue() {
        while (head_) {
            head_ = std::move(head_->next);
        }
    }

    void push(T new_value) {
        auto new_data = std::make_shared<T>(std::move(new_value));
        auto p = std::make_unique<node>();
        {
            std::lock_guard<std::mutex> tail_lock(tail_mutex_);
            tail_->data = std::move(new_data);
            node* const new_tail = p.get();
            tail_->next = std::move(p);
            tail_ = new_tail;
        }
        data_cond_.notify_one();
    }

    std::shared_ptr<T> wait_and_pop() {
        auto head_lock = wait_for_data();
        auto old_head = pop_head();
        head_lock.unlock();
        return old_head->data;
    }

    std::shared_ptr<T> try_pop() {
        std::unique_ptr<node> old_head;
        {
            std::lock_guard<std::mutex> head_lock(head_mutex_);
            if (head_.get() == get_tail()) return nullptr;
            old_head = pop_head();
        }
        return old_head->data;
    }
};

int main() {
    FineGrainedQueue<int> q;
    constexpr int kPerProducer = 25000;
    constexpr int kProducers = 2;
    constexpr int kTotal = kPerProducer * kProducers; // 总计 50000 个整数 [1..50000]
    std::atomic<long long> sum{0};
    std::atomic<int> consumed{0};

    {
        std::vector<std::jthread> threads;
        threads.reserve(4);
        // 2 个并发生产者：分别压入 [1..25000] 和 [25001..50000]
        for (int p = 0; p < kProducers; ++p) {
            threads.emplace_back([&, p] {
                for (int i = 1; i <= kPerProducer; ++i) {
                    q.push(p * kPerProducer + i);
                }
            });
        }
        // 2 个并发消费者：通过原子计数器认领 50000 次出队任务并累加
        for (int c = 0; c < 2; ++c) {
            threads.emplace_back([&] {
                while (consumed.fetch_add(1, std::memory_order_relaxed) < kTotal) {
                    auto ptr = q.wait_and_pop();
                    sum.fetch_add(*ptr, std::memory_order_relaxed);
                }
            });
        }
    } // 离开作用域自动 join 4 个 jthread

    long long expected = 1LL * kTotal * (kTotal + 1) / 2;
    std::cout << "[FineGrainedQueue] 2 生产 + 2 消费合计 = " << sum.load()
              << " (数学预期 = " << expected << ")\n";
    return 0;
}
```

#### 步骤 3：使用 C++20 标准编译程序

**这一步干什么**：将 `con08_fine_queue.cpp` 编译为开启 `-O2` 优化的可执行文件 `con08`。

```bash
g++ -std=c++20 -O2 -pthread con08_fine_queue.cpp -o con08
```

- **参数与符号逐个解释**：
  - `-std=c++20`：启用 C++20 标准（代码中使用了 C++20 的 `std::jthread` 自动汇合线程）。
  - `-O2`：开启二级编译优化，让编译器充分内联智能指针操作与指令重排，检验高并发下的真实稳定性。
  - `-pthread`：在编译与链接阶段同时引入 POSIX 线程库（Linux 下使用 `std::thread` `std::jthread` 必加）。
  - `-o con08`：指定输出的二进制可执行文件名为 `con08`。
- **预期输出**：编译成功时终端无任何报错或警告输出，当前目录下生成 `con08`。

#### 步骤 4：运行压测程序并核对数学守恒结果

**这一步干什么**：运行编译好的 `con08`，验证 2 个生产者与 2 个消费者在双锁并发下是否零丢失、零重复。

```bash
./con08
```

- **预期输出**：

```text
[FineGrainedQueue] 2 生产 + 2 消费合计 = 1250025000 (数学预期 = 1250025000)
```

- **输出关键字段怎么看**：
  - `2 生产 + 2 消费合计 = 1250025000`：根据高斯求和公式 $\sum_{i=1}^{50000} i = \frac{50000 \times 50001}{2} = 1250025000$，只要少消费 1 个元素、重复消费 1 个元素或指针交错损坏，累加和就会对不上或直接段错误崩溃。两者精确相等证明双锁并发逻辑完全正确。

#### 步骤 5：开启 ThreadSanitizer (TSan) 进行零数据竞争验真

**这一步干什么**：用编译器内置的线程消毒器（ThreadSanitizer）重新编译并运行，从指令级检测是否存在任何隐蔽的数据竞争（Data Race）或死锁锁序逆转。

```bash
g++ -std=c++20 -O1 -g -fsanitize=thread -pthread con08_fine_queue.cpp -o con08_tsan && ./con08_tsan
```

- **参数与符号逐个解释**：
  - `-O1 -g`：TSan 官方推荐搭配 `-O1` 优化与 `-g` 调试符号表，既保持较高运行速度，又能在发现竞争时精准打印出源码文件名和行号。
  - `-fsanitize=thread`：开启 ThreadSanitizer 运行时插桩，监控每一次内存读写与加解锁的 Happens-Before 关系。
- **预期输出**：依然干净输出 `[FineGrainedQueue] 2 生产 + 2 消费合计 = 1250025000`，且**没有任何 `WARNING: ThreadSanitizer: data race` 报错**，证明 `push` 与 `wait_and_pop` 并发读写完全符合 C++ 内存模型。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：在 `try_pop()` 中把 `get_tail()` 放在加锁 `head_mutex_` 之前

- **错误原因**：如果在还没锁住 `head_mutex_` 时就先调用 `node* old_tail = get_tail()`，在你等待获取 `head_mutex_` 的几微秒内，其他消费者可能已经连续弹出了好几个节点，甚至把 `head_` 推进到了 `old_tail` 的**后面**（此时 `old_tail` 早已在锁外被 `delete` 销毁，甚至地址被新节点复用）。等你拿到锁再做 `head_.get() == old_tail` 判空时，判空条件彻底失效，接下来 `pop_head()` 会把队尾最后的虚节点也当成数据节点强行摘掉，直接解引用空指针崩溃！

```diff
  std::shared_ptr<T> try_pop() {
      std::unique_ptr<node> old_head;
      {
-         node* const old_tail = get_tail();            // ❌ 致命错误：未持 head_mutex_ 就先读 tail_！
-         std::lock_guard<std::mutex> lk(head_mutex_);
-         if (head_.get() == old_tail) return nullptr;
+         std::lock_guard<std::mutex> lk(head_mutex_);  // ✅ 必须先锁 head_mutex_ 钉死队头，再调 get_tail()
+         if (head_.get() == get_tail()) return nullptr;
          old_head = pop_head();
      }
      return old_head->data;
  }
```

### 4.2 踩坑 2：在 `tail_mutex_` 锁内分配内存，或在 `head_mutex_` 锁内析构旧节点

- **错误原因**：操作系统堆内存分配（`malloc` `new`）和释放（`free` `delete`）自身内部也有全局或线程缓存锁，且可能触发页表映射或用户对象复杂构造 析构，耗时动辄数百纳秒甚至微秒级。把它们放进锁内会让细粒度锁退化成慢速锁，而且锁内 `new` 一旦抛出 `std::bad_alloc` 还会威胁异常安全性。

```diff
  void push(T new_value) {
+     auto new_data = std::make_shared<T>(std::move(new_value)); // ✅ 1. 锁外完成所有堆分配与对象构造
+     auto p = std::make_unique<node>();
      std::lock_guard<std::mutex> tail_lock(tail_mutex_);
-     tail_->data = std::make_shared<T>(std::move(new_value));   // ❌ 锁内堆分配，拉长临界区！
-     auto p = std::make_unique<node>();
+     tail_->data = std::move(new_data);                         // ✅ 2. 锁内仅留 4 条 noexcept 指针赋值
      node* const new_tail = p.get();
      tail_->next = std::move(p);
      tail_ = new_tail;
  }
```

### 4.3 踩坑 3：直接依赖编译器默认析构函数销毁 `std::unique_ptr<node> head_`

- **错误原因**：单链表若用 `std::unique_ptr<node> next` 管理后继节点，默认析构函数会沿 `next` 链深度递归调用析构。当消费者停摆、队列积压数十万以上节点时，队列对象销毁瞬间就会发生栈溢出（Stack Overflow）。

```diff
- ~FineGrainedQueue() = default; // ❌ 链表过长时递归调用 ~node() 导致 Stack Overflow 崩溃！
+ ~FineGrainedQueue() {          // ✅ 手写 while 迭代转移所有权，O(1) 栈空间安全释放百万节点
+     while (head_) {
+         head_ = std::move(head_->next);
+     }
+ }
```

---

## 五、自测与面试追问

1. **为什么 `node` 结构体里要存 `std::shared_ptr<T> data`，而不是直接存值类型 `T data`（或 `std::optional<T>`）？**
2. **既然 `pop` 里既要拿 `head_mutex_` 又要在 `get_tail()` 里拿 `tail_mutex_`，为什么它绝不会和 `push` 发生死锁？**
3. **为什么我们在 `head_mutex_` 和 `tail_mutex_` 声明前都加上了 `alignas(64)`？如果去掉会怎样？**
---

> [!tip]- 💡 点击查看解析
> 1. 有三个工程原因：
>    1. **虚节点无需构造 `T`**：队列构造和每次 `push` 都要创建空壳虚节点，存 `shared_ptr<T>` 只需默认初始化为空指针，不要求业务类型 `T` 具备默认构造函数，也没有白白构造哑元对象的开销。
>    2. **锁外分配，锁内零拷贝**：`push` 可以在加 `tail_mutex_` 之前先调 `make_shared<T>` 完成堆分配和拷贝 移动；进锁后只需移交智能指针控制块，临界区与 `T` 的大小和构造复杂度完全解耦。
>    3. **避免 `pop` 返回时的二次拷贝与异常陷阱**：`wait_and_pop()` 直接按值返回 `shared_ptr<T>` 不会抛异常，完美规避了“弹出元素后再拷贝返回时抛异常导致数据永久丢失”的老问题。
> 2. 死锁（AB-BA）的必要条件是存在**循环等待锁序**（一个线程先锁 A 再锁 B，另一个线程先锁 B 再锁 A）。
>    在本设计中：
>    - 生产者 `push()` 全程**只获取 1 把锁**（`tail_mutex_`），从不触碰 `head_mutex_`；
>    - 消费者 `pop()` 严格按照 **`head_mutex_` → `tail_mutex_`** 的固定单向顺序加锁。
>    全系统不存在任何“持有 `tail_mutex_` 的同时去申请 `head_mutex_`”的代码路径，因此在图论上不可能形成环路，从根源上 100% 免疫死锁。
> 3. 如果不加 `alignas(64)`，`head_mutex_`、`head_`、`tail_mutex_`、`tail_` 紧挨着存放在同一个 `FineGrainedQueue` 对象里，总大小只有约 96 字节，极易落在同一条 **64 字节（或 128 字节）CPU Cache Line** 上。
>    当核心 0 上的消费者高频加解锁 `head_mutex_`，而核心 1 上的生产者高频加解锁 `tail_mutex_` 时，虽然它们逻辑上是两把完全独立的锁，但底层 CPU 的 MESI 缓存一致性协议会以整条 Cache Line 为单位不断使对方的 L1 缓存失效（**伪共享 False Sharing**），导致双锁并行吞吐量断崖式下跌！加上 `alignas(64)` 后，头尾两个热区各自独占一条缓存行，多核并行威力才能真正释放（详见 [[CON-11_Cache伪共享对齐与并发性能剖析]]）。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 细粒度双锁队列为什么要多维护一个“虚节点（Dummy Node）”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：虚节点把队列的“头端”和“尾端”在结构上彻底解耦，让 `push()` 只改 `tail_`、`pop()` 只改 `head_`，即使队列刚从空变成有 1 个元素，两把锁也不会撞到同一个节点指针。
> - **原理解释**：如果没有虚节点，当队列为空时 `head_` 和 `tail_` 都是 `nullptr`，第一个 `push()` 必须同时修改 `head_` 和 `tail_`；最后一个 `pop()` 也必须同时把二者置空，结果 `push` 和 `pop` 仍然不得不抢同一把锁。引入一个永远不存有效数据的尾哨兵节点后，`push` 永远是“给当前 `tail_` 填数据并挂上新的空哨兵”，`pop` 永远是“摘走 `head_` 并把 `head_` 推进到 `next`”，从而真正做到生产与消费并行。
> - **常见误区**：以为引入虚节点是为了“避免 `new` 节点”；实际上每个元素入队仍需分配新的哨兵节点，它的真正作用是消除空队列边界下头尾指针的耦合。

### 2. [易混辨析] 粗粒度单锁队列和细粒度双锁队列的并发度差在哪里？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：单锁队列同一时刻只允许一个线程执行入队或出队；双锁队列允许**一个生产者和一个消费者同时并行**操作队尾与队头。
> - **原理解释**：当生产和消费速率都较高时，单锁队列的互斥量成为全局瓶颈。双锁队列将锁拆成 `head_mutex_` 和 `tail_mutex_`：多个生产者之间仍通过 `tail_mutex_` 互斥，多个消费者之间仍通过 `head_mutex_` 互斥，但**生产者与消费者之间**只要队列非空就可以互不阻塞地推进（仅在 `pop` 检查是否空队列时极短暂地读取一下 `tail_`）。
> - **常见误区**：误以为双锁队列是“无锁（Lock-Free）”队列；它内部依然使用了 `std::mutex`（`<mutex>`），属于细粒度加锁（Fine-Grained Locking）设计。

### 3. [基础必答] 在带虚节点的双锁队列里，怎么判断队列是否为空？为什么读 `tail_` 要单独加锁？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：判空条件是 `head_.get() == get_tail()`；`get_tail()` 必须临时加 `tail_mutex_` 再读取 `tail_`，否则会与 `push()` 更新 `tail_` 构成数据竞争。
> - **原理解释**：初始状态下 `head_` 和 `tail_` 指向同一个虚节点，所以队列为空；每次 `push` 往当前尾节点填数据并把 `tail_` 移到新哨兵后，`head_` 就与 `tail_` 分离。消费者持 `head_mutex_` 后调用 `get_tail()`（内部仅做加 `tail_mutex_` 读指针 解锁），拿到那一瞬间的尾指针快照；因为生产者只会往后追加节点而不会回退 `tail_`，只要此刻 `head_ != tail_`，那么至少存在一个已经完整入队的节点可供安全弹出。
> - **常见误区**：觉得读取一个指针很快所以跳过 `tail_mutex_` 直接写 `head_.get() == tail_`；在 C++ 内存模型下，普通指针的并发读写就是未定义行为（Data Race）。

### 4. [机制追问] `push()` 为什么要在获取 `tail_mutex_` **之前**就先分配好数据对象和新的虚节点？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：把堆内存分配（`std::make_shared` `std::make_unique`）与用户类型构造移到锁外，既能大幅缩短持锁时间提高并发度，又能保证异常发生时队列状态不受污染。
> - **原理解释**：`new` 和用户对象 `T` 的构造函数耗时不确定且可能抛出异常。如果先在锁外构造好 `new_data` 和新虚节点 `new_node`，进入 `tail_mutex_` 临界区后就只剩几条极快的指针赋值操作（而且都是 `noexcept` 不抛异常的），不仅减少锁竞争，还能让队列天然满足强异常安全。
> - **常见误区**：在 `lock_guard` 之后再调用 `std::make_shared<T>(std::move(value))`，白白让其他线程陪着等待内存分配和构造过程。

### 5. [易混辨析] 锁粒度是拆得越细越好吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：不是。锁粒度过细会增加每次操作的加解锁总开销、增大内存占用与死锁维护难度，还容易因为多把锁挨在同一个缓存行里诱发伪共享。
> - **原理解释**：设计细粒度锁（例如双锁队列或分段锁容器）只有在确实通过基准测试发现“单锁竞争成为主要瓶颈”时才有收益。如果并发线程很少或者临界区本身极短，一把简单的 `std::mutex` 往往更快、更稳、更易维护。
> - **常见误区**：项目还没压测就盲目给每个结构体字段都配一把独立的 `std::mutex`，结果既增加了死锁风险又拖慢了单线程路径。

## 六、本课通关打卡

- [ ] 能不看笔记徒手画出“初始空队列 → `push(10)` 后 `head_` 与 `tail_` 被虚节点物理隔离”的指针演进图。
- [ ] 能向面试官讲清 `pop()` 中“必须先锁 `head_mutex_` 再调 `get_tail()`”的原因，以及手写 `while (head_)` 迭代析构防爆栈的原理。
- [ ] 已在本地按步骤 1~5 独立编译运行 `con08` 与 `con08_tsan`，验证 2 生产 + 2 消费合计精确等于 `1250025000` 且 TSan 零竞态警告。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-07_六大内存序与Happens-Before同步图解]]
- **下一课**：[[CON-09_无锁栈Lock-Free与ABA问题拆解]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CON-02
title: 互斥锁：lock_guard、unique_lock 与 scoped_lock 防死锁
aliases:
  - CON-02
  - 互斥锁与防死锁
  - scoped_lock与死锁避免
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.3 Sharing data between threads (3.1 - 3.2)"
  - "ISO/IEC 14882:2020 [thread.mutex] & [thread.lock]"
prerequisites:
  - "[[CON-01_线程管控jthread与stop_token协作取消]]"
status: todo
estimated_minutes: 45
tags:
  - cpp17
  - mutex
  - scoped_lock
  - deadlock
  - futex
---

# CON-02：互斥锁：lock_guard、unique_lock 与 scoped_lock 防死锁

> [!abstract] 🧭 本课定位
> 学完本课，你能从“保护数据结构不变量”的高度彻底理解为什么给每个成员函数简单加一把锁依然会产生致命竞态，讲透 `std::lock_guard`、`std::unique_lock` 与 C++17 `std::scoped_lock` 的精准选型边界，掌握多锁防死锁的 Try-and-Backoff 算法与 Linux Futex 底层原理。
> - **跨科联动**：[[OS-05_并发原语CAS自旋锁互斥锁与信号量]] · [[CON-04_condition_variable防虚假唤醒与阻塞队列]]
> - **上一课**：[[CON-01_线程管控jthread与stop_token协作取消]] ｜ **下一课**：[[CON-03_shared_mutex读写锁与call_once单例初始化]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

很多初学者以为“并发安全 = 给类的每个成员函数开头加一把 `std::mutex`”。结果代码一上线，照样发生数据错乱、内存丢失甚至整机死锁。原因在于你必须跨过以下三道认知鸿沟：

1. **痛点 1：互斥锁保护的不是“某一行代码”，而是“数据结构不变量（Invariant）”**：
   假设你从双向链表里删一个节点，必须先后修改“前驱节点的 `next`”和“后继节点的 `prev`”。在这两步之间，链表的不变量（前后指针互相指向对方）是**暂时被破坏的**！互斥锁的真正作用，是保证任何其他线程都看不到这个“半成品中间态”。
2. **痛点 2：把关联操作拆成多个独立加锁的小接口，在接口缝隙里照样撞车**：
   如果你模仿 `std::stack` 写出各自内部加锁的 `empty()`、`top()` 和 `pop()`，线程 A 调完 `if (!s.empty())` 刚释放锁，线程 B 就插进来把仅剩的 1 个元素 `pop()` 走了，接着线程 A 再调 `s.top()` 直接访问空栈崩溃！就算原本有 2 个元素，线程 A 和线程 B 同时调完 `top()` 再先后调 `pop()`，也会导致**同一个元素被两个线程重复消费两次，而第二个元素被白白丢弃**！
3. **痛点 3：多把锁顺序相反引发 AB-BA 死锁（Deadlock）**：
   当业务需要同时锁住两个对象（例如银行转账：`transfer(Account& A, Account& B)` 既要扣 A 的钱又要加 B 的钱），如果线程 1 执行 `transfer(A, B)` 先锁 A 再等 B，同时线程 2 执行 `transfer(B, A)` 先锁 B 再等 A，两个线程就会永远互相等待，CPU 占用率跌到 0%，整个服务彻底假死。

> [!summary] ⚡ 核心结论
> 1. **接口设计铁律**：消除“先检查再操作（Check-Then-Act）”的接口缝隙！把 `empty() + top() + pop()` 合并为一个在**同一次持锁临界区内完成**的原子语义接口 `try_pop()`。
> 2. **异常安全返回值**：`try_pop()` 应返回 `std::shared_ptr<T>`（或在锁内通过引用出参赋值），防止元素已从底层栈移除、但在按值返回拷贝给调用方时抛出异常导致数据凭空蒸发。
> 3. **RAII 锁管理器三剑客选型**：单锁且锁住整个作用域无脑用最轻量的 **`std::lock_guard`**；需要中途手动 `unlock()`、延迟加锁或配合条件变量时用 **`std::unique_lock`**；**需要同时锁住 2 把及以上互斥锁时，一律用 C++17 `std::scoped_lock(m1, m2, ...)`**。
> 4. **防死锁与防自锁双保险**：`std::scoped_lock` 内部通过 `std::lock()` 的 Try-and-Backoff 算法打破异序加锁死锁；但在锁两个同类型对象前，必须先写 **`if (&from == &to) return;`** 防止同一把非递归锁对自己二次加锁！

---

## 二、核心原理分步讲透

### 2.1 为什么 `T pop()` 直接按值返回会丢数据？（《CCIA》3.2.3 经典难题）

既然 `top()` 和 `pop()` 分开会有接口缝隙竞态，那为什么标准库 `std::stack` 当年不直接设计一个合并的 `T pop()`（既弹出栈顶又按值返回该元素）？《C++ Concurrency in Action》作者 Anthony Williams 给出了直击灵魂的异常安全推演：

假设你写了一个合并的函数 `T pop()`：
1. 在锁内先取出栈顶：`T result = data_.top();`
2. 从底层容器删掉栈顶：`data_.pop();`
3. 释放锁并把 `result` 按值返回给调用者：`return result;`

**致命漏洞出在第 3 步**：当函数把 `result` 返回并拷贝/赋值给外部接收变量时，如果 `T` 的拷贝构造函数因为内存不足抛出了 `std::bad_alloc` 异常，此时 **`data_.pop()` 已经在第 2 步执行过了（栈里的元素已经永远删掉了），而外部调用者因为异常又没拿到返回值——这个元素就这样在宇宙中彻底蒸发了！**

为了做到**强异常安全（Strong Exception Safety：一旦抛异常，栈必须保持原封不动）**，工业界采用以下两种标准解法之一：
- **解法 A（返回 `std::shared_ptr<T>`，本课推荐）**：在调用 `data_.pop()` 修改栈**之前**，先在锁内执行 `auto res = std::make_shared<T>(std::move(data_.top()));`。哪怕此时内存不足抛出 `std::bad_alloc`，`data_.pop()` 还没执行，栈里的元素毫发无损！一旦 `make_shared` 成功，接下来的 `data_.pop()` 和返回 `shared_ptr`（指针拷贝）都是 **`noexcept` 绝不抛异常**的，数据 100% 不会丢失。
- **解法 B（通过引用形参 `bool try_pop(T& out)` 接收）**：调用者在外面先构造好 `T item;`，在锁内先执行 `out = std::move(data_.top());`（若抛异常则栈未删），成功后再执行 `data_.pop();`。

### 2.2 `std::scoped_lock` 多锁防死锁：Try-and-Backoff（尝试与退让算法）

当你写下 `std::scoped_lock lk(m1, m2);` 时，为什么哪怕线程 1 传 `(A, B)`、线程 2 传 `(B, A)` 都绝不会死锁？因为它底层调用了标准库 `std::lock(m1, m2)` 的**死锁避让状态机**：

```mermaid
flowchart TD
    A["启动 std::scoped_lock(m1, m2)"] --> B["第 1 步: 阻塞式锁定当前主锁 m1.lock()"]
    B --> C{"第 2 步: 非阻塞尝试 m2.try_lock()"}
    C -- "返回 true (成功拿到两把锁)" --> D["大功告成: 同时持有 m1 和 m2 进入临界区"]
    C -- "返回 false (m2 正被别的线程占着)" --> E["核心防死锁动作: 立即主动释放已经到手的主锁 m1.unlock()!"]
    E --> F["退让并轮换主锁: 下一轮先阻塞等 m2.lock()"]
    F --> G{"再非阻塞尝试 m1.try_lock()"}
    G -- "返回 true" --> D
    G -- "返回 false" --> H["立即主动释放 m2.unlock(), 切回 m1 重试"]
    H --> B
```

- **一句话看懂它为什么能破死锁**：死锁成立的四大必要条件之一是**“占有并等待（Hold and Wait）”**——手里死死攥着 A 不放，同时死等 B。而 `std::scoped_lock` 的铁律是：**锁住第 1 把锁后，去拿第 2 把锁时绝不死等，而是用非阻塞的 `try_lock()` 试探；一旦发现第 2 把锁拿不到，立刻把手里已经拿到的第 1 把锁也主动松开（`unlock()`）！** 这样对方线程就能顺利拿走两把锁跑完临界区，从根源上击碎了“占有并等待”闭环。

### 2.3 Linux 下的 `std::mutex` 到底有多快？（Futex 双路径机制）

很多人误以为“每次 `mtx.lock()` 都会触发系统调用陷入操作系统内核，要花几微秒”。**大错特错！** 在现代 Linux（glibc `pthread_mutex_t`）下，互斥锁基于 **Futex（Fast Userspace Mutex，快速用户态互斥锁）** 实现，分为极速用户态快路径与内核态慢路径：

```mermaid
flowchart TD
    U["用户态请求 lock(): 对 32 位整型 __lock 执行一条原子 CAS(0 -> 1)"] -- "CAS 成功 (无锁竞争)" --> Fast["快路径: 直接进入临界区! (零系统调用, 仅需 ~10 纳秒)"]
    U -- "CAS 失败 (锁已被占用)" --> Slow["慢路径: 将状态置为 2 (有等待者) 并调用 syscall futex(FUTEX_WAIT)"]
    Slow --> Sleep["内核态: 将当前线程挂入等待队列休眠 (耗时 ~1.5 到 3 微秒)"]
    Fast --> Unlock["unlock(): 若 __lock == 1 (无人排队) 则原子归 0 直接返回 (零系统调用)"]
    Unlock -. "若发现 __lock == 2 (有人在内核排队)" .-> Wake["调用 syscall futex(FUTEX_WAKE, 1) 唤醒 1 个休眠线程"]
```

- **给工程实战的启示**：只要你的临界区足够短（不在锁里做磁盘/网络 I/O、不 sleep、不做复杂耗时计算），绝大多数时候线程抢锁根本不会撞车，全程都在 Ring 3 用户态花 **10 纳秒** 完成加解锁！所以**缩小锁粒度（只在锁内改几个指针或做一次内存交换，把耗时计算移到锁外）**，就能让 `std::mutex` 跑出接近无锁的极高吞吐。

### 2.4 C++ 四大 RAII 锁管理器与三大策略标签全景表

| RAII 锁管理器 | 引入标准 | 能否同时锁多把锁 | 能否中途手动 `unlock()` / 延迟加锁 | 体积开销 (64位) | 工程选型铁律 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`std::lock_guard`** | C++11 | 否（仅单锁） | 否（构造即锁，析构即解） | **8 字节**（仅存引用） | 单锁且锁住整个块作用域时的最轻量首选 |
| **`std::scoped_lock`** | **C++17** | **是（0 到 N 把锁）** | 否（构造即全锁，析构逆序全解） | $8 \times N$ 字节 | **同时锁 2 把及以上互斥锁的唯一首选**（亦可全面替代 `lock_guard`） |
| **`std::unique_lock`** | C++11 | 否（需配 `std::lock`） | **是**（支持 `unlock()` / `defer_lock` / 移动） | **16 字节**（指针 + `bool owns_`） | 配合 `condition_variable::wait`、提前手动解锁缩窄临界区、或函数返回锁所有权 |
| **`std::shared_lock`** | C++14 | 否 | **是** | 16 字节 | 配合 `std::shared_mutex` 获取**共享读锁**（详见下一课 [[CON-03_shared_mutex读写锁与call_once单例初始化]]） |

当你需要精细控制 `std::unique_lock`（或 `std::lock_guard`）的构造行为时，C++ 提供了 3 个空结构体策略标签：
1. **`std::defer_lock`**（只绑定，暂不加锁）：`std::unique_lock lk(mtx, std::defer_lock);` 构造时不调 `mtx.lock()`，初始 `lk.owns_lock() == false`，留待稍后手动调 `lk.lock()` 或交给 `std::lock()`。
2. **`std::try_to_lock`**（非阻塞试探加锁）：构造时调用 `mtx.try_lock()`，无论抢没抢到都立刻返回不会卡死；**使用前必须检查 `if (lk.owns_lock())`**！
3. **`std::adopt_lock`**（领养已锁好的锁）：前提是当前线程在前面**已经成功锁住了 `mtx`**，传 `adopt_lock` 让 RAII 对象接管它（构造时不再重复调 `lock()`，只在析构时负责 `unlock()`）。

> [!note]- 🔎 进阶拓展：层级锁 `hierarchical_mutex` 与为什么不要用 `std::recursive_mutex`
> - **跨函数调用怎么防死锁（层级锁 `hierarchical_mutex`）**：`std::scoped_lock(m1, m2)` 只能解决“在同一个函数里同时看得见 `m1` 和 `m2`”的场景。如果函数 `foo()` 先锁了高层模块锁 `M_high`，然后调用下层函数 `bar()` 去锁低层锁 `M_low`，怎么防止别的线程反过来先锁 `M_low` 再调 `M_high`？《CCIA》3.2.5 给出了**层级锁（Hierarchical Mutex）**：给每把锁分配一个固定的数字层级（如 UI 层=10000，业务层=5000，DB 层=1000），并用 `thread_local unsigned long this_thread_hierarchy = ULONG_MAX;` 记录当前线程已持有的最低层级；每次加锁时强制断言“新锁的层级必须严格小于当前线程已持有层级”，违背单向顺序当场抛异常报错，把潜伏的死锁在开发期直接揪出来！
> - **为什么 `std::recursive_mutex`（递归锁）是设计坏味道**：递归锁允许同一个线程对自己已经持有的锁重复 `lock()` 多次而不自锁。很多新手发现公有函数 `public_a()` 加了锁，里面调用另一个同样加了锁的公有函数 `public_b()` 会自死锁，就偷懒把 `std::mutex` 换成 `std::recursive_mutex`。**这非常危险！** 因为 `public_a()` 往往是在把类成员变量改了一半（对象不变量正处于破碎状态！）时去调 `public_b()`，而 `public_b()` 作为公有接口默认以为“我抢到锁时对象一定处于完整合法状态”，结果读到半成品数据引发隐蔽 bug！**正确做法**：保持使用普通 `std::mutex`，提取一个不加锁的私有辅助函数 `private_b_unlocked()`（命名带 `_unlocked` 后缀），让 `public_a()` 和 `public_b()` 在加锁后共同调用它。

---

## 三、动手实践：分步拆解与可运行实验

我们把本课的核心实战拆成 **2 个独立、清晰、随手可跑的微实验**，再额外配一个 **ThreadSanitizer（TSan）死锁自动侦测实战**：
- **实验 1（35 行）**：手写合并原子接口、强异常安全的 `ThreadSafeStack::try_pop()`，验证多线程并发弹出绝不重复消费、绝不越界。
- **实验 2（40 行）**：用 `std::scoped_lock` 实现银行账户双向 10 万次高频并发对撞转账，验证零死锁与总金额严格守恒；并亲手改一行代码用 TSan 抓出死锁报警！

### 3.1 环境准备：创建本课实验目录

在终端执行以下命令创建并进入实验目录：

```bash
mkdir -p ~/cs-lab/con-02 && cd ~/cs-lab/con-02
```

- **参数与符号解释**：`mkdir -p` 确保父目录存在且不重复报错；`&&` 在创建成功后切换到 `~/cs-lab/con-02`。

---

### 3.2 实验 1：强异常安全的 `ThreadSafeStack::try_pop()`

#### 步骤 1：编写 `exp1_safe_stack.cpp`

将以下代码保存为 `~/cs-lab/con-02/exp1_safe_stack.cpp`：

```cpp
// 文件名: exp1_safe_stack.cpp
#include <atomic>
#include <iostream>
#include <memory>
#include <mutex>
#include <stack>
#include <thread>
#include <vector>

template <typename T>
class ThreadSafeStack {
public:
    void push(T value) {
        std::lock_guard<std::mutex> lk(m_);
        data_.push(std::move(value));
    }

    // 核心设计：把 "判空 + 读栈顶 + 弹出" 合并在同一次 lock_guard 临界区内！
    // 返回 shared_ptr<T>：既能用 nullptr 表示空栈，又能保证 make_shared 抛异常时栈不被破坏
    std::shared_ptr<T> try_pop() {
        std::lock_guard<std::mutex> lk(m_);
        if (data_.empty()) return nullptr;

        // 先在修改栈之前构造好堆上的返回值（若此处 bad_alloc 抛异常，下方的 pop 尚未执行，栈完好无损）
        auto res = std::make_shared<T>(std::move(data_.top()));
        data_.pop(); // 此时所有权已安全转移，pop() 绝不抛异常
        return res;
    }

    bool empty() const {
        std::lock_guard<std::mutex> lk(m_); // const 成员函数能加锁，全靠下方 m_ 声明了 mutable
        return data_.empty();
    }

private:
    mutable std::mutex m_; // mutable 允许在 const 成员函数中修改锁的内部状态
    std::stack<T> data_;
};

int main() {
    ThreadSafeStack<int> st;
    // 压入 1 到 100，理论总和 = (1 + 100) * 100 / 2 = 5050
    for (int i = 1; i <= 100; ++i) st.push(i);

    std::atomic<int> total_sum{0};
    std::atomic<int> pop_count{0};
    {
        // 启动 4 个消费者线程同时疯抢这 100 个元素
        std::vector<std::jthread> consumers;
        for (int t = 0; t < 4; ++t) {
            consumers.emplace_back([&] {
                while (auto item = st.try_pop()) {
                    total_sum.fetch_add(*item, std::memory_order_relaxed);
                    pop_count.fetch_add(1, std::memory_order_relaxed);
                }
            });
        }
    } // 离开作用域，4 个 jthread 自动 join 汇合

    std::cout << "[SafeStack] 弹出总个数 = " << pop_count.load() << " (预期=100)\n"
              << "[SafeStack] 元素累加和 = " << total_sum.load() << " (预期=5050)\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 1

在终端执行以下命令：

```bash
g++ -std=c++20 -O2 -Wall -Wextra -pthread exp1_safe_stack.cpp -o exp1 && ./exp1
```

- **参数与符号解释**：`-std=c++20` 启用 C++20（使用 `std::jthread`）；`-O2` 开启优化；`-Wall -Wextra` 开启严格警告；`-pthread` 链接 POSIX 线程库。
- **预期输出与关键字段解读**：

```text
[SafeStack] 弹出总个数 = 100 (预期=100)
[SafeStack] 元素累加和 = 5050 (预期=5050)
```

- **输出解读**：4 个线程并发争抢 100 个元素，既没有发生空栈越界崩溃，也没有任何一个元素被重复消费或漏消费，`弹出总个数 = 100` 且 `累加和 = 5050` 严丝合缝。

---

### 3.3 实验 2：`std::scoped_lock` 双向转账防死锁与 TSan 侦测实战

#### 步骤 1：编写 `exp2_scoped_transfer.cpp`

将以下代码保存为 `~/cs-lab/con-02/exp2_scoped_transfer.cpp`：

```cpp
// 文件名: exp2_scoped_transfer.cpp
#include <iostream>
#include <mutex>
#include <thread>

struct Account {
    int id;
    int balance;
    std::mutex mtx;
    Account(int i, int b) : id(i), balance(b) {}
};

void transfer(Account& from, Account& to, int amount) {
    // 1. 铁律第一条：防止同一个账户转给自己（否则同一把非递归锁被锁两次当场自死锁！）
    if (&from == &to) return;

    // 2. 铁律第二条：用 C++17 std::scoped_lock 同时锁定两把锁
    // 无论外部传入 (A, B) 还是 (B, A)，底层 Try-and-Backoff 算法保证绝不发生 AB-BA 死锁
    std::scoped_lock lk(from.mtx, to.mtx);

    if (from.balance >= amount) {
        from.balance -= amount;
        to.balance += amount;
    }
}

int main() {
    Account accA(1, 100000);
    Account accB(2, 100000);
    constexpr int kLoops = 50000;

    // 先测试一次自转账（验证 if (&from == &to) 守卫不会自死锁）
    transfer(accA, accA, 500);

    {
        // 线程 1 疯狂执行 A -> B 转账（加锁顺序：先 A 后 B）
        std::jthread t1([&] {
            for (int i = 0; i < kLoops; ++i) transfer(accA, accB, 1);
        });
        // 线程 2 同时疯狂执行 B -> A 转账（加锁顺序：先 B 后 A，正向对撞！）
        std::jthread t2([&] {
            for (int i = 0; i < kLoops; ++i) transfer(accB, accA, 1);
        });
    } // 自动 join

    std::cout << "[Transfer] 对撞 100,000 次完成！\n"
              << "  Account A = " << accA.balance << "\n"
              << "  Account B = " << accB.balance << "\n"
              << "  总资金守恒 = " << (accA.balance + accB.balance) << " (预期=200000)\n";
    return 0;
}
```

#### 步骤 2：普通编译运行实验 2

执行以下命令编译并运行 `exp2_scoped_transfer.cpp`：

```bash
g++ -std=c++20 -O2 -Wall -Wextra -pthread exp2_scoped_transfer.cpp -o exp2 && ./exp2
```

- **预期输出**：

```text
[Transfer] 对撞 100,000 次完成！
  Account A = 100000
  Account B = 100000
  总资金守恒 = 200000 (预期=200000)
```

#### 步骤 3：开启工业级大杀器 ThreadSanitizer（TSan）验证零死锁隐患

在真实工程中，有时候两把锁顺序写反了，但因为碰巧没撞上时间窗口，本地跑十次都没卡死，一上生产高峰期就死锁。怎么在测试阶段把“潜在的锁顺序反转”100% 揪出来？用 GCC/Clang 内置的 **`-fsanitize=thread`（ThreadSanitizer）**！

在终端单独执行以下命令：

```bash
g++ -std=c++20 -O1 -g -fsanitize=thread -pthread exp2_scoped_transfer.cpp -o exp2_tsan && ./exp2_tsan
```

- **参数与符号逐个解释**：
  - `-O1`：开启一级优化（TSan 官方要求配合 `-O1` 或 `-O2` 运行，不能用 `-O0`）。
  - `-g`：在二进制中保留调试符号（文件名与行号），一旦 TSan 抓到死锁或数据竞争，能直接打印出是哪一行的代码加的锁。
  - `-fsanitize=thread`：开启 ThreadSanitizer 运行时插桩，它会在后台自动记录每一把锁的加锁先后有向图（Lock-Order Graph），哪怕程序本次运行碰巧没卡死，只要发现两处加锁顺序相反且没有用 `std::lock`/`scoped_lock` 保护，就会立刻报错！
- **预期输出**：由于我们正确使用了 `std::scoped_lock`，`./exp2_tsan` 会干净利落地输出 `总资金守恒 = 200000`，**零任何 TSan 警告**！
- **动手破坏小实验（必做）**：如果你把 `exp2_scoped_transfer.cpp` 第 19 行的 `std::scoped_lock lk(from.mtx, to.mtx);` 改成两行裸锁：`std::lock_guard l1(from.mtx); std::lock_guard l2(to.mtx);`，再用上面的 `-fsanitize=thread` 命令编译运行，TSan 会当场轰出红色的 **`WARNING: ThreadSanitizer: lock-order-inversion (potential deadlock)`** 并精确指向这两行代码！（测试完记得按 `Ctrl+C` 并改回 `std::scoped_lock`）。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：漏写变量名写出“匿名临时锁对象”，在分号处当场解锁裸奔！

- **原因**：这是 C++ 面试与 Code Review 中出现频率最高的低级致命 bug！当你写下 `std::lock_guard<std::mutex>(mtx_);`（注意后面忘了写变量名 `lk`），编译器不会报错，而是把它当成一个**匿名临时对象**：在当前这一行分号 `;` 到达的瞬间，这个临时对象就立刻析构并调用了 `mtx_.unlock()`！结果下面真正需要保护的临界区代码全在**没有任何锁保护的状态下裸奔**！

```diff
  void add_order(int order_id) {
-     std::lock_guard<std::mutex>(mtx_);    // ❌ 灾难：没写变量名！构造完在分号处当场析构解锁，下面完全裸奔！
-     std::scoped_lock(mtx_);               // ❌ 同样灾难：这叫声明了一个名叫 mtx_ 的无参临时对象或当场解锁！
+     std::lock_guard<std::mutex> lk(mtx_); // ✅ 必须给锁对象起个名字 lk，它的生命周期才会延续到右花括号 }
      orders_.push_back(order_id);
  }
```

### 4.2 踩坑 2：在持有互斥锁期间调用外部传入的用户回调函数（User Callback）

- **原因**：《CCIA》3.2.2 特别警告：绝对不要在持锁临界区内调用未知的用户回调 `user_cb(data_)`！这会引发三重灾难：
  1. **引用逃逸**：用户回调可能写了一句 `global_ptr = &data_;` 把受保护数据的指针偷存到外面，等你解锁后他在外面无锁乱改。
  2. **重入自死锁 / 锁顺序反转死锁**：用户回调里面可能又去调用了你这个类的另一个加锁公有方法（直接自死锁），或者去锁了外部的另一把锁 `M_ext`（而别的线程正持着 `M_ext` 等你的 `m_`），瞬间死锁。
  3. **并发吞吐崩盘**：如果用户在回调里发了一个耗时 200ms 的网络请求，你这把锁就被白白占了 200ms，所有其他线程全部卡死。

```diff
  template <typename Callback>
  void inspect_data(Callback user_cb) {
-     std::lock_guard<std::mutex> lk(m_);
-     user_cb(secret_data_); // ❌ 严禁在持锁期间调用未知外部函数！
+     DataSnapshot copy_of_data;
+     {
+         std::lock_guard<std::mutex> lk(m_);
+         copy_of_data = secret_data_; // ✅ 仅在锁内做极速深拷贝/快照
+     }                                // ✅ 离开小花括号，立刻释放互斥锁！
+     user_cb(copy_of_data);           // ✅ 在锁外安全执行耗时的用户回调
  }
```

### 4.3 踩坑 3：用 `std::lock()` 配合 `std::unique_lock` 时，搞混 `std::defer_lock` 与 `std::adopt_lock`

- **原因**：在 C++11/14（还没有 `std::scoped_lock` 的老代码）中，同时锁两把锁需要用 `std::lock(m1, m2)` 搭配两个 RAII 管理器。很多同学分不清什么时候传 `defer_lock`、什么时候传 `adopt_lock`，写反了要么导致**双重加锁死锁**，要么导致**根本没加锁**：

```diff
  // ❌ 错误写法：先把 unique_lock 默认构造（当场阻塞加锁！），还没走到 std::lock 就已经死锁了
- std::unique_lock<std::mutex> lk1(m1); // 默认构造会立刻调 m1.lock()！
- std::unique_lock<std::mutex> lk2(m2); // 立刻调 m2.lock() -> 异序时当场死锁！
- std::lock(lk1, lk2);

  // ✅ C++11 正确写法（先用 defer_lock 延迟不锁，再交给 std::lock 统一防死锁加锁）：
+ std::unique_lock<std::mutex> lk1(m1, std::defer_lock); // 仅绑定，不加锁
+ std::unique_lock<std::mutex> lk2(m2, std::defer_lock); // 仅绑定，不加锁
+ std::lock(lk1, lk2);                                   // 内部执行 Try-and-Backoff 安全锁住两把锁

  // ✅ C++17 终极降维打击写法（一行顶上面三行，永远不会写错标签）：
+ std::scoped_lock lk(m1, m2);
```

---

## 五、自测与面试追问

1. **自锁边界追问**：既然 `std::scoped_lock(from.mtx, to.mtx)` 内部使用了死锁避让算法，为什么在 `transfer(accA, accA, 100)`（同一个对象传给两个参数）时，如果不写 `if (&from == &to) return;` 依然会把程序卡死？
2. **底层原理追问**：在 Linux 下调用 `std::mutex::lock()` 一定会触发系统调用陷入内核态吗？请结合 Futex 简述它的加锁与解锁流程。
3. **异常安全追问**：如果让你设计一个线程安全队列或栈的弹出接口，为什么不能照搬 STL 写成 `void pop()` + `T& top()` 两个独立加锁的函数？如果合并成一个函数 `T pop()` 直接按值返回又有什么隐患？

> [!tip]- 💡 点击查看解析
> 1. **为什么 `scoped_lock` 防不了同一把锁传两次**：
>    - `std::scoped_lock(m1, m2)`（底层 `std::lock`）的 Try-and-Backoff 算法是为了解决**多个线程以相反顺序争抢多把不同的锁**。
>    - 当 `&from == &to` 时，`from.mtx` 和 `to.mtx` 是**同一个内存地址上的同一把非递归 `std::mutex`**！C++ 标准明确规定：同一个线程对已经持有的非递归 `std::mutex` 再次调用 `lock()` 或 `try_lock()` 属于**未定义行为（Undefined Behavior）**。在常见实现中，第 1 步 `from.mtx.lock()` 把锁锁住后，第 2 步对同一把锁执行 `to.mtx.try_lock()` 发现锁已被占用而永远返回 `false`，于是算法进入“释放第 1 把 $\rightarrow$ 锁第 2 把 $\rightarrow$ `try_lock` 第 1 把失败 $\rightarrow$ 释放……”的**无限活锁死循环**！因此涉及同类型双对象加锁时，第一行永远是 `if (&a == &b) return;`。
> 2. **Linux Futex 快慢双路径解析**：
>    - **绝不一定陷入内核**！Linux `pthread_mutex_t` 底层基于 **Futex（Fast Userspace Mutex）**，维护一个 32 位用户态整型状态字（`0`=未锁定，`1`=已锁定且无等待者，`2`=已锁定且有线程在内核排队）。
>    - **加锁时**：线程先在 Ring 3 用户态执行一条带 `LOCK` 前缀的原子 `CAS(0 -> 1)` 指令。只要当前没有别的线程占着锁，CAS 当场成功，直接进入临界区，**全程零系统调用，耗时仅约 10 纳秒**；只有当 CAS 失败（发生锁竞争），才会把状态字设为 `2` 并调用 `futex(FUTEX_WAIT)` 系统调用陷入内核态挂起休眠。
>    - **解锁时**：若状态字为 `1`（说明没人排队），直接在用户态原子归 `0` 返回，同样零系统调用；仅当状态字为 `2` 时才调用 `futex(FUTEX_WAKE, 1)` 进内核唤醒一个排队线程。
> 3. **为什么不能拆分 `top()/pop()` 以及为什么不能直接 `T pop()`**：
>    - **不能拆成两个函数**：如果 `top()` 和 `pop()` 各自独立加锁，两个线程并发调用时，锁在 `top()` 返回的那一刻就已经释放了。线程 A 和线程 B 可能先后调用 `top()` 读到**同一个栈顶元素**，随后再先后调用 `pop()` 弹走两个不同元素——导致第一个元素被重复处理两次，而第二个元素没被任何人读取就被直接丢弃了（Check-Then-Act 接口粒度竞态）。
>    - **不能直接按值返回 `T pop()`**：若在锁内先执行 `data_.pop()` 移除栈顶，在函数返回按值拷贝构造 `T` 给调用方时一旦抛出异常（如 `std::bad_alloc`），栈顶元素已被移除而调用方又没收到返回值，数据彻底丢失，违反强异常安全保证。应当合并为 `std::shared_ptr<T> try_pop()`（在 `data_.pop()` 之前先 `make_shared`，后续移动和返回指针皆为 `noexcept`）或 `bool try_pop(T& out)`。

---

## 六、本课通关打卡

- [ ] 能向面试官清晰推导：为什么 `empty() + top() + pop()` 各自加锁仍会丢数据，以及为什么 `std::shared_ptr<T> try_pop()` 能保证强异常安全
- [ ] 已在 `~/cs-lab/con-02` 独立编译并运行 `exp1_safe_stack.cpp` 与 `exp2_scoped_transfer.cpp`，并亲自用 `-fsanitize=thread` 验证过锁顺序检测
- [ ] 能画出 `std::scoped_lock` 的 Try-and-Backoff 防死锁流程图，以及 Linux Futex 用户态（0 $\rightarrow$ 1）与内核态（2）的切换路径

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-01_线程管控jthread与stop_token协作取消]]
- **下一课**：[[CON-03_shared_mutex读写锁与call_once单例初始化]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

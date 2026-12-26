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

**致命漏洞出在第 3 步**：当函数把 `result` 返回并拷贝 赋值给外部接收变量时，如果 `T` 的拷贝构造函数因为内存不足抛出了 `std::bad_alloc` 异常，此时 **`data_.pop()` 已经在第 2 步执行过了（栈里的元素已经永远删掉了），而外部调用者因为异常又没拿到返回值——这个元素就这样在宇宙中彻底蒸发了！**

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

- **给工程实战的启示**：只要你的临界区足够短（不在锁里做磁盘 网络 I/O、不 sleep、不做复杂耗时计算），绝大多数时候线程抢锁根本不会撞车，全程都在 Ring 3 用户态花 **10 纳秒** 完成加解锁！所以**缩小锁粒度（只在锁内改几个指针或做一次内存交换，把耗时计算移到锁外）**，就能让 `std::mutex` 跑出接近无锁的极高吞吐。

### 2.4 C++ 四大 RAII 锁管理器与三大策略标签全景表

| RAII 锁管理器 | 引入标准 | 能否同时锁多把锁 | 能否中途手动 `unlock()` 延迟加锁 | 体积开销 (64位) | 工程选型铁律 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`std::lock_guard`** | C++11 | 否（仅单锁） | 否（构造即锁，析构即解） | **8 字节**（仅存引用） | 单锁且锁住整个块作用域时的最轻量首选 |
| **`std::scoped_lock`** | **C++17** | **是（0 到 N 把锁）** | 否（构造即全锁，析构逆序全解） | $8 \times N$ 字节 | **同时锁 2 把及以上互斥锁的唯一首选**（亦可全面替代 `lock_guard`） |
| **`std::unique_lock`** | C++11 | 否（需配 `std::lock`） | **是**（支持 `unlock()` `defer_lock` 移动） | **16 字节**（指针 + `bool owns_`） | 配合 `condition_variable::wait`、提前手动解锁缩窄临界区、或函数返回锁所有权 |
| **`std::shared_lock`** | C++14 | 否 | **是** | 16 字节 | 配合 `std::shared_mutex` 获取**共享读锁**（详见下一课 [[CON-03_shared_mutex读写锁与call_once单例初始化]]） |

当你需要精细控制 `std::unique_lock`（或 `std::lock_guard`）的构造行为时，C++ 提供了 3 个空结构体策略标签：
1. **`std::defer_lock`**（只绑定，暂不加锁）：`std::unique_lock lk(mtx, std::defer_lock);` 构造时不调 `mtx.lock()`，初始 `lk.owns_lock() == false`，留待稍后手动调 `lk.lock()` 或交给 `std::lock()`。
2. **`std::try_to_lock`**（非阻塞试探加锁）：构造时调用 `mtx.try_lock()`，无论抢没抢到都立刻返回不会卡死；**使用前必须检查 `if (lk.owns_lock())`**！
3. **`std::adopt_lock`**（领养已锁好的锁）：前提是当前线程在前面**已经成功锁住了 `mtx`**，传 `adopt_lock` 让 RAII 对象接管它（构造时不再重复调 `lock()`，只在析构时负责 `unlock()`）。

### 2.5 入门过渡：双字段账本 `Ledger` 与“为什么查询也要拿同一把锁”

在进入并发栈和双锁转账之前，先看最简的双字段不变量模型 `Ledger`：约定每笔加 `2`，每次对外快照必须满足 `total_ == count_ * 2`。把一笔更新拆开看，就能找出读者必须避开的中间态：

| 写者的动作 | 条数 `count_`、总额 `total_` | 遵守同一把锁的读者 |
| :--- | :--- | :--- |
| 拿到互斥锁 `mutex_` | `0, 0` | 等待 |
| 只做完 `++count_` | `1, 0` | 仍在等待，不能看到半成品 |
| 再做完 `total_ += 2` | `1, 2` | 仍需等解锁 |
| 离开作用域，释放锁 | `1, 2` | 拿到锁后按值复制两项 |

如果把 `++count_` 和 `total_ += 2` 拆成各自上锁的两段，哪怕单个字段没有数据竞争，读者仍可能合法读到 `(1, 0)`；如果读者干脆绕过锁，则两个线程并发访问同一内存位置且至少一个是写、缺少 `happens-before` 同步顺序，构成**数据竞争（Data Race，未定义行为 UB）**。

**预测**：第一笔完成后，`first` 还没调用 `snapshot()`，`second` 又完整记入一笔。`first` 随后取得 `(2, 4)`；若 `second` 再记一笔，刚取得的 `state` 会变吗？

> [!question]- 看返回值保存在哪里
> 不会。`snapshot()` 返回时已在锁内把两个整数按值复制成 `std::pair<int, int>`，`state.first` 是条数、`state.second` 是总额。若只返回成员引用，后续读取发生在锁外，既绕过同步协议又受账本寿命约束。

**最低通关**：能解释一次加账与一次查询各需持锁多久、双线程异常如何交回主线程，以及 `join()` 阶段谁等待谁。

> [!note]- 🔎 进阶拓展：层级锁 `hierarchical_mutex` 与为什么不要用 `std::recursive_mutex`
> - **跨函数调用怎么防死锁（层级锁 `hierarchical_mutex`）**：`std::scoped_lock(m1, m2)` 只能解决“在同一个函数里同时看得见 `m1` 和 `m2`”的场景。如果函数 `foo()` 先锁了高层模块锁 `M_high`，然后调用下层函数 `bar()` 去锁低层锁 `M_low`，怎么防止别的线程反过来先锁 `M_low` 再调 `M_high`？《CCIA》3.2.5 给出了**层级锁（Hierarchical Mutex）**：给每把锁分配一个固定的数字层级（如 UI 层=10000，业务层=5000，DB 层=1000），并用 `thread_local unsigned long this_thread_hierarchy = ULONG_MAX;` 记录当前线程已持有的最低层级；每次加锁时强制断言“新锁的层级必须严格小于当前线程已持有层级”，违背单向顺序当场抛异常报错，把潜伏的死锁在开发期直接揪出来！
> - **为什么 `std::recursive_mutex`（递归锁）是设计坏味道**：递归锁允许同一个线程对自己已经持有的锁重复 `lock()` 多次而不自锁。很多新手发现公有函数 `public_a()` 加了锁，里面调用另一个同样加了锁的公有函数 `public_b()` 会自死锁，就偷懒把 `std::mutex` 换成 `std::recursive_mutex`。**这非常危险！** 因为 `public_a()` 往往是在把类成员变量改了一半（对象不变量正处于破碎状态！）时去调 `public_b()`，而 `public_b()` 作为公有接口默认以为“我抢到锁时对象一定处于完整合法状态”，结果读到半成品数据引发隐蔽 bug！**正确做法**：保持使用普通 `std::mutex`，提取一个不加锁的私有辅助函数 `private_b_unlocked()`（命名带 `_unlocked` 后缀），让 `public_a()` 和 `public_b()` 在加锁后共同调用它。

---

## 本章用到的头文件、系统调用与命令参数速查

`std::jthread` 和线程参数见 [[CON-01_线程管控jthread与stop_token协作取消]]，`std::stack` 见 [[ALGO-04_栈队列单调栈与单调队列模板]]，`std::pair` 见 [[ALGO-06_半开区间二分上下界零Bug模板]]。以下完整示例标明所需版本。

### `std::mutex` 与 `std::lock_guard` 保护共享状态

```cpp
#include <cassert>
#include <mutex>
#include <thread>

int main() {
    std::mutex mutex;
    int count = 0;
    std::thread worker([&] {
        std::lock_guard<std::mutex> lock(mutex);
        ++count;
    });
    worker.join();
    assert(count == 1);
}
```

`<mutex>` 从 C++11 提供 `mutex` 和 `lock_guard`。构造 `lock` 时加锁，离开作用域时解锁；该对象必须有名字，才能让锁保持到作用域结束。`join()` 保证读取发生在工作线程完成后。多个线程读写同一状态时，都要遵守同一锁协议。

### `std::unique_lock` 可在作用域内提前解锁

```cpp
#include <mutex>

int main() {
    std::mutex mutex;
    std::unique_lock<std::mutex> lock(mutex);
    // 在这里操作共享数据
    lock.unlock();
    // 这里已不持有 mutex
}
```

`unique_lock` 从 C++11 可用。构造时默认加锁，`unlock()` 提前释放。析构时若仍持有锁会自动解锁；条件变量等待也使用这种可解锁的锁对象。

### `std::scoped_lock` 同时管理多把锁

```cpp
#include <mutex>

int main() {
    std::mutex first, second;
    std::scoped_lock lock(first, second);
    // 同时持有 first 和 second
}
```

`scoped_lock` 从 C++17 起可用，它使用避免死锁的多锁获取算法，并在作用域结束时释放锁。不能把同一个非递归互斥量作为两个参数传入。

### `std::lock` 与延迟加锁

```cpp
#include <mutex>

int main() {
    std::mutex first, second;
    std::unique_lock<std::mutex> a(first, std::defer_lock);
    std::unique_lock<std::mutex> b(second, std::defer_lock);
    std::lock(a, b);
    // a 和 b 持有锁，离开作用域后分别释放
}
```

`std::defer_lock` 让 `unique_lock` 构造时暂不加锁。`std::lock` 同时获取多个可加锁对象并避免锁获取过程中的死锁，C++11 起可用。

### `std::shared_ptr` 共享返回值的所有权

```cpp
#include <cassert>
#include <memory>

int main() {
    auto value = std::make_shared<int>(42);
    std::shared_ptr<int> another = value;
    assert(*another == 42);
}
```

`<memory>` 从 C++11 提供 `shared_ptr` 和 `make_shared`。复制智能指针会共享对象的所有权，最后一个拥有者释放后对象销毁。本课线程安全栈可返回智能指针，空指针表示未取到值。

### `std::exception_ptr` 将异常交给另一个线程

```cpp
#include <cassert>
#include <exception>
#include <stdexcept>
#include <thread>

int main() {
    std::exception_ptr failure;
    std::thread worker([&] {
        try { throw std::runtime_error("worker failed"); }
        catch (...) { failure = std::current_exception(); }
    });
    worker.join();
    try { if (failure) std::rethrow_exception(failure); }
    catch (const std::runtime_error&) { return 0; }
    return 1;
}
```

`<exception>` 的 `current_exception()` 保存当前捕获的异常，`rethrow_exception()` 重新抛出。工作线程入口必须自行捕获异常，异常不能直接越过线程入口。主线程在 `join()` 后读取 `failure`。

### `std::atomic` 统计单个计数

```cpp
#include <atomic>
#include <cassert>

int main() {
    std::atomic<int> count{0};
    count.fetch_add(1, std::memory_order_relaxed);
    int observed = count.load(std::memory_order_relaxed);
    assert(observed == 1);
}
```

`<atomic>` 从 C++11 提供原子类型。`fetch_add` 原子地增加并返回旧值，`load` 读取当前值。`memory_order_relaxed` 可用于无需借该操作发布其他数据的独立计数，不能单靠它建立其他共享数据的同步关系。

### ThreadSanitizer 检查数据竞争

```bash
g++ -std=c++20 -O1 -g -fsanitize=thread -pthread exp2_scoped_transfer.cpp -o exp2_tsan && ./exp2_tsan
```

`-fsanitize=thread` 在受支持的工具链中启用 ThreadSanitizer，运行时检查数据竞争。`-O1` 选一级优化，`-g` 加入调试信息，`-pthread` 启用线程支持；其他参数见 [[CON-01_线程管控jthread与stop_token协作取消]]。检测结果依赖实际运行路径和环境。

本节对照 [std::lock_guard](https://en.cppreference.com/w/cpp/thread/lock_guard)、[std::scoped_lock](https://en.cppreference.com/w/cpp/thread/scoped_lock) 和 [std::exception_ptr](https://en.cppreference.com/w/cpp/error/exception_ptr)，2026-12-24 核验。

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
  - `-fsanitize=thread`：开启 ThreadSanitizer 运行时插桩，它会在后台自动记录每一把锁的加锁先后有向图（Lock-Order Graph），哪怕程序本次运行碰巧没卡死，只要发现两处加锁顺序相反且没有用 `std::lock` `scoped_lock` 保护，就会立刻报错！
- **预期输出**：由于我们正确使用了 `std::scoped_lock`，`./exp2_tsan` 会干净利落地输出 `总资金守恒 = 200000`，**零任何 TSan 警告**！
- **动手破坏小实验（必做）**：如果你把 `exp2_scoped_transfer.cpp` 第 19 行的 `std::scoped_lock lk(from.mtx, to.mtx);` 改成两行裸锁：`std::lock_guard l1(from.mtx); std::lock_guard l2(to.mtx);`，再用上面的 `-fsanitize=thread` 命令编译运行，TSan 会当场轰出红色的 **`WARNING: ThreadSanitizer: lock-order-inversion (potential deadlock)`** 并精确指向这两行代码！（测试完记得按 `Ctrl+C` 并改回 `std::scoped_lock`）。

---

### 3.4 实验 3（C++17 对照短例）：`std::thread` 账本不变量、独立错误槽与启动失败收尾

本课实验 1、2 使用了 **C++20 的 `std::jthread`**（析构自动 `join`）。而在 **C++17 主线**中，`std::thread` 析构时若仍处于 `joinable()` 状态会直接触发 `std::terminate()`。下面这段 C++17 短例演示三个工程必备写法：① 同一把 `mutex_` 保护双字段不变量；② 每个工作线程独享一个 `std::exception_ptr` 错误槽（异常不能越过线程入口）；③ 第二个线程创建失败时，必须先 `first.join()` 再重抛异常（绝不能对按 `[&]` 借用局部变量的线程随手 `detach()`）。

```cpp
// C++17：锁保护的是“条数与总额一起变化”这条规则。
#include <exception> // exception_ptr 在 join 后把工作线程错误交回主线程。
#include <iostream>
#include <mutex>     // lock_guard 用作用域管理 mutex 的所有权。
#include <stdexcept>
#include <thread>
#include <utility>

class Ledger {
    std::mutex mutex_;
    int count_ = 0;
    int total_ = 0;
public:
    void add_two() {
        std::lock_guard<std::mutex> guard(mutex_);
        // 两次修改必须在同一个临界区，读者才不会看见半次更新。
        ++count_;
        total_ += 2; // 本例最多更新 2000 次，不会溢出 int。
    }
    std::pair<int, int> snapshot() {
        std::lock_guard<std::mutex> guard(mutex_);
        // 返回值是副本；不能返回解锁后仍指向成员的引用。
        return {count_, total_};
    }
};

int main() {
    try {
        Ledger ledger; // 它必须比借用它的两个线程活得久。
        std::exception_ptr error1, error2; // 每个线程只写自己的槽。
        auto work = [&](std::exception_ptr& error) {
            try {
                for (int i = 0; i < 1000; ++i) {
                    ledger.add_two();
                    const auto state = ledger.snapshot();
                    if (state.second != state.first * 2)
                        throw std::logic_error("broken invariant");
                }
            } catch (...) {
                error = std::current_exception(); // 异常不越过线程入口。
            }
        };
        std::thread first([&] { work(error1); });
        std::thread second; // 尚未关联执行线程，析构安全。
        try {
            second = std::thread([&] { work(error2); });
        } catch (...) {
            // 第二个线程创建失败时，第一个仍按有限循环完成。
            first.join();
            throw;
        }
        first.join();
        second.join(); // 两个 join 之后才读取错误槽和最终快照。
        if (error1) std::rethrow_exception(error1);
        if (error2) std::rethrow_exception(error2);
        const auto state = ledger.snapshot();
        if (state != std::make_pair(2000, 4000))
            throw std::logic_error("wrong final state");
        std::cout << "count=" << state.first << " total=" << state.second << '\n';
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

**预期输出**（退出码 `0`）：`count=2000 total=4000`

| 执行阶段 | 持锁 同步状态 | 共享状态 (`count_`, `total_`) | 并发结论 |
| :--- | :--- | :--- | :--- |
| `first` 调 `add_two()` 解锁 | 持锁后释放 | `(1, 2)` | 解锁与后续成功加锁建立 `synchronizes-with` |
| `second` 抢先插队 `add_two()` | 持锁后释放 | `(2, 4)` | `first` 的 `snapshot()` 不保证读到自己刚写的那一笔 |
| `first` 调 `snapshot()` | 持锁读取副本 | 返回 `(2, 4)` | 按值拷贝保证比例 `total == count * 2` 成立 |
| 若 `second` 构造抛异常 | `catch` 捕获 | `first` 继续有限循环 | 必须先 `first.join()` 再 `throw`（且绝不持账本锁 `join`） |
| 双 `join()` 完成 | 线程完成同步已建立 | `(2000, 4000)` | 主线程在 `join()` 后才读 `error1` `error2`，两槽无并发冲突 |

> [!note] 验证与版本边界说明
> - **本机 Windows 已验证（C++17）**：`g++ (GCC) 13.1.0` 使用 `-std=c++17 -O0 -g -Wall -Wextra -Wpedantic -pthread` 编译运行通过（退出码 `0`）。
> - **验证范围**：仅覆盖双有限工作线程正常路径；未强制注入线程创建失败，未在 Windows 上运行 `-fsanitize=thread`（TSan 需在 Linux/Clang 等支持平台实测），单次运行通过不能证明无数据竞争或无 UB。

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
  2. **重入自死锁 锁顺序反转死锁**：用户回调里面可能又去调用了你这个类的另一个加锁公有方法（直接自死锁），或者去锁了外部的另一把锁 `M_ext`（而别的线程正持着 `M_ext` 等你的 `m_`），瞬间死锁。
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

## 巩固自测与动手改写

本节检查题均为教学自编，依据来自 C++17 工作草案 N4659（4.7 数据竞争、33.3.2 `thread`、`join` 与析构、33.4.3 `mutex` 与 `lock_guard`）。先独立作答，再展开核对。

### CON-02-Q01 · 新学

> [!question] 检查 1/6
> 数据竞争为什么不能只解释成两个 `++` 偶尔互相覆盖？

> [!tip]- 回答后核对
> 普通共享对象的冲突访问若至少一个是写且没有 `happens-before`，同步规则不成立时构成数据竞争，程序行为未定义；少算只是某次机器执行可能呈现的现象，不是语言承诺。应从访问路径和同步关系证明正确，不运行竞争反例来猜结果。

- [ ] 能独立回答，并说明适用边界。

### CON-02-Q02 · 新学

> [!question] 检查 2/6
> `Ledger` 为什么把 `count_` 和 `total_` 的修改放在同一个临界区？分别加锁够吗？

> [!tip]- 回答后核对
> 同一临界区使条数和金额作为一次业务更新对外可见，`snapshot()` 不会看到半次更新。若两次修改分别解锁再加锁，可能没有数据竞争，但读者会看到不满足 `total == 2 * count` 的混合状态；线程安全还包括跨字段不变量。

- [ ] 能独立回答，并说明适用边界。

### CON-02-Q03 · 巩固

> [!question] 检查 3/6
> `first` 调用 `add_two()` 后，`snapshot()` 为什么可能看到 `(2, 4)`，而不是 `(1, 2)`？

> [!tip]- 回答后核对
> `add_two()` 返回时已解锁，`second` 可在 `first` 再次获得 `snapshot()` 的锁前完成另一笔记录。因此快照只保证自身条数与总额对应同一受保护状态，不保证恰好是本线程刚写后的版本，也不保证永远最新。

- [ ] 能独立回答，并说明适用边界。

### CON-02-Q04 · 复习

> [!question] 检查 4/6
> 返回锁内读取的 `std::pair` 值与返回成员引用有什么寿命和同步差别？

> [!tip]- 回答后核对
> `pair` 是独立副本，解锁后读取副本不再访问共享成员；成员引用仍指向账本，调用者在锁外使用会绕过同步协议，也不能超过账本寿命。RAII 锁只保护作用域内的访问，不自动延长引用的保护期。

- [ ] 能独立回答，并说明适用边界。

### CON-02-Q05 · 新学

> [!question] 检查 5/6
> 第二个 `std::thread` 创建失败，为什么必须先 `first.join()`？为什么不能随手 `detach()`？

> [!tip]- 回答后核对
> `first` 可能已经运行并借用 `ledger`。仍 `joinable` 的 `std::thread` 析构会 `terminate`；`detach()` 会让 `main` 失去对借用对象寿命的约束。`first` 的循环有限，所以失败路径可 `join()` 后再传播错误；`join()` 时不得持有 `first` 需要的账本锁。

- [ ] 能独立回答，并说明适用边界。

### CON-02-Q06 · 巩固

> [!question] 检查 6/6
> 两个 `std::exception_ptr` 为什么不用共用一把锁？主线程外层 `catch` 能否直接捕获工作线程异常？

> [!tip]- 回答后核对
> 两个工作线程分别只写 `error1` 和 `error2`，`main` 在各自线程 `join()` 后才读，读写由完成同步隔开，不存在同槽并发访问。工作线程异常不会自动跨线程栈传播，必须在入口 `catch` 保存，再在 `join()` 后 `rethrow_exception`；若多个线程写同一槽就要另行同步。

- [ ] 能独立回答，并说明适用边界。

### CON-02-EX · 动手改写练习

基于上文**实验 3（C++17 `Ledger` 双线程账本示例）**的代码进行改写：

> [!question] 一个练习
> 将 `add_two()` 改为 `add(int amount)`，两个线程各提交 `1000` 笔金额 `2` 与 `3`。验收 `count = 2000`、`total = 5000`；保留一致快照和线程创建失败收尾，解释原两倍断言应如何调整。

> [!hint]- 卡住时先看提示
> 思路：把固定 `+2` 改成参数 `amount`，两个线程各自循环 `1000` 次分别传 `2` 和 `3`。先手算出预期 `count = 2000` 与 `total = 5000`，再保留加锁保护并验证一致快照。

> [!tip]- 参考方法与验收
> 把成员函数改为 `add(int amount)`，在同一 `std::lock_guard<std::mutex>` 作用域内执行 `++count_` 与 `total_ += amount`，两个线程入口分别调用 `add(2)`、`add(3)`。删除线程内 `total == 2 * count` 的专用断言，因为金额不再固定；可检查本例正金额下 `2 * count <= total && total <= 3 * count` 的必要条件，但最终仍要在两个 `join()` 后精确核对 `(2000, 5000)`，范围断言不能证明没有漏账。`snapshot()` 继续按值返回；错误槽、第二次启动失败时的 `first.join()` 都保留。

### 自测记录

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| CON-02-Q01 |  |  |  |
| CON-02-Q02 |  |  |  |
| CON-02-Q03 |  |  |  |
| CON-02-Q04 |  |  |  |
| CON-02-Q05 |  |  |  |
| CON-02-Q06 |  |  |  |
| CON-02-EX |  |  |  |

0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [易混辨析] `std::lock_guard` `std::unique_lock` `std::scoped_lock` 有什么区别？分别怎么选？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：三者都是 `<mutex>` 里的 RAII 锁守卫；单锁且无需手动解锁优先 `lock_guard`，需要延迟加锁 手动解锁 移动所有权或配合条件变量用 `unique_lock`，需要同时锁多把互斥量优先用 C++17 的 `scoped_lock`。
> - **原理解释**：`std::lock_guard`（C++11）最轻量，只在构造时 `lock()` 析构时 `unlock()`，不支持手动解锁和移动。`std::unique_lock`（C++11）内部多维护一个 `bool` 标志记录当前是否持有锁，因此支持 `std::defer_lock` `unlock()` `std::move` 以及 `std::condition_variable::wait()`（`<condition_variable>`）。`std::scoped_lock`（C++17）支持可变参数模板同时锁定多个互斥量，内部调用死锁避免算法，且同样支持只锁 1 个互斥量。
> - **常见误区**：误以为 `scoped_lock` 可以直接传给 `condition_variable::wait()`，或者以为 `lock_guard` 能在作用域中间调用 `unlock()` 提前释放锁；这两者都无法通过编译。

### 2. [基础必答] 死锁产生的四个必要条件是什么？工程中最常用哪些手段打破？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：四个必要条件是**互斥、占有且等待、不可剥夺、循环等待**；破坏其中任意一个就能预防死锁，工程中最常用的是打破“循环等待”。
> - **原理解释**：当两个线程各自持有一把锁并等待对方手里的锁时，四个条件同时成立即死锁。实际写 C++ 代码时，互斥通常无法放弃，最直接可落地的做法有三种：一是对多把锁规定**全局统一的加锁顺序**（固定锁层级或按地址大小排序）；二是使用 C++17 的 `std::scoped_lock(m1, m2)` 或 C++11 的 `std::lock(m1, m2)` 一次原子性地避免死锁；三是缩短持锁范围，避免持锁调用未知的外部回调函数。
> - **常见误区**：以为只要把锁都换成 RAII 守卫就不会死锁；RAII 解决的是“忘记解锁或异常导致锁泄漏”，解决不了多锁交叉获取造成的循环等待死锁。

### 3. [基础必答] `std::defer_lock` `std::adopt_lock` `std::try_to_lock` 三个标签有什么作用？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：它们都是 `<mutex>` 中的空标记类型实例，用来告诉锁守卫“构造时要不要立刻加锁、以及采用哪种方式接管锁”。
> - **原理解释**：`std::defer_lock`（配合 `unique_lock`）表示构造时不加锁，后续再由代码手动调用 `lock()` 或交给 `std::lock()` 统一锁定。`std::adopt_lock`（可用于 `lock_guard` `unique_lock` `scoped_lock`）表示当前线程**已经持有**该互斥量，守卫只需接管所有权并在析构时负责解锁。`std::try_to_lock`（配合 `unique_lock`）表示构造时调用非阻塞的 `try_lock()`，之后必须通过 `lk.owns_lock()` 判断是否抢到锁，抢不到不会阻塞。
> - **常见误区**：在还没加锁的情况下错误传入 `std::adopt_lock`，导致析构时对未拥有的互斥量调用 `unlock()`，触发未定义行为。

### 4. [易混辨析] `std::recursive_mutex` 什么时候用？为什么大多数工程师不推荐滥用它？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`std::recursive_mutex`（`<mutex>`，C++11）允许**同一线程**多次加锁而不自锁，但通常会掩盖设计混乱和对象不变量被破坏的问题，因此工程上应尽量避免。
> - **原理解释**：普通 `std::mutex` 在同一线程内重复 `lock()` 是未定义行为（常表现为直接卡死）；递归锁内部会记录持有线程 ID 和加锁计数，同一线程必须对应 `unlock()` 相同次数才会真正释放。问题在于，需要递归加锁往往说明公有函数之间互相调用，内层函数假设对象状态有效而外层函数可能正修改到一半；更好的做法是把真正干活的无锁逻辑拆成私有 `xxx_locked()` 辅助函数，由公有入口统一加一次普通 `std::mutex`。
> - **常见误区**：以为 `recursive_mutex` 可以用来解决不同线程之间的死锁；它只防“同一线程重入自己”，对跨线程的 AB-BA 循环等待毫无帮助。

### 5. [机制追问] 为什么说“临界区要尽量小，绝不要持锁做 I/O 或调用未知回调”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：持锁时间越长，其他线程竞争阻塞就越严重，吞吐量急剧下降；而持锁调用未知回调极易引发隐蔽的死锁或重入故障。
> - **原理解释**：文件读写、网络 `send` `recv`、`sleep` 等操作可能阻塞数毫秒甚至更久，把它们放进 `std::lock_guard` 保护范围内会把多线程程序退化成串行排队。更危险的是在持锁时调用外部传入的回调函数或虚函数：如果回调内部反过来又申请同一把锁或另一把与当前锁成环的锁，就会直接死锁。常规做法是“锁内只拷贝或摘取必要数据，解锁后再做耗时处理与回调”。
> - **常见误区**：为了省一次拷贝，直接把受互斥量保护的内部元素引用或指针返回给锁外使用；解锁后其他线程可能修改或扩容容器，导致锁外持有悬空引用。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-01_线程管控jthread与stop_token协作取消]]
- **下一课**：[[CON-03_shared_mutex读写锁与call_once单例初始化]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

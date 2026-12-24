---
id: CON-04
title: condition_variable 防虚假唤醒与阻塞队列
aliases:
  - CON-04
  - condition_variable条件变量
  - 虚假唤醒与阻塞队列
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.4.1 Waiting for an event or other condition"
  - "ISO/IEC 14882:2020 [thread.condition]"
prerequisites:
  - "[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - condition_variable
  - spurious-wakeup
  - blocking-queue
  - producer-consumer
---

# CON-04：condition_variable 防虚假唤醒与阻塞队列

> [!abstract] 🧭 本课定位
> 学完本课，你能透彻讲清 `std::condition_variable` 为什么必须搭配 `std::unique_lock` 与循环谓词，彻底杜绝虚假唤醒（Spurious Wakeup）与唤醒丢失（Lost Wakeup），并亲手实现支持优雅停机排干存量的工业级阻塞队列。
> - **跨科联动**：[[CON-01_线程管控jthread与stop_token协作取消]] · [[CON-08_细粒度双锁虚节点线程安全队列设计]]
> - **上一课**：[[CON-03_shared_mutex读写锁与call_once单例初始化]] ｜ **下一课**：[[CON-05_future_promise_packaged_task与并发超时]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

当消费者线程等待生产者线程往队列里投递任务时，如果我们只懂互斥锁 `std::mutex`，通常会掉进下面两个极端泥潭：

- **方案 A（忙等轮询 Busy-Waiting）**：在 `while (true)` 里不断加锁检查 `if (!q.empty())`。这会让一个 CPU 核心 100% 空转烧电，且消费者高频抢锁会严重阻塞生产者入队。
- **方案 B（定时睡眠 `sleep_for(50ms)`）**：没数据时解锁睡 50 毫秒再查。睡太短依然浪费 CPU，睡太长则会导致哪怕数据第 1 毫秒就到了，消费者也要白等 49 毫秒（高延迟）。

**条件变量（`std::condition_variable`）的核心思路**：把“轮询”变成**“带门铃的候客室”**。队列为空时，消费者原子地交出钥匙并进入内核休眠（0% CPU）；生产者放好数据后按一下门铃（`notify_one()`），内核立刻唤醒消费者取数据。

但切记一条生死攸关的直觉：**门铃本身是不记账的（无状态）！** 如果消费者还没躺进候客室，生产者就已经按完门铃走了，铃声会直接消散在空气里。因此，条件变量永远必须与**“账本（共享状态变量）+ 门锁（`std::mutex`）”**三者铁板一块绑定使用。

> [!summary] ⚡ 核心结论
> 1. **`cv.wait(lk, pred)` 必须带谓词**：底层等价于 `while (!pred()) cv.wait(lk);`，同时防御**操作系统虚假唤醒**与**多消费者中途抢占**。
> 2. **等待方必须传 `std::unique_lock`**：因为 `wait()` 内部要反复执行“解锁休眠 $\rightarrow$ 被唤醒后重新加锁”，而 `std::lock_guard` 不具备中途手动解锁能力。
> 3. **防唤醒丢失（Lost Wakeup）铁律**：生产者修改条件状态（哪怕该状态是 `std::atomic<bool>`）也**必须加同一把互斥锁**，否则通知可能恰好卡在消费者“检查为假”与“挂入等待队列”的缝隙里永久丢失。
> 4. **先解锁，再通知**：生产者在修改完共享状态后，应当先离开锁作用域释放 `mutex`，再调用 `notify_one()`，避免被唤醒的消费者刚上 CPU 就撞锁二次休眠。

---

## 二、核心原理分步讲透

### 2.1 `wait()` 的“原子解锁-休眠”与唤醒全流程

很多初学者疑惑：消费者明明先把 `mutex` 锁住了，如果它直接带着锁去睡觉，生产者不就永远拿不到锁、永远放不进数据了吗？

这正是 `cv.wait(lk, pred)` 最精妙的设计——它把**“释放互斥锁”**和**“将当前线程挂入内核等待队列”**合并成了一个不可分割的原子动作：

```mermaid
sequenceDiagram
    participant C as "Consumer (消费者)"
    participant M as "std::mutex (互斥锁)"
    participant CV as "condition_variable (内核等待队列)"
    participant P as "Producer (生产者)"

    C->>M: "1. unique_lock lk(m) 获取互斥锁"
    C->>C: "2. 首次检查谓词 !q.empty() == false"
    C->>CV: "3. 原子释放锁 M 并挂入内核 Futex 等待队列"
    Note over C,CV: "消费者彻底挂起休眠 (0% CPU 占用)"
    P->>M: "4. lock_guard lk(m) 获取同一把锁"
    P->>P: "5. q.push(data) 修改共享状态"
    P->>M: "6. 离开作用域提前释放锁 M"
    P->>CV: "7. notify_one() 唤醒 1 个等待线程"
    CV-->>C: "8. 内核将消费者移回就绪队列"
    C->>M: "9. wait() 返回前在内部重新获取锁 M"
    C->>C: "10. 循环复检谓词 !q.empty() == true，安全出队!"
```

### 2.2 为什么必须用 `while`（谓词）而绝不能用 `if`？

如果把等待写成 `if (q.empty()) cv.wait(lk);`，程序在高并发下必定崩溃（对空队列调用 `front()`），原因有两个：

1. **操作系统虚假唤醒（Spurious Wakeup）**：
   - 在 Linux 底层，`pthread_cond_wait` 基于 `futex` 系统调用实现。当进程收到 POSIX 信号（如 `EINTR`）或多核 CPU 唤醒裁决时，操作系统允许线程在**没有任何人调用 `notify`** 的情况下突然从 `wait()` 醒来。
   - 这不是操作系统 Bug，而是 POSIX 与 C++ 标准为了换取内核锁实现的极致性能而显式允许的行为。
2. **多消费者抢占（Stealing Wakeup / 被截胡）**：
   - 假设消费者 C1 正在睡眠，生产者放入 1 个元素后先解锁、再调用 `notify_one()`。
   - 在 C1 从内核态醒来、准备在步骤 9 重新抢 `mutex` 的几微秒间隙里，一个刚路过的消费者 C2 恰好先抢到了 `mutex` 并把那唯一的元素取走了！
   - 当 C1 终于拿到锁从 `wait()` 内部醒来时，队列早就又空了。只有用 `while (!pred())` 循环复检，C1 才能发现队列已空并乖乖继续睡回去。

### 2.3 唤醒丢失（Lost Wakeup）：为什么 `atomic<bool>` 也必须加锁？

有人认为：“既然 `bool ready` 只是个标志位，我把它改成 `std::atomic<bool> ready{false}`，生产者不加 `mutex` 直接 `ready = true; cv.notify_one();` 不更快吗？”

**绝对不行！** 请看下面这张致命的时序交错表：

| 时间帧 | ❌ 错误：生产者不加锁直接改 `atomic<bool> ready` | ✅ 正确：生产者加同一把 `mtx_` 修改状态 |
| :--- | :--- | :--- |
| **T1** | 消费者持锁检查 `ready == false`，准备调用底层的 `wait(lk)` | 消费者持锁检查 `ready == false`；生产者尝试加锁 `mtx_` 被阻塞在门外 |
| **T2** | **【致命插队】** 生产者无锁执行 `ready.store(true)` | 消费者进入 `cv.wait(lk)`：原子释放 `mtx_` 并挂入内核等待队列 |
| **T3** | 生产者立即调用 `cv.notify_one()`——**此时消费者还没挂入等待队列，信号直接空放丢失！** | 生产者终于拿到 `mtx_`，修改 `ready = true` 并释放 `mtx_` |
| **T4** | 消费者这才执行 `wait(lk)` 挂入等待队列入睡 $\rightarrow$ **永久死锁（Lost Wakeup）！** | 生产者调用 `cv.notify_one()` $\rightarrow$ **消费者已在队列中，被 100% 精准唤醒！** |

问题的本质在于：消费者**“步骤 2 检查条件为假”**到**“步骤 3 原子解锁并入队休眠”**这两步之间，靠的是**持有 `mtx_` 互斥锁**来封死时间窗。如果生产者不拿这把锁，就会直接刺穿这个保护窗！

### 2.4 `notify_one()` vs `notify_all()` 与条件变量选型对比

| 原语 / 接口 | 核心行为与适用场景 | 潜在风险 | 工业级最佳实践 |
| :--- | :--- | :--- | :--- |
| `notify_one()` | 仅从等待队列唤醒 **1 个**线程；适用于单任务入队 | 若不同等待条件混用同一个 CV，可能唤错角色 | **一类条件独立配一个 CV**；单任务入队首选 |
| `notify_all()` | 广播唤醒**所有**等待线程；适用于队列关闭 `close()`、全局配置就绪 | **惊群效应（Thundering Herd）**：几十个线程同时醒来抢一把锁 | 仅在一次性状态广播或队列关闭时使用 |
| `std::condition_variable` | 只能搭配 `std::unique_lock<std::mutex>` | 不支持 C++20 `std::stop_token` 自动中断 | 零额外开销，95% 场景的默认首选 |
| `std::condition_variable_any` | 可搭配任意自定义锁，且 `wait` 原生支持传入 `std::stop_token` | 内部额外维护一把自旋/互斥锁，开销略高 | 配合 `std::jthread` 协作取消阻塞等待时使用 |

### 2.5 渐进过渡：从“单槽”到“两格环形有界队列”

写有界队列前，先遮住数组，只想象**一个只能放 1 个整数的槽位**。只记两个状态：`full`（槽里有没有值）和 `closed`（以后还接不接收）。注意整数 `0` 也是合法业务值，**不能**用 `0` 或 `-1` 当空槽哨兵。

| 当前状态 | 放一个值 `push` | 取一个值 `pop` |
| :--- | :--- | :--- |
| 开着，空 | 放入，改成满 | 等待（`readable_`） |
| 开着，满 | 等待（`writable_`） | 取出，改成空 |
| 关闭，满 | 拒绝（返回 `false`） | 取走剩下的值（排空） |
| 关闭，空 | 拒绝（返回 `false`） | 返回 `std::nullopt`，结束 |

从表中直接读出两条谓词：放的人只在“开着且满”时等，故结束等待的谓词是 **`closed || !full`**；取的人只在“开着且空”时等，故谓词是 **`closed || full`**。谓词为真只表示“可以继续往下判断”，关闭时生产者仍须拒绝写入。

**预测**：槽里有 `7`，另一个 `push(8)` 请求已在 `writable_` 上等待。此时先完成 `close()`，再让双方继续。最终能取出几个值？

> [!question]- 对照表格最后两行
> 只能取到 **`7`**。`close()` 通知两端后，等待中的 `push(8)` 醒来看到 `closed == true`，直接返回失败；消费者取完 `7` 后再 `pop()` 才得到 `std::nullopt`。且仅发通知不代表消费者已退出，销毁队列前仍须 `join()`。

**从单槽过渡到两格环形队列**：把 `full` 拆成容量（`data_.size() == 2`）和已有个数 `size_`。`!full` 变成 `size_ < data_.size()`，`full` 变成 `size_ != 0`，等待与关闭规则完全不变。队尾写入位置用 **`(head_ + size_) % data_.size()`** 取余绕回，队首弹出后 **`head_ = (head_ + 1) % data_.size()`**。满时该公式会指回队首，因此必须先由容量谓词保证 `size_ < data_.size()`。

**最低通关**：能判断单槽状态下双方何时等待、何时退出，并手算一次环形队列的取余绕回下标。

> [!note]- 🔎 进阶拓展：有界队列为何必须拆成两个 `condition_variable`？
> 如果你要实现容量上限为 `N` 的**有界阻塞队列（Bounded Blocking Queue）**，队列满时生产者也要 `wait` 等待空位。此时**绝不能只用一个 `cv_` 配合 `notify_one()`**！
> - **死锁推演**：假设容量为 1，生产者 P1 塞满后，生产者 P2 因队满睡在 `cv_` 上；随后消费者 C1 取走元素后，消费者 C2 因队空也睡在同一个 `cv_` 上。若 C1 出队后调用 `cv_.notify_one()`，内核如果不小心唤醒了同为消费者的 C2，C2 发现队空继续睡，而真正该醒来的生产者 P2 却没人叫醒，全场永久死锁！
> - **标准解法**：有界队列必须拆成两个条件变量——`not_empty_cv_`（由生产者 `push` 后调用 `notify_one` 专叫消费者）与 `not_full_cv_`（由消费者 `pop` 后调用 `notify_one` 专叫生产者）。

---

## 本章用到的头文件、系统调用与命令参数速查

### 头文件与 C++/POSIX 接口速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、关键参数与返回值（含失败/`-1`/`errno`） | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::condition_variable` | `<condition_variable>`（C++11，底层 `pthread_cond_t`） | 等待/通知原语；**只能配 `std::unique_lock<std::mutex>`**，不支持 `stop_token` | 门铃无状态！修改共享谓词状态（哪怕是 `atomic<bool>`）**也必须加同一把 `mutex`** 防 Lost Wakeup |
| `wait(lk, pred)` | `<condition_variable>`（C++11） | 等价于 `while (!pred()) wait(lk);`——原子解锁并挂起，唤醒后自动重锁并复检谓词 | **铁律**：绝不能用 `if` 代替 `while`/谓词，以防御虚假唤醒与多消费者抢占 |
| `wait_for(lk, rel_time, pred)` / `wait_until(lk, abs_time, pred)` | `<condition_variable>`（C++11） | 带超时的谓词等待；返回 `bool`（`true` 表谓词成立，`false` 表超时且谓词仍假） | 无谓词版遇虚假唤醒会误返 `no_timeout`；`wait_until` 务必配 **`steady_clock`**（严禁用 `system_clock`） |
| `notify_one()` / `notify_all()` | `<condition_variable>`（C++11） | `notify_one` 唤醒 1 个等待者（单任务入队）；`notify_all` 唤醒全部（队列 `close()` 广播） | 建议**先释放锁再通知**；有界队列须拆为 `readable_` 和 `writable_` 两个 CV，防止 `notify_one` 唤错角色死锁 |
| `std::queue<T>` / `std::array<T, 2>` | `<queue>` / `<array>`（C++98/11） | 实验 1 无界队列底层用 `queue`；实验 2（C++17）有界环形队列用定长 `array<int, 2>` | 环形下标推进用 `(head_ + size_) % data_.size()`，须先由容量谓词保证未满 |
| `std::optional<int>` / `std::nullopt` | `<optional>`（**C++17**） | 区分合法业务值（如 `0`、负数）与“队列已关闭且空”（`std::nullopt`） | C++11/14 需改用 `bool pop(T& out)` 或 `std::shared_ptr<T>` |
| `std::jthread` vs `std::thread` | `<thread>`（**C++20** vs C++11） | 实验 1 用 C++20 `std::jthread`；实验 2 用 **C++17 `std::thread`** + `std::exception_ptr` | `close()` 后仍必须 `join()` 所有工作线程再销毁队列对象 |
| `std::lock_guard` / `std::unique_lock` / `std::mutex` | `<mutex>`（C++11；C++17 支持 CTAD） | `wait` 端必用 `unique_lock`；`push`/`close` 端用 `lock_guard` 锁住状态更新后提前释放 | C++17 可用 `lock.unlock()` 在 `notify_one()` 前显式释放锁 |
| `std::atomic<long long>` / `std::cout` / `std::vector` / `std::exception_ptr` / `std::runtime_error` / `assert` | `<atomic>` / `<iostream>` / `<vector>` / `<exception>` / `<stdexcept>` / `<cassert>` | 消费者原子累加校验和 / 输出结果 / 托管消费者线程 / 跨线程异常传递 / `P069` 断言验收 | `assert` 在 `NDEBUG` 下会被剔除，验证时勿定义 `NDEBUG` |

### 命令与参数拆解表

| 命令 / 参数 | 作用与关键说明 |
| :--- | :--- |
| `mkdir -p ~/cs-lab/con-04 && cd ~/cs-lab/con-04` | 递归建目录并进入 |
| `g++ -std=c++20 -O2 -pthread con04_cv_queue.cpp -o con04 && ./con04` | `-std=c++20` 启用 `jthread` 与 CTAD；`-O2` 二级优化；`-pthread` 链接线程库；`&& ./con04` 立即运行 |
| `g++ -std=c++17 -O0 -g -Wall -Wextra -Wpedantic -pthread` | 实验 2 的 Windows C++17 对照编译参数 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

我们将分模块拆解一个工业级阻塞队列 `BlockingQueue<T>`（包含入队、阻塞出队、优雅停机排干存量三大核心模块），然后再拼装成完整代码编译验证。

### 3.1 核心模块逐段拆解

#### 模块 1：生产者入队 `push()` —— 为什么要先用花括号解锁再 `notify_one()`？

```cpp
void push(T value) {
    {
        std::lock_guard lk(mtx_);
        if (closed_) return;           // 队列已关闭则拒绝新任务入队
        queue_.push(std::move(value)); // 移动入队，都在 mtx_ 保护下完成
    } // <--- 关键设计：花括号结束，lk 提前析构释放 mtx_！
    cv_.notify_one(); // 在锁外按门铃，每次入队只唤醒 1 个消费者
}
```

- **如果不写内层花括号会怎样？** 如果在持有 `mtx_` 时调用 `cv_.notify_one()`，被唤醒的消费者一旦立刻在另一个 CPU 核上调度运行，它的 `wait()` 内部第一件事就是抢 `mtx_`，结果发现锁还在生产者手里，只能当场二次休眠（称为 *Hurry up and wait* 性能退化）。

#### 模块 2：消费者出队 `wait_and_pop()` —— 谓词怎么写？怎么保证存量不丢？

```cpp
bool wait_and_pop(T& out) {
    std::unique_lock lk(mtx_);
    // 谓词含义：只要“队列非空”或者“队列已收到关闭指令”，就停止睡眠往下走
    cv_.wait(lk, [this] { return !queue_.empty() || closed_; });

    // 关键顺序：必须先判 queue_.empty()，绝不能先判 if (closed_) return false!
    if (queue_.empty()) return false;

    out = std::move(queue_.front());
    queue_.pop();
    return true;
}
```

- **为什么第 8 行只判断 `if (queue_.empty())`？**
  能越过第 5 行 `cv_.wait` 往下走，说明 `!queue_.empty() || closed_` 必定为真。如果此时 `queue_.empty()` 为真，那唯一的可能就是 `closed_ == true` 且**存量数据已经全部被取空了**，此时才安全返回 `false` 让消费者线程退场！这样哪怕生产者调了 `close()`，队列里残余的几千条存量任务也会被 100% 消费干净。

#### 模块 3：优雅停机 `close()` —— 为什么必须持锁置位 + `notify_all()`？

```cpp
void close() {
    {
        std::lock_guard lk(mtx_);
        closed_ = true; // 必须在同一把 mtx_ 保护下置位，封死 Lost Wakeup 时间窗
    }
    cv_.notify_all();   // 关闭是全局广播，必须唤醒所有休眠消费者让它们看到 closed_ == true
}
```

### 3.2 完整可运行实验：分步命令与逐项解读

本实验启动 1 个生产者推送 `1..10000`，同时启动 3 个消费者并发争抢并累加，最后调用 `close()` 验证存量 100% 排空且 3 个消费者全部优雅退出。

#### 步骤 1：创建本课实验目录

```bash
mkdir -p ~/cs-lab/con-04 && cd ~/cs-lab/con-04
```

- **参数与符号解释**：
  - `mkdir -p`：递归创建目录，若父目录 `~/cs-lab` 不存在则一并创建，已存在也不会报错。
  - `&&`：Shell 逻辑与连接符，仅当前一条创建命令返回成功（退出码 `0`）时，才执行后面的 `cd` 切换目录。

#### 步骤 2：写入完整拼装源码 `con04_cv_queue.cpp`

将以下完整源码保存为 `~/cs-lab/con-04/con04_cv_queue.cpp`：

```cpp
// 文件名: con04_cv_queue.cpp
#include <atomic>
#include <condition_variable>
#include <iostream>
#include <mutex>
#include <queue>
#include <thread>
#include <vector>

template <typename T>
class BlockingQueue {
public:
    void push(T value) {
        {
            std::lock_guard lk(mtx_);
            if (closed_) return;
            queue_.push(std::move(value));
        } // 锁在此处提前释放
        cv_.notify_one();
    }

    bool wait_and_pop(T& out) {
        std::unique_lock lk(mtx_);
        cv_.wait(lk, [this] { return !queue_.empty() || closed_; });
        // 先排干存量：只要队列里还有元素，哪怕 closed_ 为 true 也继续取出消费
        if (queue_.empty()) return false;
        out = std::move(queue_.front());
        queue_.pop();
        return true;
    }

    void close() {
        {
            std::lock_guard lk(mtx_);
            closed_ = true;
        }
        cv_.notify_all(); // 广播唤醒全体消费者线程走优雅退出分支
    }

private:
    std::mutex mtx_;
    std::queue<T> queue_;
    std::condition_variable cv_;
    bool closed_{false};
};

int main() {
    BlockingQueue<int> bq;
    std::atomic<long long> total_sum{0};
    constexpr int kItems = 10000;

    {
        // 启动 3 个消费者线程并发抢占同一个队列
        std::vector<std::jthread> consumers;
        consumers.reserve(3);
        for (int c = 0; c < 3; ++c) {
            consumers.emplace_back([&] {
                int val = 0;
                while (bq.wait_and_pop(val)) {
                    total_sum.fetch_add(val, std::memory_order_relaxed);
                }
            });
        }

        // 启动 1 个生产者推送 1..10000，推完立刻调用 close()
        std::jthread producer([&] {
            for (int i = 1; i <= kItems; ++i) {
                bq.push(i);
            }
            bq.close();
        });
    } // 离开作用域，producer 与 3 个 consumers 的 jthread 均自动 join 汇合

    long long expected = 1LL * kItems * (kItems + 1) / 2;
    std::cout << "[BlockingQueue] 3 消费者合计 = " << total_sum.load()
              << " (高斯求和预期 = " << expected << ")\n";
    return 0;
}
```

#### 步骤 3：编译并运行实验程序

```bash
g++ -std=c++20 -O2 -pthread con04_cv_queue.cpp -o con04 && ./con04
```

- **编译参数逐个解释**：
  - `-std=c++20`：启用 C++20 标准（本代码使用了 C++20 的 `std::jthread` 自动汇合线程与 CTAD 类模板参数推导 `std::lock_guard lk(mtx_)`）。
  - `-O2`：开启二级编译优化，让指令流水线与内联更贴近线上真实高并发调度速度，更容易暴露潜在竞态。
  - `-pthread`：同时在编译期定义多线程宏并在链接期链入 POSIX 线程库 `libpthread`（Linux 下使用 `std::thread` 与 `std::condition_variable` 必加）。
  - `-o con04`：指定生成的二进制可执行文件名为 `con04`。
- **预期输出与核对要点**：

```text
[BlockingQueue] 3 消费者合计 = 50005000 (高斯求和预期 = 50005000)
```

- **结果解读**：
  - `3 消费者合计 = 50005000` 与 $10000 \times 10001 / 2$ 分毫不差，证明**既没有一个元素被重复消费，也没有在 `close()` 时漏掉任何存量元素**。
  - 程序能够干脆利落地返回终端提示符（没有卡死），证明 `close()` 的 `notify_all()` 成功唤醒了所有睡在 `wait()` 上的消费者并完成了 `join()`。

### 3.3 动手小改动实验（亲手复现线上故障）

1. **复现 `close()` 误用 `notify_one()` 导致进程卡死**：
   - 把 `close()` 里的 `cv_.notify_all();` 改成 `cv_.notify_one();`，重新执行步骤 3。
   - **现象**：你会发现程序大概率**永远卡死无法退回命令行**（按 `Ctrl+C` 终止）。因为只叫醒了 1 个消费者，另外 2 个消费者永远睡死在内核 `futex` 队列里，导致 `jthread` 析构 `join()` 无限等待。
2. **复现 `if (closed_)` 顺序写反导致存量数据丢失**：
   - 把 `wait_and_pop()` 里的 `if (queue_.empty()) return false;` 改成 `if (closed_) return false;`，重新编译运行。
   - **现象**：打印出的合计值常常远小于 `50005000`——因为生产者一调用 `close()`，消费者看到 `closed_ == true` 立刻罢工退场，队列里还没取完的存量数据直接被丢弃了！

### 3.4 实验 2（C++17 对照短例）：容量为 2 的双条件变量环形队列与排空关闭

本课 3.2 节展示的是 **C++20 `std::jthread` + 无界队列**；下面这段 **C++17 代码**（使用 `std::thread` 与显式模板参数 `std::unique_lock<std::mutex>`）实现**固定容量为 2 的双 CV 环形有界队列**，并用 `std::optional<int>` 区分有效整数 `0`/负数与“已关闭且空”。

```cpp
// C++17：容量为 2 的环形队列，close 后拒绝入队、排空后退出。
#include <array>
#include <condition_variable>
#include <exception>
#include <iostream>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <thread>

class Queue {
    std::array<int, 2> data_{}; // 固定存储，不在工作线程中动态分配节点。
    std::size_t head_ = 0, size_ = 0;
    bool closed_ = false;
    std::mutex mutex_;
    std::condition_variable readable_, writable_;
public:
    bool push(int value) {
        std::unique_lock<std::mutex> lock(mutex_);
        writable_.wait(lock, [&] { return closed_ || size_ < data_.size(); });
        if (closed_) return false; // 唤醒后仍要区分关闭与有空位。
        data_[(head_ + size_) % data_.size()] = value;
        ++size_;
        lock.unlock(); // 先提交状态，再让对方竞争锁。
        readable_.notify_one();
        return true;
    }
    std::optional<int> pop() {
        std::unique_lock<std::mutex> lock(mutex_);
        readable_.wait(lock, [&] { return closed_ || size_ != 0; });
        if (size_ == 0) return std::nullopt; // 此时必定已经关闭。
        int value = data_[head_];
        head_ = (head_ + 1) % data_.size();
        --size_;
        lock.unlock();
        writable_.notify_one();
        return value; // 有值与“关闭且空”由 optional 区分。
    }
    void close() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            closed_ = true; // 幂等：重复关闭不会重新打开或丢弃数据。
        }
        readable_.notify_all();
        writable_.notify_all(); // 两种等待者都必须得到退出机会。
    }
};

int main() {
    try {
        Queue queue;
        int count = 0, sum = 0;
        std::exception_ptr worker_error;
        std::thread consumer([&] {
            try {
                while (auto value = queue.pop()) { // 每次迭代重新取一项。
                    ++count;
                    if (*value != count) throw std::logic_error("FIFO violated");
                    sum += *value;
                }
            } catch (...) {
                worker_error = std::current_exception();
                queue.close(); // 消费失败也必须唤醒可能阻塞的生产者。
            }
        });
        try {
            for (int i = 1; i <= 5; ++i)
                if (!queue.push(i)) throw std::runtime_error("queue closed early");
            queue.close(); // 生产完毕不是直接析构队列。
        } catch (...) {
            queue.close();
            consumer.join();
            throw;
        }
        consumer.join(); // join 前不能读消费者独占的 count、sum、错误槽。
        if (worker_error) std::rethrow_exception(worker_error);
        queue.close();
        if (count != 5 || sum != 15 || queue.push(6) || queue.pop())
            throw std::logic_error("close/drain failed");
        std::cout << "count=" << count << " sum=" << sum << " closed=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

**预期输出**（退出码 `0`）：`count=5 sum=15 closed=1`

| 操作步骤 | `head_` | `size_` | `closed_` | `data_[0], data_[1]` | 状态变化与唤醒动作 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 初始状态 | `0` | `0` | `false` | `0, 0` | 队列空，消费者若先到会在 `readable_` 挂起 |
| `push(1)`、`push(2)` | `0` | `2` | `false` | `1, 2` | 下标 `(0+0)%2=0`、`(0+1)%2=1`，各通知读端 |
| `push(3)` 遇满队列 | `0` | `2` | `false` | `1, 2` | 谓词为假，在 `writable_` 释放锁等待，不覆盖 `1` |
| `pop()` 取出 `1` | `1` | `1` | `false` | `1, 2` | `head_` 推至 `1`，解锁后 `writable_.notify_one()` |
| `push(3)` 醒来写入 | `1` | `2` | `false` | `3, 2` | 写入 `(1+1)%2=0` 槽，不覆盖队首 `2` |
| 取 `2`，再放 `4` | `0` | `2` | `false` | `3, 4` | 下次先取 `3` |
| 取 `3`，再放 `5` | `1` | `2` | `false` | `5, 4` | 下次先取 `4` |
| `close()` | `1` | `2` | `true` | `5, 4` | 幂等置 `true`，对双端均 `notify_all()` |
| 依次取 `4`、`5` | `1` | `0` | `true` | 旧数值保留但无效 | 排空存量 |
| 再次 `pop()` | `1` | `0` | `true` | 已逻辑出队 | 返回 `std::nullopt`，消费循环退出 |

> [!note] 验证与版本边界说明
> - **本机 Windows 已验证（C++17）**：`g++ (GCC) 13.1.0` 使用 `-std=c++17 -O0 -g -Wall -Wextra -Wpedantic -pthread` 编译运行通过（退出码 `0`）。
> - **验证范围**：覆盖单生产者与单消费者固定容量 `2` 的 FIFO、计数总和、`close` 后拒绝入队与排空退出及重复 `close`；未遍历所有线程调度或使用线程分析器。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：使用 `if` 代替 `while`（无谓词 `wait`）+ 先判 `closed_` 丢存量

- **原因分析**：不带谓词的 `if (queue_.empty()) cv_.wait(lk);` 一旦遭遇 OS 虚假唤醒或被其他消费者截胡（Stealing Wakeup），醒来后不会复检队列是否为空，直接执行 `queue_.front()` 导致越界崩溃（UB）。

```cpp
// ❌ 错误写法：if 等待 + 先判 closed_ 丢存量
bool wait_and_pop_bad(T& out) {
    std::unique_lock lk(mtx_);
    if (queue_.empty()) cv_.wait(lk); // ❌ 虚假唤醒或被截胡后，queue_ 依然为空！
    if (closed_) return false;        // ❌ 队列里还没消费完的存量任务全部被丢弃！
    out = std::move(queue_.front());  // 💥 对空队列调 front() 直接段错误崩溃
    queue_.pop();
    return true;
}

// ✅ 正确写法：带谓词 wait + 先排干存量
bool wait_and_pop_good(T& out) {
    std::unique_lock lk(mtx_);
    cv_.wait(lk, [this] { return !queue_.empty() || closed_; }); // ✅ 内部循环复检
    if (queue_.empty()) return false; // ✅ 只有存量彻底排空了才返回 false 退出
    out = std::move(queue_.front());
    queue_.pop();
    return true;
}
```

### 4.2 踩坑 2：`wait_for` / `wait_until` 超时等待漏写谓词，或误用 `system_clock`

- **原因分析**：
  1. 无谓词的 `cv.wait_for(lk, 50ms)` 只返回 `std::cv_status::timeout` 或 `no_timeout`——如果线程在第 10ms 遇到了**虚假唤醒**，它会返回 `no_timeout`，让你误以为有数据到了！
  2. 如果用 `wait_until` 搭配 `std::chrono::system_clock`，一旦服务器触发 NTP 网络时间同步把系统时钟往回拨了 10 分钟，你的 50ms 超时就会变成**死等 10 分钟**！

```cpp
// ❌ 错误写法：使用 system_clock 且没有传入谓词
bool wait_pop_timeout_bad(T& out, std::chrono::milliseconds timeout) {
    std::unique_lock lk(mtx_);
    auto deadline = std::chrono::system_clock::now() + timeout; // ❌ 受校时回拨影响
    if (cv_.wait_until(lk, deadline) == std::cv_status::timeout) {
        return false; // ❌ 若发生虚假唤醒会返回 no_timeout，往下走直接读空队列崩溃！
    }
    out = std::move(queue_.front());
    queue_.pop();
    return true;
}

// ✅ 正确写法：使用带谓词的 wait_for（底层强制使用单调时钟 steady_clock）
bool wait_pop_timeout_good(T& out, std::chrono::milliseconds timeout) {
    std::unique_lock lk(mtx_);
    // 带谓词的 wait_for 返回 bool：只有超时且谓词依然为 false 时才返回 false
    if (!cv_.wait_for(lk, timeout, [this] { return !queue_.empty() || closed_; })) {
        return false; // ✅ 真超时且无数据
    }
    if (queue_.empty()) return false; // ✅ 已关闭且无存量
    out = std::move(queue_.front());
    queue_.pop();
    return true;
}
```

---

## 五、自测与面试追问

1. **防丢失本质**：既然 `std::atomic<bool>` 本身是线程安全的，为什么配合 `std::condition_variable` 时，生产者修改这个布尔标志也**必须**先加同一把 `std::mutex`？
2. **有界队列扩展**：如果把本课的无界队列改成容量上限为 `capacity` 的有界阻塞队列，需要几个 `std::condition_variable`？只用 1 个配合 `notify_one()` 会出什么问题？
3. **异常安全深水区**：在 `wait_and_pop(T& out)` 中，如果某消费者被 `notify_one()` 唤醒后，在执行 `out = std::move(queue_.front())` 赋值时抛出了异常，会导致什么严重后果？如何从数据结构设计上根治？

> [!tip]- 💡 点击查看解析
> 1. **为什么 `atomic<bool>` 也必须加锁**：
>    消费者的等待过程包含“① 检查标志为 `false`”和“② 将自己挂入内核 `futex` 等待队列”两个步骤。这两个步骤本身不是原子的，它们靠消费者持有 `mutex` 来防止生产者插队。如果生产者不加同一把 `mutex` 就直接执行 `flag = true; cv.notify_one();`，这记通知极可能正好插在消费者的 ① 和 ② 之间发射——此时消费者还没进等待队列，通知空放消散，紧接着消费者进队列休眠，造成永久睡死（**Lost Wakeup**）。
> 2. **有界队列必须用 2 个 CV（`not_empty_cv_` 与 `not_full_cv_`）**：
>    若只用 1 个 CV 配合 `notify_one()`，当队列既有等待数据的消费者、又有等待空位的生产者时，消费者取出一个元素后调用 `notify_one()`，本意是唤醒生产者填数据，结果内核可能唤醒了另一个消费者，该消费者发现队列已空又睡回去，而生产者永远无人唤醒，导致系统死锁。
> 3. **弹出赋值的异常安全与信号丢失**：
>    因为生产者入队用的是 `notify_one()`（只唤醒 1 个消费者），如果该消费者在 `out = std::move(queue_.front())` 时抛异常退出了，元素还在队列里，但这次唤醒名额已经被浪费了，其余正在睡眠的消费者永远不会被唤醒！
>    **两大根治方案**（CCIA Ch.4.1.2）：
>    - **方案 A**：在 `catch` 块中捕获异常并补发一次 `cv_.notify_one();` 再 `throw;` 重新抛出。
>    - **方案 B（更推荐）**：队列底层改为存储 `std::shared_ptr<T>`，在 `push()` 锁外就完成 `std::make_shared<T>` 内存分配；出队时直接返回 `std::shared_ptr<T>`，智能指针的移动构造是 `noexcept` 绝不抛异常的。

---

## 六、本课通关打卡

- [ ] 能默画出 2.3 节的 Lost Wakeup 四步时序表，向面试官讲透为什么哪怕条件变量标志是 `atomic<bool>` 也必须加 `mutex` 修改
- [ ] 能不看笔记手写出包含 `push`（锁外 `notify_one`）、`wait_and_pop`（带谓词 + 先排干存量）与 `close`（持锁置位 + `notify_all`）的 `BlockingQueue<T>`
- [ ] 已在本地 `~/cs-lab/con-04` 编译跑通 `con04_cv_queue.cpp`，并亲手验证过把 `notify_all()` 改为 `notify_one()` 时的卡死现象


<!-- roadmap135:begin -->
## P069

[返回 CPP-15 · 用对象守住每条退出路径](<../02_现代C++从零到工业级实战/03_RAII、面向对象与多态底层机制/CPP-15_RAII资源获取即初始化与异常栈展开.md>)　与主线对照，完成实验后回原课继续。

### 条件变量交接 · Multithreading

[全部实验](<../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

队列消费者在锁内等待关闭或非空。醒来先检查队列，关闭且为空才退出。用容量一、生产者阻塞时关闭和消费者空等时关闭三组案例验收。

通知本身不会排队保存，受同一互斥量保护的谓词保存逻辑状态。带谓词的 wait 先检查再等待，醒来后重新检查，应对先发布和虚假唤醒。这里仅演示一次交接。

#### 执行图解

```mermaid
flowchart TD
    N0["等待者检查谓词"]
    N0 --> N1["生产者加锁更新"]
    N1 --> N2["通知"]
    N2 --> N3["重新持锁检查"]
    N3 --> N4["读取"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <condition_variable>
#include <mutex>
#include <thread>

int main() {
    // 谓词和 ready 的写入都受同一把锁保护，主线程在 join 后才读取结果。
    std::mutex m;
    std::condition_variable cv;
    bool ready = false;
    int result = 0;

    std::thread t([&] {
        std::unique_lock<std::mutex> lock(m);
        cv.wait(lock, [&] { return ready; });
        result = 7;
    });

    {
        std::lock_guard<std::mutex> lock(m);
        ready = true;
    }
    cv.notify_one();

    t.join();
    // 预期结果　工作线程结束后结果为 7
    assert(result == 7);
}
```

**预期结果**　工作线程结束后结果为 7。

#### 面试自测

**先通知后等待会丢数据吗？**

> [!answer]- 展开参考回答
> 通知本身不会排队保存，受同一互斥量保护的谓词保存逻辑状态。结合程序说明时，谓词和 ready 的写入都受同一把锁保护，主线程在 join 后才读取结果。

#### 实战练习

加入关闭状态并通知全部等待者，空队列关闭时所有线程应正常退出。

> [!tip]- 验收思路与错误定位
> 等待条件改成 closed 或非空。拿锁醒来后先看是否仍有任务，有则处理，空且已关闭才退出。仅在关闭时通知一个等待者可能留下其他线程无法 join。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。

<!-- roadmap135:end -->

## 巩固自测与动手改写

本节检查题均为教学自编，依据来自 C++17 工作草案 N4659 33.5.3 `condition_variable`。先独立作答，再展开核对。

### CON-04-Q01 · 新学

> [!question] 检查 1/6
> 条件变量为什么不能当作存储通知次数的队列？

> [!tip]- 回答后核对
> 条件变量只负责阻塞与唤醒，不保存业务元素或条件真值。业务状态必须存放在同一 `mutex` 保护的 `size_`、`closed_` 等字段中，进入等待前先检查谓词；通知先发生也无妨，只要后来能读到已提交的状态。只通知而不保存状态会让后来者无从判断。

- [ ] 能独立回答，并说明适用边界。

### CON-04-Q02 · 新学

> [!question] 检查 2/6
> `push` 和 `pop` 的等待谓词为什么都必须包含 `closed_`？

> [!tip]- 回答后核对
> 生产者等 `closed_` 或有空位，消费者等 `closed_` 或有元素。关闭必须让两类等待者都能从 `wait` 返回，然后分别拒绝入队或排空后退出；若谓词只看容量或元素，即使 `close` 发通知，醒来后仍可能继续睡眠。

- [ ] 能独立回答，并说明适用边界。

### CON-04-Q03 · 巩固

> [!question] 检查 3/6
> `head = 1`、`size = 1`、`capacity = 2` 时，下一次入队写到哪里？为什么不会覆盖队首？

> [!tip]- 回答后核对
> 写入下标 `(1 + 1) % 2 = 0`，当前队首在下标 `1`，另一个位置为空。计算与写入、增大 `size_` 都在同一锁内，容量谓词保证 `size_ < 2`；若未先等空位，取模只防止下标越界，不能防止覆盖尚未消费的数据。

- [ ] 能独立回答，并说明适用边界。

### CON-04-Q04 · 新学

> [!question] 检查 4/6
> 为什么 `wait` 使用 `std::unique_lock` 而不是 `std::lock_guard`，醒来为什么还要重查？

> [!tip]- 回答后核对
> `wait` 要原子地释放锁并进入等待，随后重新获得锁，`unique_lock` 支持这种暂时释放与重获；`condition_variable` 的接口也要求 `unique_lock<mutex>`。存在虚假唤醒，状态也可能被其他等待者先修改，所以要在重获锁后循环检查谓词，不能用一次 `if` 代替。

- [ ] 能独立回答，并说明适用边界。

### CON-04-Q05 · 巩固

> [!question] 检查 5/6
> `close()` 后为什么还可能 `pop()` 到一个值？`std::nullopt` 表示什么？

> [!tip]- 回答后核对
> 本课实现的是排空关闭：已接纳元素保留，`close()` 只禁止新 `push()`。`pop()` 返回 `std::nullopt` 的条件是队列已关闭且空，不是某个特殊整数；`0`、负数都可正常传输。若要立即丢弃需另订取消协议，不能混用本课答案。

- [ ] 能独立回答，并说明适用边界。

### CON-04-Q06 · 复习

> [!question] 检查 6/6
> `close()` 中 `notify_all()` 之后为什么仍须 `join()` consumer，才允许销毁队列？

> [!tip]- 回答后核对
> 通知只让等待者有机会继续，它可能还在等待重新获取锁、取最后一项或读取 `closed_`。`join()` 等待线程真正结束，使队列与同步对象在全部访问结束后销毁；仅通知不构成对象寿命收尾，也不能在持队列锁时 `join()`。

- [ ] 能独立回答，并说明适用边界。

### CON-04-EX · 动手改写练习

基于上文**实验 2（C++17 容量为 2 的双 CV 环形队列）**的代码进行改写：

> [!question] 一个练习
> 把环形存储容量改成 `3`，验证 `1` 至 `5` 的 FIFO、`count = 5`、`sum = 15`、关闭后 `push` 失败；另测空队列先 `close()` 后 `pop()` 返回 `std::nullopt`，不依靠 `sleep`。

> [!hint]- 卡住时先看提示
> 思路：只把容器容量从 `2` 改成 `3`，推送 `1~5` 并用 `(head_ + size_) % data_.size()` 追踪绕回。空队列先 `close()` 再 `pop()` 应直接因 `closed_` 返回 `std::nullopt`，不需要 `sleep`。

> [!tip]- 参考方法与验收
> 将 `std::array<int, 2>` 改为 `std::array<int, 3>`，所有容量判断和取模继续使用 `data_.size()`，无需手改其他常量。保留消费者顺序校验和主线程 `join()` 后统计；新增独立 `Queue empty;`，调用 `empty.close()`，检查 `!empty.pop()` 且 `!empty.push(1)`，再 `close()` 一次检查幂等。满队列等待与调度次序不靠睡眠推断，正确性来自谓词、同锁状态更新和关闭唤醒两类等待者。异常路径继续 `close()` 后 `join()`。

### 自测记录

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| CON-04-Q01 |  |  |  |
| CON-04-Q02 |  |  |  |
| CON-04-Q03 |  |  |  |
| CON-04-Q04 |  |  |  |
| CON-04-Q05 |  |  |  |
| CON-04-Q06 |  |  |  |
| CON-04-EX |  |  |  |

0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-03_shared_mutex读写锁与call_once单例初始化]]
- **下一课**：[[CON-05_future_promise_packaged_task与并发超时]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

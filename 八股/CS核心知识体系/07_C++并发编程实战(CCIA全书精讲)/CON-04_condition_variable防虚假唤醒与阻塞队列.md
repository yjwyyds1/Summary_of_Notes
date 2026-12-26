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

# CON-04：条件变量 `std::condition_variable` 与线程安全阻塞队列

> [!abstract] 本课定位
> - **核心目标**：这是 C++ 并发开发、笔试和面试**最高频的知识点之一**。学完本课，你能彻底讲清条件变量的底层等待与唤醒流程、虚假唤醒与丢失唤醒的成因、全部高频成员函数（`wait` `wait_for` `wait_until` `notify_one` `notify_all`）的正确用法，并能不看笔记写出**支持优雅关闭排空存量的无界和有界阻塞队列**，一眼识破并发代码里的经典 Bug。
> - **先修**：[[CON-01_线程管控jthread与stop_token协作取消]]（线程与 `join`）· [[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]（`std::mutex` `lock_guard` `unique_lock`）。
> - **本课暂不展开**：无锁队列、ABA、内存屏障推导。先把“锁 + 条件变量 + 谓词”这一组合练到脱口而出、下笔零 Bug。
> - **上一课**：[[CON-03_shared_mutex读写锁与call_once单例初始化]] ｜ **下一课**：[[CON-05_future_promise_packaged_task与并发超时]]

---

## 一、为什么光有 `std::mutex` 不够？

场景很常见：工作线程要等任务队列里有新任务才干活，队列空着时就安静歇着。如果只有互斥锁，写出来只有两种糟糕方案：

- **忙等轮询（Busy Waiting）**：`while (true)` 里不断加锁检查 `!q.empty()`。结果是一个 CPU 核心 100% 空转烧电，消费者频繁抢锁还会拖慢真正想往队列放数据的生产者。
- **定时休眠（`sleep_for`）**：没数据就睡 50ms 再醒来查。睡太短照样耗 CPU；睡太长的话，哪怕数据第 1 毫秒就到了，也要白等 49 毫秒。

`std::condition_variable`（定义在 `<condition_variable>`）把轮询改成**“带门铃的候客室”**：
1. 队列空时，消费者把钥匙（`mutex`）交出来，挂进内核等待队列休眠（几乎 0% CPU）。
2. 生产者放好数据、解完锁，按一下门铃（`notify_one()`），内核立刻唤醒消费者继续取数据。

**牢记一条决定能不能写对所有并发代码的直觉：门铃本身不记账（无状态）。**
如果消费者还没躺进候客室，生产者就已经先按完了门铃，铃声直接消失在空气里，不会留存给后来的人。所以条件变量永远不能单独使用，必须构成**“铁三角”**：

- **门铃**：`std::condition_variable cv_`（负责阻塞与唤醒）
- **账本**：受保护的共享状态（如 `bool ready_`、`!queue_.empty()`、`bool closed_`）
- **门锁**：同一把 `std::mutex mtx_`（同时保护账本的读写，以及“查账 → 睡下去”之间的无缝衔接）

---

## 二、`wait()` 内部到底做了什么？（核心时序）

很多初学者会卡在这里：“消费者拿着锁进 `wait()`，如果它带着锁睡着了，生产者永远拿不到锁，怎么可能放进数据？”

答案是 `wait(lock, pred)` 把**“释放互斥锁”**和**“把线程挂入内核等待队列休眠”**合并成了一个不可分割的原子操作：

```mermaid
sequenceDiagram
    participant C as "消费者线程"
    participant M as "std::mutex"
    participant CV as "condition_variable"
    participant P as "生产者线程"

    C->>M: "1. unique_lock 获取锁"
    C->>C: "2. 首次检查谓词（如 !q.empty()）为 false"
    C->>CV: "3. 原子释放锁 M 并挂入内核等待队列休眠"
    P->>M: "4. lock_guard 获取同一把锁"
    P->>P: "5. 修改共享状态（入队或置 ready=true）"
    P->>M: "6. 离开作用域提前解锁 M"
    P->>CV: "7. notify_one() 按门铃"
    CV-->>C: "8. 内核唤醒消费者，移回就绪队列"
    C->>M: "9. wait() 返回前在内部重新获取锁 M"
    C->>C: "10. 再次检查谓词：true 才返回；false 继续回第 3 步睡"
```

对照这张图，顺便记牢面试最常考的两个细节：
1. **为什么必须传 `std::unique_lock<std::mutex>`，不能传 `std::lock_guard`？**
   因为第 3 步要释放锁、第 9 步要重新加锁，`std::lock_guard` 没有 `unlock()` `lock()` 成员函数，只有 `std::unique_lock` 支持。
2. **`wait()` 返回时，当前线程持有锁吗？**
   **一定持有！** 第 9 步重新拿到锁以后，才去复查第 10 步谓词并返回。所以离开 `wait()` 之后可以直接安全地操作 `queue_` 等共享变量。

### P069

最简标准写法（C++17 通用，背下来就是所有条件变量代码的模板）：

```cpp
#include <condition_variable> // std::condition_variable 条件变量
#include <mutex>              // std::mutex 互斥锁、std::lock_guard、std::unique_lock

// 门铃 + 门锁 + 账本三件套，缺一不可
std::mutex mtx;              // 门锁：同时保护 ready 的读写，并封死“查条件→入睡”的缝隙
std::condition_variable cv;  // 门铃：只负责让线程休眠和唤醒，不保存历史通知次数
bool ready = false;          // 账本：真正记录“事件是否已发生”的共享状态

// 等待方：先加 unique_lock，再带谓词 wait
void wait_work() {
    // 必须用 unique_lock，因为 wait() 内部需要中途 unlock() 去休眠、醒后再 lock()
    std::unique_lock<std::mutex> lock(mtx);

    // 第二个参数是 Lambda 谓词（返回 bool）：
    //   1. 进入时先持锁检查 ready，为 true 就根本不睡觉，直接往下走（防通知先到导致丢失唤醒）
    //   2. 为 false 则原子地“解锁 mtx + 挂入等待队列休眠”
    //   3. 被唤醒后先重新拿回 mtx，再重新检查 ready；仍为 false 就继续睡（防虚假唤醒）
    cv.wait(lock, [] { return ready; }); // 等价于 while (!ready) cv.wait(lock);

    // 走到这里同时保证两件事：(1) 当前线程仍持有 mtx；(2) ready 一定为 true
}

// 通知方：加同一把锁改状态 -> 解锁 -> notify
void signal_work() {
    {
        // 只改一个布尔值，不需要中途解锁，用更轻量的 lock_guard 即可
        std::lock_guard<std::mutex> lock(mtx);
        ready = true; // 必须在持锁状态下修改共享条件，不能在锁外改
    } // 内层花括号结束：lock 析构并提前释放 mtx

    // 在锁外按门铃：避免 wait_work() 刚被内核叫醒，一上 CPU 又撞到未释放的锁而二次休眠
    cv.notify_one();
}
```

---

## 三、两个最致命的并发陷阱（面试 笔试必考）

### 陷阱 1：为什么绝不能写 `if (!ready) cv.wait(lock);`？（虚假唤醒 + 截胡）

不带谓词且不用 `while` 循环，在高并发下迟早崩溃（常见现象是对空队列调 `front()` 段错误），原因有两个：

1. **虚假唤醒（Spurious Wakeup）**：在 Linux 等系统底层，`pthread_cond_wait`（基于 `futex`）可能在**没有任何线程调用 `notify`** 的情况下突然返回（例如进程收到 POSIX 信号或内核调度裁决）。POSIX 和 C++ 标准都显式允许这种行为以换取内核同步效率。
2. **被其他消费者截胡（Stealing Wakeup）**：生产者放了 1 条任务并 `notify_one()`。休眠的消费者 C1 被唤醒、正准备重新抢锁的那几微秒里，另一个刚路过的消费者 C2 先抢到锁把唯一那条任务取走了。等 C1 终于抢到锁返回时，队列其实又空了。

**唯一正确写法**：永远用 `while (!cond) cv.wait(lock);`，或者更简洁的带谓词重载 **`cv.wait(lock, [&] { return cond; });`**。

### 陷阱 2：为什么把 `bool ready` 改成 `std::atomic<bool>` 不加锁也不行？（丢失唤醒 Lost Wakeup）

很多人直觉会想：“`bool` 改成 `std::atomic<bool>` 本身就是线程安全的了，生产者不加锁直接 `ready = true; cv.notify_one();` 岂不是更快？”

把错误时序一帧一帧拆开看，就能看懂它为什么会**永久死锁**：

**错误写法（无锁改 `atomic<bool>`）：**
- **T1**：消费者持锁查到 `ready == false`，正准备调用 `wait(lock)`。
- **T2（插队）**：生产者绕开 `mtx`，直接执行 `ready.store(true)`。
- **T3**：生产者立刻调用 `notify_one()`。此时消费者**还没挂入等待队列**，铃声直接作废。
- **T4**：消费者这才挂入等待队列睡下，**再也没人叫它（Lost Wakeup 永久卡死）**。

**正确写法（加同一把 `mtx`）：**
- **T1**：消费者持锁查到 `ready == false`；生产者尝试加锁，被挡在门外。
- **T2**：消费者调用 `wait(lock)`，原子解锁并挂入内核等待队列。
- **T3**：生产者拿到 `mtx`，置 `ready = true` 后解锁。
- **T4**：生产者调用 `notify_one()`。消费者**已经在等待队列里**，100% 准时唤醒。

**一句话记住本质**：`atomic` 只能保证单次读写 `ready` 不撕裂，挡不住消费者“查条件 → 睡下去”这两步之间被插队；只有**共享同一把 `mtx`** 才能封死这个缝隙。

---

## 四、高频成员函数全解（不查 cppreference 也能用对）

`#include <condition_variable>` 提供的最常用接口如下：

### 1. `wait(lock, pred)`：无限期等待（最常用）
- **返回值**：`void`。
- **内部行为**：等价于 `while (!pred()) wait(lock);`。返回时保证 `lock` 已重新加锁且 `pred()` 为 `true`。
- **易错点**：**谓词 `pred` 里不要做耗时操作**，不要在里面执行可能抛异常或再次加同一把锁的逻辑。

### 2. `wait_for(lock, rel_time, pred)`：限时等待（网络与任务超时常用）
- **参数**：`rel_time` 是相对时长（如 `std::chrono::milliseconds(50)`），底层强制使用单调时钟 `steady_clock`，**不受系统校时/NTP 回拨影响**。
- **返回值（带谓词重载）**：返回 **`bool`**。`true` 表示退出时条件已成立；`false` 表示**真的超时了且条件仍为假**。
```cpp
// 超时等待 50ms，只有真超时且队列仍空且未关闭才返回 false
if (!cv_.wait_for(lock, std::chrono::milliseconds(50),
                  [this] { return !queue_.empty() || closed_; })) {
    return false;
}
```
- **笔试大坑（无谓词重载）**：不带谓词的 `wait_for(lock, 50ms)` 返回 `std::cv_status::timeout` 或 `no_timeout`。如果遇到**虚假唤醒**，它会返回 `no_timeout`，你若不循环复检条件，就会误以为有数据到达！所以**一律优先用带谓词的三参数版本**。

### 3. `wait_until(lock, abs_time, pred)`：等到绝对截止时间点
- **适合场景**：循环里多次等待，但整个请求有一个总截止时间 `deadline`（避免每次 `wait_for` 都重新算 50ms）。
- **易错点**：一定要用 **`std::chrono::steady_clock::now() + 50ms`**，**不要用 `system_clock`**。否则服务器触发 NTP 把系统时间往回拨 10 分钟，你的 50ms 超时就会变成死等 10 分钟。

### 4. `notify_one()` vs `notify_all()` 与通知时机

- **`notify_one()`**
  - 适用：入队 1 个任务、释放 1 个资源（只有一个等待者能消费本次变化）。
  - 风险：如果不同条件共用同一个 CV，可能唤错角色导致死锁。
  - 原则：**一类条件配一个 CV**。
- **`notify_all()`**
  - 适用：**队列关闭 `close()`**、全局初始化完成、所有等待者都要重新检查状态。
  - 风险：可能引发“惊群效应”（几十个线程同时醒来抢一把锁，大部分发现没事干又睡回去），不要在单条任务入队时乱用。
- **解锁前还是解锁后 `notify`？**
  - 修改共享状态**必须在持锁内**；`notify` 本身放解锁前或解锁后都合法。
  - 在确认 `cv_` 对象不会被其他线程立刻销毁的前提下，工程上推荐**先解锁再 `notify`**，减少被唤醒线程刚醒就撞锁二次休眠。

### 5. `std::condition_variable` vs `std::condition_variable_any`
- 95% 场景直接用 `std::condition_variable`（零额外开销，仅支持 `std::unique_lock<std::mutex>`）。
- 只有需要搭配自定义锁类型（如 `std::shared_lock`）或 C++20 `std::stop_token` 可中断等待时，才用 `std::condition_variable_any`（内部自带额外同步开销）。

---

## 五、面试高频手写：支持优雅停机的阻塞队列（背会模板 + 看懂取舍）

写任何阻塞队列之前，先用一张 **4 行状态表**理清所有边界（特别记住：`0` 和负数都是合法业务值，**不能**拿 `-1` 当队列空哨兵）：

| 当前状态 | `push`（写入） | `pop`（读取） |
| :--- | :--- | :--- |
| 开着，空 | 写入，变非空 | 等待 `not_empty_` |
| 开着，满（有界队列） | 等待 `not_full_` | 取出，变非满 |
| **关闭，非空** | **拒绝（返回 `false`）** | **继续取走存量（排空！）** |
| **关闭，空** | **拒绝（返回 `false`）** | **返回失败/`std::nullopt`，线程退场** |

直接从表里读出全部关键结论：
- 写入谓词：`closed_ || size_ < capacity`（满队且未关闭才睡）。
- 读取谓词：`closed_ || !queue_.empty()`（空队且未关闭才睡）。
- **优雅排空铁律**：从 `cv.wait` 醒来后，**必须先判断 `if (queue_.empty()) return false;`，绝不能先判 `if (closed_) return false;`**！否则刚调 `close()`，队列里残余的几千条任务就被直接丢弃了。

### 模板 A：工业常用无界阻塞队列（C++17 C++20 通用，面试白板首选）

```cpp
#include <condition_variable> // std::condition_variable
#include <mutex>              // std::mutex、std::lock_guard、std::unique_lock
#include <queue>              // std::queue（默认底层是 std::deque，先进先出）
#include <utility>            // std::move（把对象转成右值引用，减少深拷贝）

template <typename T>
class BlockingQueue {
public:
    // 入队：成功放入返回 true；若队列已调用 close() 则拒绝写入并返回 false
    bool push(T value) {
        {
            // C++17 起支持类模板参数推导(CTAD)，可省略 <std::mutex>
            std::lock_guard lock(mtx_);

            // 必须持锁检查 closed_，否则可能刚检查完未关闭，另一线程就 close() 了
            if (closed_) return false;

            // value 已按值传入（是本函数的独立副本），用 std::move 零拷贝移入队尾
            queue_.push(std::move(value));
        } // 关键：内层花括号提前析构 lock 释放 mtx_，让下面被唤醒的消费者能立刻抢到锁

        // 每次只放进了 1 个元素，最多只有 1 个消费者能取走，所以用 notify_one() 防惊群
        cv_.notify_one();
        return true;
    }

    // 阻塞出队：取出队首写入引用参数 out 并返回 true；
    // 仅当“队列已关闭且存量元素全部取空”时才返回 false，提示消费者线程正常退出
    bool wait_and_pop(T& out) {
        // wait() 内部需要临时解锁休眠、醒后重新加锁，所以必须用 unique_lock
        std::unique_lock lock(mtx_);

        // 捕获 this 才能在 Lambda 里访问成员变量 queue_ 和 closed_
        // 停止等待的条件：队列里有数据（!queue_.empty()）或者收到关闭信号（closed_）
        // 若不写 || closed_，空队列调用 close() 时消费者永远醒不过来
        cv_.wait(lock, [this] { return !queue_.empty() || closed_; });

        // 能越过 wait() 往下走，说明“非空”或“已关闭”至少有一个成立
        // 必须先判 queue_.empty()：
        //   - 若队列还有元素，哪怕 closed_ == true 也要继续取走（优雅排空存量）
        //   - 只有队列确实空了，才代表“closed_ 一定为 true 且存量已排空”，安全退场
        if (queue_.empty()) return false;

        // 把队首元素移动到调用方的 out，再弹出队首节点
        // 注意风险：若 T 的移动赋值抛异常，元素仍在队列里但本次唤醒名额已被消耗（见下方警告）
        out = std::move(queue_.front());
        queue_.pop();
        return true;
    }

    // 优雅关闭：停止接收新任务，并通知所有等待中的消费者把剩余任务处理完再退出
    void close() {
        {
            // 置位 closed_ 必须和 wait_and_pop() 用同一把 mtx_，否则会触发丢失唤醒
            std::lock_guard lock(mtx_);
            closed_ = true; // 幂等操作：重复调用 close() 依然保持关闭，不会丢弃已有数据
        } // 先解锁再广播，让醒来的消费者不用集体撞锁

        // 必须用 notify_all()：若有多个消费者都在睡觉，只叫醒 1 个会导致其余线程永久卡死
        cv_.notify_all();
    }

private:
    std::mutex mtx_;             // 同时保护 queue_ 和 closed_ 两个共享状态
    std::queue<T> queue_;        // 真正存放待处理任务的先进先出容器
    std::condition_variable cv_; // 唤醒等待队列非空或关闭的消费者
    bool closed_{false};         // 关闭标志，默认打开；置 true 后不可重新打开
};
```

> [!warning] 面试必知的三大真实隐患（写完模板顺口说出来很加分）
> 1. **`close()` 绝不能用 `notify_one()`**
>    - 若 3 个消费者都在睡觉，只叫醒 1 个，另 2 个会永远睡死在内核队列里，主线程 `join()` 永久卡死。
> 2. **异常安全隐患**
>    - 若 `out = std::move(queue_.front());` 赋值抛异常，元素还在队列里没被 `pop()`，但 `notify_one()` 的唤醒名额已经被浪费了，其他等待消费者可能永远醒不来。
>    - 根治法 A：在 `catch` 里补发 `cv_.notify_one()` 后 `throw;`。
>    - 根治法 B：队列改存 `std::shared_ptr<T>`，在锁外 `std::make_shared<T>`，出队返回 `shared_ptr`（移动构造不抛异常）。
> 3. **销毁队列前必须先 `join()` 所有工作线程**
>    - `close()` 发出通知不代表线程已经退出，提前析构队列会导致悬空访问。

### 模板 B：固定容量有界阻塞队列（面试追问“加容量上限怎么改？”）

**关键变化：必须拆成两个 `condition_variable`（`not_empty_` 与 `not_full_`）！**
如果只用 1 个 CV 配 `notify_one()`，容量满时消费者取出 1 个元素后按门铃，本意是叫醒等待空位的**生产者**，结果内核可能恰好叫醒另一个也在等数据的**消费者**，该消费者发现队空继续睡，生产者永远没人叫醒，系统永久死锁。

环形数组版（C++17，固定内存不频繁堆分配，用 `std::optional<int>` 区分正常整数 `0` 与“已关闭且空”）：

```cpp
#include <array>              // std::array（固定大小连续数组，编译期确定容量，零堆分配）
#include <condition_variable> // std::condition_variable
#include <cstddef>            // std::size_t（无符号下标与大小类型）
#include <mutex>              // std::mutex、std::lock_guard、std::unique_lock
#include <optional>           // std::optional（C++17：区分“有效整数 0”和“无值 std::nullopt”）

// Capacity 为编译期常量模板参数（例如 BoundedRingQueue<2> 表示最多同时缓存 2 个 int）
template <std::size_t Capacity>
class BoundedRingQueue {
    // 底层环形缓冲区：{} 把所有槽位值初始化为 0，逻辑是否有效由 head_ 和 size_ 决定
    std::array<int, Capacity> data_{};
    std::size_t head_ = 0;   // 当前队首元素所在的数组下标（取值范围 0 .. Capacity-1）
    std::size_t size_ = 0;   // 当前队列里有效元素的个数（取值范围 0 .. Capacity）
    bool closed_ = false;    // 关闭标志：一旦为 true，禁止新 push，消费者排空存量后退出

    std::mutex mutex_;                  // 同一把锁保护 data_、head_、size_ 和 closed_
    std::condition_variable not_empty_; // 专用门铃 1：队列从空变非空（或关闭）时，专叫消费者
    std::condition_variable not_full_;  // 专用门铃 2：队列从满变有空位（或关闭）时，专叫生产者

public:
    // 阻塞入队：队列满时等待空位；若等待期间或调用前已关闭，返回 false 拒绝写入
    bool push(int value) {
        std::unique_lock<std::mutex> lock(mutex_);

        // 停止等待条件：已关闭，或者当前元素数小于容量（至少有 1 个空槽）
        not_full_.wait(lock, [&] { return closed_ || size_ < Capacity; });

        // 谓词为真只说明可以继续判断，醒来后必须先看是不是因为 close() 被叫醒的
        if (closed_) return false;

        // 队尾写入下标 = (队首下标 + 当前元素数) % 容量，实现到达数组末尾后自动绕回下标 0
        // 当队列满时该公式会撞回 head_，但前面的 wait 谓词已保证 size_ < Capacity，不会覆盖队首
        data_[(head_ + size_) % Capacity] = value;
        ++size_; // 元素总数加 1

        // 这里显式提前解锁（效果等价于内层花括号），然后再唤醒消费者减少锁竞争
        lock.unlock();
        // 新放入 1 个元素，只通知睡在 not_empty_ 上的 1 个消费者，绝不会误唤生产者
        not_empty_.notify_one();
        return true;
    }

    // 阻塞出队：返回包含整数的 optional；若“已关闭且存量排空”则返回 std::nullopt
    // 用 optional 的好处：业务值 0 和 -1 都能正常返回，不会和“结束哨兵值”撞车
    std::optional<int> pop() {
        std::unique_lock<std::mutex> lock(mutex_);

        // 停止等待条件：已关闭，或者队列非空（size_ != 0）
        not_empty_.wait(lock, [&] { return closed_ || size_ != 0; });

        // 先排空存量：只要 size_ != 0，哪怕 closed_ == true 也要继续取走
        // 走到这里且 size_ == 0 时，closed_ 必定为 true，返回空 optional 通知调用方退出循环
        if (size_ == 0) return std::nullopt;

        // 读取队首元素后，队首下标向后挪 1 格并取余绕回，逻辑出队无需搬移其他元素
        int value = data_[head_];
        head_ = (head_ + 1) % Capacity;
        --size_; // 腾出了 1 个空槽

        lock.unlock();
        // 腾出了 1 个空位，只通知睡在 not_full_ 上的 1 个生产者，绝不会误唤消费者
        not_full_.notify_one();
        return value; // 隐式构造为有值的 std::optional<int>
    }

    // 优雅关闭：同时叫醒两类等待者（可能既有满队阻塞的生产者，也有空队阻塞的消费者）
    void close() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            closed_ = true;
        }
        not_empty_.notify_all(); // 叫醒全部消费者去排空并退出
        not_full_.notify_all();  // 叫醒全部卡在满队写入的生产者，让它们返回 false 退出
    }
};
```

**易错点**：
- `head_ = 1`、`size_ = 1`、`Capacity = 2` 时，下一次入队写到 `(1 + 1) % 2 = 0` 号槽，不会覆盖在 `1` 号槽的队首。
- 消费者或生产者如果因为异常提前退出，务必在 `catch` 里调用 `queue.close()`，避免另一端永久阻塞。

---

## 六、笔试读代码找 Bug 实战（错对同框）

把下面两段常见错误代码一眼扫出来，比跑十遍 `assert` 更有用：

### 案例 1：一次写错三处（猜猜全中几个？）
```cpp
// 错误版：至少藏着 3 个并发 Bug
bool pop_bad(T& out) {
    std::lock_guard lock(mtx_);                 // Bug 1：wait 不能传 lock_guard（编译都过不了）
    if (queue_.empty()) cv_.wait(lock);         // Bug 2：用 if 没防虚假唤醒与截胡
    if (closed_) return false;                  // Bug 3：先判 closed_ 丢弃未消费存量
    out = std::move(queue_.front());
    queue_.pop();
    return true;
}
```

### 案例 2：超时等待暗坑
```cpp
// 错误版：隐藏着时钟回拨和虚假唤醒两个大坑
bool wait_bad(T& out, std::chrono::milliseconds ms) {
    std::unique_lock lock(mtx_);
    auto deadline = std::chrono::system_clock::now() + ms; // 坑 1：NTP 回拨会变长时间死等
    if (cv_.wait_until(lock, deadline) == std::cv_status::timeout) {
        return false; // 坑 2：无谓词遇虚假唤醒返回 no_timeout，直接对空队列 front() 崩溃！
    }
    out = std::move(queue_.front());
    queue_.pop();
    return true;
}
```
**修复**：直接改为带谓词的三参数 `cv_.wait_for(lock, ms, [this] { return !queue_.empty() || closed_; })`，若需绝对截止时间则把 `system_clock` 换成 `steady_clock`。

---

## 七、记忆锚点速记卡

- **三件套**：门铃（`cv`）+ 账本（共享状态）+ 门锁（同一把 `mutex`）。门铃不记账，缺一必炸。
- **四口诀**：等待用 `unique_lock`；谓词必用 `while`（防虚假唤醒与截胡）；改状态必持锁（哪怕 `atomic`，防丢失唤醒）；关闭必 `notify_all` 且**先判空再判关**（防卡死与丢存量）。
- **有界双 CV**：`not_empty_` 叫读端，`not_full_` 叫写端；单 CV 混用 `notify_one()` 会误唤同角色导致死锁。

更多同族并发接口见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]（官方契约参考：[condition_variable::wait](https://en.cppreference.com/w/cpp/thread/condition_variable/wait)）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 什么是虚假唤醒（Spurious Wakeup）？为什么不能用 `if` 代替 `while`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 线程在没有收到 `notify` 或条件仍不满足时就从 `wait()` 返回了。原因一是 POSIX 与 C++ 标准允许无故唤醒（如信号中断、内核调度）；二是多消费者时被唤醒的线程重新拿锁前，数据可能已被别的消费者抢走。所以永远写 `while (!cond) cv.wait(lock);` 或 `cv.wait(lock, pred);`。

### 2. [基础必答] 什么是丢失唤醒（Lost Wakeup）？为什么 `std::atomic<bool>` 不加锁改标志也不行？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 条件变量不保存历史通知，通知先到而等待方尚未挂入等待队列时，信号直接丢弃导致永久挂起。等待方的“查条件”和“入队休眠”靠持有同一把 `mutex` 封死插队窗口；`atomic<bool>` 只保证单次读写原子，不封死这个时间窗，所以修改标志仍必须加同一把 `mutex`。

### 3. [机制追问] 为什么 `wait()` 必须传 `std::unique_lock<std::mutex>`，不能传 `std::lock_guard`？`wait()` 返回时持有锁吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `wait()` 休眠前要原子释放锁、被唤醒后返回前要重新获取锁，`std::lock_guard` 不提供 `unlock()` `lock()` 接口，只有 `std::unique_lock` 支持。**返回时一定重新持有该互斥量。**

### 4. [易混辨析] `notify_one()` 与 `notify_all()` 怎么选？`notify` 放解锁前还是解锁后？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 只有一个等待者能消耗本次变化（如入队 1 条任务）用 `notify_one()`，避免惊群效应；全局关闭或广播状态就绪用 `notify_all()`。修改共享状态必须持锁；确认 `cv` 对象不会在锁外立刻销毁时，推荐**先解锁再 `notify`**，避免被唤醒线程刚醒就撞锁二次休眠。

### 5. [面试追问] 有界阻塞队列为什么必须用两个条件变量？`close()` 后消费者为什么不能先判 `if (closed_) return false;`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 只用一个 CV 配 `notify_one()`，出队可能误唤醒另一个等数据的消费者，真正等待空位的生产者无人唤醒而死锁。拆成 `not_empty_` 和 `not_full_` 各唤醒对端。关闭时若先判 `closed_`，队列里已接纳但未消费完的存量任务会被丢弃；应先判空，只有“已关闭且空”才退出。

### 6. [异常安全] `wait_and_pop(T& out)` 执行 `out = std::move(queue_.front())` 时若抛异常会怎样？怎么根治？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 生产者只调用了 `notify_one()`，被唤醒的这名消费者抛异常退出后，元素仍在队列里，但唤醒名额被浪费，其他睡眠消费者可能永远不会再醒。根治方案：在 `catch` 中补发 `cv_.notify_one()` 后 `throw;`；或队列改存 `std::shared_ptr<T>`，在锁外 `make_shared`，出队返回 `shared_ptr`（移动构造 `noexcept`）。

### 7. [笔试必考] `wait_for` 与 `wait_until` 使用时最容易踩哪两个坑？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 一是不用三参数带谓词重载，把虚假唤醒的 `no_timeout` 误当成条件成立；二是给 `wait_until` 误传 `system_clock`，遇到 NTP 校时回拨导致超时时间严重拉长（应使用单调时钟 `steady_clock`）。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |
| Q7 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-03_shared_mutex读写锁与call_once单例初始化]]
- **下一课**：[[CON-05_future_promise_packaged_task与并发超时]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

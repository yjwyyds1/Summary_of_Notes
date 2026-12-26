## P119

> [!abstract] 第三方库扩展（用到再看）· Boost.Asio 异步取消
> **适用场景**：网络服务、客户端超时与定时任务中管理 `io_context` 事件循环、异步对象寿命、`strand` 并发串行化、取消竞态与优雅关闭。
> **返回主课**：[返回 CPP-28 · 弱引用如何打断环，何时又会失去目标](<../04_智能指针与现代内存模型/CPP-28_weak_ptr破除循环引用与弱引用缓存.md>)
> **相邻条目**：[P118 适配器错误边界](<P118_适配器错误边界.md>) ← 本篇 → [P120 OpenCV像素所有权](<P120_OpenCV像素所有权.md>)

### 一、核心心智与底层机制

会话发起异步超时等待后很快收到正常响应，代码立刻调用 `timer.cancel()` 并释放会话。几微秒后超时回调依然被调用，如果它捕获了裸 `this`，进程就会崩溃或读脏内存。

根本原因是异步模型把**发起、完成、派发**拆成了三个独立阶段：

- **发起阶段**：`async_wait` 或 `async_read` 只把任务挂到操作系统或定时器队列，函数立即返回。
- **完成阶段**：条件到期或被 `cancel()` 时，底层把完成结果排入执行队列。**取消不会擦除回调**，而是产生一次 `operation_aborted` 完成通知。
- **派发阶段**：工作线程执行 `io_context::run()` 时才真正调用你的回调。即便刚调完 `cancel()`，之前已经到期的正常完成通知也可能抢先排在队列里（此时 `cancel()` 返回 `0`）。

多线程运行 `io_context` 时，同一对象的读写回调与超时回调可能在不同线程并行执行。Asio 用 **`strand`（串行执行器）**保证：绑定到同一 `strand` 的处理器**绝不会并发重叠**，但它不保证每次都在同一个 OS 线程上运行。

```mermaid
flowchart TD
    A["创建会话 shared_ptr"] --> B["通过 strand 绑定 async_wait"]
    B --> C["闭包按值捕获 shared_from_this()"]
    C --> D{"响应到达或外部 cancel()?"}
    D -- 命中挂起定时器 --> E["排入 operation_aborted"]
    D -- 定时器已到期入队 --> F["排入正常成功 (cancel 返回 0)"]
    E --> G["io_context::run() 派发"]
    F --> G
    G --> H["strand 保证串行进入 finish_once()"]
    H --> I{"状态仍为 pending 且代次匹配?"}
    I -- 否 --> J["忽略旧回调并释放副本"]
    I -- 是 --> K["切换终态 清理资源 释放副本"]
```

短词对照（异步取消各时刻的对象存活与安全判定）：

| 观察时刻 | 强引用归属 | `weak_ptr` 探针 | 回调状态 |
| --- | --- | --- | --- |
| 提交 `async_wait` 后 | 调用方与闭包共持 | 未过期 | 挂起中 |
| 调用方 `reset()` 后 | 仅闭包内副本保活 | 未过期 | 对象仍安全存活 |
| `cancel()` 刚返回 | 闭包内副本仍保活 | 未过期 | 结果已入队未派发 |
| 回调执行中 | 闭包内副本保活 | 未过期 | 可安全访问成员 |
| `io.run()` 返回且回调销毁 | 无强引用残留 | 已过期 | 对象完成析构 |

### 二、高频常用 API 与用法逐个拆解

#### 1. `boost::asio::io_context` 与 `executor_work_guard`（`<boost/asio.hpp>`）

解决什么问题：驱动异步事件循环，把内核完成事件和定时器到期派发给处理器。

- **核心成员**：
  - `run()`：阻塞循环派发直到所有任务完成；**没有挂起任务也没有 work guard 时会立即返回**。
  - `poll()`：非阻塞处理当前已就绪的任务后立刻返回。
  - `stop()`：强行打断循环，**跳过已经就绪但尚未派发的清理回调**（优雅关闭时不要直接调 `stop()`）。
  - `restart()`：在 `run()` 返回后再次运行前必须调用 `restart()` 重置内部状态。
- **`executor_work_guard`**：用 `boost::asio::make_work_guard(io)` 防止工作线程在空闲瞬间退出；优雅关闭时调用 `work.reset()`，让剩余回调自然排空后再退出线程。

#### 2. `boost::asio::steady_timer` 与 `async_wait`

解决什么问题：基于单调时钟实现不受系统时间跳变影响的异步超时控制。

- **为何选 `steady_timer`**：`system_timer` 使用挂钟时间，NTP 校时或人工改时间会导致超时提前或冻结；`steady_timer` 使用单调递增时钟，专用于超时与重试。
- **常见成员**：
  - `expires_after(std::chrono::milliseconds(500))`：重置相对到期时间；**如果当前有挂起等待，会隐式取消它**。
  - `async_wait(handler)`：注册回调 `void(const boost::system::error_code& ec)`。
  - `cancel()`：请求取消全部挂起等待，**返回实际被取消的操作数**（`std::size_t`）；返回 `0` 说明到期通知已经形成或本来就没有挂起等待。

#### 3. `boost::asio::error::operation_aborted`

当 `async_wait` 或 `async_read` 因 `cancel()` `expires_after()` 或 socket 关闭而终止时，回调收到 `ec == boost::asio::error::operation_aborted`。

- **陷阱**：它不一定是 Bug，而是正常的取消完成信号。如果会话重设了超时时间（例如收到心跳续期），旧定时器的 `operation_aborted` 还会随后到达；**建议配合单调递增的代次号 `timer_gen_` 过滤旧回调**。

#### 4. `boost::asio::strand` 与 `bind_executor`

解决什么问题：当多个线程同时调用 `io.run()` 时，免锁串行化同一个会话的回调。

- **写法**：`auto s = boost::asio::make_strand(io);`，提交任务时使用 `boost::asio::bind_executor(s, handler)`。
- **关键区别**：`strand` 保证**并发不重叠（happens-before 内存可见性）**，但不绑定固定线程；因此不要在回调里假设 `std::this_thread::get_id()` 永远不变。

#### 5. `std::enable_shared_from_this<T>`（`<memory>`，C++11/17）

解决什么问题：在成员函数内部安全地取得托管当前对象的 `std::shared_ptr<T>`，按值捕获进异步闭包完成保活。

- **硬前提**：对象**必须**已经被 `std::shared_ptr` 管理（如 `std::make_shared<Session>(...)`），且**绝不能在构造函数中调用 `shared_from_this()`**（否则抛出 `std::bad_weak_ptr`）。
- **最佳实践**：把构造函数设为私有或受保护，提供静态工厂 `create()`；若回调不希望延长对象寿命（如仅做日志观测），可捕获 `weak_from_this()`（C++17 新增）并在回调开头 `lock()` 判空。

### 三、完整可抄用的实战代码模板

#### 模板 1：真实 Boost.Asio 工程写法与 CMakeLists 接入

```cmake
cmake_minimum_required(VERSION 3.16)
project(asio_cancel_demo LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Boost.Asio 依赖 Boost.System（老版本）及系统线程库
find_package(Boost REQUIRED COMPONENTS system)
find_package(Threads REQUIRED)

add_executable(asio_demo main.cpp)
target_link_libraries(asio_demo PRIVATE Boost::system Threads::Threads)

# Windows 下 Boost.Asio 需额外链接 Winsock 与 mswsock
if(WIN32)
    target_link_libraries(asio_demo PRIVATE ws2_32 mswsock)
endif()
```

```cpp
#include <boost/asio.hpp> // io_context steady_timer strand bind_executor
#include <chrono>
#include <cstdint>
#include <iostream>
#include <memory>

// 使用 enable_shared_from_this 的标准异步会话骨架
class TimeoutSession : public std::enable_shared_from_this<TimeoutSession> {
public:
    // 静态工厂保证对象必定由 shared_ptr 托管，避免外部误在栈上创建
    static std::shared_ptr<TimeoutSession> create(boost::asio::io_context& io) {
        return std::shared_ptr<TimeoutSession>(new TimeoutSession(io));
    }

    // 启动超时定时器；gen 用于区分旧代次的 operation_aborted
    void start(std::chrono::milliseconds timeout) {
        auto self = shared_from_this(); // 延长本对象寿命直到回调结束
        const std::uint64_t my_gen = ++timer_gen_;

        timer_.expires_after(timeout);
        // bind_executor 把回调绑定到 strand_，保证多线程 io.run() 下串行执行
        timer_.async_wait(boost::asio::bind_executor(
            strand_,
            [self, my_gen](const boost::system::error_code& ec) {
                self->on_timeout(my_gen, ec);
            }));
    }

    // 外部业务线程通知正常响应到达；投递到同一 strand 消除竞态
    void notify_reply() {
        auto self = shared_from_this();
        boost::asio::post(strand_, [self]() {
            if (self->finished_) {
                return;
            }
            self->timer_gen_++;      // 作废在途旧定时器回调
            self->timer_.cancel();   // 请求取消（仍会收到 operation_aborted）
            self->finish_once("reply");
        });
    }

    // 主动取消入口（与 notify_reply 同理，串行进 strand）
    void cancel() {
        auto self = shared_from_this();
        boost::asio::post(strand_, [self]() {
            self->timer_gen_++;
            self->timer_.cancel();
            self->finish_once("cancelled");
        });
    }

private:
    explicit TimeoutSession(boost::asio::io_context& io)
        : strand_(boost::asio::make_strand(io)), timer_(io) {}

    void on_timeout(std::uint64_t my_gen, const boost::system::error_code& ec) {
        // 已收到新代次续期或取消，直接忽略旧通知
        if (my_gen != timer_gen_ || ec == boost::asio::error::operation_aborted) {
            return;
        }
        if (ec) {
            finish_once("timer_error");
            return;
        }
        finish_once("timeout");
    }

    // 单次终态提交：不管 reply timeout cancel 谁先到，上层只收到一次
    void finish_once(const char* reason) {
        if (finished_) {
            return;
        }
        finished_ = true;
        std::cout << "session finished: " << reason << '\n';
    }

    boost::asio::strand<boost::asio::io_context::executor_type> strand_;
    boost::asio::steady_timer timer_;
    std::uint64_t timer_gen_ = 0; // 代次号：过滤重设或取消后的过期回调
    bool finished_ = false;
};
```

#### 模板 2：纯标准 C++17 异步事件循环与取消竞态模拟（可直接编译运行）

不依赖 Boost，手写迷你版 `MiniIoContext`、`MiniTimer`、`operation_aborted` 错误枚举、`shared_from_this` 保活与代次过滤，真实复现“取消命中”和“到期已入队导致 `cancel()` 返回 `0`”两种竞态。

```cpp
#include <cassert>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <iostream>
#include <memory>

// 模拟 Boost.Asio 常见错误码
enum class AsyncError { ok, operation_aborted };

// 迷你事件循环：区分“挂起定时器列表”与“已就绪待派发回调队列”
class MiniIoContext {
public:
    using Handler = std::function<void(AsyncError)>;

    // 注册一个挂起任务，返回任务句柄 ID 供取消使用
    std::uint64_t schedule_pending(Handler h) {
        const std::uint64_t id = ++next_id_;
        pending_.push_back({id, std::move(h)});
        return id;
    }

    // 模拟定时器已经到期：把回调移入就绪队列（此时尚未执行用户代码）
    bool fire_ready(std::uint64_t id) {
        for (auto it = pending_.begin(); it != pending_.end(); ++it) {
            if (it->id == id) {
                auto h = std::move(it->handler);
                pending_.erase(it);
                ready_.push_back([fn = std::move(h)]() { fn(AsyncError::ok); });
                return true;
            }
        }
        return false;
    }

    // 模拟 timer.cancel()：命中挂起任务则投递 operation_aborted 并返回取消数量
    std::size_t cancel(std::uint64_t id) {
        for (auto it = pending_.begin(); it != pending_.end(); ++it) {
            if (it->id == id) {
                auto h = std::move(it->handler);
                pending_.erase(it);
                // 核心机制：取消不是删除回调，而是把 operation_aborted 排入就绪队列
                ready_.push_back([fn = std::move(h)]() {
                    fn(AsyncError::operation_aborted);
                });
                return 1;
            }
        }
        // 已到期进入 ready_ 队列时无法撤回，返回 0
        return 0;
    }

    // 模拟 io.run()：逐个派发就绪回调直到排空
    std::size_t run() {
        std::size_t executed = 0;
        while (!ready_.empty()) {
            auto task = std::move(ready_.front());
            ready_.pop_front();
            task();
            ++executed;
        }
        return executed;
    }

private:
    struct PendingItem {
        std::uint64_t id;
        Handler handler;
    };
    std::uint64_t next_id_ = 0;
    std::deque<PendingItem> pending_;
    std::deque<std::function<void()>> ready_;
};

// 模拟使用 shared_from_this 与单次终态状态机的异步请求
class MiniSession : public std::enable_shared_from_this<MiniSession> {
public:
    enum class Outcome { pending, reply, timeout, aborted };

    static std::shared_ptr<MiniSession> create(MiniIoContext& io) {
        return std::shared_ptr<MiniSession>(new MiniSession(io));
    }

    std::uint64_t start_wait() {
        // 按值捕获 shared_from_this()，把强引用交给异步回调保活
        auto self = shared_from_this();
        const std::uint64_t my_gen = ++gen_;
        timer_id_ = io_.schedule_pending([self, my_gen](AsyncError ec) {
            self->on_wait_done(my_gen, ec);
        });
        return timer_id_;
    }

    // 收到正常响应后请求取消定时器，并尝试提交终态 reply
    std::size_t on_reply_arrived() {
        ++gen_; // 作废旧等待代次，防止晚到的完成通知误覆写状态
        const std::size_t cancelled = io_.cancel(timer_id_);
        finish_once(Outcome::reply);
        return cancelled;
    }

    Outcome outcome() const noexcept { return outcome_; }
    int deliver_count() const noexcept { return deliver_count_; }

private:
    explicit MiniSession(MiniIoContext& io) : io_(io) {}

    void on_wait_done(std::uint64_t my_gen, AsyncError ec) {
        if (my_gen != gen_) {
            return; // 旧代次回调安全丢弃
        }
        finish_once(ec == AsyncError::operation_aborted ? Outcome::aborted
                                                        : Outcome::timeout);
    }

    void finish_once(Outcome next) {
        if (outcome_ != Outcome::pending) {
            return; // 单次终态：后续到达者一律忽略
        }
        outcome_ = next;
        ++deliver_count_;
    }

    MiniIoContext& io_;
    std::uint64_t timer_id_ = 0;
    std::uint64_t gen_ = 0;
    Outcome outcome_ = Outcome::pending;
    int deliver_count_ = 0;
};

int main() {
    MiniIoContext io;

    // 场景 1：正常取消命中挂起定时器；调用方先 reset()，回调仍安全运行后才析构
    {
        auto s1 = MiniSession::create(io);
        std::weak_ptr<MiniSession> probe = s1;
        s1->start_wait();
        const std::size_t n = s1->on_reply_arrived();
        assert(n == 1); // 命中 1 个挂起等待

        s1.reset();              // 释放调用方强引用
        assert(!probe.expired()); // 闭包仍保活对象，尚未析构

        io.run();                // 执行 operation_aborted 回调
        assert(probe.expired()); // 回调结束并销毁，对象此时才真正释放
    }

    // 场景 2：定时器已到期入队，随后业务收到响应并调用 cancel()
    {
        auto s2 = MiniSession::create(io);
        const std::uint64_t tid = s2->start_wait();
        assert(io.fire_ready(tid)); // 到期结果已进 ready_ 队列

        const std::size_t n = s2->on_reply_arrived();
        assert(n == 0); // 无法撤回已就绪回调，cancel() 返回 0
        io.run();       // 晚到的 ok 回调仍会被执行，但被 gen_ 与单次终态拦截

        assert(s2->outcome() == MiniSession::Outcome::reply);
        assert(s2->deliver_count() == 1);
    }

    // 场景 3：无取消，超时正常触发
    {
        auto s3 = MiniSession::create(io);
        const std::uint64_t tid = s3->start_wait();
        assert(io.fire_ready(tid));
        io.run();
        assert(s3->outcome() == MiniSession::Outcome::timeout);
        assert(s3->deliver_count() == 1);
    }

    std::cout << "All 3 async cancel race scenarios passed.\n";
    return 0;
}
```

### 四、生产最常踩的 3 个坑（错对同框）

#### 坑 1：回调捕获裸 `this` 或局部变量引用

```cpp
// ❌ 错误写法：函数返回后局部 ok 销毁，会话提前析构即 UAF
void start_bad() {
    bool ok = false;
    timer_.async_wait([this, &ok](auto ec) { ok = !ec; this->on_done(); });
}

// ✅ 正确写法：按值捕获 shared_from_this()，状态变量作为对象成员保存
void start_good() {
    auto self = shared_from_this();
    timer_.async_wait([self](auto ec) { self->on_done(ec); });
}
```

#### 坑 2：多线程下漏绑 `strand`，或异步写允许外部修改 `vector`

```cpp
// ❌ 错误写法：仅用 shared_ptr 保活 vector，其他线程 push_back 仍会扩容搬移内存
auto buf = std::make_shared<std::vector<char>>(128);
boost::asio::async_write(sock, boost::asio::buffer(*buf), [buf](auto, auto){});
buf->push_back('x'); // 危险：已提交的底层指针失效

// ✅ 正确写法：使用不可变发送缓冲 + strand 串行化回调
auto payload = std::make_shared<const std::string>("hello");
boost::asio::async_write(sock, boost::asio::buffer(*payload),
    boost::asio::bind_executor(strand_, [payload](auto, auto){}));
```

#### 坑 3：取消后立刻 `io.stop()`，跳过清理回调

```cpp
// ❌ 错误写法：已入队的 operation_aborted 与资源清理永远不会执行
timer.cancel();
io.stop();

// ✅ 正确写法：停止接收新请求 -> 取消挂起任务 -> work.reset() -> join() 等排空
timer.cancel();
work_guard.reset();
worker.join();
```

### 五、记忆锚点与高频自测问答

记忆锚点：**发起、完成、派发三分离；取消等于排入 `operation_aborted`；对象保活用 `shared_from_this()`；多线程并发靠 `strand`；续期防误杀加 `gen_` 代次号；优雅关闭不调 `stop()`。**

**1. 为什么 `timer.cancel()` 返回 `0` 并不代表取消失败或有 Bug？**

> [!answer]- 展开参考回答
> `cancel()` 返回 `0` 表示调用时刻没有挂起等待可取消，最常见原因有两个：一是定时器根本未启动，二是到期通知已经形成并排入了执行队列等待派发。业务代码必须能接受随后仍会执行的正常超时回调。

**2. `strand` 是不是给每个会话单独绑定一个固定操作系统线程？**

> [!answer]- 展开参考回答
> 不是。`strand` 是逻辑上的串行队列，它只保证绑定到同一 `strand` 的处理器不会并发重叠，并建立跨执行的内存同步关系。同一 `strand` 的前后两次回调可以先后运行在线程池中的不同工作线程上。

**3. 为什么不能在类的构造函数里调用 `shared_from_this()`？**

> [!answer]- 展开参考回答
> `enable_shared_from_this` 内部的弱引用是在外层 `std::shared_ptr` 接管对象时才初始化的。构造函数执行期间 `shared_ptr` 尚未完成控制块关联，此时调用会抛出 `std::bad_weak_ptr`。正确做法是把创建封装在静态工厂函数里，在构造完成后再启动异步任务。

**4. 既然已经有 `ec == operation_aborted` 判断，为什么实战中还要加 `timer_gen_` 代次号？**

> [!answer]- 展开参考回答
> 假如会话在超时前收到心跳并调用 `expires_after()` 续期，第 1 次等待会被取消并在稍后派发 `operation_aborted`，但若第 1 次等待其实已经到期入队，它派发时 `ec` 是成功而不是 `operation_aborted`。没有代次号过滤，旧的成功通知会误把刚续期的新会话判为超时。

**5. 优雅关闭 `io_context` 的标准顺序是什么？**

> [!answer]- 展开参考回答
> 按顺序执行四步：停止接受新连接与新任务、取消所有挂起的定时器与 socket 操作、调用 `executor_work_guard::reset()` 允许事件循环在队列为空时自然退出、最后 `join()` 所有工作线程等待回调完全排空。

**6. 为什么异步写操作中 `std::shared_ptr<std::vector<char>>` 仍可能发生悬垂？**

> [!answer]- 展开参考回答
> `shared_ptr` 只保证 `vector` 控制对象不被析构，不阻止其他路径对它做 `push_back` 或 `resize`。一旦触发扩容，底层堆数组会被重新分配并释放，而操作系统异步写仍持有旧地址。应提交不可变快照 `shared_ptr<const std::string>` 或在回调完成前独占该缓冲。

#### 0–3 分轻量自测表

| 评分 | 判定标准 |
| --- | --- |
| 0 分 | 认为 `cancel()` 后回调绝不会执行 |
| 1 分 | 知道要捕获 `shared_ptr`，但容易漏 `strand` 或 `io.stop()` 问题 |
| 2 分 | 能手写 `enable_shared_from_this` + `strand` + 单次终态状态机 |
| 3 分 | 能讲清代次号过滤、不可变发送缓冲与四步优雅关闭 |

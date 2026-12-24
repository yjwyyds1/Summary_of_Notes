---
id: CON-12
title: 工作窃取线程池教学实现与生命周期边界
aliases:
  - CON-12
  - 工作窃取线程池
  - Work_Stealing_ThreadPool
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.9.1 Thread pools (9.1.1 - 9.1.5 Work stealing)"
prerequisites:
  - "[[CON-01_线程管控jthread与stop_token协作取消]]"
  - "[[CON-05_future_promise_packaged_task与并发超时]]"
  - "[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]"
  - "[[CPP-36_Lambda闭包匿名类与std_function成本]]"
status: todo
estimated_minutes: 55
tags:
  - cpp20
  - thread-pool
  - work-stealing
  - function-wrapper
  - ccia
---

# CON-12：工作窃取线程池教学实现与生命周期边界

> 本课为进阶选修。先完成 CON-01/02/04/05、类与移动语义、lambda，再读下面的调度器。无需先学无锁栈或 Hazard Pointers。保留旧文件名兼容已有链接；这里不承诺完整生产线程池。
> 上一课：[[CON-11_Cache伪共享对齐与并发性能剖析]]；返回 [[00_学习总控台(MOC)]]。

## 一、学什么，以及边界在哪里

工作窃取把新产生的子任务放进当前工作线程的双端队列：自己取 front，其他线程偷 back。通常有利于分治局部性，但本例两端共用同一把 mutex，不能声称“消除锁争用”，也没有基准数据证明优于单队列池。

任务包装使用 `std::packaged_task<void()>` 保存一个捕获具体 `packaged_task<R()>` 的可移动 lambda。用户函数的返回值或异常进入具体的 future；无需重复维护手写虚函数包装器。它有分配与共享状态成本。

| 场景 | 约定与限制 |
| --- | --- |
| 构造失败 | 全部队列建好后才启动；入口接收 stop_token，catch 请求停止并 join 已启动线程 |
| 多实例 | TLS 同时记录所属池；向 B 提交时不能误用 A 的本地队列；辅助执行期间恢复原上下文 |
| 正常 close | 关闭外部提交入口，排空已接受任务及有限子任务后 join；不先 request_stop 丢弃任务 |
| close 后 submit | 池外提交抛异常；正在运行的池内任务可继续产生子任务，pending 计数覆盖它们 |
| 所有者生命周期 | 一个池外所有者调用 close/析构；销毁前停止其他外部 API 调用；禁止任务销毁所属池 |
| 任务不返回 | 不能强杀；阻塞 I/O、无限递归、无限提交会让 close 一直等 |
| 工作线程直接 child.get() | 仍可能饥饿死锁；工作窃取本身不能唤醒已阻塞的父任务 |
| 协同等待 | 轮询 future 并 run_pending_task；只适用于依赖无环、叶子会结束、未持有执行所需锁的任务 |
| 资源与调度 | 队列无界、yield 空转；无背压、取消接口、公平性/延迟保证；不能作为网络服务默认线程池 |

## 二、先看生命周期，再看代码

```mermaid
flowchart TD
    A[创建全部队列] --> B[启动读取 stop_token 的线程]
    B --> C[接受任务并先增加 pending]
    C --> D[本地 / 全局 / 窃取后执行]
    D --> E[完成后减少 pending]
    C --> F[close 关闭外部入口]
    F --> G[等待 pending 为零再 join]
    B -->|启动抛异常| H[request_stop 全部已启动线程再 join]
```

`jthread` 析构只负责发停止请求再 join；任务入口必须合作读取 token。仅把线程容器放在成员末尾，无法补救“不读取停止请求”的启动失败路径。本例把正常排空和启动失败回收分开处理。

本地队列的任务发布前先增加 pending，入队失败则回退计数，防止窃取者先执行完成造成计数下溢。close 与外部 submit 由同一个 gate 串行化：先入队的任务被排空，后到的提交明确失败。

## 本章用到的头文件、系统调用与命令参数速查

### 头文件与 C++/POSIX 接口速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、关键参数与返回值（含失败/`-1`/`errno`） | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::packaged_task<void()>` / `<R()>` | `<future>`（C++11） | 统一可移动任务槽（内层 `packaged_task<R()>` 捕获返回值或异常进 `future`，外层 `void()` 类型擦除进队列） | 仅可移动不可拷贝；**先 `get_future()` 再 `std::move`**；需用 `[r = std::move(result)]() mutable { r(); }` |
| `std::future::wait_for(0s)` | `<future>` + `<chrono>`（C++11/14） | 协同等待时零时长探测任务是否 `std::future_status::ready`，未就绪则主动调用 `run_pending_task()` | **坑**：工作线程内直接 `child.get()` 阻塞极易饥饿死锁（尤其线程池仅 1~2 线程时） |
| `std::jthread` / `std::stop_token` | `<thread>` + `<stop_token>`（**C++20**，C++17 无） | 启动失败时遍历已启动线程调 `request_stop()` + `join()`；**正常 `close()` 不先 `request_stop()`** 而是等 `pending_ == 0` 排空 | `threads_` 必须声明在队列与锁**之后**（最后声明最先析构），但构造展开仍须显式 `catch` 停止并回收 |
| `std::thread::hardware_concurrency()` | `<thread>`（C++11） | 返回硬件并发线程数；**规范允许返回 `0`**，故代码必写 `if (!count) count = 2;` 兜底 | 容器限流场景下它常返回宿主机核数而非 cgroup 配额 |
| `std::invoke_result_t<Func&>` | `<type_traits>`（**C++17**；替代 C++11 `result_of_t`） | 编译期推导 `Func` 调用后的返回类型 `R`，用于 `submit` 的返回类型 `std::future<R>` | 必须 `#include <type_traits>` |
| `std::deque<Task>` / `std::queue<Task>` / `std::vector<std::unique_ptr<Q>>` | `<deque>` / `<queue>` / `<vector>` / `<memory>` | 本人 `push_front`/`pop_front`（LIFO 保局部性），窃取者 `pop_back`（FIFO 减竞争）；队列装 `unique_ptr` 因为内部 `std::mutex` 不可移动 | 本教学版两端共用一把 `mutex`，未宣称消除锁争用 |
| `inline static thread_local` | C++17 语言特性（`inline static` + C++11 `thread_local`） | 缓存当前线程的 `owner_`（所属池指针防多实例串线）、`local_` 与 `index_`；RAII `Context` 守卫在退出时自动恢复原值 | 漏存 `owner_` 会导致向池 B 提交任务时误投递进池 A 的本地队列 |
| `std::atomic<std::size_t>` (`pending_`) | `<atomic>`（C++11） | 统计排队 + 执行中的任务总数；**必须在入队发布前 `++pending_`**，入队异常回退 `--pending_` | 先发布后计数会导致窃取者先执行完并 `--pending_` 造成无符号下溢 |
| `std::mutex` / `std::lock_guard` | `<mutex>`（C++11；C++17 CTAD） | `gate_` 串行化外部 `submit()` 与 `close()` 状态切换及 `global_` 队列访问 | 严禁在池内任务中调用本池 `close()`（代码主动检查 `owner_ == this` 抛 `logic_error`） |
| `std::iota` / `std::accumulate` | `<numeric>`（C++98/11） | `iota(begin, end, 1)` 填充 `1..200000`；`accumulate(..., 0LL)` 累加（初值必写 `0LL` 防 32 位 `int` 溢出） | 写 `0` 会按 `int` 累加溢出 |
| `assert` / `std::size_t` / `std::cout` / `std::runtime_error` / `std::move` | `<cassert>` / `<cstddef>` / `<iostream>` / `<stdexcept>` / `<utility>` | 回归测试断言 / 下标与计数类型 / 输出结果 / 关闭后拒绝与异常注入 / 任务所有权移动 | `assert` 仅在未定义 `NDEBUG` 时生效 |

### 命令与参数拆解表

| 命令 / 参数 | 作用与关键说明 |
| :--- | :--- |
| `g++ -std=c++20 -O2 -pthread -Wall -Wextra -Wpedantic con12_work_stealing_pool.cpp -o con12` | `-std=c++20`（`jthread`/`stop_token` 必需）；`-O2` 二级优化；`-pthread` 链接 POSIX 线程库；`-Wall -Wextra -Wpedantic` 全量告警并严查 ISO C++ 兼容性 |
| `./con12` | 运行验证并行求和、异常传播、1000 任务排空、关闭后拒绝及跨池路由 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、单文件教学实现

保存为 `con12_work_stealing_pool.cpp`。本节是唯一实现，避免分段示例与完整代码不一致。

```cpp
#include <atomic>
#include <cassert>
#include <chrono>
#include <cstddef>
#include <deque>
#include <future>
#include <iostream>
#include <memory>
#include <mutex>
#include <numeric>
#include <queue>
#include <stdexcept>
#include <thread>
#include <type_traits>
#include <utility>
#include <vector>

using Task = std::packaged_task<void()>; // C++20 可移动的统一任务槽

class WorkStealingQueue {
    std::deque<Task> tasks_;
    std::mutex mutex_;
public:
    void push(Task t) { std::lock_guard lock(mutex_); tasks_.push_front(std::move(t)); }
    bool pop(Task& t, bool steal = false) {
        std::lock_guard lock(mutex_);
        if (tasks_.empty()) return false;
        t = std::move(steal ? tasks_.back() : tasks_.front());
        if (steal) tasks_.pop_back(); else tasks_.pop_front();
        return true;
    }
};

class WorkStealingThreadPool {
    std::mutex gate_;
    bool accepting_ = true; // gate_ 保护外部提交入口
    std::atomic<std::size_t> pending_{0}; // 排队 + 执行中的任务
    std::queue<Task> global_;
    std::vector<std::unique_ptr<WorkStealingQueue>> queues_;
    inline static thread_local WorkStealingThreadPool* owner_ = nullptr;
    inline static thread_local WorkStealingQueue* local_ = nullptr;
    inline static thread_local std::size_t index_ = 0;
    struct Context {
        WorkStealingThreadPool* old_owner = owner_;
        WorkStealingQueue* old_local = local_;
        std::size_t old_index = index_;
        Context(WorkStealingThreadPool* p, WorkStealingQueue* q, std::size_t i) {
            owner_=p; local_=q; index_=i;
        }
        ~Context() { owner_=old_owner; local_=old_local; index_=old_index; }
    };
    bool pop_global(Task& t) {
        std::lock_guard lock(gate_);
        if (global_.empty()) return false;
        t=std::move(global_.front()); global_.pop(); return true;
    }
    bool steal(Task& t) {
        const auto start = owner_ == this ? index_ : 0;
        for (std::size_t i=0; i<queues_.size(); ++i)
            if (queues_[(start+i+1)%queues_.size()]->pop(t,true)) return true;
        return false;
    }
    bool drained() {
        std::lock_guard lock(gate_);
        return !accepting_ && pending_.load() == 0;
    }
    void worker(std::stop_token stop, std::size_t i) {
        Context context(this,queues_[i].get(),i);
        while (!stop.stop_requested() && !drained()) run_pending_task();
    }
    // 最后声明：构造展开时也先回收线程，再销毁队列和锁。
    std::vector<std::jthread> threads_;
public:
    explicit WorkStealingThreadPool(unsigned count=std::thread::hardware_concurrency()) {
        if (!count) count=2;
        for (unsigned i=0; i<count; ++i) queues_.push_back(std::make_unique<WorkStealingQueue>());
        threads_.reserve(count);
        try {
            for (unsigned i=0; i<count; ++i) {
                threads_.emplace_back([this,i](std::stop_token stop) { worker(stop,i); });
            }
        } catch (...) {
            for (auto& t : threads_) t.request_stop();
            for (auto& t : threads_) if (t.joinable()) t.join();
            throw;
        }
    }
    ~WorkStealingThreadPool() { close(); }
    // 仅由一个池外所有者调用；销毁前须停止其他外部 API 调用。
    void close() {
        if (owner_ == this) throw std::logic_error("close must be called outside this pool");
        { std::lock_guard lock(gate_); accepting_=false; }
        // 不先 request_stop：正常关闭要排空已接受任务及其子任务。
        for (auto& t : threads_) if (t.joinable()) t.join();
        threads_.clear();
    }
    template<class Func>
    auto submit(Func f) -> std::future<std::invoke_result_t<Func&>> {
        using R=std::invoke_result_t<Func&>;
        std::packaged_task<R()> result(std::move(f));
        auto future=result.get_future();
        Task task([r=std::move(result)]() mutable { r(); });
        std::lock_guard lock(gate_);
        if (!accepting_ && owner_ != this) throw std::runtime_error("pool closed");
        ++pending_; // 必须先计数，再发布到可被窃取的本地队列
        try {
            if (owner_ == this && local_) local_->push(std::move(task));
            else global_.push(std::move(task));
        } catch (...) { --pending_; throw; }
        return future;
    }
    void run_pending_task() {
        Task task;
        const bool own = owner_ == this;
        if ((own && local_ && local_->pop(task)) || pop_global(task) || steal(task)) {
            Context context(this,own ? local_ : nullptr,own ? index_ : 0);
            task(); // 用户异常由内部 result packaged_task 保存到 future
            --pending_;
        } else std::this_thread::yield();
    }
};

long long parallel_sum(WorkStealingThreadPool& pool, const std::vector<int>& data,
                       std::size_t l, std::size_t r) {
    if (r-l<=1024) return std::accumulate(data.begin()+l,data.begin()+r,0LL);
    auto m=l+(r-l)/2;
    auto left=pool.submit([&,l,m]{return parallel_sum(pool,data,l,m);});
    auto right=parallel_sum(pool,data,m,r);
    while (left.wait_for(std::chrono::seconds(0)) != std::future_status::ready) pool.run_pending_task();
    return left.get()+right;
}

int main() {
    using namespace std::chrono_literals;
    std::vector<int> data(200000); std::iota(data.begin(),data.end(),1);
    WorkStealingThreadPool pool(2);
    assert(parallel_sum(pool,data,0,data.size())==20000100000LL);
    auto failed=pool.submit([]()->int { throw std::runtime_error("task error"); });
    try { failed.get(); assert(false); } catch (const std::runtime_error&) {}
    std::atomic<int> count=0;
    for(int i=0;i<1000;++i) pool.submit([&]{++count;});
    pool.close(); assert(count==1000); // close 排空，无 broken_promise
    try { pool.submit([]{}); assert(false); } catch(const std::runtime_error&) {}
    WorkStealingThreadPool a(1), b(1);
    auto cross=a.submit([&]{auto f=b.submit([]{return 42;});
        if(f.wait_for(2s)!=std::future_status::ready) return -1;
        return f.get();});
    assert(cross.get()==42); // B.submit 不应误投递到 A 的 TLS 队列
    std::cout << "sum=20000100000; drain, exception, cross-pool tests passed\n";
}
```

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra -Wpedantic con12_work_stealing_pool.cpp -o con12
./con12
```

预期输出 `sum=20000100000; drain, exception, cross-pool tests passed`。代码验证求和、任务异常传播、1000 个任务排空、close 后提交拒绝及双实例路由；断言通过不等于无数据竞争证明或吞吐测试。

## 四、回归实验与限制

1. **启动失败注入**：在构造循环的 emplace_back 前加入 `if (i == 1) throw std::runtime_error("injected launch failure");`，池外 `try { WorkStealingThreadPool p(2); } catch (...) {}` 应及时返回。旧版入口不读 token，会在部分构造展开时 join 挂住。本次验证使用 3 秒进程截止时间防止测试本身挂起；不模拟真实 OS 资源耗尽。
2. **排空检查**：提交多个计数任务而不取 future，调用 close 后计数必须等于提交数。递归任务应有有限终止条件；正常 close 不应把已接受任务变成 broken_promise。
3. **单工作线程递归**：把求和池改为 1 个线程，并将根求和也 submit 到池中，保持协同等待，仍应得到正确结果。若换成 child.get() 直接阻塞，单线程父等子就可能永久卡住；不要把这种示例当成安全用法。
4. **多池上下文**：除了 A 内提交到 B，也要测试 A 执行中调用 B.run_pending_task，B 的任务再向 B 提交；离开 B 后上下文应恢复为 A。所有跨池任务的依赖仍需无环。

下一步若要用于项目，应先用 CON-04/05 写一个有界阻塞队列和明确关闭协议，再评估是否确实需要窃取；空闲挂起、资源限额与性能比较均未在本课完成。

## 五、自测

- jthread 的 stop 请求为什么不能代替任务取消？
- 为什么局部 TLS 指针还必须配上 owner？
- 为什么 pending 包含执行中任务，而不是仅统计队列长度？
- 同池任务直接 future.get 为什么仍可能死锁？

## 六、本课通关打卡（原进度保留；“工程完整/全部学完”旧措辞不构成验收）

- [ ] 能用自己的话讲清工作窃取线程池的 4 大支柱：`FunctionWrapper`、LIFO/FIFO 双端队列、`run_pending_task()` 的协同等待边界与成员析构顺序。
- [ ] 已在本地分步编译运行 `con12_work_stealing_pool.cpp`，验证有限分治任务中 20 万元素并行求和输出 `20000100000`。
- [ ] 能画图比较有锁单队列与本课窃取池，解释协同等待、关闭排空及尚未验证的性能差异。


## 原始依据与本次核验

核验日期：2026-11-28。以下仅支持列出的修订点；`source_books` 是阅读线索，不表示已逐章核验。

- [C++ 工作草案：thread.jthread.cons](https://eel.is/c++draft/thread.jthread.cons)：jthread 启动异常及析构的 request_stop/join 语义；是工作草案，不冒充已核验的某一版 ISO 成文文本。
- [C++ 工作草案：futures.unique.future](https://eel.is/c++draft/futures.unique.future)：get/wait 等待共享状态，不自动调度线程池任务。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-11_Cache伪共享对齐与并发性能剖析]]
- **下一课**：[[ALGO-01_复杂度均摊分析与循环不变量]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

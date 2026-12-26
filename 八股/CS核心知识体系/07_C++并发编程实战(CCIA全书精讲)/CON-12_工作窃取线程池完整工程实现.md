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
| 资源与调度 | 队列无界、yield 空转；无背压、取消接口、公平性 延迟保证；不能作为网络服务默认线程池 |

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

## 本章用到的头文件、库接口与命令参数

> [!note] 通用容器、互斥锁与算法见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]，编译参数见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `std::packaged_task` 与 `std::invoke_result_t`

统一可移动任务槽并推导 `submit` 的返回类型 `std::future<R>`：

```cpp
#include <future>
#include <type_traits>

using R = std::invoke_result_t<Func&>; // C++17，替代已移除的 result_of_t
std::packaged_task<R()> task(std::forward<Func>(f));
std::future<R> fut = task.get_future(); // 必须先 get_future() 再 std::move
```

- 头文件与版本：`<future>`（C++11）、`<type_traits>`（**C++17**）。`packaged_task` 仅可移动不可拷贝，外层类型擦除需写 `[r = std::move(task)]() mutable { r(); }`。
- 协同等待用 `fut.wait_for(0s) == std::future_status::ready`（`<chrono>`）：未就绪时主动调用 `run_pending_task()`，防止工作线程内直接 `get()` 造成饥饿死锁。

### `std::jthread` `std::stop_token` 与 `inline static thread_local`

- `std::jthread` `std::stop_token`（`<thread>` `<stop_token>` **C++20**）：启动失败时对已启动线程调 `request_stop()` + `join()`；正常 `close()` 不先 `request_stop()`，而是等 `pending_ == 0` 排空。`threads_` 须声明在队列与锁之后，保证先停止汇合再销毁共享状态。
- `std::thread::hardware_concurrency()`：规范允许返回 `0`，必须写 `if (!count) count = 2;` 兜底；容器限流下常返回宿主机核数。
- `inline static thread_local`（**C++17**）：缓存当前线程的 `owner_`（所属池指针，防多实例串线）、`local_` 与 `index_`，并用 RAII `Context` 守卫退出时恢复原值。

### `pending_` 原子计数与双端队列

- `std::atomic<std::size_t> pending_`（`<atomic>`）：必须在入队发布前 `++pending_`，入队异常时回退 `--pending_`，否则窃取者先执行完会造成无符号下溢。
- `std::deque<Task>`（本人 `push_front` `pop_front` 保 LIFO 局部性，窃取者 `pop_back` 走 FIFO 减竞争）放入 `std::vector<std::unique_ptr<Q>>`（因为内部 `std::mutex` 不可移动）。本教学版两端共用一把 `mutex`，未宣称消除锁争用。
- 其余 `std::mutex` `std::lock_guard` `std::iota` `std::accumulate`（初值必写 `0LL` 防 32 位 `int` 溢出）`assert` 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

### 本章编译与运行命令

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra -Wpedantic con12_work_stealing_pool.cpp -o con12
./con12
```

- `-std=c++20`：`jthread` 与 `stop_token` 必需。
- `-O2 -pthread -Wall -Wextra -Wpedantic`：二级优化、链接 POSIX 线程库、开启严格告警并检查 ISO C++ 兼容性。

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

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 什么是工作窃取（Work-Stealing）？它比“所有工作线程共用一个全局队列”好在哪里？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：工作窃取是让每个工作线程拥有自己的**本地任务队列**，优先处理自己的任务；只有当自己空闲时，才去别的忙碌线程队列里“偷”任务执行，从而大幅降低锁竞争并改善负载均衡。
> - **原理解释**：如果所有线程只共用一个全局任务队列，高并发短任务场景下所有线程都在抢同一把全局锁，性能很快见顶；且任务在线程间来回迁移还会破坏 CPU 缓存局部性。工作窃取把大多数入队和出队都分散到线程自己的本地队列上，只有空闲线程才会跨队列偷取。
> - **常见误区**：以为工作窃取就能完全消除所有跨线程同步；当任务提交来自外部主线程或发生窃取时，仍需合适的队列锁或无锁同步机制保护。

### 2. [机制追问] 在经典工作窃取模型里，为什么本地任务队列常采用双端队列（Deque），并且“自己取”和“别人偷”从相反两端进行？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：自己从队列同一端按 **LIFO（后进先出）** 取任务有利于利用热缓存局部性；别人从另一端按 **FIFO（先进先出）** 偷任务既能减少和主人争抢同一端节点的冲突，又通常能偷到更早生成、粒度更大的任务。
> - **原理解释**：用 `std::deque`（`<deque>`）或专用环形双端队列举例：线程刚刚派生出的子任务数据大概率还躺在当前核心的 L1/L2 缓存里，自己立刻 `pop_back()` 拿它跑最划算；而远处的空闲线程 `pop_front()` 偷走队头较老的任务，往往可以减少窃取次数，并避免和主人同时操作同一侧造成冲突。
> - **常见误区**：让空闲线程也从 `back` 端偷任务，结果不仅破坏了主人的缓存局部性，还让主客双方总在同一端撞锁。

### 3. [基础必答] 线程池里的工作线程数量一般怎么估算？CPU 密集型和 I/O 密集型有什么不同？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：CPU 密集型任务一般设置在核心数 `N` 或 `N + 1` 左右以减少上下文切换；I/O 密集型任务因为线程大量时间在阻塞等待，通常需要设得比核心数更大（例如按等待时间占比估算），或干脆改用异步 I/O 事件循环。
> - **原理解释**：可以通过 `std::thread::hardware_concurrency()`（`<thread>`，C++11）获取逻辑核心数提示（注意处理返回 `0` 的兜底情况）。CPU 密集型如果开远超核心数的线程，多线程并不能凭空增加算力，反而增加调度切换与缓存冲刷成本；经验公式中 I/O 密集型常参考 `N * (1 + 等待时间 / 计算时间)` 作为初始压测起点，最终仍以真实基准测试为准。
> - **常见误区**：不区分任务类型无脑把线程数开成 200 或 1000，以为线程越多跑得越快。

### 4. [易混辨析] 线程池析构“优雅停机（Graceful Shutdown）”和“立即停机”有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：优雅停机会先拒绝新任务提交，再把队列里已接收的存量任务执行完毕，最后才唤醒并 `join()` 所有工作线程；立即停机会直接置停止标志，未执行的任务可能被丢弃或以异常/取消状态结束。
> - **原理解释**：工程里若直接设置 `stop = true` 让工作线程立刻退出循环，可能会导致调用方手里正在等待的 `std::future` 对应任务永远没执行（进而触发 `std::future_error::broken_promise`）或丢失已承诺的持久化请求。因此在提交和停止状态转换期间需要明确约定契约（如先标 `closing` 排干队列，再标 `stop` 退出）。
> - **常见误区**：停机时忘记调用 `cv.notify_all()` 唤醒正在睡眠的工作线程，导致析构函数的 `join()` 永久卡死。

### 5. [基础必答] 往线程池提交的任务函数如果抛出了未捕获异常，会怎么样？怎么正确处理？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：如果不做包装捕获，工作线程里未捕获的异常会直接触发 `std::terminate()` 杀掉整个进程；如果用 `std::packaged_task`（`<future>`）包装任务，异常会被自动捕获并转存进关联的 `std::future`，等调用方 `get()` 时重新抛出。
> - **原理解释**：对于“关心返回值或异常”的任务，`std::packaged_task` 把返回值与异常统一路由到共享状态，工作线程不会崩；对于“发射后不管（fire-and-forget）”的后台任务，工作线程执行循环外层仍应有统一的 `try catch` 记录日志并防止整个线程池崩溃。
> - **常见误区**：提交了抛出异常的任务却丢弃了返回的 `std::future`，以为异常会“自动打印出来”，实际上异常会被悄悄吞没在被销毁的共享状态里，线上排查极难发现。

## 六、本课通关打卡（原进度保留；“工程完整 全部学完”旧措辞不构成验收）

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

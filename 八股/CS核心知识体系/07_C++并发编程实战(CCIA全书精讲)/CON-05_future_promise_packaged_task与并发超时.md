---
id: CON-05
title: future、promise、packaged_task 与并发超时
aliases:
  - CON-05
  - future与promise
  - packaged_task与steady_clock超时
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.4.2 - 4.3 Waiting for one-off events with futures & Waiting with a time limit"
  - "ISO/IEC 14882:2020 [futures]"
prerequisites:
  - "[[CON-04_condition_variable防虚假唤醒与阻塞队列]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - future
  - promise
  - packaged_task
  - async
  - steady_clock
---

# CON-05：future、promise、packaged_task 与并发超时

> [!abstract] 🧭 本课定位
> 学完本课，你能透彻理解异步共享状态（Shared State）的引用计数生命周期，熟练运用 `std::async`、`std::packaged_task`、`std::promise` 与 `std::shared_future` 传递一次性结果与跨线程异常，并用单调时钟 `steady_clock` 实现永不回拨的超时控制。
> - **跨科联动**：[[CON-12_工作窃取线程池完整工程实现]] · [[OS-05_并发原语CAS自旋锁互斥锁与信号量]]
> - **上一课**：[[CON-04_condition_variable防虚假唤醒与阻塞队列]] ｜ **下一课**：[[CON-06_C++内存模型atomic无锁判定与CAS循环]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

条件变量非常适合“源源不断生产和消费的队列”，但如果你只需要**等待一个一次性事件（One-off Event）并拿到它的返回值或异常**——比如异步发起一次 RPC 请求、或者往线程池丢一个计算函数并拿回结果——直接用裸 `std::thread` 或 `condition_variable` 会非常痛苦：

- **痛点 1：裸 `std::thread` 吞掉返回值，遇异常直接崩进程**。线程入口函数的返回值会被直接丢弃；如果子线程抛出了未捕获异常，C++ 运行时会当场调用 `std::terminate()` 杀死整个进程，主线程根本没机会 `try-catch`。
- **痛点 2：手写 `mutex + cv` 五件套太繁琐**。为了拿回一个 `int` 返回值，你必须手动定义 `std::mutex`、`std::condition_variable`、`bool ready`、`std::optional<int> result` 和 `std::exception_ptr err` 五个变量。

**`std::future` 家族的核心思路**：把它想象成**“餐厅取餐系统”**。
1. **堆上共享状态（Shared State）** 就是餐厅中间的**智能取餐柜**（里面内置了互斥锁、条件变量、引用计数，以及一个能存返回值 `T` 或异常 `std::exception_ptr` 的格子）。
2. **生产者三剑客（`async` `packaged_task` `promise`）** 是后厨厨师，负责把做好的菜（或“食材售罄”的异常）塞进取餐柜并按下就绪按钮。
3. **`std::future<T>`** 是你手里的**一次性取餐小票**——你随时可以用 `wait_for(20ms)` 看看好了没，或者用 `get()` 阻塞取出结果（若后厨塞的是异常，`get()` 会在你的线程里原样重抛出来！）。

> [!summary] ⚡ 核心结论
> 1. **`std::future` 是独占的一次性小票**：`fut.get()` 采用移动语义取走结果，**只能调用 1 次**；第二次调用会直接抛出 `std::future_error(no_state)`。
> 2. **生产者三剑客各司其职**：`std::async(launch::async, ...)` 一键派生临时异步线程；`std::packaged_task` 把函数打包塞进**线程池队列**；`std::promise` 在异步网络/IO 回调里**手动设置值或异常**。
> 3. **一写多读必须转 `std::shared_future`**：多个线程同时等待同一个异步结果时，必须调用 `fut.share()` 转为 `shared_future`，且**每个线程必须持有按值拷贝的独立副本**。
> 4. **超时控制唯一指定 `steady_clock`**：所有 `wait_for` `wait_until` 必须基于单调递增时钟 `std::chrono::steady_clock`，严禁用受 NTP 校时回拨影响的 `system_clock`。

---

## 二、核心原理分步讲透

### 2.1 生产者三剑客、共享状态与消费者的架构全景

无论你用哪一种生产者，它们在底层都指向堆上同一个引用计数的共享状态（libstdc++ 中名为 `_State_baseV2`）：

```mermaid
flowchart TD
    subgraph Producers["生产者端 (写入通道)"]
        P1["std::promise<T><br/>手动 set_value / set_exception"]
        P2["std::packaged_task<R(Args...)><br/>调用 operator() 自动写结果"]
        P3["std::async(launch::async, fn)<br/>自动建线程 + 写结果"]
    end

    subgraph State["堆上共享状态 (Shared State)"]
        S1["atomic<int> ref_count (引用计数)"]
        S2["mutex + condition_variable (就绪同步)"]
        S3["union { T value; exception_ptr err; }"]
    end

    subgraph Consumers["消费者端 (读取通道)"]
        C1["std::future<T><br/>独占所有权, get() 仅限 1 次"]
        C2["std::shared_future<T><br/>可拷贝副本, 多线程并发 get()"]
    end

    P1 --> S3
    P2 --> S3
    P3 --> S3
    S3 --> S2
    S2 -- "就绪时 notify_all()" --> C1
    C1 -- "fut.share() 转移所有权" --> C2
```

### 2.2 为什么 `promise` 销毁了，`future.get()` 却不会永久死锁？

很多同学担心：如果子线程拿着 `std::promise<int>`，结果半路因为某个 `if (error) return;` 提前退出了，根本没调 `set_value()`，主线程的 `fut.get()` 会不会永远睡死过去？

**绝不会！这就是引用计数共享状态与 `broken_promise` 的威力**：
1. 当 `promise` 和 `future` 配对创建时，堆上 Shared State 的引用计数 `ref_count = 2`。
2. 如果子线程还没调用 `set_value()` 或 `set_exception()`，就让 `std::promise`（或未执行的 `std::packaged_task`）离开了作用域被析构：
3. `~promise()` 析构函数会检查共享状态是否已就绪；若发现**尚未就绪**，析构函数会自动往共享状态里写入一个 **`std::future_error(std::future_errc::broken_promise)`** 异常，并调用 `notify_all()` 唤醒正在死等的 `future.get()`！

### 2.3 `std::async` 的两大隐蔽陷阱：惰性求值与析构隐式 `join()`

虽然 `std::async` 看起来最省事，但 C++ 标准委员会在制定 `std::async` 时留下了两个极易踩中的大坑：

1. **陷阱 A：默认启动策略不保证真开线程！**
   - 如果你不传第一个参数，直接写 `auto f = std::async(my_func);`，默认策略是 `std::launch::async | std::launch::deferred`。
   - 标准库有权选择 `deferred`（惰性推迟）：**根本不创建新线程**，直到你调用 `f.get()` 或 `f.wait()` 的那一刻，才在当前主线程同步执行 `my_func()`！
   - 更致命的是，如果你写循环轮询 `while (f.wait_for(10ms) != future_status::ready)`，在 `deferred` 模式下 `wait_for` 永远只返回 `future_status::deferred`，导致 **100% 死循环**！因此工程中**必须显式写出 `std::launch::async`**。
2. **陷阱 B：`std::async` 返回的 `future` 析构时会隐式阻塞 `join()`！**
   - 由 `promise` 或 `packaged_task` 产生的 `future`，析构时只把 Shared State 引用计数减 1，**绝不阻塞**。
   - **唯独由 `std::async(std::launch::async, ...)` 产生的共享状态**，里面藏着后台线程句柄；当持有该共享状态的**最后一个 `future`（或 `shared_future`）析构时，析构函数会强制阻塞等待后台线程执行完毕（隐式 `join`）**！
   - 这意味着如果你写 `std::async(std::launch::async, task1);` 而不把返回值赋给局部变量，临时 `future` 在分号处当场析构阻塞，你的异步代码瞬间退化成 100% 串行执行！

### 2.4 三大异步生产者与两类时钟对比速查表

| 原语 时钟 | 是否建线程 | `~future()` 是否阻塞 | 核心适用场景 |
| :--- | :--- | :--- | :--- |
| `std::async(launch::async, fn)` | 自动创建线程 | **是（最后一个 `future` 析构时阻塞 `join`）** | 极简单的临时后台任务（高并发服务端慎用，防线程爆炸） |
| `std::packaged_task<R(Args...)>` | 不创建线程 | 否 | **线程池标准积木**：打包任务投递进队列，由工作线程调用 `task()` |
| `std::promise<T>` | 不创建线程 | 否（未设值析构写 `broken_promise`） | 异步回调解耦（如 epoll/RPC 回调到时手动 `set_value`）、发令枪 |
| `std::chrono::steady_clock` | — | — | **并发超时唯一指定时钟**：物理单调递增（`CLOCK_MONOTONIC`），永不回拨 |
| `std::chrono::system_clock` | — | — | 日历墙上时钟（`CLOCK_REALTIME`），NTP 校时会跳变，**严禁用于超时** |

### 2.5 渐进心算：先在同一线程走完四行 `packaged_task`

拆掉队列和线程，先用 4 行顺序代码看清“谁执行函数、谁保存结果、谁取走结果”：

```cpp
std::packaged_task<int()> job([] { return 42; });
auto result = job.get_future();
job();
int answer = result.get();
```

1. `int()` 表示无参、返回 `int` 的函数类型；第 1 行只是把 lambda 包装起来，**并未执行**。
2. `get_future()` 拿到读取端，与 `job` 关联到同一份共享状态（初始为未就绪）。
3. `job()` 才真正调用函数：把 `42`（或抛出的异常）写入共享状态并标为就绪。
4. `get()` 等待就绪并取值，或在调用处重抛异常；两种情况都会消耗该 `future` 的一次读取机会。

**预测**：只在这 4 行中交换后两行（先 `result.get()` 再 `job()`），程序能自己算出 `42` 吗？

> [!question]- 找出谁能把结果设为就绪
> 不能，会**单线程自死锁**。唯一的执行线程先阻塞在 `result.get()` 等待就绪，永远走不到 `job()`。多线程版本把第 3 行交给独立工作线程，提交者等待时才有人推进任务。

**最低通关**：能分清 `packaged_task`、`future` 和工作线程各自负责什么，并判断有界任务队列何时能接纳第 3 个任务。

> [!note]- 🔎 进阶拓展：多阶段总超时预算与 C++20 `std::latch` `std::barrier`
> - **多阶段超时为什么优先用 `wait_until(deadline)`？**
>   假设一次请求内部要依次等待 A、B 两个异步结果，且要求**总耗时不超过 50ms**。如果分别写 `f1.wait_for(50ms)` 和 `f2.wait_for(50ms)`，最坏会等 100ms（加上中间线程调度甚至更久）。正确做法是在开头算好一个绝对截止点 `auto deadline = std::chrono::steady_clock::now() + 50ms;`，后续所有步骤统一调用 `f1.wait_until(deadline)` 和 `f2.wait_until(deadline)`。
> - **C++20 更轻量的发令枪**：如果你只需要“主线程一声令下，N 个线程同时起跑”而不需要传递数据或异常，C++20 的 `<latch>`（一次性门栓 `std::latch`）和 `<barrier>`（可复用栅栏 `std::barrier`）直接基于原子计数 + `futex` 实现，省去了 `promise<void>` 的堆内存分配开销。

---

## 本章用到的头文件、系统调用与命令参数速查

线程、锁和条件变量见 [[CON-01_线程管控jthread与stop_token协作取消]]、[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]] 和 [[CON-04_condition_variable防虚假唤醒与阻塞队列]]。`promise` 和 `wait_for` 的基础用法也见 [[PRJ04_测试分层与故障注入]]。下面的完整程序使用 C++17。

### `std::future::get` 接收结果

```cpp
#include <cassert>
#include <future>

int main() {
    std::promise<int> producer;
    std::future<int> result = producer.get_future();
    producer.set_value(42);
    int value = result.get();
    assert(value == 42);
}
```

`<future>` 的 `get()` 等待结果就绪并取得值。如果生产端保存了异常，`get()` 会重新抛出异常。普通 `future` 的 `get()` 消费共享状态，之后不应再次调用；可用 `valid()` 检查状态。

### `std::future::wait_for` 有限等待

```cpp
#include <cassert>
#include <chrono>
#include <future>

int main() {
    std::promise<int> producer;
    auto result = producer.get_future();
    auto status = result.wait_for(std::chrono::milliseconds(1));
    assert(status == std::future_status::timeout);
    producer.set_value(5);
}
```

结果尚未提供时，带时限的 `wait_for` 返回 `timeout`；就绪时返回 `ready`。延迟执行的 `async` 任务可能返回 `deferred`。`wait_until` 接受时间点，多阶段共享总等待预算时可复用同一个 `steady_clock` 截止时间。

### `std::shared_future` 让多处读取同一个结果

```cpp
#include <cassert>
#include <future>

int main() {
    std::promise<int> producer;
    std::shared_future<int> result = producer.get_future().share();
    auto second = result;
    producer.set_value(8);
    assert(result.get() == 8);
    assert(second.get() == 8);
}
```

`share()` 把普通 `future` 的状态转给 `shared_future`。后者可以复制，每个副本都能读取同一结果。跨线程使用时可给每个线程自己的副本，并确保返回值引用的使用不超过共享状态寿命。

### `std::packaged_task` 包装可调用任务

```cpp
#include <cassert>
#include <future>
#include <thread>
#include <utility>

int main() {
    std::packaged_task<int(int)> task([](int n) { return n * 2; });
    auto result = task.get_future();
    std::thread worker(std::move(task), 3);
    worker.join();
    int value = result.get();
    assert(value == 6);
}
```

`packaged_task<int(int)>` 包装接收一个 `int`、返回 `int` 的任务。调用任务时结果或异常进入共享状态，包装器本身不创建线程。这里先取得 `future`，再将只能移动的任务交给线程执行。

### `promise::set_exception` 传递失败

```cpp
#include <cassert>
#include <exception>
#include <future>
#include <stdexcept>

int main() {
    std::promise<int> producer;
    auto result = producer.get_future();
    try { throw std::runtime_error("failed"); }
    catch (...) { producer.set_exception(std::current_exception()); }
    try { (void)result.get(); }
    catch (const std::runtime_error&) { return 0; }
    return 1;
}
```

`set_exception` 接收 `exception_ptr`，让接收端调用 `get()` 时重新抛出异常。每个 `promise` 的共享状态只能成功设置一次；生产端在未设置结果时销毁会使接收端观察到 `broken_promise`。

### `std::async` 启动异步任务

```cpp
#include <cassert>
#include <future>

int main() {
    auto result = std::async(std::launch::async, [] { return 6; });
    int value = result.get();
    assert(value == 6);
}
```

`launch::async` 请求异步执行并返回 `future`。省略启动策略时实现可选择延迟执行。异步任务关联的最后一个 future 在释放共享状态时可能等待任务结束，因此保留返回值并明确等待时机。

### `std::latch` 等待一次性事件

```cpp
#include <latch>
#include <thread>

int main() {
    std::latch ready(1);
    std::jthread worker([&] { ready.count_down(); });
    ready.wait();
}
```

`<latch>` 和 `jthread` 需要 C++20。计数减至零后等待结束；`latch` 是一次性的。`<barrier>` 提供可重复阶段同步的工具。编译与 `-pthread` 见 [[CON-01_线程管控jthread与stop_token协作取消]]。

本节对照 [std::future](https://en.cppreference.com/w/cpp/thread/future)、[std::packaged_task](https://en.cppreference.com/w/cpp/thread/packaged_task) 和 [std::async](https://en.cppreference.com/w/cpp/thread/async)，2026-12-24 核验。

---
## 三、动手实践：分步拆解与可运行实验

为了让你彻底看清每个原语的独立用法，我们不做大锅炖，而是拆成 **3 个独立小实验**，每个实验只有 20 多行核心代码，逐个编译运行并验证输出！

### 3.1 实验准备：创建实验目录

```bash
mkdir -p ~/cs-lab/con-05 && cd ~/cs-lab/con-05
```

- **命令解释**：`-p` 确保父目录 `~/cs-lab` 自动创建，随后切换进入 `con-05` 工作目录。

---

### 3.2 实验 1：`packaged_task` 异步计算 + `wait_for` 超时探测

本实验演示线程池最核心的机制：把一个普通函数打包成 `std::packaged_task`，先抽出 `std::future` 取餐票，再把任务 `std::move` 给工作线程执行，并在主线程用 `wait_for` 探测超时。

#### 步骤 1：编写 `exp1_packaged_task.cpp`

将以下代码保存为 `~/cs-lab/con-05/exp1_packaged_task.cpp`：

```cpp
// 文件名: exp1_packaged_task.cpp
#include <chrono>
#include <future>
#include <iostream>
#include <thread>

using namespace std::chrono_literals; // 启用 20ms / 60ms 时间字面量

int main() {
    // 1. 将签名 int(int) 的可调用对象包装为 packaged_task（此时并未创建线程，也未执行）
    std::packaged_task<int(int)> task([](int x) {
        std::this_thread::sleep_for(60ms); // 模拟耗时 60ms 的计算
        return x * x;
    });

    // 2. 必须在 std::move(task) 之前调用 get_future() 拿到取餐小票！
    std::future<int> fut = task.get_future();

    // 3. packaged_task 不可拷贝、仅可移动，用 std::move 移交给后台 jthread 执行
    std::jthread worker(std::move(task), 12);

    // 4. 先限时等待 20ms（wait_for 底层强制使用单调时钟 steady_clock）
    if (fut.wait_for(20ms) == std::future_status::timeout) {
        std::cout << "[实验1] 20ms 超时未就绪，主线程先处理其他逻辑...\n";
    }

    // 5. 调用 get() 阻塞等待最终结果（注意：get() 只能调用 1 次！）
    std::cout << "[实验1] 最终拿到计算结果 = " << fut.get() << "\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 1

```bash
g++ -std=c++20 -O2 -pthread exp1_packaged_task.cpp -o exp1 && ./exp1
```

- **参数解释**：`-std=c++20` 启用 `std::jthread`；`-O2` 开启优化；`-pthread` 链接 POSIX 线程库；`-o exp1` 输出可执行文件 `exp1`。
- **预期输出與关键字段解读**：

```text
[实验1] 20ms 超时未就绪，主线程先处理其他逻辑...
[实验1] 最终拿到计算结果 = 144
```

- **原理解读**：子线程耗时 `60ms`，因此第 22 行的 `fut.wait_for(20ms)` 必然返回 `std::future_status::timeout`；随后的 `fut.get()` 继续等待剩余约 `40ms` 后成功取出 $12 \times 12 = 144$。

---

### 3.3 实验 2：`std::promise` 跨线程异常捕获与 `broken_promise` 验证

本实验解决裸 `std::thread` 最大的痛点：当后台线程发生异常时，如何通过 `std::promise::set_exception` 把异常装进共享状态，并在主线程的 `fut.get()` 处原样重抛出来。

#### 步骤 1：编写 `exp2_promise_exception.cpp`

将以下代码保存为 `~/cs-lab/con-05/exp2_promise_exception.cpp`：

```cpp
// 文件名: exp2_promise_exception.cpp
#include <exception>
#include <future>
#include <iostream>
#include <stdexcept>
#include <thread>

int main() {
    std::promise<int> prom;
    std::future<int> fut = prom.get_future();

    // 使用广义 Lambda 捕获 [p = std::move(prom)] 将仅可移动的 promise 移入子线程
    // 因为调用 p.set_exception() 会修改 promise 状态，Lambda 必须加 mutable 去掉 const 限制
    std::jthread worker([p = std::move(prom)]() mutable {
        try {
            throw std::runtime_error("数据库连接超时 (ERR_DB_TIMEOUT)");
        } catch (...) {
            // std::current_exception() 捕获当前 catch 块中活跃异常的引用计数指针 exception_ptr
            p.set_exception(std::current_exception());
        }
    });

    try {
        std::cout << "[实验2] 主线程调用 fut.get() 尝试获取结果...\n";
        int val = fut.get(); // 发现共享状态里存的是 exception_ptr，当场在主线程重抛！
        std::cout << "结果 = " << val << "\n";
    } catch (const std::exception& e) {
        std::cout << "[实验2] 主线程成功捕获子线程异常: " << e.what() << "\n";
    }
    return 0;
}
```

#### 步骤 2：编译并运行实验 2

```bash
g++ -std=c++20 -O2 -pthread exp2_promise_exception.cpp -o exp2 && ./exp2
```

- **预期输出与解读**：

```text
[实验2] 主线程调用 fut.get() 尝试获取结果...
[实验2] 主线程成功捕获子线程异常: 数据库连接超时 (ERR_DB_TIMEOUT)
```

- **动手小改动（验证 `broken_promise`）**：把第 19 行的 `p.set_exception(std::current_exception());` 注释掉，重新执行编译运行命令，你会看到输出变成：`[实验2] 主线程成功捕获子线程异常: std::future_error: Broken promise`——亲眼验证 `~promise()` 析构时的防死锁兜底！

---

### 3.4 实验 3：`std::shared_future` 一写多读发令枪广播

当多个工作线程都需要等待主线程初始化完一份配置表才能同时开跑时，独占的 `std::future` 不够分（只能 `get()` 一次）。本实验演示如何用 `.share()` 转为 `std::shared_future` 实现安全的广播同步。

#### 步骤 1：编写 `exp3_shared_future.cpp`

将以下代码保存为 `~/cs-lab/con-05/exp3_shared_future.cpp`：

```cpp
// 文件名: exp3_shared_future.cpp
#include <atomic>
#include <future>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

int main() {
    std::promise<std::string> init_prom;
    // 调用 .share() 将独占的 future 转换为可拷贝的 shared_future
    std::shared_future<std::string> shared_cfg = init_prom.get_future().share();

    std::atomic<int> ready_count{0};
    {
        std::vector<std::jthread> workers;
        for (int i = 0; i < 3; ++i) {
            // 铁律：必须按值捕获 [sf = shared_cfg]！
            // 让每个线程持有自己独立的 shared_future 对象副本，并发调用 sf.get() 才绝对线程安全
            workers.emplace_back([sf = shared_cfg, &ready_count] {
                const std::string& cfg = sf.get(); // 阻塞等待主线程鸣枪，且返回 const 引用可多次读
                if (cfg == "cluster_v2_ready") {
                    ready_count.fetch_add(1, std::memory_order_relaxed);
                }
            });
        }
        // 主线程准备好配置数据后一次性广播唤醒所有等待 shared_future 的工作线程
        init_prom.set_value("cluster_v2_ready");
    } // 3 个 jthread 全部自动 join

    std::cout << "[实验3] 收到广播配置并完成校验的工作线程数 = "
              << ready_count.load() << " (预期 = 3)\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 3

```bash
g++ -std=c++20 -O2 -pthread exp3_shared_future.cpp -o exp3 && ./exp3
```

- **预期输出**：

```text
[实验3] 收到广播配置并完成校验的工作线程数 = 3 (预期 = 3)
```

---

### 3.5 实验 4（C++17 对照短例）：有界单工作线程 `Worker` 与异常传播、排空关闭

上面 3 个实验使用 **C++20 的 `std::jthread`**。本例改用 **C++17 的 `std::thread`**，组装一个职责清晰的最小 `Worker`：分离“任务接纳通道（队列上限 2，仅统计排队中任务，不含正在执行的一项）”与“结果回报通道（`packaged_task` + `future`）”。注意三个工程关键点：
1. **成员声明顺序**：`mutex_`、`ready_`、`tasks_`、`closed_` 必须声明在 `thread_` 之前，确保工作线程通过 `[this]` 启动时所有状态已构造完成。
2. **锁内移出、锁外执行**：`run()` 在锁内将队首移动至局部 `task` 并 `pop_front()`，离开锁作用域后才调用 `task()`，防止用户任务长期占锁或重入死锁。
3. **拥有者串行关闭 + 析构兜底**：`shutdown()` 在锁外 `join()`（禁止在任务里自调 `shutdown()` 引发自我 `join`），`~Worker()` 调用 `shutdown()` 保证 `main` 提前抛异常时也能排空有限任务并安全收尾。

```cpp
// C++17：一个工作线程；有界任务队列；排空关闭；future 传值或异常。
#include <condition_variable>
#include <deque>
#include <future>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <utility>

class Worker {
    std::mutex mutex_;
    std::condition_variable ready_;
    std::deque<std::packaged_task<int()>> tasks_;
    bool closed_ = false;
    // 声明顺序决定初始化顺序，线程所用状态必须在 thread 前构造。
    std::thread thread_;
    void run() {
        for (;;) {
            std::packaged_task<int()> task; // 默认态不能执行，随后移入有效任务。
            {
                std::unique_lock<std::mutex> lock(mutex_);
                ready_.wait(lock, [&] { return closed_ || !tasks_.empty(); });
                if (tasks_.empty()) return; // 关闭且排空才能退出。
                task = std::move(tasks_.front()); // 转移结果提供者的所有权。
                tasks_.pop_front();
            }
            task(); // 必须在锁外执行；任务抛出的异常会存进 shared state。
        }
    }
public:
    Worker() : thread_([this] { run(); }) {}
    Worker(const Worker&) = delete;
    Worker& operator=(const Worker&) = delete;
    std::future<int> submit(std::packaged_task<int()> task) {
        auto result = task.get_future(); // 每个 task 只获取一次 future。
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (closed_) throw std::runtime_error("closed");
            if (tasks_.size() == 2) throw std::runtime_error("full");
            tasks_.push_back(std::move(task)); // 成功插入才算接纳任务。
        }
        ready_.notify_one();
        return result; // future 可移动、不可复制，返回后由调用者消费。
    }
    void shutdown() {
        // 只允许拥有者线程调用 shutdown，且不能与另一次 shutdown 并发。
        {
            std::lock_guard<std::mutex> lock(mutex_);
            closed_ = true;
        }
        ready_.notify_all();
        if (thread_.joinable()) thread_.join(); // join 时不持队列锁。
    }
    ~Worker() { shutdown(); } // main 提前抛异常也会停止接纳并等待有限任务。
};

int main() {
    try {
        Worker worker;
        auto good = worker.submit(std::packaged_task<int()>([] { return 42; }));
        auto bad = worker.submit(std::packaged_task<int()>([]() -> int {
            throw std::runtime_error("job failed");
        }));
        worker.shutdown(); // 排空两个已接纳任务，之后结果都已就绪。
        int value = good.get(); // get 取走结果后使普通 future 失效。
        bool caught = false;
        try { (void)bad.get(); }
        catch (const std::runtime_error&) { caught = true; }
        bool rejected = false;
        try {
            (void)worker.submit(std::packaged_task<int()>([] { return 7; }));
        } catch (const std::runtime_error&) { rejected = true; }
        if (value != 42 || !caught || !rejected)
            throw std::logic_error("result/close failed");
        std::cout << "value=" << value << " exception=1 rejected=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

**预期输出**（退出码 `0`）：`value=42 exception=1 rejected=1`

| 阶段 语句 | `tasks_` 长度 | `closed_` | `shared state` 与线程状态 | 核心解释 |
| :--- | :--- | :--- | :--- | :--- |
| `Worker worker;` | `0` | `false` | `thread_` 启动进 `run()` | 前序成员已构造完，队列空故在 `ready_` 等待 |
| `submit(good)` `submit(bad)` | `1` → `2` | `false` | 返回 `good`、`bad` 两个 `future` | 容量 `2` 不含正在执行的那一项 |
| `worker.shutdown()` | 排空至 `0` | `true` | 锁外 `thread_.join()` | `bad` 抛 `runtime_error` 被 `packaged_task` 捕获，工作线程不崩溃 |
| `good.get()` | `0` | `true` | 消费 `42` 后失效 | 普通 `std::future::get()` 仅能调用一次 |
| `bad.get()` | `0` | `true` | 在 `main` 栈重抛 `runtime_error` | 跨线程传异常，非外层 `catch` 隔空捕获 |
| 再次 `submit(...)` | `0` | `true` | 抛 `runtime_error("closed")` | `~Worker()` 再次 `shutdown()` 因 `joinable()` 为假而幂等 |

> [!note] 验证与版本边界说明
> - **本机 Windows 已验证（C++17）**：`g++ (GCC) 13.1.0` 使用 `-std=c++17 -O0 -g -Wall -Wextra -Wpedantic -pthread` 编译运行通过（退出码 `0`）。
> - **验证范围**：覆盖单工作线程、双任务（成功值与异常）、排空 `shutdown`、关闭后拒绝及析构收尾；未测试强制杀线程、无限任务、并发 `shutdown` 或同步设施故障。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：丢弃 `std::async` 返回值导致“假异步真串行” + 重复调用 `future::get()`

- **原因分析**：
  1. `std::async(std::launch::async, fn)` 返回的临时 `std::future` 在语句末尾分号处立即析构，而 `async` 专属的 `~future()` 会阻塞等待线程结束，导致多任务退化为单线程串行！
  2. `std::future::get()` 内部通过移动语义移走结果并将 `valid()` 置为 `false`，第二次调用 `get()` 必抛 `std::future_error(no_state)`。

```cpp
// ❌ 错误写法：丢弃 async 返回值变串行 + 连续调用两次 get()
void run_bad() {
    std::async(std::launch::async, step_one); // ❌ 在分号处当场析构阻塞，根本没和 step_two 并行！
    auto f2 = std::async(step_two);           // ❌ 漏传 launch::async，可能被推迟到 get() 时才同步跑
    std::cout << f2.get() << ", " << f2.get() << "\n"; // 💥 第二次 f2.get() 直接抛异常崩溃！
}

// ✅ 正确写法：显式指定 launch::async + 用局部变量接住 future + 只 get() 一次
void run_good() {
    auto f1 = std::async(std::launch::async, step_one); // ✅ 保存句柄，后台真正并行开跑
    auto f2 = std::async(std::launch::async, step_two); // ✅ 显式指定 async 策略
    int res2 = f2.get();                                // ✅ 只调用一次 get()，结果存入局部变量复用
    f1.get();
    std::cout << res2 << ", " << res2 << "\n";
}
```

### 4.2 踩坑 2：多线程通过引用 `&` 共用同一个 `shared_future` + 用 `system_clock` 控制超时

- **原因分析**：
  1. C++ 标准明确规定：**同一个 `std::shared_future` 实例本身不是线程安全的**！如果多个线程通过引用 `[&sf]` 访问同一个 `shared_future` 对象会产生数据竞争（UB）；必须通过**按值拷贝 `[sf]`** 让每个线程拥有自己的 `shared_future` 副本（它们共同指向的堆上 Shared State 才是线程安全的）。
  2. `wait_until` 若传入 `std::chrono::system_clock::now() + 50ms`，一旦操作系统触发 NTP 校时把时间往回拨，线程将卡死。

```cpp
// ❌ 错误写法：引用捕获同一个 shared_future + 使用 system_clock
void worker_bad(std::shared_future<int>& sf) { // ❌ 多线程共享同一个 sf 引用存在数据竞争
    auto ddl = std::chrono::system_clock::now() + std::chrono::milliseconds(50); // ❌ 可能回拨
    if (sf.wait_until(ddl) == std::future_status::ready) {
        int v = sf.get();
    }
}

// ✅ 正确写法：按值传参拷贝 shared_future 副本 + 使用单调时钟 steady_clock
void worker_good(std::shared_future<int> sf) { // ✅ 按值拷贝，每个线程操作独立副本
    auto ddl = std::chrono::steady_clock::now() + std::chrono::milliseconds(50); // ✅ 永不回拨
    if (sf.wait_until(ddl) == std::future_status::ready) {
        int v = sf.get();
    }
}
```

---

## 五、自测与面试追问

1. **三剑客选型**：`std::async`、`std::packaged_task`、`std::promise` 都用于产出 `std::future`，它们的核心区别是什么？为什么高并发服务器里几乎不用 `std::async` 而是用“线程池 + `packaged_task`”？
2. **生命周期与析构阻塞**：所有的 `std::future` 析构时都会阻塞等待异步任务完成吗？如果把 `std::async` 返回的 `future` 调用 `.share()` 转成 3 个 `shared_future`，什么时候会发生阻塞？
3. **重复设值与异常**：如果对同一个 `std::promise` 连续调用两次 `set_value()` 会发生什么？如果一次都没调就析构了又会发生什么？

> [!tip]- 💡 点击查看解析
> 1. **三剑客区别与服务端选型**：
>    - `std::async` 自动管理线程创建；`std::packaged_task` 把一个可调用函数包装成异步任务对象（自己不建线程，调用 `operator()` 时才执行并填充结果）；`std::promise` 则不绑定任何函数，完全靠代码手动调用 `set_value()` `set_exception()`。
>    - 在 Linux (GCC `libstdc++`) 下，每次调用 `std::async(std::launch::async, ...)` 都会直接调用 `pthread_create` 新建内核线程，既无线程复用也无并发上限保护，高并发突发流量下会瞬间耗尽系统线程配额抛 `std::system_error(EAGAIN)`。因此生产环境一律使用固定大小的线程池配合 `std::packaged_task`（详见 [[CON-12_工作窃取线程池完整工程实现]]）。
> 2. **`~future()` 阻塞的唯一特例**：
>    - **不是所有 `future` 析构都阻塞！** 由 `std::promise` 或 `std::packaged_task` 创建的 `future` 析构时**绝不阻塞**（只递减共享状态引用计数）。
>    - **仅当共享状态是由 `std::async(std::launch::async, ...)` 创建时**，持有该共享状态的**最后一个** `future` 或 `shared_future` 析构（即引用计数从 1 减到 0）的那一刻，才会阻塞调用底层线程的 `join()`。
> 3. **`promise` 的单次契约**：
>    - 共享状态是一次性的：第二次调用 `set_value()` 或 `set_exception()` 会直接抛出 `std::future_error(std::future_errc::promise_already_satisfied)`。
>    - 若一次都没调用就析构了 `promise`，`~promise()` 会自动往共享状态填入 `std::future_error(std::future_errc::broken_promise)` 异常并唤醒 `future.get()`，绝不会让消费端永久死锁。

---

## 六、本课通关打卡

- [ ] 能清晰区分 `promise`、`packaged_task`、`async` 三者职责，并讲出 `std::async` 析构隐式阻塞与默认策略惰性求值的两大陷阱
- [ ] 牢记 `shared_future` 多线程并发访问必须**按值拷贝副本**，以及超时控制必须使用 **`std::chrono::steady_clock`**
- [ ] 已在 `~/cs-lab/con-05` 独立编译并跑通 `exp1`（超时探测）、`exp2`（跨线程异常与 `broken_promise`）、`exp3`（发令枪广播）三个实验

## 巩固自测与动手改写

本节检查题均为教学自编，依据来自 C++17 工作草案 N4659（33.6.5、33.6.7、33.6.9、33.6.10 共享状态、一次消费、`broken_promise`、`packaged_task` 与 `std::async` 边界）。先独立作答，再展开核对。

### CON-05-Q01 · 新学

> [!question] 检查 1/6
> `std::packaged_task<int()>`、`std::future<int>` 和工作线程分别负责什么？

> [!tip]- 回答后核对
> `packaged_task` 拥有可调用任务及结果提供者，执行时把 `int` 或任务异常放进共享状态；`future` 是消费结果的通道，`get()` 等待并取值或重抛；工作线程决定何时真正调用任务。`packaged_task` 和 `future` 自身都不等于启动线程，也不自动构成任务取消。

- [ ] 能独立回答，并说明适用边界。

### CON-05-Q02 · 巩固

> [!question] 检查 2/6
> 实验 4 的任务在哪个时刻算被接纳？队列容量 `2` 是否包含正在执行的任务？

> [!tip]- 回答后核对
> 在持锁检查未关闭且未满后，成功 `push_back` 才算接纳，返回 `future` 表示可跟踪已接纳工作。分配失败或拒绝时 `submit` 抛异常，不算成功提交。本实现容量只限制仍在 `deque` 中等待的任务，已移出并正在执行的一项不占这两个位置。

- [ ] 能独立回答，并说明适用边界。

### CON-05-Q03 · 新学

> [!question] 检查 3/6
> 第二个任务抛 `std::runtime_error`，为什么工作线程不退出，而 `bad.get()` 在 `main` 中抛出？

> [!tip]- 回答后核对
> 有效 `packaged_task` 调用用户函数时捕获其异常并存入共享状态，任务返回到工作循环，`future::get()` 再在调用者线程重新抛出。这只描述被包装用户函数的异常，不意味着同步设施故障、非法 task 状态或进程终止都被可靠转换。

- [ ] 能独立回答，并说明适用边界。

### CON-05-Q04 · 巩固

> [!question] 检查 4/6
> `shutdown()` 为什么先置 `closed_`、通知，再在锁外 `join()`？

> [!tip]- 回答后核对
> `closed_` 使等待者知道不再接纳，通知使空闲工作线程检查退出或排空条件；锁外 `join()` 允许工作线程重新获得队列锁并取完剩余任务。持锁 `join()` 会与仍需此锁的线程相互等待。本例 `shutdown()` 仅由拥有者线程串行调用，禁止在任务中自我 `join()`。

- [ ] 能独立回答，并说明适用边界。

### CON-05-Q05 · 新学

> [!question] 检查 5/6
> `future::wait_for` 超时、`get()` 已消费、`broken_promise` 三件事有何区别？

> [!tip]- 回答后核对
> `wait_for` 超时只说明本次等候没等到结果，不取消任务；普通 `future::get()` 消费结果后 `future` 不再有可消费的有效共享状态，不能重复 `get()`；提供者在就绪前遗弃共享状态会使其存入 `broken_promise` 并就绪，这是承诺被遗弃的错误信号，不证明远端业务已回滚。

- [ ] 能独立回答，并说明适用边界。

### CON-05-Q06 · 复习

> [!question] 检查 6/6
> 为什么 `run()` 要先把 `task` 移出队列，再解锁执行？`Worker` 析构还能保证什么？

> [!tip]- 回答后核对
> 移动把当前任务独占到局部对象，解锁执行避免用户代码长期占用队列锁或重入死锁。析构停止接纳、通知并 `join()`，使 `this` 与队列活到工作线程结束；它只保证等待有限任务排空，不能强制中止无限任务，也不承诺硬实时析构期限。

- [ ] 能独立回答，并说明适用边界。

### CON-05-EX · 动手改写练习

基于上文**实验 4（C++17 有界单工作线程 `Worker`）**的代码进行改写：

> [!question] 一个练习
> 新增返回 `7` 的第三个任务，先取第一个结果确保有限队列可接纳，再排空关闭；验收结果 `42`、`7`、一次任务异常，关闭后提交失败。

> [!hint]- 卡住时先看提示
> 思路：队列有限容量时，先取走第一个任务结果腾出位置再提交第三个返回 `7` 的任务，避免满队列拒绝。最后 `shutdown()` 并核对所有结果。

> [!tip]- 参考方法与验收
> 提交 `good` 和 `bad` 后先 `int value = good.get();`，这保证第一项已执行且至少释放一个等待位置；再 `submit` 返回 `7` 的 `std::packaged_task<int()>`，随后 `shutdown()`，分别 `get()` `bad`（`catch std::runtime_error`）和 `third`（核对 `7`），`good` 不重复 `get()`。保留关闭后 `submit` 的拒绝检查、析构 `shutdown()` 的幂等路径。不要为避免满队列改成无限容量或 `sleep`，也不要在工作任务中调用 `shutdown()`。

### 自测记录

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| CON-05-Q01 |  |  |  |
| CON-05-Q02 |  |  |  |
| CON-05-Q03 |  |  |  |
| CON-05-Q04 |  |  |  |
| CON-05-Q05 |  |  |  |
| CON-05-Q06 |  |  |  |
| CON-05-EX |  |  |  |

0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] `std::async` 的启动策略 `launch::async` 和 `launch::deferred` 有什么区别？默认策略有什么坑？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`std::launch::async` 强制异步在新线程执行；`std::launch::deferred` 延迟到调用 `get()` 或 `wait()` 时才在当前线程同步执行；默认策略是二者的按位或，由标准库自行决定。
> - **原理解释**：`std::async` 定义在 `<future>`（C++11 起）。如果不传启动策略，默认就是 `std::launch::async | std::launch::deferred`，这意味着在不同编译器或不同负载下，任务可能根本没开新线程。更隐蔽的坑是：如果使用 `wait_for()` 轮询一个可能处于 `deferred` 状态的 `future`，它会永远返回 `std::future_status::deferred`，写 `while (fut.wait_for(...) != ready)` 就会死循环。
> - **常见误区**：以为不传启动策略的 `std::async(fn)` 一定会在后台立刻跑起来；如果确实要求并发执行，必须显式传入 `std::launch::async`。

### 2. [易混辨析] `std::future::get()` 为什么只能调用一次？多个线程想同时等待同一结果怎么办？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`std::future<T>` 代表对异步结果的**独占所有权**，调用 `get()` 会把结果移动出来（move）并清空共享状态绑定；多消费者读取应通过 `.share()` 转成可拷贝的 `std::shared_future<T>`。
> - **原理解释**：`std::future` 不可拷贝、只能移动，其 `get()` 返回值类型是 `T`（避免不必要拷贝并支持 move-only 类型），因此只能取一次，第二次调用会抛出 `std::future_error` 或触发未定义行为（可用 `valid()` 检查）。调用 `auto sf = fut.share();` 后，每个线程各自拷贝一份 `std::shared_future<T>`，其 `get()` 返回 `const T&`（`void` 特化返回 `void`），支持多线程并发安全读取同一份结果。
> - **常见误区**：在两个线程里同时对同一个 `std::future` 实例调用 `get()`；这是严重的数据竞争和重复取结果错误。

### 3. [机制追问] `std::promise` 如何把工作线程里抛出的异常传递回主线程？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：在工作线程的 `catch` 块里调用 `prom.set_exception(std::current_exception())`，主线程在调用 `fut.get()` 时该异常会被重新抛出。
> - **原理解释**：`std::promise` 与 `std::future` 共享同一个堆上状态块，里面既能存值也能存 `std::exception_ptr`（`<exception>`）。如果不主动捕获并转发异常，工作线程里未捕获的异常会直接触发 `std::terminate()` 终止整个进程；通过 `set_exception`（或直接用 `std::packaged_task` `std::async` 自动捕获）就能把异常安全地带回消费者线程，并在 `fut.get()` 处用普通 `try catch` 处理。
> - **常见误区**：在子线程里抛出异常却指望主线程的 `try { fut.get(); } catch (...)` 自动接到，忽略了 `promise` 手动管理时必须自己 `catch` 并调用 `set_exception`。

### 4. [基础必答] `future::wait_for()` 和 `wait_until()` 返回的三种 `std::future_status` 分别代表什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：三种状态是 `ready`（结果已就绪）、`timeout`（等待超时但结果未就绪）、`deferred`（任务处于延迟执行策略，尚未启动）。
> - **原理解释**：`wait_for(duration)` 接收相对时长（如 `std::chrono::milliseconds(50)`，`<chrono>`），`wait_until(time_point)` 接收绝对截止时间点（推荐搭配单调时钟 `std::chrono::steady_clock`，避免系统校时跳变影响超时判定）。只有当返回 `std::future_status::ready` 时，紧接着调用 `get()` 才不会继续阻塞。
> - **常见误区**：把 `wait_for` 返回 `timeout` 误认为“异步任务已经被取消了”；它只是**当前线程不等了**，后台任务仍然会继续运行直到完成。

### 5. [易混辨析] 什么时候 `future::valid()` 会返回 `false`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：默认构造的空 `future`、被 `std::move` 转移走所有权的 `future`、被 `.share()` 转走的 `future`，以及已经调用过 `get()` 的 `future`，其 `valid()` 均为 `false`。
> - **原理解释**：`valid()` 仅用于判断当前 `std::future` 对象是否还关联着有效的共享状态（Shared State），它**不代表**异步计算已经完成。想知道结果是否算好了，应该用 `wait_for(0s) == std::future_status::ready` 探测。
> - **常见误区**：把 `if (fut.valid())` 当成“任务已完成、可以非阻塞取结果”的判断条件，结果依然阻塞在 `fut.get()` 上。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-04_condition_variable防虚假唤醒与阻塞队列]]
- **下一课**：[[CON-06_C++内存模型atomic无锁判定与CAS循环]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

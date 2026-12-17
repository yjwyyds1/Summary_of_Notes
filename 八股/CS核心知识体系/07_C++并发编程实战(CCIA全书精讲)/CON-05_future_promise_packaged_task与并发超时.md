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
2. **生产者三剑客（`async` / `packaged_task` / `promise`）** 是后厨厨师，负责把做好的菜（或“食材售罄”的异常）塞进取餐柜并按下就绪按钮。
3. **`std::future<T>`** 是你手里的**一次性取餐小票**——你随时可以用 `wait_for(20ms)` 看看好了没，或者用 `get()` 阻塞取出结果（若后厨塞的是异常，`get()` 会在你的线程里原样重抛出来！）。

> [!summary] ⚡ 核心结论
> 1. **`std::future` 是独占的一次性小票**：`fut.get()` 采用移动语义取走结果，**只能调用 1 次**；第二次调用会直接抛出 `std::future_error(no_state)`。
> 2. **生产者三剑客各司其职**：`std::async(launch::async, ...)` 一键派生临时异步线程；`std::packaged_task` 把函数打包塞进**线程池队列**；`std::promise` 在异步网络/IO 回调里**手动设置值或异常**。
> 3. **一写多读必须转 `std::shared_future`**：多个线程同时等待同一个异步结果时，必须调用 `fut.share()` 转为 `shared_future`，且**每个线程必须持有按值拷贝的独立副本**。
> 4. **超时控制唯一指定 `steady_clock`**：所有 `wait_for` / `wait_until` 必须基于单调递增时钟 `std::chrono::steady_clock`，严禁用受 NTP 校时回拨影响的 `system_clock`。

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

| 原语 / 时钟 | 是否建线程 | `~future()` 是否阻塞 | 核心适用场景 |
| :--- | :--- | :--- | :--- |
| `std::async(launch::async, fn)` | 自动创建线程 | **是（最后一个 `future` 析构时阻塞 `join`）** | 极简单的临时后台任务（高并发服务端慎用，防线程爆炸） |
| `std::packaged_task<R(Args...)>` | 不创建线程 | 否 | **线程池标准积木**：打包任务投递进队列，由工作线程调用 `task()` |
| `std::promise<T>` | 不创建线程 | 否（未设值析构写 `broken_promise`） | 异步回调解耦（如 epoll/RPC 回调到时手动 `set_value`）、发令枪 |
| `std::chrono::steady_clock` | — | — | **并发超时唯一指定时钟**：物理单调递增（`CLOCK_MONOTONIC`），永不回拨 |
| `std::chrono::system_clock` | — | — | 日历墙上时钟（`CLOCK_REALTIME`），NTP 校时会跳变，**严禁用于超时** |

> [!note]- 🔎 进阶拓展：多阶段总超时预算与 C++20 `std::latch` / `std::barrier`
> - **多阶段超时为什么优先用 `wait_until(deadline)`？**
>   假设一次请求内部要依次等待 A、B 两个异步结果，且要求**总耗时不超过 50ms**。如果分别写 `f1.wait_for(50ms)` 和 `f2.wait_for(50ms)`，最坏会等 100ms（加上中间线程调度甚至更久）。正确做法是在开头算好一个绝对截止点 `auto deadline = std::chrono::steady_clock::now() + 50ms;`，后续所有步骤统一调用 `f1.wait_until(deadline)` 和 `f2.wait_until(deadline)`。
> - **C++20 更轻量的发令枪**：如果你只需要“主线程一声令下，N 个线程同时起跑”而不需要传递数据或异常，C++20 的 `<latch>`（一次性门栓 `std::latch`）和 `<barrier>`（可复用栅栏 `std::barrier`）直接基于原子计数 + `futex` 实现，省去了 `promise<void>` 的堆内存分配开销。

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
>    - `std::async` 自动管理线程创建；`std::packaged_task` 把一个可调用函数包装成异步任务对象（自己不建线程，调用 `operator()` 时才执行并填充结果）；`std::promise` 则不绑定任何函数，完全靠代码手动调用 `set_value()` / `set_exception()`。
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

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-04_condition_variable防虚假唤醒与阻塞队列]]
- **下一课**：[[CON-06_C++内存模型atomic无锁判定与CAS循环]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

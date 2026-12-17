---
id: EMC-15
title: "条款35-40：async 任务并发、jthread 与 atomic vs volatile"
aliases:
  - EMC-15
  - 优先基于任务编程std::async
  - std::launch::async策略
  - RAII线程与C++20 jthread
  - future析构阻塞与一次性事件通信
  - atomic与volatile区别
module: "03_Effective_Modern_C++全42条款精读"
source_books:
  - "Scott Meyers, Effective Modern C++, Item 35, 36, 37, 38, 39 & 40"
  - "C++20 Standard [futures.async], [thread.jthread], [atomics]"
prerequisites:
  - "[[EMC-07_条款15-17_constexpr线程安全const与特殊成员表]]"
  - "[[EMC-13_条款31-32_Lambda默认捕获悬空与初始化移动捕获]]"
status: todo
estimated_minutes: 45
tags:
  - cpp/modern-cpp
  - cpp/concurrency
  - cpp/async
  - cpp/jthread
  - cpp/atomic-vs-volatile
  - interview/high-freq
---

# EMC-15：条款35-40：async 任务并发、jthread 与 atomic vs volatile

> [!abstract] 🧭 本课定位
> 学完本课，你将掌握现代 C++ 任务并发、C++20 `std::jthread` 防崩盘、`std::future` 析构阻塞规律，并彻底分清 `std::atomic` 与 `volatile` 的硬件边界。
> - **上一课**：[[EMC-14_条款33-34_泛型Lambda转发与优先Lambda胜过bind]] ｜ **下一课**：[[EMC-16_条款41-42_按值传参条件与emplace原地构造边界]]
> - **跨学科联动**：[[EMC-07_条款15-17_constexpr线程安全const与特殊成员表]] · [[EMC-08_条款18-20_unique_ptr_shared_ptr控制块与weak_ptr]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 任务优先于裸线程（Item 35 & 36）：`std::thread` 到底痛在哪？
手写 `std::thread` 本质是在操作“系统底层线程句柄”：线程函数拿不到直接返回值，一旦后台抛出未捕获异常，运行时直接调用 `std::terminate()` 杀死整个进程，而且机器核数耗尽时还会抛 `std::system_error` 或引发线程超额订阅。

改用 `std::async` 的“基于任务编程”后，返回值和异常都会被自动存进共享状态，等调用方 `fut.get()` 时安全取回或重抛。不过一定要显式传入 `std::launch::async`——因为默认策略允许延迟执行（`deferred`），在 `wait_for` 轮询下会陷入死循环！

### 1.2 析构时的两张面孔（Item 37 & 38）：为什么有时崩、有时卡死？
可联结（Joinable）的 `std::thread` 只要忘记 `join()` 或 `detach()` 就离开作用域，析构函数直接自杀式调用 `std::terminate()`；C++20 用 `std::jthread` 在析构时自动发停止信号并汇合，从根源消灭了这类事故。

而 `std::future` 则完全相反：当你丢弃 `std::async` 返回的临时 `future`（或最后一份 `future` 离开作用域）时，它的析构函数反而会**原地阻塞等待**后台任务跑完，让你误以为开了异步其实变成了同步。

### 1.3 一次性事件与内存基石（Item 39 & 40）
只触发一次的“开闸信号”，用传统 `condition_variable` 既要配锁防早发丢信号，又要写谓词防虚假唤醒；改用 `std::promise<void>` + `std::future<void>` 一行搞定，连互斥锁都不需要。

至于多线程同步，必须用提供硬件原子指令和内存屏障的 `std::atomic`；`volatile` 只是告诉编译器“别优化掉硬件寄存器的读写”，多核并发下既不原子也不防乱序。

> [!summary] ⚡ 核心结论
> 1. **基于任务且显式异步（Item 35 & 36）**：常规并发优先 `std::async`，要求真异步必须封装 `std::launch::async`（默认策略 `async | deferred` 遇 `wait_for` 会死循环）。
> 2. **用 `std::jthread` 消灭 `terminate`（Item 37）**：可联结的 `std::thread` 在早退或异常路径极易忘 `join` 杀进程；C++20 `std::jthread` 析构自动 `request_stop()` + `join()`。
> 3. **`future` 析构阻塞 3 条件（Item 38）**：同时满足“来自 `std::async` 异步启动 + 最后一个共享状态引用 + 任务未结束”时，`future` 析构隐式阻塞。
> 4. **各司其职的信号与内存原语（Item 39 & 40）**：一次性信号用 `promise<void>`；多线程共享状态一律用 `std::atomic`；`volatile` 仅留给 MMIO 硬件寄存器。

---

## 二、核心原理分步讲透

### 2.1 `std::async` 策略、`jthread` 与 `future` 共享状态流（Item 35-38）

```mermaid
flowchart TD
    A["多线程并发需求"] --> B{"是否需要直接控制线程或取消信号?"}
    B -- "是" --> C["使用 C++20 std::jthread (析构自动协作取消 + join)"]
    B -- "否 (常规异步任务)" --> D["使用 std::async(std::launch::async, f) 强制真异步"]
    D --> E["堆上分配 Shared State 保存返回值或异常"]
    E --> F{"future 析构时: 是最后一份引用 且 任务未结束?"}
    F -- "是 (仅限 std::async 产生的 future)" --> G["析构函数隐式阻塞, 等待后台任务彻底结束"]
    F -- "否 (来自 promise / packaged_task)" --> H["析构函数立即返回, 仅递减引用计数"]
```

为什么默认策略 `std::launch::async | std::launch::deferred` 遇上 `wait_for` 轮询会死循环？原因分三步：
1. 默认策略授权运行库在系统负载高时把任务推迟为 `deferred`（惰性执行），也就是**根本不开新线程**，等到你调用 `get()` 或 `wait()` 时才在当前线程现场运行。
2. 当你写 `while (fut.wait_for(10ms) != std::future_status::ready)` 轮询进度时，由于任务处于 `deferred` 状态，每次 `wait_for` 都会瞬间返回 `std::future_status::deferred`（既不等于 `ready`，甚至连 10ms 都不睡）。
3. 于是循环条件永远成立，主线程直接变成 100% CPU 空转死循环！解决方法就是封装一个只传 `std::launch::async` 的辅助函数。

### 2.2 `std::atomic`（并发同步）vs `volatile`（MMIO 特种内存）（Item 40）

```mermaid
flowchart TD
    subgraph At["std::atomic (多线程并发同步)"]
        A1["a++ 编译为单条硬件原子指令 (x86: lock add)"] --> A2["Memory Order (release/acquire) 禁止跨屏障乱序"]
    end
    subgraph Vo["volatile (硬件寄存器 / MMIO 防优化)"]
        V1["禁止编译器省略或缓存寄存器读写"] --> V2["无原子性! 无内存屏障! 多线程并发写 = Data Race UB"]
    end
```

### 2.3 第 7 章全 6 条款（Item 35~40）核心速查表

| 条款 | 核心原则 | 经典翻车点 | 现代 C++20 最佳实践 |
| :--- | :--- | :--- | :--- |
| **Item 35** | 优先基于任务编程 | 裸 `std::thread` 异常直接杀进程、易超额订阅 | 常规并发优先 `std::async` / 线程池 |
| **Item 36** | 异步必指 `std::launch::async` | 默认策略遇 `wait_for` 陷入 100% CPU 死循环 | 封装 `reallyAsync(...)` 强制 `launch::async` |
| **Item 37** | 所有路径让线程不可联结 | 早退或抛异常导致 `std::thread` 析构 `terminate` | 直接使用 **C++20 `std::jthread`** |
| **Item 38** | 留意 `future` 析构阻塞 | 丢弃 `std::async` 返回值导致分号处同步阻塞 | 显式持有 `future` 到需要等待的时刻再析构 |
| **Item 39** | 一次性事件用 `void` future | `condition_variable` 忘写谓词或早通知丢信号 | 一次性信号用 `promise<void>` + `shared_future` |
| **Item 40** | `atomic` 并发，`volatile` 特种内存 | 用 `volatile bool` 做线程同步引发乱序可见性 Bug | 多线程一律 `std::atomic`；`volatile` 仅留给 MMIO |

> [!note]- 🔎 进阶拓展：汇编指令实证与 `ThreadRAII` 成员顺序法则
> - **GCC `-O2` 下 `atomic` 与 `volatile` 的汇编差异（Item 40）**：
>   - `volatile int v; v++;` 生成 3 条拆开的非原子指令（`mov eax, [v]` → `add eax, 1` → `mov [v], eax`），两核同时读旧值就会丢更新。
>   - `std::atomic<int> a; a++;` 在 x86-64 下生成单条带总线/缓存锁的 `lock add DWORD PTR [a], 1`，同时保证原子性与全内存屏障。
> - **手写 `ThreadRAII` 时的成员声明顺序铁律（Item 37）**：
>   - 如果项目还在用 C++11/17 必须自己封装 `std::thread`，**必须把 `std::thread` 放在类成员列表的最后一行**。否则构造时线程先启动会踩中尚未初始化的其他成员，析构时先销毁其他成员又会让后台线程访问悬空字段。

---

## 三、动手实践：分步拆解与可运行实验

为避免把 6 个条款塞进一个百行大文件，下面拆成 **4 个短小独立的实验**，每步聚焦 1~2 个条款，并逐条拆解编译命令中的 `-pthread` 等参数。

### 3.1 准备独立实验目录

**步骤 1：创建并进入实验目录**

```bash
mkdir -p ~/cs-lab/emc-15
```

- `mkdir -p`：创建 `~/cs-lab/emc-15` 目录。

```bash
cd ~/cs-lab/emc-15
```

- `cd`：切换当前工作目录至 `~/cs-lab/emc-15`。

---

### 3.2 实验 1：`reallyAsync` 异常传播与 `wait_for` 安全轮询（Item 35 & 36）

本实验封装强制异步的 `reallyAsync`，验证后台返回值获取、后台异常跨线程搬回主线程捕获，以及 `wait_for` 不会卡死在 `deferred`。保存为 `exp1_async_strategy.cpp`：

```cpp
#include <chrono>
#include <future>
#include <iostream>
#include <stdexcept>
#include <thread>
#include <utility>

template <typename F, typename... Ts>
auto reallyAsync(F&& f, Ts&&... params) {
    return std::async(std::launch::async, std::forward<F>(f), std::forward<Ts>(params)...);
}

int main() {
    auto fut = reallyAsync([] {
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
        return 42;
    });
    while (fut.wait_for(std::chrono::milliseconds(5)) != std::future_status::ready) {
        // 因为强制了 launch::async，不会出现 deferred 死循环
    }
    std::cout << "[Item 35-36] 异步任务返回值 = " << fut.get() << '\n';

    auto errFut = reallyAsync([]() -> int { throw std::runtime_error("async boom"); });
    try {
        (void)errFut.get(); // 后台异常自动重抛到当前调用线程，不会杀进程
    } catch (const std::exception& e) {
        std::cout << "[Item 35   ] 成功捕获跨线程异常: " << e.what() << '\n';
    }
    return 0;
}
```

**步骤 2：编译并运行实验 1**

```bash
g++ -std=c++20 -Wall -Wextra -O2 -pthread exp1_async_strategy.cpp -o exp1
```

- `-std=c++20`：启用 C++20 标准。
- `-Wall -Wextra -O2`：开启全面警告与二级优化。
- `-pthread`：链接 POSIX 线程库并开启编译器多线程支持（Linux 下使用 `std::thread` / `std::async` 必须指定，否则运行时可能抛出 `Operation not permitted`）。
- `-o exp1`：指定输出可执行文件名 `exp1`。

```bash
./exp1
```

```text
[Item 35-36] 异步任务返回值 = 42
[Item 35   ] 成功捕获跨线程异常: async boom
```

---

### 3.3 实验 2：`std::jthread` 自动取消汇合与 `future` 析构阻塞（Item 37 & 38）

本实验分别展示 C++20 `std::jthread` 离开作用域自动发 `stop_token` 并 `join`，以及未调用 `get()` 的 `async future` 如何在作用域末尾阻塞等待 30ms。保存为 `exp2_jthread_future_dtor.cpp`：

```cpp
#include <chrono>
#include <future>
#include <iostream>
#include <thread>

int main() {
    // 1. Item 37: C++20 std::jthread 自动协作取消 + 析构自动 join
    int ticks = 0;
    {
        std::jthread jt([&ticks](std::stop_token st) {
            while (!st.stop_requested()) {
                ++ticks;
                std::this_thread::sleep_for(std::chrono::milliseconds(5));
            }
        });
        std::this_thread::sleep_for(std::chrono::milliseconds(16));
    } // 离开花括号：自动 request_stop() + join()，绝不 terminate
    std::cout << "[Item 37] jthread 安全退出，执行轮数 ticks = " << ticks << '\n';

    // 2. Item 38: 来自 std::async 的最后一份 future 在析构时隐式阻塞
    auto t0 = std::chrono::steady_clock::now();
    {
        auto f = std::async(std::launch::async, [] {
            std::this_thread::sleep_for(std::chrono::milliseconds(30));
        });
    } // 故意不调 get()/wait()，此处析构直接阻塞 >= 30ms！
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                  std::chrono::steady_clock::now() - t0).count();
    std::cout << "[Item 38] future 析构阻塞耗时 = " << ms << " ms (>= 30ms)\n";
    return 0;
}
```

**步骤 3：编译并运行实验 2**

```bash
g++ -std=c++20 -Wall -Wextra -O2 -pthread exp2_jthread_future_dtor.cpp -o exp2
```

- 若本机 GCC 版本较老（低于 10）不支持 `std::jthread`，请升级 GCC 11+ 或 Clang 18+（配合 `-stdlib=libc++`）。

```bash
./exp2
```

```text
[Item 37] jthread 安全退出，执行轮数 ticks = 4
[Item 38] future 析构阻塞耗时 = 31 ms (>= 30ms)
```

- **改一行看现象**：把第 2 段的 `auto f = std::async(...)` 去掉变量名，直接写成 `std::async(std::launch::async, []{ std::this_thread::sleep_for(std::chrono::milliseconds(30)); });`，你会看到耗时依然 $\ge 30\text{ ms}$——临时 `future` 在分号结束瞬间当场析构阻塞！

---

### 3.4 实验 3：`promise<void>` + `shared_future<void>` 一次性信号广播（Item 39）

本实验用 `promise<void>` 替代繁琐的 `mutex + condition_variable`，实现“先通知也不丢信号、同时唤醒多个工作线程”的一次性开闸门控。保存为 `exp3_void_event.cpp`：

```cpp
#include <chrono>
#include <future>
#include <iostream>
#include <thread>

int main() {
    std::promise<void> goSignal;
    std::shared_future<void> sf = goSignal.get_future().share(); // 转 shared_future 才能拷贝给多线程

    std::jthread w1([sf] { sf.wait(); std::cout << "[worker 1] 收到开闸信号，启动!\n"; });
    std::jthread w2([sf] { sf.wait(); std::cout << "[worker 2] 收到开闸信号，启动!\n"; });

    std::this_thread::sleep_for(std::chrono::milliseconds(10));
    goSignal.set_value(); // 一次性唤醒所有等待线程（无需任何互斥锁）
    return 0;
}
```

**步骤 4：编译并运行实验 3**

```bash
g++ -std=c++20 -Wall -Wextra -O2 -pthread exp3_void_event.cpp -o exp3
```

```bash
./exp3
```

```text
[worker 1] 收到开闸信号，启动!
[worker 2] 收到开闸信号，启动!
```

- **输出解读**：即便先执行 `goSignal.set_value()` 再启动 `w1`/`w2`，由于共享状态已被置为就绪，`sf.wait()` 依然会立即返回，彻底告别条件变量的“早发丢信号”问题。

---

### 3.5 实验 4：`std::atomic` 精确累加与 `release / acquire` 内存序可见性（Item 40）

本实验演示 `std::atomic` 不仅能保证 10 万次并发 `fetch_add` 不丢一次更新，还能用 `release / acquire` 屏障保护普通变量 `payload` 的跨线程可见性。保存为 `exp4_atomic.cpp`：

```cpp
#include <atomic>
#include <iostream>
#include <thread>

int main() {
    std::atomic<int> atomicCnt{0};
    int nonAtomicPayload = 0;
    std::atomic<bool> published{false};

    {
        std::jthread t1([&] {
            for (int i = 0; i < 50000; ++i) atomicCnt.fetch_add(1, std::memory_order_relaxed);
            nonAtomicPayload = 2025;                          // 1. 普通变量写入
            published.store(true, std::memory_order_release); // 2. release 屏障：禁止第 1 步重排到后面
        });
        std::jthread t2([&] {
            for (int i = 0; i < 50000; ++i) atomicCnt.fetch_add(1, std::memory_order_relaxed);
            while (!published.load(std::memory_order_acquire)) {} // 3. acquire 屏障：读到 true 后必见 2025
            std::cout << "[acquire] 读到载荷 payload = " << nonAtomicPayload << '\n';
        });
    } // 两线程在此自动 join 完毕
    std::cout << "[atomic ] 并发累加结果 = " << atomicCnt.load() << " (严格等于 100000)\n";
    return 0;
}
```

**步骤 5：编译并运行实验 4**

```bash
g++ -std=c++20 -Wall -Wextra -O2 -pthread exp4_atomic.cpp -o exp4
```

```bash
./exp4
```

```text
[acquire] 读到载荷 payload = 2025
[atomic ] 并发累加结果 = 100000 (严格等于 100000)
```

- **改一行看现象**：把 `std::atomic<int> atomicCnt{0};` 临时改成 `volatile int atomicCnt = 0;`（累加改写 `atomicCnt = atomicCnt + 1;` 或 `++atomicCnt;`），编译运行几次你会发现结果经常小于 `100000`——`volatile` 在并发累加面前完全不提供原子性保护。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：丢弃 `std::async` 返回值，以为后台并发跑了其实原地卡死

```cpp
// ❌ 错误写法：不接返回值，临时 future 在分号处当场析构阻塞！
std::async(std::launch::async, heavyJob); // 主线程卡在分号等 heavyJob 彻底跑完才往下走
doOtherWork();
```

```cpp
// ✅ 正确写法：显式用命名变量持有 future，直到真正需要结果或等待时再析构
auto jobFut = reallyAsync(heavyJob);
doOtherWork(); // 与 heavyJob 真正并行执行
```

- **踩坑原因**：C++ 规定临时对象在完整表达式末尾（分号处）立刻析构，而来自 `std::async` 的最后一份 `future` 析构必须等待任务结束，导致“写了 `async` 却变成串行同步”。

### 4.2 踩坑 2：用 `volatile bool` 作为跨线程退出或发布标志

```cpp
// ❌ 错误写法：无原子性、无内存屏障，CPU 和编译器都可能重排读写顺序！
int data = 0;
volatile bool ready = false;
// 线程1: data = 42; ready = true;  -> CPU 可能先把 ready=true 刷到缓存，线程2 读到 data=0！
```

```cpp
// ✅ 正确写法：使用 std::atomic<bool> 配合 release/acquire 内存序
int data = 0;
std::atomic<bool> ready{false};
// 线程1: data = 42; ready.store(true, std::memory_order_release);
// 线程2: while (!ready.load(std::memory_order_acquire)) {} -> 严格保证看见 data == 42
```

- **踩坑原因**：`volatile` 只约束编译器不对自身变量做缓存优化，完全不管普通变量 `data` 的重排，更不会生成 CPU 内存屏障指令（C++20 起已正式废弃 `volatile` 的复合自增 `++` 等操作）。

---

## 五、自测与面试追问

1. 为什么在默认策略的 `std::async(f)` 上写 `while (fut.wait_for(100ms) != ready)` 可能导致死循环？
2. `std::future` 的析构函数在什么情况下会阻塞？`std::promise` 关联的 `future` 析构会阻塞吗？
3. `std::atomic` 和 `volatile` 的本质区别是什么？什么场景下才会同时写 `volatile std::atomic<int>`？

> [!tip]- 💡 点击查看解析
> 1. **`deferred` 死循环**：默认策略是 `async | deferred`。若运行库选择了延迟执行，任务不会派往后台线程，每次 `wait_for` 都会立刻返回 `future_status::deferred`（不等于 `ready` 且不休眠），导致 `while` 变成 100% CPU 死循环。
> 2. **`future` 析构阻塞 3 条件**：必须同时满足 ① 来自 `std::async` 异步启动、② 是最后一个引用该共享状态的 `future`、③ 任务尚未完成。来自 `std::promise` 或 `std::packaged_task` 的 `future` 析构只递减引用计数，绝不阻塞。
> 3. **`atomic` vs `volatile`**：`std::atomic` 服务于多线程并发（保证硬件原子指令 + 内存序防乱序）；`volatile` 服务于特种内存/MMIO 硬件寄存器（防止编译器消除或合并读写）。只有既被多线程并发访问、又直接映射到硬件寄存器的极少数驱动变量，才需要叠加 `volatile std::atomic<int>`。

---

## 六、本课通关打卡

- [ ] 能一口气讲清 Item 35~40 六大并发条款核心结论（尤其 `launch::async`、`jthread`、`future` 析构阻塞 3 条件与 `atomic` vs `volatile`）。
- [ ] 能从汇编指令和内存屏障两个层面驳倒“用 `volatile` 做线程同步”的错误观点。
- [ ] 已在本地分步编译运行 `exp1`、`exp2`、`exp3`、`exp4` 四个独立实验，亲眼验证 `future` 析构阻塞耗时与 `atomic` 10 万次精确累加。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[EMC-14_条款33-34_泛型Lambda转发与优先Lambda胜过bind]]
- **下一课**：[[EMC-16_条款41-42_按值传参条件与emplace原地构造边界]]
- **进度打勾**：[[00_学习总控台(MOC)#03. 《Effective Modern C++》全 42 条款精读（16 课进阶选读；本轮未逐条核验）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

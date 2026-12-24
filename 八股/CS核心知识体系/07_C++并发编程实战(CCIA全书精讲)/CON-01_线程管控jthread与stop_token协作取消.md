---
id: CON-01
title: 线程管控：jthread 与 stop_token 协作取消
aliases:
  - CON-01
  - jthread与stop_token
  - 线程管控与协作取消
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.2 Managing threads & Appendix A/C++20"
  - "ISO/IEC 14882:2020 [thread.jthread] & [thread.stoptoken]"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[OS-01_受限直接执行用户态与内核态切换]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - concurrency
  - jthread
  - stop_token
  - raii
---

# CON-01：线程管控：jthread 与 stop_token 协作取消

> [!abstract] 🧭 本课定位
> 学完本课，你能彻底讲透 C++11 `std::thread` 为什么会在析构时调用 `std::terminate()` 崩掉进程、为什么参数默认按值 `decay-copy` 拷贝，并熟练运用 C++20 `std::jthread` + `std::stop_token` + `std::condition_variable_any` 写出异常安全、可随时优雅中断休眠的工业级后台线程。
> - **跨科联动**：[[OS-01_受限直接执行用户态与内核态切换]] · [[CON-04_condition_variable防虚假唤醒与阻塞队列]]
> - **上一课**：无（本模块第 1 课，建议先修 [[CPP-15_RAII资源获取即初始化与异常栈展开]]） ｜ **下一课**：[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在 C++11 到 C++17 的近十年里，每一个写过多线程的工程师都曾被 `std::thread` 的三大原生缺陷折磨过：

1. **痛点 1：异常路径漏掉 `join()`，进程当场 `std::terminate()` 暴毙**：
   你启动了一个 `std::thread t(work);`，准备在函数末尾 `t.join()`。结果中间某行业务代码抛了异常，栈展开（Stack Unwinding，见 [[CPP-15_RAII资源获取即初始化与异常栈展开]]）直接跳过了 `t.join()`！当 `t` 的析构函数 `~thread()` 发现自己仍处于 `joinable() == true` 状态（既没 `join` 也没 `detach`），C++ 标准规定它必须立刻调用 `std::terminate()` 强杀整个进程！
2. **痛点 2：为什么 `~thread()` 不干脆默认帮我们 `detach()` 或默认 `join()`？**
   标准委员会当年是“两害相权取其轻”：
   - 如果默认 **`detach()`（后台野生放养）**：主线程函数都已经退出了，主线程栈上的局部变量瞬间全部销毁；而刚被 `detach()` 的子线程往往还在通过引用或指针读写那些局部变量，直接酿成极难排查的**栈内存悬空引用（Use-After-Free, UAF）**。
   - 如果默认 **`join()`（死等子线程结束）**：在 C++11 没有内置取消通知机制的前提下，假如主线程因为异常急着退出，而子线程正卡在 `while (true)` 循环或等待条件变量上，主线程就会在析构函数里**永久挂死**！
3. **痛点 3：不能粗暴强杀线程，而手写 `std::atomic<bool>` 又叫不醒正在睡觉的线程**：
   为什么不能像操作系统杀进程那样用 `pthread_cancel` 直接把线程半路掐死？因为如果线程正持有互斥锁或写文件写了一半被强杀，它手里的锁**永远不会释放**，其他所有线程当场死锁！因此现代并发一律采用**协作式取消（Cooperative Cancellation）**：主线程发“请收工”信号，子线程自己在安全点清理并退出。但如果你自己手写 `std::atomic<bool> stop{false};`，当子线程正阻塞在 `cv.wait()` 上休眠时，光把 `stop` 改成 `true` 是叫不醒它的！

C++20 给出的终极答案就是 **`std::jthread`（Joining Thread）+ `std::stop_token`**：析构时**先自动调用 `request_stop()` 发出取消信号并唤醒休眠，再自动调用 `join()` 等待子线程安全收尾退出**。

> [!summary] ⚡ 核心结论
> 1. **`~jthread()` 两步走铁律**：若 `joinable()` 为真，析构函数严格先执行 **`request_stop()`**，再执行 **`join()`**，彻底根治漏 `join()` 崩溃与死等挂死。
> 2. **首参自动识别与注入**：只要线程入口函数的**第 1 个形参**声明为 `std::stop_token`，`std::jthread` 构造时会在编译期用 `std::is_invocable` 自动探测，并把内部 `stop_source.get_token()` 自动喂进去。
> 3. **参数传递默认 `decay-copy`（按值退化拷贝）**：`std::thread` 与 `std::jthread` 都会先把你传入的参数按值拷贝到新线程独立内存中，再以**右值**转发给目标函数；若想传左值引用，调用处必须显式包一层 **`std::ref(x)`**（只读引用包 `std::cref(x)`）。
> 4. **打断休眠黄金搭档**：使用 `std::condition_variable_any::wait(lock, stop_token, predicate)`，一旦外部触发 `request_stop()`，底层会通过零堆分配的 `std::stop_callback` 自动唤醒正在睡眠的条件变量。

---

## 二、核心原理分步讲透

### 2.1 `std::jthread` 从构造到自动析构的完整生命周期

我们先通过流程图看清 `std::jthread` 在构造期与析构期比 `std::thread` 多做了什么：

```mermaid
flowchart TD
    A["主线程构造 std::jthread jt(worker, args...)"] --> B["分配内部 std::stop_source (指向共享停止状态 _Stop_state_t)"]
    B --> C{"编译期检查: worker(stop_token, args...) 是否可调用"}
    C -- "是 (首参为 std::stop_token)" --> D["自动将 _M_stop_src.get_token() 作为第 1 个参数注入并启动 OS 线程"]
    C -- "否 (普通函数签名)" --> E["直接转发 args... 启动 OS 线程"]
    D --> F["子线程运行: 循环检查 st.stop_requested() 或阻塞在 cv.wait(lk, st, pred)"]
    F --> G["主线程离开作用域或抛异常 -> 触发 ~jthread()"]
    G --> H{"检查 jt.joinable() == true"}
    H -- "是" --> I["第 1 步: 调用 request_stop() 原子置位停止标志"]
    I --> J["同步触发所有挂在 _Stop_state_t 上的 stop_callback (唤醒休眠线程)"]
    J --> K["第 2 步: 调用 join() 阻塞等待子线程安全走完收尾代码"]
```

### 2.2 停止状态机三剑客：`stop_source`、`stop_token` 与 `stop_callback`

C++20 将“协作取消机制”设计成独立的三个轻量类，哪怕你不搭配 `jthread` 也可以单独用来管理协程、线程池或异步 I/O：

```mermaid
flowchart TD
    subgraph Main["控制端 (如主线程 / jthread 内部)"]
        SS["std::stop_source (拥有发起取消的写权限)"]
    end

    subgraph Shared["堆上共享控制块 (_Stop_state_t)"]
        ST["_M_value (bit0: 停止标志, bit1: 链表自旋锁) + _M_head (回调双向链表头)"]
    end

    subgraph Worker["被控端 (子线程栈帧)"]
        TK["std::stop_token (只读查询权限)"]
        CB["std::stop_callback (直接构造在子线程栈上的侵入式链表节点, 零堆分配!)"]
    end

    SS -- "1. request_stop() 原子置位并遍历链表" --> ST
    ST -- "2. stop_requested() acquire 读取" --> TK
    TK -- "3. 构造时挂入 _M_head / 析构时摘除" --> CB
```

1. **`std::stop_source`（遥控器发射端）**：负责发出停止指令。调用 `src.request_stop()` 会通过原子 CAS 将共享状态块的停止位置为 `1`（只有第一个调用 `request_stop()` 的线程会返回 `true`，后续重复调用均返回 `false`）。
2. **`std::stop_token`（只读接收器）**：极其轻量（仅持有一个指向共享状态块的指针，8 字节），拷贝成本极低。子线程通过 `st.stop_requested()` 轮询是否收到收工信号（底层只是一条 `memory_order_acquire` 读取加位测试指令，耗时不到 1 纳秒）。
3. **`std::stop_callback`（事件钩子，零堆内存分配！）**：
   - 当你在子线程栈上写 `std::stop_callback cb(st, fn);` 时，它**不会去堆上 `new` 任何节点**，而是直接把栈上的 `cb` 对象本身作为侵入式双向链表节点，挂进共享控制块的 `_M_head` 链表里！
   - **回调在哪个线程执行？** 只要是在 `request_stop()` 之前注册的回调，都会在**调用 `request_stop()` 的那个线程（通常是主线程）里同步执行**；如果注册 `cb` 时早就已经 `stop_requested() == true` 了，构造函数会当场在当前子线程同步执行 `fn()`。
   - **析构防 UAF 同步保证**：如果主线程正在执行 `cb` 的回调函数一半，子线程恰好要离开作用域析构 `cb`，`~stop_callback()` 会自动阻塞等待主线程把回调跑完再销毁栈帧，绝不会发生悬空栈访问。

### 2.3 为什么传引用必须写 `std::ref()`？（`decay-copy` 机制深潜）

很多同学写下 `void work(int& count); std::jthread t(work, my_count);`，结果被编译器甩了一屏幕模板报错。原因在于线程跨栈传参的底层两阶段规则：

1. **第一阶段（主线程栈 $\rightarrow$ 新线程独立存储）**：为了防止主线程局部变量销毁导致子线程悬空，C++ 标准强制 `std::thread` / `std::jthread` 构造函数对所有实参执行 **`decay-copy`（退化拷贝，等同于按值传参：剥离引用和 `const/volatile`，数组退化为指针）**，把拷贝出的副本存进新线程的启动堆块里。
2. **第二阶段（新线程启动 $\rightarrow$ 调用你的目标函数）**：新线程启动后，为了最大化性能，会把内部存好的参数副本统统**当作右值（`std::move(arg_copy)`）**转发给你的 `work` 函数！
3. **为什么报错、怎么解决**：你的 `work(int& count)` 要的是一个**非 const 左值引用**，而C++ 语法铁律规定“非 const 左值引用 `int&` 绝不能绑定到右值上”，所以当场编译失败！当你改写为 **`std::ref(my_count)`** 时，传入的是按值拷贝的包装器 `std::reference_wrapper<int>`（内部存着 `my_count` 的地址），它具有向 `int&` 隐式转换的运算符，从而安全把真引用递进子线程。

### 2.4 三代线程管控方案全景对比

| 核心维度 | `std::thread` (C++11) | `std::jthread` (C++20) | `pthread_cancel` (POSIX C) |
| :--- | :--- | :--- | :--- |
| **析构时仍 `joinable()` 的行为** | 直接调用 **`std::terminate()` 崩进程** | **自动执行 `request_stop()` + `join()`** | 无 RAII 对象，漏回收导致内核线程句柄泄漏 |
| **取消模型** | 无标准机制，需手写 `atomic<bool>` | **内置 `stop_token` 协作式取消** | 异步/延迟强杀，极易导致锁未释放或跳过析构函数 |
| **唤醒正在 `wait` 的条件变量** | 需手动加锁、改标志并手动 `notify` | **原生配合 `condition_variable_any::wait`** | 仅在 POSIX 取消点生硬打断，易破坏 C++ 对象不变量 |
| **对象内存占用 (64 位 Linux)** | **8 字节**（仅 `pthread_t`） | **16 字节**（8B `thread` + 8B `stop_source`） | 8 字节（`pthread_t`） |

> [!note]- 🔎 进阶拓展：一源控多线与阻塞系统调用（`read`/`recv`）的打断技巧
> - **一个 `stop_source` 统管整个线程池**：`std::jthread` 默认每条线程自带一个独立的 `stop_source`。如果你想“一键关停 8 条工作线程”，可以在主线程自己创建一个 `std::stop_source master_src;`，启动每个 `jthread` 时显式把 `master_src.get_token()` 作为普通参数传进去；停机时调一次 `master_src.request_stop()`，8 条线程会同时收到取消信号并触发各自的回调！
> - **线程正阻塞在 Linux `read()` / `epoll_wait()` 上怎么办？** `stop_token` 能自动唤醒 `std::condition_variable_any`，但内核态的裸 `read(fd, ...)` 不认识 C++ 的 `stop_token`。工程标准做法是：在子线程进入 `read` 前注册一个 `std::stop_callback cb(st, [&]{ ::shutdown(sock_fd, SHUT_RDWR); });`（或向 `epoll` 监听的 `eventfd` 写 1 个字节），这样主线程一调 `request_stop()`，回调立刻关闭读写通道让内核 `read()` 当场返回 `0` 或 `-1`，子线程就能立刻脱身退出！

---

## 本章用到的头文件、系统调用与命令参数速查

### 头文件与 C++/POSIX 接口速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、关键参数与返回值（含失败/`-1`/`errno`） | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::jthread` | `<thread>`（**C++20**，C++17 无） | 可自动协作取消并汇合的线程；析构时若 `joinable()` 则**先调 `request_stop()` 再 `join()`**；首参为 `std::stop_token` 时自动注入 | 对比 C++11 `std::thread`：未 `join()`/`detach()` 析构直接 `std::terminate()`；类内 `jthread` 成员须声明在最后一行 |
| `std::stop_token` / `std::stop_source` / `std::stop_callback` | `<stop_token>`（**C++20**，C++17 无） | `stop_source::request_stop()` 发起停止（首次返 `true`）；`stop_token::stop_requested()` acquire 只读轮询；`stop_callback` 为栈上侵入式链表节点（零堆分配） | 回调在调 `request_stop()` 的线程同步执行，**严禁持回调所需互斥锁时调 `request_stop()`**；可配合 `::shutdown(fd, SHUT_RDWR)` 打断阻塞 `read` |
| `std::ref(x)` / `std::cref(x)` | `<functional>`（C++11，实验经标准头间接引入） | 包装左值引用为可拷贝的 `std::reference_wrapper`，绕过线程构造的 `decay-copy` 右值转发限制 | 传引用给 `thread`/`jthread` 必须显式写 `std::ref(x)`；传局部 `char buf[]` 应显式构造 `std::string(buf)` 防悬空 |
| `std::condition_variable_any::wait(lk, st, pred)` | `<condition_variable>`（**C++20** 重载） | 在支持 `stop_token` 的条件变量上阻塞等待；返回 `true` 表示 `pred()` 成立，返回 `false` 表示被 `st` 取消唤醒 | 普通 `std::condition_variable`（C++11）**不支持** `stop_token` 参数 |
| `std::unique_lock` / `std::lock_guard` / `std::mutex` | `<mutex>`（C++11，跨平台） | 互斥锁与 RAII 锁管理器；`condition_variable_any::wait` 需可解锁的 `unique_lock` | C++17 起可省略模板实参（CTAD：`std::lock_guard lk(mtx)`） |
| `std::this_thread::sleep_for(30ms)` | `<thread>` + `<chrono>`（C++11/14 字面量） | 当前线程休眠指定相对时长；`30ms` 需 `using namespace std::chrono_literals;` | `sleep_for` 不可被 `stop_token` 瞬间打断；需可中断休眠改用 `cv.wait_for(lk, st, dur, pred)` |
| `std::cout` | `<iostream>`（C++98，跨平台） | 标准输出流（多线程并发输出可能交错，教学实验用于观察时序） | 生产日志需加锁或使用异步日志队列 |

### 命令与参数拆解表

| 命令 / 参数 | 作用与关键说明 |
| :--- | :--- |
| `mkdir -p ~/cs-lab/con-01 && cd ~/cs-lab/con-01` | 递归建目录并切换进入 |
| `g++ -std=c++20 -O2 -Wall -Wextra -pthread exp1_basic_jthread.cpp -o exp1 && ./exp1` | `-std=c++20`：**`std::jthread` 与 `<stop_token>` 必需**；`-O2` 二级优化；`-Wall -Wextra` 开启全量警告；`-pthread` Linux 多线程编译与链接必加；`-o` 指定输出名；`&&` 编译成功后再运行 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

为了让你彻底看清每一个知识点，我们**不把所有特性糊在一坨大代码里**，而是拆成 **2 个独立、短小、随手可跑的微实验**：
- **实验 1（25 行）**：验证 `std::jthread` 首参自动注入 `stop_token`、析构自动 `request_stop() + join()`，以及 `std::ref` 引用传参。
- **实验 2（40 行）**：验证当子线程正在 `condition_variable_any::wait` 中沉睡时，`~jthread()` 如何通过 `stop_callback` 瞬间叫醒它并优雅退出。

### 3.1 环境准备：创建本课实验目录

首先在终端执行以下命令创建并进入实验目录：

```bash
mkdir -p ~/cs-lab/con-01 && cd ~/cs-lab/con-01
```

- **参数与符号解释**：`mkdir -p` 自动递归创建缺失的父目录且已存在时不报错；`&&` 确保创建成功后才切换工作目录。

---

### 3.2 实验 1：首参自动注入 `stop_token` 与 `std::ref` 引用传递

#### 步骤 1：编写 `exp1_basic_jthread.cpp`

将以下 28 行代码保存为 `~/cs-lab/con-01/exp1_basic_jthread.cpp`：

```cpp
// 文件名: exp1_basic_jthread.cpp
#include <chrono>
#include <iostream>
#include <stop_token>
#include <thread>

using namespace std::chrono_literals;

// 1. 第 1 个形参声明为 std::stop_token，jthread 构造时会自动注入！
// 2. 第 2 个形参是左值引用 int&，主线程传参时必须用 std::ref() 包装
void heartbeat_worker(std::stop_token st, int& tick_count) {
    while (!st.stop_requested()) { // 每次循环花费 <1ns 检查是否收到收工信号
        ++tick_count;
        std::cout << "[Worker] 心跳 #" << tick_count << "\n";
        std::this_thread::sleep_for(30ms);
    }
    std::cout << "[Worker] 收到 stop_token 信号，保存进度并安全退出！\n";
}

int main() {
    int total_ticks = 0;
    {
        // 注意：此处我们只传了 std::ref(total_ticks) 1 个实参！
        // heartbeat_worker 的第 1 个参数 std::stop_token 由 jthread 自动补齐
        std::jthread jt(heartbeat_worker, std::ref(total_ticks));
        std::this_thread::sleep_for(80ms);
        std::cout << "[Main] 即将离开花括号作用域，触发 ~jthread()...\n";
    } // <-- 离开作用域：~jthread() 自动依次执行 jt.request_stop() 和 jt.join()

    std::cout << "[Main] 子线程已汇合，累计心跳次数 = " << total_ticks << "\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 1

执行以下命令编译并运行 `exp1_basic_jthread.cpp`：

```bash
g++ -std=c++20 -O2 -Wall -Wextra -pthread exp1_basic_jthread.cpp -o exp1 && ./exp1
```

- **参数与符号逐个解释**：
  - `-std=c++20`：启用 C++20 标准（`<stop_token>` 与 `std::jthread` 在 C++20 中正式引入）。
  - `-O2`：开启二级优化。
  - `-Wall -Wextra`：开启严格编译警告。
  - `-pthread`：在 Linux/GCC 下**同时添加编译期宏定义与链接期 `libpthread` 库**（多线程程序漏写此参数会在链接或运行期报错）。
- **预期输出与关键字段解读**：

```text
[Worker] 心跳 #1
[Worker] 心跳 #2
[Worker] 心跳 #3
[Main] 即将离开花括号作用域，触发 ~jthread()...
[Worker] 收到 stop_token 信号，保存进度并安全退出！
[Main] 子线程已汇合，累计心跳次数 = 3
```

- **怎么看懂这份输出**：
  1. 我们在 `main()` 里**一行 `request_stop()` 和 `join()` 都没写**，但离开花括号时，`~jthread()` 自动发出了停止请求并等待 `[Worker] ...安全退出！` 打印完毕后，才继续往下执行主线程最后一句话。
  2. 主线程打印出 `累计心跳次数 = 3`，证明通过 `std::ref(total_ticks)` 传入的引用确实在子线程里原地修改了主线程的变量（你可以试试把 `std::ref(total_ticks)` 改成裸的 `total_ticks`，体验一下编译器报出的 `static_assert: std::thread arguments must be invocable after conversion to rvalues` 错误！）。

---

### 3.3 实验 2：`stop_callback` 零开销回调与打断 `condition_variable_any` 休眠

在实验 1 中，子线程只是短暂 `sleep_for(30ms)` 轮询。如果子线程正死死阻塞在条件变量 `cv.wait()` 上等任务，而此时主线程突然要关机退出，`stop_token` 是怎么把沉睡的子线程一脚踹醒的？我们写第 2 个独立实验来揭晓。

#### 步骤 1：编写 `exp2_interrupt_wait.cpp`

将以下代码保存为 `~/cs-lab/con-01/exp2_interrupt_wait.cpp`：

```cpp
// 文件名: exp2_interrupt_wait.cpp
#include <chrono>
#include <condition_variable>
#include <iostream>
#include <mutex>
#include <stop_token>
#include <thread>

using namespace std::chrono_literals;

void blocking_worker(std::stop_token st, std::mutex& mtx,
                     std::condition_variable_any& cv, int& task_id) {
    // 在子线程栈上注册停止回调（侵入式双向链表节点，零堆内存分配！）
    std::stop_callback on_stop(st, [] {
        std::cout << "[stop_callback] 侦测到停止请求（在发起停止的线程上同步执行）！\n";
    });

    while (!st.stop_requested()) {
        std::unique_lock lk(mtx);

        // 三参 wait(lk, st, pred) 的返回值契约：
        // - 返回 true  => 谓词 task_id > 0 为真（真正等到了新任务）
        // - 返回 false => 谓词仍为假，但收到了 st 取消信号被强制唤醒！
        bool has_task = cv.wait(lk, st, [&] { return task_id > 0; });
        if (!has_task) {
            std::cout << "[Worker] 从睡眠中被 stop_token 强制唤醒，立即跳出！\n";
            break;
        }

        std::cout << "[Worker] 成功处理任务 #" << task_id << "\n";
        task_id = 0; // 重置任务状态，下一轮继续回 cv.wait 睡觉
    }
}

int main() {
    std::mutex mtx;
    std::condition_variable_any cv; // 注意：只有 condition_variable_any 支持接收 stop_token
    int task_id = 0;

    {
        std::jthread jt(blocking_worker, std::ref(mtx), std::ref(cv), std::ref(task_id));
        std::this_thread::sleep_for(30ms); // 让子线程先进入 cv.wait 睡眠

        // 派发 1 个正常任务 #42
        {
            std::lock_guard lk(mtx);
            task_id = 42;
        }
        cv.notify_one();

        std::this_thread::sleep_for(30ms); // 等子线程处理完 #42 并再次睡进 cv.wait
        std::cout << "[Main] 子线程此刻正阻塞在 cv.wait 上，主线程准备退栈析构 jthread...\n";
    } // <-- ~jthread() 自动调用 request_stop() -> 触发回调并唤醒 cv.wait -> join()

    std::cout << "[Main] 阻塞线程被完美唤醒并回收，零卡死退出！\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 2

执行以下命令编译并运行 `exp2_interrupt_wait.cpp`：

```bash
g++ -std=c++20 -O2 -Wall -Wextra -pthread exp2_interrupt_wait.cpp -o exp2 && ./exp2
```

- **预期输出与关键字段解读**：

```text
[Worker] 成功处理任务 #42
[Main] 子线程此刻正阻塞在 cv.wait 上，主线程准备退栈析构 jthread...
[stop_callback] 侦测到停止请求（在发起停止的线程上同步执行）！
[Worker] 从睡眠中被 stop_token 强制唤醒，立即跳出！
[Main] 阻塞线程被完美唤醒并回收，零卡死退出！
```

- **怎么看懂这份输出**：
  1. 处理完任务 `#42` 后，`task_id` 变回 `0`，子线程第二次进入 `cv.wait` 永久沉睡，且主线程再也没有发过 `cv.notify_one()`。
  2. 当主线程离开作用域触发 `~jthread()` 时，内部的 `request_stop()` 一方面触发了我们自定义的 `[stop_callback]`，另一方面触发了 `cv.wait(lk, st, pred)` 内部隐式注册的唤醒回调，让 `cv.wait` 立刻返回 `false`，子线程丝滑跳出 `while` 循环完成汇合！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：把 `std::jthread` 写在类成员变量的第一行，导致析构时先销毁共享数据再停线程（高危 UAF）

- **原因**：C++ 铁律规定**类成员变量严格按照声明的逆序析构**（先声明的后析构，后声明的先析构）！如果你把 `std::jthread worker_;` 放在类的第一行，而把 `std::mutex mtx_;` 和 `std::vector<int> queue_;` 放在后面，那么当类对象析构时，编译器会**先销毁 `queue_` 和 `mtx_`**，此时还在后台跑的 `worker_` 线程正好去锁 `mtx_` 或读 `queue_`，当场踩中已释放内存（Use-After-Free 崩溃）！

```diff
  class TaskProcessor {
-     std::jthread worker_; // ❌ 致命错误：最先声明 -> 最后析构！停线程时下面的 mtx_ 和 queue_ 早就死了！
      std::mutex mtx_;
      std::condition_variable_any cv_;
      std::vector<int> queue_;
+     std::jthread worker_; // ✅ 唯一正确位置：永远放在类成员的最后一行 -> 对象析构时最先停线程并 join，随后再安全销毁数据
  };
```

### 4.2 踩坑 2：持锁期间触发 `request_stop()`（或析构 `jthread`），而 `stop_callback` 又去抢同一把锁导致自死锁

- **原因**：正如我们在 2.2 节讲透的，`std::stop_callback` 注册的回调函数默认在**调用 `request_stop()` 的那个线程上当场同步执行**！如果主线程手里正锁着 `mtx`，在此期间调用了 `jt.request_stop()`（或者让 `jt` 离开作用域析构），而 `stop_callback` 的代码里又写了 `std::lock_guard lk(mtx);`，主线程就会在同一个调用栈里对自己手里的非递归锁 `mtx` 二次加锁，当场永久自死锁！

```diff
  // 子线程里注册了需要加锁的回调：
  std::stop_callback cb(st, [&] {
      std::lock_guard lk(mtx); // <-- 注意：这行代码会在调用 request_stop() 的线程里同步跑！
      cleanup_shared_state();
  });

  // 主线程停机代码：
- {
-     std::lock_guard lk(mtx);
-     jt.request_stop(); // ❌ 主线程已持锁 mtx，同步执行 cb 时再次锁 mtx -> 瞬间自死锁！
- }
+ {
+     std::lock_guard lk(mtx);
+     prepare_shutdown();
+ }                      // ✅ 先离开作用域释放 mtx，再调用 request_stop() 或析构 jthread
+ jt.request_stop();
```

### 4.3 踩坑 3：向线程构造函数传局部字符数组 `char buf[]`，引发隐式转换延迟 UAF

- **原因**：当线程入口形参是 `const std::string& s`，而你把局部栈上的 `char buf[64]` 传给 `std::thread(fn, buf)` 时，`decay-copy` 只会把 `buf` **退化成裸指针 `char*`** 存起来，等新线程启动到一半才用这个 `char*` 去构造 `std::string`！如果此时主线程函数已经退出（比如 `detach` 或提前移动），`buf` 所在栈帧已销毁，新线程拿着野指针构造 `std::string` 直接崩溃。

```diff
  void start_log_worker() {
      char buf[64] = "order_service_log";
-     // ❌ decay-copy 只保存了 char* 裸指针，转换 std::string 发生在子线程启动后，极易悬空
-     std::jthread jt([](std::string s) { write_log(s); }, buf);
+     // ✅ 在主线程传参当场显式构造好 std::string 值对象，移动进线程存储，彻底斩断栈指针依赖
+     std::jthread jt([](std::string s) { write_log(s); }, std::string(buf));
  }
```

---

## 五、自测与面试追问

1. **C++11 历史拷问**：为什么 C++11 的 `std::thread` 在析构时如果发现 `joinable() == true`，既不帮我们自动 `join()` 也不自动 `detach()`，而是冷酷地调用 `std::terminate()` 杀掉整个进程？C++20 的 `std::jthread` 凭什么敢自动 `join()` 了？
2. **源码级追问**：`std::stop_callback` 在注册和销毁时会有堆内存分配（`new`/`malloc`）吗？如果主线程正在执行 `stop_callback` 的回调一半，子线程恰好走完作用域要析构这个 `stop_callback` 对象，会发生悬空引用（UAF）吗？
3. **条件变量选型追问**：为什么 `std::condition_variable` 没有提供接收 `std::stop_token` 的 `wait` 重载，必须换成 `std::condition_variable_any` 才有？

> [!tip]- 💡 点击查看解析
> 1. **`~thread()` 为何 `terminate()` vs `~jthread()` 为何敢自动 `join()`**：
>    - 在 C++11 中，如果 `~thread()` 默认隐式 `detach()`，主线程函数退栈销毁局部变量后，后台野生子线程继续通过引用访问主线程栈变量会造成极难定位的 **内存损坏（UAF）**；如果默认隐式 `join()`，由于 C++11 没有内置的线程取消通知机制，当主线程因异常退栈时，若子线程在等待永远不会到来的数据或死循环，主线程就会在析构函数里**永久挂死**。两种默认行为都有致命缺陷，所以标准委员会选择 `std::terminate()` 强迫程序员显式抉择。
>    - C++20 引入了标准协作取消机制 `std::stop_source` / `std::stop_token`，因此 `~jthread()` 可以**先调用 `request_stop()` 通知并唤醒子线程，再调用 `join()`**，在遵循协作取消约定的前提下既不会 UAF 也不会无限死等。
> 2. **`std::stop_callback` 零堆分配与防 UAF 同步机制**：
>    - **零堆分配**：`std::stop_callback` 内部直接包含双向链表的前后指针（`_M_prev` / `_M_next`）和可调用对象本体。当它在子线程栈上构造时，直接把**栈对象自身的地址**挂入堆上共享控制块 `_Stop_state_t` 的侵入式链表中，全程不触发任何 `new`/`malloc`。
>    - **防 UAF 同步**：当主线程在 `request_stop()` 中摘下某个回调节点准备执行时，会记录当前正在执行的线程 ID 并置标志位；若此时子线程恰好进入 `~stop_callback()`，析构函数检测到“我的回调正在被别的线程执行”，就会自旋/阻塞等待主线程执行完回调并置位完成后，`~stop_callback()` 才允许返回销毁栈帧，从根源上杜绝了 UAF。
> 3. **为什么只有 `condition_variable_any` 支持 `stop_token`**：
>    - `std::condition_variable` 是对底层操作系统原生 `pthread_cond_t` 的**零额外开销薄封装**，内部不维护任何额外的互斥锁。
>    - 而要实现“在进入 `wait` 休眠前或休眠中收到 `stop_token` 信号都能 100% 可靠唤醒且绝不漏掉通知（防止 Lost Wakeup）”，条件变量内部必须在注册 `stop_callback`、检查谓词与释放用户锁之间用一把**内部自带的 `std::mutex`** 进行严密序列化。`std::condition_variable_any` 本身为了支持任意锁类型就已经内置了这把内部 `std::mutex`（保存在 `shared_ptr<mutex>` 中），因此标准直接把接收 `stop_token` 的 `wait` 重载放在了 `condition_variable_any` 中。

---

## 六、本课通关打卡

- [ ] 能脱口而出 `~thread()` 调用 `std::terminate()` 的两难背景，以及 `~jthread()` 先 `request_stop()` 后 `join()` 的严格顺序
- [ ] 已在 `~/cs-lab/con-01` 分别独立编译并运行 `exp1_basic_jthread.cpp` 与 `exp2_interrupt_wait.cpp`，验证了引用传递与休眠唤醒
- [ ] 牢记工程三条保命铁律：传引用必包 `std::ref()`、类内 `std::jthread` 成员永远声明在最后一行、绝不在持有回调所需互斥锁时触发 `request_stop()`

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-11_DNS解析HTTP报文状态机与TLS握手]]
- **下一课**：[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

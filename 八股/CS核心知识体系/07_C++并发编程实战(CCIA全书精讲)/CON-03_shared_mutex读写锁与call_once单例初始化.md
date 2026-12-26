---
id: CON-03
title: shared_mutex 读写锁与 call_once 单例初始化
aliases:
  - CON-03
  - shared_mutex读写锁
  - call_once与线程安全单例
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.3.3 Protecting shared data during initialization & rarely updated structures"
  - "ISO/IEC 14882:2020 [thread.once] & [thread.sharedmutex]"
prerequisites:
  - "[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]"
status: todo
estimated_minutes: 45
tags:
  - cpp17
  - shared_mutex
  - call_once
  - singleton
  - dclp
---

# CON-03：shared_mutex 读写锁与 call_once 单例初始化

> [!abstract] 🧭 本课定位
> 学完本课，你能从底层指令重排彻底讲透为什么手写朴素双检锁（DCLP）会导致程序读到“半初始化对象”诡异崩溃，掌握 C++11 Magic Statics 与 `std::call_once` 的精准分工及异常重试机制，并学会用 C++17 `std::shared_mutex`（读写锁）优化读多写少场景，同时避开“读锁升级死锁”与“短临界区 Cache Line 乒乓”两大工程暗礁。
> - **跨科联动**：[[CON-07_六大内存序与Happens-Before同步图解]] · [[CON-11_Cache伪共享对齐与并发性能剖析]]
> - **上一课**：[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]] ｜ **下一课**：[[CON-04_condition_variable防虚假唤醒与阻塞队列]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在上一课（[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]）中，我们学会了用 `std::mutex` 保护共享数据。但在实际生产系统中，`std::mutex` 的“无差别排他（每次只许 1 个线程进门）”会在以下两大高频场景里沦为严重的性能瓶颈，甚至诱发程序员写出致命的并发漏洞：

1. **痛点 1：99.9% 的请求都在“只读查询”，用 `std::mutex` 让 64 核 CPU 退化成单核排队**：
   以本地 DNS 路由缓存表、全局配置中心或金融风控规则表为例：每秒有 50 万次并发**只读查询**，而每隔 10 分钟才会有 1 次后台**热更新写入**。既然“多个线程同时只读一棵红黑树或哈希表”根本不会修改任何内存、完全没有数据竞争，如果还用 `std::mutex` 把所有读线程一个个串行卡在门外，64 核服务器有 63 个核都在干等！我们需要一把**“读-读共享并发、读-写与写-写排他互斥”**的读写锁——C++17 **`std::shared_mutex`**。
2. **痛点 2：数据只在第一次使用时初始化 1 次，之后终生只读，结果手写“双检锁（DCLP）”直接炸服**：
   数据库连接池、全局日志器只在首次调用时创建一次，如果为了那唯一一次创建，让后续几百亿次只读调用每次都先 `mtx.lock()`，性能太亏。于是无数人自作聪明写出了经典的**双检锁（Double-Checked Locking Pattern, DCLP）**：先无锁看一眼 `if (ptr == nullptr)`，为空才加锁再查一次并执行 `ptr = new Singleton()`。**殊不知在 C++ 编译器与现代多核 CPU 的指令重排下，这段代码是彻头彻尾的未定义行为（UB）**，高并发下会让其他线程拿到一块“内存已分配、但构造函数还没跑完”的野对象当场崩溃！

> [!summary] ⚡ 核心结论
> 1. **为什么朴素双检锁（DCLP）必死**：`ptr = new T()` 在底层分为 ① 分配内存、② 在内存上运行 `T()` 构造函数、③ 把地址赋给 `ptr`。编译器和弱内存序 CPU 允许把 **① $\rightarrow$ ③ $\rightarrow$ ②** 重排！当线程 A 刚执行完 ③ 还没执行 ② 时，线程 B 在外层无锁判断 `ptr != nullptr` 为真，直接拿去调成员函数，当场踩中未初始化的虚表或野指针崩溃！
> 2. **安全一次性初始化两件套**：
>    - **全局 函数级唯一单例**：直接用 C++11 **局部 `static` 变量（Magic Statics）**，编译器自动生成带内存屏障的 `__cxa_guard`，初始化后每次读取仅需 ~1ns。
>    - **每个类实例各自独立的懒加载**：用成员变量 **`std::once_flag` + `std::call_once`**（若初始化抛异常，`once_flag` 自动复位并让下一个等待线程接力重试）。
> 3. **C++17 读写锁标准配对**：在 `std::shared_mutex` 上，**读线程**用 **`std::shared_lock`**（可多核并发同时进入），**写线程**用 **`std::unique_lock` `std::lock_guard`**（独占清场）。
> 4. **读写锁两大红线**：① **严禁在持有 `shared_lock` 读锁期间直接申请 `unique_lock` 写锁**（100% 当场自死锁）；② **极短临界区（如只读 1 个 `int`）不要用 `shared_mutex`**，因为读者每次加解锁都要原子修改内部读者计数器，多核 Cache Line 乒乓反而比普通 `std::mutex` 更慢！

---

## 二、核心原理分步讲透

### 2.1 罪恶之源：逐指令拆解“朴素双检锁（DCLP）”为什么会崩溃

面试官几乎必考：“手写双检锁为什么在 C++ 里不安全？”我们把下面这段看似天衣无缝的错误代码掰开揉碎看清楚：

```cpp
// ❌ 极其危险的传统手写双检锁 (Broken DCLP - 严禁在工程中使用！)
Singleton* instance = nullptr; // 普通裸指针（非 atomic）
std::mutex mtx;

Singleton* get_instance_broken() {
    if (instance == nullptr) {               // [第 1 次检查] 无锁读取 instance
        std::lock_guard<std::mutex> lk(mtx);
        if (instance == nullptr) {           // [第 2 次检查] 持锁确认
            instance = new Singleton();      // <-- 万恶之源！这一行根本不是原子操作！
        }
    }
    return instance;
}
```

为什么 `instance = new Singleton();` 会害死人？因为在编译器生成的机器码层面，这一行语句包含 **3 个独立步骤**：
- **步骤 ①**：调用 `operator new(sizeof(Singleton))` 在堆上分配一块原始内存（假设返回地址 `0x7f00`）。
- **步骤 ②**：在这块内存 `0x7f00` 上执行 `Singleton::Singleton()` 构造函数（初始化虚函数表指针 `vptr`、打开文件、初始化内部 `std::vector` 等）。
- **步骤 ③**：把地址 `0x7f00` 写入全局指针变量 `instance`。

在单线程视角下，先做 **② 构造** 还是先做 **③ 赋值给 `instance`**，对该线程后续代码的结果没有任何影响。因此，开启 `-O2` 优化的编译器或 ARM64 多核处理器完全合法地将其重排为 **① $\rightarrow$ ③ $\rightarrow$ ②**：

```mermaid
sequenceDiagram
    participant TA as "线程 A (首个进入, 持有 mtx 锁)"
    participant TB as "线程 B (紧随其后, 执行外层无锁第 1 次检查)"

    TA->>TA: "步骤 ①: operator new 分配堆内存 (地址 0x7f00)"
    TA->>TA: "步骤 ③ [被重排提前!]: instance = 0x7f00 (此时构造函数还没跑!)"
    TB->>TB: "外层检查 if (instance == nullptr) -> 看到 0x7f00 != nullptr!"
    TB->>TB: "直接 return instance 并调用 instance->do_work() -> 踩中未初始化内存当场崩溃 (UB)!"
    TA->>TA: "步骤 ② [太迟了]: 才开始在 0x7f00 上执行 Singleton() 构造函数..."
```

此外，即便在 x86 上没有发生写-写重排，由于外层第 1 次检查 `if (instance == nullptr)` 既没有加锁也没有使用 `std::atomic`，与内层的普通指针写入构成了 C++11 内存模型明确定义的**数据竞争（Data Race = Undefined Behavior）**（若用原子变量手写需配合 `memory_order_acquire` 与 `memory_order_release`，详见 [[CON-07_六大内存序与Happens-Before同步图解]]）。而在现代 C++ 中，我们直接使用编译器与标准库提供的零出错武器。

### 2.2 标准解法 1：C++11 Magic Statics（`__cxa_guard` 状态机）

C++11 标准在 `§6.7 [stmt.dcl]` 中正式立下铁律：**如果多个线程同时首次进入同一个含局部 `static` 变量的函数，保证只有一个线程执行初始化，其余并发线程会自动阻塞等待，直到初始化彻底完成！** 这被称为 **Magic Statics（Meyers' Singleton）**：

```cpp
Singleton& get_instance() {
    static Singleton instance; // C++11 起 100% 线程安全，且构造抛异常会自动允许下次重试！
    return instance;
}
```

编译器在底层为 `static Singleton instance;` 自动配备了一个 64 位的隐藏状态字 `guard variable`，生成如下快慢双路径代码：

```mermaid
flowchart TD
    A["调用 get_instance()"] --> B{"Fast Path: 原子 Acquire 读取 guard 第 1 字节 == 1?"}
    B -- "是 (99.9999% 的后续调用)" --> C["直接返回 &instance (x86 下仅 1 条 movzx + test 指令, 零加锁开销!)"]
    B -- "否 (首次调用或正在初始化中)" --> D["Slow Path: 调用 runtime 函数 __cxa_guard_acquire(&guard)"]
    D --> E{"抢锁后二次检查: 其他线程是否刚刚初始化完了?"}
    E -- "是" --> C
    E -- "否 (当前线程赢得初始化权)" --> F["执行 Singleton() 构造函数"]
    F -- "构造正常返回" --> G["调用 __cxa_guard_release(&guard): Release 置位 byte 0 = 1 并唤醒等待线程"]
    G --> C
    F -- "构造途中抛出异常!" --> H["栈展开自动调用 __cxa_guard_abort(&guard): 复位状态字并唤醒下一等待线程重试!"]
```

### 2.3 标准解法 2：`std::call_once` 与 `std::once_flag`（实例级懒加载）

既然局部 `static` 这么爽，为什么还需要 `std::call_once`？
- 因为 **`static` 局部变量是整个进程全局只有一份**！
- 如果你写了一个网络连接类 `class Connection`，程序里创建了 **1000 个独立的 `Connection` 对象**，你希望**每个 `Connection` 对象在第一次调用 `send()` 时才各自懒加载初始化自己的底层句柄**——这时候就不能用函数内 `static` 了，而必须给 `Connection` 类放一个成员变量 `std::once_flag init_flag_;`，配合 `std::call_once(init_flag_, ...)`！

| 对比维度 | 函数内 `static` (Magic Statics) | `std::once_flag` + `std::call_once` | 手写裸指针双检锁 (Broken DCLP) |
| :--- | :--- | :--- | :--- |
| **线程安全性** | **100% 安全 (C++11 起)** | **100% 安全 (C++11 起)** | **未定义行为 (UB，指令重排崩溃)** |
| **实例粒度** | 全局 函数级唯一（整个进程共 1 份） | **可作为类成员变量（每个对象实例各自 1 份）** | - |
| **初始化抛异常行为** | 自动调用 `__cxa_guard_abort`，**下次调用可重试** | `once_flag` 保持未完成态，**唤醒下一线程接力重试** | 锁释放但指针或状态可能残留脏数据 |
| **完成后 Fast-Path 开销** | 极低（1 次 `memory_order_acquire` 读字节） | 极低（1 次原子读 thread-local 状态字） | - |

### 2.4 C++17 `std::shared_mutex` 读写锁机理与性能边界

当数据不仅在初始化时写一次，而是在运行期也会偶尔更新（读多写少）时，就轮到 **`std::shared_mutex`** 登场了：

```mermaid
flowchart TD
    Idle["空闲态 (读者数=0, 写者=0)"] -- "线程调 std::shared_lock (加读锁)" --> Read["共享读态 (读者数=N, 写者=0)"]
    Read -- "更多读线程调 shared_lock" --> Read
    Read -- "最后一个读者析构解锁" --> Idle
    Idle -- "线程调 std::unique_lock (加写锁)" --> Write["独占写态 (读者数=0, 写者=1)"]
    Read -. "写者到达: 拦住后续新读者, 等现有 N 个读者全部退出" .-> Write
    Write -- "写者析构解锁: 唤醒排队的写者或一批读者" --> Idle
```

**工程架构师必须掌握的 `shared_mutex` 性能真相（为什么不能无脑把所有 `mutex` 都换成 `shared_mutex`）**：
- 每一个读线程在进入 `std::shared_lock lk(rw_mtx_);` 时，底层都必须对 `rw_mtx_` 内部的 **`reader_count`（读者计数器）执行一次带 `LOCK` 前缀的原子自增（Atomic RMW 写操作）**，离开时再执行一次原子自减！
- 如果你的读临界区**极短**（比如只是进去读 1 个 `int` 或 1 个指针，业务代码只需 1 纳秒），当 32 个 CPU 核心同时并发加读锁时，32 个核心会疯狂争抢修改 `rw_mtx_` 所在的**同一个 64B 缓存行（Cache Line）**，引发剧烈的 MESI 缓存一致性风暴（Cache Line 乒乓，详见 [[CON-11_Cache伪共享对齐与并发性能剖析]]），实测吞吐量反而比普通 `std::mutex` 慢 2~5 倍！
- **适用边界黄金法则**：只有当**读比写多 10 倍以上**，且**单次读临界区本身有实质性计算开销**（例如在较大的 `std::map` 树结构中遍历查找、做多字段一致性校验或拷贝几 KB 数据，耗时数百纳秒以上）时，`std::shared_mutex` 的多核并行收益才会远超缓存行同步开销！

> [!note]- 🔎 进阶拓展：局部 `static` 退出期析构顺序坑与极短读的 RCU 替代方案
> - **Magic Statics 在 `main()` 退出后的析构陷阱**：函数内 `static Singleton s;` 会在 `main()` 返回后自动调用 `~Singleton()` 析构。若被 `detach()` 的后台线程或更晚析构的全局对象在析构期又调用了 `get_instance()`，就会踩中已销毁的 `s`（UAF）！需要活到进程最后一刻的全局基础设施可写成 `static Singleton* s = new Singleton(); return *s;`（依赖 OS 回收进程内存，刻意不析构）。
> - **超高 QPS 极短读场景的 RCU 替代方案**：使用 C++20 `std::atomic<std::shared_ptr<const ConfigMap>>`。读线程一次原子 load 拿到 `shared_ptr` 即可全程无锁读取旧快照；写线程在后台拷贝新表改好后原子替换指针，读写双方彻底零阻塞！

---

## 本章用到的头文件、系统调用与命令参数速查

线程启动、原子计数与 `unique_lock` 见 [[CON-01_线程管控jthread与stop_token协作取消]] 和 [[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]，`map::find` 见 [[PRJ04_测试分层与故障注入]]。本节新增两个与共享读和一次性初始化有关的例子。

### `std::shared_mutex` 允许多个读取者共享锁

```cpp
#include <cassert>
#include <mutex>
#include <shared_mutex>

int main() {
    std::shared_mutex mutex;
    int value = 0;
    {
        std::unique_lock<std::shared_mutex> write_lock(mutex);
        value = 5;
    }
    int copy;
    {
        std::shared_lock<std::shared_mutex> read_lock(mutex);
        copy = value;
    }
    assert(copy == 5);
}
```

`<shared_mutex>` 的 `shared_mutex` 从 C++17 起可用。`unique_lock` 取得独占锁，`shared_lock` 取得共享锁。多个共享持有者可以同时读取，写入者需要独占访问。

例子在锁内复制数据，再在锁外使用副本。若需要从读取转为写入，先释放共享锁，再取得独占锁并重新检查条件，因为两次加锁之间状态可能发生变化。

### `std::call_once` 执行一次初始化

```cpp
#include <cassert>
#include <mutex>

int main() {
    std::once_flag initialized;
    int calls = 0;
    auto init = [&] { ++calls; };
    std::call_once(initialized, init);
    std::call_once(initialized, init);
    assert(calls == 1);
}
```

`<mutex>` 从 C++11 提供 `once_flag` 和 `call_once`。两次调用共享同一个标志时，成功的初始化只执行一次。初始化函数若抛出异常，这次调用会传播异常，之后的调用可以再次尝试。标志需要在所有相关调用之间保持存活。

### 函数内 `static` 首次使用时初始化

```cpp
int& counter() {
    static int value = 0;
    return value;
}
```

`value` 在首次经过声明时初始化，后续调用访问同一个对象。C++11 起并发首次进入会协调初始化。初始化完成后，对该变量的并发读写仍需依据访问方式自行同步。

### `std::abort` 立即终止进程

```cpp
#include <cstdlib>
std::abort();  // 进程异常终止，后续语句不执行
```

`<cstdlib>` 的 `abort()` 可用于程序确定无法继续执行的情况。本课实验用它暴露意外状态，正常路径不会调用。上述片段单独运行会终止进程。

编译参数和目录命令见 [[CON-01_线程管控jthread与stop_token协作取消]]。本节对照 [std::shared_mutex](https://en.cppreference.com/w/cpp/thread/shared_mutex)、[std::call_once](https://en.cppreference.com/w/cpp/thread/call_once) 和 [std::abort](https://en.cppreference.com/w/cpp/utility/program/abort)，2026-12-24 核验。

---
## 三、动手实践：分步拆解与可运行实验

我们把本课的两大核心武器拆成 **2 个独立、纯粹、可单独编译验证的微实验**：
- **实验 1（36 行）**：验证 `std::call_once` 在 8 线程并发争抢与**首次故意抛出异常**的极端场景下，如何自动让下一个线程接力重试，并保证最终严格只成功初始化 1 次。
- **实验 2（42 行）**：用 `std::shared_mutex` + `std::shared_lock`（读）+ `std::unique_lock`（写）实现并发安全的 `DnsCache`，在 4 个读线程与 1 个热更新写线程高频并发下验证数据零撕裂。

### 3.1 环境准备：创建本课实验目录

```bash
mkdir -p ~/cs-lab/con-03 && cd ~/cs-lab/con-03
```

- **参数与符号解释**：`mkdir -p` 递归创建目录且存在时不报错；`&&` 在前一条命令成功后切换到 `~/cs-lab/con-03`。

---

### 3.2 实验 1：`std::call_once` 高并发一次性初始化与异常自动接力重试

#### 步骤 1：编写 `exp1_call_once.cpp`

将以下代码保存为 `~/cs-lab/con-03/exp1_call_once.cpp`：

```cpp
// 文件名: exp1_call_once.cpp
#include <atomic>
#include <cstdlib>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

class LazyConnection {
public:
    int get_fd() {
        // 1. 若回调抛异常，flag_ 不会被标记为“已完成”，而是自动唤醒下一个等待线程接力重试！
        // 2. 一旦有 1 个线程成功跑完回调，flag_ 永久置为完成，且其对 fd_ 的写入对所有线程可见
        std::call_once(flag_, [this] {
            int attempt = ++attempt_count_;
            if (attempt == 1) {
                std::cout << "[call_once] 第 1 次尝试模拟网络超时抛出异常，触发接力重试...\n";
                throw std::runtime_error("connect timeout");
            }
            fd_ = 8888;
            ++success_count_;
            std::cout << "[call_once] 第 " << attempt << " 次尝试初始化成功！fd = " << fd_ << "\n";
        });
        return fd_;
    }
    int attempts() const { return attempt_count_.load(); }
    int successes() const { return success_count_.load(); }

private:
    std::once_flag flag_;            // 每个 LazyConnection 实例拥有独立的 once_flag
    int fd_{0};                      // 普通非原子 int，靠 call_once 内部内存屏障保证跨核可见
    std::atomic<int> attempt_count_{0};
    std::atomic<int> success_count_{0};
};

int main() {
    LazyConnection conn;
    {
        std::vector<std::jthread> workers;
        for (int i = 0; i < 8; ++i) {
            workers.emplace_back([&] {
                try {
                    if (conn.get_fd() != 8888) std::abort();
                } catch (const std::exception&) {} // 捕获第 1 个线程故意抛出的异常
            });
        }
    } // 自动 join 全部 8 个线程
    std::cout << "[Result] 总尝试次数 = " << conn.attempts() << " (预期=2: 1次失败+1次成功)\n"
              << "[Result] 成功初始化次数 = " << conn.successes() << " (预期=1)\n"
              << "[Result] 最终连接句柄 fd = " << conn.get_fd() << " (预期=8888)\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 1

```bash
g++ -std=c++20 -O2 -Wall -Wextra -pthread exp1_call_once.cpp -o exp1 && ./exp1
```

- **参数与符号解释**：`-std=c++20` 启用 C++20；`-O2` 开启二级优化；`-Wall -Wextra` 开启严格警告；`-pthread` 链接 POSIX 线程库。
- **预期输出与关键字段解读**：

```text
[call_once] 第 1 次尝试模拟网络超时抛出异常，触发接力重试...
[call_once] 第 2 次尝试初始化成功！fd = 8888
[Result] 总尝试次数 = 2 (预期=2: 1次失败+1次成功)
[Result] 成功初始化次数 = 1 (预期=1)
[Result] 最终连接句柄 fd = 8888 (预期=8888)
```

- **输出解读**：8 个线程同时冲进 `std::call_once`，第 1 个线程抛异常后，`call_once` 自动唤醒等待中的第 2 个线程接力执行并成功将 `fd_` 设为 `8888`，其余线程拿到的全部是初始化完成后的 `8888`。

---

### 3.3 实验 2：`std::shared_mutex` 读写锁实现高并发 `DnsCache`

#### 步骤 1：编写 `exp2_dns_rwlock.cpp`

将以下代码保存为 `~/cs-lab/con-03/exp2_dns_rwlock.cpp`：

```cpp
// 文件名: exp2_dns_rwlock.cpp
#include <atomic>
#include <iostream>
#include <map>
#include <mutex>
#include <shared_mutex>
#include <string>
#include <thread>
#include <vector>

class DnsCache {
public:
    // 1. 读接口（const 成员函数）：用 std::shared_lock 加共享读锁，按值返回副本防引用逃逸
    std::string resolve(const std::string& domain) const {
        std::shared_lock<std::shared_mutex> rlk(rw_mtx_);
        auto it = table_.find(domain);
        return (it != table_.end()) ? it->second : "0.0.0.0";
    }

    // 2. 写接口：用 std::unique_lock 加独占写锁，阻塞新老读者安全修改红黑树
    void update(const std::string& domain, std::string ip) {
        std::unique_lock<std::shared_mutex> wlk(rw_mtx_);
        table_[domain] = std::move(ip);
    }

private:
    std::map<std::string, std::string> table_;
    mutable std::shared_mutex rw_mtx_; // 声明为 mutable，使 const 读函数也能加读锁
};

int main() {
    DnsCache cache;
    cache.update("pay.demo.com", "10.0.0.1");
    std::atomic<int> v1_hits{0}, v2_hits{0};
    {
        std::vector<std::jthread> readers;
        for (int t = 0; t < 4; ++t) {
            readers.emplace_back([&] {
                for (int i = 0; i < 10000; ++i) {
                    std::string ip = cache.resolve("pay.demo.com");
                    if (ip == "10.0.0.1") v1_hits.fetch_add(1, std::memory_order_relaxed);
                    else if (ip == "10.0.0.2") v2_hits.fetch_add(1, std::memory_order_relaxed);
                    else std::abort(); // 若发生读写数据撕裂则立刻报错
                }
            });
        }
        std::jthread writer([&] { cache.update("pay.demo.com", "10.0.0.2"); });
    } // 自动 join
    std::cout << "[DnsCache] 40,000 次并发读零撕裂完成！\n"
              << "  旧版 IP (10.0.0.1) 次数 = " << v1_hits.load()
              << ", 新版 IP (10.0.0.2) 次数 = " << v2_hits.load()
              << "\n  合法读取总计 = " << (v1_hits.load() + v2_hits.load()) << " (预期=40000)\n";
    return 0;
}
```

#### 步骤 2：编译并运行实验 2

```bash
g++ -std=c++20 -O2 -Wall -Wextra -pthread exp2_dns_rwlock.cpp -o exp2 && ./exp2
```

- **预期输出与关键字段解读**：

```text
[DnsCache] 40,000 次并发读零撕裂完成！
  旧版 IP (10.0.0.1) 次数 = 6412, 新版 IP (10.0.0.2) 次数 = 33588
  合法读取总计 = 40000 (预期=40000)
```

- **输出解读**：在写线程热更新 `std::map` 期间，4 个并发读线程执行的 40,000 次查询每次拿到的都是完整合法的旧 IP 或新 IP，总和恒为 `40000`，零内存撕裂。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：在持有 `shared_lock` 读锁期间，直接申请 `unique_lock` 写锁（读锁原地升级必死锁！）

- **原因**：`std::unique_lock` 写锁必须等待所有 `shared_lock` 读者全部归零退出；若当前线程不释放手里的 `shared_lock` 就原地申请 `unique_lock`，写锁等读锁释放、当前线程又卡在申请写锁上，100% 当场自死锁！必须**先离开作用域释放读锁，再加写锁并做二次检查（Double Check）**：

```diff
  std::string get_or_load(const std::string& key) {
      {
          std::shared_lock<std::shared_mutex> rlk(rw_mtx_);
          if (auto it = cache_.find(key); it != cache_.end()) return it->second;
-         std::unique_lock<std::shared_mutex> wlk(rw_mtx_); // ❌ 持读锁原地升写锁 -> 100% 自死锁！
      } // ✅ 第 1 步：先走出花括号释放读锁 rlk
+     std::unique_lock<std::shared_mutex> wlk(rw_mtx_);     // ✅ 第 2 步：加独占写锁
+     if (auto it = cache_.find(key); it != cache_.end()) return it->second; // ✅ 第 3 步：二次检查
      return cache_[key] = query_database(key);
  }
```

### 4.2 踩坑 2：加了 `shared_lock` 读锁，却把容器内部元素的引用 `const std::string&` 返回到锁外（引用逃逸 UAF）

- **原因**：函数返回的那一刻 `std::shared_lock` 就已经析构释放了读锁！外部拿着返回的 `const std::string&` 读取时，写线程随时可能抢到写锁修改或删除该节点，导致悬空引用（UAF）。

```diff
- const std::string& resolve_bad(const std::string& d) const {
-     std::shared_lock rlk(rw_mtx_); return table_.at(d); // ❌ 解锁后引用逃逸 UAF！
- }
+ std::string resolve_good(const std::string& d) const {
+     std::shared_lock rlk(rw_mtx_);
+     auto it = table_.find(d); return (it != table_.end()) ? it->second : std::string{}; // ✅ 锁内按值拷贝返回
+ }
```

### 4.3 踩坑 3：把 `std::once_flag` 定义成函数内的普通局部变量

- **原因**：若在函数内写普通局部变量 `std::once_flag flag;`，每次函数调用都会在栈上创建全新的未触发 `flag`，导致每个线程都执行一遍初始化！`std::once_flag` **必须是类的非静态成员变量或全局 `static` 变量**。

---

## 五、自测与面试追问

1. **手撕 DCLP 漏洞**：请向面试官完整复述 `instance = new Singleton();` 在传统双检锁（DCLP）中为什么会导致其他线程崩溃？C++11 之后实现全局单例最推荐怎么写？
2. **读写锁反直觉性能追问**：既然 `std::shared_mutex` 允许多个读线程并发进入，为什么在一个“每秒读取 1000 万次单个 `int64_t` 计数器、每秒写入 1 次”的场景下，用 `std::shared_mutex` 反而比普通 `std::mutex` 或 `std::atomic` 慢得多？
3. **写者饥饿（Writer Starvation）追问**：如果使用读写锁时，源源不断有读线程进入，写线程会不会永远抢不到写锁而被饿死？现代 C++ 标准库是怎么处理的？

> [!tip]- 💡 点击查看解析
> 1. **传统 DCLP 崩溃根因与 C++11 最优解**：
>    - **崩溃根因**：`instance = new Singleton();` 分为 ① `operator new` 分配内存、② 调用 `Singleton()` 构造函数、③ 将地址赋给 `instance`。编译器与弱内存序 CPU 允许重排为 **① $\rightarrow$ ③ $\rightarrow$ ②**。当线程 A 刚执行完 ③（`instance` 已非空）还没执行 ② 时，线程 B 在外层无锁判断 `instance != nullptr` 直接拿走半成品对象指针调用成员函数，当场引发未定义行为崩溃。
>    - **C++11 最优解**：直接利用 **Magic Statics**（在 `get_instance()` 内声明 `static Singleton instance; return instance;`），底层通过 `__cxa_guard` 与 Acquire-Release 内存屏障保证 100% 线程安全且只构造一次。
> 2. **为什么极短临界区下 `shared_mutex` 反而慢**：
>    - 每个读线程调用 `lock_shared()` 和 `unlock_shared()` 时，都必须对锁内部的**活跃读者计数器（`reader_count`）执行原子读-改-写（Atomic RMW）**。当临界区本身极短（只读 1 个 `int64_t`）时，多核同时高频修改 `reader_count` 会导致该 64B 缓存行在各核 L1 Cache 之间高频失效同步（**Cache Line 乒乓**），跨核总线开销远超读操作本身。
> 3. **写者饥饿与读写锁公平策略**：
>    - 若采用纯粹的“读者优先”（只要 `reader_count > 0` 就放行新读者），持续高并发读会导致写线程陷入**写者饥饿**。现代标准库 `std::shared_mutex` 内部设有**写者等待标志位（Writer Pending Bit）**：一旦有写线程排队，立刻阻塞后续新到达的读线程插队，只需等锁内原有老读者退出即可让写线程拿到独占锁。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] `std::shared_mutex` 和 `std::shared_lock` 是如何配合实现“读共享 写独占”的？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`std::shared_mutex`（`<shared_mutex>`，C++17）本身提供共享模式与独占模式两组接口；读线程用 `std::shared_lock`（C++14）加共享锁可并行读，写线程用 `std::unique_lock` 或 `std::lock_guard` 加独占锁保证排他写。
> - **原理解释**：同一时刻，读写锁只允许“多个读者同时进入”或“单个写者独占进入”，绝不允许读写同时进行或写写同时进行。典型场景是读远多于写、且单次读操作本身有一定耗时（如查询带哈希查找与拷贝的配置快照或内存索引）。在 Linux 下，glibc 的 `std::shared_mutex` 底层通常基于 `pthread_rwlock_t` 实现，Windows 下通常基于 SRWLock（Slim Reader/Writer Lock）实现。
> - **常见误区**：在读线程里只拿到共享锁后，顺手修改了非 `mutable` 或受保护的共享缓存字段（例如 LRU 的访问链表）；并发读下同时修改共享容器就是典型数据竞争。

### 2. [基础必答] `std::call_once` 和 `std::once_flag` 能保证什么？如果回调抛异常了会怎样？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`std::call_once`（`<mutex>`，C++11）保证关联同一 `std::once_flag` 的可调用对象在多线程下**仅成功执行一次**；如果回调抛出异常，这次调用视为未完成，后续等待或新来的线程会重新尝试执行。
> - **原理解释**：当多个线程同时到达 `std::call_once(flag, fn)` 时，只有一个线程获准执行 `fn`，其他线程会阻塞等待它结束；只有当 `fn` 正常返回后，`flag` 才标记为完成并建立同步关系，保证后续所有线程都能安全看到 `fn` 写入的状态。若 `fn` 抛异常，异常会传回当前执行线程，而 `flag` 保持未完成状态，避免一次瞬时失败把初始化永久卡死。
> - **常见误区**：把 `std::once_flag` 写成函数里的普通局部变量（每次调用都新建一个）；那样每个线程都有自己的标志，完全起不到“只执行一次”的作用，必须是共享的静态或成员对象。

### 3. [机制追问] C++11 之后，函数内的 `static` 局部变量（Meyers Singleton）为什么天然线程安全？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：C++11 标准强制要求（Magic Statics）：如果多个线程同时首次到达同一个局部静态变量的初始化语句，必须只有一个线程执行初始化，其他线程阻塞等待初始化完成。
> - **原理解释**：编译器（如 GCC Clang）在底层会自动为局部静态变量生成隐藏的保护标志和加锁逻辑（在 Linux Itanium C++ ABI 下常见为 `__cxa_guard_acquire` `__cxa_guard_release`）。如果初始化抛出了异常，这次初始化视为未发生，下一次调用会重试。因此现代 C++ 中实现惰性单例最简洁安全的方式就是函数内返回 `static Singleton instance;` 的引用。
> - **常见误区**：以为 `static` 局部变量保证线程安全就等于“单例对象的所有成员函数也线程安全”；标准只保证**构造初始化**那一次线程安全，之后多线程并发读写该对象的成员仍需要自己加锁或使用原子操作。

### 4. [易混辨析] `std::shared_timed_mutex`（C++14）与 `std::shared_mutex`（C++17）有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：二者都在 `<shared_mutex>` 中；`shared_timed_mutex` 多支持带超时参数的 `try_lock_for` `try_lock_shared_until` 等接口，但可能带来额外实现开销，不需要超时时优先用 `shared_mutex`。
> - **原理解释**：历史顺序上是 C++14 先引入了 `std::shared_lock` 和 `std::shared_timed_mutex`，C++17 才补上不带超时能力的 `std::shared_mutex`。如果不涉及定时等待，`shared_mutex` 可以直接映射到操作系统更轻量的原生读写锁原语（例如 Windows 上的 `SRWLOCK`），内存占用和开销更小。
> - **常见误区**：在项目明确编译标准为 `-std=c++14` 时误用 `std::shared_mutex`，导致编译报错“no type named shared_mutex in namespace std”。

### 5. [机制追问] 读写锁支持“把已经持有的读锁直接升级成写锁”吗？直接这么做会怎样？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：C++ 标准库的 `std::shared_mutex` **不支持**原子性的锁升级；如果线程持有 `shared_lock` 后直接再去请求同一把锁的 `unique_lock`，会立即自锁死锁。
> - **原理解释**：试想两个线程同时持有读锁并都尝试原地升级为写锁，双方都会互相等待对方先释放读锁，形成典型死锁。标准的安全做法是先 `unlock()` 释放读锁，再重新加独占写锁，并且在拿到写锁后**必须重新检查条件**（因为释放读锁到拿到写锁的窗口里，别的线程可能已经改过状态了）。
> - **常见误区**：先释放读锁再加写锁后直接复用刚才读到的旧指针或旧查询结果去修改，忽略了锁空窗期数据已被其他线程改写。

## 六、本课通关打卡

- [ ] 能脱口而出 `instance = new Singleton()` 的三步拆解（分配 $\rightarrow$ 构造 $\rightarrow$ 赋值）以及重排为 ① $\rightarrow$ ③ $\rightarrow$ ② 导致半初始化对象崩溃的全过程
- [ ] 已在 `~/cs-lab/con-03` 独立编译运行 `exp1_call_once.cpp` 与 `exp2_dns_rwlock.cpp`，验证了 `call_once` 异常接力重试与 `shared_mutex` 读写保护
- [ ] 能清晰区分局部 `static`（全局唯一）与 `std::call_once`（实例成员级）的适用场景，并牢记“读锁绝不原地升写锁、读接口绝不返回内部引用”

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]]
- **下一课**：[[CON-04_condition_variable防虚假唤醒与阻塞队列]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

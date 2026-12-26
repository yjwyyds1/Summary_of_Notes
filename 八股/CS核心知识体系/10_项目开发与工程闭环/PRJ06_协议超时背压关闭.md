# PRJ06：输入有边界，等待有期限，关闭有顺序

## 先把词说清楚

**协议**规定双方怎样解释字节和状态。**分帧**从连续字节中辨认一条条消息。**超时**表示等待超过预算，不能单独证明对方没执行。**deadline**是绝对截止时刻，多个阶段可共享同一预算。**背压**在下游处理不过来时限制上游继续积压。**关闭（close）**改变接收任务的状态。**排空（draining）**让已经接受的任务继续被取走。**join**等待线程结束，**取消**则要求任务协作停止，几者不是同义词。

本课有两个可运行部分：CLI按行读取协议，独立有界队列与最小worker验证关闭。它们没有连接成TCP服务，也没有给Store增加并发安全保证。

## 场景：一条坏输入不能污染下一条，停止时不能丢已接受任务

第一位调用者提交一万字符的坏命令，然后提交合法GET。若读取代码在达到512字节时直接停止而不消耗剩余行，后半段可能被当成新命令；若先无界读取整行再检查，则长度限制没有控制分配。

第二位调用者在生产者已经堵在满队列时请求停止。若close只唤醒消费者，生产者可能继续等待；若close直接清空队列，之前返回成功的任务又被悄悄丢弃。这些都是成功演示不会发现的生命周期问题。

## 输入契约：先解决字节歧义

CLI一次处理一行，允许LF或CRLF，EOF前没有换行的最后一条也处理。空行是INVALID。读取器最多保存513字节，以识别末尾CR及512字节上限；超长部分继续消耗到换行而不保存。核心parse只接收去掉行结束符后的文本，拒绝其中的控制字符。

SET严格4字段，GET/DELETE严格3字段；必须单个ASCII空格分隔，前后空格、重复空格、tab、未知操作及多余字段都拒绝。不接受“尽量帮你猜”的宽松解析，因为不同调用方一旦猜出不同含义，重试载荷比较就失去稳定基础。

输出是四个tab分隔字段：`id、code、value或-、replayed=0或1`。key/value不含tab和换行，因此不需要额外转义。若未来支持任意二进制或中文值，就需要重新约定编码、字节长度和分隔转义；不要直接去掉校验后继续沿用旧协议。

## 如果以后接TCP，需要新增什么

TCP提供按序字节流，不提供应用消息边界。你一次send两条命令，对方一次recv可能只拿到半条，也可能拿到两条半。以下仅为字节流设计推演，本工程没有执行socket代码：

```text
发送端逻辑消息：a SET k v\n  b GET k\n
可能的接收块："a SE" | "T k v\nb G" | "ET k\n"
接收缓冲：追加字节 -> 提取完整帧 -> 保留未完成尾部
```

网络适配器还需要处理短写、发送缓冲、连接内输入上限、半关闭、断连后未决请求和认证边界。即使沿用行协议，超长帧也要决定“丢到下一分隔符”还是关闭连接。本CLI选择前者，不能推定所有网络协议都应如此。

## 队列：把无限积压变成明确结果

打开[完整有界队列](实验工程/include/bounded_queue.md)。容量为正数；`push_until`与`pop_until`返回ok、timeout或closed。三个不变量是：元素数不超过容量、closed从false单向变为true、取出顺序为FIFO。

| 状态 | push | pop |
| --- | --- | --- |
| 开放且未满／有数据 | 接受 | 返回元素 |
| 开放且满／为空 | 等待到条件改变或deadline | 等待到条件改变或deadline |
| 已关闭且还有数据 | 一律拒绝 | 继续排空 |
| 已关闭且已排空 | 一律拒绝 | 返回closed |

push条件是 `closed || size < capacity`；pop条件是 `closed || !empty`。每次从等待中返回后仍按状态判断，因为通知不是状态本身，且存在虚假唤醒。close在锁内写closed，再通知两类等待者。即使close先发生，后来的等待者也会通过谓词看到closed，不依赖“记住一次通知”。

push成功的线性化点在锁内入队，close在锁内改变closed。谁先拿锁决定该任务是否被接受；不能要求与close并发的所有push都算成功或都算失败，但每次结果必须与是否进入排空集合一致。

## 超时的三个边界

第一，使用steady_clock的绝对deadline，避免系统时间校正影响相对等待。若在“连接—排队—处理”每个阶段重新分配完整1秒，总预算就可能变成3秒；应从请求开始确定统一deadline，在各阶段计算剩余时间。

第二，等待函数并不是硬实时定时器：线程调度、重新拿锁都可能带来额外延迟。若调用时条件已经满足，即使deadline已经过去，本实现仍可以立即成功；这也是测试用Clock::now()操作就绪队列能够成功的原因。它表达的是“条件等待预算”，不是严格拒绝所有过期业务。

第三，push按值接收T。调用方若传入move后的对象，即使timeout或closed，该对象也已交给函数并最终析构；不能再从原unique_ptr取任务重试。接口如果要保留失败任务，需要返回未接收对象或改用另一种所有权协议，不能只修改返回码。

队列要求T的移动构造不抛异常，避免pop已经移出一部分对象却无法形成返回值。底层分配仍可能失败，push会传播异常并让其他生产者有机会使用未占用的槽位；它不是“永不失败”的队列。

## worker关闭：按依赖的逆序回收

生命周期顺序是：创建队列→接受任务→启动消费者→close拒绝新任务→消费者排空后看到closed→join→析构队列。queue本身不会替拥有者管理线程，不能在还有线程访问时析构mutex和condition_variable。

测试里的worker只对整数求和，不执行网络、文件或任意回调。真实任务如果无限阻塞，close不能强制打断它，join也可能一直等。要做可控服务关闭，任务本身需要deadline、协作取消和可中断I/O；C++17不能直接套用原主线中C++20的jthread/stop_token。

不要detach逃避回收：被分离线程仍可能访问已析构队列。也不要用“队列为空”作为worker都结束的证明，因为有任务可能已出队但仍在执行。

> [!tip] 最低通关与单步预测：空队列先关闭
> - **最低通关**：能分别推演出“已预填 `[1, 2]` 再关闭”和“空队列直接关闭”的总和，并指出最后一次出队与加法计算之间的同步间隔（必须等 `join()` 后再读统计结果）。多个工作线程调度可暂缓。
> - **预测**：改成空队列，主线程先调用 `close()`，工作线程随后才第一次调用 `pop()`。它会因为错过通知而永远等下去吗？
>
> > [!question]- 把 `closed_` 代入谓词检查
> > 不会。即使通知已发完，`closed_` 仍为 `true`，`pop()` 谓词直接成立并返回 `std::nullopt`，`count` 与 `sum` 都是 `0`。通知只负责叫醒**已经睡下**的线程，状态标志才是事实来源。

## 本章用到的头文件、库接口与命令参数

> [!note] 通用容器、互斥锁与线程基础见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]，编译与测试命令见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### 条件变量关闭契约与 `std::exception_ptr`

- `std::mutex` `std::lock_guard` `std::unique_lock`（`<mutex>` C++11）：`unique_lock` 支持在 `notify_one()` `notify_all()` 前提前 `unlock()` 减少锁护送，并可传给条件变量。
- `std::condition_variable`（`<condition_variable>` C++11）：带谓词 `wait(lock, pred)` 免疫虚假唤醒；**`close()` 必须对 `not_full_` 和 `not_empty_` 都调用 `notify_all()`**。超时版用 `wait_until(lock, deadline, pred)` 配合 `std::chrono::steady_clock`。
- `std::exception_ptr` `std::current_exception()` `std::rethrow_exception()`（`<exception>` C++11）：把子线程捕获的异常运送到主线程 `join()` 后重抛，避免逃出线程入口触发 `std::terminate()`。
- `std::deque<int>` `std::optional<int>` `std::thread`：FIFO 缓冲在 `pop()` 时先检查数据再看 `closed_` 以免丢掉已接受任务；返回 `std::nullopt` 区分“已关闭无任务”与“正常取出 `0`”；本课示例限定 **C++17**，析构前必须先 `close()` 再 `join()`。

### 本章测试与编译命令

```bash
ctest --test-dir "$build" -R 'queue.' --repeat until-fail:20 --output-on-failure
g++ -std=c++17 -pthread queue_close.cpp -o queue_close
```

- `--repeat until-fail:20`：连续重复匹配 `queue.` 的并发测试最多 20 次，首次失败即停止并打印输出。重复通过**不等于**无数据竞争证明（未开 TSan）。
- `-pthread`：Linux 下单独编译多线程文件必须加上以链接 POSIX 线程库（CMake 下对应 `Threads::Threads`）。

---

## 动手步骤

1. 执行queue.basic，手画开放、关闭未排空、关闭已排空三个状态及转换。
2. 阅读wakeups用例，标出promise、观察等待、close、检查ready四个阶段。分别解释push和pop为什么都需要通知。
3. 执行queue.worker，核对三个任务的count与sum，并检查close之后的新push返回closed。
4. 运行下面的有限重复检查。`until-fail:20`会在失败时停止；它有助于暴露时序问题，仍不是无竞争证明。

```powershell
$ctest = 'D:/CLion/bin/cmake/win/x64/bin/ctest.exe'
$build = '填入 BUILD_DIR'
& $ctest --test-dir $build -R 'queue.' --repeat until-fail:20 --output-on-failure
```

5. 运行cli.integration的长行场景，确认下一条合法命令仍被完整执行。把分帧与语法解析在图中分成两层。
6. 写一张未来网络版停机表：停止接收新连接、停止新请求入队、等待已接受任务、刷新响应、回收连接、join线程；为每步填写超时后的处置，明确何时允许放弃任务。

## 验收

push与pop等待者均可被close唤醒；两次close安全；已接受元素按FIFO排空；之后pop返回closed；新push被拒绝；空 满等待有有限超时。你能解释队列close、网络shutdown、业务取消各自控制的对象。

当前CLI的stdin等待**没有**应用层读取deadline：交互用户一直不输入就会一直等待。本工程的有限超时覆盖队列等待和测试子进程，不应宣称整个CLI已实现请求级超时。

## 常见错误及修正

- 用if检查谓词再无条件wait：条件可能变化，且可能虚假唤醒。使用谓词版本等待。
- close只notify_one：多位等待者可能留在睡眠中，两类条件变量都应notify_all。
- pop先检查closed直接退出：会跳过已接受任务。先看是否有数据，再决定是否排空结束。
- timeout后断言任务没执行：跨边界时响应可能丢失，必须用请求ID与明确提交点处理不确定性。
- 为加速给Store套多个worker：线程安全需要覆盖完整apply，不是有线程安全队列就自动得到。
- 声称close能终止任意任务：它只改变队列状态；任务执行和I/O取消是另外的协议。

## 官方原始资料与阅读任务

2026-11-28实际联网核对：

- [RFC9293 §2.2及§3.6 Closing a Connection](https://www.rfc-editor.org/rfc/rfc9293.html)：核对TCP字节流与关闭机制；本课网络部分仅为设计迁移说明。
- [WG21 C++17 N4659](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2017/n4659.pdf)：查阅 `[thread.condition.condvar]`、`[thread.thread.destr]`、`[time.clock.steady]`，核对等待、线程析构与单调时钟。
- [C++ Core Guidelines CP.42、CP.50](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines)：对照条件等待与受保护状态；指出本队列的mutex保护了哪些成员。

---

## 巩固自测与动手改写

> [!note] 本节说明
> 以下 6 道检查题与 1 道真线程队列关闭 异常回收练习用于检验 `CommitGate` 顺序、双条件变量唤醒、`std::exception_ptr` 与 `join()` 同步边界（C++17 教学示例；共享 CLI 仍为单线程串行内存调用 `Store`，未接入该队列）。打分口径：`0`＝不会，`1`＝需答案，`2`＝主结论正确但漏边界，`3`＝能解释并完成变式。

### Q01 · 巩固

> [!question] 检查 1/6
> `Store` 为什么同时复制 `data` 和 `history`，再调用 `CommitGate`？

> [!tip]- 回答后核对
> 业务状态与首次结果记录要一起准备，`gate` 拒绝后两者都不能变化。若只复制数据或提前写历史，会造成重试重复执行或跳过未执行请求；该机制仅在单线程内成立。

- [ ] 能独立回答，并说明适用边界。

### Q02 · 新学

> [!question] 检查 2/6
> 共享工程的 CLI 是否已经把 `Store` 放进队列工作线程？

> [!tip]- 回答后核对
> 没有。CLI 串行调用 `Store`，`bounded_queue` 是独立并发实验。若接入多线程还需核心串行化和结果关联；`queue.worker` 测试通过不是网络线程池已实现的证据。

- [ ] 能独立回答，并说明适用边界。

### Q03 · 巩固

> [!question] 检查 3/6
> `close()` 为什么要唤醒 `not_full` 和 `not_empty` 两类等待者？

> [!tip]- 回答后核对
> 满队列生产者需要发现 `closed` 并停止接单，空队列消费者需要发现 `closed` 并退出。只通知一类可能留下另一类等待者永久挂死；醒后还要在同一 `mutex` 下重新检查谓词。

- [ ] 能独立回答，并说明适用边界。

### Q04 · 复习

> [!question] 检查 4/6
> 下方练习中 `count` 和 `sum` 不是 `std::atomic`，为什么仍能安全读取？

> [!tip]- 回答后核对
> 只有 `worker` 修改，`main` 在 `worker.join()` 之后才读取，线程完成与 `join` 返回提供同步（happens-before），没有并发读写。若 `main` 在线程仍运行时轮询它们，就需要另行同步，不能套用本例结论。

- [ ] 能独立回答，并说明适用边界。

### Q05 · 新学

> [!question] 检查 5/6
> 线程内异常为什么先保存 `std::exception_ptr` 再 `join()` 后重抛？

> [!tip]- 回答后核对
> 异常直接逃出 `std::thread` 入口会调用 `std::terminate()`。捕获后由主线程 `join` 建立同步，再重抛给正常错误处理；线程使用的队列和结果对象必须活到 `join` 之后。

- [ ] 能独立回答，并说明适用边界。

### Q06 · 巩固

> [!question] 检查 6/6
> `pop()` 返回 `closed` 能否自动证明整个服务都没有在途业务？

> [!tip]- 回答后核对
> 不能，它只说明该队列已关闭且没有待取元素；其他线程可能已取走元素但仍在处理。需要 `join` 全部 worker 或单独跟踪在执行数，才满足更强的服务关闭承诺。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手改写练习

> [!question] 改写任务
> 将下方程序（C++17 教学示例，编译加 `-pthread`）改为“启动空队列消费者后立即关闭”（删除两次预填 `push(1)` 和 `push(2)`），检查 `count == 0`、`sum == 0` 且线程正常退出；再对照[实验工程](实验工程/README.md)的 `queue.basic`、`queue.wakeups`、`queue.worker`，写出它们各自覆盖的关闭边界。

```cpp
// queue_close.cpp (C++17 教学示例：真线程阻塞队列关闭与异常回收)
#include <condition_variable>
#include <cstddef>
#include <deque>
#include <exception>
#include <iostream>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <thread>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
class Queue {
public:
    explicit Queue(std::size_t cap) : cap_(cap) {
        if (cap == 0) throw std::invalid_argument("容量必须非零");
    }
    bool push(int value) {
        std::unique_lock<std::mutex> lock(mutex_);
        not_full_.wait(lock, [&] { return closed_ || items_.size() < cap_; });
        if (closed_) return false;
        items_.push_back(value);
        lock.unlock();
        not_empty_.notify_one();
        return true;
    }
    std::optional<int> pop() {
        std::unique_lock<std::mutex> lock(mutex_);
        not_empty_.wait(lock, [&] { return closed_ || !items_.empty(); });
        if (items_.empty()) return std::nullopt;  // 空且关闭才退出
        const int value = items_.front();
        items_.pop_front();
        lock.unlock();
        not_full_.notify_one();
        return value;
    }
    void close() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            closed_ = true;
        }
        not_full_.notify_all();
        not_empty_.notify_all();
    }
private:
    const std::size_t cap_;
    std::deque<int> items_;
    std::mutex mutex_;
    std::condition_variable not_full_, not_empty_;
    bool closed_ = false;
};

int main() {
    try {
        Queue queue(2);
        require(queue.push(1) && queue.push(2), "准备入队失败");
        int count = 0, sum = 0;  // 消费者独写；主线程在 join 后读取
        std::exception_ptr worker_error;
        std::thread worker([&] {
            try {
                while (auto value = queue.pop()) {
                    ++count;
                    sum += *value;
                }
            } catch (...) {
                worker_error = std::current_exception();
            }
        });
        queue.close();
        worker.join();
        if (worker_error) std::rethrow_exception(worker_error);
        require(count == 2 && sum == 3, "已接纳任务没有排空");
        require(!queue.push(3) && !queue.pop(), "关闭后仍接单或有残留");
        std::cout << "drained=2 sum=3 joined=1 closed_push=rejected\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

> [!hint]- 卡住时先看提示
> 思路：构造“空队列消费者先启动 → 主线程立即 `close()` → `join()`”的场景，不靠 `sleep`；确认 `count == 0`、`sum == 0` 且进程干净退出，并对比共享测试分别锁死了哪种边界。

> [!tip]- 参考方法与验收
> 删除两次预填入队，其余仍先 `close()` 再 `join()`，最后检查 `0` 和 `0` 及 `!queue.push(3) && !queue.pop()`。注意该用例允许 `close()` 早于 `wait()`，不能声称证明真实阻塞唤醒。共享 `queue.basic` 覆盖容量与排空，`queue.wakeups` 覆盖两类等待者及 deadline，`queue.worker` 覆盖消费已接纳项并 `join`。

### 轻量自测打分表

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| Q01 |  |  |  |
| Q02 |  |  |  |
| Q03 |  |  |  |
| Q04 |  |  |  |
| Q05 |  |  |  |
| Q06 |  |  |  |
| EX |  |  |  |

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] TCP 是面向字节流的协议，什么是所谓的“粘包 拆包”问题？协议层怎么解决？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：TCP 只保证字节顺序不保证消息边界，发送端 `write` 两次，接收端可能一次读到两条连在一起（粘包），也可能只读到半条（拆包）；解决办法是在应用层明确**消息分帧（Framing）**。
> - **原理解释**：常见分帧方案有三种：① **定长消息**（简单但浪费带宽）；② **分隔符**（如按 `\n` 切分文本行，需转义正文里的分隔符）；③ **长度前缀（Length-Prefixed）**（先发 4 字节网络大端序长度，再发精确字节数的载荷，二进制协议首选）。解析器必须用缓冲区累积字节，直到凑齐完整一帧才回调业务处理。
> - **常见误区**：以为只要一次 `send(100)`，对端一次 `recv()` 就一定不多不少收到 100 字节。

### 2. [基础必答] 后端服务为什么必须设计“背压（Backpressure）”机制？无界队列有什么危害？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：当生产速度持续高于消费速度时，**无界队列会不断吞噬内存直至进程 OOM 崩溃**；**背压**通过**有界队列 + 明确饱和策略**（阻塞生产者、快速拒绝返回 `BUSY` 或限流）把压力合理传回上游，保住服务存活。
> - **原理解释**：在过载状态下，宁可立即拒绝一部分超额请求、让其余已接受的请求在合理延迟内完成，也不能无条件全盘收下导致所有请求全部超时甚至整机宕机。常见入口配合手段还有令牌桶 漏桶限流。
> - **常见误区**：以为“把内存队列容量调到 100 万就更抗压”。实际上大队列只会把内存打爆时间延后，并让每个排队请求都卡在超时线之外（排队延迟飙升变成无效工作）。

### 3. [机制追问] 分布式或 RPC 调用中为什么必须设置超时（Timeout）？超时怎么避免下游雪崩？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：没有超时的调用会在下游卡死时**永久占用调用方的线程、连接和内存**，导致故障沿调用链向上游传染引发**雪崩**；配合**截止时间（Deadline）传递**才能及时放弃已无意义的过期请求。
> - **原理解释**：假设网关总超时是 500ms，A 服务耗时 300ms 后才调用 B 服务，此时 B 的剩余有效预算只剩 **200ms**。如果 B 依然按自己默认的 500ms 去查数据库，就算 B 算完了网关早已断开，白白浪费算力。把绝对 `Deadline` 沿调用链传递，并在超时后结合**有限重试 + 指数退避 + 抖动**（Jitter），才能既稳妥又防止重试风暴。
> - **常见误区**：收到超时就立刻在 `while` 循环里无限死重试，结果瞬间把本来只是轻微变慢的下游彻底打死。

### 4. [基础必答] 什么是服务的“优雅停机（Graceful Shutdown）”？标准步骤有哪些？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：优雅停机指进程收到终止信号（如 `SIGTERM` `SIGINT`）后，做到**“不接新请求、排空已接受的在途请求、按依赖逆序释放资源、在截止时间内安全退出”**，实现发版滚动重启零丢请求。
> - **原理解释**：标准顺序通常为：① 捕获退出信号（只置原子标志位或唤醒管道，不在信号处理器里做复杂操作）；② 从负载均衡 注册中心摘流量并停止 `accept` 新连接；③ 关闭任务队列入口，唤醒等待线程并等待工作线程处理完已入队任务（带最长等待兜底超时，如 30 秒，超时后强退防止卡死）；④ `join()` 所有线程并释放数据库连接、刷盘日志；⑤ 正常退出返回 `0`。
> - **常见误区**：直接 `kill -9`（`SIGKILL` 无法被捕获）或主线程收到信号直接 `exit()` 销毁全局对象，导致正在执行的工作线程访问已析构的队列或半截文件。

### 5. [易混辨析] 使用 `std::condition_variable`（`<condition_variable>`）等待队列有数据时，为什么一定要在 `while` 循环或带谓词的 `wait` 里判断条件，而不能用 `if`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：为了防范**虚假唤醒（Spurious Wakeup）**和**多线程抢占**——线程被唤醒重新拿到锁时，条件可能已经不再成立。
> - **原理解释**：操作系统允许 `wait()` 在没有任何 `notify` 的情况下偶发返回（虚假唤醒）；此外即使真的收到 `notify_all()`，两个消费者竞争同一份数据时，先抢到锁的线程已经把元素取走了，后抢到锁的线程必须重新检查 `!queue.empty() || closed`。在 C++ 里直接写 `cv.wait(lock, [&]{ return !q.empty() || closed; });` 底层就是等价的 `while` 循环。
> - **常见误区**：写 `if (q.empty()) cv.wait(lock);`，被虚假唤醒或被其他线程抢空后直接调 `q.front()` `q.pop()` 导致未定义行为崩溃。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[PRJ05_依赖构建与CI]]
- **下一课**：[[PRJ07_SQL事务迁移与持久化边界]]
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]]
<!-- cs-navigation-end -->

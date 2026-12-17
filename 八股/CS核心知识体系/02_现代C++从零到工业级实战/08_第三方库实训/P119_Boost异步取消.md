# P119　Boost异步取消

<!-- roadmap135:begin -->
## P119

[返回 CPP-28 · 弱引用如何打断环，何时又会失去目标](<../04_智能指针与现代内存模型/CPP-28_weak_ptr破除循环引用与弱引用缓存.md>)　先完成语言主线，再按本节要求准备外部环境。

**Boost**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 主实验未完成依赖验证 · 第二实验已运行

> [!abstract] 本课定位
> 沿 Boost.Asio 的异步等待追踪对象寿命、取消竞争和关闭顺序。
>
> 对照主课的这个问题重新推导一遍。缓存命中后再取一次 lock 有什么问题？
>
> **按 PDF 编号浏览**　[P118 适配器错误边界](<P118_适配器错误边界.md>) ← 本课 → [P120 OpenCV像素所有权](<P120_OpenCV像素所有权.md>)

### 一、取消已经返回，为什么回调还会运行

一个会话启动超时计时器，收到正常响应后调用 cancel，随后立刻销毁会话。调试时发现超时回调仍被执行。

若回调捕获裸 this，此时再读成员就可能触碰已经结束寿命的对象。把等待时间改短可能让故障暂时消失，但没有说明处理器在什么时候失去对对象的访问权。

> [!summary] 核心结论
> 发起异步操作后执行结果经执行器派发，取消请求与完成可能竞争。捕获共享状态让数据活到处理器结束。定时器示例用长等待再立即取消，实际网络写还需要保证底层字节不被重新分配。

### 二、核心原理分步推演

#### 2.1　先把注册、完成和派发分开

async_wait 提交一项等待和对应处理器。发起调用返回时，处理器及其捕获的状态仍由异步操作相关对象管理。计时器到期或成功取消会使等待形成一个完成结果。随后需要有线程运行 io_context 来派发处理器。完成结果已经确定与用户代码已经执行之间可能有时间间隔。在只有一个驱动线程的示例里，调用 run 前就可以先排好取消完成，直到 run 时回调才有机会执行。

#### 2.2　逐个追踪三个变量的寿命

p 是调用方的强拥有者。按值捕获 p 会把拥有关系带入闭包，后续对局部 p 执行 reset 不会清空闭包中的副本。probe 是弱观察者，用于检查何时最后一个强拥有者离开。cancelled 按引用捕获，依赖当前 main 的栈帧一直存在。示例在返回前同步完成 run，因此该引用满足寿命条件。

若把注册过程抽到一个立即返回的辅助函数中，引用局部布尔量就会成为新的缺陷。不要靠观察某个瞬间恰好有两个引用来证明正确，库内部可以复制或移动处理器。

#### 2.3　取消与正常完成谁先发生

路径一，等待仍在挂起时取消成功，处理器通常收到 operation_aborted。路径二，到期结果已经形成并等待派发，此时 cancel 可能取消零项，回调仍按成功路径执行。

因此不能仅用 cancel 被调用过来推导业务请求已经失败。

若收到响应和触发超时会竞争完成同一请求，应把二者汇入同一个串行状态转换，只有第一个把 Pending 改为终态的路径允许通知上层。多线程运行事件循环时，还得明确使用同一 strand 或锁保护整个判断和提交。

#### 2.4　逐项对照与预期结果

| 观察时刻 | 强拥有关系或操作状态 | 合理断言 |
|---|---|---|
| 提交等待后 | 本地与处理器都能保活 | 弱探针可锁定 |
| 本地 reset 后 | 处理器仍持有数据 | 探针未过期 |
| 取消成功但未派发 | 完成结果已确定 | 不能提前断言回调已执行 |
| 处理器执行时 | 捕获对象存活 | 可安全读取7 |
| run 返回且没有额外副本 | 等待状态已清理 | 弱探针过期 |

### 三、动手实践

#### 执行图解

用 Boost.Asio 异步写入练习缓冲区寿命。发起函数返回时写入可能尚未完成，让回调持有底层数据，分别验证成功与取消路径的释放时机。


```mermaid
flowchart TD
    N0["创建定时器"]
    N0 --> N1["注册等待"]
    N1 --> N2["撤销操作"]
    N2 --> N3["事件循环派发取消"]
    N3 --> N4["释放状态"]
```

#### 完整实验

依赖与环境　Boost.Asio 与 Boost.System。Windows 还需 Winsock，使用匹配工具链的 Boost 包。

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <boost/asio.hpp>
#include <cassert>
#include <chrono>
#include <memory>
#include <utility>

int main() {
    // 取消也是一种完成结果，处理器持有状态直到事件循环处理完通知。
    boost::asio::io_context io;
    boost::asio::steady_timer timer(io, std::chrono::hours(1));

    auto p = std::make_shared<int>(7);
    std::weak_ptr<int> probe = p;
    bool cancelled = false;

    timer.async_wait([p, &cancelled](const boost::system::error_code &ec) {
        cancelled = (ec == boost::asio::error::operation_aborted && *p == 7);
    });

    // 先撤销本地强引用，再驱动取消处理器运行到结束。
    p.reset();
    timer.cancel();
    io.run();
    // 预期结果　收到取消状态且探针过期
    assert(cancelled && probe.expired());
}
```

**预期结果**　收到取消状态且探针过期。

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P119 LANGUAGES CXX)
find_package(Boost COMPONENTS system REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE Boost::system)
```

#### 第二实验　把取消与完成竞争压缩成两条确定的事件序列

不依赖线程调度，先验证业务状态机。两个处理器按不同顺序到达，只有第一个能把请求从等待改成终态。真实的多线程版本还需锁或同一串行执行环境保护整个 complete 操作。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <cassert>
#include <initializer_list>

enum class State { pending, reply, timeout };
struct Request {
    State state = State::pending;
    int delivered = 0;
    void complete(State outcome) {
        // 本例约定两个回调在同一条事件循环上串行进入。
        if (state != State::pending)
            return;
        state = outcome;
        ++delivered;
    }
};
int main() {
    for (auto first : {State::reply, State::timeout}) {
        Request r;
        r.complete(first);
        // 模拟另一项已经就绪，取消无法撤回的情况。
        r.complete(first == State::reply ? State::timeout : State::reply);
        assert(r.state == first && r.delivered == 1);
    }
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["观察时刻"]
    S --> A0["提交等待后"]
    A0 --> B0["弱探针可锁定"]
    S --> A1["本地 reset 后"]
    A1 --> B1["探针未过期"]
    S --> A2["取消成功但未派发"]
    A2 --> B2["不能提前断言回调已执行"]
    S --> A3["处理器执行时"]
    A3 --> B3["可安全读取7"]
    S --> A4["run 返回且没有额外副本"]
    A4 --> B4["弱探针过期"]
```

#### 为什么把 io.stop 放在 cancel 后面会使断言失败？

停止事件循环可能让已经就绪的处理器暂时得不到派发。

若程序要求在回调中完成资源登记或通知上层，首先停止接受新工作，然后取消挂起操作，继续驱动必要的完成处理，再等待工作线程结束。

若使用 work guard，还要安排何时释放它。关闭时要区分“准备放弃全部回调”和“必须排空回调”两种合同。

### 五、面试自测与追问

#### 面试自测

**为什么取消后回调仍需保持缓冲区有效？**

> [!answer]- 展开参考回答
> 发起异步操作后执行结果经执行器派发，取消请求与完成可能竞争。结合程序说明时，取消也是一种完成结果，处理器持有状态直到事件循环处理完通知。

**追问　异步写入时捕获 `shared_ptr<vector<T>>` 就足够了吗？**

> [!question]- 展开推理
> 它能延长 vector 对象寿命，但另一个写入者仍可能 push_back 触发扩容，先前提交的缓冲区地址随即失效。更保险的设计是提交一份独立、内容不再改变的拥有型缓冲区，在写完成之前不重用它，并规定谁在什么线程上更新发送队列。

### 六、实战练习与通关验收

#### 实战练习

改成零延迟并移除 cancel 调用，要求回调成功，分别记录两种路径的最终引用状态。

> [!tip]- 验收思路与错误定位
> 如果把共享指针从按值捕获改成引用捕获，回调使用的是后来被 reset 的同一变量。仅通过检查引用是否为空演示这一差异，切勿继续解引用。另测 io.run 前后弱指针的状态。

#### 综合任务

把等待扩展为正常完成、提前取消、到期后再取消三组实验。记录 cancel 返回的取消数量、处理器调用次数、错误码、回调内的数据和 run 后的弱探针。对竞争场景允许不同先后顺序，但要求每项等待至多提交一次业务结果。

- [ ] 能用自己的例子讲清“先把注册、完成和派发分开”。
- [ ] 能结合实验回答“为什么把 io.stop 放在 cancel 后面会使断言失败？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　当前环境未完成主实验的编译运行。第二实验只验证文中列出的独立行为。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


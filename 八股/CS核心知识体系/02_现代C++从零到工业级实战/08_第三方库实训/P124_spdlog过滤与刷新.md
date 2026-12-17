# P124　spdlog过滤与刷新

<!-- roadmap135:begin -->
## P124

[返回 CPP-39 · 给回放记录时间并定位输入文件](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-39_chrono双时钟体系与std_filesystem.md>)　先完成语言主线，再按本节要求准备外部环境。

**spdlog**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 两份程序均已运行

> [!abstract] 本课定位
> 分解 spdlog 的日志级别、格式化、输出端与刷新顺序。
>
> 对照主课的这个问题重新推导一遍。高分辨率时钟一定适合计时吗？
>
> **按 PDF 编号浏览**　[P123 Protobuf二进制往返](<P123_Protobuf二进制往返.md>) ← 本课 → [P125 gRPC截止时间](<P125_gRPC截止时间.md>)

### 一、同一条消息为什么写进文件却没出现在控制台

程序同时记录控制台和文件日志。文件希望保留 info 及以上事件，控制台只显示 error。某天你把文件输出端调到 debug，却仍然看不到诊断内容。先选择一条有固定编号的测试消息，沿着从调用点到输出流的每一道条件逐个判断，比一遍遍修改全局级别更容易定位。

> [!summary] 核心结论
> 消息先通过 logger 的过滤才有机会被 sink 接收。同步模式下输出发生在调用路径，异步模式还要考虑排队、溢出和退出时的刷新协议。

### 二、核心原理分步推演

#### 2.1　一条消息要通过哪些门槛

若使用可在编译期裁剪的日志宏，先确认这一调用是否仍在编译结果中。对示例中的成员函数调用，重点看 logger 和 sink 两层。常规路径中 logger 先判断是否记录，随后各个 sink 对同一条消息独立判断。

假设没有额外回溯等特殊设置，logger 拒绝的消息不会因为某个 sink 的阈值更低而重新出现。要允许不同输出端独立细分，logger 应放行所有需要送达任一输出端的级别。

#### 2.2　格式化内容和最终行格式是两步

log.error 中的占位符把数字 7 格式化为消息正文 id=7。输出端的 pattern 再决定时间、线程、级别和正文怎样排列。示例把 pattern 限定成 %v，便于在内存流中检查纯正文。单纯用 find 判断包含关系无法抓住重复输出，例如两个 sink 都指向同一流。要求精确条数时，应按行拆分并记录每个请求号出现的次数。

#### 2.3　生产者返回后还有哪些事没完成

本例使用同步 logger 与内存流，写入和检查处在同一条调用链中。

若改用异步模式，前台返回只说明已经走过提交路径，后台可能仍在处理。队列达到容量时，阻塞会影响调用方延迟，丢弃会影响日志完整性。还要区分把数据刷新到输出流、交给操作系统和故障后仍可恢复三个不同层次。不要用内存流里的一个断言证明磁盘持久性。

#### 2.4　逐项对照与预期结果

| 输入级别 | 假设 logger 设为 info | 文件 info 与控制台 error |
|---|---|---|
| debug | 被上游拒绝 | 两边均无记录 |
| info | 允许分发 | 仅文件 |
| warn | 允许分发 | 仅文件 |
| error | 允许分发 | 文件和控制台各一条 |

### 三、动手实践

#### 执行图解

配置控制台和文件两个 sink，分别设置过滤级别。发送 debug 与 error，核对各自记录条数。异步模式另测队列满时策略与退出前刷新。


```mermaid
flowchart TD
    N0["日志级别判断"]
    N0 --> N1["格式化"]
    N1 --> N2["sink写入"]
    N2 --> N3["刷新"]
    N3 --> N4["核对一条"]
```

#### 完整实验

依赖与环境　spdlog 1.14.1 头文件模式，使用自带 fmt。

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <memory>
#include <spdlog/sinks/ostream_sink.h>
#include <spdlog/spdlog.h>
#include <sstream>

int main() {
    // 输出流先于 sink 创建，确保 logger 销毁时底层写入对象仍然存活。
    std::ostringstream out;
    auto sink = std::make_shared<spdlog::sinks::ostream_sink_mt>(out);

    spdlog::logger log("lab", sink);
    log.set_pattern("%v");
    log.set_level(spdlog::level::warn);

    log.info("skip");
    log.error("id={}", 7);
    log.flush();

    // 预期结果　只保留错误消息 id=7
    assert(out.str().find("id=7") != std::string::npos &&
           out.str().find("skip") == std::string::npos);
}
```

**预期结果**　只保留错误消息 id=7。

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P124 LANGUAGES CXX)
find_package(spdlog REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE spdlog::spdlog_header_only)
```

#### 第二实验　分开计算上游丢弃与下游过滤

用四个递增的整数代表四个日志级别，数组两项分别记录文件和控制台的行数。这个纯逻辑实验能在不创建文件的情况下确定期待值，再拿它核对实际 sink 输出。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <array>
#include <cassert>

enum Level { debug, info, warn, error };
using Counts = std::array<int, 2>;
Counts deliver(Level logger) {
    Counts counts{};
    for (auto event : {debug, info, warn, error}) {
        // 只有通过 logger 的消息才能被每个输出端独立检查。
        if (event < logger)
            continue;
        if (event >= info)
            ++counts[0];
        if (event >= error)
            ++counts[1];
    }
    return counts;
}
int main() {
    assert((deliver(info) == Counts{3, 1}));
    assert((deliver(warn) == Counts{2, 1}));
    assert((deliver(error) == Counts{1, 1}));
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["输入级别"]
    S --> A0["debug"]
    A0 --> B0["两边均无记录"]
    S --> A1["info"]
    A1 --> B1["仅文件"]
    S --> A2["warn"]
    A2 --> B2["仅文件"]
    S --> A3["error"]
    A3 --> B3["文件和控制台各一条"]
```

#### 为什么 logger 的析构顺序也会影响测试？

示例中的 ostream_sink 引用外部输出流，流必须比使用它的 sink 活得久。先创建 out，再建立 sink 与 logger，作用域结束时反向析构。

若返回一个仍引用局部字符串流的 logger，处理器稍后再写就会失去有效目标。异步模式还要把后台任务寿命计入其中。

### 五、面试自测与追问

#### 面试自测

**为什么设了 sink 级别仍收不到 debug？**

> [!answer]- 展开参考回答
> 消息先通过 logger 的过滤才有机会被 sink 接收。结合程序说明时，输出流先于 sink 创建，确保 logger 销毁时底层写入对象仍然存活。

**追问　日志量翻倍怎样判断是重复调用还是重复输出端？**

> [!question]- 展开推理
> 给每次调用附加唯一序号，在调用入口、输出端和最终文件分别计数。若入口一次而同序号出现两行，检查是否重复注册 sink 或配置了重复的转发路径。若入口本身两次，继续追查业务重试是否重复记录。

### 六、实战练习与通关验收

#### 实战练习

给同一个 logger 添加第二个不同级别的 sink，验证 info 只写入允许的目标。

> [!tip]- 验收思路与错误定位
> 把 logger 阈值降到 debug，两个 sink 分别设为 info 和 error。发送一条 info 与一条 error 后预期收到两条和一条，先刷新再读输出。

#### 综合任务

建立两个独立字符串流，logger 放行 info，两个 sink 分别放行 info 和 error。按 debug、info、warn、error 顺序各写一次，预期行数为 3 和 1。再把 logger 提到 warn，预期变为 2 和 1，并检查保留下来的消息编号。

- [ ] 能用自己的例子讲清“一条消息要通过哪些门槛”。
- [ ] 能结合实验回答“为什么 logger 的析构顺序也会影响测试？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


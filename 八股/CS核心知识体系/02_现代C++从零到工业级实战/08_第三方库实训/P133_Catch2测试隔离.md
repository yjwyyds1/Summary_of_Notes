# P133　Catch2测试隔离

<!-- roadmap135:begin -->
## P133

[返回 CPP-37 · 缺失、失败与一次完整提交](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-37_现代错误处理异常安全optional与variant.md>)　先完成语言主线，再按本节要求准备外部环境。

**Catch2**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 两份程序均已运行

> [!abstract] 本课定位
> 按实际执行路径还原 Catch2 测试准备和断言控制流。
>
> 对照主课的这个问题重新推导一遍。接口返回 bool 再写输出参数有什么不足？
>
> **按 PDF 编号浏览**　[P132 Qt事件循环](<P132_Qt事件循环.md>) ← 本课 → [P134 Orbit采样实验](<P134_Orbit采样实验.md>)

### 一、为什么只运行一个 SECTION 能过，整套运行却失败

一个用例检查“追加一项”和“初始为空”。单独运行两项都通过，整套跑时第二项发现容器里已经有一个元素。第一反应往往是把两个 SECTION 交换顺序。更有用的问题是：这两个分支究竟共用哪一个对象，哪个对象会为每条路径重新建立，哪些状态一直留在进程里？

> [!summary] 核心结论
> Catch2 按路径重新进入测试体，公共准备代码会为不同分支重跑。局部自动对象因此隔离，静态或全局状态仍可能跨路径保留。此处用 Catch2 v2 自定义入口。

### 二、核心原理分步推演

#### 2.1　测试从哪里进入

示例使用 Catch2 v2 的单头方式。CATCH_CONFIG_RUNNER 指定由这个翻译单元提供框架实现并自行定义 main。TEST_CASE 在程序启动过程中完成用例登记，随后 main 创建 Session 并传入命令行选项。运行器根据选择条件执行用例，把整体状态返回给父进程。

若工程还有另一个带 main 的测试框架目标，就可能产生重复入口。升级到不同主版本时，要同时核对包含路径、实现来源和链接目标。

#### 2.2　把 SECTION 想成路径选择

用例主体顶部的 vector 是自动局部对象。第一次执行进入 add 路径，创建空容器、追加 7、先检查大小再读取首元素。退出这个用例体后该容器销毁。下一条路径重新进入用例体，又构造一个新的空容器，进入 empty 分支。两个分支写在同一函数体中，并不意味着第二个分支顺序接收第一个分支的结果。更深一层的嵌套 SECTION 会进一步产生不同的叶子路径。

#### 2.3　什么时候用 REQUIRE，什么时候用 CHECK

若后续会读取下标零，那么 size 为一就是继续执行的前提。使用致命断言阻止前提失败后继续读取。对互相独立的检查，例如错误码、提示字段和统计数量，非致命检查能一次收集更多差异。

若用 CHECK 检查非空后仍然无条件访问第一个元素，第一条失败并不会保护第二条操作。设计测试时要画出各断言之间的依赖。

#### 2.4　逐项对照与预期结果

| 执行路径 | 准备代码与动作 | 断言结果 |
|---|---|---|
| 第一条路径开始 | 建立新的空 vector | 大小0 |
| add分支 | 追加7 | 大小1且首项7 |
| 第一次退出 | 销毁局部容器 | 数据不应泄漏 |
| 第二条路径开始 | 再次建立空 vector | 大小0 |
| empty分支 | 不做追加 | 空检查通过 |

### 三、动手实践

#### 执行图解

一个 TEST_CASE 下用 SECTION 分离正常、空输入和非法输入。每条分支重新执行公共准备。REQUIRE 保护后续解引用，CHECK 可收集多个独立失败。


```mermaid
flowchart LR
    N0["准备空容器"]
    N0 --> N1["运行添加分支"]
    N1 --> N2["重新准备"]
    N2 --> N3["运行空分支"]
```

#### 完整实验

依赖与环境　Catch2 2.13.10 的 single_include 目录，自定义运行器。

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#define CATCH_CONFIG_RUNNER
#include <cassert>
#include <catch2/catch.hpp>
#include <vector>

// Catch2 按路径重新进入测试体，公共准备代码会为不同分支重跑。
TEST_CASE("independent branches") {
    std::vector<int> v;
    SECTION("add") {
        v.push_back(7);
        REQUIRE(v.size() == 1);
        CHECK(v[0] == 7);
    }
    SECTION("empty") {
        CHECK(v.empty());
    }
}

int main(int argc, char **argv) {
    // Catch2 v2 的自定义运行器接管命令行，并返回整套测试的状态码。
    Catch::Session session;

    // 运行全部已注册用例，返回测试框架的状态码。
    return session.run(argc, argv);
}
```

**预期结果**　两个分支分别运行，三个断言通过。

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P133 LANGUAGES CXX)
find_package(Catch2 2.13...<3 REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE Catch2::Catch2)
```

#### 第二实验　不用测试框架也能看清路径重入

让同一个路径函数在两个不同状态对象上运行，然后故意复用一份状态。最后一条断言要求成功观察到污染，并不依赖整套测试失败才能说明问题。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <cassert>
#include <vector>

bool path(std::vector<int> &fixture, bool add) {
    if (add) {
        fixture.push_back(7);
        return fixture.size() == 1 && fixture.front() == 7;
    }
    return fixture.empty();
}
int main() {
    std::vector<int> first, second;
    assert(path(first, true));
    assert(path(second, false)); // 独立准备，检查通过。
    // 改用第一条路径留下的对象，初始为空这个前提已经被破坏。
    assert(!path(first, false));
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["执行路径"]
    S --> A0["第一条路径开始"]
    A0 --> B0["大小0"]
    S --> A1["add分支"]
    A1 --> B1["大小1且首项7"]
    S --> A2["第一次退出"]
    A2 --> B2["数据不应泄漏"]
    S --> A3["第二条路径开始"]
    A3 --> B3["大小0"]
    S --> A4["empty分支"]
    A4 --> B4["空检查通过"]
```

#### 为什么把容器改成 static 就改变结果？

静态局部对象跨多次调用保留状态。

若 add 路径先执行，它留下的 7 会污染后续 empty 路径。切换顺序后故障可能暂时消失。文件、环境变量、进程内缓存和全局计数器也有相同问题，测试需要明确建立初始条件并在退出时恢复。

### 五、面试自测与追问

#### 面试自测

**两个 SECTION 为什么不共享第一次的修改？**

> [!answer]- 展开参考回答
> Catch2 按路径重新进入测试体，公共准备代码会为不同分支重跑。结合程序说明时，Catch2 v2 的自定义运行器接管命令行，并返回整套测试的状态码。

**追问　怎样证明自己的测试真能抓到缺陷？**

> [!question]- 展开推理
> 给实现做一次可逆的错误改动，例如让追加操作忽略输入。运行测试并确认首先失败的是大小前提，后面的下标检查没有执行。恢复后再次运行。再只保留一个错误元素，验证大小检查通过而值检查失败。两轮对照能证明两条断言分别承担了不同职责。

### 六、实战练习与通关验收

#### 实战练习

把局部容器错误地改成 static，观察测试隔离假设如何被破坏。

> [!tip]- 验收思路与错误定位
> 给两个分支分别增加同样的前置断言，证明准备逻辑确实重复执行。静态变量的反例应分别单独运行和组合运行，比较结果是否受执行顺序影响。

#### 综合任务

设计三条路径，覆盖空容器、一次追加、连续追加后清空。把每次进入用例体的初始大小记入测试日志。再故意加入静态状态，比较单路径与组合执行，找出第一次与独立性约定不符的位置。

- [ ] 能用自己的例子讲清“测试从哪里进入”。
- [ ] 能结合实验回答“为什么把容器改成 static 就改变结果？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


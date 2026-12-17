# P113　Spack具体化

<!-- roadmap135:begin -->
## P113

[返回 CPP-35 · 选择容器之后，哪些位置还能用](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-35_STL三大容器内存布局与迭代器失效全表.md>)　先完成语言主线，再按本节要求准备外部环境。

**Spack**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 两份程序均已运行

> [!abstract] 本课定位
> 从抽象规格追到实际装载的库。
>
> 对照主课的这个问题重新推导一遍。先 reserve 足够容量能修好删除循环吗？
>
> **按 PDF 编号浏览**　[P112 Conan双配置](<P112_Conan双配置.md>) ← 本课 → [P114 NuGet原生依赖](<P114_NuGet原生依赖.md>)

### 一、两个 fmt 安装目录为何可以同时存在

实验室有两个工程都依赖 fmt，一个必须与旧编译器构建的科学计算栈配合，另一个使用新的编译器。管理员没有覆盖原来的库，而是留下两套安装前缀。你能在目录里找到两套头文件，但要回答“这次计算用了哪套”，仍需追踪配置、链接和加载三个不同时间点。

> [!summary] 核心结论
> 编译器、变体、体系结构和依赖具体化结果都可能参与构建身份。记录完整规格和环境锁文件，有助于解释相同名字为何解析到不同前缀。

### 二、核心原理分步推演

#### 2.1　把一个名字展开成约束

写 fmt 只给出包名；再加编译器约束后，允许的构建集合变小。

若还指定版本、变体和目标架构，解析器需要在可用工具与依赖条件之间寻找具体组合。术语 concretization 指把未决定的选择落实为一个明确依赖图。读 spec 输出时，从根节点逐层找出编译器、目标与直接依赖，再看哪些下层变化由上层选择引起。

#### 2.2　用两棵树定位第一个分叉

教学例中 A 和 B 都使用同版 fmt，但 A 的编译器来自环境甲，B 的来自环境乙。先比较根包的版本与变体，再比较编译器，最后对比下层依赖。不要只对哈希值逐字符比较。哈希告诉你两个具体身份不同，却不能直接说明不同的原因。定位到第一项差异后，再验证这项差异是否真的影响应用程序的接口或运行时依赖。

#### 2.3　安装前缀与进程加载

前缀通常包含头、库或包配置等文件。CMake 可能在一个前缀找到配置，编译命令却被手工加入的另一条包含路径抢先命中。

即使编译和链接都正确，运行时动态库搜索也可能选到其他版本。要核实使用的包，至少保存包配置路径、编译器包含顺序、最终链接行；涉及共享库时再补实际加载路径。

#### 2.4　逐项对照与预期结果

| 实验 | 输入规格 | 需要回答的问题 |
|---|---|---|
| A | 只写 fmt | 解析器补了哪些默认值 |
| B | 指定 GCC | 根节点及依赖如何变化 |
| C | 指定 Clang | 是否有可用编译器与可满足组合 |
| D | 载入已安装环境 | 应用最终选到哪个前缀 |

### 三、动手实践

#### 执行图解

以 fmt 为例，用 spack spec fmt 查看具体依赖与编译器选择。环境 concretize 后保留锁文件，换编译器再比较依赖图，确认是否需要独立前缀。


```mermaid
flowchart LR
    N0["抽象规格"]
    N0 --> N1["求具体依赖图"]
    N1 --> N2["安装前缀"]
    N2 --> N3["加载环境"]
```

#### 完整实验

依赖与环境　fmt 10.2.1

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <fmt/format.h>

int main() {
    // 用固定标签验证当前环境提供的头与库可以协同使用。
    auto label = fmt::format("rank-{}", 4);

    // 预期结果　生成 rank-4
    assert(label == "rank-4");
}
```

**预期结果**　生成 rank-4。

#### 配套操作

```sh
spack spec fmt
spack spec fmt %gcc
spack spec fmt %clang
```

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P113 LANGUAGES CXX)
find_package(fmt REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE fmt::fmt)
```

#### 第二实验　核对配置文件是否真的来自所选前缀

用两个模拟安装目录表示两个编译器构建的包。即便二者版本号相同，搜索列表的先后仍能决定最终选中哪个配置。这里用显式给出的候选顺序演示首次命中，实际 CMake 查找还要结合缓存和配置策略。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <cassert>
#include <filesystem>
#include <optional>
#include <string>
#include <vector>

namespace fs = std::filesystem;
std::optional<fs::path> first(const std::vector<fs::path> &order,
                              const std::vector<fs::path> &installed) {
    // 为了能在无 Spack 的机器上复现，用参数代替磁盘查询。
    for (const auto &prefix : order)
        for (const auto &hit : installed)
            if (prefix == hit)
                return prefix / "lib" / "cmake" / "fmt" / "fmt-config.cmake";
    return {};
}
int main() {
    fs::path gcc = "store/gcc/fmt", clang = "store/clang/fmt";
    // 完整候选表与只有旧前缀的列表会给出不同结果。
    auto path = first({gcc, clang}, {clang});
    assert(path && *path == clang / "lib" / "cmake" / "fmt" / "fmt-config.cmake");
    assert(!first({gcc}, {clang}));
    assert(first({gcc, clang}, {gcc, clang}) != first({clang, gcc}, {gcc, clang}));
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["实验"]
    S --> A0["A"]
    A0 --> B0["解析器补了哪些默认值"]
    S --> A1["B"]
    A1 --> B1["根节点及依赖如何变化"]
    S --> A2["C"]
    A2 --> B2["是否有可用编译器与可满足组合"]
    S --> A3["D"]
    A3 --> B3["应用最终选到哪个前缀"]
```

#### spack spec 成功后为何程序仍找不到头？

这个操作主要回答能否得到一份具体规格。后续还要有可消费的安装，并把对应环境提供给构建系统。分别确认已安装清单、当前环境和 CMake 查询结果。将三者分开后，就不会把“存在一份解”误当成“本机已有可用文件”。

### 五、面试自测与追问

#### 面试自测

**Spack 中同名同版本为何有多个安装？**

> [!answer]- 展开参考回答
> 编译器、变体、体系结构和依赖具体化结果都可能参与构建身份。结合程序说明时，用固定标签验证当前环境提供的头与库可以协同使用。

**追问　换一台机器只拷贝锁文件够吗？**

> [!question]- 展开推理
> 锁文件记录具体选择，另一台机器还要具备适用的编译器、外部依赖与源或二进制访问条件。若原解使用了站点本地工具链，另一处可能没有相同路径。复现报告应明确哪些依赖由站点提供，哪些由包管理器创建。

### 六、实战练习与通关验收

#### 实战练习

比较两个编译器规格的 spack spec 输出，找出第一个不同的依赖或编译器节点。

> [!tip]- 验收思路与错误定位
> 先确认所选编译器在本地 Spack 中可用。如果某个规格无法具体化，应记录冲突条件。仅执行 spec 不会安装库，运行消费者还需要加载已安装环境或指定 CMake 查找前缀。

#### 综合任务

比较两个可用编译器的具体规格。将根版本、编译器、变体、目标、安装前缀各记一列。如果第二种配置不可满足，摘出第一条冲突约束并解释它阻止了哪一步，不要填入虚构的运行结果。

- [ ] 能用自己的例子讲清“把一个名字展开成约束”。
- [ ] 能结合实验回答“spack spec 成功后为何程序仍找不到头？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


# P111　vcpkg清单

<!-- roadmap135:begin -->
## P111

[返回 CPP-35 · 选择容器之后，哪些位置还能用](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-35_STL三大容器内存布局与迭代器失效全表.md>)　先完成语言主线，再按本节要求准备外部环境。

**vcpkg**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 两份程序均已运行

> [!abstract] 本课定位
> 沿 vcpkg 清单、工具链与导入目标查找 fmt。
>
> 对照主课的这个问题重新推导一遍。先 reserve 足够容量能修好删除循环吗？
>
> **按 PDF 编号浏览**　[P110 包版本与传递约束](<P110_包版本与传递约束.md>) ← 本课 → [P112 Conan双配置](<P112_Conan双配置.md>)

### 一、库已经安装，为什么 find_package 仍然失败

工程里有 vcpkg.json，包目录里也能看到 fmt，配置时 CMake 却说找不到 fmtConfig.cmake。

另一位同事手工把头文件路径加进 IDE，红线消失，随后又遇到未定义引用。两人的观察都可能成立。要解决它，需要区分包被解析到哪里、消费工程从哪里找包、编译器最终得到什么参数。

> [!summary] 核心结论
> CMake 在建立项目时探测编译器和目标环境并缓存结果。工具链影响查找路径，过晚切换可能混入旧缓存。triplet 描述目标组合，要与编译器和运行库策略对应。

### 二、核心原理分步推演

#### 2.1　一次配置期间的三个角色

清单声明当前工程需要 fmt。vcpkg 根据所使用的注册表、版本约束和目标配置准备包。工具链文件在 CMake 建立工程和探测工具时介入，把相应目标的安装布局带进查找过程。find_package 负责读取库提供的配置，配置可以创建名为 fmt::fmt 的导入目标。直到消费程序通过 target_link_libraries 依赖该目标，库的使用要求才会影响这个程序。安装、查找、消费各有独立的失败位置。

#### 2.2　读懂 triplet 的实际影响

把 x64-windows 当作一个指向构建配置的名字。它可能决定架构、库链接策略和运行库策略。只看 x64 无法确认 ABI 完全一致。本机若使用 MinGW，先选择与之配套的工具链和端口配置，不能只因为目标都是 Windows 就混用 MSVC 制品。构建时要把工具链路径和目标 triplet 记在首次配置命令里，切换时另建目录用于对照。

#### 2.3　编号 7 怎样变成 ID-007

编译阶段先解析格式串与参数类型。右侧 03 描述数字的最小宽度与补零策略，前缀 ID- 不计入这个宽度。值 7 需要两个前导零，1234 已经超过最小宽度，所以不会截断。使用 fmt::fmt 时生产者可能提供预编译库。当前示例另有头文件模式运行记录，仅能证明格式化语义，不能替代清单、链接和部署验收。

#### 2.4　逐项对照与预期结果

| 观察位置 | 应保留的证据 | 若不一致 |
|---|---|---|
| 根目录 | vcpkg.json 中的 fmt | 检查是否在正确目录配置 |
| 首次配置 | 工具链与 triplet | 另建目录重配 |
| CMake 缓存 | fmt_DIR | 排查旧包路径优先命中 |
| 详细编译命令 | 包含路径和链接输入 | 检查消费目标是否依赖 fmt |
| 独立运行目录 | 输出与动态依赖 | 确认部署所需运行库 |

### 三、动手实践

#### 执行图解

在 vcpkg.json 声明 fmt，交付时另行固定仓库基线。首次 CMake 配置传入 vcpkg.cmake 工具链，确认 triplet 与目标一致。用 find_package(fmt CONFIG REQUIRED) 检查导出目标。


```mermaid
flowchart LR
    N0["清单请求fmt"]
    N0 --> N1["triplet选择构建"]
    N1 --> N2["导入目标"]
    N2 --> N3["格式化编号"]
```

#### 完整实验

依赖与环境　fmt 10.2.1

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <fmt/format.h>

int main() {
    // 固定三位编号测试格式库是否真正参与编译和运行。
    auto id = fmt::format("ID-{:03}", 7);

    // 预期结果　生成 ID-007
    assert(id == "ID-007");
}
```

**预期结果**　生成 ID-007。

#### 配套操作

```text
# vcpkg.json 的完整内容
{"name":"fmt-lab","version-string":"1.0","dependencies":["fmt"]}
# PowerShell，要求 VCPKG_ROOT 指向已准备的 vcpkg
cmake -S . -B build "-DCMAKE_TOOLCHAIN_FILE=$env:VCPKG_ROOT/scripts/buildsystems/vcpkg.cmake"
cmake --build build
```

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P111 LANGUAGES CXX)
find_package(fmt REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE fmt::fmt)
```

#### 第二实验　用两个编译单元观察公开配置不一致

下面的程序可以直接运行。扩展时把 producer 的定义移入独立源文件并只为那个文件开启 LARGE_ID，另一个文件保留默认配置。双方通过返回整数来比较约定，避免让不匹配的对象跨越边界。这个实验说明为什么包的公开编译定义要随目标一起传播。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <cassert>
#include <cstdint>
#include <iostream>

// 教学协议用这个类型代表消费者所期待的编号宽度。
#ifdef LARGE_ID
using LocalId = std::uint64_t;
#else
using LocalId = std::uint32_t;
#endif
int producer() {
    // 拆文件时将这个函数和上面的类型选择一起放入生产端。
    return sizeof(LocalId);
}
int main() {
    const auto expected = sizeof(LocalId);
    const auto actual = producer();
    std::cout << "consumer " << expected << " producer " << actual << '\n';
    return expected == static_cast<decltype(sizeof(int))>(actual) ? 0 : 1;
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["观察位置"]
    S --> A0["根目录"]
    A0 --> B0["检查是否在正确目录配置"]
    S --> A1["首次配置"]
    A1 --> B1["另建目录重配"]
    S --> A2["CMake 缓存"]
    A2 --> B2["排查旧包路径优先命中"]
    S --> A3["详细编译命令"]
    A3 --> B3["检查消费目标是否依赖 fmt"]
    S --> A4["独立运行目录"]
    A4 --> B4["确认部署所需运行库"]
```

#### 为什么改变环境变量后仍然找到旧库？

已经解析出的包目录可能保存在构建树缓存里。先比较两份 CMakeCache.txt 中的工具链、编译器和 fmt_DIR。保留旧目录作为对照，在新目录中重配。

若新目录能正确工作，下一步找出旧配置中哪一个值具有更高优先级。

### 五、面试自测与追问

#### 面试自测

**工具链文件为何在首次配置时传入？**

> [!answer]- 展开参考回答
> CMake 在建立项目时探测编译器和目标环境并缓存结果。结合程序说明时，固定三位编号测试格式库是否真正参与编译和运行。

**追问　只要添加 include 路径就等于接入成功吗？**

> [!question]- 展开推理
> 头文件足以让一部分声明通过编译，但库目标还可能携带编译定义、传递依赖和配置相关的链接位置。若选择纯头模式，应在所有使用方统一该模式；在一个源文件临时定义宏只能掩盖配置差异。

### 六、实战练习与通关验收

#### 实战练习

在两个独立目录对比动态和静态 triplet，记录程序导入表以及随包部署的文件。

> [!tip]- 验收思路与错误定位
> 最小清单没有写死具体仓库提交。用于可复现工程时从自己实际使用的 vcpkg 仓库记录基线并核对 triplet。动态配置另查导入表，不能从程序输出推断用了静态库。

#### 综合任务

保留同一份 demo.cpp，分别准备清单构建与独立头文件构建。记录两边的目标类型、编译宏、链接输入及运行输出。再让编号为 0、7、1234，验证格式宽度不会截断后者。

- [ ] 能用自己的例子讲清“一次配置期间的三个角色”。
- [ ] 能结合实验回答“为什么改变环境变量后仍然找到旧库？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


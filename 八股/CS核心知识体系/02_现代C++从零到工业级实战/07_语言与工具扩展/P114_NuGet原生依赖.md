# P114　NuGet原生依赖

<!-- roadmap135:begin -->
## P114

[返回 CPP-35 · 选择容器之后，哪些位置还能用](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-35_STL三大容器内存布局与迭代器失效全表.md>)　先完成语言主线，再按本节要求准备外部环境。

**NuGet**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 两份程序均已运行

> [!abstract] 本课定位
> 从包内资产追到 MSBuild 的编译与链接命令。
>
> 对照主课的这个问题重新推导一遍。先 reserve 足够容量能修好删除循环吗？
>
> **按 PDF 编号浏览**　[P113 Spack具体化](<P113_Spack具体化.md>) ← 本课 → [P117 许可证材料核对](<P117_许可证材料核对.md>)

### 一、NuGet 显示还原成功，为什么 C++ 还缺 zlib

在解决方案管理器里能看到一个带压缩功能的包，源码包含 zlib.h 时仍报错。你找到头文件手工指定路径，下一次构建变成 unresolved external symbol。继续指定一个同名库后，程序在另一台电脑上又提示缺少 DLL。这三个现象分别发生在源码处理、符号解析与运行时加载阶段。

> [!summary] 核心结论
> NuGet 还原文件后，原生包的构建资产需要被所用项目类型正确导入。托管包可能没有 C++ 头或导入库。示例要求提供原生 zlib 开发文件并配置好链接。

### 二、核心原理分步推演

#### 2.1　先看包究竟交付什么

NuGet 是分发渠道，具体内容由包作者决定。一个压缩相关包可能只含托管程序集，也可能提供 C 头、静态库、动态库的导入库以及运行时 DLL。原生项目需要查看包内文件和构建规则。仅凭名称相似，无法保证它公开的是 zlibVersion 这个 C 接口。先找到声明、能提供定义的库以及匹配的目标平台。

#### 2.2　MSBuild 怎样得到这些路径

原生包可通过 props 与 targets 等构建资产为工程添加属性、包含路径、链接输入或复制动作。规则常带平台和配置条件。当前工程若是 x64 Debug，只有 Win32 Release 满足的规则不会自动补齐当前编译。使用详细日志时，先定位实际选中的项目配置，再看导入是否生效，最后找到 cl 和 link 收到的参数。项目属性页中的某个值可能还受继承顺序影响。

#### 2.3　把头文件版本与实际库版本分开

zlib.h 中的 ZLIB_VERSION 在预处理阶段来自当前包含的头，zlibVersion() 则向链接的库查询版本。把两者分别输出，可以检测一部分头库混用问题。相同版本字符串仍不能证明架构和构建选项完全相同。

若选择动态链接，最终加载的库文件也需核实；若选择静态链接，导入表里没有对应 DLL 可能正是预期。

#### 2.4　逐项对照与预期结果

| 首个错误 | 应检查的资产 | 下一项证据 |
|---|---|---|
| 无法打开 zlib.h | 头文件与包含目录 | 详细编译行 |
| 无法解析 zlibVersion | 导入库或静态库 | 最终链接输入 |
| 机器类型冲突 | 目标架构 | 库和对象的机器类型 |
| 启动时缺少 DLL | 运行时资产 | 输出目录与导入表 |

### 三、动手实践

#### 执行图解

检查原生包中 build 下的 props、targets 和运行时资产。还原成功后分别验证头文件可见、链接库架构匹配、运行所需 DLL 进入输出目录。


```mermaid
flowchart LR
    N0["包还原"]
    N0 --> N1["MSBuild导入属性"]
    N1 --> N2["选择本机库"]
    N2 --> N3["调用压缩接口"]
```

#### 完整实验

依赖与环境　原生 zlib

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <zlib.h>

int main() {
    // zlibVersion 在链接的库中提供，只有头文件可见还不能通过这个测试。
    const char *version = zlibVersion();

    // 预期结果　库返回非空版本字符串
    assert(version && version[0] != '\0');
}
```

**预期结果**　库返回非空版本字符串。

#### 配套操作

```text
# 在 VS 开发者终端把 demo.cpp 加入现有原生项目并还原其已声明的原生包
msbuild Demo.vcxproj /restore /p:Platform=x64 /p:Configuration=Debug /v:detailed
```

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P114 LANGUAGES CXX)
find_package(ZLIB REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE ZLIB::ZLIB)
```

#### 第二实验　先用四格矩阵检查配置是否选对文件

下面把项目当前的平台和配置当作联合键查表。Win32 的 Debug 文件不能拿来填 x64 Debug 的缺口。实际排错时把表里的示例路径替换成从 MSBuild 日志中取得的值，再检查文件是否存在。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <cassert>
#include <map>
#include <string>
#include <utility>

using Key = std::pair<std::string, std::string>;
int main() {
    // 这是模拟的包资产，字符串是相对路径，不读取本机文件。
    std::map<Key, std::string> libs{{{"Win32", "Debug"}, "x86/debug/z.lib"},
                                    {{"Win32", "Release"}, "x86/release/z.lib"},
                                    {{"x64", "Release"}, "x64/release/z.lib"}};
    // 只读查询，不能让 operator[] 默默插入一个空路径。
    assert(libs.find({"x64", "Debug"}) == libs.end());
    auto hit = libs.find({"x64", "Release"});
    assert(hit != libs.end() && hit->second == "x64/release/z.lib");
    assert(libs.size() == 3);
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["首个错误"]
    S --> A0["无法打开 zlib.h"]
    A0 --> B0["详细编译行"]
    S --> A1["无法解析 zlibVersion"]
    A1 --> B1["最终链接输入"]
    S --> A2["机器类型冲突"]
    A2 --> B2["库和对象的机器类型"]
    S --> A3["启动时缺少 DLL"]
    A3 --> B3["输出目录与导入表"]
```

#### 为什么 Debug 可用而 Release 失败？

先对照两套配置实际命中的属性和目标文件，再检查是否只有某个后生成事件复制了 DLL。

若一套配置曾经成功过，旧输出可能掩盖缺失的构建步骤。在全新的输出目录复现，比把旧 DLL 手工复制过去更能定位原因。

### 五、面试自测与追问

#### 面试自测

**为什么包还原成功仍可能缺少头文件？**

> [!answer]- 展开参考回答
> NuGet 还原文件后，原生包的构建资产需要被所用项目类型正确导入。结合程序说明时，zlibVersion 在链接的库中提供，只有头文件可见还不能通过这个测试。

**追问　MinGW 成功调用 zlibVersion 能否验收 NuGet？**

> [!question]- 展开推理
> 只能验证当前 MinGW 头与库能完成这次调用。NuGet 的包还原、MSBuild 条件导入、MSVC 链接和输出复制都要单独观察。把这两种测试分开记录，可以避免用一条成功输出覆盖真正的集成故障。

### 六、实战练习与通关验收

#### 实战练习

分别检查 x64 Debug 与 Release 的编译命令和链接输入，确认选取的库与配置一致。

> [!tip]- 验收思路与错误定位
> 在详细日志中搜索头目录、库目录和目标平台。若只生成托管引用却没有原生编译参数，应先确认包是否提供对应资产，再检查项目文件实际导入的构建规则。

#### 综合任务

选择一份确实包含原生开发资产的包，列出包版本、头文件、链接输入、运行时文件及其适用配置。让 Debug 和 Release 分别从空输出目录构建，再比较头版本和库版本的实际输出。

- [ ] 能用自己的例子讲清“先看包究竟交付什么”。
- [ ] 能结合实验回答“为什么 Debug 可用而 Release 失败？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


# P112　Conan双配置

<!-- roadmap135:begin -->
## P112

[返回 CPP-35 · 选择容器之后，哪些位置还能用](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-35_STL三大容器内存布局与迭代器失效全表.md>)　先完成语言主线，再按本节要求准备外部环境。

**Conan**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 两份程序均已运行

> [!abstract] 本课定位
> 把执行生成器的平台和交付程序的平台分开。
>
> 对照主课的这个问题重新推导一遍。先 reserve 足够容量能修好删除循环吗？
>
> **按 PDF 编号浏览**　[P111 vcpkg清单](<P111_vcpkg清单.md>) ← 本课 → [P113 Spack具体化](<P113_Spack具体化.md>)

### 一、同一台机器为什么需要两份 Conan 配置

开发机是 x86-64，设备是 ARM。构建过程中需要运行一个工具，从接口文件生成 C++ 源码，最终应用还要链接格式库。

如果把所有依赖都构建成 ARM 版本，设备库可能正确，生成工具却无法在开发机上运行。

若全部采用开发机默认配置，生成步骤顺利，链接器又可能拒绝目标库。

> [!summary] 核心结论
> 代码生成工具运行在构建机，链接入程序的库面向目标机。两者若混用，可能生成能链接却无法运行的工具，或者给链接器提供错误架构的目标文件。

### 二、核心原理分步推演

#### 2.1　沿着“谁要执行它”区分依赖

Conan 2 的 build 上下文服务于执行构建过程的机器，host 上下文描述所构建产物的目标环境。在上述案例中，生成器可作为工具需求交给 build 上下文。应用运行所需的库进入 host 上下文。

即使两份配置都叫 default，它们承担的角色仍有区别。原生构建恰好让这两组设置相同，所以问题常在第一次交叉编译时暴露。

#### 2.2　从 conanfile 到 CMake

读取 requires 得到库依赖，解析后工具按配方、设置和选项寻找合适的二进制。CMakeDeps 在生成目录里提供供 find_package 消费的配置，CMakeToolchain 负责把相关设置带入 CMake。应用仍需自行声明目标并链接 fmt::fmt。

若找到旧系统包，即使 Conan 产物已经在磁盘上，本次构建也可能根本没有使用它。

#### 2.3　构建类型是怎样丢失的

假设 Conan 准备了 Release 包，但 CMake 使用 Debug 生成单配置工程。这时导入目标的配置可能不匹配，或者构建系统按映射选中非预期制品。应比较生成目录、配置阶段的构建类型以及实际构建时选择的配置。

对于多配置生成器，检查 --config 的值和已经生成的各配置依赖信息。切换类型时不要只改一个按钮。

#### 2.4　逐项对照与预期结果

| 构件 | 在哪运行或被加载 | 应检查的配置 |
|---|---|---|
| 接口生成器 | 开发机 | build 的处理器与可执行格式 |
| 生成的源文件 | 交给交叉编译器 | 生成路径与时间戳 |
| 格式库 | 设备应用 | host 的架构和运行库 |
| 最终程序 | 设备 | 部署依赖与 ABI |

### 三、动手实践

#### 执行图解

用 conanfile 声明依赖，CMakeDeps 提供包配置，CMakeToolchain 传构建设置。分别核对 build 和 host profile，特别是交叉编译时工具运行平台和库目标平台。


```mermaid
flowchart LR
    N0["依赖声明"]
    N0 --> N1["构建与目标profile"]
    N1 --> N2["生成CMake配置"]
    N2 --> N3["消费者"]
```

#### 完整实验

依赖与环境　fmt 10.2.1

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <fmt/format.h>

int main() {
    // 格式化结果必须保持两个参数的先后关系，这也能检验调用契约。
    auto pair = fmt::format("{}:{}", 3, 5);

    // 预期结果　生成 3:5
    assert(pair == "3:5");
}
```

**预期结果**　生成 3:5。

#### 配套操作

```text
# conanfile.txt，按 Conan 2 配置
[requires]
fmt/10.2.1
[generators]
CMakeDeps
CMakeToolchain
# 以下三行在已配置默认 profile 的终端执行
conan install . -of out --build=missing -s build_type=Release
cmake -S . -B build -DCMAKE_TOOLCHAIN_FILE=../out/conan_toolchain.cmake -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release
```

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P112 LANGUAGES CXX)
find_package(fmt REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE fmt::fmt)
```

#### 第二实验　让构建工具实际产出目标端要消费的文件

把这个小程序当作构建机上的代码生成器，运行时给它传入参数 arm64。输出的两行文本可以保存为头文件交给目标编译器。注意输出目标由命令行明确指定，不能用正在执行生成器的机器指针宽度去推断目标类型。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <cassert>
#include <iostream>
#include <string_view>

int main(int argc, char **argv) {
    // 目标由上层构建配置提供；只接受已知值。
    std::string_view target = argc > 1 ? argv[1] : "arm64";
    if (target != "arm64" && target != "x86_64") {
        std::cerr << "unsupported target\n";
        return 2;
    }
    // 诊断用 stderr，避免混入重定向生成的头文件。
    std::cerr << "generator pointer bytes=" << sizeof(void *) << '\n';
    std::cout << "#pragma once\n";
    std::cout << "inline constexpr char target_name[]=\"" << target << "\";\n";
    return std::cout ? 0 : 1;
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["构件"]
    S --> A0["接口生成器"]
    A0 --> B0["build 的处理器与可执行格式"]
    S --> A1["生成的源文件"]
    A1 --> B1["生成路径与时间戳"]
    S --> A2["格式库"]
    A2 --> B2["host 的架构和运行库"]
    S --> A3["最终程序"]
    A3 --> B3["部署依赖与 ABI"]
```

#### 找不到 conan_toolchain.cmake 要先查网络吗？

先检查 install 是否结束、输出目录是否与预期相符、项目是否额外声明了 layout。配置命令的相对路径需要按实际生成位置解析。改为明确的绝对路径重放一次，能快速区分路径计算和依赖解析问题。

### 五、面试自测与追问

#### 面试自测

**交叉编译为什么常常需要两个 profile？**

> [!answer]- 展开参考回答
> 代码生成工具运行在构建机，链接入程序的库面向目标机。结合程序说明时，格式化结果必须保持两个参数的先后关系，这也能检验调用契约。

**追问　同一个引用为什么可能命中不同二进制包？**

> [!question]- 展开推理
> 引用确定配方及版本身份的一部分，二进制选择还会受到配方规则、设置、选项和依赖影响。比较最终包标识以及解释差异的字段比只比较 fmt 版本有效。纯头包有时会主动消除部分无关设置，不能假定每个字段都必然产生新包。

### 六、实战练习与通关验收

#### 实战练习

将 host 配置单独换成另一种构建类型，比较所选包标识及生成目录。

> [!tip]- 验收思路与错误定位
> 把构建目录和生成目录分别归档，比较两次解析的 host 配置及最终链接命令。生成步骤和消费步骤的构建类型必须一致，否则可能找不到对应的配置文件。

#### 综合任务

先做原生构建，保留 install 输出、生成文件列表与 CMake 详细链接行。再画一份交叉构建图，把新增的代码生成器放到正确上下文。没有设备时只验证依赖图，并写明哪些步骤缺少硬件实测。

- [ ] 能用自己的例子讲清“沿着“谁要执行它”区分依赖”。
- [ ] 能结合实验回答“找不到 conan_toolchain.cmake 要先查网络吗？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


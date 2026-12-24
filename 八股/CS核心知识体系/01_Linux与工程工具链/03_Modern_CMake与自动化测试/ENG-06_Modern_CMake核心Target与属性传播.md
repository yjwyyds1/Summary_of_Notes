---
id: ENG-06
title: Modern CMake核心：Target与属性传播
aliases:
  - ENG-06
  - Modern CMake核心
  - Target与属性传播
module: 01_Linux与工程工具链 / 03_Modern_CMake与自动化测试
source_books:
  - "An Introduction to Modern CMake (Henry Schreiner)"
  - "Professional CMake: A Practical Guide (Craig Scott)"
  - "Official CMake Documentation (cmake-buildsystem)"
prerequisites:
  - "[[ENG-03_静态库与动态库制作及链接排错|ENG-03]]"
status: todo
estimated_minutes: 40
tags:
  - engineering
  - cmake
  - modern-cmake
  - build-system
---

# ENG-06：Modern CMake核心：Target与属性传播

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底告别混乱的全局 CMake 写法，学会用面向对象式的 Target 思维编写模块化 `CMakeLists.txt`，精准掌控 `PRIVATE`、`PUBLIC`、`INTERFACE` 属性传播链并保持源码目录零污染。
> - **前置依赖**：[[ENG-03_静态库与动态库制作及链接排错|ENG-03 静态库与动态库制作及链接排错]]
> - **跨课联动**：[[ENG-01_编译链接四阶段与nm_objdump符号透视|ENG-01 编译链接模型]] · [[ENG-08_GoogleTest单元测试与CTest回归锁死|ENG-08 CTest 自动化测试]]
> - **上一课**：[[ENG-05_ASan与UBSan内存越界溢出秒抓实战|ENG-05]] ｜ **下一课**：[[ENG-07_CMake多目录工程与FetchContent管理|ENG-07 CMake 多目录工程与 FetchContent 依赖管理]]
> - **最低通关**：能为第二个可执行目标只写一行 `target_link_libraries(report PRIVATE totals)` 复用现有库，并能从 `--verbose` 构建日志中找出它自动收到的 `-I` 或 `-D` 宏；多层传递依赖与远程 `FetchContent` 可暂缓。

---

## 一、为什么需要这个设计？（从痛点到直觉）

早期 CMake 2.x 时代流传着大量“全局命令流”写法：到处写 `include_directories()`、`link_libraries()` 和修改 `CMAKE_CXX_FLAGS`。当工程一旦超过 3 个模块，这种写法就会立刻引发三大灾难：

- **全局选项污染**：你只想给自己的新模块开启 `-Wall -Werror` 严格告警检查，把它写进全局 `CMAKE_CXX_FLAGS` 后，结果连带引入的第三方老旧开源库也一起因为老式警告编译失败。
- **内部实现泄露**：为了图省事，把 `src/internal` 放进全局头文件搜索路径，导致下游业务代码随手 `#include` 了本该隐藏的内部头文件，模块边界彻底崩塌。
- **升级维护连环炸**：底层基础库升级到 C++17 或者多依赖了一个压缩库，所有调用它的几十个上层可执行文件都得挨个去手改各自的 `-I` 路径和 `-std=c++17` 编译参数。

**Modern CMake（3.x+）的核心哲学非常像面向对象编程：把每一个库和可执行程序都抽象为一个“独立对象（Target）”**。每个 Target 自己管好“编译我需要什么”以及“用我的人需要继承什么”，外部只需一行 `target_link_libraries`，所有公开属性沿依赖图自动传播，私有细节严丝合缝锁在屋里。

> [!summary] ⚡ 核心结论
> 1. **第一法则**：彻底抛弃全局指令，用 `target_*` 系列命令把头文件路径、编译告警、C++ 标准与宏定义精确绑定在具体 Target 上。
> 2. **可见性三关键字**：`PRIVATE`（仅自己编译用）、`INTERFACE`（仅给下游消费者用，如纯头文件库）、`PUBLIC`（既给自己用，也沿链接边自动传给下游）。
> 3. **Out-of-Source 洁净构建**：永远使用 `cmake -S . -B build` 把构建产物隔离在 `build/` 目录，清理工程只需直接删掉 `build/`。

---

## 二、核心原理分步讲透

### 2.1 `PRIVATE` / `PUBLIC` / `INTERFACE` 属性是怎么沿依赖链传播的？

假设我们有三个 Target：`core`（基础库）被 `net`（网络库）链接，`net` 又被 `app`（主程序）链接，它们之间的属性传递路径如下：

```mermaid
flowchart TD
    CORE["Target: core (静态库) / PRIVATE: src/internal / PUBLIC: include + cxx_std_17"]
    NET["Target: net (静态库) / PRIVATE: zlib / PUBLIC: core"]
    APP["Target: app (可执行文件) / PRIVATE: net"]

    CORE -->|"传递 core 的 PUBLIC: include + cxx_std_17"| NET
    NET -->|"传递 net 的 PUBLIC (含 core 的 PUBLIC，但不传 zlib)"| APP
```

为什么能做到“该传的传、该藏的藏”？因为 Modern CMake 在每个 Target 内部都维护着**两个独立的属性槽**：

1. **自身编译槽（Build Requirements，普通属性如 `INCLUDE_DIRECTORIES`）**：决定**编译我自己内部的 `.cpp` 时**要给编译器传哪些 `-I`、`-D` 和 `-std`。
2. **对外接口槽（Usage Requirements，接口属性如 `INTERFACE_INCLUDE_DIRECTORIES`）**：决定**别人通过 `target_link_libraries` 链接我时**，要自动塞给别人哪些属性。

这三个关键字的本质，就是控制把属性写进哪几个槽里：

| 关键字 | 写入“自身编译槽”（编译自己用） | 写入“对外接口槽”（传给下游用） | 实战怎么选？（黄金判断法） |
| :--- | :---: | :---: | :--- |
| **`PRIVATE`** | ✅ 写入 | ❌ 不写 | **仅内部 `.cpp` 用到，未出现在对外 `.hpp` 里**（如 `src/internal`、`-Wall`） |
| **`INTERFACE`** | ❌ 不写 | ✅ 写入 | **纯头文件库（Header-Only）**或集中封装编译选项包（自己无 `.cpp` 可编译） |
| **`PUBLIC`** | ✅ 写入 | ✅ 写入 | **不仅自己 `.cpp` 用，而且直接出现在对外 `.hpp` 中**（如 `include/`、`cxx_std_17`） |

### 2.2 `target_link_libraries` 背后的传递规则（最易迷糊点解析）

很多同学都会疑惑：如果写了 `target_link_libraries(app PRIVATE net)`，这里的 `PRIVATE` 会不会把 `net` 对外暴露的 `PUBLIC` 头文件路径也屏蔽掉？

**答案是：不会！** 这里的 `PRIVATE` 修饰的是 **`app` 对它更下游（如果有谁链接 `app`）的关系**。只要 `app` 链接了 `net`，`net` 对外接口槽里的所有 `PUBLIC` 和 `INTERFACE` 属性就会**无条件自动注入 `app` 的自身编译槽**；区别只在于 `app` 自己用完之后，不再把 `net` 的接口继续往外传递。

### 2.3 老式全局指令 vs Modern CMake Target 指令对照表

| 需求场景 | ❌ 老式全局指令（严禁在新工程使用） | ✅ Modern CMake Target 指令 |
| :--- | :--- | :--- |
| **头文件搜索路径** | `include_directories(include)` | `target_include_directories(foo PUBLIC include)` |
| **指定 C++ 标准** | `set(CMAKE_CXX_FLAGS "-std=c++17")` | `target_compile_features(foo PUBLIC cxx_std_17)` |
| **编译告警开关** | `add_compile_options(-Wall)` | `target_compile_options(foo PRIVATE -Wall -Wextra)` |
| **预处理器宏定义** | `add_definitions(-DENABLE_LOG=1)` | `target_compile_definitions(foo PRIVATE ENABLE_LOG=1)` |
| **链接外部/内部库** | `link_libraries(pthread)` | `target_link_libraries(foo PRIVATE Threads::Threads)` |
| **纯头文件库封装** | 无原生抽象，只能手动传路径变量 | `add_library(hdr INTERFACE)` + `target_include_directories(hdr INTERFACE ...)` |

> [!note]- 🔎 进阶拓展：CMake 三阶段工作流与单配置 vs 多配置生成器
> - **CMake 构建的三个阶段**：
>   - ① **Configure（`cmake -S . -B build` 前半段）**：逐行执行 `CMakeLists.txt`，探测编译器写入 `build/CMakeCache.txt`，在内存中搭起 Target 依赖图（此阶段只报脚本语法或 `find_package` 找不到包错误，还没开始编 C++）。
>   - ② **Generate（`-- Generating done`）**：把生成器表达式（如 `$<$<CXX_COMPILER_ID:GNU>:-Wall>`）求值展开，生成底层的 `Makefile` 或 `build.ninja`，以及供 IDE 使用的 `compile_commands.json`。
>   - ③ **Build（`cmake --build build -j`）**：CMake 退居幕后，调用底层 `make` / `ninja` 并发驱动编译器执行真正的预处理、编译与链接。
> - **单配置（Single-Config）vs 多配置（Multi-Config）生成器差异**：
>   - Linux 下默认的 `Unix Makefiles` 和 `Ninja` 是**单配置生成器**，必须在 Configure 阶段通过 `-DCMAKE_BUILD_TYPE=Debug` 或 `Release` 决定构建类型。
>   - Windows Visual Studio、Xcode 和 `Ninja Multi-Config` 是**多配置生成器**，Configure 阶段传 `CMAKE_BUILD_TYPE` **会被静默忽略**，必须在 Build 和 Test 阶段显式加 `--config Release`（如 `cmake --build build --config Release`）。
> - **常用工程化配置增量（中级实用）**：
>   - 显式声明 `CMAKE_CXX_STANDARD_REQUIRED ON` 和 `CMAKE_CXX_EXTENSIONS OFF`（避免 `-std=gnu++17` 隐式开启私有扩展）；单配置生成器不传 `CMAKE_BUILD_TYPE` 时默认常为空（即无优化），可在开发脚本中按需给默认值。
>   - 复用告警选项推荐建 `add_library(project_warnings INTERFACE)`，按编译器用生成器表达式挂载 `-Wall -Wextra -Wshadow -Wnon-virtual-dtor`（MSVC 用 `/W4 /permissive-`），**业务目标通常以 `PRIVATE` 链接它**，避免把严格警告强加给无关外部消费者。
>   - **Ninja 后端与缓存常识**：`cmake -S . -B build -G Ninja` 在大工程增量重编时启动和调度开销显著低于 Make；`-D` 选项保存在 `build/CMakeCache.txt`，切换编译器或生成器时应新建独立构建目录，不要提交 `build/` 目录。

---

## 本章用到的命令参数与接口速查

### 1. 命令、CMake 指令与参数逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` | `coreutils` / Bash | 递归建工程分层目录并进入 | 源码与 `build/` 必须隔离（Out-of-Source） |
| `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug` | CMake Configure/Generate | `-S .` 源码根目录；`-B build` 构建输出目录（自动创建）；`-D` 传入缓存变量（写入 `CMakeCache.txt`） | 单配置生成器（Make/Ninja）在此指定 `Debug`/`Release`；切换编译器应新建 `build/` |
| `cmake -S . -B out -G Ninja` | CMake 生成器选择 | `-G Ninja` 指定生成 `build.ninja` 而非 `Makefile` | 大工程增量重编调度速度显著快于 Make |
| `cmake --build build -j --verbose` | CMake Build | 跨平台调用底层构建器；`-j` 多核并行；`--verbose` 显式打印完整编译器命令行 | 多配置生成器（VS/Xcode）须在此补 `--config Release` |
| `grep -E '"file"\|"command"' build/compile_commands.json` | GNU `grep` | 从编译数据库 JSON 中抽取每个 `.cpp` 实际收到的 `-I`/`-D`/`-std` 参数 | 审计 `PUBLIC`/`PRIVATE` 传播与排错利器 |
| `cmake_minimum_required(VERSION 3.16)` / `project(...)` | CMake 核心指令 | 声明最低 CMake 版本（决定策略行为）与工程名/版本/`LANGUAGES CXX` | 必须写在顶层 `CMakeLists.txt` 最前面 |
| `set(CMAKE_EXPORT_COMPILE_COMMANDS ON)` | CMake 变量 | 自动在 `build/` 生成 `compile_commands.json` 供 `clangd`/IDE 读取 | 配合 `CMAKE_CXX_STANDARD_REQUIRED ON` 与 `CMAKE_CXX_EXTENSIONS OFF` 使用 |
| `add_library(name STATIC\|INTERFACE ...)` / `add_executable` | CMake Target 定义 | 注册静态库 / 纯头文件接口库 / 可执行程序 Target | `INTERFACE` 无 `.cpp` 源文件、不产出 `.a/.so` |
| `target_include_directories` / `target_compile_features` / `target_compile_options` / `target_compile_definitions` / `target_link_libraries` | Modern CMake `target_*` | 按 `PRIVATE`（仅自己）、`INTERFACE`（仅下游）、`PUBLIC`（自己+下游）把头目录、C++ 标准（如 `cxx_std_17`/`cxx_std_20`）、告警、宏定义（如 `TOTALS_SCALE=2`）、依赖库绑定到具体 Target | 禁止再用老式全局 `include_directories()` / `link_libraries()` / `CMAKE_CXX_FLAGS` |
| `set_target_properties(... PROPERTIES CXX_EXTENSIONS OFF)` | CMake 属性设置 | 禁用 GNU 私有扩展（把 `-std=gnu++20` 收敛为标准 `-std=c++20`） | 提高跨编译器（GCC/Clang/MSVC）一致性 |
| `$<$<CXX_COMPILER_ID:GNU,Clang,AppleClang>:-Wall -Wextra>` | CMake 生成器表达式 | Generate 阶段按条件展开：仅当编译器是 GCC/Clang 时追加 `-Wall -Wextra` | MSVC 不认识 `-Wall`，须用生成器表达式隔离（MSVC 用 `/W4 /permissive-`） |
| `CMAKE_CURRENT_SOURCE_DIR` | CMake 内置变量 | 永远指向**当前正在解析的 `CMakeLists.txt` 所在目录** | 比 `CMAKE_SOURCE_DIR` 安全，嵌套子工程不出错 |
| `enable_testing()` / `add_test(NAME ... COMMAND ...)` | CMake / CTest | 启用测试并注册可执行测试项；`ctest -N` 只列清单不运行 | 修改源码后必须先 `cmake --build` 再跑 `ctest` |
| `g++ -MMD -MP -c` / `make -n` / `ninja -C out -v -d explain` | GCC / Make / Ninja | `-MMD -MP` 生成 `.d` 头文件依赖文件（`-MP` 防删头报错）；`make -n` 干跑预览；`ninja -d explain` 打印触发重编原因 | Makefile 配方行**必须以真 Tab 开头**；自动变量 `$@` 目标、`$<` 首依赖、`$^` 全部去重依赖 |

### 2. 头文件与 C++ 接口速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `#pragma once` / `#ifndef ... #error ... #endif` | 预处理器指令 | 头文件卫哨；`#error` 在缺少 `PUBLIC` 传播宏时直接中断编译报明确提示 | 用于第一时间验证宏是否沿 `target_compile_definitions` 正确传播 |
| `std::optional<int>` | `<optional>` (C++17+) | 表达可能为空的值；本课用来验证 `demo_app` 自动继承了 `math_core` 的 `PUBLIC cxx_std_17` | 需 C++17+ 标准支持 |
| `std::span<const int>` | `<span>` (C++20) | 连续内存的非拥有视图（指针 + 长度），`.empty()` / `.front()` 安全访问 | 需 C++20；若出现在公共头文件，须用 `PUBLIC cxx_std_20` 传播给消费者 |
| `std::cout` | `<iostream>` (C++98+) | 标准输出流 | 验证运行时计算结果 |
| `assert(...)` | `<cassert>` (C++98+) | 运行期调试断言 | 定义 `NDEBUG` 会失效 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

下面我们搭建一个迷你工程，用最少的 5 个文件，亲手验证 `PRIVATE` 封装边界、`PUBLIC` 自动继承（连 C++17 标准一起传下来），并用工具透视底层到底给编译器传了什么参数。

### 3.1 准备目录与逐个理解源文件

**步骤 1：创建分层实验目录**

```bash
mkdir -p ~/cs-lab/eng06_lab/include ~/cs-lab/eng06_lab/src/internal && cd ~/cs-lab/eng06_lab
```

- **作用**：建立 `include`（公开接口目录）与 `src/internal`（私有内部实现目录），并进入实验根目录。

按顺序创建以下 4 个源码文件与 1 个构建脚本：

1. **`include/math_core.hpp`**（对外公开头文件，放在 `include/` 下）：
```cpp
#pragma once

int fast_square(int x);
```

2. **`src/internal/secret_factor.hpp`**（内部机密参数，放在 `src/internal/` 下，绝不允许下游直接 `#include`）：
```cpp
#pragma once

constexpr int kBias = 1;
```

3. **`src/math_core.cpp`**（库的实现文件，同时包含公开和私有两个头文件）：
```cpp
#include "math_core.hpp"
#include "secret_factor.hpp" // 仅 math_core 自身编译时允许访问

int fast_square(int x) {
    return x * x + kBias;
}
```

4. **`src/main.cpp`**（消费者程序，注意它故意用到了 C++17 的 `std::optional`，但在 `CMakeLists.txt` 里不会给 `demo_app` 单独写任何 `-I` 和 C++17 配置）：
```cpp
#include "math_core.hpp"
#include <iostream>
#include <optional> // 验证 demo_app 自动继承了 math_core 的 PUBLIC cxx_std_17

int main() {
    std::optional<int> res = fast_square(6);
    std::cout << "fast_square(6) = " << *res << "\n";
    return 0;
}
```

5. **`CMakeLists.txt`**（核心构建脚本，请逐行对照注释理解每个 `target_*` 语句的职责）：
```cmake
cmake_minimum_required(VERSION 3.16)
project(ModernDemo VERSION 1.0 LANGUAGES CXX)

# 1. 导出 compile_commands.json，供 clangd/IDE 跳转与审计真实编译参数
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# 2. 定义静态库 Target：math_core
add_library(math_core STATIC src/math_core.cpp)

# 3. 精准划定头文件可见性边界
target_include_directories(math_core
    PUBLIC  "${CMAKE_CURRENT_SOURCE_DIR}/include"       # 自己用 + 传给下游
    PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src/internal"  # 仅自己用，对外彻底隐藏
)

# 4. 声明 C++17 需求为 PUBLIC（既用 C++17 编译自己，也自动传染给下游）
target_compile_features(math_core PUBLIC cxx_std_17)

# 5. 生成器表达式：仅当编译器是 GCC 或 Clang 时加告警，且设为 PRIVATE 不强加给下游
target_compile_options(math_core PRIVATE
    $<$<CXX_COMPILER_ID:GNU,Clang,AppleClang>:-Wall -Wextra>
)

# 6. 定义可执行文件 Target：demo_app
add_executable(demo_app src/main.cpp)

# 7. 一行建立链接边：demo_app 自动继承 math_core 的 include/ 与 cxx_std_17
target_link_libraries(demo_app PRIVATE math_core)
```

### 3.2 分步配置、构建与底层参数透视

**步骤 2：执行 Out-of-Source 配置（Configure + Generate）**

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
```

- **作用**：读取当前目录的 `CMakeLists.txt`，探测编译器环境并把所有生成的构建脚本隔离放进 `build/` 目录。
- **参数逐个解释**：
  - `-S .`：指定源码根目录（Source）为当前目录，即 `CMakeLists.txt` 所在位置。
  - `-B build`：指定构建输出目录（Build）为 `./build`，不存在时自动创建，保证源码目录干干净净。
  - `-DCMAKE_BUILD_TYPE=Debug`：向 CMake 缓存传入变量，通知单配置生成器生成带 `-g` 调试信息的 Debug 配置。
- **预期输出**：
```text
-- Configuring done
-- Generating done
-- Build files have been written to: /home/user/cs-lab/eng06_lab/build
```

**步骤 3：调用构建命令并开启 `--verbose` 直击底层编译命令**

```bash
cmake --build build -j --verbose
```

- **作用**：跨平台触发底层构建工具（Make 或 Ninja）编译所有 Target，并把每一条实际执行的 `g++`/`c++` 命令打印出来。
- **参数逐个解释**：
  - `--build build`：指定要构建的目录为刚才生成好文件的 `build`。
  - `-j`：开启并行编译，自动利用多核 CPU 加速。
  - `--verbose`：关闭进度条静默模式，显式输出完整编译器调用参数，方便排错。

**步骤 4：审计 `compile_commands.json`，对比两个 `.cpp` 拿到的真实编译参数**

```bash
grep -E '"file"|"command"' build/compile_commands.json
```

- **作用**：只抽取每个翻译单元对应的源码文件名与完整编译命令行，验证属性传播是否完全符合预期。
- **预期输出与关键字段解读**：
```text
  "command": "/usr/bin/c++  -I.../include -I.../src/internal -g -Wall -Wextra -std=gnu++17 -o ... -c .../src/math_core.cpp",
  "file": ".../src/math_core.cpp",
  "command": "/usr/bin/c++  -I.../include -g -std=gnu++17 -o ... -c .../src/main.cpp",
  "file": ".../src/main.cpp",
```
  - **仔细对比两行 `command`**：
    1. `math_core.cpp` 同时拿到了 `-I.../include`、`-I.../src/internal`、`-Wall -Wextra` 以及 `-std=gnu++17`。
    2. `main.cpp` **自动继承了** `-I.../include` 和 `-std=gnu++17`（全靠 `PUBLIC` 传播），但**完全没有** `-I.../src/internal` 和 `-Wall -Wextra`（被 `PRIVATE` 完美隔离！）。

**步骤 5：运行生成的可执行文件**

```bash
./build/demo_app
```

- **预期输出**：`fast_square(6) = 37`（`6 * 6 + kBias(1) = 37`）。

### 3.3 改一行看现象（验证可见性边界）

**实验 A：在 `src/main.cpp` 强行偷用私有头文件（验证 `PRIVATE` 封装）**

在 `src/main.cpp` 顶部增加一行 `#include "secret_factor.hpp"`，然后重新编译：

```bash
cmake --build build
```

- **预期现象**：编译立即报错 `fatal error: secret_factor.hpp: No such file or directory`。
- **原理解析**：因为 `src/internal` 绑定的是 `PRIVATE`，CMake 根本不会把它塞进 `math_core` 的对外接口槽，`demo_app` 绝对看不到内部头文件。测试完记得删掉这一行恢复原状。

**实验 B：把 `include` 误写成 `PRIVATE`（验证为什么公开头文件必须用 `PUBLIC`）**

把 `CMakeLists.txt` 第 12 行的 `PUBLIC  "${CMAKE_CURRENT_SOURCE_DIR}/include"` 改成 `PRIVATE`，再次执行 `cmake --build build`：

- **预期现象**：`math_core.cpp` 自己编译照样通过，但轮到编译 `src/main.cpp` 时立刻报错 `fatal error: math_core.hpp: No such file or directory`。
- **原理解析**：`PUBLIC` 是“既让自己找得到，又顺便把路指给下游”，改成了 `PRIVATE` 就等于把库自己的大门锁死了。验证完记得改回 `PUBLIC`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：用 `file(GLOB ...)` 偷懒收集源码，或把 `-Wall -Werror` 设成 `PUBLIC`

```diff
- file(GLOB LIB_SRCS "src/*.cpp")
- add_library(math_core ${LIB_SRCS})
- target_compile_options(math_core PUBLIC -Wall -Werror)
+ add_library(math_core STATIC
+     src/math_core.cpp
+ )
+ target_compile_options(math_core PRIVATE
+     $<$<CXX_COMPILER_ID:GNU,Clang,AppleClang>:-Wall -Wextra -Werror>
+ )
```

- **错误原因**：① `file(GLOB)` 只在 Configure 阶段扫一遍目录，以后你新建了一个 `.cpp` 文件直接跑 `cmake --build build` 时，CMake **不会自动重新 Configure**，新文件会静默漏编直到链接报错；② 把 `-Werror` 设为 `PUBLIC` 会强迫所有下游业务代码也因为一丝小警告而全线编译失败。
- **正确做法**：在 `CMakeLists.txt` 里显式列出每一个源码文件；严格的编译告警开关永远设为 `PRIVATE`，并用生成器表达式做好编译器区分（MSVC 并不认识 `-Wall -Wextra`）。

### 4.2 踩坑 2：使用全局 `CMAKE_CXX_FLAGS` / `include_directories()`，或在源码根目录直接敲 `cmake .`

```diff
- set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} -std=c++20")
- include_directories(include)
+ target_compile_features(math_core PUBLIC cxx_std_20)
+ set_target_properties(math_core PROPERTIES CXX_EXTENSIONS OFF)
+ target_include_directories(math_core PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/include")
```

- **错误原因**：① 全局变量写法既不跨平台（MSVC 用的标志是 `/std:c++20`）又污染外部宿主工程；② 在项目根目录直接敲 `cmake .`（In-Source 构建）会把 `CMakeCache.txt` 和 `CMakeFiles` 撒满源码树，极难清理干净且污染 Git 仓库。
- **正确做法**：用 `target_compile_features` 声明抽象语言特性（CMake 自动翻译成不同编译器对应的标志），配合 `CXX_EXTENSIONS OFF` 禁用 GNU 私有扩展（如将 `-std=gnu++20` 变为标准 `-std=c++20`）；坚持 `cmake -S . -B build` 隔离构建。

---

## 五、自测与面试追问

**1. 库 `A` 的对外头文件 `a.hpp` 中写了 `#include <fmt/core.h>`，而实现文件 `a.cpp` 用了 `sqlite3` 但没有在 `a.hpp` 出现。`A` 链接 `fmt` 和 `sqlite3` 分别该用 `PUBLIC` 还是 `PRIVATE`？**
**2. 什么是 `INTERFACE` 库？它在 C++ 工程中最常见的两个用途是什么？**
**3. 为什么现代工程普遍要求开启 `set(CMAKE_EXPORT_COMPILE_COMMANDS ON)`？**
---

> [!tip]- 💡 点击查看解析
> 1. **`fmt` 必须写 `PUBLIC`**：只要下游代码 `#include "a.hpp"`，预处理器就会把 `<fmt/core.h>` 直接粘贴进下游源码，因此下游必须继承 `fmt` 的 `-I` 头文件路径和编译特性。
>    - **`sqlite3` 应该写 `PRIVATE`**：`a.hpp` 里没有出现 `sqlite3`，下游不需要知道它的头文件在哪里；即便 `A` 是静态库，CMake 也会在最终链接可执行文件阶段自动把 `sqlite3` 库文件补进链接命令行完成符号决议，同时做到绝不泄露 `sqlite3` 的头文件路径。
> 2. `add_library(my_hdr INTERFACE)` 创建的是一个**没有源码、不产出 `.a`/`.so` 实体文件**的纯逻辑 Target，只用来在对外接口槽里挂载属性并传播给消费者。
>    - **两大经典用途**：① 封装**纯头文件库（Header-Only）**如 `nlohmann/json`、`Eigen`，把它们的 `include/` 目录挂为 `INTERFACE` 供下游链接；② 封装**团队统一的编译选项包**（例如建一个 `project_warnings` 接口库挂载统一的 `-Wall -Wextra` 或 Sanitizer 参数），业务 Target 只需一行 `target_link_libraries(app PRIVATE project_warnings)` 即可复用。
> 3. 开启后 CMake 会在 `build/` 下生成 `compile_commands.json`，把工程里**每一个 `.cpp` 文件的真实编译器路径、`-I` 头目录、`-D` 宏定义和 `-std` 标准**完整记录成 JSON。
>    - `clangd`、`clang-tidy` 等现代 IDE 语言服务器与静态分析器直接读取该文件来解析代码，确保编辑器里的语法高亮、代码跳转和诊断与真实构建环境 100% 一致，彻底消灭“命令行能编过、IDE 满屏红波浪线”的割裂感。

---

## 六、本课通关打卡

- [ ] 我能不查手册写出包含 `add_library`、`target_include_directories`、`target_compile_features`、`target_link_libraries` 的 Modern CMake 脚本。
- [ ] 我彻底掌握了 `PRIVATE` / `PUBLIC` / `INTERFACE` 的双槽机制与判断法则（看依赖是否暴露在对外头文件里）。
- [ ] 我已养成 Out-of-Source 构建（`cmake -S . -B build`）、`--verbose` 检查参数以及导出 `compile_commands.json` 的习惯。

---

## 巩固自测与动手改写

> [!note] 本节说明
> 以下 6 道检查题与 1 道真实 CMake 目标传播练习围绕 `totals` 静态库（含 `PUBLIC` 宏 `TOTALS_SCALE=2`、`include/` 路径与 `cxx_std_17`）展开。打分口径：`0`＝不会，`1`＝需答案，`2`＝主结论正确但漏边界，`3`＝能解释并完成变式。

### 动手前的单步预测

在下方 `totals` 工程里，`include/totals.hpp` 含有 `#ifndef TOTALS_SCALE / #error ...`。如果只把 `CMakeLists.txt` 中的 `target_compile_definitions(totals PUBLIC TOTALS_SCALE=2)` 改成 `PRIVATE`，哪份源码会先遇到缺宏报错？恢复 `PUBLIC` 后新增 `report` 目标调用 `scaled_total(1, 2)`，怎样**不只看运行结果**而直接证明它收到了宏？

> [!question]- 区分运行结果与编译证据
> 库 `src/totals.cpp` 仍有宏，消费者 `main.cpp` 在包含公共头文件处先报 `#error`。`report` 算出 `6` 只验证了库的计算；还要在 `--verbose` 构建日志里找到编译 `report.cpp` 的那一行，确认里面出现了 `TOTALS_SCALE=2`（若提示 `no work to do`，需改动 `report.cpp` 或全新配置构建后观察）。

### Q01 · 新学

> [!question] 检查 1/6
> 本练习库头文件目录 `include/` 为什么必须设为 `PUBLIC`？

> [!tip]- 回答后核对
> 消费者编译 `#include "totals.hpp"` 也需要该搜索路径，库自己同样需要，所以用 `PUBLIC`。实现私有目录只给库自己用 `PRIVATE`；目录存在于磁盘不代表编译器自动搜索。

- [ ] 能独立回答，并说明适用边界。

### Q02 · 新学

> [!question] 检查 2/6
> `cmake -S . -B build` 与 `cmake --build build` 有何区别？

> [!tip]- 回答后核对
> 前者配置并生成底层构建规则，后者调用构建器编译链接。二者成功仍不等于程序业务正确，需要再运行或执行 CTest。多配置生成器还要选择 `--config`。

- [ ] 能独立回答，并说明适用边界。

### Q03 · 巩固

> [!question] 检查 3/6
> 如果先写一个仅用 `std::vector<std::string>` 模拟属性合并的小程序输出 `app-options=3`，再构建真实 CMake 工程输出 `total=12`，二者分别证明什么？

> [!tip]- 回答后核对
> 内存模型只展示“app 自有选项 + 库公开要求”的概念且不含私有标记；真实工程才证明消费者收到了 `TOTALS_SCALE=2` 并成功链接库函数。模拟程序未运行 CMake，不能代替真实构建验证。

- [ ] 能独立回答，并说明适用边界。

### Q04 · 新学

> [!question] 检查 4/6
> `target_compile_features(totals PUBLIC cxx_std_17)` 是否要求使用者**只能**使用 C++17？

> [!tip]- 回答后核对
> 不是，它表达**至少满足** C++17 特性要求，消费者可用更高标准（如 C++20）。若某特性只用于内部实现可选 `PRIVATE`；公共头文件需要它时应 `PUBLIC` 传播。

- [ ] 能独立回答，并说明适用边界。

### Q05 · 复习

> [!question] 检查 5/6
> 修改公共头文件 `totals.hpp` 为何可能同时重编 `app` 和 `totals` 库？

> [!tip]- 回答后核对
> 各翻译单元包含展开了该头文件，它们的编译输入都发生了变化；构建系统生成的依赖追踪使受影响目标重编再链接。只改 `totals.cpp` 通常无需重编 `app`，但仍要重新链接。

- [ ] 能独立回答，并说明适用边界。

### Q06 · 新学

> [!question] 检查 6/6
> 复制别人的 `build/` 目录和 `CMakeCache.txt` 能保证复现吗？

> [!tip]- 回答后核对
> 不能，缓存通常包含绝对路径、编译器路径和生成器信息。应交付源码、固定依赖、配置命令及版本，让新环境从独立 `build/` 目录重新配置；更换编译器也应新建目录。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手改写练习

> [!question] 改写任务
> 将以下最小 CMake 工程放到独立临时目录，先配置构建确认 `app` 输出 `scale=2 total=12`；再新增 `report` 可执行目标，**只链接 `totals`**，不重复填写包含路径、宏和语言标准。在 `report.cpp` 调用 `scaled_total(1, 2)` 应输出 `6`，并在 `--verbose` 日志中确认 `report.cpp` 编译命令收到 `TOTALS_SCALE=2`。

```cmake
# CMakeLists.txt
cmake_minimum_required(VERSION 3.16)
project(totals_propagation_lab LANGUAGES CXX)
add_library(totals STATIC src/totals.cpp)
target_include_directories(totals PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/include")
target_compile_features(totals PUBLIC cxx_std_17)
target_compile_definitions(totals PUBLIC TOTALS_SCALE=2)
add_executable(app main.cpp)
target_link_libraries(app PRIVATE totals)
```

```cpp
// include/totals.hpp
#ifndef TOTALS_PROPAGATION_HPP
#define TOTALS_PROPAGATION_HPP
#ifndef TOTALS_SCALE
#error "TOTALS_SCALE must propagate from the totals target"
#endif
int scaled_total(int a, int b);
#endif
```

```cpp
// src/totals.cpp
#include "totals.hpp"
int scaled_total(int a, int b) { return (a + b) * TOTALS_SCALE; }
```

```cpp
// main.cpp
#include "totals.hpp"
#include <iostream>
int main() {
    const int total = scaled_total(2, 4);
    std::cout << "scale=" << TOTALS_SCALE << " total=" << total << '\n';
    return total == 12 ? 0 : 1;
}
```

> [!hint]- 卡住时先看提示
> 思路：给 `report` 只写 `add_executable(report report.cpp)` 和 `target_link_libraries(report PRIVATE totals)`，不要手写 `totals` 的 include 目录或宏定义。用 `cmake --build build --verbose` 确认编译命令自动带上了 `TOTALS_SCALE=2`。

> [!tip]- 参考方法与验收
> `report.cpp` 包含 `totals.hpp` 并打印 `scaled_total(1, 2)`。重新配置、构建（`-G Ninja` 或默认生成器均可）、运行 `report`，核对输出 `6`；在详细日志中找到 `report.cpp` 的编译行并核对包含 `-DTOTALS_SCALE=2`。禁止用全局 `include_directories` 或手写重复宏掩盖传播缺失。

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

<!-- roadmap135:begin -->
## P106

[返回 CPP-26 · 用 unique_ptr 表达唯一释放责任](<../../02_现代C++从零到工业级实战/04_智能指针与现代内存模型/CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>)　与主线对照，完成实验后回原课继续。

### 构建依赖图 · Build Systems

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

构建系统根据目标依赖决定重建范围。改一个私有 cpp 与一个公开头，分别记录重编译清单，核对增量构建与全新构建的结果。

构建工具只能沿已知依赖边判断失效。缺失头依赖会保留旧对象。编译器生成依赖文件可覆盖传递包含，生成头还需明确先后关系。

#### 执行图解

```mermaid
flowchart LR
    N0["源与头"]
    N0 --> N1["编译目标"]
    N1 --> N2["链接应用"]
    N2 --> N3["增量检查"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 构建工具只能沿已知依赖边判断失效。
constexpr int factor = 4;
int price(int x) {
    return x * factor;
}

int main() {
    // 把可变配置与计算分开，后续可只改变配置头观察依赖失效。
    int value = price(5);

    // 预期结果　系数 4，计算结果 20
    assert(value == 20);
}
```

**预期结果**　系数 4，计算结果 20。

#### 配套操作

```sh
g++ -MMD -MP -c demo.cpp -o demo.o
g++ demo.o -o app
```

#### 面试自测

**为什么改了头文件却没触发重编译？**

> [!answer]- 展开参考回答
> 构建工具只能沿已知依赖边判断失效。结合程序说明时，把可变配置与计算分开，后续可只改变配置头观察依赖失效。

#### 实战练习

把 factor 移到配置头，先改为 5，再改回 4。两次构建都应重新编译依赖目标。

> [!tip]- 验收思路与错误定位
> 先看生成的 demo.d 是否列出配置头，再改头并构建。如果依赖文件没有被构建规则包含，生成文件本身不会自动触发重编译。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P107

[返回 CPP-26 · 用 unique_ptr 表达唯一释放责任](<../../02_现代C++从零到工业级实战/04_智能指针与现代内存模型/CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>)　与主线对照，完成实验后回原课继续。

### CMake目标传播 · CMAKE

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

用 add_library 建库，target_link_libraries 声明消费者。头中出现的依赖通常需要传播，实现专用依赖可设 PRIVATE。用独立消费目标检验。

配置阶段记录使用要求，生成阶段汇总依赖图生成编译参数。公共头使用某项特性时，消费者也需要相应模式。只给库本身开启特性可能让下游编译失败。

#### 执行图解

```mermaid
flowchart LR
    N0["配置目标"]
    N0 --> N1["传播语言特性"]
    N1 --> N2["生成规则"]
    N2 --> N3["CTest执行"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <span>

// 配置阶段记录使用要求，生成阶段汇总依赖图生成编译参数。
int head(std::span<const int> a) {
    return a.empty() ? -1 : a.front();
}

int main() {
    // 空范围返回负值，正常范围先检查再取首项，两个分支均需测试。
    int a[]{6, 7};

    // 预期结果　普通输入为 6，空输入为负一
    assert(head(a) == 6 && head({}) == -1);
}
```

**预期结果**　普通输入为 6，空输入为负一。

#### 配套操作

```cmake
cmake_minimum_required(VERSION 3.16)
project(Head LANGUAGES CXX)
add_executable(head demo.cpp)
target_compile_features(head PRIVATE cxx_std_20)
enable_testing()
add_test(NAME head_boundary COMMAND head)
```

#### 面试自测

**PUBLIC 和 PRIVATE 的差异在哪个阶段体现？**

> [!answer]- 展开参考回答
> 配置阶段记录使用要求，生成阶段汇总依赖图生成编译参数。结合程序说明时，空范围返回负值，正常范围先检查再取首项，两个分支均需测试。

#### 实战练习

将 span 接口移到公共头，让消费者在默认 C++17 模式开始，比较 PUBLIC 和 PRIVATE 的构建结果。

> [!tip]- 验收思路与错误定位
> 运行 ctest -N 应发现 head_boundary 一项，再执行测试。故意把空范围的返回值改为 0，Debug 下断言应失败，恢复后再次运行确认能够检出回归。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P108

[返回 CPP-26 · 用 unique_ptr 表达唯一释放责任](<../../02_现代C++从零到工业级实战/04_智能指针与现代内存模型/CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>)　与主线对照，完成实验后回原课继续。

### Makefile增量规则 · Makefile

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

写 app: main.o parse.o，下一行以真正的 Tab 开头执行 g++ $^ -o $@。用 -MMD -MP 生成头依赖并包含 .d 文件，修改头后验证两个目标重建。

规则语法区分目标、前置条件和配方。默认前缀为制表符。自动变量 $@ 代表当前目标，$&lt; 是首个前置条件，$^ 汇集去重后的普通前置条件。

#### 执行图解

```mermaid
flowchart LR
    N0["Make读取目标"]
    N0 --> N1["比较时间戳"]
    N1 --> N2["编译过期对象"]
    N2 --> N3["链接程序"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 规则语法区分目标、前置条件和配方。
int double_it(int n) {
    return 2 * n;
}

int main() {
    // 短小程序让编译与链接两条命令容易在 Make 日志中识别。
    int n = double_it(3);

    // 预期结果　可执行文件验证 3 的两倍为 6
    assert(n == 6);
}
```

**预期结果**　可执行文件验证 3 的两倍为 6。

#### 配套操作

```makefile
CXX := g++
app.exe: demo.o
	$(CXX) $^ -o $@
demo.o: demo.cpp
	$(CXX) -std=c++20 -MMD -MP -c $< -o $@
-include demo.d
```

#### 面试自测

**Make 的配方为什么需要 Tab？**

> [!answer]- 展开参考回答
> 规则语法区分目标、前置条件和配方。结合程序说明时，短小程序让编译与链接两条命令容易在 Make 日志中识别。

#### 实战练习

首次执行 make 后再运行一次，应无重编译。修改源后使用 make -n 预测执行步骤。

> [!tip]- 验收思路与错误定位
> 若 Make 报 missing separator，打开显示空白字符检查配方首字节。若修改了头却始终无动作，核对 .d 的文件路径、规则的目标名和时间戳。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P109

[返回 CPP-26 · 用 unique_ptr 表达唯一释放责任](<../../02_现代C++从零到工业级实战/04_智能指针与现代内存模型/CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>)　与主线对照，完成实验后回原课继续。

### Ninja重建判断 · Ninja

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

cmake -S . -B out -G Ninja 生成规则，ninja -C out -v 查看命令。再次构建预期无工作，修改头后用 -d explain 观察重建原因。

Ninja 的构建日志记录规则执行信息，命令行变化可使已有输出失效。CMake 生成参数后交给 Ninja 调度，手改生成文件可能在下一次配置时被覆盖。

#### 执行图解

```mermaid
flowchart LR
    N0["Ninja加载图"]
    N0 --> N1["检测命令变化"]
    N1 --> N2["执行编译边"]
    N2 --> N3["记录日志"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// Ninja 的构建日志记录规则执行信息，命令行变化可使已有输出失效。
int triple(int n) {
    return 3 * n;
}

int main() {
    // 使用可预测的常量结果，切换构建配置后仍应得到相同的乘积。
    int n = triple(3);

    // 预期结果　三倍计算得到 9
    assert(n == 9);
}
```

**预期结果**　三倍计算得到 9。

#### 配套操作

```text
# 保存为 build.ninja，命令在同一目录执行 ninja -v 与 ninja -d explain
rule cxx
  command = g++ -std=c++20 -MMD -MF $out.d $in -o $out
  depfile = $out.d
  deps = gcc
build app.exe: cxx demo.cpp
default app.exe
```

#### 面试自测

**只改编译参数为何也可能重编译？**

> [!answer]- 展开参考回答
> Ninja 的构建日志记录规则执行信息，命令行变化可使已有输出失效。结合程序说明时，使用可预测的常量结果，切换构建配置后仍应得到相同的乘积。

#### 实战练习

用 -d explain 观察第二次空构建，再切换构建类型并比较实际命令。

> [!tip]- 验收思路与错误定位
> 不要混用手写 build.ninja 和 CMake 输出目录。手写规则可把 -O0 改为 -O2 直接对比命令变化；生成式项目应修改生成参数再重新配置。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-05_ASan与UBSan内存越界溢出秒抓实战]]
- **下一课**：[[ENG-07_CMake多目录工程与FetchContent管理]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

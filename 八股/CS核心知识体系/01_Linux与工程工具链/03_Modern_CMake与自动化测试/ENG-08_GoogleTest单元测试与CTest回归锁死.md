---
id: ENG-08
title: GoogleTest单元测试与CTest回归锁死
aliases:
  - ENG-08
  - GoogleTest与CTest
  - C++单元测试
module: 01_Linux与工程工具链 / 03_Modern_CMake与自动化测试
source_books:
  - "GoogleTest User's Guide (Primer & Advanced)"
  - "Professional CMake: Testing with CTest"
  - "Software Engineering at Google (Ch.12 Unit Testing)"
prerequisites:
  - "[[ENG-07_CMake多目录工程与FetchContent管理|ENG-07]]"
  - "[[ENG-05_ASan与UBSan内存越界溢出秒抓实战|ENG-05]]"
status: todo
estimated_minutes: 35
tags:
  - engineering
  - gtest
  - ctest
  - unit-testing
  - ci
---

# ENG-08：GoogleTest单元测试与CTest回归锁死

> [!abstract] 🧭 本课定位
> 学完本课，你将能用 GoogleTest 编写状态完全隔离的单元测试，并用 CTest 叠加 ASan/UBSan 构建自动并发回归的质量门禁。
> - **前置依赖**：[[ENG-07_CMake多目录工程与FetchContent管理|ENG-07 CMake 多目录与 FetchContent]] · [[ENG-05_ASan与UBSan内存越界溢出秒抓实战|ENG-05 ASan/UBSan]]
> - **跨课联动**：[[ENG-06_Modern_CMake核心Target与属性传播|ENG-06 Modern CMake]] · [[ENG-05_ASan与UBSan内存越界溢出秒抓实战|ENG-05 内存安全门禁]]
> - **上一课**：[[ENG-07_CMake多目录工程与FetchContent管理|ENG-07]] ｜ **下一课**：[[ENG-09_Git三棵树快照模型与对象原理|ENG-09 Git 三棵树快照模型与对象原理]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在没有工程化单测体系之前，很多 C++ 开发者习惯在 `main()` 里手写几行 `std::cout` 或用 `<cassert>` 的 `assert()` 做验证。项目稍微一复杂，这种做法就会暴露三个致命漏洞：

- **Release 假绿灾难**：标准库的 `assert()` 是一个受预处理宏 `NDEBUG` 控制的宏。一旦用 `-DCMAKE_BUILD_TYPE=Release` 或 `RelWithDebInfo` 编译（CMake 会自动注入 `-DNDEBUG`），所有 `assert(...)` 会被预处理器整行删成空语句，代码逻辑全错也能绿灯返回 `0`。
- **用例互相污染（Flaky Test）**：多个测试函数共用同一个全局容器或静态变量，单独跑全部通过，一旦多线程并发或调换执行顺序就随机挂掉，根本不敢重构代码。
- **黑盒测试不可拆分**：把 100 个测试塞进一个 `main()`，第 3 个崩了后面 97 个全中断，也无法只重跑失败的那一条，更没法享受 CTest 的多核并发加速。

**GoogleTest + CTest + ASan 的组合，就是给代码装上一条“全自动质检流水线”**：每条用例都在全新创建并独立销毁的夹具环境里运行，不受 `-DNDEBUG` 影响，再叠加内存越界监控，把回归 Bug 死死锁在合入之前。

> [!summary] ⚡ 核心结论
> 1. **断言二分法**：`EXPECT_*` 失败只报错并继续往下跑，适合一口气暴露全部字段问题；`ASSERT_*` 底层会立刻 `return`，专门用来守卫前置条件（如 `ASSERT_NE(ptr, nullptr)` 防止后续空指针解引用）。
> 2. **状态隔离靠 `TEST_F`**：每个 `TEST_F` 用例执行前都会 `new` 一个全新夹具实例并跑 `SetUp()`，结束后立刻 `TearDown()` 并 `delete`，彻底消灭用例之间的隐式耦合。
> 3. **可并发拆分的门禁**：用 `include(CTest)` + `gtest_discover_tests()` 把一个测试程序拆成几十上百个独立 CTest 任务，配合 `ctest --output-on-failure -j` 与 ASan/UBSan 实现秒级并发回归。

---

## 二、核心原理分步讲透

### 2.1 GoogleTest + CTest + ASan 门禁工作流

当你在本地改完一行核心库代码后，自动化质检流水线按如下顺序运转：

```mermaid
flowchart TD
    CODE["修改核心库代码"] --> BUILD["cmake --build build (叠加 ASan + UBSan)"]
    BUILD --> DISC["gtest_discover_tests (运行 --gtest_list_tests 拆分用例)"]
    DISC --> CTEST["ctest --test-dir build --output-on-failure -j"]
    CTEST -->|"全部 PASS 且零内存异常"| OK["绿灯放行合入"]
    CTEST -->|"断言失败或 Sanitizer 报警"| FAIL["红灯阻断并打印期望值/实际值/调用栈"]
```

为什么要把 ASan 和 UBSan 挂在单元测试目标上？因为逻辑断言只能检查“返回值对不对”，而很多 `vector` 越界读 1 个字节在恰好没碰到未映射页时不会崩溃；挂上 Sanitizer 后，哪怕单元测试结果碰巧“对上了”，越界瞬间也会被红灯揪出。

### 2.2 `TEST_F` 测试夹具的严格隔离生命周期

和直接写全局变量的普通函数不同，`TEST_F(RingBufTest, CaseName)` 为每一条用例分配完全独立的内存沙盒：

```mermaid
flowchart TD
    subgraph CASE1["用例 1: TEST_F(RingBufTest, PopReturnsFifoOrder)"]
        direction TB
        C1_NEW["new RingBufTest() (构造独立实例 1)"] --> C1_SET["SetUp() (初始化预装数据)"] --> C1_BODY["TestBody() (执行用例与修改状态)"] --> C1_TEAR["TearDown() (清理资源)"] --> C1_DEL["delete (彻底销毁实例 1)"]
    end

    subgraph CASE2["用例 2: TEST_F(RingBufTest, OverflowAndUnderflowThrow)"]
        direction TB
        C2_NEW["new RingBufTest() (构造全新实例 2)"] --> C2_SET["SetUp() (重新初始化数据)"] --> C2_BODY["TestBody() (零污染执行断言)"] --> C2_TEAR["TearDown() (清理资源)"] --> C2_DEL["delete (彻底销毁实例 2)"]
    end

    C1_DEL -->|"整个夹具实例彻底销毁，buf 里修改过的 head_/tail_ 全部清零"| C2_NEW
```

正因为每次都经历完整的构造与析构，用例 1 把缓冲区弹出到空，**绝对不会**影响紧接着运行的用例 2。如果你只在用例内共享只读大资源（如加载 500MB 只读字典），才考虑在夹具类里用 `static void SetUpTestSuite()`。

### 2.3 `EXPECT_*` vs `ASSERT_*` 与常用断言选型

| 检查意图 | 非致命断言（失败后继续执行） | 致命断言（失败后立刻 `return`） | 关键原理与踩坑提醒 |
| :--- | :--- | :--- | :--- |
| **布尔真假** | `EXPECT_TRUE(c)` / `EXPECT_FALSE(c)` | `ASSERT_TRUE(c)` | 检查状态标志、容器是否为空 |
| **值相等/不等** | `EXPECT_EQ(a, b)` / `EXPECT_NE(a, b)` | `ASSERT_NE(ptr, nullptr)` | 校验整数/枚举/自定义 `==`；`ASSERT_NE` 保护指针解引用 |
| **C 风格字符串** | `EXPECT_STREQ(s1, s2)` | `ASSERT_STREQ(s1, s2)` | `const char*` 必须用 `STREQ`，用 `EXPECT_EQ` 比的是两个指针地址！ |
| **浮点数近似** | `EXPECT_NEAR(a, b, 1e-6)` / `EXPECT_DOUBLE_EQ` | `ASSERT_NEAR(...)` | 浮点精度存在舍入误差，**严禁用 `EXPECT_EQ` 直接比较 `float`/`double`** |
| **异常契约** | `EXPECT_THROW(stmt, std::out_of_range)` | `ASSERT_NO_THROW(stmt)` | 验证非法参数或越界操作是否按设计抛出指定异常 |

**辅助函数里写 `ASSERT_*` 的隐藏陷阱**：`ASSERT_*` 宏展开后底层包含一条 `return;`。如果你把校验逻辑抽成普通 `void check_item(...)` 子函数并在里面写了 `ASSERT_EQ`，失败时只会退出 `check_item` 而**不会中止外层 `TEST_F`**！必须在调用处包一层 `ASSERT_NO_FATAL_FAILURE(check_item(...))` 才能把中止信号接力传递出来。

### 2.4 为什么用 `gtest_discover_tests()` 而不是 `add_test()`？

- **传统 `add_test(NAME AllTests COMMAND unit_tests)`**：把整个测试二进制当成 1 个黑盒任务。只要里面 100 个用例挂了 1 个，CTest 只会报告 `AllTests Failed`，既不能单条过滤重跑，也没法利用多核并发跑这 100 个用例。
- **现代 `gtest_discover_tests(unit_tests)`**：在每次编译生成 `unit_tests` 后，自动调用 `./unit_tests --gtest_list_tests` 解析出全部用例名，并把每一条 `TEST`/`TEST_F` 注册成一条独立的 CTest 测试项，天然支持 `ctest -j` 并发与 `-R` 正则过滤。

> [!note]- 🔎 进阶拓展：无 `main()` 自注册原理与外部依赖打桩解耦
> - **没写 `int main()` 为什么也能跑全部测试？**：`TEST_F(Fixture, Case)` 宏会自动定义一个继承 `Fixture` 的子类，把你的测试代码放进 `void TestBody() override`，同时定义一个静态全局对象在 `main()` 执行前向全局注册表登记工厂函数；链接 `GTest::gtest_main` 即可自动提供调用 `RUN_ALL_TESTS()` 的 `main()` 入口。
> - **如何屏蔽数据库、网络与系统时钟等外部依赖？**：采用**依赖注入**，将外部资源抽象为纯虚接口（如 `class IStorage` / `class IClock`）或模板参数。生产环境传入真实实现，单测环境注入内存 Fake 对象或 GoogleMock（`MOCK_METHOD`）打桩对象，确保测试 100% 确定且毫秒级完成。

---

## 本章用到的命令参数与接口速查

### 1. 命令、CMake 指令与参数逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` | `coreutils` / Bash | 创建 `include/` 与 `tests/` 目录并切入 | 单测源码集中放 `tests/`，与业务代码解耦 |
| `cmake -S . -B build -DCMAKE_BUILD_TYPE=RelWithDebInfo` | CMake Configure | 配置优化+调试符号模式（自动注入 `-DNDEBUG`），验证 GoogleTest 断言不受 `-DNDEBUG` 影响 | 下游可用 `-DBUILD_TESTING=OFF` 一键跳过测试构建 |
| `cmake --build build -j` | CMake Build | 并发编译测试目标并在编译后触发 `gtest_discover_tests` 自动登记单条用例 | 改完源码必先 `--build` 再 `ctest` |
| `ctest --test-dir build -N` | CTest | `--test-dir` 指定构建目录（免 `cd`）；`-N` 仅列出已注册测试清单，不实际执行 | 核对 `gtest_discover_tests` 是否拆出了独立任务 |
| `ctest --test-dir build --output-on-failure -j` | CTest | 并发执行全部测试；`--output-on-failure` 仅在失败时打印完整断言/Sanitizer 日志 | CI 流水线黄金标配 |
| `ctest --test-dir build -R WrapAround -V` | CTest | `-R <正则>` 精准筛选匹配测试名的用例；`-V`（Verbose）强制打印完整标准输出 | 定位单条挂掉用例时最省时间 |
| `./build/unit_tests --gtest_shuffle --gtest_repeat=5` | GoogleTest 运行器 | `--gtest_shuffle` 随机打乱用例顺序；`--gtest_repeat=5` 重复 5 轮，专抓隐式全局状态耦合 | 复现失败时配合 `--gtest_random_seed=<seed>`；单跑用 `--gtest_filter="*关键词*"` |
| `include(CTest)` / `include(GoogleTest)` / `gtest_discover_tests` | CMake 测试模块 | `CTest` 暴露 `BUILD_TESTING` 开关；`gtest_discover_tests` 自动调 `--gtest_list_tests` 把每个用例拆成独立 CTest 任务 | 远优于把 100 条用例揉成 1 个黑盒任务的 `add_test()` |
| `find_package(GTest QUIET)` / `find_package(GTest CONFIG REQUIRED)` | CMake 包查找 | `QUIET` 找不到不报错（便于回退 `FetchContent`）；`CONFIG REQUIRED` 强制查找预装 GTest Config 包 | 链接 `GTest::gtest_main` 自动提供 `main()`；用 Mock 链接 `GTest::gmock` |
| `target_compile_options` / `target_link_options` (`-fsanitize=address,undefined`) | CMake Sanitizer 挂载 | 给单测目标编译期**与链接期**同时叠加 ASan + UBSan 与 `-fno-sanitize-recover=all` | 防止“返回值碰巧对但越界 1 字节”的隐患溜进主干 |

### 2. 头文件与 C++/GoogleTest/GoogleMock 接口速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `size_t` | `<cstddef>` (C++98+) | 无符号大小与数组下标类型 | 比较字面量时写 `2u` 防有符号/无符号警告 |
| `std::invalid_argument` / `std::overflow_error` / `std::out_of_range` | `<stdexcept>` (C++98+) | 标准异常类型（非法参数 / 算术或容量溢出 / 索引或空容器越界） | 配合 `EXPECT_THROW(stmt, 异常类型)` 验收边界契约 |
| `std::vector<int>` | `<vector>` (C++98+) | 连续动态数组，作环形缓冲区底层存储 | 构造时 `data_(cap)` 按容量预分配固定槽位 |
| `::testing::Test` / `SetUp()` / `TearDown()` / `SetUpTestSuite()` | `<gtest/gtest.h>` (GTest) | 测试夹具基类；每条 `TEST_F` 独立 `new` 实例 → `SetUp()` → `TestBody()` → `TearDown()` → `delete` | 仅在只读昂贵资源间才用静态 `SetUpTestSuite()` |
| `TEST` / `TEST_F` | `<gtest/gtest.h>` (GTest) | 注册无夹具 / 带夹具单元测试，自动向全局运行器登记工厂函数 | 禁止用全局可变变量在两个用例之间传状态 |
| `EXPECT_EQ/NE/TRUE/FALSE/NEAR/STREQ/THROW` | `<gtest/gtest.h>` (GTest) | **非致命断言**：失败记录日志并继续跑完本用例 | 浮点必用 `EXPECT_NEAR`；C 字符串 `const char*` 必用 `EXPECT_STREQ`（`EXPECT_EQ` 比的是指针地址） |
| `ASSERT_EQ/NE/TRUE/NO_THROW/NO_FATAL_FAILURE` | `<gtest/gtest.h>` (GTest) | **致命断言**：失败底层立刻 `return;` 中止当前函数 | 在普通辅助函数 `helper()` 里写 `ASSERT_*` 时，外层必包 `ASSERT_NO_FATAL_FAILURE(helper())` |
| `MOCK_METHOD` / `EXPECT_CALL(...).Times(0)` / `testing::_` / `testing::InitGoogleMock` / `RUN_ALL_TESTS` | `<gmock/gmock.h>` (GMock) | 声明虚接口 Mock 方法与行为预期（调用次数/参数匹配），验证“失败输入未触发副作用写入” | 只对影响外部契约的交互建 Mock，避免过度绑定内部实现；`RUN_ALL_TESTS()` 返回进程退出码 |
| `assert(...)` | `<cassert>` (C++98+) | 仅限内部不变量检查 | **严禁拿 `assert()` 当单元测试**（Release `-DNDEBUG` 下整行消失） |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

本实验将带你从零编写一个固定容量环形缓冲区 `RingBuffer`，用 `TEST_F` 覆盖正常读写、满溢出/空下溢异常与环形指针回绕，最后接入 `CTest` + `ASan/UBSan` 完成端到端回归测试。

### 步骤 1：创建隔离的实验目录骨架

**这一步干什么**：建立独立实验目录 `~/cs-lab/eng08_lab` 及存放头文件和单测的子目录，并切入该目录。

```bash
mkdir -p ~/cs-lab/eng08_lab/include ~/cs-lab/eng08_lab/tests && cd ~/cs-lab/eng08_lab
```

- **参数解释**：`-p` 自动创建缺失父目录，重复执行不报错；`&& cd` 确保建好目录后直接进入。

### 步骤 2：编写被测核心库 `include/ring_buffer.hpp`

**这一步干什么**：实现一个带容量校验、满队列拒绝和空队列报错的环形队列 `RingBuffer`。核心逻辑是用 `head_` 与 `tail_` 下标配合 `(idx + 1) % cap_` 取模回绕，并用 `count_` 严格区分空与满。

`include/ring_buffer.hpp`：
```cpp
#pragma once
#include <cstddef>
#include <stdexcept>
#include <vector>

class RingBuffer {
public:
    explicit RingBuffer(size_t cap) : data_(cap), cap_(cap) {
        if (cap == 0) {
            throw std::invalid_argument("capacity must be > 0");
        }
    }

    void push(int v) {
        if (count_ == cap_) {
            throw std::overflow_error("full");
        }
        data_[tail_] = v;
        tail_ = (tail_ + 1) % cap_;
        ++count_;
    }

    int pop() {
        if (count_ == 0) {
            throw std::out_of_range("empty");
        }
        int v = data_[head_];
        head_ = (head_ + 1) % cap_;
        --count_;
        return v;
    }

    size_t size() const { return count_; }
    bool empty() const { return count_ == 0; }

private:
    std::vector<int> data_;
    size_t cap_;
    size_t head_ = 0;
    size_t tail_ = 0;
    size_t count_ = 0;
};
```

### 步骤 3：编写 `TEST_F` 夹具测试 `tests/ring_buffer_test.cpp`

**这一步干什么**：创建预装 `[10, 20]` 的夹具 `RingBufTest`，分别验证顺序弹出、边界异常与环形回绕（第一行 `ASSERT_EQ` 用于在初始化异常时立刻止损）。

`tests/ring_buffer_test.cpp`：
```cpp
#include <gtest/gtest.h>
#include "ring_buffer.hpp"

class RingBufTest : public ::testing::Test {
protected:
    // 每个 TEST_F 启动前都会新建独立实例并执行 SetUp()
    void SetUp() override {
        buf.push(10);
        buf.push(20);
    }
    RingBuffer buf{3};
};

TEST_F(RingBufTest, PopReturnsFifoOrder) {
    ASSERT_EQ(buf.size(), 2u); // 致命断言保护后续两次 pop() 的前置条件
    EXPECT_EQ(buf.pop(), 10);
    EXPECT_EQ(buf.pop(), 20);
    EXPECT_TRUE(buf.empty());
}

TEST_F(RingBufTest, OverflowAndUnderflowThrow) {
    buf.push(30); // 此时容量 3 已满
    EXPECT_THROW(buf.push(40), std::overflow_error);
    buf.pop();
    buf.pop();
    buf.pop();
    EXPECT_THROW(buf.pop(), std::out_of_range);
}

TEST_F(RingBufTest, WrapAroundKeepsCorrectOrder) {
    // 初始 [10, 20] -> 弹 10 -> 压 30, 40（触发 tail_ 回到索引 0）-> 依次得 20, 30, 40
    EXPECT_EQ(buf.pop(), 10);
    buf.push(30);
    buf.push(40);
    EXPECT_EQ(buf.size(), 3u);
    EXPECT_EQ(buf.pop(), 20);
    EXPECT_EQ(buf.pop(), 30);
    EXPECT_EQ(buf.pop(), 40);
}
```

### 步骤 4：编写集成 `CTest` + `GTest` + `ASan/UBSan` 的 `CMakeLists.txt`

**这一步干什么**：声明纯头文件库 `ring_buffer`，优先复用系统已装 GoogleTest（未装则 `FetchContent` 拉取 `v1.14.0`），并挂载 ASan/UBSan 门禁。

`CMakeLists.txt`：
```cmake
cmake_minimum_required(VERSION 3.16)
project(GTestLab LANGUAGES CXX)

add_library(ring_buffer INTERFACE)
target_include_directories(ring_buffer INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}/include")
target_compile_features(ring_buffer INTERFACE cxx_std_17)

include(CTest)
if(BUILD_TESTING)
    # 优先复用本机预装 GTest；找不到则自动走 FetchContent 拉取锁定版本
    find_package(GTest QUIET)
    if(NOT GTest_FOUND)
        include(FetchContent)
        FetchContent_Declare(
            googletest
            GIT_REPOSITORY https://github.com/google/googletest.git
            GIT_TAG        v1.14.0
            GIT_SHALLOW    TRUE
        )
        set(INSTALL_GTEST OFF CACHE BOOL "" FORCE)
        FetchContent_MakeAvailable(googletest)
    endif()

    include(GoogleTest)
    add_executable(unit_tests tests/ring_buffer_test.cpp)
    target_link_libraries(unit_tests PRIVATE ring_buffer GTest::gtest_main)

    # 给单测叠加 ASan + UBSan 门禁
    if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
        target_compile_options(unit_tests PRIVATE
            -g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all
        )
        target_link_options(unit_tests PRIVATE -fsanitize=address,undefined)
    endif()

    gtest_discover_tests(unit_tests)
endif()
```

- **关键点**：`include(CTest)` 会暴露 `BUILD_TESTING` 开关（默认 `ON`），下游传入 `-DBUILD_TESTING=OFF` 即可一键跳过编测试。

### 步骤 5：以 `RelWithDebInfo` 模式配置工程

**这一步干什么**：选用会自动注入 `-DNDEBUG` 的 `RelWithDebInfo` 模式生成构建目录，验证 GoogleTest 不受 `-DNDEBUG` 影响。

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=RelWithDebInfo
```

- **参数逐个解释**：`-S .` 指定源码根目录；`-B build` 指定构建目录；`-DCMAKE_BUILD_TYPE=RelWithDebInfo` 开启优化与调试符号（附带 `-DNDEBUG`）。
- **预期输出**：结尾出现 `-- Configuring done` 与 `-- Generating done`。

### 步骤 6：并发编译单元测试程序

**这一步干什么**：编译 `unit_tests` 并自动触发 `gtest_discover_tests` 扫描用例。

```bash
cmake --build build -j
```

- **参数解释**：`--build build` 指定构建目录，`-j` 启用多核并发编译。
- **预期输出**：`[100%] Built target unit_tests`。

### 步骤 7：预览 CTest 自动拆分的全部独立用例

**这一步干什么**：只列出测试清单而不真正运行，确认 `gtest_discover_tests` 拆出了几条独立任务。

```bash
ctest --test-dir build -N
```

- **参数逐个解释**：`--test-dir build` 指定构建目录（免去先 `cd build`）；`-N`（Show only）只列清单不执行。
- **预期输出与解读**：
```text
Test project /home/user/cs-lab/eng08_lab/build
  Test #1: RingBufTest.PopReturnsFifoOrder
  Test #2: RingBufTest.OverflowAndUnderflowThrow
  Test #3: RingBufTest.WrapAroundKeepsCorrectOrder

Total Tests: 3
```
- 原本的 1 个二进制已被自动拆成 3 个独立编排的 `Test #1 ~ #3`。

### 步骤 8：并发跑完所有回归测试

**这一步干什么**：利用多核并发执行全部单测，仅在失败时输出详细断言/Sanitizer 堆栈。

```bash
ctest --test-dir build --output-on-failure -j
```

- **参数逐个解释**：`--output-on-failure` 通过时保持输出整洁，一旦失败立刻吐出完整错误日志（CI 标配）；`-j` 多核并发调度。
- **预期输出**：
```text
1/3 Test #1: RingBufTest.PopReturnsFifoOrder ..........   Passed    0.02 sec
2/3 Test #2: RingBufTest.OverflowAndUnderflowThrow ....   Passed    0.02 sec
3/3 Test #3: RingBufTest.WrapAroundKeepsCorrectOrder ....   Passed    0.02 sec

100% tests passed, 0 tests failed out of 3
```

### 步骤 9：按正则精准筛选单条用例并打印完整日志

**这一步干什么**：大工程中只挂了 1 条用例时，按名称过滤重跑该条并强制打印 stdout。

```bash
ctest --test-dir build -R WrapAround -V
```

- **参数逐个解释**：`-R WrapAround` 按正则筛选包含该子串的测试名；`-V`（Verbose）强制打印底层测试二进制的完整日志。
- **预期输出**：仅运行 `RingBufTest.WrapAroundKeepsCorrectOrder` 并输出 `[ RUN ]` 与 `[  OK  ]` 明细。

### 步骤 10：两个小实验验证“回归锁死”与“状态隔离”

#### 实验 10A：故意写错环形回绕逻辑，看 CTest + ASan 双重阻断

**这一步干什么**：把 `include/ring_buffer.hpp` 里的 `tail_ = (tail_ + 1) % cap_;` 故意改成 `tail_ = tail_ + 1;`，然后重编并测试。

```bash
cmake --build build -j && ctest --test-dir build --output-on-failure
```

- **预期现象**：`WrapAroundKeepsCorrectOrder` 瞬间红灯阻断，GoogleTest 断言与 ASan 越界检查同步打印完整栈追踪（验证后记得改回 `% cap_` 并重测全绿）。

#### 实验 10B：随机洗牌重复跑 5 轮，检验用例间是否有隐式耦合

**这一步干什么**：让测试二进制随机打乱顺序连跑 5 轮，验证无状态污染。

```bash
./build/unit_tests --gtest_shuffle --gtest_repeat=5
```

- **参数逐个解释**：`--gtest_shuffle` 每轮随机打乱用例顺序；`--gtest_repeat=5` 连续执行 5 轮。
- **预期结果**：5 轮随机顺序全部 `PASSED`，证明 `TEST_F` 实现了 100% 隔离。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：测试之间共享全局可变状态
```diff
- static RingBuffer g_buf{3}; // 灾难：并发或 shuffle 时变成 Flaky Test
- TEST(RingBuf, Case1) { g_buf.push(1); }
- TEST(RingBuf, Case2) { EXPECT_EQ(g_buf.pop(), 1); } // 强依赖 Case1 先执行
+ class RingBufTest : public ::testing::Test { protected: RingBuffer buf{3}; };
+ TEST_F(RingBufTest, PushAndPop) { buf.push(1); EXPECT_EQ(buf.pop(), 1); }
```
- **深层原因**：一旦团队用 `ctest -j` 并发跑或加了 `--gtest_shuffle` 打乱顺序，共享全局变量的用例会变成时好时坏的 Flaky Test。

### 4.2 踩坑 2：用 `EXPECT_EQ` 直接比较浮点数或 C 风格字符串
```diff
- EXPECT_EQ(0.1 + 0.2, 0.3);        // IEEE 754 尾数误差导致失败！
- EXPECT_EQ(get_cstr(), "OK");      // 比较的是两个 const char* 指针地址！
+ EXPECT_NEAR(0.1 + 0.2, 0.3, 1e-9); // 允许合理浮点误差范围
+ EXPECT_STREQ(get_cstr(), "OK");    // 逐字符比较 C 字符串内容
```
- **深层原因**：`0.1 + 0.2` 在二进制浮点下并不精确等于 `0.3`；而对 `const char*` 使用 `EXPECT_EQ` 本质是在比较 `ptr1 == ptr2` 指针地址，只要不是同一块常量区地址就会报错。

### 4.3 踩坑 3：拿标准库 `<cassert>` 的 `assert()` 写项目单元测试
```diff
- #include <cassert>
- void test_pop() { assert(buf.pop() == 10); } // Release (-DNDEBUG) 下整行蒸发！
+ TEST_F(RingBufTest, PopTest) { EXPECT_EQ(buf.pop(), 10); } // 任何模式均严格校验
```
- **深层原因**：`Release` 与 `RelWithDebInfo` 默认开启 `-DNDEBUG`，预处理器会把 `assert()` 替换为 `(void)0`，导致代码改坏了测试依然绿灯返回 `0`。

---

## 五、自测与面试追问

**1. `ASSERT_*` 和 `EXPECT_*` 有什么区别？在普通辅助函数 `void helper()` 里能直接写 `ASSERT_*` 吗？**
**2. 如何在不改代码的前提下，只重跑某一个失败用例，并揪出用例间的隐式状态污染？**
**3. 如果被测业务代码强依赖数据库、网络 Socket 或系统时间，单元测试怎么做到毫秒级确定性运行？**
---

> [!tip]- 💡 点击查看解析
> 1. **核心区别**：`EXPECT_*` 是非致命断言，失败后只记录错误并继续执行本用例后续代码，适合同时排查多个字段；`ASSERT_*` 是致命断言，底层展开后包含一条 `return;`，失败时立刻中止当前函数，专用于保护后续代码的前置条件（如 `ASSERT_NE(ptr, nullptr)`）。
>    - **辅助函数陷阱**：因为 `ASSERT_*` 的底层是 `return;`，写在普通 `void helper()` 里失败时只会从 `helper()` 返回到调用方 `TEST` 体内，**无法直接中止整个测试用例**。必须在调用处包裹 **`ASSERT_NO_FATAL_FAILURE(helper())`** 才能将致命失败向上传递中止。
> 2. **单用例筛选**：通过 CTest 使用 `ctest --test-dir build -R PopReturns -V`；或直接运行测试程序 `./build/unit_tests --gtest_filter="*PopReturns*"`。
>    - **洗牌抓耦合**：执行 `./build/unit_tests --gtest_shuffle --gtest_repeat=5` 打乱顺序多轮复跑。若某次顺序下偶发失败，GoogleTest 会打印出当时的随机种子，随后可用 `--gtest_random_seed=<seed>` 稳定复现并定位全局变量污染。
> 3. 核心架构手段是**依赖注入与接口抽象**：把数据库访问、系统时钟、网络收发抽离为纯虚接口（如 `IStorage`、`IClock`）或模板参数。
>    - 生产环境注入真实实现，单元测试时注入轻量的**内存 Fake 实现**或 **GoogleMock（`MOCK_METHOD`）打桩对象**，让核心逻辑脱离真实网络和磁盘锁，实现毫秒级、100% 可重复执行。

---

## 六、本课通关打卡

- [ ] 我能准确区分 `EXPECT_*` 与 `ASSERT_*` 的适用边界，并用 `TEST_F` 保证每条用例拥有完全独立的对象生命周期。
- [ ] 我已将 GoogleTest + `gtest_discover_tests` + ASan/UBSan 接入 CMake，并用 `ctest --output-on-failure -j` 跑通并发回归。
- [ ] 我掌握了用 `ctest -R <regex> -V` 单条排错，以及用 `--gtest_shuffle --gtest_repeat=5` 验证测试无状态耦合。


<!-- roadmap135:begin -->
## P131

[返回 CPP-37 · 缺失、失败与一次完整提交](<../../02_现代C++从零到工业级实战/05_泛型模板、STL容器算法与C++20现代特性/CPP-37_现代错误处理异常安全optional与variant.md>)　先完成语言主线，再按本节要求准备外部环境。

### GoogleMock行为验证 · gtest / gmock

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

GoogleTest 用 EXPECT_EQ 核对解析结果，GoogleMock 用 EXPECT_CALL(...).Times(0) 表达非法输入不能调用写入端。故意调用一次确认测试确实能失败。

业务函数可能先产生副作用再返回失败。状态断言观察返回值，交互断言检查外部调用次数与参数。只对影响契约的交互建立预期，避免绑定内部重构细节。

#### 执行图解

```mermaid
flowchart LR
    N0["设置零次期望"]
    N0 --> N1["传入非法值"]
    N1 --> N2["拒绝"]
    N2 --> N3["验证无写入"]
```

#### 完整实验

依赖与环境　GoogleTest 与 GoogleMock 1.15.2，代码已提供 main，链接 gmock。

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <gmock/gmock.h>

// 业务函数可能先产生副作用再返回失败。
struct Writer {
    MOCK_METHOD(void, write, (int), ());
};
bool save(Writer &w, int n) {
    if (n < 0)
        return false;
    w.write(n);
    return true;
}
TEST(Save, RejectNegative) {
    Writer w;
    EXPECT_CALL(w, write(testing::_)).Times(0);
    EXPECT_FALSE(save(w, -1));
}

int main(int argc, char **argv) {
    // 测试运行器负责执行已注册用例，零次调用约束在模拟对象销毁前验证。
    testing::InitGoogleMock(&argc, argv);

    // 运行全部已注册用例，返回测试框架的状态码。
    return RUN_ALL_TESTS();
}
```

**预期结果**　非法输入没有触发写入。

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P131 LANGUAGES CXX)
find_package(GTest CONFIG REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE GTest::gmock)
```

#### 面试自测

**断言返回值正确为什么还需要 mock？**

> [!answer]- 展开参考回答
> 业务函数可能先产生副作用再返回失败。结合程序说明时，测试运行器负责执行已注册用例，零次调用约束在模拟对象销毁前验证。

#### 实战练习

加入合法值恰好写一次的测试，再故意删除提前返回，确认原测试捕捉到违规调用。

> [!tip]- 验收思路与错误定位
> 为正数添加 EXPECT_CALL(w,write(7)).Times(1)，验证错误参数、重复写与漏写。若把写入挪到合法性判断之前，即使最终返回 false，负数用例依然会报告非预期调用。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-07_CMake多目录工程与FetchContent管理]]
- **下一课**：[[ENG-09_Git三棵树快照模型与对象原理]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

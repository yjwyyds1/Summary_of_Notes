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

# ENG-08：GoogleTest 单元测试与 CTest 回归锁死

> [!abstract] 本课定位
> - **核心目标**：告别在 `main()` 里塞 `<cassert>` 的 Release 假绿陷阱，掌握 GoogleTest 断言与 `TEST` `TEST_F` `TEST_P` 隔离模型、`gtest_discover_tests()` 并发回归、ASan/UBSan 门禁集成及依赖注入与 GoogleMock 边界。
> - **先修**：[[ENG-07_CMake多目录工程与FetchContent管理]] · [[ENG-05_ASan与UBSan内存越界溢出秒抓实战]]
> - **延伸阅读**：Git 版本管理见 [[ENG-09_Git三棵树快照模型与对象原理]]。
> - **上一课**：[[ENG-07_CMake多目录工程与FetchContent管理]] ｜ **下一课**：[[ENG-09_Git三棵树快照模型与对象原理]]

---

## 一、为什么不能拿 `assert()` 当项目单元测试？

- **Release 假绿灾难**：`<cassert>` 的 `assert()` 受 `NDEBUG` 宏控制。在 `Release` 与 `RelWithDebInfo` 构建下，预处理器会把 `assert(...)` 整行删空，代码全错也能绿灯返回 `0`。
- **用例互相污染**：共用全局变量，单独跑全绿、并发或打乱顺序就随机挂（Flaky Test）。
- **不可拆分**：100 个测试塞进一个 `main()`，第 3 个崩了后面 97 个全中断，没法单条重跑也没法多核并行。

**GoogleTest + CTest + ASan/UBSan** 组成自动化质检流水线：每条用例在独立构造并销毁的沙盒里运行，不受 `-DNDEBUG` 影响，再叠加内存越界检查，把回归 Bug 拦在合入之前。

```mermaid
flowchart TD
    CODE["修改业务库代码"] --> BUILD["cmake --build build (叠加 ASan + UBSan)"]
    BUILD --> DISC["gtest_discover_tests (自动拆分每条用例)"]
    DISC --> CTEST["ctest --test-dir build --output-on-failure -j"]
    CTEST -->|"全 PASS 且零内存异常"| OK["绿灯放行"]
    CTEST -->|"断言失败或 Sanitizer 报警"| FAIL["红灯阻断并打印堆栈"]
```

---

## 二、`TEST` `TEST_F` `TEST_P` 与断言选型

### 1. 三个宏的分工与隔离生命周期

- **`TEST(Suite, Name)`**：彼此独立的普通单元测试。
- **`TEST_F(FixtureClass, Name)`**：共享初始化与清理逻辑。**核心机制**：每条用例运行前都会 `new` 一个**全新夹具实例**执行 `SetUp()` → 用例体 → `TearDown()` → `delete`，彻底消灭状态污染。
- **`TEST_P(FixtureClass, Name)`**：参数化测试，配合 `INSTANTIATE_TEST_SUITE_P` 和 `testing::Values(...)`，同一套逻辑批量跑多组边界输入。

```mermaid
flowchart TD
    C1["用例 1: new Fixture() -> SetUp() -> TestBody() -> TearDown() -> delete"]
    C2["用例 2: new Fixture() -> SetUp() -> TestBody() -> TearDown() -> delete"]
    C1 -->|"状态彻底销毁清零，零污染"| C2
```

- **无需手写 `main()` 的原理**：`TEST*` 宏会生成全局静态对象，在 `main()` 前向注册表登记工厂函数；链接 **`GTest::gtest_main`** 即可自动提供调用 `RUN_ALL_TESTS()` 的入口（若需自定义全局初始化，则改链 `GTest::gtest` 并手写 `main()`）。

### 2. `EXPECT_*` vs `ASSERT_*` 与必记断言

| 检查意图 | 非致命（失败继续执行） | 致命（失败立刻 `return`） | 易错提醒 |
| :--- | :--- | :--- | :--- |
| 布尔真假 | `EXPECT_TRUE(c)` `EXPECT_FALSE(c)` | `ASSERT_TRUE(c)` | 检查标志位或空状态 |
| 相等 不等 | `EXPECT_EQ(a, b)` `EXPECT_NE(a, b)` | `ASSERT_NE(ptr, nullptr)` | `ASSERT_NE` 护卫后续解引用 |
| C 风格字符串 | `EXPECT_STREQ(s1, s2)` | `ASSERT_STREQ(s1, s2)` | **禁**用 `EXPECT_EQ` 比 `const char*`（比的是地址） |
| 浮点数 | `EXPECT_NEAR(a, b, 1e-6)` `EXPECT_DOUBLE_EQ` | `ASSERT_NEAR(...)` | **禁**用 `EXPECT_EQ` 比浮点（`0.1 + 0.2 != 0.3`） |
| 异常契约 | `EXPECT_THROW(stmt, std::out_of_range)` | `ASSERT_NO_THROW(stmt)` | 验证非法输入抛指定异常 |

**辅助函数里写 `ASSERT_*` 的隐藏陷阱**：`ASSERT_*` 底层包含一条 `return;`。放在普通 `void helper()` 里失败时只会退出 `helper()`，**不会中止外层 `TEST`**。必须在调用点包一层 **`ASSERT_NO_FATAL_FAILURE(helper())`** 才能把失败向上传递中止。

---

## 三、完整 `TEST_F` + `CMake` + `CTest` 标准写法（详注）

```cpp
// tests/ring_buffer_test.cpp：展示 TEST_F 夹具隔离与核心断言组合
#include <gtest/gtest.h>   // GoogleTest 核心头文件（提供 TEST_F 与 EXPECT/ASSERT 系列宏）
#include "ring_buffer.hpp" // 被测头文件（假定提供 push/pop/size/empty 与越界抛异常）

// 夹具类必须继承 ::testing::Test；每个 TEST_F 都会创建它的全新独立对象
class RingBufTest : public ::testing::Test {
protected:
    // 每条用例开始前自动执行，统一准备初始状态 [10, 20]
    void SetUp() override {
        buf.push(10);
        buf.push(20);
    }
    RingBuffer buf{3}; // 固定容量 3 的被测实例，用例结束时自动析构
};

TEST_F(RingBufTest, PopReturnsFifoOrder) {
    // 前置条件用致命断言 ASSERT_EQ：若 size 不对立刻终止本用例，避免后续误判
    ASSERT_EQ(buf.size(), 2u);
    // 常规字段校验用非致命 EXPECT_EQ：一次跑完暴露全部不符项
    EXPECT_EQ(buf.pop(), 10);
    EXPECT_EQ(buf.pop(), 20);
    EXPECT_TRUE(buf.empty());
}

TEST_F(RingBufTest, OverflowAndUnderflowThrow) {
    buf.push(30); // 此时容量 3 已满
    EXPECT_THROW(buf.push(40), std::overflow_error); // 满队入队必须抛 overflow_error
    buf.pop(); buf.pop(); buf.pop();
    EXPECT_THROW(buf.pop(), std::out_of_range);      // 空队出队必须抛 out_of_range
}
```

```cmake
# CMakeLists.txt 测试接入标准模板（CTest + GTest + ASan/UBSan 门禁）
include(CTest) # 引入 BUILD_TESTING 开关（默认 ON），下游可传 -DBUILD_TESTING=OFF 跳过
if(BUILD_TESTING)
    # 优先复用本机预装的 GoogleTest；找不到再用 FetchContent 拉取锁定版本
    find_package(GTest QUIET)
    if(NOT GTest_FOUND)
        include(FetchContent)
        FetchContent_Declare(
            googletest
            GIT_REPOSITORY https://github.com/google/googletest.git
            GIT_TAG        v1.14.0
            GIT_SHALLOW    TRUE
        )
        set(INSTALL_GTEST OFF CACHE BOOL "" FORCE) # 不把 GTest 混入本项目安装规则
        FetchContent_MakeAvailable(googletest)
    endif()

    include(GoogleTest)
    add_executable(unit_tests tests/ring_buffer_test.cpp)
    # 链接 gtest_main 自动提供 main() 入口（注意不要再自己写 int main()）
    target_link_libraries(unit_tests PRIVATE ring_buffer GTest::gtest_main)

    # 给单元测试叠加 ASan + UBSan 门禁（Linux GCC/Clang 下秒抓越界与 UB）
    if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang|AppleClang")
        target_compile_options(unit_tests PRIVATE
            -g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all
        )
        target_link_options(unit_tests PRIVATE -fsanitize=address,undefined)
    endif()

    # 构建后自动运行 --gtest_list_tests，把每条用例拆成独立 CTest 任务
    gtest_discover_tests(unit_tests)
endif()
```

### 日常高频 CTest 与 GTest 排查命令

```bash
cmake --build build -j                           # 改代码后先重编！（ctest 本身不负责编译）
ctest --test-dir build -N                        # 只列清单不运行，确认拆分用例数
ctest --test-dir build --output-on-failure -j    # 并发全跑，仅失败时吐详细日志（CI 标配）
ctest --test-dir build -R WrapAround -V          # 按正则精准重跑单条失败用例并显示完整 stdout
./build/unit_tests --gtest_shuffle --gtest_repeat=5 # 随机洗牌连跑 5 轮，抓隐式全局状态耦合
```

- **`gtest_discover_tests()` vs `add_test()`**：`add_test()` 把整个二进制当 1 个黑盒任务，不能单条过滤也不能并行；`gtest_discover_tests()` 把每条 `TEST` `TEST_F` 拆成独立任务，支持 `-j` 并行和 `-R` 精确重跑。

---

## 四、外部依赖解耦：Stub Fake Mock 与 GoogleMock

### P131

业务代码若强依赖数据库、网络或系统时间，应通过**依赖注入**抽离为纯虚接口或模板参数。三种测试替身分工如下：

- **Stub（桩）**：只返回写死的固定值，不关心怎么被调用。
- **Fake（伪造实现）**：能工作的轻量内存替代（如用 `std::unordered_map` 模拟数据库）。**工程优先用 Fake 测最终状态与返回值**，重构内部顺序不易碎。
- **Mock（模拟对象）**：额外校验**交互契约**（调用次数与参数）。当某副作用绝对不能发生（如非法输入禁止写磁盘）时，用 GoogleMock 精准锁死：

```cpp
#include <gmock/gmock.h> // GoogleMock 头文件（需链接 GTest::gmock）

struct Writer {
    // 声明可被期待和验证调用次数的模拟方法
    MOCK_METHOD(void, write, (int), ());
};

bool save(Writer& w, int n) {
    if (n < 0) return false; // 非法输入必须提前返回，绝不能触发写入副作用
    w.write(n);
    return true;
}

TEST(Save, RejectNegative) {
    Writer w;
    // 契约：传入负数时，write() 必须被调用 0 次（哪怕参数是任意值 _）
    // 若有人误把 w.write(n) 挪到 if 判断前，即便最终返回 false 也会当场红灯！
    EXPECT_CALL(w, write(testing::_)).Times(0);
    EXPECT_FALSE(save(w, -1));
}

int main(int argc, char** argv) {
    testing::InitGoogleMock(&argc, argv); // 初始化 GMock 与 GTest 参数解析
    return RUN_ALL_TESTS();               // 执行全部已注册用例并返回退出码
}
```

---

## 五、高频踩坑（错对同框）

```cpp
// 错 1：测试间共享可变全局变量，并发或 shuffle 时随机失败
static RingBuffer g_buf{3};
TEST(RingBuf, Case1) { g_buf.push(1); }
TEST(RingBuf, Case2) { EXPECT_EQ(g_buf.pop(), 1); }

// 对：放进 TEST_F 夹具成员变量，每条用例独立构造和销毁
class RingBufTest : public ::testing::Test { protected: RingBuffer buf{3}; };
TEST_F(RingBufTest, PushThenPop) { buf.push(1); EXPECT_EQ(buf.pop(), 1); }

// 错 2：EXPECT_EQ 比浮点或 const char*
EXPECT_EQ(0.1 + 0.2, 0.3);
EXPECT_EQ(get_cstr(), "OK");

// 对：
EXPECT_NEAR(0.1 + 0.2, 0.3, 1e-9);
EXPECT_STREQ(get_cstr(), "OK");
```

- **别忘了重编**：只跑 `ctest` 不会自动重新编译刚改过的源码，务必先 `cmake --build build -j` 再 `ctest`。
- **别同时链 `gtest_main` 又手写 `main()`**：会报 `multiple definition of 'main'`。

---

## 六、记忆锚点速记卡

- **断言口诀**：常规用 `EXPECT_*`，护卫指针用 `ASSERT_*`；浮点用 `NEAR`，C 串用 `STREQ`；辅助函数里的 `ASSERT_*` 外层必包 `ASSERT_NO_FATAL_FAILURE`。
- **三件套命令**：`cmake --build build -j` → `ctest --test-dir build --output-on-failure -j` → 失败用 `-R <名> -V` 或 `--gtest_shuffle --gtest_repeat=5`。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `TEST` `TEST_F` `TEST_P` 三个宏各自用于什么场景？`TEST_F` 如何保证状态隔离？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `TEST` 用于独立普通测试；`TEST_F`（夹具）用于共享初始化清理；`TEST_P`（参数化）用于同一逻辑跑多组输入。每个 `TEST_F` 运行前都会重新 `new` 一个全新夹具实例并调用 `SetUp()`，结束后 `TearDown()` 并 `delete`，彻底避免用例互相污染。

### 2. [易混辨析] `EXPECT_*` 与 `ASSERT_*` 有什么区别？在普通辅助函数里直接写 `ASSERT_*` 会怎样？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `EXPECT_*` 失败只记录并继续执行；`ASSERT_*` 底层包含 `return;`，失败立刻中止当前函数（用于保护前置条件如判空）。若写在 `void helper()` 里失败只会退出 `helper()` 而不会中止外层用例，必须在调用处包裹 `ASSERT_NO_FATAL_FAILURE(helper())`。

### 3. [易混辨析] `add_test()` 与 `gtest_discover_tests()` 有什么区别？跑 `ctest` 为何必加 `--output-on-failure`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `add_test()` 把整个二进制当 1 个黑盒测试项；`gtest_discover_tests()` 构建后自动拆出每条独立用例，支持 `ctest -j` 并发与 `-R` 单条重跑。`--output-on-failure` 在通过时保持简洁、失败时直接吐出期望值与实际值差异和堆栈。

### 4. [基础必答] 比较浮点数和 C 风格字符串为什么不能用 `EXPECT_EQ`？为何不用 `<cassert>` 写单测？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 浮点存在二进制舍入误差（如 `0.1+0.2 != 0.3`），应改用 `EXPECT_NEAR` 或 `EXPECT_DOUBLE_EQ`；对 `const char*` 用 `EXPECT_EQ` 比的是指针地址而非内容，必须用 `EXPECT_STREQ`。`<cassert>` 在 `Release` 定义 `NDEBUG` 后会被整行删空，制造假绿。

### 5. [机制追问] 链接 `GTest::gtest_main` 后为何不用手写 `main()`？如何抓出用例间的隐式耦合？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `GTest::gtest_main` 已提供标准 `main()` 调用 `InitGoogleTest` 和 `RUN_ALL_TESTS()`；各 `TEST*` 宏通过静态全局对象在 `main()` 前完成自注册。抓隐式耦合可用 `./unit_tests --gtest_shuffle --gtest_repeat=5` 打乱顺序多轮复跑，再拿打印的种子复现。

### 6. [易混辨析] 单元测试里的 Stub Fake Mock 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> Stub 返回写死的固定值；Fake 是可工作的轻量内存替代（优先用来测状态与返回值，不易随重构碎裂）；Mock（GoogleMock `EXPECT_CALL`）验证调用次数与参数等交互契约，适合锁死“非法输入禁止写入”等副作用规则。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-07_CMake多目录工程与FetchContent管理]]
- **下一课**：[[ENG-09_Git三棵树快照模型与对象原理]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

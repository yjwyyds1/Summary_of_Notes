## P133

> [!abstract] 定位：第三方库扩展（用到再看）
> **主题**：Catch2 树状 `SECTION` 隔离、`REQUIRE` 与 `CHECK`、`GENERATE`、浮点比较与 CMake 接入
> **核心应用场景**：现代 C++ 轻量级单元测试框架，支持自然语言命名用例、自动展开失败表达式、与 CTest 无缝集成
> **返回主课**：[CPP-37 现代错误处理异常安全 optional 与 variant](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-37_现代错误处理异常安全optional与variant.md>)
> **前后导航**：[P132 Qt事件循环](<P132_Qt事件循环.md>) ← 本篇 → [P134 Orbit采样实验](<P134_Orbit采样实验.md>)

### 一、核心心智与底层机制

#### 1.1 为什么不能只靠 `assert` 做单元测试

`assert` 适合守内部不变式，但拿来做测试框架有三个明显短板：第一条失败进程就立刻中止（看不到后面还有几处坏了）；不展开左右操作数的值；没有用例注册、标签筛选与 CTest 集成报告。

#### 1.2 `TEST_CASE` 与 `SECTION` 的树状重入隔离

初学者最容易误解的一点是：以为同一个 `TEST_CASE` 里的多个 `SECTION` 会像 `if` 块一样从上到下各跑一次。

实际上，**Catch2 会把每个叶子 `SECTION` 当作一条独立路径，从 `TEST_CASE` 第一行开始重新进入一次函数体**。

- 公共准备代码里的**局部自动对象**每条路径都会重新构造与析构，天然隔离。
- 误写成 `static` 的局部变量、全局变量、环境变量和临时文件**不会**自动重置，会跨路径污染。

```mermaid
flowchart TD
    A["Catch2 运行器开始执行 TEST_CASE"] --> B["第 1 轮：重入函数体，构造全新局部 v"]
    B --> C["进入 SECTION push：执行 push_back(7)"]
    C --> D["进入子 SECTION pop：验证弹出 7 且空"]
    D --> E["退出函数体：析构局部 v"]
    E --> F["第 2 轮：重入函数体，再构造全新局部 v"]
    F --> G["跳过已跑完的 push，进入 SECTION empty"]
    G --> H["验证全新 v 仍为空，析构局部 v"]
```

### 二、高频常用 API 与用法逐个拆解

#### 2.1 `TEST_CASE` 标签与嵌套 `SECTION`

- **`TEST_CASE("描述", "[stack][unit]")`**：第一个参数是人类可读名，第二个参数是标签列表，运行时可通过 `./tests "[stack]"` 只跑指定模块。
- **嵌套 `SECTION`**：外层放公共前置动作，内层放互相独立的子场景。注意叶子路径数等于整棵树的叶子数，不要把没有共享前缀的无关用例强行塞在一起。

#### 2.2 `REQUIRE` 与 `CHECK` 断言分级

- **`REQUIRE(expr)`（致命断言）**：失败立即中止当前 `TEST_CASE` 路径。凡是**后续代码依赖这个前提**（如检查指针非空、`v.size() == 1` 后紧接访问 `v[0]`），必须用 `REQUIRE`。
- **`CHECK(expr)`（非致命断言）**：失败记录错误，但继续执行本路径后续断言。适合彼此独立的字段校验，一次运行报出全部差异。
- **常用衍生宏**：`REQUIRE_FALSE`、`CHECK_FALSE`、`REQUIRE_THROWS_AS(expr, ExcType)`、`CHECK_THROWS_AS(expr, ExcType)`、`REQUIRE_NOTHROW(expr)`。

#### 2.3 `GENERATE` 数据驱动参数化

- **`auto x = GENERATE(1, 2, 5);`**：相当于把当前路径再乘以 3 份，分别用 `1` `2` `5` 各重入一次 `TEST_CASE`。
- **易错点（笛卡尔积爆炸）**：如果函数体里有 `GENERATE(1, 2, 3)` 和 `GENERATE(10, 20)`，再加上 2 个兄弟 `SECTION`，总执行次数是 `3 × 2 × 2 = 12` 次。大表驱动推荐改用 `table( ... )` 配合 `GENERATE(table<int, int>({{1, 2}, {3, 4}}))` 或按组合拆开用例。

#### 2.4 浮点比较：`WithinRel` `WithinAbs` 与旧版 `Approx`

二进制浮点（IEEE 754）无法精确表示 `0.1` `0.2`，直接写 `REQUIRE(0.1 + 0.2 == 0.3)` 必然失败。

- **Catch2 v3 推荐 Matchers**（`#include <catch2/matchers/catch_matchers_floating_point.hpp>`）：
  - `REQUIRE_THAT(val, Catch::Matchers::WithinRel(0.3, 1e-6))`：按相对误差比较，适合量级变化大的计算结果。
  - `REQUIRE_THAT(val, Catch::Matchers::WithinAbs(0.0, 1e-9))`：按绝对误差比较，特别适合期望值接近 `0` 的场景（相对误差在 `0` 附近会失效）。
- **Catch2 v2 的 `Approx`**：老项目常见 `CHECK(val == Approx(0.3).epsilon(1e-6))`，Catch2 v3 已将其弱化并建议改用显式 Matchers，避免默认容差语义含糊。

#### 2.5 与 GoogleTest `TEST_F` 对比

| 维度 | Catch2 v3 | GoogleTest（gtest） |
|---|---|---|
| 夹具复用 | `TEST_CASE` 局部代码 + 树状 `SECTION` | 定义类继承 `::testing::Test` 配 `TEST_F` |
| 断言宏 | `REQUIRE` 致命、`CHECK` 非致命 | `ASSERT_*` 致命、`EXPECT_*` 非致命 |
| 参数化 | 内置 `GENERATE` 就地生成 | `TEST_P` + `INSTANTIATE_TEST_SUITE_P` |
| 默认入口 | 链接 `Catch2::Catch2WithMain` | 链接 `GTest::gtest_main` |
| 风格特点 | 轻量自然、少写样板类 | 生态庞大、类组织清晰 |

#### 2.6 CMake `Catch2WithMain` 接入（Catch2 v3）

Catch2 v3 已从早年单头文件拆分成正式静态库，工程上推荐直接链接 `Catch2::Catch2WithMain` 并配合 CTest 自动发现用例：

```cmake
cmake_minimum_required(VERSION 3.16)
project(catch2_demo LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

include(CTest) # 引入 enable_testing() 与 BUILD_TESTING 选项

find_package(Catch2 3 REQUIRED)
add_executable(unit_tests test_stack.cpp)
# Catch2WithMain 自带 main 函数，测试源文件里不要再自己定义 main。
target_link_libraries(unit_tests PRIVATE Catch2::Catch2WithMain)

# 注册每个 TEST_CASE 到 CTest，运行 ctest --output-on-failure 可逐条查看结果。
include(Catch)
catch_discover_tests(unit_tests)
```

> 兼容提示：若维护的是老版本 Catch2 v2（如 `2.13.x`），需要 `#define CATCH_CONFIG_MAIN` 并 `#include <catch2/catch.hpp>`，CMake 链接 `Catch2::Catch2`。

### 三、完整可抄用的实战代码模板（带详细中文注释）

#### 3.1 真实 Catch2 v3 实战写法

```cpp
#include <catch2/catch_test_macros.hpp>                  // TEST_CASE SECTION REQUIRE CHECK
#include <catch2/generators/catch_generators.hpp>        // GENERATE
#include <catch2/matchers/catch_matchers_floating_point.hpp> // WithinRel WithinAbs
#include <stdexcept>                                     // std::out_of_range
#include <vector>                                        // std::vector

// 精简被测栈，演示异常边界与状态变化。
class BoundedStack {
public:
    explicit BoundedStack(std::size_t cap) : cap_(cap) {}

    void push(int v) {
        if (data_.size() >= cap_) {
            throw std::out_of_range("stack full");
        }
        data_.push_back(v);
    }

    int pop() {
        if (data_.empty()) {
            throw std::out_of_range("stack empty");
        }
        const int top = data_.back();
        data_.pop_back();
        return top;
    }

    std::size_t size() const { return data_.size(); }
    bool empty() const { return data_.empty(); }
    int top() const { return data_.back(); }

private:
    std::size_t cap_;
    std::vector<int> data_;
};

TEST_CASE("BoundedStack 核心行为隔离", "[stack][unit]") {
    // 局部自动变量：每条叶子 SECTION 都会重新构造一个全新的容量 2 的空栈。
    // 严禁在这里写 static BoundedStack s(2); 否则分支之间会互相污染。
    BoundedStack s(2);

    SECTION("空栈边界") {
        CHECK(s.empty());
        CHECK(s.size() == 0);
        // 断言必须抛出指定异常类型。
        REQUIRE_THROWS_AS(s.pop(), std::out_of_range);
    }

    SECTION("压栈后可弹出") {
        s.push(7);
        // 致命断言守前提：若 size 不为 1，立即中止本路径，避免下一行 s.top() 越界 UB。
        REQUIRE(s.size() == 1);
        CHECK(s.top() == 7);

        SECTION("再压满触发溢出保护") {
            s.push(9);
            REQUIRE(s.size() == 2);
            CHECK_THROWS_AS(s.push(11), std::out_of_range);
        }

        SECTION("弹出后恢复为空") {
            CHECK(s.pop() == 7);
            CHECK(s.empty());
        }
    }
}

TEST_CASE("数据驱动与浮点误差比较", "[math]") {
    const int factor = GENERATE(1, 2, 5);
    const double actual = (0.1 + 0.2) * factor;
    const double expected = 0.3 * factor;

    // 使用相对误差比较，避免 IEEE 754 尾数误差导致 == 误报失败。
    REQUIRE_THAT(actual, Catch::Matchers::WithinRel(expected, 1e-12));
    // 期望值接近 0 时应使用绝对误差比较。
    REQUIRE_THAT(actual - expected, Catch::Matchers::WithinAbs(0.0, 1e-12));
}
```

#### 3.2 纯标准 `C++17` 等价机制模拟（无需安装 Catch2）

下面代码用纯标准库重现 Catch2 `SECTION` 隔离运行、断言分级与 `static` 状态污染的区别，可直接编译验证。

```cpp
#include <cassert>  // assert
#include <cmath>    // std::abs std::max
#include <iostream> // std::cout
#include <vector>   // std::vector

// 模拟单个测试路径的独立夹具执行。
struct MiniReport {
    int checks_failed = 0;
    bool aborted = false;

    // 模拟 CHECK：记录失败，但继续执行后续独立断言。
    void check(bool cond, const char* name) {
        if (!cond) {
            ++checks_failed;
            std::cout << "[CHECK FAIL] " << name << '\n';
        }
    }

    // 模拟 REQUIRE：记录失败并标记中止，阻止后续危险代码继续运行。
    bool require(bool cond, const char* name) {
        if (!cond) {
            ++checks_failed;
            aborted = true;
            std::cout << "[REQUIRE FAIL] " << name << '\n';
            return false;
        }
        return true;
    }
};

// 相对误差比较（WithinRel 思路）与绝对误差比较（WithinAbs 思路）。
bool within_rel(double a, double b, double rel_tol) {
    const double scale = std::max(std::abs(a), std::abs(b));
    return std::abs(a - b) <= rel_tol * scale;
}

bool within_abs(double a, double b, double abs_tol) {
    return std::abs(a - b) <= abs_tol;
}

// 模拟两轮重入执行同一个 TEST_CASE：每轮传入“局部新建容器”还是“污染的共享容器”。
void run_case(int branch_id, std::vector<int>& fixture, MiniReport& rep) {
    if (branch_id == 0) {
        fixture.push_back(7);
        // 致命前提：若大小不为 1，立刻 return，绝不访问 fixture[0]。
        if (!rep.require(fixture.size() == 1, "size == 1")) {
            return;
        }
        rep.check(fixture[0] == 7, "front == 7");
    } else {
        rep.check(fixture.empty(), "fixture empty on fresh branch");
    }
}

int main() {
    // 1. 隔离模式（模拟局部自动对象）：每条路径新建独立 vector。
    MiniReport ok_report;
    for (int branch : {0, 1}) {
        std::vector<int> fresh_v;
        run_case(branch, fresh_v, ok_report);
    }
    assert(ok_report.checks_failed == 0);

    // 2. 污染模式（模拟误加 static 或共享全局容器）：分支 1 看到分支 0 留下的 7。
    MiniReport bad_report;
    std::vector<int> shared_v;
    for (int branch : {0, 1}) {
        run_case(branch, shared_v, bad_report);
    }
    assert(bad_report.checks_failed == 1); // 第二分支必然失败

    // 3. 浮点比较对比：直接 == 会失败，WithinRel 与 WithinAbs 通过。
    const double sum = 0.1 + 0.2;
    assert(sum != 0.3);
    assert(within_rel(sum, 0.3, 1e-12));
    assert(within_abs(sum - 0.3, 0.0, 1e-12));

    std::cout << "Catch2 isolation simulation ok\n";
}
```

### 四、生产最常踩的 3 个坑（错对同框）

#### 坑 1：夹具误写成 `static` 或依赖全局状态

```cpp
// 错误：branch 2 仍拿着 branch 1 留下的元素，单独跑能过，整套跑就红。
TEST_CASE("polluted") {
    static std::vector<int> v;
    SECTION("push") { v.push_back(1); REQUIRE(v.size() == 1); }
    SECTION("empty") { CHECK(v.empty()); } // 失败！
}

// 正确：保持局部自动变量，让每轮重入重新构造干净夹具。
TEST_CASE("isolated") {
    std::vector<int> v;
    SECTION("push") { v.push_back(1); REQUIRE(v.size() == 1); }
    SECTION("empty") { CHECK(v.empty()); } // 通过
}
```

#### 坑 2：用非致命 `CHECK` 保护下标访问或解引用

```cpp
// 错误：如果 v 为空，CHECK 只记账不退出，下一行 v[0] 直接触发越界崩溃。
CHECK(v.size() == 1);
CHECK(v[0] == 7);

// 正确：后续代码依赖的前置条件必须用 REQUIRE 守门。
REQUIRE(v.size() == 1);
CHECK(v[0] == 7);
```

#### 坑 3：浮点直接用 `==`，或链接了 `Catch2WithMain` 又自己写 `main`

```cpp
// 错误：IEEE 754 精度误差必然导致失败；且自带 main 会与 Catch2WithMain 重定义冲突。
REQUIRE(0.1 + 0.2 == 0.3);
// int main() { ... }  // 链接 Catch2::Catch2WithMain 时编译报错

// 正确：用 WithinRel WithinAbs 比较浮点，把 main 交给 Catch2WithMain 托管。
REQUIRE_THAT(0.1 + 0.2, Catch::Matchers::WithinRel(0.3, 1e-12));
```

### 五、记忆锚点与高频问答

#### 记忆锚点

- **`SECTION` 是重入不是顺序**；局部自动变量天然重置，`static` 与全局状态必污染。
- **`REQUIRE` 守前提，`CHECK` 查并列**；后面要取下标或解引用，前面一律 `REQUIRE`。
- **`GENERATE` 与兄弟 `SECTION` 会相乘**；注意组合数膨胀。
- **非零浮点用 `WithinRel`，近零浮点用 `WithinAbs`**；CMake 接 v3 直接链 `Catch2::Catch2WithMain`。

#### 高频问答（先自己想，再展开核对）

**1. 同一个 `TEST_CASE` 中两个兄弟 `SECTION` 为什么看不到对方对局部 `std::vector` 的修改？**

> [!answer]- 展开参考答案
> Catch2 按叶子路径多次重新进入 `TEST_CASE` 函数体。第一条分支执行完毕并析构局部对象后，运行器会重新进入函数从头执行准备代码，因此第二条分支拿到的是全新构造的空容器。

**2. 如果把 `REQUIRE(v.size() == 1)` 误写成 `CHECK(v.size() == 1)` 会怎样？**

> [!answer]- 展开参考答案
> `CHECK` 失败后只记录错误、不中止当前路径，程序会继续执行后面的 `v[0]`。当容器实际为空时，这会触发越界未定义行为甚至段错误，掩盖原本清晰的断言失败信息。

**3. 一个 `TEST_CASE` 里同时写 `GENERATE(1, 2)` 和 2 个兄弟 `SECTION`，函数体一共执行几次？**

> [!answer]- 展开参考答案
> 4 次（`2 × 2`）。Catch2 对参数生成器和分支树取笛卡尔积，每个生成器值都会完整跑遍所有叶子 `SECTION` 路径。

**4. Catch2 v3 中为什么推荐 `WithinRel` 和 `WithinAbs`，而不是直接 `==`？**

> [!answer]- 展开参考答案
> 浮点二进制表示存在舍入误差，例如 `0.1 + 0.2` 并不严格等于 `0.3`，用 `==` 会误报。`WithinRel` 按相对比例容差比较常规非零数；`WithinAbs` 按绝对差值比较接近 `0` 的数，因为当真值为 `0` 时相对误差会失效。

**5. Catch2 的 `SECTION` 和 GoogleTest 的 `TEST_F` 夹具模型主要差异在哪里？**

> [!answer]- 展开参考答案
> GoogleTest 把共享准备和清理写成继承 `::testing::Test` 的类及 `SetUp` `TearDown` 成员函数，每个 `TEST_F` 实例化一次；Catch2 则直接在普通函数体顶部写局部准备代码，通过多轮重入自动利用 C++ 构造和析构做隔离，样板代码更少，但要格外提防误写 `static`。

**6. 怎么确认自己写的单元测试不是“永远通过的假测试”？**

> [!question]- 展开推理
> 做一次可逆故障注入：先临时让被测函数少插一个元素，确认 `REQUIRE(size == 1)` 报错且不会继续执行 `top()` 崩溃；恢复后再改成插入错误值 `8`，确认大小断言通过而 `CHECK(top == 7)` 准确报错。两轮对照即可证明断言真正守住了合同。

#### 自测记录（0–3 分）

| 题号 | 主题 | 分值（0 没头绪 1 模糊 2 基本答出 3 透彻） |
|---|---|---|
| Q1 | `SECTION` 重入隔离机制 | `0 1 2 3` |
| Q2 | `REQUIRE` 与 `CHECK` 选型 | `0 1 2 3` |
| Q3 | `GENERATE` 笛卡尔积 | `0 1 2 3` |
| Q4 | `WithinRel` `WithinAbs` 选型 | `0 1 2 3` |
| Q5 | Catch2 vs GoogleTest | `0 1 2 3` |
| Q6 | 故障注入验证假测试 | `0 1 2 3` |

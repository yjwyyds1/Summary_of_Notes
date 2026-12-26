---
id: CPP-18
title: 左右值分类、移动构造与 std::move 真相
aliases:
  - CPP-18
  - 左右值
  - 值类别
  - std::move
  - 移动语义
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective Modern C++》Item 23, 25"
  - "《C++ Move Semantics - The Complete Guide》Ch.1-4"
  - "《C++ Primer (5th)》Ch.13.6"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-17_析构拷贝控制与三五零法则]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - value-categories
  - move-semantics
  - std-move
  - interview-high-freq
---

# CPP-18：左右值分类、移动构造与 `std::move` 真相

> [!abstract] 本课定位
> - **核心目标**：面试超高频核心课！建立精确的 **lvalue xvalue prvalue** 值类别直觉，揭穿 **`std::move` 不搬运任何字节**的底层真相，攻克四大最常考陷阱：**具名右值引用是左值**、**`const` 对象 `move` 退化拷贝**、**`noexcept` 决定 `vector` 扩容走移动还是拷贝**、以及 **`return std::move(local)` 破坏 NRVO**。
> - **先修**：[[CPP-15_RAII资源获取即初始化与异常栈展开]] · [[CPP-17_析构拷贝控制与三五零法则]]
> - **课程地图**：[模块 README](<../README.md>) ｜ **上一课**：[[CPP-14_文件流状态位与C++20_std_format]] ｜ **下一课**：[[CPP-19_运算符重载规范与C++20三路比较]]

---

## 一、值类别是“表达式”的属性，不是变量类型

不要再背“左值在等号左边、右值在右边”（`const int c = 1;` 是左值却不能放左边）。现代 C++ 用两个正交问题给**表达式**分类：

- **有持久身份（Identity）吗？**（能取地址 `&expr` 吗？）
- **允许被移动（Movable）吗？**（资源可以被窃取走吗？）

```mermaid
flowchart TD
    E["表达式（Expression）"] --> GL["泛左值 glvalue（有身份）"]
    E --> R["右值 rvalue（可移动）"]
    GL --> LV["左值 lvalue（有身份，不可随便移动：如变量名 s、\"hi\"）"]
    GL --> XV["将亡值 xvalue（有身份，允许移动：如 std::move(s)）"]
    R --> XV
    R --> PR["纯右值 prvalue（无身份，即将构造新值：如 42、a+b、返回值的函数调用）"]
```

记住几个最常考的实例：
- **字符串字面量 `"hi"`**：是 **左值（lvalue）**！它存在静态数据区有固定地址。
- **`std::string{"hi"}`**：是 **纯右值（prvalue）**。
- **`std::move(s)`**：是 **将亡值（xvalue）**。
- **具名右值引用 `void f(std::string&& s)` 中的 `s`**：虽然类型是 `std::string&&`，但在函数体里写出名字 `s` 时是 **左值（lvalue）**！

---

## 二、`std::move` 的真相：零指令的类型转换

定义在 `<utility>`（C++11）中的 `std::move` 本质只有一行：

```cpp
template <typename T>
constexpr std::remove_reference_t<T>&& move(T&& t) noexcept {
    return static_cast<std::remove_reference_t<T>&&>(t);
}
```

它**不移动一个字节、不销毁源对象、也不生成运行期搬运指令**。它只是贴一张标签：“这个表达式是 xvalue，允许重载决议优先匹配 `T&&` 移动构造/赋值。”真正搬运指针的是接收方的移动函数。

如果只单独写一行 `std::move(s);` 却没有任何对象来构造或赋值接手，`s` 原封不动！

### 移后对象（Moved-from Object）处于什么状态？

标准库类型被移动后处于 **“有效但未指明状态”（Valid but Unspecified State）**：
- **可以**：安全析构、重新赋值（`s = "next";`）、调用无前提的 `clear()`。
- **禁止**：假定它的 `size() == 0` 或内容为空，更不能直接读 `v[0]`。

---

## 三、四大面试高频陷阱与完整对照代码

下面的代码把四个高频考点一次串透：

```cpp
#include <iostream>   // std::cout
#include <string>     // std::string
#include <utility>    // std::move
#include <vector>     // std::vector

template <bool IsNoexcept>
struct Widget {
    std::string name;
    explicit Widget(std::string n) : name(std::move(n)) {}
    Widget(const Widget& o) : name(o.name) {
        std::cout << "  [CopyCtor] " << name << '\n';
    }
    // 只有 noexcept(true) 时，std::vector 扩容才会走移动（依赖 std::move_if_noexcept）
    Widget(Widget&& o) noexcept(IsNoexcept) : name(std::move(o.name)) {
        std::cout << "  [MoveCtor noexcept=" << IsNoexcept << "] " << name << '\n';
    }
};

// 陷阱 2：具名右值引用形参 s 在函数体内是左值！
void consume(std::string&& s) {
    std::string a = s;            // 拷贝！s 不会被掏空
    std::cout << "after copy a=s, s.empty=" << s.empty() << '\n';
    std::string b = std::move(s); // 显式 move 才是最后一次移交
    std::cout << "after move(s), b=" << b << " s.empty=" << s.empty() << '\n';
}

// 陷阱 4：返回局部变量千万不要写 return std::move(local);
struct Heavy {
    explicit Heavy() { std::cout << "  [Ctor]\n"; }
    Heavy(const Heavy&) { std::cout << "  [CopyCtor]\n"; }
    Heavy(Heavy&&) noexcept { std::cout << "  [MoveCtor]\n"; }
};

Heavy make_good() {
    Heavy h;
    return h; // 允许 NRVO（具名返回值优化）：直接在调用方栈帧构造，0 拷贝 0 移动
}

Heavy make_bad() {
    Heavy h;
    return std::move(h); // 反优化！阻止 NRVO，强行多出一次 MoveCtor（-Wpessimizing-move 会告警）
}

int main() {
    // 1. 验证 noexcept 决定 vector 扩容搬迁策略
    std::cout << "--- 1a. vector realloc WITHOUT noexcept ---\n";
    std::vector<Widget<false>> v1;
    v1.reserve(1);
    v1.emplace_back("A");
    v1.emplace_back("B"); // 搬迁 "A" -> 走 CopyCtor！

    std::cout << "--- 1b. vector realloc WITH noexcept ---\n";
    std::vector<Widget<true>> v2;
    v2.reserve(1);
    v2.emplace_back("A");
    v2.emplace_back("B"); // 搬迁 "A" -> 走 MoveCtor！

    // 2. 具名右值引用是左值
    std::cout << "--- 2. named rvalue ref is lvalue ---\n";
    consume(std::string{"hello_long_string_payload"});

    // 3. const 对象调 std::move 静默退化为拷贝
    //    因为 std::move 不去掉 const，产出的 const Widget&& 无法绑定非 const Widget&&
    std::cout << "--- 3. const + std::move trap ---\n";
    const Widget<true> cw{"ConstBox"};
    Widget<true> copy_cw = std::move(cw); // 静默走 CopyCtor！

    // 4. NRVO 对比（开启 -Wpessimizing-move 可在编译期直接抓到 make_bad）
    std::cout << "--- 4a. make_good (NRVO) ---\n";
    Heavy g = make_good();
    std::cout << "--- 4b. make_bad (std::move broke NRVO) ---\n";
    Heavy b = make_bad();
    return 0;
}
```

典型输出（GCC 13，`-std=c++20 -O2`）：

```text
--- 1a. vector realloc WITHOUT noexcept ---
  [CopyCtor] A
--- 1b. vector realloc WITH noexcept ---
  [MoveCtor noexcept=1] A
--- 2. named rvalue ref is lvalue ---
after copy a=s, s.empty=0
after move(s), b=hello_long_string_payload s.empty=1
--- 3. const + std::move trap ---
  [CopyCtor] ConstBox
--- 4a. make_good (NRVO) ---
  [Ctor]
--- 4b. make_bad (std::move broke NRVO) ---
  [Ctor]
  [MoveCtor]
```

> [!tip] 顺带预告：`std::move` vs `std::forward`
> - `std::move`：**无条件**转成右值。
> - `std::forward<T>(arg)`（`<utility>`）：**有条件**转发，仅当实参原本是右值时才保持右值，配合未限定类型推导 `T&&`（万能引用/转发引用）与引用折叠规则实现完美转发（详讲见 [[CPP-31_万能引用引用折叠与std_forward完美转发]]）。
> - `std::move` 也不保证零成本：例如处于 SSO 栈内缓冲区的短 `std::string`，移动依然需要拷贝那十几个字节。

---

## 四、补充专题（P053）

### P053

> [!note]- 可选补充（P053）：`decltype(x)` vs `decltype((x))` 的关键差别
> 配合 `<type_traits>` 的 `std::is_same_v<T, U>`（C++17）：
> - `decltype(x)`（无括号）：得到变量 `x` 的**声明类型**（`int`）。
> - `decltype((x))`（加括号）：按**表达式值类别**推导，具名左值 `(x)` 得到**引用类型 `int&`**！
> - **大坑**：写 `decltype(auto) f() { int x = 1; return (x); }` 会返回对局部变量的悬空引用！
>
> ```cpp
> #include <cassert>
> #include <type_traits>
>
> int main() {
>     int x = 2;
>     decltype(x) a = x;    // int（独立副本）
>     decltype((x)) b = x;  // int&（x 的别名）
>     static_assert(std::is_same_v<decltype(b), int&>);
>     b = 7;
>     assert(a == 2 && x == 7);
> }
> ```

延伸链接：[P101 Clang与LLVM中间表示](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-01_编译链接四阶段与nm_objdump符号透视.md#P101>)

---

## 五、记忆锚点速记卡

- **双轴分类**：lvalue（有身份、不可随手移）；xvalue（有身份、可移，`std::move`）；prvalue（无身份、可移，字面量 `42`、`a+b`）。
- **`std::move`**：无运行期成本的类型转换，**不去 `const`**，本身不消费对象。
- **四句避坑口诀**：
  1. 具名 `T&&` 形参是左值，继续转交要再 `move`。
  2. `const` 对象 `move` 静默退化拷贝。
  3. 移动构造必加 `noexcept`，否则 `vector` 扩容走拷贝（`std::move_if_noexcept`）。
  4. 返回局部对象绝不写 `return std::move(local);`（破坏 NRVO，`-Wpessimizing-move` 会告警）。
- **参考**：[forward](https://github.com/cplusplus/draft/blob/n4861/source/utilities.tex#L278)

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 怎么精确区分 lvalue、xvalue 和 prvalue？字符串字面量 `"hi"` 是左值还是右值？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 看表达两个属性：是否有持久身份（能否 `&expr`）与是否允许移动。lvalue 有身份不随手移（变量名、`*p`、字符串字面量 `"hi"`）；xvalue 有身份且允许移（`std::move(x)`）；prvalue 无身份即将生成新值（`42`、`a+b`）。

### 2. [机制追问] `std::move` 底层做了什么？它真的移动了内存吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 没有。`std::move` 只是无条件 `static_cast<std::remove_reference_t<T>&&>(t)` 编译期转换，不产生搬运字节的指令。真正的资源窃取发生在接收方的移动构造函数或移动赋值运算符中。

### 3. [易混辨析] 为什么 `void sink(std::string&& s)` 函数体内直接用 `s` 是左值？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> C++ 铁律：任何**具名变量**（包括具名右值引用）作为表达式出现时都是左值。防止同一变量在函数内第一次使用就被掏空导致后续读到空值。因此在最后一次转交时需显式写 `std::move(s)`。

### 4. [笔试必考] 对 `const std::string s` 调 `std::move(s)` 会发生什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `std::move` 不会去掉 `const`，返回的是 `const std::string&&`。非 `const` 的移动构造 `std::string(std::string&&)` 无法绑定它，最终**静默退化为拷贝构造 `std::string(const std::string&)`**。

### 5. [机制追问] 为什么移动构造函数建议加 `noexcept`？`return std::move(local);` 为什么是反优化？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `std::vector` 扩容通过 `std::move_if_noexcept` 分派，只有移动构造为 `noexcept` 才走移动，否则退化深拷贝以维持强异常保证。`return std::move(local);` 会把返回表达式变成 xvalue 从而**阻止 NRVO**（具名返回值优化），把零次拷贝/移动强行变成一次移动；GCC Clang `-Wpessimizing-move` 会告警。

### 6. [基础必答] 移后源对象处于什么状态？`decltype(x)` 与 `decltype((x))` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 标准库对象移动后处于“有效但未指明状态”，可安全析构或重新赋值，但不可假定为空或直接读 `[0]`。`decltype(x)` 得到声明类型（如 `int`），`decltype((x))` 按表达式值类别得到左值引用（如 `int&`）；慎配 `decltype(auto)` 返回局部量。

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

## 学习记录

- [ ] 能用“有身份”与“可移动”双轴区分 lvalue xvalue prvalue，准确说出 `decltype(x)` 与 `decltype((x))` 差异。
- [ ] 牢记 `std::move` 四大陷阱：具名右值引用是左值、`const` 退化拷贝、`noexcept` 影响 `vector` 扩容、`return std::move(local)` 破坏 NRVO。
- [ ] 清楚移后对象处于有效但未指明状态，重新使用前先重新赋值。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-14_文件流状态位与C++20_std_format]]
- **下一课**　[[CPP-19_运算符重载规范与C++20三路比较]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

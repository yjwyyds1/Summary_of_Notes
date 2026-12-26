---
id: CPP-30
title: 类模板特化、偏特化与非类型模板参数（NTTP）
aliases:
  - CPP-30
  - 类模板特化与偏特化
  - 非类型模板参数
  - NTTP
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++ Templates: The Complete Guide (2nd Ed.) Ch.3, Ch.16"
  - "Effective Modern C++ Item 1"
  - "ISO/IEC 14882:2020 (C++20) [temp.param], [temp.class.spec]"
prerequisites:
  - "[[CPP-08_std_array定长数组与C数组退化陷阱]]"
  - "[[CPP-16_class封装类不变量初始化列表与explicit]]"
  - "[[CPP-19_运算符重载规范与C++20三路比较]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - template
  - specialization
  - nttp
  - cpp20
---

# CPP-30：类模板特化、偏特化与非类型模板参数（NTTP）

> [!abstract] 本课定位
> - **核心目标**：掌握模板两大参数（类型参数与非类型模板参数 NTTP）、主模板 偏特化 全特化匹配优先级（含 `const int*` vs `int* const` 与交集二义性）、**函数模板为何不能偏特化及全特化被重载截胡陷阱**、模板为何通常放头文件与两阶段名称查找、C++20 结构化类型与浮点 NTTP，以及 `std::vector<bool>` 反面教材。
> - **先修**：[[CPP-08_std_array定长数组与C数组退化陷阱]] · [[CPP-16_class封装类不变量初始化列表与explicit]] · [[CPP-19_运算符重载规范与C++20三路比较]]。
> - **本课暂不展开**：参数包折叠与 `if constexpr`（见 `CPP-32`）、`Concepts` 约束（见 `CPP-33`）。
> - **上一课**：[[CPP-29_临时对象延长与RVO_NRVO必消拷贝]] ｜ **下一课**：[[CPP-31_万能引用引用折叠与std_forward完美转发]]

---

## 一、尖括号里的两类参数：类型参数与 NTTP

`template <class T, std::size_t N>` 同时包含：

- **类型参数** `T`（`class` 与 `typename` 在此处等价）。
- **非类型模板参数（NTTP）** `N`：一个在**编译期**就参与构成类型身份的常量值。例如 `std::array<int, 3>` 和 `std::array<int, 4>` 是**两个完全不同的类型**。

```cpp
#include <array>   // std::array<T, N>（固定长度数组，携带编译期长度 N）
#include <cassert> // assert
#include <cstddef> // std::size_t

// 编译器看到 std::array<int, 3> 时，自动推导出 T = int, N = 3
template <class T, std::size_t N>
long long sum(const std::array<T, N>& arr) {
    long long total = 0;
    for (const auto& value : arr) {
        total += value;
    }
    return total;
}

int main() {
    std::array<int, 3> a{1, 2, 3};
    assert(sum(a) == 6);
    return 0;
}
```

### C++17 vs C++20 NTTP 能力演进

- **C++17 及以前**：NTTP 主要限于整型、枚举、指针/引用等。
- **C++20 新增**：允许**浮点数**和**结构化类型（Structural Type）**的字面类（所有非静态数据成员必须 `public` 且非 `mutable`）作为 NTTP。

```cpp
#include <concepts> // std::same_as（C++20）
#include <cstddef>  // std::size_t
#include <iostream> // std::cout

// 结构化类型：若把 struct 改成 class（成员变 private），编译立刻报错
template <std::size_t N>
struct FixedString {
    char data[N]{};
    constexpr FixedString(const char (&str)[N]) noexcept {
        for (std::size_t i = 0; i < N; ++i) data[i] = str[i];
    }
};

template <FixedString Tag, double Scale>
struct MetricsPipe {
    static double apply(double v) {
        std::cout << '[' << Tag.data << "] ";
        return v * Scale;
    }
};

template <double V> struct FloatBox {};

int main() {
    std::cout << MetricsPipe<"latency", 2.5>::apply(10.0) << '\n';
    // 浮点 NTTP 按位模式区分：+0.0 与 -0.0 会生成两个不同的类型（输出 false）
    static_assert(!std::same_as<FloatBox<+0.0>, FloatBox<-0.0>>);
    return 0;
}
```

---

## 二、类模板特化：主模板、偏特化与全特化的匹配顺序

特化用来针对特定类型或类型形状提供专属实现。选择顺序如下：

```mermaid
flowchart TD
    IN["给定具体模板实参（不做隐式类型转换）"] --> F["有无精确匹配的全特化?"]
    F -->|"有"| UF["选用全特化"]
    F -->|"无"| P["收集所有匹配的偏特化"]
    P --> P0{"命中个数"}
    P0 -->|"0 个"| PRIM["回退使用主模板"]
    P0 -->|"1 个"| UP["选用该偏特化"]
    P0 -->|"多个"| ORD["按偏序比较哪个更受限（如 const T* 比 T* 更具体）"]
    ORD -->|"唯一胜出"| UP
    ORD -->|"无法分高下"| ERR["编译报错：二义性 Ambiguous"]
```

```cpp
#include <iostream> // std::cout
#include <string>   // std::string

// 1. 主模板：兜底匹配所有未被特化的类型
template <typename T>
struct Inspector {
    static std::string kind() { return "Primary"; }
};

// 2. 偏特化 A：匹配所有指针形状 T*
template <typename T>
struct Inspector<T*> {
    static std::string kind() { return "Partial <T*>"; }
};

// 3. 偏特化 B：比 T* 更受限，专门匹配底层只读指针 const T*
template <typename T>
struct Inspector<const T*> {
    static std::string kind() { return "Partial <const T*>"; }
};

// 4. 全特化：所有参数完全具体化，优先级最高
template <>
struct Inspector<double> {
    static std::string kind() { return "Full <double>"; }
};

int main() {
    std::cout << Inspector<char>::kind()       << '\n'; // Primary
    std::cout << Inspector<int*>::kind()       << '\n'; // Partial <T*>
    std::cout << Inspector<const int*>::kind() << '\n'; // Partial <const T*>（更受限胜出）
    std::cout << Inspector<int* const>::kind() << '\n'; // Primary！（顶层 const 在指针自身）
    std::cout << Inspector<double>::kind()     << '\n'; // Full <double>
    return 0;
}
```

### 笔试易错点：`const int*` vs `int* const` 与交集二义性

- **`const int*`**（底层 `const`，指向只读整数的指针）：能匹配 `T*`（`T = const int`）和 `const T*`（`T = int`），按偏序规则选 **`const T*`**。
- **`int* const`**（顶层 `const`，指针本身不可改）：最外层多了一个 `const`，不匹配未限定的 `T*` 模式，回退**主模板**。
- **交集二义性**：若对 `Pair<T, U>` 同时写了 `Pair<T, int>` 和 `Pair<int, U>`，实例化 `Pair<int, int>` 时两个偏特化同样具体，直接报错；解法是补全交集全特化 `template <> struct Pair<int, int> { ... };`。
- **不会做隐式转换匹配**：`int*` 虽然能隐式转成 `void*`，但 `Kind<int*>` 绝不会命中 `Kind<void*>` 全特化。

---

## 三、面试超级陷阱：函数模板不能偏特化！

1. **语法上禁止函数模板偏特化**：写 `template <typename T> void f<T*>(T* p)` 会直接编译报错。
2. **函数模板全特化不参与第一轮重载决议！** 它只依附于自己特化的那个主模板。看下面这段面试常考的“截胡”代码：

```cpp
#include <iostream> // std::cout

// ❌ 反例：全特化依附于旧主模板 bad_print(T)，会被后面的重载 bad_print(T*) 截胡！
template <typename T> void bad_print(T)          { std::cout << "[bad] Primary T\n"; }
template <>           void bad_print<int*>(int*) { std::cout << "[bad] FullSpec int*\n"; }
template <typename T> void bad_print(T*)         { std::cout << "[bad] Overload T*\n"; }

// ✅ 正解：把分派逻辑转发给类模板的静态方法（类模板同时支持全特化与偏特化！）
template <typename T> struct PrintImpl       { static void run(T)    { std::cout << "[ok ] Primary T\n"; } };
template <typename T> struct PrintImpl<T*>   { static void run(T*)   { std::cout << "[ok ] Partial T*\n"; } };
template <>           struct PrintImpl<int*> { static void run(int*) { std::cout << "[ok ] FullSpec int*\n"; } };

template <typename T>
void good_print(T val) { PrintImpl<T>::run(val); }

int main() {
    int x = 10;
    bad_print(&x);  // 输出 [bad] Overload T*！全特化被跳过！
    good_print(&x); // 输出 [ok ] FullSpec int*！精准命中！
    return 0;
}
```

现代 C++ 定制函数行为的推荐顺序：**普通重载** → **`if constexpr`（C++17）** → **`requires` 约束（C++20）** → **转发类模板静态方法**，尽量不要写函数模板全特化。

---

## 四、模板放头文件的原因、两阶段 lookup 与反面教材

### 1. 为什么模板实现通常写在头文件？

模板本身不是机器码，而是生成代码的蓝图。C++ 按单个 `.cpp`（翻译单元）独立编译，调用点必须看到完整定义才能实例化出目标类型符号；若藏在 `.cpp` 里，链接阶段会报 `undefined reference`（除非类型集合固定并在 `.cpp` 里写了显式实例化 `template void foo<int>();`）。

### 2. 两阶段名称查找（Two-Phase Lookup）与常见语法坑

- **定义阶段**：先检查不依赖模板参数 `T` 的语法和普通名字。
- **实例化阶段**：得知具体 `T` 后再检查依赖名。
- **两个经典必错写法**：
  - 访问依赖嵌套类型须加 `typename`（如 `typename T::value_type x;`）。
  - 继承依赖模板参数的基类（如 `Derived<S> : public Base<S>`）时，调用基类成员须写 **`this->member()`** 或 `Base<S>::member()`，否则第一阶段查找会找不到。
- **类模板不能按参数个数重载**：同时写 `template <class T> class Pair` 和 `template <class T, class S> class Pair` 会报重定义；应改用默认模板参数 `template <class T, class S = T> class Pair`。

### 3. 反面教材：`std::vector<bool>`

标准库对 `std::vector<bool>` 做了全特化，底层按位（bit）打包压缩存储。副作用是：

- `operator[]` 返回的是**临时代理对象**，不是真实的 `bool&`，因此 `bool& r = vb[0];` 无法编译。
- `auto x = vb[0];` 推导成代理类型而非 `bool`。
- 多线程写不同下标 `vb[0]` `vb[1]` 时，因共享同一字节而触发数据竞争。

需要位集合时优先选 `std::bitset<N>`（`<bitset>`，定长）或 `std::vector<std::uint8_t>`。

---

## 五、常用 `<type_traits>` 与 `__cplusplus` 宏速查

- `<type_traits>` 中 `*_t` 类型别名始于 C++14，`*_v` 布尔变量模板始于 **C++17**，`std::remove_cvref_t<T>` 始于 **C++20**。
- **查指针别忘去引用**：`std::is_pointer_v<int*&>` 是 **`false`**，须写 `std::is_pointer_v<std::remove_reference_t<T>>`。
- **`remove_cv_t` 只去顶层限定**：不会剥离 `const int*` 中被指对象的 `const`。

| `__cplusplus` 值 | 对应标准 | 本课关键特性 |
| :--- | :--- | :--- |
| `>= 202002L` | C++20 | 结构化字面类 NTTP、浮点 NTTP、`<concepts>`、`remove_cvref_t` |
| `201703L` | C++17 | `*_v` 类型萃取、`std::optional`、CTAD |
| `201402L` | C++14 | `*_t` 类型萃取、`std::make_unique` |
| `201103L` | C++11 | 基础模板萃取、`unique_ptr`、`static_assert` |

> [!note] Windows MSVC 提示
> MSVC 默认把 `__cplusplus` 报告为旧值 `199711L`，需加编译参数 `/Zc:__cplusplus` 才能得到真实标准版本号。

---

## 六、扩展案例与易错对照

### P017

> [!note]- 可选补充（P017）：一次调用同时发生静态重载与动态虚派发
> - 若 `B& b = d;`，调用 `inspect(b)` 时重载决议只看静态类型 `B&` 选中 `inspect(const B&)`；随后该函数体内调用虚函数 `b.id()` 时才按真实对象 `D` 执行动态派发。

### P071

> [!note]- 可选补充（P071）：从 C 数组引用推导编译期长度
> - `template <class T, std::size_t N> constexpr std::size_t length(const T (&)[N]) { return N; }`。
> - 若形参错写成 `T a[N]`，会退化为指针而丧失推导 `N` 的能力；应保留数组引用或改用 `std::array<T, N>`。

### P072

> [!note]- 可选补充（P072）：先去引用再查询类型特征
> - `std::is_pointer_v<int*&>` 为 `false`；先 `std::remove_reference_t<T>` 剥离引用后再查询，结果才为 `true`。

### P074

> [!note]- 可选补充（P074）：特化不做隐式转换匹配
> - `Kind<int*>` 不会因 `int*` 可转 `void*` 就选中 `Kind<void*>` 全特化，而是命中 `Kind<T*>` 偏特化。

### P075

> [!note]- 可选补充（P075）：全特化严格区分 `cv` 限定
> - `IsFlag<bool>` 命中全特化为 `true`，但 `IsFlag<const bool>` 仍回退主模板为 `false`；若要忽略顶层限定需外包 `std::remove_cv_t<T>`。

### P076

> [!note]- 可选补充（P076）：偏特化递归剥离指针层数
> - 主模板 `Depth<T>::n = 0` 作终止基例，偏特化 `Depth<T*>::n = 1 + Depth<T>::n` 逐层剥离，故 `Depth<int***>::n == 3`。

### P085

> [!note]- 可选补充（P085）：CRTP（奇异递归模板模式）静态多态
> - `struct Counter : Twice<Counter>` 让基类模板通过 `static_cast<const D&>(*this).read()` 在编译期静态复用逻辑，零虚表开销。
> - 将基类构造函数设为 `private` 并 `friend D;` 可防止错误派生类（如 `struct Bad : Twice<Counter>`）绕过类型安全。

### CRTP 静态多态完整示例与虚接口选型对照

当类型集合在编译期已知、希望零虚表开销复用一组接口行为时，可让派生类把自己作为模板实参传给基类（**CRTP**）：

```cpp
#include <iostream> // std::cout

template <class Derived>
class Printable {
    friend Derived;                       // 仅允许真正的 Derived 调用私有构造函数
    Printable() = default;                // 堵死 struct Bad : Printable<Counter> {} 误继承
    Printable(const Printable&) = default;
public:
    int twice() const {
        // 编译期已知真实对象就是 Derived，静态向下转型无运行期查表开销
        const auto& self = static_cast<const Derived&>(*this);
        return self.read() * 2;
    }
};

struct Counter : Printable<Counter> {
    Counter() : Printable<Counter>() {}
    int read() const { return 7; }
};

int main() {
    Counter c;
    std::cout << "twice=" << c.twice() << '\n'; // twice=14
    return 0;
}
```

- **两个避坑点**：不要在基类构造函数阶段调用 `self.read()`（此时派生类成员尚未构造完成）；若不需要基类成员复用，优先用更简单的自由函数模板。

| 维度 | 虚接口（动态多态） | CRTP（静态多态） |
| --- | --- | --- |
| 类型确定时机 | 运行期（如配置加载插件） | 编译期 |
| 同一个异构容器 | 可以（`std::vector<std::unique_ptr<Base>>`） | 不行（不同特化是不同类型） |
| 调用开销 | 间接查虚表，通常难内联 | 直接静态调用，可完全内联 |
| 析构约束 | 多态销毁必须有 `virtual` 析构 | 无需虚析构 |

---

## 七、记忆锚点速记卡

- **匹配顺序**：精确全特化 → 偏特化（唯一更受限者，否则歧义）→ 主模板（不做隐式转换）。
- **两大致命误区**：`const int*` 匹配 `T*`，`int* const` 回退主模板；函数模板不支持偏特化且全特化会被重载截胡。
- **C++20 新亮点**：结构化字面类与浮点（按位区分 `+0.0` `-0.0`）可作 NTTP。

更多标准库萃取工具见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]（官方参考：[partial specialization](https://en.cppreference.com/w/cpp/language/partial_specialization)）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 类模板的全特化与偏特化有什么区别？函数模板支持偏特化吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 全特化固定所有模板参数为具体类型或值；偏特化只固定部分参数或限定参数形态（如 `T*` `const T*`）。**函数模板不支持偏特化**，需要按类型族定制行为时应改用重载、`if constexpr`（C++17）、`requires`（C++20）或转发给类模板静态方法。

### 2. [基础必答] 函数模板全特化为什么容易被“截胡”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 函数模板全特化**不参与第一轮重载决议**，只依附于对应的主模板。若后来新增了更匹配的重载（如 `f(T*)`），重载决议先选出 `f(T*)` 而跳过原本附在 `f(T)` 上的 `f<int*>` 全特化。

### 3. [易混辨析] `const int*` 和 `int* const` 在匹配 `Kind<T*>` 偏特化时有何区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `const int*` 是底层 `const`（指向只读对象的指针），匹配 `T*`（推 `T = const int`），若同时有 `const T*` 则按偏序选更受限的 `const T*`；`int* const` 是顶层 `const`（指针本身只读），不匹配未限定 `T*`，回退主模板。

### 4. [基础必答] 为什么模板定义通常放在头文件里？强行放进 `.cpp` 会怎样？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 模板是代码生成蓝图，编译按翻译单元独立进行，调用点必须看到完整定义才能实例化出符号；否则链接时报 `undefined reference`。仅当支持类型集合封闭时，才可在 `.cpp` 中显式实例化特定组合（如 `template void foo<int>();`）。

### 5. [机制追问] 什么是两阶段名称查找？继承依赖基类时为什么常要写 `this->`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 模板定义阶段只查不依赖模板参数的名字，实例化阶段再查依赖名。访问依赖嵌套类型须加 `typename`；继承依赖模板参数的基类时，无限定名字不会自动进基类查找，须写 `this->member()` 或 `Base<T>::member()`。

### 6. [高频踩坑] 为什么 `std::vector<bool>` 常被当作模板全特化的反面教材？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 它按位打包存储，`operator[]` 返回临时代理对象而非真实 `bool&`，导致 `bool& r = vb[0];` 报错、`auto x = vb[0];` 推成代理类型，且多线程写不同下标因共享字节存在数据竞争。需要位集合可改用 `std::bitset<N>` 或 `std::vector<std::uint8_t>`。

### 7. [版本差异] C++20 对非类型模板参数（NTTP）做了什么扩展？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> C++20 允许浮点数和结构化类型（所有非静态成员公开且非 `mutable` 的字面类，如 `FixedString`）作为 NTTP。注意浮点 NTTP 按位模式判定等价，`+0.0` 与 `-0.0` 会生成两个不同类型。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |
| Q7 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-29_临时对象延长与RVO_NRVO必消拷贝]]
- **下一课**　[[CPP-31_万能引用引用折叠与std_forward完美转发]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

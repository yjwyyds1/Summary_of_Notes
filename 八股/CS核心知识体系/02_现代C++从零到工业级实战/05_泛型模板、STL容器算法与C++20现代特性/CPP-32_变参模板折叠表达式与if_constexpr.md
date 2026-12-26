---
id: CPP-32
title: 变参模板、折叠表达式与 if constexpr
aliases:
  - CPP-32
  - 变参模板
  - 折叠表达式
  - if constexpr
  - Fold Expression
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++ Templates: The Complete Guide (2nd Ed.) Ch.4, Ch.8"
  - "C++17 - The Complete Guide Ch.9, Ch.10"
  - "ISO/IEC 14882:2020 (C++20) [temp.variadic], [expr.prim.fold], [stmt.if]"
prerequisites:
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
  - "[[CPP-31_万能引用引用折叠与std_forward完美转发]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - variadic-template
  - fold-expression
  - if-constexpr
  - cpp17
---

# CPP-32：变参模板、折叠表达式与 `if constexpr`

> [!abstract] 本课定位
> - **核心目标**：掌握变参模板 `...` 与 `sizeof...(Args)`、C++17 四种折叠表达式的结合方向与空包默认规则、逗号折叠防重载与 `std::index_sequence` 遍历 `std::tuple`、`if constexpr` 编译期分支裁剪（含 `auto` 多类型返回与 `always_false_v` 陷阱），以及为何变参模板完胜 C 风格 `va_list`。
> - **先修**：[[CPP-30_类模板特化偏特化与非类型模板参数]] · [[CPP-31_万能引用引用折叠与std_forward完美转发]]。
> - **本课暂不展开**：用 `Concepts` 约束变参模板（见下一课 `CPP-33`）。
> - **上一课**：[[CPP-31_万能引用引用折叠与std_forward完美转发]] ｜ **下一课**：[[CPP-33_C++20_Concepts与requires编译期约束]]

---

## 一、省略号 `...` 与 `sizeof...(Args)`

当函数（例如日志器、工厂函数 `make_unique` `emplace_back`）需要接收**编译期已知类型、数量可变（可为零）**的参数时，使用变参模板：

```cpp
#include <cstddef> // std::size_t

// class... Ts 声明“类型参数包”，const Ts&... xs 把包里的每个类型变成形参
template <class... Ts>
constexpr std::size_t arg_count(const Ts&... xs) noexcept {
    // sizeof...(xs) 数的是“参数个数”（不是字节大小！），编译期求值
    static_assert(sizeof...(Ts) == sizeof...(xs));
    return sizeof...(xs);
}
```

**版本对比**：C++11 展开参数包必须手写“递归函数 + 空参基例重载”，代码冗长且增加实例化深度；**C++17 折叠表达式（Fold Expression）**直接把参数包原地展开成一个表达式，零递归开销。

---

## 二、C++17 四种折叠表达式与空包铁律

**语法铁律：折叠表达式最外层的圆括号 `( ... )` 不可省略！**

| 形式 | 写法 | 对 `a, b, c` 展开 |
| :--- | :--- | :--- |
| 一元左折 | `(... op args)` | `((a op b) op c)` |
| 一元右折 | `(args op ...)` | `(a op (b op c))` |
| 二元左折 | `(init op ... op args)` | `(((init op a) op b) op c)` |
| 二元右折 | `(args op ... op init)` | `(a op (b op (c op init)))` |

```mermaid
flowchart TD
    PACK["参数包 8, 3, 1 使用减号折叠"]
    PACK --> L["一元左折 (... - x)"] --> LR["(8 - 3) - 1 = 4"]
    PACK --> R["一元右折 (x - ...)"] --> RR["8 - (3 - 1) = 6"]
```

### 笔试必考：空参数包的一元折叠默认值

当参数包为空时：

- **`&&`** 默认得 **`true`**（逻辑与单位元）。
- **`||`** 默认得 **`false`**（逻辑或单位元）。
- **逗号 `,`** 默认得 **`void()`**。
- **其他运算符（如 `+` `-` `*`）无默认值，一元空折叠直接编译报错！** 需要支持空包时，必须改用带初值的**二元折叠**，例如 `(std::size_t{0} + ... + args)`。

```cpp
#include <cstddef>  // std::size_t
#include <iostream> // std::cout、std::boolalpha

template <typename... Ts> auto left_sub(Ts... args)  { return (100 - ... - args); }
template <typename... Ts> auto right_sub(Ts... args) { return (args - ...); }
template <typename... Ts> bool all_pos(Ts... args)   { return ((args > 0) && ...); }

int main() {
    std::cout << left_sub(10, 20, 5)  << '\n'; // ((100 - 10) - 20) - 5 = 65
    std::cout << right_sub(10, 20, 5) << '\n'; // 10 - (20 - 5) = -5
    std::cout << std::boolalpha << all_pos() << '\n'; // true（空包 && 默认值）
    // right_sub(); // ❌ 编译报错：算术运算无空包默认值
    return 0;
}
```

### 高频工程模板：逗号折叠打日志与遍历 `std::tuple`

普通二元折叠（如 `+`）规定的是结合方向，**不保证**各参数副作用按源码从左到右执行；要严格按顺序执行，使用**内建逗号折叠**，并强转 `(void)(...)` 防止用户类型重载了 `operator,` 劫持顺序。

```cpp
#include <cstddef>  // std::size_t
#include <iostream> // std::cout
#include <string>   // std::string
#include <tuple>    // std::tuple、std::get、std::make_tuple
#include <utility>  // std::forward、std::index_sequence、std::index_sequence_for（C++14）

// 1. 批量日志：严格从左到右输出，支持 0 个参数
template <typename... Args>
void log_items(const char* tag, Args&&... args) {
    std::cout << '[' << tag << "] (n=" << sizeof...(Args) << "): ";
    // 强转 (void) 确保使用内建逗号运算符（严格从左到右求值）
    ((void)(std::cout << std::forward<Args>(args) << ' '), ...);
    std::cout << '\n';
}

// 2. 遍历异构元组 std::tuple（std::get<I> 要求编译期下标，不能写普通 for 循环）
template <typename Tuple, std::size_t... Is>
void print_tuple_impl(const Tuple& tp, std::index_sequence<Is...>) {
    ((std::cout << (Is == 0 ? "" : ", ") << std::get<Is>(tp)), ...);
}

template <typename... Ts>
void print_tuple(const std::tuple<Ts...>& tp) {
    std::cout << '(';
    // index_sequence_for<Ts...> 在编译期生成 0, 1, ..., sizeof...(Ts)-1 下标包
    print_tuple_impl(tp, std::index_sequence_for<Ts...>{});
    std::cout << ")\n";
}

int main() {
    log_items("INFO", 42, 3.14, std::string("cpp17"));
    log_items("EMPTY");
    print_tuple(std::make_tuple(100, "item", 2.5));
    return 0;
}
```

---

## 三、`if constexpr`（C++17）：编译期分支裁剪

普通 `if` 即使条件在编译期恒为 `false`，编译器依然会对**两个分支都做语义与类型检查**；而 **`if constexpr`** 在模板实例化时直接**丢弃未选中的分支**，大幅取代了旧式 SFINAE 与标签分发。

```cpp
#include <iostream>    // std::cout
#include <string>      // std::string、std::to_string
#include <string_view> // std::string_view（C++17）
#include <type_traits> // std::is_arithmetic_v、std::is_convertible_v、std::is_integral_v

struct User {
    int id;
    std::string name;
};

template <typename T>
std::string to_debug_str(const T& val) {
    // 兼容 C++17 的去引用与顶层 cv 写法；C++20 可简写为 std::remove_cvref_t<T>
    using RawT = std::remove_cv_t<std::remove_reference_t<T>>;

    if constexpr (std::is_arithmetic_v<RawT>) {
        return std::to_string(val);
    } else if constexpr (std::is_convertible_v<RawT, std::string_view>) {
        return "\"" + std::string(val) + "\"";
    } else {
        // 当 T = int 时本分支被直接丢弃，不会检查 int 是否有 .id 成员！
        // 若删掉前面的 constexpr 改成普通 if，编译立刻报错！
        return "User#" + std::to_string(val.id) + "(" + val.name + ")";
    }
}

// 配合 auto 返回类型，不同实例可返回完全不同的类型！
template <typename T>
auto unwrap_or_label(const T& val) {
    if constexpr (std::is_integral_v<T>) {
        return val * 10;                 // T = int 时返回 int
    } else {
        return std::string("non-int");   // T = const char* 时返回 std::string
    }
}

int main() {
    User u{7, "Alice"};
    std::cout << to_debug_str(42) << ' ' << to_debug_str("hi") << ' ' << to_debug_str(u) << '\n';
    std::cout << unwrap_or_label(5) << ' ' << unwrap_or_label("hi") << '\n';
    return 0;
}
```

### `if constexpr` 易错边界：`static_assert(false)` 陷阱

在 C++17 与 C++20 的 `else` 丢弃分支里，直接写 `static_assert(false, "unsupported");` 会**无条件触发编译错误**（即使根本没走进这个分支！）。

- **C++17 C++20 解法**：定义依赖模板参数的假常量：
  ```cpp
  template <class> inline constexpr bool always_false_v = false;
  // 在 if constexpr 的 else 分支里写：
  // static_assert(always_false_v<T>, "unsupported type");
  ```
- **C++23 提示**：C++23 起已允许直接在丢弃分支里写非依赖的 `static_assert(false)`。
- **另一限制**：被丢弃的分支依然必须**语法合法**（括号匹配、关键字正确），不能用来包住非法语法。

---

## 四、为何绝不推荐用 C 风格 `...`（`va_list`）？

- **`va_list`（`<cstdarg>`）**：彻底丢失编译期类型信息和参数个数（全靠运行期格式串猜），传入 `std::string` 等非平凡 C++ 类对象就是**未定义行为**。
- **变参模板**：编译期完整保留每个实参的精确类型与个数，100% 类型安全，支持任意类对象并可完美转发，零运行期解析开销。

---

## 五、扩展案例与易错对照

### P077

> [!note]- 可选补充（P077）：减法折叠结合性手算核对
> - `(... - x)` 对 `(8, 3, 1)` 展开为 `(8 - 3) - 1 = 4`。
> - `(x - ...)` 对 `(8, 3, 1)` 展开为 `8 - (3 - 1) = 6`。
> - 记住：字符串字面量按 `const T&` 传入时保留数组类型（含末尾 `'\0'`），没有 `.size()` 成员；若要按文本处理，显式转 `std::string_view`。

---

## 六、记忆锚点速记卡

- **计数**：`sizeof...(Args)` 数参数个数（编译期常量），不是字节数。
- **折叠**：外层圆括号必写；空包一元折叠只认 `&&`（`true`）`||`（`false`）`,`（`void()`）；算术空包改用二元带初值折叠。
- **求值顺序**：严格从左到右执行副作用用内建逗号折叠 `((void)(expr), ...)`。
- **`if constexpr`**：C++17 编译期丢弃未选分支；`else` 里防误报用 `always_false_v<T>`（C++17 C++20）。

更多元编程与容器工具见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]（官方参考：[fold expression](https://en.cppreference.com/w/cpp/language/fold) · [if constexpr](https://en.cppreference.com/w/cpp/language/if#Constexpr_if)）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `if constexpr`（C++17）与普通 `if` 的本质区别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `if constexpr` 在编译期求值条件，未选中分支在模板实例化时直接被丢弃、不进行类型检查，且允许 `auto` 返回类型在不同分支返回不同类型；普通 `if` 即使条件恒假，所有分支仍须通过语义与类型检查。

### 2. [基础必答] `sizeof...(Args)` 计算的是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 编译期常量表达式，返回类型参数包或函数参数包中的**参数个数**（类型为 `std::size_t`），不是所有参数的字节总和。

### 3. [基础必答] 折叠表达式有哪 4 种形式？空包一元折叠哪些运算符允许？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 一元左折 `(... op args)`、一元右折 `(args op ...)`、二元左折 `(init op ... op args)`、二元右折 `(args op ... op init)`。空包一元折叠仅对 `&&`（`true`）、`||`（`false`）和逗号 `,`（`void()`）有默认值，算术运算空包会报错，须改用带初值的二元折叠。最外层圆括号不可省略。

### 4. [高频实用] 怎么用折叠表达式严格按从左到右顺序打印参数包或遍历 `std::tuple`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 打印参数包用内建逗号折叠 `((void)(std::cout << std::forward<Args>(args) << ' '), ...);`（强转 `(void)` 防用户重载逗号运算符）。遍历 `std::tuple` 配合 `std::index_sequence_for<Ts...>`（`<utility>`，C++14）生成编译期下标包 `Is...`，再逗号折叠 `std::get<Is>(tp)`。

### 5. [高频踩坑] 在 `if constexpr` 的 `else` 分支写 `static_assert(false)` 为什么会报错？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> C++17 和 C++20 规定丢弃分支里不依赖模板参数的 `static_assert(false)` 会在模板定义阶段就无条件报错。解法是引入依赖模板参数的辅助变量模板 `always_false_v<T>`（直到 C++23 才放宽允许非依赖 `static_assert(false)`）。

### 6. [易混辨析] 为什么变参模板全面优于 C 风格可变参数 `...`（`va_list`）？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `va_list`（`<cstdarg>`）丢失编译期类型与数量信息，传入 `std::string` 等非平凡对象即 UB。变参模板编译期完全类型安全、支持任意 C++ 对象并可零开销完美转发。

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

- **上一课**　[[CPP-31_万能引用引用折叠与std_forward完美转发]]
- **下一课**　[[CPP-33_C++20_Concepts与requires编译期约束]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

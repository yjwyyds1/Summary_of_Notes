---
id: CPP-33
title: C++20 Concepts 与 requires 编译期约束
aliases:
  - CPP-33
  - Concepts
  - requires子句
  - requires表达式
  - 编译期约束
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++20 - The Complete Guide Ch.3, Ch.4"
  - "ISO/IEC 14882:2020 (C++20) [temp.constr], [expr.prim.req]"
prerequisites:
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
  - "[[CPP-32_变参模板折叠表达式与if_constexpr]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - cpp20
  - concepts
  - requires
  - sfinae
---

# CPP-33：C++20 Concepts 与 `requires` 编译期约束

> [!abstract] 本课定位
> - **核心目标**：掌握 C++20 Concepts 与 `requires` 编译期约束的核心用法，能把隐含在函数体里的类型要求搬到接口签名处，分清 `requires` 子句与 `requires` 表达式、四类需求、Subsumption 包含关系，并理解它与 C++17 SFINAE（`std::enable_if_t` `std::void_t`）的对照与回退写法。
> - **先修**：[[CPP-30_类模板特化偏特化与非类型模板参数]] · [[CPP-32_变参模板折叠表达式与if_constexpr]]
> - **本课暂不展开**：自定义标准库级迭代器和 Range 概念全家族（留到 [[CPP-38_C++20_Ranges惰性视图投影与dangling]]）。
> - **版本说明**：Concepts 与 `requires` 均需 **C++20**（`-std=c++20`）；C++17 仅支持 SFINAE 对照写法。
> - **上一课**：[[CPP-32_变参模板折叠表达式与if_constexpr]] ｜ **下一课**：[[CPP-34_constexpr_consteval与constinit体系]]

---

## 一、为什么模板需要接口级约束？

写一个泛型函数 `length(const T& x)` 时，如果没有约束，传入 `int` 或 `double` 后编译器会先接受调用，直到展开函数体执行 `x.size()` 时才报错，往往拖出几十行嵌套模板诊断信息。

我们真正想在函数签名上说清楚的是：

> 这个接口只接受“在只读对象上能调用 `size()` 且返回值类型为 `std::size_t`”的类型；不满足条件的候选，在重载决议阶段就直接淘汰。

```mermaid
flowchart TD
    A["调用泛型函数 length(arg)"] --> B{"有 Concepts 或 SFINAE 约束?"}
    B -- "无约束" --> C["直接选中模板并展开函数体"]
    C --> D["在函数体深处报错（诊断冗长）"]
    B -- "有约束" --> E["在接口处检查约束（编译期）"]
    E -- "满足" --> F["进入候选集，参与重载优选"]
    E -- "不满足" --> G["静默剔除该候选（报错直指缺失约束）"]
```

**核心直觉**：所有 Concept 与 `requires` 求值都发生在**编译期**，运行期开销为零。它只检查“语法合法性、嵌套类型、返回类型约束、`noexcept` 以及编译期布尔条件”，不会替你证明业务语义正确（例如一个永远返回 `42` 的假容器依然能通过签名检查）。

---

## 二、从 C++17 SFINAE 过渡到 C++20 Concepts

在没有 Concepts 的年代，库作者依赖 **SFINAE**（Substitution Failure Is Not An Error，替换失败不是错误）：把可能非法的表达式放在函数模板声明的**直接上下文**（返回类型、模板参数、形参类型）中。代入某类型导致替换失败时，编译器不报硬错误，而是把该重载悄悄移除。

### P073

用 C++17 尾置返回类型 `decltype` 感受一下直接上下文里的候选淘汰（这一写法在 C++17 和 C++20 中都合法）：

```cpp
#include <cstddef>  // std::size_t：无符号大小类型
#include <iostream> // std::cout：标准输出
#include <vector>   // std::vector：动态数组

// 候选 1：尾置返回类型 decltype(v.size()) 处于“替换直接上下文”
// 第二个形参 int 专门用来在重载决议中压过下面的省略号版本
template <class T>
auto count_items(const T& v, int) -> decltype(v.size()) {
    return v.size();
}

// 候选 2：兜底重载，省略号匹配优先级最低
template <class T>
std::size_t count_items(const T&, ...) {
    return 1;
}

int main() {
    std::vector<int> nums{10, 20, 30};
    // 第二个实参 0 的类型是 int，优先尝试候选 1：
    //   - 对 vector<int>：const v.size() 合法，选中候选 1，返回 3
    //   - 对 int：42.size() 在直接上下文替换失败，候选 1 静默退出，回退到候选 2，返回 1
    std::cout << count_items(nums, 0) << ' ' << count_items(42, 0) << '\n'; // 输出：3 1
}
```

**易错点**：如果把探测去掉，直接写 `auto count_items(const T& v) { return v.size(); }`，当 `T = int` 时函数已经被选中，错误发生在**函数体实例化**阶段，属于硬错误，不会回退到其他重载。

> [!note]- 可选补充（P073）：只有非 `const` `size()` 的类型会走哪条路？
> 若 `struct Mutable { std::size_t size() { return 0; } };`，候选 1 的形参是 `const T&`，对常量引用调用非 `const` 成员 `size()` 在直接上下文失败，因此会静默回退到候选 2（返回 `1`）。如果把形参误写成 `T&` 去接临时对象，则可能先匹配再报错。

### 进阶对照：C++17 `void_t` + `enable_if_t` vs C++20 `concept` + `if constexpr`

在 C++17 工程代码中，最常见的 SFINAE 萃取组合是 **`std::void_t` 偏特化探测 + `std::enable_if_t` 互斥重载**。下面把同一需求（容器返回 `size()`，其他返回 `1`）的替换过程拆解清楚：

```cpp
#include <iostream>    // std::cout
#include <type_traits> // std::false_type std::true_type std::void_t std::enable_if_t
#include <utility>     // std::declval：在不求值上下文构造虚拟引用
#include <vector>      // std::vector

// 1. 主模板：默认认为 T 没有合法的 const .size()
template <class T, class = void>
struct has_size : std::false_type {};

// 2. 偏特化：declval<const T&>() 必须与实际形参 const T& 常性一致！
//    合法时 void_t<...> 化简为 void 匹配偏特化；非法时 SFINAE 静默回退主模板
template <class T>
struct has_size<T, std::void_t<decltype(std::declval<const T&>().size())>>
    : std::true_type {};

// 3. 互斥重载：用非类型模板参数 `= 0` 区分函数签名
//    注意：只靠两个不同的默认类型模板实参不能构成合法重载（会报重复定义）
template <class T, std::enable_if_t<has_size<T>::value, int> = 0>
auto count_of(const T& x) {
    return x.size();
}

template <class T, std::enable_if_t<!has_size<T>::value, int> = 0>
int count_of(const T&) {
    return 1;
}

int main() {
    std::cout << count_of(std::vector<int>(3)) << ' ' << count_of(42) << '\n'; // 3 1
    return 0;
}
```

| 替换步骤 | `std::vector<int>` | `int` |
| --- | --- | --- |
| 补主模板默认参数 | 第二实参为 `void` | 第二实参为 `void` |
| 试算偏特化表达式 | `const` 对象可调 `.size()` | 成员访问无效 |
| 选中的萃取类 | `void_t` 得 `void`，选偏特化 | 回退主模板 |
| `enable_if_t` 启用重载 | 第 1 个重载胜出 | 第 2 个重载胜出 |

**C++20 选型速查**：支持 C++20 时，优先按需求位置选下面三种写法之一（彻底告别 `enable_if_t` 模板噪音）：

| 需求场景 | 推荐写法 | 特点 |
| --- | --- | --- |
| 不支持的类型在接口处直接拦截报错 | `requires` 子句 / 约束模板参数 | 零运行期开销，报错清晰 |
| 所有类型都允许调用，内部走不同分支 | `if constexpr`（C++17 起） | 未选中的分支不实例化，避免硬错误 |
| C++17 老项目在重载决议期淘汰候选 | `void_t` + `enable_if_t<cond, int> = 0` | 需注意 `declval` 常性一致与直接上下文限制 |

```cpp
#include <concepts> // std::same_as（C++20）
#include <cstddef>  // std::size_t
#include <iostream> // std::cout
#include <vector>   // std::vector

template <class T>
concept Sized20 = requires(const T& x) {
    { x.size() } -> std::same_as<std::size_t>;
};

// 编译期分流：不满足 Sized20 时不会编译 x.size()，避免硬错误
template <class T>
constexpr std::size_t units(const T& x) {
    if constexpr (Sized20<T>) {
        return x.size();
    } else {
        return 1;
    }
}

// 带初值二元左折叠：空参数包直接得 0
// 注意：括号只决定结合方式，+ 仍不规定左右子表达式求值先后（保顺序改用逗号折叠）
template <class... Ts>
constexpr std::size_t total_units(const Ts&... xs) {
    return (std::size_t{0} + ... + units(xs));
}

int main() {
    static_assert(total_units() == 0);
    std::cout << total_units(std::vector<int>(3), 4) << '\n'; // 4
    return 0;
}
```

---

## 三、分清 `requires` 的两种身份与四类需求

C++20 里同一个关键字 `requires` 有两种完全不同的角色，笔试最爱考它们的区别：

1. **`requires` 子句（Clause）**：跟在模板头或函数声明尾部，后面接一个**编译期布尔表达式**，决定是否启用该模板或成员函数。
2. **`requires` 表达式（Expression）**：形如 `requires(形参列表) { 需求; ... }`，用来检查一组操作是否合法，**求值结果本身就是一个编译期 `bool`**。

因此偶遇双关键字 `requires requires(T x) { x + x; }` 时，第一个是引入约束的 `requires` 子句，第二个是产生布尔值的 `requires` 表达式。工程上应把条件命名成 `concept`，避免难读的双 `requires`。

### 四种需求（Requirements）各查什么？

| 需求类型 | 写法示例 | 编译期检查内容 |
| --- | --- | --- |
| 简单需求 | `x.size();` | 表达式语法是否合法（不求值） |
| 类型需求 | `typename T::value_type;` | 嵌套类型名是否存在 |
| 复合需求 | `{ x.size() } noexcept -> std::same_as<std::size_t>;` | 合法性 可选 `noexcept` 返回类型约束 |
| 嵌套需求 | `requires sizeof(T) >= 4;` | 计算内部编译期布尔条件真假 |

> [!warning] 最高频笔试陷阱：复合需求的箭头与嵌套 `requires`
> 1. 复合需求 `->` 右侧**必须是类型约束 Concept**（如 `std::same_as<std::size_t>` `std::convertible_to<std::size_t>`），绝不能直接写普通类型名 `{ x.size() } -> std::size_t;`（编译报错）。
> 2. 在 `requires` 表达式内部检查布尔值真假时，**必须加第二个 `requires`**！只写 `sizeof(T) >= 4;` 是简单需求，只查语法合法性，即使 `sizeof(short) >= 4` 为 `false`，检查也照样返回 `true`。

---

## 四、高频标准库 `<concepts>` 与四种语法入口

### 1. `<concepts>` 常用内置概念（C++20）

需要 `#include <concepts>`（C++17 无此头文件）。最常用的几个如下：

- `std::same_as<T, U>`：要求两个类型**完全一致**（无隐式转换，例如 `int` 不满足 `std::same_as<std::size_t>`）。
- `std::convertible_to<From, To>`：要求可隐式或显式转换。注意风险：有符号负数可能隐式变成巨大的无符号数。
- `std::integral<T>` `std::floating_point<T>`：整型或浮点型判断。
- `std::totally_ordered<T>`：支持完整比较运算（`==` `!=` `<` `<=` `>` `>=`）。
- `std::invocable<F, Args...>`：检查可调用对象能否按给定参数调用（C++17 回退为 `<type_traits>` 的 `std::is_invocable_v`）。

### 2. 应用约束的四种等价写法（以 `Sized` 为例）

```cpp
#include <concepts> // std::same_as 等内置概念（C++20）
#include <cstddef>  // std::size_t

// 用 const T& 模拟只读调用场景：x 是虚拟形参，不会真正构造对象
template <class T>
concept Sized = requires(const T& x) {
    { x.size() } -> std::same_as<std::size_t>;
};

// 写法 1：替代 template<typename T>（最简洁，推荐单约束使用）
template <Sized T>
std::size_t len1(const T& x) { return x.size(); }

// 写法 2：简写函数模板（C++20，每个 auto 独立推导类型）
std::size_t len2(const Sized auto& x) { return x.size(); }

// 写法 3：模板头后置 requires 子句（适合多约束组合）
template <class T>
    requires Sized<T>
std::size_t len3(const T& x) { return x.size(); }

// 写法 4：函数签名尾部 requires 子句（常用于单独禁用类模板的某个成员函数）
template <class T>
std::size_t len4(const T& x) requires Sized<T> { return x.size(); }
```

**易错点**：简写函数模板 `auto add_mixed(std::integral auto a, std::floating_point auto b)` 中，两个 `auto` 是**各自独立推导**的两个模板参数，`a` 可以是 `int`，`b` 可以是 `double`。

### 3. 局部禁用类的某个成员函数

借助尾部 `requires` 子句，即使元素类型不支持排序，外层容器类照样可以实例化，只有真的调用 `sort_items()` 时才会被简洁拦截：

```cpp
#include <algorithm> // std::sort：排序算法（要求随机访问迭代器与严格弱序）
#include <concepts>  // std::totally_ordered（C++20）
#include <vector>    // std::vector

template <typename T>
class ContainerBox {
    std::vector<T> items_;
public:
    void push(T v) { items_.push_back(std::move(v)); }

    // 仅当 T 满足全序比较时，sort_items() 才参与候选
    // 不满足时只影响这一个成员函数，不影响 ContainerBox<Point> 的实例化
    void sort_items() requires std::totally_ordered<T> {
        std::sort(items_.begin(), items_.end());
    }
};
```

---

## 五、P089 与约束的语义边界

### P089

用 `concept Sized` 验证“通过语法检查 ≠ 业务语义正确”：

```cpp
#include <concepts> // std::same_as（C++20）
#include <cstddef>  // std::size_t
#include <vector>   // std::vector

// 编译期检查：对只读对象能调 size() 且返回值严格为 std::size_t
template <class T>
concept Sized = requires(const T& x) {
    { x.size() } -> std::same_as<std::size_t>;
};

template <Sized T>
std::size_t len(const T& x) {
    return x.size();
}

struct Mutable {
    std::size_t size() { return 0; } // 缺少 const 限定
};

struct Fake {
    std::size_t size() const { return 42; } // 签名合格，但永远谎报 42
};

int main() {
    static_assert(!Sized<int>);     // int 没有 size()，在接口处被拦截
    static_assert(!Sized<Mutable>); // const 对象不能调用非 const 成员
    static_assert(Sized<Fake>);     // 语法通过，但空对象返回 42 违反业务语义
    return len(std::vector<int>{1, 2}) == 2 ? 0 : 1;
}
```

> [!note]- 可选补充（P089）：怎么补齐“语义约束”？
> `requires` 无法证明返回值真实、时间复杂度为 O(1) 或线程安全。这些契约必须写进接口文档，并配运行期行为测试（如空容器长度为 `0`、追加元素后长度加 `1`）。

---

## 六、Subsumption（包含关系）与自动重载分派

当多个重载都满足约束时，C++20 编译器会根据**原子约束的规范化包含关系（Subsumption）**自动挑选“约束更强（更具体）”的重载，无需像 C++17 那样手写互斥的 `enable_if`：

```cpp
#include <concepts>   // std::same_as std::convertible_to（C++20）
#include <cstddef>    // std::size_t
#include <functional> // std::hash：标准哈希函数对象（<functional>）
#include <iostream>   // std::cout std::ostream
#include <string>     // std::string

// 基础概念：能用 << 输出到 ostream 且返回 ostream&
template <typename T>
concept Printable = requires(std::ostream& os, const T& x) {
    { os << x } -> std::same_as<std::ostream&>;
};

// 强约束：显式复用命名概念 Printable<T>，共享同一个原子约束节点！
// 只有复用同一个命名概念，编译器才能识别 HashablePrintable 蕴含 Printable
template <typename T>
concept HashablePrintable = Printable<T> && requires(const T& x) {
    { std::hash<T>{}(x) } -> std::convertible_to<std::size_t>;
};

void inspect(const Printable auto& x) {
    std::cout << "[Printable] " << x << '\n';
}

void inspect(const HashablePrintable auto& x) {
    std::cout << "[Hashable+Printable] " << x << '\n';
}

struct Point {
    int x, y;
    friend std::ostream& operator<<(std::ostream& os, const Point& p) {
        return os << '(' << p.x << ',' << p.y << ')';
    }
};

int main() {
    inspect(std::string("C++20")); // 同时满足两个，强约束胜出：[Hashable+Printable] C++20
    inspect(Point{3, 4});          // 未特化 std::hash<Point>，走基础版本：[Printable] (3,4)
}
```

---

## 七、笔试找 Bug：错对同框

下面三段是 Concepts 最高频的编译错误与逻辑陷阱，先自己找再对照注释：

```cpp
// Wrong 1: 复合需求箭头右侧直接写了类型名，不是 Concept
template <class T>
concept Bad1 = requires(const T& x) {
    { x.size() } -> std::size_t; // 编译错误！
};
// Fix 1: 改用类型约束概念 std::same_as<std::size_t> 或 std::convertible_to<std::size_t>

// Wrong 2: 漏写嵌套 requires，sizeof(short) >= 4 只做语法检查，对 short 也返回 true！
template <class T>
concept Bad2 = requires {
    sizeof(T) >= 4; // 逻辑错误：永远为 true
};
// Fix 2: 写嵌套 requires
template <class T>
concept Good2 = requires {
    requires sizeof(T) >= 4;
};

// Wrong 3: 把同样的 requires 表达式抄了两遍，无法建立 Subsumption 包含关系
template <class T>
concept A = requires(T x) { x.size(); };
template <class T>
concept B = requires(T x) { x.size(); } && requires(T x) { x.data(); };
// 调用重载时会报歧义 ambiguous！
// Fix 3: B 必须复用命名概念 A<T>：concept B = A<T> && requires(T x) { x.data(); };
```

---

## 八、记忆锚点速记卡

- **一句定位**：C++20 Concepts = 把“编译期类型能力契约”写在接口签名上，替代晦涩的 C++17 SFINAE，零运行期开销。
- **两角色**：`requires` 子句接布尔值启用模板；`requires` 表达式包花括号返回编译期布尔值。
- **四需求**：简单查合法、类型查存在、复合查 `noexcept` 与 `-> Concept`、嵌套 `requires` 查真假。
- **包含铁律**：想触发 Subsumption 自动分派，强概念必须显式复用弱概念的名字，绝不能复制粘贴表达式。
- **C++17 回退**：无 `<concepts>`，改用 `<type_traits>` 中的 `std::enable_if_t` `std::void_t` 与 `if constexpr`。

更多内置概念与 traits 速查见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 本章高频基础八股问答

先合上正文口述核心结论，再展开核对，把薄弱题记入 0–3 分表。

### 1. [基础必答] 什么是 SFINAE？它和 C++20 Concepts 各自解决什么问题？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> SFINAE（替换失败不是错误）指模板签名直接上下文替换失败时，编译器默默剔除该候选而不报错。C++20 Concepts 用显式、可读的编译期约束替代晦涩的 `std::enable_if_t` SFINAE，报错直指缺失约束且零运行期开销。注意：函数体内部的错误不是 SFINAE，而是硬错误。

### 2. [基础必答] `requires` 子句与 `requires` 表达式有什么区别？为什么会出现 `requires requires`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `requires` 子句接收一个编译期布尔表达式来启停模板或成员函数；`requires` 表达式检查花括号内操作的合法性并返回编译期 `bool`。`requires requires(T x) { ... }` 中第一个是子句，第二个是构造布尔值的表达式。工程中应优先把表达式命名成 `concept` 复用。

### 3. [易混辨析] `requires` 表达式里有哪四种需求？检查布尔条件为什么必须加嵌套 `requires`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 四种需求是：简单需求（表达式合法）、类型需求（`typename T::X` 存在）、复合需求（`{ expr } noexcept -> Concept`）、嵌套需求（`requires cond;`）。不写第二个 `requires` 时，`sizeof(T) >= 4;` 被当成简单需求，只检查语法合不合法，不求值布尔真假，导致 `short` 也会通过。

### 4. [易混辨析] 复合需求里 `{ x.size() } -> std::size_t;` 为什么报错？`same_as` 与 `convertible_to` 怎么选？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `->` 右侧必须是 Concept（类型约束），编译器会把 `decltype((expr))` 作为其第一个模板参数传入，因此必须写 `std::same_as<std::size_t>` 或 `std::convertible_to<std::size_t>`。前者要求精确一致，后者允许转换但要注意有符号负值隐式转为大无符号数的风险。

### 5. [机制追问] 什么是 Subsumption（包含关系）？为什么把相同的表达式抄两遍会引发重载歧义？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 若概念 B 的规范化约束蕴含概念 A（如 `HashablePrintable` 复用 `Printable<T>`），编译器会自动认为 B 更具体并在重载决议中胜出。如果两个匿名或独立的 `requires` 表达式只是文本相同而没有复用同一个命名 `concept`，它们不构成同一原子约束节点，编译器无法证明包含关系，从而报二义性错误。

### 6. [语义边界] Concepts 能保证 `size()` 的返回值真实或时间复杂度为 O(1) 吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不能。Concepts 只在编译期检查语法和类型约束，一个永远返回 `42` 的 `Fake::size() const` 照样能通过 `Sized` 检查。语义正确性、异常契约和复杂度需要文档约定与运行期行为测试。

### 7. [版本对照] 在 C++17 环境下没有 `<concepts>`，如何实现类似能力？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 函数内部逻辑分流优先用 `if constexpr`；需要在重载决议阶段剔除候选时，用 `<type_traits>` 的 `std::enable_if_t<条件, int> = 0` 或尾置 `decltype`；探测成员是否存在可用 `std::void_t`。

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

- **上一课**　[[CPP-32_变参模板折叠表达式与if_constexpr]]
- **下一课**　[[CPP-34_constexpr_consteval与constinit体系]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

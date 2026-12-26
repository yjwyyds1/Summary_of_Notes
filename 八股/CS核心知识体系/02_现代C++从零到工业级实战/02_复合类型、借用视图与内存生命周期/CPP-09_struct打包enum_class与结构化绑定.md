---
id: CPP-09
title: struct 打包、enum class 与结构化绑定
aliases:
  - CPP-09
  - struct打包enum_class与结构化绑定
  - 强类型枚举与内存对齐填充
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "LearnCpp.com Ch.13 (Compound Types: Enums and Structs)"
  - "C++ Primer (5th Ed) Ch.2.6 & Ch.19.3"
  - "A Tour of C++ (3rd Ed) Ch.2.2 & Ch.2.5"
prerequisites:
  - "[[CPP-06_函数传参值与引用及悬空引用灾难]]"
  - "[[CPP-07_string与vector实操及无符号size下溢]]"
  - "[[CPP-08_std_array定长数组与C数组退化陷阱]]"
status: todo
estimated_minutes: 40
tags:
  - cpp20
  - struct
  - enum-class
  - structured-binding
---

# CPP-09：`struct` 打包、`enum class` 与结构化绑定

> [!abstract] 本课定位
> - **核心目标**：掌握现代 C++ 组织复合数据的高频工具：**`struct` vs `class` 规则**、**内存对齐填充与 `offsetof` 瘦身（笔试面试必考）**、**强类型枚举 `enum class` 与 C++20 `using enum`**、**C++17 结构化绑定**、**C++20 指定初始化与 `operator== = default`**，以及 **C++17 vs C++20 聚合 CTAD 差异**。
> - **先修**：[[CPP-06_函数传参值与引用及悬空引用灾难]] · [[CPP-07_string与vector实操及无符号size下溢]] · [[CPP-08_std_array定长数组与C数组退化陷阱]]
> - **上一课**：[[CPP-08_std_array定长数组与C数组退化陷阱]] ｜ **下一课**：[[CPP-10_指针引用与const三层只读边界]]

---

## 一、`struct` 打包、默认成员初始化与 `class` 差异

把价格、数量和方向拆在三条平行数组里，按价格排序时只要忘了同步移动数量，所有数字看似合法，记录却全乱了。放进同一个 `struct` 后，移动、排序、传参都作为一个整体。

### `struct` 和 `class` 仅有的两个默认区别（面试必答）

1. **默认成员访问权限**：`struct` 为 `public`，`class` 为 `private`。
2. **默认继承方式**：`struct` 为 `public`，`class` 为 `private`。

除此之外完全等价（都能写构造函数、析构函数、虚函数、模板；也不存在“`struct` 在栈、`class` 在堆”的说法）。工程惯例：`struct` 放纯数据聚合体，`class` 放需要封装不变量的对象。

### 默认成员初始化器（NSMI，C++11）与 CTAD（C++17 vs C++20）

```cpp
struct Player {
    int health{100}; // 声明处给默认值
    int level{1};
};

Player p1;      // health=100, level=1
Player p2{50};  // 按声明顺序初始化 health=50，省略的 level 使用默认值 1（若无默认值则为 0）
```

**类模板实参推导（CTAD）版本差异**：
```cpp
template <typename T>
struct Triad { T first{}, second{}, third{}; };

// C++17 编译下面 Triad t1{1, 2, 3} 必须手写这行推导指引；C++20 起聚合类已自动支持，可删去
template <typename T>
Triad(T, T, T) -> Triad<T>;

Triad t1{1, 2, 3}; // 推导为 Triad<int>
```

---

## 二、`struct` 内存对齐与 `offsetof` 瘦身（面试 笔试最高频）

**`sizeof(S)` 不等于成员大小简单相加！** CPU 读内存按自然对齐边界最顺畅，编译器会在成员之间及末尾插入**填充字节（padding）**。

手算三条铁律（以常见标准布局结构体为例）：
1. 每个成员的起始偏移必须是 `min(自身对齐值, #pragma pack 值)` 的整数倍。
2. 结构体总大小必须是**最大成员对齐值**的整数倍（保证放进数组时，下一个元素也对齐）。
3. **优化习惯**：成员按对齐值**从大到小**排列，通常能显著减少内部空洞。

```mermaid
flowchart TD
    A["BadOrder: char(1) + double(8) + int(4)"] --> B["a@0 [填7B] b@8(8B) c@16(4B) [尾填4B] = 24 字节"]
    C["GoodOrder: double(8) + int(4) + char(1)"] --> D["b@0(8B) c@8(4B) a@12(1B) [尾填3B] = 16 字节"]
```

```cpp
#include <cstddef>  // 提供 offsetof 宏与 std::size_t
#include <iostream> // 提供 std::cout

struct BadOrder  { char a{}; double b{}; int c{}; }; // 1 + [7] + 8 + 4 + [4] = 24 字节
struct GoodOrder { double b{}; int c{}; char a{}; }; // 8 + 4 + 1 + [3] = 16 字节
// 若在 GoodOrder 的 char a 后面再塞 3 个 bool，正好填进尾部 3 字节空洞，总大小仍是 16 字节！

int main() {
    std::cout << "BadOrder : size=" << sizeof(BadOrder)
              << " offsets a=" << offsetof(BadOrder, a)
              << " b=" << offsetof(BadOrder, b)
              << " c=" << offsetof(BadOrder, c) << '\n'; // 24, 0, 8, 16

    std::cout << "GoodOrder: size=" << sizeof(GoodOrder)
              << " offsets b=" << offsetof(GoodOrder, b)
              << " c=" << offsetof(GoodOrder, c)
              << " a=" << offsetof(GoodOrder, a) << '\n'; // 16, 0, 8, 12
    return 0;
}
```

### 比较两个 `struct` 严禁直接 `memcmp`！（暗坑）

因为填充字节里的内容可能是未初始化垃圾值，两个所有字段相等的结构体用 `memcmp` 比较也可能判为不相等！
**C++20 标准解法**：在结构体里写 `bool operator==(const Sample&) const = default;` 让编译器按成员逐个比较，既安全又省事。

*(协议序列化也不要直接把结构体内存整块写盘或发网，应逐字段按约定宽度与字节序编码。)*

---

## 三、强类型枚举 `enum class` 与 C++20 `using enum`

传统 C 风格 `enum` 有两大槽点：① 同作用域名字污染（`enum Color { red }; enum Fruit { red };` 直接重定义报错）；② 可静默隐式转成 `int`（不同枚举之间居然能直接比较）。

C++11 引入 **`enum class`** 彻底根治：
- 枚举值必须带作用域前缀（`HttpStatus::NotFound`）。
- 禁止隐式转 `int`，确实要取底层整数时显式 `static_cast<std::uint16_t>(code)`（反过来把外部整数强转进枚举前，必须先验证它是否在合法集合内）。
- **显式指定底层类型**：省略 `: Type` 时默认底层类型是 `int`（宽度随平台变）；写 `: std::uint16_t` 可精准锁定为 2 字节。
- **C++20 `using enum`**：只在当前函数或块作用域内省去前缀，不污染外部；配合**不写 `default:` 的 `switch`**，以后新增枚举值时 `-Wall` 下的 `-Wswitch` 会立刻帮你抓出漏写的分支！

```cpp
#include <cstdint>     // 提供 std::uint16_t
#include <iostream>    // 提供 std::cout
#include <string_view> // 提供 std::string_view（C++17 非拥有只读字符视图）

enum class HttpStatus : std::uint16_t { // 锁定底层为 2 字节无符号整数
    Ok = 200,
    NotFound = 404,
    ServerError = 500
};

std::string_view to_text(HttpStatus s) {
    using enum HttpStatus; // C++20：仅在本函数内免前缀（C++17 删去此行并写全名）
    switch (s) {           // 故意不写 default:，新增枚举值漏处理时 -Wswitch 会报警
        case Ok:          return "200 OK";
        case NotFound:    return "404 Not Found";
        case ServerError: return "500 Internal Server Error";
    }
    return "Unknown";
}

int main() {
    HttpStatus code{HttpStatus::NotFound};
    std::cout << "sizeof=" << sizeof(HttpStatus)
              << " text=" << to_text(code)
              << " num=" << static_cast<std::uint16_t>(code) << '\n'; // sizeof=2 text=404 Not Found num=404
    return 0;
}
```

---

## 四、C++17 结构化绑定与 C++20 指定初始化

### 1. 结构化绑定（Structured Binding，C++17）

支持拆包三类对象：**原生数组**、**所有非静态数据成员为 `public` 的简单类/结构体**、**元组协议类型（`std::pair` `std::tuple` `std::array`）**。

- **`auto [s, p, q] = t;`**：先**拷贝**一份 `t`，修改 `q` **不会**改 `t.qty`。
- **`auto& [s, p, q] = t;`**：直接绑定原对象 `t`，修改 `q` **直接改原件**。
- **`const auto& [k, v] : map`**：遍历 `std::map` 等大对象时的零拷贝只读首选。
- **注意**：所有绑定名必须共用同一个 `auto` 声明符和修饰符；绑定个数必须与成员个数严格一致，且按**声明顺序**匹配（日后调换结构体同类型字段顺序会悄悄换错语义，务必留意）。

### 2. 指定初始化（Designated Initializers，C++20）

让具名 `struct` 多返回值与构造调用一眼读懂每个字段，防写反同类型参数（如把 `width` 和 `height` 弄反）。

- **C++20 严格约束（对比 C99）**：
  1. 目标必须是聚合体。
  2. **必须严格按成员声明顺序书写**（倒序如 `{.latency_ms = 12, .ok = true}` 在 C++20 中直接**编译报错**！）。
  3. 不能与无名位置参数混用，不能重复指定同一成员。

```cpp
#include <cassert>  // 提供 assert
#include <cstdint>  // 提供 std::uint32_t
#include <iostream> // 提供 std::cout std::boolalpha

enum class Side { buy, sell };
struct Tick { Side side; int price; int qty; };

struct Response {
    bool ok{false};
    std::uint32_t latency_ms{};
    bool operator==(const Response&) const = default; // C++20：逐成员判等，避开填充字节陷阱
};

Response fetch_mock() {
    // C++20 指定初始化：必须先写 .ok 再写 .latency_ms
    return {.ok = true, .latency_ms = 12};
}

int main() {
    Tick t{Side::buy, 105, 2};
    auto [s, p, q] = t;   // 按值：拷贝副本
    q = 9;
    assert(q == 9 && t.qty == 2);

    auto& [side, price, qty] = t; // 按引用：绑定原记录
    ++qty;
    assert(t.qty == 3 && &price == &t.price);

    auto [is_ok, cost] = fetch_mock();
    Response saved{.ok = true, .latency_ms = 12};
    const auto& [ok_ref, lat_ref] = saved;
    std::cout << std::boolalpha
              << "ok=" << is_ok << " cost=" << cost << "ms"
              << " eq=" << (saved == fetch_mock())
              << " zero_copy=" << (&lat_ref == &saved.latency_ms) << '\n';
    return 0;
}
```

输出：`ok=true cost=12ms eq=true zero_copy=true`。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] C++ 中 `struct` 和 `class` 仅有的两个默认区别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 默认成员访问权限不同（`struct` 为 `public`，`class` 为 `private`）；默认继承方式不同（`struct` 为 `public`，`class` 为 `private`）。
> - 除此之外完全相同，内存位置由创建方式决定，与关键字无关。

### 2. [易混辨析] `enum class` 相比传统 `enum` 解决了哪些痛点？`using enum` 是哪版标准引入的？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 不污染外层作用域（防止同名枚举值冲突）；禁止隐式转成 `int`（防误比较）；支持显式指定底层整数类型（默认 `int`）。
> - `using enum` 是 **C++20** 引入的，可在当前函数或块作用域内省略前缀；配合不写 `default:` 的 `switch` 让 `-Wswitch` 拦截漏分支。

### 3. [笔试必考] 算一下 `struct A { char c; int i; char d; };` 与 `struct B { int i; char c; char d; };` 在常见 4 字节对齐下各自占多少字节？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - `A` 占 **`12` 字节**：`c@0` + `[填 3B]` + `i@4(4B)` + `d@8(1B)` + `[尾填 3B]`。
> - `B` 占 **`8` 字节**：`i@0(4B)` + `c@4(1B)` + `d@5(1B)` + `[尾填 2B]`。按对齐值降序排列能省空间。

### 4. [机制追问] 为什么不能用 `memcmp` 判断两个包含填充字节的 `struct` 是否相等？现代 C++ 怎么写？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 填充字节里可能残留未初始化垃圾值，`memcmp` 会把填充字节一起比，导致所有字段相同的两个对象被判为不相等。
> - C++20 直接在结构体内写 `bool operator==(const S&) const = default;` 逐成员比较。

### 5. [基础必答] C++17 结构化绑定支持哪几类对象？`auto` 和 `const auto&` 区别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 原生数组、公共数据成员简单结构体、以及元组协议类型（`std::pair` `std::tuple` `std::array`）。
> - `auto [a, b] = obj;` 会拷贝一份副本；`const auto& [a, b] = obj;` 或 `auto&` 直接绑定原对象零拷贝。

### 6. [易混辨析] C++20 指定初始化 `{.y = 2, .x = 1}` 能编译通过吗（假设先声明 `x` 再声明 `y`）？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - **不能！** C++20 严格要求指定初始化的字段名**按声明顺序书写**，且目标必须是聚合体、不可与位置参数混用、不可重复指定。

### 7. [易混辨析] C++17 与 C++20 在聚合类模板实参推导（CTAD）上有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - C++17 对聚合类模板（如 `Triad{1, 2, 3}`）需要手写推导指引 `template<class T> Triad(T, T, T) -> Triad<T>;`；C++20 起编译器自动支持，无需手写。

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

---

## 学习记录

- [ ] 彻底告别裸 `enum`，改用带显式底层类型的 `enum class`，并掌握 C++20 `using enum` 与 `-Wswitch` 检查。
- [ ] 会手算简单 `struct` 的字节对齐与填充，养成降序排列成员、用 `= default` 判等而非 `memcmp` 的习惯。
- [ ] 熟练使用 C++17 `const auto&` 零拷贝结构化绑定与 C++20 按声明顺序书写的指定初始化。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-08_std_array定长数组与C数组退化陷阱]]
- **下一课**　[[CPP-10_指针引用与const三层只读边界]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

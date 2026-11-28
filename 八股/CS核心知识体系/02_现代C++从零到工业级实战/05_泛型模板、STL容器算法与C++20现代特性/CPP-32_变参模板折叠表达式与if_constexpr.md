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

# CPP-32：变参模板、折叠表达式与 if constexpr

> [!abstract] 🧭 本课定位
> 学完本课，你能用 C++17 折叠表达式一行展开任意长度参数包，并用 `if constexpr` 在单个函数内完成编译期类型分派。
> - **上一课**：[[CPP-31_万能引用引用折叠与std_forward完美转发]] ｜ **下一课**：[[CPP-33_C++20_Concepts与requires编译期约束]]
> - **跨学科联动**：[[CPP-34_constexpr_consteval与constinit体系]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在编写日志打印器、序列化框架或通用工厂函数时，函数经常需要接收**数量不固定、类型各不相同**的参数。C++11 引入了变参模板，但在 C++17 之前用起来非常痛苦：

- **痛点 1：递归剥洋葱导致编译膨胀**。想要把 `sum(1, 2, 3, 4)` 累加起来，必须拆成“取第一个参数 + 递归处理剩余参数”和“0/1 参数终止重载”两个函数。每多传 1 个参数就多实例化 1 层模板，既拖慢编译速度，又让报错堆栈长达几十行。
- **痛点 2：普通 `if` 砍不掉类型不匹配的死分支**。假设你想写一个通用转字符串函数，里面写 `if (std::is_integral_v<T>) return std::to_string(val); else return val.substr(0, 3);`。哪怕传入的是 `int`，普通 `if` 依然会对 `else` 分支做完整类型检查，结果直接报“`int` 没有 `.substr()` 成员”而编译失败。

为了彻底解决这两个痛点，C++17 引入了一对黄金搭档：

- **折叠表达式（Fold Expression）**：不再写递归函数，而是直接告诉编译器“用某个二元运算符把参数包里的元素横向连起来”，一次性在单个函数内展开。
- **编译期条件分支（`if constexpr`）**：条件必须在编译期求值；未命中的分支在模板实例化时直接被**丢弃（Discarded）**，不再对依赖模板参数的代码做类型检查。

> [!summary] ⚡ 核心结论
> 1. **声明在左、展开在右**：声明形参包时 `...` 贴着类型右侧（`Args&&... args`），展开表达式时 `...` 写在整个模式右侧（`func(args)...`）。
> 2. **折叠必带外层括号**：4 种折叠表达式外层的一对圆括号 `(...)` 是语法强制要求，不能省略。
> 3. **逗号折叠是遍历神器**：`((expr(args)), ...)` 严格按从左到右求值，且支持 0 参数空包（安全退化为 `void()`）。
> 4. **适用边界（何时不该用）**：若实参全是**同一种类型**（如 20 个 `int`），请改用 `std::initializer_list<int>` 或 `std::span<const int>`，只生成 1 份机器码；若参数个数直到运行期才确定，改用 `std::vector` 或 `std::variant`。

---

## 二、核心原理分步讲透

### 2.1 形参包（Parameter Pack）的声明与展开规则

形参包分为**模板参数包**（装一堆类型，如 `typename... Args`）和**函数参数包**（装一堆变量，如 `Args&&... args`）。操作它们只有三个核心动作：

1. **查询长度**：用 `sizeof...(Args)` 或 `sizeof...(args)` 在编译期直接算出参数个数（返回 `std::size_t` 常量，O(1) 且不求值实参）。
2. **区分 `...` 的位置**：`...` 放在谁右边，就以谁为单位进行复制展开。`func(args...)` 只展开实参列表；`func(args)...` 才会把整个函数调用复制多份。
3. **双包锁步展开**：当模式中同时出现 `Args` 和 `args`（如 `std::forward<Args>(args)...`）时，要求两者长度相同，编译器按位置一一配对展开。

| 写法 | 展开模式说明 | 设传入 3 个参数 `(a0, a1, a2)` 的展开结果 |
| :--- | :--- | :--- |
| `func(args...)` | `...` 紧贴 `args`，只展开成逗号分隔的实参 | `func(a0, a1, a2)` |
| `func(args)...` | `...` 在调用右侧，重复整个 `func(...)` 模式 | `func(a0), func(a1), func(a2)` |
| `std::forward<Args>(args)...` | 类型包与变量包按索引同步配对展开 | `forward<A0>(a0), forward<A1>(a1), forward<A2>(a2)` |

### 2.2 四种折叠表达式与结合性流向

折叠表达式用同一套语法替代了 C++11 的递归模板，按“是否带初始值 `init`”和“括号向左还是向右结合”分为 4 种形式：

```mermaid
flowchart LR
    A["折叠表达式 (Fold Expression)"] --> B["一元右折叠: (pack op ...)"]
    A --> C["一元左折叠: (... op pack)"]
    A --> D["二元右折叠: (pack op ... op init)"]
    A --> E["二元左折叠: (init op ... op pack)"]
    B --> B1["展开: p1 op (p2 op (p3 op p4))"]
    C --> C1["展开: ((p1 op p2) op p3) op p4"]
    D --> D1["展开: p1 op (p2 op (p3 op init))"]
    E --> E1["展开: (((init op p1) op p2) op p3)"]
```

理解左折叠与右折叠的关键是看 **`...` 站在哪一边**，哪边就先加括号：

- **一元左折叠 `(... - args)`**：`...` 在左边，优先从左向右结合，等价于 `((a1 - a2) - a3)`。
- **一元右折叠 `(args - ...)`**：`...` 在右边，优先从右向左结合，等价于 `a1 - (a2 - a3)`。
- **二元折叠的典型用途**：流输出 `std::cout << a1 << a2` 必须把流对象放在最左边且左结合，因此必须写成二元左折叠 `(std::cout << ... << args)`。

```mermaid
flowchart TD
    subgraph Old["C++11 递归展开 sum(1,2,3,4): 生成 4 个独立函数符号"]
        R4["sum(4 参)"] --> R3["sum(3 参)"] --> R2["sum(2 参)"] --> R1["sum(1 参终止重载)"]
    end
    subgraph New["C++17 折叠表达式 (... + args): 仅 1 个扁平函数"]
        F1["sum(4 参): 直接展平为 ((1 + 2) + 3) + 4"]
    end
```

### 2.3 空参数包的默认求值规则

当调用者一个参数都不传（`sizeof...(Args) == 0`）时，一元折叠能否通过编译完全取决于运算符有没有“单位元”：

| 运算符 | 空包一元折叠的结果 | 原理解释与工程建议 |
| :--- | :---: | :--- |
| `&&` | `true` | 逻辑与的单位元是 `true`（“所有元素均满足”在空集上成立） |
| `\|\|` | `false` | 逻辑或的单位元是 `false`（“存在元素满足”在空集上为假） |
| `,` | `void()` | 逗号空操作，最安全的变参遍历外壳 |
| `+`, `-`, `*`, `<<` 等 30+ 运算符 | **编译报错** | 无内置单位元，必须改用二元折叠提供初值，如 `(0 + ... + args)` |

### 2.4 `if constexpr` 的编译期裁剪机理

C++ 模板编译分为**第一阶段（模板定义期）**和**第二阶段（模板实例化期）**。`if constexpr` 的核心工作发生在第二阶段：

1. **条件求值**：编译器在实例化模板时，先在编译期求出 `if constexpr (cond)` 的布尔结果。
2. **丢弃未命中分支**：如果 `cond` 为 `false`，`if` 分支内部的语句会被标记为**已丢弃语句（Discarded Statement）**，不生成目标代码，也不对依赖模板参数 `T` 的表达式做语义校验。
3. **不参与 `auto` 返回类型推导**：如果函数返回类型是 `auto`，被丢弃分支里的 `return` 语句会被完全忽略，因此不同分支可以返回完全不同的类型（例如 `int` 和 `std::string`）。
4. **第一阶段陷阱（`static_assert(false)` 为何报错）**：不依赖 `T` 的代码在第一阶段定义模板时就会被立即检查。在 C++17/20 中，如果在 `else` 分支直接写 `static_assert(false)`，不等实例化就会炸。标准做法是定义一个依赖 `T` 的变量模板 `always_false_v<T>`，把报错延迟到该分支真的被命中时。

> [!note]- 🔎 进阶拓展：`-O2` 汇编展平与非模板函数中的 `if constexpr`
> - **1. `-O2` 汇编表现**：`(0 + ... + args)` 传入 4 个 `int` 时，编译器直接将其展平为连续的 `lea` 与 `add` 指令，没有任何函数调用或栈帧开辟开销。
> - **2. 非模板普通函数里的 `if constexpr`**：在非模板函数里没有“延迟实例化”阶段，被丢弃分支依然会做完整的语法与类型检查，只是不生成机器码。
> - **3. C++23 改进**：C++23（P2593R1）已正式允许在 `if constexpr` 丢弃分支中直接写 `static_assert(false)`，不再需要 `always_false_v<T>` 技巧。

---

## 三、动手实践：分步拆解与可运行实验

下面把所有知识点拆成 **3 个 15~30 行的最小独立程序**，每看懂一个概念就亲手编译运行验证。

### 环境准备：创建实验目录

**步骤 1：创建本地实验文件夹**
```bash
mkdir -p ~/cs-lab/cpp-32
```
- `mkdir`：创建目录；`-p`：父目录不存在时自动补建且已存在时不报错；`~`：当前用户家目录。

**步骤 2：进入实验目录**
```bash
cd ~/cs-lab/cpp-32
```
- `cd`：切换工作目录到 `~/cs-lab/cpp-32`，后续直接用相对路径编译。

### 实验 1：左右折叠结合性与空参数包默认行为

本实验验证 `-` 运算符左折叠与右折叠结果差异，以及空参数包调用 `&&` 折叠的默认值。

**步骤 1：编写 `exp1_fold.cpp`**
```cpp
#include <iostream>

template <typename... Ts> auto left_sub(Ts... args)  { return (100 - ... - args); }
template <typename... Ts> auto right_sub(Ts... args) { return (args - ...); }
template <typename... Ts> bool all_positive(Ts... args) { return ((args > 0) && ...); }

int main() {
    std::cout << "left_sub(10, 20, 5)  = " << left_sub(10, 20, 5) << "\n";
    std::cout << "right_sub(10, 20, 5) = " << right_sub(10, 20, 5) << "\n";
    std::cout << std::boolalpha;
    std::cout << "all_positive(1, 5)   = " << all_positive(1, 5) << "\n";
    std::cout << "all_positive()       = " << all_positive() << "\n";
    return 0;
}
```

**步骤 2：编译实验 1**
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_fold.cpp -o exp1_fold
```
- `-std=c++20`：启用 C++20 标准；`-O2`：开启二级优化以展平折叠表达式；`-Wall -Wextra`：开启全面警告；`-o exp1_fold`：指定输出文件名。

**步骤 3：运行实验 1 并解读输出**
```bash
./exp1_fold
```
- `./exp1_fold`：执行当前目录下编译生成的二进制程序。

**预期输出与关键字段解读**：
```text
left_sub(10, 20, 5)  = 65
right_sub(10, 20, 5) = -5
all_positive(1, 5)   = true
all_positive()       = true
```
- `65` vs `-5`：左折叠按 `((100 - 10) - 20) - 5` 算得 `65`；右折叠按 `10 - (20 - 5)` 算得 `-5`。
- `all_positive() = true`：空包 `&&` 一元折叠返回逻辑与单位元 `true`；若在 `main()` 中加入 `right_sub();`，则会因算术运算符无空包默认值而直接编译报错。

### 实验 2：逗号折叠实现从左到右遍历与 `tuple` 打印

本实验用逗号折叠保证从左到右求值，并配合 `std::index_sequence` 遍历异构容器 `std::tuple`。

**步骤 1：编写 `exp2_comma.cpp`**
```cpp
#include <cstddef>
#include <iostream>
#include <string>
#include <tuple>
#include <utility>

template <typename... Args>
void log_items(const char* tag, Args&&... args) {
    std::cout << "[" << tag << "] (n=" << sizeof...(Args) << "): ";
    ((void)(std::cout << std::forward<Args>(args) << " "), ...); // (void) 防逗号重载劫持
    std::cout << "\n";
}

template <typename Tuple, std::size_t... Is>
void print_tuple_impl(const Tuple& tp, std::index_sequence<Is...>) {
    ((std::cout << (Is == 0 ? "" : ", ") << std::get<Is>(tp)), ...);
}

template <typename... Ts>
void print_tuple(const std::tuple<Ts...>& tp) {
    std::cout << "(";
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
- `std::forward<Args>(args)`：保留实参原有左/右值属性；`std::index_sequence_for<Ts...>{}`：编译期生成 `0, 1, 2` 下标包，并用 `Is == 0 ? "" : ", "` 避开首元素前的逗号。

**步骤 2：编译实验 2**
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_comma.cpp -o exp2_comma
```
- 参数含义同实验 1：按 C++20 编译 `exp2_comma.cpp` 并生成 `exp2_comma`。

**步骤 3：运行实验 2 并解读输出**
```bash
./exp2_comma
```
**预期输出与关键字段解读**：
```text
[INFO] (n=3): 42 3.14 cpp17 
[EMPTY] (n=0): 
(100, item, 2.5)
```
- `(n=3)` 与 `(n=0)` 由 `sizeof...(Args)` 编译期求得；`log_items("EMPTY")` 演示 0 参数逗号折叠安全退化为 `void()`。

### 实验 3：`if constexpr` 编译期分支裁剪与多态返回

本实验验证 `if constexpr` 如何跳过无效分支的类型检查，以及在 `auto` 返回类型下返回不同类型。

**步骤 1：编写 `exp3_if_constexpr.cpp`**
```cpp
#include <iostream>
#include <string>
#include <string_view>
#include <type_traits>

struct User { int id; std::string name; };

template <typename T>
std::string to_debug_str(const T& val) {
    using RawT = std::remove_cvref_t<T>;
    if constexpr (std::is_arithmetic_v<RawT>) return std::to_string(val);
    else if constexpr (std::is_convertible_v<RawT, std::string_view>) return "\"" + std::string(val) + "\"";
    else return "User#" + std::to_string(val.id) + "(" + val.name + ")";
}

template <typename T>
auto unwrap_or_label(const T& val) {
    if constexpr (std::is_integral_v<T>) return val * 10; // T=int 返回 int
    else return std::string("non-integral");               // T=const char* 返回 string
}

int main() {
    User u{7, "Alice"};
    std::cout << to_debug_str(42) << " | " << to_debug_str("hi") << " | " << to_debug_str(u) << "\n";
    std::cout << "unwrap(5) = " << unwrap_or_label(5) << ", unwrap(\"hi\") = " << unwrap_or_label("hi") << "\n";
    return 0;
}
```

**步骤 2：编译实验 3**
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_if_constexpr.cpp -o exp3_if_constexpr
```

**步骤 3：运行实验 3 并解读输出**
```bash
./exp3_if_constexpr
```
**预期输出与关键字段解读**：
```text
42 | "hi" | User#7(Alice)
unwrap(5) = 50, unwrap("hi") = non-integral
```
- 传入 `42` 时，`else` 分支里的 `val.id` 不参与类型检查；`unwrap_or_label` 两次调用分别推导出 `int` 与 `std::string` 返回类型。

> [!tip] 改一行小实验
> 把 `to_debug_str` 第一个 `if constexpr` 删掉 `constexpr` 改成普通 `if`，重新编译会立刻报错 `request for member 'id' in 'val', which is of non-class type 'const int'`，直观证明普通 `if` 无法丢弃死分支。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：在 C++17/20 的 `if constexpr` 里直接写 `static_assert(false)`

- **原因**：`false` 不依赖模板参数 `T`，编译器在第一阶段解析模板定义时就会立刻触发断言失败，根本等不到分支裁剪。

```cpp
// ❌ 错误写法：模板还没实例化就会在定义阶段直接编译报错
template <typename T>
void process(T v) {
    if constexpr (std::is_integral_v<T>) { std::cout << v << "\n"; }
    else { static_assert(false, "Unsupported type!"); }
}

// ✅ 正确写法：用依赖 T 的变量模板把求值推迟到第二阶段实例化
template <typename>
inline constexpr bool always_false_v = false;

template <typename T>
void process(T v) {
    if constexpr (std::is_integral_v<T>) { std::cout << v << "\n"; }
    else { static_assert(always_false_v<T>, "Unsupported type!"); }
}
```

### 4.2 踩坑 2：折叠表达式漏掉外层圆括号，或流输出写反方向

- **原因**：外层括号是折叠表达式语法不可缺少的一部分；且 `operator<<` 左操作数必须是 `std::ostream&`，写反方向会变成整数按位左移而报错。

```cpp
// ❌ 错误写法：缺外层括号，且展开成 os << (a1 << (a2 << ...))
template <typename... Args>
void stream_print(std::ostream& os, const Args&... args) {
    os << args << ...;
}

// ✅ 正确写法：二元左折叠，外层带括号，保持 os 始终在最左端
template <typename... Args>
void stream_print(std::ostream& os, const Args&... args) {
    (os << ... << args);
}
```

### 4.3 踩坑 3：混淆 `func(args...)` 与 `func(args)...`

- **原因**：`...` 放在括号内仅把参数包拆成多个实参传给一次 `func`；放在括号外才会对每个参数分别调用一次 `func`。

```cpp
// ❌ 错误写法：只想打印每个参数，却把所有参数塞进一次 print 调用
template <typename... Args>
void call_each(Args... args) {
    print_one(args...); // 报错：print_one 只收 1 个参数，却传了 N 个
}

// ✅ 正确写法：模式在括号外展开，并用逗号折叠串联多次调用
template <typename... Args>
void call_each(Args... args) {
    (print_one(args), ...); // 展开为 print_one(a0), print_one(a1), ...
}
```

---

## 五、自测与面试追问

1. **一元左折叠 `(... - args)` 与一元右折叠 `(args - ...)` 传入 `(10, 5, 2)` 分别算得多少？**
2. **为什么用 `std::cout` 串联打印必须写成二元左折叠 `(std::cout << ... << args)`？**
3. **折叠表达式相比 C++11 递归展开，编译期和运行期有哪些实质优势？**

> [!tip]- 💡 点击查看解析
> 1. **左折叠得 `3`，右折叠得 `7`**：一元左折叠是 `(10 - 5) - 2 = 3`；一元右折叠是 `10 - (5 - 2) = 7`。遇到 `-`、`/` 等非结合运算时，必须严格核对 `...` 所在位置。
> 2. **`<<` 是左结合且左操作数必须是流对象**：`(std::cout << ... << args)` 展开为 `((std::cout << a1) << a2) << a3`，每一步返回的 `std::ostream&` 正好交给下一个 `<<`；若写成右折叠则会先对参数做 `a1 << a2` 位移运算导致编译错误。
> 3. **编译更快、符号更少、更易内联**：从生成 $N$ 层递归函数符号降为 1 个扁平函数，避免耗尽模板递归深度，报错信息直接定位在单函数内部，`-O2` 下优化器更容易把运算折叠为常量或连续指令。

---

## 六、本课通关打卡

- [ ] 能默写 4 种折叠表达式的括号结合方向，以及 `&&`（`true`）、`||`（`false`）、`,`（`void()`）的空包默认值。
- [ ] 已独立编译运行 `exp1_fold.cpp`、`exp2_comma.cpp` 与 `exp3_if_constexpr.cpp`，并完成“删掉 `constexpr` 看普通 `if` 报错”的验证实验。
- [ ] 牢记流输出折叠 `(os << ... << args)` 写法及 C++17/20 下 `always_false_v<T>` 防坑技巧。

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

# CPP-32　用参数包一次处理多种字段

第 32 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-33](<CPP-33_C++20_Concepts与requires编译期约束.md>)

**学完要能做到**　从零个、一个到多个参数手推展开，分清结合方向和执行顺序。

**先修**　[CPP-30 让类型和长度成为编译期参数](<CPP-30_类模板特化偏特化与非类型模板参数.md>) · [CPP-31 把调用者的左右值语义传到下一层](<CPP-31_万能引用引用折叠与std_forward完美转发.md>)

## 先解决一个问题

日志行有时只有编号，有时同时带编号、价格和文字来源。若为一项、两项、三项分别写重载，接口会不断膨胀。变参模板允许函数声明一串编译时已知类型、长度可为零的参数。本节先处理一组计数任务，再看同一写法如何替代重复的日志拼接代码。

### 省略号在不同位置做什么

class... T 声明类型参数包，const T&... x 把每一个类型变成相应的只读引用形参。若调用 total(7, name)，可以想象生成两个形参，分别绑定整数与字符串。sizeof...(x) 回答参数个数，不是对象字节数。写 units(x) 时还没有指明是哪一项，要用包展开或折叠告诉编译器如何把这一份模式应用到各项。

### 用有初值的左折叠写累计器

把 (0 + ... + units(x)) 对 a、b、c 展开，会得到 ((0+units(a))+units(b))+units(c)。空包没有待展开项，保留初始零。用 size_t 的零可以避免空调用返回类型意外变成 int。若改成减法，(8-3)-1 为四，而 8-(3-1) 为六，左右折叠就不能互换。只有部分运算允许没有初值的一元空折叠，接口应主动设计空输入含义。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["字段包"] --> N1["逐个求 units"] --> N2["从零开始折叠"] --> N3["总长度"]
```

| 调用 | 逐项贡献 | 结果 |
| --- | --- | --- |
| total() | 初值零 | 0 |
| total(7) | 一个标量 | 1 |
| total(7,ABC) | 标量1与字符串3 | 4 |
| total(空字符串,7,9) | 零与两个标量 | 2 |

### 对照代码读懂每一步

展开 total(7,string) 得到先把零和整数的一个单位相加，再加字符串长度。空包保留起始值。if constexpr 在实例化时舍弃不选的依赖分支，所以对 int 无需提供 size。对于非整数又没有 size 的类型，仍需约束接口。这里的长度是练习计量规则，不能直接用作网络编码长度。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 变参折叠与类型萃取速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::is_integral_v<T>` / `std::is_arithmetic_v<T>` / `std::is_convertible_v<From, To>` | `<type_traits>`（**C++17**） | 编译期类型分类：`is_integral_v`（整数含 `bool`/`char`）、`is_arithmetic_v`（整数或浮点）、`is_convertible_v`（能否隐式转换）。 | C++17 新增 `*_v` 变量模板；配合 `if constexpr` 可在模板实例化期丢弃未选分支。 |
| `std::remove_cvref_t<T>` | `<type_traits>`（**C++20**） | 一次性剥离引用及顶层 `const`/`volatile`。 | **C++17 无此别名**，须写成 `std::remove_cv_t<std::remove_reference_t<T>>`。 |
| `std::string_view` | `<string_view>`（**C++17**） | 非拥有只读连续字符视图（指针 + 长度），无堆分配；适合统一接受 `const char*` 与 `std::string`。 | 不可延长临时 `std::string` 的寿命；实验 3 用 `is_convertible_v<RawT, std::string_view>` 分流文本类型。 |
| `std::tuple<Ts...>` / `std::make_tuple(...)` / `std::get<Is>(tp)` | `<tuple>`（C++11） | 异构定长元组；`std::get<Is>(tp)` 按编译期下标 `Is` 提取元素引用。 | 需搭配编译期下标包展开，运行期变量不能传给 `std::get<i>`。 |
| `std::index_sequence<Is...>` / `std::index_sequence_for<Ts...>` | `<utility>`（**C++14**） | 在编译期生成 `0, 1, ..., sizeof...(Ts)-1` 整数包，用于驱动折叠表达式遍历 `tuple`。 | 同族还有 `std::make_index_sequence<N>`；`std::forward<Args>(args)` 保留转发参数值类别。 |
| `std::size_t` / `std::string` / `std::to_string` / `std::boolalpha` / `std::cout` / `assert` | `<cstddef>` / `<string>` / `<iostream>` / `<cassert>` | 无符号长度类型、字符串与数值转文本、布尔字面量格式输出、运行期断言。 | `std::size_t{0}` 用作左折叠初值可防止空包返回类型意外退化为 `int`。 |
| 折叠表达式 & `if constexpr` | 核心语法（**C++17**） | `(init op ... op pack)` 左折叠、`(pack op ...)` 一元右折叠；`if constexpr` 编译期裁剪未选中分支。 | 一元空折叠仅对 `&&`（`true`）、`||`（`false`）、`,`（`void()`）有默认值，算术空折叠报错；逗号折叠强转 `(void)(expr)` 防重载劫持。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准（实验 3 `std::remove_cvref_t` 必需）；主实验与实验 1/2 用 `-std=c++17` 即可编译。 | 折叠表达式与 `if constexpr` 本身均从 **C++17** 引入，C++14 不支持。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` / `-o <file>` | 二级优化（展平折叠表达式）、全面警告、严格标准报错、指定输出文件名。 | `sizeof...(Args)` 是编译期运算符，返回参数个数而非字节数。 |
| `mkdir -p` / `cd` / `./` / `.\demo.exe` | 递归建目录、切换目录、从当前目录执行程序。 | 删掉 `if constexpr` 中的 `constexpr` 会立刻在 `int` 实例化的死分支上报错。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <cstddef>
#include <string>
#include <type_traits>
template <class T> std::size_t units(const T &x) {
    if constexpr (std::is_integral_v<T>)
        return 1;
    else
        return x.size(); // 当前约定其余输入为字符串。
}
template <class... T> std::size_t total(const T &...x) {
    return (std::size_t{0} + ... + units(x));
}
int main() {
    // 空包返回初值，后两组再覆盖异构字段和空字符串。
    assert(total() == 0);
    assert(total(7, std::string("ABC")) == 4);
    assert(total(std::string{}, 7, 9) == 2);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### if constexpr 为什么能让同一模板接收两类输入

本例用 std::is_integral_v<T> 在实例化时判断是否为整数。整数分支返回一；对于这里约定的字符串类型，另一路调用 size。普通运行期 if 通常要求两边都能作为当前类型的代码编译，而 if constexpr 在模板实例化时可以丢弃未选分支。被丢弃处仍要能被解析，也不能用它掩盖所有与模板参数无关的非法代码。当前接口对既非整数又没有 size 的类型并不友好，下一课用约束改进。

### 为什么折叠方向不等于所有参数求值顺序

加号规定怎样把结果结合起来，不保证每个有副作用的操作都严格按源码先后执行。若想依次写日志，可对转换为 void 的每项动作使用内建逗号折叠。还要区分进入函数之前实参的求值与进入函数之后按包顺序执行的操作，两者不是同一阶段。

### 折叠前先写出三项结果

| 形式 | 展开 | 注意 |
| --- | --- | --- |
| 一元左折叠减法 | (a−b)−c | 10、3、2 得 5 |
| 一元右折叠减法 | a−(b−c) | 10、3、2 得 9 |
| 带零初值的左折叠加法 | ((0+a)+b)+c | 空包仍有初值 |
| 内建逗号折叠 | 顺序处理每项并丢弃前项的值 | 结合形式和求值顺序需要分别判断 |

## 用同一条规则解释更多情况

先尝试回答“传入字符串字面量为何和 std::string 不一样？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P077

分别展开零项、一项和三项，核对初始值是否改变结果以及结合次序是否重要。

> [!example]- 参数包与折叠 · Variadic Templates
> C++20 · 已编译运行
>
> **机制与边界**
>
> 参数包允许零个参数。用带初值的二元折叠求和，空包返回初值。对减法手算左折叠与右折叠，三个数 8、3、1 分别得到 4 和 6。
>
> 折叠方向决定展开后的括号结构。操作数的求值顺序还取决于运算符。要按顺序记录副作用，可将每个表达式转为 void 并使用内建逗号折叠。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["8与3与1"]
>     N0 --> N1["左结合得4"]
>     N1 --> N2["右结合得6"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 折叠方向决定展开后的括号结构。
> template <class... T> constexpr int left(T... x) {
>     return (... - x);
> }
> template <class... T> constexpr int right(T... x) {
>     return (x - ...);
> }
>
> int main() {
>     // 三个数的减法不满足结合律，最容易看出左右折叠区别。
>     // 预期结果　左右折叠分别为 4 与 6
>     static_assert(left(8, 3, 1) == 4);
>
>     static_assert(right(8, 3, 1) == 6);
> }
> ```
>
> **预期结果**　左右折叠分别为 4 与 6。
>
> **面试自测**
>
> **折叠的括号能保证求值顺序吗？**
>
> > [!answer]- 展开参考回答
> > 折叠方向决定展开后的括号结构。结合程序说明时，三个数的减法不满足结合律，最容易看出左右折叠区别。
>
> **实战练习**
>
> 加入带初值的求和版本，要求空参数调用返回零。
>
> > [!tip]- 验收思路与错误定位
> > 把参数展开写到纸上，左折叠为 (8−3)−1，右折叠为 8−(3−1)。空参数求和要提供加法单位元；二元减法并没有同样的空包默认含义。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

## 合上代码做一次复盘

**面试问题**　传入字符串字面量为何和 std::string 不一样？

> [!tip]- 回答与理由
> 只读引用形参可以保留原始字符数组类型。数组没有成员 size，若希望支持字面量，要先明确统计的是存储长度还是可见文本长度。使用 std::size 得到的数组长度可能包含终止零。明确转成 string_view 可选择按文本语义处理。

**独立练习**　新增一个按顺序打印每项贡献的函数，再测试空包、单整数、空串和混合输入。给无法统计的类型增加可读的编译期诊断。。

> [!success]- 验收与解法
> 把累计结果与打印动作分开，先核对纯计算，再观察顺序。用三项贡献 1、3、0 使顺序错误有迹可循。空调用不能打印多余分隔符。这里的总和按小规模输入处理，大规模计数还需验证 size_t 的加法上界。

**下一步**　[CPP-33 让模板在接口处拒绝错误类型](<CPP-33_C++20_Concepts与requires编译期约束.md>)。下一课要解决的问题是如何把函数体中的隐含要求改写为 Concepts，理解与 SFINAE 的关系。

## 第二遍精读与对照实验

建议读完[CPP-33 让模板在接口处拒绝错误类型](<CPP-33_C++20_Concepts与requires编译期约束.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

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

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能默写 4 种折叠表达式的括号结合方向，以及 `&&`（`true`）、`||`（`false`）、`,`（`void()`）的空包默认值。
- [ ] 已独立编译运行 `exp1_fold.cpp`、`exp2_comma.cpp` 与 `exp3_if_constexpr.cpp`，并完成“删掉 `constexpr` 看普通 `if` 报错”的验证实验。
- [ ] 牢记流输出折叠 `(os << ... << args)` 写法及 C++17/20 下 `always_false_v<T>` 防坑技巧。

## 规则依据

[C++20 工作草案 N4861 · expr.prim.fold](https://github.com/cplusplus/draft/blob/n4861/source/expressions.tex#L2401)　核对要点为折叠表达式的形式与展开方向。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-31_万能引用引用折叠与std_forward完美转发]]
- **下一课**　[[CPP-33_C++20_Concepts与requires编译期约束]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

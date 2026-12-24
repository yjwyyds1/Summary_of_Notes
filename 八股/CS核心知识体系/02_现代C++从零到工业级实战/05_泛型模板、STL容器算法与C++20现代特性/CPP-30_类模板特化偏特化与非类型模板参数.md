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

# CPP-30　让类型和长度成为编译期参数

第 30 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-31](<CPP-31_万能引用引用折叠与std_forward完美转发.md>)

**学完要能做到**　从数组长度推导走到主模板、偏特化与全特化。

**先修**　[CPP-08 三个固定档位应该怎样传给函数](<../02_复合类型、借用视图与内存生命周期/CPP-08_std_array定长数组与C数组退化陷阱.md>) · [CPP-16 让一笔订单只能处于允许的状态](<../03_RAII、面向对象与多态底层机制/CPP-16_class封装类不变量初始化列表与explicit.md>) · [CPP-19 给价格定义加法和排序](<../03_RAII、面向对象与多态底层机制/CPP-19_运算符重载规范与C++20三路比较.md>)

## 先解决一个问题

交易所 A 提供三档行情，B 提供五档。两个求和函数只有数组长度不同。把长度改成运行期参数虽然也能循环，却失去接口直接约束固定档数的机会。能否让编译器看见传入数组时自己确定长度？先写出一份模式，再用具体类型和数值代入，这就是本课的模板。

### 读懂尖括号里两种参数

`template<class T, std::size_t N>` 声明了一个类型参数 T 和一个编译期数值参数 N。对 `std::array<int,3>` 调用 sum 时，编译器将参数模式与实际类型匹配，得到 T 为 int、N 为三。随后检查代入后的函数体是否合法。不同的参数组合可以形成不同函数实例。若 T 不支持加法，只有真正需要相应表达式时才可能暴露诊断。模板的一项成本是更多编译工作，不能简单推断每个实例最终都在二进制里独占一份机器码。

### 类模板怎样选择实现

先定义 `Kind<T>` 作为默认分类。`Kind<T*>` 只对某一类形状提供不同实现，被指向的 T 仍可变化，这叫偏特化。`Kind<void*>` 把参数完全确定，属于全特化。对 const int*，模式 T* 可以推出 T 为 const int；对 int* const，最外面的 const 属于指针本身，不再是未经限定的指针模式。匹配依赖实际模板实参，不能把普通函数调用中的各种隐式转换随意带进来。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["实参类型"] --> N1["推导 T 与 N"] --> N2["选择类模板实现"] --> N3["检查结果"]
```

| 实参 | 匹配推导 | 分类结果 |
| --- | --- | --- |
| int | 没有指针形状 | 普通值 |
| int指针 | 被指向类型为int | 指针 |
| 指向只读int的指针 | 被指向类型保留const | 指针 |
| void指针 | 完整特化可用 | 专用分支 |
| 带顶层const的指针 | 当前模式不覆盖此层 | 回到主模板 |

### 对照代码读懂每一步

从右往左读两个易混类型。const int* 是指向只读整数的指针，能被 T* 匹配，T 为 const int。int* const 是指针自身不可改，它作为显式模板实参时顶层限定仍在，故本例选主模板。若存在多个互不更特化的匹配候选，会产生歧义。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 模板与萃取接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::array<T, N>` | `<array>`（C++11） | 定长连续数组；`N` 为编译期 `std::size_t` 非类型模板参数（NTTP），可直接参与模板推导 `sum(const std::array<T, N>&)`。 | `array<int, 3>` 与 `array<int, 4>` 是完全不同的类型；零堆分配，对象大小随 `N` 线性变化。 |
| `std::size_t` | `<cstddef>`（C++98） | 无符号大小与数组长度类型，常用作 NTTP 维度参数。 | `std::size_t` 不可直接替换为有符号 `int` 参与无检查混合比较。 |
| `std::same_as<A, B>` | `<concepts>`（**C++20**） | C++20 概念，检查 `A` 与 `B` 是否为完全相同的类型（双向满足）。 | 实验 3 用它验证 `FloatBox<+0.0>` 与 `FloatBox<-0.0>` 类型不同（浮点 NTTP 按位模式区分）；**C++17 无此头文件**，改用 `std::is_same_v<A, B>`。 |
| `std::is_pointer_v<T>` / `std::remove_reference_t<T>` / `std::remove_cv_t<T>` / `std::true_type` / `std::false_type` | `<type_traits>`（C++11 / `*_t` C++14 / `*_v` C++17） | 编译期类型特征查询与剥离：`remove_reference_t` 先去引用再查指针；`remove_cv_t` 只去最外层（顶层）`const`/`volatile`，不剥离 `const int*` 的底层 `const`；`true_type`/`false_type` 是自定义萃取常用基类。 | 规范化顺序极易出错：`is_pointer_v<int*&>` 为 `false`，先去引用才为 `true`。 |
| `std::optional<T>` / `std::nullopt` / `.has_value()` / `.value_or(def)` | `<optional>`（**C++17**） | 巩固自测中用于表达查找“命中值或空缺”，分离合法零值 `0` 与查无结果。 | `value_or` 返回兜底值可能混淆状态；`value()` 为空时抛 `bad_optional_access`。 |
| `std::vector<T>` | `<vector>`（C++98） | 动态数组，配合模板参数 `Predicate` 示范通用查找回调 `first_match`。 | 传 lambda 模板参数优于过早使用 `std::function`（零类型擦除开销）。 |
| `std::string` / `std::string_view` / `std::cout` / `std::boolalpha` / `assert` | `<string>` / `<string_view>`（C++17） / `<iostream>` / `<cassert>` | 字符串值、零分配只读字符视图（`std::string(sv)` 构造函数为 `explicit`，需显式转换以暴露堆分配成本）、输出与布尔字面格式、运行期断言。 | `static_assert` 在编译期零开销校验特化匹配结果。 |
| `std::strcmp(a, b)` | `<cstring>`（C++98） | 按字典序比较两个以 `'\0'` 结尾的 C 字符串，相等返回 `0`，`a < b` 返负数，`a > b` 返正数。 | 不能用 `>`/`==` 直接比较 `const char*`（那是在比较指针地址而非字符串内容）。 |
| `__cplusplus` 宏 | 语言内置预定义宏（C++98 起） | 指示当前编译模式所遵循的 C++ 标准版本整型值（`201103L` / `201402L` / `201703L` / `202002L`）。 | Windows MSVC 默认报告旧值 `199711L`，需加编译选项 `/Zc:__cplusplus` 才反映真实标准。 |
| C++20 Structural Type NTTP | 核心语法（**C++20**） | C++20 允许满足结构化类型条件的字面类（如 `struct FixedString`，所有非静态数据成员必须 `public` 且非 `mutable`）与浮点数作非类型模板参数。 | **C++17 不支持**浮点或自定义类作 NTTP（仅支持整数、枚举、指针、引用等）；把 `struct` 改 `class` 变私有成员会直接编译报错。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准（实验 3 `FixedString`/浮点 NTTP 与 `<concepts>` 的 `std::same_as` **必需**）。 | 巩固自测中的 `first_match` + `std::optional` 是 **C++17 对照示例**，用 `-std=c++17` 即可编译。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` / `-o <file>` | 二级优化、全面警告、严格报错非标准扩展、指定输出文件名。 | 模板定义通常须放头文件以便实例化点可见；函数模板不支持偏特化，需转交类模板静态成员或改写重载。 |
| `mkdir -p` / `cd` / `./` / `.\demo.exe` | 递归创建目录、进入实验目录、从当前目录执行程序。 | 保留 `assert`，勿定义 `NDEBUG`。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <array>
#include <cassert>
#include <cstddef>
template <class T, std::size_t N> long long sum(const std::array<T, N> &a) {
    long long total = 0;
    for (auto value : a)
        total += value; // 本例只承诺小整数数组。
    return total;
}
template <class T> struct Kind {
    static constexpr int id = 0;
};
template <class T> struct Kind<T *> {
    static constexpr int id = 1;
};
template <> struct Kind<void *> {
    static constexpr int id = 2;
};
int main() {
    // 数组同时携带元素类型和个数，两者都能从参数推导。
    std::array<int, 3> a{1, 2, 3};
    assert(sum(a) == 6);
    static_assert(Kind<int>::id == 0 && Kind<const int *>::id == 1);
    static_assert(Kind<void *>::id == 2 && Kind<int *const>::id == 0);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 为什么模板实现常放在头文件

普通函数可以在消费端只暴露声明，链接时再寻找独立的定义。模板通常需要在实例化位置知道如何从参数生成定义。如果只在实现文件里定义模板，消费方要求的新类型组合可能没有任何地方生成所需实例。对于明确封闭的支持清单，可以在实现文件中显式实例化允许的组合，并为每种组合安排链接测试。补充材料中的类型萃取将这种编译期分类封装成便于复用的工具。

### 函数模板能像类模板一样偏特化吗

函数模板不能直接写偏特化。常见方案是为指针参数新增函数重载，或者把选择策略转给可偏特化的类模板。函数模板的全特化依附具体主模板，不会和所有普通重载一起作为平等的新候选参与最初决议。

### 模板选择分几步

| 输入 | 先看什么 | 下一步 |
| --- | --- | --- |
| 普通函数调用 | 查找同名候选 | 推导、约束与重载决议 |
| 类模板实参 | 有无适用的显式特化 | 否则检查可见的偏特化 |
| 多个偏特化匹配 | 能否选择唯一更特化者 | 不能唯一选择就报告歧义 |
| 函数模板部分定制 | 函数模板不支持偏特化 | 考虑重载或交给类模板 |

### 补充：类模板常见语法边界与标准宏速查

1. **类模板不可按参数个数“重载”同名**：函数模板可以同时定义 `f(T)` 与 `f(T, S)`，但类模板**不行**——同时写 `template<class T> class Pair` 与 `template<class T, class S> class Pair` 会直接报重定义错误。需要改用不同类名（如 `Pair1` / `Pair`），或给第二个参数设置默认模板参数（如 `template<class T, class S = T> class Pair`）。
2. **继承依赖基类模板时的名字查找坑**：当类模板继承另一个依赖模板参数的基类（例如 `template<class S> class StringValuePair : public Pair<std::string, S>`）时，基类在第一阶段语法检查中不会自动参与无限定名字查找。在派生类成员函数内直接写 `first()` 可能编译报错，必须写 **`this->first()`** 或 **`Pair<std::string, S>::first()`**。此外，若构造入口接收 `std::string_view` 而基类存 `std::string`，因 `std::string(std::string_view)` 是 `explicit` 构造，须显式写 `static_cast<std::string>(key)`，让可能触发的堆分配在源码里清晰可见。
3. **函数模板全特化的直觉场景**：如通用 `myMax(T a, T b)` 比较 `const char*` 时，默认 `a > b` 比的是指针地址而非字典序；此时可写全特化或普通非模板重载 `const char* myMax(const char* a, const char* b)` 内部调用 `std::strcmp(a, b)`（工程上更推荐普通重载，避免前文实验 2 的全特化被截胡陷阱）。
4. **快速确认编译器实际启用的标准版本**：

| `__cplusplus` 值 | 对应 C++ 标准 | 备注 |
| --- | --- | --- |
| `>= 202002L` | C++20 或更高 | 支持 `FixedString`/浮点 NTTP 与 `<concepts>` |
| `201703L` | C++17 | 支持 `std::optional`、`std::string_view`、CTAD、`*_v` |
| `201402L` | C++14 | 支持 `std::make_unique`、`*_t` |
| `201103L` | C++11 | 支持 `unique_ptr`、移动语义、`static_assert` |

### 补充热身：从具体函数到 `first_match` 模板回调

写泛型查找函数时，可按三步渐进抽象：

1. **先写具体函数**：`std::optional<int> first_at_least(const std::vector<int>& xs, int limit)`，命中即返回，遍历完返回 `std::nullopt`（分离“查无结果”与“合法零值 `0`”）。
2. **再把判断规则变成模板参数**：`template<class Predicate>`，传入普通函数或 lambda 闭包，无需一上来套 `std::function`（避免不必要的类型擦除成本）。
3. **最后把元素类型也抽成 `T`**：得到 `template<class T, class Predicate> std::optional<T> first_match(const std::vector<T>& values, Predicate predicate)`。

**预测**　有 `int threshold = 5; auto at_least = [threshold](int v) { return v >= threshold; }; threshold = 10;`。在 `{2, 6, 10}` 中调用 `first_match(values, at_least)` 命中几？若把创建 `at_least` 的语句挪到 `threshold = 10;` 之后呢？

> [!tip]- 找出复制发生在哪一行
> 先创建再修改，`at_least` 内部副本冻结为 `5`，命中 `6`；后创建则复制 `10`，命中 `10`。如果把 `[threshold]` 改成空捕获 `[]`，函数体读取局部变量会直接编译失败。

## 用同一条规则解释更多情况

先尝试回答“C++20 中编译期参数只能是整数吗？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P017

让两个接收端分别提供同名操作。比较模板实例化时确定实现与基类引用在运行中选择覆盖函数的差别。

> [!example]- 静态派发 · Static Polymorphism
> C++20 · 已编译运行
>
> **机制与边界**
>
> 同一表达式按实参静态类型选择重载或实例化。让基类引用绑定派生对象后传给两个重载，选中基类版本。再在函数体内调用虚函数，观察第二次选择。
>
> 重载决议只看表达式的静态类型及可行转换。选定重载后，函数体内通过引用调用虚函数时才根据最终覆盖者选择实现。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["派生对象"]
>     N0 --> N1["基类引用"]
>     N1 --> N2["静态选择基类重载"]
>     N2 --> N3["虚调用派生实现"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 重载决议只看表达式的静态类型及可行转换。
> struct B {
>     virtual int id() const {
>         return 1;
>     }
> };
> struct D : B {
>     int id() const override {
>         return 2;
>     }
> };
> int inspect(const B &b) {
>     return b.id();
> }
> int inspect(const D &) {
>     return 9;
> }
>
> int main() {
>     // b 的静态类型决定采用哪个 inspect，id 的最终实现由对象决定。
>     D d;
>     B &b = d;
>
>     // 预期结果　基类引用得 2，派生实参得 9
>     assert(inspect(b) == 2 && inspect(d) == 9);
> }
> ```
>
> **预期结果**　基类引用得 2，派生实参得 9。
>
> **面试自测**
>
> **一次调用中能同时出现两种派发吗？**
>
> > [!answer]- 展开参考回答
> > 重载决议只看表达式的静态类型及可行转换。结合程序说明时，b 的静态类型决定采用哪个 inspect，id 的最终实现由对象决定。
>
> **实战练习**
>
> 把 inspect(b) 改为 inspect(d)，预期直接命中返回 9 的派生重载。
>
> > [!tip]- 验收思路与错误定位
> > 若去掉 virtual，inspect(b) 仍先选基类重载，但内部调用不再走派生实现，结果从 2 变成 1。inspect(d) 仍直接匹配派生重载，结果为 9。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P071

同一个求和模板分别接收两种长度的数组。列出会生成哪些具体函数类型。

> [!example]- 模板实例化 · Templates
> C++20 · 已编译运行
>
> **机制与边界**
>
> 模板参数可以是类型或编译期值。array&lt;int,3> 与 array&lt;int,4> 是两个类型。把长度作为模板参数推导，核对两次实例化的返回值。
>
> 编译器实例化时通常需要看见定义。把实现藏在 cpp 中可通过显式实例化支持预定类型，但调用方换成新类型可能找不到链接符号。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["数组实参"]
>     N0 --> N1["推导T和N"]
>     N1 --> N2["实例化函数"]
>     N2 --> N3["得到长度"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <cstddef>
>
> // 编译器实例化时通常需要看见定义。
> template <class T, std::size_t N> constexpr std::size_t length(const T (&)[N]) {
>     return N;
> }
>
> int main() {
>     // T 和 N 都来自数组引用，两个调用分别生成不同的模板实例。
>     int a[]{1, 2};
>     double b[]{1, 2, 3};
>
>     // 预期结果　两个数组分别推导出 2 和 3
>     static_assert(length(a) == 2 && length(b) == 3);
> }
> ```
>
> **预期结果**　两个数组分别推导出 2 和 3。
>
> **面试自测**
>
> **模板定义为什么常放在头文件？**
>
> > [!answer]- 展开参考回答
> > 编译器实例化时通常需要看见定义。结合程序说明时，T 和 N 都来自数组引用，两个调用分别生成不同的模板实例。
>
> **实战练习**
>
> 给数组引用换成指针参数，观察为何无法再从地址推导长度。
>
> > [!tip]- 验收思路与错误定位
> > 把参数写成 T a[N] 时，函数参数会调整成指针，无法从调用实参保留维度。改回 T(&a)[N] 或传入 std::array&lt;T,N> 后才有可匹配的长度信息。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P072

查询去掉引用前后的类型性质。先写出模板实参的完整类型，再决定应该查对象还是表达式。

> [!example]- 类型特征查询 · Type Traits
> C++20 · 已编译运行
>
> **机制与边界**
>
> is_pointer_v&lt;int* const> 为真，is_pointer_v&lt;int*&> 为假。若问去除引用后的类型，先 remove_reference_t，再决定是否移除顶层 cv。
>
> 萃取类通过特化和常量成员编码类型关系，查询本身不需要创建 T 实例。不同的规范化顺序可能丢失底层限定，要先写清楚需要检查哪一层。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["指针引用"]
>     N0 --> N1["去掉引用"]
>     N1 --> N2["保留指针"]
>     N2 --> N3["查询特征为真"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <type_traits>
>
> // 萃取类通过特化和常量成员编码类型关系，查询本身不需要创建 T 实例。
> template <class T>
> constexpr bool pointer_like = std::is_pointer_v<std::remove_reference_t<T>>;
>
> int main() {
>     // 先去引用再判断指针属性，不会误删指针所指对象的限定。
>     // 预期结果　指针引用经规范化后通过检测
>     static_assert(!std::is_pointer_v<int *&>);
>
>     static_assert(pointer_like<int *&> && !pointer_like<int>);
> }
> ```
>
> **预期结果**　指针引用经规范化后通过检测。
>
> **面试自测**
>
> **类型萃取会构造对象吗？**
>
> > [!answer]- 展开参考回答
> > 萃取类通过特化和常量成员编码类型关系，查询本身不需要创建 T 实例。结合程序说明时，先去引用再判断指针属性，不会误删指针所指对象的限定。
>
> **实战练习**
>
> 测试 const int*、int* const 与 int*&，分别记录 remove_cv 和 remove_reference 的影响。
>
> > [!tip]- 验收思路与错误定位
> > 先问检查的是指针本身能否改指向，还是目标能否修改。remove_cv 只去掉最外层限定，const int* 的 const 仍属于被指对象。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P074

让一个实参同时符合通用形式和更具体的指针形式，写下每一步筛选理由。

> [!example]- 特化选择顺序 · Template Specialization
> C++20 · 已编译运行
>
> **机制与边界**
>
> 先写主模板为普通类型提供默认策略，再给需要不同实现的形状提供特化。声明应在会触发相关隐式实例化的使用之前可见。
>
> 类模板先按实参形成模板标识，再按特化的匹配规则选择定义。int 指针虽可转换到 void 指针，也不会因此选择 void 指针全特化。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["选主模板"]
>     N0 --> N1["匹配指针偏特化"]
>     N1 --> N2["精确void指针特化"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 类模板先按实参形成模板标识，再按特化的匹配规则选择定义。
> template <class T> struct Kind {
>     static constexpr int id = 0;
> };
> template <class T> struct Kind<T *> {
>     static constexpr int id = 1;
> };
> template <> struct Kind<void *> {
>     static constexpr int id = 2;
> };
>
> int main() {
>     // 同时核对普通、指针、特定指针三条路径，避免只验证一个特化。
>     // 预期结果　三个路径编号为 0、1、2
>     static_assert(Kind<int>::id == 0 && Kind<int *>::id == 1);
>
>     static_assert(Kind<void *>::id == 2);
> }
> ```
>
> **预期结果**　三个路径编号为 0、1、2。
>
> **面试自测**
>
> **特化会通过隐式转换匹配吗？**
>
> > [!answer]- 展开参考回答
> > 类模板先按实参形成模板标识，再按特化的匹配规则选择定义。结合程序说明时，同时核对普通、指针、特定指针三条路径，避免只验证一个特化。
>
> **实战练习**
>
> 给 const 指针目标增加更具体偏特化，确认 const int* 与 int* 分流。
>
> > [!tip]- 验收思路与错误定位
> > 新增 Kind&lt;const T*> 后，const int* 会走更具体的指针目标模式。int* const 限定的是指针本身，不能用同一个规则笼统处理。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P075

只给特定的 void 指针定义精确实现，再测试带底层 const 的指针是否仍然命中。

> [!example]- 全特化的精确匹配 · Full Template Specialization
> C++20 · 已编译运行
>
> **机制与边界**
>
> 对主模板 Kind&lt;T> 单独定义 template&lt;> struct Kind&lt;void*>，只覆盖这个确切类型。用 void* 和 const void* 区分精确匹配。
>
> 完整模板参数中 cv 限定可形成不同类型。如果业务希望忽略顶层限定，应先显式规范化再查询，保留原始类型以便其他规则使用。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["主模板默认false"]
>     N0 --> N1["精确bool命中true"]
>     N1 --> N2["const bool回到默认"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <type_traits>
>
> // 完整模板参数中 cv 限定可形成不同类型。
> template <class T> struct IsFlag : std::false_type {};
> template <> struct IsFlag<bool> : std::true_type {};
>
> int main() {
>     // bool 精确命中特化，const bool 仍选择原始主模板。
>     // 预期结果　只命中未限定的 bool
>     static_assert(IsFlag<bool>::value);
>
>     static_assert(!IsFlag<const bool>::value);
> }
> ```
>
> **预期结果**　只命中未限定的 bool。
>
> **面试自测**
>
> **为什么全特化没覆盖带限定的类型？**
>
> > [!answer]- 展开参考回答
> > 完整模板参数中 cv 限定可形成不同类型。结合程序说明时，bool 精确命中特化，const bool 仍选择原始主模板。
>
> **实战练习**
>
> 定义查询别名去掉顶层 const，比较规范化前后的两个结果。
>
> > [!tip]- 验收思路与错误定位
> > 用 IsFlag&lt;std::remove_cv_t&lt;T>> 建立第二层查询，保留原模板的精确判定。测试 bool、const bool、bool&，最后一项仍为引用，不会因去 cv 而变成 bool。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P076

逐层去掉指针外壳，每层写下剩余类型。指出没有终止条件时递归为什么无法结束。

> [!example]- 偏特化递归 · Partial Template Specialization
> C++20 · 已编译运行
>
> **机制与边界**
>
> template&lt;class T> struct Kind&lt;T*> 保留被指类型参数，匹配多个指针类型。函数模板没有偏特化，可改为重载。验证 int* 与 int 的不同路径。
>
> 主模板给出终止值，指针偏特化每次剥离外层指针并查询更简单的类型。顶层限定的指针可能不匹配模式，需要单独决定规范化策略。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["指针模式"]
>     N0 --> N1["推导内部类型"]
>     N1 --> N2["递归去掉一层"]
>     N2 --> N3["遇普通类型终止"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 主模板给出终止值，指针偏特化每次剥离外层指针并查询更简单的类型。
> template <class T> struct Depth {
>     static constexpr int n = 0;
> };
> template <class T> struct Depth<T *> {
>     static constexpr int n = 1 + Depth<T>::n;
> };
>
> int main() {
>     // 三级指针需要递归三次，最后由非指针主模板返回零。
>     // 预期结果　普通整数深度零，三级指针深度三
>     static_assert(Depth<int>::n == 0);
>
>     static_assert(Depth<int ***>::n == 3);
> }
> ```
>
> **预期结果**　普通整数深度零，三级指针深度三。
>
> **面试自测**
>
> **偏特化如何实现递归计数？**
>
> > [!answer]- 展开参考回答
> > 主模板给出终止值，指针偏特化每次剥离外层指针并查询更简单的类型。结合程序说明时，三级指针需要递归三次，最后由非指针主模板返回零。
>
> **实战练习**
>
> 支持 int* const，要求顶层限定不影响深度。
>
> > [!tip]- 验收思路与错误定位
> > 指针类型上有顶层 const 时，先将其规范化再进入下一层。考虑 int* const* 这样的嵌套情况，只在最外侧处理一次可能漏掉内层限定。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P085

把派生类作为基类模板的参数，沿一次调用画出编译期绑定路径，并指出向下转换成立的前提。

> [!example]- 静态接口复用 · CRTP
> C++20 · 已编译运行
>
> **机制与边界**
>
> Derived 继承 Base&lt;Derived>，基类经静态向下转换复用派生行为。必须确保真实对象关系成立。用两个不同派生类型检验两份实例化。
>
> 静态向下转换依赖实际对象包含指定基类子对象。将基类构造和复制限制给指定派生类可以缩小误用范围。基类构造过程中不要读取尚未初始化的派生状态。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["Derived传入模板"]
>     N0 --> N1["实例化基类"]
>     N1 --> N2["静态转回Derived"]
>     N2 --> N3["调用read"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 静态向下转换依赖实际对象包含指定基类子对象。
> template <class D> class Twice {
>     friend D;
>     Twice() = default;
>     Twice(const Twice &) = default;
>
>   public:
>     int twice() const {
>         return 2 * static_cast<const D &>(*this).read();
>     }
> };
> struct Counter : Twice<Counter> {
>     Counter() : Twice<Counter>() {
>     }
>     int read() const {
>         return 6;
>     }
> };
>
> int main() {
>     // 基类模板复用运算，派生类提供实际读数，调用期间对象已完整构造。
>     Counter c;
>
>     // 预期结果　复用双倍计算得到 12
>     assert(c.twice() == 12);
> }
> ```
>
> **预期结果**　复用双倍计算得到 12。
>
> **面试自测**
>
> **如何避免 CRTP 基类被错误构造？**
>
> > [!answer]- 展开参考回答
> > 静态向下转换依赖实际对象包含指定基类子对象。结合程序说明时，基类模板复用运算，派生类提供实际读数，调用期间对象已完整构造。
>
> **实战练习**
>
> 另建一个错误派生类传入 Counter，要求构造时被访问控制拦截。
>
> > [!tip]- 验收思路与错误定位
> > 让另一个类型继承 Twice&lt;Counter>。虽然模板实参语法合法，基类构造权限会阻止它制造错误的向下转换关系。测试应停留在编译诊断，不运行不满足关系的转换。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P115 库接入的四个阶段](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-03_静态库与动态库制作及链接排错.md#P115>)　把模板声明可见、符号可链接和程序可启动拆成三个验收动作，各保留一份证据。 完成主线后按项目需要选做。
- [P116 头文件库与模板](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-03_静态库与动态库制作及链接排错.md#P116>)　只把模板声明放进头文件，观察新类型实例化时是否能找到定义，再决定是否显式实例化。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　C++20 中编译期参数只能是整数吗？

> [!tip]- 回答与理由
> 并非如此。整数和枚举是常用起点，C++20 允许满足结构化类型条件的某些类值作为非类型模板参数。对入门者先问这个值是否真的参与类型身份，例如三个档位和五个档位是否应在编译时区分。若只是运行时配置，应避免把每一个可能值都做成新类型。

**独立练习**　实现 Bucket<T,N>，让 N 为零时仍能建立对象并返回空合计。再为指针分类增加“目标只读”的更具体分支，比较它和顶层只读指针。。

> [!success]- 验收与解法
> N 为零时不读取首元素，累计器从零开始。分类实验用 static_assert 在编译时检查，特别区分 const int* 与 int* const。若加入两个可能重叠的偏特化，给出一组能说明歧义的参数，再通过更明确规则消除歧义。

**下一步**　[CPP-31 把调用者的左右值语义传到下一层](<CPP-31_万能引用引用折叠与std_forward完美转发.md>)。下一课要解决的问题是如何逐步推导 T、形参类型和具名表达式类型，正确使用 forward。

## 第二遍精读与对照实验

建议读完[CPP-33 让模板在接口处拒绝错误类型](<CPP-33_C++20_Concepts与requires编译期约束.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

### 3.1 环境准备（单条命令拆解）

#### 步骤 1：创建本课实验目录

```bash
mkdir -p ~/cs-lab/cpp-30
```

- `mkdir`：创建目录命令；`-p`：自动补建缺失的父目录 `~/cs-lab`，目录已存在时不报错。
- **预期输出**：无输出且退出码为 `0`。

#### 步骤 2：进入实验目录

```bash
cd ~/cs-lab/cpp-30
```

- `cd`：切换当前终端路径到 `~/cs-lab/cpp-30`。
- **预期输出**：终端当前目录切换为 `~/cs-lab/cpp-30`。

---

### 3.2 实验 1：验证主模板、偏特化与全特化的匹配优先级

将以下代码保存为 `exp1_spec.cpp`。它聚焦于一件事：观察 `Inspector<T>` 面对普通类型、普通指针、`const` 指针以及全特化 `int` 时到底选中了哪一个版本。

```cpp
#include <iostream>
#include <string>

// 1. 主模板：兜底匹配所有未被特化的类型
template <typename T>
struct Inspector {
    static std::string kind() { return "1. Primary template"; }
};

// 2. 偏特化 A：匹配所有指针 T*
template <typename T>
struct Inspector<T*> {
    static std::string kind() { return "2. Partial specialization <T*>"; }
};

// 3. 偏特化 B：比 T* 更受限，专门匹配只读指针 const T*
template <typename T>
struct Inspector<const T*> {
    static std::string kind() { return "3. Partial specialization <const T*>"; }
};

// 4. 全特化：参数全部具体化，优先级最高
template <>
struct Inspector<double> {
    static std::string kind() { return "4. Full specialization <double>"; }
};

int main() {
    std::cout << "char       -> " << Inspector<char>::kind() << "\n";
    std::cout << "int*       -> " << Inspector<int*>::kind() << "\n";
    std::cout << "const int* -> " << Inspector<const int*>::kind() << "\n";
    std::cout << "double     -> " << Inspector<double>::kind() << "\n";
    return 0;
}
```

#### 步骤 1：编译实验 1 源码

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_spec.cpp -o exp1_spec
```

- `g++`：GNU C++ 编译器；`-std=c++20`：启用 C++20 标准；`-O2`：二级优化；`-Wall -Wextra`：开启常见警告；`-o exp1_spec`：指定生成的可执行文件名。
- **预期输出**：无错误无警告，目录中生成 `exp1_spec`。

#### 步骤 2：运行实验 1 程序

```bash
./exp1_spec
```

- `./exp1_spec`：执行当前目录下的 `exp1_spec`。
- **预期输出与字段解读**：

```text
char       -> 1. Primary template
int*       -> 2. Partial specialization <T*>
const int* -> 3. Partial specialization <const T*>
double     -> 4. Full specialization <double>
```

- 重点看第 3 行：`const int*` 同时能匹配 `T*`（此时 `T = const int`）和 `const T*`（此时 `T = int`），编译器用偏序规则判定 `const T*` 更受限，因此精准选中版本 3。

---

### 3.3 实验 2：复现函数模板全特化被“劫持”及类模板转发解法

新建 `exp2_func_trap.cpp`，对比“错误地在函数模板混用全特化与重载” vs “转发给类模板静态方法”的运行结果差异。

```cpp
#include <iostream>

// --- 反例：函数模板全特化依附于旧主模板，会被后面的指针重载截胡 ---
template <typename T> void bad_print(T)    { std::cout << "[bad] Primary T\n"; }
template <>           void bad_print<int*>(int*) { std::cout << "[bad] FullSpec int*\n"; }
template <typename T> void bad_print(T*)   { std::cout << "[bad] Overload T*\n"; } // 抢先命中！

// --- 正解：转发给类模板静态方法，本例精确特化直接命中，其余按偏特化匹配与偏序选择，歧义时不能实例化 ---
template <typename T> struct PrintImpl        { static void run(T)    { std::cout << "[ok ] Primary T\n"; } };
template <typename T> struct PrintImpl<T*>    { static void run(T*)   { std::cout << "[ok ] Partial T*\n"; } };
template <>           struct PrintImpl<int*>  { static void run(int*) { std::cout << "[ok ] FullSpec int*\n"; } };

template <typename T>
void good_print(T val) { PrintImpl<T>::run(val); }

int main() {
    int x = 10;
    bad_print(&x);  // 期望进 FullSpec int*，实际却被 Overload T* 劫持！
    good_print(&x); // 稳稳命中 FullSpec int*
    return 0;
}
```

#### 步骤 1：编译实验 2 源码

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_func_trap.cpp -o exp2_func_trap
```

- **预期输出**：编译通过，生成 `exp2_func_trap`。

#### 步骤 2：运行实验 2 程序

```bash
./exp2_func_trap
```

- **预期输出与字段解读**：

```text
[bad] Overload T*
[ok ] FullSpec int*
```

- 第 1 行打印 `[bad] Overload T*` 证明：针对 `bad_print(&x)` 的第一轮重载决议根本没把全特化列入候选名单；而 `good_print(&x)` 通过类模板转发，正确命中了全特化 `PrintImpl<int*>`。

---

### 3.4 实验 3：C++20 字符串/浮点 NTTP 与栈内定长环形队列

新建 `exp3_nttp.cpp`，验证 C++20 用 FixedString 包装字符串、用浮点值作为非类型模板参数的能力，以及 `StaticRing` 对象随容量参数变化的大小。

```cpp
#include <array>
#include <concepts>
#include <cstddef>
#include <iostream>

// C++20 Structural Type：本例是字面类，非静态数据成员公开、非 mutable，元素为结构类型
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
        std::cout << "[" << Tag.data << "] ";
        return v * Scale;
    }
};

template <double V> struct FloatBox {}; // 检验浮点 NTTP 的类型等价性

template <typename T, std::size_t Cap>
struct StaticRing {
    std::array<T, Cap> buf{}; // 容量直接决定对象大小，0 次堆分配
    std::size_t head = 0;
};

int main() {
    std::cout << MetricsPipe<"latency", 2.5>::apply(10.0) << "\n";
    std::cout << "Same type for +0.0 vs -0.0? " << std::boolalpha
              << std::same_as<FloatBox<+0.0>, FloatBox<-0.0>> << "\n";
    std::cout << "sizeof(StaticRing<int, 4>) = " << sizeof(StaticRing<int, 4>)
              << ", sizeof(StaticRing<int, 8>) = " << sizeof(StaticRing<int, 8>) << "\n";
    return 0;
}
```

#### 步骤 1：编译实验 3 源码

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_nttp.cpp -o exp3_nttp
```

- **预期输出**：无错误无警告，生成 `exp3_nttp`。

#### 步骤 2：运行实验 3 程序

```bash
./exp3_nttp
```

- **预期输出与字段解读**：

```text
[latency] 25
Same type for +0.0 vs -0.0? false
sizeof(StaticRing<int, 4>) = 24, sizeof(StaticRing<int, 8>) = 40
```

- 第 1 行：字符串 `"latency"` 与浮点 `2.5` 在编译期直接作为类型参数传入。
- 第 2 行：`false` 证明浮点 NTTP 按位模式区分，`+0.0` 和 `-0.0` 生成了两个不同类型。
- 第 3 行：容量 `4` 到 `8` 多了 4 个 `int`（16 字节），`sizeof` 精确从 `24` 涨到 `40`，全部内联在对象自身内存里。

> [!tip] 动手改一行验证 Structural Type 限制
> 把第 8 行的 `struct FixedString` 临时改成 `class FixedString`（让 `data` 变成 `private` 成员）并重新编译，编译器会立刻在第 16 行报错：`FixedString<...> is not a structural type`。

---

## 巩固自测与动手改写

本组自测与改写基于下方模板回调 + `std::optional` 对照程序（`C++17 教学对照示例`），最低通关要求：说清模板推导时机、值/引用捕获差别以及 `std::optional<int>{0}` 与 `std::nullopt` 的区别，并完成字符串长度筛选练习。

```cpp
#include <iostream>
#include <optional>
#include <vector>

template<class T, class Predicate>
std::optional<T> first_match(const std::vector<T>& values, Predicate predicate) {
    for (const T& value : values) {
        if (predicate(value)) return value; // 复制元素，不返回悬垂引用
    }
    return std::nullopt;
}

int main() {
    const std::vector<int> values{2, 6, 10};
    int threshold = 5;
    const auto at_least = [threshold](int value) {
        return value >= threshold; // 保存创建闭包时的 5
    };
    threshold = 10;
    const auto snapshot = first_match(values, at_least);
    const auto current = first_match(values, [&threshold](int value) {
        return value >= threshold; // 读取活着的外部 10
    });
    const auto missing = first_match(values, [](int value) { return value > 100; });
    const auto zero = first_match(std::vector<int>{0}, [](int value) { return value == 0; });
    std::cout << "snapshot=" << snapshot.value_or(-1)
              << " current=" << current.value_or(-1) << '\n';
    std::cout << "missing=" << missing.has_value()
              << " zero_present=" << zero.has_value() << '\n';
    const bool ok = snapshot && *snapshot == 6 && current && *current == 10
        && !missing && zero && *zero == 0
        && !first_match(std::vector<int>{}, at_least);
    return ok ? 0 : 1;
}
```

### Q1 · 新学

> [!question] 检查 1/6
> `template<class T, class Predicate>` 是何时选择类型的？

> [!tip]- 回答后核对
> 调用时编译器推导并实例化具体类型，不是运行时字符串分派。实例化后的运算必须合法；本例要求谓词可调用且结果可判断真假、`T` 可复制构造返回值。

- [ ] 能独立回答，并说明适用边界。

### Q2 · 新学

> [!question] 检查 2/6
> 外部 `threshold` 从 5 变 10 后，值捕获与引用捕获分别找到什么？

> [!tip]- 回答后核对
> 值捕获闭包保留 5，首个匹配为 6；引用捕获读取活着的外部 10，首个匹配为 10。引用捕获不延长变量寿命，不能带出局部作用域后继续调用。

- [ ] 能独立回答，并说明适用边界。

### Q3 · 新学

> [!question] 检查 3/6
> `optional<int>{0}` 与 `nullopt` 有何区别？

> [!tip]- 回答后核对
> 前者包含合法值 0，`has_value` 和条件判断为真；后者没有值。只有有值时才可 `*` 解引用；`value` 在空时抛异常，`value_or` 返回默认值但可能丢失状态信息。

- [ ] 能独立回答，并说明适用边界。

### Q4 · 巩固

> [!question] 检查 4/6
> `first_match` 返回之后，销毁输入 `vector` 会使返回值悬垂吗？

> [!tip]- 回答后核对
> 不会，本接口复制匹配元素到 `optional<T>`，返回结果独立拥有该 `T`。若 `T` 本身含借用指针仍须分析目标寿命；按值返回不等于深复制所有间接资源。

- [ ] 能独立回答，并说明适用边界。

### Q5 · 复习

> [!question] 检查 5/6
> `[pointer]` 捕获原始指针能否替代 `shared_ptr` 来延长资源寿命？

> [!tip]- 回答后核对
> 不能。值捕获只复制指针地址，不取得或共享目标所有权；目标先销毁仍悬垂。复制 `shared_ptr` 才复制共享所有权，但也要避免循环。

- [ ] 能独立回答，并说明适用边界。

### Q6 · 新学

> [!question] 检查 6/6
> 查找无匹配与读取文件无权限，是否都适合只返回 `nullopt`？

> [!tip]- 回答后核对
> 无匹配可作为正常缺席；无权限有重要失败原因，全压成空会失去诊断能力。应根据接口需要用明确错误对象或异常区分，`optional` 本身不携带错误类别。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手练习

> [!question] 一个练习
> 用上方 `first_match` 查询 `std::vector<std::string>{"dev", "production", "test"}` 中第一个长度至少 `limit` 的字符串，`limit = 5` 应返回 `"production"`。用值捕获保存 `5`，再把外部 `limit` 改 `20`，结果仍应相同；验证空容器无结果、长度 `0` 能找到空字符串 `""`。

> [!hint]- 卡住时先看提示
> 思路：谓词 Lambda 用值捕获 `[limit]`，确保后续修改外部 `limit` 不影响已捕获的值。断言时先确认 `optional` 有值再取 `*res`。

> [!tip]- 参考方法与验收
> 包含 `<string>`，lambda 参数写 `const std::string&`，按值捕获 `std::size_t limit`；模板推导 `T` 为 `std::string`，返回 `std::optional<std::string>`。先判断再读取，比较结果内容。空 `vector` 循环不执行，返回 `std::nullopt`；空字符串匹配长度至少 0，不能误判为没有值。

### 自测记录

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |
| EX |  |  |  |

0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能脱口而出类模板特化的 4 步匹配顺序，并能通过补齐交集全特化解决 `Pair<int, int>` 二义性。
- [ ] 能解释为什么不能依赖函数模板全特化，并能用“转发到类模板静态方法”替代它。
- [ ] 已逐个编译运行 `exp1_spec.cpp`、`exp2_func_trap.cpp` 和 `exp3_nttp.cpp`，并动手把 `FixedString` 改成 `class` 验证了编译报错。

## 规则依据

[C++20 工作草案 N4861 · temp.class.spec.match](https://github.com/cplusplus/draft/blob/n4861/source/templates.tex#L3367)　核对要点为类模板偏特化的匹配与选择。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-29_临时对象延长与RVO_NRVO必消拷贝]]
- **下一课**　[[CPP-31_万能引用引用折叠与std_forward完美转发]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

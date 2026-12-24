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

# CPP-33　让模板在接口处拒绝错误类型

第 33 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-34](<CPP-34_constexpr_consteval与constinit体系.md>)

**学完要能做到**　把函数体中的隐含要求改写为 Concepts，理解与 SFINAE 的关系。

**先修**　[CPP-30 让类型和长度成为编译期参数](<CPP-30_类模板特化偏特化与非类型模板参数.md>) · [CPP-32 用参数包一次处理多种字段](<CPP-32_变参模板折叠表达式与if_constexpr.md>)

## 先解决一个问题

上一课的模板如果传入 double，会试图执行 x.size()，诊断可能指向一串模板展开。我们真正想告诉调用者的是：这个接口需要一个可以在只读对象上查询长度并返回指定类型的操作。把要求写在接口附近，既方便阅读，也能让错误候选在重载选择阶段退出。

### 把一句话翻译成 requires 表达式

`template<class T>` concept Sized 为要求取名。requires(const T& x) 中的 x 是用于检查表达式的局部参数，不会为此创建一份真实行情。花括号中的 x.size() 表示要检查这个表达式能否成立，箭头后的 `std::same_as<std::size_t>` 还检查表达式结果的类型约束。用 const T& 很重要，只有非常量成员的类型无法满足实际的只读调用。若只写 x.size(); 则仅检查可用性。

### 从替换失败过渡到约束

早期模板常把可能无效的表达式放在声明的返回类型或模板参数中。代入某种类型时，直接上下文中的某些替换失败可以让该候选退出，这就是 SFINAE。若声明没有检测而选中后才在函数体里遇到错误，就不能期待自动换一个重载。C++20 可以将长度要求命名，并在参数列表或尾部 requires 子句中明确表达。函数体内部仍需正确实现，没有写入约束的要求仍可能在实例化时失败。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["检查 const 接口"] --> N1["检查表达式类型"] --> N2["筛选候选"] --> N3["测试真实行为"]
```

| 候选类型 | 接口检查 | 是否接受 |
| --- | --- | --- |
| `vector<int>` | 只读 size 返回 size_t | 通过 |
| int | 没有成员操作 | 拒绝 |
| Mutable | 只有非常量 size | 拒绝 |
| Odd | 返回 int 而非精确类型 | 拒绝 |
| Fake | 返回类型正确但恒为42 | 通过语法检查 |

### 对照代码读懂每一步

先用 int 验证完全没有 size 的情况，再用 Mutable 验证只有非 const 成员的情况。Fake 表明签名完全符合也可以返回错误数字。约束中的 same_as 要求精确类型，若换成可转换要求就会放行更多实现，还要考虑转换时会不会丢值。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / Concepts 约束接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::same_as<T, U>` / `std::convertible_to<From, To>` | `<concepts>`（**C++20**） | `same_as` 要求两个类型**完全一致**（无隐式转换）；`convertible_to` 要求能隐式且显式转换为目标类型。 | **C++17 无 `<concepts>`**，需回退 `std::enable_if_t` / 尾置 `decltype`（SFINAE）；`convertible_to` 可能放行有符号→无符号收窄。 |
| `std::integral<T>` / `std::floating_point<T>` / `std::totally_ordered<T>` | `<concepts>`（**C++20**） | 标准库内置概念：整数类型、浮点类型、支持完整 `< <= > >= == !=` 全序比较的类型。 | 简写函数模板 `auto add(std::integral auto a, std::floating_point auto b)` 中两个 `auto` **各自独立推导**。 |
| `std::hash<T>{}(x)` | `<functional>`（C++11） | 标准哈希函数对象，返回 `std::size_t`；自定义类型默认无特化，故在 `HashablePrintable` 约束下被优雅排除。 | 仅用于检查可哈希语法存在性，不能证明哈希分布质量。 |
| `std::sort(first, last)` | `<algorithm>`（C++98） | 对随机访问范围 `[first, last)` 原地排序，默认依赖 `operator<`。 | 用 `requires std::totally_ordered<T>` 约束 `sort_items()` 成员函数后，不支持 `<` 的 `Point` 仍可实例化外层类。 |
| `std::vector<T>` / `.push_back()` / `.size()` / `.begin()` / `.end()` | `<vector>`（C++98） | 动态连续数组及常用成员函数；`size()` 返回 `std::size_t`。 | `std::vector<int>` 满足本课 `Sized` 概念，而缺少 `const size()` 的 `Mutable` 被拒绝。 |
| `std::size_t` / `std::ostream` / `std::string` / `assert` | `<cstddef>` / `<iostream>` / `<string>` / `<cassert>` | 无符号长度类型、输出流（`{ os << x } -> std::same_as<std::ostream&>`）、字符串与运行期断言。 | `requires` 内部检查布尔条件时**必须写嵌套 `requires`**（`requires sizeof(T) >= 4;`），否则只检查语法合法性。 |
| `concept` / `requires` 子句与表达式 | 核心语法（**C++20**） | 将隐含接口要求具名化并前置到重载决议；复用同一命名 Concept（原子约束同一性）才能触发 **Subsumption 包含关系**消除重载二义性。 | 约束只验证语法与返回类型，**不证明复杂度或业务语义正确**（如恒返 `42` 的 `Fake` 仍通过）。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | **本课必需**：启用 C++20 `concept`、`requires`、简写模板 `auto` 及 `<concepts>` 头文件。 | 用 `-std=c++17` 编译本课主实验与 `exp1`/`exp2`/`exp3` 会直接报错；仅 P073 的 SFINAE 对照在 C++17 可用。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` / `-o <file>` | 二级优化、全面警告、严格标准检查、指定输出文件名。 | 调用不满足约束的 `pt_box.sort_items()` 时，C++20 仅输出数行约束诊断而非数十行模板展开错误。 |
| `mkdir -p` / `cd` / `./` / `.\demo.exe` | 递归建目录、切换目录、执行当前目录程序。 | `static_assert` 在编译期静默校验 `LargeIntegral<int>` 与 `!LargeIntegral<short>`。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <concepts>
#include <cstddef>
#include <vector>
template <class T>
concept Sized = requires(const T &x) {
    { x.size() } -> std::same_as<std::size_t>;
};
template <Sized T> auto length(const T &x) {
    return x.size();
}
struct Mutable {
    std::size_t size() {
        return 0;
    }
};
struct Fake {
    std::size_t size() const {
        return 42;
    }
};
int main() {
    // 先测试约束拒绝哪些类型，再执行一次满足约束的真实调用。
    static_assert(!Sized<int> && !Sized<Mutable>);
    static_assert(Sized<Fake>); // 可调用不等于含义正确。
    assert(length(std::vector<int>{1, 2}) == 2);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 为什么更长的条件不一定优先

重载中约束的偏序依赖标准规定的规范化和原子约束关系。若一种接口要比另一种更具体，优先用已有的命名概念组合附加要求，例如 Sized<T> 再要求能取 data。把两个看似相同的表达式分别抄在不同位置，不一定形成编译器能识别的包含关系。遇到歧义先比较候选的参数匹配，再检查约束是否真正复用了同一个基础条件。

### 返回类型允许转换是否更友好

convertible_to 可以接受更多类型，也可能让带负数的有符号长度转换成巨大的无符号数。same_as 控制得更严格，但可能拒绝有合理自定义计数类型的容器。先从业务定义是要精确类型、可安全表示的值还是仅需遍历能力，再选对应约束。

### 四种需求检查的对象

| 需求 | 询问的内容 | 测试 |
| --- | --- | --- |
| 简单需求 | 表达式能否形成 | 对 const 对象调用 size |
| 类型需求 | 嵌套类型是否存在 | 检查 value_type |
| 复合需求 | 表达式合法性、可选的不抛出与返回约束 | 检查结果是否恰为 size_t |
| 嵌套需求 | 一个约束表达式是否满足 | 要求固定长度大于零 |

## 用同一条规则解释更多情况

先尝试回答“约束可以证明 size 的复杂度或准确性吗？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P073

把缺少成员的类型交给两种探测接口。区分候选替换阶段退出与函数体实例化报错。

> [!example]- 替换失败与候选回退 · SFINAE
> C++20 · 已编译运行
>
> **机制与边界**
>
> 将成员访问放入替换直接上下文，表达式不成立时该候选退出。移到已选中函数体时会产生硬错误，对比两种诊断。
>
> 尾置返回类型参与函数模板替换。若候选所需表达式无效且失败属于直接上下文，候选被移除，其他重载仍可用。函数体实例化失败则可能直接报错。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["替换size表达式"]
>     N0 --> N1["成功选择精确参数"]
>     N1 --> N2["失败回退省略号"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <cstddef>
> #include <vector>
>
> // 尾置返回类型参与函数模板替换。
> template <class T> auto count(const T &v, int) -> decltype(v.size()) {
>     return v.size();
> }
> template <class T> std::size_t count(const T &, ...) {
>     return 1;
> }
>
> int main() {
>     // 第二实参 0 优先匹配 int，只有首选模板不可用时才走省略号。
>     std::vector<int> v(3);
>
>     // 预期结果　容器返回 3，标量回退到 1
>     assert(count(v, 0) == 3 && count(42, 0) == 1);
> }
> ```
>
> **预期结果**　容器返回 3，标量回退到 1。
>
> **面试自测**
>
> **替换失败为何只淘汰部分候选？**
>
> > [!answer]- 展开参考回答
> > 尾置返回类型参与函数模板替换。结合程序说明时，第二实参 0 优先匹配 int，只有首选模板不可用时才走省略号。
>
> **实战练习**
>
> 添加只有非常量 size 的类，核对 const 引用检测走回退路径。
>
> > [!tip]- 验收思路与错误定位
> > 将 size 改成非常量成员后，const T& 上的表达式无效，精确重载被排除。若把探测对象误写成 T&，候选可能先被接受，再在真正调用处发生硬错误。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P089

同一个接口分别在要求满足和缺失成员时实例化。把诊断位置和无约束模板作比较。

> [!example]- 约束与接口检查 · C++ 20
> C++20 · 已编译运行
>
> **机制与边界**
>
> 给模板添加 requires 后，不满足接口的类型在候选阶段被排除。对比 C++17 检测写法，保留同一组正反例。标准库功能另查特性宏。
>
> 表达式约束可以验证所需调用及返回类型，不会证明返回值真实、复杂度达标或线程安全。语义条件仍需文档与测试。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["requires检测"]
>     N0 --> N1["约束成立"]
>     N1 --> N2["重载可用"]
>     N2 --> N3["读到长度"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <concepts>
> #include <cstddef>
> #include <vector>
>
> // 表达式约束可以验证所需调用及返回类型，不会证明返回值真实、复杂度达标或线程安全。
> template <class T>
> concept Sized = requires(const T &x) {
>     { x.size() } -> std::same_as<std::size_t>;
> };
> template <Sized T> auto len(const T &x) {
>     return x.size();
> }
>
> int main() {
>     // 先在编译期排除 int，再核对符合约束的容器得到正确大小。
>     // 预期结果　int 被排除，容器长度为 2
>     static_assert(!Sized<int>);
>
>     assert(len(std::vector<int>{1, 2}) == 2);
> }
> ```
>
> **预期结果**　int 被排除，容器长度为 2。
>
> **面试自测**
>
> **requires 能证明 size 符合业务语义吗？**
>
> > [!answer]- 展开参考回答
> > 表达式约束可以验证所需调用及返回类型，不会证明返回值真实、复杂度达标或线程安全。结合程序说明时，先在编译期排除 int，再核对符合约束的容器得到正确大小。
>
> **实战练习**
>
> 构造永远返回 42 的假容器，证明它通过语法检测却不满足空容器语义。
>
> > [!tip]- 验收思路与错误定位
> > 给空对象的 size 返回固定 42，编译器仍认可返回类型。添加空对象长度应为零的行为测试，区分形式上的约束满足与实际语义。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

## 合上代码做一次复盘

**面试问题**　约束可以证明 size 的复杂度或准确性吗？

> [!tip]- 回答与理由
> 不能。一个固定返回四十二的函数同样能通过类型检查。需要设计空输入、追加元素后更新、跨操作保持一致等行为测试。如果还要验证复杂度，就需要实现说明与规模实验，单个返回类型无从给出这些结论。

**独立练习**　在 Sized 基础上定义可读首元素的接口，为空容器设计失败返回。测试空 vector、正常 vector、没有下标访问的容器，以及只有非常量 size 的对象。。

> [!success]- 验收与解法
> 仅检查下标表达式存在无法证明运行时下标合法。先写编译期约束拒绝缺少访问能力的类型，再用运行期 size 判断是否可读。若返回引用还要规定源容器寿命。可以按值复制一个小整数简化接口。

**下一步**　[CPP-34 区分编译时计算与静态初始化](<CPP-34_constexpr_consteval与constinit体系.md>)。下一课要解决的问题是如何分别用 constexpr、consteval、constinit 描述三类约束。

## 第二遍精读与对照实验

建议读完[CPP-38 跟着一个元素走过惰性流水线](<CPP-38_C++20_Ranges惰性视图投影与dangling.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

本节把核心机制拆成 **3 个独立小实验**，每个实验代码仅 20 行左右，聚焦一个知识点。

### 环境准备：创建实验目录

**步骤 1：创建本课工作目录**

```bash
mkdir -p ~/cs-lab/cpp-33
```

- `mkdir`：创建目录命令。
- `-p`：若上级目录不存在则自动逐层创建，已存在时不报错。

**步骤 2：进入工作目录**

```bash
cd ~/cs-lab/cpp-33
```

- `cd`：切换当前目录到 `~/cs-lab/cpp-33`。

---

### 实验 1：复合需求与 Subsumption 自动重载分派

本实验用复合需求定义 `Printable` 与 `HashablePrintable`，验证同名函数如何零冲突地自动选择最匹配重载。

**步骤 1：编写 `exp1_subsumption.cpp`**

```cpp
#include <concepts>
#include <cstddef>
#include <functional>
#include <iostream>
#include <string>

// 复合需求：{ os << x } 必须合法，且返回类型必须严格等于 std::ostream&
template <typename T>
concept Printable = requires(std::ostream& os, const T& x) {
    { os << x } -> std::same_as<std::ostream&>;
};

// 复用 Printable<T>，共享同一原子约束节点以建立 Subsumption 包含关系
template <typename T>
concept HashablePrintable = Printable<T> && requires(const T& x) {
    { std::hash<T>{}(x) } -> std::convertible_to<std::size_t>;
};

void inspect(const Printable auto& x) {
    std::cout << "[Printable only] " << x << "\n";
}

void inspect(const HashablePrintable auto& x) {
    std::cout << "[Hashable+Printable] " << x << "\n";
}

struct CustomPoint {
    int x, y;
    friend std::ostream& operator<<(std::ostream& os, const CustomPoint& p) {
        return os << "(" << p.x << "," << p.y << ")";
    }
};

int main() {
    inspect(std::string("C++20")); // 同时满足两个，强约束自动胜出
    inspect(CustomPoint{3, 4});    // 未特化 std::hash，走弱约束版本
    return 0;
}
```

**步骤 2：编译实验 1**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_subsumption.cpp -o exp1_subsumption
```

- `-std=c++20`：Concepts 属于 C++20 核心特性，必须显式开启该标准（C++17 会报错）。
- `-O2`：开启二级优化。
- `-Wall -Wextra`：开启全面编译警告检查。
- `-o exp1_subsumption`：指定输出的可执行文件名称。

**步骤 3：运行实验 1 并解读输出**

```bash
./exp1_subsumption
```

**预期输出与关键字段解读**：

```text
[Hashable+Printable] C++20
[Printable only] (3,4)
```

- `[Hashable+Printable] C++20`：`std::string` 既能 `<<` 又有 `std::hash` 特化，因 `HashablePrintable` 包含 `Printable`，直接胜出，毫无二义性。
- `[Printable only] (3,4)`：`CustomPoint` 只重载了 `<<`，不满足 `HashablePrintable`，自动回退到基础版本。

---

### 实验 2：嵌套需求与布尔求值校验

本实验验证为什么在 `requires` 表达式内部检查布尔条件时，必须再写一次 `requires`。

**步骤 1：编写 `exp2_nested.cpp`**

```cpp
#include <concepts>
#include <iostream>

// 必须写第二个 requires 才会真正计算 sizeof(T) >= 4 的真假
template <typename T>
concept LargeIntegral = std::integral<T> && requires {
    requires sizeof(T) >= 4;
};

template <LargeIntegral T>
T double_val(T v) {
    return v * 2;
}

int main() {
    static_assert(LargeIntegral<int>, "int must satisfy LargeIntegral");
    static_assert(!LargeIntegral<short>, "short must be rejected");
    std::cout << "double_val(100) = " << double_val(100) << "\n";
    return 0;
}
```

- `static_assert(条件, 提示)`：在编译期直接断言 `LargeIntegral<int>` 为真、`LargeIntegral<short>` 为假，若不成立则立刻中止编译并打印提示。

**步骤 2：编译实验 2**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_nested.cpp -o exp2_nested
```

**步骤 3：运行实验 2 并解读输出**

```bash
./exp2_nested
```

**预期输出与关键字段解读**：

```text
double_val(100) = 200
```

- 两个 `static_assert` 在编译阶段静默通过，说明 `int`（4 字节）被放行、`short`（2 字节）被成功拦截。

> [!tip] 改一行小实验
> 把 `requires sizeof(T) >= 4;` 删掉前面的 `requires`，只留 `sizeof(T) >= 4;`，重新编译会立刻在 `static_assert(!LargeIntegral<short>)` 处报错——因为简单需求只检查 `sizeof(short) >= 4` 这句语法合不合法，对 `short` 也返回 `true`！

---

### 实验 3：约束类普通成员函数与简写模板参数独立推导

本实验演示如何用尾置 `requires` 局部禁用类的某一个成员函数，而不影响整个类的实例化。

**步骤 1：编写 `exp3_member.cpp`**

```cpp
#include <algorithm>
#include <concepts>
#include <cstddef>
#include <iostream>
#include <vector>

struct Point { int x, y; }; // 故意不提供 operator<，不支持排序

template <typename T>
class ContainerBox {
    std::vector<T> items_;
public:
    void push(T v) { items_.push_back(std::move(v)); }
    std::size_t size() const noexcept { return items_.size(); }

    // 仅当 T 支持全序比较时才开放 sort_items()
    void sort_items() requires std::totally_ordered<T> {
        std::sort(items_.begin(), items_.end());
    }
};

// 两个 auto 独立推导：a 为 int，b 为 double
auto add_mixed(std::integral auto a, std::floating_point auto b) {
    return static_cast<double>(a) + b;
}

int main() {
    ContainerBox<int> int_box;
    int_box.push(30);
    int_box.push(10);
    int_box.sort_items();
    std::cout << "int_box size = " << int_box.size() << "\n";

    ContainerBox<Point> pt_box;
    pt_box.push(Point{1, 2}); // Point 不可排序，但类本身和 push() 完全合法
    std::cout << "pt_box size  = " << pt_box.size() << "\n";
    std::cout << "add_mixed    = " << add_mixed(10, 2.5) << "\n";
    return 0;
}
```

**步骤 2：编译实验 3**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_member.cpp -o exp3_member
```

**步骤 3：运行实验 3 并解读输出**

```bash
./exp3_member
```

**预期输出与关键字段解读**：

```text
int_box size = 2
pt_box size  = 1
add_mixed    = 12.5
```

- `pt_box size = 1`：即使 `Point` 无法比较，`ContainerBox<Point>` 依然顺利实例化。
- 若在 `main()` 中强行调用 `pt_box.sort_items();`，编译器只会用 3~4 行提示 `constraints not satisfied for sort_items()`，绝不会展开 `std::sort` 内部几十行报错。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能清晰分辨 `requires` 子句、4 类 `requires` 表达式内部需求，以及 `requires requires` 的含义。
- [ ] 已独立编译运行 `exp1_subsumption.cpp`、`exp2_nested.cpp` 与 `exp3_member.cpp`，并完成“删掉嵌套 `requires` 触发 `static_assert` 失败”验证实验。
- [ ] 能用命名 Concept 合取构建带有 Subsumption 包含关系的双重载，并解释原子约束同一性原理。

## 规则依据

[C++20 工作草案 N4861 · expr.prim.req](https://github.com/cplusplus/draft/blob/n4861/source/expressions.tex#L2473)　核对要点为requires 表达式中的有效性检查。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-32_变参模板折叠表达式与if_constexpr]]
- **下一课**　[[CPP-34_constexpr_consteval与constinit体系]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: EMC-04
title: "条款07-08：括号花括号劫持与 nullptr 转发"
aliases:
  - EMC-04
  - 花括号初始化劫持
  - Most Vexing Parse
  - nullptr完美转发
module: "03_Effective_Modern_C++全42条款精读"
source_books:
  - "Scott Meyers, Effective Modern C++, Item 7 & Item 8"
  - "C++20 Standard [dcl.init.list], [over.match.list], [lex.nullptr]"
prerequisites:
  - "[[EMC-01_条款01-02_模板与auto类型推导三大分支]]"
status: todo
estimated_minutes: 30
tags:
  - cpp/modern-cpp
  - cpp/initialization
  - cpp/nullptr
  - cpp/overload-resolution
  - interview/high-freq
---

# EMC-04：条款07-08：括号花括号劫持与 nullptr 转发

> [!abstract] 🧭 本课定位
> 学完本课后，你能精准判断构造对象该用 `()` 还是 `{}`、彻底避开 `std::initializer_list` 的霸道劫持，并理解为什么模板转发场景下必须用 `nullptr` 彻底替代 `0` 与 `NULL`。
> - **上一课**：[[EMC-03_条款05-06_auto优势与vector_bool代理悬空]] ｜ **下一课**：[[EMC-05_条款09-11_using模板别名enum_class与delete]]
> - **跨学科联动**：[[EMC-12_条款28-30_引用折叠移动失效与完美转发失败边界]] · [[EMC-16_条款41-42_按值传参条件与emplace原地构造边界]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

C++98 时代的初始化语法非常分裂：普通变量用 `=`、对象构造用 `()`、数组和结构体用 `{}`，甚至有些场景（如类内非静态成员默认值、`std::atomic` 不可拷贝对象）连 `=` 都不能写。

同时，圆括号 `()` 还有一个臭名昭著的语法陷阱——**最令人恼火的解析（Most Vexing Parse）**：当你写 `Widget w();` 想调用默认构造函数时，C++ 语法会优先把它解析成“一个名为 `w`、无参数、返回 `Widget` 的函数声明”。

为了终结这种混乱，C++11 推出了**统一花括号初始化 `{}`**，它几乎适用于所有场景，还能免疫 Most Vexing Parse 并禁止静默截断（窄化转换）。但它却引入了一个新的大坑：**只要类里有 `std::initializer_list` 构造函数，非空 `{}` 就会不顾一切地强行劫持重载解析**。

与此同时，C++98 用 `0` 和宏 `NULL` 表示空指针也埋下了重重隐患：`0` 的本质是 `int`，`NULL` 在不同平台上是 `0` 或 `0L`。一旦经过泛型模板转发，`0` 就会退化成普通 `int` 变量，直接丧失隐式转成指针的资格。

> [!summary] ⚡ 核心结论
> 1. **花括号 `{}` 的三大优势**：适用面最广（支持类内成员初值与不可拷贝对象）、**禁止窄化转换**（如 `int x{3.14}` 直接编译报错）、彻底免疫 **Most Vexing Parse**。
> 2. **`std::initializer_list` 霸道劫持**：只要类提供了 `initializer_list` 构造函数，非空 `{...}` 会优先强行匹配它（哪怕需要用户自定义类型转换，或触发窄化报错而不回退）；仅**空 `{}`** 优先匹配默认构造。
> 3. **全面用 `nullptr` 替代 `0` 和 `NULL`**：`nullptr` 拥有独立类型 `std::nullptr_t`，既能隐式转成任意指针或智能指针，又绝不会与整型重载产生冲突，且能无损穿透模板转发。
> 4. **通用模板工厂选用 `()`**：像 `std::make_unique`、`std::make_shared` 和容器 `emplace` 内部都默认用圆括号 `()` 转发实参，防止调用者传入参数被容器的列表构造意外劫持。

---

## 二、核心原理分步讲透

### 2.1 花括号 `{}` 的两阶段重载解析与劫持机理

当编译器遇到 `Widget w{arg1, arg2};` 这样的非空花括号初始化时，它**不会**像圆括号 `()` 那样把所有构造函数放在同一张表里公平打分，而是严格执行“两阶段查找”：

1. **阶段 0（空花括号特例）**：如果花括号内什么都不写（`Widget w{};`），语义代表“无实参”，编译器**优先匹配默认构造函数 `Widget()`**，而不是空列表。若你确实想传一个空的 `initializer_list`，必须显式写 `Widget w({});` 或 `Widget w{{}};`。
2. **阶段 1（列表构造强行优先）**：只要花括号非空，编译器先只看所有 `std::initializer_list<E>` 构造函数。只要实参能通过标准转换或自定义转换（如 `operator float()`）变成 `E`，编译器立刻拍板选中它。
3. **窄化拦截而不回退**：如果阶段 1 选中的 `initializer_list<E>` 需要**窄化转换**（例如把 `double` 或较大整数塞进 `bool`/`int` 造成精度丢失），编译器宁可**直接报编译错误中止**，也绝不退回去匹配更合适的 `(int, double)` 普通构造！
4. **阶段 2（唯一回退条件）**：只有当类根本没有 `initializer_list` 构造函数，或者实参**完全无法转换为**列表元素类型（例如把 `int` 转成 `std::string`）时，编译器才会放弃阶段 1，回退到普通构造函数做常规重载解析。

```mermaid
flowchart TD
    A["使用花括号构造 Widget w{args...}"] --> B{"args 是否为空 {} ?"}
    B -- "是 (空花括号)" --> C["优先调用默认构造函数 Widget()"]
    B -- "否 (非空列表)" --> D{"类是否存在 initializer_list 构造函数?"}
    D -- "否" --> E["按常规重载解析匹配普通构造函数"]
    D -- "是" --> F{"实参能否隐式转换为列表元素类型?"}
    F -- "能 (含用户自定义转换)" --> G["强行劫持到 initializer_list 构造函数"]
    F -- "触发窄化转换 (如 double 转 bool)" --> H["仍强行选中并直接编译报错 (绝不回退)"]
    F -- "完全无法转换 (如 int 转 string)" --> I["唯一回退: 匹配普通构造函数"]
```

这一机制在 `std::vector` 上体现得最为典型：`std::vector<int>` 同时拥有 `(size_type count, const int& value)` 和 `(std::initializer_list<int>)` 两个构造函数。因此 `v(10, 20)` 走普通构造，得到 **10 个值为 `20` 的元素**；而 `v{10, 20}` 被阶段 1 劫持，只得到 **2 个元素：`10` 和 `20`**。

| 比较维度 | 圆括号 `()` | 花括号 `{}` | 工程选用建议 |
| :--- | :--- | :--- | :--- |
| **窄化转换检查** | 允许（`int x(3.14);` 静默截断为 `3`） | **禁止**（`int x{3.14};` 编译报错） | 数值初始化首选 `{}` 防截断 |
| **Most Vexing Parse** | 易中招（`Widget w();` 是函数声明） | **免疫**（`Widget w{};` 是对象定义） | 无参默认构造务必写 `Widget w;` 或 `w{}` |
| **类内默认成员初始化** | 不支持（`int x(0);` 语法错误） | **支持**（`int x{0};` 或 `= 0` 合法） | 类内成员初值用 `{}` 或 `=` |
| **遇 `initializer_list`** | 忽略列表构造，按签名公平匹配 | **强行劫持**（甚至抢走拷贝/移动构造） | 明确指定容量/非列表语义时用 `()` |
| **`std::vector<int>`** | `v(10, 20)` -> 10 个 `20` | `v{10, 20}` -> 2 个元素 `10, 20` | 容器传 `(count, val)` 必用 `()` |

### 2.2 `0`、`NULL` 与 `nullptr` 在重载与模板转发中的类型流转

很多初学者以为 `0` 和 `nullptr` 只是写法不同，实际上它们在类型系统里有天壤之别：

- **`0` 和 `NULL` 的身份分裂**：`0` 的类型永远是 `int`。之所以直接写 `int* p = 0;` 或 `f(0)`（当 `f` 只有指针版本）能编过，是因为 C++ 给**编译期字面量整型零**开了一个后门，允许它充当“空指针常量”。
- **重载歧义与错配**：一旦同时存在 `void f(int)` 和 `void f(void*)`，调用 `f(0)` 必然命中 `f(int)`；调用 `f(NULL)` 时，若 `NULL` 定义为 `0L`（64 位 Linux 下 GCC 的常见定义），还会因为 `long` 转 `int` 和转 `void*` 优先级相同而引发**编译期二义性报错**！
- **模板转发彻底失效**：假设你写了一个转发函数 `template<typename F, typename Ptr> auto forwardCall(F f, Ptr ptr)`。当你调用 `forwardCall(acceptShared, 0)` 时，模板参数 `Ptr` 会被推导为 `int`，形参 `ptr` 沦为一个**普通运行期 `int` 局部变量**——C++ 严禁把运行期 `int` 变量隐式转为指针或 `std::shared_ptr`。

```mermaid
flowchart TD
    subgraph Bad["Case A: 传入 0 或 NULL"]
        direction TB
        A1["Caller: forwardCall(f_ptr, 0)"] -->|"模板推导 Ptr = int"| A2["形参 int ptr (普通变量)"]
        A2 -->|"int 变量丧失空指针常量资格"| A3["编译报错: 无法转成指针!"]
    end
    subgraph Good["Case B: 传入 nullptr"]
        direction TB
        B1["Caller: forwardCall(f_ptr, nullptr)"] -->|"模板推导 Ptr = std::nullptr_t"| B2["形参 std::nullptr_t ptr"]
        B2 -->|"std::nullptr_t 可隐式转任意指针"| B3["完美转发成功!"]
    end
```

而 `nullptr` 是一个关键字，类型为 **`std::nullptr_t`**（定义于 `<cstddef>`）。它不是任何整型，却能隐式转换为**任意原始指针、成员指针以及 `std::shared_ptr`/`std::unique_ptr`**，因此无论转发多少层模板都不会丢掉空指针语义。

> [!note]- 🔎 进阶拓展：标准条款细节与 `auto` 推导联动
> - **标准依据**：两阶段列表重载定义在 `[over.match.list]`；窄化转换（Narrowing Conversion）的精确定义在 `[dcl.init.list]/7`（包括浮点转整型、精度可能丢失的浮点降级、以及无法用目标类型表示的非常量表达式整数转换）。
> - **`std::nullptr_t` 的底层本质**：在 ABI 层面，`sizeof(std::nullptr_t)` 等于 `sizeof(void*)`，其底层机器码通常就是全零位模式，但在编译期类型检查中它与整型完全隔离。
> - **与条款 2 的联动**：写 `auto x = {1, 2};` 时，`x` 会被推导为 `std::initializer_list<int>`；而 C++17 起直接列表初始化 `auto x{1};` 推导为 `int`，写多个值 `auto x{1, 2};` 则直接编译报错（见 [[EMC-01_条款01-02_模板与auto类型推导三大分支]]）。

---

## 三、动手实践：分步拆解与可运行实验

下面我们把三个核心现象拆成**三个 20 行左右的独立小实验**，每步只跑一条命令并对照解释输出。

### 步骤 1：创建实验目录并进入

先在用户主目录下建立独立工作区，避免实验文件散落污染现有工程：

```bash
mkdir -p ~/cs-lab/emc04
```

- `mkdir`：Linux/macOS 创建目录命令。
- `-p`：递归创建父目录；若 `~/cs-lab/emc04` 已存在也不会报错。
- `~/cs-lab/emc04`：`~` 代表当前用户主目录（如 `/home/alice`）。
- **预期输出**：无输出，静默成功返回提示符。

接着切换当前终端的工作目录到新建的实验室：

```bash
cd ~/cs-lab/emc04
```

- `cd`：Change Directory，改变当前 Shell 所在目录。
- **预期输出**：终端提示符路径后缀变为 `~/cs-lab/emc04`。

---

### 实验 1：验证 `{}` 对普通构造与拷贝构造的劫持

将以下 29 行代码保存为 `exp1_braces_hijack.cpp`：

```cpp
// 文件名: exp1_braces_hijack.cpp
#include <initializer_list>
#include <iostream>
#include <string>

struct Widget {
    Widget() { std::cout << "[1] Widget() [default]\n"; }
    Widget(int, bool) { std::cout << "[2] Widget(int, bool)\n"; }
    Widget(std::initializer_list<long double>) {
        std::cout << "[3] Widget(initializer_list<long double>)\n";
    }
    // 关键陷阱：允许 Widget 隐式转成 float（进而提升为 long double）
    operator float() const { return 1.5f; }
};

struct NoConvertWidget {
    NoConvertWidget(int, bool) { std::cout << "[4] NoConvertWidget(int, bool)\n"; }
    NoConvertWidget(std::initializer_list<std::string>) {
        std::cout << "[5] NoConvertWidget(initializer_list<string>)\n";
    }
};

int main() {
    Widget w1(10, true);          // 圆括号：跳过阶段 1，直接命中 (int, bool)
    Widget w2{10, true};          // 花括号：int/bool 都能转 long double，被列表构造劫持！
    Widget w3{};                  // 空花括号特例：优先默认构造
    Widget w4({});                // 圆括号里放空 {}：显式传递空的 initializer_list
    Widget w5{w1};                // 连拷贝构造都被劫持！w1 -> float -> long double
    NoConvertWidget nw{10, true}; // 10 和 true 无法转 std::string，唯一回退到 (int, bool)
    return 0;
}
```

**代码逐点解读：**
- `w2{10, true}`：虽然 `(int, bool)` 是完美精确匹配，但非空 `{}` 优先执行阶段 1，`10` 和 `true` 都能隐式转成 `long double`，所以直接被 `[3]` 劫持。
- `w3{}` vs `w4({})`：`w3{}` 触发空花括号特例调用默认构造 `[1]`；而 `w4({})` 外层是圆括号 `()`，里面把 `{}` 当作一个空 `initializer_list` 实参，因此调用 `[3]`。
- `w5{w1}`：因为 `Widget` 提供了 `operator float() const`，编译器发现 `w1` 能转 `float` 再转 `long double`，于是连原本该调的默认拷贝构造函数也被 `[3]` 抢走了！

**步骤 1.1：编译实验 1**

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp1_braces_hijack.cpp -o exp1
```

- `g++`：GNU C++ 编译器前端。
- `-std=c++20`：启用 C++20 语言标准（C++11 及以上均适用本实验）。
- `-Wall -Wextra`：开启常见与额外编译器告警，提前暴露潜在问题。
- `-O2`：开启二级优化，贴近真实生产编译环境。
- `-o exp1`：指定输出的可执行文件名为 `exp1`（不加 `-o` 默认生成 `a.out`）。
- **预期输出**：终端无报错、无告警，目录下生成可执行文件 `exp1`。

**步骤 1.2：运行实验 1 并解读输出**

```bash
./exp1
```

- `./exp1`：`./` 表示“当前目录”，用于显式执行当前目录下的 `exp1` 程序（Linux 默认不在 `PATH` 中搜索当前目录）。

**预期输出与关键行解读：**

```text
[2] Widget(int, bool)
[3] Widget(initializer_list<long double>)
[1] Widget() [default]
[3] Widget(initializer_list<long double>)
[3] Widget(initializer_list<long double>)
[4] NoConvertWidget(int, bool)
```

- 第 1、2 行对比说明：`()` 和 `{}` 的仅一符号之差，直接改变了构造函数的分派结果。
- 第 3、4 行对比说明：`w3{}` 走默认构造 `[1]`，而 `w4({})` 走空列表构造 `[3]`。
- 第 5 行说明：带自定义转换函数时，`{}` 甚至能劫持同类型对象的拷贝构造。
- 第 6 行说明：只有当实参完全无法转成列表元素（`int`/`bool` 转 `std::string` 失败）时，才会回退到 `[4]`。

---

### 实验 2：验证 `std::vector` 差异与 Most Vexing Parse

将以下 20 行代码保存为 `exp2_vector_mvp.cpp`：

```cpp
// 文件名: exp2_vector_mvp.cpp
#include <iostream>
#include <vector>

struct Timer {
    Timer() { std::cout << "Timer constructed!\n"; }
};

int main() {
    std::vector<int> v1(5, 20); // 圆括号：5 个元素，每个值为 20
    std::vector<int> v2{5, 20}; // 花括号：2 个元素，分别是 5 和 20

    std::cout << "v1(5,20).size() = " << v1.size() << '\n';
    std::cout << "v2{5,20}.size() = " << v2.size() << '\n';

    Timer t1(); // 陷阱：Most Vexing Parse！编译器把它解析成函数声明，不会构造任何对象！
    Timer t2{}; // 花括号免疫该歧义，真实调用 Timer() 默认构造函数
    (void)t1;   // 函数名也可转 void* 消除未使用告警（仅作演示）
    return 0;
}
```

**步骤 2.1：编译实验 2**

```bash
g++ -std=c++20 -Wall -Wextra exp2_vector_mvp.cpp -o exp2
```

- 注意观察编译期输出：在 `-Wall` 下，`g++` 会直接针对 `Timer t1();` 报出经典告警：`warning: empty parentheses were disambiguated as a function declaration [-Wvexing-parse]`，而 `Timer t2{};` 没有任何告警。

**步骤 2.2：运行实验 2 并解读输出**

```bash
./exp2
```

**预期输出：**

```text
v1(5,20).size() = 5
v2{5,20}.size() = 2
Timer constructed!
```

- 虽然写了 `t1` 和 `t2` 两条语句，但 `"Timer constructed!"` **只打印了一次**——因为 `t1` 根本不是对象，而是一条函数原型声明！

---

### 实验 3：验证 `0` 模板转发失效与 `nullptr` 透传

将以下 27 行代码保存为 `exp3_nullptr_forward.cpp`：

```cpp
// 文件名: exp3_nullptr_forward.cpp
#include <cstddef>
#include <iostream>
#include <memory>

void overload(int) { std::cout << "Matched: overload(int)\n"; }
void overload(void*) { std::cout << "Matched: overload(void*)\n"; }

int acceptShared(std::shared_ptr<int> p) {
    return p ? *p : -1;
}

template <typename Func, typename Ptr>
auto forwardCall(Func f, Ptr ptr) {
    return f(ptr); // ptr 在此处已是具名局部变量，不再是字面量 0
}

int main() {
    overload(0);       // 0 是 int，命中 overload(int)
    overload(nullptr); // nullptr 是 std::nullptr_t，命中 overload(void*)

    // 若取消下一行注释，将直接编译失败：Ptr 被推导为 int，int 变量不能转 shared_ptr<int>
    // std::cout << forwardCall(acceptShared, 0) << '\n';

    std::cout << "forwardCall(acceptShared, nullptr) = "
              << forwardCall(acceptShared, nullptr) << '\n';
    return 0;
}
```

**步骤 3.1：编译并运行实验 3**

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp3_nullptr_forward.cpp -o exp3
```

```bash
./exp3
```

**预期输出：**

```text
Matched: overload(int)
Matched: overload(void*)
forwardCall(acceptShared, nullptr) = -1
```

**步骤 3.2：小改动对比验证（亲眼看懂模板转发报错）**

取消 `exp3_nullptr_forward.cpp` 中 `forwardCall(acceptShared, 0)` 的注释，再单独执行一次编译命令：

```bash
g++ -std=c++20 exp3_nullptr_forward.cpp -o exp3
```

- **预期报错关键字段**：编译器会在 `return f(ptr);` 一行报 `could not convert 'ptr' from 'int' to 'std::shared_ptr<int>'`。这直接印证了 `0` 经过模板推导后已经变成了普通 `int` 变量，彻底失去了空指针常量资格。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：对容器盲目使用 `{}` 传“数量+初值”，或在泛型工厂硬编码 `{}`

```cpp
// ❌ 错误写法：语义完全背离预期
std::vector<int> zeros{10, 0}; // 实际得到只有 2 个元素的 [10, 0]，而非 10 个 0

template <typename T, typename... Ts>
std::unique_ptr<T> myMakeUnique(Ts&&... args) {
    return std::unique_ptr<T>(new T{std::forward<Ts>(args)...}); // 若 T 为 vector<int>，调用 myMakeUnique<vector<int>>(10, 0) 会被劫持！
}

// ✅ 正确写法：容量构造用 ()，泛型转发工厂默认用 ()
std::vector<int> zeros(10, 0); // 10 个元素，全为 0

template <typename T, typename... Ts>
std::unique_ptr<T> myMakeUnique(Ts&&... args) {
    return std::unique_ptr<T>(new T(std::forward<Ts>(args)...)); // 与标准库 std::make_unique 一致
}
```

- **排雷要点**：`std::make_unique`、`std::make_shared` 以及 `vector::emplace_back` 底层都统一使用圆括号 `()` 转发参数。

### 4.2 踩坑 2：继续使用 `0` 或 `NULL` 表示空指针

```cpp
// ❌ 错误写法：类型混淆，模板与 auto 场景下极易出错
auto result = findRecord();
if (result == 0) { /* 读代码的人根本看不出 result 是整数错误码还是指针! */ }
Widget* p = NULL; // NULL 实为 0 或 0L，传入模板转发函数必然失败

// ✅ 正确写法：全程使用 nullptr
auto result = findRecord();
if (result == nullptr) { /* 一眼就能确定 result 是指针或智能指针 */ }
Widget* p = nullptr;
```

- **排雷要点**：使用 `nullptr` 不仅防止重载错配与模板转发失败，配合 `auto` 时还能充当自文档化的类型提示。

### 4.3 踩坑 3：窄化报错时不理解为什么编译器不“自动退回”普通构造

```cpp
struct Item {
    Item(int a, double b) {}
    Item(std::initializer_list<bool>) {}
};

// ❌ 错误预期：以为 10 和 5.0 窄化不能转 bool，编译器会自动去调 (int, double)
// Item it{10, 5.0}; // 实际直接编译报错：narrowing conversion of '10' from 'int' to 'bool'

// ✅ 正确写法：明确使用圆括号绕开 initializer_list 阶段 1
Item it(10, 5.0);
```

- **排雷要点**：记住 `{}` 选中 `initializer_list` 后**绝不因窄化而回退**；要么改用 `()`，要么在设计类时避免轻易添加 `initializer_list` 重载以免破坏调用方的 `{}` 习惯。

---

## 五、自测与面试追问

1. **窄化不回退**：若 `Widget` 同时有 `Widget(int, double)` 和 `Widget(std::initializer_list<bool>)`，写 `Widget w{10, 5.0};` 会调用哪个构造函数？为什么？
2. **空花括号规则**：类同时有默认构造函数和 `std::initializer_list` 构造函数时，`Widget w{};`、`Widget w({});` 与 `Widget w{{}};` 分别调用谁？
3. **模板转发 `nullptr`**：直接写 `acceptShared(0)` 能编译通过，为什么写成 `forwardCall(acceptShared, 0)` 就编译失败，而 `forwardCall(acceptShared, nullptr)` 却能成功？

> [!tip]- 💡 点击查看解析
> 1. **直接编译报错（不调用任何构造）**：非空 `{}` 在阶段 1 会先匹配 `initializer_list<bool>`，发现 `10`（`int`）和 `5.0`（`double`）都能转换成 `bool`，但属于 `{}` 禁止的窄化转换，于是直接报错终止，**绝不会回退**到阶段 2 的 `(int, double)`。
> 2. **空 `{}` vs 空列表**：`Widget w{};` 命中空花括号特例，调用**默认构造函数**；而 `Widget w({});` 和 `Widget w{{}};` 显式构造了一个空的列表实参，均会调用 **`std::initializer_list` 构造函数**。
> 3. **`nullptr` 的独立类型优势**：直接调用 `acceptShared(0)` 时，`0` 是编译期字面量整型零，享受“空指针常量”特权；经模板推导 `Ptr = int` 后，`ptr` 变为普通运行期 `int` 变量，丧失该特权导致转换失败。而 `nullptr` 类型为 `std::nullptr_t`，无论转发多少层都能隐式转为任意指针或智能指针。

---

## 六、本课通关打卡

- [ ] 能完整复述 `std::initializer_list` 劫持 `{}` 的两阶段流程、窄化报错不回退现象以及空 `{}` 特例
- [ ] 能从模板类型推导角度解释为什么 `forwardCall(f, 0)` 编译失败而 `forwardCall(f, nullptr)` 编译成功
- [ ] 已在 `~/cs-lab/emc04` 下依次编译运行 `exp1`、`exp2`、`exp3`，并亲自取消注释触发过 `forwardCall(acceptShared, 0)` 的报错

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[EMC-03_条款05-06_auto优势与vector_bool代理悬空]]
- **下一课**：[[EMC-05_条款09-11_using模板别名enum_class与delete]]
- **进度打勾**：[[00_学习总控台(MOC)#03. 《Effective Modern C++》全 42 条款精读（16 课进阶选读；本轮未逐条核验）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

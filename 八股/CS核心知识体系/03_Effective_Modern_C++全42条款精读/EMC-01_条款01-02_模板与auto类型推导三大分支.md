---
id: EMC-01
title: "条款01-02：模板与 auto 类型推导三大分支"
aliases:
  - EMC-01
  - 模板类型推导
  - auto类型推导
  - initializer_list推导例外
module: "03_Effective_Modern_C++全42条款精读"
source_books:
  - "Scott Meyers, Effective Modern C++, Item 1 & Item 2"
  - "C++20 Standard [temp.deduct], [dcl.type.auto.deduct]"
prerequisites:
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
status: todo
estimated_minutes: 30
tags:
  - cpp/modern-cpp
  - cpp/type-deduction
  - cpp/templates
  - cpp/auto
  - interview/high-freq
---

# EMC-01：条款01-02：模板与 auto 类型推导三大分支

> [!abstract] 🧭 本课定位
> 学完本课后，你能像编译器一样人肉推导出任意模板参数与 `auto` 变量的精确类型，并彻底避开数组退化与花括号 `{...}` 推导陷阱。
> - **上一课**：模块首课（前置推荐：[[CPP-18_左右值分类移动构造与std_move真相]]） ｜ **下一课**：[[EMC-02_条款03-04_decltype规则与编译期类型诊断]]
> - **跨学科联动**：[[EMC-10_条款23-25_move_forward本质万能引用与RVO禁move]] · [[EMC-12_条款28-30_引用折叠移动失效与完美转发失败边界]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

写现代 C++ 时，很多人觉得类型推导像“黑魔法”：为什么 `const` 有时候保留、有时候莫名其妙被剥掉？为什么数组按值传就丢了长度、按引用传却能算出长度？为什么 `auto x = {1, 2}` 能编译过，但函数写 `auto f() { return {1, 2}; }` 就报错？

其实你不需要死记几十条零散规则。**模板类型推导（Item 1）就是整套引擎的母规则，而 `auto` 类型推导（Item 2）只是它的语法糖映射**——两者在 99% 的场景下完全等价。

只要把 `auto` 当成模板参数 `T`、把 `auto` 前后的修饰符当成形参类型 `ParamType`，上面三个令人困惑的工程现象就能一次全部打通：

- **按值传参“悄悄剥皮”**：把 `const char* const ptr` 传给 `f(T param)` 时，指针自身的顶层 `const` 会被剥离（副本可以改指向），但所指内容的底层 `const` 必须保留。
- **数组“按值退化、按引用保留”**：数组按值传入会退化成首元素指针（丢失长度），按引用 `T (&)[N]` 传入才能保留完整维度，实现编译期求长度。
- **`auto` 遇到花括号 `{1, 2}` 的唯一例外**：变量初始化 `auto x = {1, 2}` 会触发特例推成 `std::initializer_list<int>`；但**函数返回值 `auto`** 和**泛型 Lambda 形参 `auto`** 走的其实是模板规则，遇到花括号直接报错。

> [!summary] ⚡ 核心结论
> 1. **模板推导三大分支**：① `ParamType` 是指针/普通引用（忽略实参引用，保留底层 `const`，数组不退化）；② `ParamType` 是万能引用 `T&&`（左值推为 `T&`，右值按分支①）；③ `ParamType` 按值传递（剥离引用与顶层 `const`/`volatile`，数组和函数退化为指针）。
> 2. **数组长度编译期提取**：利用分支①不退化特性，写出 `template<typename T, std::size_t N> constexpr std::size_t arraySize(T (&)[N]) noexcept`。
> 3. **`auto` 映射法则**：`const auto& rx = expr;` 在规则上完全等价于构造模板 `f(const T& param)` 并传入 `expr`。
> 4. **花括号 `{...}` 例外边界**：`auto x = {1}` 推为 `initializer_list<int>`；C++17 起 `auto x{1}` 推为 `int`（多元素报错）；函数返回 `auto` 与泛型 Lambda `auto` 拒绝推导花括号。

---

## 二、核心原理分步讲透

### 2.1 Item 1：模板推导的“模式匹配”模型与三大分支

先建立一个统一心智模型。考虑如下模板函数与调用：

```cpp
template <typename T>
void f(ParamType param);

f(expr); // 编译器同时推导出两个类型：T 和 ParamType
```

注意：**`T` 和 `ParamType` 往往不相同**，因为 `ParamType` 经常带有 `const`、`&` 或 `*` 等修饰符。编译器会根据 `ParamType` 的形式分成三大分支进行推导：

#### 分支 1：`ParamType` 是指针或非万能引用（如 `T&`、`const T&`、`T*`）

1. **剥去实参引用**：如果传入的 `expr` 本身是引用类型（例如 `const int& rx`），先忽略它的 `&` 部分。
2. **模式匹配求 `T`**：拿剥掉引用后的 `expr` 类型去跟 `ParamType` 对齐，缺什么就由 `T` 补什么。
   - 若形参是 `T& param`，传入 `const int cx`，则 `T` 必须推成 `const int`（这样 `ParamType` 才是 `const int&`，不会丢掉只读保护）。
   - 若形参已是 `const T& param`，传入 `const int cx`，因为形参自带 `const`，所以 `T` 只需推成 `int`，`ParamType` 依然是 `const int&`。
3. **关键特权（数组/函数不退化）**：因为引用能精确绑定原对象，传入数组 `const char name[13]` 给 `T (&param)[N]` 时，`T` 推为 `const char`、`N` 推为 `13`，尺寸信息完整保留。

#### 分支 2：`ParamType` 是万能引用 `T&&`（无 `cv` 修饰）

万能引用 `T&&` 是唯一会根据**实参是左值还是右值**而改变推导方向的分支：

1. **传入左值 `expr`（如变量 `x`）**：`T` 和 `ParamType` **同时被推为左值引用**（比如 `int&`）。这是整个 C++ 里唯一一处 `T` 本身被推导成引用的情况（内部发生引用折叠：`int& &&` 折叠为 `int&`）。
2. **传入右值 `expr`（如字面量 `27`）**：回退到分支 1 的常规模式匹配，`T` 推为 `int`，`ParamType` 推为 `int&&`。

#### 分支 3：`ParamType` 按值传递（`T param`，既不是指针也不是引用）

按值传递的本质是**在函数栈上创建一份全新副本**。既然是副本，外面原变量能不能修改，和副本自身能不能重赋值互不相干，因此推导分三步：

1. **忽略实参引用**：若 `expr` 是引用，先忽略 `&`。
2. **剥离顶层 `const` / `volatile`**：原对象不可改，不代表副本也不能改；但如果是指针 `const char* const ptr`，只剥掉最右边修饰指针本身的**顶层 `const`**，左边保护字符串内容的**底层 `const` 必须保留**（最终 `T = const char*`）。
3. **数组与函数退化为指针**：按值传递无法直接拷贝整块原生数组或函数体，于是 `const char name[13]` 自动退化为 `const char*`，`void someFunc(int, double)` 自动退化为 `void (*)(int, double)`。

```mermaid
flowchart TD
    A["实参 expr 传入 ParamType param"] --> B{"ParamType 是指针或普通引用?"}
    B -- "是 (Case 1)" --> C["忽略 expr 引用性; 模式匹配 T; 保留底层 const 与数组引用"]
    B -- "否" --> D{"ParamType 是万能引用 T&&?"}
    D -- "是 (Case 2)" --> E{"expr 是左值?"}
    E -- "是" --> F["T 和 ParamType 均推为左值引用 U&"]
    E -- "否 (右值)" --> G["回退 Case 1: T=U, ParamType=U&&"]
    D -- "否 (按值 Case 3)" --> H["忽略引用性; 剥离顶层 const/volatile; 数组和函数退化为指针"]
    A --> I{"是否通过 auto 推导花括号?"}
    I -- "auto x = {1, 2}" --> J["特例: 推为 std::initializer_list&lt;int&gt;"]
    I -- "函数返回 auto / Lambda auto" --> K["走模板推导: 推导失败直接报错"]
```

```mermaid
flowchart TB
    subgraph Ptr["Case 3 按值传递指针: const char* const ptr"]
        direction TB
        P1["Stack: ptr (顶层 const 被剥离)"] -->|"指向只读区"| P2["Rodata: 字符串字面量 (底层 const 保留)"]
        P2 --> P3["结果: T = const char* (指针可重指, 内容不可改)"]
    end
    subgraph Arr["数组传递分叉: const char name[13]"]
        direction TB
        A1["按值 f_val(name)"] -->|"退化为首地址指针"| A2["T = const char* (丢失长度 13)"]
        A3["按引用 f_ref(name)"] -->|"保留完整类型"| A4["T = const char[13], ParamType = const char(&)[13]"]
    end

    Ptr ~~~ Arr
```

### 2.2 Item 2：`auto` 到模板的机械映射与花括号唯一例外

理解 Item 1 后，Item 2 几乎不费吹灰之力。**在变量声明中，`auto` 扮演 `T` 的角色，类型修饰符扮演 `ParamType`**：

- `auto x = 27;` $\leftrightarrow$ `template<typename T> void f(T param);` + `f(27);`（走 Case 3）。
- `const auto cx = x;` $\leftrightarrow$ `template<typename T> void f(const T param);` + `f(x);`（走 Case 3）。
- `const auto& rx = x;` $\leftrightarrow$ `template<typename T> void f(const T& param);` + `f(x);`（走 Case 1）。
- `auto&& uref = x;` $\leftrightarrow$ `template<typename T> void f(T&& param);` + `f(x);`（走 Case 2，得 `int&`）。

**唯一的分歧点在于花括号初始化器 `{...}`**：

1. **变量用 `auto` 接花括号会触发特例**：`auto x = {1, 2};` 会特殊推导出 `std::initializer_list<int>`；而模板 `f({1, 2})` 会直接编译失败，因为 `{1, 2}` 本身没有类型。
2. **两层推导冲突也会报错**：写 `auto x = {1, 2, 3.0};` 时，外层先假设为 `std::initializer_list<T>`，第二层对元素执行模板推导时同时遇到 `int` 和 `double`，因无法统一 `T` 而编译失败。
3. **C++17（DR N3922）修正无等号花括号**：从 C++17 起，`auto x{42};` 不再推导为 `initializer_list<int>`，而是推成单个 `int`；若里面放多个元素 `auto x{1, 2};` 则直接报错。但带等号的 `auto x = {42};` 依然是 `std::initializer_list<int>`。
4. **“伪 `auto`”其实走模板规则**：C++14 起函数返回值写 `auto`、或泛型 Lambda 形参写 `auto`，**底层用的都是 Item 1 的模板规则**！所以 `auto f() { return {1, 2}; }` 和 `lambda({1, 2})` 全部编译报错。

| 推导场景 | 模板形式 `f(ParamType)` | 等价 `auto` 形式 | 传入 `const int cx` | 传入 `const int& rx` | 传入数组 `int a[4]` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Case 1：非万能引用** | `T& param` | `auto& x = expr;` | `T = const int`<br>`Param = const int&` | `T = const int`<br>`Param = const int&` | `T = int[4]`<br>`Param = int(&)[4]` |
| **Case 1b：常引用** | `const T& param` | `const auto& x = expr;` | `T = int`<br>`Param = const int&` | `T = int`<br>`Param = const int&` | `T = int[4]`<br>`Param = const int(&)[4]` |
| **Case 2：万能引用** | `T&& param` | `auto&& x = expr;` | `T = const int&`<br>`Param = const int&` | `T = const int&`<br>`Param = const int&` | `T = int(&)[4]`<br>`Param = int(&)[4]` |
| **Case 3：按值传递** | `T param` | `auto x = expr;` | `T = int`<br>`Param = int` | `T = int`<br>`Param = int` | `T = int*`<br>`Param = int*` |
| **花括号 `{1, 2}`** | `f({1, 2})` | `auto x = {1, 2};` | 模板：**编译失败** | `auto`：`initializer_list<int>` | 返回 `auto`：**编译失败** |

> [!note]- 🔎 进阶拓展：4 步人肉编译器推演法 & CppInsights 还原
> - **Step 1（翻译为模板）**：把 `auto` 替换为 `T`，修饰符写进 `ParamType`（如 `const auto&` $\to$ `const T&`）。
> - **Step 2（判定分支）**：普通指针/引用走 Case 1，无 `cv` 修饰的 `T&&` 走 Case 2，按值走 Case 3。
> - **Step 3（双向模式匹配）**：
>   - `const char* const ptr` 匹配 `T`（按值）时，从右向左剥掉顶层 `const`（指针本身），保留底层 `const`，故 `T = const char*`。
>   - `const int cx`（左值）匹配 `T&&` 时，Case 2 强制 `T = const int&`，经引用折叠得 `ParamType = const int&`。
> - **Step 4（CppInsights 花括号还原）**：`auto x1 = {27};` 展开为 `std::initializer_list<int> x1 = std::initializer_list<int>{27};`；而 `auto x2{27};` 在 C++17+ 展开为 `int x2{27};`。

---

## 三、动手实践：分步拆解与可运行实验

下面把三大分支和 `auto` 例外拆成 **3 个独立短实验**，每段代码都在 25 行左右，跑完即懂。

### 准备环境：创建实验目录

这一步干什么：创建并进入专门用于本课实验的目录。

```bash
mkdir -p ~/cs-lab/emc01 && cd ~/cs-lab/emc01
```

- `mkdir -p`：递归创建目录，若目录已存在也不会报错。
- `&&`：前一条目录创建成功后，再执行切换目录命令。

---

### 实验 1：按值传递的“剥皮”与底层 `const` 保留（分支 3 验证）

将下面代码保存为 `exp1_by_val.cpp`。它用 `<type_traits>` 探针检查按值传递时顶层 `const` 和底层 `const` 的命运。

```cpp
// 文件名: exp1_by_val.cpp
#include <iostream>
#include <type_traits>

template <typename T>
void inspect_by_val(T) {
    std::cout << "T is_const=" << std::is_const_v<T>
              << ", is_pointer=" << std::is_pointer_v<T>
              << ", pointee_is_const="
              << std::is_const_v<std::remove_pointer_t<T>> << '\n';
}

int main() {
    const int cx = 42;
    const int& crx = cx;
    // ptr 本身不可改（顶层 const），指向的字符不可改（底层 const）
    const char* const ptr = "Modern C++";

    inspect_by_val(cx);  // 期望：顶层 const 被剥离 -> int
    inspect_by_val(crx); // 期望：引用与顶层 const 都被剥离 -> int
    inspect_by_val(ptr); // 期望：指针自身 const 被剥，底层 const 保留 -> const char*
    return 0;
}
```

#### 步骤 1：编译并运行实验 1

这一步干什么：用 C++20 标准编译 `exp1_by_val.cpp` 并打印模板推导结果。

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp1_by_val.cpp -o exp1 && ./exp1
```

- `-std=c++20`：启用 C++20 标准。
- `-Wall -Wextra`：打开常用与额外编译期警告。
- `-O2`：开启二级优化。
- `-o exp1 && ./exp1`：生成名为 `exp1` 的程序并在编译成功后立即运行。

**预期输出与关键字段解读**：
```text
T is_const=0, is_pointer=0, pointee_is_const=0
T is_const=0, is_pointer=0, pointee_is_const=0
T is_const=0, is_pointer=1, pointee_is_const=1
```
第 3 行是核心：`is_const=0` 说明 `ptr` 自己的顶层 `const` 被剥掉了；`pointee_is_const=1` 说明 `std::remove_pointer_t<T>` 依然带有 `const`，即字符串内容依然只读！

---

### 实验 2：数组/函数退化 vs 引用保留，编译期求 `arraySize`（分支 1 vs 3）

将下面代码保存为 `exp2_array_func.cpp`。对比数组和函数在按值与按引用传入时的退化差异。

```cpp
// 文件名: exp2_array_func.cpp
#include <array>
#include <cstddef>
#include <iostream>
#include <type_traits>

// 利用分支 1 引用不退化特性，编译期安全提取原生数组元素个数
template <typename T, std::size_t N>
constexpr std::size_t arraySize(T (&)[N]) noexcept {
    return N;
}

template <typename T>
void check_val(T) {
    std::cout << "[val] is_array=" << std::is_array_v<T>
              << ", is_pointer=" << std::is_pointer_v<T> << '\n';
}

template <typename T>
void check_ref(T&) {
    std::cout << "[ref] is_array=" << std::is_array_v<T>
              << ", extent=" << std::extent_v<T> << '\n';
}

void sample_func(int, double) {}

int main() {
    const char name[] = "J. P. Briggs"; // 12 字符 + '\0' = 13 字节
    check_val(name);                    // 退化为 const char*
    check_ref(name);                    // 保留数组类型 const char[13]

    // 只有编译期常量才能作为 std::array 的长度模板参数
    std::array<int, arraySize(name)> arr{};
    std::cout << "[arraySize] compile-time size = " << arr.size() << '\n';

    check_val(sample_func);             // 函数退化为函数指针
    check_ref(sample_func);             // 保留函数引用，不是指针
    return 0;
}
```

#### 步骤 1：编译并运行实验 2

这一步干什么：验证原生数组传给引用形参时维度被完整保留，并能在编译期实例化 `std::array`。

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp2_array_func.cpp -o exp2 && ./exp2
```

**预期输出与关键字段解读**：
```text
[val] is_array=0, is_pointer=1
[ref] is_array=1, extent=13
[arraySize] compile-time size = 13
[val] is_array=0, is_pointer=1
[ref] is_array=0, extent=0
```
- `[val]` 对 `name` 和 `sample_func` 的 `is_pointer` 都是 `1`，证明按值传参发生了指针退化。
- `[ref]` 对 `name` 输出 `is_array=1, extent=13`，这正是 `arraySize(name)` 能在编译期算出的底层原因。

---

### 实验 3：万能引用分叉与 `auto` 花括号/C++17 修正（分支 2 + Item 2）

将下面代码保存为 `exp3_uref_braces.cpp`。验证万能引用对左右值的区别对待，以及 `auto` 处理 `{...}` 的两种语法差异。

```cpp
// 文件名: exp3_uref_braces.cpp
#include <initializer_list>
#include <iostream>
#include <type_traits>

template <typename T>
void inspect_uref(T&&) {
    std::cout << "[uref] T_is_lval_ref=" << std::is_lvalue_reference_v<T>
              << ", Param_is_rval_ref=" << std::is_rvalue_reference_v<T&&> << '\n';
}

int main() {
    int x = 27;
    inspect_uref(x);  // 传入左值：T 推为 int&，ParamType 折叠为 int&
    inspect_uref(27); // 传入右值：T 推为 int，ParamType 推为 int&&

    auto il = {1, 2, 3}; // 带等号花括号：特例推为 std::initializer_list<int>
    auto single{42};     // C++17 N3922：无等号单元素花括号推为 int

    std::cout << "[auto] il is initializer_list<int>: "
              << std::is_same_v<decltype(il), std::initializer_list<int>> << '\n';
    std::cout << "[auto] single{42} is int (C++17+) : "
              << std::is_same_v<decltype(single), int> << '\n';
    return 0;
}
```

#### 步骤 1：编译并运行实验 3

这一步干什么：亲眼确认万能引用对左右值的不同推导结果，以及 C++17 后 `auto single{42}` 的真实类型。

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp3_uref_braces.cpp -o exp3 && ./exp3
```

**预期输出与关键字段解读**：
```text
[uref] T_is_lval_ref=1, Param_is_rval_ref=0
[uref] T_is_lval_ref=0, Param_is_rval_ref=1
[auto] il is initializer_list<int>: 1
[auto] single{42} is int (C++17+) : 1
```
**进阶小改**：你可以试着在 `main` 上方加上 `auto bad_ret() { return {1, 2}; }` 再编译，就会立刻看到编译器报错 `returning initializer list`——直接实证“函数返 `auto` 走模板规则”。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：`auto` 混用等号花括号，或给泛型 Lambda 传花括号

```cpp
// ❌ 错误写法 1：本意想定义整数 10，却推成了 std::initializer_list<int>
auto count_bad = {10};

// ✅ 正确写法 1：不要给标量初值套等号+花括号
auto count_good = 10;

// ❌ 错误写法 2：泛型 Lambda 形参走模板推导，直接拒绝花括号
auto reset_bad = [](const auto& v) { /*...*/ };
// reset_bad({1, 2, 3}); // 编译报错！

// ✅ 正确写法 2：C++20 模板 Lambda 显式声明接收 initializer_list
auto reset_good = []<typename T>(std::initializer_list<T> v) { /*...*/ };
reset_good({1, 2, 3});
```

**踩坑原因**：变量 `auto x = {10}` 会触发 `initializer_list` 特例，但泛型 Lambda 的 `auto` 形参本质是函数模板参数，模板推导无法凭空给 `{1, 2, 3}` 猜出类型。

### 4.2 踩坑 2：用 C 宏 `sizeof` 算数组长度，误传指针静默算错

```cpp
// ❌ 错误写法：如果实参退化成了指针，sizeof(p)/sizeof(p[0]) 会算出 8/4=2，静默出错！
#define ARRAY_LEN(a) (sizeof(a) / sizeof((a)[0]))

// ✅ 正确写法：使用模板引用形参在编译期拦截指针误传（或用 C++17 std::size）
template <typename T, std::size_t N>
constexpr std::size_t arraySize(T (&)[N]) noexcept { return N; }
```

**踩坑原因**：C 宏只是文本替换，指针也能合法执行 `sizeof`；而模板引用形参 `T (&)[N]` 要求实参必须是完整数组类型，误传指针会在编译期立刻报错拦下。

---

## 五、自测与面试追问

1. **函数实参退化**：给定 `void someFunc(int, double);`，调用 `f_val(someFunc)` 和 `f_ref(someFunc)` 时，`ParamType` 分别被推成什么？
2. **模板 vs `auto` 唯一例外**：`auto` 类型推导和模板类型推导在哪些场景下表现不同？C++17 对 `auto x{1};` 做了什么修正？
3. **混合花括号报错**：为什么 `auto x = {1, 2, 3.0};` 会编译失败？

> [!tip]- 💡 点击查看解析
> 1. **函数退化推演**：`f_val(someFunc)` 走 Case 3 按值传递，函数退化为函数指针 `void (*)(int, double)`；`f_ref(someFunc)` 走 Case 1 引用传递，函数不退化，`ParamType` 为函数引用 `void (&)(int, double)`。
> 2. **例外场景与 C++17 修正**：`auto x = {1, 2};` 会推导为 `std::initializer_list<int>`，而模板推导 `f({1, 2})` 失败；但**函数返回 `auto`** 与**泛型 Lambda 形参 `auto`** 走的是模板推导，同样无法推导花括号。C++17（DR N3922）规定无等号单元素 `auto x{1};` 推导为 `int`，多元素 `auto x{1, 2};` 直接报错。
> 3. **两层推导冲突**：`auto x = {1, 2, 3.0};` 先假设外层是 `std::initializer_list<T>`，第二层对元素执行模板推导时同时遇到 `int` 和 `double`，因无法唯一确定 `T` 而编译失败。

---

## 六、本课通关打卡

- [ ] 能不查资料推导出模板推导三大分支（指针/引用、万能引用、按值传递）的 `T` 与 `ParamType`，并分清顶层/底层 `const`
- [ ] 能讲清楚 `auto x = {1}`、`auto x{1}`（C++17+）以及函数返回 `auto` 遇到 `{1, 2}` 时的行为差异
- [ ] 已分步编译运行 `exp1_by_val.cpp`、`exp2_array_func.cpp` 与 `exp3_uref_braces.cpp`，实证数组不退化与万能引用左右值分叉


<!-- roadmap135:begin -->
## P054

[返回 CPP-02 · 一个价格在程序里怎样表示](<../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-02_变量类型字面量后缀与花括号防窄化.md>)　与主线对照，完成实验后回原课继续。

### 自动类型推导 · auto (Automatic Type Deduction)

[全部实验](<../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

const int n=1 时 auto a=n 得到副本，auto& b=n 保留 const 引用。auto x={1} 推导 initializer_list，而 auto y{1} 在 C++17 推导 int。

按值推导常发生数组到指针转换，引用推导可以保留数组类型和维度。顶层 const 是否保留与指针指向对象的 const 要分开看。

#### 执行图解

```mermaid
flowchart LR
    N0["const源"]
    N0 --> N1["auto副本去顶层限定"]
    N1 --> N2["auto引用保留限定"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <type_traits>

int main() {
    // 按值推导发生数组退化，按引用推导保留长度和元素只读属性。
    const int a[]{1, 2, 3};
    auto p = a;
    auto &r = a;

    // 预期结果　指针丢失长度，引用保留 3
    static_assert(std::is_same_v<decltype(p), const int *>);

    static_assert(std::is_same_v<decltype(r), const int (&)[3]>);
}
```

**预期结果**　指针丢失长度，引用保留 3。

#### 面试自测

**auto 遇到数组为什么有时丢长度？**

> [!answer]- 展开参考回答
> 按值推导常发生数组到指针转换，引用推导可以保留数组类型和维度。结合程序说明时，按值推导发生数组退化，按引用推导保留长度和元素只读属性。

#### 实战练习

把数组换为字符串字面量，检查引用保留的长度还包括末尾零。

> [!tip]- 验收思路与错误定位
> 把示例换为字符数组 abc。数组引用的长度为四，包含末尾零。转换到指针后，sizeof 测量的是地址类型本身，无法从中得知字符串长度。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。

<!-- roadmap135:end -->

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CPP-40_未定义行为UB三级边界与O2优化真相]]
- **下一课**：[[EMC-02_条款03-04_decltype规则与编译期类型诊断]]
- **进度打勾**：[[00_学习总控台(MOC)#03. 《Effective Modern C++》全 42 条款精读（16 课进阶选读；本轮未逐条核验）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

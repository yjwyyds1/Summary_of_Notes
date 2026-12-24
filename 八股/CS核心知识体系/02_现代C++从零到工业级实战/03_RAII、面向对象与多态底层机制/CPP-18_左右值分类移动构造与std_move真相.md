---
id: CPP-18
title: 左右值分类、移动构造与 std::move 真相
aliases:
  - CPP-18
  - 左右值
  - 值类别
  - std::move
  - 移动语义
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective Modern C++》Item 23, 25"
  - "《C++ Move Semantics - The Complete Guide》Ch.1-4"
  - "《C++ Primer (5th)》Ch.13.6"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-17_析构拷贝控制与三五零法则]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - value-categories
  - move-semantics
  - std-move
  - interview-high-freq
---

# CPP-18　std::move 到底改变了什么

第 18 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-19](<CPP-19_运算符重载规范与C++20三路比较.md>)

**学完要能做到**　通过重载追踪值类别，辨认发生资源转移的位置。

**先修**　[CPP-15 用对象守住每条退出路径](<CPP-15_RAII资源获取即初始化与异常栈展开.md>) · [CPP-17 对象离开作用域时，谁应该留下、谁应该释放](<CPP-17_析构拷贝控制与三五零法则.md>)

## 先解决一个问题

把一批历史数据送进下一个处理阶段。复制整个数组要建立另一批元素。如果原来的拥有者以后不再需要内容，可以让接收方接管资源。初学者常写一行 std::move(source) 就期待源变空。先找接收者：没有初始化、赋值或其他消费动作，谁来接管这批元素？

### 对象和表达式是两层问题

同一个对象可以通过不同表达式使用。具名变量 x 的表达式通常是左值，可以稳定标识这个对象。直接产生一个值的表达式如 int{3} 是纯右值。std::move(x) 对普通对象产生将亡值，仍指向原来的对象，却允许选择接受右值的重载。纯右值和将亡值都属于右值。左值和将亡值都能标识对象。不要把它们机械地等同于在栈上或在堆上。

### 形参写了两个与号，为何函数里还要再 move

形参 T&& 可以接收相应右值。进入函数后，写出这个参数名字时得到具名左值表达式。这样在函数体里多次读取它不会每次都暗中消耗内容。要把控制权继续交给下游，可以在最后一次使用时显式写 std::move。若模板要保留调用者原本的值类别，则需要后面的 forward。标准库的 move 属于类型转换工具，实际能否转移资源还取决于类型提供的操作。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["有名字的字符串"] --> N1["转成将亡值"] --> N2["选择重载"] --> N3["构造接收对象"]
```

| 表达式 | 选中路径 | 是否已经夺走内容 |
| --- | --- | --- |
| kind(s) | 左值重载 | 否 |
| kind(std::move(s)) | 右值重载只观察 | 否 |
| 用右值初始化新字符串 | 调用相应构造 | 目标取得旧内容 |
| 重新赋给源 | 有效对象重新使用 | 可读取新值 |

### 对照代码读懂每一步

std::string&& 在这里声明可以绑定右值的引用。kind 的两个函数只有参数形式不同，返回不同数字让重载选择变得可见。函数体没有把内容交给任何对象。直到 received 初始化时，才真正调用构造函数。这里不检查 s 是否为空，改用重新赋值确认仍能正常接收下一笔。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::move(x)` | `<utility>`（C++11） | 本质是无条件 `static_cast<remove_reference_t<T>&&>(x)`，**不生成任何搬运代码**，仅将表达式标为将亡值（xvalue） | ① 不消耗内容（须由接收方构造/赋值消费）；② **不去掉 `const`**，对 `const` 对象调 `std::move` 会静默退回拷贝构造；③ 勿写 `return std::move(local);`（破坏 NRVO） |
| `std::vector<T>` 扩容与移动 | `<vector>`（C++98 / C++11） | `reserve(1)` 预留容量，`emplace_back(...)` 原地构造（超容量触发搬迁） | 扩容时标准库借 `std::move_if_noexcept`（`<utility>`）决定搬迁方式：**只有移动构造标了 `noexcept` 且可访问**，才会走移动而非拷贝 |
| `std::string` | `<string>`（C++98） | 动态字符串；`.empty()` 判空（`bool`） | 移动后的标准库对象处于**有效但未指定状态**，可析构、可重新赋值，但**勿假定必为空**（实验 2 的长串仅为特定实现观察） |
| `std::is_same_v<T, U>` + `decltype` | `<type_traits>`（C++17） | 编译期检验类型（P053 对比 `decltype(x)` 与 `decltype((x))`） | `decltype(x)` 取变量声明类型 `int`；加括号 `decltype((x))` 按表达式值类别推导为左值引用 `int&`（慎配 `decltype(auto)` 返回局部量） |
| `noexcept(expr)` / 具名右值引用 | 语言特性（C++11） | 条件 `noexcept`（如 `noexcept(IsNoexcept)`）；具名右值引用形参 `std::string&& s` 在函数体内是**左值表达式** | 想把 `s` 的资源继续转交给下游，必须在最后一次使用处显式写 `std::move(s)` |
| `std::cout` / `assert` | `<iostream>` / `<cassert>` | 标准输出 / 运行期断言 | 小对象或短字符串（SSO 内联）移动与拷贝成本可能相近 |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `g++ -std=c++20 -O2 -Wall -Wextra` | 启用 C++20、二级优化及常见/额外警告 | 注意 `noexcept` 对 `vector` 扩容策略的影响在 `-O0` 和 `-O2` 下完全一致（属编译期类型分派） |
| `-Wpessimizing-move` | 诊断 `return std::move(local);` 阻止 NRVO 拷贝省略的负优化写法 | `-Wall` 已默认包含；修复方法就是删掉 `std::move` 直接写 `return h;` |
| `mkdir -p` / `cd` / `-o` / `./` | 递归建目录 / 切换目录 / 指定输出名 / 运行当前目录程序 | 实验 3 需对比 `make_good`（仅 1 次 `Ctor`）与 `make_bad`（多了 `MoveCtor` 和 `Dtor`）的日志 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <string>
#include <utility>
int kind(const std::string &) {
    return 1;
}
int kind(std::string &&) {
    return 2;
}
int main() {
    // 这两个 kind 重载只报告选择结果，不消费字符串内容。
    std::string s = "ABC";
    assert(kind(s) == 1);
    // 这里只选择重载，函数体没有移动资源。
    assert(kind(std::move(s)) == 2 && s == "ABC");
    std::string received = std::move(s);
    assert(received == "ABC");
    s = "next";
    assert(s == "next");
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 为何 noexcept 会影响容器迁移

扩容要把旧元素迁移到新存储。若第一个元素已被移走，第二次移动却抛异常，恢复原状态会困难。对于可复制且移动可能抛出的类型，实现可能选复制来维持承诺。标准库提供 move_if_noexcept 这类工具表达选择。不要为了性能把实际会抛的函数标记 noexcept，异常若逃出该边界会触发 terminate。移动也可能有成本，例如短字符串的字符可能就在对象内部。

### 为什么移动 const 对象常常还是复制

std::move 不会去掉 const。普通移动构造通常接收 T&&，无法绑定 const T&& 来改写源。若存在 const T& 复制构造，它仍可能被选中。排查时先看源对象是否只读，再看接收函数参数，最后看实际构造函数。

### 先认表达式，再谈构造

| 表达式 | 类别 | 为什么 |
| --- | --- | --- |
| 有名字的普通变量 s | 左值 | 能标识已有对象 |
| 具名右值引用变量 x | 左值 | 使用名字的表达式与声明类型是两个问题 |
| std::move(s) | 将亡值 | 转型允许选择接收右值的重载 |
| 返回同类型对象值的普通函数调用 | 纯右值 | 可直接初始化目标结果对象 |

### 补充热身：用零法则 `Notebook` 区分四类操作

先看只含一个 `std::vector<int>` 成员的 `struct Notebook { std::vector<int> values; };`：

- **`Notebook copy{original};`**（以及 `Notebook x = copy;`）：目标不存在 → **复制构造**（独立副本）。
- **`assigned = copy;`**（目标已存在）：**复制赋值**。
- **`Notebook moved{std::move(original)};`**：目标不存在 → **移动构造**（`original` 进入有效而未指定状态，重新赋值前别猜其 `size`）。
- **`moved_assigned = std::move(copy);`**：目标已存在 → **移动赋值**。

**预测**　`copy` 为 `{9, 2, 3}`，`assigned` 已从 `copy` 复制完。若先把 `copy.values[0]` 改为 `6`，再执行 `moved_assigned = std::move(copy);`，`assigned` 和 `moved_assigned` 的首项各是多少？这一行属于构造还是赋值？

> [!tip]- 区分时间点与目标是否已存在
> `assigned` 保留此前复制的 `9`，`moved_assigned` 接手当前的 `6`。因为 `moved_assigned` 已经存在，这一行属于**移动赋值**。不要猜测移后 `copy` 的首项。

## 用同一条规则解释更多情况

先尝试回答“被移动的字符串能否继续输出？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P053

分别写出 x、(x)、move(x) 的 decltype 结果。对照名字的声明类型和表达式的值类别。

> [!example]- 表达式类别与声明类型 · Language Concepts
> C++20 · 已编译运行
>
> **机制与边界**
>
> 阅读表达式时依次标注推导类型、转换、被访问对象和寿命。把实现相关结果与违反前置条件区分开，例如 sizeof(long) 与越界读。
>
> 未加括号的名字直接取得实体声明类型；一般表达式则按值类别决定是否附加引用。返回 decltype(auto) 时多出的括号可能让返回值变成即将失效的局部引用。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["名字x"]
>     N0 --> N1["带括号的左值表达式"]
>     N1 --> N2["推导引用"]
>     N2 --> N3["写回原对象"]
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
> int main() {
>     // 括号让 decltype 按表达式值类别推导，b 最终成为 x 的别名。
>     int x = 2;
>     decltype(x) a = x;
>     decltype((x)) b = x;
>
>     // 预期结果　引用赋值把 x 改成 7，副本仍为 2
>     static_assert(std::is_same_v<decltype(b), int &>);
>
>     b = 7;
>     assert(a == 2 && x == 7);
> }
> ```
>
> **预期结果**　引用赋值把 x 改成 7，副本仍为 2。
>
> **面试自测**
>
> **decltype(x) 和 decltype((x)) 为什么不同？**
>
> > [!answer]- 展开参考回答
> > 未加括号的名字直接取得实体声明类型；一般表达式则按值类别决定是否附加引用。结合程序说明时，括号让 decltype 按表达式值类别推导，b 最终成为 x 的别名。
>
> **实战练习**
>
> 给 x 加 const，分别断言两种结果为 const int 和 const int&。
>
> > [!tip]- 验收思路与错误定位
> > 如果把函数返回类型换成 decltype(auto)，return x 与 return (x) 可推导出不同类型。只用类型检查确认这一点，避免实际返回对局部变量的悬空引用。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P101 Clang与LLVM中间表示](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-01_编译链接四阶段与nm_objdump符号透视.md#P101>)　把复制与移动的对照函数编成中间表示。区分源语言要求的结果和优化器消掉的临时操作。

## 合上代码做一次复盘

**面试问题**　被移动的字符串能否继续输出？

> [!tip]- 回答与理由
> 标准库对象通常处于有效但未指定状态，除非具体操作另有更强保证。可析构、重新赋值，也可调用满足前置条件的成员。不能假定 size 一定为零，直接读首字符之前先验证非空。自定义类型应自行说明移动后合同。

**独立练习**　写出一个记录复制和移动次数的 Probe。分别以普通变量、std::move 包裹的变量和 const 变量构造目标。禁止只根据字符串是否为空来判断。。

> [!success]- 验收与解法
> 给复制和移动构造分别加计数。普通变量用复制，可修改右值在移动重载存在时用移动，const 右值常回退到复制。将调用点换成直接构造同类型临时值，观察结果可能没有中间对象，留到返回值优化课解释。

**下一步**　[CPP-19 给价格定义加法和排序](<CPP-19_运算符重载规范与C++20三路比较.md>)。下一课要解决的问题是如何从运算符签名推导返回值、比较规则与隐藏友元查找。

## 第二遍精读与对照实验

建议读完[CPP-31 把调用者的左右值语义传到下一层](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-31_万能引用引用折叠与std_forward完美转发.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

请按顺序完成以下 3 个独立短实验，逐一在终端实测本课的每一条核心规律。

### 3.1 准备实验目录

**步骤 1：创建本课专属实验目录**

```bash
mkdir -p ~/cs-lab/cpp-18
```

- `mkdir -p`：递归创建目录 `~/cs-lab/cpp-18`，若已存在不报错。

**步骤 2：进入实验目录**

```bash
cd ~/cs-lab/cpp-18
```

---

### 3.2 实验 1：证明 `noexcept` 决定 `std::vector` 扩容走移动还是深拷贝

把下面的代码保存为 `exp1_noexcept_realloc.cpp`：

```cpp
#include <iostream>
#include <string>
#include <utility>
#include <vector>

template <bool IsNoexcept>
struct Widget {
    std::string name;
    explicit Widget(std::string n) : name(std::move(n)) {}
    Widget(const Widget& other) : name(other.name) {
        std::cout << "  [CopyCtor] " << name << "\n";
    }
    Widget(Widget&& other) noexcept(IsNoexcept)
        : name(std::move(other.name)) {
        std::cout << "  [MoveCtor noexcept=" << IsNoexcept << "] " << name << "\n";
    }
};

int main() {
    std::cout << "--- 1. vector realloc WITHOUT noexcept ---\n";
    std::vector<Widget<false>> v1;
    v1.reserve(1);        // 容量设为 1，保证第 2 次 emplace_back 必触发扩容搬迁
    v1.emplace_back("A");
    v1.emplace_back("B"); // 搬迁旧元素 "A"

    std::cout << "--- 2. vector realloc WITH noexcept ---\n";
    std::vector<Widget<true>> v2;
    v2.reserve(1);
    v2.emplace_back("A");
    v2.emplace_back("B"); // 搬迁旧元素 "A"
    return 0;
}
```

**步骤 1：编译 `exp1_noexcept_realloc.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_noexcept_realloc.cpp -o exp1
```

- `-std=c++20`：启用 C++20 标准。
- `-O2`：开启二级优化（注意移动优化效果并非因为 `-O2`，即便 `-O0` 下 `move_if_noexcept` 行为也完全一致）。
- `-Wall -Wextra`：开启常见警告。
- `-o exp1`：输出可执行文件 `exp1`。

**步骤 2：运行 `exp1` 观察扩容搬迁日志**

```bash
./exp1
```

**预期输出与关键字段解读：**

```text
--- 1. vector realloc WITHOUT noexcept ---
  [CopyCtor] A
--- 2. vector realloc WITH noexcept ---
  [MoveCtor noexcept=1] A
```

- 第 1 组 `Widget<false>` 搬迁 `"A"` 时退化成了 `[CopyCtor]`；第 2 组只改了一个 `noexcept(true)`，立刻切换为 `[MoveCtor]`！

---

### 3.3 实验 2：验证具名右值引用是左值，及 `const` 对象静默退化拷贝

把下面的代码保存为 `exp2_named_rref_and_const.cpp`：

```cpp
#include <iostream>
#include <string>
#include <utility>

struct Box {
    std::string data;
    explicit Box(std::string d) : data(std::move(d)) {}
    Box(const Box& o) : data(o.data) { std::cout << "  [CopyCtor] " << data << "\n"; }
    Box(Box&& o) noexcept : data(std::move(o.data)) { std::cout << "  [MoveCtor] " << data << "\n"; }
};

void sink(std::string&& s) {
    // s 的类型虽然是 std::string&&，但它有名字 -> 表达式值是 lvalue！
    std::string a = s;            // 拷贝构造：s 的内容依然保持 "hello_long_string"
    std::cout << "after a=s, s.empty=" << s.empty() << "\n";
    std::string b = std::move(s); // std::move(s) 是 xvalue -> 触发移动，s 被掏空
    std::cout << "after move(s), b=" << b << ", s.empty=" << s.empty() << "\n";
}

int main() {
    std::cout << "--- 1. named rvalue ref is lvalue ---\n";
    sink(std::string("hello_long_string_payload"));

    std::cout << "--- 2. const + std::move trap ---\n";
    const Box cb("ConstBox");
    Box copy_cb = std::move(cb); // std::move(cb) 返回 const Box&&，无法绑定 Box&&，静默匹配 CopyCtor!
    return 0;
}
```

**步骤 1：编译并运行 `exp2_named_rref_and_const.cpp`**

```bash
g++ -std=c++20 -Wall -Wextra exp2_named_rref_and_const.cpp -o exp2
```

```bash
./exp2
```

**预期输出与关键字段解读：**

```text
--- 1. named rvalue ref is lvalue ---
after a=s, s.empty=0
after move(s), b=hello_long_string_payload, s.empty=1
--- 2. const + std::move trap ---
  [CopyCtor] ConstBox
```

- `std::string a = s;` 之后 `s.empty()` 仍为 `0`（false），证明 `s` 作为左值被拷贝了；直到 `std::move(s)` 后 `s.empty()` 才变成 `1`。
- `std::move(cb)` 没有报任何警告，却在运行时打印了 `[CopyCtor] ConstBox`。

---

### 3.4 实验 3：实测 `return std::move(local)` 破坏 NRVO 与 `-Wpessimizing-move`

把下面的代码保存为 `exp3_nrvo_pessimizing.cpp`：

```cpp
#include <iostream>
#include <string>
#include <utility>

struct Heavy {
    std::string payload;
    explicit Heavy(std::string p) : payload(std::move(p)) { std::cout << "  [Ctor]\n"; }
    Heavy(const Heavy&) { std::cout << "  [CopyCtor]\n"; }
    Heavy(Heavy&&) noexcept { std::cout << "  [MoveCtor]\n"; }
    ~Heavy() { std::cout << "  [Dtor]\n"; }
};

Heavy make_good() {
    Heavy h("good");
    return h;            // 允许 NRVO：直接在调用者栈帧构造，0 拷贝 0 移动
}

Heavy make_bad() {
    Heavy h("bad");
    return std::move(h); // 强行变成 xvalue，破坏 NRVO！
}

int main() {
    std::cout << "--- make_good (NRVO) ---\n";
    Heavy g = make_good();
    std::cout << "--- make_bad (std::move broke NRVO) ---\n";
    Heavy b = make_bad();
    return 0;
}
```

**步骤 1：开启 `-Wpessimizing-move` 编译 `exp3_nrvo_pessimizing.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra -Wpessimizing-move exp3_nrvo_pessimizing.cpp -o exp3
```

- `-Wpessimizing-move`：检测“写了 `std::move` 反而阻止编译器拷贝省略（NRVO）”的负优化警告开关（GCC/Clang 的 `-Wall` 已包含它，这里显式写出）。

**预期编译警告解读：**

编译器会精准指出 `moving a local object in a return statement prevents copy elision [-Wpessimizing-move]`。

**步骤 2：运行 `exp3` 对比构造/移动次数**

```bash
./exp3
```

**预期输出解读：**

```text
--- make_good (NRVO) ---
  [Ctor]
--- make_bad (std::move broke NRVO) ---
  [Ctor]
  [MoveCtor]
  [Dtor]
  [Dtor]
  [Dtor]
```

看 `make_good`：整个过程只有 1 次 `[Ctor]`，连移动都没发生；而 `make_bad` 因为多余的 `std::move(h)`，硬生生多跑了 1 次 `[MoveCtor]` 和 1 次 `[Dtor]`！

---

## 巩固自测与动手改写

本组自测与改写基于下方零法则 `Notebook` 对照程序（`C++17 教学对照示例`），最低通关要求：给四次操作分别标明目标是否已存在、源数据是否还可按原内容读取，并说明为什么 `const` 对象只能复制。

```cpp
#include <cassert>
#include <iostream>
#include <utility>
#include <vector>

struct Notebook { // 零法则：资源交给 vector，不手写特殊成员
    std::vector<int> values;
};

int main() {
    Notebook original{{1, 2, 3}};
    Notebook copy{original}; // 新对象：复制构造，整数序列独立
    copy.values[0] = 9;
    assert(original.values[0] == 1);
    Notebook assigned{{0}};
    assigned = copy; // 已存在对象：复制赋值
    assert(assigned.values[0] == 9);

    Notebook moved{std::move(original)}; // 隐式移动构造转移 vector 资源
    assert(moved.values.size() == 3 && moved.values[0] == 1);
    original.values = {7}; // 不猜移后大小，先重新赋值再读
    assert(original.values.size() == 1 && original.values[0] == 7);
    Notebook moved_assigned{{8}};
    moved_assigned = std::move(copy); // 移动赋值替换目标原有内容
    assert(moved_assigned.values[0] == 9);

    const Notebook fixed{{4, 5}};
    Notebook copied_const{std::move(fixed)}; // const 未消失，此处选择复制
    assert(fixed.values.size() == 2 && fixed.values[0] == 4);
    assert(copied_const.values[0] == 4);
    std::cout << "moved_first=" << moved.values[0]
              << " copied_first=" << assigned.values[0]
              << " reset_first=" << original.values[0] << '\n';
    return 0;
}
```

### Q1 · 新学

> [!question] 检查 1/6
> 上方对照程序中复制构造、复制赋值、移动构造和移动赋值分别在哪一行发生？

> [!tip]- 回答后核对
> `copy{original}` 创建新对象并复制；`assigned = copy` 替换已有对象并复制；`moved{std::move(original)}` 创建并移动；`moved_assigned = std::move(copy)` 替换已有对象并移动。判别首先看目标是否已存在，不仅看是否出现等号。

- [ ] 能独立回答，并说明适用边界。

### Q2 · 新学

> [!question] 检查 2/6
> `copy.values[0]` 改为 9 后，为什么 `moved` 的第一项仍为 1？

> [!tip]- 回答后核对
> `copy` 的 `vector<int>` 复制产生独立元素序列，`original` 没变；`moved` 后来接管 `original` 的序列，因此第一项是 1。这一结论依赖成员是拥有整数元素的 `vector`，普通裸指针的默认复制不做目标数据深复制。

- [ ] 能独立回答，并说明适用边界。

### Q3 · 巩固

> [!question] 检查 3/6
> `std::move(original)` 会立即销毁 `original` 吗？

> [!tip]- 回答后核对
> 不会，它仅提供允许移动选择的表达式，实际由接收方的构造或赋值完成操作。`original` 对象仍存活到作用域结束，移后可以重新赋值；其内容不应按一般规律假定为空。

- [ ] 能独立回答，并说明适用边界。

### Q4 · 新学

> [!question] 检查 4/6
> 为什么 `std::move(fixed)` 在本例选择复制？

> [!tip]- 回答后核对
> `fixed` 为 `const`，`std::move` 保留 `const`；隐式移动构造通常接收 `Notebook&&`，不能绑定 `const` 源，复制构造的 `const Notebook&` 可以接收。因此写 `move` 不保证移动，也不绕过只读限制。

- [ ] 能独立回答，并说明适用边界。

### Q5 · 复习

> [!question] 检查 5/6
> 移动后的 `vector` 为什么不能直接访问 `[0]`？怎样安全复用？

> [!tip]- 回答后核对
> 有效而未指定状态不承诺元素数量至少为 1，`[0]` 有范围前提。本例先赋 `{7}` 建立确定内容，再检查 `size` 与元素；也可以先确认非空，但不能依赖移动前的 `size`。

- [ ] 能独立回答，并说明适用边界。

### Q6 · 巩固

> [!question] 检查 6/6
> 为什么 `Notebook` 适合零法则，而资源守卫（如不可复制的 `Lease`）显式禁止复制？

> [!tip]- 回答后核对
> `Notebook` 的 `vector` 成员已经正确实现资源清理、复制和移动，业务类型组合即可。一次名额责任不能复制成两份归还责任，因此禁用复制；不同资源语义不能强制套相同特殊成员政策。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手练习

> [!question] 一个练习
> 在上方对照程序中，于移动前把 `assigned.values[1]` 改成 `20`，再断言 `copy.values[1]` 仍为 `2`；移动 `copy` 到 `moved_assigned` 后，把 `copy.values` 重新赋为 `{6, 7}`。验收：`assigned` 为 `{9, 20, 3}`，`moved_assigned` 为 `{9, 2, 3}`，`copy` 为 `{6, 7}`。

> [!hint]- 卡住时先看提示
> 思路：先改 `assigned` 再断言 `copy`，证明两者互不影响（深拷贝）；再把 `copy` 移动到 `moved_assigned`，最后重新给 `copy` 赋值验证被移走对象仍可正常复用。

> [!tip]- 参考方法与验收
> 在 `assigned = copy` 后修改 `assigned.values[1]`，验证其独立性；保留移动赋值，再给 `copy.values` 赋列表，重新建立可访问元素。分别检查 `size` 和三个容器的值。不要用 `copy` 移后必空作为验收，不要把重新赋值 `copy` 的变化当成会影响已转移资源的目标。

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

- [ ] 能用“有身份（Identity）”和“可移动（Movable）”双轴精确区分 lvalue / xvalue / prvalue
- [ ] 已在本地分步跑通 `exp1`、`exp2`、`exp3`，亲眼验证 `noexcept` 改变 `vector` 扩容、`const` 静默拷贝与 `-Wpessimizing-move`
- [ ] 牢记绝不对局部返回值写 `return std::move(local)`，也不对 `const` 对象调用 `std::move`

## 规则依据

[C++20 工作草案 N4861 · forward](https://github.com/cplusplus/draft/blob/n4861/source/utilities.tex#L278)　核对要点为move 的返回类型与转型语义。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-14_文件流状态位与C++20_std_format]]
- **下一课**　[[CPP-19_运算符重载规范与C++20三路比较]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

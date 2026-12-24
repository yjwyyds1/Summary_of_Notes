---
id: CPP-37
title: 现代错误处理：异常安全、std::optional 与 std::variant
aliases:
  - CPP-37
  - 异常安全等级
  - std::optional
  - std::variant
  - std::visit
  - 现代错误处理
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++17 - The Complete Guide Ch.15, Ch.16"
  - "Effective C++ Item 29"
  - "ISO/IEC 14882:2020 (C++20) [optional], [variant]"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
  - "[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]"
  - "[[CPP-35_STL三大容器内存布局与迭代器失效全表]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - error-handling
  - exception-safety
  - optional
  - variant
  - cpp17
---

# CPP-37　缺失、失败与一次完整提交

第 37 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-38](<CPP-38_C++20_Ranges惰性视图投影与dangling.md>)

**学完要能做到**　区分 optional、variant 与异常，证明失败时原状态保持不变。

**先修**　[CPP-15 用对象守住每条退出路径](<../03_RAII、面向对象与多态底层机制/CPP-15_RAII资源获取即初始化与异常栈展开.md>) · [CPP-18 std::move 到底改变了什么](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>) · [CPP-26 用 unique_ptr 表达唯一释放责任](<../04_智能指针与现代内存模型/CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>) · [CPP-35 选择容器之后，哪些位置还能用](<CPP-35_STL三大容器内存布局与迭代器失效全表.md>)

## 先解决一个问题

行情文件可能只有表头，也可能写了合法的 0，或者把价格写成了字母。给三者都返回 0，调用方再也无法还原发生了什么。先列出业务上需要区分的情况，再决定用什么类型跨过函数边界。

### 从一位状态到多个分支

`optional<int>` 表达“有一个整数”或“没有整数”。可把它想成一块能容纳 int 的位置加一个是否已构造的标记，具体布局由实现决定。有值且值为 0 时，条件判断仍为真。无值时直接解引用不满足前提，value() 会抛 bad_optional_access。需要携带错误原因时，可让 `variant<int,Error>` 的活动分支区分价格和错误枚举，get_if 用指针表达是否命中。更复杂的替换遇到异常时 variant 还可能处于无值状态。

### 异常经过哪条路

解析失败是预期内结果，可以返回分支。底层操作无法完成且需要越过多层时也可以抛异常。执行从抛出点转交到匹配处理器，沿途离开作用域的已构造自动对象按规则清理。按 const 引用捕获可避免复制和切片。异常逃出 noexcept 函数会终止程序，不能靠外层 catch 补救。资源能释放并不等于业务数据会自动恢复。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["空状态"] --> N1["提交 7"] --> N2["提交合法的零"] --> N3["拒绝负值"]
```

| 过程 | 已发布价格 | 候选价格 |
| --- | --- | --- |
| 初始 | 7 | 尚未创建 |
| 读取8 | 7 | 8 |
| 校验失败 | 7 | 候选被丢弃 |
| 重新读取9且通过 | 9 | 提交完成 |

### 对照代码读懂每一步

判断 last 和判断 *last 分别询问是否有值和该整数是否非零。get_if 成功时即使指向 0，指针本身仍非空。第 5 课要求正价，本课故意把零定义成合法结算值，借此检验缺失和值为零有没有混淆。项目仍使用正价规则。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 错误处理与解析接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::optional<T>` / `std::nullopt` / `.has_value()` / `.value_or(def)` / `.value()` | `<optional>`（**C++17**） | 表达“有值或无值”（无堆分配）；`bool(opt)`/`has_value()` 检查是否有值（`optional<int>{0}` 为真！）；`value_or` 返回值或兜底值；`value()` 为空抛 `bad_optional_access`。 | 未检查是否有值就 `*opt` 属于 UB；仅区分“有无”而不携带多种失败原因时优先选 `optional`。 |
| `std::variant<Ts...>` / `std::get_if<T>(&v)` / `std::get<T>(v)` / `std::visit(vis, v)` / `std::monostate` / `std::holds_alternative<T>(v)` / `.emplace<T>(args...)` | `<variant>`（**C++17**） | 类型安全可辨识联合体；`get_if` 传入**指针**失败返 `nullptr`；`get` 失败抛 `bad_variant_access`；`visit` 配合 `overloaded` 模式匹配强制穷举全部候选类型；`monostate` 为无默认构造的首类型占位；`emplace` 原位构造新分支。 | 赋值/替换抛异常时可能进入 `valueless_by_exception` 无值态；`overloaded` 推导指引 C++17 必需，C++20 保留更稳妥。 |
| `std::from_chars(first, last, value)` / `std::errc` | `<charconv>` / `<system_error>`（**C++17**） | 零分配、不受 locale 影响的高速字符串转数值；返回 `{ptr, ec}`，`ptr` 指向首个未消费字符，`ec == std::errc{}` 表示无错误。 | **必查双条件**：解析 `"16x"` 时 `ec` 为成功！必须同时校验 **`parsed.ec == std::errc{} && parsed.ptr == text.data() + text.size()`** 才算整串合法。 |
| `std::any` / `std::any_cast<T>` | `<any>`（**C++17**） | 可存放任意可复制类型的类型擦除容器；指针版 `any_cast<T>(&v)` 失败返 `nullptr`，值/引用版失败抛 `bad_any_cast`。 | 不自动做数值转换（存 `int` 取 `double` 失败）；候选类型集合已知时优先 `variant`。 |
| `std::expected<T, E>` / `std::unexpected` / `.error()` | `<expected>`（**C++23**） | P090 前瞻实验：明确区分成功值 `T` 与失败原因 `E`（语义更贴合错误处理）。 | **需要 `-std=c++23`**（检测宏 `__cpp_lib_expected`）；C++17/C++20 主线请使用 `std::variant` 或自定义 `LoadResult`。 |
| `std::invalid_argument` / `std::logic_error` / `std::runtime_error` / `std::exception` | `<stdexcept>` / `<exception>`（C++98） | 标准异常层次，构造时保存错误信息字符串，`.what()` 返回描述；`<exception>` 另含异常违约终止函数 `std::terminate()`。 | 按 `const std::exception&` 捕获避免对象切片；异常逃出 `noexcept` 函数（含 C++11 起默认隐式 `noexcept` 的析构函数）会直接调用 `std::terminate()`。 |
| `throw;` / `throw e;` / `catch (...)` / 函数 try 块 | 核心语法（C++98 / 析构默认 `noexcept` C++11） | `throw;` 原样重抛当前异常（保留动态类型）；`throw e;` 按 `e` 静态类型拷贝新异常（易切片）；`catch (...)` 兜底捕获任意类型异常；构造函数函数 try 块 `Foo(int x) try : Base{x} {} catch (...) {}` 是唯一能捕获成员初始化列表异常的语法。 | `catch` 按书写顺序首次匹配即命中，派生类须排在基类前、`catch (...)` 须放最后；构造函数函数 try 块的 `catch` 里 `this` 不可用且到达末尾会自动隐式重抛。 |
| `std::map<K, V>`：`.emplace` / `.insert_or_assign` / `.find` | `<map>`（C++98 / `emplace` C++11 / `insert_or_assign` C++17） | P088 用结构化绑定 `auto [it, ok] = m.emplace(1, 0);`（C++17）区分新插入与键已存在；`insert_or_assign` 则会覆盖已有键。 | 重复键调用 `emplace` 时保留原值且 `ok == false`。 |
| `std::string` / `std::string_view` / `std::ostringstream` / `std::vector::swap` / `std::utility` / `std::iostream` / `assert` | `<string>` / `<string_view>` / `<sstream>` / `<vector>` / `<utility>` / `<iostream>` / `<cassert>` | 字符串与只读视图、内存输出流（构造单行 JSON 日志）、强异常保证提交点（`rules_.swap(temp)`）、`std::pair`/`std::move`、输出流（含 `std::cout` 与无缓冲错误流 `std::cerr`）与断言。 | 写入外部日志或发送网络包无法靠内存 `swap` 回滚。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准；本课主实验、`exp1`–`exp3` 与巩固自测均可在 `-std=c++17` 下编译（`optional`/`variant`/`any`/`from_chars`/结构化绑定均为 **C++17**）。 | 若在 C++17 环境下，请保留 `overloaded` 推导指引。 |
| `g++ -std=c++23` | **仅用于 P090 `<expected>` 迁移实验**，开启 C++23 草案/正式标准支持。 | 主线工程仍保持 C++20，避免将尚未全平台普及的 C++23 接口混入主代码。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` / `-o <file>` | 二级优化、全面警告、严格报错非标准扩展、指定输出文件名。 | 巩固自测失败返回非零退出码 `1`，成功返回 `0`。 |
| `mkdir -p` / `&&` / `cd` / `./` / `.\demo.exe` | 递归建目录、成功后切目录、从当前目录运行程序。 | 注意 `std::cout` 与 `std::cerr` 分离普通输出与诊断错误。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <optional>
#include <variant>
enum class Error { Negative };
using Result = std::variant<int, Error>;
Result check(int n) {
    if (n < 0)
        return Error::Negative;
    return n;
}
int main() {
    // 可选状态最初无值。零是有效输入，负数必须保留上一次结果。
    std::optional<int> last;
    assert(!last);
    for (int n : {7, 0, -1}) {
        auto r = check(n);
        // 先确认成功分支，错误不覆盖上一笔。
        if (auto p = std::get_if<int>(&r))
            last = *p;
    }
    assert(last && *last == 0);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 怎样证明强异常保证

基本保证要求异常后对象仍满足不变量且没有资源泄漏。强保证进一步要求失败时受保护状态保持原样。把可能失败的解析、分配与检查都放到候选对象上，最后用确知不会抛出的操作提交。例中只给 int 赋值。推广到容器时要重新核对交换的分配器前提，写出的日志、发走的消息也不会随栈展开自动撤回。

### 空值默认成零带来的统计偏差

两天记录分别是无数据和 10。若先 value_or(0) 再按两天取均值就得到 5，若只统计有观测的天数则得到 10。两种业务规则都能编码，关键在于把选择推迟到知道规则的地方，同时单测全空输入。

### 把本课用在回放程序里

保留拒绝的原因，验证坏行不会创建空分组。 [查看分步任务与验收样本](<../行情回放实践.md>)

### 失败后调用者能依赖什么

| 承诺 | 需要验证 | 反例 |
| --- | --- | --- |
| 基本保证 | 资源不泄漏，不变量仍成立 | 状态可能合法但内容已有变化 |
| 强保证 | 失败时受保护的状态不变 | 提前写日志无法靠交换撤销 |
| 不抛出保证 | 操作不会用异常报告失败 | noexcept 函数内部若让异常逃出会终止程序 |
| 可选值 | 有值和无值两个状态 | 无法单独区分多种错误原因 |

### 补充：异常捕获顺序、重抛切片、函数 try 块与析构禁抛铁律

#### 1. `try` / `catch` 匹配顺序与 `catch (...)` 兜底

`catch` 子句严格按**源码书写顺序**自上而下匹配，命中第一个即停止，不会像函数重载那样挑“最匹配”的：

- **派生类必须写在基类前面**：若把 `catch (const std::exception&)` 写在 `catch (const MyError&)` 之前，前者会彻底遮蔽后者（编译器常发 `-Wexceptions` 警告）。
- **始终按 `const` 引用捕获**：避免按值捕获触发多余拷贝与对象切片（详见 [[CPP-22_纯虚接口类与对象切片内存截断防御]]）。
- **`catch (...)` 必须放最后**：用于捕获非 `std::exception` 派生的未知异常，做最后日志兜底或原样重抛。

#### 2. 重抛陷阱：`throw;` vs `throw e;`

| 写法 | 语义与行为 | 风险 / 结论 |
| --- | --- | --- |
| **`throw;`**（裸重抛） | 直接继续传递当前正在处理的**原始异常对象** | **推荐**：完整保留派生动态类型与所有成员字段 |
| **`throw e;`**（带操作数重抛） | 按 `e` 的**静态类型**拷贝构造一个全新异常对象再抛出 | **危险（对象切片）**：若 `e` 声明为 `const std::exception&`，派生类型信息将被切掉，外层 `catch (const MyError&)` 永远接不到 |

```cpp
try {
    throw MyError("bad denominator");     // 继承自 std::runtime_error -> std::exception
} catch (const std::exception& e) {
    // throw e;  // 错！按 std::exception 静态类型切片，MyError 身份永久丢失
    throw;       // 对！原样重抛，外层 catch (const MyError&) 仍可精准命中
}
```

#### 3. 构造函数函数 try 块（Function-try-block）

构造函数没有返回值，是少数**只能靠抛异常拒绝非法状态**的场景。然而普通 `try { ... }` 只能包住函数体，**罩不住成员初始化列表里基类或成员构造抛出的异常**。此时必须把 `try` 写在初始化列表之前：

```cpp
class Derived : public Base {
public:
    Derived(int x)
    try : Base{x} {                       // try 在初始化列表之前，可捕获 Base 构造异常
        // 正常初始化逻辑
    } catch (const std::exception& e) {
        std::cerr << "Base init failed: " << e.what() << '\n';
        throw;                            // 此处 this 不可用；即使漏写 throw;，到达末尾也会自动隐式重抛！
    }
};
```

> [!warning] 标准强制规则
> 在**构造函数**的函数 try 块 `catch` 中，对象并未成功建成，`this` 及非静态成员均不可访问；且控制流只要到达 `catch` 结尾，C++ 标准会**强制隐式重抛**原异常——**不可能靠空 `catch` 块“吞掉”构造失败**。

#### 4. 析构函数绝不抛异常与 `noexcept` 容器效应

- **析构函数禁抛**：栈展开期间若某个局部对象析构再抛新异常，会形成“两个异常同时活跃”，运行时直接调用 `std::terminate()` 强杀进程。**C++11 起析构函数默认隐式标为 `noexcept(true)`**，即使不在栈展开中，异常逃出析构同样直接 `std::terminate()`。
- **`noexcept` 对 `std::vector` 扩容的影响**：只有移动构造标了 `noexcept`，`std::vector` 扩容时才敢安全使用移动而非保守回退到拷贝以守住强异常保证（详见 [[CPP-18_左右值分类移动构造与std_move真相]]）。

### 补充对照：配置全量校验提交与单行 JSON 结构化日志

把强异常保证与 `std::optional` 落到工程配置热加载中，核心是“**两列状态：正在用的 `active` vs 准备换入的 `candidate`**”：

| 动作 | `active`（ms，字节） | `candidate`（ms，字节） |
| --- | --- | --- |
| 上次加载成功，新一轮进入 `load` | `100, 16` | 从显式默认值 `40, 8` 开始 |
| 读到 `timeout_ms=200` | `100, 16` | `200, 8` |
| 读到 `max_pending=16x` | `100, 16` | `from_chars` 停在 `x`，报 `invalid_integer`，丢弃候选 |

- **`std::from_chars` 必须验证全消费**：`16x` 会让 `ec` 成功，必须同时校验 `parsed.ec == std::errc{}` 与 `parsed.ptr == text.data() + text.size()`。
- **单行 JSON 日志安全转义**：`quote()` 除转义 `"` 和 `\` 外，还须将 `< 0x20` 的控制字符（换行、回车、制表、NUL）转为 `\u00xx`，防止日志伪造多行；`log_error()` 须返回流状态供上层降级，勿递归写坏流。

**预测**　现用值 `active` 是 `(100, 16)`。新一轮只提供 `timeout_ms=300`，加载成功后 `max_pending` 是多少？

> [!tip]- 找出候选从哪里构造
> 回到默认值 `8`。因为 `load()` 每轮都新建 `Config candidate;`（而不是拷贝 `active`），缺项使用显式默认值，与“给某个键填了非法值”走不同分支。

## 用同一条规则解释更多情况

先尝试回答“接口返回 bool 再写输出参数有什么不足？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P023

同一位置先放价格再放说明文字。比较 any 在取值时检查类型与 variant 预列备选项的差别。

> [!example]- 运行时类型容器 · Dynamic Typing
> C++20 · 已编译运行
>
> **机制与边界**
>
> 对照动态语言可把同一名字重新绑定到不同类型。C++ 的 std::any 可以更换所存类型，外层对象类型固定。存入 int 后用指针版 any_cast&lt;double> 取值会得到空指针，不会自动转数值。
>
> any 擦除具体类型并提供运行期类型匹配，调用者需要知道可能存入什么。variant 的候选集合写在类型中，使用 visit 可以让编译器检查访问者是否支持所有候选。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["any存int"]
>     N0 --> N1["请求double失败"]
>     N1 --> N2["替换成string"]
>     N2 --> N3["按原类型取回"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <any>
> #include <cassert>
> #include <string>
>
> int main() {
>     // 指针版 any_cast 失败不抛出异常，可直接测试空返回。
>     std::any v = 7;
>     // 预期结果　第一次提取为空，第二次得到 ok
>     assert(std::any_cast<double>(&v) == nullptr);
>
>     v = std::string("ok");
>
>     assert(std::any_cast<std::string>(v) == "ok");
> }
> ```
>
> **预期结果**　第一次提取为空，第二次得到 ok。
>
> **面试自测**
>
> **any 和 variant 如何选择？**
>
> > [!answer]- 展开参考回答
> > any 擦除具体类型并提供运行期类型匹配，调用者需要知道可能存入什么。结合程序说明时，指针版 any_cast 失败不抛出异常，可直接测试空返回。
>
> **实战练习**
>
> 分别试指针版和按值版错误提取，核对空指针与 bad_any_cast。
>
> > [!tip]- 验收思路与错误定位
> > 同一份 any 先存 int 再存字符串。旧的指针版提取结果在替换后不能继续使用。每次读取应重新提取，并在指针为空时停止访问。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P049

在候选构造和状态提交之间注入失败。查验旧值、临时资源和外部输出是否都满足各自的保证。

> [!example]- 异常提交点 · Exception Handling
> C++20 · 已编译运行
>
> **机制与边界**
>
> 给操作定义失败承诺。基本保证要求不泄漏且不变量成立，强保证还要求失败后状态不变。用复制阶段抛异常测试提交点。
>
> 在可抛阶段只修改局部副本，最后通过不抛的交换发布。如果还伴随数据库写入或外部通知，单纯交换内存不能回滚外部副作用，要单独设计事务。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["准备新状态"]
>     N0 --> N1["验证失败则丢弃"]
>     N1 --> N2["成功交换"]
>     N2 --> N3["回收旧状态"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <stdexcept>
> #include <string>
>
> // 在可抛阶段只修改局部副本，最后通过不抛的交换发布。
> void change(std::string &dst, std::string next) {
>     if (next.empty())
>         throw std::invalid_argument("empty");
>     dst.swap(next);
> }
>
> int main() {
>     // 空字符串触发准备阶段失败，随后用成功路径确认对象仍可继续使用。
>     std::string s = "old";
>     try {
>         change(s, "");
>     } catch (const std::invalid_argument &) {
>     }
>
>     // 预期结果　第一次失败保留 old，第二次成功写入 ok
>     assert(s == "old");
>     change(s, "ok");
>     assert(s == "ok");
> }
> ```
>
> **预期结果**　第一次失败保留 old，第二次成功写入 ok。
>
> **面试自测**
>
> **怎样识别强异常保证的提交点？**
>
> > [!answer]- 展开参考回答
> > 在可抛阶段只修改局部副本，最后通过不抛的交换发布。结合程序说明时，空字符串触发准备阶段失败，随后用成功路径确认对象仍可继续使用。
>
> **实战练习**
>
> 加入最大长度限制，长度刚好达标时成功，多一字符时保留旧值。
>
> > [!tip]- 验收思路与错误定位
> > 先保存旧内容，再分别提交恰好达到上限和多一字符的输入。失败分支要比较全部旧字段，而非只比较字符串长度；部分改写可能恰好保持原长度。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P088

将查到的记录拆成多个字段之前先确认 optional 有值，测试缺失记录与值为零的差别。

> [!example]- 结构化绑定与可选值 · C++ 17
> C++20 · 已编译运行
>
> **机制与边界**
>
> 用 optional 表达正常缺值。optional&lt;int>{0} 有值，默认构造的 optional&lt;int> 无值。再用结构化绑定接收 map 插入结果，区分插入与已存在。
>
> optional 额外记录是否含值。默认值只适合业务允许合并缺失和零的情况。依赖键存在性时应先判断状态，再读取有效值。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["map插入"]
>     N0 --> N1["结构化绑定"]
>     N1 --> N2["查找"]
>     N2 --> N3["optional区分零和缺失"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <map>
> #include <optional>
>
> // optional 额外记录是否含值。
> std::optional<int> lookup(const std::map<int, int> &m, int k) {
>     auto it = m.find(k);
>     if (it == m.end())
>         return {};
>     return it->second;
> }
>
> int main() {
>     // 插入零是有效业务值，不能用该数值本身表达查找失败。
>     std::map<int, int> m;
>     auto [it, ok] = m.emplace(1, 0);
>
>     // 预期结果　键 1 对应有效零，键 2 缺失
>     assert(ok && it->second == 0);
>
>     assert(lookup(m, 1).has_value() && !lookup(m, 2));
> }
> ```
>
> **预期结果**　键 1 对应有效零，键 2 缺失。
>
> **面试自测**
>
> **为什么 value_or(0) 可能掩盖错误？**
>
> > [!answer]- 展开参考回答
> > optional 额外记录是否含值。结合程序说明时，插入零是有效业务值，不能用该数值本身表达查找失败。
>
> **实战练习**
>
> 重复插入同一键，验证插入标志为假且查得旧值。
>
> > [!tip]- 验收思路与错误定位
> > 第二次 emplace 同一键并提供新值 9，插入标志为假，返回迭代器仍指向旧值 0。若需要覆盖语义，应选 insert_or_assign 并重写断言。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P090

用单独的后续标准构建目标试验新接口。主线仍能以 C++20 构建，防止误把新功能当作默认能力。

> [!example]- 新标准迁移实验 · Newest
> C++23 · 已编译运行
>
> **机制与边界**
>
> 这是随时间变化的节点。以 C++23 的 expected 为迁移练习，检测 __cpp_lib_expected，成功返回值，失败携带原因。为不支持的环境保留独立结果类型并复用测试。
>
> 缺失本身已足够表达结果时 optional 更简单。需要区分多个失败原因时 expected 把错误类型纳入签名。本例只处理固定分子 12，避免一般整数除法还需处理的最小值溢出。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["输入分母"]
>     N0 --> N1["非零返回值"]
>     N1 --> N2["零返回错误枚举"]
>     N2 --> N3["调用方处理"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++23 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <expected>
>
> // 缺失本身已足够表达结果时 optional 更简单。
> enum class Err { zero };
> std::expected<int, Err> divide(int n) {
>     if (!n)
>         return std::unexpected(Err::zero);
>     return 12 / n;
> }
>
> int main() {
>     // 错误对象只在确认失败后读取，成功对象则从值分支解引用。
>     auto a = divide(3), b = divide(0);
>
>     // 预期结果　正常商为 4，零分母有单独错误
>     assert(a && *a == 4 && !b && b.error() == Err::zero);
> }
> ```
>
> **预期结果**　正常商为 4，零分母有单独错误。
>
> **面试自测**
>
> **expected 与 optional 的选择依据是什么？**
>
> > [!answer]- 展开参考回答
> > 缺失本身已足够表达结果时 optional 更简单。结合程序说明时，错误对象只在确认失败后读取，成功对象则从值分支解引用。
>
> **实战练习**
>
> 新增错误类型拒绝负分母，测试零与负数能被分别识别。
>
> > [!tip]- 验收思路与错误定位
> > 把错误枚举增为 zero 和 negative。对 0、−3、3 分别验证具体原因及值 4。即使两个失败都表现为无值，也不能只检查一个布尔标记。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++23，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P121 POCO配置错误](<../08_第三方库实训/P121_POCO配置错误.md#P121>)　把配置缺项与配置格式错误分别送到调用方，确认哪一种允许使用默认值。 完成主线后按项目需要选做。
- [P131 GoogleMock行为验证](<../../01_Linux与工程工具链/03_Modern_CMake与自动化测试/ENG-08_GoogleTest单元测试与CTest回归锁死.md#P131>)　为失败分支设置调用次数预期，确认校验未通过时没有触发提交动作。 完成主线后按项目需要选做。
- [P133 Catch2测试隔离](<../08_第三方库实训/P133_Catch2测试隔离.md#P133>)　让两个失败样本分别运行再交换顺序，检查夹具是否携带了上一轮的状态。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　接口返回 bool 再写输出参数有什么不足？

> [!tip]- 回答与理由
> 调用者容易漏查返回值并继续使用旧数据。把结果和分支放在同一个返回对象里，可以让访问动作紧邻检查。若仍用输出参数，应明确失败是否保持原值，并编写验证。

**独立练习**　把负数和超过 100 的价格区分开，并检查恰好等于 100。

> [!success]- 验收与解法
> 增加两个 Error 枚举项。对 −1、0、100、101 依次断言负数错误、成功、成功、超限错误。提交失败后最后价格仍是 100。再检查从未提交过的初始状态。

**下一步**　[CPP-38 跟着一个元素走过惰性流水线](<CPP-38_C++20_Ranges惰性视图投影与dangling.md>)。下一课要解决的问题是如何预测何时筛选、何时变换，辨别迭代器能否逃出调用。

## 第二遍精读与对照实验

建议读完[CPP-40 给程序的每一次访问和计算写出依据](<CPP-40_未定义行为UB三级边界与O2优化真相.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面把三个核心知识点拆成 **3 个最小独立可运行程序**，逐个编译、运行并核对输出。

### 3.1 准备实验目录

**这一步干什么**：创建本课专属实验目录并切换到该目录下。

```bash
mkdir -p ~/cs-lab/cpp-37 && cd ~/cs-lab/cpp-37
```

**参数与符号解释**：
- `mkdir -p`：按需递归创建目录，若已存在则不报错。
- `&&`：前一条建目录命令成功后，再执行 `cd` 切换工作目录。

**预期输出**：无输出，终端当前工作路径变为 `~/cs-lab/cpp-37`。

---

### 3.2 实验 1：`std::optional` 消除魔法哨兵值与观测 8B 栈布局

**这一步干什么**：编写 `exp1_optional.cpp`，用 `std::optional<int>` 替代返回 `-1` 的端口解析函数，并打印 `sizeof(std::optional<int>)` 验证其栈布局大小。

```cpp
// exp1_optional.cpp
#include <iostream>
#include <optional>
#include <string_view>

std::optional<int> parse_port(std::string_view s) {
    if (s.empty()) return std::nullopt;
    int val = 0;
    for (char c : s) {
        if (c < '0' || c > '9') return std::nullopt; // 非数字立即返回空状态
        val = val * 10 + (c - '0');
        if (val > 65535) return std::nullopt;        // 拦截超限端口号
    }
    return val > 0 ? std::optional<int>{val} : std::nullopt;
}

int main() {
    std::cout << "sizeof(std::optional<int>) = " << sizeof(std::optional<int>) << "B\n";
    std::cout << "port(\"8080\")  = " << parse_port("8080").value_or(-1) << "\n";
    std::cout << "port(\"99999\") = " << parse_port("99999").value_or(-1) << "\n";

    if (auto ok = parse_port("443")) {
        std::cout << "Parsed https port = " << *ok << "\n";
    }
    return 0;
}
```

**步骤 1：编译 `exp1_optional.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_optional.cpp -o exp1_optional
```

- `-std=c++20`：启用 C++20 标准（`optional` 自 C++17 起进入标准库）。
- `-O2`：开启优化；`-Wall -Wextra`：开启全面编译器告警检查；`-o exp1_optional`：输出目标可执行文件名。
- **预期输出**：无错误和警告，生成 `exp1_optional`。

**步骤 2：运行 `exp1_optional`**

```bash
./exp1_optional
```

- **预期输出与关键字段解读**：

```text
sizeof(std::optional<int>) = 8B
port("8080")  = 8080
port("99999") = -1
Parsed https port = 443
```

- `8B` 说明 `int`（4B）加上 `bool engaged`（1B）与 3 字节对齐填充恰好占 8 字节，全程无堆分配。
- `value_or(-1)` 让调用方在知情的前提下显式提供兜底值，而不是被函数内部偷偷返回 `-1` 欺骗。

---

### 3.3 实验 2：`std::variant` + `overloaded` 模式匹配与 `std::monostate`

**这一步干什么**：编写 `exp2_variant_visit.cpp`，演示用 `std::variant<int, ParseError>` 返回带详细原因的错误，并用 `overloaded` + `std::visit` 穷举分支，同时演示 `std::monostate` 占位。

```cpp
// exp2_variant_visit.cpp
#include <iostream>
#include <string>
#include <string_view>
#include <variant>

// 工业级模式匹配辅助器：把多个 Lambda 的 operator() 汇入同一重载集
template <class... Ts>
struct overloaded : Ts... {
    using Ts::operator()...;
};
template <class... Ts>
overloaded(Ts...) -> overloaded<Ts...>; // C++17 推导指引（C++20 可省略但保留更稳妥）

struct ParseError { int code; std::string msg; };
using ConfigResult = std::variant<int, ParseError>;

struct StrictSocket {
    int fd;
    StrictSocket() = delete; // 故意禁用默认构造
    explicit StrictSocket(int f) : fd(f) {}
};

ConfigResult load_timeout(std::string_view raw) {
    if (raw == "3000") return 3000;
    return ParseError{400, "invalid timeout: " + std::string(raw)};
}

int main() {
    for (std::string_view input : {"3000", "abc"}) {
        ConfigResult res = load_timeout(input);
        std::visit(overloaded{
            [](int ms) { std::cout << "[OK] timeout = " << ms << "ms\n"; },
            [](const ParseError& e) { std::cout << "[ERR " << e.code << "] " << e.msg << "\n"; }
        }, res);
    }

    // 首位放 std::monostate，让禁用默认构造的 StrictSocket 也能先默认构造为空
    std::variant<std::monostate, StrictSocket> sock_state;
    std::cout << std::boolalpha << "Empty monostate? "
              << std::holds_alternative<std::monostate>(sock_state) << "\n";
    sock_state.emplace<StrictSocket>(9); // 在 variant 自身存储内构造，成员内部仍可能分配
    std::cout << "StrictSocket fd = " << std::get<StrictSocket>(sock_state).fd << "\n";
    return 0;
}
```

**步骤 1：编译 `exp2_variant_visit.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_variant_visit.cpp -o exp2_variant_visit
```

- **预期输出**：编译静默通过，生成 `exp2_variant_visit`。

**步骤 2：运行 `exp2_variant_visit`**

```bash
./exp2_variant_visit
```

- **预期输出与关键字段解读**：

```text
[OK] timeout = 3000ms
[ERR 400] invalid timeout: abc
Empty monostate? true
StrictSocket fd = 9
```

- 前两行证明 `std::visit` 根据内部 `index` 精确跳转到了对应的 Lambda 分支；后两行证明 `emplace<StrictSocket>(9)` 直接原地激活了没有默认构造函数的类型。

---

### 3.4 实验 3：验证 Copy-and-Swap 强异常安全回滚

**这一步干什么**：编写 `exp3_strong_safety.cpp`，故意往配置更新函数里喂入非法负数触发异常，验证旧配置 `{1, 2, 3}` 是否 100% 完好无损。

```cpp
// exp3_strong_safety.cpp
#include <iostream>
#include <stdexcept>
#include <utility>
#include <vector>

class SafeConfig {
    std::vector<int> rules_;
public:
    explicit SafeConfig(std::vector<int> r) : rules_(std::move(r)) {}

    void update_with_validation(const std::vector<int>& raw_rules) {
        // 阶段 A（准备期）：所有可能抛异常的操作都在局部 temp 上进行
        std::vector<int> temp;
        temp.reserve(raw_rules.size());
        for (int r : raw_rules) {
            if (r < 0) throw std::invalid_argument("negative rule rejected");
            temp.push_back(r * 10);
        }
        // 阶段 B（提交期）：vector::swap 标记 noexcept，交换指针绝不失败
        rules_.swap(temp);
        // 阶段 C（清理期）：temp 携带旧数组离开作用域自动释放
    }

    std::size_t size() const noexcept { return rules_.size(); }
    int first() const noexcept { return rules_.empty() ? -1 : rules_.front(); }
};

int main() {
    SafeConfig cfg({1, 2, 3});
    try {
        cfg.update_with_validation({10, -5, 30}); // 处理到 -5 时抛出异常
    } catch (const std::exception& ex) {
        std::cout << "Caught: " << ex.what()
                  << " | rollback check -> size=" << cfg.size()
                  << ", first=" << cfg.first() << "\n";
    }
    return 0;
}
```

**步骤 1：编译 `exp3_strong_safety.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_strong_safety.cpp -o exp3_strong_safety
```

- **预期输出**：编译静默通过，生成 `exp3_strong_safety`。

**步骤 2：运行 `exp3_strong_safety`**

```bash
./exp3_strong_safety
```

- **预期输出与关键字段解读**：

```text
Caught: negative rule rejected | rollback check -> size=3, first=1
```

- 尽管 `{10}` 已经先处理成功、`-5` 才抛出异常，但因为准备期全部隔离在局部 `temp` 里，`cfg` 依然保持着原有的 `size=3, first=1`，实现了真正的原子级回滚。

> [!tip] 顺手小挑战（改一行毁掉强保证）
> 试着把 `update_with_validation` 里的 `temp` 删掉，直接写 `rules_.clear();` 后往 `rules_` 里 `push_back`。重新运行后会看到 `size=1, first=100`——配置被撕裂成残缺的半成品，彻底丢失了原来的 `{1, 2, 3}`。

---

## 巩固自测与动手改写

本组自测与改写基于下方配置校验提交 + 结构化 JSON 日志程序（`C++17 教学对照示例`，仅验证内存键值校验、转义与流状态，不冒称完整 OTel 或并发热更），最低通关要求：推算失败后保留哪些值、成功后缺省键取什么值，并能从单行日志定位原因。

```cpp
#include <charconv>
#include <iostream>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <system_error>
#include <utility>
#include <vector>

struct Config { unsigned timeout_ms = 40, max_pending = 8; };
struct LoadResult {
    std::optional<Config> value;
    std::string field, code;
};
LoadResult load(const std::vector<std::pair<std::string, std::string>>& entries) {
    Config candidate;
    bool timeout_seen = false, pending_seen = false;
    for (const auto& entry : entries) {
        unsigned number = 0;
        const auto& text = entry.second;
        const auto parsed = std::from_chars(text.data(), text.data() + text.size(), number);
        if (parsed.ec != std::errc{} || parsed.ptr != text.data() + text.size())
            return {std::nullopt, entry.first, "invalid_integer"};
        if (entry.first == "timeout_ms") {
            if (timeout_seen) return {std::nullopt, entry.first, "duplicate_key"};
            if (number == 0 || number > 60000) return {std::nullopt, entry.first, "range"};
            timeout_seen = true;
            candidate.timeout_ms = number;
        } else if (entry.first == "max_pending") {
            if (pending_seen) return {std::nullopt, entry.first, "duplicate_key"};
            if (number == 0 || number > 65536) return {std::nullopt, entry.first, "range"};
            pending_seen = true;
            candidate.max_pending = number;
        } else return {std::nullopt, entry.first, "unknown_key"};
    }
    return {candidate, "", ""};
}
std::string quote(const std::string& text) {
    std::string result = "\"";
    constexpr char hex[] = "0123456789abcdef";
    for (unsigned char ch : text) {
        if (ch == '"' || ch == '\\') { result += '\\'; result += static_cast<char>(ch); }
        else if (ch < 0x20) {
            result += "\\u00";
            result += hex[ch >> 4];
            result += hex[ch & 15];
        } else result += static_cast<char>(ch);
    }
    return result + '"';
}
bool log_error(std::ostream& out, const std::string& field, const std::string& code) {
    out << "{\"level\":\"error\",\"event\":\"config_rejected\",\"request_id\":\"reload-1\","
        << "\"field\":" << quote(field) << ",\"code\":" << quote(code)
        << ",\"elapsed_ms\":3}\n";
    return static_cast<bool>(out);
}

int main() {
    try {
        Config active;
        auto good = load({{"timeout_ms", "100"}, {"max_pending", "16"}});
        if (!good.value) throw std::logic_error("valid config rejected");
        active = *good.value;
        auto bad = load({{"timeout_ms", "200"}, {"max_pending", "16x"}});
        if (bad.value) active = *bad.value;
        if (bad.value || active.timeout_ms != 100 || active.max_pending != 16)
            throw std::logic_error("partial config applied");
        if (load({{"timeout_ms", "0"}}).value ||
            load({{"timeout_ms", "1"}, {"timeout_ms", "2"}}).value ||
            load({{"unknown", "1"}}).value || load({{"max_pending", "-1"}}).value)
            throw std::logic_error("invalid config accepted");
        const auto escaped = quote("a\n\"\\");
        if (escaped != "\"a\\u000a\\\"\\\\\"") throw std::logic_error("escaping failed");
        std::ostringstream log;
        if (!log_error(log, bad.field, bad.code)) throw std::runtime_error("log failed");
        const auto line = log.str();
        if (line.find('\n') != line.size() - 1) throw std::logic_error("multiline log");
        std::cout << line;
        std::cout << "active_timeout=100 active_pending=16 escape=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

### Q1 · 新学

> [!question] 检查 1/6
> 为什么配置要写清类型、单位、默认值、重复与未知键策略？

> [!tip]- 回答后核对
> 这些决定输入到底表示什么，单位混淆会改变超时或容量量级，未知键被忽略会掩盖拼写错误，重复键无策略会产生实现相关结果。上例 `unsigned timeout_ms` 范围 1 至 60000、`max_pending` 字节范围 1 至 65536，缺项用显式默认，重复与未知均拒绝。

- [ ] 能独立回答，并说明适用边界。

### Q2 · 新学

> [!question] 检查 2/6
> `from_chars` 解析 `16x` 时为什么 `ec` 可能成功仍应拒绝？

> [!tip]- 回答后核对
> 它允许解析合法数字前缀，成功时 `ptr` 指向第一个未消费字符。要求整个字段是无符号十进制整数时，还须检查 `ptr == 末尾`，同时处理空串、超出 `unsigned` 范围和业务范围。

- [ ] 能独立回答，并说明适用边界。

### Q3 · 巩固

> [!question] 检查 3/6
> 候选 `timeout=200`、`pending=16x` 失败后，为什么 `active` 仍应是 `100`、`16`？

> [!tip]- 回答后核对
> `load` 只修改局部 `candidate`，全部字段验证通过才返回完整 `Config` 并整体替换 `active`；第二个字段失败时没有提交点，因此旧配置保持。并发热更新还需同锁快照或完整发布协议。

- [ ] 能独立回答，并说明适用边界。

### Q4 · 新学

> [!question] 检查 4/6
> 结构化日志中的 `event`、`request_id`、`field`、`code` 分别帮助定位什么？

> [!tip]- 回答后核对
> `event` 标识稳定事件类型，`request_id` 关联同一次操作，`field` 指出哪个输入字段，`code` 提供可查询的失败原因。自定义 `request_id` 不等于分布式 `trace_id`；原始配置值和凭证不应直接进入日志。

- [ ] 能独立回答，并说明适用边界。

### Q5 · 复习

> [!question] 检查 5/6
> JSON 日志只转义双引号够不够？为什么换行是边界问题？

> [!tip]- 回答后核对
> 不够，反斜杠及 `U+0000` 至 `U+001F` 控制字符都需转义，否则会破坏 JSON 语法或把一个输入伪造成多条物理日志。`quote` 用 `\u00xx` 处理控制字节，仍要求非 ASCII 输入为合法 UTF-8。

- [ ] 能独立回答，并说明适用边界。

### Q6 · 巩固

> [!question] 检查 6/6
> 记录耗时与墙上时间为什么用不同的时钟？日志写出失败该怎么知道？

> [!tip]- 回答后核对
> `steady_clock` 差值适合耗时和超时，`system_clock` 适合可关联时间戳但可被校时，不能混用相减或推断跨机精确顺序。`log_error` 返回流状态，失败时上层要选明确降级策略，不能递归写同一个坏出口。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手练习

> [!question] 一个练习
> 在上方对照程序中增加 `max_retries` 字段，默认 `0`、合法 `0` 至 `3`；验证重复、`4`、`1x` 拒绝且任何候选失败都不修改 `active`。再令 `ostream` 处于失败状态，验收 `log_error` 返回 `false`。

> [!hint]- 卡住时先看提示
> 思路：解析 `max_retries` 时先校验范围 `[0, 3]`、拒绝重复字段与尾随字符（如 `1x`）；任何一项失败都要保持 `active` 配置原样。用 `badbit` 状态的 `ostream` 验证 `log_error` 返回 `false`。

> [!tip]- 参考方法与验收
> `Config` 新增 `unsigned max_retries = 0;`，`load` 新增 `retries_seen`，按同样 `from_chars` 全消费规则读取，`number > 3` 时 `range`，重复时 `duplicate_key`，不沿用 `timeout` 的 `number == 0` 禁止条件。先成功装载 `max_retries=2`，再提交 `timeout_ms=300` 和 `max_retries=4` 的候选，确认 `active` 三个字段保持旧值；另测 `1x` 与重复键。创建 `std::ostringstream broken; broken.setstate(std::ios::badbit);`，检查 `!log_error(broken, "max_retries", "range")`。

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

- [ ] 能清晰复述 Zero-Cost 异常模型、异常安全三个等级，以及 Copy-and-Swap 事务模型三步法
- [ ] 能不查资料默写 `overloaded` 结构体并用 `std::visit` 穷举 `std::variant`，了解 `std::visit` 跳转表原理
- [ ] 牢记 `std::monostate` 占位用法、禁止对空 `optional` 直接解引用 `*opt`，以及绝不让异常逃出析构函数

## 规则依据

[C++20 工作草案 N4861 · optional.general](https://github.com/cplusplus/draft/blob/n4861/source/utilities.tex#L2349)　核对要点为可选对象的包含状态与内部对象寿命。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-36_Lambda闭包匿名类与std_function成本]]
- **下一课**　[[CPP-38_C++20_Ranges惰性视图投影与dangling]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

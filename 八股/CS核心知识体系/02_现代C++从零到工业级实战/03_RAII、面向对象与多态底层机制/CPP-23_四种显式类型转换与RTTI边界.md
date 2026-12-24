---
id: CPP-23
title: 四种显式类型转换与 RTTI 边界
aliases:
  - CPP-23
  - static_cast
  - dynamic_cast
  - const_cast
  - reinterpret_cast
  - RTTI
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 27"
  - "《Inside The C++ Object Model》Ch.7"
  - "《C++ Core Guidelines》ES.48, ES.49"
prerequisites:
  - "[[CPP-03_隐式转换整数提升与混合符号比较坑]]"
  - "[[CPP-10_指针引用与const三层只读边界]]"
  - "[[CPP-21_虚函数表vtable与vptr内存布局]]"
  - "[[CPP-22_纯虚接口类与对象切片内存截断防御]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - casting
  - rtti
  - dynamic-cast
  - strict-aliasing
---

# CPP-23　把四种强制转换看成四个需要证明的问题

第 23 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-24](<../04_智能指针与现代内存模型/CPP-24_new_delete_placement_new与malloc区别.md>)

**学完要能做到**　按转换目的选择工具，知道编译器检查到哪一步。

**先修**　[CPP-03 整数提升与混合符号比较](<../01_零基础起步与核心语法/CPP-03_隐式转换整数提升与混合符号比较坑.md>) · [CPP-10 空指针、别名与只读边界](<../02_复合类型、借用视图与内存生命周期/CPP-10_指针引用与const三层只读边界.md>) · [CPP-21 从虚调用语义推到常见虚表模型](<CPP-21_虚函数表vtable与vptr内存布局.md>) · [CPP-22 用纯虚接口保存差异](<CPP-22_纯虚接口类与对象切片内存截断防御.md>)

## 先解决一个问题

收到一个基类引用，想读取只在成交事件里存在的数量。程序可能收到撤单事件。写一个强制转换看似简单，但要先问：你是在转换数值、检查对象类型、调整访问限定，还是观察某段存储的表示？这四类问题需要不同证据。编译通过只能说明该形式被允许，实际对象未必满足使用前提。

### 数值转换和对象关系要分开

`static_cast<double>`(a) 在这里生成新的浮点值。转换整数到较窄的类型前要先检查范围。另一种用法是沿合法的非虚继承关系做向下转换，编译器能检查静态关系，却不在运行时验证基类子对象究竟来自谁。若不能先证明对象关系，改用可失败的动态转换或虚接口。不要用未经检查的下转型来处理外部输入决定的事件种类。

### 动态类型信息参与哪些操作

对多态基类指针执行 dynamic_cast 到目标派生指针时，会按实际对象的公开可访问关系检查目标子对象。不满足条件就得到空指针；引用转换失败通常抛 std::bad_cast。typeid 用于识别类型，作用于多态对象的泛左值时可以反映动态类型。typeid(p) 观察的是指针表达式的类型，typeid(*p) 才可能检查所指对象。name() 打印的拼写由实现决定，不能当成持久化协议。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["事件引用"] --> N1["动态查询"] --> N2["成交读数量"] --> N3["撤单返回缺失标志"]
```

| 需求 | 操作与证据 | 失败处理 |
| --- | --- | --- |
| 算平均成交量 | 数值转换前检查分母 | 空输入单独报告 |
| 识别成交事件 | 动态转换后检查指针 | 其他事件走另一分支 |
| 旧接口要求可写地址 | 先确认原对象是否可修改 | 不确定时传独立副本 |
| 读取表示 | 同尺寸且可平凡复制时考虑 bit_cast | 另定字节顺序 |

### 对照代码读懂每一步

Event 的虚析构让它成为多态类型。dynamic_cast 的指针形式失败得到空指针，引用形式失败抛出 bad_cast。这里的 −1 依赖成交量非负这一业务前提。typeid(e) 能查到真实类型是因为 e 是多态对象的泛左值表达式。检查不同事件时避免先把它们切片。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 语言接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `typeid(expr)` / `std::type_info` / `std::bad_cast` / `std::bad_typeid` | `<typeinfo>`（C++98） | `typeid` 返回 `const std::type_info&`（支持 `==`/`!=` 比较，`name()` 格式由实现决定）；`dynamic_cast<T&>` 失败抛 `std::bad_cast`；对空多态指针写 `typeid(*p)` 抛 `std::bad_typeid`。 | **`typeid(p)` 看指针静态类型，`typeid(*p)` 才查多态动态类型**；关闭 `-fno-rtti` 时不可使用。 |
| `std::bit_cast<To>(from)` | `<bit>`（**C++20**） | 在编译期或运行期按位重新解释 `from` 为 `To`，要求 `sizeof(To) == sizeof(From)` 且两者均满足 `trivially_copyable`。 | **C++17 无此接口**，须用 `std::memcpy` 到同宽目标变量；仅反映本机端序与对象表示，跨网络仍需约定字节序。 |
| `std::byte` | `<cstddef>`（**C++17**） | 专门表示原始字节的非算术类型，只支持位运算与 `std::to_integer`。 | 相比 `char` 更少误算术；与 `reinterpret_cast<std::byte*>` 配合仅表示字节视图，不自动创建目标对象寿命。 |
| `std::uint8_t` / `std::uint32_t` / `std::int64_t` / `std::uintptr_t` | `<cstdint>`（C++11） | 固定宽度整数与可存放指针地址的无符号整数类型（`uintptr_t` 为可选）。 | 窄化转换（如 `int -> uint8_t`）必须**先在宽类型上检查范围**，否则 `256` 会先回绕成 `0`。 |
| `std::optional<T>` | `<optional>`（**C++17**） | 表示“有值或无值”；返回 `{}` / `std::nullopt` 表达范围校验失败，避免魔法数 `-1` 与合法 `0` 冲突。 | 见 `CPP-37` 详讲；`!opt` 判空，`*opt` 仅在确认有值后使用。 |
| `std::unique_ptr<T>` / `std::make_unique<T>` / `.get()` | `<memory>`（C++11 / C++14） | 独占托管多态对象，`pet.get()` 借用裸指针交给 `dynamic_cast<Dog*>`。 | 严禁把 `get()` 的结果再包进新的 `unique_ptr`。 |
| `std::setw(n)` / `std::setfill(ch)` / `std::hex` / `std::dec` | `<iomanip>` / `<iostream>`（C++98） | `setw(8)` 仅对**下一次**输出生效（补齐宽度）；`setfill('0')` 与 `hex`/`dec` 持久生效。 | 输出十六进制固定 8 位补零后记得用 `std::dec` 切回十进制。 |
| `assert(expr)` | `<cassert>`（C++98） | 运行期断言宏；开启 `-DNDEBUG` 会被移除。 | 仅做验证与前置条件检查，勿含副作用。 |
| `static_cast` / `dynamic_cast` / `const_cast` / `reinterpret_cast` | 核心语法（C++98） | 分别对应：已知关系与数值转换 / 运行期受检多态转换 / 增删 cv 限定 / 底层地址或表示重解释。 | 多重继承下 `static_cast<B*>(pc)` 会**自动加子对象偏移**，而 `reinterpret_cast<B*>(pc)` 原址强贴读错字段；`const_cast` 写入本来就 `const` 的对象是 UB。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20（实验 3 `std::bit_cast` 必需）；主实验与实验 1/2 在 C++17 下可用 `-std=c++17`。 | 使用 `if (auto* d = dynamic_cast<...>(...))` 初始化语句至少需要 C++17；`[[maybe_unused]]` 也是 C++17。 |
| `-fno-rtti` | 禁止为多态类生成 RTTI 元数据（`type_info`），并禁止 `dynamic_cast` 与动态 `typeid`。 | 普通虚函数派发不受影响；若依赖 `dynamic_cast` 会立即编译报错。 |
| `-Wold-style-cast` | 只要源码出现 `(T)x` 等 C 风格强转就发出警告。 | 工程中常配合 `-Werror` 彻底杜绝隐蔽的 C 风格强转退化。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` / `-o <file>` | 二级优化、全面警告、严格标准扩展报错、指定输出文件名。 | `reinterpret_cast` 读错多重继承偏移通常**不会**产生任何警告，须靠人工与测试防范。 |
| `mkdir -p` / `&&` / `cd` / `./` / `.\demo.exe` | 递归创建目录、条件切换目录、从当前目录执行程序。 | 注意 `demo.cpp` 需保留断言（勿定义 `NDEBUG`）。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <typeinfo>
struct Event {
    virtual ~Event() = default;
};
struct Trade : Event {
    int quantity = 7;
};
struct Cancel : Event {};
int volume(const Event &e) {
    // 教学约定合法数量非负，负一表示事件种类不匹配。
    if (auto t = dynamic_cast<const Trade *>(&e))
        return t->quantity;
    return -1;
}
int main() {
    // 先给真实交易，再给撤单，让类型检查的两个分支都执行。
    Trade t;
    Cancel c;
    const Event &e = t;
    assert(typeid(e) == typeid(Trade));
    assert(volume(t) == 7 && volume(c) == -1);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 移除限定和改变解释方式有什么危险

const_cast 可以改变某条访问路径的 cv 限定，却不能让一个本来就声明为 const 的对象合法变成可写。reinterpret_cast 允许规定范围内的底层转换，并不建立一个新对象的寿命，也不会自动满足对齐和类型访问要求。想把某个浮点值的机器表示复制到同宽整数，可以在条件满足时使用 std::bit_cast。那得到的仍是本机表示，通信协议还需处理宽度和字节序。

### 为什么类型判断分支越来越多

若每种事件都要回答同一个问题，例如如何生成摘要，把该动作放到虚接口可以避免调用者不断认识新类型。若是一个只对成交事件感兴趣的可选分析器，动态转换失败本来就是正常结果，用指针形式容易表达。先判断失败是常规情况还是违反接口约定。

### 四种具名转换分别要求什么证据

| 工具 | 合适的问题 | 仍要证明 |
| --- | --- | --- |
| static_cast | 执行已知类型关系或数值转换 | 范围、方向及实际对象关系 |
| dynamic_cast | 在多态层次中检查具体对象关系 | 处理空指针或异常分支 |
| const_cast | 调整访问路径的限定 | 写入时原对象不能真正为 const |
| reinterpret_cast | 低层表示或地址相关转换 | 对齐、寿命与该类型的访问权限 |

## 用同一条规则解释更多情况

先尝试回答“能否靠对象的第一个机器字判断类型？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P024

对同一个基类引用分别查询静态声明与实际对象。再改为按值传入，查清类型信息在哪一步发生变化。

> [!example]- 动态类型识别 · RTTI
> C++20 · 已编译运行
>
> **机制与边界**
>
> 多态基类引用 b 指向派生对象时 typeid(b) 可得到实际类型。比较 type_info 本身，避免依赖 name() 的显示格式。去掉所有虚函数再观察静态类型结果。
>
> 指针表达式本身给出静态指针类型。多态对象的泛左值可触发动态类型查询。对空指针的特定多态解引用表达式使用 typeid 会抛 bad_typeid。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["派生对象"]
>     N0 --> N1["多态引用"]
>     N1 --> N2["typeid取实际类型"]
>     N2 --> N3["匹配成功"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <typeinfo>
>
> // 指针表达式本身给出静态指针类型。
> struct Base {
>     virtual ~Base() = default;
> };
> struct Leaf : Base {};
>
> int main() {
>     // 分别检查指针表达式与解引用表达式，注意查询的层次不同。
>     Leaf obj;
>     Base *p = &obj;
>
>     // 预期结果　指针识别为 Base 指针，对象识别为 Leaf
>     assert(typeid(p) == typeid(Base *));
>
>     assert(typeid(*p) == typeid(Leaf));
> }
> ```
>
> **预期结果**　指针识别为 Base 指针，对象识别为 Leaf。
>
> **面试自测**
>
> **typeid(p) 和 typeid(*p) 有何区别？**
>
> > [!answer]- 展开参考回答
> > 指针表达式本身给出静态指针类型。结合程序说明时，分别检查指针表达式与解引用表达式，注意查询的层次不同。
>
> **实战练习**
>
> 捕获空指针查询异常，再改为非多态类对照。
>
> > [!tip]- 验收思路与错误定位
> > 令空的多态基类指针 p 参与 typeid(*p)，捕获 bad_typeid。普通的 *p 读写仍非法，不要把这个特殊规则套到其他表达式。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P055

把超范围数量送入窄类型前先比较边界。解释为什么先转换再比较可能丢掉判错证据。

> [!example]- 转换前的范围证明 · Type Casting
> C++20 · 已编译运行
>
> **机制与边界**
>
> 先写明目标是数值转换、沿类层次转换、调整 cv 限定还是底层表示。每次显式转换都应写出前置条件，C 风格转换会掩盖具体路径。
>
> 显式写出目标类型能表达意图，但不会自动检查业务范围。收窄到无符号类型可能把越界输入映射到合法小值，所以必须在源类型上完成范围检查。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["输入整数"]
>     N0 --> N1["范围证明"]
>     N1 --> N2["显式收窄"]
>     N2 --> N3["字节值"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <cstdint>
> #include <optional>
>
> // 显式写出目标类型能表达意图，但不会自动检查业务范围。
> std::optional<std::uint8_t> byte(int x) {
>     if (x < 0 or x > 255)
>         return {};
>     return static_cast<std::uint8_t>(x);
> }
>
> int main() {
>     // 先在宽类型中比较范围，再缩窄，才能区分 0 和越界输入 256。
>     // 预期结果　255 通过，256 与负一均拒绝
>     assert(byte(255) == 255);
>
>     assert(!byte(256) && !byte(-1));
> }
> ```
>
> **预期结果**　255 通过，256 与负一均拒绝。
>
> **面试自测**
>
> **显式转换消除了哪些风险？**
>
> > [!answer]- 展开参考回答
> > 显式写出目标类型能表达意图，但不会自动检查业务范围。结合程序说明时，先在宽类型中比较范围，再缩窄，才能区分 0 和越界输入 256。
>
> **实战练习**
>
> 增加 -1、0、255、256 四组测试，要求只接受中间两项。
>
> > [!tip]- 验收思路与错误定位
> > 把检查次序故意改成先窄化再比较，输入 256 会先变成 0，之后的比较再也看不到原始越界值。测试要同时断言拒绝状态和正常零值。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P056

分别输入正、负小数，观察截去小数部分的方向，再单独排除转换后无法表示的输入。

> [!example]- 显式数值转换 · static_cast
> C++20 · 已编译运行
>
> **机制与边界**
>
> 先转再除，static_cast&lt;double>(3)/2 得 1.5，除后再转得到 1.0。向下转型时不会替你验证对象实际类型。
>
> 各个子表达式按自身操作数确定结果类型。整数除法先丢弃小数，再转换为浮点时只能表示已经得到的整数。分母为零要在运算前处理。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["整数3除2"]
>     N0 --> N1["整数商1"]
>     N1 --> N2["转double仍为1；先转"]
>     N2 --> N3["1.5"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> int main() {
>     // 两个商使用同一组数据，只改变浮点转换发生的位置。
>     int n = 3, d = 2;
>     double a = static_cast<double>(n / d);
>
>     double b = static_cast<double>(n) / d;
>
>     // 预期结果　先除得 1，先转得 1.5
>     assert(a == 1.0 && b == 1.5);
> }
> ```
>
> **预期结果**　先除得 1，先转得 1.5。
>
> **面试自测**
>
> **为什么最后转换救不回精度？**
>
> > [!answer]- 展开参考回答
> > 各个子表达式按自身操作数确定结果类型。结合程序说明时，两个商使用同一组数据，只改变浮点转换发生的位置。
>
> **实战练习**
>
> 写安全平均值函数，空输入返回空，输入 1、2 返回 1.5。
>
> > [!tip]- 验收思路与错误定位
> > 总和使用较宽类型时仍需明确上界。准备一组奇数和的输入来揭露过早整除，再用空输入检查没有尝试除以零。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P057

对可写对象的只读别名和真正定义为 const 的对象分别推导。去掉限定能否写入取决于原对象。

> [!example]- 只读限定的边界 · const_cast
> C++20 · 已编译运行
>
> **机制与边界**
>
> 若原对象为 int，只是通过 const int& 观察，移除限定后可改原对象。原对象本身是 const int 时写入会触发未定义行为。
>
> 引用只承诺经此路径的访问限制。移除限定不会改变底层对象本身的属性。若原对象声明为 const，写入仍是未定义行为。对接旧接口要确认它是否真的写入。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["可写对象"]
>     N0 --> N1["只读引用"]
>     N1 --> N2["移除观察限定"]
>     N2 --> N3["写回成功"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> int main() {
>     // 原始对象确实可写，这是下面这次去限定写入合法的关键前提。
>     int value = 2;
>     const int &view = value;
>
>     int &writable = const_cast<int &>(view);
>     writable = 5;
>
>     // 预期结果　通过合法别名把原值改成 5
>     assert(value == 5);
> }
> ```
>
> **预期结果**　通过合法别名把原值改成 5。
>
> **面试自测**
>
> **仅凭 const 引用能判断原对象可写吗？**
>
> > [!answer]- 展开参考回答
> > 引用只承诺经此路径的访问限制。结合程序说明时，原始对象确实可写，这是下面这次去限定写入合法的关键前提。
>
> **实战练习**
>
> 用两个读写重载替代转换，验证 const 实例只能调用只读版本。
>
> > [!tip]- 验收思路与错误定位
> > 若旧接口只是签名缺少 const，最稳妥的迁移测试是在可写副本上调用并比较前后内容。一次未观察到写入不能证明它对所有参数都保持只读。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P058

把查询改成指针和引用两种形式，比较失败时的控制流。指出哪条分支需要捕获异常。

> [!example]- 运行时受检转换 · dynamic_cast
> C++20 · 已编译运行
>
> **机制与边界**
>
> 对多态对象做受检查的向下或横向转换。失败的指针版本返回空，引用版本抛 bad_cast。用同一基类的两个派生对象分别测试成功和失败。
>
> 合法引用没有空结果可表示。需要正常处理不匹配时用指针版本；不匹配违反约定时可以用引用版本，并在适当边界处理 bad_cast。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["基类指针"]
>     N0 --> N1["运行时检查"]
>     N1 --> N2["正确分支返回地址"]
>     N2 --> N3["错误分支为空"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <typeinfo>
>
> // 合法引用没有空结果可表示。
> struct B {
>     virtual ~B() = default;
> };
> struct D : B {};
> D *as_d(B &b) {
>     return dynamic_cast<D *>(&b);
> }
>
> int main() {
>     // 指针形式适合正常不匹配，引用形式使用异常表达失败。
>     D d;
>     B b;
>     // 预期结果　错误指针为空，错误引用抛异常
>     assert(as_d(d) == &d && !as_d(b));
>
>     bool caught = false;
>     try {
>         (void)dynamic_cast<D &>(b);
>     } catch (const std::bad_cast &) {
>         caught = true;
>     }
>
>     assert(caught);
> }
> ```
>
> **预期结果**　错误指针为空，错误引用抛异常。
>
> **面试自测**
>
> **引用转换失败为什么要抛出异常？**
>
> > [!answer]- 展开参考回答
> > 合法引用没有空结果可表示。结合程序说明时，指针形式适合正常不匹配，引用形式使用异常表达失败。
>
> **实战练习**
>
> 加入兄弟类型并同时测试横向转换与向下转换。
>
> > [!tip]- 验收思路与错误定位
> > 横向转换需要同一完整对象内有目标所需的可访问子对象。分别传入单一读端和同时具备读写能力的设备，只有后者应当转换成功。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P059

把地址转成别的指针再转回，分开讨论能否还原地址与能否用新类型读取内容。

> [!example]- 指针重解释与还原 · reinterpret_cast
> C++20 · 已编译运行
>
> **机制与边界**
>
> 改变指针解释方式不会创建目标类型对象。将浮点位模式读成等宽整数，C++20 可在尺寸相同且类型可平凡复制时用 bit_cast，另行处理字节序。
>
> 对齐、对象寿命和允许访问的类型是独立约束。此处只来回转换并通过恢复后的指针读取。需要复制表示时使用 memcpy 或满足前提的 bit_cast，不能依赖任意类型别名。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["数值对象"]
>     N0 --> N1["保留地址转换"]
>     N1 --> N2["转换回原类型"]
>     N2 --> N3["原值不变"]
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
> int main() {
>     // 转换后先还原原指针类型，整个过程不通过无关类型读取对象。
>     int value = 42;
>     auto raw = reinterpret_cast<std::byte *>(&value);
>
>     auto back = reinterpret_cast<int *>(raw);
>
>     // 预期结果　往返后地址一致，读到 42
>     assert(back == &value && *back == 42);
> }
> ```
>
> **预期结果**　往返后地址一致，读到 42。
>
> **面试自测**
>
> **为什么地址相同不代表可以按新类型读取？**
>
> > [!answer]- 展开参考回答
> > 对齐、对象寿命和允许访问的类型是独立约束。结合程序说明时，转换后先还原原指针类型，整个过程不通过无关类型读取对象。
>
> **实战练习**
>
> 改用 memcpy 复制到字节数组，再复制回同类型对象，验证数值相同。
>
> > [!tip]- 验收思路与错误定位
> > 选择可平凡复制的 int，并把恰好 sizeof(int) 个字节复制到临时数组后再恢复到 int。这个往返只测试本机对象表示，不能推导出跨平台线格式。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

## 合上代码做一次复盘

**面试问题**　能否靠对象的第一个机器字判断类型？

> [!tip]- 回答与理由
> 对象内部是否有表指针、地址位于什么偏移、不同模块中的表示如何，都不应成为业务类型识别条件。使用标准提供的类型查询和接口。还要确认构建环境没有禁用所需 RTTI 功能，跨模块边界需使用兼容配置。

**独立练习**　建立成交、撤单两个派生类。先用指针形式过滤，再用引用形式写一条必须为成交的入口。为两种失败路径分别收集证据，避免直接解引用错误结果。。

> [!success]- 验收与解法
> 过滤器传入撤单应返回空结果，严格入口应在边界捕获 bad_cast。再准备一个数量为零的成交事件，证明真实的零不能和转换失败混用。需要额外返回状态或可选结果。

**下一步**　[CPP-24 存储分配和对象构造分开看](<../04_智能指针与现代内存模型/CPP-24_new_delete_placement_new与malloc区别.md>)。下一课要解决的问题是如何区分 new 表达式、分配函数、原位构造与匹配释放。

## 第二遍精读与对照实验

建议读完[CPP-37 缺失、失败与一次完整提交](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-37_现代错误处理异常安全optional与variant.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

### 3.0 准备本地实验目录

**步骤 1：创建并进入实验目录**
这一步干什么：建立 `~/cs-lab/cpp-23` 实验目录并切换进去，分别完成 3 个独立验证实验。

```bash
mkdir -p ~/cs-lab/cpp-23 && cd ~/cs-lab/cpp-23
```

- 参数解释：`mkdir -p` 递归创建目录且已存在时不报错；`&& cd` 成功后切入目录。
- 预期结果：当前路径变为 `~/cs-lab/cpp-23`。

---

### 实验 1：`dynamic_cast` 安全验身与 `-fno-rtti` 边界测试

这一实验干什么：分别验证 `dynamic_cast` 指针版返回 `nullptr`、引用版抛出 `std::bad_cast`，并对比关闭 RTTI（`-fno-rtti`）后的编译行为。

在当前目录新建 `exp1_dynamic_cast.cpp`：

```cpp
// 文件名：exp1_dynamic_cast.cpp
#include <iostream>
#include <memory>
#include <typeinfo>

struct Base {
    virtual ~Base() = default; // 必须有虚函数才能生成 vtable 与 vtable[-1] RTTI
};

struct Dog : Base {
    void bark() const { std::cout << "[Dog] Woof!\n"; }
};

struct Cat : Base {
    void meow() const { std::cout << "[Cat] Meow!\n"; }
};

int main() {
    std::unique_ptr<Base> pet = std::make_unique<Dog>();

    // 1. 指针版 dynamic_cast + C++17 if 初始化语句
    if (auto* d = dynamic_cast<Dog*>(pet.get())) {
        d->bark();
    }
    if (auto* c = dynamic_cast<Cat*>(pet.get())) {
        c->meow();
    } else {
        std::cout << "Cat* cast returned nullptr safely\n";
    }

    // 2. 引用版 dynamic_cast：不存在“空引用”，失败必抛 std::bad_cast
    try {
        [[maybe_unused]] auto& c_ref = dynamic_cast<Cat&>(*pet);
    } catch (const std::bad_cast& e) {
        std::cout << "Cat& cast threw: " << e.what() << "\n";
    }
    return 0;
}
```

**步骤 1：默认开启 RTTI 编译实验 1**
这一步干什么：正常编译 `exp1_dynamic_cast.cpp`（GCC 默认开启 RTTI）。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_dynamic_cast.cpp -o exp1
```

- 参数解释：`-std=c++20` 启用 C++20；`-O2` 开启优化；`-Wall -Wextra` 开启警告；`-o exp1` 指定输出程序名。
- 预期结果：编译成功无警告。

**步骤 2：运行实验 1**
这一步干什么：执行 `./exp1` 观察指针判空与异常捕获输出。

```bash
./exp1
```

- 预期输出：
```text
[Dog] Woof!
Cat* cast returned nullptr safely
Cat& cast threw: std::bad_cast
```

**步骤 3：加 `-fno-rtti` 参数重编，验证 RTTI 边界**
这一步干什么：模拟嵌入式或游戏引擎禁用 RTTI 的编译选项，观察编译器报错。

```bash
g++ -std=c++20 -fno-rtti exp1_dynamic_cast.cpp -o exp1_nortti
```

- 参数解释：
  - `-fno-rtti`：禁止编译器为多态类生成 `type_info` 元数据（`vtable[-1]` 置空），并禁用运行期类型识别操作。
- 预期输出（报错核心片段）：
```text
error: 'dynamic_cast' not permitted with '-fno-rtti'
```
- 输出解读：`dynamic_cast` 向下转型强依赖 RTTI 表，关掉 `-fno-rtti` 会立刻被编译器拒绝，而普通虚函数调用依然正常工作。

---

### 实验 2：多重继承下 `static_cast` 与 `reinterpret_cast` 指针偏移实测

这一实验干什么：用最直观的地址打印，验证 `static_cast` 如何自动修正多重继承偏移，而 `reinterpret_cast` 如何原址强贴导致读错成员！

在当前目录新建 `exp2_multi_inherit_cast.cpp`：

```cpp
// 文件名：exp2_multi_inherit_cast.cpp
#include <cstdint>
#include <iostream>

struct A { std::int64_t a = 111; };
struct B { std::int64_t b = 222; };
struct C : A, B {}; // 内存布局：[0x00: A::a (8B)] [0x08: B::b (8B)]

int main() {
    C obj;
    C* pc = &obj;

    B* p_static = static_cast<B*>(pc);           // ✅ 编译器自动加偏移 +8 字节
    B* p_reinterp = reinterpret_cast<B*>(pc);    // ❌ 强行原址贴标签，地址未挪动！

    std::cout << "pc         = " << pc << "\n";
    std::cout << "p_static   = " << p_static   << " -> b = " << p_static->b << "\n";
    std::cout << "p_reinterp = " << p_reinterp << " -> b = " << p_reinterp->b << " (WRONG! read A::a)\n";
    return 0;
}
```

**步骤 1：编译实验 2**
这一步干什么：编译多重继承偏移测试程序。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_multi_inherit_cast.cpp -o exp2
```

- 参数解释：同实验 1，`-o exp2` 指定生成可执行文件 `exp2`。
- 预期结果：编译通过，注意 `reinterpret_cast` 甚至不会报任何警告！

**步骤 2：运行实验 2**
这一步干什么：执行 `./exp2` 对比两个指针地址及读出的成员值。

```bash
./exp2
```

- 预期输出（具体栈地址每次不同，但 `p_static` 恒比 `pc` 多 `0x8` 字节）：
```text
pc         = 0x7ffc8a1b2c40
p_static   = 0x7ffc8a1b2c48 -> b = 222
p_reinterp = 0x7ffc8a1b2c40 -> b = 111 (WRONG! read A::a)
```
- 输出解读：`p_static` 的地址精确加了 `8` 字节（`...40 -> ...48`），读出了正确的 `222`；而 `p_reinterp` 地址停在 `...40`，把 `A::a` 的 `111` 当成了 `B::b` 读出来！这就是为什么 C 风格强转一旦意外退化会造成极难排查的隐蔽内存错乱。

---

### 实验 3：C++20 `std::bit_cast` 与 `const_cast` 合法用法

这一实验干什么：演示如何用 `std::bit_cast` 安全读取 IEEE-754 浮点数二进制位，以及用 `const_cast` 合法剥离非 `const` 对象的临时只读视图，同时用 `-Wold-style-cast` 拦截 C 风格强转。

在当前目录新建 `exp3_bit_and_const_cast.cpp`：

```cpp
// 文件名：exp3_bit_and_const_cast.cpp
#include <bit>
#include <cstdint>
#include <iomanip>
#include <iostream>

// 模拟只接收非 const 指针的老旧 C 接口（实际只读不写或修改传入的可变缓冲）
void legacy_c_api(int* p) {
    *p += 50;
}

int main() {
    // 1. C++20 std::bit_cast 读取 IEEE 754 单精度浮点数比特模式
    float f = -2.5f; // -1.01 * 2^1 -> 符号位1, 阶码128(0x80), 尾数010... -> 0xc0200000
    auto bits = std::bit_cast<std::uint32_t>(f);
    std::cout << "float(-2.5f) hex = 0x" << std::hex << std::setw(8)
              << std::setfill('0') << bits << std::dec << "\n";

    // 2. const_cast 唯一合法场景：底层原对象本身非常量，仅剥离外层 const 视图
    int real_val = 100;
    const int* ro_ptr = &real_val;
    legacy_c_api(const_cast<int*>(ro_ptr));
    std::cout << "real_val after legacy_c_api = " << real_val << "\n";

    // 3. reinterpret_cast 核心合法用途：指针转为 uintptr_t 打印或对齐计算
    auto addr_num = reinterpret_cast<std::uintptr_t>(&real_val);
    std::cout << "address aligned to 4? " << ((addr_num % 4) == 0) << "\n";
    return 0;
}
```

**步骤 1：带上 `-Wold-style-cast` 编译实验 3**
这一步干什么：加上老式强转警告标志编译，确保代码中不存在任何漏网的 C 风格强转。

```bash
g++ -std=c++20 -O2 -Wall -Wextra -Wold-style-cast exp3_bit_and_const_cast.cpp -o exp3
```

- 参数解释：
  - `-Wold-style-cast`：只要代码中出现 `(int)x` 这类 C 风格强转就立即发出警告（工程上常配合 `-Werror` 直接禁止）。
- 预期结果：编译零警告通过。

**步骤 2：运行实验 3**
这一步干什么：执行 `./exp3` 查看浮点位模式与 `const_cast` 合法修改效果。

```bash
./exp3
```

- 预期输出：
```text
float(-2.5f) hex = 0xc0200000
real_val after legacy_c_api = 150
address aligned to 4? 1
```
- 输出解读：`std::bit_cast` 精准还原了 `-2.5f` 的 IEEE-754 编码 `0xc0200000`，且没有任何严格别名未定义行为；`real_val` 本身非 `const`，经 `const_cast` 传给 C 接口后安全变成 `150`。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能清楚说明四种具名转换各自解决的问题，以及多重继承下 `static_cast` 与 `reinterpret_cast` 的地址差异
- [ ] 已在本地独立跑通 `exp1`、`exp2`、`exp3`，实测了 `-fno-rtti` 报错、偏移差与 `std::bit_cast`
- [ ] 在个人项目中启用 `-Wold-style-cast`，彻底告别 `(T)x` 和指针双关违规写法

## 规则依据

[C++20 工作草案 N4861 · expr.dynamic.cast](https://github.com/cplusplus/draft/blob/n4861/source/expressions.tex#L3382)　核对要点为运行时转换失败的指针和引用结果。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-22_纯虚接口类与对象切片内存截断防御]]
- **下一课**　[[CPP-24_new_delete_placement_new与malloc区别]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

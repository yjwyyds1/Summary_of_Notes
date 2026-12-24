---
id: CPP-31
title: 万能引用、引用折叠与 std::forward 完美转发
aliases:
  - CPP-31
  - 万能引用
  - 转发引用
  - 引用折叠
  - 完美转发
  - std::forward
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "Effective Modern C++ Item 23, Item 24, Item 28, Item 30"
  - "C++ Templates: The Complete Guide (2nd Ed.) Ch.6, Ch.15"
  - "ISO/IEC 14882:2020 (C++20) [dcl.ref], [temp.deduct.call]"
prerequisites:
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - forwarding-reference
  - reference-collapsing
  - perfect-forwarding
  - move-semantics
---

# CPP-31　把调用者的左右值语义传到下一层

第 31 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-32](<CPP-32_变参模板折叠表达式与if_constexpr.md>)

**学完要能做到**　逐步推导 T、形参类型和具名表达式类型，正确使用 forward。

**先修**　[CPP-18 std::move 到底改变了什么](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>) · [CPP-30 让类型和长度成为编译期参数](<CPP-30_类模板特化偏特化与非类型模板参数.md>)

## 先解决一个问题

直接调用处理函数时，变量进入只读观察路径，临时字符串进入消费路径。加了一层记录日志的模板后，两个调用竟都走了观察路径。再把所有参数一律 move，调用者原本想保留的变量也可能被消耗。我们需要保留的是调用者给出的选择，而不是包装器自己偏好的选择。

### 先识别真正的转发引用

在 `template<class T>` 中，若参数是对本次调用中推导的无 cv 限定类型 T 的 T&&，它可以触发转发引用规则。传入字符串左值时，T 推导为 std::string&。传入临时字符串时，T 推导为 std::string。若已经写死参数类型 std::string&&，它是普通右值引用。若写 const T&&，额外的 const 也使它不适用这种左值推导规则。类模板已经确定的类型参数同样不能仅凭两个与号认定。

### 把四种引用折叠手算一遍

当别名或推导让引用再遇引用，左值引用和左值引用、左值引用和右值引用、右值引用和左值引用都折叠为左值引用，只有右值引用与右值引用折叠成右值引用。把刚才的字符串左值代入，参数相当于 string& 再加 &&，结果仍是 string&。具名参数 x 在函数体里作为表达式又总是左值，所以直接调用 consume(x) 会丢掉调用者原本提供的右值信息。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["左值或右值"] --> N1["推导 T"] --> N2["引用折叠"] --> N3["forward 恢复调用语义"]
```

| 传入表达式 | T 与折叠后的参数 | forward 后的选择 |
| --- | --- | --- |
| 可写变量 s | T 为 string 左引用 | 左值路径 |
| 只读变量 cs | T 为只读 string 左引用 | 只读路径 |
| 临时字符串 | T 为 string | 右值路径 |
| move 包裹的可写变量 | T 为 string | 允许消费 |

### 对照代码读懂每一步

先把 receive 的两个重载单独拿出来。直接传 s 选常引用，传临时量选右值引用。再引入 relay。若只把具名 x 传下去，四次都会按左值处理。若一律 move，原本的普通左值也会被当成可消耗对象。分别替换这两处并预测哪条断言先失败。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 完美转发接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::forward<T>(arg)` | `<utility>`（C++11） | 条件性转发：根据显式传入的模板参数 `T`（`U&` 或 `U`）按 `static_cast<T&&>(arg)` 还原实参原有的左值/右值值类别；共有左值与右值两个重载。 | **必须显式指定 `<T>`**；具名右值引用形参 `x` 在函数体内本身是左值；右值重载用 `static_assert` 阻止把右值错误转发为左值引用。 |
| `std::move(x)` | `<utility>`（C++11） | 无条件转为右值引用（允许移动/消费）。 | 在转发引用模板里误写 `std::move(arg)` 会把外部仍在使用的左值**强行掏空**；`std::move` 只用于确知不再使用的对象。 |
| `std::remove_reference_t<T>` | `<type_traits>`（C++14） | 剥离 `T` 的引用修饰（左值/右值引用均去掉），常用于阻止 `std::forward` 的参数参与自动推导（非推导上下文）。 | C++11 需写 `typename std::remove_reference<T>::type`；本课手写 `my_forward` 用它还原标准签名。 |
| `std::is_lvalue_reference_v<T>` | `<type_traits>`（**C++17**） | 编译期布尔变量模板，判定 `T` 是否为左值引用（C++11 为 `::value`）。 | C++20 防止万能引用构造函数劫持拷贝构造常搭配 `std::remove_cvref_t<T>`（**C++20**）与 `std::same_as`。 |
| `std::string` / `std::cout` / `assert` | `<string>` / `<iostream>` / `<cassert>` | 载荷字符串、观察命中哪个重载分支的输出流、运行期断言。 | `decltype(x)` 查声明类型，而 `decltype((x))` 查表达式值类别（具名变量通常为左值引用）。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准；本课所有实验代码在 `-std=c++17` 下同样可编译（`std::is_lvalue_reference_v` 需 C++17+）。 | 若按学习记录加入 `requires (!std::same_as<std::remove_cvref_t<T>, Self>)`，则必须使用 **C++20**。 |
| `-O2` / `-Wall -Wextra` / `-o <file>` | 二级优化、全面警告、指定输出可执行文件名。 | 完美转发仅依赖引用折叠与模板参数推导，无运行期性能开销。 |
| `mkdir -p` / `cd` / `./` | 递归创建实验目录、进入目录、从当前目录执行二进制文件。 | 同一参数包/转发引用不要连续 `std::forward` 给两个消费型函数（首次可能已掏空源对象）。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <string>
#include <utility>
int receive(const std::string &) {
    return 1;
}
int receive(std::string &&) {
    return 2;
}
template <class T> int relay(T &&x) {
    // x 有名字，只能靠推导得到的 T 恢复外部选择。
    return receive(std::forward<T>(x));
}
int main() {
    // 对照普通左值、只读左值、临时对象和显式转换的右值。
    std::string s = "A";
    const std::string c = "B";
    assert(relay(s) == 1 && relay(c) == 1);
    assert(relay(std::string("C")) == 2 && relay(std::move(s)) == 2);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### forward 怎样还原调用意图

在本例中可以把 std::forward<T>(x) 理解成按 T&& 所给出的目标引用形式再次转型。把 T 显式传给 forward 很重要，因为 x 在包装器内部已经有名字，仅凭它当前的表达式无法倒推出外部值类别。forward 不解决所有寿命问题，它也不自动转移资源。若下一层保存引用，仍需要证明真正对象活到使用结束。

### 为什么不能把同一个参数完美转发两次给消费者

第一次调用若确实接管了资源，第二次看到的源状态可能已经改变。即使两个表达式都完美保留了右值类别，业务上也无法得到两份相同内容。可以先只读记录必要字段，再把最后一次使用留给消费端；确实需要两份时要明确复制成本。

### 对 relay 的参数做四次替换

| 传入表达式 | 推导得到的 T | 折叠后的形参 |
| --- | --- | --- |
| s | string& | string& |
| 只读变量 c | const string& | const string& |
| 临时字符串 | string | string&& |
| move(s) | string | string&& |

## 合上代码做一次复盘

**面试问题**　模板参数 T 和 decltype((x)) 为何可能不同？

> [!tip]- 回答与理由
> T 记录本次推导结果，decltype((x)) 则询问函数体中具名表达式 x 的值类别。即便参数声明类型是右值引用，后者仍通常得到左值引用。用三个静态断言分别检查 T、decltype(x) 与 decltype((x))，能把三层问题区分开。

**独立练习**　给包装器增加只读日志函数，记录字符串长度后再转发给最终处理器。依次测试左值、只读左值、临时量和显式 move。。

> [!success]- 验收与解法
> 日志函数接收 const 引用并在最终消费前调用。前三种结果类型按表核对。不要使用源对象为空来证明选择了右值分支，本例右值分支只报告编号，甚至没有移动操作。把 forward 删除，至少一项测试必须失败。

**下一步**　[CPP-32 用参数包一次处理多种字段](<CPP-32_变参模板折叠表达式与if_constexpr.md>)。下一课要解决的问题是如何从零个、一个到多个参数手推展开，分清结合方向和执行顺序。

## 第二遍精读与对照实验

建议读完[CPP-36 把一条筛选规则装进闭包](<CPP-36_Lambda闭包匿名类与std_function成本.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

### 3.1 环境准备（单条命令拆解）

#### 步骤 1：创建本课实验目录
```bash
mkdir -p ~/cs-lab/cpp-31
```
- `mkdir`：创建目录；`-p`：自动补建缺失父目录，已存在不报错；`~/cs-lab/cpp-31`：目标路径。
- **预期输出**：无报错输出（退出码 `0`）。

#### 步骤 2：进入实验目录
```bash
cd ~/cs-lab/cpp-31
```
- `cd`：切换当前工作目录至 `~/cs-lab/cpp-31`。
- **预期输出**：终端路径切换为 `~/cs-lab/cpp-31`。

### 3.2 实验 1：验证“具名右值引用也是左值”的丢失陷阱

将以下代码保存为 `exp1_lvalue_trap.cpp`，验证中继函数里直接写 `sink(arg)` 时右值身份会如何丢失。

```cpp
#include <iostream>
#include <string>

void sink(std::string& s)       { std::cout << "[sink] Non-const Lvalue: " << s << "\n"; }
void sink(const std::string& s) { std::cout << "[sink] Const Lvalue    : " << s << "\n"; }
void sink(std::string&& s)      { std::cout << "[sink] Rvalue (steal!) : " << s << "\n"; }

template <typename T>
void bad_relay(T&& arg) {
    sink(arg); // 陷阱：arg 有了名字就是左值，丢失右值属性！
}

int main() {
    std::string lval = "hello";
    bad_relay(lval);                // 左值 -> Non-const Lvalue
    bad_relay(std::string("temp")); // 右值 -> 依然误入 Non-const Lvalue！
    return 0;
}
```

#### 步骤 1：编译实验 1 源码
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_lvalue_trap.cpp -o exp1_lvalue_trap
```
- `g++`：GCC 编译器；`-std=c++20`：C++20 标准；`-O2`：二级优化；`-Wall -Wextra`：开启全面警告；`-o exp1_lvalue_trap`：指定输出文件名。
- **预期输出**：编译成功，生成 `exp1_lvalue_trap`。

#### 步骤 2：运行实验 1 程序
```bash
./exp1_lvalue_trap
```
- `./exp1_lvalue_trap`：运行当前目录下的实验 1 程序。
- **预期输出与字段解读**：
```text
[sink] Non-const Lvalue: hello
[sink] Non-const Lvalue: temp
```
- 第 2 行本应命中 `Rvalue (steal!)`，却印出了 `Non-const Lvalue`，直接证明具名参数 `arg` 在函数内部已退化成左值。

---

### 3.3 实验 2：手写 `my_forward` 实现无损三路完美转发

新建 `exp2_my_forward.cpp`，自己实现一个 `my_forward`（含左值/右值两版重载），观察 `relay` 如何无损区分非 `const` 左值、`const` 左值和临时右值。

```cpp
#include <iostream>
#include <string>
#include <type_traits>
#include <utility>

struct Payload {
    std::string data;
    explicit Payload(std::string s) : data(std::move(s)) {}
    Payload(const Payload& o) : data(o.data) { std::cout << "  [Copy Ctor]\n"; }
    Payload(Payload&& o) noexcept : data(std::move(o.data)) { std::cout << "  [Move Ctor]\n"; }
};

void sink(Payload& p)       { p.data += "_mut"; std::cout << "sink(Payload&)       -> " << p.data << "\n"; }
void sink(const Payload& p) { std::cout << "sink(const Payload&) -> " << p.data << "\n"; }
void sink(Payload&& p)      { Payload stolen(std::move(p)); std::cout << "sink(Payload&&)      -> " << stolen.data << "\n"; }

template <typename T>
constexpr T&& my_forward(std::remove_reference_t<T>& t) noexcept {
    return static_cast<T&&>(t); // T=U& 折叠为 U&（左值）；T=U 变为 U&&（亡值）
}

template <typename T>
void relay(T&& arg) {
    sink(my_forward<T>(arg)); // 借助 T 里的记忆，把值类别原样还给 sink
}

int main() {
    Payload p("alpha");
    const Payload cp("beta");

    relay(p);                 // T = Payload&       -> 修改原对象 p
    relay(cp);                // T = const Payload& -> 保留 const 属性
    relay(Payload("gamma"));  // T = Payload        -> 触发 Move Ctor!
    return 0;
}
```

#### 步骤 1：编译实验 2 源码
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_my_forward.cpp -o exp2_my_forward
```
- 各参数含义同实验 1，输出可执行文件 `exp2_my_forward`。
- **预期输出**：无错误无警告，生成 `exp2_my_forward`。

#### 步骤 2：运行实验 2 程序
```bash
./exp2_my_forward
```
- `./exp2_my_forward`：运行当前目录下的 `exp2_my_forward`。
- **预期输出与字段解读**：
```text
sink(Payload&)       -> alpha_mut
sink(const Payload&) -> beta
  [Move Ctor]
sink(Payload&&)      -> gamma
```
- 第 1 行成功修改外部左值 `p`；第 2 行保留了 `const` 属性；第 3~4 行面对临时右值触发 `[Move Ctor]` 实现零深拷贝。
- **改一行验证误用 `std::move` 的灾难**：把第 24 行 `my_forward<T>(arg)` 错改成 `std::move(arg)` 后重编运行，连 `relay(p)` 都会触发 `[Move Ctor]` 命中 `sink(Payload&&)`，偷偷掏空外部还在使用的左值 `p`。

### 3.4 实验 3：多参数 `PairBox` 独立转发与右值防呆检查

新建 `exp3_pair_box.cpp`，演示多参数各自独立推导以及 `forward` 第二重载的 `static_assert` 防呆保护。

```cpp
#include <iostream>
#include <string>
#include <type_traits>
#include <utility>

struct Item {
    std::string s;
    explicit Item(std::string v) : s(std::move(v)) {}
    Item(const Item& o) : s(o.s) { std::cout << "  [Item Copy]\n"; }
    Item(Item&& o) noexcept : s(std::move(o.s)) { std::cout << "  [Item Move]\n"; }
};

template <typename T>
constexpr T&& my_forward(std::remove_reference_t<T>&& t) noexcept {
    static_assert(!std::is_lvalue_reference_v<T>, "Cannot forward rvalue as lvalue!");
    return static_cast<T&&>(t);
}

struct PairBox {
    Item first, second;
    template <typename T1, typename T2>
    PairBox(T1&& a, T2&& b)
        : first(std::forward<T1>(a)), second(std::forward<T2>(b)) {}
};

int main() {
    Item x("left");
    std::cout << "Constructing PairBox(x, Item(\"right\")):\n";
    PairBox box(x, Item("right")); // a 走拷贝，b 走移动
    return 0;
}
```

#### 步骤 1：编译实验 3 源码
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_pair_box.cpp -o exp3_pair_box
```
- 各参数含义同前，输出可执行文件 `exp3_pair_box`。
- **预期输出**：编译成功，生成 `exp3_pair_box`。

#### 步骤 2：运行实验 3 程序
```bash
./exp3_pair_box
```
- `./exp3_pair_box`：运行当前目录下的 `exp3_pair_box`。
- **预期输出与字段解读**：
```text
Constructing PairBox(x, Item("right")):
  [Item Copy]
  [Item Move]
```
- 同一次调用里，`x`（左值）自动走 `[Item Copy]` 保护原变量，`Item("right")`（右值）独立走 `[Item Move]`。若在 `main` 末尾追加 `my_forward<Item&>(Item("oops"));`，会立刻触发 `static_assert` 编译拦截。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能不查笔记写出 4 条引用折叠规则，并口算出传入 `lval`、`const lval`、`rval` 时 `T` 的推导结果。
- [ ] 已逐个编译运行 `exp1_lvalue_trap.cpp`、`exp2_my_forward.cpp`、`exp3_pair_box.cpp`，并把 `my_forward` 错改成 `std::move` 亲眼观察外部左值被掏空。
- [ ] 能写出 C++20 `requires (!std::same_as<std::remove_cvref_t<T>, Self>)` 约束，防止万能引用构造函数劫持拷贝构造。

## 规则依据

[C++20 工作草案 N4861 · temp.deduct.call](https://github.com/cplusplus/draft/blob/n4861/source/templates.tex#L7817)　核对要点为转发引用接受左值时的特殊推导。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-30_类模板特化偏特化与非类型模板参数]]
- **下一课**　[[CPP-32_变参模板折叠表达式与if_constexpr]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

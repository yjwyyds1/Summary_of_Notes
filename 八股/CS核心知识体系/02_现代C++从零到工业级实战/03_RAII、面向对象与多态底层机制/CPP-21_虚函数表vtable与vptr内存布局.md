---
id: CPP-21
title: "虚函数表（vtable）与 vptr 内存布局、动态绑定与虚析构铁律"
aliases:
  - "CPP-21"
  - "虚函数表与vptr"
  - "vtable内存布局"
  - "动态绑定"
module: "02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制"
source_books:
  - "《C++ Primer (5th Ed)》Chapter 15 (OOP)"
  - "《深度探索 C++ 对象模型》Chapter 3-4"
  - "LearnCpp.com Chapter 25 (Virtual Functions)"
prerequisites:
  - "[[CPP-20_继承vs组合override_final与名字隐藏]]"
status: todo
estimated_minutes: 40
tags:
  - C++20
  - OOP
  - 多态
  - vtable
  - 内存布局
---

# CPP-21　从虚调用语义推到常见虚表模型

第 21 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-22](<CPP-22_纯虚接口类与对象切片内存截断防御.md>)

**学完要能做到**　解释动态派发，知道哪些布局细节必须通过本机工具确认。

**先修**　[CPP-20 订单接收端应该继承什么](<CPP-20_继承vs组合override_final与名字隐藏.md>)

## 先解决一个问题

同样是 reader.value()，程序有时返回 10，有时返回 20。调试器能显示 reader 的静态类型始终是 Base&。运行时究竟如何找到不同实现？先在纸上确定标准要求的结果，再用一种可能的机器实现解释这个结果。这样即使优化后的汇编完全没有查表指令，也不会怀疑语言规则突然改变。

### 从调用者能看到的对象开始

假设 D 继承 Base 并覆盖 value。完整的 D 中有一个 Base 子对象，函数接收 Base& 时只通过公共接口使用它。编译期间就能确定要调用哪个虚函数签名，运行时要得到对当前对象适用的最终覆盖实现。若把 D 按值复制进 Base 对象，新对象的动态类型就变成 Base。对原引用与副本使用同一函数，可以观察两个不同的结果。

### 表、槽位与对象地址如何协作

一种常见 ABI 在多态子对象中设置一个指向分派表相关位置的隐藏指针。编译器知道目标虚函数对应哪一个入口，生成读取表位置、取得入口并带着对象地址调用的代码。多个对象可以共享表的只读信息，各自的成员值仍然独立。多重继承下某个基类子对象未必位于完整对象起点，入口也可能先调整对象地址再进入真实函数。这里的表和指针属于实现模型，标准没有要求槽位编号、指针大小、固定偏移或固定表数量。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["基类引用"] --> N1["普通虚调用得到 20"] --> N2["显式限定得到 10"]
```

| 源码情形 | 语言要求 | 机器实现的一种可能 |
| --- | --- | --- |
| 外部传入未知 Base 引用 | 调用实际覆盖者 | 通过入口间接调用 |
| 对象确定是 D | 仍返回 D 的值 | 直接调用或内联 |
| 写 b.Base::value() | 限定基类实现 | 直接得到10 |
| 按值生成 Base 副本 | 新对象类型为 Base | 基类结果10 |

### 对照代码读懂每一步

把同一个 d 交给两种表达式，可以排除“对象被换掉了”的猜测。常见实现会从对象取得虚表地址，再按槽位取函数地址。优化器证明真实类型之后也可能直接调用或内联。后面观察的首字节、对象大小和偏移仅用于当前 ABI 的实验，不能据此向任意对象写入猜测的指针。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 语言接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::cout` / `std::hex` / `std::dec` / `std::boolalpha` | `<iostream>`（C++98） | 标准输出流及格式操纵器：`hex`/`dec` 切换十六进制与十进制（持久生效，打印完需用 `dec` 切回）；`boolalpha` 让布尔值输出 `true`/`false` 而非 `1`/`0`。 | 用 `'\n'` 换行避免 `std::endl` 强制刷缓冲；格式操纵器会影响后续输出直到被改回。 |
| `assert(expr)` | `<cassert>`（C++98） | 运行期断言宏：`expr` 为假时打印位置并调用 `std::abort()` 终止进程。 | 定义宏 `NDEBUG`（常在 Release 构建）会将其彻底编空，**禁止**把有副作用的业务代码放进 `assert(...)`。 |
| `std::uintptr_t` | `<cstdint>`（C++11） | 无符号整数类型，保证能无损往返保存对象指针地址（平台可能为 64 位或 32 位，可选类型）。 | 仅用于打印/对齐计算，不能靠把任意整数强转回指针伪造有效对象。 |
| `std::memcpy(dst, src, n)` | `<cstring>`（C++98） | 从 `src` 按字节复制 `n` 字节到 `dst`，返回 `dst`；要求内存区间不重叠且 `dst`/`src` 非空有效。 | 本课用它读对象首 `sizeof(vptr)` 字节以避开严格别名 UB；区间可能重叠时改用 `std::memmove`。 |
| `std::unique_ptr<T>` / `std::make_unique<T>(args...)` / `.get()` | `<memory>`（C++11 / C++14） | `unique_ptr` 表达独占所有权，`make_unique`（C++14 起）动态分配并构造 `T` 返回包装器；`get()` 仅返回借用裸指针，不转移释放责任。 | C++17 下仍常用 `make_unique` 避免裸 `new`；若 `Base` 析构非虚，经 `unique_ptr<Base>` 销毁派生对象属于 UB。 |
| `std::string(n, ch)` | `<string>`（C++98） | 构造包含 `n` 个重复字符 `ch` 的字符串；本课 `std::string(128, 'A')` 刻意超过 SSO 短字符串缓冲区阈值以触发堆分配。 | 析构期才能释放堆缓冲；`std::string` 大小与 SSO 阈值取决于标准库实现（libstdc++ / libc++ / MSVC）。 |
| `virtual` / `override` / `final` | 核心语法（`override`/`final` C++11） | `virtual` 开启运行期动态派发；`override` 强制编译器核对签名确为覆盖；`final` 禁止继续重写或派生，并有助于编译器去虚化。 | 漏写 `override` 易因少 `const` 变成重载/隐藏；析构函数在可能经基类删除时必须标 `virtual`。 |
| `public` / `protected` / `private` 继承与 `using Base::name` | 核心语法（C++98） | 控制基类 `public`/`protected` 成员在派生类中的最高可见性；派生类内写 `using Base::f;` 可重新引入被同名函数隐藏的基类重载集，也可将基类 `protected` 成员提升为 `public`。 | 无论哪种继承方式，基类 `private` 成员对派生类**永远不可直接访问**，只能经由基类提供的受保护/公有接口访问。 |
| 协变返回类型（`Base*` → `Derived*`） | 核心语法（C++98） | 覆盖虚函数时允许返回值由基类指针/引用缩窄为派生类指针/引用，是“覆盖签名必须完全一致”的唯一例外。 | **仅限指针或引用**（不可按值返回派生类对象），且目标派生类型需完整可见或在同一类定义中完整。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 调用 GNU C++ 编译器并启用 C++20 语言与库标准。 | 若在 C++17 环境对照，改为 `-std=c++17`；本课核心虚函数语义在 C++17/C++20 一致。 |
| `-Wall -Wextra -pedantic-errors` | `-Wall`/`-Wextra` 开启常见与扩展告警；`-pedantic-errors` 将非标准 GNU 扩展直接升级为编译错误。 | 建议日常实验保留，及时暴露签名不匹配、未使用变量等隐患。 |
| `-O0` / `-O2` | 优化等级：`-O0` 关闭优化（保留原始调用轨迹便于对照）；`-O2` 开启二级生产优化（可能触发去虚化与内联）。 | 观察 `vptr` / 汇编差异时必须注明所用优化级别与编译器版本。 |
| `-S` | 只编译生成汇编文本文件（如 `slow.s`），不执行汇编与链接。 | 常配合 `-O0` 与 `-O2` 对比 `call` 间接跳转指令是否被消除。 |
| `-g` | 在目标文件与可执行文件中保留调试符号（文件名、行号、函数名）。 | 配合 ASan/GDB 使用，报错堆栈才能精准定位到源码行号。 |
| `-fsanitize=address` | 启用 AddressSanitizer 运行期内存消毒器，检测越界、释放后使用（UAF）及（在支持的 Linux 平台上的）泄漏。 | Windows MinGW 上 LeakSanitizer 支持有限，泄漏结果需以实际平台运行库为准；不要用于压测计时。 |
| `-o <file>` | 指定输出文件名（汇编、可执行文件均可）。 | 不写 `-o` 时 Linux 默认生成 `a.out`。 |
| `mkdir -p` / `&&` / `cd` / `./` / `.\demo.exe` | `mkdir -p` 递归创建目录且已存在不报错；`&&` 前一条退出码为 `0` 才执行下一条；`cd` 切换目录；`./`（Bash）与 `.\demo.exe`（PowerShell）显式从当前目录运行程序。 | PowerShell 5.1 不支持 `&&`，应改用分号 `;` 或分两行执行；`NDEBUG` 宏会让 `assert` 失效。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <iostream>
struct Base {
    virtual int value() const {
        return 10;
    }
    virtual ~Base() = default;
};
struct D final : Base {
    int value() const override {
        return 20;
    }
};
int read(const Base &b) {
    return b.value();
}
int main() {
    // 用同一个对象比较默认派发和显式限定，排除输入差异。
    D d;
    const Base &b = d;
    // 同一个对象，限定调用刻意绕过虚派发。
    int x = read(b), y = b.Base::value();
    std::cout << x << ' ' << y << '\n';
    return x == 20 && y == 10 ? 0 : 1;
}
```

本机这一次的标准输出如下。

```text
20 10
```

### 怎样读一段优化后的汇编

将 read 与创建对象的调用者分开放到不同翻译单元，先关闭跨文件优化，让 read 无法直接看到调用点。生成汇编，找到接收引用的函数以及返回结果的位置。随后把定义放回同一文件，在高优化模式寻找调用处是否直接出现常量。优化器若能证明目标，就可以去虚化；只要可观察行为一致，查表动作可以消失。对照时记录编译器、架构与选项，不能将一次观测写成所有平台的规律。

### 为什么不要把对象强转成二级指针再读表

对象表示和合法的类型访问是两件不同的事。假设首地址放着表指针，然后用不相关类型解引用，可能已经违反对象访问规则。即使打印出某个地址，也不能得到可移植的函数签名。看编译器布局报告、调试信息与汇编更可靠。

### 虚表实验的证据边界

| 观察 | 能够说明 | 不能推出 |
| --- | --- | --- |
| 两个对象开头若干字节相同 | 本次实现可能共享派发信息 | 所有对象都从虚表指针起始 |
| 对象增加了一个指针宽度 | 本次观察到布局改变 | 每多一个虚函数对象都再变大 |
| 优化后直接调用 | 编译器有机会确定目标 | 语言层不再有动态派发语义 |

### 补充：继承可见性、构造/析构顺序、协变返回与 `final` 边界

#### 1. 三种继承方式的可见性矩阵

`class Derived : <方式> Base` 中的继承方式**不会降低**派生类自身对基类成员的访问权（基类 `private` 永远不可直接访问），它决定的是这些成员**对外暴露给更外层调用者与孙类时，最高保留到哪一级**：

| 基类成员访问级别 | `public` 继承（is-a） | `protected` 继承 | `private` 继承（组合替代更佳） |
| --- | --- | --- | --- |
| `public` | 在派生类内：`public`（类外可读） | 在派生类内：`protected`（类外不可读） | 在派生类内：`private`（类外与孙类均不可读） |
| `protected` | 在派生类内：`protected` | 在派生类内：`protected` | 在派生类内：`private` |
| `private` | **派生类内不可直接访问** | **派生类内不可直接访问** | **派生类内不可直接访问** |

- **名字隐藏与 `using` 提升**：派生类若定义了同名函数 `print()`，会遮蔽基类所有同名重载（如 `Base::print(int)`）；在派生类 `public:` 段写 `using Base::print;` 可把基类重载集重新引入，写 `using Base::secret;` 也可提升基类 `protected` 成员的可见性（但无法越权提升基类 `private` 成员）。
- **中间层 `protected` 构造技巧**：当某个基类（如 `Apple`）只想让派生类（如 `GrannySmith`）传入自定义内部名称、而不希望外部直接调用时，可将该多参构造函数设为 `protected`。

#### 2. 继承链构造与析构顺序

单继承与多层继承（`GrandParent -> Parent -> Child`）严格遵守**“先基后派、先成员后函数体、析构完全逆序”**：

1. **构造顺序**：基类构造（须在成员初始化列表显式调用带参基类构造，否则默认找基类默认构造） → 派生类非静态成员按声明顺序构造 → 派生类构造函数体执行。
2. **析构顺序**：派生类析构函数体执行 → 派生类非静态成员按声明逆序析构 → 基类析构。

#### 3. 协变返回类型与 `final` 两种用法

- **协变返回类型（Covariant Return Types）**：覆盖虚函数要求函数名、参数列表、`const`/引用限定完全相同，返回类型也必须相同——**唯一例外**是返回类型可从基类指针/引用（`Base*` / `const Base&`）缩窄为公开派生类指针/引用（`Derived*` / `const Derived&`）：

```cpp
struct Node {
    virtual ~Node() = default;
    virtual Node* self() { return this; }
};
struct Leaf final : Node {              // 用法 1：class 名后加 final，禁止任何类再继承 Leaf
    Leaf* self() override final {       // 协变返回 Leaf*（仅限指针/引用）；用法 2：函数后加 final 禁止再重写
        return this;
    }
};
```

- **`final` 双重作用**：既明确设计契约（“继承/重写到此为止”），也为编译器在静态类型已知为 `Leaf` 时提供**去虚化（devirtualization）**机会。注意按值返回 `Derived` 代替 `Base` **不满足协变规则**，会直接编译报错。

## 用同一条规则解释更多情况

先尝试回答“虚函数一定比普通函数慢吗？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P043

记录基类构造、派生类构造、正常调用和析构期间分别进入的函数。用当前构造阶段解释差别。

> [!example]- 构造阶段的虚调用 · Virtual Methods
> C++20 · 已编译运行
>
> **机制与边界**
>
> 在基类声明 virtual，派生函数标 override。故意漏掉尾部 const，让编译器抓出签名不一致。构造期间的虚调用受当前构造层次限制。
>
> 基类构造时更派生部分还没完成初始化，虚派发受当前构造层次限制。过早调用依赖派生成员的接口会破坏初始化协议，可以通过工厂在完成构造后调用。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["基类构造"]
>     N0 --> N1["调用基类实现"]
>     N1 --> N2["派生构造完成"]
>     N2 --> N3["调用派生实现"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 基类构造时更派生部分还没完成初始化，虚派发受当前构造层次限制。
> struct B {
>     int seen;
>     B() : seen(id()) {
>     }
>     virtual int id() const {
>         return 1;
>     }
> };
> struct D : B {
>     int id() const override {
>         return 2;
>     }
> };
>
> int main() {
>     // seen 记录构造当时的派发结果，之后的 id 调用观察完整对象。
>     D d;
>     B &b = d;
>
>     // 预期结果　构造时记下 1，完整对象返回 2
>     assert(d.seen == 1 && b.id() == 2);
> }
> ```
>
> **预期结果**　构造时记下 1，完整对象返回 2。
>
> **面试自测**
>
> **为什么构造期间不能依赖派生覆盖？**
>
> > [!answer]- 展开参考回答
> > 基类构造时更派生部分还没完成初始化，虚派发受当前构造层次限制。结合程序说明时，seen 记录构造当时的派发结果，之后的 id 调用观察完整对象。
>
> **实战练习**
>
> 增加一层子类并逐层记录 id，验证每层构造期间实际看到的值。
>
> > [!tip]- 验收思路与错误定位
> > 分别在基类、派生类的构造体以及构造结束后记下调用结果。在两个层级时应观察基类、派生类、派生类。将行为依赖的状态移到初始化完成后建立。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P044

在相同输入下分别观察直接调用和通过引用调用。优化后可能没有间接跳转，行为仍应相同。

> [!example]- 虚表与去虚化 · Virtual Tables
> C++20 · 已编译运行
>
> **机制与边界**
>
> 常见 ABI 通过对象中的表指针找到虚函数槽。比较基类引用调用与显式 Base::f 调用，后者抑制虚派发。表数量与偏移不属于可移植保证。
>
> 常见 ABI 将表地址存于多态子对象，调用点按静态签名定位槽。优化器若能证明实际类型，可以去虚化甚至内联。语言规定可观察结果，未规定表结构。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["基类引用"]
>     N0 --> N1["常见实现查虚表槽"]
>     N1 --> N2["派生函数；限定调用"]
>     N2 --> N3["基类函数"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 常见 ABI 将表地址存于多态子对象，调用点按静态签名定位槽。
> struct B {
>     virtual int value() const {
>         return 3;
>     }
> };
> struct D final : B {
>     int value() const override {
>         return 8;
>     }
> };
> int read(const B &x) {
>     return x.value();
> }
>
> int main() {
>     // 写出基类限定名后，调用固定到指定实现，便于和虚调用对照。
>     D d;
>     B &r = d;
>
>     // 预期结果　虚调用为 8，限定调用为 3
>     assert(read(r) == 8 && r.B::value() == 3);
> }
> ```
>
> **预期结果**　虚调用为 8，限定调用为 3。
>
> **面试自测**
>
> **虚调用必然发生一次间接跳转吗？**
>
> > [!answer]- 展开参考回答
> > 常见 ABI 将表地址存于多态子对象，调用点按静态签名定位槽。结合程序说明时，写出基类限定名后，调用固定到指定实现，便于和虚调用对照。
>
> **实战练习**
>
> 比较 -O0 与 -O2 的汇编，查找 call 指令并说明为何可能被消掉。
>
> > [!tip]- 验收思路与错误定位
> > 对比编译器能见具体 D 的调用点与只收到未知 B 引用的独立函数。后者通常更难去虚化。即使观察到相同汇编也不能推出所有 ABI 采用固定槽位。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

## 合上代码做一次复盘

**面试问题**　虚函数一定比普通函数慢吗？

> [!tip]- 回答与理由
> 成本可能来自间接分支预测、无法内联与对象分散带来的访存。若工作本身远大于分派成本，端到端差异可能很小。测试时比较相同数据、相同工作量、同一优化级别，并确认编译器没有消除一边的全部计算。

**独立练习**　把 D 的返回值改成运行时传入的成员数值。生成两个优化等级的汇编，分别记录基类限定调用、经引用调用和直接使用具体对象的结果。。

> [!success]- 验收与解法
> 在源文件目录运行 g++ -std=c++20 -O0 -S main.cpp -o slow.s 与 -O2 的对照命令。寻找 read 的独立函数体及 main 里的实际调用点。二者可能不同。结果一致即可满足语义，记录没有出现间接指令的可能原因。

**下一步**　[CPP-22 用纯虚接口保存差异](<CPP-22_纯虚接口类与对象切片内存截断防御.md>)。下一课要解决的问题是如何辨认切片发生的位置，在不转移所有权时遍历多态对象。

## 第二遍精读与对照实验

建议读完[CPP-23 把四种强制转换看成四个需要证明的问题](<CPP-23_四种显式类型转换与RTTI边界.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

### 3.0 准备本地实验目录

**步骤 1：创建并进入实验目录**
这一步干什么：建立独立的实验文件夹 `~/cs-lab/cpp-21`，保持本课三个独立实验源码整洁。

```bash
mkdir -p ~/cs-lab/cpp-21 && cd ~/cs-lab/cpp-21
```
- 参数解释：`mkdir -p` 递归创建目录（若已存在不报错）；`&& cd` 建目录成功后立即进入。
- 预期结果：当前终端路径切换至 `~/cs-lab/cpp-21`。

---

### 实验 1：`sizeof` 空间开销与同类对象共享 `.rodata` `vtable` 验证

这一实验干什么：实测有/无虚函数时的 `sizeof` 字节差，并读取同类对象与基类对象头部的 `vptr` 地址，验证“对象各揣 `vptr`，类共享一份 `vtable`”。

在当前目录新建 `exp1_vptr_layout.cpp`：

```cpp
// 文件名：exp1_vptr_layout.cpp
#include <cstdint>
#include <cstring>
#include <iostream>

struct PlainData { int id = 10; }; // 无虚函数：无 vptr，sizeof == 4

struct Base {
    int id = 10;
    virtual ~Base() = default;
    virtual int score() const { return 100; }
};

struct Derived : Base {
    int extra = 20; // 恰好填进 Base 尾部 4B 对齐空洞，sizeof(Derived) 仍为 16！
    int score() const override { return 999; }
};

std::uintptr_t read_vptr(const void* obj) { // 用 memcpy 读首 8 字节，避免严格别名 UB
    std::uintptr_t vptr = 0;
    std::memcpy(&vptr, obj, sizeof(vptr));
    return vptr;
}

int main() {
    std::cout << "sizeof(PlainData) = " << sizeof(PlainData) << " B\n";
    std::cout << "sizeof(Base)      = " << sizeof(Base) << " B\n";
    std::cout << "sizeof(Derived)   = " << sizeof(Derived) << " B\n";

    Derived d1, d2;
    Base b1;
    auto vp_d1 = read_vptr(&d1), vp_d2 = read_vptr(&d2), vp_b1 = read_vptr(&b1);
    std::cout << std::hex << "d1.vptr = 0x" << vp_d1 << "\n"
              << "d2.vptr = 0x" << vp_d2 << " (same? " << std::boolalpha << (vp_d1 == vp_d2) << ")\n"
              << "b1.vptr = 0x" << vp_b1 << " (diff? " << (vp_b1 != vp_d1) << ")\n";
    return 0;
}
```

**步骤 1：编译实验 1**
这一步干什么：使用 C++20 编译 `exp1_vptr_layout.cpp` 生成 `exp1`。

```bash
g++ -std=c++20 -Wall -Wextra exp1_vptr_layout.cpp -o exp1
```
- 参数解释：`-std=c++20` 启用 C++20；`-Wall -Wextra` 开启全面警告；`-o exp1` 指定输出程序名。
- 预期结果：编译成功无警告。

**步骤 2：运行实验 1**
这一步干什么：执行 `./exp1` 观察结构体尺寸与三份对象的 `vptr` 值。

```bash
./exp1
```
- 预期输出（十六进制地址受 ASLR 影响每次不同，但布尔比较恒为 `true`）：
```text
sizeof(PlainData) = 4 B
sizeof(Base)      = 16 B
sizeof(Derived)   = 16 B
d1.vptr = 0x55a1b2c3dd58
d2.vptr = 0x55a1b2c3dd58 (same? true)
b1.vptr = 0x55a1b2c3dd80 (diff? true)
```
- 输出解读：`Base` 为 `8B vptr + 4B int + 4B 填充 = 16B`，`Derived` 的 `extra` 刚好填进那 4B 空洞。`d1` 与 `d2` 共享同一份全局 `Derived::vtable`，`b1` 则指向 `Base::vtable`。

---

### 实验 2：跟踪构造与析构期的 `vptr` 切换轨迹

这一实验干什么：在构造和析构体内打印 `name()` 和 `read_vptr(this)`，亲眼看见 `vptr` 四次“变脸”。

在当前目录新建 `exp2_vptr_lifecycle.cpp`：

```cpp
// 文件名：exp2_vptr_lifecycle.cpp
#include <cstdint>
#include <cstring>
#include <iostream>
#include <memory>

std::uintptr_t read_vptr(const void* obj) {
    std::uintptr_t v = 0;
    std::memcpy(&v, obj, sizeof(v));
    return v;
}

struct Base {
    Base() { std::cout << "[1. Base ctor]    " << name() << " 0x" << std::hex << read_vptr(this) << std::dec << "\n"; }
    virtual ~Base() { std::cout << "[5. ~Base dtor]   " << name() << " 0x" << std::hex << read_vptr(this) << std::dec << "\n"; }
    virtual const char* name() const { return "Base"; }
};

struct Derived : Base {
    Derived() { std::cout << "[2. Derived ctor] " << name() << " 0x" << std::hex << read_vptr(this) << std::dec << "\n"; }
    ~Derived() override { std::cout << "[4. ~Derived dtor] " << name() << " 0x" << std::hex << read_vptr(this) << std::dec << "\n"; }
    const char* name() const override { return "Derived"; }
};

int main() {
    std::unique_ptr<Base> ptr = std::make_unique<Derived>();
    std::cout << "[3. Runtime call] " << ptr->name() << " 0x" << std::hex << read_vptr(ptr.get()) << std::dec << "\n";
    return 0;
}
```

**步骤 1：编译实验 2**
这一步干什么：不加优化编译 `exp2_vptr_lifecycle.cpp`，确保保留完整动态查表路径。

```bash
g++ -std=c++20 -Wall -Wextra exp2_vptr_lifecycle.cpp -o exp2
```
- 参数解释：未加 `-O2` 避免编译期提前折叠虚调用；`-o exp2` 指定输出程序名。
- 预期结果：编译成功无报错。

**步骤 2：运行实验 2**
这一步干什么：运行 `./exp2`，按 `[1] -> [5]` 序号追踪 `vptr` 切换轨迹。

```bash
./exp2
```
- 预期输出：
```text
[1. Base ctor]    Base 0x55d8...20
[2. Derived ctor] Derived 0x55d8...00
[3. Runtime call] Derived 0x55d8...00
[4. ~Derived dtor] Derived 0x55d8...00
[5. ~Base dtor]   Base 0x55d8...20
```
- 输出解读：第 1 步是 `Base::vtable`（`...20`），第 2~4 步切为 `Derived::vtable`（`...00`），第 5 步进入 `~Base()` 前又被改回 `Base::vtable`（`...20`）。

---

### 实验 3：验证去掉 `virtual` 析构引发的资源泄漏（ASan 实测）

这一实验干什么：先用正常虚析构运行，再删掉 `virtual` 配合 AddressSanitizer（ASan）抓出 `std::string` 堆泄漏。

在当前目录新建 `exp3_virtual_dtor.cpp`：

```cpp
// 文件名：exp3_virtual_dtor.cpp
#include <iostream>
#include <memory>
#include <string>

struct Base {
    virtual ~Base() { std::cout << "~Base()\n"; } // 第 3 步测试时删掉 virtual！
};

struct Derived : Base {
    std::string big_buf = std::string(128, 'A'); // 超出 SSO 阈值，强制堆分配
    ~Derived() override { std::cout << "~Derived() freed big_buf\n"; }
};

int main() {
    std::unique_ptr<Base> p = std::make_unique<Derived>();
    return 0;
}
```

**步骤 1：带上 ASan 编译正常版本**
这一步干什么：启用内存消毒器编译 `exp3_virtual_dtor.cpp`。

```bash
g++ -std=c++20 -g -fsanitize=address -Wall -Wextra exp3_virtual_dtor.cpp -o exp3
```
- 参数解释：`-g` 生成行号与符号供报错定位；`-fsanitize=address` 开启地址检测，泄漏检查是否启用还取决于平台与运行库。
- 预期结果：编译成功。

**步骤 2：运行正常版本**
这一步干什么：执行 `./exp3` 验证完整析构顺序与资源正常清理。

```bash
./exp3
```
- 预期输出：
```text
~Derived() freed big_buf
~Base()
```

**步骤 3：删掉 `virtual` 与 `override` 后重新编译并用 ASan 抓漏**
这一步干什么：删去第 7 行的 `virtual` 和第 12 行的 `override`，分别执行编译和运行命令查看泄漏报告。

```bash
g++ -std=c++20 -g -fsanitize=address -Wall -Wextra exp3_virtual_dtor.cpp -o exp3
```
```bash
./exp3
```
- 参数解释：同步骤 1，ASan 会在程序退出时扫描所有未释放的堆块。
- 预期输出（Linux 平台）：
```text
~Base()

=================================================================
==12345==ERROR: LeakSanitizer: detected memory leaks

Direct leak of 129 byte(s) in 1 object(s) allocated from:
    #0 ... in operator new(unsigned long)
```
- 这是某次观察。经非虚基类析构删除本例的派生对象是未定义行为，不能预言一定泄漏、一定少执行某次析构或一定得到某条诊断。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能不看笔记画出单继承对象与 `.rodata` 虚表的字节偏移关系图，并讲清动态绑定的 4 步寻址过程
- [ ] 已在本地独立跑通 `exp1`、`exp2`、`exp3`，能解释构造与析构期的派发限制和错误删除的后果
- [ ] 能区分允许经基类销毁时的公开虚析构与阻止外部经基类销毁时的受保护非虚析构，且绝不对多态对象使用 `memset` / 跨进程 `memcpy`

## 规则依据

[C++20 工作草案 N4861 · class.virtual](https://github.com/cplusplus/draft/blob/n4861/source/classes.tex#L3745)　核对要点为显式限定调用对虚派发的影响。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-20_继承vs组合override_final与名字隐藏]]
- **下一课**　[[CPP-22_纯虚接口类与对象切片内存截断防御]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

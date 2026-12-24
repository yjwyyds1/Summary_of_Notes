---
id: CPP-22
title: 纯虚接口类与对象切片内存截断防御
aliases:
  - CPP-22
  - 纯虚函数
  - 抽象类
  - 对象切片
  - Object Slicing
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 7, 20, 34"
  - "《C++ Core Guidelines》C.67, C.121"
  - "《Inside The C++ Object Model》Ch.4"
prerequisites:
  - "[[CPP-20_继承vs组合override_final与名字隐藏]]"
  - "[[CPP-21_虚函数表vtable与vptr内存布局]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - abstract-class
  - pure-virtual
  - object-slicing
  - interview-high-freq
---

# CPP-22　用纯虚接口保存差异

第 22 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-23](<CPP-23_四种显式类型转换与RTTI边界.md>)

**学完要能做到**　辨认切片发生的位置，在不转移所有权时遍历多态对象。

**先修**　[CPP-20 订单接收端应该继承什么](<CPP-20_继承vs组合override_final与名字隐藏.md>) · [CPP-21 从虚调用语义推到常见虚表模型](<CPP-21_虚函数表vtable与vptr内存布局.md>)

## 先解决一个问题

现在有两个计算手续费的规则，一个按固定金额收取，一个按成交数量收取。希望对同一笔成交依次使用两种算法，又不愿在主循环里不断添加 if。把规则接口定义为只要求“给数量，返回费用”，让每一种具体算法负责内部细节。首先要保证遍历时仍访问原来的具体对象。

### 纯虚声明让缺失实现及早暴露

virtual int fee(int) const = 0 中的等零表示纯虚说明。存在未得到非纯最终覆盖的纯虚函数时，这个类是抽象类，不能直接创建完整实例，却可以声明指针和引用。具体类必须按要求实现接口才可实例化。基类依然可以提供普通成员函数和公共的检查逻辑。对可能经由基类接口销毁的对象，本课使用公开虚析构函数。

### 切片发生在创建新对象的地方

如果基类可实例化，把派生对象传给按值的 Base 参数，会建立一个独立的 Base。派生专有数据没有存入这个新对象，以后即使再取它的引用也无法恢复原来的动态类型。`vector<Base>` 插入派生对象也会遇到同样的问题。把基类设计成抽象类可以拒绝许多这类按值误用。本例用数组保存观察指针，数组复制的只是地址，不会复制实际规则。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["两条非拥有路径"] --> N1["分别计算固定费和按量费"] --> N2["累加 11"]
```

| 步骤 | 谁拥有对象 | 访问结果 |
| --- | --- | --- |
| 创建 Fixed 与 PerUnit | main 的局部对象 | 分别具有两种规则 |
| 放入指针数组 | 仍由 main 拥有 | 数组只保存地址 |
| 传入数量4 | 逐项虚调用 | 固定3与按量8 |
| 数组退出 | 没有删除目标 | 随后局部对象自行销毁 |

### 对照代码读懂每一步

等于零的纯虚声明要求具体派生类提供最终覆盖。数组里是指向 Rule 的指针，存它们不会制造新的基类对象。a 和 b 在数组之前声明，反序离开时先销毁数组。如果改成把指针带回调用者，原对象却是本函数的局部量，就需要重新设计所有权。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 容器接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::array<T, N>` | `<array>`（C++11） | 编译期定长连续数组，零堆分配，不退化为指针；支持范围 `for` 与 `.size()`。 | 本课 `std::array<const Rule*, 2>` 仅存放借用地址，不会复制对象，也不负责 `delete`。 |
| `std::vector<T>` / `.push_back(v)` | `<vector>`（C++98） | 动态连续数组；`push_back` 将元素拷贝或移动追加至末尾（均摊 `O(1)`，可能触发扩容）。 | 存多态基类值 `vector<Base>` 会发生对象切片；应存 `vector<unique_ptr<Base>>`（或仅在确保寿命时存观察指针）。 |
| `std::unique_ptr<T>` / `std::make_unique<T>(args...)` | `<memory>`（C++11 / C++14） | 独占拥有动态分配的多态对象，析构时自动经由 `default_delete<T>` 调用 `delete`。 | `unique_ptr<IShape>` 不可复制，需要拷贝多态对象时通过虚函数 `clone()` 返回新 `unique_ptr<IShape>`。 |
| `std::string` / `std::to_string(val)` | `<string>`（C++98 / C++11） | `std::string` 管理变长字符序列（支持 `+` 拼接）；`std::to_string` 将整数/浮点转为十进制字符串。 | 64 位 libstdc++ 下 `sizeof(std::string)` 常见为 32B，具体字节数属实现细节，不可写死进协议。 |
| `std::cout` / `std::ostream` / `friend operator<<` | `<iostream>`（C++98） | 标准输出流及流基类引用；因 `operator<<` 左操作数为 `std::ostream&`，只能写成非成员（常为 `friend`）函数，无法直接标 `virtual`，工程中常令其转发给虚成员 `print(std::ostream&) const`。 | 用 `'\n'` 代替 `std::endl` 减少不必要刷新；返回 `std::ostream&` 以支持链式输出 `std::cout << a << b`。 |
| `assert(expr)` | `<cassert>`（C++98） | 运行期断言宏；表达式为假时中止程序并定位失败行。 | 若编译期定义 `-DNDEBUG`，所有 `assert` 会被移除。 |
| `virtual ... = 0` / `= delete` / `static_cast<T>` | 核心语法（`= delete` C++11） | `= 0` 声明纯虚函数使类成为抽象类（禁止直接实例化）；`= delete` 删除拷贝构造/赋值防止部分切片（Core Guidelines C.67）；`static_cast<L*>(&d)` 沿继承链做静态向上转型。 | **纯虚析构 `virtual ~Marker() = 0;` 仍必须在类外提供定义**（如 `inline Marker::~Marker() = default;`），否则通过编译但链接时报 `undefined reference`；普通纯虚函数也可以在类外提供可选默认实现供派生类显式调用 `Base::fn()`，但类本身**依然是抽象类**。 |
| `dynamic_cast<T>(expr)` | 核心语法（RTTI，C++98） | 多态类型（至少含一个虚函数）的运行期安全下行/交叉转型。 | 指针版失败返回 `nullptr`，引用版失败抛 `std::bad_cast`（详讲见 [[CPP-23_四种显式类型转换与RTTI边界]]）；若业务代码频繁依赖它，往往意味着接口缺少虚函数。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准编译；本课纯虚接口与 `make_unique` 在 C++17 下同样可用（`-std=c++17`）。 | 核对目标工程标准版本，避免混入更高版本特性。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` | `-O2` 二级优化；`-Wall -Wextra` 开启全面警告；`-pedantic-errors` 将非标准扩展视为错误。 | **重要避坑**：对象切片即使打开 `-Wall -Wextra` 也不一定会报警，必须靠抽象类或 `= delete` 从类型层拦截。 |
| `-c` | **仅编译与汇编**，生成可重定位目标文件 `.o`，**跳过链接阶段**。 | 实验 3 用 `-c` 验证纯虚析构缺失定义时单文件编译能过、执行下一步 `g++ exp3.o -o exp3` 链接时才报 `undefined reference`。 |
| `-o <file>` | 指定输出文件名（`.o` 或可执行程序）。 | 第二步只传 `.o` 时，`g++` 会调用链接器 `ld` 合并标准库生成可执行文件。 |
| `mkdir -p` / `&&` / `cd` / `./` / `.\demo.exe` | 递归建目录、条件串联切换目录、从当前目录执行二进制文件（Bash / PowerShell）。 | 链接失败提示 `collect2: error: ld returned 1 exit status` 说明某符号只有声明没有定义。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <array>
#include <cassert>
struct Rule {
    virtual int fee(int n) const = 0;
    virtual ~Rule() = default;
};
struct Fixed : Rule {
    int fee(int) const override {
        return 3;
    }
};
struct PerUnit : Rule {
    int fee(int n) const override {
        return 2 * n;
    }
};
int main() {
    // 费率对象先构造，保存其地址的数组后构造，不需要动态分配。
    Fixed a;
    PerUnit b;
    // 两个目标的寿命覆盖整个循环。此数组仅借用。
    std::array<const Rule *, 2> rules{&a, &b};
    int total = 0;
    for (const Rule *r : rules)
        total += r->fee(4);
    assert(total == 11);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 如何选择借用、拥有和复制

若函数只在本次调用读取规则，用 const Rule& 可表达必须有对象且不通过此路径修改它。可能没有规则则使用指针并检查。若规则需要跨越当前作用域保存，后面的 unique_ptr 可以让容器负责销毁。若想复制出一个动态类型也相同的独立策略，接口需要明确提供克隆能力，具体类决定如何复制内部资源。仅把接口改成指针并不会自动赋予所有权。

### 通过基类指针删除为何要审查析构

普通多态删除若静态基类缺少合适的虚析构，删除实际派生对象会遇到未定义行为。若设计上禁止客户经基类销毁，可以考虑受保护的非虚析构并由明确拥有者管理。不要把本例观察指针传给 delete，它们指向局部对象。

### 接口集合怎样存

| 存储形式 | 保留动态类型 | 所有权 |
| --- | --- | --- |
| 具体基类值的数组 | 从派生类复制时可能切片 | 持有各个基类副本 |
| 基类指针数组 | 通过有效指针可派发 | 本例借用，调用者维护寿命 |
| 基类引用参数 | 绑定原对象 | 只在约定的调用期内使用 |
| 独占指针容器 | 持有动态创建的实际对象 | 第 26 课回访，检查基类销毁方式 |

### 补充：纯虚函数默认实现、虚继承构造顺序与多态流输出

#### 1. 普通纯虚函数也可以提供默认实现

很多初学者误以为 `= 0` 就不能写函数体。实际上**纯虚函数允许在类外提供定义**，只是类本身**依然是抽象类**，派生类仍必须显式覆盖；派生类在覆盖体内可通过 `Base::fn()` 显式复用这份默认实现：

```cpp
#include <iostream>
struct ShapeBase {
    virtual ~ShapeBase() = default;
    virtual void draw() const = 0;                 // 纯虚：ShapeBase 仍不可实例化
};
inline void ShapeBase::draw() const {              // 可选默认实现（与纯虚析构“必须定义”不同）
    std::cout << "[default border] ";
}
struct Box : ShapeBase {
    void draw() const override {
        ShapeBase::draw();                         // 显式限定调用默认实现（绕过虚派发）
        std::cout << "Box\n";
    }
};
```

> 对比记忆：**普通纯虚函数**的函数体是“可选的共享默认逻辑”；**纯虚析构函数**的函数体是“强制必须提供的析构链终点”（缺定义会在链接期报错，见下文实验 3）。

#### 2. 菱形继承：普通双继承 vs `virtual` 虚继承

面对 `AnimalBase` → `Bird` / `Horse` → `Pegasus` 菱形结构时，是否给中间层加 `virtual` 会直接改变内存布局与构造顺序：

| 对比维度 | 普通继承（无 `virtual`） | 虚继承（`class Bird : virtual public AnimalBase`） |
| --- | --- | --- |
| `AnimalBase` 子对象份数 | **2 份**（各自独立） | **1 份**（两条路径共享同一地址，见 P047） |
| `AnimalBase` 构造次数 | 2 次 | **1 次** |
| 直接访问 `AnimalBase` 成员 | 二义性编译错误 | 唯一无歧义 |
| 谁负责初始化 `AnimalBase` | 各中间层各自初始化自己那一份 | **最派生类 `Pegasus` 直接初始化**（中间层初始化器在构造 `Pegasus` 时被忽略） |

构造执行顺序固定为：**虚基类 `AnimalBase` → 非虚基类按声明顺序（`Bird` → `Horse`）→ 最派生类 `Pegasus`**；析构严格逆序。

#### 3. 接口类约定与多态 `operator<<` 惯用法

- **纯接口类（Interface Class）**：通常不带成员变量、成员函数全为纯虚、配备 `public virtual` 析构（如 `ILogger`），只声明契约而不耦合实现，便于依赖倒置与测试替身（Mock）注入。
- **多态流输出**：`operator<<` 左操作数是 `std::ostream&`，不能写成成员虚函数。标准做法是在基类提供 `friend std::ostream& operator<<(std::ostream& out, const Shape& s) { return s.print(out); }`，把实际打印工作转发给虚成员 `print(std::ostream&) const`。
- **下行转换提醒**：从 `Shape*` / `Shape&` 挑出具体 `Circle` 独有接口需用 `dynamic_cast`（指针失败返 `nullptr`，引用失败抛 `std::bad_cast`）；但频繁 `dynamic_cast` 往往是设计信号，应优先考虑将行为抽象为虚函数（完整规则见 [[CPP-23_四种显式类型转换与RTTI边界]]）。

## 用同一条规则解释更多情况

先尝试回答“接口中写纯虚析构函数是否也要提供定义？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P045

先复制基类值再通过引用调用。追踪切片后丢掉的派生成员，判断还能不能恢复。

> [!example]- 运行时多态与切片 · Dynamic Polymorphism
> C++20 · 已编译运行
>
> **机制与边界**
>
> 把派生对象按值传入基类参数会切片，改为基类引用可保留动态行为。通过基类指针删除派生对象时应设计合适的虚析构接口。
>
> 目标元素的完整类型由容器确定。构造 B 时只复制 D 中的 B 子对象，新对象的动态类型就是 B。若要保存异构行为，可改为拥有基类指针的容器并设计虚析构。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["派生D"]
>     N0 --> N1["复制基类部分"]
>     N1 --> N2["独立B；引用原对象"]
>     N2 --> N3["保持D"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 目标元素的完整类型由容器确定。
> struct B {
>     virtual int f() const {
>         return 1;
>     }
> };
> struct D : B {
>     int f() const override {
>         return 2;
>     }
> };
>
> int main() {
>     // 复制只保留基类部分，引用包装仍指向原有派生对象。
>     D d;
>     B copy = d;
>     const B &ref = d;
>
>     // 预期结果　按值副本为 1，原引用为 2
>     assert(copy.f() == 1 && ref.f() == 2);
> }
> ```
>
> **预期结果**　按值副本为 1，原引用为 2。
>
> **面试自测**
>
> **为什么按值存入基类容器会切片？**
>
> > [!answer]- 展开参考回答
> > 目标元素的完整类型由容器确定。结合程序说明时，复制只保留基类部分，引用包装仍指向原有派生对象。
>
> **实战练习**
>
> 将两个不同派生对象按值和按引用包装分别存入容器，对比虚函数结果。
>
> > [!tip]- 验收思路与错误定位
> > 让两种派生类各自返回不同编号。按值存储后都得到基类编号，改为引用包装器后能恢复差异。确保原对象比容器活得久，再决定是否需要拥有型指针。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P046

一个对象同时提供两个独立接口。画出沿两条基类路径访问同一对象的方式，别假定地址数值相同。

> [!example]- 多基类接口 · Multiple Inheritance
> C++20 · 已编译运行
>
> **机制与边界**
>
> 多个基类可以贡献不同接口。同名方法会产生查找歧义，显式限定分支或在派生类统一实现。分别从两个接口调用验证约定。
>
> 不同基类子对象在完整对象中可以位于不同偏移。派生到基类的合法转换会按需调整地址，直接重解释地址可能得到错误的子对象。
>
> **执行图解**
>
> ```mermaid
> flowchart TD
>     N0["组合设备"]
>     N0 --> N1["读接口子对象"]
>     N1 --> N2["读；组合设备"]
>     N2 --> N3["写接口子对象"]
>     N3 --> N4["写"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 不同基类子对象在完整对象中可以位于不同偏移。
> struct Reader {
>     int read() const {
>         return 4;
>     }
> };
> struct Writer {
>     int last = 0;
>     void write(int n) {
>         last = n;
>     }
> };
> struct Device : Reader, Writer {};
>
> int main() {
>     // 两个接口引用都来自同一个完整对象，各自只暴露对应能力。
>     Device d;
>     Reader &r = d;
>     Writer &w = d;
>
>     w.write(r.read());
>     // 预期结果　读出的 4 经另一接口写回
>     assert(d.last == 4);
> }
> ```
>
> **预期结果**　读出的 4 经另一接口写回。
>
> **面试自测**
>
> **为何两个基类指针的数值可能不同？**
>
> > [!answer]- 展开参考回答
> > 不同基类子对象在完整对象中可以位于不同偏移。结合程序说明时，两个接口引用都来自同一个完整对象，各自只暴露对应能力。
>
> **实战练习**
>
> 让两个基类都定义 status，先用限定名区分，再加统一入口。
>
> > [!tip]- 验收思路与错误定位
> > 让两个接口各自报告一个状态，例如读端就绪、写端关闭。调用者如果只要整体状态，就在设备层明确定义两者如何组合，不要让调用者猜应选择的基类。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P047

把两条继承路径最终指向的公共基类子对象计数。改成虚继承后，再确认谁负责初始化共享基类。

> [!example]- 菱形共享虚基 · Diamond Inheritance
> C++20 · 已编译运行
>
> **机制与边界**
>
> 两条普通继承路径产生两份公共基类子对象，两条都虚继承时共享一份。分别转成公共基类指针再比较，虚基由最派生类初始化。
>
> 同一虚基只有一份状态，两条分支各自提出初值会冲突。构造完整对象的类负责统一提供参数。单独构造某个分支时该分支自己承担责任。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["最派生对象"]
>     N0 --> N1["构造共享根9"]
>     N1 --> N2["构造左右分支"]
>     N2 --> N3["两条路径同址"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 同一虚基只有一份状态，两条分支各自提出初值会冲突。
> struct Root {
>     int id;
>     explicit Root(int n) : id(n) {
>     }
> };
> struct L : virtual Root {
>     L() : Root(1) {
>     }
> };
> struct R : virtual Root {
>     R() : Root(2) {
>     }
> };
> struct D : L, R {
>     D() : Root(9) {
>     }
> };
>
> int main() {
>     // 先分别通过左右路径转换为公共基类，再比较同类型地址。
>     D d;
>     Root *a = static_cast<L *>(&d);
>     Root *b = static_cast<R *>(&d);
>
>     // 预期结果　两个根地址相同且编号为 9
>     assert(a == b && a->id == 9);
> }
> ```
>
> **预期结果**　两个根地址相同且编号为 9。
>
> **面试自测**
>
> **虚基初始化器为什么由最派生类决定？**
>
> > [!answer]- 展开参考回答
> > 同一虚基只有一份状态，两条分支各自提出初值会冲突。结合程序说明时，先分别通过左右路径转换为公共基类，再比较同类型地址。
>
> **实战练习**
>
> 分别移除两条虚继承并删掉 D 的根初始化，比较两个编号和地址。
>
> > [!tip]- 验收思路与错误定位
> > 只改一条路径为虚继承时，一条普通路径仍保留独立子对象。要恢复唯一根身份，两条路径都必须共享同一个虚基。逐条转换比直接打印对象首地址更有判别力。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

## 合上代码做一次复盘

**面试问题**　接口中写纯虚析构函数是否也要提供定义？

> [!tip]- 回答与理由
> 若会销毁派生对象，基类析构过程仍要执行。纯虚能让类保持抽象，却不意味着基类部分从析构链消失。可以在类外提供定义，若只想表达抽象行为则让业务函数保持纯虚通常更直接。

**独立练习**　增加一种有费用上限的规则，同时保证原来的遍历逻辑不需要为每个类型写判断。给数量 0、1、4 设置手算预期，写清负数量由谁拒绝。。

> [!success]- 验收与解法
> 把输入检查集中到分发前，明确空交易是否收取固定费。若设上限为 5 且单位费为 2，数量 4 的按量结果为 8，限额结果为 5。先保证乘法不越界，再施加上限。

**下一步**　[CPP-23 把四种强制转换看成四个需要证明的问题](<CPP-23_四种显式类型转换与RTTI边界.md>)。下一课要解决的问题是如何按转换目的选择工具，知道编译器检查到哪一步。

## 第二遍精读与对照实验

建议读完[CPP-26 用 unique_ptr 表达唯一释放责任](<../04_智能指针与现代内存模型/CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

> [!warning] 反例隔离
> 第三个实验刻意缺失析构定义，预期链接失败。先做静态推演，勿把反例放进正常程序。

### 3.0 准备本地实验目录

**步骤 1：创建并进入实验目录**
这一步干什么：创建 `~/cs-lab/cpp-22` 文件夹并进入，用于分别存放本课 3 个独立小实验。

```bash
mkdir -p ~/cs-lab/cpp-22 && cd ~/cs-lab/cpp-22
```

- 参数解释：
  - `mkdir -p`：按需递归创建目录，已存在时不报错。
  - `&& cd`：创建成功后切换当前终端目录至 `~/cs-lab/cpp-22`。
- 预期结果：当前目录切换成功，无报错输出。

---

### 实验 1：对象切片现场复现（`sizeof` 截断与 `vptr` 被重置）

这一实验干什么：对比 `pass_by_value` 和 `pass_by_ref`，亲眼看到派生类独有字段 `extra` 被切掉、`vptr` 退回基类虚表的全过程。

在当前目录新建 `exp1_slicing.cpp`：

```cpp
// 文件名：exp1_slicing.cpp
#include <iostream>
#include <string>

struct SliceableBase {
    int id{1};
    virtual ~SliceableBase() = default;
    virtual std::string info() const {
        return "Base(id=" + std::to_string(id) + ")";
    }
};

struct SliceableDerived : SliceableBase {
    std::string extra{"SECRET_DATA"}; // 派生类独有成员，按值拷贝给基类时将被齐根切掉！
    std::string info() const override {
        return "Derived(id=" + std::to_string(id) + ", extra=" + extra + ")";
    }
};

// 致命陷阱：按值接收基类，实参传入 Derived 时会调用 Base(const Base&)
void pass_by_value(SliceableBase b) {
    std::cout << "  by value (sizeof=" << sizeof(b) << "): " << b.info() << "\n";
}

// 正确做法：按 const 引用传递，只传地址、零拷贝、完整保留原对象 vptr
void pass_by_ref(const SliceableBase& b) {
    std::cout << "  by ref   (sizeof=" << sizeof(b) << "): " << b.info() << "\n";
}

int main() {
    SliceableDerived d;
    std::cout << "sizeof(SliceableBase)    = " << sizeof(SliceableBase) << " B\n";
    std::cout << "sizeof(SliceableDerived) = " << sizeof(SliceableDerived) << " B\n";
    pass_by_value(d);
    pass_by_ref(d);
    return 0;
}
```

**步骤 1：编译实验 1**
这一步干什么：使用 `-Wall -Wextra` 编译，观察编译器面对对象切片时是否会给出任何警告。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_slicing.cpp -o exp1
```
- 参数解释：`-std=c++20` 启用 C++20 标准；`-O2` 二级优化；`-Wall -Wextra` 开启常见与扩展警告；`-o exp1` 指定输出可执行文件名。
- 预期结果：注意！哪怕开了 `-Wall -Wextra`，**编译过程竟然零报错、零警告**。

**步骤 2：运行实验 1**
这一步干什么：运行 `./exp1` 对比按值传参和按引用传参的输出差异。

```bash
./exp1
```
- 预期输出（64 位 Linux 下 `std::string` 通常占 32B）：
```text
sizeof(SliceableBase)    = 16 B
sizeof(SliceableDerived) = 48 B
  by value (sizeof=16): Base(id=1)
  by ref   (sizeof=16): Derived(id=1, extra=SECRET_DATA)
```
- 输出解读：`pass_by_value(d)` 打印出 `Base(id=1)`——不仅 `extra` 丢失，`vptr` 也被重置成 `SliceableBase::vtable`；而 `pass_by_ref(d)` 精准派发到了 `Derived`。

---

### 实验 2：纯虚接口 + `C.67` 禁拷贝 + `clone()` 多态容器

这一实验干什么：使用纯虚接口 `IShape` 堵死切片，并通过 `clone()` 在 `std::vector<std::unique_ptr<IShape>>` 中实现多态深拷贝。

在当前目录新建 `exp2_clone_guard.cpp`：

```cpp
// 文件名：exp2_clone_guard.cpp
#include <iostream>
#include <memory>
#include <vector>

class IShape {
public:
    virtual ~IShape() = default;
    IShape(const IShape&) = delete;            // C.67：禁止拷贝构造与隐式移动
    IShape& operator=(const IShape&) = delete; // C.67：禁止拷贝赋值，防部分赋值
    virtual double area() const = 0;
    virtual std::unique_ptr<IShape> clone() const = 0;
protected:
    IShape() = default;
};

class Circle final : public IShape {
    double r_;
public:
    explicit Circle(double r) : r_(r) {}
    double area() const override { return 3.14159 * r_ * r_; }
    std::unique_ptr<IShape> clone() const override { return std::make_unique<Circle>(r_); }
};

int main() {
    std::vector<std::unique_ptr<IShape>> canvas;
    canvas.push_back(std::make_unique<Circle>(2.0));
    canvas.push_back(canvas[0]->clone());
    // IShape s = *canvas[0]; // 取消注释可验证编译期拦截！
    for (const auto& shape : canvas) {
        std::cout << "Circle area = " << shape->area() << "\n";
    }
    return 0;
}
```

**步骤 1：编译实验 2**
这一步干什么：编译 `exp2_clone_guard.cpp` 生成 `exp2`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_clone_guard.cpp -o exp2
```
- 参数解释：编译参数含义同实验 1，`-o exp2` 指定生成可执行文件 `exp2`。
- 预期结果：编译零警告通过。

**步骤 2：运行实验 2**
这一步干什么：执行 `./exp2`，验证 `clone()` 多态深拷贝结果。

```bash
./exp2
```
- 预期输出：
```text
Circle area = 12.5664
Circle area = 12.5664
```
- 输出解读：`canvas[0]->clone()` 在不知具体子类的前提下，成功复制出独立的新 `Circle` 对象。

**步骤 3：取消注释触发编译期拦截**
这一步干什么：取消 `// IShape s = *canvas[0];` 注释并重新编译，验证双重防御效果。

```bash
g++ -std=c++20 -Wall -Wextra exp2_clone_guard.cpp -o exp2
```
- 参数解释：去掉 `-O2` 加快报错检查，其余选项不变。
- 预期输出（报错核心片段）：
```text
error: cannot declare variable 's' to be of abstract type 'IShape'
error: use of deleted function 'IShape::IShape(const IShape&)'
```
- 输出解读：编译器同时以“抽象类不可实例化”和“拷贝构造已删除”两道红牌拦截切片。测完记得恢复注释。

---

### 实验 3：纯虚析构未写函数体的“编译过、链接挂”实验

这一实验干什么：验证只写 `virtual ~Marker() = 0;` 不写实现体时，为什么生成 `.o` 编译阶段能通过，直到最终链接才报错。

在当前目录新建 `exp3_pure_dtor.cpp`：

```cpp
// 文件名：exp3_pure_dtor.cpp
#include <iostream>

struct Marker {
    virtual ~Marker() = 0; // 只声明纯虚析构，故意不写类外定义！
};
// 第 3 步取消下面这行注释即可修复链接错误：
// inline Marker::~Marker() = default;

struct Impl : Marker {
    ~Impl() override { std::cout << "~Impl()\n"; }
};

int main() { Impl obj; return 0; }
```

**步骤 1：仅编译生成目标文件（不链接）**
这一步干什么：加 `-c` 参数让 `g++` 只编译生成 `.o` 目标文件，观察此时是否报错。

```bash
g++ -std=c++20 -c exp3_pure_dtor.cpp -o exp3.o
```
- 参数解释：`-c` 表示只执行预处理、编译和汇编，生成可重定位目标文件 `exp3.o`，**跳过链接阶段**；`-o exp3.o` 指定输出文件。
- 预期结果：**编译成功，零报错**！生成 `exp3.o` 时只需知道 `Marker::~Marker()` 签名就能生成未定址符号引用。

**步骤 2：执行链接阶段生成可执行文件**
这一步干什么：把 `exp3.o` 送给链接器生成最终程序 `exp3`，观察链接报错。

```bash
g++ exp3.o -o exp3
```

- 参数解释：直接传入 `.o` 文件时，`g++` 调用底层链接器 `ld` 解析所有未定址符号并合并标准库。
- 预期输出（报错核心片段）：
```text
undefined reference to `Marker::~Marker()'
collect2: error: ld returned 1 exit status
```
- 输出解读：链接器在所有 `.o` 里找不到 `Marker::~Marker()` 的机器码实现，最终报错退出！

**步骤 3：补上 `inline Marker::~Marker() = default;` 后重新编译链接**
这一步干什么：取消源码第 8 行的注释，一次性编译链接并运行验证通过。

```bash
g++ -std=c++20 exp3_pure_dtor.cpp -o exp3
```

```bash
./exp3
```

- 预期输出：`~Impl()`，程序正常退出。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能从字节截断与 `vptr` 被构造函数重置两方面，讲清对象切片的完整原理
- [ ] 已在本地独立跑通 `exp1`、`exp2`、`exp3`，亲手验证过“编译过、链接挂”的纯虚析构现象
- [ ] 牢记多态基类三件套：`public virtual` 析构、禁用拷贝（`C.67`）、容器一律存 `unique_ptr<Base>`

## 规则依据

[C++20 工作草案 N4861 · class.abstract](https://github.com/cplusplus/draft/blob/n4861/source/classes.tex#L4105)　核对要点为抽象类与纯虚最终覆盖者。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-21_虚函数表vtable与vptr内存布局]]
- **下一课**　[[CPP-23_四种显式类型转换与RTTI边界]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

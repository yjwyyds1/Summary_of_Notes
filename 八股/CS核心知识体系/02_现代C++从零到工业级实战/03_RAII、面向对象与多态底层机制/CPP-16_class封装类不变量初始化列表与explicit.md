---
id: CPP-16
title: class 封装、类不变量、初始化列表与 explicit
aliases:
  - CPP-16
  - 类不变量
  - 成员初始化列表
  - explicit
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 4, 22, 23"
  - "《C++ Core Guidelines》C.2, C.46, C.49"
  - "《C++ Primer (5th)》Ch.7"
prerequisites:
  - "[[CPP-06_函数传参值与引用及悬空引用灾难]]"
  - "[[CPP-09_struct打包enum_class与结构化绑定]]"
  - "[[CPP-10_指针引用与const三层只读边界]]"
status: todo
estimated_minutes: 30
tags:
  - cpp
  - oop
  - encapsulation
  - initializer-list
  - explicit
---

# CPP-16　让一笔订单只能处于允许的状态

第 12 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-17](<CPP-17_析构拷贝控制与三五零法则.md>)

**学完要能做到**　定义类、初始化成员、阻止意外转换并维护不变量。

**先修**　[CPP-06 把解析、校验与更新拆成函数](<../01_零基础起步与核心语法/CPP-06_函数传参值与引用及悬空引用灾难.md>) · [CPP-09 把方向、价格和数量放在同一条记录里](<../02_复合类型、借用视图与内存生命周期/CPP-09_struct打包enum_class与结构化绑定.md>) · [CPP-10 空指针、别名与只读边界](<../02_复合类型、借用视图与内存生命周期/CPP-10_指针引用与const三层只读边界.md>)

## 先解决一个问题

已有数量为 10 的订单，申请扣减 11。若先扣减再返回失败，调用者听到了“没有成交”，对象里却留下了负数。现在要把规则集中在订单类型内部。要求从创建成功直到对象被销毁，剩余量始终非负。把各个公开操作结束时都必须成立的约定叫作类不变量。

### 把数据和允许的动作写在一起

class 与 struct 都可以定义成员变量和成员函数。本课用 class 的默认私有访问隐藏 remaining_，在 public 下声明使用者可以调用的接口。每个 Order 都有自己的 remaining_。调用 a.fill(2) 时，函数中的成员名指向对象 a 的字段，调用 b.fill(2) 则作用于 b。成员函数末尾的 const 表示经这个接口不会修改普通成员，因此只读订单也可以查询剩余量。

### 构造函数在调用前建立什么

与类同名、没有返回类型的函数是构造函数。冒号后写 remaining_(initial) 表示用给定值直接初始化成员，然后进入花括号中的构造函数体。若仅在函数体内赋值，成员在此之前就已经按自己的规则初始化了，这对引用、const 字段和没有默认构造的成员尤其重要。explicit 可以阻止普通整数在某些调用中悄悄变成一笔订单。构造遇到无效数量时，本节用 throw 报告失败，控制流转移到匹配的 catch。调用方不会得到一个已成功构造的非法订单。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["原始数量"] --> N1["构造检查"] --> N2["尝试成交"] --> N3["读回剩余数量"]
```

| 操作 | 检查顺序 | 剩余量 |
| --- | --- | --- |
| 构造10 | 数量非负 | 10 |
| 申请11 | 超过剩余量 | 拒绝仍为10 |
| 申请3 | 满足范围 | 7 |
| 申请负数 | 拒绝非法请求 | 7 |
| 申请7 | 允许全部成交 | 0 |

### 对照代码读懂每一步

class 默认把成员设为私有。public 后列出外部可以使用的操作。与类型同名且没有返回类型的是构造函数，小括号后的冒号引出成员初始化。这里 throw 表示拒绝创建无效订单，本课先跟踪合法输入，异常怎样传递在第 15 课展开。remaining 后面的 const 表示查询不会通过当前对象修改普通成员。

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <stdexcept>
class Order {
    int remaining_;

  public:
    explicit Order(int initial) : remaining_(initial) {
        if (initial < 0)
            throw std::invalid_argument("quantity");
    }
    int remaining() const {
        return remaining_;
    }
    bool fill(int n) {
        if (n <= 0 || n > remaining_)
            return false;
        remaining_ -= n; // 验证完成后才提交。
        return true;
    }
};
int main() {
    // 用 11 测试超过余额的请求，检查失败发生在扣减以前。
    Order a{10};
    bool ok = a.fill(11);
    assert(!ok && a.remaining() == 10);
    ok = a.fill(3);
    assert(ok && a.remaining() == 7);
    try {
        Order bad{-1};
        return 1;
    } catch (const std::invalid_argument &) {
        return 0;
    }
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 多个成员如何安排依赖

若订单同时保存初始量和剩余量，并希望用初始成员初始化剩余成员，应先在类定义中声明初始成员。真正的初始化顺序依照成员声明顺序，与冒号列表的书写顺序不同。把列表也按声明顺序排列，可以减少误读并配合编译器重排告警。构造结束后，别向外部返回可写的数量引用，否则调用方仍可绕过验证。

### 为什么检查要在减法以前

检查 n 大于零并且不超过 remaining_ 后再减，差值必然落在零到旧余额之间。若先做减法，再检查是否为负，极端负输入还可能在检查之前引发算术溢出。用不变量推导运算范围，比计算完成后补救更可靠。

### 把本课用在回放程序里

用成员函数维护有效状态，演练拒绝一次更新。 [查看分步任务与验收样本](<../行情回放实践.md>)

### 初始化顺序从哪里看

| 阶段 | 顺序来源 | 验证方法 |
| --- | --- | --- |
| 虚基类 | 最派生对象负责，按规定的继承图顺序 | 后续多继承实验单独观察 |
| 直接基类 | 基类列表书写顺序 | 交换初始化列表不会改变它 |
| 非静态数据成员 | 成员在类中的声明顺序 | 用每个成员自己的构造日志验证 |
| 构造函数体 | 上述初始化之后 | 体内赋值无法补救引用成员没有初始化 |

## 用同一条规则解释更多情况

先尝试回答“类有私有字段就自动保证正确了吗？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P041

把剩余数量从公开字段移入私有成员，说明哪一步开始能保证拒绝超量请求。

> [!example]- 类与不变量 · Structures and Classes
> C++20 · 已编译运行
>
> **机制与边界**
>
> struct 默认公开，class 默认私有，继承默认访问也相应不同。对余额类型隐藏字段，构造及扣款后都要保持非负，失败时验证原值。
>
> 私有状态只由少数入口改变，检查可集中在改变之前。先拒绝负数和超额请求，后执行减法，可同时避免把负扣款当充值和产生负余额。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["余额10"]
>     N0 --> N1["检查请求11"]
>     N1 --> N2["拒绝保持10"]
>     N2 --> N3["取3剩7"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 私有状态只由少数入口改变，检查可集中在改变之前。
> class Wallet {
>     int n = 10;
>
>   public:
>     bool take(int v) {
>         if (v < 0 or v > n)
>             return false;
>         n -= v;
>         return true;
>     }
>     int left() const {
>         return n;
>     }
> };
>
> int main() {
>     // 先测试拒绝路径，因为错误地先扣款再返回也会产生 false。
>     Wallet w;
>     // 预期结果　拒绝 11 后余额仍为 10，取 3 剩 7
>     assert(!w.take(11) && w.left() == 10);
>
>     assert(w.take(3) && w.left() == 7);
> }
> ```
>
> **预期结果**　拒绝 11 后余额仍为 10，取 3 剩 7。
>
> **面试自测**
>
> **封装如何降低测试成本？**
>
> > [!answer]- 展开参考回答
> > 私有状态只由少数入口改变，检查可集中在改变之前。结合程序说明时，先测试拒绝路径，因为错误地先扣款再返回也会产生 false。
>
> **实战练习**
>
> 用 0、负一、全额、已空账户四个场景验收，并明确零额交易语义。
>
> > [!tip]- 验收思路与错误定位
> > 先尝试取负数，再提取余额全部金额，最后再取一元。三次返回应是假、真、假，余额依次保持、清零、保持零。只检查最终余额无法证明中间行为正确。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P002 核心语言与类型建模](<../07_语言与工具扩展/P002_核心语言与类型建模.md#P002>)　若价格与数量都用 int，交换两个参数后总价仍可能正确。给两者各建一个类型，让编译器拒绝交换。
- [P037 前置声明与完整类型](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-02_头文件卫哨翻译单元与ODR规则.md#P037>)　给订单类增加一个只保存地址的协作者。比较声明指针、按值保存和访问成员分别需要多少类型信息。

## 合上代码做一次复盘

**面试问题**　类有私有字段就自动保证正确了吗？

> [!tip]- 回答与理由
> 私有访问缩小了可写路径，但构造、复制、赋值和所有修改接口都要保持规则。如果增加一个公开 set_remaining 而没有校验，就需要重新证明新路径。测试至少覆盖成功变化、失败不变和连续多次操作。

**独立练习**　增加 cancel 操作，并约定取消后禁止继续成交。分别记录剩余数量和状态。测试取消已成交一部分的订单，随后再尝试扣款。。

> [!success]- 验收与解法
> 剩余量与能否继续成交是两个维度。取消后保留未成交数量，将状态设置为已取消。重复取消的返回语义可以自行定义，但不能重复扣量。查询接口不能给调用方提供修改内部字段的路径。

**下一步**　[CPP-17 对象离开作用域时，谁应该留下、谁应该释放](<CPP-17_析构拷贝控制与三五零法则.md>)。下一课要解决的问题是如何区分析构、复制构造和复制赋值，按资源语义选择特殊成员。

## 第二遍精读与对照实验

建议读完[CPP-18 std::move 到底改变了什么](<CPP-18_左右值分类移动构造与std_move真相.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

请按顺序完成以下 3 个独立短实验，每个实验只验证一个核心机制。

### 3.1 准备实验目录

**步骤 1：创建本课专属实验目录**

```bash
mkdir -p ~/cs-lab/cpp-16
```

- `mkdir -p`：`mkdir` 创建目录，`-p` 递归创建不存在的父目录且目录已存在时不报错；`~` 代表当前用户家目录。

**步骤 2：进入实验目录**

```bash
cd ~/cs-lab/cpp-16
```

- `cd`：切换当前工作目录到刚建好的实验目录。

---

### 3.2 实验 1：对比初始化列表与函数体赋值的构造次数

把下面的代码保存为 `exp1_init_list.cpp`（验证“阶段一初始化”与“阶段二赋值”的真实调用链）：

```cpp
#include <iostream>
#include <string>
#include <utility>

struct Tracker {
    std::string val;
    Tracker() { std::cout << "  [Tracker] 1. Default Ctor\n"; }
    explicit Tracker(std::string v) : val(std::move(v)) {
        std::cout << "  [Tracker] Direct Ctor(" << val << ")\n";
    }
    Tracker& operator=(const std::string& v) {
        val = v;
        std::cout << "  [Tracker] 2. operator=(" << val << ")\n";
        return *this;
    }
};

class BadInit {
    Tracker t_;
public:
    // t_ 未出现在初始化列表 -> 阶段一自动调 Default Ctor，阶段二再调 operator=
    explicit BadInit(const std::string& s) { t_ = s; }
};

class GoodInit {
    Tracker t_;
public:
    // t_ 直接在初始化列表原地构造 -> 按值传参后 move，零多余操作
    explicit GoodInit(std::string s) : t_(std::move(s)) {}
};

int main() {
    std::cout << "--- BadInit ---\n";
    BadInit b("hello");
    std::cout << "--- GoodInit ---\n";
    GoodInit g("world");
    return 0;
}
```

**步骤 1：编译 `exp1_init_list.cpp`**

```bash
g++ -std=c++20 -Wall -Wextra exp1_init_list.cpp -o exp1
```

- `g++`：GCC 编译器前端；`-std=c++20` 启用 C++20 标准；`-Wall -Wextra` 开启常用与额外警告。
- `-o exp1`：指定输出可执行文件名为 `exp1`（不加默认生成 `a.out`）；成功编译无输出。

**步骤 2：运行 `exp1` 并观察输出**（`./` 表示执行当前目录下的可执行文件）

```bash
./exp1
```

```text
--- BadInit ---
  [Tracker] 1. Default Ctor
  [Tracker] 2. operator=(hello)
--- GoodInit ---
  [Tracker] Direct Ctor(world)
```

- `BadInit` 输出两行：先在阶段一隐式跑了 `Default Ctor`，进入函数体后再跑 `operator=` 覆写。
- `GoodInit` 仅输出一行：在阶段一直接就地构造完成，彻底省掉空构造和二次赋值。

---

### 3.3 实验 2：验证成员声明顺序决定构造/析构顺序

把下面的代码保存为 `exp2_init_order.cpp`，故意把初始化列表顺序写反，并用 `-Wreorder` 抓出它：

```cpp
#include <iostream>
#include <string>

struct Probe {
    std::string name;
    explicit Probe(std::string n) : name(std::move(n)) {
        std::cout << "  [+] Construct " << name << "\n";
    }
    ~Probe() {
        std::cout << "  [-] Destruct  " << name << "\n";
    }
};

class OrderDemo {
    Probe first_;   // 声明顺序第 1 位
    Probe second_;  // 声明顺序第 2 位
public:
    // 故意在初始化列表中先写 second_、再写 first_
    OrderDemo() : second_("second_"), first_("first_") {}
};

int main() {
    OrderDemo obj;
    return 0;
}
```

**步骤 1：开启 `-Wreorder` 编译 `exp2_init_order.cpp`**

```bash
g++ -std=c++20 -Wall -Wextra -Wreorder exp2_init_order.cpp -o exp2
```

- `-Wreorder`：专门检查“初始化列表书写顺序与类内声明顺序不一致”的警告开关（其余参数同实验 1）。

```text
exp2_init_order.cpp:19:11: warning: 'OrderDemo::second_' will be initialized after [-Wreorder]
exp2_init_order.cpp:18:11: warning:   'Probe OrderDemo::first_' [-Wreorder]
```

**步骤 2：运行 `exp2` 验证实际构造与析构顺序**

```bash
./exp2
```

```text
  [+] Construct first_
  [+] Construct second_
  [-] Destruct  second_
  [-] Destruct  first_
```

- 哪怕列表里把 `second_` 写在前面，实际构造依然严格按类内声明顺序 `first_` → `second_`，析构严格逆序 `second_` → `first_`。

---

### 3.4 实验 3：验证 `explicit` 拦截与委托构造守卫类不变量

把下面的代码保存为 `exp3_explicit_invariant.cpp`：

```cpp
#include <cstdint>
#include <iostream>
#include <stdexcept>

class SafeSize {
    std::size_t n_;
public:
    explicit SafeSize(std::size_t n) : n_(n) {}
    std::size_t value() const noexcept { return n_; }
};

class PortRange {
    uint16_t begin_{1024}; // NSDMI 类内默认初始值
    uint16_t end_{65535};
public:
    PortRange(uint16_t begin, uint16_t end) : begin_(begin), end_(end) {
        if (begin_ == 0 || begin_ > end_) {
            throw std::invalid_argument("invalid port range");
        }
    }
    // 委托给主构造函数，复用不变量校验逻辑
    explicit PortRange(uint16_t single) : PortRange(single, single) {}
    explicit operator bool() const noexcept { return begin_ <= end_; }
    uint16_t begin() const noexcept { return begin_; }
    uint16_t end() const noexcept { return end_; }
};

void reserve_mem(SafeSize s) { std::cout << "Reserved: " << s.value() << " bytes\n"; }

int main() {
    // reserve_mem(4096);        // 取消注释将报错: 禁止 int 隐式转 SafeSize
    reserve_mem(SafeSize{4096}); // 显式直接列表初始化，放行

    PortRange p(8080);
    if (p) {                     // 布尔上下文放行 explicit operator bool()
        std::cout << "PortRange: [" << p.begin() << ", " << p.end() << "]\n";
    }
    // int x = p + 1;            // 取消注释将报错: 禁止 bool 提升为 int 参与运算
    return 0;
}
```

**步骤 1：编译 `exp3_explicit_invariant.cpp`**（参数含义同实验 1）

```bash
g++ -std=c++20 -Wall -Wextra exp3_explicit_invariant.cpp -o exp3
```

**步骤 2：运行 `exp3` 验证输出**

```bash
./exp3
```

```text
Reserved: 4096 bytes
PortRange: [8080, 8080]
```

> 试着取消 `reserve_mem(4096);` 或 `int x = p + 1;` 的注释后重新编译，编译器会在编译期直接拦下这两类隐式转换 Bug。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能用“是否存在类不变量”准确判断一个类型该写成 `struct` 还是 `class`
- [ ] 已在本地分步跑通 `exp1`、`exp2`、`exp3`，亲眼观察初始化列表减少开销、声明顺序与 `-Wreorder` 警告
- [ ] 牢记单参数构造函数与 `operator bool()` 默认加 `explicit` 的工程规范

## 规则依据

[C++20 工作草案 N4861 · class.base.init](https://github.com/cplusplus/draft/blob/n4861/source/classes.tex#L5604)　核对要点为成员初始化遵循声明顺序。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-11_四大存储期与vector扩容引用失效]]
- **下一课**　[[CPP-17_析构拷贝控制与三五零法则]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

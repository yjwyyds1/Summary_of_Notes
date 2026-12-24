---
id: CPP-29
title: 临时对象延长与 RVO/NRVO 必消拷贝
aliases:
  - CPP-29
  - RVO
  - NRVO
  - 返回值优化
  - 拷贝消除
  - 临时对象生命周期延长
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《C++17 - The Complete Guide》Ch.13"
  - "《Effective Modern C++》Item 25"
  - "《Inside The C++ Object Model》Ch.2.3"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-17_析构拷贝控制与三五零法则]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - cpp17
  - rvo
  - nrvo
  - copy-elision
  - lifetime-extension
  - interview-high-freq
---

# CPP-29　返回一个大对象为什么可能没有复制

第 29 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-30](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-30_类模板特化偏特化与非类型模板参数.md>)

**学完要能做到**　区分直接构造结果、可选的具名返回值优化与临时寿命延长。

**先修**　[CPP-11 地址还在，对象还在吗](<../02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>) · [CPP-17 对象离开作用域时，谁应该留下、谁应该释放](<../03_RAII、面向对象与多态底层机制/CPP-17_析构拷贝控制与三五零法则.md>) · [CPP-18 std::move 到底改变了什么](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>)

## 先解决一个问题

函数读取一批行情后需要交给调用者。有人担心返回 vector 很贵，打算返回局部 vector 的引用。这样的改动把可由编译器和类型系统处理的成本问题变成了确定的寿命问题。我们先给三种写法分类，看看它们分别在什么时候生成结果对象。

### 直接返回同类型纯右值

设返回类型为 Ticket，函数体写 return Ticket{7}。从 C++17 起，在满足同类型等前提的这种场景中，可以把纯右值理解为直接初始化最终结果。没有一个必须先创建再移动的独立源对象。下面的 Ticket 显式删除了复制和移动构造，工厂依旧能正常构造结果。可访问且未删除的析构等要求仍然存在。这个规则不能不加条件地推广到返回基类子对象或不同类型的转换。

### 返回具名局部对象

若先写 Ticket t{7} 再 return t，涉及具名返回值优化 NRVO。满足条件时实现可以让 t 和返回结果表示同一个对象，但语言不保证这次一定省略。要保证未省略的路径也合法。若类型可移动，返回符合条件的局部对象时编译器可以按相应规则尝试移动。主动写 return std::move(t) 常会让表达式不再符合 NRVO 的名字条件。用不可移动的 Ticket 做反例时要把无法编译的版本单独放在草稿中。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["返回同型纯右值"] --> N1["构造最终对象"] --> N2["局部常引用延长另一临时量"]
```

| 表达式 | 结果建立方式 | 能否依赖 |
| --- | --- | --- |
| return Ticket{7} | 同类型直接初始化 | 本例可以 |
| return t | 具名对象可能省略 | 需保证后备路径合法 |
| return std::move(t) | 显式将亡值 | 通常放弃 NRVO 机会 |
| 返回局部引用 | 没有交出拥有对象 | 调用结束后失效 |

### 对照代码读懂每一步

尝试把直接返回改成先声明具名 Ticket 再返回。具名返回值优化是可选的，必须先有合法的后备路径。禁止复制与移动的类型恰好让这种区别暴露在编译阶段。临时对象延寿只适用于规定的初始化形式，不能通过再转手一层引用反复续期。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 语言规则速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::move(x)` | `<utility>`（C++11） | 无条件将左值 `x` 转为右值引用（`xvalue`），本身不移动数据。 | **核心避坑**：`return std::move(local);` 会让返回表达式不再是单纯局部对象名，**破坏 NRVO**，触发 `-Wpessimizing-move` 警告，多出一次不必要的移动与空对象析构。 |
| `std::string`（构造 / 拷贝 / 移动 / 析构） | `<string>`（C++98 / C++11） | 实验中作为 `Probe` 与 `Guard` 的内部载荷，观察被移动后原对象内容变空（未指定但有效）及析构地址。 | 不要通过移动后源字符串为空来当作通用语言保证。 |
| `std::cout` | `<iostream>`（C++98） | 打印 `this` 与 `&nm`/`&p1` 地址，肉眼核对对象是否在调用方槽位原地构造。 | 具体栈地址因 ASLR 每次不同，重点看**是否重合**。 |
| `assert(expr)` | `<cassert>`（C++98） | 运行期断言宏；定义 `NDEBUG` 时会失效。 | 本课主实验依赖断言核对 `t.id == 7 && local.id == 9`。 |
| 强制拷贝消除（URVO） vs 可选 NRVO | 核心语义（**C++17** 起） | 返回同类型纯右值 `return T{...};` 时，**C++17+** 保证直接初始化目标对象（即使 `= delete` 了拷贝和移动构造也能过编译）；返回具名局部变量 `return p;`（NRVO）仍为**可选优化**，必须保留合法移动/拷贝构造。 | **C++14 及以前**纯右值 `return Ticket{7}` 也要求拷贝/移动构造可访问；临时对象绑定 `const T&`/`T&&` 可延寿到该引用作用域结束，但**跨函数返回引用不接力延寿**。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准；本课所有实验均只需 **C++17**（`-std=c++17`）即可通过强制拷贝消除。 | 若切到 `-std=c++14`，主实验 `make_ticket()` 会因拷贝/移动已删除而编译失败。 |
| `-O2` / `-Wall -Wextra` | 二级优化与全面警告。 | `-Wall` 会激活 `-Wpessimizing-move`，自动提醒 `exp2_nrvo.cpp` 中故意写错的 `return std::move(p);` 会阻止拷贝消除。 |
| `-o <file>` / `mkdir -p` / `cd` / `./` | 指定输出可执行文件名、递归建目录、切换目录、执行当前目录程序。 | 另可自行尝试 `-fno-elide-constructors`（GCC/Clang 开关）观察可选 NRVO 关闭时的后备移动路径，但该开关在 C++17+ 下不会取消强制 URVO。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
struct Ticket {
    int id;
    explicit Ticket(int n) : id(n) {
    }
    Ticket(const Ticket &) = delete;
    Ticket(Ticket &&) = delete;
};
Ticket make_ticket() {
    return Ticket{7};
}
int main() {
    // 返回类型和纯右值类型一致，复制和移动构造均被禁用。
    Ticket t = make_ticket(); // 不要求中间对象具备移动能力。
    const Ticket &local = Ticket{9};
    assert(t.id == 7 && local.id == 9);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 引用能延长哪些临时对象的寿命

局部 const Ticket& ref=Ticket{9} 直接绑定该临时对象，本例让目标持续到局部引用作用域末尾。若临时对象先绑定到函数引用参数，函数再原样返回该引用，通常只能持续到包含调用的完整表达式结束。第二条引用不会接力延寿。对于 string_view 这类普通对象，保存它也不会自动延长底层临时字符串的寿命。

### 所谓隐藏结果地址是不是所有平台都一样

某些 ABI 会让调用者提供结果存储地址，让被调函数直接在那里构造对象。小对象可能通过寄存器返回。可以用汇编验证当前配置，但从 C++ 源码首先判断的是对象与初始化语义。不能把某种返回寄存器或栈位置当成标准保证。

### 返回语句和调用方一起读

| 返回形式 | C++20 处理重点 | 容易忽视的问题 |
| --- | --- | --- |
| return T{} | 同类型纯右值直接初始化 | 析构函数仍须可访问且未删除 |
| return local | 符合条件时允许 NRVO | 没有省略时也要有合法初始化路径 |
| return move(local) | 该表达式不满足具名返回优化形式 | 通常多一次不必要的显式转换 |
| 返回局部对象引用 | 函数结束后对象已销毁 | 不能靠调用者的 const 引用续命 |

## 合上代码做一次复盘

**面试问题**　关闭优化是否会重新出现所有复制？

> [!tip]- 回答与理由
> 低优化并不取消语言语义。编译器的禁用可选省略选项可以帮助观察某些 NRVO 后备路径，却不会把 C++17 的直接初始化强行改回旧式的中间对象复制。先检查例子是否真的具备可选省略条件。

**独立练习**　把可移动的计数探针放入三个工厂，分别直接返回临时、返回具名局部、显式移动局部。记录普通构造、移动、复制和析构次数。。

> [!success]- 验收与解法
> 按工厂分别清零，保证结果对象退出作用域后再读取最后的析构次数。第一种应验证无需移动的同类型直接构造，第二种允许实现差异。第三种即使观察到移动也不能说明主动 move 是必要优化。

**下一步**　[CPP-30 让类型和长度成为编译期参数](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-30_类模板特化偏特化与非类型模板参数.md>)。下一课要解决的问题是如何从数组长度推导走到主模板、偏特化与全特化。

## 第二遍精读与对照实验

建议读完[CPP-31 把调用者的左右值语义传到下一层](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-31_万能引用引用折叠与std_forward完美转发.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

### 3.1 环境准备（单条命令拆解）

#### 步骤 1：创建本课实验目录
```bash
mkdir -p ~/cs-lab/cpp-29
```
- `mkdir`：创建目录；`-p`：自动补建父目录，目录已存在不报错；`~/cs-lab/cpp-29`：目标实验路径。
- **预期输出**：无输出且退出码为 `0`。

#### 步骤 2：进入实验目录
```bash
cd ~/cs-lab/cpp-29
```
- `cd`：切换当前终端工作路径到 `~/cs-lab/cpp-29`。
- **预期输出**：终端当前路径切换至 `~/cs-lab/cpp-29`。

### 3.2 实验 1：验证 C++17 强制拷贝消除（URVO）

将下面代码保存为 `exp1_urvo.cpp`。它演示一个**同时禁用拷贝和移动构造**的类，在 C++17/20 下依然能按值返回且地址完全重合。

```cpp
#include <iostream>

struct NonMovable {
    int code;
    explicit NonMovable(int c) : code(c) {
        std::cout << "[Ctor] code=" << code << " @ " << this << "\n";
    }
    NonMovable(const NonMovable&) = delete; // 彻底禁止拷贝
    NonMovable(NonMovable&&) = delete;      // 彻底禁止移动
};

NonMovable make_urvo() {
    return NonMovable{200}; // C++17 起直接透传初始化配方到调用方槽位
}

int main() {
    NonMovable nm = make_urvo();
    std::cout << "main &nm  = " << &nm << ", code = " << nm.code << "\n";
    return 0;
}
```

#### 步骤 1：编译实验 1 源码
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_urvo.cpp -o exp1_urvo
```
- `g++`：GNU C++ 编译器；`-std=c++20`：启用 C++20 标准；`-O2`：二级优化；`-Wall -Wextra`：开启常见警告；`-o exp1_urvo`：指定输出可执行文件名。
- **预期输出**：无报错无警告，生成 `exp1_urvo`。

#### 步骤 2：运行实验 1 程序
```bash
./exp1_urvo
```
- `./exp1_urvo`：运行当前目录下的 `exp1_urvo` 程序。
- **预期输出与字段解读**：
```text
[Ctor] code=200 @ 0x7fff5a2b1010
main &nm  = 0x7fff5a2b1010, code = 200
```
- 两次打印的地址（虽然每次运行具体值不同）**必然完全一致**，证明对象直接在 `main` 的 `nm` 槽位原地构造，0 拷贝 0 移动。

---

### 3.3 实验 2：对比 `return p`（NRVO）与 `return std::move(p)`（负优化）

新建 `exp2_nrvo.cpp`，用带构造/移动/析构日志的 `Probe` 类，直观对比两种写法到底差了多少次搬运。

```cpp
#include <iostream>
#include <string>
#include <utility>

struct Probe {
    std::string tag;
    explicit Probe(std::string t) : tag(std::move(t)) {
        std::cout << "  [Ctor]     " << tag << " @ " << this << "\n";
    }
    Probe(const Probe& o) : tag(o.tag) { std::cout << "  [CopyCtor] " << tag << "\n"; }
    Probe(Probe&& o) noexcept : tag(std::move(o.tag)) {
        std::cout << "  [MoveCtor] " << tag << " @ " << this << "\n";
    }
    ~Probe() { std::cout << "  [Dtor]     " << tag << " @ " << this << "\n"; }
};

Probe good_nrvo() {
    Probe p("GoodNRVO");
    return p; // 正解：直接写局部对象名，触发 NRVO
}

Probe bad_move() {
    Probe p("BrokenNRVO");
    return std::move(p); // 反例：画蛇添足，亲手扼杀 NRVO！
}

int main() {
    std::cout << "--- 1. Good NRVO ---\n";
    { Probe p1 = good_nrvo(); std::cout << "  main &p1 @ " << &p1 << "\n"; }
    std::cout << "--- 2. Broken NRVO ---\n";
    { Probe p2 = bad_move();  std::cout << "  main &p2 @ " << &p2 << "\n"; }
    return 0;
}
```

#### 步骤 1：编译实验 2 源码

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_nrvo.cpp -o exp2_nrvo
```

- 在 `-Wall` 下，GCC/Clang 往往会直接对 `return std::move(p);` 发出 `-Wpessimizing-move` 警告，提醒你这行代码正在阻止拷贝消除，可放心忽略该特意制造的演示警告并继续运行。
- **预期输出**：可能看到一条 `warning: moving a local object in a return statement prevents copy elision [-Wpessimizing-move]`，随后成功生成 `exp2_nrvo`。

#### 步骤 2：运行实验 2 程序

```bash
./exp2_nrvo
```

- **预期输出与字段解读**：

```text
--- 1. Good NRVO ---
  [Ctor]     GoodNRVO @ 0x7fff...20
  main &p1 @ 0x7fff...20
  [Dtor]     GoodNRVO @ 0x7fff...20
--- 2. Broken NRVO ---
  [Ctor]     BrokenNRVO @ 0x7fff...a0
  [MoveCtor] BrokenNRVO @ 0x7fff...20
  [Dtor]      @ 0x7fff...a0
  main &p2 @ 0x7fff...20
  [Dtor]     BrokenNRVO @ 0x7fff...20
```

- **第一组（Good NRVO）**：只有 1 次 `[Ctor]` 和 1 次 `[Dtor]`，且地址全部重合在 `...20`，真正的零拷贝零移动。
- **第二组（Broken NRVO）**：`[Ctor]` 建在了被调函数自己的地址 `...a0`，接着多出 1 次 `[MoveCtor]` 搬到 `...20`，而且 `...a0` 处还多出 1 次被掏空后的 `[Dtor]`（它的 `tag` 已变成空字符串）。

---

### 3.4 实验 3：验证临时对象生命周期延长

新建 `exp3_lifetime.cpp`，观察不绑定引用时的即时析构 vs 直接绑定 `const T&` 或 `T&&` 时的寿命延长。

```cpp
#include <iostream>
#include <string>

struct Guard {
    std::string label;
    explicit Guard(std::string l) : label(std::move(l)) {
        std::cout << "  [Ctor] " << label << "\n";
    }
    ~Guard() { std::cout << "  [Dtor] " << label << "\n"; }
};

int main() {
    std::cout << "1. Normal temporary:\n";
    Guard("TempOnly"); // 没被局部引用接住，分号处立刻死亡！
    std::cout << "   After semicolon\n";

    std::cout << "2. Extended by T&&:\n";
    {
        Guard&& ref = Guard("Extended"); // 直接绑定，寿命延长到当前 } 结束
        ref.label += "_Modified";        // T&& 还支持就地修改临时对象
        std::cout << "   Inside scope: " << ref.label << "\n";
    }
    std::cout << "   After scope\n";
    return 0;
}
```

#### 步骤 1：编译实验 3 源码

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_lifetime.cpp -o exp3_lifetime
```

- 参数含义同前，生成 `exp3_lifetime`。

#### 步骤 2：运行实验 3 程序

```bash
./exp3_lifetime
```

- **预期输出与字段解读**：

```text
1. Normal temporary:
  [Ctor] TempOnly
  [Dtor] TempOnly
   After semicolon
2. Extended by T&&:
  [Ctor] Extended
   Inside scope: Extended_Modified
  [Dtor] Extended_Modified
   After scope
```

- 第 1 组里，`[Dtor] TempOnly` 打印在 `After semicolon` **之前**，说明临时对象一过分号就死了。
- 第 2 组里，`[Dtor] Extended_Modified` 一直推迟到打印完 `Inside scope`、退出 `{}` 时才触发，且 `After scope` 在它之后输出，精准验证了寿命延长规则。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能用栈帧图向别人讲清 `sret` 隐藏指针是如何消除返回值拷贝与移动的，并能准确区分 URVO 与 NRVO。
- [ ] 已分别运行 `exp1_urvo.cpp`、`exp2_nrvo.cpp` 和 `exp3_lifetime.cpp`，亲眼对比了 `GoodNRVO` 与 `BrokenNRVO` 的地址和构造日志差异。
- [ ] 形成条件反射：绝不对局部变量写 `return std::move(p);`，在 C++20 下用初始化语句保活链式范围 `for` 的临时宿主。

## 规则依据

[C++20 工作草案 N4861 · class.copy.elision](https://github.com/cplusplus/draft/blob/n4861/source/classes.tex#L6454)　核对要点为具名局部对象省略复制的条件。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-28_weak_ptr破除循环引用与弱引用缓存]]
- **下一课**　[[CPP-30_类模板特化偏特化与非类型模板参数]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CPP-17
title: 析构、拷贝控制与三/五/零法则
aliases:
  - CPP-17
  - 三五零法则
  - Rule of Zero
  - 拷贝构造与拷贝赋值
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《C++ Primer (5th)》Ch.13"
  - "《Effective Modern C++》Item 17"
  - "《C++ Core Guidelines》C.20, C.21"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-16_class封装类不变量初始化列表与explicit]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - rule-of-zero
  - rule-of-five
  - copy-and-swap
  - interview-high-freq
---

# CPP-17　对象离开作用域时，谁应该留下、谁应该释放

第 13 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-15](<CPP-15_RAII资源获取即初始化与异常栈展开.md>)

**学完要能做到**　区分析构、复制构造和复制赋值，按资源语义选择特殊成员。

**先修**　[CPP-11 地址还在，对象还在吗](<../02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>) · [CPP-16 让一笔订单只能处于允许的状态](<CPP-16_class封装类不变量初始化列表与explicit.md>)

## 先解决一个问题

做行情回放时要保留两个版本。第一版里保存价格 105，复制一份后把第二版改为 110，历史版本仍应保持 105。照片式快照需要独立的值；文件句柄却不能随便复制出两个负责关闭它的人。写复制函数以前，先判断这个类型究竟表示一份值、一段借用，还是独占的资源。

### 析构是怎样发生的

析构函数名字形如 ~Book，没有参数和返回类型。一个已经构造好的普通局部对象离开作用域时会执行析构。先执行析构函数体，再按构造的逆序清理成员和基类。若类只含 string 与 vector，编译器生成的析构就会调用这些成员自己的析构。类中只有一个裸指针时，默认析构并不知道指向的东西是否属于它，不会自行释放目标。

### 两个等号做的事可能不同

Book b=a 在声明新对象 b，属于复制初始化，本例经复制构造建立成员。已经有 Book c 后执行 c=a，c 原来拥有自己的内容，这次走复制赋值。编译器默认的逐成员复制会遵循成员类型的复制语义。`vector<int>` 得到独立的元素值；指针成员则复制地址。如果两个对象都打算释放同一个未共享管理的地址，退出时就会重复回收。相反，若是借用地址，复制地址可能正是需要的行为。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["创建 a"] --> N1["复制构造 b"] --> N2["给 c 赋值"] --> N3["离开内层作用域"]
```

| 时刻 | a 的行情 | b 与 c 的行情 |
| --- | --- | --- |
| 建立 a | 105 | 尚未建立 |
| 复制构造 b | 105 | b 为105 |
| 修改 b | 105 | b 为110 |
| 已有 c 再赋值 | 105 | c 的旧值被替换为105 |
| 结束内层块 | 105 | 副本已清理 |

### 对照代码读懂每一步

读到 Book b = a 时 b 还不存在，这里的等号参与初始化。读到 c = a 时 c 已经有一份 88。离开内层花括号时，先销毁 c 再销毁 b，它们各自的 vector 管理自己的元素。若成员只是一个裸指针，逐成员复制只复制地址。后面看到移动构造时再回来看五法则实验，第一遍能画出三个对象的出生与结束就够了。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::exchange(obj, new_val)` | `<utility>`（C++14） | 将 `obj` 替换为 `new_val`，并返回 `obj` 的**旧值** | 移动构造神器：`data_(std::exchange(other.data_, nullptr))` 一行完成窃取与源指针置空 |
| `std::swap(a, b)` / `std::move(x)` | `<utility>`（C++11） | 交换两对象 / 转为右值引用（xvalue） | 自定义 `swap` 内先写 `using std::swap;` 再非限定调用 `swap(...)`，启用 ADL 优先命中自定义高效版 |
| `std::fill_n(first, n, val)` / `std::copy_n(src, n, dst)` | `<algorithm>`（C++98 / C++11） | 填充 `n` 个 `val` / 拷贝 `n` 个元素 | **坑**：当 `n == 0` 且 `data_ == nullptr` 时合法；`n > 0` 须保证目标区间已分配足够空间 |
| `std::is_copy_constructible_v<T>` / `is_move_constructible_v<T>` / `is_nothrow_move_constructible_v<T>` | `<type_traits>`（C++17） | 编译期查询类型是否可拷贝、可移动、不抛异常移动，返回 `bool` | **Howard Hinnant 规则**：用户哪怕写一个空析构 `~T(){}`，也会抑制隐式移动构造生成，导致 `is_nothrow_move_constructible_v` 变 `false` |
| `std::unique_ptr<T>` / `std::make_unique<T>(args...)` | `<memory>`（C++11 / C++14） | 独占所有权智能指针（不可拷贝、仅可移动）；`.get()` 借用裸指针 | 含 `unique_ptr` 成员的类遵循**零法则**即可自动合成 move-only 语义；P079 展示不可移动对象可由 `unique_ptr` 包装进 `vector` |
| `std::vector<int>` / `std::string` / `std::size_t` | `<vector>` / `<string>` / `<cstddef>` | 动态数组 / 字符串（`.swap(other)` 不抛交换） / 无符号长度类型 | Copy-and-Swap 写 `T& operator=(T rhs) noexcept` 时，**禁止**同时再写 `operator=(const T&)`（否则产生调用二义性） |
| `std::cout` / `std::boolalpha` / `assert` | `<iostream>` / `<cassert>` | 标准输出与布尔文字操纵器 / 运行期断言 | 对 `nullptr` 执行 `delete[]` 是标准保证的安全空操作；析构内勿抛异常 |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `g++ -std=c++20 -O2 -Wall -Wextra` | 启用 C++20、二级优化及常规/额外告警 | `-O2` 下 Copy-and-Swap 与 `std::exchange` 指针流转仍完全按语义执行 |
| `-Wdeprecated-copy-with-dtor` | GCC 专门抓出“用户声明了析构函数，却依赖编译器隐式生成拷贝函数”的隐患 | 看到该警告应显式补齐五法则（或回归零法则删除空析构） |
| `mkdir -p` / `cd` / `-o` / `./` | 递归建目录 / 切换目录 / 指定输出名 / 运行当前目录程序 | P001/P048/P079/P081 验证命令还使用了 `-pedantic-errors` |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <vector>
struct Book {
    std::vector<int> prices;
};
int main() {
    // 三个对象各有自己的成员，内层退出后外层的数据仍应保留。
    Book a{{105}};
    {
        Book b = a; // 新对象，走成员的复制构造。
        b.prices[0] = 110;
        Book c{{88}};
        c = a; // 已有对象，替换旧状态。
        assert(b.prices[0] == 110 && c.prices[0] == 105);
    }
    assert(a.prices[0] == 105);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 三、五、零法则怎么用

直接管理资源时，一旦要定制析构、复制构造、复制赋值中的某项，就要一起审查其余两项。现代 C++ 还需考虑移动构造与移动赋值，因此有五法则。它并不要求机械地手写五个函数。优先把资源交给语义合适的成员，让外层类自然得到正确的复制与销毁行为，这就是零法则。确实不能复制时可显式删除相应成员。用户声明析构函数也会影响隐式移动操作的生成，下一课组会用移动实验检查。

### 复制赋值出错后能否保住旧值

先销毁旧资源再申请新资源，若申请失败就很难恢复。可先建立临时副本，成功后做不会抛出的交换，让临时对象带走旧状态。这要求新旧字段一起交换，而且交换的前提和异常性必须成立。已有容量原本可以复用时，这种策略也可能增加复制和分配。

### 看到特殊成员时先查谁被声明过

| 源代码现象 | 编译器可能怎样处理 | 容易误判之处 |
| --- | --- | --- |
| 没有用户声明相关成员 | 按规则隐式声明复制和移动操作 | 子对象的限制仍可能使定义被删除 |
| 声明析构函数，即使写成 default | 不再自动声明移动构造和移动赋值 | 右值仍可能被复制构造接收 |
| 声明移动构造或移动赋值 | 隐式声明的复制操作可能被定义为删除 | 要保留复制语义需单独设计 |
| 普通成员含 unique_ptr | 默认复制通常不可用 | 能独占转移并不表示能深拷贝 |

## 用同一条规则解释更多情况

先尝试回答“为什么从右值构造成功不能证明发生了移动？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P001

给 main 的局部对象加退出日志，比较 return 和直接调用 exit 对自动对象清理的影响。先区分自动对象和静态对象。

> [!example]- 程序入口与退出时序 · Introduction to Language
> C++20 · 已编译运行
>
> **机制与边界**
>
> 入门先认识源文件、编译器、标准库与可执行文件。把一份源码分别用两种优化等级编译，输出应一致，二进制大小可以不同。
>
> 离开块时，已完成构造的自动对象按构造的逆序销毁。返回值先形成，随后清理局部对象。进程被强制终止时不能依赖这套顺序。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["源文件"]
>     N0 --> N1["翻译单元"]
>     N1 --> N2["目标文件"]
>     N2 --> N3["进程返回0"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <iostream>
>
> // 离开块时，已完成构造的自动对象按构造的逆序销毁。
> struct Trace {
>     char id;
>     ~Trace() {
>         std::cout << id;
>     }
> };
>
> int main() {
>     // 这里 return 先决定状态码，随后局部 a 析构，输出字符 A。
>     Trace a{'A'};
>
>     return 0;
> }
> ```
>
> **预期结果**　输出 A，返回 0。
>
> **面试自测**
>
> **main 结束前谁负责清理局部对象？**
>
> > [!answer]- 展开参考回答
> > 离开块时，已完成构造的自动对象按构造的逆序销毁。结合程序说明时，这里 return 先决定状态码，随后局部 a 析构，输出字符 A。
>
> **实战练习**
>
> 再套一层块创建 B，要求日志依次为 B、A。
>
> > [!tip]- 验收思路与错误定位
> > 把两个守卫放进不同作用域。内层正常结束就应打印 B，外层直到 main 返回才打印 A。如果输出顺序反过来，先检查对象是否放在相同作用域以及实际构造顺序。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P048

比较只含 vector 的类和直接持有资源句柄的类。列出编译器默认复制各自复制了什么。

> [!example]- 三五零法则 · Rule of Zero, Five, Three
> C++20 · 已编译运行
>
> **机制与边界**
>
> 先用值成员或资源包装器争取零自定义。直接管理资源时联合审查析构、复制构造、复制赋值，再加移动构造和移动赋值。测试自赋值、复制失败、移动后销毁。
>
> 用户声明析构会影响隐式移动特殊成员的生成。右值仍可能绑定到复制构造的 const 引用，所以能从右值构造并不证明实际发生了移动。优先让成员自己管理资源。
>
> **执行图解**
>
> ```mermaid
> flowchart TD
>     N0["值成员"]
>     N0 --> N1["默认复制"]
>     N1 --> N2["副本独立"]
>     N2 --> N3["默认移动"]
>     N3 --> N4["目标接管"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <string>
> #include <utility>
>
> // 用户声明析构会影响隐式移动特殊成员的生成。
> struct Doc {
>     std::string body;
> };
>
> int main() {
>     // 复制后修改副本验证独立性；移动后只检查目标，不假定源字符串为空。
>     Doc a{"old"};
>     Doc b = a;
>     b.body += "!";
>
>     Doc c = std::move(b);
>     // 预期结果　原文未改，移动目标含感叹号
>     assert(a.body == "old" && c.body == "old!");
> }
> ```
>
> **预期结果**　原文未改，移动目标含感叹号。
>
> **面试自测**
>
> **为什么只声明一个析构函数就要重查移动？**
>
> > [!answer]- 展开参考回答
> > 用户声明析构会影响隐式移动特殊成员的生成。结合程序说明时，复制后修改副本验证独立性；移动后只检查目标，不假定源字符串为空。
>
> **实战练习**
>
> 加一个带计数的成员，显式声明外层析构前后分别记录复制与移动次数。
>
> > [!tip]- 验收思路与错误定位
> > 给成员类型复制和移动操作各加计数。由命名变量经 std::move 构造新对象，避免直接构造临时量触发消除。比较外层显式声明析构前后两个计数，不能只看类型特征。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P079

禁止复制后检查还能否移动。构造函数是否存在与当前资源语义是否允许转交要分别判断。

> [!example]- 禁用复制与移动 · Non-Copyable / Non-Moveable
> C++20 · 已编译运行
>
> **机制与边界**
>
> 用 =delete 禁止复制构造和复制赋值。若外部注册了 this，还要评估移动会否使注册失效。用 is_copy_constructible_v 和 is_move_constructible_v 检查类型。
>
> 容器元素可选择可移动的拥有者。容器重分配时转移的是指针包装器，独立分配的对象仍在原地址。对象被删除后外部登记仍须注销。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["固定地址对象"]
>     N0 --> N1["禁复制与移动"]
>     N1 --> N2["移动外部拥有者"]
>     N2 --> N3["地址保持"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <memory>
> #include <type_traits>
>
> // 容器元素可选择可移动的拥有者。
> struct Anchor {
>     Anchor() = default;
>     Anchor(const Anchor &) = delete;
>     Anchor &operator=(const Anchor &) = delete;
>     Anchor(Anchor &&) = delete;
>     Anchor &operator=(Anchor &&) = delete;
> };
>
> int main() {
>     // 拥有者可以移动，内部分配的 Anchor 本身不需要被移动。
>     // 预期结果　转交拥有者后对象地址未变
>     static_assert(!std::is_move_constructible_v<Anchor>);
>     auto p = std::make_unique<Anchor>();
>
>     auto raw = p.get();
>     auto q = std::move(p);
>     assert(q.get() == raw);
> }
> ```
>
> **预期结果**　转交拥有者后对象地址未变。
>
> **面试自测**
>
> **不可移动对象还能放进动态容器吗？**
>
> > [!answer]- 展开参考回答
> > 容器元素可选择可移动的拥有者。结合程序说明时，拥有者可以移动，内部分配的 Anchor 本身不需要被移动。
>
> **实战练习**
>
> 把拥有者放进 vector 并强制扩容，核对对象地址与元素包装器地址分别变化情况。
>
> > [!tip]- 验收思路与错误定位
> > 先保留对象本身的地址，再触发 vector 的重分配。不能再读取旧包装器对象，但重新取第一个拥有者的 get 仍应等于原始对象地址。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P081

先复制候选再交换，给复制阶段注入失败。分析自赋值和交换是否抛出对保证的影响。

> [!example]- 复制后交换 · Copy and Swap
> C++20 · 已编译运行
>
> **机制与边界**
>
> 按值参数先构造副本，再执行不抛交换，旧资源由参数析构。复制失败应发生在提交之前。故意让复制构造抛异常，检查目标未变。
>
> 即使来源和目标是同一对象，进入函数体时参数已经独立构造。交换后旧数据由临时对象持有。代价是可能无法复用容量，另外需要审查所有成员交换是否确实不抛。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["右侧复制"]
>     N0 --> N1["参数独立"]
>     N1 --> N2["交换目标"]
>     N2 --> N3["旧值随参数析构"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <string>
>
> // 即使来源和目标是同一对象，进入函数体时参数已经独立构造。
> struct Text {
>     std::string s;
>     explicit Text(const char *p) : s(p) {
>     }
>     Text(const Text &) = default;
>     Text &operator=(Text other) noexcept {
>         s.swap(other.s);
>         return *this;
>     }
> };
>
> int main() {
>     // 按值复制先于交换，即使目标和来源相同也不会提前销毁旧内容。
>     Text a("a"), b("b");
>     a = b;
>
>     a = a;
>     // 预期结果　普通赋值与自赋值后内容都为 b
>     assert(a.s == "b" && b.s == "b");
> }
> ```
>
> **预期结果**　普通赋值与自赋值后内容都为 b。
>
> **面试自测**
>
> **为什么按值赋值能处理自赋值？**
>
> > [!answer]- 展开参考回答
> > 即使来源和目标是同一对象，进入函数体时参数已经独立构造。结合程序说明时，按值复制先于交换，即使目标和来源相同也不会提前销毁旧内容。
>
> **实战练习**
>
> 新增第二个字段并故意漏掉交换，用测试捕获内容与版本不一致。
>
> > [!tip]- 验收思路与错误定位
> > 新增 version 字段并让两个对象具有不同版本。如果交换中漏掉 version，正文文本相等测试仍通过，但文本与版本组合错误。测试要按完整业务状态核对。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

## 合上代码做一次复盘

**面试问题**　为什么从右值构造成功不能证明发生了移动？

> [!tip]- 回答与理由
> 若类型只有接受 const T& 的复制构造，临时对象或作为右值使用的对象仍可能绑定到这个参数。需要借助可观察的复制和移动计数区分路径，同时避免把直接构造返回值的省略场景混进实验。

**独立练习**　把快照改成包含名称和价格数组的结构。验证复制构造、复制赋值、自赋值，再模拟准备副本时失败。每次比较全部字段。。

> [!success]- 验收与解法
> 先用值成员实现，无需手写析构。若想观察失败，用独立的拷贝探针抛出受控异常，在提交前后分别记录版本号和数据。自赋值不改变内容，失败时若承诺强保证就必须连版本号也保持。

**下一步**　[CPP-15 用对象守住每条退出路径](<CPP-15_RAII资源获取即初始化与异常栈展开.md>)。下一课要解决的问题是如何从析构顺序推导 RAII、异常展开和构造失败的边界。

## 第二遍精读与对照实验

建议读完[CPP-18 std::move 到底改变了什么](<CPP-18_左右值分类移动构造与std_move真相.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

请按顺序完成以下 3 个独立短实验，逐个击破本课核心机制。

### 3.1 准备实验目录

**步骤 1：创建本课专属实验目录**

```bash
mkdir -p ~/cs-lab/cpp-17
```

- `mkdir -p`：递归创建 `~/cs-lab/cpp-17` 目录，已存在时不报错。

**步骤 2：进入实验目录**

```bash
cd ~/cs-lab/cpp-17
```

---

### 3.2 实验 1：亲眼验证“顺手写个空析构”如何静默杀死移动语义

把下面的代码保存为 `exp1_dtor_kills_move.cpp`：

```cpp
#include <iostream>
#include <type_traits>
#include <utility>
#include <vector>

struct Probe {
    Probe() = default;
    Probe(const Probe&) { std::cout << "  [Probe] CopyCtor (expensive!)\n"; }
    Probe(Probe&&) noexcept { std::cout << "  [Probe] MoveCtor (cheap)\n"; }
};

struct RuleOfZero {
    Probe p; // 不写任何特殊成员函数，遵守零法则
};

struct HasEmptyDtor {
    Probe p;
    ~HasEmptyDtor() {} // 仅仅加了一行空析构函数！
};

int main() {
    std::cout << std::boolalpha;
    std::cout << "RuleOfZero  nothrow-move? " << std::is_nothrow_move_constructible_v<RuleOfZero> << "\n";
    std::cout << "HasEmptyDtor nothrow-move? " << std::is_nothrow_move_constructible_v<HasEmptyDtor> << "\n";

    RuleOfZero z1;
    std::cout << "--- std::move(RuleOfZero) ---\n";
    RuleOfZero z2 = std::move(z1);

    HasEmptyDtor d1;
    std::cout << "--- std::move(HasEmptyDtor) ---\n";
    HasEmptyDtor d2 = std::move(d1); // 表面写了 std::move，实际触发 CopyCtor！
    return 0;
}
```

**步骤 1：开启废弃拷贝警告编译 `exp1_dtor_kills_move.cpp`**

```bash
g++ -std=c++20 -Wall -Wextra -Wdeprecated-copy-with-dtor exp1_dtor_kills_move.cpp -o exp1
```

- `-std=c++20` 启用 C++20；`-Wall -Wextra` 开启常用及额外警告；`-o exp1` 指定输出文件名。
- `-Wdeprecated-copy-with-dtor`：专门抓出“用户声明了析构函数，却依赖编译器隐式生成拷贝函数”的隐患代码。

> 编译警告解读：编译器会在 `HasEmptyDtor d2 = std::move(d1);` 处发出警告，提示因用户声明了析构函数，隐式生成的拷贝构造函数已被 C++11 废弃（且移动构造未生成）。

**步骤 2：运行 `exp1` 观察运行时退化现象**

```bash
./exp1
```

```text
RuleOfZero  nothrow-move? true
HasEmptyDtor nothrow-move? false
--- std::move(RuleOfZero) ---
  [Probe] MoveCtor (cheap)
--- std::move(HasEmptyDtor) ---
  [Probe] CopyCtor (expensive!)
```

- 看 `std::move(d1)` 的输出：明明代码里写了 `std::move`，由于 `HasEmptyDtor` 的移动构造被空析构函数杀死了，最终竟然执行了昂贵的 `CopyCtor`！

---

### 3.3 实验 2：手写五法则 `IntArray` 与 Copy-and-Swap 指针追踪

把下面的代码保存为 `exp2_copy_and_swap.cpp`（完整演示 5 个特殊成员如何协同工作，以及 `std::exchange` 与 `swap` 的作用）：

```cpp
#include <algorithm>
#include <cstddef>
#include <iostream>
#include <utility>

class IntArray {
    std::size_t size_{0};
    int* data_{nullptr};
public:
    explicit IntArray(std::size_t n = 0, int val = 0)
        : size_(n), data_(n ? new int[n] : nullptr) {
        std::fill_n(data_, size_, val);
        std::cout << "[Ctor]     size=" << size_ << " ptr=" << data_ << "\n";
    }
    // 1. 析构函数：对 nullptr 执行 delete[] 是标准保证的安全空操作
    ~IntArray() noexcept {
        std::cout << "[Dtor]     size=" << size_ << " ptr=" << data_ << "\n";
        delete[] data_;
    }
    // 2. 拷贝构造函数：深拷贝一份完全独立的堆内存
    IntArray(const IntArray& other)
        : size_(other.size_), data_(size_ ? new int[size_] : nullptr) {
        std::copy_n(other.data_, size_, data_);
        std::cout << "[CopyCtor] size=" << size_ << " ptr=" << data_ << "\n";
    }
    // 3. 移动构造函数：必须 noexcept，std::exchange 一行完成“窃取 + 源置空”
    IntArray(IntArray&& other) noexcept
        : size_(std::exchange(other.size_, 0)), data_(std::exchange(other.data_, nullptr)) {
        std::cout << "[MoveCtor] size=" << size_ << " ptr=" << data_ << "\n";
    }
    friend void swap(IntArray& a, IntArray& b) noexcept {
        using std::swap;
        swap(a.size_, b.size_);
        swap(a.data_, b.data_);
    }
    // 4 & 5. Copy-and-Swap 统一赋值：不可同时再写 operator=(const IntArray&)，否则产生二义性
    IntArray& operator=(IntArray rhs) noexcept {
        std::cout << "[Swap]     take ptr=" << rhs.data_ << "\n";
        swap(*this, rhs);
        return *this; // rhs 离开作用域时，自动释放 *this 原先的旧堆块
    }
};

int main() {
    IntArray a(4, 42), b(2, 7);
    std::cout << "--- 1. Copy Assign (b = a) ---\n";
    b = a;
    std::cout << "--- 2. Self Assign (a = a) ---\n";
    a = a;
    std::cout << "--- 3. Move Assign (b = std::move(a)) ---\n";
    b = std::move(a);
    return 0;
}
```

**步骤 1：编译 `exp2_copy_and_swap.cpp`**（`-O2` 开启二级优化，验证真实优化下行为依然稳健）

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_copy_and_swap.cpp -o exp2
```

**步骤 2：运行 `exp2` 并追踪每块堆内存的诞生与销毁**（实际 `0x...` 随环境变化，用 `P1~P4` 标识）

```bash
./exp2
```

```text
[Ctor]     size=4 ptr=0x...P1
[Ctor]     size=2 ptr=0x...P2
--- 1. Copy Assign (b = a) ---
[CopyCtor] size=4 ptr=0x...P3
[Swap]     take ptr=0x...P3
[Dtor]     size=2 ptr=0x...P2
--- 2. Self Assign (a = a) ---
[CopyCtor] size=4 ptr=0x...P4
[Swap]     take ptr=0x...P4
[Dtor]     size=4 ptr=0x...P1
--- 3. Move Assign (b = std::move(a)) ---
[MoveCtor] size=4 ptr=0x...P4
[Swap]     take ptr=0x...P4
[Dtor]     size=4 ptr=0x...P3
[Dtor]     size=4 ptr=0x...P4
[Dtor]     size=0 ptr=0
```

- 看第 2 组 `Self Assign (a = a)`：先调用 `[CopyCtor]` 申请了副本 `P4`，再 `[Swap]` 换入 `a`，最后 `[Dtor]` 释放旧 `P1`，全程绝不踩空。
- 看第 3 组 `Move Assign (b = std::move(a))`：`rhs` 直接走 `[MoveCtor]` 接管 `P4`（**0 次堆分配**），交换后 `rhs` 顺手析构掉 `b` 原先的 `P3`；程序结束时 `a` 已经被置空为 `ptr=0`。

---

### 3.4 实验 3：零法则组合 `unique_ptr` 自动生成 Move-Only 类型

把下面的代码保存为 `exp3_rule_of_zero.cpp`：

```cpp
#include <iostream>
#include <memory>
#include <type_traits>

struct FileGuard {
    std::unique_ptr<int> handle; // 仅包含不可拷贝、但可移动的 RAII 成员
    // 0 行特殊成员函数，完全交给编译器合成
};

int main() {
    std::cout << std::boolalpha;
    std::cout << "CopyConstructible: " << std::is_copy_constructible_v<FileGuard> << "\n";
    std::cout << "MoveConstructible: " << std::is_move_constructible_v<FileGuard> << "\n";
    std::cout << "NothrowMovable   : " << std::is_nothrow_move_constructible_v<FileGuard> << "\n";

    FileGuard f1{std::make_unique<int>(99)};
    // FileGuard f2 = f1;           // 编译失败: unique_ptr 不可拷贝，编译器自动禁用拷贝
    FileGuard f2 = std::move(f1);   // 编译通过: 自动合成 noexcept 移动构造
    std::cout << "*f2.handle=" << *f2.handle << ", f1.handle=" << f1.handle.get() << "\n";
    return 0;
}
```

**步骤 1：编译 `exp3_rule_of_zero.cpp`**（参数含义同实验 1）

```bash
g++ -std=c++20 -Wall -Wextra exp3_rule_of_zero.cpp -o exp3
```

**步骤 2：运行 `exp3` 验证零法则合成结果**

```bash
./exp3
```

```text
CopyConstructible: false
MoveConstructible: true
NothrowMovable   : true
*f2.handle=99, f1.handle=0
```

仅仅写了 0 个特殊成员函数，编译器就自动把 `FileGuard` 合成为了安全高效的 `noexcept` Move-Only 类型。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能不看表说出 Howard Hinnant 规则核心：写析构函数会抑制移动操作，写移动操作会删除拷贝操作
- [ ] 已在本地分步跑通 `exp1`、`exp2`、`exp3`，亲眼验证用户声明析构抑制隐式移动成员的生成、Copy-and-Swap 指针流转与零法则合成
- [ ] 牢记业务类首选零法则（Rule of Zero），绝不随便手写空析构函数

## 规则依据

[C++20 工作草案 N4861 · class.copy.ctor](https://github.com/cplusplus/draft/blob/n4861/source/classes.tex#L1471)　核对要点为隐式复制与移动构造函数的声明条件。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-16_class封装类不变量初始化列表与explicit]]
- **下一课**　[[CPP-15_RAII资源获取即初始化与异常栈展开]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CPP-26
title: unique_ptr、自定义删除器与 Pimpl 惯用法
aliases:
  - CPP-26
  - unique_ptr
  - 自定义删除器
  - Pimpl
  - 编译防火墙
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《Effective Modern C++》Item 18, 21, 22"
  - "《C++ Core Guidelines》R.20, R.21, I.27"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
  - "[[CPP-24_new_delete_placement_new与malloc区别]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - smart-pointer
  - unique-ptr
  - pimpl
  - ebo
  - interview-high-freq
---

# CPP-26　用 unique_ptr 表达唯一释放责任

第 26 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-27](<CPP-27_shared_ptr控制块解剖与线程安全边界.md>)

**学完要能做到**　从入口签名区分观察、转交、替换与放弃管理。

**先修**　[CPP-15 用对象守住每条退出路径](<../03_RAII、面向对象与多态底层机制/CPP-15_RAII资源获取即初始化与异常栈展开.md>) · [CPP-18 std::move 到底改变了什么](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>) · [CPP-24 存储分配和对象构造分开看](<CPP-24_new_delete_placement_new与malloc区别.md>)

## 先解决一个问题

一份订单快照由解析器建立，校验器只想读，队列最终接管。若三个模块都接收相同的裸指针，调用点无法告诉你谁应当释放。把需要负责销毁的角色编码进类型，再让每次跨模块交接都在代码里清楚可见。

### 所有权和可访问性是两条线

`unique_ptr<Order>` 表达当前这个包装器对资源承担独占的销毁责任。它允许别人通过指针或引用临时观察目标，因此独占不代表程序中只能存在一个地址值。`std::make_unique<Order>`(5) 创建并管理一个对象，星号取得目标引用，箭头访问成员，get 只取得观察地址。把 get 的结果交给另一个拥有者会产生重复回收风险。读者不需要延长寿命时，接受 const Order& 可以兼容栈对象与不同拥有策略。

### 移动不会把订单搬到另一个地址

创建 q 并以 std::move(p) 初始化，移动构造把管理职责交给 q。对标准 unique_ptr 的这次非自移动，p 变空，q 保存原先的地址。之前取得的观察地址如果目标仍活着可以继续使用，直到 q 释放或替换它。reset 让包装器管理新的指针并按删除策略清理旧目标。release 返回旧指针并让包装器不再负责它，接管责任落在调用者手中，后续若发生提前退出就可能泄漏。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["创建资源"] --> N1["借用裸指针"] --> N2["移交给 q"] --> N3["reset 释放"]
```

| 动作 | 谁要释放 | 观察者能否读取 |
| --- | --- | --- |
| make_unique 后 | p | 可以 |
| 取 get | 仍然是 p | 可以 |
| 移动到 q | q | 目标位置未因转交改变 |
| 调用 q.reset | 旧资源已释放 | 旧借用不能再用 |

### 对照代码读懂每一步

地址和释放责任分开记录。get 返回的地址没有额外的释放权，移动后这个地址仍能指向同一份对象。reset 后不再访问它。release 则交出指针且不调用删除器，接收方必须明确承担释放职责。使用 Pimpl 时还要把需要完整实现类型的销毁操作放到实现文件。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 智能指针接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::unique_ptr<T, D>` / `std::default_delete<T>` | `<memory>`（C++11） | 独占拥有动态对象；`D` 默认为 `std::default_delete<T>`（析构时执行 `delete`）。无状态仿函数删除器可借助 EBO / `[[no_unique_address]]`（C++20）保持 8B；函数指针删除器（`decltype(&fn)`）通常膨胀为 16B。 | 不可复制、仅可移动（移后源必空）；Pimpl 下必须在 `Impl` 完整可见的 `.cpp` 中定义 `~Widget() = default;`，否则 `default_delete` 报 `sizeof incomplete type`。 |
| `std::make_unique<T>(args...)` | `<memory>`（**C++14**） | 在堆上分配并构造 `T`，返回 `std::unique_ptr<T>`，避免裸 `new` 与异常安全空档。 | C++11 无此接口（P091 特意用 `std::unique_ptr<int>(new int(3))` 演示 C++11 写法）；不支持自定义删除器，需自定义删除器时仍用构造函数。 |
| `.get()` / `.reset(ptr)` / `.release()` | `<memory>`（C++11） | `get()` 返回借用裸指针，不放弃所有权；`reset(ptr)` 销毁旧目标并改管 `ptr`（无参置空）；`release()` **放弃管理并返回裸指针，不调用删除器**。 | 严禁 `p.reset(p.get())`（自重置导致悬垂）；`release()` 返回值必须立刻交给新拥有者或手动释放，否则泄漏。 |
| `std::shared_ptr<T>` / `std::make_shared<T>` / `std::weak_ptr<T>` | `<memory>`（C++11） | 共享强所有权与弱观察指针；支持 `.lock()`（原子检查并提升为 `shared_ptr`）、`.expired()`、`.use_count()`。 | `unique_ptr` 可隐式移动转换为 `shared_ptr`；切忌先查 `expired()` 再解引用，必须保存 `lock()` 结果并判空。 |
| `std::move(x)` | `<utility>`（C++11） | 将表达式转为右值引用，触发移动构造/赋值以转移 `unique_ptr` 所有权。 | `std::move` 本身不搬动目标对象内存，只做类型转换。 |
| `std::string` / `std::cout` / `assert` | `<string>` / `<iostream>` / `<cassert>` | `std::string` 保存隐藏在 `Impl` 中的成员（对外头文件无需 `#include <string>`）；`std::cout` 输出；`assert` 校验状态。 | `widget.hpp` 仅用 `const char*` 即可隔离重型依赖，缩短下游重编译时间。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准；本课代码在 `-std=c++17` 下同样可用。 | P091 练习 `-std=c++11` 会验证 `make_unique` 需要 C++14+（而 `unique_ptr` 本身 C++11 已有）。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` | 二级优化、全面警告、将非标准扩展升级为编译错误。 | 若验证 EBO 零开销，推荐在 `-O2` 下对比 `sizeof`。 |
| `-c` | 仅编译当前 `.cpp` 为目标文件 `.o`，**不执行链接**。 | 实验 2 分步执行 `-c client.cpp -o client.o` 与 `-c widget.cpp -o widget.o`，再用 `g++ client.o widget.o -o pimpl_demo` 链接，完整演练编译防火墙。 |
| `-o <file>` | 指定输出文件名（`.o` 或可执行文件）。 | 链接步骤不加 `-c`，`g++` 自动调用链接器 `ld`。 |
| `mkdir -p` / `&&` / `cd` / `./` / `.\demo.exe` | 递归建目录、条件切换目录、运行当前目录可执行文件。 | `Pimpl` 中若在头文件写 `~Widget() = default;`，编译 `client.cpp` 会立刻报 `incomplete type 'Widget::Impl'`。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <memory>
#include <utility>
struct Order {
    int qty;
};
int inspect(const Order &x) {
    return x.qty;
}
int main() {
    // 唯一拥有者从 p 变为 q，观察指针不能负责释放。
    auto p = std::make_unique<Order>(Order{5});
    auto *observed = p.get();
    auto q = std::move(p); // 仅转交管理职责。
    assert(!p && q.get() == observed && inspect(*q) == 5);
    q.reset();
    assert(!q); // 此后不再读取 observed。
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 非内存资源和 Pimpl 的共同点

C 接口可能要求用 fclose 或特定的销毁函数收尾。删除器就是将这个动作与指针绑定的策略，类型和状态可能影响包装器大小。Pimpl 则让头文件只声明 Impl，公开类持有 unique_ptr<Impl>。在能看到完整定义的实现文件中再定义外层析构，确保默认删除器执行处具备所需信息。用户声明析构时要重新考虑是否需要显式提供移动操作。隐藏成员布局可以减小重编译范围，但一次间接访问和独立分配也有代价。

### 怎样从参数签名判断调用方还能做什么

按值接收 unique_ptr 通常表示接管，调用方要明确移动。传 unique_ptr& 允许替换拥有者。传 const unique_ptr& 限制包装器重新绑定，却不自动令所指对象只读。只读目标的契约最好直接写成 const Order& 或指向 const Order 的指针。

### 四个相近的句子分别转移了什么

| 操作 | 原拥有者 | 调用者责任 |
| --- | --- | --- |
| get | 不变 | 只借用，不重复删除 |
| move 构造另一个 unique_ptr | 成功转移后为空 | 由新拥有者管理 |
| release | 变空但不调用删除器 | 接收裸指针并安排匹配释放 |
| reset | 替换或清空并处理旧资源 | 避免把自身仍在管理的裸指针传回 |

### 补充热身：三大智能指针速查与 `weak_ptr::lock()` 预测

| 对比维度 | `std::unique_ptr` | `std::shared_ptr` | `std::weak_ptr` |
| --- | --- | --- | --- |
| 所有权语义 | 唯一独占 | 多方共享强所有权 | 不拥有目标的弱观察 |
| 复制 / 移动 | 禁复制，可移动（移后源必空） | 可复制与移动 | 可复制与移动 |
| 能否直接 `*` 解引用 | 可以（非空时） | 可以（非空时） | 不能，必须先 `lock()` 判空 |
| 传参建议 | 按值接 `unique_ptr` 表示接管 | 按值接 `shared_ptr` 表示参与保留 | 仅临时读取传 `const T&` 即可 |

**预测**　有 `shared_ptr<string> shared` 和 `weak_ptr<string> watch{shared}`。在内层块里又创建了 `auto second = shared; auto locked = watch.lock();`。假如把 `shared.reset()` 提前到内层块末尾（`second`、`locked` 仍在），目标会立刻销毁吗？出内层块后再 `watch.lock()` 呢？

> [!tip]- 逐个划掉强持有者
> 在内层块里 `shared.reset()` 后仍有 `second` 和 `locked` 两个强所有者，目标不会销毁。离开内层块后强计数归零，字符串销毁；此后 `watch.lock()` 返回空 `shared_ptr`，不可解引用。

> [!warning] 两个常见误区
> - **不要先 `expired()` 再凭旧状态访问**：必须把 `watch.lock()` 返回值存进局部 `shared_ptr`，判空后再读，把“判空”和“延寿”合为一步。
> - **`unique_ptr::reset()` vs `shared_ptr::reset()`**：前者放弃时直接销毁目标；后者只撤去自己这一份持有，最后一份消失才销毁。`shared_ptr` 也不自动解决并发读写同步和循环引用。

## 用同一条规则解释更多情况

先尝试回答“为什么把当前 get 的地址交给自己的 reset 是错误的？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P029

把查询、消费和替换订单写成三个函数，在签名上区分只观察、接管与修改调用方的拥有者。

> [!example]- 所有权接口 · Smart Pointers
> C++20 · 已编译运行
>
> **机制与边界**
>
> 从释放责任倒推类型。仅借用传引用，唯一拥有用 unique_ptr，确有共同寿命才引入 shared_ptr。为对象加析构日志，核对最后一个所有者何时离开。
>
> 按值接收 unique_ptr 表达所有权转交，按值接收 shared_ptr 可以延长寿命。只读取内容时用引用可以让接口适配栈对象，调用方负责确保借用期。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["工厂独占创建"]
>     N0 --> N1["临时借用"]
>     N1 --> N2["转交共享"]
>     N2 --> N3["最后释放"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <memory>
>
> // 按值接收 unique_ptr 表达所有权转交，按值接收 shared_ptr 可以延长寿命。
> int observe(const int &x) {
>     return x;
> }
>
> int main() {
>     // 观察接口只接收对象本身，不要求调用者改变所有权策略。
>     auto a = std::make_unique<int>(6);
>     // 预期结果　源为空，新拥有者能读到 6
>     assert(observe(*a) == 6);
>
>     std::shared_ptr<int> b = std::move(a);
>
>     assert(!a && observe(*b) == 6);
> }
> ```
>
> **预期结果**　源为空，新拥有者能读到 6。
>
> **面试自测**
>
> **智能指针作为函数参数透露什么？**
>
> > [!answer]- 展开参考回答
> > 按值接收 unique_ptr 表达所有权转交，按值接收 shared_ptr 可以延长寿命。结合程序说明时，观察接口只接收对象本身，不要求调用者改变所有权策略。
>
> **实战练习**
>
> 把观察函数用于栈上的 int，再让共享者提前释放，保证借用只发生在释放前。
>
> > [!tip]- 验收思路与错误定位
> > 让 observe 接受普通局部变量与独占资源。两次都能取值，不应改变任何强引用计数。若接口改为 shared_ptr 按值，栈上对象就被迫考虑额外的所有权问题。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P032

让删除动作同时记录释放次数。先移动再 reset，核对究竟哪个句柄触发删除器。

> [!example]- 独占指针与删除器 · unique_ptr
> C++20 · 已编译运行
>
> **机制与边界**
>
> 移动转移释放责任，移动后源指针为空。get 只观察，release 放弃管理且不会释放对象。比较 reset 与 release 时写清后者的接管者。
>
> release 返回保存的指针并清空拥有者，调用者必须安排回收。reset 则让旧资源经删除器释放。删除器引用的外部状态必须比拥有者活得久。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["独占资源"]
>     N0 --> N1["移动接管"]
>     N1 --> N2["源为空"]
>     N2 --> N3["reset触发删除器"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <memory>
>
> int main() {
>     // 删除器捕获计数器引用，因此计数器必须覆盖指针的整个寿命。
>     int freed = 0;
>     auto del = [&](int *p) {
>         ++freed;
>         delete p;
>     };
>
>     std::unique_ptr<int, decltype(del)> a(new int(1), del);
>     auto b = std::move(a);
>
>     // 预期结果　删除器恰好执行一次
>     assert(!a);
>     b.reset();
>     assert(freed == 1);
> }
> ```
>
> **预期结果**　删除器恰好执行一次。
>
> **面试自测**
>
> **release 与 reset 为什么不能互换？**
>
> > [!answer]- 展开参考回答
> > release 返回保存的指针并清空拥有者，调用者必须安排回收。结合程序说明时，删除器捕获计数器引用，因此计数器必须覆盖指针的整个寿命。
>
> **实战练习**
>
> 将 release 的结果立刻交给同类型的新拥有者，仍要求只释放一次。
>
> > [!tip]- 验收思路与错误定位
> > 删除器含外部计数器时，接管方不仅要获得裸地址，还要继承匹配的删除器。优先整体移动拥有者，避免 release 与重新包装之间出现抛异常的空档。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P084

把实现细节移出头文件。将析构定义放回头文件试编译，定位删除器何时需要完整类型。

> [!example]- 隐藏实现 · Pimpl
> C++20 · 已编译运行
>
> **机制与边界**
>
> 头文件只声明 Impl 并保存 unique_ptr&lt;Impl>。在实现可见的 cpp 定义析构。改动私有字段后检查依赖方是否仍需重新编译，并评估额外分配。
>
> 默认删除器执行删除时需要完整类型。类外定义析构可把实例化位置移到实现已知处。指针间接访问和分配有成本，隐藏布局也不能保证所有 ABI 改动都兼容。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["头文件持有指针"]
>     N0 --> N1["实现文件补全Impl"]
>     N1 --> N2["构造分配"]
>     N2 --> N3["析构释放"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <memory>
>
> // 默认删除器执行删除时需要完整类型。
> class Box {
>     struct Impl;
>     std::unique_ptr<Impl> p;
>
>   public:
>     Box();
>     ~Box();
>     int get() const;
> };
> struct Box::Impl {
>     int n = 5;
> };
> Box::Box() : p(std::make_unique<Impl>()) {
> }
> Box::~Box() = default;
> int Box::get() const {
>     return p->n;
> }
>
> int main() {
>     // 实现类型完整后才定义析构，消费侧只通过公开成员访问结果。
>     Box b;
>
>     // 预期结果　接口读取隐藏值 5
>     assert(b.get() == 5);
> }
> ```
>
> **预期结果**　接口读取隐藏值 5。
>
> **面试自测**
>
> **析构为什么放到实现文件？**
>
> > [!answer]- 展开参考回答
> > 默认删除器执行删除时需要完整类型。结合程序说明时，实现类型完整后才定义析构，消费侧只通过公开成员访问结果。
>
> **实战练习**
>
> 在 Impl 定义之前分割头与源，单独编译消费方，改变私有字段后确认头内容未变。
>
> > [!tip]- 验收思路与错误定位
> > 将公开声明和实现拆开后，让单独的 main 只包含公共头。若析构在消费方实例化时报不完整类型，核对析构及可能需要清理成员的构造定义是否已移到实现文件。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P091

把本课的独占句柄放到不同语言模式对照，区分类型首次可用和便利工厂首次可用的版本。

> [!example]- 历史草案兼容性 · C++ 0x
> C++20 · 已编译运行
>
> **机制与边界**
>
> 这是 C++11 制定期间的历史称呼。读旧构建脚本时记录旧编译器和启用的实验特性，迁移到明确的标准模式后重新验证，避免认作另一套后续标准。
>
> 标准定稿前的实现可能只提供部分草案功能。迁移需要把实际依赖的语法和库接口分别缩减为小程序，记录当前编译器能否支持，不能只根据开关名推断。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["历史编译开关"]
>     N0 --> N1["确认实际模式"]
>     N1 --> N2["探测移动语义"]
>     N2 --> N3["测试资源转移"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <memory>
> #include <utility>
>
> int main() {
>     // 特意采用 C++11 写法，避免用后续版本的辅助函数模糊最低要求。
>     std::unique_ptr<int> p(new int(3));
>
>     std::unique_ptr<int> q(std::move(p));
>     // 预期结果　资源移到 q，值为 3
>     assert(!p && *q == 3);
> }
> ```
>
> **预期结果**　资源移到 q，值为 3。
>
> **面试自测**
>
> **看到旧工程写 0x 能断定完整支持 C++11 吗？**
>
> > [!answer]- 展开参考回答
> > 标准定稿前的实现可能只提供部分草案功能。结合程序说明时，特意采用 C++11 写法，避免用后续版本的辅助函数模糊最低要求。
>
> **实战练习**
>
> 用 -std=c++11 重编此例，另试 make_unique 观察它需要后续标准。
>
> > [!tip]- 验收思路与错误定位
> > 将独占指针初始化替换成 make_unique 并以严格 C++11 模式编译。若扩展环境放行，核对标准模式和库宏，不能据此把后来的接口写入 C++11 可移植约定。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P106 构建依赖图](<../../01_Linux与工程工具链/03_Modern_CMake与自动化测试/ENG-06_Modern_CMake核心Target与属性传播.md#P106>)　把隐藏实现的三个文件画成目标依赖图。改动头文件和实现文件分别触发哪些重编译？
- [P107 CMake目标传播](<../../01_Linux与工程工具链/03_Modern_CMake与自动化测试/ENG-06_Modern_CMake核心Target与属性传播.md#P107>)　把头文件路径和所需语言标准声明在正确的目标上。用单独的消费者验证传播。
- [P108 Makefile增量规则](<../../01_Linux与工程工具链/03_Modern_CMake与自动化测试/ENG-06_Modern_CMake核心Target与属性传播.md#P108>)　只修改实现文件再构建。通过规则与时间戳解释哪些命令被跳过。
- [P109 Ninja重建判断](<../../01_Linux与工程工具链/03_Modern_CMake与自动化测试/ENG-06_Modern_CMake核心Target与属性传播.md#P109>)　在相同依赖图下观察一次增量构建，定位使目标重新生成的具体输入。

## 合上代码做一次复盘

**面试问题**　为什么把当前 get 的地址交给自己的 reset 是错误的？

> [!tip]- 回答与理由
> reset 不负责识别这种错误自重置。旧指针会被交给删除器，包装器可能留下已经失效的同一地址。后面再解引用或销毁会出错。不要靠运行这种反例验证；用资源计数器观察正确的跨对象转交即可。

**独立练习**　让生产函数返回一个拥有订单的对象，校验函数只接收 const 引用，消费函数按值取得拥有者。给删除器加入计数，并验证成功与拒绝路径都只释放一次。。

> [!success]- 验收与解法
> 若校验失败应由原拥有者在退出时清理，成功则由消费端清理。计数器必须比所有删除器实例活得久。不要为记录日志误夺所有权，也不要让释放函数把异常传播到析构边界之外。

**下一步**　[CPP-27 把共享对象与控制块分开追踪](<CPP-27_shared_ptr控制块解剖与线程安全边界.md>)。下一课要解决的问题是如何解释别名构造、最后一次释放与并发访问的三个边界。

## 第二遍精读与对照实验

建议读完[CPP-30 让类型和长度成为编译期参数](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-30_类模板特化偏特化与非类型模板参数.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

本节拆成 **2 个独立实验**：实验 1 单文件验证删除器体积（8B vs 16B）；实验 2 真正拆成 `widget.hpp`、`widget.cpp`、`client.cpp` 三个独立文件分步编译，亲手验证编译防火墙与经典报错。

### 步骤 1：创建实验目录并进入

**这一步干什么**：建立实验目录 `~/cs-lab/cpp-26` 并切换过去。

```bash
mkdir -p ~/cs-lab/cpp-26 && cd ~/cs-lab/cpp-26
```

- `mkdir -p`：若 `~/cs-lab` 尚不存在则连带创建，目录已存在时不报错。
- `&&`：创建成功后再切换到该目录。
- **预期输出**：无输出，提示符进入 `~/cs-lab/cpp-26`。

---

### 实验 1：对比无状态删除器（8B）与函数指针删除器（16B）

在当前目录创建 `exp1_deleter.cpp`（27 行），直观对比两种自定义删除器的对象体积与自动释放时机：

```cpp
#include <iostream>
#include <memory>

struct MockHandle { int fd; };

void close_handle(MockHandle* h) {
    std::cout << "  [Deleter] closing fd=" << h->fd << "\n";
    delete h;
}

// 无状态仿函数：无成员变量，借助 EBO / [[no_unique_address]] 占 0 字节
struct HandleCloser {
    void operator()(MockHandle* h) const noexcept { close_handle(h); }
};

int main() {
    using PtrFunctor = std::unique_ptr<MockHandle, HandleCloser>;
    using PtrFuncPtr = std::unique_ptr<MockHandle, decltype(&close_handle)>;

    std::cout << "sizeof(raw ptr)    = " << sizeof(MockHandle*) << "\n";
    std::cout << "sizeof(PtrFunctor) = " << sizeof(PtrFunctor) << "\n";
    std::cout << "sizeof(PtrFuncPtr) = " << sizeof(PtrFuncPtr) << "\n";

    PtrFunctor f_ptr(new MockHandle{42});                 // 无需传删除器实例
    PtrFuncPtr p_ptr(new MockHandle{7}, &close_handle);  // 必须显式传入函数地址！
    return 0;
}
```

#### 步骤 2：编译实验 1 源码

**这一步干什么**：把 `exp1_deleter.cpp` 编译为可执行文件 `exp1_deleter`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_deleter.cpp -o exp1_deleter
```

- `-std=c++20`：启用 C++20 标准。
- `-O2`：开启二级优化（生产模式下观察 EBO 零开销）。
- `-Wall -Wextra`：打开常见及额外警告检查。
- `-o exp1_deleter`：指定输出可执行文件名。
- **预期输出**：零警告零错误完成编译。

#### 步骤 3：运行实验 1 并解读输出

**这一步干什么**：运行程序验证大小对比及栈退回时的逆序自动释放。

```bash
./exp1_deleter
```

- **预期输出与关键字段解读**：

```text
sizeof(raw ptr)    = 8
sizeof(PtrFunctor) = 8
sizeof(PtrFuncPtr) = 16
  [Deleter] closing fd=7
  [Deleter] closing fd=42
```

注意两点：`PtrFunctor` 与裸指针完全一样只有 **8 字节**，而 `PtrFuncPtr` 膨胀到了 **16 字节**；同时后声明的 `p_ptr`（`fd=7`）先于 `f_ptr`（`fd=42`）析构，严格符合栈对象 LIFO 逆序销毁原则。

---

### 实验 2：真正三文件分离实现 Pimpl 编译防火墙

在当前目录依次创建以下 3 个极简文件（模拟真实工程的头文件隔离）：

1. **`widget.hpp`**（13 行 —— 对外头文件，故意不包含 `<string>`）：

```cpp
#pragma once
#include <memory>

class Widget {
    struct Impl; // 不完整类型，隐藏所有私有成员与重型依赖
    std::unique_ptr<Impl> pimpl_;
public:
    explicit Widget(const char* name);
    ~Widget();                            // 铁律：只声明，绝不在此写 = default
    Widget(Widget&&) noexcept;
    Widget& operator=(Widget&&) noexcept;
    void greet() const;
};
```

2. **`widget.cpp`**（18 行 —— 实现文件，先完整定义 `Impl`，再落盘特殊成员函数）：

```cpp
#include "widget.hpp"
#include <iostream>
#include <string>

struct Widget::Impl {
    std::string name;
    explicit Impl(const char* n) : name(n) { std::cout << "  [Impl Ctor] " << name << "\n"; }
    ~Impl() { std::cout << "  [Impl Dtor] " << name << "\n"; }
};

Widget::Widget(const char* name) : pimpl_(std::make_unique<Impl>(name)) {}
Widget::~Widget() = default;                    // 此时 Impl 已完整，编译通过！
Widget::Widget(Widget&&) noexcept = default;
Widget& Widget::operator=(Widget&&) noexcept = default;

void Widget::greet() const {
    if (pimpl_) std::cout << "  Hello from Pimpl: " << pimpl_->name << "\n";
}
```

3. **`client.cpp`**（12 行 —— 客户端代码，对 `Impl` 一无所知）：

```cpp
#include "widget.hpp"
#include <utility>

int main() {
    Widget w1("EngineV2");
    Widget w2 = std::move(w1); // 所有权转移给 w2，w1.pimpl_ 变为 nullptr
    w1.greet();                // 安全跳过
    w2.greet();
    return 0;
}
```

#### 步骤 4：单独编译客户端 `client.cpp`

**这一步干什么**：模拟大工程里独立编译调用方，验证 `client.cpp` 在完全看不到 `Impl` 定义和 `<string>` 的前提下能否编译通过。

```bash
g++ -std=c++20 -O2 -Wall -Wextra -c client.cpp -o client.o
```

- `-c`：只编译（Compile）不链接（Link），把源码翻译为目标文件 `.o`（此时只需头文件符号声明，不要求找到 `~Widget()` 的函数体）。
- `-o client.o`：指定输出的目标文件名称。
- **预期输出**：零警告通过，生成 `client.o`。

#### 步骤 5：单独编译实现端 `widget.cpp`

**这一步干什么**：独立编译包含完整 `Impl` 定义的实现单元 `widget.cpp`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra -c widget.cpp -o widget.o
```

- `-c`：同样只编译成目标文件 `widget.o`，在这里编译器才真正展开 `std::default_delete<Widget::Impl>`。
- **预期输出**：零警告通过，生成 `widget.o`。

#### 步骤 6：将两个目标文件链接为最终程序

**这一步干什么**：把 `client.o` 留下的未定义符号引用与 `widget.o` 导出的函数体地址缝合在一起。

```bash
g++ client.o widget.o -o pimpl_demo
```

- 这里不加 `-c`，输入是两个已经编译好的 `.o` 目标文件，因此 `g++` 直接调用链接器 `ld` 生成可执行文件 `pimpl_demo`。
- **预期输出**：无输出报错，生成 `pimpl_demo`。

#### 步骤 7：运行并验证移动后的安全生命周期

**这一步干什么**：执行 `pimpl_demo`，确认移动后只构造了一次 `Impl`，且析构时只释放了一次（`w1` 的空指针被安全跳过）。

```bash
./pimpl_demo
```

- **预期输出与关键字段解读**：

```text
  [Impl Ctor] EngineV2
  Hello from Pimpl: EngineV2
  [Impl Dtor] EngineV2
```

#### 步骤 8（亲手复现经典报错）：把 `~Widget();` 改错看编译器怎么骂

**这一步干什么**：把 `widget.hpp` 第 9 行临时改成 `~Widget() = default;`，然后只重新编译 `client.cpp`，直观理解编译防火墙为什么怕头文件内联析构。

```bash
g++ -std=c++20 -c client.cpp -o client.o
```

- **预期输出与关键字段解读**：编译器立刻报错 `invalid application of 'sizeof' to incomplete type 'Widget::Impl'`，报错栈会清晰指到 `std::default_delete<Widget::Impl>::operator()`。验证完毕记得改回 `~Widget();`。

---

## 巩固自测与动手改写

本组自测与改写基于下方三大智能指针所有权对照程序（`C++17 教学对照示例`），最低通关要求：能在每次 `reset()` 后列出剩余强持有者，并用保存下来的 `lock()` 结果安全读取目标。

```cpp
#include <cassert>
#include <iostream>
#include <memory>
#include <string>
#include <utility>

int main() {
    auto draft = std::make_unique<std::string>("draft");
    auto archived = std::move(draft); // 转移所有权，源保证变空
    assert(!draft && archived);
    std::string* borrowed{archived.get()}; // 只借用，不产生第二个管理者
    assert(*borrowed == "draft");
    archived.reset(); // 提前销毁目标；之后不再使用 borrowed
    assert(!archived);

    auto shared = std::make_shared<std::string>("report");
    std::weak_ptr<std::string> watch{shared}; // 弱观察不增加强计数
    {
        auto second = shared;
        auto locked = watch.lock();
        assert(locked && *locked == "report");
        assert(shared.use_count() == 3); // 仅演示本单线程位置
        assert(second.get() == shared.get());
    } // second 和 locked 离开，只剩 shared
    shared.reset();
    assert(watch.expired());
    auto missing = watch.lock();
    assert(!missing);
    std::cout << "unique_empty=" << !draft
              << " weak_expired=" << watch.expired() << '\n';
    return 0;
}
```

### Q1 · 新学

> [!question] 检查 1/6
> 所有权与借用的差别是什么？`get()` 获得的是什么？

> [!tip]- 回答后核对
> 所有权承担保留与最后清理的责任；借用只在目标有效期间访问。`get` 返回原始指针，不转移责任也不延寿；原所有者 `reset` 后该指针不能继续用来访问，也不能再据此建立独立管理者。

- [ ] 能独立回答，并说明适用边界。

### Q2 · 新学

> [!question] 检查 2/6
> 独占指针移动后与普通 `vector` 移动后的源状态能否使用同一条“必空”规则？

> [!tip]- 回答后核对
> 不能。`unique_ptr` 的本次移动明确把源置空，所以 `!draft` 合法且结果可预期；一般标准库对象移后只保证有效而未指定，不能把“移后必空”当通则。

- [ ] 能独立回答，并说明适用边界。

### Q3 · 巩固

> [!question] 检查 3/6
> 复制 `shared_ptr` 会复制目标字符串吗？什么时候目标销毁？

> [!tip]- 回答后核对
> 复制的是共同管理资格，不是字符串内容；最后一名强所有者放弃时销毁目标。本例 `second` 与 `locked` 离开后 `shared` 还在，只有 `shared.reset` 后才销毁 `"report"`；弱观察不阻止它。

- [ ] 能独立回答，并说明适用边界。

### Q4 · 新学

> [!question] 检查 4/6
> 为什么应保存 `watch.lock()` 的结果后再访问，而不靠 `expired()` 的旧结果？

> [!tip]- 回答后核对
> `lock` 成功返回强所有者，结果存活期间保留目标；失败返回空，检查后不访问。`expired` 只是一次状态观察，不能替未来访问保留目标，目标可能在检查后失去其他强所有者。

- [ ] 能独立回答，并说明适用边界。

### Q5 · 复习

> [!question] 检查 5/6
> 智能指针的管理者和动态目标是否有相同寿命？

> [!tip]- 回答后核对
> 不必相同。管理者是普通对象，可能在局部块结束时析构；独占责任可转交给其他管理者，共享目标也可由其他强所有者继续保留。必须分别跟踪管理者、目标和借用，不能只看指针变量作用域。

- [ ] 能独立回答，并说明适用边界。

### Q6 · 巩固

> [!question] 检查 6/6
> `shared_ptr` 能自动解决循环引用和目标并发修改吗？

> [!tip]- 回答后核对
> 不能。彼此强持有可能让强计数无法归零，可按语义把观察方向改 `weak_ptr`；共享目标的并发修改还需同步。`use_count` 只展示顺序计数，不是锁，也不是线程安全的业务判断依据。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手练习

> [!question] 一个练习
> 在上方对照程序的 `shared.reset();` 前，额外用 `auto keeper = watch.lock();` 保存强所有者。验收：`reset` 后 `watch` 尚未过期且 `keeper` 能读到 `"report"`；`keeper.reset()` 后 `watch` 过期，后续 `lock` 返回空。

> [!hint]- 卡住时先看提示
> 思路：在 `shared.reset()` 之前用 `watch.lock()` 拿一份 `shared_ptr`（`keeper`）。对比 `shared.reset()` 后与 `keeper.reset()` 后 `watch.expired()` 的变化，体会“弱引用不延长寿命”。

> [!tip]- 参考方法与验收
> 在内层结束后建立 `keeper` 并先确认非空；`shared.reset()` 后 `assert(!watch.expired())` 和 `*keeper == "report"`。再 `keeper.reset()`，检查 `expired` 与新的 `lock` 结果。`keeper` 必须保存为变量，临时 `lock` 的返回值若马上销毁，不能延寿到下一条语句。不要把过期后的旧 `borrowed` 或空 `lock` 结果解引用。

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

- [ ] 能画出无状态仿函数删除器（8B）与函数指针删除器（16B）的内存布局差异，并解释 EBO / `[[no_unique_address]]` 的作用。
- [ ] 已在本地用三文件（`widget.hpp`、`widget.cpp`、`client.cpp`）分步编译运行过 Pimpl，并亲手复现过 `sizeof incomplete type` 经典报错。
- [ ] 牢记 `release()` 与 `reset()` 的区别、工厂函数优先返回 `std::unique_ptr`，以及借用传参优先用 `T&` / `T*`。

## 规则依据

[C++20 工作草案 N4861 · unique.ptr.single.modifiers](https://github.com/cplusplus/draft/blob/n4861/source/utilities.tex#L9006)　核对要点为release 与 reset 对原有资源的不同效果。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-25_内存对齐alignas结构体填充与伪共享]]
- **下一课**　[[CPP-27_shared_ptr控制块解剖与线程安全边界]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

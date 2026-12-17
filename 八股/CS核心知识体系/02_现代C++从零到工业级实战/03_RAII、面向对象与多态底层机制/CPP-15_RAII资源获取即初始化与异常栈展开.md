---
id: CPP-15
title: RAII 资源获取即初始化与异常栈展开
aliases:
  - CPP-15
  - RAII
  - 异常栈展开
  - Stack Unwinding
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 13, 14"
  - "《The C++ Programming Language (4th)》Ch.13"
  - "《C++ Core Guidelines》R.1, E.6"
prerequisites:
  - "[[CPP-16_class封装类不变量初始化列表与explicit]]"
  - "[[CPP-17_析构拷贝控制与三五零法则]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - raii
  - exception
  - stack-unwinding
  - interview-high-freq
---

# CPP-15　用对象守住每条退出路径

第 14 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-12](<../02_复合类型、借用视图与内存生命周期/CPP-12_string_view零拷贝切片与悬垂铁律.md>)

**学完要能做到**　从析构顺序推导 RAII、异常展开和构造失败的边界。

**先修**　[CPP-16 让一笔订单只能处于允许的状态](<CPP-16_class封装类不变量初始化列表与explicit.md>) · [CPP-17 对象离开作用域时，谁应该留下、谁应该释放](<CPP-17_析构拷贝控制与三五零法则.md>)

## 先解决一个问题

订单处理器借来一个限额槽位，正常完成后还回去。校验失败时提前 return，忘了归还。再加一次文件读取，读取失败可能直接抛异常，原本写在函数末尾的归还代码也走不到。逐个给出口补一行释放，会让以后增加的每个出口都变成新的遗漏机会。

### 资源为什么可以交给对象

资源是用完需要交还的东西，除了内存，还包括文件、锁和本课的槽位。RAII 的常用做法是让一个成功构造的对象拥有归还责任。构造时建立有效状态，析构时完成清理。示例中的 int& 保存对计数器的引用，要求计数器比守卫活得久。删除复制构造和复制赋值，避免把一次借用复制成两份归还责任。示例只在单线程中演示，不能直接用普通整数协调并发请求。

### 正常返回与异常路径分别发生什么

进入 process 后建立守卫，空闲数从一变成零。正常走到函数末尾或者提前 return 都会离开局部块，守卫析构。执行 throw 时，控制流寻找能接收该异常的 catch。转移到外层处理器前，会清理沿途已完成构造且需要退出的自动对象，这个过程称为栈展开。示例在外层捕获异常后再读计数，应该看到一。这里假设存在匹配的处理器，不能把异常展开推广到进程强制终止。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["构造成功扣减"] --> N1["正常返回或抛出"] --> N2["析构归还"] --> N3["调用者重新观察"]
```

| 退出点 | 已建立的归还责任 | 最终空闲数 |
| --- | --- | --- |
| 构造前发现无可用槽位 | 无 | 仍为0 |
| 正常返回 | 局部守卫析构 | 恢复1 |
| 提前返回 | 局部守卫析构 | 恢复1 |
| 抛异常并被外层捕获 | 展开期间析构 | 处理器观察到1 |

### 对照代码读懂每一步

try 包围可能失败的工作。throw 创建异常并转移控制流，catch 按类型匹配。引用成员 free_ 始终绑定调用者的计数，那个整数必须比所有 Slot 活得久。若没有空位，构造在扣减之前抛出，此时没有完整的 Slot 可以析构。复制会让两个对象都声称要归还同一份名额，故两个复制操作都删除。

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <stdexcept>
class Slot {
    int &free_;

  public:
    explicit Slot(int &n) : free_(n) {
        if (n <= 0)
            throw std::runtime_error("busy");
        --free_;
    }
    Slot(const Slot &) = delete;
    Slot &operator=(const Slot &) = delete;
    ~Slot() {
        ++free_;
    }
};
void process(int &free, bool fail) {
    Slot active(free);
    assert(free == 0);
    if (fail)
        throw std::runtime_error("input");
    // 正常路径也由 active 在退出时归还。
}
int main() {
    // 两次调用使用同一份名额，前一次若未归还，下一次就无法开始。
    int free = 1;
    process(free, false);
    assert(free == 1);
    try {
        process(free, true);
    } catch (const std::runtime_error &) {
        assert(free == 1);
    }
    return free == 1 ? 0 : 1;
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 构造到一半失败由谁清理

假设一个会话有文件成员和缓冲成员，文件成功打开，构造缓冲时分配失败。整个会话尚未构造完成，不能依赖它自己的完整析构函数。但已构造完成的文件成员会按规则销毁。反过来，若构造函数体只保存一个未包装的外部句柄，随后又执行可能抛出的操作，就可能没有对象负责清理。获得资源后尽快放入带析构职责的成员，才能覆盖这段窗口。

### 析构函数不能替代需要反馈的关闭操作

关闭输出文件时可能发现写入失败。若调用者必须知道结果，就提供显式 finish 或 close，在正常路径检查错误并把对象标为已关闭。析构仍需兜底，但不应让异常逃出正在展开的析构路径。重复调用时还要明确是否允许以及怎样避免二次归还。

### 发生异常时谁负责归还

| 抛出位置 | 完整对象的析构 | 已经完成的子对象 |
| --- | --- | --- |
| 获取资源之前 | 当前构造未完成，不调用其析构 | 按已完成情况清理 |
| 成员构造途中 | 外层普通构造未完成 | 之前构造成功的成员逆序销毁 |
| 构造完成后的普通函数体 | 栈展开离开该作用域时执行 | 成员跟随完整对象清理 |
| 析构中再次抛出并逃逸 | 展开期间可能触发 terminate | 不能再指望外层捕获并补救 |

## 用同一条规则解释更多情况

先尝试回答“为什么把守卫写成一个匿名临时量会失效？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P051

在第二个成员构造时抛出异常。写下哪些成员已经成功建立，哪些析构函数没有资格执行。

> [!example]- 栈展开与捕获 · Exceptions
> C++20 · 已编译运行
>
> **机制与边界**
>
> 按值抛出、按 const 引用捕获，派生异常处理放前面。catch 内用 throw; 保留原异常。栈展开时若析构再让异常逃逸，程序会终止。
>
> 捕获基类引用避免构造被切片的副本。处理器中无参数 throw 会重抛当前异常对象，throw e 则按表达式静态类型重新构造。注意最具体的处理器要放在前面。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["构造守卫"]
>     N0 --> N1["抛出派生异常"]
>     N1 --> N2["栈展开清理"]
>     N2 --> N3["引用捕获"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <stdexcept>
>
> // 捕获基类引用避免构造被切片的副本。
> struct Guard {
>     bool &done;
>     ~Guard() {
>         done = true;
>     }
> };
>
> int main() {
>     // 异常越过局部块时守卫必须先析构，处理器才能观察到 done 已经置位。
>     bool done = false;
>     try {
>         Guard g{done};
>         throw std::runtime_error("bad");
>     }
>
>     catch (const std::exception &) {
>         assert(done);
>     }
>
>     // 预期结果　到达处理器时守卫已经析构
>     assert(done);
> }
> ```
>
> **预期结果**　到达处理器时守卫已经析构。
>
> **面试自测**
>
> **如何保留原始异常类型？**
>
> > [!answer]- 展开参考回答
> > 捕获基类引用避免构造被切片的副本。结合程序说明时，异常越过局部块时守卫必须先析构，处理器才能观察到 done 已经置位。
>
> **实战练习**
>
> 增加中间层捕获基类后重抛，在最外层确认能匹配 runtime_error。
>
> > [!tip]- 验收思路与错误定位
> > 中间层捕获 const std::exception& 后分别实验无参重抛和按捕获变量重新抛出。最外层先捕获 runtime_error，后捕获基类，观察两条路径是否保留动态类型。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P078

给提交操作配一个失败时回滚的守卫。确认成功后何时解除回滚职责。

> [!example]- 作用域守卫 · Idioms
> C++20 · 已编译运行
>
> **机制与边界**
>
> 惯用法解决反复出现的设计问题。先列复制成本、异常边界和所有权，再决定是否用交换提交、共享快照或隐藏实现。
>
> 当成对操作必须覆盖多条返回路径时，局部对象能把恢复动作绑定到作用域退出。被引用状态必须比守卫长寿，恢复动作应保证不抛异常，复制守卫可能重复执行。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["进入临时模式"]
>     N0 --> N1["保存旧值"]
>     N1 --> N2["提前返回"]
>     N2 --> N3["自动恢复"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 当成对操作必须覆盖多条返回路径时，局部对象能把恢复动作绑定到作用域退出。
> struct Restore {
>     int &target;
>     int old;
>     explicit Restore(int &x) : target(x), old(x) {
>     }
>     Restore(const Restore &) = delete;
>     ~Restore() {
>         target = old;
>     }
> };
> void temp(int &x) {
>     Restore guard(x);
>     x = 9;
>     if (x == 9)
>         return;
> }
>
> int main() {
>     // 进入函数时记录旧模式，局部守卫在提前返回时恢复原值。
>     int mode = 3;
>
>     temp(mode);
>     // 预期结果　提前返回后模式仍为 3
>     assert(mode == 3);
> }
> ```
>
> **预期结果**　提前返回后模式仍为 3。
>
> **面试自测**
>
> **什么时候适合用作用域守卫？**
>
> > [!answer]- 展开参考回答
> > 当成对操作必须覆盖多条返回路径时，局部对象能把恢复动作绑定到作用域退出。结合程序说明时，进入函数时记录旧模式，局部守卫在提前返回时恢复原值。
>
> **实战练习**
>
> 嵌套两层设置不同值，要求逐层恢复。
>
> > [!tip]- 验收思路与错误定位
> > 进入外层时保存 3 并改为 5，内层保存 5 再改为 9。退出内层应读到 5，退出外层恢复 3。把两个保存动作都推迟到修改之后会丢失旧值。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P083

对照正常返回、提前返回和异常三条路径，核对成功获取次数与归还次数。

> [!example]- 资源与析构 · RAII
> C++20 · 已编译运行
>
> **机制与边界**
>
> 资源一旦取得就交给对象，在析构中释放。构造中途抛异常时已完成构造的成员会析构，外层对象析构不会执行。用两个资源、第二个获取失败来验证。
>
> 析构适合兜底释放资源，但关闭或刷新也可能失败。需要确认写入结果时应显式检查刷新与关闭返回值，避免在栈展开期间再抛异常。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["打开临时文件"]
>     N0 --> N1["绑定关闭器"]
>     N1 --> N2["写入"]
>     N2 --> N3["离开作用域自动关闭"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <cstdio>
> #include <memory>
>
> // 观察目标　写入成功返回零，失败返回非零。
> int main() {
>     // 显式报告文件创建和写入错误，离开作用域由删除器兜底关闭。
>     std::unique_ptr<std::FILE, decltype(&std::fclose)> f(std::tmpfile(), &std::fclose);
>
>     if (!f)
>         return 1;
>
>     return std::fputs("ok", f.get()) < 0 ? 2 : 0;
> }
> ```
>
> **预期结果**　写入成功返回零，失败返回非零。
>
> **面试自测**
>
> **析构函数能否承担所有错误报告？**
>
> > [!answer]- 展开参考回答
> > 析构适合兜底释放资源，但关闭或刷新也可能失败。结合程序说明时，显式报告文件创建和写入错误，离开作用域由删除器兜底关闭。
>
> **实战练习**
>
> 改为显式检查 fflush，并模拟空文件句柄走提前退出分支。
>
> > [!tip]- 验收思路与错误定位
> > 写入库缓冲区成功后，最终刷新仍可能失败。要求严格错误报告时先检查 fflush，再按设计显式关闭，避免已关闭的句柄仍由拥有者重复释放。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P069 条件变量交接](<../../07_C++并发编程实战(CCIA全书精讲)/CON-04_condition_variable防虚假唤醒与阻塞队列.md#P069>)　把空位计数改成多线程等待条件。线程被唤醒后仍需在锁保护下重新检查条件。 完成主线并读并发模块的同步基础后回访。

## 合上代码做一次复盘

**面试问题**　为什么把守卫写成一个匿名临时量会失效？

> [!tip]- 回答与理由
> 临时对象通常在所在完整表达式结束时就销毁。写成独立一条创建临时守卫的语句，下一条业务操作开始前槽位可能已经归还。需要为守卫命名并将它放在恰好覆盖业务动作的块内。

**独立练习**　把可用槽位设为一，尝试在外层持有守卫时再借一次。内层应失败，外层仍然持有原槽位。随后分别测试提前返回和异常退出。。

> [!success]- 验收与解法
> 内层构造在扣减前拒绝请求，因此没有第二次归还。内层异常若在外层守卫的块内被捕获，应仍看到零；外层守卫离开才恢复为一。用两个不同位置的断言区分这些时间点。

**下一步**　[CPP-12 用 string_view 拆一条消息](<../02_复合类型、借用视图与内存生命周期/CPP-12_string_view零拷贝切片与悬垂铁律.md>)。下一课要解决的问题是如何区分拥有字符、借用字符和协议要求的零结尾。

## 第二遍精读与对照实验

建议读完[CPP-26 用 unique_ptr 表达唯一释放责任](<../04_智能指针与现代内存模型/CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面将本课核心机理拆成 **3 个独立小实验**，依次验证正常与异常栈展开的 LIFO 顺序、半构造对象的成员清理规则，以及析构双轨安全关闭。

### 3.0 准备实验工作目录

**步骤 1**：创建本课专属实验目录。

```bash
mkdir -p ~/cs-lab/cpp-15
```

- `-p`：若上级目录不存在则自动创建，目录已存在时不报错。

**步骤 2**：进入实验目录。

```bash
cd ~/cs-lab/cpp-15
```

- `cd`：切换当前工作目录至 `~/cs-lab/cpp-15`。

---

### 3.1 实验 1：正常路径与异常栈展开的严格 LIFO 顺序

新建 `exp1_lifo_unwind.cpp`，观察多层调用发生 `throw` 时，所有已构造局部对象的析构顺序。

```cpp
// exp1_lifo_unwind.cpp — 验证异常栈展开时局部对象的严格逆序 (LIFO) 析构
#include <iostream>
#include <stdexcept>
#include <string>
#include <utility>

class TraceGuard {
    std::string name_;
public:
    explicit TraceGuard(std::string name) : name_(std::move(name)) {
        std::cout << "[Ctor] " << name_ << '\n';
    }
    ~TraceGuard() noexcept { std::cout << "[Dtor] " << name_ << '\n'; }
    TraceGuard(const TraceGuard&) = delete;
    TraceGuard& operator=(const TraceGuard&) = delete;
};

void deep_call() {
    TraceGuard g1("deep::g1");
    TraceGuard g2("deep::g2");
    throw std::runtime_error("boom inside deep_call");
    TraceGuard g3("deep::g3 (never constructed)");  // 控制流永不抵达这里
}

int main() {
    try {
        TraceGuard outer("main::outer");
        deep_call();
    } catch (const std::exception& e) { std::cout << "[Catch] " << e.what() << '\n'; }
    return 0;
}
```

**步骤 1**：编译实验 1。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_lifo_unwind.cpp -o exp1_lifo_unwind
```

- `-std=c++20`：启用 C++20 标准。
- `-O2`：开启二级优化（验证即便开启优化，零开销异常表仍精确执行每一层析构）。
- `-Wall -Wextra`：开启常见及扩展警告检查。
- `-o exp1_lifo_unwind`：指定输出可执行文件名。

**步骤 2**：运行实验 1。

```bash
./exp1_lifo_unwind
```

预期输出与字段解读：

```text
[Ctor] main::outer
[Ctor] deep::g1
[Ctor] deep::g2
[Dtor] deep::g2
[Dtor] deep::g1
[Dtor] main::outer
[Catch] boom inside deep_call
```

- 构造顺序是 `outer -> g1 -> g2`，`throw` 之后控制流跳过 `g3`，按严格逆序 `g2 -> g1 -> outer` 析构完毕，最后才进入 `catch` 块打印错误信息。

---

### 3.2 实验 2：构造函数初始化列表中途抛异常规则

新建 `exp2_partial_ctor.cpp`，亲眼验证当 `m2` 构造抛异常时，`m1` 会被自动析构，而 `~Composite` 本身绝不会执行。

```cpp
// exp2_partial_ctor.cpp — 验证半构造对象: 已构造的 m1 自动析构, 本体析构跳过
#include <iostream>
#include <stdexcept>
#include <string>

struct Member {
    std::string label;
    Member(std::string s, bool fail = false) : label(std::move(s)) {
        std::cout << "[Member Ctor] " << label << '\n';
        if (fail) throw std::runtime_error("failed at " + label);
    }
    ~Member() noexcept { std::cout << "[Member Dtor] " << label << '\n'; }
};

struct Composite {
    Member m1;  // 构造顺序严格由类内声明顺序决定（先 m1，后 m2）
    Member m2;
    Composite() : m1("m1"), m2("m2", true) { std::cout << "[Composite body] never\n"; }
    ~Composite() noexcept { std::cout << "[~Composite] never called!\n"; }
};

int main() {
    try { Composite c; }
    catch (const std::exception& e) { std::cout << "[Catch] " << e.what() << '\n'; }
    return 0;
}
```

**步骤 1**：编译实验 2。

```bash
g++ -std=c++20 -Wall -Wextra exp2_partial_ctor.cpp -o exp2_partial_ctor
```

**步骤 2**：运行实验 2。

```bash
./exp2_partial_ctor
```

预期输出与字段解读：

```text
[Member Ctor] m1
[Member Ctor] m2
[Member Dtor] m1
[Catch] failed at m2
```

- `[Member Dtor] m1` 被自动调用，说明只要成员本身是 RAII 对象，半构造时绝不会泄漏。
- `[~Composite]` 和 `[Member Dtor] m2` 都没有出现，因为 `Composite` 本体和 `m2` 均未完成构造。

---

### 3.3 实验 3：双轨安全关闭（防止析构抛异常触发 `std::terminate()`）

新建 `exp3_dtor_noexcept.cpp`，展示工业界标准“显式 `close()` + 析构 `try-catch` 兜底”的写法。

```cpp
// exp3_dtor_noexcept.cpp — 双轨关闭策略：显式 close() 可抛异常，析构兜底吞异常
#include <iostream>
#include <stdexcept>

class SafeChannel {
    bool open_ = true;
public:
    // 轨道 1：显式关闭接口，允许抛出异常供调用方检查并处理
    void close() {
        if (!open_) return;
        open_ = false;
        throw std::runtime_error("flush failed while closing channel");
    }

    // 轨道 2：本例的析构函数不抛出，仅负责兜底清理，此处不允许异常逃逸
    ~SafeChannel() noexcept {
        if (open_) {
            try {
                close();
            } catch (const std::exception& e) {
                std::cout << "[Dtor fallback] swallowed error: " << e.what() << '\n';
            }
        }
    }
};

int main() {
    std::cout << "--- Case A: explicit close() catches error ---\n";
    try {
        SafeChannel ch1;
        ch1.close();
    } catch (const std::exception& e) {
        std::cout << "[Main catch] " << e.what() << '\n';
    }

    std::cout << "--- Case B: forgot close(), dtor swallows safely ---\n";
    {
        SafeChannel ch2;  // 离开作用域自动触发兜底清理，进程不会崩溃
    }
    std::cout << "Program exited cleanly.\n";
    return 0;
}
```

**步骤 1**：编译实验 3。

```bash
g++ -std=c++20 -Wall -Wextra exp3_dtor_noexcept.cpp -o exp3_dtor_noexcept
```

**步骤 2**：运行实验 3。

```bash
./exp3_dtor_noexcept
```

预期输出与字段解读：

```text
--- Case A: explicit close() catches error ---
[Main catch] flush failed while closing channel
--- Case B: forgot close(), dtor swallows safely ---
[Dtor fallback] swallowed error: flush failed while closing channel
Program exited cleanly.
```

- Case A 展示调用方主动 `close()` 可以安全拿到失败异常；Case B 展示即使调用方忘了关，析构函数也会兜底关闭并吞掉异常，保住整个进程不被 `std::terminate()` 杀死。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能准确推演多层调用异常栈展开的 LIFO 析构顺序，并讲透“半构造对象不调自身析构、已构造成员自动析构”的原理。
- [ ] 已分别编译运行 `exp1_lifo_unwind.cpp`、`exp2_partial_ctor.cpp`、`exp3_dtor_noexcept.cpp`，验证栈展开顺序、成员清理与双轨关闭。
- [ ] 在日常代码中彻底淘汰裸 `new`/`delete` 成对资源管理，贯彻“成员全 RAII 托管 + 析构双轨禁抛 + 按 `const&` 捕获异常”。

## 规则依据

[C++20 工作草案 N4861 · except.ctor](https://github.com/cplusplus/draft/blob/n4861/source/exceptions.tex#L363)　核对要点为构造失败时已初始化子对象的清理。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-17_析构拷贝控制与三五零法则]]
- **下一课**　[[CPP-12_string_view零拷贝切片与悬垂铁律]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

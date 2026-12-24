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

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::runtime_error` / `std::exception` | `<stdexcept>`（C++98） | 标准运行时异常及其基类；构造接收错误消息，`e.what()` 返回 `const char*` 说明 | 捕获异常一律写 **`catch (const std::exception& e)`**（防对象切片）；派生类 `catch` 放前面；重新抛出原异常用裸 `throw;` 而非 `throw e;` |
| `std::unique_ptr<T, Deleter>` | `<memory>`（C++11） | 独占式智能指针；P083 传入自定义删除器 `decltype(&std::fclose)` 托管 C `FILE*`，`.get()` 返回裸指针而不交出所有权 | 默认删除器只调 `delete`，托管 `FILE*` / `fd` / `malloc` 必须显式指定关闭/释放函数；析构自动触发兜底清理 |
| `std::tmpfile()` / `std::fputs(s, f)` / `std::fclose(f)` | `<cstdio>`（C++98） | 创建临时二进制文件（失败返回 `nullptr`）、写 C 字符串（失败返回负数 `EOF`）、关闭文件（失败返回 `EOF`） | 需要报告刷新/关闭错误时，先显式 `std::fflush`/`std::fclose` 并查返回值，不要全指望析构函数 |
| `std::move(x)` | `<utility>`（C++11） | 将按值传入的 `std::string` 形参转为右值，移动进成员变量（避免二次拷贝） | 对 `const` 对象无效；不要用于局部返回值 |
| `noexcept` / `std::terminate()` | 语言关键字 / `<exception>`（C++11 / C++98） | `noexcept` 承诺函数不向外抛异常；若异常逃出 `noexcept` 函数（含默认 `noexcept` 的析构函数）或栈展开期间二次抛异常，运行时直接调用 `std::terminate()` 强杀进程 | 析构函数采用**双轨策略**：提供可抛/返错的显式 `close()`，析构内部用 `try { close(); } catch (...) {}` 兜底 |
| `= delete`（类成员声明） | 语言语法（C++11） | 在**编译期**禁止拷贝构造/拷贝赋值（防止资源守卫被复制成两份归还责任） | 与运行时释放堆内存的 `delete ptr;` 表达式完全无关 |
| `std::string` / `std::cout` / `assert` | `<string>` / `<iostream>` / `<cassert>` | 字符串 / 标准输出 / 运行期断言 | 勿写匿名临时守卫 `Slot{free};`（分号处立刻析构失效），必须起名字 |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `g++ -std=c++20 -O2 -Wall -Wextra` | 启用 C++20、二级优化（验证优化下异常展开表仍精确执行 LIFO 析构）及常规/额外告警 | 部分实验亦用到 `-pedantic-errors` 拒收非标准扩展 |
| `mkdir -p` / `cd` / `-o` / `./` | 递归建目录 / 切换目录 / 指定输出可执行文件名 / 运行当前目录程序 | 若实验 1 的 `deep_call` 漏写 `try/catch`，未捕获异常同样会触发 `std::terminate` |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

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

### 补充热身：嵌套 `Lease` 计数与 RAII 边界

用整型计数器 `active` 模拟占用名额（非真实操作系统句柄）：

```cpp
int active{0};
{
    Lease first{active};  // active: 0 -> 1
    {
        Lease second{active}; // active: 1 -> 2
    } // second 先析构: 2 -> 1
} // first 后析构: 1 -> 0
```

**预测**　若把 `second` 挪到与 `first` 同一层（仍写在它后面），原来内层的空块结束时、两者共同的块结束后，`active` 各是多少？

> [!tip]- 用定义所在的块判断
> 空块里没有要归还的名额，出来时仍为 `2`。共同的块结束时按逆序先销毁 `second` 再销毁 `first`，计数依次降到 `1`、`0`。

> [!note] RAII vs 业务回滚、类内 `= delete` vs `delete`
> - RAII 管资源句柄归还，**不自动撤销已经发生的业务副作用**（如扣款后写日志失败的余额恢复需事务或补偿）。
> - `Lease(const Lease&) = delete;` 是在**编译期禁用操作**；`delete ptr;` 是运行时释放动态内存，二者互不相干。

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

## 巩固自测与动手改写

本组自测与改写基于下方 `Lease` 计数模型（`C++17 教学对照示例`），最低通关要求：遮住表格写出三种 `mode` 在退出前后各有几个名额，解释构造失败时“成员已完成、整体未完成”以及双名额析构顺序。

```cpp
#include <cassert>
#include <iostream>
#include <stdexcept>

class Lease { // 用计数模拟一份资源的获取/释放，不调用操作系统 API
    int& active_; // 借用计数器；计数器必须活得比 Lease 久
public:
    explicit Lease(int& active) : active_{active} { ++active_; }
    ~Lease() noexcept { --active_; } // 自动归还；不允许异常逃出
    Lease(const Lease&) = delete;            // 禁止复制，防重复归还
    Lease& operator=(const Lease&) = delete; // 同样禁止复制赋值
};

void work(int& active, int mode) {
    Lease lease{active};
    assert(active == 1);
    if (mode == 0) { return; } // 提前返回仍自动析构 lease
    if (mode == 1) { throw std::runtime_error{"work failed"}; }
} // mode 为 2 时正常到达末尾，同样析构

class Broken {
    Lease lease_; // 成员先于构造函数体建立
public:
    explicit Broken(int& active) : lease_{active} {
        throw std::runtime_error{"construction failed"};
    } // 整体构造失败，已完成的 lease_ 成员仍会清理
};

int main() {
    int active{0};
    work(active, 2); // 正常结束路径
    assert(active == 0);
    work(active, 0); // 提前返回路径
    assert(active == 0);
    bool work_caught{false};
    try {
        work(active, 1); // 工作中抛错，离开时自动清理
    } catch (const std::runtime_error&) { work_caught = true; }
    assert(work_caught && active == 0);
    bool constructor_caught{false};
    try {
        Broken object{active}; // 失败前成员已经接管了名额
    } catch (const std::runtime_error&) { constructor_caught = true; }
    assert(constructor_caught && active == 0);
    std::cout << "active=" << active << " caught=" << work_caught
              << ',' << constructor_caught << '\n';
    return 0;
}
```

### Q1 · 新学

> [!question] 检查 1/6
> RAII 中的资源、获取和释放在上述对照程序中各对应什么？

> [!tip]- 回答后核对
> 资源是一份名额；`Lease` 构造时计数加一表示获取，析构减一表示归还。对象生命周期绑定责任，减少退出分支漏释放；这只是计数模型，不是文件或 POSIX API 的实际验证。

- [ ] 能独立回答，并说明适用边界。

### Q2 · 新学

> [!question] 检查 2/6
> `work` 的三种 `mode` 离开函数后，`active` 各是多少？

> [!tip]- 回答后核对
> 从 0 调用，三种都归零。`mode == 2` 在末尾清理，`mode == 0` 在 `return` 时清理，`mode == 1` 展开到 `main` 的 `catch` 前清理；`mode == 1` 不会继续执行 `throw` 后的正常工作。

- [ ] 能独立回答，并说明适用边界。

### Q3 · 巩固

> [!question] 检查 3/6
> 为什么计数器放在 `main`，`Lease` 中只保存引用？

> [!tip]- 回答后核对
> `Lease` 的析构需要修改计数器，因此计数器必须仍活着。`main` 比被调用函数中的 `Lease` 寿命长，满足借用关系；RAII 对象不会自动延长任意被引用对象的寿命。

- [ ] 能独立回答，并说明适用边界。

### Q4 · 新学

> [!question] 检查 4/6
> `Broken` 构造失败时会调用完整 `Broken` 的析构吗？谁归还名额？

> [!tip]- 回答后核对
> 不会把未完成构造的完整对象当作正常对象析构；已成功构造的 `Lease` 成员会被清理并减计数。把获取封装到成员能覆盖此失败路径，裸资源不自动获得这种保护。

- [ ] 能独立回答，并说明适用边界。

### Q5 · 复习

> [!question] 检查 5/6
> 类声明中的 `= delete` 为什么不等于删除对象？

> [!tip]- 回答后核对
> 它在编译期禁止对应操作，不执行运行时销毁。这里禁止复制，避免获取一次后多份 `Lease` 都归还；对象的正常释放由 `~Lease` 自动执行，与 `delete` 表达式也不同。

- [ ] 能独立回答，并说明适用边界。

### Q6 · 巩固

> [!question] 检查 6/6
> 资源计数归零能证明业务全部回滚、所有崩溃场景都安全吗？

> [!tip]- 回答后核对
> 不能，只证明当前受测路径归还名额。已发生的余额修改等副作用需要事务或补偿；进程强制终止不承诺普通栈展开，本例也未验证实际操作系统句柄或并发。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手练习

> [!question] 一个练习
> 在上方对照程序中新增 `nested(int& active)`，按顺序创建两份 `Lease`，断言计数为 2，再抛 `runtime_error`。`main` 从 0 调用并捕获，验收异常被捕获且计数归零；解释归还顺序。

> [!hint]- 卡住时先看提示
> 思路：在 `nested` 中依次构造两个 `Lease`，先用 `assert` 确认 `active == 2`，再 `throw`。观察 `catch` 之后 `active` 是否回到 0，并口述哪一个 `Lease` 先析构。

> [!tip]- 参考方法与验收
> 函数中 `Lease first{active}; Lease second{active};`，检查 `active == 2` 后 `throw`。`main` 单独设置捕获标志，在 `catch` 后检查它及 `active == 0`。`second` 后完成构造，先析构使计数从 2 到 1，`first` 再使其到 0。不要复用 `work` 中 `active == 1` 的断言，因为嵌套持有两份改变了前提。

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

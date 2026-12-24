---
id: CPP-36
title: Lambda 闭包匿名类与 std::function 成本
aliases:
  - CPP-36
  - Lambda闭包
  - 匿名类
  - std::function
  - 类型擦除
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "Effective Modern C++ Item 31, Item 32, Item 34"
  - "C++20 - The Complete Guide Ch.12"
  - "ISO/IEC 14882:2020 (C++20) [expr.prim.lambda]"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-16_class封装类不变量初始化列表与explicit]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
  - "[[CPP-35_STL三大容器内存布局与迭代器失效全表]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - lambda
  - closure
  - std-function
  - type-erasure
---

# CPP-36　把一条筛选规则装进闭包

第 36 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-37](<CPP-37_现代错误处理异常安全optional与variant.md>)

**学完要能做到**　推导捕获发生的时刻，判断回调交出去后谁还活着。

**先修**　[CPP-11 地址还在，对象还在吗](<../02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>) · [CPP-16 让一笔订单只能处于允许的状态](<../03_RAII、面向对象与多态底层机制/CPP-16_class封装类不变量初始化列表与explicit.md>) · [CPP-18 std::move 到底改变了什么](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>) · [CPP-30 让类型和长度成为编译期参数](<CPP-30_类模板特化偏特化与非类型模板参数.md>) · [CPP-35 选择容器之后，哪些位置还能用](<CPP-35_STL三大容器内存布局与迭代器失效全表.md>)

## 先解决一个问题

用户把报警线从 10 改成 20。此前排队的任务处理价格 15 时，应该报警吗？如果规则按下单时冻结就该报警，如果按执行时读取就不该报警。同一行比较表达式可以具有这两种语义。差别藏在方括号里。

### 从函数到带数据的对象

先看 [limit](int p){return p>=limit;}。方括号说明从外界带进哪些状态，圆括号列出未来调用才提供的参数，大括号中是每次执行的操作。求值这个表达式产生一个闭包对象，可以先存起来，过一会儿用 rule(15) 调用。可以想象一个带 limit 成员、重载了调用运算符的匿名类。每处 lambda 表达式有自己的闭包类型，所以通常用 auto 接收。

### 拷贝哪一层，借用哪一层

按值捕获普通整数时，创建闭包就用当前值初始化相应成员。后来改原变量不会更新快照。按引用捕获访问原对象，闭包即使复制多份也不会给原对象续命。默认按值捕获的普通成员在调用中不可修改，写 mutable 可以修改闭包自己的状态。按值复制一个指针或视图仅复制了访问路径。捕获 this 同样需要保证对象寿命，[*this] 才会复制当前对象，其成员若仍借用外部数据，还要继续往下查。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["创建两个闭包"] --> N1["改变阈值"] --> N2["同价调用"] --> N3["对照两个答案"]
```

| 时间 | 快照规则 | 引用规则 |
| --- | --- | --- |
| limit等于10时创建 | 保存10 | 关联原变量 |
| 把limit改成20 | 仍是10 | 读到20 |
| 调用时传15 | 通过 | 拒绝 |
| 离开局部作用域 | 整数副本可继续使用 | 不得再访问原变量 |

### 对照代码读懂每一步

在纸上把 fixed 画成一个独立的 10，把 live 画成指向 limit 的箭头。若必须延迟到本函数退出以后才调用，前者仍有状态，后者依赖的局部量却已经不存在。再考虑把 limit 换成指针，即使复制指针本身也没有复制价格表。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 算法与闭包接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::function<Sig>` | `<functional>`（C++11） | 类型擦除可调用包装器，统一容纳函数指针、仿函数与闭包；超出 SBO 缓冲区阈值（常为 16B~32B，随库实现）会触发堆分配，且存在间接调用开销。 | **C++20 中目标必须可复制**，因此不能装入捕获了 `std::unique_ptr` 的只移动闭包（C++23 提供 `std::move_only_function`）；装进 `std::function` **不解决**引用捕获悬空。 |
| `std::find_if` / `std::remove_if` / `std::sort` | `<algorithm>`（C++98） | `find_if(first, last, pred)` 返回首个匹配迭代器或 `end()`；`remove_if` 将保留项压紧并返回逻辑尾 `new_end`；`sort(first, last, comp)` 原地排序。 | **`remove_if` 不改变容器 `size()`**，必须接 `erase(new_end, end())`；`comp` 须满足严格弱序（禁 `<=`）；`std::list` 不能传给 `std::sort`。 |
| `std::invocable<F, Args...>` | `<concepts>`（**C++20**） | 约束类型 `F` 能以 `Args...` 参数调用，用于零开销模板回调（支持只移动闭包）。 | **C++17 无 `<concepts>`**，改用无约束模板或 `std::is_invocable_v<F, Args...>`。 |
| `operator new` / `operator delete` / `std::bad_alloc` | `<new>`（C++98；带大小 `delete` C++14） | 实验 3 全局重载以统计堆分配次数；失败时抛 `std::bad_alloc{}`。 | **重载体内严禁调用 `std::cout`** 等可能再次触发分配的接口，防止无限递归；须使用 `std::malloc`/`std::free`。 |
| `std::malloc` / `std::free` | `<cstdlib>`（C++98） | 实验 3 自定义 `operator new`/`delete` 底层调用的 C 堆分配/释放函数。 | 返回 `nullptr` 时应抛 `std::bad_alloc` 而非返回空指针给标准 `new`。 |
| `std::unique_ptr<T>` / `std::make_unique<T>` | `<memory>`（C++11 / C++14） | 独占智能指针；配合 **C++14** 初始化捕获 `[p = std::move(up)]` 移入闭包后，闭包变为只移动类型。 | 不可用 `std::function` 承载只移动闭包，应优先用模板参数 `F&&` 传递。 |
| `std::is_copy_constructible<T>` | `<type_traits>`（C++11） | 编译期检查类型是否可拷贝构造（C++17 提供 `*_v` 简写）。 | P087 用 `static_assert(!std::is_copy_constructible<decltype(f)>::value)` 验证闭包已不可复制。 |
| `std::move` / `std::forward<F>` / `std::array` / `std::vector` | `<utility>` / `<array>` / `<vector>` | 值类别转换/完美转发、16×`int` 大捕获数组（64B 撑爆 SBO）、元素容器（`empty`/`front`/`size`/`begin`/`end`/`erase`）。 | **Lambda 版本演进**：C++14 初始化捕获；C++20 模板 Lambda（`[]<typename T>`）与无捕获 Lambda 默认构造。 |
| `std::cout` / `assert` | `<iostream>` / `<cassert>` | 打印闭包 `sizeof`、分配次数与结果，断言核对状态。 | 成员函数内慎用 `[=]`（可能暗捕 `this` 指针引发悬垂，C++20 建议显式 `[=, *this]` 或列出变量）。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准（实验 1 模板 Lambda `[]<typename T>` 与实验 2 `std::invocable`/无捕获默认构造 **必需**）。 | 巩固自测的算法示例为 **C++17 对照示例**，用 `-std=c++17` 即可编译。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` / `-o <file>` | 二级优化、全面警告、严格标准检查、指定输出可执行文件名。 | `std::function` 的 SBO 缓冲区大小属标准库实现细节，不同编译器测出的阈值可能不同。 |
| `mkdir -p` / `&&` / `cd` / `./` / `.\demo.exe` | 递归建目录、条件切换目录、从当前目录执行程序。 | `exp3` 中将 `small_lambda` 改大到 20B 即可直观观测 `heap allocs` 从 `0` 跳为 `1`。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <functional>
std::function<bool(int)> freeze(int limit) {
    // 返回对象保留整数副本，函数退出后仍能判断。
    return [limit](int p) { return p >= limit; };
}
int main() {
    // 先建立规则，再改变原值，确保两种捕获方式能够区分。
    int limit = 10;
    auto fixed = freeze(limit);
    auto live = [&limit](int p) { return p >= limit; };
    limit = 20;
    assert(fixed(15));
    assert(!live(15)); // 这一刻 limit 仍活着。
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 怎样保存不同类型的规则

模板参数可以让编译器知道具体可调用类型。若一个槽位在运行中需要装入不同的可调用对象，可以用 std::function<bool(int)> 统一调用接口。它把具体类型隐藏在管理和调用逻辑后面，可能有间接调用和动态分配。C++20 中其目标需要可复制。初始化捕获把 unique_ptr 移入闭包后通常只可移动，此时可直接按具体类型传递，别强行装进这个槽位。

### 函数返回之后才出错

把工厂里的 [limit] 改成 [&limit]，返回时形参已经结束寿命。无需运行这个错误版本，画出创建、返回、调用三个时刻就能判断。若规则确实要反映最新设置，可以把新设置作为调用参数传入，让调用者负责提供有效数据。异步并发更新还需额外同步。

### 阅读回调时逐项核对

| 捕获 | 保留下来的是什么 | 失效风险 |
| --- | --- | --- |
| 按值捕获普通整数 | 创建时的值 | 可能与最新配置不同 |
| 按引用捕获 | 对原变量的访问路径 | 调用晚于目标寿命 |
| 捕获 this | 对原对象的访问路径 | 成员函数返回不保证对象活到回调执行 |
| 初始化捕获移动句柄 | 闭包中的独占所有权 | 闭包可能不再可复制 |

### 补充热身：可调用规则、半开范围与严格弱序

在给 `std::find_if`、`std::remove_if`、`std::sort` 传 lambda 回调之前，先用普通函数看清三个基础约定：

- **半开范围 `[first, last)`**：包含 `first` 但不包含 `last`，空范围满足 `first == last`；`end()` 是尾后哨兵，只能比较不能解引用。
- **`remove_if` + `erase` 两步过滤**：`std::remove_if` 只把保留元素稳定压紧到前缀并返回逻辑尾 `new_end`，物理 `size()` 不变；必须再调用 `erase(new_end, end())` 才真正缩短容器。
- **严格弱序比较器**：返回 `true` 仅表示 `a` 排在 `b` 前面，对自身比较必须为 `false`（禁写 `<=`），且等价关系可传递。

**预测**　对 `{11:5, 12:-1, 13:5, 14:2}` 移除负分后按“分数降序、同分编号升序”排序，`11` 和 `13` 谁在前？若只改比较器，不改原来的返回值检查 `front().id == 14`，程序会返回成功吗？

> [!tip]- 连同返回值检查一起看
> 都是 5 分，`11` 在前（编号升序），排序结果为 `11, 13, 14`。若原返回检查仍要求首项为 `14`，则必须同步更新验收条件。

## 用同一条规则解释更多情况

先尝试回答“把 lambda 存进 std::function 能解决悬空吗？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P020

先创建一份闭包，调用一次后复制。记录两个实例分别保留的计数，解释共享和复制的差别。

> [!example]- 闭包状态 · Lambdas
> C++20 · 已编译运行
>
> **机制与边界**
>
> 值捕获把状态保存在闭包，引用捕获依赖外部寿命。令 n=1 后创建两种闭包，再改成 2，预期分别读到 1 和 2。返回闭包时检查引用是否已经悬空。
>
> 值捕获初始化闭包内部状态。mutable 允许修改这份状态，多次调用同一闭包可以累计。引用捕获访问外部变量，闭包存活时间超过变量时会悬空。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["n=1"]
>     N0 --> N1["创建两个闭包"]
>     N1 --> N2["修改n为2"]
>     N2 --> N3["分别观察1和2"]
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
>     // 闭包持有独立计数，连续两次调用之间其成员值会保留。
>     int n = 1;
>     auto copy = [n]() mutable { return ++n; };
>
>     auto ref = [&n] { return n; };
>     n = 2;
>
>     // 预期结果　闭包副本从 2 增到 3，引用仍见 2
>     assert(copy() == 2 && copy() == 3 && ref() == 2);
> }
> ```
>
> **预期结果**　闭包副本从 2 增到 3，引用仍见 2。
>
> **面试自测**
>
> **mutable 能让值捕获改回原变量吗？**
>
> > [!answer]- 展开参考回答
> > 值捕获初始化闭包内部状态。结合程序说明时，闭包持有独立计数，连续两次调用之间其成员值会保留。
>
> **实战练习**
>
> 复制一次有状态闭包，两份分别调用，确认计数各自推进。
>
> > [!tip]- 验收思路与错误定位
> > 在第一次调用前复制闭包。两份闭包的第一次调用都得到 2。换成引用捕获并在闭包内递增同一外部变量，按顺序调用则会依次得到 2 和 3。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P087

把独占资源移入闭包，检查原句柄和闭包能否复制。说明这种所有权为什么影响回调容器的选择。

> [!example]- 移动捕获的演进 · C++ 11 / 14
> C++20 · 已编译运行
>
> **机制与边界**
>
> C++11 引入移动语义与 lambda。C++14 可用初始化捕获把 unique_ptr 移进闭包。检查原指针为空、闭包可移动但不可复制。
>
> C++11 可以按值捕获普通变量，但直接复制独占指针会失败。初始化捕获可以从表达式构造闭包成员，允许移动专属资源，闭包自身也随成员失去复制能力。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["独占资源"]
>     N0 --> N1["初始化捕获转移"]
>     N1 --> N2["源为空"]
>     N2 --> N3["闭包保管"]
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
> #include <utility>
>
> int main() {
>     // 初始化捕获把独占指针放进闭包，原始变量清空，闭包不能复制。
>     auto p = std::make_unique<int>(4);
>     auto f = [q = std::move(p)] { return *q; };
>
>     // 预期结果　源指针为空，闭包返回 4
>     static_assert(!std::is_copy_constructible<decltype(f)>::value, "move only");
>
>     assert(!p && f() == 4);
> }
> ```
>
> **预期结果**　源指针为空，闭包返回 4。
>
> **面试自测**
>
> **C++14 初始化捕获补上了什么能力？**
>
> > [!answer]- 展开参考回答
> > C++11 可以按值捕获普通变量，但直接复制独占指针会失败。结合程序说明时，初始化捕获把独占指针放进闭包，原始变量清空，闭包不能复制。
>
> **实战练习**
>
> 把闭包移给另一个变量后只调用新变量。尝试复制并记录诊断。
>
> > [!tip]- 验收思路与错误定位
> > 闭包移动后只调用新的拥有者。原闭包仍可析构，但其中独占指针可能已经为空；直接执行原来的解引用逻辑会违反非空前提。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P130 框架与控制反转](<../08_第三方库实训/P130_框架与控制反转.md#P130>)　让框架决定什么时候调用注册函数。画出调用权移交前后捕获对象的寿命。 完成主线后按项目需要选做。
- [P132 Qt事件循环](<../08_第三方库实训/P132_Qt事件循环.md#P132>)　把回调放到事件循环中延后执行，区分连接仍存在与目标对象仍存活。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　把 lambda 存进 std::function 能解决悬空吗？

> [!tip]- 回答与理由
> 它负责管理目标闭包的寿命。闭包内部引用的对象仍有自己的寿命。检查每一个捕获项的最短有效期，以及最后一次调用何时结束。

**独立练习**　让两份规则各自统计调用次数，再观察复制发生的时刻。

> [!success]- 验收与解法
> 用 [n=0]() mutable {return ++n;}，先调用一次得到 1，再复制，原件和副本的下一次调用都得到 2。若想共享次数，需要显式共享有足够寿命的状态。

**下一步**　[CPP-37 缺失、失败与一次完整提交](<CPP-37_现代错误处理异常安全optional与variant.md>)。下一课要解决的问题是如何区分 optional、variant 与异常，证明失败时原状态保持不变。

## 第二遍精读与对照实验

建议读完[CPP-38 跟着一个元素走过惰性流水线](<CPP-38_C++20_Ranges惰性视图投影与dangling.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

我们不把所有概念混在一个大文件里，而是拆成 **3 个各自独立、15~30 行的微实验**，每看懂一个机制就亲手编译跑通一个。

### 3.1 准备实验目录

**这一步干什么**：在用户主目录下创建本课专属的实验工作目录并进入该目录。

```bash
mkdir -p ~/cs-lab/cpp-36 && cd ~/cs-lab/cpp-36
```

**参数与符号解释**：
- `mkdir`：创建目录的命令（make directory）。
- `-p`：递归创建父目录；如果 `~/cs-lab/cpp-36` 已经存在也不会报错。
- `~`：代表当前用户的主目录（如 `/home/alice`）。
- `&&`：逻辑与连接符，只有前一条命令成功（退出码为 0）才执行后面的 `cd` 切换目录。

**预期输出**：该命令成功时不输出任何文字，终端提示符的当前路径会变成 `~/cs-lab/cpp-36`。

---

### 3.2 实验 1：观察 Lambda 体积、`mutable` 隔离与 C++20 模板 Lambda

**这一步干什么**：编写最小程序 `exp1_closure.cpp`，亲眼验证无捕获/有捕获闭包的字节大小、`mutable` 只改副本不改外面的原变量，以及 C++20 显式模板参数 Lambda。

```cpp
// exp1_closure.cpp
#include <iostream>
#include <vector>

int main() {
    auto empty_fn = []() {};
    int a = 10, b = 20;
    auto two_ints_fn = [a, b]() { return a + b; };
    std::cout << "sizeof(empty_fn) = " << sizeof(empty_fn) << "B\n";
    std::cout << "sizeof(two_ints_fn) = " << sizeof(two_ints_fn) << "B\n";

    // mutable 剥除 operator() 的 const，仅修改闭包内部副本
    int counter = 0;
    auto inc = [counter]() mutable { return ++counter; };
    std::cout << "inc() twice: " << inc() << ", " << inc()
              << " | outer counter = " << counter << "\n";

    // C++20 显式模板参数 Lambda：直接提取容器元素类型 T
    auto vec_head = []<typename T>(const std::vector<T>& v) -> T {
        return v.empty() ? T{} : v.front();
    };
    std::vector<int> nums{42, 84};
    std::cout << "vec_head = " << vec_head(nums) << "\n";
    return 0;
}
```

**步骤 1：编译 `exp1_closure.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_closure.cpp -o exp1_closure
```

- `g++`：GNU C++ 编译器。
- `-std=c++20`：启用 C++20 标准（允许 `[]<typename T>` 模板 Lambda）。
- `-O2`：开启二级编译器优化（模拟生产构建）。
- `-Wall -Wextra`：开启常用与额外告警，帮你提前揪出潜在 bug。
- `-o exp1_closure`：指定输出的可执行文件名为 `exp1_closure`。
- **预期输出**：无任何报错与警告，静默退出并在当前目录生成可执行文件 `exp1_closure`。

**步骤 2：运行 `exp1_closure`**

```bash
./exp1_closure
```

- `./`：显式告诉 Shell 从**当前目录**寻找可执行文件（Linux 默认不在当前目录查命令）。
- **预期输出与关键字段解读**：

```text
sizeof(empty_fn) = 1B
sizeof(two_ints_fn) = 8B
inc() twice: 1, 2 | outer counter = 0
vec_head = 42
```

- `1B` 与 `8B` 印证了闭包就是普通结构体：空类占 1 字节占位，捕获两个 `int` 正好占 8 字节。
- `outer counter = 0` 说明 `mutable` 修改的只是匿名类内部的成员变量副本，外部 `counter` 丝毫未动。

---

### 3.3 实验 2：无捕获转裸函数指针 + 移动捕获配合零开销模板

**这一步干什么**：编写 `exp2_stateless_and_move.cpp`，验证 C++20 允许无捕获闭包默认构造、隐式转成 C 函数指针，以及如何用模板接收捕获了 `std::unique_ptr` 的只移动闭包。

```cpp
// exp2_stateless_and_move.cpp
#include <concepts>
#include <iostream>
#include <memory>
#include <utility>

// 零开销模板回调：用 C++20 std::invocable<int> 约束，支持只移动闭包
template <std::invocable<int> F>
int run_zero_cost(int x, F&& fn) {
    return std::forward<F>(fn)(x);
}

int main() {
    // 1. C++20 起允许无捕获闭包默认构造，并隐式转为裸函数指针
    auto stateless = [](int x) { return x + 100; };
    decltype(stateless) stateless_copy{};
    int (*fp)(int) = stateless_copy;
    std::cout << "C func ptr result = " << fp(23) << "\n";

    // 2. C++14 初始化捕获：把不可拷贝的 unique_ptr 移入闭包
    auto up = std::make_unique<int>(7);
    auto mul = [p = std::move(up)](int x) { return x * (*p); };
    std::cout << "move-capture result = " << run_zero_cost(6, mul) << "\n";
    return 0;
}
```

**步骤 1：编译 `exp2_stateless_and_move.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_stateless_and_move.cpp -o exp2_stateless_and_move
```

- 参数含义与实验 1 相同；其中 `-std=c++20` 是使用 `<concepts>` 中 `std::invocable` 约束与无捕获闭包默认构造的必要条件。
- **预期输出**：编译静默通过，生成 `exp2_stateless_and_move`。

**步骤 2：运行 `exp2_stateless_and_move`**

```bash
./exp2_stateless_and_move
```

- **预期输出与关键字段解读**：

```text
C func ptr result = 123
move-capture result = 42
```

- `fp(23)` 输出 `123` 证明无捕获 Lambda 确实自动合成了静态跳板函数供 C 指针调用；`run_zero_cost(6, mul)` 在不拷贝 `unique_ptr` 的前提下直接内联算出 `42`。

---

### 3.4 实验 3：拦截 `operator new`，亲眼观测 `std::function` 的 SBO 边界与堆逃逸

**这一步干什么**：编写 `exp3_sbo_probe.cpp`，通过全局重载 `operator new` 统计堆分配次数，对比 4 字节小闭包与 64 字节大闭包装入 `std::function` 时的区别。

```cpp
// exp3_sbo_probe.cpp
#include <array>
#include <cstdlib>
#include <functional>
#include <iostream>
#include <new>

static int g_alloc_count = 0;

// 拦截全局堆分配：注意函数体内严禁调用 std::cout，防止递归触发分配
void* operator new(std::size_t sz) {
    ++g_alloc_count;
    if (void* p = std::malloc(sz)) return p;
    throw std::bad_alloc{};
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

int main() {
    g_alloc_count = 0;
    auto small_lambda = [a = 10]() { return a; }; // sizeof == 4B
    std::function<int()> small_fn = small_lambda; // 命中 16B SBO 缓冲区
    std::cout << "Small (sizeof=" << sizeof(small_lambda)
              << "B) heap allocs = " << g_alloc_count << ", val = " << small_fn() << "\n";

    g_alloc_count = 0;
    std::array<int, 16> big_buf{};
    big_buf[0] = 99;
    auto large_lambda = [big_buf]() { return big_buf[0]; }; // sizeof == 64B
    std::function<int()> big_fn = large_lambda;             // 超出 SBO，触发堆 new
    std::cout << "Large (sizeof=" << sizeof(large_lambda)
              << "B) heap allocs = " << g_alloc_count << ", val = " << big_fn() << "\n";
    return 0;
}
```

**步骤 1：编译 `exp3_sbo_probe.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_sbo_probe.cpp -o exp3_sbo_probe
```

- **预期输出**：编译无警告通过，生成 `exp3_sbo_probe`。

**步骤 2：运行 `exp3_sbo_probe`**

```bash
./exp3_sbo_probe
```

- **预期输出与关键字段解读**：

```text
Small (sizeof=4B) heap allocs = 0, val = 10
Large (sizeof=64B) heap allocs = 1, val = 99
```

- 第一行 `heap allocs = 0` 说明 4B 闭包稳稳落进了 `std::function` 内部的 SBO 栈缓冲区。
- 第二行 `heap allocs = 1` 说明 64B 闭包挤爆了 16B 缓冲区，被迫调用 `operator new` 在堆上分配了 1 次内存。

> [!tip] 顺手小挑战（改一行验证边界）
> 在 `exp3_sbo_probe.cpp` 里把 `small_lambda` 改成捕获 5 个整数 `[a=1,b=2,c=3,d=4,e=5](){ return a; }`（共 20 字节），重新编译运行，你会看到 `heap allocs` 从 `0` 瞬间变成 `1`，从而精确测出你当前标准库的 SBO 阈值上限。

---

## 巩固自测与动手改写

本组自测与改写基于下方迭代器 + 标准算法对照程序（`C++17 教学对照示例`，先用普通函数作谓词与比较器，练习时也可改写为 lambda），最低通关要求：指出过滤后的逻辑有效范围，并用两条同分记录检验严格弱序比较器。

```cpp
#include <algorithm>
#include <iostream>
#include <vector>

struct Job {
    int id;
    int score;
};

bool is_id_13(const Job& job) { return job.id == 13; }
bool is_invalid(const Job& job) { return job.score < 0; }
bool by_score_then_id(const Job& a, const Job& b) {
    if (a.score != b.score) return a.score < b.score;
    return a.id < b.id;
}

int main() {
    std::vector<Job> jobs{{11, 5}, {12, -1}, {13, 5}, {14, 2}};
    const auto found = std::find_if(jobs.begin(), jobs.end(), is_id_13);
    if (found != jobs.end()) std::cout << "found score=" << found->score << '\n';
    const auto new_end = std::remove_if(jobs.begin(), jobs.end(), is_invalid);
    std::cout << "physical=" << jobs.size()
              << " logical=" << (new_end - jobs.begin()) << '\n';
    jobs.erase(new_end, jobs.end());
    std::sort(jobs.begin(), jobs.end(), by_score_then_id);
    for (const Job& job : jobs) std::cout << job.id << ':' << job.score << ' ';
    std::cout << '\n';
    return jobs.size() == 3 && jobs.front().id == 14 ? 0 : 1;
}
```

### Q1 · 新学

> [!question] 检查 1/6
> 为什么 `end` 可以传给 `find`，却不能解引用？

> [!tip]- 回答后核对
> 算法使用半开范围，`end` 标识停止位置而非元素。`find` 失败返回该位置，因此先比较再解引用；空范围 `begin == end`，不能读取 `begin`。

- [ ] 能独立回答，并说明适用边界。

### Q2 · 新学

> [!question] 检查 2/6
> `remove_if` 后 `size` 为 4、有效长度为 3，是否删除失败？

> [!tip]- 回答后核对
> 没有失败。算法只将保留元素稳定压到前缀并返回逻辑尾，尾部对象仍存在但值不能代表有效记录；还要 `erase(new_end, end())` 才改变 `size`。

- [ ] 能独立回答，并说明适用边界。

### Q3 · 新学

> [!question] 检查 3/6
> 按分数排序写 `a.score <= b.score` 有什么问题？

> [!tip]- 回答后核对
> 相等时返回真，包括自身比较，违反严格弱序的非自反性。`sort` 的前置条件不满足，不能拿一次看似正常输出证明安全，应使用 `<` 并按需要补同分规则。

- [ ] 能独立回答，并说明适用边界。

### Q4 · 巩固

> [!question] 检查 4/6
> 输出上例过滤和排序后的编号，并解释同分规则。

> [!tip]- 回答后核对
> `14`、`11`、`13`。`14` 的分数 `2` 最小；`11` 与 `13` 同为 `5`，比较器再比较编号。此结果由显式编号规则给出，不依赖 `sort` 的稳定性。

- [ ] 能独立回答，并说明适用边界。

### Q5 · 复习

> [!question] 检查 5/6
> 为什么不能在 `erase` 后继续通过原 `found` 代表编号 `13`？

> [!tip]- 回答后核对
> `remove_if` 可能已经把其他业务记录赋到该位置；`erase` 又使擦除点及其后的位置失效。位置有效性和业务身份不同，应保存稳定编号并重新查找。

- [ ] 能独立回答，并说明适用边界。

### Q6 · 新学

> [!question] 检查 6/6
> `list` 能用 `find` 却不能直接用 `std::sort`，如何选择？

> [!tip]- 回答后核对
> `find` 只需逐步读取，`list` 迭代器可满足；`std::sort` 要求随机访问，`list` 不具备，应调用 `list::sort`。不能把算法的比较次数复杂度当成任何容器上的访问成本。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手练习

> [!question] 一个练习
> 在上方对照程序中新增编号 `15` 分数 `2` 与编号 `16` 分数 `-3`。先清除负分，再按分数降序、同分编号升序排列。输出过滤前后 `size` 并验证编号顺序 `11`、`13`、`14`、`15`；空 `vector` 也应安全结束。

> [!hint]- 卡住时先看提示
> 思路：先用 `remove_if` + `erase` 删掉负分，再用 `sort` 配自定义比较器（先比分数降序，同分再比编号升序）。空 `vector` 应不崩溃且保持为 0。

> [!tip]- 参考方法与验收
> 保留 `is_invalid`；把比较器第一处分数比较改成 `>`，编号比较仍为 `<`。输入六条，逻辑长度和擦除后 `size` 均为 `4`，擦除前 `size` 为 `6`。循环输出四个编号并比较预期；空输入不调用 `front`，不读取 `end`。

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

- [ ] 能手工把带捕获和 `mutable` 的 Lambda 还原成等价匿名闭包类，并讲清无捕获 Lambda 隐式转 C 函数指针的跳板原理
- [ ] 能准确说出 `std::function` 的三重性能税（间接调用阻断内联、超 SBO 堆分配、空检查分支）及与模板参数的工程取舍边界
- [ ] 牢记成员函数内 `[=]` 暗捕 `this` 及异步 `[&]` 栈变量悬空风险，养成写显式捕获列表的习惯

## 规则依据

[C++20 工作草案 N4861 · expr.prim.lambda.capture](https://github.com/cplusplus/draft/blob/n4861/source/expressions.tex#L1931)　核对要点为闭包捕获的初始化与引用捕获的寿命要求。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-35_STL三大容器内存布局与迭代器失效全表]]
- **下一课**　[[CPP-37_现代错误处理异常安全optional与variant]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

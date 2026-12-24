---
id: CPP-24
title: new/delete、placement new 与 malloc 区别
aliases:
  - CPP-24
  - new和malloc区别
  - placement new
  - operator new
  - 内存分配器
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《Effective C++》Item 49, 51, 52"
  - "《STL 源码剖析》Ch.2"
  - "《C++ Primer (5th)》Ch.19.1"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-17_析构拷贝控制与三五零法则]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - memory-management
  - new-delete
  - placement-new
  - interview-high-freq
---

# CPP-24　存储分配和对象构造分开看

第 24 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-25](<CPP-25_内存对齐alignas结构体填充与伪共享.md>)

**学完要能做到**　区分 new 表达式、分配函数、原位构造与匹配释放。

**先修**　[CPP-11 地址还在，对象还在吗](<../02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>) · [CPP-15 用对象守住每条退出路径](<../03_RAII、面向对象与多态底层机制/CPP-15_RAII资源获取即初始化与异常栈展开.md>) · [CPP-17 对象离开作用域时，谁应该留下、谁应该释放](<../03_RAII、面向对象与多态底层机制/CPP-17_析构拷贝控制与三五零法则.md>)

## 先解决一个问题

要频繁建立和清空一个临时订单，有人建议申请一块空间反复使用。先分清取得空间和让对象开始存在是两个动作。拿到足够多的字节，并不意味着一个需要执行构造函数的订单已经可用。销毁对象也不一定把这片存储交还给系统。本课用本地字节数组把两个动作分开观察。

### 普通 new 表达式做了哪些事

执行 new Order(7) 时，通常先调用分配函数取得满足大小和对齐要求的存储，再用参数初始化对象。普通抛出型分配失败通常抛 std::bad_alloc。若取得存储后构造抛出，存在匹配的释放函数时由表达式按规则回收相应存储。完整对象没有构造成功，不能依赖它的析构。正常 delete 则负责对象销毁以及匹配的释放。数组形式需要与 delete[] 配对。正常业务代码优先采用容器和资源包装器。

### malloc 与原位构造各自的边界

malloc 取得原始存储，不会调用用户定义的非平凡构造函数。C++20 对某些隐式寿命类型有专门规则，不能把这个例外套给所有类。malloc 获得的存储要交给 free，普通 new 创建的对象不能直接 free。placement new 的常用非分配形式接受调用者提供的位置，在那里开始对象寿命。示例用 alignas 和 sizeof 共同保证放得下且地址满足要求。std::destroy_at 结束对象寿命，底层本地数组仍由所在作用域管理。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["对齐字节区"] --> N1["构造数量 7"] --> N2["销毁"] --> N3["同址构造数量 9"] --> N4["销毁"]
```

| 时刻 | 存储状态 | 允许的操作 |
| --- | --- | --- |
| 声明字节数组 | 容量和对齐已满足 | 尚不读订单成员 |
| 原位构造7 | 第一对象存活 | 读出7 |
| destroy_at | 第一对象已结束 | 保留数组 |
| 再次构造9 | 新的对象存活 | 通过新返回值读9 |
| 销毁第二项 | 没有活动订单 | 退出作用域 |

### 对照代码读懂每一步

sizeof 解决空间是否足够，alignas 解决起点是否合法。原位 new 接收一块已有的存储，返回新对象的指针。销毁对象不会把局部数组交回堆管理器。这里每次都取本次构造返回的指针。若普通 new 表达式调用构造函数失败，一般会查找匹配的释放函数，不能把这条规则误套到所有自定义存储上。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 内存接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `::new (ptr) T(args...)` / `operator new` / `operator delete` / `std::bad_alloc` | `<new>`（C++98；对齐感知版 C++17） | `placement new`（`::new (static_cast<void*>(slot)) Order(7)`）不申请内存，只在已有对齐存储上构造对象并返回新对象指针；`operator new(sz)` 只申请原始字节，失败抛 `std::bad_alloc`（`std::nothrow` 版返回 `nullptr`）；C++17 新增 `std::align_val_t` 重载处理过对齐类型。 | 构造抛异常时普通 `new` 表达式自动调用匹配的 `operator delete` 回滚；**`placement new` 绝不能对局部缓冲区 `delete`**，须显式销毁。 |
| `std::destroy_at(p)` / `std::construct_at(p, args...)` | `<memory>`（**C++17 / C++20**） | `std::destroy_at(p)`（C++17）等价于调用 `p->~T()` 结束对象寿命但不释放存储；`std::construct_at(p, args...)`（**C++20**）在 `p` 原位构造 `T` 并返回指针（支持 `constexpr`）。 | C++17 下原位构造用 `::new (static_cast<void*>(p)) T(args...)`，C++20 可直接用 `std::construct_at`；构造失败切勿无条件 `destroy_at`。 |
| `std::unique_ptr<T, Deleter>` | `<memory>`（C++11） | 带自定义删除器的独占指针；P004 用 `std::unique_ptr<void, decltype(&std::free)>` 接管 `std::malloc` 返回值。 | 默认删除器调 `delete`，混管 `malloc` 或 `new[]` 属于 UB；`std::unique_ptr<T[]>` 才匹配 `delete[]`。 |
| `std::byte` / `std::size_t` | `<cstddef>`（C++17 / C++98） | `std::byte`（C++17）表示原始字节数组元素；`std::size_t` 为表示字节大小与下标的无符号整数。 | 配合 `alignas(T) std::byte buf[sizeof(T)]` 同时保证容量与地址对齐满足 `T` 的要求。 |
| `std::malloc(sz)` / `std::free(p)` | `<cstdlib>`（C++98） | C 语言原始堆分配与释放：只分配未初始化字节，**不调用非平凡构造函数/析构函数**，失败返回 `nullptr`。 | 必须与 `std::free` 成对使用；严禁 `new` 配 `free` 或 `malloc` 配 `delete`。 |
| `std::runtime_error` / `std::exception::what()` | `<stdexcept>`（C++98） | 标准异常类，构造时携带错误描述字符串，`what()` 返回 `const char*`。 | 按 `const std::exception&` 捕获避免切片与多余复制。 |
| `std::string` / `std::move` / `std::cout` / `assert` | `<string>` / `<utility>` / `<iostream>` / `<cassert>` | `std::move` 将实参转为右值引用触发移动构造；`std::cout` 输出轨迹；`assert` 校验前置/后置条件。 | `exp2` 中 `std::move(l)` 避免 `label` 字符串深拷贝。 |
| `void*` / `static_cast<T*>(p)` | 语言内置 / 转换运算符（C++98） | `void*` 是无类型通用指针，可存任意对象地址但**禁止直接解引用或做指针算术**，须 `static_cast` 转回原类型。 | 仅用于兼容 C 接口或底层类型擦除；现代业务优先模板、基类指针或 `<variant>`/`<any>`（C++17）。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准（`exp2` 的 `std::construct_at` 必需；主实验 `destroy_at` + placement new 只需 `-std=c++17`）。 | 切换 `-std=c++17` 时 `std::construct_at` 会编译失败，需改用 `::new (...) T(...)`。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` | 二级优化、全面警告（高版本 GCC 开启 `-Wall` 还会激活 `-Wmismatched-new-delete` 检查）、严格报错非标准扩展。 | 编译期警告不能替代运行期消毒器，数组指针经函数转手后常躲过静态检查。 |
| `-g -fsanitize=address` | `-g` 保留行号与符号；`-fsanitize=address` 开启 ASan 运行时插桩，接管 `new`/`new[]`/`delete`/`delete[]`/`malloc`/`free`。 | `exp3` 可精准报出 `alloc-dealloc-mismatch (operator new [] vs operator delete)` 并定位源码行号。 |
| `-o <file>` / `mkdir -p` / `&&` / `cd` / `./` | 指定输出文件名、递归建目录、条件执行切换目录、从当前目录运行可执行文件。 | PowerShell 5.1 用 `.\demo.exe`，不要直接敲 `demo.exe`。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <cstddef>
#include <memory>
#include <new>
struct Order {
    int qty;
    explicit Order(int q) : qty(q) {
    }
};
int main() {
    // 字节数组只提供足够大且满足对齐要求的存储。
    alignas(Order) std::byte slot[sizeof(Order)];
    auto *a = ::new (static_cast<void *>(slot)) Order(7);
    assert(a->qty == 7);
    std::destroy_at(a); // 仅结束对象寿命，slot 仍然存在。
    auto *b = ::new (static_cast<void *>(slot)) Order(9);
    assert(b->qty == 9);
    std::destroy_at(b);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 手写对象池先建立什么不变量

每个槽位在任一时刻最多拥有一个活动对象。申请时先找到可用槽并标为准备中，只有构造成功后才可发布。构造失败时要回到可用状态。回收时确保没有仍在访问的用户，再销毁一次，最后允许重用。旧地址恰好和新地址相同也不能代表业务身份相同。工程里可用递增代号帮助识别跨轮次借用，本课仅演示单槽、无并发、无外部借用。

### 为什么本地字节数组不能 delete

delete 把对象销毁和释放责任组合在一起，而本课提供的地址并非由对应的普通动态分配表达式取得。正确步骤是显式结束活动对象寿命，随后让本地数组按正常作用域规则回收。额外执行 delete 或 free 都违反分配协议。

### 把配对方式写在分配动作旁

| 获取方式 | 常见释放方式 | 额外条件 |
| --- | --- | --- |
| new T | delete | 支持经当前静态类型正确销毁 |
| new T[n] | delete[] | 使用原始数组指针，不与单对象形式混用 |
| malloc | free | 不替你运行非平凡构造和析构 |
| 在已有数组中原位构造 | 按需 destroy_at | 底层数组另按自身规则结束 |

### 补充：`std::nothrow` 非抛异常分配、释放后置空与 `void*` 边界

- **非抛异常 `new (std::nothrow)`**：在禁止异常或内存极度受限的路径下，可写：

  ```cpp
  int* safe = new (std::nothrow) int{999}; // 失败返回 nullptr，不抛 std::bad_alloc
  if (safe != nullptr) {
      delete safe;
      safe = nullptr;                      // 防当前指针变量变成悬空指针
  }
  ```

- **释放后置空 `p = nullptr;` 的作用与边界**：能避免对同一指针变量误用或二次释放（`delete nullptr;` 标准保证安全无操作）；但它**不能**替你清空其他指向同一地址的别名指针，现代代码优先交由 `std::unique_ptr` / 容器自动托管。
- **`void*` 通用指针边界**：`void*` 不携带目标类型信息，**不能直接解引用（`*generic` 编译报错）也不能做指针算术**，读取前必须用 `static_cast<int*>(generic)` 转回**原始真实类型**；它绕过类型检查，仅在与 C 接口交互或底层擦除时使用，现代 C++ 更推荐模板、`std::variant`/`std::any`（C++17）或基类指针。

## 用同一条规则解释更多情况

先尝试回答“重复构造后是否总要用 launder？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P004

把本课的构造与销毁表扩展到 C 接口。逐一确定返回空指针、成功交接和提前退出时由谁调用对应释放函数。

> [!example]- C资源的释放边界 · C vs C++
> C++20 · 已编译运行
>
> **机制与边界**
>
> 对比 int x = 3.5 与 C++ 的 int x{3.5}。前者在此值可表示时截断为 3，后者因窄化而拒绝编译。C 头跨语言使用还要核查语言链接与所有权。
>
> 释放函数必须匹配取得资源的家族。默认删除器使用 delete，C 分配接口需要 free。自定义删除器把匹配关系写入拥有者类型，提前返回也会调用它。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["C接口分配"]
>     N0 --> N1["C++接管"]
>     N1 --> N2["离开块"]
>     N2 --> N3["free"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <cstdlib>
> #include <memory>
>
> int main() {
>     // 这里不在原始存储里访问对象，只验证申请失败和匹配释放两条路径。
>     std::unique_ptr<void, decltype(&std::free)> p(std::malloc(8), &std::free);
>
>     if (!p)
>         return 1;
>
>     // 预期结果　分配成功时非空，退出释放
>     assert(p.get() != nullptr);
> }
> ```
>
> **预期结果**　分配成功时非空，退出释放。
>
> **面试自测**
>
> **为什么 malloc 结果不能直接交给默认 unique_ptr？**
>
> > [!answer]- 展开参考回答
> > 释放函数必须匹配取得资源的家族。结合程序说明时，这里不在原始存储里访问对象，只验证申请失败和匹配释放两条路径。
>
> **实战练习**
>
> 把分配改成返回空指针的桩，要求退出码为 1 且不解引用。
>
> > [!tip]- 验收思路与错误定位
> > 将取得地址的函数替换成总是返回 nullptr 的桩。用计数删除器确认失败分支只报告一次错误，空指针不会触发删除器，成功时恰好一次。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P034

为数组每个元素记下构造编号，按释放时的逆序核对。不要从某次观察推断数组长度一定存在某个固定偏移。

> [!example]- 数组构造与释放 · New/Delete Operators
> C++20 · 已编译运行
>
> **机制与边界**
>
> new 表达式取得存储并构造，delete 析构后释放。数组形式配对 delete[]。placement new 借用已有存储，要另外安排析构及底层存储回收。
>
> 普通数组 new 若某元素构造抛出，已完成元素逆序析构，随后调用匹配释放函数。数组长度的内部记录方式依赖实现，不能自行推断头部偏移。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["new数组"]
>     N0 --> N1["构造三次"]
>     N1 --> N2["delete数组"]
>     N2 --> N3["析构三次"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 普通数组 new 若某元素构造抛出，已完成元素逆序析构，随后调用匹配释放函数。
> struct X {
>     inline static int live = 0;
>     X() {
>         ++live;
>     }
>     ~X() {
>         --live;
>     }
> };
>
> int main() {
>     // 计数器在每次构造和析构时更新，必须使用数组删除表达式配对。
>     X *a = new X[3];
>     // 预期结果　存活数从三降到零
>     assert(X::live == 3);
>
>     delete[] a;
>     assert(X::live == 0);
> }
> ```
>
> **预期结果**　存活数从三降到零。
>
> **面试自测**
>
> **构造数组中途失败会发生什么？**
>
> > [!answer]- 展开参考回答
> > 普通数组 new 若某元素构造抛出，已完成元素逆序析构，随后调用匹配释放函数。结合程序说明时，计数器在每次构造和析构时更新，必须使用数组删除表达式配对。
>
> **实战练习**
>
> 让第二个构造抛出并在外面捕获，检查第一个的析构次数为一。
>
> > [!tip]- 验收思路与错误定位
> > 记录三个构造序号，在第二个对象构造过程中抛出。第一个完整对象会析构，第二个对象的完整析构函数不会执行。构造尝试次数与存活对象数应分开统计。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P003 分配成本与选择依据](<../07_语言与工具扩展/P003_分配成本与选择依据.md#P003>)　把一批订单放进连续存储，再改成逐个分配。固定元素数，分别记分配次数和访问顺序，不凭单次计时下结论。
- [P123 Protobuf二进制往返](<../08_第三方库实训/P123_Protobuf二进制往返.md#P123>)　把字段值编码再解码，比较语义相等与直接复制 C++ 对象表示的区别。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　重复构造后是否总要用 launder？

> [!tip]- 回答与理由
> 不能把它视为修复任意旧指针的工具。某些同类型透明替换满足专门的对象模型条件，另外一些情形需要重新取得合法指针。本课直接保存每次构造表达式返回的指针，避开通过旧路径访问的额外前提。

**独立练习**　为原位创建增加失败条件，第二次用非法数量触发异常。记录成功次数、销毁次数与当前活动数，失败后第三次使用同一存储仍应能成功。。

> [!success]- 验收与解法
> 计数在校验通过后再增加。按成功、失败、成功的顺序，应有两次成功和两次销毁。不要在失败后无条件调用 destroy_at。若对象在中途退出前也必须销毁，应使用能记录活动状态的 RAII 包装。

**下一步**　[CPP-25 对象对齐、尾部填充与伪共享](<CPP-25_内存对齐alignas结构体填充与伪共享.md>)。下一课要解决的问题是如何用成员偏移推导一份候选布局，再用本机结果核对。

## 第二遍精读与对照实验

建议读完[CPP-26 用 unique_ptr 表达唯一释放责任](<CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

> [!warning] 反例隔离
> 第三个实验故意混用释放方式。先做静态推演，勿把反例放进正常程序。

为避免把多个概念糊成一大段代码，下面拆成 **3 个独立微实验**，每个实验代码仅 20 行左右，聚焦验证一个核心机理，并逐条拆解编译与诊断命令。

### 步骤 1：创建实验目录并进入

**这一步干什么**：在用户主目录下新建独立的练习目录并切换进去，避免实验产生的二进制文件污染笔记仓库。

```bash
mkdir -p ~/cs-lab/cpp-24 && cd ~/cs-lab/cpp-24
```

- `mkdir -p`：创建目录；`-p`（parents）表示如果上层 `~/cs-lab` 还不存在则自动递归创建，且目标目录已存在时不报错。
- `&&`：逻辑与连接符，只有前一条创建目录命令成功（退出码为 `0`），才执行后面的 `cd` 切换工作目录。
- **预期输出**：无报错输出，终端提示符路径切换为 `~/cs-lab/cpp-24`。

---

### 实验 1：验证 `new` 构造抛异常时自动回滚 `operator delete`

在 `~/cs-lab/cpp-24` 下创建 `exp1_new_rollback.cpp`，只包含 23 行代码，专门观测构造中途失败时内存是否会自动归还：

```cpp
#include <cstdlib>
#include <iostream>
#include <new>
#include <stdexcept>

struct Boom {
    static void* operator new(std::size_t sz) {
        void* p = std::malloc(sz);
        std::cout << "[1] operator new(" << sz << "B) -> " << p << "\n";
        return p ? p : throw std::bad_alloc();
    }
    static void operator delete(void* p) noexcept {
        std::cout << "[3] auto rollback operator delete(" << p << ")\n";
        std::free(p);
    }
    Boom() {
        std::cout << "[2] Boom() throws exception!\n";
        throw std::runtime_error("init failed");
    }
};

int main() {
    try {
        new Boom(); // 指针甚至来不及赋给任何变量
    } catch (const std::exception& e) {
        std::cout << "[4] caught: " << e.what() << "\n";
    }
    return 0;
}
```

#### 步骤 2：编译实验 1 源码

**这一步干什么**：调用 `g++` 把 `exp1_new_rollback.cpp` 编译成名为 `exp1_new_rollback` 的可执行程序。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_new_rollback.cpp -o exp1_new_rollback
```

- `-std=c++20`：启用 C++20 标准语法与标准库支持。
- `-O2`：开启二级编译器优化（贴近真实生产环境的编译行为）。
- `-Wall -Wextra`：打开常用及额外告警，确保代码没有隐式类型转换或未处理分支隐患。
- `-o exp1_new_rollback`：指定输出可执行文件名为 `exp1_new_rollback`（不写时默认叫 `a.out`）。
- **预期输出**：终端无任何警告或错误信息，退出码为 `0`，当前目录下生成 `exp1_new_rollback`。

#### 步骤 3：运行实验 1 并解读输出

**这一步干什么**：执行刚才生成的可执行文件，观察构造函数抛异常前后调用链的真实顺序。

```bash
./exp1_new_rollback
```

- `./`：显式告诉 Shell 从当前目录查找可执行文件（Linux/macOS 默认不会在当前目录搜索命令）。
- **预期输出与关键字段解读**：

```text
[1] operator new(1B) -> 0x55a1b2c03eb0
[2] Boom() throws exception!
[3] auto rollback operator delete(0x55a1b2c03eb0)
[4] caught: init failed
```

注意 `[3]` 打印的地址 `0x55a1b2c03eb0` 与 `[1]` **完全一致**，而且它在 `main` 的 `catch` 块接住异常**之前**就已经被 C++ 运行时自动归还了。

---

### 实验 2：用栈上缓冲区实现无默认构造对象的 `placement new`

在当前目录创建 `exp2_placement.cpp`（26 行），对比 `new Task[2]` 的限制，亲眼看到“内存预留”与“按需构造/逆序析构”如何分离：

```cpp
#include <cstddef>
#include <iostream>
#include <memory>
#include <string>
#include <utility>

struct Task {
    int id;
    std::string label;
    Task(int i, std::string l) : id(i), label(std::move(l)) {
        std::cout << "  [Ctor] id=" << id << " @ " << this << "\n";
    }
    ~Task() noexcept {
        std::cout << "  [Dtor] id=" << id << " @ " << this << "\n";
    }
};

int main() {
    // 1. 栈上预留 2 个槽位生内存（此时构造了 0 个 Task，且无默认构造函数也能过编译）
    alignas(Task) std::byte buf[sizeof(Task) * 2];
    Task* slot0 = reinterpret_cast<Task*>(buf);
    Task* slot1 = reinterpret_cast<Task*>(buf + sizeof(Task));

    std::cout << "sizeof(Task) = " << sizeof(Task) << " bytes\n";
    std::construct_at(slot0, 1, "Compile"); // 2. 原地构造第 0 个槽位
    std::construct_at(slot1, 2, "Link");    // 3. 原地构造第 1 个槽位

    std::destroy_at(slot1); // 4. 按构造逆序显式析构（绝对不能 delete!）
    std::destroy_at(slot0);
    return 0;
}
```

#### 步骤 4：编译实验 2 源码

**这一步干什么**：将 `exp2_placement.cpp` 编译为可执行文件 `exp2_placement`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_placement.cpp -o exp2_placement
```

- 参数含义与步骤 2 相同；这里 C++20 的 `-std=c++20` 是必需的，因为 `std::construct_at` 在 C++20 才进入 `<memory>` 标准库。
- **预期输出**：零警告零报错完成编译。

#### 步骤 5：运行实验 2 并验证地址偏移

**这一步干什么**：运行程序，核对两个相邻槽位的首地址差值是否精确等于 `sizeof(Task)`，以及析构是否按逆序触发。

```bash
./exp2_placement
```

- **预期输出与关键字段解读**：

```text
sizeof(Task) = 40 bytes
  [Ctor] id=1 @ 0x7ffde4a1b120
  [Ctor] id=2 @ 0x7ffde4a1b148
  [Dtor] id=2 @ 0x7ffde4a1b148
  [Dtor] id=1 @ 0x7ffde4a1b120
```

观察十六进制地址差值：`0x...48 - 0x...20 = 0x28 = 40`，恰好等于 `sizeof(Task)`（随编译器标准库实现，可能为 32 或 40 字节）。你可以试着在 `main` 中加一行 `auto* p = new Task[2];`，编译器会立刻拒绝通过，直观感受解耦的必要性。

---

### 实验 3：用 AddressSanitizer (ASan) 现场抓获 `new[]` 混用 `delete`

千万不要靠运气猜测内存错误是否发生了。创建 `exp3_cookie_ub.cpp`（14 行），故意对普通 `int[3]` 数组错配 `delete`（即使没有 Cookie，它依然是标准 UB），看 ASan 如何精准捕获：

```cpp
#include <iostream>

int main() {
    int* arr = new int[3]{10, 20, 30};
    std::cout << "arr[0] = " << arr[0] << "\n";

    // 故意写错！把 delete[] arr 错写成 delete arr（若换成 std::string[3] 会更惨烈）
    delete arr;
    return 0;
}
```

#### 步骤 6：开启 AddressSanitizer 消毒器编译

**这一步干什么**：加上内存错误检测器（ASan）和调试符号重新编译 `exp3_cookie_ub.cpp`，让所有堆分配/释放错配无所遁形。

```bash
g++ -std=c++20 -g -fsanitize=address exp3_cookie_ub.cpp -o exp3_cookie_ub
```

- `-g`：在可执行文件中保留源码文件名与行号映射表，方便报错时精准指到第几行。
- `-fsanitize=address`：启用 AddressSanitizer 运行时插桩，接管 `new`/`new[]`/`delete`/`delete[]`/`malloc`/`free`，记录每一块堆内存的分配方式与边界。
- **预期输出**：编译成功。若开启 `-Wall`，GCC 在高版本下甚至会在编译期直接给出 `-Wmismatched-new-delete` 警告。

#### 步骤 7：运行并读懂 ASan 诊断报告

**这一步干什么**：运行带 ASan 插桩的二进制文件，观察工具如何在生产崩溃前抓到“配对违规”。

```bash
./exp3_cookie_ub
```

- **预期输出与关键字段解读**：

```text
arr[0] = 10
=================================================================
==12345==ERROR: AddressSanitizer: alloc-dealloc-mismatch (operator new [] vs operator delete) on 0x602000000010
    #0 0x... in operator delete(void*, unsigned long)
    #1 0x... in main exp3_cookie_ub.cpp:8
SUMMARY: AddressSanitizer: alloc-dealloc-mismatch ...
```

- `alloc-dealloc-mismatch (operator new [] vs operator delete)`：一针见血地指出第 8 行把数组分配 `new[]` 错配给了标量释放 `delete`。
- 排查完成后，把第 8 行改为 `delete[] arr;`（或业务层直接用 `std::vector<int> arr{10, 20, 30};`）重新编译运行即可通过。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能脱口说出 `new` 表达式的三步流程（`operator new` $\rightarrow$ 构造函数 $\rightarrow$ 异常自动回滚 `operator delete`）及与 `malloc` 的本质差异。
- [ ] 已在本地分步编译并运行 `exp1_new_rollback.cpp`、`exp2_placement.cpp` 与 `exp3_cookie_ub.cpp`，亲手用 ASan 抓过一次配对错误。
- [ ] 能徒手画出 `new std::string[3]` 在一种 ABI 下可能采用的数组长度记录方式，说明具体布局不由标准固定，并牢记四组分配/释放严格配对铁律。

## 规则依据

[C++20 工作草案 N4861 · expr.new](https://github.com/cplusplus/draft/blob/n4861/source/expressions.tex#L4655)　核对要点为对象初始化失败时的匹配释放。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-23_四种显式类型转换与RTTI边界]]
- **下一课**　[[CPP-25_内存对齐alignas结构体填充与伪共享]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

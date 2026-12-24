---
id: CPP-27
title: shared_ptr 控制块解剖与线程安全边界
aliases:
  - CPP-27
  - shared_ptr
  - 控制块
  - Control Block
  - enable_shared_from_this
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《Effective Modern C++》Item 19, 21"
  - "《C++ Concurrency in Action (2nd)》Ch.3, Ch.7"
  - "《C++ Core Guidelines》R.22, R.23"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
  - "[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - smart-pointer
  - shared-ptr
  - control-block
  - thread-safety
  - interview-high-freq
---

# CPP-27　把共享对象与控制块分开追踪

第 27 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-28](<CPP-28_weak_ptr破除循环引用与弱引用缓存.md>)

**学完要能做到**　解释别名构造、最后一次释放与并发访问的三个边界。

**先修**　[CPP-11 地址还在，对象还在吗](<../02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>) · [CPP-15 用对象守住每条退出路径](<../03_RAII、面向对象与多态底层机制/CPP-15_RAII资源获取即初始化与异常栈展开.md>) · [CPP-18 std::move 到底改变了什么](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>) · [CPP-26 用 unique_ptr 表达唯一释放责任](<CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>)

## 先解决一个问题

行情模块有一个完整快照，异步图表却只需要其中的价格。若把 int* 直接交给图表，快照在任务运行前被替换就会失效。若重新用成员地址构造独立的拥有者，销毁动作又可能完全错误。需要让图表直接读取价格，同时保证整个快照仍由原来的拥有关系管理。

### 先画出两条独立关系

对 shared_ptr 先问 get 返回什么，再问最后一个拥有者退场时销毁什么。普通创建时两者看起来相同。别名构造 `std::shared_ptr<const int>` price(snapshot, &snapshot->price) 把读取位置设为成员地址，同时加入 snapshot 原来的所有权组。即使外层指针 reset，只要这个别名仍存在，完整快照就仍存活。前提是被指成员的地址在此期间仍然有效，指向可能重新分配的 vector 元素则还要处理地址稳定性。

### 控制块为什么可以晚于对象消失

常见实现让每个包装器保存一个访问位置和一个与控制块关联的指针。控制块维护强拥有关系、弱观察关系和销毁所需的信息。标准规定可观察的所有权行为，没有固定 shared_ptr 的字节数、字段顺序或一条特定的处理器指令。强拥有者归零时释放所管理的资源。弱观察者还存在时，判断过期所需的状态仍要保留。不要把外部 weak_ptr 数量直接等同于某个库内部字段的数值。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["创建记录"] --> N1["别名指向字段"] --> N2["原句柄释放"] --> N3["最后所有者退出"]
```

| 动作 | 外部强拥有者与弱观察者 | 对象状态 |
| --- | --- | --- |
| 创建快照 | 1与0 | 对象存活 |
| 增加弱观察者 | 1与1 | 对象存活 |
| 构造价格别名 | 2与1 | 价格位置不同但同一所有权组 |
| 释放原指针 | 1与1 | 别名仍可读 |
| 释放价格别名 | 0与1 | 对象已销毁且弱观察过期 |
| 弱观察退出 | 0与0 | 管理状态可回收 |

### 对照代码读懂每一步

owner_before 的双向比较都为假可以判断这里共享所有权。两份句柄的 get 类型不同，其中一份只暴露价格字段。弱观察者不增加强拥有者数量，它用来检查记录是否仍存在。若别名指向可重新分配的子容器元素，保住外层对象也未必能保住那个元素。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 智能指针与并发接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::shared_ptr<T>` / `std::make_shared<T>(args...)` | `<memory>`（C++11） | 共享强所有权智能指针（常见为双指针布局：对象指针 + 控制块指针，64 位下常为 16B）；`make_shared` 常将控制块与对象合并为一次堆分配。 | `make_shared` 合并分配后，只要仍有 `weak_ptr` 存活，整块底层存储会延迟回收（尽管对象析构仍及时执行）；**多线程共享同一个 `shared_ptr` 变量须加锁或用 C++20 `std::atomic<std::shared_ptr<T>>`**。 |
| `std::shared_ptr<U>(owner, ptr)`（别名构造） | `<memory>`（C++11） | 暴露的访问地址是 `ptr`（如 `&record->price`），但共用 `owner` 的控制块与强计数，保证整个宿主对象 `record` 存活。 | 严禁把同一个裸指针分别交给两个独立 `shared_ptr`（会建两个控制块并双重释放）。 |
| `.owner_before(other)` / `.use_count()` / `.reset()` / `.get()` | `<memory>`（C++11） | 双向 `!a.owner_before(b) && !b.owner_before(a)` 判定两者是否共享同一控制块；`use_count()` 返回瞬间强引用数观察值；`reset()` 仅撤销自己这一份持有。 | **`get()` 相等不能证明同组控制块**；`use_count()` 不能充当锁或排他写入判据（并发下随时过时）。 |
| `std::enable_shared_from_this<T>` / `shared_from_this()` / `std::bad_weak_ptr` | `<memory>`（C++11；`weak_from_this()` C++17） | 允许已被 `shared_ptr` 托管的对象安全取得共享自身的句柄（而非错误地写 `shared_ptr(this)`）。 | **必须公开且无歧义继承**；对栈对象或在构造函数内调用会抛 `std::bad_weak_ptr`（C++17 前某些情况为 UB）。 |
| `std::weak_ptr<T>` / `.expired()` / `.lock()` | `<memory>`（C++11） | 弱观察探针，不增加强引用计数；`expired()` 仅查询是否已归零；`lock()` 原子提升为 `shared_ptr`。 | 访问目标必须保存 `lock()` 返回值并判空。 |
| `std::mutex` / `std::lock_guard` | `<mutex>`（C++11；CTAD C++17） | 互斥量与 RAII 加锁守卫；`std::lock_guard lk(mtx);` 省写模板实参依赖 **C++17** 类模板参数推导（CTAD），C++11/14 需写 `std::lock_guard<std::mutex>`。 | COW 配置热更新中只在拷贝/交换 `shared_ptr` 的极短临界区持锁，重初始化放锁外。 |
| `std::thread` / `.join()` / `std::string` / `std::cout` / `assert` | `<thread>` / `<string>` / `<iostream>` / `<cassert>` | 并发读线程及等待结束；`std::string::push_back` 追加字符；标准输出打印析构轨迹；`assert` 核对单线程断言。 | `std::shared_ptr` 不保护 `*sp` 业务字段的并发修改，只读快照可用 `shared_ptr<const Config>` 杜绝误改。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 编译；本课主实验与实验 1–3 在 `-std=c++17` 下同样可用（实验 3 的 CTAD `std::lock_guard lk(...)` 需 C++17+）。 | 若使用 `std::atomic<std::shared_ptr<T>>` 则必须 **C++20**（且检查 libstdc++/libc++ 版本支持）。 |
| `-pthread` | 实验 3 多线程必须开启的 POSIX 线程编译与链接开关。 | 缺少 `-pthread` 在 Linux/WSL 下可能链接失败或运行时报错。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` / `-o <file>` | 二级优化、开启全面警告、严格标准检查、指定输出文件名。 | `demo.cpp` 断言实验勿加 `-DNDEBUG`。 |
| `mkdir -p` / `&&` / `cd` / `./` / `.\demo.exe` | 递归建目录、成功后进入目录、从当前目录执行程序。 | 注意观察线程调度下 `exp3` 的 `Reader` 可能读到 `v1` 或 `v2`，但都不会发生悬垂。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <memory>
struct Quote {
    int price = 105;
};
int main() {
    // 弱指针只观察寿命，别名句柄承担强所有权。
    auto record = std::make_shared<Quote>();
    std::weak_ptr<Quote> probe = record;
    // 访问的是 price，保活的是整条 Quote。
    std::shared_ptr<const int> price(record, &record->price);
    assert(!record.owner_before(price) && !price.owner_before(record));
    record.reset();
    assert(!probe.expired() && *price == 105);
    price.reset();
    assert(probe.expired());
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 把线程安全分成三次检查

第一层是不同线程持有不同 shared_ptr 副本，它们可以独立复制和销毁，共享管理状态由实现协调。第二层是同一个包装器对象，若一个线程写入而另一个无同步地读取，需要一个锁或 C++20 的 atomic<shared_ptr<T>> 等机制。第三层是被管理的 T，多人持有并不让普通字段的并发写入自动安全。若采用只读快照，构造时填完数据，发布后不要保留其他可写路径。use_count 只能提供某时刻的计数观察，不能充当写锁。

### make_shared 合并分配的代价是什么

常见实现可让控制信息和对象共享一次分配。最后一个强引用消失时对象的析构照常发生，但仍然有弱观察者时，包含其内嵌存储的整块分配可能保留。对象内部另行分配的缓冲区能在析构过程中分别释放。要区分对象寿命、分配块寿命与进程向操作系统返还内存的时机。

### 线程共享时分三层问

| 并发操作 | 需要判断的对象 | 结论 |
| --- | --- | --- |
| 不同句柄共享同一控制块 | 所有权计数 | 可分别操作各自的句柄 |
| 一个句柄同时读和重置 | 同一个 shared_ptr 变量 | 需要同步或合适的原子句柄 |
| 多个句柄访问可变字段 | 被管理的业务对象 | 仍然检查数据竞争 |
| 读取 use_count | 瞬间观察的数量 | 不能用它证明之后有排他访问权 |

## 用同一条规则解释更多情况

先尝试回答“为什么不能在成员函数里直接构造 shared_ptr(this)？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P031

只交给读者一个字段的地址，却要保证外层记录存活。分别画出访问地址和最终释放对象。

> [!example]- 别名控制块 · shared_ptr
> C++20 · 已编译运行
>
> **机制与边界**
>
> 复制强指针共享控制块。从同一裸地址分别构造两个拥有者会重复释放。用 make_shared 创建一次再复制，依次 reset，确认析构只发生一次。
>
> 存储指针和拥有对象可分离，别名构造可指向成员但共享整个对象的控制块。比较所有权可用双向 owner_before，裸地址相同也可能来自错误的两个控制块。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["共享主对象"]
>     N0 --> N1["别名指向字段"]
>     N1 --> N2["释放原指针"]
>     N2 --> N3["字段仍存活"]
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
> // 存储指针和拥有对象可分离，别名构造可指向成员但共享整个对象的控制块。
> struct Record {
>     int id = 8;
> };
>
> int main() {
>     // 别名保存字段地址，双向 owner_before 都为假说明所有权等价。
>     auto r = std::make_shared<Record>();
>     std::shared_ptr<int> alias(r, &r->id);
>
>     // 预期结果　原指针清空后别名仍读到 8
>     assert(!r.owner_before(alias) && !alias.owner_before(r));
>
>     r.reset();
>     assert(*alias == 8);
> }
> ```
>
> **预期结果**　原指针清空后别名仍读到 8。
>
> **面试自测**
>
> **get 相同能证明共享所有权吗？**
>
> > [!answer]- 展开参考回答
> > 存储指针和拥有对象可分离，别名构造可指向成员但共享整个对象的控制块。结合程序说明时，别名保存字段地址，双向 owner_before 都为假说明所有权等价。
>
> **实战练习**
>
> 给主对象增加析构计数，验证别名释放前主对象尚未析构。
>
> > [!tip]- 验收思路与错误定位
> > 让字段别名比原始拥有者多活一个作用域。原始拥有者离开时析构计数仍为零，别名 reset 后才变成一；如果提前析构，检查是否错误地从裸地址建立第二个控制块。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P082

让两份读者先共享内容，再修改其中一份。检查写前分离是否真的隔离了旧视图和新值。

> [!example]- 写前分离 · Copy on Write
> C++20 · 已编译运行
>
> **机制与边界**
>
> 复制时共享，第一次写时分离。保留旧快照再修改两个副本，核对三份内容。暴露可写引用会绕过分离，引用计数不能替代同步。
>
> 引用可以在复制发生之前取得，在共享形成后继续写入旧块，绕过分离逻辑。该模型只允许经受控入口写入，且限定单线程；引用计数检查不提供并发独占保证。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["共享字符串"]
>     N0 --> N1["写前复制"]
>     N1 --> N2["私有副本追加"]
>     N2 --> N3["发布新指针"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <memory>
> #include <string>
>
> // 引用可以在复制发生之前取得，在共享形成后继续写入旧块，绕过分离逻辑。
> class Note {
>     std::shared_ptr<std::string> p = std::make_shared<std::string>("a");
>
>   public:
>     void add(char c) {
>         if (p.use_count() > 1)
>             p = std::make_shared<std::string>(*p);
>         p->push_back(c);
>     }
>     std::string text() const {
>         return *p;
>     }
> };
>
> int main() {
>     // 副本第一次写入时先分离，两个字符串分别保持原文与新文。
>     Note a;
>     Note b = a;
>
>     b.add('b');
>     // 预期结果　原文 a，副本 ab
>     assert(a.text() == "a" && b.text() == "ab");
> }
> ```
>
> **预期结果**　原文 a，副本 ab。
>
> **面试自测**
>
> **为什么返回 char 引用会破坏写时复制？**
>
> > [!answer]- 展开参考回答
> > 引用可以在复制发生之前取得，在共享形成后继续写入旧块，绕过分离逻辑。结合程序说明时，副本第一次写入时先分离，两个字符串分别保持原文与新文。
>
> **实战练习**
>
> 加一次对独占块的追加，统计真正复制的次数应只有一次。
>
> > [!tip]- 验收思路与错误定位
> > 共享对象首次修改后双方已各自独占，后续连续追加不应再触发分离。统计的是分离路径次数，不能将其当作字符串内部真实分配次数。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P027 跨线程发布对象](<../../07_C++并发编程实战(CCIA全书精讲)/CON-07_六大内存序与Happens-Before同步图解.md#P027>)　把共享快照交给另一个线程。引用计数解决寿命，发布之前的写入何时对读者可见需要另作证明。 完成主线并读并发模块的同步基础后回访。

## 合上代码做一次复盘

**面试问题**　为什么不能在成员函数里直接构造 shared_ptr(this)？

> [!tip]- 回答与理由
> 若对象已有拥有者，新建独立控制块会形成两个销毁责任。需要从已被正确共享管理的对象取得自身拥有者时，可用公开且无歧义继承的 enable_shared_from_this。应在共享管理关系建立后调用，构造期间不应指望 shared_from_this 已经就绪。

**独立练习**　为快照加入两个字段，并为它们分别建立别名。释放原快照、再依次释放两个别名，逐步核对析构次数与弱探针。不要用两个 get 地址是否相等判断同组关系。。

> [!success]- 验收与解法
> 用双向 owner_before 都为假核对所有权等价。第一个别名释放时另一个仍保活，最后一个释放才应看到一次析构。记录计数前不要额外保存 lock 得到的强拥有者，否则你自己会延长观察对象的寿命。

**下一步**　[CPP-28 弱引用如何打断环，何时又会失去目标](<CPP-28_weak_ptr破除循环引用与弱引用缓存.md>)。下一课要解决的问题是如何用所有权图定位泄漏，掌握一次提升覆盖一次完整操作。

## 第二遍精读与对照实验

建议读完[CPP-28 弱引用如何打断环，何时又会失去目标](<CPP-28_weak_ptr破除循环引用与弱引用缓存.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面拆成 **3 个短小独立实验**，分别验证“内部取自身指针与别名保活”、“未托管栈对象抛 `bad_weak_ptr`”，以及“多线程安全 COW 热更新”。

### 步骤 1：创建实验目录并进入

**这一步干什么**：创建独立的 `~/cs-lab/cpp-27` 目录并切换工作路径。

```bash
mkdir -p ~/cs-lab/cpp-27 && cd ~/cs-lab/cpp-27
```

- `mkdir -p`：递归创建缺失目录，目录已存在时不报错。
- `&&`：确保建目录成功后再执行 `cd`。
- **预期输出**：无错误提示，终端进入 `~/cs-lab/cpp-27`。

---

### 实验 1：`enable_shared_from_this` 与别名构造函数保活

在当前目录创建 `exp1_aliasing.cpp`（29 行），验证 `sizeof(shared_ptr) == 16`，以及子成员视图如何替宿主对象续命：

```cpp
#include <iostream>
#include <memory>
#include <string>

class AsyncConn : public std::enable_shared_from_this<AsyncConn> {
    std::string peer_;
public:
    explicit AsyncConn(std::string p) : peer_(std::move(p)) {
        std::cout << "  [AsyncConn Ctor] " << peer_ << "\n";
    }
    ~AsyncConn() { std::cout << "  [AsyncConn Dtor] " << peer_ << "\n"; }
    std::shared_ptr<AsyncConn> keep_alive() { return shared_from_this(); }
    const std::string& peer() const noexcept { return peer_; }
};

int main() {
    std::cout << "sizeof(shared_ptr) = " << sizeof(std::shared_ptr<AsyncConn>) << " bytes\n";
    std::shared_ptr<const std::string> peer_view;
    {
        auto conn = std::make_shared<AsyncConn>("10.0.0.8:8080"); // strong=1
        auto self = conn->keep_alive();                           // 共享控制块: strong=2
        peer_view = std::shared_ptr<const std::string>(self, &self->peer()); // 别名构造: strong=3
        std::cout << "inside scope use_count = " << conn.use_count() << "\n";
    } // conn 与 self 销毁 (strong: 3 -> 1), AsyncConn 仍由 peer_view 保活!
    std::cout << "outside scope peer_view = " << *peer_view
              << " (use_count=" << peer_view.use_count() << ")\n";
    return 0; // peer_view 离开作用域, strong -> 0, 触发 ~AsyncConn()!
}
```

#### 步骤 2：编译实验 1 源码

**这一步干什么**：把 `exp1_aliasing.cpp` 编译为可执行程序 `exp1_aliasing`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_aliasing.cpp -o exp1_aliasing
```

- `-std=c++20`：启用 C++20 标准。
- `-O2`：开启二级优化。
- `-Wall -Wextra`：启用常见及额外警告。
- `-o exp1_aliasing`：指定输出可执行文件名称。
- **预期输出**：无任何编译告警，生成 `exp1_aliasing`。

#### 步骤 3：运行实验 1 并观察生命周期

**这一步干什么**：运行程序，核对 `~AsyncConn()` 究竟是在大括号结束时析构，还是等到 `main()` 末尾才析构。

```bash
./exp1_aliasing
```

- **预期输出与关键字段解读**：

```text
sizeof(shared_ptr) = 16 bytes
  [AsyncConn Ctor] 10.0.0.8:8080
inside scope use_count = 3
outside scope peer_view = 10.0.0.8:8080 (use_count=1)
  [AsyncConn Dtor] 10.0.0.8:8080
```

明明 `conn` 和 `self` 都在大括号结束时退出了作用域，但 `[AsyncConn Dtor]` 一直等到 `outside scope` 打印完毕、`peer_view` 销毁时才触发，完美证实别名构造把控制块寿命绑定给了子视图！

---

### 实验 2：验证未托管栈对象调用 `shared_from_this()` 的异常行为

在当前目录创建 `exp2_bad_weak.cpp`（18 行），验证如果对象没有先交给 `shared_ptr` 托管，直接调用 `shared_from_this()` 会发生什么：

```cpp
#include <iostream>
#include <memory>

struct Node : public std::enable_shared_from_this<Node> {
    std::shared_ptr<Node> grab() { return shared_from_this(); }
};

int main() {
    Node stack_node; // 建在栈上，从未被 shared_ptr 托管，内部 weak_ptr 为空！
    try {
        auto sp = stack_node.grab();
    } catch (const std::bad_weak_ptr& e) {
        std::cout << "Caught expected exception: " << e.what() << "\n";
    }
    return 0;
}
```

#### 步骤 4：编译实验 2 源码

**这一步干什么**：编译 `exp2_bad_weak.cpp`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_bad_weak.cpp -o exp2_bad_weak
```

- 参数含义与步骤 2 相同。
- **预期输出**：零警告编译通过（运行时才会检测到控制块未绑定）。

#### 步骤 5：运行实验 2 并解读异常类型

**这一步干什么**：运行程序确认标准库主动抛出 `std::bad_weak_ptr`，而不是默默返回空指针或野指针。

```bash
./exp2_bad_weak
```

- **预期输出**：

```text
Caught expected exception: bad_weak_ptr
```

---

### 实验 3：高并发 COW 配置热更新（极短临界区 + 无锁读取）

在当前目录创建 `exp3_cow_swap.cpp`（31 行），演示工业级配置热更新标准范式：**读线程极短持锁拷贝局部 `shared_ptr<const Config>` 后立刻解锁，锁外无锁读；写线程锁外构造新版本，锁内仅做指针交换**。

```cpp
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>

struct Config {
    int version;
    std::string endpoint;
    Config(int v, std::string ep) : version(v), endpoint(std::move(ep)) {
        std::cout << "  [Config Ctor] v" << version << "\n";
    }
    ~Config() { std::cout << "  [Config Dtor] v" << version << "\n"; }
};

int main() {
    std::mutex cfg_mtx;
    auto global_cfg = std::make_shared<const Config>(1, "api.v1"); // const 保证读者不可篡改

    std::thread reader([&] {
        std::shared_ptr<const Config> local_snap;
        {
            std::lock_guard lk(cfg_mtx); // 仅在拷贝指针那一微秒加锁，防止双指针撕裂!
            local_snap = global_cfg;
        }
        std::cout << "  [Reader] got v" << local_snap->version << " -> " << local_snap->endpoint << "\n";
    });

    auto next_cfg = std::make_shared<const Config>(2, "api.v2"); // 重型初始化放在锁外!
    {
        std::lock_guard lk(cfg_mtx);
        global_cfg = std::move(next_cfg); // 锁内仅转移所有权，极快!
    }
    reader.join();
    return 0;
}
```

#### 步骤 6：带线程库参数编译实验 3

**这一步干什么**：编译多线程配置热更新程序（必须加上 `-pthread`）。

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra exp3_cow_swap.cpp -o exp3_cow_swap
```

- `-pthread`：开启 POSIX 线程编译与链接支持，确保 `std::thread` 与 `std::mutex` 正常运行。
- `-O2 -Wall -Wextra`：开启优化与严格告警检查。
- **预期输出**：零警告通过编译，生成 `exp3_cow_swap`。

#### 步骤 7：运行实验 3 并解读输出顺序

**这一步干什么**：执行程序观察两个配置版本的构造与无缝退场。

```bash
./exp3_cow_swap
```

- **预期输出与关键字段解读**（因线程调度时机不同，`Reader` 可能读到 `v1` 或 `v2`）：

```text
  [Config Ctor] v1
  [Config Ctor] v2
  [Reader] got v2 -> api.v2
  [Config Dtor] v1
  [Config Dtor] v2
```

注意关键细节：无论 `reader` 抢先拿到 `v1` 还是后拿到 `v2`，即使它刚拿到 `v1` 主线程就把 `global_cfg` 换成了 `v2`，`v1` 的引用计数依然为 `1`，会一直稳稳活到 `reader` 打印结束离开作用域才安全析构！

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能徒手画出 `shared_ptr(new T)`（两块堆内存）与 `make_shared<T>()`（单块合并内存）的双指针 + 控制块架构图，并说明 `weak = 1` 的初始设计原因。
- [ ] 能按“各自副本 / 同一个 `shared_ptr` 变量 / `*sp` 业务对象”三层准确答出线程安全边界与撕裂读写原理。
- [ ] 已在本地分步编译运行 `exp1_aliasing.cpp`、`exp2_bad_weak.cpp` 和 `exp3_cow_swap.cpp`，掌握别名保活与 COW 极小临界区写法。

## 规则依据

[C++20 工作草案 N4861 · util.smartptr.shared.const](https://github.com/cplusplus/draft/blob/n4861/source/utilities.tex#L9774)　核对要点为共享指针复制和别名构造的所有权语义。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]
- **下一课**　[[CPP-28_weak_ptr破除循环引用与弱引用缓存]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

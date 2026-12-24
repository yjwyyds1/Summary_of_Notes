---
id: CPP-28
title: weak_ptr 破除循环引用与弱引用缓存
aliases:
  - CPP-28
  - weak_ptr
  - 循环引用
  - 弱引用缓存
  - 观察者模式
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《Effective Modern C++》Item 20"
  - "《C++ Primer (5th)》Ch.12.1.6"
  - "《C++ Core Guidelines》R.24"
prerequisites:
  - "[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]"
  - "[[CPP-27_shared_ptr控制块解剖与线程安全边界]]"
status: todo
estimated_minutes: 30
tags:
  - cpp
  - smart-pointer
  - weak-ptr
  - circular-reference
  - cache
  - interview-high-freq
---

# CPP-28　弱引用如何打断环，何时又会失去目标

第 28 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-29](<CPP-29_临时对象延长与RVO_NRVO必消拷贝.md>)

**学完要能做到**　用所有权图定位泄漏，掌握一次提升覆盖一次完整操作。

**先修**　[CPP-26 用 unique_ptr 表达唯一释放责任](<CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>) · [CPP-27 把共享对象与控制块分开追踪](<CPP-27_shared_ptr控制块解剖与线程安全边界.md>)

## 先解决一个问题

行情订阅的会话保存处理器，处理器还要通知会话。若双方都保存对方的强指针，外部入口全部关闭后双方仍然保活。用计数器看看发生了什么：会话由外部和处理器持有，处理器由会话持有。外部退场后各剩一个拥有者，谁也无法先降到零。

### 先决定谁有权延长谁的寿命

若会话负责管理处理器，处理器只是需要偶尔找回会话，可以把回指改为 weak_ptr。外部会话释放后，处理器的回指不阻止会话析构，会话的成员随之释放处理器。若处理器另有外部任务保活，它仍可继续存在，但再次尝试恢复会话时必须处理空结果。画边时给每一条强引用写一句业务理由，不能为了压低引用数把所有边都换成弱引用。

### 为什么先 expired 再访问不可靠

expired 可以回答此刻是否已经没有强拥有者。判断之后到下一次操作之间，另一个线程仍可能释放最后的强拥有者。lock 把检查与尝试取得强拥有关系作为一个原子操作。若成功则把结果存进局部变量，让它覆盖本次读取或调用的完整区间；若失败则走明确的缺失路径。它只保障生命期，不串行化用户字段的修改。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["会话拥有处理器"] --> N1["处理器弱观察会话"] --> N2["提升后访问"] --> N3["过期时退出"]
```

| 事件 | 会话的外部拥有情况 | 处理器应有的行为 |
| --- | --- | --- |
| 建立订阅 | 外部根持有会话 | 回指可提升 |
| 处理器被外部保存 | 处理器有额外拥有者 | 会话强计数不因此增加 |
| 会话根释放 | 会话对象销毁 | 处理器仍可独立存在 |
| 尝试通知 | lock 返回空 | 忽略过期事件并返回假 |

### 对照代码读懂每一步

画图时把强边画实线，只沿实线寻找环。弱边只在 lock 成功后临时形成强持有。把结果存在局部变量再访问，可以覆盖从检查到使用的整段时间。若在判断条件里只检查 expired，然后再单独调用 lock，中间目标仍可能消失。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 智能指针与容器接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::weak_ptr<T>` / `.lock()` / `.expired()` / `.reset()` | `<memory>`（C++11） | 不延长对象寿命的弱观察指针：`lock()` 原子检测目标是否存活并返回临时 `std::shared_ptr<T>`（过期返回空）；`expired()` 仅返回瞬时布尔状态；`reset()` 清空弱观察。 | **绝不先 `expired()` 再凭旧状态访问**；务必写 `if (auto sp = wp.lock())` 将判空与延寿绑定为一步，且同一操作内只 `lock()` 一次。 |
| `std::shared_ptr<T>` / `.use_count()` / `.reset()` | `<memory>`（C++11） | 强所有权智能指针；`use_count()` 观察当前强引用计数；`reset()` 放弃自身强持有。 | 父子互持 `shared_ptr` 会导致强计数卡在 1 永不归零；将反向边改为 `weak_ptr` 即可破环。 |
| `std::owner_less<>` | `<memory>`（C++11 / 透明版 C++14） | 学习记录中提及：用于在有序容器（`std::map`/`std::set`）中按**控制块身份**排序 `weak_ptr` 或 `shared_ptr`。 | `weak_ptr` 默认没有 `operator<`，直接放进有序容器会编译失败，须配合 `std::owner_less<>`。 |
| `std::unordered_map<K, V>` / `table_[key]` | `<unordered_map>`（C++11） | 哈希表缓存容器；`table_[path]` 在键缺失时会**自动插入默认值**（此处为空 `weak_ptr`）并返回引用。 | 目标销毁后，**过期槽位不会自动从 `unordered_map` 移除**，生产缓存需定期清理过期键或配合自定义删除器回收。 |
| `std::mutex` / `std::lock_guard` | `<mutex>`（C++11；CTAD C++17） | 保护缓存查表、创建与写回的临界区互斥锁与 RAII 锁守卫。 | 仅靠 `weak_ptr::lock()` 无法防止多线程未命中时重复创建两个实例；`std::lock_guard lk(mtx_);` 需 C++17+。 |
| `std::string` / `std::boolalpha` / `std::cout` / `assert` | `<string>` / `<iostream>` / `<cassert>` | 字符串键与名称、`true`/`false` 布尔打印、日志输出与运行期断言。 | `std::move(n)` 转移字符串减少拷贝。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准；本课主实验与 `exp1`/`exp2`/`exp3` 在 `-std=c++17` 下也可编译。 | 若改用 `std::unordered_map::contains`（C++20）等新接口则须 `-std=c++20`。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` / `-o <file>` | 二级优化、全面警告、严格标准报错、指定输出可执行文件名。 | `exp3_cache.cpp` 包含 `<mutex>`，旧版 Linux 工具链若遇线程符号链接报错需追加 `-pthread`。 |
| `mkdir -p` / `cd` / `./` / `.\demo.exe` | 递归创建目录、进入实验目录、从当前目录执行程序。 | 注意 `~` 在 Bash 中展开为当前用户主目录。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <memory>
struct Session;
struct Handler {
    std::weak_ptr<Session> owner;
    bool notify() const;
};
struct Session {
    int hits = 0;
    std::shared_ptr<Handler> handler;
};
bool Handler::notify() const {
    auto hold = owner.lock();
    if (!hold)
        return false;
    ++hold->hits;
    return true;
}
int main() {
    // 处理器可晚于会话销毁。第二次通知必须走提升失败分支。
    auto s = std::make_shared<Session>();
    auto h = std::make_shared<Handler>();
    s->handler = h;
    h->owner = s;
    bool sent = h->notify();
    assert(sent && s->hits == 1);
    s.reset();
    assert(!h->notify());
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 弱缓存到底缓存了什么

用编号到 weak_ptr 的映射可以复用仍被其他人持有的对象。读者先提升，成功则复用，失败就重新建立并更新映射。如果每次调用后都立即丢掉返回的强指针，后一次请求很可能仍要重新创建。映射中的键也不会因目标消失自动删除。需要定期清理过期记录。并发创建时还得为查表与发布设计同步，单个 lock 无法防止两个线程同时创建不同实例。

### 为什么捕获强指针也可能造环

对象若长期保存一个闭包，闭包又按值保存对象自身的强指针，就算成员表面没有一条明显的指针回边，也可能形成闭环。短期任务确实需要保活时可以使用强捕获，但要说明完成后谁释放闭包，取消时是否也有释放路径。

### 弱缓存的状态变化

| 状态 | lock 观察结果 | 后续动作 |
| --- | --- | --- |
| 缺少键 | 还没取得弱句柄 | 决定是否创建新值 |
| 键在且强拥有者仍存在 | 取得临时共享所有权 | 在持有期间使用 |
| 键在但对象已销毁 | 空句柄 | 清除过期项或重新创建 |
| 多个线程同时未命中 | 可能都尝试创建 | 若只允许一个实例，还要同步查找与发布 |

## 用同一条规则解释更多情况

先尝试回答“缓存命中后再取一次 lock 有什么问题？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P030

先释放最后一个强拥有者，再发通知。第二次提升失败时应该跳过哪些访问？

> [!example]- 弱引用提升 · weak_ptr
> C++20 · 已编译运行
>
> **机制与边界**
>
> 弱引用不延长对象寿命。直接用 lock 的结果判断并在操作期间保存强引用。先销毁最后一个强引用再 lock，应得到空指针。
>
> 两次调用之间最后的强所有者可能离开。lock 把检查与尝试增加强计数作为原子操作，成功后临时强引用保护对象寿命，但不保护对象内部数据。
>
> **执行图解**
>
> ```mermaid
> flowchart TD
>     N0["弱观察"]
>     N0 --> N1["lock取得强引用"]
>     N1 --> N2["原主释放"]
>     N2 --> N3["临时强引用释放"]
>     N3 --> N4["过期"]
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
>     // hold 是临时强拥有者，释放原指针后仍能合法读取 7。
>     auto p = std::make_shared<int>(7);
>     std::weak_ptr<int> w = p;
>
>     auto hold = w.lock();
>     p.reset();
>     // 预期结果　释放临时强引用后无法再锁定
>     assert(hold && *hold == 7);
>
>     hold.reset();
>     assert(!w.lock());
> }
> ```
>
> **预期结果**　释放临时强引用后无法再锁定。
>
> **面试自测**
>
> **为什么 expired 后再获取存在窗口？**
>
> > [!answer]- 展开参考回答
> > 两次调用之间最后的强所有者可能离开。结合程序说明时，hold 是临时强拥有者，释放原指针后仍能合法读取 7。
>
> **实战练习**
>
> 先 reset 再 lock，验证无所有者时走空分支。
>
> > [!tip]- 验收思路与错误定位
> > 把 p.reset 提到第一次 lock 之前，此时即使弱引用对象本身仍存活，lock 也必须失败。检查返回的强指针为空后立即退出，不能读取字段。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P035

去掉所有外部拥有者后画出剩余的强边，只把不承担寿命责任的回边改成弱引用。

> [!example]- 环形引用回收 · Memory Leakage
> C++20 · 已编译运行
>
> **机制与边界**
>
> 两个节点相互强持有时，外部指针清空仍无法回收。画出每条所有权边，把回指改为 weak_ptr，验收两条析构日志均出现。
>
> 强引用环内部每个对象都还有至少一个拥有者，单纯计数无法识别整环从外部不可达。按业务生命周期指定根，用弱边表达反向导航。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["父强持子"]
>     N0 --> N1["子弱观察父"]
>     N1 --> N2["外部释放"]
>     N2 --> N3["两端销毁"]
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
> // 强引用环内部每个对象都还有至少一个拥有者，单纯计数无法识别整环从外部不可达。
> struct Node {
>     std::shared_ptr<Node> child;
>     std::weak_ptr<Node> parent;
> };
>
> int main() {
>     // 外部探针只观察子节点，不能让被测对象因测试自身而延寿。
>     std::weak_ptr<Node> probe;
>     {
>         auto root = std::make_shared<Node>();
>         // 子弱观察父
>         root->child = std::make_shared<Node>();
>         root->child->parent = root;
>         probe = root->child;
>     }
>
>     // 预期结果　退出作用域后探针已过期
>     assert(probe.expired());
> }
> ```
>
> **预期结果**　退出作用域后探针已过期。
>
> **面试自测**
>
> **所有裸指针都消失后为何仍可能泄漏？**
>
> > [!answer]- 展开参考回答
> > 强引用环内部每个对象都还有至少一个拥有者，单纯计数无法识别整环从外部不可达。结合程序说明时，外部探针只观察子节点，不能让被测对象因测试自身而延寿。
>
> **实战练习**
>
> 保留一个外部子节点，父销毁后检查子仍在但上行锁定失败。
>
> > [!tip]- 验收思路与错误定位
> > 在根作用域之外保留 child 的强指针。根析构后子节点仍存在，但 parent.lock 失败。最后释放子节点，外部弱探针也应过期。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P119 Boost异步取消](<../08_第三方库实训/P119_Boost异步取消.md#P119>)　让异步取消与正常完成竞争。画出谁拥有回调需要的状态，以及最后一次访问何时结束。 完成主线后按项目需要选做。
- [P126 pybind11对象寿命](<../08_第三方库实训/P126_pybind11对象寿命.md#P126>)　让另一种语言的包装对象比原局部对象活得更久，检查绑定层如何声明持有与借用。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　缓存命中后再取一次 lock 有什么问题？

> [!tip]- 回答与理由
> 第一次取得的临时强指针若已离开完整表达式，第二次尝试可能面对完全不同的状态。把结果绑定到一个局部名称，判断一次后一直使用该对象。避免把临时强指针的 get 结果返回给寿命更长的调用者。

**独立练习**　设计一个只保留弱引用的缓存。用构造次数区分两次连续请求是否共享目标。再清空所有外部强指针，第三次请求应当重新建立对象。。

> [!success]- 验收与解法
> 第一次创建计数为一，保留第一份强指针时第二次请求计数不变。两份都释放后探针过期，第三次计数为二。不能要求两轮分配地址一定不同，分配器可能复用地址。

**下一步**　[CPP-29 返回一个大对象为什么可能没有复制](<CPP-29_临时对象延长与RVO_NRVO必消拷贝.md>)。下一课要解决的问题是如何区分直接构造结果、可选的具名返回值优化与临时寿命延长。

## 第二遍精读与对照实验

建议读完[CPP-36 把一条筛选规则装进闭包](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-36_Lambda闭包匿名类与std_function成本.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

### 3.1 环境准备（单条命令拆解）

#### 步骤 1：创建本课专属实验目录
```bash
mkdir -p ~/cs-lab/cpp-28
```
- `mkdir`：创建目录命令；`-p`：父目录不存在时一并创建，已存在不报错；`~/cs-lab/cpp-28`：目标路径（`~` 为用户主目录）。
- **预期输出**：无输出且退出码为 `0`。

#### 步骤 2：进入实验目录
```bash
cd ~/cs-lab/cpp-28
```
- `cd`：切换当前终端工作路径到 `~/cs-lab/cpp-28`。
- **预期输出**：终端当前路径变为 `~/cs-lab/cpp-28`。

### 3.2 实验 1：验证 `weak_ptr` 破除循环引用与级联析构

将以下代码保存为 `exp1_cycle.cpp`，观察父子互指时 `use_count()` 的变化及离开作用域后的级联析构顺序。

```cpp
#include <iostream>
#include <memory>
#include <string>

struct Child; // 前向声明，打破相互引用

struct Parent {
    std::string name;
    std::shared_ptr<Child> child; // 父 -> 子：强引用
    explicit Parent(std::string n) : name(std::move(n)) {
        std::cout << "[Ctor] Parent: " << name << "\n";
    }
    ~Parent() { std::cout << "[Dtor] Parent: " << name << "\n"; }
};

struct Child {
    std::string name;
    std::weak_ptr<Parent> parent; // 子 -> 父：弱引用，只看不占名额
    explicit Child(std::string n) : name(std::move(n)) {
        std::cout << "[Ctor] Child : " << name << "\n";
    }
    ~Child() { std::cout << "[Dtor] Child : " << name << "\n"; }
};

int main() {
    {
        auto p = std::make_shared<Parent>("Root");
        auto c = std::make_shared<Child>("Leaf");
        p->child = c;  // Child 强计数变成 2
        c->parent = p; // Parent 强计数依然是 1
        std::cout << "Parent strong count = " << p.use_count() << "\n";
        std::cout << "Child  strong count = " << c.use_count() << "\n";
        std::cout << "--- Leaving scope ---\n";
    } // c(Child: 2->1) -> p(Parent: 1->0 -> ~Parent -> ~Child)
    std::cout << "--- Scope exited ---\n";
    return 0;
}
```

#### 步骤 1：编译实验 1 源码
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_cycle.cpp -o exp1_cycle
```
- `g++`：GNU C++ 编译器；`-std=c++20`：启用 C++20 标准；`-O2`：二级优化；`-Wall -Wextra`：开启常见与额外警告；`exp1_cycle.cpp`：输入源码；`-o exp1_cycle`：指定输出可执行文件名。
- **预期输出**：无报错和警告（退出码 `0`），目录中出现 `exp1_cycle`。

#### 步骤 2：运行实验 1 程序
```bash
./exp1_cycle
```
- `./`：指定在当前目录寻找可执行文件（Unix/Git Bash 默认不从当前目录搜命令）；`exp1_cycle`：待运行程序名。
- **预期输出与字段解读**：
```text
[Ctor] Parent: Root
[Ctor] Child : Leaf
Parent strong count = 1
Child  strong count = 2
--- Leaving scope ---
[Dtor] Parent: Root
[Dtor] Child : Leaf
--- Scope exited ---
```
- `Parent strong count = 1` 证明 `c->parent = p` 未增加强计数；两个 `[Dtor]` 在 `--- Scope exited ---` 前按先父后子顺序全部触发。
- **改一行验证泄漏**：把第 18 行 `std::weak_ptr<Parent>` 改成 `std::shared_ptr<Parent>` 后重编运行，会看到 `Parent strong count = 2` 且两行 `[Dtor]` 全部消失。

### 3.3 实验 2：验证 `lock()` 的安全保活与过期检测

新建 `exp2_lock.cpp`，验证对象存活与销毁两种状态下 `wp.lock()` 的返回值及临时强计数变化。

```cpp
#include <iostream>
#include <memory>

void inspect(const std::weak_ptr<int>& wp, const char* stage) {
    if (auto sp = wp.lock()) { // 原子检查并提升为局部 shared_ptr
        std::cout << "[" << stage << "] alive! value=" << *sp
                  << ", strong_count_during_lock=" << sp.use_count() << "\n";
    } else {
        std::cout << "[" << stage << "] expired! lock() returned nullptr\n";
    }
}

int main() {
    auto owner = std::make_shared<int>(42);
    std::weak_ptr<int> observer = owner;
    std::cout << "Before lock, owner.use_count() = " << owner.use_count() << "\n";
    inspect(observer, "Step 1"); // lock() 期间强计数临时变成 2
    owner.reset();               // 释放唯一强引用，int(42) 立即销毁
    std::cout << "After owner.reset(), observer.expired() = "
              << std::boolalpha << observer.expired() << "\n";
    inspect(observer, "Step 2"); // lock() 安全返回空指针
    return 0;
}
```

#### 步骤 1：编译实验 2 源码
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_lock.cpp -o exp2_lock
```
- 各编译参数同实验 1，输入替换为 `exp2_lock.cpp`，输出指定为 `exp2_lock`。
- **预期输出**：无报错无警告，生成 `exp2_lock`。

#### 步骤 2：运行实验 2 程序
```bash
./exp2_lock
```
- `./exp2_lock`：执行当前目录下的 `exp2_lock`。
- **预期输出与字段解读**：
```text
Before lock, owner.use_count() = 1
[Step 1] alive! value=42, strong_count_during_lock=2
After owner.reset(), observer.expired() = true
[Step 2] expired! lock() returned nullptr
```
- `strong_count_during_lock=2` 证明 `lock()` 在 `if` 作用域内临时把强计数从 `1` 抬升为 `2`；`owner.reset()` 后 `expired()` 为 `true`，`lock()` 安全返回空指针。

### 3.4 实验 3：手写线程安全的 `weak_ptr` 弱引用缓存

新建 `exp3_cache.cpp`，演示贴图缓存“首次加载 -> 命中复用 -> 无人引用后自动释放 -> 再次请求自动重载”的闭环。

```cpp
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>

struct Texture {
    std::string path;
    explicit Texture(std::string p) : path(std::move(p)) { std::cout << "  [Load] " << path << "\n"; }
    ~Texture() { std::cout << "  [Free] " << path << "\n"; }
};

class TextureCache {
    std::mutex mtx_;
    std::unordered_map<std::string, std::weak_ptr<Texture>> table_;
public:
    std::shared_ptr<Texture> get(const std::string& path) {
        std::lock_guard lk(mtx_);
        auto sp = table_[path].lock();
        if (!sp) {
            sp = std::make_shared<Texture>(path);
            table_[path] = sp; // 仅存弱引用，不延长生命周期
        } else {
            std::cout << "  [Hit ] " << path << "\n";
        }
        return sp;
    }
};

int main() {
    TextureCache cache;
    {
        auto t1 = cache.get("hero.png"); // 首次加载
        auto t2 = cache.get("hero.png"); // 命中复用
    } // t1、t2 销毁 -> Texture 自动释放
    auto t3 = cache.get("hero.png");     // 自动重新加载
    return 0;
}
```

#### 步骤 1：编译实验 3 源码
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_cache.cpp -o exp3_cache
```
- 编译参数同前（旧版 Linux 如遇线程库链接报错可追加 `-pthread`），输出为 `exp3_cache`。
- **预期输出**：无报错无警告，生成 `exp3_cache`。

#### 步骤 2：运行实验 3 程序
```bash
./exp3_cache
```
- `./exp3_cache`：运行当前目录下的 `exp3_cache`。
- **预期输出与字段解读**：
```text
  [Load] hero.png
  [Hit ] hero.png
  [Free] hero.png
  [Load] hero.png
  [Free] hero.png
```
- 内层 `{}` 结束瞬间立刻打印 `[Free] hero.png`，说明缓存完全没有拖住对象内存；第 4 行 `t3` 再次请求时 `lock()` 失效并自动重新 `[Load]`。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能向他人画图讲清循环引用为何卡在 `strong_cnt == 1`，以及 `weak_ptr` 如何让父子关系实现级联归零释放。
- [ ] 已逐个编译运行 `exp1_cycle.cpp`、`exp2_lock.cpp`、`exp3_cache.cpp`，并亲自把 `exp1` 改回 `shared_ptr` 观察析构日志消失。
- [ ] 形成条件反射：访问 `weak_ptr` 一律写 `if (auto sp = wp.lock())`，有序容器里存 `weak_ptr` 一律配 `std::owner_less<>`。

## 规则依据

[C++20 工作草案 N4861 · util.smartptr.weak.obs](https://github.com/cplusplus/draft/blob/n4861/source/utilities.tex#L11162)　核对要点为lock 对过期检测和取得共享所有权的原子语义。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-27_shared_ptr控制块解剖与线程安全边界]]
- **下一课**　[[CPP-29_临时对象延长与RVO_NRVO必消拷贝]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

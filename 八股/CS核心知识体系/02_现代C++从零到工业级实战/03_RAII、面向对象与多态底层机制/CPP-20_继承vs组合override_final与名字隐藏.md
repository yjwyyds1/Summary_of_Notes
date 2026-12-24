---
id: CPP-20
title: 继承 vs 组合、override/final 与名字隐藏
aliases:
  - CPP-20
  - 继承与组合
  - override
  - final
  - 名字隐藏
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 32, 33, 38"
  - "《Effective Modern C++》Item 12"
  - "《C++ Core Guidelines》C.120, C.128"
prerequisites:
  - "[[CPP-16_class封装类不变量初始化列表与explicit]]"
  - "[[CPP-17_析构拷贝控制与三五零法则]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - inheritance
  - composition
  - override-final
  - name-hiding
---

# CPP-20　订单接收端应该继承什么

第 20 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-21](<CPP-21_虚函数表vtable与vptr内存布局.md>)

**学完要能做到**　区分替换关系与成员协作，分两步推导调用目标。

**先修**　[CPP-16 让一笔订单只能处于允许的状态](<CPP-16_class封装类不变量初始化列表与explicit.md>) · [CPP-17 对象离开作用域时，谁应该留下、谁应该释放](<CPP-17_析构拷贝控制与三五零法则.md>) · [CPP-18 std::move 到底改变了什么](<CPP-18_左右值分类移动构造与std_move真相.md>)

## 先解决一个问题

回放程序要把一条价格交给不同目的地。开发时只验证记录是否合法，正式运行写入内存。让内存输出类公开继承 vector 看似马上得到追加和查询接口，却也向调用者开放了任意清空、插入与绕过校验的能力。先写下客户端真正需要的那一个动作，再决定哪些操作可以暴露。

### 公开继承是一项行为约定

基类 Sink 声明 send，约定成功时收下一条正价格，失败时不改变已收内容。派生类 MemorySink 用 public 继承，这样需要 Sink& 的代码可以接受一个 MemorySink。其内部使用 vector 保存内容，这种拥有成员的关系叫组合。换成另一种存储方式不必让所有调用者修改。若一个类型只想复用另一个类型的部分实现，成员或辅助函数通常比公开继承更容易维持规则。

### 一次调用先查找，再决定派发

编译器根据表达式的静态类型查询名字、匹配参数并检查访问权限。若选中的函数是虚函数且调用没有显式抑制派发，实际调用取决于对象的动态类型及最终覆盖者。override 让编译器检查你是否真的覆盖了基类接口，漏写尾部 const 或写错参数都会得到诊断。final 可以阻止进一步覆盖某个函数，或者阻止继续派生某个类，应在明确不需要扩展时使用。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["公开接口"] --> N1["通过基类引用调用"] --> N2["派生类验证"] --> N3["成员容器保存"]
```

| 调用位置 | 编译时可见的接口 | 实际动作 |
| --- | --- | --- |
| 经 Sink 引用调用 | 基类 send | 动态对象为内存端时追加 |
| 传入负数 | 仍是同一签名 | 拒绝并保留旧数目 |
| 经原对象读 size | 派生类专有接口 | 读到一项 |
| 显式限定基类调用 | 指定基类版本 | 不会进入派生实现 |

### 对照代码读懂每一步

public 继承允许把 MemorySink 当作 Sink 使用。send 是虚函数，override 要求签名确实覆盖基类的虚函数。保存记录这件事由 vector 成员负责，外部没有任意删数据的接口。若基类的约定只要求报告是否接受，这个实现可以拒绝负值。若约定要求接受任意整数，派生类自行收窄输入就违反约定。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库 / 容器接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::vector<int>` | `<vector>`（C++98） | 动态连续数组；本课用作私有组合 `storage_`（暴露 `push`/`pop`/`top`/`size`），对比公有继承泄露 `insert`/`begin` 等危险接口；`.at(i)` 带越界检查（越界抛 `std::out_of_range`） | **两大避坑**：① `back()`/`pop_back()` 对空容器是 UB，真实栈接口需先判 `empty()`；② `std::vector<int>(5, 1)` 是 5 个 `1`，而 `{5, 1}` 会优先匹配 `std::initializer_list` 生成 2 个元素 |
| `std::initializer_list<T>` | `<initializer_list>`（**C++11**） | 轻量的只读花括号列表视图（`.size()` / `.begin()` / `.end()`），让自定义类型支持 `Obj{1, 2, 3}` 初始化与赋值 | **三大坑**：① 元素是 `const T`，不能移动（`unique_ptr` 无法放入）；② `{...}` 重载优先级极高；③ **不可**保存为成员变量或返回（指向临时底层数组，离开语句即悬空） |
| `std::unique_ptr<T>` / `std::make_unique<T>` | `<memory>`（C++11 / C++14） | 独占智能指针及其工厂函数；用于需要多态或打破头文件循环依赖的**组合**关系 | 自动 `delete`，免手写析构与三五法则；区别于代表**聚合/关联**的非拥有裸指针 `T*` |
| `std::invalid_argument` / `std::runtime_error` / `std::exception` | `<stdexcept>`（C++98） | 标准异常体系（巩固自测 `Gate` 容量为 0 抛 `invalid_argument`，`require` 失败抛 `runtime_error`） | 捕获统一用 `catch (const std::exception& e)`，用 `e.what()` 输出原因到 `std::cerr` |
| `std::size_t` / `std::string` / `std::cout` / `std::cerr` / `assert` | `<cstddef>` / `<string>` / `<iostream>` / `<cassert>` | 无符号计数（`Gate::finish()` 须先判 `pending_ == 0` 防下溢） / 字符串 / 输出与错误流 / 运行期断言 | 基类只要打算被多态继承，析构函数必须写成 `virtual ~Base() = default;` |
| `virtual` / `override` / `final` / `using Base::log;` | 语言关键字（C++98 / C++11） | `override` 编译期校验签名完全匹配基类虚函数（只写 `override` 无需重复 `virtual`）；`final` 禁止进一步重写或继承；`using Base::log;` 引回被派生类隐藏的基类重载 | **三大坑**：① 派生类同名函数会隐藏基类所有重载（名字查找先于重载决议）；② 默认实参按**静态类型**绑定；③ 基类构造/析构期间虚调用不进派生类 |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `mkdir -p ~/cs-lab/cpp-20 && cd ~/cs-lab/cpp-20` | 递归建实验目录并在成功后切换进入 | `~` 用户家目录；`&&` 短路串联 |
| `g++ -std=c++20 -O2 -Wall -Wextra` | 启用 C++20、二级优化（对 `final` 已知静态类型调用可去虚拟化内联）及常见/额外告警 | 排查报错时（实验 2/3 步骤 3）可去掉 `-O2` 加快编译反馈 |
| `-o exp1` / `-o exp2` / `-o exp3` / `./` | 指定输出可执行文件名 / 运行当前目录程序 | 若漏写 `const` 触发 `override` 报错，编译器会直接给红牌 `marked 'override', but does not override` |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <vector>
struct Sink {
    virtual bool send(int) {
        return false;
    }
    virtual ~Sink() = default;
};
class MemorySink : public Sink {
    std::vector<int> rows;

  public:
    bool send(int p) override {
        if (p <= 0)
            return false;
        rows.push_back(p);
        return true;
    }
    auto size() const {
        return rows.size();
    }
};
int main() {
    // 基类引用仍指向 m，虚调用落到 MemorySink 的覆盖函数。
    MemorySink m;
    Sink &s = m;
    bool a = s.send(105), b = s.send(-1);
    assert(a && !b && m.size() == 1);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 隐藏、重载和覆盖的差别

基类若还有 send(string)，派生类声明 send(int) 时，普通名字查找可能被派生作用域的同名声明截断。用 using Sink::send 可以引回其他候选。重载是在可见候选里选择适配参数的函数，覆盖要求与基类虚函数有对应签名。即便同一行代码既有重载又有虚函数，仍应分两次判断。多重继承还可能有多条基类路径，学完单继承后再读菱形继承实验。

### 为什么基类构造里看不到派生效果

基类构造期间派生部分还没准备好。此时从构造过程发起的虚调用按当前构造层处理，不能依靠最派生对象的状态。若初始化要使用整个对象的多态行为，等构造完成后再通过明确入口启动。析构时同样不能依赖已经销毁的派生部分。

### 同名函数为什么进了另一条路径

| 机制 | 发生时机 | 检查手段 |
| --- | --- | --- |
| 名字隐藏 | 在派生类作用域查找名字时 | 用 using 引回基类重载集合 |
| 重载选择 | 根据静态可见声明和参数匹配 | 写出静态类型与转换序列 |
| 虚覆盖 | 对选中的虚函数确定最终覆盖者 | 用 override 检查签名 |
| 默认实参 | 按调用点可见的声明选取 | 避免不同静态接口提供不同缺省值 |

### 补充对照：模块职责分层与三态关闭状态机（`Gate`）

拆模块不是把大函数切进几个 `.cpp` 文件，而是划清**数据所有权**与**接口契约**。典型服务分层为：CLI（拥有标准输入输出）→ Parser（纯词法解析）→ Core（拥有业务状态）→ Gate/队列（控制接纳与排空），核心逻辑不应自行读取 `stdin`。

以单线程关闭状态机 `Gate` 为例（**不含锁与条件变量，不能跨线程直接共享**），关闭不是单个 `bool`，而是三态协议：

| 状态 | 允许的动作 | 关键边界 |
| --- | --- | --- |
| `Accepting` | 容量内 `submit()`（`++pending_`）；`close()` 时有在途任务转 `Draining`，无任务直接转 `Stopped` | 构造强制 `capacity > 0` |
| `Draining` | 拒绝新 `submit()`；`finish()` 扣减 `pending_`，归零转 `Stopped` | 重复 `close()` 保持幂等 |
| `Stopped` | 拒绝 `submit()` / `finish()`；重复 `close()` 保持 `Stopped` | 无隐式 `reopen`；`finish()` 先判 `pending_ == 0` 防无符号 `size_t` 下溢 |

**预测**　容量为 `1` 的新 `Gate` 先 `submit()` 再 `finish()`，此时若再调用一次 `finish()`，然后 `submit()`，两个返回值依次是什么？

> [!tip]- 检查有没有把空闲当成停机
> 依次是 `false`、`true`。因为没有调用过 `close()`，状态仍是 `Accepting` 且 `pending == 0`；第一次 `finish()` 在减法前就返回 `false`，随后的 `submit()` 仍能接单。

### 补充核心概念：对象间四大关系对比与 `std::initializer_list`

#### 1. 对象间四大关系对比表（看懂代码里的成员与参数）

判断两个类是什么关系，关键看三件事：**是不是“整体-部分”、谁负责创建与销毁、关系持续多久**。

| 关系（英文） | 语义定位 | 所有权与生命周期 | 典型 C++ 写法 | 常见风险与设计建议 | 直观例子 |
| --- | --- | --- | --- | --- | --- |
| **组合（Composition）** | 整体-部分（强） | **同生共死**：整体创建并销毁部分；部分不知道整体 | 值成员 `Point2D pos_;`（首选）；多态时用 `std::unique_ptr<Part>` | 最安全、封装最好；若退回裸指针 `new/delete` 必须补齐三五法则 | `Creature` 拥有 `Point2D` 位置；`Patient` 用 `unique_ptr` 持有 `Injury` |
| **聚合（Aggregation）** | 整体-部分（弱） | **只借不杀**：整体不负责部分生死，部分可被多个整体共享 | 非拥有指针/引用成员 `std::vector<Student*> roster_;` | 析构**绝不能** `delete`；须确保部分活得比整体久，防悬空 | `Course` 登记多个 `Student*` |
| **关联（Association）** | 长期“认识/使用”（非整体-部分） | 彼此独立，可动态建立/解除（可为 `nullptr`），可单向或双向 | 成员指针 `Car* car_{};`（双向关联须前置声明 `class B;`） | **双向关联**要两边同步维护防数据不一致，能单向就别双向 | `Driver` 临时开 `Car*`；`Teacher` 与 `Student` 互指 |
| **依赖（Dependency）** | 临时协作（用完即走） | 无长期拥有，不存为成员 | 函数形参 `void save(File& f)` 或函数内局部对象 `File tmp;` | 耦合最弱，最利于解耦与单元测试 | `TextEditor::save(File& f)` |

> [!note] 值容器 vs 引用容器
> 存对象副本的容器（如 `std::vector<std::string>`）是**组合语义**——容器销毁，内部副本一并销毁；只存指针的容器（如 `std::vector<Student*>`）是**聚合语义**——容器只负责登记，不销毁外部对象。

#### 2. `std::initializer_list<T>` 接收 `{1, 2, 3}` 的写法与四大坑

加上 `std::initializer_list<T>` 构造函数后，自定义容器也能像标准库一样用花括号初始化与赋值。**优先复用 `std::vector<T>` 存数据**（遵循零法则），避免手写裸 `new[]`/`delete[]` 漏写拷贝构造/赋值导致双重释放：

```cpp
#include <cassert>
#include <cstddef>
#include <initializer_list>
#include <vector>

class IntList {
    std::vector<int> data_;
public:
    IntList() = default;
    IntList(std::initializer_list<int> list) : data_(list) {}  // 拷贝元素入自有容器
    IntList& operator=(std::initializer_list<int> list) {
        data_ = list;
        return *this;
    }
    int size() const { return static_cast<int>(data_.size()); }
    int at(std::size_t i) const { return data_.at(i); }  // 越界会抛 std::out_of_range
};

int main() {
    IntList a{1, 2, 3};          // 走 initializer_list 构造
    assert(a.size() == 3 && a.at(2) == 3);
    a = {4, 5};                  // 走 initializer_list 赋值
    assert(a.size() == 2 && a.at(0) == 4);
    IntList empty{};             // 空 {} 优先走默认构造
    assert(empty.size() == 0);
}
```

**四大高频坑（务必记牢）：**
1. **只读不可移动**：`std::initializer_list<T>` 内部元素永远是 `const T`，无法 `std::move` 出来，因此 `std::unique_ptr` 等只移动类型不能用花括号列表构造。
2. **花括号劫持重载**：只要提供了 `initializer_list` 构造函数，写 `Obj{5, 1}` 会强烈优先命中它，而非 `Obj(int, int)`（典型如 `std::vector<int>(5, 1)` 是 5 个 `1`，`std::vector<int>{5, 1}` 是 2 个元素）。
3. **视图悬空风险**：`std::initializer_list<T>` 只是指向临时底层数组的轻量只读视图（不拥有数据），**切勿**把它存成类成员或从函数返回。
4. **空 `{}` 的特殊规则**：`Obj{}` 优先调用默认构造函数，不会把空列表传给 `initializer_list` 构造（若显式写 `Obj{{}}` 才会匹配）。

## 用同一条规则解释更多情况

先尝试回答“默认参数会跟着虚调用一起动态变化吗？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P042

尝试让派生接收端拒绝基类承诺接受的输入。即使 override 正确，也要检查调用方契约。

> [!example]- 接口可替换性 · Object Oriented Programming
> C++20 · 已编译运行
>
> **机制与边界**
>
> 把可替换行为抽为接口，把可独立更换的组件作为成员。文件和内存输出端实现同一 write 契约，调用方用同一组空输入和失败用例测试。
>
> 接口签名只能表达部分契约。这里约定成功写入一个字符，失败不改变已有状态。如果某个派生类返回成功却丢弃数据，类型检查无法发现。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["调用者"]
>     N0 --> N1["输出接口"]
>     N1 --> N2["内存实现或拒绝实现"]
>     N2 --> N3["统一检查"]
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
> // 接口签名只能表达部分契约。
> struct Sink {
>     virtual bool put(char) = 0;
>     virtual ~Sink() = default;
> };
> struct Mem : Sink {
>     std::string s;
>     bool put(char c) override {
>         s += c;
>         return true;
>     }
> };
> struct Reject : Sink {
>     bool put(char) override {
>         return false;
>     }
> };
> bool send(Sink &s) {
>     return s.put('X');
> }
>
> int main() {
>     // 对同一 send 调用替换输出端，既检查返回值也检查写入结果。
>     Mem m;
>     Reject r;
>
>     // 预期结果　内存端写入 X，拒绝端返回假
>     assert(send(m) && m.s == "X" && !send(r));
> }
> ```
>
> **预期结果**　内存端写入 X，拒绝端返回假。
>
> **面试自测**
>
> **能编译的派生类一定可替换基类吗？**
>
> > [!answer]- 展开参考回答
> > 接口签名只能表达部分契约。结合程序说明时，对同一 send 调用替换输出端，既检查返回值也检查写入结果。
>
> **实战练习**
>
> 增加容量一的输出端，第二次写入失败且保留第一次内容。
>
> > [!tip]- 验收思路与错误定位
> > 容量为一时先写 A 再写 B。第二个调用返回 false 后读取内容，必须仍为 A。如果协议允许部分写入，应将失败与已写长度分开表达。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

## 合上代码做一次复盘

**面试问题**　默认参数会跟着虚调用一起动态变化吗？

> [!tip]- 回答与理由
> 调用点省略的默认参数取自静态可见的声明，派发选中的函数体却可能来自派生类。若两层写了不同默认值，调用者会得到很难理解的组合。把统一的默认策略放到一个非虚入口中，再把完整参数交给可覆盖操作。

**独立练习**　写一个最多接收两条记录的输出端。要求第三次写入返回失败，前两项完整保留。用同一个 Sink& 调用函数分别测试无限制版本和限额版本。。

> [!success]- 验收与解法
> 先描述契约允许哪些失败，再验证替换后调用者仍可处理。若调用者依赖任何正值都必须成功，限额版本改变了承诺，应调整接口契约。存储成员保持私有，只提供只读查询。

**下一步**　[CPP-21 从虚调用语义推到常见虚表模型](<CPP-21_虚函数表vtable与vptr内存布局.md>)。下一课要解决的问题是如何解释动态派发，知道哪些布局细节必须通过本机工具确认。

## 第二遍精读与对照实验

建议读完[CPP-22 用纯虚接口保存差异](<CPP-22_纯虚接口类与对象切片内存截断防御.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

### 3.0 准备本地实验目录

**步骤 1：创建本课专属实验目录**
这一步干什么：在用户主目录下创建 `cs-lab/cpp-20` 工作区并切换进去，避免代码散落污染其它工程。

```bash
mkdir -p ~/cs-lab/cpp-20 && cd ~/cs-lab/cpp-20
```

- 参数解释：
  - `mkdir`：创建目录命令。
  - `-p`：若父目录 `~/cs-lab` 不存在则一并创建，目录已存在时不报错。
  - `&&`：前一条建目录命令成功（退出码为 0）后再执行 `cd` 进入该目录。
- 预期结果：终端提示符当前工作路径变为 `~/cs-lab/cpp-20`，无任何报错输出。

---

### 实验 1：组合 vs 继承（验证接口泄露与封装安全）

这一实验干什么：对比“公有继承 `std::vector`”和“私有组合 `std::vector`”，亲眼验证继承如何泄露破坏性的内部接口。

在当前目录新建 `exp1_comp_vs_inh.cpp`：

```cpp
// 文件名：exp1_comp_vs_inh.cpp
#include <iostream>
#include <vector>

class BadStack : public std::vector<int> { // ❌ 公有继承暴露了 insert 等接口
public:
    void push(int v) { push_back(v); }
    int top() const { return back(); }
};

class SafeStack { // ✅ 私有组合，只暴露符合栈契约的接口
    std::vector<int> storage_;
public:
    void push(int v) { storage_.push_back(v); }
    void pop() { storage_.pop_back(); }
    int top() const { return storage_.back(); }
    std::size_t size() const noexcept { return storage_.size(); }
};

int main() {
    BadStack bad;
    bad.push(10);
    bad.push(20);
    bad.insert(bad.begin(), 999); // 灾难：外部直接往栈底插入！
    std::cout << "BadStack size = " << bad.size() << ", bottom = " << bad.front() << "\n";

    SafeStack safe;
    safe.push(10);
    safe.push(20);
    // safe.insert(...); // 取消注释将直接编译报错，契约在编译期受保护
    std::cout << "SafeStack size = " << safe.size() << ", top = " << safe.top() << "\n";
    return 0;
}
```

**步骤 1：编译实验 1**
这一步干什么：使用 C++20 标准和严格警告选项，将源码编译为可执行文件 `exp1`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_comp_vs_inh.cpp -o exp1
```
- 参数解释：`-std=c++20` 启用 C++20 标准；`-O2` 开启二级发布优化；`-Wall -Wextra` 开启常见与扩展警告；`-o exp1` 指定输出可执行文件名 `exp1`。
- 预期结果：终端零输出、零报错，当前目录生成可执行文件 `exp1`。

**步骤 2：运行实验 1**
这一步干什么：运行刚刚生成的 `exp1` 程序，观察 `BadStack` 与 `SafeStack` 的行为结果。

```bash
./exp1
```
- 预期输出：
```text
BadStack size = 3, bottom = 999
SafeStack size = 2, top = 20
```
- 输出解读：`BadStack` 被 `insert(bad.begin(), 999)` 悄悄往栈底塞进了元素，LIFO 契约被打破；`SafeStack` 在编译期就把 `insert`、`clear` 等非法操作挡在类外。

---

### 实验 2：名字隐藏现场复现与 `using Base::log;` 修复

这一实验干什么：验证派生类声明同名函数如何遮蔽基类重载，以及 `using Base::log;` 如何恢复基类重载可见性。

在当前目录新建 `exp2_name_hiding.cpp`：

```cpp
// 文件名：exp2_name_hiding.cpp
#include <iostream>

class Base {
public:
    virtual ~Base() = default;
    virtual void log(int x) const { std::cout << "Base::log(int) = " << x << "\n"; }
    void log(const char* s) const { std::cout << "Base::log(str) = " << s << "\n"; }
};

class HiddenDerived : public Base {
public:
    void log(int x) const override { std::cout << "HiddenDerived::log(int) = " << x << "\n"; }
};

class FixedDerived : public Base {
public:
    using Base::log; // 关键：将 Base 中所有名为 log 的重载引入当前作用域
    void log(int x) const override { std::cout << "FixedDerived::log(int) = " << x << "\n"; }
};

int main() {
    HiddenDerived hd;
    hd.log(10);          // 命中 HiddenDerived::log(int)
    // hd.log("hello");  // 取消注释可触发名字隐藏编译报错！

    FixedDerived fd;
    fd.log(20);          // 命中 FixedDerived::log(int)
    fd.log("hello");     // 借助 using Base::log; 成功匹配 Base::log(const char*)
    return 0;
}
```
**步骤 1：编译实验 2** — 将 `exp2_name_hiding.cpp` 编译为可执行文件 `exp2`。
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_name_hiding.cpp -o exp2
```
- 参数解释：`-std=c++20`、`-O2`、`-Wall -Wextra` 含义同实验 1；`-o exp2` 指定输出可执行文件名。
- 预期结果：编译成功无警告。

**步骤 2：运行实验 2** — 运行 `./exp2`，观察 `FixedDerived` 如何同时调用派生类重写版和基类重载版。
```bash
./exp2
```
- 预期输出：
```text
HiddenDerived::log(int) = 10
FixedDerived::log(int) = 20
Base::log(str) = hello
```
- 输出解读：`fd.log(20)` 走派生类重写函数，而 `fd.log("hello")` 成功穿过派生类作用域调用了基类的 `Base::log(const char*)`。

**步骤 3：取消注释触发名字隐藏编译报错** — 删掉 `// hd.log("hello");` 前的 `//` 后重新编译，观察编译器拦截行为。
```bash
g++ -std=c++20 -Wall -Wextra exp2_name_hiding.cpp -o exp2
```
- 参数解释：去掉 `-O2` 加快报错检查，其余选项不变。
- 预期输出（报错核心片段）：
```text
error: invalid conversion from 'const char*' to 'int' [-fpermissive]
note: initializing argument 1 of 'virtual void HiddenDerived::log(int) const'
```
- 输出解读：编译器**根本没有列出 `Base::log(const char*)` 作为候选**，只看到 `HiddenDerived::log(int)` 并试图把 `"hello"` 强转成 `int`——这就是“名字查找先于重载决议”的铁证。测完记得恢复注释。

---

### 实验 3：`override` 签名拦截与 `final` 多态验证

这一实验干什么：验证 `override` 对签名失配的编译期拦截能力，以及 `final` 类的多态派发行为。在当前目录新建 `exp3_override_final.cpp`：

```cpp
// 文件名：exp3_override_final.cpp
#include <iostream>

struct Worker {
    virtual ~Worker() = default;
    virtual int priority() const { return 1; }
};

class FastWorker final : public Worker { // final 封锁派生并赋能去虚拟化
public:
    int priority() const override { return 99; } // C.128：只写 override，不写 virtual
};

void report(const Worker& w) { std::cout << "Runtime priority = " << w.priority() << "\n"; }

int main() {
    Worker base_w;
    FastWorker fast_w;
    report(base_w);
    report(fast_w);
    std::cout << "Direct final call = " << fast_w.priority() << "\n";
    return 0;
}
```
**步骤 1：编译实验 3** — 开启 `-O2` 优化编译 `exp3_override_final.cpp`，生成 `exp3`。
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_override_final.cpp -o exp3
```
- 参数解释：`-O2` 下编译器对已知静态类型的 `fast_w.priority()` 可直接内联，跳过虚表跳转；`-o exp3` 指定输出程序名。
- 预期结果：编译通过，无警告。

**步骤 2：运行实验 3** — 执行 `./exp3`，验证动态绑定与 `final` 直接调用结果。
```bash
./exp3
```
- 预期输出：
```text
Runtime priority = 1
Runtime priority = 99
Direct final call = 99
```
- 输出解读：`report(fast_w)` 通过 `Worker&` 多态调用 `FastWorker::priority()` 返回 `99`，直接调用 `fast_w.priority()` 同样返回 `99` 且无需查虚表。

**步骤 3：删除 `const` 触发 `override` 编译红牌** — 把 `int priority() const override` 中的 `const` 删掉，重新编译验证红牌拦截效果。
```bash
g++ -std=c++20 -Wall -Wextra exp3_override_final.cpp -o exp3
```
- 参数解释：使用常规警告级别编译修改后的代码。
- 预期输出（报错核心片段）：
```text
error: 'int FastWorker::priority()' marked 'override', but does not override
```
- 输出解读：`override` 立刻精准报错，避免漏写 `const` 导致多态静默失效。

---

## 巩固自测与动手改写

本组自测与改写基于下方纯单线程三态状态机 `Gate`（`C++17 教学对照示例`，仅演示接口契约与类不变量，不含并发锁/条件变量），最低通关要求：能给容量 2 的第三次提交标出拒绝原因，算出关闭后还需完成几单，并补全空态关闭边界。

```cpp
#include <cstddef>
#include <iostream>
#include <stdexcept>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
enum class State { Accepting, Draining, Stopped };

class Gate {
public:
    explicit Gate(std::size_t capacity) : capacity_(capacity) {
        if (capacity == 0) throw std::invalid_argument("容量必须非零");
    }
    bool submit() {
        if (state_ != State::Accepting || pending_ == capacity_) return false;
        ++pending_;
        return true;
    }
    void close() {
        if (state_ != State::Accepting) return; // 重复关闭幂等
        state_ = pending_ == 0 ? State::Stopped : State::Draining;
    }
    bool finish() {
        if (pending_ == 0) return false; // 防止 size_t 下溢
        --pending_;
        if (state_ == State::Draining && pending_ == 0) state_ = State::Stopped;
        return true;
    }
    State state() const { return state_; }
    std::size_t pending() const { return pending_; }
private:
    const std::size_t capacity_;
    std::size_t pending_ = 0;
    State state_ = State::Accepting;
};

int main() {
    try {
        Gate gate(2);
        require(gate.submit() && gate.submit(), "前两项应接纳");
        require(!gate.submit() && gate.pending() == 2, "容量限制失效");
        gate.close();
        require(gate.state() == State::Draining, "有任务时应先排空");
        require(!gate.submit(), "关闭后仍接单");
        require(gate.finish() && gate.pending() == 1, "第一次完成错误");
        require(gate.finish() && gate.state() == State::Stopped, "排空未结束");
        require(!gate.finish(), "空计数不应完成");
        gate.close();
        require(gate.state() == State::Stopped && gate.pending() == 0, "关闭不幂等");
        std::cout << "accepted=2 rejected=1 closed_submit=rejected stopped pending=0\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

### Q1 · 新学

> [!question] 检查 1/6
> `Accepting`、`Draining`、`Stopped` 各允许哪些动作？

> [!tip]- 回答后核对
> `Accepting` 可在容量内 `submit`；`Draining` 拒绝新提交，只允许已接纳任务完成；`Stopped` 不接单且计数为零。重复 `close` 不重启，终态没有隐含 `reopen`，避免不同生命周期混合。

- [ ] 能独立回答，并说明适用边界。

### Q2 · 巩固

> [!question] 检查 2/6
> 容量 2，`submit` 三次、`close`、`finish` 两次后状态是什么？

> [!tip]- 回答后核对
> 前两次成功，第三次拒绝；`close` 时 `pending == 2` 所以进入 `Draining`，两次 `finish` 分别变 1 和 0，最后 `Stopped`。失败 `submit` 不增加计数，否则会永远排不空。

- [ ] 能独立回答，并说明适用边界。

### Q3 · 复习

> [!question] 检查 3/6
> 为什么 `finish` 必须先判断 `pending == 0`？

> [!tip]- 回答后核对
> `size_t` 为无符号计数，零减一会按无符号算术回绕为巨大值，破坏不变量。这里提前返回 `false`，错误操作不改变状态；不能用判断 `pending < 0` 补救。

- [ ] 能独立回答，并说明适用边界。

### Q4 · 新学

> [!question] 检查 4/6
> 为什么不能把 `Gate` 的运行结果当并发关闭已经正确？

> [!tip]- 回答后核对
> `Gate` 没有锁或等待机制，多线程会竞争字段。并发实现还要将状态和队列条件放在同一锁下，关闭时通知所有相关等待者，并保证线程退出后再销毁资源。

- [ ] 能独立回答，并说明适用边界。

### Q5 · 新学

> [!question] 检查 5/6
> 核心逻辑为什么不应自己读取 `stdin`？

> [!tip]- 回答后核对
> 核心只负责命令与状态，控制台由 CLI 拥有。这样相同核心能由测试直接调用，也能日后接其它入口；如果核心隐含读输入，测试和错误传播都会被交互行为绑住。

- [ ] 能独立回答，并说明适用边界。

### Q6 · 巩固

> [!question] 检查 6/6
> 任务 `pop` 后就能把服务判为停止完成吗？

> [!tip]- 回答后核对
> 未必。`pop` 仅表示任务离开待取队列，处理可能仍进行。必须区分排队数与在执行数，并在约定的处理完成点更新关闭条件；本 `Gate` 的 `finish` 语义是处理完成。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手练习

> [!question] 一个练习
> 补一个 `close-on-empty` 用例，并编写事件表核对每个事件的返回值、状态与计数。再验证容量 0 构造抛 `invalid_argument`，拒绝事件不改变状态。

> [!hint]- 卡住时先看提示
> 思路：列一张事件表（动作、返回结果、状态变化、计数），特别核对空状态直接关闭（`close-on-empty`）和容量为 0 抛 `invalid_argument` 两条边界。

> [!tip]- 参考方法与验收
> 另建 `Gate(1)`，不 `submit` 即 `close`，检查 `Stopped` 和 `pending == 0`，再 `submit` 返回 `false`，重复 `close` 仍 `Stopped`。对已有三次 `submit` 与两次 `finish` 逐步核对，捕获 `Gate(0)` 的 `invalid_argument`。不要给纯模型增加睡眠或线程来假装验证并发。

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

- [ ] 能用“名字查找先于重载决议”讲清名字隐藏的底层原因，并用 `using Base::func;` 修复
- [ ] 已在本地独立编译运行 `exp1`、`exp2`、`exp3`，并亲自触发过名字隐藏与 `override` 编译报错
- [ ] 养成“组合优先于公有继承”、“重写只写 `override`、不改默认参数”的肌肉记忆

## 规则依据

[C++20 工作草案 N4861 · class.virtual](https://github.com/cplusplus/draft/blob/n4861/source/classes.tex#L3745)　核对要点为虚函数覆盖与最终覆盖者。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-19_运算符重载规范与C++20三路比较]]
- **下一课**　[[CPP-21_虚函数表vtable与vptr内存布局]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

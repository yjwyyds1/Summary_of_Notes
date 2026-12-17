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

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
  - "[[CPP-19_运算符重载规范与C++20三路比较]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - inheritance
  - composition
  - override-final
  - name-hiding
---

# CPP-20：继承 vs 组合、override/final 与名字隐藏

> [!abstract] 🧭 本课定位
> 学完本课，你能准确判断“什么时候用组合、什么时候用 `public` 继承”，并熟练使用 `using`、`override` 与 `final` 封死名字隐藏、签名失配和虚调用开销。
> - **上一课**：[[CPP-19_运算符重载规范与C++20三路比较]] ｜ **下一课**：[[CPP-21_虚函数表vtable与vptr内存布局]]
> - **跨学科联动**：[[CPP-21_虚函数表vtable与vptr内存布局]] · [[CPP-22_纯虚接口类与对象切片内存截断防御]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 痛点一：把“公有继承”当成代码复用的快捷键
很多初学者想写一个栈 `SafeStack`，看到 `std::vector` 已经实现了动态数组和 `push_back`，于是顺手写出 `class SafeStack : public std::vector<int>`。
这样确实省了几行代码，却立刻带来两个严重后果：
- **契约被彻底破坏**：调用方可以直接调用 `st.insert(st.begin(), 99)` 往栈底插数据，栈的后进先出（LIFO）不变量瞬间瓦解。
- **析构未定义行为（UB）**：标准库容器没有虚析构函数，一旦有人写 `std::vector<int>* p = new SafeStack; delete p;`，派生类成员将无法析构并引发 UB。

**核心直觉**：`public` 继承表达的是**“是一个（is-a）”且可多态替换**；单纯想复用功能（“有一个 / 根据……实现”，`has-a`），一律把目标类作为**私有成员变量（组合）**藏起来。

### 1.2 痛点二：派生类只写一个同名函数，基类所有重载突然“消失”
假设基类 `Logger` 提供了 `log(int)` 和 `log(const char*)` 两个重载。
当你在派生类 `FileLogger` 里重写 `log(int)` 后，外部调用 `file_logger.log("hello")` 竟然会**直接编译报错**。

这是因为 C++ 编译器在做函数匹配时，**先按作用域查找名字，再做重载决议**。
只要在 `FileLogger` 作用域里找到了名字 `log`，查找就会立刻停止，根本不会再去基类找 `log(const char*)`。

### 1.3 痛点三：签名差一个 `const`，多态静默退化成“各自为政”
如果在基类写了 `virtual void draw() const`，派生类手滑漏掉了 `const` 写成 `virtual void draw()`，编译器**不会报错**。
它会把派生类的 `draw()` 当成一个全新的虚函数，通过 `Base&` 调用时依然执行基类旧实现，Bug 极难排查。

`override` 让编译器在编译期强制核对签名，`final` 则在封锁继续派生的同时，帮助编译器消除不必要的虚表间接跳转。

> [!summary] ⚡ 核心结论
> 1. **组合优先于继承**：需要运行期统一接口多态替换（`is-a` / 里氏替换原则）才用 `public` 继承；复用底层实现一律用**私有成员组合**。
> 2. **名字查找先于重载决议**：派生类只要声明了同名函数（哪怕参数不同），就会遮蔽基类所有同名重载，必须用 `using Base::foo;` 把基类重载引入当前作用域。
> 3. **重写只写 `override`（不重复写 `virtual`）**：签名只要差一点（漏 `const`、参数类型差一位、基类忘写 `virtual`），`override` 会在编译期立刻红牌报错。
> 4. **`final` 赋能去虚拟化（Devirtualization）**：标了 `final` 后，编译器可证明不存在更深层次的子类重写，从而将间接虚调用优化为直接调用甚至内联。

---

## 二、核心原理分步讲透

### 2.1 继承（`is-a`）vs 组合（`has-a`）的边界与内存模型

判断能不能用 `public` 继承，只有一个黄金标准——**里氏替换原则（LSP）**：任何使用基类 `Base` 对象的地方，换成派生类 `Derived` 对象后，原有契约必须依然成立。

```mermaid
flowchart LR
    subgraph Inh ["公有继承: class Derived : public Base"]
        I1["Base 子对象 (vptr + base_data)"] --> I2["Derived 自有成员 (derived_data)"]
        I3["Derived* 可隐式转为 Base*, 基类全部 public 接口自动对外暴露"]
    end
    subgraph Comp ["私有组合: class SafeStack"]
        C1["private storage_ (封装 std::vector)"] --> C2["对外仅暴露 push / pop / top"]
        C3["SafeStack* 不可转为 vector*, 底层可随时换 deque"]
    end
```

| 设计方式 | 语义关系 | 外部接口可见性 | 底层替换成本 | 适用场景 |
| :--- | :---: | :--- | :--- | :--- |
| **公有继承（`public`）** | `is-a`（契约可替换） | 基类所有 `public` 接口全量暴露 | 极高（外部已依赖基类类型） | 面向接口编程、需要通过 `Base&`/`Base*` 运行期多态派发 |
| **私有组合（`private` 成员）** | `has-a`（实现复用） | 完全隔离，只暴露自主设计的接口 | 极低（改成员变量类型即可） | 90% 的代码复用场景（适配器、包装器、栈/队列封装） |
| **私有继承（`private`）** | `is-implemented-in-terms-of` | 全部转为 `private`，外部不可见 | 较高（耦合父类生命周期） | 极少数需要重写父类 `protected` 虚函数，或做空基类优化（EBO） |

### 2.2 编译器名字查找与重载决议三步流水线

为什么“派生类写了一个 `log(int)`，基类的 `log(const char*)` 就找不到”？
因为 C++ 标准把函数调用拆成**严格先后顺序的 3 个阶段**，第 1 阶段一旦命中名字就会截断搜索：

```mermaid
flowchart TD
    A["调用表达式: derived.log('hello')"] --> B["阶段 1: 名字查找 (只看名字 log, 不看参数!)"]
    B --> C{"在 Derived 作用域找到 'log'?"}
    C -->|"是 (即使只有 log(int))"| D["立即停止向外层 Base 作用域查找"]
    C -->|"否"| E["向上在 Base 作用域查找 'log'"]
    D --> F["阶段 2: 仅在当前候选集内做重载决议"]
    E --> F
    F --> G["阶段 3: 访问权限检查 (public / protected / private)"]
    D -.->|"若类内写了 using Base::log;"| H["将 Base 的所有 log 重载并入候选集"]
    H --> F
```

**为什么要这么设计，而不是把基类和派生类同名函数全混在一起匹配？**
试想你在维护一个庞大的继承体系：基类偷偷新增了一个重载 `void process(long)`，而你的派生类一直只写了 `void process(int)`。
如果编译器跨越作用域自动合并重载，原先传入 `double` 调用派生类 `process(int)` 的代码，某天会悄无声息地被基类 `process(long)` 劫持！

**作用域隔离就是为了防止基类新增重载在不知情时劫持派生类调用。**
需要继承基类全部重载时，在派生类里写 `using Base::log;`（不加括号、不带参数）即可全部拉入当前候选集。

### 2.3 重载、重写、隐藏对比与 `override` / `final`

| 概念 | 作用域关系 | 签名要求 | 是否需要 `virtual` | 绑定时机 |
| :--- | :--- | :--- | :---: | :--- |
| **重载（Overload）** | **同一作用域** | 函数名相同，参数列表不同 | 否 | 编译期 |
| **重写（Override）** | 基类与派生类 | 函数名、参数列表、`const` / 引用限定符**完全一致**（协变返回除外） | **必须**（派生类只写 `override`） | 运行期 |
| **隐藏（Hide）** | 基类与派生类 | 仅函数名相同（参数不同，或参数相同但基类非 `virtual`） | 否（多数是 Bug 源头） | 编译期 |

**`override` 帮你在编译期拦截的 5 大签名失配暗坑**：
1. **漏写或错加 `const`**：基类 `virtual void print() const`，派生类写成 `void print()`。
2. **参数类型细微差异**：基类 `void set(long)`，派生类写成 `void set(int)`。
3. **引用限定符不一致**：基类 `void build() &`，派生类写成 `void build()`。
4. **基类压根没写 `virtual`**：派生类以为在重写，实际只是静默隐藏。
5. **异常规范或返回类型不兼容**：基类带 `noexcept` 而派生类漏写，或非协变返回类型。

**`final` 的两重用法与去虚拟化（Devirtualization）**：
- 修饰类（`class FastImpl final : public Base`）：彻底禁止后续任何人继承 `FastImpl`。
- 修饰虚函数（`void run() override final`）：允许继承该类，但禁止后续子类再重写 `run()`。
- **性能收益**：当你持有一个 `FastImpl&` 或 `FastImpl*` 调用 `run()` 时，编译器能从类型系统证明“运行期不可能存在更深层的重写版”，于是直接跳过查 `vtable` 的间接跳转，将其优化为静态直接调用甚至内联。

> [!note]- 🔎 进阶拓展：`final` 去虚拟化汇编、NVI 模式与 C++20 `[[no_unique_address]]`
> - **`final` 去虚拟化（GCC `-O2` 汇编对比）**：
>   ```asm
>   ; 通过普通 Base& b 调用 b.eval()：未知动态类型，必须两次内存读取查 vtable
>   mov  rax, QWORD PTR [rdi]
>   jmp  [QWORD PTR [rax]]
>
>   ; 通过 FastImpl& f 调用 f.eval()：类标了 final，编译器直接常量折叠内联!
>   mov  eax, 42
>   ret
>   ```
> - **NVI（Non-Virtual Interface，非虚接口）模式**：基类把 `public` 接口定义为**非虚函数**（负责前置加锁、参数校验、日志打点），内部再调用 `private virtual` 钩子函数让子类重写。访问权限检查仅发生在调用点按静态类型检查，因此**子类完全可以合法重写基类的 `private virtual` 函数**。
> - **空基类优化（EBO）替代方案**：过去为了消除无状态策略类（空类占 1 字节）的成员空间开销会用 `private` 继承；自 C++20 起，只需用组合加 `[[no_unique_address]]` 属性即可零空间开销完成封装。

---

## 三、动手实践：分步拆解与可运行实验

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

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：公有继承标准库容器（无虚析构 UB + 接口泄露）

```cpp
class MyStackBad : public std::vector<int> { ... }; // ❌ 暴露 insert + 无虚析构 UB!
class MyStackGood {
    std::vector<int> data_;                         // ✅ 私有组合，只暴露栈契约接口
};
```
**排雷要点**：`std::vector`、`std::string`、`std::unordered_map` 均无虚析构函数，工程上**严禁公有继承任何 STL 容器**。

### 4.2 踩坑 2：重写漏写 `const` 又漏写 `override`（静默失效）

```cpp
struct Shape { virtual void draw() const { std::cout << "Shape\n"; } };
struct CircleBad : Shape { virtual void draw() {} };       // ❌ 漏 const 又无 override：静默隐藏！
struct CircleGood : Shape { void draw() const override {} }; // ✅ 去掉 virtual，只写 override 把关
```
**排雷要点**：`C.128` 规范要求基类首声明用 `virtual`，派生类重写只写 `override` 或 `final`，绝不并列写 `virtual ... override`。

### 4.3 踩坑 3：在重写虚函数时修改默认参数值

```cpp
struct Timer {
    virtual ~Timer() = default;
    virtual void start(int timeout_ms = 30) { std::cout << timeout_ms << "\n"; }
};
struct FastTimer : Timer {
    void start(int timeout_ms = 60) override { std::cout << timeout_ms << "\n"; } // ❌ 默认参数静态绑定!
};
```
**排雷要点**：执行 `Timer* t = new FastTimer; t->start();` 时，函数体动态绑定到 `FastTimer::start`，但默认参数按静态类型 `Timer*` 取 `30`！若需不同默认值，请改用 NVI 模式。

---

## 五、自测与面试追问

1. 在派生类重写虚函数时，应该写 `virtual void f() override;` 还是 `void f() override;`？规范依据是什么？
2. 为什么说“绝对不要重新定义继承而来的缺省参数值”？底层绑定机制是什么？
3. 在 `class D : private B`（私有继承）中，如果只想把基类 `B` 的某个函数 `foo`（含多个重载）重新暴露给外部调用，该怎么写？把 `using B::foo;` 放在 `private:` 区会怎样？

> [!tip]- 💡 点击查看解析
> 1. **只写 `void f() override;`**。C++ Core Guidelines `C.128` 规定：虚函数的每个声明只使用 `virtual`、`override`、`final` 中的恰好一个。基类首声明用 `virtual`，派生类重写用 `override`，封顶用 `final`。
> 2. **因为函数体动态绑定，而默认参数静态绑定**。通过 `Base* p = new Derived; p->f();` 调用时，编译器在编译期根据 `p` 的静态类型 `Base*` 填入基类默认参数压栈/传参，运行期再查虚表跳进 `Derived::f` 函数体，造成行为错位。
> 3. **把 `using B::foo;` 放进 `D` 的 `public:` 访问区即可**。这会把 `B` 中所有名为 `foo` 的重载统一提升为 `public`；反之，如果是在 `public` 继承中不小心把 `using B::foo;` 放进了 `private:` 区，原本外部能调用的基类 `foo` 重载也会被降级隐藏为私有不可访问。

---

## 六、本课通关打卡

- [ ] 能用“名字查找先于重载决议”讲清名字隐藏的底层原因，并用 `using Base::func;` 修复
- [ ] 已在本地独立编译运行 `exp1`、`exp2`、`exp3`，并亲自触发过名字隐藏与 `override` 编译报错
- [ ] 养成“组合优先于公有继承”、“重写只写 `override`、不改默认参数”的肌肉记忆

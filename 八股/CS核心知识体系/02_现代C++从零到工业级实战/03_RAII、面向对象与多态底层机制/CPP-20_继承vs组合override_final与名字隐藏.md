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

# CPP-20：继承 vs 组合、`override` `final` 与名字隐藏

> [!abstract] 本课定位
> - **核心目标**：建立面向对象设计的黄金直觉（**组合优先于公有继承**，分清组合 聚合 关联 依赖四大关系），彻底区分面试必考三兄弟（**重载 Overloading 重写 Overriding 隐藏 Hiding**），掌握 **`override` `final` `using Base::f;`** 以及**默认参数静态绑定、构造析构期无多态派发**这两大暗坑。
> - **先修**：[[CPP-16_class封装类不变量初始化列表与explicit]] · [[CPP-17_析构拷贝控制与三五零法则]] · [[CPP-18_左右值分类移动构造与std_move真相]]
> - **课程地图**：[模块 README](<../README.md>) ｜ **上一课**：[[CPP-19_运算符重载规范与C++20三路比较]] ｜ **下一课**：[[CPP-21_虚函数表vtable与vptr内存布局]]

---

## 一、组合优先于公有继承（is-a vs has-a）

初学者想复用 `std::vector<int>` 实现一个栈，很容易顺手写 `class BadStack : public std::vector<int>`。这有两个致命问题：
1. **接口泄露**：调用方可以绕过栈规则直接调用 `bad.insert(bad.begin(), 999)` 往栈底插数据，破坏 LIFO 不变量。
2. **多态删除 UB**：`std::vector` **没有虚析构函数**，经 `std::vector*` 删除派生类是未定义行为。

**黄金准则**：只有严格满足里氏替换原则（`is-a`，能用基类的地方都能无缝换成派生类，且派生类不违背基类契约）才用 **`public` 继承**；只是想复用代码或拥有某种能力，一律用**私有组合**（`has-a`，把 `std::vector<int>` 当私有成员，只暴露 `push` `pop` `top`）。

### 对象间四大关系一览（看成员和参数就能判断）

| 关系 | 语义定位 | 生命周期与所有权 | 典型 C++ 写法 |
| --- | --- | --- | --- |
| **组合（Composition）** | 整体-部分（强） | 同生共死，整体负责销毁部分 | 值成员 `Point pos_;` 或 `std::unique_ptr<Part>` |
| **聚合（Aggregation）** | 整体-部分（弱） | 只借不杀，外部独立管理寿命 | 非拥有指针 `std::vector<Student*> roster_;` |
| **关联（Association）** | 长期认识 使用 | 彼此独立，可为 `nullptr` | 成员指针 `Car* car_{};` |
| **依赖（Dependency）** | 临时协作，用完即走 | 无长期持有 | 函数形参 `void save(File& f)` |

---

## 二、重载 重写 隐藏：三步拆解调用真相

编译器面对一次成员函数调用，顺序固定是：**① 名字查找 → ② 重载决议 → ③ 虚派发（若选中虚函数）**。

```mermaid
flowchart TD
    A["派生类调用 d.log(...)"] --> B["① 名字查找：先查派生类作用域"]
    B -->|"派生类有同名函数 log"| C["立刻停下！基类所有 log 被隐藏（除非写了 using Base::log;）"]
    B -->|"没找到"| D["继续去基类作用域查找"]
    C --> E["② 重载决议：仅在可见候选中按静态类型匹配参数与默认实参"]
    E --> F{"③ 选中的函数是 virtual 且未显式限定？"}
    F -->|"是"| G["运行期按动态类型跳到最终覆盖者"]
    F -->|"否"| H["编译期直接静态调用"]
```

### 三兄弟精确对照

- **重载（Overload）**：**同一作用域**内，函数名相同、参数列表不同（编译期决定，无关多态）。
- **重写（Override）**：**基类与派生类**之间，基类函数为 `virtual`，派生类签名（名字、参数、尾部 `const`）完全一致（运行期动态多态）。
- **隐藏（Hide）**：派生类声明了同名函数，但不构成重写（参数不同或基类非 `virtual`），会把基类**所有同名函数**一起遮蔽。
  - **修复方法**：在派生类 `public:` 段写 **`using Base::log;`**（不加括号），一次性引回基类全部重载。

### `override` 与 `final`（C++11）

- **`override`**：写在派生类重写函数末尾（工程惯例：**只写 `override`，不再重复写 `virtual`**）。一旦漏写 `const` 或参数类型写错，编译器立刻报错，防止多态静默退化成隐藏。
- **`final`**：写在类名后禁止再被继承；写在虚函数后禁止再被重写（并在静态类型已知时帮助 `-O2` 编译器做**去虚化 devirtualization**）。

---

## 三、完整高频实战模板

```cpp
#include <cstddef>   // std::size_t
#include <iostream>  // std::cout
#include <vector>    // std::vector

// 1. 组合优于继承：私有持有 vector，编译期挡住 insert/clear 等破坏 LIFO 的接口
class SafeStack {
    std::vector<int> storage_;
public:
    void push(int v) { storage_.push_back(v); }
    void pop() { if (!storage_.empty()) storage_.pop_back(); } // 判空防 UB
    int top() const { return storage_.back(); }
    std::size_t size() const noexcept { return storage_.size(); }
};

// 2. 名字隐藏与 using 修复 + override / final
class BaseLogger {
public:
    virtual ~BaseLogger() = default; // 多态基类必写虚析构
    virtual void log(int code) const { std::cout << "Base(int): " << code << '\n'; }
    void log(const char* msg) const { std::cout << "Base(str): " << msg << '\n'; }
    virtual int priority() const { return 1; }
};

class AppLogger final : public BaseLogger { // final 禁止再派生，辅助去虚化
public:
    // 关键：若删掉下面这行 using，AppLogger::log(int) 会隐藏 BaseLogger::log(const char*)！
    using BaseLogger::log;

    // 只写 override：若漏写 const 会直接编译报错，不会静默变成隐藏
    void log(int code) const override { std::cout << "App(int): " << code << '\n'; }
    int priority() const override { return 99; }
};

int main() {
    SafeStack st;
    st.push(10);
    st.push(20);
    // st.insert(...); // 编译报错：SafeStack 没有暴露 insert
    std::cout << "top=" << st.top() << " size=" << st.size() << '\n';

    AppLogger logger;
    BaseLogger& ref = logger;
    ref.log(404);          // 动态派发到 AppLogger::log(int)
    logger.log("started"); // 借助 using BaseLogger::log; 命中基类重载
    std::cout << "priority=" << ref.priority() << '\n';
    return 0;
}
```

输出：

```text
top=20 size=2
App(int): 404
Base(str): started
priority=99
```

---

## 四、两个最阴险的多态暗坑（错对同框）

1. **默认参数按静态类型绑定**：
   ```cpp
   struct Base { virtual void show(int x = 1) const { std::cout << "B:" << x << '\n'; } virtual ~Base() = default; };
   struct Sub : Base { void show(int x = 2) const override { std::cout << "S:" << x << '\n'; } };
   Sub s;
   Base& b = s;
   b.show(); // 输出 "S:1"！函数体是 Sub 的，默认参数却取了静态类型 Base 的 1！
   ```
   **解法**：绝不在重写虚函数里修改默认实参，或用非虚公开入口统一填默认值再转调 `protected` 虚函数。
2. **基类构造 析构期间虚调用不进入派生类**：此时派生类成员尚未构造或已经销毁，对象的动态类型暂时停留在当前基类层（详情见 [[CPP-21_虚函数表vtable与vptr内存布局]]）。

### 附：`std::initializer_list<T>`（`<initializer_list>` C++11）四坑速记

组合容器若想支持 `{1, 2, 3}` 初始化，可加 `std::initializer_list<T>` 构造，但务必记住四条：
- 内部元素是 **`const T`**，无法 `std::move`（`std::unique_ptr` 放不进去）。
- 花括号劫持重载：`std::vector<int>(5, 1)` 是 5 个 `1`，而 `std::vector<int>{5, 1}` 是 2 个元素 `{5, 1}`。
- 只是指向临时底层数组的轻量视图，**不可保存为成员或返回**（悬空）。
- 空 `{}` 优先匹配默认构造而非 `initializer_list`。

---

## 五、补充专题（P042）

### P042

> [!note]- 可选补充（P042）：编译能过 ≠ 满足里氏替换契约
> 接口签名只表达语法，不自动保证业务行为一致。例如基类 `Sink` 约定成功写入返回 `true`，如果某派生类返回 `true` 却悄悄丢弃数据，类型系统抓不出来。测试必须对不同实现走同一个 `Sink&` 调用入口并同时校验返回值与结果状态。
>
> ```cpp
> #include <cassert>
> #include <string>
>
> struct Sink { virtual bool put(char) = 0; virtual ~Sink() = default; };
> struct Mem : Sink { std::string s; bool put(char c) override { s += c; return true; } };
> struct Reject : Sink { bool put(char) override { return false; } };
> bool send(Sink& s) { return s.put('X'); }
>
> int main() {
>     Mem m; Reject r;
>     assert(send(m) && m.s == "X" && !send(r));
> }
> ```

---

## 六、记忆锚点速记卡

- **关系选型**：严格 `is-a` 才公有继承；复用代码一律**私有组合**（绝不公有继承 `std::vector`）。
- **三兄弟**：**重载**（同域异参）、**重写**（父子同签 + `virtual`）、**隐藏**（父子同名非重写，遮蔽基类所有重载，`using Base::f;` 救回）。
- **关键字**：派生重写只写 `override`；封顶写 `final`。
- **两大暗坑**：默认参数看**静态类型**；基类构造 析构期虚调用**不跳派生类**。
- **参考**：[class.virtual](https://github.com/cplusplus/draft/blob/n4861/source/classes.tex#L3745)

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 重载（Overload）、重写（Override）和隐藏（Hide）的区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 重载在同一作用域、同名异参（编译期决议）；重写在基类派生类之间、基类 `virtual` 且签名完全一致（运行期动态多态）；隐藏在基类派生类之间、派生类声明了同名函数但不构成重写，会把基类**所有同名重载**全部遮蔽（名字查找先于重载决议）。

### 2. [机制追问] 派生类触发名字隐藏后如何恢复基类重载可见性？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 在派生类 `public:` 段写 `using Base::func;`（不加参数括号），一次性把基类所有同名重载引入派生类作用域；或调用点显式写 `d.Base::func(...)`。

### 3. [基础必答] `override` 和 `final`（C++11）各有什么作用？有运行期开销吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `override` 强制编译器校验该函数确实重写了基类虚函数（防漏写 `const` 或参数差一点导致静默隐藏）；`final` 禁止类再被继承或虚函数再被重写。两者均无运行期开销，`final` 反而有助于编译器去虚化优化。

### 4. [基础必答] 为什么“组合优先于公有继承”？能公有继承 `std::vector` 吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 公有继承必须满足里氏替换原则（is-a），否则强耦合并泄露基类全部接口（如公有继承 `std::vector` 会暴露 `insert` `clear` 破坏栈不变量），且 `std::vector` 没有虚析构函数，经基类指针删除属于未定义行为。应将其作为私有成员组合。

### 5. [笔试必考] 虚函数的默认实参会动态绑定吗？基类构造析构期调用虚函数会进派生类吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> **都不会**。默认实参按调用点的**静态类型**在编译期填入，但执行的是动态类型的函数体（极易写出令人困惑的结果）。基类构造时派生部分尚未初始化、基类析构时派生部分已销毁，所以虚调用只会停留在当前基类层。

### 6. [易混辨析] `std::initializer_list<T>` 使用时有哪两个最容易踩的坑？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 一是元素为 `const T` 不可移动，无法装入 `std::unique_ptr`；二是花括号优先匹配它（如 `vector<int>{5, 1}` 是 2 个元素而非 5 个 `1`），且它是不拥有内存的临时视图，绝不能存成成员变量或返回。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

## 学习记录

- [ ] 能用“名字查找先于重载决议”讲清名字隐藏，熟练用 `using Base::f;` 修复。
- [ ] 牢记组合 聚合 关联 依赖四大关系，杜绝公有继承标准容器。
- [ ] 养成重写只写 `override`、不改虚函数默认参数、不在构造析构期依赖派生虚调用的习惯。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-19_运算符重载规范与C++20三路比较]]
- **下一课**　[[CPP-21_虚函数表vtable与vptr内存布局]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

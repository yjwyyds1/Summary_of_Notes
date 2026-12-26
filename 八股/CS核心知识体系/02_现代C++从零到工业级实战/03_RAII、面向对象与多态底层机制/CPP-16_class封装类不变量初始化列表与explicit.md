---
id: CPP-16
title: class 封装、类不变量、初始化列表与 explicit
aliases:
  - CPP-16
  - 类不变量
  - 成员初始化列表
  - explicit
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 4, 22, 23"
  - "《C++ Core Guidelines》C.2, C.46, C.49"
  - "《C++ Primer (5th)》Ch.7"
prerequisites:
  - "[[CPP-06_函数传参值与引用及悬空引用灾难]]"
  - "[[CPP-09_struct打包enum_class与结构化绑定]]"
  - "[[CPP-10_指针引用与const三层只读边界]]"
status: todo
estimated_minutes: 30
tags:
  - cpp
  - oop
  - encapsulation
  - initializer-list
  - explicit
---

# CPP-16：`class` 封装、类不变量、初始化列表与 `explicit`

> [!abstract] 本课定位
> - **核心目标**：掌握用 `class` `struct` 维护**类不变量**的设计原则、构造函数**成员初始化列表**的两阶段真相与**声明顺序铁律**、`explicit`（含 C++20 条件版 `explicit(bool)`）拦截隐式转换、委托构造与 `= default`，以及 `this` 方法链、`static inline`、`friend` 和 `mutable` 的高频用法。
> - **先修**：[[CPP-06_函数传参值与引用及悬空引用灾难]] · [[CPP-09_struct打包enum_class与结构化绑定]] · [[CPP-10_指针引用与const三层只读边界]]
> - **课程地图**：[模块 README](<../README.md>) ｜ **上一课**：[[CPP-11_四大存储期与vector扩容引用失效]] ｜ **下一课**：[[CPP-17_析构拷贝控制与三五零法则]]

---

## 一、封装的本质：维护类不变量（Class Invariant）

一笔订单从创建成功到销毁，剩余数量 `remaining_` 必须始终 `>= 0`。把这种“每个公开操作结束时都必须成立的约定”称为**类不变量**。

### `struct` vs `class`：唯一语法差别只有默认访问权限

- `struct`：成员和继承默认 **`public`**，适合无约束的纯数据记录（如 `struct Item { std::string name; int price; };`）。
- `class`：成员和继承默认 **`private`**，适合需要保护不变量的类型（如 `Order`）。
- 两者都能定义构造函数、成员函数和访问限定符；区别在于接口意图。

### 三个高频封装边界

1. **访问控制按“类”而非按“对象”**：在 `Order` 的成员函数里，可以直接访问另一个 `Order other` 的私有成员 `other.remaining_`。封装防的是类外代码绕过校验。
2. **`private` 本身不自动保证正确**：如果对外提供无校验的 `set_remaining(int x)` 或返回可写引用 `int& remaining()`，调用方一样能破坏不变量。
3. **先检查再提交**：扣减库存时必须先判断 `n > 0 && n <= remaining_` 再做减法；先减再查负可能已触发算术溢出或留下脏状态。

---

## 二、构造函数两阶段、初始化列表与顺序铁律

进入构造函数体 `{` **之前**，所有基类和成员子对象其实就已经完成了初始化。所以写在冒号后的**成员初始化列表**和写在 `{}` 里的赋值，执行的是完全不同的两步：

```mermaid
flowchart TD
    A["阶段 1：虚基类（最派生类负责）"] --> B["阶段 2：直接基类（按基类列表顺序）"]
    B --> C["阶段 3：非静态数据成员（严格按类内声明顺序！）"]
    C --> D["阶段 4：构造函数体 {}（此时只能做赋值，不能补救初始化）"]
```

### 为什么必须优先使用初始化列表？

1. **省一次默认构造 + 赋值**：对 `std::string` 等类类型成员，在函数体内写 `t_ = s;` 会先跑默认构造、再跑 `operator=` 覆写；写成 `: t_(std::move(s))` 只原地构造一次。
2. **三类成员强制要求初始化列表（或类内默认初始化器 NSDMI）**：
   - `const` 成员
   - 引用成员（`T&`）
   - 没有默认构造函数的类类型成员

### `-Wreorder` 致命陷阱：初始化顺序与列表书写顺序无关！

哪怕你在初始化列表里写 `OrderDemo() : second_(first_), first_(10) {}`，只要类里**先声明 `first_` 后声明 `second_`**，编译器就会按声明顺序初始化；反之若先声明 `second_` 后声明 `first_`，`second_` 会直接读到**未初始化的垃圾值 `first_`**！

编译时 `-Wall` 已包含 `-Wreorder`，看到顺序不一致警告务必立刻改正。

---

## 三、`explicit`、委托构造、`= default` 与高频类语法

### 1. `explicit` 拦截隐式转换

- **构造函数（C++98 单参，C++11 起支持多参）**：不加 `explicit` 时，`void reserve(SafeSize s);` 会允许调用方误传 `reserve(4096)` 悄悄构造临时对象。加上 `explicit` 后必须写 `reserve(SafeSize{4096})`。
- **转换运算符（C++11）**：`explicit operator bool() const noexcept` 仅在 `if (p)` `while (p)` 等布尔上下文放行，拦截 `p + 1` 这类荒谬的整型提升。
- **条件 `explicit(expr)`（C++20）**：根据编译期布尔表达式决定是否显式（泛型包装类常用）。

### 2. 委托构造、NSDMI 与 `= default`（C++11）

- **NSDMI（类内默认成员初始化器）**：`std::uint16_t begin_{1024};`，避免某个构造函数漏初始化。
- **委托构造**：`PortRange(std::uint16_t single) : PortRange(single, single) {}` 复用校验逻辑。**铁律**：委托构造必须独占初始化列表，不能同时再写 `, extra_(0)`。
- **`= default` 优于空体 `{}`**：一旦你手写了带参构造，编译器就不再生成默认无参构造；需要时显式写 `Foo() = default;`，既清晰又能保留类型的平凡性（trivial）。

### 3. `this` 方法链、`static inline`、`friend` 与 `mutable`

- **`this` 指针**：普通成员函数内为 `T* const`，`const` 成员函数内为 `const T* const`。实现链式调用（`calc.add(5).sub(3)`）必须返回 **`T&`**（`return *this;`），按值返回会让后续调用改到临时副本。
- **`static inline`（C++17）**：静态数据成员可直接在类内定义并初始化（所有实例共享一份），无需类外再写定义；静态成员函数没有 `this` 指针，只能访问静态成员。
- **`friend` 友元**：精准授权外部函数或类读取私有成员。它**不是成员函数、单向、不可传递、不可继承**；除 `operator<<` 或极少数紧耦合协作者外应克制使用。
- **`mutable`**：允许某个成员在 `const` 成员函数里修改，只适合**不影响逻辑状态**的字段（如 `mutable std::mutex mtx_;` `<mutex>` 或惰性缓存）。

---

## 四、完整高频实战模板

```cpp
#include <cstdint>    // std::uint16_t
#include <iostream>   // std::cout
#include <stdexcept>  // std::invalid_argument
#include <string>     // std::string
#include <utility>    // std::move

class Order {
    // 声明顺序即真实初始化顺序：先 id_，再 remaining_
    std::string id_;
    int remaining_{0};              // NSDMI：默认安全初值
    static inline int s_created_{0}; // C++17：类内直接初始化静态成员

public:
    // 单参/多参构造函数按需加 explicit，阻止隐式类型转换
    explicit Order(std::string id, int initial)
        : id_(std::move(id)), remaining_(initial) { // 初始化列表原地构造，避免先默认再赋值
        if (initial < 0) {
            throw std::invalid_argument("initial quantity must be non-negative");
        }
        ++s_created_;
    }

    // 委托构造：复用主构造的校验逻辑，必须独占初始化列表
    explicit Order(int initial) : Order("AUTO", initial) {}

    // 尾部 const：不修改普通成员，因此 const Order 也能调用
    int remaining() const noexcept { return remaining_; }

    // 布尔查询：explicit 允许 if (order)，拦截 order + 1
    explicit operator bool() const noexcept { return remaining_ > 0; }

    // 先校验再扣减，维护“remaining_ >= 0”类不变量；返回引用支持链式调用
    bool fill(int n) {
        if (n <= 0 || n > remaining_) {
            return false; // 拒绝前不修改任何成员
        }
        remaining_ -= n;
        return true;
    }

    static int total_created() noexcept { return s_created_; }
    friend void dump_order(const Order& o); // 友元：精准授权读取 private
};

void dump_order(const Order& o) {
    std::cout << o.id_ << " left=" << o.remaining_ << '\n';
}

int main() {
    Order ord{"ORD-01", 10};
    ord.fill(11); // 超额被拒，保持 10
    ord.fill(3);  // 成功扣减，剩 7
    if (ord) {    // 布尔上下文放行 explicit operator bool()
        dump_order(ord);
    }
    Order single{5}; // 走委托构造
    dump_order(single);
    std::cout << "total_created=" << Order::total_created() << '\n';
    return 0;
}
```

输出：

```text
ORD-01 left=7
AUTO left=5
total_created=2
```

---

## 五、错对同框与补充专题（P041）

```cpp
// 错误 1：初始化列表顺序与声明顺序相反，导致读取未初始化成员（UB！）
class BadOrder {
    int cap_;   // 先初始化 cap_
    int size_;  // 后初始化 size_
public:
    BadOrder(int n) : size_(n), cap_(size_) {} // 此时 size_ 还是垃圾值！
};

// 错误 2：返回可写引用绕过类不变量
class Leaky {
    int remaining_{10};
public:
    int& remaining() { return remaining_; } // 调用方可以 leaky.remaining() = -999;
};

// 错误 3：委托构造里同时初始化其他成员（编译报错）
// Bad(int n) : Bad(n, n), extra_(0) {}
```

### P041

> [!note]- 可选补充（P041）：把余额移入私有成员并先检查再扣款
> ```cpp
> #include <cassert>
>
> class Wallet {
>     int n{10}; // 默认 private，仅通过公开接口修改
> public:
>     bool take(int v) {
>         if (v < 0 || v > n) return false; // 先拒负数和超额，再减法
>         n -= v;
>         return true;
>     }
>     int left() const { return n; }
> };
>
> int main() {
>     Wallet w;
>     assert(!w.take(11) && w.left() == 10);
>     assert(w.take(3) && w.left() == 7);
> }
> ```

### 强类型包装：`Price` 与 `Quantity` 防参数位置写反

如果业务接口写成 `total_cents(int price, int count)`，调用方把单价 `1200` 分和数量 `3` 件传反时，编译器完全不会报错，总价依然算出 `3600` 分，直到按“满 1000 分立减”判断时才爆出隐蔽 Bug。变量命名跨不过函数签名，真正可靠的是把它们拆成两个独立的强类型：

```cpp
#include <cassert>     // assert 核对运行期计算结果（勿用它做线上业务校验）
#include <limits>      // std::numeric_limits<int>::max() 获取 int 上界
#include <stdexcept>   // std::invalid_argument std::overflow_error
#include <type_traits> // std::is_convertible_v std::is_invocable_v（C++17）

class Price {
    int cents_{0}; // 私有成员，单位统一为“分”
public:
    // explicit 阻止裸 int 暗中转成 Price（例如 total_cents(3, q) 直接编译报错）
    explicit Price(int cents) : cents_(cents) {
        if (cents < 0) {
            throw std::invalid_argument("price must be non-negative");
        }
    }
    // 按值返回 const 副本，防止外部拿到 int& 绕过构造校验改成负数
    int cents() const noexcept { return cents_; }
};

class Quantity {
    int units_{0};
public:
    explicit Quantity(int units) : units_(units) {
        if (units < 0) {
            throw std::invalid_argument("quantity must be non-negative");
        }
    }
    int units() const noexcept { return units_; }
};

// 安全总价计算：先判除数非零，再用 max() / q.units() 预检上界
// 绝不能写 if (p * q > INT_MAX)：有符号乘法溢出本身就是 UB，可能被优化器删掉
int total_cents(Price p, Quantity q) {
    if (q.units() == 0) {
        return 0;
    }
    if (p.cents() > std::numeric_limits<int>::max() / q.units()) {
        throw std::overflow_error("total cents overflow");
    }
    return p.cents() * q.units();
}

int main() {
    // 编译期防误用检查：确认“本应拒绝”的调用确实无法编译（C++17）
    static_assert(!std::is_convertible_v<int, Price>);
    static_assert(!std::is_invocable_v<decltype(total_cents), Quantity, Price>);

    Price p{105};
    Quantity q{2};
    assert(total_cents(p, q) == 210);
    // 舍入位置差异提醒：逐件九折 (105*9/10)*2 = 188，整单九折 210*9/10 = 189
    assert(((p.cents() * 9 / 10) * q.units()) == 188);
    assert((total_cents(p, q) * 9 / 10) == 189);
    return 0;
}
```

- **验证 `explicit` 要写反例**：删掉 `explicit` 后，`Price p{3};`（直接初始化）依然编过；只有写 `static_assert(!std::is_convertible_v<int, Price>);` 才能真正守住隐式转换防线。
- **构造抛异常不留半成品**：`Price{-1}` 在构造函数体抛异常时，**`Price` 自身的析构函数不会执行**，但已经构造完成的成员会按声明逆序自动销毁。

延伸链接：[P037 前置声明与完整类型](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-02_头文件卫哨翻译单元与ODR规则.md#P037>)

---

## 六、记忆锚点速记卡

- **不变量**：构造建立、每个公开方法前后维持、禁止返回可写私有成员引用。
- **初始化顺序**：虚基类 → 直接基类 → 成员**声明顺序** → 函数体 `{}`。三类必走列表：`const`、引用、无默认构造的成员。
- **防隐式**：单参构造与 `operator bool()` 默认加 **`explicit`**；条件 `explicit(bool)` 是 **C++20**。
- **常见修饰**：方法链返 `T&`；`static inline` 是 **C++17**；`mutable` 只给锁或缓存等不影响逻辑状态的字段。
- **参考**：[class.base.init](https://github.com/cplusplus/draft/blob/n4861/source/classes.tex#L5604)

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 构造函数初始化列表相比函数体内赋值有什么优势？哪三类成员必须用初始化列表？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 初始化列表直接在对象创建时构造各成员，避免“先默认构造、进函数体再赋值”的双重开销。**`const` 成员**、**引用成员（`&`）**以及**没有默认构造函数的类类型成员**必须用初始化列表（或类内默认初始化器）。

### 2. [机制追问] 类成员的实际初始化顺序由什么决定？写反了会有什么风险？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 严格按成员在类定义中的**声明顺序**执行（确保所有构造函数都能按同一逆序析构），与初始化列表书写顺序无关。若写反且后者依赖前者，就会读到未初始化垃圾值（UB）。开启 `-Wall`（含 `-Wreorder`）可提前抓出。

### 3. [基础必答] `explicit` 解决了什么问题？C++20 扩展了什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `explicit` 阻止构造函数（C++98 单参、C++11 起多参）和转换运算符（如 `explicit operator bool()`）发生静默隐式转换，避免 `f(4096)` 悄悄构造临时对象或 `p + 1` 整型提升。C++20 新增 `explicit(bool_expr)` 按编译期条件控制是否显式。

### 4. [易混辨析] `struct` 与 `class` 在 C++ 中有哪些差别？手写带参构造后为什么无参构造没了？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 唯一语法差别是默认成员与继承访问权限（`struct` 为 `public`，`class` 为 `private`）。只要用户声明了任意构造函数，编译器就不再自动生成默认无参构造；如需保留，显式写 `Foo() = default;`（优于手写空体 `{}`，可保留平凡性）。

### 5. [易混辨析] 什么是委托构造函数？有什么语法限制？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> C++11 起一个构造函数可在初始化列表中调用本类另一个构造函数复用校验逻辑。限制是**委托构造必须独占初始化列表**，不能再同时初始化其他成员。

### 6. [基础必答] `mutable` 和 `friend` 分别怎么用？有什么边界？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `mutable` 允许成员在 `const` 成员函数内修改，仅用于锁（`std::mutex`）或缓存等不影响逻辑状态的字段。`friend` 授权外部函数或类访问私有成员，它不是成员函数、单向、不可传递、不可继承，除 `operator<<` 外应克制使用。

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

- [ ] 能按是否存在类不变量合理选择 `struct` 与 `class`，绝不随意返回私有成员可写引用。
- [ ] 牢记初始化列表顺序必须与类内声明顺序一致，三类必走列表成员张口就来。
- [ ] 习惯给单参构造和 `operator bool()` 加 `explicit`，用 `= default` 保留默认构造与平凡性。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-11_四大存储期与vector扩容引用失效]]
- **下一课**　[[CPP-17_析构拷贝控制与三五零法则]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

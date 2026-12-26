---
id: CPP-17
title: 析构、拷贝控制与三/五/零法则
aliases:
  - CPP-17
  - 三五零法则
  - Rule of Zero
  - 拷贝构造与拷贝赋值
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《C++ Primer (5th)》Ch.13"
  - "《Effective Modern C++》Item 17"
  - "《C++ Core Guidelines》C.20, C.21"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-16_class封装类不变量初始化列表与explicit]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - rule-of-zero
  - rule-of-five
  - copy-and-swap
  - interview-high-freq
---

# CPP-17：析构、拷贝控制与三 五 零法则

> [!abstract] 本课定位
> - **核心目标**：面试超高频核心课！彻底分清**深拷贝 vs 浅拷贝**、**拷贝构造 vs 拷贝赋值**（两个等号的真相），吃透**三法则 五法则 零法则**与 **Howard Hinnant 隐式生成规则**（为何写个空析构就杀死了移动语义），并能默写出工业级 **Copy-and-Swap** 五法则模板。
> - **先修**：[[CPP-11_四大存储期与vector扩容引用失效]] · [[CPP-16_class封装类不变量初始化列表与explicit]]
> - **课程地图**：[模块 README](<../README.md>) ｜ **上一课**：[[CPP-16_class封装类不变量初始化列表与explicit]] ｜ **下一课**：[[CPP-15_RAII资源获取即初始化与异常栈展开]]

---

## 一、先分清两件最易混的事

### 1. 两个等号调的是完全不同的函数

- **`Book b = a;`**：`b` **还不存在**，正在诞生 → 调用**拷贝构造函数**（`Book(const Book&)`）。
- **`c = a;`**：`c` **已经存在**，用 `a` 覆盖 `c` 的旧值 → 调用**拷贝赋值运算符**（`Book& operator=(const Book&)`）。

**高频追问**：为什么拷贝构造函数参数必须是引用 `const T&`？
如果写成按值 `T(const T other)`，传参本身又需要调用一次拷贝构造，会陷入**无限递归**（标准直接禁止）。

### 2. 浅拷贝 vs 深拷贝

编译器默认逐成员拷贝。对 `int` `std::string` `std::vector` 等语义完备成员没问题；但如果类里存了**独占资源的裸指针** `int* data_`：

- **浅拷贝**：只复制地址值，两个对象的 `data_` 指向**同一块堆内存**。析构时释放两次直接触发 **Double Free** 崩溃（析构里写 `data_ = nullptr;` 只能清自己那份指针，救不了另一个对象）。
- **深拷贝**：新申请独立堆内存并复制元素内容，两个对象互不干扰。

---

## 二、三法则 五法则 零法则（Rule of Three Five Zero）

- **三法则（C++98）**：自定义资源管理类时，析构函数、拷贝构造、拷贝赋值这三项通常要**同进同退**，只要写了其中一个，其余两个几乎肯定也要审查并定义。
- **五法则（C++11 起）**：在三法则基础上再补上**移动构造**和**移动赋值**，避免临时对象发生多余深拷贝。
- **零法则（现代 C++ 首选）**：日常业务类尽量**一个特殊成员都不手写**！把资源全部交给 `std::string` `std::vector` `std::unique_ptr`（`<memory>`）等 RAII 成员去管，外层类自然同时获得正确的析构、拷贝或 move-only 语义。

```mermaid
flowchart TD
    A["你的类需要直接管理裸资源（如 new/FILE*）吗？"]
    A -->|"否（95% 业务类）"| B["遵守零法则 Rule of Zero：全用 string / vector / unique_ptr"]
    B --> C["绝不手写空析构 ~T(){}，让编译器自动合成最优拷贝与移动"]
    A -->|"是（底层资源包装器）"| D["遵守五法则 Rule of Five"]
    D --> E["要么深拷贝 + Copy-and-Swap，要么 =delete 拷贝做成 move-only"]
```

---

## 三、面试必考：Howard Hinnant 特殊成员隐式生成规则

只要记住这 **2 条杀手锏规则**，就秒杀 90% 的笔试陷阱题：

1. **写了析构函数（哪怕写成 `~T() {}` 或 `~T() = default;`）**：编译器**不再自动生成移动构造和移动赋值**！此时写 `std::move(obj)` 不会报错，而是**静默退化成昂贵的拷贝构造**（因为右值可以绑定 `const T&`）。
2. **写了移动构造或移动赋值中的任意一个**：编译器会自动把**拷贝构造和拷贝赋值标为 `= delete`**（除非你自己显式再写出来或 `= default`）。

| 你在类里显式声明了什么 | 编译器对拷贝操作的处理 | 编译器对移动操作的处理 |
| --- | --- | --- |
| 什么都不写（零法则） | 默认逐成员拷贝 | 默认逐成员移动 |
| 声明了 `~T()`（含 `= default`） | 仍生成（C++11 已弃用该行为） | **不生成！（退回拷贝）** |
| 声明了拷贝构造或拷贝赋值 | 生成另一半（已弃用） | **不生成！（退回拷贝）** |
| 声明了移动构造或移动赋值 | **隐式 `= delete`** | 另一半也不生成 |
| 成员含 `std::unique_ptr` | 自动变为不可拷贝 | 自动合成 `noexcept` 移动 |

*实用编译期检测（`<type_traits>` C++17）*：`std::is_copy_constructible_v<T>`、`std::is_move_constructible_v<T>`、`std::is_nothrow_move_constructible_v<T>`。GCC 下可开 `-Wdeprecated-copy-with-dtor` 抓出“写了析构却依赖默认拷贝”的隐患。

---

## 四、工业级五法则手写模板：Copy-and-Swap + `std::exchange`

传统手写拷贝赋值容易踩两个坑：① 忘记判 `if (this == &other) return *this;` 导致自赋值 `a = a` 时先 `delete[]` 毁掉自身；② 先 `delete[]` 后 `new[]`，若 `new` 抛 `std::bad_alloc` 对象就彻底损坏了。

现代 **Copy-and-Swap** 把拷贝赋值与移动赋值**合二为一**：按值接收 `rhs`（左值走拷贝构造，右值走移动构造），在函数体内做 `noexcept` 的 `swap`，旧资源随形参 `rhs` 离开作用域自动销毁。天然免疫自赋值，且自带**强异常安全保证**！

```cpp
#include <algorithm>  // std::copy_n std::fill_n
#include <cstddef>    // std::size_t
#include <iostream>   // std::cout
#include <utility>    // std::exchange（C++14） std::swap std::move

class IntArray {
    std::size_t size_{0};
    int* data_{nullptr};

public:
    explicit IntArray(std::size_t n = 0, int val = 0)
        : size_(n), data_(n ? new int[n] : nullptr) {
        if (size_ > 0) {
            std::fill_n(data_, size_, val); // 仅在 n > 0 时填充
        }
    }

    // 1. 析构函数：对 nullptr 执行 delete[] 是标准保证的安全空操作
    ~IntArray() noexcept {
        delete[] data_;
    }

    // 2. 拷贝构造函数：深拷贝一份完全独立的堆内存
    IntArray(const IntArray& other)
        : size_(other.size_), data_(other.size_ ? new int[other.size_] : nullptr) {
        if (size_ > 0) {
            std::copy_n(other.data_, size_, data_);
        }
    }

    // 3. 移动构造函数：必须标记 noexcept！
    //    std::exchange(obj, new_val) 返回 obj 旧值并把 obj 替换为 new_val
    //    一行同时完成“窃取指针”与“源对象置空防 Double Free”
    IntArray(IntArray&& other) noexcept
        : size_(std::exchange(other.size_, 0)),
          data_(std::exchange(other.data_, nullptr)) {}

    // 自定义非成员友元 swap（配合 ADL，且必须 noexcept）
    friend void swap(IntArray& a, IntArray& b) noexcept {
        using std::swap; // 习惯写法：启用 ADL 优先命中自定义高效 swap
        swap(a.size_, b.size_);
        swap(a.data_, b.data_);
    }

    // 4 & 5. Copy-and-Swap 统一赋值运算符
    //   - 传左值：按值构造副本 rhs（深拷贝），失败时 *this 毫发无损（强保证）
    //   - 传右值：按值移动构造 rhs（0 次堆分配）
    //   - 自赋值 a = a：rhs 已是独立副本，交换后旧块随 rhs 安全释放
    //   - 注意：禁止同时再写 operator=(const IntArray&)，否则调用二义性！
    IntArray& operator=(IntArray rhs) noexcept {
        swap(*this, rhs);
        return *this;
    }

    std::size_t size() const noexcept { return size_; }
    const int* data() const noexcept { return data_; }
};

int main() {
    IntArray a(4, 42), b(2, 7);
    b = a;            // 拷贝赋值：b 独立拥有 4 个 42
    a = a;            // 自赋值：安全无损
    b = std::move(a); // 移动赋值：0 次新分配，a 被安全置空为 size=0 data=nullptr
    std::cout << "b.size=" << b.size() << " a.size=" << a.size() << '\n';
    return 0;
}
```

输出：

```text
b.size=4 a.size=0
```

> [!note] Copy-and-Swap 的唯一小代价
> 每次拷贝赋值都会新申请一份副本，即使 `this` 原先的堆容量足够复用也不能省掉这次分配。追求极致复用容量且不在乎多写几行时，可在传统 `operator=(const T&)` 内对比 `size` 决定是否就地覆盖。

### 三阶段提交模型与 `noexcept` 外层捕获真相

Copy-and-Swap 之所以能做到**强异常安全（失败后旧值毫发无损）**，本质是把修改拆成严格的三段：

```mermaid
flowchart TD
    S1["1. 准备阶段（可能抛异常）<br/>调用方按值构造副本 rhs"] --> S2{"准备是否成功?"}
    S2 -- "否（抛异常）" --> F["未进入 operator= 函数体<br/>原对象 *this 毫发无损"]
    S2 -- "是" --> S3["2. 提交阶段（noexcept）<br/>swap(*this, rhs) 只交换指针/成员"]
    S3 --> S4["3. 回收阶段（析构）<br/>rhs 离开作用域自动释放旧资源"]
```

以 `a = b`（`a` 原值 `old`，`b` 值 `new`）手推四个时刻：

| 时刻 | `a` | `b` | `rhs` |
| --- | --- | --- | --- |
| 传参前 | `old` | `new` | 尚未构造 |
| 按值参数构造完 | `old` | `new` | `new` |
| `swap(*this, rhs)` 后 | `new` | `new` | `old` |
| 赋值语句结束 | `new` | `new` | 已销毁 |

**高频追问：为什么 `operator=(Doc tmp) noexcept` 标了 `noexcept`，拷贝失败时外层 `catch` 依然能接住异常？**

因为 `bad` 是左值，拷贝构造形参 `tmp` 发生在**调用方传参阶段**，此时还没进入 `noexcept` 函数体！只有 `swap` 内部抛异常逃出 `noexcept` 边界，才会调用 `std::terminate`。

```cpp
#include <iostream>  // std::cout
#include <stdexcept> // std::runtime_error 模拟拷贝失败
#include <string>    // std::string
#include <utility>   // std::move

struct Doc {
    std::string text;
    explicit Doc(std::string s) : text(std::move(s)) {}

    // 模拟文本为 "!" 时深拷贝失败抛异常
    Doc(const Doc& x) : text(x.text) {
        if (text == "!") throw std::runtime_error("copy failed");
    }
    Doc(Doc&&) noexcept = default;

    // 隐藏友元 swap：只交换底层句柄，承诺不抛异常
    friend void swap(Doc& a, Doc& b) noexcept { a.text.swap(b.text); }

    // 准备阶段在进函数体前完成；函数体内只做 noexcept 提交
    Doc& operator=(Doc tmp) noexcept {
        swap(*this, tmp);
        return *this;
    }
};

int main() {
    Doc a("old"), bad("!"), b("new");
    try {
        a = bad; // 构造 tmp 时抛异常，尚未进入 noexcept 函数体
    } catch (const std::runtime_error& e) {
        std::cout << "caught: " << e.what() << " | a=" << a.text << '\n'; // old 完好无损
    }
    a = a; // 自赋值同样安全（先复制出副本再交换）
    a = b; // 正常提交为 new
    std::cout << "final a=" << a.text << '\n';
    return 0;
}
```

---

## 五、补充专题（P001 P048 P079 P081）

### P001

> [!note]- 可选补充（P001）：自动对象在 `main` 返回时的逆序析构
> 正常 `return 0;` 会先确定返回值，再按构造逆序销毁局部自动对象（直接调 `std::exit()` 则不会销毁当前栈帧自动对象）。
>
> ```cpp
> #include <iostream>
> struct Trace { char id; ~Trace() noexcept { std::cout << id; } };
> int main() {
>     Trace a{'A'};
>     { Trace b{'B'}; } // 先输出 B
>     return 0;         // 后输出 A
> }
> ```

### P048

> [!note]- 可选补充（P048）：零法则 `Doc` 自动获得独立拷贝与高效移动
> ```cpp
> #include <cassert>
> #include <string>
> #include <utility>
>
> struct Doc { std::string body; }; // 零自定义特殊成员
>
> int main() {
>     Doc a{"old"};
>     Doc b = a;              // 独立深拷贝
>     b.body += "!";
>     Doc c = std::move(b);   // 自动合成 noexcept 移动（不假定移后 b 必空）
>     assert(a.body == "old" && c.body == "old!");
> }
> ```

### P079

> [!note]- 可选补充（P079）：完全不可拷贝不可移动对象怎么放进 `std::vector`？
> 若类登记了自己的 `this` 地址而禁用拷贝与移动，可用 `std::unique_ptr<Anchor>` 包装：容器扩容搬迁的是外层指针包装器，堆上的 `Anchor` 本体地址始终不变。
>
> ```cpp
> #include <cassert>
> #include <memory>
> #include <type_traits>
>
> struct Anchor {
>     Anchor() = default;
>     Anchor(const Anchor&) = delete;
>     Anchor& operator=(const Anchor&) = delete;
>     Anchor(Anchor&&) = delete;
>     Anchor& operator=(Anchor&&) = delete;
> };
>
> int main() {
>     static_assert(!std::is_move_constructible_v<Anchor>);
>     auto p = std::make_unique<Anchor>();
>     auto* raw = p.get();
>     auto q = std::move(p);
>     assert(q.get() == raw); // 移交拥有权后对象地址未变
> }
> ```

### P081

> [!note]- 可选补充（P081）：按值参数 Copy-and-Swap 的多字段遗漏风险
> 使用 Copy-and-Swap 时，`swap` 必须交换**全部**成员变量（漏掉哪怕一个版本号字段 `version_` 都会造成内容与版本错配），并逐一确认每个成员的 `swap` 都不抛异常。

---

## 六、记忆锚点速记卡

- **等号判别**：新对象诞生 = 构造；已存在对象 = 赋值。
- **三五零**：业务首选**零法则**（全用标准库 RAII 成员，绝不写空析构）；底层资源管**五法则**。
- **两条铁律**：写了析构 → **杀死隐式移动**（`std::move` 退化拷贝）；写了移动 → **删除隐式拷贝**。
- **赋值四步 / 替代**：判自赋值 → 申请新资源 → 释放旧资源 → `return *this;`；或直接 **Copy-and-Swap**（禁同时重载 `const T&` 版）。
- **参考**：[class.copy.ctor](https://github.com/cplusplus/draft/blob/n4861/source/classes.tex#L1471)

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 深拷贝与浅拷贝的区别？裸指针类默认浅拷贝会引发什么灾难？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 浅拷贝只按成员逐字节复制（两个对象存了同一个堆地址）；深拷贝重新申请独立内存并复制内容。含裸指针且在析构里 `delete` 的类走浅拷贝，会导致两个对象析构时 **Double Free** 或运行期数据互踩；在析构中置 `nullptr` 救不了另一个副本。

### 2. [基础必答] 解释三法则、五法则、零法则。
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 三法则（C++98）：自定义析构、拷贝构造、拷贝赋值之一时通常三者都要自定义。五法则（C++11）：再加移动构造与移动赋值。零法则（现代首选）：业务类一个都不写，全交给 `string` `vector` `unique_ptr` 等 RAII 成员自动托管。

### 3. [机制追问] 为什么顺手写个空析构 `~Foo() {}` 会带来隐蔽的性能退化？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 按 C++11 规则，只要用户声明了析构函数（含 `= default`），编译器就**不再自动生成移动构造和移动赋值**。此时 `std::move(foo)` 不会报错，而是因右值可绑定 `const Foo&` **静默退化成深拷贝**。

### 4. [基础必答] 为什么拷贝构造函数参数必须是引用？`Foo b = a;` 调的是哪个函数？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 参数若按值传递会为了传入实参再次触发拷贝构造，造成无限递归（编译报错）。`Foo b = a;` 因为 `b` 是正在创建的新对象，调用的是**拷贝构造函数**，而不是拷贝赋值运算符。

### 5. [机制追问] 手写拷贝赋值为什么要防自赋值？Copy-and-Swap 有何优势与禁区？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不判 `if (this == &other)` 时，若先 `delete[]` 再拷贝会读到刚释放的自身内存。Copy-and-Swap 用按值参数 `T& operator=(T rhs) noexcept` 先构造副本再 `noexcept` `swap`，天然防自赋值并获强异常安全。**禁区**：不能同时再定义 `operator=(const T&)`（二义性），且 `swap` 必须交换全部成员。

### 6. [易混辨析] 不可拷贝也不可移动的对象还能存入 `std::vector` 吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不能直接按值存入，但可包装进 `std::unique_ptr<T>` 后存入 `std::vector<std::unique_ptr<T>>`。容器扩容只移动外层指针包装器，堆上的目标对象地址始终保持不变。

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

- [ ] 能脱口而出 Howard Hinnant 两条核心规则（写析构杀移动、写移动删拷贝）。
- [ ] 能默写 Copy-and-Swap 与 `std::exchange` 移动构造模板，并解释强异常安全原理。
- [ ] 牢记业务类遵循零法则，绝不随便手写空析构函数。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-16_class封装类不变量初始化列表与explicit]]
- **下一课**　[[CPP-15_RAII资源获取即初始化与异常栈展开]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

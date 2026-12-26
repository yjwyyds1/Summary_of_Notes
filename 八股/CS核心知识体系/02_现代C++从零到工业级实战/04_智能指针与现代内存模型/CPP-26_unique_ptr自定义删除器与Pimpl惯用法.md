---
id: CPP-26
title: unique_ptr、自定义删除器与 Pimpl 惯用法
aliases:
  - CPP-26
  - unique_ptr
  - 自定义删除器
  - Pimpl
  - 编译防火墙
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《Effective Modern C++》Item 18, 21, 22"
  - "《C++ Core Guidelines》R.20, R.21, I.27"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
  - "[[CPP-24_new_delete_placement_new与malloc区别]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - smart-pointer
  - unique-ptr
  - pimpl
  - ebo
  - interview-high-freq
---

# CPP-26：`std::unique_ptr`、自定义删除器与 Pimpl 惯用法

> [!abstract] 本课定位
> - **核心目标**：掌握三大智能指针分工、`std::unique_ptr` 独占语义与零开销原理、`.get()` `.reset()` `.release()` 边界、自定义删除器（8B vs 16B）与数组偏特化、手写简版 `UniquePtr` 的核心骨架，以及用 `unique_ptr<Impl>` 实现 Pimpl 编译防火墙时的头文件析构铁律。
> - **先修**：[[CPP-15_RAII资源获取即初始化与异常栈展开]] · [[CPP-18_左右值分类移动构造与std_move真相]] · [[CPP-24_new_delete_placement_new与malloc区别]]。
> - **本课暂不展开**：`shared_ptr` 控制块与循环引用（分别见下两课 `CPP-27` `CPP-28`）。
> - **上一课**：[[CPP-25_内存对齐alignas结构体填充与伪共享]] ｜ **下一课**：[[CPP-27_shared_ptr控制块解剖与线程安全边界]]

---

## 一、先建立全局视图：三大智能指针怎么选？

在现代 C++ 中，裸指针 `T*` 只应表达**“临时借用，不负责销毁”**。需要表达自动释放所有权时，按以下规则选型：

| 对比维度 | `std::unique_ptr` | `std::shared_ptr` | `std::weak_ptr` |
| :--- | :--- | :--- | :--- |
| 所有权语义 | 唯一独占 | 多方共享强所有权 | 弱观察，不延长寿命 |
| 拷贝 移动 | 禁拷贝，可移动（移后必空） | 可拷贝，可移动 | 可拷贝，可移动 |
| 直接 `*` `->` | 支持（非空时） | 支持（非空时） | 不支持，须先 `lock()` |
| 常见体积（64 位） | 8B（默认删除器） | 16B（双指针） | 16B（双指针） |
| 传参意图 | 按值接管所有权 | 按值参与共享保活 | 仅临时读写优先传 `const T&` |

**默认法则**：90% 需要动态所有权的场景先用 `std::unique_ptr`；确实存在多个独立生命周期共同持有时再升级为 `std::shared_ptr`；打破循环引用或做弱缓存用 `std::weak_ptr`。

---

## 二、`std::unique_ptr` 的核心操作与所有权契约

`std::unique_ptr<T, D>` 定义在 `<memory>`（C++11）。它通过显式删除拷贝构造和拷贝赋值（`= delete`），在编译期杜绝“两个管理者同时 `delete` 同一份内存”。

```mermaid
flowchart TD
    A["make_unique 创建对象"] --> B["p 独占所有权"]
    B --> C["p.get() 借出裸指针（仅观察，不移交责任）"]
    B --> D["auto q = std::move(p)（p 必变 nullptr，q 接管）"]
    D --> E["q.reset() 销毁旧对象并置空（旧借用立即失效）"]
    D --> F["q.release() 交出裸指针且不销毁（调用方须负责释放）"]
```

### 1. 优先用 `std::make_unique`（C++14）创建

```cpp
#include <memory> // std::unique_ptr、std::make_unique

struct Order {
    int qty;
    explicit Order(int q) : qty(q) {}
};

// 推荐（C++14+）：把内存申请和所有权接管合成一步，无异常安全空档
auto p = std::make_unique<Order>(5);

// 仅在 C++11 无 make_unique 或需要自定义删除器时才显式写 new：
// std::unique_ptr<Order> p11(new Order(5));
```

- **为什么 C++17 前特别强调 `make_unique`？**
  考虑 `f(std::unique_ptr<A>(new A()), g());`。在 C++17 之前，编译器允许先执行 `new A()`，再执行可能抛异常的 `g()`，最后才构造 `unique_ptr`，一旦 `g()` 抛异常，`A` 就泄漏了。C++17 收紧了函数实参求值规则，但 `make_unique` 依然更简洁安全，避免在业务代码里手写裸 `new`。
- **`make_unique` 的两个局限**：不支持自定义删除器；不能直接调用 `private` 或 `protected` 构造函数。

### 2. `.get()` `.reset()` `.release()` 易混辨析

| 成员函数 | 原对象状态 | 是否触发删除器 | 调用方责任 |
| :--- | :--- | :--- | :--- |
| `.get()` | 不变 | 否 | 只读借用，绝不二次 `delete` 或另建智能指针 |
| `.reset(ptr)` | 改管 `ptr`（无参置空） | **是**（清理旧目标） | 严禁传 `p.get()` 给自己（自重置双重释放） |
| `.release()` | 置空 | **否** | 立刻交给新拥有者或手动释放，否则泄漏 |

**错对同框（常见致命误用）：**

```cpp
auto p = std::make_unique<Order>(5);

// ❌ 致命错误 1：把自身管理的地址传回 reset() -> 析构旧目标后留下悬空地址，退出时二次释放！
// p.reset(p.get());

// ❌ 致命错误 2：忽略 release() 返回值 -> 没人释放，永久内存泄漏！
// p.release();

// ✅ 正确：仅转移所有权给新管理者
auto q = std::move(p); // 标准保证移后 p == nullptr
```

### 3. 从函数参数签名一眼读懂意图

- **`void observe(const Order& o)`**：只观察，不关心调用方用栈对象还是哪种智能指针。
- **`void consume(std::unique_ptr<Order> o)`**：接管唯一所有权，调用方必须 `std::move` 或传临时值。
- **`void replace(std::unique_ptr<Order>& o)`**：可能重置或替换调用方的拥有者。
- **避免 `void f(const std::unique_ptr<Order>& o)`**：除非函数真的要依赖 `unique_ptr` 本身的性质；否则只限死了调用方不能传栈对象，而且它也**不阻止修改 `*o`**。

---

## 三、自定义删除器：8 字节零开销 vs 16 字节膨胀

`std::unique_ptr<T, Deleter>` 的默认删除器是 `std::default_delete<T>`（调 `delete`）。管理 C 资源（如 `FILE*` `malloc` 句柄）时，需要自定义删除器。

**关键机理：`Deleter` 是 `unique_ptr` 类型签名的一部分！**

- **无状态仿函数或无捕获 Lambda**：借助空基类优化（EBO）或 C++20 `[[no_unique_address]]` 不占额外字节，`sizeof` 与裸指针完全一致（64 位下 **8B**）。
- **函数指针（`decltype(&fn)`）**：必须在对象内部多存一个函数地址，体积翻倍（64 位下 **16B**），且构造时必须显式传入函数指针。

```cpp
#include <cstdio>   // std::FILE、std::fclose
#include <iostream> // std::cout
#include <memory>   // std::unique_ptr

// 无状态仿函数删除器：0 字节成员，编译期内联调用
struct FileCloser {
    void operator()(std::FILE* fp) const noexcept {
        if (fp) std::fclose(fp);
    }
};

// 包装 C 函数 fclose 为带状态/函数指针的删除器对照
void close_int(int* p) noexcept { delete p; }

struct IntDeleter {
    void operator()(int* p) const noexcept { delete p; }
};

int main() {
    using FunctorPtr = std::unique_ptr<int, IntDeleter>;          // 8B（EBO 零开销）
    using FuncPtrPtr = std::unique_ptr<int, decltype(&close_int)>;// 16B（多存一个函数指针）

    std::cout << "raw ptr    = " << sizeof(int*) << "B\n";
    std::cout << "FunctorPtr = " << sizeof(FunctorPtr) << "B\n";
    std::cout << "FuncPtrPtr = " << sizeof(FuncPtrPtr) << "B\n";

    FunctorPtr a(new int(1));                  // 无需额外传删除器实例
    FuncPtrPtr b(new int(2), &close_int);      // 必须显式传入函数地址

    // C 文件句柄零开销托管示例：
    std::unique_ptr<std::FILE, FileCloser> log_fp(nullptr);
    return 0;
}
```

**与 `shared_ptr` 删除器对比**：`unique_ptr<int, DeleterA>` 与 `unique_ptr<int, DeleterB>` 是**两个不同类型**，不能放进同一个 `std::vector`；而 `shared_ptr<int>` 通过控制块做类型擦除，不同删除器仍是同一类型（详见 `CPP-27`）。

### 数组偏特化：`unique_ptr<T[]>`

不要把 `new int[10]` 交给 `std::unique_ptr<int>`（会调标量 `delete` 引发 UB）。应使用数组特化版本 `std::unique_ptr<int[]>`（提供 `operator[]`，禁用 `*` 与 `->`，默认调用 `delete[]`），通过 `std::make_unique<int[]>(10)`（C++14）创建。不过现代 C++ 中动态数组绝大多数场景更推荐直接用 `std::vector<int>`。

---

## 四、手写简版 `UniquePtr<T>` 抓牢核心骨架

面试常考“手写一个简易 `unique_ptr`”。抓住下面 4 点就稳拿核心分：禁拷贝、允许移动且置空源、防自移动赋值、析构清理资源。

```cpp
#include <utility> // std::exchange（C++14：赋新值并返回旧值）

template <typename T>
class SimpleUniquePtr {
    T* ptr_ = nullptr; // 唯一管理的原始对象指针，空值表示不持有资源

public:
    explicit SimpleUniquePtr(T* p = nullptr) noexcept : ptr_(p) {}

    // 析构：delete nullptr 在 C++ 中安全无操作，无需额外判空
    ~SimpleUniquePtr() noexcept { delete ptr_; }

    // 1. 禁止拷贝：杜绝双重释放
    SimpleUniquePtr(const SimpleUniquePtr&) = delete;
    SimpleUniquePtr& operator=(const SimpleUniquePtr&) = delete;

    // 2. 移动构造：接管源指针并立刻把源置空
    SimpleUniquePtr(SimpleUniquePtr&& other) noexcept
        : ptr_(std::exchange(other.ptr_, nullptr)) {}

    // 3. 移动赋值：先判自赋值，再释放旧资源并接管新资源
    SimpleUniquePtr& operator=(SimpleUniquePtr&& other) noexcept {
        if (this != &other) {
            delete ptr_;
            ptr_ = std::exchange(other.ptr_, nullptr);
        }
        return *this;
    }

    T* get() const noexcept { return ptr_; }
    T* release() noexcept { return std::exchange(ptr_, nullptr); }
    void reset(T* p = nullptr) noexcept {
        T* old = std::exchange(ptr_, p);
        delete old; // 先更新成员再释放旧对象，防析构回调重入看到悬空指针
    }
    T& operator*() const noexcept { return *ptr_; }
    T* operator->() const noexcept { return ptr_; }
    explicit operator bool() const noexcept { return ptr_ != nullptr; }
};
```

> [!note] 教学简化说明
> 上述实现省略了自定义删除器（EBO）、数组偏特化 `T[]`、派生类指针到基类指针的转换构造与 `swap`。生产环境一律使用标准库 `std::unique_ptr`。

---

## 五、Pimpl 惯用法（编译防火墙）与析构定义铁律

Pimpl（Pointer to Implementation）把类的全部私有成员和重型头文件依赖（如 `<string>` 第三方库头）移入 `.cpp` 中定义的 `Impl` 结构体，对外头文件只放前向声明 `struct Impl;` 和 `std::unique_ptr<Impl> pimpl_;`。

### 三文件标准结构

**1. `widget.hpp`（对外头文件，故意不含 `<string>`）**

```cpp
#pragma once
#include <memory> // std::unique_ptr

class Widget {
    struct Impl;                 // 前向声明：此时是不完整类型
    std::unique_ptr<Impl> pimpl_;

public:
    explicit Widget(const char* name);
    ~Widget();                              // 铁律：只声明，绝不在此写 = default！
    Widget(Widget&&) noexcept;              // 用户声明了析构会抑制默认移动，需显式声明
    Widget& operator=(Widget&&) noexcept;
    void greet() const;
};
```

**2. `widget.cpp`（实现文件，完整定义 `Impl` 后再落盘特殊成员）**

```cpp
#include "widget.hpp"
#include <iostream> // std::cout
#include <string>   // std::string（重型依赖被隔绝在 .cpp 中）

struct Widget::Impl {
    std::string name;
    explicit Impl(const char* n) : name(n) {}
};

Widget::Widget(const char* name) : pimpl_(std::make_unique<Impl>(name)) {}
Widget::~Widget() = default;                    // 此时 Impl 定义已完整，编译通过！
Widget::Widget(Widget&&) noexcept = default;
Widget& Widget::operator=(Widget&&) noexcept = default;

void Widget::greet() const {
    if (pimpl_) std::cout << "Hello " << pimpl_->name << '\n';
}
```

### 为什么把 `~Widget() = default;` 写在头文件会报错？

因为头文件中 `struct Impl;` 是**不完整类型**。如果让编译器在头文件里内联生成析构函数，`std::default_delete<Impl>` 会对 `Impl` 执行 `sizeof(Impl)` 静态检查，编译调用方 `client.cpp` 时直接报错：`invalid application of 'sizeof' to incomplete type 'Widget::Impl'`。

- 拆成独立 `.cpp` 分步编译（`g++ -std=c++20 -c client.cpp -o client.o` 与 `-c widget.cpp -o widget.o` 再链接）后，只要不改 `widget.hpp`，修改 `Impl` 私有字段时**调用方无需重新编译**。
- **权衡代价**：多一次堆分配、一次指针间接访问，以及失去跨翻译单元内联机会。只用在编译依赖重或需要稳定 ABI 的边界类上。

---

## 六、扩展案例与易错对照

### P029

> [!note]- 可选补充（P029）：用函数签名区分只读借用与所有权移交
> - `int observe(const int& x)` 接受栈对象或智能指针解引用 `*a`，不改变任何所有权。
> - `std::shared_ptr<int> b = std::move(a);` 允许把 `unique_ptr<int>` 零成本无缝升级为 `shared_ptr<int>`（升级后原 `a` 为空）。

### P032

> [!note]- 可选补充（P032）：带外部状态的自定义删除器寿命要求
> - 若 Lambda 删除器按引用捕获外部计数器 `int freed = 0;`，则 `freed` 的生命周期**必须覆盖所有接管该删除器的 `unique_ptr`**。
> - 移动 `unique_ptr` 会把删除器一并移走，析构或 `reset()` 时删除器仍只执行一次。

### P084

> [!note]- 可选补充（P084）：Pimpl 的 `~Box() = default;` 放置时机
> - 同一个文件里，也必须先写完 `struct Box::Impl { ... };` 的完整定义，**之后**才能写 `Box::~Box() = default;`。

### P091

> [!note]- 可选补充（P091）：C++0x 历史草案与 C++11 C++14 版本分界
> - `std::unique_ptr` 是 **C++11** 引入的（`C++0x` 是 C++11 定稿前的历史代号）。
> - `std::make_unique` 直到 **C++14** 才加入标准库；严格 `-std=c++11` 下只能写 `std::unique_ptr<int>(new int(3))`。

---

## 七、记忆锚点速记卡

- **独占三要点**：禁拷贝可移动（移后必空）；`default_delete` 下 8B 零开销；函数指针删除器膨胀至 16B。
- **三操作口诀**：`get` 只借不丢权，`reset` 杀旧管新防自置，`release` 弃管必接盘。
- **Pimpl 铁律**：头文件只写 `~Widget();`（以及移动声明），`.cpp` 见完整 `Impl` 后再 `= default`。

更多智能指针接口见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]（官方参考：[std::unique_ptr](https://en.cppreference.com/w/cpp/memory/unique_ptr)）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 为什么 `std::unique_ptr` 不能拷贝但可以移动？默认体积多大？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 表达独占所有权，若允许拷贝就会导致两个句柄析构时双重释放。因此它删除拷贝构造/赋值，仅保留移动语义（标准保证移后源对象置为 `nullptr`）。默认删除器 `std::default_delete<T>` 无状态，借助 EBO 或 C++20 `[[no_unique_address]]` 占 0 字节，故体积与裸指针相同（64 位下 8B）。

### 2. [基础必答] `unique_ptr` 的 `.get()` `.reset()` `.release()` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `.get()` 只返回借用裸指针，不改变所有权也不调删除器；`.reset(p)` 先销毁旧目标再接管 `p`（无参置空，严禁 `p.reset(p.get())`）；`.release()` 放弃管理权并置空，**不调用删除器**，返回裸指针由调用方负责释放。

### 3. [基础必答] 为什么优先使用 `std::make_unique`（C++14）而非 `unique_ptr<T>(new T)`？有何局限？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 更简洁（不重复写类型名，杜绝业务代码裸 `new`），且将分配与封装合成一步，避免 C++17 前复杂实参求值交错引发的异常泄漏。局限是不支持自定义删除器、不能直接访问非公有构造函数，且 C++11 标准库中不存在。

### 4. [易混辨析] 自定义删除器对 `unique_ptr` 的类型和大小有什么影响？与 `shared_ptr` 有何不同？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `unique_ptr` 的删除器类型属于模板参数一部分（编译期绑定），无状态仿函数 8B、函数指针 16B，不同删除器得到不同类型。`shared_ptr` 的删除器只传给构造函数并类型擦除进控制块，不改变 `shared_ptr<T>` 类型也不增大指针本体体积，但多一次控制块存储成本。

### 5. [高频实战] 用 `unique_ptr` 实现 Pimpl 时，为什么析构函数必须在 `.cpp` 中写 `= default`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 头文件里 `struct Impl;` 是不完整类型。若在头文件写 `~Widget() = default;`，编译器生成析构时实例化 `std::default_delete<Impl>`，其 `sizeof(Impl)` 静态检查会直接报错。必须在能看见完整 `Impl` 定义的 `.cpp` 中定义析构（并显式声明与定义移动操作，避免用户声明析构抑制默认移动）。

### 6. [易混辨析] 能用 `std::unique_ptr<int>` 托管 `new int[10]` 吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不能。标量版析构调用 `delete`，与 `new[]` 错配属于 UB。应改用数组偏特化 `std::unique_ptr<int[]>`（`std::make_unique<int[]>(10)`），它提供 `operator[]` 并调 `delete[]`。但多数场景更推荐直接用 `std::vector<int>`。

### 7. [设计理解] 函数形参接 `const T&`、`unique_ptr<T>` 和 `unique_ptr<T>&` 分别代表什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `const T&` 代表只借用观察（兼容栈对象与任意所有权）；按值 `unique_ptr<T>` 代表接管唯一所有权；`unique_ptr<T>&` 代表可能替换或重置调用方的拥有者。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |
| Q7 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-25_内存对齐alignas结构体填充与伪共享]]
- **下一课**　[[CPP-27_shared_ptr控制块解剖与线程安全边界]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

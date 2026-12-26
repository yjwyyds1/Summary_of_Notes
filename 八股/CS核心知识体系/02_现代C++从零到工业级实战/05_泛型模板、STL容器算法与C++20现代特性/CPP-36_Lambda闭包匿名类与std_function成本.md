---
id: CPP-36
title: Lambda 闭包匿名类与 std::function 成本
aliases:
  - CPP-36
  - Lambda闭包
  - 匿名类
  - std::function
  - 类型擦除
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "Effective Modern C++ Item 31, Item 32, Item 34"
  - "C++20 - The Complete Guide Ch.12"
  - "ISO/IEC 14882:2020 (C++20) [expr.prim.lambda]"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-16_class封装类不变量初始化列表与explicit]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
  - "[[CPP-35_STL三大容器内存布局与迭代器失效全表]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - lambda
  - closure
  - std-function
  - type-erasure
---

# CPP-36：Lambda 闭包匿名类与 `std::function` 成本

> [!abstract] 本课定位
> - **核心目标**：看穿 Lambda 表达式背后的匿名闭包类、`mutable` 真实作用、捕获时机与悬空陷阱（尤其是成员函数 `[=]` 暗捕 `this`）、C++14 初始化捕获移动独占资源、无捕获 Lambda 转函数指针，以及 `std::function` 的类型擦除机制、SOO 缓冲区与性能取舍。
> - **先修**：[[CPP-11_四大存储期与vector扩容引用失效]] · [[CPP-16_class封装类不变量初始化列表与explicit]] · [[CPP-18_左右值分类移动构造与std_move真相]] · [[CPP-30_类模板特化偏特化与非类型模板参数]] · [[CPP-35_STL三大容器内存布局与迭代器失效全表]]
> - **版本说明**：基础 Lambda 与 `std::function` 为 C++11；初始化捕获为 C++14；`[*this]` 按值拷贝当前对象为 C++17；显式模板参数 Lambda `[]<typename T>`、无捕获默认构造及 `[=]` 隐式捕 `this` 弃用为 **C++20**；`std::move_only_function` 为 C++23。
> - **上一课**：[[CPP-35_STL三大容器内存布局与迭代器失效全表]] ｜ **下一课**：[[CPP-37_现代错误处理异常安全optional与variant]]

---

## 一、Lambda 的底层本质：编译器生成的匿名类

写下一个 Lambda 表达式时，编译器并没有施展什么魔法，只是在后台默默生成了一个**独一无二的匿名结构体（闭包类）**，并创建它的一个对象：

- **捕获列表 `[...]`**：变成匿名类的数据成员（值捕获存副本，引用捕获存引用/指针）。
- **形参列表 `(...)` 与函数体 `{...}`**：变成重载的 `operator()`，**默认带 `const`**（所以按值捕获的成员默认只读）。
- **`mutable` 关键字**：只是剥掉 `operator()` 上的 `const`，允许修改闭包**自己的副本**，绝不会改回外部原变量。
- **体积印证**：无捕获 Lambda 是空类，`sizeof` 通常为 `1B`（占位字节）；按值捕获两个 `int` 的 Lambda，`sizeof` 为 `8B`。

```cpp
// 你写的 Lambda：
int limit = 10;
auto rule = [limit](int p) { return p >= limit; };

// 概念上等价于编译器生成的匿名类：
struct __LambdaUniqueType {
    int limit; // 按值捕获：在创建闭包那一刻就冻结了当时的值 10
    bool operator()(int p) const { // 默认 const，除非加 mutable
        return p >= limit;
    }
};
auto rule_equiv = __LambdaUniqueType{limit};
```

**关键结论**：即使两个 Lambda 写法一字不差，编译器也会给它们分配**两个互不相同的类型**，所以通常用 `auto` 接收。

---

## 二、捕获发生时刻、生命周期与 `mutable`

```mermaid
flowchart TD
    A["创建闭包（此刻完成捕获初始化）"] --> B{"按值还是按引用捕获?"}
    B -- "按值 [limit]" --> C["立刻复制当前值到闭包成员"]
    C --> D["外部修改 limit 不影响快照；可安全返回"]
    B -- "按引用 [&limit]" --> E["只存指向外部变量的引用/指针"]
    E --> F["外部修改 limit 实时可见；离开作用域立刻悬空"]
```

### P020

对比 `mutable` 值捕获副本与引用捕获的隔离边界：

```cpp
#include <cassert>  // assert（仅供示意，以下输出以注释为准）
#include <iostream> // std::cout

int main() {
    int n = 1;
    // copy 在创建时刻拷贝了 n = 1；mutable 允许每次调用自增它“自己内部”的那份副本
    auto copy = [n]() mutable { return ++n; };
    // ref 只保存对外部 n 的引用
    auto ref  = [&n] { return n; };

    n = 2; // 只改外部 n，不影响 copy 里的副本 1
    // copy() 第 1 次返回 2（内部副本从 1 变 2），第 2 次返回 3；ref() 读到外部最新的 2
    std::cout << copy() << ' ' << copy() << ' ' << ref() << '\n'; // 输出：2 3 2
}
```

> [!note]- 可选补充（P020）：如果在第一次调用前复制了 `copy` 会怎样？
> `auto copy2 = copy;` 会把内部成员 `n=1` 也独立复制一份。`copy()` 与 `copy2()` 各自第一次调用都会返回 `2`，互不影响。想要共享计数，必须显式共享寿命足够的状态（例如 `std::shared_ptr<int>`）。

### 捕获方式与悬空风险速查

| 捕获写法 | 闭包里存了什么 | 最大风险 |
| --- | --- | --- |
| `[x]` | `x` 在创建时刻的值拷贝 | 若 `x` 是指针/视图，仅复制了地址，底层仍可能悬空 |
| `[&x]` | 指向原 `x` 的引用 | 函数返回或异步执行时 `x` 已销毁（悬空 UB） |
| `[=]`（成员函数内） | **只暗捕了 `this` 指针**（C++20 已弃用） | 误以为复制了成员变量，对象销毁后解引用 UB |
| `[*this]`（C++17） | 整个 `*this` 对象的拷贝 | 若成员里还有引用/裸指针，仍要查底层寿命 |
| `[p = std::move(u)]`（C++14） | 移入闭包的独占对象 | 闭包变成**仅可移动、不可拷贝** |

> [!warning] 最高频异步回调大坑：成员函数里的 `[=]`
> 在类的成员函数里写 `[=] { return member_; }`，**并没有按值复制 `member_`**！C++11/17 中它只是偷偷捕获了 `this` 指针，异步回调执行时若当前对象已析构就是严重的 Use-After-Free。正确写法是显式捕获值拷贝 `[val = member_]`、C++17 的 `[=, *this]`，或在需要延长对象寿命时配合 `shared_from_this()`。

---

## 三、现代 Lambda 三大进阶能力（C++14 到 C++20）

### P087

### 1. 初始化捕获（C++14）：把 `unique_ptr` 移入闭包

```cpp
#include <iostream>    // std::cout
#include <memory>      // std::unique_ptr std::make_unique
#include <type_traits> // std::is_copy_constructible_v
#include <utility>     // std::move

int main() {
    auto p = std::make_unique<int>(42);
    // C++14 初始化捕获：闭包成员 q 通过 std::move(p) 接管独占所有权
    auto f = [q = std::move(p)] { return *q; };

    // 源指针 p 已置空；闭包 f 因含 unique_ptr 而变成只可移动、不可复制
    static_assert(!std::is_copy_constructible_v<decltype(f)>);
    std::cout << "p is null? " << (p == nullptr) << " f()=" << f() << '\n'; // 1 42
}
```

> [!note]- 可选补充（P087）：移动闭包之后还能调用原闭包吗？
> 执行 `auto f2 = std::move(f);` 后，只能调用 `f2()`。原闭包 `f` 仍可安全析构，但内部 `q` 已为空，再次调用 `f()` 会解引用空指针崩溃。

### 2. 无捕获 Lambda 隐式转 C 函数指针

只要捕获列表 `[]` 为空（哪怕捕了 `[this]` 也不行），编译器就会额外合成一个静态跳板函数，允许它隐式转为匹配的裸函数指针：

```cpp
auto add_100 = [](int x) { return x + 100; };
int (*fp)(int) = add_100; // 合法！对接 C 回调 API 必备
// C++20 起还允许无捕获 Lambda 默认构造：decltype(add_100) copy{};
```

### 3. 显式模板参数 Lambda（C++20）

解决 C++14 泛型 Lambda `[](const auto& v)` 难以直接提取容器元素类型 `T` 的痛点：

```cpp
#include <vector> // std::vector

auto vec_head = []<typename T>(const std::vector<T>& v) -> T {
    return v.empty() ? T{} : v.front();
};
```

---

## 四、`std::function` 类型擦除原理与三重性能税

### 1. 为什么需要 `std::function`？

定义在 `<functional>`（C++11）。每个 Lambda 类型都不同，如果你要在一个 `std::vector` 里同时存普通函数指针、仿函数和带捕获的 Lambda，或者跨头文件 ABI 边界存储回调，就需要 `std::function<R(Args...)>` 做**类型擦除（Type Erasure）**：对外统一成同一个签名类型，对内隐藏真实闭包类型（通常靠抽象基类指针或函数指针表转发调用）。

### 2. 它的三重成本与限制

1. **间接调用阻断内联**：每次调用要经过函数指针/虚表跳转，热点循环里往往无法像模板参数那样完全内联。
2. **超 SOO 触发堆分配**：主流实现内部带小对象优化缓冲区（SOO，常见 16~32 字节，依赖实现不作标准保证）。小捕获直接就地存放（0 次堆分配），大捕获挤爆缓冲区后被迫调用 `operator new` 堆分配。
3. **空状态检查与异常**：空 `std::function` 被调用时会抛出 `std::bad_function_call` 异常。

**两大硬限制（面试必答）**：
- **不会延长引用捕获对象的寿命**：把 `[&local_var]` 装进 `std::function` 只是托管了闭包外壳，外部变量销毁后依然悬空！
- **C++11 到 C++20 要求目标必须可拷贝**：捕获了 `std::unique_ptr` 的只移动闭包**无法装进 `std::function`**（编译报错）。如需存只移动回调，C++20 及之前可改用模板参数、`std::shared_ptr` 包装或自定义包装器；**C++23** 才正式引入 `std::move_only_function`（`<functional>`）。

### 3. 三种回调载体怎么选？

| 载体 | 能否带捕获 | 性能与分配 | 典型场景 |
| --- | --- | --- | --- |
| 函数指针 `R(*)(Args...)` | 否 | 极轻，无堆分配 | 对接 C API、无状态回调 |
| 模板参数 `template <class F>` | 是（含只移动） | 最快，可完全内联 | `sort` `find_if` 当场执行的算法回调 |
| `std::function<R(Args...)>` | 是（需可拷贝） | 间接调用，大捕获堆分配 | 异构回调容器、事件总线、任务队列 |

---

## 五、结合 STL 算法写可复用回调（含 C++20 `std::invocable` 约束）

```cpp
#include <algorithm>  // std::find_if std::remove_if std::sort
#include <concepts>   // std::invocable（C++20，C++17 用 std::is_invocable_v）
#include <functional> // std::function
#include <iostream>   // std::cout
#include <vector>     // std::vector

struct Job { int id; int score; };

// 零开销模板回调：用 C++20 std::invocable<int> 约束，支持只移动闭包且易内联
template <std::invocable<int> Fn>
int apply_twice(int x, Fn&& fn) {
    return fn(fn(x));
}

int main() {
    std::vector<Job> jobs{{11, 5}, {12, -1}, {13, 5}, {14, 2}};

    // 1. 过滤负分（C++17 remove_if + erase 两步走）
    auto cut = std::remove_if(jobs.begin(), jobs.end(),
                              [](const Job& j) { return j.score < 0; });
    jobs.erase(cut, jobs.end());

    // 2. 分数降序、同分编号升序（满足严格弱序：禁写 <= >=）
    std::sort(jobs.begin(), jobs.end(), [](const Job& a, const Job& b) {
        if (a.score != b.score) return a.score > b.score;
        return a.id < b.id;
    });
    // 顺序：11(5) 13(5) 14(2)

    // 3. 工厂返回的闭包若需要“冻结阈值”，必须按值捕获
    int limit = 10;
    std::function<bool(int)> fixed = [limit](int p) { return p >= limit; };
    limit = 20;

    std::cout << "top=" << jobs.front().id
              << " fixed(15)=" << fixed(15)
              << " apply=" << apply_twice(3, [](int x) { return x + 2; }) << '\n'; // 11 1 7
}
```

---

## 六、笔试读代码找 Bug：错对同框

```cpp
// Wrong 1: 工厂函数返回引用捕获局部变量（返回瞬间悬空 UB！）
std::function<bool(int)> make_rule_bad(int limit) {
    return [&limit](int p) { return p >= limit; }; // 错！形参 limit 离开函数就销毁
}
// Fix 1: 改为 [limit] 按值捕获

// Wrong 2: 把捕获了 unique_ptr 的闭包塞进 C++17/20 std::function
auto up = std::make_unique<int>(7);
// std::function<int()> fn = [p = std::move(up)] { return *p; }; // 编译报错！目标不可拷贝

// Wrong 3: 有捕获的 Lambda 试图转裸函数指针
int bias = 5;
// int (*fp)(int) = [bias](int x) { return x + bias; }; // 编译报错！有状态不能转 C 函数指针

// Wrong 4: 以为 mutable 会修改外部原变量
int count = 0;
auto inc = [count]() mutable { return ++count; };
inc();
// 此时外部 count 依然是 0，不是 1！
```

---

## 七、记忆锚点速记卡

- **匿名类心智**：捕获是成员、`()` 是 `operator()` 默认 `const`、`mutable` 只剥 `const` 不改外部。
- **悬空三防线**：返回/异步禁 `[&local]`；成员函数禁 `[=]` 暗捕 `this`（C++17 用 `[*this]` 或显式 `[v = member_]`）；`std::function` 不给引用续命。
- **选择铁律**：当场用模板（零开销支持只移动）；要存储异构回调选 `std::function`（注意超 SOO 堆分配和可拷贝要求）；C API 用无捕获转函数指针。
- **版本分界**：`[p = std::move(u)]`（C++14）、`[*this]`（C++17）、`[]<typename T>`（C++20）、`std::move_only_function`（C++23）。

更多 `<functional>` `<algorithm>` 细节见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 本章高频基础八股问答

先合上正文口述核心结论，再展开核对，把薄弱题记进 0–3 分表。

### 1. [基础必答] Lambda 表达式底层是什么？为什么无捕获 Lambda 能转为普通函数指针？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 编译器为每个 Lambda 生成独一无二的匿名闭包类（捕获为成员，调用体为默认 `const` 的 `operator()`）。无捕获 Lambda 不含任何状态成员，标准要求编译器额外提供向匹配函数指针的隐式转换（跳板函数）；只要捕获了任何变量（哪怕 `[this]`），就不能转成裸函数指针。

### 2. [基础必答] `mutable` 关键字的作用是什么？它能让按值捕获的 Lambda 修改外部原变量吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不能。`operator()` 默认是 `const` 成员函数，`mutable` 只是去掉这个 `const`，允许修改闭包对象内部自己的副本成员；外部原变量不受任何影响。

### 3. [易混辨析] 成员函数里的 `[=]` 默认按值捕获，真的把成员变量也复制进闭包了吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 没有。C++11/17 中它只是暗中按值捕获了 **`this` 指针**，并没有复制成员变量；若对象先于异步回调销毁，就会解引用悬空指针 UB。C++20 已弃用 `[=]` 隐式捕 `this`，应显式写 `[v = member_]` 或 C++17 `[=, *this]`（必要时配合 `shared_from_this()`）。

### 4. [基础必答] `std::function` 的底层原理是什么？有哪些性能开销？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 通过**类型擦除**统一封装签名匹配的可调用对象。三重成本：间接调用（通常阻断内联）、捕获对象超过内部小对象优化（SOO）缓冲区时触发堆内存分配、调用前空检查（空调用抛 `std::bad_function_call`）。

### 5. [易混辨析] 把引用捕获的 Lambda 存进 `std::function` 能防止悬空吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不能。`std::function` 只托管闭包对象本身的生命周期，不会给闭包内部引用/指针指向的外部对象续命。外部变量销毁后调用仍属 UB。

### 6. [机制追问] 为什么捕获了 `std::unique_ptr` 的 Lambda 放不进 C++17/20 的 `std::function`？怎么解决？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `std::function` 自身支持拷贝语义，因此在 C++11 到 C++20 要求被包装的目标类型必须**可拷贝构造**。捕获 `unique_ptr` 后闭包仅可移动，会编译失败。解法：改用模板形参、`std::shared_ptr` 包装，或升级到 **C++23** 使用 `std::move_only_function`。

### 7. [工程选型] 模板参数 `F&&`、`std::function` 和函数指针三种回调传参方式怎么选？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 当场执行、追求零开销内联或需支持只移动闭包时选模板参数；需要把多种可调用对象存入同一容器或跨 ABI 边界存储时选 `std::function`；永不带状态且对接 C 接口时选函数指针。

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

- **上一课**　[[CPP-35_STL三大容器内存布局与迭代器失效全表]]
- **下一课**　[[CPP-37_现代错误处理异常安全optional与variant]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

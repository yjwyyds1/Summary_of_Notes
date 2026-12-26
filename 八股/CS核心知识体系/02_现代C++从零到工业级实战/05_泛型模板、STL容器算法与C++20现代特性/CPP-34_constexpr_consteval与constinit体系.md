---
id: CPP-34
title: constexpr、consteval 与 constinit 体系
aliases:
  - CPP-34
  - constexpr
  - consteval
  - constinit
  - 编译期求值
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++20 - The Complete Guide Ch.11"
  - "Effective Modern C++ Item 15"
  - "ISO/IEC 14882:2020 (C++20) [dcl.constexpr], [dcl.constinit], [expr.const]"
prerequisites:
  - "[[CPP-16_class封装类不变量初始化列表与explicit]]"
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
  - "[[CPP-32_变参模板折叠表达式与if_constexpr]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - cpp20
  - constexpr
  - consteval
  - constinit
  - compile-time
---

# CPP-34：`constexpr` `consteval` 与 `constinit` 体系

> [!abstract] 本课定位
> - **核心目标**：彻底分清 `const` `constexpr` `consteval` `constinit` 四个关键字的求值时机、可变性与适用对象，掌握跨文件静态初始化顺序灾难（SIOF）的解法、C++20 `std::is_constant_evaluated()` 与编译期瞬态容器分配，以及如何正确探测标准库特性宏。
> - **先修**：[[CPP-16_class封装类不变量初始化列表与explicit]] · [[CPP-30_类模板特化偏特化与非类型模板参数]] · [[CPP-32_变参模板折叠表达式与if_constexpr]]
> - **版本说明**：`constexpr` 自 C++11 起可用；`consteval` `constinit` `std::is_constant_evaluated()` `<version>` 与编译期 `std::vector` 均为 **C++20** 新增。
> - **上一课**：[[CPP-33_C++20_Concepts与requires编译期约束]] ｜ **下一课**：[[CPP-35_STL三大容器内存布局与迭代器失效全表]]

---

## 一、三个截然不同的问题

假设每条协议记录固定 12 字节，我们会同时遇到三个需求：

1. **既能编译期算，也能运行期算**：批次数量若写死在头文件里，希望在编译期算出总字节数；若来自用户文件，也能直接复用同一个函数。
2. **必须在编译期算完**：校验协议常量是否合法，写错就直接拒绝编译，绝不能退化成运行期计算。
3. **静态期初始化，但运行期仍可修改**：全局请求计数器不能依赖跨 `.cpp` 文件的动态初始化顺序（防 SIOF），但程序启动后还要不断 `++`。

C++20 正是用 `constexpr` `consteval` `constinit` 分别精准回答这三个问题。

```mermaid
flowchart TD
    A["需要约束计算或初始化时机"] --> B{"修饰函数还是变量?"}
    B -- "函数" --> C{"是否禁止运行期调用?"}
    C -- "是（必须编译期）" --> D["consteval（C++20 立即函数）"]
    C -- "否（两栖可用）" --> E["constexpr（C++11 可参与常量求值）"]
    B -- "变量" --> F{"运行期是否需要修改?"}
    F -- "只读且编译期确定" --> G["constexpr（隐含顶层 const）"]
    F -- "静态初始化但运行期可改" --> H["constinit（C++20，不隐含 const）"]
    F -- "仅运行期只读（初值可动态）" --> I["const（不保证编译期常量）"]
```

---

## 二、四个关键字一表理清

| 关键字 | 版本 | 适用位置 | 核心承诺 | 常见误解 |
| --- | --- | --- | --- | --- |
| `const` | C++98 | 变量 成员函数 | 运行期只读 | 初值不一定是编译期常量 |
| `constexpr` | C++11 | 变量 函数 | 变量为编译期常量；函数**可**编译期求值 | 不保证每次函数调用都在编译期 |
| `consteval` | C++20 | 函数 | **强制**每次普通调用在编译期求值 | 不能直接传运行期变量 |
| `constinit` | C++20 | 静态或 `thread_local` 变量 | **强制**常量初始化（消灭 SIOF） | **不隐含 `const`**，不保线程安全 |

### 容易踩的两个细节

- **`constexpr` 修饰指针时是顶层 `const`**：`constexpr int* p = ...;` 等价于 `int* const p`（指针本身不可改，指向的内容仍可改），不是 `const int* p`。
- **整型 `const` 的特例**：由常量表达式初始化的整型 `const`（如 `const int k = 10;`）仍可当数组长度或模板参数；但 `const int n = read_input();` 不行。别仅凭名字带 `const` 下结论。

---

## 三、完整对照模板：三剑客同场协作（C++20）

```cpp
#include <cstddef>  // std::size_t：无符号大小与字节计数类型
#include <cstdint>  // std::uint32_t：定宽 32 位无符号整数
#include <iostream> // std::cout：标准输出
#include <limits>   // std::numeric_limits：获取类型最大值用于防溢出
#include <optional> // std::optional std::nullopt（C++17）

// 1. consteval（C++20 立即函数）：
//    只允许在编译期调用；若传入非法协议宽度，throw 会让常量表达式求值失败，直接阻断编译
consteval std::size_t check_protocol_width(int w) {
    if (w != 12) throw "invalid protocol width";
    return 12;
}

// 2. constexpr 变量：编译期确定结果，且隐含 const（后续不能修改）
constexpr std::size_t kWidth = check_protocol_width(12);

// 3. constexpr 函数（两栖）：
//    - 传常量并在常量上下文使用：编译期算完
//    - 传运行期变量：像普通函数一样执行
//    - 注意：编译期无符号回绕虽然语法合法，业务上仍是灾难，必须先做除法上界检查
constexpr std::optional<std::size_t> calc_bytes(std::size_t count) {
    if (count > std::numeric_limits<std::size_t>::max() / kWidth) {
        return std::nullopt;
    }
    return kWidth * count;
}

// 4. constinit（C++20）：
//    保证在程序静态初始化阶段完成（写入 .data 段，消灭 SIOF 风险），但运行期仍可自增
//    注意：constinit 不提供多线程同步，并发递增仍需 std::atomic 或互斥锁
constinit int g_batches = 0;

// 也支持 thread_local，可消除线程首次访问该变量时的隐式动态初始化检查分支
constinit thread_local int tls_count = 100;

int main() {
    // 放进 static_assert 强制验证编译期求值结果
    static_assert(calc_bytes(3) == 36);

    ++g_batches; // 合法！若误写成 constexpr int g_batches = 0，这里会直接编译报错
    ++tls_count;

    // 传入运行期变量 g_batches 时，同一个 constexpr 函数自动走运行期路径
    auto bytes = calc_bytes(static_cast<std::size_t>(g_batches));
    std::cout << "batches=" << g_batches
              << " bytes=" << bytes.value_or(0)
              << " tls=" << tls_count << '\n'; // 输出：batches=1 bytes=12 tls=101
}
```

### 实用场景：编译期路由哈希与 `switch` 标签

在 C++20 中，可以用 `consteval` 强制把字符串字面量折叠成 `uint32_t` 立即数充当 `case` 标签，运行期则用同算法的 `constexpr` 函数计算动态输入，彻底省去多层 `if-else` 的 `strcmp`：

```cpp
#include <cstdint> // std::uint32_t

consteval std::uint32_t fnv1a_ct(const char* s) {
    std::uint32_t h = 2166136261u;
    while (*s) {
        h ^= static_cast<unsigned char>(*s++);
        h *= 16777619u;
    }
    return h;
}

// 若调用时不小心传入动态字符串 s.c_str() 给 fnv1a_ct，编译器直接报错拦截
```

---

## 四、SIOF（静态初始化顺序灾难）与现代解法

不同 `.cpp` 文件中带有**动态初始化**的全局变量，其初始化先后顺序在 C++ 标准中是**未规定**的。如果 `a.cpp` 里的全局对象构造时读取了 `b.cpp` 尚未初始化的全局对象，就会读到零值或直接崩溃。

**两种现代标准解法**：
1. **编译期初始化**：优先使用 `constexpr`（只读）或 `constinit`（可变，C++20），确保数据在编译链接时就已就绪，不依赖其他 `.cpp` 的执行顺序。
2. **Meyers' Singleton（局部静态变量）**：在函数内写 `Config& get_cfg() { static Config cfg; return cfg; }`。C++11 起标准保证函数内局部静态变量在首次执行到声明处时**线程安全**地初始化一次。

---

## 五、C++20 进阶：`std::is_constant_evaluated()` 与编译期 `std::vector`

### 1. 双栖分流：`std::is_constant_evaluated()`（`<type_traits>`，C++20）

当同一个 `constexpr` 函数在编译期与运行期需要走不同实现（例如运行期走 SIMD 指令，编译期走纯循环）时使用：

```cpp
#include <type_traits> // std::is_constant_evaluated()（C++20）

constexpr int dual_path(int x) noexcept {
    // Wrong: if constexpr (std::is_constant_evaluated())
    //        在 if constexpr 条件里，它永远求值为 true，运行期分支会被彻底裁掉！

    // Right: 必须写普通 if！
    if (std::is_constant_evaluated()) {
        return x * 10 + 1; // 编译期求值走这里
    }
    return x * 10 + 2;     // 运行期调用走这里
}
```

### 2. 编译期瞬态动态分配（Transient Allocation，C++20）

C++17 的 `constexpr` 函数不能在编译期 `new` 或使用 `std::vector` `std::string`。C++20 放开了限制，但有一条红线：**编译期分配的所有内存必须在离开常量求值前全部释放**（不能泄漏到运行期成为全局 `constexpr std::vector`）。

因此经典模式是“编译期用 `std::vector` 计算排序，返回前转存进固定大小的 `std::array`”：

```cpp
#include <array>   // std::array：编译期定长数组，可持久存入只读段
#include <cstddef> // std::size_t
#include <vector>  // C++20 起支持编译期瞬态动态分配

template <std::size_t Count>
consteval std::array<int, Count> make_first_primes() {
    std::vector<int> primes; // 在编译期内存池里动态扩容
    for (int cand = 2; primes.size() < Count; ++cand) {
        bool ok = true;
        for (int p : primes) {
            if (p * p > cand) break;
            if (cand % p == 0) { ok = false; break; }
        }
        if (ok) primes.push_back(cand);
    }
    std::array<int, Count> out{};
    for (std::size_t i = 0; i < Count; ++i) out[i] = primes[i];
    return out; // 函数返回时 primes 析构并释放全部编译期内存，只留下固定 array
}

constexpr auto kFirst5Primes = make_first_primes<5>(); // {2, 3, 5, 7, 11}
```

---

## 六、语言模式与标准库特性宏探测

### P086

开了 `-std=c++20` 语法模式，不代表目标平台配套的标准库一定实现了每一个新头文件或新组件（语言和库可以独立演进）。C++20 新增轻量级 `<version>` 头文件，专门提供 `__cpp_lib_*` 特性测试宏：

```cpp
#include <span>    // std::span（C++20 连续内存非拥有视图）
#include <version> // C++20 标准库特性测试宏集合

#ifndef __cpp_lib_span
#error "Current standard library does not provide std::span"
#endif

int main() {
    int a[]{1, 2};
    std::span<int> s(a);
    return s.size() == 2 ? 0 : 1;
}
```

> [!note]- 可选补充（P086）：切回 C++17 怎么做回退？
> 仅检查 `__cplusplus` 不够，需结合特性宏判断，并在回退分支避免无条件 `#include` 目标环境不存在的新头文件（可配合构建系统探测或 `__has_include(<span>)`）。延伸对照见 [[ENG-01_编译链接四阶段与nm_objdump符号透视#P100]]。

---

## 七、笔试找 Bug：错对同框

```cpp
// Wrong 1: 以为 constinit 变量不可修改（或反过来想让 constexpr 变量能自增）
constexpr int counter = 0;
// ++counter; // 编译错误！constexpr 隐含 const

// Wrong 2: 把运行期值传给 consteval 立即函数
consteval int double_ct(int x) { return x * 2; }
// int n = 5;
// int r = double_ct(n); // 编译错误！n 不是常量表达式

// Wrong 3: if constexpr 配 is_constant_evaluated()
// if constexpr (std::is_constant_evaluated()) { ... } // 永远为 true，运行期分支被删除！

// Wrong 4: 以为编译期计算不会有业务溢出
// constexpr std::size_t bad = std::size_t{1000000000000000000ULL} * 100ULL;
// 无符号回绕不是 UB，但算出来的长度错得离谱，照样要在乘法前检查上界！
```

---

## 八、记忆锚点速记卡

- **三兄弟分工**：`constexpr` 两栖常量（变量隐含顶层 `const`）；`consteval` 强制编译期函数（C++20）；`constinit` 强制静态期初始化但运行期可写（C++20）。
- **防 SIOF**：跨翻译单元全局变量不用动态初始化，首选 `constexpr` `constinit` 或函数内局部静态变量。
- **两个 C++20 坑**：`std::is_constant_evaluated()` 必配普通 `if`；编译期 `std::vector` 须瞬态释放，结果转存 `std::array`。
- **特性探测**：开 `-std=c++20` 后仍应检查 `<version>` 的 `__cpp_lib_*` 宏，不光看 `__cplusplus`。

相关头文件与特性宏速查见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表。

### 1. [基础必答] `const` 和 `constexpr` 的核心区别是什么？`constexpr int* p` 修饰的是哪一层？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `const` 只承诺运行期只读，初值可以来自运行期输入；`constexpr` 承诺编译期常量能力，可用于数组长度、模板参数和 `static_assert`。`constexpr int* p` 修饰的是**顶层 `const`**（等价于 `int* const p`，指针自身不可改，指向的值仍可改）。

### 2. [基础必答] C++20 新增的 `consteval` 与 `constinit` 各自解决什么问题？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `consteval` 修饰立即函数，强制普通调用必须在编译期求值，传运行期变量直接报错。`constinit` 修饰静态或 `thread_local` 变量，强制在编译期完成常量初始化以消灭 SIOF，但**不隐含 `const`**，也不保证多线程同步。

### 3. [易混辨析] `constexpr` 函数一定在编译期执行吗？怎样强制它编译期求值？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不一定。传入运行期变量时它就是普通函数；即使传字面量，用普通变量 `int r = add(1, 2);` 接收也不强制编译期计算。要强制编译期执行，需将结果存入 `constexpr` 变量、放入 `static_assert`/模板实参等常量上下文，或改用 C++20 `consteval`。

### 4. [基础必答] 什么是静态初始化顺序灾难（SIOF）？有哪些现代解法？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不同 `.cpp` 文件中带有动态初始化的全局变量，初始化先后顺序未规定，A 文件依赖 B 文件未初始化的全局对象会导致错误或崩溃。解法：改用 `constexpr` 或 C++20 `constinit` 做静态常量初始化；或者用函数内局部静态变量（Meyers' Singleton，C++11 起首次执行保证线程安全）。

### 5. [机制追问] 为什么不能写 `if constexpr (std::is_constant_evaluated())`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `if constexpr` 的条件本身就是常量求值上下文，因此 `std::is_constant_evaluated()` 在里面永远返回 `true`，`else` 分支会被编译期直接裁掉。正确写法是使用普通 `if (std::is_constant_evaluated())`。

### 6. [C++20 特性] 可以在编译期 `constexpr` 函数里用 `std::vector` 吗？有什么红线？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> C++20 起可以（C++17 不行）。但受**瞬态分配（Transient Allocation）**约束：所有在编译期分配的内存必须在离开常量求值前全部释放，不能直接定义全局 `constexpr std::vector`。通常用它做中间计算，返回前转存进 `std::array`。

### 7. [工程边界] 为什么编译期也要检查无符号整数溢出？探测标准库特性为什么只看 `__cplusplus` 不够？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 无符号回绕在语法上有定义（非 UB），不会触发常量表达式拒绝，但算出的字节长度会严重出错，必须在运算前做除法上界检查。语言标准和标准库可独立演进，仅看 `__cplusplus` 不能保证库已提供某个新组件，应配合 `<version>` 的 `__cpp_lib_*` 宏（如 `__cpp_lib_span`）核验。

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

- **上一课**　[[CPP-33_C++20_Concepts与requires编译期约束]]
- **下一课**　[[CPP-35_STL三大容器内存布局与迭代器失效全表]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

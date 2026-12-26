---
id: CPP-38
title: C++20 Ranges 惰性视图、投影与 dangling 防护
aliases:
  - CPP-38
  - C++20 Ranges
  - 惰性视图
  - Projection投影
  - std::ranges::dangling
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++20 - The Complete Guide Ch.6, Ch.7, Ch.8"
  - "ISO/IEC 14882:2020 (C++20) [ranges]"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-13_std_span连续内存视图与读写边界]]"
  - "[[CPP-33_C++20_Concepts与requires编译期约束]]"
  - "[[CPP-35_STL三大容器内存布局与迭代器失效全表]]"
  - "[[CPP-36_Lambda闭包匿名类与std_function成本]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - cpp20
  - ranges
  - views
  - projection
  - dangling
---

# CPP-38：C++20 Ranges 惰性视图、投影与 `dangling` 防护

> [!abstract] 本课定位
> - **核心目标**：掌握 C++20 `<ranges>` 的四大核心特性：直接传容器与管道符 `|` 惰性求值流水线（`filter` `transform` `take`）、`filter_view` 缓存 `begin()` 导致的非 `const` 限制、Sentinel 异构哨兵与 Projection 投影参数（替代冗长 Lambda 比较器），以及 `borrowed_range` 与 `std::ranges::dangling` 的编译期防悬空机制。
> - **先修**：[[CPP-11_四大存储期与vector扩容引用失效]] · [[CPP-13_std_span连续内存视图与读写边界]] · [[CPP-33_C++20_Concepts与requires编译期约束]] · [[CPP-35_STL三大容器内存布局与迭代器失效全表]] · [[CPP-36_Lambda闭包匿名类与std_function成本]]
> - **版本说明**：本课全部特性均为 **C++20** 新增（C++17 无 `<ranges>`，只能手写循环或用第三方 `range-v3`）。注意 C++ 代码里的 `|` 是范围适配运算符，不要与 Shell 管道混淆。
> - **上一课**：[[CPP-37_现代错误处理异常安全optional与variant]] ｜ **下一课**：[[CPP-39_chrono双时钟体系与std_filesystem]]

---

## 一、传统 STL 算法的四个痛点 vs Ranges 的解法

1. 每次都要成对敲 `vec.begin(), vec.end()` → `ranges` 直接传整个容器 `vec`。
2. 过滤后再变换、取前两项，要么手写嵌套循环，要么创建多个临时 `vector` → 用管道 `|` 串联**惰性视图**，按需逐个求值。
3. `sort` `find` 按结构体字段比较要反复手写 Lambda → 引入 **Projection 投影**参数（如 `&User::score`）。
4. 对临时 `vector` 调 `std::find(make_vec().begin(), ...)` 编译通过却运行期悬空 UB → 返回 **`std::ranges::dangling`** 把错误扼杀在编译期。

---

## 二、容器 vs 视图（View）与惰性管道

- **容器（Container）**：拥有元素的内存与生命周期。
- **视图（View）**：轻量级、不拥有元素所有权的借用适配器（类似 `std::string_view` 之于 `std::string`），拷贝与移动通常 O(1)。**源容器销毁或 `vector` 扩容后，视图立即悬垂失效**。

```mermaid
flowchart TD
    A["组装管道: nums | filter | transform | take(2)"] --> B["此时计算次数为 0（完全惰性）"]
    B --> C["循环请求第 1 个元素"]
    C --> D["filter 逐个测试，跳过不满足项，停在首个命中元素"]
    D --> E["解引用时 transform 才计算输出值"]
    E --> F["循环结束时 take 计数耗尽，不再拉取变换"]
```

### 完整示例：观察惰性求值计数与 `filter_view` 非 `const` 限制

需要 `#include <ranges>`（C++20）。

```cpp
#include <iostream> // std::cout
#include <ranges>   // std::views::filter std::views::transform std::views::take（C++20）
#include <vector>   // std::vector

int main() {
    std::vector<int> nums{1, 2, 3, 4, 5, 6, 7, 8};
    int filter_calls = 0;
    int transform_calls = 0;

    // 关键陷阱：绝不能写成 const auto view = ... !
    // 因为 filter_view 首次调用 begin() 时会缓存首个满足条件的位置，需要修改内部状态
    auto view = nums
        | std::views::filter([&](int x) { ++filter_calls; return x % 2 == 0; })
        | std::views::transform([&](int x) { ++transform_calls; return x * 10; })
        | std::views::take(2);

    // 此时尚未遍历，两个计数器均为 0！
    std::cout << "before: filter=" << filter_calls << " transform=" << transform_calls << '\n';

    for (int v : view) {
        std::cout << v << ' '; // 输出：20 40
    }
    // transform 只算了 2 次（2 和 4）；
    // 但范围循环处理完 40 后会再递增一次迭代器，filter 可能继续跳过 5 找到 6 后 take 才耗尽
    std::cout << "\nafter: filter=" << filter_calls << " transform=" << transform_calls << '\n';
}
```

**易错点**：
- `filter_view` 的 `begin()` 会缓存首次匹配位置以满足均摊 O(1) 要求，因此**不能对它加 `const`**，也不能在底层容器修改元素后继续盲目复用旧视图，更不能把它无同步地跨线程共享遍历。
- **惰性一定更快吗？** 不一定！提前停止（`take`）确实省计算；但如果反复遍历同一视图十遍，昂贵的 `transform` 函数也会被重复执行十遍，此时应先把结果收集到独立 `std::vector` 中。

---

## 三、Sentinel 异构哨兵与 Projection 投影

### 1. 异构哨兵（Sentinel）

传统 STL 强制要求 `begin()` 与 `end()` 是**同一种类型**；C++20 Ranges 允许结束标志（Sentinel）是独立类型，只要支持 `it == sentinel` 判等即可。例如遍历 C 字符串时，不用提前调用 `strlen` 扫一遍，直接遇到 `'\0'` 停止：

### 2. Projection 投影

传给 `ranges` 算法的可调用对象（如成员指针 `&User::score`），算法在比较或查找前会先对元素应用投影，再把投影结果交给比较器。注意参数顺序：**范围、比较器（或目标值）、投影**。

```cpp
#include <algorithm> // std::ranges::find std::ranges::sort（C++20）
#include <iostream>  // std::cout
#include <ranges>    // std::ranges::subrange std::ranges::greater（C++20）
#include <string>    // std::string
#include <vector>    // std::vector

struct User {
    std::string name;
    int score;
};

// 自定义异构哨兵：不需要提前 strlen，遇到 '\0' 自动判等停止
struct NullSentinel {
    friend bool operator==(const char* p, NullSentinel) noexcept {
        return *p == '\0';
    }
};

int main() {
    // 1. 哨兵查找：用 subrange 把首指针与异构哨兵打包成一个合法范围
    const char* raw = "C++20_Ranges";
    auto range = std::ranges::subrange(raw, NullSentinel{});
    auto under = std::ranges::find(range, '_');
    if (under != NullSentinel{}) {
        std::cout << "suffix=" << under << '\n'; // 输出：_Ranges
    }

    // 2. 投影排序：第 1 参范围，第 2 参比较器（降序），第 3 参投影（提取 score 字段）
    std::vector<User> users{{"Alice", 85}, {"Bob", 98}, {"Charlie", 91}};
    std::ranges::sort(users, std::ranges::greater{}, &User::score);
    std::cout << "top=" << users[0].name << " (" << users[0].score << ")\n"; // Bob (98)

    // 3. 投影查找：按 name 字段直接找 "Charlie"，零手写 Lambda
    if (auto it = std::ranges::find(users, "Charlie", &User::name); it != users.end()) {
        std::cout << "Charlie score=" << it->score << '\n'; // 91
    }
}
```

---

## 四、`borrowed_range` 与 `std::ranges::dangling` 编译期防悬空

为什么传统 `auto it = std::find(make_vec().begin(), make_vec().end(), 42);` 能悄悄通过编译并在下一行崩溃？因为 `std::find` 根本不知道迭代器来自一个马上要销毁的临时 `vector`。

C++20 `std::ranges::find` 引入了编译期概念 `borrowed_range`：
- **非借用临时右值范围**（如函数返回的临时 `std::vector`）：容器离开完整表达式即销毁，算法返回特殊空占位类型 **`std::ranges::dangling`**。你一旦尝试解引用 `*it`，**直接编译报错**。
- **可借用范围 `borrowed_range`**（如 `std::string_view` `std::span`）：迭代器指向的底层数据不随视图对象本身销毁，所以即使传临时右值，依然返回真迭代器（前提是底层源数据还活着）。

```cpp
#include <algorithm>   // std::ranges::find（C++20）
#include <concepts>    // std::same_as（C++20）
#include <iostream>    // std::cout
#include <ranges>      // std::ranges::dangling（C++20）
#include <string>      // std::string
#include <string_view> // std::string_view（C++17，满足 borrowed_range）
#include <vector>      // std::vector

std::vector<int> make_temp_vec() { return {10, 20, 42, 99}; }

int main() {
    // 1. 临时 vector 不是 borrowed_range -> 返回类型被替换成 std::ranges::dangling
    auto dang = std::ranges::find(make_temp_vec(), 42);
    static_assert(std::same_as<decltype(dang), std::ranges::dangling>);
    // *dang; // 编译错误！成功把 Use-After-Free 扼杀在编译期

    // 2. 临时 string_view 是 borrowed_range -> 返回真迭代器（前提是底层 text 依然存活）
    std::string text = "hello_cpp20";
    std::string_view sv{text};
    auto ok_it = std::ranges::find(std::string_view{text}, 'c');
    if (ok_it != sv.end()) {
        std::cout << "found=" << *ok_it << '\n'; // c
    }
}
```

---

## 五、笔试找 Bug：错对同框

```cpp
// Wrong 1: 对 filter_view 加 const
// const auto v = nums | std::views::filter([](int x) { return x > 0; });
// for (int x : v) {} // 编译报错！const filter_view 没有 begin()

// Wrong 2: 以为视图已经把数据拷贝了一份，然后清空源容器
std::vector<int> src{1, 2, 3};
auto v = src | std::views::transform([](int x) { return x * 2; });
src.clear();
// 此时再遍历 v 是空的，若期间扩容/销毁则悬空 UB！需要独立快照请显式存入新 vector

// Wrong 3: 把 ranges::sort 的投影参数写在第二位
// std::ranges::sort(users, &User::score); // 错！第 2 位是比较器，第 3 位才是投影
// Fix: std::ranges::sort(users, {}, &User::score); // {} 使用默认 less 比较器
```

---

## 六、记忆锚点速记卡

- **四大卖点**：传容器免 `begin/end`、管道 `|` 惰性零中间数组、Projection 免手写比较 Lambda、`dangling` 编译期拦截悬空。
- **两类对象**：容器拥有内存，视图轻量借用（源失效即悬垂）。
- **两大陷阱**：`filter_view` 缓存 `begin()` 禁加 `const`；`ranges::sort(r, comp, proj)` 投影在第 3 位。
- **防悬空公式**：非 `borrowed_range` 右值 → `std::ranges::dangling`（不是异常，也不是空指针，是不可解引用的标签类型）。

更多 `<ranges>` 与 `<algorithm>` 对比见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 本章高频基础八股问答

先合上正文口述核心结论，再展开核对，把薄弱题记进 0–3 分表。

### 1. [基础必答] C++20 `std::ranges` 相比传统 STL 算法解决了哪些痛点？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 直接传容器省去 `begin/end` 样板；管道 `|` 支持惰性组合避免创建多个中间 `vector`；借助 Concepts 约束报错更清晰；提供 Projection 投影参数简化自定义字段排序与查找；用 `dangling` 把临时容器悬空拦截在编译期。

### 2. [基础必答] 视图（View）与容器（Container）的本质区别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 容器拥有元素存储并管理生命周期；视图是轻量级、不拥有元素所有权的借用适配器，拷贝移动通常 O(1)。底层容器销毁或 `vector` 扩容后视图即失效；需要独立结果时必须遍历收集进新容器。

### 3. [机制追问] 什么是 `std::ranges::dangling`？它和 `borrowed_range` 是什么关系？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `dangling` 是一个用于编译期防悬空的空占位标签类型（不是运行时异常或空指针）。给返回迭代器的 `ranges` 算法传入临时右值容器（非 `borrowed_range`，如临时 `vector`）时返回 `dangling`，解引用直接编译报错；而 `string_view` `span` 满足 `borrowed_range`，右值也能返回真迭代器（前提是底层存储仍存活）。

### 4. [易混辨析] 为什么 `std::views::filter` 不能加 `const` 修饰并随意当只读视图遍历？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 为保证 `begin()` 均摊 O(1)，`filter_view` 在首次调用 `begin()` 时会向前跳过不满足条件的元素并**缓存结果**，这需要修改内部状态，因此不提供 `const` 版 `begin()`。副作用是不能加 `const`、不宜跨线程无同步共享遍历，源容器变动后旧缓存也可能失效。

### 5. [基础必答] 什么是 Projection（投影）？参数位置在哪里？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 投影是传给 `ranges` 算法的可调用对象（如 `&User::score`），算法在比较或查找前先对每个元素调用投影提取键。参数通常在**第 3 位**：`ranges::sort(容器, 比较器, 投影)`（使用默认升序可传 `{}` 占位）。

### 6. [因果追问] 惰性流水线一定比先生成中间 `vector` 更快吗？`take(2)` 保证只检查前 4 个输入吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不一定。提前停止时惰性更省；但如果需要重复遍历多遍且 `transform` 代价高，惰性会反复重算，不如物化保存。`take(2)` 只保证最多输出 2 个元素，范围循环在取完第 2 个后仍可能再递增一次迭代器触发上游 `filter` 探测下一项，不能据此断言只触碰 4 个输入。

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

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-37_现代错误处理异常安全optional与variant]]
- **下一课**　[[CPP-39_chrono双时钟体系与std_filesystem]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CPP-37
title: 现代错误处理：异常安全、std::optional 与 std::variant
aliases:
  - CPP-37
  - 异常安全等级
  - std::optional
  - std::variant
  - std::visit
  - 现代错误处理
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++17 - The Complete Guide Ch.15, Ch.16"
  - "Effective C++ Item 29"
  - "ISO/IEC 14882:2020 (C++20) [optional], [variant]"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
  - "[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]"
  - "[[CPP-35_STL三大容器内存布局与迭代器失效全表]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - error-handling
  - exception-safety
  - optional
  - variant
  - cpp17
---

# CPP-37：现代错误处理：异常安全、`std::optional` 与 `std::variant`

> [!abstract] 本课定位
> - **核心目标**：建立现代 C++ 错误处理的完整选型心智：分清 `std::optional`（有值或缺失）、`std::variant`（封闭多类型分支）、`std::any`（开放动态类型）、`std::expected`（C++23 值与错误）与异常（跨层传播）；彻底掌握异常安全四级保证、Copy-and-Swap 事务提交点、`throw;` vs `throw e;`、构造函数 try 块及析构禁抛铁律。
> - **先修**：[[CPP-15_RAII资源获取即初始化与异常栈展开]] · [[CPP-18_左右值分类移动构造与std_move真相]] · [[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]] · [[CPP-35_STL三大容器内存布局与迭代器失效全表]]
> - **版本说明**：`std::optional` `std::variant` `std::any` 为 **C++17**；`std::expected` 为 **C++23**（文中单独标明）。
> - **上一课**：[[CPP-36_Lambda闭包匿名类与std_function成本]] ｜ **下一课**：[[CPP-38_C++20_Ranges惰性视图投影与dangling]]

---

## 一、先选对载体：为什么不能用 `-1` 或 `0` 当错误哨兵？

解析一个端口号或结算价时，可能出现三种截然不同的情况：**“没有数据”**、**“合法的 `0`”**、**“格式非法”**。如果全部返回 `0` 或 `-1`，调用方再也无法还原现场。

```mermaid
flowchart TD
    A["函数可能没有正常返回值"] --> B{"是否属于极少见且需跨多层传播的严重错误?"}
    B -- "是" --> C["抛出异常（配 RAII 与异常安全等级）"]
    B -- "否（预期内分支）" --> D{"只需要区分有值与无值?"}
    D -- "是" --> E["std::optional<T>（C++17）"]
    D -- "否（需携带错误原因或多种结果）" --> F{"候选类型集合编译期已知?"}
    F -- "是" --> G["std::variant（C++17）或 std::expected（C++23）"]
    F -- "否（开放类型）" --> H["std::any（C++17，运行期 any_cast）"]
```

---

## 二、`std::optional<T>`：零堆分配的“有值/缺失”容器（C++17）

需要 `#include <optional>`。它直接在栈对象内部预留 `T` 的存储空间和一个 `bool` 存在标志（例如 64 位下 `sizeof(std::optional<int>)` 通常为 `8B`：`4B` int + `1B` bool + `3B` 填充），**全程无堆分配**。

### 高频接口速查

- **构造空值**：`std::nullopt` 或 `{}`。注意：`std::optional<int>{0}` **是有值的**，`has_value()` 为 `true`。
- **判空**：`if (opt)` 或 `if (opt.has_value())`。
- **安全取值**：`opt.value()` 有值返回引用，**为空抛 `std::bad_optional_access`**。
- **不检查取值**：`*opt` `opt->` 效率最高，但**对空 `optional` 解引用属于 UB**！
- **默认值兜底**：`opt.value_or(fallback)`。

> [!warning] 统计偏差陷阱：不要过早 `value_or(0)`
> 两天观测分别是“无数据”和 `10`。如果先 `value_or(0)` 再求两天平均，结果变成 `5`；若只统计有效观测日，结果是 `10`。把默认值兜底推迟到明确业务规则的那一层。

### P088

结合 C++17 结构化绑定与 `std::optional` 区分“键不存在”与“值为 `0`”：

```cpp
#include <iostream> // std::cout
#include <map>      // std::map
#include <optional> // std::optional std::nullopt（C++17）

// 查找键：不存在返回 std::nullopt，存在且值为 0 依然返回“有值的 0”
std::optional<int> lookup(const std::map<int, int>& m, int key) {
    auto it = m.find(key);
    if (it == m.end()) return std::nullopt;
    return it->second;
}

int main() {
    std::map<int, int> m;
    // C++17 结构化绑定：emplace 返回 [迭代器, 是否新插入]
    auto [it, inserted] = m.emplace(1, 0);
    // 键 1 插入成功且值为 0；lookup(m, 1) 为有值 0，lookup(m, 2) 为无值
    std::cout << "inserted=" << inserted
              << " has1=" << lookup(m, 1).has_value()
              << " has2=" << lookup(m, 2).has_value() << '\n'; // 1 1 0
}
```

> [!note]- 可选补充（P088）：覆盖语义用什么？
> 重复 `emplace(1, 9)` 时 `inserted` 为 `false` 且保留旧值 `0`；若想“无则插、有则改”，使用 C++17 的 `m.insert_or_assign(1, 9)`。

---

## 三、`std::variant`（C++17）：类型安全的标签联合

需要 `#include <variant>`。与 C 语言裸 `union` 相比，`std::variant<Ts...>` 会额外存一个小型类型索引 `index()`，并自动管理非平凡成员（如 `std::string`）的构造与析构，同样是**纯栈上值语义，无堆分配**（大小约等于最大候选类型 + 索引 + 对齐）。

### 高频访问方式对比

- **`std::get_if<T>(&v)`**：传入地址，匹配返回 `T*`（即使 `*p == 0` 指针仍非空），不匹配返回 `nullptr`（推荐，不抛异常）。
- **`std::get<T>(v)`**：类型不匹配抛 `std::bad_variant_access`；要求 `T` 在列表中恰好出现一次。
- **`std::holds_alternative<T>(v)`**：仅返回 `bool`。
- **`v.emplace<T>(args...)`**：原地构造新类型替换当前值。
- **`std::monostate`**：如果第一个候选类型**没有默认构造函数**，把 `std::monostate` 放在首位当空占位，即可让 `variant` 支持默认构造。
- **`std::visit(visitor, v)`**：编译期强制检查访问者是否覆盖了**全部候选类型**，漏写一个分支直接编译报错！

### 完整工业模板：`overloaded` + `std::visit` 模式匹配

```cpp
#include <iostream>    // std::cout
#include <string>      // std::string
#include <string_view> // std::string_view（C++17）
#include <variant>     // std::variant std::visit std::monostate std::get

// 惯用辅助器：把多个 Lambda 的 operator() 汇总进同一个重载集，实现类似 Rust match 的穷举匹配
template <class... Ts>
struct overloaded : Ts... {
    using Ts::operator()...;
};
// C++17 类模板参数推导指引（C++20 起可省略，保留以兼容 C++17）
template <class... Ts>
overloaded(Ts...) -> overloaded<Ts...>;

struct ParseError {
    int code;
    std::string msg;
};
using ConfigResult = std::variant<int, ParseError>;

struct StrictSocket {
    int fd;
    StrictSocket() = delete; // 故意禁用默认构造
    explicit StrictSocket(int f) : fd(f) {}
};

ConfigResult load_timeout(std::string_view raw) {
    if (raw == "3000") return 3000;
    return ParseError{400, "invalid timeout: " + std::string(raw)};
}

int main() {
    for (std::string_view input : {"3000", "abc"}) {
        ConfigResult res = load_timeout(input);
        // 若漏写 int 或 ParseError 任意一个分支，编译器直接报错！
        std::visit(overloaded{
            [](int ms) { std::cout << "[OK] timeout=" << ms << "ms\n"; },
            [](const ParseError& e) { std::cout << "[ERR " << e.code << "] " << e.msg << '\n'; }
        }, res);
    }

    // 首位放 std::monostate，让禁用默认构造的 StrictSocket 也能先默认构造为空状态
    std::variant<std::monostate, StrictSocket> sock_state;
    sock_state.emplace<StrictSocket>(9); // 直接在 variant 内部存储原地构造
    std::cout << "fd=" << std::get<StrictSocket>(sock_state).fd << '\n';
}
```

> [!note] 极端边界：`valueless_by_exception`
> 替换 `variant` 活动类型时，如果新类型的构造函数抛异常，旧值已被销毁、新值未建成，`variant` 可能进入 `valueless_by_exception()` 为 `true` 的异常无值状态，此时再调 `std::visit` 会抛 `std::bad_variant_access`。

---

## 四、`std::any`（C++17）与 `std::expected`（C++23 前瞻）

### P023

`std::any`（`<any>`，C++17）可保存任意**可复制**类型，适合候选集合在编译期完全未知的场景（但内部可能堆分配，且失去编译期穷举检查）：

```cpp
#include <any>      // std::any std::any_cast（C++17）
#include <iostream> // std::cout
#include <string>   // std::string

int main() {
    std::any v = 7;
    // 指针版 any_cast 失败返回 nullptr，不抛异常；且不会把 int 自动转成 double！
    std::cout << "as double is null? " << (std::any_cast<double>(&v) == nullptr) << '\n'; // 1

    v = std::string("ok"); // 旧指针若此前保留，更换后即失效
    // 按值/引用版 any_cast 类型不符会抛 std::bad_any_cast
    std::cout << "as string: " << std::any_cast<std::string>(v) << '\n'; // ok
}
```

> [!note]- 可选补充（P023）：`any` 与 `variant` 怎么选？
> 候选类型集合已知且有限时，永远首选 `std::variant`（栈上值语义 + `std::visit` 编译期防漏分支）；只有类型集合开放（如插件属性包）才考虑 `std::any`。

### P090

`std::expected<T, E>`（`<expected>`，**C++23**）专门用来表达“要么成功返回 `T`，要么失败返回错误 `E`”，比 `variant<T, E>` 语义更清晰（支持 `if (r)`、`*r`、`r.error()`）：

```cpp
// 需 -std=c++23 且标准库提供 __cpp_lib_expected
#include <expected> // std::expected std::unexpected（C++23）
#include <iostream> // std::cout

enum class DivErr { zero };

std::expected<int, DivErr> divide_12(int n) {
    if (n == 0) return std::unexpected(DivErr::zero);
    return 12 / n;
}

int main() {
    auto ok = divide_12(3);
    auto bad = divide_12(0);
    if (ok) std::cout << "ok=" << *ok << '\n';                         // 4
    if (!bad) std::cout << "err=" << (bad.error() == DivErr::zero) << '\n'; // 1
}
```

> [!note]- 可选补充（P090）：C++17 C++20 环境怎么办？
> 主线工程仍以 C++17 C++20 为主时，可用 `std::variant<T, Err>` 或自定义结构体 `{ std::optional<T> value; Err err; }` 作为过渡；切勿在 C++20 目标里无条件 `#include <expected>`。

---

## 五、异常安全四级保证与事务提交点

从强到弱分为四级：

| 等级 | 承诺 | 典型示例 |
| --- | --- | --- |
| **无抛保证**（`noexcept`） | 绝不向外抛异常 | 析构函数 `swap` 移动构造 |
| **强保证** | 失败时状态完全回滚到调用前 | Copy-and-Swap 配置热加载 |
| **基本保证** | 无资源泄漏，类不变量仍合法 | 依赖 RAII 清理，但部分内容已变 |
| **无保证** | 可能泄漏内存或破坏对象状态 | 裸 `new` 后未接管即抛异常 |

### P049

实现强异常保证的黄金套路是 **Copy-and-Swap 三步法**：所有可能失败的解析、分配和校验都在**局部临时对象 `temp`** 上完成，最后用保证不抛异常的 `swap` 一次性提交。

```cpp
#include <iostream>  // std::cout
#include <stdexcept> // std::invalid_argument
#include <utility>   // std::move
#include <vector>    // std::vector

class SafeConfig {
    std::vector<int> rules_;
public:
    explicit SafeConfig(std::vector<int> r) : rules_(std::move(r)) {}

    void update_rules(const std::vector<int>& raw) {
        // 阶段 1（准备期）：所有可能抛异常的操作全在局部副本 temp 上做，绝不碰 rules_
        std::vector<int> temp;
        temp.reserve(raw.size());
        for (int r : raw) {
            if (r < 0) throw std::invalid_argument("negative rule rejected");
            temp.push_back(r * 10);
        }
        // 阶段 2（提交期）：vector::swap 仅交换内部指针（noexcept，永不失败）
        rules_.swap(temp);
        // 阶段 3（清理期）：temp 带着旧数据离开作用域自动析构释放
    }

    std::size_t size() const noexcept { return rules_.size(); }
    int first() const noexcept { return rules_.empty() ? -1 : rules_.front(); }
};

int main() {
    SafeConfig cfg({1, 2, 3});
    try {
        // 第 1 项 10 已放进 temp，第 2 项 -5 才抛异常
        cfg.update_rules({10, -5, 30});
    } catch (const std::exception& e) {
        // 旧配置依然完好：size=3 first=1（强异常保证）
        std::cout << e.what() << " | size=" << cfg.size() << " first=" << cfg.first() << '\n';
    }
}
```

> [!note]- 可选补充（P049）：外部副作用能靠 `swap` 回滚吗？
> 不能！写进文件、发往网络或写入数据库的操作不会随着栈展开或 `vector::swap` 自动撤销，这类操作必须另行设计事务或补偿机制。在内存配置热加载里，若用 `std::from_chars` 解析 `unsigned`（如 `"16x"`），除检查 `ec == std::errc{}` 外还必须校验 `ptr == 末尾` 确保全消费；日志输出需转义 `"` `\` 与 `< 0x20` 控制字符以防日志伪造多行。

---

## 六、异常捕获、重抛、函数 try 块与析构禁抛铁律

1. **`catch` 顺序**：严格自上而下匹配，**派生类必须写在基类前面**，始终按 `const` 引用捕获（防拷贝与对象切片），`catch (...)` 放最后兜底。
2. **重抛铁律：`throw;` vs `throw e;`**
   - `throw;`（裸重抛）：原样传递当前活跃异常对象，**保留完整派生类型**（推荐）。
   - `throw e;`（带操作数重抛）：按 `e` 的**静态类型**拷贝新对象再抛，如果 `e` 是 `const std::exception&`，派生类信息会被永久**切片丢失**。
3. **构造函数函数 try 块**：普通 `try` 罩不住成员初始化列表抛出的异常，需要把 `try` 写在初始化列表前：
   ```cpp
   struct Derived : Base {
       Derived(int x) try : Base{x} {
           // 正常初始化逻辑
       } catch (const std::exception& e) {
           // 注意：此处对象未建成，this 不可用；即使不写 throw;，末尾也会强制隐式重抛！
           throw;
       }
   };
   ```
4. **析构函数绝不能抛异常**：栈展开期间若析构再抛新异常（两个未处理异常并发），运行时直接 `std::terminate()` 强杀进程。**C++11 起析构函数默认隐式 `noexcept(true)`**，哪怕不在栈展开中，异常逃出析构同样直接 `std::terminate()`。

---

## 七、笔试找 Bug：错对同框

```cpp
// Wrong 1: 对空 optional 直接解引用（UB）
std::optional<int> empty_opt;
// int x = *empty_opt; // 错！应先 if (empty_opt) 或 empty_opt.value() / value_or(...)

// Wrong 2: 基类 catch 写在派生类前面，后者永远无法命中
try { /* ... */ }
catch (const std::exception& e) { /* 提前截获全部 std 异常 */ }
catch (const std::runtime_error& e) { /* 死代码！ */ }

// Wrong 3: 重抛时写了 throw e; 导致对象切片
catch (const std::exception& e) {
    // throw e; // 错！切掉了 MyError 派生信息
    throw;      // 对！无损原样重抛
}

// Wrong 4: 以为先 clear() 再 push_back() 满足强异常保证
// rules_.clear(); for (...) rules_.push_back(...); // 错！中途抛异常后旧数据全毁，只剩半成品
```

---

## 八、记忆锚点速记卡

- **载体选型**：有无值 `optional`（C++17）；封闭多分支 `variant` + `overloaded`/`visit`（C++17）；开放类型 `any`（C++17）；值与错误 `expected`（C++23）；极少见跨层失败才抛异常。
- **零堆分配**：`optional` 和 `variant` 均为纯栈上值语义；`optional<int>{0}` 是有值，`*nullopt` 是 UB。
- **强保证三步**：临时副本准备 → `noexcept swap` 提交 → 旧副本出域自动析构。
- **异常三铁律**：`catch (const T&)` 派生在前；裸 `throw;` 防切片；析构默认 `noexcept` 绝不抛。

更多 `<optional>` `<variant>` 成员函数速查见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 本章高频基础八股问答

先合上正文口述核心结论，再展开核对，把薄弱题记进 0–3 分表。

### 1. [基础必答] 异常安全的四个保证等级分别是什么？怎么实现强保证？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 从强到弱：无抛保证（`noexcept`）、强保证（失败时状态回滚到调用前）、基本保证（不泄漏且不变量合法）、无保证。强保证通常用 Copy-and-Swap：把可能抛异常的准备逻辑全放在局部副本上，最后用 `noexcept` 的 `swap` 原子提交。注意 `swap` 无法回滚外部文件/网络副作用。

### 2. [基础必答] 为什么 C++ 析构函数绝对不应该向外抛出异常？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> C++ 不允许两个未处理异常同时活跃，栈展开期间析构再抛异常会直接触发 `std::terminate()` 强杀进程。此外自 C++11 起析构函数默认隐式 `noexcept(true)`，异常逃出析构哪怕不在栈展开中也会直接终止程序。清理若可能失败应在内部捕获并记日志，同时提供显式 `close()` 接口让调用方提前处理。

### 3. [易混辨析] `std::optional<T>` 的 `.value()` 和 `*opt` 有什么区别？它用堆内存吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不用堆内存，内部预留 `T` 空间加一个 `bool` 标志（如 64 位下 `optional<int>` 通常占 8B）。为空时，`.value()` 会抛出 `std::bad_optional_access` 异常，而 `*opt` 不做检查直接解引用属于 UB。注意 `optional<int>{0}` 是有值状态。

### 4. [易混辨析] `std::variant` 相比 C 语言 `union` 好在哪里？`std::monostate` 有什么用？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `variant` 是类型安全的标签联合（栈上值语义），自带类型索引并自动管理非平凡成员的构造析构。可用 `std::get_if`（失败返回 `nullptr`）、`std::get`（失败抛异常）或 `std::visit`（编译期检查分支穷举）。当第一个候选类型禁用默认构造时，把 `std::monostate` 放首位可让 `variant` 支持默认构造为空。

### 5. [易混辨析] `std::optional` `std::variant` `std::any` `std::expected`（C++23）怎么选？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 只需区分有值/缺失用 `optional`；需要区分多种已知候选类型用 `variant`；明确区分“成功值 T”与“错误原因 E”且环境支持 C++23 用 `expected`；候选类型在编译期完全开放不确定才用 `any`（运行期 `any_cast`，失败返空或抛异常）。

### 6. [机制追问] 为什么捕获异常推荐 `const T&`，重抛推荐 `throw;` 而不是 `throw e;`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 按 `const` 引用捕获避免额外拷贝与按值捕获的对象切片，且派生类 `catch` 必须写在基类前面。重抛时 `throw;` 原样传递活跃异常的完整动态类型；`throw e;` 会按静态类型拷贝新异常对象，把派生类信息切片丢失。

### 7. [机制追问] 构造函数的函数 try 块（Function-try-block）有什么特殊规则？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 它写在成员初始化列表之前，用来捕获基类或成员构造时抛出的异常。在 `catch` 块里对象尚未建成，`this` 与非静态成员不可访问；且控制流到达 `catch` 末尾时会由标准**强制隐式重抛**，不能靠空 `catch` 吞掉构造失败。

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

- **上一课**　[[CPP-36_Lambda闭包匿名类与std_function成本]]
- **下一课**　[[CPP-38_C++20_Ranges惰性视图投影与dangling]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

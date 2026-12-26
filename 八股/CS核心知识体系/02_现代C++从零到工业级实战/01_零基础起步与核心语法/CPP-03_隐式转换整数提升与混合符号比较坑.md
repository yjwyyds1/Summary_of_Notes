---
id: CPP-03
title: 隐式转换、整数提升与混合符号比较坑
aliases:
  - CPP-03
  - 隐式转换整数提升与混合符号比较坑
  - 寻常算术转换与cmp_less
module: 02_现代C++从零到工业级实战/01_零基础起步与核心语法
source_books:
  - "LearnCpp.com Ch.10.1-10.6 (Type Conversion)"
  - "C++ Primer (5th Ed) Ch.4.11 Type Conversions"
  - "A Tour of C++ (3rd Ed) Ch.1.4.2 Conversions"
prerequisites:
  - "[[CPP-02_变量类型字面量后缀与花括号防窄化]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - conversion
  - signed-unsigned
  - pitfall
---

# CPP-03：隐式转换、整数提升与混合符号比较坑

> [!abstract] 本课定位
> - **核心目标**：学会在运算真正执行之前，从表达式树内部往外推导类型，彻底搞懂**整数提升**、**寻常算术转换**、**无符号回绕 vs 有符号溢出 UB**、**负数取模规范化**、**C++20 `std::cmp_less` `std::in_range` `std::ssize`** 以及 **`static_cast` 与 C 风格强转的区别**。
> - **先修**：[[CPP-02_变量类型字面量后缀与花括号防窄化]]
> - **上一课**：[[CPP-02_变量类型字面量后缀与花括号防窄化]] ｜ **下一课**：[[CPP-04_运算符优先级陷阱短路与求值顺序]]

---

## 一、为什么 `long long d = now - old;` 救不回负数？

把两笔非负价格存成 `unsigned int`：`now = 103`，`old = 105`。计算 `long long delta = now - old;` 时，很多初学者以为左边写了 `long long` 就会得到 `-2`，结果却得到 **`4294967294`**！

原因很简单：**C++ 表达式的类型由操作数决定，从里往外算，赋值目标类型不会反向干预右侧运算。**

```mermaid
flowchart TD
    A["103u 与 105u（都是 unsigned）"] --> B["先按 unsigned 执行减法，按模 2^32 回绕得 4294967294u"]
    B --> C["再把 4294967294u 赋值给 long long delta"]
    C --> D["结果仍是 4294967294，负数早已丢失"]
```

**修复铁律**：把 `static_cast<long long>` 放在**减号之前**（前提是输入范围已知能无损装进 `long long`）：

```cpp
#include <iostream> // 提供 std::cout std::boolalpha
#include <utility>  // 提供 C++20 std::cmp_less

int main() {
    unsigned now{103};
    unsigned old{105};

    // 错误：先做无符号减法就已经回绕，事后再扩大类型也救不回来
    long long wrapped = now - old;

    // 正确：在运算发生前先提升到足够宽的有符号类型，再做减法
    long long delta = static_cast<long long>(now) - static_cast<long long>(old);

    std::cout << std::boolalpha;
    std::cout << "wrapped = " << wrapped << '\n';            // 4294967294
    std::cout << "delta   = " << delta << '\n';              // -2
    std::cout << "cmp_less(now, old) = " << std::cmp_less(now, old) << '\n'; // true
    return 0;
}
```

同样道理，`double r = 5 / 2;` 与 `double r = static_cast<double>(5 / 2);` 都会得到 **`2`**（整数除法早已截断）；必须写成 `static_cast<double>(5) / 2` 或 `5.0 / 2` 才会得到 `2.5`。

---

## 二、两步预判任何混合运算的类型（核心机制）

每遇到二元算术或比较运算（`+` `-` `*` `/` `<` `==`），编译器严格按以下两步找公共类型：

### 第 1 步：整数提升（Integer Promotion）

- **规则**：转换等级低于 `int` 的小整数类型（`bool` `char` `short` `std::uint8_t` 等），在参与运算前先提升为 **`int`**（只有 `int` 装不下其全部取值时才提升为 `unsigned int`）。
- **高频直觉**：两个 `std::uint8_t`（`200` 和 `100`）相加，**并不会按 8 位回绕成 `44`**，而是先变成两个 `int` 相加得到 **`int(300)`**！直到你把它存回 `uint8_t` 才会截断。

### P021

> [!note]- 可选补充（P021）：编译期验证 `uint8_t + 1` 提升为 `int`
> ```cpp
> #include <cassert>     // 提供 assert
> #include <cstdint>     // 提供 std::uint8_t
> #include <type_traits> // 提供 std::is_same_v（C++17）
>
> int main() {
>     std::uint8_t a{255};
>     auto wide = a + 1; // 整数提升为 int，结果是 256，不会立刻回绕
>     static_assert(std::is_same_v<decltype(wide), int>); // 常见 32 位 int 平台成立
>     assert(wide == 256 && static_cast<std::uint8_t>(wide) == 0);
> }
> ```
> 注意：两个 `uint16_t`（如 `60000` 和 `60000`）在 32 位 `int` 平台上相乘时，也会先提升为有符号 `int`，若乘积超过 `INT_MAX` 反而会变成**有符号溢出（UB）**！

### 第 2 步：寻常算术转换（Usual Arithmetic Conversions）

如果提升后两个操作数类型还不同，按以下顺序拍板（**记住“混合不等于一定变无符号”**）：

| 提升后的两方 | 公共类型规则 | 典型示例（常见 64 位平台） |
| --- | --- | --- |
| 任一方是浮点 | 转到精度更高的浮点 | `int` 与 `double` → `double` |
| 符号相同 | 转到转换等级更高一方 | `int` 与 `long` → `long` |
| 无符号等级 ≥ 有符号 | 转到该无符号类型 | `int(-1)` 与 `unsigned(1)` → `unsigned`（**反转大坑**） |
| 有符号等级更高且装得下对方全部值 | 保留该有符号类型 | `long long` 与 `uint32_t` → `long long` |
| 其余混合情况 | 转成有符号方对应的无符号类型 | `long`（若仅 32 位）与 `unsigned` → `unsigned` |

### 溢出边界红线：无符号回绕 vs 有符号溢出

- **无符号溢出**：标准定义按模 2^N 回绕（比如 `0u - 1u` 得最大值）。虽然合法，但业务逻辑里往往是 Bug。
- **有符号溢出**：**未定义行为（UB）！** 绝不能把 `INT_MAX + 1` 当成会变成 `INT_MIN`：开启 `-O2` 后，编译器有权假设它绝不发生，从而把你的溢出检查代码直接优化删掉。
- 另外两个整数 UB 禁区：**整数除零**、以及**最小有符号整数除以 `-1`**（如 `INT_MIN / -1`，正数范围少 1 装不下）。

---

## 三、负数除法与取模（笔试环形下标高频坑）

C++11 起标准规定：整数除法**向零截断**，非零余数**与被除数同号**，恒满足 `(a / b) * b + (a % b) == a`。

### P010

> [!note]- 可选补充（P010）：负数取模还原与环形缓冲区下标规范化
> 例如 `-7 / 3 == -2`，`-7 % 3 == -1`。写环形队列或循环数组下标时，若直接写 `idx = delta % n` 可能得到负数越界。
> ```cpp
> #include <cassert> // 提供 assert
>
> int main() {
>     int a{-7}, b{3};         // 保证 b > 0（除数必须先验正）
>     int r = a % b;           // r 为 -1，与被除数 -7 同号
>     assert(a / b * b + r == a && r == -1);
>
>     // 只有 r < 0 时才加一次正模数 b，避免 r 已经非负时再加造成多余溢出
>     int ring_idx = (r < 0) ? (r + b) : r;
>     assert(ring_idx == 2);   // 稳定落在 [0, b) 区间
> }
> ```

---

## 四、混合符号比较与倒序遍历的现代解法（C++17 vs C++20）

`-1 < 1u` 在 C++ 中算出 **`false`**，因为 `-1` 被转成了 `4294967295u`。而且 GCC 默认 **`-Wall` 不报所有有符号无符号转换问题**，工程上务必加开 **`-Wsign-compare -Wsign-conversion`**（`-Wextra` 含 `-Wsign-compare`）。

### 1. `std::cmp_less` 同族安全整数比较（C++20，`#include <utility>`）

- 成员：`cmp_equal` `cmp_not_equal` `cmp_less` `cmp_less_equal` `cmp_greater` `cmp_greater_equal`。
- 解决什么：按数学真值比较任意两种标准整数（**排除 `bool` 和字符类型**）。
- 返回：`bool`。

```cpp
#include <cstddef>  // 提供 std::size_t
#include <iostream> // 提供 std::cout std::boolalpha
#include <utility>  // 提供 C++20 std::cmp_less std::cmp_equal

int main() {
    int neg{-5};
    std::size_t len{10};
    std::cout << std::boolalpha;
    // 错误：混合符号裸比，neg 被转成极大无符号数，输出 false
    std::cout << "unsafe neg < len     : " << (neg < len) << '\n';
    // 正确：C++20 按数学大小比较，零告警输出 true
    std::cout << "safe cmp_less        : " << std::cmp_less(neg, len) << '\n';
    std::cout << "cmp_equal(-1, 1u)    : " << std::cmp_equal(-1, 1u) << '\n';
    return 0;
}
```

- **C++17 替代写法**：先判断符号，确认非负后再转无符号比：`if (neg < 0 || static_cast<std::size_t>(neg) < len)`。
- **易错点**：`std::cmp_less(-1, 3u)` 为 `true`，**不代表 `-1` 能当合法下标**！外部下标依然要先检查 `idx >= 0`。

### 2. `std::in_range<T>(v)` 安全窄化闸门（C++20，`#include <utility>`）

- 解决什么：判断整数 `v` 能否**无损**装进目标整数类型 `T`，返回 `bool`（同样不接受 `bool` 和字符类型）。
- 典型用途：把外部 `int` 强转成 `std::uint8_t` 或协议字段前先过闸门。

```cpp
#include <cstdint>  // 提供 std::uint8_t
#include <iostream> // 提供 std::cout std::boolalpha
#include <utility>  // 提供 C++20 std::in_range

int main() {
    std::cout << std::boolalpha;
    std::cout << "300 fits uint8_t? " << std::in_range<std::uint8_t>(300) << '\n'; // false
    std::cout << "-1  fits uint8_t? " << std::in_range<std::uint8_t>(-1) << '\n';  // false
    std::cout << "200 fits uint8_t? " << std::in_range<std::uint8_t>(200) << '\n'; // true
    return 0;
}
```

- **C++17 替代**：结合 `<limits>` 的 `std::numeric_limits<T>::min()` 和 `max()` 与符号检查手动比较。

### 3. `std::ssize(c)` 安全倒序遍历（C++20，`#include <iterator>`）

```cpp
#include <cstddef>  // 提供 std::size_t
#include <iostream> // 提供 std::cout
#include <iterator> // 提供 C++20 std::ssize
#include <vector>   // 提供 std::vector

int main() {
    std::vector<int> nums{10, 20, 30};
    // std::ssize 返回有符号 std::ptrdiff_t
    // 空容器时 std::ssize(nums) - 1 为 -1，i >= 0 直接不进入循环，绝不下溢
    for (auto i = std::ssize(nums) - 1; i >= 0; --i) {
        std::cout << nums[static_cast<std::size_t>(i)] << ' ';
    }
    std::cout << '\n'; // 输出 30 20 10
    return 0;
}
```

- **C++17 通用写法**（也很优雅）：`for (std::size_t i = nums.size(); i > 0; --i) { use(nums[i - 1]); }`。

---

## 五、`static_cast` vs C 风格强转 `(T)x`（面试必答）

C++ 把 C 风格粗暴的 `(T)x` 拆成四个职责分明的显式转换，本课重点掌握前两个：

- **`static_cast<T>(x)`**：编译期检查的良性转换（数值互转、枚举与整数、`void*` 还原指针）。**零运行时开销**，且在代码里极易搜出来审查。
- **`(T)x`（C 风格强转）**：会按顺序悄悄尝试 `const_cast` → `static_cast` → `reinterpret_cast`，哪怕不小心去掉了 `const` 或把不相干指针硬转了，编译器也可能闭嘴放行。工程代码禁用 C 风格强转。
- （`const_cast` 见 CPP-10，`dynamic_cast` `reinterpret_cast` 在多态与底层章节展开。）

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 为什么 `int(-1) < unsigned(1)` 的结果是 `false`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 寻常算术转换规定：同宽度一有符号一无符号时，有符号数转成无符号数。`-1` 的全 `1` 补码变成极大正数（32 位下为 `4294967295`），所以比较为 `false`。
> - 防护：开启 `-Wsign-compare -Wsign-conversion`，C++20 用 `std::cmp_less`，C++17 先判 `< 0`。

### 2. [易混辨析] C 风格强转 `(T)x` 和 `static_cast<T>(x)` 有什么区别？性能一样吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 数值转换生成完全相同的机器指令，**零性能差异**。
> - `static_cast` 只做良性、可检查的转换（不能去 `const`，不能任意指针互转），意图明确且易搜索；C 风格强转会静默尝试 `const_cast` `reinterpret_cast`，极易掩盖危险 bug。

### 3. [机制追问] 为什么两个 `std::uint8_t` 相加结果类型是 `int`？两个 `uint16_t` 相乘会不会有 UB 风险？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 秩低于 `int` 的整数运算前会触发**整数提升**变为 `int`（若 `int` 装得下），所以 `uint8_t(200) + uint8_t(100)` 是 `int(300)`。
> - **会！** 在 32 位 `int` 平台上，两个 `uint16_t`（比如 `60000 * 60000`）先提升成有符号 `int` 再相乘，乘积 `3.6e9` 超过 `INT_MAX` 触发**有符号溢出（UB）**。宽乘前应先转成 `uint32_t` 或 `int64_t`。

### 4. [笔试必考] 下面代码输出什么？
```cpp
#include <iostream>

int main() {
    double a = static_cast<double>(5 / 2);
    int r = -7 % 3;
    std::cout << a << ' ' << r << '\n';
}
```
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - **输出**：`2 -1`。
> - `5 / 2` 是两个 `int` 整除先截断成 `2`，再强转 `double` 仍为 `2`；C++11 起整数除法向零截断，非零余数与被除数同号，所以 `-7 % 3 == -1`。

### 5. [基础必答] C++20 `std::cmp_less` 和 `std::in_range` 解决什么问题？能传 `double` 或 `bool` 吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 两者均在 `<utility>` 中：`std::cmp_less` 按数学真值比较异号整数；`std::in_range<T>(v)` 检查整数能否无损落入 `T` 的表示范围。
> - **都不能**传浮点 `double` `float`，也不允许传 `bool` 或字符类型（`char` 等）。

### 6. [机制追问] 有符号整数溢出能当成补码回绕吗？无符号整数呢？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - **无符号整数溢出**：标准保证按模 2^N 回绕（有定义，但常是逻辑 bug）。
> - **有符号整数溢出**：属于**未定义行为（UB）**，开启 `-O2` 优化后编译器可能直接删除依赖“溢出回绕”的判断逻辑。必须在运算前检查余量。

### 7. [易混辨析] “只要表达式里出现无符号数，结果就一定是无符号”对吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - **不对**。如果另一方是有符号类型、转换等级更高且能容纳该无符号类型的全部值（例如常见 64 位平台上的 `long long` 和 `uint32_t`），公共类型会保留为有符号的 `long long`；还有 `uint8_t` 提升为 `int` 也是有符号。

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

---

## 学习记录

- [ ] 我能从补码位级解释为什么 `-1 < 1u` 为 `false`，并分清整数提升与寻常算术转换两步流程。
- [ ] 我已掌握 `std::cmp_less`、`std::in_range`、`std::ssize` 与 `static_cast`，以及 C++17 的等价替代写法。
- [ ] 我已养成开启 `-Wsign-conversion -Wsign-compare`、宽乘前先升位宽、倒序循环不用 `size_t - 1` 的习惯。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-02_变量类型字面量后缀与花括号防窄化]]
- **下一课**　[[CPP-04_运算符优先级陷阱短路与求值顺序]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

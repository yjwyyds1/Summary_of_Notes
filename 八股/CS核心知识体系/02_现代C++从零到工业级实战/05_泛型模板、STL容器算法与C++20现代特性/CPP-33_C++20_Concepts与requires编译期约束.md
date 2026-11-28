---
id: CPP-33
title: C++20 Concepts 与 requires 编译期约束
aliases:
  - CPP-33
  - Concepts
  - requires子句
  - requires表达式
  - 编译期约束
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++20 - The Complete Guide Ch.3, Ch.4"
  - "ISO/IEC 14882:2020 (C++20) [temp.constr], [expr.prim.req]"
prerequisites:
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
  - "[[CPP-32_变参模板折叠表达式与if_constexpr]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - cpp20
  - concepts
  - requires
  - sfinae
---

# CPP-33：C++20 Concepts 与 requires 编译期约束

> [!abstract] 🧭 本课定位
> 学完本课，你能用 C++20 `concept` 与 `requires` 替代晦涩的 `std::enable_if`，把几百行模板报错压缩成 3 行精准提示，并实现自动分派的重载集合。
> - **上一课**：[[CPP-32_变参模板折叠表达式与if_constexpr]] ｜ **下一课**：[[CPP-34_constexpr_consteval与constinit体系]]
> - **跨学科联动**：[[CPP-38_C++20_Ranges惰性视图投影与dangling]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在 C++20 之前，模板参数是“无约束的鸭子类型”：只要传错了类型，编译器会一路钻进几层 STL 源码内部才报错，带来两个工程噩梦：

- **痛点 1：报错信息爆炸**。把不可排序的结构体传给 `std::sort`，错误往往直到模板展开第 5 层比较函数时才触发，终端瞬间刷出上百行嵌套堆栈，新人根本找不到真正的调用位置。
- **痛点 2：`std::enable_if`（SFINAE）签名可读性极差且互斥地狱**。为了限制类型，必须在返回类型或默认模板参数里塞满尖括号；更糟的是，想为特殊类型加一个“加速版重载”，就必须回头修改所有“通用版重载”，手动加上 `&& !is_fast_type` 来避免二义性。

C++20 引入的 **Concepts** 就像立在模板门口的**静态安检门**：

- 调用者在门口就要先过约束检查，不合格的类型当场用 3~5 行话指出“缺了哪个能力”，根本不进入函数体实例化。
- 检查完全在编译期完成，通过后约束信息彻底擦除，生成零额外开销的机器码。

> [!summary] ⚡ 核心结论
> 1. **Concept 是命名的编译期布尔谓词**：求值结果为 `true` 或 `false`，编译期校验通过后零运行时开销。
> 2. **分清两个 `requires`**：`requires` **子句**放在函数声明上，决定模板能否参与重载；`requires` **表达式**带花括号，用来探测一组语法、类型或条件是否成立。
> 3. **约束包含（Subsumption）**：若 `ConceptB = ConceptA && Extra`，满足 `B` 的重载严格强于 `A`，编译器自动选中 `B`，无需手写互斥否定条件。
> 4. **适用边界（何时不该用）**：Concepts 只能验证**语法合法性与编译期常量**，无法验证运行期语义（例如 `<` 是否真的满足严格弱序）；日常业务优先复用 `<concepts>` 标准库概念，避免满地写一次性 `requires requires`。

---

## 二、核心原理分步讲透

### 2.1 Concepts 约束检查与 Subsumption 裁决流水线

```mermaid
flowchart TD
    A["调用 func(x)"] --> B["收集同名函数模板候选集"]
    B --> C["计算每个候选的关联约束"]
    C --> D{"约束求值为 true?"}
    D -- "false" --> E["立即剔除候选 (不进入函数体实例化)"]
    D -- "true" --> F["进入可行重载集"]
    F --> G{"多个候选匹配度难分伯仲?"}
    G -- "否" --> H["直接选中唯一最佳候选"]
    G -- "是" --> I["展开为原子约束比较包含关系 (Subsumption)"]
    I --> J{"候选 A 严格包含候选 B?"}
    J -- "是" --> K["选中更强约束候选 A"]
    J -- "否" --> L["编译报错: ambiguous overload"]
```

当函数被调用时，编译器按以上流程分三步裁决：先过滤约束为 `false` 的候选；再对剩余候选做普通参数匹配；若出现平局，则比较约束的**包含关系（Subsumption）**，约束更具体的版本自动胜出。

### 2.2 分清 `requires` 子句与 `requires` 表达式的 4 类需求

初学者最容易晕在 `requires requires (...) { ... }` 这种“双 `requires`”写法上，其实两者职责完全不同：

- **第一个 `requires`（子句）**：开关门卫，后面必须接一个**编译期 `bool` 表达式**（比如 `std::integral<T>` 或一个 `requires` 表达式）。
- **第二个 `requires`（表达式）**：探测工具箱，写成 `requires(形参列表) { 需求1; 需求2; }`。括号里的形参**永远不会被真正构造或求值**，仅用于假设“如果有这样一个对象，下列写法合不合法”。

花括号内部支持 4 种截然不同的检查语法：

| 需求类别 | 语法示例 | 编译器到底检查什么？ |
| :--- | :--- | :--- |
| **1. 简单需求（Simple）** | `a + b;` | **只检查语法是否合法**，绝不计算表达式的真假值 |
| **2. 类型需求（Type）** | `typename T::value_type;` | 检查嵌套类型或模板特化 `Vec<T>` 是否存在且合法 |
| **3. 复合需求（Compound）** | `{ a + b } noexcept -> std::same_as<T>;` | 同时检查：表达式合法 + `noexcept` + 返回类型满足右侧 Concept |
| **4. 嵌套需求（Nested）** | `requires sizeof(T) >= 4;` | **必须再写一次 `requires`**，才会真正判断后面的布尔值是否为 `true` |

### 2.3 同一约束的 4 种书写位置与简写模板细节

C++20 允许把约束放在模板声明的 4 个不同位置，工程中按场景选用：

1. **前置 `requires` 子句**：`template <class T> requires std::integral<T> T add(T a, T b);`（适合多参数联合约束，如 `sizeof(T) == sizeof(U)`）。
2. **模板形参直接绑定**：`template <std::integral T> T add(T a, T b);`（最简洁清晰，替代 `typename T`）。
3. **尾置 `requires` 子句**：`template <class T> T add(T a, T b) requires std::integral<T>;`（最大威力是**约束类的普通非模板成员函数**）。
4. **简写函数模板**：`auto add(std::integral auto a, std::integral auto b);`（注意：**每个 `auto` 各自独立推导类型**，因此 `a` 为 `int`、`b` 为 `long` 也能编过！）。

### 2.4 约束包含（Subsumption）与原子约束同一性

为什么 `HashablePrintable` 能压过 `Printable`，而手写两次相同的 `std::is_integral_v<T>` 却会报二义性？

- **原因在于“原子约束同一性（Identity）”**：编译器判断两个条件是不是同一颗约束原子，**不看数学逻辑是否等价，只看它们在源码中的词法定义位置（AST 节点地址）是否相同**。
- **正确姿势**：把基础条件抽成命名 `concept Printable = ...;`，再让 `HashablePrintable = Printable<T> && ...;` 复用它。展开后两者指向同一颗原子节点，Subsumption 立即生效。

| 对比维度 | C++17 `std::enable_if` (SFINAE) | C++20 `Concepts` + `requires` |
| :--- | :--- | :--- |
| **代码可读性** | 污染返回类型或默认模板参数 | 独立语义契约，清晰直观 |
| **报错长度** | 数十至数百行模板实例化堆栈 | 3~5 行直指未满足的原子约束 |
| **重载优先级** | 无包含推导，必须手写互斥 `!` | 支持 **Subsumption**，强约束自动胜出 |
| **适用范围** | 函数模板、类模板特化 | 函数模板、类模板、**普通成员函数**、`auto` |

> [!note]- 🔎 进阶拓展：与 Java/Go 接口的区别及标准库条件特殊成员函数
> - **与 Java/Go Interface 的本质区别**：Interface 依赖虚表或 `itable` 实现**运行时动态多态**，不同实现类可以放进同一个容器；C++ Concepts 是**纯编译期静态契约**，无间接寻址开销，但也因此无法把不同具体类型混装进同一个 `std::vector<Printable>`（运行时多态仍需虚函数或 `std::variant`）。
> - **大幅简化类模板特殊成员函数**：在 C++20 前，要让 `Optional<T>` 只在 `T` 可拷贝时才保留拷贝构造，必须拆分 4 层复杂继承基类；现在只需一行 `Optional(const Optional&) requires std::copy_constructible<T> = default;`。

---

## 三、动手实践：分步拆解与可运行实验

本节把核心机制拆成 **3 个独立小实验**，每个实验代码仅 20 行左右，聚焦一个知识点。

### 环境准备：创建实验目录

**步骤 1：创建本课工作目录**

```bash
mkdir -p ~/cs-lab/cpp-33
```

- `mkdir`：创建目录命令。
- `-p`：若上级目录不存在则自动逐层创建，已存在时不报错。

**步骤 2：进入工作目录**

```bash
cd ~/cs-lab/cpp-33
```

- `cd`：切换当前目录到 `~/cs-lab/cpp-33`。

---

### 实验 1：复合需求与 Subsumption 自动重载分派

本实验用复合需求定义 `Printable` 与 `HashablePrintable`，验证同名函数如何零冲突地自动选择最匹配重载。

**步骤 1：编写 `exp1_subsumption.cpp`**

```cpp
#include <concepts>
#include <cstddef>
#include <functional>
#include <iostream>
#include <string>

// 复合需求：{ os << x } 必须合法，且返回类型必须严格等于 std::ostream&
template <typename T>
concept Printable = requires(std::ostream& os, const T& x) {
    { os << x } -> std::same_as<std::ostream&>;
};

// 复用 Printable<T>，共享同一原子约束节点以建立 Subsumption 包含关系
template <typename T>
concept HashablePrintable = Printable<T> && requires(const T& x) {
    { std::hash<T>{}(x) } -> std::convertible_to<std::size_t>;
};

void inspect(const Printable auto& x) {
    std::cout << "[Printable only] " << x << "\n";
}

void inspect(const HashablePrintable auto& x) {
    std::cout << "[Hashable+Printable] " << x << "\n";
}

struct CustomPoint {
    int x, y;
    friend std::ostream& operator<<(std::ostream& os, const CustomPoint& p) {
        return os << "(" << p.x << "," << p.y << ")";
    }
};

int main() {
    inspect(std::string("C++20")); // 同时满足两个，强约束自动胜出
    inspect(CustomPoint{3, 4});    // 未特化 std::hash，走弱约束版本
    return 0;
}
```

**步骤 2：编译实验 1**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_subsumption.cpp -o exp1_subsumption
```

- `-std=c++20`：Concepts 属于 C++20 核心特性，必须显式开启该标准（C++17 会报错）。
- `-O2`：开启二级优化。
- `-Wall -Wextra`：开启全面编译警告检查。
- `-o exp1_subsumption`：指定输出的可执行文件名称。

**步骤 3：运行实验 1 并解读输出**

```bash
./exp1_subsumption
```

**预期输出与关键字段解读**：

```text
[Hashable+Printable] C++20
[Printable only] (3,4)
```

- `[Hashable+Printable] C++20`：`std::string` 既能 `<<` 又有 `std::hash` 特化，因 `HashablePrintable` 包含 `Printable`，直接胜出，毫无二义性。
- `[Printable only] (3,4)`：`CustomPoint` 只重载了 `<<`，不满足 `HashablePrintable`，自动回退到基础版本。

---

### 实验 2：嵌套需求与布尔求值校验

本实验验证为什么在 `requires` 表达式内部检查布尔条件时，必须再写一次 `requires`。

**步骤 1：编写 `exp2_nested.cpp`**

```cpp
#include <concepts>
#include <iostream>

// 必须写第二个 requires 才会真正计算 sizeof(T) >= 4 的真假
template <typename T>
concept LargeIntegral = std::integral<T> && requires {
    requires sizeof(T) >= 4;
};

template <LargeIntegral T>
T double_val(T v) {
    return v * 2;
}

int main() {
    static_assert(LargeIntegral<int>, "int must satisfy LargeIntegral");
    static_assert(!LargeIntegral<short>, "short must be rejected");
    std::cout << "double_val(100) = " << double_val(100) << "\n";
    return 0;
}
```

- `static_assert(条件, 提示)`：在编译期直接断言 `LargeIntegral<int>` 为真、`LargeIntegral<short>` 为假，若不成立则立刻中止编译并打印提示。

**步骤 2：编译实验 2**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_nested.cpp -o exp2_nested
```

**步骤 3：运行实验 2 并解读输出**

```bash
./exp2_nested
```

**预期输出与关键字段解读**：

```text
double_val(100) = 200
```

- 两个 `static_assert` 在编译阶段静默通过，说明 `int`（4 字节）被放行、`short`（2 字节）被成功拦截。

> [!tip] 改一行小实验
> 把 `requires sizeof(T) >= 4;` 删掉前面的 `requires`，只留 `sizeof(T) >= 4;`，重新编译会立刻在 `static_assert(!LargeIntegral<short>)` 处报错——因为简单需求只检查 `sizeof(short) >= 4` 这句语法合不合法，对 `short` 也返回 `true`！

---

### 实验 3：约束类普通成员函数与简写模板参数独立推导

本实验演示如何用尾置 `requires` 局部禁用类的某一个成员函数，而不影响整个类的实例化。

**步骤 1：编写 `exp3_member.cpp`**

```cpp
#include <algorithm>
#include <concepts>
#include <cstddef>
#include <iostream>
#include <vector>

struct Point { int x, y; }; // 故意不提供 operator<，不支持排序

template <typename T>
class ContainerBox {
    std::vector<T> items_;
public:
    void push(T v) { items_.push_back(std::move(v)); }
    std::size_t size() const noexcept { return items_.size(); }

    // 仅当 T 支持全序比较时才开放 sort_items()
    void sort_items() requires std::totally_ordered<T> {
        std::sort(items_.begin(), items_.end());
    }
};

// 两个 auto 独立推导：a 为 int，b 为 double
auto add_mixed(std::integral auto a, std::floating_point auto b) {
    return static_cast<double>(a) + b;
}

int main() {
    ContainerBox<int> int_box;
    int_box.push(30);
    int_box.push(10);
    int_box.sort_items();
    std::cout << "int_box size = " << int_box.size() << "\n";

    ContainerBox<Point> pt_box;
    pt_box.push(Point{1, 2}); // Point 不可排序，但类本身和 push() 完全合法
    std::cout << "pt_box size  = " << pt_box.size() << "\n";
    std::cout << "add_mixed    = " << add_mixed(10, 2.5) << "\n";
    return 0;
}
```

**步骤 2：编译实验 3**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_member.cpp -o exp3_member
```

**步骤 3：运行实验 3 并解读输出**

```bash
./exp3_member
```

**预期输出与关键字段解读**：

```text
int_box size = 2
pt_box size  = 1
add_mixed    = 12.5
```

- `pt_box size = 1`：即使 `Point` 无法比较，`ContainerBox<Point>` 依然顺利实例化。
- 若在 `main()` 中强行调用 `pt_box.sort_items();`，编译器只会用 3~4 行提示 `constraints not satisfied for sort_items()`，绝不会展开 `std::sort` 内部几十行报错。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：在 `requires` 表达式里漏写嵌套 `requires`

- **原因**：`requires { expr; }` 默认是“简单需求”，仅检验语法是否成立，绝不判断表达式返回的布尔值是 `true` 还是 `false`。

```cpp
// ❌ 错误写法：对 char 和 short 同样返回 true，完全没起到拦截作用
template <typename T>
concept BadLarge = requires { sizeof(T) >= 4; };

// ✅ 正确写法：加上嵌套 requires，才真正校验布尔表达式是否为 true
template <typename T>
concept GoodLarge = requires { requires sizeof(T) >= 4; };
```

### 4.2 踩坑 2：重复手写匿名布尔表达式，导致 Subsumption 失效报二义性

- **原因**：编译器仅通过 AST 词法定义位置判定原子约束同一性，手写两遍一模一样的 `std::is_integral_v<T>` 仍算两颗不同的原子。

```cpp
// ❌ 错误写法：两颗不同原子约束，传入 int 时报 ambiguous overload
template <typename T> requires std::is_integral_v<T> void f(T);
template <typename T> requires std::is_integral_v<T> && (sizeof(T) >= 4) void f(T);

// ✅ 正确写法：提取为命名 concept 并合取，共享同一原子节点 MyInt<T>
template <typename T> concept MyInt = std::is_integral_v<T>;
template <typename T> concept BigInt = MyInt<T> && (sizeof(T) >= 4);
template <MyInt T>  void f(T);
template <BigInt T> void f(T);
```

### 4.3 踩坑 3：误以为简写模板里的多个 `auto` 会强制推导成同一个类型

- **原因**：`void add(std::integral auto a, std::integral auto b)` 等价于声明了两个独立的模板参数 `T1` 与 `T2`，允许传入 `(int, long long)`。若要求参数类型必须完全相同，应显式写成 `template <std::integral T> void add(T a, T b)`。

---

## 五、自测与面试追问

1. **代码里偶尔看到的 `requires requires (...) { ... }` 两个 `requires` 分别代表什么？为什么不建议直接这么写？**
2. **C++20 Concepts 和 Java/Go 的 Interface（接口）有什么本质区别？**
3. **Concepts 能用来约束类的普通非模板成员函数吗？这在 STL（如 `std::optional`）里解决了什么历史难题？**

> [!tip]- 💡 点击查看解析
> 1. **第一个是约束子句，第二个是匿名约束表达式**：第一个 `requires-clause` 期待后接编译期布尔值；第二个 `requires-expression` 原地构造一个匿名的编译期检查块。工程上应提取为命名 `concept`，否则既难读又无法触发 Subsumption。
> 2. **纯编译期静态契约 vs 运行时动态多态**：Java/Go Interface 依赖虚表或 `itable` 实现运行时多态；C++20 Concepts 完全在编译期检查，通过后彻底擦除，生成零间接开销机器码，但也因此不能把不同具体类型混装进同一个 `std::vector`。
> 3. **可以，且极大简化了条件特殊成员函数**：在 C++20 前，想让 `Optional<T>` 仅在 `T` 可拷贝时才保留拷贝构造，必须拆分 4 层复杂继承基类；现在只需一行 `Optional(const Optional&) requires std::copy_constructible<T> = default;`。

---

## 六、本课通关打卡

- [ ] 能清晰分辨 `requires` 子句、4 类 `requires` 表达式内部需求，以及 `requires requires` 的含义。
- [ ] 已独立编译运行 `exp1_subsumption.cpp`、`exp2_nested.cpp` 与 `exp3_member.cpp`，并完成“删掉嵌套 `requires` 触发 `static_assert` 失败”验证实验。
- [ ] 能用命名 Concept 合取构建带有 Subsumption 包含关系的双重载，并解释原子约束同一性原理。

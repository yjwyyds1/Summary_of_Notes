---
id: CPP-23
title: 四种显式类型转换与 RTTI 边界
aliases:
  - CPP-23
  - static_cast
  - dynamic_cast
  - const_cast
  - reinterpret_cast
  - RTTI
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 27"
  - "《Inside The C++ Object Model》Ch.7"
  - "《C++ Core Guidelines》ES.48, ES.49"
prerequisites:
  - "[[CPP-03_隐式转换整数提升与混合符号比较坑]]"
  - "[[CPP-10_指针引用与const三层只读边界]]"
  - "[[CPP-21_虚函数表vtable与vptr内存布局]]"
  - "[[CPP-22_纯虚接口类与对象切片内存截断防御]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - casting
  - rtti
  - dynamic-cast
  - strict-aliasing
---

# CPP-23：四种显式类型转换与 RTTI 边界

> [!abstract] 本课定位
> - **核心目标**：掌握 C++ 四种具名显式类型转换（`static_cast` `dynamic_cast` `const_cast` `reinterpret_cast`）各自解决的问题、编译期与运行期边界、多重继承偏移差异、`typeid` 与 RTTI 的底层约束，以及 C++20 `std::bit_cast` 如何替代危险的指针强转双关。
> - **先修**：[[CPP-03_隐式转换整数提升与混合符号比较坑]] · [[CPP-10_指针引用与const三层只读边界]] · [[CPP-21_虚函数表vtable与vptr内存布局]] · [[CPP-22_纯虚接口类与对象切片内存截断防御]]。
> - **本课暂不展开**：自定义类型转换运算符（`operator T()`）的隐式重载决议，以及跨动态库 ABI 异常与 RTTI 符号合并细节。
> - **上一课**：[[CPP-22_纯虚接口类与对象切片内存截断防御]] ｜ **下一课**：[[CPP-24_new_delete_placement_new与malloc区别]]

---

## 一、为什么放弃 C 风格强转 `(T)x`？

C 风格强转 `(int*)p` 就像一把没有标签的万能扳手：它能在编译期按固定优先级，悄悄尝试去除 `const`、做数值截断、做继承关系强转，甚至静默退化成底层的 `reinterpret_cast`。

这带来两个严重后果：

- **风险不可见**：多重继承下地址偏移算错了，编译器往往不会发出一句警告。
- **无法审查检索**：代码库里很难用搜索工具精准定位“哪几处做了危险的底层位模式强转”。

C++ 把强制转换拆成四个具名运算符。每次写下它们，其实都是在回答一个具体问题：

```mermaid
flowchart TD
    Q["我到底想转换什么？"]
    Q --> A["数值转换或已知继承关系"] --> A1["static_cast"]
    Q --> B["运行期查验多态真实类型"] --> B1["dynamic_cast"]
    Q --> C["仅增删 const volatile 限定"] --> C1["const_cast"]
    Q --> D["指针与整数或无关指针地址重解释"] --> D1["reinterpret_cast"]
    Q --> E["按位把值拷贝成等宽同平凡类型"] --> E1["std::bit_cast (C++20) 或 std::memcpy (C++17)"]
```

| 转换工具 | 检查时机 | 常见合法用途 | 核心风险 |
| :--- | :--- | :--- | :--- |
| `static_cast` | 编译期 | 数值转型、合法上行或已知下行转型、`void*` 还原 | 向下转型不验真伪，猜错即 UB |
| `dynamic_cast` | 运行期 | 多态类层次的安全下行或横向交叉转型 | 需虚函数与 RTTI；失败返空或抛异常 |
| `const_cast` | 编译期 | 增删 `const` `volatile` 访问限定 | 修改原定义为 `const` 的对象是 UB |
| `reinterpret_cast` | 编译期 | 指针与 `uintptr_t` 互转、原类型往返还原 | 多重继承错偏移、违反严格别名规则 |
| `std::bit_cast` | 编译期检查 | 等宽可平凡拷贝对象按位重新解释（C++20） | 结果仅代表本机端序，非网络线格式 |

工程里建议给 GCC Clang 加上 **`-Wold-style-cast`** 编译选项（常配合 `-Werror`）：只要源码出现 `(T)x` 就直接告警或报错，强迫每次转换都写明意图。

---

## 二、`static_cast`：编译期已知关系与数值转换

`static_cast<Target>(expr)` 是日常使用频率最高的转换。它只做**编译器在静态类型层面能认可**的转换，不生成运行期类型校验代码。

### 1. 数值转换的两个经典陷阱

- **先除后转，精度已丢**：`static_cast<double>(3 / 2)` 得到 `1.0`，因为 `3 / 2` 先按整数除法截断为 `1`。必须写成 `static_cast<double>(3) / 2` 才能得到 `1.5`。
- **先窄化再判范围，越界被掩盖**：把 `int x = 256` 转成 `std::uint8_t` 会回绕为 `0`。必须在**宽类型阶段**先完成范围校验，再执行 `static_cast` 收窄。

```cpp
#include <cstdint>  // std::uint8_t（无符号 8 位整数，范围 0..255）
#include <optional> // std::optional<T>（C++17：用 std::nullopt 表示转换失败，不与合法 0 混淆）

// 在源类型 int 上先完成边界检查，通过后再显式收窄为 uint8_t
std::optional<std::uint8_t> to_byte(int value) {
    if (value < 0 || value > 255) {
        return std::nullopt; // 拒绝负数和溢出值，避免 256 静默回绕成 0
    }
    return static_cast<std::uint8_t>(value);
}
```

### 2. 类层次转换与多重继承偏移修正

向上转型（`Derived*` 转 `Base*`）本身就可以隐式完成；向下转型（`Base*` 转 `Derived*`）时，`static_cast` **不会在运行期核实对象真实身份**，一旦基类指针其实指向另一个兄弟子类，后续解引用就是未定义行为。

不过在**多重继承**下，`static_cast` 有一项极其重要的本事：它知道子对象在完整对象里的真实内存布局，会**自动加上或减去常量字节偏移**。

```cpp
#include <cstdint>  // std::int64_t（固定 8 字节有符号整数）
#include <iostream> // std::cout

struct BaseA { std::int64_t a = 111; }; // 占偏移 0..7
struct BaseB { std::int64_t b = 222; }; // 在 Derived 中通常排在偏移 8..15
struct Derived : BaseA, BaseB {};

int main() {
    Derived obj;
    Derived* pd = &obj;

    // 正确：static_cast 识别多重继承关系，自动将指针地址向后偏移 +8 字节指向 BaseB 子对象
    BaseB* p_static = static_cast<BaseB*>(pd);

    // 错误：reinterpret_cast 原址重贴标签，地址未挪动，读取 b 实际读到了 BaseA::a 的字节！
    BaseB* p_bad = reinterpret_cast<BaseB*>(pd);

    std::cout << "pd       = " << pd << '\n';
    std::cout << "p_static = " << p_static << " b=" << p_static->b << '\n';
    std::cout << "p_bad    = " << p_bad    << " b=" << p_bad->b << '\n';
    return 0;
}
```

记住这个现象：`p_bad` 通常不会报任何编译警告，却把 `BaseA::a` 的 `111` 静默读成了 `BaseB::b`。这也是 C 风格强转在不小心退化时最隐蔽的杀手之一。

### 3. `static_cast` 做不到的事

- 不能去除 `const` 或 `volatile` 限定（必须用 `const_cast`）。
- 不能从**虚基类**向下转型到派生类（偏移在编译期不固定，必须用 `dynamic_cast`）。
- 不能在无继承关系的两个指针类型之间直接转换（例如 `int*` 转 `double*`）。
- 可以把任意对象指针安全转成 `void*` 并再 `static_cast` 转回**原本的真实类型**。

---

## 三、`dynamic_cast` 与 RTTI：运行期安全验身

当你手握多态基类指针或引用，无法在编译期证明它具体指向哪一个派生类时，需要借助 **RTTI（Run-Time Type Information，运行期类型信息）**。

### 1. `dynamic_cast` 的三个硬前提

1. 源类型必须是**多态类型**（至少包含一个虚函数，通常是最外层的 `virtual ~Base() = default;`）。
2. 编译器未关闭 RTTI（没有传 `-fno-rtti` 参数）。
3. 目标子对象在继承关系中是公开可访问的（否则返回失败）。

```mermaid
flowchart TD
    IN["多态基类对象指针或引用"]
    IN --> CHECK["查阅对象动态类型信息 (RTTI)"]
    CHECK -->|"匹配成功"| OK["返回调整偏移后的目标指针或引用"]
    CHECK -->|"匹配失败：指针版"| NP["返回 nullptr"]
    CHECK -->|"匹配失败：引用版"| EX["抛出 std::bad_cast"]
```

### 2. 指针版 vs 引用版：控制流差异

- **指针版** `dynamic_cast<Derived*>(base_ptr)`：不匹配是**正常分支**时使用（例如事件过滤器只关心成交事件）。失败返回 `nullptr`，非常适合配合 C++17 `if` 初始化语句写出紧凑安全的判断。
- **引用版** `dynamic_cast<Derived&>(base_ref)`：不匹配属于**违背接口契约**时使用。因为 C++ 中不存在“空引用”，失败只能抛出 `std::bad_cast`（定义在 `<typeinfo>`）。

```cpp
#include <iostream> // std::cout
#include <memory>   // std::unique_ptr、std::make_unique
#include <typeinfo> // std::bad_cast、typeid

struct Event {
    virtual ~Event() = default; // 至少一个虚函数，使 Event 成为多态类型并生成 RTTI
};

struct Trade : Event {
    int quantity = 7;
};

struct Cancel : Event {};

// 指针版：正常处理“不是 Trade”的分支；不依赖魔法数 -1，因为合法成交量可能为 0
void handle_event(const Event& ev) {
    // 传入 &ev（const Event*），返回 const Trade*；匹配失败时为 nullptr
    if (const auto* trade = dynamic_cast<const Trade*>(&ev)) {
        std::cout << "Trade qty=" << trade->quantity << '\n';
        return;
    }
    std::cout << "Not a Trade event\n";
}

int main() {
    std::unique_ptr<Event> e = std::make_unique<Cancel>();
    handle_event(*e); // 走 Not a Trade event 分支，不会解引用空指针

    // 引用版：没有空引用，失败必然抛出 std::bad_cast
    try {
        [[maybe_unused]] const auto& t = dynamic_cast<const Trade&>(*e);
    } catch (const std::bad_cast& ex) {
        std::cout << "bad_cast: " << ex.what() << '\n';
    }
    return 0;
}
```

### 3. `dynamic_cast` 还能做横向交叉转型（Cross-cast）

如果类 `ReadWrite` 同时继承了 `Reader` 与 `Writer`，手里拿着 `Reader*` 时，可以用 `dynamic_cast<Writer*>(reader_ptr)` 安全探测它是否同时也具备 `Writer` 子对象。这是 `static_cast` 完全做不到的。

### 4. `typeid` 与 `std::type_info`

`<typeinfo>` 提供 `typeid(expr)`，返回 `const std::type_info&`（支持 `==` 与 `!=` 比较）。注意两个笔试超高频坑：

- **`typeid(p)` vs `typeid(*p)`**：若 `Base* p = &derived;`，`typeid(p)` 查询的是**指针表达式本身的静态类型**（`Base*`）；只有 `typeid(*p)` 对多态对象的解引用（泛左值）查询时，才会去查运行期真实类型（`Derived`）。
- **空多态指针解引用**：对空的多态基类指针执行 `typeid(*p)` 会抛出 `std::bad_typeid`（普通 `*p` 读写仍是 UB，不要把这一特殊规则外推到别处）。
- **不要依赖 `name()` 字符串**：`typeid(T).name()` 返回的拼写格式由编译器实现决定（例如 GCC 返回修饰名 `5Trade`），不能当成持久化协议字段或跨平台标识。

### 5. `-fno-rtti` 编译选项的真实影响

嵌入式与游戏引擎常传 `-fno-rtti` 关闭 RTTI 元数据以减小二进制体积。此时：

- 向下和交叉 `dynamic_cast` 以及多态 `typeid(*p)` 会直接**编译报错**。
- 普通**虚函数调用不受任何影响**（vtable 派发不依赖 `type_info`）。

---

## 四、`const_cast`：只改访问路径，不改对象本质

`const_cast` 是唯一能增删 `const` 或 `volatile` 限定的转换运算符，它**不能改变基础数据类型**。

### 唯一合法写入前提：原对象本身不是 `const`

```cpp
// 情况 A（合法）：底层对象 x 本身是可修改的，view 只是临时只读观察路径
int x = 10;
const int& view = x;
const_cast<int&>(view) = 20; // OK：x 合法变为 20

// 情况 B（错误，未定义行为 UB）：原对象 y 定义时就是 const
const int y = 10;
// const_cast<int&>(y) = 20; // ❌ 严重错误！y 可能位于只读页或被编译器常量折叠为 10
```

常见合法用途只有两类：

1. **对接老旧 C 接口**：已知对方实际只读不写，或确定传入的底层缓冲区本身可写，只是旧函数签名漏写了 `const`。
2. **成员函数复用（Scott Meyers 惯用法）**：让非 `const` 重载先给 `*this` 加上 `const` 调用 `const` 版本，再对返回的 `const T&` 用 `const_cast` 去掉 `const`（切忌反过来让 `const` 版本去调非 `const` 版本，因为原对象可能真的为 `const`）。

---

## 五、`reinterpret_cast` 与 C++20 `std::bit_cast`

`reinterpret_cast` 执行极低层次的比特或地址重解释。它不产生新对象，也不保证对齐和对象寿命。

### 1. 合法的典型用途

- 指针转成 `std::uintptr_t`（`<cstdint>`）做地址打印或对齐检查，再转回原指针类型。
- 指针转为 `std::byte*`（`<cstddef>`，C++17）或 `unsigned char*` `char*` 按字节观察对象表示。
- 指针转成其他指针类型后，**不经中间类型解引用**，直接再还原回原类型。

### 2. 严格别名规则（Strict Aliasing）与浮点位读取

编译器在 `-O2` 等优化级别下，默认假设不同类型的指针（除 `char` `unsigned char` `std::byte` 之外）**不会指向同一对象**。直接通过强转后的无关指针读写是未定义行为：

```cpp
#include <bit>     // std::bit_cast（C++20）
#include <cstdint> // std::uint32_t
#include <cstring> // std::memcpy（C++17 通用安全写法）

float f = -2.5f;

// ❌ 错误（违反严格别名规则，UB，-O2 下可能算出错值）
// std::uint32_t bad_bits = *reinterpret_cast<std::uint32_t*>(&f);

// ✅ C++17 通用正解：用 std::memcpy 拷入全新对象（现代编译器会优化为单条寄存器指令）
std::uint32_t bits17 = 0;
static_assert(sizeof(bits17) == sizeof(f));
std::memcpy(&bits17, &f, sizeof(f));

// ✅ C++20 现代正解：要求 sizeof(To) == sizeof(From) 且两者都可平凡拷贝，支持 constexpr
constexpr auto bits20 = std::bit_cast<std::uint32_t>(-2.5f); // IEEE-754: 0xc0200000
```

注意：`std::bit_cast` 与 `std::memcpy` 得到的都是**本机字节序表示**；写入文件或跨网络发送时仍需明确固定宽度与端序（大端或小端）。

---

## 六、设计反思：什么时候不该用 `dynamic_cast`？

如果你发现代码里出现了一长串 `if (dynamic_cast<A*>(p)) ... else if (dynamic_cast<B*>(p)) ...`，通常是设计信号：

- **每种事件都要回答同一个问题**（如计算费用、生成摘要）：把动作放进基类**虚函数接口**，新增派生类时不用改调用方。
- **只有一个可选分析器关心某一特定子类**：用 `dynamic_cast<const Trade*>(&ev)` 指针形式表达“不匹配即忽略”最清晰。

---

## 七、扩展案例与易错对照

以下折叠块保留本课对应的补充辨析与锚点，需要核对具体变体时展开即可。

### P024

> [!note]- 可选补充（P024）：`typeid(p)` 与 `typeid(*p)` 以及空多态指针
> - 设 `struct Base { virtual ~Base() = default; }; struct Leaf : Base {}; Leaf obj; Base* p = &obj;`。
> - `typeid(p) == typeid(Base*)`（指针表达式本身取静态类型）；`typeid(*p) == typeid(Leaf)`（多态泛左值取动态类型）。
> - 若 `p == nullptr`，`typeid(*p)` 抛出 `std::bad_typeid`；若去掉 `Base` 的所有虚函数，`typeid(*p)` 退回编译期静态结果 `Base`，也不再抛异常。

### P055

> [!note]- 可选补充（P055）：收窄转换前的范围校验顺序
> - 目标范围是 `0..255` 时，必须在 `int` 上先判断 `x < 0 || x > 255`，再执行 `static_cast<std::uint8_t>(x)`。
> - 反例：若先收窄再判断，输入 `256` 会先回绕成 `0`，后续检查再也区分不开合法 `0` 与越界 `256`。

### P056

> [!note]- 可选补充（P056）：`static_cast<double>(n / d)` 与 `static_cast<double>(n) / d`
> - 对 `n = 3, d = 2`：前者先整数相除得 `1`，转 `double` 仍为 `1.0`；后者先升为 `double` 再除，得 `1.5`。
> - 写平均值函数时，除了把分子转浮点，还应先检查 `d == 0` 或容器为空。

### P057

> [!note]- 可选补充（P057）：`const_cast` 只去观察限定，不改变对象自身可写性
> - `int value = 2; const int& view = value; const_cast<int&>(view) = 5;` 合法，最终 `value == 5`。
> - 若 `value` 本身声明为 `const int value = 2;`，去常后写入是 UB。

### P058

> [!note]- 可选补充（P058）：`dynamic_cast` 指针版与引用版失败路径
> - 指针版 `dynamic_cast<D*>(&b)` 失败返回 `nullptr`，适合正常不匹配分支。
> - 引用版 `dynamic_cast<D&>(b)` 没有空引用，失败必抛 `std::bad_cast`，须在合适边界捕获处理。

### P059

> [!note]- 可选补充（P059）：`reinterpret_cast` 地址往返 vs 跨类型读取
> - 把 `&value` 转成 `std::byte*` 再原样转回 `int*`，不经中间类型读写时，地址一致且读取原值合法。
> - 地址相同不代表可以跳过对齐、寿命和严格别名规则直接按无关类型解引用。

---

## 八、记忆锚点速记卡

- **一句话分工**：`static` 管已知关系与数值，`dynamic` 管运行期验身，`const` 管访问限定，`reinterpret` 管地址重解释，`bit_cast` 管等宽按位复制。
- **三个高频陷阱**：
  1. 多重继承下 `reinterpret_cast` 不改地址偏移，`static_cast` 自动调整。
  2. `typeid(p)` 看指针静态类型，`typeid(*p)` 才查多态动态类型。
  3. `const_cast` 写入前，原对象本身必须非常量定义。
- **两个编译开关**：`-Wold-style-cast` 禁 C 风格强转；`-fno-rtti` 禁用 `dynamic_cast` 和动态 `typeid`，不影响普通虚函数。

更多基础类型与头文件契约见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]（官方参考：[static_cast](https://en.cppreference.com/w/cpp/language/static_cast) · [dynamic_cast](https://en.cppreference.com/w/cpp/language/dynamic_cast)）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] C++ 为什么推荐四种具名转换，而不是 C 风格强转 `(T)x`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> C 风格强转会在编译期隐式尝试多种转换甚至退化为 `reinterpret_cast`，难以区分意图、难以全局搜索审计，且在多重继承错偏移等场景下无警告。四种具名转换各自收窄权限：除 `dynamic_cast` 外通常无额外运行期指令开销。

### 2. [基础必答] `dynamic_cast` 向下转型的前提是什么？指针版和引用版失败分别怎样处理？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 前提是源基类至少有一个虚函数（多态类型）、未开启 `-fno-rtti`、且目标子对象公开可访问。指针版失败返回 `nullptr`（适合正常分支探测）；引用版因没有空引用，失败抛出 `std::bad_cast`（`<typeinfo>`）。

### 3. [易混辨析] 多重继承下，`static_cast<BaseB*>(pd)` 与 `reinterpret_cast<BaseB*>(pd)` 有何区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 假设 `Derived : BaseA, BaseB`，`BaseB` 子对象相对首地址有正偏移。`static_cast` 会根据继承布局自动加上偏移量指向正确子对象；`reinterpret_cast` 原址强贴标签不改地址，读取 `BaseB` 成员时实际会读错 `BaseA` 的内存。

### 4. [易混辨析] `typeid(p)` 和 `typeid(*p)` 有何区别？对空指针写 `typeid(*p)` 会怎样？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `typeid(p)` 查询的是指针变量本身的静态类型（如 `Base*`）；只有 `typeid(*p)` 且 `Base` 为多态类型时才会查询运行期真实对象类型（如 `Derived`）。若多态基类指针 `p` 为空，`typeid(*p)` 会抛出 `std::bad_typeid`（非多态类型则不解引用，静态得到 `Base`）。

### 5. [高频踩坑] `const_cast` 去掉 `const` 后修改值一定安全吗？有哪些典型合法用途？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不一定。`const_cast` 只改变访问路径的限定，不改变对象本身的属性；若原对象定义时就是 `const`，写入属于未定义行为（可能段错误或读到常量折叠旧值）。典型合法用途是对接签名漏写 `const` 的旧 C API（原对象本身非 `const`），以及让非 `const` 成员函数复用 `const` 成员函数实现。

### 6. [机制追问] 为什么 `*reinterpret_cast<uint32_t*>(&f)` 读取浮点数位模式是 UB？C++17 和 C++20 分别怎么写？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 违反严格别名规则（Strict Aliasing）：优化器假设 `float*` 与 `uint32_t*` 不指向同一内存（除 `char` `unsigned char` `std::byte` 外）。C++17 用 `std::memcpy`（`<cstring>`）拷入同宽整数；C++20 用 `std::bit_cast<std::uint32_t>(f)`（`<bit>`），要求等长且均满足 `trivially_copyable`，还支持 `constexpr`。

### 7. [工程边界] 编译选项 `-fno-rtti` 会禁用哪些功能？普通虚函数会受影响吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `-fno-rtti` 禁止生成 `type_info` 元数据，因此向下/交叉 `dynamic_cast` 和多态 `typeid(*p)` 会编译报错；普通虚函数调用只依赖虚表函数指针，**不受影响**。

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

- **上一课**　[[CPP-22_纯虚接口类与对象切片内存截断防御]]
- **下一课**　[[CPP-24_new_delete_placement_new与malloc区别]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

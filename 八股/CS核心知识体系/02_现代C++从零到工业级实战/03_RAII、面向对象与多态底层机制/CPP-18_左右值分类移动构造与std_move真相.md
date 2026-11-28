---
id: CPP-18
title: 左右值分类、移动构造与 std::move 真相
aliases:
  - CPP-18
  - 左右值
  - 值类别
  - std::move
  - 移动语义
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective Modern C++》Item 23, 25"
  - "《C++ Move Semantics - The Complete Guide》Ch.1-4"
  - "《C++ Primer (5th)》Ch.13.6"
prerequisites:
  - "[[CPP-17_析构拷贝控制与三五零法则]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - value-categories
  - move-semantics
  - std-move
  - interview-high-freq
---

# CPP-18：左右值分类、移动构造与 std::move 真相

> [!abstract] 🧭 本课定位
> 学完本课，你能用双轴精确区分 5 种值类别，彻底看穿 `std::move` 在编译期和运行时的真相，并避开漏写 `noexcept`、`const` 退化拷贝以及破坏 NRVO 等高频陷阱。
> - **上一课**：[[CPP-17_析构拷贝控制与三五零法则]] ｜ **下一课**：[[CPP-19_运算符重载规范与C++20三路比较]]
> - **跨学科联动**：[[CPP-29_临时对象延长与RVO_NRVO必消拷贝]] · [[CPP-17_析构拷贝控制与三五零法则]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 痛点：`std::vector` 扩容和函数按值返回时的“无效搬家”

在 C++11 之前，假设 `std::vector<std::string>` 存了 50 万条长字符串。当它容量不足需要扩容搬迁时，老旧的堆内存马上就要被释放了，但 C++98 无法在类型系统里区分“还要长期使用的对象”和“马上销毁的临时对象”。

于是它只能像**“为了搬家把旧房一砖一瓦复制一栋新房，搬进去之后立刻把旧房炸掉”**：老老实实逐个 `malloc` 新内存、`memcpy` 拷贝内容、再 `free` 掉旧内存，白白浪费 $O(N)$ 的时间与内存带宽。

### 1.2 直观洞察：把“门牌和钥匙”直接过户

C++11 提出了一个极其朴素的优化思路：对于马上要销毁的右值对象，**根本不用复制房间里的家具，直接把它的堆指针 `ptr_`、`size_`、`cap_` 抄到新对象里，再把源对象的指针置空即可**。

于是 $O(N)$ 的堆分配与深拷贝被降维成 $O(1)$ 的几条寄存器赋值。而 `std::move` 的唯一工作，就是替你向编译器表态：“我手里这个有名字的变量我也不要了，**允许你把它当成将亡对象偷走资源**。”

> [!summary] ⚡ 核心结论
> 1. **值类别的双轴正交划分**：按“有身份（可寻址）”和“可移动（资源可窃取）”两个维度，划分出 **lvalue**（有身份、不可移）、**xvalue**（有身份、可移）、**prvalue**（无身份、可移）。
> 2. **`std::move` 运行时不移动任何字节**：它只是编译期的 `static_cast<remove_reference_t<T>&&>` 类型强转，开启优化后生成 **0 条机器指令**；真正偷指针的是类的**移动构造函数 / 移动赋值运算符**。
> 3. **具名右值引用本身是左值**：凡是有名字的变量（哪怕类型声明成 `std::string&& s`），作为表达式使用时的值类别依然是 **lvalue**；向下传递时必须再包一层 `std::move(s)`。
> 4. **移动构造必须标 `noexcept`**：否则 `std::vector` 扩容时为了守住强异常安全底线，会通过 `std::move_if_noexcept` 主动放弃移动、退回深拷贝。

---

## 二、核心原理分步讲透

### 2.1 C++11 五大值类别树形图与三步快判法

值类别**描述的是表达式（Expression），而不是变量的类型**。记住两个正交属性：**Identity（有内存地址身份）** 与 **Movable（资源可被安全窃取）**：

```mermaid
flowchart TD
    E["Expression (表达式)"] --> GL["glvalue: 有身份 Identity (lvalue + xvalue)"]
    E --> RV["rvalue: 可移动 Movable (xvalue + prvalue)"]
    GL --> LV["lvalue: 有身份, 不可移 (变量名 x, 字符串字面量, ++i)"]
    GL --> XV["xvalue: 有身份, 且可移 (std::move(x), 返回 T&& 的调用)"]
    RV --> XV
    RV --> PRV["prvalue: 无身份, 可移 (42, i++, 按值返回 T 的函数调用)"]
```

**三步快判任意表达式的值类别：**
1. **能否对它取地址 `&expr`？** 不能（如 `42`、`a + b`、`i++`、按值返回 `Widget` 的调用）→ **prvalue（纯右值）**。
2. **能取地址，但被显式标记为“将亡可偷”？** 如 `std::move(x)`、返回 `T&&` 的函数调用、或访问右值对象的非静态成员 `Widget("a").name` → **xvalue（将亡值）**。
3. **其余一切有持久地址的实体**：所有具名变量（哪怕类型写着 `int&& r`）、返回左值引用 `T&` 的调用（`++i`、`vec[0]`）、字符串字面量 `"hello"`（存在 `.rodata` 只读数据段，全程有固定地址）→ **lvalue（左值）**。

### 2.2 为什么 `std::move` 既能接收左值又能接收右值，且本身零开销？

下面这段就是标准库里 `std::move` 的核心源码真相：

```cpp
template <typename T>
constexpr std::remove_reference_t<T>&& move(T&& t) noexcept {
    return static_cast<std::remove_reference_t<T>&&>(t);
}
```

1. **为什么形参写 `T&&`？** 因为在函数模板中发生类型推导时，`T&&` 是**转发引用（万能引用）**：
   - 传入左值 `std::string s` 时，`T` 被推成 `std::string&`，引用折叠后形参变成 `std::string& t`。
   - 传入右值时，`T` 被推成 `std::string`，形参变成 `std::string&& t`。
2. **为什么返回 `remove_reference_t<T>&&`？** 它把 `T` 身上可能带的 `&` 剥干净，强行转成右值引用 `std::string&&` 返回——返回值是一个不具名的 `T&&`，恰好满足 **xvalue** 定义！
3. **为什么底层零开销？** 整个函数只有一条 `static_cast`，在 `-O2` 下完全内联消除，**不拷贝也不清零任何内存**；如果后续没有匹配到移动构造函数，`s` 原封不动留在原地。

### 2.3 引用绑定表与“具名右值引用是左值”的原因

| 实参表达式类型 | `T&` | `const T&` | `T&&` | `const T&&` | 最终匹配的重载版本 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| 非 `const` 左值 `x` | ✅ | ✅ | ❌ | ❌ | 拷贝构造 `T(const T&)` |
| `const` 左值 `cx` | ❌ | ✅ | ❌ | ❌ | 拷贝构造 `T(const T&)` |
| 非 `const` 右值 `std::move(x)` | ❌ | ✅ | ✅ | ✅ | **移动构造 `T(T&&)`**（优先精确匹配） |
| `const` 右值 `std::move(cx)` | ❌ | ✅ | ❌ | ✅ | **静默退化为拷贝构造 `T(const T&)`** |

注意两件极其重要的事：
- **为什么 `void sink(std::string&& s)` 里面的 `s` 是左值？** 因为 `s` 有名字，在函数体内可能被连用好几行。如果第一行 `std::string a = s;` 就自动把 `s` 掏空，第二行 `log(s)` 就炸了！所以标准规定：**有名字就意味着有后续生命，必须用 `std::move(s)` 显式授权最后一次使用把它掏空**。
- **为什么移动构造必须标 `noexcept`？** `std::vector` 扩容搬迁旧元素时，假设搬到第 4 个元素突然抛出异常：如果是拷贝，旧内存完好，直接销毁新内存即可回滚（强异常安全）；如果是**可能抛异常的移动**，前 3 个旧元素已被掏空，根本回不去！因此 `std::vector` 使用 `std::move_if_noexcept`：**只有移动构造承诺 `noexcept`（或该类型不可拷贝）时才敢移动，否则宁愿退回深拷贝**。

```mermaid
flowchart LR
    subgraph Before ["移动前 (src 持有 1MB 堆块)"]
        S0["栈上 src: ptr_=0x7f00, size_=1MB"] --> H0["堆块 0x7f00: huge payload"]
    end
    subgraph After ["std::string dst = std::move(src) 后 (0 次堆分配)"]
        S1["栈上 src (moved-from): ptr_=nullptr, size_=0"]
        D1["栈上 dst (新拥有者): ptr_=0x7f00, size_=1MB"] --> H1["同一堆块 0x7f00: huge payload"]
    end
```

> [!note]- 🔎 进阶拓展：SSO 短字符串移动、万能引用辨析与 Moved-From 规范
> - **SSO 短字符串移动的真相**：当 `std::string` 长度较短（例如 GCC/Clang 下 $\le 15$ 或 $22$ 字节）处于栈上短字符串优化（SSO）模式时，没有堆指针可偷。移动构造会在栈上拷贝这十几个内联字节并把源长度置 0，依然很快且 0 次堆分配。
> - **万能引用 vs `std::vector<T>::push_back(T&&)`**：只有**函数自身模板类型推导**时的 `T&&` 或 `auto&&` 才是万能引用；类模板 `vector<T>` 实例化为 `vector<string>` 时 `T` 早已确定，因此 `push_back(T&&)` 是纯右值引用，而 `emplace_back(Args&&...)` 才是万能引用（配合 `std::forward<Args>(args)...` 完美转发）。
> - **Moved-From 对象的合法操作**：标准库对象被移动走之后处于“**有效但未指定状态（valid but unspecified）**”——所有类不变量依然完好，可以安全析构、重新赋值（`v = new_v`）或调用无前置条件的方法（如 `.clear()`、`.empty()`）；但严禁直接调用有前置条件的方法（如 `.front()`、`v[0]`）。

---

## 三、动手实践：分步拆解与可运行实验

请按顺序完成以下 3 个独立短实验，逐一在终端实测本课的每一条核心规律。

### 3.1 准备实验目录

**步骤 1：创建本课专属实验目录**

```bash
mkdir -p ~/cs-lab/cpp-18
```

- `mkdir -p`：递归创建目录 `~/cs-lab/cpp-18`，若已存在不报错。

**步骤 2：进入实验目录**

```bash
cd ~/cs-lab/cpp-18
```

---

### 3.2 实验 1：证明 `noexcept` 决定 `std::vector` 扩容走移动还是深拷贝

把下面的代码保存为 `exp1_noexcept_realloc.cpp`：

```cpp
#include <iostream>
#include <string>
#include <utility>
#include <vector>

template <bool IsNoexcept>
struct Widget {
    std::string name;
    explicit Widget(std::string n) : name(std::move(n)) {}
    Widget(const Widget& other) : name(other.name) {
        std::cout << "  [CopyCtor] " << name << "\n";
    }
    Widget(Widget&& other) noexcept(IsNoexcept)
        : name(std::move(other.name)) {
        std::cout << "  [MoveCtor noexcept=" << IsNoexcept << "] " << name << "\n";
    }
};

int main() {
    std::cout << "--- 1. vector realloc WITHOUT noexcept ---\n";
    std::vector<Widget<false>> v1;
    v1.reserve(1);        // 容量设为 1，保证第 2 次 emplace_back 必触发扩容搬迁
    v1.emplace_back("A");
    v1.emplace_back("B"); // 搬迁旧元素 "A"

    std::cout << "--- 2. vector realloc WITH noexcept ---\n";
    std::vector<Widget<true>> v2;
    v2.reserve(1);
    v2.emplace_back("A");
    v2.emplace_back("B"); // 搬迁旧元素 "A"
    return 0;
}
```

**步骤 1：编译 `exp1_noexcept_realloc.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_noexcept_realloc.cpp -o exp1
```

- `-std=c++20`：启用 C++20 标准。
- `-O2`：开启二级优化（注意移动优化效果并非因为 `-O2`，即便 `-O0` 下 `move_if_noexcept` 行为也完全一致）。
- `-Wall -Wextra`：开启常见警告。
- `-o exp1`：输出可执行文件 `exp1`。

**步骤 2：运行 `exp1` 观察扩容搬迁日志**

```bash
./exp1
```

**预期输出与关键字段解读：**

```text
--- 1. vector realloc WITHOUT noexcept ---
  [CopyCtor] A
--- 2. vector realloc WITH noexcept ---
  [MoveCtor noexcept=1] A
```

- 第 1 组 `Widget<false>` 搬迁 `"A"` 时退化成了 `[CopyCtor]`；第 2 组只改了一个 `noexcept(true)`，立刻切换为 `[MoveCtor]`！

---

### 3.3 实验 2：验证具名右值引用是左值，及 `const` 对象静默退化拷贝

把下面的代码保存为 `exp2_named_rref_and_const.cpp`：

```cpp
#include <iostream>
#include <string>
#include <utility>

struct Box {
    std::string data;
    explicit Box(std::string d) : data(std::move(d)) {}
    Box(const Box& o) : data(o.data) { std::cout << "  [CopyCtor] " << data << "\n"; }
    Box(Box&& o) noexcept : data(std::move(o.data)) { std::cout << "  [MoveCtor] " << data << "\n"; }
};

void sink(std::string&& s) {
    // s 的类型虽然是 std::string&&，但它有名字 -> 表达式值是 lvalue！
    std::string a = s;            // 拷贝构造：s 的内容依然保持 "hello_long_string"
    std::cout << "after a=s, s.empty=" << s.empty() << "\n";
    std::string b = std::move(s); // std::move(s) 是 xvalue -> 触发移动，s 被掏空
    std::cout << "after move(s), b=" << b << ", s.empty=" << s.empty() << "\n";
}

int main() {
    std::cout << "--- 1. named rvalue ref is lvalue ---\n";
    sink(std::string("hello_long_string_payload"));

    std::cout << "--- 2. const + std::move trap ---\n";
    const Box cb("ConstBox");
    Box copy_cb = std::move(cb); // std::move(cb) 返回 const Box&&，无法绑定 Box&&，静默匹配 CopyCtor!
    return 0;
}
```

**步骤 1：编译并运行 `exp2_named_rref_and_const.cpp`**

```bash
g++ -std=c++20 -Wall -Wextra exp2_named_rref_and_const.cpp -o exp2
```

```bash
./exp2
```

**预期输出与关键字段解读：**

```text
--- 1. named rvalue ref is lvalue ---
after a=s, s.empty=0
after move(s), b=hello_long_string_payload, s.empty=1
--- 2. const + std::move trap ---
  [CopyCtor] ConstBox
```

- `std::string a = s;` 之后 `s.empty()` 仍为 `0`（false），证明 `s` 作为左值被拷贝了；直到 `std::move(s)` 后 `s.empty()` 才变成 `1`。
- `std::move(cb)` 没有报任何警告，却在运行时打印了 `[CopyCtor] ConstBox`。

---

### 3.4 实验 3：实测 `return std::move(local)` 破坏 NRVO 与 `-Wpessimizing-move`

把下面的代码保存为 `exp3_nrvo_pessimizing.cpp`：

```cpp
#include <iostream>
#include <string>
#include <utility>

struct Heavy {
    std::string payload;
    explicit Heavy(std::string p) : payload(std::move(p)) { std::cout << "  [Ctor]\n"; }
    Heavy(const Heavy&) { std::cout << "  [CopyCtor]\n"; }
    Heavy(Heavy&&) noexcept { std::cout << "  [MoveCtor]\n"; }
    ~Heavy() { std::cout << "  [Dtor]\n"; }
};

Heavy make_good() {
    Heavy h("good");
    return h;            // 允许 NRVO：直接在调用者栈帧构造，0 拷贝 0 移动
}

Heavy make_bad() {
    Heavy h("bad");
    return std::move(h); // 强行变成 xvalue，破坏 NRVO！
}

int main() {
    std::cout << "--- make_good (NRVO) ---\n";
    Heavy g = make_good();
    std::cout << "--- make_bad (std::move broke NRVO) ---\n";
    Heavy b = make_bad();
    return 0;
}
```

**步骤 1：开启 `-Wpessimizing-move` 编译 `exp3_nrvo_pessimizing.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra -Wpessimizing-move exp3_nrvo_pessimizing.cpp -o exp3
```

- `-Wpessimizing-move`：检测“写了 `std::move` 反而阻止编译器拷贝省略（NRVO）”的负优化警告开关（GCC/Clang 的 `-Wall` 已包含它，这里显式写出）。

**预期编译警告解读：**

编译器会精准指出 `moving a local object in a return statement prevents copy elision [-Wpessimizing-move]`。

**步骤 2：运行 `exp3` 对比构造/移动次数**

```bash
./exp3
```

**预期输出解读：**

```text
--- make_good (NRVO) ---
  [Ctor]
--- make_bad (std::move broke NRVO) ---
  [Ctor]
  [MoveCtor]
  [Dtor]
  [Dtor]
  [Dtor]
```

看 `make_good`：整个过程只有 1 次 `[Ctor]`，连移动都没发生；而 `make_bad` 因为多余的 `std::move(h)`，硬生生多跑了 1 次 `[MoveCtor]` 和 1 次 `[Dtor]`！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：对局部返回值写 `return std::move(local);`

```cpp
// ❌ 错误写法：返回表达式不是单纯的变量名，直接剥夺 NRVO 资格
std::vector<int> build_bad() {
    std::vector<int> res(1000, 1);
    return std::move(res); // 强迫多一次移动构造 + 析构
}

// ✅ 正确写法：直接 return 变量名；能 NRVO 则 0 开销，不能 NRVO 时标准也会自动隐式移动
std::vector<int> build_good() {
    std::vector<int> res(1000, 1);
    return res;
}
```

### 4.2 踩坑 2：手写移动构造时对内部成员漏写 `std::move`

```cpp
// ❌ 错误写法：形参 other 虽然类型是 FastMsg&&，但在初始化列表中是有名字的左值！
struct BadMsg {
    std::string body;
    BadMsg(BadMsg&& other) noexcept : body(other.body) {} // 实际调用了 string 的拷贝构造！
};

// ✅ 正确写法：必须显式写 std::move(other.body) 把成员也转成右值
struct GoodMsg {
    std::string body;
    GoodMsg(GoodMsg&& other) noexcept : body(std::move(other.body)) {}
};
```

### 4.3 踩坑 3：Use-After-Move（移动之后继续读取原对象）

```cpp
// ❌ 错误写法：msg 已被掏空处于“有效但未指定状态”，后面打印日志会输出空串或残缺数据
queue.push(std::move(msg));
log_info("pushed: " + msg);

// ✅ 正确写法：先读后移，把 std::move 放在对象生命期的最后一刻
log_info("pushed: " + msg);
queue.push(std::move(msg));
```

---

## 五、自测与面试追问

1. 一个被移动走（moved-from）的标准库容器（如 `std::vector<int>`），之后还能调用 `.clear()` 或重新赋值吗？能否直接访问 `v[0]`？
2. 为什么字符串字面量 `"hello"` 是 **lvalue**，而整数字面量 `42` 和后置 `i++` 是 **prvalue**？
3. 函数模板 `template <typename T> void f(T&& x)` 与类模板成员函数 `std::vector<T>::push_back(T&& x)` 中的 `T&&`，哪个是万能引用？应该分别配合什么工具函数？

> [!tip]- 💡 点击查看解析
> 1. **可以安全 `.clear()` 或重新赋值，但严禁访问 `v[0]`**。标准库对象被移动后处于“**有效但未指定状态（valid but unspecified）**”——所有类不变量依然完好（可安全析构、重新赋值 `v = new_v`、调用无前置条件的 `.clear()`/`.empty()`）；但 `v.size()` 未必非零，因此禁止调用 `.front()`、`v[0]` 等有前置条件的方法。
> 2. **存储期与可寻址性不同**。`42` 是直接编码在机器指令里的立即数，`i++` 产生的是没有持久地址的临时旧值副本，都不能取地址，因此都是 **prvalue**；而 `"hello"` 存放在二进制文件 `.rodata` 只读数据段，程序运行全程有固定内存地址（`&"hello"` 完全合法），因此是 **lvalue**。
> 3. **前者是万能引用，后者是纯右值引用**。`template <typename T> void f(T&&)` 在调用时发生函数模板类型推导，是万能引用（内部配合 `std::forward<T>(x)` 保持原本左右值属性）；而 `vector<T>::push_back(T&&)` 在实例化 `vector<string>` 时 `T` 早已固定，调用时不再推导，因此只是普通右值引用（内部直接用 `std::move(x)`）。

---

## 六、本课通关打卡

- [ ] 能用“有身份（Identity）”和“可移动（Movable）”双轴精确区分 lvalue / xvalue / prvalue
- [ ] 已在本地分步跑通 `exp1`、`exp2`、`exp3`，亲眼验证 `noexcept` 改变 `vector` 扩容、`const` 静默拷贝与 `-Wpessimizing-move`
- [ ] 牢记绝不对局部返回值写 `return std::move(local)`，也不对 `const` 对象调用 `std::move`

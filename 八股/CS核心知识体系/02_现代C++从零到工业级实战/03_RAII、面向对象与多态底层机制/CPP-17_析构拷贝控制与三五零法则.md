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
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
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

# CPP-17：析构、拷贝控制与三/五/零法则

> [!abstract] 🧭 本课定位
> 学完本课，你能看穿编译器合成/抑制 6 个特殊成员函数的底层规则，用“零法则”统领日常业务开发，并用 Copy-and-Swap 写出强异常安全的五法则资源类。
> - **上一课**：[[CPP-16_class封装类不变量初始化列表与explicit]] ｜ **下一课**：[[CPP-18_左右值分类移动构造与std_move真相]]
> - **跨学科联动**：[[CPP-15_RAII资源获取即初始化与异常栈展开]] · [[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]] · [[CPP-22_纯虚接口类与对象切片内存截断防御]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 痛点一：默认浅拷贝制造的 `double free` 灾难

假设一个类手里握着一个裸指针 `int* data_`，它就像一把通往堆内存房间的门钥匙。

如果你不手写拷贝控制函数，编译器默认生成的拷贝操作只会做**按成员逐字节抄写（浅拷贝）**：`b = a` 之后，`b.data_` 和 `a.data_` 拿着一模一样的地址。当 `b` 离开作用域析构时 `delete[]` 释放掉房子；紧接着 `a` 离开作用域时再 `delete[]` 同一块地址，程序当场触发 `double free` 崩溃！

### 1.2 痛点二：传统深拷贝赋值很容易在“自赋值”和“内存不足”时崩溃

很多教材初学者的第一反应是自己写赋值运算符：先 `delete[] data_;` 释放旧内存，再 `data_ = new int[rhs.size_];`。这埋着两颗定时炸弹：

1. **自赋值炸弹（`a = a`）**：`delete[] data_;` 会瞬间把自己的数据毁掉，下一行从 `rhs.data_` 拷贝数据时读取的是已释放的垃圾内存！
2. **异常安全炸弹**：如果 `delete[]` 执行完了，下一行 `new int[rhs.size_]` 抛出 `std::bad_alloc`，对象里的 `data_` 就永远变成了一个**悬垂指针**，析构时还会二次崩溃。

### 1.3 痛点三：C++11 最隐蔽的性能杀手——“顺手写个空析构，移动直接死掉”

C++11 规定：只要你显式声明了析构函数（哪怕只是 `~OrderBook() {}` 或 `virtual ~Base() = default;`），编译器就认为你这个类在管理某种特殊资源。

为了安全起见，编译器会**悄悄停止自动生成移动构造函数和移动赋值运算符**。于是所有 `std::move` 和 `vector` 扩容搬迁全部静默退化成 $O(N)$ 深拷贝，并且**没有任何编译错误**！

> [!summary] ⚡ 核心结论
> 1. **零法则（Rule of Zero）是最高准则**：99% 的业务类只组合 `std::unique_ptr` / `std::vector` / `std::string`，**一个特殊成员函数都不写**，让编译器自动合成最优拷贝与移动。
> 2. **五法则（Rule of Five）专用于底层资源类**：一旦必须自定义析构、拷贝或移动中的任意 1 个，就必须显式把全部 5 个（析构、拷贝构造、拷贝赋值、移动构造、移动赋值）设计清楚。
> 3. **写析构就会杀死移动**：显式声明 `~T()` 或任意拷贝操作，都会抑制编译器生成移动操作；反过来，只要写了移动操作，拷贝操作会被自动 `= delete`。
> 4. **Copy-and-Swap 统一赋值**：`T& operator=(T rhs) noexcept` 通过按值接参构造副本 + `noexcept` 交换指针，天然免疫自赋值并提供**强异常安全保证**。

---

## 二、核心原理分步讲透

### 2.1 浅拷贝崩溃 vs Copy-and-Swap 安全三步曲

为什么 `T& operator=(T rhs) noexcept` 被称为现代 C++ 资源管理的黄金范式？看下面两张流转图就彻底明白：

```mermaid
flowchart LR
    subgraph Shallow ["默认浅拷贝: b = a 共享同一块堆内存 (危险)"]
        A1["a.data_ = 0x5000"] --> H1["堆内存 0x5000"]
        B1["b.data_ = 0x5000"] --> H1
        H1 --> F1["~b() 释放 0x5000 -> ~a() 再次释放 -> Double Free 崩溃"]
    end
```

```mermaid
flowchart LR
    subgraph CAS ["Copy-and-Swap: b = a 安全三步曲"]
        S1["1. 形参 rhs 在进入函数前按值构造 (申请新堆块)"] --> S2["2. swap(*this, rhs) 仅交换指针与长度 (noexcept)"]
        S2 --> S3["3. 函数返回时 rhs 析构, 自动释放 b 原先的旧堆块"]
    end
```

**Copy-and-Swap 每一步发生了什么？**
1. **第 1 步（先造新资源，再动旧对象）**：形参 `T rhs` 在进入函数体前完成构造——传左值时调用**拷贝构造**（申请新内存），传右值时调用**移动构造**（0 内存分配）。如果这一步 `new[]` 抛异常，`*this` 毫发无伤，满足**强异常安全**。
2. **第 2 步（无异常原子交换）**：`swap(*this, rhs)` 只交换几个指针和整数，标记为 `noexcept`，绝对不会失败。自赋值 `a = a` 也是先复制一份完整副本再交换，绝不会提前破坏自身。
3. **第 3 步（借尸还魂释放旧内存）**：交换后，`rhs` 手里拿着的正是 `*this` 原先的旧内存；等 `operator=` 返回时 `rhs` 离开作用域，自动调用 `~T()` 把旧内存释放干净。

### 2.2 编译器特殊成员函数隐式抑制规则（Howard Hinnant 表）

C++ 共有 **6 个特殊成员函数**，只要你动手写了其中 1 个，编译器对其他几个的态度就会立刻变化：

```mermaid
flowchart TD
    A["用户显式声明了哪一类?"] --> B["声明了析构函数 ~T()"]
    A --> C["声明了拷贝构造或拷贝赋值"]
    A --> D["声明了移动构造或移动赋值"]
    B --> B1["移动操作: 不生成 (std::move 退化为拷贝)"]
    B --> B2["拷贝操作: 仍生成 (但 C++11 起已废弃)"]
    C --> C1["移动操作: 不生成"]
    D --> D1["拷贝操作: 隐式标记为 = delete (类变为 Move-Only)"]
```

| 用户显式声明了…… | 默认构造 `T()` | 析构 `~T()` | 拷贝构造 | 拷贝赋值 | 移动构造 | 移动赋值 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **什么都不写（零法则）** | 自动生成 | 自动生成 | 自动生成 | 自动生成 | **自动生成** | **自动生成** |
| **普通构造函数 `T(int)`** | ❌ 不生成 | 自动生成 | 自动生成 | 自动生成 | 自动生成 | 自动生成 |
| **析构函数 `~T()`** | 自动生成 | 用户提供 | 自动生成* | 自动生成* | **❌ 不生成** | **❌ 不生成** |
| **拷贝构造 `T(const T&)`** | ❌ 不生成 | 自动生成 | 用户提供 | 自动生成* | **❌ 不生成** | **❌ 不生成** |
| **拷贝赋值 `operator=`** | 自动生成 | 自动生成 | 自动生成* | 用户提供 | **❌ 不生成** | **❌ 不生成** |
| **移动构造 `T(T&&)`** | ❌ 不生成 | 自动生成 | **🚫 `= delete`** | **🚫 `= delete`** | 用户提供 | **❌ 不生成** |
| **移动赋值 `operator=(T&&)`** | 自动生成 | 自动生成 | **🚫 `= delete`** | **🚫 `= delete`** | **❌ 不生成** | 用户提供 |

> 带 `*` 号的“自动生成”在 C++11 起已被列为 **Deprecated（已废弃）**，在 GCC/Clang 中开启 `-Wdeprecated-copy` 或 `-Wdeprecated-copy-with-dtor` 会收到明确警告。

### 2.3 三法则、五法则与零法则的适用边界

| 法则名称 | 核心做法 | 适用场景 | 工程优先级 |
| :--- | :--- | :--- | :--- |
| **零法则（Rule of Zero）** | 0 个特殊成员函数，靠 `unique_ptr` / `vector` 等 RAII 成员托管资源 | 99% 业务类、配置类、数据结构组合类 | **最高（首选）** |
| **五法则（Rule of Five）** | 完整声明/定义析构、拷贝构造、拷贝赋值、移动构造、移动赋值（或用 Copy-and-Swap 合并赋值） | 底层资源句柄（自定义内存池、文件描述符 FD、C 库句柄封装） | 仅用于底层基础设施 |
| **三法则（Rule of Three）** | 只写析构、拷贝构造、拷贝赋值（不含移动） | C++98 历史遗留代码 | 已被五法则取代 |

> [!note]- 🔎 进阶拓展：Copy-and-Swap 的容量复用取舍与 `std::exchange`
> - **何时不用 Copy-and-Swap？**：Copy-and-Swap 每次拷贝赋值都会申请新内存并丢弃旧内存的 `capacity`。像 `std::vector` 这种高频复用大缓冲区的容器，会拆开手写独立的 `operator=(T&&)` 和 `operator=(const T&)`——当 `this->cap_ >= rhs.size_` 时直接原地覆盖元素，做到 0 次堆分配。
> - **`std::exchange` 简化移动构造**：C++14 引入的 `std::exchange(obj, new_val)` 会“返回 `obj` 的旧值，并把 `obj` 设成 `new_val`”，因此手写移动构造只需写 `data_(std::exchange(other.data_, nullptr))`，把“窃取 + 源置空”合成原子一行。
> - **为什么 `swap` 要写 `using std::swap;`？**：这是为了启用 ADL（参数依赖查找）——优先调用成员字段自身定制的高效 `swap`，找不到时才回退到 `std::swap`。

---

## 三、动手实践：分步拆解与可运行实验

请按顺序完成以下 3 个独立短实验，逐个击破本课核心机制。

### 3.1 准备实验目录

**步骤 1：创建本课专属实验目录**

```bash
mkdir -p ~/cs-lab/cpp-17
```

- `mkdir -p`：递归创建 `~/cs-lab/cpp-17` 目录，已存在时不报错。

**步骤 2：进入实验目录**

```bash
cd ~/cs-lab/cpp-17
```

---

### 3.2 实验 1：亲眼验证“顺手写个空析构”如何静默杀死移动语义

把下面的代码保存为 `exp1_dtor_kills_move.cpp`：

```cpp
#include <iostream>
#include <type_traits>
#include <utility>
#include <vector>

struct Probe {
    Probe() = default;
    Probe(const Probe&) { std::cout << "  [Probe] CopyCtor (expensive!)\n"; }
    Probe(Probe&&) noexcept { std::cout << "  [Probe] MoveCtor (cheap)\n"; }
};

struct RuleOfZero {
    Probe p; // 不写任何特殊成员函数，遵守零法则
};

struct HasEmptyDtor {
    Probe p;
    ~HasEmptyDtor() {} // 仅仅加了一行空析构函数！
};

int main() {
    std::cout << std::boolalpha;
    std::cout << "RuleOfZero  nothrow-move? " << std::is_nothrow_move_constructible_v<RuleOfZero> << "\n";
    std::cout << "HasEmptyDtor nothrow-move? " << std::is_nothrow_move_constructible_v<HasEmptyDtor> << "\n";

    RuleOfZero z1;
    std::cout << "--- std::move(RuleOfZero) ---\n";
    RuleOfZero z2 = std::move(z1);

    HasEmptyDtor d1;
    std::cout << "--- std::move(HasEmptyDtor) ---\n";
    HasEmptyDtor d2 = std::move(d1); // 表面写了 std::move，实际触发 CopyCtor！
    return 0;
}
```

**步骤 1：开启废弃拷贝警告编译 `exp1_dtor_kills_move.cpp`**

```bash
g++ -std=c++20 -Wall -Wextra -Wdeprecated-copy-with-dtor exp1_dtor_kills_move.cpp -o exp1
```

- `-std=c++20` 启用 C++20；`-Wall -Wextra` 开启常用及额外警告；`-o exp1` 指定输出文件名。
- `-Wdeprecated-copy-with-dtor`：专门抓出“用户声明了析构函数，却依赖编译器隐式生成拷贝函数”的隐患代码。

> 编译警告解读：编译器会在 `HasEmptyDtor d2 = std::move(d1);` 处发出警告，提示因用户声明了析构函数，隐式生成的拷贝构造函数已被 C++11 废弃（且移动构造未生成）。

**步骤 2：运行 `exp1` 观察运行时退化现象**

```bash
./exp1
```

```text
RuleOfZero  nothrow-move? true
HasEmptyDtor nothrow-move? false
--- std::move(RuleOfZero) ---
  [Probe] MoveCtor (cheap)
--- std::move(HasEmptyDtor) ---
  [Probe] CopyCtor (expensive!)
```

- 看 `std::move(d1)` 的输出：明明代码里写了 `std::move`，由于 `HasEmptyDtor` 的移动构造被空析构函数杀死了，最终竟然执行了昂贵的 `CopyCtor`！

---

### 3.3 实验 2：手写五法则 `IntArray` 与 Copy-and-Swap 指针追踪

把下面的代码保存为 `exp2_copy_and_swap.cpp`（完整演示 5 个特殊成员如何协同工作，以及 `std::exchange` 与 `swap` 的作用）：

```cpp
#include <algorithm>
#include <cstddef>
#include <iostream>
#include <utility>

class IntArray {
    std::size_t size_{0};
    int* data_{nullptr};
public:
    explicit IntArray(std::size_t n = 0, int val = 0)
        : size_(n), data_(n ? new int[n] : nullptr) {
        std::fill_n(data_, size_, val);
        std::cout << "[Ctor]     size=" << size_ << " ptr=" << data_ << "\n";
    }
    // 1. 析构函数：对 nullptr 执行 delete[] 是标准保证的安全空操作
    ~IntArray() noexcept {
        std::cout << "[Dtor]     size=" << size_ << " ptr=" << data_ << "\n";
        delete[] data_;
    }
    // 2. 拷贝构造函数：深拷贝一份完全独立的堆内存
    IntArray(const IntArray& other)
        : size_(other.size_), data_(size_ ? new int[size_] : nullptr) {
        std::copy_n(other.data_, size_, data_);
        std::cout << "[CopyCtor] size=" << size_ << " ptr=" << data_ << "\n";
    }
    // 3. 移动构造函数：必须 noexcept，std::exchange 一行完成“窃取 + 源置空”
    IntArray(IntArray&& other) noexcept
        : size_(std::exchange(other.size_, 0)), data_(std::exchange(other.data_, nullptr)) {
        std::cout << "[MoveCtor] size=" << size_ << " ptr=" << data_ << "\n";
    }
    friend void swap(IntArray& a, IntArray& b) noexcept {
        using std::swap;
        swap(a.size_, b.size_);
        swap(a.data_, b.data_);
    }
    // 4 & 5. Copy-and-Swap 统一赋值：不可同时再写 operator=(const IntArray&)，否则产生二义性
    IntArray& operator=(IntArray rhs) noexcept {
        std::cout << "[Swap]     take ptr=" << rhs.data_ << "\n";
        swap(*this, rhs);
        return *this; // rhs 离开作用域时，自动释放 *this 原先的旧堆块
    }
};

int main() {
    IntArray a(4, 42), b(2, 7);
    std::cout << "--- 1. Copy Assign (b = a) ---\n";
    b = a;
    std::cout << "--- 2. Self Assign (a = a) ---\n";
    a = a;
    std::cout << "--- 3. Move Assign (b = std::move(a)) ---\n";
    b = std::move(a);
    return 0;
}
```

**步骤 1：编译 `exp2_copy_and_swap.cpp`**（`-O2` 开启二级优化，验证真实优化下行为依然稳健）

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_copy_and_swap.cpp -o exp2
```

**步骤 2：运行 `exp2` 并追踪每块堆内存的诞生与销毁**（实际 `0x...` 随环境变化，用 `P1~P4` 标识）

```bash
./exp2
```

```text
[Ctor]     size=4 ptr=0x...P1
[Ctor]     size=2 ptr=0x...P2
--- 1. Copy Assign (b = a) ---
[CopyCtor] size=4 ptr=0x...P3
[Swap]     take ptr=0x...P3
[Dtor]     size=2 ptr=0x...P2
--- 2. Self Assign (a = a) ---
[CopyCtor] size=4 ptr=0x...P4
[Swap]     take ptr=0x...P4
[Dtor]     size=4 ptr=0x...P1
--- 3. Move Assign (b = std::move(a)) ---
[MoveCtor] size=4 ptr=0x...P4
[Swap]     take ptr=0x...P4
[Dtor]     size=4 ptr=0x...P3
[Dtor]     size=4 ptr=0x...P4
[Dtor]     size=0 ptr=0
```

- 看第 2 组 `Self Assign (a = a)`：先调用 `[CopyCtor]` 申请了副本 `P4`，再 `[Swap]` 换入 `a`，最后 `[Dtor]` 释放旧 `P1`，全程绝不踩空。
- 看第 3 组 `Move Assign (b = std::move(a))`：`rhs` 直接走 `[MoveCtor]` 接管 `P4`（**0 次堆分配**），交换后 `rhs` 顺手析构掉 `b` 原先的 `P3`；程序结束时 `a` 已经被置空为 `ptr=0`。

---

### 3.4 实验 3：零法则组合 `unique_ptr` 自动生成 Move-Only 类型

把下面的代码保存为 `exp3_rule_of_zero.cpp`：

```cpp
#include <iostream>
#include <memory>
#include <type_traits>

struct FileGuard {
    std::unique_ptr<int> handle; // 仅包含不可拷贝、但可移动的 RAII 成员
    // 0 行特殊成员函数，完全交给编译器合成
};

int main() {
    std::cout << std::boolalpha;
    std::cout << "CopyConstructible: " << std::is_copy_constructible_v<FileGuard> << "\n";
    std::cout << "MoveConstructible: " << std::is_move_constructible_v<FileGuard> << "\n";
    std::cout << "NothrowMovable   : " << std::is_nothrow_move_constructible_v<FileGuard> << "\n";

    FileGuard f1{std::make_unique<int>(99)};
    // FileGuard f2 = f1;           // 编译失败: unique_ptr 不可拷贝，编译器自动禁用拷贝
    FileGuard f2 = std::move(f1);   // 编译通过: 自动合成 noexcept 移动构造
    std::cout << "*f2.handle=" << *f2.handle << ", f1.handle=" << f1.handle.get() << "\n";
    return 0;
}
```

**步骤 1：编译 `exp3_rule_of_zero.cpp`**（参数含义同实验 1）

```bash
g++ -std=c++20 -Wall -Wextra exp3_rule_of_zero.cpp -o exp3
```

**步骤 2：运行 `exp3` 验证零法则合成结果**

```bash
./exp3
```

```text
CopyConstructible: false
MoveConstructible: true
NothrowMovable   : true
*f2.handle=99, f1.handle=0
```

仅仅写了 0 个特殊成员函数，编译器就自动把 `FileGuard` 合成为了安全高效的 `noexcept` Move-Only 类型。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：传统 `delete[]` + `new[]` 拷贝赋值导致自赋值与异常安全灾难

```cpp
// ❌ 错误：先释放自身，既怕自赋值 a = a，又怕 new[] 抛异常留下悬垂指针
BadBuffer& operator=(const BadBuffer& rhs) {
    delete[] data_;
    data_ = new int[rhs.size_];
    size_ = rhs.size_;
    std::copy_n(rhs.data_, size_, data_);
    return *this;
}

// ✅ 正确：业务层首选零法则（0 行特殊成员，天然强异常安全 + 高效移动）
class GoodBuffer {
    std::vector<int> data_;
public:
    explicit GoodBuffer(std::size_t n) : data_(n) {}
};
```

### 4.2 踩坑 2：Copy-and-Swap 与传统拷贝赋值同时存在引发二义性

```cpp
class Ambiguous {
public:
    Ambiguous& operator=(Ambiguous rhs) noexcept;       // 既能接左值也能接右值
    // Ambiguous& operator=(const Ambiguous& rhs);      // ❌ 绝对不能再写这行！
};
```

当你写 `a = b;` 时，按值传参的 `operator=(Ambiguous)` 和按常量引用传参的 `operator=(const Ambiguous&)` 匹配优先级完全相同，编译器会立即报 `ambiguous overload for 'operator='`。

---

## 五、自测与面试追问

1. 如果在多态基类里只写了 `virtual ~Base() = default;`，编译器还会自动生成它的移动构造函数吗？怎么处理最合理？
2. 为什么拷贝构造函数的参数必须是 `const T&` 而不能按值传递 `T`，但 Copy-and-Swap 的 `operator=(T rhs)` 却可以按值传递？
3. 如果一个遵守零法则的类 `Holder` 同时拥有 `std::string name_` 和 `std::unique_ptr<int> ptr_` 两个成员，`Holder` 可以拷贝吗？可以移动吗？

> [!tip]- 💡 点击查看解析
> 1. **不会自动生成**。哪怕是用 `= default` 声明的虚析构函数，依然属于“用户显式声明了析构函数”，会直接抑制移动操作生成；而且对于多态基类，通常应当按五法则把拷贝/移动全部显式 `= delete` 来防止对象切片（见 [[CPP-22_纯虚接口类与对象切片内存截断防御]]），如果确实需要支持移动则需手动补齐 `= default`。
> 2. **拷贝构造传值会无限递归，赋值传值不会**。拷贝构造 `T(T other)` 在把实参拷贝给形参 `other` 时需要调用拷贝构造本身，陷入无限套娃（标准直接禁止这种签名）；而 `operator=(T rhs)` 构造形参 `rhs` 调用的是拷贝/移动构造函数，不会递归调用 `operator=`。
> 3. **不可拷贝，但自动支持 `noexcept` 移动**。编译器尝试逐成员合成拷贝操作时，发现 `unique_ptr` 的拷贝已被 `= delete`，于是把 `Holder` 的拷贝也合成为 `= delete`；而两个成员都支持 `noexcept` 移动，因此 `Holder` 自动获得 `noexcept` 移动能力。

---

## 六、本课通关打卡

- [ ] 能不看表说出 Howard Hinnant 规则核心：写析构函数会抑制移动操作，写移动操作会删除拷贝操作
- [ ] 已在本地分步跑通 `exp1`、`exp2`、`exp3`，亲眼验证空析构杀死移动、Copy-and-Swap 指针流转与零法则合成
- [ ] 牢记业务类首选零法则（Rule of Zero），绝不随便手写空析构函数

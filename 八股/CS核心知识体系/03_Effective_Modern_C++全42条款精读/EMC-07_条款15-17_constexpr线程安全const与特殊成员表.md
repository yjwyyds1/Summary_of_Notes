---
id: EMC-07
title: "条款15-17：constexpr、线程安全 const 与特殊成员表"
aliases:
  - EMC-07
  - constexpr编译期计算
  - const成员函数线程安全
  - 特殊成员函数生成规则表
module: "03_Effective_Modern_C++全42条款精读"
source_books:
  - "Scott Meyers, Effective Modern C++, Item 15, Item 16 & Item 17"
  - "C++20 Standard [dcl.constexpr], [special]"
prerequisites:
  - "[[EMC-06_条款12-14_override引用限定cbegin与noexcept]]"
status: todo
estimated_minutes: 35
tags:
  - cpp/modern-cpp
  - cpp/constexpr
  - cpp/thread-safety
  - cpp/special-member-functions
  - interview/high-freq
---

# EMC-07：条款15-17：constexpr、线程安全 const 与特殊成员表

> [!abstract] 🧭 本课定位
> 学完本课后，你能准确驾驭 `constexpr` 的编译期与运行期双栖求值、写出并发安全的 `const` 惰性缓存，并彻底避开“手写空析构静默杀死移动语义”的经典陷阱。
> - **上一课**：[[EMC-06_条款12-14_override引用限定cbegin与noexcept]] ｜ **下一课**：[[EMC-08_条款18-20_unique_ptr_shared_ptr控制块与weak_ptr]]
> - **跨学科联动**：[[EMC-09_条款21-22_make系列边界与Pimpl析构位置]] · [[EMC-15_条款35-40_async任务并发jthread与atomic_vs_volatile]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

这三条条款分别守护着现代 C++ 的**编译期计算红利、并发只读安全与对象默认生成的零开销抽象**：

- **告别宏与重复代码（Item 15）**：过去想在编译期算出数组长度或位掩码，只能写类型不安全的 `#define` 宏或晦涩的模板元编程，运行期还得再抄一套逻辑。`constexpr` 让**同一套 C++ 函数**兼顾编译期求值与运行期执行。
- **堵住 `const` 函数的并发暗雷（Item 16）**：多线程环境下，调用者默认“对同一个 `const` 对象的并发调用天生线程安全”。一旦你在 `const` 函数里借助 `mutable` 悄悄写惰性缓存却不加同步，就会直接引发未定义行为的数据竞争（Data Race）。
- **保住自动生成的移动语义（Item 17）**：只要你给类手写一个析构函数（哪怕函数体是空的 `{}` 或 `= default;`），编译器就会认为你在管理特殊资源，于是悄悄**停止生成移动构造和移动赋值**。更隐蔽的是，后续 `std::move` 不会报错，而是静默退化成深拷贝！

> [!summary] ⚡ 核心结论
> 1. **尽可能使用 `constexpr`**：`constexpr` 对象必为编译期常量；`constexpr` 函数在实参编译期已知时编译期求值，实参运行期才知时自动退化为普通函数，它是接口契约不能随意删除。
> 2. **保证 `const` 成员函数线程安全**：在 `const` 函数里修改 `mutable` 成员时，单个独立计数器可用轻量 `mutable std::atomic`，**两个及以上关联状态（如 `valid_` + `cached_`）必须用 `mutable std::mutex`**。
> 3. **牢记特殊成员函数联动规则**：显式声明**析构、拷贝构造、拷贝赋值**中任意一个，编译器就**不再生成移动操作**；显式声明移动操作，拷贝操作直接变为 **`= delete`**。
> 4. **成员函数模板不抑制特殊成员**：手写 `template<typename T> Widget(const T&)` 不会阻止编译器自动生成默认拷贝或移动构造函数。

---

## 二、核心原理分步讲透

### 2.1 `constexpr` 对象与 `constexpr` 函数的两栖机制（Item 15）

初学者常把 `const` 和 `constexpr` 混为一谈，实际上它们的约束完全不在一个维度：

1. **`const` 不等于编译期常量**：`int n = getInput(); const int x = n;` 合法，`const` 只保证 `x` 初始化后在运行期不可修改，它的值直到运行期才知道，不能用来定义 `std::array<int, x>`。
2. **`constexpr` 对象**：所有的 `constexpr` 对象都隐含 `const`，且**必须在编译期就能算出确定值**，因此可以直接放进只读内存段或作为模板非类型参数、数组长度使用。
3. **`constexpr` 函数的两栖身份**：给函数加上 `constexpr`，并不意味着“它只能在编译期跑”：
   - 当传入编译期常量（如 `powInt(2, 8)`）且用在需要常量表达式的语境（如 `static_assert`、`std::array`）时，编译器**保证在编译期完成求值**，零运行期开销；
   - 当传入运行期变量（如 `powInt(3, runtimeExp)`）时，它无缝退化为普通运行期函数，无需写第二份代码。

从 C++14 开始，`constexpr` 函数放宽了大量限制：内部可以声明局部变量、使用 `for`/`if` 分支循环，且 `constexpr` 成员函数不再隐式附加 `const`（允许在编译期修改临时对象的成员变量）。注意：**`constexpr` 是对外承诺的接口契约**，一旦发布，后续删除它会导致所有依赖编译期求值的调用方编译失败。

### 2.2 为什么双 `std::atomic` 仍然救不了 `const` 惰性缓存（Item 16）

假设一个 `const` 函数需要缓存耗时的计算结果（`valid_` 标记是否已计算，`cached_` 保存计算结果）。如果为了省锁把两个变量都改成 `mutable std::atomic`，并发下依然必定翻车：

- **顺序 1（先算值再置位）**：线程 1 和线程 2 同时读取 `valid_ == false`，于是两个线程**重复执行昂贵计算**（如果该操作不是幂等的，结果直接错误）。
- **顺序 2（先置位再算值）**：线程 1 先把 `valid_` 设为 `true`，还没来得及写入 `cached_`；此时线程 2 看到 `valid_ == true`，立刻读走未初始化的 `cached_`（如 `0`）！

```mermaid
sequenceDiagram
    participant T1 as "线程 1 (并发读 const 对象)"
    participant T2 as "线程 2 (并发读 const 对象)"
    Note over T1,T2: "错误方案: 两个独立 atomic (valid_ + cached_)"
    T1->>T1: "1. 读 valid_ == false"
    T2->>T2: "2. 同时读 valid_ == false (重复昂贵计算!)"
    Note over T1,T2: "若调换顺序先设 valid_=true -> T2 会读到未写入的脏值 0!"
    Note over T1,T2: "正确方案: 一把 mutable std::mutex 同时包住 valid_ 与 cached_"
```

因此工程铁律非常清晰：**单个彼此无关联的计数器**可以用 `mutable std::atomic`；只要涉及**两个及以上互相关联的状态不变量**，必须用一把 `mutable std::mutex` 加锁保护。同时别忘了：`std::mutex` 和 `std::atomic` 本身不可拷贝也不可移动，把它们塞进类成员后，该类默认也会失去拷贝和移动能力。

### 2.3 Howard Hinnant 特殊成员生成规则与“静默退化”真相（Item 17）

为什么给类手写一个空析构函数 `~Widget() {}`，就会让 `std::move(w)` 静默变成深拷贝？关键在于分清编译器对特殊成员的两种处理方式——**“不生成（未声明）”** 与 **`= delete`（已声明但删除）**：

- **情况 A（手写析构 / 拷贝构造 / 拷贝赋值）**：编译器认为你有自定义资源管理逻辑，于是**不生成移动构造和移动赋值**（它们根本不在重载候选集里）。当你调用 `Widget b = std::move(a);` 时，`std::move(a)` 返回右值引用 `Widget&&`，而拷贝构造的形参 `const Widget&` 可以合法绑定右值！于是编译器**零报错、零警告地调了拷贝构造**。
- **情况 B（手写移动构造或移动赋值）**：编译器认为你接管了移动语义，直接把拷贝构造和拷贝赋值设为 **`= delete`**（放在候选集里但禁止使用），从而防止浅拷贝；同时注意，**手写移动构造并不会自动生成移动赋值（反之亦然）**，只写一个移动函数会使另一个不生成，需要按 **Rule of Five** 写全。

```mermaid
flowchart TD
    A["检查类声明中显式声明了哪些函数"] --> B{"声明了 析构 / 拷贝构造 / 拷贝赋值 之一?"}
    B -- "是" --> C["移动构造与移动赋值: 不生成\n(调用 std::move 会静默绑定 const& 退化为拷贝)"]
    B -- "否" --> D{"声明了 移动构造 或 移动赋值 之一?"}
    D -- "是" --> E["另一移动操作: 不生成\n拷贝构造与拷贝赋值: 变为 = delete"]
    D -- "否" --> F["拷贝与移动操作: 全部自动生成 (Rule of Zero)"]
    A --> G{"声明了任意构造函数?"}
    G -- "是" --> H["默认构造函数: 不生成"]
    G -- "否" --> I["默认构造函数: 自动生成"]
```

| 显式声明了以下哪项 | 默认构造 | 析构 | 拷贝构造 | 拷贝赋值 | 移动构造 | 移动赋值 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **无（Rule of Zero）** | 生成 | 生成 | 生成 | 生成 | 生成 | 生成 |
| **任意自定义构造函数** | **不生成** | 生成 | 生成 | 生成 | 生成 | 生成 |
| **析构函数** | 生成 | 自定义 | 生成*(废弃)* | 生成*(废弃)* | **不生成** | **不生成** |
| **拷贝构造** | **不生成** | 生成 | 自定义 | 生成*(废弃)* | **不生成** | **不生成** |
| **拷贝赋值** | 生成 | 生成 | 生成*(废弃)* | 自定义 | **不生成** | **不生成** |
| **移动构造** | **不生成** | 生成 | **`= delete`** | **`= delete`** | 自定义 | **不生成** |
| **移动赋值** | 生成 | 生成 | **`= delete`** | **`= delete`** | **不生成** | 自定义 |

> [!note]- 🔎 进阶拓展：`consteval`/`constinit`、多态基类与成员模板规则
> - **C++20 的进一步细分**：如果你要求函数**绝对只能在编译期执行**（不允许退化到运行期），用 C++20 的 `consteval`（即立即函数）；如果你希望静态/全局对象保证在编译期完成零顺序隐患的初始化，但运行期仍可修改，用 `constinit`。
> - **多态基类最容易中招**：多态基类几乎总是要写 `virtual ~Base() = default;`——注意 `= default` 也算用户显式声明！这会直接禁用 `Base`（以及间接影响派生类）的默认移动生成，因此多态基类按需补齐 5 个 `= default`（或将拷贝 `= delete` 防切片，详见踩坑 1）。
> - **成员函数模板不抑制特殊成员**：写 `template<typename T> Widget(const T&);` 永远不算用户声明的拷贝或移动构造，编译器照常生成 6 大特殊成员（但非 `const` 左值传参可能被万能引用模板抢走重载，见 [[EMC-11_条款26-27_万能引用重载黑洞与5大替代方案]]）。

---

## 三、动手实践：分步拆解与可运行实验

下面我们将三个条款拆分为三个独立的 25~30 行实验，每步命令单独解释并对照输出。

### 步骤 1：创建实验目录并进入

先创建实验目录：

```bash
mkdir -p ~/cs-lab/emc07
```

- `mkdir -p`：创建目录 `~/cs-lab/emc07`，父目录不存在时自动补齐。
- **预期输出**：无输出，静默成功。

再切换到实验目录：

```bash
cd ~/cs-lab/emc07
```

- `cd`：切换当前 Shell 工作目录到 `~/cs-lab/emc07`。
- **预期输出**：命令行提示符路径更新为 `~/cs-lab/emc07`。

---

### 实验 1：`constexpr` 编译期修改对象与运行期双栖执行（Item 15）

将以下 29 行代码保存为 `exp1_constexpr_dual.cpp`：

```cpp
// 文件名: exp1_constexpr_dual.cpp
#include <array>
#include <iostream>

constexpr int powInt(int base, int exp) noexcept {
    int result = 1; // C++14 起支持局部变量与循环
    for (int i = 0; i < exp; ++i) result *= base;
    return result;
}

class ConstPoint {
    double x_, y_;
public:
    constexpr ConstPoint(double x, double y) noexcept : x_(x), y_(y) {}
    constexpr double x() const noexcept { return x_; }
    constexpr void setX(double newX) noexcept { x_ = newX; } // C++14+ 可在编译期修改非 const 对象
};

constexpr ConstPoint makeShifted(ConstPoint p, double dx) noexcept {
    p.setX(p.x() + dx);
    return p;
}

int main() {
    constexpr int compileVal = powInt(2, 8);
    static_assert(compileVal == 256, "must evaluate at compile time"); // 证明编译期已算出 256
    constexpr ConstPoint pt = makeShifted(ConstPoint{1.0, 2.0}, 4.0);
    static_assert(pt.x() == 5.0);

    std::array<int, compileVal> lut{};
    int runtimeExp = 3; // 运行期变量：powInt 自动退化为普通运行期函数
    std::cout << "lut.size()=" << lut.size() << ", pt.x()=" << pt.x()
              << ", runtime powInt(3,3)=" << powInt(3, runtimeExp) << '\n';
    return 0;
}
```

**步骤 1.1：编译实验 1**

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp1_constexpr_dual.cpp -o exp1
```

- `-std=c++20`：启用 C++20 标准；`-Wall -Wextra`：开启所有常见告警；`-O2`：开启二级优化；`-o exp1`：输出可执行文件 `exp1`。
- **预期输出**：`static_assert` 在编译期全部通过，零警告生成 `exp1`。

**步骤 1.2：运行实验 1 并解读输出**

```bash
./exp1
```

```text
lut.size()=256, pt.x()=5, runtime powInt(3,3)=27
```

- 前两项结果在编译期就已经固化进二进制，第三项 `powInt(3, runtimeExp)` 则在运行期动态计算得出。

---

### 实验 2：并发安全的 `const` 惰性缓存（Item 16）

将以下 29 行代码保存为 `exp2_threadsafe_const.cpp`：

```cpp
// 文件名: exp2_threadsafe_const.cpp
#include <atomic>
#include <iostream>
#include <mutex>
#include <thread>

class ThreadSafeCache {
    mutable std::mutex mtx_;                // 保护互相关联的 valid_ 与 cached_
    mutable bool valid_{false};
    mutable int cached_{0};
    mutable std::atomic<int> callCount_{0}; // 独立单变量计数器，无需抢互斥锁
public:
    int getValue() const {
        callCount_.fetch_add(1, std::memory_order_relaxed); // 仅保证计数原子自增

        std::lock_guard<std::mutex> lk(mtx_); // 锁住关联不变量，杜绝重复计算或读到脏值
        if (!valid_) {
            cached_ = 2025;
            valid_ = true;
        }
        return cached_;
    }
    int calls() const noexcept { return callCount_.load(std::memory_order_relaxed); }
};

int main() {
    const ThreadSafeCache cache; // const 对象被多个线程同时并发读取
    std::thread t1([&] { for (int i = 0; i < 100; ++i) (void)cache.getValue(); });
    std::thread t2([&] { for (int i = 0; i < 100; ++i) (void)cache.getValue(); });
    t1.join();
    t2.join();
    std::cout << "cached=" << cache.getValue() << ", total calls=" << cache.calls() << '\n';
    return 0;
}
```

**步骤 2.1：编译实验 2（注意多线程参数 `-pthread`）**

```bash
g++ -std=c++20 -Wall -Wextra -O2 -pthread exp2_threadsafe_const.cpp -o exp2
```

- `-pthread`：通知编译器和链接器启用 POSIX 线程库支持（Linux 下使用 `std::thread` 必须链接线程库）。
- **预期输出**：无告警生成可执行文件 `exp2`。

**步骤 2.2：运行实验 2 并解读输出**

```bash
./exp2
```

```text
cached=2025, total calls=201
```

- `t1` 和 `t2` 各调了 100 次，加上 `main` 打印时调用的 1 次，总计精准等于 `201` 次，且 `cached_` 只在第一次加锁时安全初始化。

---

### 实验 3：亲眼抓出“空析构杀死移动构造”的静默退化（Item 17）

将以下 30 行代码保存为 `exp3_rule_of_five.cpp`：

```cpp
// 文件名: exp3_rule_of_five.cpp
#include <iostream>
#include <utility>

struct Probe {
    static inline int copies = 0, moves = 0;
    Probe() = default;
    Probe(const Probe&) { ++copies; }
    Probe(Probe&&) noexcept { ++moves; }
};

struct WithEmptyDtor {
    Probe p;
    ~WithEmptyDtor() {} // 仅写一个空析构，就会直接抑制默认移动构造和移动赋值生成！
};

struct RuleOfFive {
    Probe p;
    ~RuleOfFive() {}
    RuleOfFive() = default;
    RuleOfFive(const RuleOfFive&) = default;
    RuleOfFive& operator=(const RuleOfFive&) = default;
    RuleOfFive(RuleOfFive&&) noexcept = default; // 显式恢复 noexcept 移动构造
    RuleOfFive& operator=(RuleOfFive&&) noexcept = default;
};

int main() {
    WithEmptyDtor a;
    WithEmptyDtor b = std::move(a); // 找不到移动构造，const& 接住右值 -> 静默拷贝！
    std::cout << "WithEmptyDtor std::move -> copies=" << Probe::copies << ", moves=" << Probe::moves << '\n';

    Probe::copies = Probe::moves = 0;
    RuleOfFive c;
    RuleOfFive d = std::move(c);    // 命中 RuleOfFive(RuleOfFive&&) -> 真正移动！
    std::cout << "RuleOfFive    std::move -> copies=" << Probe::copies << ", moves=" << Probe::moves << '\n';
    (void)b; (void)d;
    return 0;
}
```

**步骤 3.1：编译并运行实验 3**

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp3_rule_of_five.cpp -o exp3
```

```bash
./exp3
```

**预期输出：**

```text
WithEmptyDtor std::move -> copies=1, moves=0
RuleOfFive    std::move -> copies=0, moves=1
```

- **小改动验证 1**：把 `~WithEmptyDtor() {}` 改成 `~WithEmptyDtor() = default;`，重新编译运行依然是 `copies=1, moves=0`——因为 **`= default` 同样算用户显式声明**！
- **小改动验证 2**：直接整行删除 `~WithEmptyDtor() {}`（遵守 Rule of Zero），输出立刻变为 `copies=0, moves=1`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：多态基类只写 `virtual ~Base() = default;`，无意间杀死派生类移动语义

```cpp
// ❌ 错误写法：只写了虚析构，导致自身及含该基类的派生类全部退化为拷贝
class PolymorphicBase {
public:
    virtual ~PolymorphicBase() = default;
};

// ✅ 正确写法：写析构就按 Rule of Five 补齐（多态基类拷贝通常建议 = delete 防对象切片）
class PolymorphicBase {
public:
    virtual ~PolymorphicBase() = default;
    PolymorphicBase() = default;
    PolymorphicBase(const PolymorphicBase&) = delete;
    PolymorphicBase& operator=(const PolymorphicBase&) = delete;
    PolymorphicBase(PolymorphicBase&&) noexcept = default;
    PolymorphicBase& operator=(PolymorphicBase&&) noexcept = default;
};
```

- **排雷要点**：多态基类若禁止拷贝（防切片）且不补 `= default` 移动操作，所有派生类的默认移动也会被一并连累删除。

### 4.2 踩坑 2：用两个 `std::atomic` 替代互斥锁保护关联缓存

```cpp
// ❌ 错误写法：两枚独立原子变量无法保证联合原子性，并发必现重复计算或脏读
class StatsCache {
    mutable std::atomic<bool> ready_{false};
    mutable std::atomic<double> avg_{0.0};
};

// ✅ 正确写法：关联状态统一归入一把 mutable std::mutex 保护
class StatsCache {
    mutable std::mutex mtx_;
    mutable bool ready_{false};
    mutable double avg_{0.0};
};
```

- **排雷要点**：原子变量只保证“单个变量自身的读写不撕裂”，绝不保证“先读 A 再读 B”的多变量事务性。

### 4.3 踩坑 3：先发布 `constexpr` 接口，后期图省事把它删掉

```cpp
// ❌ 错误行为：v1.0 对外发布了 constexpr，v1.1 为了打日志删掉 constexpr
// 一旦调用方写了 std::array<int, computeSize()> arr;，升级后直接全线编译失败！

// ✅ 正确做法：只有确信函数长期具备编译期纯计算能力时才标 constexpr；一旦标出就持续维护
constexpr int computeSize() noexcept { return 64; }
```

- **排雷要点**：`constexpr` 和 `noexcept` 一样，都是强接口契约；调试日志若影响编译期求值，C++20 起可用 `if consteval`（C++23）或 `std::is_constant_evaluated()` 分支隔离运行期日志。

---

## 五、自测与面试追问

1. **`constexpr` 和 `const` 的本质区别是什么？标了 `constexpr` 的函数一定在编译期执行吗？**
2. **为什么手写了一个空析构函数会导致 `std::move` 性能静默退化，甚至编译器连个警告都不报？只写 `~Widget() = default;` 也会吗？**
3. **如果一个类只声明了成员函数模板 `template<typename T> Widget(const T&);`，编译器还会自动生成默认拷贝和移动构造函数吗？**

> [!tip]- 💡 点击查看解析
> 1. **双重约束差异**：`const` 只表达运行期不可修改（值可以来自运行期输入），而 `constexpr` 对象保证编译期已知且必为 `const`。`constexpr` 函数并不一定在编译期执行：实参为编译期常量时在编译期求值，实参为运行期变量时退化为普通函数（强制纯编译期须用 C++20 `consteval`）。
> 2. **未声明移动 + `const&` 合法接盘**：显式声明析构函数（**哪怕写成 `~Widget() = default;`**）会阻止编译器自动生成移动构造与移动赋值；由于它们只是“未生成”而非 `= delete`，后续 `std::move` 返回的右值引用会毫无阻力地绑定到 `const Widget&` 拷贝构造上，静默退化为深拷贝。
> 3. **成员模板不抑制特殊成员**：C++ 标准明确规定成员函数模板永远不算用户声明的拷贝或移动构造函数，编译器照常生成 6 大特殊成员（但要注意万能引用模板可能抢占非 `const` 左值拷贝重载，见 [[EMC-11_条款26-27_万能引用重载黑洞与5大替代方案]]）。

---

## 六、本课通关打卡

- [ ] 能闭眼推导出 Howard Hinnant 特殊成员函数生成规则表的规律（写析构/拷贝禁移动；写移动删拷贝）
- [ ] 能说清为什么两个独立 `std::atomic` 无法保护 `const` 缓存的联合不变量，必须使用 `mutable std::mutex`
- [ ] 已在 `~/cs-lab/emc07` 下依次编译运行 `exp1`、`exp2`、`exp3`，亲眼验证 `WithEmptyDtor` 下 `std::move` 退化为 `copies=1`

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[EMC-06_条款12-14_override引用限定cbegin与noexcept]]
- **下一课**：[[EMC-08_条款18-20_unique_ptr_shared_ptr控制块与weak_ptr]]
- **进度打勾**：[[00_学习总控台(MOC)#03. 《Effective Modern C++》全 42 条款精读（16 课进阶选读；本轮未逐条核验）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

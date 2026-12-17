---
id: EMC-06
title: "条款12-14：override、引用限定、cbegin 与 noexcept"
aliases:
  - EMC-06
  - override与成员函数引用限定
  - cbegin与cend
  - noexcept异常安全与vector扩容
module: "03_Effective_Modern_C++全42条款精读"
source_books:
  - "Scott Meyers, Effective Modern C++, Item 12, Item 13 & Item 14"
  - "C++20 Standard [class.virtual], [iterator.range], [except.spec]"
prerequisites:
  - "[[EMC-05_条款09-11_using模板别名enum_class与delete]]"
status: todo
estimated_minutes: 30
tags:
  - cpp/modern-cpp
  - cpp/override
  - cpp/ref-qualifiers
  - cpp/noexcept
  - interview/high-freq
---

# EMC-06：条款12-14：override、引用限定、cbegin 与 noexcept

> [!abstract] 🧭 本课定位
> 学完本课后，你能用编译器强校验彻底杜绝虚函数重写静默失效、靠 `&&` 引用限定榨干临时对象性能，并让 `std::vector` 扩容真正走上零拷贝移动通道。
> - **上一课**：[[EMC-05_条款09-11_using模板别名enum_class与delete]] ｜ **下一课**：[[EMC-07_条款15-17_constexpr线程安全const与特殊成员表]]
> - **跨学科联动**：[[EMC-10_条款23-25_move_forward本质万能引用与RVO禁move]] · [[EMC-12_条款28-30_引用折叠移动失效与完美转发失败边界]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

这三条条款解决的是同一个工程根源：**如何把程序员大脑里的“口头约定”，变成编译器能强制检查、标准库敢放心优化的硬契约。**

- **虚函数重写防手滑（Item 12）**：在 C++98 中，派生类重写基类虚函数没有任何强校验。哪怕你只是少写了一个 `const`、把 `unsigned` 写成 `int`、或漏掉引用限定符，编译器都会把它当成“全新的独立函数”，多态在运行期悄然失效且毫无警告。
- **临时对象被无谓深拷贝（Item 12 延伸）**：传统成员函数不区分调用者 `*this` 是持久左值还是即将销毁的临时右值，导致 `makeWidget().data()` 也要乖乖拷贝一份内部容器。加上 `&` / `&&` 引用限定符后，临时对象可以直接被 `std::move` 掏空复用。
- **泛型只读遍历在原生数组上翻车（Item 13）**：只读不改就该用 `const_iterator`，但模板代码里写 `c.cbegin()` 一遇到原生 C 数组 `int arr[]` 就会编译失败；统一调用非成员 `std::cbegin(c)` 才能通吃所有容器与数组。
- **没写 `noexcept` 锁死 `std::vector` 移动优化（Item 14）**：`std::vector` 扩容搬迁旧元素时必须遵守强异常安全保证（中途失败能完整回滚）。如果你手写的移动构造没标 `noexcept`，`vector` 不敢冒险掏空旧对象，只能被迫退回慢速拷贝构造！

> [!summary] ⚡ 核心结论
> 1. **所有派生类重写必加 `override`**：基类与派生类签名必须满足 7 项一致（含 `const` 与成员引用限定 `&`/`&&`），加上 `override` 即可让编译器做全自动把关。
> 2. **用 `&` / `&&` 引用限定榨干临时对象**：对返回内部大成员的 getter，可提供 `const&`（左值借用）与 `&&`（右值直接 `std::move` 移走）双版本。
> 3. **泛型只读首选非成员 `std::cbegin` / `std::cend`**：C++14 引入的非成员版本能兼容原生数组与第三方容器，且 C++11 起 `insert`/`erase` 已支持直接传入 `const_iterator`。
> 4. **移动操作、`swap` 与析构务必保证 `noexcept`**：这是 `std::vector` 扩容走移动通道的前提；但不要给带前置条件的窄契约函数盲目加 `noexcept`，否则抛异常直接杀进程。

---

## 二、核心原理分步讲透

### 2.1 `override` 的 7 项校验与成员引用限定符（Item 12）

要构成合法的虚函数重写（Overriding），派生类函数必须同时满足以下 **7 项苛刻条件**，缺一不可：

1. 基类中的对应函数必须是 `virtual`；
2. 基类与派生类的函数名必须完全相同（析构函数除外）；
3. 形参类型列表必须完全一致；
4. `const` / `volatile` 修饰符必须完全一致；
5. 返回类型和异常规范（`noexcept`）必须兼容；
6. **成员函数引用限定符（`&` 或 `&&`）必须完全一致**；
7. 函数在基类中对派生类可见。

只要你在派生类函数声明末尾加上 `override`，上述任何一条差了一星半点，编译器都会立刻报错拒绝编译。

而**成员函数引用限定符**（`&` 和 `&&`）则是把函数末尾当作 `*this` 的类型开关：在 `data() const&` 中，`*this` 绑定左值对象，返回内部容器的常引用避免拷贝；在 `data() &&` 中，`*this` 绑定即将析构的右值临时对象，直接 `return std::move(vals_);` 把堆内存移交出去，零拷贝完成接管。注意：一旦为某个成员函数名添加了 `&` 或 `&&`，它的所有同名重载都必须显式写明引用限定符。

```mermaid
flowchart TD
    subgraph L["左值对象调用: h.data()"]
        L1["*this 是左值 h"] --> L2["匹配 data() const&"] --> L3["返回内部 vector 常引用 (零拷贝借用)"]
    end
    subgraph R["右值临时对象调用: makeHolder().data()"]
        R1["*this 是右值临时对象"] --> R2["匹配 data() &&"] --> R3["return std::move(vals_) (直接掏空移走)"]
    end
```

### 2.2 `std::cbegin` / `std::cend` 如何统一容器与原生数组（Item 13）

C++98 时代使用 `const_iterator` 非常痛苦：不仅获取麻烦，连 `vec.insert(cit, val)` 都只认普通 `iterator`，逼得大家放弃 `const_iterator`。C++11 不仅让容器新增了 `.cbegin()`/`.cend()`，也把 `insert` 和 `erase` 改成了直接接收 `const_iterator`。

但在泛型模板里，如果你写 `c.cbegin()`，一旦调用方传进一个原生数组 `int a[4]`，编译立刻报错（数组没有成员函数）。C++14 补充的非成员版本 `std::cbegin(c)` 底层实现非常巧妙：

- 若传入 STL 容器 `c`，它相当于调用 `std::begin(static_cast<const C&>(c))`，精准返回 `const_iterator`；
- 若传入原生数组 `T (&arr)[N]`，数组重载版本会直接返回指向首元素的 `const T*` 指针，从而用同一份模板代码通吃 STL 容器、原生数组和仅提供自由函数 `begin` 的第三方容器。

### 2.3 `noexcept` 与 `std::vector` 强异常安全决策流（Item 14）

为什么少写一个 `noexcept`，`std::vector::push_back` 或 `emplace_back` 扩容时就不敢调用移动构造？这要从扩容的**强异常安全保证**说起：

1. **旧版拷贝搬迁的安全性**：拷贝构造只读旧数组，如果搬到第 3 个元素时内存耗尽抛异常，旧数组前 3 个元素依然完好无损，`vector` 只需销毁新缓冲区里那 2 个半成品就能完美回滚。
2. **移动搬迁的回滚困境**：移动构造会“掏空”旧元素里的指针资源。如果搬到第 3 个元素时抛异常，旧数组前 2 个元素已经被掏空，新数组又没建完，**数据彻底损坏，无法回滚**！
3. **`std::move_if_noexcept` 的保守放行策略**：因此标准库内部使用 `std::move_if_noexcept` 检查 `std::is_nothrow_move_constructible_v<T>`——**只有当你的移动构造明确承诺 `noexcept`（绝不抛异常）时，才敢调用移动**；否则只要类型可拷贝，就强行退回拷贝构造！

```mermaid
flowchart TD
    A["std::vector 触发扩容"] --> B["检查元素类型 T 的移动构造函数"]
    B --> C{"is_nothrow_move_constructible 为真?"}
    C -- "true (移动构造标了 noexcept)" --> D["调用移动构造搬迁元素 (零堆拷贝)"]
    C -- "false (未标 noexcept)" --> E{"T 是否支持拷贝构造?"}
    E -- "true" --> F["退回拷贝构造 (保证强异常安全)"]
    E -- "false (如 unique_ptr)" --> G["只能调用移动构造 (放弃强异常安全)"]
```

不过，千万不要把 `noexcept` 当成免费午餐乱加。`noexcept` 是函数公开接口的一部分（一旦加上，日后若想去掉会破坏所有依赖你的调用方）。对于有前置条件的**窄契约函数**（例如 `at(index)` 需要校验越界或可能分配内存），保留抛出异常的能力比盲目加 `noexcept` 安全得多。

| 条款 | 关键机制 | 常见误区 | 最佳实践 |
| :--- | :--- | :--- | :--- |
| **Item 12** | `override` 与 `&` / `&&` 引用限定 | 漏掉 `const` 或 `&` 静默隐藏基类；只给部分重载加限定 | 所有重写加 `override`；大成员 getter 提供 `const&` 与 `&&` 双版本 |
| **Item 13** | 非成员 `std::cbegin` / `std::cend` | 以为 `c.cbegin()` 已足够泛化 | 模板中统一使用 `std::cbegin(c)` / `std::cend(c)` 兼容原生数组 |
| **Item 14** | `noexcept` 接口契约 | 无脑给所有函数加 `noexcept`；手写移动构造忘写 `noexcept` | 移动操作、`swap`、析构优先 `noexcept`；泛型用 `noexcept(noexcept(...))` |

> [!note]- 🔎 进阶拓展：异常表优化、隐式 `noexcept` 与条件 `noexcept`
> - **汇编与异常表红利**：C++98 的 `throw()` 在抛异常时必须先完成局部对象栈展开，再调用 `std::unexpected()`；而 C++11 `noexcept` 允许编译器**省略栈展开清理表（landing pads）**直接调 `std::terminate()`，生成的代码体积更小、指令缓存命中率更高。
> - **隐式 `noexcept` 规则**：C++11 起，所有析构函数以及内存释放函数（`operator delete`）**默认隐式为 `noexcept(true)`**，除非某个成员/基类析构显式写了 `noexcept(false)`。
> - **条件 `noexcept` 写法**：`void swap(T& a, T& b) noexcept(noexcept(a.swap(b)));`——外层 `noexcept(...)` 是异常说明符，接收编译期布尔值；内层 `noexcept(expr)` 是**编译期运算符**（不会真的执行 `expr`），只检查表达式内部是否全为 `noexcept`。
> - **上下文关键字**：`override` 和 `final` 只出现在函数声明末尾时才是关键字，在变量名等其他位置依然合法（但不建议那样命名）。

---

## 三、动手实践：分步拆解与可运行实验

下面将三个条款拆为三个独立的 20~30 行实验，逐步验证每个机制。

### 步骤 1：创建实验目录并进入

先建立专属实验目录：

```bash
mkdir -p ~/cs-lab/emc06
```

- `mkdir -p`：创建多级目录 `~/cs-lab/emc06`，若已存在不报错。
- **预期输出**：无错误输出，返回终端提示符。

再切换到实验目录：

```bash
cd ~/cs-lab/emc06
```

- `cd`：将当前终端工作目录切换到 `~/cs-lab/emc06`。
- **预期输出**：终端提示符路径后缀变为 `~/cs-lab/emc06`。

---

### 实验 1：`override` 校验与 `&` / `&&` 引用限定分派（Item 12）

将以下 29 行代码保存为 `exp1_override_refqual.cpp`：

```cpp
// 文件名: exp1_override_refqual.cpp
#include <iostream>
#include <utility>
#include <vector>

struct Base {
    virtual void process() const& { std::cout << "Base::process() const&\n"; }
    virtual ~Base() = default;
};

struct Derived : Base {
    // const 与 & 必须与 Base 完全一致，否则 override 立即在编译期报错！
    void process() const& override { std::cout << "Derived::process() const& override\n"; }
};

class DataHolder {
    std::vector<int> vals_{1, 2, 3, 4};
public:
    const std::vector<int>& data() const& {
        std::cout << "data() const& (lvalue -> borrow const ref)\n";
        return vals_;
    }
    std::vector<int> data() && {
        std::cout << "data() &&     (rvalue -> move out!)\n";
        return std::move(vals_); // *this 即将销毁，直接移走内部 vector
    }
};

DataHolder makeHolder() { return DataHolder{}; }

int main() {
    Derived d;
    Base& bRef = d;
    bRef.process();

    DataHolder h;
    const auto& v1 = h.data();     // h 是具名左值 -> 匹配 const& 版本
    auto v2 = makeHolder().data(); // makeHolder() 是临时右值 -> 匹配 && 版本
    std::cout << "v1.size=" << v1.size() << ", v2.size=" << v2.size() << '\n';
    return 0;
}
```

**步骤 1.1：编译实验 1**

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp1_override_refqual.cpp -o exp1
```

- `-std=c++20`：启用 C++20 标准；`-Wall -Wextra`：开启全面警告；`-O2`：二级优化；`-o exp1`：输出可执行文件 `exp1`。
- **预期输出**：零警告零报错，生成 `exp1`。

**步骤 1.2：运行实验 1 并解读输出**

```bash
./exp1
```

```text
Derived::process() const& override
data() const& (lvalue -> borrow const ref)
data() &&     (rvalue -> move out!)
v1.size=4, v2.size=4
```

- **小改动验证**：把 `Derived::process()` 里的 `&` 删掉（只写 `void process() const override`），重新执行上述编译命令，你会立刻看到编译器报 `marked 'override', but does not override`，成功拦截签名不一致引发的多态失效。

---

### 实验 2：`std::cbegin` 通吃原生数组与 `const_iterator` 插入（Item 13）

将以下 22 行代码保存为 `exp2_cbegin_insert.cpp`：

```cpp
// 文件名: exp2_cbegin_insert.cpp
#include <algorithm>
#include <iostream>
#include <iterator>
#include <vector>

template <typename Container, typename T>
auto findPos(const Container& c, const T& target) {
    // 必须用非成员 std::cbegin(c)，才能同时支持原生数组和 STL 容器！
    auto it = std::find(std::cbegin(c), std::cend(c), target);
    return std::distance(std::cbegin(c), it);
}

int main() {
    int raw_arr[] = {10, 20, 30, 40};
    std::cout << "30 in raw_arr at index = " << findPos(raw_arr, 30) << '\n';

    std::vector<int> vec{100, 200, 300};
    auto cit = std::find(std::cbegin(vec), std::cend(vec), 200);
    if (cit != std::cend(vec)) {
        vec.insert(cit, 150); // C++11 起可直接把 const_iterator 传给 insert/erase
    }
    std::cout << "vec[1] after insert via const_iterator = " << vec[1] << '\n';
    return 0;
}
```

**步骤 2.1：编译并运行实验 2**

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp2_cbegin_insert.cpp -o exp2
```

```bash
./exp2
```

```text
30 in raw_arr at index = 2
vec[1] after insert via const_iterator = 150
```

- 第 1 行证明 `std::cbegin(raw_arr)` 成功在无成员函数的 C 数组上工作并定位到下标 `2`；第 2 行证明 `const_iterator` 可直接用于 `vec.insert()` 在 `200` 前插入 `150`。

---

### 实验 3：亲眼见证 `noexcept` 决定 `vector` 扩容走拷贝还是移动（Item 14）

将以下 29 行代码保存为 `exp3_vector_noexcept.cpp`：

```cpp
// 文件名: exp3_vector_noexcept.cpp
#include <iostream>
#include <type_traits>
#include <vector>

struct NoNoexcept {
    static inline int copies = 0, moves = 0;
    NoNoexcept() = default;
    NoNoexcept(const NoNoexcept&) { ++copies; }
    NoNoexcept(NoNoexcept&&) { ++moves; } // 故意不标 noexcept！
};

struct WithNoexcept {
    static inline int copies = 0, moves = 0;
    WithNoexcept() = default;
    WithNoexcept(const WithNoexcept&) { ++copies; }
    WithNoexcept(WithNoexcept&&) noexcept { ++moves; } // 承诺绝不抛异常！
};

int main() {
    std::cout << "is_nothrow_move<NoNoexcept>=" << std::is_nothrow_move_constructible_v<NoNoexcept>
              << ", <WithNoexcept>=" << std::is_nothrow_move_constructible_v<WithNoexcept> << '\n';

    std::vector<NoNoexcept> v_slow;
    std::vector<WithNoexcept> v_fast;
    for (int i = 0; i < 8; ++i) { // 8 次插入会经历 1->2->4->8 三次扩容（共搬迁 1+2+4=7 个元素）
        v_slow.emplace_back();
        v_fast.emplace_back();
    }
    std::cout << "NoNoexcept   -> copies=" << NoNoexcept::copies << ", moves=" << NoNoexcept::moves << '\n';
    std::cout << "WithNoexcept -> copies=" << WithNoexcept::copies << ", moves=" << WithNoexcept::moves << '\n';
    return 0;
}
```

**步骤 3.1：编译并运行实验 3**

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp3_vector_noexcept.cpp -o exp3
```

```bash
./exp3
```

**预期输出与关键数字解读：**

```text
is_nothrow_move<NoNoexcept>=0, <WithNoexcept>=1
NoNoexcept   -> copies=7, moves=0
WithNoexcept -> copies=0, moves=7
```

- `8` 次 `emplace_back` 触发 `1 -> 2 -> 4 -> 8` 共 3 次翻倍扩容，累计搬迁旧元素 `1 + 2 + 4 = 7` 次。
- `NoNoexcept` 因为 `is_nothrow_move_constructible_v` 为 `0`，7 次搬迁**全部退化为深拷贝**；而加上 `noexcept` 后立刻切换为 `copies=0, moves=7`。
- **小改动验证**：把 `NoNoexcept(const NoNoexcept&)` 改成 `= delete;`，再编译运行会看到 `NoNoexcept` 也能输出 `moves=7`——因为类型不可拷贝时，`std::move_if_noexcept` 别无选择只能冒险放行移动。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：手写移动构造函数忘加 `noexcept`，让容器退化成深拷贝

```cpp
// ❌ 错误写法：虽然写了移动构造，但 vector 扩容根本不敢调用它
class Buffer {
public:
    Buffer(Buffer&& rhs) : ptr_(rhs.ptr_) { rhs.ptr_ = nullptr; }
};

// ✅ 正确写法：显式承诺移动构造（与移动赋值）不抛异常
class Buffer {
public:
    Buffer(Buffer&& rhs) noexcept : ptr_(rhs.ptr_) { rhs.ptr_ = nullptr; }
};
```

- **排雷要点**：一旦手写移动操作，编译器不会自动替你补 `noexcept`；只要内部只搬迁指针、句柄或基础类型，就必须加上 `noexcept`。

### 4.2 踩坑 2：重写虚函数漏写 `override`，导致签名差一点就静默失效

```cpp
struct Base {
    virtual void flush() const;
};

// ❌ 错误写法：漏掉 const，编译器默默当成 FileBuffer 自己的新函数，多态完全不生效
class FileBuffer : public Base {
public:
    virtual void flush();
};

// ✅ 正确写法：不写冗长的 virtual，末尾强制加 override
class FileBuffer : public Base {
public:
    void flush() const override;
};
```

- **排雷要点**：用 `override` 代替重复写 `virtual`，任何 `const`、参数类型或 `&`/`&&` 差异都会在编译期立刻现形。

### 4.3 踩坑 3：泛型模板里直接写 `c.cbegin()`，遇上原生数组直接报错

```cpp
// ❌ 错误写法：传入 int arr[10] 时，成员函数 .cbegin() 无法编译
template <typename Container, typename T>
bool contains(const Container& c, const T& v) {
    return std::find(c.cbegin(), c.cend(), v) != c.cend();
}

// ✅ 正确写法：统一调用非成员 std::cbegin / std::cend
template <typename Container, typename T>
bool contains(const Container& c, const T& v) {
    return std::find(std::cbegin(c), std::cend(c), v) != std::cend(c);
}
```

- **排雷要点**：不仅 `cbegin`/`cend`，在手写泛型的 C++11 老工程里甚至可以自己封装 4 行 `cbegin(const C& c)` 转发到 `std::begin(c)`；C++14 及以上直接用 `std::cbegin`。

---

## 五、自测与面试追问

1. **为什么移动构造函数不加 `noexcept` 会导致 `std::vector` 扩容性能暴跌？**
2. **派生类重写基类虚函数需要满足哪些一致性条件？成员引用限定符 `&` / `&&` 算在内吗？**
3. **如果一个声明为 `noexcept` 的函数在运行期真的抛出了异常，会发生什么后果？能不能用它当“普通防异常开关”到处加？**

> [!tip]- 💡 点击查看解析
> 1. **强异常安全保证约束**：`vector` 扩容搬迁旧元素时，如果搬到一半抛异常，必须保证原缓冲区数据完好无损。若移动构造未标 `noexcept`，`std::move_if_noexcept` 害怕掏空旧对象后半途崩溃无法回滚，只能退回安全的拷贝构造（除非该类型本身不可拷贝）。
> 2. **虚函数重写 7 项匹配条件**：基类函数为 `virtual`、函数名一致、形参类型列表一致、`const`/`volatile` 一致、返回值与异常规范兼容、**成员引用限定符 `&`/`&&` 一致**、名字可见。全部靠尾部加 `override` 由编译器自动校验。
> 3. **直接强杀进程且可能不栈展开**：程序立即调用 `std::terminate()` 终止进程，且标准允许编译器**不执行栈展开**（局部对象的析构函数可能根本不会运行，造成资源泄漏）。因此只能给宽契约且确实不抛异常的函数（移动、交换、析构）加 `noexcept`。

---

## 六、本课通关打卡

- [ ] 能脱口而出 `std::vector` 扩容时调用 `std::move_if_noexcept` 的强异常安全决策逻辑
- [ ] 能准确说出虚函数重写的 7 项匹配条件（特别是 `const` 与 `&`/`&&` 引用限定）并坚持给所有重写加 `override`
- [ ] 已在 `~/cs-lab/emc06` 下依次编译运行 `exp1`、`exp2`、`exp3`，亲眼验证 `copies=7` 变为 `moves=7` 的对比输出

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[EMC-05_条款09-11_using模板别名enum_class与delete]]
- **下一课**：[[EMC-07_条款15-17_constexpr线程安全const与特殊成员表]]
- **进度打勾**：[[00_学习总控台(MOC)#03. 《Effective Modern C++》全 42 条款精读（16 课进阶选读；本轮未逐条核验）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

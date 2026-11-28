---
id: CPP-22
title: 纯虚接口类与对象切片内存截断防御
aliases:
  - CPP-22
  - 纯虚函数
  - 抽象类
  - 对象切片
  - Object Slicing
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 7, 20, 34"
  - "《C++ Core Guidelines》C.67, C.121"
  - "《Inside The C++ Object Model》Ch.4"
prerequisites:
  - "[[CPP-21_虚函数表vtable与vptr内存布局]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - abstract-class
  - pure-virtual
  - object-slicing
  - interview-high-freq
---

# CPP-22：纯虚接口类与对象切片内存截断防御

> [!abstract] 🧭 本课定位
> 学完本课，你能看穿“对象切片”在字节层面如何悄悄截断派生数据并重置 `vptr`，并用纯虚接口、`C.67` 禁拷贝与 `clone()` 彻底封死多态体系中的切片 Bug。
> - **上一课**：[[CPP-21_虚函数表vtable与vptr内存布局]] ｜ **下一课**：[[CPP-23_四种显式类型转换与RTTI边界]]
> - **跨学科联动**：[[CPP-17_析构拷贝控制与三五零法则]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 痛点一：表面毫无报错的“对象切片（Object Slicing）”
想象两个快递盒：基类 `Base` 是一个 **16 字节的小盒子**，派生类 `Derived` 是一个 **48 字节的大盒子**。
如果你写了一个函数 `void handle(Base b)`（**按值传参**），然后把 `Derived` 传进去，编译器**不会报任何错误**，甚至连警告都没有！

实际发生的却是灾难现场：栈上只分配了 16 字节给形参 `b`，`Derived` 超出的 32 字节成员被**齐根切掉**；更隐蔽的是，`b` 头部的 `vptr` 也被重置成了 `Base::vtable`，多态当场失效。

### 1.2 痛点二：只靠“自觉传引用”远远不够
就算你自己写函数时记得用 `const Base&`，你依然防不住别人写 `std::vector<Base>` 存子类、写 `catch (std::exception e)` 捕获异常，或者通过 `Base& ref1 = d1; ref1 = d2;` 制造“一半是 `d2`、一半是 `d1`”的畸形对象。

**核心直觉**：与其靠人肉提醒“别按值拷贝”，不如用 **纯虚接口（`= 0`）+ 禁用拷贝/移动（`C.67`）**，让编译器在编译期直接把“小盒子装大对象”的入口焊死！

> [!summary] ⚡ 核心结论
> 1. **对象切片双重破坏**：按值拷贝派生类给基类时，不仅派生类独有成员被截断丢弃，目标对象头部的 `vptr` 也会被初始化为 `Base::vtable`。
> 2. **纯虚接口防线**：含 `= 0` 纯虚函数的抽象类无法被按值实例化、无法按值传参，也无法放进 `std::vector<Base>`，从源头阻止切片。
> 3. **多态基类三件套（`C.67`）**：析构必须是 `public virtual`（或 `protected` 非虚），拷贝构造与拷贝赋值一律 `= delete`；确需多态复制时提供虚函数 `clone()`。
> 4. **传参与容器铁律**：多态传参一律用 `const Base&` 或 `Base*`，多态容器一律存 `std::vector<std::unique_ptr<Base>>`。

---

## 二、核心原理分步讲透

### 2.1 对象切片的字节级发生过程

当执行 `void pass_by_value(Base b)` 并传入 `Derived d` 时，底层到底发生了什么？

```mermaid
flowchart LR
    subgraph D["原派生类对象 d (48 Bytes)"]
        D1["0x00..0x07: vptr -> Derived::vtable"]
        D2["0x08..0x0F: int id = 1 + padding"]
        D3["0x10..0x2F: std::string extra (32B 派生专属)"]
    end

    subgraph B["按值形参 b (Base b, 仅 16 Bytes)"]
        B1["0x00..0x07: vptr 被重写为 Base::vtable!"]
        B2["0x08..0x0F: int id = 1 + padding"]
    end

    D1 -.->|"Base(const Base&) 不拷贝原 vptr"| B1
    D2 -->|"只拷贝基类子对象字段"| B2
    D3 -->|"❌ 超出 sizeof(Base), 齐根截断丢弃!"| X["数据永久蒸发"]
```

**关键原理：为什么连 `vptr` 也会变回 `Base::vtable`？**
按值传参等价于调用 `Base` 的拷贝构造函数 `Base b(d);`（`d` 隐式转为 `const Base&` 实参）。
C++ 规定：任何类的构造函数都不会从别人那里 `memcpy` 虚表指针，而是由编译器在函数开头**强行把新对象的 `vptr` 设为当前正在构造的类（`Base`）的虚表地址**！因此形参 `b` 成了货真价实的纯种 `Base` 对象。

**日常最容易中招的 3 个切片入口**：
1. **函数按值传参**：`void log_error(Base b)` 接收 `Derived`。
2. **容器直接存基类值**：`std::vector<Base> vec; vec.push_back(Derived{});`（容器每个槽位按 `sizeof(Base)` 连续排布，物理上根本放不下 `Derived`）。
3. **异常按值捕获**：`catch (std::exception e)` 捕获 `std::runtime_error("disk full")`，`what()` 信息直接退化，若再写 `throw e;` 会扔出被切残的副本。

### 2.2 纯虚函数（`= 0`）与 `C.67` 禁拷贝如何彻底防御

把关键虚函数写成纯虚函数 `virtual double area() const = 0;` 后，类立刻变成**抽象基类（Abstract Class）**：
- 编译器禁止任何人创建该类的独立对象，因此 `void f(IShape s)`、`std::vector<IShape>` 在编译阶段直接报错红牌。
- **为什么有了纯虚函数，还必须遵守 `C.67` 把拷贝操作 `= delete`？**
  - 哪怕 `IShape` 是抽象类，如果没禁用拷贝赋值，外部仍可能写出 `IShape& a = circle1; IShape& b = rect2; a = b;`！
  - 这条赋值只会调用 `IShape::operator=` 拷贝基类子对象字段，把 `circle1` 变成“基类数据来自 `rect2`、派生数据仍是 `circle1`”的分裂怪物（**部分赋值 / Partial Assignment**）。
  - 加上 `IShape(const IShape&) = delete;` 与 `IShape& operator=(const IShape&) = delete;`（注意：显式声明拷贝操作后，编译器也不会再隐式生成移动操作），所有切片与部分赋值漏洞全部封死！

### 2.3 虚析构释放链与多态基类速查表

```mermaid
flowchart TD
    A["delete base_ptr (实际指向 Derived)"] --> B{"Base::~Base() 是否为 virtual?"}
    B -->|"否 (非虚析构)"| C["静态绑定: 只调 ~Base(), ~Derived() 永不执行 -> UB & 泄漏"]
    B -->|"是 (虚析构)"| D["查对象头部 vptr -> vtable 析构槽位"]
    D --> E["先动态调用 ~Derived() 释放派生资源"]
    E --> F["编译器自动尾调用 ~Base() 释放基类资源"]
    F --> G["调用 operator delete 回收整块堆内存"]
```

| 设计项 | 常见错误写法 | 工业级标准写法 | 核心原因 |
| :--- | :--- | :--- | :--- |
| **析构函数** | 默认非虚析构 | `virtual ~IShape() = default;` | 确保 `delete base_ptr` 触发完整析构链 |
| **拷贝/移动** | 放任编译器默认生成 | 显式 `= delete`（遵循 `C.67`） | 彻底封死按值切片与部分赋值 |
| **多态复制** | 按值拷贝基类 | `virtual std::unique_ptr<IShape> clone() const = 0;` | 运行期按真实动态类型在堆上深拷贝 |
| **多态容器** | `std::vector<Base>` | `std::vector<std::unique_ptr<Base>>` | 避免入队切片，同时用 RAII 管理堆生命期 |
| **异常捕获** | `catch (std::exception e)` | `catch (const std::exception& e)` | 保留完整动态类型与错误详情 |

### 2.4 纯虚析构 `virtual ~Marker() = 0;` 的特殊规则

有时候一个接口类没有任何方法可设为 `= 0`，但你仍想让它成为抽象类（禁止外部直接实例化）。最常见做法是把析构函数声明为纯虚：`virtual ~Marker() = 0;`。

**极易踩坑的铁律**：哪怕析构函数写成了 `= 0`，**依然必须在类外提供函数体**（通常写 `inline Marker::~Marker() = default;`）！
这是因为派生类 `~MyMarker()` 执行完后，编译器会在尾部**静态强制调用** `Marker::~Marker()`；如果只写声明不写函数体，单文件编译能过，最终链接时必定报 `undefined reference` 错误。

> [!note]- 🔎 进阶拓展：Herb Sutter 析构双轨法则、普通纯虚函数默认体与闭集多态
> - **Herb Sutter 析构双轨法则**：基类的析构函数只有两种正确形态——要么 **`public virtual`**（允许外部通过 `Base*` 销毁），要么 **`protected` 非虚**（禁止外部 `delete base_ptr`，节省 8 字节 `vptr`，例如 `std::enable_shared_from_this`）。
> - **普通纯虚函数也能写默认实现**：在类外定义 `void Base::f() { ... }` 后，依然可以保留类内 `= 0`。这样既强迫每个子类必须显式重写 `f()`（不会不小心默默继承默认行为），又允许想复用默认逻辑的子类在重写体内显式调用 `Base::f();`（《Effective C++》Item 34）。
> - **闭集多态替代方案 `std::variant`**：如果子类集合在编译期固定已知（如 AST 表达式节点、有限状态机事件），优先使用 `std::variant<Circle, Rect>` + `std::visit`：纯栈上连续存储、0 次堆分配、0 个 `vptr`、天生零切片。

---

## 三、动手实践：分步拆解与可运行实验

### 3.0 准备本地实验目录

**步骤 1：创建并进入实验目录**
这一步干什么：创建 `~/cs-lab/cpp-22` 文件夹并进入，用于分别存放本课 3 个独立小实验。

```bash
mkdir -p ~/cs-lab/cpp-22 && cd ~/cs-lab/cpp-22
```

- 参数解释：
  - `mkdir -p`：按需递归创建目录，已存在时不报错。
  - `&& cd`：创建成功后切换当前终端目录至 `~/cs-lab/cpp-22`。
- 预期结果：当前目录切换成功，无报错输出。

---

### 实验 1：对象切片现场复现（`sizeof` 截断与 `vptr` 被重置）

这一实验干什么：对比 `pass_by_value` 和 `pass_by_ref`，亲眼看到派生类独有字段 `extra` 被切掉、`vptr` 退回基类虚表的全过程。

在当前目录新建 `exp1_slicing.cpp`：

```cpp
// 文件名：exp1_slicing.cpp
#include <iostream>
#include <string>

struct SliceableBase {
    int id{1};
    virtual ~SliceableBase() = default;
    virtual std::string info() const {
        return "Base(id=" + std::to_string(id) + ")";
    }
};

struct SliceableDerived : SliceableBase {
    std::string extra{"SECRET_DATA"}; // 派生类独有成员，按值拷贝给基类时将被齐根切掉！
    std::string info() const override {
        return "Derived(id=" + std::to_string(id) + ", extra=" + extra + ")";
    }
};

// 致命陷阱：按值接收基类，实参传入 Derived 时会调用 Base(const Base&)
void pass_by_value(SliceableBase b) {
    std::cout << "  by value (sizeof=" << sizeof(b) << "): " << b.info() << "\n";
}

// 正确做法：按 const 引用传递，只传地址、零拷贝、完整保留原对象 vptr
void pass_by_ref(const SliceableBase& b) {
    std::cout << "  by ref   (sizeof=" << sizeof(b) << "): " << b.info() << "\n";
}

int main() {
    SliceableDerived d;
    std::cout << "sizeof(SliceableBase)    = " << sizeof(SliceableBase) << " B\n";
    std::cout << "sizeof(SliceableDerived) = " << sizeof(SliceableDerived) << " B\n";
    pass_by_value(d);
    pass_by_ref(d);
    return 0;
}
```

**步骤 1：编译实验 1**
这一步干什么：使用 `-Wall -Wextra` 编译，观察编译器面对对象切片时是否会给出任何警告。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_slicing.cpp -o exp1
```
- 参数解释：`-std=c++20` 启用 C++20 标准；`-O2` 二级优化；`-Wall -Wextra` 开启常见与扩展警告；`-o exp1` 指定输出可执行文件名。
- 预期结果：注意！哪怕开了 `-Wall -Wextra`，**编译过程竟然零报错、零警告**。

**步骤 2：运行实验 1**
这一步干什么：运行 `./exp1` 对比按值传参和按引用传参的输出差异。

```bash
./exp1
```
- 预期输出（64 位 Linux 下 `std::string` 通常占 32B）：
```text
sizeof(SliceableBase)    = 16 B
sizeof(SliceableDerived) = 48 B
  by value (sizeof=16): Base(id=1)
  by ref   (sizeof=16): Derived(id=1, extra=SECRET_DATA)
```
- 输出解读：`pass_by_value(d)` 打印出 `Base(id=1)`——不仅 `extra` 丢失，`vptr` 也被重置成 `SliceableBase::vtable`；而 `pass_by_ref(d)` 精准派发到了 `Derived`。

---

### 实验 2：纯虚接口 + `C.67` 禁拷贝 + `clone()` 多态容器

这一实验干什么：使用纯虚接口 `IShape` 堵死切片，并通过 `clone()` 在 `std::vector<std::unique_ptr<IShape>>` 中实现多态深拷贝。

在当前目录新建 `exp2_clone_guard.cpp`：

```cpp
// 文件名：exp2_clone_guard.cpp
#include <iostream>
#include <memory>
#include <vector>

class IShape {
public:
    virtual ~IShape() = default;
    IShape(const IShape&) = delete;            // C.67：禁止拷贝构造与隐式移动
    IShape& operator=(const IShape&) = delete; // C.67：禁止拷贝赋值，防部分赋值
    virtual double area() const = 0;
    virtual std::unique_ptr<IShape> clone() const = 0;
protected:
    IShape() = default;
};

class Circle final : public IShape {
    double r_;
public:
    explicit Circle(double r) : r_(r) {}
    double area() const override { return 3.14159 * r_ * r_; }
    std::unique_ptr<IShape> clone() const override { return std::make_unique<Circle>(r_); }
};

int main() {
    std::vector<std::unique_ptr<IShape>> canvas;
    canvas.push_back(std::make_unique<Circle>(2.0));
    canvas.push_back(canvas[0]->clone());
    // IShape s = *canvas[0]; // 取消注释可验证编译期拦截！
    for (const auto& shape : canvas) {
        std::cout << "Circle area = " << shape->area() << "\n";
    }
    return 0;
}
```

**步骤 1：编译实验 2**
这一步干什么：编译 `exp2_clone_guard.cpp` 生成 `exp2`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_clone_guard.cpp -o exp2
```
- 参数解释：编译参数含义同实验 1，`-o exp2` 指定生成可执行文件 `exp2`。
- 预期结果：编译零警告通过。

**步骤 2：运行实验 2**
这一步干什么：执行 `./exp2`，验证 `clone()` 多态深拷贝结果。

```bash
./exp2
```
- 预期输出：
```text
Circle area = 12.5664
Circle area = 12.5664
```
- 输出解读：`canvas[0]->clone()` 在不知具体子类的前提下，成功复制出独立的新 `Circle` 对象。

**步骤 3：取消注释触发编译期拦截**
这一步干什么：取消 `// IShape s = *canvas[0];` 注释并重新编译，验证双重防御效果。

```bash
g++ -std=c++20 -Wall -Wextra exp2_clone_guard.cpp -o exp2
```
- 参数解释：去掉 `-O2` 加快报错检查，其余选项不变。
- 预期输出（报错核心片段）：
```text
error: cannot declare variable 's' to be of abstract type 'IShape'
error: use of deleted function 'IShape::IShape(const IShape&)'
```
- 输出解读：编译器同时以“抽象类不可实例化”和“拷贝构造已删除”两道红牌拦截切片。测完记得恢复注释。

---

### 实验 3：纯虚析构未写函数体的“编译过、链接挂”实验

这一实验干什么：验证只写 `virtual ~Marker() = 0;` 不写实现体时，为什么生成 `.o` 编译阶段能通过，直到最终链接才报错。

在当前目录新建 `exp3_pure_dtor.cpp`：

```cpp
// 文件名：exp3_pure_dtor.cpp
#include <iostream>

struct Marker {
    virtual ~Marker() = 0; // 只声明纯虚析构，故意不写类外定义！
};
// 第 3 步取消下面这行注释即可修复链接错误：
// inline Marker::~Marker() = default;

struct Impl : Marker {
    ~Impl() override { std::cout << "~Impl()\n"; }
};

int main() { Impl obj; return 0; }
```

**步骤 1：仅编译生成目标文件（不链接）**
这一步干什么：加 `-c` 参数让 `g++` 只编译生成 `.o` 目标文件，观察此时是否报错。

```bash
g++ -std=c++20 -c exp3_pure_dtor.cpp -o exp3.o
```
- 参数解释：`-c` 表示只执行预处理、编译和汇编，生成可重定位目标文件 `exp3.o`，**跳过链接阶段**；`-o exp3.o` 指定输出文件。
- 预期结果：**编译成功，零报错**！生成 `exp3.o` 时只需知道 `Marker::~Marker()` 签名就能生成未定址符号引用。

**步骤 2：执行链接阶段生成可执行文件**
这一步干什么：把 `exp3.o` 送给链接器生成最终程序 `exp3`，观察链接报错。

```bash
g++ exp3.o -o exp3
```

- 参数解释：直接传入 `.o` 文件时，`g++` 调用底层链接器 `ld` 解析所有未定址符号并合并标准库。
- 预期输出（报错核心片段）：
```text
undefined reference to `Marker::~Marker()'
collect2: error: ld returned 1 exit status
```
- 输出解读：链接器在所有 `.o` 里找不到 `Marker::~Marker()` 的机器码实现，最终报错退出！

**步骤 3：补上 `inline Marker::~Marker() = default;` 后重新编译链接**
这一步干什么：取消源码第 8 行的注释，一次性编译链接并运行验证通过。

```bash
g++ -std=c++20 exp3_pure_dtor.cpp -o exp3
```

```bash
./exp3
```

- 预期输出：`~Impl()`，程序正常退出。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：异常捕获按值写 `catch (std::exception e)`

```cpp
try {
    throw std::runtime_error("disk full");
// ❌ 错误：runtime_error 被切片为 std::exception，丢失 "disk full"！
// } catch (std::exception e) {
// ✅ 正确：常量引用捕获，完整保留动态类型与 what() 信息
} catch (const std::exception& e) {
    std::cerr << e.what() << "\n";
}
```

**排雷要点**：若需在 `catch` 块里把当前异常继续往外抛，必须写无操作数的 `throw;`，写 `throw e;` 会重新拷贝抛出一个残缺副本！

### 4.2 踩坑 2：用 `std::vector<Base>` 存放多态派生对象

```cpp
// ❌ 错误：vector 每个元素固定 sizeof(SliceableBase)，入队瞬间触发静态拷贝切片！
std::vector<SliceableBase> bad_items;
bad_items.push_back(SliceableDerived{});

// ✅ 正确：堆上存完整派生对象，容器存基类智能指针
std::vector<std::unique_ptr<IShape>> good_items;
good_items.push_back(std::make_unique<Circle>(2.0));
```

### 4.3 踩坑 3：基类拷贝导致“部分赋值（Partial Assignment）”

**排雷要点**：即使基类不是值传参，只要没 `= delete` 拷贝赋值，外部就能写出 `*base_ptr1 = *base_ptr2;`，导致左值对象的“基类字段变成右值的，派生字段还是自己的”状态撕裂。遵循 `C.67` 对多态基类禁用拷贝构造与拷贝赋值是最彻底的解法。

---

## 五、自测与面试追问

1. **纯虚函数 `virtual void f() = 0;` 可以有函数体实现吗？什么场景下会这么写？**
2. **为什么多态基类的析构函数必须是 `virtual` 的，但 `std::string`、`std::vector` 等非多态类却不加 `virtual`？**
3. **如果一个类只声明了纯虚析构 `virtual ~Marker() = 0;` 却忘了类外定义，为什么生成 `.o` 时不报错，最后链接可执行文件才报错？**

> [!tip]- 💡 点击查看解析
> 1. **可以有实现体**（必须写在类体外部 `void Base::f() { ... }`）。
>    - **用途（《Effective C++》Item 34）**：把“强制接口契约”与“可选缺省实现”分离。纯虚强迫每个子类必须显式重写 `f()`，避免新人忘记重写而默默继承不合适的默认逻辑；真正想复用默认逻辑的子类，只需在重写体里显式调用 `Base::f();`。
> 2. **多态析构链 vs 零开销原则**：
>    - 多态基类需要通过 `Base*` 销毁子类，只有虚析构才能查 `vtable` 先调 `~Derived()` 再调 `~Base()`，否则触发 UB。
>    - 非多态类一旦加 `virtual`，每个对象都会平白多出 8B `vptr`，且失去 `trivially_copyable` 属性与 C 语言内存布局兼容性，违背 C++ 零开销原则。
> 3. **编译期只校验声明，链接期才寻址定义**：
>    - 生成 `.o` 时，编译器只需看到 `Marker::~Marker()` 的函数声明，就能在 `~Impl()` 尾部生成一条未定址调用指令 `call Marker::~Marker()`。
>    - 直到链接器合并所有 `.o` 试图填补该函数地址时，才发现全工程找不到 `Marker::~Marker()` 的机器码实现，于是报 `undefined reference`。正解是类外补 `inline Marker::~Marker() = default;`。

---

## 六、本课通关打卡

- [ ] 能从字节截断与 `vptr` 被构造函数重置两方面，讲清对象切片的完整原理
- [ ] 已在本地独立跑通 `exp1`、`exp2`、`exp3`，亲手验证过“编译过、链接挂”的纯虚析构现象
- [ ] 牢记多态基类三件套：`public virtual` 析构、禁用拷贝（`C.67`）、容器一律存 `unique_ptr<Base>`

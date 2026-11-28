---
id: CPP-26
title: unique_ptr、自定义删除器与 Pimpl 惯用法
aliases:
  - CPP-26
  - unique_ptr
  - 自定义删除器
  - Pimpl
  - 编译防火墙
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《Effective Modern C++》Item 18, 21, 22"
  - "《C++ Core Guidelines》R.20, R.21, I.27"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-24_new_delete_placement_new与malloc区别]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - smart-pointer
  - unique-ptr
  - pimpl
  - ebo
  - interview-high-freq
---

# CPP-26：unique_ptr、自定义删除器与 Pimpl 惯用法

> [!abstract] 🧭 本课定位
> 学完本课后，你能写出体积只有 8 字节的零开销自定义删除器托管任意 C 资源句柄，并能亲手搭建多文件分离的 Pimpl 编译防火墙，彻底看懂不完整类型报错的底层编译原因。
> - **上一课**：[[CPP-25_内存对齐alignas结构体填充与伪共享]] ｜ **下一课**：[[CPP-27_shared_ptr控制块解剖与线程安全边界]]
> - **跨学科联动**：[[CPP-15_RAII资源获取即初始化与异常栈展开]] · [[CPP-17_析构拷贝控制与三五零法则]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在传统 C++ 工程里，裸指针 `Widget*` 永远带着两个无解的噩梦：第一是**所有权模糊**（拿到指针的函数不知道自己只是借用，还是有责任 `delete` 它）；第二是**资源释放手段单一**（`FILE*` 要用 `fclose`，`sqlite3*` 要用 `sqlite3_close`，难道每接一个 C 库就要手写一套重复的 RAII 包装类吗？）。

与此同时，大型 C++ 项目还有另一大工程痛点——**头文件级联重编译**。只要你在公共类 `Widget.hpp` 里偷偷加了一个私有成员 `std::unordered_map<int, std::string> cache_;`，工程里所有 `#include "Widget.hpp"` 的 500 个 `.cpp` 文件都必须被迫重新编译 20 分钟，甚至破坏动态库的 ABI 二进制布局。

`std::unique_ptr` 用零运行时代价同时治好了这两种病：

- **自定义删除器**：把释放逻辑编码进 `unique_ptr` 的第二个模板参数中，利用空基类优化让 8 字节指针直接托管任何 C 句柄，离开作用域自动精准释放。
- **Pimpl（Pointer to Implementation）**：在头文件里只放一根前向声明指针 `std::unique_ptr<Impl> pimpl_;`，把所有私有成员与重型第三方头文件全关进 `.cpp` 内部，立起一道坚固的“编译防火墙”。

> [!summary] ⚡ 核心结论
> 1. **零开销独占**：`std::unique_ptr` 没有控制块、没有原子计数，禁止拷贝只能 `std::move`；搭配默认或无状态仿函数删除器，体积和裸指针完全一样（**8 字节**）。
> 2. **删除器决定大小与内联**：优先使用**无状态仿函数**或 **C++20 无捕获 Lambda**（保持 8B 且可内联）；直接传入**函数指针**会让体积翻倍到 **16B** 且阻止内联。
> 3. **优先用 `std::make_unique`**：消除重复类型名并保证异常安全（只有在传入自定义删除器或大括号聚合初始化时直接构造）。
> 4. **Pimpl 头分离铁律**：头文件里**只声明** `~Widget();` 和移动操作；必须把 `Widget::~Widget() = default;` 等定义写到 `.cpp` 中 **`struct Widget::Impl` 完整定义之后**。

---

## 二、核心原理分步讲透

### 2.1 自定义删除器的内存布局：8 字节 vs 16 字节

`std::unique_ptr<T, Deleter>` 不仅要保存资源指针 `T* ptr_`，还要保存一份删除器 `Deleter` 实例。决定它占 8 字节还是 16 字节的分水岭，在于 `Deleter` **有没有运行时状态**。

```mermaid
flowchart TD
    subgraph C1["Case 1: 无状态仿函数删除器 FileCloser — sizeof = 8B (与裸指针一致)"]
        direction LR
        P1["0x00..0x07: FILE* ptr_ (8B)"] --> D1["偏移重叠 (0B): FileCloser 空对象压缩"]
        D1 -.->|"编译期静态绑定并内联"| F1["析构直接展开 fclose(ptr_)"]
    end
    subgraph C2["Case 2: 函数指针删除器 int(*)(FILE*) — sizeof = 16B (体积翻倍)"]
        direction LR
        P2["0x00..0x07: FILE* ptr_ (8B)"] --> D2["0x08..0x0F: 函数指针 deleter_ (8B)"]
        D2 -.->|"运行时读取地址间接跳转"| F2["析构通过函数指针调用 (*deleter_)(ptr_)"]
    end
```

| 实例类型 | 字节偏移 | 占用大小 | 内部存储字段 | 底层布局机制 |
| :--- | :---: | :---: | :--- | :--- |
| **`std::unique_ptr<FILE, FileCloser>`** | `0x00..0x07` | 8 B | `FILE* ptr_` | 资源句柄裸指针 |
| | *(共享地址)* | **0 B** | `FileCloser` 实例 | EBO / `[[no_unique_address]]` 空对象压缩 |
| **`std::unique_ptr<FILE, decltype(&std::fclose)>`** | `0x00..0x07` | 8 B | `FILE* ptr_` | 资源句柄裸指针 |
| | `0x08..0x0F` | **8 B** | `int (*deleter_)(FILE*)` | 保存运行期目标函数入口地址 |

- **无状态仿函数 / 无捕获 Lambda**：没有成员变量，借助上一课学过的空基类优化（EBO）或 C++20 `[[no_unique_address]]`，删除器成员被压缩到 **0 字节**，析构调用在编译期直接静态内联展开。
- **函数指针（如 `decltype(&std::fclose)`）**：在类型系统眼里，“所有 `int (*)(FILE*)` 签名的函数指针”都是同一个类型，运行时具体指向哪个函数必须存进对象内部，导致 `sizeof` 膨胀为 **16 字节**；更危险的是，构造时如果忘了传入第二个参数 `&std::fclose`，函数指针会默认初始化为 `nullptr`！

| 删除器写法 | `sizeof(unique_ptr)` | 能否编译期内联 | 推荐度 |
| :--- | :---: | :---: | :--- |
| **无状态仿函数** `struct Closer { void operator()(FILE* f) const; };` | **8 bytes** | ✅ 可以 | **⭐⭐⭐⭐⭐（工业首选，可跨模块复用）** |
| **无捕获 Lambda** `decltype([](FILE* f){ std::fclose(f); })` | **8 bytes** | ✅ 可以 | **⭐⭐⭐⭐（C++20 局部一次性简洁写法）** |
| **函数指针** `decltype(&std::fclose)` | 16 bytes | ❌ 间接跳转 | ⭐⭐（体积翻倍且构造必须显式传指针） |

### 2.2 Pimpl 编译防火墙与“不完整类型报错”的完整推演

在头文件 `widget.hpp` 里，我们不想让调用方 `client.cpp` 看到 `<unordered_map>` 等重型实现细节，于是只写前向声明 `struct Impl;`：

```mermaid
flowchart LR
    A["client.cpp (#include widget.hpp)"] --> B["widget.hpp (仅前向声明 struct Impl; 并声明 ~Widget();)"]
    B -.->|"重型私有成员与头文件对 client.cpp 完全不可见!"| C["widget.cpp (定义完整 struct Widget::Impl + 重型头文件)"]
    C --> D["Widget::~Widget() = default; (此时 Impl 完整, default_delete 编译通过!)"]
```

很多初学者踩过这个坑：在 `widget.hpp` 里偷懒不写 `~Widget();`，或者直接写成 `~Widget() = default;`，结果 `client.cpp` 一编译就炸出 `invalid application of 'sizeof' to incomplete type 'Widget::Impl'`。原因就在这三步链条里：

1. **隐式内联生成析构**：如果你在头文件里没声明 `~Widget();`（或写了 `= default`），编译器在编译 `client.cpp` 时，会在 `Widget` 离开作用域处就地隐式生成 `~Widget()` 的实现代码。
2. **触发 `default_delete` 静态断言**：生成 `~Widget()` 必须调用成员 `pimpl_` 的析构函数，即实例化 `std::default_delete<Impl>::operator()`。而标准库源码第一行就是 `static_assert(sizeof(Impl) > 0, "can't delete an incomplete type")`。
3. **不完整类型撞墙**：可 `client.cpp` 只读过 `widget.hpp`，里面只有一句前向声明 `struct Impl;`，编译器根本不知道 `Impl` 有多大，当场编译失败！

只要你在 `widget.hpp` 里**仅声明 `~Widget();`**，再把 `Widget::~Widget() = default;` 写进 `widget.cpp` 中 `struct Widget::Impl { ... };` 的后面，问题就迎刃而解：`client.cpp` 只需要生成一条调用外部符号 `_ZN6WidgetD1Ev` 的指令，真正的 `default_delete<Impl>` 实例化被完美推迟到了已经看到完整 `Impl` 的 `widget.cpp` 中！

#### 为什么移动构造和移动赋值也必须搬到 `.cpp`？

- **移动构造**：一旦我们在头文件手动声明了 `~Widget();`，编译器就会取消自动生成移动构造与移动赋值（参见 [[CPP-17_析构拷贝控制与三五零法则]]）。
- **移动赋值**：就算强行在头文件写 `Widget& operator=(Widget&&) = default;`，当执行 `w2 = std::move(w1);` 时，必须先销毁 `w2` 原先持有的旧 `pimpl_`，同样会瞬间实例化 `std::default_delete<Impl>` 并触发不完整类型报错！因此**析构、移动构造、移动赋值三者必须统一在 `.hpp` 声明，在 `.cpp` `= default`**。

### 2.3 工厂契约与非所有权传参规范（R.30）

`std::unique_ptr` 在接口设计上还有两条极有用的工程习惯：

- **工厂函数返回 `std::unique_ptr<Base>`**：它是一个**单向零成本升级契约**——调用方拿回去可以直接移动赋值给 `std::shared_ptr<Base> sp = make_widget();`；如果调用方只需独占使用，就完全不用付出控制块和原子计数的代价。反过来，如果工厂一开始就返回 `shared_ptr`，就再也退不回轻量级独占模式了。
- **借用读取不传智能指针**：如果函数只是读取或修改对象内容而**不接管生命周期**，参数请直接写 `const Widget&` 或 `Widget*`，不要写 `const std::unique_ptr<Widget>&`，后者会强迫调用方必须把对象建在堆上并用 `unique_ptr` 包装。

> [!note]- 🔎 进阶拓展：Copyable Pimpl、Fast Pimpl 与不初始化大数组
> - **需要值语义拷贝怎么办？（Copyable Pimpl）**：在头文件额外声明 `Widget(const Widget&);` 与 `Widget& operator=(const Widget&);`，在 `.cpp` 里写深拷贝构造：`pimpl_(rhs.pimpl_ ? std::make_unique<Impl>(*rhs.pimpl_) : nullptr)`。
> - **追求零堆分配？（Fast Pimpl）**：在头文件直接预留 `alignas(64) std::byte storage_[kSize];`，在 `.cpp` 里用上一课学过的 placement new 原地构造 `Impl`，并用 `static_assert(sizeof(Impl) <= sizeof(storage_))` 守卫空间（代价是改动 `kSize` 会影响头文件 ABI 大小）。
> - **C++20 大数组跳过清零开销**：分配 100MB 字节接收缓冲区时，用 `std::make_unique_for_overwrite<std::byte[]>(100'000'000)` 替代 `make_unique`，避免提前触发全量清零与大量 OS 缺页中断。

---

## 三、动手实践：分步拆解与可运行实验

本节拆成 **2 个独立实验**：实验 1 单文件验证删除器体积（8B vs 16B）；实验 2 真正拆成 `widget.hpp`、`widget.cpp`、`client.cpp` 三个独立文件分步编译，亲手验证编译防火墙与经典报错。

### 步骤 1：创建实验目录并进入

**这一步干什么**：建立实验目录 `~/cs-lab/cpp-26` 并切换过去。

```bash
mkdir -p ~/cs-lab/cpp-26 && cd ~/cs-lab/cpp-26
```

- `mkdir -p`：若 `~/cs-lab` 尚不存在则连带创建，目录已存在时不报错。
- `&&`：创建成功后再切换到该目录。
- **预期输出**：无输出，提示符进入 `~/cs-lab/cpp-26`。

---

### 实验 1：对比无状态删除器（8B）与函数指针删除器（16B）

在当前目录创建 `exp1_deleter.cpp`（27 行），直观对比两种自定义删除器的对象体积与自动释放时机：

```cpp
#include <iostream>
#include <memory>

struct MockHandle { int fd; };

void close_handle(MockHandle* h) {
    std::cout << "  [Deleter] closing fd=" << h->fd << "\n";
    delete h;
}

// 无状态仿函数：无成员变量，借助 EBO / [[no_unique_address]] 占 0 字节
struct HandleCloser {
    void operator()(MockHandle* h) const noexcept { close_handle(h); }
};

int main() {
    using PtrFunctor = std::unique_ptr<MockHandle, HandleCloser>;
    using PtrFuncPtr = std::unique_ptr<MockHandle, decltype(&close_handle)>;

    std::cout << "sizeof(raw ptr)    = " << sizeof(MockHandle*) << "\n";
    std::cout << "sizeof(PtrFunctor) = " << sizeof(PtrFunctor) << "\n";
    std::cout << "sizeof(PtrFuncPtr) = " << sizeof(PtrFuncPtr) << "\n";

    PtrFunctor f_ptr(new MockHandle{42});                 // 无需传删除器实例
    PtrFuncPtr p_ptr(new MockHandle{7}, &close_handle);  // 必须显式传入函数地址！
    return 0;
}
```

#### 步骤 2：编译实验 1 源码

**这一步干什么**：把 `exp1_deleter.cpp` 编译为可执行文件 `exp1_deleter`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_deleter.cpp -o exp1_deleter
```

- `-std=c++20`：启用 C++20 标准。
- `-O2`：开启二级优化（生产模式下观察 EBO 零开销）。
- `-Wall -Wextra`：打开常见及额外警告检查。
- `-o exp1_deleter`：指定输出可执行文件名。
- **预期输出**：零警告零错误完成编译。

#### 步骤 3：运行实验 1 并解读输出

**这一步干什么**：运行程序验证大小对比及栈退回时的逆序自动释放。

```bash
./exp1_deleter
```

- **预期输出与关键字段解读**：

```text
sizeof(raw ptr)    = 8
sizeof(PtrFunctor) = 8
sizeof(PtrFuncPtr) = 16
  [Deleter] closing fd=7
  [Deleter] closing fd=42
```

注意两点：`PtrFunctor` 与裸指针完全一样只有 **8 字节**，而 `PtrFuncPtr` 膨胀到了 **16 字节**；同时后声明的 `p_ptr`（`fd=7`）先于 `f_ptr`（`fd=42`）析构，严格符合栈对象 LIFO 逆序销毁原则。

---

### 实验 2：真正三文件分离实现 Pimpl 编译防火墙

在当前目录依次创建以下 3 个极简文件（模拟真实工程的头文件隔离）：

1. **`widget.hpp`**（13 行 —— 对外头文件，故意不包含 `<string>`）：

```cpp
#pragma once
#include <memory>

class Widget {
    struct Impl; // 不完整类型，隐藏所有私有成员与重型依赖
    std::unique_ptr<Impl> pimpl_;
public:
    explicit Widget(const char* name);
    ~Widget();                            // 铁律：只声明，绝不在此写 = default
    Widget(Widget&&) noexcept;
    Widget& operator=(Widget&&) noexcept;
    void greet() const;
};
```

2. **`widget.cpp`**（18 行 —— 实现文件，先完整定义 `Impl`，再落盘特殊成员函数）：

```cpp
#include "widget.hpp"
#include <iostream>
#include <string>

struct Widget::Impl {
    std::string name;
    explicit Impl(const char* n) : name(n) { std::cout << "  [Impl Ctor] " << name << "\n"; }
    ~Impl() { std::cout << "  [Impl Dtor] " << name << "\n"; }
};

Widget::Widget(const char* name) : pimpl_(std::make_unique<Impl>(name)) {}
Widget::~Widget() = default;                    // 此时 Impl 已完整，编译通过！
Widget::Widget(Widget&&) noexcept = default;
Widget& Widget::operator=(Widget&&) noexcept = default;

void Widget::greet() const {
    if (pimpl_) std::cout << "  Hello from Pimpl: " << pimpl_->name << "\n";
}
```

3. **`client.cpp`**（12 行 —— 客户端代码，对 `Impl` 一无所知）：

```cpp
#include "widget.hpp"
#include <utility>

int main() {
    Widget w1("EngineV2");
    Widget w2 = std::move(w1); // 所有权转移给 w2，w1.pimpl_ 变为 nullptr
    w1.greet();                // 安全跳过
    w2.greet();
    return 0;
}
```

#### 步骤 4：单独编译客户端 `client.cpp`

**这一步干什么**：模拟大工程里独立编译调用方，验证 `client.cpp` 在完全看不到 `Impl` 定义和 `<string>` 的前提下能否编译通过。

```bash
g++ -std=c++20 -O2 -Wall -Wextra -c client.cpp -o client.o
```

- `-c`：只编译（Compile）不链接（Link），把源码翻译为目标文件 `.o`（此时只需头文件符号声明，不要求找到 `~Widget()` 的函数体）。
- `-o client.o`：指定输出的目标文件名称。
- **预期输出**：零警告通过，生成 `client.o`。

#### 步骤 5：单独编译实现端 `widget.cpp`

**这一步干什么**：独立编译包含完整 `Impl` 定义的实现单元 `widget.cpp`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra -c widget.cpp -o widget.o
```

- `-c`：同样只编译成目标文件 `widget.o`，在这里编译器才真正展开 `std::default_delete<Widget::Impl>`。
- **预期输出**：零警告通过，生成 `widget.o`。

#### 步骤 6：将两个目标文件链接为最终程序

**这一步干什么**：把 `client.o` 留下的未定义符号引用与 `widget.o` 导出的函数体地址缝合在一起。

```bash
g++ client.o widget.o -o pimpl_demo
```

- 这里不加 `-c`，输入是两个已经编译好的 `.o` 目标文件，因此 `g++` 直接调用链接器 `ld` 生成可执行文件 `pimpl_demo`。
- **预期输出**：无输出报错，生成 `pimpl_demo`。

#### 步骤 7：运行并验证移动后的安全生命周期

**这一步干什么**：执行 `pimpl_demo`，确认移动后只构造了一次 `Impl`，且析构时只释放了一次（`w1` 的空指针被安全跳过）。

```bash
./pimpl_demo
```

- **预期输出与关键字段解读**：

```text
  [Impl Ctor] EngineV2
  Hello from Pimpl: EngineV2
  [Impl Dtor] EngineV2
```

#### 步骤 8（亲手复现经典报错）：把 `~Widget();` 改错看编译器怎么骂

**这一步干什么**：把 `widget.hpp` 第 9 行临时改成 `~Widget() = default;`，然后只重新编译 `client.cpp`，直观理解编译防火墙为什么怕头文件内联析构。

```bash
g++ -std=c++20 -c client.cpp -o client.o
```

- **预期输出与关键字段解读**：编译器立刻报错 `invalid application of 'sizeof' to incomplete type 'Widget::Impl'`，报错栈会清晰指到 `std::default_delete<Widget::Impl>::operator()`。验证完毕记得改回 `~Widget();`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：同一裸指针交给两个 `unique_ptr`，或用 `unique_ptr<T>` 接管 `new T[]`

```diff
-int* raw = new int(5);
-std::unique_ptr<int> p1(raw), p2(raw);   // ❌ Double Free 必爆!
-std::unique_ptr<int> arr(new int[10]);   // ❌ 析构误调 delete 而非 delete[], 堆损坏!
+auto p1 = std::make_unique<int>(5);      // ✅ 裸指针不落地，所有权唯一受控
+auto arr = std::make_unique<int[]>(10);  // ✅ 数组特化版 (业务层首选 std::vector<int>)
```

- **原因**：`unique_ptr` 默认使用 `delete`；把同一裸指针塞给两个独立 `unique_ptr` 必定重复释放；接管数组时必须使用 `unique_ptr<T[]>` 特化版才会调用 `delete[]`。

### 4.2 踩坑 2：只因“函数接收智能指针看着更现代”就写 `const std::unique_ptr<Widget>&`

```diff
-void render(const std::unique_ptr<Widget>& w); // ❌ 强迫调用方必须堆分配且包成 unique_ptr
+void render(const Widget& w);                  // ✅ 只借用读取时，传引用或裸指针即可
```

- **原因**：根据 `C++ Core Guidelines R.30`，只有当函数要**夺走所有权**（Sink）时才按值传 `std::unique_ptr<Widget>`；只是读取或操作对象状态，传 `const Widget&` 或 `Widget*` 能同时兼容栈对象、`unique_ptr` 和 `shared_ptr`。

### 4.3 踩坑 3：Pimpl 移动后忘记判空 `pimpl_`

```diff
 void Widget::greet() const {
-    std::cout << pimpl_->name << "\n";     // ❌ 若当前对象刚被 std::move 走，空指针解引用崩溃!
+    if (pimpl_) std::cout << pimpl_->name << "\n"; // ✅ moved-from 状态 pimpl_ 为 nullptr
 }
```

- **原因**：`Widget w2 = std::move(w1);` 执行后，`w1.pimpl_` 会被合法置空。所有公开成员函数如果允许被 moved-from 对象调用，必须先判空或声明前置条件。

---

## 五、自测与面试追问

1. **`p.release()` 和 `p.reset()` 有什么本质区别？哪一个丢弃返回值会立刻内存泄漏？**
2. **为什么工厂函数（Factory）最推荐返回 `std::unique_ptr<Base>` 而不是 `std::shared_ptr<Base>`？**
3. **为什么用 `std::unique_ptr` 实现 Pimpl 时析构函数必须放 `.cpp` 定义，而 `std::shared_ptr` 却不需要？**

> [!tip]- 💡 点击查看解析
> 1. **“交出控制权” vs “销毁旧对象”**：
>    - `p.release()` 仅仅把内部指针置为 `nullptr` 并返回原裸指针，**绝不释放内存**；如果调用方没接住返回值就丢弃，当场内存泄漏。
>    - `p.reset(new_ptr)` 会先用删除器**销毁当前托管的旧对象**，再去接管新指针（无参 `p.reset()` 等价于 `p = nullptr;`）。
> 2. **单向零成本升级契约**：
>    - `std::unique_ptr` 可以通过移动构造无缝隐式升级为 `std::shared_ptr`（`std::shared_ptr<Base> sp = factory();`），反之无法降级。
>    - 返回 `unique_ptr` 把主动权留给调用方：需要独占就享受零控制块开销，需要共享时再由调用方按需升级。
> 3. **编译期静态绑定 vs 构造期类型擦除**：
>    - `unique_ptr` 把删除器 `default_delete<Impl>` 作为类型的一部分静态绑定在析构点展开，因此析构所在编译单元必须看到完整的 `Impl` 定义（`sizeof(Impl) > 0`）。
>    - `shared_ptr` 在**构造函数**（在 `widget.cpp` 中执行）里就已经把调用 `delete` 的类型擦除函数指针存进了控制块；到 `client.cpp` 析构时只需通过控制块指针间接调用，无需知道 `Impl` 的布局。但 `shared_ptr` 多出控制块堆分配与原子计数开销，因此 Pimpl 首选仍是 `unique_ptr`。

---

## 六、本课通关打卡

- [ ] 能画出无状态仿函数删除器（8B）与函数指针删除器（16B）的内存布局差异，并解释 EBO / `[[no_unique_address]]` 的作用。
- [ ] 已在本地用三文件（`widget.hpp`、`widget.cpp`、`client.cpp`）分步编译运行过 Pimpl，并亲手复现过 `sizeof incomplete type` 经典报错。
- [ ] 牢记 `release()` 与 `reset()` 的区别、工厂函数优先返回 `std::unique_ptr`，以及借用传参优先用 `T&` / `T*`。

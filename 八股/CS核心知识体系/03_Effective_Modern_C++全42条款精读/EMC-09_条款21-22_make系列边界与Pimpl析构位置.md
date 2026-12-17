---
id: EMC-09
title: "条款21-22：make 系列边界与 Pimpl 析构位置"
aliases:
  - EMC-09
  - make_unique与make_shared边界
  - Pimpl惯用法与unique_ptr析构位置
module: "03_Effective_Modern_C++全42条款精读"
source_books:
  - "Scott Meyers, Effective Modern C++, Item 21 & Item 22"
  - "C++20 Standard [unique.ptr.dltr.dflt], [util.smartptr.shared.create]"
prerequisites:
  - "[[EMC-08_条款18-20_unique_ptr_shared_ptr控制块与weak_ptr]]"
  - "[[EMC-07_条款15-17_constexpr线程安全const与特殊成员表]]"
status: todo
estimated_minutes: 30
tags:
  - cpp/modern-cpp
  - cpp/make-shared
  - cpp/pimpl
  - cpp/smart-pointers
  - interview/high-freq
---

# EMC-09：条款21-22：make 系列边界与 Pimpl 析构位置

> [!abstract] 🧭 本课定位
> 学完本课，你能摸清 `std::make_shared` 合并分配隐藏的内存滞留陷阱，并彻底解决 Pimpl + `std::unique_ptr` 经典的“不完整类型编译报错”。
> - **上一课**：[[EMC-08_条款18-20_unique_ptr_shared_ptr控制块与weak_ptr]] ｜ **下一课**：[[EMC-10_条款23-25_move_forward本质万能引用与RVO禁move]]
> - **跨学科联动**：[[EMC-04_条款07-08_括号花括号劫持与nullptr转发]] · [[EMC-07_条款15-17_constexpr线程安全const与特殊成员表]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

学会智能指针后，工程里紧接着会碰到两个极其隐蔽的落地暗雷：

1. **`make` 系列的双刃剑（Item 21）**：如果直接写 `process(std::shared_ptr<Widget>(new Widget), computePriority())`，在 C++17 之前编译器可能按“先 `new Widget` $\rightarrow$ 再调 `computePriority()` $\rightarrow$ 最后构造 `shared_ptr`”交错求值；一旦 `computePriority()` 抛异常，刚 `new` 出的内存当场泄漏！`std::make_shared` 能消除这种泄漏，还能把对象和控制块合并成**一次堆分配**。但“捆绑在一起”也有代价——如果对象 500 MB 而控制块才 32 B，只要还有个 `weak_ptr` 活着，这 500 MB 就得陪控制块一起拖到最后才能释放！
2. **Pimpl 的编译防火墙与析构死穴（Item 22）**：大型项目里只要改一个类头文件的私有成员，所有包含该头文件的 `.cpp` 都要全部重编。Pimpl 惯用法把私有成员全塞进 `.cpp` 里的 `struct Impl`，头文件只放一个前置声明加 `std::unique_ptr<Impl>`。但如果直接在头文件让编译器默认生成 `~Widget()`，`unique_ptr` 默认删除器看不到 `Impl` 的完整大小，立刻编译失败！

> [!summary] ⚡ 核心结论
> 1. **常规首选 `make_unique` / `make_shared`**：避免重复写类型名（DRY）、消除实参交错求值异常泄漏，且 `make_shared` 单次堆分配对 CPU 缓存更友好。
> 2. **`make` 系列 4 大不适用边界**：① 需自定义删除器；② 需花括号列表初始化（除非先建 `auto il = {...}`）；③ 类重载了定制 `operator new`/`delete`；④ **超大对象 + 长寿 `weak_ptr`**。
> 3. **Pimpl + `unique_ptr` 析构必须落进 `.cpp`**：`.h` 中只声明 `~Widget();`，等 `.cpp` 定义完 `struct Widget::Impl` 后再写 `Widget::~Widget() = default;`。
> 4. **移动操作同样要落进 `.cpp`**：声明析构会抑制编译器生成默认移动（Item 17），且移动构造/赋值也要求 `Impl` 完整，必须一并在 `.h` 声明、`.cpp` 中 `= default`。

---

## 二、核心原理分步讲透

### 2.1 `make` 系列的优势与 4 大禁用边界（Item 21）

日常构造智能指针时，写 `auto sp = std::make_shared<Widget>(args...);` 只需写一次 `Widget`，且把函数调用参数完全封装进标准库函数内部，杜绝了半路抛异常导致的裸指针泄漏。

然而，遇到以下 **4 种情况** 时，必须放弃 `make_unique` / `make_shared`，退回“独立语句先构造智能指针，再 `std::move` 传参”：

1. **需要自定义删除器**：`make_unique` 和 `make_shared` 根本没有接收自定义删除器的函数参数，只能写 `std::shared_ptr<Widget> sp(new Widget, customDel);`。
2. **需要用花括号 `{...}` 初始化（如 `std::vector`）**：`make` 系列内部完美转发使用的是**圆括号 `()`**，所以 `std::make_shared<std::vector<int>>(5, 20)` 造出的是 5 个 `20`，而不是 `{5, 20}` 两个元素！若想用 `make` 系列传初始化列表，必须先建局部变量 `auto il = {5, 20};` 再传 `il`。
3. **类自定义了 `operator new` 与 `operator delete`**：这类内存池分配器往往按精准的 `sizeof(T)` 设计；而 `std::make_shared<T>` 会一次性向全局堆申请 `sizeof(ControlBlock) + sizeof(T)` 的合并大块，直接绕过类定制的内存池。
4. **超大对象 + 长期存活的 `weak_ptr`（最隐蔽的陷阱）**：

```mermaid
flowchart TD
    subgraph A["独立 new 分配 (2 次 malloc)"]
        A1["堆块 1 (32 B): Control Block\nstrong=0, weak=1"]
        A2["堆块 2 (500 MB): HugeObj\nstrong==0 时立即 free 归还 OS!"]
    end
    subgraph B["std::make_shared 合并分配 (1 次 malloc)"]
        B1["单块连续内存 (32 B + 500 MB):\nControl Block + HugeObj (~HugeObj 已调, 但整块未 free!)"]
        B2["只要还有 1 个 weak_ptr 活着, 500 MB 无法归还 OS!"]
        B1 --> B2
    end
```

由于控制块和业务对象在同一块 `malloc` 内存里，当最后一个 `shared_ptr` 销毁时，编译器虽然调用了 `~HugeObj()` 析构函数，但**整块 500 MB 堆内存无法局部归还操作系统**，必须一直等到最后一个 `weak_ptr` 也销毁后才能一并 `free`。

### 2.2 Pimpl 惯用法：`unique_ptr` 析构与移动为何必须进 `.cpp`（Item 22）

Pimpl（Pointer to Implementation）把类的所有私有数据成员剥离到 `.cpp` 中的 `struct Widget::Impl`，头文件里只留下前置声明 `struct Impl;` 和成员 `std::unique_ptr<Impl> pImpl_;`。

```mermaid
flowchart TD
    A["Widget.h 中仅有 struct Impl 前置声明"] --> B{"成员智能指针类型?"}
    B -- "unique_ptr of Impl" --> C["删除器 default_delete 是类型一部分"]
    C --> D["析构或移动赋值会检查 sizeof(Impl) > 0"]
    D --> E["必须在 Widget.cpp (Impl 完整定义后)\n实现 ~Widget() 与移动操作 = default"]
    B -- "shared_ptr of Impl" --> F["删除器类型擦除存入堆上控制块"]
    F --> G["仅在 Widget.cpp 构造函数创建时实例化一次"]
    G --> H["Widget.h 无需手写析构或移动操作"]
```

为什么 `std::unique_ptr<Impl>` 如此苛刻，而 `std::shared_ptr<Impl>` 却不用在 `.h` 里声明析构函数？核心在于**删除器实例化的位置**：

1. **头文件不写析构函数的后果**：编译器在看到 `Widget` 类结尾时，会隐式在头文件内联生成 `~Widget()`，进而实例化 `std::default_delete<Impl>::operator()`。标准库里这一行代码内部藏着 `static_assert(sizeof(_Tp) > 0)`，面对只有前置声明的 `Impl`，当场报错 `invalid application of 'sizeof' to incomplete type`！
2. **为什么移动构造和移动赋值也必须声明在 `.h`、定义在 `.cpp`？**：
   - 一方面，根据 Item 17 规则，只要在 `.h` 里手动声明了 `~Widget();`，编译器就会**停止自动生成移动构造与移动赋值**，必须显式补上。
   - 另一方面，移动赋值 `operator=(Widget&&)` 必须销毁左边对象原本的 `pImpl_`，同样需要完整 `Impl`；甚至连移动构造 `Widget(Widget&&)` 也要在成员构造异常时能栈展开析构 `pImpl_`，同样不能内联在 `.h` 里。
3. **为什么 `shared_ptr<Impl>` 不受此限制？**：`shared_ptr` 的删除器并不在类型签名里，它是在 `.cpp` 构造函数调用 `make_shared<Impl>` 时才被类型擦除并塞进控制块，头文件隐式生成的 `~Widget()` 只需递减计数，无需知道 `Impl` 的大小。
4. **若需要深拷贝怎么办？**：`unique_ptr` 不可拷贝，若业务要求 `Widget` 可拷贝，需要在 `.h` 声明拷贝构造和拷贝赋值，并在 `.cpp` 手写深拷贝——切记先检查 `rhs.pImpl_` 是否为空，防止拷贝“已被 `std::move` 掏空的左值对象”时解引用空指针崩溃。

### 2.3 选型与写法速查表

| 场景 | 推荐方案 | 底层关键原因 |
| :--- | :--- | :--- |
| **常规构造智能指针** | `std::make_unique` / `std::make_shared` | DRY 简洁、异常安全、单次堆分配减少 Cache Miss |
| **自定义删除器 / 大对象 + 长 `weak_ptr`** | 独立语句 `shared_ptr<T> p(new T, del);` 再 `std::move` | `make` 不支持删除器；大对象需与控制块分离释放 |
| **Pimpl 成员用 `unique_ptr<Impl>`** | `.h` 声明析构/移动，`.cpp` 中 `= default` | `default_delete<Impl>` 要求完整 `Impl`，且析构抑制默认移动 |
| **Pimpl 类需要支持拷贝** | `.h` 声明拷贝构造/赋值，`.cpp` 手写深拷贝 | `unique_ptr` 不可拷，且需对已移动空的 `rhs.pImpl_` 判空 |

> [!note]- 🔎 进阶拓展：Pimpl 的工程成本与适用边界
> - **适用场景**：稳定大型动态库/SDK 的二进制接口（ABI 兼容性）、隔离包含上万行模板代码的重型第三方头文件（显著缩短大型项目增量编译时间）。
> - **性能代价**：Pimpl 引入了一次额外堆分配、一次指针间接寻址，以及跨翻译单元导致成员函数无法内联的壁垒。切勿把它套在 `Point2D`、`Vec3` 这类高频小值类型上。

---

## 三、动手实践：分步拆解与可运行实验

### 步骤 1：创建本课实验工作目录

- **这一步干什么**：新建 `~/cs-lab/emc-09` 目录并进入，准备分别验证 `make_shared` 的边界陷阱与跨文件 Pimpl 编译防火墙。

```bash
mkdir -p ~/cs-lab/emc-09 && cd ~/cs-lab/emc-09
```

- **参数与符号逐个解释**：
  - `mkdir -p`：递归新建目录且已存在时不报错。
  - `&&`：前一条创建成功后再执行切换目录。
  - `cd`：进入目标实验目录。
- **预期结果**：当前工作路径切换为 `~/cs-lab/emc-09`。

---

### 实验 1（Item 21）：验证花括号转发陷阱与定制 `operator new` 旁路

将以下 27 行代码保存为 `exp1_make_bounds.cpp`：

```cpp
// exp1_make_bounds.cpp
#include <cstddef>
#include <iostream>
#include <memory>
#include <new>
#include <vector>

struct PoolObj {
    static void* operator new(std::size_t sz) {
        std::cout << "[PoolObj] custom operator new(" << sz << " B)\n";
        return ::operator new(sz);
    }
    static void operator delete(void* p) noexcept {
        std::cout << "[PoolObj] custom operator delete (freed!)\n";
        ::operator delete(p);
    }
    ~PoolObj() { std::cout << "[PoolObj] ~PoolObj() called\n"; }
};

int main() {
    auto spParen = std::make_shared<std::vector<int>>(5, 20); // 圆括号转发：5 个 20
    auto il = {5, 20};
    auto spList  = std::make_shared<std::vector<int>>(il);    // 具名 initializer_list：2 个元素
    std::cout << "vec(5,20).size=" << spParen->size()
              << ", vec(il).size=" << spList->size() << '\n';

    std::weak_ptr<PoolObj> wp;
    {
        std::shared_ptr<PoolObj> sp(new PoolObj()); // 独立 new：触发类定制分配器
        wp = sp;
        std::cout << "leaving scope with weak_ptr alive...\n";
    } // strong_ref 归 0：不仅调 ~PoolObj()，还立刻调 operator delete 释放对象内存！
    std::cout << "after scope, wp.expired=" << std::boolalpha << wp.expired() << '\n';
    return 0;
}
```

- **这一步干什么**：编译并运行 `exp1_make_bounds.cpp`，观察 `make_shared` 的转发语义，以及独立 `new` 模式下对象内存随 `shared_ptr` 销毁立刻释放的现象。

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp1_make_bounds.cpp -o exp1 && ./exp1
```

- **参数与符号逐个解释**：
  - `-std=c++20`：启用 C++20 标准。
  - `-Wall -Wextra`：打开常见及额外警告。
  - `-O2`：开启二级编译器优化。
  - `-o exp1`：指定输出可执行文件 `exp1`。
  - `&& ./exp1`：编译通过后立即执行。
- **预期输出与关键字段解读**：

```text
vec(5,20).size=5, vec(il).size=2
[PoolObj] custom operator new(1 B)
leaving scope with weak_ptr alive...
[PoolObj] ~PoolObj() called
[PoolObj] custom operator delete (freed!)
after scope, wp.expired=true
```

- `vec(5,20).size=5` vs `vec(il).size=2`：证明 `make_shared` 内部用圆括号构造对象，想传花括号列表必须先建具名 `auto il = {...}`。
- `custom operator delete (freed!)` 在 `after scope` 之前打印：证明独立 `new` 下即使 `wp` 仍存活，对象堆内存也已第一时间释放。
- **改一行看现象**：把 `std::shared_ptr<PoolObj> sp(new PoolObj());` 改成 `auto sp = std::make_shared<PoolObj>();`，重新编译运行会发现定制的 `operator new` 和 `operator delete` **彻底不会被调用**（整块内存全由全局分配器托管并被 `wp` 拖到 `main` 结束才释放）。

---

### 实验 2（Item 22）：真实双文件 Pimpl + `unique_ptr<Impl>` 工程拆分

为了真正模拟头文件看不到 `Impl` 完整定义的场景，这里拆成 `widget.h`（接口头）、`widget.cpp`（实现单元）和 `main.cpp`（调用方）。

1. 新建 `widget.h`（16 行，只有 `struct Impl;` 前置声明）：

```cpp
// widget.h
#pragma once
#include <memory>
#include <string>

class Widget {
public:
    explicit Widget(std::string name);
    ~Widget();                            // 绝不可在此写 = default;
    Widget(Widget&&) noexcept;            // 析构抑制默认移动，必须显式声明
    Widget& operator=(Widget&&) noexcept;
    Widget(const Widget& rhs);
    Widget& operator=(const Widget& rhs);
    std::string name() const;
    bool hasImpl() const noexcept;
private:
    struct Impl;                          // 不完整前置声明
    std::unique_ptr<Impl> pImpl_;
};
```

2. 新建 `widget.cpp`（26 行，完整定义 `Impl` 后实现特殊成员）：

```cpp
// widget.cpp
#include "widget.h"
#include <vector>

struct Widget::Impl {
    std::string name;
    std::vector<int> payload{1, 2, 3};
};

Widget::Widget(std::string name)
    : pImpl_(std::make_unique<Impl>(Impl{std::move(name), {1, 2, 3}})) {}

Widget::~Widget() = default;                    // 此时 Impl 已完整，static_assert 通过
Widget::Widget(Widget&&) noexcept = default;
Widget& Widget::operator=(Widget&&) noexcept = default;

Widget::Widget(const Widget& rhs)
    : pImpl_(rhs.pImpl_ ? std::make_unique<Impl>(*rhs.pImpl_) : nullptr) {}

Widget& Widget::operator=(const Widget& rhs) {
    if (this != &rhs) {
        if (!rhs.pImpl_) pImpl_.reset();
        else if (pImpl_) *pImpl_ = *rhs.pImpl_; // 复用已有堆块
        else pImpl_ = std::make_unique<Impl>(*rhs.pImpl_);
    }
    return *this;
}
std::string Widget::name() const { return pImpl_ ? pImpl_->name : "<moved-from>"; }
bool Widget::hasImpl() const noexcept { return pImpl_ != nullptr; }
```

3. 新建 `main.cpp`（14 行，完全不知道 `Impl` 和 `<vector>` 的存在）：

```cpp
// main.cpp
#include "widget.h"
#include <iostream>
#include <utility>

int main() {
    Widget w1("Alpha");
    Widget w2 = w1;            // 深拷贝
    Widget w3 = std::move(w1); // 零拷贝移动，w1.pImpl_ 置空
    Widget w4 = w1;            // 拷贝已被移动的 w1：判空安全，不崩溃！
    std::cout << "w2=" << w2.name() << ", w3=" << w3.name()
              << ", w4.hasImpl=" << w4.hasImpl() << '\n';
    return 0;
}
```

- **这一步干什么**：把两个翻译单元 `widget.cpp` 和 `main.cpp` 一起编译链接成 `exp2_pimpl` 并执行，验证跨文件不完整类型也能安全构造、深拷贝、移动和析构。

```bash
g++ -std=c++20 -Wall -Wextra -O2 widget.cpp main.cpp -o exp2_pimpl && ./exp2_pimpl
```

- **参数与符号逐个解释**：
  - `widget.cpp main.cpp`：同时传入两个 `.cpp` 源文件，`main.cpp` 编译期只看得到 `widget.h` 里的不完整 `Impl`，析构和移动符号在链接期才连接到 `widget.cpp` 生成的目标码。
  - `-o exp2_pimpl`：生成最终链接好的可执行文件 `exp2_pimpl`。
  - `&& ./exp2_pimpl`：链接成功后运行程序。
- **预期输出与关键字段解读**：

```text
w2=Alpha, w3=Alpha, w4.hasImpl=0
```

- `w2=Alpha, w3=Alpha`：`w1` 先深拷贝给 `w2`，再移动给 `w3`。
- `w4.hasImpl=0`：已被移动掏空的 `w1` 再被拷贝给 `w4` 时，因拷贝构造做了 `rhs.pImpl_` 判空，安全得到空壳而未触发空指针段错误。
- **改一行看现象**：把 `widget.h` 里的 `~Widget();` 改成 `~Widget() = default;`，重新编译 `main.cpp` 时会立刻看到经典的 `invalid application of 'sizeof' to incomplete type 'Widget::Impl'` 报错。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：超大对象配合长寿 `weak_ptr` 仍无脑用 `make_shared`

```cpp
// ❌ 错误写法：控制块与 500MB 张量合并分配，weak_ptr 活着就永远无法归还 OS 内存
auto big = std::make_shared<HugeTensor>();

// ✅ 正确写法：分离分配，最后一个 shared_ptr 析构时立即释放 500MB，只留 32B 控制块
std::shared_ptr<HugeTensor> big(new HugeTensor());
```

- **原因解析**：合并分配只有一次 `malloc`，内存释放粒度也是整块一起 `free`，无法在强计数归 0 时单独释放对象占用的那部分虚拟页。

### 4.2 踩坑 2：Pimpl 头文件直接写 `~Widget() = default;` 或忘记声明移动操作

```cpp
// ❌ 错误写法：Impl 尚未完整就内联生成 default_delete<Impl>
class Widget {
public:
    Widget();
    ~Widget() = default; // 编译报错：sizeof(Impl) 对不完整类型非法！
private:
    struct Impl;
    std::unique_ptr<Impl> pImpl_;
};

// ✅ 正确写法：头文件只做声明，析构与移动全部在 .cpp 完整定义 Impl 后 = default
class Widget {
public:
    Widget();
    ~Widget();
    Widget(Widget&&) noexcept;
    Widget& operator=(Widget&&) noexcept;
private:
    struct Impl;
    std::unique_ptr<Impl> pImpl_;
};
```

- **原因解析**：编译器一旦在头文件中看到 `= default`，就会当场尝试生成函数体并实例化 `default_delete<Impl>`；同时用户声明 `~Widget()` 会抑制默认移动操作，必须显式补全声明。

### 4.3 踩坑 3：Pimpl 深拷贝忘记对“已被移动对象”判空

```cpp
// ❌ 错误写法：如果 rhs 刚被 std::move 走，rhs.pImpl_ 是 nullptr，直接解引用必崩！
Widget::Widget(const Widget& rhs)
    : pImpl_(std::make_unique<Impl>(*rhs.pImpl_)) {}

// ✅ 正确写法：拷贝前先检查 rhs.pImpl_ 是否有效
Widget::Widget(const Widget& rhs)
    : pImpl_(rhs.pImpl_ ? std::make_unique<Impl>(*rhs.pImpl_) : nullptr) {}
```

- **原因解析**：移动后的 `std::unique_ptr` 会被置空（处于有效但未指定状态），任何对移动后对象的合法后续操作（如再次拷贝或销毁）都必须安全处理空指针。

---

## 五、自测与面试追问

1. **`std::make_shared` 有哪些不适用场景？最隐蔽的内存陷阱是什么？**
2. **为什么用 `std::unique_ptr<Impl>` 做 Pimpl 时析构和移动必须写进 `.cpp`，而 `std::shared_ptr<Impl>` 却不用？**
3. **在 `Widget(const Widget& rhs)` 深拷贝中，如果不判空直接 `*rhs.pImpl_` 有什么隐患？**

> [!tip]- 💡 点击查看解析
> 1. **四大不适用场景**：① 需自定义删除器；② 需直接花括号列表初始化；③ 类定制了 `operator new`/`delete`；④ **超大对象 + 长期存活的 `weak_ptr`**——由于对象与控制块合并在单块堆内存中，即使所有 `shared_ptr` 都释放了，只要还有 `weak_ptr` 活着，整块超大内存都无法 `free`。
> 2. **删除器实例化时机不同**：`unique_ptr<Impl>` 的 `default_delete` 是类型的一部分，会在析构和移动赋值点检查 `sizeof(Impl) > 0`，所以必须放在 `.cpp` 完整定义之后；而 `shared_ptr<Impl>` 的删除器类型擦除后存进堆控制块，只在 `.cpp` 构造 `shared_ptr` 时实例化一次。
> 3. **移动后状态空指针崩溃**：若 `rhs` 刚刚被 `std::move` 掏空，其 `rhs.pImpl_` 为 `nullptr`。直接解引用 `*rhs.pImpl_` 会导致段错误（SIGSEGV），必须先判空。

---

## 六、本课通关打卡

- [ ] 能脱口而出 `std::make_shared` 的 4 大不适用边界，尤其是大对象 + 长寿 `weak_ptr` 的内存滞留原理。
- [ ] 能完整默写出 Pimpl + `std::unique_ptr<Impl>` 在 `.h` 和 `.cpp` 中的特殊成员函数模板。
- [ ] 已本地编译运行 `exp1_make_bounds.cpp` 与双文件 Pimpl 工程 `exp2_pimpl`，亲手触发并修复了不完整类型报错。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[EMC-08_条款18-20_unique_ptr_shared_ptr控制块与weak_ptr]]
- **下一课**：[[EMC-10_条款23-25_move_forward本质万能引用与RVO禁move]]
- **进度打勾**：[[00_学习总控台(MOC)#03. 《Effective Modern C++》全 42 条款精读（16 课进阶选读；本轮未逐条核验）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

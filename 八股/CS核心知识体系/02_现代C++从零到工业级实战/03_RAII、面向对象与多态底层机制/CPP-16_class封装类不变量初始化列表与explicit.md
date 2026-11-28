---
id: CPP-16
title: class 封装、类不变量、初始化列表与 explicit
aliases:
  - CPP-16
  - 类不变量
  - 成员初始化列表
  - explicit
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 4, 22, 23"
  - "《C++ Core Guidelines》C.2, C.46, C.49"
  - "《C++ Primer (5th)》Ch.7"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
status: todo
estimated_minutes: 30
tags:
  - cpp
  - oop
  - encapsulation
  - initializer-list
  - explicit
---

# CPP-16：class 封装、类不变量、初始化列表与 explicit

> [!abstract] 🧭 本课定位
> 学完本课，你能用“类不变量”划清 `struct` 与 `class` 的设计边界，看透对象构造的两阶段执行模型，并用初始化列表与 `explicit` 杜绝无效构造和隐式转换 Bug。
> - **上一课**：[[CPP-15_RAII资源获取即初始化与异常栈展开]] ｜ **下一课**：[[CPP-17_析构拷贝控制与三五零法则]]
> - **跨学科联动**：[[CPP-25_内存对齐alignas结构体填充与伪共享]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 痛点一：只把成员改 `private` + 加 getter/setter，根本不算封装

很多初学者理解的封装，是把字段放到 `private:`，再机械地为每个字段生成 `get_x()` 和 `set_x()`。

假设你在写一个连接池配置类，约束条件是 `min_conns <= max_conns`，初始值为 `(2, 10)`。如果提供了 `set_min(50)` 和 `set_max(100)`，调用者只要先执行 `set_min(50)`，对象在两行代码之间就已经处于 `50 > 10` 的**非法中间态**。

**真正区分 `struct` 与 `class` 的核心概念叫“类不变量（Class Invariant）”**——即对象在构造函数结束之后、析构函数开始之前的任意公开状态观测点，都必须恒成立的约束规则。

### 1.2 痛点二：在构造函数体 `{}` 里赋值，既浪费性能又可能编译失败

如果你在构造函数体内部写 `name_ = s;`，C++ 并不是在那一刻才初始化 `name_`，而是在进入 `{` 之前已经悄悄调用了一次 `std::string` 的默认构造函数，进入函数体后再用 `operator=` 把它覆盖掉。

更糟糕的是，对于 `const` 成员、引用成员（如 `std::string&`）或没有默认构造函数的成员，进入 `{` 之前就必须完成绑定或初始化，写在函数体里会**直接编译报错**。

### 1.3 痛点三：单参数构造函数的“好心办坏事”

如果一个缓冲区类写了 `Buffer(size_t n)` 却没加 `explicit`，当你误把整数传给接收 `Buffer` 的函数 `send(4096)` 时，编译器会悄悄把 `4096` 隐式构造成一个临时 `Buffer(4096)` 对象，隐藏本该在编译期拦下的类型错误。

> [!summary] ⚡ 核心结论
> 1. **类不变量决定用 `struct` 还是 `class`**：字段彼此独立、任意组合都合法（如 `Point{x, y}`）用 `struct`；字段间存在必须恒成立的约束（如 `begin <= end`）用 `class`，并靠构造建契约、靠事务方法原子修改。
> 2. **初始化列表才是真正的构造阶段**：进入构造函数体 `{}` 前所有成员已完成初始化；写在列表里是“1 次就地构造”，写在函数体里是“默认构造 + 赋值覆盖”。
> 3. **声明顺序决定实际初始化顺序**：成员永远按**类内声明顺序**初始化，与初始化列表的书写顺序无关；依赖关系写反会读到未初始化的垃圾内存（UB）。
> 4. **单参构造与 `operator bool()` 默认加 `explicit`**：把隐式转换的大门焊死，只放行显式构造与条件判断。

---

## 二、核心原理分步讲透

### 2.1 对象构造的两阶段生命周期

当你创建一个对象时，编译器把一次构造严格拆成前后两个阶段执行：

```mermaid
flowchart LR
    A["1. 分配对象原始内存"] --> B["2. 初始化基类子对象 (按继承声明顺序)"]
    B --> C["3. 按类内声明顺序遍历成员"]
    C --> D{"4. 成员在初始化列表中吗?"}
    D -->|"是"| E["阶段一: 直接调用指定构造函数 (1次构造)"]
    D -->|"否"| F["阶段一: 使用类内默认值或默认构造"]
    E --> G["5. 进入构造函数体 { ... } (阶段二)"]
    F --> G
    G --> H["若在体内写 a = b: 额外触发 operator= (第2次开销)"]
```

- **阶段一（初始化阶段）**：在左大括号 `{` 之前完成。无论成员是否出现在初始化列表里，它都会在这个阶段完成构造；`const` 成员、引用成员只能在这个阶段诞生。
- **阶段二（计算阶段）**：进入函数体 `{ ... }` 内部执行校验、日志或动态逻辑。此时所有成员早已是“已构造好的完整对象”，因此体内的 `=` 永远是赋值而非初始化。

### 2.2 为什么必须按“类内声明顺序”初始化，而不是按初始化列表顺序？

一个类可以重载出 5 个不同版本的构造函数，如果每个构造函数都按自己列表里的顺序构造，成员的诞生顺序就会各不相同。

但 C++ 规定一个类**只能有 1 个析构函数**，且必须在编译期确定唯一的逆序销毁顺序（否则每个对象都得在内存里额外塞标志位记录当时是按哪个顺序构造的）。因此标准强制规定：**构造严格按类内声明顺序，析构严格按其逆序**。

```mermaid
flowchart TD
    S1["声明顺序 1: size_t cap_ (先构造)"] --> S2["声明顺序 2: int* data_ (可安全读取 cap_)"]
    S2 --> S3["声明顺序 3: const int id_ (后构造)"]
    S3 --> DTOR["析构固定逆序: ~id_ -> ~data_ -> ~cap_"]
```

### 2.3 `explicit` 在不同初始化语法下的拦截边界

C++ 把初始化分为“直接初始化”和“拷贝初始化”两大类，`explicit` 的本质就是**只允许直接初始化，禁止隐式发生的拷贝初始化**：

| 初始化写法 | 底层分类 | `explicit SafeSize(size_t)` 结果 | 原理说明 |
| :--- | :--- | :---: | :--- |
| `SafeSize s1(4096);` | 直接初始化 | ✅ 编译通过 | 显式调用构造函数 |
| `SafeSize s2{4096};` | 直接列表初始化 | ✅ 编译通过 | 显式构造，且额外禁止 `double -> size_t` 窄化 |
| `SafeSize s3 = 4096;` | 拷贝初始化 | ❌ 编译拦截 | 试图把 `int` 隐式转换成 `SafeSize` |
| `SafeSize s4 = {4096};` | 拷贝列表初始化 | ❌ 编译拦截 | 带 `=` 的花括号仍属于隐式转换场景 |
| `reserve_mem(4096);` | 拷贝初始化（传参） | ❌ 编译拦截 | 函数按值传参本质等价于 `SafeSize s = 4096` |

对于类型转换运算符 `operator bool()` 也是同理：如果不加 `explicit`，`bool` 会继续参与整数提升，导致 `port_range + 10` 或 `port_range == 1` 这种荒谬代码竟然能通过编译。

加上 `explicit operator bool() const noexcept` 后，它**只在 `if (p)`、`while (p)`、`!p` 等布尔上下文中自动生效**，而在算术表达式中会被编译器坚决拦截。

### 2.4 `struct` vs `class` 与类内默认初始值（NSDMI）

| 对比维度 | `struct` | `class` | 工程推荐规范 |
| :--- | :--- | :--- | :--- |
| 默认成员权限 | `public` | `private` | 无不变量纯数据用 `struct`，有不变量用 `class` |
| 默认继承方式 | `public` 继承 | `private` 继承 | 永远显式写出 `public` 继承 |
| 类内默认初始值（NSDMI） | 支持 `int x{10};` | 支持 `int x{10};` | 若初始化列表显式写了 `x(20)`，编译器直接丢弃 `10`，只初始化 1 次 |
| 委托构造函数 | 支持 | 支持 | 如 `PortRange(p) : PortRange(p, p) {}`，不能同时再初始化其他成员，严禁环状委托 |

> [!note]- 🔎 进阶拓展：汇编对比、委托构造异常规则与 C++20 `explicit(bool)`
> - **汇编透视（初始化列表 vs 体内赋值）**：
>   ```asm
>   ; 写法 A: Foo(const std::string& s) : name_(s) {}
>   call std::string::string(const std::string&)    ; 仅 1 次拷贝构造
>
>   ; 写法 B: Foo(const std::string& s) { name_ = s; }
>   call std::string::string()                      ; 第 1 次: 默认构造空串
>   call std::string::operator=(const std::string&) ; 第 2 次: 赋值覆盖
>   ```
> - **委托构造的异常析构规则**：被委托的目标构造函数一旦返回，C++ 标准即认为对象已“完全构造”；如果外层委托构造的函数体随后抛出异常，析构函数 `~T()` 会正常被调用来清理资源。
> - **C++20 条件显式 `explicit(bool)`**：泛型包装类 `Box<T>` 可写 `explicit(!std::is_convertible_v<U, T>)`，自动继承内部类型的隐式/显式特性，不再需要两套 SFINAE 重载。
> - **非成员非友元函数（Effective C++ Item 23）**：能用 `public` 接口组合实现的操作（如 `bool overlaps(const PortRange&, const PortRange&)`），优先放在类外同命名空间下，减少能触碰私有成员的代码面。

---

## 三、动手实践：分步拆解与可运行实验

请按顺序完成以下 3 个独立短实验，每个实验只验证一个核心机制。

### 3.1 准备实验目录

**步骤 1：创建本课专属实验目录**

```bash
mkdir -p ~/cs-lab/cpp-16
```

- `mkdir -p`：`mkdir` 创建目录，`-p` 递归创建不存在的父目录且目录已存在时不报错；`~` 代表当前用户家目录。

**步骤 2：进入实验目录**

```bash
cd ~/cs-lab/cpp-16
```

- `cd`：切换当前工作目录到刚建好的实验目录。

---

### 3.2 实验 1：对比初始化列表与函数体赋值的构造次数

把下面的代码保存为 `exp1_init_list.cpp`（验证“阶段一初始化”与“阶段二赋值”的真实调用链）：

```cpp
#include <iostream>
#include <string>
#include <utility>

struct Tracker {
    std::string val;
    Tracker() { std::cout << "  [Tracker] 1. Default Ctor\n"; }
    explicit Tracker(std::string v) : val(std::move(v)) {
        std::cout << "  [Tracker] Direct Ctor(" << val << ")\n";
    }
    Tracker& operator=(const std::string& v) {
        val = v;
        std::cout << "  [Tracker] 2. operator=(" << val << ")\n";
        return *this;
    }
};

class BadInit {
    Tracker t_;
public:
    // t_ 未出现在初始化列表 -> 阶段一自动调 Default Ctor，阶段二再调 operator=
    explicit BadInit(const std::string& s) { t_ = s; }
};

class GoodInit {
    Tracker t_;
public:
    // t_ 直接在初始化列表原地构造 -> 按值传参后 move，零多余操作
    explicit GoodInit(std::string s) : t_(std::move(s)) {}
};

int main() {
    std::cout << "--- BadInit ---\n";
    BadInit b("hello");
    std::cout << "--- GoodInit ---\n";
    GoodInit g("world");
    return 0;
}
```

**步骤 1：编译 `exp1_init_list.cpp`**

```bash
g++ -std=c++20 -Wall -Wextra exp1_init_list.cpp -o exp1
```

- `g++`：GCC 编译器前端；`-std=c++20` 启用 C++20 标准；`-Wall -Wextra` 开启常用与额外警告。
- `-o exp1`：指定输出可执行文件名为 `exp1`（不加默认生成 `a.out`）；成功编译无输出。

**步骤 2：运行 `exp1` 并观察输出**（`./` 表示执行当前目录下的可执行文件）

```bash
./exp1
```

```text
--- BadInit ---
  [Tracker] 1. Default Ctor
  [Tracker] 2. operator=(hello)
--- GoodInit ---
  [Tracker] Direct Ctor(world)
```

- `BadInit` 输出两行：先在阶段一隐式跑了 `Default Ctor`，进入函数体后再跑 `operator=` 覆写。
- `GoodInit` 仅输出一行：在阶段一直接就地构造完成，彻底省掉空构造和二次赋值。

---

### 3.3 实验 2：验证成员声明顺序决定构造/析构顺序

把下面的代码保存为 `exp2_init_order.cpp`，故意把初始化列表顺序写反，并用 `-Wreorder` 抓出它：

```cpp
#include <iostream>
#include <string>

struct Probe {
    std::string name;
    explicit Probe(std::string n) : name(std::move(n)) {
        std::cout << "  [+] Construct " << name << "\n";
    }
    ~Probe() {
        std::cout << "  [-] Destruct  " << name << "\n";
    }
};

class OrderDemo {
    Probe first_;   // 声明顺序第 1 位
    Probe second_;  // 声明顺序第 2 位
public:
    // 故意在初始化列表中先写 second_、再写 first_
    OrderDemo() : second_("second_"), first_("first_") {}
};

int main() {
    OrderDemo obj;
    return 0;
}
```

**步骤 1：开启 `-Wreorder` 编译 `exp2_init_order.cpp`**

```bash
g++ -std=c++20 -Wall -Wextra -Wreorder exp2_init_order.cpp -o exp2
```

- `-Wreorder`：专门检查“初始化列表书写顺序与类内声明顺序不一致”的警告开关（其余参数同实验 1）。

```text
exp2_init_order.cpp:19:11: warning: 'OrderDemo::second_' will be initialized after [-Wreorder]
exp2_init_order.cpp:18:11: warning:   'Probe OrderDemo::first_' [-Wreorder]
```

**步骤 2：运行 `exp2` 验证实际构造与析构顺序**

```bash
./exp2
```

```text
  [+] Construct first_
  [+] Construct second_
  [-] Destruct  second_
  [-] Destruct  first_
```

- 哪怕列表里把 `second_` 写在前面，实际构造依然严格按类内声明顺序 `first_` → `second_`，析构严格逆序 `second_` → `first_`。

---

### 3.4 实验 3：验证 `explicit` 拦截与委托构造守卫类不变量

把下面的代码保存为 `exp3_explicit_invariant.cpp`：

```cpp
#include <cstdint>
#include <iostream>
#include <stdexcept>

class SafeSize {
    std::size_t n_;
public:
    explicit SafeSize(std::size_t n) : n_(n) {}
    std::size_t value() const noexcept { return n_; }
};

class PortRange {
    uint16_t begin_{1024}; // NSDMI 类内默认初始值
    uint16_t end_{65535};
public:
    PortRange(uint16_t begin, uint16_t end) : begin_(begin), end_(end) {
        if (begin_ == 0 || begin_ > end_) {
            throw std::invalid_argument("invalid port range");
        }
    }
    // 委托给主构造函数，复用不变量校验逻辑
    explicit PortRange(uint16_t single) : PortRange(single, single) {}
    explicit operator bool() const noexcept { return begin_ <= end_; }
    uint16_t begin() const noexcept { return begin_; }
    uint16_t end() const noexcept { return end_; }
};

void reserve_mem(SafeSize s) { std::cout << "Reserved: " << s.value() << " bytes\n"; }

int main() {
    // reserve_mem(4096);        // 取消注释将报错: 禁止 int 隐式转 SafeSize
    reserve_mem(SafeSize{4096}); // 显式直接列表初始化，放行

    PortRange p(8080);
    if (p) {                     // 布尔上下文放行 explicit operator bool()
        std::cout << "PortRange: [" << p.begin() << ", " << p.end() << "]\n";
    }
    // int x = p + 1;            // 取消注释将报错: 禁止 bool 提升为 int 参与运算
    return 0;
}
```

**步骤 1：编译 `exp3_explicit_invariant.cpp`**（参数含义同实验 1）

```bash
g++ -std=c++20 -Wall -Wextra exp3_explicit_invariant.cpp -o exp3
```

**步骤 2：运行 `exp3` 验证输出**

```bash
./exp3
```

```text
Reserved: 4096 bytes
PortRange: [8080, 8080]
```

> 试着取消 `reserve_mem(4096);` 或 `int x = p + 1;` 的注释后重新编译，编译器会在编译期直接拦下这两类隐式转换 Bug。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：成员声明顺序错位导致读取未初始化内存（UB）

```cpp
// ❌ 错误：data_ 声明在 cap_ 之前，new[] 时读取了尚未初始化的 cap_ (垃圾值 UB)
class BadBuffer {
    std::unique_ptr<int[]> data_;
    std::size_t cap_;
public:
    explicit BadBuffer(std::size_t n) : cap_(n), data_(std::make_unique<int[]>(cap_)) {}
};

// ✅ 正确：被依赖的 cap_ 必须声明在 data_ 之前
class GoodBuffer {
    std::size_t cap_;
    std::unique_ptr<int[]> data_;
public:
    explicit GoodBuffer(std::size_t n) : cap_(n), data_(std::make_unique<int[]>(cap_)) {}
};
```

### 4.2 踩坑 2：`operator bool()` 漏写 `explicit` 与贫血 setter 撕裂不变量

| ❌ 错误写法 | ✅ 正确写法 | 原因分析 |
| :--- | :--- | :--- |
| `operator bool() const { return true; }` | `explicit operator bool() const noexcept` | 非 `explicit` 的 `bool` 会隐式提升为 `int`，让 `obj + 10` 或 `obj == 1` 荒谬地通过编译 |
| `cfg.set_min(50); cfg.set_max(100);` | `cfg.set_bounds(50, 100);` | 拆散的 setter 会让对象陷入 `min > max` 的非法中间态；事务接口先整体校验再原子提交 |

---

## 五、自测与面试追问

1. 如果一个类在类内写了 `int x_ = 10;`，又在某个构造函数的初始化列表写了 `x_(20)`，会初始化两次吗？最终值是多少？
2. 为什么下面这段 `Record` 构造函数会直接编译失败？必须怎么改？

```cpp
class Record {
    const int id_;
    std::string& tag_;
public:
    Record(int id, std::string& tag) { id_ = id; tag_ = tag; }
};
```

3. 委托构造函数如果在自己的函数体中抛出异常，类的析构函数会被调用吗？

> [!tip]- 💡 点击查看解析
> 1. **不会初始化两次，最终值为 `20`**。类内默认初始值（NSDMI）只是缺省配方；只要某个构造函数在初始化列表中显式提到了 `x_(20)`，编译器就会完全忽略 `10`，只执行一次 `x_(20)`。
> 2. **因为把初始化写进了阶段二（函数体）**。`const` 成员一旦进入 `{}` 就不能再被赋值修改，引用成员 `std::string&` 必须在诞生时绑定目标且永不改绑。唯一正解是放到阶段一的初始化列表：`Record(int id, std::string& tag) : id_(id), tag_(tag) {}`。
> 3. **会被调用**。只要被委托的目标构造函数成功返回，C++ 标准即认为该对象已“完全构造”；因此外层委托构造的函数体随后抛出异常时，系统会正常执行 `~Class()` 进行清理。（注：严禁 A 委托 B、B 又委托 A 的环状委托，属于 UB。）

---

## 六、本课通关打卡

- [ ] 能用“是否存在类不变量”准确判断一个类型该写成 `struct` 还是 `class`
- [ ] 已在本地分步跑通 `exp1`、`exp2`、`exp3`，亲眼观察初始化列表减少开销、声明顺序与 `-Wreorder` 警告
- [ ] 牢记单参数构造函数与 `operator bool()` 默认加 `explicit` 的工程规范

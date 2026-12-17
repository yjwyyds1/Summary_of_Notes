---
id: EMC-16
title: "条款41-42：按值传参条件与 emplace 原地构造边界"
aliases:
  - EMC-16
  - 按值传参三大条件
  - emplace原地构造与explicit陷阱
  - Effective Modern C++收官
module: "03_Effective_Modern_C++全42条款精读"
source_books:
  - "Scott Meyers, Effective Modern C++, Item 41 & Item 42"
  - "C++20 Standard [sequence.reqmts], [associative.reqmts]"
prerequisites:
  - "[[EMC-10_条款23-25_move_forward本质万能引用与RVO禁move]]"
  - "[[EMC-12_条款28-30_引用折叠移动失效与完美转发失败边界]]"
status: todo
estimated_minutes: 35
tags:
  - cpp/modern-cpp
  - cpp/pass-by-value
  - cpp/emplace
  - cpp/performance
  - interview/high-freq
---

# EMC-16：条款41-42：按值传参条件与 emplace 原地构造边界

> [!abstract] 🧭 本课定位
> 学完本课，你将精准掌握“按值传参 + `std::move`”与引用重载的成本边界，并看清 `emplace_back` 在性能提速与安全红线上的真实界限。
> - **上一课**：[[EMC-15_条款35-40_async任务并发jthread与atomic_vs_volatile]] ｜ **下一课**：模块收官！恭喜通关《Effective Modern C++》全 42 条款
> - **跨学科联动**：[[EMC-08_条款18-20_unique_ptr_shared_ptr控制块与weak_ptr]] · [[EMC-11_条款26-27_万能引用重载黑洞与5大替代方案]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在现代 C++ 里，为了“同时高效接住左值和右值”，开发者往往会陷入两个极端：要么函数重载写到爆炸，要么盲目用 `emplace` 埋下安全隐患。

- **痛点 1（Item 41）：重载爆炸 vs 按值传参**。假设函数要接收一个字符串并存入成员变量，为了左值拷贝、右值移动，传统做法得写 `const T&` 和 `T&&` 两个重载；如果有 $N$ 个参数，重载数量会指数爆炸成 $2^N$ 个！
- **解决思路（Item 41）**：把参数按值接收（`T param`），内部再 `std::move(param)` 存入目标。这样只需写 **1 个普通函数**，代价仅仅是多花 **1 次廉价的移动操作**（例如只交换 3 个指针）。
- **痛点 2（Item 42）：临时对象白忙活 vs 原地直接组装**。往 `vector<string>` 里塞字面量 `"hello"` 时，`push_back("hello")` 必须先在栈上造出临时 `string`，再移动进容器，最后销毁临时对象。
- **解决思路（Item 42）**：`emplace_back("hello")` 把构造原料（`const char*`）直接转发给容器内存槽位，用 `placement new` 现场构造对象，省掉临时对象和移动开销——但绕开中间步骤也带来了异常泄漏和跳过 `explicit` 检查的风险。

> [!summary] ⚡ 核心结论
> 1. **按值传参 3 大前提（Item 41）**：必须同时满足 ① 参数**可拷贝**、② **移动成本极低**、③ 函数内必定通过**构造**（非条件分支、非覆盖赋值）存下它，且不是多态基类。
> 2. **按值传参 2 大禁区（Item 41）**：内部若是**覆盖赋值**（`text_ = ...`），左值走 `const&` 可复用旧堆内存（0 `malloc`），按值传参反而多一次堆分配；多态基类按值传参还会导致**对象切片**。
> 3. **`emplace` 必胜 3 条件（Item 42）**：① 容器通过**构造**而非赋值存入；② 传入实参类型**不同于**容器元素类型；③ 容器不太可能因键重复而拒绝插入。
> 4. **`emplace` 2 大安全红线（Item 42）**：禁止向智能指针容器直接 `emplace_back(new T, del)`（扩容抛异常会内存泄漏）；`emplace` 采用直接初始化，会放行 `explicit` 构造函数。

---

## 二、核心原理分步讲透

### 2.1 Item 41：三种传参方案的成本账单与决策流程

```mermaid
flowchart TD
    A["函数需要把形参存入容器或成员 (Item 41)"] --> B{"参数可拷贝 且 移动极廉价?"}
    B -- "否 (如 unique_ptr 或 std::array)" --> C["使用 const T& + T&& 重载或万能引用"]
    B -- "是" --> D{"函数内必定通过构造存入 且 非多态基类?"}
    D -- "否 (如内部覆盖赋值 text_ = s)" --> C
    D -- "是" --> E["使用按值传参 T + std::move (仅 1 个函数)"]
```

把参数存进类的成员或容器时，我们把左值实参和右值实参在三种方案下的**真实操作次数**摊开对比：

| 对比维度 | `const T&` + `T&&` 重载 | 万能引用 `T&&` 模板 | 按值传参 `T` + `std::move` |
| :--- | :--- | :--- | :--- |
| **传入左值成本** | 1 次拷贝 | 1 次拷贝 | 1 次拷贝 + **1 次移动** |
| **传入右值成本** | 1 次移动 | 1 次移动 | **2 次移动**（C++17 纯右值缩减为 1 次） |
| **$N$ 个参数函数数量** | $2^N$ 份（维护灾难） | 1 份模板（只能放头文件，报错晦涩） | **1 份普通函数（可放 `.cpp`）** |
| **内部覆盖赋值长串** | **可复用旧堆内存（0 分配）** | 可复用旧堆内存（0 分配） | 必多出 **1 次 `malloc` + 1 次 `free`** |
| **多态基类安全性** | 安全（保留虚表指针） | 安全（保留虚表指针） | **触发对象切片（派生部分被砍掉）** |

**为什么“覆盖赋值”不能用按值传参？** 拆解 `text_ = s` 的内存动作就能看懂：

1. 假设对象成员 `text_` 目前存着 100 字节字符串，`capacity() == 128`。现在调用 `setText(newStr)` 传入一个 40 字节的左值 `newStr`。
2. **走 `const std::string&`**：直接把 40 字节 `memcpy` 覆盖进 `text_` 现有的 128 字节堆缓冲区，**0 次堆分配，0 次堆释放**。
3. **走按值传参 `std::string s`**：调用前必须先在堆上给形参 `s` 新 `malloc` 一块内存并拷贝 40 字节；函数结束时，被替换掉的那块旧堆内存还得 `free` 掉，白白多出 1 次分配和 1 次释放！

**为什么多态基类绝不能按值传参？** 如果函数签名为 `void addWidget(Widget w)`，当你传入派生类 `SpecialWidget` 时，按值传参只会调用 `Widget` 的拷贝构造函数，派生类特有的成员和虚表指针（`vptr`）在传参瞬间就被彻底切掉了。

### 2.2 Item 42：`push_back` 与 `emplace_back` 底层执行路径对比

```mermaid
flowchart TD
    subgraph P["Path A: vec.push_back('hello_long_str')"]
        P1["1. 栈上构造临时 string (malloc + memcpy)"] --> P2["2. 移动构造进 vector 槽位 (交换指针)"]
        P2 --> P3["3. 销毁临时 string (dtor)"]
    end
    subgraph E["Path B: vec.emplace_back('hello_long_str')"]
        E1["1. 完美转发 const char* 指针到 vector"] --> E2["2. 槽位上原地 placement new 构造 (0 临时对象, 0 移动)"]
    end
```

1. **`push_back` 的隐藏成本**：当实参类型（`const char*`）与容器元素类型（`std::string`）不同，编译器必须先做隐式转换，在栈上构造一个临时 `std::string`；随后调用 `push_back(string&&)` 把它移动进容器槽位，最后析构临时对象。
2. **`emplace_back` 的工作原理**：它是一个可变参数模板（`template<class... Args> void emplace_back(Args&&... args)`），通过 `std::forward<Args>(args)...` 把原始参数原封不动地送进容器预留好的未初始化内存中，直接调用 `placement new` 就地构造。
3. **什么时候 `emplace` 并不更快？**
   - 如果你传入的本来就是一个同类型对象（例如 `vec.emplace_back(str)` 或 `vec.emplace_back(std::string("hi"))`），`emplace_back` 照样要走一遍拷贝或移动构造，跟 `push_back` **一模一样**。
   - 如果容器内部不是“构造新槽位”而是“覆盖赋值已有元素”（例如某些固定槽位替换场景），或者向 `std::set`/`std::map` 插入**已存在**的键，节点往往已经被分配出来再销毁。

### 2.3 Item 42 的两条生死安全红线

1. **红线 1：资源管理类绝不直接 `emplace_back(new T, del)`**
   - 假设你写 `ptrs.emplace_back(new Widget, customDel);`。在构造 `shared_ptr` 之前，`vector` 必须先检查容量是否已满。
   - 如果容量刚好满了，`vector` 会先申请一块新内存准备扩容；**万一此时抛出 `std::bad_alloc` 异常**，外层的 `new Widget` 早就执行完毕，但 `shared_ptr` 构造函数还没来得及运行！
   - 结果就是这块堆内存彻底变成无人管理的野指针，发生永久内存泄漏。正确做法永远是在**独立语句**先构造具名 `std::shared_ptr`，再 `push_back(std::move(sp))`。
2. **红线 2：`emplace` 绕过 `explicit` 构造防火墙**
   - C++ 把初始化分为两类：`push_back(x)` 背后等价于**拷贝初始化**（`T elem = x;`），而 `emplace_back(x)` 背后等价于**直接初始化**（`T elem(x);`）。
   - `explicit` 关键字只拦截拷贝初始化，**不拦截直接初始化**！例如 `std::regex` 接收 `const char*` 的构造函数就是 `explicit` 的：
     - `regexes.push_back(nullptr);` 会在编译期立刻报错拦截，救你一命。
     - `regexes.emplace_back(nullptr);` 却会顺利通过编译，然后把空指针传进正则表达式引擎，导致程序在运行期直接崩溃！

> [!note]- 🔎 进阶拓展：C++17 `try_emplace` 与纯右值拷贝消除
> - **C++17 强制拷贝消除对 Item 41 的影响**：在 C++14 中，传入临时对象 `addByValue(Widget())` 需要 2 次移动；在 C++17 起，纯右值实参直接就在形参栈槽位原地构造（Mandatory Copy Elision），整个过程降为 **0 拷贝 + 1 移动**。
> - **`std::map::emplace` 为什么在 C++17 被 `try_emplace` 取代**：对于 `m.emplace("key", std::move(bigObj))`，即使 `"key"` 已经在 `map` 里，部分标准库实现也会先把 `bigObj` 移动进新节点再查重、发现重复后销毁节点，导致调用方的 `bigObj` 白白被掏空。`m.try_emplace("key", std::move(bigObj))` 保证先查重，键不存在才构造和移动。

---

## 三、动手实践：分步拆解与可运行实验

我们把实验拆成 **3 个独立的小程序**，每看懂一个知识点就立刻编译运行验证一个现象。

### 步骤 0：创建并进入实验目录

1. 创建独立的实验工作目录（`-p` 表示父目录不存在时自动一并创建）：

```bash
mkdir -p ~/cs-lab/emc-16
```

2. 切换到刚刚创建的目录中（后续所有实验文件都放这里）：

```bash
cd ~/cs-lab/emc-16
```

---

### 实验 1：精确统计 Item 41 按值传参的构造与移动账单

本实验通过一个带静态计数器的 `ProbeStr` 类，亲眼验证按值传参在“传入左值”与“传入纯右值”时各自触发了多少次拷贝、移动和析构。

#### 步骤 1.1：编写 `exp1_by_value.cpp`

```cpp
#include <iostream>
#include <string>
#include <utility>
#include <vector>

struct ProbeStr {
    static inline int ctors = 0, copies = 0, moves = 0, dtors = 0;
    std::string data;

    ProbeStr(const char* s) : data(s) { ++ctors; }
    ProbeStr(const ProbeStr& o) : data(o.data) { ++copies; }
    ProbeStr(ProbeStr&& o) noexcept : data(std::move(o.data)) { ++moves; }
    ~ProbeStr() { ++dtors; }

    static void reset() { ctors = copies = moves = dtors = 0; }
    static void report(const char* tag) {
        std::cout << tag << " -> ctors=" << ctors << ", copies=" << copies
                  << ", moves=" << moves << ", dtors=" << dtors << '\n';
    }
};

struct Collector {
    std::vector<ProbeStr> items;
    void addByValue(ProbeStr p) { items.push_back(std::move(p)); }
};

int main() {
    Collector col;
    col.items.reserve(4); // 预留容量，排除 vector 扩容搬迁对计数的干扰
    ProbeStr lval("lvalue_item");

    ProbeStr::reset();
    col.addByValue(lval); // 实参是左值：拷贝构造 p + move 进容器 + p 析构
    ProbeStr::report("[Item 41] by-value(lval)");

    ProbeStr::reset();
    col.addByValue(ProbeStr("rvalue_item")); // C++17 纯右值直接构造 p + move + p 析构
    ProbeStr::report("[Item 41] by-value(rval)");
    return 0;
}
```

#### 步骤 1.2：编译程序

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_by_value.cpp -o exp1
```

- **参数逐个解释**：
  - `-std=c++20`：启用 C++20 标准（允许类内使用 `static inline` 静态成员初始化）。
  - `-O2`：开启二级优化（贴近真实生产环境，开启 C++17/20 标准下的强制拷贝消除）。
  - `-Wall -Wextra`：开启常规与额外编译告警，帮助提前发现潜在错误。
  - `-o exp1`：指定输出的可执行文件名为 `exp1`。

#### 步骤 1.3：运行并解读输出

```bash
./exp1
```

- **预期输出**：
```text
[Item 41] by-value(lval) -> ctors=0, copies=1, moves=1, dtors=1
[Item 41] by-value(rval) -> ctors=1, copies=0, moves=1, dtors=1
```
- **关键字段解读**：
  - 第一行传左值 `lval`：`copies=1`（从 `lval` 拷贝构造形参 `p`），`moves=1`（把 `p` 移动进 `items`），`dtors=1`（函数返回时销毁被掏空的形参 `p`）。
  - 第二行传纯右值 `ProbeStr("rvalue_item")`：C++17/20 省略了临时对象构造，直接在形参 `p` 的栈位置执行 `ctors=1`，随后 `moves=1` 进容器，没有产生任何多余拷贝。

---

### 实验 2：实测覆盖赋值时按值传参为什么多出堆分配

本实验打印堆缓冲区地址 `data()`，对比 `const&` 重载与按值传参在给长字符串成员变量做覆盖赋值时，是否能复用旧内存。

#### 步骤 2.1：编写 `exp2_assign_reuse.cpp`

```cpp
#include <iostream>
#include <string>
#include <utility>

class TextBox {
    std::string text_;
public:
    TextBox(std::string init) : text_(std::move(init)) {}

    // 方案 A：const 引用，直接覆盖赋值，有望复用 text_ 已有堆容量
    void setByRef(const std::string& s) { text_ = s; }

    // 方案 B：按值传参，形参 s 必须在外部先构造出自己的堆缓冲区
    void setByVal(std::string s) { text_ = std::move(s); }

    const void* bufAddr() const { return static_cast<const void*>(text_.data()); }
    size_t cap() const { return text_.capacity(); }
};

int main() {
    // 构造足够长的字符串（超过 SSO 短字符串优化阈值），确保使用堆内存
    std::string longInit(100, 'A');
    std::string newShort(40, 'B');

    TextBox boxA(longInit);
    std::cout << "[Before setByRef] addr=" << boxA.bufAddr() << " cap=" << boxA.cap() << '\n';
    boxA.setByRef(newShort);
    std::cout << "[After  setByRef] addr=" << boxA.bufAddr() << " cap=" << boxA.cap() << '\n';

    TextBox boxB(longInit);
    std::cout << "[Before setByVal] addr=" << boxB.bufAddr() << " cap=" << boxB.cap() << '\n';
    boxB.setByVal(newShort);
    std::cout << "[After  setByVal] addr=" << boxB.bufAddr() << " cap=" << boxB.cap() << '\n';
    return 0;
}
```

#### 步骤 2.2：编译并运行

1. 编译代码：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_assign_reuse.cpp -o exp2
```

2. 运行可执行文件：

```bash
./exp2
```

- **预期输出（内存地址随运行环境变化，关键看是否相等）**：
```text
[Before setByRef] addr=0x55a1b2c04eb0 cap=100
[After  setByRef] addr=0x55a1b2c04eb0 cap=100
[Before setByVal] addr=0x55a1b2c04f20 cap=100
[After  setByVal] addr=0x55a1b2c04fb0 cap=40
```
- **关键字段解读**：
  - `setByRef` 前后 `addr` 完全相同且 `cap=100` 不变：40 字节直接写进了原有 100 字节缓冲区，**0 次堆分配**。
  - `setByVal` 后 `addr` 彻底变了且 `cap` 缩为 `40`：因为实参传给形参 `s` 时触发了新 `malloc`，再 `std::move` 接管了 `s` 的新堆块并释放掉原本的 100 字节旧堆块！

---

### 实验 3：对比 `push_back`、`emplace_back` 与 `explicit` 防火墙

本实验把“异构参数直接构造”、“同类型参数退化”以及 `explicit` 构造函数和 `shared_ptr` 安全写法放在一起验证。

#### 步骤 3.1：编写 `exp3_emplace_bounds.cpp`

```cpp
#include <iostream>
#include <memory>
#include <string>
#include <utility>
#include <vector>

struct ProbeStr {
    static inline int ctors = 0, copies = 0, moves = 0, dtors = 0;
    std::string data;
    ProbeStr(const char* s) : data(s) { ++ctors; }
    ProbeStr(const ProbeStr& o) : data(o.data) { ++copies; }
    ProbeStr(ProbeStr&& o) noexcept : data(std::move(o.data)) { ++moves; }
    ~ProbeStr() { ++dtors; }
    static void reset() { ctors = copies = moves = dtors = 0; }
    static void report(const char* tag) {
        std::cout << tag << " -> ctors=" << ctors << ", copies=" << copies
                  << ", moves=" << moves << ", dtors=" << dtors << '\n';
    }
};

struct OnlyExplicit {
    int code;
    explicit OnlyExplicit(int c) : code(c) {}
};

int main() {
    std::vector<ProbeStr> v;
    v.reserve(4);

    ProbeStr::reset();
    v.push_back("via_push_back");      // const char* -> 临时 ProbeStr -> move 进容器
    ProbeStr::report("[Item 42] push_back(lit)     ");

    ProbeStr::reset();
    v.emplace_back("via_emplace");     // 直接把 const char* 转发到槽位原地构造
    ProbeStr::report("[Item 42] emplace_back(lit)  ");

    ProbeStr::reset();
    v.emplace_back(ProbeStr("same"));  // 实参已是 ProbeStr：退化为与 push_back 相同
    ProbeStr::report("[Item 42] emplace_back(Probe)");

    // 安全红线 1：独立语句先构造具名 shared_ptr，再 move 进容器
    std::vector<std::shared_ptr<int>> spVec;
    std::shared_ptr<int> sp(new int(42), [](int* p) { delete p; });
    spVec.push_back(std::move(sp));
    std::cout << "[Item 42] safe shared_ptr = " << *spVec[0] << '\n';

    // 安全红线 2：explicit 构造在 push_back (拷贝初始化) vs emplace_back (直接初始化)
    std::vector<OnlyExplicit> exVec;
    // exVec.push_back(123);           // 取消注释会编译报错！拷贝初始化拒绝 explicit
    exVec.emplace_back(123);           // 直接初始化放行 explicit 构造
    std::cout << "[Item 42] explicit code = " << exVec[0].code << '\n';
    return 0;
}
```

#### 步骤 3.2：编译并运行

1. 编译程序：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_emplace_bounds.cpp -o exp3
```

2. 运行程序：

```bash
./exp3
```

- **预期输出**：
```text
[Item 42] push_back(lit)      -> ctors=1, copies=0, moves=1, dtors=1
[Item 42] emplace_back(lit)   -> ctors=1, copies=0, moves=0, dtors=0
[Item 42] emplace_back(Probe) -> ctors=1, copies=0, moves=1, dtors=1
[Item 42] safe shared_ptr = 42
[Item 42] explicit code = 123
```
- **关键字段解读**：
  - `emplace_back("via_emplace")` 达成了完美的 `copies=0, moves=0, dtors=0`，只原地构造了一次。
  - `emplace_back(ProbeStr("same"))` 反而出现 `moves=1, dtors=1`，证明传入同类型时 `emplace_back` 并没有任何性能优势。
  - 如果你把 `// exVec.push_back(123);` 取消注释，编译器会报错拦截，验证 `push_back` 的编译期安检作用。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：向智能指针容器直接 `emplace_back(new T, del)`

```cpp
// ❌ 错误写法：vector 扩容申请内存失败抛 std::bad_alloc 时，new Widget 无人接管直接泄漏！
ptrs.emplace_back(new Widget(), customDel);

// ✅ 正确写法：先在独立语句构造具名 shared_ptr，异常发生时由栈展开自动调用 customDel 释放
std::shared_ptr<Widget> sp(new Widget(), customDel);
ptrs.push_back(std::move(sp));
```

- **核心原因**：参数求值顺序上 `new Widget()` 先于容器内存分配和 `shared_ptr` 构造执行，一旦容器扩容失败抛异常，裸指针就变成孤儿内存。

### 4.2 踩坑 2：对带 `explicit` 防护的构造盲目用 `emplace_back`

```cpp
// ❌ 错误写法：emplace_back 使用直接初始化，绕过了 regex(const char*) 的 explicit 检查，运行期直接崩溃
std::vector<std::regex> regexes;
regexes.emplace_back(nullptr);

// ✅ 正确写法：使用 push_back 或显式写出类型名，让拷贝初始化拦截隐式转换
regexes.push_back(std::regex{"[0-9]+"});
```

- **核心原因**：`emplace_back` 内部调用 `new (slot) T(args...)`（直接初始化），会把本该被 `explicit` 拦在编译期的错误参数直接放进构造函数。

### 4.3 踩坑 3：对内部覆盖赋值或条件存储的函数强行按值传参

```cpp
class Config {
    std::string endpoint_;
public:
    // ❌ 错误写法：即使 endpoint_ 原有容量够用，每次传左值仍强制分配释放堆内存
    void setEndpoint(std::string s) { endpoint_ = std::move(s); }

    // ✅ 正确写法：覆盖赋值写 const& + && 重载，最大化复用已有容量
    void setEndpoint(const std::string& s) { endpoint_ = s; }
    void setEndpoint(std::string&& s) noexcept { endpoint_ = std::move(s); }
};
```

- **核心原因**：同理，如果函数内部有 `if (valid) { cache_.push_back(std::move(s)); }` 这种**条件存储**分支，按值传参会在 `valid == false` 时白白浪费一次深拷贝，也应改回引用重载。

---

## 五、自测与面试追问

1. **边界权衡**：什么情况下适合“按值传参 + `std::move`”，什么情况下反而比 `const T&` 更慢？
2. **安全反例**：`emplace_back` 一定比 `push_back` 快且安全吗？请举出 2 个反例并说明底层原因。
3. **标准演进**：往 `std::map<std::string, BigObj>` 插入元素时，为什么 C++17 还要专门引入 `try_emplace`？

> [!tip]- 💡 点击查看解析
> 1. **按值传参的精准边界**：
>    - 适合场景：参数可拷贝、移动成本极低（如 `std::string`/`std::vector` 等指针交换级类型）、函数内部**无条件通过构造**存入新位置，且参数不是多态基类。
>    - 更慢场景：内部通过**覆盖赋值**更新长字符串（无法复用旧 `capacity`）；或者存在条件分支跳过存储（白拷贝一次）；或者移动本身很贵（如大 `std::array<double, 1000>` 移动也是 $O(N)$ 拷贝）。
> 2. **`emplace_back` 的 2 个反例**：
>    - **反例 1（异常泄漏）**：`vector<shared_ptr<T>>::emplace_back(new T, del)` 在容器扩容抛 `bad_alloc` 时，未托管的 `new T` 直接内存泄漏。
>    - **反例 2（穿透 `explicit`）**：`emplace_back` 采用直接初始化，允许隐式调用 `explicit` 构造（如 `vector<regex>::emplace_back(nullptr)` 编译通过但运行崩溃）。
> 3. **为什么需要 `try_emplace`**：
>    - `map::emplace(k, std::move(bigVal))` 无法提前把键和值拆开判断；当 `k` 已存在时，许多实现仍会先构造整对节点并把 `bigVal` 移空，查重失败后再销毁。
>    - C++17 `try_emplace(k, args...)` 承诺先按 `k` 查重，仅当键不存在时才原地构造节点并转发 `args...`，键存在时绝不动 `bigVal`。

---

## 六、本课通关打卡

- [ ] 能脱口而出 Item 41 按值传参的 3 大前提与 2 大禁区（覆盖赋值复用内存、多态对象切片）。
- [ ] 能向面试官讲清 `emplace_back` 的 3 大加速前提与 2 大安全红线（`shared_ptr` 异常泄漏、`explicit` 陷阱）。
- [ ] 已在本地目录独立编译运行 `exp1`、`exp2`、`exp3`，亲眼验证堆地址复用与 `emplace_back("lit")` 的零移动构造（🎉 全 42 条款收官！）。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[EMC-15_条款35-40_async任务并发jthread与atomic_vs_volatile]]
- **下一课**：[[CSAPP-01_整数补码位运算与溢出边界]]
- **进度打勾**：[[00_学习总控台(MOC)#03. 《Effective Modern C++》全 42 条款精读（16 课进阶选读；本轮未逐条核验）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

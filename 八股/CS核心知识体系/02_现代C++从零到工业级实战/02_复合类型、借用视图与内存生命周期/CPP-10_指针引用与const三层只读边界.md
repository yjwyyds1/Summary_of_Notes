---
id: CPP-10
title: 指针、引用与 const 三层只读边界
aliases:
  - CPP-10
  - 指针引用与const三层只读边界
  - 顶层const与底层const
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "LearnCpp.com Ch.12.7-12.10 (Pointers, Null Pointers, and Const)"
  - "C++ Primer (5th Ed) Ch.2.3-2.4 Compound Types & const Qualifier"
  - "A Tour of C++ (3rd Ed) Ch.1.7 Pointers, Arrays, and References"
prerequisites:
  - "[[CPP-06_函数传参值与引用及悬空引用灾难]]"
  - "[[CPP-09_struct打包enum_class与结构化绑定]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - pointers
  - references
  - const-correctness
---

# CPP-10　空指针、别名与只读边界

第 10 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-11](<CPP-11_四大存储期与vector扩容引用失效.md>)

**学完要能做到**　画出指针变量、所指对象与引用的关系，设计可失败的查找接口。

**先修**　[CPP-06 把解析、校验与更新拆成函数](<../01_零基础起步与核心语法/CPP-06_函数传参值与引用及悬空引用灾难.md>) · [CPP-09 把方向、价格和数量放在同一条记录里](<CPP-09_struct打包enum_class与结构化绑定.md>)

## 先解决一个问题

从两条记录里找出序号为 9 的那条，若存在就修正价格。返回对象副本会让修改落在副本上，返回一个引用又不好表达找不到。可以返回一个指向现有记录的指针。它要么指出一个仍然存活的目标，要么为空。调用者既能检查失败，也能在成功时修改真正的记录。

### 同一个符号在声明和表达式里含义不同

声明 int* p 表示 p 是能保存 int 对象地址的指针。表达式 &price 取得对象地址，表达式 *p 通过指针访问目标。对结构体指针，p->price 就是 (*p).price 的简写。nullptr 表示没有目标。先判断 p 是否为空再读取。指针本身也是对象，有自己的存储；复制指针只复制指向关系。两个指针可以让你从不同名字修改同一条记录。

### 判断 const 放在哪一层

把星号当分界。const Tick* p 表示通过 p 不能修改目标，p 仍然可指向另一条记录。Tick* const p 固定的是指针自己的值，目标若可写仍然可以修改。const Tick* const p 同时限制两个层次。对照 int& r=a，r=b 表示把 b 的值写入 a，引用从绑定开始就没有提供重新指向的赋值语法。指针重绑定写 p=&b，只改变观察位置。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["rows 中的记录 ← 两条指针路径"] --> N1["清空其中一条"] --> N2["另一条仍可写"]
```

| 操作 | 指向关系 | 源记录变化 |
| --- | --- | --- |
| find 找序号2 | p指向第二项 | 无 |
| 复制 p 给 q | 两者指向同一项 | 无 |
| q 修改价格 | p也观察到新价格 | 第二项变为108 |
| p 设成空 | q仍指向第二项 | 没有销毁目标 |

### 对照代码读懂每一步

声明位置的星号表示指针，表达式里的星号沿指针访问对象。&row 是取地址，auto& row 中的 & 是声明引用。箭头 q->price 是 (*q).price 的简写。范围循环每轮把 row 绑定到下一个元素。若去掉 &，返回的就是局部副本地址，函数退出后无法使用。把 p 设为空只更改 p 自己，没有删除元素，也没有让 q 自动清空。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `nullptr` / `std::nullptr_t` | 语言关键字 / `<cstddef>`（C++11） | 空指针字面量及其专属类型，仅隐式转换为指针类型 | **全面替代 `NULL` 和 `0`**：`0` 重载时匹配 `int`，`NULL`（常为 `0` 或 `0L`）易触发重载歧义 |
| `std::vector<Tick>` | `<vector>`（C++98） | 动态连续数组；范围 `for (auto& row : rows)` 绑定原元素 | **严禁**省略 `&` 后 `return &row;`（返回局部副本悬空地址）；容器扩容/擦除后旧元素指针即刻失效 |
| `std::size_t` | `<cstddef>`（C++98） | 无符号元素计数类型（P033 `sum(const int* p, std::size_t n)`） | 传裸指针配长度时须约定 `nullptr` 只配 `0`；C++20 优先改用 `std::span` |
| `std::cout` / `std::boolalpha` / `assert` | `<iostream>` / `<cassert>`（C++98） | 标准输出与布尔文字操纵器 / 运行期断言 | `assert(p)` 只能验 `p != nullptr`，**无法检测**非空但已悬空的野指针 |
| `const` 三层修饰语法 | 语言关键字（C++98） | `const int* p`（底层：值只读、指针可改指）、`int* const p`（顶层：指针锁死、值可改）、`const int* const p`（全锁） | 从右向左读最清晰；`int*` 可自动收紧为 `const int*`，但 `int**` **不能**隐式转为 `const int**` |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `mkdir -p ~/cs-lab/cpp-10` / `cd ~/cs-lab/cpp-10` | 递归建目录 / 切换工作目录 | `-p` 目录已存在不报错 |
| `g++ -std=c++20 -Wall -Wextra -Wpedantic` | 启用 C++20 及严格标准告警 | 若在实验 3 添加 `overloaded(NULL)` 会看到编译期 `is ambiguous` 歧义报错 |
| `-o <文件名>` / `./` | 指定输出可执行文件 / 运行当前目录程序 | 修改权限修饰行（实验 4）后需重编译才能观察 `read-only location/variable` 报错 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <vector>
struct Tick {
    int id;
    int price;
};
Tick *find_tick(std::vector<Tick> &rows, int id) {
    // 引用直接绑定元素，不能改成局部副本。
    for (auto &row : rows)
        if (row.id == id)
            return &row;
    return nullptr;
}
int main() {
    // rows 管理存储，p 和 q 都不拥有元素，查找期间不修改容器结构。
    std::vector<Tick> rows{{1, 105}, {2, 106}};
    Tick *p = find_tick(rows, 2);
    assert(p);
    auto q = p;
    q->price = 108;
    p = nullptr;
    assert(rows[1].price == 108 && q == &rows[1]);
    assert(find_tick(rows, 9) == nullptr);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 为什么非空也可能无效

函数借用调用者提供的 vector，返回的是其中元素的位置。容器被销毁、相关元素被擦除或存储被替换后，指针变量可能仍保存某个非空值。判断 p 不能检测先前发生的寿命变化。文档应写明借用有效期。本例只在没有结构修改的区间中使用结果。若调用方要跨多次修改保存身份，保留序号，使用时按序号重新查找。

### 把循环变量写成 auto t 会怎样

按值循环每次创建一个新的局部对象。取 &t 返回的地址在离开循环体时就不再指向有效记录。正确实现用 auto& 绑定到容器元素。调试时先从定义处画出 t 到源记录的关系，不要通过使用悬空指针来试验运气。

### 把 const 放回正确的层级

| 声明 | 能否改指针指向 | 能否经指针改整数 |
| --- | --- | --- |
| int* p | 可改 | 可改 |
| const int* p | 可改 | 不可改 |
| int* const p | 不可改，定义时须初始化 | 可改 |
| const int* const p | 不可改 | 不可改 |

### 补充易错对照：指针 vs 引用与裸指针边界

| 对比维度 | 裸指针 `T*` | 引用 `T&` |
| --- | --- | --- |
| 能否为空 | 可以（现代 C++ 只用 `nullptr`，不用 `NULL` 或 `0`） | 语言规则上没有空引用 |
| 能否不初始化 | 语法允许但危险（野指针） | 编译错误，必须初始化 |
| 能否重绑定 | 可以（`p = &b;` 改指向） | 不可以（`r = b;` 是向原目标赋值） |
| 多级与数组退化 | `int arr[5]` 传参退化为 `int*`，丢失长度 | `sizeof(arr) / sizeof(arr[0])` 仅对原数组有效 |
| 所有权语义 | 裸指针**本身不表达所有权** | 借用语义，需调用方保证目标存活 |

> [!tip] `const` 记忆口诀
> `const` 修饰它左边的东西；左边没东西就修饰右边。因此 `const int*` 与 `int const*` 完全等价（指针指向的值只读），而 `int* const` 是指针本身只读。

### 生活直觉与传参/返回三姿势

刚接触指针与引用时，可以把变量想象成“**房间**”，把地址、指针、引用对应到三个日常意象：

| 语法 / 姿势 | 生活直觉 | 核心含义 |
| :--- | :--- | :--- |
| `&x`（表达式中） | **查门牌号** | 取得房间 `x` 的内存地址 |
| `int* p{&x}` / `*p` / `nullptr` | **写门牌号的纸条** / **按号找房** / **纸条写“无”** | 纸条可以擦重写向别的房间；`*p` 找到房并读写客人；使用前先判空 `if (p)` |
| `int& ref{x}`（声明中） | **给房间起外号** | 不是新房间（`&ref == &x`），终身绑定不能改指；`ref = y;` 是把 `y` 的值写进 `x` |
| 按值 `f(int x)` | **发复印件** | 函数内修改只动副本，调用者原变量不变 |
| 按引用 `f(int& x)` | **给外号** | 直接修改本体，适合必选目标 |
| 按地址 `f(int* p)` | **递纸条** | 目标可缺省（可传 `nullptr`），解引用前必须判空 |

**按引用返回（左值 vs 副本 vs 别名）**：当返回引用的目标在函数结束后依然存活（如来自参数），调用表达式本身就是一个左值，可以直接赋值；但接收端写法决定了拿到的是副本还是别名：

```cpp
int& get_max(int& a, int& b) { return (a > b) ? a : b; } // 目标来自参数，非局部

int x{5}, y{6};
get_max(x, y) = 10;       // 直接修改较大的原变量 y -> y 变为 10
int v{get_max(x, y)};     // 接收方是普通 int -> 复制副本，改 v 不影响 y
int& r{get_max(x, y)};    // 接收方是 int&   -> 拿到别名，改 r 就是改 y
```

> [!warning] 红线
> 绝不能返回函数内局部变量的地址或引用（函数退出即销毁，产生悬空）。

## 用同一条规则解释更多情况

先尝试回答“为什么函数参数 Tick* p 接收后给 p 赋空，外部指针仍然非空？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P025

先改变指针的指向，再通过引用赋值。每一步分别写下两个整数的值和指针保存的地址。

> [!example]- 重绑定与赋值 · Pointers and References
> C++20 · 已编译运行
>
> **机制与边界**
>
> T* 可重新指向别处且可为空，T& 初始化后无法重新绑定。令 r 引用 a，执行 r=b 后修改 a，观察 r 跟谁变化。
>
> 可空观察者常用指针表示。引用的合法使用要求绑定有效对象，对引用赋值更新被引用对象。引用在底层可能通过地址实现，仍须按语言层规则理解。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["引用绑定a"]
>     N0 --> N1["引用赋值改变a"]
>     N1 --> N2["指针重指b"]
>     N2 --> N3["写入b"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> int main() {
>     // r=b 是一次值赋值，只有 p 的后续赋值改变了观察目标。
>     int a = 1, b = 2;
>     int &r = a;
>     int *p = &a;
>
>     r = b;
>     p = &b;
>     *p = 8;
>
>     // 预期结果　a 变 2，b 独立变 8
>     assert(&r == &a && a == 2 && b == 8);
> }
> ```
>
> **预期结果**　a 变 2，b 独立变 8。
>
> **面试自测**
>
> **指针和引用是否都能表达空值？**
>
> > [!answer]- 展开参考回答
> > 可空观察者常用指针表示。结合程序说明时，r=b 是一次值赋值，只有 p 的后续赋值改变了观察目标。
>
> **实战练习**
>
> 加入可空查找接口，用空结果验证调用方会跳过读写。
>
> > [!tip]- 验收思路与错误定位
> > 设计返回首个匹配元素地址的函数。输入空序列应返回 nullptr，匹配时验证写入会改变源元素。随后扩容前先丢弃旧地址，重新查询。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P033

让首地址和元素数一起传递，分别测试空区间与单元素。尾后位置能比较，但不能读取。

> [!example]- 裸指针范围 · Raw Pointers
> C++20 · 已编译运行
>
> **机制与边界**
>
> 在接口注释中写出可空性、长度、有效期与释放方。传入数组首地址不会自动携带长度，C++20 可用 span 传范围，仍需调用者保活。
>
> 数组传给普通指针参数时发生数组到指针转换，sizeof 参数只给出指针大小。长度需要单独传递且由调用方保证范围有效。这里约定空地址只配零长度。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["空地址与长度0"]
>     N0 --> N1["无访问；有效数组与长度2"]
>     N1 --> N2["累计7"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <cstddef>
>
> // 数组传给普通指针参数时发生数组到指针转换，sizeof 参数只给出指针大小。
> int sum(const int *p, std::size_t n) {
>     int s = 0;
>     for (std::size_t i = 0; i < n; ++i)
>         s += p[i];
>     return s;
> }
>
> int main() {
>     // 空范围不进入循环，非空范围由调用方保证能读取 n 个元素。
>     int a[]{3, 4};
>
>     // 预期结果　有效范围和为 7，空范围和为零
>     assert(sum(a, 2) == 7 && sum(nullptr, 0) == 0);
> }
> ```
>
> **预期结果**　有效范围和为 7，空范围和为零。
>
> **面试自测**
>
> **为什么只传首地址无法恢复长度？**
>
> > [!answer]- 展开参考回答
> > 数组传给普通指针参数时发生数组到指针转换，sizeof 参数只给出指针大小。结合程序说明时，空范围不进入循环，非空范围由调用方保证能读取 n 个元素。
>
> **实战练习**
>
> 拒绝空地址配非零长度，返回错误而非把它解释为和为零。
>
> > [!tip]- 验收思路与错误定位
> > 将接口改为返回 optional。空地址与零长度表示合法空范围，返回含值零；空地址配非零长度则返回无值。这两个测试能抓出简单的空指针提前返回零。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P097 解读调试诊断](<../07_语言与工具扩展/P097_解读调试诊断.md#P097>)　把一条指针错误诊断拆成访问动作、目标对象和寿命结束点。先找第一次无效访问。

## 合上代码做一次复盘

**面试问题**　为什么函数参数 Tick* p 接收后给 p 赋空，外部指针仍然非空？

> [!tip]- 回答与理由
> 传递指针时形参通常是一个独立的指针副本。通过它修改目标，两个指针都能观察到；写 p=nullptr 只改了副本。若需要替换调用者手中的指针，可以直接返回新值并由调用者赋值，让意图更清晰。

**独立练习**　实现只读和可写两个查找入口，测试成功、缺失与重复编号。先规定重复时取第一条。修改命中项后检查第二条同编号记录仍保留原价。。

> [!success]- 验收与解法
> 只读输入使用 const vector 引用，返回指向只读元素的指针。修改入口返回可写指针。输入为空或没有命中时返回 nullptr，不创建占位记录。用一条被编译器拒绝的写操作确认只读边界。

**下一步**　[CPP-11 地址还在，对象还在吗](<CPP-11_四大存储期与vector扩容引用失效.md>)。下一课要解决的问题是如何用存储期、对象寿命和失效规则判断一次访问是否合法。

## 第二遍精读与对照实验

建议读完[CPP-11 地址还在，对象还在吗](<CPP-11_四大存储期与vector扩容引用失效.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面将引用改绑陷阱、三层 `const` 权限和 `nullptr` 重载拆分为 3 个 20 行级的独立实验，逐一编译运行。

### 步骤 1：创建实验目录

```bash
mkdir -p ~/cs-lab/cpp-10
```

- `mkdir`：创建新目录的 Shell 命令。
- `-p`：若上级目录 `~/cs-lab` 不存在则一并创建，且目录已存在时不报错。
- `~/cs-lab/cpp-10`：本次实验专属目录。

### 步骤 2：进入实验目录

```bash
cd ~/cs-lab/cpp-10
```

- `cd`：将终端工作目录切换到 `~/cs-lab/cpp-10`。

---

### 实验 1：验证引用“终身绑定、永不改绑”的本质

本实验验证：执行 `ref = y;` 并不是让引用 `ref` 改绑到 `y`，而是把 `y` 的值拷贝覆盖进它绑定的原变量 `x` 里。

将下方代码保存为 `exp1_ref_vs_ptr.cpp`：

```cpp
// exp1_ref_vs_ptr.cpp — 证明引用初始化后永不改绑，ref = y 本质是给原变量赋值
#include <iostream>  // std::cout, std::boolalpha

int main() {
    int x{100};
    int y{200};

    int& ref{x};  // 必须初始化，此后 ref 一辈子就是 x 的别名
    ref = y;      // 注意：这不是让 ref 改指 y，而是等价于 x = y！

    std::cout << std::boolalpha;
    std::cout << "1) Values: x=" << x << ", y=" << y << '\n';
    std::cout << "2) Same address (&ref == &x): " << (&ref == &x) << '\n';
    std::cout << "3) Same address (&ref == &y): " << (&ref == &y) << '\n';
    return 0;
}
```

**步骤 1.1：编译实验 1**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_ref_vs_ptr.cpp -o exp1_ref_vs_ptr
```

- `-std=c++20`：按 C++20 标准编译。
- `-Wall -Wextra -Wpedantic`：开启全部常用及严格标准检查警告。
- `exp1_ref_vs_ptr.cpp`：输入源文件。
- `-o exp1_ref_vs_ptr`：指定输出可执行文件名称。

**步骤 1.2：运行实验 1**

```bash
./exp1_ref_vs_ptr
```

预期输出：

```text
1) Values: x=200, y=200
2) Same address (&ref == &x): true
3) Same address (&ref == &y): false
```

- **结果怎么看**：`x` 被改成了 `200`，且 `&ref == &x` 依然为 `true`，说明引用的绑定关系从始至终纹丝不动。

---

### 实验 2：三层 `const` 指针权限矩阵与只读借用传参

本实验动手测试底层 `const`（锁值不锁指向）、顶层 `const`（锁指向不锁值）、双层锁死，以及合法的权限收紧传参。

将下方代码保存为 `exp2_const_layers.cpp`：

```cpp
// exp2_const_layers.cpp — 演示三层 const 边界与可空只读借用指针
#include <iostream>  // std::cout

// 裸指针在现代 C++ 的正经用途：允许传 nullptr 的可选只读观察借用
void inspect_readonly(const int* ptr) {
    if (ptr == nullptr) {
        std::cout << "2a) inspect: nullptr safely skipped\n";
        return;
    }
    // *ptr = 999;  // 编译期拦截：底层 const 禁止通过 ptr 修改目标
    std::cout << "2b) inspect value = " << *ptr << '\n';
}

int main() {
    int x{100};
    int y{200};

    const int* p_to_const{&x};  // 底层 const（等价于 int const*）：可换指向，禁改 *p
    p_to_const = &y;            // 合法：改指向 y

    int* const const_p{&x};     // 顶层 const：禁换指向，可改 *p
    *const_p = 300;             // 合法：把 x 从 100 改成 300

    const int* const locked{&y};  // 双层锁死：指向与目标值皆不可改
    std::cout << "1) *p_to_const=" << *p_to_const
              << ", *const_p=" << *const_p
              << ", *locked=" << *locked << '\n';

    inspect_readonly(nullptr);
    inspect_readonly(&x);       // 权限收紧：int* 自动转为 const int*
    return 0;
}
```

**步骤 2.1：编译实验 2**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_const_layers.cpp -o exp2_const_layers
```

**步骤 2.2：运行实验 2**

```bash
./exp2_const_layers
```

预期输出：

```text
1) *p_to_const=200, *const_p=300, *locked=200
2a) inspect: nullptr safely skipped
2b) inspect value = 300
```

- **结果怎么看**：`p_to_const` 成功改指 `y` 读出 `200`，`const_p` 成功把 `x` 改写为 `300`，同时把可变地址 `&x` 传入 `const int*` 形参完成安全收紧。

---

### 实验 3：`0` vs `nullptr` 重载决议对比

本实验验证：`0` 是 int 字面量，`nullptr` 的类型是 `std::nullptr_t`，本例通过空指针转换选中指针重载。

将下方代码保存为 `exp3_nullptr.cpp`：

```cpp
// exp3_nullptr.cpp — 验证 0 与 nullptr 在函数重载时的类型区别
#include <iostream>  // std::cout

void overloaded(int n) {
    std::cout << "1) matched overloaded(int)  : " << n << '\n';
}

void overloaded(int* p) {
    std::cout << "2) matched overloaded(int*) : "
              << (p == nullptr ? "nullptr" : "non-null") << '\n';
}

int main() {
    overloaded(0);        // 字面量 0 的类型是 int
    overloaded(nullptr);  // nullptr 的类型是 std::nullptr_t，专配指针
    return 0;
}
```

**步骤 3.1：编译实验 3**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp3_nullptr.cpp -o exp3_nullptr
```

**步骤 3.2：运行实验 3**

```bash
./exp3_nullptr
```

预期输出：

```text
1) matched overloaded(int)  : 0
2) matched overloaded(int*) : nullptr
```

- **结果怎么看**：第 1 次调用被路由到了整数版，只有传入 `nullptr` 才精准命中指针版。

### 实验 4（改一行看现象）

- **对比两层 `const` 编译报错**：在 `exp2_const_layers.cpp` 里分别取消注释 `*p_to_const = 5;` 或写一行 `const_p = &y;`，重新编译即可看到编译器明确区分出 `assignment of read-only location`（目标只读）与 `assignment of read-only variable`（指针变量只读）。
- **复现 `NULL` 重载灾难**：在 `exp3_nullptr.cpp` 的 `main()` 中加一行 `overloaded(NULL);` 再编译，立刻触发 `call of overloaded 'overloaded(NULL)' is ambiguous` 编译期歧义报错。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能用“从右向左读法” 1 秒拆解 `const int*`、`int* const`、`const int* const`，并能口述 `int**` 为何不能转 `const int**`。
- [ ] 在本地跑通 `exp1_ref_vs_ptr.cpp`、`exp2_const_layers.cpp` 与 `exp3_nullptr.cpp`，并动手复现 `NULL` 重载歧义和两层 `const` 编译报错。
- [ ] 在日常代码中彻底弃用 `NULL`，养成“一行只声明一个指针、声明必初始化、非空只读优先写 `const T&`”的习惯。

## 规则依据

[C++20 工作草案 N4861 · dcl.ptr](https://github.com/cplusplus/draft/blob/n4861/source/declarations.tex#L2608)　核对要点为指针声明中 cv 限定作用的位置。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-09_struct打包enum_class与结构化绑定]]
- **下一课**　[[CPP-11_四大存储期与vector扩容引用失效]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

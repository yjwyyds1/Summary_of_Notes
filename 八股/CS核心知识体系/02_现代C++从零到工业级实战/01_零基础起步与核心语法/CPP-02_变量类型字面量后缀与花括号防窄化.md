---
id: CPP-02
title: 变量类型、字面量后缀与花括号防窄化
aliases:
  - CPP-02
  - 变量类型字面量后缀与花括号防窄化
  - 列表初始化与窄化转换
module: 02_现代C++从零到工业级实战/01_零基础起步与核心语法
source_books:
  - "LearnCpp.com Ch.1.4 & Ch.4 (Fundamental Data Types)"
  - "C++ Primer (5th Ed) Ch.2.1-2.2 Variables and Basic Types"
  - "A Tour of C++ (3rd Ed) Ch.1.4 Types, Variables, and Arithmetic"
prerequisites:
  - "[[CPP-01_C++20环境搭建与首程序解剖]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - types
  - initialization
  - narrowing
---

# CPP-02　一个价格在程序里怎样表示

第 2 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-03](<CPP-03_隐式转换整数提升与混合符号比较坑.md>)

**学完要能做到**　从业务单位推导变量类型，读懂初始化与后续赋值。

**先修**　[CPP-01 从一行源码到第一份行情回执](<CPP-01_C++20环境搭建与首程序解剖.md>)

## 先解决一个问题

记录第一笔价格 1.05 元，下一笔价格 1.06 元。两者相差一分。若把金额写成浮点数再直接比较差值是否等于 0.01，结果可能出乎意料。本课先约定输入以分为单位，用整数 105 和 106 表示。单位是程序接口的一部分。即便两个变量类型都是 int，把元和分相加也没有正确的业务含义。

### 变量、对象、类型和值

读 int cents{105} 时从左往右看。int 是一种有符号整数类型，决定可以表示的值和允许的操作；cents 是让后续代码引用这个对象的名字；花括号指定它初次建立时的值。对象在程序执行时存在，可以把它想成按照类型规则存放值的一块区域。执行 cents = 106 时只更新既有对象。等号右边先算出新值，再写入左边，因此 cents = cents + 1 在程序中完全合理。写 int old = cents 会建立另一个对象。随后改 cents，old 仍然保留旧值。

### 为什么教材提倡从花括号开始

直接把 3.9 写给 int，圆括号或普通赋值可能接受并丢弃小数部分；int count{3.9} 在列表初始化处会被拒绝。它能抓住一批容易忽略的窄化转换，但不会替你判断单位、业务上下界，也不会保护后续每一次赋值。int count{} 在此得到零，局部 int count; 则不能在写入前直接读取。const int tick{1} 表示初始化后不可以通过这个名字给它重新赋值。auto 声明时让编译器从初值推导类型，编译结束之前这个类型就已经确定。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["105 分"] --> N1["复制给 old"] --> N2["cents 加一"] --> N3["新值减旧值"]
```

| 语句 | 正在读写的对象 | 保存的结果 |
| --- | --- | --- |
| int cents{105} | 创建当前价格 | 105 |
| int old=cents | 建立独立快照 | old为105 |
| cents=cents+1 | 只修改当前价格 | cents为106 |
| 计算差 | 读取两个对象 | 变化为1分 |

### 对照代码读懂每一步

一行声明要分开读。int 是类型，cents 是名字，{105} 是初始值。const int old{cents} 从右边读出一个数，保留自己的副本。auto 会从初始表达式推导类型，之后类型固定。等号是赋值，双等号才问两边是否相等。末行的“条件 ? 甲 : 乙”在条件成立时选甲，否则选乙。所以本例差价为 1 时交还 0。历史打卡里“7 位上限”是记忆简写，常见 binary32 的 digits10 为 6，max_digits10 为 9，分别对应十进制和二进制两种往返方向。浮点判等要先确认业务误差模型。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::cout` | `<iostream>`（C++98） | 标准输出流对象，`<<` 按类型格式化并输出 | 直接输出 `std::uint8_t`（常为 `unsigned char` 别名）会打印 **ASCII 字符**而非数字，须 `static_cast<unsigned>(x)` |
| `std::int32_t` / `std::int64_t` / `std::uint8_t` | `<cstdint>`（C++11） | 精确 32/64 位有符号整数、8 位无符号整数别名（跨平台避免 `long` 在 LLP64 为 4B、LP64 为 8B） | 同族还有 `std::uint32_t`、`std::uint64_t`、`std::int8_t`；整数字面量可加 `u`/`LL`/`f` 后缀和 `'` 千分位分隔（C++14） |
| `std::numeric_limits<T>::max()` | `<limits>`（C++98） | 查询类型 `T` 可表示的最大值（编译期 `constexpr` 静态成员函数） | 同族：`min()`（整数最小值 / 浮点最小正正规数）、`lowest()`（浮点负最大值）、`digits10`、`max_digits10` |
| `std::setprecision(n)` | `<iomanip>`（C++98） | 流操纵器：设置浮点输出有效数字位数（配合 `std::fixed` 则为小数位数） | 具有**粘性**，设置后影响后续所有流输出直到再次修改 |
| `std::vector<int>` | `<vector>`（C++98） | 动态连续数组；`v.size()` 返回当前元素个数（`size_t` 无符号） | **括号陷阱**：`vector<int> v(10, 1)` 建 **10 个 1**；`vector<int> v{10, 1}` 优先匹配 `initializer_list`，仅建 **2 个元素** `{10, 1}` |
| `std::is_same_v<T, U>` + `decltype(expr)` | `<type_traits>`（C++17） | `decltype(x)` 取表达式类型；`is_same_v<A, B>` 编译期判断两类型是否完全相同，返回 `bool` | C++11/14 需写 `std::is_same<A, B>::value`；常配合 `static_assert(...)` 在编译期验类型 |
| `assert(cond)` | `<cassert>`（C++98，宏） | 运行期检查 `cond` 为真，失败终止进程 | 仅在未定义 `NDEBUG` 时生效，不能替代运行期业务边界检查 |
| `static_cast<T>(expr)` / `sizeof(T)` | 语言关键字 / 运算符（C++98） | 编译期显式类型转换（如 `double`→`int` 截断、`uint8_t`→`unsigned` 打印数字）；`sizeof` 返回类型/对象字节数 | `int{3.99}` 花括号初始化拦截窄化；`=` 或 `static_cast` 会放行截断；`010` 带前导零是**八进制 8** |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `mkdir -p ~/cs-lab/cpp02 && cd ~/cs-lab/cpp02` | 递归建目录（存在不报错），建成功后切换进入 | `~` 为当前用户家目录；`&&` 仅在前命令成功（退出码 0）时执行后命令 |
| `g++ -std=c++20 -Wall -Wextra -Wpedantic` | 启用 C++20 标准、常用与额外告警、ISO 标准扩展检查 | `-pedantic-errors` 会把部分非标准扩展告警升级为编译错误 |
| `-o <可执行文件>` | 指定编译输出的可执行程序文件名 | Windows MinGW 通常带 `.exe` 后缀；Linux/macOS 可无后缀 |
| `./exp1_init` | 运行当前目录下的可执行文件 | 改完源码只保存不重编，再运行仍是旧产物 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <iostream>
int main() {
    // 先保存旧值。后面即使 cents 改变，old 也不会随它更新。
    int cents{105};
    // 复制此刻的值，之后还要用它计算差价。
    const int old{cents};
    cents = cents + 1;
    const auto change = cents - old;
    std::cout << old << " -> " << cents << " delta " << change << '\n';
    return change == 1 ? 0 : 1;
}
```

本机这一次的标准输出如下。

```text
105 -> 106 delta 1
```

### 字面量后缀与平台差异

代码中的 105 叫整数字面量。没有后缀的十进制整数会按候选类型寻找能表示它的类型。105u 带无符号意图，105LL 请求 long long 系列。1.05 默认是 double，1.05f 是 float。常见二进制浮点数能精确表示一半，却未必能精确表示百分之一，误差可能在连续运算中显现。金额采用定点整数仍需选择足够宽的表示，并明确乘除后的舍入政策。跨平台不能假定 long 总是八字节。需要确切位宽时先检查平台是否提供相应的固定宽度类型；sizeof 测的是本实现的字节数。

### 看似相同的数字却得到不同结果

将初始化写成 010，观察它代表八进制的八。再写成 10，输出才是十。外部文本的前导零由解析规则决定，不能套用源码字面量规则。另一个常见现象是 uint8_t 直接输出变成字符，因为该类型在一些实现上是 unsigned char 的别名。显示数值时先转换到整数再输出。

### 整数到底有多宽

| 类型或数据模型 | 常见解释 | 不能省掉的条件 |
| --- | --- | --- |
| LP64 | int 为 32 位，long 和指针为 64 位 | 常见于 64 位 Linux，不能推广到所有目标 |
| LLP64 | int 和 long 为 32 位，long long 和指针为 64 位 | 常见于 64 位 Windows |
| int32_t | 恰好 32 位的有符号整数类型 | 实现必须有适合的类型才提供该别名 |
| uint8_t | 常是 unsigned char 的别名 | 流可能按字符输出，观察数值时先转为 int |

## 用同一条规则解释更多情况

先尝试回答“什么时候保留 auto，什么时候写出具体类型？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P022

试着把小数赋给整数，再用花括号初始化同样的值。静态类型允许哪些隐式转换，哪些由初始化形式拒绝？

> [!example]- 静态类型约束 · Static Typing
> C++20 · 已编译运行
>
> **机制与边界**
>
> auto x=1 后 x=2.9 仍为 int。用 static_assert(std::is_same_v&lt;decltype(x),int>) 验证。再把初始化值改成 1.0，观察断言改变。
>
> 推导只在声明处确定类型，后续赋值按目标类型执行转换。浮点转整数丢弃小数部分，截断后的值必须在目标可表示范围内。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["初始化int"]
>     N0 --> N1["赋double"]
>     N1 --> N2["数值转换"]
>     N2 --> N3["类型仍为int"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <type_traits>
>
> int main() {
>     // 显式转换把小数截断，类型断言在编译期完成。
>     auto x = 1;
>
>     x = static_cast<int>(2.9);
>
>     // 预期结果　类型仍为 int，值为 2
>     static_assert(std::is_same_v<decltype(x), int>);
>     assert(x == 2);
> }
> ```
>
> **预期结果**　类型仍为 int，值为 2。
>
> **面试自测**
>
> **auto 推导会随每次赋值更新吗？**
>
> > [!answer]- 展开参考回答
> > 推导只在声明处确定类型，后续赋值按目标类型执行转换。结合程序说明时，显式转换把小数截断，类型断言在编译期完成。
>
> **实战练习**
>
> 把初值换成 1.0，改用 is_same_v 检查 double 并比较最终值。
>
> > [!tip]- 验收思路与错误定位
> > 把声明从 auto x=1 换成 auto x=1.0，同时去掉赋值右侧的显式整数转换。仅改左侧仍会得到 2.0，因为小数已在右侧被截去。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P054 自动类型推导](<../../03_Effective_Modern_C++全42条款精读/EMC-01_条款01-02_模板与auto类型推导三大分支.md#P054>)　从带 const 的初始对象推导 auto 和 auto&，区分复制一个值和保留引用。完整条款留到第 18 课后。

## 合上代码做一次复盘

**面试问题**　什么时候保留 auto，什么时候写出具体类型？

> [!tip]- 回答与理由
> 若初值已经清楚表达目标类型且不希望再发生转换，auto 可以减少重复。若接口需要精确表达单位、宽度或符号，直接写出类型并在边界检查。只把 auto 换成 double 不会自动修复已经发生在右边的整数除法。

**独立练习**　增加一笔下跌记录，把 106 变成 103。要求输出旧值、新值和带符号变化，不能改掉旧值。另做一次会被花括号拒绝的初始化实验。。

> [!success]- 验收与解法
> 旧值应为 106，变化为负三。若输出很大的正数，先检查是否意外引入无符号操作数。若 old 和 cents 同时变化，再确认两者是不是独立变量。将拒绝编译的变体留在另一份草稿里，保持主程序可以运行。

**下一步**　[CPP-03 整数提升与混合符号比较](<CPP-03_隐式转换整数提升与混合符号比较坑.md>)。下一课要解决的问题是如何在计算之前预测表达式的类型，避免负数变成巨大正数。

## 第二遍精读与对照实验

建议读完[CPP-07 用字符串和动态数组保留多笔记录](<../02_复合类型、借用视图与内存生命周期/CPP-07_string与vector实操及无符号size下溢.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

### 3.0 准备实验目录

```bash
mkdir -p ~/cs-lab/cpp02 && cd ~/cs-lab/cpp02
```

---

### 实验 1：值初始化清零 vs 花括号 `{}` 窄化安检

新建 `exp1_init.cpp`（18 行，验证空花括号清零、常量豁免，以及亲自体验花括号如何拦截窄化截断）：

```cpp
// 保存路径: ~/cs-lab/cpp02/exp1_init.cpp
#include <cstdint>   // 提供 std::uint8_t
#include <iostream>  // 提供 std::cout

int main() {
    int count{};                       // 值初始化：栈上局部变量确定清零为 0
    std::uint8_t ok_byte{200};         // 编译期常量 200 <= 255，获得常量豁免通过

    int runtime_val{200};              // 运行期变量，值虽然也是 200
    // std::uint8_t err_byte{runtime_val}; // 取消注释将报错：int -> uint8_t 属于窄化！
    // int truncated{3.99};               // 取消注释将报错：double -> int 丢弃小数！

    std::cout << "count       = " << count << '\n';
    std::cout << "runtime_val = " << runtime_val << '\n';
    std::cout << "ok_byte     = " << static_cast<unsigned>(ok_byte) << '\n';
    return 0;
}
```

#### 步骤 1.1：编译实验 1

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_init.cpp -o exp1_init
```

- `-std=c++20 -Wall -Wextra -Wpedantic`：启用 C++20 与严格标准检查。
- `-o exp1_init`：输出可执行文件 `exp1_init`。

#### 步骤 1.2：运行并观察输出

```bash
./exp1_init
```

预期输出：

```text
count       = 0
runtime_val = 200
ok_byte     = 200
```

#### 步骤 1.3：手动验证窄化拦截

把代码中 `// int truncated{3.99};` 的注释 `//` 删掉，重新运行刚才的编译命令（甚至不加 `-Wall`），你会看到编译器直接以 `error: narrowing conversion of '3.9900000000000002e+0' from 'double' to 'int'` 拒绝编译；而如果你把 `{3.99}` 改成 `= 3.99`，它就会静默截断成 `3`。

---

### 实验 2：跨平台 `long` 缩水、<cstdint> 与 `uint8_t` 字符陷阱

新建 `exp2_cstdint.cpp`（22 行，测试原生 `long` 与 `std::int64_t` 宽度差异、标准类型上下界，以及 `uint8_t` 的直接输出陷阱）：

```cpp
// 保存路径: ~/cs-lab/cpp02/exp2_cstdint.cpp
#include <cstdint>   // 提供 std::int32_t / std::int64_t / std::uint8_t
#include <iostream>  // 提供 std::cout
#include <limits>    // 提供 std::numeric_limits 查询精确极值

int main() {
    std::int64_t world_pop{8'100'000'000LL};  // 单引号分隔千分位，LL 后缀保证 64 位
    std::uint8_t ascii_a{65};                 // 65 正好是 ASCII 字符 'A'

    std::cout << "world_pop      = " << world_pop << '\n';
    std::cout << "int32 max      = " << std::numeric_limits<std::int32_t>::max() << '\n';
    std::cout << "sizeof(long)   = " << sizeof(long) << " bytes\n";
    std::cout << "sizeof(int64)  = " << sizeof(std::int64_t) << " bytes\n";

    // 直接打印 uint8_t 会按 char 处理输出字符 'A'；必须转 unsigned 才按数字打印
    std::cout << "raw uint8_t    = " << ascii_a << '\n';
    std::cout << "cast unsigned  = " << static_cast<unsigned>(ascii_a) << '\n';
    return 0;
}
```

#### 步骤 2.1：编译实验 2

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_cstdint.cpp -o exp2_cstdint
```

#### 步骤 2.2：运行并解读关键输出

```bash
./exp2_cstdint
```

预期输出（以 Windows x64 / MinGW 为例；Linux/macOS 下 `sizeof(long)` 为 `8 bytes`）：

```text
world_pop      = 8100000000
int32 max      = 2147483647
sizeof(long)   = 4 bytes
sizeof(int64)  = 8 bytes
raw uint8_t    = A
cast unsigned  = 65
```

- 注意最后两行：`ascii_a` 存的明明是数字 `65`，直接输出却打印了 `'A'`！这就是因为 `std::uint8_t` 本质上是 `unsigned char` 的别名。

---

### 实验 3：浮点精度上限与 `std::vector` 括号陷阱

新建 `exp3_literals.cpp`（22 行，对比 `double` vs `float` 的有效位数，并验证 `std::vector` 圆括号与花括号的巨大差异）：

```cpp
// 保存路径: ~/cs-lab/cpp02/exp3_literals.cpp
#include <iomanip>   // 提供 std::setprecision 控制输出小数位数
#include <iostream>  // 提供 std::cout
#include <vector>    // 提供 std::vector 动态数组

int main() {
    double pi_d{3.141592653589793};  // 64 位双精度，约 15~17 位有效数字
    float  pi_f{3.14159265f};        // 32 位单精度（带 f 后缀），仅约 6~7 位有效数字

    std::cout << std::setprecision(15);  // 调高打印精度以暴露 float 尾数误差
    std::cout << "double pi = " << pi_d << '\n';
    std::cout << "float  pi = " << pi_f << '\n';

    std::vector<int> v_parens(10, 1);    // 圆括号：构造 10 个值为 1 的元素
    std::vector<int> v_braces{10, 1};    // 花括号：匹配 initializer_list，只有 2 个元素！
    std::cout << "v_parens.size() = " << v_parens.size() << '\n';
    std::cout << "v_braces.size() = " << v_braces.size() << '\n';
    return 0;
}
```

#### 步骤 3.1：编译实验 3

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp3_literals.cpp -o exp3_literals
```

#### 步骤 3.2：运行并解读输出

```bash
./exp3_literals
```

预期输出：

```text
double pi = 3.14159265358979
float  pi = 3.14159274101257
v_parens.size() = 10
v_braces.size() = 2
```

- 从第 8 位开始，`float` 就变成了 `74101257` 的二进制舍入噪声；而 `v_braces{10, 1}` 的大小只有 `2` 而不是 `10`，一旦当作长度为 `10` 去访问 `v_braces[5]` 就会立刻越界。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [x] 我能讲清 LP64 与 LLP64 的差异，并习惯用 `<cstdint>` 定义跨平台整数。
- [x] 我已依次跑通实验 1、2、3，亲手验证过 `int truncated{3.99};` 被花括号拦截、`uint8_t` 字符打印陷阱与 `float` 7 位精度上限。
- [x] 我记住了 `std::vector(n, val)` 用圆括号、浮点判等要用容差，以及十进制数绝不加前导 `0`。

## 规则依据

[C++20 工作草案 N4861 · dcl.init.list](https://github.com/cplusplus/draft/blob/n4861/source/declarations.tex#L5453)　核对要点为列表初始化中窄化转换的限制。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-01_C++20环境搭建与首程序解剖]]
- **下一课**　[[CPP-03_隐式转换整数提升与混合符号比较坑]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CPP-03
title: 隐式转换、整数提升与混合符号比较坑
aliases:
  - CPP-03
  - 隐式转换整数提升与混合符号比较坑
  - 寻常算术转换与cmp_less
module: 02_现代C++从零到工业级实战/01_零基础起步与核心语法
source_books:
  - "LearnCpp.com Ch.10.1-10.6 (Type Conversion)"
  - "C++ Primer (5th Ed) Ch.4.11 Type Conversions"
  - "A Tour of C++ (3rd Ed) Ch.1.4.2 Conversions"
prerequisites:
  - "[[CPP-02_变量类型字面量后缀与花括号防窄化]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - conversion
  - signed-unsigned
  - pitfall
---

# CPP-03　整数提升与混合符号比较

第 3 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-04](<CPP-04_运算符优先级陷阱短路与求值顺序.md>)

**学完要能做到**　在计算之前预测表达式的类型，避免负数变成巨大正数。

**先修**　[CPP-02 一个价格在程序里怎样表示](<CPP-02_变量类型字面量后缀与花括号防窄化.md>)

## 先解决一个问题

你拿到两笔行情，价格都是非负的，计算变化量时却可能出现负数。若把两个价格都存成 unsigned，103 减去 105 并不会得到所期待的有符号负二。有人把接收结果的变量改成 long long，现象依旧。关键要找出结果究竟在什么时候生成。

### 按表达式树从里往外算

在 long long delta = now - old 中，先由减号两边决定减法类型，形成结果后才会转换给 delta。若 now 和 old 都是 unsigned int，减法在该无符号域按模计算。以八位无符号数学模型为例，零的前一位是 255，103−105 落到 254。真实 unsigned int 的模数应由实现位宽决定。若换成两个八位小整数类型，还要先考虑整数提升，不能把这张八位环直接套到每个表达式上。

### 小整数会先变成什么

当 int 能表示某个小整数类型的全部值时，该类型在许多算术表达式中先提升为 int。常见平台上两个 unsigned char 相减就可能得到负的 int。完成提升后，混合符号还需寻找公共类型。若无符号类型的等级不低于有符号类型，后者通常转到相应无符号域；有符号类型等级更高且能容纳对方全部值时则可能保留有符号运算。因此“混合就一定变无符号”同样会误导。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["103u 与 105u"] --> N1["选择运算类型"] --> N2["做减法"] --> N3["把结果交给变量"]
```

| 输入与操作 | 中间值或规则 | 结果 |
| --- | --- | --- |
| 103u减105u | 无符号域回绕 | 很大的无符号数 |
| 先将两个受限价格转为long long | 有符号域做差 | 负二 |
| 整数3除以2 | 商向零截断 | 1 |
| 先把3转为double再除 | 浮点运算 | 1.5 |

### 对照代码读懂每一步

先看无符号运算的位宽。若有 32 个值位，模数为 4294967296，−2 对应 4294967294。改成 long long delta = now - old 仍是先按无符号做减法，再转给目标。static_cast 写在操作数处才会影响运算。这里用小输入，转换前已能证明两边都装得下。cmp_less 的两个参数写在括号里，用逗号隔开。把旧值改成 103 后，输出与末行原来的验收条件应同时更新。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::cmp_less(a, b)` | `<utility>`（C++20） | 按数学大小精确比较任意两标准整数（支持有符号与无符号混比），返回 `bool` | 同族：`cmp_equal`、`cmp_not_equal`、`cmp_greater`、`cmp_less_equal`、`cmp_greater_equal`；**不支持 `char`/`bool`** |
| `std::in_range<R>(t)` | `<utility>`（C++20） | 判断整数值 `t` 能否无损装入目标整数类型 `R`，返回 `bool` | 窄化转换（如 `int`→`uint8_t`）前的安全闸门；同样排除 `char`/`bool` |
| `std::ssize(c)` | `<iterator>`（C++20，也被 `<vector>` 等间接引入） | 返回容器或数组的元素个数，类型为**有符号 `std::ptrdiff_t`** | 专治 `size()` 无符号下溢；倒序循环 `for (auto i = std::ssize(v) - 1; i >= 0; --i)` 对空容器安全跳过 |
| `std::size_t` | `<cstddef>`（C++98） | 无符号大小/下标类型，能表示本平台最大对象字节数 | 与 `int` 混比易把负数变成巨大正数；`std::ptrdiff_t` 是对应有符号差值类型 |
| `std::uint8_t` | `<cstdint>`（C++11） | 8 位无符号整数别名 | 算术运算前若 `int` 能容纳其全部值，会先**整数提升为 `int`**（`200+100=300` 不立即回绕） |
| `std::is_same_v<T, U>` | `<type_traits>`（C++17） | 编译期类型相等判定（配合 `decltype` 和 `static_assert`） | 可在编译阶段铁证 `a + b` 确实提升为了 `int` |
| `std::cout` / `std::boolalpha` | `<iostream>`（C++98） | `std::boolalpha` 让布尔值输出为 `true`/`false` 而非 `1`/`0` | **粘性操纵器**，如需切回数字 `1`/`0` 可用 `std::noboolalpha` |
| `std::vector<int>` | `<vector>`（C++98） | 动态连续数组；`nums[idx]` 下标访问不做越界检查 | 索引前若用有符号 `i` 遍历，需 `static_cast<std::size_t>(i)` 消除 `-Wsign-conversion` 警告 |
| `assert(cond)` | `<cassert>`（C++98，宏） | 未定义 `NDEBUG` 时验证条件为真 | 负数取模 `-7 % 3 == -1`（向零截断，余数与被除数同号）；环形索引需 `(r < 0 ? r + b : r)` |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20（`std::cmp_less`、`std::in_range`、`std::ssize` 均要求 C++20） | C++17 下无法使用这三个函数 |
| `-Wall -Wextra -Wpedantic` | 开启常用、额外及严格 ISO 标准告警 | `-Wall` **不完全包含**符号隐式转换告警 |
| `-Wsign-conversion` | 专门告警有符号↔无符号隐式转换（`-Wsign-compare` 则抓混符号比较） | 工程上建议与 `-Wconversion` 搭配使用，早期拦截回绕漏洞 |
| `-pedantic-errors` | 将违反 ISO 标准的扩展诊断升级为编译错误 | 课堂校验示例常用，比 `-Wpedantic` 更严 |
| `-o <文件名>` / `mkdir -p` / `cd` / `&&` / `./` | 指定输出名 / 递归建目录 / 切目录 / 前成功再执行后 / 执行当前目录程序 | `$` 变量或 `~` 家目录语法按 Bash/MSYS2 书写 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <iostream>
#include <utility>
int main() {
    // 第一种减法故意保留 unsigned 类型，第二种在运算之前转换。
    // 输入已保证在 0 到 1000000 分内。
    unsigned now = 103, old = 105;
    auto wrapped = now - old;
    auto delta = static_cast<long long>(now) - static_cast<long long>(old);
    std::cout << wrapped << " compared with " << delta << '\n';
    // 数学上的大小关系可以独立核对。
    return delta == -2 && std::cmp_less(now, old) ? 0 : 1;
}
```

本机这一次的标准输出如下。

```text
4294967294 compared with -2
```

### 索引与外部输入的契约

容器大小通常用无符号类型表达。外部传来一个 int 下标时，先排除负数，再确认它小于元素数，最后用于访问。C++20 的 std::cmp_less 能在支持的标准整数类型间按数学顺序比较符号不同的值，但它只是比较工具。负一确实小于三，仍不能用作下标。代码中的 static_cast<T>(x) 表示有意转换到类型 T，转换前必须先证明值在目标可表示范围内。本例的价格上限约定为一百万分，两个值都能安全转成 long long。

### 为什么先做减法再转换救不回来

分别打印 now-old 和转换后的结果。只要第一个结果已经回绕，后续扩大表示范围只是在更宽的类型中保存同一个大数。把转换放进减号的一侧或两侧，并用类型覆盖范围证明公共类型正确。对可取整个 uint64_t 范围的输入，简单改成 int64_t 并不能覆盖全部情况。

### 如何预判混合运算的类型

| 提升后的两个类型 | 选择规则 | 示例推演 |
| --- | --- | --- |
| 符号相同 | 转到转换等级较高的一方 | int 与 long 通常在 long 中运算 |
| 无符号等级不低于有符号 | 转成该无符号类型 | −1 与 1u 比较时负数变成大数 |
| 有符号等级更高且能表示无符号全部值 | 转成有符号类型 | 常见 64 位 long long 足以表示 32 位 unsigned |
| 其余混合情况 | 转成有符号一方对应的无符号类型 | 先查类型的表示范围，不凭类型名字长短推断 |

## 用同一条规则解释更多情况

先尝试回答“有符号整数溢出能否也当成绕圈？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P010

把差价分摊到三笔记录，手算 −7 除以 3 和余数。再用商乘除数加余数还原原值。

> [!example]- 整数除法与取模 · Arithmetic Operators
> C++20 · 已编译运行
>
> **机制与边界**
>
> 整数除法向零截断，-7/3 为 -2，余数为 -1。验算商乘除数加余数等于被除数。除零和最小有符号整数除以 -1 都要先处理。
>
> 商向零截断，在结果可表示时余数与被除数同号或为零。环形索引要求非负，模数为正时可以对负余数单独加一次模数。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["-7与3"]
>     N0 --> N1["商-2"]
>     N1 --> N2["余数-1"]
>     N2 --> N3["还原-7"]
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
>     // r 是负余数，只有它为负时才加正模数，避免无条件相加溢出。
>     int a = -7, b = 3;
>     int r = a % b;
>
>     // 预期结果　余数为负一，环形下标为 2
>     assert(a / b * b + r == a && r == -1);
>
>     assert((r < 0 ? r + b : r) == 2);
> }
> ```
>
> **预期结果**　余数为负一，环形下标为 2。
>
> **面试自测**
>
> **负数取模为什么可能得到负下标？**
>
> > [!answer]- 展开参考回答
> > 商向零截断，在结果可表示时余数与被除数同号或为零。结合程序说明时，r 是负余数，只有它为负时才加正模数，避免无条件相加溢出。
>
> **实战练习**
>
> 遍历 -10 到 10，验证规范化下标始终在 0 到 2 之间。
>
> > [!tip]- 验收思路与错误定位
> > 取正模数 m，原始余数严格位于负 m 与正 m 之间。只对负余数加 m 后即可落入半开范围。先检查 m 大于零再进入循环。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P021

用两个窄整数做加法。比较操作数、表达式和目标变量三处的位宽，定位精度真正丢失的位置。

> [!example]- 整数类型与提升 · Data Types
> C++20 · 已编译运行
>
> **机制与边界**
>
> 分清类型、对象和值。sizeof(int) 由实现决定，协议字段应约定宽度、字节序和有效范围。用 numeric_limits 检查本机上界，避免把 long 写死成 64 位。
>
> 若 int 能表示小整数类型的全部值，运算前先提升到 int。最终赋给八位无符号值才按模 256 转换。打印 uint8_t 时还可能命中字符输出重载。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["255"]
>     N0 --> N1["提升到int"]
>     N1 --> N2["加1得256"]
>     N2 --> N3["收窄为0"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <cstdint>
> #include <type_traits>
>
> int main() {
>     // 先保留完整的 int 结果，再显式观察转回八位的结果。
>     std::uint8_t a = 255;
>     auto wide = a + 1;
>
>     // 预期结果　宽结果 256，窄结果 0
>     static_assert(std::is_same_v<decltype(wide), int>);
>
>     assert(wide == 256 && static_cast<std::uint8_t>(wide) == 0);
> }
> ```
>
> **预期结果**　宽结果 256，窄结果 0。
>
> **面试自测**
>
> **为什么字节相加没有立即回绕？**
>
> > [!answer]- 展开参考回答
> > 若 int 能表示小整数类型的全部值，运算前先提升到 int。结合程序说明时，先保留完整的 int 结果，再显式观察转回八位的结果。
>
> **实战练习**
>
> 换成 250 加 10，检查宽结果 260 和窄结果 4。
>
> > [!tip]- 验收思路与错误定位
> > 将 uint8_t 直接送给 cout 可能输出控制字符。先转换为 unsigned 再打印，值应为 4。若宽结果也是 4，检查是否过早把中间变量声明为字节类型。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

## 合上代码做一次复盘

**面试问题**　有符号整数溢出能否也当成绕圈？

> [!tip]- 回答与理由
> 不能把它作为可移植的计算规则。有符号溢出会产生未定义行为。即使本机某次观察到了回绕，优化器仍可能基于它不发生来化简表达式。要在运算前验证余量。注意整数除零和最小有符号整数除以负一也需要单独处理。

**独立练习**　写一个价格变动程序，价格限定在零到一百万分。覆盖上涨、持平、下跌和两个端点。加入成交均价计算，数量为零时输出缺值标记。。

> [!success]- 验收与解法
> 先验证范围，再提升两个价格进行减法。端点最大差的绝对值为一百万。均价必须在除法前决定使用哪种类型。若要保留整数分，明确余数如何处理；若要显示小数，先转浮点再除。程序只要执行了除零，事后判断便已经太迟。

**下一步**　[CPP-04 表达式分组、短路与状态位](<CPP-04_运算符优先级陷阱短路与求值顺序.md>)。下一课要解决的问题是如何判断哪些操作一定会执行，哪些必须先阻止。

## 第二遍精读与对照实验

建议读完[CPP-07 用字符串和动态数组保留多笔记录](<../02_复合类型、借用视图与内存生命周期/CPP-07_string与vector实操及无符号size下溢.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

### 3.0 准备实验目录

```bash
mkdir -p ~/cs-lab/cpp03 && cd ~/cs-lab/cpp03
```

---

### 实验 1：验证整数提升（`uint8_t + uint8_t` $\rightarrow$ `int`）与整除陷阱

新建 `exp1_promo.cpp`（20 行，用编译期类型断言 `static_assert` 证明窄整数相加不会溢出，并验证整数除法规则）：

```cpp
// 保存路径: ~/cs-lab/cpp03/exp1_promo.cpp
#include <cstdint>      // 提供 std::uint8_t
#include <iostream>     // 提供 std::cout
#include <type_traits>  // 提供 std::is_same_v 在编译期检验推导类型

int main() {
    std::uint8_t a{200};
    std::uint8_t b{100};

    // 运算前 a 和 b 都会被“整数提升”为 int，再相加得到 300
    auto sum = a + b;
    static_assert(std::is_same_v<decltype(sum), int>, "sum must be int!");

    std::cout << "uint8_t(200) + uint8_t(100) = " << sum << '\n';
    // 两个 int 相除先按整数截断丢掉小数，左值类型是 double 也救不回
    double wrong_div = 5 / 2;
    // 只要把任意一个操作数显式升级为 double，另一个就会自动按寻常算术转换升级
    double right_div = static_cast<double>(5) / 2;

    std::cout << "5 / 2                     = " << wrong_div << '\n';
    std::cout << "static_cast<double>(5)/2  = " << right_div << '\n';
    return 0;
}
```

#### 步骤 1.1：编译实验 1

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_promo.cpp -o exp1_promo
```

- `static_assert` 在编译期就会检查 `decltype(sum)` 是否严格等于 `int`；只要编译通过，就证明整数提升真实发生了。

#### 步骤 1.2：运行并解读输出

```bash
./exp1_promo
```

预期输出：

```text
uint8_t(200) + uint8_t(100) = 300
5 / 2                     = 2
static_cast<double>(5)/2  = 2.5
```

---

### 实验 2：直击 `-5 < size_t(10)` 反转陷阱，并用 `std::cmp_less` 修复

新建 `exp2_sign_cmp.cpp`（20 行，对比混合符号裸比较的数值畸变与 C++20 `std::cmp_less` 的精确行为）：

```cpp
// 保存路径: ~/cs-lab/cpp03/exp2_sign_cmp.cpp
#include <cstddef>   // 提供 std::size_t
#include <iostream>  // 提供 std::cout 与 std::boolalpha
#include <utility>   // 提供 C++20 std::cmp_less

int main() {
    int neg{-5};
    std::size_t len{10};

    // boolalpha 让布尔值输出为 true / false，而不是 1 / 0
    std::cout << std::boolalpha;
    std::cout << "neg as size_t         = " << static_cast<std::size_t>(neg) << '\n';
    std::cout << "Unsafe  (neg < len)   = " << (neg < len) << '\n';
    std::cout << "C++20 cmp_less        = " << std::cmp_less(neg, len) << '\n';
    return 0;
}
```

#### 步骤 2.1：开启完整符号转换告警编译（观察编译器如何抓出隐患）

```bash
g++ -std=c++20 -Wall -Wextra -Wsign-conversion exp2_sign_cmp.cpp -o exp2_sign_cmp
```

- `-Wsign-conversion`：专门对“有符号和无符号隐式互相转换”发出警告（`-Wall` 默认不完全包含它，工程上强烈建议加上）。

预期编译警告（注意第 13 行触发告警，而第 14 行的 `std::cmp_less` 零警告）：

```text
warning: comparison of integer expressions of different signedness: 'int' and 'std::size_t' [-Wsign-compare]
```

#### 步骤 2.2：运行并解读输出

```bash
./exp2_sign_cmp
```

预期输出（64 位平台）：

```text
neg as size_t         = 18446744073709551611
Unsafe  (neg < len)   = false
C++20 cmp_less        = true
```

- 明明 `-5 < 10`，裸写 `(neg < len)` 却输出 `false`，因为 `-5` 已经被静默解释成了 $2^{64}-5$；换成 `std::cmp_less(neg, len)` 后，不仅结果数学精确，也彻底消除了编译告警。

---

### 实验 3：用 `std::in_range` 守住窄化闸门，并用 `std::ssize` 安全倒序遍历

新建 `exp3_in_range.cpp`（22 行，测试 C++20 范围检查与有符号长度遍历）：

```cpp
// 保存路径: ~/cs-lab/cpp03/exp3_in_range.cpp
#include <cstdint>   // 提供 std::uint8_t
#include <iostream>  // 提供 std::cout 与 std::boolalpha
#include <iterator>  // 提供 C++20 std::ssize
#include <utility>   // 提供 C++20 std::in_range
#include <vector>    // 提供 std::vector

int main() {
    std::cout << std::boolalpha;
    std::cout << "in_range<uint8_t>(300) = " << std::in_range<std::uint8_t>(300) << '\n';
    std::cout << "in_range<uint8_t>(-1)  = " << std::in_range<std::uint8_t>(-1) << '\n';
    std::cout << "in_range<uint8_t>(200) = " << std::in_range<std::uint8_t>(200) << '\n';

    std::vector<int> nums{10, 20, 30};
    std::cout << "Reverse print: ";
    // std::ssize 返回有符号 ptrdiff_t，i 减到 -1 时正常结束循环，不会回绕！
    for (auto i = std::ssize(nums) - 1; i >= 0; --i) {
        std::cout << nums[static_cast<std::size_t>(i)] << ' ';
    }
    std::cout << '\n';
    return 0;
}
```

#### 步骤 3.1：编译实验 3

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic -Wsign-conversion exp3_in_range.cpp -o exp3_in_range
```

#### 步骤 3.2：运行并解读输出

```bash
./exp3_in_range
```

预期输出：

```text
in_range<uint8_t>(300) = false
in_range<uint8_t>(-1)  = false
in_range<uint8_t>(200) = true
Reverse print: 30 20 10
```

- 把 `nums` 改成空容器 `{}` 再跑一次，你会发现 `std::ssize(nums) - 1` 等于 `-1`，`i >= 0` 直接不满足并安全跳过循环，绝不会发生越界崩溃。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 我能从补码位级解释为什么 `-1 < 1u` 为 `false`，并分清整数提升与寻常算术转换两步流程。
- [ ] 我已依次跑通实验 1、2、3，熟练掌握 `std::cmp_less`、`std::in_range`、`std::ssize` 与 `static_cast`。
- [ ] 我已养成开启 `-Wsign-conversion -Wconversion`、宽乘前先升位宽、倒序循环不用 `size_t` 的习惯。

## 规则依据

[C++20 工作草案 N4861 · expr.arith.conv](https://github.com/cplusplus/draft/blob/n4861/source/expressions.tex#L1076)　核对要点为通常算术转换中的整数提升与公共类型选择。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-02_变量类型字面量后缀与花括号防窄化]]
- **下一课**　[[CPP-04_运算符优先级陷阱短路与求值顺序]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

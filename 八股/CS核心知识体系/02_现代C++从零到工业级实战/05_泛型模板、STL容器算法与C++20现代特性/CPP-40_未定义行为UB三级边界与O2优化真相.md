---
id: CPP-40
title: 未定义行为（UB）三级边界与 -O2 优化真相
aliases:
  - CPP-40
  - 未定义行为
  - UB
  - 严格别名规则
  - Strict Aliasing
  - Sanitizer
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "ISO/IEC 14882:2020 (C++20) [intro.defs], [basic.lval], [expr]"
  - "LLVM Blog: What Every C Programmer Should Know About Undefined Behavior (Chris Lattner)"
  - "Effective Modern C++ & CppCoreGuidelines"
prerequisites:
  - "[[CPP-03_隐式转换整数提升与混合符号比较坑]]"
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-23_四种显式类型转换与RTTI边界]]"
  - "[[CPP-24_new_delete_placement_new与malloc区别]]"
  - "[[CPP-35_STL三大容器内存布局与迭代器失效全表]]"
  - "[[CPP-38_C++20_Ranges惰性视图投影与dangling]]"
  - "[[CPP-39_chrono双时钟体系与std_filesystem]]"
status: todo
estimated_minutes: 45
tags:
  - cpp
  - undefined-behavior
  - ub
  - compiler-optimization
  - strict-aliasing
  - sanitizer
---

# CPP-40　给程序的每一次访问和计算写出依据

第 40 站 / 40　[课程地图](<../README.md>) · [结课实践](<../行情回放实践.md>)

**学完要能做到**　区分三种行为边界，先证明加法、访问与对象寿命合法再执行。

**先修**　[CPP-03 整数提升与混合符号比较](<../01_零基础起步与核心语法/CPP-03_隐式转换整数提升与混合符号比较坑.md>) · [CPP-11 地址还在，对象还在吗](<../02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>) · [CPP-23 把四种强制转换看成四个需要证明的问题](<../03_RAII、面向对象与多态底层机制/CPP-23_四种显式类型转换与RTTI边界.md>) · [CPP-24 存储分配和对象构造分开看](<../04_智能指针与现代内存模型/CPP-24_new_delete_placement_new与malloc区别.md>) · [CPP-35 选择容器之后，哪些位置还能用](<CPP-35_STL三大容器内存布局与迭代器失效全表.md>) · [CPP-38 跟着一个元素走过惰性流水线](<CPP-38_C++20_Ranges惰性视图投影与dangling.md>) · [CPP-39 给回放记录时间并定位输入文件](<CPP-39_chrono双时钟体系与std_filesystem.md>)

## 先解决一个问题

一个检查溢出的函数先算 sum=a+b，再判断 sum 是否比 a 小。在调试构建里似乎奏效，换一个优化级别却失灵。先问在做比较之前，程序是否已经违反了语言规则。如果第一步就没有保证，后面再多检查也无法补救。

### 三个不同的问题

实现定义的行为要求实现记录它选择了什么，例如普通 char 的符号性。未指定行为有若干允许的可能，通常不要求逐次记录选择，例如两个彼此独立的函数实参谁先求值。未定义行为则没有标准规定的结果，例如对 int 做超出可表示范围的加法。语法错误、运行时抛出异常、返回业务错误也都要分别诊断。编译成功无法证明程序在所有输入下都满足运行前提。

### 用不等式把判断移到计算前

设 int 上下界为 L 和 H。若 b 为正，a+b 不超过 H 等价于 a 不超过 H−b，后者在范围内可算。若 b 为负，下界变成 a 至少为 L−b，此时减法也能表示。专门分支保证只计算当前安全的那一边。b 等于零无需限制。不要先求 −b，因为 b 可能恰好是最小值，取负本身就可能超出上界。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["读取符号"] --> N1["构造安全门槛"] --> N2["拒绝越界"] --> N3["保存可表示结果"]
```

| 输入 | 先检查的条件 | 决定 |
| --- | --- | --- |
| H与1 | H大于H减1 | 拒绝 |
| H与0 | 两个分支都跳过 | 返回H |
| L与负1 | L小于L加1 | 拒绝 |
| 0与L | 0不小于L减L | 返回L |

### 对照代码读懂每一步

检查四个断言时先遮住函数最后一行。只用输入和上下界判断会走哪条分支。若门槛本身有溢出，后面的保护已经失效。把同一方法带回第 8 课的三个档位求和，按顺序做两次受检加法，并明确中间结果越界时即拒绝，即使数学上的最终和能够表示。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 安全边界与消毒接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::numeric_limits<T>::max()` / `::min()` | `<limits>`（C++98） | 编译期/运行期查询数值类型上下界（如 32 位 `int` 为 `2147483647` 与 `-2147483648`）。 | 避免先计算 `a + b` 或 `-b`（`b == INT_MIN` 时 `-b` 本身溢出 UB！）；按 `b` 符号移项到合法域内比较。 |
| `std::optional<T>` / `std::nullopt` | `<optional>`（**C++17**） | 表达受检算术“合法结果或溢出拒绝”，替代不安全的返回值回绕。 | 调用方须先判有值再读取 `*res`。 |
| `std::bit_cast<To>(from)` | `<bit>`（**C++20**） | 支持 `constexpr` 的按位转换，要求两类型同尺寸且可平凡复制，无严格别名 UB。 | **C++17 无 `<bit>`**，须改用 `std::memcpy`；不解决跨机器字节序问题。 |
| `std::span<const T, 1>` / `std::as_bytes(s)` | `<span>`（**C++20**） | 将连续对象视图合法转为只读 `std::span<const std::byte>` 原始字节视图，用于观察本机端序。 | **C++17 无 `<span>`**，可用 `reinterpret_cast<const std::byte*>(&obj)` 配 `sizeof(obj)`。 |
| `std::byte` / `std::to_integer<unsigned int>(b)` | `<cstddef>`（**C++17**） | 原始字节类型；`std::to_integer` 显式转为无符号整数以便按十六进制打印（避免被当成字符输出）。 | 标准特许通过 `std::byte*`/`unsigned char*`/`char*` 合法访问对象字节表示。 |
| `std::int32_t` / `std::uint32_t` / `UINT32_MAX` | `<cstdint>`（C++11） | 精确 32 位有符号/无符号整数与上限常量；无符号按 `2^N` 取模回绕是良定义的（但业务余额仍须防下溢）。 | **C++20 规定有符号整数采用补码**，故 `int32_t(1) << 31` 合法得 `-2147483648`；但左移 ≥ 32 位仍属 UB。 |
| `std::setw(2)` / `std::setfill('0')` / `std::hex` / `std::dec` / `std::boolalpha` / `std::cout` / `assert` | `<iomanip>` / `<iostream>` / `<cassert>` | 字节两字符补零十六进制格式、十进制切回、布尔字面量输出与运行期断言。 | `setw` 仅对下一项生效，`hex`/`setfill` 持续生效。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准（`std::bit_cast`、`std::span`/`std::as_bytes` 及补码移位语义 **必需**）。 | 在 C++17 下 `1 << 31` 仍可能是未定义行为。 |
| `-O0` vs `-O2` | `-O0` 关闭优化（补码行为常掩盖 UB）；`-O2` 开启死代码消除、别名分析与常量折叠（会假设 UB 永不发生并直接化简/删除错误检查）。 | 不要把“关闭优化下测试通过”当成代码无 UB 的证据。 |
| `-g -fsanitize=undefined` | `-g` 保留文件名与行号；`-fsanitize=undefined` 启用 **UBSan** 运行期插桩，现场捕获有符号溢出、越界移位等 UB 并打印源码行列号。 | 仅覆盖本次运行走过的路径；零报错不等于数学上的全输入域安全证明。 |
| `-fsanitize=address,undefined` | 逗号分隔同时启用 **ASan**（越界/UAF）与 **UBSan**（未定义行为）。 | 测试/CI 构建强烈推荐常开；生产基准压测时须关闭消毒器。 |
| `-Wall -Wextra -pedantic-errors` / `-o <file>` | 开启全面告警、将非标准扩展升级为编译错误、指定输出可执行文件名。 | `mkdir -p` / `&&` / `cd` / `./` 用于创建并切入实验目录后直接执行程序（PowerShell 5.1 须改用 `;`）。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <limits>
#include <optional>
std::optional<int> add(int a, int b) {
    using Bound = std::numeric_limits<int>;
    // 先按符号选择安全的门槛表达式。
    if (b > 0 && a > Bound::max() - b)
        return std::nullopt;
    if (b < 0 && a < Bound::min() - b)
        return std::nullopt;
    return a + b;
}
int main() {
    // 两侧越界都应拒绝，两个刚好落在边界的值都应接收。
    constexpr int h = std::numeric_limits<int>::max(),
                  l = std::numeric_limits<int>::min();
    assert(!add(h, 1) && !add(l, -1));
    assert(add(h, 0) == h && add(0, l) == l);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 再给一次解引用做同样的证明

从一条记录取字段前，先找出哪个对象负责存储，再确认构造已经完成、寿命尚未结束、下标有效、对齐正确且允许用该类型访问。把字节地址强制转换成结构体指针无法同时证明这些条件。对外部数据应先核实可用字节数，再按约定的宽度和字节序解码，最后检查业务范围。涉及并发写入还要有同步依据。

### 优化后出错时怎样缩小范围

固定编译器版本、选项和最小输入，先删除无关日志，保留第一个违反约定的操作。用断言检查索引与状态，用可用平台的地址或未定义行为检测器辅助定位。比较优化前后是找线索的一步。检测工具只覆盖本次执行经过且能够检测的路径，零报告不能代替边界证明。

### 把本课用在回放程序里

在提交前完成算术检查，并把边界输入加入回归测试。 [查看分步任务与验收样本](<../行情回放实践.md>)

### 怎样给一段可疑程序分类

| 代码现象 | 规则性质 | 下一步 |
| --- | --- | --- |
| 普通 char 的符号性 | 实现定义 | 查看实现约定，或直接指定 signed 或 unsigned |
| 独立参数谁先准备 | 顺序未指定 | 拆开写出需要的顺序 |
| 有符号加法超范围 | 未定义行为 | 在求值前检查 |
| vector 的 at 越界 | 按接口抛出 out_of_range | 在可恢复位置处理 |
| 整数除数为零 | 未定义行为 | 先验证除数，另查最小值除以负一 |

## 用同一条规则解释更多情况

先尝试回答“无符号数会回绕，可以直接用来保存余额吗？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P060

让编译器看到常量边界，再比较不同优化级别。只在合法输入域上推导优化保持的语义。

> [!example]- 溢出与优化假设 · Undefined Behavior (UB)
> C++20 · 已编译运行
>
> **机制与边界**
>
> 有符号溢出后再比较是否变小无法可靠检测溢出。对正增量 b，先检查 a 是否大于 max-b 再加。测试刚好到上界和越过上界。
>
> 编译器可假设定义良好的执行不会发生有符号溢出并据此简化条件。先在可表示范围内计算界限，再决定是否求和，避免让错误本身成为检查的前提。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["最大值减一"]
>     N0 --> N1["判断余量"]
>     N1 --> N2["可加1"]
>     N2 --> N3["拒绝再加"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <limits>
> #include <optional>
>
> // 编译器可假设定义良好的执行不会发生有符号溢出并据此简化条件。
> std::optional<int> inc(int x) {
>     if (x == std::numeric_limits<int>::max())
>         return {};
>     return x + 1;
> }
>
> int main() {
>     // 最大值处直接返回空结果，因此不会先计算溢出的表达式。
>     int m = std::numeric_limits<int>::max();
>
>     // 预期结果　加到上界成功，再加返回空
>     assert(inc(m - 1) == m && !inc(m));
> }
> ```
>
> **预期结果**　加到上界成功，再加返回空。
>
> **面试自测**
>
> **为什么不能先加再判断有符号溢出？**
>
> > [!answer]- 展开参考回答
> > 编译器可假设定义良好的执行不会发生有符号溢出并据此简化条件。结合程序说明时，最大值处直接返回空结果，因此不会先计算溢出的表达式。
>
> **实战练习**
>
> 扩展为任意有符号增量，负增量先与 min-b 比较，覆盖最小值再减一。
>
> > [!tip]- 验收思路与错误定位
> > 负增量 b 的下界检查写成 a 小于 min-b。若先计算 -b，当 b 为最小整数时这一步本身就可能溢出。覆盖 b 为最小值且 a 为零的边界。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

## 合上代码做一次复盘

**面试问题**　无符号数会回绕，可以直接用来保存余额吗？

> [!tip]- 回答与理由
> 无符号运算按模进行仍可能违反业务规则。余额 2 扣 3 应在扣款前拒绝。还要考虑小整数在表达式里会先提升，真正执行运算的类型可能与存储类型不同。

**独立练习**　把检查改成安全减法，特别测试 b 等于最小值。

> [!success]- 验收与解法
> 若 b 大于零且 a 小于 L+b 则拒绝，若 b 小于零且 a 大于 H+b 则拒绝。其余情况才算 a−b。测试 L−1、H−负1、L−L 和 0−L，前两项及末项拒绝，第三项为零。

**综合验收**　[独立完成行情回放并核对失败样本](<../行情回放实践.md>)。

## 第二遍精读与对照实验

建议读完本课再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

> [!warning] 反例隔离
> 第一个实验含有符号溢出反例。先做静态推演，勿把反例放进正常程序。

下面把知识点拆成 **3 个独立短实验**，每个实验代码不超过 25 行，跑一个理解一个。

### 准备环境：创建实验目录

这一步干什么：在用户主目录下创建一个专门放本课实验代码的工作目录并进入。

```bash
mkdir -p ~/cs-lab/cpp40 && cd ~/cs-lab/cpp40
```

- `mkdir -p`：创建目录，`-p` 表示如果父目录 `~/cs-lab` 不存在就一并递归创建，目录已存在也不报错。
- `&&`：逻辑与连接符，只有前一条命令执行成功（退出码为 0），才执行后面的命令。
- `cd ~/cs-lab/cpp40`：切换当前终端工作路径到新建目录。

---

### 实验 1：对比 `-O0`、`-O2` 与 UBSan 抓获有符号溢出

将下面代码保存为 `exp1_overflow.cpp`。它包含三个函数：带 UB 的天真检测、移项安全检测、以及良定义的无符号回绕检测。

```cpp
// 文件名: exp1_overflow.cpp
#include <cstdint>
#include <iostream>
#include <limits>

// ❌ 触发 UB：先计算有符号加法 a + b，溢出后再判断是否回绕
bool naive_overflow(int a, int b) {
    int sum = a + b;
    return sum < a; // -O2 下假设有符号不溢出，一般可化简为 b < 0，已知 b 为 1 时才可进一步折叠
}

// ✅ 安全做法：用减法移项在合法值域内拦截，绝不触碰溢出 UB
bool safe_add(int a, int b, int& out) noexcept {
    if (b > 0 && a > std::numeric_limits<int>::max() - b) return false;
    if (b < 0 && a < std::numeric_limits<int>::min() - b) return false;
    out = a + b;
    return true;
}

// ✅ 良定义：无符号整数按 2^N 取模回绕，-O2 绝不能删掉
bool unsigned_wrap(std::uint32_t x) noexcept {
    return (x + 1u) < x;
}

int main() {
    int max_i = std::numeric_limits<int>::max();
    int res = 0;
    std::cout << std::boolalpha;
    std::cout << "naive_overflow(INT_MAX, 1) = " << naive_overflow(max_i, 1) << "\n";
    std::cout << "safe_add(INT_MAX, 1)       = " << safe_add(max_i, 1, res) << "\n";
    std::cout << "unsigned_wrap(UINT32_MAX)  = " << unsigned_wrap(UINT32_MAX) << "\n";
    return 0;
}
```

#### 步骤 1：用 `-O0` 编译运行（无优化假象）
这一步干什么：观察关闭优化时，CPU 补码回绕如何掩盖 UB。

```bash
g++ -std=c++20 -O0 exp1_overflow.cpp -o exp1_o0 && ./exp1_o0
```
- `g++`：GNU C++ 编译器；`-std=c++20`：启用 C++20 标准；`-O0`：关闭优化（逐句翻译）。
- `-o exp1_o0 && ./exp1_o0`：生成可执行文件 `exp1_o0`，编译成功后立即运行。

**预期输出**：
```text
naive_overflow(INT_MAX, 1) = true
safe_add(INT_MAX, 1)       = false
unsigned_wrap(UINT32_MAX)  = true
```
`-O0` 下 `naive_overflow` 返回 `true`，制造出“溢出检测生效”的假象。

#### 步骤 2：开启 `-O2` 编译运行（防线蒸发）
这一步干什么：见证生产级优化如何把 `naive_overflow` 的检测直接删掉。

```bash
g++ -std=c++20 -O2 exp1_overflow.cpp -o exp1_o2 && ./exp1_o2
```
- `-O2`：开启二级生产环境优化（死代码消除、别名分析、循环展开等）。

**预期输出**：
```text
naive_overflow(INT_MAX, 1) = false
safe_add(INT_MAX, 1)       = false
unsigned_wrap(UINT32_MAX)  = true
```
第 1 行反转为 `false`：`-O2` 认定有符号加法绝不溢出，在能看到 b 为正的调用点可将 `sum < a` 折叠成 `false`。一般情形中，若加法没有溢出，该比较等价于 b < 0。这组输出只是可能的观察结果；第 3 行无符号回绕依然输出 `true`。

#### 步骤 3：开启 UBSan 现场抓获元凶
这一步干什么：在测试期插入校验桩，精准打印 UB 发生的文件与行号。

```bash
g++ -std=c++20 -O2 -g -fsanitize=undefined exp1_overflow.cpp -o exp1_ubsan && ./exp1_ubsan
```
- `-g`：生成文件名和行号调试符号；`-fsanitize=undefined`：启用 UBSan 运行期 UB 检测。

**预期输出与关键字段解读**：
```text
exp1_overflow.cpp:8:15: runtime error: signed integer overflow: 2147483647 + 1 cannot be represented in type 'int'
```
重点看三个字段：`exp1_overflow.cpp:8:15`（第 8 行第 15 列）、`signed integer overflow`（UB 类型）、`2147483647 + 1`（触发时的真实数值）。

---

### 实验 2：用 `std::bit_cast` 与 `std::as_bytes` 合法查看位模式

将下面代码保存为 `exp2_bit_cast.cpp`。它演示如何在不触发严格别名 UB 的前提下，在编译期提取浮点数比特位，并在运行期安全观察底层字节序。

```cpp
// 文件名: exp2_bit_cast.cpp
#include <bit>
#include <cstddef>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <span>

// 1. C++20 std::bit_cast：支持 constexpr，且 使用对象表示转换，仍须满足类型与值表示前提
constexpr std::uint32_t float_to_bits(float f) noexcept {
    return std::bit_cast<std::uint32_t>(f);
}

// 2. 合法字节观察：标准特许 std::byte* 作为任意对象的通用字节视图
template <typename T>
void dump_bytes(const T& obj) {
    auto bytes = std::as_bytes(std::span<const T, 1>(&obj, 1));
    std::cout << "Bytes (Implementation-Defined):";
    for (std::byte b : bytes) {
        std::cout << " " << std::hex << std::setw(2) << std::setfill('0')
                  << std::to_integer<unsigned int>(b);
    }
    std::cout << std::dec << "\n";
}

int main() {
    constexpr std::uint32_t bits = float_to_bits(1.0f);
    constexpr float restored = std::bit_cast<float>(bits);
    std::cout << "1.0f bits = 0x" << std::hex << bits << std::dec
              << ", restored = " << restored << "\n";

    std::uint32_t probe = 0x12345678u;
    dump_bytes(probe);
    return 0;
}
```

#### 步骤 1：开启全量告警与双 Sanitizer 编译运行

这一步干什么：用生产优化 + 双检测器验证 `std::bit_cast` 与 `std::as_bytes` 零告警、零 UB 通过。

```bash
g++ -std=c++20 -O2 -Wall -Wextra -fsanitize=address,undefined exp2_bit_cast.cpp -o exp2 && ./exp2
```

- `-Wall -Wextra`：开启常规与额外编译期告警（如未用变量、有符号/无符号混比）。
- `-fsanitize=address,undefined`：同时开启 ASan（内存越界/UAF 检测）与 UBSan（未定义行为检测），多个检测器用逗号隔开。

**预期输出与关键字段解读**：
```text
1.0f bits = 0x3f800000, restored = 1
Bytes (Implementation-Defined): 78 56 34 12
```
- `0x3f800000`：正是 IEEE-754 单精度浮点数 `1.0f` 的标准位模式，且整个提取与还原是在**编译期（`constexpr`）**完成的。
- `78 56 34 12`：低字节 `78` 排在最前面，直观验证了 x86-64 平台“小端序”这一**实现定义行为**。

---

### 实验 3：验证 C++20 补码左移边界

将下面代码保存为 `exp3_shift.cpp`，观察 C++20 下 `1 << 31` 的确定性行为，并尝试触发一次越界移位拦截。

```cpp
// 文件名: exp3_shift.cpp
#include <cstdint>
#include <iostream>

int main() {
    // C++20 正式规定有符号整数采用补码，1 << 31 变为良定义，不再触发 UBSan
    std::int32_t sign_bit = static_cast<std::int32_t>(1) << 31;
    std::cout << "C++20 (1 << 31) = " << sign_bit << "\n";

    // 若想亲眼看 UBSan 拦截越界移位，把下面 31 改成 32 重新编译运行
    int shift_amount = 31;
    std::int32_t val = static_cast<std::int32_t>(1) << shift_amount;
    std::cout << "shift result    = " << val << "\n";
    return 0;
}
```

#### 步骤 1：编译并运行 C++20 移位实验

这一步干什么：确认在 C++20 + UBSan 下左移 31 位完全合法，然后测试改成 32 位的报错效果。

```bash
g++ -std=c++20 -O2 -g -fsanitize=undefined exp3_shift.cpp -o exp3 && ./exp3
```

**预期输出**：
```text
C++20 (1 << 31) = -2147483648
shift result    = -2147483648
```
如果你把第 11 行的 `31` 改成 `32`（超出 32 位 `int` 位宽）并重新执行上面这条命令，在对应平台启用移位检查时可能报告：`runtime error: shift exponent 32 is too large for 32-bit type 'int32_t'`。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能清晰区分 UB、Unspecified、Implementation-Defined 三级边界并各举出 2 个工程实例
- [ ] 能从优化器 TBAA 与后向死代码消除原理讲清为什么 `x + 1 < x` 和解引用后判空在 `-O2` 下会被直接蒸发
- [ ] 已在本地分步运行完 `exp1_overflow.cpp`、`exp2_bit_cast.cpp` 和 `exp3_shift.cpp`，亲眼见过 `-O2` 删代码与 UBSan 报错现场

## 规则依据

[C++20 工作草案 N4861 · expr.pre](https://github.com/cplusplus/draft/blob/n4861/source/expressions.tex#L16)　核对要点为表达式结果超出类型可表示范围时的一般规则。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-39_chrono双时钟体系与std_filesystem]]
- **下一课**：[[EMC-01_条款01-02_模板与auto类型推导三大分支]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

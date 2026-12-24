---
id: CPP-34
title: constexpr、consteval 与 constinit 体系
aliases:
  - CPP-34
  - constexpr
  - consteval
  - constinit
  - 编译期求值
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++20 - The Complete Guide Ch.11"
  - "Effective Modern C++ Item 15"
  - "ISO/IEC 14882:2020 (C++20) [dcl.constexpr], [dcl.constinit], [expr.const]"
prerequisites:
  - "[[CPP-16_class封装类不变量初始化列表与explicit]]"
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
  - "[[CPP-32_变参模板折叠表达式与if_constexpr]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - cpp20
  - constexpr
  - consteval
  - constinit
  - compile-time
---

# CPP-34　区分编译时计算与静态初始化

第 34 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-35](<CPP-35_STL三大容器内存布局与迭代器失效全表.md>)

**学完要能做到**　分别用 constexpr、consteval、constinit 描述三类约束。

**先修**　[CPP-16 让一笔订单只能处于允许的状态](<../03_RAII、面向对象与多态底层机制/CPP-16_class封装类不变量初始化列表与explicit.md>) · [CPP-30 让类型和长度成为编译期参数](<CPP-30_类模板特化偏特化与非类型模板参数.md>) · [CPP-32 用参数包一次处理多种字段](<CPP-32_变参模板折叠表达式与if_constexpr.md>)

## 先解决一个问题

协议每条行情固定占用十二字节。某些批次数量在配置头中写死，另一些数量要等文件读进来才知道。我们希望同一个计算函数能用于两种情况，还想让写错的协议常量在构建时就被发现。另有一个启动计数器需要静态初始化，运行时仍然要递增。这实际上是三个不同的问题。

### constexpr 函数何时真的要求常量结果

constexpr 放在函数声明上，表示在满足条件时可以用于常量表达式。若调用结果拿来确定数组长度或参加 static_assert，这个调用必须满足常量表达式的限制。若参数来自运行时输入，该函数也可以像普通函数一样执行。编译器出于优化把普通计算提前折叠与语言明确要求编译时可用是两件事。constexpr 变量本身则需要合适的常量初始化，不能在后面更新其值。

### consteval 把错误挡在何处

声明立即函数后，普通调用点上的立即调用必须在编译期间得到合规结果。示例把协议宽度固定为十二，非法值会走到 throw，使相应调用不再能作为所需常量表达式。要观察失败，把常量参数换成十三并单独编译。若用户运行时才能输入协议号，仍需写运行时校验入口。不能依靠立即函数替你检查尚未存在的数据。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["确认协议宽度"] --> N1["计算固定批次"] --> N2["启动后增加批次"] --> N3["再计算"]
```

| 声明或调用 | 什么时候必须满足要求 | 能否在运行期改变 |
| --- | --- | --- |
| constexpr 变量 width | 初始化时 | 不能给它重新赋值 |
| constexpr 函数 bytes | 用于常量表达式时 | 也可处理运行期参数 |
| consteval 协议检查 | 普通立即调用时 | 不能直接接收未知输入 |
| constinit 计数器 | 静态初始化阶段 | 非只读时仍可递增 |

### 对照代码读懂每一步

protocol(12) 在这里必须得到常量结果。传 13 会走到 throw，无法形成所需的常量表达式。bytes 可在编译期也可在运行期使用，constinit 不会让 batches 成为只读常量。上线前还得保证条数不超过 size_t 最大值除以 12，否则无符号乘法会回绕。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 编译期求值接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `<version>` / `__cpp_lib_span` | `<version>`（**C++20**） | 轻量级库特性测试宏头文件，用于在编译期探测标准库是否实际实现了某特性（如 `std::span`）。 | **语言模式（`__cplusplus`）与库实现可能不同步**；C++17 无 `<version>` 头文件。 |
| `std::span<T>` / `.size()` | `<span>`（**C++20**） | 非拥有连续内存视图（见 `CPP-13`）；本课 P086 用它演示特性宏探测后的实际调用验证。 | **C++17 无 `<span>`**，退回 C++17 需提供回退分支且避免无条件 `#include <span>`。 |
| `std::is_constant_evaluated()` | `<type_traits>`（**C++20**） | 若当前调用处于常量求值语境返回 `true`，否则 `false`；用于同一 `constexpr` 函数在编译期/运行期走不同实现。 | **必须配合普通 `if`**：写成 `if constexpr (std::is_constant_evaluated())` 永远为 `true`，会直接裁掉运行期分支（C++23 提供 `if consteval` 更清晰）。 |
| `std::vector<T>`（编译期短暂分配） | `<vector>`（C++98；**`constexpr` 化 C++20**） | **C++20 起**允许在 `consteval`/`constexpr` 函数内创建并扩容 `std::vector`，但分配必须在离开常量求值前释放（Transient Allocation）。 | 编译期算完的质数须转存进 `std::array<T, Count>` 等持久对象才能带到运行期。 |
| `std::array<T, N>` | `<array>`（C++11；`constexpr` 完善 C++17/20） | 定长连续数组，保存编译期生成的常量查表数据（如 `kPrimes`），可直接落入 `.rodata`。 | `constexpr` 修饰变量隐含 `const`，不可再赋值。 |
| `std::uint32_t` / `std::size_t` / `std::string::c_str()` / `std::cout` / `assert` | `<cstdint>` / `<cstddef>` / `<string>` / `<iostream>` / `<cassert>` | 32 位无符号哈希值（FNV-1a）、字节大小、获取 C 风格 `const char*` 指针、输出与断言。 | `constexpr`/`consteval` 乘法同样要防业务溢出（无符号回绕在常量表达式里合法，却可能算出错误缓冲区大小）。 |
| `constexpr` / `consteval` / `constinit` | 核心语法（C++11 / **C++20** / **C++20**） | `constexpr`：可用于常量求值（变量隐含 `const`）；`consteval`（**C++20**）：立即函数，普通调用必须在编译期算出结果；`constinit`（**C++20**）：强制静态/线程存储期变量静态初始化，**不隐含 `const`**。 | **C++17 没有 `consteval` 与 `constinit`**；`constinit` 可修饰 `thread_local` 消除首次访问的动态初始化检查分支，但不自动提供多线程同步。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | **本课必需**：启用 `consteval`、`constinit`、编译期 `std::vector`、`std::is_constant_evaluated()`、`<span>` 与 `<version>`。 | 按 P086 切回 `-std=c++17` 时，上述 C++20 特性均不可用，需分别处理语法与库探测回退。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` / `-o <file>` | 二级优化、全面警告、严格报错非标准扩展、指定输出文件名。 | `consteval` 传入运行期变量（如 `route.c_str()`）会立刻编译失败，不会退化为运行期调用。 |
| `mkdir -p` / `cd` / `./` / `.\demo.exe` | 递归创建目录、进入目录、从当前目录执行二进制文件。 | 静态断言 `static_assert` 在编译期完成核对，无运行时成本。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <cstddef>
consteval std::size_t protocol(int n) {
    if (n != 12)
        throw "bad width";
    return 12;
}
constexpr auto width = protocol(12);
constexpr std::size_t bytes(std::size_t n) {
    return width * n;
}
constinit int batches = 0; // 保证初始化要求，不限制后续修改。
int main() {
    // 静态断言在翻译时检查，普通断言检查启动后的可写状态。
    static_assert(bytes(3) == 36);
    ++batches;
    assert(batches == 1 && bytes(batches) == 12);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### constinit 为什么没有让计数器变成常量

具有静态或线程存储期的变量可能涉及动态初始化。若不同翻译单元的初始化彼此依赖，读取时机就需要认真安排。constinit 让需要动态初始化的相应声明得到诊断，从而把限制前移。它没有自动赋予 const，也不会让多个线程对同一个普通变量的并发加一变安全。若需要只读与同步，要分别设计。

### 普通 const 能拿来当模板参数吗

取决于具体类型与初始化表达式等条件。由运行时输入初始化的 const 只表示建立后不能经这条路径赋值，并不说明编译器预先知道值。一些由常量表达式初始化的整型 const 却可以用在需要整型常量表达式的地方。不要仅凭名字是否带 const 下结论。

### 哪一个保证写在哪儿

| 关键字 | 常见使用位置 | 不要据此推断 |
| --- | --- | --- |
| constexpr | 变量或可参与常量求值的函数 | 每次函数调用都在编译期执行 |
| consteval | 立即函数 | 所有传入的普通运行时数据都能使用 |
| constinit | 静态或线程存储期变量 | 变量在后续一定不可写 |
| const | 限制修改 | 初始值一定是常量表达式 |

## 用同一条规则解释更多情况

先尝试回答“为什么编译期也要检查溢出？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P086

将语言版本宏与库功能宏分开记录。确认选了语言模式以后仍然要检查目标头文件和功能。

> [!example]- 语言与库版本探测 · Standards
> C++20 · 已编译运行
>
> **机制与边界**
>
> 语言模式、标准库实现和平台接口分别检查。记录 __cplusplus 和所需库特性宏，再编译最小调用。仅能包含头文件不足以证明功能可链接。
>
> 语言和标准库可以独立演进。语言模式允许某种语法并不保证配套库提供每项设施。使用功能头及其特性宏确认声明后还要链接最小示例。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["标准模式"]
>     N0 --> N1["编译器语法宏"]
>     N1 --> N2["库特性宏"]
>     N2 --> N3["实际调用"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <span>
> #include <version>
>
> // 语言和标准库可以独立演进。
> #ifndef __cpp_lib_span
> #error Missing_span_support
> #endif
>
> int main() {
>     // 先检查库特性宏，再实际调用 span，覆盖接口可用性。
>     int a[]{1, 2};
>     std::span<int> s(a);
>
>     // 预期结果　视图包含两个整数
>     assert(s.size() == 2);
> }
> ```
>
> **预期结果**　视图包含两个整数。
>
> **面试自测**
>
> **为什么只看 __cplusplus 不够？**
>
> > [!answer]- 展开参考回答
> > 语言和标准库可以独立演进。结合程序说明时，先检查库特性宏，再实际调用 span，覆盖接口可用性。
>
> **实战练习**
>
> 切换 C++17 并去掉 span 相关代码，记录宏与可用功能的变化。
>
> > [!tip]- 验收思路与错误定位
> > 把标准模式退回 C++17，观察首个错误来自缺少特性宏还是 span 声明。回退分支需避免无条件包含目标环境不存在的头，必要时先探测头文件可用性。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P100 特性探测与回退](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-01_编译链接四阶段与nm_objdump符号透视.md#P100>)　为没有目标库功能的构建准备回退路径。两条分支都跑同一份输入，比较可见结果。

## 合上代码做一次复盘

**面试问题**　为什么编译期也要检查溢出？

> [!tip]- 回答与理由
> 常量表达式对很多本会产生未定义行为的操作有约束，但无符号回绕本身可以是有定义的，业务上却可能得到错误缓冲区长度。处理一般数量时，在乘法前验证 count 不超过可表示上限除以 width，并先确保 width 非零。

**独立练习**　把计算扩展为固定头八字节加上记录数乘十二。先写静态测试覆盖零条和三条，再增加运行时输入的上界检查。。

> [!success]- 验收与解法
> 三个记录应得到 44。先确认上限至少为八，再判断记录数是否超过 (max-8)/12。错误案例单独保存在草稿，记录编译期拒绝与运行期返回失败分别出现在哪一层。

**下一步**　[CPP-35 选择容器之后，哪些位置还能用](<CPP-35_STL三大容器内存布局与迭代器失效全表.md>)。下一课要解决的问题是如何围绕追加、查找和删除选择容器，写出不会跳项的过滤循环。

## 第二遍精读与对照实验

建议读完[CPP-39 给回放记录时间并定位输入文件](<CPP-39_chrono双时钟体系与std_filesystem.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面通过 **3 个 20~28 行的独立小实验**，逐一验证 `constinit`、`consteval` 与编译期 `std::vector` / 双栖分流的行为边界。

### 环境准备：创建实验目录

**步骤 1：创建本课工作目录**

```bash
mkdir -p ~/cs-lab/cpp-34
```

- `mkdir`：创建目录。
- `-p`：父目录不存在时自动递归创建，目录已存在时不报错。

**步骤 2：进入工作目录**

```bash
cd ~/cs-lab/cpp-34
```

- `cd`：切换当前目录到 `~/cs-lab/cpp-34`。

---

### 实验 1：`constinit` 的静态初始化与运行期可变性

本实验验证 `constinit` 修饰全局变量与 `thread_local` 变量时，既要求编译期算好初值，又允许运行期修改。

**步骤 1：编写 `exp1_constinit.cpp`**

```cpp
#include <iostream>

constexpr int calc_initial(int base) {
    return base * 10 + 5;
}

// 编译期直接算好为 55 写入 ELF .data 段（无 SIOF），且运行期可修改
constinit int g_quota = calc_initial(5);

// 同样支持 thread_local，消除线程首次访问时的隐式初始化检查分支
constinit thread_local int tls_req_counter = 100;

int main() {
    std::cout << "g_quota (boot initial) = " << g_quota << "\n";
    g_quota += 100; // 若误用 constexpr，此行会直接编译报错
    tls_req_counter += 5;
    std::cout << "g_quota (modified)     = " << g_quota
              << ", tls_req_counter = " << tls_req_counter << "\n";
    return 0;
}
```

**步骤 2：编译实验 1**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_constinit.cpp -o exp1_constinit
```

- `-std=c++20`：`constinit` 和 `consteval` 均为 C++20 新增关键字。
- `-O2`：开启二级编译优化。
- `-Wall -Wextra`：启用标准及额外编译器警告。
- `-o exp1_constinit`：指定输出的可执行文件名为 `exp1_constinit`。

**步骤 3：运行实验 1 并解读输出**

```bash
./exp1_constinit
```

**预期输出与关键字段解读**：

```text
g_quota (boot initial) = 55
g_quota (modified)     = 155, tls_req_counter = 105
```

- `55`：程序刚启动进入 `main()` 时，`g_quota` 已在编译期写死为 `55`。
- `155` 与 `105`：证明 `constinit` 不会隐含 `const`，全局变量和线程局部变量均可在运行期安全修改。

---

### 实验 2：`consteval` 编译期路由哈希与零运行时符号

本实验演示 `consteval` 如何强制字面量路由在编译期算出 FNV-1a 哈希充当 `switch` 标签，并拒绝运行期变量误传入。

**步骤 1：编写 `exp2_consteval.cpp`**

```cpp
#include <cstdint>
#include <iostream>
#include <string>

// consteval：强制每次调用在编译期折叠为 uint32_t 立即数
consteval std::uint32_t fnv1a_32(const char* s) {
    std::uint32_t h = 2166136261u;
    while (*s) {
        h ^= static_cast<unsigned char>(*s++);
        h *= 16777619u;
    }
    return h;
}

// 运行期版本：供 switch 匹配动态收到的请求字符串
constexpr std::uint32_t runtime_fnv1a_32(const char* s) noexcept {
    std::uint32_t h = 2166136261u;
    while (*s) {
        h ^= static_cast<unsigned char>(*s++);
        h *= 16777619u;
    }
    return h;
}

int main() {
    std::string route = "GET /health";
    switch (runtime_fnv1a_32(route.c_str())) {
        case fnv1a_32("GET /health"):
            std::cout << "Matched [GET /health], hash=" << fnv1a_32("GET /health") << "\n";
            break;
        case fnv1a_32("POST /order"):
            std::cout << "Matched [POST /order]\n";
            break;
        default:
            std::cout << "404 Not Found\n";
            break;
    }
    return 0;
}
```

**步骤 2：编译实验 2**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_consteval.cpp -o exp2_consteval
```

**步骤 3：运行实验 2 并解读输出**

```bash
./exp2_consteval
```

**预期输出与关键字段解读**：

```text
Matched [GET /health], hash=3592023309
```

- `3592023309`：该哈希值在编译阶段就已经替换成整数立即数嵌进指令中，运行期无需任何字符串逐字节比较（`strcmp`）。

> [!tip] 改一行小实验
> 把 `std::cout` 里打印用的 `fnv1a_32("GET /health")` 改成 `fnv1a_32(route.c_str())`，重新编译会立刻报错：`call to consteval function ... is not a constant expression`，验证 `consteval` 对运行期参数的零容忍拦截。

---

### 实验 3：编译期 `std::vector` 算质数表与双栖分流探针

本实验同时演示 C++20 编译期短暂动态分配（用 `std::vector` 算前 5 个质数并转存进 `std::array`）以及 `std::is_constant_evaluated()` 的两路分流。

**步骤 1：编写 `exp3_sandbox.cpp`**

```cpp
#include <array>
#include <cstddef>
#include <iostream>
#include <type_traits>
#include <vector>

template <std::size_t Count>
consteval std::array<int, Count> make_first_primes() {
    std::vector<int> primes; // 在编译期沙盒内动态扩容，离开函数前自动析构释放
    for (int cand = 2; primes.size() < Count; ++cand) {
        bool ok = true;
        for (int p : primes) {
            if (p * p > cand) break;
            if (cand % p == 0) { ok = false; break; }
        }
        if (ok) primes.push_back(cand);
    }
    std::array<int, Count> out{};
    for (std::size_t i = 0; i < Count; ++i) out[i] = primes[i];
    return out;
}

constexpr int dual_path(int x) noexcept {
    // 必须写普通 if！编译期求值走 +1 路，运行期调用走 +2 路
    if (std::is_constant_evaluated()) return x * 10 + 1;
    return x * 10 + 2;
}

int main() {
    constexpr auto kPrimes = make_first_primes<5>();
    for (int p : kPrimes) std::cout << p << " ";
    std::cout << "\n";

    constexpr int ct_res = dual_path(5);
    int runtime_x = 5;
    int rt_res = dual_path(runtime_x);
    std::cout << "compile-time=" << ct_res << ", runtime=" << rt_res << "\n";
    return 0;
}
```

**步骤 2：编译实验 3**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_sandbox.cpp -o exp3_sandbox
```

**步骤 3：运行实验 3 并解读输出**

```bash
./exp3_sandbox
```

**预期输出与关键字段解读**：

```text
2 3 5 7 11 
compile-time=51, runtime=52
```

- `2 3 5 7 11`：编译期用 `std::vector` 算完质数并释放内存，仅把结果保存在 `.rodata` 的固定 `std::array` 中。
- `compile-time=51, runtime=52`：同一份 `dual_path` 代码在编译期和运行期自动走了不同分支。

> [!tip] 改一行小实验
> 把 `if (std::is_constant_evaluated())` 改成 `if constexpr (std::is_constant_evaluated())` 后重跑，会发现 `runtime` 也变成了 `51`——因为运行期分支已经被编译器永远裁剪掉了！

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能清晰说出 `constexpr`、`consteval`、`constinit` 的求值时机与 `const` 隐含性差异，并解释 `constinit` 如何借 ELF `.data` 段消灭 SIOF。
- [ ] 已独立编译运行 `exp1_constinit.cpp`、`exp2_consteval.cpp` 与 `exp3_sandbox.cpp`，并完成 `if constexpr (std::is_constant_evaluated())` 的错改验证。
- [ ] 彻底理解 C++20 Transient Allocation 红线：编译期 `new` 必须在编译期 `delete`，持久静态数据转存 `std::array` / `std::string_view`。

## 规则依据

[C++20 工作草案 N4861 · dcl.constinit](https://github.com/cplusplus/draft/blob/n4861/source/declarations.tex#L1013)　核对要点为静态或线程存储期变量的初始化要求。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-33_C++20_Concepts与requires编译期约束]]
- **下一课**　[[CPP-35_STL三大容器内存布局与迭代器失效全表]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

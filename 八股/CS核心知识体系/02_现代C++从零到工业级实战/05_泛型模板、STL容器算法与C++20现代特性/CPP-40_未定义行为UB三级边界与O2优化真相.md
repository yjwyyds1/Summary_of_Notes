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
  - "[[CPP-34_constexpr_consteval与constinit体系]]"
  - "[[CPP-35_STL三大容器内存布局与迭代器失效全表]]"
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

# CPP-40：未定义行为（UB）三级边界与 -O2 优化真相

> [!abstract] 🧭 本课定位
> 学完本课后，你能精准区分标准行为的三级边界、看懂 `-O2` 为何会“删掉你的防御代码”，并用 `std::bit_cast` 与 ASan/UBSan 在开发期把隐蔽 UB 全部拦死。
> - **上一课**：[[CPP-39_chrono双时钟体系与std_filesystem]] ｜ **下一课**：[[CON-07_六大内存序与Happens-Before同步图解]]
> - **跨学科联动**：[[CSAPP-03_x86-64寄存器寻址与Godbolt汇编对照]] · [[CPP-34_constexpr_consteval与constinit体系]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

很多初学者以为“未定义行为（Undefined Behavior, UB）”是 C++ 标准偷懒没写完规范。恰恰相反，**UB 是你和编译器之间签下的一份“性能换安全契约”**。

如果 C++ 强制要求每次数组访问都做越界检查、每次指针解引用都判空、每次整数加法都处理溢出，那么程序在每条指令前都要插入大量判断分支，性能会大幅退化，甚至直接丧失跟汇编竞争的能力。

因此标准把责任划给了程序员：你向编译器保证绝不越界、绝不空指针解引用、绝不触发有符号溢出；作为回报，编译器假定“合法程序绝不会走进 UB 分支”，从而放开手脚做激进优化。

一旦代码不小心违背契约、触犯 UB，开启 `-O2` 后的优化器就会顺着逻辑反向推理，制造出三个令人毛骨悚然的“诡异现象”：

- **判空防线凭空消失**：你在第 1 行读取 `*ptr`，第 2 行才写 `if (!ptr) return;`。`-O2` 会认为“既然前面已经解引用了 `ptr`，那它绝不可能是空指针”，于是整块删掉后面的判空代码。
- **溢出检查直接蒸发**：用 `if (x + 1 < x)` 检测 `int` 溢出时，在 `-O0` 下还能靠补码回绕侥幸生效；开 `-O2` 后优化器判定“有符号整数不可能溢出”，直接把它优化成恒假 `false`。
- **改了内存却读出旧值**：用 `*(uint32_t*)&f` 改写一个 `float` 的位模式，优化器认为 `float*` 和 `uint32_t*` 绝不可能指向同一块内存，直接从寄存器返回改写前的旧值。

> [!summary] ⚡ 核心结论
> 1. **标准三级边界**：**实现定义**（平台决定且必须写入文档） > **未指定**（合法结果任选，无需写文档） > **未定义 UB**（标准放弃约束，编译器可删代码或做反向优化）。
> 2. **有符号溢出 vs 无符号溢出**：有符号整数溢出是 **UB**；无符号整数溢出是良定义的**模 $2^N$ 回绕**，绝对不会被 `-O2` 删掉。
> 3. **严格别名规则（Strict Aliasing）**：禁止用不兼容类型的指针读写同一内存（`char*`、`unsigned char*`、`std::byte*` 除外）；跨类型位重解释必须用 **C++20 `std::bit_cast`** 或 `std::memcpy`。
> 4. **CI 必开防线**：不要靠肉眼排查 UB，开发和测试环境必须默认挂载 `-fsanitize=address,undefined`（ASan + UBSan）。

---

## 二、核心原理分步讲透

### 2.1 C++ 标准行为的三级边界（别把平台差异当成 UB）

C++ 代码在不同平台或不同编译选项下表现不同，并不全都是 UB。标准将“未唯一固定”的行为严格划分为三个等级，危险程度逐级飙升：

1. **实现定义行为（Implementation-Defined）**：程序**完全合法**。具体结果由硬件架构、操作系统或编译器选定，并且**必须在官方文档中明确写出来**，同一平台下结果稳定可预期。
2. **未指定行为（Unspecified）**：程序**仍然合法**。标准允许有多个合法结果，编译器**不必写进文档**，甚至每次编译都可以挑不同的顺序，只要结果落在合法集合内即可。
3. **未定义行为（Undefined Behavior, UB）**：程序**本身非法**。C++ 标准直接撤销对程序的一切保证——可能正常运行、可能立刻崩溃、可能删掉你的检查分支，甚至在不同优化等级下给出截然相反的结果。

| 行为类别 | 程序是否合法 | 编译器/文档要求 | 工程典型实例 |
| :--- | :--- | :--- | :--- |
| **实现定义** | 合法 | 平台决定，**必须写进文档** | `sizeof(long)`（Linux 8B vs Win64 4B）、大小端字节序、`char` 是否有符号 |
| **未指定** | 合法 | 多选一，**无需文档说明** | 函数实参求值顺序 `f(g(), h())`、相同字符串字面量是否合并地址 |
| **未定义 (UB)** | **非法** | **无任何约束**（删分支/错算/崩溃） | 数组越界、空指针解引用、有符号溢出、数据竞争、违反严格别名规则 |

### 2.2 `-O2` 优化器如何利用 UB“删掉你的防御代码”

为什么同一段代码在 Debug（`-O0`）下运行正常，一上 Release（`-O2`）就突然崩掉或跳过防线？根源在于优化器的**控制流反推（Dead Code Elimination）**。

```mermaid
flowchart TD
    A["源码: 先读取 *ptr，后执行 if (!ptr) return"] --> B["编译期静态数据流分析 (-O2)"]
    B --> C["第 1 步解引用了 *ptr: 若 ptr 为空即触发 UB"]
    C --> D["优化器反推: 合法执行流中 ptr 必然非空"]
    D --> E["死代码消除: 直接删掉后面的 if (!ptr) 检查"]
    E --> F["运行期传入 nullptr: 防御失效直接段错误"]
```

具体推演分为三步：

1. **`-O0` 只是“老实翻译官”**：不开优化时，编译器逐行把 C++ 代码直译成机器指令。碰巧 x86 CPU 的整数加法默认按补码回绕，于是 `INT_MAX + 1` 变成了 `INT_MIN`，让你误以为代码没问题。
2. **`-O2` 是“逻辑推理大师”**：编译器把所有变量与内存访问放进抽象机模型。只要发现某条路径会经过解引用 `*ptr`，优化器就会在后续控制流图（CFG）里打上一个全局事实标签：`ptr != nullptr`。
3. **顺手消除“不可能成立”的分支**：紧接着看到 `if (!ptr)` 时，优化器对比已知事实 `ptr != nullptr`，判定这个 `if` 条件恒为 `false`，直接整块删除。

同样的逻辑也解释了**为什么有符号整数溢出被定为 UB**：编译器假设循环变量 `int i` 绝不会溢出，就能放心地把 32 位 `i` 晋升成 64 位寄存器参与 SIMD 向量化寻址，或者把 `i + 1 > i` 直接化简成常量 `true`，省去大量溢出判断指令。

### 2.3 严格别名规则（Strict Aliasing）与 `std::bit_cast` 正解

在高频循环里，每次往内存写一个值，如果编译器都担心“刚才那次写入会不会顺带改掉了另一个指针指向的变量”，它就不得不每次都重新从内存读数，完全无法把热变量缓存在 CPU 寄存器里。

为了消除这种顾虑，C++ 引入了**严格别名规则（Strict Aliasing / TBAA）**：编译器假定**两个互不兼容类型的指针，绝对不会指向同一块内存**。

- **违规写法**：你拿着 `float*` 和 `uint32_t*` 指向同一个变量 `f`。当你通过 `uint32_t*` 改写它的比特位后，优化器认为 `float` 不可能被 `uint32_t*` 改掉，于是后续直接从寄存器里返回旧的 `float` 值。
- **标准豁免的字节窗口**：只有 `char*`、`unsigned char*` 和 C++17 引入的 `std::byte*` 被标准特许可以合法别名任何对象的底层字节（用于序列化、内存拷贝、观察字节序）。
- **C++20 零开销正解**：使用 `std::bit_cast<To>(from)`（C++17 及以前使用 `std::memcpy`）。它向编译器明确表达“按比特复制”，在汇编层面往往只生成一条寄存器传送指令（如 `movd eax, xmm0`），既 0 开销又 100% 合法，甚至支持 `constexpr`。

```mermaid
flowchart LR
    subgraph Bad["反例: 违反 Strict Aliasing (UB)"]
        direction LR
        B1["float f = 1.0f"] --> B2["uint32_t* p = reinterpret_cast&lt;uint32_t*&gt;(&amp;f)"]
        B2 --> B3["*p = 0x40000000"]
        B3 --> B4["TBAA 认定类型不重叠: 仍返回寄存器旧值 1.0f"]
    end
    subgraph Good["正解: C++20 std::bit_cast (0开销且合法)"]
        direction LR
        G1["float f (xmm0 寄存器)"] -->|"单条寄存器指令 movd eax, xmm0"| G2["uint32_t bits (eax 寄存器)"]
    end
```

### 2.4 高频暗桩 UB 与 C++20 新边界速查表

| 暗桩类型 | 触发示例 | C++20 最新边界与工程规避 |
| :--- | :--- | :--- |
| **有符号溢出 / 除零** | `INT_MAX + 1`、`INT_MIN / -1` | 均属 UB；运算前用减法移项判界，或改用无符号数 |
| **越界移位** | `1 << 32`（32 位 `int`） | **C++20 起 `1 << 31` 正式良定义**（补码），但 `>= 位宽` 或负数仍 UB |
| **非 `void` 漏 `return`** | 分支结束未写 `return` | 控制流走到右花括号即 UB（C++ 比 C 更严），必须加 `-Werror=return-type` |
| **悬空视图 / 引用** | `std::string_view sv = s1 + s2;` | 临时 `string` 在分号处析构，`sv` 指针悬空；只对持久对象建视图 |
| **非平凡类 `memset`** | 对含 `std::string` 的类 `memset(this, 0, ...)` | 破坏内部指针与虚表指针 `vptr`，必须改用成员默认初始化 |
| **未排序读写冲突** | `foo(i++, i++)` | C++17 起 `v[i] = i++` 良定义，但函数多实参之间仍无求值顺序保证 |

> [!note]- 🔎 进阶拓展：汇编实证、时间旅行优化与 Sanitizer 插桩原理
> - **汇编实证（有符号 vs 无符号溢出）**：
>   - `bool check_signed(int x) { return (x + 1) < x; }` 在 `-O2` 下直接编译为 `xor eax, eax; ret`（恒返回 `false`）。
>   - `bool check_unsigned(unsigned x) { return (x + 1) < x; }` 在 `-O2` 下编译为 `cmp edi, -1; sete al; ret`（老实比较是否等于 `UINT_MAX`）。
> - **时间旅行优化（Time-Travel Optimization）**：如果在控制流图里，进入某条 `if` 分支后**必然**走向无条件 UB，优化器可以把这个“不可能发生”的约束倒推回 UB 发生之前，连带把该分支早期的合法打印或逻辑一起删掉。
> - **ASan 与 UBSan 底层机制**：
>   - **ASan**：在虚拟地址空间划分 1:8 的影子内存（Shadow Memory），在变量四周填充红区（Redzone），并在每次内存读写前插桩检查该地址是否被投毒（越界或已释放）。
>   - **UBSan**：编译期直接在算术、移位、除零、空指针解引用前插入轻量校验桩（例如检查 x86 的 `OF` 溢出标志位），几乎没有额外内存开销。

---

## 三、动手实践：分步拆解与可运行实验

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
    return sum < a; // -O2 下假设有符号不溢出，直接被优化为 return false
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
第 1 行反转为 `false`：`-O2` 认定有符号加法绝不溢出，直接将 `sum < a` 折叠成 `false`；第 3 行无符号回绕依然输出 `true`。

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

// 1. C++20 std::bit_cast：支持 constexpr，且 100% 免疫严格别名 UB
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
如果你把第 11 行的 `31` 改成 `32`（超出 32 位 `int` 位宽）并重新执行上面这条命令，UBSan 会立即报错：`runtime error: shift exponent 32 is too large for 32-bit type 'int32_t'`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：先解引用再判空（`-O2` 删掉防线）

```cpp
// ❌ 错误写法：解引用发生在判空之前
int read_tag_bad(const Packet* pkt) {
    int tag = pkt->tag;  // 优化器据此认定 pkt 绝不为空
    if (!pkt) return -1; // -O2 直接把这行整块删除
    return tag;
}

// ✅ 正确写法：先判空，确认合法后再解引用
int read_tag_good(const Packet* pkt) {
    if (!pkt) return -1;
    return pkt->tag;
}
```

**踩坑原因**：解引用发生在前时，优化器按“合法程序不触发空指针 UB”反向推导出 `!pkt` 恒假，从而在生成机器码阶段把判空分支彻底删除。

### 4.2 踩坑 2：用 `reinterpret_cast` 或 `union` 做类型双关

```cpp
// ❌ 错误写法：违反 Strict Aliasing UB（读取 union 非活跃成员在 C++ 同样是 UB）
std::uint32_t encode_float_bad(float f) {
    return *reinterpret_cast<const std::uint32_t*>(&f);
}

// ✅ 正确写法：C++20 使用 std::bit_cast（C++17 用 std::memcpy）
std::uint32_t encode_float_good(float f) {
    return std::bit_cast<std::uint32_t>(f);
}
```

**踩坑原因**：`reinterpret_cast` 会误导 TBAA 别名分析跳过写后重读；而在 C++（不同于 C99）中，写入 `union` 的一个成员再读取另一个成员也属于未定义行为。

### 4.3 踩坑 3：对非平凡类直接 `memset` 清零

```cpp
struct Session {
    std::string user_id;
    int fd = -1;
    virtual ~Session() = default;
};

// ❌ 错误写法：把 std::string 内部指针和虚表指针 vptr 全部抹成 0
void reset_bad(Session* s) {
    std::memset(s, 0, sizeof(Session));
}

// ✅ 正确写法：利用成员默认初始化或重新赋值
void reset_good(Session* s) {
    *s = Session{};
}
```

**踩坑原因**：`memset` 只适合平凡可复制（Trivially Copyable）类型；对带有虚函数或 `std::string` 的类强行按字节置零，会直接摧毁虚表指针与堆内存管理指针。

---

## 五、自测与面试追问

1. **三类行为区分**：请简述未定义行为（UB）、未指定行为、实现定义行为的区别，并各举两个例子。
2. **`-O2` 暴露 Bug 真相**：为什么很多代码在 `-O0` 下运行正常，一开 `-O2` 就出现判空失效或溢出检查被删？
3. **工程防线设计**：在大型 C++ 工程中，如何系统性地在编译期与测试期拦截 UB？

> [!tip]- 💡 点击查看解析
> 1. **三级边界对比**：
>    - **实现定义**：程序合法，平台决定具体结果且**必须写入文档**（如 `sizeof(long)`、字节序、`char` 是否有符号）。
>    - **未指定**：程序合法，多个合法结果任选且**无需文档说明**（如普通函数实参 `f(g(), h())` 的求值顺序、相同字面量地址是否合并）。
>    - **未定义（UB）**：程序非法，标准撤销所有约束，编译器可删代码或触发时间旅行优化（如有符号溢出、空指针解引用、违反严格别名规则）。
> 2. **`-O2` 暴露 UB 的根因**：`-O0` 基本逐句直译指令，许多 UB 恰好落在 x86 硬件默认行为上（如补码回绕）而侥幸蒙混；开启 `-O2` 后，优化器依据 C++ 抽象机规则执行 TBAA 别名分析与控制流反推，直接把触犯契约的分支改写或删掉。
> 3. **工程四层防线**：
>    - **编译期**：开启 `-Wall -Wextra -Werror=return-type` 与静态分析 `clang-tidy`。
>    - **测试/CI 期**：默认挂载 ASan（越界/UAF）、UBSan（溢出/移位/对齐）、TSan（数据竞争）。
>    - **编码规范**：用 `std::span` / `.at()` 替代裸指针偏移，用 `std::bit_cast` / `memcpy` 替代强转。
>    - **安全兜底**：核心安全或历史遗留模块可按需加 `-fwrapv` 与 `-fno-strict-aliasing`。

---

## 六、本课通关打卡

- [ ] 能清晰区分 UB、Unspecified、Implementation-Defined 三级边界并各举出 2 个工程实例
- [ ] 能从优化器 TBAA 与后向死代码消除原理讲清为什么 `x + 1 < x` 和解引用后判空在 `-O2` 下会被直接蒸发
- [ ] 已在本地分步运行完 `exp1_overflow.cpp`、`exp2_bit_cast.cpp` 和 `exp3_shift.cpp`，亲眼见过 `-O2` 删代码与 UBSan 报错现场

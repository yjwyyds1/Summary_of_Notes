---
id: CSAPP-03
title: x86-64 寄存器、寻址模式与 Godbolt 汇编对照
aliases:
  - CSAPP-03
  - x86-64汇编
  - 寻址模式与Godbolt
module: 04_深入理解计算机系统/01_核心原理篇
source_books:
  - "《深入理解计算机系统》(CS:APP 3rd Ed.) 第3章 §3.1-§3.6"
  - "Intel 64 and IA-32 Architectures Software Developer's Manual Vol. 1 & 2"
prerequisites:
  - "[[CSAPP-01_整数补码位运算与溢出边界]]"
  - "[[CSAPP-02_IEEE754浮点数与大小端字节序]]"
status: todo
estimated_minutes: 50
tags:
  - csapp
  - x86-64
  - assembly
  - godbolt
  - cmov
---

# CSAPP-03：x86-64 寄存器、寻址模式与 Godbolt 汇编对照

> [!abstract] 🧭 本课定位
> 学完本课，你能看懂 Godbolt 与 `objdump` 输出的 x86-64 汇编，分清 `mov` 与 `lea` 的本质区别，理解写 32 位寄存器为何自动清零高 32 位，并掌握 `cmov` 消除分支预测惩罚的原理。
> - **上一课**：[[CSAPP-02_IEEE754浮点数与大小端字节序]] ｜ **下一课**：[[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]]
> - **跨学科联动**：[[LAB-02_Bomb_Lab汇编逆向拆弹实战]] · [[CSAPP-05_CPU五级流水线分支预测与SIMD]] · [[CPP-21_虚函数表vtable与vptr内存布局]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

CPU 算一次加法只要 0.3 ns，去主存拿一次数据却要等 80 ns（慢 250 多倍），而猜错一次 `if` 分支又要白白冲掉十几级流水线。

- **寄存器 = CPU 手边的高速草稿纸**：x86-64 提供 16 个 64 位通用寄存器。函数的前 6 个参数和局部变量尽量留在寄存器里算，能避免读写慢速内存。
- **`lea` 复合寻址 = 免费的三合一算术器**：原本为计算数组地址设计的 `Imm(rb, ri, s)` 指令，1 个周期就能算出 `基址 + 下标 * 步长 + 偏移`，且不碰内存也不改标志位；编译器最爱用它免费算 `3*x`、`5*x`，躲开高延迟的乘法指令 `imul`。
- **`cmov` 条件传送 = 用“算两条选一个”代替“猜错重来”**：遇到 50/50 完全随机的数据，分支预测器一半会猜错；`cmov` 把两路都算出来再按条件挑一个覆盖，直接消除流水线清空惩罚。

> [!summary] ⚡ 核心结论
> 1. **System V 寄存器分工**：`%rax` 存返回值，`%rsp` 指栈顶，`%rdi, %rsi, %rdx, %rcx, %r8, %r9` 依次传前 6 个整型 指针参数。
> 2. **万能寻址公式**：`Imm(rb, ri, s)` 算出有效地址 `Imm + R[rb] + R[ri] * s`（$s \in \{1,2,4,8\}$）；`mov` 会按地址**读写内存**，`lea` **只算数值不访存**。
> 3. **32 位写操作自动清零高 32 位**：向 `%eax` 写入会自动清空 `%rax` 高 32 位以斩断假依赖，因此清零 64 位寄存器永远用 2 字节的 `xorl %eax, %eax`。
> 4. **AT&T 减法与比较方向**：`cmpq %rsi, %rdi` 计算的是 **`%rdi - %rsi`**（后减前），只更新条件码标志位（`CF/ZF/SF/OF`）。

---

## 二、核心原理分步讲透

### 2.1 寄存器分工与“写 32 位清零高 32 位”的硬件铁律

```mermaid
flowchart TD
    subgraph RAX["64-bit 寄存器 %rax (Bit 63..0)"]
        direction TB
        H32["Bit 63..32: 高 32 位 (写 %eax 时硬件自动清零!)"]
        subgraph EAX["32-bit %eax (Bit 31..0)"]
            direction TB
            M16["Bit 31..16: 高 16 位"]
            subgraph AX["16-bit %ax (Bit 15..0) — 写 %ax/%al 保留高位"]
                direction TB
                AH["Bit 15..8: %ah"]
                AL["Bit 7..0: %al"]
                AH ~~~ AL
            end
            M16 ~~~ AX
        end
        H32 ~~~ EAX
    end
```

| 寄存器名（64/32 位） | System V AMD64 ABI 角色 | 调用约定归属 | 核心记忆点 |
| :--- | :--- | :--- | :--- |
| **`%rax` `%eax`** | 函数返回值 | 调用者保存 | 清零必用 `xorl %eax, %eax` |
| **`%rdi, %rsi, %rdx, %rcx, %r8, %r9`** | 第 1 ~ 第 6 个整型 指针参数 | 调用者保存 | 记忆口诀：**Di-Si-D-C-8-9** |
| **`%rsp` `%esp`** | 栈顶指针 | 特殊专用 | `push` `pop` `call` `ret` 自动维护 |
| **`%rbx, %rbp, %r12–%r15`** | 跨函数保留变量 | 被调用者保存 | 子函数若要用，必须先压栈保存 |

- **为什么写 `%eax` 会自动清零 `%rax` 高 32 位，而写 `%ax` `%al` 不会？**
  1. 写 8 位 `%al` 或 16 位 `%ax` 时，CPU 必须保留高 56/48 位旧值不变，导致乱序执行引擎必须苦等上一条写 `%rax` 的指令完成（称为**部分寄存器假依赖停顿**）。
  2. x86-64 架构师干脆规定：只要写 32 位寄存器（`%eax`..`%r15d`），硬件直接把高 32 位强行清零！这样重命名器（RAT）可以直接分配全新物理寄存器，彻底斩断旧依赖。
  3. 配合这个规则，`xorl %eax, %eax`（自己异或自己得 0）只需要 **2 字节**机器码，且 CPU 在重命名阶段零延迟就能把 `%rax` 映射成内部零寄存器，完胜 7 字节的 `movq $0, %rax`。

### 2.2 万能寻址公式 `Imm(rb, ri, s)` 与 `mov` vs `lea` 辨析

AT&T 内存寻址的标准写法是 `Imm(rb, ri, s)`，其中 `Imm` 是常数偏移，`rb` 是基址寄存器，`ri` 是变址寄存器，`s` 是比例因子（硬件仅支持 **`1, 2, 4, 8`** 四个值）。

$$\text{有效地址 } EA = \text{Imm} + R[rb] + R[ri] \times s$$

假设当前 `%rdi = 0x1000`，`%rsi = 3`，而内存地址 `0x1028` 处存放着 8 字节整数 `99`，对比两条长得几乎一样的指令：

1. **`leaq 16(%rdi, %rsi, 8), %rax`**：只做算术加法 $16 + \text{0x1000} + 3 \times 8 = \text{0x1028}$，**绝不访问内存**，直接把数值 `0x1028` 写进 `%rax`（哪怕地址是非法的 `0x0` 也不会段错误）。
2. **`movq 16(%rdi, %rsi, 8), %rax`**：先算出地址 `0x1028`，然后向内存发出读请求，把 `0x1028` 里存的内容 `99` 搬进 `%rax`。

- **编译器怎么拿 `leaq` 当算术乘法器用？** 例如算 `t = x + 4*y + 12*z`，`gcc -O2` 会连用三条 1 周期的 `leaq`：
  - `leaq (%rdi, %rsi, 4), %rax` $\rightarrow$ `%rax = x + 4*y`
  - `leaq (%rdx, %rdx, 2), %rdx` $\rightarrow$ `%rdx = z + 2*z = 3*z`
  - `leaq (%rax, %rdx, 4), %rax` $\rightarrow$ `%rax = (x + 4*y) + (3*z)*4 = x + 4*y + 12*z`

### 2.3 AT&T 语法 vs Intel 语法快速对照表

GCC、GDB 和《CS:APP》默认采用 **AT&T 语法**，而 MSVC、NASM 和部分逆向工具采用 **Intel 语法**，看汇编前务必先确认方向：

| 对比维度 | AT&T 语法（GCC GDB CSAPP） | Intel 语法（MSVC `objdump -M intel`） |
| :--- | :--- | :--- |
| **操作数方向** | `op src, dst`（**源在前，目的在后**） | `op dst, src`（目的在前，源在后） |
| **前缀与宽度后缀** | 寄存器加 `%`，立即数加 `$`，指令带 `b/w/l/q` | 无前缀，由操作数名决定宽度 |
| **内存寻址写法** | `8(%rdi, %rsi, 4)` | `[rdi + rsi*4 + 8]` |
| **`cmp` 比较方向** | `cmpq %rsi, %rdi` 计算 **`%rdi - %rsi`** | `cmp rdi, rsi` 计算 `rdi - rsi` |

### 2.4 条件控制流翻译：`cmov`（条件传送）vs `jcc`（条件跳转）

```mermaid
flowchart TD
    A["C++ 条件语句: res = (x > y) ? x : y"] --> B["执行 cmpq %rsi, %rdi (计算 rdi - rsi 更新标志位)"]
    B --> C{"编译器优化决策 (-O2)"}
    C -- "分支难预测 且 两分支无内存/除零副作用" --> D["生成条件传送: movq %rsi, %rax; cmovg %rdi, %rax"]
    C -- "分支含指针解引用或计算代价过大" --> E["生成条件跳转: jle .L2; movq %rdi, %rax"]
    D --> F["无分支控制流: 彻底消除分支预测惩罚"]
    E --> G["依赖分支预测器: 猜错惩罚约 15-20 周期"]
```

1. **为什么 `cmov` 在随机数据下能快 4–5 倍？** 现代 CPU 有 15–20 级深度流水线，遇到 `jcc` 条件跳转时必须先猜走哪边；如果数据是 50/50 随机分布，猜错一次就要把流水线上刚执行到一半的几十条指令全部作废重来。而 `cmov` 先把备选值放进寄存器，条件满足再覆盖，流水线完全不停顿。
2. **为什么编译器有时会拒绝生成 `cmov`？**
   - **安全限制**：`cmov` 会先把两路分支都求值。如果写成 `p ? *p : 0`，对空指针强行求 `*p` 会直接崩溃，编译器绝不敢用 `cmov`。
   - **预测极准时更快**：如果分支配合 `[[likely]]` 或数据有序导致预测率接近 100%，`jcc` 只需算一条分支，反而比两路都算的 `cmov` 吞吐更高。

> [!note]- 🔎 进阶拓展：为什么 C++ 标明 `[[likely]]` 会改变汇编布局？
> - 加上 C++20 属性 `[[likely]]` 或使用 PGO（Profile-Guided Optimization）后，编译器会把大概率执行的分支代码紧挨着放在热路径顺序执行（Fall-through），把冷门分支甩到函数末尾，既提高指令缓存（I-Cache）命中率，也会果断放弃 `cmov` 改用零开销预测命中的条件跳转。

---

## 本章用到的头文件、系统调用与命令参数拆解

> 基础接口与命令参数可参阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `std::vector<T>` 与 `std::sort`（`<vector>` `<algorithm>`）

`std::vector<T>` 是连续动态数组，`data()` 返回底层裸指针，`size()` 返回元素个数 `size_t`；`std::sort(first, last)` 对左闭右开区间原地排序，平均 $O(n \log n)$（C++98，跨平台）。比较器必须满足严格弱序，严禁写 `<=`。

### `std::chrono::steady_clock`（`<chrono>`）

单调递增时间戳，不受系统校时回拨影响，专用于耗时测量（C++11，跨平台）。

```cpp
double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
```

- **同族**：纳秒用 `std::nano`，微秒用 `std::micro`；基准计时切忌用 `system_clock`。

### `std::mt19937` `std::uniform_int_distribution<int>`（`<random>`）

梅森旋转伪随机数引擎（固定种子可复现）与闭区间 `[0, 255]` 均匀分布（C++11，跨平台），避免 `rand() % N` 的低位周期差与取模偏差。

### `__attribute__((noinline))` 与内联汇编屏障

- `__attribute__((noinline))`：阻止函数内联，保证 `objdump` 能独立定位该函数汇编（GCC Clang 扩展）。
- `asm volatile("" : "+r"(sum))`：空指令屏障，`"+r"(sum)` 声明对 `sum` 既读又写，阻止编译器把 `if` 折叠成 `cmov` 或优化掉累加。MSVC 不支持 GCC 语法，仅用于教学对照实验。

### 本章编译与反汇编命令

- `mkdir -p ~/cs-lab/csapp-03` `cd ~/cs-lab/csapp-03`：递归创建并进入实验目录。
- `g++ -std=c++20 -O2 -Wall -Wextra src.cpp -o out`：C++20 二级优化编译（触发 `lea` 算术折叠与 `cmov` 生成）。
- `objdump -d -C exp1`：反汇编并还原 C++ 符号名，默认输出 **AT&T 语法**（源在左目的在右、`%` 寄存器、`$` 立即数）。
- `objdump -d -C -M intel exp1`：追加 `-M intel` 切换为 **Intel 语法**（目的在左、寻址 `[rdi+rsi*4]`）。
- 管道 `grep -A 12 "calc_and_max"`：过滤目标函数名并显示其后 12 行汇编（ARM64 下 `cmov` 对应 `csel`）。

---

## 三、动手实践：分步拆解与可运行实验

我们把实践拆成 **2 个独立小实验**：实验 1 用 `objdump` 亲手对照 AT&T 与 Intel 汇编；实验 2 实测随机与有序数据下 `cmov` 和 `jcc` 的真实耗时差距。

### 步骤 0：建立并进入实验目录

1. 创建实验工作目录：

```bash
mkdir -p ~/cs-lab/csapp-03
```

2. 切换到该目录：

```bash
cd ~/cs-lab/csapp-03
```

---

### 实验 1：用 `objdump` 亲眼对照 `lea` 算术优化与 `cmp` 方向

#### 步骤 1.1：编写 `exp1_lea_cmp.cpp`

```cpp
#include <iostream>

// 禁止内联，确保函数在可执行文件中拥有独立汇编块方便反汇编观察
__attribute__((noinline))
long calc_and_max(long x, long y, long z) {
    long t = x + 4 * y + 12 * z;
    return (t > x) ? t : x;
}

int main() {
    std::cout << calc_and_max(10, 2, 3) << '\n';
    return 0;
}
```

#### 步骤 1.2：编译成 `-O2` 可执行文件

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_lea_cmp.cpp -o exp1
```

- **参数逐个解释**：`-std=c++20` 启用 C++20 标准；`-O2` 开启二级优化（触发 `lea` 算术折叠与 `cmov` 转换）；`-Wall -Wextra` 开启全量警告；`-o exp1` 指定输出文件名。

#### 步骤 1.3：查看 AT&T 风格反汇编输出

```bash
objdump -d -C exp1 | grep -A 12 "calc_and_max"
```

- **参数逐个解释**：
  - `objdump`：GNU 二进制文件反汇编工具。
  - `-d`：反汇编（disassemble）代码段中的机器指令。
  - `-C`：将 C++ 修饰符号名还原（demangle）为可读的函数签名。
  - `| grep -A 12 "calc_and_max"`：只截取匹配 `calc_and_max` 的行以及其后 12 行。
- **预期输出（x86-64 GCC）**：
```asm
00000000000011c0 <calc_and_max(long, long, long)>:
    11c0: 48 8d 04 b7           lea    (%rdi,%rsi,4),%rax
    11c4: 48 8d 14 52           lea    (%rdx,%rdx,2),%rdx
    11c8: 48 8d 04 90           lea    (%rax,%rdx,4),%rax
    11cc: 48 39 c7              cmp    %rax,%rdi
    11cf: 48 0f 4d c7           cmovge %rdi,%rax
    11d3: c3                    ret
```
- **逐行解读**：前三条 `lea` 零乘法器算出了 `t = x + 4*y + 12*z` 放进 `%rax`；`cmp %rax, %rdi` 计算 `%rdi - %rax`（即 `x - t`）；若 `x >= t`，`cmovge` 直接把 `%rdi` 覆盖到 `%rax`，全程无任何跳转分支。

#### 步骤 1.4：切换为 Intel 风格再看一遍对比

```bash
objdump -d -C -M intel exp1 | grep -A 12 "calc_and_max"
```

- **新增参数解释**：`-M intel` 指定反汇编器使用 Intel 语法格式（目的操作数在左、无 `%` 和 `$` 前缀、寻址写成 `[rdi+rsi*4]`）。
- **预期输出**：
```asm
00000000000011c0 <calc_and_max(long, long, long)>:
    11c0: 48 8d 04 b7           lea    rax,[rdi+rsi*4]
    11c4: 48 8d 14 52           lea    rdx,[rdx+rdx*2]
    11c8: 48 8d 04 90           lea    rax,[rax+rdx*4]
    11cc: 48 39 c7              cmp    rdi,rax
    11cf: 48 0f 4d c7           cmovge rax,rdi
    11d3: c3                    ret
```

---

### 实验 2：随机 vs 有序数据下 `cmov` 与 `jcc` 性能实测

#### 步骤 2.1：编写 `exp2_cmov_bench.cpp`

```cpp
#include <algorithm>
#include <chrono>
#include <iostream>
#include <random>
#include <vector>

__attribute__((noinline))
long sum_branchless(const int* data, size_t n, int th) {
    long sum = 0;
    for (size_t i = 0; i < n; ++i) {
        sum += (data[i] >= th) ? data[i] : 0; // -O2 下生成无分支 cmov
    }
    return sum;
}

__attribute__((noinline))
long sum_branchy(const int* data, size_t n, int th) {
    long sum = 0;
    for (size_t i = 0; i < n; ++i) {
        if (data[i] >= th) {
            // 空汇编屏障阻止编译器把 if 改写为 cmov，强制保留条件跳转 jcc
            asm volatile("" : "+r"(sum));
            sum += data[i];
        }
    }
    return sum;
}

template <typename Fn>
double bench_ms(Fn&& fn, const std::vector<int>& v, int th, long& out) {
    auto t0 = std::chrono::steady_clock::now();
    long acc = 0;
    for (int r = 0; r < 10; ++r) acc += fn(v.data(), v.size(), th);
    auto t1 = std::chrono::steady_clock::now();
    out = acc;
    return std::chrono::duration<double, std::milli>(t1 - t0).count();
}

int main() {
    std::vector<int> data(2'000'000);
    std::mt19937 rng(42);
    std::uniform_int_distribution<int> dist(0, 255);
    for (auto& x : data) x = dist(rng);

    long s1 = 0, s2 = 0;
    std::cout << "[Unsorted] branchless(cmov): " << bench_ms(sum_branchless, data, 128, s1) << " ms\n";
    std::cout << "[Unsorted] branchy   (jcc) : " << bench_ms(sum_branchy,    data, 128, s2) << " ms\n";

    std::sort(data.begin(), data.end()); // 排序后分支预测几乎 100% 命中
    std::cout << "[Sorted]   branchless(cmov): " << bench_ms(sum_branchless, data, 128, s1) << " ms\n";
    std::cout << "[Sorted]   branchy   (jcc) : " << bench_ms(sum_branchy,    data, 128, s2) << " ms\n";
    return 0;
}
```

#### 步骤 2.2：编译并运行基准测试

1. 用 `-O2` 编译：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_cmov_bench.cpp -o exp2
```

2. 运行程序（如果在 ARM64 如 Apple Silicon Mac 上运行，`cmov` 对应 `csel`）：

```bash
./exp2
```

- **预期输出（耗时随 CPU 型号波动，关键看相对比例）**：
```text
[Unsorted] branchless(cmov): 12.4 ms
[Unsorted] branchy   (jcc) : 68.7 ms
[Sorted]   branchless(cmov): 12.3 ms
[Sorted]   branchy   (jcc) : 14.1 ms
```
- **关键解读**：数据无序时 `jcc` 猜错一半，流水线频繁清空导致耗时飙升至 `cmov` 的 5 倍以上；一旦排序让分支完全可预测，`jcc` 瞬间恢复到与 `cmov` 同等速度！

#### 步骤 2.3：反汇编确认 `sum_branchless` 循环内部确实生成了 `cmov`

```bash
objdump -d -C exp2 | grep -A 20 "sum_branchless"
```

- **确认要点**：在输出指令中能看到类似 `cmovge`（或 `cmovl`）的条件传送指令，且没有跳出累加逻辑的 `jl` `jge` 分支跳转。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：对含空指针解引用的表达式强行手动“无分支化”

```cpp
// ❌ 错误写法：试图用乘法消除 if，但 C++ 会先对 *ptr 求值，ptr 为空时直接 SIGSEGV 崩溃！
int val = *ptr * (ptr != nullptr);

// ✅ 正确写法：先在安全的指针域用三目运算（编译成 cmov）二选一，再统一解引用
static const int ZERO_SENTINEL = 0;
const int* safe_ptr = ptr ? ptr : &ZERO_SENTINEL;
int val = *safe_ptr;
```

### 4.2 踩坑 2：手写或阅读汇编时在 `cmp` 与 `jcc` 之间插入 `add` 破坏标志位

```asm
; ❌ 错误写法：addq 会覆盖 EFLAGS 条件码，导致紧随其后的 jg 读到错的标志位！
cmpq    %rsi, %rdi
addq    $8, %rdx
jg      .L_target

; ✅ 正确写法：改用 leaq 递增指针，地址生成单元计算对 EFLAGS 零副作用
cmpq    %rsi, %rdi
leaq    8(%rdx), %rdx
jg      .L_target
```

### 4.3 踩坑 3：看反 AT&T 语法下的 `cmpq` `subq` 减法方向

```asm
; ❌ 常见误读：看到 cmpq %rsi, %rdi 后误以为计算的是 %rsi - %rdi
cmpq    %rsi, %rdi
jg      .L_rdi_greater

; ✅ 正确读法：AT&T 二元指令永远是“右操作数 - 左操作数”，此处计算 %rdi - %rsi，
; 若 %rdi > %rsi 则满足 jg 条件并跳转！
```

---

## 五、自测与面试追问

1. **寻址辨析**：设 `%rdi = 0x1000`，内存地址 `0x1008` 存放 8 字节整数 `42`。执行 `leaq 8(%rdi), %rax` 和 `movq 8(%rdi), %rbx` 后，`%rax` 和 `%rbx` 分别是多少？
2. **指令优化**：为什么编译器清空 64 位寄存器 `%rax` 总是生成 `xorl %eax, %eax`，而不是写 `movq $0, %rax`？
3. **优化边界**：什么情况下 GCC/Clang **不会**把 `if-else` 优化成 `cmov`？

> [!tip]- 💡 点击查看解析
> 1. **寻址辨析答案**：`%rax = 0x1008`，`%rbx = 42`。
>    - `leaq` 只在地址生成单元计算地址数值本身，绝不访问内存。
>    - `movq` 会把计算出来的 `0x1008` 当作指针去内存读取该处的 8 字节内容。
> 2. **`xorl %eax, %eax` 的三大优势**：
>    - 体积更短：仅占 2 字节（`movq $0, %rax` 占 7 字节），提升指令缓存密度。
>    - 自动清零高 32 位：写入 32 位 `%eax` 会由硬件自动清空 `%rax` 的高 32 位，斩断旧值假依赖。
>    - Zeroing Idiom：现代 CPU 在指令重命名阶段直接把寄存器映射为零值，执行延迟为 0 周期。
> 3. **禁用 `cmov` 的三大场景**：
>    - 分支内包含可能崩溃或产生副作用的操作（空指针解引用、整数除法、`*dst = val` 写入）。
>    - 某条分支的计算代价过于庞大（`cmov` 必须先把两路结果都算出来）。
>    - 分支高度可预测（例如配合 `[[likely]]` 或 PGO 采样结果，此时预测命中的条件跳转更快）。

---

## 六、本课通关打卡

- [ ] 能不查表背出前 6 个参数寄存器（`rdi, rsi, rdx, rcx, r8, r9`），并说清写 `%eax` 清零高 32 位的硬件原因。
- [ ] 已在本地用 `objdump -d -C` 与 `-M intel` 亲眼看到 `exp1` 中的三连 `lea` 优化，并跑完 `exp2` 对比随机与有序数据的耗时差异。
- [ ] 能一眼看清 AT&T `cmpq %rsi, %rdi` 的减法方向与 `lea` 不改标志位的特性，为 [[LAB-02_Bomb_Lab汇编逆向拆弹实战]] 做好准备。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] x86-64 System V ABI 下，函数的前 6 个整数参数通过哪些寄存器传递？超过 6 个参数放哪里？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：前 6 个整数或指针参数依次放在 `%rdi` `%rsi` `%rdx` `%rcx` `%r8` `%r9`，第 7 个起按从右到左顺序压入栈中。
> - **原理解释**：寄存器访问远快于内存栈，因此 64 位 ABI 用寄存器替代了 32 位时代全靠压栈传参的做法；浮点参数则独立使用 `%xmm0` 到 `%xmm7`。返回值通常放在 `%rax`（大结构体则通过隐藏指针传参）。
> - **常见误区**：把 Windows x64 调用约定（前 4 个参数用 `RCX RDX R8 R9`）和 Linux System V ABI 的寄存器顺序记混。

### 2. [易混辨析] x86-64 下修改 32 位寄存器 `%eax` 和修改 16 位 `%ax` 或 8 位 `%al`，对高位的行为有什么不同？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：写入 32 位子寄存器（如 `%eax`）会自动把高 32 位清零；写入 16 位（`%ax`）或 8 位（`%al`）则保留高位原有数据不变。
> - **原理解释**：这是 x86-64 架构为了避免对旧 64 位值的“假依赖”（False Dependency）而专门设计的规则，方便硬件做寄存器重命名与乱序执行。写入 16 位或 8 位必须保留高位，是为了兼容早期 16 位与 8 位汇编代码。
> - **常见误区**：以为所有窄寄存器写入都会把剩余高位清零，或以为 `movl $1, %eax` 之后 `%rax` 的高 32 位还保留垃圾值。

### 3. [机制追问] `cmp` 与 `test` 指令的底层运算分别是什么？为什么 AT&T 语法里 `cmpq %rsi, %rdi` 的比较方向容易读反？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`cmp` 底层做减法，`test` 底层做按位与（`&`），两者都只更新标志位而不写回目标操作数；AT&T 语法顺序是“源在前、目的在后”。
> - **原理解释**：AT&T 的 `cmpq %rsi, %rdi` 实际计算的是 `%rdi - %rsi`，等价于 Intel 语法的 `cmp rdi, rsi`；因此后面的 `jg` 跳转含义是 `%rdi > %rsi`。`testq %rax, %rax` 计算 `%rax & %rax`，常用来低开销判断 `%rax` 是否为 `0` 或负数。
> - **常见误区**：看到 AT&T 的 `cmpq %rsi, %rdi` 就按从左到右读成“比较 `%rsi` 是否大于 `%rdi`”，导致整段条件分支逻辑全读反。

### 4. [易混辨析] AT&T 汇编语法和 Intel 汇编语法在操作数顺序和符号前缀上有哪些核心差异？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：AT&T 是“源在前、目的在后”且带 `%` `$` 前缀和指令长度后缀；Intel 是“目的在前、源在后”，语法更简洁接近伪代码。
> - **原理解释**：例如“把常量 5 存入 64 位寄存器 `rax`”，AT&T 写 `movq $5, %rax`（`q` 代表 8 字节 quadword），Intel 写 `mov rax, 5`。Linux 默认 `objdump -d` 输出 AT&T，加上 `-M intel`（指定反汇编方言）即可切到 Intel 语法。
> - **常见误区**：混读两种语法时忘记看指令后缀和 `%` `$` 前缀，把 `mov %rax, %rbx` 误看成“把 `rbx` 赋值给 `rax`”。

### 5. [机制追问] 为什么把 `if-else` 优化成条件传送 `cmov` 后，有时反而比分支跳转更慢？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`cmov` 消除了分支预测失败的代价，但要求两个分支都必须先算出来，且容易把控制依赖变成更长的数据依赖链。
> - **原理解释**：当分支结果高度可预测（如几乎全为真）时，现代 CPU 的分支预测器命中率极高，直接跳转几乎无额外开销且不用计算未命中分支；而 `cmov` 若用在计算昂贵或带访存的分支上，不仅白算无用路径，还会拖慢关键路径。
> - **常见误区**：迷信“无分支一定比有分支快”，忽视了分支可预测性与两条计算路径本身的代价。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CSAPP-02_IEEE754浮点数与大小端字节序]]
- **下一课**：[[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

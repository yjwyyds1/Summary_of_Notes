---
id: CSAPP-01
title: 整数补码、位运算与溢出边界
aliases:
  - CSAPP-01
  - 补码与溢出
  - 整数位运算与UB
module: 04_深入理解计算机系统/01_核心原理篇
source_books:
  - "《深入理解计算机系统》(CS:APP 3rd Ed.) 第2章 §2.1-§2.3"
  - "ISO/IEC 14882 (C++20) Fundamental Types & Arithmetic Conversions"
prerequisites:
  - "[[CPP-01_C++20环境搭建与首程序解剖]]"
status: todo
estimated_minutes: 45
tags:
  - csapp
  - twos-complement
  - integer-overflow
  - bitwise
  - undefined-behavior
---

# CSAPP-01：整数补码、位运算与溢出边界

> [!abstract] 🧭 本课定位
> 学完本课，你将看懂补码同余环如何用一套电路统一加减法，理解 `-1 < 10U` 隐式转换和 `-O2` 溢出优化删代码的安全原理，并掌握工业级防溢出与对齐位运算写法。
> - **上一课**：模块首课（前置推荐 [[CPP-01_C++20环境搭建与首程序解剖]]） ｜ **下一课**：[[CSAPP-02_IEEE754浮点数与大小端字节序]]
> - **跨学科联动**：[[LAB-01_Data_Lab位运算通关套路]] · [[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]] · [[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

计算机硬件只有 `0` 和 `1` 两种电平。要让 CPU 同时表示正数和负数，工程师曾尝试过原码和反码，但它们都遇到了棘手的电路痛点。

- **痛点 1：原码与反码让硬件“精神分裂”**。如果用最高位当正负号（原码），会出现 `+0` 和 `-0` 两个零；而且做 `5 + (-3)` 时，加法器不能直接相加，必须先比大小、再做减法、再定符号，硬件成本翻倍。
- **解决思路：模 $2^w$ 同余环（补码）**。把 $w$ 位整数想象成一个 12 小时机械钟表：往回拨 3 小时（`-3`）和往前拨 9 小时（`+9`）指针落在同一个刻度上。补码通过让最高位权值变成负的 $-2^{w-1}$，让**减法彻底等价于加法**（`a - b = a + (~b + 1)`），CPU 只需一套加法器就能通吃有符号数和无符号数，且 `0` 只有唯一编码！
- **痛点 2：位模式没变，解释变了引发安全事故**。C/C++ 为了贴近硬件速度，允许有符号和无符号数混合比较（把 `-1` 当成 `4294967295U`），还把有符号溢出定为未定义行为（UB），导致编译器在 `-O2` 下直接删掉防御代码。

> [!summary] ⚡ 核心结论
> 1. **补码硬件红利**：$w$ 位补码最高位权值为 $-2^{w-1}$，其余位为正权值，取反加一即取负，与无符号共用同一套 ALU 加法器。
> 2. **隐式转换杀手**：同位宽有符号与无符号混合运算时，有符号数会被静默转成无符号数（比特不变，数值巨变），C++20 跨符号比较请用 `std::cmp_less`。
> 3. **溢出行为天壤之别**：无符号溢出是确定的模 $2^w$ 回绕；**有符号溢出是未定义行为（UB）**，`-O2` 下编译器可以直接优化删除你的溢出判断分支。
> 4. **不对称极值陷阱**：$|T_{\min}| = T_{\max} + 1$，没有对应的正数；`-INT_MIN` 依然溢出，`INT_MIN / -1` 与 `INT_MIN % -1` 在 x86-64 上双双触发 `SIGFPE` 崩溃。

---

## 二、核心原理分步讲透

### 2.1 补码公式与三大编码方案对比

对于一个 $w$ 位二进制向量 $\vec{x} = [x_{w-1}, x_{w-2}, \dots, x_0]$，补码的数学定义（$B2T_w$）非常简洁：

$$B2T_w(\vec{x}) = -x_{w-1} \cdot 2^{w-1} + \sum_{i=0}^{w-2} x_i \cdot 2^i$$

以 **4-bit** 为例，最高位 `x3` 在无符号下权值是 `+8`，在补码下权值变成 **`-8`**：

| 比特位 / 编码 | `x3` (MSB) | `x2` | `x1` | `x0` (LSB) | 取值范围与溢出接缝 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **无符号位权** | `+8` | `+4` | `+2` | `+1` | `[0, +15]`；接缝 `1111 (15) → 0000 (0)` 置 **CF = 1** |
| **有符号补码位权** | **`-8`** | `+4` | `+2` | `+1` | `[-8, +7]`；接缝 `0111 (+7) → 1000 (-8)` 置 **OF = 1** |

- **为什么只有一套 ALU 就能同时算无符号和有符号？**
  - 举个 4-bit 加法例子：`1101 + 0100 = (1)0001`（丢弃最高进位后剩 `0001`）。
  - 如果你当**无符号**算：`13 + 4 = 17`，超出 15 产生进位，CPU 把进位标志 **`CF = 1`**，低 4 位是 `1`（$17 \bmod 16$）。
  - 如果你当**有符号补码**算：`-3 + 4 = +1`，完全没有溢出，CPU 把溢出标志 **`OF = 0`**，低 4 位刚好就是 `+1`！
  - 同一个加法电路**同时算出两个标志位**，后续由你写的是无符号跳转指令还是有符号跳转指令来决定看哪一个。

| 维度 | 原码 (Sign-Mag) | 反码 (Ones' Comp) | 补码 (Two's Comp) |
| :--- | :--- | :--- | :--- |
| **零的编码** | 2 种 (`+0`, `-0`) | 2 种 (`+0`, `-0`) | **1 种** (`000...0`) |
| **$w$ 位表示范围** | $[-(2^{w-1}-1), 2^{w-1}-1]$ | $[-(2^{w-1}-1), 2^{w-1}-1]$ | $[-2^{w-1}, 2^{w-1}-1]$ |
| **加法硬件电路** | 需独立减法器与比较器 | 需两次串行循环进位 | **与无符号共用同一套 ALU** |

### 2.2 混合运算隐式类型转换与溢出决策流

```mermaid
flowchart TD
    A["表达式: a op b"] --> B{"两侧操作数类型是否相同?"}
    B -- "是" --> C{"是否有符号整数?"}
    B -- "否" --> D["整型提升 (char / short 先转 int)"]
    D --> E{"存在 unsigned 且位宽 >= signed?"}
    E -- "是" --> F["signed 隐式转为 unsigned (位模式不变, 解释改变!)"]
    E -- "否" --> G["统一转为更大位宽的 signed"]
    F --> H["执行无符号模 2^w 运算 (确定回绕)"]
    G --> C
    C -- "是" --> I["执行有符号补码运算"]
    C -- "否" --> H
    I --> J{"结果是否超出 Tmin 到 Tmax 范围?"}
    J -- "是" --> K["Undefined Behavior (编译器可任意删除溢出判断分支)"]
    J -- "否" --> L["正常返回补码结果"]
```

**看懂 `-1 < 10U` 为什么返回 `false`**：
1. `-1` 是 `int`（32 位补码 `0xFFFFFFFF`），`10U` 是 `unsigned int`（32 位）。
2. 两边位宽都是 32 位且一侧是无符号，触发“向无符号转换”规则：`-1` 的比特串 `0xFFFFFFFF` 原封不动，但被重新解释为 `4294967295U`。
3. 比较变成 `4294967295U < 10U`，结果自然是 **`false`**！
4. **反直觉特例**：如果是 `int(-1) < uint16_t(10)`，第 1 步“整型提升”会先把小于 `int` 的 `uint16_t` 转成有符号 `int(10)`，所以结果反而是 **`true`**。因此跨符号比较绝不能靠猜，C++20 必须用 `std::cmp_less(a, b)`。

### 2.3 为什么有符号溢出是 UB，而 `INT_MIN / -1` 会崩溃？

1. **为什么 C/C++ 标准把有符号溢出定为 UB（未定义行为）**：
   - 编译器为了把循环优化到极致（比如把 `for (int i = 0; i <= n; ++i)` 里的 `i` 提升到 64 位寄存器或做 SIMD 向量化），必须能假设“合法的有符号整数加着加着不会突然回绕变成负数”。
   - 既然标准允许编译器假设有符号溢出永不发生，当你写出 `bool bad(int x) { return (x + 1) < x; }` 时，`-O2` 优化器就会直接认定 `x + 1 < x` 恒为假，把整段判断删成 `return false;`！
2. **为什么 `INT_MIN / -1` 和 `INT_MIN % -1` 都会让程序崩溃（`SIGFPE`）**：
   - 32 位 `INT_MIN = -2147483648`，数学上它除以 `-1` 的商应该是 $+2147483648$。
   - 但 32 位有符号整数最大只能存 `+2147483647`（`INT_MAX`），x86 的 `idiv` 除法指令放不下这个商，会直接触发硬件除法异常 `#DE`，操作系统随后发送 `SIGFPE` 杀掉进程。
   - **取模为什么也崩？** 因为硬件上 `INT_MIN % -1` 和 `INT_MIN / -1` 用的是同一条 `idiv` 指令同时算出商和余数，商溢出了整条指令就报错！

### 2.4 移位指令差异与 2 的幂内存对齐公式

1. **逻辑右移 `shr` vs 算术右移 `sar`**：
   - 对无符号数右移，CPU 执行**逻辑右移 `shr`**，左边空位一律补 `0`。
   - 对有符号负数右移（如 `-8 >> 1`），CPU 执行**算术右移 `sar`**，左边空位一律补符号位 `1`（向负无穷取整），所以 `-8 >> 1 == -4`，而 `-7 >> 1 == -4`。
2. **向上对齐公式 `(n + align - 1) & ~(align - 1)` 原理（要求 `align` 是 2 的幂）**：
   - 假设 `align = 8`（二进制 `0b1000`），则 `align - 1 = 7`（`0b0111`），按位取反 `~(align - 1)` 就是低 3 位全 `0`、高位全 `1` 的掩码。
   - 第一步 `n + 7`：如果 `n` 本来就是 8 的倍数（低 3 位为 `000`），加 7 后低 3 位变成 `111`，不会进位；只要 `n` 多出哪怕 1 字节，加 7 必然向第 4 位产生进位！
   - 第二步 `& ~7`：把低 3 位清零舍去，恰好就得到了大于等于 `n` 的最小 8 的倍数（如 `19 + 7 = 26`，清零低 3 位得 `24`）。

> [!note]- 🔎 进阶拓展：`-7 / 2` 偏置右移与 `-fwrapv` 编译选项
> - **为什么 `-7 >> 1 == -4` 而 `-7 / 2 == -3`？**：C/C++ 规定整数除法向零取整（`-3.5 -> -3`），与算术右移的向负无穷取整不同。编译器在把 `x / 2` 优化为移位时，会无分支加上一个偏置量：`((x < 0 ? x + 1 : x) >> 1)`。
> - **Linux 内核怎么处理有符号溢出？**：底层内核代码有时需要确定的补码回绕语义，GCC/Clang 提供了 `-fwrapv` 编译开关，强制编译器把有符号溢出按模 $2^w$ 回绕处理而不做 UB 假设删除代码。

---

## 本章用到的头文件、系统调用与命令参数速查

### 头文件与 C++/POSIX 接口速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、关键参数与返回值（含失败/`-1`/`errno`） | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `int32_t` / `uint32_t` / `uint16_t` | `<cstdint>`（C++11，跨平台） | 精确位宽整数类型，固定 32 位/16 位补码或无符号表示，不受 LP64/LLP64 平台差异影响 | 还有 `int64_t` / `uint64_t` / `size_t` / `uintptr_t`；无符号减法易下溢（`0u - 1u == UINT32_MAX`） |
| `std::bitset<N>` | `<bitset>`（C++98，跨平台） | 固定 `N` 位二进制位串，传整数构造并支持 `operator<<` 直接按 `0`/`1` 打印比特布局 | 支持 `test(i)`/`set(i)`/`reset(i)`/`count()`；构造时传入负数会按无符号补码位模式截取低 `N` 位 |
| `std::numeric_limits<T>::max()` / `min()` | `<limits>`（C++98，跨平台） | 编译期返回类型 `T` 的最大/最小有限值（整型 `min()` 为最小负数，浮点 `min()` 为最小正规格化数） | 浮点要取最小负值用 `lowest()`；整型无失败返回值，`constexpr` 可直接用于常量表达式 |
| `std::cmp_less(a, b)` / `std::cmp_greater(a, b)` | `<utility>`（**C++20**，跨平台） | 数学意义上的跨符号整数安全比较，返回 `bool`，彻底规避 `-1 < 10u` 变成 `false` 的隐式转换陷阱 | 同族有 `cmp_equal`/`cmp_not_equal`/`cmp_less_equal`/`cmp_greater_equal`/`in_range<R>(x)`；不支持 `char`/`bool` |
| `std::midpoint(a, b)` | `<numeric>`（**C++20**，跨平台） | 无溢出计算两数中点（文中防 UB 提及），不会因 `a + b` 超过 `INT_MAX` 触发有符号溢出 | C++17 需手写 `low + (high - low) / 2` |
| `std::cout` / `std::boolalpha` | `<iostream>`（C++98，跨平台） | 标准输出流；`std::boolalpha` 是粘性操纵符，使后续 `bool` 输出为 `true`/`false` 而非 `1`/`0` | 用 `std::noboolalpha` 恢复默认数字输出；性能敏感循环避免 `std::endl`，用 `'\n'` |
| `std::memcpy(dst, src, n)` | `<cstring>`（C++98，跨平台） | 按字节复制 `n` 字节（文中踩坑示例提及），返回 `dst`；`dst`/`src` 重叠属 UB | `n` 类型为 `size_t`，传负数会绕过上限校验并变超大无符号写爆内存；重叠区间改用 `memmove` |
| `__builtin_add_overflow(a, b, &out)` | GCC/Clang 内建（无需头文件，非 MSVC） | 执行加法并把模 $2^w$ 回绕结果写入 `*out`；**溢出返回 `true`，安全返回 `false`**，无 UB | 同族有 `__builtin_sub_overflow`/`__builtin_mul_overflow`；MSVC 无此内建，需改用手工边界检查或 `_addcarry_u64` |
| `__attribute__((noinline))` | GCC/Clang 扩展属性（无需头文件） | 禁止编译器内联该函数，保留独立符号与指令块供 `objdump` 反汇编观察 | MSVC 对应 `__declspec(noinline)`；仅用于实验/冷路径，热点函数勿滥用 |

### 命令与参数拆解表

| 命令 / 参数 | 作用与关键说明 |
| :--- | :--- |
| `mkdir -p ~/cs-lab/csapp-01` | 创建目录；`-p` 递归创建缺失父目录，目录已存在时不报错 |
| `cd ~/cs-lab/csapp-01` | 切换当前 Shell 工作目录到目标实验目录 |
| `g++ -std=c++20 -O0/-O2 -Wall -Wextra src.cpp -o out` | `g++`：GNU C++ 编译器；`-std=c++20`：启用 C++20（`std::cmp_less` 必需）；`-O0`：关闭优化保留字面语义；`-O2`：开启二级优化（会折叠有符号溢出 UB 分支）；`-Wall -Wextra`：开启常用与额外告警；`-o out`：指定输出可执行文件名 |
| `-fwrapv`（正文拓展提及） | 强制 GCC/Clang 将有符号整数溢出按补码模 $2^w$ 回绕处理，禁用 UB 删除分支假设 |
| `./exp1` / `./exp2_O0` / `./exp2_O2` / `./exp3` | 运行当前目录下的可执行文件（Linux/POSIX 需带 `./` 显式指定路径） |
| `objdump -d -C exp2_O2` | GNU 目标文件分析工具；`-d`：反汇编 `.text` 可执行代码段；`-C`：C++ 修饰符号名还原（demangle）为可读签名 |
| `\| grep -A 8 "bad_overflow_check"` | `\|`：管道将前命令标准输出传给后命令；`grep -A 8`：匹配目标行并额外显示其后 8 行（After） |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

我们把本课实践拆成 **3 个最小独立实验**，每步 1 条命令 + 参数解释 + 输出解读。

### 步骤 0：建立并进入实验目录

1. 创建实验目录：

```bash
mkdir -p ~/cs-lab/csapp-01
```

2. 进入该目录：

```bash
cd ~/cs-lab/csapp-01
```

---

### 实验 1：补码比特布局与 `Tmin` 不对称性验证

验证 `INT_MAX`、`INT_MIN` 的二进制比特分布，并观察为什么对 `INT_MIN` 取负后还是它自己。

#### 步骤 1.1：编写 `exp1_twos_comp.cpp`

```cpp
#include <bitset>
#include <cstdint>
#include <iostream>
#include <limits>

int main() {
    int32_t tmax = std::numeric_limits<int32_t>::max(); // +2147483647
    int32_t tmin = std::numeric_limits<int32_t>::min(); // -2147483648

    std::cout << "Tmax = " << tmax << " | bin = " << std::bitset<32>(tmax) << '\n';
    std::cout << "Tmin = " << tmin << " | bin = " << std::bitset<32>(tmin) << '\n';

    // 用无符号按位取反加一，安全观察 -Tmin 的位级变化（直接写 -tmin 属于有符号 UB）
    uint32_t neg_tmin_bits = ~static_cast<uint32_t>(tmin) + 1u;
    std::cout << "~Tmin + 1 = " << static_cast<int32_t>(neg_tmin_bits)
              << " | bin = " << std::bitset<32>(neg_tmin_bits) << '\n';
    return 0;
}
```

#### 步骤 1.2：编译并运行

1. 编译为可执行文件 `exp1`：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_twos_comp.cpp -o exp1
```

- **参数逐个解释**：`-std=c++20` 启用 C++20 标准；`-O2` 开启二级优化；`-Wall -Wextra` 开启全面编译器警告；`-o exp1` 指定输出文件名。

2. 运行 `exp1`：

```bash
./exp1
```

- **预期输出**：
```text
Tmax = 2147483647 | bin = 01111111111111111111111111111111
Tmin = -2147483648 | bin = 10000000000000000000000000000000
~Tmin + 1 = -2147483648 | bin = 10000000000000000000000000000000
```
- **关键字段解读**：`Tmin` 是 `1` 后面跟 31 个 `0`；按位取反变成 `0111...111`，再加 `1` 恰好进位变回 `1000...000`，即它自己！

---

### 实验 2：亲眼见证 `-O2` 删掉溢出检查与 `objdump` 透视

用同一个源文件分别在 `-O0` 和 `-O2` 下编译，再用反汇编工具亲眼看编译器如何把 `bad_overflow_check` 变成永远返回 `false`。

#### 步骤 2.1：编写 `exp2_overflow_ub.cpp`

```cpp
#include <cstdint>
#include <iostream>
#include <limits>

// 禁止内联，确保函数保留独立符号供 objdump 反汇编查看
__attribute__((noinline))
bool bad_overflow_check(int32_t x) {
    return (x + 1) < x; // 危险！有符号溢出是 UB，-O2 会直接优化成 return false!
}

__attribute__((noinline))
bool safe_add(int32_t a, int32_t b, int32_t& out) {
    // GCC/Clang 内建函数：无 UB，溢出返回 true（取反后表示是否安全）
    return !__builtin_add_overflow(a, b, &out);
}

int main() {
    int32_t tmax = std::numeric_limits<int32_t>::max();
    int32_t res = 0;
    std::cout << std::boolalpha;
    std::cout << "bad_overflow_check(Tmax) = " << bad_overflow_check(tmax) << '\n';
    std::cout << "safe_add(Tmax, 1) ok?    = " << safe_add(tmax, 1, res)
              << " | wrapped = " << res << '\n';
    return 0;
}
```

#### 步骤 2.2：先用 `-O0` 无优化编译并运行（对照组）

1. 用 `-O0` 编译：

```bash
g++ -std=c++20 -O0 exp2_overflow_ub.cpp -o exp2_O0
```

- **参数解释**：`-O0` 表示关闭编译器优化，严格按字面意思生成指令。

2. 运行 `-O0` 版本：

```bash
./exp2_O0
```

- **预期输出**：`bad_overflow_check(Tmax) = true`（CPU 真的算出 `Tmin < Tmax` 为真）。

#### 步骤 2.3：改用 `-O2` 优化编译并对比运行结果

1. 用 `-O2` 编译：

```bash
g++ -std=c++20 -O2 exp2_overflow_ub.cpp -o exp2_O2
```

2. 运行 `-O2` 版本：

```bash
./exp2_O2
```

- **预期输出**：
```text
bad_overflow_check(Tmax) = false
safe_add(Tmax, 1) ok?    = false | wrapped = -2147483648
```
- **关键对比**：仅仅把 `-O0` 换成 `-O2`，同一个程序的溢出检查结果就从 `true` 反转成了 `false`！而 `safe_add` 在 `-O2` 下依然稳稳拦住了溢出。

#### 步骤 2.4：用 `objdump` 反汇编确认编译器到底生成了什么指令

```bash
objdump -d -C exp2_O2 | grep -A 8 "bad_overflow_check"
```

- **参数逐个解释**：
  - `objdump`：Linux/MinGW 二进制目标文件剖析工具。
  - `-d`：反汇编（disassemble）可执行代码段。
  - `-C`：把 C++ 修饰后的符号名还原（demangle）成可读的函数名。
  - `| grep -A 8 "bad_overflow_check"`：管道过滤出目标函数及其后的 8 行汇编指令。
- **预期输出**：
```asm
00000000000011c0 <bad_overflow_check(int)>:
    11c0: 31 c0                 xor    %eax,%eax
    11c2: c3                    ret
```
- **解读**：函数体压根没有加法指令！只有 `xor %eax, %eax`（把返回值清零成 `false`）和 `ret`。

---

### 实验 3：验证隐式转换、`std::cmp_less` 与 2 的幂对齐

#### 步骤 3.1：编写 `exp3_conv_align.cpp`

```cpp
#include <cstdint>
#include <iostream>
#include <utility>

int main() {
    int32_t neg_one = -1;
    uint32_t ten_u = 10u;
    std::cout << std::boolalpha;
    std::cout << "(-1 < 10u)             = " << (neg_one < ten_u) << '\n';
    std::cout << "std::cmp_less(-1, 10u) = " << std::cmp_less(neg_one, ten_u) << '\n';

    // 观察 uint16_t 整型提升反例：位宽小于 int，先提升为有符号 int 再比
    uint16_t ten_u16 = 10u;
    std::cout << "(-1 < uint16_t(10))    = " << (neg_one < ten_u16) << '\n';

    // 观察算术右移 vs 逻辑右移
    int32_t neg_eight = -8;
    uint32_t u_eight = static_cast<uint32_t>(neg_eight);
    std::cout << "(-8 >> 1) sar = " << (neg_eight >> 1)
              << " | shr = " << (u_eight >> 1) << '\n';

    // 8 字节向上对齐公式验证
    size_t raw_size = 19, align = 8;
    size_t aligned = (raw_size + align - 1) & ~(align - 1);
    std::cout << "align_up(19, 8) = " << aligned << '\n';
    return 0;
}
```

#### 步骤 3.2：编译并运行

1. 编译程序：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_conv_align.cpp -o exp3
```

2. 运行程序：

```bash
./exp3
```

- **预期输出**：
```text
(-1 < 10u)             = false
std::cmp_less(-1, 10u) = true
(-1 < uint16_t(10))    = true
(-8 >> 1) sar = -4 | shr = 2147483644
align_up(19, 8) = 24
```
- **关键解读**：`(-1 < 10u)` 为 `false` 而 `(-1 < uint16_t(10))` 为 `true`，直观证明位宽是否小于 `int` 会彻底翻转比较结果；`std::cmp_less` 永远返回数学正确的 `true`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：无符号索引减法下溢导致死循环

```cpp
// ❌ 错误写法：当 arr_len == 0 时，arr_len - 1 下溢为 SIZE_MAX (18446744073709551615)，直接死循环越界崩溃！
for (size_t i = 0; i <= arr_len - 1; ++i) { process(arr[i]); }

// ✅ 正确写法：永远使用半开区间 <，绝不对可能为 0 的无符号数做减法
for (size_t i = 0; i < arr_len; ++i) { process(arr[i]); }
```

### 4.2 踩坑 2：负数长度绕过上限校验传给 `memcpy`（经典安全漏洞）

```cpp
// ❌ 错误写法：传入 len = -1 时，-1 <= MAX_BUF 为 true 绕过校验；随后转成 size_t 变成 18EB 写爆堆内存！
void copy_data(void* dst, const void* src, int len) {
    if (len > MAX_BUF) return;
    memcpy(dst, src, len);
}

// ✅ 正确写法：先显式拦截负数下界，并用 std::cmp_greater 做跨符号上界比较
void copy_data(void* dst, const void* src, int len) {
    if (len < 0 || std::cmp_greater(len, MAX_BUF)) return;
    memcpy(dst, src, static_cast<size_t>(len));
}
```

### 4.3 踩坑 3：二分中点或边界检查中提前相加触发有符号溢出 UB

```cpp
// ❌ 错误写法：low + high 或 offset + len 一旦超过 INT_MAX，行为变成未定义，-O2 可能直接删掉校验分支！
int mid = (low + high) / 2;
if (offset + len > cap) return false;

// ✅ 正确写法：改用移项相减（或 C++20 std::midpoint），绝不提前相加制造溢出机会
int mid = low + (high - low) / 2;
if (offset < 0 || len < 0 || offset > cap || len > cap - offset) return false;
```

---

## 五、自测与面试追问

1. **取整对比**：32 位补码系统下 `int x = -7;`，`x >> 1` 是 `-3` 还是 `-4`？为什么 `-7 / 2` 却是 `-3`？
2. **对齐边界**：8 字节向上对齐公式 `(n + 7) & ~size_t(7)` 在 `n` 接近 `SIZE_MAX` 时有什么致命漏洞？怎么修复？
3. **底层异常**：为什么 `INT_MIN / -1` 和 `INT_MIN % -1` 都会让程序崩溃（`SIGFPE`）？

> [!tip]- 💡 点击查看解析
> 1. **`x >> 1` 是 `-4`，`-7 / 2` 是 `-3`**：
>    - `-7` 补码算术右移 1 位是向**负无穷**取整（`-3.5 -> -4`）。
>    - C/C++ 标准规定整数除法向**零**取整（`-3.5 -> -3`），编译器遇到有符号除 2 时会自动加上偏置值再右移。
> 2. **向上对齐防回绕溢出**：
>    - 当 `n > SIZE_MAX - 7` 时，`n + 7` 无符号加法会回绕成一个极小值（比如 `0` 或 `6`），导致分配器只分配了几字节，调用方却以为拿到了超大缓冲区从而写爆堆。
>    - **修复方法**：在计算前加一道防回绕校验：`if (n > SIZE_MAX - (align - 1)) return false;`。
> 3. **`INT_MIN / -1` 与 `% -1` 崩溃原因**：
>    - x86 `idiv` 除法指令把 32 位商存入 `%eax`、余数存入 `%edx`。
>    - `-2147483648 / -1 = +2147483648` 超出 `INT_MAX` 无法存入 `%eax`，触发硬件 `#DE` 异常；取模与除法共用同一条 `idiv` 指令，故双双触发 `SIGFPE`。

---

## 六、本课通关打卡

- [ ] 能写出 $w$ 位补码的位权公式，并说清 CPU 如何用一套 ALU 同时更新 `CF` 与 `OF` 标志位。
- [ ] 已在本地分别用 `-O0` 和 `-O2` 编译运行 `exp2_overflow_ub.cpp`，并用 `objdump` 亲眼看到 `bad_overflow_check` 被折叠成 `xor %eax, %eax`。
- [ ] 能写出防 UB 的移项边界校验、`__builtin_add_overflow`、`std::cmp_less` 以及防回绕的对齐检查。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[EMC-16_条款41-42_按值传参条件与emplace原地构造边界]]
- **下一课**：[[CSAPP-02_IEEE754浮点数与大小端字节序]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

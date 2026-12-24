---
id: CSAPP-02
title: IEEE 754 浮点数与大小端字节序
aliases:
  - CSAPP-02
  - IEEE754浮点数
  - 大小端字节序
module: 04_深入理解计算机系统/01_核心原理篇
source_books:
  - "《深入理解计算机系统》(CS:APP 3rd Ed.) 第2章 §2.1.3 & §2.4"
  - "IEEE Std 754-2019 (Floating-Point Arithmetic)"
prerequisites:
  - "[[CSAPP-01_整数补码位运算与溢出边界]]"
status: todo
estimated_minutes: 45
tags:
  - csapp
  - ieee754
  - floating-point
  - endianness
  - network-byte-order
---

# CSAPP-02：IEEE 754 浮点数与大小端字节序

> [!abstract] 🧭 本课定位
> 学完本课，你能看懂任意 `float`/`double` 的 16 进制内存编码，讲清 `0.1 + 0.2 != 0.3` 与精度卡死的底层原因，并写出零未定义行为的位拆解与大小端转换代码。
> - **上一课**：[[CSAPP-01_整数补码位运算与溢出边界]] ｜ **下一课**：[[CSAPP-03_x86-64寄存器寻址与Godbolt汇编对照]]
> - **跨学科联动**：[[LAB-01_Data_Lab位运算通关套路]] · [[CSAPP-05_CPU五级流水线分支预测与SIMD]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

计算机只有 32 个或 64 个开关（比特），却既要表示电子质量（$10^{-31}$），又要表示星系距离（$10^{30}$），还要让不同 CPU 和网络设备准确交换多字节数据。

- **痛点 1：定点数动态范围太窄**。如果把小数点死死钉在 32 位正中间（16 位整数 + 16 位小数），最大只能表示到 `32767.9999`，根本无法同时覆盖微观和宏观尺度。
- **解决思路：IEEE 754 浮点数（二进制科学计数法）**。把小数点“浮动”起来，写成 $V = (-1)^s \times M \times 2^E$。用少数位存指数 $E$ 换取巨大跨度，代价是**离 0 越远刻度越稀疏**，且 `0.1` 这类十进制小数在二进制下无限循环，无法精确存储。
- **痛点 2：多字节数据如何放进单字节内存格子？** 内存以 1 字节为基本寻址单位。把 4 字节整数 `0x12345678` 存进 4 个连续地址时，低字节 `0x78` 放低地址叫**小端**（x86-64/ARM64），高字节 `0x12` 放低地址叫**大端**（TCP/IP 网络字节序）。

> [!summary] ⚡ 核心结论
> 1. **三大字段编码**：`float` 占 32 位（1 位符号 `s` + 8 位移码阶码 `exp` + 23 位尾数 `frac`）；`double` 占 64 位（1 + 11 + 52）。
> 2. **阶码采用移码（Bias）**：真实指数 $E = \text{exp} - \text{Bias}$。这样正浮点数的二进制位模式直接当成无符号整数比较时，大小顺序完全一致！
> 3. **渐进下溢与特殊值**：`exp` 全 0 表示 `±0` 或非规格化数（无隐含 `1.`，指数固定 $1 - \text{Bias}$）；`exp` 全 1 表示 `±Inf`（`frac==0`）或 `NaN`（`frac!=0`）。
> 4. **字节序只反转字节不反转比特**：小端低字节在低地址，大端高字节在低地址；C++20 统一用 `std::bit_cast` 和 `std::endian` 零开销安全处理。

---

## 二、核心原理分步讲透

### 2.1 IEEE 754 三字段划分与四大数值状态机

```mermaid
flowchart TD
    A["读取 32-bit float (s | exp 8位 | frac 23位)"] --> B{"检查 exp 字段"}
    B -- "exp == 0x00 (全0)" --> C["非规格化数: E = 1 - Bias = -126, M = 0.frac"]
    B -- "0x01 <= exp <= 0xFE" --> D["规格化数: E = exp - Bias, M = 1.frac"]
    B -- "exp == 0xFF (全1)" --> E{"检查 frac 字段"}
    E -- "frac == 0" --> F["无穷大 (+Inf / -Inf)"]
    E -- "frac != 0" --> G["非数值 NaN (NaN != NaN)"]
    C --> H{"frac == 0?"}
    H -- "是" --> I["+0.0 或 -0.0"]
    H -- "否" --> J["极小非规格化数 (渐进下溢)"]
```

| 类型 / 规格 | 总位宽 | 符号 `s` | 阶码 `exp` (`Bias`) | 尾数 `frac` | 有效数字 | 连续精确整数上限 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **`float`** | 32 bit | 1 | 8 bit (`127`) | 23 bit | ~6–7 位十进制 | $\pm 2^{24}$ (`16,777,216`) |
| **`double`** | 64 bit | 1 | 11 bit (`1023`) | 52 bit | ~15–17 位十进制 | $\pm 2^{53}$ (`9e15`) |

- **为什么阶码 `exp` 用移码（Bias = $2^{k-1}-1$）而不是补码？**
  - 负指数用移码表示后，最小的指数对应 `00000001`，最大的指数对应 `11111110`，全过程单调递增。
  - 这让正浮点数在硬件上**无需浮点部件**，直接用整型比较器就能按字典序快速比较大小！

### 2.2 手算 `-6.5f` 与 `0.1f` 为什么存不准？

以 **`-6.5f`** 为例，4 步手动算出它的 32 位十六进制编码：

1. **转二进制**：整数部分 $6 = 110_2$，小数部分 $0.5 = 0.1_2$，合起来是 $6.5_{10} = 110.1_2$。
2. **规格化（把小数点移到第一个 `1` 后面）**：$110.1_2 = 1.101_2 \times 2^2$。因为整数部分永远是隐含的 `1.`，只需把小数部分 `101` 填进 `frac` 高 3 位，后面补 20 个 `0`。
3. **计算移码 `exp` 与符号位 `s`**：真实指数 $E = 2$，加上偏置 `127` 得 `exp = 129 = 10000001_2`；负数故符号位 `s = 1`。
4. **拼出十六进制**：`1 | 10000001 | 10100000000000000000000` 按每 4 位一组转写，正是 **`0xC0D00000`**。

**为什么 `0.1f` 会变成 `0x3dcccccd`（`0.1 + 0.2 != 0.3`）？**
- 十进制的 `0.1` 转成二进制时是无限循环小数：`0.00011001100110011..._2`（即 $1.100110011..._2 \times 2^{-4}$）。
- `float` 的尾数只有 23 位可存，多余的循环位按**向偶数舍入（Round-to-Even）**规则在末位进 1，尾数变成 `0x4ccccd`，真实存储值其实是 `0.100000001490116119384765625`，从源头就不再是精确的 `0.1`。

### 2.3 精度间隔（ULP）卡死、结合律失效与渐进下溢

1. **为什么 `float` 累加到 `16777216.0f`（$2^{24}$）后 `+ 1.0f` 纹丝不动？**
   - `float` 有 24 位有效精度（隐含的 `1` + 23 位 `frac`）。
   - 当数值达到 $2^{24}$ 时，最低有效位代表的步长（**1 ULP**）等于 $2^{24-23} = 2.0$，下一个可表示的浮点数直接跳到了 `16777218.0f`。
   - 此时加 `1.0f` 得到 `16777217.0f`，恰好卡在 `16777216` 和 `16777218` 的正中间；IEEE 754 默认**向偶数舍入**（把末位拉成 `0`），于是结果被强行舍回 `16777216.0f`！
2. **为什么 `(1e8f + -1e8f) + 3.14f != 1e8f + (-1e8f + 3.14f)`？**
   - 浮点加减法必须先“对阶”（把较小数的指数对齐到较大数）。
   - 右边括号里 `-1e8f + 3.14f` 对阶时，`3.14` 的尾数需要右移大约 25 位，直接滑出了 `float` 仅有的 24 位精度窗口（**大数吃小数**），相加后仍是 `-1e8f`，再加 `1e8f` 就变成了 `0`！

### 2.4 大小端字节序与网络字节序

```mermaid
flowchart TD
    REG["32-bit 整数 0x12345678 (高字节 MSB = 0x12, 低字节 LSB = 0x78)"]

    subgraph LE["Little-Endian 小端序 (x86-64 / ARM64 主流主机: 低字节存低地址)"]
        direction TB
        LE0["0x1000: 0x78 (LSB)"] --> LE1["0x1001: 0x56"]
        LE1 --> LE2["0x1002: 0x34"]
        LE2 --> LE3["0x1003: 0x12 (MSB)"]
    end

    subgraph BE["Big-Endian 大端序 (TCP/IP 网络字节序: 高字节存低地址)"]
        direction TB
        BE0["0x1000: 0x12 (MSB)"] --> BE1["0x1001: 0x34"]
        BE1 --> BE2["0x1002: 0x56"]
        BE2 --> BE3["0x1003: 0x78 (LSB)"]
    end

    REG -->|"主机内存直接存储"| LE0
    REG -->|"htonl 网络字节序转换"| BE0
```

| 字节序模式 | `0x1000`（低地址） | `0x1001` | `0x1002` | `0x1003`（高地址） | 典型应用场景 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Little-Endian（小端序）** | **`0x78`** (LSB) | `0x56` | `0x34` | **`0x12`** (MSB) | x86-64、ARM64、RISC-V 主机内存 |
| **Big-Endian（大端序）** | **`0x12`** (MSB) | `0x34` | `0x56` | **`0x78`** (LSB) | TCP/IP 网络协议首部、人类十六进制阅读顺序 |

- **切记两个常见误区**：
  1. 大小端只改变**字节之间的顺序**，单个字节内部的 8 个比特顺序**绝不会反转**（`0x78` 还是 `0x78`，不会变成 `0x1E`）。
  2. 多字节的 `float`/`double` 同样受大小端影响！跨机器传输二进制协议时，整数用 `htonl`/`ntohl` 转大端，浮点数通常先 `bit_cast` 成 `uint32_t`/`uint64_t` 再做字节序转换。

> [!note]- 🔎 进阶拓展：非规格化数为什么指数是 $1 - \text{Bias}$ 而非 $-\text{Bias}$？
> - 最小的正规格化数是 `exp=1, frac=0`，数值为 $1.0 \times 2^{1-127} = 2^{-126}$。
> - 最大的正非规格化数是 `exp=0, frac=全1`，若按 $E = 1 - 127 = -126$ 计算，数值为 $(1 - 2^{-23}) \times 2^{-126}$。
> - 两者的 32 位整数编码刚好相差 1（`0x007FFFFF` 到 `0x00800000`），而数值也恰好只相差 1 个最小间隔 $2^{-149}$，实现了在 0 附近的平滑无断层衔接（渐进下溢）。

---

## 本章用到的头文件、系统调用与命令参数速查

### 头文件与 C++/POSIX 接口速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、关键参数与返回值（含失败/`-1`/`errno`） | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::bit_cast<To>(from)` | `<bit>`（**C++20**，跨平台） | 在 `sizeof(To) == sizeof(From)` 且均为可平凡复制类型时，零 UB 按比特重解释值，编译为单条寄存器指令 | C++17 无此接口，需用 `std::memcpy(&to, &from, sizeof(to))`；禁止用 `*(uint32_t*)&f` 强转（违反严格别名） |
| `std::endian` | `<bit>`（**C++20**，跨平台） | 枚举类，比较 `std::endian::native == std::endian::little` 可在编译期判定主机字节序 | 还有 `std::endian::big`；C++23 `<bit>` 新增 `std::byteswap` |
| `uint32_t` / `uint8_t` / `int64_t` | `<cstdint>`（C++11，跨平台） | 固定位宽整数类型；允许通过 `uint8_t*`/`unsigned char*`/`std::byte*` 读取任意对象的底层字节 | 读字节流不会违反 Strict Aliasing，但 `int32_t*` 读取 `float` 会违反 |
| `std::numeric_limits<float>::denorm_min()` / `infinity()` / `quiet_NaN()` | `<limits>`（C++98，跨平台） | 分别返回最小正非规格化数（$2^{-149}$）、正无穷 `+Inf`、安静非数值 `NaN`（`NaN != NaN`） | 还有 `epsilon()`（1.0 附近的 1 ULP 间隔）；浮点 `min()` 是最小正规格化数而非负无穷 |
| `std::setw(n)` / `std::setfill(c)` / `std::left` / `std::hex` / `std::dec` / `std::fixed` | `<iomanip>` / `<ios>`（C++98，跨平台） | 控制流输出宽度、填充字符、对齐、进制与定点小数格式；注意 `setw` 仅对**紧随其后的一项**生效 | `hex`/`setfill`/`fixed`/`left` 均为粘性状态，打印完十六进制记得用 `std::dec` 与 `std::setfill(' ')` 复位 |
| `std::fabs(x)`（踩坑示例提及） | `<cmath>`（C++98，跨平台） | 计算浮点数绝对值，返回与参数同精度的非负值（`NaN` 仍返回 `NaN`） | 浮点判等需结合绝对容差与相对容差，不能只写固定 `1e-6`；切忌用 `std::abs(int)` 截断小数 |
| `htonl(hostlong)` / `ntohl(netlong)`（正文与追问提及） | `<arpa/inet.h>`（Linux/POSIX）；Windows 为 `<winsock2.h>` 链接 `ws2_32` | 32 位主机序与网络大端序互转（Host TO Network Long / Network TO Host Long），无失败返回值 | 16 位用 `htons`/`ntohs`；64 位 Linux 用 `htobe64`/`be64toh`（`<endian.h>`）；传输 `float` 先 `bit_cast<uint32_t>` 再 `htonl` |
| `std::cout` | `<iostream>`（C++98，跨平台） | 标准输出流，用于打印 IEEE 754 字段拆解、精度丢失及字节序结果 | 配合 `'\n'` 避免不必要刷新 |

### 命令与参数拆解表

| 命令 / 参数 | 作用与关键说明 |
| :--- | :--- |
| `mkdir -p ~/cs-lab/csapp-02` | 创建目录；`-p` 递归创建不存在的父目录且已存在时不报错 |
| `cd ~/cs-lab/csapp-02` | 切换当前工作目录至实验目录 |
| `g++ -std=c++20 -O2 -Wall -Wextra exp1_ieee754_bits.cpp -o exp1` | `-std=c++20`：`std::bit_cast` 与 `std::endian` 必需；`-O2`：二级优化；`-Wall -Wextra`：开启全面警告；`-o exp1`：指定输出文件名 |
| `-ffast-math`（踩坑提及） | 激进放松 IEEE 754 规则（假设无 `NaN`/`Inf`、允许重排结合律），会导致 `x != x` 被折叠成 `false` 并可能污染进程 MXCSR |
| `./exp1` / `./exp2` / `./exp3` | 运行当前目录下对应编译产物 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

我们把实验拆成 **3 个独立的小程序**，每一步都只做一件清晰的事。

### 步骤 0：创建并进入实验目录

1. 创建实验工作目录：

```bash
mkdir -p ~/cs-lab/csapp-02
```

2. 切换到该目录：

```bash
cd ~/cs-lab/csapp-02
```

---

### 实验 1：用 C++20 `std::bit_cast` 拆解 7 类 IEEE 754 编码

通过 `std::bit_cast` 零成本把 `float` 的 32 个比特原样读进 `uint32_t`，亲眼验证 `-6.5f`、`0.1f`、`±0.0f`、非规格化数、`+Inf` 和 `NaN` 的三字段编码。

#### 步骤 1.1：编写 `exp1_ieee754_bits.cpp`

```cpp
#include <bit>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <limits>

void inspect_float(const char* name, float f) {
    uint32_t bits = std::bit_cast<uint32_t>(f); // 零未定义行为，编译为单条寄存器传送
    uint32_t s = (bits >> 31) & 1u;             // 最高位：符号位
    uint32_t e = (bits >> 23) & 0xFFu;          // 中间 8 位：移码阶码 (Bias=127)
    uint32_t m = bits & 0x7FFFFFu;              // 低 23 位：尾数 frac

    std::cout << std::left << std::setw(11) << name
              << " | hex=0x" << std::hex << std::setw(8) << std::setfill('0') << bits
              << std::dec << std::setfill(' ')
              << " | s=" << s << " exp=" << std::setw(3) << e
              << " frac=0x" << std::hex << m << std::dec << '\n';
}

int main() {
    inspect_float("-6.5f", -6.5f);
    inspect_float("0.1f", 0.1f);
    inspect_float("+0.0f", 0.0f);
    inspect_float("-0.0f", -0.0f);
    inspect_float("denorm_min", std::numeric_limits<float>::denorm_min());
    inspect_float("+Inf", std::numeric_limits<float>::infinity());
    inspect_float("NaN", std::numeric_limits<float>::quiet_NaN());
    return 0;
}
```

#### 步骤 1.2：编译并运行

1. 编译源码：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_ieee754_bits.cpp -o exp1
```

- **参数逐个解释**：`-std=c++20` 启用 C++20 才支持的 `std::bit_cast`；`-O2` 开启二级优化；`-Wall -Wextra` 开启全量告警；`-o exp1` 指定输出文件名。

2. 运行 `exp1`：

```bash
./exp1
```

- **预期输出**：
```text
-6.5f       | hex=0xc0d00000 | s=1 exp=129 frac=0x500000
0.1f        | hex=0x3dcccccd | s=0 exp=123 frac=0x4ccccd
+0.0f       | hex=0x00000000 | s=0 exp=  0 frac=0x0
-0.0f       | hex=0x80000000 | s=1 exp=  0 frac=0x0
denorm_min  | hex=0x00000001 | s=0 exp=  0 frac=0x1
+Inf        | hex=0x7f800000 | s=0 exp=255 frac=0x0
NaN         | hex=0x7fc00000 | s=0 exp=255 frac=0x400000
```
- **关键字段解读**：`-6.5f` 与手算 `0xc0d00000` 一字不差；`+0.0f` 与 `-0.0f` 只有最高位 `s` 不同；`+Inf` 和 `NaN` 的 `exp` 同为 `255`，区别仅在于 `frac` 是否非零。

---

### 实验 2：验证“大数吃小数”与 $2^{24}$ 精度卡死临界点

#### 步骤 2.1：编写 `exp2_precision_loss.cpp`

```cpp
#include <iostream>

int main() {
    float a = 1e8f, b = -1e8f, c = 3.14f;
    std::cout << "(1e8 + -1e8) + 3.14 = " << ((a + b) + c) << '\n';
    std::cout << "1e8 + (-1e8 + 3.14) = " << (a + (b + c)) << '\n';

    float f_even = 16777216.0f; // 2^24：末位二进制是 0（偶数）
    float f_odd  = 16777218.0f; // 2^24 + 2：末位二进制是 1（奇数）
    std::cout << std::fixed;
    std::cout << "16777216.0f + 1.0f  = " << (f_even + 1.0f) << '\n';
    std::cout << "16777218.0f + 1.0f  = " << (f_odd + 1.0f) << '\n';
    return 0;
}
```

#### 步骤 2.2：编译并运行

1. 编译源码：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_precision_loss.cpp -o exp2
```

2. 运行 `exp2`：

```bash
./exp2
```

- **预期输出**：
```text
(1e8 + -1e8) + 3.14 = 3.14
1e8 + (-1e8 + 3.14) = 0
16777216.0f + 1.0f  = 16777216.000000
16777218.0f + 1.0f  = 16777220.000000
```
- **关键解读**：同样加 `1.0f`，`16777216` 被向偶数舍回原地，而末位是奇数的 `16777218` 加 `1.0f` 却直接跳到了 `16777220`！这正是 IEEE 754 默认“向偶数舍入”的铁证。

---

### 实验 3：C++20 `std::endian` 检测与内存字节逐个观测

#### 步骤 3.1：编写 `exp3_endianness.cpp`

```cpp
#include <bit>
#include <cstdint>
#include <iomanip>
#include <iostream>

int main() {
    std::cout << "Native endianness: "
              << (std::endian::native == std::endian::little ? "Little-Endian" : "Big-Endian")
              << '\n';

    uint32_t val = 0x12345678u;
    // C++ 标准明确允许通过 uint8_t* / std::byte* 读取任意对象的底层字节，不违反 Strict Aliasing
    const auto* bytes = reinterpret_cast<const uint8_t*>(&val);

    std::cout << "Bytes of 0x12345678 (low addr -> high addr): ";
    for (int i = 0; i < 4; ++i) {
        std::cout << "0x" << std::hex << std::setw(2) << std::setfill('0')
                  << static_cast<int>(bytes[i]) << ' ';
    }
    std::cout << '\n';
    return 0;
}
```

#### 步骤 3.2：编译并运行

1. 编译源码：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_endianness.cpp -o exp3
```

2. 运行 `exp3`：

```bash
./exp3
```

- **预期输出（x86-64 / ARM64 主机）**：
```text
Native endianness: Little-Endian
Bytes of 0x12345678 (low addr -> high addr): 0x78 0x56 0x34 0x12 
```
- **关键解读**：低地址索引 `bytes[0]` 存放的是最低有效字节 `0x78`，高地址 `bytes[3]` 存放的是最高有效字节 `0x12`，一目了然。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：金融金额用 `double` 或用固定阈值 `1e-6` 做判等

```cpp
// ❌ 错误写法：0.1+0.2 != 0.3；数值到达 1e12 时，1 ULP 已经大于 1e-4，固定 1e-6 阈值彻底失效！
double total = 0.1 + 0.2;
bool eq(double a, double b) { return std::fabs(a - b) < 1e-6; }

// ✅ 正确写法：货币存最小整数单位（分/毫）；科学计算判等结合绝对容差与相对容差
int64_t total_cents = 10 + 20;
bool nearly_equal(double a, double b, double rel = 1e-9, double abs = 1e-12) {
    double diff = std::fabs(a - b);
    return diff <= abs || diff <= rel * std::max(std::fabs(a), std::fabs(b));
}
```

### 4.2 踩坑 2：用 `*(uint32_t*)&f` 强转指针或用 `union` 提取浮点比特

```cpp
// ❌ 错误写法：违反 C++ Strict Aliasing（严格别名）规则，-O2 下编译器可能重排指令或读出过期寄存器值！
uint32_t float_to_bits_ub(float f) { return *(uint32_t*)&f; }

// ✅ 正确写法：C++20 用 std::bit_cast（旧标准用 std::memcpy），编译器优化成单条 movd 指令且零 UB
uint32_t float_to_bits_safe(float f) { return std::bit_cast<uint32_t>(f); }
```

### 4.3 踩坑 3：开了 `-ffast-math` 后还用 `x != x` 判断 `NaN`

```cpp
// ❌ 错误写法：编译开启 -ffast-math 后，编译器假设程序绝不出现 NaN，直接把 x != x 优化折叠为 false！
bool is_nan_bad(float x) { return x != x; }

// ✅ 正确写法：业务代码避免全局 -ffast-math；若需绝对可靠检测 NaN，按位检查阶码与尾数
bool is_nan_bitwise(float x) {
    uint32_t b = std::bit_cast<uint32_t>(x);
    return ((b >> 23) & 0xFFu) == 0xFFu && (b & 0x7FFFFFu) != 0u;
}
```

---

## 五、自测与面试追问

1. **精度卡死**：为什么 `float` 累加到 `16777216`（$2^{24}$）后，每次 `+ 1.0f` 却永远停在原地？
2. **并发抖动**：多线程并行对一个大型 `float` 数组求和时，为什么每次跑出来的末几位结果可能略有差异？
3. **跨端通信**：网络编程中为什么要调用 `htonl` / `ntohl`？小端机器发送一个 `float` 给大端机器时该怎么处理？

> [!tip]- 💡 点击查看解析
> 1. **精度卡死原理**：
>    - `float` 只有 24 位有效精度（1 位隐含 `1` + 23 位 `frac`）。
>    - 到达 $2^{24}$ 后，最低有效位间隔 1 ULP 变成 `2.0f`，与 `16777216.0f` 相邻的下一个数是 `16777218.0f`。
>    - 加 `1.0f` 恰好落在两数正中点，向偶数舍入将其拉回末位为 `0` 的 `16777216.0f`。
> 2. **并发求和抖动原理**：
>    - 浮点加法**不满足结合律**（`(a + b) + c` 与 `a + (b + c)` 的对阶舍入时机不同）。
>    - 多线程每次调度完成和归约累加的先后顺序不固定，导致末位舍入误差有轻微差异；要求严格位级复现时需固定归约顺序或使用 Kahan 补偿求和。
> 3. **跨端传输处理**：
>    - 网络协议（TCP/IP）规定统一使用大端序，而 x86/ARM64 主机大多是小端序，不转换会把 `0x12345678` 读成 `0x78563412`。
>    - 发送 `float` 时，先用 `std::bit_cast<uint32_t>(f)` 转为 32 位无符号整数，再调用 `htonl` 转大端发送，接收端逆序 `ntohl` + `std::bit_cast<float>`。

---

## 六、本课通关打卡

- [ ] 能不查表把 `-6.5` 手算编码成 `0xC0D00000`，并解释阶码为何用移码以及非规格化数指数为何是 $1 - \text{Bias}$。
- [ ] 已在本地独立编译运行 `exp1`、`exp2`、`exp3`，亲眼验证 `16777216.0f + 1.0f` 卡死、`16777218.0f + 1.0f` 进位以及小端字节排布。
- [ ] 熟练掌握 `std::bit_cast`、`std::endian`、`htonl`/`ntohl` 及绝对+相对混合容差判等的工业级写法。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CSAPP-01_整数补码位运算与溢出边界]]
- **下一课**：[[CSAPP-03_x86-64寄存器寻址与Godbolt汇编对照]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: ENG-01
title: 编译链接四阶段与nm/objdump符号透视
aliases:
  - ENG-01
  - 编译链接四阶段
  - nm与objdump符号透视
module: 01_Linux与工程工具链 / 02_编译链接与调试器
source_books:
  - "MIT Missing Semester: Compiling & Debugging"
  - "CS:APP 3e Ch.7 Linking"
  - "GCC & GNU Binutils Manual"
prerequisites:
  - "[[OS-02_进程API正交设计fork_exec_wait_pipe|SH-03]]"
status: todo
estimated_minutes: 40
tags:
  - engineering
  - compiler
  - linker
  - elf
  - binutils
---

# ENG-01：编译链接四阶段与 `nm` `objdump` 符号透视

> [!abstract] 本课定位
> - **核心目标**：一次讲透源码变可执行程序的四阶段流水线、ELF `.o` 目标文件的符号表与重定位填坑机制、C++ 名字修饰与 `extern "C"`，让你面对任何编译报错或链接期 `undefined reference` 都能一眼定位阶段与根因。
> - **先修**：[[OS-02_进程API正交设计fork_exec_wait_pipe|SH-03]]
> - **延伸阅读**：库打包与动态加载见 [[ENG-03_静态库与动态库制作及链接排错]]；底层 GOT 与 PLT 见 [[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]]；更多参数见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。
> - **上一课**：[[LNX-10_SSH密钥免密与网络排错工具]] ｜ **下一课**：[[ENG-02_头文件卫哨翻译单元与ODR规则]]

---

## 一、为什么把“源码变程序”拆成编译与链接两半？

日常写小程序敲一句 `g++ main.cpp -o app` 就能出结果，但真实工程动辄有上千个 `.cpp`。如果每次改一行注释都要把全部源码揉在一起从头翻译，构建一次就要等半小时。

为了实现**“改一个文件只重编这一个文件”的增量构建**，工具链把构建过程劈成两段：

- **前三阶段（单文件孤岛式处理）**：每个 `.cpp` 独自走完预处理、编译、汇编，产出各自的 `.o` 目标文件。遇到定义在别的文件里的函数，只要有前置声明，就先在 `.o` 里打一张**欠条（未定义符号 `U`）**，机器码跳转偏移先填全零 `00 00 00 00`。
- **第四阶段（链接器统一平账）**：只改 `main.cpp` 就只重编 `main.o`，其余 999 个 `.o` 原封不动。最后由链接器 `ld` 把所有 `.o` 和库拼起来，核对每一张欠条与真实定义（`T` `D` `B`），再把真实偏移回填进全零占位。

```mermaid
flowchart TD
    SRC["源码 (.cpp)"] -->|"g++ -E (预处理器 cpp)"| PP["预处理文本 (.ii)"]
    PP -->|"g++ -S (编译器 cc1plus)"| ASM["汇编代码 (.s)"]
    ASM -->|"g++ -c (汇编器 as)"| OBJ["目标文件 (.o ELF)"]
    OBJ -->|"g++ (链接器 ld)"| BIN["可执行文件 (app ELF)"]
    LIB["静态库 .a / 动态库 .so"] --> BIN
```

---

## 二、四阶段逐段拆解与报错一秒归属

### P099

把流水线每一段的输入、输出、工具和边界拆开记牢：

- **阶段 1：预处理（`cpp`，参数 `-E`，产出 `.ii` 文本）**
  - 删除注释；递归把 `#include` 头文件全文复制粘贴进来；展开 `#define` 宏；裁剪 `#if` `#ifdef` 条件编译块。
  - **关键边界**：预处理器**不懂 C++ 语法**。就算缺分号或类型写错，`-E` 依然能顺利通过。
  - **常见命令**：`g++ -std=c++20 -E main.cpp -o main.ii`（`-std=c++20` 指定标准，`-E` 在预处理后停下，`-o` 指定输出文件）。
- **阶段 2：编译（`cc1plus`，参数 `-S`，产出 `.s` 汇编文本）**
  - 做词法分析、语法分析、类型检查和优化（如 `-O2`），把 C++ 翻译成目标架构汇编指令（x86-64 或 ARM64）。
  - **关键产出**：为函数生成经名字修饰后的唯一符号标签（见下节）。
  - **常见命令**：`g++ -std=c++20 -S main.cpp -o main.s`（`-S` 在生成汇编后停下）。
- **阶段 3：汇编（`as`，参数 `-c`，产出 `.o` ELF 可重定位目标文件）**
  - 把汇编助记符翻译成二进制机器码，打包成 `.o` 目标文件。
  - **为什么还不能直接运行？** 因为外部函数地址尚未知晓，调用指令先写全零占位，同时在重定位表 `.rela.text` 里记一笔“这里待填入某符号地址”；另外也没有启动代码（CRT）去初始化运行环境并调用 `main`。
  - **常见命令**：`g++ -std=c++20 -c main.cpp -o main.o`（`-c` 只编译汇编不链接）。
- **阶段 4：链接（`ld`，不带 `-E` `-S` `-c`，产出可执行文件或库）**
  - **Pass 1 符号决议**：汇总所有 `.o` 与库的符号表，把每张 `U` 欠条配对到唯一定义。找不到报 `undefined reference`，出现多份强定义报 `multiple definition`。
  - **Pass 2 地址重定位**：合并各 `.o` 同类段并分配虚拟地址，扫描重定位表，算出真实跳转偏移覆写全零占位。

### 一张表秒判报错发生在哪个阶段

| 典型报错关键词 | 发生阶段 | 先查什么 |
| :--- | :--- | :--- |
| `No such file or directory`（`#include` 处） | 预处理 | `-I` 搜索路径 文件名大小写 相对路径基准 |
| `was not declared` `expected ';'` 类型不匹配 | 编译 | 是否漏包含头文件 拼写与签名 `-std=` 标准版本 |
| `undefined reference to ...` | 链接 | 漏传 `.o` 静态库顺序 `static` 隐藏 C/C++ 缺 `extern "C"` |
| `multiple definition of ...` | 链接 | 头文件误放非 `inline` 函数或全局变量定义 |
| `cannot open shared object file` 或缺 DLL | 运行时加载 | 动态库搜索路径（Linux 查 `ldd` `rpath`；Windows 查同目录或 `PATH`） |

---

## 三、目标文件 `.o` 内部分段与 `nm` `objdump` 透视

### 1. ELF 常见四大段（面试必答）

- **`.text`**：只读可执行的机器指令代码（多进程运行同一程序可共享同一份物理页）。
- **`.rodata`**：只读常量数据，例如字符串字面量 `"hello"` 和不可修改的全局常量。
- **`.data`**：已初始化且**非零**的全局和 `static` 静态变量，初始值直接占磁盘文件字节。
- **`.bss`**：未初始化或**全零初始化**的全局和 `static` 静态变量。ELF 在磁盘上**只记总长度，不存实际零字节**，加载到内存时再统一映射到零页。

**面试经典对比**：`int big[10000000];` 编出的目标文件只有约 1 KB（`.bss`）；只要改成 `int big[10000000] = {1};`，哪怕只初始化第 1 个元素，整个数组也会进入 `.data`，磁盘体积立刻暴涨到约 40 MB。函数内普通非 `static` 局部变量运行时分配在**栈**上，不占 ELF 静态段体积。

### 2. `nm` 符号类型：大小写决定链接命运

`nm`（查看目标文件符号表）的字母**严格区分大小写**：**大写是全局外部可见，小写是当前 `.o` 内部私有（`static` 或匿名命名空间）**。

```bash
nm -C math_demo.o    # -C (--demangle) 把 C++ 修饰名还原成人类可读签名
```

| 符号 | 含义 | 典型对应代码 | 常见用途 |
| :---: | :--- | :--- | :--- |
| `T` `t` | 代码段 `.text` 已定义函数（全局 局部） | `int add()` `static void helper()` | 看到小写 `t` 说明别的文件链接不到它 |
| `U` | 未定义符号（外部欠条） | 声明并调用了外部 `foo()` | 链接器必须从其他 `.o` 或库里找到兑现者 |
| `D` `d` | `.data` 已初始化非零全局 静态变量 | `int g_init = 7;` | 占磁盘文件体积 |
| `B` `b` | `.bss` 未初始化或全零全局 静态变量 | `int g_uninit;` | 磁盘不占实际字节 |
| `R` `r` | `.rodata` 只读常量 | `"hello"` | 防止运行期误改触发段错误 |
| `W` `V` | 弱符号（函数 对象） | `inline` 函数与模板实例化 | 多 `.o` 并存时由链接器自动去重合并 |

### 3. `objdump`、`size` 与 `c++filt`：看清重定位填坑现场

- **`objdump -dr -M intel math_demo.o`**：`-d` 反汇编 `.text` 代码段，`-r` 把重定位账单内嵌打印在指令下方，`-M intel` 用易读的 Intel 语法（目标在左源在右）。
  - 链接前看到的指令是 `e8 00 00 00 00`，下方紧跟 `R_X86_64_PLT32 _Z12external_symi-0x4`（待填坑坐标）。
  - 链接完成后反汇编最终程序 `app`，这 4 个 `00` 已被改写为真实的小端序相对偏移（如 `e8 bd ff ff ff`）。
- **`size math_demo.o`**：直接打印 `.text` `.data` `.bss` 字节大小，一眼辨别大数组进了 `.data` 还是 `.bss`。
- **`c++filt _Z7cpp_addii`**：把终端报错里晦涩的修饰名还原成 `cpp_add(int, int)`。

> [!note]- 可选补充：链接器相对偏移公式 `S + A - P` 与 `-flto` 了解
> - x86-64 `call rel32`（操作码 `e8`）按 `下一条指令地址 + rel32` 跳转。链接器按 `S + A - P` 计算：`S` 为目标函数地址，`A` 为加数（通常 `-4`），`P` 为重定位槽地址，小端序写入 4 字节补码。
> - 默认跨 `.cpp` 无法内联函数体，因为单文件编译看不见对方源码；开启 `-flto`（链接期优化）会把中间表示留在 `.o` 里，推迟到链接阶段再做跨文件内联优化。

---

## 四、C++ 名字修饰、`extern "C"` 与构建标签

### P062

为什么 C++ 目标文件里的函数名会变成 `_Z7cpp_addii`？

因为 C++ 支持**函数重载、命名空间和类成员函数**。如果两个 `cost(int)` 和 `cost(double)` 在符号表里都叫 `cost`，链接器根本分不清。编译器按 Itanium ABI 规则把名字和参数类型编码进符号（例如 `_Z` + 长度 + 函数名 + 类型缩写 `i`/`d`/`v`），既允许重载共存，又顺带拦住了跨文件函数参数签名写错。

**关键边界（C 语言不修饰名字）**：C 语言没有重载，符号名就是原名。C++ 调 C 库或给 C 导出接口时，必须用 `extern "C"` 统一链接名；且**`extern "C"` 不能直接导出同名重载集**，需要给每个重载分别写不同名字的包装函数。

```cpp
// demo.cpp：展示同名重载与 C 链接包装器的共存方式
#include <cassert> // 提供运行期断言 assert()（仅在未定义 NDEBUG 时生效）

// 两个同名重载函数：C++ 会修饰出不同的底层符号（例如 _Z4costi 与 _Z4costd）
int cost(int x) { return x / 2; }
double cost(double x) { return x + 0.5; }

// extern "C" 关闭名字修饰，让符号表里只导出干净的 cost_int
// 注意：它只改变符号命名与链接约定，函数体内部依然可以使用完整 C++ 特性
extern "C" int cost_int(int x) {
    return cost(x); // 内部照常按 C++ 重载规则选中 int 版本
}

int main() {
    assert(cost_int(2) == 1);
    assert(cost(2.0) == 2.5);
    return 0;
}
```

**双端通用头文件标准写法**（让同一份头文件同时被 `gcc` 和 `g++` 包含）：

```cpp
// calc.h：供 C 和 C++ 共同包含的接口头
#pragma once
#ifdef __cplusplus   // 只有 C++ 编译器会预定义 __cplusplus 宏
extern "C" {
#endif

int calc_sum(int a, int b);

#ifdef __cplusplus
}
#endif
```

**易错警告**：全局变量名**不做类型修饰**。如果 `a.cpp` 定义 `int g_count = 1;`，`b.cpp` 误写 `extern double g_count;`，链接器不会报错，运行期直接按错误宽度读破内存。跨文件共享应统一通过公共头文件声明。

### P104

**`gcc` vs `g++` 驱动差异**：编译单 `.cpp` 生成 `.o` 时两者前端都会识别后缀；但**最终链接阶段**，`g++` 会自动在后台向 `ld` 补上 `-lstdc++ -lm` 等 C++ 标准库，而 `gcc` 默认只链 C 运行库 `libc`。只要工程里有一个 C++ `.o`，最终链接必须用 `g++`（或 `clang++`）。

### P092

**确认运行的是刚编好的程序**：用 `-D` 在预处理期把构建编号写死进程序，配合文件哈希识别旧产物。

```bash
g++ -std=c++20 -DBUILD_ID=11 main.cpp -o app11   # -D 在预处理期定义宏 BUILD_ID=11
```

- 宏在预处理阶段就替换为字面量，**运行后修改同名环境变量不会改变已编译程序的行为**。
- 当遇到“改了代码却好像没生效”时，核对实际启动的可执行文件路径、构建时间戳或哈希（Linux 用 `sha256sum app11`，Windows PowerShell 用 `Get-FileHash app11.exe`）。

### P098

**工具链与标准库身份排查**：编译器只负责语法检查与机器码生成，标准库提供头文件模板与预编译运行时。混搭环境可能出现语法能过但某个标准库头缺失。

```bash
g++ -v main.cpp -o app                    # 打印实际调用的子工具、目标平台与头文件搜索路径
g++ -### main.cpp -o app                  # 只打印将执行的子命令，不真正编译
g++ -std=c++20 -dM -E -x c++ /dev/null    # 导出当前标准模式下的全部预定义宏
```

- `-dM -E` 导出预定义宏，可核对 `__cplusplus`（语言版本）、`__GNUC__` `__clang__` `_MSC_VER`（兼容模式下可能同时定义多个厂商宏，不能盲目互斥判断）。

### P100

**标准库特性探测与兼容回退（C++20）**：支持某语言标准不代表该版本标准库特性 macro 齐全，可配合特性测试宏和 `static_assert` 做编译期校验。

```cpp
#include <bit>     // C++20 提供 std::popcount（统计无符号整数二进制中 1 的个数）
#include <cassert> // assert

// 回退实现：不写死 32 位，无符号右移自动适配任意 unsigned 位宽
int count_bits_fallback(unsigned n) {
    int count = 0;
    while (n != 0u) {
        count += static_cast<int>(n & 1u); // 取最低位是否为 1
        n >>= 1;                           // 逻辑右移一位，直到全部清零
    }
    return count;
}

int main() {
    static_assert(__cpp_lib_bitops >= 201907L); // 编译期确认标准库提供 bitops
    assert(count_bits_fallback(13u) == std::popcount(13u) && std::popcount(13u) == 3);
    return 0;
}
```

### P101

> [!note]- 可选补充：Clang 与 LLVM IR（了解即可）
> `clang++` 可用 `-S -emit-llvm` 输出中间表示（`.ll` 文本）观察优化前后的指令变化：
> ```bash
> clang++ -std=c++20 -O0 -S -emit-llvm demo.cpp -o raw.ll
> clang++ -std=c++20 -O2 -S -emit-llvm demo.cpp -o opt.ll
> ```
> 例如无符号 `n * 8u`（按模回绕、无 UB 假设）在 `-O2` 下通常会折叠为左移 `shl`。

### P103

> [!note]- 可选补充：Windows MSVC `cl` 与数据模型差异（了解即可）
> 在已配置的 Visual Studio 开发者终端中，MSVC 驱动名为 `cl`：
> ```powershell
> cl /EHsc /std:c++20 /W4 /Zi main.cpp /Fe:main.exe /link /DEBUG
> ```
> `/EHsc` 指定 C++ 异常处理模型，`/W4` 开高等级警告，`/Zi` 与 `/DEBUG` 生成 PDB 调试符号，`/Fe:` 指定输出名。Windows x64（LLP64）中 `long` 仍是 4 字节而指针是 8 字节；Linux x86-64（LP64）中 `long` 与指针均为 8 字节。跨模块传递 STL 对象需确保编译器与运行库配置一致。

### P105

> [!note]- 可选补充：Windows MinGW 部署与 DLL 依赖检查（了解即可）
> 若 MinGW 编译的 `.exe` 在开发者终端能跑、换到干净目录却启动失败，多半是依赖 `PATH` 中的运行库 DLL。可用 `g++ -dumpmachine` 确认目标三元组，用 `objdump -p app.exe` 搜索 `DLL Name` 查看直接导入的 DLL 清单。

---

## 五、常用 `g++` 构建参数与高频踩坑（错对同框）

### 1. 日常 Debug 与 Release 黄金参数

```bash
# Debug：关闭优化防变量变 <optimized out>，-g3 含宏信息，开启实用告警
g++ -std=c++17 -O0 -g3 -Wall -Wextra -Wshadow -Wnon-virtual-dtor -o app_dbg main.cpp

# Release：常规发布推荐 -O2，-DNDEBUG 让 assert 失效，保留告警开关
g++ -std=c++17 -O2 -DNDEBUG -Wall -Wextra -o app_rel main.cpp
```

- **常用警告**：`-Wall` `-Wextra`（基础与未使用参数、有符号无符号混比）、`-Wconversion`（隐式窄化）、`-Wshadow`（变量遮蔽）、`-Wnon-virtual-dtor`（多态基类缺虚析构）、`-Werror`（CI 把警告升为错误）。不要用 `-w` 关掉全部警告。
- **优化级别**：`-O0` 调试最佳；`-Og` 兼顾调试与轻度优化；`-O2` 发布首选；`-O3` 激进展开可能增大指令缓存压力；`-Os` 优体积；`-Ofast` 放宽标准合规需慎用。

### 2. 三大经典链接错误（错对同框）

```bash
# 错 1：用 gcc 链接含 std::cout 的 C++ 目标文件，报大串 libstdc++ 未定义
gcc main.o math_demo.o -o app
# 对：只要有 C++ 目标文件，最终链接必须用 g++
g++ main.o math_demo.o -o app

# 错 2：静态库写在依赖方 .o 左边（ld 从左向右单遍扫描，错过欠条）
g++ -L. -lmath main.o -o app
# 对：依赖方放左边，被依赖的静态库放右边
g++ main.o -L. -lmath -o app
```

```cpp
// 错 3：跨文件被调用的函数误加了 static，符号从大写 T 降级成小写 t
static int external_sym(int x) { return x + 10; } // 其他 .o 链接时报 undefined reference

// 对：需要被其他翻译单元调用的函数去掉 static，并在公共头文件声明
int external_sym(int x) { return x + 10; }
```

### 3. 遇到 `undefined reference` 的四步排查清单

1. **查编译输入**：实现该函数的 `.cpp` 有没有漏进 `g++` 命令或 `CMakeLists.txt`。
2. **用 `nm -C` 查产物**：对应 `.o` 或 `.a` 里有没有大写 `T`（如果看到小写 `t`，说明误加了 `static` 或放进匿名命名空间）。
3. **逐字符核对签名与语言链接**：比对 `const` 引用 `namespace` 是否一致；C/C++ 混编是否漏了 `extern "C"`。
4. **查库顺序**：若符号在 `.a` 里，确保调用方 `.o` 在左、`-lxxx` 在右。

---

## 六、记忆锚点速记卡

- **四阶段口诀**：`-E` 贴文本（`.ii`） → `-S` 出汇编（`.s`） → `-c` 变目标（`.o`，打欠条 `U` 填全零） → `ld` 平账填偏移。
- **排错三件套**：`nm -C` 看 `T` `t` `U` `D` `B` `W`；`objdump -dr -M intel` 看汇编与重定位占位；`c++filt` 还原修饰名。
- **两个易混点**：`extern "C"` 只改链接名不改语法且不能重载；`.bss` 记长度不占盘，`.data` 非零初值实打实占盘。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 源码到可执行程序经历哪四个阶段？各阶段输出什么以及对应哪个 `g++` 参数？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 预处理（`-E` → `.ii` 文本）、编译（`-S` → `.s` 汇编文本）、汇编（`-c` → `.o` ELF 目标文件）、链接（不加上述参数 → 可执行文件或库）。预处理不做语法检查；语法类型错误发生在编译阶段；`undefined reference` 与 `multiple definition` 发生在链接阶段。

### 2. [易混辨析] 什么是 C++ 名字修饰（Name Mangling）？它和 `extern "C"` 有什么关系？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 为了支持函数重载和命名空间，C++ 会把函数名和参数类型编码进底层符号名（如 `_Z7cpp_addii`），C 语言不修饰。`extern "C"` 关闭 C++ 的名字修饰用于 C/C++ 混编（头文件里用 `#ifdef __cplusplus` 包裹），但它只影响链接约定不把函数体变成 C 语法，也不能直接导出重载集。

### 3. [基础必答] ELF 的 `.text` `.rodata` `.data` `.bss` 各存什么？为何 `int a[10000000];` 改写成 `= {1}` 体积暴涨？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `.text` 存只读可执行指令，`.rodata` 存只读常量，`.data` 存已初始化非零全局 静态变量，`.bss` 存未初始化或全零全局 静态变量。`.bss` 在磁盘只记录总长度不存零字节，一旦有元素非零就整块进入 `.data`，磁盘必须实打实存下 40 MB。局部变量在运行期栈上，不占 ELF 静态段。

### 4. [易混辨析] `nm` 输出的 `T` `t` `D` `B` `U` `W` 分别代表什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 大写全局外部可见，小写仅当前 `.o` 私有。`T` `t` 是 `.text` 代码段函数，`D` 在 `.data`，`B` 在 `.bss`，`U` 是未定义外部引用欠条，`W` 是弱符号（如 `inline` 函数与模板实例化）。排查时务必加 `-C` 反修饰可读签名。

### 5. [机制追问] 链接器在合并 `.o` 时主要完成哪两件工作？为什么 `g++ -c` 漏了函数定义也不报错？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 一是符号决议（将所有 `U` 欠条配对到唯一强定义或弱符号），二是地址重定位（合并同类段分配最终虚拟地址，并把机器码里的全零占位改写为真实偏移）。`g++ -c` 只走到汇编阶段未启动链接器，只要有声明就能通过类型检查并先记 `U` 欠条。

### 6. [排错高频] 工程报 `undefined reference to 'Foo::bar(int)'`，你的四步排查顺序是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> ① 查实现 `.cpp` 是否漏进构建列表；② 用 `nm -C` 查 `.o` `.a` 里有没有大写 `T`（防误加 `static` 变成小写 `t`）；③ 核对声明与实现的 `const` 引用 命名空间及 `extern "C"` 是否完全一致；④ 查静态库顺序是否把依赖方放在左边、`-lxxx` 放在右边。

### 7. [易混辨析] 为什么链接 C++ `.o` 时不能用 `gcc`？为什么 `extern "C"` 包装函数能调重载？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `gcc` 在链接阶段默认不自动追加 `-lstdc++` `-lm` 等 C++ 标准库，而 `g++` 会自动补齐。`extern "C"` 只是给外部提供无修饰的唯一函数名入口，函数体内部依然遵循 C++ 语法和重载决议规则，可安全调用目标重载。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |
| Q7 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LNX-10_SSH密钥免密与网络排错工具]]
- **下一课**：[[ENG-02_头文件卫哨翻译单元与ODR规则]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

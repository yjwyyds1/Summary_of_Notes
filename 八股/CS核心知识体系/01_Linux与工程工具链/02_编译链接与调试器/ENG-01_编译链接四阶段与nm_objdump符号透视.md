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

# ENG-01：编译链接四阶段与nm/objdump符号透视

> [!abstract] 🧭 本课定位
> 学完本课你将看穿源码变可执行文件的四阶段流水线，理解目标文件 `.o` 里的“欠条”与重定位填坑机制，并能用 `nm` 和 `objdump` 秒分编译期报错与链接期 `undefined reference`。
> - **上一课**：Shell 与工程脚本基础 ｜ **下一课**：[[ENG-02_头文件卫哨翻译单元与ODR规则|ENG-02 头文件卫哨、翻译单元与 ODR 规则]]
> - **跨学科联动**：[[CSAPP-07_ELF目标文件符号重定位与PLT_GOT|CS:APP 链接与 ELF]] · [[ENG-03_静态库与动态库制作及链接排错|ENG-03 静态库与动态库]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在学 C/C++ 时，我们习惯敲一句 `g++ main.cpp -o app` 一键出程序，但大型工程动辄有几千个 `.cpp` 文件，如果全都揉在一起从头编译，改一行注释就要等半小时。

同时，新手面对报错经常一头雾水：同样是少写了个东西，为什么有时候报 `was not declared in this scope`，有时候却报 `undefined reference to ...`？

为了实现**“改一个文件只重编这一个文件”的增量构建**，编译系统把“源码变程序”拆成了截然不同的两段工作：

- **前三阶段（孤岛式单文件编译）**：每个 `.cpp` 独自走完预处理、编译、汇编，生成各自的 `.o` 目标文件。遇到定义在别的文件里的函数，只要有前置声明，就先在 `.o` 里打一张**“欠条”（未定义符号 `U`）**，并把机器码里的跳转地址暂填为全零 `00 00 00 00`。
- **第四阶段（链接器统一平账）**：当你只改了 `main.cpp` 时，只需重编 `main.o`，其他 999 个 `.o` 原封不动；最后由链接器 `ld` 把所有 `.o` 和库文件拼在一起，把每张欠条与真实定义（`T`）核对配平，再把真实地址回填进那些全零占位里。

> [!summary] ⚡ 核心结论
> 1. **四阶段与对应后缀**：预处理 `-E`（`.ii`）$\rightarrow$ 编译 `-S`（`.s`）$\rightarrow$ 汇编 `-c`（`.o` ELF 目标文件）$\rightarrow$ 链接 `ld`（可执行文件）。
> 2. **报错一秒分阶段**：带 `.cpp:行号:列号` 的是**编译期报错**（语法/类型检查失败）；带 `ld:`、`undefined reference` 或 `multiple definition` 的是**链接期报错**（欠条找不到人兑现，或多人抢着兑现）。
> 3. **二进制透视三件套**：`nm -C` 查符号表（`T` 强定义 / `t` 局部定义 / `U` 欠条 / `D` 已初始化数据 / `B` 未初始化数据），`objdump -dr -M intel` 看反汇编与重定位占位，`c++filt` 还原 C++ 修饰名。
> 4. **C/C++ 混编桥梁**：C++ 会为了函数重载对符号名做“名字修饰”（如 `_Z7cpp_addii`），而 C 语言不会；双端混编必须在头文件加 `extern "C"` 对齐符号名。

---

## 二、核心原理分步讲透

### 2.1 编译链接四阶段全链路

```mermaid
flowchart TD
    SRC["源码 (.cpp)"] -->|"g++ -E (预处理器 cpp)"| PP["预处理文本 (.ii)"]
    PP -->|"g++ -S (编译器 cc1plus)"| ASM["汇编代码 (.s)"]
    ASM -->|"g++ -c (汇编器 as)"| OBJ["目标文件 (.o ELF)"]
    OBJ -->|"g++ (链接器 ld)"| BIN["可执行文件 (app ELF)"]
    LIB["静态库 .a / 动态库 .so"] --> BIN
```

我们把这条流水线逐段拆开，看清每一步到底干了什么、不干什么：

1. **阶段 1：预处理（`cpp`，参数 `-E` $\rightarrow$ `.ii`）**
   - 做的事：删掉所有注释；递归把 `#include` 的头文件全文复制粘贴进来；展开 `#define` 宏；根据 `#ifdef`/`#endif` 裁剪条件编译块。
   - **关键边界**：预处理器**完全不懂 C++ 语法**，就算你写了分号缺失或类型错误，`-E` 依然能顺利通过。
2. **阶段 2：编译（`cc1plus`，参数 `-S` $\rightarrow$ `.s`）**
   - 做的事：真正做词法分析、语法分析、类型检查和中间代码优化（如 `-O2`），把 C++ 代码翻译成特定 CPU 架构的汇编语言（如 x86-64 或 ARM64）。
   - **Name Mangling（名字修饰）**：为了支持函数重载和命名空间，C++ 编译器会把函数名和参数类型编码成唯一字符串（例如 `cpp_add(int, int)` 被编成 `_Z7cpp_addii`），避免两个同名重载函数在链接期撞车。
3. **阶段 3：汇编（`as`，参数 `-c` $\rightarrow$ `.o`）**
   - 做的事：把人类可读的汇编指令逐条翻译成二进制机器码，打包成 **ELF 可重定位目标文件（`.o`）**。
   - **为什么还不能直接运行？** 因为此时根本不知道其他 `.cpp` 里的函数最终会被摆在虚拟内存的哪个地址，因此 `.o` 里把外部函数调用地址全填成 `00 00 00 00`，同时把“这里缺一个 `_Z12external_symi` 地址”记在专门的**重定位表（`.rela.text`）**里。
4. **阶段 4：链接（`ld`，不带 `-E/-S/-c` $\rightarrow$ 可执行文件）**
   - **Pass 1（符号决议 / 对账）**：收集所有 `.o` 和库文件的符号表，确保每一张外部欠条（`U`）都能找到唯一的定义（`T` / `D` / `B`）。找不到就报 `undefined reference`，找到两份强定义就报 `multiple definition`。
   - **Pass 2（地址重定位 / 填坑）**：把所有 `.o` 的同类段（`.text`、`.data`、`.bss`）合并并分配虚拟内存地址，然后回头扫一遍所有重定位表，算出真实跳转偏移并直接覆写机器码里的全零占位。

### 2.2 目标文件 `.o` 内部结构与重定位填坑图解

```mermaid
flowchart TB
    subgraph M_O["math_demo.o (未链接目标文件)"]
        M_TXT[".text 代码段: e8 00 00 00 00 (call 全零占位)"]
        M_SYM[".symtab 符号表: T use_all / U _Z12external_symi"]
        M_REL[".rela.text 重定位账单: 需回填 _Z12external_symi 地址"]
    end

    subgraph A_O["main.o (未链接目标文件)"]
        A_TXT[".text 代码段: main 与 external_sym 机器码"]
        A_SYM[".symtab 符号表: T main / T _Z12external_symi"]
    end

    LD["链接器 ld (Pass 1 核对欠条 + Pass 2 覆写偏移地址)"]
    APP["最终可执行文件 app: e8 00 00 00 00 被改写为真实偏移 e8 bd ff ff ff"]

    M_O --> LD
    A_O --> LD
    LD --> APP
```

### 2.3 `nm` 符号类型与 Binutils 透视工具速查

`nm` 列出的符号字母**严格区分大小写**：**大写代表全局外部可见（其他 `.o` 能引用），小写代表文件内部私有（`static` 修饰，其他 `.o` 看不到）**。

| 符号 / 工具 | 含义与链接属性 | 典型对应 C++ 代码 | 所在 ELF 段 / 特点 |
| :---: | :--- | :--- | :--- |
| **`T` / `t`** | 代码段已定义函数（全局 / 局部） | `int add()` / `static void helper()` | `.text`（只读可执行） |
| **`U`** | 未定义符号（外部引用欠条） | `extern void foo();` 并被调用 | 无（等待链接器兑现） |
| **`D` / `d`** | 已初始化且**非零**全局/静态变量 | `int g_init = 7;` | `.data`（直接占用磁盘文件体积） |
| **`B` / `b`** | 未初始化或**全零**全局/静态变量 | `int g_uninit;` / `int arr[1e6] = {};` | `.bss`（只记长度，**不占磁盘体积**） |
| **`R` / `r`** | 只读常量数据 | `const char* msg = "hi";` 中的字符串 | `.rodata` |
| **`W` / `w`** | 弱符号（Weak Symbol） | `inline` 函数 / 模板实例化 | 允许多个 `.o` 同时存在并自动去重 |
| **`c++filt`** | 符号名反修饰还原工具 | `c++filt _Z7cpp_addii` | 输出 `cpp_add(int, int)` |
| **`size`** | 查看各 ELF 段字节大小 | `size math_demo.o` | 一眼看清 `.text`/`.data`/`.bss` 占用 |

> [!note]- 🔎 进阶拓展：GCC 常用构建参数、警告体系与报错阶段归属
> - **日常构建参数推荐（基础到中级实用）**：
>   - **Debug 构建**：`g++ -std=c++17 -O0 -g3 -Wall -Wextra -Wshadow -Wnon-virtual-dtor -o app main.cpp`（`-O0` 保留源码顺序且不优化掉变量；`-g3` 含宏定义调试信息；若想兼顾一点速度和调试性也可用 `-Og`）。
>   - **Release 构建**：`g++ -std=c++17 -O2 -DNDEBUG -Wall -Wextra -o app main.cpp`（警告与优化无关，发布构建仍应保留警告；`-DNDEBUG` 关闭 `assert`）。
>   - **常用警告选项速查**：`-Wall`（常用警告）、`-Wextra`（未使用参数、有符号/无符号混比等）、`-Wconversion`（隐式窄化转换）、`-Wshadow`（局部遮蔽）、`-Wold-style-cast`（提示 C 风格强转）、`-Wnon-virtual-dtor`（多态基类缺虚析构）、`-Werror`（警告升级为错误，CI 常用）、`-Wno-unused-parameter`（精准关闭单项警告，勿用 `-w` 全关）。
>   - **优化级别差异**：`-O0`（无优化，编译快/调试最佳）｜`-O1`（基础优化）｜`-O2`（常规发布推荐）｜`-O3`（激进内联/展开，有时因指令缓存压力反而变慢）｜`-Os`（优化体积）｜`-Og`（兼顾调试性）｜`-Ofast`（放宽标准合规，一般慎用）。
> - **根据报错特征一秒归属阶段**：
>
> | 典型报错关键词 | 发生阶段 | 先查什么 |
> | :--- | :--- | :--- |
> | `No such file or directory`（`#include` 处） | 预处理 | `-I` 搜索路径、文件名大小写、相对路径基准 |
> | `was not declared` / `expected ';'` / 类型不匹配 | 编译 | 是否漏包含头文件、声明与拼写、标准版本 `-std=` |
> | `undefined reference to ...` | 链接 | 漏编/漏传 `.o`、静态库顺序、签名/命名空间/`static` 修饰不一致、C/C++ 缺 `extern "C"` |
> | `multiple definition of ...` | 链接 | 头文件中误放非 `inline` 函数或全局变量定义 |
> | `cannot open shared object file` / 找不到 DLL | 运行时加载 | 动态库搜索路径（Linux: `ldd`/`rpath`；Windows: 同目录或 `PATH`） |
>
> - **链接器是怎么算出 `bd ff ff ff` 的？** x86-64 的 `e8` 是相对近调用指令（`call rel32`），CPU 执行时跳到 `下一条指令地址 + rel32`。链接器在 Pass 2 按公式 `S + A - P` 计算：目标函数地址 `S`（如 `0x401160`）+ 加数 `A`（`-4`，即下一条指令相对重定位点的偏移） - 重定位位置地址 `P`（`0x40119f`）= `-0x43` = 32 位补码 `0xffffffbd`，按小端序写入文件正是 `bd ff ff ff`！
> - **Itanium C++ ABI Name Mangling 规则**：前缀 `_Z` + 函数名长度 + 函数名 + 参数类型缩写（`i`=int, `d`=double, `v`=void）。这顺带防止了跨文件参数类型写错导致的静默破坏；但要注意**全局变量名不做类型修饰**，跨文件乱写 `extern double g_init;`（实际是 `int`）链接器不会报错！
> - **为什么跨 `.cpp` 默认不能做函数内联？** 因为传统独立编译时，编译 `main.cpp` 看不到 `math_demo.cpp` 里的函数体。只有开启 **`-flto`（Link-Time Optimization）**，编译器才会在 `.o` 里额外存一份中间表示（GIMPLE/LLVM IR），把跨文件内联推迟到链接阶段执行。

---

## 本章用到的命令参数与接口速查

### 1. 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` / `ls -lh` / `wc -l` / `head -n 20` | `coreutils` / Bash | 建目录、串联、切目录、人类可读文件详情（`-lh`）、行数统计、预览前 20 行 | `>` 覆盖重定向、`\|` 管道、`\|\| true` 忽略演示中预期的链接失败退出码 |
| `g++ -E` / `-S` / `-c` / `-o <out>` | GCC C++ 驱动 `g++` | 阶段控制：`-E` 仅预处理（`.ii`）；`-S` 编译到汇编停（`.s`）；`-c` 汇编到 `.o` 不链接；`-o` 指定输出名 | 不加 `-E/-S/-c` 则走完全程并调用 `ld` 链接；**链接 C++ `.o` 必用 `g++` 而非 `gcc`** |
| `-std=c++17` / `-std=c++20` | GCC / Clang | 指定 ISO C++ 语言标准版本 | `-pedantic-errors` 把编译器非标扩展直接升格为错误 |
| `-O0` / `-O2` / `-g3` / `-DNDEBUG` | GCC / Clang | `-O0` 无优化、`-O2` 常规发布优化；`-g3` 含宏定义的调试信息；`-DNDEBUG` 关闭 `assert` | Debug 推荐 `-O0 -g3`，Release 推荐 `-O2 -DNDEBUG`（警告选项仍保留） |
| `-Wall -Wextra -Wshadow -Wnon-virtual-dtor -Wconversion -Wold-style-cast -Werror` | GCC / Clang 警告选项 | 开启常用警告、额外警告、变量遮蔽、多态基类缺虚析构、窄化转换、C 风格强转；`-Werror` 将警告升格为错误 | 勿用 `-w` 全部静默；局部关闭单项用 `-Wno-unused-parameter` |
| `-DBUILD_ID=11` / `-dM -E` / `-v` / `-###` / `-dumpmachine` | GCC 驱动诊断与宏 | `-D` 在命令行定义预处理宏；`-dM -E` 导出全部预定义宏清单；`-v` 打印搜索路径与子命令；`-###` 仅打印不执行底层调用链；`-dumpmachine` 打印目标三元组 | 宏在**预处理期**固定进目标文件，运行时改环境变量不会更新它 |
| `-L.` / `-lmath` / `-lstdc++` / `-flto` | 链接器参数 | `-L` 指定库搜索目录；`-lxxx` 查找 `libxxx.a/.so`；`-lstdc++` C++ 标准库；`-flto` 链接期跨文件优化 | 静态库顺序铁律：**调用方 `.o` 在左，被依赖 `-lxxx` 在右** |
| `nm` / `nm -C` | GNU Binutils `nm` | 查看 ELF 符号表；`-C`（`--demangle`）把 `_Z7cpp_addii` 还原成 `cpp_add(int, int)` | 大写全局可见、小写局部 `static`：`T/t` 代码、`U` 欠条、`D/d` `.data`、`B/b` `.bss`、`R/r` `.rodata`、`W/w` 弱符号 |
| `objdump -dr -M intel` / `-d -C` / `-p` | GNU Binutils `objdump` | `-d` 反汇编 `.text`；`-r` 在机器码下方内嵌重定位条目；`-M intel` 用 Intel 语法；`-C` 反修饰 C++ 名；`-p` 查看 PE/DLL 导入表（Windows MinGW） | 看链接前 `call 00 00 00 00` 欠条占位必加 `-r` |
| `size` / `c++filt` | GNU Binutils | `size` 打印 `.text`/`.data`/`.bss` 字节大小；`c++filt <修饰名>` 单独反修饰还原 C++ 签名 | `.bss` 全零数组不占磁盘空间，`.data` 哪怕只初始化首元素也会实打实落盘 |
| `sed -i 's/^.../static .../'` | GNU `sed` | 原地替换行首声明为 `static`（本课用来制造跨文件 `undefined reference`） | 试验完记得改回原样 |
| `clang++ -S -emit-llvm` | Clang / LLVM | `-emit-llvm` 输出 LLVM 中间表示（`.ll`），用于对比 `-O0` 与 `-O2` 优化变化 | `g++` 无 `-emit-llvm` 选项 |
| `cl /EHsc /std:c++20 /W4 /Zi /Fe: /link /DEBUG` / `dumpbin /headers` | Windows MSVC | `/EHsc` C++ 异常语义、`/std:c++20` 标准、`/W4` 警告级别、`/Zi`+`/DEBUG` 生成 PDB 符号、`/Fe:` 指定 exe 名；`dumpbin /headers` 查 PE 头架构 | Windows PowerShell 查散列：`Get-FileHash app11.exe,app12.exe`；查 DLL：`Select-String 'DLL Name'` |

### 2. 头文件与 C++/ABI 关键字速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `extern "C"` / `#ifdef __cplusplus` | C++ 语言链接规范 | 关闭 C++ 名字修饰（Name Mangling），导出原始 C 符号名以便与 C 互调 | 不能直接导出 C++ 重载函数集；C/C++ 共用头文件须用 `#ifdef __cplusplus` 包裹 |
| `__cplusplus` / `__GNUC__` / `__clang__` / `_MSC_VER` | 编译器预定义宏 | 识别语言标准版本（如 C++20 为 `202002L`）及编译器系列 | 兼容模式可能同时定义多个厂商宏（如 Clang 模拟 GCC 也会定义 `__GNUC__`） |
| `std::cout` | `<iostream>` (C++98+) | 标准输出流 | 只要引用它就会拉入 `libstdc++` 运行库符号 |
| `assert(...)` | `<cassert>` (C++98+) | 调试断言：条件为假时中止程序 | 若定义了 **`-DNDEBUG`** 会被预处理器整行抹除，勿作线上校验 |
| `std::popcount` / `__cpp_lib_bitops` | `<bit>` (C++20) | 统计无符号整数二进制中 `1` 的个数；特性宏检测标准库是否支持 | 仅支持**无符号**整数类型；须搭配特性宏做兼容回退检测 |
| `std::string` | `<string>` (C++98+) | 拥有所有权的动态字符串类 | 在 MinGW/MSVC 跨运行库传递时小心 ABI 与分配器差异 |
| `sizeof(void*)` / `sizeof(long)` | C++ 内置运算符 | 查询类型字节宽度（编译期常量） | Windows x64（LLP64）上 `long` 仍为 4 字节，指针为 8 字节；Linux x64（LP64）上两者均为 8 字节 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

### 实验 1：四阶段拆解与符号/重定位透视

#### 步骤 1：创建独立实验目录并进入

```bash
mkdir -p ~/cs-lab/eng-01 && cd ~/cs-lab/eng-01
```

- `mkdir -p`：递归创建实验工作区并进入，保证产物与系统其他目录隔离。

#### 步骤 2：分别编写 `math_demo.cpp` 和 `main.cpp`

先创建 `math_demo.cpp`（16 行，刻意覆盖 `extern "C"`、普通全局函数、`static` 局部函数、`.data`、`.bss` 与 `extern` 欠条六种典型符号）：

```bash
cat <<'EOF' > math_demo.cpp
extern "C" int c_add(int a, int b) { return a + b; }
int cpp_add(int a, int b) { return a + b; }
static int hidden_fn(int x) { return x * 2; }

int g_init = 7;
int g_uninit;
extern int external_sym(int);

int use_all() {
    return c_add(g_init, g_uninit) + cpp_add(1, 2) + hidden_fn(3) + external_sym(4);
}
EOF
```

再创建 `main.cpp`（10 行，提供 `external_sym` 的真实定义并调用 `use_all`）：

```bash
cat <<'EOF' > main.cpp
#include <iostream>

int external_sym(int x) { return x + 10; }
int use_all();

int main() {
    std::cout << "Result = " << use_all() << "\n";
    return 0;
}
EOF
```

- 注意 `math_demo.cpp` 里没有 `#include <iostream>`，这样一会儿看预处理产物 `.ii` 时行数极少、非常干净。

#### 步骤 3：【阶段 1 预处理】运行 `g++ -E` 产出 `.ii` 文件

这一步只运行预处理器，看看宏、注释和前置文件展开后的样子。

```bash
g++ -E math_demo.cpp -o math_demo.ii && wc -l math_demo.cpp math_demo.ii
```

- `-E`：告诉 `g++` 在**预处理完成后立刻停下**，不要继续编译。
- `-o math_demo.ii`：指定输出预处理后的 C++ 纯文本文件名（`.ii` 是已预处理 C++ 源码的惯用后缀）。
- `wc -l`：统计原文件与预处理后文件的行数对比。

**预期输出**：

```text
 11 math_demo.cpp
 20 math_demo.ii
```

- 你可以执行 `cat math_demo.ii` 看到里面多出了以 `#` 开头的文件行号标记（Linemarkers），用来告诉后续编译器“报错时要报原文件第几行”。

#### 步骤 4：【阶段 2 编译】运行 `g++ -S` 产出汇编 `.s` 文件

这一步把预处理后的 `.ii` 文件编译成 x86-64 汇编文本（或你本机架构的汇编）。

```bash
g++ -S math_demo.ii -o math_demo.s && head -n 20 math_demo.s
```

- `-S`：编译到**汇编阶段结束就停下**，不调用汇编器。
- `head -n 20`：预览前 20 行汇编指令与段声明（`.text`、`.globl` 等）。

**预期输出关键片段**：

```text
	.file	"math_demo.cpp"
	.text
	.globl	c_add
	.type	c_add, @function
c_add:
```

- 注意 `c_add` 因为加了 `extern "C"`，导出的标签就是原汁原味的 `c_add`，没有 `_Z` 前缀。

#### 步骤 5：【阶段 3 汇编】运行 `g++ -c` 分别生成两个 `.o` 目标文件

这一步把 `math_demo.s` 汇编成二进制 `math_demo.o`，同时顺手把 `main.cpp` 直接一步汇编成 `main.o`。

```bash
g++ -c math_demo.s -o math_demo.o && g++ -c main.cpp -o main.o
```

- `-c`（compile & assemble, do not link）：执行到**产出 `.o` 目标文件为止，不启动链接器 `ld`**。
- `file math_demo.o` 可以验证它是一个 `ELF 64-bit LSB relocatable`（可重定位目标文件）。

#### 步骤 6：【符号透视】用 `nm` 和 `nm -C` 对比原始修饰名与还原签名

先不加 `-C` 看编译器底层真实的修饰名：

```bash
nm math_demo.o
```

再加 `-C` 让 `nm` 自动把 C++ 符号还原成人类可读的函数签名：

```bash
nm -C math_demo.o
```

- `nm`：列出目标文件中的符号表（Symbol Table）。
- `-C`（`--demangle`）：把 `_Z7cpp_addii` 这种修饰名反向解码成 `cpp_add(int, int)`。

**预期输出（`nm` vs `nm -C` 关键行对比）**：

```text
# nm math_demo.o:
0000000000000000 T c_add
0000000000000000 B g_uninit
0000000000000000 D g_init
0000000000000014 T _Z7cpp_addii
000000000000002c t _ZL9hidden_fni
000000000000003e T _Z7use_allv
                 U _Z12external_symi

# nm -C math_demo.o:
0000000000000014 T cpp_add(int, int)
000000000000002c t hidden_fn(int)
000000000000003e T use_all()
                 U external_sym(int)
```

- **字段逐列读懂**：第 1 列是符号在各自段内的偏移（`U` 没有偏移所以留空）；第 2 列是符号类型（`c_add`/`cpp_add` 为全局 **`T`**，`hidden_fn` 因 `static` 降级为局部小写 **`t`**，`g_init` 在 **`D`**，`g_uninit` 在 **`B`**，`external_sym` 是欠条 **`U`**）；第 3 列是符号名。

#### 步骤 7：【重定位透视】用 `objdump -dr` 看链接前的全零占位

这一步在链接之前反汇编 `math_demo.o`，亲眼抓包还没填地址的 `call 00 00 00 00` 占位符。

```bash
objdump -dr -M intel math_demo.o | grep -A 3 "external_sym" | head -n 4
```

- `-d`（`--disassemble`）：反汇编代码段 `.text`。
- `-r`（`--reloc`）：把 `.rela.text` 重定位表条目**直接内嵌打印在对应机器码正下方**（不加 `-r` 看不到欠条）。
- `-M intel`：使用更容易读的 Intel 汇编语法（目标操作数在左，源在右；去掉则是默认的 AT&T 语法）。
- `grep -A 3`：匹配到 `external_sym` 后多打印下面 3 行（`-A` = After）。

**预期输出（x86-64 环境）**：

```text
  6a:	e8 00 00 00 00       	call   6f <_Z7use_allv+0x31>
			6b: R_X86_64_PLT32	_Z12external_symi-0x4
```

- 看机器码 `e8 00 00 00 00`：`e8` 是 call 指令，后面 **4 个字节全是 `00`**！下面紧跟着的 `6b: R_X86_64_PLT32 _Z12external_symi-0x4` 就是留给链接器的“待填坑坐标”。

#### 步骤 8：【阶段 4 链接与验证】生成 `app`，看地址回填结果并运行

这一步把 `main.o` 和 `math_demo.o` 交给 `g++` 驱动链接器 `ld` 拼装成可执行文件 `app`，然后运行它：

```bash
g++ main.o math_demo.o -o app && ./app
```

**预期输出**：

```text
Result = 30
```

接着用 `objdump -d -C` 反汇编最终的 `app`，对比 `use_all` 里刚才那句 `call` 变成了什么：

```bash
objdump -d -C -M intel app | grep -A 25 "<use_all()>:" | grep "external_sym"
```

**预期输出**：

```text
  40119e:	e8 bd ff ff ff       	call   401160 <external_sym(int)>
```

- 原本占坑的 `00 00 00 00` 已经被链接器覆写成了真实小端序偏移 **`bd ff ff ff`**，准确跳向 `0x401160 <external_sym(int)>`！

---

### 实验 2：改一行制造经典报错与 `.bss` 体积对比

#### 小实验 A：制造一次跨文件 `static` 隐藏导致的 `undefined reference`

把 `main.cpp` 里的 `external_sym` 加上 `static`（注意测试完记得改回原样）：

```bash
sed -i 's/^int external_sym/static int external_sym/' main.cpp
g++ -c main.cpp -o main.o && g++ main.o math_demo.o -o app || true
```

- 你会立刻在链接期看到：`undefined reference to 'external_sym(int)'`。
- 用 `nm -C main.o | grep external_sym` 查看，发现原本的大写 `T` 变成了**小写 `t`**——对链接器而言，它成了 `main.o` 的私有财产，无法兑现 `math_demo.o` 的 `U` 欠条！

#### 小实验 B：直观感受 `.bss` 与 `.data` 对磁盘文件大小的巨大差异

用一行测试观察 400 万字节全局数组在“不初始化”与“初始化为 1”时的 `.o` 文件大小：

```bash
echo 'int g_big[1000000];' > bss_test.cpp && g++ -c bss_test.cpp -o bss.o
echo 'int g_big[1000000] = {1};' > data_test.cpp && g++ -c data_test.cpp -o data.o
ls -lh bss.o data.o && size bss.o data.o
```

- 你会看到 `bss.o` 只有 **~1 KB**（`size` 显示 `.bss` 占 `4000000` 字节但磁盘不存），而 `data.o` 磁盘文件直接暴涨到 **~3.9 MB**！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：C++ 引入 C 语言头文件未加 `extern "C"`，链接报 `undefined reference`

```diff
  // calc.h (供 C 编译器和 C++ 编译器共同包含的头文件)
  #ifndef CALC_H
  #define CALC_H
+ #ifdef __cplusplus
+ extern "C" {
+ #endif
  int calc_sum(int a, int b);
+ #ifdef __cplusplus
+ }
+ #endif
  #endif
```

- **原因解析**：如果 `calc.c` 用 `gcc` 编译，符号表导出的是 `calc_sum`；而 `main.cpp` 直接包含头文件时按 C++ 规则去找 `_Z8calc_sumii`，名字对不上必定报错。`#ifdef __cplusplus` 宏只对 C++ 编译器生效，保证同一份头文件在 C 和 C++ 工程里都能无缝编译。

### 4.2 踩坑 2：链接 C++ `.o` 文件时误用 `gcc` 而不是 `g++`

```diff
- # ❌ 错误：gcc 默认只链接 C 运行库 libc，不链接 libstdc++，瞬间报几百行 std::cout / operator new 未定义
- gcc main.o math_demo.o -o app
+ # ✅ 正确：只要工程里有 C++ 目标文件，最终链接必须使用 g++ / clang++
+ g++ main.o math_demo.o -o app
```

- **原因解析**：`gcc` 和 `g++` 在汇编出 `.o` 时差异不大，但在**链接阶段**，`g++` 会自动在后台向 `ld` 追加 `-lstdc++ -lm` 等 C++ 标准库参数，而 `gcc` 不会。

### 4.3 踩坑 3：链接静态库时把 `-lxxx` 写在 `.o` 文件前面

```diff
- # ❌ 错误：链接器从左向右扫描！先读 libmath.a 时还没看到 main.o 的欠条，会直接跳过静态库导致报错
- g++ -lmath main.o -o app
+ # ✅ 正确：依赖方（调用者 .o）放左边，被依赖的静态库（供货方 .a / -l）放右边
+ g++ main.o -L. -lmath -o app
```

- **原因解析**：传统静态库 `.a` 只是多个 `.o` 的打包存档，链接器从左到右只按需提取能兑现当前“未决欠条”的 `.o`；顺序写反会导致所有欠条滞后产生、一个符号也提取不到。

---

## 五、自测与面试追问

1. **段体积分析**：全局数组 `int big[10000000];` 编出的可执行文件只有十几 KB，为什么仅仅改成 `int big[10000000] = {1};` 体积就暴涨到 40MB？
2. **阶段判断**：`main.cpp` 里只写了一句前置声明 `void foo();` 并调用了 `foo()`，全工程压根没写 `foo` 的函数体，为什么 `g++ -c main.cpp` 居然不报错？
3. **面试高频**：项目构建时遇到 `undefined reference to 'Foo::bar(int)'`，你的四步排查流水线是什么？
---

> [!tip]- 💡 点击查看解析
> 1. 未初始化或全零初始化的全局变量存放在 **`.bss` 段**（`B`）。ELF 文件在磁盘上只记录一行元信息（“需要 40MB 清零空间”），**不存储实际字节**，等操作系统加载程序进内存时再统一分配零页。
>    - 只要哪怕第一个元素初始化为非零 `1`，整个数组就被归入 **`.data` 段**（`D`），编译器必须把这 40MB 的初始值原封不动写进磁盘 ELF 文件里。
> 2. `g++ -c` 只走到**汇编阶段（产出 `main.o`）**，压根没有启动链接器 `ld`。
>    - 编译期做语法和类型检查只需要函数签名 `void foo();` 就够了，汇编器会顺理成章地在 `main.o` 记一笔 `U _Z3foov` 欠条；要等到最后链接阶段凑齐所有 `.o` 找不到定义时，才会报 `undefined reference`。
> 3. **第 1 步查编译列表**：确认实现 `Foo::bar` 的 `.cpp` 是否忘了加进 `g++` 命令或 `CMakeLists.txt` 的 `add_executable` 里；
>    - **第 2 步用 `nm -C` 查目标产物**：看对应的 `.o` 或 `.a` 里到底有没有大写 **`T`** 定义（如果显示小写 `t` 说明误加了 `static` 或放进了匿名命名空间）；
>    - **第 3 步核对签名与修饰**：逐字符比对声明与实现的 `const`、引用、`namespace` 是否一致，以及 C/C++ 混编是否漏了 `extern "C"`；
>    - **第 4 步查静态库顺序**：若符号在 `.a` 静态库里，确认调用方 `.o` 写在左边、被依赖库 `-lxxx` 写在右边。

---

## 六、本课通关打卡

- [ ] 我能清晰说出 `-E`、`-S`、`-c` 和链接四个阶段的工具、作用与产出后缀（`.ii` / `.s` / `.o` / ELF）。
- [ ] 我已在 `~/cs-lab/eng-01` 分步完成实验 1，亲眼用 `nm -C` 与 `objdump -dr` 看懂了 `T/t/U/D/B` 与 `e8 00 00 00 00` 重定位填坑过程。
- [ ] 我已在实验 2 验证了 `static` 导致跨文件 `undefined reference` 以及 `.bss` vs `.data` 的磁盘体积差异。


<!-- roadmap135:begin -->
## P062

[返回 CPP-19 · 给价格定义加法和排序](<../../02_现代C++从零到工业级实战/03_RAII、面向对象与多态底层机制/CPP-19_运算符重载规范与C++20三路比较.md>)　与主线对照，完成实验后回原课继续。

### 符号修饰与语言链接 · Name Mangling

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

重载函数在目标文件里通常具有不同符号。分别执行 nm 和 nm -C，比较参数变化后的符号。C 链接边界还要约定数据布局。

语言链接影响链接名等约定。不同 ABI 的修饰规则可能不兼容。给 C 调用方提供两个不同名字的包装器，并把异常留在 C++ 边界内处理。

#### 执行图解

```mermaid
flowchart LR
    N0["同名源码函数"]
    N0 --> N1["两种参数签名"]
    N1 --> N2["不同链接符号"]
    N2 --> N3["调用各自实现"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 语言链接影响链接名等约定。
int cost(int) {
    return 1;
}
double cost(double) {
    return 2.5;
}
extern "C" int cost_int(int x) {
    return cost(x);
}

int main() {
    // 包装器使用独立的 C 链接名，内部仍选择准确的 C++ 重载。
    // 预期结果　C 包装返回 1，浮点重载返回 2.5
    assert(cost_int(2) == 1);

    assert(cost(2.0) == 2.5);
}
```

**预期结果**　C 包装返回 1，浮点重载返回 2.5。

#### 配套操作

```sh
g++ -std=c++20 -c demo.cpp -o cost.o
nm cost.o
nm -C cost.o
```

#### 面试自测

**为什么 extern C 不适合导出重载集？**

> [!answer]- 展开参考回答
> 语言链接影响链接名等约定。结合程序说明时，包装器使用独立的 C 链接名，内部仍选择准确的 C++ 重载。

#### 实战练习

用 g++ -c 与 nm -C 对比两个 cost 和一个 C 包装函数的符号。

> [!tip]- 验收思路与错误定位
> 对照原始符号和反修饰输出。两个 cost 的参数差异通常保存在符号中，C 包装函数只负责固定一种接口。不要把本机看到的修饰字符串硬编码到跨工具链构建中。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。

## P092

[返回 CPP-01 · 从一行源码到第一份行情回执](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-01_C++20环境搭建与首程序解剖.md>)　与主线对照，完成实验后回原课继续。

### 构建身份与排错证据 · Language Tools

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

保留编译命令、目标文件、符号、最终可执行文件。根据首次失败发生在预处理、编译、链接还是运行时选择下一步证据。

构建目录与启动目录可以独立设置。给目标嵌入可辨标签并输出，结合完整可执行路径和文件散列能识别旧产物。宏只在重新编译使用它的翻译单元时更新。

#### 执行图解

```mermaid
flowchart LR
    N0["配置宏"]
    N0 --> N1["编译对象"]
    N1 --> N2["检查符号"]
    N2 --> N3["输出构建标签"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <iostream>

// 构建目录与启动目录可以独立设置。
#ifndef BUILD_ID
#define BUILD_ID 0
#endif

int main() {
    // 宏会在预处理阶段固定到程序里，运行时改变环境不会自动更新它。
    int tag = BUILD_ID;

    std::cout << "build " << tag << '\n';
}
```

**预期结果**　打印当前构建编号。

#### 配套操作

```PowerShell
g++ -DBUILD_ID=11 demo.cpp -o app11.exe
g++ -DBUILD_ID=12 demo.cpp -o app12.exe
Get-FileHash app11.exe,app12.exe
```

#### 面试自测

**如何确定执行的确实是刚构建的程序？**

> [!answer]- 展开参考回答
> 构建目录与启动目录可以独立设置。结合程序说明时，宏会在预处理阶段固定到程序里，运行时改变环境不会自动更新它。

#### 实战练习

分别用 -DBUILD_ID=11 和 12 构建两个输出文件，交换启动路径，确认标签跟随程序。

> [!tip]- 验收思路与错误定位
> 同一程序打印两个不同标签时，先取得启动路径与散列，再查活动配置。如果标签没变化但散列变化，可能只是调试元数据变动，不足以说明业务代码已更新。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P098

[返回 CPP-01 · 从一行源码到第一份行情回执](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-01_C++20环境搭建与首程序解剖.md>)　与主线对照，完成实验后回原课继续。

### 编译器识别 · Compilers

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

编译器驱动协调多个阶段。用 g++ -v 查看目标平台和搜索目录。比较 IDE 与终端的完整命令，确认实际使用的工具链。

编译器处理语法与代码生成，标准库提供模板和预编译运行时。混搭环境可能出现语言特性可用但某个库头缺失。预定义宏应当作识别线索，兼容驱动也可能定义其他厂商宏。

#### 执行图解

```mermaid
flowchart LR
    N0["驱动"]
    N0 --> N1["前端类型检查"]
    N1 --> N2["优化器"]
    N2 --> N3["目标平台指令"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <iostream>

// 观察目标　输出语言模式与指针字节数。
int main() {
    // 先打印语言模式再打印目标指针大小，两条线索不能互相代替。
    std::cout << "mode=" << __cplusplus;

    std::cout << " pointer bytes=" << sizeof(void *) << '\n';
}
```

**预期结果**　输出语言模式与指针字节数。

#### 配套操作

```sh
g++ -std=c++20 -dM -E demo.cpp > macros.txt
g++ -v demo.cpp -o app
```

#### 面试自测

**编译器和标准库为何要分别记录？**

> [!answer]- 展开参考回答
> 编译器处理语法与代码生成，标准库提供模板和预编译运行时。结合程序说明时，先打印语言模式再打印目标指针大小，两条线索不能互相代替。

#### 实战练习

把宏列表导出，比较 __cplusplus、__GNUC__、__clang__ 与 _MSC_VER，说明哪些可重叠。

> [!tip]- 验收思路与错误定位
> 把同一编译器的两个标准模式分别导出宏，检查不变的厂商标记和发生变化的语言版本。厂商识别也要防止兼容模式同时定义多个系列的宏。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P099

[返回 CPP-01 · 从一行源码到第一份行情回执](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-01_C++20环境搭建与首程序解剖.md>)　与主线对照，完成实验后回原课继续。

### 编译四阶段 · Compiler Stages

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

GCC 依次用 -E、-S、-c 得到预处理文本、汇编、目标文件，再链接。缺头文件查搜索路径，未定义引用查参与链接的对象及签名。

可重定位目标保存代码段、符号和待修正引用。链接器布局各段并解析引用，启动代码再负责初始化运行环境并调用 main。

#### 执行图解

```mermaid
flowchart TD
    N0["宏值6"]
    N0 --> N1["预处理展开"]
    N1 --> N2["编译乘法"]
    N2 --> N3["汇编成对象"]
    N3 --> N4["链接运行"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 可重定位目标保存代码段、符号和待修正引用。
#define INPUT_VALUE 6
int twice(int x) {
    return x * 2;
}

int main() {
    // 宏在前端看到函数调用前就已替换，函数体本身仍能在对象中留下符号。
    int v = twice(INPUT_VALUE);

    // 预期结果　展开宏后得到 12
    assert(v == 12);
}
```

**预期结果**　展开宏后得到 12。

#### 配套操作

```sh
g++ -E demo.cpp -o demo.ii
g++ -S demo.ii -o demo.s
g++ -c demo.s -o demo.o
g++ demo.o -o app
```

#### 面试自测

**只有目标文件为什么还无法作为程序启动？**

> [!answer]- 展开参考回答
> 可重定位目标保存代码段、符号和待修正引用。结合程序说明时，宏在前端看到函数调用前就已替换，函数体本身仍能在对象中留下符号。

#### 实战练习

分别生成 .ii、.s、.o 和程序，在 .ii 搜索展开的 6，在 .o 检查 twice 符号。

> [!tip]- 验收思路与错误定位
> 移除一个函数定义但保留声明。预处理和编译仍可完成，目标文件留下外部引用，最终链接阶段才暴露错误。再删除声明，首次失败阶段会前移。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P100

[返回 CPP-34 · 区分编译时计算与静态初始化](<../../02_现代C++从零到工业级实战/05_泛型模板、STL容器算法与C++20现代特性/CPP-34_constexpr_consteval与constinit体系.md>)　与主线对照，完成实验后回原课继续。

### 特性探测与回退 · Compilers and Features

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

建一张编译器、标准库、语言模式、目标平台四列表。相同源分别编译、链接、运行，记录首次失败步骤。支持某个语法不代表标准库组件齐全。

条件编译决定哪个分支进入翻译单元。库特性宏表达可用接口，回退实现应在相同的输入和边界上与标准实现做差分测试。

#### 执行图解

```mermaid
flowchart LR
    N0["检查语言宏"]
    N0 --> N1["检查库宏"]
    N1 --> N2["选择实现"]
    N2 --> N3["比较位数3"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <bit>
#include <cassert>

// 条件编译决定哪个分支进入翻译单元。
int bits(unsigned n) {
    int count = 0;
    while (n) {
        count += n & 1u;
        n >>= 1;
    }
    return count;
}

int main() {
    // 自写循环每轮检查最低位，再将下一位移到最低位，直到剩余值为零。
    // 预期结果　循环与标准实现都返回 3
    static_assert(__cpp_lib_bitops >= 201907L);

    assert(bits(7) == std::popcount(7u) && bits(7) == 3);
}
```

**预期结果**　循环与标准实现都返回 3。

#### 面试自测

**怎样写可验证的兼容回退？**

> [!answer]- 展开参考回答
> 条件编译决定哪个分支进入翻译单元。结合程序说明时，自写循环每轮检查最低位，再将下一位移到最低位，直到剩余值为零。

#### 实战练习

对 0、1、7 和最大 unsigned 比较标准算法与循环实现。

> [!tip]- 验收思路与错误定位
> 回退循环每次右移无符号值，最多执行 unsigned 的有效位数次。输入全一时返回该位数，输入零时不进入循环。对比时不要把位宽写死成 32。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P101

[返回 CPP-18 · std::move 到底改变了什么](<../../02_现代C++从零到工业级实战/03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>)　与主线对照，完成实验后回原课继续。

### Clang与LLVM中间表示 · C/lang++ / LLVM

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

原图此处指向 Clang++ 与 LLVM。clang++ 是面向 C++ 的驱动，可用 -S -emit-llvm 观察中间表示。检查 -v 输出确认目标与所选标准库。

IR 将前端语法降为带类型的操作和控制流，多个优化阶段可共用。目标数据布局仍会影响指针与对齐。无符号乘法示例便于区分按模运算和有符号溢出假设。

#### 执行图解

```mermaid
flowchart LR
    N0["C++表达式"]
    N0 --> N1["Clang前端"]
    N1 --> N2["LLVM中间表示"]
    N2 --> N3["目标汇编"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// IR 将前端语法降为带类型的操作和控制流，多个优化阶段可共用。
unsigned times8(unsigned n) {
    return n * 8u;
}

int main() {
    // 使用无符号参数定义回绕行为，优化器可把常量乘法变为左移。
    unsigned n = 9;

    // 预期结果　输入 9 得 72
    assert(times8(n) == 72);
}
```

**预期结果**　输入 9 得 72。

#### 配套操作

```sh
clang++ -O0 -S -emit-llvm demo.cpp -o raw.ll
clang++ -O2 -S -emit-llvm demo.cpp -o opt.ll
```

#### 面试自测

**LLVM IR 为什么适合观察优化？**

> [!answer]- 展开参考回答
> IR 将前端语法降为带类型的操作和控制流，多个优化阶段可共用。结合程序说明时，使用无符号参数定义回绕行为，优化器可把常量乘法变为左移。

#### 实战练习

用 clang++ 输出两个优化等级的 IR，比较 mul、shl、load 和 store 的变化。

> [!tip]- 验收思路与错误定位
> 在优化前 IR 中查找参数到局部存储的 load 与 store，在优化后查找移位或等价运算。实际形态随版本改变，核对时同时保留原始编译参数。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P103

[返回 CPP-01 · 从一行源码到第一份行情回执](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-01_C++20环境搭建与首程序解剖.md>)　与主线对照，完成实验后回原课继续。

### MSVC与目标架构 · MSVS C++

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

Visual Studio 是开发环境，MSVC 的驱动是 cl。在开发者命令提示符执行 cl /EHsc /std:c++20 /W4 main.cpp，检查目标架构、运行库和 PDB。

对象布局、迭代器调试选项和分配器状态可能跨配置不一致。让创建方配套提供释放入口，避免把不同构建产物的内部对象当稳定二进制接口。

#### 执行图解

```mermaid
flowchart LR
    N0["开发者终端"]
    N0 --> N1["cl编译"]
    N1 --> N2["链接运行库"]
    N2 --> N3["程序报告类型宽度"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <iostream>

// 观察目标　打印 long 与指针分别占用的字节数。
int main() {
    // long 和指针是两种独立类型，用各自的 sizeof 观察目标数据模型。
    std::cout << "long " << sizeof(long);

    std::cout << " pointer " << sizeof(void *) << '\n';
}
```

**预期结果**　打印 long 与指针分别占用的字节数。

#### 配套操作

```text
cl /EHsc /std:c++20 /W4 /Zi demo.cpp /Fe:width.exe /link /DEBUG
dumpbin /headers width.exe
```

#### 面试自测

**为什么跨模块传对象要关注运行库？**

> [!answer]- 展开参考回答
> 对象布局、迭代器调试选项和分配器状态可能跨配置不一致。结合程序说明时，long 和指针是两种独立类型，用各自的 sizeof 观察目标数据模型。

#### 实战练习

对比 x86 与 x64 开发者终端输出，记录 long 和指针宽度分别如何变化。

> [!tip]- 验收思路与错误定位
> 在 Windows 的常见 64 位目标上 long 仍可为四字节，指针为八字节。跨平台传递指针相关整数时，先确认目标平台提供的 uintptr_t 及其适用范围。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P104

[返回 CPP-01 · 从一行源码到第一份行情回执](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-01_C++20环境搭建与首程序解剖.md>)　与主线对照，完成实验后回原课继续。

### GCC驱动差异 · GCC

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

g++ 驱动通常会自动链接 C++ 标准库。对同一使用 cout 的目标文件分别用 gcc 和 g++ 链接，比较缺失的库符号。

文件后缀可让两者都调用 C++ 前端，驱动默认链接集合仍有差异。用包含 iostream 的示例可以看到对标准库外部符号的需求。

#### 执行图解

```mermaid
flowchart LR
    N0["源文件"]
    N0 --> N1["g++生成对象"]
    N1 --> N2["引用标准输出符号"]
    N2 --> N3["驱动补链接库"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <iostream>

// 观察目标　标准输出打印 42。
int main() {
    // 输出经由标准库完成，便于在未链接的目标里观察外部引用。
    int answer = 6 * 7;

    std::cout << answer << '\n';
}
```

**预期结果**　标准输出打印 42。

#### 配套操作

```sh
g++ -c demo.cpp -o demo.o
g++ -### demo.o -o app
g++ demo.o -o app
```

#### 面试自测

**gcc 和 g++ 编译同一 cpp 为什么最后结果不同？**

> [!answer]- 展开参考回答
> 文件后缀可让两者都调用 C++ 前端，驱动默认链接集合仍有差异。结合程序说明时，输出经由标准库完成，便于在未链接的目标里观察外部引用。

#### 实战练习

分别运行 gcc demo.o 与 g++ demo.o，核对错误发生在链接阶段还是编译阶段。

> [!tip]- 验收思路与错误定位
> 如果手工补上 -lstdc++ 后链接通过，说明前端产物并未损坏。实际项目优先使用与目标相匹配的 C++ 驱动完成最终链接。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P105

[返回 CPP-01 · 从一行源码到第一份行情回执](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-01_C++20环境搭建与首程序解剖.md>)　与主线对照，完成实验后回原课继续。

### MinGW运行库部署 · MinGW

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

在 Windows 上检查 where.exe g++、g++ -dumpmachine 和运行库 DLL 来源。开发终端正常而独立目录失败时，检查是否依赖 PATH 中的运行库。

系统加载器解析导入表时会查找依赖库。开发环境的搜索路径可能隐式提供运行时，另一台机器还可能存在同名不同架构的文件。应检查实际导入项再确定部署清单。

#### 执行图解

```mermaid
flowchart LR
    N0["MinGW目标"]
    N0 --> N1["生成PE程序"]
    N1 --> N2["加载依赖DLL"]
    N2 --> N3["运行"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <iostream>
#include <string>

// 观察目标　打印 native 与指针宽度。
int main() {
    // 打印一段固定内容方便判断加载器是否成功进入用户程序。
    std::string label = "native";

    std::cout << label << " " << sizeof(void *) << '\n';
}
```

**预期结果**　打印 native 与指针宽度。

#### 配套操作

```PowerShell
g++ -dumpmachine
g++ -std=c++20 demo.cpp -o app.exe
objdump -p app.exe | Select-String 'DLL Name'
```

#### 面试自测

**为什么复制 exe 到另一目录可能失败？**

> [!answer]- 展开参考回答
> 系统加载器解析导入表时会查找依赖库。结合程序说明时，打印一段固定内容方便判断加载器是否成功进入用户程序。

#### 实战练习

用 objdump -p 查看 DLL Name，在干净测试目录启动并记录缺失项，不替换系统文件。

> [!tip]- 验收思路与错误定位
> 启动即报错且未输出 native 时，先从导入表核对直接依赖，再逐层检查依赖库的依赖。可以在独立目录复制已经确认允许部署的匹配运行库进行验证。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LNX-10_SSH密钥免密与网络排错工具]]
- **下一课**：[[ENG-02_头文件卫哨翻译单元与ODR规则]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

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
flowchart LR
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

> [!note]- 🔎 进阶拓展：PC 相对重定位公式、Name Mangling 编码与 LTO 边界
> - **链接器是怎么算出 `bd ff ff ff` 的？** x86-64 的 `e8` 是相对近调用指令（`call rel32`），CPU 执行时跳到 `下一条指令地址 + rel32`。链接器在 Pass 2 按公式 `S + A - P` 计算：目标函数地址 `S`（如 `0x401160`）+ 加数 `A`（`-4`，即下一条指令相对重定位点的偏移） - 重定位位置地址 `P`（`0x40119f`）= `-0x43` = 32 位补码 `0xffffffbd`，按小端序写入文件正是 `bd ff ff ff`！
> - **Itanium C++ ABI Name Mangling 规则**：前缀 `_Z` + 函数名长度 + 函数名 + 参数类型缩写（`i`=int, `d`=double, `v`=void）。这顺带防止了跨文件参数类型写错导致的静默破坏；但要注意**全局变量名不做类型修饰**，跨文件乱写 `extern double g_init;`（实际是 `int`）链接器不会报错！
> - **为什么跨 `.cpp` 默认不能做函数内联？** 因为传统独立编译时，编译 `main.cpp` 看不到 `math_demo.cpp` 里的函数体。只有开启 **`-flto`（Link-Time Optimization）**，编译器才会在 `.o` 里额外存一份中间表示（GIMPLE/LLVM IR），把跨文件内联推迟到链接阶段执行。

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

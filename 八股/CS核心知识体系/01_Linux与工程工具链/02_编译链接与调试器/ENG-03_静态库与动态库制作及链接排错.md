---
id: ENG-03
title: 静态库与动态库制作及链接排错
aliases:
  - ENG-03
  - 静态库与动态库
  - rpath与LD_LIBRARY_PATH
module: 01_Linux与工程工具链 / 02_编译链接与调试器
source_books:
  - "CS:APP 3e Ch.7.6 & Ch.7.10"
  - "Linux Programming Interface Ch.41-42"
  - "GNU ld & ld.so Manual"
prerequisites:
  - "[[ENG-01_编译链接四阶段与nm_objdump符号透视|ENG-01]]"
  - "[[ENG-02_头文件卫哨翻译单元与ODR规则|ENG-02]]"
status: todo
estimated_minutes: 40
tags:
  - engineering
  - static-library
  - shared-library
  - linker
  - rpath
---

# ENG-03：静态库与动态库制作及链接排错

> [!abstract] 🧭 本课定位
> 学完本课，你将理解静态库 `.a` 与动态库 `.so` 的底层打包和加载机制，能独立完成制作、链接，并彻底解决 `undefined reference` 与运行时找不到 `.so` 两大高频故障。
> - **前置依赖**：[[ENG-01_编译链接四阶段与nm_objdump符号透视|ENG-01]] · [[ENG-02_头文件卫哨翻译单元与ODR规则|ENG-02]]
> - **跨课联动**：[[CSAPP-07_ELF目标文件符号重定位与PLT_GOT|CS:APP GOT/PLT 动态链接]] · [[ENG-06_Modern_CMake核心Target与属性传播|ENG-06 Modern CMake]]
> - **上一课**：[[ENG-02_头文件卫哨翻译单元与ODR规则|ENG-02]] ｜ **下一课**：[[ENG-04_GDB调试器5分钟实战排错手册|ENG-04 GDB 调试器 5 分钟实战排错手册]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在真实 C/C++ 项目里，代码往往拆分成上百个 `.cpp` 文件。如果不把复用模块打包成库，工程会立刻撞上三个痛点：

- **命令失控与体积膨胀**：每次编译都得把几百个 `.o` 文件全敲进命令行；更糟的是，直接传入 `.o` 会把里面**完全没调用的函数也硬塞进最终程序**。
- **内存浪费严重**：如果服务器同时跑 50 个都依赖 `libc` 或基础数学库的进程，全靠静态复制会导致物理内存里存在 50 份一模一样的机器码。
- **升级维护噩梦**：一旦底层日志库修复了一个安全漏洞，如果代码全部静态焊死在几十个可执行文件里，就必须把全公司所有程序逐个重新编译部署。

为了在**部署独立性**与**内存/升级效率**之间做权衡，Linux ELF 体系演化出两种库形态：

- **静态库 `libxxx.a`（打包按需复制）**：本质是多个 `.o` 目标文件的归档压缩包。链接器只把程序**实际用到符号所在的 `.o`** 拷进可执行文件，跑起来不依赖外部文件。
- **动态库 `libxxx.so`（运行时共享租用）**：编译为位置无关代码（`-fPIC`）。链接阶段只往可执行文件里记下“我需要 `libxxx.so`”，真正运行时由系统加载器把 `.so` 映射到内存，供多个进程共享同一份只读代码页。

> [!summary] ⚡ 核心结论
> 1. **静态库按 `.o` 粒度按需提取**：用 `ar rcs` 打包；若该 `.a` 未来要被合入 `.so`，编译 `.o` 时也必须加 `-fPIC`。
> 2. **静态库链接顺序铁律**：GNU `ld` 从左向右单遍扫描，**依赖方放左边，被依赖的库放右边**（如 `g++ main.o -lA -lB`）。
> 3. **动态库运行时找路首选 `$ORIGIN`**：用 `-Wl,-rpath,'$ORIGIN/lib'` 把相对路径写进程序自身，既能随包迁移又不会污染全局 `LD_LIBRARY_PATH`。

---

## 二、核心原理分步讲透

### 2.1 静态库为什么会有“链接顺序”要求？

很多初学者都困惑：明明写了 `-lcalc`，为什么把它放在 `main.o` 左边就会报 `undefined reference`？答案在于 GNU `ld` 链接器的**单遍从左到右扫描策略**。

```mermaid
flowchart TD
    START["开始扫描命令行参数"] --> S1["1. 扫描 main.o"]
    S1 -->|"记录未定义符号 U: mul_add"| S2["2. 扫描 libcalc.a"]
    S2 -->|"提取含 mul_add 的 calc.o 并消除 U"| S3["3. 丢弃未用到的 unused_helper.o"]
    S3 --> OK["U 清空 → 链接成功"]
```

链接器从左向右逐个读取命令行参数时，内部会维护一张“**当前还缺哪些符号（未定义集合 U）**”的欠条清单：

1. **遇到普通 `.o` 文件（如 `main.o`）**：链接器**无条件**把整个 `.o` 合入最终程序，并把它调用但尚未定义的函数名记入欠条清单 `U`。
2. **遇到静态库 `.a` 文件（如 `libcalc.a`）**：链接器**不会全盘收下**，而是拿着当前欠条清单 `U` 去翻查 `.a` 的符号索引表；只有某个成员 `.o` 恰好能兑现 `U` 里的欠条，才把这个 `.o` 提出来合并（同时把该 `.o` 新引入的外部依赖加入 `U`），其余未被引用的 `.o` 直接丢弃。
3. **顺序写反会发生什么**：如果你写成 `g++ libcalc.a main.o`，链接器先看到 `libcalc.a` 时，欠条清单 `U` 还是空的，于是**一个 `.o` 都不提直接走过**；随后读到 `main.o` 产生 `mul_add` 欠条时，链接器**不会回头重扫**前面的 `.a`，最终报错 `undefined reference`。

### 2.2 动态库为什么必须加 `-fPIC`，运行时又去哪里找它？

动态库在编译和运行阶段解决两个关键问题：**多进程如何共享同一份代码**，以及**系统如何找到 `.so` 文件**。

```mermaid
flowchart TD
    subgraph PA["进程 A 虚拟地址空间"]
        PA_T["0x7f10_0000 .text (只读共享)"]
        PA_G["0x7f10_4000 .got (进程 A 私有)"]
    end

    subgraph PHY["物理内存 (RAM)"]
        P_TEXT["libcalc.so .text (全系统仅 1 份)"]
        P_GOTA["进程 A 私有数据页"]
        P_GOTB["进程 B 私有数据页"]
    end

    subgraph PB["进程 B 虚拟地址空间"]
        PB_T["0x7f88_0000 .text (只读共享)"]
        PB_G["0x7f88_4000 .got (进程 B 私有)"]
    end

    PA_T <--> P_TEXT
    PB_T <--> P_TEXT
    PA_G <--> P_GOTA
    PB_G <--> P_GOTB
```

**1. 为什么编译 `.so` 必须带 `-fPIC`（Position Independent Code）？**

- 动态库在进程 A 可能被加载到 `0x7f10_0000`，在进程 B 可能被加载到 `0x7f88_0000`（受 ASLR 随机地址保护影响）。
- 如果机器码里写死了绝对地址，加载器就必须修改 `.text` 代码段里的地址常量，一旦修改就会触发操作系统**写时复制（COW）**，每个进程被迫拷贝一份私有代码页，彻底失去共享省内存的意义。
- 加上 `-fPIC` 后，编译器改用“**当前指令指针 `RIP` + 固定偏移量**”去查本进程私有的全局偏移表（`.got`），使 `.text` 代码段保持 100% 只读，多进程完美共享同一份物理内存页。

**2. 运行时动态加载器 `ld-linux.so` 按什么顺序找 `.so`？**

可执行文件启动时，内核先加载动态加载器 `ld-linux-x86-64.so.2`，它读取 ELF 文件动态段里的 `DT_NEEDED` 库名，并严格按以下 **5 级优先级**搜索磁盘：

| 优先级 | 查找来源 | 写入/配置方式 | 工程建议 |
| :---: | :--- | :--- | :--- |
| **1** | `DT_RPATH` | 链接时加 `--disable-new-dtags` 写入 | 优先级高于环境变量，防劫持时用 |
| **2** | `LD_LIBRARY_PATH` | Shell 环境变量 `export LD_LIBRARY_PATH=...` | **仅限临时调试**，严禁写进生产全局环境 |
| **3** | `DT_RUNPATH` | 现代链接器 `-Wl,-rpath,'$ORIGIN/lib'` 默认写此项 | **便携打包首选**，随可执行文件相对寻址 |
| **4** | `/etc/ld.so.cache` | 配置文件加入 `/etc/ld.so.conf.d/` 后跑 `sudo ldconfig` | 系统级全局软件安装使用 |
| **5** | `/lib` 与 `/usr/lib` | 操作系统默认标准目录 | 系统基础库所在位置 |

### 2.3 静态库 vs 动态库核心选型对比

| 对比维度 | 静态库（`libxxx.a`） | 动态库（`libxxx.so`） |
| :--- | :--- | :--- |
| **制作命令** | `g++ -c` 生成 `.o`，再 `ar rcs libxxx.a *.o` | `g++ -fPIC -shared -o libxxx.so *.cpp` |
| **链接阶段行为** | 把用到的 `.o` 机器码直接拷入可执行文件 | 仅在 ELF 动态段记录库名，不拷贝函数体 |
| **裁切粒度** | 按 `.o` 文件粒度裁剪（未引用 `.o` 整体丢弃） | 整包加载（动态库内部相互依赖需随包发布） |
| **部署与热更新** | 单文件拷贝即跑；库更新需全量重编上游程序 | 需连同 `.so` 一起发布；ABI 兼容时可直接替换 `.so` |
| **典型场景** | 独立 CLI 工具、容器单二进制极简镜像 | 多进程共享组件、插件化架构、系统级基础库 |

> [!note]- 🔎 进阶拓展：循环依赖扫描、SONAME 三层软链与符号隐藏
> - **静态库循环依赖怎么破**：如果 `libA.a` 调 `libB.a` 的函数，同时 `libB.a` 又调 `libA.a` 的函数，简单做法是重复写 `g++ main.o -lA -lB -lA`；通用做法是使用组扫描 `g++ main.o -Wl,--start-group -lA -lB -Wl,--end-group`，强制 `ld` 反复重扫直到欠条集合 `U` 不再变化（性能较慢，架构上仍应打破循环依赖）。
> - **生产级 SONAME 三层命名规范**：线上发布动态库通常由三层组成——实体文件 `libcalc.so.1.2.3` ← **SONAME 软链** `libcalc.so.1`（编译时通过 `-Wl,-soname,libcalc.so.1` 写进 `DT_NEEDED`，只要大版本不变即可无缝热替换小版本）← **开发软链** `libcalc.so`（仅链接期 `-lcalc` 查找时使用）。
> - **符号隐藏瘦身（Visibility）**：默认 Linux 动态库会导出所有非 `static` 全局符号，导致符号表膨胀且易冲突。生产库建议加编译参数 `-fvisibility=hidden`，仅对公开 API 标注 `__attribute__((visibility("default")))`，再用 `nm -D -C libcalc.so | grep ' T '` 审计导出符号。

---

## 本章用到的命令参数与接口速查

### 1. 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` | `coreutils` / Bash | 递归创建 `include`/`src`/`lib` 工程目录并切入 | 静态/动态库命名须遵循 `lib<名>.a` / `lib<名>.so` 才能被 `-l<名>` 匹配 |
| `g++ -Iinclude -c src/calc.cpp -o calc.o` | GCC C++ 驱动 | `-I<dir>` 添加头文件搜索路径；`-c` 只编译不链接产出 `.o`；`-o` 指定输出文件 | `-I` 只影响预处理找 `.h/.hpp`，不管链接库 |
| `ar rcs lib/libcalc.a *.o` / `ar -t` | GNU Binutils `ar` | 打包静态库归档：`r` 插入/替换、`c` 不存在时创建不告警、`s` 写入符号索引表（等价 `ranlib`）；`ar -t` 列出包内成员 `.o` | **漏写 `s` 会导致链接器找不到符号** |
| `g++ -fPIC -shared src/... -o lib/libcalc.so` | GCC / 链接器 | `-fPIC` 生成位置无关代码（保证 `.text` 段只读多进程共享）；`-shared` 生成动态库（ELF `ET_DYN`） | 若静态库 `.a` 将来会被合入 `.so`，编 `.a` 的 `.o` **也必须加 `-fPIC`** |
| `-Llib` / `-lcalc` | 链接器参数 | `-L` 指定**链接期**库搜索目录；`-lcalc` 自动查找 `libcalc.so` 或 `libcalc.a` | 同目录并存时默认优先 `.so`；`-L` **不管程序运行时找库** |
| `-Wl,-rpath,'$ORIGIN/lib'` | GCC 透传给 `ld` | `-Wl,...` 把逗号后参数原样传给底层 `ld`；`-rpath` 写入运行时查找路径（现代 `ld` 默认写 `DT_RUNPATH`） | **`'$ORIGIN/lib'` 必须用单引号！** 用双引号会被 Bash 把 `$ORIGIN` 展开成空串 |
| `-Wl,-Bstatic` / `-Wl,-Bdynamic` | 链接器参数 | 切换后续 `-l` 仅选静态库或切回默认动态链接 | 指定完静态库后**必须切回 `-Bdynamic`**，防系统 `libc` 被强制静态链接 |
| `-Wl,--start-group ... -Wl,--end-group` | 链接器参数 | 强制 `ld` 反复重扫组内静态库以化解循环依赖 | 性能较慢，架构上仍应打破循环依赖 |
| `-Wl,-soname,libcalc.so.1` / `-fvisibility=hidden` | 链接器 / 编译器 | 写入动态库 SONAME 版本标识；默认隐藏所有非显式导出符号瘦身 `.so` | 配合 `__attribute__((visibility("default")))` 精准暴露公开 API |
| `nm -C` / `nm -D -C` / `grep -c ... \|\| true` | GNU Binutils / `grep` | `nm -C` 审计静态符号表；`-D` 查看动态库导出符号；`grep -c` 只输出匹配行数 | 无匹配时 `grep -c` 返回退出码 1，`\|\| true` 防脚本误报失败 |
| `ldd ./app_shared` | glibc 工具 | 模拟动态加载器解析程序依赖的全部 `.so` 及真实磁盘路径 | 看到 `not found` 即运行时缺库故障根因 |
| `readelf -d ./app_shared \| grep -E "NEEDED\|RUNPATH\|RPATH"` | GNU Binutils `readelf` | `-d` 解析 ELF `.dynamic` 动态段，检查依赖库名与内嵌寻址路径 | 可验证 `$ORIGIN/lib` 是否成功写入 `RUNPATH` |
| `LD_LIBRARY_PATH=./lib ./app` | 动态加载器环境变量 | 仅在本次进程启动时临时注入额外 `.so` 搜索路径 | 仅限临时调试，**严禁写进生产全局 `export`**（防劫持系统工具） |
| `sudo ldconfig` | 系统动态库缓存工具 | 刷新 `/etc/ld.so.cache` 二进制索引 | 修改 `/etc/ld.so.conf.d/*.conf` 后必跑 |

### 2. 头文件与 C++ 接口速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `#pragma once` | 预处理器扩展 | 防止单个翻译单元重复包含头文件 | 与 `#ifndef` 一样不管跨 `.cpp` 重复定义 |
| `std::cout` | `<iostream>` (C++98+) | 标准输出流 | 验证静态/动态链接运行输出 |
| `std::string_view` | `<string_view>` (C++17+) | 只读非拥有的字符串视图（指针 + 长度），零拷贝传参 | 不保证以 `\0` 结尾；不得绑定到已销毁的临时 `std::string` |
| `template <class T>` | C++ 泛型语法 | 函数/类模板：定义在使用点可见时才会按实参类型实例化 | 若藏在 `.cpp` 中，须显式实例化特定类型，否则跨文件链接报错 |
| `assert(...)` | `<cassert>` (C++98+) | 运行期调试断言 | 定义 `NDEBUG` 会失效 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

下面我们从零建立一个实验目录，用 4 个极简文件同时制作静态库与动态库，并逐条验证裁剪机制、`$ORIGIN` 相对寻址和常见报错。

### 3.1 准备目录与实验代码（按文件逐个理解）

**步骤 1：创建实验目录结构**

```bash
mkdir -p ~/cs-lab/eng03_lab/include ~/cs-lab/eng03_lab/src ~/cs-lab/eng03_lab/lib && cd ~/cs-lab/eng03_lab
```

- **作用**：建立标准的工程分层目录，并进入工作区。
- **参数解释**：
  - `mkdir -p`：递归创建目录，父目录不存在时自动补齐，已存在时不报错。
  - `include` 放对外头文件，`src` 放源码，`lib` 放即将生成的 `.a` 和 `.so`。

接下来在对应路径创建以下 4 个最小文件：

1. **`include/calc.h`**（对外接口声明，调用方只需要包含它）：
```cpp
#pragma once

int mul_add(int a, int b, int c);
```

2. **`src/calc.cpp`**（核心实现，独立为一个翻译单元）：
```cpp
#include "calc.h"

int mul_add(int a, int b, int c) {
    return a * b + c;
}
```

3. **`src/unused_helper.cpp`**（孤立辅助模块，专门用来验证静态库按 `.o` 粒度丢弃无用代码）：
```cpp
// main.cpp 完全不调用它，观察静态链接后它是否会出现在可执行文件中
int dead_code_helper() {
    return 99999;
}
```

4. **`src/main.cpp`**（主程序，只调用 `mul_add`）：
```cpp
#include "calc.h"
#include <iostream>

int main() {
    std::cout << "mul_add(3, 4, 5) = " << mul_add(3, 4, 5) << "\n";
    return 0;
}
```

### 3.2 实验一：静态库制作、链接与按 `.o` 裁剪验证

**步骤 2：把库的源码分别编译为 `.o` 目标文件**

```bash
g++ -Iinclude -c src/calc.cpp -o calc.o
```

- **作用**：只做预处理、编译、汇编，生成尚未链接的机器码目标文件 `calc.o`。
- **参数解释**：
  - `-Iinclude`：告诉编译器去 `include/` 目录寻找 `#include "calc.h"`。
  - `-c`：只编译不链接（Compile only），产出 `.o` 文件而不寻找 `main` 函数。
  - `-o calc.o`：指定输出文件名。

同样地，把未使用的辅助模块也编译成独立的 `.o`：

```bash
g++ -Iinclude -c src/unused_helper.cpp -o unused_helper.o
```

**步骤 3：用 `ar` 将多个 `.o` 打包成静态库 `libcalc.a`**

```bash
ar rcs lib/libcalc.a calc.o unused_helper.o
```

- **作用**：把 `calc.o` 和 `unused_helper.o` 打包成静态库，并生成供链接器快速查找的符号索引。
- **参数解释**：
  - `ar`：Linux 归档打包工具（Archive），静态库命名必须以 `lib` 开头、`.a` 结尾，才能匹配 `-lcalc`。
  - `r`（replace）：把 `.o` 插入归档包，若同名成员已存在则替换。
  - `c`（create）：归档文件不存在时自动创建，不输出创建警告。
  - `s`（index）：在归档头部写入符号索引表（等价于单独执行 `ranlib`），**没有 `s` 会导致链接器找不到符号**。

用 `ar -t` 检查包里确实装了两个 `.o`：

```bash
ar -t lib/libcalc.a
```

- **预期输出**：
```text
calc.o
unused_helper.o
```

**步骤 4：编译 `main.cpp` 并静态链接成可执行文件 `app_static`**

```bash
g++ -Iinclude -c src/main.cpp -o main.o
```

接着把 `main.o` 放在左边，静态库放在右边完成链接：

```bash
g++ main.o lib/libcalc.a -o app_static
```

- **作用**：触发 GNU `ld` 扫描 `main.o` 的 `mul_add` 欠条，并从 `lib/libcalc.a` 中提取 `calc.o` 合并生成 `app_static`。
- **关键对比**：这里也可以写成 `g++ main.o -Llib -lcalc -o app_static`，`-Llib` 指定搜索路径，`-lcalc` 会自动去拼 `lib` + `calc` + `.a`/`.so`。

**步骤 5：运行静态程序并验证 `unused_helper.o` 是否被裁剪**

```bash
./app_static
```

- **预期输出**：`mul_add(3, 4, 5) = 17`

再用 `nm` 审计 `app_static` 的符号表，检查 `dead_code_helper` 是否被塞进了最终二进制：

```bash
nm -C app_static | grep -c dead_code_helper || true
```

- **参数解释**：
  - `nm`：列出 ELF 文件中的符号表。
  - `-C`：自动把 C++ 修饰名（如 `_Z16dead_code_helperv`）反修饰回人类可读的函数名 `dead_code_helper()`。
  - `grep -c`：只统计匹配行数；`|` 后加 `|| true` 是因为找不到时 `grep` 返回退出码 1，避免脚本误以为报错。
- **预期输出**：`0`（说明链接器发现没人引用 `unused_helper.o`，整个 `.o` 被干净丢弃，不会白白撑大可执行文件）。

### 3.3 实验二：动态库制作、`$ORIGIN` 寻址与依赖透视

**步骤 6：编译生成位置无关的动态库 `libcalc.so`**

```bash
g++ -Iinclude -fPIC -shared src/calc.cpp src/unused_helper.cpp -o lib/libcalc.so
```

- **作用**：一步编译并链接出可被多进程共享的动态库 `lib/libcalc.so`。
- **参数解释**：
  - `-fPIC`：生成位置无关代码（Position Independent Code），确保 `.so` 加载到任意虚拟地址都能只读共享 `.text` 段。
  - `-shared`：指示链接器不要找 `main` 函数，而是生成一个共享目标文件（ELF `ET_DYN` 类型）。

**步骤 7：链接动态版本 `app_shared` 并注入 `$ORIGIN` 相对路径**

```bash
g++ main.o -Llib -lcalc -Wl,-rpath,'$ORIGIN/lib' -o app_shared
```

- **作用**：把 `main.o` 动态链接到 `libcalc.so`，并将运行时搜索目录写进 `app_shared` 自己的 ELF 头部。
- **参数解释（重点）**：
  - `-Llib`：告诉链接器在**编译链接期**去 `./lib` 目录下找库文件。
  - `-lcalc`：查找名为 `libcalc.so`（或 `libcalc.a`）的库；同目录下两者共存时，默认**优先选择 `.so`**。
  - `-Wl,...`：表示“把逗号后面的参数原封不动透传给底层链接器 `ld`”，因为 `g++` 自己不认识 `-rpath`。
  - `'$ORIGIN/lib'`：**必须用单引号包裹！** 如果用双引号，Bash 会把 `$ORIGIN` 当成环境变量展开成空字符串；单引号保留字面量 `$ORIGIN`，让运行时的 `ld.so` 把它动态解析为“当前可执行文件所在的目录”。

**步骤 8：运行 `app_shared` 并用 `ldd`、`readelf` 透视动态段**

```bash
./app_shared
```

- **预期输出**：`mul_add(3, 4, 5) = 17`

紧接着查看动态加载器实际解析到的 `.so` 路径：

```bash
ldd ./app_shared | grep calc
```

- **参数解释**：`ldd` 模拟动态加载器启动 `app_shared`，打印它所需全部动态库及解析到的磁盘绝对路径。
- **预期输出与解读**：
```text
	libcalc.so => /home/user/cs-lab/eng03_lab/./lib/libcalc.so (0x00007f...)
```
  - 看到 `=>` 右侧指向了 `lib/libcalc.so`，而不是 `not found`，证明 `$ORIGIN/lib` 已成功生效。

再用 `readelf -d` 直接查看写入 ELF 文件内部的动态段标签：

```bash
readelf -d ./app_shared | grep -E "NEEDED|RUNPATH|RPATH"
```

- **参数解释**：
  - `readelf -d`：解析 ELF 的 `.dynamic` 动态段信息。
  - `grep -E`：启用扩展正则同时过滤 `NEEDED`、`RUNPATH` 或 `RPATH` 行。
- **预期输出与解读**：
```text
 0x0000000000000001 (NEEDED)             Shared library: [libcalc.so]
 0x0000000000000001 (NEEDED)             Shared library: [libstdc++.so.6]
 0x000000000000001d (RUNPATH)            Library runpath: [$ORIGIN/lib]
```
  - `NEEDED` 记录了程序启动必须依赖的库名；`RUNPATH` 证实 `[$ORIGIN/lib]` 已经焊死在可执行文件里，你把整个 `eng03_lab` 文件夹拖到任意路径也能直接运行。

### 3.4 改一行看现象（反向破坏验证）

**实验 A：颠倒静态库顺序，亲手复现 `undefined reference`**

```bash
g++ lib/libcalc.a main.o -o app_fail
```

- **预期现象**：链接立即失败，报错 `main.cpp:(.text+0x...): undefined reference to 'mul_add(int, int, int)'`。
- **原理解析**：`ld` 先扫描 `libcalc.a` 时欠条集合 `U` 为空，跳过所有 `.o`；随后扫描 `main.o` 缺 `mul_add` 时已不再回头。

**实验 B：去掉 `-rpath`，复现运行时缺库并用 `LD_LIBRARY_PATH` 临时救活**

```bash
g++ main.o -Llib -lcalc -o app_no_rpath
```

执行 `./app_no_rpath`（编译能过，运行时必崩）：

- **预期报错**：`./app_no_rpath: error while loading shared libraries: libcalc.so: cannot open shared object file: No such file or directory`。
- **原理解析**：`-Llib` 只管编译链接期，链接一结束路径就丢了；运行时 `ld.so` 在系统默认目录里找不到 `libcalc.so`。

此时仅在当前进程临时注入环境变量即可救活：

```bash
LD_LIBRARY_PATH=./lib ./app_no_rpath
```

- **预期输出**：`mul_add(3, 4, 5) = 17`（环境变量仅作用于该次进程启动，不污染当前 Shell 后续命令）。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：把 `-l` 写在依赖方左侧 + 生产环境全局 `export LD_LIBRARY_PATH`

```diff
- g++ -Llib -lcalc src/main.cpp -o app
- export LD_LIBRARY_PATH=$PWD/lib && ./app
+ g++ src/main.cpp -Iinclude -Llib -lcalc -Wl,-rpath,'$ORIGIN/lib' -o app
+ ./app
```

- **错误原因**：依赖方放右边会让单遍扫描的 `ld` 直接略过静态库；而全局设置 `LD_LIBRARY_PATH` 会污染同机其他程序（例如让系统自带工具误加载了你项目里的旧版 `libssl.so`）。
- **正确做法**：永远遵守“**谁依赖别人，谁放左边**”，并用单引号包裹的 `'$ORIGIN/lib'` 实现随包便携寻址。

### 4.2 踩坑 2：静态库未来要合入 `.so` 时忘加 `-fPIC`，或同目录混淆 `.a`/`.so`

```diff
- g++ -c utils.cpp -o utils.o && ar rcs libutils.a utils.o
- g++ main.o -L/usr/local/lib -lfoo -o app
+ # 1. 若静态库将来会被另一个动态库静态合入，编译 .o 时就必须加 -fPIC
+ g++ -fPIC -c utils.cpp -o utils.o && ar rcs libutils.a utils.o
+ # 2. 同目录并存 .a/.so 且只想静态链接 foo 时，先切 -Bstatic 再切回 -Bdynamic
+ g++ main.o -L/usr/local/lib -Wl,-Bstatic -lfoo -Wl,-Bdynamic -o app
```

- **错误原因**：当 `.a` 被合入 `.so` 时，它的机器码会进入 `.so` 的只读共享 `.text` 段，没有 `-fPIC` 会触发链接报错 `relocation R_X86_64_PC32 ... recompile with -fPIC`。此外，`ld` 看到同目录有 `.so` 时默认优先动态链接。
- **正确做法**：工程内打包 `.a` 建议习惯性统一开启 `-fPIC`；精准指定静态库后切记加 `-Wl,-Bdynamic`，否则后面的系统 `libc` 也会被强制静态链接。

### 4.3 排错速查：静态库与动态库高频报错对照

| 报错现象 | 发生阶段 | 常见根因 | 最小排查动作 |
| :--- | :--- | :--- | :--- |
| `cannot find -lfoo` | 链接期 | 缺 `-L` 搜索路径，或文件名不是 `libfoo.a`/`libfoo.so` | 检查 `-L` 路径与实际文件名大小写 |
| `undefined reference`（库已传） | 链接期 | 静态库写在依赖方 `.o` 左侧；循环依赖；或 `.a` 缺索引 | 调整顺序（依赖方左、被依赖库右）；`ar -s` 重建索引；必要时 `--start-group` |
| `relocation R_X86_64_PC32 ... -fPIC` | 链接期 | 把未开 `-fPIC` 编译的 `.o`/`.a` 合入了 `.so` | 给静态库源码补 `-fPIC` 重编 |
| `error while loading shared libraries` | 运行期 | `ld-linux.so` 未找到 `.so`（`-L` 只管链接不管运行） | `ldd ./app` 定位 `not found`；`readelf -d ./app` 核对 `RUNPATH`/`RPATH` |
| 替换新 `.so` 后行为异常或崩溃 | 运行期 | 大版本 ABI 不兼容（类布局/虚表/标准库不匹配） | 核对 SONAME 版本号软链与构建工具链一致 |

---

## 五、自测与面试追问

**1. 为什么 `g++ -lfoo main.o` 会报 `undefined reference`，而 `g++ main.o -lfoo` 就成功？如果 `libA.a` 和 `libB.a` 循环依赖怎么办？**
**2. 程序运行时报 `cannot open shared object file`，有哪些排查手段与根治方案？`-L` 和 `-Wl,-rpath` 本质区别是什么？**
**3. 为什么有时制作静态库 `.a` 也会被链接器要求加 `-fPIC`？**
---

> [!tip]- 💡 点击查看解析
> 1. **单遍扫描规则**：GNU `ld` 从左到右扫描参数并维护“未定义符号集合 `U`”。把 `-lfoo` 放左边时 `U` 为空，链接器一个 `.o` 都不提取直接跳过；后面扫 `main.o` 产生缺失符号时不会回头重扫。
>    - **循环依赖解法**：简单场景可重复传参（`g++ main.o -lA -lB -lA`）；通用解法是使用组扫描 `-Wl,--start-group -lA -lB -Wl,--end-group`，强制 `ld` 循环重扫直至 `U` 不再缩小（架构上仍应解耦打破循环依赖）。
> 2. **排查手段**：用 `ldd ./app` 定位哪一个 `.so` 显示 `not found`；用 `readelf -d ./app | grep -E 'RPATH|RUNPATH'` 检查内嵌搜索路径。
>    - **根治方案**：便携打包软件链接注入 `-Wl,-rpath,'$ORIGIN/../lib'`；系统级安装则将路径写入 `/etc/ld.so.conf.d/*.conf` 后执行 `sudo ldconfig` 刷新 `/etc/ld.so.cache`。
>    - **本质区别**：`-L` 仅在**编译链接期**供 `ld` 查找库文件，链接完即丢弃；`-Wl,-rpath` 把搜索路径写进 ELF 文件动态段，在**程序启动运行时**供 `ld-linux.so` 使用。
> 3. 静态库本质只是 `.o` 文件的归档包。当下游把这个 `.a` 静态合入另一个**动态库 `.so`** 时，静态库里的机器码会被完整搬进 `.so` 的共享 `.text` 段中。
>    - 操作系统要求整个 `.so` 的代码段能在多进程间只读共享并重定位到任意虚拟基址，因此哪怕来自 `.a` 的目标文件也必须提前以 `-fPIC` 编译。

---

## 六、本课通关打卡

- [ ] 我能分步用 `g++ -c` + `ar rcs` 制作静态库，并用 `g++ -fPIC -shared` 制作动态库。
- [ ] 我能用 GNU `ld` 从左到右的扫描规则解释 `undefined reference`，并能排查循环依赖与裁剪粒度。
- [ ] 我已掌握 `ldd`、`readelf -d` 和 `-Wl,-rpath,'$ORIGIN/lib'`，能独立解决运行时缺 `.so` 报错。


<!-- roadmap135:begin -->
## P115

[返回 CPP-30 · 让类型和长度成为编译期参数](<../../02_现代C++从零到工业级实战/05_泛型模板、STL容器算法与C++20现代特性/CPP-30_类模板特化偏特化与非类型模板参数.md>)　先完成语言主线，再按本节要求准备外部环境。

### 库接入的四个阶段 · Working with Libraries

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

把接入分成声明可见、符号可解析、运行时可加载、接口契约正确四关。分别拿掉 include、链接目标和运行时搜索路径，记录三种不同失败。

编译时只需要知道声明与调用是否合法，定义必须在链接时可解析。示例把接口和实现放在同一文件便于运行，再拆成静态库即可观察对象提取和符号解析。

#### 执行图解

```mermaid
flowchart TD
    N0["消费端"]
    N0 --> N1["声明"]
    N1 --> N2["链接实现"]
    N2 --> N3["调用"]
    N3 --> N4["核对接口行为"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <string_view>

// 编译时只需要知道声明与调用是否合法，定义必须在链接时可解析。
namespace lib {
bool valid(std::string_view s);
}
bool lib::valid(std::string_view s) {
    return !s.empty();
}

int main() {
    // 把声明和定义写在两个位置，便于拆成消费端与独立库。
    // 预期结果　非空通过，空输入被拒绝
    assert(lib::valid("ok"));

    assert(!lib::valid(""));
}
```

**预期结果**　非空通过，空输入被拒绝。

#### 配套操作

```sh
# 按练习拆分为 lib.cpp、声明头与 main.cpp 后执行
g++ -std=c++20 -c lib.cpp -o lib.o
ar rcs libcheck.a lib.o
g++ -std=c++20 main.cpp -L. -lcheck -o app
```

#### 面试自测

**怎样把接口错误与链接错误分开？**

> [!answer]- 展开参考回答
> 编译时只需要知道声明与调用是否合法，定义必须在链接时可解析。结合程序说明时，把声明和定义写在两个位置，便于拆成消费端与独立库。

#### 实战练习

拆为库和应用，省略归档文件复现链接失败，再恢复并验证空输入。

> [!tip]- 验收思路与错误定位
> 静态归档通常按尚待解析的符号提取成员。在 GNU 链接实验中把归档放在消费对象之后，再反向比较。若符号本身不一致，调整顺序无法修复签名错误。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

## P116

[返回 CPP-30 · 让类型和长度成为编译期参数](<../../02_现代C++从零到工业级实战/05_泛型模板、STL容器算法与C++20现代特性/CPP-30_类模板特化偏特化与非类型模板参数.md>)　先完成语言主线，再按本节要求准备外部环境。

### 头文件库与模板 · Library Inclusion

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

include 让编译器看到声明，非头文件库通常还要参与链接。调用 fmt::format 时配对 fmt::fmt，若选纯头模式则按该包导出的目标统一配置。

头文件库把所需定义通过包含传给消费端，模板可在使用处实例化。若头中仍引用预编译实现，则还需链接。不同翻译单元必须对配置宏达成一致。

#### 执行图解

```mermaid
flowchart LR
    N0["包含声明"]
    N0 --> N1["模板实例化"]
    N1 --> N2["使用标准库接口"]
    N2 --> N3["得到42"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 头文件库把所需定义通过包含传给消费端，模板可在使用处实例化。
template <class T> T add(T a, T b) {
    return a + b;
}

int main() {
    // 调用方分别实例化整数和浮点版本，两者都需要可见的模板定义。
    int n = add(20, 22);

    // 预期结果　同一模板分别得到 42 与 1.0
    assert(n == 42 && add(0.5, 0.5) == 1.0);
}
```

**预期结果**　同一模板分别得到 42 与 1.0。

#### 面试自测

**为什么某些库只加头就能使用？**

> [!answer]- 展开参考回答
> 头文件库把所需定义通过包含传给消费端，模板可在使用处实例化。结合程序说明时，调用方分别实例化整数和浮点版本，两者都需要可见的模板定义。

#### 实战练习

把模板抽到 api.hpp，单独编译两个使用方；再只保留声明观察失去定义的影响。

> [!tip]- 验收思路与错误定位
> 若要把模板实现留在一个源文件里，可对明确支持的类型显式实例化。只生成 int 版本后再调用 double，预期出现该版本缺失的链接诊断。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-02_头文件卫哨翻译单元与ODR规则]]
- **下一课**：[[ENG-04_GDB调试器5分钟实战排错手册]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

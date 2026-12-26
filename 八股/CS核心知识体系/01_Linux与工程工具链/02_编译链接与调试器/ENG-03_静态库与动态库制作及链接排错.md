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

> [!abstract] 本课定位
> - **核心目标**：一次讲透静态库 `.a` 与动态库 `.so` 的打包原理、链接顺序铁律、`-fPIC` 位置无关代码机制、运行时 5 级搜索路径和 `$ORIGIN`，并备齐工作与面试高频排障清单。
> - **先修**：[[ENG-01_编译链接四阶段与nm_objdump符号透视]] · [[ENG-02_头文件卫哨翻译单元与ODR规则]]
> - **延伸阅读**：GOT 与 PLT 底层细节见 [[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]]；现代工程接入见 [[ENG-06_Modern_CMake核心Target与属性传播]]。
> - **上一课**：[[ENG-02_头文件卫哨翻译单元与ODR规则]] ｜ **下一课**：[[ENG-04_GDB调试器5分钟实战排错手册]]

---

## 一、库接入的四道关与动静态库选型

### P115

接入任何第三方或内部库，本质上要过四道独立关卡。把失败归属到对应那一关，排错速度翻十倍：

1. **声明可见**：预处理与编译能通过 `#include` 找到头文件（缺则查 `-I` 搜索路径）。
2. **符号可解析**：链接期能找到函数定义实体（缺则查 `-L` `-l` 库顺序与签名）。
3. **运行时可加载**：启动时系统动态加载器能定位到 `.so`（Linux）或 `.dll`（Windows）。
4. **接口契约正确**：参数语义、返回值、内存释放责任和 ABI 版本双方一致。

### 静态库 `libxxx.a` vs 动态库 `libxxx.so`

| 对比维度 | 静态库 `libxxx.a` | 动态库 `libxxx.so` |
| :--- | :--- | :--- |
| 打包命令 | `ar rcs libxxx.a *.o` | `g++ -fPIC -shared -o libxxx.so *.cpp` |
| 链接行为 | 按 `.o` 粒度拷入被引用代码 | 只记录 `DT_NEEDED` 库名，不拷贝代码 |
| 磁盘与内存 | 单文件体积大，多进程各占副本 | 体积小，多进程共享只读代码页 |
| 升级维护 | 改库须重编上游全部程序 | ABI 兼容时替换 `.so` 即可生效 |
| 常见场景 | 独立 CLI 工具 极简容器镜像 | 多进程共享组件 插件系统 系统基础库 |

- **参数拆解**：
  - `ar rcs libcalc.a calc.o`：`r` 插入或替换成员；`c` 归档不存在时创建且不警告；`s` 生成符号索引（等价 `ranlib`，缺它链接器找不到符号）。查看包内成员用 `ar -t libcalc.a`。
  - `-Iinclude` 加头文件目录（编译期）；`-Llib` 加库搜索目录（链接期）；`-lcalc` 匹配 `libcalc.so`（同目录共存时**默认优先动态库**）或 `libcalc.a`。

### P116

**纯头文件库（Header-Only）为什么只 `#include` 不用链接？**

纯头文件库把函数标记为 `inline` 或写成函数模板，编译期在使用处直接看到完整定义并实例化。只要头文件里仍引用了某个预编译实现文件里的非 `inline` 符号，就依然需要配对链接库目标（例如 `fmt` 的编译模式须链 `fmt::fmt`）。不同翻译单元之间还要保持配置宏完全一致。

---

## 二、静态库单遍扫描与链接顺序铁律

GNU `ld` 链接器按命令行**从左向右单遍扫描**，内部维护一张“当前未决欠条集合 `U`”：

```mermaid
flowchart TD
    START["开始从左到右扫描参数"] --> S1["1. 扫描 main.o"]
    S1 -->|"记录未定义符号 U: mul_add"| S2["2. 扫描 libcalc.a"]
    S2 -->|"提取含 mul_add 的 calc.o 并消除 U"| S3["3. 未被引用的 unused.o 直接丢弃"]
    S3 --> OK["U 清空 -> 链接成功"]
```

- 遇到 `.o` 文件：**无条件**整块合入，并将其外部引用加入欠条集合 `U`。
- 遇到 `.a` 静态库：**按 `.o` 粒度按需提取**。只把能兑现当前 `U` 的成员 `.o` 拉进来，未被引用的 `.o` 整个丢弃不撑大二进制。
- **顺序写反为何必挂**：写成 `g++ -Llib -lcalc main.o` 时，先扫 `libcalc.a` 的那一刻 `U` 是空的，一个 `.o` 都不会提；后面扫 `main.o` 产生欠条后 `ld` **不会回头重扫**，直接报 `undefined reference`。

**静态库循环依赖怎么破？** 如果 `libA.a` 调 `libB.a`，同时 `libB.a` 又调 `libA.a`，短期可重复传 `-lA -lB -lA`，或使用组扫描强制 `ld` 循环重扫直到 `U` 不再变化（性能略慢，长期应解耦架构）：

```bash
g++ main.o -Llib -Wl,--start-group -lA -lB -Wl,--end-group -o app
```

---

## 三、动态库 `-fPIC` 与运行时 5 级搜索路径

### 1. 为什么编译 `.so` 必须加 `-fPIC`？

动态库在进程 A 和进程 B 里会被 ASLR 加载到**完全不同的虚拟基址**。如果机器码写死了绝对地址，加载器就必须改写 `.text` 代码段，一旦修改就会触发写时复制（COW），每个进程被迫拷贝一份私有代码页，彻底失去共享内存的意义。

加上 `-fPIC`（Position Independent Code）后，代码改用“当前指令指针 `RIP` + 固定偏移”查本进程私有的全局偏移表（`.got`），使 `.text` 代码段保持 100% 只读共享：

```mermaid
flowchart TD
    PA["进程 A (.text 只读映射 + 私有 .got)"]
    PB["进程 B (.text 只读映射 + 私有 .got)"]
    RAM["物理内存: libcalc.so .text (全系统仅 1 份)"]
    PA --> RAM
    PB --> RAM
```

- **容易忽略的坑**：如果某个静态库 `.a` 将来会被**静态合入一个动态库 `.so`**，编译该 `.a` 的 `.o` 时也必须加 `-fPIC`，否则链接 `.so` 会报错 `recompile with -fPIC`。

### 2. 动态加载器 `ld-linux.so` 搜索 `.so` 的 5 级优先级

可执行文件启动时，系统读取 ELF 动态段的 `DT_NEEDED` 依赖名，按顺序查找：

| 优先级 | 搜索来源 | 写入方式 | 建议 |
| :---: | :--- | :--- | :--- |
| 1 | `DT_RPATH` | 旧式 `--disable-new-dtags` | 少用（压过环境变量） |
| 2 | `LD_LIBRARY_PATH` | 环境变量 | 仅临时调试，禁写生产全局 |
| 3 | `DT_RUNPATH` | `-Wl,-rpath,'$ORIGIN/lib'` | **便携随包发布首选** |
| 4 | `/etc/ld.so.cache` | 配置后跑 `sudo ldconfig` | 系统级全局安装 |
| 5 | `/lib` `/usr/lib` | 系统默认目录 | 系统基础库 |

- **黄金写法**：`g++ main.o -Llib -lcalc -Wl,-rpath,'$ORIGIN/lib' -o app`
  - `-Wl,...` 把逗号后参数透传给底层链接器 `ld`。
  - **`'$ORIGIN/lib'` 必须用单引号**！若用双引号，Bash 会把 `$ORIGIN` 当成空环境变量展开掉；单引号保留字面量，让运行时 `ld.so` 将其解析为“可执行文件所在目录”。
- **排错两件套**：
  - `ldd ./app`：打印运行时每个依赖 `.so` 实际解析到的路径（`not found` 就是缺库；只对可信程序执行）。
  - `readelf -d ./app`（可配合 `grep -E 'NEEDED|RUNPATH|RPATH'`）：直接检查写入 ELF 头的动态段信息。
  - `nm -D -C libcalc.so`：查看动态库导出符号（`-D` 动态符号表，`-C` 反修饰）。

> [!note]- 可选补充：SONAME 三层软链与符号隐藏瘦身
> - **SONAME 三层命名**：实体 `libcalc.so.1.2.3` ← SONAME 软链 `libcalc.so.1`（`-Wl,-soname,libcalc.so.1` 写进 `DT_NEEDED`，大版本不变即可无缝热替换）← 开发软链 `libcalc.so`（仅链接期 `-lcalc` 使用）。
> - **符号隐藏**：默认动态库导出所有非 `static` 全局符号。生产库可加 `-fvisibility=hidden`，仅对公开 API 标记 `__attribute__((visibility("default")))`，减小符号表并避免冲突。

---

## 四、高频踩坑与报错对照（错对同框）

```bash
# 错 1：静态库放左边，且生产环境全局 export LD_LIBRARY_PATH
g++ -Llib -lcalc main.o -o app
export LD_LIBRARY_PATH=$PWD/lib

# 对：依赖方放左边、被依赖库放右边；用单引号 $ORIGIN 随包相对寻址
g++ main.o -Llib -lcalc -Wl,-rpath,'$ORIGIN/lib' -o app

# 错 2：同目录并存 .a 和 .so 时直接 -lfoo（默认会动态链接 .so）
# 对：精确切回静态再切回动态，避免把系统 libc 也静态化
g++ main.o -Llib -Wl,-Bstatic -lfoo -Wl,-Bdynamic -o app
```

| 报错现象 | 阶段 | 常见根因与最小动作 |
| :--- | :--- | :--- |
| `cannot find -lfoo` | 链接期 | 缺 `-L` 或文件名不是 `libfoo.a` `libfoo.so` |
| `undefined reference`（库已传） | 链接期 | 库写在 `.o` 左边、循环依赖、或 `.a` 缺 `s` 索引 |
| `relocation ... -fPIC` | 链接期 | 未开 `-fPIC` 的 `.o` `.a` 被合入了 `.so` |
| `error while loading shared libraries` | 运行期 | `-L` 只管链接不管运行；查 `ldd` 和 `readelf -d` |

---

## 五、多工具链与跨机依赖链接排错清单

排错前先定位**首次失败发生在哪个阶段**，不要把运行期缺库误当成编译期问题：

```mermaid
flowchart TD
    S0["源码 头文件 第三方依赖"] --> S1["预处理与编译 (.cpp -> .o)<br/>查 -std 宏 头路径 声明"]
    S1 --> S2["链接 (.o 与库 -> 可执行文件)<br/>查漏编目标 签名修饰 库顺序"]
    S2 --> S3["启动与动态加载<br/>查架构 x64 x86 .so DLL 路径与运行库"]
    S3 --> S4["运行时逻辑与崩溃<br/>查工作目录 权限 断言 NDEBUG 调试器"]
```

### 1. 先确定到底是谁在编译（6 项排错基线）

编辑器（VS Code 等）只负责编辑与代码索引，终端里的编译器驱动才决定实际构建行为：

- **GCC 与 MinGW-w64**：Linux 默认通常为 GCC；Windows 常见 MinGW-w64 配 GCC。
- **MSVC**：Visual Studio 是开发环境，真正编译器驱动是 `cl`。
- **Clang 与 LLVM**：LLVM 是编译器基础设施，`clang++` 可面向不同 ABI，不自动指定标准库（可能是 `libstdc++` 或 `libc++`）。
- **Intel C++**：先区分传统编译器还是基于 LLVM 的新驱动（`icpx` `icx-cl`）。

跨环境排错建议先记录 **6 项基线**：编译器完整路径、版本号、目标架构、标准库、语言模式、完整构建命令。

> [!important] 区分标准开关与标准库实现
> 传入 `-std=c++20` 和当前工具链拥有对应标准库实现是两回事（例如 `std::format` 需分别核对编译器版本、头文件是否存在、特性测试宏，以及最小调用的编译与链接）。若 IDE 标红而命令行编译成功，优先检查索引器读取的 `compile_commands.json`。

### 2. 分离编译与跨机启动失败速查

以 `main.cpp` 调用 `parse.cpp`（均包含 `parse.hpp`）为例：

```bash
# -c 只编译汇编输出 .o 不链接   -O0 关优化   -g 带调试符号   -o 指定输出名
g++ -std=c++17 -g -O0 -c main.cpp -o main.o
g++ -std=c++17 -g -O0 -c parse.cpp -o parse.o
nm -C main.o     # 看未定义引用 U parse(...)；Windows MSVC 用 dumpbin /symbols
nm -C parse.o    # 看已定义符号 T parse(...)
g++ main.o parse.o -o check_parse
```

- **漏传 `parse.o` 反而链接成功**：说明定义仍留在头文件里，或者 `main.cpp` 根本没有实际调用 `parse`。
- **两边 `.o` 都编过却报 `undefined reference`**：对比 `nm -C` 的 `U` 与 `T` 签名，常见原因是一边 `std::string_view`、另一边 `std::string`。
- **别人机器能跑、换一台启动失败，第一轮优先索取 4 项证据**：
  1. 运行时报错原文或进程退出码。
  2. 可执行文件与动态库的目标架构（`x64` 还是 `x86`）。
  3. 动态库实际加载路径与版本（Linux 查 `ldd` 与 `rpath`，Windows 查 DLL 搜索路径）。
  4. 若**已进入 `main` 之后**才失败：再查工作目录、输入文件是否存在、读写权限与未捕获异常。

---

## 六、记忆锚点速记卡

- **四个关卡**：声明可见（`-I`） → 符号可解析（`-L` `-l` 左依赖右被依赖） → 运行时可加载（`$ORIGIN` `ldconfig`） → ABI 契约一致。
- **三个常用命令**：`ar rcs libfoo.a *.o` 打静态库；`g++ -fPIC -shared -o libfoo.so` 打动态库；`ldd` + `readelf -d` 查运行缺库。
- **核心警惕**：`$ORIGIN` 必套单引号；`-Bstatic` 后面必接 `-Bdynamic`；临时调试才用 `LD_LIBRARY_PATH=... ./app`。

更多命令参数见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 静态库（`.a`）和动态库（`.so`）在链接时机、体积、共享和升级上有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 静态库在链接期把被引用的 `.o` 直接拷入可执行文件（按 `.o` 粒度裁剪），体积大、部署独立但升级需重编上游；动态库在运行期按需映射，体积小、多进程共享只读代码页、ABI 兼容时替换 `.so` 即可升级，但需保证目标机找得到对应 `.so`。

### 2. [易混辨析] 为什么 `g++ -lfoo main.o` 会报 `undefined reference`，而 `g++ main.o -lfoo` 就成功？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> GNU `ld` 从左向右单遍扫描参数。先扫 `-lfoo` 时未决符号集合 `U` 为空，一个 `.o` 都不提取；后面扫 `main.o` 产生缺失符号时不再回头重扫。铁律是依赖方放左、被依赖库放右。循环依赖可用 `--start-group` `--end-group`。

### 3. [机制追问] 为什么动态库必须加 `-fPIC`？静态库什么时候也要加 `-fPIC`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 动态库在 ASLR 下加载基址不固定，`-fPIC` 通过相对寻址和进程私有 GOT 避免改写 `.text` 触发写时复制，保证代码页只读共享。当一个静态库 `.a` 将要被静态合入另一个动态库 `.so` 时，编译 `.a` 里的 `.o` 也必须加 `-fPIC`。

### 4. [基础必答] Linux 运行时查找动态库的优先级顺序是什么？`-L` 和 `-Wl,-rpath` 区别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 顺序：`DT_RPATH` → `LD_LIBRARY_PATH` → `DT_RUNPATH`（现代 `-rpath` 默认写此项） → `/etc/ld.so.cache` → `/lib` `/usr/lib`。`-L` 只管编译链接期，链接完即丢弃；`-Wl,-rpath,'$ORIGIN/lib'` 把相对搜索路径写进 ELF 头，供运行时 `ld-linux.so` 使用。

### 5. [基础必答] `-I` `-L` `-l` 分别控制什么？为什么不建议全局 `export LD_LIBRARY_PATH`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `-I` 加头文件搜索目录，`-L` 加链接期库搜索目录，`-lfoo` 查找 `libfoo.so` 或 `libfoo.a`（默认优先 `.so`）。全局 `LD_LIBRARY_PATH` 会污染同机其他进程误载错误版本库，线上应优先用 `$ORIGIN` 相对 `rpath` 或系统 `ldconfig`。

### 6. [机制追问] 简述动态库延迟绑定（Lazy Binding，PLT 与 GOT）的工作流程。
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 首次调用动态库外部函数时经 PLT 跳入动态加载器解析真实地址并回填 GOT；后续调用直接查 GOT 跳转，摊平启动解析开销。若追求确定首包延迟或安全加固（Full RELRO `-Wl,-z,relro,-z,now`），则在启动时一次性绑定并置 GOT 只读。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-02_头文件卫哨翻译单元与ODR规则]]
- **下一课**：[[ENG-04_GDB调试器5分钟实战排错手册]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

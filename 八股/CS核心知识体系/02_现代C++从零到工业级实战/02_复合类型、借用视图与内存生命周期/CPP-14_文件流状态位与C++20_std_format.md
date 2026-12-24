---
id: CPP-14
title: 文件流状态位与 C++20 std::format
aliases:
  - CPP-14
  - 文件流状态位与C++20_std_format
  - fstream状态机与现代格式化
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "LearnCpp.com Ch.28.6 (Basic File I/O)"
  - "C++ Primer (5th Ed) Ch.8 The IO Library"
  - "A Tour of C++ (3rd Ed) Ch.11 Input and Output"
prerequisites:
  - "[[CPP-05_分支循环初始化语句与cin_getline坑]]"
  - "[[CPP-07_string与vector实操及无符号size下溢]]"
  - "[[CPP-12_string_view零拷贝切片与悬垂铁律]]"
status: todo
estimated_minutes: 40
tags:
  - cpp20
  - fstream
  - std-format
  - io
---

# CPP-14　读取文件、区分流状态并生成报告

第 17 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-18](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>)

**学完要能做到**　对每条记录只处理一次，显示格式不改变原始数值。

**先修**　[CPP-05 让程序连续处理多行输入](<../01_零基础起步与核心语法/CPP-05_分支循环初始化语句与cin_getline坑.md>) · [CPP-07 用字符串和动态数组保留多笔记录](<CPP-07_string与vector实操及无符号size下溢.md>) · [CPP-12 用 string_view 拆一条消息](<CPP-12_string_view零拷贝切片与悬垂铁律.md>)

## 先解决一个问题

文件里只有两行，统计程序却显示三笔。检查后发现最后一条价格被重复计算。问题往往在于循环先猜测“还没有结束”，然后不检查本次读取是否真的成功。今天从创建一份可复现的测试文件开始，沿着打开、读取、格式化和关闭四个阶段追踪失败。

### 路径、对象和外部文件各是什么

std::ofstream 表示用于写入文件的流，std::ifstream 表示读取流。构造时提供相对路径，操作系统以进程当前工作目录为基准定位。文件流变量本身存在，打开仍可能失败，因此构造之后先检查状态。写入通常经过缓冲。需要知道报告最终是否成功交付，就应检查写入和显式关闭的结果。局部对象离开作用域会负责清理，但那时调用者已经很难用返回值报告关闭错误。

### 把流状态看成几盏独立的灯

goodbit 表示没有置错误标志。eofbit 表示某次操作遇到了末尾，failbit 表示提取等操作没有按要求完成，badbit 表示更严重的流错误。它们能组合出现。读取无末尾换行的最后一行时，可以既取得字符又观察到 EOF。这次读取仍应算成功。下一轮再尝试读取新行却得不到任何字符，循环才退出。clear 只能清状态，不会替你跳过坏字符。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["输入最后一行"] --> N1["成功提取"] --> N2["下一次读取失败"] --> N3["区分正常结束与错误"]
```

| 步骤 | 读取现象 | 应作处理 |
| --- | --- | --- |
| 打开不存在的输入 | 流不可用 | 报告打开错误 |
| 读取105和换行 | 成功 | 累计一行 |
| 读取103直接到文件尾 | 已有数据且遇到末尾 | 累计第二行 |
| 再读一次 | 没有取得一行 | 结束循环 |
| 关闭输出出现错误 | 结果未确认 | 返回失败 |

### 对照代码读懂每一步

最后一个 3 后没有换行，读到文件尾时仍可能成功取得这一行，所以下一次才跳出循环。format 中花括号是替换位置，冒号后 04 意为最小宽度四位并用零填充。换成 12345 不会截成四位。若找不到 format 头，检查当前命令实际采用的标准库。为固定实验输入，主例先用字符串流，拓展实验再换文件流。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库 / 文件流接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::ofstream` / `std::ifstream` | `<fstream>`（C++98） | 文件输出流 / 输入流；构造传路径字符串，打开后必用 `if (!file)` 检查是否成功；`.flush()` 刷缓冲，`.close()` 显式关闭 | 常用打开模式：`std::ios::binary`（二进制防换行翻译）、`std::ios::app`（追加不覆盖）；同族 `std::fstream` 读写兼备 |
| 流状态位 `good()` / `eof()` / `fail()` / `bad()` | `<iostream>` / `<fstream>`（C++98） | `good()` 全无错误；`eof()` 遇文件尾；`fail()` 提取/格式失败或 `badbit` 置位；`bad()` 严重底层 I/O 故障 | **正常读完文件时 `eof=true && fail=true`、`bad=false`**（最后一轮读踩空）；`if (in)` 等价 `!in.fail()`（即仅 `eofbit` 为真时仍为 `true`） |
| `std::format(fmt, args...)` | `<format>`（**C++20**） | 编译期校验（`consteval`）格式串并生成新 `std::string`；不污染流状态 | 常用语法：`{:04}` 补零宽 4、`{:<8}`/`{:>8}` 左右对齐、`{:#010X}` 带 `0X` 大写十六进制补零、`{:7.2f}` 浮点 2 位小数、`{1} {0}` 位置参数；需 GCC 13+ / Clang 17+ / MSVC 19.30+ |
| `std::format_to_n(out, n, fmt, args...)` | `<format>`（**C++20**） | 最多向输出迭代器 `out` 写入 `n` 字符；返回 `{out, size}`（`size` 为未截断完整长度） | **不自动补 `'\0'`**！当 C 字符串用时须传 `buf.size() - 1` 并手动 `*res.out = '\0'`；通过 `res.size > n` 检测是否被截断 |
| `std::istringstream` / `std::getline` | `<sstream>` / `<string>`（C++98） | 内存字符串流 / 按行读取整行（含末尾无换行最后一行） | 搭配 `std::numeric_limits<std::streamsize>::max()`（`<limits>`）和 `.ignore(..., '\n')` 忽略行尾 |
| `std::array<char, 64>` / `std::cerr` / `assert` | `<array>`(C++11) / `<iostream>`(C++98) / `<cassert>`(C++98) | 栈上固定大小缓冲 / 标准错误流（打开/写盘失败诊断走 `cerr`） / 运行期断言（P050/P066 核验用，受 `NDEBUG` 控制） | 配合 `EXIT_SUCCESS` / `EXIT_FAILURE`（`<cstdlib>`）返回规范退出码；注意 `std::exit` **不会**析构当前栈上局部对象 |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `g++ -std=c++20 -Wall -Wextra -Wpedantic` | 启用 C++20（`<format>` 必需）及严格告警 | 若报错找不到 `<format>`，先检查 `g++ --version` 是否 ≥ 13（低版本可选用 `{fmt}` 库或 `snprintf`） |
| `-pedantic-errors` / `-o` / `./` | 非标扩展升级报错 / 指定输出文件名 / 运行当前目录程序 | 实验 3 会在当前实验目录生成 `scores.txt`，建议在 `~/cs-lab/cpp-14` 独立目录运行 |
| `mkdir -p` / `cd` | 递归建目录 / 切换工作目录 | 相对路径 `"scores.txt"` 以**进程启动时的工作目录**为基准，而非可执行文件所在目录 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <format>
#include <iostream>
#include <sstream>
#include <string>
int main() {
    // 固定数据使读到文件尾的路径可以重复验证。
    // 用内存提供固定输入，避免覆盖本地数据。最后一行刻意不带换行。
    std::istringstream in("105\n103");
    std::string line;
    int rows = 0;
    while (std::getline(in, line))
        ++rows;
    if (in.bad() || !in.eof())
        return 2;
    auto report = std::format("rows={:04}", rows);
    std::cout << report << '\n';
    return report == "rows=0002" ? 0 : 1;
}
```

本机这一次的标准输出如下。

```text
rows=0002
```

### 格式化是生成文字的一步

std::format 以模板和参数生成新的字符串。{:04} 指定整数最小宽度四并用零填充，7 变成 0007，12345 仍保留五位。{:.2f} 控制浮点输出精度，改变的是表示，不会改变用于计算的原值。示例先把格式化结果和预期字符比较，再单独输出，以区分格式错误和文件失败。C++20 模式与可用的标准库实现需要分别核对。返回字符串可能分配内存，不应预设固定成本。

### format_to_n 截断后能当普通 C 字符串吗

它限制实际写入数量，还会报告完整结果所需长度。写入缓冲区并不自动补零终止符。若下游使用长度参数，可传已写范围；若需要零结尾，就要预留位置并自己处理截断。输出容量、逻辑长度和业务可接受的最大长度应分开检查。

### 把本课用在回放程序里

将测试输入换成真实文件，核对末行和文件错误。 [查看分步任务与验收样本](<../行情回放实践.md>)

### 流标志允许同时存在

| 表达式 | 何时为真 | 教学样本 |
| --- | --- | --- |
| good() | 没有设置任何错误状态位 | 刚建立且状态正常的流 |
| eof() | 设置了 eofbit | 最后一行提取成功也可能成立 |
| fail() | 设置 failbit 或 badbit | 把字母读成整数失败 |
| bad() | 设置 badbit | 底层严重读写故障 |
| 条件中的流对象 | 没有 fail 或 bad | 只有 eofbit 时仍可进入处理分支 |

## 用同一条规则解释更多情况

先尝试回答“怎样区分坏数据与读文件失败？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P050

把输入打开失败和正常空文件交给脚本。除了文本，还要用不同退出状态让调用者区分。

> [!example]- 进程退出协议 · Exit Codes
> C++20 · 已编译运行
>
> **机制与边界**
>
> main 返回 0 表示成功。输出错误文字却返回 0 会误导自动化。用非法文件名触发失败，分别记录 stderr 和退出码。直接调用 std::exit 不会展开当前自动对象。
>
> 调用约定把结果数据、错误文本与状态码分开。正常从 main 返回会析构局部资源；直接退出或异常终止走不同路径，不能依赖它们完成局部清理。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["命令行参数"]
>     N0 --> N1["校验"]
>     N1 --> N2["输出错误到stderr"]
>     N2 --> N3["失败状态返回"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <cstdlib>
> #include <iostream>
>
> // 观察目标　默认成功，空参数时写错误流。
> int main(int argc, char **argv) {
>     // 无参数按成功处理，显式传入空参数才进入错误分支。
>     bool valid = argc == 1 || argv[1][0] != '\0';
>
>     if (!valid)
>         std::cerr << "empty argument\n";
>
>     return valid ? EXIT_SUCCESS : EXIT_FAILURE;
> }
> ```
>
> **预期结果**　默认成功，空参数时写错误流。
>
> **面试自测**
>
> **父进程如何可靠判断子程序成功？**
>
> > [!answer]- 展开参考回答
> > 调用约定把结果数据、错误文本与状态码分开。结合程序说明时，无参数按成功处理，显式传入空参数才进入错误分支。
>
> **实战练习**
>
> 把空字符串作为显式参数传入，检查非零状态和错误流，再使用 ok 验证成功。
>
> > [!tip]- 验收思路与错误定位
> > 把程序正常运行、空参数失败、文件重定向三种情形分开。自动化应分别采集退出状态、标准输出和标准错误，避免一个流中的提示语被误读为业务数据。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P066

把最后一行换行去掉，用 getline 统计行数。输出流的刷新操作不会改变输入分隔规则。

> [!example]- 流缓冲与行边界 · iostream
> C++20 · 已编译运行
>
> **机制与边界**
>
> 先用 >> 读数字，换行可能仍在缓冲区。整行读取前决定是否保留空白。格式失败后先 clear 再跳过坏行，遇 EOF 要退出，避免无限重试。
>
> ws 消耗连续空白，可能跨过空行并吞掉有效缩进。ignore 到换行只丢弃当前行剩余部分。如果允许数字后跟有效内容，先明确字段语法再选择做法。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["读取整数"]
>     N0 --> N1["遗留换行"]
>     N1 --> N2["忽略至行尾"]
>     N2 --> N3["按行读取保留空格"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <limits>
> #include <sstream>
> #include <string>
>
> int main() {
>     // 忽略数字所在行的剩余部分，保留下一行开头的两个空格。
>     std::istringstream in("7\n  abc\n");
>     int n;
>     std::string line;
>     in >> n;
>
>     in.ignore(std::numeric_limits<std::streamsize>::max(), '\n');
>
>     std::getline(in, line);
>     // 预期结果　保留 abc 前两个空格
>     assert(n == 7 && line == "  abc");
> }
> ```
>
> **预期结果**　保留 abc 前两个空格。
>
> **面试自测**
>
> **用 ws 替代 ignore 有什么差别？**
>
> > [!answer]- 展开参考回答
> > ws 消耗连续空白，可能跨过空行并吞掉有效缩进。结合程序说明时，忽略数字所在行的剩余部分，保留下一行开头的两个空格。
>
> **实战练习**
>
> 第二行改成空行，比较 ws 与 ignore 后 getline 得到的不同内容。
>
> > [!tip]- 验收思路与错误定位
> > 若第二行只有空格，ws 会继续跨到后面的非空字符。对要求保留空行的文本协议，比较完整行长度比只打印文本更容易发现数据被吞掉。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P127 fmt格式串](<../08_第三方库实训/P127_fmt格式串.md#P127>)　把本课报告用另一种格式化库写一遍，对照填充、精度和类型错误的诊断位置。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　怎样区分坏数据与读文件失败？

> [!tip]- 回答与理由
> 先通过 getline 取得完整行，再用独立解析函数验证价格。业务字段不合规则增加拒绝计数；底层文件读取失败要单独报告。这能避免把损坏文件里的部分统计误当成完整统计，也能避免一条格式错误中止后面所有合法记录。

**独立练习**　在空练习目录建立副本，分别测试空文件、有换行和无换行的两行文件、包含坏价格的三行文件。输出总行数与合法行数，并让输出路径无效时返回非零值。。

> [!success]- 验收与解法
> 空文件两项都为零。两种结尾方式应取得相同结果。混入一条坏价格时总行数为三，合法数为二。程序应先判定文件读取是否完整，后生成成功报告。示例采用内存流，落盘需要手动在独立目录做对照。

**下一步**　[CPP-18 std::move 到底改变了什么](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>)。下一课要解决的问题是如何通过重载追踪值类别，辨认发生资源转移的位置。

## 第二遍精读与对照实验

建议读完[CPP-37 缺失、失败与一次完整提交](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-37_现代错误处理异常安全optional与variant.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

写入调用者提供的数组能控制输出边界，标准没有保证格式化内部绝不分配。

本节拆分为 **3 个独立小实验**（需 GCC 13+ / Clang 17+ / MSVC 19.30+ 完整支持 `<format>`）。

### 3.0 准备实验工作目录

**步骤 1**：创建本课专属实验目录。

```bash
mkdir -p ~/cs-lab/cpp-14
```

- `-p`：若 `~/cs-lab` 尚不存在则自动创建，目录已存在时不报错。

**步骤 2**：进入实验目录。

```bash
cd ~/cs-lab/cpp-14
```

- `cd`：切换工作路径到 `~/cs-lab/cpp-14`。

---

### 3.1 实验 1：`std::format` 排版、位置参数与零状态污染验证

新建 `exp1_format_basics.cpp`，熟悉基础格式化语法并验证格式化不会污染后续普通流输出。

```cpp
// exp1_format_basics.cpp — std::format 对齐/进制/位置参数与无状态污染
#include <format>
#include <iostream>

int main() {
    // 1) 基本占位与自动类型推导（编译期 consteval 校验）
    std::cout << std::format("Basic    : {} + {} = {}\n", 17, 25, 17 + 25);

    // 2) 位置参数重排：把第 1 个实参放到前面，第 0 个放到后面
    std::cout << std::format("Reorder  : {1} loves {0}!\n", "C++20", "Engineer");

    // 3) 右对齐占 8 列；带 0X 前缀总宽 10 补零；总宽 7 保留 2 位小数
    std::cout << std::format("Align/Hex: |{:>8}| |{:#010X}| |{:7.2f}|\n",
                             "OK", 0xBEEFu, 3.1415926);

    // 4) 验证无粘性污染：刚才打印完 16 进制，此刻直接输出整数仍是十进制
    std::cout << "No pollution check: port = " << 8080 << '\n';

    // 取消下面注释编译，体验编译期拦截“对字符串用 {:d} 十进制格式”的错误
    // std::cout << std::format("{:d}\n", "hello");
    return 0;
}
```

**步骤 1**：编译实验 1。

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_format_basics.cpp -o exp1_format_basics
```

- `-std=c++20`：启用 C++20 `<format>` 标准库支持。
- `-Wall -Wextra -Wpedantic`：开启标准告警与严谨模式检查。
- `-o exp1_format_basics`：指定生成的可执行文件名。

**步骤 2**：运行实验 1。

```bash
./exp1_format_basics
```

预期输出与字段解读：

```text
Basic    : 17 + 25 = 42
Reorder  : Engineer loves C++20!
Align/Hex: |      OK| |0X0000BEEF| |   3.14|
No pollution check: port = 8080
```

- `|      OK|`：共 8 个字符宽，默认用空格从左侧填充实现右对齐。
- `|0X0000BEEF|`：`#` 输出大写 `0X`，`010` 补前导 `0` 使整体宽度达到 10。
- `port = 8080`：没有被前面的 `X` 十六进制格式污染成 `1f90`。

---

### 3.2 实验 2：对目标缓冲区使用 `std::format_to_n`

新建 `exp2_format_to_n.cpp`，将格式化结果直接写进栈上的 `std::array`，全程不发生一次堆分配。

```cpp
// exp2_format_to_n.cpp — 写入调用者的数组并安全补 '\0'
#include <array>
#include <format>
#include <iostream>

int main() {
    std::array<char, 64> stack_buf{};

    // 最多写入 size()-1 个字符，为手动补 '\0' 留出 1 字节安全余量
    auto res = std::format_to_n(stack_buf.data(), stack_buf.size() - 1,
                                "ZeroAlloc[id={}, val={:.1f}]", 7, 98.76);

    // format_to_n 不会自动写结尾空字符，需要当 C 字符串使用时手动补 '\0'
    *res.out = '\0';

    std::cout << "formatted text : " << stack_buf.data() << '\n';
    std::cout << "total chars    : " << res.size << " bytes\n";
    return 0;
}
```

**步骤 1**：编译实验 2。

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_format_to_n.cpp -o exp2_format_to_n
```

**步骤 2**：运行实验 2。

```bash
./exp2_format_to_n
```

预期输出与字段解读：

```text
formatted text : ZeroAlloc[id=7, val=98.8]
total chars    : 25 bytes
```

- `res.out` 是写入结束位置的下一位迭代器（指针），`*res.out = '\0'` 精确封尾。
- `res.size` 是按格式原本需要的总长度（即便被 `n` 截断，也能通过 `res.size > n` 得知发生了截断）。

---

### 3.3 实验 3：文件写盘与 `ifstream` 退出态精确诊断

新建 `exp3_fstream_state.cpp`，真实写入一个磁盘文件 `scores.txt`，再读出全部记录并检验正常 EOF 退出时的四个状态位。

```cpp
// exp3_fstream_state.cpp — 真实文件写入、循环读取与状态位诊断
#include <format>
#include <fstream>
#include <iostream>
#include <string>

int main() {
    const std::string path = "scores.txt";

    // 1) 写入测试文件并显式检查打开状态
    std::ofstream out(path);
    if (!out) {
        std::cerr << "Failed to open file for writing\n";
        return 1;
    }
    out << "Alice 95.5\nBob 88.0\nCharlie 91.25\n";
    out.flush();
    out.close();

    // 2) 只读打开并按记录提取
    std::ifstream in(path);
    if (!in) {
        std::cerr << "Failed to open file for reading\n";
        return 1;
    }

    std::string name;
    double score{};
    while (in >> name >> score) {
        std::cout << std::format("{:<8}: {:5.2f}\n", name, score);
    }

    // 3) 诊断循环退出后的流状态位
    std::cout << std::format("eof={}, fail={}, bad={}, good={}\n",
                             in.eof(), in.fail(), in.bad(), in.good());
    return 0;
}
```

**步骤 1**：编译实验 3。

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp3_fstream_state.cpp -o exp3_fstream_state
```

**步骤 2**：运行实验 3。

```bash
./exp3_fstream_state
```

预期输出与字段解读：

```text
Alice   : 95.50
Bob     : 88.00
Charlie : 91.25
eof=true, fail=true, bad=false, good=false
```

- 前三行按左对齐 8 列、小数点后 2 位输出三条记录。
- `eof=true, fail=true, bad=false`：读取 Charlie 后流本身仍正常；第 4 轮尝试提取时踩空撞上文件尾，导致 `eofbit` 和 `failbit` 同时变 `true` 从而安全结束 `while` 循环。
- 若你在 `scores.txt` 末尾追加一行 `"Dave not_a_number\n"` 后再读，会看到循环提前停止且 **`eof=false, fail=true`**，一眼即可区分“读完”与“数据格式坏了”。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能画出并讲清 `goodbit`、`eofbit`、`failbit`、`badbit` 的关系，能准确解释正常读完文件时为何 `eof=true && fail=true`。
- [ ] 已分别运行 `exp1_format_basics.cpp`、`exp2_format_to_n.cpp`、`exp3_fstream_state.cpp`，验证对齐、进制、有界缓冲区格式化与磁盘状态诊断。
- [ ] 养成工程习惯：打开文件必判 `if (!file)`、二进制必加 `std::ios::binary`、追加日志必加 `std::ios::app`。

## 规则依据

[C++20 工作草案 N4861 · iostate.flags](https://github.com/cplusplus/draft/blob/n4861/source/iostreams.tex#L2158)　核对要点为流状态标志与读取结果的判断。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-13_std_span连续内存视图与读写边界]]
- **下一课**　[[CPP-18_左右值分类移动构造与std_move真相]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

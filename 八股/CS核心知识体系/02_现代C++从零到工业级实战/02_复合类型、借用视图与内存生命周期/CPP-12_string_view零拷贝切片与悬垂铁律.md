---
id: CPP-12
title: std::string_view 零拷贝切片与悬垂铁律
aliases:
  - CPP-12
  - string_view零拷贝切片与悬垂铁律
  - 非拥有字符串视图
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "LearnCpp.com Ch.5.8-5.9 (Introduction to std::string_view)"
  - "A Tour of C++ (3rd Ed) Ch.10.3 string_view"
  - "CppCoreGuidelines SL.str.2"
prerequisites:
  - "[[CPP-07_string与vector实操及无符号size下溢]]"
  - "[[CPP-10_指针引用与const三层只读边界]]"
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
status: todo
estimated_minutes: 40
tags:
  - cpp20
  - string-view
  - zero-copy
  - lifetime
---

# CPP-12　用 string_view 拆一条消息

第 15 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-13](<CPP-13_std_span连续内存视图与读写边界.md>)

**学完要能做到**　区分拥有字符、借用字符和协议要求的零结尾。

**先修**　[CPP-07 用字符串和动态数组保留多笔记录](<CPP-07_string与vector实操及无符号size下溢.md>) · [CPP-10 空指针、别名与只读边界](<CPP-10_指针引用与const三层只读边界.md>) · [CPP-11 地址还在，对象还在吗](<CPP-11_四大存储期与vector扩容引用失效.md>)

## 先解决一个问题

输入是一整行 ABC,105。你只想检查逗号左边的品种。如果每看一个字段都制造新的字符串，可能产生不必要的复制。能否告诉函数从原文的哪一个字符看起，以及最多看几个字符？这就是视图的核心。它省去了字段字符的复制，同时把保活责任留给了保存原文的人。

### 先手算一条合法切片

原文从零开始编号，A、B、C 位于 0、1、2，逗号在 3。对 string_view 调用 find 得到分隔点，再调用 substr(0,3)，返回的视图只覆盖前三个字符。data() 指向 A，size() 等于 3。data()[3] 在这个例子的原字符串中碰巧是逗号，接口却只承诺视图内的范围。把 data() 交给寻找零结尾的旧函数，它可能把逗号和后续价格也读进去。需要独立零结尾时显式构造 string。

### 两种 substr 的返回值会改变寿命

看表达式归属哪个类型。对 std::string 调用 substr 通常得到新的拥有型字符串。把这个临时结果直接赋给 string_view，语句结束后新的字符串就会消失。对指向稳定原文的 string_view 调用 substr，结果仍然借用原文。即便写法只差一次转换，前者借用临时副本，后者借用长期存在的源。画图时把原文、可能产生的临时字符串、返回的视图画成三个对象。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["原串 ABC,105"] --> N1["定位分隔符"] --> N2["借用前三字节"] --> N3["复制一份再对照"]
```

| 内容 | 查找或切片结果 | 接口解释 |
| --- | --- | --- |
| ABC,105 | 分隔点3 | 品种ABC |
| ,105 | 分隔点0 | 空品种拒绝 |
| ABC | 找不到分隔符 | 拒绝 |
| ABC,105改首字符 | 视图仍指向原处 | 看到XBC |
| 此前保存的独立副本 | 字符存储独立 | 仍为ABC |

### 对照代码读懂每一步

std::string 的 substr 通常得到拥有字符的新字符串，string_view 的 substr 得到另一个视图。最容易写错的是函数返回 string_view，却直接 return 原字符串.substr(...)，此时临时字符串会销毁。先把参数作为视图再切片才能借原字符。调用方若还要反复用 getline 覆盖同一个缓冲区，跨行保存的字段要及时转成自己的字符串。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::string_view` 常用全家桶 | `<string_view>`（C++17） | 非拥有只读字符视图（常见 16B：指针 + 长度，宜**按值传参**）；`.find(ch, pos)` 找不到返回 `npos`、`.substr(pos, count)` 返回 **O(1) 子视图**（不拷贝）、`.remove_prefix(n)` 前移起点、`.remove_suffix(n)` 缩短长度、`.data()`/`.size()`/`.empty()`；**`starts_with`/`ends_with`（C++20）** | **核心大坑**：① `sv.data()` **不保证以 `'\0'` 结尾**，禁直接传 `printf("%s", sv.data())` 或 C API；② 先判 `pos == npos` 再做 `pos + 1`（防无符号回绕）；③ 绝不要 `return local_str.substr(...)` 作为 `string_view` |
| `std::string` 对照成员 | `<string>`（C++98） | 拥有型字符串；`std::string owned(view)` 显式拷贝为独立零结尾字符串；`.append(n, ch)` 追加字符（可能触发堆扩容） | **`std::string::substr` 返回新 `std::string` 临时对象**，直接赋给 `string_view` 语句结束即悬垂；长寿命存储请转 `std::string` |
| `std::from_chars(first, last, val)` / `std::errc` | `<charconv>`（C++17） | 零堆分配、不受 locale 影响的区间数字解析；返回 `{ptr, ec}` 结构体（`ec == std::errc{}` 表无错） | 须同时校验 `ec == std::errc{}` **且** `ptr == last` 才能证明整段切片都是合法整数；同族 `std::to_chars` |
| `std::printf("%.*s", len, ptr)` | `<cstdio>`（C++98） | C 格式化打印；`%.*s` 用前一个 `int` 实参精确限制最大打印字节数，不依赖 `'\0'` | 传 `static_cast<int>(sv.size()), sv.data()` 安全打印无零结尾切片 |
| `std::ptrdiff_t` / `std::cout` / `assert` | `<cstddef>` / `<iostream>` / `<cassert>` | 有符号指针差值类型（实验 1 算字节偏移） / 标准输出 / 运行期断言 | 仅允许在**同一数组/缓冲区**内对指针做减法 |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `g++ -std=c++20 -Wall -Wextra -Wpedantic` | 启用 C++20（`starts_with` 必需；`<string_view>` 与 `<charconv>` 最低需 C++17）及严格告警 | GCC 13+ / Clang 11+ / MSVC 19.20+ 均支持 `<charconv>` |
| `-g -O1 -fsanitize=address,undefined` | 调试行号 + 轻量优化（官方推荐配 ASan）+ 地址/未定义行为消毒器 | 实验 3 用来抓捕 `text.append()` 扩容后仍读 `sv[0]` 的 `heap-use-after-free` |
| `mkdir -p` / `cd` / `-o` / `./` | 递归建目录 / 切目录 / 指定输出名 / 运行当前目录程序 | 实验 3 预期非零异常退出并输出 ASan 报错栈 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <string>
#include <string_view>
std::string_view symbol(std::string_view line) {
    auto pos = line.find(',');
    if (pos == line.npos || pos == 0)
        return {};
    return line.substr(0, pos); // 仍借用调用方的字符。
}
int main() {
    // 不改变字符串长度，直接覆盖首字符，观察谁能看到这次写入。
    std::string line = "ABC,105";
    auto view = symbol(line);
    std::string owned(view);
    line[0] = 'X';
    assert(view == "XBC" && owned == "ABC");
    assert(symbol("ABC").empty() && symbol(",105").empty());
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 从同步解析走向异步处理

如果解析函数只在调用期间读取品种，按值传一份 view 就足够表达借用。若要把结果送进队列，下一轮 getline 可能已复用同一字符串，队列即使没有悬空也可能读到下一条消息。可将必要字段复制为字符串，或者让任务持有整份不可变消息并保存字段偏移。不要把常见的指针加长度实现当成固定字节数承诺。

### 为什么查找结果要在加一前判断

find 失败返回 npos，这是一个特殊的无符号值。先写 pos+1 再检查可能让位置回绕到零，错误输入看似被当成整个字段接受。先分开处理找不到、第一位和最后一位三种情况，再做切片。本课只解析品种，右侧数量是否合法交给下一层。

### 逐条判断何时只能借用

| 来源 | 使用范围 | 保存策略 |
| --- | --- | --- |
| 字符串字面量 | 底层字符具有静态存储期 | 直接保存视图通常可行 |
| 调用者的 string | 受所有者和修改操作限制 | 同步解析可借用，长期保存另行复制 |
| 临时 string | 一般只到完整表达式结束 | 可在本次同步调用中用，禁止事后解引用 |
| 复用的接收缓冲区 | 下一次写入可能改变内容或存储 | 离开当前消息之前复制需要留下的字段 |

## 用同一条规则解释更多情况

先尝试回答“const string_view 能否保证别人不改内容？” 再挑下面的实验验证。

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P118 适配器错误边界](<../08_第三方库实训/P118_适配器错误边界.md#P118>)　从借用视图向外部库传字符串前，先写清对方是否保存数据、是否要求零结尾以及错误怎样返回。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　const string_view 能否保证别人不改内容？

> [!tip]- 回答与理由
> 视图限制经它读取的接口，不封锁底层拥有者。示例修改一个已存在字符，不更换存储，所以借用会看到新字符。若源执行可能失效的操作，必须按该操作的有效性规则处理，不能因为地址看上去没有变化就继续使用。

**独立练习**　实现拆分第二个字段的函数，处理缺逗号、空字段和多余逗号。要求接受 ABC,105，拒绝 ABC, 与 ABC,1,2，再保存一份跨下一轮读取仍然不变的品种。。

> [!success]- 验收与解法
> 在第一次查找到逗号后再从下一位置寻找第二个逗号。未找到第二个且后缀非空才继续。函数返回的视图只用于本轮，进入下一次读取前构造 string 副本。检查旧副本与新消息同时存在时内容是否独立。

**下一步**　[CPP-13 用 span 把地址和长度一起交给算法](<CPP-13_std_span连续内存视图与读写边界.md>)。下一课要解决的问题是如何为不同连续容器写一个只读算法，判断可写性和切片前提。

## 第二遍精读与对照实验

建议读完[CPP-18 std::move 到底改变了什么](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

> [!warning] 反例隔离
> 第三个实验刻意在失效后访问视图。先做静态推演，勿把反例放进正常程序。

下面我们把所有实验拆成 **3 个短小独立的单概念程序**，每做一步只执行一条命令并读懂它的输出。

### 3.0 准备实验工作目录

**步骤 1**：创建本课专属实验目录。

```bash
mkdir -p ~/cs-lab/cpp-12
```

- `mkdir`：创建目录命令。
- `-p`：若上级目录 `~/cs-lab` 尚不存在，自动一并创建且目录已存在时不报错。

**步骤 2**：进入刚刚创建的目录。

```bash
cd ~/cs-lab/cpp-12
```

- `cd`：切换当前 Shell 工作目录到 `~/cs-lab/cpp-12`，后续源码和编译产物都放在这里。

---

### 3.1 实验 1：验证 16 字节布局与 $O(1)$ 零拷贝偏移

新建文件 `exp1_zero_copy.cpp`，重点验证两件事：`string_view` 大小确实为 16 字节，且切片后的 `data()` 指针精确落在原串内存内部。

```cpp
// exp1_zero_copy.cpp — 验证 16B 大小与 O(1) 零拷贝切片偏移
#include <cstddef>      // 提供 std::ptrdiff_t
#include <iostream>     // 提供 std::cout
#include <string>       // 提供 std::string
#include <string_view>  // 提供 std::string_view

// 按值传递 std::string_view（直接走寄存器，不加 const &）
constexpr std::string_view parse_host(std::string_view url) {
    constexpr std::string_view prefix{"https://"};
    if (url.starts_with(prefix)) {         // C++20 前缀检查，不修改底层字符串
        url.remove_prefix(prefix.size());  // O(1)：内部 ptr += 8, len -= 8
    }
    if (auto pos = url.find('/'); pos != std::string_view::npos) {
        url = url.substr(0, pos);          // O(1)：仅把 len 截短到 pos
    }
    return url;
}

int main() {
    std::string url{"https://example.org/docs/index.html"};
    std::string_view host = parse_host(url);

    // 计算切片首地址与原串首地址的字节差，证明全程零拷贝
    std::ptrdiff_t offset = host.data() - url.data();

    std::cout << "sizeof(string_view) = " << sizeof(std::string_view) << " bytes\n";
    std::cout << "parsed host         = " << host << '\n';
    std::cout << "pointer offset      = " << offset << " bytes\n";
    return 0;
}
```

**步骤 1**：编译实验 1 代码。

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_zero_copy.cpp -o exp1_zero_copy
```

- `g++`：GNU C++ 编译器。
- `-std=c++20`：启用 C++20 标准（本实验用到了 C++20 的 `starts_with`）。
- `-Wall -Wextra -Wpedantic`：开启基础警告、扩展警告及严格 ISO C++ 合规检查。
- `-o exp1_zero_copy`：指定输出可执行文件名为 `exp1_zero_copy`。

**步骤 2**：运行实验 1 可执行文件。

```bash
./exp1_zero_copy
```

- `./exp1_zero_copy`：运行当前目录下的可执行程序。

预期输出与字段解读：

```text
sizeof(string_view) = 16 bytes
parsed host         = example.org
pointer offset      = 8 bytes
```

- `sizeof(string_view) = 16 bytes`：64 位系统下 1 个指针（8B）+ 1 个长度（8B），共 16 字节。
- `pointer offset = 8 bytes`：`"https://"` 刚好 8 个字符，证明 `host.data()` 直接指向原 `url` 缓冲区第 8 个下标处，**完全没有申请新内存**。

---

### 3.2 实验 2：揭露无 `\0` 真相与安全 C 打印 / `from_chars`

新建文件 `exp2_no_null_term.cpp`，亲眼观察切片末尾后面其实紧挨着原串字符，并用安全方式打印及提取整数。

```cpp
// exp2_no_null_term.cpp — 验证切片无 '\0' 结尾，以及 %.*s 与 from_chars 安全用法
#include <charconv>     // 提供 std::from_chars（零分配按区间解析数字）
#include <cstdio>       // 提供 std::printf
#include <iostream>     // 提供 std::cout
#include <string>       // 提供 std::string
#include <string_view>  // 提供 std::string_view

int main() {
    std::string endpoint{"127.0.0.1:8080/api/v1"};
    std::string_view view{endpoint};

    // 切出 ":8080" 后的端口部分 "8080"
    auto colon = view.find(':');
    auto slash = view.find('/', colon);
    std::string_view port_sv = view.substr(colon + 1, slash - colon - 1);

    // 查看切片末尾紧挨着的下一个字节：它属于原串，并不是 '\0'！
    char next_char = *(port_sv.data() + port_sv.size());
    std::cout << "char right after port_sv: '" << next_char << "'\n";

    // 安全写法 1：printf 使用 %.*s，将长度和指针成对传入
    std::printf("safe printf : [%.*s]\n",
                static_cast<int>(port_sv.size()), port_sv.data());

    // 安全写法 2：使用 std::from_chars 在 [first, last) 闭开区间解析整数
    int port = 0;
    auto [ptr, ec] = std::from_chars(port_sv.data(),
                                     port_sv.data() + port_sv.size(), port);
    if (ec == std::errc{} && ptr == port_sv.data() + port_sv.size()) {
        std::cout << "parsed port : " << port << '\n';
    }
    return 0;
}
```

**步骤 1**：编译实验 2 代码。

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_no_null_term.cpp -o exp2_no_null_term
```

- 参数含义同实验 1，`<charconv>` 仅需 C++17 及以上即可支持，这里统一保持 `-std=c++20`。

**步骤 2**：运行实验 2 可执行文件。

```bash
./exp2_no_null_term
```

预期输出与字段解读：

```text
char right after port_sv: '/'
safe printf : [8080]
parsed port : 8080
```

- `char right after port_sv: '/'`：证明 `port_sv.data()` 后面是原串中的 `'/'` 而非 `'\0'`；如果盲目调用 `std::printf("%s", port_sv.data())`，会把后面的 `/api/v1` 一起吐出来。
- `ec == std::errc{} && ptr == ...`：`std::from_chars` 返回错误码 `ec` 和解析停止位置 `ptr`，两者同时满足才说明整段切片都是合法整数。

---

### 3.3 实验 3：用 ASan 现场抓获“扩容悬垂”

新建文件 `exp3_dangling_asan.cpp`，故意制造“底串扩容搬家后旧视图仍被读取”的悬垂现场，看 AddressSanitizer 如何第一时间报警拦截。

```cpp
// exp3_dangling_asan.cpp — 复现 string 扩容搬迁导致的 string_view 悬垂 UB
#include <iostream>
#include <string>
#include <string_view>

int main() {
    // 1) 先构造一个足够长（避开栈内 SSO）在堆上分配的 string
    std::string text(40, 'A');
    std::string_view sv = text;  // sv 记录了旧堆地址和长度 40
    std::cout << "before append, sv[0] = " << sv[0] << '\n';

    // 2) 大幅追加触发堆扩容，旧堆内存块被释放！
    text.append(200, 'B');

    // 3) 危险操作：sv 仍指向已被释放的旧堆地址，下面这行会触发 ASan 报警！
    std::cout << "after append, sv[0]  = " << sv[0] << '\n';
    return 0;
}
```

**步骤 1**：开启调试符号与地址消毒器（ASan + UBSan）编译实验 3。

```bash
g++ -std=c++20 -g -O1 -fsanitize=address,undefined exp3_dangling_asan.cpp -o exp3_dangling_asan
```

- `-g`：保留源码行号调试信息，让报错能精确指出问题发生在第几行。
- `-O1`：在保持基本可读栈回溯的前提下启用轻量优化，是官方推荐搭配 ASan 的优化级别。
- `-fsanitize=address,undefined`：同时启用 **AddressSanitizer（抓越界/释放后使用）** 和 **UndefinedBehaviorSanitizer（抓未定义行为）**。

**步骤 2**：运行实验 3，观察 ASan 拦截结果（本步骤预期会异常退出）。

```bash
./exp3_dangling_asan
```

预期终端输出（关键片段）：

```text
before append, sv[0] = A
=================================================================
==12345==ERROR: AddressSanitizer: heap-use-after-free on address 0x...
READ of size 1 at 0x... thread T0
    #0 0x... in main exp3_dangling_asan.cpp:16
```

- `heap-use-after-free`：ASan 抓到程序试图读取已经被 `text.append()` 释放掉的旧堆区。
- `exp3_dangling_asan.cpp:16`：精确指出了读取悬垂 `sv[0]` 的代码行号。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能脱口而出 `std::string_view` 的指针加长度模型与本机大小与按值传参原因，在只读解析接口中替换掉多余的 `const std::string&`。
- [ ] 已分别编译运行 `exp1_zero_copy.cpp`、`exp2_no_null_term.cpp` 与 `exp3_dangling_asan.cpp`，亲眼观察到偏移量 `8`、尾部非 `'\0'` 与 ASan 报错。
- [ ] 能判断临时字符串是否覆盖视图的整个使用期，并在调用要求零结尾的接口前核对边界。

## 规则依据

[C++20 工作草案 N4861 · string.view.template](https://github.com/cplusplus/draft/blob/n4861/source/strings.tex#L4007)　核对要点为基本字符串视图指向连续字符序列。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-15_RAII资源获取即初始化与异常栈展开]]
- **下一课**　[[CPP-13_std_span连续内存视图与读写边界]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

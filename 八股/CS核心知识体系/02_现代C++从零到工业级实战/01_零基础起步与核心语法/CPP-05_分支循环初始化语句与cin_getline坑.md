---
id: CPP-05
title: 分支循环初始化语句与 cin/getline 坑
aliases:
  - CPP-05
  - 分支循环初始化语句与cin_getline坑
  - if初始化语句与输入流换行残留
module: 02_现代C++从零到工业级实战/01_零基础起步与核心语法
source_books:
  - "LearnCpp.com Ch.8 (Control Flow) & Ch.9.5 (std::cin error handling)"
  - "C++ Primer (5th Ed) Ch.5 Statements"
  - "A Tour of C++ (3rd Ed) Ch.1.7 Tests & Loops"
prerequisites:
  - "[[CPP-04_运算符优先级陷阱短路与求值顺序]]"
status: todo
estimated_minutes: 40
tags:
  - cpp20
  - control-flow
  - iostream
  - range-for
---

# CPP-05　让程序连续处理多行输入

第 5 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-06](<CPP-06_函数传参值与引用及悬空引用灾难.md>)

**学完要能做到**　写出能在坏行后继续、在输入结束时停下的循环。

**先修**　[CPP-04 表达式分组、短路与状态位](<CPP-04_运算符优先级陷阱短路与求值顺序.md>)

## 先解决一个问题

上一课只处理固定输入。现在依次收到 105、oops、103 三行。若第二行解析失败后直接结束，第三行就永远丢失。若每次失败都立即重试，却没有消耗坏数据，程序可能一直停在原地。设计循环时先回答两个问题：什么动作使输入向前推进，什么事件使程序退出？

### 先把一行看成一个独立任务

std::string 可以保存一段长度可变的文字。std::getline 从流中取出一行，通常会消耗换行符而不把它放进结果。把它直接写在 while 条件中，成功得到本行才执行循环体。即便最后一行没有换行，只要取到了实际字符，仍可以处理。示例用 istringstream 把内存中的字符串包装成可读取的输入流，便于重复试验。要接收键盘输入，可把外层输入改成 std::cin。

### 两层流为什么比分散的清理更易推理

外层只负责分行。每次进入循环，都为当前行创建一个全新的小流，尝试用 >> 提取一个整数。格式化输入默认跳过开头空白，读到不再匹配的字符时可能留下尾巴。继续尝试读取一个非空白字符，若成功则说明还存在多余内容。本课明确允许数字两侧空白，拒绝内部多字段。坏行只会使这一轮的局部流进入失败状态，不会影响外层读取下一行。若要求严格只允许十进制数字字符，后面会用更精确的解析接口。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["读取一整行"] --> N1["从行内提取整数"] --> N2["检查尾巴"] --> N3["计入成功或失败"]
```

| 外层取得的行 | 内层操作 | 累计结果 |
| --- | --- | --- |
| 105 | 读出整数且没有额外字段 | 接受1拒绝0 |
| oops | 第一次提取失败 | 接受1拒绝1 |
| 103x | 读到103又读到x | 接受1拒绝2 |
| 103且末尾无换行 | 仍读出有效整数 | 接受2拒绝2 |

### 对照代码读懂每一步

把输入字符串中的反斜杠 n 看成按下回车。getline 每次取走一行并丢弃分隔符。流既保存要读的内容也保存读到哪里和上次是否失败。一次右移样式的提取尝试把字符解释成目标类型。读整数遇到 x 会停下，下一次读字符就能抓到它。前缀 ++ 把计数加一。continue 跳过本轮后面的语句并回到条件。坏行只让内层流失败，下一轮会重新创建它。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::cin` / `std::cout` / `std::ws` | `<iostream>`（C++98） | 标准输入/输出流；`std::ws` 是输入操纵器，跳过前导空白符（含空格、`\t`、`\n`） | `ws` 会**连空行和行首有效缩进一起吞掉**；需要保留下一行缩进时改用 `ignore()` |
| `std::istringstream` | `<sstream>`（C++98） | 内存字符串输入流，可像 `std::cin` 一样用 `>>` 和 `std::getline` 解析 | 局部新建行内流可隔离坏行状态；同族：`ostringstream`、`stringstream` |
| `std::string` / `std::getline(in, line)` | `<string>`（C++98） | 动态字符串；`std::getline` 从流读入一整行（消耗末尾 `'\n'` 但不存入 `line`），返回流引用 | 默认以 `'\n'` 分隔（可传第 3 参自定义分隔符）；`>>` 后直接接 `getline` 常撞上残留 `'\n'` 读到空串 |
| `.ignore(count, delim)` / `.clear()` / `.eof()` / `.fail()` | `<iostream>` / `<istream>`（C++98） | `ignore` 最多丢弃 `count` 字符或遇到 `delim` 止步；`clear()` 清空状态位（恢复可读）；`eof()`/`fail()` 查状态 | **恢复坏输入两步缺一不可**：先 `clear()` 解冻，再 `ignore(...)` 扔掉坏行；禁止用 `while (!in.eof())` 做循环条件 |
| `std::numeric_limits<std::streamsize>::max()` | `<limits>`（C++98） | 获取流长度类型 `std::streamsize` 的最大值，配合 `ignore(..., '\n')` 表示“忽略到本行结尾” | 漏 `#include <limits>` 会编译报错 |
| `std::unordered_map<std::string, int>`（实验 3） | `<unordered_map>`（C++11） | 哈希表；`.find(k)` 返回迭代器（未命中等于 `.end()`），`it->second` 取值 | **避坑**：`scores[k]` 在 `k` 不存在时会**默认插入 `{k, 0}`**！只读查询务必用 `.find()`（或 C++20 `.contains()`）；C++17 推荐用 `if (auto it = m.find(k); it != m.end())` 收口作用域 |
| `std::vector<std::string>`（实验 3） | `<vector>`（C++98） | 动态数组；范围 `for` 默认写 `const auto&` 防逐项拷贝字符串 | 遍历期间禁止 `push_back`（可能扩容致迭代器失效）；C++20 支持 `for (int i{0}; const auto& t : tags)` |
| `[[fallthrough]];` | 语言属性（C++17） | 放在 `switch` 的 `case` 末尾，显式声明“故意穿透到下一个 `case`” | 配合 `-Wextra` 消除 `-Wimplicit-fallthrough` 告警；`case` 内定义局部变量需包 `{}` |
| `assert(cond)` / `std::abs`（对照表提及） | `<cassert>` / `<cmath>`（C++98） | 运行期断言 / 浮点绝对值 | `std::abs(x - 0.3) < 1e-9` 用于浮点近似比较（注意区分整数版 `<cstdlib>` `abs`） |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `mkdir -p ~/cs-lab/cpp-05 && cd ~/cs-lab/cpp-05` | 递归建目录并进入 | `~` 家目录；`-p` 已存在不报错；`&&` 串联成功条件 |
| `g++ -std=c++20 -Wall -Wextra -Wpedantic` | 启用 C++20（实验 3 含 C++20 带初始化语句的范围 `for`）及严格告警 | `-Wextra` 自动开启 `-Wimplicit-fallthrough`，抓出漏写 `break` 且未标 `[[fallthrough]]` 的 `case` |
| `-pedantic-errors` / `-o` / `./` | 严格拒收非标扩展 / 指定输出程序名 / 运行当前目录程序 | 改用 `if` 初始化语句最低只需 `-std=c++17`，范围 `for` 初始化语句需 `-std=c++20` |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <iostream>
#include <sstream>
#include <string>
int main() {
    // 模拟四行输入。最后一行没有换行符，用它验证末行处理。
    std::istringstream input("105\noops\n103x\n103");
    std::string line;
    int good = 0, bad = 0;
    while (std::getline(input, line)) {
        std::istringstream one(line);
        int price{};
        char extra{};
        // 第一次读取必须成功，第二次不能再读到非空白字符。
        if (!(one >> price) || (one >> extra) || price <= 0) {
            ++bad;
            continue;
        }
        ++good;
    }
    std::cout << good << ' ' << bad << '\n';
    return good == 2 && bad == 2 ? 0 : 1;
}
```

本机这一次的标准输出如下。

```text
2 2
```

### if、while 和 for 如何选

if 只决定当前一次是否做某事。while 适合重复次数由输入成功与否决定的场景。次数已知时可写 for，第一部分初始化，第二部分在每轮之前检查，第三部分在循环体后更新。continue 跳过当前轮剩余代码，在传统 for 中仍会执行更新步骤。break 直接离开最近的一层循环或 switch。若必须至少执行一次，例如先展示菜单，再检查是否退出，可以用 do while。条件复杂时先为它取一个布尔名字，再决定走哪条路径。

### 连续两次读取时为什么出现空名字

用 >> 读数字通常会留下换行，下一个 getline 正好读到这一行的剩余部分，可能得到空串。若数字独占一行，可以先忽略至行尾。若下一行允许空行或缩进，盲目使用 ws 会把这些空白一并吃掉。最简单的统一策略常常是始终先读取完整行。

### 把本课用在回放程序里

用整行读取隔离失败，统计成功行与坏行。 [查看分步任务与验收样本](<../行情回放实践.md>)

### 当输入突然停止时检查什么

| 当前读法 | 容易忽略的现象 | 恢复动作 |
| --- | --- | --- |
| 格式化提取后接 getline | 换行可能仍在缓冲区 | 明确是丢弃本行剩余部分还是保留空行 |
| 直接使用 ws | 连续空白和空行都会被跳过 | 空白有业务含义时按整行读取 |
| 对同一个流反复读坏整数 | 失败标志未清除且坏字符仍在 | 先区分文件尾和设备失败，再 clear 并丢弃坏行 |
| 重新创建行内流 | 坏行状态随局部对象结束 | 外部 getline 已消费整行，下一轮可以继续 |

### 补充速查：运算与控制流易错点

| 主题 | 易错写法 / 陷阱 | 正确理解与习惯 |
| --- | --- | --- |
| 浮点比较 | `0.1 + 0.2 == 0.3`（为 `false`） | 用误差阈值 `std::abs(x - 0.3) < 1e-9` |
| 有符号溢出 / 移位 | `INT_MAX + 1`、`1 << 32` | 均为 UB；无符号减法回绕（如 `0u - 1`）有定义但常是 bug |
| 运算符优先级 | `1 & 3 == 3` 等价于 `1 & (3 == 3)` | 位运算与比较混用时永远显式加括号 `(1 & 3) == 3` |
| 悬挂 `else` | 省略花括号时 `else` 绑定最近内层 `if` | 分支体统一加大括号 |
| `switch` 细节 | 漏写 `break` 会贯穿；`case` 内声明变量未加花括号 | 有意贯穿显式写 `[[fallthrough]];`；局部声明包 `{}`；`case` 值必须是编译期常量且不能是字符串 |
| `goto` 边界 | 滥用破坏控制流，或跳过局部初始化 | 仅在跳出多层嵌套循环等极少数场景克制使用 |
| 范围 `for` 修改容器 | 遍历期间 `push_back` 可能扩容导致迭代器失效 | 先记录/收集再改，或用索引/迭代器安全操作 |
| 前置 vs 后置自增 | 对迭代器等类类型使用 `i++` | 循环中优先写 `++i`（无临时旧值拷贝） |
| 逻辑运算符重载 | 自定义重载 `&&`、`||` | 重载后会失去**短路求值**语义，不要重载 |

> [!note] 权限位管理小贴士
> 常用位掩码组合：添加 `perms |= Flag`、检查 `if (perms & Flag)`、移除 `perms &= ~Flag`、切换 `perms ^= Flag`。判断 2 的幂可用 `(x > 0) && ((x & (x - 1)) == 0)`。

## 用同一条规则解释更多情况

先尝试回答“为什么不能写 while (!input.eof())？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P013

把坏行放在输入开头和末尾各试一次。观察哪一个流进入失败状态，哪一个还能继续读取。

> [!example]- 输入驱动的控制流 · Control Flow & Statements
> C++20 · 已编译运行
>
> **机制与边界**
>
> 把读取、验证、处理拆成三个状态，空输入不得执行处理。把输入 1、坏行、2 逐行跟踪，明确遇错究竟停止还是跳过。
>
> 格式化提取失败会设置失败位，直接重试可能无法推进。逐行提取再独立解析能隔离错误。若协议只允许单个数字，还要检查整行是否恰好一个字符。
>
> **执行图解**
>
> ```mermaid
> flowchart TD
>     N0["1"]
>     N0 --> N1["坏行x"]
>     N1 --> N2["跳过"]
>     N2 --> N3["2"]
>     N3 --> N4["累计3"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <sstream>
> #include <string>
>
> int main() {
>     // 每轮先消耗整行，即使遇到 x 也不会在同一位置重试。
>     std::istringstream in("1\nx\n2");
>     std::string s;
>     int sum = 0;
>
>     while (std::getline(in, s))
>         if (s.size() == 1 && s[0] >= '0' && s[0] <= '9')
>             sum += s[0] - '0';
>
>     // 预期结果　跳过 x 后和为 3
>     assert(sum == 3);
> }
> ```
>
> **预期结果**　跳过 x 后和为 3。
>
> **面试自测**
>
> **输入格式失败为什么会卡住循环？**
>
> > [!answer]- 展开参考回答
> > 格式化提取失败会设置失败位，直接重试可能无法推进。结合程序说明时，每轮先消耗整行，即使遇到 x 也不会在同一位置重试。
>
> **实战练习**
>
> 加入空行、12 与尾部空格，严格单字符策略下仍只累计 3。
>
> > [!tip]- 验收思路与错误定位
> > 把坏行的数量另存为计数器。追加空行、多字符行和尾部含空格的行后，累计值不变但拒绝数上升，可防止实现因遇错提前结束而误过测试。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P014

为买、卖和未知类型设计三条分支。检查每个 case 是否结束，哪一处允许明确贯穿到下一分支。

> [!example]- 多路选择与跨块跳转 · if else / switch / goto
> C++20 · 已编译运行
>
> **机制与边界**
>
> 连续区间可用 if，离散枚举适合 switch。case 标签不创建作用域，局部变量加花括号隔离。goto 跳出作用域会析构已构造的自动对象，不能跳入并绕过 int n=1 的初始化。
>
> break 退出最近一层循环或 switch，goto 定位同一函数中的标签。跨出块时两者都要销毁离开的自动对象，跨入时受初始化限制。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["状态1"]
>     N0 --> N1["命中case"]
>     N1 --> N2["进入局部块"]
>     N2 --> N3["跳出清理"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // break 退出最近一层循环或 switch，goto 定位同一函数中的标签。
> int route(int n) {
>     int result = 0;
>     switch (n) {
>     case 0:
>         break;
>     case 1: {
>         int x = 7;
>         result = x;
>         goto done;
>     }
>     default:
>         return -1;
>     }
> done:
>     return result;
> }
>
> int main() {
>     // case 1 的临时量只在花括号内可见，标签处只读取外层 result。
>     // 预期结果　输入 0、1、9 分别返回 0、7、负一
>     assert(route(0) == 0);
>
>     assert(route(1) == 7 && route(9) == -1);
> }
> ```
>
> **预期结果**　输入 0、1、9 分别返回 0、7、负一。
>
> **面试自测**
>
> **break 和 goto 的退出范围有何差别？**
>
> > [!answer]- 展开参考回答
> > break 退出最近一层循环或 switch，goto 定位同一函数中的标签。结合程序说明时，case 1 的临时量只在花括号内可见，标签处只读取外层 result。
>
> **实战练习**
>
> 让输入分别为 0、1、9，核对正常路径与错误路径的返回码。
>
> > [!tip]- 验收思路与错误定位
> > 把局部变量替换成析构时记录编号的守卫。执行 goto done 时应先看到守卫退出，再看到标签后的逻辑。移除花括号后检查其他 case 能否绕过初始化。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P015

每轮循环标出一条推进输入的语句。让 continue 跳过它，说明什么条件下会重复处理同一条记录。

> [!example]- 循环推进条件 · for / while / do while loops
> C++20 · 已编译运行
>
> **机制与边界**
>
> for 适合带更新步骤的循环，while 入口判断，do while 至少执行一次。分别用初始计数 0 验证。for 的 continue 仍执行更新表达式，while 中要防止跳过推进。
>
> 在传统 for 中控制流会先进入迭代表达式，再检查条件。while 则直接回到条件，所以计数推进若只在循环尾部可能被跳过。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["初值0"]
>     N0 --> N1["while执行0次"]
>     N1 --> N2["do执行1次"]
>     N2 --> N3["for更新3次"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> int main() {
>     // i 等于 1 时跳过加法，for 的更新表达式仍会执行。
>     int n = 0;
>     while (n > 0)
>         --n;
>
>     do {
>         ++n;
>     } while (n < 0);
>
>     for (int i = 0; i < 3; ++i) {
>         if (i == 1)
>             continue;
>         ++n;
>     }
>
>     // 预期结果　初始空循环不执行，最终 n 为 3
>     assert(n == 3);
> }
> ```
>
> **预期结果**　初始空循环不执行，最终 n 为 3。
>
> **面试自测**
>
> **continue 会不会跳过更新？**
>
> > [!answer]- 展开参考回答
> > 在传统 for 中控制流会先进入迭代表达式，再检查条件。结合程序说明时，i 等于 1 时跳过加法，for 的更新表达式仍会执行。
>
> **实战练习**
>
> 让 for 跳过偶数，统计 0 到 9 的奇数个数应为 5。
>
> > [!tip]- 验收思路与错误定位
> > 分别统计条件判断、循环体与更新次数。for 跑三轮时条件检查四次，更新三次，只有两次通过 continue 后的加法。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

## 合上代码做一次复盘

**面试问题**　为什么不能写 while (!input.eof())？

> [!tip]- 回答与理由
> eof 是已经观察到的流状态，不能预知下一次读取是否成功。若最后一次有效读取刚好结束在分隔符上，下一轮读取失败才会暴露尾部。若循环体仍使用上次的值，就会多记一条。将读取操作放入条件直接表达本轮是否拿到新任务。

**独立练习**　加入空行、只含空格的一行、0、负一和超出 int 范围的长整数。规定价格必须为正。分别统计格式错误、非正值和成功项。。

> [!success]- 验收与解法
> 先检查提取和剩余字符，再检查值域。零与负数属于可解析但不合业务要求；超长整数在提取阶段就可能失败。最后确认三类计数之和等于实际取得的行数，不能把文件末尾误计为一条。

**下一步**　[CPP-06 把解析、校验与更新拆成函数](<CPP-06_函数传参值与引用及悬空引用灾难.md>)。下一课要解决的问题是如何画出调用方和被调方各自拥有什么，证明失败不会污染旧值。

## 第二遍精读与对照实验

建议读完[CPP-16 让一笔订单只能处于允许的状态](<../03_RAII、面向对象与多态底层机制/CPP-16_class封装类不变量初始化列表与explicit.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面我们将本课知识拆成 **3 个独立小实验**，每条命令单独执行并逐项解读。

### 步骤 1：创建并进入实验目录

这一步新建本课专用的工作目录并切换进入。

```bash
mkdir -p ~/cs-lab/cpp-05 && cd ~/cs-lab/cpp-05
```

- **参数与符号解释**：
  - `mkdir -p`：递归创建目录路径，如果目录已经存在也不会报错。
  - `~/cs-lab/cpp-05`：`~` 代表当前用户主目录，便于集中管理所有实验代码。
  - `&&`：仅当前面的创建命令成功时，才执行后面的 `cd` 切换目录。

---

### 实验 1：对比 `std::ws` 与 `ignore()` 清理 `cin >>` 残留换行

将以下 **27 行**代码保存为 `exp1_getline_ws.cpp`。我们用 `std::istringstream`（内存字符串流）来精确模拟键盘输入，这样每次运行都能稳定复现，不用手动反复敲键盘：

```cpp
// [文件名称] exp1_getline_ws.cpp
#include <iostream>  // std::cout, std::ws
#include <limits>    // std::numeric_limits
#include <sstream>   // std::istringstream
#include <string>    // std::string, std::getline

int main() {
    // 模拟输入: "28\n  Ada Lovelace\n  Grace Hopper\n"
    std::istringstream fake_in{"28\n  Ada Lovelace\n  Grace Hopper\n"};
    int age{};
    fake_in >> age;  // 读走 28，游标停在第一个 '\n' 前

    // 1) 反面现场：不清理直接 getline，立刻撞上残留的 '\n' 返回空串
    std::string empty_line;
    std::getline(fake_in, empty_line);
    std::cout << "1) Naive getline -> \"" << empty_line << "\" (len=" << empty_line.size() << ")\n";

    // 2) 用 std::ws 跳过 "  Ada" 前的两个缩进空格
    std::string name1;
    std::getline(fake_in >> std::ws, name1);
    std::cout << "2) With std::ws  -> \"" << name1 << "\"\n";

    // 3) 对比：若上一行结尾刚被 >> 读完，用 ignore 只清到 '\n'，可完整保留下一行开头的缩进空格
    std::istringstream fake_in2{"42\n  Indented Line\n"};
    int num{};
    fake_in2 >> num;
    fake_in2.ignore(std::numeric_limits<std::streamsize>::max(), '\n');
    std::string name2;
    std::getline(fake_in2, name2);
    std::cout << "3) With ignore() -> \"" << name2 << "\"\n";
    return 0;
}
```

#### 步骤 2：编译实验 1

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_getline_ws.cpp -o exp1_getline_ws
```

- **参数逐个解释**：
  - `-std=c++20`：启用 C++20 编译标准。
  - `-Wall -Wextra -Wpedantic`：打开全套标准与额外静态检查警告。
  - `-o exp1_getline_ws`：将编译链接后的二进制文件命名为 `exp1_getline_ws`。

#### 步骤 3：运行实验 1 并解读输出

```bash
./exp1_getline_ws
```

- **预期终端输出**：

```text
1) Naive getline -> "" (len=0)
2) With std::ws  -> "Ada Lovelace"
3) With ignore() -> "  Indented Line"
```

- **输出关键字段解读**：
  - 第 1 行 `len=0` 印证了 `getline` 直接吞掉了 `28` 后面的 `'\n'` 交回空串。
  - 第 2 行使用 `std::ws` 后，`Ada Lovelace` 前面的两个空格被顺手清掉了。
  - 第 3 行使用 `ignore(max, '\n')` 精确止步于换行符，完整保留了 `"  Indented Line"` 行首的两个缩进空格。

---

### 实验 2：触发 `failbit` 冻结与两步恢复循环

将以下 **27 行**代码保存为 `exp2_failbit_recover.cpp`，观察非法输入如何触发流冻结，以及如何用两步曲恢复并读取后续合法数字：

```cpp
// [文件名称] exp2_failbit_recover.cpp
#include <iostream>
#include <limits>
#include <sstream>
#include <string>

int main() {
    // 模拟输入流：先后包含合法整数 10、非法单词 "bad_text"、以及合法整数 20 和 30
    std::istringstream in{"10\nbad_text\n20\n30\n"};
    int sum{0};
    int val{0};

    // 用外层循环持续处理，直到真正遇到文件尾 eof()
    while (!in.eof()) {
        if (in >> val) {
            std::cout << "Read ok   : " << val << '\n';
            sum += val;
        } else if (in.eof()) {
            // 尝试越过末尾读取失败会触发 eofbit（同时 failbit 也会置位），此时正常退出
            break;
        } else {
            // 格式错误（遇到 "bad_text"）：此时 failbit=1，游标仍停在 'b' 前
            std::cout << "Bad token detected (fail=" << in.fail() << "), clearing & ignoring line...\n";
            in.clear();  // 第 1 步：清除 failbit，解冻输入流
            in.ignore(std::numeric_limits<std::streamsize>::max(), '\n');  // 第 2 步：扔掉整行坏输入
        }
    }
    std::cout << "Final sum = " << sum << '\n';
    return 0;
}
```

#### 步骤 4：编译实验 2

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_failbit_recover.cpp -o exp2_failbit_recover
```

#### 步骤 5：运行实验 2

```bash
./exp2_failbit_recover
```

- **预期终端输出**：

```text
Read ok   : 10
Bad token detected (fail=1), clearing & ignoring line...
Read ok   : 20
Read ok   : 30
Final sum = 60
```

注意在读完 `30` 之后，循环再次进入 `in >> val` 才发现到达末尾并走入 `else if (in.eof()) break;`，没有错误地把旧值 `30` 再累加一次。

---

### 实验 3：C++17/20 初始化语句与 `[[fallthrough]]` 实测

将以下 **28 行**代码保存为 `exp3_init_stmt.cpp`：

```cpp
// [文件名称] exp3_init_stmt.cpp
#include <iostream>
#include <string>
#include <unordered_map>
#include <vector>

int main() {
    std::unordered_map<std::string, int> scores{{"Alice", 95}, {"Bob", 65}};

    // 1) C++17 if 初始化语句：迭代器 it 仅存在于 if-else 内部，外部无法误用
    if (auto it = scores.find("Alice"); it != scores.end()) {
        std::cout << "1) Found Alice, score=" << it->second << '\n';
    } else {
        std::cout << "1) Alice not found\n";
    }

    // 2) C++17 switch 初始化语句 + 显式 [[fallthrough]] 标注
    switch (int tier{scores["Alice"] / 30}; tier) {
        case 3:
            std::cout << "2) Tier S ";
            [[fallthrough]];  // 显式告知编译器：此处故意穿透到 case 2，不要报警
        case 2:
            std::cout << "(Passed)\n";
            break;
        default:
            std::cout << "2) Retry\n";
            break;
    }

    // 3) C++20 带初始化语句的范围 for：索引 i 锁死在循环作用域，元素用 const auto& 防拷贝
    std::vector<std::string> tags{"cpp20", "init-stmt", "safe"};
    for (int i{0}; const auto& t : tags) {
        std::cout << "3) tag[" << i++ << "]=" << t << '\n';
    }
    return 0;
}
```

#### 步骤 6：编译实验 3

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp3_init_stmt.cpp -o exp3_init_stmt
```

- **提示**：如果你把 `[[fallthrough]];` 那一行注释掉重新执行这条编译命令，GCC 在 `-Wextra` 下会立刻发出 `-Wimplicit-fallthrough` 警告，提醒你检查是不是忘了写 `break`。

#### 步骤 7：运行实验 3

```bash
./exp3_init_stmt
```

- **预期终端输出**：

```text
1) Found Alice, score=95
2) Tier S (Passed)
3) tag[0]=cpp20
3) tag[1]=init-stmt
3) tag[2]=safe
```

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能用“缓冲区游标停在 `'\n'` 前”的原理讲清为什么 `cin >>` 接 `getline` 会读出空串，并区分 `std::ws` 与 `ignore()`。
- [ ] 在本地 `~/cs-lab/cpp-05` 分别编译运行 `exp1`、`exp2`、`exp3`，并亲自试一次注释掉 `[[fallthrough]];` 观察 `-Wimplicit-fallthrough` 警告。
- [ ] 在代码里彻底淘汰 `while (!eof())`，养成范围 `for` 默认写 `const auto&` 与 `if/switch` 初始化收口作用域的习惯。

## 规则依据

[C++20 工作草案 N4861 · stmt.while](https://github.com/cplusplus/draft/blob/n4861/source/statements.tex#L504)　核对要点为循环条件在每轮执行前判断。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-04_运算符优先级陷阱短路与求值顺序]]
- **下一课**　[[CPP-06_函数传参值与引用及悬空引用灾难]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

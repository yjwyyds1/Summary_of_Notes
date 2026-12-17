---
id: CPP-37
title: 现代错误处理：异常安全、std::optional 与 std::variant
aliases:
  - CPP-37
  - 异常安全等级
  - std::optional
  - std::variant
  - std::visit
  - 现代错误处理
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++17 - The Complete Guide Ch.15, Ch.16"
  - "Effective C++ Item 29"
  - "ISO/IEC 14882:2020 (C++20) [optional], [variant]"
prerequisites:
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
  - "[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]"
  - "[[CPP-35_STL三大容器内存布局与迭代器失效全表]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - error-handling
  - exception-safety
  - optional
  - variant
  - cpp17
---

# CPP-37　缺失、失败与一次完整提交

第 37 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-38](<CPP-38_C++20_Ranges惰性视图投影与dangling.md>)

**学完要能做到**　区分 optional、variant 与异常，证明失败时原状态保持不变。

**先修**　[CPP-15 用对象守住每条退出路径](<../03_RAII、面向对象与多态底层机制/CPP-15_RAII资源获取即初始化与异常栈展开.md>) · [CPP-18 std::move 到底改变了什么](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>) · [CPP-26 用 unique_ptr 表达唯一释放责任](<../04_智能指针与现代内存模型/CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>) · [CPP-35 选择容器之后，哪些位置还能用](<CPP-35_STL三大容器内存布局与迭代器失效全表.md>)

## 先解决一个问题

行情文件可能只有表头，也可能写了合法的 0，或者把价格写成了字母。给三者都返回 0，调用方再也无法还原发生了什么。先列出业务上需要区分的情况，再决定用什么类型跨过函数边界。

### 从一位状态到多个分支

`optional<int>` 表达“有一个整数”或“没有整数”。可把它想成一块能容纳 int 的位置加一个是否已构造的标记，具体布局由实现决定。有值且值为 0 时，条件判断仍为真。无值时直接解引用不满足前提，value() 会抛 bad_optional_access。需要携带错误原因时，可让 `variant<int,Error>` 的活动分支区分价格和错误枚举，get_if 用指针表达是否命中。更复杂的替换遇到异常时 variant 还可能处于无值状态。

### 异常经过哪条路

解析失败是预期内结果，可以返回分支。底层操作无法完成且需要越过多层时也可以抛异常。执行从抛出点转交到匹配处理器，沿途离开作用域的已构造自动对象按规则清理。按 const 引用捕获可避免复制和切片。异常逃出 noexcept 函数会终止程序，不能靠外层 catch 补救。资源能释放并不等于业务数据会自动恢复。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["空状态"] --> N1["提交 7"] --> N2["提交合法的零"] --> N3["拒绝负值"]
```

| 过程 | 已发布价格 | 候选价格 |
| --- | --- | --- |
| 初始 | 7 | 尚未创建 |
| 读取8 | 7 | 8 |
| 校验失败 | 7 | 候选被丢弃 |
| 重新读取9且通过 | 9 | 提交完成 |

### 对照代码读懂每一步

判断 last 和判断 *last 分别询问是否有值和该整数是否非零。get_if 成功时即使指向 0，指针本身仍非空。第 5 课要求正价，本课故意把零定义成合法结算值，借此检验缺失和值为零有没有混淆。项目仍使用正价规则。

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <optional>
#include <variant>
enum class Error { Negative };
using Result = std::variant<int, Error>;
Result check(int n) {
    if (n < 0)
        return Error::Negative;
    return n;
}
int main() {
    // 可选状态最初无值。零是有效输入，负数必须保留上一次结果。
    std::optional<int> last;
    assert(!last);
    for (int n : {7, 0, -1}) {
        auto r = check(n);
        // 先确认成功分支，错误不覆盖上一笔。
        if (auto p = std::get_if<int>(&r))
            last = *p;
    }
    assert(last && *last == 0);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 怎样证明强异常保证

基本保证要求异常后对象仍满足不变量且没有资源泄漏。强保证进一步要求失败时受保护状态保持原样。把可能失败的解析、分配与检查都放到候选对象上，最后用确知不会抛出的操作提交。例中只给 int 赋值。推广到容器时要重新核对交换的分配器前提，写出的日志、发走的消息也不会随栈展开自动撤回。

### 空值默认成零带来的统计偏差

两天记录分别是无数据和 10。若先 value_or(0) 再按两天取均值就得到 5，若只统计有观测的天数则得到 10。两种业务规则都能编码，关键在于把选择推迟到知道规则的地方，同时单测全空输入。

### 把本课用在回放程序里

保留拒绝的原因，验证坏行不会创建空分组。 [查看分步任务与验收样本](<../行情回放实践.md>)

### 失败后调用者能依赖什么

| 承诺 | 需要验证 | 反例 |
| --- | --- | --- |
| 基本保证 | 资源不泄漏，不变量仍成立 | 状态可能合法但内容已有变化 |
| 强保证 | 失败时受保护的状态不变 | 提前写日志无法靠交换撤销 |
| 不抛出保证 | 操作不会用异常报告失败 | noexcept 函数内部若让异常逃出会终止程序 |
| 可选值 | 有值和无值两个状态 | 无法单独区分多种错误原因 |

## 用同一条规则解释更多情况

先尝试回答“接口返回 bool 再写输出参数有什么不足？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P023

同一位置先放价格再放说明文字。比较 any 在取值时检查类型与 variant 预列备选项的差别。

> [!example]- 运行时类型容器 · Dynamic Typing
> C++20 · 已编译运行
>
> **机制与边界**
>
> 对照动态语言可把同一名字重新绑定到不同类型。C++ 的 std::any 可以更换所存类型，外层对象类型固定。存入 int 后用指针版 any_cast&lt;double> 取值会得到空指针，不会自动转数值。
>
> any 擦除具体类型并提供运行期类型匹配，调用者需要知道可能存入什么。variant 的候选集合写在类型中，使用 visit 可以让编译器检查访问者是否支持所有候选。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["any存int"]
>     N0 --> N1["请求double失败"]
>     N1 --> N2["替换成string"]
>     N2 --> N3["按原类型取回"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <any>
> #include <cassert>
> #include <string>
>
> int main() {
>     // 指针版 any_cast 失败不抛出异常，可直接测试空返回。
>     std::any v = 7;
>     // 预期结果　第一次提取为空，第二次得到 ok
>     assert(std::any_cast<double>(&v) == nullptr);
>
>     v = std::string("ok");
>
>     assert(std::any_cast<std::string>(v) == "ok");
> }
> ```
>
> **预期结果**　第一次提取为空，第二次得到 ok。
>
> **面试自测**
>
> **any 和 variant 如何选择？**
>
> > [!answer]- 展开参考回答
> > any 擦除具体类型并提供运行期类型匹配，调用者需要知道可能存入什么。结合程序说明时，指针版 any_cast 失败不抛出异常，可直接测试空返回。
>
> **实战练习**
>
> 分别试指针版和按值版错误提取，核对空指针与 bad_any_cast。
>
> > [!tip]- 验收思路与错误定位
> > 同一份 any 先存 int 再存字符串。旧的指针版提取结果在替换后不能继续使用。每次读取应重新提取，并在指针为空时停止访问。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P049

在候选构造和状态提交之间注入失败。查验旧值、临时资源和外部输出是否都满足各自的保证。

> [!example]- 异常提交点 · Exception Handling
> C++20 · 已编译运行
>
> **机制与边界**
>
> 给操作定义失败承诺。基本保证要求不泄漏且不变量成立，强保证还要求失败后状态不变。用复制阶段抛异常测试提交点。
>
> 在可抛阶段只修改局部副本，最后通过不抛的交换发布。如果还伴随数据库写入或外部通知，单纯交换内存不能回滚外部副作用，要单独设计事务。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["准备新状态"]
>     N0 --> N1["验证失败则丢弃"]
>     N1 --> N2["成功交换"]
>     N2 --> N3["回收旧状态"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <stdexcept>
> #include <string>
>
> // 在可抛阶段只修改局部副本，最后通过不抛的交换发布。
> void change(std::string &dst, std::string next) {
>     if (next.empty())
>         throw std::invalid_argument("empty");
>     dst.swap(next);
> }
>
> int main() {
>     // 空字符串触发准备阶段失败，随后用成功路径确认对象仍可继续使用。
>     std::string s = "old";
>     try {
>         change(s, "");
>     } catch (const std::invalid_argument &) {
>     }
>
>     // 预期结果　第一次失败保留 old，第二次成功写入 ok
>     assert(s == "old");
>     change(s, "ok");
>     assert(s == "ok");
> }
> ```
>
> **预期结果**　第一次失败保留 old，第二次成功写入 ok。
>
> **面试自测**
>
> **怎样识别强异常保证的提交点？**
>
> > [!answer]- 展开参考回答
> > 在可抛阶段只修改局部副本，最后通过不抛的交换发布。结合程序说明时，空字符串触发准备阶段失败，随后用成功路径确认对象仍可继续使用。
>
> **实战练习**
>
> 加入最大长度限制，长度刚好达标时成功，多一字符时保留旧值。
>
> > [!tip]- 验收思路与错误定位
> > 先保存旧内容，再分别提交恰好达到上限和多一字符的输入。失败分支要比较全部旧字段，而非只比较字符串长度；部分改写可能恰好保持原长度。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P088

将查到的记录拆成多个字段之前先确认 optional 有值，测试缺失记录与值为零的差别。

> [!example]- 结构化绑定与可选值 · C++ 17
> C++20 · 已编译运行
>
> **机制与边界**
>
> 用 optional 表达正常缺值。optional&lt;int>{0} 有值，默认构造的 optional&lt;int> 无值。再用结构化绑定接收 map 插入结果，区分插入与已存在。
>
> optional 额外记录是否含值。默认值只适合业务允许合并缺失和零的情况。依赖键存在性时应先判断状态，再读取有效值。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["map插入"]
>     N0 --> N1["结构化绑定"]
>     N1 --> N2["查找"]
>     N2 --> N3["optional区分零和缺失"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <map>
> #include <optional>
>
> // optional 额外记录是否含值。
> std::optional<int> lookup(const std::map<int, int> &m, int k) {
>     auto it = m.find(k);
>     if (it == m.end())
>         return {};
>     return it->second;
> }
>
> int main() {
>     // 插入零是有效业务值，不能用该数值本身表达查找失败。
>     std::map<int, int> m;
>     auto [it, ok] = m.emplace(1, 0);
>
>     // 预期结果　键 1 对应有效零，键 2 缺失
>     assert(ok && it->second == 0);
>
>     assert(lookup(m, 1).has_value() && !lookup(m, 2));
> }
> ```
>
> **预期结果**　键 1 对应有效零，键 2 缺失。
>
> **面试自测**
>
> **为什么 value_or(0) 可能掩盖错误？**
>
> > [!answer]- 展开参考回答
> > optional 额外记录是否含值。结合程序说明时，插入零是有效业务值，不能用该数值本身表达查找失败。
>
> **实战练习**
>
> 重复插入同一键，验证插入标志为假且查得旧值。
>
> > [!tip]- 验收思路与错误定位
> > 第二次 emplace 同一键并提供新值 9，插入标志为假，返回迭代器仍指向旧值 0。若需要覆盖语义，应选 insert_or_assign 并重写断言。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P090

用单独的后续标准构建目标试验新接口。主线仍能以 C++20 构建，防止误把新功能当作默认能力。

> [!example]- 新标准迁移实验 · Newest
> C++23 · 已编译运行
>
> **机制与边界**
>
> 这是随时间变化的节点。以 C++23 的 expected 为迁移练习，检测 __cpp_lib_expected，成功返回值，失败携带原因。为不支持的环境保留独立结果类型并复用测试。
>
> 缺失本身已足够表达结果时 optional 更简单。需要区分多个失败原因时 expected 把错误类型纳入签名。本例只处理固定分子 12，避免一般整数除法还需处理的最小值溢出。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["输入分母"]
>     N0 --> N1["非零返回值"]
>     N1 --> N2["零返回错误枚举"]
>     N2 --> N3["调用方处理"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++23 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <expected>
>
> // 缺失本身已足够表达结果时 optional 更简单。
> enum class Err { zero };
> std::expected<int, Err> divide(int n) {
>     if (!n)
>         return std::unexpected(Err::zero);
>     return 12 / n;
> }
>
> int main() {
>     // 错误对象只在确认失败后读取，成功对象则从值分支解引用。
>     auto a = divide(3), b = divide(0);
>
>     // 预期结果　正常商为 4，零分母有单独错误
>     assert(a && *a == 4 && !b && b.error() == Err::zero);
> }
> ```
>
> **预期结果**　正常商为 4，零分母有单独错误。
>
> **面试自测**
>
> **expected 与 optional 的选择依据是什么？**
>
> > [!answer]- 展开参考回答
> > 缺失本身已足够表达结果时 optional 更简单。结合程序说明时，错误对象只在确认失败后读取，成功对象则从值分支解引用。
>
> **实战练习**
>
> 新增错误类型拒绝负分母，测试零与负数能被分别识别。
>
> > [!tip]- 验收思路与错误定位
> > 把错误枚举增为 zero 和 negative。对 0、−3、3 分别验证具体原因及值 4。即使两个失败都表现为无值，也不能只检查一个布尔标记。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++23，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P121 POCO配置错误](<../08_第三方库实训/P121_POCO配置错误.md#P121>)　把配置缺项与配置格式错误分别送到调用方，确认哪一种允许使用默认值。 完成主线后按项目需要选做。
- [P131 GoogleMock行为验证](<../../01_Linux与工程工具链/03_Modern_CMake与自动化测试/ENG-08_GoogleTest单元测试与CTest回归锁死.md#P131>)　为失败分支设置调用次数预期，确认校验未通过时没有触发提交动作。 完成主线后按项目需要选做。
- [P133 Catch2测试隔离](<../08_第三方库实训/P133_Catch2测试隔离.md#P133>)　让两个失败样本分别运行再交换顺序，检查夹具是否携带了上一轮的状态。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　接口返回 bool 再写输出参数有什么不足？

> [!tip]- 回答与理由
> 调用者容易漏查返回值并继续使用旧数据。把结果和分支放在同一个返回对象里，可以让访问动作紧邻检查。若仍用输出参数，应明确失败是否保持原值，并编写验证。

**独立练习**　把负数和超过 100 的价格区分开，并检查恰好等于 100。

> [!success]- 验收与解法
> 增加两个 Error 枚举项。对 −1、0、100、101 依次断言负数错误、成功、成功、超限错误。提交失败后最后价格仍是 100。再检查从未提交过的初始状态。

**下一步**　[CPP-38 跟着一个元素走过惰性流水线](<CPP-38_C++20_Ranges惰性视图投影与dangling.md>)。下一课要解决的问题是如何预测何时筛选、何时变换，辨别迭代器能否逃出调用。

## 第二遍精读与对照实验

建议读完[CPP-40 给程序的每一次访问和计算写出依据](<CPP-40_未定义行为UB三级边界与O2优化真相.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面把三个核心知识点拆成 **3 个最小独立可运行程序**，逐个编译、运行并核对输出。

### 3.1 准备实验目录

**这一步干什么**：创建本课专属实验目录并切换到该目录下。

```bash
mkdir -p ~/cs-lab/cpp-37 && cd ~/cs-lab/cpp-37
```

**参数与符号解释**：
- `mkdir -p`：按需递归创建目录，若已存在则不报错。
- `&&`：前一条建目录命令成功后，再执行 `cd` 切换工作目录。

**预期输出**：无输出，终端当前工作路径变为 `~/cs-lab/cpp-37`。

---

### 3.2 实验 1：`std::optional` 消除魔法哨兵值与观测 8B 栈布局

**这一步干什么**：编写 `exp1_optional.cpp`，用 `std::optional<int>` 替代返回 `-1` 的端口解析函数，并打印 `sizeof(std::optional<int>)` 验证其栈布局大小。

```cpp
// exp1_optional.cpp
#include <iostream>
#include <optional>
#include <string_view>

std::optional<int> parse_port(std::string_view s) {
    if (s.empty()) return std::nullopt;
    int val = 0;
    for (char c : s) {
        if (c < '0' || c > '9') return std::nullopt; // 非数字立即返回空状态
        val = val * 10 + (c - '0');
        if (val > 65535) return std::nullopt;        // 拦截超限端口号
    }
    return val > 0 ? std::optional<int>{val} : std::nullopt;
}

int main() {
    std::cout << "sizeof(std::optional<int>) = " << sizeof(std::optional<int>) << "B\n";
    std::cout << "port(\"8080\")  = " << parse_port("8080").value_or(-1) << "\n";
    std::cout << "port(\"99999\") = " << parse_port("99999").value_or(-1) << "\n";

    if (auto ok = parse_port("443")) {
        std::cout << "Parsed https port = " << *ok << "\n";
    }
    return 0;
}
```

**步骤 1：编译 `exp1_optional.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_optional.cpp -o exp1_optional
```

- `-std=c++20`：启用 C++20 标准（`optional` 自 C++17 起进入标准库）。
- `-O2`：开启优化；`-Wall -Wextra`：开启全面编译器告警检查；`-o exp1_optional`：输出目标可执行文件名。
- **预期输出**：无错误和警告，生成 `exp1_optional`。

**步骤 2：运行 `exp1_optional`**

```bash
./exp1_optional
```

- **预期输出与关键字段解读**：

```text
sizeof(std::optional<int>) = 8B
port("8080")  = 8080
port("99999") = -1
Parsed https port = 443
```

- `8B` 说明 `int`（4B）加上 `bool engaged`（1B）与 3 字节对齐填充恰好占 8 字节，全程无堆分配。
- `value_or(-1)` 让调用方在知情的前提下显式提供兜底值，而不是被函数内部偷偷返回 `-1` 欺骗。

---

### 3.3 实验 2：`std::variant` + `overloaded` 模式匹配与 `std::monostate`

**这一步干什么**：编写 `exp2_variant_visit.cpp`，演示用 `std::variant<int, ParseError>` 返回带详细原因的错误，并用 `overloaded` + `std::visit` 穷举分支，同时演示 `std::monostate` 占位。

```cpp
// exp2_variant_visit.cpp
#include <iostream>
#include <string>
#include <string_view>
#include <variant>

// 工业级模式匹配辅助器：把多个 Lambda 的 operator() 汇入同一重载集
template <class... Ts>
struct overloaded : Ts... {
    using Ts::operator()...;
};
template <class... Ts>
overloaded(Ts...) -> overloaded<Ts...>; // C++17 推导指引（C++20 可省略但保留更稳妥）

struct ParseError { int code; std::string msg; };
using ConfigResult = std::variant<int, ParseError>;

struct StrictSocket {
    int fd;
    StrictSocket() = delete; // 故意禁用默认构造
    explicit StrictSocket(int f) : fd(f) {}
};

ConfigResult load_timeout(std::string_view raw) {
    if (raw == "3000") return 3000;
    return ParseError{400, "invalid timeout: " + std::string(raw)};
}

int main() {
    for (std::string_view input : {"3000", "abc"}) {
        ConfigResult res = load_timeout(input);
        std::visit(overloaded{
            [](int ms) { std::cout << "[OK] timeout = " << ms << "ms\n"; },
            [](const ParseError& e) { std::cout << "[ERR " << e.code << "] " << e.msg << "\n"; }
        }, res);
    }

    // 首位放 std::monostate，让禁用默认构造的 StrictSocket 也能先默认构造为空
    std::variant<std::monostate, StrictSocket> sock_state;
    std::cout << std::boolalpha << "Empty monostate? "
              << std::holds_alternative<std::monostate>(sock_state) << "\n";
    sock_state.emplace<StrictSocket>(9); // 在 variant 自身存储内构造，成员内部仍可能分配
    std::cout << "StrictSocket fd = " << std::get<StrictSocket>(sock_state).fd << "\n";
    return 0;
}
```

**步骤 1：编译 `exp2_variant_visit.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_variant_visit.cpp -o exp2_variant_visit
```

- **预期输出**：编译静默通过，生成 `exp2_variant_visit`。

**步骤 2：运行 `exp2_variant_visit`**

```bash
./exp2_variant_visit
```

- **预期输出与关键字段解读**：

```text
[OK] timeout = 3000ms
[ERR 400] invalid timeout: abc
Empty monostate? true
StrictSocket fd = 9
```

- 前两行证明 `std::visit` 根据内部 `index` 精确跳转到了对应的 Lambda 分支；后两行证明 `emplace<StrictSocket>(9)` 直接原地激活了没有默认构造函数的类型。

---

### 3.4 实验 3：验证 Copy-and-Swap 强异常安全回滚

**这一步干什么**：编写 `exp3_strong_safety.cpp`，故意往配置更新函数里喂入非法负数触发异常，验证旧配置 `{1, 2, 3}` 是否 100% 完好无损。

```cpp
// exp3_strong_safety.cpp
#include <iostream>
#include <stdexcept>
#include <utility>
#include <vector>

class SafeConfig {
    std::vector<int> rules_;
public:
    explicit SafeConfig(std::vector<int> r) : rules_(std::move(r)) {}

    void update_with_validation(const std::vector<int>& raw_rules) {
        // 阶段 A（准备期）：所有可能抛异常的操作都在局部 temp 上进行
        std::vector<int> temp;
        temp.reserve(raw_rules.size());
        for (int r : raw_rules) {
            if (r < 0) throw std::invalid_argument("negative rule rejected");
            temp.push_back(r * 10);
        }
        // 阶段 B（提交期）：vector::swap 标记 noexcept，交换指针绝不失败
        rules_.swap(temp);
        // 阶段 C（清理期）：temp 携带旧数组离开作用域自动释放
    }

    std::size_t size() const noexcept { return rules_.size(); }
    int first() const noexcept { return rules_.empty() ? -1 : rules_.front(); }
};

int main() {
    SafeConfig cfg({1, 2, 3});
    try {
        cfg.update_with_validation({10, -5, 30}); // 处理到 -5 时抛出异常
    } catch (const std::exception& ex) {
        std::cout << "Caught: " << ex.what()
                  << " | rollback check -> size=" << cfg.size()
                  << ", first=" << cfg.first() << "\n";
    }
    return 0;
}
```

**步骤 1：编译 `exp3_strong_safety.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_strong_safety.cpp -o exp3_strong_safety
```

- **预期输出**：编译静默通过，生成 `exp3_strong_safety`。

**步骤 2：运行 `exp3_strong_safety`**

```bash
./exp3_strong_safety
```

- **预期输出与关键字段解读**：

```text
Caught: negative rule rejected | rollback check -> size=3, first=1
```

- 尽管 `{10}` 已经先处理成功、`-5` 才抛出异常，但因为准备期全部隔离在局部 `temp` 里，`cfg` 依然保持着原有的 `size=3, first=1`，实现了真正的原子级回滚。

> [!tip] 顺手小挑战（改一行毁掉强保证）
> 试着把 `update_with_validation` 里的 `temp` 删掉，直接写 `rules_.clear();` 后往 `rules_` 里 `push_back`。重新运行后会看到 `size=1, first=100`——配置被撕裂成残缺的半成品，彻底丢失了原来的 `{1, 2, 3}`。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能清晰复述 Zero-Cost 异常模型、异常安全三个等级，以及 Copy-and-Swap 事务模型三步法
- [ ] 能不查资料默写 `overloaded` 结构体并用 `std::visit` 穷举 `std::variant`，了解 `std::visit` 跳转表原理
- [ ] 牢记 `std::monostate` 占位用法、禁止对空 `optional` 直接解引用 `*opt`，以及绝不让异常逃出析构函数

## 规则依据

[C++20 工作草案 N4861 · optional.general](https://github.com/cplusplus/draft/blob/n4861/source/utilities.tex#L2349)　核对要点为可选对象的包含状态与内部对象寿命。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-36_Lambda闭包匿名类与std_function成本]]
- **下一课**　[[CPP-38_C++20_Ranges惰性视图投影与dangling]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CPP-06
title: 函数传参、值与引用及悬空引用灾难
aliases:
  - CPP-06
  - 函数传参值与引用及悬空引用灾难
  - 悬空引用与传参选型
module: 02_现代C++从零到工业级实战/01_零基础起步与核心语法
source_books:
  - "LearnCpp.com Ch.12.3-12.12 (Lvalue References & Return by Reference)"
  - "C++ Primer (5th Ed) Ch.6 Functions"
  - "A Tour of C++ (3rd Ed) Ch.1.3 & Ch.1.8"
prerequisites:
  - "[[CPP-05_分支循环初始化语句与cin_getline坑]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - functions
  - references
  - dangling-reference
---

# CPP-06　把解析、校验与更新拆成函数

第 6 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-07](<../02_复合类型、借用视图与内存生命周期/CPP-07_string与vector实操及无符号size下溢.md>)

**学完要能做到**　画出调用方和被调方各自拥有什么，证明失败不会污染旧值。

**先修**　[CPP-05 让程序连续处理多行输入](<CPP-05_分支循环初始化语句与cin_getline坑.md>)

## 先解决一个问题

价格输入可能来自键盘、文件或网络。若每个位置都写一份解析代码，很快就会出现一处允许尾缀、另一处拒绝尾缀的差异。先固定一条可测试的约定：传入一行字符和上次价格，合法时返回真并更新价格，失败时返回假且上次价格仍然可用。

### 从调用点读懂签名

声明 bool update(const std::string& line, int& current) 时，最左边的 bool 表示返回一个成功标志。括号里的 line 与 current 是形参，只有本次调用能直接通过这些名字使用它们。调用 update(text, last) 时，text 和 last 是实参。函数里的 return 把控制权交还给调用者，同时带回一个值。用名字隐藏一组步骤，调用者便只需要理解成功和失败分别承诺了什么。

### 复制、可写借用与只读借用

写 int n 会把传入的数值放进独立参数，修改 n 不会回写。int& n 将形参绑定到原对象，经它赋值就改变原对象。const std::string& line 同样借用调用者的对象，但函数不能经这条路径改写内容。只读不意味着对象在其他地方永远不变。若传入字符串字面量，需要先构造可绑定的临时字符串，它可以覆盖本次调用，却不能让函数把地址保存下来日后使用。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["调用点的 last"] --> N1["引用 current"] --> N2["候选校验"] --> N3["只在成功时回写"]
```

| 执行点 | current 与候选值 | 调用者所见 |
| --- | --- | --- |
| 调用前 | 当前105 | 105 |
| 提取103x | 候选103 | 仍为105 |
| 发现多余字符 | 提前返回假 | 仍为105 |
| 下一行103合法 | 提交一次 | 103 |

### 对照代码读懂每一步

从 main 的第一句开始读。调用 update 时暂停 main，进入上面的函数。const std::string& 允许观察输入，int& 给已有整数另一个名字。返回 bool 就是给调用点一个真假结果。assert 是来自 cassert 的检查工具，条件为假时中止。这里先调用再检查，便于调试器停在中间看状态。学习时不要定义 NDEBUG，它会关掉运行时断言。以后还会见到 static_assert，它在翻译阶段检查。

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <sstream>
#include <string>
bool update(const std::string &line, int &current) {
    std::istringstream in(line);
    int candidate{};
    char rest{};
    if (!(in >> candidate) || (in >> rest) || candidate <= 0)
        return false;
    current = candidate; // 唯一写回调用者的位置。
    return true;
}
int main() {
    // last 是调用者真正要保留的状态，先用坏行验证拒绝路径。
    int last = 105;
    bool first = update("103x", last);
    assert(!first && last == 105);
    bool second = update("103", last);
    assert(second && last == 103);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 调用结束时哪些东西消失

一次调用中创建的普通局部变量只服务于这次执行。用调用栈图可以把调用者画在下层，被调函数的局部量画在上层，引用从上层指向下层。返回后上层的局部对象结束寿命。优化器可能内联函数，实际机器不一定建立独立栈帧，但局部对象的语言规则依旧成立。把局部 int 按值返回可以把数值带出去，返回它的引用却没有留下合法目标。

### 为什么直接把输入读进 current 会破坏契约

流遇到 103x 能读出合法前缀 103，稍后才发现 x。若在这之前已经写进 current，虽然函数正确返回 false，业务状态仍被篡改。把每一步可能失败的操作都放在局部候选上，最后一次赋值就是这里的提交点。

### 把本课用在回放程序里

把校验移进函数，失败时保持旧值。 [查看分步任务与验收样本](<../行情回放实践.md>)

### 从调用者视角选签名

| 写法 | 调用方得到的承诺 | 需要额外证明 |
| --- | --- | --- |
| T value | 被调函数得到自己的形参对象 | 成员若是指针，副本仍可能指向同一资源 |
| const T& value | 通过该路径只读，避免为形参复制整个对象 | 不在函数结束后保留短命实参 |
| T& value | 可修改现有对象 | 失败路径是否写回要明确 |
| 返回 T | 调用者得到结果对象 | 是否省略复制取决于返回形式 |

## 用同一条规则解释更多情况

先尝试回答“同名函数分别接收 int 和 const int& 能按有没有复制来选择吗？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P016

函数形参去掉引用后，把调用前、函数内、返回后的三个值并排记录。指出究竟改动了哪份对象。

> [!example]- 传值与传引用 · Functions
> C++20 · 已编译运行
>
> **机制与边界**
>
> 按值适合独立副本，T& 表达可修改借用，const T& 限制经该引用修改。把递增函数参数从 int 改为 int&，对照调用者变量与返回值。
>
> 小标量按值传参能隔离写入，返回值可直接用于表达式。引用让函数能修改调用者对象，调用处要检查别名以及生命周期，机器层是否使用寄存器则由 ABI 与优化决定。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["a=3"]
>     N0 --> N1["复制参数得4"]
>     N1 --> N2["原值3"]
>     N2 --> N3["引用写回4"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 小标量按值传参能隔离写入，返回值可直接用于表达式。
> int next(int n) {
>     return ++n;
> }
> void bump(int &n) {
>     ++n;
> }
>
> int main() {
>     // next 只改副本，bump 直接绑定调用者的变量。
>     int a = 3;
>     // 预期结果　传值保留 3，引用写回 4
>     assert(next(a) == 4 && a == 3);
>
>     bump(a);
>     assert(a == 4);
> }
> ```
>
> **预期结果**　传值保留 3，引用写回 4。
>
> **面试自测**
>
> **何时应按值传递？**
>
> > [!answer]- 展开参考回答
> > 小标量按值传参能隔离写入，返回值可直接用于表达式。结合程序说明时，next 只改副本，bump 直接绑定调用者的变量。
>
> **实战练习**
>
> 让两个引用参数绑定同一变量，预测连续两次递增的结果。
>
> > [!tip]- 验收思路与错误定位
> > 设计 inc2(int& a,int& b)，函数体按两条语句依次递增。传同一个 x 时从 3 到 5。若改为值传递，两个副本各自只到 4，外部 x 不变。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P018

为整数与浮点输入提供两个同名函数。对 char、int 和 double 实参逐项判断可行候选和转换等级。

> [!example]- 重载决议 · Function Overloading
> C++20 · 已编译运行
>
> **机制与边界**
>
> 给 f(int) 与 f(double) 传 short，整型提升优于转 double。传 long 时两边可能同级而歧义。返回类型无法单独区分重载，先列候选再比较转换等级。
>
> 普通调用先查找名字，再筛掉参数不匹配的候选，最后比较转换序列。两个候选各有优势时可能无法选出最佳函数，原本可编译的代码会出现歧义。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["short"]
>     N0 --> N1["候选int与double"]
>     N1 --> N2["提升优先"]
>     N2 --> N3["选int"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 普通调用先查找名字，再筛掉参数不匹配的候选，最后比较转换序列。
> int pick(int) {
>     return 1;
> }
> int pick(double) {
>     return 2;
> }
>
> int main() {
>     // short 到 int 属于提升，优先于普通浮点转换。
>     short s = 2;
>
>     // 预期结果　短整数选 1，浮点选 2
>     assert(pick(s) == 1 && pick(2.5) == 2);
> }
> ```
>
> **预期结果**　短整数选 1，浮点选 2。
>
> **面试自测**
>
> **增加重载为什么可能破坏调用方？**
>
> > [!answer]- 展开参考回答
> > 普通调用先查找名字，再筛掉参数不匹配的候选，最后比较转换序列。结合程序说明时，short 到 int 属于提升，优先于普通浮点转换。
>
> **实战练习**
>
> 增加 long 重载，比较传入 1L、1 与 1.0 的结果。
>
> > [!tip]- 验收思路与错误定位
> > 先加 long 版本，再传 1L。它现在精确匹配，无需在整数转换和浮点转换之间选择。若没有 long 版本，先观察编译器列出的全部候选。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P036 翻译单元的职责](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-02_头文件卫哨翻译单元与ODR规则.md#P036>)　把已经写好的更新函数移到另一个文件。分别检查声明是否可见与链接时定义是否参加。
- [P039 命名空间查找](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-02_头文件卫哨翻译单元与ODR规则.md#P039>)　把价格函数放入命名空间。对比限定调用与非限定调用的候选来源。
- [P040 遮蔽与静态局部量](<../07_语言与工具扩展/P040_遮蔽与静态局部量.md#P040>)　给两次调用增加计数。观察局部同名变量遮住外层名字时，静态局部量为何仍能跨调用保存状态。
- [P093 断点与调用栈](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-04_GDB调试器5分钟实战排错手册.md#P093>)　给更新函数设断点，观察候选与旧值。单步跨过返回位置确认失败没有写回。
- [P095 GDB条件断点](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-04_GDB调试器5分钟实战排错手册.md#P095>)　只在读到坏行时暂停。比较条件断点与直接给每轮加日志的观察结果。

## 合上代码做一次复盘

**面试问题**　同名函数分别接收 int 和 const int& 能按有没有复制来选择吗？

> [!tip]- 回答与理由
> 普通整数左值可能使两者都成为同样好的候选，从而形成歧义。应先定义接口意图，避免指望编译器替你决定是否复制。函数重载还不能仅用返回类型区分。按输入类型建立不同接口时，要用真实调用测试转换是否存在歧义。

**独立练习**　实现 update 与独立的 valid_price。把业务上限设为一百万分。对原价 105 依次提交 0、106x、106，打印每次返回值和实际保留的价格。。

> [!success]- 验收与解法
> 前两次都返回假且价格仍为 105，最后变为 106。让验证函数按值接收整数，让更新函数按引用接收目标。若判断函数也能改目标，它就有了不必要的写权限。

**下一步**　[CPP-07 用字符串和动态数组保留多笔记录](<../02_复合类型、借用视图与内存生命周期/CPP-07_string与vector实操及无符号size下溢.md>)。下一课要解决的问题是如何正确遍历空序列、单项和多项，分清大小、下标与存储。

## 第二遍精读与对照实验

建议读完[CPP-29 返回一个大对象为什么可能没有复制](<../04_智能指针与现代内存模型/CPP-29_临时对象延长与RVO_NRVO必消拷贝.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

> [!warning] 反例隔离
> 第三个实验刻意返回悬空引用。先做静态推演，勿把反例放进正常程序。

下面将本课知识拆成 **3 个独立实验**，逐步验证地址传递、NRVO 零拷贝与 AddressSanitizer 抓悬空引用。

### 步骤 1：创建并进入实验目录

```bash
mkdir -p ~/cs-lab/cpp-06 && cd ~/cs-lab/cpp-06
```

- **命令与参数解释**：
  - `mkdir -p`：递归创建目录 `~/cs-lab/cpp-06`，若已存在则不报错。
  - `&& cd ~/cs-lab/cpp-06`：目录创建成功后立即切换当前终端路径进去。

---

### 实验 1：验证 `const T&` 地址别名与 `T&` 原地修改

将以下 **29 行**代码保存为 `exp1_param_passing.cpp`，通过打印内存地址证明 `const T&` 没有发生任何拷贝：

```cpp
// [文件名称] exp1_param_passing.cpp
#include <cstddef>
#include <iostream>
#include <string>
#include <vector>

// 只读大对象用 const T&：打印形参地址，与调用方实参地址对比
std::size_t sum_chars(const std::vector<std::string>& words, const void* caller_addr) {
    std::cout << "  caller &words = " << caller_addr
              << "\n  param  &words = " << static_cast<const void*>(&words)
              << "\n  same object?  = " << std::boolalpha << (caller_addr == &words) << '\n';
    std::size_t total{};
    for (const auto& w : words) {
        total += w.size();
    }
    return total;
}

// 原地修改用 T&：循环变量也必须写 int& 才能改回原容器
void double_all(std::vector<int>& nums) {
    for (int& v : nums) {
        v *= 2;
    }
}

int main() {
    std::vector<std::string> words{"Modern", "C++20", "Safe"};
    std::cout << "Total chars = " << sum_chars(words, &words) << '\n';

    std::vector<int> nums{1, 3, 5};
    double_all(nums);
    std::cout << "Doubled     = " << nums[0] << ", " << nums[1] << ", " << nums[2] << '\n';
    return 0;
}
```

#### 步骤 2：编译实验 1

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_param_passing.cpp -o exp1_param_passing
```

- **参数逐个解释**：
  - `-std=c++20`：启用 C++20 标准。
  - `-Wall -Wextra -Wpedantic`：开启完整编译警告集合。
  - `-o exp1_param_passing`：指定生成的可执行文件名称。

#### 步骤 3：运行实验 1

```bash
./exp1_param_passing
```

- **预期终端输出（十六进制地址每次运行不同）**：

```text
  caller &words = 0x7ffd4c2a1b30
  param  &words = 0x7ffd4c2a1b30
  same object?  = true
Total chars = 15
Doubled     = 2, 6, 10
```

`caller &words` 与 `param &words` 内存地址一模一样（`same object? = true`），证明 `const std::vector<std::string>&` 直接借用了原对象，没有任何副本诞生。

---

### 实验 2：用探针类亲眼观测 NRVO 零拷贝与 `std::move` 反优化

将以下 **29 行**代码保存为 `exp2_nrvo_tracer.cpp`：

```cpp
// [文件名称] exp2_nrvo_tracer.cpp
#include <iostream>
#include <utility>
#include <vector>

struct Tracer {
    int copies{};
    int moves{};
    std::vector<int> data;

    Tracer() = default;
    Tracer(const Tracer& o) : copies(o.copies + 1), moves(o.moves), data(o.data) {
        std::cout << "  [Tracer] Copy ctor!\n";
    }
    Tracer(Tracer&& o) noexcept : copies(o.copies), moves(o.moves + 1), data(std::move(o.data)) {
        std::cout << "  [Tracer] Move ctor!\n";
    }
};

Tracer make_squares(int n) {
    Tracer out;
    for (int i{1}; i <= n; ++i) {
        out.data.push_back(i * i);
    }
    return out;  // 触发 NRVO：直接构造在调用方 seq 所在栈槽位
}

int main() {
    std::cout << "Calling make_squares(4):\n";
    Tracer seq = make_squares(4);
    std::cout << "Result -> size=" << seq.data.size()
              << ", copies=" << seq.copies << ", moves=" << seq.moves << '\n';
    return 0;
}
```

#### 步骤 4：编译实验 2

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_nrvo_tracer.cpp -o exp2_nrvo_tracer
```

#### 步骤 5：运行实验 2

```bash
./exp2_nrvo_tracer
```

- **预期终端输出**：

```text
Calling make_squares(4):
Result -> size=4, copies=0, moves=0
```

注意既没有打印 `[Tracer] Copy ctor!`，也没有打印 `[Tracer] Move ctor!`，`copies=0, moves=0` 铁证了 NRVO 原地构造！

- **动手改一行观察反优化**：把第 24 行 `return out;` 改成 `return std::move(out);` 再重新执行步骤 4 和步骤 5。你会看到编译器立刻发出 `-Wpessimizing-move` 警告，且输出变成 `[Tracer] Move ctor!` 与 `moves=1`——写 `std::move` 反而帮倒忙多了一次移动构造！

---

### 实验 3：用 AddressSanitizer (ASan) 现场抓获悬空引用

将以下 **17 行**危险演示代码保存为 `exp3_dangling_asan.cpp`（注意：此程序**故意包含悬空引用 UB**，仅用于学习诊断工具）：

```cpp
// [文件名称] exp3_dangling_asan.cpp
#include <iostream>

// 故意制造悬空引用：禁止编译器直接内联消除栈帧，以模拟真实跨模块调用
__attribute__((noinline))
const int& bad_ref() {
    int local{42};
    return local;  // 致命错误：返回局部栈变量引用！
}

int main() {
    const int& r = bad_ref();  // r 此时已指向已释放的废墟栈内存
    std::cout << "Dangling value = " << r << '\n';
    return 0;
}
```

#### 步骤 6：挂载 AddressSanitizer 编译实验 3

```bash
g++ -std=c++20 -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined exp3_dangling_asan.cpp -o exp3_dangling_asan
```

- **参数逐个解释**：
  - `-O1 -g`：开启轻度优化并保留源码行号调试符号，让报错信息精确到具体哪一行。
  - `-fno-omit-frame-pointer`：保留栈帧基址指针，确保运行时能够完整打印调用栈。
  - `-fsanitize=address,undefined`：同时注入地址消毒剂（ASan）和未定义行为消毒剂（UBSan）检查代码。

- **编译期警告怎么看**：GCC 在编译时就已经能看出局部返回问题，发出 `warning: reference to local variable 'local' returned [-Wreturn-local-addr]`。

#### 步骤 7：开启栈返回后使用检测并运行实验 3

```bash
ASAN_OPTIONS=detect_stack_use_after_return=1 ./exp3_dangling_asan
```

- **环境变量解释**：`ASAN_OPTIONS=detect_stack_use_after_return=1` 告诉 ASan 运行时启用“伪栈帧隔离（Fake Stack）”机制，一旦函数返回就立刻把它的局部栈区标为有毒（Poisoned）状态，谁再解引用立刻抓现行。
- **预期报错关键字段解读**（GCC/Clang 下输出如下，若编译器直接把 `bad_ref` 置为返回 `0` 则会报 `SEGV on unknown address 0x000000000000`）：

```text
==12345==ERROR: AddressSanitizer: stack-use-after-return on address 0x7f...
READ of size 4 at 0x7f... thread T0
    #0 0x... in main exp3_dangling_asan.cpp:13
```

无论捕获到 `stack-use-after-return` 还是空地址段错误 `SEGV`，都说明你在上线前就靠编译器警告 + ASan 拦截了一场致命的内存崩坏。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 牢记函数传参三选一法则（$\le 16$B 廉价类型按值传、只读大对象 `const T&`、原地修改 `T&`）。
- [ ] 在 `~/cs-lab/cpp-06` 分步跑通 `exp1`、`exp2`、`exp3`，亲眼验证 `copies=0, moves=0` 的 NRVO 效果，并用 ASan 捕获悬空引用报错。
- [ ] 能在日常 Code Review 中一眼揪出“返回局部引用”、“返回临时实参引用”以及 `return std::move(local)` 反优化。

## 规则依据

[C++20 工作草案 N4861 · dcl.ref](https://github.com/cplusplus/draft/blob/n4861/source/declarations.tex#L2713)　核对要点为引用绑定与不能重新绑定的语义。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-05_分支循环初始化语句与cin_getline坑]]
- **下一课**　[[CPP-07_string与vector实操及无符号size下溢]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

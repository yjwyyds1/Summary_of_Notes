---
id: CPP-38
title: C++20 Ranges 惰性视图、投影与 dangling 防护
aliases:
  - CPP-38
  - C++20 Ranges
  - 惰性视图
  - Projection投影
  - std::ranges::dangling
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++20 - The Complete Guide Ch.6, Ch.7, Ch.8"
  - "ISO/IEC 14882:2020 (C++20) [ranges]"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-13_std_span连续内存视图与读写边界]]"
  - "[[CPP-33_C++20_Concepts与requires编译期约束]]"
  - "[[CPP-35_STL三大容器内存布局与迭代器失效全表]]"
  - "[[CPP-36_Lambda闭包匿名类与std_function成本]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - cpp20
  - ranges
  - views
  - projection
  - dangling
---

# CPP-38　跟着一个元素走过惰性流水线

第 38 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-39](<CPP-39_chrono双时钟体系与std_filesystem.md>)

**学完要能做到**　预测何时筛选、何时变换，辨别迭代器能否逃出调用。

**先修**　[CPP-11 地址还在，对象还在吗](<../02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>) · [CPP-13 用 span 把地址和长度一起交给算法](<../02_复合类型、借用视图与内存生命周期/CPP-13_std_span连续内存视图与读写边界.md>) · [CPP-33 让模板在接口处拒绝错误类型](<CPP-33_C++20_Concepts与requires编译期约束.md>) · [CPP-35 选择容器之后，哪些位置还能用](<CPP-35_STL三大容器内存布局与迭代器失效全表.md>) · [CPP-36 把一条筛选规则装进闭包](<CPP-36_Lambda闭包匿名类与std_function成本.md>)

## 先解决一个问题

先从价格 0、3、5 里去掉零，再把剩余价格翻倍。如果只想拿第一个合法值，有必要先建两个中间数组吗？想象读者每次只向上游要一条数据。只要能找到下一条，整张表就不必提前算好。

### 容器、范围与视图

范围提供开始位置和结束标志，结束标志可以与迭代器类型不同。容器通常还负责元素的存储。视图是适于组合的轻量范围抽象，有的借用、有的拥有。例中从左值 vector 构造的流水线通过引用访问它。管道符把左边的范围交给右边的适配器。filter 保存判定规则，transform 保存从输入元素到输出值的映射。

### 第一次取值究竟做了什么

创建这条流水线时还没有生成翻倍数组。为了找到第一个满足条件的位置，filter 从起点开始测试，跳过 0，在 3 停下。对变换迭代器解引用才用当前值算出 6。再次解引用可能再次计算。递增时继续找下一个匹配，走到尾标志就停。对前向范围，过滤视图可以缓存第一次匹配的位置，不能把谓词调用次数当作稳定的业务计数。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["源容器"] --> N1["跳过零"] --> N2["读取时翻倍"] --> N3["保存独立结果"]
```

| 请求 | 底层位置 | 外部结果 |
| --- | --- | --- |
| 组装流水线 | 尚未索取元素 | 得到视图 |
| begin | 跳过0停在3 | 得到迭代器 |
| 解引用 | 仍在3 | 6 |
| 递增再读取 | 停在5 | 10 |
| 再次递增 | 末尾 | 停止 |

### 对照代码读懂每一步

decltype 查询表达式类型，例中的临时向量并没有真的构造出来。用 static_assert 把对算法返回类型的预期交给编译器。再把临时向量换成已有的 prices，算法这时可以交回迭代器，因为调用者控制源容器寿命。继续使用时仍须检查是否命中以及期间是否有失效操作。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++20 Ranges / 视图与投影接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::views::filter(pred)` / `std::views::transform(fn)` / `std::views::take(n)` | `<ranges>`（**C++20**） | 惰性范围适配器，通过管道符 `|` 串联组合；组装时**零计算**，仅在迭代取值时按需执行谓词与映射，`take(n)` 限制输出个数（但末次递增仍可能多测若干被过滤项）。 | **`filter_view` 的 `begin()` 会缓存首元素位置，不能加 `const`**（`const auto view = ...` 会编译报错！）；多次遍历可能重复执行 `transform`。 |
| `std::ranges::dangling` / `borrowed_range` | `<ranges>`（**C++20**） | 当算法接收**非借用临时右值范围**（如临时 `std::vector`）时，返回占位类型 `std::ranges::dangling`（禁止解引用），编译期消灭悬空迭代器；`std::string_view`/`std::span` 满足 `borrowed_range`，仍返回真迭代器。 | `*dang` 直接触发编译错误 `no match for 'operator*'`；`std::span` 虽可借用，但底层数组仍必须存活。 |
| `std::ranges::subrange(it, sent)` | `<ranges>`（**C++20**） | 将迭代器与**异构哨兵 Sentinel**（如 `NullSentinel`）打包为合法范围，无需提前调用 `strlen` 遍历。 | 哨兵只需与迭代器定义 `operator==` 即可判定结束（C++20 自动推导 `!=`）。 |
| `std::ranges::find(r, val, proj)` / `std::ranges::sort(r, comp, proj)` / `std::ranges::greater{}` | `<algorithm>` / `<ranges>`（**C++20**） | 范围版算法：省去 `begin()`/`end()` 模板样板，支持第 3 参数**投影 Projection**（如 `&User::score`、`&User::name` 成员指针或 Lambda）提取比较键。 | `std::ranges::greater{}` 在 `<functional>`/`<ranges>` 可得；默认升序 `std::ranges::less{}`。 |
| `std::same_as<A, B>` | `<concepts>`（**C++20**） | 与 `static_assert` 配合在编译期断言 `decltype(...)` 返回类型确为 `std::ranges::dangling`。 | `decltype` 内表达式不会实际求值。 |
| `std::vector<T>` / `std::string` / `std::string_view` / `std::cout` / `assert` | `<vector>` / `<string>` / `<string_view>` / `<iostream>` / `<cassert>` | 源数据容器（收集视图结果时须保证源存活且不重分配）、字符串与非拥有字符视图、输出与断言。 | 需要跨作用域保存过滤结果时，应将视图元素拷贝到独立的 `std::vector`（C++23 可用 `std::ranges::to`）。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | **本课必需**：Ranges、Views、管道符 `|`、Projection、`subrange`、`dangling` 与 `<concepts>` 全部为 **C++20** 特性。 | **C++17 无 `<ranges>`**，须改写为传统迭代器循环 + `std::find_if`/`std::sort` 自定义 Lambda。 |
| `-O2` / `-Wall -Wextra` / `-o <file>` | 二级优化、全面警告、指定输出可执行文件名。 | `filter` 与 `transform` 的 Lambda 若按引用 `[&]` 捕获计数器，请勿把视图带出计数器作用域。 |
| `mkdir -p` / `&&` / `cd` / `./` | 递归建目录、条件切换目录、从当前目录执行程序。 | 注意管道符 `|` 在 C++ 代码中是范围适配运算符，**不要**与 Shell 命令行管道混淆。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <algorithm>
#include <cassert>
#include <concepts>
#include <ranges>
#include <vector>
int main() {
    // 输入在视图之前建立，收集期间不要重新分配源存储。
    std::vector<int> prices{0, 3, 5};
    auto view = prices | std::views::filter([](int n) { return n > 0; }) |
                std::views::transform([](int n) { return 2LL * n; });
    std::vector<long long> saved;
    for (auto p : view)
        saved.push_back(p); // 在源还有效时收集。
    assert((saved == std::vector<long long>{6, 10}));
    // 只查询返回类型，不执行查找。
    using R = decltype(std::ranges::find(std::vector<int>{1}, 1));
    static_assert(std::same_as<R, std::ranges::dangling>);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 临时对象与返回类型

对临时 vector 调用 ranges::find，在函数执行时容器仍在，但返回后完整表达式结束就会销毁。算法对这样的右值范围以 dangling 占位，避免把原本会失效的迭代器直接交给调用者。临时 span 可以是可借用范围，因为迭代器能独立于那个视图对象存在，但底层数组也必须存活。部分迭代器还要访问视图中的函数对象，所以只保住原数组未必够。

### 为什么第二遍遍历结果变了

检查输入能否多遍读取。输入流读取会消耗数据，重新遍历未必回到开头。再检查中途有无扩容、删除或改变筛选条件的修改。需要稳定快照时，遍历并把值放进独立 vector。示例的手写收集在 C++20 即可用。

### 算法怎样知道比较什么

| 角色 | 提供的信息 | 价格排序示例 |
| --- | --- | --- |
| 范围 | 从哪里开始到哪里结束 | 所有 Tick 对象 |
| 投影 | 从每条记录取哪个键 | 成员指针指向 price |
| 比较器 | 如何比较两个键 | 按整数升序 |
| 稳定性 | 等价元素是否维持原顺序 | 如需保留同价到达顺序应选稳定排序 |

## 用同一条规则解释更多情况

先尝试回答“惰性组合一定更快吗？” 再挑下面的实验验证。

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P129 range-v3惰性组合](<../08_第三方库实训/P129_range-v3惰性组合.md#P129>)　将同一段筛选变换换成 range-v3，核对惰性、源寿命和最终结果。 完成主线后按项目需要选做。
- [P135 LibTorch维度归约](<../08_第三方库实训/P135_LibTorch维度归约.md#P135>)　把过滤后的运算改为张量归约。手算每一维被消去后的形状与输出，再运行库实现。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　惰性组合一定更快吗？

> [!tip]- 回答与理由
> 提前停止可能节省后半段的计算，但重复遍历也可能反复执行昂贵变换。分别测只读第一项、完整读一遍和完整读十遍，比较相同结果，再考虑保留中间值的内存成本。

**独立练习**　只取前两个正价并返回独立结果，随后清空原数组。

> [!success]- 验收与解法
> 在过滤和变换后加 views::take(2)，完成复制再清空源。输入 {0,3,5,7} 得 {6,10}，全零得空。清空以后只检查独立结果，别继续使用旧迭代器。

**下一步**　[CPP-39 给回放记录时间并定位输入文件](<CPP-39_chrono双时钟体系与std_filesystem.md>)。下一课要解决的问题是如何区分墙上时间、持续量和截止点，诊断相对路径与文件错误。

## 第二遍精读与对照实验

建议读完[CPP-40 给程序的每一次访问和计算写出依据](<CPP-40_未定义行为UB三级边界与O2优化真相.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

我们把本课三大核心机制拆成 **3 个各自独立、20~30 行的微实验**，逐个编译运行并观察计数与类型检查现象。

### 3.1 准备实验目录

**这一步干什么**：创建本课实验目录并切换进去。

```bash
mkdir -p ~/cs-lab/cpp-38 && cd ~/cs-lab/cpp-38
```

**参数与符号解释**：
- `mkdir -p`：按需递归创建目录，目录已存在时不报错。
- `&&`：确保创建目录成功后再执行 `cd` 切换目录。

**预期输出**：静默完成，当前工作目录切换至 `~/cs-lab/cpp-38`。

---

### 3.2 实验 1：实测惰性管道求值与 `take(2)` 短路计数

**这一步干什么**：编写 `exp1_lazy_pipe.cpp`，在 `filter` 和 `transform` 的 Lambda 里埋入调用次数计数器，亲眼验证“组装时 0 次调用、只产出两个值，观察末次递增”。

```cpp
// exp1_lazy_pipe.cpp
#include <iostream>
#include <ranges>
#include <vector>

int main() {
    std::vector<int> nums{1, 2, 3, 4, 5, 6, 7, 8};
    int filter_calls = 0;
    int transform_calls = 0;

    // 注意：不能写 const auto view，因为 filter_view::begin() 需要缓存首元素位置
    auto view = nums
        | std::views::filter([&](int x) { ++filter_calls; return x % 2 == 0; })
        | std::views::transform([&](int x) { ++transform_calls; return x * 10; })
        | std::views::take(2);

    std::cout << "Before loop: filter=" << filter_calls
              << ", transform=" << transform_calls << "\n";

    std::cout << "Output: ";
    for (int v : view) {
        std::cout << v << " ";
    }
    std::cout << "\nAfter take(2): filter=" << filter_calls
              << ", transform=" << transform_calls << "\n";
    return 0;
}
```

**步骤 1：编译 `exp1_lazy_pipe.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_lazy_pipe.cpp -o exp1_lazy_pipe
```

- `-std=c++20`：必须开启 C++20 才提供 `<ranges>` 头文件与管道运算符 `|`。
- `-O2 -Wall -Wextra`：开启二级优化与全面编译警告；`-o exp1_lazy_pipe` 指定输出可执行文件名。
- **预期输出**：无错误无警告，生成 `exp1_lazy_pipe`。

**步骤 2：运行 `exp1_lazy_pipe`**

```bash
./exp1_lazy_pipe
```

- **预期输出与关键字段解读**：

```text
Before loop: filter=0, transform=0
Output: 20 40 
After take(2): filter=6, transform=2
```

- `Before loop: filter=0, transform=0` 证明组装管道阶段真的**一次计算都没有发生**。
- 本次得到 20 和 40。范围循环在处理 40 后仍会递增迭代器，过滤器可能继续跳过 5，找到 6，随后计数已耗尽，不再读取对应的变换值。take 限制输出个数，不能据此承诺只触碰四个输入。

---

### 3.3 实验 2：Sentinel 哨兵零 `strlen` 查找 + Projection 投影排序

**这一步干什么**：编写 `exp2_sentinel_proj.cpp`，自定义一个遇到 `'\0'` 停止的 `NullSentinel` 哨兵遍历 C 字符串，并用 `&User::score` 和 `&User::name` 演示 Projection 投影。

```cpp
// exp2_sentinel_proj.cpp
#include <algorithm>
#include <iostream>
#include <ranges>
#include <string>
#include <vector>

struct User {
    std::string name;
    int score;
};

// 自定义哨兵类型：与 const char* 异构，仅在遇到 '\0' 时判等
struct NullSentinel {
    friend bool operator==(const char* p, NullSentinel) noexcept {
        return *p == '\0';
    }
};

int main() {
    const char* raw_cstr = "C++20_Ranges";
    auto cstr_range = std::ranges::subrange(raw_cstr, NullSentinel{});
    auto underscore_it = std::ranges::find(cstr_range, '_');
    if (underscore_it != NullSentinel{}) {
        std::cout << "Sentinel find suffix: " << underscore_it << "\n";
    }

    std::vector<User> users{{"Alice", 85}, {"Bob", 98}, {"Charlie", 91}};
    // 第 2 参为降序比较器，第 3 参 &User::score 为投影，直接提取分数字段比较
    std::ranges::sort(users, std::ranges::greater{}, &User::score);
    std::cout << "Top user: " << users[0].name << " (" << users[0].score << ")\n";

    auto it = std::ranges::find(users, "Charlie", &User::name);
    if (it != users.end()) {
        std::cout << "Found Charlie, score = " << it->score << "\n";
    }
    return 0;
}
```

**步骤 1：编译 `exp2_sentinel_proj.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_sentinel_proj.cpp -o exp2_sentinel_proj
```

- **预期输出**：无警告通过，生成 `exp2_sentinel_proj`。

**步骤 2：运行 `exp2_sentinel_proj`**

```bash
./exp2_sentinel_proj
```

- **预期输出与关键字段解读**：

```text
Sentinel find suffix: _Ranges
Top user: Bob (98)
Found Charlie, score = 91
```

- `ranges::find` 在没有调用 `strlen` 计算字符串长度的情况下，利用 `NullSentinel` 精准定位到了 `_Ranges`。
- `ranges::sort` 和 `ranges::find` 靠成员指针投影 `&User::score`、`&User::name` 完成排序与检索，一行手写比较 Lambda 都没出现。

---

### 3.4 实验 3：`borrowed_range` 与 `std::ranges::dangling` 编译期防悬空

**这一步干什么**：编写 `exp3_dangling.cpp`，用 `static_assert` 验证对临时 `vector` 查找会返回 `std::ranges::dangling`，而对临时 `string_view` 查找则返回安全可用的真迭代器。

```cpp
// exp3_dangling.cpp
#include <algorithm>
#include <concepts>
#include <iostream>
#include <ranges>
#include <string>
#include <string_view>
#include <vector>

std::vector<int> make_temp_vec() { return {10, 20, 42, 99}; }

int main() {
    // 1. make_temp_vec() 返回临时右值 vector（非 borrowed_range）
    auto dang = std::ranges::find(make_temp_vec(), 42);
    static_assert(std::same_as<decltype(dang), std::ranges::dangling>,
                  "Temp vector find must return dangling!");
    // *dang; // 若取消注释此行，编译器立刻报错拒绝编译！
    std::cout << "Temp vector safely returned std::ranges::dangling!\n";

    // 2. std::string_view 是 borrowed_range（不拥有内存），右值也返回真迭代器
    std::string text = "hello_cpp20";
    std::string_view sv{text};
    auto ok_it = std::ranges::find(std::string_view{text}, 'c');
    if (ok_it != sv.end()) {
        std::cout << "Borrowed string_view found char: " << *ok_it << "\n";
    }
    return 0;
}
```

**步骤 1：编译 `exp3_dangling.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_dangling.cpp -o exp3_dangling
```

- **预期输出**：`static_assert` 在编译期校验通过，生成 `exp3_dangling`。

**步骤 2：运行 `exp3_dangling`**

```bash
./exp3_dangling
```

- **预期输出与关键字段解读**：

```text
Temp vector safely returned std::ranges::dangling!
Borrowed string_view found char: c
```

> [!tip] 顺手小挑战（亲眼见识编译期绝杀）
> 1. **触发 `dangling` 编译拦截**：取消注释 `exp3_dangling.cpp` 中的 `// *dang;` 并重新编译，编译器会立刻报出 `no match for 'operator*'`，在上线前彻底扼杀 Use-After-Free。
> 2. **触发 `filter_view` 非 `const` 限制**：在 `exp1_lazy_pipe.cpp` 中把 `auto view = nums` 改成 `const auto view = nums`，重新编译会立刻报错提示 `const filter_view` 找不到 `begin()`。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能用管道符 `|` 写出 `filter | transform | take` 并分别记录输入检查次数和输出元素数
- [ ] 能用 Projection（成员指针 / Lambda）替代手写比较器完成 `ranges::sort` 与 `ranges::find`，并能解释 Sentinel 哨兵原理
- [ ] 彻底理解 `borrowed_range` 与 `ranges::dangling` 的编译期防悬空原理，以及 `filter_view` 为何不能加 `const`

## 规则依据

[C++20 工作草案 N4861 · range.dangling](https://github.com/cplusplus/draft/blob/n4861/source/ranges.tex#L1778)　核对要点为范围算法对不可借用临时范围返回 dangling。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-37_现代错误处理异常安全optional与variant]]
- **下一课**　[[CPP-39_chrono双时钟体系与std_filesystem]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

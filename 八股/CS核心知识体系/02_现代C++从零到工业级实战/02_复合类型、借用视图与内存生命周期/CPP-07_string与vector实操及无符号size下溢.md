---
id: CPP-07
title: std::string 与 std::vector 实操及无符号 size 下溢
aliases:
  - CPP-07
  - string与vector实操及无符号size下溢
  - vector动态数组与size_t下溢
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "LearnCpp.com Ch.16 (Dynamic Arrays: std::vector) & Ch.5.7 (std::string)"
  - "C++ Primer (5th Ed) Ch.3 Strings, Vectors, and Arrays"
  - "A Tour of C++ (3rd Ed) Ch.10 & Ch.12"
prerequisites:
  - "[[CPP-05_分支循环初始化语句与cin_getline坑]]"
  - "[[CPP-06_函数传参值与引用及悬空引用灾难]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - vector
  - string
  - unsigned-underflow
---

# CPP-07　用字符串和动态数组保留多笔记录

第 7 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-08](<CPP-08_std_array定长数组与C数组退化陷阱.md>)

**学完要能做到**　正确遍历空序列、单项和多项，分清大小、下标与存储。

**先修**　[CPP-05 让程序连续处理多行输入](<../01_零基础起步与核心语法/CPP-05_分支循环初始化语句与cin_getline坑.md>) · [CPP-06 把解析、校验与更新拆成函数](<../01_零基础起步与核心语法/CPP-06_函数传参值与引用及悬空引用灾难.md>)

## 先解决一个问题

只保存最后一笔价格无法回答“最近一笔高于 100 的记录在哪里”。你需要一个能随输入增加元素、还能按顺序回看的对象。标准库提供了 vector。先把它当成一排带编号的位置，第一格编号是零。已有三项时最后一个可用编号是二，三表示刚刚走出有效范围。

### 看懂尖括号和成员操作

`std::vector<int>` 指元素类型为 int 的动态序列。尖括号告诉这一种容器需要保存什么类型，模板内部怎样生成稍后再学。写 v.push_back(105) 是请对象 v 在末尾增加一个元素，点号连接对象和它提供的操作。v.size() 回答此刻有多少个活着的元素。v.empty() 直接回答是否为空。std::string 也能按下标访问，普通 string 的 size 统计 char 单元，UTF-8 中文字符经常占多个字节，不能用字节下标直接推断第几个汉字。

### 从头走和从尾走的安全写法

按顺序只读时，for (int x : v) 每轮把下一项的值交给 x。改 x 不会改变 v。需要原地修改时用 int&，对较大的只读对象可以用 const auto&。反向查找时令 i 从 size 开始，条件 i>0 通过后访问 i-1。这样空序列根本不会进入循环。若从 size()-1 开始，空序列的无符号减法会绕回大数；若条件写 i>=0，无符号值根本无法小于零。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["三个元素"] --> N1["从尾后位置出发"] --> N2["检查前一格"] --> N3["返回命中下标"]
```

| 反向循环入口 | 下一次访问 | 结果 |
| --- | --- | --- |
| i=3 | 下标2的99 | 未命中 |
| i=2 | 下标1的106 | 命中并返回1 |
| i=0的空序列 | 不访问 | 返回约定的未找到位置 |

### 对照代码读懂每一步

`std::vector<int>` 读作保存多个 int 的动态序列。点号右边的 size() 询问当前元素数，方括号用从 0 开始的位置取值。for 括号内的三个部分依次是一次性准备、每轮开始的判定和本轮之后的更新。第一次 i 为 3，实际读第 2 格。没有匹配时返回 size，调用方必须先比较再索引。string 也可按位置取字符，但 UTF-8 文本中的一个汉字往往占多个 char。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库 / 容器接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::vector<T>` 常用全家桶 | `<vector>`（C++98） | `push_back(x)` 末尾追加、`emplace_back(args...)` 原地构造（C++11）、`reserve(n)` 只申容量不造元素、`resize(n, val)` 改元素数、`capacity()` 查容量、`size()` 查元素数、`empty()` 判空、`clear()` 析构全部元素但**不释放容量**、`shrink_to_fit()` 请求归还多余容量（C++11，非强制） | `v[i]` 不查越界（快，越界 UB）；`v.at(i)` 做边界检查，越界抛 `std::out_of_range`；`v.data()` 返回连续内存首指针（无 `'\0'`）；**括号陷阱**：`vector<int>(5,1)` 为 5 个 1，`vector<int>{5,1}` 为 2 个元素 |
| `std::string` 常用全家桶 | `<string>`（C++98 / C++20） | 动态字符数组；`size()` 统计 `char` 字节数（不含末尾 `'\0'`）、`push_back(ch)` 追加字符、`data()` 返回首地址（C++11 起末尾保证有 `'\0'`）；**`starts_with` / `ends_with`（C++20）** 返回 `bool` | UTF-8 中文字符常占多字节，`s[i]` 不是“第 `i` 个汉字”；SSO（短字符串优化）上限依赖标准库实现（如 GCC libstdc++ 常见 15B、Clang libc++ 常见 22B） |
| `std::ssize(c)` | `<vector>` / `<iterator>`（C++20） | 返回容器长度的**有符号**类型 `std::ptrdiff_t` | 专治 `empty.size() - 1` 回绕成 `18446744073709551615`；倒序 `for (std::ptrdiff_t i{std::ssize(v)-1}; i >= 0; --i)` 对空容器安全 |
| `std::size_t` / `std::ptrdiff_t` | `<cstddef>`（C++98） | 无符号对象大小/下标类型 / 有符号指针差值类型 | 索引 `v[static_cast<std::size_t>(i)]` 显式转换避免符号转换警告 |
| `std::uintptr_t` | `<cstdint>`（C++11） | 可无损容纳对象指针值的无符号整数类型（可选类型，主流平台均提供） | 本课实验 3 配合 `reinterpret_cast` 比较 `s.data()` 是否落在对象栈地址区间 `[&s, &s+sizeof(s))` |
| `std::out_of_range` | `<stdexcept>`（C++98） | 标准越界异常类，`.at()` 越界时抛出；`e.what()` 返回说明文本 `const char*` | 捕获时一律按 **`const std::out_of_range&`** 引用捕获，避免对象切片与多余拷贝 |
| `std::cout` / `std::boolalpha` / `assert` | `<iostream>` / `<cassert>`（C++98） | 标准输出与布尔文字输出 / 运行期断言（受 `NDEBUG` 控制） | `std::boolalpha` 是粘性操纵器，开启后影响后续 `bool` 输出 |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `mkdir -p ~/cs-lab/cpp-07 && cd ~/cs-lab/cpp-07` | 递归建目录并进入 | `~` 用户家目录；`-p` 已存在不报错；`&&` 串联成功条件 |
| `g++ -std=c++20 -Wall -Wextra -Wpedantic` | 启用 C++20（`std::ssize`、`starts_with`/`ends_with` 必需）及严格告警 | 若编译器版本较老不支持 C++20，这几个接口会报未声明 |
| `-o <文件名>` / `./` | 指定输出可执行文件名 / 执行当前目录程序 | GCC `libstdc++` 与 Clang `libc++` 的扩容倍数及 SSO 阈值不同，以本机实测为准 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <cstddef>
#include <vector>
std::size_t recent(const std::vector<int> &v) {
    for (auto i = v.size(); i > 0; --i) {
        // 先证明 i 至少是 1，才有合法的 i-1。
        if (v[i - 1] > 100)
            return i - 1;
    }
    return v.size();
}
int main() {
    // 最后一项为 99，向前一格才能命中。清空后不应再访问下标。
    std::vector<int> v{105, 106, 99};
    assert(recent(v) == 1);
    v.clear();
    assert(recent(v) == v.size());
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 容器拥有的连续区域怎样增长

vector<int> 的元素依次排列，给定首位置和元素大小就能定位下标。capacity 表示现有存储在需要再分配前最多容纳多少项。reserve 只申请空间，不能让 v[0] 变成合法对象；resize 才改变元素数。追加导致再分配时，原来取得的地址可能不再有效。即便保存下标，若在前面插入元素，下标也不再代表同一笔业务记录。记录身份应另有编号。

### 为什么查找失败返回 size 比返回零更合适

零本身是第一项的合法下标。返回 size 可以利用半开范围约定，任何合法位置都严格小于它。调用者必须在使用结果前比较大小，不能把它直接当作数组下标。若搜索期间会修改容器，最好返回业务编号或独立结果对象。

### 字符串和容器的相似处与差别

| 操作 | 字符串 | 普通 vector |
| --- | --- | --- |
| size | 字符单元数量，不含额外终止符 | 已构造元素数 |
| reserve | 为未来字符增长准备空间 | 不构造新元素 |
| resize | 调整现有字符数 | 扩展时需要能创建对应元素 |
| data | 完整字符串在长度之后有零字符 | 没有协议终止符，必须另传长度 |

### 补充热身：修改遍历 vs 只读统计的预测

假设 `scores` 初始为 `{60, 80, 100}`，`push_back(90)` 后用范围 `for` 逐项加 5（超过 95 封顶为 100），再调用 `sum_scores(const std::vector<int>& scores)` 累加。

**预测**　若只把第一遍修改循环中的 `int& score` 改成 `int score`，最终总和会变成多少？为什么只查 `scores[2]` 发现不了这个 bug？

> [!tip]- 对照两列成绩
> 正确加分后为 `{65, 85, 100, 95}`，总和 `345`。去掉 `&` 后每轮改的是副本，原容器仍是 `{60, 80, 100, 90}`，总和 `330`。两种写法下标 `2` 都是 `100`，检查 `scores[0]` 是否为 `65` 更能区分。

## 合上代码做一次复盘

**面试问题**　vector<int> v(3,7) 与 v{3,7} 一样吗？

> [!tip]- 回答与理由
> 第一种按数量和值构造三个 7；第二种可匹配初始化列表，得到 3 和 7 两项。花括号能阻止部分窄化，但选择哪个构造函数也会改变语义。测试初始化时先检查 size 再逐项核对内容。

**独立练习**　把查找规则改为最近一笔恰好等于目标值，重复时必须返回最后一次。再写一个正向版本同时统计命中次数，不允许对空输入做特殊下标访问。。

> [!success]- 验收与解法
> 输入 105、106、105，目标 105 应返回 2 并统计两次。目标不存在时返回 3，空输入返回 0。拿到的数字必须结合当前序列长度判断有效性。不要让结果在容器发生变化之后仍被当成旧位置。

**下一步**　[CPP-08 三个固定档位应该怎样传给函数](<CPP-08_std_array定长数组与C数组退化陷阱.md>)。下一课要解决的问题是如何理解数组长度何时保留、何时丢失，选择合适的边界接口。

## 第二遍精读与对照实验

建议读完[CPP-12 用 string_view 拆一条消息](<CPP-12_string_view零拷贝切片与悬垂铁律.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面将本课知识拆成 **3 个独立小实验**，逐个编译、运行并解读输出字段。

### 步骤 1：创建并进入实验目录

```bash
mkdir -p ~/cs-lab/cpp-07 && cd ~/cs-lab/cpp-07
```

- **命令与参数解释**：
  - `mkdir -p`：递归新建目录 `~/cs-lab/cpp-07`，存在时不报错。
  - `&& cd ~/cs-lab/cpp-07`：创建成功后立即切换进该目录。

---

### 实验 1：对比 `()`/`{}` 构造、`reserve`/`resize` 与 `clear` 容量行为

将以下 **29 行**代码保存为 `exp1_vec_capacity.cpp`：

```cpp
// [文件名称] exp1_vec_capacity.cpp
#include <iostream>
#include <vector>

int main() {
    // 1) () 与 {} 构造差异：vector 重载了 initializer_list
    std::vector<int> five_ones(5, 1);  // {1, 1, 1, 1, 1}
    std::vector<int> two_elems{5, 1};  // {5, 1}
    std::cout << "1) five_ones.size=" << five_ones.size()
              << ", two_elems.size=" << two_elems.size() << '\n';

    // 2) reserve(4) 只划容量不造元素；若实际容量为 4，第 5 次追加才会触发扩容
    std::vector<int> buf;
    buf.reserve(4);
    std::cout << "2a) After reserve(4)  : size=" << buf.size() << ", cap=" << buf.capacity() << '\n';
    for (int k{1}; k <= 5; ++k) {
        buf.push_back(k);
    }
    std::cout << "2b) After 5 push_backs: size=" << buf.size() << ", cap=" << buf.capacity() << '\n';

    // 3) clear() 不释放堆容量，shrink_to_fit() 才请求归还内存
    buf.clear();
    std::cout << "3a) After clear()     : size=" << buf.size() << ", cap=" << buf.capacity() << '\n';
    buf.shrink_to_fit();
    std::cout << "3b) After shrink()    : size=" << buf.size() << ", cap=" << buf.capacity() << '\n';

    // 4) resize(3, 7) 直接构造 3 个 7，可立即读写 resized[0..2]
    std::vector<int> resized;
    resized.resize(3, 7);
    std::cout << "4) After resize(3, 7) : size=" << resized.size() << ", val[0]=" << resized[0] << '\n';
    return 0;
}
```

#### 步骤 2：编译实验 1

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_vec_capacity.cpp -o exp1_vec_capacity
```

- **参数逐个解释**：
  - `-std=c++20`：按 C++20 标准编译。
  - `-Wall -Wextra -Wpedantic`：开启严格的标准检查和警告提示。
  - `-o exp1_vec_capacity`：指定输出可执行文件名为 `exp1_vec_capacity`。

#### 步骤 3：运行实验 1

```bash
./exp1_vec_capacity
```

- **预期终端输出与解读（GCC libstdc++ 下按 2 倍扩容）**：

```text
1) five_ones.size=5, two_elems.size=2
2a) After reserve(4)  : size=0, cap=4
2b) After 5 push_backs: size=5, cap=8
3a) After clear()     : size=0, cap=8
3b) After shrink()    : size=0, cap=0
4) After resize(3, 7) : size=3, val[0]=7
```

重点盯住 `2a` 与 `3a`：`reserve(4)` 后 `size` 依然是 `0`；而 `clear()` 后 `size` 归零但 `cap` 依然保留着 `8`，直到 `shrink_to_fit()` 才降回 `0`。

---

### 实验 2：复现无符号 `size()` 下溢与 `std::ssize()` 安全倒序遍历

将以下 **27 行**代码保存为 `exp2_unsigned_underflow.cpp`：

```cpp
// [文件名称] exp2_unsigned_underflow.cpp
#include <cstddef>    // std::size_t, std::ptrdiff_t
#include <iostream>
#include <stdexcept>  // std::out_of_range
#include <vector>     // C++20 std::ssize

int main() {
    std::vector<int> empty_vec;
    // 1) 无符号 0 - 1 发生模 2^64 回绕，变成 18446744073709551615
    std::cout << "1a) empty.size() - 1       = " << (empty_vec.size() - 1) << '\n';
    // 2) C++20 std::ssize() 返回有符号 std::ptrdiff_t，0 - 1 稳稳等于 -1
    std::cout << "1b) std::ssize(empty) - 1  = " << (std::ssize(empty_vec) - 1) << '\n';

    // 3) 用 std::ssize() 安全倒序遍历：i 降到 -1 时条件 i >= 0 自然为 false
    std::vector<int> nums{10, 20, 30};
    std::cout << "2) Safe reverse traversal  : ";
    for (std::ptrdiff_t i{std::ssize(nums) - 1}; i >= 0; --i) {
        std::cout << "nums[" << i << "]=" << nums[static_cast<std::size_t>(i)] << ' ';
    }
    std::cout << '\n';

    // 4) .at() 越界检查抛出异常（operator[] 越界则直接是 UB 不报错）
    try {
        std::cout << nums.at(99) << '\n';
    } catch (const std::out_of_range& e) {
        std::cout << "3) Caught out_of_range     : " << e.what() << '\n';
    }
    return 0;
}
```

#### 步骤 4：编译实验 2

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_unsigned_underflow.cpp -o exp2_unsigned_underflow
```

#### 步骤 5：运行实验 2

```bash
./exp2_unsigned_underflow
```

- **预期终端输出**：

```text
1a) empty.size() - 1       = 18446744073709551615
1b) std::ssize(empty) - 1  = -1
2) Safe reverse traversal  : nums[2]=30 nums[1]=20 nums[0]=10 
3) Caught out_of_range     : vector::_M_range_check: __n (which is 99) >= this->size() (which is 3)
```

---

### 实验 3：实测本机 `std::string` 的 SSO 栈内联阈值与 C++20 前后缀接口

将以下 **27 行**代码保存为 `exp3_string_sso.cpp`，通过对比 `s.data()` 指针是否落在 `std::string` 自身栈地址区间 `[&s, &s + sizeof(s))` 来测出本机编译器的精确 SSO 上限：

```cpp
// [文件名称] exp3_string_sso.cpp
#include <cstdint>
#include <iostream>
#include <string>

bool is_on_stack_sso(const std::string& s) {
    auto obj_begin = reinterpret_cast<std::uintptr_t>(&s);
    auto obj_end   = obj_begin + sizeof(s);
    auto data_addr = reinterpret_cast<std::uintptr_t>(s.data());
    return data_addr >= obj_begin && data_addr < obj_end;
}

int main() {
    std::string probe;
    std::cout << "sizeof(std::string) = " << sizeof(probe) << " bytes\n";
    for (int len{1}; len <= 24; ++len) {
        probe.push_back('a');
        if (len == 15 || len == 16 || len == 22 || len == 23) {
            std::cout << "len=" << len << " -> on_stack_sso=" << std::boolalpha
                      << is_on_stack_sso(probe) << '\n';
        }
    }

    // C++20 终于内置 starts_with / ends_with，再也不用写 s.find(...) == 0
    std::string path{"/var/log/app.log"};
    std::cout << "starts_with('/var')=" << path.starts_with("/var")
              << ", ends_with('.log')=" << path.ends_with(".log") << '\n';
    return 0;
}
```

#### 步骤 6：编译实验 3

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp3_string_sso.cpp -o exp3_string_sso
```

#### 步骤 7：运行实验 3

```bash
./exp3_string_sso
```

- **预期终端输出（GCC libstdc++ 环境下）**：

```text
sizeof(std::string) = 32 bytes
len=15 -> on_stack_sso=true
len=16 -> on_stack_sso=false
len=22 -> on_stack_sso=false
len=23 -> on_stack_sso=false
starts_with('/var')=true, ends_with('.log')=true
```

在 GCC 下，`len=15` 时字符还在栈上（`true`），一旦塞进第 16 个字符就立刻跌出对象栈空间转入堆分配（`false`）；如果你改用 `clang++ -stdlib=libc++` 编译运行，会看到 `len=22` 依然是 `true`，到 `len=23` 才变成 `false`。

---

## 巩固自测与动手改写

本组自测与改写基于下方成绩批处理程序（`C++17 教学对照示例`），最低通关要求：能手推两遍循环，区分修改遍历与只读统计，并正确处理空集合与单项求均值。

```cpp
#include <cassert>
#include <iostream>
#include <string>
#include <vector>

int sum_scores(const std::vector<int>& scores) {
    int sum{0};
    for (int score : scores) { // 只读累加，小整数按值即可
        sum = sum + score;
    }
    return sum; // 空序列进循环 0 次，返回 0
}

int main() {
    std::string label{"cpp"};
    std::vector<int> scores{60, 80, 100};
    scores.push_back(90);
    for (int& score : scores) { // 引用直接修改原元素
        if (score <= 95) {
            score = score + 5;
        } else {
            score = 100;
        }
    }
    int total{sum_scores(scores)};
    std::vector<int> empty{};
    assert(scores.size() == 4);
    assert(scores[2] == 100);
    assert(total == 345);
    assert(sum_scores(empty) == 0);
    std::cout << label << " count=" << scores.size() << " sum=" << total << '\n';
    return 0;
}
```

### Q1 · 新学

> [!question] 检查 1/6
> `string` 与 `vector<int>` 各保存什么？尖括号中的 `int` 是什么？

> [!tip]- 回答后核对
> `string` 拥有字符序列，`vector<int>` 拥有整数序列。`int` 是容器的元素类型，不是长度；`vector<int>{60, 80, 100}` 通过列表创建三个元素，`size` 为 3。

- [ ] 能独立回答，并说明适用边界。

### Q2 · 新学

> [!question] 检查 2/6
> 示例加分后每个元素和 `sum` 的值分别是什么？

> [!tip]- 回答后核对
> 追加 90 后是四项；加分后依次为 65、85、100、95，总和 345。最高项封顶，因此不能简单把原总和加 20；必须按 `if` 分支逐项跟踪。

- [ ] 能独立回答，并说明适用边界。

### Q3 · 巩固

> [!question] 检查 3/6
> 把修改循环的 `int& score` 改成 `int score`，会怎样？

> [!tip]- 回答后核对
> 每轮得到元素副本，赋值只作用于副本，容器仍为 60、80、100、90，总和 330。统计循环本来只读，复制 `int` 没有写回需求，可以保持按值。

- [ ] 能独立回答，并说明适用边界。

### Q4 · 新学

> [!question] 检查 4/6
> 为什么空 `vector` 的 `size() - 1` 不适合当最后一个下标？

> [!tip]- 回答后核对
> `size` 使用无符号大小类型，空容器的 0 减 1 会回绕，且空容器没有有效元素。遍历应先判空或用 `i < size()`，不能访问计算出来的巨大下标。

- [ ] 能独立回答，并说明适用边界。

### Q5 · 复习

> [!question] 检查 5/6
> 为什么 `sum_scores` 接受 `const vector<int>&` 而不是可写引用？

> [!tip]- 回答后核对
> 它只需读取元素；`const` 限制这条路径的写入，引用避免复制整个容器。它并不接管容器，也不延长保存下来的借用寿命；本函数不保存引用。

- [ ] 能独立回答，并说明适用边界。

### Q6 · 巩固

> [!question] 检查 6/6
> 统计总和与统计平均在空集合时为何不能同样直接计算？

> [!tip]- 回答后核对
> 总和初值 0，空循环返回 0 合理。平均要除以数量，数量为 0 会除零；应先定义无数据的结果并在除法前分支处理。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手练习

> [!question] 一个练习
> 在上方对照程序中新增 `int average_score(const std::vector<int>& scores)`：空集合返回 `-1`，否则返回整数平均。验收：加分后的四项返回 `86`，空集合返回 `-1`，单项 `{100}` 返回 `100`。

> [!hint]- 卡住时先看提示
> 思路：函数签名用 `const` 引用避免复制；第一步先判断 `scores.empty()` 返回 `-1`，再用 `sum_scores` 累加后除以元素个数。注意别在空容器上做除法。

> [!tip]- 参考方法与验收
> 先 `if (scores.empty()) return -1;`，然后 `return sum_scores(scores) / static_cast<int>(scores.size());`。`static_cast<int>` 显式转换数量到 `int`；仅在元素数确定不超过 `int` 上界（本例最多一百项）时安全。`345 / 4` 舍弃小数得到 `86`。另建空容器与单项容器断言，先判断空再做除法。

### 自测记录

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |
| EX |  |  |  |

0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 彻底戒掉 `v.size() - 1` 与无符号 `size_t` 倒序循环，熟练使用 C++20 `std::ssize()` 或 `i + 1 < v.size()`。
- [ ] 能脱口而出 `vector(5, 1)` vs `vector{5, 1}`、`reserve` vs `resize`、`clear` vs `shrink_to_fit` 的核心区别。
- [ ] 在 `~/cs-lab/cpp-07` 分步跑通 `exp1`、`exp2`、`exp3`，亲手测出本机编译器的 `std::string` SSO 字节上限。

## 规则依据

[C++20 工作草案 N4861 · vector.capacity](https://github.com/cplusplus/draft/blob/n4861/source/containers.tex#L5791)　核对要点为size 与 capacity 的不同含义。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-06_函数传参值与引用及悬空引用灾难]]
- **下一课**　[[CPP-08_std_array定长数组与C数组退化陷阱]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CPP-08
title: std::array 定长数组与 C 数组退化陷阱
aliases:
  - CPP-08
  - std_array定长数组与C数组退化陷阱
  - 数组退化为指针与std_array
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "LearnCpp.com Ch.17 (Fixed-size Arrays: std::array & C-style Arrays)"
  - "C++ Primer (5th Ed) Ch.3.5 Arrays"
  - "A Tour of C++ (3rd Ed) Ch.14.2.1 array"
prerequisites:
  - "[[CPP-07_string与vector实操及无符号size下溢]]"
status: todo
estimated_minutes: 35
tags:
  - cpp20
  - std-array
  - array-decay
  - stack-memory
---

# CPP-08　三个固定档位应该怎样传给函数

第 8 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-09](<CPP-09_struct打包enum_class与结构化绑定.md>)

**学完要能做到**　理解数组长度何时保留、何时丢失，选择合适的边界接口。

**先修**　[CPP-07 用字符串和动态数组保留多笔记录](<CPP-07_string与vector实操及无符号size下溢.md>)

## 先解决一个问题

订单快照恰好包含三个档位，另一个界面只显示前两档。若接口把任何长度都当成三档处理，短输入会引起越界。现在把恰好三项写进类型，使调用方在构建时就发现档位数量不匹配。需要支持可变档数的版本留到 span 那一课。

### 两种固定数组的区别

int a[3] 定义三个连续 int，维度是原生数组类型的一部分。`std::array<int,3>` 则把三项组织在可作为整体使用的标准库对象里。它提供 size、begin、end 等操作，按值传给函数会建立一份独立副本，可以作为返回值。它的元素位于这个对象内部，对象放在局部、另一个类里或动态存储中都可以。不能凭 array 这个名字就断言它必然放在栈上。

### 为什么形参里的方括号不检查长度

先预习一个名字：指针是一个能记录对象位置的值。把普通数组当参数写成 int a[3] 时，函数参数会调整成指针。调用时通常只得到第一个元素的位置，无法由这个位置恢复数组本来的长度。在定义数组的地方，sizeof a 可以得到整段对象的字节数；在上述函数中，sizeof a 测到的却是指针大小。若确实需要保留原生三元素数组类型，可以用 const int (&a)[3]。括号保证引用绑定到整个数组。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["三个档位"] --> N1["按常量长度传入"] --> N2["复制前两格"] --> N3["修改原档位"]
```

| 接口写法 | 函数取得什么 | 传入两项的结果 |
| --- | --- | --- |
| const int a[3] | 调整后的指针 | 长度不由这个声明保证 |
| const int 及数组引用 | 绑定三项原生数组 | 类型不匹配 |
| const std::array 三项引用 | 借用完整容器 | 类型不匹配 |
| 独立两个元素的副本 | 只保留前两档 | 上游数据不变 |

### 对照代码读懂每一步

using Book = … 为已有类型取一个更短的名字。`std::array<int,3>` 把元素类型和个数同时写进类型。把参数改成四个档位再尝试调用 sum，观察类型不匹配。C 风格形参 int a[3] 会被调整为指针，函数里 sizeof(a) 得到指针大小。用 const int (&a)[3] 则是绑定到整个数组的引用。这里加法假定三项总和可表示。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库 / 容器接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::array<T, N>` | `<array>`（C++11） | 定长连续序列容器（元素直接内嵌对象内，支持值拷贝、`==`、按值返回）；`.size()` 返回编译期常量 `N`、`.data()` 返回首指针、`.begin()`/`.end()` 返回迭代器 | 同族：`.at(i)`（越界抛异常）、`.front()`/`.back()`（**零长度 `N==0` 禁止调用**）、`.fill(val)`；C++17 支持类模板参数推导 `std::array a{1,2,3};`；默认未加 `{}` 时内置类型成员可能是未初始化值 |
| `std::to_array(c_arr)` | `<array>`（C++20） | 将原生定长数组 `T[N]` 一键拷贝转换为 `std::array<std::remove_cv_t<T>, N>` | **不能**用于已退化为指针的 `T*` 参数；C++17 下需手动写 `std::array<int, 3>{...}` |
| `std::get<I>(arr)` | `<array>`（C++11） | 编译期按索引 `I` 访问 `std::array` 元素（`I >= N` 直接触发 `static_assert` 报错） | 只接受编译期常量下标 `I`，运行期下标请用 `.at(i)` 或 `arr[i]` |
| `std::sort(first, last)` | `<algorithm>`（C++98；**C++20 支持 `constexpr`**） | 对 `[first, last)` 左闭右开区间就地升序排序，无返回值 | 默认用 `<` 比较；实验 2 在 `constexpr` 函数内调用 `std::sort` 需要 C++20 |
| `std::size_t` / `std::uintptr_t` | `<cstddef>` / `<cstdint>`（C++98 / C++11） | 无符号大小/长度模板参数类型 / 可存指针值的无符号整数 | 配合 `reinterpret_cast` 比较 `c_arr + 1`（步长 `sizeof(T)`）与 `&c_arr + 1`（步长 `sizeof(T)*N`） |
| `std::size(c)` / `static_assert(cond)` | `<iterator>`（C++17） / 语言关键字（C++11 / C++17 单参） | 统一获取原生数组或标准容器的元素个数；编译期断言不成立直接中断编译 | 配合枚举哨兵：`static_assert(std::size(cost) == max_potions);`，增删枚举项忘改数组当场报错 |
| `std::reference_wrapper<T>` | `<functional>`（C++11） | 把引用包装成可拷贝、可赋值的对象，使 `std::array` / `std::vector` 能“存放引用” | `.get()` 返回 `T&`；**易错**：`refs[0] = y;` 是**重新绑定**到 `y`，而非给原对象赋值 |
| `std::random_device` / `std::mt19937` / `std::uniform_int_distribution<T>` | `<random>`（C++11） | 硬件/系统熵源播种 + 梅森旋转伪随机引擎 + `[min, max]` 闭区间均匀整数分布 | 替代存在取模偏差且种子粗糙的 C 风格 `rand() % n`；引擎建议做成局部/模块 `static` 避免每次重建 |
| `std::cout` / `std::boolalpha` / `assert` | `<iostream>` / `<cassert>`（C++98） | 标准输出与布尔文字操纵器 / 运行期断言 | 接 C 接口统一写 `cpp_arr.data(), cpp_arr.size()`，不要写 `&cpp_arr[0]`（空数组更安全） |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `mkdir -p ~/cs-lab/cpp-08` / `cd ~/cs-lab/cpp-08` | 递归建目录 / 切换工作目录 | 分两步执行便于观察每步结果 |
| `g++ -std=c++20 -Wall -Wextra -Wpedantic` | 启用 C++20（`std::to_array`、`constexpr std::sort` 必需）及严格告警 | `-Wall` 会触发 `-Wsizeof-array-argument` 警告，提醒 `int arr[5]` 形参已退化为 `int*` |
| `-o <文件名>` / `./` | 指定输出可执行文件 / 运行当前目录程序 | 大型定长数组（如几 MB）不宜放局部栈上的 `std::array`，应改用 `std::vector` |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <array>
#include <cassert>
using Book = std::array<int, 3>;
int sum(const Book &b) {
    return b[0] + b[1] + b[2];
}
std::array<int, 2> snapshot(const Book &b) {
    // 两个整数被复制进新的返回对象。
    return {b[0], b[1]};
}
int main() {
    // Book 固定为三个元素。先做快照，再修改原数组来验证独立性。
    Book b{3, 5, 8};
    auto old = snapshot(b);
    assert(sum(b) == 16);
    b[0] = 30;
    assert(old[0] == 3 && sum(b) == 43);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 复制快照还是借用实时数据

如果界面需要展示收到时的前两档，可以返回一份只有两个元素的 array。之后源数组变化，界面快照仍独立。若只在当前调用中计算总量，可以传只读引用省去整体复制。在 C 风格接口中传 data 和 size 时，必须另行约定长度按元素还是按字节计算，并保证对方使用期间数组仍然有效。对零长度的 std::array，只能按空范围处理，不要调用 front 或 back。

### 初始化少一项为什么没有报错

聚合初始化时未显式提供的整数元素可以被初始化为零。因而用长度为三的容器并不能证明真的收到三条行情。应在接收时单独检查实际条数，尤其当零本身还可能是合法的业务数量时。

### 从声明反推数组接口

| 接口 | 调用时保留什么 | 能不能传三个以外的元素 |
| --- | --- | --- |
| int a[3] 函数形参 | 调整为 int 指针 | 编译器不会据此保证长度 |
| int (&a)[3] | 对整个原生数组的引用 | 长度不匹配会被拒绝 |
| const std::array<int,3>& | 完整数组对象类型 | 不能把另一长度作为相同类型 |
| 指针与长度 | 两项信息独立 | 调用者可能提供不一致的数字 |

### 实用补遗：枚举哨兵防失同步、`reference_wrapper` 与现代随机数

- **平行数组 + 枚举哨兵 + `static_assert`**：用同一套枚举下标索引多张定长查找表时，在末尾放哨兵项 `max_potions` 并写 `static_assert(std::size(cost) == max_potions);`，谁改了枚举却忘了补数组表项，编译期立刻拦截。
- **用 `std::reference_wrapper<T>` 存放“引用数组”**：C++ 禁止声明真正的引用数组（`int& refs[2];` 编译失败），需要容器存别名时可用 `std::array<std::reference_wrapper<int>, 2> refs{x, y};`；通过 `refs[0].get() = 10;` 修改目标，而 `refs[0] = y;` 会把该槽位**重新绑定**到 `y`（不改写 `x`）。
- **现代 C++ 随机数（替代 `rand() % n`）**：涉及随机打乱或随机抽样时，用 `<random>` 组合引擎与分布，避免取模偏差：

```cpp
// #include <random>
static std::mt19937 rng{std::random_device{}()};       // 播种一次，重复复用
std::uniform_int_distribution<int> dist{1, 100};       // 闭区间 [1, 100] 均匀分布
int roll = dist(rng);
```

## 用同一条规则解释更多情况

先尝试回答“把三个整数连续传给旧接口是否可以直接发送内存？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P026

把第一个参数从数组形参改成数组引用，观察不同长度调用。返回局部数组的一部分时还要证明谁保留存储。

> [!example]- 数组引用与返回值 · References
> C++20 · 已编译运行
>
> **机制与边界**
>
> 引用是别名，函数返回引用要求目标继续存在。返回局部变量引用即使第一次读看似正确也不可靠。把返回类型改为值并验证调用结束后对象仍可用。
>
> 引用返回没有转移所有权。调用者提供的对象若是临时量，或者容器重分配，原引用仍会失效。固定长度数组引用可在接口上排除空数组。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["调用方数组"]
>     N0 --> N1["返回首元素引用"]
>     N1 --> N2["写回"]
>     N2 --> N3["原数组变更"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
>
> // 引用返回没有转移所有权。
> int &first(int (&a)[2]) {
>     return a[0];
> }
>
> int main() {
>     // 数组引用把非空长度写进参数类型，返回引用仍借用调用方数组。
>     int a[2]{4, 5};
>     int &x = first(a);
>
>     x = 9;
>     // 预期结果　首项为 9，第二项仍为 5
>     assert(a[0] == 9 && a[1] == 5);
> }
> ```
>
> **预期结果**　首项为 9，第二项仍为 5。
>
> **面试自测**
>
> **为什么返回参数的引用也可能悬空？**
>
> > [!answer]- 展开参考回答
> > 引用返回没有转移所有权。结合程序说明时，数组引用把非空长度写进参数类型，返回引用仍借用调用方数组。
>
> **实战练习**
>
> 改成按值接收返回结果，修改副本后原数组应保持不变。
>
> > [!tip]- 验收思路与错误定位
> > 把接收端从 int& 改成 auto，得到独立副本，修改后数组首项仍为 4。若希望保留可写借用，要明确使用 auto& 并说明借用寿命。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P102 Intel向量化实验](<../07_语言与工具扩展/P102_Intel向量化实验.md#P102>)　让数组长度与访问步长分别变化，比较向量化报告。只在数值结果一致后讨论加速。

## 合上代码做一次复盘

**面试问题**　把三个整数连续传给旧接口是否可以直接发送内存？

> [!tip]- 回答与理由
> 同一进程内约定明确时可以传首位置与元素数。跨机器还涉及整数宽度、字节序和协议版本。即使本机元素连续，也不意味着对方按同样表示解释。不要把指针本身当成可传输的数据。

**独立练习**　写出固定三档求和函数、返回两档快照函数。让第一档从 3 变成 30，分别核对旧快照和重新读取的结果。再尝试向三档函数传入两档对象，记录编译器指出的类型差异。。

> [!success]- 验收与解法
> 初始三档 3、5、8，总和为 16。修改后总和 43。旧快照首项仍为 3。若快照也变化，检查返回的是独立对象还是指向原始存储的借用。若编译器接受两档，重新检查函数参数是否已调整为指针。

**下一步**　[CPP-09 把方向、价格和数量放在同一条记录里](<CPP-09_struct打包enum_class与结构化绑定.md>)。下一课要解决的问题是如何用结构体描述数据，用有作用域的枚举限制方向，理解结构化绑定。

## 第二遍精读与对照实验

建议读完[CPP-13 用 span 把地址和长度一起交给算法](<CPP-13_std_span连续内存视图与读写边界.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面把每个核心知识点拆成独立的 20 行级小程序，每写一个、编译运行一个，彻底看清现象。

### 步骤 1：创建实验目录

使用 `mkdir` 新建本次实验专属文件夹：

```bash
mkdir -p ~/cs-lab/cpp-08
```

- `mkdir`：创建目录的命令（Make Directory）。
- `-p`：若上级目录 `~/cs-lab` 尚不存在则一并递归创建，且目标目录已存在时不报错。
- `~/cs-lab/cpp-08`：目标路径，`~` 代表当前用户的家目录。

### 步骤 2：进入实验目录

切换到刚创建的目录中，后续代码文件均保存在这里：

```bash
cd ~/cs-lab/cpp-08
```

- `cd`：切换当前工作目录（Change Directory）。

---

### 实验 1：对比 C 数组退化与 `std::array` 保型传参

本实验验证：同一个数组在 `main()` 里 `sizeof` 为 20，传入 C 风格数组形参后直接缩水成 8 字节，而 `std::array` 完好无损。

将下方代码保存为 `exp1_decay.cpp`：

```cpp
// exp1_decay.cpp — 验证 C 数组传参退化 vs std::array 保型
#include <array>     // std::array
#include <cstddef>   // std::size_t
#include <iostream>  // std::cout

// 陷阱：形参看似写了 int arr[5]，编译器实际直接改写为 int* arr
void show_c_decay(int arr[5]) {
    std::cout << "2) Inside show_c_decay: sizeof(arr) = " << sizeof(arr)
              << " bytes (pointer size, length 5 lost!)\n";
}

// 现代写法：按 const 引用传递 std::array，既不拷贝元素也不丢失长度 N
template <std::size_t N>
void show_std_array(const std::array<int, N>& arr) {
    std::cout << "3) Inside show_std_array: sizeof(arr) = " << sizeof(arr)
              << " bytes, arr.size() = " << arr.size() << '\n';
}

int main() {
    int c_arr[5]{10, 20, 30, 40, 50};
    std::array cpp_arr{10, 20, 30, 40, 50};  // C++17 CTAD 自动推导为 std::array<int, 5>

    std::cout << "1) In main: sizeof(c_arr) = " << sizeof(c_arr)
              << ", sizeof(cpp_arr) = " << sizeof(cpp_arr) << '\n';

    show_c_decay(c_arr);
    show_std_array(cpp_arr);
    return 0;
}
```

**步骤 1.1：编译实验 1**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_decay.cpp -o exp1_decay
```

- `g++`：GNU C++ 编译器。
- `-std=c++20`：启用 C++20 语言标准。
- `-Wall -Wextra -Wpedantic`：开启常用警告、额外警告和严格 ISO 标准检查。
- `exp1_decay.cpp`：输入的源码文件。
- `-o exp1_decay`：指定生成的可执行文件名为 `exp1_decay`。

**编译期关键输出解读**：开启 `-Wall` 后，编译这一步就会主动吐出一条警告：`warning: 'sizeof' on array function parameter 'arr' will return size of 'int*' [-Wsizeof-array-argument]`——这正是编译器亲口承认“你的形参 `int arr[5]` 已被我改写成 `int*`”。

**步骤 1.2：运行实验 1**

```bash
./exp1_decay
```

- `./exp1_decay`：运行当前目录（`.`）下刚编译出的可执行程序。

预期输出：

```text
1) In main: sizeof(c_arr) = 20, sizeof(cpp_arr) = 20
2) Inside show_c_decay: sizeof(arr) = 8 bytes (pointer size, length 5 lost!)
3) Inside show_std_array: sizeof(arr) = 20 bytes, arr.size() = 5
```

- 这次两个数组对象都占 20 字节。原生数组参数调整成指针后，函数里的 sizeof 查询的是指针类型，本次为 8 字节。原数组没有缩小。std::array 参数保留了类型中的长度。

---

### 实验 2：`std::to_array`、值拷贝、`==` 比较与按值返回

本实验验证：`std::array` 可以像普通 `int` 一样自由使用 `=` 赋值、`==` 比较内容、以及直接作为函数返回值（C 数组全部做不到）。

将下方代码保存为 `exp2_value_semantics.cpp`：

```cpp
// exp2_value_semantics.cpp — 演示 std::array 的值语义超能力
#include <algorithm>  // std::sort
#include <array>      // std::array, std::to_array
#include <iostream>   // std::cout, std::boolalpha

// 原生 C 数组绝不能直接作为函数返回值，但 std::array 是标准结构体，可直接按值返回
constexpr std::array<int, 3> make_sorted_triple(std::array<int, 3> input) {
    std::sort(input.begin(), input.end());  // C++20 起 std::sort 支持编译期 constexpr
    return input;
}

int main() {
    int raw[3]{3, 1, 4};
    std::array converted = std::to_array(raw);  // C++20: 一键把 C 数组转成 std::array<int, 3>

    std::array copy = converted;  // 原生 C 数组不能写 copy = raw，std::array 支持整块拷贝
    std::cout << std::boolalpha
              << "1) Value equality (copy == converted): " << (copy == converted) << '\n';

    std::array sorted = make_sorted_triple(copy);
    std::cout << "2) Sorted result: ";
    for (int x : sorted) {
        std::cout << x << ' ';
    }
    std::cout << '\n';
    return 0;
}
```

**步骤 2.1：编译实验 2**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_value_semantics.cpp -o exp2_value_semantics
```

**步骤 2.2：运行实验 2**

```bash
./exp2_value_semantics
```

预期输出：

```text
1) Value equality (copy == converted): true
2) Sorted result: 1 3 4 
```

- **结果怎么看**：`copy == converted` 返回 `true` 说明比较的是每个元素的值而非内存地址；`make_sorted_triple` 能直接按值接参、排序并返回新的定长数组，且加上 `constexpr` 后甚至能在编译期完成排序。

---

### 实验 3：验证 `&c_arr` 豁免退化步长 & 对接遗留 C 接口

本实验同时验证两件事：① `c_arr + 1` 与 `&c_arr + 1` 的内存步长为何差 5 倍；② 如何用 `.data()` + `.size()` 安全把 `std::array` 传给老旧 C 函数。

将下方代码保存为 `exp3_c_interop.cpp`：

```cpp
// exp3_c_interop.cpp — 验证 &c_arr 不退化步长，以及 .data() 对接 C 接口
#include <array>     // std::array
#include <cstddef>   // std::size_t
#include <cstdint>   // std::uintptr_t
#include <iostream>  // std::cout

// 模拟只能接收 (首指针, 元素个数) 的遗留 C 语言接口
void legacy_c_print(const int* ptr, std::size_t len) {
    std::cout << "2) Legacy C API print: ";
    for (std::size_t i{0}; i < len; ++i) {
        std::cout << ptr[i] << ' ';
    }
    std::cout << '\n';
}

int main() {
    int c_arr[5]{10, 20, 30, 40, 50};

    // c_arr 退化为 int*，+1 跳过 1 个 int (4B)；&c_arr 是 int(*)[5]，+1 跳过整个数组 (20B)
    auto step_elem = reinterpret_cast<std::uintptr_t>(c_arr + 1) -
                     reinterpret_cast<std::uintptr_t>(c_arr);
    auto step_whole = reinterpret_cast<std::uintptr_t>(&c_arr + 1) -
                      reinterpret_cast<std::uintptr_t>(&c_arr);
    std::cout << "1) Pointer step: c_arr+1 = " << step_elem
              << " bytes, &c_arr+1 = " << step_whole << " bytes\n";

    std::array cpp_arr{7, 8, 9};
    legacy_c_print(cpp_arr.data(), cpp_arr.size());  // 绝不写 &cpp_arr[0]，统一用 .data()
    return 0;
}
```

**步骤 3.1：编译实验 3**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp3_c_interop.cpp -o exp3_c_interop
```

**步骤 3.2：运行实验 3**

```bash
./exp3_c_interop
```

预期输出：

```text
1) Pointer step: c_arr+1 = 4 bytes, &c_arr+1 = 20 bytes
2) Legacy C API print: 7 8 9 
```

- **结果怎么看**：第 1 行实证了 `&c_arr` 是不退化豁免区，它的 `+1` 跨度等于整个数组 20 字节；第 2 行展示了现代代码向下兼容 C 库的标准桥梁 `.data()` + `.size()`。

### 实验 4（改一行看现象）：编译期静态越界拦截

打开 `exp2_value_semantics.cpp`，在 `return 0;` 前加上一行 `std::cout << std::get<5>(sorted) << '\n';`，重新执行步骤 2.1 编译。

你会看到编译器直接抛出 `static assertion failed: array index is within bounds` 错误——连程序都不用运行，越界 Bug 在编译阶段就被彻底扼杀。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 彻底理解 C 数组退化（Array Decay）规则及 4 个不退化豁免区，能解释 `sizeof(param)` 缩水成 `8` 的底层原因。
- [ ] 在代码中全面用 `std::array<T, N>{}` 替代原生定长数组，记住加 `{}` 清零并划清大数组用 `std::vector` 的栈容量红线。
- [ ] 在本地逐一跑通 `exp1_decay.cpp`、`exp2_value_semantics.cpp` 与 `exp3_c_interop.cpp`，并动手触发一次 `std::get` 编译期越界报错。

## 规则依据

[C++20 工作草案 N4861 · conv.array](https://github.com/cplusplus/draft/blob/n4861/source/expressions.tex#L659)　核对要点为数组到首元素指针的转换。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-07_string与vector实操及无符号size下溢]]
- **下一课**　[[CPP-09_struct打包enum_class与结构化绑定]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CPP-13
title: std::span 连续内存视图与读写边界
aliases:
  - CPP-13
  - std_span连续内存视图与读写边界
  - C++20连续内存借用视图
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "A Tour of C++ (3rd Ed) Ch.14.2.3 span"
  - "CppCoreGuidelines I.13 & SL.spn"
  - "C++20 Standard §22.7.3 (Class template span)"
prerequisites:
  - "[[CPP-08_std_array定长数组与C数组退化陷阱]]"
  - "[[CPP-10_指针引用与const三层只读边界]]"
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
status: todo
estimated_minutes: 40
tags:
  - cpp20
  - std-span
  - zero-copy
  - bounds-safety
---

# CPP-13　用 span 把地址和长度一起交给算法

第 16 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-14](<CPP-14_文件流状态位与C++20_std_format.md>)

**学完要能做到**　为不同连续容器写一个只读算法，判断可写性和切片前提。

**先修**　[CPP-08 三个固定档位应该怎样传给函数](<CPP-08_std_array定长数组与C数组退化陷阱.md>) · [CPP-10 空指针、别名与只读边界](<CPP-10_指针引用与const三层只读边界.md>) · [CPP-11 地址还在，对象还在吗](<CPP-11_四大存储期与vector扩容引用失效.md>)

## 先解决一个问题

数组、标准库 array 和 vector 都可以保存连续价格。若每种容器各写一个求和函数，修复溢出时要改三份。它们真正共同提供的是连续的一段对象。C++20 的 span 把这段范围描述成一个参数，函数不需要知道外部选择了哪种拥有方式。

### 两个端点的含义

假设起点指向价格 101，元素数为三。有效下标是 0、1、2，结束位置表示越过最后一个元素。传入 span 不会把三个价格搬到函数内部，复制视图后仍然访问同一批对象。size() 计算元素数，size_bytes() 计算这段对象表示占的字节数。对四字节 int，三项对应十二字节。两者若传错到旧接口，可能让它请求超过实际范围的数据。

### 看懂两种 const 与两个长度

`std::span<const int>` 不能经视图修改整数。const `std::span<int>` 只限制视图本身的重新赋值，仍可修改可写元素。`span<int,3>` 把长度三写入类型，能在从已知不同长度数组构造时发现不匹配。由运行时范围生成固定长度视图前，调用者仍须验证长度。本课采用动态长度，对输入为空的情况按总和为零处理。不同长度的 vector 不能仅靠静态类型判断是否足够。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["数组或向量"] --> N1["连续区域"] --> N2["子区间"] --> N3["累加"]
```

| 数据或操作 | 有效元素范围 | 结果 |
| --- | --- | --- |
| 原始价格 | 101、102、103 | 总和306 |
| 从偏移1取2项 | 102、103 | 总和205 |
| 前0项 | 空 | 总和0 |
| 只有1项却要求前2项 | 违反长度条件 | 必须事先拒绝 |

### 对照代码读懂每一步

s.subspan(1,2) 的第二个参数是数量。长度为 3，从 1 开始还剩 2，刚好可取。检查动态输入时先判 offset 不大于 size，再判 count 不大于 size−offset。直接写 offset+count 可能先回绕。const `span<int>` 限制视图本身，仍能改元素。`span<const int>` 才限制通过这条路径写入元素。

## 本章用到的头文件、库接口与命令参数速查

### 头文件与 C++ 标准库 / 视图接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::span<T, Extent>` | `<span>`（**C++20**） | 连续内存非拥有视图（统一接 `vector`/`array`/C 数组），宜按值传参；动态 `Extent`（默认 `dynamic_extent`）常见 16B，静态定长 `span<T, N>` 常见 **8B**（省掉长度字段） | `.subspan(offset, count)` 切子区间、`.first(n)` / `.last(n)` 取首尾、`.size()` 返回**元素数**、`.size_bytes()` 返回**总字节数**、`.data()` 首指针；**权限区分**：`span<const int>` 元素只读，`const span<int>` 仅视图自身不可重绑；**切片前提**：`offset <= size() && count <= size() - offset`（防相加回绕） |
| `std::as_bytes(s)` | `<span>`（**C++20**） | 将 `std::span<T>` 零拷贝转换为只读 `std::span<const std::byte>` | 同族：`std::as_writable_bytes`（仅当 `T` 非 `const`）；小端序/对齐因平台而异，不可直接当跨机协议 |
| `std::byte` / `std::to_integer<unsigned>(b)` | `<cstddef>`（C++17） | 类型安全的原始字节类型（禁做算术运算）；`to_integer<T>` 显式转为整数再打印 | 不可直接 `std::cout << byte_view[0]`，必须经 `std::to_integer` 转换 |
| `std::array<T, N>` / `std::vector<T>` | `<array>`(C++11) / `<vector>`(C++98) | 两种常用连续拥有型容器；可隐式转换为匹配的 `std::span` | `std::list`（非连续）与 `std::vector<bool>`（位压缩代理）**不能**构造 `std::span` |
| `std::hex` / `std::dec` | `<iostream>`（C++98） | 流进制操纵器：切换十六进制 / 切回十进制 | **粘性操纵器**！打印完 `std::hex` 务必补 `std::dec` 恢复，避免污染后续数字输出 |
| `std::uint8_t` / `assert` | `<cstdint>`(C++11) / `<cassert>`(C++98) | 8 位无符号整数（打印数字须转 `unsigned`） / 运行期断言 | 严禁返回指向局部数组/局部 `vector` 的 `std::span` |

### 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑与说明 |
| --- | --- | --- |
| `g++ -std=c++20 -Wall -Wextra -Wpedantic` | 必须开启 C++20 才提供 `<span>` 头文件与 `std::span` | 需 GCC 10+ / Clang 10+ / MSVC 19.26+ |
| `-fsanitize=address,undefined` | 实验 1 启用 ASan + UBSan 监控越界切片与未定义行为 | C++20 `span::subspan`/`operator[]` 越界是未定义行为（不保证抛异常） |
| `mkdir -p` / `cd` / `-o` / `./` | 递归建目录 / 切目录 / 指定输出名 / 运行当前目录程序 | 若取消 `bad_ip` 注释，定长 `span<const uint8_t, 4>` 会在编译期拦截长度 3 的数组 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <array>
#include <cassert>
#include <span>
#include <vector>
long long sum(std::span<const int> xs) {
    long long total = 0;
    for (int n : xs)
        total += n; // 本课输入规模小，合计在范围内。
    return total;
}
int main() {
    // 三个元素产生三个视图实验，分别覆盖完整区间、后缀和空区间。
    std::array<int, 3> a{101, 102, 103};
    std::vector<int> v{102, 103};
    std::span<const int> s = a;
    assert(sum(s) == 306 && sum(s.subspan(1, 2)) == sum(v));
    assert(sum(s.first(0)) == 0);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 为什么不能给链表同样的接口

算法要通过起点和偏移到达每个元素，要求这批对象物理连续。链表节点的下一项由链接关系确定，不能用首地址加一推出。想支持链表可改用迭代器或范围算法。还要注意 vector<bool> 的特殊表示不能简单当作连续 bool 数组。接口要求越强，调用者需要满足的条件越多。

### subspan 的边界由谁检查

在本课采用的 C++20 中，operator[] 和切片操作要求调用者满足范围前提。处理外部 offset 和 count 时先判 offset 不超过 size，再判 count 不超过 size-offset，避免先把两个无符号大数相加。不要指望所有构建都会抛出异常。

### 传一段内存至少要回答三个问题

| 接口 | 数量来源 | 可写性 |
| --- | --- | --- |
| span<int> | 运行时元素个数 | 可经视图修改 |
| span<const int> | 运行时元素个数 | 不可经视图修改 |
| span<int,3> | 类型记录长度 | 仍可写，不会获得所有权 |
| as_bytes 的结果 | size_bytes 对应的字节数 | 只读对象表示，不能直接当成可移植协议 |

## 用同一条规则解释更多情况

先尝试回答“可否把局部数组的 span 作为返回值？” 再挑下面的实验验证。

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P120 OpenCV像素所有权](<../08_第三方库实训/P120_OpenCV像素所有权.md#P120>)　对图像切片分别观察行步长和连续性。验证原图改变后视图与深拷贝的数据差别。 完成主线后按项目需要选做。
- [P122 TensorFlow张量布局](<../08_第三方库实训/P122_TensorFlow张量布局.md#P122>)　对照一维连续区间和多维张量。先推导维度乘积与索引，再查存储是否连续。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　可否把局部数组的 span 作为返回值？

> [!tip]- 回答与理由
> 局部数组结束寿命后描述它的视图没有可访问的目标。若函数从调用方提供的长寿命存储中切片，返回视图才可能成立。文档还需要说明拥有者改动或扩容后旧视图是否仍有效。

**独立练习**　写一个接受 offset 和 count 的区间求和接口。拒绝超出末尾的请求，接受从末尾开始且长度为零的空切片。让 vector 与 array 走同一条算法路径。。

> [!success]- 验收与解法
> 对长度三分别测试 (0,3)、(1,2)、(3,0)、(3,1)、(4,0)。前三个请求合法，后两个不合法。错误状态不要与合法空区间的零混淆，可以先返回成功标志，再经引用写出合计。

**下一步**　[CPP-14 读取文件、区分流状态并生成报告](<CPP-14_文件流状态位与C++20_std_format.md>)。下一课要解决的问题是如何对每条记录只处理一次，显示格式不改变原始数值。

## 第二遍精读与对照实验

建议读完[CPP-30 让类型和长度成为编译期参数](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-30_类模板特化偏特化与非类型模板参数.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面将核心知识点拆成 **3 个独立的小实验**，逐步验证容器统一接口、8B 静态定长检查和字节透视。

### 3.0 准备实验工作目录

**步骤 1**：创建本课实验目录。

```bash
mkdir -p ~/cs-lab/cpp-13
```

- `-p`：若父目录不存在则自动递归创建，目录已存在时不报错。

**步骤 2**：进入实验目录。

```bash
cd ~/cs-lab/cpp-13
```

- `cd`：切换当前工作目录至 `~/cs-lab/cpp-13`。

---

### 3.1 实验 1：统一接收三种容器与 `subspan` 原地修改

新建 `exp1_unified_span.cpp`，验证非模板函数同时接收 `vector`、`array`、C 数组，并通过可写视图原地改写部分切片。

```cpp
// exp1_unified_span.cpp — 统一接收连续容器，并原地修改子区间
#include <array>
#include <iostream>
#include <span>
#include <vector>

// 只读视图：按值传递 std::span<const int>，内部无法修改元素
int sum_view(std::span<const int> nums) {
    int total = 0;
    for (int v : nums) {
        total += v;
    }
    return total;
}

// 可写视图：允许通过引用原地放大元素，但不能增删容器大小
void scale_in_place(std::span<int> nums, int factor) {
    for (int& v : nums) {
        v *= factor;
    }
}

int main() {
    std::vector<int> vec{1, 2, 3, 4, 5};
    std::array<int, 3> arr{10, 20, 30};
    int c_arr[]{100, 200};

    std::cout << "sum(vec)   = " << sum_view(vec) << '\n';
    std::cout << "sum(arr)   = " << sum_view(arr) << '\n';
    std::cout << "sum(c_arr) = " << sum_view(c_arr) << '\n';

    // 从 vec 下标 1 起切出 3 个元素 {2, 3, 4}，零拷贝原地乘以 10
    scale_in_place(std::span{vec}.subspan(1, 3), 10);

    std::cout << "vec after subspan(1,3)*10: ";
    for (int v : vec) {
        std::cout << v << ' ';
    }
    std::cout << '\n';
    return 0;
}
```

**步骤 1**：编译实验 1。

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic -fsanitize=address,undefined exp1_unified_span.cpp -o exp1_unified_span
```

- `-std=c++20`：启用 C++20，提供 `<span >` 头文件与 `std::span`。
- `-Wall -Wextra -Wpedantic`：开启严格告警检查。
- `-fsanitize=address,undefined`：运行时监控越界与未定义行为。
- `-o exp1_unified_span`：指定输出可执行文件名。

**步骤 2**：运行实验 1。

```bash
./exp1_unified_span
```

预期输出与字段解读：

```text
sum(vec)   = 15
sum(arr)   = 60
sum(c_arr) = 300
vec after subspan(1,3)*10: 1 20 30 40 5 
```

- 前三行证明非模板函数 `sum_view` 无需任何拷贝或重载，直接接收了堆动态数组、栈定长数组与原生 C 数组。
- 第 4 行证明 `subspan(1, 3)` 直接映射到原 `vec` 的第 1、2、3 号位置，放大操作直接反映在 `vec` 本身。

---

### 3.2 实验 2：静态定长 `span<T, N>` 的 8 字节优化与编译期拦截

新建 `exp2_static_extent.cpp`，对比动态 `span` 与静态定长 `span` 的字节体积，并演示定长约束。

```cpp
// exp2_static_extent.cpp — 对比 16B 动态 span 与 8B 静态定长 span
#include <array>
#include <cstdint>
#include <iostream>
#include <span>

// 第二个模板参数为 4：长度在编译期固定，sizeof 仅 8 字节
void inspect_ipv4(std::span<const std::uint8_t, 4> ip) {
    std::cout << "sizeof(static span<u8,4>) = " << sizeof(ip) << " B\n";
    std::cout << "sizeof(dynamic span<u8>)  = " << sizeof(std::span<const std::uint8_t>) << " B\n";
    std::cout << "IPv4 = "
              << static_cast<unsigned>(ip[0]) << '.'
              << static_cast<unsigned>(ip[1]) << '.'
              << static_cast<unsigned>(ip[2]) << '.'
              << static_cast<unsigned>(ip[3]) << '\n';
}

int main() {
    std::array<std::uint8_t, 4> localhost{127, 0, 0, 1};
    inspect_ipv4(localhost);

    // 取消下面两行注释再编译，编译器会在编译期直接拒绝长度 != 4 的数组！
    // std::array<std::uint8_t, 3> bad_ip{127, 0, 1};
    // inspect_ipv4(bad_ip);
    return 0;
}
```

**步骤 1**：编译实验 2。

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_static_extent.cpp -o exp2_static_extent
```

- 仅开启 C++20 与告警检查，检查静态模板参数类型推导是否正常。

**步骤 2**：运行实验 2。

```bash
./exp2_static_extent
```

预期输出与字段解读：

```text
sizeof(static span<u8,4>) = 8 B
sizeof(dynamic span<u8>)  = 16 B
IPv4 = 127.0.0.1
```

- `8 B` vs `16 B`：因为 `4` 已经成了类型信息的一部分，静态 `span` 不再存储 `size_` 成员，体积减半。
- 如果取消注释 `bad_ip` 那两行，编译阶段会直接报 `no matching function for call`，不会把错误带到线上。

---

### 3.3 实验 3：`std::as_bytes` 零拷贝字节透视

新建 `exp3_as_bytes.cpp`，演示如何把一段 `int` 数组零拷贝透视为只读 `std::byte` 字节流。

```cpp
// exp3_as_bytes.cpp — 使用 std::as_bytes 按字节透视连续整数数组
#include <array>
#include <cstddef>  // 提供 std::byte 与 std::to_integer
#include <iostream>
#include <span>

int main() {
    std::array<int, 3> nums{10, 20, 30};
    std::span<const int> int_view{nums};

    // 将 3 个 int（每个 4B）零拷贝转换为 12 个 const std::byte 的视图
    std::span<const std::byte> byte_view = std::as_bytes(int_view);

    std::cout << "element count = " << int_view.size() << '\n';
    std::cout << "byte count    = " << int_view.size_bytes() << '\n';
    std::cout << "as_bytes size = " << byte_view.size() << '\n';
    std::cout << "first byte    = 0x" << std::hex
              << std::to_integer<unsigned>(byte_view[0]) << std::dec << '\n';
    return 0;
}
```

**步骤 1**：编译实验 3。

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp3_as_bytes.cpp -o exp3_as_bytes
```

**步骤 2**：运行实验 3。

```bash
./exp3_as_bytes
```

预期输出与字段解读（常见 x86-64 小端序机器）：

```text
element count = 3
byte count    = 12
as_bytes size = 12
first byte    = 0xa
```

- `size()` 返回的是元素个数 `3`，而 `size_bytes()` 才返回总字节数 `12`（`3 * sizeof(int)`）。
- `first byte = 0xa`：十进制 `10` 的十六进制低字节是 `0x0a`，在小端序机器上存放在首字节位置。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能一眼分清 `std::span<const T>` 与 `const std::span<T>` 的权限区别，并解释 `std::span<T, N>` 如何把长度编码进类型并实测本机大小。
- [ ] 已分别编译运行 `exp1_unified_span.cpp`、`exp2_static_extent.cpp`、`exp3_as_bytes.cpp`，验证容器统一接收、编译期长度检查与 `size_bytes()` 字节透视。
- [ ] 在新写的连续区间接口中，用 `std::span<const T>` / `std::span<T>` 替换传统的 `(T*, size_t)` 双参数写法。

## 规则依据

[C++20 工作草案 N4861 · views.span](https://github.com/cplusplus/draft/blob/n4861/source/containers.tex#L10627)　核对要点为连续对象的非拥有视图与静态动态长度。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-12_string_view零拷贝切片与悬垂铁律]]
- **下一课**　[[CPP-14_文件流状态位与C++20_std_format]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

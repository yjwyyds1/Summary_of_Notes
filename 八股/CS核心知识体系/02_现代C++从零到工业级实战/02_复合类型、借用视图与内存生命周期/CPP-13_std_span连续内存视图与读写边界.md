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
  - "[[CPP-12_string_view零拷贝切片与悬垂铁律]]"
status: todo
estimated_minutes: 40
tags:
  - cpp20
  - std-span
  - zero-copy
  - bounds-safety
---

# CPP-13：std::span 连续内存视图与读写边界

> [!abstract] 🧭 本课定位
> 学完本课，你能用 C++20 `std::span` 彻底淘汰容易传错长度的 `(T* ptr, size_t len)` 二元组，用同一份函数接口安全接收所有连续内存容器。
> - **上一课**：[[CPP-12_string_view零拷贝切片与悬垂铁律]] ｜ **下一课**：[[CPP-14_文件流状态位与C++20_std_format]]
> - **跨学科联动**：[[CPP-08_std_array定长数组与C数组退化陷阱]] · [[CPP-11_四大存储期与vector扩容引用失效]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 老式数组接口的两大痛点

在 `std::span` 出现前，给函数传递一段连续数据（例如数组、缓冲区、采样序列），C++ 开发者常卡在两个糟糕的选择之间：

1. **传裸指针二元组 `(int* ptr, std::size_t count)`**：指针与长度是分离的两个参数，极易把 `sizeof(arr)`（字节数）误当成元素个数传入，引发 4 倍或 8 倍越界读取。
2. **写死 `const std::vector<int>&`**：这样虽然带了长度，但调用方手里如果是栈上的 `std::array<int, 8>` 或原生 C 数组 `int buf[64]`，就根本传不进去，只能被迫在堆上拷贝一份 `vector`。

### 1.2 核心直觉：把“指针和长度”强绑定的可读写切片视图

**`std::span` 就是把裸指针与元素个数打包在一起的轻量取景框——相当于面向任意连续内存的广义 `string_view`。**

- **不拥有内存**：它不申请、不释放内存，也不负责底层容器扩容；它只是一个借用视图。
- **按权限控制只读或可写**：`std::span<const T>` 只允许读取，而 `std::span<T>` 允许函数内部**原地修改底层元素值**（但依然不能增删元素个数）。

> [!summary] ⚡ 核心结论
> 1. **一统连续容器**：形参按值写 `std::span<const T>`，零拷贝兼容 `std::vector`、`std::array`、原生 C 数组和 `(ptr, len)`。
> 2. **只读别写反 `const`**：元素只读必须写 **`std::span<const T>`**；写成 `const std::span<T>` 只锁死视图本身，内部元素依然可被篡改！
> 3. **定长压缩至 8 字节**：动态 `std::span<T>` 占 16 字节；静态定长 `std::span<T, N>` 把 `N` 编入类型，体积砍半到 **8 字节**并在编译期检验长度。
> 4. **连续性与寿命铁律**：仅支持物理连续内存（不含 `deque`、`list`、`vector<bool>`），且底层 `vector` 扩容后旧 `span` 立刻悬垂。

---

## 二、核心原理分步讲透

### 2.1 一统连续容器的机理与约束边界

为什么 `std::span` 一个非模板函数能同时吃下四种完全不同的数据源？

```mermaid
flowchart LR
    V["std::vector (堆连续内存)"] --> S["统一形参: std::span (按值传入)"]
    A["std::array (栈定长数组)"] --> S
    C["原生 C 数组 int arr[N]"] --> S
    P["原始区间 (ptr, len)"] --> S
    S -->|"subspan(1, 2)"| SUB["零拷贝子视图 (O(1), 0 堆分配)"]
    S -->|"std::as_bytes(view)"| BYTES["只读字节视图 (std::byte)"]
```

- **构造发生什么**：只要实参满足 C++20 `std::ranges::contiguous_range`（元素在内存中紧密挨着排布），`std::span` 的构造函数就会通过 `std::data(c)` 与 `std::size(c)` 自动提取出**首地址指针**和**元素个数**。
- **为什么 `std::deque` 和 `std::vector<bool>` 不行**：`std::deque` 底层是由多段不连续的固定块拼成的；`std::vector<bool>` 则把 8 个布尔值压缩到 1 个字节的比特位里，根本无法取出合法的 `bool*` 连续指针，因此编译器会直接拒绝构造 `std::span`。

### 2.2 动态长度（16B）vs 静态长度（8B）内存布局

`std::span<T, Extent>` 的第二个模板参数默认值是 `std::dynamic_extent`（一个极大哨兵值）：

```mermaid
flowchart TD
    subgraph VIEWS["两种 std::span 视图对象的内存布局对比 (64 位平台)"]
        DYN["动态范围 span (16B): ptr_ = &d[1] (8B) + size_ = 3 (8B)"]
        STA["静态定长 span (8B, Extent = 3): 仅存 ptr_ = &d[1] (8B), 省去 size_"]
    end

    subgraph MEM["底层连续内存 d[0..5] (每个 int 占 4B, 共 24B)"]
        direction LR
        D0["d[0] = 10"] --- D1["d[1] = 20"] --- D2["d[2] = 30"] --- D3["d[3] = 40"] --- D4["d[4] = 50"] --- D5["d[5] = 60"]
    end

    DYN -->|"运行期读取成员 size_ = 3 框定 d[1..3]"| D1
    STA -->|"编译期由类型常量 Extent = 3 框定 d[1..3]"| D1
```

| 视图类型 | 偏移 `+0x00 ~ +0x07` (8B) | 偏移 `+0x08 ~ +0x0F` (8B) | `sizeof` 总大小 | 长度确定时机 |
| :--- | :--- | :--- | :--- | :--- |
| `std::span<int>` (`dynamic_extent`) | `ptr_ = &d[1]` | `size_ = 3` | **16 B** | 运行期读取 `size_` 成员 |
| `std::span<int, 3>` (静态 `Extent = 3`) | `ptr_ = &d[1]` | *无（零字节开销）* | **8 B** | 编译期写死于类型，`size()` 返回常量 `3` |

1. **动态范围 `std::span<T>`**：运行期才知道长度，内部必须同时保存 `T* ptr_` 和 `std::size_t size_`，在 64 位下占 **16 字节**。
2. **静态范围 `std::span<T, N>`**：长度 `N` 在编译期已经写死在类型里，成员函数 `size()` 直接返回常量 `N`，不需要成员字段存长度，体积瞬间缩小一半至 **8 字节**。
3. **编译期防呆**：当函数要求 `std::span<const std::uint8_t, 4>`（例如 IPv4 地址）时，如果传入 `std::array<std::uint8_t, 3>`，连编译都过不去，彻底把长度错配消灭在运行之前。

### 2.3 最易混淆的权限边界与切片 API 速查表

在 C++ 中，`std::span<T>` 本质上是一个“带长度的指针”，所以它的 `const` 修饰规则和普通指针完全同构：

- `const std::span<int>` $\leftrightarrow$ `int* const`：**视图变量本身不能改指向**，但它指向的元素 `s[0] = 99` **依然可以随便改**！
- `std::span<const int>` $\leftrightarrow$ `const int*`：**底层元素只读**，试图写 `s[0] = 99` 编译报错！此外，C++ 规则还禁止可写 `std::span<int>` 绑定到临时右值容器，只读 `std::span<const int>` 则允许。

| 视图类型 / API | 元素可写性 | 典型大小 (64 位) | 核心作用与安全前提 |
| :--- | :--- | :--- | :--- |
| `std::span<const T>` | **只读** | 16 B | 统计、校验、只读序列化函数首选形参 |
| `std::span<T>` | **可原地改值** | 16 B | 排序、缩放、清零等原地修改接口 |
| `std::span<const T, N>` | 只读（定长 `N`） | **8 B** | IPv4（4B）/ UUID（16B）等固定协议头 |
| `s.first(n)` / `s.last(n)` | 随原 `span` | 16 B | $O(1)$ 取前/后 `n` 个元素（调用前确保 `n <= s.size()`） |
| `s.subspan(off, cnt)` | 随原 `span` | 16 B | $O(1)$ 切子区间（调用前确保 `off + cnt <= s.size()`） |
| `std::as_bytes(s)` | 只读 `std::byte` | 16 B | 零拷贝透视底层原始字节（长度看 `.size_bytes()`） |

> [!note]- 🔎 进阶拓展：`.at()` 缺失与网络字节流安全反序列化
> - **C++20/23 没有带越界异常检查的 `.at()`**：`std::span::at()` 直到 **C++26**（P2821R5）才正式加入标准。在 C++20/23 下，执行 `s[i]` 或 `subspan` 前必须手写边界判断 `if (i < s.size())`，或在 GCC 调试时开启 `-D_GLIBCXX_ASSERTIONS` 让断言自动拦截越界。
> - **网络包反序列化防 UB**：从套接字收到 `std::span<const std::byte>` 后，千万不要用 `reinterpret_cast<const PacketHeader*>(bytes.data())` 强转指针（极易触发内存未对齐与严格别名规则 UB）；正确做法是先校验 `bytes.size() >= sizeof(PacketHeader)`，再用 `std::memcpy(&hdr, bytes.data(), sizeof(hdr))` 或 C++20 `std::bit_cast` 拷贝成值对象。

---

## 三、动手实践：分步拆解与可运行实验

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

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：把 `const std::span<int>` 误当成“元素只读”

```cpp
// ❌ 错误写法：const 修饰的是 span 视图本身，不是里面的 int 元素！
void read_only(const std::span<int>& data) {
    data[0] = 999; // 竟然编译通过，悄悄篡改了调用方原数组！
}

// ✅ 正确写法：const 必须放进尖括号里面，并且按值传参
void read_only(std::span<const int> data) {
    // data[0] = 999; // 编译期直接报错拦截
}
```

- **根因**：`const std::span<int>` 等价于 `int* const`（只锁死指针不改指向），唯有 `std::span<const int>` 才对应 `const int*`（锁死内容只读）。

### 4.2 踩坑 2：手动传 `sizeof(arr)` 字节数替代元素个数

```cpp
// ❌ 错误写法：int arr[10] 的 sizeof 是 40 字节，导致越界读取 4 倍内存！
int arr[10]{};
sum_view(std::span{arr, sizeof(arr)});

// ✅ 正确写法：直接从容器或原生数组构造，让 CTAD 自动算出元素个数 10
sum_view(std::span{arr});
```

- **根因**：`std::span` 的长度参数永远是**元素个数**而非字节数；对静态数组直接写 `std::span{arr}` 由类模板参数推导（CTAD）自动算准元素个数，绝不人工硬算。

### 4.3 踩坑 3：跨越 `vector` 扩容保存 `std::span`

```cpp
// ❌ 错误写法：push_back 触发扩容后，view 指向已释放的旧堆空间
std::vector<int> v{1, 2, 3};
std::span<int> view{v};
v.push_back(4);
std::cout << view[0] << '\n'; // 悬垂 UB！

// ✅ 正确写法：只作短生命周期函数形参，或扩容后重新 view = v;
```

- **根因**：`std::span` 内部存的是一根裸指针，底层 `vector` 一旦重新分配内存搬迁，旧指针立即失效。

---

## 五、自测与面试追问

1. `std::span<T>` 和 `std::span<T, N>` 在内存体积与编译期检查上有什么本质差异？
2. 为什么不能对 `std::deque<int>` 或 `std::vector<bool>` 构造 `std::span`？
3. `std::span<const char>` 和 `std::string_view` 内部都存指针和长度，实际开发中分别用于什么场景？

> [!tip]- 💡 点击查看解析
> 1. **16B vs 8B + 编译期防错**：动态 `std::span<T>` 必须存 `{指针, 长度}` 占 16 字节；静态 `std::span<T, N>` 把长度 `N` 编进类型里，只需存 1 根指针占 8 字节，且会在编译期直接拒绝长度不等于 `N` 的定长数组。
> 2. **不满足连续内存约束**：`std::span` 要求元素在物理内存上严格挨着排布（满足 `std::ranges::contiguous_range`）。`std::deque` 是分段存储的多块内存，`std::vector<bool>` 是按比特位压缩存储的代理类型，二者都无法提供连续的 `T*` 指针。
> 3. **文本 vs 数值与二进制**：处理人类可读文本优先用 `std::string_view`，因为它自带 `find`、`starts_with`、字典序比较和直接输出能力；处理数值数组或网络/磁盘二进制字节流时，选用 `std::span<const T>` 或 `std::span<const std::byte>`。

---

## 六、本课通关打卡

- [ ] 能一眼分清 `std::span<const T>` 与 `const std::span<T>` 的权限区别，并解释 `std::span<T, N>` 为什么只占 8 字节。
- [ ] 已分别编译运行 `exp1_unified_span.cpp`、`exp2_static_extent.cpp`、`exp3_as_bytes.cpp`，验证容器统一接收、编译期长度检查与 `size_bytes()` 字节透视。
- [ ] 在新写的连续区间接口中，用 `std::span<const T>` / `std::span<T>` 替换传统的 `(T*, size_t)` 双参数写法。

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
  - "[[CPP-06_函数传参值与引用及悬空引用灾难]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - vector
  - string
  - unsigned-underflow
---

# CPP-07：std::string 与 std::vector 实操及无符号 size 下溢

> [!abstract] 🧭 本课定位
> 学完本课，你能从底层内存布局吃透 `std::vector` 与 `std::string` 的扩容和短串优化机制，彻底消灭无符号 `size()` 减法下溢崩盘，并清晰分清 `reserve`、`resize` 与 `clear` 的边界。
> - **上一课**：[[CPP-06_函数传参值与引用及悬空引用灾难]] ｜ **下一课**：[[CPP-08_std_array定长数组与C数组退化陷阱]]
> - **跨学科联动**：[[CPP-11_四大存储期与vector扩容引用失效]] · [[CPP-12_string_view零拷贝切片与悬垂铁律]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在 C 语言或早期手写裸指针的时代，管理变长数组和字符串需要自己 `malloc`/`realloc`/`free`：算错 1 个字节就堆溢出，漏掉一次 `free` 就内存泄漏，写链表则让 CPU 缓存命中率雪崩。

`std::vector` 和 `std::string` 把这些脏活累活封装成了一套**自带自动扩建与析构管家的连续内存容器**：对象离开作用域自动归还堆内存，空间不够时自动倍增搬迁。

但享受便利的同时，C++ 标准留下了一个历史大坑：**`.size()` 返回的是无符号整数 `std::size_t`**。一旦容器为空还敢直接算 `v.size() - 1`，`0 - 1` 会瞬间回绕成 $2^{64}-1$（1844 京），直接导致循环死锁或踩穿内存！

> [!summary] ⚡ 核心结论
> - **默认首选容器**：90% 的动态序列优先用 `std::vector<T>`，文本处理用 `std::string`，彻底淘汰裸 `new[]/delete[]`。
> - **绝不对空容器算 `size() - 1`**：统一改用 C++20 有符号接口 `std::ssize(v)`，或把边界条件改写为无减法的 `i + 1 < v.size()`。
> - **分清 `reserve` 与 `resize`**：`reserve(n)` 只扩容量不造对象（`size()` 不变，不可下标写入）；`resize(n)` 会真正构造元素并推进 `size()`。
> - **远离 `std::vector<bool>`**：它是按位压缩的代理特化容器，无法取 `bool*` 地址且并发写相邻位会数据竞争；需要布尔数组请改用 `std::vector<std::uint8_t>`。

---

## 二、核心原理分步讲透

### 2.1 `std::vector` 三指针布局与 `reserve` / `resize` / `clear`

在 64 位系统下，一个 `std::vector<int>` 栈上固定只占 **24 字节**（3 根 8 字节指针），真正的数据全部存放在堆上连续的一块内存中：

```mermaid
flowchart TD
    subgraph STACK["栈上控制头 (固定 24 字节)"]
        direction LR
        P_START["_start (8B, 偏移 +0x00)"] --- P_FIN["_finish (8B, 偏移 +0x08)"] --- P_END["_end_of_storage (8B, 偏移 +0x10)"]
    end

    subgraph HEAP["堆内存连续缓冲区 (capacity = 6)"]
        direction LR
        subgraph VALID["已构造有效元素区 (size = 3)"]
            direction LR
            H0["[0]: 10"] --- H1["[1]: 20"] --- H2["[2]: 30"]
        end
        subgraph RAW["未初始化预留空间 (剩余容量 = 3)"]
            direction LR
            H3["[3]: 未初始化"] --- H4["[4]: 未初始化"] --- H5["[5]: 未初始化"]
        end
        H2 --- H3
        H_PAST["尾后哨兵边界 (past-the-end)"]
        H5 --- H_PAST
    end

    P_START -->|"指向首元素 [0]"| H0
    P_FIN -->|"指向有效尾后位置 [3]"| H3
    P_END -->|"指向容量末尾边界"| H_PAST
```

| 栈内字节偏移 | 底层指针字段（64 位 ABI） | 位宽 / 字节数 | 指向的堆内存位置 | 对应容量接口公式 |
| :---: | :--- | :---: | :--- | :--- |
| `+0x00 ~ +0x07` | `_start` (`T*`) | 64-bit (8B) | 连续堆块的首个元素 `&data[0]` | `data() == _start` |
| `+0x08 ~ +0x0F` | `_finish` (`T*`) | 64-bit (8B) | 最后一个已构造元素的**下一个位置** `&data[size]` | `size() = _finish - _start` |
| `+0x10 ~ +0x17` | `_end_of_storage` (`T*`) | 64-bit (8B) | 整块已申请堆内存的**末尾尾后边界** `&data[capacity]` | `capacity() = _end_of_storage - _start` |

- **`size()`**：`_finish - _start`，表示当前已经构造好、可以合法读写的元素数量。
- **`capacity()`**：`_end_of_storage - _start`，表示底层堆块在不重新申请内存的前提下最多能装多少个元素。

```mermaid
flowchart LR
    A["空 vector: size=0, cap=0"] -->|"reserve(4)"| B["申请堆空间: size=0, cap=4 (不可写 v[0]!)"]
    B -->|"push_back 4 次"| C["填满空间: size=4, cap=4 (零重新分配)"]
    C -->|"第 5 次 push_back"| D["倍增扩容: 新申请 cap=8 -> 搬迁旧元素 -> 释放旧堆块"]
    A -->|"resize(4)"| E["直接构造 4 个 0: size=4, cap=4 (可立即读写 v[0..3])"]
    D -->|"clear()"| F["仅析构 5 个元素: size=0, cap 仍为 8 (内存未还给 OS)"]
```

理解这张图就能记住一个高频工程习惯：**如果你提前知道大概要装 1000 个元素，先 `reserve(1000)` 再 `push_back`**，就能把原本需要约 10 次的倍增搬迁直接压缩成 1 次堆分配。

### 2.2 为什么无符号 `size()` 减法会引发致命下溢？

因为历史兼容性，C++ 标准库所有容器的 `.size()` 都返回无符号类型 `std::size_t`（64 位下为 `unsigned long`）。无符号整数没有负号位，减法发生借位时会按模 $2^{64}$ 回绕：

1. **空容器减 1**：当 `v.size() == 0` 时，`v.size() - 1` 的结果不是 `-1`，而是 **`18446744073709551615`**（即 `0xFFFFFFFFFFFFFFFF`）。
2. **倒序循环死循环**：写 `for (std::size_t i = v.size() - 1; i >= 0; --i)` 时，由于无符号数**永远大于等于 0**，当 `i` 减到 `0` 后再 `--i` 又会回绕回 `18446744073709551615`，条件 `i >= 0` 永远成立，程序越界踩死内存！
3. **C++20 终极解法**：使用 `std::ssize(v)`，它返回有符号类型 `std::ptrdiff_t`（64 位下为 `long`），空容器时 `std::ssize(v) - 1` 稳稳算出 `-1`，循环条件自然失效退出。

### 2.3 `std::string` 的短串优化（SSO）与常用接口对比

为了避免大量短字符串（如 `"ok"`、`"id_12"`）频繁调用昂贵的堆分配 `malloc`，主流标准库都在 `std::string` 内部塞入了**短串优化（Small String Optimization，SSO）**：

- **短串走栈内联（零堆分配）**：`std::string` 对象自身大约占 32 字节；当字符串长度不超过阈值（GCC libstdc++ 与 MSVC 通常为 **15 字节**，Clang libc++ 为 **22 字节**）时，字符直接写进对象自己的栈内存复用区，压根不向操作系统要堆内存。
- **长串自动转堆**：一旦长度超过阈值，`std::string` 才退化为“堆指针 + 长度 + 容量”模式，把字符搬进堆里。

| 写法 / 接口 | 真实语义 | 常见误区 / 安全建议 |
| :--- | :--- | :--- |
| `std::vector<int> v(5, 1)` | 构造 **5 个值为 1** 的元素 | 圆括号调用 `(count, value)` 构造函数 |
| `std::vector<int> v{5, 1}` | 构造 **2 个元素**：`{5, 1}` | 花括号优先匹配 `std::initializer_list` |
| `v[i]` vs `v.at(i)` | `[]` 无边界检查（越界 UB）；`.at()` 检查越界抛异常 | 外部不可信下标（用户输入/网络包）用 `.at()` |
| `v.clear()` | 析构所有元素，`size()` 归 0 | **`capacity()` 保持不变**；释放内存需调 `shrink_to_fit()` |
| `std::ssize(v)` | C++20 返回有符号 `std::ptrdiff_t` | 替代 `static_cast<ptrdiff_t>(v.size())` 防下溢 |

> [!note]- 🔎 进阶拓展：倍增扩容的摊还 $O(1)$ 数学直觉与 `emplace_back` 隐患
> - **为什么扩容必须按 $2\times$（GCC）或 $1.5\times$（MSVC）倍增**：如果每次不够只加 1 个格子，连续插入 $N$ 个元素会触发 $1 + 2 + \dots + N \approx N^2 / 2$ 次搬迁，退化为 $O(N^2)$。而按 $2\times$ 倍增扩容时，插入 $N$ 个元素的总搬迁次数不超过 $N/2 + N/4 + \dots < N$，平摊到每次插入的搬迁成本严格小于 1 次，这就是**摊还 $O(1)$**。
> - **SSO 移动后的指针失效**：短串内部的数据指针指向对象自身的栈地址；对短串执行 `std::move` 时，必须把字符逐字节拷到新对象的栈缓冲区里，因此任何借用原短串的 `std::string_view` 在移动后都会失效。
> - **`push_back` vs `emplace_back`**：`emplace_back(args...)` 能调用标有 `explicit` 的单参构造函数（例如给 `std::vector<std::vector<int>>` 传 `emplace_back(1000)` 会静默造出一个含 1000 个 0 的内层 vector，而 `push_back(1000)` 会被编译器拦下）。传入现成对象或内置类型时用 `push_back` 更安全，仅在传入多参数原地构造复杂对象时使用 `emplace_back`。

---

## 三、动手实践：分步拆解与可运行实验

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

    // 2) reserve(4) 只划容量不造元素；第 5 次 push_back 触发倍增扩容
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

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：无符号 `std::size_t` 倒序遍历导致死循环

```cpp
// ❌ 错误写法：空容器时 v.size() - 1 直接下溢；非空时 i=0 后 --i 回绕成极大正数死循环！
for (std::size_t i = v.size() - 1; i >= 0; --i) {
    std::cout << v[i] << '\n';
}

// ✅ 正确写法：使用 C++20 std::ssize(v) 配合有符号 std::ptrdiff_t
for (std::ptrdiff_t i = std::ssize(v) - 1; i >= 0; --i) {
    std::cout << v[static_cast<std::size_t>(i)] << '\n';
}
```

- **排雷说明**：只要循环变量是无符号类型，永远不要写 `i >= 0` 或在减法前不做空检查。也可以用反向迭代器 `for (auto it = v.rbegin(); it != v.rend(); ++it)` 完全避开下标算术。

### 4.2 踩坑 2：调用 `reserve(n)` 后直接用 `v[i]` 写入元素

```cpp
// ❌ 错误写法：reserve 只划出了未初始化的堆空间，size() 仍为 0，v[0] 是越界 UB！
std::vector<int> out;
out.reserve(10);
out[0] = 42;

// ✅ 正确写法：用 push_back 推进 size()，或者先 resize(10) 再按索引赋值
std::vector<int> out;
out.reserve(10);
out.push_back(42);
```

- **排雷说明**：`reserve` 改变的是 `capacity()`，而下标 `[]` 的合法区间是 `[0, size())`。在向 `out` 构造对象之前，`out` 的逻辑长度依然是 `0`。

### 4.3 踩坑 3：写 `if (s.find("xyz") < 0)` 判断子串不存在

```cpp
// ❌ 错误写法：find() 返回无符号 std::size_t，找不到时返回 std::string::npos (极大正数)，绝不可能 < 0！
if (s.find("xyz") < 0) {
    std::cout << "Not found\n";
}

// ✅ 正确写法：显式与 std::string::npos 比较（C++23 起可用 s.contains("xyz")）
if (s.find("xyz") == std::string::npos) {
    std::cout << "Not found\n";
}
```

- **排雷说明**：`std::string::npos` 的定义是 `static_cast<std::size_t>(-1)`，它是一个巨大的无符号正整数，写 `< 0` 编译器在 `-Wextra` 下也会发出“无符号数与 0 比较恒为假”的警告。

---

## 五、自测与面试追问

1. `std::vector` 调用 `clear()` 后，`size()` 和 `capacity()` 分别怎么变化？如果确认不再使用这块大内存，如何真正归还？
2. `std::string::find("xyz")` 找不到子串时返回什么？为什么写成 `if (s.find("xyz") < 0)` 会让“未找到”分支永远进不去？
3. 为什么 `std::vector<bool>` 在现代 C++ 中被称为设计失误，高并发或取指针场景下该用什么替代？

> [!tip]- 💡 点击查看解析
> 1. **`clear()` 只析构元素、不归还堆块**：`clear()` 会依次调用所有已存元素的析构函数并将 `size()` 重置为 `0`，但 **`capacity()` 保持原样**，以便后续重新 `push_back` 时直接复用内存。若确实需要缩容释放内存，可以调用 `v.shrink_to_fit()`（非强制但主流实现会重分配更小块），或写 `std::vector<T>{}.swap(v)` 强制交换置空。
> 2. **`npos` 无符号极值陷阱**：`find()` 的返回类型是无符号 `std::size_t`，找不到时返回 `std::string::npos`（即 `size_t(-1)`，64 位下为 `18446744073709551615`）。无符号数绝不可能 `< 0`，因此判断永远为 `false`。必须写 `pos == std::string::npos`。
> 3. **位压缩代理特化陷阱**：`std::vector<bool>` 为了省空间把 8 个布尔值塞进同一个字节里，导致 `v[i]` 无法返回真正的 `bool&` 引用（C++ 无法对单个 bit 取地址），只能返回一个临时代理对象 `std::vector<bool>::reference`，这会破坏泛型模板代码，且多线程同时写 `v[0]` 和 `v[1]` 会因为落入同一个字节而触发数据竞争（Data Race）。工程中一律改用 `std::vector<std::uint8_t>`。

---

## 六、本课通关打卡

- [ ] 彻底戒掉 `v.size() - 1` 与无符号 `size_t` 倒序循环，熟练使用 C++20 `std::ssize()` 或 `i + 1 < v.size()`。
- [ ] 能脱口而出 `vector(5, 1)` vs `vector{5, 1}`、`reserve` vs `resize`、`clear` vs `shrink_to_fit` 的核心区别。
- [ ] 在 `~/cs-lab/cpp-07` 分步跑通 `exp1`、`exp2`、`exp3`，亲手测出本机编译器的 `std::string` SSO 字节上限。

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

# CPP-07：`std::string` 与 `std::vector` 实操及无符号 `size` 下溢

> [!abstract] 本课定位
> - **核心目标**：掌握日常开发、笔试和面试最高频的两个拥有型连续容器 **`std::vector`**（`<vector>`）和 **`std::string`**（`<string>`）的全部核心成员函数、底层容量增长机制与 **SSO（短字符串优化）**，并彻底戒掉**无符号 `size() - 1` 下溢**与 **`reserve` `resize` 混淆**。
> - **先修**：[[CPP-05_分支循环初始化语句与cin_getline坑]] · [[CPP-06_函数传参值与引用及悬空引用灾难]]
> - **上一课**：[[CPP-06_函数传参值与引用及悬空引用灾难]] ｜ **下一课**：[[CPP-08_std_array定长数组与C数组退化陷阱]]

---

## 一、`std::vector` 底层模型与高频成员函数全解

`std::vector<T>`（`#include <vector>`）是一块**在堆上动态申请的严格连续内存**。对象自身只存三个控制指针（通常占 24 字节，指向首元素、当前末尾、已分配容量末尾），真正的数据在堆缓冲区里。

### 1. 构造陷阱：`()` vs `{}`

```cpp
#include <vector> // 提供 std::vector

std::vector<int> a(5, 1);  // 圆括号：5 个元素，值全是 1 -> {1, 1, 1, 1, 1}
std::vector<int> b{5, 1};  // 花括号：命中 initializer_list，仅 2 个元素 -> {5, 1}
```

### 2. 容量与元素数：`size` `empty` `capacity` `reserve` `resize` `clear` `shrink_to_fit`

把“已分配的空座位”和“真正坐了人的元素”分开理解，所有接口一眼通透：

```mermaid
flowchart TD
    A["reserve(4): 划出 4 个空位"] --> B["size=0, capacity=4（此时访问 v[0] 越界 UB）"]
    B --> C["push_back 5 次: 触发倍增扩容搬家"]
    C --> D["size=5, capacity=8（GCC 常用 2 倍；MSVC 常用 1.5 倍）"]
    D --> E["clear(): 析构元素但保留内存"]
    E --> F["size=0, capacity=8（旧指针引用仍已失效）"]
```

- **`size()` / `empty()`**：返回已构造元素个数（无符号 `std::size_t`）/ 是否为空（判空优先写 `empty()`）。
- **`capacity()`**：不重新分配前最多能容纳的元素数。
- **`reserve(n)`**：只申请底层空间（改 `capacity`），**不改变 `size`，不构造元素**。已知大约要追加 `n` 个元素时提前调用，避免反复扩容搬迁。
- **`resize(n)` / `resize(n, val)`**：真正改变 `size`；变大时构造新元素（可指定初值），变小时析构末尾多余元素。
- **`clear()`**：析构全部元素并把 `size()` 归零，**通常不会释放底层 `capacity()`**。
- **`shrink_to_fit()`**（C++11）：**请求**释放多余容量（标准不保证实现一定照办；若真的重分配，旧指针引用失效）。

### 3. 增删与访问高频接口

- **`push_back(val)`**：把已有对象拷贝或移动到末尾；若触发扩容，**所有**旧指针、引用、迭代器全部失效。
- **`emplace_back(args...)`**（C++11 起；**C++17 起返回新元素引用 `T&`**）：把构造实参原地转发到预留内存槽构造对象，省去临时对象创建与移动。例：`names.emplace_back(3, 'A');` 直接构造 `"AAA"`。注意它对 `explicit` 构造也会直接放行。
- **`pop_back()`**：删除末尾元素（不返回值！）。空容器调用是 UB。
- **`front()` / `back()`**：返回首 / 末元素的引用。空容器调用是 UB。
- **`operator[]` vs `at(i)`**：
  - `v[i]`：零额外检查，越界直接 **UB**（热循环确认合法后用）。
  - `v.at(i)`：做边界检查，越界抛出 `#include <stdexcept>` 的 `std::out_of_range` 异常（调试与外部输入用）。
- **`data()`**（C++11）：返回连续存储首地址 `T*`（传给 C API 时必须同时传 `size()`，它**不**额外附带终止符）。

### 4. 为什么 `vector` 按 1.5 倍或 2 倍扩容？

- 每次固定增加常数个位置（如 +10）会导致插入 n 个元素总搬运次数退化为 `O(n²)`。
- 按固定倍数几何扩容（如 GCC libstdc++ 2 倍、MSVC STL 1.5 倍），单次扩容虽然是 `O(n)`，但多次 `push_back` 的**均摊复杂度为 `O(1)`**。
- 1.5 倍比 2 倍在理论上更有利于分配器复用之前释放并合并的旧内存块，峰值内存浪费更小。

```cpp
#include <iostream>  // 提供 std::cout
#include <stdexcept> // 提供 std::out_of_range
#include <string>    // 提供 std::string
#include <vector>    // 提供 std::vector

int main() {
    std::vector<int> buf;
    buf.reserve(4); // 只划容量，size 仍是 0，不能读 buf[0]
    std::cout << "after reserve(4): size=" << buf.size() << " cap=" << buf.capacity() << '\n';

    for (int k{1}; k <= 5; ++k) {
        buf.push_back(k); // 第 5 次追加会触发扩容
    }
    std::cout << "after 5 pushes  : size=" << buf.size() << " cap=" << buf.capacity() << '\n';

    buf.clear(); // 析构元素但保留容量
    std::cout << "after clear     : size=" << buf.size() << " cap=" << buf.capacity() << '\n';

    std::vector<std::string> names;
    auto& created = names.emplace_back(3, 'A'); // C++17 起返回新元素引用，直接原地构造 "AAA"
    std::cout << "emplaced        : " << created << '\n';

    try {
        std::cout << buf.at(0) << '\n'; // clear 后 size 为 0，at(0) 安全抛异常
    } catch (const std::out_of_range& e) {
        std::cout << "caught          : " << e.what() << '\n';
    }
    return 0;
}
```

---

## 二、头号高频坑：无符号 `size()` 下溢与安全遍历

`v.size()` 返回无符号类型 `std::size_t`（`<cstddef>`）。当容器为空时，`v.size() - 1` 不是 `-1`，而是模回绕后的 **`18446744073709551615`**（64 位平台）！

```cpp
#include <cassert>  // 提供 assert
#include <cstddef>  // 提供 std::size_t std::ptrdiff_t
#include <iostream> // 提供 std::cout
#include <iterator> // 提供 C++20 std::ssize
#include <vector>   // 提供 std::vector

// C++17 通用安全倒序查找：从 v.size() 出发，先确认 i > 0 再访问 v[i - 1]
// 找不到时返回 v.size()（因为 0 是合法首下标，不能拿 0 当“未找到”）
std::size_t find_last_over_100(const std::vector<int>& v) {
    for (std::size_t i = v.size(); i > 0; --i) {
        if (v[i - 1] > 100) {
            return i - 1;
        }
    }
    return v.size();
}

int main() {
    std::vector<int> prices{105, 106, 99};
    assert(find_last_over_100(prices) == 1);

    // 写法二（C++20 推荐）：std::ssize 返回有符号 std::ptrdiff_t
    std::vector<int> empty_vec;
    std::cout << "empty.size() - 1      = " << (empty_vec.size() - 1) << '\n';
    std::cout << "std::ssize(empty) - 1 = " << (std::ssize(empty_vec) - 1) << '\n';

    for (std::ptrdiff_t i = std::ssize(prices) - 1; i >= 0; --i) {
        std::cout << prices[static_cast<std::size_t>(i)] << ' ';
    }
    std::cout << '\n'; // 99 106 105

    empty_vec.clear();
    assert(find_last_over_100(empty_vec) == empty_vec.size());
    return 0;
}
```

### 遍历改值 vs 只读累加的经典细节

- 修改元素务必写引用：`for (int& score : scores) { score += 5; }`。漏掉 `&` 时改的只是每轮副本，原容器纹丝不动！
- 统计总和时初值 `0`，空容器自然返回 `0`；**算均值时必须先 `if (scores.empty())`** 处理除零。
- 找某元素**失败返回什么**：不要返回 `0`（它是合法首下标）；要么返回 `v.size()` 约定半开区间，要么用 C++17 `std::optional<std::size_t>`。

---

## 三、`std::string` 高频接口、SSO 与 UTF-8 陷阱

`std::string`（`#include <string>`）是专门管理字符序列的拥有型容器，与 `std::vector<char>` 有两大关键差别：

| 对比项 | `std::string` | `std::vector<char>` |
| --- | --- | --- |
| 末尾空字符 `'\0'` | C++11 起 `data()` `c_str()` 保证末尾带 `'\0'` | 不额外加 `'\0'`，必须配合 `size()` |
| 短数据堆分配 | 通常具备 **SSO**（短字符串优化），短串不分配堆 | 只要有元素就走堆分配 |

### 1. 高频常用成员函数

- **`size()` / `length()` / `empty()`**：返回 `char` 字节单元数（**UTF-8 下一个汉字常占 3 字节！** `std::string("中").size()` 是 `3` 不是 `1`，不能按字节下标切中文）。
- **`push_back(ch)` / `append(str)` / `operator+=`**：末尾追加字符或字符串。
- **`find(sub)`**：返回首次匹配下标，**未找到返回 `std::string::npos`**（一个极大无符号常数）。使用返回值前务必判断 `pos != std::string::npos`。
- **`substr(pos, count)`**：返回一个**新的** `std::string` 副本（涉及拷贝，若仅只读切片优先用 CPP-12 的 `std::string_view`）。
- **`starts_with(prefix)` / `ends_with(suffix)`**（**C++20**）：终于不用再写难读的 `s.find("/var") == 0`！参数支持字符串或单个字符，返回 `bool`。
- **`data()` / `c_str()`**：拿底层连续字符首指针对接 C API。

```cpp
#include <iostream> // 提供 std::cout std::boolalpha
#include <string>   // 提供 std::string std::string::npos

int main() {
    std::string line{"price=105"};
    auto pos = line.find('='); // pos 为 5
    if (pos != std::string::npos) {
        std::string val = line.substr(pos + 1); // "105"（新字符串副本）
        std::cout << "val=" << val << '\n';
    }

    // C++20 内置前缀后缀判断
    std::string path{"/var/log/app.log"};
    std::cout << std::boolalpha
              << "starts /var: " << path.starts_with("/var")
              << " ends .log: " << path.ends_with(".log") << '\n';
    return 0;
}
```

### 2. SSO（短字符串优化，面试高频）

程序里大多数字符串（键名、状态码、短标签）都很短。主流标准库让 `std::string` 直接把短字符放进**对象自身的内部栈缓冲区**里，完全绕过堆 `new` 分配：

- GCC `libstdc++` 常见 `sizeof(std::string) == 32`，SSO 上限 **15 字节**（第 16 个字符起落入堆）。
- Clang `libc++` 常见 SSO 上限 **22 字节**（第 23 个字符起落入堆）。
- **容易踩坑**：阈值随标准库实现而变，不能写死；把长字符串 `clear()` 后，多数实现仍保留堆容量供复用，不会立刻退回 SSO。

*(拓展阅读：关于 `std::string` 零拷贝只读视图见 [[CPP-12_string_view零拷贝切片与悬垂铁律]]；关于扩容引发的引用与迭代器失效见 [[CPP-11_四大存储期与vector扩容引用失效]]。)*

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `std::vector` 的 `reserve(n)` 和 `resize(n)` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - `reserve(n)` 只改变 `capacity()` 预留内存，**不改变 `size()`，不构造元素**，之后直接访问 `v[0]` 是 UB。
> - `resize(n)` 真正改变 `size()`，增大时构造新元素，缩小时析构末尾多余元素。

### 2. [机制追问] `std::vector` 为什么采用几何倍增扩容（1.5 倍或 2 倍）而不是每次固定加常数个？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 固定增量扩容插入 n 个元素总搬运代价是 `O(n²)`；倍增扩容保证均摊复杂度为 **`O(1)`**（单次触发扩容的那一次仍是 `O(n)`）。
> - 1.5 倍（MSVC）相比 2 倍（GCC）更利于分配器复用之前释放并合并的旧内存块，减少峰值内存浪费。

### 3. [易混辨析] `operator[]` 和 `.at()` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - `operator[]` 不做边界检查、零额外开销，越界直接 UB。
> - `.at(i)` 做边界检查，越界抛出 `<stdexcept>` 的 `std::out_of_range` 异常。

### 4. [基础必答] 什么是 `std::string` 的 SSO（短字符串优化）？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 让 `std::string` 直接在自身对象内部缓冲区存放短字符（如 GCC 常见 15 字节、Clang libc++ 常见 22 字节），避免小字符串频繁触发堆分配，提升缓存友好性。

### 5. [易混辨析] `push_back` 与 `emplace_back` 有何区别？`clear()` 会把 `capacity()` 归零吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - `push_back` 拷贝或移动现成对象；`emplace_back` 把实参原地转发并在容器尾部内存槽直接构造（C++17 起返回 `T&`），省去临时对象开销。对 `int` 等内置类型无差别；对含 `explicit` 构造的类需防误传参。
> - `clear()` 只析构元素把 `size()` 归零，**不释放 `capacity()`**；想请求缩容用 `shrink_to_fit()`（不保证一定缩）。

### 6. [笔试必考] 下面代码输出什么？
```cpp
#include <iostream>
#include <vector>

int main() {
    std::vector<int> a(3, 7);
    std::vector<int> b{3, 7};
    std::cout << a.size() << ' ' << b.size() << ' ' << b[1] << '\n';
}
```
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - **输出**：`3 2 7`。圆括号造 3 个 `7`；花括号匹配 `initializer_list` 造 `{3, 7}` 共 2 个元素。

### 7. [笔试必考] 为什么 `for (std::size_t i = v.size() - 1; i >= 0; --i)` 会死循环或崩溃？怎么改？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - `std::size_t` 是无符号类型，`i >= 0` **恒为真**；`0 - 1` 回绕成极大正数立刻越界。
> - 改法一（C++17 通用）：`for (std::size_t i = v.size(); i > 0; --i)` 访问 `v[i - 1]`。
> - 改法二（C++20）：`for (auto i = std::ssize(v) - 1; i >= 0; --i)`。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |
| Q7 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

---

## 学习记录

- [ ] 彻底戒掉 `v.size() - 1` 与无符号 `size_t` 倒序循环，熟练使用 `i > 0` 搭配 `v[i - 1]` 或 C++20 `std::ssize()`。
- [ ] 能脱口说出 `vector(5, 1)` vs `vector{5, 1}`、`reserve` vs `resize`、`clear` vs `shrink_to_fit` 与 `vector` 倍增均摊 `O(1)`。
- [ ] 记牢 `std::string` 的 SSO 原理、`find` + `npos`、`substr` 拷贝代价与 C++20 `starts_with` `ends_with`。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-06_函数传参值与引用及悬空引用灾难]]
- **下一课**　[[CPP-08_std_array定长数组与C数组退化陷阱]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

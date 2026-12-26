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

# CPP-13：`std::span` 连续内存视图与读写边界

> [!abstract] 本课定位
> - **核心目标**：掌握 **C++20** `<span>` 中 `std::span<T, Extent>` 如何统一替代易错的 `(T*, size_t)` 参数对，分清动态与静态范围的体积差别，彻底攻克 `span<const T>` 与 `const span<T>` 的浅 `const` 混淆，掌握切片边界防御与 `std::as_bytes` 字节视图。
> - **版本说明**：`std::span` 属于 **C++20**；C++17 环境下需传 `const std::vector<T>&` 或 `(const T*, std::size_t)`。
> - **先修**：[[CPP-08_std_array定长数组与C数组退化陷阱]] · [[CPP-10_指针引用与const三层只读边界]] · [[CPP-11_四大存储期与vector扩容引用失效]]
> - **课程地图**：[模块 README](<../README.md>) ｜ **上一课**：[[CPP-12_string_view零拷贝切片与悬垂铁律]] ｜ **下一课**：[[CPP-14_文件流状态位与C++20_std_format]]

---

## 一、为什么需要 `std::span`？

`std::vector<int>`、`std::array<int, N>` 和原生 C 数组 `int a[N]` 底层都是**物理连续的对象序列**。以前想写一个同时支持它们的非模板函数，只能退回 C 风格 `(const int* data, std::size_t len)`，既容易把长度传错、也容易把元素个数和字节数弄混。

`std::span<T>`（头文件 `<span>`，**C++20**）把“首地址 + 元素个数”打包成一个轻量非拥有视图：

- 不拥有内存、不负责释放、**不能 `push_back` 增删元素**。
- 可写元素（`std::span<int>`）或只读元素（`std::span<const int>`），比只读且限字符的 `std::string_view` 更通用。
- 按值传递即可（动态版 64 位下常为 16B，静态定长版仅 8B）。

```mermaid
flowchart TD
    A["vector / array / C 数组（连续内存）"] --> B["std::span<const int> 借用首地址与元素数"]
    B --> C["subspan / first / last 零拷贝切子区间"]
    C --> D["统一算法读写（原容器销毁或扩容则视图悬垂）"]
```

---

## 二、核心概念：浅 `const` 与动静范围体积

### 1. 最容易踩的坑：`span<const int>` vs `const span<int>`

`std::span` 的 `const` 语义和指针完全一致，属于**浅 `const`**：

| 声明写法 | 能否改视图指向的区间 | 能否改底层元素值 | 类比指针 |
| --- | --- | --- | --- |
| `std::span<int>` | 能 | **能** | `int*` |
| `std::span<const int>` | 能 | **不能** | `const int*` |
| `const std::span<int>` | **不能** | **能（陷阱！）** | `int* const` |
| `const std::span<const int>` | 不能 | 不能 | `const int* const` |

想表达“函数只读遍历、绝不篡改调用方数据”，必须写 **`std::span<const int>`**。

### 2. 动态范围 vs 静态范围（`std::dynamic_extent`）

模板签名：`template <class T, std::size_t Extent = std::dynamic_extent> class span;`

- **动态范围 `std::span<int>`**：运行时存指针（8B）+ 长度（8B），64 位下通常 `sizeof == 16` 字节。
- **静态范围 `std::span<int, 4>`**：长度 `4` 编译期写进类型，内部只存指针，64 位下通常 `sizeof == 8` 字节（省一半体积），还能在编译期直接拒绝长度不匹配的数组实参。

### 3. 为什么不能绑定 `std::list` `std::deque` `std::vector<bool>`？

`std::span` 要求元素在内存中**严格物理连续**（支持 `ptr + i` 直接寻址，C++20 `<ranges>` 称为 `std::contiguous_range`）：

- `std::list`：节点散落在堆上，非连续。
- `std::deque`：分段连续块，非整体连续。
- `std::vector<bool>`：按位压缩的特化容器，不存放连续 `bool` 对象，不能转成 `std::span<bool>`。

---

## 三、常用高频成员函数与字节透视

- `s.size()`：返回**元素个数**（`std::size_t`）。
- `s.size_bytes()`：返回**总字节数**（`size() * sizeof(T)`），传给底层 I/O 接口时切勿和 `size()` 混用。
- `s.empty()`：判断是否为空视图。
- `s.data()`：返回首元素指针 `T*`。
- `s.first(count)` `s.last(count)` `s.subspan(offset, count)`：返回对应子区间视图，**`O(1)` 零拷贝**。
  - **边界警告**：C++20 的 `std::span` **没有 `.at()`**（`.at()` 到 C++26 才加入）。越界调用 `operator[]` 或切片属于**未定义行为**，不保证抛异常。
  - 校验外部动态 `offset` 和 `count` 时，先判 `offset <= s.size()`，再判 `count <= s.size() - offset`，**不要**直接写 `offset + count <= s.size()`（无符号加法可能回绕溢出）。
- `std::as_bytes(s)`：将视图零拷贝转为 `std::span<const std::byte>`（`<cstddef>`），按字节查看对象表示。
- `std::as_writable_bytes(s)`：仅对非 `const` 元素有效，返回 `std::span<std::byte>`。
  - **注意**：字节序与填充位随平台而异，不能把 `as_bytes` 的内存快照直接当跨机器网络协议。

---

## 四、完整高频实战模板

```cpp
#include <array>     // std::array 定长连续数组
#include <cstddef>   // std::byte std::size_t std::to_integer
#include <cstdint>   // std::uint8_t
#include <iostream>  // std::cout std::hex std::dec
#include <optional>  // std::optional（C++17：区分“失败”和“合法空切片返回 0”）
#include <span>      // std::span std::as_bytes（C++20）
#include <vector>    // std::vector 动态连续数组

// 统一只读接口：同时接受 vector array C 数组和 subspan，零拷贝
long long sum_all(std::span<const int> xs) {
    long long total = 0; // 用 long long 防止多个 int 相加溢出
    for (int v : xs) {
        total += v;
    }
    return total;
}

// 安全子区间求和：先做防无符号回绕校验，再用 optional 区分“越界”与“空切片合计 0”
std::optional<long long> safe_sub_sum(std::span<const int> xs,
                                      std::size_t offset,
                                      std::size_t count) {
    if (offset > xs.size() || count > xs.size() - offset) {
        return std::nullopt; // 非法区间，明确拒绝
    }
    return sum_all(xs.subspan(offset, count));
}

// 可写视图：原地修改底层容器元素，但不能增删容器大小
void scale_in_place(std::span<int> xs, int factor) {
    for (int& v : xs) {
        v *= factor;
    }
}

// 静态定长 span<T, 4>：编译期锁定长度为 4，64 位下 sizeof 仅 8 字节
void inspect_ipv4(std::span<const std::uint8_t, 4> ip) {
    std::cout << "static span size=" << sizeof(ip)
              << " dynamic span size=" << sizeof(std::span<const std::uint8_t>)
              << " IPv4=" << static_cast<unsigned>(ip[0]) << '.'
              << static_cast<unsigned>(ip[1]) << '.'
              << static_cast<unsigned>(ip[2]) << '.'
              << static_cast<unsigned>(ip[3]) << '\n';
}

int main() {
    std::vector<int> vec{1, 2, 3, 4, 5};
    std::array<int, 3> arr{10, 20, 30};
    int c_arr[]{100, 200};

    std::cout << sum_all(vec) << ' ' << sum_all(arr) << ' ' << sum_all(c_arr) << '\n';

    // 原地放大 vec 下标 1..3 的元素 -> {1, 20, 30, 40, 5}
    scale_in_place(std::span{vec}.subspan(1, 3), 10);
    std::cout << "safe(3,0)=" << safe_sub_sum(arr, 3, 0).value_or(-1)
              << " safe(3,1)=" << safe_sub_sum(arr, 3, 1).has_value() << '\n';

    std::array<std::uint8_t, 4> localhost{127, 0, 0, 1};
    inspect_ipv4(localhost);
    // std::array<std::uint8_t, 3> bad{127, 0, 1};
    // inspect_ipv4(bad); // 编译期直接拦截长度 != 4

    // 按字节透视（小端序机器上 10 的首字节为 0x0a）
    auto bytes = std::as_bytes(std::span<const int>{arr});
    std::cout << "bytes=" << bytes.size()
              << " first=0x" << std::hex
              << std::to_integer<unsigned>(bytes[0]) << std::dec << '\n';
    return 0;
}
```

输出（常见 x86-64 小端序 64 位环境）：

```text
15 60 300
safe(3,0)=0 safe(3,1)=0
static span size=8 dynamic span size=16 IPv4=127.0.0.1
bytes=12 first=0xa
```

---

## 五、错对同框：笔试最常出的 3 个 Bug

```cpp
// 错误 1：误把 const span<int> 当成只读元素视图
void read_bad(const std::span<int> xs) {
    xs[0] = 999; // 竟然能编译通过！修改了调用方容器
}
// 正确：void read_ok(std::span<const int> xs);

// 错误 2：返回局部数组的 span（悬垂视图）
std::span<const int> dangling_bad() {
    int local[3]{1, 2, 3};
    return local; // local 随函数返回销毁，调用方读写即 UB
}

// 错误 3：校验子区间时直接做无符号加法
bool check_bad(std::span<const int> xs, std::size_t off, std::size_t cnt) {
    return off + cnt <= xs.size(); // 若 off=1, cnt=SIZE_MAX，加法回绕为 0，误判合法！
}
// 正确：return off <= xs.size() && cnt <= xs.size() - off;
```

另一个高频运行期灾难：**底层 `std::vector` 发生 `push_back` 扩容后，此前保存的 `std::span` 立刻悬垂**。

---

## 六、记忆锚点速记卡

- **权限**：防改元素写 **`span<const T>`**；`const span<T>` 只防换绑。
- **体积**：动态 `span<T>` = 指针 + 长度（常 16B）；定长 `span<T, N>` = 仅指针（常 8B）。
- **边界**：C++20 `span` 无 `.at()`，切片校验用减法不用加法（防无符号回绕）。
- **容器**：仅支持物理连续序列（`array` `vector` C 数组），拒绝 `list` `deque` `vector<bool>`。
- **版本**：`std::span` 为 **C++20**；`std::byte` 与 `std::optional` 为 **C++17**；`span::at` 为 **C++26**。
- **延伸阅读**：[P120 OpenCV像素所有权](<../08_第三方库实训/P120_OpenCV像素所有权.md#P120>) · [P122 TensorFlow张量布局](<../08_第三方库实训/P122_TensorFlow张量布局.md#P122>) · [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `std::span<T>` 解决了什么痛点？它与 `std::string_view` 有何区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `std::span<T>`（C++20 `<span>`）是对任意类型连续内存的非拥有视图，替代易错的 `(T*, size_t)` 参数对，统一接收 C 数组、`std::array`、`std::vector` 和子切片。不同于只读且限字符的 `std::string_view`，`std::span` 支持泛型元素类型且允许在 `T` 非 `const` 时原地修改元素。

### 2. [易混辨析] `std::span<int>`、`std::span<const int>` 与 `const std::span<int>` 各限制了什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `span<int>` 可改元素可重绑；`span<const int>` **元素只读**但视图可重绑；`const span<int>` 是浅 `const`，视图本身不能重绑，但**依然能修改底层 `int` 元素**。

### 3. [易混辨析] 静态范围 `std::span<int, 4>` 与动态范围 `std::span<int>` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 静态范围把长度编入类型，64 位下只存指针（8B），并在编译期拦截长度不符的实参；动态范围同时存指针和长度（16B）。两者均不拥有内存，C++20 均不提供 `.at()` 抛异常越界检查。

### 4. [机制追问] 为什么 `std::span` 不能绑定 `std::list` `std::deque` `std::vector<bool>`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `std::span` 靠“首地址 + 偏移”访问，要求元素物理严格连续（`std::contiguous_range`）。`list` 是离散节点，`deque` 是分段连续块，`vector<bool>` 是按位压缩特化容器，均不满足连续对象数组前提。

### 5. [笔试必考] 检查 `subspan(offset, count)` 时为什么不能写 `offset + count <= s.size()`？`size()` 与 `size_bytes()` 差别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 两者均为无符号 `std::size_t`，`offset + count` 可能回绕成极小值误过检查；应写成 `offset <= s.size() && count <= s.size() - offset`。`size()` 是元素个数，`size_bytes()` 是 `size() * sizeof(T)` 总字节数。

### 6. [基础必答] C++17 没有 `std::span` 时怎么写？使用 `std::span` 最核心的寿命守则是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> C++17 通常传 `const std::vector<T>&` 或显式 `(const T*, std::size_t)`。寿命守则：视图不能活得比底层存储久，禁止返回局部数组视图，且底层 `vector` 一旦扩容重分配，旧 `span` 立即悬垂。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

## 学习记录

- [ ] 能一眼分清 `std::span<const T>` 与 `const std::span<T>`，解释静态 8B 与动态 16B 布局差异。
- [ ] 牢记 `size()` vs `size_bytes()`、防无符号回绕减法校验以及 C++20 `span` 无 `.at()`。
- [ ] 在新写的连续内存只读接口中，优先用 `std::span<const T>` 替代 `(T*, size_t)` 双参数。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-12_string_view零拷贝切片与悬垂铁律]]
- **下一课**　[[CPP-14_文件流状态位与C++20_std_format]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

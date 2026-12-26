---
id: CPP-35
title: STL 三大容器内存布局与迭代器失效全表
aliases:
  - CPP-35
  - STL容器内存布局
  - 迭代器失效
  - vector扩容
  - deque分段连续
  - unordered_map哈希表
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "Effective STL Item 14, Item 17, Item 24"
  - "ISO/IEC 14882:2020 (C++20) [containers], [vector], [deque], [unord]"
  - "GCC libstdc++ & LLVM libc++ 源码分析"
prerequisites:
  - "[[CPP-07_string与vector实操及无符号size下溢]]"
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-19_运算符重载规范与C++20三路比较]]"
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
status: todo
estimated_minutes: 45
tags:
  - cpp
  - stl
  - vector
  - deque
  - unordered_map
  - iterator-invalidation
---

# CPP-35：STL 容器内存布局、迭代器失效与高频算法全解

> [!abstract] 本课定位
> - **核心目标**：这是 C++ 笔试和面试**出场率最高的章节之一**。学完本课，你能讲透 `vector` `deque` `list` `map` `unordered_map` 的底层布局、扩容与 `noexcept` 移动规则、所有高频增删查改接口的坑（`operator[]` vs `find`、`try_emplace`、`push_back` vs `emplace_back`），背牢**迭代器 vs 引用/指针失效规则**，并熟练写出不跳项、O(n) 的删除循环与严格弱序比较器。
> - **先修**：[[CPP-07_string与vector实操及无符号size下溢]] · [[CPP-11_四大存储期与vector扩容引用失效]] · [[CPP-19_运算符重载规范与C++20三路比较]] · [[CPP-30_类模板特化偏特化与非类型模板参数]]
> - **版本说明**：主体接口兼容 C++17；`map::contains` `std::erase_if` 为 **C++20**，`try_emplace` 为 **C++17**，文中已逐一标注。
> - **上一课**：[[CPP-34_constexpr_consteval与constinit体系]] ｜ **下一课**：[[CPP-36_Lambda闭包匿名类与std_function成本]]

---

## 一、从半开区间与迭代器协议说起

STL 的核心设计思想是：**用迭代器把容器（存储）与算法（逻辑）彻底解耦**。

### P064

迭代器是标记位置、按约定移动的对象。所有 STL 算法都遵守**左闭右开区间 `[first, last)`**：

- `begin()` 指向首元素；`end()` 是**尾后哨兵**，只能拿来比较，绝不能解引用。
- 空容器满足 `begin() == end()`，此时解引用 `*begin()` 直接 UB。
- **不同算法对迭代器能力要求不同**：`std::find` 只需单遍前向扫描，`vector` 和 `list` 都能用；`std::sort` 要求随机访问跳转（`it + n`），`list` 无法使用，必须调成员函数 `list::sort()`。

```cpp
#include <algorithm> // std::find：线性扫描查找
#include <iostream>  // std::cout
#include <list>      // std::list：双向链表
#include <vector>    // std::vector：连续数组

// 同一套模板算法，同时兼容连续数组与双向链表
template <class Container>
bool has_value(const Container& c, int target) {
    return std::find(c.begin(), c.end(), target) != c.end();
}

int main() {
    std::vector<int> a{1, 2};
    std::list<int> b{1, 2};
    std::cout << has_value(a, 2) << ' ' << has_value(b, 2) << ' ' << has_value(b, 9) << '\n'; // 1 1 0
}
```

> [!note]- 可选补充（P064）：边界检查习惯
> 无论空范围还是目标恰好在末位，都应先确认 `it != c.end()` 再解引用，千万别把迭代器当裸指针和 `nullptr` 比较。

---

## 二、五大高频容器内存布局与选型对比

先记住一句话：**现代 CPU 缓存对连续内存极其友好，默认首选 `std::vector`**，只有遇到它解决不了的痛点再换容器。

```mermaid
flowchart TD
    A["需要选 STL 容器"] --> B{"是否需要按键查找?"}
    B -- "否（顺序存储）" --> C{"频繁头尾插删或要求地址稳定?"}
    C -- "仅尾插或随机访问" --> D["std::vector（首选，连续内存）"]
    C -- "双端高频插删" --> E["std::deque（分段连续 + 中控表）"]
    C -- "已知位置高频中间插删/指针稳定" --> F["std::list（双向链表节点）"]
    B -- "是（键值映射）" --> G{"是否要求有序遍历或区间查询?"}
    G -- "是" --> H["std::map（红黑树，稳定 O(log n)）"]
    G -- "否（纯点查/计数）" --> I["std::unordered_map（哈希表，均摊 O(1)）"]
```

### 1. 顺序容器对比（`vector` `deque` `list`）

| 维度 | `std::vector` | `std::deque` | `std::list` |
| --- | --- | --- | --- |
| 头文件 | `<vector>` | `<deque>` | `<list>` |
| 内存布局 | 单块连续数组 | 分段连续缓冲区 + 中控表 | 独立堆节点双向链表 |
| 下标 `[]` | O(1) | O(1) | 不支持 |
| 头部插删 | O(n)（需搬移） | 均摊 O(1) | O(1) |
| 尾部插删 | 均摊 O(1) | 均摊 O(1) | O(1) |
| 缓存局部性 | 极佳 | 较好 | 差（指针追逐） |

**常见误区**：以为“`list` 插删是 O(1)”就代表“删第 k 项是 O(1)”。`list` 不支持随机访问，先走到第 k 项就要 O(n) 遍历；只有已经握着合法节点迭代器时，插删才是 O(1)。

### 2. 关联容器对比（`map` `unordered_map`）

| 维度 | `std::map` | `std::unordered_map` |
| --- | --- | --- |
| 头文件 | `<map>` | `<unordered_map>` |
| 常见底层 | 平衡树（红黑树） | 哈希桶（链地址法） |
| 遍历顺序 | 按键升序 | 无序（不可依赖） |
| 查找复杂度 | 稳定 O(log n) | 平均 O(1)，最坏 O(n) |
| Key 要求 | 严格弱序（默认 `<`） | `std::hash<Key>` 与 `==` |

**小数据量冷知识**：元素很少且只读点查频繁时，排序后的 `std::vector` 配 `std::lower_bound` 往往因缓存命中率高，比红黑树更快。

---

## 三、`std::vector` 核心机制深挖

### 1. 倍增扩容与 `size` vs `capacity`

- **为什么按 1.5 倍（MSVC）或 2 倍（GCC）扩容，而不是每次加固定常数（如 +10）？**
  按固定常数扩容时，插入 n 个元素会触发 O(n) 次搬迁，总成本退化为 **O(n²)**；按比例倍增后，**均摊尾插复杂度才为 O(1)**。
- **`size()` vs `capacity()`**：`size()` 是已构造的元素数量，`capacity()` 是不重新分配能容纳的上限。
  - `reserve(n)` 只预留空间，**不改变 `size()`**，不能用 `[]` 写新增位置。
  - `resize(n)` 才真正构造或销毁元素并改变 `size()`。
  - `clear()` `erase()` **只减 `size()` 不还堆内存**（`capacity()` 不变）；想请求释放多余容量可用 `shrink_to_fit()`（非强制）或 `std::vector<T>().swap(v)`。

### 2. 扩容搬迁：`noexcept` 移动 vs 退化深拷贝

当元素类型同时提供拷贝构造和移动构造时，**只有移动构造函数显式标记 `noexcept`**，`vector` 扩容时才敢用廉价的移动构造搬迁旧元素。否则，为了维持强异常安全保证（万一搬到一半抛异常，旧数组还没被掏空，能原样回滚），它会保守退回拷贝构造！

```cpp
#include <iostream> // std::cout
#include <vector>   // std::vector

struct FastItem {
    int id;
    explicit FastItem(int i) : id(i) {}
    FastItem(const FastItem& o) : id(o.id) { std::cout << "Fast Copy\n"; }
    // 关键：标了 noexcept，vector 扩容敢放心调用移动构造
    FastItem(FastItem&& o) noexcept : id(o.id) { std::cout << "Fast Move\n"; }
};

struct SlowItem {
    int id;
    explicit SlowItem(int i) : id(i) {}
    SlowItem(const SlowItem& o) : id(o.id) { std::cout << "Slow Copy\n"; }
    // 故意漏标 noexcept：有拷贝构造可用时，扩容常保守退化为拷贝以保强异常安全
    SlowItem(SlowItem&& o) : id(o.id) { std::cout << "Slow Move\n"; }
};

int main() {
    std::vector<FastItem> vf;
    vf.reserve(1);
    vf.emplace_back(1);
    vf.emplace_back(2); // 触发扩容：打印 Fast Move

    std::vector<SlowItem> vs;
    vs.reserve(1);
    vs.emplace_back(1);
    vs.emplace_back(2); // 触发扩容：打印 Slow Copy
}
```

> [!note] 位置下标 ≠ 业务身份
> `rows.erase(rows.begin())` 后，下标 `0` 依然合法不越界，但原本的记录 `id=101` 已经变成了 `id=102`。跨结构修改追踪业务对象时，请保存唯一 `id` 并重新查找，不要长期保存下标或元素地址 `&row`。

### 3. `push_back` vs `emplace_back`

- `push_back(obj)` 接收已构造对象（拷贝或移动进尾部）。
- `emplace_back(args...)` 通过完美转发直接在尾部预留内存原地构造，可省一次临时对象构造与移动（如对 `vector<string>` 传 `"hello"`）。
- **注意点**：`emplace_back` 会绕过 `explicit` 构造限制；往 `vector<unique_ptr<T>>` 里写 `emplace_back(new T)` 时若扩容抛异常可能泄漏，仍应传 `std::make_unique<T>()`。

---

## 四、迭代器 vs 引用/指针失效全表（必背）

为了方便一眼扫视，按“顺序容器”和“关联容器”拆开两张短表：

### 表 1：顺序容器修改后的失效范围

| 容器与操作 | 已有迭代器 | 未被删元素的引用与指针 |
| --- | --- | --- |
| `vector` 扩容重分配 | 全部失效 | 全部失效 |
| `vector` 尾插未扩容 | 仅旧 `end()` 失效 | 全部有效 |
| `vector` 中间插删 | 操作点及之后失效 | 操作点及之后失效 |
| `deque` 两端插删 | **全部失效** | **全部有效** |
| `deque` 中间插删 | 全部失效 | 全部失效 |
| `list` 任意插删 | 仅被删节点失效 | 其他节点全部有效 |

**为什么 `deque` 两端插删会让迭代器失效却不影响元素引用？** 因为 `push_front` `push_back` 可能扩容中控 map 指针数组，导致记录了中控位置的迭代器失效，但原有数据块（Chunk）本身在堆上从未搬家。

### 表 2：关联容器修改后的失效范围

| 容器与操作 | 已有迭代器 | 未被删元素的引用与指针 |
| --- | --- | --- |
| `map` 插入 | 全部有效 | 全部有效 |
| `map` 擦除 | 仅被删项失效 | 其他项全部有效 |
| `unordered_map` 触发 `rehash` | **全部失效** | **全部有效** |
| `unordered_map` 擦除 | 仅被删项失效 | 其他项全部有效 |

**记住这一条高频反直觉结论**：`unordered_map` 发生 `rehash`（重新分配桶数组并重挂链表节点）时，**旧迭代器全部失效，但指向未删除元素的引用与指针依然有效**（因为节点本身没搬地址）。

---

## 五、关联容器高频接口：`[]` `find` `try_emplace` `contains` `rehash`

### P070

最经典的线上 Bug 之一：用 `operator[]` 做只读查询，结果给不存在的键默默插了一条默认值记录，表莫名变大甚至污染统计结果。

| 接口 | 版本 | 缺键时是否插入 | 键已存在时的行为 |
| --- | --- | --- | --- |
| `m[key]` | C++98 | **会默认插入**（`const` 容器不可用） | 返回引用 |
| `m.find(key)` | C++98 | 不插入，返回 `end()` | 返回指向键值对的迭代器 |
| `m.insert({k, v})` | C++98 | 插入 | 不覆盖（但可能已构造临时值） |
| `m.try_emplace(k, args...)` | C++17 | 原地构造插入 | **不覆盖，也不移动参数/构造值** |
| `m.contains(key)` | C++20 | 不插入，返回 `bool` | 返回 `true` |

```cpp
#include <iostream>      // std::cout
#include <map>           // std::map（按键有序）
#include <string>        // std::string
#include <unordered_map> // std::unordered_map（哈希表）

int main() {
    std::map<int, int> m{{2, 5}, {1, 0}};

    // 1. try_emplace（C++17）：结构化绑定接住 [迭代器, 是否新插入]
    auto [it, inserted] = m.try_emplace(2, 9);
    std::cout << "inserted=" << inserted << " val=" << it->second << '\n'; // 0 5（不覆盖旧值）

    // 2. 只读查找用 find（C++17/20）或 contains（C++20），绝不会意外插入键 3
    if (auto found = m.find(3); found == m.end()) {
        std::cout << "key 3 missing, size=" << m.size() << '\n'; // size 仍为 2
    }
    // C++20 简写：bool has_one = m.contains(1); // true（注意：要读取值时仍用 find，避免查两次）

    // 3. unordered_map::rehash(n) 请求至少 n 个桶（满足负载因子前提下）
    std::unordered_map<std::string, int> counts{{"cpp", 2}};
    counts.rehash(32); // 之后旧迭代器失效，但 &counts["cpp"] 引用仍指向原节点
    std::cout << "buckets>=" << counts.bucket_count() << '\n';
}
```

> [!note]- 可选补充（P070）：有序输出 vs 哈希计数怎么选？
> 词频统计不需要有序遍历时可用 `unordered_map`（但绝不要依赖其遍历顺序）；需要按字典序或按键升序打印报告时直接用 `map`。

---

## 六、安全删除与高频算法

### P065

用 `erase()` 在循环里删相邻元素（如 `4, 0, 0, 7` 中的两个连续 `0`）时，`erase(it)` 会把后面的元素前移，并**返回指向填补缺口的后继元素的新迭代器**。删除分支绝不能再执行 `++it`，否则会跳过紧挨着的第二个 `0`！

```cpp
#include <iostream> // std::cout
#include <vector>   // std::vector

int main() {
    std::vector<int> prices{4, 0, 0, 7};

    // 注意 for 头没有写 ++it！
    for (auto it = prices.begin(); it != prices.end();) {
        if (*it == 0) {
            it = prices.erase(it); // 删除分支：接住后继位置，已隐含“推进”
        } else {
            ++it;                  // 保留分支：才手动推进
        }
    }
    // prices 现在为 {4, 7}
    for (int p : prices) std::cout << p << ' ';
    std::cout << '\n';
}
```

> [!note]- 可选补充（P065）：为什么不能靠 `reserve()` 修好这个循环？
> `reserve()` 只能减少尾插扩容，挡不住中间 `erase` 前移后缀。更严重的是，反复在 `vector` 开头/中间调用 `erase` 会搬移 O(n²) 次元素；批量过滤请改用下面这节的 Erase-Remove 或 C++20 `std::erase_if`。

### P080

**Erase-Remove 惯用法（C++17 通用）与 `std::erase_if`（C++20 首选）**：

```cpp
#include <algorithm> // std::remove std::remove_if
#include <iostream>  // std::cout
#include <vector>    // std::vector

int main() {
    // 1. C++17 标准写法：两步走（时间复杂度 O(n)）
    std::vector<int> v{1, 0, 0, 2};
    // 第一步：std::remove 只把保留元素压紧到前缀，返回“逻辑末尾”，不改变 v.size()！
    auto logical_end = std::remove(v.begin(), v.end(), 0);
    // 此时 v.size() 仍为 4，logical_end - v.begin() == 2；尾部对象值未指定，不能当成“被删列表”
    // 第二步：调用容器成员 erase 真正缩短物理 size
    v.erase(logical_end, v.end()); // v 为 {1, 2}

    // 2. C++20 一行写法：统一自由函数 std::erase_if（也支持 map unordered_map list）
    std::vector<int> nums{1, 2, 3, 4, 5, 6};
    auto removed = std::erase_if(nums, [](int x) { return x % 2 == 0; });
    std::cout << "v.size=" << v.size()
              << " removed=" << removed
              << " nums.size=" << nums.size() << '\n'; // 2 3 3
}
```

> [!note]- 可选补充（P080）：全删与全留边界
> 全留时 `logical_end == v.end()`，`erase(end, end)` 安全无操作；全删时 `logical_end == v.begin()`，`erase(begin, end)` 清空容器。千万别错写成只删单个元素 `v.erase(logical_end)`！

### P067

**排序、稳定排序与严格弱序铁律**：

```cpp
#include <algorithm> // std::sort std::stable_sort
#include <iostream>  // std::cout
#include <vector>    // std::vector

struct Row { char id; int score; };

int main() {
    std::vector<Row> rows{{'A', 2}, {'B', 2}, {'C', 3}};

    // std::stable_sort 保证“等价元素”保持原相对顺序（此处 A 仍在 B 之前）
    // 什么是等价？比较器对 comp(x, y) 和 comp(y, x) 都返回 false！
    std::stable_sort(rows.begin(), rows.end(), [](const Row& a, const Row& b) {
        return a.score > b.score; // 严禁写 >= 或 <=，否则破坏严格弱序（非自反性）触发 UB！
    });

    // 结果顺序：C(3) A(2) B(2)
    for (const auto& r : rows) std::cout << r.id << ' ';
    std::cout << '\n';
}
```

> [!note]- 可选补充（P067）：如果业务要求“只取前两名”
> 同分 A、B 中 A 先到达，用 `stable_sort` 后截断前两名可得 `C` `A`；若误用不稳定 `std::sort`，B 可能被排在 A 前导致错误入选。

### Top-K 选型与迭代器能力陷阱速查

当只需从 `n` 条记录里挑前 `k` 名（`k` 远小于 `n`）时，不必每次全量排序：

| 方案 | 复杂度 | 前 `k` 有序 | 稳定性与关键陷阱 |
| --- | --- | --- | --- |
| `std::sort` | O(n log n) | 是 | 不稳定；全排开销大 |
| `std::stable_sort` | O(n log n) | 是 | 稳定；同分保序最稳妥（之后 `if (size > k) resize(k)`） |
| `std::partial_sort` | O(n log k) | 是 | 不稳定；需给记录附递增 `seq` 按 `(score 降序, seq 升序)` 构成全序 |
| `std::nth_element` | 平均 O(n) | 否 | **同分陷阱**：仅按分数切分时，先到的同分项可能被分进后半段！ |
| 大小为 `k` 的小根堆 | O(n log k) | 否（出堆升序） | 适合流式输入（堆顶放最差入选项），需单判 `k == 0` |

**比较器再补一条高频红线**：绝不要用 `a.score - b.score > 0` 代替 `a.score > b.score`！极端整数相减会发生**有符号整数溢出（UB）**。

**半开区间 `[first, last)` 与迭代器类别算法陷阱**：

| 迭代器类别 | 代表容器 | 典型算法陷阱 |
| --- | --- | --- |
| 输入迭代器（单遍） | `istream_iterator` | 先调 `std::distance` 再遍历，数据可能已被消费完 |
| 前向迭代器（多遍） | `forward_list` | 自由函数 `lower_bound` 比较次数对数级，但推进步数仍是线性 |
| 双向迭代器 | `list` `map` `set` | 不能用 `std::sort`（`list` 用成员 `list::sort`）；树容器用成员 `lower_bound` |
| 随机访问迭代器 | `vector` `deque` | `deque` 虽分段存储仍满足随机访问；仅连续容器（`vector` `array` `span`）可传裸指针给 C 接口 |

---

## 七、笔试读代码找 Bug：错对同框

```cpp
// Wrong 1: erase 后多执行一次 ++it（连续两个 0 会漏删第二个）
for (auto it = v.begin(); it != v.end(); ++it) {
    if (*it == 0) v.erase(it); // 错！it 已失效且下次循环还会 ++it，UB + 跳项
}

// Wrong 2: 只调 std::remove 忘了 erase
std::remove(v.begin(), v.end(), 0); // 错！v.size() 一点没变，末尾残留垃圾值

// Wrong 3: 比较器写成 <= 或 >=
auto bad_cmp = [](int a, int b) { return a <= b; }; // 错！comp(x, x) 返回 true，违反严格弱序，可能崩溃

// Wrong 4: 只读场景用 map[k] 探测存在性
// if (counts["unknown"] == 0) { ... } // 错！悄悄给 counts 插进了 {"unknown", 0}
// Fix: 用 counts.find("unknown") == counts.end() 或 C++20 !counts.contains("unknown")
```

---

## 八、记忆锚点速记卡

- **选型口诀**：默认 `vector`（连续缓存王）；双端插删 `deque`；已知位置高频中间插删 `list`；要顺序 `map`；纯点查 `unordered_map`。
- **扩容三点**：倍增保均摊 O(1)；`noexcept` 移动才不退化拷贝；`reserve` 不改 `size`，`clear` 不还堆内存。
- **失效反差**：`deque` 两端插删“迭代器全废、引用全活”；`unordered_map` `rehash`“迭代器全废、引用全活”；`vector` 扩容“全废”。
- **两步删除**：C++17 用 `erase(remove_if(...), end())`，C++20 用 `std::erase_if`。
- **比较器红线**：严格弱序禁写 `<=` `>=`；等价由“双向都 `false`”定义。

更多容器成员函数速查见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表。

### 1. [基础必答] `std::vector` 为什么按 1.5 倍或 2 倍扩容？`clear()` 会释放堆内存吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 只有按比例倍增才能让 `push_back` 均摊时间复杂度保持 O(1)（固定增量会退化为 O(n²)）。`clear()` 和 `erase()` 只析构元素减小 `size()`，**不会降低 `capacity()`**；如需请求收缩可用 `shrink_to_fit()`（非强制）或与空临时 `vector` 做 `swap`。

### 2. [机制追问] `vector` 扩容搬迁元素时，什么时候调移动构造，什么时候退化为拷贝构造？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 元素移动构造显式标记为 **`noexcept`**（或元素不可拷贝只能移动）时才调用移动构造；若移动可能抛出且提供了拷贝构造，为维持**强异常安全保证**，扩容时会保守选择拷贝构造（万一中途抛异常，原数组元素未被破坏，可安全回滚）。

### 3. [基础必答] `vector` `deque` `list` 的内存布局和迭代器/引用失效规则有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `vector` 单块连续：扩容全废，中间插删该点及之后全废。`deque` 分段连续+中控表：两端插删**迭代器全废但引用指针仍活**，中间插删全废。`list` 双向链表：任意插删**仅被删节点自身失效**。

### 4. [基础必答] `map` 与 `unordered_map` 底层结构、复杂度、`rehash` 失效及 Key 要求有何区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `map` 通常为红黑树，有序、稳定 O(log n)，Key 需严格弱序（默认 `<`）。`unordered_map` 为哈希表，无序、平均 O(1) 最坏 O(n)，Key 需 `std::hash` 与 `==`。`rehash` 时 `unordered_map` 的**旧迭代器全部失效，但未删元素的引用与指针依然有效**。

### 5. [易混辨析] `map` 的 `operator[]` `find` `insert` `try_emplace`（C++17）`contains`（C++20）怎么选？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 只读查存在用 `contains`（C++20）或 `find`（绝不用 `[]`，它会给缺键默认插入，且不能用于 `const` 容器）。插入且不覆盖旧值时，C++17 优先 `try_emplace`，它仅在键确认不存在时才原地构造值对象、不移动实参。

### 6. [笔试必考] 为什么 `for` 循环删 `vector` 元素不能直接 `++it`？`std::remove` 为什么没减 `size()`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `erase(it)` 使 `it` 失效并返回指向后继元素的新迭代器；若再 `++it` 既触发失效迭代器 UB 又会跳过相邻待删项，应改为删除分支 `it = v.erase(it)`、保留分支 `++it`。`std::remove` 只把保留项前移并返回逻辑末尾，算法不知道容器对象本身，必须接 `v.erase(cut, v.end())`（C++20 直接用 `std::erase_if`）。

### 7. [易混辨析] `push_back` 与 `emplace_back` 怎么选？`sort` 比较器为什么禁写 `<=`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `emplace_back` 原地构造可省去一次临时对象构造与移动（如往 `vector<string>` 传字面量），但可能绕过 `explicit` 构造；对 `vector<unique_ptr<T>>` 别直接传 `new T`。`sort` 要求比较器满足严格弱序（非自反：`comp(x, x)` 必须为 `false`），写 `<=` 破坏此前提导致未定义行为甚至越界崩溃。

### 8. [易混辨析] `std::list` 为什么不能用 `std::sort`？“按第 k 项删除”是 O(1) 吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `std::sort` 要求随机访问迭代器，`list` 只有双向迭代器，必须用成员函数 `list::sort()`。`list` 删除是 O(1) 的前提是已经持有目标节点的合法迭代器；定位到第 k 项仍需 O(n) 遍历。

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
| Q8 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-34_constexpr_consteval与constinit体系]]
- **下一课**　[[CPP-36_Lambda闭包匿名类与std_function成本]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

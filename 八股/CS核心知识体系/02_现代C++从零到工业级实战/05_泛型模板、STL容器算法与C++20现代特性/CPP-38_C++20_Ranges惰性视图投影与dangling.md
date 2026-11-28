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

# CPP-38：C++20 Ranges 惰性视图、投影与 dangling 防护

> [!abstract] 🧭 本课定位
> 学完本课，你能用 C++20 Ranges 写出零中间堆分配的惰性流式管道，用 Projection 干掉样板比较器，并在编译期彻底封死临时容器迭代器悬空。
> - **上一课**：[[CPP-37_现代错误处理异常安全optional与variant]] ｜ **下一课**：[[CPP-39_chrono双时钟体系与std_filesystem]]
> - **跨学科联动**：[[CPP-33_C++20_Concepts与requires编译期约束]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在 C++20 之前，用传统 `<algorithm>` 处理集合数据时，开发者长期被四座大山折磨：

- **痛点 1：中间容器内存爆炸**。想“过滤偶数 $\rightarrow$ 乘以 10 $\rightarrow$ 只取前 2 个”，每一步 `std::copy_if` / `std::transform` 都得先 `malloc` 一个临时 `std::vector` 装全量结果，哪怕最后只取前 2 个元素，前面 100 万个元素也全算了一遍。
- **痛点 2：成对迭代器繁琐且易传错**。每次调用都要写 `std::sort(v.begin(), v.end())`，一不小心把两个不同容器的迭代器混传就会运行崩溃；类型不匹配时还会炸出上百行模板实例化报错天书。
- **痛点 3：样板比较器与悬空迭代器防不胜防**。按结构体某个字段排序要手写冗长的二元 Lambda；对临时返回的右值容器调用 `std::find(get_vec().begin(), ...)`，分号后容器析构，拿到的迭代器直接变成悬空定时炸弹。

把数据处理比作接水管就很好理解：**传统 STL** 是每过一道工序就买个大水桶把水全倒进去；**C++20 Ranges** 则是把滤网、水泵和阀门用管道符 `|` 直接拧在源水龙头上——**不拧开水龙头（`for` 遍历）一滴水都不算，拧开后凑够 2 杯就立刻关阀停水**。

> [!summary] ⚡ 核心结论
> 1. **View = 轻量、非拥有、惰性求值**：管道组装阶段**零分配、零计算**，仅在迭代消费时按单个元素逐滴拉取（Pull Model）。
> 2. **Sentinel（哨兵）解耦 `end()` 类型**：允许终止条件是一个独立轻量类型（例如遇到 `'\0'` 即停），免去提前 `strlen` 预扫描。
> 3. **Projection（投影）**：几乎所有 `std::ranges` 算法都支持在比较前先通过 `std::invoke(proj, *it)` 自动提取成员变量或调用转换函数。
> 4. **`borrowed_range` 编译期防悬空**：非 `borrowed_range` 的临时右值（如 `get_vec()`）查找返回 `std::ranges::dangling`，试图解引用直接编译报错；非拥有视图（`string_view`、`span`）才返回真迭代器。

---

## 二、核心原理分步讲透

### 2.1 惰性视图（View）与 Pull Model 拉取流水线

Ranges 管道为什么能做到零堆分配？因为在组装 `vec | views::filter(...) | views::transform(...) | views::take(2)` 时，编译器只是在**栈上层层嵌套包装了几个轻量视图结构体**，根本没有拷贝容器里的任何元素。

```mermaid
flowchart LR
    A["源容器 vec (1, 2, 3, 4, 5, 6)"] --> B["views::filter (偶数)"]
    B --> C["views::transform (x * 10)"]
    C --> D["views::take (前 2 个)"]
    D --> E["for 循环拉取消费"]
    E -. "第1次拉取: 1跳过 -> 2命中 -> 输出 20" .-> B
    E -. "第2次拉取: 3跳过 -> 4命中 -> 输出 40" .-> B
    E -. "第3次: take(2) 计数归零截断! (5,6 未被访问)" .-> D
```

这个“拉取模型（Pull Model）”的栈内存结构与运行细节如下：

```mermaid
flowchart TD
    subgraph PIPE["管道对象栈内存布局 (零堆分配, 不拷贝源数据)"]
        P1["take_view (剩余计数 count = 2)"] --> P2["transform_view (映射闭包 fn)"]
        P2 --> P3["filter_view (谓词 pred + 缓存 begin_ 迭代器)"]
        P3 --> P4["ref_view<vector> (仅存 8B 指针指向原 vec)"]
    end
```

1. **`ref_view` 借用源容器**：当你把左值 `nums` 放进管道开头时，它被包装成仅占一个指针大小的 `std::ranges::ref_view`，绝不拷贝 `nums` 内部数据。
2. **`filter_view` 为什么不能加 `const`？**：C++ 标准要求所有范围的 `begin()` 满足**摊还 `O(1)` 复杂度**。因此 `filter_view` 在**首次调用 `begin()`** 时会向后扫描找到第一个满足谓词的元素，并把这个位置**缓存到自身内部成员**里（下次再调 `begin()` 直接返回缓存）。正因为会修改内部缓存，所以 `filter_view::begin()` **不是 `const` 成员函数**。
3. **每次迭代只处理 1 个元素**：`for` 循环每次索取下一个值，数据才顺着 `filter -> transform -> take` 流动一格；一旦 `take(2)` 计数耗尽，`take_view` 的哨兵立即通知循环结束，后续元素 `5, 6, 7, 8` 甚至连 `filter` 的门都没进过。

### 2.2 Sentinel 哨兵机制：解耦 `begin()` 与 `end()` 类型

传统 STL 强制 `begin()` 和 `end()` 必须返回**完全相同的迭代器类型**。遇到以 `'\0'` 结尾的 C 字符串 `const char*` 时，为了构造 `end` 指针，你必须先调一次 `strlen(s)` 额外扫一遍全串。

C++20 Ranges 允许 `end()` 返回一个完全不同的轻量占位类型，称为 **Sentinel（哨兵）**。只要迭代器 `it` 和哨兵 `s` 之间定义了 `operator==(it, s)`，算法就能一边往前走一边问“是不是遇到 `'\0'` 了？”，实现单趟扫描零预热。注意：如果旧 STL 容器构造函数（如 `std::vector(first, last)`）仍要求首尾同类型，只需在管道末尾接一个 `| std::views::common` 即可转换。

### 2.3 Projection（投影）：消除样板比较 Lambda

传统写法按分数降序排序用户列表，需要写 `std::sort(users.begin(), users.end(), [](const User& a, const User& b) { return a.score > b.score; });`。这种把“提取字段”和“比较大小”拧在一起的写法极易写反。

`std::ranges` 把这两个职责彻底拆开：算法在比较任意两个元素前，会自动先通过 `std::invoke(proj, elem)` 提取投影结果，再交给比较器。因此排序只需一行 `std::ranges::sort(users, std::ranges::greater{}, &User::score);`，直接把成员指针 `&User::score` 当成投影传入即可。

### 2.4 `borrowed_range` 与 `std::ranges::dangling` 编译期防悬空

如果有人写出 `auto it = std::ranges::find(make_temp_vec(), 42); *it;`，传统 `std::find` 会顺利编译，然后在运行期读取已被销毁的临时 `vector` 内存（Use-After-Free）。

```mermaid
flowchart TD
    R1["make_temp_vec() (临时右值, 拥有堆内存, 非 borrowed_range)"] --> F1["std::ranges::find"] --> O1["返回 std::ranges::dangling (解引用 *it 直接编译报错!)"]
    R2["std::string_view / std::span (临时右值, 不拥有内存, 是 borrowed_range)"] --> F2["std::ranges::find"] --> O2["返回有效迭代器 (底层字符串仍存活)"]
```

C++20 用 `std::ranges::borrowed_range` 概念在编译期精准分流：
- **拥有资源的右值容器**（临时 `std::vector`、`std::string`）一旦过了分号就会销毁内部堆内存，不属于 `borrowed_range`。算法不会直接禁止传参（因为有时只用于判空或传给泛型包装器），而是把返回值替换为空占位结构体 **`std::ranges::dangling`**；只要你敢对它解引用 `*it`，编译器当场报错拦截。
- **非拥有视图右值**（`std::string_view`、`std::span`）即使自身作为临时对象销毁了，它借用的底层字符数组依然活着，因此标准库标记它们满足 `borrowed_range`，允许安全返回真实迭代器。

### 2.5 传统 STL 算法 vs C++20 `std::ranges` 对比表

| 对比维度 | 传统 `std::*` 算法 | C++20 `std::ranges::*` 算法 |
| :--- | :--- | :--- |
| **入参形式** | 成对同类型迭代器 `(first, last)` | 直接传容器/视图，或 `(iter, sentinel)` |
| **约束诊断** | 模板深处炸出上百行天书报错 | C++20 Concepts 入口精准报错 |
| **投影支持** | 无（手写完整二元比较 Lambda） | 原生支持 Projection（如 `&User::score`） |
| **悬空防护** | 无（右值容器返回悬空迭代器） | 非 `borrowed_range` 右值返回 `dangling` |
| **组合能力** | 需分配中间容器分步调用 | 管道符 `\|` 惰性零拷贝融合 |

> [!note]- 🔎 进阶拓展：常用适配器速查、为何没有 `views::sort` 与 C++23 物化
> - **常用 `std::views` 适配器速查**：`views::iota(a, b)`（惰性递增序列，零存储）、`views::filter(pred)`（条件过滤）、`views::transform(fn)`（逐元素映射）、`views::take(N)` / `views::drop(N)`、`views::reverse`、`views::keys` / `views::values`（直接提取 `map` 的键或值）。
> - **为何不能写 `vec | views::sort`？**：`View` 的铁律是 `O(1)` 构造、非拥有、惰性且**绝不修改源容器**；而排序是及早求值且原地重排的动作（Action），必须显式调用 `std::ranges::sort(vec)`。
> - **如何把视图管道结果物化回容器？**：C++20 需写 `auto r = pipe | views::common; std::vector<int> out(r.begin(), r.end());`；到了 C++23 可以直接一行接 `| std::ranges::to<std::vector>()`。

---

## 三、动手实践：分步拆解与可运行实验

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

**这一步干什么**：编写 `exp1_lazy_pipe.cpp`，在 `filter` 和 `transform` 的 Lambda 里埋入调用次数计数器，亲眼验证“组装时 0 次调用、消费 2 个后立刻短路停止”。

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
After take(2): filter=4, transform=2
```

- `Before loop: filter=0, transform=0` 证明组装管道阶段真的**一次计算都没有发生**。
- `filter=4, transform=2` 证明循环只扫描了前 4 个元素（`1, 2, 3, 4`），其中偶数 `2, 4` 各自经过了 1 次 `transform` 输出 `20, 40`，随后 `take(2)` 触发截断，后面的 `5, 6, 7, 8` 完全没被触碰。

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

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：把 `filter_view` 声明为 `const auto`，或修改源容器后复用旧视图

**原因解析**：`filter_view` 首次调用 `begin()` 时需要把“第一个满足条件的元素迭代器”写入自身缓存成员，因此 `begin()` 不是 `const` 方法；此外，一旦底层 `vector` 发生 `push_back` 扩容或 `erase`，旧视图里缓存的迭代器就会直接失效或漏元素。

```cpp
// ❌ 错误写法：加了 const 导致无法遍历
std::vector<int> nums{1, 2, 3, 4};
const auto evens = nums | std::views::filter([](int x) { return x % 2 == 0; });
for (int x : evens) { /* 编译直接报错！ */ }
```

```cpp
// ✅ 正确写法：去掉 const，且源容器变动后现场重新组装一次性管道
std::vector<int> nums{1, 2, 3, 4};
for (int x : nums | std::views::filter([](int x) { return x % 2 == 0; })) {
    std::cout << x << " ";
}
```

### 4.2 踩坑 2：管道顺序写反（先 `transform` 再 `filter`），或接旧构造函数忘加 `views::common`

**原因解析**：若只有 1% 数据通过 `filter`，先写 `transform` 会让另外 99% 无效元素白跑一遍昂贵变换；另外 `take_while` 等视图的 `end()` 是异构哨兵，直接塞进 `std::vector(v.begin(), v.end())` 会因首尾类型不同而编译失败。

```cpp
// ❌ 错误写法：顺序浪费算力 + 异构哨兵直接传给 vector 构造
auto bad = orders | std::views::transform(parse_heavy_payload) | std::views::filter(is_vip);
auto tw = nums | std::views::take_while([](int x) { return x < 10; });
std::vector<int> out(tw.begin(), tw.end()); // 编译报错：begin 与 end 类型不一致！
```

```cpp
// ✅ 正确写法：先过滤缩量再映射 + 用 views::common 统一迭代器类型
auto good = orders | std::views::filter(is_vip) | std::views::transform(parse_heavy_payload);
auto tw_common = nums | std::views::take_while([](int x) { return x < 10; }) | std::views::common;
std::vector<int> out(tw_common.begin(), tw_common.end());
```

### 4.3 踩坑 3：对带昂贵 `transform` 的视图反复遍历 3 次，以为结果会被缓存

**原因解析**：`transform_view` 每次解引用 `*it` 都是**现场实时调用一次映射函数**，它不像数据库物化视图那样存缓存。如果同一套昂贵计算结果要被读取多次，必须先物化存进 `std::vector`。

```cpp
// ❌ 错误写法：重度计算视图遍历两遍，heavy_calc 被重复执行两倍次数
auto view = ids | std::views::transform(heavy_db_lookup);
auto n1 = std::ranges::count_if(view, is_ok);
auto n2 = std::ranges::max_element(view); // heavy_db_lookup 又全算了一遍！
```

```cpp
// ✅ 正确写法：需要多次遍历时，先物化进 std::vector 再复用
auto common_v = ids | std::views::transform(heavy_db_lookup) | std::views::common;
std::vector<Record> cached(common_v.begin(), common_v.end());
```

---

## 五、自测与面试追问

1. 管道顺序 `filter | transform` 和 `transform | filter` 在算力开销上差多少？同一个带复杂 `transform` 的视图被遍历 3 次会发生什么？
2. 为什么 `std::string_view` 和 `std::span` 满足 `borrowed_range`，而 `std::string` 和 `std::vector` 不满足？自定义视图如何开启？
3. 为什么 C++20 不干脆在概念约束上直接禁止把右值容器传给 `std::ranges::find`，而是费事设计一个 `std::ranges::dangling`？

> [!tip]- 💡 点击查看解析
> 1. **算力浪费与重复计算**：如果只有 1% 数据满足条件，先 `transform` 再 `filter` 会让 99% 马上被丢弃的元素白跑一遍昂贵映射。同时，惰性视图**不缓存 `transform` 的计算结果**，每遍历一次就会重新执行一遍函数；需要多遍扫描的数据请先物化到 `std::vector`。
> 2. **所有权边界决定寿命**：`std::string` 与 `std::vector` 拥有堆内存，临时右值在分号结束时销毁，指针随即失效；`std::string_view` 与 `std::span` 只借用外部指针，自身销毁后底层数据依然安全存活。自定义的非拥有视图只需特化 `template <> inline constexpr bool std::ranges::enable_borrowed_range<MySpan> = true;` 即可。
> 3. **存在性检查合法 vs 解引用危险**：并非所有传右值给算法的行为都一定是 bug（例如泛型封装里有时只传一个临时切片或只关心是否找到而不解引用，且右值 `string_view` 也需要返回真迭代器）。返回 `std::ranges::dangling` 恰恰做到了“允许安全构造但不允许解引用取悬空值”，一旦写了 `*it` 就当场编译拦截。

---

## 六、本课通关打卡

- [ ] 能用管道符 `|` 写出 `filter | transform | take` 并实测其零中间分配与短路计数特性
- [ ] 能用 Projection（成员指针 / Lambda）替代手写比较器完成 `ranges::sort` 与 `ranges::find`，并能解释 Sentinel 哨兵原理
- [ ] 彻底理解 `borrowed_range` 与 `ranges::dangling` 的编译期防悬空原理，以及 `filter_view` 为何不能加 `const`

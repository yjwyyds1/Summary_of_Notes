## P129

> [!abstract] 第三方库扩展（用到再看）· range-v3 惰性组合
> **适用场景**：在 `C++14 C++17` 中以管道风格零中间容器地组合筛选、变换、切片、配对与分块（也是 `C++20 std::ranges` 的主要前身）。
> **返回主课**：[返回 CPP-38 · C++20 Ranges 惰性视图投影与 dangling](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-38_C++20_Ranges惰性视图投影与dangling.md>)
> **相邻条目**：[P128 OpenCL工作项边界](<P128_OpenCL工作项边界.md>) ← 本篇 → [P130 框架与控制反转](<P130_框架与控制反转.md>)

### 一、核心心智与底层机制

传统 STL 串联筛选与变换时，常要写多个中间 `std::vector` 并重复传入 `begin()` `end()`。`range-v3` 用管道符 `|` 把视图适配器连成一条**拉取式流水线**：

- **视图（view）是轻借用**：只保存源范围的迭代器或引用以及函数对象，构造开销极低，不分配中间容器。
- **惰性求值**：构造管道时零次计算，只有真正遍历解引用时才逐项拉取。
- **不自动缓存元素转换**：重复遍历同一视图，或在 `transform | filter` 中判断后再次读取，可能把转换函数反复调用多次。
- **动作（action）是急切修改**：`range-v3` 另提供 `ranges::actions::sort`、`unique` 等就地改容器的工具（了解即可）。

```mermaid
flowchart TD
    A["源容器 values {1 2 3 4 5}"] --> B["组装 views::filter 与 views::transform (零计算)"]
    B --> C["调用方请求 begin()"]
    C --> D["filter 跳过 1 停在偶数 2 (常缓存首位置)"]
    D --> E["解引用触发 transform 计算 2*2=4"]
    E --> F["若后接 take(1) 则立刻停止, 不再碰 3 4 5"]
    E --> G["若用 ranges::to 物化则拷贝进新 std::vector"]
```

### 二、高频常用视图与 `C++20` 对比

#### 1. 六大高频视图逐个拆解

- **`views::filter(pred)`**：保留满足谓词 `pred(x) == true` 的元素；为保证 `begin()` 均摊 O(1) 复杂度，通常会缓存首个匹配位置。
- **`views::transform(fn)`**：对每个元素按需施加 `fn(x)`，**不缓存**结果，每次解引用都会重算。
- **`views::take(n)`**：最多拉取前 `n` 个元素，源更短时提前结束不越界，配合惰性可做到提前短路。
- **`views::drop(n)`**：跳过前 `n` 个元素，源不足 `n` 个时得到空视图。
- **`views::zip(r1, r2, ...)`**：把多个范围按位置打包成元组同步遍历，长度以**最短**的输入为准。
- **`views::chunk(k)`**：把连续范围切成每块最多 `k` 个元素的子范围（末尾一块可能少于 `k` 个）。
- **物化 `ranges::to<std::vector>()`**：把惰性视图真正拷贝收集成拥有型容器，断开对源容器的寿命依赖。

#### 2. `range-v3` vs `C++20 std::ranges` 快速对比

| 能力 | `range-v3` | 标准 `std::ranges` |
| --- | --- | --- |
| 最低语言标准 | `C++14` | `C++20` |
| `filter` `transform` `take` `drop` | 有 | `C++20` 有 |
| `views::zip` `views::chunk` | 有 | `C++23` 才有 |
| `ranges::to<Vec>()` | 有 | `C++23` 才有 |
| `views::cache1`（缓存单次转换） | 有 | 标准库无 |
| `actions::sort` 就地动作 | 有 | 无（用 `ranges::sort`） |
| 额外依赖 | 第三方头文件库 | 编译器标准库自带 |

#### 3. `transform | filter` 重复求值坑

先 `transform` 再 `filter` 时，每个通过筛选的元素通常会被 `transform` **计算两次**：

1. `filter` 谓词判断条件时，解引用一次底层 `transform` 迭代器。
2. 外层 `for (auto x : view)` 读取该元素时，再次解引用底层 `transform` 迭代器。

**化解思路**：能先筛选再变换就调换顺序；必须先变换再筛选且转换昂贵时，在 `range-v3` 里中间插一个 `ranges::views::cache1`，或者直接用普通循环或 `ranges::to` 物化。

#### 4. CMake 接入

```cmake
find_package(range-v3 CONFIG REQUIRED)

add_executable(ranges_demo main.cpp)
# range-v3 是纯头文件库
target_link_libraries(ranges_demo PRIVATE range-v3::range-v3)
```

### 三、完整可抄用的实战代码模板

#### 模板 1：真实 `range-v3` 综合管道（需安装 range-v3）

```cpp
#include <cassert>                      // assert
#include <range/v3/range/conversion.hpp> // ranges::to
#include <range/v3/view/cache1.hpp>      // ranges::views::cache1
#include <range/v3/view/chunk.hpp>       // ranges::views::chunk
#include <range/v3/view/drop.hpp>        // ranges::views::drop
#include <range/v3/view/filter.hpp>      // ranges::views::filter
#include <range/v3/view/take.hpp>        // ranges::views::take
#include <range/v3/view/transform.hpp>   // ranges::views::transform
#include <range/v3/view/zip.hpp>         // ranges::views::zip
#include <string>                        // std::string
#include <vector>                        // std::vector

int main() {
    const std::vector<int> nums{1, 2, 3, 4, 5, 6, 7, 8};

    // 1. 常用管道组合：跳过前 1 个 -> 筛偶数 -> 平方 -> 只取前 2 个 -> 物化为 vector
    auto top2 = nums
                | ranges::views::drop(1)
                | ranges::views::filter([](int x) { return x % 2 == 0; })
                | ranges::views::transform([](int x) { return x * x; })
                | ranges::views::take(2)
                | ranges::to<std::vector>();
    assert((top2 == std::vector<int>{4, 16})); // 2->4, 4->16，后续 6 8 不再计算

    // 2. 先昂贵 transform 再 filter 时，插入 cache1 避免同一元素被重算两次
    int calls = 0;
    auto cached = nums
                  | ranges::views::transform([&](int x) {
                        ++calls;
                        return x * 10;
                    })
                  | ranges::views::cache1
                  | ranges::views::filter([](int y) { return y >= 50; })
                  | ranges::to<std::vector>();
    assert((cached == std::vector<int>{50, 60, 70, 80}));
    assert(calls == static_cast<int>(nums.size())); // 恰好每项算 1 次

    // 3. zip 按最短长度配对遍历
    const std::vector<std::string> names{"a", "b", "c"};
    const std::vector<int> scores{90, 80};
    int pairs = 0;
    for (auto [name, score] : ranges::views::zip(names, scores)) {
        (void)name;
        (void)score;
        ++pairs;
    }
    assert(pairs == 2); // 取较短序列的长度

    // 4. chunk 按固定大小分块（末尾不足一块时保留剩余元素）
    int chunk_count = 0;
    for (auto block : nums | ranges::views::chunk(3)) {
        (void)block; // 依次得到 {1 2 3} {4 5 6} {7 8}
        ++chunk_count;
    }
    assert(chunk_count == 3);
    return 0;
}
```

#### 模板 2：纯标准 `C++20` `std::views` 等价机制与重复求值实测

直接用 `g++ -std=c++20 -Wall -Wextra -Wpedantic` 编译运行，亲眼验证 `calls_after == 6` 的重复求值坑。

```cpp
#include <cassert> // assert
#include <cstddef> // std::size_t
#include <ranges>  // C++20 std::views::filter transform take drop iota
#include <vector>  // std::vector

// 安全返回：在函数内部物化成拥有型 std::vector，绝不返回局部容器的视图
std::vector<int> collect_even_squares(int limit, std::size_t max_count) {
    // iota 生成 [1, limit) 的惰性整数序列，无须先分配源数组
    auto pipe = std::views::iota(1, limit)
                | std::views::drop(1)
                | std::views::filter([](int x) { return x % 2 == 0; })
                | std::views::transform([](int x) { return x * x; })
                | std::views::take(max_count);

    std::vector<int> out;
    for (int v : pipe) {
        out.push_back(v);
    }
    return out; // 拥有型容器安全返回
}

int main() {
    // 1. 验证组合切片：iota(1, 10) 跳过 1 得 2..9，筛偶数得 2 4 6 8，平方取前 2 个
    assert((collect_even_squares(10, 2) == std::vector<int>{4, 16}));

    const std::vector<int> input{2, 3, 4};

    // 2. 先筛选再平方：只有 4 通过筛选，平方仅调用 1 次
    int calls_before = 0;
    auto filter_first = input
                        | std::views::filter([](int x) { return x > 3; })
                        | std::views::transform([&](int x) {
                              ++calls_before;
                              return x * x;
                          });
    assert(calls_before == 0); // 仅构造视图，零次执行

    std::vector<int> out_a;
    for (int y : filter_first) {
        out_a.push_back(y);
    }

    // 3. 先平方再筛选：2 3 4 平方后都 > 3
    //    filter 判谓词解引用 1 次 + for 读取结果又解引用 1 次 -> 共调用 6 次！
    int calls_after = 0;
    auto transform_first = input
                           | std::views::transform([&](int x) {
                                 ++calls_after;
                                 return x * x;
                             })
                           | std::views::filter([](int y) { return y > 3; });
    assert(calls_after == 0);

    std::vector<int> out_b;
    for (int y : transform_first) {
        out_b.push_back(y);
    }

    assert((out_a == std::vector<int>{16}));
    assert((out_b == std::vector<int>{4, 9, 16}));
    assert(calls_before == 1 && calls_after == 6);
    return 0;
}
```

### 四、生产最常踩的 3 个坑（错对同框）

**坑 1：返回借用了局部容器的视图（悬垂寿命）**

```cpp
// 错：函数返回后局部 vec 销毁，调用方遍历视图即触发未定义行为
auto bad_view() {
    std::vector<int> vec{1, 2, 3, 4};
    return vec | std::views::filter([](int x) { return x % 2 == 0; });
}

// 对：由调用方保活源容器，或在函数内物化为拥有型 std::vector 返回
std::vector<int> good_vec() {
    std::vector<int> vec{1, 2, 3, 4};
    std::vector<int> out;
    for (int x : vec | std::views::filter([](int x) { return x % 2 == 0; })) {
        out.push_back(x);
    }
    return out;
}
```

**坑 2：昂贵 `transform` 放在 `filter` 前，导致每项重算两遍**

```cpp
// 错：expensive(x) 在 filter 谓词和外层读取时各算一次
auto slow = data
            | std::views::transform(expensive)
            | std::views::filter([](int y) { return y > 0; });

// 对：尽量先用廉价条件 filter；必须先算时在 range-v3 加 views::cache1 或直接写循环
auto fast = data
            | ranges::views::transform(expensive)
            | ranges::views::cache1
            | ranges::views::filter([](int y) { return y > 0; });
```

**坑 3：Lambda 按引用捕获短命局部变量，或遍历期扩容源容器**

```cpp
// 错：threshold 离开 make_view 后销毁；或者遍历 view 时对 src 执行 push_back
auto make_view(const std::vector<int>& src) {
    int threshold = 10;
    return src | std::views::filter([&](int x) { return x > threshold; }); // 悬垂引用
}

// 对：谓词一律按值捕获简单标量（[threshold]），且遍历期间不修改源容器容量
auto make_view_ok(const std::vector<int>& src) {
    int threshold = 10;
    return src | std::views::filter([threshold](int x) { return x > threshold; });
}
```

### 五、记忆锚点与高频自测问答

- **视图借用，容器拥有**：跨越函数边界优先物化返回 `std::vector`。
- **构造零计算**：只有真正遍历解引用时，元素才按需拉取。
- **警惕重复求值**：`transform | filter` 会对通过项算两遍，`cache1` 或普通循环可破。
- **按标准选库**：`C++20` 优先 `std::ranges`；缺 `zip` `chunk` `to` 且未升 `C++23` 时再引 `range-v3`。

**1. 为什么不能把基于函数局部 `std::vector` 构造的视图直接 `return` 出去？**

> [!answer]- 展开参考回答
> 视图不复制源数据，只保存指向底层容器的迭代器或引用。函数返回时局部 `vector` 被析构释放内存，调用方再遍历视图就会读取已释放空间（悬垂未定义行为）。应由调用方传入并保活源容器，或在函数内物化为 `std::vector` 返回。

**2. 在 GCC 13.1.0 下，`{2, 3, 4} | transform(x*x) | filter(y>3)` 为什么调用了 6 次平方而不是 3 次？**

> [!answer]- 展开参考回答
> 因为普通 `transform` 视图不缓存计算结果。`filter` 检查谓词时会解引用一次底层 `transform` 迭代器算 `x*x`，判断通过后外层 `for` 读取元素值时又会解引用一次重算 `x*x`，所以 3 个全部通过的元素触发了 `3 × 2 = 6` 次调用。

**3. 惰性视图组合一定比“手写循环加中间容器”更快吗？**

> [!answer]- 展开参考回答
> 不一定。面对“大数据集筛选后只取前 N 项”或单次流式消费时，惰性视图免分配且可短路，优势明显；但若转换成本高且结果会被多次遍历，惰性视图反而会反复重算，先物化进连续 `std::vector` 更稳更快。

**4. `views::filter` 为什么有时会让人觉得比 `transform` “多占了一点状态”？**

> [!answer]- 展开参考回答
> `C++` 范围要求视图的 `begin()` 满足均摊常数时间复杂度，所以 `filter_view` 通常会在第一次调用 `begin()` 时跳过不匹配元素并缓存首个有效迭代器的位置。

**5. `views::zip` 传入长度分别是 5 和 3 的两个容器，会遍历多少次？**

> [!answer]- 展开参考回答
> `3` 次。`zip` 视图在任意一个底层序列到达末尾时立即停止，不会越界访问较短的容器。

**6. 什么时候应该选择 `range-v3`，什么时候直接用标准库 `<ranges>`？**

> [!answer]- 展开参考回答
> 项目若停留在 `C++14 C++17`，或者在 `C++20` 下明确需要 `zip` `chunk` `cache1` `ranges::to` 或 `actions` 而暂时无法升级 `C++23`，选 `range-v3`；若已是 `C++20` 且只用基础 `filter` `transform` `take` `drop`，优先直接用零依赖的 `<ranges>`。

| 自测题号 | 0 分（不会） | 1 分（模糊） | 2 分（基本会） | 3 分（透彻能写） |
| --- | --- | --- | --- | --- |
| 第 1 题（悬垂视图） | ☐ | ☐ | ☐ | ☐ |
| 第 2 题（6 次求值） | ☐ | ☐ | ☐ | ☐ |
| 第 3 题（性能取舍） | ☐ | ☐ | ☐ | ☐ |
| 第 4 题（begin 缓存） | ☐ | ☐ | ☐ | ☐ |
| 第 5 题（zip 长度） | ☐ | ☐ | ☐ | ☐ |
| 第 6 题（选型对比） | ☐ | ☐ | ☐ | ☐ |

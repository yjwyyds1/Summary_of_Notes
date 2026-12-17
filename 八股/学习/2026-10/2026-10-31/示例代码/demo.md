# D12 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
#include <algorithm>
#include <cstddef>   // size_t 表示容器长度
#include <iostream>
#include <vector>

bool larger_first(int a, int b) { return a > b; }

// 按值接收：允许内部重排，但调用者的原数据不变。
// K 超过数量时取全部；重复成绩作为不同元素保留。
std::vector<int> top_k(std::vector<int> values, std::size_t k) {
    k = std::min(k, values.size());
    if (k == 0) return {};
    // difference_type 用于合法迭代器位移。
    const auto boundary = values.begin()
        + static_cast<std::vector<int>::difference_type>(k);
    if (k < values.size()) {
        std::nth_element(values.begin(), boundary, values.end(), larger_first);
    }
    // 分区不等于排序，只对已选中的前缀排序。
    std::sort(values.begin(), boundary, larger_first);
    values.resize(k);
    return values;
}

int main() {
    const std::vector<int> original{7, 4, 9, 4, 1, 8};
    auto ordered = original;
    std::sort(ordered.begin(), ordered.end());
    const auto first = std::lower_bound(ordered.begin(), ordered.end(), 4);
    const auto last = std::upper_bound(ordered.begin(), ordered.end(), 4);
    std::cout << "count4=" << (last - first) << '\n';
    const auto best = top_k(original, 3);
    for (int score : best) std::cout << score << ' ';
    std::cout << '\n';
    std::cout << "k0=" << top_k(original, 0).size()
              << " k99=" << top_k(original, 99).size() << '\n';
    const bool ok = best == std::vector<int>{9, 8, 7}
        && top_k({}, 3).empty() && original[0] == 7;
    return ok ? 0 : 1;
}
```

# D13 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
#include <iostream>
#include <optional>  // C++17：用类型区分“没有”与“有一个值”
#include <vector>

// T、Predicate 是编译时类型参数；这里要求 T 可复制。
template<class T, class Predicate>
std::optional<T> first_match(const std::vector<T>& values, Predicate predicate) {
    for (const T& value : values) {
        if (predicate(value)) return value;  // 复制元素，不返回悬垂引用
    }
    return std::nullopt;
}

int main() {
    const std::vector<int> values{2, 6, 10};
    int threshold = 5;
    const auto at_least = [threshold](int value) {
        return value >= threshold;  // 保存创建闭包时的5
    };
    threshold = 10;
    const auto snapshot = first_match(values, at_least);
    // 引用捕获只在 threshold 仍活着的本作用域内使用。
    const auto current = first_match(values, [&threshold](int value) {
        return value >= threshold;
    });
    const auto missing = first_match(values, [](int value) { return value > 100; });
    const auto zero = first_match(std::vector<int>{0}, [](int value) { return value == 0; });
    std::cout << "snapshot=" << snapshot.value_or(-1)
              << " current=" << current.value_or(-1) << '\n';
    std::cout << "missing=" << missing.has_value()
              << " zero_present=" << zero.has_value() << '\n';
    // 短路求值：只有 optional 有值才执行 *optional。
    const bool ok = snapshot && *snapshot == 6 && current && *current == 10
        && !missing && zero && *zero == 0
        && !first_match(std::vector<int>{}, at_least);
    return ok ? 0 : 1;
}
```

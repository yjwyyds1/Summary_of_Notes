# D14 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
#include <iostream>
#include <optional>

// 声明给出签名；函数体稍后才出现。
std::optional<int> discounted_price(int count, int cents);

int main() {
    const auto two = discounted_price(2, 100);
    const auto three = discounted_price(3, 100);
    const auto invalid = discounted_price(-1, 100);
    std::cout << "two=" << two.value_or(-1)
              << " three=" << three.value_or(-1)
              << " invalid=" << invalid.has_value() << '\n';
    return two && *two == 200 && three && *three == 270 && !invalid ? 0 : 1;
}

// 定义提供实现。先检查范围，再乘法；示例运行环境 int 为32位。
std::optional<int> discounted_price(int count, int cents) {
    if (count < 0 || count > 10000 || cents < 0 || cents > 10000) {
        return std::nullopt;
    }
    const int total = count * cents;  // 已限制最大为一亿
    return count >= 3 ? total / 10 * 9 + total % 10 * 9 / 10 : total;
}
```

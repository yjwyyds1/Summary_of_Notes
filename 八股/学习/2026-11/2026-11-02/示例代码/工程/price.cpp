#include "price.hpp"
// 实现也包含自己的公共头文件，检查签名一致。
std::optional<int> discounted_price(int count, int cents) {
    if (count < 0 || count > 10000 || cents < 0 || cents > 10000) return std::nullopt;
    const int total = count * cents;
    // 分解计算避免直接乘9扩大中间结果；等价于 floor(total*9/10)。
    return count >= 3 ? total / 10 * 9 + total % 10 * 9 / 10 : total;
}

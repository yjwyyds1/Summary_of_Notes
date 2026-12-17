#ifndef LESSON14_PRICE_HPP
#define LESSON14_PRICE_HPP
#include <optional>
// 接口声明；正常业务缺席用 optional 表达。
std::optional<int> discounted_price(int count, int cents);
#endif

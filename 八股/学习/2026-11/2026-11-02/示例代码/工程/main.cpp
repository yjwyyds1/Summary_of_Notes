#include "price.hpp"
#include <iostream>
int main() {
    const auto result = discounted_price(3, 100);
    if (!result) return 1;
    std::cout << "multi-file price=" << *result << '\n';
    return *result == 270 ? 0 : 1;
}

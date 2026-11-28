#include "totals.hpp"
#include <iostream>
int main() {
    const int total = scaled_total(2, 4);
    std::cout << "scale=" << TOTALS_SCALE << " total=" << total << '\n';
    return total == 12 ? 0 : 1;
}

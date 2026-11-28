```cpp
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <numeric>
#include <stdexcept>
#include <vector>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
using Sum = std::uint64_t;

Sum row_sum(const std::vector<unsigned>& a, std::size_t n) {
    Sum sum = 0;
    for (std::size_t r = 0; r < n; ++r)
        for (std::size_t c = 0; c < n; ++c)
            sum += a[r * n + c]; // 内层地址连续。
    return sum;
}
Sum col_sum(const std::vector<unsigned>& a, std::size_t n) {
    Sum sum = 0;
    for (std::size_t c = 0; c < n; ++c)
        for (std::size_t r = 0; r < n; ++r)
            sum += a[r * n + c]; // 内层跨行跳跃；仍访问完全相同的元素。
    return sum;
}

template<class F>
double measure(F fn, Sum expected) {
    const auto begin = std::chrono::steady_clock::now();
    const Sum result = fn();
    const auto end = std::chrono::steady_clock::now();
    require(result == expected, "优化前后的结果不一致"); // 检查在计时后。
    return std::chrono::duration<double, std::nano>(end - begin).count();
}

double nearest_rank(const std::vector<double>& sorted, double p) {
    require(!sorted.empty() && p > 0 && p <= 1, "分位数输入无效");
    const auto rank = static_cast<std::size_t>(std::ceil(p * sorted.size()));
    return sorted.at(rank - 1); // 最近秩定义，排名从1开始。
}
void report(const char* name, std::vector<double> samples, std::size_t elements) {
    const double total = std::accumulate(samples.begin(), samples.end(), 0.0);
    require(total > 0, "计时分辨率不足，不能计算吞吐");
    std::sort(samples.begin(), samples.end());
    std::cout << name << " batch_p50_ns=" << nearest_rank(samples, 0.50)
              << " batch_p99_ns=" << nearest_rank(samples, 0.99)
              << " elements_per_second=" << (elements * 1.0 * samples.size() * 1e9 / total)
              << '\n';
}
int main() {
    try {
        constexpr std::size_t n = 512; // 固定规模，n*n 不会溢出。
        std::vector<unsigned> a(n * n);
        for (std::size_t i = 0; i < a.size(); ++i) a[i] = static_cast<unsigned>(i % 97);
        const Sum expected = row_sum(a, n); // 暖身、正确性基线，不计时。
        require(col_sum(a, n) == expected, "暖身核对失败");
        std::vector<double> rows, cols;
        for (int i = 0; i < 20; ++i) {
            // 交替顺序减轻固定先后次序偏差；不宣称完全消除系统噪声。
            if (i % 2 == 0) {
                rows.push_back(measure([&] { return row_sum(a, n); }, expected));
                cols.push_back(measure([&] { return col_sum(a, n); }, expected));
            } else {
                cols.push_back(measure([&] { return col_sum(a, n); }, expected));
                rows.push_back(measure([&] { return row_sum(a, n); }, expected));
            }
        }
        std::cout << "checksum=" << expected << " samples_per_method=20\n";
        report("row", rows, a.size());
        report("column", cols, a.size());
        return 0; // 不断言某一种遍历必定更快。
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

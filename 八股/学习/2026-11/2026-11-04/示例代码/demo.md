# D16 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
#include <algorithm>
#include <cstddef>
#include <iostream>
#include <string>
#include <vector>

// 参数前提：values 升序。错误开关仅演示闭区间与半开区间混淆，不触发UB。
std::size_t count_equal(const std::vector<int>& values, int key, bool buggy) {
    const auto first = std::lower_bound(values.begin(), values.end(), key);
    const auto last = std::upper_bound(values.begin(), values.end(), key);
    const auto count = static_cast<std::size_t>(last - first);
    return buggy ? count + 1 : count;  // 教学逻辑错误：不应加1
}

struct Case {
    std::vector<int> values;
    int key;
    std::size_t expected;  // 从题意人工给出，不复制待测实现
};

int main(int argc, char* argv[]) {
    const bool buggy = argc > 1 && std::string(argv[1]) == "--buggy";
    const std::vector<Case> cases{
        {{}, 4, 0}, {{1, 4, 4, 7}, 4, 2},
        {{4, 4, 4}, 4, 3}, {{1, 3, 7}, 4, 0}
    };
    std::size_t passed = 0;
    for (const Case& test : cases) {
        const auto actual = count_equal(test.values, test.key, buggy);
        if (actual != test.expected) {
            std::cerr << "FAIL case=" << passed
                      << " expected=" << test.expected << " actual=" << actual << '\n';
            return 1;  // 失败进程状态可被 CTest 捕获
        }
        ++passed;
    }
    std::cout << "PASS " << passed << '/' << cases.size() << '\n';
    return 0;
}
```

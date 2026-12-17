```cpp
#include <charconv>
#include <iostream>
#include <stdexcept>
#include <string_view>
#include <system_error>

int parse_capacity(std::string_view text) {
    int value = 0;
    // string_view 只借用 argv 的字符，使用期间 argv 仍存活。
    const auto result = std::from_chars(text.data(), text.data() + text.size(), value);
    if (result.ec != std::errc{} || result.ptr != text.data() + text.size()
        || value < 1 || value > 4096)
        throw std::invalid_argument("capacity 必须为1到4096的完整十进制整数");
    return value;
}

int main(int argc, char* argv[]) {
    try {
        int capacity = 32; // 明确默认值，没有隐藏环境变量优先级。
        if (argc == 3 && std::string_view(argv[1]) == "--capacity") {
            capacity = parse_capacity(argv[2]);
        } else if (argc != 1) {
            throw std::invalid_argument("用法: lesson36 [--capacity N]");
        }
        std::cout << "version=1 capacity=" << capacity << '\n';
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "config_error: " << e.what() << '\n';
        return 2; // 配置错误与正常启动的进程状态不同。
    }
}
```

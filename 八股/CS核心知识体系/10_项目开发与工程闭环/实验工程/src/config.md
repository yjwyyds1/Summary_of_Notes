# config.cpp

完整源码镜像（包含全部中文注释）。修改源码后运行 `./sync_mirrors.ps1 -Update`，检查用 `./sync_mirrors.ps1`。

```cpp
#include "config.hpp"
#include <charconv>
#include <system_error>

namespace lab {
ConfigResult parse_config(const std::vector<std::string>& args) {
    ConfigResult result;
    if (args.size() == 1 && args[0] == "--help") {
        result.ok = true;
        result.help = true;
        return result;
    }
    bool cap_seen = false, history_seen = false, log_seen = false;
    for (std::size_t i = 0; i < args.size(); i += 2) {
        if (i + 1 >= args.size()) { result.error = "missing option value"; return result; }
        const auto& option = args[i];
        const auto& value = args[i + 1];
        if (option == "--cap" || option == "--history") {
            bool& seen = option == "--cap" ? cap_seen : history_seen;
            std::size_t number = 0;
            if (seen || value.empty() || value[0] < '1' || value[0] > '9') {
                result.error = "invalid or repeated capacity option"; return result;
            }
            const auto converted = std::from_chars(value.data(), value.data() + value.size(), number);
            if (converted.ec != std::errc{} || converted.ptr != value.data() + value.size() ||
                number == 0 || number > max_capacity) {
                result.error = "capacity must be decimal 1..100000"; return result;
            }
            seen = true;
            (option == "--cap" ? result.config.cap : result.config.history) = number;
        } else if (option == "--log-level") {
            if (log_seen || (value != "info" && value != "error")) {
                result.error = "invalid or repeated log level"; return result;
            }
            log_seen = true;
            result.config.info_log = value == "info";
        } else {
            // 不回显未知参数，避免把误传的敏感信息写进诊断日志。
            result.error = "unknown option"; return result;
        }
    }
    result.ok = true;
    return result;
}
} // namespace lab
```

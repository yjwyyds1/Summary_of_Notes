# D30 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
// D30，C++17：先校验候选配置，再整体替换；单行 JSON 日志转义不可信字段。
#include <charconv>
#include <iostream>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <system_error>
#include <utility>
#include <vector>

struct Config { unsigned timeout_ms = 40, max_pending = 8; };
struct LoadResult {
    std::optional<Config> value;
    std::string field, code; // 预期的校验失败走结果值，避免丢失字段上下文。
};
LoadResult load(const std::vector<std::pair<std::string, std::string>>& entries) {
    Config candidate;
    bool timeout_seen = false, pending_seen = false;
    for (const auto& entry : entries) {
        unsigned number = 0;
        const auto& text = entry.second;
        const auto parsed = std::from_chars(text.data(), text.data() + text.size(), number);
        if (parsed.ec != std::errc{} || parsed.ptr != text.data() + text.size())
            return {std::nullopt, entry.first, "invalid_integer"};
        if (entry.first == "timeout_ms") {
            if (timeout_seen) return {std::nullopt, entry.first, "duplicate_key"};
            if (number == 0 || number > 60000) return {std::nullopt, entry.first, "range"};
            timeout_seen = true;
            candidate.timeout_ms = number;
        } else if (entry.first == "max_pending") {
            if (pending_seen) return {std::nullopt, entry.first, "duplicate_key"};
            if (number == 0 || number > 65536) return {std::nullopt, entry.first, "range"};
            pending_seen = true;
            candidate.max_pending = number;
        } else return {std::nullopt, entry.first, "unknown_key"};
    }
    return {candidate, "", ""}; // 缺项使用显式默认值；本函数不触碰运行中配置。
}
std::string quote(const std::string& text) {
    std::string result = "\"";
    constexpr char hex[] = "0123456789abcdef";
    for (unsigned char ch : text) {
        if (ch == '"' || ch == '\\') { result += '\\'; result += static_cast<char>(ch); }
        else if (ch < 0x20) {
            result += "\\u00";
            result += hex[ch >> 4];
            result += hex[ch & 15]; // 换行、制表、NUL 都不能原样进入 JSON 字符串。
        } else result += static_cast<char>(ch); // 调用者须保证非 ASCII 内容是合法 UTF-8。
    }
    return result + '"';
}
bool log_error(std::ostream& out, const std::string& field, const std::string& code) {
    // 固定结构；只记录允许的上下文字段，不输出原始配置值或凭证。
    out << "{\"level\":\"error\",\"event\":\"config_rejected\",\"request_id\":\"reload-1\","
        << "\"field\":" << quote(field) << ",\"code\":" << quote(code)
        << ",\"elapsed_ms\":3}\n"; // 3 是注入的演示耗时，不是假称真实测量。
    return static_cast<bool>(out); // 写出失败交给上层策略，不能无条件报成功。
}

int main() {
    try {
        Config active;
        auto good = load({{"timeout_ms", "100"}, {"max_pending", "16"}});
        if (!good.value) throw std::logic_error("valid config rejected");
        active = *good.value; // 本例单线程；并发热更还须 D21 的锁或不可变快照。
        auto bad = load({{"timeout_ms", "200"}, {"max_pending", "16x"}});
        if (bad.value) active = *bad.value;
        if (bad.value || active.timeout_ms != 100 || active.max_pending != 16)
            throw std::logic_error("partial config applied");
        if (load({{"timeout_ms", "0"}}).value ||
            load({{"timeout_ms", "1"}, {"timeout_ms", "2"}}).value ||
            load({{"unknown", "1"}}).value || load({{"max_pending", "-1"}}).value)
            throw std::logic_error("invalid config accepted");
        const auto escaped = quote("a\n\"\\");
        if (escaped != "\"a\\u000a\\\"\\\\\"") throw std::logic_error("escaping failed");
        std::ostringstream log;
        if (!log_error(log, bad.field, bad.code)) throw std::runtime_error("log failed");
        const auto line = log.str();
        if (line.find('\n') != line.size() - 1) throw std::logic_error("multiline log");
        std::cout << line;
        std::cout << "active_timeout=100 active_pending=16 escape=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

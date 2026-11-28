# cli.cpp

完整源码镜像（包含全部中文注释）。修改源码后运行 `./sync_mirrors.ps1 -Update`，检查用 `./sync_mirrors.ps1`。

```cpp
#include "config.hpp"
#include "kv.hpp"
#include <exception>
#include <iostream>
#include <string>
#include <vector>

namespace {
// 最多保留 max_line+1 字节；超长行继续消耗到换行，避免拆成第二条命令。
bool read_line(std::istream& input, std::string& line, bool& too_long) {
    line.clear();
    too_long = false;
    bool received = false;
    char c = 0;
    while (input.get(c)) {
        received = true;
        if (c == '\n') break;
        if (line.size() < lab::max_line + 1) line.push_back(c);
        else too_long = true;
    }
    // 传输层接受 CRLF；核心解析器本身不容忍 CR 或其他控制字符。
    if (!line.empty() && line.back() == '\r') line.pop_back();
    too_long = too_long || line.size() > lab::max_line;
    return received;
}

void log_result(const lab::Result& result, bool info_log) {
    const bool error = result.code != lab::Code::ok;
    if (!error && !info_log) return;
    // 只记录已验证的 request id 和枚举；不记录 key、value、原始坏输入。
    std::cerr << "level=" << (error ? "error" : "info")
              << " event=request request_id=" << result.id
              << " code=" << lab::code_name(result.code)
              << " replayed=" << (result.replayed ? 1 : 0) << '\n';
}
} // namespace

int main(int argc, char** argv) {
    try {
        std::vector<std::string> args;
        for (int i = 1; i < argc; ++i) args.emplace_back(argv[i]);
        const auto parsed_config = lab::parse_config(args);
        if (!parsed_config.ok) {
            std::cerr << "level=error event=config reason=" << parsed_config.error << '\n';
            return 2;
        }
        if (parsed_config.help) {
            std::cout << "Usage: kv_cli [--cap 1..100000] [--history 1..100000] "
                         "[--log-level info|error]\n"
                         "Commands: id SET key value | id GET key | id DELETE key\n"
                         "Memory only. Data and request history are lost on restart.\n";
            return std::cout ? 0 : 3;
        }
        const auto& config = parsed_config.config;
        lab::Store store(config);
        if (config.info_log)
            std::cerr << "level=info event=start cap=" << config.cap
                      << " history=" << config.history << " storage=memory\n";
        int exit_code = 0;
        std::string line;
        bool too_long = false;
        while (read_line(std::cin, line, too_long)) {
            lab::Result result;
            if (!too_long) {
                auto request = lab::parse(line);
                if (request) result = store.apply(*request);
            }
            std::cout << lab::render(result) << '\n';
            log_result(result, config.info_log);
            if (result.code != lab::Code::ok) exit_code = 1;
            if (!std::cout || !std::cerr) return 3;
        }
        if (std::cin.bad() || !std::cout || !std::cerr) return 3;
        return exit_code;
    } catch (const std::exception&) {
        // 意外异常结束进程；固定消息避免间接泄露请求载荷。
        std::cerr << "level=error event=fatal reason=internal_failure\n";
        return 3;
    }
}
```

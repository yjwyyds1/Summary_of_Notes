# kv.hpp

完整源码镜像（包含全部中文注释）。修改源码后运行 `./sync_mirrors.ps1 -Update`，检查用 `./sync_mirrors.ps1`。

```cpp
#pragma once

#include <cstddef>
#include <functional>
#include <optional>
#include <string>
#include <string_view>
#include <unordered_map>

namespace lab {
constexpr std::size_t max_line = 512;
constexpr std::size_t max_id = 32;
constexpr std::size_t max_key = 64;
constexpr std::size_t max_value = 256;
constexpr std::size_t max_capacity = 100000;

enum class Verb { set, get, erase };
enum class Code { ok, not_found, invalid, conflict, capacity, history_full, fault };

// 请求拥有字符串；不会借用 CLI 下一次读取就覆盖的缓冲区。
struct Request {
    std::string id;
    Verb verb = Verb::get;
    std::string key;
    std::string value;
};

struct Result {
    std::string id = "-";
    Code code = Code::invalid;
    std::optional<std::string> value;
    bool replayed = false;
};

struct Config {
    std::size_t cap = 128;
    std::size_t history = 1024;
    bool info_log = true;
};

// 严格解析：单个 ASCII 空格、固定字段数、大写操作名、不接受隐式尾部。
std::optional<Request> parse(std::string_view line);
bool valid(const Request& request);
const char* code_name(Code code) noexcept;
std::string render(const Result& result);

// 单线程核心；需要并发时必须在整个 apply 外串行化，而非仅锁一个 map。
class Store {
public:
    // gate 返回 false 模拟“提交前故障”；无回调时不注入故障。
    using CommitGate = std::function<bool()>;
    explicit Store(Config config = {}, CommitGate gate = {});
    Result apply(const Request& request);
    std::size_t size() const noexcept { return data_.size(); }
    std::size_t history_size() const noexcept { return history_.size(); }

private:
    struct Record { Request request; Result result; };
    Config config_;
    CommitGate gate_;
    std::unordered_map<std::string, std::string> data_;
    std::unordered_map<std::string, Record> history_;
};
} // namespace lab
```

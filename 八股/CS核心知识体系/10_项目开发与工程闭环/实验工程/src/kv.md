# kv.cpp

完整源码镜像（包含全部中文注释）。修改源码后运行 `./sync_mirrors.ps1 -Update`，检查用 `./sync_mirrors.ps1`。

```cpp
#include "kv.hpp"
#include <array>
#include <stdexcept>
#include <utility>

namespace lab {
namespace {
bool token(std::string_view text, std::size_t limit, bool id = false) {
    if (text.empty() || text.size() > limit) return false;
    for (unsigned char c : text) {
        if (c < 33 || c > 126) return false;
        if (id && !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                    (c >= '0' && c <= '9') || c == '_' || c == '-')) return false;
    }
    return true;
}
bool same_payload(const Request& a, const Request& b) {
    return a.verb == b.verb && a.key == b.key && a.value == b.value;
}
} // namespace

bool valid(const Request& request) {
    if (!token(request.id, max_id, true) || !token(request.key, max_key)) return false;
    switch (request.verb) {
    case Verb::set: return token(request.value, max_value);
    case Verb::get:
    case Verb::erase: return request.value.empty();
    }
    return false;
}

std::optional<Request> parse(std::string_view line) {
    if (line.empty() || line.size() > max_line) return std::nullopt;
    std::array<std::string_view, 4> fields{};
    std::size_t count = 0;
    std::size_t start = 0;
    for (std::size_t pos = 0; pos <= line.size(); ++pos) {
        if (pos == line.size() || line[pos] == ' ') {
            if (pos == start || count == fields.size()) return std::nullopt;
            fields[count++] = line.substr(start, pos - start);
            start = pos + 1;
        }
    }
    if (count < 3) return std::nullopt;
    Request request{std::string(fields[0]), Verb::get, std::string(fields[2]), {}};
    if (fields[1] == "SET" && count == 4) {
        request.verb = Verb::set;
        request.value = fields[3];
    } else if (fields[1] == "GET" && count == 3) {
        request.verb = Verb::get;
    } else if (fields[1] == "DELETE" && count == 3) {
        request.verb = Verb::erase;
    } else {
        return std::nullopt;
    }
    if (!valid(request)) return std::nullopt;
    return request;
}

const char* code_name(Code code) noexcept {
    switch (code) {
    case Code::ok: return "OK";
    case Code::not_found: return "NOT_FOUND";
    case Code::invalid: return "INVALID";
    case Code::conflict: return "CONFLICT";
    case Code::capacity: return "CAPACITY";
    case Code::history_full: return "HISTORY_FULL";
    case Code::fault: return "FAULT";
    }
    return "INVALID";
}

std::string render(const Result& result) {
    return result.id + '\t' + code_name(result.code) + '\t' +
        result.value.value_or("-") + "\treplayed=" + (result.replayed ? "1" : "0");
}

Store::Store(Config config, CommitGate gate) : config_(config), gate_(std::move(gate)) {
    if (config.cap == 0 || config.cap > max_capacity ||
        config.history == 0 || config.history > max_capacity)
        throw std::invalid_argument("capacity out of range");
}

Result Store::apply(const Request& request) {
    if (!valid(request)) return {};
    auto found = history_.find(request.id);
    if (found != history_.end()) {
        if (!same_payload(request, found->second.request))
            return {request.id, Code::conflict, std::nullopt, false};
        auto result = found->second.result;
        result.replayed = true;
        return result;
    }
    if (history_.size() >= config_.history)
        return {request.id, Code::history_full, std::nullopt, false};

    // 教学取舍：在副本上完成数据与去重记录，再统一提交。
    // 分配失败或 gate 拒绝时原状态不变；代价是每个新请求 O(N+H) 拷贝。
    auto next_data = data_;
    auto next_history = history_;
    Result result{request.id, Code::ok, std::nullopt, false};
    auto item = next_data.find(request.key);
    switch (request.verb) {
    case Verb::set:
        if (item == next_data.end() && next_data.size() >= config_.cap)
            result.code = Code::capacity;
        else
            next_data.insert_or_assign(request.key, request.value);
        break;
    case Verb::get:
        if (item == next_data.end()) result.code = Code::not_found;
        else result.value = item->second;
        break;
    case Verb::erase:
        if (item == next_data.end()) result.code = Code::not_found;
        else next_data.erase(item);
        break;
    }
    next_history.emplace(request.id, Record{request, result});
    if (gate_ && !gate_()) return {request.id, Code::fault, std::nullopt, false};
    // 默认 allocator/hash 下两个 swap 不抛异常；核心必须单线程使用。
    data_.swap(next_data);
    history_.swap(next_history);
    return result;
}
} // namespace lab
```

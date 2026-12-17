# D29 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
// D29，C++17：DNS 缓存与身份门禁为模型，HTTP 只解析固定的教学子集。
// 不进行 DNS 查询、不建立 socket、不做 TLS 加密或证书链验证。
#include <charconv>
#include <iostream>
#include <optional>
#include <stdexcept>
#include <string>
#include <system_error>

struct DnsEntry {
    std::string address;
    int expires_ms;
    std::optional<std::string> lookup(int now_ms) const {
        if (now_ms >= expires_ms) return std::nullopt;
        return address; // 返回拥有数据的副本，不借用可能失效的缓存节点。
    }
};
std::string request(bool connected, bool trusted_chain, bool hostname_match) {
    if (!connected || !trusted_chain || !hostname_match)
        throw std::runtime_error("HTTPS identity gate failed");
    // 固定域名与路径，不把用户输入直接拼进头字段。
    return "GET /health HTTP/1.1\r\nHost: example.test\r\nConnection: close\r\n\r\n";
}
class SmallResponse {
    std::string bytes_;
    std::optional<std::size_t> body_start_;
    std::size_t length_ = 0;
public:
    void feed(const std::string& part) {
        if (part.size() > 512 - bytes_.size()) throw std::length_error("response cap");
        bytes_ += part;
        if (!body_start_) {
            const auto end = bytes_.find("\r\n\r\n");
            if (end == std::string::npos) return; // 头未到齐，不能猜正文起点。
            const std::string prefix = "HTTP/1.1 200 OK\r\nContent-Length: ";
            if (bytes_.compare(0, prefix.size(), prefix) != 0 || end <= prefix.size())
                throw std::runtime_error("unsupported response grammar");
            const char* first = bytes_.data() + prefix.size();
            const char* last = bytes_.data() + end;
            auto parsed = std::from_chars(first, last, length_);
            if (parsed.ec != std::errc{} || parsed.ptr != last || length_ > 64)
                throw std::runtime_error("invalid length or unsupported headers");
            body_start_ = end + 4; // optional 表示头解析状态，而非用 0 猜测。
        }
        if (bytes_.size() - *body_start_ > length_)
            throw std::runtime_error("unexpected extra bytes");
    }
    std::string finish() const {
        if (!body_start_ || bytes_.size() - *body_start_ != length_)
            throw std::runtime_error("incomplete HTTP response");
        return bytes_.substr(*body_start_, length_);
    }
};

int main() {
    try {
        DnsEntry cache{"192.0.2.1", 100}; // 文档示例地址；不尝试连接。
        if (!cache.lookup(99) || cache.lookup(100)) throw std::logic_error("TTL failed");
        bool blocked = false;
        try { (void)request(true, true, false); }
        catch (const std::runtime_error&) { blocked = true; }
        const auto outgoing = request(true, true, true);
        SmallResponse response;
        response.feed("HTTP/1.1 200 OK\r\nContent-Len");
        response.feed("gth: 2\r\n\r\nO");
        response.feed("K");
        bool truncated = false;
        try {
            SmallResponse bad;
            bad.feed("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nO");
            (void)bad.finish();
        } catch (const std::runtime_error&) { truncated = true; }
        if (!blocked || !truncated || outgoing.empty() || response.finish() != "OK")
            throw std::logic_error("layer contract failed");
        std::cout << "dns_expired=1 identity_blocked=1 body=OK truncated=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

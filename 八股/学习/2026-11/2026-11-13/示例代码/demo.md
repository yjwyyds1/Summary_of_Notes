# D25 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
// D25，C++17，纯内存分帧器；没有 socket，输入切片模拟任意 TCP 接收边界。
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

std::string encode(const std::string& body) {
    if (body.size() > 8) throw std::length_error("frame too large");
    // 长度是字节数；两字节无符号大端，后跟正文；空消息也合法。
    std::string wire;
    wire.push_back(static_cast<char>((body.size() >> 8) & 0xff));
    wire.push_back(static_cast<char>(body.size() & 0xff));
    wire += body;
    return wire;
}

class Decoder {
    unsigned header_bytes_ = 0;
    std::uint16_t length_ = 0;
    std::string body_;
    bool failed_ = false;
public:
    std::vector<std::string> messages;
    void feed(const std::string& bytes) {
        if (failed_) throw std::runtime_error("decoder failed");
        for (unsigned char byte : bytes) { // 避免 char 的符号扩展。
            if (header_bytes_ < 2) {
                length_ = static_cast<std::uint16_t>((length_ << 8) | byte);
                ++header_bytes_;
                if (header_bytes_ != 2) continue;
                if (length_ > 8) { // 在按声明长度分配或等待正文之前检查。
                    failed_ = true;
                    throw std::length_error("frame too large");
                }
                if (length_ != 0) continue;
            } else {
                body_.push_back(static_cast<char>(byte));
                if (body_.size() != length_) continue;
            }
            messages.push_back(body_); // 长度为 0 或正文已完整，恰好提交一帧。
            body_.clear();
            header_bytes_ = 0;
            length_ = 0; // 同一 feed 剩余字节继续作为下一帧解析。
        }
    }
    void finish() const {
        if (failed_ || header_bytes_ != 0)
            throw std::runtime_error("truncated or invalid frame");
    }
};

int main() {
    try {
        const std::string wire = encode("cat") + encode("");
        // 穷举每个二段切分点，包括空切片；结果应与输入分块无关。
        for (std::size_t split = 0; split <= wire.size(); ++split) {
            Decoder decoder;
            decoder.feed(wire.substr(0, split));
            decoder.feed(wire.substr(split));
            decoder.finish();
            if (decoder.messages != std::vector<std::string>{"cat", ""})
                throw std::logic_error("split changes messages");
        }
        Decoder bytewise;
        for (char byte : wire) bytewise.feed(std::string(1, byte));
        bytewise.finish();
        bool truncated = false, oversized = false;
        try {
            Decoder bad;
            bad.feed(encode("cat").substr(0, 4));
            bad.finish();
        } catch (const std::runtime_error&) { truncated = true; }
        try {
            Decoder bad;
            bad.feed(std::string("\0\x09", 2));
        } catch (const std::length_error&) { oversized = true; }
        Decoder boundary;
        boundary.feed(encode(std::string(8, 'x')));
        boundary.finish();
        if (!truncated || !oversized || boundary.messages.size() != 1)
            throw std::logic_error("boundary test failed");
        std::cout << "splits=8 messages=2 truncated=1 oversized=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

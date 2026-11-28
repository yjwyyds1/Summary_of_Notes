# D26 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
// D26，C++17：确定性脚本模拟短收发、EINTR、EAGAIN、EOF 和 reset。
// 此文件没有创建真实 socket，枚举不是系统 errno，不能据此宣称 Linux 网络实测。
#include <algorithm>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

enum class Kind { progress, interrupted, would_block, eof, reset };
struct Step { Kind kind; std::string bytes; std::size_t quota = 0; };

std::string send_script(const std::string& message, const std::vector<Step>& script) {
    std::size_t offset = 0;
    std::string accepted;
    for (const auto& step : script) {
        if (offset == message.size()) break;
        if (step.kind == Kind::interrupted) continue; // 尚无进展，保留偏移重试。
        if (step.kind == Kind::would_block) continue; // 模拟等待后续可写机会。
        if (step.kind != Kind::progress) throw std::runtime_error("send failed");
        const auto n = std::min(step.quota, message.size() - offset);
        if (n == 0) throw std::runtime_error("send made no progress");
        accepted.append(message, offset, n);
        offset += n; // 只能推进实际接纳的字节，不能推进请求长度。
    }
    if (offset != message.size()) throw std::runtime_error("send script exhausted");
    return accepted; // 只代表模拟本地接纳，不代表服务端业务已经成功。
}

std::string receive_script(const std::vector<Step>& script) {
    std::string buffer;
    for (const auto& step : script) {
        if (step.kind == Kind::interrupted || step.kind == Kind::would_block) continue;
        if (step.kind == Kind::reset) throw std::runtime_error("connection reset");
        if (step.kind == Kind::progress) {
            if (buffer.size() + step.bytes.size() > 10)
                throw std::length_error("receive limit");
            buffer += step.bytes;
            continue;
        }
        // 本课只接收一帧：D25 的两字节长度头，正文最大 8 字节。
        if (buffer.size() < 2) throw std::runtime_error("EOF in header");
        const auto length = (static_cast<unsigned char>(buffer[0]) << 8)
                          | static_cast<unsigned char>(buffer[1]);
        if (length > 8 || buffer.size() != static_cast<std::size_t>(2 + length))
            throw std::runtime_error("EOF with incomplete or extra frame");
        return buffer.substr(2);
    }
    throw std::runtime_error("missing EOF"); // 脚本耗尽不偷偷当正常关闭。
}

int main() {
    try {
        const std::vector<Step> send_steps{
            {Kind::progress, "", 2}, {Kind::interrupted, "", 0},
            {Kind::would_block, "", 0}, {Kind::progress, "", 99}};
        const auto sent = send_script("PING", send_steps);
        // 发送偏移到达末尾意味着应用发送缓冲区排空，模拟 shutdown(SHUT_WR)。
        const bool write_half_closed = sent.size() == 4;
        const std::vector<Step> receive_steps{
            {Kind::progress, std::string("\0\4P", 3), 0},
            {Kind::would_block, "", 0}, {Kind::interrupted, "", 0},
            {Kind::progress, "ONG", 0}, {Kind::eof, "", 0}};
        const auto body = receive_script(receive_steps); // 半关闭后仍能接收响应。
        bool truncated = false, reset = false;
        try {
            (void)receive_script({{Kind::progress, std::string("\0\4P", 3), 0},
                                  {Kind::eof, "", 0}});
        } catch (const std::runtime_error&) { truncated = true; }
        try { (void)receive_script({{Kind::reset, "", 0}}); }
        catch (const std::runtime_error&) { reset = true; }
        if (!write_half_closed || sent != "PING" || body != "PONG" || !truncated || !reset)
            throw std::logic_error("transport state failed");
        std::cout << "sent=PING response=PONG half_close=1 truncated=1 reset=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

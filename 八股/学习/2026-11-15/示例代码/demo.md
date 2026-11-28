# D27 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
// D27，C++17：单线程、确定性就绪事件模拟；不是 poll/epoll 的封装或实测。
#include <algorithm>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

enum class ReadKind { data, again, eof };
struct Read { ReadKind kind; std::string bytes; };
struct Event { unsigned generation; bool readable; bool writable; };
struct Connection {
    unsigned generation = 7; // 逻辑连接代数，不能只用可复用的 fd 数字。
    bool read_eof = false, closed = false, want_write = false;
    std::string pending, sent;
    std::size_t offset = 0, next_read = 0;
    std::vector<Read> reads{{ReadKind::data, "a"}, {ReadKind::data, "b"},
                            {ReadKind::again, ""}, {ReadKind::eof, ""}};
};

void readable(Connection& connection) {
    // 每次就绪都读到 again；真实非阻塞 socket 对应读到 EAGAIN。
    while (!connection.read_eof) {
        if (connection.next_read == connection.reads.size())
            throw std::logic_error("read script exhausted");
        const auto& result = connection.reads[connection.next_read++];
        if (result.kind == ReadKind::again) break;
        if (result.kind == ReadKind::eof) {
            connection.read_eof = true;
            break; // EOF 后不再读，但已经排队的回声仍需发送。
        }
        connection.pending += result.bytes;
        connection.want_write = true;
    }
}
void writable(Connection& connection) {
    if (!connection.want_write) return;
    const auto n = std::min<std::size_t>(1, connection.pending.size() - connection.offset);
    connection.sent.append(connection.pending, connection.offset, n);
    connection.offset += n; // 模拟每轮只能短写 1 字节。
    if (connection.offset == connection.pending.size()) {
        connection.pending.clear();
        connection.offset = 0;
        connection.want_write = false; // 无待发数据，取消可写订阅，避免空转。
    }
}

int main() {
    try {
        Connection connection;
        const std::vector<Event> events{
            {7, true, false}, {7, false, true}, {6, true, true},
            {7, true, false}, {7, false, true}};
        int stale = 0;
        for (const auto& event : events) {
            if (event.generation != connection.generation) { ++stale; continue; }
            if (connection.closed) continue;
            if (event.readable && !connection.read_eof) readable(connection);
            if (event.writable) writable(connection);
            if (connection.read_eof && !connection.want_write) connection.closed = true;
        }
        if (connection.sent != "ab" || !connection.closed || connection.want_write || stale != 1)
            throw std::logic_error("event state failed");
        std::cout << "sent=ab stale=1 closed=1 write_interest=0\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

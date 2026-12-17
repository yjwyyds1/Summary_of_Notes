# D28 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
// D28，C++17：字节水位、单调逻辑时钟、有限重试；无 socket、无真实等待。
#include <chrono>
#include <iostream>
#include <optional>
#include <stdexcept>

using Millis = std::chrono::milliseconds; // duration 表示时长，本例也用作从启动起的逻辑刻度。
class Outbox {
    std::size_t bytes_ = 0;
    bool paused_ = false;
public:
    bool admit(std::size_t n) {
        // n > hard - bytes 防止加法溢出；先检查上限，再修改状态。
        if (paused_ || n > 8 - bytes_) return false;
        bytes_ += n;
        if (bytes_ >= 6) paused_ = true; // 高水位暂停新的上游任务。
        return true;
    }
    void drained(std::size_t n) {
        if (n > bytes_) throw std::logic_error("drain beyond pending bytes");
        bytes_ -= n;
        if (bytes_ <= 2) paused_ = false; // 低水位恢复，避免临界点反复开关。
    }
    std::size_t bytes() const { return bytes_; }
    bool paused() const { return paused_; }
};
class Budget {
    Millis started_{0}, progress_{0};
public:
    void progress(Millis now) { progress_ = now; } // 仅在实际推进字节时刷新。
    bool expired(Millis now) const {
        return now - started_ >= Millis{100} || now - progress_ >= Millis{40};
    }
};
std::optional<Millis> retry_delay(unsigned attempt, bool idempotent) {
    if (!idempotent || attempt >= 3) return std::nullopt;
    // attempt 先限界再移位；生产中再叠加有界随机抖动与总截止时间。
    return Millis{10 * (1 << attempt)};
}

int main() {
    try {
        Outbox outbox;
        if (!outbox.admit(3) || !outbox.admit(3) || !outbox.paused() || outbox.admit(1))
            throw std::logic_error("high water failed");
        outbox.drained(4); // 从 6 降到 2，恢复接纳。
        if (outbox.paused() || outbox.admit(7) || outbox.bytes() != 2)
            throw std::logic_error("low water/hard limit failed");
        Budget budget;
        budget.progress(Millis{10});
        if (budget.expired(Millis{49}) || !budget.expired(Millis{50}))
            throw std::logic_error("idle deadline failed");
        budget.progress(Millis{90});
        if (!budget.expired(Millis{100})) throw std::logic_error("total deadline extended");
        int total_delay = 0;
        for (unsigned attempt = 0; attempt < 3; ++attempt) {
            auto delay = retry_delay(attempt, true);
            if (!delay) throw std::logic_error("missing retry");
            total_delay += static_cast<int>(delay->count());
        }
        if (retry_delay(3, true) || retry_delay(0, false) || total_delay != 70)
            throw std::logic_error("unbounded/unsafe retry");
        std::cout << "pending=2 resumed=1 timeout=1 retry_delays=10,20,40\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

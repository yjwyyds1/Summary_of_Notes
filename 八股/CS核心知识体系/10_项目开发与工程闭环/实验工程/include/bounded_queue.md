# bounded_queue.hpp

完整源码镜像（包含全部中文注释）。修改源码后运行 `./sync_mirrors.ps1 -Update`，检查用 `./sync_mirrors.ps1`。

```cpp
#pragma once
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <deque>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <type_traits>
#include <utility>

namespace lab {
enum class QueueStatus { ok, timeout, closed };
template<class T> struct PopResult {
    QueueStatus status;
    std::optional<T> value;
};
template<class T> class bounded_queue {
public:
    using Clock = std::chrono::steady_clock;
    // pop 移出元素后不允许因 T 的移动构造抛异常而丢失已接受的任务。
    static_assert(std::is_nothrow_move_constructible<T>::value,
                  "T must be nothrow move constructible");
    explicit bounded_queue(std::size_t capacity) : capacity_(capacity) {
        if (capacity == 0) throw std::invalid_argument("queue capacity must be positive");
    }
    bounded_queue(const bounded_queue&) = delete;
    bounded_queue& operator=(const bounded_queue&) = delete;

    // 按值接收意味着即使 timeout/closed，调用方移入的对象也已被消耗。
    QueueStatus push_until(T value, Clock::time_point deadline) {
        std::unique_lock<std::mutex> lock(mutex_);
        if (!not_full_.wait_until(lock, deadline, [this] {
                return closed_ || items_.size() < capacity_;
            })) return QueueStatus::timeout;
        if (closed_) return QueueStatus::closed;
        try {
            items_.push_back(std::move(value));
        } catch (...) {
            // 分配失败没有占用槽位，接力唤醒其他生产者后继续传播异常。
            not_full_.notify_one();
            throw;
        }
        lock.unlock();
        not_empty_.notify_one();
        return QueueStatus::ok;
    }

    PopResult<T> pop_until(Clock::time_point deadline) {
        std::unique_lock<std::mutex> lock(mutex_);
        if (!not_empty_.wait_until(lock, deadline, [this] {
                return closed_ || !items_.empty();
            })) return {QueueStatus::timeout, std::nullopt};
        // 先判断数据：close 后仍能把已入队数据取完（draining）。
        if (items_.empty()) return {QueueStatus::closed, std::nullopt};
        T value = std::move(items_.front());
        items_.pop_front();
        lock.unlock();
        not_full_.notify_one();
        return {QueueStatus::ok, std::move(value)};
    }

    void close() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            closed_ = true;
        }
        // 两类等待者都要唤醒；通知不是状态，closed_ 才是持久状态。
        not_full_.notify_all();
        not_empty_.notify_all();
    }
    // 析构之前，拥有者必须 close 并 join 全部使用该队列的线程。
private:
    const std::size_t capacity_;
    std::mutex mutex_;
    std::condition_variable not_full_;
    std::condition_variable not_empty_;
    std::deque<T> items_;
    bool closed_ = false;
};
} // namespace lab
```

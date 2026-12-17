```cpp
#include <condition_variable>
#include <cstddef>
#include <deque>
#include <exception>
#include <iostream>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <thread>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
class Queue {
public:
    explicit Queue(std::size_t cap) : cap_(cap) {
        if (cap == 0) throw std::invalid_argument("容量必须非零");
    }
    bool push(int value) {
        std::unique_lock<std::mutex> lock(mutex_);
        not_full_.wait(lock, [&] { return closed_ || items_.size() < cap_; });
        if (closed_) return false;
        items_.push_back(value); // int 拷贝安全；分配异常仍会传播。
        lock.unlock();
        not_empty_.notify_one();
        return true;
    }
    std::optional<int> pop() {
        std::unique_lock<std::mutex> lock(mutex_);
        not_empty_.wait(lock, [&] { return closed_ || !items_.empty(); });
        if (items_.empty()) return std::nullopt; // 空且关闭才退出。
        const int value = items_.front();
        items_.pop_front();
        lock.unlock();
        not_full_.notify_one();
        return value;
    }
    void close() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            closed_ = true;
        }
        not_full_.notify_all();
        not_empty_.notify_all(); // 满生产者、空消费者都必须能醒来。
    }
private:
    const std::size_t cap_;
    std::deque<int> items_;
    std::mutex mutex_;
    std::condition_variable not_full_, not_empty_;
    bool closed_ = false;
};

int main() {
    try {
        Queue queue(2);
        require(queue.push(1) && queue.push(2), "准备入队失败");
        int count = 0, sum = 0; // 消费者独写；主线程在 join 后读取。
        std::exception_ptr worker_error;
        std::thread worker([&] {
            try {
                while (auto value = queue.pop()) {
                    ++count;
                    sum += *value;
                }
            } catch (...) {
                worker_error = std::current_exception(); // join 后交还给主线程。
            }
        });
        queue.close(); // 无论消费者是否已经开始等待，状态都被保留。
        worker.join(); // 必须先关闭、再等待线程，最后才能析构队列。
        if (worker_error) std::rethrow_exception(worker_error);
        require(count == 2 && sum == 3, "已接纳任务没有排空");
        require(!queue.push(3) && !queue.pop(), "关闭后仍接单或有残留");
        std::cout << "drained=2 sum=3 joined=1 closed_push=rejected\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

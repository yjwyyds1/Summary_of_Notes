# D22 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
// D22，C++17：容量为 2 的环形队列，close 后拒绝入队、排空后退出。
#include <array>
#include <condition_variable>
#include <exception>
#include <iostream>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <thread>

class Queue {
    std::array<int, 2> data_{}; // 固定存储，不在工作线程中动态分配节点。
    std::size_t head_ = 0, size_ = 0;
    bool closed_ = false;
    std::mutex mutex_;
    std::condition_variable readable_, writable_;
public:
    bool push(int value) {
        std::unique_lock<std::mutex> lock(mutex_);
        writable_.wait(lock, [&] { return closed_ || size_ < data_.size(); });
        if (closed_) return false; // 唤醒后仍要区分关闭与有空位。
        data_[(head_ + size_) % data_.size()] = value;
        ++size_;
        lock.unlock(); // 先提交状态，再让对方竞争锁。
        readable_.notify_one();
        return true;
    }
    std::optional<int> pop() {
        std::unique_lock<std::mutex> lock(mutex_);
        readable_.wait(lock, [&] { return closed_ || size_ != 0; });
        if (size_ == 0) return std::nullopt; // 此时必定已经关闭。
        int value = data_[head_];
        head_ = (head_ + 1) % data_.size();
        --size_;
        lock.unlock();
        writable_.notify_one();
        return value; // 有值与“关闭且空”由 optional 区分。
    }
    void close() {
        {
            std::lock_guard<std::mutex> lock(mutex_);
            closed_ = true; // 幂等：重复关闭不会重新打开或丢弃数据。
        }
        readable_.notify_all();
        writable_.notify_all(); // 两种等待者都必须得到退出机会。
    }
};

int main() {
    try {
        Queue queue;
        int count = 0, sum = 0;
        std::exception_ptr worker_error;
        std::thread consumer([&] {
            try {
                while (auto value = queue.pop()) { // 每次迭代重新取一项。
                    ++count;
                    if (*value != count) throw std::logic_error("FIFO violated");
                    sum += *value;
                }
            } catch (...) {
                worker_error = std::current_exception();
                queue.close(); // 消费失败也必须唤醒可能阻塞的生产者。
            }
        });
        try {
            for (int i = 1; i <= 5; ++i)
                if (!queue.push(i)) throw std::runtime_error("queue closed early");
            queue.close(); // 生产完毕不是直接析构队列。
        } catch (...) {
            queue.close();
            consumer.join();
            throw;
        }
        consumer.join(); // join 前不能读消费者独占的 count、sum、错误槽。
        if (worker_error) std::rethrow_exception(worker_error);
        queue.close();
        if (count != 5 || sum != 15 || queue.push(6) || queue.pop())
            throw std::logic_error("close/drain failed");
        std::cout << "count=" << count << " sum=" << sum << " closed=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

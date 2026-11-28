# D23 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
// D23，C++17：一个工作线程；有界任务队列；排空关闭；future 传值或异常。
#include <condition_variable>
#include <deque>
#include <future>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <utility>

class Worker {
    std::mutex mutex_;
    std::condition_variable ready_;
    std::deque<std::packaged_task<int()>> tasks_;
    bool closed_ = false;
    // 声明顺序决定初始化顺序，线程所用状态必须在 thread 前构造。
    std::thread thread_;
    void run() {
        for (;;) {
            std::packaged_task<int()> task; // 默认态不能执行，随后移入有效任务。
            {
                std::unique_lock<std::mutex> lock(mutex_);
                ready_.wait(lock, [&] { return closed_ || !tasks_.empty(); });
                if (tasks_.empty()) return; // 关闭且排空才能退出。
                task = std::move(tasks_.front()); // 转移结果提供者的所有权。
                tasks_.pop_front();
            }
            task(); // 必须在锁外执行；任务抛出的异常会存进 shared state。
        }
    }
public:
    Worker() : thread_([this] { run(); }) {}
    Worker(const Worker&) = delete;
    Worker& operator=(const Worker&) = delete;
    std::future<int> submit(std::packaged_task<int()> task) {
        auto result = task.get_future(); // 每个 task 只获取一次 future。
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (closed_) throw std::runtime_error("closed");
            if (tasks_.size() == 2) throw std::runtime_error("full");
            tasks_.push_back(std::move(task)); // 成功插入才算接纳任务。
        }
        ready_.notify_one();
        return result; // future 可移动、不可复制，返回后由调用者消费。
    }
    void shutdown() {
        // 只允许拥有者线程调用 shutdown，且不能与另一次 shutdown 并发。
        {
            std::lock_guard<std::mutex> lock(mutex_);
            closed_ = true;
        }
        ready_.notify_all();
        if (thread_.joinable()) thread_.join(); // join 时不持队列锁。
    }
    ~Worker() { shutdown(); } // main 提前抛异常也会停止接纳并等待有限任务。
};

int main() {
    try {
        Worker worker;
        auto good = worker.submit(std::packaged_task<int()>([] { return 42; }));
        auto bad = worker.submit(std::packaged_task<int()>([]() -> int {
            throw std::runtime_error("job failed");
        }));
        worker.shutdown(); // 排空两个已接纳任务，之后结果都已就绪。
        int value = good.get(); // get 取走结果后使普通 future 失效。
        bool caught = false;
        try { (void)bad.get(); }
        catch (const std::runtime_error&) { caught = true; }
        bool rejected = false;
        try {
            (void)worker.submit(std::packaged_task<int()>([] { return 7; }));
        } catch (const std::runtime_error&) { rejected = true; }
        if (value != 42 || !caught || !rejected)
            throw std::logic_error("result/close failed");
        std::cout << "value=" << value << " exception=1 rejected=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

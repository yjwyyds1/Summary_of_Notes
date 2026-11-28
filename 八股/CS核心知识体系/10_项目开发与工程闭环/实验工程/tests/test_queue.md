# test_queue.cpp

完整源码镜像（包含全部中文注释）。修改源码后运行 `./sync_mirrors.ps1 -Update`，检查用 `./sync_mirrors.ps1`。

```cpp
#include "bounded_queue.hpp"
#include <atomic>
#include <chrono>
#include <future>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>

namespace {
using namespace std::chrono_literals;
using Status = lab::QueueStatus;
using Clock = std::chrono::steady_clock;
void check(bool condition, const char* expression, int line) {
    if (!condition) throw std::runtime_error(std::string("line ") +
        std::to_string(line) + ": " + expression);
}
#define CHECK(expr) check(static_cast<bool>(expr), #expr, __LINE__)

void basic() {
    bool threw = false;
    try { lab::bounded_queue<int> bad(0); } catch (const std::invalid_argument&) { threw = true; }
    CHECK(threw);
    lab::bounded_queue<std::unique_ptr<int>> queue(2);
    CHECK(queue.push_until(std::make_unique<int>(7), Clock::now()) == Status::ok);
    CHECK(queue.push_until(std::make_unique<int>(8), Clock::now()) == Status::ok);
    CHECK(queue.push_until(std::make_unique<int>(9), Clock::now() + 10ms) == Status::timeout);
    queue.close();
    queue.close(); // close 幂等，已有任务按 FIFO 排空。
    CHECK(queue.push_until(std::make_unique<int>(9), Clock::now()) == Status::closed);
    auto first = queue.pop_until(Clock::now());
    auto second = queue.pop_until(Clock::now());
    CHECK(first.status == Status::ok && **first.value == 7);
    CHECK(second.status == Status::ok && **second.value == 8);
    CHECK(queue.pop_until(Clock::now()).status == Status::closed);
    lab::bounded_queue<int> empty(1);
    CHECK(empty.pop_until(Clock::now() + 10ms).status == Status::timeout);
}

void wakeups() {
    lab::bounded_queue<int> full(1);
    CHECK(full.push_until(1, Clock::now()) == Status::ok);
    std::promise<void> producer_started;
    auto started = producer_started.get_future();
    auto producer = std::async(std::launch::async, [&] {
        producer_started.set_value();
        return full.push_until(2, Clock::now() + 2s);
    });
    started.wait();
    const bool producer_waiting = producer.wait_for(30ms) == std::future_status::timeout;
    full.close(); // 唤醒满队列上等待的生产者。
    const bool producer_ready = producer.wait_for(1s) == std::future_status::ready;
    const auto producer_result = producer.get();
    CHECK(producer_waiting && producer_ready && producer_result == Status::closed);
    CHECK(full.pop_until(Clock::now()).value == std::optional<int>(1));
    CHECK(full.pop_until(Clock::now()).status == Status::closed);

    lab::bounded_queue<int> empty(1);
    std::promise<void> consumer_started;
    auto consumer_signal = consumer_started.get_future();
    auto consumer = std::async(std::launch::async, [&] {
        consumer_started.set_value();
        return empty.pop_until(Clock::now() + 2s).status;
    });
    consumer_signal.wait();
    const bool consumer_waiting = consumer.wait_for(30ms) == std::future_status::timeout;
    empty.close(); // 空队列上的消费者也必须被唤醒。
    const bool consumer_ready = consumer.wait_for(1s) == std::future_status::ready;
    const auto consumer_result = consumer.get();
    CHECK(consumer_waiting && consumer_ready && consumer_result == Status::closed);

    lab::bounded_queue<int> flowing(1);
    CHECK(flowing.push_until(1, Clock::now()) == Status::ok);
    auto sender = std::async(std::launch::async, [&] {
        return flowing.push_until(2, Clock::now() + 2s);
    });
    CHECK(flowing.pop_until(Clock::now() + 2s).value == std::optional<int>(1));
    CHECK(sender.get() == Status::ok);
    CHECK(flowing.pop_until(Clock::now() + 2s).value == std::optional<int>(2));
    auto receiver = std::async(std::launch::async, [&] {
        return flowing.pop_until(Clock::now() + 2s);
    });
    CHECK(flowing.push_until(3, Clock::now() + 2s) == Status::ok);
    CHECK(receiver.get().value == std::optional<int>(3));
    flowing.close();
}

void worker() {
    // worker 仅处理整数，不与 KV 共享状态，也不是网络线程池。
    lab::bounded_queue<int> queue(3);
    CHECK(queue.push_until(1, Clock::now()) == Status::ok);
    CHECK(queue.push_until(2, Clock::now()) == Status::ok);
    CHECK(queue.push_until(3, Clock::now()) == Status::ok);
    std::atomic<int> count{0};
    std::atomic<int> sum{0};
    std::atomic<bool> timed_out{false};
    std::thread thread([&] {
        while (true) {
            auto item = queue.pop_until(Clock::now() + 2s);
            if (item.status == Status::closed) break;
            if (item.status == Status::timeout) { timed_out = true; break; }
            ++count;
            sum += *item.value;
        }
    });
    // 先拒绝新任务，再排空，再 join，最后才能析构队列。
    queue.close();
    thread.join();
    CHECK(count == 3 && sum == 6 && !timed_out);
    CHECK(queue.push_until(4, Clock::now()) == Status::closed);
}
} // namespace

int main(int argc, char** argv) {
    try {
        const std::string name = argc == 2 ? argv[1] : "all";
        if (name == "basic" || name == "all") basic();
        if (name == "wakeups" || name == "all") wakeups();
        if (name == "worker" || name == "all") worker();
        CHECK(name == "basic" || name == "wakeups" || name == "worker" || name == "all");
        std::cout << "PASS " << name << '\n';
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << error.what() << '\n';
        return 1;
    }
    return 0;
}
```

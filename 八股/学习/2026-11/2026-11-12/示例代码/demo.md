# D24 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
// D24，C++17：原子计数不负责发布；release/acquire 发布一次不可变数据。
#include <atomic>
#include <exception>
#include <iostream>
#include <stdexcept>
#include <string>
#include <thread>

int main() {
    try {
        std::atomic<int> completed{0};
        std::atomic<bool> ready{false};
        std::string payload; // 普通对象，只有发布前写一次，之后只读。
        std::exception_ptr producer_error;
        std::thread producer([&] {
            try {
                payload = "published"; // 分配失败也会走下面的发布出口。
                for (int i = 0; i < 1000; ++i)
                    completed.fetch_add(1, std::memory_order_relaxed);
            } catch (...) {
                producer_error = std::current_exception();
            }
            ready.store(true, std::memory_order_release); // 成功或错误二选一地发布。
        });
        // 主线程同时做自己的有限工作，fetch_add 是一次读改写操作。
        for (int i = 0; i < 1000; ++i)
            completed.fetch_add(1, std::memory_order_relaxed);
        // 有界探测演示 acquire；不以无休止忙等代替 D22 的条件变量。
        bool observed = false;
        for (int i = 0; i < 1000 && !observed; ++i) {
            observed = ready.load(std::memory_order_acquire);
            if (!observed) std::this_thread::yield(); // 提示调度，不建立同步关系。
        }
        bool payload_ok = false;
        if (observed && !producer_error) {
            // acquire 确实读到 release 写入的 true 后，才能在 join 前读 payload。
            payload_ok = payload == "published";
        }
        producer.join(); // 没探测到也有明确收尾；不是假定 1000 次后一定已发布。
        if (producer_error) std::rethrow_exception(producer_error);
        if (!observed) payload_ok = payload == "published"; // 此路径由 join 同步。
        const int count = completed.load(std::memory_order_relaxed);
        if (!payload_ok || count != 2000) throw std::logic_error("publication failed");
        // 不输出 observed，避免把调度差异变成不稳定的验收结果。
        std::cout << "count=" << count << " payload=" << payload << '\n';
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

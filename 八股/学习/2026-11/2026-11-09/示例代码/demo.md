# D21 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
// D21，C++17：锁保护的是“条数与总额一起变化”这条规则。
#include <exception> // exception_ptr 在 join 后把工作线程错误交回主线程。
#include <iostream>
#include <mutex>     // lock_guard 用作用域管理 mutex 的所有权。
#include <stdexcept>
#include <thread>
#include <utility>

class Ledger {
    std::mutex mutex_;
    int count_ = 0;
    int total_ = 0;
public:
    void add_two() {
        std::lock_guard<std::mutex> guard(mutex_);
        // 两次修改必须在同一个临界区，读者才不会看见半次更新。
        ++count_;
        total_ += 2; // 本例最多更新 2000 次，不会溢出 int。
    }
    std::pair<int, int> snapshot() {
        std::lock_guard<std::mutex> guard(mutex_);
        // 返回值是副本；不能返回解锁后仍指向成员的引用。
        return {count_, total_};
    }
};

int main() {
    try {
        Ledger ledger; // 它必须比借用它的两个线程活得久。
        std::exception_ptr error1, error2; // 每个线程只写自己的槽。
        auto work = [&](std::exception_ptr& error) {
            try {
                for (int i = 0; i < 1000; ++i) {
                    ledger.add_two();
                    const auto state = ledger.snapshot();
                    if (state.second != state.first * 2)
                        throw std::logic_error("broken invariant");
                }
            } catch (...) {
                error = std::current_exception(); // 异常不越过线程入口。
            }
        };
        std::thread first([&] { work(error1); });
        std::thread second; // 尚未关联执行线程，析构安全。
        try {
            second = std::thread([&] { work(error2); });
        } catch (...) {
            // 第二个线程创建失败时，第一个仍按有限循环完成。
            first.join();
            throw;
        }
        first.join();
        second.join(); // 两个 join 之后才读取错误槽和最终快照。
        if (error1) std::rethrow_exception(error1);
        if (error2) std::rethrow_exception(error2);
        const auto state = ledger.snapshot();
        if (state != std::make_pair(2000, 4000))
            throw std::logic_error("wrong final state");
        std::cout << "count=" << state.first << " total=" << state.second << '\n';
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

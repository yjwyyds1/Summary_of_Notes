```cpp
#include <cassert>
#include <iostream>
#include <memory> // unique_ptr、shared_ptr、weak_ptr 与工厂函数。
#include <string>
#include <utility>

int main() {
    auto draft = std::make_unique<std::string>("draft"); // auto 推导独占指针类型。
    auto archived = std::move(draft); // 转移所有权，源保证变空。
    assert(!draft && archived);
    std::string* borrowed{archived.get()}; // 只借用，不产生第二个管理者。
    assert(*borrowed == "draft"); // 拥有者尚存活，且还没 reset。
    archived.reset(); // 提前销毁目标；之后不再使用 borrowed。
    assert(!archived);

    auto shared = std::make_shared<std::string>("report");
    std::weak_ptr<std::string> watch{shared}; // 弱观察不增加强所有者数量。
    {
        auto second = shared; // 复制管理资格，共享同一个字符串。
        auto locked = watch.lock(); // 尝试取得本次访问所需的强所有权。
        assert(locked && *locked == "report"); // && 左侧失败就不执行右侧。
        assert(shared.use_count() == 3); // 仅演示本单线程位置的三个强所有者。
        assert(second.get() == shared.get()); // 两者指向同一个目标。
    } // second 和 locked 离开，只剩 shared。
    shared.reset(); // 最后一个强所有者放弃目标，字符串销毁。
    assert(watch.expired());
    auto missing = watch.lock();
    assert(!missing); // 访问失败，不解引用空结果。
    std::cout << "unique_empty=" << !draft
              << " weak_expired=" << watch.expired() << '\n';
    return 0;
}
```

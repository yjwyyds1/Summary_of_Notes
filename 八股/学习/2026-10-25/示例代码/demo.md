```cpp
#include <cassert>
#include <iostream>
#include <stdexcept> // std::runtime_error 表达演示用的运行时错误。

class Lease { // 用计数模拟一份资源的获取/释放，不调用操作系统 API。
    int& active_; // 借用计数器；计数器必须活得比 Lease 久。
public:
    explicit Lease(int& active) : active_{active} { ++active_; }
    ~Lease() noexcept { --active_; } // 自动归还；不允许异常逃出。
    Lease(const Lease&) = delete; // 禁止复制，防止同一责任被归还两次。
    Lease& operator=(const Lease&) = delete; // 同样禁止复制赋值。
};

void work(int& active, int mode) {
    Lease lease{active};
    assert(active == 1); // 调用者每次从 0 开始，本层持有一份。
    if (mode == 0) { return; } // 提前返回仍自动析构 lease。
    if (mode == 1) { throw std::runtime_error{"work failed"}; }
} // mode 为 2 时正常到达末尾，同样析构。

class Broken {
    Lease lease_; // 成员先于构造函数体建立。
public:
    explicit Broken(int& active) : lease_{active} {
        throw std::runtime_error{"construction failed"};
    } // 整体构造失败，已完成的 lease_ 成员仍会清理。
};

int main() {
    int active{0};
    work(active, 2); // 正常结束路径。
    assert(active == 0);
    work(active, 0); // 提前返回路径。
    assert(active == 0);
    bool work_caught{false};
    try {
        work(active, 1); // 工作中抛错，离开时自动清理。
    } catch (const std::runtime_error&) { work_caught = true; }
    assert(work_caught && active == 0);
    bool constructor_caught{false};
    try {
        Broken object{active}; // 失败前成员已经接管了名额。
    } catch (const std::runtime_error&) { constructor_caught = true; }
    assert(constructor_caught && active == 0);
    std::cout << "active=" << active << " caught=" << work_caught
              << ',' << constructor_caught << '\n';
    return 0;
}
```

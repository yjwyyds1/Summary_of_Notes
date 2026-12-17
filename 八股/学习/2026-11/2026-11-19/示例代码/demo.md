```cpp
#include <iostream>
#include <limits>
#include <map>
#include <stdexcept>

// 数据存于进程内；这不是数据库连接，也没有并发事务或持久性。
using Accounts = std::map<int, long long>;

void require(bool ok, const char* message) {
    if (!ok) throw std::runtime_error(message); // Release 构建也执行检查。
}

bool transfer(Accounts& db, int from, int to, long long amount) {
    // 先查找而不是使用 []，避免不存在的账户被意外插入。
    const auto a = db.find(from);
    const auto b = db.find(to);
    if (amount <= 0 || from == to || a == db.end() || b == db.end()) return false;
    if (a->second < amount || b->second < 0) return false;
    // 在实际加法之前检查上界，拒绝会导致有符号溢出的请求。
    if (b->second > std::numeric_limits<long long>::max() - amount) return false;

    Accounts next = db; // 所有可能分配的副本工作发生在提交之前。
    next.at(from) -= amount;
    next.at(to) += amount;
    db.swap(next); // 本例的提交点：公布完整新状态，仅在单线程内成立。
    return true;
}

int main() {
    try {
        Accounts db{{1, 100}, {2, 20}};
        const bool rejected = transfer(db, 1, 2, 130);
        require(!rejected && db.at(1) == 100 && db.at(2) == 20, "拒绝路径改变了余额");
        std::cout << "overdraft=" << rejected << " balances=100,20\n";
        const bool accepted = transfer(db, 1, 2, 30);
        require(accepted && db.at(1) == 70 && db.at(2) == 50, "成功路径余额错误");
        require(db.at(1) + db.at(2) == 120, "总额不守恒");
        std::cout << "transfer=" << accepted << " balances=70,50 total=120\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1; // 失败必须传递给调用者或测试运行器。
    }
}
```

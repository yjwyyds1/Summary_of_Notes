```cpp
#include <cassert>  // 检查返回结果与调用者状态。
#include <iostream>

int preview(int cents) { // 值参数：创建独立整数，修改它不影响实参。
    cents = cents - 10;
    return cents; // 把试算结果交回调用点。
}

bool charge(int& cents, int amount) { // 引用借用余额；金额按值传入。
    if (amount < 0 || amount > cents) { // || 表示任意条件成立就拒绝。
        return false; // 提前结束，尚未修改余额。
    }
    cents = cents - amount; // 通过别名写回 main 中的对象。
    return true;
}

bool can_afford(const int& cents, int amount) { // 这条路径只能读余额。
    return amount >= 0 && cents >= amount; // && 要求两边都成立。
}

int main() {
    int balance{100};
    int ignored{preview(balance)}; // 获得 90，没有把它写回 balance。
    assert(ignored == 90);
    assert(balance == 100);
    bool accepted{charge(balance, 30)}; // 把有副作用的动作放在 assert 外。
    assert(accepted && balance == 70);
    bool rejected{charge(balance, 200)};
    assert(!rejected && balance == 70); // ! 把真变假、假变真。
    bool affordable{can_afford(balance, 60)};
    assert(affordable);
    std::cout << "preview=" << ignored << " balance=" << balance
              << " affordable=" << affordable << '\n';
    return 0;
}
```

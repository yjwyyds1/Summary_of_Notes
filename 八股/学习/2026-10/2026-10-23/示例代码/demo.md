```cpp
#include <cassert>
#include <iostream>
#include <string>

struct Item { // struct 默认公开，表示一份简单输入记录。
    std::string name;
    int initial;
}; // 类型定义末尾必须有分号。

class Stock {
private:
    int quantity_; // 只允许经过类的接口修改，维持非负约束。
public:
    explicit Stock(int initial) : quantity_{0} { // 先初始化成员，再运行函数体。
        if (initial >= 0) {
            quantity_ = initial; // 本课政策：负输入归零，合法输入原样接收。
        }
    }
    bool take(int amount) {
        if (amount < 0 || amount > quantity_) {
            return false; // 拒绝之前不修改成员。
        }
        quantity_ = quantity_ - amount;
        return true;
    }
    int quantity() const { // 尾部 const 让只读 Stock 也能调用这个查询。
        return quantity_; // 返回值副本，不暴露可写成员引用。
    }
};

int main() {
    Item item{"pen", 10}; // 按成员声明顺序初始化公开记录。
    Stock stock{item.initial}; // 点号访问 item 的成员。
    bool first{stock.take(3)}; // 点号也用于调用对象的成员函数。
    bool second{stock.take(8)};
    assert(first && !second);
    assert(stock.quantity() == 7);
    const Stock empty{-3};
    assert(empty.quantity() == 0);
    std::cout << item.name << " quantity=" << stock.quantity() << '\n';
    return 0;
}
```

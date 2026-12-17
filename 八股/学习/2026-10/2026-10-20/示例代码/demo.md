```cpp
#include <cassert>   // 提供 assert；本课编译不定义 NDEBUG，保留检查。
#include <iostream>  // 提供 std::cout，用于把结果写到终端。

int main() { // 程序从入口函数开始执行，花括号内按顺序运行。
    int price_cents{125}; // 单价使用分，创建对象时给出初值。
    const int count{3};   // 数量固定；const 限制之后的修改。
    int total{0};         // 初始化：对象第一次获得值。
    total = price_cents * count; // 赋值：把已有 total 的值改为 375。
    int average{total / count};  // 两个 int 相除，结果仍为整数。

    assert(total == 375);  // == 是比较，不能误写成赋值的 =。
    assert(average == 125); // 成功时不打印；失败时终止程序。
    std::cout << "total=" << total << " average=" << average << '\n';
    return 0; // 向运行环境返回成功，不是输出一行数字。
}
```

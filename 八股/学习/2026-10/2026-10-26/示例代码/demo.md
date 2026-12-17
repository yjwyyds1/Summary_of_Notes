```cpp
#include <cassert>
#include <iostream>
#include <utility> // std::move 只改变表达式参与重载选择的方式。
#include <vector>

struct Notebook { // 零法则：资源交给 vector，不手写特殊成员。
    std::vector<int> values;
};

int main() {
    Notebook original{{1, 2, 3}};
    Notebook copy{original}; // 新对象：复制构造，整数序列独立。
    copy.values[0] = 9;
    assert(original.values[0] == 1);
    Notebook assigned{{0}};
    assigned = copy; // 已存在对象：复制赋值。
    assert(assigned.values[0] == 9);

    Notebook moved{std::move(original)}; // 隐式移动构造转移 vector 资源。
    assert(moved.values.size() == 3 && moved.values[0] == 1);
    // 不猜 original 移后的大小，先重新赋值再使用元素。
    original.values = {7};
    assert(original.values.size() == 1 && original.values[0] == 7);
    Notebook moved_assigned{{8}};
    moved_assigned = std::move(copy); // 移动赋值替换目标原有内容。
    assert(moved_assigned.values[0] == 9);

    const Notebook fixed{{4, 5}};
    Notebook copied_const{std::move(fixed)}; // const 未消失，此处选择复制。
    assert(fixed.values.size() == 2 && fixed.values[0] == 4);
    assert(copied_const.values[0] == 4);
    std::cout << "moved_first=" << moved.values[0]
              << " copied_first=" << assigned.values[0]
              << " reset_first=" << original.values[0] << '\n';
    return 0;
}
```

```cpp
#include <cassert>
#include <iostream>
#include <list>
#include <map>
#include <string>
#include <unordered_map>
#include <vector>

int main() {
    std::list<int> pending{10, 20, 30};
    auto cursor = pending.begin(); // auto 推导迭代器类型，begin 指向首项。
    ++cursor; // list 双向迭代器能逐项走，不能用下标随机跳转。
    cursor = pending.erase(cursor); // 删除 20，接住返回的新位置 30。
    assert(cursor != pending.end() && *cursor == 30);
    assert(pending.size() == 2);

    std::map<int, std::string> ordered{};
    ordered[20] = "b"; // 下标在缺键时插入，不能当作纯查询。
    ordered[10] = "a";
    auto hit = ordered.find(20);
    assert(hit != ordered.end() && hit->second == "b");
    assert(ordered.begin()->first == 10); // 按键排序，与插入顺序不同。

    std::unordered_map<std::string, int> counts{};
    std::vector<std::string> labels{"cpp", "linux", "cpp"};
    for (const std::string& label : labels) {
        ++counts[label]; // 新键的 int 值从 0 开始，再累加。
    }
    auto cpp = counts.find("cpp");
    assert(cpp != counts.end() && cpp->second == 2);
    auto missing = counts.find("unknown");
    assert(missing == counts.end()); // end 是未找到的标记，不能解引用。
    assert(counts.size() == 2); // find 不插入 unknown。
    std::cout << "list_next=" << *cursor
              << " map_first=" << ordered.begin()->first
              << " cpp_count=" << cpp->second << '\n';
    return 0;
}
```

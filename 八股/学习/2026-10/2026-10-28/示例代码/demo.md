```cpp
#include <cassert>
#include <cstddef> // std::size_t 表示大小与下标。
#include <iostream>
#include <vector>

struct Row {
    int id{}; // 默认初始为 0；本例业务 ID 使用互不相同的正数。
    int score{};
};

const Row* find_row(const std::vector<Row>& rows, int wanted) {
    for (const Row& row : rows) { // 只读引用当前元素，不复制记录。
        if (row.id == wanted) { return &row; } // 返回当前地址，只是借用。
    }
    return nullptr; // 明确表示没有找到。
}

int main() {
    std::vector<int> scratch{};
    scratch.reserve(8); // 仅预留容量，仍没有任何元素。
    assert(scratch.empty() && scratch.capacity() >= 8);
    scratch.resize(3); // 现在创建三个值为 0 的 int。
    assert(scratch.size() == 3 && scratch[0] == 0);

    std::vector<Row> rows{{101, 10}, {102, 20}};
    const int wanted_id{102}; // 保存业务身份，不保存它的旧地址。
    const std::size_t first_index{0};
    assert(rows[first_index].id == 101);
    {
        const Row* before{find_row(rows, wanted_id)};
        assert(before && before->score == 20); // 先判空再通过 -> 读成员。
    } // 结束旧借用的使用，随后可以安全演示重分配。
    const std::size_t old_capacity{rows.capacity()};
    assert(old_capacity < rows.max_size()); // 保证加一不超过容器上限。
    rows.reserve(old_capacity + 1); // 请求大于旧容量，保证触发重分配。
    assert(rows.size() == 2 && rows.capacity() > old_capacity);
    rows.push_back(Row{103, 30});
    rows.erase(rows.begin()); // 删除首项，后项前移；本课先认识位置句柄。
    assert(rows.size() == 2 && rows[first_index].id == 102);
    const Row* found{find_row(rows, wanted_id)}; // 结构修改后重新查找。
    assert(found && found->score == 20);
    assert(find_row(rows, 101) == nullptr);
    std::cout << "count=" << rows.size() << " index0=" << rows[first_index].id
              << " id102=" << found->score << '\n';
    return 0;
}
```

```cpp
#include <cassert>
#include <iostream>
#include <string> // std::string 拥有字符序列。
#include <vector> // std::vector<int> 拥有可增长的整数序列。

int sum_scores(const std::vector<int>& scores) { // 只读借用，避免复制整批数据。
    int sum{0}; // 本例最多一百个 0 到 100 的成绩，int 足够。
    for (int score : scores) { // 每次复制一个小整数，只需要读取。
        sum = sum + score;
    }
    return sum; // 空序列没有执行循环，返回 0。
}

int main() {
    std::string label{"cpp"};
    std::vector<int> scores{60, 80, 100}; // 三个元素，下标从 0 开始。
    scores.push_back(90); // 在循环前追加，避免遍历过程中改变结构。
    for (int& score : scores) { // 引用直接改动原元素。
        if (score <= 95) {
            score = score + 5;
        } else { // 条件不满足时，转入这个分支。
            score = 100; // 约定输入合法，超过 95 的统一封顶。
        }
    }
    int total{sum_scores(scores)};
    std::vector<int> empty{}; // 空花括号构造空容器。
    assert(scores.size() == 4);
    assert(scores[2] == 100); // size 已明确为 4，下标 2 有效。
    assert(total == 345);
    assert(sum_scores(empty) == 0);
    std::cout << label << " count=" << scores.size() << " sum=" << total << '\n';
    return 0;
}
```

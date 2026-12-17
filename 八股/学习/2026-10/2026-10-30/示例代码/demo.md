# D11 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
#include <algorithm>  // find_if、remove_if、sort 的声明
#include <iostream>
#include <vector>

struct Job {
    int id;     // 业务身份；排序后仍保持不变
    int score;  // 负数在本课表示无效数据
};

bool is_id_13(const Job& job) { return job.id == 13; }
bool is_invalid(const Job& job) { return job.score < 0; }

// 普通函数比较器：不修改参数；同分按编号升序，自己不领先自己。
bool by_score_then_id(const Job& a, const Job& b) {
    if (a.score != b.score) return a.score < b.score;
    return a.id < b.id;
}

int main() {
    std::vector<Job> jobs{{11, 5}, {12, -1}, {13, 5}, {14, 2}};
    const auto found = std::find_if(jobs.begin(), jobs.end(), is_id_13);
    // end 只用于比较；确认找到之后才解引用。
    if (found != jobs.end()) std::cout << "found score=" << found->score << '\n';
    const auto new_end = std::remove_if(jobs.begin(), jobs.end(), is_invalid);
    // remove_if 只压紧有效前缀，尚未缩小 vector。
    std::cout << "physical=" << jobs.size()
              << " logical=" << (new_end - jobs.begin()) << '\n';
    jobs.erase(new_end, jobs.end());
    // erase 后不再使用 found、new_end 或旧 end。
    std::sort(jobs.begin(), jobs.end(), by_score_then_id);
    for (const Job& job : jobs) std::cout << job.id << ':' << job.score << ' ';
    std::cout << '\n';
    return jobs.size() == 3 && jobs.front().id == 14 ? 0 : 1;
}
```

# D17 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
#include <iostream>
#include <map>
#include <optional>
#include <string>

// 仅模拟单行三方选择，不是 Git 的文件合并算法。
std::optional<std::string> merge_line(const std::string& base,
                                     const std::string& ours,
                                     const std::string& theirs) {
    if (ours == theirs) return ours;
    if (ours == base) return theirs;
    if (theirs == base) return ours;
    return std::nullopt;  // 双方都改且不同，需要人工决策
}

int main() {
    // 普通内存map，完全不接触.git，不执行add/commit。
    const std::map<std::string, std::string> head{{"count.cpp", "v1"}};
    auto index = head;
    auto work = head;
    work.at("count.cpp") = "v2";
    index = work;  // 模拟记录“此刻内容”
    work.at("count.cpp") = "v3";  // 后续编辑不跟着进入index
    const auto captured = index;
    std::cout << "head=" << head.at("count.cpp")
              << " index=" << index.at("count.cpp")
              << " work=" << work.at("count.cpp") << '\n';
    const auto conflict = merge_line("A", "B", "C");
    const auto one_side = merge_line("A", "A", "C");
    std::cout << "captured=" << captured.at("count.cpp")
              << " conflict=" << !conflict.has_value() << '\n';
    return captured.at("count.cpp") == "v2" && !conflict
        && one_side && *one_side == "C" ? 0 : 1;
}
```

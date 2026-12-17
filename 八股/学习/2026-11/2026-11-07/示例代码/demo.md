# D19 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
#include <algorithm>
#include <cstddef>
#include <iostream>
#include <map>
#include <memory>
#include <string>
#include <vector>

// 内存模型，不调用任何POSIX API；shared_ptr只表达别名关系。
struct OpenFile {
    std::string bytes;
    std::size_t offset = 0;
};

std::string read_some(std::map<int, std::shared_ptr<OpenFile>>& table,
                      int fd, std::size_t requested) {
    OpenFile& file = *table.at(fd);  // 本例只传有效编号；at异常不是EBADF
    const auto count = std::min({requested, std::size_t{2}, file.bytes.size() - file.offset});
    const auto result = file.bytes.substr(file.offset, count);
    file.offset += count;
    return result;
}

struct ScriptedSink {
    std::string bytes;
    std::vector<int> steps{-1, 2, 1, 2};  // -1在模型中代表“未传输便中断”
    std::size_t attempts = 0;
    int write_some(const std::string& source, std::size_t done) {
        const int step = attempts < steps.size() ? steps[attempts] : 2;
        ++attempts;
        if (step < 0) return -1;
        const auto count = std::min(source.size() - done, static_cast<std::size_t>(step));
        bytes.append(source, done, count);
        return static_cast<int>(count);  // 模型每次不超过2
    }
};

bool send_all(ScriptedSink& sink, const std::string& source) {
    std::size_t done = 0;
    while (done < source.size()) {
        const int count = sink.write_some(source, done);
        if (count == -1) continue;  // 仅此有限脚本中的中断，不代表任意错误都重试
        if (count == 0) return false;
        done += static_cast<std::size_t>(count);
    }
    return true;
}

int main() {
    std::map<int, std::shared_ptr<OpenFile>> table;
    table[3] = std::make_shared<OpenFile>(OpenFile{"ABCDE", 0});
    table[4] = table[3];  // 模拟dup，共享offset
    table[5] = std::make_shared<OpenFile>(OpenFile{"ABCDE", 0});  // 独立open
    const auto first = read_some(table, 3, 4);
    const auto second = read_some(table, 4, 4);
    table.erase(3);  // 只撤销一个引用，4仍然拥有打开状态
    const auto tail = read_some(table, 4, 4);
    const auto separate = read_some(table, 5, 4);
    std::cout << first << ' ' << second << ' ' << tail
              << " independent=" << separate << '\n';
    ScriptedSink sink;
    const bool sent = send_all(sink, "ABCDE");
    std::cout << "written=" << sink.bytes << " attempts=" << sink.attempts << '\n';
    return first == "AB" && second == "CD" && tail == "E"
        && separate == "AB" && sent && sink.bytes == "ABCDE" ? 0 : 1;
}
```

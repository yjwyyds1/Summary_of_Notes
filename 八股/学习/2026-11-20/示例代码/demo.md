```cpp
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}

// 用目录创建的成功结果取得所有权；只清理自己的精确路径。
struct Scratch {
    std::filesystem::path dir;
    Scratch() {
        const auto root = std::filesystem::temp_directory_path();
        for (int i = 0; i < 10000; ++i) {
            const auto candidate = root / ("cpp17-d32-journal-" + std::to_string(i));
            if (std::filesystem::create_directory(candidate)) {
                dir = candidate;
                return;
            }
        }
        throw std::runtime_error("无法创建独立临时目录");
    }
    Scratch(const Scratch&) = delete; // 拥有目录的对象不能复制，以免重复清理。
    Scratch& operator=(const Scratch&) = delete;
    ~Scratch() {
        std::error_code ec;
        std::filesystem::remove(dir / "journal.txt", ec);
        std::filesystem::remove(dir, ec); // 只删除空目录，从不递归。
    }
};

// 教学格式：单写者、事务不交错、一个 SET 后紧跟同号 COMMIT。
std::optional<int> recover(const std::string& bytes) {
    std::optional<std::pair<int, int>> pending;
    std::optional<int> visible;
    std::size_t begin = 0;
    while (true) {
        const auto end = bytes.find('\n', begin);
        if (end == std::string::npos) break; // 没有换行的尾行视为未完成。
        std::istringstream line(bytes.substr(begin, end - begin));
        int tx = 0;
        std::string op, key, extra;
        int value = 0;
        require(static_cast<bool>(line >> tx >> op) && tx > 0, "损坏的记录头");
        if (op == "SET") {
            require(!pending && static_cast<bool>(line >> key >> value), "SET 不完整或交错");
            require(key == "tea" && !(line >> extra), "SET 字段错误");
            pending = std::make_pair(tx, value); // 仅暂存，尚不对外可见。
        } else if (op == "COMMIT") {
            require(!(line >> extra) && pending && pending->first == tx, "孤立的 COMMIT");
            visible = pending->second; // 完整提交后才更新恢复结果。
            pending.reset();
        } else {
            throw std::runtime_error("未知操作，停止恢复");
        }
        begin = end + 1;
    }
    return visible; // 末尾尚未提交的 pending 自动丢弃。
}

int main() {
    try {
        Scratch scratch;
        const auto file = scratch.dir / "journal.txt";
        std::ofstream out(file, std::ios::binary);
        require(static_cast<bool>(out), "打开输出失败");
        out << "1 SET tea 7\n1 COMMIT\n2 SET tea 9"; // 模拟截断的尾行。
        out.flush();
        require(static_cast<bool>(out), "flush 失败");
        out.close();
        require(static_cast<bool>(out), "close 失败");
        // flush/close 不等于 fsync 或断电持久性，此处只验证普通文件读回。
        std::ifstream in(file, std::ios::binary);
        require(static_cast<bool>(in), "打开输入失败");
        const std::string bytes((std::istreambuf_iterator<char>(in)),
                                std::istreambuf_iterator<char>());
        require(!in.bad(), "读取失败");
        in.close(); // 在 Scratch 清理之前释放句柄，兼容 Windows。
        const auto value = recover(bytes);
        require(value && *value == 7, "恢复暴露了未提交值");
        std::cout << "recovered tea=" << *value << " incomplete_tail_ignored\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

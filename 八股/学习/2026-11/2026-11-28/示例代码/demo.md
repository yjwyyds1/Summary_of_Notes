```cpp
#include <array>
#include <iostream>
#include <stdexcept>
#include <string>

// 输入必须来自实际 CLI 的 stdout；日志应留在 stderr。
// 此程序只核对固定场景，不模拟 Store，也不运行外部命令。
int main() {
    const std::array<std::string, 8> expected{{
        "a\tOK\t-\treplayed=0",
        "b\tOK\tred\treplayed=0",
        "c\tOK\t-\treplayed=0",
        "a\tOK\t-\treplayed=1",
        "d\tOK\tblue\treplayed=0",
        "a\tCONFLICT\t-\treplayed=0",
        "e\tOK\t-\treplayed=0",
        "f\tNOT_FOUND\t-\treplayed=0"
    }};
    try {
        for (std::size_t i = 0; i < expected.size(); ++i) {
            std::string actual;
            if (!std::getline(std::cin, actual))
                throw std::runtime_error("缺失回复，行号=" + std::to_string(i + 1));
            if (!actual.empty() && actual.back() == '\r') actual.pop_back(); // 适配CRLF文件。
            if (actual != expected[i])
                throw std::runtime_error("回复不匹配，行号=" + std::to_string(i + 1));
        }
        std::string extra;
        if (std::getline(std::cin, extra))
            throw std::runtime_error("出现多余协议行"); // 欢迎语、调试输出同样不允许。
        if (std::cin.bad()) throw std::runtime_error("输入流读取错误");
        std::cout << "transcript_lines=8 accepted memory_cli_only\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "acceptance_failed: " << e.what() << '\n';
        return 1; // 缺输入、错输出与多余行都是真正的验收失败。
    }
}
```

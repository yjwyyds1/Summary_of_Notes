```cpp
#include <iostream>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
bool token(const std::string& text, std::size_t limit, bool is_id = false) {
    if (text.empty() || text.size() > limit) return false;
    for (unsigned char c : text) {
        if (c < 33 || c > 126) return false; // 字节协议：拒绝空格与控制字符。
        if (is_id && !((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
                       (c >= '0' && c <= '9') || c == '_' || c == '-'))
            return false;
    }
    return true;
}
struct Command { std::string id, op, key, value; };

std::optional<Command> parse(const std::string& line) {
    if (line.empty() || line.size() > 512) return std::nullopt;
    std::vector<std::string> fields;
    std::size_t start = 0;
    for (std::size_t pos = 0; pos <= line.size(); ++pos) {
        if (pos == line.size() || line[pos] == ' ') {
            if (pos == start || fields.size() == 4) return std::nullopt;
            fields.push_back(line.substr(start, pos - start));
            start = pos + 1;
        }
    }
    if (fields.size() < 3 || !token(fields[0], 32, true) || !token(fields[2], 64))
        return std::nullopt;
    Command command{fields[0], fields[1], fields[2], ""}; // 返回对象拥有字符串。
    if (command.op == "SET" && fields.size() == 4 && token(fields[3], 256))
        command.value = fields[3];
    else if (!((command.op == "GET" || command.op == "DELETE") && fields.size() == 3))
        return std::nullopt;
    return command;
}

int main() {
    try {
        const auto command = parse("r1 SET tea red");
        require(command && command->id == "r1" && command->op == "SET" &&
                command->key == "tea" && command->value == "red", "合法命令解析错误");
        require(!parse("r1  SET tea red"), "双空格应拒绝");
        require(!parse("r2 GET tea extra"), "GET 多余字段应拒绝");
        require(!parse("r? GET tea"), "非法 id 应拒绝");
        std::cout << "parsed=r1/SET/tea/red rejected=3 protocol_only\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

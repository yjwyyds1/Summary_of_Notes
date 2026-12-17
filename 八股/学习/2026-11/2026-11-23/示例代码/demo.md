```cpp
#include <iostream>
#include <map>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
enum class Fault { None, BeforeCommit, AfterCommit };
enum class Reply { Ok, Invalid, FailedBeforeCommit, ReplyLost };

class Endpoint {
public:
    Reply handle(const std::string& text, Fault fault = Fault::None) {
        std::istringstream input(text);
        std::string op, key, extra;
        int value = 0;
        if (!(input >> op >> key >> value) || op != "SET" || (input >> extra))
            return Reply::Invalid; // 完整解析之前不接触业务状态。
        try {
            auto next = data_; // 可能失败的准备操作只改副本。
            next[key] = value;
            if (fault == Fault::BeforeCommit)
                throw std::runtime_error("测试注入：提交前失败");
            data_.swap(next); // 单线程内存提交点。
        } catch (const std::exception&) {
            return Reply::FailedBeforeCommit;
        }
        if (fault == Fault::AfterCommit) return Reply::ReplyLost;
        return Reply::Ok; // 丢回复路径不能冒充“确认没有执行”。
    }
    std::optional<int> get(const std::string& key) const {
        const auto it = data_.find(key);
        if (it == data_.end()) return std::nullopt;
        return it->second; // 值副本，不返回容器内部引用。
    }
private:
    std::map<std::string, int> data_;
};

int main() {
    try {
        { // 每个场景重新构建对象，不依赖测试执行顺序。
            Endpoint endpoint;
            require(endpoint.handle("SET tea bad") == Reply::Invalid, "坏输入被接受");
            require(!endpoint.get("tea"), "坏输入污染状态");
        }
        {
            Endpoint endpoint;
            require(endpoint.handle("SET tea 3") == Reply::Ok, "准备失败");
            require(endpoint.handle("SET tea 7", Fault::BeforeCommit) ==
                    Reply::FailedBeforeCommit, "故障分类错误");
            require(endpoint.get("tea") == std::optional<int>(3), "提交前失败改了值");
        }
        {
            Endpoint endpoint;
            require(endpoint.handle("SET tea 3") == Reply::Ok, "准备失败");
            require(endpoint.handle("SET tea 7", Fault::AfterCommit) ==
                    Reply::ReplyLost, "未知结果被误分类");
            require(endpoint.get("tea") == std::optional<int>(7), "提交后值应存在");
        }
        std::cout << "integration_cases=3 passed invalid/precommit/lost_reply\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

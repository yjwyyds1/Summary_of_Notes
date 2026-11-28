# test_core.cpp

完整源码镜像（包含全部中文注释）。修改源码后运行 `./sync_mirrors.ps1 -Update`，检查用 `./sync_mirrors.ps1`。

```cpp
#include "config.hpp"
#include "kv.hpp"
#include <functional>
#include <iostream>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace {
// 不使用 assert：Release 下的 NDEBUG 不会关闭这些断言。
void check(bool condition, const char* expression, int line) {
    if (!condition) throw std::runtime_error(std::string("line ") +
        std::to_string(line) + ": " + expression);
}
#define CHECK(expr) check(static_cast<bool>(expr), #expr, __LINE__)

lab::Request request(const std::string& line) {
    auto parsed = lab::parse(line);
    CHECK(parsed.has_value());
    return *parsed;
}

void parser() {
    CHECK(lab::parse("r1 SET a x"));
    CHECK(lab::parse("r2 GET a"));
    CHECK(lab::parse("r3 DELETE a"));
    const std::vector<std::string> bad = {
        "", " ", "r SET a", "r GET", "r GET a tail", "r DELETE a x",
        "r set a x", "r PUT a x", " r GET a", "r GET a ", "r  GET a",
        "r\tGET a", "r GET a\r", "r SET a hello world", "r! GET a",
        std::string("r GET a\0x", 9), "r SET a \xFF",
        std::string(33, 'r') + " GET a", "r GET " + std::string(65, 'k'),
        "r SET a " + std::string(257, 'v'), std::string(513, 'x')};
    for (const auto& line : bad) CHECK(!lab::parse(line));
    CHECK(lab::parse(std::string(32, 'r') + " SET " +
                    std::string(64, 'k') + " " + std::string(256, 'v')));
}

void operations() {
    lab::Store store;
    CHECK(store.apply(request("a SET k v")).code == lab::Code::ok);
    auto got = store.apply(request("b GET k"));
    CHECK(got.value == std::optional<std::string>("v"));
    CHECK(lab::render(got) == "b\tOK\tv\treplayed=0");
    CHECK(store.apply(request("c SET k v2")).code == lab::Code::ok);
    CHECK(store.size() == 1);
    CHECK(store.apply(request("d DELETE k")).code == lab::Code::ok);
    CHECK(store.size() == 0);
    CHECK(store.apply(request("e GET k")).code == lab::Code::not_found);
    CHECK(store.apply(request("f DELETE k")).code == lab::Code::not_found);
    CHECK(std::string(lab::code_name(lab::Code::history_full)) == "HISTORY_FULL");
    CHECK(lab::render({}) == "-\tINVALID\t-\treplayed=0");
    // 绕过解析器直接调用核心，同样不能传入坏请求。
    CHECK(store.apply({"bad!", lab::Verb::set, "k", "v"}).code == lab::Code::invalid);
    CHECK(store.apply({"z", static_cast<lab::Verb>(99), "k", ""}).code == lab::Code::invalid);
    CHECK(store.apply({"z", lab::Verb::get, "k", "extra"}).code == lab::Code::invalid);
    CHECK(store.history_size() == 6);
}

void idempotency() {
    lab::Store store;
    const auto first = request("a SET k old");
    CHECK(!store.apply(first).replayed);
    CHECK(store.apply(request("b SET k new")).code == lab::Code::ok);
    auto replay = store.apply(first);
    CHECK(replay.code == lab::Code::ok && replay.replayed);
    CHECK(store.apply(request("c GET k")).value == std::optional<std::string>("new"));
    CHECK(store.apply(request("a SET k changed")).code == lab::Code::conflict);
    CHECK(store.apply(request("a GET k")).code == lab::Code::conflict);
    CHECK(store.apply(request("a SET other old")).code == lab::Code::conflict);
    auto old_read = request("read GET k");
    CHECK(store.apply(old_read).value == std::optional<std::string>("new"));
    CHECK(store.apply(request("d DELETE k")).code == lab::Code::ok);
    CHECK(store.apply(old_read).value == std::optional<std::string>("new"));
    CHECK(store.apply(old_read).replayed);
    CHECK(store.apply(request("e GET absent")).code == lab::Code::not_found);
    CHECK(store.apply(request("f SET absent now")).code == lab::Code::ok);
    CHECK(store.apply(request("e GET absent")).code == lab::Code::not_found);
}

void capacity() {
    lab::Store store({1, 10, false});
    CHECK(store.apply(request("a SET k v")).code == lab::Code::ok);
    CHECK(store.apply(request("b SET k updated")).code == lab::Code::ok);
    CHECK(store.apply(request("c SET other v")).code == lab::Code::capacity);
    CHECK(store.size() == 1);
    auto full_replay = store.apply(request("a SET k v"));
    CHECK(full_replay.code == lab::Code::ok && full_replay.replayed);
    CHECK(store.apply(request("read GET k")).value == std::optional<std::string>("updated"));
    CHECK(store.apply(request("d DELETE k")).code == lab::Code::ok);
    // 容量失败也记录原结果；释放空间不能改变同 id 的历史结果。
    CHECK(store.apply(request("c SET other v")).code == lab::Code::capacity);
    CHECK(store.apply(request("e SET other v")).code == lab::Code::ok);
    lab::Store history({2, 1, false});
    CHECK(history.apply(request("a SET k v")).code == lab::Code::ok);
    CHECK(history.apply(request("b DELETE k")).code == lab::Code::history_full);
    CHECK(history.size() == 1 && history.history_size() == 1);
    CHECK(history.apply(request("a SET k v")).replayed);
    CHECK(history.apply(request("a SET k x")).code == lab::Code::conflict);
    for (const lab::Config cfg : {lab::Config{0, 1, false}, lab::Config{1, 0, false},
                                 lab::Config{100001, 1, false}}) {
        bool threw = false;
        try { lab::Store invalid(cfg); } catch (const std::invalid_argument&) { threw = true; }
        CHECK(threw);
    }
}

void fault() {
    bool allow = false;
    lab::Store store({2, 10, false}, [&allow] { return allow; });
    CHECK(store.apply(request("a SET k old")).code == lab::Code::fault);
    CHECK(store.size() == 0 && store.history_size() == 0);
    allow = true;
    CHECK(store.apply(request("a SET k old")).code == lab::Code::ok);
    allow = false;
    CHECK(store.apply(request("b SET k new")).code == lab::Code::fault);
    CHECK(store.apply(request("c DELETE k")).code == lab::Code::fault);
    CHECK(store.size() == 1 && store.history_size() == 1);
    // 故障期间仍可重放已提交结果；gate 不应再次执行。
    CHECK(store.apply(request("a SET k old")).replayed);
    allow = true;
    CHECK(store.apply(request("d GET k")).value == std::optional<std::string>("old"));
    CHECK(store.apply(request("b SET k new")).code == lab::Code::ok);
}

void config() {
    CHECK(lab::parse_config({}).ok);
    auto result = lab::parse_config({"--cap", "2", "--history", "3", "--log-level", "error"});
    CHECK(result.ok && result.config.cap == 2 && result.config.history == 3);
    CHECK(!result.config.info_log);
    CHECK(lab::parse_config({"--help"}).help);
    const std::vector<std::vector<std::string>> bad = {
        {"--wat"}, {"--cap"}, {"--cap", "0"}, {"--cap", "-1"},
        {"--cap", "+1"}, {"--cap", "1x"}, {"--cap", "01"},
        {"--history", "100001"}, {"--history", "9999999999999999999999999"},
        {"--cap", "1", "--cap", "2"}, {"--log-level", "debug"},
        {"--help", "--cap", "2"}};
    for (const auto& args : bad) CHECK(!lab::parse_config(args).ok);
    CHECK(lab::parse_config({"--cap", "100000", "--history", "1"}).ok);
}
} // namespace

int main(int argc, char** argv) {
    const std::vector<std::pair<std::string, std::function<void()>>> tests = {
        {"parser", parser}, {"operations", operations}, {"idempotency", idempotency},
        {"capacity", capacity}, {"fault", fault}, {"config", config}};
    int count = 0;
    try {
        for (const auto& test : tests) {
            if (argc == 2 && test.first != argv[1]) continue;
            test.second();
            ++count;
            std::cout << "PASS " << test.first << '\n';
        }
        CHECK(count != 0);
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << error.what() << '\n';
        return 1;
    }
    return 0;
}
```

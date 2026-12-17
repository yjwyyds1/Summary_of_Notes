```cpp
#include <cstdint>
#include <iostream>
#include <limits>
#include <map>
#include <stdexcept>
#include <string>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
struct Event { std::uint64_t seq; std::string id, key; int value; };
struct Saved { std::uint64_t seq; std::string key; int value; std::string reply; };
enum class Code { Applied, Duplicate, Conflict, Gap, Invalid, Exhausted };
struct Result { Code code; std::string reply; };
struct State {
    std::map<std::string, int> data;
    std::map<std::string, Saved> seen;
    std::uint64_t next_seq = 1;
};

class Replay {
public:
    Result apply(const Event& e) {
        if (e.id.empty() || e.key.empty()) return {Code::Invalid, ""};
        const auto old = state_.seen.find(e.id);
        if (old != state_.seen.end()) {
            const auto& saved = old->second;
            if (saved.seq != e.seq || saved.key != e.key || saved.value != e.value)
                return {Code::Conflict, ""};
            return {Code::Duplicate, saved.reply}; // 返回首次结果，不重新读取当前值。
        }
        if (e.seq != state_.next_seq) return {Code::Gap, ""};
        if (state_.next_seq == std::numeric_limits<std::uint64_t>::max())
            return {Code::Exhausted, ""}; // 不允许计数溢出后回到0。
        State next = state_; // 数据、身份历史与游标作为一个整体准备。
        const std::string reply = "OK:" + std::to_string(e.value);
        next.data[e.key] = e.value;
        next.seen.emplace(e.id, Saved{e.seq, e.key, e.value, reply});
        ++next.next_seq;
        Result result{Code::Applied, reply}; // 回复分配也在提交之前完成。
        state_.data.swap(next.data);
        state_.seen.swap(next.seen);
        state_.next_seq = next.next_seq; // 本类仅单线程使用。
        return result;
    }
    const State& state() const { return state_; } // 只读借用，不能超过对象寿命。
private:
    State state_;
};

int main() {
    try {
        const Event a{1, "r1", "tea", 7}, b{2, "r2", "tea", 9}, c{3, "r3", "tea", 11};
        Replay live;
        require(live.apply(a).code == Code::Applied, "首次事件失败");
        require(live.apply(a).code == Code::Duplicate && live.state().next_seq == 2,
                "重复事件推进了游标");
        require(live.apply(c).code == Code::Gap && live.state().data.at("tea") == 7,
                "缺口事件改变了状态");
        require(live.apply(b).code == Code::Applied, "第二个事件失败");
        require(live.apply(a).reply == "OK:7", "没有保留首次回复");
        require(live.apply({1, "r1", "tea", 99}).code == Code::Conflict, "冲突未拒绝");
        Replay fresh;
        require(fresh.apply(a).code == Code::Applied && fresh.apply(b).code == Code::Applied,
                "从空状态回放失败");
        require(live.state().data == fresh.state().data && live.state().next_seq == 3,
                "回放不一致");
        std::cout << "tea=9 next_seq=3 duplicate_reply=OK:7 replay_equal=1\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

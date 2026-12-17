```cpp
#include <cstddef>
#include <iostream>
#include <stdexcept>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
// 限定枚举避免名字污染；三态分别表示接单、排空、彻底结束。
enum class State { Accepting, Draining, Stopped };

class Gate {
public:
    explicit Gate(std::size_t capacity) : capacity_(capacity) {
        if (capacity == 0) throw std::invalid_argument("容量必须非零");
    }
    bool submit() {
        if (state_ != State::Accepting || pending_ == capacity_) return false;
        ++pending_; // 只有已接纳的任务占计数。
        return true;
    }
    void close() {
        if (state_ != State::Accepting) return; // 重复关闭不改变既有状态。
        state_ = pending_ == 0 ? State::Stopped : State::Draining;
    }
    bool finish() {
        if (pending_ == 0) return false; // 防止 size_t 下溢。
        --pending_;
        if (state_ == State::Draining && pending_ == 0) state_ = State::Stopped;
        return true;
    }
    State state() const { return state_; }
    std::size_t pending() const { return pending_; }
private:
    const std::size_t capacity_; // 本模型限制接纳后尚未完成的总任务数。
    std::size_t pending_ = 0;
    State state_ = State::Accepting;
    // 纯单线程状态机，没有 mutex/CV，不能跨线程直接共享。
};

int main() {
    try {
        Gate gate(2);
        require(gate.submit() && gate.submit(), "前两项应接纳");
        require(!gate.submit() && gate.pending() == 2, "容量限制失效");
        gate.close();
        require(gate.state() == State::Draining, "有任务时应先排空");
        require(!gate.submit(), "关闭后仍接单");
        require(gate.finish() && gate.pending() == 1, "第一次完成错误");
        require(gate.finish() && gate.state() == State::Stopped, "排空未结束");
        require(!gate.finish(), "空计数不应完成");
        gate.close();
        require(gate.state() == State::Stopped && gate.pending() == 0, "关闭不幂等");
        std::cout << "accepted=2 rejected=1 closed_submit=rejected stopped pending=0\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

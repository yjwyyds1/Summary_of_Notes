# PRJ04：用失败路径证明边界，而不只是跑一次成功演示

## 先把词说清楚

**测试用例**由初始条件、操作、预期结果构成。**断言**让预期成为机器可判断的条件。**单元测试**直接检查一个明确职责，**集成测试**检查几个真实部件连在一起是否正确。**故障注入**在选定位置主动制造可控制的失败，检查错误路径。**测试替身**代替不可控的依赖，不等于把被测业务也换成假的。**超时**给等待设置有限边界，但不是操作已经取消的证明。

**红—绿**指先用测试看到某个行为缺失，再实现它让测试通过。红灯必须出在预期断言上；找不到头文件或链接器找不到输出目录只是测试环境没启动。

## 场景：看似成功的重放把数据改坏了

一个错误实现每次收到 `a SET k old` 都执行 SET，再返回 OK。手工演示时，两次连续发送它看不出错误。只有在中间插入 `b SET k new`，再重发 a，最后读取 k，才能发现旧操作把新状态覆盖了。

所以测试不是“多调几次函数”，而是专门构造能区分正确与错误实现的序列。状态机测试往往比单独断言一条输出更有价值。

## 分层：不同测试分别证明什么

| 层次 | 本工程位置 | 能发现的典型问题 | 不能直接证明 |
| --- | --- | --- | --- |
| 解析单元 | `core.parser` | 缺字段、尾部垃圾、控制字符、字段长度 | CLI是否按行读取 |
| 核心单元 | operations/idempotency/capacity | 结果结构、ID冲突、两个容量边界 | 真实进程退出码 |
| 故障单元 | `core.fault` | 提交前拒绝时两张map都不变 | 磁盘恢复、所有分配失败点 |
| 并发单元 | queue.basic/wakeups/worker | FIFO、有限等待、close唤醒及排空 | 整个服务高并发安全 |
| 真实CLI集成 | `cli.integration` | stdin/stdout/stderr、退出码、长行恢复、重启边界 | TCP分帧、数据库事务 |
| 文档一致性 | `source.mirrors` | 每个cpp/hpp的完整镜像漂移 | 中文说明的教学质量 |

没有端到端网络测试，是因为实验没有网络层。也不需要下载 GoogleTest；测试程序用普通函数和会抛异常的检查函数，把失败转换为非零退出码。避免用 `assert`，否则 Release 的 NDEBUG 可能让验收检查消失。

## 示例一：满容量不应挡住旧请求

容量判断的顺序也属于行为。正确顺序先校验请求，再查已有 ID，再考虑新 ID 的 history 容量，然后计算业务容量。否则下面的场景会被错判：

```text
cap=1，history=1
a SET k v      -> OK，数据满，history也满
a SET k v      -> OK，replayed=1
a SET k other  -> CONFLICT
b DELETE k     -> HISTORY_FULL，不执行删除
```

只测第二条是不够的：还应验证重放没有重新修改数据，且冲突优先于“历史满”。工程的 `core.capacity` 与 CLI 集成分别覆盖核心及进程边界；数据 cap 和 history 上限分别设置用例，避免把两个“满了”混为一谈。

## 示例二：在提交前拒绝，观察两种状态

核心通过构造函数接收 CommitGate，测试可让它返回 false。副本已经准备好，但交换尚未发生。此时返回 FAULT，不保存数据，也不保存此 ID；随后允许提交，原 ID 可以执行成功。

更强的序列是先成功保存旧值，再拒绝更新和删除，恢复 gate 后用新 GET 验证旧值仍在。如果只检查 FAULT 字样，内部已删除数据的错误实现仍可能通过。

这是一项**逻辑故障点**，不是内存分配器、文件系统或网络故障模拟。不能因为它通过，就说已验证所有 bad_alloc、断电和 TCP 断连。进一步测试要先选清楚故障位置与恢复判据。

> [!tip] 双故障注入点视角：`BeforeCommit` vs `AfterCommit`（最低通关 & 单步预测）
> - **三种异常回复语义**：`Invalid`（解析阶段拒收，未触碰 `data_`）、`FailedBeforeCommit`（副本准备后、交换前失败，确认原值未变）、`ReplyLost`（交换已生效但回复丢失，属**结果未知**，不能当未执行）。
> - **最低通关**：能同时写出故障分类和查询结果，再说明下一次合法写入为什么仍能继续；真实断网实验可暂缓。
> - **预测**：新建空对象，先写 `SET coffee 8`，再对 `SET tea 7` 注入 `BeforeCommit` 故障。随后查 `tea` 得到 `0`、`7` 还是空？`coffee` 呢？
>
> > [!question]- 对照两张纸（正式与草稿）
> > `tea` 为空（`std::nullopt`），`coffee` 仍为 `8`。因为副本交换尚未执行，`data_` 未被修改；`std::optional<int>` 明确区分“没有该键”和“值为 `0`”。

## 示例三：关闭测试要有等待者，而不仅是空跑 close

`queue.wakeups` 用容量1的队列放入一个元素，再启动生产者提交第二个元素；生产者应等待。主线程 close 后，生产者应在自己的远期 deadline 之前返回 closed。同理，空队列上的消费者要被 close 唤醒。

测试用 promise 表示辅助线程已开始，用短暂 `future.wait_for` 观察还没完成，随后 close，再在1秒内检查 ready；辅助操作本身也有2秒deadline。这样“没有 notify”的实现会等待到自己的期限，测试会失败，而不是让进程永远挂住。不同机器的调度可能影响时序测试，因此还用 CTest 外层8秒超时兜底；它不是实时系统的精确时限保证。

worker 用例提前接受1、2、3三个整数任务，启动单线程取任务后立即 close，join 后断言处理3项、总和6。接受成功的任务必须排空；close后的新任务必须拒绝。这个 worker 独立于 Store，用来说明关闭生命周期，不能据此声称 KV 核心线程安全。

## 本章用到的头文件、库接口与命令参数速查

本课 `std::optional`、异常与标准输出流见 [[PRJ01_需求与验收]]，`map` 和字符串见 [[ALGO-07_二叉树BST红黑树直觉与TopK堆]] 与 [[ALGO-02_数组前缀和差分与双指针滑动窗口]]。测试中的故障注入在本课实验单独验证。

### `std::istringstream` 从内存文本提取字段

```cpp
#include <cassert>
#include <sstream>
#include <string>

int main() {
    std::istringstream input("SET tea 3");
    std::string op, key, extra;
    int value = 0;
    bool parsed = static_cast<bool>(input >> op >> key >> value);
    bool has_extra = static_cast<bool>(input >> extra);
    assert(parsed && !has_extra);
    assert(op == "SET" && key == "tea" && value == 3);
}
```

`<sstream>` 的 `istringstream` 把字符串当作输入流。`>>` 依次读取以空白分隔的字段；再试读 `extra` 可检查是否还有字段。它会跳过连续空格和制表符，所以这个宽松示例用于理解故障注入，严格单空格协议使用 PRJ01 的解析器。

### `map::find` 查询时避免插入

```cpp
#include <cassert>
#include <map>
#include <string>

int main() {
    std::map<std::string, int> values{{"tea", 0}};
    auto it = values.find("missing");
    assert(it == values.end());
    assert(values.size() == 1);
}
```

`<map>` 的 `find` 没找到时返回 `end()`，不会添加新键。查询时写 `values["missing"]` 则会插入初始值为 0 的新项。测试返回值时，可用 `optional<int>` 区分不存在和存有零。

### `std::promise` 与 `future::wait_for` 等待结果

```cpp
#include <cassert>
#include <chrono>
#include <future>

int main() {
    std::promise<int> promise;
    std::future<int> result = promise.get_future();
    promise.set_value(3);
    auto status = result.wait_for(std::chrono::seconds(1));
    int value = result.get();
    assert(status == std::future_status::ready);
    assert(value == 3);
}
```

`<future>` 中的 `promise` 提供结果，`get_future()` 取得接收端。`wait_for` 最多等待指定时间，返回 `ready`、`timeout` 或 `deferred` 状态。此例在等待前已经提供值，立即返回 `ready`。线程实际测试仍需确保线程按协议退出并完成 `join`。

### 查看测试与筛选名称

```powershell
ctest --test-dir $build -N
ctest --test-dir $build -R 'core\.(idempotency|capacity|fault)' --output-on-failure
```

`--test-dir` 指定构建目录，`-N` 只列出测试。`-R` 后面是筛选测试名的正则，`\.` 匹配字面点号，`|` 表示备选项。`--output-on-failure` 在失败时输出该测试的诊断。确认局部测试后，去掉 `-R` 可运行完整测试集。

### CTest 的 `TIMEOUT` 与 `WILL_FAIL`

```cmake
set_tests_properties(example PROPERTIES TIMEOUT 5)
set_tests_properties(expected_error PROPERTIES WILL_FAIL TRUE)
```

`TIMEOUT 5` 设置该测试的秒数上限。`WILL_FAIL TRUE` 将普通非零退出视为预期，但不能区分不同的非零退出码，也不能用来证明程序发生崩溃是正确结果。

### `execute_process` 获取子进程结果

```cmake
execute_process(
    COMMAND my_program
    INPUT_FILE input.txt
    RESULT_VARIABLE result
    ERROR_VARIABLE error_text
    TIMEOUT 5
)
```

`INPUT_FILE` 提供标准输入，`RESULT_VARIABLE` 保存退出结果，`ERROR_VARIABLE` 接收标准错误，`TIMEOUT` 限制等待时间。超时等情况下结果可能是描述性字符串，处理时需要同时考虑这种情况。

本节参考 [std::istringstream](https://en.cppreference.com/w/cpp/io/basic_istringstream)、[std::future::wait_for](https://en.cppreference.com/w/cpp/thread/future/wait_for) 和 [CTest](https://cmake.org/cmake/help/latest/manual/ctest.1.html)，2026-12-24 核验。

---
## 动手步骤

1. 从实验目录运行 `./verify.ps1`，随后用输出路径执行：

```powershell
$ctest = 'D:/CLion/bin/cmake/win/x64/bin/ctest.exe'
$build = '填入 BUILD_DIR'
& $ctest --test-dir $build -N
& $ctest --test-dir $build -R 'core.(idempotency|capacity|fault)' --output-on-failure
& $ctest --test-dir $build -R 'queue.' --output-on-failure
```

2. 阅读 `tests/test_core.cpp`：为每组测试写一句“它能排除哪一种错误实现”。如果答案只是“执行了代码”，需要改进断言。
3. 在 TEMP 的 source 副本删除 `same_payload` 的 value 比较并重新构建；只运行 `core.idempotency`，观察冲突断言失败。恢复副本并构建，观察变绿。不要修改仓库外的共享文件。
4. 在另一个 TEMP 副本去掉 close 对 `not_full_` 的通知，运行 `queue.wakeups`；确认失败来自关闭唤醒约定。恢复后再跑。修改 cpp/hpp 后镜像也需同步，故意只改源码时 `source.mirrors` 会额外报告漂移。
5. 读取 integration.cmake，确认每个 CLI 子进程有3秒限制、每次比较完整 stdout 和退出码，且错误日志检查独立于 stdout。
6. 把已发现的一个缺陷写成“触发输入—错误状态—最小断言—修复位置”，以后回归靠这个用例，不靠记忆。

## 验收

应能列出11个 CTest 入口，并说明其中9个为业务 队列单元组、1个为真实CLI集成、1个为镜像检查。集成入口内部还有多个会话，不能把11个入口说成只检查11条输入，也不能把每条断言当成独立测试报告。

一次全套通过只支持“本环境、本版本、这些用例通过”。并发测试多跑几遍可以发现部分偶发问题，不能证明没有数据竞争；这版未运行 TSan，也没有验证真实网络或数据库。

## 常见错误及修正

- 测试只检查返回码，不检查状态：对先修改再报错的实现无效。读取后置状态或用额外操作证明不变量。
- sleep一秒就认定线程已经阻塞：调度不是协议。用信号协调、有限等待和外层超时组合，仍如实说明观察范围。
- 用无限循环等待修好并发测试：测试也会成为故障。所有工作线程都有有限等待，整个进程另有超时。
- 为了注入故障给每个私有成员开 setter：这会污染业务接口。选择真实依赖边界，这里是提交 gate。
- 把预期的业务错误当测试失败：集成用例可以预期退出1或2；框架是否失败取决于实际是否符合预期。
- 仅在 Debug 用 assert 测试：Release可能没有检查。通过真实检查函数及Release构建共同验证。

## 官方原始资料与阅读任务

2026-11-28实际联网核对：

- [CTest 官方手册](https://cmake.org/cmake/help/latest/manual/ctest.1.html)：查找 `--test-dir`、`-R`、`--output-on-failure`、`--repeat`，解释测试发现与执行的区别。
- [CMake TIMEOUT 属性](https://cmake.org/cmake/help/latest/prop_test/TIMEOUT.html)：超时会结束测试进程；0表示不设该超时，不适合本实验并发测试。
- [CMake execute_process](https://cmake.org/cmake/help/latest/command/execute_process.html)：核对 INPUT_FILE、RESULT_VARIABLE、ERROR_VARIABLE和TIMEOUT；超时结果可能是说明文字，不能总按整数解析。
- [WG21 C++17 N4659](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2017/n4659.pdf)：查阅 `[thread.condition.condvar]`，确认谓词与虚假唤醒的关系；实验测试必须建立在正确等待逻辑上。

---

## 巩固自测与动手改写

> [!note] 本节说明
> 以下 6 道检查题与 1 道内存集成测试练习聚焦“提交前故障 vs 提交后丢回复”以及 `TIMEOUT` `WILL_FAIL` 边界（C++17 教学示例，不创建真实 socket）。打分口径：`0`＝不会，`1`＝需答案，`2`＝主结论正确但漏边界，`3`＝能解释并完成变式。

### Q01 · 新学

> [!question] 检查 1/6
> 下方 `Endpoint` 练习程序为什么属于内存集成测试，而非 TCP 测试？

> [!tip]- 回答后核对
> 输入实际经过文本解析、业务修改和回复分类，覆盖多个模块边界；没有创建 socket、收发字节或断网。它能验证组合语义，不能替代真实传输适配层的短读写测试。

- [ ] 能独立回答，并说明适用边界。

### Q02 · 新学

> [!question] 检查 2/6
> 提交前失败与提交后丢回复，状态应分别是什么？

> [!tip]- 回答后核对
> 提交前失败仍保留旧值 `3`，提交后丢回复已有新值 `7`。客户端对后者只能说“未知”，不能说“未执行”；这一区分决定重试是否需要幂等身份。

- [ ] 能独立回答，并说明适用边界。

### Q03 · 巩固

> [!question] 检查 3/6
> `next[key] = value` 为什么不直接作用于 `data_`？

> [!tip]- 回答后核对
> 插入可能分配内存，提前修改 `data_` 会使之后注入失败留下半成品。先改副本再 `swap` 使提交前错误不污染可见状态；这是单线程小数据模型，不具备外部存储事务保证。

- [ ] 能独立回答，并说明适用边界。

### Q04 · 复习

> [!question] 检查 4/6
> `get()` 返回 `std::optional<int>` 有什么用？

> [!tip]- 回答后核对
> 区分键不存在与值恰好为 `0`，返回值副本又避免悬垂引用。查询使用 `find` 而不是 `operator[]`，缺失键不应因读取被创建。

- [ ] 能独立回答，并说明适用边界。

### Q05 · 新学

> [!question] 检查 5/6
> 为什么错误路径测试要同时检查返回值和后续查询？

> [!tip]- 回答后核对
> 返回值说明调用者应该如何处理，查询说明副作用实际发生了什么。只查一个会漏掉错误分类或隐藏写入；提交后丢回复尤其需要双重观察。

- [ ] 能独立回答，并说明适用边界。

### Q06 · 新学

> [!question] 检查 6/6
> CTest 的 `TIMEOUT` 和 `WILL_FAIL` 各保护什么？

> [!tip]- 回答后核对
> `TIMEOUT` 限制测试运行时间，超时终止并失败；`WILL_FAIL` 反转普通非零退出的通过含义。它们不证明业务无死锁或系统崩溃是合格拒绝，系统级故障不能被当作预期错误。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手改写练习

> [!question] 改写任务
> 在下方内存集成测试起点（C++17 教学示例）中，补充**尾随多余字段拒绝**以及**提交前失败后的继续服务**用例：先写 `coffee=8`，在 `BeforeCommit` 故障下尝试写 `tea=7`，再无故障写 `tea=9`，最终验证 `coffee` 仍为 `8`、`tea` 为 `9`。

```cpp
// fault_integration.cpp (C++17 教学示例：纯内存集成与双故障注入)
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
            return Reply::Invalid;  // 完整解析之前不接触业务状态
        try {
            auto next = data_;      // 可能失败的准备操作只改副本
            next[key] = value;
            if (fault == Fault::BeforeCommit)
                throw std::runtime_error("测试注入：提交前失败");
            data_.swap(next);       // 单线程内存提交点
        } catch (const std::exception&) {
            return Reply::FailedBeforeCommit;
        }
        if (fault == Fault::AfterCommit) return Reply::ReplyLost;
        return Reply::Ok;           // 丢回复路径不能冒充“确认没有执行”
    }
    std::optional<int> get(const std::string& key) const {
        const auto it = data_.find(key);
        if (it == data_.end()) return std::nullopt;
        return it->second;          // 值副本，不返回容器内部引用
    }
private:
    std::map<std::string, int> data_;
};

int main() {
    try {
        {
            Endpoint ep;
            require(ep.handle("SET tea bad") == Reply::Invalid, "坏输入被接受");
            require(!ep.get("tea"), "坏输入污染状态");
        }
        {
            Endpoint ep;
            require(ep.handle("SET tea 3") == Reply::Ok, "准备失败");
            require(ep.handle("SET tea 7", Fault::BeforeCommit) ==
                    Reply::FailedBeforeCommit, "故障分类错误");
            require(ep.get("tea") == std::optional<int>(3), "提交前失败改了值");
        }
        {
            Endpoint ep;
            require(ep.handle("SET tea 3") == Reply::Ok, "准备失败");
            require(ep.handle("SET tea 7", Fault::AfterCommit) ==
                    Reply::ReplyLost, "未知结果被误分类");
            require(ep.get("tea") == std::optional<int>(7), "提交后值应存在");
        }
        std::cout << "integration_cases=3 passed invalid/precommit/lost_reply\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

> [!hint]- 卡住时先看提示
> 思路：补充带尾随字段的非法输入检查（如 `"SET tea 7 extra"`），以及“写入 `coffee=8` → 故障写 `tea=7` 失败 → 再正常写 `tea=9`”三步序列，确认失败不会污染已有状态或阻断后续服务。

> [!tip]- 参考方法与验收
> 使用新 `Endpoint`，调用带额外 token 的 `SET` 并检查返回 `Reply::Invalid` 且无副作用；设置 `coffee=8` 后注入 `BeforeCommit` 写 `tea=7`，检查 `!ep.get("tea")` 且 `ep.get("coffee") == 8`，再无故障写 `tea=9` 并查询双键。用 `require` 把每个边界连起来，不增加网络或随机 `sleep`。

### 轻量自测打分表

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| Q01 |  |  |  |
| Q02 |  |  |  |
| Q03 |  |  |  |
| Q04 |  |  |  |
| Q05 |  |  |  |
| Q06 |  |  |  |
| EX |  |  |  |

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 测试金字塔一般分哪三层？为什么单元测试应该占比最大、跑得最快？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：从底到顶分别是**单元测试 → 集成测试 → 端到端测试（E2E）**；单元测试隔离外部依赖、运行只需毫秒级且定位精准，因此应占最大比例作为日常反馈防线。
> - **原理解释**：如果把所有逻辑都留到启动真实数据库和网络端口的 E2E 测试里验证，一次构建测试可能耗时数分钟，而且一旦挂掉很难一眼看出是协议解析、业务状态还是环境抖动惹的祸。分层后，单元测试守住函数和模块不变量，集成测试验证模块协作边界，E2E 只覆盖少量核心主链路。
> - **常见误区**：只写“能跑通”的 E2E 冒烟脚本，或者反过来为了追求覆盖率去测无意义的 `getter` `setter` 却漏测异常分支。

### 2. [基础必答] 什么是故障注入（Fault Injection）？它和普通单元测试有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：故障注入是**主动、可控地在指定边界制造失败**（如磁盘写失败、超时、提交前抛错、丢回包），用来验证系统在异常发生后**状态是否仍一致、能否继续服务**。
> - **原理解释**：普通正常路径测试永远无法稳定覆盖“刚好在写第二张表前内存不足”或“刚好写完数据却在回包前断连”这种罕见时序。通过抽象一个可注入的故障点接口（如 `CommitGate` 或 Mock），测试就可以确定性地反复复现极端故障并断言回滚、重试与幂等行为。
> - **常见误区**：只验证故障发生时“函数返回了错误”，却忘了紧接着再查一次状态，验证**没有留下脏数据、系统后续请求依然正常工作**。

### 3. [易混辨析] 单元测试里的 Mock（模拟对象）和 Fake（伪造轻量实现）有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**Fake** 是一个真正能工作的轻量简化实现（如用内存 `std::unordered_map` 替代真实磁盘数据库）；**Mock** 是预置了期望返回值和调用次数断言的测试替身（重点验证“有没有按预期调用某接口”）。
> - **原理解释**：比如测试业务幂等逻辑时，用 Fake 内存存储可以真实检验多次读写、覆盖和回滚的状态变化；而测试“超时时是否触发了告警发送函数”这种无状态副作用时，更适合用 Mock 断言告警接口被恰好调用了 1 次。
> - **常见误区**：滥用 Mock 把测试写得和内部实现细节死死绑定——哪怕代码外部行为没变，只是重构了一下内部函数调用顺序，Mock 测试就大面积变红。

### 4. [机制追问] 为什么很多并发或网络测试会出现“有时过、有时挂”的偶发失败（Flaky Test）？怎么减少它？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：核心原因是测试依赖了**不确定的线程调度、真实墙钟 `sleep` 等待、固定端口或共享全局状态**；治理方式是用**条件变量同步、虚拟可控时钟、临时随机端口 独立目录、确定性回放**。
> - **原理解释**：例如在多线程测试里写 `std::this_thread::sleep_for(50ms)` 去猜工作线程已经执行完毕，在空闲开发机上能过，在负载高的 CI 机器上就可能超时失败。改用 `std::condition_variable` 等待明确状态位，或把并发时序抽成单线程确定性状态机测试，就能彻底消除运气成分。
> - **常见误区**：发现 Flaky Test 后只是不停重跑直到变绿，或者不断把 `sleep` 时间从 `50ms` 加大到 `5s`——这只会让真正的竞态 bug 隐藏得更深。

### 5. [易混辨析] 什么是回归测试（Regression Test）？修完一个线上 bug 后标准动作是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：回归测试是确保“**这次改动没有把以前修好或正常的功能重新改坏**”；修 bug 的标准动作是**先写一个能稳定复现该 bug 的失败测试 → 再改代码让它变绿 → 将该测试永久纳入 CI 套件**。
> - **原理解释**：先看到测试变红再看到变绿，才能证明这个测试确实抓住了那个根因，而不是碰巧写了个永远通过的假断言。把历史事故沉淀成回归用例，项目的可靠度才会随时间单调上升。
> - **常见误区**：改完代码手动敲两行输入看眼输出觉得没问题就关单，几个月后另一个改动又把同一个 bug 悄无声息带回主干。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[PRJ03_错误配置日志]]
- **下一课**：[[PRJ05_依赖构建与CI]]
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]]
<!-- cs-navigation-end -->

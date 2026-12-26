# PRJ02：让模块能独立修改，让对象活得足够久

## 先把词说清楚

**模块**是一组承担同一职责的代码，不必等于一个类。**接口**是调用方可依赖的输入、输出和行为约定。**所有权**回答谁负责对象寿命与释放。**借用**允许暂时访问别人的对象，不负责销毁。**不变量**是每次公开操作结束都必须成立的状态条件。**依赖方向**说明谁需要知道谁；双向知道通常会让测试和修改相互牵扯。

本课不从“要用哪些设计模式”开始，而是处理一个具体麻烦：解析器、存储和日志全写在 main 里时，你想验证重试行为，却不得不启动终端、输入三行、再用肉眼找输出。

## 场景：明天换一个入口，今天的存储逻辑还能复用吗

最初入口是 CLI；以后可能是 GUI 或网络适配器。会改变的是怎样得到文本、怎样显示结果，不该跟着变化的是“同 ID 同载荷重放”的业务规则。所以依赖应当向核心聚拢：

```mermaid
flowchart TD
    U[stdin 命令行] --> C[CLI 适配层]
    C --> P[parse 文本到 Request]
    C --> S[Store apply]
    S --> R[Result]
    R --> F[render]
    F --> O[stdout]
    C --> L[stderr 元数据日志]
    T[单元测试] --> P
    T --> S
```

`Store` 不知道 stdin、stderr、文件描述符和退出码。测试直接构造 Request，观察 Result 与状态数量。这样替换入口时，不必把业务判断抄一份。

## 具体接口：为什么返回结构而不是打印文字

打开[完整核心接口](实验工程/include/kv.md)。`Request` 拥有 ID、key、value 字符串，`Result` 包含 ID、状态枚举、可选值和重放标记。枚举让调用方处理业务状态，而不必解析“找不到了”这句提示。

读到值 `-` 与不存在也不能混淆：前者是 `Code::ok` 且 `value` 包含字符串，后者是 `Code::not_found` 且没有 value。stdout 用 `-` 表示无值时，必须联合状态字段解释；程序内部用 optional 保留区别。

接口还要说明不变量，而不仅是函数签名：

| 表面 | 调用前提 | 完成后的保证 |
| --- | --- | --- |
| `parse(line)` | 可以是任意字节串 | 成功得到合法、拥有字符串的 Request；失败不产生业务状态 |
| `Store(config)` | 配置上下限有效 | 不满足则抛 invalid_argument，不创建半合法核心 |
| `apply(request)` | 单线程、非重入；调用方仍需允许核心校验请求 | 返回业务结果；已提交数据与去重记录一致 |
| `render(result)` | Result 来自内部可信构造路径 | 生成一行协议文本，不负责写终端 |
| `CommitGate` | 回调不重入 Store、不修改其外部业务状态 | false 表示提交前拒绝；回调异常向上传播 |

`apply` 自己再次校验请求，避免“反正只有 CLI 会调用”成为隐含条件。测试中直接传入非法枚举、非法 ID 或 GET 附带 value，也必须返回 INVALID。

## 所有权示例：string_view 的方便与代价

解析器接收 string_view 以便不复制整条输入，但成功结果必须复制出自己拥有的字符串。设想下面这段错误设计：解析后把指向 `line` 的 string_view 放进 history，下一轮 main 覆盖 `line`，历史请求的载荷也随之改变，甚至出现悬空访问。

```text
main 拥有 line
    -> parse 临时借用 line 的视图
    -> Request 拥有独立字符串
    -> Store 的 Record 保存 Request 副本
下一轮覆盖 line，不影响 Record
```

这里的拷贝是为了明确寿命。并不是所有拷贝都应消除；先证明数据还有效，再考虑性能。若改用共享缓冲区，需要明确缓冲区所有者、引用寿命和修改权限，复杂度会增加。

## 状态提交：一张 map 成功不等于请求成功

业务数据与 history 是两个关联状态。如果先改 data，再给 history 分配内存，而后一步失败，客户端重试时就无法知道前一次写入已发生。第一版用“准备副本—计算结果—记录去重—提交前 gate—交换”的方式，让两个状态作为一项本地变更提交。

```text
原 data/history 不动
  -> next_data、next_history
  -> 在副本执行操作并保存原结果
  -> gate 拒绝：丢弃副本；返回 FAULT
  -> gate 允许：交换两张 map；返回准备好的 Result
```

这提供的是**单线程进程内的状态一致性**。默认 map 类型的交换不抛异常；提交之前的分配失败不会改变原状态。它没有把操作写入磁盘，进程崩溃仍会丢失全部内容，也没有解决并发原子可见性。两次 swap 之间不能让其他线程插进来。

代价也要写明：每个新请求复制 N 条数据与 H 条历史，时间和暂时内存随 N+H 增长，连新 GET 都可能有大量拷贝。本工程选择它，是为了让新手看清提交边界。生产优化可以研究预分配、回滚守卫、单写线程或数据库事务，但每种替换都要重新证明失败路径；PRJ08 不会拿这版宣称高吞吐。

## 本章用到的头文件、库接口与命令参数速查

本课结合 `实验工程/include/kv.hpp`、`src/kv.cpp` 和 `src/cli.cpp` 解释对象所有权。`std::optional` 和异常基础见 [[PRJ01_需求与验收]]，`std::unordered_map` 的查找见 [[ALGO-02_数组前缀和差分与双指针滑动窗口]]。

### `std::string_view` 借用输入，`std::string` 持有副本

```cpp
#include <cassert>
#include <string>
#include <string_view>

int main() {
    std::string line = "GET";
    std::string_view view = line;
    std::string saved(view);
    line[0] = 'S';
    assert(view == "SET");
    assert(saved == "GET");
}
```

`<string_view>` 从 C++17 提供只读视图。`view` 指向 `line` 的字符，因此修改原字符串会改变它看到的内容；`saved` 拥有自己的副本。原字符串销毁、重分配或被复用后，不能再依赖旧视图保留原请求。工程中的 `parse(line)` 借用输入，生成的 `Request` 保存自己的字符串。

### `std::optional<std::string>` 区分空值和文字

```cpp
#include <cassert>
#include <optional>
#include <string>

int main() {
    std::optional<std::string> found = "-";
    std::optional<std::string> missing = std::nullopt;
    assert(found && *found == "-");
    assert(!missing);
}
```

第一个变量有值，值恰好是字符 `-`；第二个变量没有值。工程的 `Result` 同时用状态码和 `optional` 表示结果，格式化文本时的占位符不应覆盖这种区别。

### `unordered_map::swap` 交换两份状态

```cpp
#include <cassert>
#include <string>
#include <unordered_map>

int main() {
    std::unordered_map<std::string, int> active{{"a", 1}};
    auto staged = active;
    staged["a"] = 2;
    active.swap(staged);
    assert(active.at("a") == 2);
    assert(staged.at("a") == 1);
}
```

`swap` 交换两个映射的内容。工程先准备候选数据和历史记录，再完成提交。在工程当前使用的默认分配器等类型条件下，两次交换不抛异常；这套单线程提交安排本身不提供线程同步或持久化。

### `std::invalid_argument` 拒绝无效配置

```cpp
#include <stdexcept>
int capacity = 0;
if (capacity <= 0) {
    throw std::invalid_argument("capacity out of range");
}
```

片段需放入函数中，并由调用方捕获异常。`<stdexcept>` 的 `invalid_argument` 表示参数不满足约定。`Store` 构造函数在配置无效时抛出该异常。

### `CommitGate` 模拟提交前失败

```cpp
using CommitGate = std::function<bool()>;
```

工程中的类型别名来自 `<functional>`。回调返回 `false` 时，`Store::apply` 丢弃候选状态并返回 `FAULT`。回调不能重新调用同一个 `Store::apply`。在测试 `core.fault` 中可以观察拒绝后旧数据是否保留。

### 运行指定核心测试

```powershell
ctest --test-dir $build -R '^core\.operations$' --output-on-failure
```

`ctest` 运行构建目录注册的测试，`--test-dir` 指向构建目录，`-R` 用正则筛选测试名。`^` 和 `$` 限定完整名称，`\.` 匹配点号。`--output-on-failure` 在失败时显示测试输出。将名称换为 `core\.idempotency` 或 `core\.fault` 可分别验证重放和故障注入。

本节对照 [std::string_view](https://en.cppreference.com/w/cpp/string/basic_string_view) 和 [unordered_map::swap](https://en.cppreference.com/w/cpp/container/unordered_map/swap)，2026-12-24 核验。

---
## 动手步骤

1. 依次阅读 `include/kv.hpp`、`src/kv.cpp`、`src/cli.cpp` 及各自同名 md。画出谁拥有 Request、谁拥有 Store，标出所有借用。
2. 用测试 `core.operations` 绕过 CLI 调用核心。确认其运行无需 stdin，也不会写请求日志。
3. 在临时练习副本中增加一个合法 key 值为 `-` 的 GET 场景，证明不能把文本 `-` 本身当作不存在。
4. 阅读 `core.fault`：先让 gate 拒绝新 SET，再允许同 ID 重试。逐次记录 data/history 的大小。随后拒绝更新与删除，核对旧值还在。
5. 找到 `same_payload`，解释为什么同时比较操作、key、value。把其中一个比较在 TEMP 副本里删掉，运行 `core.idempotency`，观察测试是否抓到错误，然后恢复。
6. 写出未来接入 TCP 的最小改动表：新建传输层解析 分帧与连接管理，复用 Request/Result/Store；同时给 Store 增加完整串行化策略。不要直接让多个 worker 无锁调用同一 Store。

## 验收

你应能在不读 main 的情况下说清楚 apply 的结果、失败和寿命约定；应能解释“单张 unordered_map 的操作是安全的”为什么不足以证明整个业务安全。`core.operations`、`core.idempotency`、`core.fault` 均通过，且镜像检查能比较全部注释与代码。

将模块图给同学看，让他指出在哪里加入 JSON 格式输出。正确落点是边界格式化 适配层，而不是让 Store 开始依赖终端或 JSON 库。

## 常见错误及修正

- 所有模块都拿 `Store&`：依赖会不断扩散。只把必要能力交给使用者，第一版甚至不需要抽象基类。
- 为了“可扩展”先造十层接口：当只有一种实现时，值类型与清楚的函数往往更容易验证；接口应服务当前变化点。
- 把 raw pointer 当默认所有者：无法看出谁释放。用值、容器和 RAII 表达所有权。
- 返回容器内部字符串的引用给 CLI：下一次写入或核心析构可能使它失效。Result 拥有返回值，寿命更清楚。
- 在 gate 中再次调用 apply：这破坏非重入前提。故障注入回调仅负责决定提交是否允许。
- 只锁写 data 的一行：去重检查、容量检查和历史提交仍可能交错，必须审查完整操作的同步范围。

## 官方原始资料与阅读任务

2026-11-28已实际联网核对：

- [C++ Core Guidelines：I.2、I.11、R.1、E.6](https://isocpp.github.io/CppCoreGuidelines/CppCoreGuidelines)：阅读接口、所有权和 RAII 的规则；用自己的对象寿命图解释一次借用为何安全。
- [WG21 C++17 工作草案 N4659](https://www.open-std.org/jtc1/sc22/wg21/docs/papers/2017/n4659.pdf)：按稳定章节名查阅 `[string.view]`、`[container.requirements.general]`、`[unord.map]`。草案是语言依据，指南是工程建议；不要把不断更新的网页草案新增特性当作 C++17 已有能力。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] C++17 中的 `std::string_view`（`<string_view>`）相比 `const std::string&` 有什么优点和致命风险？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`std::string_view` 只是“**指针 + 长度**”的非拥有视图，切片和传参零拷贝；致命风险是**不延长底层字符串生命周期**，原对象销毁或重新分配后会变成**悬空视图（Dangling View）**。
> - **原理解释**：传一个字面量 `"hello"` 或 `std::string` 的子串给 `const std::string&` 可能触发临时对象构造和堆内存分配；而 `std::string_view` 只拷贝两个字（通常 16 字节）。但它**不保证以 `\0` 结尾**，也不能直接传给要求 C 字符串的 `fopen` 等接口。
> - **常见误区**：在函数里返回局部 `std::string` 的 `std::string_view`，或者把解析行缓冲区切出来的 `std::string_view` 直接存进结构体跨越读取周期使用。

### 2. [基础必答] 为什么 C++ 接口设计中应尽量遵循“谁拥有资源，谁负责释放”（RAII）？`std::unique_ptr` 和 `std::shared_ptr`（`<memory>`）怎么选？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：优先使用**独占所有权的 `std::unique_ptr`**（零额外开销，析构自动释放）；只有在生命周期确实需要**多方共同持有且无法确定谁最后结束**时，才使用引用计数的 `std::shared_ptr`。
> - **原理解释**：`std::unique_ptr` 禁止拷贝只允许移动（`std::move`），从类型系统上强迫设计者想清楚“所有权到底在谁手里”。`std::shared_ptr` 会引入原子引用计数开销，并且双方互相持有 `shared_ptr` 时会产生**循环引用导致内存泄漏**（需用 `std::weak_ptr` 打破环）。
> - **常见误区**：为了省事把所有对象指针全写成 `std::shared_ptr`，既掩盖了真实的所有权归属，又增加了无谓的原子计数和排查泄漏难度。

### 3. [易混辨析] 函数接口应该直接向 `std::cout` 打印错误文字，还是返回结构化的结果对象？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：核心业务逻辑模块**应该返回结构化结果**（如包含状态码、值或错误信息的 `struct`），把“怎么格式化展示给人类”留给最外层入口（如 CLI 或 HTTP 层）。
> - **原理解释**：如果核心存储函数里直接 `std::cout << "error\n"`，那么一旦明天要把 CLI 入口换成 TCP 服务、或者在单元测试里断言错误类型，调用方就完全拿不到可编程判断的错误结果，只能去解析脆弱的字符串。
> - **常见误区**：把业务计算、状态修改和终端打印混写在一个大函数里，导致模块无法复用、也难以写单元测试。

### 4. [机制追问] 在修改多个内存数据结构（例如同时更新 `data` 和 `history` 两张 `std::unordered_map`）时，为什么不能“改完一张再改另一张”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：如果改完第一张表后发生异常或业务校验失败，两张表就会陷入**部分提交的不一致状态**；正确做法是先在临时副本上准备好或先校验完所有条件，最后做**强异常安全的提交（如 Copy-and-Swap）**。
> - **原理解释**：例如 `std::unordered_map::insert` 可能因内存不足抛出 `std::bad_alloc` 异常。若先改了 `data` 再改 `history` 时失败，后续请求就会看到“数据已经改了、去重历史却没记上”的诡异状态。先拷贝或构造完整新状态，确认全部成功后再通过不抛异常的 `swap` 切换，就能保证“要么全生效、要么全不变”。
> - **常见误区**：只检查业务参数合法性，忘了容器插入本身在内存紧张或故障注入点上也可能失败。

### 5. [易混辨析] 什么是“头文件依赖最小化”？什么时候用前置声明，什么时候必须 `#include`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：头文件里只包含**定义接口签名所必需**的头文件；只有当类型仅以指针或引用形式出现、编译器不需要知道其内存大小时，才能用**前置声明（Forward Declaration）**代替 `#include`。
> - **原理解释**：如果某个类成员是值类型 `Foo f;` 或需要继承 `Foo`、调用 `f.bar()`，编译器必须知道 `Foo` 的完整定义，因此必须 `#include "foo.hpp"`。把仅在实现里用到的重型头文件挪到 `.cpp` 文件中，能大幅缩短编译时间并打破循环依赖。
> - **常见误区**：把所有依赖一股脑全塞进公共 `common.hpp` 里，结果改一行内部注释就引发整个项目全量重编译。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[PRJ01_需求与验收]]
- **下一课**：[[PRJ03_错误配置日志]]
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]]
<!-- cs-navigation-end -->

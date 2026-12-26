# PRJ01：把“做一个小项目”变成能验收的约定

## 先把词说清楚

**需求**说明谁在什么情况下需要什么结果。**实现方案**说明程序怎样得到这个结果；“需要查到上次设置的值”是需求，“用 unordered_map”是方案。**约束**是方案必须遵守的边界，例如 C++17、不能下载第三方库。**验收标准**是别人也能重复执行的判定规则。**回归测试**在修改后重新检查旧约定。**幂等**描述重复操作的效果；本实验还增加“同一个请求 ID 返回第一次结果”的约定，两者不能混为一谈。

这课从项目新手最容易失控的一句话开始：“写个能 SET、GET、DELETE 的服务。”这句话无法决定空值可不可以用、满了怎么办、重试是不是再做一遍，更不能决定断电后数据还在不在。

> [!tip] 最低通关标准
> 能手动按单个 ASCII 空格 `' '` 拆开命令并标出双空格 尾空格产生的空字段，能用 `32` 与 `33` 字节边界判断 ID 合法性，并分清“格式合格”与“业务读写成功”。共享工程的完整日志格式可暂缓。

## 场景：给一次本地调试保存临时标记

你正在学习 C++，想在**一个进程会话内**存放 `course=cpp17`、`mode=debug`。另一个脚本向程序 stdin 输入命令，从 stdout 读取结果。脚本有时不知道上一条命令是否处理完成，于是重发相同请求。现在需要一个小程序，让这种自动化交互有确定含义。

第一版的用户故事可以写成：作为本地脚本作者，我要在单个 CLI 进程内设置和查询 ASCII token，让重复发送同一条请求不会把后来修改的数据改回旧值。这个故事限定了使用者、交互方式、作用时间和重复请求的目的。

“服务器”在这里指提供操作能力的内存核心及 CLI 适配层。实验没有 socket、端口、数据库、恢复文件；退出后数据和去重记录全部消失。需要 TCP 或持久化时，应建立下一版需求，而不能给这版换个产品名字就宣称具备那些能力。

## 从模糊描述推导出具体选择

先确定最小业务闭环：提交一条写入，得到结构化结果，再提交读取看到相同值，最后删除并确认不存在。然后逐个追问会改变实现的边界。这里已经作出如下可测试的决定：

| 问题 | 本实验约定 | 为什么必须提前决定 |
| --- | --- | --- |
| 一条命令是什么 | `id SET key value`、`id GET key`、`id DELETE key`，单个空格分隔 | 决定解析器是否接受歧义 |
| 值里能有空格吗 | 不能；key/value 是非空、可打印 ASCII token | 不需要引号与转义状态机 |
| 是否区分大小写 | 操作名只接受大写；key/value 区分大小写 | 防止调用方猜测 |
| 满了怎么办 | 新 key 返回 `CAPACITY`；更新旧 key 仍允许 | 容量是条目数，不是写操作次数 |
| 同 ID 同载荷 | 重放原结果，`replayed=1`，不重新执行 | 避免把后来的值改回去 |
| 同 ID 不同载荷 | `CONFLICT`，数据不变 | ID 不能被“借用”执行另一项操作 |
| 去重记录满了 | 新 ID 返回 `HISTORY_FULL`；旧 ID 仍能重放或冲突判定 | 不能让满容量破坏已有承诺 |
| 一次业务失败是否占 ID | `NOT_FOUND`、`CAPACITY` 会记录；坏输入、`FAULT`、`HISTORY_FULL` 不记录 | 决定重试是否可能得到新结果 |

载荷是“操作名、key、value”的完整组合，不能只比较 key，也不能只凭一个可能碰撞的哈希值判断相等。默认数据 cap=128、去重 history=1024；单条输入最多512字节，ID最多32字节、key最多64字节、value最多256字节。ID只允许英文字母、数字、下划线和连字符。精确协议见[实验工程 README](实验工程/README.md)。

这些是本地项目设计选择，官方资料并没有要求所有 KV 都这么做。例如现实服务可能通过时间窗口清理去重记录，但那会缩短承诺期限，需要另立契约。

## 示例：验收要观察状态，而不只观察一句 OK

给定空进程，输入：

```text
a SET course cpp17
b SET course cpp20
a SET course cpp17
c GET course
a SET course rust
```

第三条必须返回第一次 `a` 的成功结果并标注重放；第四条必须读到 `cpp20`；第五条必须冲突。如果只验证第三条仍为 OK，一个“重新执行了旧写入”的错误实现也会通过。

再看反直觉的例子：第一次 `x GET missing` 返回不存在，随后 `y SET missing now` 成功，再次发送 `x GET missing` 仍返回第一次的 `NOT_FOUND`。这是**请求结果重放**，不是“查询最新值”。想查最新值，应生成新的请求 ID。

## 本章用到的头文件、库接口与命令参数速查

本课涉及的 `std::string`、`std::vector`、`std::size_t` 和标准输出见 [[ALGO-01_复杂度均摊分析与循环不变量]] 与 [[ALGO-02_数组前缀和差分与双指针滑动窗口]]。下列例子说明协议解析中额外使用的接口。头文件放在程序开头，其余语句放进 `main`。

### `std::optional` 表示可能没有结果

`<optional>` 从 C++17 起提供 `std::optional<T>`。解析失败时可以返回 `std::nullopt`。

```cpp
#include <optional>
#include <string>
std::optional<std::string> command = "GET";
if (command.has_value()) {
    std::string name = *command;  // name 是 GET
}
command = std::nullopt;
std::string fallback = command.value_or("INVALID");  // INVALID
```

`has_value()` 判断是否有值，`*command` 在有值时访问内部对象。`value_or` 接收备用值，返回内部值或备用值。空对象不能用 `*` 或 `->` 解引用。文末解析器用 `optional<Command>` 区分解析成功与失败。

### `std::runtime_error` 报告验收失败

```cpp
#include <stdexcept>
#include <iostream>
try {
    throw std::runtime_error("invalid request");
} catch (const std::exception& error) {
    std::cerr << error.what() << '\n';  // invalid request
}
```

`<stdexcept>` 提供 `runtime_error`，`what()` 返回错误描述。`catch` 在这里接住异常并将诊断写到 `<iostream>` 提供的 `std::cerr`。编译时定义 `NDEBUG` 不会关闭异常。

### `std::cerr` 输出诊断

```cpp
#include <iostream>
std::cout << "OK\n";
std::cerr << "diagnostic\n";
```

`cout` 写标准输出，`cerr` 写标准错误。脚本可以分别重定向两条流；分别读取时不能依赖两条流之间的显示顺序。

### 字节范围检查先转成 `unsigned char`

```cpp
char c = 'A';
unsigned char byte = static_cast<unsigned char>(c);
bool valid = byte >= 33 && byte <= 126;  // true
```

`char` 是否有符号取决于实现。这里先转换为无符号字节，再判断本协议接受的 ASCII 可打印范围。其他字节的处理按文末解析器的约定执行。

本节对照 [std::optional](https://en.cppreference.com/w/cpp/utility/optional)、[std::runtime_error](https://en.cppreference.com/w/cpp/error/runtime_error) 和 [标准输出流](https://en.cppreference.com/w/cpp/io/cout)，2026-12-24 核验。

---
## 动手步骤：从纸面约定走到运行结果

1. 在临时笔记中写出用户故事，明确“一个进程会话”的寿命；写出“未包含 TCP、数据库持久化”的范围边界。
2. 画出三次请求后的状态表：数据 map 有哪些 key，history 有哪些 ID。先手算，再运行，避免把程序输出当作标准答案。
3. 按实验工程 README 运行 `./verify.ps1`，记下脚本输出的 `BUILD_DIR`。构建在 TEMP，后文用 `$build` 指代这一路径。
4. 在 PowerShell 中执行下面的完整会话。终端会同时显示 stdout 结果与 stderr 日志；需要机器比较时分别重定向到 TEMP 文件。

```powershell
$build = '把 verify.ps1 输出的 BUILD_DIR 填在这里'
@('a SET course cpp17', 'b SET course cpp20', 'a SET course cpp17',
  'c GET course', 'a SET course rust') | & "$build/kv_cli.exe"
$LASTEXITCODE
```

`$build` 保存构建目录。PowerShell 的 `@(...)` 创建输入行数组，`|` 将各行送入程序的标准输入。`&` 是调用运算符，用来执行引号中的程序路径，路径包含空格时也可以使用。最后的 `$LASTEXITCODE` 显示该原生程序的退出码。

5. 用 `--cap 1` 重跑两个不同 key 的 SET，再重放第一个 ID；写下每条响应、最终条目数与退出码。CLI 会继续处理业务错误，整场会话有错误时退出1。
6. 将一次验收写成“给定／当／那么”：给定 cap=1 且已保存 `k=v`，当同一 ID 原样重发时，那么返回旧结果、标记重放、条目仍为1。它应能映射到 `core.capacity` 和 `cli.integration`。

`--cap 1` 将活跃键的数量上限设为 1，默认上限是 128。更新已有键不增加条目数。此参数限制条目数量。

## 验收：交给另一个人也能判断

完成本课应有四份小产物：一段用户故事、一张边界表、至少六条验收场景、一次可复制的执行记录。场景必须覆盖成功闭环、语法错误、缺失 key、数据满、ID冲突、满容量重放，以及重启后数据消失。

如果另一位同学还要问“容量失败后用旧 ID 重试应该成功吗”，说明约定没有完成。若测试和正文对某个场景给出不同答案，应先统一需求，再改实现；不能把测试机械改成绿色当作交付。

## 常见错误及修正

- 把“支持高并发、性能好”写成验收：没有负载、范围与指标，无法判定。先要求固定工作负载下完成全部正确性测试，性能口径到 PRJ08 再定义。
- 只列正常路径：错误路径也会产生状态，特别是失败结果是否占用 ID。用状态表核对。
- 把“限制条目数”说成“最多占128字节”：字符串、哈希桶、去重记录和提交副本都有额外内存。精确资源限制必须单独设计。
- 临时增加空格值、中文值或多行值：它们改变协议编码与边界，不是多写一个 if 就能完整支持的小修补。
- 发现新需求就随手加实现：先追加可验收场景，评估旧脚本是否兼容，再决定本版或下版。

## 官方原始资料与阅读任务

### 单步预测：尾空格与 `start` `pos` 扫描

用下标跟踪 `r2 GET tea`（`0..9`，总长 `10`）：`start` 记字段起点，`pos` 扫描 `0..line.size()`，遇 `' '` 或末尾时用 `line.substr(start, pos - start)` 切片。**预测**：如果在 `tea` 后再多加一个空格（总长 `11`），解析器会忽略、接受空值，还是拒绝？

> [!question]- 核对切片过程
> 拒绝。`pos == 10` 的空格先收下 `tea`，把 `start` 推到 `11`；循环继续到 `pos == 11`（`pos == line.size()`），此时 `pos == start` 触发空字段拒绝。

以下链接已于2026-11-28实际联网打开并核对相应章节。正文中的实验约定是本课程设计，不是原文规定。

- [NASA Systems Engineering Handbook，4.2 Technical Requirements Definition](https://www.nasa.gov/reference/4-0-system-design-processes/)：阅读输入、输出、约束的需求表达方式；把本课的一项模糊愿望改成可测条款。
- [NASA Handbook，5.3 Product Verification 与5.4 Product Validation](https://www.nasa.gov/reference/5-0-product-realization/)：前者检查实现是否符合规格，后者检查结果是否满足使用预期。试解释为何“所有单元测试通过”仍不必然意味着用户能用。
- [RFC 9110 §9.2.2 Idempotent Methods](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2)：比较“重复后的预期效果”与本实验额外提供的结果重放；本 CLI 不是 HTTP 实现。

---

## 巩固自测与动手改写

> [!note] 本节说明
> 以下 6 道检查题与 1 道独立词法边界练习用于检验协议字段、所有权与幂等检查顺序（C++17 教学示例，独立解析器不存储键值、不建网络连接）。打分口径：`0`＝不会，`1`＝需答案，`2`＝主结论正确但漏边界，`3`＝能解释并完成变式。

### Q01 · 新学

> [!question] 检查 1/6
> 本项目的最小入口、存储和网络承诺是什么？

> [!tip]- 回答后核对
> 入口是 CLI 标准输入输出，存储在单进程内存，另有独立关闭队列实验与测试。没有 TCP 监听、TLS 或磁盘恢复；CMake/CTest 能复现功能检查，不能称为真实 TCP 上线。

- [ ] 能独立回答，并说明适用边界。

### Q02 · 巩固

> [!question] 检查 2/6
> `r1` 写 `red`，`r3` 改 `blue`，再重复 `r1` 后当前值是什么？

> [!tip]- 回答后核对
> 仍是 `blue`，重复 `r1` 只回放首次 `SET` 结果并标 `replayed=1`，不重新执行。若 `r1` 负载改 `green` 则 `CONFLICT`；观察当前值要使用新的 `GET` `id`。

- [ ] 能独立回答，并说明适用边界。

### Q03 · 新学

> [!question] 检查 3/6
> `GET` 也缓存历史时，重复旧 `GET` 能保证读到最新值吗？

> [!tip]- 回答后核对
> 不能。相同 `id` 同请求回第一次 `GET` 结果，可能是旧值或 `NOT_FOUND`。想发起一次新的观察需换新 `id`；这份合同在无并发 CLI 中同样成立。

- [ ] 能独立回答，并说明适用边界。

### Q04 · 巩固

> [!question] 检查 4/6
> 为什么解析不能用宽松空白分词后直接宣称符合协议？

> [!tip]- 回答后核对
> 输入合同要求严格单 ASCII 空格，宽松流提取会吞掉多个空格或 `\t` 而接受本应拒绝的格式。严格 `split` 检查空字段和精确数量，控制字符另由 `token`（先转 `unsigned char` 防符号扩展）拒绝。

- [ ] 能独立回答，并说明适用边界。

### Q05 · 复习

> [!question] 检查 5/6
> `Command` 为何保存 `std::string` 而不是借用读取缓冲区？

> [!tip]- 回答后核对
> CLI 会重用下一行缓冲；请求若异步处理或保存历史，借用视图可能失效或内容被覆盖。拥有 `std::string` 使请求寿命独立；视图可用于解析内部，但返回接口需明确所有权。

- [ ] 能独立回答，并说明适用边界。

### Q06 · 新学

> [!question] 检查 6/6
> `history` 满时应该先检查旧 `id` 还是先拒绝所有请求？

> [!tip]- 回答后核对
> 先查旧 `id` 以允许合法重试或报告冲突，再对新 `id` 执行 `HISTORY_FULL`。若一满就先拒绝，已经提交但回复丢失的客户端无法得到原结果，破坏幂等契约。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手改写练习

> [!question] 改写任务
> 给下方独立词法解析程序（C++17 教学示例，不连接存储）补上 `GET`、`DELETE` 合法用例、**`32/33` 字节 `id`、`64/65` 字节 `key`、`256/257` 字节 `value` 及末尾空格**检查，分别写出接受或拒绝预期；并对照[实验工程](实验工程/README.md)的 `core.parser` 核对同一合同。

```cpp
// protocol_parse.cpp (C++17 教学示例：仅词法边界检查，不存储键值)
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
        if (c < 33 || c > 126) return false;  // 字节协议：拒绝空格与控制字符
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
    Command command{fields[0], fields[1], fields[2], ""};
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

> [!hint]- 卡住时先看提示
> 思路：把边界值成对检查（`32/33`、`64/65`、`256/257`），先写出每组应接受还是拒绝，再跑程序验证并和共享工程的 parser 合同逐项对照。

> [!tip]- 参考方法与验收
> 用 `std::string(n, 'a')` 拼接边界输入，等于上限应通过、多 `1` 应拒绝；`GET` `DELETE` 严格 `3` 字段，`SET` 严格 `4` 字段；尾空格使末字段为空而拒绝。只验证词法，不在解析器中插入键值；完整业务验收交给共享核心与 CLI 测试。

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

### 1. [基础必答] 为什么工程开发在写代码前要先明确“非目标（Non-goals）”和“验收标准（Acceptance Criteria）”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**验收标准**把“做完了”变成可自动验证的事实；**非目标**划清范围边界，防止需求在实现途中无限膨胀（Scope Creep）。
> - **原理解释**：没有量化验收标准时，开发者容易只测“正常输入走得通”就宣称完成，忽略了空输入、超长字段、重复请求和错误退出码。写清楚非目标（例如本阶段只做单机内存 CLI，不承诺网络协议与磁盘持久化），能让接口保持简单，也避免对外作出无法兑现的可靠性承诺。
> - **常见误区**：把“代码能编译运行”当成验收通过，或用“性能好、可扩展”等无法检验的形容词替代具体约束。

### 2. [基础必答] 什么是幂等性（Idempotency）？后端工程中最常见的去重实现方案有哪些？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：幂等性指**同一个请求执行一次和因超时重试执行多次，对系统最终状态的影响完全相同**；常用方案是**唯一请求 ID 去重表、数据库唯一约束、状态机条件更新**。
> - **原理解释**：在分布式或不稳定网络里，客户端收到超时并不等于服务端没执行——可能只是回包丢了。客户端若重试，服务端必须靠唯一 `request_id` 查已处理记录（如内存去重表 Redis `SETNX` 数据库唯一索引），如果已执行过就直接返回**当时的原结果**，而不是再次扣款或覆盖新数据。
> - **常见误区**：只记“重复请求直接报错拒绝”，却忽视了超时重试的调用方真正需要的是安全重放结果（或明确区分“重复但成功”与“参数冲突”）。

### 3. [易混辨析] 接口设计里，“严格按边界契约拒绝非法输入”和“宽松容错尽量猜用户意图”有什么取舍？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：在**系统核心协议与写路径**中应**严格校验、尽早拒绝**，避免脏数据污染状态；只有人类交互层的明确提示（如忽略首尾空白的命令行补全）才适合在文档声明的前提下做温和归一。
> - **原理解释**：如果解析器擅自吞掉多余空格、截断超长字节或把 `"16x"` 猜成 `16`，短期看“跑通了”，长期却会把客户端的协议 bug 掩盖成静默的数据损坏，线上极难排查。明确的长度上限（如 `id` 32 字节、`key` 64 字节）也能防恶意大包打爆内存。
> - **常见误区**：为了“减少报错”在后端写一堆静默截断或默认值兜底逻辑，导致数据写入后才发现内容缺了一半。

### 4. [机制追问] 为什么一个最小可用工程（MVP）常建议先定义“可重复的输入输出合同”，再讨论性能优化和架构分层？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：只有先固定外部行为合同（正确性基准），后续重构、更换底层存储或优化性能时才有**回归验证的标尺**。
> - **原理解释**：如果在需求尚未稳定时就过早引入复杂线程池、自定义内存池或分库分表，不仅拖慢交付，还会在每次需求调整时成倍放大重构成本。先做出清晰、正确、有测试覆盖的最小闭环，再针对真实瓶颈做优化，才是可控的工程节奏。
> - **常见误区**：一开始就照搬大型开源项目的目录和抽象层，结果核心业务语义（如重复 ID 如何处理、历史满时怎么淘汰）反而一直没定义清楚。

### 5. [易混辨析] 需求评审中的“功能性需求”和“非功能性需求”有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**功能性需求**描述系统“**做什么**”（如支持 `SET` `GET` `DELETE` 和幂等重试）；**非功能性需求**描述系统“**做到什么程度**”（如延迟上限、容量上限、内存限制、错误可观测性、停机不丢任务）。
> - **原理解释**：很多初学者只列功能列表，却忘了写容量上限、超时、错误返回格式和并发安全边界，结果上线后遇到第一波大流量或异常输入就直接失控。
> - **常见误区**：把非功能性需求当成“上线后再慢慢补”，实际上它们往往直接决定数据结构（如是否需要有界队列）和接口签名（如是否需要传超时 deadline）。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：起点：项目闭环首课
- **下一课**：[[PRJ02_模块接口与所有权]]
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]]
<!-- cs-navigation-end -->

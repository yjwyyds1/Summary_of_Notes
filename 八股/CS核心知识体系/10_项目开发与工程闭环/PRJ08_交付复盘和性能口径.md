# PRJ08：交付能复现的结果，用正确口径讨论性能

## 先把词说清楚

**交付物**是使用者实际获得的源码、步骤、测试和说明。**发布**把一个版本提供给使用者，**部署**把它放进运行环境，三者不能互相代替。**回滚**恢复一个先前可用状态，前提是数据和接口仍兼容。**复盘**根据事实找出系统改进点。**吞吐量**是单位时间完成的数量，**延迟**是一次操作从指定起点到终点的时间。**百分位数**描述分布位置；p99不是“最慢的那一次”。**饱和度**描述资源接近或达到容量的程度。

## 场景：你说“做完了”，接手的人却不知道怎么启动

项目新手常把“实现函数”当完成，把“测试通过”当用户手册。接手者还需要知道在哪个目录执行、工具从哪里找、输出代表什么、失败如何定位，以及哪些能力没有实现。只有把这些信息和可重复检查交到别人手里，闭环才算完成。

本批交付的是8课、独立实验源码、同名md镜像、CMake/CTest入口和验证记录。没有提交Git、没有发布产物、没有运行线上CI。CLI是进程内存会话，队列worker为独立实验，不应包装成已部署TCP数据库服务。

## 把交付拆成三种证据

**行为证据**来自测试：哪些输入对应什么响应，错误后状态是否符合约定。**环境证据**来自工具版本与构建日志：本机Windows、GCC、CMake、生成器及Debug/Release。**边界证据**说明尚未验证什么：其他操作系统、网络和数据库，以及性能、崩溃恢复和所有I/O错误。

将三者放在[验证记录](实验工程/验证记录.md)里，避免一句“全部通过”掩盖范围。11/11是CTest入口数；集成入口内有多次CLI调用，不能只凭数量比较测试质量。

> [!tip] 最低通关与八行联合验收预测
> - **八行验收输入**（已随工程保存在 [验收输入.txt](实验工程/验收输入.txt)）：`a SET tea red` → `b GET tea` → `c SET tea blue` → `a SET tea red` → `d GET tea` → `a SET tea green` → `e DELETE tea` → `f GET tea`。第 4 行回放 `a\tOK\t-\treplayed=1` 与第 5 行读出 `d\tOK\tblue\treplayed=0` 联合证明重试未误改新值。
> - **最低通关**：能写出第 4、5 行的四格制表符回复，并解释为什么该场景下 `kv_cli` 退出 `1` 而独立验收器退出 `0`。网络部署和断电恢复可暂缓。
> - **预测**：八行输出全部正确，但标准输出末尾多打印了一个空行。`kv_cli` 和验收器各自返回什么退出码？
>
> > [!question]- 分开给两个程序判分
> > `kv_cli` 仍因业务拒绝（`CONFLICT` / `NOT_FOUND`）返回 `1`。验收器读到了第 9 行（哪怕是空行），报错“出现多余协议行”并返回 `1`。第八行正常的行尾换行不会单独构成第九行。

## 示例：一条新手也能使用的交付说明

```text
入口：实验工程/README.md
前置：PowerShell、GCC13兼容C++17、CMake>=3.20、构建后端
构建：./verify.ps1；输出BUILD_DIR位于系统TEMP
运行：向BUILD_DIR/kv_cli.exe的stdin逐行输入命令
检查：CTest 11个入口；stderr与stdout分离
边界：数据/history重启丢失，无TCP，无数据库，Store非线程安全
排查：先看配置、构建、测试哪个阶段失败，再保留首条有效诊断
```

如果需要发给同学一份源码快照，include、src、tests、CMakeLists和镜像缺一项，都可能无法复现。只复制exe还会遇到运行时DLL问题。第一次先让对方按README从源码构建，检查真实步骤；不能靠作者远程口述补齐关键前置。

本地“回退”可以是重新构建上一份已保存源码，并在新进程中验证。但内存数据不会因此恢复，跨版本协议兼容也必须另测。将来有数据库迁移时，回退程序还要检查旧程序是否理解新数据形态。

## 性能先定义测量对象

测量 `Store::apply`、测量CLI整场会话、测量网络端到端响应，会得到完全不同的数值。每条结论至少附上：

| 维度 | 必须说明的内容 |
| --- | --- |
| 测量边界 | 是否包含解析、核心、日志、进程启动、管道与文件输出 |
| 工作负载 | SET/GET/DELETE比例、key分布、值大小、ID重放比例 |
| 状态 | 起始条目数、history长度、是否预热、何时重置 |
| 并发与负载模型 | 单请求顺序、固定并发，还是外部固定到达速率 |
| 配置 | Debug/Release、优化、cap/history、日志开关、工具版本 |
| 结果 | 计划/完成/成功/失败/超时数量、时间、吞吐及延迟分布 |
| 重复性 | 运行次数、原始样本、环境噪声与统计方法 |

1000条操作中有900条HISTORY_FULL，如果只报“处理1000条很快”，看起来吞吐提高，实际业务成功数量下降。至少同时报告总处理速率和成功完成速率，并按错误种类拆分。

## 本实现为什么很适合讲“口径”

每个**新ID**都会复制data和history，而重放旧ID走查询原结果路径。随着历史增长，延迟也会变。因此用一个ID反复SET得到的速度，不能代表持续写入新ID的性能；用同key覆盖也不能消除history增长。

cap限制数据条目，history限制记忆过的请求数量；两者都不是精确内存字节上限。暂存副本、桶数组、字符串与分配器开销也占资源。这个工程为了清晰展示提交边界牺牲了渐进性能，交付时应该明确代价，而不是只挑缓存命中的最快路径。

队列实验也有自己的饱和度：队列占用率、push超时比例、等待时间和任务执行时间。当前代码不采集这些指标；写在性能计划里可以，声称已有完整监控不可以。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 接口速查表（对应文末 `accept_verifier.cpp`）

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::array<std::string, 8>`（`size()` / `operator[]`） | `<array>`（C++11） | 定长数组固化 8 行预期制表符协议输出（`a\tOK\t-\treplayed=0` 等） | 聚合初始化双层花括号 `{{ ... }}` 兼容 C++11/17 严格告警 |
| `std::getline(std::cin, actual)` | `<string>`（C++98） | 逐行从 stdin 读取（消耗 `'\n'` 但 Windows 文本可能残留末尾 `'\r'`） | 需手动 `if (!actual.empty() && actual.back() == '\r') actual.pop_back();`；最后额外 `getline` 检查多余空行 |
| `std::cin.bad()` | `<iostream>`（C++98） | 检查输入流是否发生底层 I/O 错误（区别于正常的 `eof()`） | 循环结束后同时确认没有多余行且 `!cin.bad()`，防止静默吞掉读失败 |
| `std::to_string` | `<string>`（C++11） | 把 1-indexed 行号拼入报错信息，精准定位哪一行不匹配 | 注意区分 `kv_cli` 业务退出 `1` 与验收器校验通过退出 `0` |
| `std::runtime_error` / `std::exception` / `std::cout` / `std::cerr` | `<stdexcept>` / `<iostream>` | 校验失败抛异常输出到 stderr 并返回 `1`，通过输出摘要返回 `0` | 不改正式 `expected` 去凑绿灯 |
| `std::chrono::steady_clock`（正文基准建议） | `<chrono>`（C++11） | 若自建微基准驱动，应用单调时钟在精确请求边界采样 | 切忌拿 `Stopwatch` 含进程启动/管道的总耗时冒充核心单次延迟 |

### 2. 命令与参数拆解表（PowerShell 粗测脚本）

| 命令 / 参数 / 符号 | 含义与作用 | 常见误用与提示 |
| :--- | :--- | :--- |
| `1..1000 \| ForEach-Object { "r$_ SET k v" }` | 生成 1000 条不同请求 ID 的 SET 命令（`$_` 为当前循环数字 `1..1000`） | 仅测新 ID 写同一 key，不能混同于旧 ID 重放吞吐 |
| `[System.IO.File]::WriteAllLines($inputFile, $commands, [System.Text.Encoding]::ASCII)` | 按纯 **ASCII（无 UTF-8 BOM 头）** 写出文本文件 | PowerShell 5.1 默认 `Out-File` 常带 BOM 或 UTF-16LE，会污染第 1 行命令的 ID |
| `[System.Diagnostics.Stopwatch]::StartNew()` / `.Stop()` / `.Elapsed.TotalSeconds` | .NET 高精度计时器，测量**含启动、管道与文件 I/O 的整场会话耗时** | 不能将其解释为 `Store::apply` 核心延迟或 p95/p99 分布 |
| `Get-Content -LiteralPath $inputFile \| & "$build/kv_cli.exe" --cap 1 --history 2000 --log-level error > $outputFile` | 管道喂入命令，`--history 2000` 防 `HISTORY_FULL` 混入成功样本，`> $outputFile` 重定向 stdout | 先核对退出码为 `0` 且输出行数等于 `1000`，再计算 `HarnessOpsPerSecond` |
| `@(Get-Content -LiteralPath $outputFile).Count` | `@(...)` 强制包成数组再取 `.Count`，避免文件只有 1 行时变成字符串长度 | 经典 PowerShell 避坑习惯 |
| `[pscustomobject]@{ ... }` | 构造结构化对象表格打印统计结果 | 报告时必须附带工作负载、状态规模、优化级别与工具版本口径 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 动手：先做一项可解释的粗测

以下PowerShell只测**包含进程启动、PowerShell管道和文件写入的CLI会话耗时**，不是核心延迟，也没有p95/p99。用Release构建，输出放TEMP；1000个新ID覆盖同一个key，history=2000，避免容量错误混入成功路径。

```powershell
$build = '填入 Release 的 BUILD_DIR'
$inputFile = Join-Path $env:TEMP 'prj-bench-input.txt'
$outputFile = Join-Path $env:TEMP 'prj-bench-output.txt'
$commands = 1..1000 | ForEach-Object { "r$_ SET k v" }
[System.IO.File]::WriteAllLines($inputFile, $commands, [System.Text.Encoding]::ASCII)
$timer = [System.Diagnostics.Stopwatch]::StartNew()
Get-Content -LiteralPath $inputFile |
  & "$build/kv_cli.exe" --cap 1 --history 2000 --log-level error > $outputFile
$code = $LASTEXITCODE
$timer.Stop()
$completed = @(Get-Content -LiteralPath $outputFile).Count
if ($code -ne 0 -or $completed -ne 1000) { throw 'Invalid workload result' }
[pscustomobject]@{
    Completed = $completed
    Seconds = $timer.Elapsed.TotalSeconds
    HarnessOpsPerSecond = $completed / $timer.Elapsed.TotalSeconds
}
```

先核对每行状态都为OK，再解释计数。分别用100、500、1000个新ID重跑，观察增长趋势；另做同ID重放的工作负载，比较差异，但不要把两者混成一项“平均QPS”。每次独立进程重置内存，避免上一轮history影响下一轮。

如果要得到核心延迟分布，需要另建基准驱动，在明确的请求边界用steady_clock采样、预先准备输入、预热、保存样本，避免在被测区间打印；处理计时开销，规定最近秩或其他百分位算法。**本批没有实现或运行这样的基准驱动，因而没有服务延迟或QPS实测结论。**

固定并发的闭环客户端会在系统变慢时降低发请求速率，有可能漏掉原本外部到达的积压，即常说的协调遗漏问题。真实网络容量测试需额外说明负载到达模型及超时请求如何进入统计；本地CLI粗测不解决这个问题。

## 复盘：把事实变成下一次能检查的改进

不要写“因为不够细心所以出错”。用本批真实的路径问题练习一份短复盘：

```text
现象：CMake配置完成，MinGW Makefiles构建时报中文绝对源码路径依赖不存在。
影响：该组合无法直接完成实验构建；尚未执行行为测试。
证据：源码实际存在，英文TEMP暂存同样输入后构建与CTest通过。
处置：verify.ps1先检查镜像，再复制独立构建输入到英文TEMP。
长期约束：记录工具链/路径前提，禁止把配置成功等同于构建通过。
验收：Debug/Release完整执行，repo不留exe，README复现步骤一致。
```

时间线只保留有证据的事件。原因分成直接触发与流程缺口：直接触发是当前构建后端与路径组合，流程缺口是最初还没有验证实际构建。改进项要有可观察的完成条件，而不是“加强意识”。

对未来性能优化也采用同样方法：先定义瓶颈假设，剖析/测量验证，再改一个变量，用同一工作负载比较，并确认正确性测试仍通过。不要因为unordered_map查找平均O(1)，就推断整个apply是O(1)；副本、字符串、分配和日志都在完整路径里。

## 验收

你应能向接手者提供一条构建命令、一个真实环境记录、一组测试结果、一张功能边界表。性能部分至少能区分测试耗时、CLI会话吞吐、核心延迟和网络端到端延迟，并说明本批实际验证到哪一层。

交付检查包括：8课齐全；每课术语、场景、例子、动手、验收、常见错误、官方来源齐全；源码注释及md逐字镜像齐全；Debug/Release本地测试通过；不改共享导航、不commit；repo没有测试exe。引用核验日期不是永久正确保证，后续改版需重新检查相关官方原文。

## 常见错误及修正

- 把CTest总耗时当服务请求延迟：它含进程启动与测试框架，而且输入不同。
- 用平均延迟代表尾部：保存分布和样本量；小样本p99很不稳定，不能编造精度。
- 将失败请求移出统计后只报成功者速度：同时报告失败数量、错误种类和超时口径。
- 先优化再证明功能正确：幂等、故障一致性和关闭语义一旦失效，速度没有交付意义。
- 复盘只找责任人：记录哪些约束缺失、哪条检查能防止同类问题再次漏过。
- 文档写“支持Windows/Linux”但只测Windows：语言与构建写法可移植，不等于每个平台都已验证。

## 官方原始资料与阅读任务

2026-11-28实际联网核对：

- [Google SRE，Monitoring Distributed Systems](https://sre.google/sre-book/monitoring-distributed-systems/)：阅读延迟、流量、错误、饱和度四类信号，给每项写一个本地项目中可采集的观察点。
- [Google SRE，Postmortem Culture](https://sre.google/sre-book/postmortem-culture/)：对照无责复盘与可执行行动项，重写一段“加强意识”式结论。
- [CMake CTest手册](https://cmake.org/cmake/help/latest/manual/ctest.1.html)：理解测试报告说明的范围；通过测试不是部署、恢复或性能认证。

---

## 巩固自测与动手改写

> [!note] 本节说明
> 以下 6 道检查题与 1 道综合验收器练习配合[验收输入.txt](实验工程/验收输入.txt)与真实编译出的 `kv_cli` 使用（仅内存 CLI 验收，不代表真实 TCP 上线）。打分口径：`0`＝不会，`1`＝需答案，`2`＝主结论正确但漏边界，`3`＝能解释并完成变式。

### Q01 · 巩固

> [!question] 检查 1/6
> 八行验收场景中第 4、第 5 行为什么必须联合检查？

> [!tip]- 回答后核对
> 第 4 行回放 `a` 首次 `SET` 结果且 `replayed=1`，第 5 行新 `GET` 仍读 `blue`，共同说明重试没有再次写 `red`。只查回放标志可能漏掉重复副作用，只查当前值可能漏掉回复语义错误。

- [ ] 能独立回答，并说明适用边界。

### Q02 · 新学

> [!question] 检查 2/6
> 本场景 `kv_cli` 退出 `1`、验收器退出 `0` 是否矛盾？

> [!tip]- 回答后核对
> 不矛盾。场景有 `CONFLICT` 和 `NOT_FOUND`，`kv_cli` 累计业务非 `OK` 故退出 `1`；验收器确认这些正是预期便退出 `0`。退出 `2` 配置错、`3` 流或内部故障不属于本场景预期。

- [ ] 能独立回答，并说明适用边界。

### Q03 · 巩固

> [!question] 检查 3/6
> 怎样证明验收器核对的是实际工程而不是自编样本？

> [!tip]- 回答后核对
> 记录实际 `kv_cli` 可执行路径和参数，用[验收输入.txt](实验工程/验收输入.txt)启动新进程，保存它的 `stdout`、`stderr` 与退出码，再把 `stdout` 送入验收器。直接打印 `expected` 喂给自己只能检查比较器，不证明 `Store` 或 CLI 正确。

- [ ] 能独立回答，并说明适用边界。

### Q04 · 复习

> [!question] 检查 4/6
> 为什么要在队列析构前 `close()` 并 `join()`？

> [!tip]- 回答后核对
> `close()` 让等待者能观察终止并排空，`join()` 确认所有线程不再访问对象，之后才可销毁 `mutex`/CV 与数据。只设置标志而不通知或不等待线程结束，都不能保证资源寿命安全。

- [ ] 能独立回答，并说明适用边界。

### Q05 · 新学

> [!question] 检查 5/6
> 干净构建、CTest 通过和真实 TCP 上线之间有什么边界？

> [!tip]- 回答后核对
> 干净构建证明所列源能产生目标，CTest 只证明已注册用例在本次环境通过。工程没有 socket 传输或部署实现，不能推论真实 TCP、生产 SLA、持久化或跨重启去重。

- [ ] 能独立回答，并说明适用边界。

### Q06 · 巩固

> [!question] 检查 6/6
> 如果验收器报第 5 行不匹配，优先检查什么？

> [!tip]- 回答后核对
> 第 5 行是 `d` 读取当前值，应为 `blue`。先看 `a` 重试是否错误地重新执行 `SET`、`history` 匹配是否早于业务修改，再检查输出字段；保留实际记录和最小输入，不先增加重试或修改预期来掩盖缺陷。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手改写练习

> [!question] 改写任务
> 使用真实构建的 `kv_cli --cap 2 --history 16 --log-level error` 读取[验收输入.txt](实验工程/验收输入.txt)，将 `stdout` 存为 `actual.txt` 并送入下方独立验收器（C++17），确认 `kv_cli` 退出 `1` 且验收器输出 `transcript_lines=8 accepted memory_cli_only` 并退出 `0`。再复制 3 份变形输出分别**删除一行、把第 4 行改为 `replayed=0`、末尾追加一行**，另测 1 次空输入，确认 4 种反例全部让验收器返回 `1`。

```cpp
// accept_verifier.cpp (C++17 教学示例：仅核对固定 8 行标准输出)
#include <array>
#include <iostream>
#include <stdexcept>
#include <string>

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
            if (!actual.empty() && actual.back() == '\r') actual.pop_back();
            if (actual != expected[i])
                throw std::runtime_error("回复不匹配，行号=" + std::to_string(i + 1));
        }
        std::string extra;
        if (std::getline(std::cin, extra))
            throw std::runtime_error("出现多余协议行");
        if (std::cin.bad()) throw std::runtime_error("输入流读取错误");
        std::cout << "transcript_lines=8 accepted memory_cli_only\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "acceptance_failed: " << e.what() << '\n';
        return 1;
    }
}
```

> [!hint]- 卡住时先看提示
> 思路：先跑通 8 条正常验收输出（PowerShell 存文件建议 `-Encoding ascii` 防 BOM 头污染第 1 行），再故意破坏输出副本（删一行、改 `replayed=0`、多加一行、空输入），确认验收器都能返回退出码 `1` 并区分“CLI 拒绝”与“验收失败”。

> [!tip]- 参考方法与验收
> 从全新 `kv_cli --cap 2 --history 16 --log-level error` 取得真实 `stdout` 后喂入验收器，要求输出 `transcript_lines=8 accepted memory_cli_only` 且退出 `0`。4 份变形/空输入分别触发缺失、错行、多余行与空输入失败，不修改正式 `expected`。将完整 CTest 结果、CLI 退出码和比较器结果写入自己的学习记录。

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

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[PRJ07_SQL事务迁移与持久化边界]]
- **下一课**：终点：项目开发与工程闭环完结
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]]
<!-- cs-navigation-end -->

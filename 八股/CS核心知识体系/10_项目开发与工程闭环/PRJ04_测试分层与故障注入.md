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

## 示例三：关闭测试要有等待者，而不仅是空跑 close

`queue.wakeups` 用容量1的队列放入一个元素，再启动生产者提交第二个元素；生产者应等待。主线程 close 后，生产者应在自己的远期 deadline 之前返回 closed。同理，空队列上的消费者要被 close 唤醒。

测试用 promise 表示辅助线程已开始，用短暂 `future.wait_for` 观察还没完成，随后 close，再在1秒内检查 ready；辅助操作本身也有2秒deadline。这样“没有 notify”的实现会等待到自己的期限，测试会失败，而不是让进程永远挂住。不同机器的调度可能影响时序测试，因此还用 CTest 外层8秒超时兜底；它不是实时系统的精确时限保证。

worker 用例提前接受1、2、3三个整数任务，启动单线程取任务后立即 close，join 后断言处理3项、总和6。接受成功的任务必须排空；close后的新任务必须拒绝。这个 worker 独立于 Store，用来说明关闭生命周期，不能据此声称 KV 核心线程安全。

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

应能列出11个 CTest 入口，并说明其中9个为业务/队列单元组、1个为真实CLI集成、1个为镜像检查。集成入口内部还有多个会话，不能把11个入口说成只检查11条输入，也不能把每条断言当成独立测试报告。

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

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[PRJ03_错误配置日志]]
- **下一课**：[[PRJ05_依赖构建与CI]]
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]] · [[学习/00_学习进度总控台(MOC)|40 天学习进度总控台]]
<!-- cs-navigation-end -->

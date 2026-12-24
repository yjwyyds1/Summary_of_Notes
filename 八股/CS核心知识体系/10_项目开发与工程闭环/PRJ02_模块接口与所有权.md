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

> 本课为模块边界与所有权设计课（无独立内嵌 `#include` 代码块），下表对应正文引用的 `实验工程/include/kv.hpp`、`src/kv.cpp`、`src/cli.cpp` 中核心标准库接口与测试入口。

### 1. 头文件与 C++ 接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::string_view` | `<string_view>`（C++17） | 非拥有式字符串只读视图（指针 + 长度），供 `parse(line)` 零拷贝读取输入 | **致命坑**：绝不能把指向复用缓冲区 `line` 的 `string_view` 放进 `history` 或作为返回值跨行保存，否则悬垂/内容被覆盖 |
| `std::string` | `<string>`（C++98） | 拥有自身字符缓冲区的字符串，供 `Request` / `Result` / `Record` 独立持有寿命 | 当需要跨作用域或异步保存数据时，应从 `string_view` 拷贝为 `std::string` |
| `std::optional<std::string>` | `<optional>`（C++17） | 保留“成功且值为 `-`”与“`NOT_FOUND` 无值”的语义差异 | 文本协议用 `-` 占位，程序内部必须配合状态码 `Code` 与 `optional` 双重区分 |
| `std::unordered_map`（`.swap()`） | `<unordered_map>`（C++11） | 存放业务 `data` 与去重 `history`；在副本准备完成后执行 `swap` 提交 | 默认分配器下 `swap` 不抛异常，保证单线程进程内两表切换原子性；但它**不提供跨线程同步或磁盘持久化** |
| `std::invalid_argument` | `<stdexcept>`（C++98） | `Store(config)` 构造函数检测到上下限非法时抛出，拒绝生成半合法对象 | 符合 C++ Core Guidelines“构造即建立不变量”原则 |
| `CommitGate` 回调 | 工程接口（`include/kv.hpp`） | 提交前钩子函数；返回 `false` 丢弃副本并返回 `FAULT` | 调用前提是**非重入**：不可在回调内再次调用 `Store::apply` |

### 2. 命令与参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 常见误用与提示 |
| :--- | :--- | :--- |
| `ctest --test-dir $build -R 'core.operations'` | 在 `$build` 构建目录按正则 `-R` 筛选并运行单元测试 `core.operations` | `-R` 为正则匹配，写完整前缀/边界避免误跑多余用例 |
| `core.idempotency` / `core.fault` | 分别验证同 ID 重放与载荷冲突判定、提交前 `CommitGate` 拒绝不污染原状态 | 建议配合 `--output-on-failure` 在失败时直接打印断言原因 |
| 英文 `TEMP` 副本验证 | 排查 `same_payload` 改动时仅改 TEMP 副本，不污染仓库共享源码 | 若直接修改 `src/` 未同步镜像，校验脚本 `source.mirrors` 会报错 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 动手步骤

1. 依次阅读 `include/kv.hpp`、`src/kv.cpp`、`src/cli.cpp` 及各自同名 md。画出谁拥有 Request、谁拥有 Store，标出所有借用。
2. 用测试 `core.operations` 绕过 CLI 调用核心。确认其运行无需 stdin，也不会写请求日志。
3. 在临时练习副本中增加一个合法 key 值为 `-` 的 GET 场景，证明不能把文本 `-` 本身当作不存在。
4. 阅读 `core.fault`：先让 gate 拒绝新 SET，再允许同 ID 重试。逐次记录 data/history 的大小。随后拒绝更新与删除，核对旧值还在。
5. 找到 `same_payload`，解释为什么同时比较操作、key、value。把其中一个比较在 TEMP 副本里删掉，运行 `core.idempotency`，观察测试是否抓到错误，然后恢复。
6. 写出未来接入 TCP 的最小改动表：新建传输层解析/分帧与连接管理，复用 Request/Result/Store；同时给 Store 增加完整串行化策略。不要直接让多个 worker 无锁调用同一 Store。

## 验收

你应能在不读 main 的情况下说清楚 apply 的结果、失败和寿命约定；应能解释“单张 unordered_map 的操作是安全的”为什么不足以证明整个业务安全。`core.operations`、`core.idempotency`、`core.fault` 均通过，且镜像检查能比较全部注释与代码。

将模块图给同学看，让他指出在哪里加入 JSON 格式输出。正确落点是边界格式化/适配层，而不是让 Store 开始依赖终端或 JSON 库。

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

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[PRJ01_需求与验收]]
- **下一课**：[[PRJ03_错误配置日志]]
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]]
<!-- cs-navigation-end -->

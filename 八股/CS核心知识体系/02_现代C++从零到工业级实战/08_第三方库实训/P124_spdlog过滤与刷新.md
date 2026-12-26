## P124

> [!abstract] 第三方库扩展（用到再看）· spdlog 过滤与刷新
> **适用场景**：C++ 服务接入结构化日志，掌握级别过滤、同步与轮转文件、异步队列、刷新策略与 CMake 接入。
> **返回主课**：[返回 CPP-39 · 给回放记录时间并定位输入文件](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-39_chrono双时钟体系与std_filesystem.md>)
> **相邻条目**：[P123 Protobuf二进制往返](<P123_Protobuf二进制往返.md>) ← 本篇 → [P125 gRPC截止时间](<P125_gRPC截止时间.md>)

### 一、核心心智与底层机制

同一份日志配置里，文件 sink 设成 `debug`，控制台 sink 设成 `error`，但调试信息依然没有落盘。原因通常不是文件权限有问题，而是上游 `logger` 级别高于 `debug`，消息根本没有送到 sink。

一条日志从调用点到输出设备，必须依次穿过 6 道关卡：

- **编译期裁剪**：`SPDLOG_ACTIVE_LEVEL` 决定 `SPDLOG_DEBUG` 等宏是否直接从二进制里消失。
- **logger 总闸**：运行时 `logger` 级别拦截低于阈值的日志，被拦下的消息不会分发给任何 sink。
- **正文格式化**：通过内置 `fmt` 把占位符 `{}` 与实参拼接成正文字符串。
- **sink 独立过滤**：每个 sink 在上游放行前提下，再按自己的阈值决定收不收。
- **pattern 包装**：按模板加上时间戳、级别名、线程号与源码位置。
- **写入与刷新**：先进入库缓冲或异步队列，满足刷新条件或显式刷新时才提交给操作系统。

```mermaid
flowchart TD
    A["日志调用点 (SPDLOG_INFO 或 logger->info)"] --> B["编译期宏裁剪 SPDLOG_ACTIVE_LEVEL"]
    B --> C{"logger 运行时总闸放行?"}
    C -- 否 --> X["直接丢弃, 不格式化"]
    C -- 是 --> D["按占位符格式化消息正文"]
    D --> E{"同步还是异步 logger?"}
    E -- 同步 --> F["直接分发给各 sink"]
    E -- 异步 --> G["按 overflow_policy 投入线程池队列"]
    G --> H["后台线程取出并分发给各 sink"]
    F --> I["各 sink 独立过滤并应用 pattern"]
    H --> I
    I --> J{"满足 flush_on 或 flush_every?"}
    J -- 是 --> K["调用 flush 提交给操作系统"]
    J -- 否 --> L["留在库缓冲等待下一批或退出"]
```

### 二、高频常用 API 与用法逐个拆解

#### 1. 日志级别（低到高共 7 档）

| 级别枚举 | 常见用途 | 默认行为 |
| --- | --- | --- |
| `trace` | 最细粒度单步追踪 | 生产通常关闭 |
| `debug` | 开发调试与状态快照 | 测试环境开启 |
| `info` | 启动、配置与关键业务节点 | 默认总闸级别 |
| `warn` | 可恢复异常或降级告警 | 建议立即关注 |
| `err` | 单次请求或操作失败 | 常配合 `flush_on` |
| `critical` | 进程即将不可用的严重故障 | 立即刷盘告警 |
| `off` | 彻底关闭日志输出 | 压测或静默模式 |

- **宏调用 vs 成员函数**：`logger->debug("x={}", calc())` 在运行期才判断级别，`calc()` 会无条件先执行。
- **编译期零开销**：使用 `SPDLOG_DEBUG("x={}", calc())` 时，只要编译宏 `SPDLOG_ACTIVE_LEVEL` 高于 `debug`，整条语句和 `calc()` 都会被编译器直接删除。

#### 2. 默认 logger、`basic_logger_mt` 与 `rotating_logger_mt`

- **默认 logger**：`#include <spdlog/spdlog.h>` 自带全局控制台 logger，`spdlog::info(...)` 可直接调用。也可用 `spdlog::set_default_logger(my_logger)` 替换它。
- **`basic_logger_mt`**：头文件 `<spdlog/sinks/basic_file_sink.h>`，把日志持续追加到单个文件。文件会无限增长，只适合短跑任务或小型工具。
- **`rotating_logger_mt`**：头文件 `<spdlog/sinks/rotating_file_sink.h>`，参数为 `(logger名, 文件路径, 单文件字节上限, 保留历史文件数)`。写满上限后自动滚动重命名，防止打爆磁盘。
- **后缀 `_mt` 与 `_st`**：`_mt`（multi-threaded）内部加互斥锁，多线程并发写安全；`_st`（single-threaded）无锁更快，但只能单线程访问，**不可**与 `flush_every` 混用。

#### 3. 异步日志 `async_logger` 与队列溢出策略

同步日志会让业务线程等待磁盘或终端 I/O。高吞吐服务常改用 `<spdlog/async.h>`：

- **初始化线程池**：`spdlog::init_thread_pool(queue_size, thread_count)`。例如 `8192` 槽位、`1` 个后台写线程（单文件通常 `1` 个线程即可保证顺序）。
- **`async_overflow_policy::block`**：队列满时阻塞前台业务线程直到有空位。保证日志尽量不丢，但磁盘卡顿会反向拖慢业务（背压）。
- **`async_overflow_policy::overrun_oldest`**：队列满时覆盖最旧未写入日志。保护业务延迟，代价是丢弃历史日志。
- **`async_overflow_policy::discard_new`**：队列满时直接丢弃当前新日志（较新版本提供），同样以丢日志换取不阻塞业务。
- **退出排空**：进程结束前调用 `spdlog::shutdown()`，确保后台队列里剩余日志写完并释放所有 logger。

#### 4. `flush_on` vs `flush_every`

- **`logger->flush_on(spdlog::level::err)`**：每当一条级别不低于 `err` 的日志写入后立即刷新。适合保住崩溃前的关键现场。
- **`spdlog::flush_every(std::chrono::seconds(3))`**：后台定时线程每隔 3 秒批量刷新所有已注册 logger。避免频繁系统调用，但进程被 `SIGKILL` 强杀时可能丢失最近几秒缓冲。
- **三级刷新认知**：`flush()` 只把用户态缓冲交给操作系统页缓冲，**不等于**断电不丢的物理落盘（后者需 `fsync` 语义）。

#### 5. 结构化占位符 `{}` 与 `pattern` 模板

- **正文占位符 `{}`**：底层复用 `fmt` 库，类型安全且支持 `{0}` 位置索引、`{:.2f}` 浮点精度、`{:04d}` 补零宽度和 `{:#x}` 十六进制。
- **常用 `pattern` 占位符**：`set_pattern("[%Y-%m-%d %H:%M:%S.%e] [%^%l%$] [t:%t] [%n] %v")` 常用项说明：

| 占位符 | 含义 | 说明 |
| --- | --- | --- |
| `%Y-%m-%d %H:%M:%S.%e` | 日期时间与毫秒 | 排查时序必备 |
| `%^` `%$` | 颜色起止标记 | 仅彩色终端 sink 生效 |
| `%l` | 级别小写名 | 如 `info` `error` |
| `%t` | 线程 ID | 定位并发交错 |
| `%n` | logger 名称 | 区分模块来源 |
| `%s:%#` | 文件名与行号 | 需用 `SPDLOG_INFO` 宏触发 |
| `%v` | 格式化后的纯正文 | 放在模板末尾 |

#### 6. CMake 接入

```cmake
# 方式 A：系统已安装或通过包管理器（vcpkg / conan）提供 spdlog
find_package(spdlog REQUIRED)

add_executable(my_app main.cpp)
# 编译库模式（推荐大项目，减少头文件重复编译时间）
target_link_libraries(my_app PRIVATE spdlog::spdlog)
# 若改用纯头文件模式，则替换为：spdlog::spdlog_header_only

# 可选：设定编译期最低日志级别（低于此值的 SPDLOG_* 宏会被裁掉）
target_compile_definitions(my_app PRIVATE SPDLOG_ACTIVE_LEVEL=SPDLOG_LEVEL_DEBUG)
```

### 三、完整可抄用的实战代码模板

#### 模板 1：真实 spdlog 多 sink 同步与异步写法（需安装 spdlog）

```cpp
#define SPDLOG_ACTIVE_LEVEL SPDLOG_LEVEL_DEBUG // 必须在 include spdlog 之前定义
#include <chrono>                              // std::chrono::seconds
#include <memory>                              // std::make_shared
#include <spdlog/async.h>                      // init_thread_pool async_logger async_overflow_policy
#include <spdlog/sinks/basic_file_sink.h>      // basic_logger_mt
#include <spdlog/sinks/rotating_file_sink.h>   // rotating_file_sink_mt rotating_logger_mt
#include <spdlog/sinks/stdout_color_sinks.h>   // stdout_color_sink_mt
#include <spdlog/spdlog.h>                     // logger set_default_logger flush_every shutdown

int main() {
    // 1. 构建两个线程安全 sink：控制台只收 warn 及以上，轮转文件收 debug 及以上
    auto console_sink = std::make_shared<spdlog::sinks::stdout_color_sink_mt>();
    console_sink->set_level(spdlog::level::warn);
    console_sink->set_pattern("[%H:%M:%S.%e] [%^%l%$] %v");

    // 单个文件最大 5 MiB，最多保留 3 个历史归档文件
    constexpr std::size_t max_bytes = 5 * 1024 * 1024;
    auto file_sink = std::make_shared<spdlog::sinks::rotating_file_sink_mt>(
        "logs/service.log", max_bytes, 3);
    file_sink->set_level(spdlog::level::debug);
    file_sink->set_pattern("[%Y-%m-%d %H:%M:%S.%e] [%l] [t:%t] [%n] %v");

    // 2. 组合为默认同步 logger；总闸必须设为所有 sink 中的最低值（debug）
    spdlog::sinks_init_list sinks{console_sink, file_sink};
    auto main_log = std::make_shared<spdlog::logger>("svc", sinks);
    main_log->set_level(spdlog::level::debug);
    main_log->flush_on(spdlog::level::err); // 遇 err/critical 立即刷新保现场
    spdlog::set_default_logger(main_log);

    // 每 3 秒后台自动刷新一次所有 _mt logger
    spdlog::flush_every(std::chrono::seconds(3));

    // 使用 SPDLOG_* 宏可受编译期宏裁剪控制，并记录源码位置（%s:%#）
    SPDLOG_DEBUG("debug only in file, id={}", 42);
    SPDLOG_INFO("service started, port={}", 8080);
    SPDLOG_WARN("latency high, cost={:.2f}ms", 123.456);

    // 3. 常用快捷工厂：单文件持续追加 logger（独立名称，可按名获取）
    auto audit_log = spdlog::basic_logger_mt("audit", "logs/audit.log");
    audit_log->info("user={} action={}", "alice", "login");

    // 4. 异步 logger 示例：8192 槽位队列，1 个后台写线程
    spdlog::init_thread_pool(8192, 1);
    auto async_sink = std::make_shared<spdlog::sinks::rotating_file_sink_mt>(
        "logs/async.log", max_bytes, 2);
    auto async_log = std::make_shared<spdlog::async_logger>(
        "async_svc", async_sink, spdlog::thread_pool(),
        spdlog::async_overflow_policy::overrun_oldest); // 满队列覆盖最旧日志，不阻塞业务
    async_log->set_level(spdlog::level::info);
    spdlog::register_logger(async_log);
    async_log->info("async msg seq={}", 1);

    // 5. 进程退出前排空异步队列、停止定时刷新线程并释放注册表
    spdlog::shutdown();
    return 0;
}
```

#### 模板 2：纯标准 C++17 模拟两级过滤、异步环形队列与溢出策略

不依赖 spdlog，直接用 `g++ -std=c++17 -Wall -Wextra -Wpedantic` 编译运行，手推理解过滤阈值和 `overrun_oldest` 策略。

```cpp
#include <array>   // std::array
#include <cassert> // assert
#include <cstddef> // std::size_t
#include <deque>   // std::deque，模拟有界异步队列
#include <string>  // std::string

enum class Level { trace = 0, debug = 1, info = 2, warn = 3, err = 4, critical = 5, off = 6 };
enum class OverflowPolicy { block_reject, overrun_oldest }; // 用返回 false 模拟阻塞背压

struct Sink {
    Level threshold;
    int received = 0;
    int flushed = 0;

    // 返回是否接收了本次消息
    void write(Level lvl, bool force_flush) {
        if (lvl < threshold) {
            return; // 第二级：sink 独立过滤
        }
        ++received;
        if (force_flush) {
            ++flushed;
        }
    }
};

struct AsyncQueue {
    std::size_t capacity;
    OverflowPolicy policy;
    std::deque<std::string> buf;
    int dropped = 0;

    // 返回 true 表示成功入队，false 表示队满被拒（真实 block 策略会等待空位）
    bool push(std::string msg) {
        if (buf.size() >= capacity) {
            if (policy == OverflowPolicy::block_reject) {
                return false;
            }
            // overrun_oldest：丢弃队头最旧消息，腾出位置给新消息
            buf.pop_front();
            ++dropped;
        }
        buf.push_back(std::move(msg));
        return true;
    }
};

int main() {
    // 1. 验证两级过滤：logger 总闸为 warn，文件 sink 为 debug，控制台 sink 为 err
    Sink file_sink{Level::debug};
    Sink console_sink{Level::err};
    const Level logger_level = Level::warn;
    const Level flush_on_level = Level::err;

    for (Level ev : {Level::debug, Level::info, Level::warn, Level::err, Level::critical}) {
        // 第一级：总闸拦住 debug 和 info，file_sink 即使设为 debug 也收不到
        if (ev < logger_level) {
            continue;
        }
        const bool should_flush = (ev >= flush_on_level);
        file_sink.write(ev, should_flush);
        console_sink.write(ev, should_flush);
    }

    assert(file_sink.received == 3 && file_sink.flushed == 2);    // warn err critical；刷新 2 次
    assert(console_sink.received == 2 && console_sink.flushed == 2); // err critical

    // 2. 验证有界异步队列溢出策略（容量为 2）
    AsyncQueue drop_old{2, OverflowPolicy::overrun_oldest, {}, 0};
    assert(drop_old.push("m1"));
    assert(drop_old.push("m2"));
    assert(drop_old.push("m3")); // m1 被覆盖丢弃
    assert(drop_old.dropped == 1);
    assert(drop_old.buf.front() == "m2" && drop_old.buf.back() == "m3");
    return 0;
}
```

### 四、生产最常踩的 3 个坑（错对同框）

**坑 1：只调低 sink 级别，忘记调低 logger 总闸**

```cpp
// 错：logger 默认级别为 info，file_sink 设成 debug 也永远收不到 debug 日志
auto sink = std::make_shared<spdlog::sinks::basic_file_sink_mt>("app.log");
sink->set_level(spdlog::level::debug);
spdlog::logger log("app", sink);
log.debug("never printed");

// 对：总闸设为所有 sink 中最低的级别（debug），再由各 sink 各自提高阈值
log.set_level(spdlog::level::debug);
```

**坑 2：`ostream_sink_mt` 引用寿命短于 `logger`**

```cpp
// 错：函数返回后局部 ostringstream 销毁，sink 内部仍持有悬垂引用
spdlog::logger make_bad_logger() {
    std::ostringstream out;
    auto sink = std::make_shared<spdlog::sinks::ostream_sink_mt>(out);
    return spdlog::logger("bad", sink); // 未定义行为
}

// 对：确保输出流先于 sink 与 logger 声明，或由调用方传入并保证其生命周期更长
spdlog::logger make_good_logger(std::ostream& external_out) {
    auto sink = std::make_shared<spdlog::sinks::ostream_sink_mt>(external_out);
    return spdlog::logger("good", sink);
}
```

**坑 3：把外部用户输入直接当成格式串**

```cpp
// 错：如果 user_input 含 "{" 或 "{}"，会触发 fmt::format_error 甚至崩溃
std::string user_input = "{unclosed";
spdlog::info(user_input);

// 对：格式串始终保持常量字面量，用户文本作为参数传入
spdlog::info("{}", user_input);
```

### 五、记忆锚点与高频自测问答

- **总闸先行**：`logger` 级别不低于某消息时，各 `sink` 再细的过滤都无效。
- **异步必关停**：用 `async_logger` 记得退出前 `spdlog::shutdown()`，别指望业务返回等于已落盘。
- **轮转保磁盘**：长跑服务选 `rotating_logger_mt` 或 `daily_logger_mt`，少用无限增长的 `basic_logger_mt`。
- **用户串进 `{}`**：永远别把动态文本直接作为首个参数当格式模板。

**1. 已经把文件 `sink` 设为 `debug`，为什么文件里还是没有 `debug` 日志？**

> [!answer]- 展开参考回答
> 依次排查两道上游门槛：一是编译期宏 `SPDLOG_ACTIVE_LEVEL` 是否把 `SPDLOG_DEBUG` 宏裁掉了；二是 `logger` 运行时总闸级别是否高于 `debug`（默认是 `info`）。上游拦截后，下游 `sink` 阈值再低也收不到。

**2. `SPDLOG_DEBUG(...)` 和 `logger->debug(...)` 的核心性能差异是什么？**

> [!answer]- 展开参考回答
> `logger->debug("x={}", heavy())` 在运行期才判级，实参 `heavy()` 仍会被求值；`SPDLOG_DEBUG` 在 `SPDLOG_ACTIVE_LEVEL` 更高时会于编译期整条移除，既不执行 `heavy()` 也不产生判级分支，且支持 `%s:%#` 打印源码位置。

**3. `async_overflow_policy::block` 与 `overrun_oldest` 分别适合什么业务？**

> [!answer]- 展开参考回答
> 审计、账务等宁可拖慢请求也不能轻易丢日志的场景用 `block`；交易行情、高频网关等严格追求尾延迟、允许在极端磁盘抖动时丢弃旧日志的场景用 `overrun_oldest` 或 `discard_new`。

**4. `flush_on(err)` 和 `flush_every(3s)` 应该二选一还是组合使用？**

> [!answer]- 展开参考回答
> 通常组合使用：`flush_every(3s)` 保证日常 `info` 日志定期可见且避免每行刷盘拖慢吞吐；`flush_on(err)` 确保报错或致命异常发生时当场刷新缓冲，保住事故现场。

**5. 为什么多线程程序里不建议把 `basic_logger_st` 注册到 `spdlog::flush_every`？**

> [!answer]- 展开参考回答
> `flush_every` 会启动一个独立的后台定时线程去调用各 logger 的 `flush()`。如果 logger 是无锁的 `_st` 版本，业务线程写入与后台线程刷新就会形成数据竞争（未定义行为）。应改用 `_mt` 版本。

**6. 排查日志里某条记录出现两次，如何区分是业务重复调用还是 `sink` 重复挂载？**

> [!answer]- 展开参考回答
> 在日志正文里带上唯一请求序号（如 `req_id`），对照调用点计数与最终输出行数。同一 `req_id` 在调用点只触发一次却在目标文件出现两行，多半是重复添加了同一 `sink`；若调用点本身打了两次，则查业务循环或重试。

| 自测题号 | 0 分（不会） | 1 分（模糊） | 2 分（基本会） | 3 分（透彻能写） |
| --- | --- | --- | --- | --- |
| 第 1 题（两级过滤） | ☐ | ☐ | ☐ | ☐ |
| 第 2 题（宏 vs 函数） | ☐ | ☐ | ☐ | ☐ |
| 第 3 题（异步策略） | ☐ | ☐ | ☐ | ☐ |
| 第 4 题（双刷新策略） | ☐ | ☐ | ☐ | ☐ |
| 第 5 题（`_st` 竞争） | ☐ | ☐ | ☐ | ☐ |
| 第 6 题（重复排查） | ☐ | ☐ | ☐ | ☐ |

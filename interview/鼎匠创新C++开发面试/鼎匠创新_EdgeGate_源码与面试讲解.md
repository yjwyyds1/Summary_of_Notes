# EdgeGate 源码与面试讲解（免看代码速通版）

配套 [复习总入口](鼎匠创新_2026-11-24_面试复习总入口.md)。依据 `D:/project/EdgeGate` 源码整理（CMake `1.3.0`，C++20）。本文档面向**没时间翻源码**的临场复习，将架构模块、4 个核心缓冲区、9 态连接状态机、HTTP 增量解析、背压与重试条件、已知细节缺陷及真实压测口径全部展开，读完即可直接应付面试官深挖。

---

## 0. 模块与文件地图（被问项目怎么分层的直接按这张表答）

```text
D:/project/EdgeGate/
├── include/edgegate/ & src/
│   ├── event_loop.hpp       # EventLoop（epoll 封装、EventHandler 接口、close_later 延迟关 fd）
│   ├── buffer.hpp           # Buffer（r_/w_ 双指针连续缓冲、只前进读指针、按需 memmove 压缩/1.5x扩容）
│   ├── http.hpp/.cpp        # RequestHeadParser / ResponseHeadParser / ChunkedDecoder / 头重建与安全性校验
│   ├── backend.hpp/.cpp     # Backend（主动/被动健康检查、冷却时间）+ Balancer（round_robin / least_conn）
│   ├── retry.hpp/.cpp       # can_retry() 幂等性、已写字节、body 可重放、response_started 重试门禁
│   ├── config.hpp/.cpp      # Config（所有默认水位、超时、上限参数）
│   ├── proxy.hpp/.cpp       # ProxyServer / ClientConn（9态状态机）/ UpstreamConn / 空闲连接池 / on_tick
│   ├── metrics.hpp/.cpp     # Prometheus 格式指标、延迟分位数统计
│   ├── admin.hpp/.cpp       # 管理端口（健康状态、draining、metrics、trace）
│   ├── tls.hpp/.cpp         # v1.3 扩展：OpenSSL 非阻塞 TLS 封装（WANT_READ/WANT_WRITE）
│   └── h2_impl.inc          # v1.3 扩展：nghttp2 HTTP/2 会话与流控
├── apps/edgegate.cpp        # 入口：读取配置、单进程或 SO_REUSEPORT + fork 多 worker 启动
└── tests/                   # 单元测试（http/buffer/balancer/retry/config/metrics）+ integration_test.py
```

---

## 1. 一分钟 & 两分钟口述参考

### 1.1 一句话定性
EdgeGate 是一个基于 **C++20 和 Linux `epoll` 的事件驱动反向代理与负载均衡器**：单线程非阻塞事件循环（LT 模式）管理多条连接，通过连接状态机和 4 个独立 `Buffer` 处理半包/粘包/部分写，支持 HTTP/1.1 Keep-Alive 与上游连接池、流式转发、双向高低水位背压、健康检查与安全重试。

### 1.2 两分钟口述稿（直接可背）
> EdgeGate 解决的核心问题是：在单线程非阻塞事件循环下，同时代理大量可能随时半包、部分写入、甚至慢速积压的客户端和上游连接。
>
> 架构上分四层：底层是 `EventLoop` 和 `Buffer`——`EventLoop` 基于 `epoll` 水平触发（LT），配合 `close_later` 延迟关闭 fd 防止同一批事件里句柄复用；`Buffer` 用读写双偏移维护连续内存，只在必要时压缩，避免每次 `consume` 都触发 `memmove`。协议层实现了增量 `RequestHeadParser`、`ResponseHeadParser` 和 `ChunkedDecoder` 状态机，处理跨 `recv` 分段，并在转发前剥离逐跳头部、拒绝歧义长度头（如 CL+TE 共存）。
>
> 核心代理逻辑是 `ClientConn` 状态机和上游连接池：`ClientConn` 和 `UpstreamConn` 各自有 `in` 和 `out` 四个缓冲区，请求头解析完即通过 `Balancer`（轮询或最少活跃连接）选后端，优先从 `idle_pool` 用 `MSG_PEEK` 探活复用，否则非阻塞 `connect` 并等可写后用 `SO_ERROR` 确认。对于慢客户端或慢上游，使用双向高低水位背压（默认 256 KiB 暂停对方 `EPOLLIN`，降到 64 KiB 恢复）以及 128 MiB 全局缓冲预算保护内存。
>
> 可靠性方面，支持主动探测 + 被动失败冷却摘除，重试严格受 `can_retry` 约束（非幂等方法一旦写出字节不重试，正文未完整缓存不重试，收到响应头后不重试）。配套单元测试和 Python 集成测试；在 WSL2 回环、8 持久连接、小 JSON、关日志条件下，HTTP/1.1 三轮吞吐中位数约 2.59 万 req/s（P99 中位数 0.689 ms）。

---

## 2. 四大核心数据结构（不用看代码记住这 4 个模块）

### 2.1 `Buffer`：为什么不直接用 `std::string` 每次 `erase(0, n)`？ (`include/edgegate/buffer.hpp`)
- 内部持有一个 `std::vector<char> buf_` 和两个游标：`r_`（读偏移）、`w_`（写偏移）。
- `readable = w_ - r_`，`view()` 直接返回 `string_view(buf_.data() + r_, size())`。
- **关键设计**：`consume(n)` 只做 `r_ += n`，不立即搬移内存（因为解析器返回的 `string_view` 可能在当前步骤正指向已读区间，且避免 $O(n^2)$ 搬移）。
- 只有当尾部可写空间不够 `reserve(n)` 时，如果 `r_ > 0` 先把未读数据 `memmove` 到头部（`r_=0, w_=readable`）；仍不够才按 **1.5 倍**扩容（初始 4096）。

### 2.2 四个缓冲与数据流向（面试最建议画的图）
```text
客户端 Socket
    │ recv() 非阻塞读
    ▼
client.in  ──▶ RequestHeadParser / ChunkedDecoder ──▶ upstream.out
                                                           │ send() 部分写保留偏移
                                                           ▼
                                                      上游 Socket
                                                           │ recv() 非阻塞读
                                                           ▼
client.out ◀── ResponseHeadParser / ChunkedDecoder ◀── upstream.in
    │ send() 部分写保留偏移
    ▼
客户端 Socket
```
- **为什么这样解耦？**
  - 客户端与上游连接**生命周期完全独立**：一条客户端 Keep-Alive 连接可以先后复用不同后端；上游即便用 `UntilClose`（EOF 定界）回响应，代理也能给客户端改写成 `chunked` 或 `Content-Length` 保持客户端 Keep-Alive！
  - 每个连接只要记住自己的 `in`/`out` 和推进状态，部分读、部分写（`send` 只发出一半）直接保留未发送数据在 `out` 中，挂上 `EPOLLOUT` 等可写再接着发，完全不阻塞其他连接。

### 2.3 `ClientConn` 状态机（9 个枚举状态，对应 `src/proxy.cpp:228`）
```text
ReadRequest        ──(请求头解析完)──▶ Dispatching ──(需要新建TCP连接)──▶ Connecting
     ▲                                      │                             │ (EPOLLOUT + SO_ERROR=0)
     │                                      └────(从 idle_pool 借到复用)────┴──▶ SendingBody / WaitingResponse
     │                                                                              │
     │                                      ┌───────────────────────────────────────┘ (收到完整最终响应头)
     │                                      ▼
Draining ◀──(响应读完但 client.out 未发完)── StreamingResponse
     │                                      (注意：WebSocket/CONNECT 则进入 Tunneling)
     └────(client.out 发空，且 keep_client_alive)────▶ 回到 ReadRequest (重置单次请求状态)
                                                      (否则关闭进入 Closing)
```
- 即使客户端在 `SendingBody` 还没发完请求体时，上游也可能提前返回错误响应（如 413/401）直接跳进 `StreamingResponse`。
- 在一条客户端 HTTP/1.1 连接上，同一时刻只推进一条活跃请求；若客户端 pipelining 提前发来第二条请求的字节，先留在 `client.in` 里等前一条 `Draining` 完回到 `ReadRequest` 再顺序处理，避免响应串线。

### 2.4 `EventLoop` 与延迟关闭 (`include/edgegate/event_loop.hpp`)
- 每次 `run_once(timeout_ms)` 调用 `epoll_wait(..., 256, timeout_ms)`，按 `fd` 在 `handlers_` 映射表里找 `EventHandler*` 触发 `on_event(fd, events)`。
- **为什么用 LT（水平触发）而不是 ET？**
  当前 HTTP/1.1 注册没有加 `EPOLLET`。LT 的好处是语义容错高：背压暂停读再恢复时，只要内核接收缓冲里还有数据，无需额外人工补触发，epoll 就会立刻再次通知；加上背压逻辑只需精确开关 `EPOLLIN` 和 `EPOLLOUT`（有待写数据时才关注 `EPOLLOUT`，写空立刻取消防 CPU 100% 空转），代码复杂度和边界 bug 风险大幅低于 ET。
- **为什么要有 `close_later(fd)`（延迟关闭）？**
  假设 `epoll_wait` 一批返回了 5 个事件，第 1 个回调里如果直接 `::close(fd)`，第 3 个事件如果关联的是同一个 `fd` 甚至同一对上下游指针，或者中途新 `accept` 复用了刚关掉的 `fd` 号，就会导致回调打到已释放对象或错误 fd 上。所以 `close_later` 先把 `fd` 从 `epoll` 和 `handlers_` 摘除（`remove(fd)`），放进 `close_list_`，等整批事件循环处理完毕再统一 `flush_closes()` 调用 `::close(fd)`。

---

## 3. 一条 HTTP/1.1 请求的完整生命旅程（对照着讲绝不卡壳）

1. **接入客户端**：`accept_clients` 循环 `accept4(..., SOCK_NONBLOCK | SOCK_CLOEXEC)`，创建 `ClientConn`，注册 `EPOLLIN | EPOLLRDHUP`。
2. **增量解析请求头**：收到字节追加到 `client.in`，`RequestHeadParser::parse` 查找 `\r\n\r\n`：
   - 没找全返回 `NeedMore`，等待下次可读；
   - 找全后解析请求行、头部、Host、Keep-Alive、`BodyMode`（`None` / `ContentLength` / `Chunked`），生成 `request_id`，只消费头部字节，把余下字节留给正文。
3. **选后端与获取上游连接**：
   - `Balancer::select` 跳过 `unhealthy`、`draining`、还在 `cooldown_until_ms_` 冷却期和本次已尝试过的后端 `tried`。
   - **算法**：`round_robin` 轮询；`least_conn` 比较 `backend->metrics.active_connections`，**遇到活跃连接数相同时用 `round_robin_` 游标打破平局**，防止总是打第一台。
   - **连接池借用 (`acquire_upstream`)**：先从 `idle_pool[backend]` 队首取空闲连接，执行 **`recv(fd, &probe, 1, MSG_PEEK | MSG_DONTWAIT)` 探活**：返回 `EAGAIN/EWOULDBLOCK` 说明连接安静存活可用；返回 `0`（对端已关）、`>0`（脏数据）或其他错误则直接销毁换下一条。
   - 池空且未达 `max_connections`（默认 128/后端）时，发起非阻塞 `connect`：返回 `EINPROGRESS` 就进入 `Connecting` 状态挂 `EPOLLOUT`，等可写后必须用 `getsockopt(fd, SOL_SOCKET, SO_ERROR, ...)` 确认真正建连成功（**因为连接失败同样会触发 `EPOLLOUT`**）。
4. **重建请求头 & 边收边发正文**：
   - `build_request_head` 过滤逐跳头部（`Connection`、`Keep-Alive`、`Transfer-Encoding`、`TE`、`Upgrade` 等，以及 `Connection` 头里列出的自定义字段），注入 `Via`、`X-Forwarded-For`、`X-EdgeGate-Request-Id` 等。
   - 若请求带 body，一边消费 `client.in`（ContentLength 按剩余字节扣减；Chunked 过 `ChunkedDecoder` 解码后再重分块或透传），一边写入 `upstream.out` 并按需同步缓存进 `replay_body`（默认上限 1 MiB 供重试）。
5. **收上游响应 & 回写客户端**：
   - `ResponseHeadParser::parse` 解析响应头，识别响应定界模式（`HEAD`/1xx/204/304 强制无正文；`Content-Length`；`Chunked`；或者 `UntilClose` 由对端关闭定界）。
   - `build_response_head` 同样剥离逐跳头，若上游是 `UntilClose` 而客户端要保活，代理会自动给客户端转为 `Transfer-Encoding: chunked` 帧。
   - 正文写入 `client.out`，可写时 `send()` 刷出；如果没全发完就等下次 `EPOLLOUT`。
6. **收尾与上游归还 (`finish_response` -> `release_upstream`)**：
   - 上游响应收完后记录状态码与指标。满足以下条件时把上游连接归还 `idle_pool`（否则关闭）：未停机、非 `101` 升级、非 `UntilClose` EOF 定界、协议允许 Keep-Alive、没有请求体中止、`upstream.in` 无多余残留字节、且池未满（默认最多 32 空闲连接/后端）。
   - 如果此时 `client.out` 还有没发给客户端的数据，客户端进入 `Draining`，发空后若允许 Keep-Alive 回到 `ReadRequest` 复用，否则关闭。

---

## 4. 协议解析、安全边界与防歧义规则（`http.cpp`）

面试常问“HTTP 解析怎么处理半包和防止请求走私（Request Smuggling）？”按这四点答：
1. **分帧与状态机**：
   - 请求头上限默认 **32 KiB**（解析器参数可配），响应头 **64 KiB**，请求行 **8 KiB**，最多 **200** 个头字段。
   - `ChunkedDecoder` 有 5 个状态：`SizeLine -> Data -> DataCrlf -> TrailerLine -> Done`。每个状态都在字节不足时直接返回 `NeedMore`，把已消费与未消费状态保留在对象成员里，支持逐字节拆包到达（`http_test.cpp` 专门有逐字节喂入测试）。
   - 支持十六进制块大小解析 + `;` 块扩展剥离，遇 `0\r\n` 后解析 trailer 到空行结束。
2. **防 HTTP 请求走私与歧义拒绝**：
   - 同时存在 `Content-Length` 和 `Transfer-Encoding: chunked`（CL+TE）-> **直接 400 拒绝**。
   - 多个 `Content-Length` 值不一致 -> **直接 400 拒绝**（值完全相同才接受）。
   - HTTP/1.1 缺失 `Host` 或出现多个 `Host` -> **直接 400 拒绝**。
   - 拒绝 `obs-fold`（折行头部）和非法 token 字符。
3. **逐跳头部剥离**：转发前移除 `Connection` 及其列举的字段、`Proxy-Connection`、`Keep-Alive`、`TE`、`Trailer`、`Upgrade`（非升级场景），防止代理控制语义污染下一跳。

---

## 5. 背压控制、内存预算、健康检查与重试策略

### 5.1 双向背压 & 为什么用高低双水位
- **下载方向（慢客户端）**：`client.out.size() >= 256 KiB`（高水位）-> 调 `upstream->set_read_paused(true)` 摘除上游 `EPOLLIN`（不再从内核读上游数据，TCP 滑窗自然把压力传导到上游）。当客户端陆续消费使 `client.out.size() <= 64 KiB`（低水位）-> 恢复上游 `EPOLLIN`。
- **上传方向（慢上游）**：`upstream.out.size() >= 256 KiB` -> 暂停客户端 `EPOLLIN`；上游发走降到 `<= 64 KiB` -> 恢复客户端读取，并立刻再推一次 `client.in` 里的存量数据。
- **为什么必须设两个水位（滞回区 Hysteresis）？**
  如果只设一个阈值 256 KiB，缓冲区在 256 KiB 附近每读写 1 字节就会来回触发 `epoll_ctl(EPOLL_CTL_MOD)` 开关事件（抖动）。中间留出 64 KiB ~ 256 KiB 的缓冲带可以大幅减少系统调用次数。
- **全局预算**：所有连接的缓冲总量默认上限 `max_total_buffered = 128 MiB`。超限触发全局降速/暂停读取，回落到 75%（96 MiB）以下解除并在 `on_tick` 恢复。

### 5.2 重试与健康检查（`retry.cpp` & `backend.cpp`）
- **被动健康状态机**：连接失败直接触发冷却期（默认 `5000 ms`）并计入连续失败；连续失败（含 5xx 或连接错）达 `unhealthy_threshold=3` 摘除；主动探测（默认每 5s 请求 `/healthz`，超时 1s）或恢复请求连续成功 `healthy_threshold=2` 次重新标为健康。
- **`can_retry(RetryInput)` 的 4 道硬门禁**（默认 `max_attempts = 2`，即最多 1 次重试）：
  1. `response_started == true` -> **禁止重试**（已经向客户端开始响应了，不能换后端拼出两个响应头）。
  2. `attempts_done >= max_attempts` -> **禁止重试**。
  3. **非幂等保护**：如果方法不是幂等方法（如 `POST`/`PATCH`），且 `idempotent_only=true` 且 `request_bytes_written == true`（哪怕只往上游写了一个字节的请求头！）-> **禁止重试**（因为后端可能已经收到并执行了副作用）。
  4. **正文重放保护**：即使 `GET`/`PUT`/`DELETE` 等幂等方法，如果 `body_forwarded == true`（已经开始流式发正文了），必须同时满足 `body_complete && body_replayable`（即正文没超过 `1 MiB` 重放上限且已经完整收齐），否则流式发一半丢掉的前半截无法重放 -> **禁止重试**。
  - **注意**：当前设计不会仅因为上游返回 HTTP `500`/`502` 响应码就自动换后端重试（因为 `response_started` 已经置位且后端已实际处理），5xx 只参与被动健康计数。

### 5.3 超时体系（`on_tick` 默认值）
- 客户端请求头超时：`10 s`；客户端空闲：`60 s`；客户端写停顿（`out` 非空且无进展）：`30 s`
- 上游建连超时：`2 s`；上游等待响应超时：`30 s`；单请求总超时：`120 s`；TLS 握手超时：`10 s`

---

## 6. 主动坦白源码缺陷 & 完善方向（面试官最爱听的加分项！）

如果面试官问“你这个项目现在有什么缺陷，或者继续优化会改哪里？”，**直接说下面这 4 个在源码里真实存在的点**，体现极高的代码审视和工程严谨度：

1. **已定位的一个 `string_view` 悬空 Bug（绝佳 C++ 生命周期案例！）**：
   - 在 [http.cpp:572](D:/project/EdgeGate/src/http.cpp#L572) 的 `ChunkedDecoder::SizeLine` 分支中有这句：
     `const std::string_view hex = trim(line.substr(0, semi));`
   - 而 [util.cpp:65](D:/project/EdgeGate/src/util.cpp#L65) 的 `trim()` 返回值类型是 **`std::string`（按值返回临时对象）**！
   - 临时 `std::string` 在这行语句分号结束时立刻析构，导致 `hex` 变成悬空 `string_view`，下一行 `std::from_chars(hex.data(), ...)` 属于 UB（未定义行为，短字符串可能因 SSO 刚好落在栈残值上暂时蒙混过关测试，但本质是 bug）。
   - **修复方案**：把 `std::string trimmed = trim(...)` 存成局部拥有型变量，或者实现一个零拷贝的 `trim_view(std::string_view)`，只在原始 `Buffer` 未修改的前提下移动首尾游标。
2. **上游连接归还池前缺少 `upstream->out.empty()` 显式校验**：
   `finish_response` 里校验了响应完整、无残留输入、Keep-Alive 和体界限，但没显式断言 `upstream->out.empty()`（虽然通常发完才收齐响应，但显式校验不变量更安全）。
3. **超时与重试边界精细度**：
   - `StreamingResponse` 阶段（已经开始收响应头之后）的响应体读停顿目前没有纳入 `upstream_response_timeout` / `request_timeout` 检查，需补充“响应体读停顿超时”。
   - `response_started` 在完整最终响应头解析后才置位，对于收到半截响应头或 `1xx` 临时响应后断连的情形，目前仍可能触发重试判定，严格语义应把“收到任意响应字节”作为不可重试边界。
4. **当前工程化短板**：
   - 日志同步写入、DNS 构造期解析、全局内存预算未计入 `replay_body` 和底层扩容预留容量（属于应用缓冲近似限流）。

---

## 7. v1.3 扩展能力速记（被问到时能答上思路，不虚也不吹）

1. **TLS (`tls.hpp/.cpp`)**：基于 OpenSSL 非阻塞 BIO/SSL；在 `ClientConn` 里如果 `SSL_accept`/`SSL_read`/`SSL_write` 返回 `SSL_ERROR_WANT_READ` 或 `SSL_ERROR_WANT_WRITE`，通过 `io_want_read` / `io_want_write` 动态调整 epoll 事件，不阻塞线程。
2. **HTTP/2 (`h2_impl.inc`)**：基于 `nghttp2` 会话回调；支持前端 h2（TLS ALPN）和后端 h2c（prior knowledge），目前设计为请求体受有界上限保护（默认单流 8 MiB / 会话 32 MiB）收集后提交，以流式复用多路并发。
3. **多 Worker (`apps/edgegate.cpp`)**：`num_workers > 1` 时采用 **`SO_REUSEPORT` + `fork`** 独立进程模型。每个 worker 进程拥有独立的 `EventLoop`、连接池、后端健康状态和指标（进程隔离，无跨进程锁竞争，但需注意健康状态与限流是 per-worker 的）。
4. **Tunneling**：支持 `CONNECT` 建连返回 `200 Connection Established` 及 `WebSocket` 101 Upgrade，之后切入 `State::Tunneling` 做纯字节双向透传。

---

## 8. 压测口径与测试覆盖（`scripts/bench.sh` & `tests/integration_test.py`）

### 8.1 性能数字的精确口径
- **环境**：WSL2 回环网络、i5-12500H、4 vCPU、Release 编译、单 worker、`least_conn` 对 3 个 `demo_backend`、**关闭访问日志**。
- **负载**：8 条持久连接，每连接顺序发送 12500 个小 JSON 请求（每轮 10 万请求），共跑 3 轮：
  - 轮 1：`25900.758 req/s`，P99 `0.612 ms`
  - 轮 2：`25719.333 req/s`，P99 `0.843 ms`
  - 轮 3：`26560.449 req/s`，P99 `0.689 ms`
- **结论口径**：三轮 `errors=0, non_2xx=0`，吞吐中位数 **25900.758 req/s（约 2.59 万 req/s）**，三轮 P99 的中位数是 **0.689 ms**（注意：仓库 `benchmark.md` 汇总不小心写成了 0.612 ms，原始输出 `benchmark-raw.txt` 中位数确实是 0.689 ms，知道这处差异说明非常严谨）。

### 8.2 测试体系能证明什么
- **C++ 单元测试**：`http_test`（逐字节半包/chunked/非法请求头走私拒绝）、`buffer_test`、`balancer_test`、`retry_test`、`config_test`、`metrics_test`。
- **Python 集成测试 (`integration_test.py`)**：简历编写时是 18 项，当前已扩充到 22 项基础场景 + 可选 TLS/HTTP2 场景（含同连接 Keep-Alive 复用验证、大文件上传下载 MD5/SHA256 校验、后端宕机自动摘除与重启恢复、4 MiB 慢客户端每 20ms 读 16 KiB 触发水位暂停指标验证、504 超时与 GET 重试/POST 禁止重试验证）。

---

## 9. 面试高频追问快答（10 题）

1. **单线程怎么做到高并发？**
   I/O 多路复用（`epoll`）+ 非阻塞 socket + 每连接独立状态机和读写缓冲区。内核只通知就绪的连接，代理线程永不阻塞在单个连接的读写或 `connect` 上。
2. **用 LT 还是 ET？为什么？**
   HTTP/1.1 主线用的是 **LT（水平触发）**。因为我们需要频繁配合背压水位开关 `EPOLLIN`、按是否有待发数据开关 `EPOLLOUT`；LT 下恢复关注时如果内核缓冲仍有余量会自动立刻触发事件，不容易像 ET 那样因为少读一次导致连接假死。
3. **非阻塞 `connect` 返回 `EINPROGRESS` 后，收到 `EPOLLOUT` 就代表连上了吗？**
   不是。建连成功和建连失败都会让 socket 变成可写触发 `EPOLLOUT`。必须调用 `getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &len)`，检查 `err == 0` 才算真正连上，否则记录失败并触发重试或摘除逻辑。
4. **粘包/半包怎么解决？一个包里带了半个请求头怎么办？**
   `client.in` 保存未消费字节，`RequestHeadParser` 增量查找 `\r\n\r\n`，没找到就返回 `NeedMore` 保留数据等下次 `recv`；找到后只 `consume` 头部字节，正文留给后续 `Content-Length` 或 `ChunkedDecoder` 按状态机推进；如果后面还黏着下一条管线化请求，等这条响应 `Draining` 完回到 `ReadRequest` 再接着解析 `client.in`。
5. **上游连接池里的空闲连接如果被后端悄悄关了怎么处理？**
   双保险：一是从 `idle_pool` 借出时先用 `recv(fd, &probe, 1, MSG_PEEK | MSG_DONTWAIT)` 探活，返回 0 或异常立即淘汰重借；二是即便探活通过后下一毫秒对端发来 FIN/RST，实际读写失败时只要满足 `can_retry` 门禁（例如 GET 还没收到响应），仍会销毁旧连接换下一台重试。
6. **慢客户端会拖垮整个代理服务器吗？怎么防的？**
   单连接上用 `client.out` 高低水位（256 KiB / 64 KiB）暂停/恢复对应上游 `EPOLLIN`，靠 TCP 流控把背压推回上游；全局用 128 MiB 总缓冲预算限制整体内存；长期写不出去还有 `client_write_stall_ms`（30s）兜底断连。
7. **为什么 POST 请求失败一般不重试？GET 什么情况下也不能重试？**
   POST 是非幂等方法，只要向后端写出过哪怕 1 字节请求，后端可能已经收到并扣款/写库，重试会导致重复提交。GET 虽然幂等，但如果它带了超过重放缓存上限（1 MiB）的请求体且已经流式发出一部分，前面发走的数据代理手里已经没了，也无法重放；此外一旦开始向客户端发响应头（`response_started`），同样禁止重试。
8. **`least_conn` 怎么处理所有后端活跃连接数都是 0 的情况？**
   `Balancer::select` 在找最少连接时从 `round_robin_` 游标位置开始环形遍历，只在严格 `< best_load` 时更新选择并在选中后推进 `round_robin_`，这样平局时自动轮转，不会把初始流量全砸到第一台机器上。
9. **为什么 `EventLoop` 不当场 `close(fd)` 而要 `close_later`？**
   防止在一次 `epoll_wait` 返回的事件数组遍历途中关闭 fd 后，后续事件还引用同个句柄或被新 `accept` 复用了同一个 fd 号，引发状态错乱或野指针回调。
10. **谈谈你代码里最深刻的一个 C++ 教训？**
    直接举 `ChunkedDecoder` 里 `const std::string_view hex = trim(...)` 的悬空视图问题：`trim` 返回临时 `std::string`，视图绑到右值临时对象上语句结束即失效，即使测试偶尔因为 SSO 没崩也是未定义行为。以后对返回 `string_view` 的函数要格外警惕参数或辅助函数是否返回了值语义临时对象。

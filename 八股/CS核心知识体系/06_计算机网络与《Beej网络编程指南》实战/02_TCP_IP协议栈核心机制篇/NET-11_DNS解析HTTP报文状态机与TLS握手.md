---
id: NET-11
title: "NET-11：DNS 解析、HTTP 报文状态机与 TLS 1.3 握手"
aliases:
  - NET-11
  - DNS与HTTP状态机
  - TLS1.3与HTTPS握手
module: "06_计算机网络与《Beej网络编程指南》实战"
source_books:
  - "《Computer Networking: A Top-Down Approach》Ch.2.2–Ch.2.4 & Ch.8.6"
  - "《High Performance Browser Networking》Ch.4 & Ch.11–Ch.13"
prerequisites:
  - "[[NET-02_IPv4_IPv6双栈addrinfo与showip实战]]"
  - "[[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]]"
status: todo
estimated_minutes: 60
tags:
  - network
  - dns
  - http
  - tls
  - https
---

# NET-11：DNS 解析、HTTP 报文状态机与 TLS 1.3 握手

> [!abstract] 🧭 本课定位
> 学完本课，你能从字节级串讲“浏览器输入 `https://example.com` 到返回页面”的完整链路，讲透 DNS 递归 迭代分级查询、TLS 1.3 1-RTT 握手与前向保密原理，并写出一个受限的 Content-Length 教学解析器，验证拆包、累计长度与畸形输入。它没有网络读超时，不能声称抵御 Slowloris，也不是完整 HTTP/1.1 实现。
> - **跨科联动**：[[NET-02_IPv4_IPv6双栈addrinfo与showip实战]] · [[NET-07_TCP短写sendall分帧与pack754序列化]] · [[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]]
> - **上一课**：[[NET-10_滑动窗口超时重传与拥塞控制BBR]] ｜ **下一课**：无（本模块终章）

> [!note] 入门过渡与最低通关（沿网址拆清 DNS、TCP、TLS 与 HTTP 职责）
> 把 `https://example.test/health` 拆成三块：`https` 指定受保护的 HTTP（省略端口默认 `443`），`example.test` 是目标主机名，`/health` 是请求路径。DNS 只负责在 TTL 有效期内提供候选 IP（如到期时刻 `100` 时，`99` 可用、`100` 过期）；拿到 IP 后仍必须保留域名——**SNI** 帮服务端选证书，**HTTP `Host`** 帮应用路由，**证书主机名校验**帮客户端确认对端身份，三者绝不能互换。
> - **最低通关**：能沿网址指出地址、身份、路径各在哪一步使用，并区分“头部错”“正文未齐”与“响应已收齐”。
> - **可暂缓**：HTTP/2、HTTP/3 与 `chunked` 分块传输可在吃透单请求状态机后拓展。

---

## 一、为什么需要这个设计？（从痛点到直觉）

当你敲下 `https://api.demo.com/v1/pay` 并按下回车，计算机要连续跨过三道硬核鸿沟：

1. **人类记不住 IP，且全球几十亿域名不能塞进单台服务器（DNS 分层寻址痛点）**：
   网卡发包只认 IP 地址（见 [[NET-02_IPv4_IPv6双栈addrinfo与showip实战]]）。如果全网共用一张集中式 `hosts` 表，每秒上千万次查询会瞬间把中心节点打瘫；因此必须设计**本地缓存 + 根 顶级域 权威服务器分层授权**的分布式 DNS 树。
2. **公网路由器全是“透明偷窥者”，且非对称加密太慢（TLS 1.3 安全与延迟痛点）**：
   明文 HTTP 经过的每一跳路由器都能篡改你的收款账号。如果全程用 RSA/ECC 非对称加密，CPU 算力会被瞬间榨干；而 TLS 1.2 先协商参数再交换密钥需要 2 个 RTT，跨国访问光握手就要多等几百毫秒。TLS 1.3 的核心思路是：**首包盲猜曲线捎带临时公钥（1-RTT 算出共享密钥）+ 证书链防伪造 + 握手后全走高速对称加密（AES-GCM）**。
3. **TCP 是没有边界的字节流，随时把一行 HTTP 劈成两半（HTTP 增量状态机痛点）**：
   新手写 HTTP 服务端最爱写 `recv()` 一次然后 `buf.find("\r\n\r\n")`。但在真实弱网或恶意慢速攻击下，一个 `\r\n` 可能前半个 `\r` 在第 1 个 TCP 包、后半个 `\n` 在第 2 个 TCP 包；或者两个 Keep-Alive 请求粘在同一个 `recv()` 里到达。不写**有限状态机（FSM）**按字节推进，服务端就会漏包、卡死或吞掉下一条请求。

> [!summary] ⚡ 核心结论
> 1. **DNS 两种查询分工**：主机向本地 DNS（Local DNS）发起**递归查询**（“你帮我查到底”）；Local DNS 向根 `.`、顶级域 `.com`、权威服务器发起**迭代查询**（“我不知道最终 IP，但你可以去问下一级”），默认走 UDP 53 端口。
> 2. **图示 TLS 1.3 证书认证 (EC)DHE 握手**：客户端在 ClientHello 提供 key_share，服务端选择参数并返回自己的临时公钥，通常 1-RTT 完成握手；HelloRetryRequest 会增加往返。安全销毁临时秘密且无其他泄露时，仅持有证书私钥不足以解密历史会话；PSK-only 模式不能套用此结论。
> 3. **HTTP/1.1 增量状态机铁律**：必须按 `kRequestLine -> kHeaders -> kBody -> kComplete` 逐状态推进；明确限定单请求生命周期（本课实现拒绝多余字节，不实现 Keep-Alive 或流水线），累计限制请求行与全部 Header 的体积（如 8KB；空间限额不等于读超时），且 Header 键名必须转小写归一化。
> 4. **HTTP 三代演进主线**：HTTP/1.1（纯文本 + 应用层队头阻塞）$\rightarrow$ HTTP/2（二进制帧 + HPACK + 单连接多流复用，但受困于 **TCP 层丢包队头阻塞**）$\rightarrow$ HTTP/3（基于 **UDP + QUIC**，流级独立重传避免 TCP 引起的跨流队头阻塞（仍可能有流内等待、QPACK 或共享资源阻塞），并用 Connection ID 实现 Wi-Fi/5G 切换不断连）。

---

## 二、核心原理分步讲透

### 2.1 DNS 分层解析：递归查询 vs 迭代查询

当你访问 `api.demo.com` 时，操作系统先查浏览器缓存、系统 DNS 缓存和 `/etc/hosts`。若全部未命中，便向配好的 Local DNS（如运营商 DNS 或 `8.8.8.8`）发出一封 **UDP 53** 查询报文：

```mermaid
flowchart TD
    subgraph DNSHdr["DNS 固定 12 字节首部结构"]
        direction TB
        D1["Bytes 0..3: Transaction ID 事务号 (2B, 防伪造响应) | Flags 标志位 QR/Opcode/AA/TC/RD/RA (2B)"] --> D2["Bytes 4..7: Questions 问题数 (2B) | Answer RRs 回答记录数 (2B)"]
        D2 --> D3["Bytes 8..11: Authority RRs 权威记录数 (2B) | Additional RRs 附加记录数 (2B)"]
    end
```

- **`RD=1`（Recursion Desired，期望递归）**：你的电脑发给 Local DNS 时置 `RD=1`，意思是“我只等最终答案，中间跑腿你替我干”。
- **迭代查询（Iterative Query）**：Local DNS 自己没有缓存时，先问**根域名服务器（`.`）** $\rightarrow$ 根返回 `.com` 顶级域（TLD）服务器的地址 $\rightarrow$ Local DNS 再问 **`.com` 服务器** $\rightarrow$ 返回 `demo.com` 权威服务器地址 $\rightarrow$ Local DNS 最后问 **`demo.com` 权威服务器**拿到目标 IP（A/AAAA 记录），按 TTL 缓存后回传给你。
- **`TC=1`（Truncated，截断标志）与切 TCP 条件**：传统 UDP DNS 报文上限为 512 字节（EDNS0 可扩展到 1232~4096 字节）。一旦响应超过上限，服务端在头部置 `TC=1`，客户端看到后立刻改用 **TCP 53** 重新拉取完整数据（主从 DNS 同步全量区域文件 AXFR 也必须走 TCP 53）。

### 2.2 TLS 1.3 1-RTT 握手全流程与防伪造机制（RFC 8446）

TCP 三次握手（见 [[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]]）完成后，立刻进入 TLS 1.3 加密握手：

```mermaid
sequenceDiagram
    participant C as "Client (客户端)"
    participant S as "Server (服务端)"

    Note over C,S: "前置: TCP 三次握手已完成 (消耗 1-RTT)"
    C->>S: "1. ClientHello (支持套件 + 盲猜曲线 ECDHE 公钥 key_share + SNI 域名 + ALPN)"
    Note over S: "选定椭圆曲线 + 生成服务端临时公私钥 -> 用客户端公钥当场算出共享主密钥!"
    S->>C: "2. ServerHello (服务端 key_share) + [以下全加密] Certificate + CertificateVerify + Finished"
    Note over C: "① 用服务端公钥算出同一共享密钥解密 -> ② CA 根证书验签证书链 -> ③ 验签 CertificateVerify"
    C->>S: "3. [加密] Finished + [加密] 第一笔 HTTP Request 应用数据"
    S->>C: "4. [加密] HTTP Response 应用数据"
```

很多同学背过这张图，但面试一追问细节就卡壳。请彻底吃透以下 3 个核心为什么：

1. **为什么 TLS 1.3 比 TLS 1.2 少 1 个 RTT？**
   TLS 1.2 的 `ClientHello` 只发“我支持哪些算法”，等服务端回完 `ServerHello` 选定算法后，第 2 个来回才开始生成并交换公私钥（共 2-RTT）。而 TLS 1.3 客户端在发第一个 `ClientHello` 时，直接**盲猜服务端大概率支持 `X25519` 或 `P-256` 曲线**，提前生成好客户端临时公钥塞进 `key_share` 扩展带过去！服务端收到首包就能当场算出共享密钥，直接把证书和 `Finished` 加密发回，压缩到 **1-RTT**（若极小概率猜错曲线，服务端回 `HelloRetryRequest` 退化为 2-RTT）。
2. **证书是公开的，中间人黑客把真网站的 `Certificate` 原样复制发给我，我怎么识破？**
   靠两道锁配合：
   - **第一道锁（验证书不是假造的）**：证书里包含“网站域名 + 网站长期公钥 + CA 机构的数字签名”。浏览器用操作系统内置的**根 CA 公钥**验签，确认“这张证书确实是权威 CA 颁发给 `api.demo.com` 的，里面的网站长期公钥是真的”。
   - **第二道锁（验对面的人真有私钥——`CertificateVerify`）**：黑客虽然能复制公开证书，但他手里**没有该证书对应的长期私钥**！服务端必须用自己的长期私钥，对“截至目前双方所有的握手报文哈希值（Transcript Hash）”做数字签名生成 `CertificateVerify`。因为每次握手的客户端随机数和临时公钥都不同，黑客无法重放旧签名，也伪造不出新签名，当场露馅。
3. **为什么不直接用证书里的长期公私钥加密数据，非要多搞一套临时 ECDHE 密钥？**
   为了**前向保密（Perfect Forward Secrecy, PFS）**。以前 TLS 1.2 的静态 RSA 模式用服务器证书长期公钥直接加密预主密钥：一旦黑客今天把你的加密流量录下来存进硬盘，3 年后攻破服务器偷走证书私钥，就能把过去 3 年所有历史聊天和支付记录全部解密！在图示的 TLS 1.3 证书认证 (EC)DHE 模式中，证书长期私钥**只用于签名验明正身，绝不用于加密密钥**；会话密钥由临时 (EC)DHE 共享秘密派生；实现应在不再需要时安全清除秘密，仅泄露证书私钥不足以恢复该 (EC)DHE 会话密钥。

### 2.3 受限解析器的状态与边界

```mermaid
flowchart TD
    R[请求行] --> H[逐行读头部]
    H -->|空行且 CL 大于 0| B[读满 CL 字节]
    H -->|空行且 CL 为 0 或缺省| C[完成]
    B --> C
    R -->|累计超限或非法语法| E[错误]
    H -->|TE、重复头或非法 CL| E
    C -->|还有输入| E
```

每个头部字节（含请求行与 CRLF）在消费时累加，不能用“当前剩余缓冲长度”代替累计值。请求头和正文分开计数，正文随头部一次到达且超过 8KB 时，只要未超过 CL 的 1MB 限额，就不应误报头超限。

### 2.4 HTTP/1.1 vs HTTP/2 vs HTTP/3 架构演进对比

| 核心维度 | HTTP/1.1 (RFC 9112) | HTTP/2 (RFC 9113) | HTTP/3 (RFC 9114 QUIC) |
| :--- | :--- | :--- | :--- |
| **底层传输协议** | TCP | TCP | **UDP（在用户态实现可靠 QUIC）** |
| **报文编码格式** | 纯文本（`\r\n` 分隔） | **二进制帧（HEADERS DATA Frame）** | **HTTP/3 帧承载于 QUIC 流** |
| **头部压缩算法** | 无（每次重复传几 KB 的 Cookie） | **HPACK**（静态表 + 动态表 + 哈夫曼） | **QPACK**（避免动态表跨流乱序阻塞） |
| **多路复用能力** | 无（浏览器被迫对同域名开 6 条 TCP） | 单条 TCP 内按 `Stream ID` 并发交错 | 单 QUIC 连接内多 Stream 真正独立 |
| **队头阻塞（HOL）** | **应用层 + TCP 层双重阻塞** | 解决应用层阻塞，**但 TCP 丢 1 包仍卡死全连接所有流** | **避免 TCP 引起的跨流队头阻塞（仍可能有流内等待、QPACK 或共享资源阻塞）**（丢包只卡所属单个 Stream） |
| **握手建连耗时** | TCP 1-RTT + TLS 1-RTT = **2-RTT** | TCP 1-RTT + TLS 1-RTT（ALPN 捎带协商 h2）= **2-RTT** | QUIC + TLS 1.3 深度融合 = **1-RTT（复用可达 0-RTT）** |
| **移动网络切换** | 四元组改变必断连重握 | 四元组改变必断连重握 | **可变长度 Connection ID，支持受验证与策略约束的连接迁移** |

> [!note]- 🔎 进阶拓展：分块传输 `chunked` 与 HTTP 请求走私攻击（Request Smuggling）
> - **未知总长度时怎么发响应（`Transfer-Encoding: chunked`）**：当服务端动态生成大模型流式回答或大文件压缩流时，无法预先算出 `Content-Length`。此时头部改发 `Transfer-Encoding: chunked`，Body 被切成若干块：每一块先写**十六进制长度 + `\r\n`**，再写**对应字节数据 + `\r\n`**，最后以 **`0\r\n\r\n`** 宣告流结束。
> - **为什么严禁同时接受 `Content-Length` 与 `Transfer-Encoding`**：如果恶意请求同时携带这两个头，而前置反向代理（Nginx/CDN）按 `Content-Length` 切分请求边界，后置业务服务器按 `Transfer-Encoding: chunked` 切分边界，双方对“第一条请求在哪里结束”产生分歧，攻击者就能把半条恶意请求“走私”拼接到下一个正常用户的请求前面，造成高危的 **HTTP Request Smuggling。RFC 9112 §6.1/§6.3 允许拒绝，或按 TE 处理且响应后关闭连接；转发前必须移除 CL。本教学实现更严格：拒绝所有 TE（含 TE+CL），错误后调用者关闭连接**。

---

## 本章用到的头文件、API 与命令参数逐项拆解

> [!note] 本章 C++ 实验（HTTP/1.1 增量解析状态机）与章末模型均为**纯标准库、跨平台**代码；命令行实验用 `curl` 观察真实 TLS 1.3 与 ALPN。通用参考见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `std::from_chars` 与 `std::errc`（零分配整数解析）
```cpp
#include <charconv> // C++17
#include <system_error>
std::size_t val = 0;
auto [ptr, ec] = std::from_chars(sv.data(), sv.data() + sv.size(), val);
bool ok = (ec == std::errc{} && ptr == sv.data() + sv.size());
```
不修改全局 `errno`，无 locale 依赖。**必须同时校验 `ec == std::errc{} && ptr == last`**，否则会放过 `"2x"` 这类尾部垃圾。

### `std::string_view` 与 `std::unordered_map`
- `std::string_view`（`<string_view>`，C++17）：`remove_prefix(1)` `remove_suffix(1)` 原地去首尾空白，调用前须先判 `!v.empty()` 防 UB。
- `std::unordered_map<K, V>`（`<unordered_map>`，C++11）：用 `count(k)` 或 C++20 `contains(k)` 查存在，**绝不用 `headers[key]`**（会静默插入空值）；`emplace(std::move(k), std::string(v))` 原地插入。

### 其余标准库与调试工具
- `std::string` `std::optional` `std::nullopt` `std::runtime_error` `std::length_error` `std::logic_error` `std::move` `std::size_t` 详见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。
- `assert(expr)`（`<cassert>`）：**加 `-DNDEBUG` 时会被彻底移除**，切勿把有副作用的调用写进 `assert(...)`。
- `getaddrinfo` `gai_strerror` `freeaddrinfo` 详见 [[NET-02_IPv4_IPv6双栈addrinfo与showip实战]]。

### `curl` TLS 1.3 观测与编译运行命令
```bash
mkdir -p ~/cs-lab/net-11 && cd ~/cs-lab/net-11
curl -v --tlsv1.3 --http2 https://example.com -o /dev/null
g++ -std=c++20 -O2 -Wall -Wextra -Wpedantic net11_http_fsm.cpp -o http_fsm
./http_fsm
```
- `curl -v --tlsv1.3 --http2 ... -o /dev/null`：`-v` 打印 TLS 握手日志；`--tlsv1.3` 强制 TLS 1.3；`--http2` 在 ALPN 通告 `h2`；`-o /dev/null` 丢弃网页正文（Windows PowerShell 改用 `NUL` 且写 `curl.exe`）。
- `-Wpedantic` 开启最严格 ISO C++ 合规检查；编译章末 C++17 模型改用 `-std=c++17` 即可。

---

## 三、动手实践：分步拆解与可运行实验

### 3.1 命令行实战：逐步透视 DNS 与 TLS 1.3 握手

#### 步骤 1：创建本课实验工作目录

我们在本地建立独立的实验沙箱目录并进入该目录：

```bash
mkdir -p ~/cs-lab/net-11 && cd ~/cs-lab/net-11
```

- **参数与符号逐个解释**：`mkdir -p` 中的 `-p`（parents）表示若父目录 `~/cs-lab` 不存在则一并创建且已存在时不报错；`&&` 表示前一条命令成功（退出码 `0`）后才继续执行 `cd`。

#### 步骤 2：用 `curl` 透视 TLS 1.3 的 1-RTT 握手与 ALPN 协议协商

向真实 HTTPS 站点发起请求，观察 TLS 1.3 握手过程以及如何通过 ALPN 零额外 RTT 协商出 HTTP/2：

```bash
curl -v --tlsv1.3 --http2 https://example.com -o /dev/null
```

- **参数与符号逐个解释**：
  - `-v`（verbose）：打印详细调试日志（`>` 为客户端发出，`<` 为服务端返回，`*` 为 TCP/TLS 内部握手状态）。
  - `--tlsv1.3`：强制要求使用 TLS 1.3 协议进行加密握手。
  - `--http2`：在 TLS `ClientHello` 的 ALPN 扩展中声明优先支持 `h2`。
  - `-o /dev/null`：将下载的 HTML 网页正文丢弃到空设备 `/dev/null`，只看握手过程。
- **预期输出与关键字段解读**：

```text
* Connected to example.com (93.184.215.14) port 443
* ALPN: curl offers h2,http/1.1
* TLSv1.3 (OUT), TLS handshake, Client hello (1):
* TLSv1.3 (IN), TLS handshake, Server hello (2):
* TLSv1.3 (IN), TLS handshake, Encrypted Extensions (8):
* TLSv1.3 (IN), TLS handshake, Certificate (11):
* TLSv1.3 (IN), TLS handshake, CERT verify (15):
* TLSv1.3 (IN), TLS handshake, Finished (20):
* TLSv1.3 (OUT), TLS handshake, Finished (20):
* SSL connection using TLSv1.3 / TLS_AES_256_GCM_SHA384 / X25519 / id-ecPublicKey
* ALPN: server accepted h2
```

- **输出怎么看**：① `ALPN: curl offers h2,http/1.1` 与 `server accepted h2` 证明在 `Client hello (1)` 中捎带完成了 HTTP/2 协议升级；② `TLS_AES_256_GCM_SHA384 / X25519` 证明双方采用 `X25519` 椭圆曲线完成临时 ECDHE 密钥交换（前向保密），后续报文由 `AES_256_GCM` 对称加密。

---

### 3.2 先读支持范围

| 输入 职责 | 本课行为 |
| --- | --- |
| 请求行 | 仅 GET/POST、HTTP/1.1、以 `/` 开头的可打印 ASCII 目标 |
| Host | 必须存在且非空；未完整校验 authority 语法 |
| 正文 | 单个十进制 Content-Length，0～1MB；无 CL 视作 0 |
| 头部限制 | 请求行、头字段、所有 CRLF 共计最多 8192 字节，跨 feed 累计 |
| TE、重复 CL、其他重复头 | 全部拒绝；这是比 RFC 更窄的教学策略 |
| chunked、CONNECT、Upgrade、Expect | 未实现相应协议行为；禁止用它接通用 HTTP 客户端 |
| Keep-Alive 流水线 | 未实现；完成后额外字节报错，每条连接只处理一个请求后关闭 |
| EOF | 调用 `finish()`，未收全则报错 |
| 超时 速率 连接数 状态码 发送响应 | 均由调用者实现；本例没有 socket 和定时器 |

Slowloris 可以一直在限额内缓慢发送。实际服务还需绝对头部截止时间、正文超时、最低接收速率、连接数预算和背压；不能仅在新数据到达时检查超时，否则完全不再发送的连接无法被清理。

### 3.3 单文件代码与边界测试

保存为 `net11_http_fsm.cpp`。`feed` 按字节推进，分配内部空间前先检查头部累计预算；不会先复制整个外部 chunk。正文最多存储 1MB；`std::string` 的容量和容器开销不等于精确进程内存上限，内存分配异常也须由调用者处理。

```cpp
#include <cassert>
#include <charconv>
#include <cstddef>
#include <iostream>
#include <string>
#include <string_view>
#include <system_error>
#include <unordered_map>

enum class ParseState { kRequestLine, kHeaders, kBody, kComplete, kError };

// 单请求、Content-Length 子集；调用者必须另行实施读超时和连接限额。
class HttpRequestParser {
public:
    static constexpr std::size_t kMaxHeaderBytes = 8192; // 含请求行及所有 CRLF
    static constexpr std::size_t kMaxBodyBytes = 1048576;
    ParseState feed(std::string_view chunk) {
        if (state_ == ParseState::kError) return state_;
        if (state_ == ParseState::kComplete) {
            if (!chunk.empty()) state_ = ParseState::kError;
            return state_;
        }
        // 逐字节消费，不把任意大的 chunk 先 append 到内部缓冲。
        for (char c : chunk) {
            if (state_ == ParseState::kComplete) return fail(); // 不支持流水线
            if (state_ == ParseState::kBody) {
                body.push_back(c); // CL 已验证 <= kMaxBodyBytes
                if (body.size() == content_length_) state_ = ParseState::kComplete;
                continue;
            }
            if (header_bytes_ == kMaxHeaderBytes) return fail();
            ++header_bytes_; // 已消费行也计入总额，跨 feed 永不清零
            line_.push_back(c);
            if (c != '\n') continue;
            if (line_.size() < 2 || line_[line_.size()-2] != '\r') return fail();
            line_.resize(line_.size()-2);
            bool ok = state_ == ParseState::kRequestLine
                      ? request_line(line_) : header_line(line_);
            line_.clear();
            if (!ok) return fail();
        }
        return state_;
    }
    // TCP EOF 时调用：缺少头结束或 body 不完整均失败。
    ParseState finish() {
        return state_ == ParseState::kComplete ? state_ : fail();
    }
    std::string method, path, version, body;
    std::unordered_map<std::string, std::string> headers;
private:
    ParseState state_ = ParseState::kRequestLine;
    std::string line_;
    std::size_t header_bytes_ = 0, content_length_ = 0;
    ParseState fail() { return state_ = ParseState::kError; }
    static bool token(unsigned char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
               (c >= '0' && c <= '9') ||
               std::string_view("!#$%&'*+-.^_`|~").find(static_cast<char>(c)) != std::string_view::npos;
    }
    bool request_line(const std::string& s) {
        auto a = s.find(' '), b = s.find(' ', a == s.npos ? 0 : a+1);
        if (a == s.npos || b == s.npos || a == 0 || b == a+1 ||
            s.find(' ', b+1) != s.npos) return false;
        method=s.substr(0,a); path=s.substr(a+1,b-a-1); version=s.substr(b+1);
        if ((method != "GET" && method != "POST") || path[0] != '/' ||
            version != "HTTP/1.1") return false;
        for (unsigned char c : path) if (c <= 32 || c >= 127 || c == '#') return false;
        state_ = ParseState::kHeaders;
        return true;
    }
    bool header_line(const std::string& s) {
        if (s.empty()) {
            if (!headers.count("host") || headers.at("host").empty()) return false;
            state_ = content_length_ ? ParseState::kBody : ParseState::kComplete;
            return true;
        }
        auto colon = s.find(':');
        if (colon == s.npos || colon == 0) return false;
        std::string key = s.substr(0,colon);
        for (char& c : key) {
            if (!token(static_cast<unsigned char>(c))) return false;
            if (c >= 'A' && c <= 'Z') c = static_cast<char>(c-'A'+'a');
        }
        std::string_view v(s.data()+colon+1,s.size()-colon-1);
        while (!v.empty() && (v.front() == ' ' || v.front() == '\t')) v.remove_prefix(1);
        while (!v.empty() && (v.back() == ' ' || v.back() == '\t')) v.remove_suffix(1);
        for (unsigned char c : v) if ((c < 32 && c != '\t') || c == 127) return false;
        // 比 RFC 更窄：所有重复头都拒绝；TE 即使没有 CL 也拒绝。
        if (key == "transfer-encoding" || headers.count(key)) return false;
        if (key == "content-length") {
            if (v.empty()) return false;
            std::size_t n = 0;
            auto [ptr,ec] = std::from_chars(v.data(),v.data()+v.size(),n);
            if (ec != std::errc{} || ptr != v.data()+v.size() || n > kMaxBodyBytes) return false;
            content_length_ = n;
        }
        headers.emplace(std::move(key),std::string(v));
        return true;
    }
};

int main() {
    const std::string head = "POST /v1/pay HTTP/1.1\r\nHost: demo\r\nContent-Length: 4\r\n\r\n";
    const std::string req = head + "data";
    // 每个切分位置都验证，包括 CRLF 和 body 内部。
    for (std::size_t i=0; i<=req.size(); ++i) {
        HttpRequestParser p;
        p.feed(std::string_view(req).substr(0,i));
        assert(p.feed(std::string_view(req).substr(i)) == ParseState::kComplete);
        assert(p.body == "data");
    }
    auto bad = [](const std::string& s) { HttpRequestParser p; assert(p.feed(s)==ParseState::kError); };
    bad("GET / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n");
    bad("POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\nContent-Length: 0\r\n\r\n");
    bad("POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 2x\r\n\r\n");
    bad("POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 1048577\r\n\r\n");
    bad("GET / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\nContent-Length: 0\r\n\r\n");
    bad("GET / HTTP/1.1\r\nHost: x\r\n\r\nGET / HTTP/1.1\r\n");
    HttpRequestParser total;
    total.feed("GET / HTTP/1.1\r\nHost: x\r\n");
    for (int i=0;i<2000;++i) total.feed("X"+std::to_string(i)+": a\r\n");
    assert(total.feed("\r\n")==ParseState::kError);
    HttpRequestParser huge;
    assert(huge.feed(std::string(9000,'x'))==ParseState::kError);
    HttpRequestParser large;
    assert(large.feed("POST / HTTP/1.1\r\nHost: x\r\nContent-Length: 9000\r\n\r\n"+std::string(9000,'a'))==ParseState::kComplete);
    HttpRequestParser short_body;
    short_body.feed(head+"da"); assert(short_body.finish()==ParseState::kError);
    std::cout << "HTTP subset boundary tests passed\n";
}
```

编译运行：

```bash
g++ -std=c++20 -O2 -Wall -Wextra -Wpedantic net11_http_fsm.cpp -o http_fsm
./http_fsm
```

预期输出 `HTTP subset boundary tests passed`。断言覆盖每个切分位置、TE、TE+CL、重复 CL、非法 超限 CL、分批累计头超限、单行超限、头与 9000 字节正文同批到达、不完整 EOF 和流水线拒绝。它们是边界功能测试，未做网络压测或 Slowloris 防御验证。额外练习：补充裸 LF、冒号前空白、折叠头和数字溢出用例。

---

## 四、常见误区

1. 解析完一行就 erase 后检查缓冲长度，会漏掉“许多短头字段分批发送”的累计超限。
2. 没有计时器与连接预算，限制头大小不能防止慢连接占住 fd。
3. CL/TE 要在插入会覆盖同名键的 map 前检查；本例直接拒绝重复头和所有 TE。
4. 单请求 API 不能声称保留并处理下一条请求。若要扩展流水线，应返回精确消费字节数并实现重置，另测剩余字节的生命周期。
5. `getaddrinfo` 失败返回 `EAI_*` 错误码，必须用 `gai_strerror` 解释（仅 `EAI_SYSTEM` 再看 `errno`），且成功后须 `freeaddrinfo`；同时不可误以为 TLS 会隐藏目标 IP 或包长。
6. `std::from_chars` 解析 `Content-Length` 时不能只看 `ec == std::errc{}`，还必须确认 `ptr == last`，防止 `"2x"` 这类尾部垃圾被放过；底层 TCP EOF、TLS `close_notify` 与 HTTP 正文完整性分属不同层次。

---

## 五、自测与面试追问

1. **TLS 1.3 提速与前向保密**：TLS 1.3 是如何把 TLS 1.2 的 2-RTT 握手降到 1-RTT 的？如果 5 年后某银行服务器的 HTTPS 证书私钥被黑客盗走，黑客能解密今天录下的 TLS 1.3 抓包流量吗？为什么？
2. **HTTP/2 与 HTTP/3 的队头阻塞差异**：HTTP/2 已经实现了单连接多 Stream 并发复用，为什么在丢包率 2% 的弱网下反而可能比 HTTP/1.1 开 6 条连接更卡？HTTP/3 是怎么根治的？
3. **DNS 协议细节**：DNS 为什么默认用 UDP 而不是 TCP？在什么情况下 DNS 客户端必须自动切换到 TCP 53 端口？

> [!tip]- 💡 点击查看解析
> 1. **TLS 1.3 1-RTT 与 PFS 解析**：
>    - **1-RTT 原理**：客户端在首个 `ClientHello` 中盲猜主流椭圆曲线（如 `X25519`），并通过 `key_share` 扩展直接带上客户端临时 ECDHE 公钥；服务端收到后生成服务端临时公私钥当场算出共享密钥，在 `ServerHello` 后直接加密发回证书与 `Finished`，仅需 1-RTT。
>    - **5 年后私钥泄露能否解密**：在图示的 (EC)DHE 模式、临时秘密已安全销毁且无其他泄露的前提下，不能仅凭证书私钥解密。本课图示的证书认证 (EC)DHE 握手提供前向保密；TLS 1.3 也允许不使用 (EC)DHE 的 PSK-only 模式，不能一概而论。在图示握手中，服务器长期证书私钥只用于在 `CertificateVerify` 中签名防伪造，不参与加密会话密钥；还需实现安全清除临时秘密。
> 2. **HTTP/2 vs HTTP/3 队头阻塞解析**：
>    - HTTP/2 所有 Stream 复用在**同一条 TCP 连接**上，一旦丢 1 个 TCP 包，内核 TCP 协议栈为了按序交付会把后续到达的所有其他 Stream 的包全部卡在内核缓冲区等待重传（**TCP 层队头阻塞**），1 个丢包冻结全连接；而 HTTP/3 基于 **UDP + QUIC**，把重传与排序下沉到单个 Stream 粒度，Stream A 丢包重传完全不阻塞 Stream B/C。
> 3. **DNS UDP/TCP 切换解析**：
>    - 普通查询报文极小，走 UDP 53 仅需 1-RTT 且无握手与 `TIME_WAIT` 状态开销。当 ① UDP 响应超长导致头部 **`TC=1`（Truncated）** 被置位时，客户端立刻切 TCP 53 重拉完整包；② 主从 DNS 服务器做**区域传送（AXFR）**同步数据时，必须走 TCP 53。

---

## 六、本课通关打卡

- [ ] 能不看笔记画出 TLS 1.3 1-RTT 握手时序图，并讲清 `key_share`、`CertificateVerify` 与前向保密（PFS）各自的作用
- [ ] 已在 `~/cs-lab/net-11` 编译运行 `net11_http_fsm.cpp`，核对单请求边界测试，并能说明未实现网络超时及 chunked 的限制
- [ ] 能清晰对比 HTTP/1.1、HTTP/2、HTTP/3 在队头阻塞（应用层 vs TCP 层）与移动网络切换（Connection ID）上的本质差异

---

## 巩固自测与动手改写

### DNS 缓存、TLS 身份门禁与受限 HTTP 响应模型（纯内存 C++17，非真实网络/TLS 实测）

> [!warning] 实验边界说明
> 下面的 `DnsEntry`、`request` 与 `SmallResponse` 是**纯内存教学机制模型**（与上文请求端 `HttpRequestParser` 互补，演示响应端受限解析与分层门禁；**不发起真实 DNS 查询、不建 socket、不做 TLS 加密或证书链验证**）。`192.0.2.1` 为文档保留示例地址，`SmallResponse` 有意仅接受固定起始行与唯一 `Content-Length`。

**预测**：响应头写着 `Content-Length: 2x`，正文刚好是 `OK`。解析器是等到 `finish()` 再报错，还是在头收齐的 `feed()` 就报错？

> [!hint]- 想直接数正文时
> 先检查头里的数字字符是否全部合法。

> [!hint]- 数字看起来像 2 时
> `std::from_chars` 返回的 `ptr` 指向首个未消费字符。

> [!tip]- 展开核对
> 在头收齐的 `feed()` 里就立即拒绝。虽然读到了数字 `2`，但 `parsed.ptr` 停在 `'x'`，不等于 `last`。若长度合法为 `2` 而正文只收到 `"O"`，则可以继续等待后续切片。

#### 执行轨迹与层次门禁状态表

| 阶段 调用 | 输入数据 | 内部状态变化 | 输出或拦截结果 |
| :--- | :--- | :--- | :--- |
| `cache.lookup(99)` `lookup(100)` | 逻辑时间 `99`、`100` | `expires_ms = 100` | `99` 返回 `"192.0.2.1"` 副本；`100` 返回 `nullopt`（过期）。 |
| `request(true, true, false)` | `hostname_match = false` | 未生成任何报文 | 身份门禁抛 `runtime_error`（`blocked = true`）。 |
| `response.feed(...)` 第 1 片 | `"HTTP/1.1 200 OK\r\nContent-Len"` | `body_start_` 为 `nullopt` | 未见到 `\r\n\r\n`，头未完，暂不解释正文。 |
| `response.feed(...)` 第 2 片 | `"gth: 2\r\n\r\nO"` | `length_ = 2`, `body_start_` 确定 | 正文目前仅 `"O"`（1 字节），未满 `2` 字节。 |
| `response.feed("K")` → `finish()` | `"K"` | 正文总长 `2 == length_` | 成功返回 `"OK"`；缺 `"K"` 的 `bad.finish()` 抛截断错。 |

```cpp
// C++17：DNS 缓存、身份门禁与受限响应子集（教学机制模型，无真实 DNS/socket/TLS）。
#include <charconv>
#include <iostream>
#include <optional>
#include <stdexcept>
#include <string>
#include <system_error>

struct DnsEntry {
    std::string address;
    int expires_ms;
    std::optional<std::string> lookup(int now_ms) const {
        if (now_ms >= expires_ms) return std::nullopt;
        return address; // 返回拥有数据的副本，不借用可能失效的缓存节点。
    }
};
std::string request(bool connected, bool trusted_chain, bool hostname_match) {
    if (!connected || !trusted_chain || !hostname_match)
        throw std::runtime_error("HTTPS identity gate failed");
    // 固定域名与路径，不把用户输入直接拼进头字段。
    return "GET /health HTTP/1.1\r\nHost: example.test\r\nConnection: close\r\n\r\n";
}
class SmallResponse {
    std::string bytes_;
    std::optional<std::size_t> body_start_;
    std::size_t length_ = 0;
public:
    void feed(const std::string& part) {
        if (part.size() > 512 - bytes_.size()) throw std::length_error("response cap");
        bytes_ += part;
        if (!body_start_) {
            const auto end = bytes_.find("\r\n\r\n");
            if (end == std::string::npos) return; // 头未到齐，不能猜正文起点。
            const std::string prefix = "HTTP/1.1 200 OK\r\nContent-Length: ";
            if (bytes_.compare(0, prefix.size(), prefix) != 0 || end <= prefix.size())
                throw std::runtime_error("unsupported response grammar");
            const char* first = bytes_.data() + prefix.size();
            const char* last = bytes_.data() + end;
            auto parsed = std::from_chars(first, last, length_);
            if (parsed.ec != std::errc{} || parsed.ptr != last || length_ > 64)
                throw std::runtime_error("invalid length or unsupported headers");
            body_start_ = end + 4; // optional 表示头解析状态，而非用 0 猜测。
        }
        if (bytes_.size() - *body_start_ > length_)
            throw std::runtime_error("unexpected extra bytes");
    }
    std::string finish() const {
        if (!body_start_ || bytes_.size() - *body_start_ != length_)
            throw std::runtime_error("incomplete HTTP response");
        return bytes_.substr(*body_start_, length_);
    }
};

int main() {
    try {
        DnsEntry cache{"192.0.2.1", 100}; // 文档示例地址；不尝试连接。
        if (!cache.lookup(99) || cache.lookup(100)) throw std::logic_error("TTL failed");
        bool blocked = false;
        try { (void)request(true, true, false); }
        catch (const std::runtime_error&) { blocked = true; }
        const auto outgoing = request(true, true, true);
        SmallResponse response;
        response.feed("HTTP/1.1 200 OK\r\nContent-Len");
        response.feed("gth: 2\r\n\r\nO");
        response.feed("K");
        bool truncated = false;
        try {
            SmallResponse bad;
            bad.feed("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nO");
            (void)bad.finish();
        } catch (const std::runtime_error&) { truncated = true; }
        if (!blocked || !truncated || outgoing.empty() || response.finish() != "OK")
            throw std::logic_error("layer contract failed");
        std::cout << "dns_expired=1 identity_blocked=1 body=OK truncated=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

### 六道自测检查题（教学自编）

#### Q01 · 新学

> [!question] 检查 1/6
> DNS 成功、TCP 成功、TLS 身份验证成功、HTTP `200` 各说明什么？

> [!tip]- 回答后核对
> DNS 给出名称相关记录与候选地址，TCP 建立字节传输端点，正确 TLS 验证建立受信身份与加密完整性通道，HTTP `200` 是应用响应语义。前一层成功不证明后一层成功，也不自动证明某项业务已持久化。本流程限定 `HTTP/1.1 over TLS over TCP`，不覆盖全部 HTTP 版本实现。

- [ ] 能独立回答，并说明适用边界。

#### Q02 · 新学

> [!question] 检查 2/6
> `getaddrinfo` 为什么不能统一按 `errno` 判断失败？资源怎样释放？

> [!tip]- 回答后核对
> 它是返回 `EAI_*` 错误码的库接口，通常用 `gai_strerror` 解释，`EAI_SYSTEM` 才再看系统错误。成功给出 `addrinfo` 链表，按候选地址创建连接并在结束时 `freeaddrinfo`；失败不应读取不存在的成功结果。系统配置可能包含 DNS 以外的来源，调用也可能阻塞。

- [ ] 能独立回答，并说明适用边界。

#### Q03 · 巩固

> [!question] 检查 3/6
> 缓存 `expires_ms=100`，在 `99` 和 `100` 有何差别？DNS 地址能否代替服务器身份？

> [!tip]- 回答后核对
> 模型以 `now >= expires` 判过期，`99` 返回地址副本，`100` 返回 `nullopt` 并要求上层重新取得信息。地址缓存有效也只表示缓存可用，不能替代 TLS 身份校验；DNS 被改变或返回共享地址时仍需核对目标域名。该毫秒模型不是真实 DNS 报文实现。

- [ ] 能独立回答，并说明适用边界。

#### Q04 · 新学

> [!question] 检查 4/6
> 可信证书链为什么仍需要主机名验证？SNI、`Host` 与验证能否互相替代？

> [!tip]- 回答后核对
> 可信链可能属于另一个域名，HTTPS 客户端还须匹配预期服务身份并检查有效性等条件。SNI 帮服务端选身份，`Host` 用于 HTTP 路由，主机名验证确认对端是预期目标，职责不能互换。布尔门禁只测试控制流，不能证明真实证书或密码安全。

- [ ] 能独立回答，并说明适用边界。

#### Q05 · 复习

> [!question] 检查 5/6
> 发现 `CRLFCRLF` 后为什么不能立刻把 HTTP 响应算完整？

> [!tip]- 回答后核对
> 它只结束头部，正文还可能没收齐。教学子集要求 `Content-Length` 个正文字节，收到一字节 `O` 但声明 `2` 时仍不完整；EOF 后必须报截断。完整 HTTP/1.1 还需考虑请求方法、状态码、`Transfer-Encoding` 和优先级，不能把该长度规则推广到全部响应。

- [ ] 能独立回答，并说明适用边界。

#### Q06 · 巩固

> [!question] 检查 6/6
> `SmallResponse` 为什么拒绝额外头字段和 `chunked`？能否称为通用 HTTP 客户端？

> [!tip]- 回答后核对
> 它只接受固定起始行加唯一 `Content-Length` 的精确教学语法，长度后任何未消费字符或多余字节都拒绝，以便练习边界。真实 HTTP 允许其他合法格式并要求相应完整解析，所以该模型不能用作通用客户端，更不能把严格子集的拒绝当成 RFC 对所有这些报文的禁止。

- [ ] 能独立回答，并说明适用边界。

### 动手改写练习（EX）

> [!question] 改写任务
> 基于上面内嵌的 `DnsEntry` `request` `SmallResponse` 教学模型，新增不可信链、未连接的门禁测试，以及长度 `2x`、短正文、多余正文、声明 `65` 的解析拒绝。验收：所有失败均不被算作 HTTP 成功，保留受限子集说明。

> [!hint]- 卡住时先看提示
> 思路：逐条测试门禁条件（证书链不可信、未连接）和非法长度 短正文 多余正文，确认每一项都被明确拒绝且不会计入 HTTP 成功次数。

> [!tip]- 参考方法与验收
> 分别调用 `request(true, false, true)` 与 `request(false, true, true)`，要求抛异常且不产生可发送报文。为每个解析反例新建 `SmallResponse`：长度 `2x` 在头完整时失败；长度 `2` 仅 `O` 在 `finish` 失败；长度 `2` 收到 `OKX` 在 `feed` 失败；长度 `65` 在解析头时失败。每个实例失败后丢弃，不靠复用损坏状态通过测试。正常分三段的长度 `2` 响应仍得到 `OK`；不自行补充不完整的 `chunked` 支持，不向真实站点部署该教学解析器。

### 自测打分表（0–3 分）

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| :--- | :---: | :--- | :--- |
| Q01 |  |  |  |
| Q02 |  |  |  |
| Q03 |  |  |  |
| Q04 |  |  |  |
| Q05 |  |  |  |
| Q06 |  |  |  |
| EX |  |  |  |

> 0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。


## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 从浏览器输入一个 HTTPS URL 到看到页面，完整经历了哪些主要网络阶段？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：核心链路是：**URL 解析 → DNS 解析拿 IP → TCP 三次握手 → TLS 握手协商密钥与验签 → 发送 HTTP 请求与接收响应 → 浏览器解析渲染 → TCP 四次挥手（或长连接复用）**。
> - **原理解释**：这恰好串联了应用层（DNS HTTP TLS）、传输层（TCP UDP）、网络层（IP 路由）与数据链路层（ARP 以太网帧封装）。如果启用了连接复用或缓存（浏览器 DNS 缓存、HTTP 缓存、TLS 会话恢复、Keep-Alive），其中某些步骤可以跳过以大幅降低首屏延迟。
> - **常见误区**：回答时只顾背 HTTP 和渲染，漏掉 HTTPS 特有的 TLS 握手阶段，或者把 TLS 握手说成在 TCP 三次握手之前发生。

### 2. [易混辨析] DNS 查询中的“递归查询”和“迭代查询”有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**递归查询**是“你帮我查到底直接把最终 IP 给我”（通常发生在主机 → 本地 DNS 服务器之间）；**迭代查询**是“我不知道答案，但我告诉你下一级该问谁，你自己接着问”（通常发生在本地 DNS → 根 → 顶级域 → 权威 DNS 之间）。
> - **原理解释**：查询前操作系统会先依次查浏览器缓存、系统 DNS 缓存和 `hosts` 文件；未命中才发往配置的递归解析器（LDNS）。LDNS 逐级迭代询问根域、顶级域（如 `.com`）和权威 DNS 服务器，最终把 IP 缓存（受 TTL 控制）并返回给主机。
> - **常见误区**：以为每次发 HTTP 请求前都必须亲自去联系根域名服务器；实际绝大多数时候都会命中本地或运营商 DNS 缓存。

### 3. [机制追问] HTTPS（TLS）为什么同时使用非对称加密和对称加密，而不全程只用非对称加密？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：非对称加密（如 ECDHE RSA）计算开销大、速度慢，适合在**握手阶段**安全地完成身份认证与临时密钥协商；对称加密（如 AES-GCM ChaCha20）加解密极快，适合在**数据传输阶段**加密大量 HTTP 正文。
> - **原理解释**：这种组合叫混合加密：握手结束后双方得到只有彼此知道的会话对称密钥，后续所有 HTTP 报文都用该对称密钥加密并附带认证标签（AEAD），既防窃听又防篡改。
> - **常见误区**：以为 HTTPS 是“把所有网页 HTML 直接用服务器 RSA 公钥加密传输”。

### 4. [基础必答] HTTPS 里的 CA 数字证书到底解决了什么问题？如何防范中间人攻击？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：数字证书解决了“**你拿到的公钥到底是不是目标服务器本人的**”这个身份信任问题，防止中间人伪造公钥冒充服务器窃听通信。
> - **原理解释**：网站向受信任的证书颁发机构（CA）申请证书，CA 用自己的私钥对“域名 + 服务器公钥 + 有效期”等信息的摘要进行数字签名。客户端（浏览器或操作系统）内置了根 CA 公钥列表，收到证书后逐级验证签名链、检查域名是否匹配、检查是否过期或被吊销；一旦中间人篡改公钥或冒充域名，签名校验就会立即失败并弹出安全警告。
> - **常见误区**：以为只要通信做了加密就安全了；没有可信身份认证的加密依然会被中间人分别和双方建密道偷听全部明文。

### 5. [基础必答] HTTP/1.1 的 Keep-Alive 解决了什么问题？常见 HTTP 状态码 `200` `301` `302` `400` `404` `500` `502` 各是什么含义？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：Keep-Alive（持久连接）允许在**同一条 TCP 连接上串行发送多个 HTTP 请求与响应**，避免了每个静态资源都要重新经历三次握手、慢启动和 TLS 握手的巨大开销。
> - **原理解释**：常用状态码按首位分类：`2xx` 成功（`200` OK）；`3xx` 重定向（`301` 永久重定向、`302` 临时重定向）；`4xx` 客户端错误（`400` 请求语法/参数错误、`404` 资源不存在）；`5xx` 服务端错误（`500` 服务器内部错误、`502` 网关/反向代理从上游收到无效响应）。
> - **常见误区**：把 HTTP 的 `Keep-Alive` 和 TCP 的 `SO_KEEPALIVE` 混为一谈；前者是应用层复用 TCP 连接不立刻断开，后者是传输层发空探测包检测死连接。

## 原始依据与本次核验

核验日期：2026-11-28。以下仅支持列出的修订点；`source_books` 是阅读线索，不表示已逐章核验。

- [RFC 9112 §3/§5/§6.1–6.3](https://www.rfc-editor.org/rfc/rfc9112.html#section-6.3)：请求格式、长度判定、TE/CL 歧义；本例有意不满足完整实现所需的 chunked 支持。
- [Apache mod_reqtimeout](https://httpd.apache.org/docs/2.4/mod/mod_reqtimeout.html)：真实服务器的读超时与最低速率职责。
- [RFC 8446 §2](https://www.rfc-editor.org/rfc/rfc8446.html#section-2)：区分 (EC)DHE 与 PSK-only，避免对 TLS 1.3 作无条件 PFS 承诺。
- [RFC 9114 §1](https://www.rfc-editor.org/rfc/rfc9114.html#section-1)：HTTP/3 对 QUIC 的映射与跨流阻塞边界。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-10_滑动窗口超时重传与拥塞控制BBR]]
- **下一课**：[[CON-01_线程管控jthread与stop_token协作取消]]
- **进度打勾**：[[00_学习总控台(MOC)#06. 计算机网络与《Beej 网络编程指南》（11 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: NET-09
title: "NET-09：TCP 三次握手、四次挥手、TIME_WAIT 与 RST"
aliases:
  - NET-09
  - TCP三次握手四次挥手
  - TIME_WAIT与CLOSE_WAIT排查
module: "06_计算机网络与《Beej网络编程指南》实战"
source_books:
  - "《Computer Networking: A Top-Down Approach》Ch.3.5.6"
  - "《TCP/IP Illustrated Vol.1》Ch.13–Ch.14"
prerequisites:
  - "[[NET-03_Socket全链路调用与SO_REUSEADDR复用]]"
  - "[[NET-08_Linux_epoll_LT与ET及Reactor架构]]"
status: todo
estimated_minutes: 60
tags:
  - network
  - tcp
  - handshake
  - time-wait
  - rst
---

# NET-09：NET-09：TCP 三次握手、四次挥手、TIME_WAIT 与 RST

> [!abstract] 🧭 本课定位
> 学完本课，你将吃透 TCP 建链与断链状态机的数学必要性，理解为什么握手要 3 次、挥手要 4 次，并掌握线上排查 `CLOSE_WAIT`、`TIME_WAIT` 暴涨以及 `Connection reset by peer (RST)` 的黄金铁律。
> - **课程脉络**：上一课 [[NET-08_Linux_epoll_LT与ET及Reactor架构]] ｜ 下一课 [[NET-10_滑动窗口超时重传与拥塞控制BBR]]
> - **跨科联动**：[[NET-03_Socket全链路调用与SO_REUSEADDR复用]] · [[NET-04_TCP可靠收发与UDP_talker_listener实战]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

底层 IP 网络是一个**会丢包、会乱序、甚至老报文会在路由器队列里迷路几十秒后突然诈尸到达**的不可靠世界。要在这样的废墟上建立一条可靠的字节流通道，TCP 必须解决三个核心痛点：

1. **为什么建链必须是“三次握手”，两次不够吗？**
   假设只有两次握手（客户端发 `SYN`，服务端回 `SYN+ACK` 就认为连接建立）：
   如果客户端发出的第一个 `SYN (seq=100)` 在某个拥塞路由器里卡了 10 秒，客户端超时重传了新 `SYN (seq=500)` 并早就聊完关掉了连接；结果 10 秒后那个**迷途的老 `SYN (seq=100)`** 突然到了服务端！
   如果是两次握手，服务端一收到老 `SYN` 就会立刻分配内核内存进入 `ESTABLISHED` 傻等数据；而有了**第三次握手**，服务端只会进入 `SYN_RECV` 询问客户端“你真的要建 `ack=101` 的连接吗？”，客户端发现上下文不对直接回一个 `RST` 把幽灵连接掐灭！
2. **为什么断链需要“四次挥手”？**
   因为 TCP 是**全双工（Full-Duplex）**管道，好比两条方向相反的单行道。
   客户端调用 `close()` 发送 `FIN`，只代表“我不再往你那边发数据了”；但此时服务端可能还有半截查询结果没发完，所以服务端先回一个 `ACK`（进入 `CLOSE_WAIT`），等把手头剩余数据全部发完并自己也调用 `close()` 时，才发出反方向的 `FIN`。
3. **为什么主动关闭方最后要卡在 `TIME_WAIT` 等足 60 秒（`2 * MSL`）？**
   一是**防止最后一次 `ACK` 在路上丢了**：如果主动方发完 `ACK` 直接销毁离开，服务端没收到 `ACK` 会重传 `FIN`，此时没人应答或被新进程回 `RST` 就会导致服务端异常报错。
   二是**让网络中残留的迷途旧包自然消亡**：等待 2 倍报文最大生存时间（Linux 下固定 `60s`），确保这四元组在网络上的所有滞留老包彻底过期，绝不串入后续复用同一端口的新连接。

记住线上排障的两条红线：**服务器上堆积大量 `CLOSE_WAIT`，几乎 100% 是你的业务代码漏调了 `close(fd)`（连接泄露 Bug）**；而**堆积大量 `TIME_WAIT`，则是高频短连接主动断链的架构问题**（应改用长连接池 / HTTP Keep-Alive，严禁盲目开启已废弃的 `tcp_tw_recycle`）。

> [!summary] ⚡ 核心结论
> 1. **三次握手的三大使命**：① 同步双方初始序列号（ISN）；② 确认双方的收、发通道均正常；③ **拦截滞留的历史重复 `SYN` 脏连接**。
> 2. **四次挥手与合并优化**：全双工两个方向独立关闭需 4 个包；若被动方收到 `FIN` 时无数据待发且立刻调用 `close()`，内核可借延迟确认将第 2、3 步合并为 `FIN+ACK`（三次挥手）。
> 3. **`TIME_WAIT`（`2 * MSL = 60s`）归属铁律**：无论客户端还是服务端，**谁先主动发起第一次 `FIN`，谁就最后进入 `TIME_WAIT`**。
> 4. **`FIN` vs `RST` 本质区别**：`FIN` 是优雅告别，对端 `recv()` 返回 `0 (EOF)`；`RST` 是暴力砸断，丢弃缓冲区且跳过 `TIME_WAIT`，对端 `recv()` 返回 `-1` 且 `errno = ECONNRESET`。

---

## 二、核心原理分步讲透

### 2.1 三次握手与四次挥手完整状态机时序图

下面这张时序图涵盖了每个报文携带的控制位、序列号推进规律（**凡是 `SYN` 和 `FIN` 标志位，哪怕不带 1 字节应用数据，也必须消耗 1 个序列号**，这样才能被对端 `ack = seq + 1` 可靠确认）：

```mermaid
sequenceDiagram
    participant C as "Client (主动建链 / 主动断链方)"
    participant S as "Server (LISTEN 被动监听方)"

    Note over C,S: "=== 阶段 1：三次握手 (3-Way Handshake) ==="
    C->>S: "1. SYN (seq=x) [C 进入 SYN_SENT]"
    S->>C: "2. SYN+ACK (seq=y, ack=x+1) [S 进入 SYN_RECV]"
    C->>S: "3. ACK (seq=x+1, ack=y+1) [C 进入 ESTABLISHED]"
    Note over S: "收到第 3 次 ACK，从半连接队列移入全连接队列 -> ESTABLISHED"

    Note over C,S: "=== 阶段 2：四次挥手 (4-Way Wavehand) ==="
    C->>S: "1. FIN (seq=u) [C 调用 close/shutdown -> FIN_WAIT_1]"
    S->>C: "2. ACK (ack=u+1) [S 进入 CLOSE_WAIT，C 进入 FIN_WAIT_2]"
    Note over S: "S 仍可单向发剩余数据；发完后业务调用 close(cfd)"
    S->>C: "3. FIN (seq=w, ack=u+1) [S 进入 LAST_ACK]"
    C->>S: "4. ACK (seq=u+1, ack=w+1) [C 进入 TIME_WAIT (持续 2*MSL=60s)]"
    Note over S: "收到最后 ACK -> 立即彻底销毁 (CLOSED)"
    Note over C: "60 秒定时器到期 -> 彻底销毁 (CLOSED)"
```

### 2.2 TCP 首部固定 20 字节二进制布局（每行 = 32 bits / 4 Bytes）

我们在状态机里看到的 `seq`、`ack`、`SYN`、`FIN`、`RST` 在网卡发出的二进制报文里究竟长什么样？下面是 RFC 9293 定义的 20 字节固定首部：

```mermaid
flowchart TD
    subgraph TCPHdr["TCP 固定 20 字节首部 + 可选扩展区 (每行 32 bits = 4 Bytes)"]
        direction TB
        R0["Bytes 0..3: Source Port (16b) | Destination Port (16b)"] --> R1["Bytes 4..7: Sequence Number 序列号 seq (32b)"]
        R1 --> R2["Bytes 8..11: Acknowledgment Number 确认号 ack (32b)"]
        R2 --> R3["Bytes 12..15: Data Offset 首部长 (4b) | Reserved (4b) | Flags CWR..ACK/PSH/RST/SYN/FIN (8b) | Window Size (16b)"]
        R3 --> R4["Bytes 16..19: Checksum 校验和 (16b) | Urgent Pointer 紧急指针 (16b)"]
        R4 --> R5["Bytes 20..59: Options 可选扩展 (0~40B: MSS / Window Scale / SACK / Timestamp)"]
    end
```

| 字节偏移 | 位宽 | 核心字段 | 关键工程语义 |
| :--- | :---: | :--- | :--- |
| `0..3` | 16b + 16b | `Source Port` / `Dest Port` | 与源/目的 IP 共同构成 TCP 连接唯一四元组 |
| `4..7` | 32b | `Sequence Number (seq)` | 本报文携带的第一字节在字节流中的序号（`SYN`/`FIN` 各占 1 号） |
| `8..11` | 32b | `Acknowledgment Number (ack)` | 累积确认号：告知对端“此序号之前的字节已全部收齐，下次请发该号” |
| `12..15` | 4b+4b+8b+16b | `Offset` / `Flags` / `Window` | 首部长度（4B 为单位，最大 60B）、控制位（`ACK/PSH/RST/SYN/FIN`）、接收窗口 |
| `16..19` | 16b + 16b | `Checksum` / `Urgent Pointer` | 覆盖伪首部+TCP 头+载荷的校验和 |

### 2.3 什么时候会触发暴力 `RST`（Connection reset by peer）？

正常调用 `close()` 发的是温和的 `FIN`，但以下 **4 种典型场景** 内核会直接向对端发射一枚 **`RST` 导弹**：
1. **向未监听的端口发起 `connect()`**：目的主机发现没有任何进程绑定该端口，内核立即回一个 `RST`，客户端 `connect()` 报错 `ECONNREFUSED`。
2. **接收缓冲区里还有未读数据就调用 `close(fd)`**：依 RFC 1122 规定，应用程序还没把内核收到的已确认数据读完就强行关连接，内核为了警告对端“你发的数据被我丢了”，**不会发 `FIN`，而是直接发 `RST`**！
3. **显式开启了 `SO_LINGER` 且设 `l_onoff = 1, l_linger = 0`**：调用 `close(fd)` 时内核直接丢弃发送/接收缓冲区数据并强发 `RST`，自身直接跳回 `CLOSED`（不经过 `TIME_WAIT`）。
4. **向已经关闭或因超时重启丢掉状态的连接发数据**：对端查不到该四元组对应的 Socket，直接回 `RST`。

### 2.4 线上异常 TCP 状态排障速查表

| 线上积压现象 | 状态归属方 | 真实故障根因 | 工业级标准根治方案 |
| :--- | :--- | :--- | :--- |
| **海量 `SYN_RECV`** | 服务端 | 遭遇 SYN Flood 攻击，或高并发建链打满半连接队列 | 开启 `net.ipv4.tcp_syncookies = 1`，调大 `tcp_max_syn_backlog` |
| **海量 `CLOSE_WAIT`** | **被动关闭方** | **100% 是本端业务代码 Bug**：对端已发 `FIN`（`recv` 返回 `0`），但本端漏调 `close(fd)` 或业务线程死锁 | 用 C++ RAII（如 `UniqueFd`）托管描述符；检查 `recv == 0` 分支是否一定执行 `close` |
| **海量 `TIME_WAIT`** | **主动关闭方** | 高频短连接且由本端主动关连接（如 Nginx 反向代理短连接调后端微服务） | **治本**：启用长连接池 / HTTP Keep-Alive；**治标**：客户端开启 `tcp_tw_reuse = 1` |
| **频繁 `ECONNRESET` / `EPIPE`** | 任意通信方 | 接收缓冲未读空就 `close`、空闲连接被中间网关/NAT 静默掐断后继续发包 | 优雅关闭前先 `shutdown(SHUT_WR)` 读空余包；对齐上下游 Keepalive 超时阈值 |

> [!note]- 🔎 进阶拓展：半连接/全连接队列与 `SO_LINGER` 三种模式对照
> - **三次握手背后的两个内核队列**：
>   1. **半连接队列（SYN Queue）**：服务端收到第 1 次 `SYN` 后创建轻量级 `request_sock` 放入半连接队列，状态为 `SYN_RECV`。
>   2. **全连接队列（Accept Queue）**：服务端收到第 3 次 `ACK` 后创建完整 `sock` 移入全连接队列，状态变为 `ESTABLISHED`，等待用户态 `accept4()` 取走。队列最大长度为 $\min(\text{backlog}, \text{net.core.somaxconn})$。
> - **`struct linger { int l_onoff; int l_linger; }` 三种组合的精确语义**：
>   - `l_onoff = 0`（Linux 默认）：`close()` 立即返回，内核在后台异步把发送缓冲剩余数据发完后发 `FIN`，正常走完 `TIME_WAIT`。
>   - `l_onoff = 1, l_linger = 0`：`close()` 立即返回，**直接丢弃缓冲区未发/未读数据并强发 `RST`**，跳过 `TIME_WAIT` 直接销毁。
>   - `l_onoff = 1, l_linger > 0`：`close()` 阻塞挂起调用线程，直到缓冲区数据全部发出并收到对端 ACK，或者超过 `l_linger` 秒超时返回 `EWOULDBLOCK`。

---

## 本章用到的头文件、API 与命令参数速查

> [!note] 本节只列本章实际出现的头文件、POSIX Socket/选项接口与 Linux 诊断/内核参数命令；`ss` 与 `sysctl` 均为 Linux 专属工具。

### 头文件与 API 速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、关键参数与返回值（含失败/`-1`/`errno`） | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `setsockopt(fd, SOL_SOCKET, SO_LINGER, &lg, sizeof(lg))` + `struct linger` | `<sys/socket.h>`（POSIX；Windows 行为近似） | 控制 `close()` 的挥手/复位策略：`{ l_onoff=1, l_linger=0 }` 表示丢弃发送缓冲并**直接发射 `RST`**，主动方跳过 `TIME_WAIT`。**成功 `0`，失败 `-1` 置 `errno`**。 | 生产环境**严禁滥用 `SO_LINGER{1,0}` 规避 `TIME_WAIT`**——可能导致对端丢最后一段数据并收到 `ECONNRESET`！ |
| `setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, ...)` | `<sys/socket.h>`（POSIX） | 允许服务端 `bind()` 复用处于 `TIME_WAIT` 的端口；成功 `0`，失败 `-1`。 | 必须在 `bind()` 之前调用。 |
| `socket` / `bind` / `listen` / `accept` / `connect` / `recv` | `<sys/socket.h>`（POSIX） | 本章用 `recv()` 区分优雅关闭与强制复位：**`0` = 对端发 `FIN`（EOF）；`-1` 且 `errno=ECONNRESET (104)` = 对端发 `RST`**。 | 漏调用 `close(cfd)` 会把连接长期滞留在 `CLOSE_WAIT` 直至耗尽 fd（用 RAII `UniqueFd` 兜底，见 4.1 节）。 |
| `std::strerror(errnum)` | `<cstring>`（C++11） | 把 `errno` 数值（如 `104`）转换为可读字符串（如 `"Connection reset by peer"`）。 | 非严格线程安全（部分实现返回静态缓冲）；多线程生产代码推荐 `strerror_r()`（POSIX）。 |
| `errno` / `ECONNRESET` | `<cerrno>`（C++11） | Linux 上 `ECONNRESET=104` 表示连接被对端 `RST` 强行重置。 | Windows Winsock2 下对应 `WSAECONNRESET (10054)`。 |
| `close(fd)` / `usleep(usec)` | `<unistd.h>`（POSIX） | 递减内核文件引用计数（归零发 `FIN` 或受 `SO_LINGER` 控制发 `RST`）；`usleep` 暂停微秒级以等待服务端进入 `recv()`。 | — |
| `htonl` / `htons` / `INADDR_LOOPBACK` / `sockaddr_in` | `<arpa/inet.h>` / `<netinet/in.h>`（POSIX） | 回环地址与端口大端转换。 | — |
| `std::thread` | `<thread>`（C++11） | 并发运行服务端线程，主线程退出前 `join()`。 | 编译须加 `-pthread`。 |

### 命令与参数拆解表

| 命令 / 参数 / 符号 | 作用与说明 | 常见替代 / 避坑 |
| :--- | :--- | :--- |
| `mkdir -p ~/cs-lab/net-09 && cd ~/cs-lab/net-09` | `-p` 递归创建目录已存在不报错；`&&` 成功后切入。 | — |
| `g++ -std=c++20 -O2 -pthread -Wall -Wextra net09_fin_vs_rst.cpp -o tcp_state` | `-std=c++20 -O2` 标准与优化；`-pthread` 线程库；`-Wall -Wextra` 严格警告；`-o tcp_state` 输出名。 | — |
| `./tcp_state` | 运行程序，直观对比 Round 1（`FIN`→`recv()==0`）与 Round 2（`RST`→`errno=104`）。 | 结束后 **60 秒内**立刻跑下一条 `ss` 命令才能抓到 `TIME-WAIT`。 |
| `ss -tan state time-wait '( sport = :19094 or dport = :19094 )'` | `-t` 仅 TCP；`-a` 含非 `LISTEN` 全状态；`-n` 纯数字不反解；`state time-wait` 过滤 `TIME-WAIT`；括号表达式按源/目的端口过滤。 | 外层单引号防止 Shell 误解析圆括号 `(` `)`。 |
| `sudo sysctl -w net.ipv4.tcp_timestamps=1` | `sudo` 提权；`sysctl -w` 运行时写入内核参数（临时生效，重启后复原，持久化须写 `/etc/sysctl.d/*.conf`）。开启 TCP 时间戳选项（RFC 1323）。 | **切忌**开启已在 Linux 4.12 移除的 `tcp_tw_recycle=1`（NAT 下会静默丢弃 `SYN`）。 |
| `sudo sysctl -w net.ipv4.tcp_tw_reuse=1` | 在开启 `tcp_timestamps=1` 前提下，允许**出站主动建连方**（客户端/反代）在安全窗口后复用旧的 `TIME_WAIT` 四元组。 | 仅作用于出站 `connect()`，不解决服务端监听端口冲突。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

本实验在单机回环网卡上分两轮连接直观对比：
- **Round 1（默认优雅关闭）**：客户端调用普通 `close()` 发送 `FIN`，服务端 `recv()` 收到 `0 (EOF)`，且客户端在内核留下 1 条持续 60 秒的 `TIME-WAIT` 记录。
- **Round 2（`SO_LINGER(1, 0)` 强制复位）**：客户端设置零逗留时间后 `close()` 强发 `RST`，服务端 `recv()` 立刻报错 `-1 (errno = 104, Connection reset by peer)`，且客户端跳过 `TIME-WAIT`。

### 3.1 核心模块逐段拆解

#### 模块 1：服务端区分优雅 `FIN (n == 0)` 与暴力 `RST (n < 0)`

```cpp
char buf[64]{};
ssize_t n = recv(cfd, buf, sizeof(buf), 0);
if (n == 0) {
    // 收到对端四次挥手的第一步 FIN：内核唤醒阻塞的 recv 并返回 0 (EOF)
    std::cout << "[Round " << round << "] Server recv() == 0 -> Graceful FIN (EOF)\n";
} else if (n < 0) {
    // 收到对端发来的 RST 复位报文：内核唤醒 recv 并返回 -1，置 errno = ECONNRESET (104)
    std::cout << "[Round " << round << "] Server recv() == -1 -> errno=" << errno
              << " (" << std::strerror(errno) << ")\n";
}
close(cfd); // 服务端作为被动方随后调 close()，完成被动关闭，不会产生 TIME_WAIT!
```

#### 模块 2：客户端对比普通 `close()` 与 `SO_LINGER{1, 0}` 强发 `RST`

```cpp
// Round 1：默认 close(c1) -> 内核发出 FIN，走完挥手后主动方 c1 的端口进入 TIME_WAIT (60s)
int c1 = connect_local();
usleep(20000); // 等待 20ms 确保服务端线程已经 accept 并阻塞在 recv() 上
close(c1);

// Round 2：开启 SO_LINGER 且 l_linger = 0 -> close(c2) 时直接发 RST，跳过 TIME_WAIT!
int c2 = connect_local();
usleep(20000);
linger lg{};
lg.l_onoff  = 1; // 启用自定义逗留行为
lg.l_linger = 0; // 逗留 0 秒：立刻丢弃缓冲并发射 RST 复位包
setsockopt(c2, SOL_SOCKET, SO_LINGER, &lg, sizeof(lg));
close(c2);
```

### 3.2 完整可编译源码与分步执行

#### 步骤 1：创建本课实验目录

- **这一步干什么**：创建独立的 `~/cs-lab/net-09` 实验目录并切换进去。

```bash
mkdir -p ~/cs-lab/net-09 && cd ~/cs-lab/net-09
```

- **参数与符号逐个解释**：
  - `mkdir -p`：递归创建目录，若已存在则不报错。
  - `&& cd`：创建成功后立即进入该目录。
- **预期输出**：无报错，当前工作目录切换为 `~/cs-lab/net-09`。

#### 步骤 2：编写完整源码 `net09_fin_vs_rst.cpp`

将上述模块拼装为完整可编译的 `net09_fin_vs_rst.cpp`：

```cpp
// 文件名：net09_fin_vs_rst.cpp
#include <arpa/inet.h>
#include <cerrno>        // errno, ECONNRESET
#include <cstring>       // std::strerror
#include <iostream>
#include <netinet/in.h>
#include <sys/socket.h>  // socket, setsockopt, SO_LINGER, struct linger
#include <thread>
#include <unistd.h>      // close, usleep

constexpr uint16_t kPort = 19094;

int connect_local() {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in addr{};
    addr.sin_family      = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port        = htons(kPort);
    if (connect(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == -1) {
        perror("connect_local");
    }
    return fd;
}

int main() {
    int lfd = socket(AF_INET, SOCK_STREAM, 0);
    int yes = 1;
    setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

    sockaddr_in addr{};
    addr.sin_family      = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port        = htons(kPort);
    if (bind(lfd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == -1 ||
        listen(lfd, 8) == -1) {
        perror("bind/listen");
        close(lfd);
        return 1;
    }

    std::thread server([&] {
        for (int round = 1; round <= 2; ++round) {
            int cfd = accept(lfd, nullptr, nullptr);
            if (cfd < 0) continue;
            char buf[64]{};
            ssize_t n = recv(cfd, buf, sizeof(buf), 0);
            if (n == 0) {
                std::cout << "[Round " << round << "] Server recv() == 0 -> Graceful FIN (EOF)\n";
            } else if (n < 0) {
                std::cout << "[Round " << round << "] Server recv() == -1 -> errno=" << errno
                          << " (" << std::strerror(errno) << ")\n";
            }
            close(cfd);
        }
    });

    // Round 1: 默认优雅关闭 -> 发出 FIN，客户端进入 TIME_WAIT
    int c1 = connect_local();
    usleep(20000);
    close(c1);

    // Round 2: SO_LINGER{1, 0} 强制关闭 -> 发出 RST，客户端直接销毁跳过 TIME_WAIT
    int c2 = connect_local();
    usleep(20000);
    linger lg{};
    lg.l_onoff  = 1;
    lg.l_linger = 0;
    setsockopt(c2, SOL_SOCKET, SO_LINGER, &lg, sizeof(lg));
    close(c2);

    server.join();
    close(lfd);
    return 0;
}
```

#### 步骤 3：编译 `net09_fin_vs_rst.cpp`

- **这一步干什么**：将源码编译为可执行文件 `tcp_state`。

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra net09_fin_vs_rst.cpp -o tcp_state
```

- **参数与符号逐个解释**：
  - `-std=c++20 -O2`：启用 C++20 标准与二级优化。
  - `-pthread`：链接 POSIX 线程库。
  - `-Wall -Wextra`：开启全面警告检查。
  - `-o tcp_state`：指定输出可执行文件名为 `tcp_state`。
- **预期输出**：无任何编译错误或警告，当前目录生成 `tcp_state`。

#### 步骤 4：运行实验观察 `FIN` 与 `RST` 的返回值差异

- **这一步干什么**：运行 `./tcp_state`，对比服务端两轮 `recv()` 的返回值。

```bash
./tcp_state
```

- **预期输出与关键字段解读**：

```text
[Round 1] Server recv() == 0 -> Graceful FIN (EOF)
[Round 2] Server recv() == -1 -> errno=104 (Connection reset by peer)
```

- **结果怎么看**：
  - `Round 1` 印证了正常 `close()` 触发四次挥手 `FIN`，对端通过 `recv() == 0` 得知连接优雅结束。
  - `Round 2` 印证了 `SO_LINGER{1, 0}` 发送 `RST`，对端 `recv()` 直接收到 `-1` 且 `errno = 104 (ECONNRESET)`。

#### 步骤 5：用 `ss` 命令在内核中抓出 `Round 1` 留下的 `TIME-WAIT` 铁证

- **这一步干什么**：在步骤 4 运行结束后的 **60 秒之内**，立即查询内核中与端口 `19094` 相关的 `TIME-WAIT` 连接。

```bash
ss -tan state time-wait '( sport = :19094 or dport = :19094 )'
```

- **参数与符号逐个解释**：
  - `ss`：现代 Linux 替代老旧 `netstat` 的内核 Socket 状态高速诊断工具（直接通过 Netlink 读取内核哈希表）。
  - `-t`：仅显示 TCP 套接字（TCP）。
  - `-a`：显示所有状态的套接字（All）。
  - `-n`：以纯数字显示 IP 和端口号，不做缓慢的 DNS 或 `/etc/services` 名称反解（Numeric）。
  - `state time-wait`：内核级状态过滤器，只筛选当前处于 `TIME-WAIT` 状态的连接。
  - `'( sport = :19094 or dport = :19094 )'`：过滤源端口（`sport`）或目的端口（`dport`）为 `19094` 的记录。
- **预期输出与关键字段解读**：

```text
Recv-Q  Send-Q   Local Address:Port     Peer Address:Port
0       0            127.0.0.1:49812       127.0.0.1:19094
```

- **结果怎么看**：
  - 虽然刚才程序里一共建了 **2 条连接**（`c1` 和 `c2`），但 `ss` 只查出了 **1 条** `TIME-WAIT`！
  - 这条 `127.0.0.1:49812 -> 127.0.0.1:19094` 正是 `Round 1` 的主动关闭方客户端 `c1`（本地随机临时端口 `49812`）；而 `Round 2` 的 `c2` 因为发了 `RST`，直接跳过了 `TIME-WAIT` 灰飞烟灭！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：收到异常请求提前 `return`，忘了 `close(cfd)` 导致海量 `CLOSE_WAIT`

- **❌ 错误写法**：
  ```cpp
  int cfd = accept(lfd, nullptr, nullptr);
  if (!validate_token(cfd)) {
      return; // 致命泄露：提前 return 没调 close(cfd)！对端断开后本端永远卡在 CLOSE_WAIT，直至耗尽进程 fd 上限!
  }
  close(cfd);
  ```
- **✅ 正确写法（使用 C++ RAII 自动析构防线）**：
  ```cpp
  struct UniqueFd {
      int fd = -1;
      explicit UniqueFd(int f) : fd(f) {}
      ~UniqueFd() { if (fd >= 0) close(fd); } // 无论正常结束、提前 return 还是抛异常，100% 自动 close!
      UniqueFd(const UniqueFd&) = delete;
      UniqueFd& operator=(const UniqueFd&) = delete;
  };

  UniqueFd cfd{accept(lfd, nullptr, nullptr)};
  if (cfd.fd < 0 || !validate_token(cfd.fd)) return; // 离开作用域自动调用 ~UniqueFd() 关闭连接
  ```

### 4.2 踩坑 2：听信网上过时教程开启 `tcp_tw_recycle = 1` 或滥用 `SO_LINGER{1, 0}` 消灭 `TIME_WAIT`

- **❌ 错误操作**：
  ```bash
  # 错误 1：在 /etc/sysctl.conf 开启 tcp_tw_recycle = 1
  # 后果：在 NAT 网关（如公司 Wi-Fi / 4G 基站）后多台手机共享同一个公网 IP，时间戳稍乱就会被服务端静默丢弃全部 SYN 包！（Linux 4.12 已彻底移除该参数）
  ```
- **✅ 正确做法**：
  ```bash
  # 1. 架构治本：把短连接改为长连接池 / HTTP Keep-Alive
  # 2. 客户端/反向代理层端口不足时，安全开启时间戳与 TIME_WAIT 出站复用：
  sudo sysctl -w net.ipv4.tcp_timestamps=1
  sudo sysctl -w net.ipv4.tcp_tw_reuse=1
  ```

---

## 五、自测与面试追问

1. 面试高频陷阱题：“`TIME_WAIT` 状态是出现在客户端还是出现在服务端？”
2. 如果 Nginx 反向代理作为客户端连接后端 10 台不同 IP 的微服务实例，单台 Nginx 机器最多只能建立 `65535` 条后端并发连接吗？为什么？
3. 什么是 SYN Flood 攻击？为什么 Linux 内核不干脆废除半连接队列，把所有连接默认全用 `SYN Cookies` 处理？

> [!tip]- 💡 点击查看解析
> 1. **`TIME_WAIT` 的归属只看“谁先发 `FIN`”，不看客户端/服务端身份**：
>    **谁先调用 `close()`（或 `shutdown(SHUT_WR)`）主动发起第一次挥手 `FIN`，谁就进入 `TIME_WAIT`**。
>    - 如果是传统 HTTP/1.0 服务端发完网页立即主动 `close()`，那么 `TIME_WAIT` 全部堆积在**服务端**；
>    - 如果是客户端用完短连接主动 `close()`，或者网关连接池空闲超时主动回收连接，那么 `TIME_WAIT` 就会堆积在**客户端/网关侧**。
> 2. **破除“单机出站最多 65535 条连接”的迷思**：
>    一条 TCP 连接在内核中是由 **四元组 `(源IP, 源端口, 目的IP, 目的端口)`** 唯一标识的！
>    假设本地可用临时端口范围（`ip_local_port_range`）有 `50,000` 个端口，只要后端 10 台微服务的 **目的 IP（或目的端口）不同**，同一个本地源端口（例如 `50001`）可以同时复用于连后端 `IP_1:8080`、`IP_2:8080` …… `IP_10:8080`（内核通过 `SO_REUSEADDR` / 出站四元组哈希无冲突匹配），因此理论出站并发上限是 `50,000 * 10 = 500,000` 条！
> 3. **SYN Flood 与 `SYN Cookies` 的工程权衡**：
>    SYN Flood 攻击者伪造海量源 IP 狂发 `SYN` 却绝不回第 3 次 `ACK`，旨在把服务端半连接队列塞爆导致正常用户连不上。
>    开启 `tcp_syncookies = 1` 后，只有**当半连接队列真的满了**时内核才会启用 Cookie：将客户端 IP/端口、时间戳和 MSS 加密哈希进 `SYN+ACK` 的 32 位初始序列号 `ISN` 中，不在内存分配半连接节点，等第 3 次 `ACK` 带回 `ack = ISN + 1` 验证通过才分配内存。
>    **为何不默认全用它？** 因为 32 位序列号空间太小，塞不下 **SACK、Window Scale（大窗口缩放因子）** 等现代高性能 TCP 选项，且不存状态意味着如果 `SYN+ACK` 丢了服务端无法主动超时重传，所以它只作为队列满时的保命降级手段。

---

## 六、本课通关打卡

- [ ] 能画出三次握手与四次挥手完整状态变迁图，并讲清为什么握手要 3 次、为什么 `TIME_WAIT` 要等 `2 * MSL`（60 秒）
- [ ] 已在本地分步编译运行 `net09_fin_vs_rst.cpp`，并用 `ss -tan state time-wait` 亲眼验证 `FIN` 与 `RST` 在内核中的状态差异
- [ ] 牢记“大量 `CLOSE_WAIT` 查本端代码漏关 fd（用 RAII 根治）、大量 `TIME_WAIT` 查高频短连接（用连接池 + `tcp_tw_reuse`）”的排障铁律

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-08_Linux_epoll_LT与ET及Reactor架构]]
- **下一课**：[[NET-10_滑动窗口超时重传与拥塞控制BBR]]
- **进度打勾**：[[00_学习总控台(MOC)#06. 计算机网络与《Beej 网络编程指南》（11 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

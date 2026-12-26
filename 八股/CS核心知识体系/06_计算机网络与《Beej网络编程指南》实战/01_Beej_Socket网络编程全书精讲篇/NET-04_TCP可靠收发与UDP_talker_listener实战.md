---
id: NET-04
title: "NET-04：TCP 可靠收发与 UDP talker/listener 实战"
aliases:
  - NET-04
  - TCP收发与UDP编程
  - send_recv与sendto_recvfrom
module: "06_计算机网络与《Beej网络编程指南》实战"
source_books:
  - "《Beej's Guide to Network Programming》Ch.5.7–Ch.5.9 & Ch.6.2–Ch.6.3"
  - "《Computer Networking: A Top-Down Approach》Ch.3.3"
prerequisites:
  - "[[NET-03_Socket全链路调用与SO_REUSEADDR复用]]"
status: todo
estimated_minutes: 50
tags:
  - network
  - tcp
  - udp
  - send-recv
  - beej
---

# NET-04：NET-04：TCP 可靠收发与 UDP talker/listener 实战

> [!abstract] 🧭 本课定位
> 学完本课，你将看清 `send()` `recv()` 与内核缓冲区的真实边界，避开 `SIGPIPE` 悄无声息杀进程和 UDP 截断丢包两大坑，并跑通无连接 UDP 收发与 `MSG_TRUNC` 探测实验。
> - **跨课关联**：[[NET-07_TCP短写sendall分帧与pack754序列化]] · [[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]]
> - **上一课**：[[NET-03_Socket全链路调用与SO_REUSEADDR复用]] ｜ **下一课**：[[NET-05_非阻塞IO_select与多人广播聊天室]]

> [!note] 入门过渡与最低通关（四元组、`fd` 分工与局部推进）
> 客户端 `127.0.0.1:51000` 和 `127.0.0.1:51001` 同时连向 `127.0.0.1:8080`，系统靠两端 IP+端口这**四个值**区分两条连接；进程内用文件描述符（如监听 `fd 3`、`accept` 返回会话 `fd 4` 与 `fd 5`）操作它们——端口出现在网络地址里，`fd` 只在本进程描述符表里有意义。关闭 `fd 4` 后，`fd 3` 仍继续接客、`fd 5` 仍继续通信。
> - **最低通关**：能画出一个监听 `fd` 和两条独立会话，根据 `send` `recv` 返回值正确续写偏移量，并判断“只收齐 2 字节长度头就 EOF”属于缺正文错误。
> - **可暂缓**：三次握手报文细节与非阻塞多路复用细节可在后续章节展开。

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 不懂内核收发边界会遇到哪三个“灵异现象”？

很多写过半年网络程序的人，都在线上踩过以下三次大雷：
1. **`send()` 明明返回了 `1024` 成功，对面却一字节都没收到**：调用 `send()` 后机器突然断电或拔网线，数据竟然凭空消失了！
2. **服务端毫无崩溃日志，突然“人间蒸发”静默退出**：既没有抛出 C++ 异常，也没有生成 core dump，进程就像被幽灵秒杀了一样（真凶是 `SIGPIPE` 信号）。
3. **UDP 每次只给小缓冲区读前半截，后半截居然不是留到下次读，而是直接没了**：用写 TCP 的习惯写 UDP，结果报文后半部分被内核无情丢弃。

### 1.2 核心设计直觉：内核异步流水线 + “字节流 vs 数据报”语义分离

操作系统之所以不让 `send()` 死等对端网卡回执，并且把 TCP 和 UDP 拆成两套收发语义，核心原因如下：
- **TCP 是“水龙头接水管（无边界字节流 + 内核异步缓冲）”**：`send()` 只是把水倒进本机内核的蓄水池（Send Buffer）就立刻返回，帮你省去漫长的跨洋往返等待；至于水什么时候按 MSS 切成小段流过去、丢了怎么重传，全由内核后台线程异步完成。
- **UDP 是“一个个封好口的快递盒（保留边界的数据报）”**：没有蓄水池拼接，每次 `sendto()` 贴上 8 字节 UDP 头直接发走；对端每次 `recvfrom()` 必须拿一个足够大的盒子去接，**盒子太小装不下的那半截快递，内核当场直接扔进垃圾桶**，绝不留给下一次 `recvfrom()`！

> [!summary] ⚡ 核心结论
> 1. **`send()` 返回正数 ≠ 对端已收到**：仅代表数据从用户态拷贝进了**本机内核发送缓冲区（`SO_SNDBUF`）**；需要业务层确认落盘时，必须设计应用层 ACK。
> 2. **TCP `recv()` 返回值三态铁律**：`> 0` 为本次拷出的字节数；`== 0` 代表收到对端 `FIN`（EOF，对端关闭了写方向）；`< 0` 需查 `errno` 区分 `EINTR` `EAGAIN`（可重试）与致命断链。
> 3. **`SIGPIPE` 必须双保险防御**：向已收到 `RST` 的连接再次 `send()` 会触发默认杀进程的 `SIGPIPE` 信号，工程上必须同时配置 `signal(SIGPIPE, SIG_IGN)` 与 `MSG_NOSIGNAL`。
> 4. **UDP 保留报文边界但会静默截断**：`recvfrom()` 缓冲区小于数据报时，超出字节永久丢失（传入 `MSG_TRUNC` 标志可让返回值报告原始完整包长）；单包载荷建议控制在 `<= 1472B`（公网/QUIC 建议 `<= 1200B`）以免触发 IP 分片。

---

## 二、核心原理分步讲透

### 2.1 TCP 异步收发流水线与优雅半关闭（`shutdown` vs `close`）

```mermaid
flowchart TD
    A["App A: send(fd, buf, len)"] -->|"1. 仅内存拷贝"| B["Kernel A: 发送缓冲区 (SO_SNDBUF)"]
    B -->|"2. 协议栈异步切片发送"| C["Kernel B: 接收缓冲区 (SO_RCVBUF)"]
    C -->|"3. 拷贝到用户态"| D["App B: recv(fd, buf, cap)"]
    D -->|"4. App A 调用 shutdown(fd, SHUT_WR)"| E["Kernel A 发出 FIN 包"]
    E -->|"5. 读完残余数据后"| F["App B 的 recv() 返回 0 (EOF)"]
```

#### （1）`send()` 与 `recv()` 到底在和谁打交道？
1. **调用 `send(fd, buf, len, flags)` 时**：CPU 把数据从你的用户态数组 `buf` 拷贝进内核态的 `sk_write_queue`（发送缓冲区）。只要发送缓冲区还有空位，**哪怕此时网线已经被剪断（内核还没超时发觉），`send()` 也会立刻返回 `len` 表示成功**！
2. **调用 `recv(fd, buf, cap, flags)` 时**：CPU 从内核的 `sk_receive_queue`（接收缓冲区）里把已到达的字节搬到 `buf`。如果接收缓冲区里有 500 字节，你传 `cap = 1024`，它不会傻等凑满 1024，而是**立刻把现有的 500 字节先给你并返回 `500`**。

#### （2）为什么向断开的连接写数据会触发 `SIGPIPE` 秒杀进程？（两跳触发机理）
很多同学奇怪：“对端崩溃关闭了，我调 `send()` 为什么第 1 次居然成功，第 2 次却直接把我自己进程杀死了？”
- **第 1 跳（收到 `RST`）**：对端进程崩溃或强行 `close` 后，你第 1 次调用 `send()` 时本机还不知道对端已死，数据顺利拷入本机内核并返回成功；几个毫秒后包到达对端，对端内核发现端口无人认领，立刻回发一个 **`RST`（Reset 复位包）**，本机内核收到后给该 Socket 打上 `ECONNRESET` 死刑标记。
- **第 2 跳（触发 `SIGPIPE`）**：你紧接着第 2 次调用 `send()`，本机内核一看这个 Socket 已经被 `RST` 复位了，根据 POSIX 管道规范，内核直接向当前线程发送 **`SIGPIPE` 信号**——而 `SIGPIPE` 的默认处理动作就是**无条件终止进程（退出码 141）**！
- **标准防御姿势**：只有在 `send()` 第 4 个参数传入 `MSG_NOSIGNAL`（或全局忽略 `SIGPIPE`），内核才不会发信号杀你，而是温顺地让 `send()` 返回 `-1` 并设置 `errno = EPIPE`。

#### （3）`close(fd)` 与 `shutdown(fd, SHUT_WR)` 有什么本质区别？
- **`close(fd)` 是针对“进程文件描述符”的引用计数减 1**：
  - 如果父子进程共享同一个 Socket，`close(fd)` 只是把引用计数从 `2` 减到 `1`，底层连接根本不会发 `FIN`！
  - 即便引用计数归零发出了 `FIN`，`close(fd)` 也会**同时封死读端和写端**——如果此时对端还有最后一段响应数据在路上，你已经没法再调 `recv(fd)` 读出来了。
- **`shutdown(fd, SHUT_WR)` 是针对“底层 TCP 连接”的半关闭（Half-Close）**：
  - 不管引用计数是多少，立刻通知内核在发送缓冲区排空后向对端发送 `FIN` 包（告诉对端：“我话说完了，你的 `recv()` 可以返回 `0` 了”）。
  - 最妙的是，**本机的读端依然保持敞开**！你仍然可以继续调用 `recv(fd)` 把对端最后发回来的确认结果一字不落地读完，最后再调 `close(fd)` 释放描述符。

---

### 2.2 UDP 无连接收发、8 字节首部与报文截断机理

UDP（User Datagram Protocol，RFC 768）没有连接建立、没有滑动窗口重传、也没有字节流粘包。它的首部只有雷打不动的 **8 个字节**：

| 字节偏移 | Bit `0..15` (前 2 字节) | Bit `16..31` (后 2 字节) | 核心语义与工程推论 |
| :--- | :---: | :---: | :--- |
| **字节 `0..3`** | `Source Port` (16 位源端口) | `Destination Port` (16 位目的端口) | Talker 首次 `sendto` 时内核自动分配临时源端口；Listener 靠 `recvfrom` 拿到该源端口才能原路回包 |
| **字节 `4..7`** | `UDP Length` (16 位总长) | `UDP Checksum` (16 位校验和) | 16 位总长最大 `65535B`（扣去 20B IP 头和 8B UDP 头，单包极限 `65507B`） |
| **字节 `8..N`** | `Payload`（完整应用层数据报载荷） | $\leftarrow$ 严格保留单次 `sendto` 边界 | 一次 `sendto` 对应队列里的一个独立 `sk_buff`；一次 `recvfrom` 必定消费掉整包，读不完的尾巴直接销毁 |

#### 为什么 UDP 单包大小绝不能逼近 `65507` 字节？
- 以太网网卡的物理层默认 **MTU（最大传输单元）为 `1500` 字节**。
- 扣除 IPv4 首部（20 字节）和 UDP 首部（8 字节），**不触发 IP 层分片（Fragmentation）的 UDP 纯载荷上限是 $1500 - 20 - 8 = 1472$ 字节**。
- 一旦你发了一个 `4000` 字节的 UDP 包，IP 层会被迫把它切成 3 个 IP 分片发送；由于 UDP 本身没有重传机制，**只要这 3 片在路由器里丢了任意 1 片，对端 IP 层就无法重组，整整 4000 字节会全部作废丢弃**（丢包率被成倍放大）！在公网（考虑 IPv6 40B 头及 VPN/PPPoE 隧道头）及 QUIC 协议中，通常将 UDP 单包严格限制在 **`1200` 字节以内**。

### 2.3 核心对比：TCP 收发 vs UDP 收发

| 对比维度 | TCP (`send` `recv`) | UDP (`sendto` `recvfrom`) |
| :--- | :--- | :--- |
| **消息边界** | **无边界字节流**（发 3 次可能被对端 1 次读出，需自行分帧） | **严格保留报文边界**（发 1 包对端必收 1 包，绝不粘连） |
| **读函数返回 `0` 的含义** | **对端已关闭写方向（收到 `FIN` EOF）**，必须关闭或停止读 | **收到一个合法的 `0` 字节空 UDP 数据报**（连接仍完全正常！） |
| **接收缓冲区太小 (`cap < 包长`)** | 先读出 `cap` 字节，剩余字节安全留在内核供下次 `recv` 继续读 | 先拷出 `cap` 字节，**剩余字节被内核当场永久丢弃（Truncated）** |
| **如何探测 UDP 是否发生了截断** | 不涉及截断 | 调用 `recvfrom(..., MSG_TRUNC)`，返回值会变成**截断前的真实原包总长** |

> [!note]- 🔎 进阶拓展：给无连接的 UDP 调用 `connect()` 有什么奇效？
> 很多同学不知道，对 UDP 套接字（`SOCK_DGRAM`）调用 `connect()` 是完全合法且在高性能 DNS/QUIC 客户端中极其常用的技巧！
> 1. **它不会发送任何网络握手包**：只是在本机内核的 `struct sock` 里把对端的 `IP:Port` 登记为“默认通信目标”。
> 2. **收益一（收发提速）**：未 `connect` 的 UDP 每次调用 `sendto()`，内核都要走一遍“临时连接路由查找 $\rightarrow$ 发包 $\rightarrow$ 解除路由关联”三步；`connect()` 后路由缓存常驻，可直接用 `send()` `recv()` 收发。
> 3. **收益二（捕获异步 ICMP 端口不可达错误）**：如果对端 `19090` 端口根本没启动服务，未 `connect` 的 UDP 调用 `sendto()` 后对端操作系统会回一个 `ICMP Port Unreachable` 差错报文，但内核不知道该把这个异步错误转交给谁，后续 `recvfrom()` 会傻傻永久死等；而调用过 `connect()` 的 UDP 套接字，内核会把该 ICMP 报文精准转化为 `errno = ECONNREFUSED` 让你的下一次 `recv()` 立刻报错返回！

### 2.4 非阻塞 `connect` 与 `send` `recv` 状态决策边界

- **非阻塞 `connect` 报 `EINPROGRESS` 后不可直接发数据**：描述符变为“可写”只表示连接动作有了结果（可能是成功，也可能是失败），必须先调用 `getsockopt(fd, SOL_SOCKET, SO_ERROR, ...)` 确认 `SO_ERROR == 0` 才算连接成功。
- **返回值分流（针对请求长度 `> 0` 的 TCP 调用）**：
  - `send > 0`：仅说明本机内核接纳了 `n` 字节，只能推进 `offset += n`（既不能从头重发，也不能按请求长度盲目推进）。
  - `recv > 0`：仅把本次 `n` 字节喂给应用层分帧器。
  - `recv == 0`：对端有序 EOF，仍须交给分帧器检查是否残留半帧。
  - 返回 `-1`：保存 `errno` 区分 `EINTR`（信号打断，偏移不动，按策略重试）、`EAGAIN/EWOULDBLOCK`（暂不可读写，保留偏移等待下次事件，不可忙等）与 `ECONNRESET/EPIPE`（连接破坏 写已关端）。

---

## 本章用到的头文件、API 与命令参数逐项拆解

> [!note] 本节覆盖主实验（UDP `talker` `listener` 与 `MSG_TRUNC`）及章末纯内存 TCP 状态模型用到的关键接口与命令。通用参考见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `sendto` 与 `recvfrom`（UDP 数据报收发）
```cpp
#include <sys/socket.h> // POSIX
ssize_t sent = sendto(fd, buf, len, 0, dest, dest_len);
ssize_t raw_len = recvfrom(fd, buf, cap, MSG_TRUNC,
                           reinterpret_cast<sockaddr*>(&src), &src_len);
```
- `sendto` 无连接发送一个完整数据报，失败返回 `-1` 置 `errno`（超长报 `EMSGSIZE`）；首次发送由内核分配临时源端口，勿对未 `connect` 的 UDP 用 `send()`。
- `recvfrom` 回填发件人地址到 `sockaddr_storage`（`src_len` 为值-结果参数）。**传 `MSG_TRUNC` 时返回截断前真实包长**（仍只拷入最多 `cap` 字节）；未传时超长尾部会被静默丢弃。读数据时务必取 `std::min(raw_len, cap)` 防越界。

### `send` `recv` `shutdown` 与 `getsockopt(SO_ERROR)`
来自 `<sys/socket.h>`（POSIX）：TCP 收发中 `recv == 0` 表示对端 EOF，`recv == -1` 需区分 `EINTR` `EAGAIN` `ECONNRESET`；`shutdown(fd, SHUT_WR)` 只关写端发 `FIN`（半关闭，仍可 `recv`）。非阻塞 `connect()` 返回 `-1`（`EINPROGRESS`）后，等可写再用 `getsockopt(fd, SOL_SOCKET, SO_ERROR, ...)` 查真实结果（`0` 为成功，否则为 `errno`）。

### `pipe` `read` `write` `signal(SIGPIPE, SIG_IGN)`
`pipe(pfd)`（`<unistd.h>`，POSIX）创建匿名管道（`pfd[0]` 读端、`pfd[1]` 写端），本章用作线程就绪屏障避免 UDP 早发丢包；Windows 无 `pipe()`（对应 `_pipe` 或 `std::condition_variable`）。`signal(SIGPIPE, SIG_IGN)`（`<csignal>`）防止向已关闭 TCP 连接写入时进程被杀（改为 `send` 返回 `-1` + `EPIPE`）；生产级推荐 `sigaction()`。

### 线程与标准库辅助工具
- `std::thread`（`<thread>`，C++11）：启动并发线程，退出前必须 `join()` 或 `detach()`，否则析构触发 `std::terminate()`。
- `std::min`（`<algorithm>`）：两侧实参类型必须完全一致。
- `std::vector` `std::string` `std::runtime_error` `std::logic_error` `std::length_error`（`<vector>` `<string>` `<stdexcept>`）：章末教学模型使用；构造含 `'\0'` 的二进制串务必传长度参数 `std::string("\0\4P", 3)`。
- `socket` `bind` `setsockopt` `getaddrinfo` `freeaddrinfo` `inet_ntop` `ntohs` `perror` 详见 [[NET-02_IPv4_IPv6双栈addrinfo与showip实战]] 与 [[NET-03_Socket全链路调用与SO_REUSEADDR复用]]。

### 编译与运行命令
```bash
mkdir -p ~/cs-lab/net-04 && cd ~/cs-lab/net-04
g++ -std=c++20 -O2 -pthread -Wall -Wextra net04_udp_demo.cpp -o udp_demo
./udp_demo
```
- `-pthread`：同时定义线程宏并链接 `libpthread`（`std::thread` 必需）。编译章末 C++17 纯内存模型时改为 `-std=c++17` 且可省略 `-pthread`。
- `./udp_demo`：运行观察 Round 1 全量收包 vs Round 2 截断丢弃（`MSG_TRUNC` 抓真实包长 `22B`）。

---

## 三、动手实践：分步拆解与可运行实验

为了让你在不开启多个终端窗口的前提下，一次性看清 **UDP 无连接双向通信（Talker & Listener）** 以及 **UDP 缓冲区不足时的截断现象与 `MSG_TRUNC` 探测法**，我们将设计一个单进程多线程自闭环实验。

### 3.1 核心模块拆解（先搞懂 3 个关键设计点）

#### 模块 A：为什么多线程 多进程测试 UDP 必须用 `pipe` 做“就绪屏障”？

```cpp
    // Listener 线程在完成 bind(19090) 之后，立刻向匿名管道写 1 字节 'R' (Ready)
    if (bind(fd, res->ai_addr, res->ai_addrlen) == -1) { /* 错误处理 */ }
    char sig = 'R';
    write(ready_pipe_w, &sig, 1);
    close(ready_pipe_w);
```
- **为什么这么写**：TCP 有三次握手兜底，而 UDP 是无连接的。如果主线程（Talker）启动太快，在子线程（Listener）还没执行完 `bind(19090)` 的那一微秒就把 UDP 包发了出去，内核发现 `19090` 端口无人绑定，会直接把包丢弃！用 `pipe` 让主线程 `read()` 阻塞等待子线程 `bind()` 完成，才能做到 100% 零竞态丢包。

#### 模块 B：Listener 如何拿到 Talker 的随机临时端口并原路回包？

```cpp
    sockaddr_storage peer{};
    socklen_t peer_len = sizeof(peer);
    char buf[1024]{};
    // recvfrom 在拷出数据的同时，会把发件人 Talker 的 IP 和临时端口填进 peer 结构体
    ssize_t n = recvfrom(fd, buf, sizeof(buf) - 1, 0,
                         reinterpret_cast<sockaddr*>(&peer), &peer_len);
    if (n > 0) {
        buf[n] = '\0';
        std::string reply = std::string("ECHO:") + buf;
        // 直接把刚才 recvfrom 填好的 peer 和 peer_len 原封不动传给 sendto，就能精准寄回！
        sendto(fd, reply.data(), reply.size(), 0,
               reinterpret_cast<const sockaddr*>(&peer), peer_len);
    }
```
- **为什么这么写**：Talker 从来没有调用过 `bind()`，它的源端口（比如 `48219`）是第一次调用 `sendto()` 时内核临时抓阄分配的。Listener 只有通过 `recvfrom()` 的最后两个参数把发件人地址接住，才能知道该往哪个端口回信。

#### 模块 C：如何用 `MSG_TRUNC` 抓出 UDP 截断丢包现场？

```cpp
    // 故意只准备 10 字节的小缓冲区（存 9 个字符 + 1 个 '\0'），去接 22 字节的回包
    char tiny_buf[10]{};
    ssize_t raw_len = recvfrom(fd, tiny_buf, sizeof(tiny_buf) - 1, MSG_TRUNC, nullptr, nullptr);
```
- **为什么这么写**：我们只允许内核往 `tiny_buf` 最多写 `9` 个字节（防缓冲区溢出），但加上 `MSG_TRUNC` 标志后，`recvfrom` 的返回值 `raw_len` 不会是 `9`，而是会诚实地返回**该 UDP 数据报被截断前的真实长度 `22`**！这样只要判断 `if (raw_len > sizeof(tiny_buf) - 1)`，就能立刻报警：“糟糕！缓冲区开小了，有 `raw_len - 9` 字节已经被内核当场丢弃！”

---

### 3.2 分步动手实验（每步一条命令，逐项看懂参数与输出）

#### 步骤 1：创建并进入实验目录

- **这一步干什么**：建立 `NET-04` 专属实验目录。
- **执行命令**：
```bash
mkdir -p ~/cs-lab/net-04 && cd ~/cs-lab/net-04
```
- **参数与符号逐个解释**：
  - `mkdir -p`：若目录不存在则递归创建，已存在则静默成功。
  - `&& cd ~/cs-lab/net-04`：创建成功后立即切换进该目录。
- **预期输出**：无报错，当前工作目录切换为 `~/cs-lab/net-04`。

#### 步骤 2：写入完整 UDP 收发与截断对比实验代码 `net04_udp_demo.cpp`

- **这一步干什么**：生成包含**正常全量接收（Round 1）**与**小缓冲区截断探测（Round 2）**两轮实验的完整 C++20 源码。
- **执行命令**：
```bash
cat <<'EOF' > net04_udp_demo.cpp
#include <algorithm>     // std::min
#include <arpa/inet.h>   // inet_ntop, ntohs
#include <csignal>       // signal, SIGPIPE, SIG_IGN
#include <cstring>
#include <iostream>
#include <memory>        // std::unique_ptr
#include <netdb.h>       // getaddrinfo, freeaddrinfo
#include <string>
#include <sys/socket.h>  // socket, bind, sendto, recvfrom, MSG_TRUNC
#include <thread>
#include <unistd.h>      // pipe, read, write, close

constexpr const char* kPort = "19090";

// UDP 服务端线程：连续处理 2 个 UDP 数据报并原路回包
void run_listener(int ready_pipe_w) {
    addrinfo hints{};
    hints.ai_family   = AF_INET;    // 使用 IPv4 回环便于清晰打印 IP:Port
    hints.ai_socktype = SOCK_DGRAM; // SOCK_DGRAM 代表无连接 UDP 数据报套接字
    hints.ai_flags    = AI_PASSIVE; // 绑定 0.0.0.0:19090

    addrinfo* raw_res = nullptr;
    if (getaddrinfo(nullptr, kPort, &hints, &raw_res) != 0) {
        close(ready_pipe_w);
        return;
    }
    std::unique_ptr<addrinfo, decltype(&freeaddrinfo)> res(raw_res, freeaddrinfo);

    int fd = socket(res->ai_family, res->ai_socktype, res->ai_protocol);
    int yes = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    if (bind(fd, res->ai_addr, res->ai_addrlen) == -1) {
        perror("listener bind");
        close(fd);
        close(ready_pipe_w);
        return;
    }

    // 关键同步：bind() 完成后写管道唤醒主线程 Talker，杜绝早发丢包
    char sig = 'R';
    if (write(ready_pipe_w, &sig, 1) < 0) perror("pipe write");
    close(ready_pipe_w);

    // 循环处理 Talker 发来的 2 轮测试报文
    for (int round = 1; round <= 2; ++round) {
        sockaddr_storage peer{};
        socklen_t peer_len = sizeof(peer);
        char buf[1024]{};
        ssize_t n = recvfrom(fd, buf, sizeof(buf) - 1, 0,
                             reinterpret_cast<sockaddr*>(&peer), &peer_len);
        if (n > 0) {
            buf[n] = '\0';
            char ip[INET_ADDRSTRLEN]{};
            auto* sin = reinterpret_cast<const sockaddr_in*>(&peer);
            inet_ntop(AF_INET, &sin->sin_addr, ip, sizeof(ip));
            std::cout << "[Listener Round " << round << "] Recv " << n << "B from "
                      << ip << ":" << ntohs(sin->sin_port) << " -> \"" << buf << "\"\n";

            std::string reply = std::string("ECHO:") + buf;
            sendto(fd, reply.data(), reply.size(), 0,
                   reinterpret_cast<const sockaddr*>(&peer), peer_len);
        }
    }
    close(fd);
}

int main() {
    // 养成好习惯：任何网络程序入口先全局屏蔽 SIGPIPE
    signal(SIGPIPE, SIG_IGN);

    int pfd[2]{};
    if (pipe(pfd) == -1) return 1;
    std::thread listener(run_listener, pfd[1]);

    // 阻塞等待 Listener 完成 bind()
    char sig{};
    if (read(pfd[0], &sig, 1) <= 0) {
        close(pfd[0]);
        listener.join();
        return 1;
    }
    close(pfd[0]);

    addrinfo hints{}, *raw_res = nullptr;
    hints.ai_family   = AF_INET;
    hints.ai_socktype = SOCK_DGRAM;
    if (getaddrinfo("127.0.0.1", kPort, &hints, &raw_res) != 0) {
        listener.join();
        return 1;
    }
    std::unique_ptr<addrinfo, decltype(&freeaddrinfo)> res(raw_res, freeaddrinfo);

    int fd = socket(res->ai_family, res->ai_socktype, res->ai_protocol);
    std::string msg = "Hello UDP Talker!"; // 17 字节，加上 "ECHO:" 后回包共 22 字节

    // === 实验第 1 轮：使用充足的 1024B 缓冲区正常接收 22B 回包 ===
    sendto(fd, msg.data(), msg.size(), 0, res->ai_addr, res->ai_addrlen);
    char full_buf[1024]{};
    ssize_t n1 = recvfrom(fd, full_buf, sizeof(full_buf) - 1, 0, nullptr, nullptr);
    if (n1 > 0) {
        full_buf[n1] = '\0';
        std::cout << "[Talker   Round 1] Full buffer recv (" << n1 << "B) -> \""
                  << full_buf << "\"\n\n";
    }

    // === 实验第 2 轮：故意只给 9B 有效缓冲 + MSG_TRUNC，亲眼观察 UDP 截断丢弃 ===
    sendto(fd, msg.data(), msg.size(), 0, res->ai_addr, res->ai_addrlen);
    char tiny_buf[10]{}; // 最多只能装 9 个有效字符 + 末尾 '\0'
    ssize_t cap = sizeof(tiny_buf) - 1;
    ssize_t raw_len = recvfrom(fd, tiny_buf, cap, MSG_TRUNC, nullptr, nullptr);
    if (raw_len > 0) {
        ssize_t copied = std::min(raw_len, cap);
        tiny_buf[copied] = '\0';
        std::cout << "[Talker   Round 2] Tiny buffer(9B) with MSG_TRUNC: real packet="
                  << raw_len << "B, copied=" << copied << "B, DROPPED="
                  << (raw_len - copied) << "B -> \"" << tiny_buf << "\"\n";
    }

    close(fd);
    listener.join();
    return 0;
}
EOF
```
- **参数与符号逐个解释**：
  - `cat <<'EOF' > net04_udp_demo.cpp`：将代码块原样写入源文件 `net04_udp_demo.cpp`。

#### 步骤 3：编译多线程 UDP 实验程序

- **这一步干什么**：调用 `g++` 编译源码并链接 POSIX 线程库。
- **执行命令**：
```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra net04_udp_demo.cpp -o udp_demo
```
- **参数与符号逐个解释**：
  - `-pthread`：同时添加多线程宏定义与链接 `libpthread` 线程库（因为代码中使用了 `std::thread`）。
  - `-std=c++20 -O2 -Wall -Wextra`：启用 C++20、二级优化及全套严格编译警告。
  - `-o udp_demo`：输出可执行文件名为 `udp_demo`。
- **预期输出**：无任何警告或错误输出。

#### 步骤 4：运行 `./udp_demo` 观察两轮实验对比结果

- **这一步干什么**：运行刚才编译出的程序，对比充足缓冲区与 9 字节小缓冲区下的 UDP 收包行为。
- **执行命令**：
```bash
./udp_demo
```
- **预期输出**：
```text
[Listener Round 1] Recv 17B from 127.0.0.1:48219 -> "Hello UDP Talker!"
[Talker   Round 1] Full buffer recv (22B) -> "ECHO:Hello UDP Talker!"

[Listener Round 2] Recv 17B from 127.0.0.1:48219 -> "Hello UDP Talker!"
[Talker   Round 2] Tiny buffer(9B) with MSG_TRUNC: real packet=22B, copied=9B, DROPPED=13B -> "ECHO:Hell"
```
- **输出关键字段怎么看**：
  1. **临时端口复用**：注意两轮中 Listener 打印的发件人地址都是 `127.0.0.1:48219`（你的机器上会是另一个随机端口）。一旦 Talker 在第 1 轮 `sendto()` 时被内核分配了临时源端口 `48219`，只要 `fd` 不关闭，后续所有 `sendto()` 都会一直沿用这个源端口。
  2. **Round 1 vs Round 2 截断实锤**：第 2 轮 Listener 同样发回了完整的 `22` 字节 `"ECHO:Hello UDP Talker!"`，但 Talker 只给 `recvfrom` 提供了 `9` 字节容量。结果只读出了前 9 个字符 `"ECHO:Hell"`，剩下的 `13` 个字节（`"o UDP Talker!"`）被内核当场销毁，同时 `MSG_TRUNC` 帮我们拿到了真实包长 `22B`，精准算出了 `DROPPED=13B`！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：把 TCP `recv() == 0` 当成“暂时没数据”，且写端未防 `SIGPIPE`

- **❌ 错误写法**：
```cpp
while (true) {
    ssize_t n = recv(cfd, buf, sizeof(buf), 0);
    // 错1：当对端正常关闭连接 (FIN) 时，recv 会返回 0。这里没退出循环，导致死循环疯转打满 100% CPU！
    if (n < 0) continue;
    // 错2：n==0 时还会继续调 send，且未传 MSG_NOSIGNAL，一旦对端已发 RST 就会触发 SIGPIPE 秒杀本进程！
    send(cfd, buf, n, 0);
}
```
- **✅ 正确写法**：
```cpp
// 进程启动时全局忽略 SIGPIPE（第一道防线）
signal(SIGPIPE, SIG_IGN);

while (true) {
    ssize_t n = recv(cfd, buf, sizeof(buf), 0);
    if (n > 0) {
        // 传入 MSG_NOSIGNAL（第二道防线），即使写断链也只返回 -1 (EPIPE) 绝不杀进程
        if (send(cfd, buf, static_cast<size_t>(n), MSG_NOSIGNAL) == -1) {
            perror("send failed");
            close(cfd);
            break;
        }
    } else if (n == 0) {
        // TCP 铁律：recv 返回 0 代表对端已关闭写方向 (EOF)，必须关闭套接字并跳出循环！
        std::cout << "Peer closed connection cleanly (EOF)\n";
        close(cfd);
        break;
    } else {
        // n < 0：只有 EINTR（信号打断）可以继续重试，其余致命错误一律关连接退出
        if (errno == EINTR) continue;
        perror("recv error");
        close(cfd);
        break;
    }
}
```
- **详细原因说明**：
  - 在阻塞模式下，如果连接没断只是暂时没数据，TCP `recv()` 会**挂起休眠等待**，绝不会返回 `0`（在非阻塞模式下暂时没数据也是返回 `-1` 且 `errno = EAGAIN`）。
  - **TCP 的 `recv()` 返回 `0` 只有一个含义：收到了对端的 `FIN` 包（EOF）**。如果不立刻 `close(cfd)` 并退出循环，内核里的 EOF 状态一直存在，下一轮 `recv()` 又会耗时 0 微秒立即返回 `0`，瞬间把单核 CPU 烧到 100%！

### 4.2 踩坑 2：坑位 2：`recv()` 传满 `sizeof(buf)` 后强行写 `buf[n] = '\0'` 引发 Off-by-One 栈溢出

- **❌ 错误写法**：
```cpp
char buf[1024];
// 错！允许 recv 最多写满 1024 字节（下标 0..1023）
ssize_t n = recv(cfd, buf, sizeof(buf), 0);
if (n > 0) {
    buf[n] = '\0'; // 当恰好收到 1024 字节时，n == 1024，buf[1024] 直接越界写穿栈帧！
    std::cout << buf;
}
```
- **✅ 正确写法**：
```cpp
char buf[1024];
ssize_t n = recv(cfd, buf, sizeof(buf), 0);
if (n > 0) {
    // 现代 C++20 推荐写法：直接用带显式长度的 std::string_view，既不用补 '\0'，又能安全处理含 '\0' 的二进制协议！
    std::cout << std::string_view(buf, static_cast<size_t>(n));
}
```
- **详细原因说明**：
  - 网络传输的是原始字节，不带 C 语言字符串的末尾 `\0`。如果一定要当 C 字符串用，传给 `recv` 的长度上限必须写 `sizeof(buf) - 1` 预留最后一格；而在现代 C++ 中，直接构造 `std::string_view(buf, n)` 不仅彻底消除了 Off-by-One 越界风险，还能省去多写一个字节的操作。

---

## 五、自测与面试追问

1. **基础自测**：如果 UDP 的 `recvfrom()` 返回了 `0`，是不是也像 TCP 一样代表“对端关闭了连接，我应该立刻 `close(fd)`”？
2. **面试追问 1**：在 HTTP/1.0 短连接或 RPC 单次请求场景中，客户端发完请求数据后，想告诉服务端“我请求发完了”，为什么必须调用 `shutdown(fd, SHUT_WR)` 而不能直接调用 `close(fd)`？
3. **面试追问 2**：客户端与服务端建立 TCP 连接后，如果中间路由器的网线突然被拔掉（或者客户端主机直接拔电源断电），且此时服务端既不发数据也只阻塞在 `recv()` 上，服务端要多久才能发现连接断了？为什么有了内核 `SO_KEEPALIVE`，所有工业级框架还是坚持自己写应用层心跳（Ping/Pong）？

> [!tip]- 💡 点击查看解析
> 1. **UDP `recvfrom() == 0` 绝不是断连**：
>    - UDP 是无连接的，根本没有 `FIN` 挥手。UDP 是允许调用 `sendto(fd, "", 0, ...)` 发送一个 **0 字节载荷的空数据报**（仅含 8 字节 UDP 首部）的！
>    - 当 `recvfrom()` 返回 `0` 时，只代表你成功收到了一个长度为 0 的合法 UDP 空包，套接字依然完好无损，绝不能当成 EOF 关闭。
> 2. **为什么必须用 `shutdown(fd, SHUT_WR)` 半关闭**：
>    - 客户端发完请求后，还需要等待并读取服务端发回来的 HTTP/RPC 响应报文。
>    - 如果客户端直接调用 `close(fd)`，会把本机的**读方向和写方向同时关闭**，导致客户端再也无法调用 `recv(fd)` 读取服务端的响应（甚至当服务端回包到达本机时，本机内核会直接回一个 `RST` 报错）。
>    - 而调用 `shutdown(fd, SHUT_WR)` 只关闭写方向并发送 `FIN`（让服务端的 `recv` 读到 `0` 知道请求结束），同时**保留客户端的读方向敞开**，等完整读完服务端响应后再调用 `close(fd)`。
> 3. **物理断网死连接与内核 Keepalive 的三大软肋**：
>    - **不开保活且不发数据时：永远发现不了**！因为拔网线或断电时对端根本来不及发 `FIN` 或 `RST`，只要服务端不主动往该连接 `send()` 数据触发重传超时，服务端的 `recv()` 就会一直死等下去（形成半开连接 Half-Open Connection）。
>    - **为什么内核 `SO_KEEPALIVE` 救不了业务层**：
>      1. **默认周期太长**：Linux 默认要空闲整整 **2 小时（7200 秒）** 才发第一个探测包，再连续探测 9 次（每次间隔 75 秒），总共要 **2 小时 11 分钟** 才能判定死链。
>      2. **无法感知业务进程死锁（最致命）**：`SO_KEEPALIVE` 探测包是由**操作系统内核协议栈**自动收发回复的。哪怕对端的 C++/Java 业务进程已经发生了死锁或 GC 卡死 10 分钟无法处理任何请求，只要对端 Linux 内核还没死，内核就会照常秒回 Keepalive ACK，欺骗你连接一切正常！
>      3. **穿透中间层能力差**：一旦中间经过四层 七层反向代理（Nginx/Envoy）或复杂 NAT，内核层的 Keepalive 只在单跳 TCP 生效，只有业务层的 `PING / PONG` 报文才能端到端验证对端工作线程真正存活。

---

## 六、本课通关打卡

- [ ] 能向他人解释清楚为什么 `send()` 返回正数不代表对端已收到，以及两跳触发 `SIGPIPE` 杀进程的完整过程。
- [ ] 已在本地按步骤 1~4 编译运行 `net04_udp_demo.cpp`，亲眼看到第 2 轮 9B 小缓冲区截断丢弃 13B 数据并被 `MSG_TRUNC` 捕获的输出。
- [ ] 清晰掌握 TCP 与 UDP 在 `recv/recvfrom` 返回 `0` 时的完全相反含义，以及 `shutdown(SHUT_WR)` 与 `close()` 的本质区别。

---

## 巩固自测与动手改写

### TCP 收发与半关闭教学机制模型（纯确定性脚本，非真实 socket 实测）

> [!warning] 实验边界说明
> 下面的 `Kind` 枚举和 `send_script` `receive_script` 是**纯内存确定性教学机制模型**（不创建真实 socket，枚举**不是**系统 `errno`，脚本里的 `continue` 也不代表生产环境应忙等 `EAGAIN`），用于在脱离 Linux 环境时也能推演短写、信号中断、半关闭与截断 EOF 的状态变化。

**预测**：发送 `PING` 依次发生“写入 1 字节 → 被信号打断 → 暂不可写 → 写入 1 字节”。下一次应给系统哪一段？如果从头重发会出什么问题？

> [!hint]- 不确定从哪儿续写时
> 划掉本地已经接纳的前缀；两次无进展都不动 `offset`。

> [!tip]- 展开核对
> 偏移依次为 `1 → 1 → 1 → 2`，下一步仍需发送 `NG`。若从头重传，接收方会重复收到前缀 `PI`（`PI` 被写两次）。

#### 执行轨迹表

| 步骤 场景 | 脚本动作 | 本地偏移 `buffer` | 结果与含义 |
| :--- | :--- | :--- | :--- |
| `send_script` 第 1 步 | `progress(quota=2)` | `offset: 0 -> 2` (`"PI"`) | 发送缓冲区只接纳 2 字节，不能认为整条 `"PING"` 已发完。 |
| `send_script` 第 2、3 步 | `interrupted` -> `would_block` | `offset` 维持 `2` | 失败调用不推进偏移；真实非阻塞代码遇 `EAGAIN` 需等可写事件。 |
| `send_script` 第 4 步 | `progress(quota=99)` | `offset: 2 -> 4` (`"PING"`) | 仅补发剩余 2 字节；完成后模拟 `shutdown(SHUT_WR)`。 |
| `receive_script` 正常 | `"\0\4P"` -> `would_block` -> `interrupted` -> `"ONG"` -> `eof` | `buffer` 凑满 `2+4=6` 字节 | 写半关闭后仍可收 `"PONG"`；EOF 校验头长 `4` 与正文 `4` 匹配。 |
| `receive_script` 异常 | 半帧 EOF `reset` | 缺 `"ONG"` 遇 `reset` | 均抛错拒绝，不把截断或重置混同为空消息。 |

```cpp
// C++17：确定性脚本模拟短收发、EINTR、EAGAIN、EOF 和 reset（教学机制模型，无真实 socket）。
#include <algorithm>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

enum class Kind { progress, interrupted, would_block, eof, reset };
struct Step { Kind kind; std::string bytes; std::size_t quota = 0; };

std::string send_script(const std::string& message, const std::vector<Step>& script) {
    std::size_t offset = 0;
    std::string accepted;
    for (const auto& step : script) {
        if (offset == message.size()) break;
        if (step.kind == Kind::interrupted) continue; // 尚无进展，保留偏移重试。
        if (step.kind == Kind::would_block) continue; // 模拟等待后续可写机会。
        if (step.kind != Kind::progress) throw std::runtime_error("send failed");
        const auto n = std::min(step.quota, message.size() - offset);
        if (n == 0) throw std::runtime_error("send made no progress");
        accepted.append(message, offset, n);
        offset += n; // 只能推进实际接纳的字节，不能推进请求长度。
    }
    if (offset != message.size()) throw std::runtime_error("send script exhausted");
    return accepted; // 只代表模拟本地接纳，不代表服务端业务已经成功。
}

std::string receive_script(const std::vector<Step>& script) {
    std::string buffer;
    for (const auto& step : script) {
        if (step.kind == Kind::interrupted || step.kind == Kind::would_block) continue;
        if (step.kind == Kind::reset) throw std::runtime_error("connection reset");
        if (step.kind == Kind::progress) {
            if (buffer.size() + step.bytes.size() > 10)
                throw std::length_error("receive limit");
            buffer += step.bytes;
            continue;
        }
        // 本例只接收一帧：两字节长度头，正文最大 8 字节。
        if (buffer.size() < 2) throw std::runtime_error("EOF in header");
        const auto length = (static_cast<unsigned char>(buffer[0]) << 8)
                          | static_cast<unsigned char>(buffer[1]);
        if (length > 8 || buffer.size() != static_cast<std::size_t>(2 + length))
            throw std::runtime_error("EOF with incomplete or extra frame");
        return buffer.substr(2);
    }
    throw std::runtime_error("missing EOF");
}

int main() {
    try {
        const std::vector<Step> send_steps{
            {Kind::progress, "", 2}, {Kind::interrupted, "", 0},
            {Kind::would_block, "", 0}, {Kind::progress, "", 99}};
        const auto sent = send_script("PING", send_steps);
        const bool write_half_closed = sent.size() == 4; // 模拟 shutdown(SHUT_WR)。
        const std::vector<Step> receive_steps{
            {Kind::progress, std::string("\0\4P", 3), 0},
            {Kind::would_block, "", 0}, {Kind::interrupted, "", 0},
            {Kind::progress, "ONG", 0}, {Kind::eof, "", 0}};
        const auto body = receive_script(receive_steps);
        bool truncated = false, reset = false;
        try {
            (void)receive_script({{Kind::progress, std::string("\0\4P", 3), 0},
                                  {Kind::eof, "", 0}});
        } catch (const std::runtime_error&) { truncated = true; }
        try { (void)receive_script({{Kind::reset, "", 0}}); }
        catch (const std::runtime_error&) { reset = true; }
        if (!write_half_closed || sent != "PING" || body != "PONG" || !truncated || !reset)
            throw std::logic_error("transport state failed");
        std::cout << "sent=PING response=PONG half_close=1 truncated=1 reset=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

### 六道自测检查题（教学自编）

#### Q01 · 新学

> [!question] 检查 1/6
> 服务端 `accept` 返回的 `fd` 与 `listen` 使用的 `fd` 有何区别？

> [!tip]- 回答后核对
> 监听 `fd` 用于接纳新连接，`accept` 返回的新 `fd` 表示某一条已连接会话，应用在新 `fd` 上收发。二者寿命和所有权独立；创建、绑定、监听、接纳各步都可能失败，失败时只释放已经成功取得的资源，不能把监听 `fd` 当作客户端会话。

- [ ] 能独立回答，并说明适用边界。

#### Q02 · 巩固

> [!question] 检查 2/6
> 发送 `PING` 第一次只返回 `2`，之后 `EINTR` 和 `EAGAIN`，下一次应从哪里继续？

> [!tip]- 回答后核对
> 已接纳 `PI`，`offset` 为 `2`；`EINTR` 和 `EAGAIN` 的失败调用不推进该偏移。后续仅发送 `message + 2` 开始的 `NG`。`EINTR` 可按策略重试，`EAGAIN` 应等可写；从头重发会重复 `PI`，按请求长度推进会丢字节。脚本中的 `continue` 不是生产忙等实现。

- [ ] 能独立回答，并说明适用边界。

#### Q03 · 新学

> [!question] 检查 3/6
> 非阻塞 `connect` 报 `EINPROGRESS` 后，可写就能算连接成功吗？

> [!tip]- 回答后核对
> 不能。`EINPROGRESS` 表示连接仍在进行，应等待可写再 `getsockopt(SOL_SOCKET, SO_ERROR)` 检查，`SO_ERROR=0` 才表示成功，否则按错误处理并通常关闭重建。可写通知本身可能对应连接失败结果，不能直接发业务数据。

- [ ] 能独立回答，并说明适用边界。

#### Q04 · 新学

> [!question] 检查 4/6
> TCP `recv` 返回正数、`0`、`-1` 分别如何处理？

> [!tip]- 回答后核对
> 请求长度大于零时，正数是本次有效字节数，只把这些字节喂给解析器；`0` 是有序 EOF，必须检查应用层是否残留半帧；`-1` 才读取并保存 `errno`，区分 `EINTR`、`EAGAIN/EWOULDBLOCK`、`ECONNRESET` 等。零长度请求不能据其结果判断 EOF，UDP 的零长度数据报也不属于这里的 TCP 结论。

- [ ] 能独立回答，并说明适用边界。

#### Q05 · 复习

> [!question] 检查 5/6
> 为什么收到 EOF 仍可能是应用协议错误？单帧收完等 EOF 的模型为何不适合直接用于长连接？

> [!tip]- 回答后核对
> EOF 只描述字节流结束，若两字节头声明 `4` 而只收到 `P`，响应仍截断。脚本示例为了突出传输状态，限制只收一帧并等 EOF 再检验；真实长连接应增量交付完整帧（参见 [[NET-07_TCP短写sendall分帧与pack754序列化]]），不能等每条消息后断开，更不能把 EOF 当万能分隔符。

- [ ] 能独立回答，并说明适用边界。

#### Q06 · 新学

> [!question] 检查 6/6
> `shutdown(SHUT_WR)`、`close`、`send` 成功三件事分别能保证什么？

> [!tip]- 回答后核对
> `SHUT_WR` 禁止后续发送但仍可接收，适合发完请求再等响应；`close` 释放本进程的一份描述符引用，存在 `dup` 时还可能有其他引用；`send` 正数只说明本地接纳相应字节，不保证对端业务已完成。最终 `close` 应由唯一拥有者负责，`EPIPE/SIGPIPE` 与 `reset` 仍需明确处理。

- [ ] 能独立回答，并说明适用边界。

### 动手改写练习（EX）

> [!question] 改写任务
> 在上面内嵌的脚本模型中，把 `PING` 的发送脚本改为 `1`、`1`、`2` 字节三次进展并夹入 `EINTR` `EAGAIN`，验证无重复无遗漏；新增“完整两字节头 `\0\4` 但缺全部正文”的 EOF 拒绝案例，保留半关闭后读响应 `PONG`。

> [!hint]- 卡住时先看提示
> 思路：把模拟发送序列改成 `1`、`1`、`2` 字节并插入 `interrupted` `would_block`，确认只有成功进展才推进已发送偏移；对“头完整但正文 0 字节就 EOF”单独加一条抛错断言。

> [!tip]- 参考方法与验收
> `send_steps` 改为 `progress` 配额 `1`、`interrupted`、`progress` 配额 `1`、`would_block`、`progress` 配额 `2`，检查 `send_script` 返回恰为 `"PING"`。新增 `receive_script({{Kind::progress, std::string("\0\4", 2), 0}, {Kind::eof, "", 0}})` 并要求抛 `std::runtime_error`；它声明 `4` 字节但没有正文，不能返回空成功。原 `write_half_closed` 与 `PONG` 检查保持。脚本有限，`EAGAIN` 只消费一个预设步骤；接真实 socket 时必须保存偏移并等待事件，而不是立即循环重试。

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

### 1. [易混辨析] `close()` 和 `shutdown()` 关闭 TCP 连接有什么本质区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`close()` 会把套接字描述符的内核引用计数减 1，只有归零时才真正发起四次挥手并同时关闭读写；`shutdown(fd, how)` 无视引用计数，直接按 `SHUT_RD` `SHUT_WR` `SHUT_RDWR` 关闭指定方向并触发 `FIN`（关闭写方向时）。
> - **原理解释**：`close()` 在 Linux 下位于 `<unistd.h>`（Windows 为 `closesocket`），`shutdown()` 在 `<sys/socket.h>`。在多进程 `fork()` 共享同一个套接字时，父进程调用 `close()` 只是自己放手，连接不会断开；而如果调用 `shutdown(fd, SHUT_WR)`，则会立刻向对端发出 `FIN`，且自己仍然可以继续 `recv()` 读取对方发回的剩余响应（即半关闭 Half-Close）。
> - **常见误区**：调用 `shutdown(fd, SHUT_RDWR)` 后就不再调用 `close(fd)`；注意 `shutdown()` **不会释放文件描述符本身**，漏调 `close()` 会造成 fd 泄漏。

### 2. [基础必答] TCP 中 `recv()` 的返回值 `>0` `0` `-1` 分别代表什么意思？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`>0` 表示本次实际读到的字节数；`0` 表示对端已经正常关闭了写方向（发来了 `FIN`，即 EOF）；`-1` 表示出错或非阻塞下暂时无数据。
> - **原理解释**：返回 `-1` 时必须检查 `errno`（Windows 下为 `WSAGetLastError()`）：若为 `EINTR` 表示被信号打断，可安全重试；若为 `EAGAIN` 或 `EWOULDBLOCK` 表示非阻塞套接字当前接收缓冲区为空，应回到事件循环等待下次可读事件；其他错误（如 `ECONNRESET`）则说明连接异常断开需要清理。
> - **常见误区**：把 `recv()` 返回 `0` 当成“暂时没数据，再循环读一次”，导致程序陷入 100% CPU 死循环。

### 3. [基础必答] 为什么 `send(fd, buf, len, 0)` 返回的字节数可能小于 `len`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：这叫**短写（Partial Write）**：内核发送缓冲区剩余空间不够一次装下全部 `len` 字节，或者写入过程中被信号打断，此时 `send()` 会先拷入能放下的部分并返回实际写入字节数。
> - **原理解释**：阻塞套接字下短写同样可能发生（例如对端窗口小、信号中断）；非阻塞套接字下更是常态。因此发送完整消息必须循环推进指针偏移量与剩余长度，或在事件驱动框架中把未发完的尾数据放进该连接的用户态发送缓冲区，监听可写事件续写。
> - **常见误区**：只判断 `if (send(...) < 0)` 就认为整条报文已经全部发出去了，高并发下偶发数据残缺导致协议错位。

### 4. [基础必答] 什么是 TCP 的“全双工”和“半关闭（Half-Close）”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：全双工是指连接的两端可以**同时**独立地发送和接收数据；半关闭是指其中一端关闭了自己的发送方向（发了 `FIN`），不再发数据，但仍能正常接收另一端发来的数据。
> - **原理解释**：正因为 TCP 两个方向彼此独立，四次挥手中服务端收到客户端的 `FIN` 并回 `ACK` 后，服务端还可以继续发送未完的数据，等发完再发自己的 `FIN`。典型场景如客户端上传完请求文件后调用 `shutdown(fd, SHUT_WR)` 通知服务端“EOF 已到”，随后继续 `recv()` 等待服务端返回校验结果。
> - **常见误区**：以为只要收到对方的 `FIN` 就意味着这条连接再也不能 `send()` 数据了；实际只是不能再从对方那里读到新数据而已。

### 5. [机制追问] Linux 下向已经收到 `RST` 或对端已关闭的 TCP 套接字继续 `send()` 会发生什么？怎么防范进程被直接杀掉？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：内核会向进程发送 `SIGPIPE` 信号，其默认动作是**直接终止整个进程**；防范方式是在 `send()` 中传入 `MSG_NOSIGNAL` 标志，或在进程启动时忽略 `SIGPIPE`（`signal(SIGPIPE, SIG_IGN)`）。
> - **原理解释**：通常第一次向已 `close()` 的对端发数据可能触发对端回复 `RST`，第二次再 `send()` 时内核就会触发 `SIGPIPE`。开启 `MSG_NOSIGNAL`（Linux）或忽略 `SIGPIPE` 后，`send()` 会改为正常返回 `-1` 并置 `errno = EPIPE`，应用程序只需像普通连接错误一样关闭该 `conn_fd` 即可，避免服务端整体崩溃。
> - **常见误区**：在单次本机测试里没遇到过就忽略 `SIGPIPE`，一上线遇到客户端弱网秒退就导致整个后端进程莫名消失。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-03_Socket全链路调用与SO_REUSEADDR复用]]
- **下一课**：[[NET-05_非阻塞IO_select与多人广播聊天室]]
- **进度打勾**：[[00_学习总控台(MOC)#06. 计算机网络与《Beej 网络编程指南》（11 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

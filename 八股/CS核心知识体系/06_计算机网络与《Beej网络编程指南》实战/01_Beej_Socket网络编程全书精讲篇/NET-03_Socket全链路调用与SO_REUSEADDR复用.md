---
id: NET-03
title: "NET-03：Socket 全链路调用与 SO_REUSEADDR 复用"
aliases:
  - NET-03
  - socket_bind_listen_accept
  - SO_REUSEADDR与SO_REUSEPORT
module: "06_计算机网络与《Beej网络编程指南》实战"
source_books:
  - "《Beej's Guide to Network Programming》Ch.5.2–Ch.5.6 & Ch.6.1"
  - "《Computer Networking: A Top-Down Approach》Ch.2.7"
prerequisites:
  - "[[NET-02_IPv4_IPv6双栈addrinfo与showip实战]]"
status: todo
estimated_minutes: 50
tags:
  - network
  - socket
  - listen
  - reuseaddr
  - beej
---

# NET-03：NET-03：Socket 全链路调用与 SO_REUSEADDR 复用

> [!abstract] 🧭 本课定位
> 学完本课，你将打通 TCP 服务端 `socket → setsockopt → bind → listen → accept` 全链路，理解三次握手的内核双队列流转，并彻底解决服务重启 `Address already in use` 故障。
> - **跨课关联**：[[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]] · [[CSAPP-08_异常控制流中断进程与Linux信号安全]]
> - **上一课**：[[NET-02_IPv4_IPv6双栈addrinfo与showip实战]] ｜ **下一课**：[[NET-04_TCP可靠收发与UDP_talker_listener实战]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 不用这套五步曲会遇到什么具体问题？

初学者第一次写 TCP 服务端时，往往会撞上两堵难以理解的南墙：
1. **服务刚关掉重启，立刻报错 `bind: Address already in use`**：明明进程已经退出了，为什么端口还被霸占 60 秒不让重新启动？
2. **以为 `accept()` 负责执行三次握手**：如果把 `accept()` 注释掉再让客户端连上来，用 `ss` 命令居然发现连接已经是 `ESTABLISHED` 状态了！

### 1.2 核心设计直觉：把“迎宾员”和“包厢服务员”彻底拆开

操作系统内核之所以把服务端拆成 `socket → bind → listen → accept` 多步，核心是为了**解耦连接建立与业务读写**：
- **监听套接字 `lfd`（站在大门口的迎宾员）**：只绑定本地二元组 `(本地 IP, 本地 Port)`，专门负责接纳新客人的握手请求，绝不读写任何业务数据。
- **已连接套接字 `cfd`（一对一的包厢服务员）**：内核在后台自动完成三次握手后，把客人放进“全连接等候区”；每次调用 `accept(lfd)`，只是从等候区领出一位客人并分配全新的 `cfd`，绑定完整的四元组 `(本地 IP, 本地 Port, 客户端 IP, 客户端 Port)`。

> [!summary] ⚡ 核心结论
> 1. **服务端启动五步曲**：`socket()` 创建描述符 $\rightarrow$ `setsockopt(SO_REUSEADDR)` 开启端口复用 $\rightarrow$ `bind()` 绑定端口 $\rightarrow$ `listen()` 开启内核双队列 $\rightarrow$ 循环 `accept()` 摘取已建链连接。
> 2. **监听与通信严格分离**：一个服务端进程通常只有 1 个 `lfd`，但每接入一个客户端就会通过 `accept()` 诞生 1 个全新的 `cfd`。
> 3. **`SO_REUSEADDR` 是所有 TCP 服务端的标配**：必须在 `bind()` 之前调用，允许新进程直接复用旧连接遗留的 `TIME_WAIT` 端口，实现服务秒级重启。
> 4. **三次握手由内核异步完成**：`listen(lfd, backlog)` 在内核创建半连接队列（SYN Queue）与全连接队列（Accept Queue），`accept()` 只是从全连接队列出队（Pop）。

---

## 二、核心原理分步讲透

### 2.1 客户端与服务端 Socket 全链路时序图

```mermaid
sequenceDiagram
    participant S as "Server (服务端进程)"
    participant K as "Linux Kernel (内核协议栈)"
    participant C as "Client (客户端进程)"

    S->>K: "1. socket() -> 返回监听描述符 lfd=3"
    S->>K: "2. setsockopt(lfd, SO_REUSEADDR, 1)"
    S->>K: "3. bind(lfd, 0.0.0.0:8080)"
    S->>K: "4. listen(lfd, backlog=SOMAXCONN)"
    S->>K: "5. accept(lfd) [若全连接队列为空则阻塞休眠]"

    C->>K: "6. socket() -> cfd=3"
    C->>K: "7. connect(cfd, server:8080) [隐式分配临时端口并发出 SYN]"
    K-->>K: "SYN 入半连接队列 -> 回 SYN+ACK -> 收 ACK -> 移入全连接队列"
    K-->>C: "connect() 返回 0 (客户端建链完成)"
    K-->>S: "唤醒 accept()，摘取队首节点并返回全新 cfd=4"
```

### 2.2 五大系统调用在内核里分别干了什么？

我们按调用顺序，逐一把每个 API 的内核动作、参数含义与失败原因拆清楚：

#### 第 1 步：`socket(domain, type, protocol)` —— 申请空的内核套接字对象
- **它干了什么**：在内核分配一个 `struct socket` 和 `struct sock` 控制块，并在当前进程的文件描述符表中找一个最小可用整数（通常是 `3`，因为 `0/1/2` 被标准输入 输出 错误占了）返回。
- **此时的状态**：它只是一个“空壳”，既没有绑定本地 IP 和端口，也没有连接任何远端机器。

#### 第 2 步：`setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes))` —— 解除 `TIME_WAIT` 紧箍咒
- **为什么会报 `Address already in use`**：当服务端主动关闭连接（比如按 `Ctrl+C` 重启服务）时，主动发 `FIN` 的一方必须进入长达 `2MSL`（Linux 下固定 60 秒）的 `TIME_WAIT` 状态，以防网络中滞留的旧报文串入新连接。
- **不开 `SO_REUSEADDR` 的后果**：默认情况下，只要本机 `8080` 端口上还挂着哪怕一条处于 `TIME_WAIT` 的旧连接控制块，内核就会拒绝新的 `bind(8080)`，导致线上服务崩溃后整整 1 分钟无法拉起！
- **为什么必须在 `bind()` 之前调用**：端口冲突仲裁发生在 `bind()` 执行的那一瞬间，事后设置完全无效。

#### 第 3 步：`bind(lfd, addr, addrlen)` —— 登记本地二元组 `(IP, Port)`
- **它干了什么**：向内核全局端口哈希表（`bhash`）申请占用指定的本地 IP 和端口。
- **为什么客户端 `connect()` 前不需要 `bind()`**：客户端不关心自己用哪个本地端口发包。调用 `connect()` 时，内核会自动查路由表确定本机出站网卡 IP，并从临时端口池（`net.ipv4.ip_local_port_range`，通常为 `32768~60999`）挑一个空闲端口完成隐式绑定。

#### 第 4 步：`listen(lfd, backlog)` —— 启动内核半连接与全连接双队列

```mermaid
flowchart TD
    SYN["网卡收到客户端 SYN"] --> SQ["半连接队列 (SYN Queue)\n状态: SYN_RECV\n上限受 tcp_max_syn_backlog 控制"]
    SQ -->|"收到客户端第 3 次 ACK"| AQ["全连接队列 (Accept Queue)\n状态: ESTABLISHED\n上限: min(backlog, somaxconn)"]
    AQ -->|"应用层调用 accept(lfd)"| FD["分配全新已连接描述符 cfd\n交给业务线程读写"]
```

- **它干了什么**：把 `lfd` 的状态从 `CLOSED` 切换为 `LISTEN`，并在内核中为该套接字开辟两个队列：
  1. **半连接队列（SYN Queue）**：收到客户端第 1 次握手 `SYN` 后，内核创建轻量级 `request_sock`（状态为 `SYN_RECV`）放入该队列，并回发 `SYN+ACK`。
  2. **全连接队列（Accept Queue）**：收到客户端第 3 次握手 `ACK` 后，内核将其升级为完整的 `struct sock`（状态已是 `ESTABLISHED`），从半连接队列移入全连接队列。
- **`backlog` 参数的真实含义**：自 Linux 2.2 起，`backlog` 指定的是**全连接队列的最大长度**，实际生效上限为 `min(backlog, net.core.somaxconn)`（Linux 5.4+ 默认 `somaxconn = 4096`）。

#### 第 5 步：`accept(lfd, (sockaddr*)&peer, &peer_len)` —— 从全连接队列摘取熟果子
- **它干了什么**：检查 `lfd` 的全连接队列。若队列非空，摘下队首的 `struct sock`，在进程描述符表中分配一个**全新的 `cfd`（如 `4`）**挂载上去，同时把对端客户端的 IP 和端口写入 `peer` 结构体。
- **关键参数 `peer_len`（值-结果参数）**：调用前必须初始化为 `sizeof(peer)` 告诉内核缓冲区有多大；返回时内核会把它改写为实际写入的地址字节数。**在循环 `accept()` 中，每次调用前都必须重置 `peer_len = sizeof(peer)`**！

### 2.3 核心对比：`SO_REUSEADDR` vs `SO_REUSEPORT`

很多同学在面试时会把这两个名字很像的选项搞混，我们用一张表彻底分清：

| 对比维度 | `SO_REUSEADDR` | `SO_REUSEPORT` (Linux 3.9+) |
| :--- | :--- | :--- |
| **解决的核心痛点** | 允许新进程复用处于 **`TIME_WAIT`** 状态的旧端口 | 允许**多个活跃进程 线程**同时 `bind` 并 `listen` 同一个 `IP:Port` |
| **能否同时跑两个活跃服务** | **不能**（只要已有 `LISTEN` 套接字，第二个进程 `bind` 仍报错） | **可以**（前提是所有进程的 Effective UID 相同，防恶意进程劫持） |
| **内核态负载均衡** | 无（单 `lfd` 由多进程共享时易产生锁竞争） | 内核按四元组哈希，把新连接**均匀分发**到不同进程的独立全连接队列 |
| **工程适用场景** | **所有 TCP 服务端 100% 必加** | Nginx Envoy 多 Worker 架构消除 `accept` 锁竞争与惊群 |

> [!note]- 🔎 进阶拓展：全连接队列溢出行为与内核 `bhash` 冲突仲裁
> - **全连接队列满了会发生什么？**
>   - 当高并发瞬间涌入、应用层 `accept()` 消费太慢导致全连接队列满（`Recv-Q > Send-Q`）时，行为取决于内核参数 `net.ipv4.tcp_abort_on_overflow`：
>   - **默认值为 `0`（静默丢弃）**：内核直接假装没收到客户端的第 3 次握手 `ACK`，客户端以为连接已建立并开始发数据，服务端因为停留在 `SYN_RECV` 会定时重发 `SYN+ACK`，直到客户端超时或队列腾出空位。可通过 `netstat -s | grep -i "listen"` 观察溢出计数。
>   - **设为 `1`（主动复位）**：内核直接向客户端回发 `RST` 报文，客户端立刻收到 `Connection reset by peer` 错误。
> - **`bind()` 内部是如何判断冲突的？**
>   - 内核在 `inet_csk_get_port()` 中遍历端口哈希桶 `bhash`：若桶内存在处于 `TCP_LISTEN` 的活跃套接字，即使开了 `SO_REUSEADDR` 也会返回 `-EADDRINUSE`；只有当桶内冲突项全都是 `TCP_TIME_WAIT` 等非监听状态时，`SO_REUSEADDR` 才会放行。

---

## 本章用到的头文件、API 与命令参数逐项拆解

> [!note] 本节只讲本章实际出现的头文件、POSIX Socket API、错误码与 Linux 诊断命令；Windows Winsock2 下关闭套接字用 `closesocket()`，错误码用 `WSAGetLastError()`。通用参考见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `socket`（创建内核套接字）
```cpp
#include <sys/socket.h> // POSIX
int fd = socket(p->ai_family, p->ai_socktype, p->ai_protocol);
```
返回最小可用非负 fd，失败返回 `-1` 并置 `errno`。遍历 `getaddrinfo` 链表时，若后续 `bind()` 失败必须 `close(fd)` 再 `continue`，否则泄漏 fd。

### `setsockopt`（设置 `SO_REUSEADDR`）
```cpp
#include <sys/socket.h> // POSIX
int yes = 1;
setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
```
成功返回 `0`，失败返回 `-1` 置 `errno`。**必须在 `bind()` 之前调用**；只允许复用 `TIME_WAIT` 端口，绝不绕过活跃 `LISTEN` 端口（仍报 `EADDRINUSE`）。

### `bind` 与 `listen`
`bind(fd, p->ai_addr, p->ai_addrlen)`（`<sys/socket.h>`）绑定本地 IP 与端口，成功 `0`、失败 `-1`（端口被占常见 `EADDRINUSE`），直接传入 `addrinfo` 字段以兼容 IPv4 与 IPv6。`listen(fd, SOMAXCONN)` 把主动套接字转为被动监听套接字，`backlog` 限制**全连接队列**上限（实际取 `min(backlog, net.core.somaxconn)`，Linux 5.4+ 默认 `4096`）。

### `accept`（摘取已完成三次握手的连接）
```cpp
sockaddr_storage peer{};
socklen_t peer_len = sizeof(peer); // 每次循环前必须重置
int cfd = accept(lfd, reinterpret_cast<sockaddr*>(&peer), &peer_len);
```
返回**全新的已连接 `cfd`**，失败返回 `-1` 置 `errno`（被信号打断为 `EINTR`，应重试而非退出）。`addrlen` 是值-结果参数。

### `send`（向已连接 TCP 套接字写数据）
`send(cfd, buf, len, MSG_NOSIGNAL)`（`<sys/socket.h>`）返回本次内核接纳的字节数（可能 `< len`），失败返回 `-1`。Linux 下 `MSG_NOSIGNAL` 防止对端关闭触发 `SIGPIPE`，改为返回 `-1` + `EPIPE`；macOS 用 `SO_NOSIGPIPE`，Windows 无 `SIGPIPE`。

### `close` 与错误码工具
`close(fd)`（`<unistd.h>`，POSIX）递减内核文件表项引用计数，归零后发起 TCP 四次挥手；Windows 必须用 `closesocket()`（`<winsock2.h>`）。`<cerrno>` 提供线程局部 `errno`、`EINTR`、`EADDRINUSE`，仅在系统调用返回 `-1` 后读取并立即保存。`perror(msg)`（`<cstdio>`）按 `errno` 向 `stderr` 打印描述，不要用来解释 `getaddrinfo` 的 `EAI_*`。本章同时复用 [[NET-02_IPv4_IPv6双栈addrinfo与showip实战]] 中的 `getaddrinfo` `freeaddrinfo` `gai_strerror` `std::unique_ptr` `std::string_view` 以及 `inet_ntop` `ntohs`。

### `std::string` `std::to_string` `std::string_view`
来自 `<string>` `<string_view>`（C++11 C++17），用于拼装字符串、整数转十进制串及零拷贝常量视图（`.data()` `.size()`）。

### 源码写入、后台运行与监听诊断命令
```bash
mkdir -p ~/cs-lab/net-03 && cd ~/cs-lab/net-03
cat <<'EOF' > net03_server.cpp
# ...
EOF
g++ -std=c++20 -O2 -Wall -Wextra net03_server.cpp -o srv
./srv &
ss -lnt sport = :8080
nc 127.0.0.1 8080
```
- `cat <<'EOF' > net03_server.cpp`：Here-Document 原样写入，`'EOF'` 单引号禁止 Shell 展开 `$`、反引号和反斜杠。
- `./srv &`：末尾 `&` 让进程在后台运行并返回 `[作业号] PID`，可用 `fg` 拉回或 `kill <PID>` 结束。
- `ss -lnt sport = :8080`：`-l` 仅 `LISTEN`，`-n` 不反解，`-t` 仅 TCP；监听态下 `Send-Q` 是全连接队列上限，`Recv-Q` 是当前待 `accept` 连接数。
- `nc 127.0.0.1 8080`：Netcat 连本机 `8080` 打印收到的数据；无 `nc` 时可用 `curl --http0.9 127.0.0.1:8080`。查看监听溢出计数可用 `netstat -s | grep -i "listen"`（`-s` 按协议统计，`grep -i` 忽略大小写）。

---

## 三、动手实践：分步拆解与可运行实验

本实验我们将构建一个支持 IPv4/IPv6 双栈自动适配的现代 C++20 TCP 服务端。为了让你彻底看懂每一处工业级防御细节，我们先**按功能拆成 3 个核心代码片段逐一讲透**，最后再拼装成完整程序并分步执行验证。

### 3.1 核心模块拆解（先懂每一块为什么这么写）

#### 模块 A：将通用的 `sockaddr_storage` 安全格式化为 `"IP:Port"`

```cpp
// 为什么用 sockaddr_storage？因为它有 128 字节且严格对齐，既能装下 IPv4(16B) 也能装下 IPv6(28B)
std::string format_peer(const sockaddr_storage& ss) {
    char buf[INET6_ADDRSTRLEN]{}; // INET6_ADDRSTRLEN 为 46 字节，足够容纳最长 IPv6 字符串
    uint16_t port = 0;
    if (ss.ss_family == AF_INET) {
        auto* s = reinterpret_cast<const sockaddr_in*>(&ss);
        inet_ntop(AF_INET, &s->sin_addr, buf, sizeof(buf));
        port = ntohs(s->sin_port); // 网络大端序 -> 主机字节序
    } else if (ss.ss_family == AF_INET6) {
        auto* s = reinterpret_cast<const sockaddr_in6*>(&ss);
        inet_ntop(AF_INET6, &s->sin6_addr, buf, sizeof(buf));
        port = ntohs(s->sin6_port);
    }
    return std::string(buf) + ":" + std::to_string(port);
}
```
- **为什么这么写**：`accept()` 接进来的可能是 IPv4 也可能是 IPv6 客户端。用 `sockaddr_storage` 先接住，再根据 `ss_family` 分支强转并用 `ntohs()` 转回主机字节序，彻底告别固定写死 `sockaddr_in` 的老旧写法。

#### 模块 B：遍历 `getaddrinfo` 链表完成 `socket → setsockopt → bind`

```cpp
    int lfd = -1;
    for (addrinfo* p = res.get(); p != nullptr; p = p->ai_next) {
        lfd = socket(p->ai_family, p->ai_socktype, p->ai_protocol);
        if (lfd == -1) continue; // 当前协议族不可用（例如宿主机禁用了 IPv6），尝试链表下一个节点

        // 铁律：必须在 bind() 之前开启 SO_REUSEADDR，否则重启遇 TIME_WAIT 必然失败
        int yes = 1;
        if (setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes)) == -1) {
            close(lfd);
            lfd = -1;
            continue;
        }
        if (bind(lfd, p->ai_addr, p->ai_addrlen) == 0) {
            break; // 绑定成功！保留当前 lfd 并跳出循环
        }
        // 若当前节点 bind 失败，必须先 close(lfd) 再试下一个，否则会泄漏文件描述符！
        close(lfd);
        lfd = -1;
    }
```
- **不这么写会怎样**：很多教材在 `bind()` 失败后直接 `continue` 忘了 `close(lfd)`，导致每失败一次就白白泄漏一个内核 fd；或者把 `setsockopt` 写在了 `bind()` 后面，导致端口复用完全失效。

#### 模块 C：防御信号中断（`EINTR`）与值-结果参数重置的 `accept()`

```cpp
    sockaddr_storage peer{};
    socklen_t peer_len = sizeof(peer);
    int cfd = -1;
    do {
        peer_len = sizeof(peer); // 每次调用前必须重置长度，否则可能被上一轮残留值截断！
        cfd = accept(lfd, reinterpret_cast<sockaddr*>(&peer), &peer_len);
    } while (cfd == -1 && errno == EINTR); // 若阻塞期间收到信号被中断，自动重试而非崩溃退出
```
- **为什么这么写**：在 Linux 中，慢速系统调用（如阻塞中的 `accept`）随时可能被信号（如子进程退出 `SIGCHLD` 或性能采样信号）打断并返回 `-1` 且 `errno = EINTR`。这**不是错误**，必须用 `do-while` 原地重试。

---

### 3.2 分步动手实验（每步一条命令，逐项看懂参数与输出）

#### 步骤 1：创建独立实验目录并进入

- **这一步干什么**：在你的家目录下创建一个干净的实验沙箱目录 `~/cs-lab/net-03`，避免污染现有工程。
- **执行命令**：
```bash
mkdir -p ~/cs-lab/net-03 && cd ~/cs-lab/net-03
```
- **参数与符号逐个解释**：
  - `mkdir -p`：递归创建目录；如果父目录 `~/cs-lab` 不存在会自动一并创建，如果已存在也不会报错。
  - `&&`：逻辑与连接符，只有前一条命令成功（返回码为 `0`）时，才会继续执行后面的 `cd` 切换目录。
- **预期输出**：无报错输出，当前终端提示符路径变为 `~/cs-lab/net-03`。

#### 步骤 2：写入完整可运行源码 `net03_server.cpp`

- **这一步干什么**：将上面三个模块拼装成完整的单文件程序写入 `net03_server.cpp`。为了方便我们在下一个步骤用 `ss` 命令从容观察内核监听队列，代码在接入 1 个客户端后会自动发送问候语并优雅退出。
- **执行命令**：
```bash
cat <<'EOF' > net03_server.cpp
#include <arpa/inet.h>   // inet_ntop, ntohs
#include <cerrno>        // errno, EINTR
#include <cstring>
#include <iostream>
#include <memory>        // std::unique_ptr
#include <netdb.h>       // getaddrinfo, freeaddrinfo
#include <string_view>
#include <sys/socket.h>  // socket, setsockopt, bind, listen, accept, send
#include <unistd.h>      // close

std::string format_peer(const sockaddr_storage& ss) {
    char buf[INET6_ADDRSTRLEN]{};
    uint16_t port = 0;
    if (ss.ss_family == AF_INET) {
        auto* s = reinterpret_cast<const sockaddr_in*>(&ss);
        inet_ntop(AF_INET, &s->sin_addr, buf, sizeof(buf));
        port = ntohs(s->sin_port);
    } else if (ss.ss_family == AF_INET6) {
        auto* s = reinterpret_cast<const sockaddr_in6*>(&ss);
        inet_ntop(AF_INET6, &s->sin6_addr, buf, sizeof(buf));
        port = ntohs(s->sin6_port);
    }
    return std::string(buf) + ":" + std::to_string(port);
}

int main() {
    // 1. 准备被动监听地址条件：node 传 nullptr + AI_PASSIVE 表示绑定 0.0.0.0 / ::
    addrinfo hints{};
    hints.ai_family   = AF_UNSPEC;   // 允许 IPv4 或 IPv6
    hints.ai_socktype = SOCK_STREAM; // TCP 流式套接字
    hints.ai_flags    = AI_PASSIVE;  // 被动监听通配地址

    addrinfo* raw = nullptr;
    if (int rc = getaddrinfo(nullptr, "8080", &hints, &raw); rc != 0) {
        std::cerr << "getaddrinfo: " << gai_strerror(rc) << "\n";
        return 1;
    }
    std::unique_ptr<addrinfo, decltype(&freeaddrinfo)> res(raw, freeaddrinfo);

    // 2. 遍历候选地址链表完成 socket -> setsockopt(SO_REUSEADDR) -> bind
    int lfd = -1;
    for (addrinfo* p = res.get(); p != nullptr; p = p->ai_next) {
        lfd = socket(p->ai_family, p->ai_socktype, p->ai_protocol);
        if (lfd == -1) continue;

        int yes = 1;
        if (setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes)) == -1) {
            perror("setsockopt(SO_REUSEADDR)");
            close(lfd);
            lfd = -1;
            continue;
        }
        if (bind(lfd, p->ai_addr, p->ai_addrlen) == 0) {
            break;
        }
        close(lfd);
        lfd = -1;
    }

    // 3. 开启被动监听：使用 SOMAXCONN (4096) 作为全连接队列上限
    if (lfd == -1 || listen(lfd, SOMAXCONN) == -1) {
        perror("listen failed");
        if (lfd != -1) close(lfd);
        return 1;
    }
    std::cout << "[Server] Listening on port 8080 (lfd=" << lfd << ")...\n";

    // 4. 阻塞等待并从全连接队列摘取 1 条已建链连接
    sockaddr_storage peer{};
    socklen_t peer_len = sizeof(peer);
    int cfd = -1;
    do {
        peer_len = sizeof(peer);
        cfd = accept(lfd, reinterpret_cast<sockaddr*>(&peer), &peer_len);
    } while (cfd == -1 && errno == EINTR);

    if (cfd != -1) {
        std::cout << "[Server] Accepted " << format_peer(peer) << " on cfd=" << cfd << "\n";
        constexpr std::string_view msg = "Hello from Beej C++20 Server!\n";
        send(cfd, msg.data(), msg.size(), MSG_NOSIGNAL);
        close(cfd); // 关闭已连接套接字（触发四次挥手 FIN）
    }

    close(lfd); // 关闭监听套接字
    return 0;
}
EOF
```
- **参数与符号逐个解释**：
  - `cat <<'EOF' > net03_server.cpp`：Here-Document 语法，将直到单独一行 `EOF` 为止的所有文本原样写入 `net03_server.cpp`；给 `'EOF'` 加单引号是为了禁止 Shell 解析代码里的 `$` 或反斜杠转义。

#### 步骤 3：使用 `g++` 开启严格警告编译源码

- **这一步干什么**：将 `net03_server.cpp` 编译为可执行文件 `srv`。
- **执行命令**：
```bash
g++ -std=c++20 -O2 -Wall -Wextra net03_server.cpp -o srv
```
- **参数与符号逐个解释**：
  - `-std=c++20`：启用 C++20 标准（支持 `std::string_view` 等现代特性）。
  - `-O2`：开启二级编译优化，贴近生产构建。
  - `-Wall -Wextra`：开启全部常用警告与额外严格警告，帮我们揪出未初始化变量或类型不匹配隐患。
  - `-o srv`：指定生成的二进制可执行文件名为 `srv`。
- **预期输出**：零警告、零报错静默返回，当前目录下多出可执行文件 `srv`。

#### 步骤 4：后台启动服务端 `srv`

- **这一步干什么**：把服务端放到当前终端后台运行，让它阻塞在 `accept()` 上等待我们观察。
- **执行命令**：
```bash
./srv &
```
- **参数与符号逐个解释**：
  - `&`（末尾单个与号）：让程序作为后台作业（Background Job）运行，立刻把终端输入控制权交还给你。
- **预期输出**：
```text
[1] 28451
[Server] Listening on port 8080 (lfd=3)...
```
- **输出关键字段怎么看**：
  - `[1] 28451`：`[1]` 是当前 Shell 的后台作业编号，`28451` 是操作系统分配的进程 PID。
  - `lfd=3`：证明 `0(stdin)`、`1(stdout)`、`2(stderr)` 之后，第一个申请到的监听套接字描述符果然是 `3`！（如果提示符被日志盖住，按一下回车即可恢复提示符）。

#### 步骤 5：用 `ss -lnt` 透视内核全连接队列水位

- **这一步干什么**：趁客户端还没连上来，用 Linux 现代套接字诊断工具 `ss` 查看 `8080` 端口的内核队列配置。
- **执行命令**：
```bash
ss -lnt sport = :8080
```
- **参数与符号逐个解释**：
  - `-l`（Listening）：只显示处于 `LISTEN` 监听状态的套接字。
  - `-n`（Numeric）：直接显示数字端口号 `8080`，不去做缓慢的 `/etc/services` 域名 服务名反查。
  - `-t`（TCP）：只过滤 TCP 协议套接字。
  - `sport = :8080`：内核态过滤器，只筛选源端口（Local Port）等于 `8080` 的行。
- **预期输出**：
```text
State    Recv-Q   Send-Q   Local Address:Port   Peer Address:Port
LISTEN   0        4096                 *:8080              *:*
```
- **输出关键字段怎么看（面试高频考点！）**：
  - 对于 `LISTEN` 状态的套接字，`Recv-Q` 和 `Send-Q` 的含义与普通已连接套接字完全不同：
  - **`Send-Q = 4096`**：代表该监听套接字的**全连接队列最大容量上限**（正对应我们在代码里传入的 `SOMAXCONN`）。
  - **`Recv-Q = 0`**：代表当前**已经完成三次握手、正在全连接队列里排队等待 `accept()` 摘取的连接数**。

#### 步骤 6：发起客户端连接，观察 `cfd` 分配与数据收发

- **这一步干什么**：用 `nc`（Netcat）作为客户端连接本机 `8080` 端口，触发三次握手并唤醒服务端的 `accept()`。
- **执行命令**：
```bash
nc 127.0.0.1 8080
```
- **参数与符号逐个解释**：
  - `nc`：Netcat 网络瑞士军刀工具（若精简版镜像未安装 `nc`，可改用 `curl --http0.9 127.0.0.1:8080` 替代）。
  - `127.0.0.1 8080`：向本机回环地址的 `8080` 端口发起 TCP `connect()`。
- **预期输出**：
```text
[Server] Accepted 127.0.0.1:54312 on cfd=4
Hello from Beej C++20 Server!
[1]+  Done                    ./srv
```
- **输出关键字段怎么看**：
  - `127.0.0.1:54312`：其中的 `54312` 就是内核在客户端调用 `connect()` 时自动分配的**临时端口（Ephemeral Port）**。
  - `on cfd=4`：监听套接字 `lfd=3` 保持不动，`accept()` 为这位新客人分配了全新的已连接描述符 `cfd=4`！
  - `Hello from Beej C++20 Server!`：客户端通过 `cfd=4` 对应的连接成功收到服务端发来的字节流。

---

### 3.3 动手小改动实验（改一行代码，亲眼验证原理）

1. **实验 A（亲眼看到 `Send-Q` 随 `backlog` 变化）**：
   - 把代码中 `listen(lfd, SOMAXCONN)` 改成 `listen(lfd, 7)`，重新执行步骤 3、步骤 4 和步骤 5（`ss -lnt sport = :8080`）。
   - 你会立刻看到输出中的 `Send-Q` 从 `4096` 变成了 `7`！
2. **实验 B（亲眼复现 `bind: Address already in use` 故障）**：
   - 把代码中 `setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, ...)` 那段注释掉，重新编译并运行步骤 4 + 步骤 6。
   - 因为服务端主动先调用了 `close(cfd)`，服务端侧会留下一个持续 60 秒的 `TIME_WAIT` 连接（可用 `ss -ant sport = :8080` 查看到 `TIME-WAIT` 状态）。此时你立刻再次执行 `./srv`，就会当场撞上报错 `listen failed: Address already in use`！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：把 `setsockopt(SO_REUSEADDR)` 写在 `bind()` 后面，或 `accept()` 未防 `EINTR`

- **❌ 错误写法**：
```cpp
bind(lfd, p->ai_addr, p->ai_addrlen);
// 错1：bind() 都已经报 EADDRINUSE 失败了，事后再设 SO_REUSEADDR 完全马后炮！
setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

// 错2：未重置 peer_len，且一旦阻塞期间收到信号返回 EINTR 就误判为致命错误退出
int cfd = accept(lfd, reinterpret_cast<sockaddr*>(&peer), &peer_len);
if (cfd == -1) return 1;
```
- **✅ 正确写法**：
```cpp
// 对1：必须在 bind() 之前设置 SO_REUSEADDR
setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
bind(lfd, p->ai_addr, p->ai_addrlen);

// 对2：循环内每次重置值-结果参数 peer_len，并捕获 EINTR 自动重试
int cfd = -1;
do {
    peer_len = sizeof(peer);
    cfd = accept(lfd, reinterpret_cast<sockaddr*>(&peer), &peer_len);
} while (cfd == -1 && errno == EINTR);
```
- **详细原因说明**：
  1. 内核对端口是否冲突的检查发生在 `bind()` 系统调用内部，必须在 `bind()` 前把 `sk_reuse` 标志位置为 `1`。
  2. Linux 进程在运行中经常收到各类非致命信号（如 `SIGCHLD`、`SIGWINCH`、性能分析采样定时器），阻塞中的 `accept()` 被信号打断返回 `EINTR` 是完全正常的现象，绝不能当成服务器故障退出。

### 4.2 踩坑 2：坑位 2：多进程 `fork()` 模型中父进程忘记关闭 `cfd`，导致连接永不断开且耗尽 fd

- **❌ 错误写法**：
```cpp
int cfd = accept(lfd, nullptr, nullptr);
if (fork() == 0) {
    // 子进程服务完客户端后关闭 cfd
    handle_client(cfd);
    close(cfd);
    _exit(0);
}
// 错！父进程直接回到循环去 accept 下一个连接，忘了关自己手里的 cfd！
```
- **✅ 正确写法**：
```cpp
int cfd = accept(lfd, nullptr, nullptr);
if (fork() == 0) {
    close(lfd); // 子进程不需要监听新连接，立刻关掉继承来的 lfd
    handle_client(cfd);
    close(cfd);
    _exit(0);
}
close(cfd);     // 父进程必须立刻关掉自己的 cfd，把内核文件引用计数从 2 减回 1！
```
- **详细原因说明**：
  - `fork()` 会把父进程的文件描述符表复制一份给子进程，此时内核中 `cfd` 指向的 Socket 文件对象**引用计数变成了 `2`**。
  - `close(cfd)` 只是把内核引用计数减 `1`，**只有当引用计数归零时，内核协议栈才会真正向客户端发送 `FIN` 挥手包**。如果父进程不执行 `close(cfd)`，不仅客户端永远收不到 `FIN` 处于假死挂起状态，父进程还会在接入约 1024 个请求后因为文件描述符耗尽（`errno = EMFILE`）彻底瘫痪！

---

## 五、自测与面试追问

1. **基础自测**：客户端在调用 `connect()` 之前，为什么不需要像服务端那样先调用 `bind()`？如果强行在客户端调用 `bind()` 会有什么隐患？
2. **面试追问 1**：如果服务端调用了 `listen()`，但故意睡了 10 秒不去调用 `accept()`，此时客户端调用 `connect()` 能成功返回吗？客户端紧接着调用 `send()` 发来的数据会丢吗？
3. **面试追问 2**：高并发线上服务如果遇到进程文件描述符耗尽（`accept()` 返回 `-1` 且 `errno == EMFILE`），在水平触发（Level-Triggered）的多路复用（如 `select/poll/epoll LT`）下会发生什么灾难？工业界（如 muduo libev）是怎么优雅化解的？

> [!tip]- 💡 点击查看解析
> 1. **客户端隐式绑定与强行 `bind` 的隐患**：
>    - 客户端不固定本地端口，调用 `connect()` 时内核会自动根据路由表选定源 IP，并从 `ip_local_port_range` 挑一个空闲临时端口完成隐式绑定。
>    - 若客户端强行手动 `bind` 固定端口，一旦连接断开进入 60 秒 `TIME_WAIT`，该客户端在 60 秒内就无法再次向同一目标发起新连接，且单机只能维持一条连接，失去了并发发压能力。
> 2. **三次握手与 `accept()` 彻底异步解耦**：
>    - **能成功返回**！三次握手完全由内核协议栈在中断上下文中自动完成，只要全连接队列没满，收到第 3 次 `ACK` 后连接就进入全连接队列，客户端 `connect()` 立刻返回 `0`。
>    - **数据不会丢**！进入全连接队列的节点已经是完整的 `TCP_ESTABLISHED` 状态，拥有独立的内核接收缓冲区（`sk_receive_queue`）。客户端提前发来的数据会安静地缓存在内核里，等 10 秒后服务端调用 `accept()` 拿到 `cfd` 再调用 `recv(cfd)` 时，就能原封不动地读出来。
> 3. **`EMFILE` 死循环风暴与 Idle FD 占坑解法**：
>    - **灾难现场**：`accept()` 因本进程 fd 满而失败返回 `EMFILE`，这意味着全连接队列里的那个新连接**根本没被取出来**。在水平触发（LT）模式下，只要全连接队列非空，下一轮 `epoll_wait / poll / select` 会**0 毫秒立即返回可读**，导致主线程陷入 `epoll_wait -> accept(EMFILE) -> epoll_wait` 的 100% CPU 死循环！
>    - **工业界标准解法（Idle FD 占坑法）**：进程启动时先调用 `idle_fd = open("/dev/null", O_RDONLY)` 预留一个空闲坑位。一旦 `accept()` 报错 `EMFILE`，立刻：① `close(idle_fd)` 腾出 1 个名额；② 马上调用 `cfd = accept(lfd)` 把全连接队列里那条连接接出来；③ 立刻 `close(cfd)` 发送优雅断开，消掉队列里的就绪事件；④ 重新 `idle_fd = open("/dev/null", O_RDONLY)` 把备用坑位占回来。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 写出 TCP 服务端和客户端各自从建连到关闭的标准 Socket 调用顺序。
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：服务端是 `socket → setsockopt(SO_REUSEADDR) → bind → listen → accept → recv/send → close`；客户端是 `socket → connect → send/recv → close`。
> - **原理解释**：这些 POSIX API 在 Linux 下主要声明在 `<sys/socket.h>` 与 `<unistd.h>`（`close`）。服务端 `listen()` 把主动套接字变成被动监听套接字，`accept()` 返回的是**代表这条新连接的已连接套接字 `conn_fd`**；后续读写都用 `conn_fd`，原本的监听套接字 `listen_fd` 继续留在那里接受其他客户端。
> - **常见误区**：混淆监听套接字和已连接套接字，错误地对 `listen_fd` 调用 `recv()` `send()`，或者处理完一个客户后把 `listen_fd` 给 `close()` 了。

### 2. [基础必答] `SO_REUSEADDR` 选项主要解决什么问题？必须在哪个调用之前设置？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：它主要解决服务端重启时，因端口还被上一轮连接的 `TIME_WAIT` 状态占用而导致 `bind()` 报错 `EADDRINUSE`（Address already in use）的问题；必须在 **`bind()` 之前**通过 `setsockopt()` 开启。
> - **原理解释**：通过 `int yes = 1; setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));` 开启（Linux `<sys/socket.h>`）。需要注意：在 Linux 上它允许重用处于 `TIME_WAIT` 的端口，但**不允许**两个正常监听中的进程同时绑定完全相同的 IP+端口。
> - **常见误区**：在 `bind()` 失败之后或 `listen()` 之后才调用 `setsockopt(SO_REUSEADDR)`，那样已经太晚、完全不会生效。

### 3. [机制追问] `listen(fd, backlog)` 里的 `backlog` 到底控制哪两个队列？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：内核为每个监听套接字维护两个队列：**半连接队列（SYN Queue）**存放刚收到 SYN、处于 `SYN_RCVD` 状态的连接；**全连接队列（Accept Queue）**存放已完成三次握手、等待应用层 `accept()` 取走的连接。现代 Linux 上 `backlog` 主要限制**全连接队列**的最大长度。
> - **原理解释**：全连接队列实际容量通常取 `min(backlog, net.core.somaxconn)`（可通过 `sysctl net.core.somaxconn` 查看）。当全连接队列被打满时，内核默认会直接丢弃后续客户端的 ACK 或回复 RST，导致客户端建连超时或失败，可用 `ss -lnt` 观察 `Recv-Q`（当前排队数）和 `Send-Q`（队列上限）。
> - **常见误区**：以为 `backlog = 128` 表示这台服务器总共最多只能同时服务 128 个客户端；它限制的是**尚未被 `accept()` 取走的排队连接数**，而不是已建立的并发连接总数。

### 4. [易混辨析] Linux 上的 `SO_REUSEADDR` 和 `SO_REUSEPORT` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`SO_REUSEADDR` 主要用于重启时复用 `TIME_WAIT` 地址以及避免通配与特定 IP 绑定冲突；`SO_REUSEPORT`（Linux 3.9+）允许**多个独立进程或线程的套接字同时绑定同一个 IP+端口**，由内核把新连接分摊（哈希负载均衡）到它们各自的全连接队列上。
> - **原理解释**：开启 `SO_REUSEPORT` 后，所有绑定该端口的套接字必须属于同一个有效用户 ID（EUid），以防其他用户恶意劫持流量。它在多进程网关（如 Nginx 多 worker）中可以避免多个进程争抢同一个监听套接字导致的惊群效应。
> - **常见误区**：以为 Windows 也有和 Linux 完全同语义的 `SO_REUSEPORT`；Windows 没有独立 `SO_REUSEPORT`，且其 `SO_REUSEADDR` 语义比 Linux 更宽松（甚至需用 `SO_EXCLUSIVEADDRUSE` 防止端口劫持）。

### 5. [易混辨析] Linux POSIX Socket 与 Windows Winsock 编程最常见的 3 个差异是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：一是 Windows 使用前必须调 `WSAStartup()`、结束调 `WSACleanup()`；二是 Windows 套接字类型是 `SOCKET`（无符号整型，失败为 `INVALID_SOCKET`），不是 Linux 的 `int`（失败为 `-1`）；三是关闭用 `closesocket()` 而非 `close()`，取错误码用 `WSAGetLastError()` 而非 `errno`。
> - **原理解释**：因此写跨平台 C++ 网络代码时，通常会用条件编译 `#ifdef _WIN32` 封装一层轻量 `SocketHandle` RAII 类，统一处理头文件（`<winsock2.h>` `<ws2tcpip.h>` 与 `<sys/socket.h>` `<unistd.h>`）、初始化、关闭与错误码读取。
> - **常见误区**：在 Windows 下把 `socket()` 返回值存进 `int` 后用 `if (fd < 0)` 判断失败，或者用 `errno` 打印 Winsock 错误原因。

## 六、本课通关打卡

- [ ] 能脱稿画出 `socket → setsockopt → bind → listen → accept` 全链路，并讲清 `lfd` 与 `cfd`、半连接队列与全连接队列的职责边界。
- [ ] 已在本地按步骤 1~6 编译运行 `net03_server.cpp`，并用 `ss -lnt sport = :8080` 亲眼核对了 `Recv-Q` 与 `Send-Q` 的数值。
- [ ] 完成 3.3 节的两个小改动实验，亲手验证了 `backlog` 对 `Send-Q` 的影响并复现了去掉 `SO_REUSEADDR` 后的 `Address already in use` 报错。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-02_IPv4_IPv6双栈addrinfo与showip实战]]
- **下一课**：[[NET-04_TCP可靠收发与UDP_talker_listener实战]]
- **进度打勾**：[[00_学习总控台(MOC)#06. 计算机网络与《Beej 网络编程指南》（11 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

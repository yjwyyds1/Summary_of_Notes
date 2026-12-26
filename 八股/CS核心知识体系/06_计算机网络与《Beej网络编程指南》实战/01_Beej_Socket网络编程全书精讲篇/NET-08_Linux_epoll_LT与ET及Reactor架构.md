---
id: NET-08
title: "NET-08：Linux epoll（LT 与 ET）及 Reactor 架构"
aliases:
  - NET-08
  - epoll原理与LT_ET
  - Reactor主从架构
module: "06_计算机网络与《Beej网络编程指南》实战"
source_books:
  - "《Linux Programming Interface (TLPI)》Ch.63.4"
  - "《Beej's Guide to Network Programming》Ch.7"
prerequisites:
  - "[[NET-06_poll事件驱动与pollserver动态扩容]]"
  - "[[NET-07_TCP短写sendall分帧与pack754序列化]]"
status: todo
estimated_minutes: 60
tags:
  - network
  - epoll
  - reactor
  - linux-kernel
  - high-concurrency
---

# NET-08：NET-08：Linux epoll（LT 与 ET）及 Reactor 架构

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底吃透 Linux `epoll` 的红黑树与就绪链表机制、LT（水平触发）与 ET（边缘触发）的内核分叉与编程铁律，以及高并发服务器通用的主从 Reactor 架构。
> - **课程脉络**：上一课 [[NET-07_TCP短写sendall分帧与pack754序列化]] ｜ 下一课 [[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]]
> - **跨科联动**：[[OS-07_VFS_inode页缓存与WAL崩溃一致性]] · [[OS-06_死锁四大条件与锁序破环防线]]

> [!note] 入门过渡与最低通关（就绪不等于完成，事件要绑定连接代数）
> 如果唯一线程堵在客户 A 的阻塞 `recv` 上，已发来 `ab` 的客户 B 也被迫等待；全改非阻塞后盲目轮询又会空转烧 CPU。把多个 `fd` 交给 `poll` `epoll` 集中等待、醒来只处理有通知的对象再回去等，就是**事件循环**。例如 `poll` 返回 `1` 表示有 `1` 个表项的 `revents` 非零（不是读到了 `1` 字节）；哪怕同时带多个标志也只算一个表项。
> - **最低通关**：能手填每轮事件后的剩余待发字节、`want_write`（写关注）和关闭状态，并说明为什么必须用连接代数（`generation`）过滤 `fd` 复用后的迟到旧事件。
> - **可暂缓**：主从 Reactor 与多线程异步回调可在掌握单线程事件状态机后再深入。

---

## 一、为什么需要这个设计？（从痛点到直觉）

在 [[NET-06_poll事件驱动与pollserver动态扩容]] 中我们看到，当并发长连接达到 `100,000` 条、而每 10ms 只有 `500` 条活跃发消息时，`select()` 和 `poll()` 会陷入两个致命的性能黑洞：
1. **每次调用都要重复拷贝 10 万条名单**：每次调 `poll(fds, 100000, timeout)`，都必须把 10 万个 `pollfd` 结构体（约 800KB）从用户态完整拷进内核态，返回时再拷回来。
2. **内核 $O(N)$ 盲目轮询所有沉默连接**：内核无法直接知道哪 500 条连接有数据，只能顺着 10 万条列表挨个检查一次，99.5% 的 CPU 算力全浪费在询问沉默连接上。

Linux 2.5.44 引入的 `epoll` 彻底颠覆了这个模式——它把“每天拿着 10 万户花名册挨家敲门问有没有快递”，改造成了**“智能快递驿站”**：
- **增量建档（红黑树 `rbr`）**：用 `epoll_create1()` 在内核建好驿站；新连接到达时只调一次 `epoll_ctl(ADD)` 登记上树，此后千万次等待都**不再重复传递全量 fd 名单**。
- **中断回调入车（就绪双链表 `rdllist`）**：网卡收到数据包触发软中断时，内核直接触发该 Socket 注册的回调函数 `ep_poll_callback`，在 $O(1)$ 时间内把该连接推进“待取件小推车（`rdllist`）”。
- **按活跃数精准取件**：用户态调用 `epoll_wait()` 时，内核根本不遍历红黑树，只把 `rdllist` 里真正有事件的 $K$ 条连接拷回用户态，时间复杂度从 $O(N)$ 骤降为 **$O(K)$**！

同时要看清 `epoll` 的两条工程边界：① **`epoll` 不能监控普通磁盘文件**（普通文件未实现 `poll` 回调，调 `epoll_ctl` 会报 `EPERM`，异步磁盘请用 `io_uring`）；② **`epoll` 是 Linux 专属系统调用**（macOS FreeBSD 对应 `kqueue`，Windows 对应 `IOCP`）。

> [!summary] ⚡ 核心结论
> 1. **`epoll` 三大武器分工**：`epoll_create1` 创建内核 `eventpoll` 实例、`epoll_ctl` 以 $O(\log N)$ 增量维护**红黑树**、`epoll_wait` 以 $O(1)$ 检查并取回**就绪双链表 `rdllist`**。
> 2. **LT（水平触发）vs ET（边缘触发）**：LT 只要缓冲区还有数据就会在下次 `epoll_wait` 重复提醒；ET 仅在数据新到达那一刻响一次，**强制要求绑定 `O_NONBLOCK` 并用 `while` 循环读到 `EAGAIN` 为止**。
> 3. **写事件 `EPOLLOUT` 按需启停铁律**：Socket 发送缓冲区 99% 的时间都处于“未满可写”状态，常驻注册 `EPOLLOUT` 会导致 LT 模式下 CPU 100% 空转；只能在 `send()` 遇到短写 `EAGAIN` 时临时注册，发完立即摘除。
> 4. **主从 Reactor 多核架构**：Main Reactor 专职 `accept4` 建链并按轮询分发，多个 Sub Reactor 线程各自独占一个 `epfd` 无锁处理连接的读写编解码，耗时业务交给独立 Worker 线程池。

---

## 二、核心原理分步讲透

### 2.1 `epoll` 内核数据结构与三大调用全流程

当你在代码中调用 `int epfd = epoll_create1(EPOLL_CLOEXEC)` 时，Linux 内核在内部创建了一个核心结构体 `struct eventpoll`，它内部装着两件核心容器：

```mermaid
flowchart TD
    A["1. epoll_ctl(ADD / MOD / DEL)"] --> B["内核红黑树 rbr: O(log N) 存放所有被监控的 epitem"]
    C["2. 网卡收包触发软中断"] --> D["触发 Socket 等待队列回调 ep_poll_callback"]
    D --> E["将就绪的 epitem 链入双向链表 rdllist: O(1)"]
    E --> F["3. 唤醒阻塞在 epoll_wait() 的用户线程"]
    F --> G["仅将 rdllist 中 K 个就绪事件拷回用户态 events[]"]
```

1. **登记阶段（`epoll_ctl` + `EPOLL_CTL_ADD`）**：内核分配一个 `struct epitem` 节点代表你要监控的 `fd`，先以 $O(\log N)$ 插入红黑树 `rbr`，随后在该 Socket 的内核等待队列上挂载回调函数 **`ep_poll_callback`**。
2. **就绪阶段（网卡中断触发 `ep_poll_callback`）**：当远端发来 TCP 数据包、内核协议栈将数据放入该 Socket 的接收缓冲区后，自动调用 `ep_poll_callback` 把对应的 `epitem` 节点挂入就绪双链表 `rdllist`，并唤醒在 `epoll_wait()` 上睡眠的线程。
3. **收割阶段（`epoll_wait`）**：内核将 `rdllist` 里的 $K$ 个就绪事件状态拷贝到用户态传入的 `events` 数组里，并将这些节点从 `rdllist` 中摘下。

### 2.2 LT（水平触发）与 ET（边缘触发）在内核里到底差在哪？

它们在内核源码 `ep_send_events_proc()` 里**只差最后一步“是否重新塞回就绪链表”**：
- **默认 LT（Level-Triggered，水平触发）**：假设客户端发来 `43` 字节，你在本次事件处理里只读走了 `16` 字节（内核还剩 `27` 字节）。下次再调 `epoll_wait()` 时，内核发现该 Socket 缓冲区依然非空，**会自动把该节点重新塞回 `rdllist`**，立即再次唤醒你，直到你把剩下 `27` 字节全部读光！
- **ET（Edge-Triggered，边缘触发，注册时加 `EPOLLET`）**：`epoll_wait()` 一旦把该事件通知给你，就**绝不会再把它塞回 `rdllist`**！如果你这次只读了 `16` 字节就退出，剩下的 `27` 字节会永远烂在内核缓冲区里，除非对端又发来新的数据包再次触发网卡中断回调 `ep_poll_callback`。

由此直接推导出 **ET 模式的生死编程铁律**：
1. **必须将 `fd` 设为非阻塞（`O_NONBLOCK` `SOCK_NONBLOCK`）**（若用阻塞 fd，最后一次调用 `recv` 发现没数据可读时线程会直接死锁卡死！）。
2. **必须用 `while (true)` 循环调用 `recv()` 或 `accept4()`，一直读到返回 `-1` 且 `errno == EAGAIN`（或 `EWOULDBLOCK`）为止**，代表内核缓冲区此刻已被彻底抽干！

### 2.3 四种 I/O 多路复用模型终极对比

| 核心维度 | `select` | `poll` | `epoll (LT 水平触发)` | `epoll (ET 边缘触发)` |
| :--- | :--- | :--- | :--- | :--- |
| 单进程监控 fd 上限 | 硬编码 `1024`（`FD_SETSIZE`） | 无硬上限 | 无硬上限（仅受系统内存与 `ulimit -n` 限制） | 无硬上限 |
| 每次等待的数据拷贝 | 全量拷贝 `fd_set` 位图 | 全量拷贝 `pollfd[]` 数组 | **仅拷贝 $K$ 个真正就绪的事件** | **仅拷贝 $K$ 个真正就绪的事件** |
| 内核寻找就绪 fd 复杂度 | $O(N)$ 线性轮询 | $O(N)$ 线性轮询 | **$O(1)$ 中断回调入链表** | **$O(1)$ 中断回调入链表** |
| 一次没读完剩余数据 | 下次继续通知 | 下次继续通知 | **下次继续通知（容错高、不易漏事件）** | **绝不再通知，直到新数据包到达** |
| 是否强制 `O_NONBLOCK` | 强烈推荐 | 强烈推荐 | 强烈推荐（防虚假唤醒阻塞） | **绝对强制（否则 `while` 读空时必卡死）** |
| 典型工业采用代表 | 跨平台老旧小型工具 | 小连接数守护进程 | **Redis、Muduo 网络库、Netty NIO 默认** | **Nginx（极致压榨系统调用次数）** |

### 2.4 主从 Reactor 多核高并发架构（One Loop Per Thread）

单线程 `epoll` 虽然能管理十万连接，但只能吃满 1 颗 CPU 核心。在现代 32/64 核服务器上，工业界（如陈硕 Muduo、Java Netty）普遍采用 **主从 Reactor + Worker 线程池** 架构：

```mermaid
flowchart TD
    C["海量客户端并发 TCP 建链请求"] --> M["Main Reactor (Acceptor 线程：独占 epfd_main 专门监听 lfd)"]
    M -- "accept4 拿到新 conn_fd 后按 Round-Robin 分发" --> S1["Sub Reactor 1 (I/O 线程 1：独占 epfd_1)"]
    M -- "Round-Robin 分发" --> S2["Sub Reactor 2 (I/O 线程 2：独占 epfd_2)"]
    M -- "Round-Robin 分发" --> SN["Sub Reactor N (I/O 线程 N：独占 epfd_N)"]
    S1 -- "非阻塞读取 + Length-Prefix 切出完整请求帧" --> W["Business Worker 线程池 (执行耗时 SQL / 磁盘 / RPC 计算)"]
    S2 -- "切出完整帧后投递任务" --> W
    SN -- "切出完整帧后投递任务" --> W
    W -- "计算完成，通过 eventfd 唤醒对应 Sub Reactor 线程写回" --> S1
```

每条已建立的连接（`conn_fd`）从一而终固定绑定在某一个 Sub Reactor 线程上，使得该连接的所有 `recv`、`InputBuffer` 拼帧、`OutputBuffer` 排队和 `send` 都在单线程内串行执行，**缓冲区 100% 无需加互斥锁（Mutex）**！

> [!note]- 🔎 进阶拓展：`accept4` 原子优化与 `strace` 系统调用轨迹
> - **为什么现代 Linux 服务端都用 `accept4()` 替代 `accept()`？**
>   传统 `accept()` 返回新 `cfd` 后，还必须额外调用两次 `fcntl()` 才能把它设为非阻塞。而 `accept4(lfd, nullptr, nullptr, SOCK_NONBLOCK | SOCK_CLOEXEC)` 在内核新建描述符的同一瞬间直接赋好非阻塞与 `FD_CLOEXEC` 标志，**把 3 次系统调用压缩为 1 次**！
> - **`strace` 下的 `epoll` 真实系统调用轨迹**：
>   ```text
>   epoll_create1(EPOLL_CLOEXEC)                       = 4
>   epoll_ctl(4, EPOLL_CTL_ADD, 3, {EPOLLIN|EPOLLET})  = 0   # 监听 fd 仅注册一次
>   epoll_wait(4, [{EPOLLIN, {u32=3}}], 64, 50)        = 1   # 仅返回 1 个活跃事件
>   accept4(3, NULL, NULL, SOCK_NONBLOCK|SOCK_CLOEXEC) = 5   # 一次调用直接拿到非阻塞 cfd
>   accept4(3, NULL, NULL, SOCK_NONBLOCK|SOCK_CLOEXEC) = -1 EAGAIN (队列已彻底接空)
>   ```

---

## 本章用到的头文件、API 与命令参数逐项拆解

> [!note] **`epoll` 与 `accept4` 是 Linux 专属接口**（macOS BSD 用 `kqueue`，Windows 用 IOCP `WSAPoll`）。通用参考见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `epoll_create1`（创建 epoll 实例）
```cpp
#include <sys/epoll.h> // Linux 专属
int epfd = epoll_create1(EPOLL_CLOEXEC); // 失败 -1 置 errno
```
创建内核红黑树与就绪双向链表并返回 `epfd`；`EPOLL_CLOEXEC` 在 `exec` 时自动关闭防泄漏。替代老旧 `epoll_create(size)`，用完须 `close(epfd)`。

### `epoll_ctl`（增 改 删关注事件）
```cpp
#include <sys/epoll.h> // Linux 专属
epoll_ctl(epfd, EPOLL_CTL_ADD, fd, &ev); // op: ADD MOD DEL
```
成功 `0`，失败 `-1` 置 `errno`（重复添加 `EEXIST`、未注册 `ENOENT`）。Linux 2.6.9+ 下 `EPOLL_CTL_DEL` 的 `event` 可传 `nullptr`。**销毁连接应先 `DEL` 再 `close(fd)`**。

### `epoll_wait` 与事件掩码（`EPOLLET` 等）
```cpp
#include <sys/epoll.h> // Linux 专属
int n = epoll_wait(epfd, events.data(), static_cast<int>(events.size()), -1);
```
只把真正就绪的 `n` 项拷入 `events`（`O(活跃数)`）；返回 `0` 超时、`-1` 失败（`EINTR` 应重试）。`EPOLLET` 为**边缘触发**（仅状态跳变通知 1 次），**必须配非阻塞 fd 并循环 `accept` `recv` 到 `EAGAIN`**。切忌常驻注册 `EPOLLOUT`，应按需 `MOD` 开启、写完即关。`EPOLLRDHUP` 表示对端半关闭（`FIN`），`EPOLLHUP` `EPOLLERR` 强制上报。

### `accept4`（原子设置非阻塞的 accept）
```cpp
#include <sys/socket.h> // Linux 扩展
int cfd = accept4(lfd, nullptr, nullptr, SOCK_NONBLOCK | SOCK_CLOEXEC);
```
省去额外的 `fcntl()` 系统调用，失败返回 `-1`（`EAGAIN` 表示全连接队列已接空）。非 Linux 平台须改用 `accept` + `fcntl`。

### 其余复用接口与编译命令
`send` `recv` `pipe` `signal` `std::vector<epoll_event>` `std::string` `std::atomic<bool>` `std::thread` 详见 [[NET-03_Socket全链路调用与SO_REUSEADDR复用]] 与 [[NET-05_非阻塞IO_select与多人广播聊天室]]。
```bash
mkdir -p ~/cs-lab/net-08 && cd ~/cs-lab/net-08
g++ -std=c++20 -O2 -pthread -Wall -Wextra net08_epoll_et.cpp -o epoll_et
./epoll_et
```
仅限 **Linux**（含 WSL2）编译运行；Windows 原生无 `<sys/epoll.h>`。章末 C++17 纯内存事件循环模型使用 `-std=c++17`，可跨平台运行。

---

## 三、动手实践：分步拆解与可运行实验

为了让你亲眼看到 **ET（边缘触发）必须用 `while` 循环读到 `EAGAIN`** 的工作机理，我们在下面设计一个经典对抗实验：客户端一次性发送 **43 字节** 的长消息；服务端 `epoll` 开启 **`EPOLLET` 边缘触发**，但故意把单次 `recv()` 的栈上缓冲区 `char buf[16]` 限制为只有 **16 字节**！

### 3.1 核心模块逐段拆解

#### 模块 1：ET 模式下 `accept4` 循环排干全连接队列

```cpp
if (fd == lfd) {
    // 铁律 1：ET 模式下若同一时刻有多个客户端同时完成三次握手，lfd 只会触发 1 次 EPOLLIN！
    while (true) {
        int cfd = accept4(lfd, nullptr, nullptr, SOCK_NONBLOCK | SOCK_CLOEXEC);
        if (cfd < 0) {
            if (errno == EINTR) continue;
            break; // EAGAIN / EWOULDBLOCK：全连接队列已被接空，安全退出循环
        }
        epoll_event cev{};
        cev.events  = EPOLLIN | EPOLLET | EPOLLRDHUP; // 开启 ET 读 + 对端半关闭感知
        cev.data.fd = cfd;
        epoll_ctl(epfd, EPOLL_CTL_ADD, cfd, &cev);
    }
}
```

#### 模块 2：ET 模式下 `recv` 16B 小缓冲循环排干 43B 载荷与安全销毁

```cpp
// 铁律 2：单次 16B 缓冲装不下 43B 数据，必须循环读到返回 -1 且 errno == EAGAIN
while (true) {
    char buf[16];
    ssize_t r = recv(fd, buf, sizeof(buf), 0);
    if (r > 0) {
        received.append(buf, static_cast<size_t>(r)); // 第1轮+16B, 第2轮+16B, 第3轮+11B = 43B
    } else if (r == 0) {
        closed = true; break; // 读到 EOF (对端发来 FIN)
    } else {
        if (errno == EINTR) continue;
        if (errno == EAGAIN || errno == EWOULDBLOCK) break; // 第4轮拿到 EAGAIN，缓冲区已彻底排干！
        closed = true; break;
    }
}
if (closed || (events[i].events & (EPOLLHUP | EPOLLERR))) {
    epoll_ctl(epfd, EPOLL_CTL_DEL, fd, nullptr); // 铁律 3：先从红黑树 DEL 摘除，再 close(fd)！
    close(fd);
}
```

### 3.2 完整可编译源码与分步执行

#### 步骤 1：创建本课实验目录

- **这一步干什么**：创建独立的 `~/cs-lab/net-08` 实验目录并进入。

```bash
mkdir -p ~/cs-lab/net-08 && cd ~/cs-lab/net-08
```

- **参数与符号逐个解释**：`mkdir -p` 递归创建目录（已存在不报错）；`&& cd` 创建成功后立即切入该目录。
- **预期输出**：无报错，当前路径切换至 `~/cs-lab/net-08`。

#### 步骤 2：编写完整源码 `net08_epoll_et.cpp`

将服务端 ET 事件循环线程与客户端 43 字节回显验证线程组装为完整源码，保存为 `net08_epoll_et.cpp`：

```cpp
// 文件名：net08_epoll_et.cpp
#include <arpa/inet.h>
#include <atomic>
#include <cerrno>
#include <csignal>
#include <iostream>
#include <netinet/in.h>
#include <string>
#include <sys/epoll.h>   // epoll_create1, epoll_ctl, epoll_wait, epoll_event
#include <sys/socket.h>  // socket, accept4, SOCK_NONBLOCK, SOCK_CLOEXEC
#include <thread>
#include <unistd.h>      // pipe, read, write, close, usleep
#include <vector>

constexpr uint16_t kPort = 19093;
std::atomic<bool> g_stop{false};

void run_epoll_server(int ready_w) {
    int lfd = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    int yes = 1;
    setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));

    sockaddr_in addr{};
    addr.sin_family      = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port        = htons(kPort);
    bind(lfd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr));
    listen(lfd, SOMAXCONN);

    int epfd = epoll_create1(EPOLL_CLOEXEC);
    epoll_event ev{};
    ev.events  = EPOLLIN | EPOLLET;
    ev.data.fd = lfd;
    epoll_ctl(epfd, EPOLL_CTL_ADD, lfd, &ev);

    char sig = '1';
    if (write(ready_w, &sig, 1) < 0) perror("pipe write");
    close(ready_w);

    std::vector<epoll_event> events(64);

    while (!g_stop.load()) {
        int n = epoll_wait(epfd, events.data(), static_cast<int>(events.size()), 50);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }

        for (int i = 0; i < n; ++i) {
            int fd = events[i].data.fd;

            if (fd == lfd) {
                while (true) {
                    int cfd = accept4(lfd, nullptr, nullptr, SOCK_NONBLOCK | SOCK_CLOEXEC);
                    if (cfd < 0) {
                        if (errno == EINTR) continue;
                        break;
                    }
                    epoll_event cev{};
                    cev.events  = EPOLLIN | EPOLLET | EPOLLRDHUP;
                    cev.data.fd = cfd;
                    epoll_ctl(epfd, EPOLL_CTL_ADD, cfd, &cev);
                    std::cout << "[Epoll-ET] Accepted cfd=" << cfd << "\n";
                }
            } else {
                std::string received;
                bool closed = false;
                int chunks = 0;

                while (true) {
                    char buf[16]; // 每次最多只读 16B，观察 while 循环如何分 3 次读完 43B
                    ssize_t r = recv(fd, buf, sizeof(buf), 0);
                    if (r > 0) {
                        ++chunks;
                        received.append(buf, static_cast<size_t>(r));
                    } else if (r == 0) {
                        closed = true;
                        break;
                    } else {
                        if (errno == EINTR) continue;
                        if (errno == EAGAIN || errno == EWOULDBLOCK) break;
                        closed = true;
                        break;
                    }
                }

                if (!received.empty()) {
                    std::cout << "[Epoll-ET] Drained " << received.size()
                              << "B in " << chunks << " recv() calls from cfd=" << fd << "\n";
                    send(fd, received.data(), received.size(), MSG_NOSIGNAL);
                }

                if (closed || (events[i].events & (EPOLLHUP | EPOLLERR))) {
                    std::cout << "[Epoll-ET] Closed cfd=" << fd << "\n";
                    epoll_ctl(epfd, EPOLL_CTL_DEL, fd, nullptr);
                    close(fd);
                }
            }
        }
    }
    close(epfd);
    close(lfd);
}

int main() {
    signal(SIGPIPE, SIG_IGN);
    int pfd[2]{};
    if (pipe(pfd) == -1) return 1;
    std::thread srv(run_epoll_server, pfd[1]);

    char sig{};
    if (read(pfd[0], &sig, 1) <= 0) {
        close(pfd[0]);
        srv.join();
        return 1;
    }
    close(pfd[0]);

    int cfd = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in addr{};
    addr.sin_family      = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port        = htons(kPort);
    connect(cfd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr));

    // 一次性发送 43 字节消息（16 + 16 + 11 = 43B）
    std::string payload = "ET_MODE_MUST_DRAIN_UNTIL_EAGAIN_1234567890!";
    send(cfd, payload.data(), payload.size(), 0);

    std::string echo(payload.size(), '\0');
    size_t got = 0;
    while (got < echo.size()) {
        ssize_t r = recv(cfd, echo.data() + got, echo.size() - got, 0);
        if (r <= 0) break;
        got += static_cast<size_t>(r);
    }
    std::cout << "[Client]   Echo verified: \"" << echo << "\"\n";

    close(cfd);
    usleep(60000);
    g_stop.store(true);
    srv.join();
    return 0;
}
```

#### 步骤 3：编译 `net08_epoll_et.cpp`

- **这一步干什么**：用 `g++` 编译生成 `epoll_et` 可执行程序。

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra net08_epoll_et.cpp -o epoll_et
```

- **参数与符号逐个解释**：`-std=c++20 -O2` 启用 C++20 与二级优化；`-pthread` 链接 POSIX 线程库；`-Wall -Wextra` 开启严格警告检查；`-o epoll_et` 指定输出文件名。
- **预期输出**：无报错或警告，生成 `epoll_et`。

#### 步骤 4：运行程序并核对 ET 排干输出

- **这一步干什么**：运行 `./epoll_et`，观察单次 `epoll_wait` 唤醒后内层 `while` 循环调用了多少次 `recv()`。

```bash
./epoll_et
```

- **预期输出与关键字段解读**：

```text
[Epoll-ET] Accepted cfd=7
[Epoll-ET] Drained 43B in 3 recv() calls from cfd=7
[Client]   Echo verified: "ET_MODE_MUST_DRAIN_UNTIL_EAGAIN_1234567890!"
[Epoll-ET] Closed cfd=7
```

- **结果怎么看**：
  - `Drained 43B in 3 recv() calls`：清晰证明 `epoll_wait` **只唤醒了 1 次**，内层 `while (true)` 循环连续执行了 3 次有效读取（`16B + 16B + 11B = 43B`），并在第 4 次调用 `recv` 拿到 `-1 (EAGAIN)` 时干净利落地退出循环！
  - **动手改一行对比**：如果你在 `received.append(...)` 后面加一行 `break;`（即每次唤醒只读一次 16B），重编译运行会发现程序直接**死锁卡住**——客户端只收到 16B 还在傻等剩下 27B，而服务端 ET 认为你已经收到通知，再也不会唤醒第二次！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：连接一建立就常驻注册 `EPOLLIN | EPOLLOUT`

- **❌ 错误写法**：
  ```cpp
  // 灾难：TCP 发送缓冲区 99% 的时间都有空位，常驻注册 EPOLLOUT 会导致 epoll_wait 永不阻塞，CPU 100% 空转!
  cev.events = EPOLLIN | EPOLLOUT;
  epoll_ctl(epfd, EPOLL_CTL_ADD, cfd, &cev);
  ```
- **✅ 正确写法**：
  ```cpp
  cev.events = EPOLLIN | EPOLLET | EPOLLRDHUP; // 1. 初始永远只注册读事件 EPOLLIN
  epoll_ctl(epfd, EPOLL_CTL_ADD, cfd, &cev);
  // 2. 发数据时直接调 non-blocking send()；仅当遇到短写/EAGAIN 时才调用 epoll_ctl(MOD) 临时加上 EPOLLOUT，发空即撤！
  ```

### 4.2 踩坑 2：关闭连接时先 `close(fd)` 再 `epoll_ctl(EPOLL_CTL_DEL)`

- **❌ 错误写法**：
  ```cpp
  close(fd);
  epoll_ctl(epfd, EPOLL_CTL_DEL, fd, nullptr); // 错：fd 已失效报 EBADF；若曾被 dup/fork 则底层 file 未释放会产生幽灵事件!
  ```
- **✅ 正确写法**：
  ```cpp
  epoll_ctl(epfd, EPOLL_CTL_DEL, fd, nullptr); // 永远趁 fd 有效先从红黑树摘除节点
  close(fd);                                   // 再 close(fd) 释放描述符
  ```

### 4.3 踩坑 3：`POLLHUP` 直接丢弃待发缓冲、忽略 `epoll_ctl` 失败与裸指针判代数

- **`POLLHUP` 与可读可共存，EOF 后仍需排空待发响应**：`POLLERR` `POLLHUP` `POLLNVAL` 即使未订阅也可能出现在 `revents`；应先按非阻塞结果读完可用字节，且若待发队列尚未写空，不能立刻丢弃关闭连接。
- **`epoll_ctl` 并非永不失败**：`ADD` `MOD` `DEL` 都有错误返回值，必须检查并按失败路径清理资源。
- **不能先解引用已释放裸指针再读 `generation`**：`fd` 会被系统复用，生产环境应通过“稳定槽位表 + 代数 `generation`”验证逻辑连接身份，绝不能把已 `delete` 对象的裸指针留在 `data.ptr` 中等待迟到事件来解引用。
- **`poll` 被 `EINTR` 打断要按绝对截止时间重算剩余 `timeout_ms`**，防止每次重置相对时长造成总等待无限拉长。

---

## 五、自测与面试追问

1. `epoll` 为什么在内核中选用**红黑树**而不是哈希表来管理所有被监控的 `fd`？调用 `epoll_wait()` 时需要去遍历这棵红黑树吗？
2. 既然 ET（边缘触发）能减少 `epoll_wait` 被唤醒的次数，为什么 **Redis 和 Muduo 网络库默认依然选用 LT（水平触发）**？ET 模式在极端高吞吐下有什么隐藏饥饿风险？
3. 相比多个工作线程共享同一个 `epfd`（靠 `EPOLLONESHOT` 或 `EPOLLEXCLUSIVE` 抢事件），为什么现代 C++ 高性能网络框架更推崇 **One Loop Per Thread（每个线程独立一个 `epfd`）**？

> [!tip]- 💡 点击查看解析
> 1. **红黑树选型原因与 `epoll_wait()` 复杂度**：
>    - 监控的连接数可能从几十条动态伸缩到上百万条。哈希表在百万级扩容（Rehash）时会产生巨大的瞬间延迟毛刺，而低连接数时预分配大桶又浪费内核内存；红黑树按需分配节点，增删改查严格上界 $O(\log N)$（$10^6$ 连接仅需约 20 次指针比较），延迟极其平稳。
>    - **最关键的是：`epoll_wait()` 根本不查红黑树！** 红黑树只在 `epoll_ctl(ADD/MOD/DEL)` 时使用；`epoll_wait()` 只以 $O(1)$ 检查就绪双链表 `rdllist`。
> 2. **为什么 Redis Muduo 偏爱 LT 及 ET 的饥饿陷阱**：
>    - 在业务每次准备 `64KB` 读缓冲区（或使用 `readv` 栈上扩充技巧）时，绝大多数普通 RPC 请求一次 `read` 就已经读空了，此时 LT 和 ET 的系统调用次数完全一样；但 LT 少写一层死循环，且绝不会因为少读一次就导致连接永久假死，工程可维护性极高。
>    - **ET 的饥饿风险**：如果某一条连接在对端死命狂发几十 GB 数据流，服务端在 `while (true)` 里将永远读不到 `EAGAIN`，导致 Reactor 线程被这一条连接独占卡死，同线程上的其他几千条连接全部饿死！因此工业级 ET 实现必须给单轮循环设置**最大读取字节配额（如 `64KB`）**，达到配额即使没读到 `EAGAIN` 也主动让出，并利用 `EPOLL_CTL_MOD` 重新触发下一轮。
> 3. **One Loop Per Thread 的压倒性优势**：
>    多线程共享同一个 `epfd` 时，每次 `epoll_wait` 与 `epoll_ctl(MOD)` 都要争抢内核 `eventpoll` 实例内部的自旋锁 `ep->lock`，且同一条连接前脚在 CPU 0 处理、后脚被 CPU 3 抢走，会导致 L1/L2 Cache 频繁失效（Cache Bouncing）并迫使业务连接状态加锁。而每个 Sub Reactor 线程独占一个 `epfd`，连接从生到死固定在单核单线程上运行，**实现 100% 无锁读写与最高 CPU 缓存亲和性**。

---

## 六、本课通关打卡

- [ ] 能脱口而出 `epoll` 内核红黑树 `rbr`、中断回调 `ep_poll_callback` 与就绪双链表 `rdllist` 的协作流程
- [ ] 已在本地分步编译运行 `net08_epoll_et.cpp`，确认 16B 小缓冲分 3 次循环排干 43B 载荷，并亲手测试去掉 `while` 后的 ET 卡死现象
- [ ] 牢记 ET 强制 `O_NONBLOCK` 循环至 `EAGAIN`、`EPOLLOUT` 按需启停、先 `DEL` 后 `close` 以及主从 Reactor 架构分工

---

## 巩固自测与动手改写

### 非阻塞事件循环与代数过滤教学机制模型（单线程确定性脚本，非真实 `poll` `epoll` 实测）

> [!warning] 实验边界说明
> 下面的代码是**纯单线程确定性就绪事件教学机制模型**（用预设事件列表模拟可读、短写 1 字节、EOF 与旧代数迟到事件，**不是 `poll` `epoll` 封装或真实 I/O 实测，也不是完整 ET 循环**），专门用于练熟“跨事件保存偏移、按需开关 `want_write`、代数过滤旧事件”的状态机。

**预测**：已经写出 `a`（`pending="ab", offset=1`）后，先收到旧版本 `generation=6` 的可写通知，紧接着当前版本 `generation=7` 读到 EOF。还要等几次有效写通知才能关闭？

> [!hint]- 分不清哪条通知有效时
> 先删去无权操作当前连接的旧代数事件。

> [!hint]- 还拿不准能否关闭时
> 用 `pending.size() - offset` 算还剩多少未发送字节。

> [!tip]- 展开核对
> 还要等 `1` 次。旧事件 `6 != 7` 直接跳过；EOF 只把 `read_eof` 置真，还剩 `b` 未发，不能立刻关闭。直到下次写完 `b` 才清空缓冲、取消写关注（`want_write = false`）并关闭。如果发空后仍订阅可写，空队列也会让事件循环反复醒来空转。

#### 事件轨迹与状态变化表

| 事件序号 | 输入 `(gen, R, W)` | `pending` `offset` | `sent` | `want_write` | `read_eof` `closed` | 行为说明 |
| :---: | :--- | :--- | :--- | :---: | :---: | :--- |
| 1 | `(7, true, false)` | `"ab"` `0` | `""` | `true` | `false / false` | `readable()` 连读 `"a"`、`"b"` 直到遇 `again` 停止。 |
| 2 | `(7, false, true)` | `"ab"` `1` | `"a"` | `true` | `false / false` | `writable()` 短写 `"a"`，`offset < 2`，保持写关注。 |
| 3 | `(6, true, true)` | `"ab"` `1` | `"a"` | `true` | `false / false` | `6 != 7` 命中陈旧代数过滤，`++stale`（变为 `1`），不推任何状态。 |
| 4 | `(7, true, false)` | `"ab"` `1` | `"a"` | `true` | `true / false` | 读到 `eof` 置 `read_eof=true`，但 `want_write` 仍为真暂不关闭。 |
| 5 | `(7, false, true)` | `""` `0` | `"ab"` | `false` | `true / true` | 排出 `"b"` 后清空缓冲、取消写关注，满足 `read_eof && !want_write` 关闭。 |

```cpp
// C++17：单线程、确定性就绪事件模拟（教学机制模型，无真实 poll/epoll）。
#include <algorithm>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

enum class ReadKind { data, again, eof };
struct Read { ReadKind kind; std::string bytes; };
struct Event { unsigned generation; bool readable; bool writable; };
struct Connection {
    unsigned generation = 7; // 逻辑连接代数，不能只用可复用的 fd 数字。
    bool read_eof = false, closed = false, want_write = false;
    std::string pending, sent;
    std::size_t offset = 0, next_read = 0;
    std::vector<Read> reads{{ReadKind::data, "a"}, {ReadKind::data, "b"},
                            {ReadKind::again, ""}, {ReadKind::eof, ""}};
};

void readable(Connection& connection) {
    // 每次就绪都读到 again；真实非阻塞 socket 对应读到 EAGAIN。
    while (!connection.read_eof) {
        if (connection.next_read == connection.reads.size())
            throw std::logic_error("read script exhausted");
        const auto& result = connection.reads[connection.next_read++];
        if (result.kind == ReadKind::again) break;
        if (result.kind == ReadKind::eof) {
            connection.read_eof = true;
            break; // EOF 后不再读，但已经排队的回声仍需发送。
        }
        connection.pending += result.bytes;
        connection.want_write = true;
    }
}
void writable(Connection& connection) {
    if (!connection.want_write) return;
    const auto n = std::min<std::size_t>(1, connection.pending.size() - connection.offset);
    connection.sent.append(connection.pending, connection.offset, n);
    connection.offset += n; // 模拟每轮只能短写 1 字节。
    if (connection.offset == connection.pending.size()) {
        connection.pending.clear();
        connection.offset = 0;
        connection.want_write = false; // 无待发数据，取消可写订阅，避免空转。
    }
}

int main() {
    try {
        Connection connection;
        const std::vector<Event> events{
            {7, true, false}, {7, false, true}, {6, true, true},
            {7, true, false}, {7, false, true}};
        int stale = 0;
        for (const auto& event : events) {
            if (event.generation != connection.generation) { ++stale; continue; }
            if (connection.closed) continue;
            if (event.readable && !connection.read_eof) readable(connection);
            if (event.writable) writable(connection);
            if (connection.read_eof && !connection.want_write) connection.closed = true;
        }
        if (connection.sent != "ab" || !connection.closed || connection.want_write || stale != 1)
            throw std::logic_error("event state failed");
        std::cout << "sent=ab stale=1 closed=1 write_interest=0\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

### 六道自测检查题（教学自编）

#### Q01 · 新学

> [!question] 检查 1/6
> 非阻塞 I/O 和 `poll` 各自解决什么？就绪为什么不等于完成？

> [!tip]- 回答后核对
> 非阻塞使当前无法推进的读写返回 `EAGAIN` 而不长期阻塞，多路复用让应用等待多个描述符的就绪机会。机会只表示可尝试，可能得到少量数据、EOF 或错误，也可能因状态变化再次 `EAGAIN`；完整消息、完整发送和业务成功仍由应用状态机判定。

- [ ] 能独立回答，并说明适用边界。

#### Q02 · 新学

> [!question] 检查 2/6
> `poll` 的 `events`、`revents`、返回值怎样读？`POLLHUP` 能否直接丢弃缓冲区？

> [!tip]- 回答后核对
> `events` 是请求关注，`revents` 是本次实际状态；正返回值为有事件的数组项数，`0` 为等待超时，`-1` 看 `errno`。`POLLERR/POLLHUP/POLLNVAL` 即使未订阅也需处理，`HUP` 可与可读同时出现，先按非阻塞结果处理仍可取出的字节，再检查 EOF 与半帧，不能直接丢弃。

- [ ] 能独立回答，并说明适用边界。

#### Q03 · 巩固

> [!question] 检查 3/6
> 在上面事件模型中，第一次可读、第一次可写、第二次可读之后分别保存什么？

> [!tip]- 回答后核对
> 第一次可读把 `a`、`b` 追加 `pending`，读到 `again` 返回；第一次可写只发送 `a`，`offset=1` 且 `want_write=true`；第二次可读取 EOF，只设置 `read_eof`，不立刻关闭，因为 `b` 还待发。最后一次可写排出 `b` 才清缓冲、取消可写关注并关闭。

- [ ] 能独立回答，并说明适用边界。

#### Q04 · 新学

> [!question] 检查 4/6
> 无数据时为什么取消可写订阅？若用 ET，只读一次有何风险？

> [!tip]- 回答后核对
> socket 可能持续可写，无待发数据仍订阅会造成循环空转。ET 不承诺因旧数据残留就再次通知，通常需非阻塞读到 `EAGAIN`；若为公平性提早让出，应把连接加入应用待处理队列继续推进。脚本模型靠预设后续事件，不能称完整 ET 实现。

- [ ] 能独立回答，并说明适用边界。

#### Q05 · 复习

> [!question] 检查 5/6
> `fd` 数字复用时，仅用 `fd` 识别异步结果为何危险？`generation` 还需要什么寿命保障？

> [!tip]- 回答后核对
> 旧连接关闭后新连接可能取得同一 `fd`，迟到事件只按数字会误操作新会话。稳定槽位加 `generation` 可检查身份，但不能先解引用已释放的裸指针再读 `generation`；应先通过仍有效的表项验证。示例仅用一个活着的值对象演示代数过滤。

- [ ] 能独立回答，并说明适用边界。

#### Q06 · 巩固

> [!question] 检查 6/6
> 单线程事件循环为什么仍要关闭协议，何时可释放 `Connection`？

> [!tip]- 回答后核对
> 虽然没有并发数据竞争，仍有跨事件的未完成读写、回调和排队结果。必须停止接纳、按约定排空或取消、撤销关注、使旧身份失效后才能释放。脚本模型选择读 EOF 后排空回声再 `closed`，若业务改成立即取消，验收与失败结果也要一起重订。

- [ ] 能独立回答，并说明适用边界。

### 动手改写练习（EX）

> [!question] 改写任务
> 基于上面内嵌的事件循环教学模型，把输入扩成 `abc`，写预算仍每轮 `1` 字节，补足三次可写事件，插入两个旧代数事件。验收：`sent=abc`、`stale=2`、EOF 后排空关闭、`write_interest=0`。

> [!hint]- 卡住时先看提示
> 思路：输入扩成 `"abc"` 且每轮写 `1` 字节，刚好需要三次可写事件才写完并清除写兴趣。插入两个旧代数事件后确认都被丢弃并记入 `stale=2`。

> [!tip]- 参考方法与验收
> `reads` 在 `again` 前添加 `{ReadKind::data, "c"}`；`events` 保留首次 `read`，安排三次 `generation=7` 的 `writable`，使第二次 `read`（EOF）发生在仍有字节待发时；插入两条 `generation=6` 事件。更新最终断言为 `sent == "abc"`、`stale == 2`、`closed` 且 `!want_write`。陈旧事件不能推进 `next_read` 或 `offset`，发送仍逐字节推进，不能靠一次全写绕过跨事件状态。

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

### 1. [基础必答] `epoll` 的三个核心系统调用是什么？各自负责什么职责？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`epoll_create1()` 创建内核事件表实例返回 `epfd`；`epoll_ctl()` 增删改要监控的描述符及其事件；`epoll_wait()` 阻塞等待并只把**已就绪**的事件拷回用户态数组。
> - **原理解释**：三者均在 Linux 专属头文件 `<sys/epoll.h>` 中（macOS 用 `kqueue`，Windows 用 `IOCP` 或 `WSAPoll`）。把“注册监听”和“等待就绪”拆成两个步骤，是 `epoll` 避免每次循环都重复拷贝全量 fd 集合的关键设计。使用 `epoll_create1(EPOLL_CLOEXEC)` 可以避免在 `fork+exec` 时意外泄漏 `epfd`。
> - **常见误区**：把 `epoll` 当成跨平台 POSIX 标准接口；它是 Linux 内核独有的机制，无法在原生 Windows 上直接编译。

### 2. [易混辨析] `epoll` 的 LT（水平触发）和 ET（边缘触发）有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：LT（Level Triggered，默认）只要缓冲区还有数据可读或可写空间，每次 `epoll_wait()` 都会继续通知；ET（Edge Triggered，加 `EPOLLET`）只在状态**从无到有变化**那一刻通知一次。
> - **原理解释**：打个比方：缓冲区有 10KB 数据而你只读了 4KB，剩下 6KB。在 LT 下，下一轮 `epoll_wait()` 会立刻再告诉你“它还可读”；在 ET 下，只要没有**新的**数据再到达，内核就不会再通知你，剩下的 6KB 会一直卡在缓冲区里无人处理。因此 LT 容错率高、不易漏事件，而 ET 通知次数更少但编码要求更严格。
> - **常见误区**：以为开启了 ET 模式后 `epoll_wait()` 就只支持一次读完全部字节；内核并不管你读了多少，它只按状态边沿触发。

### 3. [机制追问] 为什么 `epoll` 的 ET 模式**必须**配合非阻塞 I/O 使用？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：因为在 ET 下你必须用 `while` 循环一口气把数据读空（直到 `read/recv` 返回 `-1` 且 `errno == EAGAIN`）；如果套接字是阻塞的，读空后下一次 `recv()` 会直接把整个事件循环线程永久卡死。
> - **原理解释**：同理，在 ET 下调用 `accept()` 处理监听套接字也必须循环 `accept()` 到 `EAGAIN`，否则同时到达两个连接可能只通知一次、漏掉第二个连接。在写方向上（`EPOLLOUT`）也是如此，只有当 `send()` 遇到 `EAGAIN`（写不进去了）才说明缓冲区已满，需要注册/等待下一次 `EPOLLOUT`。
> - **常见误区**：在 ET 模式下只调用一次 `recv(fd, buf, 4096, 0)` 就返回事件循环，遇到超过 4KB 的消息后半段就会彻底卡死直到超时。

### 4. [基础必答] 为什么 `epoll_wait()` 获取就绪事件的时间复杂度是 $O(k)$（$k$ 为活跃连接数）而不是 $O(N)$（$N$ 为总连接数）？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：因为 `epoll` 在内核中通过**事件回调（Callback）**机制把刚就绪的 `epitem` 直接挂进一个**就绪链表（`rdllist`）**，`epoll_wait()` 只需要检查并拷出这条就绪链表里的元素，根本不需要遍历全部注册连接。
> - **原理解释**：当通过 `epoll_ctl(ADD)` 把某 `fd` 挂入内核红黑树时，内核同时向该 `fd` 底层设备等待队列注册了回调；网卡数据到达驱动并递交协议栈后，回调触发将该项放入就绪链表并唤醒等待的 `epoll_wait()`。因此即便总连接有 10 万条，只要活跃的只有 100 条，`epoll_wait()` 的工作量就只和 100 成正比。
> - **常见误区**：误以为 `epoll` 是靠“用户态和内核态用 `mmap` 共享整张红黑树”来提速的；实际 Linux `epoll_wait()` 仍然是通过 `copy_to_user` 把就绪的 `epoll_event` 数组拷回用户空间（只是数量是 $k$ 而不是 $N$）。

### 5. [基础必答] 什么是 Reactor 模式？单 Reactor 与主从 Reactor 是怎么分工的？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：Reactor（反应堆）是“事件多路分发器 + 非阻塞 I/O + 回调处理器”的架构模式；**主从 Reactor** 把“接收新连接（Main Reactor）”和“处理已连接收发（Sub Reactor）”拆到不同事件循环线程，充分利用多核 CPU。
> - **原理解释**：在主从 Reactor（如 Netty Muduo Nginx 等常见模型）中，主线程的 `epfd` 只盯监听套接字 `listen_fd`，一旦 `accept()` 拿到新 `conn_fd` 就按轮询分发给某个从线程的 `epfd`；之后的读写、编解码与连接生命周期全由该从线程独立负责，无需在连接数据路径上加全局锁。
> - **常见误区**：以为 Reactor 模式本身就能加速 CPU 密集型计算；若业务回调耗时很长，仍应投递给后端工作线程池，避免阻塞 Sub Reactor 的事件循环。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-07_TCP短写sendall分帧与pack754序列化]]
- **下一课**：[[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]]
- **进度打勾**：[[00_学习总控台(MOC)#06. 计算机网络与《Beej 网络编程指南》（11 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

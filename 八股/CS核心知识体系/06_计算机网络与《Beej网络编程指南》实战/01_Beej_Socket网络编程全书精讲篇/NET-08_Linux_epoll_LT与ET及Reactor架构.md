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

---

## 一、为什么需要这个设计？（从痛点到直觉）

在 [[NET-06_poll事件驱动与pollserver动态扩容]] 中我们看到，当并发长连接达到 `100,000` 条、而每 10ms 只有 `500` 条活跃发消息时，`select()` 和 `poll()` 会陷入两个致命的性能黑洞：
1. **每次调用都要重复拷贝 10 万条名单**：每次调 `poll(fds, 100000, timeout)`，都必须把 10 万个 `pollfd` 结构体（约 800KB）从用户态完整拷进内核态，返回时再拷回来。
2. **内核 $O(N)$ 盲目轮询所有沉默连接**：内核无法直接知道哪 500 条连接有数据，只能顺着 10 万条列表挨个检查一次，99.5% 的 CPU 算力全浪费在询问沉默连接上。

Linux 2.5.44 引入的 `epoll` 彻底颠覆了这个模式——它把“每天拿着 10 万户花名册挨家敲门问有没有快递”，改造成了**“智能快递驿站”**：
- **增量建档（红黑树 `rbr`）**：用 `epoll_create1()` 在内核建好驿站；新连接到达时只调一次 `epoll_ctl(ADD)` 登记上树，此后千万次等待都**不再重复传递全量 fd 名单**。
- **中断回调入车（就绪双链表 `rdllist`）**：网卡收到数据包触发软中断时，内核直接触发该 Socket 注册的回调函数 `ep_poll_callback`，在 $O(1)$ 时间内把该连接推进“待取件小推车（`rdllist`）”。
- **按活跃数精准取件**：用户态调用 `epoll_wait()` 时，内核根本不遍历红黑树，只把 `rdllist` 里真正有事件的 $K$ 条连接拷回用户态，时间复杂度从 $O(N)$ 骤降为 **$O(K)$**！

同时要看清 `epoll` 的两条工程边界：① **`epoll` 不能监控普通磁盘文件**（普通文件未实现 `poll` 回调，调 `epoll_ctl` 会报 `EPERM`，异步磁盘请用 `io_uring`）；② **`epoll` 是 Linux 专属系统调用**（macOS / FreeBSD 对应 `kqueue`，Windows 对应 `IOCP`）。

> [!summary] ⚡ 核心结论
> 1. **`epoll` 三大武器分工**：`epoll_create1` 创建内核 `eventpoll` 实例、`epoll_ctl` 以 $O(\log N)$ 增量维护**红黑树**、`epoll_wait` 以 $O(1)$ 检查并取回**就绪双链表 `rdllist`**。
> 2. **LT（水平触发）vs ET（边缘触发）**：LT 只要缓冲区还有数据就会在下次 `epoll_wait` 重复提醒；ET 仅在数据新到达那一刻响一次，**强制要求绑定 `O_NONBLOCK` 并用 `while` 循环读到 `EAGAIN` 为止**。
> 3. **写事件 `EPOLLOUT` 按需启停铁律**：Socket 发送缓冲区 99% 的时间都处于“未满可写”状态，常驻注册 `EPOLLOUT` 会导致 LT 模式下 CPU 100% 空转；只能在 `send()` 遇到短写 / `EAGAIN` 时临时注册，发完立即摘除。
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
1. **必须将 `fd` 设为非阻塞（`O_NONBLOCK` / `SOCK_NONBLOCK`）**（若用阻塞 fd，最后一次调用 `recv` 发现没数据可读时线程会直接死锁卡死！）。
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

---

## 五、自测与面试追问

1. `epoll` 为什么在内核中选用**红黑树**而不是哈希表来管理所有被监控的 `fd`？调用 `epoll_wait()` 时需要去遍历这棵红黑树吗？
2. 既然 ET（边缘触发）能减少 `epoll_wait` 被唤醒的次数，为什么 **Redis 和 Muduo 网络库默认依然选用 LT（水平触发）**？ET 模式在极端高吞吐下有什么隐藏饥饿风险？
3. 相比多个工作线程共享同一个 `epfd`（靠 `EPOLLONESHOT` 或 `EPOLLEXCLUSIVE` 抢事件），为什么现代 C++ 高性能网络框架更推崇 **One Loop Per Thread（每个线程独立一个 `epfd`）**？

> [!tip]- 💡 点击查看解析
> 1. **红黑树选型原因与 `epoll_wait()` 复杂度**：
>    - 监控的连接数可能从几十条动态伸缩到上百万条。哈希表在百万级扩容（Rehash）时会产生巨大的瞬间延迟毛刺，而低连接数时预分配大桶又浪费内核内存；红黑树按需分配节点，增删改查严格上界 $O(\log N)$（$10^6$ 连接仅需约 20 次指针比较），延迟极其平稳。
>    - **最关键的是：`epoll_wait()` 根本不查红黑树！** 红黑树只在 `epoll_ctl(ADD/MOD/DEL)` 时使用；`epoll_wait()` 只以 $O(1)$ 检查就绪双链表 `rdllist`。
> 2. **为什么 Redis / Muduo 偏爱 LT 及 ET 的饥饿陷阱**：
>    - 在业务每次准备 `64KB` 读缓冲区（或使用 `readv` 栈上扩充技巧）时，绝大多数普通 RPC 请求一次 `read` 就已经读空了，此时 LT 和 ET 的系统调用次数完全一样；但 LT 少写一层死循环，且绝不会因为少读一次就导致连接永久假死，工程可维护性极高。
>    - **ET 的饥饿风险**：如果某一条连接在对端死命狂发几十 GB 数据流，服务端在 `while (true)` 里将永远读不到 `EAGAIN`，导致 Reactor 线程被这一条连接独占卡死，同线程上的其他几千条连接全部饿死！因此工业级 ET 实现必须给单轮循环设置**最大读取字节配额（如 `64KB`）**，达到配额即使没读到 `EAGAIN` 也主动让出，并利用 `EPOLL_CTL_MOD` 重新触发下一轮。
> 3. **One Loop Per Thread 的压倒性优势**：
>    多线程共享同一个 `epfd` 时，每次 `epoll_wait` 与 `epoll_ctl(MOD)` 都要争抢内核 `eventpoll` 实例内部的自旋锁 `ep->lock`，且同一条连接前脚在 CPU 0 处理、后脚被 CPU 3 抢走，会导致 L1/L2 Cache 频繁失效（Cache Bouncing）并迫使业务连接状态加锁。而每个 Sub Reactor 线程独占一个 `epfd`，连接从生到死固定在单核单线程上运行，**实现 100% 无锁读写与最高 CPU 缓存亲和性**。

---

## 六、本课通关打卡

- [ ] 能脱口而出 `epoll` 内核红黑树 `rbr`、中断回调 `ep_poll_callback` 与就绪双链表 `rdllist` 的协作流程
- [ ] 已在本地分步编译运行 `net08_epoll_et.cpp`，确认 16B 小缓冲分 3 次循环排干 43B 载荷，并亲手测试去掉 `while` 后的 ET 卡死现象
- [ ] 牢记 ET 强制 `O_NONBLOCK` 循环至 `EAGAIN`、`EPOLLOUT` 按需启停、先 `DEL` 后 `close` 以及主从 Reactor 架构分工

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-07_TCP短写sendall分帧与pack754序列化]]
- **下一课**：[[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]]
- **进度打勾**：[[00_学习总控台(MOC)#06. 计算机网络与《Beej 网络编程指南》（11 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: NET-02
title: "NET-02：IPv4/IPv6 双栈、addrinfo 与 showip 实战"
aliases:
  - NET-02
  - getaddrinfo与双栈编程
  - sockaddr内存布局
module: "06_计算机网络与《Beej网络编程指南》实战"
source_books:
  - "《Beej's Guide to Network Programming》Ch.3 & Ch.5.1"
  - "《Computer Networking: A Top-Down Approach》Ch.4.3"
prerequisites:
  - "[[NET-01_Beej网络心智SOCK_STREAM_DGRAM与字节序]]"
status: todo
estimated_minutes: 45
tags:
  - network
  - ipv6
  - getaddrinfo
  - sockaddr
  - beej
---

# NET-02：NET-02：IPv4/IPv6 双栈、addrinfo 与 showip 实战

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底告别硬编码 IPv4 `sockaddr_in` 与废弃 `gethostbyname()` 的老旧写法，深入理解四大 `sockaddr` 结构体的 C 语言多态对齐布局，并用现代 C++20 RAII 实现协议无关（IPv4/IPv6 双栈通吃）的 `showip` 地址解析器。
> - **跨课关联**：[[NET-11_DNS解析HTTP报文状态机与TLS握手]] · [[CPP-15_RAII资源获取即初始化与异常栈展开]]
> - **上一课**：[[NET-01_Beej网络心智SOCK_STREAM_DGRAM与字节序]] ｜ **下一课**：[[NET-03_Socket全链路调用与SO_REUSEADDR复用]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

翻开 20 年前的网络编程教材，几乎所有代码都在手填 `struct sockaddr_in` 并调用 `gethostbyname()`。但在今天的生产环境中，这种写法会立刻引爆三个大雷：
1. **痛点 1（写死 IPv4 导致在双栈/IPv6 环境瘫痪）**：把 `AF_INET` 和 `sockaddr_in` 硬编码在业务代码里，一旦部署到移动蜂窝网（NAT64/IPv6-only）或 Kubernetes 双栈集群，想要支持 IPv6 就得把所有网络层代码推倒重写。
2. **痛点 2（C 语言没有继承，一个 `connect()` 怎么同时收 IPv4 和 IPv6 地址？）**：`bind()`、`connect()`、`accept()` 的函数签名固定接收 `struct sockaddr*`。但 IPv4 地址结构体占 **16 字节**，IPv6 地址结构体却占 **28 字节**！如果直接定义 `struct sockaddr peer;` 去接 `accept()` 的客户端地址，一旦有 IPv6 客户端连上来，内核写入 28 字节就会**直接写穿 16 字节的栈变量（Stack Buffer Overflow）**！
3. **痛点 3（`gethostbyname()` 多线程并发崩溃）**：老式 `gethostbyname()` 返回指向静态全局缓冲区的指针，多个线程同时解析域名会互相覆盖内存，而且完全不支持 IPv6 `AAAA` 记录。

**现代 POSIX 网络编程用“一套多态结构体家族 + 一个统一查询入口 `getaddrinfo()`”彻底解决了上述痛点**：
- **首字段对齐实现 C 风格多态**：所有地址结构体（`sockaddr`、`sockaddr_in`、`sockaddr_in6`、`sockaddr_storage`）的**前 2 个字节永远是 `sa_family`（地址族标签：`AF_INET=2`、`AF_INET6=10`）**；接收未知对端地址时一律用 **128 字节的 `sockaddr_storage` 大容器**兜底，读出前 2 字节后再安全转型。
- **用 `getaddrinfo()` 统一承担地址组装**：你不再需要手动调用 `htons(port)` 或 `inet_pton()` 填结构体，只需传入域名/IP 字符串、服务名 端口字符串和 `hints` 期望，它就会在堆上生成一条排好序的 IPv6/IPv4 候选链表。

> [!summary] ⚡ 核心结论
> 1. **四大地址结构体尺寸与职责**：`sockaddr`（16B，仅作函数指针形参类型，**绝不能实例化用来收数据**）、`sockaddr_in`（16B，IPv4 专用）、`sockaddr_in6`（28B，IPv6 专用）、`sockaddr_storage`（128B，64 位对齐，**接收 `accept` `recvfrom` 对端地址的唯一安全容器**）。
> 2. **唯一现代解析入口 `getaddrinfo()`**：线程安全，一站式完成 `/etc/hosts` 检索、DNS `A` `AAAA` 双栈查询、`/etc/services` 端口映射（如 `"https"` → `443`）以及 RFC 6724 地址优先级排序。
> 3. **RAII 内存铁律与专属报错**：`getaddrinfo()` 成功后在堆上分配链表，必须配对调用 `freeaddrinfo(res)`（C++ 中用 `std::unique_ptr` 自定义删除器托管）；失败时返回非零错误码，**必须用 `gai_strerror(rc)` 打印，不能用 `perror` `errno`**。
> 4. **同步阻塞红线**：`getaddrinfo()` 进行 DNS 查询时会**同步阻塞当前线程**（甚至长达数秒），单线程 `epoll` 事件循环内严禁直接对域名调用；若确定输入是纯数字 IP，务必在 `hints.ai_flags` 加上 **`AI_NUMERICHOST`** 彻底禁用 DNS 网络请求。

---

## 二、核心原理分步讲透

### 2.1 四大 `sockaddr` 结构体的内存对齐与 C 语言多态原理

为什么 `bind(int sockfd, const struct sockaddr *addr, socklen_t addrlen)` 能用同一个函数签名通吃 IPv4（16B）、IPv6（28B）甚至本地 Unix 域套接字 `sockaddr_un`（110B）？

秘密在于：**所有地址结构体的偏移 `0..1`（前 2 个字节）都严格对齐存放 `uint16_t` 类型的地址族编号（Address Family）**！

```mermaid
flowchart TB
    subgraph POLY["四大 Socket 地址结构体内存布局对齐图 (Linux x86-64)"]
        direction TB
        S0["struct sockaddr (总长 16 字节) —— 仅作 API 通用指针类型基类\n[0..1]: sa_family (2B) | [2..15]: sa_data[14] (14B 原始占位)"]
        S4["struct sockaddr_in (总长 16 字节) —— IPv4 专用\n[0..1]: sin_family=AF_INET(2) | [2..3]: sin_port(2B 大端) | [4..7]: sin_addr(4B 大端) | [8..15]: sin_zero[8](8B 填充凑齐16B)"]
        S6["struct sockaddr_in6 (总长 28 字节) —— IPv6 专用\n[0..1]: sin6_family=AF_INET6(10) | [2..3]: sin6_port(2B) | [4..7]: flowinfo(4B) | [8..23]: sin6_addr(16B) | [24..27]: scope_id(4B)"]
        SS["struct sockaddr_storage (总长 128 字节) —— 双栈通用接收容器\n[0..1]: ss_family (2B) | [2..127]: 126B 填充与 8 字节对齐空间 (足以装下 28B 的 IPv6 和 110B 的 Unix Socket)"]
    end
```

| 结构体名称 | `sizeof` 大小 | 偏移 `0..1` (2B) | 偏移 `2..3` (2B) | 偏移 `4..7` (4B) | 偏移 `8..` 后续布局 | 工程使用规范 |
| :--- | :---: | :---: | :---: | :---: | :--- | :--- |
| **`sockaddr`** | **16 B** | `sa_family` | `sa_data[0..1]` | `sa_data[2..5]` | `sa_data[6..13]` | **只用于指针强转 `(sockaddr*)`**，绝不在栈上定义它去接数据！ |
| **`sockaddr_in`** | **16 B** | `sin_family` (`AF_INET`) | `sin_port` (大端) | `sin_addr` (4B IPv4) | `sin_zero[8]` (凑够 16B) | 手动操作或转型读取 IPv4 地址与端口 |
| **`sockaddr_in6`** | **28 B** | `sin6_family` (`AF_INET6`) | `sin6_port` (大端) | `sin6_flowinfo` | `sin6_addr` (16B) + `scope_id` (4B) | 手动操作或转型读取 IPv6 地址与端口 |
| **`sockaddr_storage`** | **128 B** | `ss_family` | 内部填充区 | 内部填充区 | 充裕空间至 128B | **`accept()` `recvfrom()` `getsockname()` 接收地址唯一标准写法** |

当内核或你的代码拿到一个 `sockaddr* ptr`（或 `sockaddr_storage ss`）时，标准的多态分派步骤永远是：
1. **先看前 2 字节标签**：读取 `ptr->sa_family`（或 `ss.ss_family`）。
2. **按标签安全向下转型**：
   - 若等于 `AF_INET`（2），则转型为 `reinterpret_cast<sockaddr_in*>(ptr)`，读取 4 字节的 `sin_addr` 和 `sin_port`。
   - 若等于 `AF_INET6`（10），则转型为 `reinterpret_cast<sockaddr_in6*>(ptr)`，读取 16 字节的 `sin6_addr` 和 `sin6_port`。

### 2.2 `getaddrinfo()` 工作流与 `struct addrinfo` 链表结构

`getaddrinfo()` 的函数原型非常简洁：
```cpp
int getaddrinfo(const char *node,          // 域名("example.com")、数字IP("10.0.0.1") 或 nullptr(配合 AI_PASSIVE)
                const char *service,       // 端口号字符串("8080") 或 服务名("http" / "https")
                const struct addrinfo *hints, // 输入过滤条件（你期望什么样的地址）
                struct addrinfo **res);    // 输出参数：返回堆上分配的候选地址单向链表头指针
```

为什么它返回的是一个**链表（Linked List）**而不是单个地址？
1. **双栈多宿主（Multi-homing）**：一个域名（甚至本机 `localhost`）通常同时拥有 IPv6 地址（`::1`）和 IPv4 地址（`127.0.0.1`），大型网站还会配置多个负载均衡 A/AAAA 记录。
2. **协议无关连接循环**：客户端拿到 `res` 链表后，用 `for (auto* p = res; p != nullptr; p = p->ai_next)` 依次尝试 `socket(p->ai_family, p->ai_socktype, p->ai_protocol)` 和 `connect(fd, p->ai_addr, p->ai_addrlen)`，连上任意一个就跳出循环——**你的连接代码从此一行 `if (IPv4/IPv6)` 都不用写**！

```mermaid
flowchart TD
    H["输入 hints\nai_family = AF_UNSPEC\nai_socktype = SOCK_STREAM"] --> G["调用 getaddrinfo(\n'localhost', '80', &hints, &res)"]
    G --> N1["链表节点 1 (addrinfo)\nai_family = AF_INET6\nai_addrlen = 28\nai_addr -> sockaddr_in6 (::1:80)"]
    N1 -->|"ai_next"| N2["链表节点 2 (addrinfo)\nai_family = AF_INET\nai_addrlen = 16\nai_addr -> sockaddr_in (127.0.0.1:80)"]
    N2 -->|"ai_next"| NULL_NODE["nullptr\n(用完后必须调用 freeaddrinfo(res) 整条释放)"]
```

### 2.3 `hints` 过滤器的 5 个高频字段与标志位详解

调用 `getaddrinfo()` 前，**必须先将 `hints` 结构体零初始化（`addrinfo hints{};`）**，然后按需填写以下字段：

| `hints` 字段 `ai_flags` 标志 | 可选值与含义 | 为什么这么设？（不设会有什么坑？） |
| :--- | :--- | :--- |
| **`hints.ai_family`** | `AF_UNSPEC` `AF_INET` `AF_INET6` | 设为 **`AF_UNSPEC`** 让系统同时返回 IPv4 与 IPv6，实现真正的双栈兼容 |
| **`hints.ai_socktype`** | `SOCK_STREAM` (TCP) `SOCK_DGRAM` (UDP) | **必填！** 若保持为 `0`，同一个 IP 会按 TCP、UDP、RAW **重复返回 3 个节点** |
| **`AI_PASSIVE`**（标志位） | 配合 `node = nullptr` 使用 | **服务端 `bind()` 必用**：自动填入通配监听地址 `0.0.0.0` (`INADDR_ANY`) 或 `::` (`in6addr_any`) |
| **`AI_NUMERICHOST`**（标志位） | 强制将 `node` 当作纯数字 IP 解析 | **高并发防阻塞神器**：彻底禁止发起 DNS 网络请求，若传入域名直接报错返回，耗时 < 1 微秒 |
| **`AI_ADDRCONFIG`**（标志位） | 仅返回本机网卡实际配置了路由的地址族 | 防止在纯 IPv4 机器上返回无法连通的外部 IPv6 地址，避免无谓的 `connect` 失败尝试 |

> [!note]- 🔎 进阶拓展：Happy Eyeballs (RFC 8305) 与对偶函数 `getnameinfo()`
> - **Happy Eyeballs 双栈竞速算法**：当 `getaddrinfo()` 返回了 IPv6 和 IPv4 两个地址时，如果客户端老老实实先阻塞 `connect()` IPv6，万一用户家里路由器 IPv6 配置坏了（黑洞丢包），要苦等几十秒超时才能退回 IPv4。现代浏览器和网关实现了 RFC 8305 Happy Eyeballs：先发 IPv6 `SYN`，同时启动一个 **250ms 定时器**；若 250ms 内没握手成功，立即并行发起 IPv4 `connect()`，谁先连上就用谁，另一个直接 `close()`。
> - **不用写 `if (AF_INET)` 的反向格式化函数 `getnameinfo()`**：如果你想把一个 `sockaddr_storage` 直接转成 IP 字符串和端口字符串，又不想写 `if (AF_INET) ... else if (AF_INET6)` 分支，可以直接调用：
>   ```cpp
>   char host[NI_MAXHOST]{}, serv[NI_MAXSERV]{};
>   getnameinfo(reinterpret_cast<const sockaddr*>(&ss), ss_len,
>               host, sizeof(host), serv, sizeof(serv),
>               NI_NUMERICHOST | NI_NUMERICSERV); // 铁律：必须加这两个 NUMERIC 标志，否则会发反向 DNS PTR 查询阻塞线程！
>   ```

---

## 本章用到的头文件、API 与命令参数逐项拆解

> [!note] 本节只讲本章实际出现的头文件、结构体、API、宏与命令；`getaddrinfo` 与 `sockaddr*` 在 Linux POSIX 与 Windows Winsock2 下语义基本一致，差异处已标注。基础接口见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `getaddrinfo`（协议无关的地址解析）
把主机名或 IP 与服务名或端口解析为 `addrinfo` 链表，兼容 IPv4 与 IPv6 双栈。
```cpp
#include <netdb.h> // POSIX；Windows 见 <ws2tcpip.h>
addrinfo hints{}, *res = nullptr;
hints.ai_family = AF_UNSPEC;
hints.ai_socktype = SOCK_STREAM;
int rc = getaddrinfo("localhost", "https", &hints, &res); // rc == 0 成功
```
`node` 可为 `nullptr`（配 `AI_PASSIVE` 得到 `0.0.0.0` `::`）。**成功返回 `0`；失败返回非零 `EAI_*` 错误码**（如 `EAI_NONAME=-2`），仅 `EAI_SYSTEM` 时才看 `errno`。`hints` 必须 `{}` 全零初始化；`AI_NUMERICHOST` 可禁止发 DNS 包防止阻塞。

### `freeaddrinfo` 与 `gai_strerror`
`freeaddrinfo(res)`（`<netdb.h>`，Windows `<ws2tcpip.h>`）释放 `getaddrinfo` 在堆上分配的整条链表，推荐立刻交给 `std::unique_ptr<addrinfo, decltype(&freeaddrinfo)>` 托管防泄漏。`gai_strerror(rc)` 把非零 `EAI_*` 错误码翻译成可读文本；切勿用 `strerror(rc)` 或 `perror()` 解释 `getaddrinfo` 返回值。

### `getnameinfo`（通用反向地址格式化）
```cpp
#include <netdb.h> // POSIX
int rc = getnameinfo(sa, salen, host, sizeof(host), serv, sizeof(serv),
                     NI_NUMERICHOST | NI_NUMERICSERV);
```
成功返回 `0`，失败返回 `EAI_*`。务必传 `NI_NUMERICHOST | NI_NUMERICSERV`，否则会发起反向 DNS PTR 查询阻塞线程。

### `sockaddr` `sockaddr_in` `sockaddr_in6` `sockaddr_storage`
来自 `<sys/socket.h>` `<netinet/in.h>`（Windows `<ws2tcpip.h>`）。`sockaddr`（16B 通用基类）、`sockaddr_in`（16B IPv4）、`sockaddr_in6`（28B IPv6）、`sockaddr_storage`（128B 对齐通用大容器），四者首字段 `*_family` 偏移均为 `0`。接 `accept` `recvfrom` 对端地址**一律用 `sockaddr_storage`**，切忌用 `sockaddr` 接 IPv6。

### `inet_pton` `inet_ntop` `htons` `ntohs`
已在 [[NET-01_Beej网络心智SOCK_STREAM_DGRAM与字节序]] 讲解；本章用 `INET6_ADDRSTRLEN`（46）兼容 IPv6 文本缓冲，`inet_pton` 返回 `1` 成功、`0` 非法、`-1` 地址族错，`inet_ntop` 失败返回 `nullptr`。

### `offsetof` `std::memcpy` `std::unique_ptr` `std::string_view`
- `offsetof(Type, member)`（`<cstddef>`）：编译期计算标准布局结构体成员字节偏移。
- `std::memcpy(dst, src, n)`（`<cstring>`）：按字节拷贝不重叠内存，严格别名安全；重叠内存改用 `std::memmove`。
- `std::unique_ptr<T, Deleter>`（`<memory>`，C++11）：配合自定义删除器（如 `&freeaddrinfo`）自动释放资源，`res.get()` 借用裸指针不移交所有权。
- `std::string_view`（`<string_view>`，C++17）：零拷贝只读视图，不保证以 `'\0'` 结尾，不能直接传给要求 C 字符串的 `getaddrinfo`。

### 编译与 `showip` 实测命令
```bash
mkdir -p ~/cs-lab/net-02 && cd ~/cs-lab/net-02
g++ -std=c++20 -O2 -Wall -Wextra exp1_sockaddr_layout.cpp -o exp1_layout && ./exp1_layout
g++ -std=c++20 -O2 -Wall -Wextra exp2_showip.cpp -o showip
./showip localhost https
./showip --passive 8080
./showip 2001:db8::8888 9000 --numeric
./showip example.com 80 --numeric
```
- `mkdir -p` 与 `&&` 含义同 NET-01；本课代码亦兼容 `-std=c++17`，Windows MinGW 需额外链接 `-lws2_32` 并调 `WSAStartup`。
- `./showip localhost https`：验证 `/etc/hosts` 与 `/etc/services`（映射到 `443`）双栈解析，顺序受 `/etc/gai.conf` 影响。
- `--passive`、`--numeric` 为本实验自定义 CLI 参数：前者触发 `node=nullptr` 与 `AI_PASSIVE` 返回通配地址 `0.0.0.0` 与 `::`；后者触发 `AI_NUMERICHOST`，纯数字 IPv6 立即成功，域名零发包报 `rc=-2`。

---

## 三、动手实践：分步拆解与可运行实验

我们将本课的动手实验拆成 **2 个由浅入深的独立实验**：
- **实验 1**：用 `sizeof` 与 `offsetof` 扒开四大 `sockaddr*` 结构体的真实内存布局，并演示如何用 128 字节的 `sockaddr_storage` 多态容器安全承接并解码 IPv6 地址。
- **实验 2**：编写现代 C++20 版的 `showip.cpp`（利用 `std::unique_ptr` 自动释放 `addrinfo` 链表），分步验证 `localhost` 双栈解析、被动通配地址 `AI_PASSIVE` 以及零 DNS 阻塞的 `AI_NUMERICHOST`。

### 3.1 实验 1：四大 `sockaddr` 结构体内存对齐与 `sockaddr_storage` 多态分派

#### 步骤 1：创建实验目录并编写 `exp1_sockaddr_layout.cpp`

**这一步干什么**：验证 `sockaddr`、`sockaddr_in`、`sockaddr_in6`、`sockaddr_storage` 的字节尺寸与首字段 `family` 偏移量，并模拟内核往 `sockaddr_storage` 写入一个 28 字节的 IPv6 地址，再通过多态指针分派解码出来。

```bash
mkdir -p ~/cs-lab/net-02 && cd ~/cs-lab/net-02
```

将以下代码保存为 `exp1_sockaddr_layout.cpp`：

```cpp
// 文件名：exp1_sockaddr_layout.cpp
#include <arpa/inet.h>
#include <cstddef> // offsetof
#include <cstring> // std::memcpy
#include <iostream>
#include <netinet/in.h>
#include <sys/socket.h>

// 模拟通用多态地址打印函数：只接收基类指针 const sockaddr*
void print_any_sockaddr(const sockaddr* sa) {
    char ip_buf[INET6_ADDRSTRLEN]{};
    // 第一步：读取前 2 个字节的 sa_family 标签
    if (sa->sa_family == AF_INET) {
        const auto* sin = reinterpret_cast<const sockaddr_in*>(sa);
        inet_ntop(AF_INET, &sin->sin_addr, ip_buf, sizeof(ip_buf));
        std::cout << "[Polymorphic Dispatch -> IPv4] " << ip_buf
                  << ":" << ntohs(sin->sin_port) << "\n";
    } else if (sa->sa_family == AF_INET6) {
        const auto* sin6 = reinterpret_cast<const sockaddr_in6*>(sa);
        inet_ntop(AF_INET6, &sin6->sin6_addr, ip_buf, sizeof(ip_buf));
        std::cout << "[Polymorphic Dispatch -> IPv6] [" << ip_buf
                  << "]:" << ntohs(sin6->sin6_port) << "\n";
    }
}

int main() {
    // 1. 验证四大结构体的字节大小
    std::cout << "sizeof(sockaddr)         = " << sizeof(sockaddr)         << " B (仅够装 IPv4，装不下 IPv6!)\n";
    std::cout << "sizeof(sockaddr_in)      = " << sizeof(sockaddr_in)      << " B\n";
    std::cout << "sizeof(sockaddr_in6)     = " << sizeof(sockaddr_in6)     << " B\n";
    std::cout << "sizeof(sockaddr_storage) = " << sizeof(sockaddr_storage) << " B (安全通用大容器)\n\n";

    // 2. 验证四大结构体的 family 字段是否全部严格位于偏移 0
    std::cout << "offsetof family: sockaddr=" << offsetof(sockaddr, sa_family)
              << ", sockaddr_in=" << offsetof(sockaddr_in, sin_family)
              << ", sockaddr_in6=" << offsetof(sockaddr_in6, sin6_family)
              << ", sockaddr_storage=" << offsetof(sockaddr_storage, ss_family) << "\n\n";

    // 3. 模拟 accept()/recvfrom() 收到一个 28 字节的 IPv6 地址，存入 128B 的 sockaddr_storage
    sockaddr_storage peer_storage{};
    {
        sockaddr_in6 v6{};
        v6.sin6_family = AF_INET6;
        v6.sin6_port   = htons(443);
        inet_pton(AF_INET6, "2001:db8:85a3::8a2e:370:7334", &v6.sin6_addr);
        std::memcpy(&peer_storage, &v6, sizeof(v6)); // 内核将 28 字节拷入 peer_storage
    }

    // 4. 将 sockaddr_storage 强转为通用基类指针 const sockaddr* 交给业务函数多态解析
    print_any_sockaddr(reinterpret_cast<const sockaddr*>(&peer_storage));
    return 0;
}
```

#### 步骤 2：编译并运行实验 1

**这一步干什么**：编译并运行 `exp1_sockaddr_layout.cpp`，检查四大结构体的字节尺寸与多态分派结果。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_sockaddr_layout.cpp -o exp1_layout && ./exp1_layout
```

- **预期输出与关键字段解读**：
  ```text
  sizeof(sockaddr)         = 16 B (仅够装 IPv4，装不下 IPv6!)
  sizeof(sockaddr_in)      = 16 B
  sizeof(sockaddr_in6)     = 28 B
  sizeof(sockaddr_storage) = 128 B (安全通用大容器)

  offsetof family: sockaddr=0, sockaddr_in=0, sockaddr_in6=0, sockaddr_storage=0

  [Polymorphic Dispatch -> IPv6] [2001:db8:85a3::8a2e:370:7334]:443
  ```
  输出清晰证实：`sockaddr` 只有 16B，而 `sockaddr_in6` 有 28B；四大结构体的 `family` 偏移全为 `0`，因此用 128B 的 `sockaddr_storage` 接数据再转 `sockaddr*` 分派，既绝对不会越界，又实现了协议无关的多态解耦！

---

### 3.2 实验 2：现代 C++20 RAII 版 `showip` 与三大模式实战验证

#### 步骤 1：编写 `exp2_showip.cpp`

**这一步干什么**：实现《Beej 网络编程指南》中最经典的 `showip` 工具，并用 C++20 `std::unique_ptr<addrinfo, decltype(&freeaddrinfo)>` 自动管理链表释放；同时在代码中支持 `--passive`（测试服务端通配绑定）和 `--numeric`（测试纯数字零 DNS 解析）模式。

将以下代码保存为 `exp2_showip.cpp`：

```cpp
// 文件名：exp2_showip.cpp
#include <arpa/inet.h>
#include <cstring>
#include <iostream>
#include <memory>       // std::unique_ptr
#include <netdb.h>      // addrinfo, getaddrinfo, freeaddrinfo, gai_strerror
#include <string_view>
#include <sys/socket.h>

int main(int argc, char* argv[]) {
    if (argc < 2) {
        std::cerr << "Usage:\n"
                  << "  " << argv[0] << " <hostname_or_ip> [service_or_port] [--numeric]\n"
                  << "  " << argv[0] << " --passive [service_or_port]\n";
        return 1;
    }

    const bool is_passive = (std::string_view(argv[1]) == "--passive");
    const bool is_numeric = (argc >= 4 && std::string_view(argv[3]) == "--numeric");
    const char* node      = is_passive ? nullptr : argv[1];
    const char* service   = (argc >= 3) ? argv[2] : "80";

    // 1. 构造 hints 过滤器：必须使用 {} 零初始化所有字段！
    addrinfo hints{};
    hints.ai_family   = AF_UNSPEC;   // 同时接受 IPv4 (AF_INET) 与 IPv6 (AF_INET6)
    hints.ai_socktype = SOCK_STREAM; // 仅查询 TCP 流式套接字，避免同一 IP 重复返回 3 次
    if (is_passive) {
        hints.ai_flags |= AI_PASSIVE;     // 服务端被动监听通配地址 (0.0.0.0 / ::)
    }
    if (is_numeric) {
        hints.ai_flags |= AI_NUMERICHOST; // 强制纯数字 IP 解析，严禁发出任何 DNS 网络包！
    }

    // 2. 调用 getaddrinfo 解析地址，并用 unique_ptr 立即接管生命周期
    addrinfo* raw_res = nullptr;
    if (int rc = getaddrinfo(node, service, &hints, &raw_res); rc != 0) {
        std::cerr << "getaddrinfo failed: " << gai_strerror(rc) << " (rc=" << rc << ")\n";
        return 2;
    }
    std::unique_ptr<addrinfo, decltype(&freeaddrinfo)> res(raw_res, &freeaddrinfo);

    // 3. 遍历 addrinfo 单向链表，根据 ai_family 多态提取 IP 与端口
    std::cout << "Resolved results for node=" << (node ? node : "nullptr(AI_PASSIVE)")
              << ", service=" << service << ":\n";

    char ipstr[INET6_ADDRSTRLEN]{};
    for (const addrinfo* p = res.get(); p != nullptr; p = p->ai_next) {
        const void* addr_ptr = nullptr;
        const char* ver_tag  = nullptr;
        uint16_t port        = 0;

        if (p->ai_family == AF_INET) {
            const auto* ipv4 = reinterpret_cast<const sockaddr_in*>(p->ai_addr);
            addr_ptr = &(ipv4->sin_addr);
            port     = ntohs(ipv4->sin_port);
            ver_tag  = "IPv4";
        } else if (p->ai_family == AF_INET6) {
            const auto* ipv6 = reinterpret_cast<const sockaddr_in6*>(p->ai_addr);
            addr_ptr = &(ipv6->sin6_addr);
            port     = ntohs(ipv6->sin6_port);
            ver_tag  = "IPv6";
        } else {
            continue;
        }

        inet_ntop(p->ai_family, addr_ptr, ipstr, sizeof(ipstr));
        std::cout << "  -> [" << ver_tag << " | ai_addrlen=" << p->ai_addrlen << "B] "
                  << ipstr << " (port " << port << ")\n";
    }
    return 0; // 函数退出时 res 析构自动调用 freeaddrinfo(raw_res)，零内存泄漏
}
```

#### 步骤 2：编译 `exp2_showip.cpp` 并测试本机双栈与服务名映射

**这一步干什么**：编译生成 `showip`，并传入主机名 `localhost` 和服务名 `https`（验证 `/etc/hosts` 双栈解析与 `/etc/services` 端口映射）。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_showip.cpp -o showip
./showip localhost https
```

- **预期输出与关键字段解读**：
  ```text
  Resolved results for node=localhost, service=https:
    -> [IPv4 | ai_addrlen=16B] 127.0.0.1 (port 443)
    -> [IPv6 | ai_addrlen=28B] ::1 (port 443)
  ```
  （注：根据系统的 `/etc/gai.conf` 配置，`::1` 和 `127.0.0.1` 的先后顺序可能互换。）可以看到 `getaddrinfo` 不仅同时查出了 IPv4（16B）和 IPv6（28B）回环地址，还自动把字符串 `"https"` 转换成了大端端口 `443`！

#### 步骤 3：测试服务端被动监听模式（`--passive` 触发 `AI_PASSIVE`）

**这一步干什么**：验证当 `node = nullptr` 且设置 `AI_PASSIVE` 时，`getaddrinfo` 如何自动生成服务端 `bind()` 所需的全网卡通配地址。

```bash
./showip --passive 8080
```

- **预期输出与关键字段解读**：
  ```text
  Resolved results for node=nullptr(AI_PASSIVE), service=8080:
    -> [IPv4 | ai_addrlen=16B] 0.0.0.0 (port 8080)
    -> [IPv6 | ai_addrlen=28B] :: (port 8080)
  ```
  无需手工写 `INADDR_ANY` 或 `in6addr_any`，`AI_PASSIVE` 直接帮你生成了 `0.0.0.0:8080` 和 `[::]:8080`！

#### 步骤 4：测试 `AI_NUMERICHOST` 防 DNS 阻塞保护

**这一步干什么**：验证加上 `--numeric`（开启 `AI_NUMERICHOST`）后，传入纯数字 IP 立即成功，而一旦传入需要查 DNS 的域名则立即在本地拦截报错（绝不发网络包阻塞线程）。

```bash
./showip 2001:db8::8888 9000 --numeric
./showip example.com 80 --numeric
```

- **预期输出与关键字段解读**：
  ```text
  Resolved results for node=2001:db8::8888, service=9000:
    -> [IPv6 | ai_addrlen=28B] 2001:db8::8888 (port 9000)
  getaddrinfo failed: Name or service not known (rc=-2)
  ```
  第二次调用传入域名 `example.com` 时，因为设置了 `AI_NUMERICHOST`，`getaddrinfo` 耗时 0 毫秒直接在本地拒绝并返回 `EAI_NONAME (-2)`，彻底杜绝了事件循环线程被外部 DNS 拖垮的风险。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：声明 `addrinfo hints;` 忘了零初始化，导致随机报 `ai_flags` 非法错误

```diff
- addrinfo hints;             // ❌ 错误：栈上未初始化的垃圾值污染了 ai_flags 和 ai_canonname 指针！
+ addrinfo hints{};           // ✅ 正确：C++ 值初始化（或 C 语言 memset(&hints, 0, sizeof(hints))）全部清零
  hints.ai_family   = AF_UNSPEC;
  hints.ai_socktype = SOCK_STREAM;
```

- **详细原因说明**：`struct addrinfo` 共有 8 个成员变量，通常我们只手动赋值 `ai_family` 和 `ai_socktype`。如果不加 `{}` 清零，`hints.ai_flags` 和 `hints.ai_protocol` 里会残留栈上的随机垃圾比特位，`getaddrinfo()` 检查到未定义的 flag 位会直接失败并返回 `EAI_BADFLAGS` 或 `EAI_SOCKTYPE`。

### 4.2 踩坑 2：坑位 2：在 `while` 循环里调用 `accept()` `recvfrom()` 时，把 `addr_len` 定义在循环外

```diff
  sockaddr_storage client_addr{};
- socklen_t addr_len = sizeof(client_addr); // ❌ 错误：放在循环外！第 1 个 IPv4 连入后 addr_len 被内核改小成了 16！
  while (running) {
+     socklen_t addr_len = sizeof(client_addr); // ✅ 正确：每次调用前必须重置为 128 字节！
      int cfd = accept(listen_fd, reinterpret_cast<sockaddr*>(&client_addr), &addr_len);
  }
```

- **详细原因说明**：`accept()` 和 `recvfrom()` 的第三个参数 `socklen_t *addrlen` 是一个**值-结果（Value-Result）双向参数**——调用前你通过它告诉内核“我的缓冲区有 128 字节大”；调用返回时，内核会把它**改写成实际对端地址的大小**。如果第 1 个连上来的是 IPv4 客户端，内核会把 `addr_len` 改写成 `16`；下一轮循环如果你不重置回 `128`，此时连上来一个 28 字节的 IPv6 客户端，内核以为你的缓冲区只有 16 字节，就会**把 IPv6 地址后 12 字节直接截断损坏**！

### 4.3 踩坑 3：坑位 3：`getaddrinfo()` 报错时误用 `perror()` 或 `strerror(errno)`，打印出 `"Success"`

```diff
  int rc = getaddrinfo(host, port, &hints, &res);
  if (rc != 0) {
-     perror("getaddrinfo");                                // ❌ 错误：经常打印出荒谬的 "getaddrinfo: Success"
+     std::cerr << "getaddrinfo: " << gai_strerror(rc) << "\n"; // ✅ 正确：使用专属错误码转换函数 gai_strerror(rc)
  }
```

- **详细原因说明**：`getaddrinfo()` 的错误原因（如域名不存在 `EAI_NONAME`、服务名未知 `EAI_SERVICE`）是通过**函数返回值 `rc` 直接返回的负数常量**，在大多数失败分支下它根本不会设置线程的 `errno`。如果此时 `errno` 恰好是 `0`，调用 `perror()` 就会打印出令人哭笑不得的 `"getaddrinfo: Success"`。

---

## 五、自测与面试追问

1. **核心自测**：如果我们在调用 `getaddrinfo("localhost", "80", &hints, &res)` 时，只设置了 `hints.ai_family = AF_UNSPEC;`，却忘了设置 `hints.ai_socktype = SOCK_STREAM;`，返回的链表里会有几个节点？为什么？
2. **面试追问 1**：面试官问：“在一个单线程 Reactor（如 Redis 或 Nginx 风格的单 `epoll_wait` 事件循环）服务器里，如果需要根据客户端请求去连接某个上游域名 `api.partner.com`，能不能直接在事件回调里调用 `getaddrinfo("api.partner.com", ...)`？”
3. **面试追问 2**：当服务端使用 IPv6 套接字绑定了通配地址 `[::]:8080` 后，普通的 IPv4 客户端还能连上这个端口吗？如果能，服务端 `accept()` 拿到的客户端地址长什么样？在写 IP 黑白名单鉴权时有什么安全隐患？

> [!tip]- 💡 点击查看解析
> 1. **未指定 `ai_socktype` 会按传输层协议笛卡尔积展开**：
>    - 如果 `hints.ai_socktype` 为 `0`（不限套接字类型），`getaddrinfo` 会把每个查到的 IP 地址分别按 `SOCK_STREAM`（TCP）、`SOCK_DGRAM`（UDP）、`SOCK_RAW`（原始套接字）各生成一个链表节点。因此 `127.0.0.1` 和 `::1` 会变成 $2 \times 3 = 6$ 个节点！
> 2. **单线程事件循环的 DNS 阻塞大忌与工业级解法**：
>    - **绝对不能直接在 `epoll` 主线程调用！** `getaddrinfo()` 解析外部域名时会在内部发起同步阻塞的 UDP/TCP DNS 询问。一旦 DNS 服务器丢包或网络抖动，`getaddrinfo()` 会卡住主线程 5~30 秒，期间整个 Reactor 无法处理任何其它万级并发连接的心跳和读写，引发全站雪崩。
>    - **工业级三大解法**：① 使用基于非阻塞 UDP + `epoll` 的**异步 DNS 解析库**（如 `c-ares`、Nginx 自研异步 resolver）；② 将 `getaddrinfo()` 任务投递给独立的**后台 DNS 线程池**，解析完成后通过 `eventfd` 通知主 `epoll` 线程；③ 若配置中本来就是数字 IP，强制开启 `AI_NUMERICHOST`。
> 3. **双栈套接字与 IPv4 映射地址（IPv4-mapped IPv6 Address）绕过风险**：
>    - **默认可以连上**：在 Linux 上，内核参数 `net.ipv6.bindv6only` 默认为 `0`（即未开启 `IPV6_V6ONLY`）。此时一个绑定在 `[::]:8080` 的 `AF_INET6` 套接字会同时接管 IPv6 和 IPv4 的 `8080` 端口流量！
>    - **地址形态**：当 IPv4 客户端（如 `192.168.1.50`）连入该 IPv6 套接字时，`accept()` 填入 `sockaddr_storage` 的依然是 28 字节的 `AF_INET6`，但其 IP 地址会被内核包装为 **`::ffff:192.168.1.50`**（前 80 位为 0，接着 16 位为 `0xffff`，最后 32 位为 IPv4 地址）。
>    - **风控鉴权隐患**：如果鉴权代码只拿 `inet_ntop` 出来的字符串去匹配 IPv4 黑名单 `"192.168.1.50"`，攻击者就会因为字符串变成 `"::ffff:192.168.1.50"` 而成功绕过黑名单！正确做法是用 POSIX 宏 `IN6_IS_ADDR_V4MAPPED(&sin6->sin6_addr)` 检查，若为真则提取末尾 4 字节还原为标准 IPv4 再做鉴权，或者显式通过 `setsockopt(..., IPV6_V6ONLY, &on, sizeof(on))` 将 IPv4 与 IPv6 监听 fd 物理隔离。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [易混辨析] 为什么现代网络编程推荐用 `getaddrinfo()` 替代老旧的 `gethostbyname()`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`gethostbyname()` 只支持 IPv4、不可重入且非线程安全（返回静态缓冲区），已经被 POSIX 标记为废弃；`getaddrinfo()` 同时支持 IPv4 与 IPv6、可解析服务名与端口号，并且线程安全。
> - **原理解释**：`getaddrinfo()` 在 Linux 下位于 `<sys/types.h>` `<sys/socket.h>` `<netdb.h>`，在 Windows 下位于 `<ws2tcpip.h>`。它返回的是一个 `struct addrinfo` 链表（可能同时包含 IPv6 和 IPv4 地址结果），程序可以按顺序逐个尝试 `socket()` + `connect()` 或 `bind()`，天然兼容双栈环境。
> - **常见误区**：只取 `getaddrinfo()` 返回链表的第一个节点就结束，忽略了第一个地址（比如 IPv6）连接失败时应该继续遍历 `p->ai_next` 回退尝试后续地址。

### 2. [基础必答] 调用完 `getaddrinfo()` 之后，为什么必须调用 `freeaddrinfo(res)`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：因为 `getaddrinfo()` 在堆上动态分配了整条 `addrinfo` 结果链表及其内部的 `ai_addr` `ai_canonname` 等内存，不调用 `freeaddrinfo()` 会导致内存泄漏。
> - **原理解释**：在 C++ 中可以把返回指针交给带自定义删除器的 `std::unique_ptr<addrinfo, decltype(&freeaddrinfo)>`（`<memory>`）管理，做到 RAII 自动释放，避免中间 `return` 或抛异常时漏释放。注意：如果 `getaddrinfo()` 返回非 `0` 错误码（用 `gai_strerror(rc)` 打印原因，不能用 `errno` `perror`），则不应再对未初始化的 `res` 调 `freeaddrinfo`。
> - **常见误区**：用 `free(res)` 或 `delete res` 手动释放；这样不仅漏释放链表后续节点，还可能与库内分配器不匹配引发崩溃。

### 3. [基础必答] `inet_pton()` 和 `inet_ntop()` 是干什么的？相比旧函数 `inet_ntoa()` 好在哪里？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`inet_pton` 把文本 IP（presentation）转成二进制网络序地址（network），`inet_ntop` 做相反转换；它们同时支持 `AF_INET`（IPv4）和 `AF_INET6`（IPv6），且线程安全。
> - **原理解释**：Linux 下声明在 `<arpa/inet.h>`，Windows 下声明在 `<ws2tcpip.h>`。旧函数 `inet_ntoa()` 只支持 IPv4 且返回一个指向内部静态缓冲区的 `char*`，多线程同时调用或连续两次传给 `printf` 时，后一次结果会直接覆盖前一次。`inet_ntop()` 要求调用方自己传入输出缓冲区（大小用 `INET_ADDRSTRLEN` 或 `INET6_ADDRSTRLEN`），彻底消除了覆盖竞态。
> - **常见误区**：把 `inet_pton()` 的返回值当成 `0` 表示成功；实际上 `inet_pton()` 返回 **`1` 表示成功**，`0` 表示输入文本不是合法 IP，`-1` 表示地址族不支持或其他错误。

### 4. [机制追问] 在服务端调用 `getaddrinfo()` 时，设置 `hints.ai_flags = AI_PASSIVE` 有什么作用？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：当 `node` 参数传 `nullptr` 且设置了 `AI_PASSIVE` 时，`getaddrinfo()` 会填充通配监听地址（IPv4 的 `0.0.0.0` 或 IPv6 的 `::`），表示绑定本机所有网卡以接受外部连接。
> - **原理解释**：如果不设 `AI_PASSIVE` 而 `node` 仍传 `nullptr`，函数返回的则是本地回环地址（`127.0.0.1` 或 `::1`），那样服务端启动后只有本机能连上，外部机器全部被拒。另外使用 `hints` 前必须先用 `memset(&hints, 0, sizeof(hints))` 或 `addrinfo hints{};` 全部清零。
> - **常见误区**：把 `AI_PASSIVE` 标志同时传给客户端发起 `connect()`；客户端应指定具体目标域名或 IP 并把 `ai_flags` 留 `0`。

### 5. [基础必答] IPv4 和 IPv6 的地址长度、通配地址和本地回环地址分别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：IPv4 是 32 位（4 字节），通配 `0.0.0.0`、回环 `127.0.0.1`；IPv6 是 128 位（16 字节），通配 `::`、回环 `::1`。
> - **原理解释**：在结构体上，IPv4 使用 `struct sockaddr_in`，IPv6 使用 `struct sockaddr_in6`；写地址无关代码时常先用足够大的 `struct sockaddr_storage` 接收 `accept()` 或 `recvfrom()` 输出的对端地址，再按 `ss_family` 分支转换成 `sockaddr_in*` 或 `sockaddr_in6*`。
> - **常见误区**：直接把 `struct sockaddr` 定义成栈变量传给 `accept()` 去存 IPv6 地址；`sockaddr` 只有 16 字节，装不下 28 字节的 `sockaddr_in6` 会导致地址被截断。

## 六、本课通关打卡

- [ ] 已跑通 `exp1_sockaddr_layout.cpp`，能准确说出 `sockaddr`（16B）、`sockaddr_in`（16B）、`sockaddr_in6`（28B）、`sockaddr_storage`（128B）的大小及首字段 2B `family` 多态原理。
- [ ] 已跑通 `exp2_showip.cpp` 的三种模式（`localhost https`、`--passive 8080`、`--numeric`），并掌握用 `std::unique_ptr` 托管 `freeaddrinfo`。
- [ ] 牢记三大防坑铁律：`hints{}` 必须零初始化、`accept` 循环内每轮重置 `addr_len = sizeof(sockaddr_storage)`、报错必须用 `gai_strerror(rc)`。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-01_Beej网络心智SOCK_STREAM_DGRAM与字节序]]
- **下一课**：[[NET-03_Socket全链路调用与SO_REUSEADDR复用]]
- **进度打勾**：[[00_学习总控台(MOC)#06. 计算机网络与《Beej 网络编程指南》（11 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

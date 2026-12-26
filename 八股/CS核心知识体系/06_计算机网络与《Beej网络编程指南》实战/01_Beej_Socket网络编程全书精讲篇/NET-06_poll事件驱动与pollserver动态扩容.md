---
id: NET-06
title: "NET-06：poll 事件驱动与 pollserver 动态扩容"
aliases:
  - NET-06
  - poll多路复用
  - pollserver动态数组
module: "06_计算机网络与《Beej网络编程指南》实战"
source_books:
  - "《Beej's Guide to Network Programming》Ch.7.2"
  - "《UNIX Network Programming Vol.1》Ch.6.10"
prerequisites:
  - "[[NET-05_非阻塞IO_select与多人广播聊天室]]"
status: todo
estimated_minutes: 45
tags:
  - network
  - poll
  - io-multiplexing
  - beej
  - event-loop
---

# NET-06：NET-06：poll 事件驱动与 pollserver 动态扩容

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底搞懂 `poll()` 如何通过 `struct pollfd` 动态数组打破 `select()` 的 1024 连接硬上限、省去双表备份拷贝，并学会用 `std::vector<pollfd>` + $O(1)$ Swap-and-Pop（尾元素覆盖删除）构建动态扩容的多人广播服务器。
> - **跨课关联**：[[NET-08_Linux_epoll_LT与ET及Reactor架构]] · [[CPP-03_隐式转换整数提升与混合符号比较坑]]
> - **上一课**：[[NET-05_非阻塞IO_select与多人广播聊天室]] ｜ **下一课**：[[NET-07_TCP短写sendall分帧与pack754序列化]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 上一课的 `select()` 留下了哪三个让人抓狂的痛点？

在 [[NET-05_非阻塞IO_select与多人广播聊天室]] 中，我们用 `select()` 写出了单线程聊天室，但它有三个致命的工程缺陷：
1. **1024 硬上限紧箍咒（`FD_SETSIZE`）**：因为 `fd_set` 是写死 1024 个 bit 的定长位图，只要进程打开的第 1025 个描述符数值 `>= 1024`，`FD_SET` 就会直接越界写穿栈内存！
2. **输入与输出混在同一个位图里，逼你每轮重新备份**：内核为了省一个参数，直接把就绪结果覆盖写回你传入的 `read_fds`，导致你每轮循环都得写 `read_fds = master` 重新抄一遍名单。
3. **稀疏描述符下的浪费扫描**：哪怕当前只有 2 个连接在线（`fd = 3` 和 `fd = 900`），`select()` 也逼着内核和你的用户态代码从 `0` 一格格空扫到 `900`！

### 1.2 核心设计直觉：把“死板的 1024 格打孔卡”换成“按需加页的活页登记簿”

`poll()` 的设计思路非常干脆——**彻底抛弃以 `fd` 数值做下标的定长位图，改用调用者自己在堆上分配的 `struct pollfd` 动态数组**：
- **来多少人加多少行（打破 1024 天花板）**：当前有 3 个连接，数组就只存 3 个元素；来 5000 个连接，`std::vector<pollfd>` 自动扩容到 5000 个元素，上限只受操作系统 `ulimit -n` 制约。
- **“我关心的（`events`）”与“内核回执的（`revents`）”分栏填写**：每个数组元素里既有输入栏 `events`，又有专门的输出栏 `revents`。内核只往 `revents` 盖章，绝不涂改你的 `events`，从此彻底告别 `master` 双表备份！

> [!summary] ⚡ 核心结论
> 1. **突破 1024 硬上限**：`poll(struct pollfd *fds, nfds_t nfds, int timeout_ms)` 由用户态传入动态数组指针与元素个数，彻底摆脱 `FD_SETSIZE` 限制。
> 2. **输入输出字段严格分离**：`events`（用户只写，指定监控哪些事件）与 `revents`（内核只写，回填本轮实际发生了哪些事件）互不干扰，循环内无需重置 `events`，超时参数 `timeout_ms` 也是纯值传递（单位毫秒），无需像 `timeval` 那样每轮重建。
> 3. **$O(1)$ Swap-and-Pop 尾覆盖删除**：当下标 `i` 的客户端断开时，因为监控数组不要求顺序，直接执行 `pfds[i] = pfds.back(); pfds.pop_back();` 即可在 $O(1)$ 时间内删掉它；注意删除后**本轮绝不能执行 `++i`**，以便下一轮原地检查刚从队尾搬过来的那个元素。
> 4. **`poll()` 适用边界**：它依然是**无状态（Stateless）调用**，每次呼叫仍要把整块数组拷进内核并做 $O(N)$ 线性扫描，适合连接数在千级以内的跨平台组件；万级以上高并发请使用 [[NET-08_Linux_epoll_LT与ET及Reactor架构]]。

---

## 二、核心原理分步讲透

### 2.1 `poll()` 事件循环与 $O(1)$ 尾覆盖删除流程图

```mermaid
flowchart TD
    A["1. 初始化 std::vector<pollfd> pfds，压入监听套接字: pfds.push_back({lfd, POLLIN, 0})"] --> B["2. 调用 poll(pfds.data(), pfds.size(), 50)"]
    B --> C{"3. 用下标 i = 0 驱动 while (i < pfds.size())"}
    C -- "revents 无就绪位" --> D["++i 继续看下一个槽位"]
    C -- "fd == lfd 且 revents 含 POLLIN" --> E["4a. 循环 accept() 接出新连接 cfd，pfds.push_back({cfd, POLLIN, 0})，然后 ++i"]
    C -- "fd != lfd 且 revents 含 POLLIN/HUP/ERR" --> F["4b. 调用 recv(pfds[i].fd) 读数据"]
    F -- "n <= 0 (对端关闭或出错)" --> G["5a. close(pfds[i].fd)，执行 pfds[i] = pfds.back(); pfds.pop_back()，注意此处绝不 ++i!"]
    F -- "n > 0 (收到正常消息)" --> H["5b. 遍历 pfds 广播给其他客户端，然后执行 ++i"]
    D --> C
    E --> C
    G --> C
    H --> C
```

### 2.2 `struct pollfd` 的 8 字节内存布局与事件标志位

#### （1）`struct pollfd` 结构体拆解
在 `<poll.h>` 中，`struct pollfd` 只有 3 个字段，总大小严格为 **8 字节**（在 `std::vector<pollfd>` 中连续存放，对 CPU 缓存行极其友好）：

```cpp
struct pollfd {
    int   fd;       // 4 字节：要监控的文件描述符（若设为负数如 -1，内核会自动跳过并将 revents 置 0）
    short events;   // 2 字节：【输入参数】用户告诉内核“我关心这个 fd 的什么事件”
    short revents;  // 2 字节：【输出参数】内核返回时填写“这个 fd 实际上发生了什么事件”
};
```

#### （2）核心事件位掩码对照表（哪些填进 `events`，哪些从 `revents` 读？）

| 标志宏 | 能否填入 `events`（输入） | 会否出现在 `revents`（输出） | 精确触发条件与工程处理动作 |
| :--- | :---: | :---: | :--- |
| **`POLLIN`** | ✅ 能 | ✅ 会 | 接收缓冲区有数据可读、监听套接字有新连接、**或对端正常发送了 `FIN`（此时 `recv` 返回 `0`）** |
| **`POLLOUT`** | ✅ 能 | ✅ 会 | 发送缓冲区有空闲空间可写（**切忌常驻监听**，仅在非阻塞 `send` 遇到 `EAGAIN` 短写时按需开启） |
| **`POLLERR`** | ❌ 无需填（内核强制上报） | ✅ 会 | 套接字发生异步错误（如收到 `RST` 或设备故障），应调用 `recv` 获取错误或直接关闭清理 |
| **`POLLHUP`** | ❌ 无需填（内核强制上报） | ✅ 会 | 连接双向完全挂断（Hang Up），必须关闭 `fd` 并移出 `pfds` 数组，否则下轮 `poll` 会 0ms 死循环返回 |
| **`POLLNVAL`** | ❌ 无需填（内核强制上报） | ✅ 会 | 传入的 `fd` 未打开或已事先被 `close()`（Invalid fd），必须立刻从 `pfds` 数组中移除该坏槽位 |

### 2.3 为什么删除断开的客户端要用“尾元素覆盖法（Swap-and-Pop）”？

在 Beej 的《网络编程指南》第 7.2 节中，专门强调了一个算法技巧：当数组中间下标为 `i` 的客户端断开连接时，如果你直接调用 `pfds.erase(pfds.begin() + i)`，会发生什么？
- **普通 `erase` 是 $O(N)$ 搬移**：为了保持数组元素顺序，`vector` 必须把 `i + 1` 后面成千上万个 `pollfd` 元素全部往前挪一格！
- **Swap-and-Pop 是 $O(1)$ 零搬移**：`poll()` 根本不在乎哪个 `fd` 排在前面、哪个排在后面！所以我们直接**把数组最后一个元素 `pfds.back()` 拷贝覆盖到刚刚死掉的 `pfds[i]` 槽位上，然后调用 `pfds.pop_back()` 把数组长度减 1**，只需 1 次 8 字节赋值就搞定了！

请看下面的可视化内存推演（假设当前有 4 个元素，下标 `i = 1` 的 `fd = 5` 刚刚断开连接）：

```mermaid
flowchart TD
    subgraph Before["删除前: pfds.size() == 4 (当前循环正在处理下标 i = 1)"]
        direction TB
        B0["下标 [0]: fd=3 (lfd)"]
        B1["下标 [1]: fd=5 (已断开, 当前 i=1)"]
        B2["下标 [2]: fd=7"]
        B3["下标 [3]: fd=9 (back 尾元素, 尚未检查!)"]
        B0 --- B1
        B1 --- B2
        B2 --- B3
    end

    subgraph After["删除后: pfds.size() == 3 (保持 i = 1 不变!)"]
        direction TB
        A0["下标 [0]: fd=3 (lfd)"]
        A1["下标 [1]: fd=9 (原队尾元素, 下轮原地检查)"]
        A2["下标 [2]: fd=7"]
        A0 --- A1
        A1 --- A2
    end

    B3 -- "1. pfds[1] = pfds.back() 尾元素覆盖" --> A1
    B1 -. "2. pfds.pop_back() 缩容且不执行 ++i" .-> A1
```

| 数组状态 | `pfds.size()` | 下标 `[0]` | 下标 `[1]`（当前 `i = 1`） | 下标 `[2]` | 下标 `[3]`（原 `back()`） | 下标 `i` 处理铁律 |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **删除前** | `4` | `fd=3 (lfd)` | **`fd=5`（已断开）** | `fd=7` | **`fd=9`（尚未检查）** | 正在检查 `i = 1` 发现断连 |
| **Swap-and-Pop 后** | `3` | `fd=3 (lfd)` | **`fd=9`（原队尾迁入）** | `fd=7` | *已弹出销毁* | **绝不执行 `++i`**，下轮原地复查 `fd=9` |

- **生死攸关的一条细节：为什么删除后本轮绝不能执行 `++i`？**
  - 请看上图！原来排在队尾 `[3]` 的 `{fd=9}` 在本轮循环里**还没有被检查过**。
  - 当你把它搬到下标 `[1]` 覆盖掉死掉的 `{fd=5}` 后，如果你顺手执行了 `++i` 让 `i` 变成 `2`，那么搬到 `[1]` 号位上的 `{fd=9}` 在本轮就被**白白漏检跳过了**！只有保持 `i = 1` 不动，下一轮 `while (i < pfds.size())` 才会接着检查刚刚搬过来的 `{fd=9}`。

### 2.4 核心对比：`select()` vs `poll()`

| 对比维度 | `select()` ([[NET-05_非阻塞IO_select与多人广播聊天室]]) | `poll()` (本课) |
| :--- | :--- | :--- |
| **底层数据结构** | 定长 1024 bits 位图（`fd_set`，128 字节） | 动态长度的 `struct pollfd` 紧凑数组（每元素 8 字节） |
| **最大连接数上限** | **硬上限 `1024`**（`fd >= 1024` 写穿栈内存） | **无硬上限**（随 `std::vector` 自动扩容，仅受系统 `ulimit -n` 限制） |
| **每轮调用前是否要备份** | **必须备份** `read_fds = master` 且重置 `timeval` | **完全不需要**（`events` 与 `revents` 分离，`timeout_ms` 是纯值传递） |
| **稀疏大号 fd 效率** | 哪怕只有 `fd=3` 和 `fd=900`，也必须扫 901 次 | 紧凑数组只有 2 个元素，**只扫 2 次** |
| **万级低活跃连接瓶颈** | $O(\text{fdmax})$ 拷贝与线性扫描 | 依然是 **$O(N)$ 全量数组拷贝与线性扫描**（需靠 `epoll` 终结） |

> [!note]- 🔎 进阶拓展：内核 `do_sys_poll()` 为什么在 10 万连接时还是慢？
> 既然 `poll()` 已经彻底解决了 `1024` 上限和稀疏扫描问题，为什么百万并发的 Nginx Redis 还是不用 `poll()` 而要用 `epoll`？
> - 因为 `poll()` 在内核里依然是**“无记忆（Stateless）”**的：内核在两次 `poll()` 调用之间，完全不保存你监控了哪些 Socket。
> - 假设你有 `100,000` 条长连接，每次调用 `poll(pfds.data(), 100000, 50)` 时，Linux 内核的 `do_sys_poll()` 都必须老老实实干三件苦力活：
>   1. **拷入内核**：调用 `copy_from_user()` 把 $100,000 \times 8\text{B} \approx 800\text{ KB}$ 的数组从用户态拷进内核态的一串物理页链表（`poll_list`）里；
>   2. **十万次挂钩**：在内核里循环 10 万次，依次调用每个 Socket 的 `f_op->poll()` 并把当前线程挂到 10 万个等待队列上；
>   3. **十万次摘钩 + 拷回用户态**：哪怕只有 1 个客户端发来 10 字节消息唤醒了线程，内核也要再循环 10 万次把线程从等待队列卸载下来、更新 `revents`，再调 `copy_to_user()` 把 `800 KB` 拷回用户态，最后用户态还要再跑一遍 `while (i < 100000)` 找出那唯一一个就绪的连接！

---

## 本章用到的头文件、API 与命令参数逐项拆解

> [!note] 本节只讲本章实际出现的头文件、`poll` 系统调用、位掩码常量、容器方法与命令；Linux POSIX 与 Windows（`WSAPoll`）差异已标明。通用参考见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `poll`（动态数组多路复用）
```cpp
#include <poll.h> // POSIX；Windows 近似为 <winsock2.h> 的 WSAPoll
int n = poll(pfds.data(), pfds.size(), 100); // timeout_ms 单位毫秒；-1 永久阻塞
```
**返回 `revents != 0` 的数组项数；`0` 超时；`-1` 失败置 `errno`**（`EINTR` 应重试）。内核只改写 `revents` 不破坏 `events`，无需像 `select` 每轮重建副本；突破了 `FD_SETSIZE(1024)` 限制，但仍是 `O(N)` 扫描与内核拷贝。

### `struct pollfd` 与 `POLLIN` `POLLHUP` `POLLERR` `POLLNVAL`
`pollfd`（`<poll.h>`）包含 `{ int fd; short events; short revents; }`。`POLLIN` 表示可读；`POLLHUP` 挂断、`POLLERR` 错误、`POLLNVAL` 非法 fd **即使未在 `events` 订阅也会由内核在 `revents` 上报**。若仅判断 `revents & POLLIN`，遇纯 `POLLERR` 或 `POLLHUP` 会跳过不删导致 100% CPU 死循环。`fd < 0` 时内核自动忽略并清零 `revents`。

### `std::vector<pollfd>` 与 Swap-and-Pop 删除
使用 `<vector>` 的 `data()` `size()` `push_back()` `back()` `pop_back()` 管理连续数组，断开时把尾元素换到当前槽位再 `pop_back()` 实现 `O(1)` 删除。**严禁用范围 `for` 遍历的同时 `push_back` 或删除**（扩容导致悬垂引用 UB）；改用下标 `while (i < pfds.size())`，删除时不 `++i` 以原地复查换过来的尾元素。

### 其余复用接口与命令
`fcntl(O_NONBLOCK)`、`socket` `send` `recv`、`pipe` `signal`、`std::atomic<bool>` `std::thread` `errno` 详见 [[NET-03_Socket全链路调用与SO_REUSEADDR复用]]、[[NET-04_TCP可靠收发与UDP_talker_listener实战]] 与 [[NET-05_非阻塞IO_select与多人广播聊天室]]。
```bash
mkdir -p ~/cs-lab/net-06 && cd ~/cs-lab/net-06
g++ -std=c++20 -O2 -pthread -Wall -Wextra net06_pollserver.cpp -o pollsrv
./pollsrv
```
`-pthread` 启用线程库，`./pollsrv` 观察 `index [1]` 断开时队尾 Swap-and-Pop 填坑与同轮连续清理。

---

## 三、动手实践：分步拆解与可运行实验

Beej 原书第 7.2 节给出的 `pollserver.c` 用 C 语言手写了繁琐且容易泄漏内存的 `malloc()` 与两倍扩容 `realloc()`。在本实验中，我们将用现代 C++20 的 `std::vector<pollfd>` 重构出工业级安全的动态扩容 `pollserver`，并先拆解 3 个最容易踩坑的代码片段。

### 3.1 核心模块拆解（先懂每一块为什么这么写）

#### 模块 A：为什么遍历 `std::vector<pollfd>` 必须用下标 `while (i < pfds.size())`，绝不能用范围 `for`？

```cpp
        // ❌ 致命错误写法：for (auto& p : pfds)
        // ✅ 正确写法：用无符号下标 i 驱动 while 循环，每次动态实时读取 pfds.size()
        size_t i = 0;
        while (i < pfds.size()) {
            if (!(pfds[i].revents & (POLLIN | POLLHUP | POLLERR | POLLNVAL))) {
                ++i;
                continue;
            }
            // ... 处理 accept(内部会 pfds.push_back) 或 断连(内部会 pfds.pop_back) ...
        }
```
- **为什么范围 `for (auto& p : pfds)` 会直接崩溃**：
  - 当监听套接字 `lfd` 就绪时，我们在循环体内会调用 `pfds.push_back({cfd, POLLIN, 0})` 把新客户端加进数组。
  - 一旦 `push_back` 触发了 `std::vector` 的 **2 倍容量重分配（Reallocation）**，`vector` 会在堆上开辟一块新内存并把旧内存 `delete[]` 释放掉！
  - 而范围 `for` 在循环一开始就缓存了指向旧内存的迭代器 `end()` 和引用 `p`，扩容后继续访问 `p` 就是典型的 **Use-After-Free（悬垂引用访问已释放内存）**，当场引发 Segment Fault 崩溃！用下标 `pfds[i]` 每次都从最新的 `pfds.data()` 寻址，天然免疫扩容搬迁。

#### 模块 B：为什么不建议用 `for (size_t i = 0; i < pfds.size(); ++i)` 配合删除时 `--i`？

```cpp
        // 在 C 语言教材里常见 for (...; ++i) 内部删除后写 --i 抵消，但在 C++ 无符号 size_t 下有隐患：
        // 如果用 while (i < pfds.size())，逻辑极其清晰：
        // - 没删除元素时：显式写 ++i 走向下一格；
        // - 删除了元素（Swap-and-Pop）时：什么都不加，下一轮直接原地检查刚搬到 pfds[i] 的新元素！
```
- **为什么这么写更安全**：如果未来有人重构代码允许 `i == 0` 的槽位也被删除，对无符号整数 `size_t i = 0` 执行 `--i` 会发生无符号下溢回绕（变成 `18446744073709551615`），虽然紧接着 `++i` 会回绕回 `0`，但在开启了 UBSan（未定义行为检查器）或静态审计的现代 C++ 工程中会被直接拦截报警。用 `while` 循环把“前进”和“原地复查”显式分开，零心智负担。

#### 模块 C：为什么判断就绪不能只写 `if (pfds[i].revents & POLLIN)`？

```cpp
        // 同时捕获可读 (POLLIN) 以及内核强制上报的挂断 (POLLHUP)、错误 (POLLERR)、非法描述符 (POLLNVAL)
        if (!(pfds[i].revents & (POLLIN | POLLHUP | POLLERR | POLLNVAL))) {
            ++i;
            continue;
        }
```
- **不这么写会怎样**：如果某个客户端异常崩溃导致内核只上报了 `POLLERR` 或 `POLLHUP` 而没有置 `POLLIN`，你如果只检查 `revents & POLLIN` 就会直接跳过它而不去 `close()` 并移除它。结果下一轮 `poll()` 发现这个错误连接还在数组里，又会 **0 毫秒立即返回**，导致整个服务器陷入 100% CPU 死循环！

---

### 3.2 分步动手实验（每步一条命令，逐项看懂参数与输出）

#### 步骤 1：创建并进入实验目录

- **这一步干什么**：创建 `NET-06` 独立实验沙箱目录。
- **执行命令**：
```bash
mkdir -p ~/cs-lab/net-06 && cd ~/cs-lab/net-06
```
- **参数与符号逐个解释**：
  - `mkdir -p ~/cs-lab/net-06`：按需递归创建目录。
  - `&& cd ~/cs-lab/net-06`：成功后立即进入该目录。
- **预期输出**：无报错，当前终端路径切换至 `~/cs-lab/net-06`。

#### 步骤 2：写入带动态扩容与 Swap-and-Pop 轨迹日志的完整源码 `net06_pollserver.cpp`

- **这一步干什么**：生成完整的 `net06_pollserver.cpp`。为了让读者亲眼看清 **Swap-and-Pop 把队尾元素搬到中间槽位** 的全过程，我们在代码里模拟 3 位客户端（`c1`、`c2`、`c3`）依次连入，然后故意让排在中间的 **`c1` 先断开**，打印出尾元素 `c3` 被瞬间搬移填坑的真实下标变化！
- **执行命令**：
```bash
cat <<'EOF' > net06_pollserver.cpp
#include <arpa/inet.h>
#include <atomic>
#include <cerrno>
#include <csignal>       // signal(SIGPIPE, SIG_IGN)
#include <fcntl.h>       // fcntl, O_NONBLOCK
#include <iostream>
#include <netinet/in.h>
#include <poll.h>        // struct pollfd, poll(), POLLIN, POLLHUP, POLLERR, POLLNVAL
#include <string>
#include <sys/socket.h>
#include <thread>
#include <unistd.h>      // pipe, read, write, close, usleep
#include <vector>

constexpr uint16_t kPort = 19092;
std::atomic<bool> g_stop{false};

void set_nonblocking(int fd) {
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags != -1) fcntl(fd, F_SETFL, flags | O_NONBLOCK);
}

void run_pollserver(int ready_w) {
    int lfd = socket(AF_INET, SOCK_STREAM, 0);
    int yes = 1;
    setsockopt(lfd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof(yes));
    set_nonblocking(lfd);

    sockaddr_in addr{};
    addr.sin_family      = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port        = htons(kPort);
    bind(lfd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr));
    listen(lfd, 32);

    char sig = '1';
    if (write(ready_w, &sig, 1) < 0) perror("pipe write");
    close(ready_w);

    // 使用 std::vector<pollfd> 动态管理所有被监控的描述符
    std::vector<pollfd> pfds;
    pfds.push_back({lfd, POLLIN, 0}); // 下标 [0] 永远是监听套接字 lfd

    while (!g_stop.load()) {
        // poll() 只改写 revents，绝不破坏 events，无需像 select 那样每轮拷贝备份！
        int nready = poll(pfds.data(), pfds.size(), 50); // 50ms 超时
        if (nready < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (nready == 0) continue;

        // 必须使用下标 i 驱动 while 循环，防止 push_back 扩容导致迭代器/引用失效
        size_t i = 0;
        while (i < pfds.size()) {
            if (!(pfds[i].revents & (POLLIN | POLLHUP | POLLERR | POLLNVAL))) {
                ++i;
                continue;
            }

            if (pfds[i].fd == lfd) {
                // 监听套接字就绪：循环 accept 直到 EAGAIN，把所有新连接压入动态数组末尾
                while (true) {
                    int cfd = accept(lfd, nullptr, nullptr);
                    if (cfd < 0) break;
                    set_nonblocking(cfd);
                    pfds.push_back({cfd, POLLIN, 0});
                    std::cout << "[PollSrv] +Accepted fd=" << cfd
                              << " at index [" << (pfds.size() - 1)
                              << "] (total=" << pfds.size() << ")\n";
                }
                ++i;
            } else {
                // 客户端套接字就绪：读取数据或执行 O(1) Swap-and-Pop 删除
                char buf[256]{};
                ssize_t n = recv(pfds[i].fd, buf, sizeof(buf) - 1, 0);
                if (n <= 0) {
                    if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)) {
                        ++i;
                        continue;
                    }
                    int dead_fd = pfds[i].fd;
                    int back_fd = pfds.back().fd;
                    close(dead_fd);

                    // O(1) Swap-and-Pop：用尾元素覆盖当前下标 i，然后弹出尾部
                    pfds[i] = pfds.back();
                    pfds.pop_back();
                    std::cout << "[PollSrv] -Closed fd=" << dead_fd << " at index [" << i
                              << "], swapped with tail fd=" << back_fd
                              << " (remaining=" << pfds.size() << ")\n";
                    // 铁律：此处绝不执行 ++i！下一轮 while 原地检查刚搬到 pfds[i] 的 back_fd
                } else {
                    buf[n] = '\0';
                    int sender = pfds[i].fd;
                    for (const auto& p : pfds) {
                        if (p.fd != lfd && p.fd != sender) {
                            send(p.fd, buf, static_cast<size_t>(n), MSG_NOSIGNAL);
                        }
                    }
                    ++i;
                }
            }
        }
    }
    for (const auto& p : pfds) close(p.fd);
}

int make_client() {
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in addr{};
    addr.sin_family      = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    addr.sin_port        = htons(kPort);
    connect(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr));
    return fd;
}

int main() {
    signal(SIGPIPE, SIG_IGN);
    int pfd[2]{};
    if (pipe(pfd) == -1) return 1;
    std::thread srv(run_pollserver, pfd[1]);

    char sig{};
    if (read(pfd[0], &sig, 1) <= 0) {
        close(pfd[0]);
        srv.join();
        return 1;
    }
    close(pfd[0]);

    // 1. 依次连入 3 个客户端，它们会被放在 pfds 下标 [1], [2], [3]
    int c1 = make_client();
    int c2 = make_client();
    int c3 = make_client();
    usleep(50000);

    // 2. c1 发送广播消息，c2 与 c3 都能收到
    std::string msg = "Hello from poll client 1!\n";
    send(c1, msg.data(), msg.size(), 0);

    char buf[256]{};
    ssize_t n = recv(c2, buf, sizeof(buf) - 1, 0);
    if (n > 0) {
        buf[n] = '\0';
        std::cout << "[Client2] Recv broadcast: " << buf;
    }

    // 3. 故意先关闭排在数组中间 index [1] 的 c1，观察尾元素 c3 如何通过 Swap-and-Pop 填补到 index [1]
    close(c1);
    usleep(50000);

    // 4. 再同时关闭剩下的 c2 和 c3，观察连续删除是否漏检
    close(c2);
    close(c3);
    usleep(50000);

    g_stop.store(true);
    srv.join();
    return 0;
}
EOF
```
- **参数与符号逐个解释**：
  - `cat <<'EOF' > net06_pollserver.cpp`：原样写入源文件 `net06_pollserver.cpp`。

#### 步骤 3：编译 `net06_pollserver.cpp`

- **这一步干什么**：调用 `g++` 编译源码并生成可执行文件 `pollsrv`。
- **执行命令**：
```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra net06_pollserver.cpp -o pollsrv
```
- **参数与符号逐个解释**：
  - `-std=c++20 -O2`：启用 C++20 与二级编译优化。
  - `-pthread`：启用 POSIX 多线程支持。
  - `-Wall -Wextra`：开启严格编译警告。
  - `-o pollsrv`：指定生成的可执行文件名为 `pollsrv`。
- **预期输出**：无任何报错与警告。

#### 步骤 4：运行 `./pollsrv` 观察动态入表与 Swap-and-Pop 下标搬移

- **这一步干什么**：运行编译好的程序，核对 3 个客户端的数组下标分配及断开时的尾元素覆盖过程。
- **执行命令**：
```bash
./pollsrv
```
- **预期输出**：
```text
[PollSrv] +Accepted fd=7 at index [1] (total=2)
[PollSrv] +Accepted fd=8 at index [2] (total=3)
[PollSrv] +Accepted fd=9 at index [3] (total=4)
[Client2] Recv broadcast: Hello from poll client 1!
[PollSrv] -Closed fd=7 at index [1], swapped with tail fd=9 (remaining=3)
[PollSrv] -Closed fd=9 at index [1], swapped with tail fd=8 (remaining=2)
[PollSrv] -Closed fd=8 at index [1], swapped with tail fd=8 (remaining=1)
```
- **输出关键字段怎么看（把 Swap-and-Pop 看得明明白白！）**：
  1. **入表阶段**：`index [0]` 是监听套接字 `lfd=3`；三个客户端依次 `push_back` 进入 `index [1] (fd=7)`、`index [2] (fd=8)`、`index [3] (fd=9)`，此时 `total=4`。
  2. **第 1 次删除（`c1` 断开）**：位于 `index [1]` 的 `fd=7` 断开后，代码执行 `pfds[1] = pfds.back()` 把原本排在队尾 `index [3]` 的 `fd=9` 直接搬到了 `index [1]`，数组长度缩为 `3`（此时数组为 `[0]:lfd=3, [1]:fd=9, [2]:fd=8`）。
  3. **第 2、3 次同轮连续删除（`c2` 和 `c3` 同时断开）**：因为删除后**没有执行 `++i`**，当 `index [1]` 上的 `fd=9` 断开并将队尾的 `fd=8` 搬到 `index [1]` 后，下一轮循环依然停留在 `index [1]`，当场在同一轮 `poll()` 里顺手把刚刚搬过来的 `fd=8` 也干净利落地清理掉了，最后只剩 `remaining=1`（即 `[0]:lfd`）！

---

### 3.3 动手小改动实验（亲眼验证 `poll` 的两大机制）

1. **实验 A（亲眼复现“删除后多写一句 `++i` 导致同轮断连漏检”）**：
   - 在 `net06_pollserver.cpp` 的删除分支末尾（`std::cout << "[PollSrv] -Closed ..."` 下一行）故意加上一句 `++i;`，同时把 `main()` 末尾的最后一个 `usleep(50000);` 改成 `usleep(5000);`（5ms，小于 `poll` 的 50ms 周期）。
   - 重新编译运行后你会看到：当 `c2` 和 `c3` 同时断开时，服务端只打印了 `-Closed fd=9`，而刚被搬到 `index [1]` 的 `fd=8` 因为 `++i` 跳到了 `index [2]`（此时已等于 `pfds.size()`）被当场漏检，直到主线程退出都没来得及在当轮关闭！
2. **实验 B（验证 POSIX 规定的“负数 `fd` 自动忽略并清零 `revents`”特性）**：
   - 在 `pfds.push_back({lfd, POLLIN, 0});` 下一行加一句：`pfds.push_back({-1, POLLIN, 123});`（塞入一个 `fd = -1` 且故意把 `revents` 污染为 `123` 的假槽位）。
   - 重新编译运行，你会发现 `poll()` 既不会报 `EBADF` 错误，还会自动跳过该负数槽位并把它的 `revents` 清零为 `0`！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：用范围 `for (auto& p : pfds)` 遍历并在循环体内 `push_back` 扩容

- **❌ 错误写法**：
```cpp
// 错！在遍历 vector 的同时向其 push_back 或 pop_back
for (auto& p : pfds) {
    if (p.revents & POLLIN) {
        if (p.fd == lfd) {
            int cfd = accept(lfd, nullptr, nullptr);
            pfds.push_back({cfd, POLLIN, 0}); // 一旦触发 vector 扩容重分配，p 和内部迭代器当场悬垂崩溃！
        }
    }
}
```
- **✅ 正确写法**：
```cpp
// 对！使用下标 i 配合 while (i < pfds.size())，每次通过 pfds[i] 访问最新内存基址
size_t i = 0;
while (i < pfds.size()) {
    if (!(pfds[i].revents & (POLLIN | POLLHUP | POLLERR | POLLNVAL))) {
        ++i;
        continue;
    }
    // 即使内部 push_back 触发了 vector 搬家，下一行 pfds[i] 依然安全指向新家！
    ...
}
```
- **详细原因说明**：
  - C++ 标准明确规定：当 `std::vector::push_back()` 导致 `size() > capacity()` 时，`vector` 会重新分配一块更大的堆内存并释放旧内存，这会使**所有指向该 `vector` 的迭代器、指针和引用全部失效（Invalidated）**。在事件循环中只要可能动态增删连接，就必须用整数下标索引。

### 4.2 踩坑 2：坑位 2：把 `poll()` 的第二个参数传成了字节数 `sizeof(pfds)`，或者超时单位当成了秒

- **❌ 错误写法**：
```cpp
// 错1：第二个参数 nfds 是数组元素个数，不是字节大小！
// 错2：第三个参数 timeout 单位是毫秒 (ms)，传 1 代表只等 1 毫秒而不是 1 秒！
int nready = poll(pfds.data(), sizeof(pfds), 1);
```
- **✅ 正确写法**：
```cpp
// 对！第二个参数传元素个数 pfds.size()；第三个参数单位是毫秒（5000 代表 5 秒，-1 代表永久阻塞，0 代表非阻塞立即返回）
int nready = poll(pfds.data(), pfds.size(), 5000);
```
- **详细原因说明**：
  - `sizeof(pfds)` 得到的是 `std::vector` 对象本身在栈上的控制头大小（在 64 位系统上固定是 `24` 字节），如果当前数组里只有 2 个元素，你传 `24` 就会让内核越界去读堆上后面根本不存在的 22 个垃圾元素！必须传 `pfds.size()`。

---

## 五、自测与面试追问

1. **基础自测**：如果某个客户端暂时不想接收它的数据，但又不想把它从 `pfds` 数组里删掉（比如为了保持它在数组里的固定槽位下标），利用 `poll()` 的什么特性可以零成本“静音”这个槽位？
2. **面试追问 1**：客户端调用 `close()` 正常关闭连接（发送 `FIN` 包）时，服务端 `poll()` 返回的 `revents` 里到底是 `POLLIN` 还是 `POLLHUP`？如果我想在事件掩码里直接区分“有普通数据可读”和“对端关闭了写方向（发了 `FIN`）”，Linux 提供了什么扩展标志？
3. **面试追问 2**：请对比 `select()`、`poll()` 和 `epoll()` 在 **数据结构**、**每次调用时的用户态 内核态拷贝开销**、以及 **唤醒后的活跃连接查找复杂度** 三个维度的演进脉络。

> [!tip]- 💡 点击查看解析
> 1. **利用负数 `fd`（或位取反 `~fd`）实现原地静音**：
>    - POSIX 标准规定：对于 `struct pollfd` 中任何 **`fd < 0`** 的元素，内核在 `poll()` 时都会完全忽略它的 `events`，并在返回时把它的 `revents` 自动置为 `0`。
>    - 工程小技巧：如果想临时静音某个描述符 `fd`（包括 `fd == 0`），可以执行 `pfds[i].fd = ~pfds[i].fd;`（按位取反后必然为负数，例如 `0 -> -1`, `5 -> -6`）；想恢复监听时再执行一次 `pfds[i].fd = ~pfds[i].fd;` 即可无损还原！
> 2. **`POLLIN` vs `POLLHUP` vs `POLLRDHUP`**：
>    - 当对端发来 `FIN` 包时，这只是 **TCP 半关闭**（对端不再发数据，但本机仍可发数据），在标准 POSIX 语义下，**“读到 EOF（0 字节）”被视为一种可读事件**，因此内核默认上报的是 **`POLLIN`**（你接着调 `recv()` 返回 `0` 才确认为 EOF）。只有当连接双向彻底断开或发生底层挂断时，才会触发 `POLLHUP`。
>    - **Linux 专属利器 `POLLRDHUP`（自 Linux 2.6.17 起）**：如果你在 `events` 中显式注册了 `POLLIN | POLLRDHUP`（需 `#define _GNU_SOURCE`），那么当对端发来 `FIN` 关闭写方向时，内核就会直接在 `revents` 中点亮 **`POLLRDHUP`** 位！这样你不用多调一次 `recv()` 也能直接从事件位上知道对端发了 `FIN`。
> 3. **I/O 多路复用三代演进终极对照表**：
>
>    | 演进维度 | `select()` | `poll()` | `epoll()` (Linux 专属，[[NET-08_Linux_epoll_LT与ET及Reactor架构]]) |
>    | :--- | :--- | :--- | :--- |
>    | **内核是否有状态** | 无状态（每次重新传全集） | 无状态（每次重新传全集） | **有状态**（内核维护红黑树 + 就绪双向链表） |
>    | **单进程连接上限** | `1024`（`FD_SETSIZE`） | 无硬上限（受限于内存与 `ulimit -n`） | 无硬上限（受限于内存与 `ulimit -n`） |
>    | **每次等待的拷贝开销** | 每次双向拷贝 128B 位图 | 每次双向拷贝 $8 \times N$ 字节数组 | **注册时 `epoll_ctl` 拷 1 次，等待时 `epoll_wait` 仅拷出 $K$ 个活跃事件** |
>    | **唤醒后查找活跃连接** | $O(\text{fdmax})$ 线性盲扫 | $O(N)$ 线性盲扫整个数组 | **$O(K)$**（只遍历实际就绪的 $K$ 个事件，与总连接数 $N$ 无关！） |

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [机制追问] `poll()` 的 `struct pollfd` 为什么要把 `events` 和 `revents` 分成两个字段？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`events` 表示“用户想监听什么事件”，`revents` 由内核填写“本次实际发生了什么事件”；二者分离后，每次循环无需像 `select()` 那样重新重建整份监听集合。
> - **原理解释**：`poll()` 声明在 Linux `<poll.h>`（Windows 对应功能相似但有细微差异的 `WSAPoll()`）。这让用户态的 `std::vector<pollfd>` 只需在新增或删除连接时改动，大大减少了每轮事件循环的初始化代码与易错点。
> - **常见误区**：检查就绪事件时错误地去按位与 `pfd.events & POLLIN` 而不是 `pfd.revents & POLLIN`，结果永远误判所有连接都可读。

### 2. [基础必答] `poll(fds, nfds, timeout)` 的 `timeout` 参数取负数、`0`、正整数分别是什么行为？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：负数（如 `-1`）表示永久阻塞直到有事件或被信号打断；`0` 表示立即返回、不做阻塞（纯轮询）；正整数表示最多阻塞等待这么多**毫秒**。
> - **原理解释**：注意 `poll()` 的超时单位是**毫秒**（`int timeout`），而 `select()` 是 `struct timeval`（秒 + 微秒）。如果 `poll()` 在超时前没有任何事件到达，会返回 `0`；如果返回 `-1` 则需判断是否为 `EINTR`（被信号打断）。
> - **常见误区**：把 `poll()` 的 `timeout` 误当成秒来传，传了 `5` 以为是等 5 秒，结果实际只等了 5 毫秒。

### 3. [易混辨析] `poll()` 相比 `select()` 解决了什么问题，又**没**解决什么性能瓶颈？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`poll()` 解决了 `FD_SETSIZE = 1024` 的硬限制以及 `fd_set` 被内核原地修改的麻烦；但它**没有**解决每次调用仍需拷贝整份数组到内核、内核与用户态都要 $O(N)$ 线性扫描全部 fd 的根本瓶颈。
> - **原理解释**：当并发连接达到数万而同一时刻只有几十个活跃时，`poll()` 每一轮都要把几万个 `pollfd` 在用户态与内核态之间来回搬运并全部扫一遍，CPU 消耗随连接总数线性上涨。这正是 Linux 引入 `epoll` 的直接动因。
> - **常见误区**：认为 `poll()` 底层已经用了红黑树或回调机制所以性能接近 `epoll`。

### 4. [基础必答] 在基于数组/vector 的 `pollserver` 中，如何用 $O(1)$ 时间删掉一个已关闭的连接？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：使用**尾元素覆盖法（Swap-and-Pop）**：把数组最后一个 `pollfd` 拷到当前要删的下标位置，再把数组长度减 1（`pop_back()`）。
> - **原理解释**：因为 `poll()` 并不要求数组里的描述符按顺序排列，所以没必要像普通数组删除那样把后面的元素整体前移一位（$O(N)$）。不过需要注意遍历循环时的索引修正：把尾元素换到当前位置 `i` 后，如果紧接着直接 `i++`，就会漏查刚刚换过来的那个尾元素，因此要先 `--i` 或在 `else` 分支再递增。
> - **常见误区**：在 `for (size_t i = 0; i < pfds.size(); ++i)` 里用尾元素覆盖删掉 `pfds[i]` 却没有回退下标，导致被换过来的活跃连接错过本轮事件处理。

### 5. [基础必答] `revents` 中常见的 `POLLERR` `POLLHUP` `POLLNVAL` 分别表示什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`POLLERR` 表示描述符发生错误；`POLLHUP` 表示对端挂断连接；`POLLNVAL` 表示传入的文件描述符无效（例如未打开或已经 `close` 过）。
> - **原理解释**：这三个标志不需要用户放进 `events` 掩码里主动订阅——内核只要检测到对应情况就会自动在 `revents` 中把它们置位。处理 `revents` 时不能只写 `if (revents & POLLIN)`，也应一并检查错误与挂断事件，避免残留无效描述符持续空转唤醒。
> - **常见误区**：因为没在 `events` 里写 `POLLERR` 就以为永远不会在 `revents` 里收到它。

## 六、本课通关打卡

- [ ] 能清晰说出 `struct pollfd` 三个字段的职责，以及 `poll()` 相比 `select()` 解决的三大痛点。
- [ ] 已在本地按步骤 1~4 编译运行 `net06_pollserver.cpp`，看懂了输出中 `fd=7` 断开时队尾 `fd=9` 覆盖到 `index [1]` 的 Swap-and-Pop 过程。
- [ ] 完成 3.3 节的两个小改动实验，理解为什么遍历动态扩容的 `pfds` 必须用下标驱动 `while` 循环且删除分支绝不能递增 `i`。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-05_非阻塞IO_select与多人广播聊天室]]
- **下一课**：[[NET-07_TCP短写sendall分帧与pack754序列化]]
- **进度打勾**：[[00_学习总控台(MOC)#06. 计算机网络与《Beej 网络编程指南》（11 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

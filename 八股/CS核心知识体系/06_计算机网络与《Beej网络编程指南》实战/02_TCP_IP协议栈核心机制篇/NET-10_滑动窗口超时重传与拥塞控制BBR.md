---
id: NET-10
title: "NET-10：滑动窗口、超时重传与拥塞控制（CUBIC/BBR）"
aliases:
  - NET-10
  - TCP滑动窗口与拥塞控制
  - BBR与CUBIC算法
module: "06_计算机网络与《Beej网络编程指南》实战"
source_books:
  - "《Computer Networking: A Top-Down Approach》Ch.3.5–Ch.3.7"
  - "《TCP/IP Illustrated Vol.1》Ch.15–Ch.16"
prerequisites:
  - "[[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]]"
status: todo
estimated_minutes: 60
tags:
  - network
  - tcp
  - congestion-control
  - bbr
  - sliding-window
---

# NET-10：NET-10：滑动窗口、超时重传与拥塞控制（CUBIC/BBR）

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底分清 TCP 流量控制（`rwnd`）与拥塞控制（`cwnd`）的本质区别，吃透快速重传/SACK 以及从 CUBIC 到 Google BBR 的演进逻辑，并学会在 C++ 中通过 `TCP_INFO` 零侵入监控内核协议栈实时状态。
> - **课程脉络**：上一课 [[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]] ｜ 下一课 [[NET-11_DNS解析HTTP报文状态机与TLS握手]]
> - **跨科联动**：[[NET-04_TCP可靠收发与UDP_talker_listener实战]] · [[NET-07_TCP短写sendall分帧与pack754序列化]]

> [!note] 入门过渡与最低通关（应用层背压、双超时与安全重试）
> 即使有 TCP 流量控制，慢连接仍会让应用层发送队列越积越大：假设每轮新收 `3` 字节却只能写出 `1` 字节，三轮后就会积压 `2、4、6` 字节。让上游跟着放慢叫**背压**；用单调时钟把**总超时**和**空闲超时**分开算，以及仅对幂等操作做有界退避重试，是慢连接保护的三道防线。
> - **最低通关**：能按高低水位历史判断当前是接纳还是暂停，算出剩余等待时间（`min(总截止, 空闲截止) - now`），并说明断线后为何不能默认重放写请求。
> - **可暂缓**：BBR 内部增益细节与带随机抖动的完整重连框架可在掌握基础保护模型后展开。

---

## 一、为什么需要这个设计？（从痛点到直觉）

如果 TCP 采用最原始的“停等协议（Stop-and-Wait）”——每发 1 个 1460B 的数据包，都要停下来傻等跨洋光纤 100ms 传回 `ACK` 才敢发第 2 个包，那么一条千兆（`1Gbps`）跨国专线的实际传输速度将只有可怜的 `14.6 KB/s`（带宽利用率不到 `0.012%`）！

为了把物理管道跑满、同时又不把接收端和中间路由器冲垮，TCP 设计了三套相互配合的控制机制（可以把跨国发包想象成**在高速公路上派车队向远方仓库连续运货**）：

1. **滑动窗口与流量控制（`rwnd`，保护收货方仓库）**：
   不必发一车等一次回执，只要收货方仓库还有空位，就可以流水线式连续派出多辆卡车！
   接收端在每个返回的 `ACK` 首部里实时汇报自己接收缓冲区还剩多少空位（**接收窗口 `rwnd`**）；一旦接收端业务线程卡顿导致仓库满载（`rwnd = 0`），发送端立即踩刹车停发，并通过**持续计时器（Persist Timer）**定期发 1 字节探测包防死锁。
2. **超时重传、快速重传与 SACK（精准补发半路翻车的卡车）**：
   如果在途 10 辆卡车里第 3 辆翻车丢了，接收端每收到后面的第 4、5、6 辆车，都会重复发回“我还在等第 3 辆车”的**冗余 ACK（Duplicate ACK）**。
   发送端一连收到 **3 个冗余 ACK**，不必傻等漫长的 `RTO` 超时，立即触发**快速重传（Fast Retransmit）**，并借助 **SACK（选择性确认）** 精准只补第 3 辆车，不重发已经平安到达的第 4~10 辆车。
3. **拥塞控制（`cwnd`，保护中间高速公路路由器）**：
   即使收货方仓库有 100MB 空位（`rwnd` 极大），如果中间某个核心路由器只能承受 5MB 车流，一口气发 100MB 也会瞬间把路由器队列挤爆导致全网瘫痪。
   为此发送端自己在心里维护一个**拥塞窗口 `cwnd`**，任何时刻允许在途未确认的最大字节数被死死钳位在两者的较小值：
   $$\text{InFlight} = \text{SND.NXT} - \text{SND.UNA} \le \min(\text{cwnd}, \text{rwnd})$$

同时牢记两条生产调优红线：
- **严禁在业务代码里随意调用 `setsockopt(SO_RCVBUF / SO_SNDBUF)` 写死小缓冲区**：一旦手动调用，Linux 内核会立即**关闭该连接的接收窗口自动调优（TCP Auto-Tuning）**，导致长肥管道永远跑不满带宽！
- **启用 Google BBR 算法时必须配套设置 `fq`（Fair Queue）队列规则**，否则失去微秒级匀速发包（Pacing）能力。

> [!summary] ⚡ 核心结论
> 1. **跑满管道的黄金公式（带宽时延积 BDP）**：$\text{BDP} = \text{Bandwidth} \times \text{RTT}$；只有当 $\min(\text{cwnd}, \text{rwnd}) \ge \text{BDP}$ 时，链路带宽才能被 100% 填满（需开启 `Window Scale` 突破 64KB 限制）。
> 2. **快速重传 + SACK**：动态估算超时阈值 $RTO = SRTT + 4 \times RTTVAR$（Linux 下限 `200ms`）；靠 **3 次重复 ACK** 触发快速重传，靠 **SACK 选项**（单包最多带 3~4 个块区间）精准重传失联空洞。
> 3. **Loss-Based（Reno CUBIC）的软肋**：把“丢包”等同于“网络堵了”，必须一直加速直到把路由器缓冲区填满溢出丢包才降窗——既造成了极高的排队延迟（Bufferbloat），又会在 1% 随机无线丢包下错误自砍吞吐。
> 4. **Model-Based（Google BBR）的革命**：不再拿丢包当唯一信号，而是周期性测量**瓶颈带宽 `BtlBw`** 与**最小物理传播延迟 `RTprop`**，把在途数据量精准控制在 $1 \times \text{BDP}$ 甜点处匀速巡航。

---

## 二、核心原理分步讲透

### 2.1 发送方滑动窗口 4 区域与 3 指针微观视图

在内核 `struct tcp_sock` 中，发送方字节流被 `SND.UNA`（最早未确认字节号）和 `SND.NXT`（下一个待发字节号）两个核心游标切分为 4 个逻辑区域：

```mermaid
flowchart TD
    R1["R1 (0..99): 已发送且已收到 ACK (可释放)"] --> R2["R2 (100..249): SND.UNA..SND.NXT 已发在途 InFlight (150B)"]
    subgraph Win["当前有效发送窗口 Effective Window = min(cwnd, rwnd) = 300B"]
        direction TB
        R2 --> R3["R3 (250..399): 可用窗口 Usable Win，允许立即发送 (150B)"]
    end
    R3 --> R4["R4 (>= 400): 超出窗口右边界，严禁发送"]
```

- **区域 R1 (`< 100`)**：对端已发回 `ACK` 确认收到，内核已将其从发送重传队列中释放回收。
- **区域 R2 (`[100, 250)`)**：已经发上网络、但尚未收到对端 `ACK` 的**在途数据（In-Flight，`150B`）**；内核必须保留其副本以备重传。
- **区域 R3 (`[250, 400)`)**：当前有效窗口（$\min(\text{cwnd}, \text{rwnd}) = 300\text{B}$）扣除在途 `150B` 后，**此刻立即可用的发送额度（Usable Window，`150B`）**。
- **区域 R4 (`>= 400`)**：超出当前窗口右边界，应用层再调用 `send()` 的数据只能暂存在内核缓冲区排队，等收到新 `ACK` 使 `SND.UNA` 右移（窗口向右滑动）后才能发出。

为什么一根 `1Gbps` 带宽、`RTT = 100ms` 的跨洋专线，必须开启 TCP **Window Scale（窗口扩大选项）**？
- 算一笔账：要让发送端在等待第 1 个包 `100ms` 往返确认期间一刻不停地满速发包，管道里容纳的在途字节数（**带宽时延积 BDP**）至少需要：
  $$\text{BDP} = 10^9\text{ bit/s} \times 0.1\text{ s} = 10^8\text{ bits} = 12.5\text{ MB}$$
- 然而上一课我们看到，TCP 20 字节固定首部里的 `Window Size` 字段只有 **16 bits（最大仅能表示 `65535` 字节 = `64KB`）**！如果窗口被卡死在 `64KB`，千兆专线最多只能跑出 $64\text{KB} / 0.1\text{s} = 5.12\text{ Mbps}$。
- 因此现代 Linux 在三次握手 `SYN` 包的 Options 里默认协商 **`Window Scale` 移位因子 $S$**（最大 $S=14$）：将首部 16 位窗口值左移 $S$ 位，使最大接收窗口从 `64KB` 一举扩展到 **$64\text{KB} \times 2^{14} = 1\text{ GB}$**！

### 2.2 经典拥塞控制（TCP Reno CUBIC）四阶段状态机

在不知道网络这条黑盒管道到底有多宽时，经典算法采用 **AIMD（加性增、乘性减）** 试探策略：

```mermaid
flowchart TD
    A["1. 慢启动 Slow Start: cwnd 从 10 MSS 起步，每过 1 个 RTT 指数翻倍"] -- "cwnd >= ssthresh (慢启动阈值)" --> B["2. 拥塞避免 Congestion Avoidance: 每过 1 个 RTT 平稳增长 (Reno +1 MSS / CUBIC 三次曲线)"]
    B -- "收到 3 个冗余 ACK (单包轻度丢失)" --> C["3. 快速重传与快速恢复: ssthresh = cwnd * 0.7 (或 0.5)，cwnd 降至 ssthresh，补发丢失包"]
    C -- "收到新数据 ACK" --> B
    B -- "RTO 定时器超时 (网络严重拥塞断流)" --> D["4. 超时剧烈降窗: ssthresh = cwnd / 2，cwnd 瞬间打回 1 MSS 重头再来"]
    D --> A
```

### 2.3 为什么 Google BBR 能颠覆 CUBIC？（核心机理对比）

想象你在一条暗道里开车：
- **CUBIC（Loss-Based，撞墙才刹车）**：不管前路多宽，一直踩油门往管道里灌数据包。当在途数据超过了 `1 * BDP` 后，多余的数据包开始在核心路由器的内存队列里排队（此时吞吐量根本不会再增加，但**排队延迟 RTT 却直线飙升**，称为 **Bufferbloat 缓冲膨胀**）；直到把路由器队列彻底塞爆发生**丢包**，CUBIC 才猛踩刹车把窗口砍掉 30%。
  更致命的是：在跨国海缆或 Wi-Fi/5G 弱网下，哪怕链路完全空闲，只要物理层出现 **1% 的随机噪点丢包**，CUBIC 也会误以为“网络堵死了”，疯狂自砍窗口导致吞吐暴跌 80% 以上！
- **Google BBR（Bottleneck Bandwidth and Round-trip propagation time，看路况巡航）**：
  BBR 洞察到：**“丢包不一定等于拥塞，把路由器队列填满才是延迟飙升的罪魁祸首！”**
  BBR 持续追踪两个核心物理量：① 过去 10 个 RTT 内的最大交付速率（**瓶颈带宽 `BtlBw`**）；② 过去 10 秒内的最小往返时间（**无排队物理传播延迟 `RTprop`**）。
  然后通过 `fq` 队列按 `BtlBw` 的速率**微秒级匀速发包（Pacing）**，把在途总数据量精准钉在 $\text{cwnd} \approx \text{BtlBw} \times \text{RTprop}$ —— **既 100% 吃满瓶颈带宽，又让路由器队列保持近乎空置（超低延迟），且对 1%~5% 的随机弱网丢包完全免疫！**

| 对比维度 | TCP Reno (经典教科书) | TCP CUBIC (Linux 2.6.19+ 默认) | Google BBR (Linux 4.9+ 现代标准) |
| :--- | :--- | :--- | :--- |
| **拥塞核心判据** | **丢包（Loss-Based）** | **丢包（Loss-Based）** | **实测瓶颈带宽 `BtlBw` 与最小延迟 `RTprop`** |
| **窗口增长函数** | 线性 $+1\text{ MSS}/\text{RTT}$ | 三次函数 $W(t)=C(t-K)^3+W_{\max}$ | 周期性增益探测（`1.25x` 探带宽，`0.75x` 排空队列） |
| **丢包后动作** | 直接砍半 $\text{cwnd} \times 0.5$ | 乘性减 $\text{cwnd} \times 0.7$ | **不因偶发随机丢包盲目砍窗，按实测带宽匀速发包** |
| **路由器排队延迟** | 高（必须填满队列直到丢包） | 极高（易引发严重 Bufferbloat） | **极低（工作在队列刚开始积压前的 Kleinrock 最佳工作点）** |
| **最佳适用场景** | 仅用于教学与极老系统 | 数据中心内部低延迟零丢包内网 | **跨国专线、公网 Web/RPC、移动弱网、高吞吐视频分发** |

> [!note]- 🔎 进阶拓展：BBR 四阶段状态机与 `struct tcp_info` 生产监控指标
> - **BBR 内部是怎么做到既测量最大带宽、又测量最小 RTT 的？（两难悖论的破解）**：
>   测最大带宽需要往管道多灌一点水，而测无排队的最小 RTT 又要求管道里水越少越好——两者无法同时测量！因此 BBR 用 **4 阶段状态机** 错峰交替测量：
>   1. **`Startup`（启动期）**：建链初期以 $2/\ln 2 \approx 2.89\times$ 增益指数级提速，一旦发现连续 3 个 RTT 实际交付带宽增长不足 25%，说明已摸到瓶颈天花板 `BtlBw`。
>   2. **`Drain`（排空期）**：立即切换为 $1/2.89 \approx 0.35\times$ 增益，把 `Startup` 阶段多灌进路由器队列里的积压数据包迅速排空。
>   3. **`ProbeBW`（稳态巡航期，占连接 98% 的时间）**：以 8 个 RTT 为一轮循环，依次使用 pacing_gain = `[1.25, 0.75, 1, 1, 1, 1, 1, 1]`——先用 1 个周期超发 25% 试探带宽有没有变宽，再用 1 个周期少发 25% 排空试探造成的队列，剩下 6 个周期以 `1.0x BtlBw` 稳态零排队巡航！
>   4. **`ProbeRTT`（延迟校准期）**：若连续 10 秒都没有测到更小的 `RTprop`，主动把 `cwnd` 压到极小的 `4` 个包维持 `200ms`，彻底排空沿途队列以校准最新物理底噪 RTT。
> - **Linux `getsockopt(fd, IPPROTO_TCP, TCP_INFO, ...)` 核心监控字段表**：
>
>   | 内核 `tcp_info` 字段 | 物理含义与单位 | 线上可观测性价值 |
>   | :--- | :--- | :--- |
>   | `tcpi_snd_mss` | 当前连接协商出的最大分段大小（Bytes） | 以太网通常为 `1460`（含时间戳时 `1448`），本地回环 `lo` 为 `32768` |
>   | `tcpi_snd_cwnd` | 当前发送拥塞窗口（**单位：MSS 个数**） | 真实允许在途字节上限 = `tcpi_snd_cwnd * tcpi_snd_mss` |
>   | `tcpi_rtt` `tcpi_rttvar` | 平滑往返延迟 `SRTT` 与抖动方差（**单位：微秒 us**） | 零成本实时监控每条 RPC 连接的真实网络耗时，无需业务层打时间戳 |
>   | `tcpi_rto` | 当前计算出的超时重传阈值（微秒 us） | Linux 默认保底下限约 `200,000 us (200ms)`；若翻倍飙升说明发生连续超时退避 |
>   | `tcpi_total_retrans` | 自建链以来累计重传的 TCP 段总数 | 用于网关 连接池识别劣化链路并自动摘除重连 |

---

## 本章用到的头文件、API 与命令参数逐项拆解

> [!note] 本节覆盖主实验（Linux `TCP_INFO` `TCP_CONGESTION` 内核态观测）与章末纯逻辑时钟背压重试模型。通用参考见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `getsockopt(TCP_INFO)` 与 `struct tcp_info`
```cpp
#include <netinet/tcp.h> // Linux 专属；FreeBSD/macOS 字段不兼容
#include <sys/socket.h>
tcp_info info{};
socklen_t len = sizeof(info); // 值-结果参数
getsockopt(fd, IPPROTO_TCP, TCP_INFO, &info, &len); // 成功 0，失败 -1
```
把内核 `tcp_sock` 快照拷入用户态：`tcpi_snd_mss`（MSS）、`tcpi_snd_cwnd`（拥塞窗口，单位 MSS）、`tcpi_snd_ssthresh`、`tcpi_rtt` `tcpi_rto`（微秒）、`tcpi_total_retrans`。`ss -ti` 命令底层即调用此接口。

### `TCP_CONGESTION` 与 `TCP_NODELAY`
- `getsockopt` `setsockopt(fd, IPPROTO_TCP, TCP_CONGESTION, algo, &alen)`（`<netinet/tcp.h>`，**Linux 专属**）：按连接读取或切换拥塞控制算法（如 `"cubic"` `"bbr"`），未加载模块报 `ENOENT`。
- `TCP_NODELAY`：禁用 Nagle 算法，小包立即发出（交互与交易链路常用，避免与延迟 ACK 叠加产生 40ms~200ms 卡顿）。

### 辅助工具与编译查询命令
- `std::strncpy`（`<cstring>`）：源长 `>= n` 时不自动补 `'\0'`，本章 `algo[32]{}` 已零初始化并限制 `sizeof(algo) - 1`。
- `std::chrono::milliseconds` `std::optional` `std::nullopt`（C++17，章末模型）：生产真实超时计时必须用单调时钟 `std::chrono::steady_clock`，不用 `system_clock`。
- 其余 `socket` `send` `recv` `std::vector<char>` `std::thread` 详见 [[NET-03_Socket全链路调用与SO_REUSEADDR复用]]。
```bash
mkdir -p ~/cs-lab/net-10 && cd ~/cs-lab/net-10
g++ -std=c++20 -O2 -pthread -Wall -Wextra net10_tcp_info.cpp -o tcp_info
./tcp_info
sysctl net.ipv4.tcp_available_congestion_control net.ipv4.tcp_congestion_control net.core.default_qdisc
```
仅限 Linux 编译。`sysctl` 不带 `-w` 为只读查询；加载 BBR 模块用 `sudo modprobe tcp_bbr`。

---

## 三、动手实践：分步拆解与可运行实验

在生产级 C++ 服务（如高性能 RPC 框架、数据库代理）中，我们如何**不依赖外部抓包工具**，直接在代码里读取某条 TCP 连接当前的拥塞控制算法、`cwnd`、`rtt` 和重传次数？
答案就是调用 Linux 内核提供的 `getsockopt(fd, IPPROTO_TCP, TCP_INFO, &info, &len)`（这也是命令行神器 `ss -ti` 的底层实现原理）。

下面我们先拆解核心观测模块，再构建完整程序，对比**三次握手刚完成时（初始拥塞窗口 `IW = 10`）**与**连续推送 4MB 数据触发慢启动爬窗后**内核协议栈内部变量的真实跃迁。

### 3.1 核心模块逐段拆解

#### 模块 1：用 `TCP_INFO` 与 `TCP_CONGESTION` 零侵入透视内核 `tcp_sock`

```cpp
void print_tcp_info(int fd, const char* stage) {
    tcp_info info{};
    socklen_t len = sizeof(info);
    // 1. 直接将内核 struct tcp_sock 的关键度量快照拷入用户态 tcp_info 结构体
    if (getsockopt(fd, IPPROTO_TCP, TCP_INFO, &info, &len) == 0) {
        char algo[32]{};
        socklen_t alen = sizeof(algo);
        // 2. 读取当前 Socket 绑定的拥塞控制算法名称（如 "cubic" 或 "bbr"）
        getsockopt(fd, IPPROTO_TCP, TCP_CONGESTION, algo, &alen);

        std::cout << "[" << stage << "] algo=" << algo
                  << " mss=" << info.tcpi_snd_mss << "B"
                  << " cwnd=" << info.tcpi_snd_cwnd
                  << " ssthresh=" << info.tcpi_snd_ssthresh
                  << " rtt=" << info.tcpi_rtt << "us"
                  << " rto=" << info.tcpi_rto << "us"
                  << " retrans=" << info.tcpi_total_retrans << "\n";
    }
}
```

- **为什么刚握手完成时 `cwnd` 固定是 `10`？**
  这是 Google 在 **RFC 6928** 中推动写入 Linux 3.0+ 内核的标准：**Initial Window (`TCP_INIT_CWND`) = 10 MSS**（早期老标准只有 2~4 MSS）。初始给 10 个包（约 14.6KB）能让绝大多数短小 HTTP/RPC 请求在第一个 RTT 内无需等待慢启动翻倍就一次性发完！

#### 模块 2：连续推送 4MB 载荷驱动 ACK 时钟与慢启动爬窗

```cpp
// 连续发送 64 块 * 64KB = 4MB 数据，同时接收线程在另一端高速 recv() 抽干并回传 ACK
std::vector<char> payload(64 * 1024, 'A');
for (int i = 0; i < 64; ++i) {
    size_t sent = 0;
    while (sent < payload.size()) {
        ssize_t n = send(sfd, payload.data() + sent, payload.size() - sent, MSG_NOSIGNAL);
        if (n < 0) {
            if (errno == EINTR) continue;
            break;
        }
        sent += static_cast<size_t>(n);
    }
}
// 发送完 4MB 后再次采样，观测 ACK 返回驱动的 cwnd 增长与微秒级 SRTT 收敛
print_tcp_info(sfd, "After 4MB Send ");
```

### 3.2 完整可编译源码与分步执行

#### 步骤 1：创建本课实验目录

- **这一步干什么**：创建独立的 `~/cs-lab/net-10` 实验目录并进入。

```bash
mkdir -p ~/cs-lab/net-10 && cd ~/cs-lab/net-10
```

- **参数与符号逐个解释**：
  - `mkdir -p`：递归创建目录，已存在则忽略。
  - `&& cd`：创建成功后立即切换进该目录。
- **预期输出**：无报错，当前工作路径变为 `~/cs-lab/net-10`。

#### 步骤 2：编写完整源码 `net10_tcp_info.cpp`

将上述内核状态观测函数与 4MB 吞吐压测线程拼装如下，保存为 `net10_tcp_info.cpp`：

```cpp
// 文件名：net10_tcp_info.cpp
#include <arpa/inet.h>
#include <cerrno>
#include <cstring>
#include <iostream>
#include <netinet/in.h>
#include <netinet/tcp.h> // tcp_info, TCP_INFO, TCP_CONGESTION
#include <sys/socket.h>
#include <thread>
#include <unistd.h>
#include <vector>

constexpr uint16_t kPort = 19095;

void print_tcp_info(int fd, const char* stage) {
    tcp_info info{};
    socklen_t len = sizeof(info);
    if (getsockopt(fd, IPPROTO_TCP, TCP_INFO, &info, &len) == 0) {
        char algo[32]{};
        socklen_t alen = sizeof(algo);
        if (getsockopt(fd, IPPROTO_TCP, TCP_CONGESTION, algo, &alen) != 0) {
            std::strncpy(algo, "unknown", sizeof(algo) - 1);
        }
        std::cout << "[" << stage << "] algo=" << algo
                  << " mss=" << info.tcpi_snd_mss << "B"
                  << " cwnd=" << info.tcpi_snd_cwnd
                  << " ssthresh=" << info.tcpi_snd_ssthresh
                  << " rtt=" << info.tcpi_rtt << "us"
                  << " rto=" << info.tcpi_rto << "us"
                  << " retrans=" << info.tcpi_total_retrans << "\n";
    }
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

    std::thread receiver([&] {
        int cfd = accept(lfd, nullptr, nullptr);
        if (cfd < 0) return;
        std::vector<char> buf(65536);
        size_t total = 0;
        while (true) {
            ssize_t n = recv(cfd, buf.data(), buf.size(), 0);
            if (n < 0) {
                if (errno == EINTR) continue;
                break;
            }
            if (n == 0) break;
            total += static_cast<size_t>(n);
        }
        std::cout << "[Receiver] Drained total " << total / (1024 * 1024) << " MB\n";
        close(cfd);
    });

    int sfd = socket(AF_INET, SOCK_STREAM, 0);
    connect(sfd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr));
    print_tcp_info(sfd, "After Handshake");

    std::vector<char> payload(64 * 1024, 'A');
    for (int i = 0; i < 64; ++i) {
        size_t sent = 0;
        while (sent < payload.size()) {
            ssize_t n = send(sfd, payload.data() + sent, payload.size() - sent, MSG_NOSIGNAL);
            if (n < 0) {
                if (errno == EINTR) continue;
                break;
            }
            if (n == 0) break;
            sent += static_cast<size_t>(n);
        }
    }
    print_tcp_info(sfd, "After 4MB Send ");

    close(sfd);
    receiver.join();
    close(lfd);
    return 0;
}
```

#### 步骤 3：编译 `net10_tcp_info.cpp`

- **这一步干什么**：将源码编译为可执行程序 `tcp_info`。

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra net10_tcp_info.cpp -o tcp_info
```

- **参数与符号逐个解释**：
  - `-std=c++20 -O2`：启用 C++20 标准与二级优化。
  - `-pthread`：链接 POSIX 线程库。
  - `-Wall -Wextra`：开启全面编译警告。
  - `-o tcp_info`：指定输出二进制名为 `tcp_info`。
- **预期输出**：无报错或警告，当前目录生成 `tcp_info`。

#### 步骤 4：运行实验并逐项解读内核 `tcp_info` 度量快照

- **这一步干什么**：运行 `./tcp_info`，对比握手刚结束与发送 4MB 数据后的协议栈参数变化。

```bash
./tcp_info
```

- **预期输出与关键字段解读**：

```text
[After Handshake] algo=cubic mss=32768B cwnd=10 ssthresh=2147483647 rtt=42us rto=204000us retrans=0
[After 4MB Send ] algo=cubic mss=32768B cwnd=24 ssthresh=2147483647 rtt=18us rto=204000us retrans=0
[Receiver] Drained total 4 MB
```

- **结果怎么看**：
  - `mss=32768B`：因为走的是本地回环网卡 `lo`（MTU 高达 `65536`），内核自动协商出了 `32KB` 的超大 MSS（物理以太网 MTU `1500` 下此处为 `1448B` 或 `1460B`）。
  - `cwnd=10` $\rightarrow$ `cwnd=24`：刚完成三次握手时，初始拥塞窗口严格遵循 RFC 6928 的 `10 MSS`；发送 4MB 数据并收到对端密集的 ACK 后，慢启动算法将 `cwnd` 推高到了 `24 MSS`（约 `768KB`）。
  - `ssthresh=2147483647`：在尚未发生任何丢包或重传（`retrans=0`）之前，内核的初始慢启动阈值被设为无穷大（`INT_MAX`）。
  - `rtt=18us` vs `rto=204000us`：本地环回口的平滑往返延迟 `SRTT` 仅有 `18 微秒`，但内核计算出的超时重传阈值 `RTO` 依然保底在 `204,000 微秒 (204ms)`，直观印证了 Linux `TCP_RTO_MIN = 200ms` 的安全下限设计！

#### 步骤 5：查看当前 Linux 系统已启用的拥塞控制算法与网卡队列规则

- **这一步干什么**：用 `sysctl` 检查本机内核当前默认的拥塞控制算法以及默认的数据包排队规则（qdisc）。

```bash
sysctl net.ipv4.tcp_available_congestion_control net.ipv4.tcp_congestion_control net.core.default_qdisc
```

- **参数与符号逐个解释**：
  - `sysctl`：读取或动态修改 Linux 内核 `/proc/sys/` 下运行时参数的工具。
  - `net.ipv4.tcp_available_congestion_control`：当前内核已加载、可供进程通过 `setsockopt(TCP_CONGESTION)` 选用的拥塞算法列表。
  - `net.ipv4.tcp_congestion_control`：新建 TCP 连接默认使用的拥塞控制算法。
  - `net.core.default_qdisc`：内核网络层默认使用的队列调度器（BBR 要求配套 `fq`）。
- **预期输出与关键字段解读**：

```text
net.ipv4.tcp_available_congestion_control = reno cubic bbr
net.ipv4.tcp_congestion_control = cubic
net.core.default_qdisc = fq_codel
```

- **结果怎么看**：只要 `available` 列表里包含 `bbr`（或执行 `sudo modprobe tcp_bbr` 加载后），你甚至不需要改全局配置，就能直接在 C++ 代码里对特定的跨国长连接单独调用 `setsockopt(sfd, IPPROTO_TCP, TCP_CONGESTION, "bbr", 3)` 动态启用 BBR！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：在代码里自作聪明调用 `setsockopt(SO_RCVBUF / SO_SNDBUF)` 写死缓冲区大小

- **❌ 错误写法**：
  ```cpp
  int buf_sz = 64 * 1024;
  // 灾难后果：一旦显式调用 setsockopt 设置了 SO_RCVBUF，Linux 内核会立刻关闭该连接的接收缓冲区自动调优 (Auto-Tuning)！
  // 在跨国千兆专线上，rwnd 被永久锁死在几万字节，吞吐量直接暴跌 95% 以上！
  setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &buf_sz, sizeof(buf_sz));
  ```
- **✅ 正确写法**：
  ```cpp
  // 业务代码里绝不要手动设置 SO_RCVBUF / SO_SNDBUF！
  // 完全交给 Linux 内核 tcp_moderate_rcvbuf = 1 自动根据实测 BDP 在 tcp_rmem (默认 4KB ~ 6MB+) 之间动态伸缩。
  ```

### 4.2 踩坑 2：低延迟 RPC 采用 `Write-Write-Read` 模式，却未开启 `TCP_NODELAY` 踩中 40ms 毛刺

- **❌ 错误现象与根因**：
  客户端先调一次 `send(fd, header, 4, 0)` 发帧头，紧接着再调一次 `send(fd, body, 50, 0)` 发帧体，然后等待服务端响应（`Write-Write-Read`）。
  结果在局域网 `RTT < 0.2ms` 的机器上，每次请求却固定卡顿 **40ms**！
  **根因**：第 1 次 `send(4B)` 发出后，服务端内核的 **Delayed ACK（延迟确认）** 想等服务端回包时捎带确认，于是憋着不回 `ACK`；而客户端内核默认开启的 **Nagle 算法** 规定“在途还有未确认小包时，禁止发出第 2 个小包 `body`”——双方大眼瞪小眼死等 40ms 直到服务端延迟确认定时器超时！
- **✅ 正确写法（双管齐下根治）**：
  ```cpp
  // 1. 所有低延迟 RPC / 游戏 / 金融行情 Socket 建链后一律开启 TCP_NODELAY 禁用 Nagle 算法
  int one = 1;
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));

  // 2. 应用层严格遵守 NET-07 规范：先把 Header 和 Body 拼进同一个连续缓冲区（或用 writev 聚集写）一次发出！
  ```

### 4.3 踩坑 3：应用层背压加法溢出、墙上时钟算超时与盲目重放非幂等写请求

- **无符号加法溢出**：检查发送队列硬上限不能写 `bytes_ + n > hard`（大 `n` 会回绕变小），必须写成 `n > hard - bytes_`（前提 `bytes_ <= hard`）。
- **用 `system_clock` 或每次 `EINTR` 重置相对 `timeout`**：墙上时钟可能被 NTP 回拨；被信号打断后若每次重置完整相对超时，总等待会远超预算。应以 `std::chrono::steady_clock` 保存绝对 deadline，每次重算剩余毫秒。
- **把 TCP 段重传混同为应用层请求重试**：`send` 返回成功只说明本地接纳；断线无响应时远端可能已执行但回包丢失。非幂等写请求（如扣款 余额 `+1`）绝不能默认自动重发。

---

## 五、自测与面试追问

1. 如果接收端消费太慢，在返回的 ACK 中通告了 `rwnd = 0`（零窗口），发送端随即停止发包；过了一会儿接收端腾出了 32KB 空间并主动发了一个 `rwnd = 32768` 的窗口更新 ACK，但**这个更新 ACK 在半路丢了**！此时双方会陷入永久死锁吗？
2. 既然快速重传在收到 **3 个重复 ACK** 时就能知道哪个包丢了并立刻补发，为什么还需要 **SACK（Selective Acknowledgment，选择性确认）**？一个 TCP 报文最多能携带几个 SACK 块？
3. 为什么开启 BBR 拥塞控制时，官方强烈要求将 `net.core.default_qdisc` 从默认的 `pfifo_fast` 改为 `fq`（Fair Queue）？

> [!tip]- 💡 点击查看解析
> 1. **零窗口防死锁机制——持续计时器（Persist Timer）与零窗口探测（ZWP）**：
>    绝不会死锁！因为纯 `ACK` 报文不消耗序列号，它本身没有超时重传机制；为了防止窗口更新 `ACK` 丢失导致双方无限互等，发送方一旦收到 `rwnd = 0`，就会立即启动**持续计时器（Persist Timer）**。
>    定时器到期后，发送方会主动发出一枚仅携带 **1 字节数据**的**零窗口探测包（Zero Window Probe, ZWP）**。由于它带有 1 字节载荷（消耗序列号），接收端收到后必须回传携带当前最新 `rwnd` 的 `ACK`，从而打破僵局！
> 2. **SACK 的核心价值与 40B 选项空间上限**：
>    - 传统累计确认（Cumulative ACK）只有一个 `ack` 字段，只能告诉发送端“你发来的第 `1000` 字节丢了”；如果同一个窗口内同时丢了第 `1000`、`3000`、`5000` 三个包，发送端没法知道 `2000` 和 `4000` 其实已经到了，只能要么每过一个 RTT 修补一个洞，要么盲目重传 `1000` 之后的所有包。
>    - 开启 **SACK** 后，接收端在 TCP 首部 Options 里显式填入**已经收到的不连续块左右边界**（例如 `[2000..3000]`、`[4000..5000]`），发送端看一眼就能在同一个 RTT 内把所有空洞精准补齐！
>    - **个数上限**：TCP Options 区最大只有 **40 字节**。SACK 选项固定占 2B 头（Kind + Length），每描述一个已收到区间需要 `左边界(4B) + 右边界(4B) = 8B`。因此在不带其他选项时最多装 $\lfloor(40-2)/8\rfloor = 4$ 个 SACK 块；而现代 Linux 默认常驻开启 12B 的 `Timestamps` 时间戳选项，剩余 28B 最多只能携带 **3 个 SACK 块**。
> 3. **为什么 BBR 离不开 `fq` 的 Pacing 整形**：
>    传统 CUBIC 只管“窗口允许发多少包”，只要窗口有额度就把几十个包像机关枪一样在几微秒内成串突发（Burst）喷进网卡，极易瞬间打爆浅缓冲区交换机。而 BBR 的灵魂不仅在于算出 `cwnd = BDP`，更在于要求数据包按照实测瓶颈带宽 `BtlBw` 的速率**均匀间隔发射（Pacing）**。在 Linux 4.9~4.12 早期内核中，TCP 栈把微秒级 Pacing 定时发射的工作委托给了 `tc-fq` 队列调度器（Linux 4.13+ 虽增加了 TCP 内置 Pacing 回退，但 `fq` 依然能提供最精准的多流公平调度与低 CPU 开销）。

---

## 六、本课通关打卡

- [ ] 能画出发送方滑动窗口 4 区域与 `SND.UNA` `SND.NXT` 游标关系，并会用 $\text{BDP} = \text{Bandwidth} \times \text{RTT}$ 计算千兆专线所需窗口大小
- [ ] 已在本地分步编译运行 `net10_tcp_info.cpp`，通过 `TCP_INFO` 亲眼观测到 `cwnd` 从初始值 `10` 慢启动爬升以及 `rto >= 200ms` 的内核实据
- [ ] 能清晰阐述 CUBIC（基于丢包，易致 Bufferbloat 与弱网降速）与 Google BBR（基于 `BtlBw` $\times$ `RTprop` 模型匀速巡航）的根本差异，以及 Nagle + Delayed ACK 40ms 毛刺的根治方案

---

## 巩固自测与动手改写

### 慢连接背压、双超时与有限重试教学机制模型（纯逻辑时钟，非真实网络 `sleep` 实测）

> [!warning] 实验边界说明
> 下面的 `Outbox`、`Budget` 与 `retry_delay` 是**纯内存教学机制模型**（通过注入单调递增逻辑刻度验证边界，**没有创建真实 socket，没有 `sleep` 等待、真实网络重连、地址重解析或内核拥塞控制实测**），与上文 Linux `TCP_INFO` 实验互补。

**预测**：请求从时刻 `0` 开始，总预算 `100ms`、空闲预算 `40ms`。如果在 `30`、`60`、`90` 毫秒都真正推进了字节，时刻 `90` 时最后还能等多久？若 `90` 只有就绪通知但没有推进字节，空闲截止停在哪里？

> [!hint]- 不确定哪个时间会变时
> 分开写下总截止和空闲截止两条线，只有一条线会随真实字节进展右移。

> [!tip]- 展开核对
> 若 `90` 推进了字节，空闲截止右移到 `130`，总截止仍是 `100`，取较早者 `100 - 90 = 10ms`。若 `90` 只是空就绪没有推进字节，空闲截止仍停在 `60 + 40 = 100`（恰好也撞到 `100`）。

#### 状态与边界验证表

| 模块 | 输入操作 逻辑刻度 | 关键状态变化 | 验收结论 |
| :--- | :--- | :--- | :--- |
| **`Outbox`** | `admit(3)` → `admit(3)` → `admit(1)` | `bytes_: 0 → 3 → 6` (`paused_=true`) → 拒绝 `1` | 达高水位 `6` 后即使未达硬限 `8` 也暂停接纳。 |
| **`Outbox`** | `drained(4)` → `admit(7)` | `bytes_: 6 → 2` (`paused_=false`) → 拒绝 `7` | 降到低水位 `2` 恢复；`7 > 8 - 2` 触硬限被拒且保持 `2`。 |
| **`Budget`** | `progress(10)` → 查 `49` `50` | 空闲时长 `39ms` vs `40ms` | 按 `>=` 约定，`49` 未超时、`50` 恰好空闲超时。 |
| **`Budget`** | `progress(90)` → 查 `100` | 总时长 `100 - 0 = 100ms` | 零星进展不可延后总截止时间。 |
| **`retry_delay`** | `attempt = 0, 1, 2, 3` `idempotent = false` | `10, 20, 40` → `nullopt` `nullopt` | 总退避 `70ms`，超限与非幂等均拒绝。 |

```cpp
// C++17：字节水位、单调逻辑时钟、有限重试（教学机制模型，无 socket、无真实等待）。
#include <chrono>
#include <iostream>
#include <optional>
#include <stdexcept>

using Millis = std::chrono::milliseconds; // duration 表示时长，本例也用作从启动起的逻辑刻度。
class Outbox {
    std::size_t bytes_ = 0;
    bool paused_ = false;
public:
    bool admit(std::size_t n) {
        // n > hard - bytes 防止加法溢出；先检查上限，再修改状态。
        if (paused_ || n > 8 - bytes_) return false;
        bytes_ += n;
        if (bytes_ >= 6) paused_ = true; // 高水位暂停新的上游任务。
        return true;
    }
    void drained(std::size_t n) {
        if (n > bytes_) throw std::logic_error("drain beyond pending bytes");
        bytes_ -= n;
        if (bytes_ <= 2) paused_ = false; // 低水位恢复，避免临界点反复开关。
    }
    std::size_t bytes() const { return bytes_; }
    bool paused() const { return paused_; }
};
class Budget {
    Millis started_{0}, progress_{0};
public:
    void progress(Millis now) { progress_ = now; } // 仅在实际推进字节时刷新。
    bool expired(Millis now) const {
        return now - started_ >= Millis{100} || now - progress_ >= Millis{40};
    }
};
std::optional<Millis> retry_delay(unsigned attempt, bool idempotent) {
    if (!idempotent || attempt >= 3) return std::nullopt;
    // attempt 先限界再移位；生产中再叠加有界随机抖动与总截止时间。
    return Millis{10 * (1 << attempt)};
}

int main() {
    try {
        Outbox outbox;
        if (!outbox.admit(3) || !outbox.admit(3) || !outbox.paused() || outbox.admit(1))
            throw std::logic_error("high water failed");
        outbox.drained(4); // 从 6 降到 2，恢复接纳。
        if (outbox.paused() || outbox.admit(7) || outbox.bytes() != 2)
            throw std::logic_error("low water/hard limit failed");
        Budget budget;
        budget.progress(Millis{10});
        if (budget.expired(Millis{49}) || !budget.expired(Millis{50}))
            throw std::logic_error("idle deadline failed");
        budget.progress(Millis{90});
        if (!budget.expired(Millis{100})) throw std::logic_error("total deadline extended");
        int total_delay = 0;
        for (unsigned attempt = 0; attempt < 3; ++attempt) {
            auto delay = retry_delay(attempt, true);
            if (!delay) throw std::logic_error("missing retry");
            total_delay += static_cast<int>(delay->count());
        }
        if (retry_delay(3, true) || retry_delay(0, false) || total_delay != 70)
            throw std::logic_error("unbounded/unsafe retry");
        std::cout << "pending=2 resumed=1 timeout=1 retry_delays=10,20,40\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

### 六道自测检查题（教学自编）

#### Q01 · 新学

> [!question] 检查 1/6
> 有 TCP 流控为什么仍需要应用层背压和发送队列上限？

> [!tip]- 回答后核对
> TCP 流控限制传输到对端的字节进展，不能自动限制应用已经生成的任务、响应和内存队列。生产持续快于消费时应用内存仍会增长，因此需按字节或任务明确限额，并把暂停、拒绝等能力反馈到上游；单连接限额之外还需考虑全局总量。

- [ ] 能独立回答，并说明适用边界。

#### Q02 · 新学

> [!question] 检查 2/6
> 硬上限 `8`、高水位 `6`、低水位 `2` 分别在代码中做什么？

> [!tip]- 回答后核对
> 硬上限保证接纳后不超 `8`，先用 `n > 8 - bytes_` 检查避免加法溢出；达到 `6` 即暂停新上游任务，只有排到 `2` 或以下才恢复。高低水位之间的滞回减少频繁切换；暂停期间即使尚未达硬上限也按策略拒绝，不把已接纳工作悄悄丢掉。

- [ ] 能独立回答，并说明适用边界。

#### Q03 · 巩固

> [!question] 检查 3/6
> `progress` 在刻度 `10` 更新，`49`、`50`、`100` 的超时结果怎样推导？

> [!tip]- 回答后核对
> 空闲预算 `40`，总预算 `100`。`49 - 10 = 39`，尚未空闲超时；`50 - 10 = 40`，按 `>=` 触发。即使后来把 `progress` 更新到 `90`，`100 - start = 100` 仍达到总截止时间，少量进展不能无限延长总请求。刻度必须单调，不能使用会被校时回拨的墙上时钟计算预算。

- [ ] 能独立回答，并说明适用边界。

#### Q04 · 新学

> [!question] 检查 4/6
> `poll` 被 `EINTR` 打断后重新使用完整 `timeout` 有何问题？

> [!tip]- 回答后核对
> 每次重新等完整相对时长会延后总截止时间，频繁中断可能导致实际等待远超预算。应先保存 `steady_clock` 的绝对 deadline，每次按当前时刻重算剩余量，再交给 `poll`；`timeout` 仍会受精度和调度影响，不是硬实时完成承诺。

- [ ] 能独立回答，并说明适用边界。

#### Q05 · 复习

> [!question] 检查 5/6
> 连接断开但已 `send` 成功，没有响应，为什么不能默认重发写请求？

> [!tip]- 回答后核对
> `send` 只代表本地接纳，远端可能已执行但响应丢失，此时结果未知；重连只恢复通道，不撤销先前副作用。自动重试要依赖可安全重复的语义、可靠去重或能确认未执行；TCP 段重传与应用请求重试不是同一层。超时也不证明远端取消成功。

- [ ] 能独立回答，并说明适用边界。

#### Q06 · 巩固

> [!question] 检查 6/6
> `retry_delay` 为什么先检查 `attempt < 3`？本例的退避还缺哪些真实恢复工作？

> [!tip]- 回答后核对
> 先限界既限定最多三次，也避免无界移位及指数增长。示例只算出 `10`、`20`、`40` 并在不安全重复时拒绝，不进行实际等待或连接；真实系统还需总期限、有界抖动、重新解析与认证、旧连接失效和未完成请求的明确结果。

- [ ] 能独立回答，并说明适用边界。

### 动手改写练习（EX）

> [!question] 改写任务
> 基于上面内嵌的逻辑时钟教学模型，将水位改为低 `3`、高 `8`、硬上限 `10`，构造到高水位暂停、降到 `4` 不恢复、降到 `3` 恢复；总时限改 `120`，验证 `119` 与 `120` 边界，并维持三次重试上限。

> [!hint]- 卡住时先看提示
> 思路：按低水位 `3`、高水位 `8`、硬上限 `10` 追踪状态机：触及 `8` 暂停写入，降到 `4` 仍保持暂停（防抖滞回），降到 `3` 才恢复。总时限 `120` 时分别测试 `119`（未超）与 `120`（超时边界）。

> [!tip]- 参考方法与验收
> 把硬限检查改为 `n > 10 - bytes_`，暂停阈值 `>= 8`，恢复阈值 `<= 3`。先 `admit(4)` 两次达到 `8` 并暂停，`drained(4)` 剩 `4` 仍暂停，再 `drained(1)` 剩 `3` 恢复；随后 `admit(8)` 必须拒绝且剩余仍为 `3`。`Budget` 总预算改 `120`，测试前在刻度 `110` 更新 `progress` 以避开空闲超时，要求 `expired(119) == false`、`expired(120) == true`；再单测 `40` 毫秒空闲边界。`retry_delay` 第四次与非幂等路径仍 `nullopt`，测试注入刻度，不用 `sleep`。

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

### 1. [易混辨析] TCP 的“流量控制”和“拥塞控制”有什么本质区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**流量控制**是端到端的，解决“**接收端**处理不过来、接收缓冲区快满了”的问题（靠接收窗口 `rwnd`）；**拥塞控制**是全局网络的，解决“**中间路由器/链路**扛不住、网络快堵死了”的问题（靠拥塞窗口 `cwnd`）。
> - **原理解释**：接收端每次发 ACK 时都会在 TCP 首部里通告自己当前剩余的可用接收缓存 `rwnd`；而 `cwnd` 是发送端根据丢包或 RTT 变化自己动态估算的。二者最终共同约束发送端：**实际发送窗口 = `min(rwnd, cwnd)`**，谁更小就听谁的。
> - **常见误区**：把滑动窗口直接等同于拥塞控制；其实滑动窗口机制首先服务于流量控制与流水线传输，`cwnd` 是叠加在其上的网络保护限制。

### 2. [基础必答] 传统基于丢包的 TCP 拥塞控制包含哪四个阶段？`cwnd` 各自怎么变化？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：四个阶段是**慢启动（Slow Start）**、**拥塞避免（Congestion Avoidance）**、**快重传（Fast Retransmit）**、**快恢复（Fast Recovery）**。
> - **原理解释**：① **慢启动**：初始 `cwnd` 较小（现代 Linux 常见 10 MSS），当 `cwnd < ssthresh` 时每经过一个 RTT 翻倍（指数增长）；② **拥塞避免**：达到 `ssthresh` 后转为每 RTT 加 1 MSS（线性试探）；③ **快重传**：收到 **3 个重复 ACK** 不等超时就立刻补发丢失报文段；④ **快恢复**：配合快重传把 `ssthresh` 减半并把 `cwnd` 调到新门限附近直接进入线性拥塞避免。而如果发生的是**超时重传（RTO）**，说明拥塞很严重，会直接把 `ssthresh = cwnd/2` 且把 `cwnd` 打回初始值重新慢启动。
> - **常见误区**：字面理解“慢启动”以为增长速度很慢；它只是起点小，其实是指数级翻倍增长，真正慢的是“拥塞避免”的线性增长。

### 3. [基础必答] 什么是“队头阻塞（Head-of-Line Blocking）”？TCP 层面为什么会出现？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：因为 TCP 承诺向应用层按严格序号**有序交付**字节流，一旦前面某个报文段丢包，即使后面的报文段已经完好到达内核接收缓冲区，也必须扣在那里干等丢包重传补齐，不能先交给应用程序。
> - **原理解释**：这种“一个包丢了拖住后面所有无关数据”的现象就是 TCP 传输层队头阻塞。在弱网丢包场景下，即使 HTTP/2 在同一条 TCP 连接上复用了多个逻辑请求流，只要底层 TCP 丢一个包，所有流都会被一起卡住；这也是 HTTP/3 改用基于 UDP 的 QUIC（每个 Stream 独立有序）的原因。
> - **常见误区**：以为只要把 HTTP/1.1 升级到 HTTP/2 就能彻底消除一切队头阻塞；HTTP/2 消除的是 HTTP 应用层队头阻塞，但**没法消除** TCP 传输层队头阻塞。

### 4. [机制追问] TCP 的超时重传时间（RTO）为什么不能写死成一个固定常数？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：因为不同链路（同机房 <1ms 与跨洋 200ms）和不同网络负载下的往返时延（RTT）差异巨大；RTO 必须根据实时采样的 RTT 与抖动偏差动态自适应计算，并且每次重传失败还要指数退避加倍。
> - **原理解释**：如果 RTO 设得太短，正常稍微慢一点的包就被误判丢包而大量重传，反而加剧网络拥塞；如果设得太长，真丢包时连接会白白卡死很久才恢复。经典 RFC 算法同时维护平滑往返时间 `SRTT` 和方差估算 `RTTVAR`，让 `RTO = SRTT + 4 * RTTVAR`，并配合 Karn 算法避免把重传包的 ACK 混进采样导致估算失真。
> - **常见误区**：觉得只要把重传超时改小到 50ms 就能让跨城弱网应用变快；实际只会引发重传风暴。

### 5. [易混辨析] 基于丢包的传统拥塞控制（如 CUBIC）和基于模型的 BBR 核心思路差在哪里？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：CUBIC 等传统算法把“**丢包**”当作网络拥塞的信号，倾向于把路由器缓冲区填满直到溢出丢包才降速；BBR 通过实时估算**最大瓶颈带宽（BtlBw）**和**最小往返延迟（RTprop）**，主动把发包速率控在刚好跑满管道又不堆积队列的最佳点。
> - **原理解释**：在缓冲区很大（Bufferbloat）或存在随机无线丢包的链路上，传统算法要么推高排队延迟，要么因误判随机丢包把速度砍半；BBR 则能在高丢包率的长肥管道中保持更高吞吐和更低排队时延。注意在极小缓冲区竞争流场景下，BBR 的公平性仍需结合具体版本（如 BBRv1/v2/v3）评估。
> - **常见误区**：以为开启 BBR 就能凭空突破物理带宽上限；它只能更高效地利用已有带宽并减少无效排队延迟。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]]
- **下一课**：[[NET-11_DNS解析HTTP报文状态机与TLS握手]]
- **进度打勾**：[[00_学习总控台(MOC)#06. 计算机网络与《Beej 网络编程指南》（11 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

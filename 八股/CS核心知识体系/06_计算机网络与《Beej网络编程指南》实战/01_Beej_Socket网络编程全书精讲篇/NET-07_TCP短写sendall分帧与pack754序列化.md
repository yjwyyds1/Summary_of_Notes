---
id: NET-07
title: "NET-07：TCP 短写 sendall、分帧与 pack754 序列化"
aliases:
  - NET-07
  - TCP粘包拆包与分帧
  - sendall与IEEE754序列化
module: "06_计算机网络与《Beej网络编程指南》实战"
source_books:
  - "《Beej's Guide to Network Programming》Ch.7.4 & Ch.7.5"
  - "《Designing Data-Intensive Applications》Ch.4"
prerequisites:
  - "[[NET-04_TCP可靠收发与UDP_talker_listener实战]]"
status: todo
estimated_minutes: 55
tags:
  - network
  - tcp-framing
  - serialization
  - sendall
  - beej
---

# NET-07：NET-07：TCP 短写 sendall、分帧与 pack754 序列化

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底抛弃“一次 `send` 对应一次 `recv`”的错觉，掌握 `send_all` 抗短写、Length-Prefix 分帧协议以及防 OOM 防未定义行为（UB）的工业级二进制序列化实战。
> - **课程脉络**：上一课 [[NET-06_poll事件驱动与pollserver动态扩容]] ｜ 下一课 [[NET-08_Linux_epoll_LT与ET及Reactor架构]]
> - **跨科联动**：[[NET-01_Beej网络心智SOCK_STREAM_DGRAM与字节序]] · [[CSAPP-01_整数补码位运算与溢出边界]]

> [!note] 入门过渡与最低通关（先从 2 字节大端头切出 `cat`）
> 把两个进程想象成在同一台电脑 `127.0.0.1:8080` 上各自拥有独立内存的程序：不能传递内存地址，只能约定字节含义（**协议**）。如果两次发送 `cat` 和 `dog` 被拼成 `catdog`，接收端光靠切片无法区分 `cat|dog` 还是 `ca|tdog`。
> - **最小帧直觉**：在每条正文前加 **2 字节无符号大端长度头**（只算正文字节数，不含头）。`cat` 后跟空消息编码为 `00 03 63 61 74 00 00`——`03` 是数值 `3`（不是 ASCII `'3'` 即 `0x33`）；解码用 `(length << 8) | byte` 累积，编码用 `(size >> 8) & 0xff` 与 `size & 0xff` 拆出高低字节。
> - **最低通关**：能把任意字节切片接回上一片，指出当前还差几个字节，并分清“空消息（`00 00`）”“空字节流”和“半帧截断 EOF”三种状态。
> - **可暂缓**：手写结构体布局与 `pack754` 浮点序列化细节可先跳过，先吃透增量分帧状态机。

---

## 一、为什么需要这个设计？（从痛点到直觉）

许多网络编程初学者默认“发送端调一次 `send(100B)`，接收端调一次 `recv()` 就一定能原封不动收到 100B”。在真实公网或高并发压测下，这种假设会在三个致命环节上彻底崩塌：

1. **短写（Partial Send）无声截断数据**：
   `send(fd, buf, 100000, 0)` 并不是把数据直接发到网线上，而是拷贝进内核的**发送缓冲区（`sk_sndbuf`）**。
   如果此时内核缓冲区只剩 `30000` 字节空位，内核拷完这 `30000` 字节就会立刻返回 `30000`；若业务代码不检查返回值并循环补发，剩下 `70000` 字节就会被静默丢弃。
2. **字节流无边界（所谓“粘包与拆包”）**：
   TCP（`SOCK_STREAM`）底层就像**一根没有刻度线的自来水管**，内核为了吞吐效率，既可能把你连续发送的两笔订单合并成一个 TCP 段发走（粘连），也可能因 MTU 限制或窗口收缩把一笔订单切成三段先后送达（拆包）。
   因此，应用层必须自己在字节流里打上**“长度路标（Framing）”**，接收端才能精准切出每一条独立消息。
3. **裸发 C++ `struct` 引发跨平台灾难**：
   直接调用 `send(fd, &my_struct, sizeof(my_struct), 0)` 会把编译器自动插入的**未初始化内存对齐填充（Padding）**泄漏到网络上。
   更糟的是，不同架构的大小端字节序不同，且如果结构体内含 `std::string` 或指针，发过去的只是本机虚拟内存地址，对端解引用必触发 `SIGSEGV` 崩溃。

同时要看清适用边界：**本课实现的阻塞循环版 `send_all()` `recv_all()` 适用于独立同步线程、客户端 SDK 或测试工具**。如果在单线程非阻塞 `epoll` 事件循环（详见下一课 [[NET-08_Linux_epoll_LT与ET及Reactor架构]]）中遇到慢速连接，绝不能在原地死循环等待，而应当改为“非阻塞读入每连接 `InputBuffer` + 状态机增量切帧”。

> [!summary] ⚡ 核心结论
> 1. **永远循环 `send_all()`**：只要 `send()` 返回值 `0 < n < len`，就必须推进源缓冲区指针 `data + sent`，循环补发剩余的 `len - sent` 字节。
> 2. **TCP 无边界，应用层必须分帧**：工业界高性能二进制协议首选 **Length-Prefix（4B 大端长度头 + 变长体）**，且必须严格校验长度上下界防 OOM 与无符号下溢。
> 3. **显式序列化取代裸发结构体**：逐字段转网络大端序并通过 `std::memcpy` 写入连续字节数组，彻底消灭结构体 Padding、大小端差异与未对齐访问崩溃。
> 4. **浮点数无损跨平台打包**：用 C++20 `std::bit_cast<uint64_t>` 提取 IEEE 754 `double` 的 64 位比特模式，再配合 `htobe64` 转为大端字节序，避开指针强转的严格别名 UB。

---

## 二、核心原理分步讲透

### 2.1 为什么 `send()` 和 `recv()` 会只完成一半？

要理解短写与短读，必须先看清用户态缓冲区与内核 Socket 缓冲区之间的搬运边界：
- **内核 `tcp_sendmsg()` 的真实行为**：在默认阻塞模式下，当调用 `send(fd, data, len, 0)` 时，若内核发送缓冲区**完全满了（0 字节可用）**，进程会被挂起等待对端 ACK 腾出空间。但只要内核发送缓冲区里**还有哪怕 1 个字节的空位**（例如剩余 `32KB`，而你请求发 `100KB`），内核把这 `32KB` 拷进去后就会认为“本次系统调用已取得进展”，直接返回 `32768`！
- **内核 `tcp_recvmsg()` 的真实行为**：同理，调用 `recv(fd, buf, 100, 0)` 时，只要内核接收缓冲区里已经有哪怕 `3` 个字节到达（比如一帧的 4 字节长度头还在半路被拆成了两截），`recv()` 就会立即把这 `3` 个字节拷给你并返回 `3`，绝不会替你傻等凑齐 `100` 字节。

### 2.2 Length-Prefix（长度前缀）协议分帧状态机

为了让接收端从散碎或粘连的字节流中 100% 还原每一条消息，最经典的工业方案是在每条消息前加一个**固定 4 字节的网络大端无符号整数 `body_len`**，声明紧随其后的消息体（Body）占多少字节：

```mermaid
stateDiagram-v2
    [*] --> ReadHeader: "阶段 1：等待接收 4 字节大端长度头"
    ReadHeader --> ReadHeader: "累计字节不足 4B，继续调用 recv 补齐"
    ReadHeader --> ValidateLen: "凑齐 4B，用 ntohl 解出主机序 body_len"
    ValidateLen --> ErrorClose: "body_len < 最小合法值 或 > 最大上限 (立刻断链防攻击)"
    ValidateLen --> ReadBody: "长度合法，分配 body_len 字节缓冲区"
    ReadBody --> ReadBody: "累计载荷不足 body_len，继续调用 recv 补齐"
    ReadBody --> DispatchMsg: "精确凑齐 body_len 字节，反序列化并交付业务层"
    DispatchMsg --> ReadHeader: "复位状态，紧接着解析字节流中的下一帧"
```

为什么 `ValidateLen`（长度合法性校验）是生死攸关的一步？
1. **防御恶意超大包 OOM**：假设攻击者伪造了 4 字节 `0x7FFFFFFF`（约 2GB）发给你，如果服务端不设 `kMaxFrameSize`（例如 1MB）上限就直接 `std::vector<uint8_t> body(body_len)`，单条连接就能瞬间打爆服务器内存触发 OOM Killer。
2. **防御无符号整数下溢（Underflow）**：假设协议规定帧体前 `10` 字节是固定头（2B ID + 8B 价格），剩余 `body_len - 10` 字节是变长字符串。如果攻击者发来 `body_len = 4`，无符号减法 `4u - 10u` 会下溢回绕成约 `42.9 亿`，紧接着拷贝字符串就会越界崩溃！

### 2.3 三大主流 TCP 应用层分帧方案对比

| 分帧方案 | 核心原理 | 核心优点 | 局限性与典型代表协议 |
| :--- | :--- | :--- | :--- |
| **定长帧（Fixed-Length）** | 每条消息固定占 $K$ 字节，不足补零 | 实现最简，无需解析头部 | 空间浪费极严重，缺乏扩展性；仅用于极简传感器遥测 |
| **特殊分隔符（Delimiter）** | 以 `\r\n` 或 `\0` 标记一帧结束 | 人类肉眼可读，方便 Telnet 调试 | 需 $O(N)$ 逐字节扫描查找分隔符，且正文含分隔符需转义；如 **HTTP/1.1 Header、Redis RESP** |
| **长度前缀（Length-Prefix）** | 固定字节头显式声明后续 Body 字节数 | **$O(1)$ 直跳帧尾、零扫描、原生支持任意二进制载荷** | 必须严格校验长度上下界防 OOM；如 **gRPC (HTTP/2)、MySQL 协议、Kafka、金融行情 RPC** |

### 2.4 裸发 `struct` vs 标准紧凑二进制帧（线缆布局对比）

```mermaid
flowchart TB
    subgraph RawStruct["危险方案: 裸发 C++ struct (小端序 + 含 3B 编译器对齐填充)"]
        direction TB
        R1["+0 (1B): type (uint8_t)"]
        R2["+1..+3 (3B): PAD (未初始化栈内存垃圾!)"]
        R3["+4..+7 (4B): len (Little-Endian, 若含 std::string 则发走野指针!)"]
        R1 --> R2
        R2 --> R3
    end

    subgraph CompactFrame["标准方案: 本课紧凑序列化帧 (4B 大端长度头 + 18B 显式载荷 = 共 22B)"]
        direction TB
        W1["+0..+3 (4B 帧头): body_len (uint32_t, htonl)"]
        W2["+4..+5 (2B Body): id (uint16_t, htons)"]
        W3["+6..+13 (8B Body): price (IEEE 754, bit_cast + htobe64)"]
        W4["+14..+21 (8B Body): note (变长字节载荷)"]
        W1 --> W2
        W2 --> W3
        W3 --> W4
    end
```

| 传输方式 | 字节偏移（Offset） | 字段名 | 位宽（字节） | 字节序 编码格式 | 安全性与跨平台评估 |
| :--- | :---: | :--- | :---: | :--- | :--- |
| **❌ 裸发 `struct`** | `+0` | `type` | `1 B` | 单字节无字节序问题 | 普通字段 |
| **❌ 裸发 `struct`** | `+1 .. +3` | `PAD`（对齐填充） | `3 B` | **未初始化栈内存残留** | **致命隐患**：向客户端泄漏未初始化栈数据 |
| **❌ 裸发 `struct`** | `+4 .. +7` | `len`（或 `std::string`） | `4 B` | 主机小端序 本机指针 | **致命隐患**：大小端错乱；含指针必致对端 `SIGSEGV` |
| **✅ 标准紧凑帧（帧头）** | `+0 .. +3` | `body_len` | `4 B` | 网络大端序（`htonl`） | 显式声明后续载荷长度（如 `18`），零填充 |
| **✅ 标准紧凑帧（Body）** | `+4 .. +5` | `id` (`symbol_id`) | `2 B` | 网络大端序（`htons`） | `std::memcpy` 紧凑写入，无对齐空洞 |
| **✅ 标准紧凑帧（Body）** | `+6 .. +13` | `price` | `8 B` | IEEE 754 + 大端序（`bit_cast` + `htobe64`） | 免除未对齐 `SIGBUS` 与严格别名 UB，精度零损失 |
| **✅ 标准紧凑帧（Body）** | `+14 .. +21` | `note` | 变长（示例 `8 B`） | 原始连续字节流 | 由 `body_len - 10` 精确切分，支持任意二进制内容 |

对于浮点数 `double price`（8 字节 IEEE 754 标准），《Beej》书中给出了手写位运算打包的 `pack754()`；而在现代 C++20 工业工程中，我们采用更安全、零精度损失的标准范式：
- **发送端打包**：先用 `std::bit_cast<uint64_t>(price)` 把 64 位浮点数的原始 IEEE 754 比特位无损提取为无符号整数，再用 `htobe64()` 统一翻转为网络大端序。
- **接收端解包**：先用 `std::memcpy` 从字节数组中安全拷出 `uint64_t`，经 `be64toh()` 还原为主机字节序后，再用 `std::bit_cast<double>(...)` 还原为 `double`。

> [!note]- 🔎 进阶拓展：22 字节线缆十六进制精解与 `std::bit_cast` 底层汇编
> - **22 字节 `QuoteMsg{1001, 3.14159265358979, "BTC-USDT"}` 线缆字节拆解**（其中 `body_len = 2 + 8 + 8 = 18`）：
>   - `out[0..3]`：`htonl(18)` → `00 00 00 12`（4B 大端长度头）
>   - `out[4..5]`：`htons(1001)` → `03 E9`（2B 大端 `symbol_id`）
>   - `out[6..13]`：`htobe64(bit_cast(3.14159265358979))` → `40 09 21 FB 54 44 2D 18`（8B 大端 IEEE 754 双精度浮点）
>   - `out[14..21]`：`"BTC-USDT"` 的 ASCII 码 → `42 54 43 2D 55 53 44 54`（8B 变长字符串）
> - **为什么 `std::bit_cast` 全面吊打 `*(uint64_t*)&price`**：
>   指针强转 `*(uint64_t*)&price` 违反 **Strict Aliasing Rule（严格别名规则）**，在 `-O2` 优化下属于 UB；而 C++20 `std::bit_cast` 在 x86-64 下直接编译为单条寄存器指令，零栈内存往返：
>   ```asm
>   double_to_net:
>       movq  rax, xmm0    ; 零开销将浮点寄存器 xmm0 的 64 位比特搬入通用寄存器 rax
>       bswap rax          ; 单条硬件指令将 64 位小端翻转为网络大端序
>       ret
>   ```

---

## 本章用到的头文件、API 与命令参数逐项拆解

> [!note] 本节覆盖主实验（`socketpair` `send_all` `recv_all` IEEE 754 大端分帧）及章末纯内存增量分帧器用到的核心接口与命令。通用参考见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `socketpair`（创建匿名全双工流套接字对）
```cpp
#include <sys/socket.h> // POSIX；Windows 不原生提供
int sv[2]{};
int rc = socketpair(AF_UNIX, SOCK_STREAM, 0, sv); // 成功 0，失败 -1 置 errno
```
语义与 TCP 完全一致（无消息边界、可能短写），非常适合单机分帧单元测试；Windows 替代用回环 TCP 连接。

### `htobe64` `be64toh` 与 `std::bit_cast`
- `htobe64` `be64toh`（`<endian.h>`，**Linux glibc 扩展**）：64 位无符号整数主机序与大端序互转。macOS 用 `OSSwapHostToBigInt64`，Windows 用 `_byteswap_uint64`，C++23 起有标准 `std::byteswap`。
- `std::bit_cast<To>(from)`（`<bit>`，**C++20**）：在大小相等且可平凡复制的类型间安全按位重解释（如 `double` 与 `uint64_t`），零 UB、零运行时开销。**C++17 须用 `std::memcpy(&u64, &dbl, sizeof(u64))`**；严禁 `*reinterpret_cast<uint64_t*>(&dbl)`（违反 strict aliasing）。

### `std::memcpy` `std::vector` `std::string` 与异常处理
- `std::memcpy`（`<cstring>`）：按字节读写不对齐的协议字段，避开未对齐强转导致的 UB。
- `std::vector<uint8_t>`（`<vector>` `<cstdint>`）：按声明 `body_len` 分配前务必先校验上下界（`kMinBodySize <= body_len <= kMaxFrameSize`），防内存炸弹和无符号下溢。
- `std::string`（`<string>`）：`out.note.assign(ptr, len)` 精准拷贝无 `'\0'` 的原始载荷；读取 `char` 做移位前必须强转 `unsigned char` 防符号扩展污染高位。
- `std::fixed` `std::setprecision`（`<iomanip>`）为粘性流格式；`std::length_error` `std::runtime_error` `std::logic_error`（`<stdexcept>`）用于章末模型异常分类。
- `send` `recv` `htonl` `ntohl` `htons` `ntohs` 详见 [[NET-01_Beej网络心智SOCK_STREAM_DGRAM与字节序]] 与 [[NET-03_Socket全链路调用与SO_REUSEADDR复用]]。

### 编译与运行命令
```bash
mkdir -p ~/cs-lab/net-07 && cd ~/cs-lab/net-07
g++ -std=c++20 -O2 -pthread -Wall -Wextra net07_framing.cpp -o framing
./framing
```
`-std=c++20` 为 `std::bit_cast` 必需；编译章末 C++17 增量分帧模型改用 `-std=c++17` 且无需 `-pthread`。非 Linux 平台需替换 `<endian.h>` 与 `socketpair`。

---

## 三、动手实践：分步拆解与可运行实验

本实验在单机内利用 `socketpair(AF_UNIX, SOCK_STREAM, 0, sv)` 创建一对与 TCP 具有完全相同“无边界字节流”特性的全双工管道。我们先分三个核心模块拆解设计要点，最后给出完整拼装源码并分步编译验证。

### 3.1 核心模块逐段拆解

#### 模块 1：抗短写与抗信号中断的 `send_all` `recv_all`

```cpp
bool send_all(int fd, const uint8_t* data, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        // MSG_NOSIGNAL：防止对端突然断开时内核抛出 SIGPIPE 信号直接杀死本进程
        ssize_t n = send(fd, data + sent, len - sent, MSG_NOSIGNAL);
        if (n < 0) {
            if (errno == EINTR) continue; // 若阻塞期间被系统信号打断，安全重试
            return false;                 // EPIPE / ECONNRESET 等致命错误，终止发送
        }
        sent += static_cast<size_t>(n);   // 推进偏移量，下一轮只发剩余的 len - sent 字节
    }
    return true;
}
```

- **为什么必须推进 `data + sent` 并削减长度为 `len - sent`？** 如果不加 `sent` 偏移量，下一轮循环又会从头重发已经发出去的前半截字节，导致接收端收到重复乱码。
- **为什么 `recv_all` 中 `recv() == 0` 必须立即返回 `false`？** `recv() == 0` 代表对端已发送 `FIN` 关闭写端；此时 `got < len` 说明当前这一帧还没收齐对端就挂断了，属于残帧错误，若不退出会永远返回 `0` 造成 CPU 100% 死循环。

#### 模块 2：无 Padding、无对齐 UB 的显式编解码 `encode_frame` `recv_frame`

```cpp
// 编码核心：逐字段转大端 + std::memcpy 写入连续字节缓冲
uint32_t net_len = htonl(body_len);
uint16_t net_id  = htons(m.symbol_id);
uint64_t net_px  = htobe64(std::bit_cast<uint64_t>(m.price));
std::memcpy(out.data() + 0,  &net_len, 4);
std::memcpy(out.data() + 4,  &net_id,  2);
std::memcpy(out.data() + 6,  &net_px,  8); // 偏移 +6 非 8 字节对齐，用 memcpy 避开 ARM/SPARC SIGBUS!
std::memcpy(out.data() + 14, m.note.data(), m.note.size());
```

- **解码双重边界防线**：先 `recv_all` 读 4 字节解出 `body_len = ntohl(net_len)`，立刻检查 `if (body_len < kMinBodySize || body_len > kMaxFrameSize) return false;`，既拦截 `> 1MB` 的内存炸弹，又拦截 `< 10B` 导致 `body_len - 10` 无符号下溢！

### 3.2 完整可编译源码与分步执行

#### 步骤 1：创建本课实验工作目录

- **这一步干什么**：在用户主目录下创建独立的 `~/cs-lab/net-07` 实验目录并切换进去。

```bash
mkdir -p ~/cs-lab/net-07 && cd ~/cs-lab/net-07
```

- **参数与符号逐个解释**：
  - `mkdir -p`：递归创建目录，若父目录 `~/cs-lab` 不存在则一并创建，若已存在也不报错。
  - `&&`：前一条命令返回成功（退出码 `0`）后，才紧接着执行后面的 `cd` 切换目录。
- **预期输出**：无报错输出，终端当前工作路径变为 `~/cs-lab/net-07`。

#### 步骤 2：编写完整源码 `net07_framing.cpp`

将上述模块与制造“粘包 + 3 字节拆包”压测的 `main()` 拼装如下，保存为 `net07_framing.cpp`：

```cpp
// 文件名：net07_framing.cpp
#include <arpa/inet.h>   // htonl, ntohl, htons, ntohs
#include <bit>           // C++20: std::bit_cast
#include <cerrno>
#include <cstdint>
#include <cstring>       // std::memcpy
#include <endian.h>      // Linux: htobe64, be64toh (64 位大端互转)
#include <iomanip>
#include <iostream>
#include <string>
#include <sys/socket.h>  // socketpair, send, recv
#include <thread>
#include <unistd.h>      // close, usleep
#include <vector>

constexpr uint32_t kMaxFrameSize = 1024 * 1024;
constexpr uint32_t kMinBodySize  = 2 + 8;

bool send_all(int fd, const uint8_t* data, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        ssize_t n = send(fd, data + sent, len - sent, MSG_NOSIGNAL);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        sent += static_cast<size_t>(n);
    }
    return true;
}

bool recv_all(int fd, uint8_t* buf, size_t len) {
    size_t got = 0;
    while (got < len) {
        ssize_t n = recv(fd, buf + got, len - got, 0);
        if (n < 0) {
            if (errno == EINTR) continue;
            return false;
        }
        if (n == 0) return false;
        got += static_cast<size_t>(n);
    }
    return true;
}

struct QuoteMsg {
    uint16_t symbol_id;
    double price;
    std::string note;
};

std::vector<uint8_t> encode_frame(const QuoteMsg& m) {
    uint32_t body_len = static_cast<uint32_t>(kMinBodySize + m.note.size());
    std::vector<uint8_t> out(4 + body_len);

    uint32_t net_len = htonl(body_len);
    uint16_t net_id  = htons(m.symbol_id);
    uint64_t net_px  = htobe64(std::bit_cast<uint64_t>(m.price));

    std::memcpy(out.data() + 0,  &net_len, 4);
    std::memcpy(out.data() + 4,  &net_id,  2);
    std::memcpy(out.data() + 6,  &net_px,  8);
    std::memcpy(out.data() + 14, m.note.data(), m.note.size());
    return out;
}

bool recv_frame(int fd, QuoteMsg& out) {
    uint32_t net_len = 0;
    if (!recv_all(fd, reinterpret_cast<uint8_t*>(&net_len), 4)) return false;

    uint32_t body_len = ntohl(net_len);
    if (body_len < kMinBodySize || body_len > kMaxFrameSize) return false;

    std::vector<uint8_t> body(body_len);
    if (!recv_all(fd, body.data(), body_len)) return false;

    uint16_t net_id = 0;
    uint64_t net_px = 0;
    std::memcpy(&net_id, body.data() + 0, 2);
    std::memcpy(&net_px, body.data() + 2, 8);

    out.symbol_id = ntohs(net_id);
    out.price     = std::bit_cast<double>(be64toh(net_px));
    out.note.assign(reinterpret_cast<const char*>(body.data() + 10), body_len - 10);
    return true;
}

int main() {
    int sv[2]{};
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == -1) {
        perror("socketpair");
        return 1;
    }

    std::thread sender([&] {
        auto f1 = encode_frame({1001, 3.14159265358979, "BTC-USDT"});
        auto f2 = encode_frame({1002, -273.15, "ETH-USDT"});

        // 1. 故意把两帧字节流首尾拼在一起（模拟内核或网卡合并造成的“粘包”）
        std::vector<uint8_t> merged;
        merged.insert(merged.end(), f1.begin(), f1.end());
        merged.insert(merged.end(), f2.begin(), f2.end());

        // 2. 故意先只发前 3 字节（连第 1 帧的 4B 长度头都被拦腰斩断！），休眠 20ms 后再发剩余字节
        send_all(sv[0], merged.data(), 3);
        usleep(20000);
        send_all(sv[0], merged.data() + 3, merged.size() - 3);
        close(sv[0]);
    });

    QuoteMsg msg{};
    int idx = 0;
    while (recv_frame(sv[1], msg)) {
        std::cout << "[Frame " << ++idx << "] id=" << msg.symbol_id
                  << " price=" << std::fixed << std::setprecision(6) << msg.price
                  << " note=\"" << msg.note << "\"\n";
    }
    close(sv[1]);
    sender.join();
    return 0;
}
```

#### 步骤 3：使用 C++20 标准编译源码

- **这一步干什么**：将 `net07_framing.cpp` 编译为可执行文件 `framing`。

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra net07_framing.cpp -o framing
```

- **参数与符号逐个解释**：
  - `-std=c++20`：启用 C++20 标准（`std::bit_cast` 要求 C++20）。
  - `-O2`：开启二级编译优化，同时检验代码是否存在严格别名或未初始化 UB。
  - `-pthread`：链接 POSIX 线程库，供 `std::thread` 使用。
  - `-Wall -Wextra`：开启全面警告检查；`-o framing` 指定输出可执行文件名。
- **预期输出**：无任何编译报错或警告，当前目录生成 `framing` 可执行文件。

#### 步骤 4：运行实验并核对分帧还原结果

- **这一步干什么**：执行 `./framing`，观察接收端在“4B 头部被拆成 3B+1B 且两帧粘连”下能否精准切出两帧。

```bash
./framing
```

- **预期输出与关键字段解读**：

```text
[Frame 1] id=1001 price=3.141593 note="BTC-USDT"
[Frame 2] id=1002 price=-273.150000 note="ETH-USDT"
```

- **结果怎么看**：
  - `[Frame 1]` 在第一次 `recv` 只拿到 3 字节的情况下，`recv_all` 自动阻塞等待 20ms 后的第 4 个字节凑齐长度头 `18`，随后精确切出 `"BTC-USDT"`，绝没有把紧贴在后面的第 2 帧字节吞进来。
  - `[Frame 2]` 负数浮点数 `-273.150000` 的符号位与尾数经 `std::bit_cast` + `htobe64` 往返后分毫无损。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：不校验帧头长度上下界，且直接强转指针解包

- **❌ 错误写法**：
  ```cpp
  uint32_t body_len = ntohl(*reinterpret_cast<const uint32_t*>(buf)); // 错：未对齐访问 SIGBUS!
  std::vector<uint8_t> body(body_len); // 错：若 body_len = 2GB 瞬间 OOM；若 body_len = 4 后面减 10 下溢!
  ```
- **✅ 正确写法**：
  ```cpp
  uint32_t net_len = 0;
  std::memcpy(&net_len, buf, sizeof(net_len)); // 安全读取，无对齐要求
  uint32_t body_len = ntohl(net_len);
  if (body_len < kMinBodySize || body_len > kMaxFrameSize) return false; // 越界立即断开该恶意连接
  ```

### 4.2 踩坑 2：直接裸发结构体，或用指针强转 `*(uint64_t*)&price` 打包浮点数

- **❌ 错误写法**：
  ```cpp
  QuoteMsg m{1001, 3.14, "BTC"};
  send(fd, &m, sizeof(m), 0);          // 错：发走的是 Padding 垃圾字节和 string 内部野指针!
  uint64_t raw = *(uint64_t*)&m.price; // 错：违反 Strict Aliasing 严格别名规则，-O2 下属 UB!
  ```
- **✅ 正确写法**：
  ```cpp
  uint64_t net_px = htobe64(std::bit_cast<uint64_t>(m.price));
  std::memcpy(out.data() + 6, &net_px, sizeof(net_px));
  ```

### 4.3 踩坑 3：混淆“空消息 空流 半帧截断”，或企图跳字节重同步

- **三类结束态不能共用哨兵**：空消息（收到 `\x00\x00`）应向 `messages` 提交一条空正文 `""`；无残留的空流在 EOF 时 `finish()` 正常通过且无消息；残留半个头或正文未齐时 EOF 必须抛错。
- **超长声明立即锁定失败状态**：长度头声明超过上限时，绝不按不可信输入预分配内存，也不要“跳几个字节找下一帧头”（正文里可能碰巧有像头的字节）。应立刻置 `failed_ = true` 并拒绝后续 `feed()`。
- **单帧上限不等于总内存上限**：即使单帧限制为 `8` 字节（教学值）或 `1MB`，若上层不及时消费 `messages` 队列，内存仍会持续膨胀。
- **读取字节先转 `unsigned char`**：避免平台 `char` 为有符号时发生符号扩展，把 `0x80..0xFF` 错当成高位全 `1` 的负数拼入长度。

---

## 五、自测与面试追问

1. 在非阻塞 `epoll` 单线程事件循环中，可以直接套用本课阻塞循环版的 `recv_all()` 吗？如果不行，工业级网络库（如 Muduo Netty）是怎么分帧的？
2. 为什么连续调用两次 `send(fd, buf, 10, 0)`，用 Wireshark 抓包常看到被合成了一个 20B 的 TCP 包？开启 `TCP_NODELAY = 1` 后，应用层还有必要把多条小消息合并成一次 `send`（或 `writev`）吗？
3. 既然现代 x86 和 ARM 机器都遵循 IEEE 754 浮点数标准，为什么网络传输 `double` 时依然需要 `std::bit_cast` + `htobe64`？

> [!tip]- 💡 点击查看解析
> 1. **非阻塞事件循环绝不能用阻塞 `recv_all()`**：
>    在单线程 Reactor 中，若对端只发了半帧数据就停顿，原地死等会彻底卡死该线程上挂载的其他上万条并发连接；而在非阻塞 fd 上遇到 `EAGAIN` 若直接返回 `false` 又会误杀正常连接。
>    **工业级做法**：为每条连接配备专属的 `InputBuffer`（应用层接收缓冲），每次 `EPOLLIN` 触发时非阻塞地把内核当前所有可读字节追加进 `InputBuffer`，然后检查：若 `buf.readableBytes() >= 4` 则偷看（Peek）长度头 `body_len`，只有当 `buf.readableBytes() >= 4 + body_len` 时才真正从 `InputBuffer` 切出一帧交付业务，否则直接退出回调等待下一次 `EPOLLIN`。
> 2. **Nagle 算法与应用层合并写（Scatter/Gather I/O）**：
>    内核默认开启 **Nagle 算法**：当连接上还有已发出但未收到 ACK 的在途数据时，内核会把后续的小 `send()` 攒在发送缓冲区里，等收到 ACK 或凑满一个 MSS 再一并重锤发出（若遇对端 Delayed ACK 极易造成 40ms 延迟毛刺）。
>    即使设置了 `TCP_NODELAY = 1` 禁用 Nagle，**应用层合并写（拼进 `OutputBuffer` 或使用 `writev()` 聚集写）依然非常有必要**：不仅能把多次 `send` 系统调用的上下文切换开销压缩为 1 次，还能避免每次小 `send` 都单独封装一个携带 40B（20B IP + 20B TCP）首部的微小数据包浪费带宽。
> 3. **IEEE 754 与字节序是正交的两个维度**：
>    IEEE 754 标准只规定了 64 个比特位中最高位 `bit 63` 是符号位、`bit 62..52` 是 11 位指数、`bit 51..0` 是 52 位尾数，但**并没有规定这 8 个字节在内存地址从低到高是大端排列还是小端排列**。通过 `std::bit_cast<uint64_t>` 纯按位重解释（连 `NaN`、`-0.0`、`+Inf` 都零损保留），再经 `htobe64` 统一为网络大端序，才能保证跨架构 100% 互通。

---

## 六、本课通关打卡

- [ ] 彻底摒弃“一次 `send` 对应一次 `recv`”的错觉，能独立手写带 `EINTR` 重试与 `MSG_NOSIGNAL` 保护的 `send_all` `recv_all`
- [ ] 已在本地分步编译运行 `net07_framing.cpp`，验证“第一帧 4B 头部被拆成 3B+1B 且两帧粘连”下的 100% 精确还原
- [ ] 牢记 `std::memcpy` + `std::bit_cast` + `kMinBodySize/kMaxFrameSize` 防未对齐崩溃、防严格别名 UB、防 OOM 的二进制编解码铁律

---

## 巩固自测与动手改写

### 增量分帧教学机制模型（纯内存 C++17，非真实 socket 实测）

> [!warning] 实验边界说明
> 下面的 `encode` + `Decoder` 是**纯内存教学机制模型**（用 `substr` 与逐字节循环模拟任意接收切片，**没有创建真实 socket，非真实网络/TCP 实测**），与上文 Linux `socketpair` 实验互补：它专门训练跨任意切片的增量状态机心智。

**预测**：如果只收到 `00 01 00 00` 就遇到字节流结束（EOF），已经交付了几条消息？`finish()` 能通过吗？

> [!hint]- 找不到分界时
> 先圈出第一个 2 字节头，再按头里声明的长度圈出正文。

> [!hint]- 还分不清零字节用途时
> 第三个零已被第一帧正文占用；数数第二个头还剩几个字节。

> [!tip]- 展开核对
> 已交付 `1` 条消息，其正文是单个值为 `0` 的字节（`\x00`）。第四个字节只开了半个头，`header_bytes_ == 1 != 0`，所以 EOF 调用 `finish()` 时抛出截断异常。若再补一个 `\x00`，第二条才是合法空消息。

#### 执行轨迹表（以 7 字节 `encode("cat") + encode("")` 分片喂入为例）

| 喂入字节片段 | `header_bytes_` | `length_` | `body_` | `messages` 输出 | 状态解释 |
| :--- | :---: | :---: | :--- | :--- | :--- |
| `\x00` | `1` | `0` | `""` | `[]` | 仅收到半个长度头，等待下一片。 |
| `03 63` | `2` | `3` | `"c"` | `[]` | 头收齐得长度 `3`（`<= 8`），`c` 存入 `body_` 但未满 `3` 字节。 |
| `at\x00` | `1` | `0` | `""` | `["cat"]` | `a`、`t` 补齐第一帧并提交清零；末字节 `\x00` 开启第二帧头。 |
| `\x00` | `0` | `0` | `""` | `["cat", ""]` | 第二帧长度头为 `0`，当场提交空消息并重置。 |
| `finish()` | `0` | `0` | `""` | `["cat", ""]` | 无残留半帧、未失败，正常结束。 |

```cpp
// C++17 纯内存分帧器（教学机制模型，无真实 socket；练习改写起点）
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>

std::string encode(const std::string& body) {
    if (body.size() > 8) throw std::length_error("frame too large");
    // 长度是字节数；两字节无符号大端，后跟正文；空消息也合法。
    std::string wire;
    wire.push_back(static_cast<char>((body.size() >> 8) & 0xff));
    wire.push_back(static_cast<char>(body.size() & 0xff));
    wire += body;
    return wire;
}

class Decoder {
    unsigned header_bytes_ = 0;
    std::uint16_t length_ = 0;
    std::string body_;
    bool failed_ = false;
public:
    std::vector<std::string> messages;
    void feed(const std::string& bytes) {
        if (failed_) throw std::runtime_error("decoder failed");
        for (unsigned char byte : bytes) { // 避免 char 的符号扩展。
            if (header_bytes_ < 2) {
                length_ = static_cast<std::uint16_t>((length_ << 8) | byte);
                ++header_bytes_;
                if (header_bytes_ != 2) continue;
                if (length_ > 8) { // 在按声明长度分配或等待正文之前检查。
                    failed_ = true;
                    throw std::length_error("frame too large");
                }
                if (length_ != 0) continue;
            } else {
                body_.push_back(static_cast<char>(byte));
                if (body_.size() != length_) continue;
            }
            messages.push_back(body_); // 长度为 0 或正文已完整，恰好提交一帧。
            body_.clear();
            header_bytes_ = 0;
            length_ = 0; // 同一 feed 剩余字节继续作为下一帧解析。
        }
    }
    void finish() const {
        if (failed_ || header_bytes_ != 0)
            throw std::runtime_error("truncated or invalid frame");
    }
};

int main() {
    try {
        const std::string wire = encode("cat") + encode("");
        // 穷举每个二段切分点，包括空切片；结果应与输入分块无关。
        for (std::size_t split = 0; split <= wire.size(); ++split) {
            Decoder decoder;
            decoder.feed(wire.substr(0, split));
            decoder.feed(wire.substr(split));
            decoder.finish();
            if (decoder.messages != std::vector<std::string>{"cat", ""})
                throw std::logic_error("split changes messages");
        }
        Decoder bytewise;
        for (char byte : wire) bytewise.feed(std::string(1, byte));
        bytewise.finish();
        bool truncated = false, oversized = false;
        try {
            Decoder bad;
            bad.feed(encode("cat").substr(0, 4));
            bad.finish();
        } catch (const std::runtime_error&) { truncated = true; }
        try {
            Decoder bad;
            bad.feed(std::string("\0\x09", 2));
        } catch (const std::length_error&) { oversized = true; }
        Decoder boundary;
        boundary.feed(encode(std::string(8, 'x')));
        boundary.finish();
        if (!truncated || !oversized || boundary.messages.size() != 1)
            throw std::logic_error("boundary test failed");
        std::cout << "splits=8 messages=2 truncated=1 oversized=1\n";
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
```

### 六道自测检查题（教学自编）

#### Q01 · 新学

> [!question] 检查 1/6
> TCP 为什么需要应用层分帧，连续两次 `send` 能否决定两次 `recv` 的边界？

> [!tip]- 回答后核对
> TCP 提供有序字节流，不保存应用调用对应的消息边界。两次发送可能被一次接收合并，也可能被多次接收拆开；分帧必须依靠协议定义的长度、分隔符或固定格式，不能依靠调用次数或网络包大小。

- [ ] 能独立回答，并说明适用边界。

#### Q02 · 新学

> [!question] 检查 2/6
> 两字节长度头的含义是什么，空消息怎样表示？

> [!tip]- 回答后核对
> 长度为无符号大端，单位是正文字节，不含两个头字节，教学示例范围限定 `0` 至 `8`。空消息是两个零字节，解析后仍应交付一条空正文；字符串字节数不等于字符数，包含 NUL 时仍要按显式长度处理。

- [ ] 能独立回答，并说明适用边界。

#### Q03 · 巩固

> [!question] 检查 3/6
> 收到 `0`、`3`、`c` 三个字节后，`Decoder` 为什么不能交付 `cat`？

> [!tip]- 回答后核对
> 前两个字节只声明正文长度 `3`，随后只有一个正文 `c`，`header_bytes_` 已为 `2`、`body_.size()` 为 `1`。必须保存状态等待剩余两字节；`feed` 返回仅表示当前切片处理完，既不是完整消息也不是 EOF。

- [ ] 能独立回答，并说明适用边界。

#### Q04 · 新学

> [!question] 检查 4/6
> 为什么 `length > 8` 要在完整头读到时立即拒绝，而不是先分配声明的长度？

> [!tip]- 回答后核对
> 声明来自不可信输入，先按它分配或等待会让对端控制内存与时间预算。完整头到齐就检查上限，非法后标记失败并终止此协议解析；没有重同步定义时不能随便跳字节继续。单帧上限仍不限制 `messages` 累积总量，需要另外消费与限额。

- [ ] 能独立回答，并说明适用边界。

#### Q05 · 复习

> [!question] 检查 5/6
> 为什么不能把网络缓冲区强转成 `uint16_t*` 直接取长度？

> [!tip]- 回答后核对
> 缓冲区可能不满足 `uint16_t` 对齐与对象访问规则，本机字节序也未必是大端。应逐字节按无符号值组合，或用适当复制及 `ntohs`；直接发送结构体内存还会暴露填充、指针与实现相关布局，不能形成可移植协议。

- [ ] 能独立回答，并说明适用边界。

#### Q06 · 巩固

> [!question] 检查 6/6
> `finish` 检查到半帧 EOF、空流 EOF 与一条空消息有什么区别？

> [!tip]- 回答后核对
> 半个头或声明正文尚未齐全时 `finish` 必须失败；没有残留的空字节流可以正常结束但没有消息；两个零头字节表示一条已完成的空消息。三者不能统一用空字符串作为错误哨兵，应分别保存完成列表与错误状态。

- [ ] 能独立回答，并说明适用边界。

### 动手改写练习（EX）

> [!question] 改写任务
> 基于上面内嵌的纯内存 C++17 分帧器，把正文上限改成 `16`，增加含 NUL 的 `std::string("a\0b", 3)` 三字节正文往返测试，穷举单条 `cat` 帧的截断位置。验收：任意切分不改变结果，非法长度与截断均被拒绝。

> [!hint]- 卡住时先看提示
> 思路：修改正文上限常量为 `16`；用包含 `\0` 的 3 字节内容验证解析依赖“长度字段”而非 C 字符串结尾。穷举每个截断位置，确认未收全前一律不误判为完整帧。

> [!tip]- 参考方法与验收
> 把 `encode` 与 `Decoder` 的两处 `8` 改为同一个 `16` 上限；增加 `body = std::string("a\0b", 3)`，用 `encode` 后按单字节喂入，比较 `messages[0] == body` 与 `size() == 3`。对 `encode("cat")`，前缀长度 `1`、`2`、`3`、`4` 的 `Decoder.finish()` 都须抛截断错误，长度 `0` 空流合法、长度 `5` 完整帧成功。再测正文长度 `16` 成功、头声明 `17` 立即失败；不要用 `strlen` 或终端显示判断 NUL。异常后丢弃该 `Decoder`，不擅自承诺内存分配失败可恢复。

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

### 1. [基础必答] 什么是 TCP 粘包和拆包？为什么 UDP 不会出现这个问题？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：粘包是多次发送的小消息在一次 `recv()` 里一起被读出来；拆包是一条大消息被拆成多次 `recv()` 才能读完。根源是 TCP 面向**字节流**没有消息边界，而 UDP 面向**数据报**天然保留消息边界。
> - **原理解释**：严格来说 TCP 协议本身根本没有“包”的概念，发送缓冲区会按 MSS/窗口/Nagle 算法合并或切分字节流，接收缓冲区只按先后顺序存储字节。应用程序什么时候读、每次给多大缓冲区，都可能切在任意字节位置上。
> - **常见误区**：以为只要在局域网或本机回环 `127.0.0.1` 测试就不会拆包粘包，于是直接按“一次 `send` 对应一次 `recv`”写业务协议。

### 2. [基础必答] 应用层解决 TCP 分帧（Framing）最常用的三种方案是什么？各有什么优缺点？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：常见有三种：**固定长度**、**特殊分隔符**（如 `\r\n`）、**消息头携带长度字段（Length-Prefixed）**；工业界二进制 RPC 协议最常用第三种。
> - **原理解释**：固定长度实现最简单，但消息长短不一时浪费带宽。分隔符法适合文本协议（如 HTTP 头部、Redis RESP），但正文若包含分隔符就必须转义或切换模式。长度前缀法先发固定大小的长度头（例如 4 字节大端 `uint32_t`），接收端先收满 4 字节解析出正文长度 `N`，再等缓冲区凑齐 `N` 字节后一次性交付完整一帧，支持任意二进制载荷且无需转义。
> - **常见误区**：在长度前缀法里收到长度头后立刻按对端声明的 `N` 字节做 `buf.resize(N)`，不做上限校验。

### 3. [机制追问] 在长度前缀分帧协议里，如果不校验消息长度上限会有什么安全风险？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：恶意客户端只需发来 4 字节假头部（例如 `0xFFFFFFFF`，约 4GB），就能诱骗服务端试图预分配超大内存直接触发 OOM 崩溃或抛出 `std::bad_alloc`。
> - **原理解释**：解析出 `frame_len` 后必须立刻与业务允许的 `MAX_FRAME_SIZE`（例如 1MB 或 16MB）对比，超过阈值或为非法值就立即关闭连接，且接收缓冲区按实际收到的数据逐步增长，而不是提前一次性分配。
> - **常见误区**：只在客户端限制发送消息的最大长度，服务端却无条件信任网络发来的长度字段。

### 4. [易混辨析] 为什么网络通信里不能直接把 C++ `struct` 强转成 `char*` 发出去？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：因为不同编译器、平台和架构下的**内存对齐填充字节（Padding）**、**字节序（Endianness）**以及类型宽度（如 `long` 在 Linux x86-64 是 8B 而在 Windows x64 是 4B）可能完全不同，且结构体若含指针或 `std::string` 发过去的只是本机无效地址。
> - **原理解释**：正确的做法是定义与平台无关的线协议格式（Wire Format）：固定宽度整数类型（如 `uint32_t` `int64_t`，`<cstdint>`），显式按字段序列化与反序列化并转为大端字节序；复杂业务常用 Protobuf FlatBuffers 等成熟序列化框架。
> - **常见误区**：在两台同型号机器上测试 `send(fd, &msg, sizeof(msg), 0)` 恰好跑通，就误以为这是一种通用可靠的跨平台协议设计。

### 5. [机制追问] `writev()`（分散/聚集写，Scatter-Gather I/O）相比连续调用两次 `send()` 有什么优势？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`writev()`（Linux `<sys/uio.h>`）可以把不连续的多块内存（如“协议头”和“消息体”）在**一次系统调用**中原子性地按顺序写入套接字，既减少系统调用次数，又省去了先拷贝拼成一块大缓冲区的开销。
> - **原理解释**：相比在用户态 `memcpy` 拼包再 `send()`，`writev()` 传入 `struct iovec` 数组直接让内核依次读取多段缓冲区；同时避免两次独立 `send()` 在开启 `TCP_NODELAY` 时把头和体拆成两个小 TCP 包发出去。注意 `writev()` 同样可能发生短写，仍需按返回字节数更新剩余 `iovec` 偏移。
> - **常见误区**：以为 `writev()` 一定不会发生短写、不需要检查返回值。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[NET-06_poll事件驱动与pollserver动态扩容]]
- **下一课**：[[NET-08_Linux_epoll_LT与ET及Reactor架构]]
- **进度打勾**：[[00_学习总控台(MOC)#06. 计算机网络与《Beej 网络编程指南》（11 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

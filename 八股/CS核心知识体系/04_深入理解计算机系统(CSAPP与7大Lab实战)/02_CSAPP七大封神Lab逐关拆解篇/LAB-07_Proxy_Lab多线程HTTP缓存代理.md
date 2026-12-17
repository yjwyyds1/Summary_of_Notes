---
id: LAB-07
title: Proxy Lab 组件练习：受限 URI 切分与并发缓存
aliases:
  - LAB-07
  - Proxy Lab通关攻略
  - 多线程HTTP代理与缓存
module: 04_深入理解计算机系统/02_CSAPP七大封神Lab逐关拆解篇
source_books:
  - "CMU 15-213 / CS:APP 3rd Ed. Lab 7 (Proxy Lab) & 第11-12章"
  - "RFC 9110 (HTTP Semantics)"
prerequisites:
  - "[[CSAPP-08_异常控制流中断进程与Linux信号安全]]"
  - "[[LAB-04_Cache_Lab手写LRU与矩阵分块]]"
status: todo
estimated_minutes: 60
tags:
  - csapp-lab
  - proxy-lab
  - http-proxy
  - multithreading
  - rwlock
---

# LAB-07：Proxy Lab 组件练习：受限 URI 切分与并发缓存

> [!abstract] 🧭 本课定位
> 学完本课，你能运行 URI 切分与并发缓存组件测试。accept/connect、转发循环、连接队列和网络超时均未实现；示意架构用于说明后续接线位置，不代表完整 Proxy Lab 已完成。
> - **上一课**：[[LAB-06_Malloc_Lab分离空闲链表堆分配器]] ｜ **延伸**：[[NET-08_Linux_epoll_LT与ET及Reactor架构]]
> - **跨学科联动**：[[NET-11_DNS解析HTTP报文状态机与TLS握手]] · [[CPP-07_string与vector实操及无符号size下溢]] · [[LAB-04_Cache_Lab手写LRU与矩阵分块]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

HTTP 代理的本质，是在浏览器与远方源站之间架设一个**“跑腿代购 + 社区前置仓”**。浏览器把完整目标网址交给代理，代理去源站拉取响应并顺便缓存热门小文件。

如果只写一个单线程转发循环，上线后立刻会遇到四大灾难性痛点：

- **长连接与分块传输拖死状态机**：浏览器默认发 `HTTP/1.1` 长连接，源站还会回 `Transfer-Encoding: chunked`。代理若不降级，就得自己维护复杂的分块解析和空闲连接池。
- **客户端半路断连直接炸毁进程**：用户刷新网页取消请求时，代理往已关闭的 Socket 写入可能触发 `SIGPIPE`。Linux 对该信号的默认动作是**直接杀死整个代理进程**。
- **串行阻塞导致全服排队**：单线程代理在等远方源站回包时（几十到几百毫秒），其他所有浏览器请求只能干等。
- **加粗锁缓存导致慢买家堵死仓库**：如果拿着互斥锁做网络 `write()`，一个弱网慢客户端就能把整座缓存锁死数秒，拖垮所有并发命中请求。

> [!summary] ⚡ 核心结论
> 1. **保命第一行**：进程启动先写 `signal(SIGPIPE, SIG_IGN);`，将对端异常断连转化为普通的 `write() == -1`（`errno == EPIPE`）局部错误。
> 2. **协议降级三件套**：把绝对 URI 拆成 `host`、`port`、`path`，请求行强改 `HTTP/1.0`，并覆盖 `Connection: close` 与 `Proxy-Connection: close`，让源站发完自动断连触发 `EOF`。
> 3. **二进制透传与安全传参**：响应体含 `\0`（如图片/压缩包），严禁 `strlen()`，必须按 `read` 真实返回字节数 `n` 循环写；线程池必须通过有界队列**值传递 `connfd`**。
> 4. **读写锁下共享只读 payload 的缓存**：在 `shared_lock` 下绝不修改链表指针！改用 `std::atomic<uint64_t>` 刷新逻辑时钟，拷贝 `shared_ptr<const vector>` **出锁后再发网络包**。

---

## 二、核心原理分步讲透

### 2.1 完整代理的示意架构（本课仅实现 URI 和缓存组件）

```mermaid
flowchart TD
    A["Client 发起请求<br/>GET http://host:port/path HTTP/1.1"] --> B["主线程 accept() 接收 connfd<br/>值传递推入 BoundedQueue"]
    B --> C["Worker 线程 pop(connfd)<br/>解析 (host, port, path) 构造 key"]
    C --> D{"加 shared_lock 共享读锁<br/>查 ProxyCache"}
    D -- "Hit 命中" --> E["原子递增 lru 时间戳<br/>拷贝 shared_ptr 并立刻解锁"]
    E --> F["出锁后二进制透传给 Client (0 回源)"]
    D -- "Miss 未命中" --> G["getaddrinfo + connect 连接源站<br/>发送降级后的 HTTP/1.0 请求"]
    G --> H["按真实字节数 n 边读边转发<br/>同时局部缓冲响应体"]
    H --> I{"总大小 <= 100KB?"}
    I -- "是" --> J["加 unique_lock 独占写锁<br/>淘汰最小 lru 后写入缓存"]
    I -- "否" --> K["跳过缓存, 关闭双端 Socket"]
    J --> K
    F --> K
```

### 2.2 第 1 步：为什么官方教学代理要求用 `HTTP/1.0` 转发？

浏览器访问普通网站时，发给源站的是相对路径 `GET /index.html HTTP/1.1`；但发给代理时，请求行必须带完整主机名，变成**绝对 URI**（如 `GET http://www.cmu.edu:8080/hub/index.html HTTP/1.1`）。

在官方 Proxy Lab 的 HTTP/1.0 GET 子集中，转发需做以下改写（本例未实现该网络步骤）：

1. **剥离协议与主机**：只把 `/hub/index.html` 放回请求行；若浏览器省略端口，默认补 `"80"`。
2. **补全或保留 `Host` 头**：HTTP 虚拟主机靠 `Host: www.cmu.edu:8080` 区分同 IP 下的不同网站，绝不能丢失。
3. **强制短连接关闭**：把版本改为 `HTTP/1.0`，并强制发送 `Connection: close` 和 `Proxy-Connection: close`。这样源站发完最后一个字节就会主动 `close()`，代理读到 `EOF`（`n == 0`）即知响应结束。

```mermaid
flowchart TD
    C1["浏览器 -> 代理:<br/>GET http://www.cmu.edu:80/a.jpg HTTP/1.1<br/>Connection: keep-alive"] -->|"剥离绝对路径 + 强制降级"| S1["代理 -> 源站:<br/>GET /a.jpg HTTP/1.0<br/>Host: www.cmu.edu<br/>Connection: close<br/>Proxy-Connection: close"]
```

### 2.3 第 2 步：有界线程池为什么必须“值传递 `connfd`”？

并发服务器有三种经典架构，Proxy Lab 处于承上启下的“预派生线程池”阶段：

| 并发模型 | 核心原理 | 主要短板 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **每连接一线程** | 每次 `accept` 都 `pthread_create` | 高并发下线程创建与 8MB 栈内存开销爆炸 | 中低并发（适用规模应实测） |
| **预派生线程池** | 启动时创建固定 K 个 Worker，通过**有界队列**取 `connfd` | 活跃长连接数受限于线程总数 K | 经典阻塞式代理（Proxy Lab） |
| **`epoll` Reactor** | 非阻塞 Socket + 事件循环，少数线程管万级连接 | 需将阻塞代码拆成状态机或协程 | **Nginx / Envoy / 工业网关** |

在线程池模型中，主线程只负责 `accept()` 得到一个整数文件描述符 `connfd`，然后通过 `mutex + condition_variable` 保护的有界环形队列**按值拷入**。

> [!important] 为什么不能传 `&connfd`？
> 主线程栈上的 `connfd` 在下一轮 `accept()` 时会被立刻覆盖。如果把栈地址 `&connfd` 传给子线程，子线程醒来解引用时拿到的可能是新连接的 fd，导致两个线程同时读写同一个 Socket 或重复关闭连接。

### 2.4 第 3 步：读写锁下怎么做线程安全的 LRU 缓存？

传统单线程 LRU 用“哈希表 + 双向链表”，每次 `get()` 命中都要把节点移动到链表头（`std::list::splice`）。

但在多线程代理里，我们希望多条读请求并行查表（加 `std::shared_lock` 共享读锁）。如果多个线程在共享读锁下同时修改双向链表指针，会直接触发**数据竞争（Data Race）与指针崩溃**。

本架构用两个技巧完美破解这个矛盾：

1. **用原子逻辑时钟替代链表挪动**：每个缓存条目 `Entry` 内置 `std::atomic<uint64_t> lru`。读锁下命中时只需执行一次原子 `store(tick_.fetch_add(1) + 1)`，不改任何容器指针。
2. **用 `shared_ptr<const vector>` 在出锁后继续持有 payload**：`get()` 在读锁内只拷贝智能指针（原子引用计数 +1），随后**立刻释放读锁**再慢慢发网络包。哪怕下一微秒写线程把该条目从 `map_` 淘汰擦除，只要引用计数不为零，底层内存就绝对安全。

> [!note]- 🔎 进阶拓展：SIGPIPE 信号真相与 `getaddrinfo` 线程安全
> - **SIGPIPE 的触发取决于连接状态**：不要依赖“第几次 write 才出错”。发送循环应按实际返回值、errno 与所选信号策略处理断连；网络部分不在本次组件测试范围内。
> - **DNS 解析线程安全陷阱**：老旧教程里的 `gethostbyname()` 返回静态全局结构体指针，多线程并发调用会互相踩踏。必须改用可重入且兼容 IPv4/IPv6 的 **`getaddrinfo()` + `freeaddrinfo()`**。

---

## 三、动手实践：分步拆解与可运行实验

本节只组装并运行 URI + 缓存组件程序，不监听端口；不能用 curl -x 或官方代理评分器把它当作代理验收。

### 3.1 模块 1：HTTP 绝对 URI 解析器

先看负责把 `http://host:port/path` 切分成三段的函数。注意对缺失端口（补 `"80"`）和缺失路径（补 `"/"`）的边界处理：

```cpp
struct ParsedURI {
    std::string host;
    std::string port;
    std::string path;
};

bool parse_uri(const std::string& uri, ParsedURI& out) {
    const std::string prefix = "http://";
    // 检查是否以 "http://" 开头，若是则跳过 7 个字符
    size_t pos = uri.rfind(prefix, 0) == 0 ? prefix.size() : 0;

    // 寻找主机名后的第一个 '/'，分隔出 host:port 与 path
    size_t slash = uri.find('/', pos);
    std::string hostport = (slash == std::string::npos) ? uri.substr(pos)
                                                        : uri.substr(pos, slash - pos);
    out.path = (slash == std::string::npos) ? "/" : uri.substr(slash);

    // 拆分 host 与可选的 :port，缺省端口回退为 HTTP 标准端口 "80"
    size_t colon = hostport.find(':');
    if (colon != std::string::npos) {
        out.host = hostport.substr(0, colon);
        out.port = hostport.substr(colon + 1);
    } else {
        out.host = hostport;
        out.port = "80";
    }
    return !out.host.empty() && !out.port.empty();
}
```

- **为什么不直接用 `sscanf`**：`sscanf` 处理缺省端口、无尾部斜杠或超长 URL 时极易缓冲区溢出或解析失败；基于 `find`/`substr` 更安全直观。

### 3.2 模块 2：缓存条目设计与共享读锁路径（`get`）

缓存核心类 `ProxyCache` 通过 `std::shared_mutex` 区分读/写路径，允许多个读者并行进入；仍会与写锁竞争：

```cpp
struct Entry {
    // 设为 const vector：保证所有持有人绝对只读，出锁后淘汰也不悬空
    std::shared_ptr<const std::vector<uint8_t>> data;
    std::atomic<uint64_t> lru{0}; // 原子时间戳，允许在 shared_lock 下并发刷新
};

std::shared_ptr<const std::vector<uint8_t>> get(const std::string& key) const {
    std::shared_lock lk(rw_); // 多个 Worker 线程可同时持有共享读锁
    auto it = map_.find(key);
    if (it == map_.end()) return nullptr;

    // 原子递增全局时钟并写入条目热度，全程不改动哈希表结构
    it->second->lru.store(tick_.fetch_add(1, std::memory_order_relaxed) + 1,
                          std::memory_order_relaxed);
    // 仅复制 shared_ptr（开销仅一次原子 +1），函数返回时 lk 自动析构解锁
    return it->second->data;
}
```

- **不这么写会怎样**：若在 `get()` 里直接拷贝几百 KB 的 `std::vector`，或把 `write(clientfd)` 写进锁里，并发读吞吐会断崖式暴跌。

### 3.3 模块 3：独占写锁与时间戳近似 LRU 淘汰路径（`put`）

当未命中回源且响应总大小 `<= max_obj_`（如 `100KB`）时，才加 `std::unique_lock` 写锁淘汰旧缓存并插入新对象：

```cpp
void put(const std::string& key, std::vector<uint8_t> payload) {
    if (payload.size() > max_obj_) return; // 拒收超大对象，防止单部电影冲毁整个缓存

    std::unique_lock lk(rw_); // 独占写锁：阻塞其他读者与写者
    if (auto it = map_.find(key); it != map_.end()) {
        used_ -= it->second->data->size(); // 防两个线程同时 Miss 后重复记账
        map_.erase(it);
    }
    while (used_ + payload.size() > max_bytes_ && !map_.empty()) {
        auto victim = map_.begin();
        uint64_t min_lru = victim->second->lru.load(std::memory_order_relaxed);
        for (auto it = map_.begin(); it != map_.end(); ++it) {
            uint64_t cur = it->second->lru.load(std::memory_order_relaxed);
            if (cur < min_lru) { min_lru = cur; victim = it; }
        }
        used_ -= victim->second->data->size();
        map_.erase(victim); // 已取走 shared_ptr 的读线程仍可安全发完数据
    }
    used_ += payload.size();
    auto e = std::make_unique<Entry>();
    e->data = std::make_shared<const std::vector<uint8_t>>(std::move(payload));
    e->lru.store(tick_.fetch_add(1, std::memory_order_relaxed) + 1, std::memory_order_relaxed);
    map_.emplace(key, std::move(e));
}
```

### 3.4 完整可编译源码（`lab07_proxy_core.cpp`）

将上述三大模块与 4 线程 8000 次并发功能测试组装成完整程序：

```cpp
#include <atomic>
#include <cassert>
#include <cstdint>
#include <iostream>
#include <memory>
#include <mutex>
#include <shared_mutex>
#include <string>
#include <thread>
#include <unordered_map>
#include <vector>

struct ParsedURI { std::string host, port, path; };

bool parse_uri(const std::string& uri, ParsedURI& out) {
    const std::string prefix = "http://";
    size_t pos = uri.rfind(prefix, 0) == 0 ? prefix.size() : 0;
    size_t slash = uri.find('/', pos);
    std::string hostport = (slash == std::string::npos) ? uri.substr(pos) : uri.substr(pos, slash - pos);
    out.path = (slash == std::string::npos) ? "/" : uri.substr(slash);
    size_t colon = hostport.find(':');
    out.host = (colon != std::string::npos) ? hostport.substr(0, colon) : hostport;
    out.port = (colon != std::string::npos) ? hostport.substr(colon + 1) : "80";
    return !out.host.empty() && !out.port.empty();
}

class ProxyCache {
    struct Entry {
        std::shared_ptr<const std::vector<uint8_t>> data;
        std::atomic<uint64_t> lru{0};
    };
    size_t max_bytes_, max_obj_, used_ = 0;
    mutable std::shared_mutex rw_;
    mutable std::atomic<uint64_t> tick_{0};
    std::unordered_map<std::string, std::unique_ptr<Entry>> map_;
public:
    ProxyCache(size_t max_b, size_t max_o) : max_bytes_(max_b), max_obj_(max_o) {}
    std::shared_ptr<const std::vector<uint8_t>> get(const std::string& key) const {
        std::shared_lock lk(rw_);
        auto it = map_.find(key);
        if (it == map_.end()) return nullptr;
        it->second->lru.store(tick_.fetch_add(1, std::memory_order_relaxed) + 1, std::memory_order_relaxed);
        return it->second->data;
    }
    void put(const std::string& key, std::vector<uint8_t> payload) {
        if (payload.size() > max_obj_) return;
        std::unique_lock lk(rw_);
        if (auto it = map_.find(key); it != map_.end()) {
            used_ -= it->second->data->size();
            map_.erase(it);
        }
        while (used_ + payload.size() > max_bytes_ && !map_.empty()) {
            auto victim = map_.begin();
            uint64_t min_lru = victim->second->lru.load(std::memory_order_relaxed);
            for (auto it = map_.begin(); it != map_.end(); ++it) {
                uint64_t cur = it->second->lru.load(std::memory_order_relaxed);
                if (cur < min_lru) { min_lru = cur; victim = it; }
            }
            used_ -= victim->second->data->size();
            map_.erase(victim);
        }
        used_ += payload.size();
        auto e = std::make_unique<Entry>();
        e->data = std::make_shared<const std::vector<uint8_t>>(std::move(payload));
        e->lru.store(tick_.fetch_add(1, std::memory_order_relaxed) + 1, std::memory_order_relaxed);
        map_.emplace(key, std::move(e));
    }
    size_t used_bytes() const { std::shared_lock lk(rw_); return used_; }
};

int main() {
    ParsedURI u{};
    assert(parse_uri("http://www.cmu.edu:8080/hub/index.html", u));
    std::cout << "[1] Parsed URI -> host=" << u.host << " | port=" << u.port << " | path=" << u.path << "\n";
    assert(parse_uri("http://example.com", u) && u.port == "80" && u.path == "/");

    ProxyCache cache(256, 100);
    cache.put("k1", std::vector<uint8_t>(100, 1));
    cache.put("k2", std::vector<uint8_t>(100, 2));
    assert(cache.get("k1") != nullptr); // 刷热 k1，此时 k2 变为最久未访问
    cache.put("k3", std::vector<uint8_t>(100, 3)); // 总量将超 256，必须踢掉 k2
    assert(cache.get("k2") == nullptr && cache.get("k1") != nullptr && cache.get("k3") != nullptr);

    std::vector<std::thread> workers;
    for (int t = 0; t < 4; ++t) {
        workers.emplace_back([&, t] {
            for (int i = 0; i < 2000; ++i) {
                std::string k = "url_" + std::to_string((t * 17 + i) % 10);
                if (i % 5 == 0) cache.put(k, std::vector<uint8_t>(64, static_cast<uint8_t>(t)));
                else if (auto p = cache.get(k)) assert(p->size() == 64 || p->size() == 100);
            }
        });
    }
    for (auto& th : workers) th.join();
    assert(cache.used_bytes() <= 256);
    std::cout << "[2] Concurrent RWLock LRU Cache passed 8000 ops! Final used=" << cache.used_bytes() << " B\n";
    return 0;
}
```

### 3.5 分步编译、运行与对照验证

**步骤 1：创建并进入实验工作目录**

```bash
mkdir -p ~/cs-lab/lab-07 && cd ~/cs-lab/lab-07
```

- **参数解释**：`mkdir -p` 中的 `-p` 表示父目录不存在时自动递归创建且目录已存在时不报错；`&&` 表示前一条命令成功（退出码为 0）才执行后面的 `cd` 进入该目录。
- **预期输出**：无输出，终端提示符切换至 `~/cs-lab/lab-07`。

**步骤 2：保存 `lab07_proxy_core.cpp` 并执行单步编译**

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra lab07_proxy_core.cpp -o lab07
```

- **参数逐个解释**：
  - `-std=c++20`：启用 C++20 标准。
  - `-O2`：开启二级优化（更贴近生产环境的并发指令重排）。
  - `-pthread`：同时给编译器和链接器启用 POSIX 线程支持（`std::thread` 与 `std::shared_mutex` 在 Linux 必须链接线程库）。
  - `-Wall -Wextra`：开启所有常用和额外编译警告，诊断部分常见问题；不能保证覆盖全部隐式转换。
  - `-o lab07`：指定生成的可执行文件名为 `lab07`。
- **预期输出**：无任何警告或报错，当前目录多出一个可执行文件 `lab07`。

**步骤 3：运行程序并解读输出**

```bash
./lab07
```

- **参数解释**：`./` 表示明确从当前目录寻找并执行 `lab07`（防止与系统 `PATH` 同名命令冲突）。
- **预期输出**：

```text
[1] Parsed URI -> host=www.cmu.edu | port=8080 | path=/hub/index.html
[2] Concurrent RWLock LRU Cache passed 8000 ops! Final used=<不超过256的值> B
```

- **关键字段怎么看**：第 `[1]` 行仅验证该固定 URI 的切分结果；第 `[2]` 行证明 4 线程并发 8000 次混合读写后，本次进程未触发断言，缓存记账的 payload 字节数不超过 256；末值随线程调度变化，不能把单次运行当成无竞争证明或进程总内存上限。

**步骤 4：改一行对照小实验（验证防冲刷与淘汰顺序）**

- **实验 A（验证 LRU 刷热）**：注释掉 `main()` 中 `assert(cache.get("k1") != nullptr);`，重新编译运行。`k1` 不再被刷热，插入 `k3` 时会踢掉 `k1` 而保留 `k2`，紧接着的断言会准确报错中止。
- **实验 B（验证防缓存污染）**：注释掉 `put()` 第一行的 `if (payload.size() > max_obj_) return;`，再插入一个 `250 B` 的巨型对象，观察 `k1` 和 `k3` 如何被一次性洗出缓存。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：把主线程栈变量 `&connfd` 传给工作线程引发串包竞态

```diff
- // ❌ 反例：下一次 accept 覆盖栈变量 connfd，刚唤醒的线程会拿到新连接的 fd!
- while (1) {
-     int connfd = accept(listenfd, ...);
-     pthread_create(&tid, NULL, worker, &connfd);
- }
+ // ✅ 正解：推入线程安全有界队列做值传递（或独立 malloc(sizeof(int)) 由子线程 free）
+ while (1) {
+     int connfd = accept(listenfd, ...);
+     if (connfd >= 0) task_queue.push(connfd);
+ }
```

- **原因**：主线程与子线程调度顺序不确定，传栈地址会导致新旧连接句柄相互覆盖，引发串包写乱或重复 `close(fd)`。

### 4.2 踩坑 2：读锁下篡改 `std::list` 指针，或用 `strlen` 转发二进制响应体

```diff
- // ❌ 反例：shared_lock 下调用 list.splice 修改双向链表指针触发数据竞争; strlen 遇到 0x00 会截断图片!
- std::shared_lock lk(rw_mtx_);
- lru_list_.splice(lru_list_.begin(), lru_list_, it->second);
- rio_writen(clientfd, body_buf, strlen(body_buf));
+ // ✅ 正解：读锁下只原子递增逻辑时钟；响应体严格按 read 返回字节数 n 二进制透传
+ std::shared_lock lk(rw_mtx_);
+ it->second->lru.store(tick_.fetch_add(1, std::memory_order_relaxed) + 1, std::memory_order_relaxed);
+ // 转发循环：while ((n = rio_readnb(&rio_srv, buf, MAXLINE)) > 0) rio_writen(clientfd, buf, n);
```

- **原因**：共享读锁允许多个线程同时进入，任何修改链表拓扑的操作都会破坏指针；图片/压缩包中大量存在 `\0` 字节，绝不能用 C 字符串函数处理。

---

## 五、自测与面试追问

1. **为什么 TCP `write(fd, buf, 4096)` 可能只返回 `1200`（Short Count）？转发循环怎么写？**
2. **为什么代理给缓存加锁时，绝不能在持锁期间做 `read`/`write` 网络 I/O？**
3. **如果要把 Proxy Lab 线程池升级为 Nginx 级高并发代理，瓶颈在哪？如何改造？**
---

> [!tip]- 💡 点击查看解析
> 1. TCP 是无边界字节流：当内核发送缓冲区剩余空间不足 4096 字节，或写入途中被信号中断时，`write` 会合法返回已写入的部分字节数（如 `1200`）。
>    - **正确写法（CSAPP `rio_writen`）**：用 `while (left > 0)` 循环推进指针，遇到 `errno == EINTR` 自动重试，直到全部写完或返回真实错误。
> 2. 内存查表只需几十纳秒，而跨网读写可能因弱网或慢客户端阻塞数秒（差了 **6 个数量级**）。
>    - 若持锁发包，一个慢客户端就会把整座缓存锁死数秒拖垮全服。正确做法是在读锁内只拷贝 `std::shared_ptr<const std::vector<uint8_t>>`，**出锁后再发网络包**。
> 3. **瓶颈**：1 连接 1 线程的阻塞模型面对数万长连接（Keep-Alive）时，线程栈内存与上下文切换会拖垮服务器。
>    - **改造路线**：改用 **Linux `epoll`（边缘触发 ET + 非阻塞 Socket）Reactor 架构**（或 `io_uring`），让少数 Worker 线程同时托管海量连接状态机，彻底消除线程切换开销。

---

## 六、本课通关打卡

- [ ] 已分步创建、编译并运行 `~/cs-lab/lab-07/lab07_proxy_core.cpp`，验证 URI 解析、时间戳近似 LRU 淘汰及 4 线程 8000 次并发功能测试全部通过。
- [ ] 完成“注释 `k1` 刷热”与“取消 `max_obj_` 上限”两个小实验，亲眼观察淘汰顺序变化与缓存污染效应。
- [ ] 牢记网络服务端四大保命铁律：忽略 `SIGPIPE`、值传递 `connfd`、按真实字节数 `n` 二进制透传、绝不持锁做网络 I/O。


## 本课验收边界与后续步骤

| 步骤 | 本课交付 | 尚未实现/核验 |
| --- | --- | --- |
| URI | 固定 http://host[:port]/path 样例切分 | 非通用 URI 校验器；不正确支持 IPv6 authority、userinfo、无斜杠 query、非法端口和 https，不能用于不可信输入 |
| 缓存 | shared_mutex 保护容器，返回共享只读 payload；固定样例与 8000 次混合操作 | 无 HTTP Cache-Control/Vary/认证缓存规则；未做 TSan 与性能测量 |
| 淘汰 | 时间戳扫描；串行样例表现为 LRU | 并发 get 的时间戳 store 可逆序，不能承诺严格全局 LRU；扫描淘汰为 O(n) |
| 容量 | 示例参数 256/100 下限制 map 持有的 payload 总字节数 | 元数据、外部 shared_ptr 保留的已淘汰 payload 不在 used_ 内；max_obj 大于 max_bytes 的配置须另做防御 |
| 完整代理 | 仅架构图和边界讨论 | 监听、DNS/connect、请求头改写、可靠短读写、关闭/超时、并发连接调度、官方评分器均未完成 |

若以后继续官方 Proxy Lab：先做串行 HTTP/1.0 GET 转发与错误路径，再加并发，最后接入缓存并运行 handout 的驱动；HTTPS CONNECT 不在本组件实现内。本课打勾只表示组件练习完成，不能标为代理项目交付。


## 原始依据与本次核验

核验日期：2026-11-28。以下仅支持列出的修订点；`source_books` 是阅读线索，不表示已逐章核验。

- [CMU CS:APP Proxy Lab 官方说明 §1/§4–6](https://csapp.cs.cmu.edu/3e/proxylab.pdf)：直接核对官方三部分为串行转发、并发、缓存；当前代码仅覆盖部分组件。
- [CS:APP 3e Lab 目录](https://csapp.cs.cmu.edu/3e/labs.html)：确认官方 Lab 名称与 handout 入口，非本课代码已通过评分的证明。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LAB-06_Malloc_Lab分离空闲链表堆分配器]]
- **下一课**：[[OS-01_受限直接执行用户态与内核态切换]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

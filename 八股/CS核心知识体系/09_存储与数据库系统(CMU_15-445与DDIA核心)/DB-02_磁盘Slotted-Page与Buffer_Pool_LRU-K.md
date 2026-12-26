---
id: DB-02
title: "磁盘 Slotted-Page 存储布局与 Buffer Pool (LRU-K)"
aliases:
  - DB-02
  - Slotted-Page槽位页
  - Buffer Pool与LRU-K
module: "09_存储与数据库系统(CMU_15-445与DDIA核心)"
source_books:
  - "CMU 15-445 Database Systems (Andy Pavlo) — Lec 03, 04, 05"
  - "PostgreSQL Internals — Page Layout & Shared Buffers"
prerequisites:
  - "[[DB-01_关系模型SQL执行顺序JOIN与窗口函数]]"
  - "[[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]]"
status: todo
estimated_minutes: 55
tags:
  - database
  - storage-engine
  - buffer-pool
  - lru-k
  - cmu-15445
---

# DB-02：磁盘 Slotted-Page 存储布局与 Buffer Pool (LRU-K)

> [!abstract] 🧭 本课定位
> 学完本课，你能手绘并实现数据库底层的 **Slotted-Page 变长数据页** 与 **LRU-K 缓冲池淘汰器**，彻底理解数据库为何必须放弃操作系统 `mmap` 而自建 Buffer Pool。
> - **上一课**：[[DB-01_关系模型SQL执行顺序JOIN与窗口函数]] ｜ **下一课**：[[DB-03_B+树分裂合并聚簇索引与最左前缀]]
> - **跨学科联动**：[[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]]（Page Cache 分工）、[[CSAPP-06_Cache_Line组相联映射与局部性优化]]（内存碎片紧缩）

---

## 一、为什么需要这个设计？（从痛点到直觉）

关系型数据库（MySQL、PostgreSQL）以固定大小的 **Page（4KB 8KB 16KB）** 作为磁盘与内存交换的最小单位。如果直接用最朴素的方式设计页内布局和内存缓存，会立刻撞上三堵南墙：

1. **痛点一：变长记录删除或更新后，外部索引指针怎么保证不失效？**
   - 如果在页内从头到尾顺序紧密排列 `VARCHAR` 变长记录，一旦删除中间一条记录（如 50B），或者把一条 20B 记录改成 80B，就必须在页内搬移其他记录来消除空洞。
   - 但如果外部 B+ 树索引直接保存记录在页内的**物理字节偏移（Offset）**，页内一搬移数据，全库所有指向这些记录的索引就全部错位报废！
   - **Slotted-Page 的核心思路**：引入**页内间接目录（Slot Array）**。页头目录从左向右长，真实记录从页尾向左长；外部索引只保存**记录标识符 `RID = (page_id, slot_id)`**。页内整理碎片搬移记录时，只需修改 `Slot[slot_id].offset`，外部 `RID` 永远不变。

2. **痛点二：一次全表扫描路过，为什么会把内存里的核心热数据全部挤出去？**
   - 如果用传统 **LRU（最近最少使用）** 管理内存缓冲池（Buffer Pool），某后台报表执行一次 `SELECT * FROM big_log` 全表扫描，瞬间读入数万个“这辈子只看一眼”的冷页。
   - 因为冷页的“最后一次访问时间”最新，它们会霸占 LRU 链表头部，把真正高频访问的订单 用户热页全部踢出内存（即 **Sequential Flooding 顺序洪泛污染**）。
   - **LRU-K 的核心思路**：不再看“最近第 1 次访问时间”，而是考察**“倒数第 $K$ 次访问时间”（Backward K-Distance）**。没被访问满 $K$ 次的页统一视为“未转正试用期（距离为 $+\infty$）”，淘汰时优先把只碰过 1 次的扫描冷页踢走。

3. **痛点三：操作系统已经有 Page Cache 和 `mmap` 了，数据库为什么还要费劲自建 Buffer Pool？**
   - 数据库事务要求 **WAL（预写日志）必须先于脏数据页落盘**。若交给 OS `mmap`，内核随时可能在后台先把脏页刷入磁盘，一旦此时断电，未提交的脏数据就永远无法回滚。
   - 此外，`mmap` 触发缺页中断（Page Fault）时会直接挂起当前工作线程，数据库完全无法做异步 I/O 调度或切换去服务已命中内存的并发请求。

> [!summary] ⚡ 核心结论
> 1. **Slotted-Page 双端相向生长**：页头 `Slot Array` 向高地址长，页尾 `Tuple Data` 向低地址长，中间是连续空闲区；外部只认 `RID = (page_id, slot_id)`，页内紧缩不破坏外部指针。
> 2. **为什么不用 OS `mmap`**：OS 无法保证 WAL 先落盘再刷页（断电即破坏事务原子性），缺页中断会阻塞线程，且大内存映射在多核下存在严重的 **TLB Shootdown** 核间中断开销。
> 3. **Buffer Pool 元数据三件套**：`Page Table`（磁盘 `page_id` 到内存 `frame_id` 的映射）、`Pin Count`（引用计数 `> 0` 时正在被算子读写，严禁淘汰）、`Dirty Flag`（脏页被驱逐前必须先刷回磁盘）。
> 4. **LRU-K 抗扫描污染**：比较倒数第 $K$ 次访问时间戳；访问不足 $K$ 次的冷页距离记为 $+\infty$，驱逐时优先在 $+\infty$ 集合中按最早首次访问（FIFO）踢出。

---

## 二、核心原理分步讲透

### 2.1 Slotted-Page 物理字节布局与增删改全流程

以一张 8KB（`0x2000` 字节）的数据页为例，内部划分为三个区域：

```mermaid
flowchart TD
    subgraph Page["8KB Slotted-Page 物理字节布局 (0x0000 ~ 0x2000)"]
        direction TB
        HDR["Page Header (LSN, slot_count, free_end)"]
        subgraph Slots["Slot Array (向高地址增长 ->)"]
            direction TB
            S0["Slot 0 (off, len)"] --> S1["Slot 1 (off, len)"] --> S2["Slot 2 (off, len)"]
        end
        FREE["Free Space (连续空闲区: lower ~ upper)"]
        subgraph Tuples["Tuple Data (<- 向低地址增长)"]
            direction TB
            T2["Tuple 2"] --- T1["Tuple 1"] --- T0["Tuple 0"]
        end
        HDR --> S0
        S2 -->|"lower 边界右移 ->"| FREE
        FREE ---|"<- upper 边界左移"| T2
        S0 -.->|"offset 指向"| T0
        S1 -.->|"offset 指向"| T1
        S2 -.->|"offset 指向"| T2
    end
```

| 物理区域 | 字节偏移范围（以 8KB = `0x2000` 页为例） | 字段位宽 单元结构 | 生长方向与核心职责 |
| :--- | :--- | :--- | :--- |
| **Page Header** | `0x0000 ~ 0x000B`（12B 示例头） | `page_lsn` (8B) + `slot_count` (2B) + `free_end` (2B) | 固定于页首，记录最新修改 LSN、槽位数与空闲区上界 |
| **Slot Array** | `0x000C ~ lower` | 每个 `Slot` 4B：`offset` (2B) + `length` (2B) | **向高地址（右）顺序追加**，维护 `slot_id -> 页内偏移` 间接映射 |
| **Free Space** | `[lower, upper)`（即 `[next_slot_end, free_end)`） | 动态连续空闲字节区 | 双端相向挤压的空闲空间；碎片紧缩后恢复连续 |
| **Tuple Data** | `[upper, 0x2000)`（即 `[free_end, 0x2000)`） | 变长记录字节流（`Tuple N ... Tuple 0`） | **从页尾 `0x2000` 向低地址（左）生长**，存放实际行数据 |

1. **Page Header（页头元数据）**：
   - `page_lsn`（8B）：最后一次修改本页的日志序列号，用于崩溃恢复与 WAL 先刷盘校验。
   - `slot_count`（2B）：当前已分配的槽位总数（同时也决定 `Slot Array` 右边界 `lower`）。
   - `free_end`（2B）：当前页尾数据区的最低偏移地址（对应 PostgreSQL 的 `upper`）。
2. **插入一条变长记录 `Insert(tuple)`**：
   - **第 1 步（空间校验）**：计算新增 1 个槽位后的槽位区右边界 `next_slot_end = sizeof(Header) + (slot_count + 1) * sizeof(Slot)`，确认 `free_end - next_slot_end >= tuple.size()`。
   - **第 2 步（写数据区）**：将 `free_end` 减去 `tuple.size()`，把记录字节拷贝到 `[free_end, ...)`。
   - **第 3 步（写槽位区）**：分配 `sid = slot_count++`，在 `Slot[sid]` 填入 `{offset = free_end, length = tuple.size()}`，向调用方返回 `sid`。
3. **删除与碎片紧缩（Delete & Compaction）**：
   - **软删除**：将 `Slot[sid].length = 0`（标为墓碑槽位），此时原 Tuple 占用的字节变成页内离散空洞。
   - **页内紧缩（Compaction）**：当新插入记录发现中间连续 `Free Space` 不够、但加上离散空洞总大小够用时，将所有 `length > 0` 的存活 Tuple 重新向页尾 `0x2000` 紧凑排列，并同步更新各存活槽位的 `Slot[i].offset`——注意 **`slot_id` 丝毫未变**！
4. **更新变长记录（Update）**：
   - 若新记录长度 `<=` 旧长度：直接在原 `offset` 处原地覆写，更新 `Slot[sid].length`。
   - 若新记录变长且本页紧缩后仍能放下：紧缩后在 `free_end` 写入新记录，更新 `Slot[sid]`。
   - 若本页彻底放不下：将新记录迁往另一张新页 `(new_page_id, new_slot_id)`，并在原页 `Slot[sid]` 处留下一个 **Forwarding Pointer（转发指针）**，避免修改全表二级索引。

### 2.2 Buffer Pool 读页、固定（Pin）与驱逐控制流

```mermaid
flowchart TD
    A["算子调用 FetchPage(page_id)"] --> B{"Page Table 命中?"}
    B -- "是 (Cache Hit)" --> C["pin_count++ 并调用 RecordAccess"]
    C --> D["SetEvictable(false) 并返回 Frame 指针"]
    B -- "否 (Cache Miss)" --> E{"Free List 有空闲帧?"}
    E -- "是" --> F["从 Free List 弹出空闲 frame_id"]
    E -- "否" --> G["调用 LRU-K Replacer::Evict() 找淘汰帧"]
    G --> H{"淘汰帧 is_dirty == true?"}
    H -- "是" --> I["DiskManager::WritePage 刷盘并清 dirty"]
    H -- "否" --> J["从 Page Table 删除旧 page_id 映射"]
    I --> J
    F --> K["DiskManager::ReadPage 从磁盘读入新页"]
    J --> K
    K --> L["登记 Page Table，置 pin_count = 1，RecordAccess"]
    L --> D
```

- **为什么必须有 `pin_count` 与 `SetEvictable`？**
  当一个执行线程拿到 `Frame*` 正在读取或修改页内字节时，该帧绝对不能被别的线程选作牺牲品覆写！因此每次 `FetchPage` 都会令 `pin_count++` 并标记 `evictable = false`；只有当所有使用该页的线程都调用完 `UnpinPage(page_id, is_dirty)` 使 `pin_count` 归零时，才调用 `SetEvictable(frame_id, true)` 允许 LRU-K 淘汰它。

### 2.3 LRU-K (以 $K=2$ 为例) 驱逐逐帧推演

对于任意可淘汰帧 $p$（`evictable == true`），定义其 **后向 $K$-距离（Backward K-Distance）** $d_K(p)$：
- **情况 A（历史访问次数 $\ge K$）**：$d_K(p) = t_{\text{now}} - \text{history}[p]\text{ 中倒数第 } K \text{ 次访问的时间戳}$。
- **情况 B（历史访问次数 $< K$）**：$d_K(p) = +\infty$（冷页试用期，优先淘汰）。
- **淘汰总法则**：优先淘汰 $d_K(p) = +\infty$ 的帧；若存在多个 $+\infty$ 帧，选**最早第一次访问（即 `history.front()` 最小，FIFO）**的帧淘汰；若所有候选帧都已访问 $\ge K$ 次，则选**倒数第 $K$ 次访问时间戳最小**的帧淘汰。

假设缓冲池容量为 3 帧，逻辑时钟随每次访问递增 `ts = 1, 2, 3, 4`：

| 内存帧 | 业务角色 | 访问序列 | 保留的最近 $K=2$ 次历史 `history` | Backward 2-Distance | 谁先被踢出？（淘汰顺位） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Frame 1** | 核心高频热页 | `ts=1`, `ts=2` 连续访问 2 次 | `[1, 2]`（满 2 次） | 有限值（`front = 1`） | **第 3 顺位**（成功免于扫描污染！） |
| **Frame 2** | 全表扫描路过冷页 A | `ts=3` 仅访问 1 次 | `[3]`（不足 2 次） | $+\infty$（`front = 3`） | **第 1 顺位**（$+\infty$ 中最早进入） |
| **Frame 3** | 全表扫描路过冷页 B | `ts=4` 仅访问 1 次 | `[4]`（不足 2 次） | $+\infty$（`front = 4`） | **第 2 顺位**（$+\infty$ 中次早进入） |

### 2.4 常见缓存置换策略横向对比

| 策略 | 核心判据 | 抗全表扫描能力 | 维护开销 | 典型工业采用 |
| :--- | :--- | :--- | :--- | :--- |
| **传统 LRU (即 LRU-1)** | 最后 1 次访问时间戳 | 极差（一次全扫清空热数据） | $O(1)$ 哈希表 + 双向链表 | 简单键值内存缓存 |
| **Clock (Second-Chance)** | 环形指针扫描 + 1-bit 引用位 | 较弱 | $O(1)$ 均摊，无链表中心锁竞争 | PostgreSQL Shared Buffers |
| **LRU-K (如 LRU-2)** | 倒数第 $K$ 次访问时间戳 | **极强**（$<K$ 次距离为 $+\infty$） | 需记录每个页最近 $K$ 次历史 | CMU 15-445 BusTub SQL Server |
| **Midpoint Insertion LRU** | 新页入链表 5/8 冷区，够时间再访问才升热区 | **极强** | $O(1)$ 链表操作 + 停留时间阈值 | **MySQL InnoDB Buffer Pool** |

> [!note]- 🔎 进阶拓展：PostgreSQL `pageinspect` 透视真实数据页 & Doublewrite 双写缓冲
> 1. **在 PostgreSQL 中查看真实 Slotted-Page 双端指针**：
>    安装官方扩展 `CREATE EXTENSION pageinspect;` 后，执行 `SELECT lower, upper, special, pagesize FROM page_header(get_raw_page('users', 0));`，可看到 `lower=36`（Slot Array 尾）、`upper=8040`（Tuple Data 头）、`pagesize=8192`，中间 `[36, 8040)` 即连续空闲区。
> 2. **为什么 InnoDB 开启 `O_DIRECT` 还要配 Doublewrite Buffer？**
>    Linux 默认 Buffered I/O 会在内核 Page Cache 和数据库 Buffer Pool 各存一份（浪费双倍内存），故生产开启 `O_DIRECT` 直写磁盘；但 InnoDB 页大小 16KB 跨越 4 个 4KB 磁盘扇区，写到一半断电会产生**半写页（Partial Page Write）**，连 Redo Log 都无法在损坏的残页上重放。因此刷脏页前先顺序写入 2MB **Doublewrite Buffer** 并落盘，崩溃恢复时先用完好副本修复撕裂页，再重放 Redo。

---

## 本章用到的头文件、API 与命令参数

> [!note] 本章为纯标准库内存 Slotted-Page 与 LRU-K 替换器（未直接调用 `O_DIRECT` `fsync`）。通用容器与基础接口见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

### `alignas(Header)` 与 `std::memcpy`

保证原始字节数组按 `Header` 对齐并安全拷贝记录字节：

```cpp
#include <cstring>

alignas(Header) uint8_t data_[PAGE_SIZE]{}; // 避免只有 1B 对齐
std::memcpy(data_ + free_end, rec.data(), rec.size());
```

- 头文件：`<cstring>`（C++98），`alignas` 为 C++11 关键字。
- 易错点：源与目标区间不可重叠；`uint16_t` 偏移加法易回绕溢出，空间检查须写成 `free_end >= next_slot_end && (free_end - next_slot_end) >= need`；构造返回 `std::string(ptr, len)` 必须带 `len`（槽位内记录不存末尾 `'\0'`）。

### `std::deque` 与 `std::unordered_map`（LRU-K）

- `std::deque<uint64_t>`（`<deque>` C++11）：保存每个缓冲帧最近最多 `K` 次访问的时间戳，首尾增删均为 `O(1)`，比 `std::vector` 更适合定长滑动历史窗口。
- `std::unordered_map<int, Frame>`（`<unordered_map>` C++11）：`erase(best)` 移除被驱逐帧；只读查询须用 `find()` 或 C++20 `contains()`。遍历时用 C++17 结构化绑定 `const auto& [fid, f]`。
- 其余 `uint8_t` `uint16_t` `uint64_t` `UINT64_MAX`（`<cstdint>`）与 `assert`（`<cassert>`，`-DNDEBUG` 下会移除）见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

### 本章编译命令与 PostgreSQL 拓展 SQL

```bash
mkdir -p ~/cs-lab/db-02 && cd ~/cs-lab/db-02
g++ -std=c++20 -O2 -Wall -Wextra db02_storage.cpp -o db02_storage
./db02_storage
```

- 拓展 SQL（需真实 PostgreSQL 库及扩展安装权限）：`CREATE EXTENSION pageinspect;` 后执行 `SELECT lower, upper, special, pagesize FROM page_header(get_raw_page('users', 0));`，可直接查看真实 8KB 堆页的槽尾 `lower` 与数据头 `upper` 双端指针。

---

## 三、动手实践：分步拆解与可运行实验

本实验把 CMU 15-445 存储引擎最核心的两个组件拆解实现：① **256B Slotted-Page 变长槽位页**；② **LRU-K 缓冲池替换器**。我们先分模块讲透每一段代码为什么要这么写，再拼接运行。

### 3.1 模块一拆解：Slotted-Page 页头、槽位与对齐设计

```cpp
class SlottedPage {
    static constexpr uint16_t PAGE_SIZE = 256; // 演示用 256B 页（工业级为 8KB 或 16KB）

    struct Header {
        uint16_t slot_count = 0;       // 已分配的槽位数（向右增长边界）
        uint16_t free_end = PAGE_SIZE; // 数据区最低偏移（向左增长边界，初始指向页尾 256）
    };

    struct Slot {
        uint16_t offset = 0; // 记录在 data_ 中的起始字节偏移
        uint16_t length = 0; // 记录字节长度（0 代表该槽位已被删除）
    };

    alignas(Header) uint8_t data_[PAGE_SIZE]{};

    Header* hdr() { return reinterpret_cast<Header*>(data_); }
    const Header* hdr() const { return reinterpret_cast<const Header*>(data_); }
    Slot* slot(uint16_t id) {
        return reinterpret_cast<Slot*>(data_ + sizeof(Header)) + id;
    }
```

- **为什么 `data_` 必须加 `alignas(Header)`？**
  数据库页本质上是一块原始字节数组 `uint8_t data_[PAGE_SIZE]`，我们通过 `reinterpret_cast<Header*>(data_)` 直接将前 4 字节映射为 `Header` 结构体。如果不加 `alignas(Header)`，字节数组默认只有 1 字节对齐，在严格对齐架构上强转成 `uint16_t` 指针读写会触发未定义行为（UB）。
- **指针算术怎么定位第 `id` 号槽位？**
  `data_ + sizeof(Header)` 跳过开头的 4 字节页头，强转为 `Slot*` 后加 `id`，C++ 指针算术会自动跳过 `id * sizeof(Slot)` 字节，O(1) 精准定位到对应目录项。

### 3.2 模块二拆解：防溢出双端插入 `Insert` 与按槽位读取 `Read`

```cpp
    int Insert(const std::string& tuple) {
        uint16_t need = static_cast<uint16_t>(tuple.size());
        uint16_t next_slot_end = static_cast<uint16_t>(
            sizeof(Header) + (hdr()->slot_count + 1) * sizeof(Slot));

        // 关键防溢出判据：千万不要写成 next_slot_end + need > hdr()->free_end！
        if (hdr()->free_end < next_slot_end || (hdr()->free_end - next_slot_end) < need) {
            return -1; // 连续空闲空间不足
        }

        // 1. 数据区向左生长：free_end 回退 need 字节并拷入记录
        hdr()->free_end = static_cast<uint16_t>(hdr()->free_end - need);
        std::memcpy(data_ + hdr()->free_end, tuple.data(), need);

        // 2. 槽位区向右生长：在末尾追加新 Slot，返回稳定的 slot_id
        uint16_t sid = hdr()->slot_count++;
        *slot(sid) = Slot{hdr()->free_end, need};
        return sid;
    }
```

- **为什么空间检查写成两步减法，而不写 `next_slot_end + need > free_end`？**
  在 16-bit 无符号整数（`uint16_t`，上限 65535）下，如果调用方传入一条超大记录，`next_slot_end + need` 可能发生无符号回绕溢出变成一个极小的数，绕过检查直接踩坏页头内存！先判 `free_end >= next_slot_end` 再做减法比较，彻底杜绝溢出漏洞。

### 3.3 模块三拆解：LRU-K 历史队列与两级优先级 `Evict`

```cpp
    int Evict() {
        int best = -1;
        bool found_inf = false;       // 是否已经遇到访问次数 < K (距离为 +inf) 的冷帧
        uint64_t oldest = UINT64_MAX; // 记录候选帧中最久远的 front() 时间戳

        for (const auto& [fid, f] : frames_) {
            if (!f.evictable || f.history.empty()) continue; // 跳过被 Pin 住的帧

            bool is_inf = (f.history.size() < k_);
            uint64_t t = f.history.front(); // 若 < K 次则为首次访问时间；若 == K 次则为倒数第 K 次时间

            if (is_inf) {
                if (!found_inf || t < oldest) {
                    found_inf = true;
                    oldest = t;
                    best = fid;
                }
            } else if (!found_inf && t < oldest) {
                oldest = t;
                best = fid;
            }
        }
        if (best != -1) frames_.erase(best);
        return best;
    }
```

- **为什么 `std::deque::front()` 能同时胜任两种比较？**
  在 `RecordAccess` 中，每次访问都 `push_back(++ts_)`，一旦 `history.size() > k_` 就 `pop_front()`。因此：
  1. 当 `history.size() < k_` 时（`is_inf == true`），`front()` 恰好是该冷页**第 1 次进入缓存的时间戳**，找最小的 `front()` 就是按 FIFO 踢掉最早进来的扫描冷页；
  2. 当 `history.size() == k_` 时（`is_inf == false`），队列刚好装满最近 $K$ 次访问，`front()` 恰好就是**倒数第 $K$ 次访问的时间戳**，找最小的 `front()` 就是踢掉 Backward K-Distance 最大的页！

---

### 3.4 完整可运行代码与分步执行命令

#### 步骤 1：创建实验目录并进入

- **这一步干什么**：在本地新建独立的 `db-02` 实验目录并切换工作路径。
- **执行命令**：
```bash
mkdir -p ~/cs-lab/db-02 && cd ~/cs-lab/db-02
```
- **参数与符号逐个解释**：
  - `mkdir -p ~/cs-lab/db-02`：`-p`（parents）表示若父目录 `~/cs-lab` 不存在则自动递归创建，且目录已存在时不会报错。
  - `&&`：逻辑与连接符，仅当前一条 `mkdir` 命令返回退出码 `0`（成功）时，才继续执行后面的 `cd` 切换目录。
- **预期输出**：无报错输出，终端当前路径切换为 `~/cs-lab/db-02`。

#### 步骤 2：编写完整拼装源码 `db02_storage.cpp`

将上述三个模块连同 `main()` 验收测试保存为 `db02_storage.cpp`：

```cpp
#include <cassert>
#include <cstdint>
#include <cstring>
#include <deque>
#include <iostream>
#include <string>
#include <unordered_map>

// ===== Part 1: 迷你 Slotted-Page (256B 物理字节页) =====
class SlottedPage {
    static constexpr uint16_t PAGE_SIZE = 256;

    struct Header {
        uint16_t slot_count = 0;
        uint16_t free_end = PAGE_SIZE;
    };

    struct Slot {
        uint16_t offset = 0;
        uint16_t length = 0;
    };

    alignas(Header) uint8_t data_[PAGE_SIZE]{};

    Header* hdr() { return reinterpret_cast<Header*>(data_); }
    const Header* hdr() const { return reinterpret_cast<const Header*>(data_); }
    Slot* slot(uint16_t id) {
        return reinterpret_cast<Slot*>(data_ + sizeof(Header)) + id;
    }

public:
    SlottedPage() { *hdr() = Header{}; }

    int Insert(const std::string& tuple) {
        uint16_t need = static_cast<uint16_t>(tuple.size());
        uint16_t next_slot_end = static_cast<uint16_t>(
            sizeof(Header) + (hdr()->slot_count + 1) * sizeof(Slot));

        if (hdr()->free_end < next_slot_end || (hdr()->free_end - next_slot_end) < need) {
            return -1;
        }

        hdr()->free_end = static_cast<uint16_t>(hdr()->free_end - need);
        std::memcpy(data_ + hdr()->free_end, tuple.data(), need);

        uint16_t sid = hdr()->slot_count++;
        *slot(sid) = Slot{hdr()->free_end, need};
        return sid;
    }

    std::string Read(uint16_t sid) {
        assert(sid < hdr()->slot_count);
        Slot* s = slot(sid);
        assert(s->length > 0);
        return std::string(reinterpret_cast<char*>(data_ + s->offset), s->length);
    }

    uint16_t FreeBytes() const {
        uint16_t slot_end = static_cast<uint16_t>(
            sizeof(Header) + hdr()->slot_count * sizeof(Slot));
        return static_cast<uint16_t>(hdr()->free_end - slot_end);
    }
};

// ===== Part 2: LRU-K Replacer (CMU 15-445 Project 1 核心淘汰器) =====
class LRUKReplacer {
    struct Frame {
        std::deque<uint64_t> history;
        bool evictable = false;
    };

    size_t k_;
    uint64_t ts_ = 0;
    std::unordered_map<int, Frame> frames_;

public:
    explicit LRUKReplacer(size_t k) : k_(k) { assert(k >= 1); }

    void RecordAccess(int fid) {
        auto& h = frames_[fid].history;
        h.push_back(++ts_);
        if (h.size() > k_) h.pop_front();
    }

    void SetEvictable(int fid, bool evictable) {
        frames_[fid].evictable = evictable;
    }

    int Evict() {
        int best = -1;
        bool found_inf = false;
        uint64_t oldest = UINT64_MAX;

        for (const auto& [fid, f] : frames_) {
            if (!f.evictable || f.history.empty()) continue;

            bool is_inf = (f.history.size() < k_);
            uint64_t t = f.history.front();

            if (is_inf) {
                if (!found_inf || t < oldest) {
                    found_inf = true;
                    oldest = t;
                    best = fid;
                }
            } else if (!found_inf && t < oldest) {
                oldest = t;
                best = fid;
            }
        }
        if (best != -1) frames_.erase(best);
        return best;
    }
};

int main() {
    SlottedPage page;
    int s0 = page.Insert("uid=1,Alice");         // 11B -> offset=245, slot 0 占 [4,8)
    int s1 = page.Insert("uid=2,Bob_Engineer");  // 18B -> offset=227, slot 1 占 [8,12)
    assert(s0 == 0 && s1 == 1);
    assert(page.FreeBytes() == 215);             // 256 - 4(Hdr) - 8(2 Slots) - 11 - 18 = 215B
    std::cout << "[SlottedPage] slot " << s0 << " -> " << page.Read(s0)
              << " | slot " << s1 << " -> " << page.Read(s1)
              << " | free=" << page.FreeBytes() << "B\n";

    // 模拟 LRU-2 抗全表扫描：Frame 1 访问 2 次（热页），Frame 2/3 各访问 1 次（扫描冷页）
    LRUKReplacer lru2(2);
    lru2.RecordAccess(1); lru2.RecordAccess(1); lru2.SetEvictable(1, true);
    lru2.RecordAccess(2); lru2.SetEvictable(2, true);
    lru2.RecordAccess(3); lru2.SetEvictable(3, true);

    int e1 = lru2.Evict();
    int e2 = lru2.Evict();
    int e3 = lru2.Evict();
    assert(e1 == 2 && e2 == 3 && e3 == 1);
    std::cout << "[LRU-2] Evict #1 -> Frame " << e1 << " (coldest +inf FIFO)\n";
    std::cout << "[LRU-2] Evict #2 -> Frame " << e2 << " (next +inf FIFO)\n";
    std::cout << "[LRU-2] Evict #3 -> Frame " << e3 << " (hot page protected last!)\n";
    return 0;
}
```

#### 步骤 3：编译源码为可执行文件

- **这一步干什么**：使用 `g++` 开启 C++20 标准与二级优化编译 `db02_storage.cpp`。
- **执行命令**：
```bash
g++ -std=c++20 -O2 -Wall -Wextra db02_storage.cpp -o db02_storage
```
- **参数与符号逐个解释**：
  - `-std=c++20`：启用 C++20 语言标准（支持结构化绑定 `const auto& [fid, f]` 等现代特性）。
  - `-O2`：开启二级编译优化，模拟生产环境下的内联与寄存器优化。
  - `-Wall -Wextra`：开启全面编译警告，帮助捕捉无符号整数比较、未使用变量等隐患。
  - `-o db02_storage`：指定输出的二进制可执行文件名为 `db02_storage`。
- **预期输出**：无任何警告或报错，当前目录下生成 `db02_storage` 可执行文件。

#### 步骤 4：运行程序并核对输出字段

- **这一步干什么**：运行编译好的二进制程序，验证 Slotted-Page 剩余空间计算和 LRU-2 驱逐顺序。
- **执行命令**：
```bash
./db02_storage
```
- **参数与符号逐个解释**：
  - `./db02_storage`：显式指定运行当前工作目录（`.`）下的 `db02_storage` 程序。
- **预期输出与关键字段解读**：
```text
[SlottedPage] slot 0 -> uid=1,Alice | slot 1 -> uid=2,Bob_Engineer | free=215B
[LRU-2] Evict #1 -> Frame 2 (coldest +inf FIFO)
[LRU-2] Evict #2 -> Frame 3 (next +inf FIFO)
[LRU-2] Evict #3 -> Frame 1 (hot page protected last!)
```
  - `free=215B`：256B 总大小减去 `4B(Header) + 2*4B(Slots) + 11B(Tuple0) + 18B(Tuple1) = 41B`，精确剩余 `215B`。
  - `Evict #1 -> Frame 2`、`Evict #2 -> Frame 3`：尽管 `Frame 2`（`ts=3`）和 `Frame 3`（`ts=4`）的最近访问时间都比 `Frame 1`（`ts=2`）更新，但它们只被访问了 1 次（距离为 $+\infty$），被 LRU-2 优先按 FIFO 顺序踢出，`Frame 1` 热页留到了最后！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：异常或提前返回分支忘记 `UnpinPage`，导致整个 Buffer Pool 死锁

- **❌ 错误写法（手动管理 Latch 与 Unpin）**：
```cpp
Page* page = bpm->FetchPage(page_id); // 此时内部 pin_count++
page->WLatch();
if (!UpdateTuple(page, tuple)) {
    return false; // ❌ 提前返回！既没释放写锁 WLatch，也没调用 UnpinPage！
}
page->WUnlatch();
bpm->UnpinPage(page_id, true);
```
- **✅ 正确写法（使用 RAII `PageGuard` 自动托管生命周期）**：
```cpp
WritePageGuard guard = bpm->FetchPageWrite(page_id); // 构造时自动加写锁 + Pin
if (!UpdateTuple(guard.AsMut<SlottedPage>(), tuple)) {
    return false; // ✅ 栈展开析构 guard 时，自动执行 WUnlatch() + UnpinPage(id, is_dirty)
}
```
- **为什么会出问题**：一旦某个高频走到的错误分支漏掉 `UnpinPage`，对应的帧 `pin_count` 就永远 `>= 1`（`evictable = false`）。随着泄漏累积，缓冲池所有帧全部无法驱逐，后续任何 `FetchPage` 都会永久报错或死锁（这也是 CMU 15-445 Project 1/2 最常见的挂测原因）。

### 4.2 踩坑 2：持有 Buffer Pool 全局锁时发起磁盘读写 I/O，并发吞吐归零

- **❌ 错误写法（大锁包住磁盘 I/O）**：
```cpp
Page* BufferPoolManager::FetchPage(page_id_t pid) {
    std::unique_lock<std::mutex> lock(bpm_latch_); // 全库唯一一把大锁
    frame_id_t fid = EvictFrame();
    if (frames_[fid].is_dirty_) {
        disk_manager_->WritePage(frames_[fid].page_id_, frames_[fid].data_); // ❌ 持全局锁等磁盘毫秒级 I/O！
    }
    disk_manager_->ReadPage(pid, frames_[fid].data_); // ❌ 所有已命中内存的其他线程全部陪绑卡死！
    return &frames_[fid];
}
```
- **✅ 正确写法（全局锁仅修改页表元数据与预订帧，释放全局锁后再做磁盘 I/O）**：
```cpp
// 1. 持全局锁 bpm_latch_：仅在内存中查 PageTable、从 LRU-K 摘下 fid、加好帧级 Latch
// 2. 立即释放 bpm_latch_（让其他命中内存热页的线程畅通无阻！）
// 3. 仅持该帧的 frame_latch_ 执行慢速 DiskManager::WritePage / ReadPage
```
- **为什么会出问题**：NVMe SSD 随机读延迟约几十微秒，机械盘高达几毫秒，而内存哈希表查找只需几十纳秒。如果持全局锁做磁盘 I/O，哪怕 99% 的请求都能命中内存，也会被 1% 的磁盘 Miss 串行堵死。

---

## 五、自测与面试追问

1. 如果 Slotted-Page 里某条记录被 `UPDATE` 变长，当前页剩余空间放不下，存储引擎怎么处理？
2. 为什么 InnoDB 推荐 `innodb_flush_method = O_DIRECT`，且必须配合 Doublewrite Buffer？
3. InnoDB 的 Buffer Pool 是如何不用高内存开销的 LRU-K，同样解决全表扫描缓存污染的？

> [!tip]- 💡 点击查看解析
> 1. **先页内紧缩，再跨页迁移留转发指针**：先看页内是否有因旧删除留下的离散碎片空洞，若有则触发 **Compaction（碎片紧缩）**把有效元组向页尾贴紧并更新各槽 `offset`；若紧缩后总空闲空间仍放不下，则把新记录写入另一张新页，并在原页的原槽位 `Slot[sid]` 处留下一个 **Forwarding Pointer（转发指针）**指向新页的 `RID`，从而保证外部索引保存的旧 `RID` 依然能跳过去找到数据。
> 2. **`O_DIRECT` 免双缓存 + 双写防撕裂**：`O_DIRECT` 绕过操作系统内核 Page Cache，避免同一数据页在内核与数据库 Buffer Pool 中存两份，且把刷盘时机 100% 交由数据库 WAL 协议控制；但由于 InnoDB 页大小（16KB）大于磁盘原子写扇区（4KB），刷盘中途断电会导致 **Partial Page Write（半写页撕裂）**。因此 InnoDB 先把脏页顺序写入 2MB **Doublewrite Buffer** 并 `fsync`，再离散写回表空间，崩溃时先用完好副本修复撕裂页，再重放 Redo Log。
> 3. **Midpoint Insertion（冷热分区 LRU）**：InnoDB 把 LRU 链表按 `5:3` 切为 `young`（前 5/8 热区）和 `old`（后 3/8 冷区）。任何从磁盘新读入的数据页，只允许插在 `old` 区头部（即链表 5/8 处的中点）；只有当该页在 `old` 区存活时间超过 `innodb_old_blocks_time`（默认 `1000ms`）后**再次被访问**，才会晋升到 `young` 热区头部。全表扫描的冷页在 1 秒内只会被扫过一次，很快就会从 `old` 区尾部被淘汰，无法污染前 5/8 的热区。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 数据库为什么不直接把数据按“一条记录一个文件”交给操作系统管理，而要自己按“页（Page）”和 Buffer Pool 管理？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：操作系统不知道数据库的访问模式、事务刷盘顺序和锁语义；自建 **Buffer Pool + 固定大小页**（如 16KB）才能精准控制缓存淘汰、WAL 刷盘先后和并发闩（Latch）。
> - **原理解释**：OS Page Cache 默认的 LRU 很容易被一次全表扫描冲刷掉热点索引页，且 `write()` 后何时真正落盘由内核决定，无法保证“日志页必须先于脏数据页落盘”的 WAL 协议。数据库自己管理缓冲池后，还能实现 `pin`（固定正在使用的页不被驱逐）和脏页批量异步刷盘。
> - **常见误区**：误以为开启了操作系统文件缓存就等于数据库不需要缓冲池，或者同时把 Buffer Pool 和 OS Page Cache 撑满导致**双重缓存（Double Buffering）**浪费一半内存。

### 2. [基础必答] 为什么磁盘数据库要采用 Slotted-Page（槽页）结构，而不是简单地把记录从页头往后紧凑排列？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：Slotted-Page 把**对外逻辑定位（`page_id` + `slot_id`）**与**页内物理偏移量**解耦，允许记录在页内自由搬迁紧缩而无需更新外部索引指针。
> - **原理解释**：页头向右增长存“槽位数组（记录每条 tuple 的起始偏移和长度）”，页尾向左增长存实际变长记录数据。当某条记录被删除后，页内碎片紧缩时只需挪动数据区并修改对应 slot 里的偏移量，外部的二级索引或锁表只要保存 `RecordID = (page_id, slot_id)` 就依然有效。
> - **常见误区**：以为删掉一条记录后可以把后面的记录整体前移并把 slot 数组也一起左移缩下标——这样会导致外部引用该页的所有指针全部指错记录。

### 3. [易混辨析] 传统 LRU 淘汰算法为什么容易发生“顺序洪泛（Sequential Flooding / 缓存污染）”，LRU-K 怎么解决它？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：传统 LRU 只要一个冷页被访问 **1 次**就把它放到热端，一次全表扫描会把所有真正的热点页全挤出去；**LRU-K** 根据页的**倒数第 $K$ 次访问时间**（如 $K=2$）做淘汰，只读 1 次的冷页不会立刻霸占热端。
> - **原理解释**：LRU-K 为每个页记录最近 $K$ 次访问的时间戳（不足 $K$ 次的页距离记为 $+\infty$）。因此偶发的全表扫描页因为访问次数不足 $K$ 次，在需要驱逐时会被优先淘汰，从而保护了反复被命中的热点索引页。
> - **常见误区**：把 LRU-K 误解成“访问频率越高越不淘汰的 LFU”——LFU 容易让历史上很热但现在早已过气的旧页赖在内存里不走，而 LRU-K 依然靠时间戳保留时效性。

### 4. [机制追问] Buffer Pool 中 `pin_count`（固定计数）和 `is_dirty`（脏页标记）各自负责什么？如果一个脏页 `pin_count > 0` 能被淘汰吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`pin_count` 表示**当前有多少个线程正在读或写这个页**；`is_dirty` 表示该页自读入内存后**是否被修改过**；只要 `pin_count > 0` 就**绝对不能**被驱逐淘汰。
> - **原理解释**：淘汰一个页意味着覆盖该内存帧里的数据。如果某个查询线程还在持有指向该页内容的指针（`pin_count > 0`），此时驱逐它会导致线程读到另一张表的数据甚至内存崩溃。只有 `pin_count == 0` 的帧才允许进入可淘汰列表；若同时 `is_dirty == true`，淘汰前必须先将其写回磁盘（并确保对应 WAL 已刷盘）。
> - **常见误区**：只记“脏页刷盘”却漏记“必须先 `unpin` 才能淘汰”，或者查询提前返回异常路径时忘记调 `unpin`，导致 Buffer Pool 逐渐全部被锁死，报 `no free frames`。

### 5. [易混辨析] 顺序 I/O 和随机 I/O 的性能差距为什么那么大？即使换了 SSD 也要尽量减少随机小写吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：机械硬盘（HDD）受制于磁头寻道和盘片旋转，顺序 I/O 可比随机 I/O 快几十上百倍；即便换用 SSD，随机小写仍会引发**写放大（Write Amplification）**和垃圾回收开销，因此顺序追加依然显著更优。
> - **原理解释**：数据库架构的核心矛盾之一就是减少磁盘随机访问——B+ 树靠大页（16KB）和高扇出尽量降低树高以减少随机读；WAL 日志和 LSM-Tree 则把随机修改转换成磁盘末尾的顺序追加写，从而压榨出极高的写吞吐。
> - **常见误区**：以为“现在服务器全是 NVMe SSD 了，顺序写和随机写已经没有任何区别”。

## 六、本课通关打卡

- [ ] 我能手绘 Slotted-Page 的双端增长物理布局，并说清页内碎片紧缩（Compaction）为何不会让外部索引指针 `RID` 失效。
- [ ] 我已分步编译并运行 `db02_storage.cpp`，验证了 256B 页的剩余空间计算以及 LRU-2 在扫描冷页冲击下对热页的保护。
- [ ] 我能从 WAL 刷盘顺序、缺页中断阻塞、TLB Shootdown 三个维度解释为何工业级数据库自建 Buffer Pool 而不依赖 OS `mmap`。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[DB-01_关系模型SQL执行顺序JOIN与窗口函数]]
- **下一课**：[[DB-03_B+树分裂合并聚簇索引与最左前缀]]
- **进度打勾**：[[00_学习总控台(MOC)#09. 存储与数据库系统（6 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

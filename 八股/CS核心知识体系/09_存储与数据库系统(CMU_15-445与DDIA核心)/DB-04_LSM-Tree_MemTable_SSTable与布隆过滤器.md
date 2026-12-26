---
id: DB-04
title: "LSM-Tree、MemTable、SSTable、Compaction 与布隆过滤器"
aliases:
  - DB-04
  - LSM-Tree与RocksDB原理
  - 布隆过滤器与写放大
module: "09_存储与数据库系统(CMU_15-445与DDIA核心)"
source_books:
  - "Designing Data-Intensive Applications (DDIA) — Ch.3 Storage and Retrieval (LSM-Trees)"
  - "RocksDB Architecture Guide & LevelDB Implementation"
prerequisites:
  - "[[DB-03_B+树分裂合并聚簇索引与最左前缀]]"
  - "[[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]]"
status: todo
estimated_minutes: 55
tags:
  - database
  - lsm-tree
  - rocksdb
  - bloom-filter
  - ddia
---

# DB-04：LSM-Tree、MemTable、SSTable、Compaction 与布隆过滤器

> [!abstract] 🧭 本课定位
> 学完本课，你能讲透 RocksDB LevelDB TiKV 存储心脏 **LSM-Tree** 从写入、刷盘、多层归并到点查过滤的完整因果链，并亲手实现包含**双哈希布隆过滤器**与**墓碑归并**的迷你 LSM 引擎。
> - **上一课**：[[DB-03_B+树分裂合并聚簇索引与最左前缀]] ｜ **下一课**：[[DB-05_事务ACID隔离级别与MVCC_ReadView]]
> - **跨学科联动**：[[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]]（哈希映射与内存缓冲）

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 B+ 树在高频随机写下的物理瓶颈

在上一课 [[DB-03_B+树分裂合并聚簇索引与最左前缀]] 中，B+ 树采用了**原地更新（In-place Update）**策略。哪怕业务只修改一行里 32 字节的余额，InnoDB 最终也必须把整个 **16KB 数据页**随机刷回磁盘；遇到页满分裂时，还要在多个离散物理页之间搬移数据。

无论是机械硬盘（磁头寻道耗时毫秒级）还是现代 NVMe SSD（底层闪存页不能直接覆盖，必须先擦除整块百 KB 级的 Erase Block 才能重编程），**高频随机覆写**都会触发严重的内部垃圾回收（GC），不仅吞吐量断崖下跌，还会急剧消耗 SSD 擦写寿命。

### 1.2 LSM-Tree 的破局思路：只追加，不原地改

**LSM-Tree（Log-Structured Merge-Tree，日志结构合并树）**彻底抛弃了原地更新，改用“**内存攒批排序 + 磁盘顺序追加 + 后台异步合并**”的流水线哲学：

1. **前台极速写**：所有写入和删除（追加一条“墓碑”标记）先顺序追加到磁盘预写日志 **WAL** 防丢，再插入内存有序结构 **MemTable** 就立刻返回成功，全程零随机磁盘 I/O。
2. **整块顺序刷盘**：MemTable 写满阈值（如 64MB）后冻结为只读状态，由后台线程一次性顺序写成磁盘上的不可变有序文件 **SSTable（Sorted String Table）**。
3. **后台归并 + 内存筛子**：文件越积越多怎么办？后台 **Compaction** 线程像归并排序一样把多层旧文件合并去重；点查怕翻太多文件怎么办？每个 SSTable 配一个极小的内存 **布隆过滤器（Bloom Filter）**，一眼筛掉 99% 不存在的 Key。

> [!summary] ⚡ 核心结论
> 1. **随机写转顺序写**：前台更新只触碰顺序 **WAL** 与内存有序 **MemTable**（跳表），随机写吞吐比 B+ 树高出一个数量级。
> 2. **SSTable 不可变 + 墓碑删除**：磁盘文件一旦生成永不原地修改；`Delete(k)` 只是写入一条带墓碑标记的新版本，直至最底层归并才物理擦除。
> 3. **布隆过滤器防空查穿透**：仅需 `10 bits/key` 内存位图即可把误判率压到约 `0.8%`；回答“**不存在**”时 **100% 绝对不存在**，直接省去读盘。
> 4. **工程权衡（RUM 猜想）**：LSM-Tree 用后台 Compaction 的**写放大**与跨层查询的**读放大**，换取了极致的**前台写吞吐**与极低的**空间碎片率**。

---

## 二、核心原理分步讲透

### 2.1 写入、冻结刷盘与分层归并全流程

```mermaid
flowchart TD
    W["客户端 Put(k, v) / Delete(k)"] --> WAL["步骤1: 顺序追加磁盘 WAL 日志 (崩溃恢复兜底)"]
    WAL --> MT["步骤2: 插入内存 MemTable (无锁并发跳表 SkipList)"]
    MT -- "达到容量上限 (如 64MB)" --> IMM["步骤3: 原子切换为只读 Immutable MemTable"]
    IMM -- "后台 Flush 顺序写盘" --> L0["步骤4: 生成 Level 0 SSTable (文件间 Key 范围可重叠)"]
    L0 -- "L0 文件数超标触发 Compaction" --> L1["步骤5: 多路归并入 Level 1 (同层 Key 全局有序不重叠)"]
    L1 -- "容量超标 (每层放大 10 倍)" --> L2["步骤6: 逐层归并至 Level 2..N (最底层清理过期墓碑)"]
```

把上面 6 个环节拆开，看清每个组件**为什么非它不可**：

1. **为什么写内存前要先写 WAL？** MemTable 在内存里，断电就会蒸发。WAL 只在文件末尾顺序追加字节流，不需要磁头跳转或页对齐，既保证了持久性，又不会拖慢写入。
2. **为什么 MemTable 普遍用跳表（SkipList）而非红黑树？** 红黑树插入后的平衡旋转会锁住大片子树；而跳表只需利用原子 `CAS` 修改局部指针，支持多线程无锁并发写入，且天然按 Key 有序，Flush 时顺序遍历即可直接落盘。
3. **为什么要多一层 Immutable MemTable？** 如果直接把正在读写的 MemTable 拿去刷盘，刷盘期间前台写请求就得全部阻塞。先花纳秒级时间把旧表指针设为只读 `Immutable`，同时创建一张空 `MemTable` 承接新写入，就能实现无缝切换。
4. **为什么 L0 与 L1+ 的文件组织截然不同？** L0 的每个 SSTable 都是由不同时间段的 MemTable 直接刷下来的，因此 L0 各个文件的 `[min_key, max_key]` **彼此重叠**；而进入 L1 及更深层后，Compaction 会把重叠数据多路归并并按固定大小（如 64MB）切分，保证 L1+ **同一层内所有 SSTable 的 Key 区间严格有序且互不重叠**。

### 2.2 读取路径与 SSTable 物理解剖

当客户端发起 `Get("user:42")` 时，必须严格沿着**从新到旧**的时间线查找，一旦命中（无论是正常值还是墓碑）立刻停止返回：

```mermaid
flowchart TD
    Q["Get(key)"] --> M["1. 查 MemTable 与 Immutable"]
    M -- "未命中" --> L0["2. 倒序查 Level 0 所有重叠 SSTable"]
    L0 -- "未命中" --> LN["3. 查 Level 1..N (每层二分定位唯一 SSTable)"]
    LN --> BF{"4. 查内存 Filter Block (Bloom)"}
    BF -- "返回 false (100% 不存在)" --> SKIP["跳过磁盘 I/O, 查下一层"]
    BF -- "返回 true (可能存在)" --> IDX["5. 二分查内存 Index Block -> 读目标 4KB Data Block"]
```

为什么在单个几十 MB 的 SSTable 里查一个 Key 只需要 **0 次或 1 次** 4KB 磁盘读取？这归功于 SSTable 的尾部自描述布局：

- **`Data Block 0..N`（数据区）**：按 4KB 切块的有序键值对，按块独立进行 ZSTD Snappy 压缩，按需从磁盘加载。
- **`Filter Block`（过滤区，常驻内存）**：存放该文件所有 Key 构建出的布隆过滤器位图，体积不到原数据的 1%。
- **`Index Block`（稀疏索引区，常驻内存）**：每个 Data Block 只抽一条“最大 Key + 文件字节偏移量”，二分查找瞬间定位目标 4KB 块。
- **`Footer`（定长文件尾，48 Bytes）**：固定在文件末尾，记录 Index Block 和 Meta Block 的偏移地址，打开文件时先读它即可解析全局。

### 2.3 布隆过滤器（Bloom Filter）工作原理与双哈希技巧

如果恶意流量或业务逻辑频繁查询**根本不存在的 Key**，请求会穿透 MemTable、扫遍 L0 的全部文件，再逐层排查 L1~L6，把磁盘 IOPS 瞬间耗尽。布隆过滤器就是挂在每个 SSTable 门口的“极速安检仪”：

1. **构建阶段（`Add`）**：分配长度为 $m$ 比特的全 `0` 位数组。每写入一个 Key，用 $k$ 个独立哈希函数算出 $k$ 个下标 `[0, m-1]`，将这 $k$ 个比特位全部置为 `1`。
2. **查询阶段（`MayContain`）**：对目标 Key 同样算出这 $k$ 个位置：
   - 只要**任意 1 个位置是 `0`**：说明这个 Key 以前绝对没写进过本文件，返回 `false`（**零假阴性，100% 准确拦截**）。
   - 如果 **$k$ 个位置全是 `1`**：有可能是它自己设的，也有极小概率是其它几个 Key 凑巧把这几位都踩成了 `1`（**假阳性误判**），此时返回 `true` 放行去读一次磁盘 Data Block 核实即可，绝不会返回错误数据。
3. **双哈希工程加速**：无需真的运行 7 次昂贵的字符串哈希！根据 Kirsch-Mitzenmacher 定理，只需计算两个 64 位哈希值 $h_1, h_2$，第 $i$ 个位置直接由线性组合生成：
   $$g_i(x) = (h_1 + i \cdot h_2) \bmod m \quad (i = 0, 1, \dots, k-1)$$
   代码实现中会将 `h2 |= 1ULL` 强制变为奇数，防止当 $m$ 为 2 的幂（偶数）且 $h_2$ 恰为偶数时，步长与 $m$ 不互质导致探测点退化到少数几个槽位里打转。

### 2.4 B+ 树 vs LSM-Tree 两种归并流派对比

| 评估维度 | B+ 树（InnoDB） | Leveled LSM（RocksDB LevelDB） | Size-Tiered LSM（Cassandra HBase） |
| :--- | :--- | :--- | :--- |
| **前台随机写吞吐** | 较低（16KB 随机覆写 + 页分裂） | **极高**（顺序 WAL + 内存跳表） | **最高**（同尺寸凑满才触发合并） |
| **点查读放大** | **极稳**（3~4 层树高直达页） | 较低（L1+ 每层至多 1 文件 + Bloom） | 较高（同层存在多个重叠大文件） |
| **写放大（WA）** | 中等（局部改整页刷） | 较高（约 10x~30x，同层超标即向下归并） | **低**（约 4x~10x，攒够一批再合并） |
| **空间放大（SA）** | 中等（页内预留与碎片约 25%~35%） | **极低**（约 1.11x，90% 有效数据在最底层） | 较高（归并时需预留近 50% 空闲磁盘） |
| **最佳适用边界** | 读多写少、要求低延迟抖动的交易主库 | 高并发写、高压缩率 KV 存储、分布式底座 | 海量监控指标、日志流等纯写密集型场景 |

> [!note]- 🔎 进阶拓展：布隆过滤器极值公式、Write Stall 抖动与键值分离（Titan）
> - **最优哈希数数学推导**：设每个 Key 分摊 $b = m/n$ 比特（RocksDB 标准推荐 `b = 10`），令假阳性率对 $k$ 求导得最优哈希次数 $k_{\text{opt}} = b \ln 2 \approx 6.93 \rightarrow 7$，此时误判率 $p \approx (1 - e^{-\ln 2})^7 \approx 0.82\%$，每 Key 仅占 1.25 字节！
> - **Write Stall（写停顿）**：当前台写入长期快于后台 Flush/Compaction（例如 L0 文件数堆积到 `level0_slowdown_writes_trigger = 20` 或 `stop_trigger = 36`），RocksDB 会主动限速甚至挂起前台写线程，避免 L0 爆炸拖死所有读请求。
> - **WiscKey Titan 键值分离**：若 Value 是 64KB 的大 JSON，每次 Compaction 把 Value 跟着 Key 反复读写十几次会迅速写穿 SSD。键值分离把大 Value 顺序存入独立的 **Blob File**，LSM-Tree 里只存几十字节的 `Key -> (blob_file_id, offset)` 索引，可将写放大直接砍掉 80% 以上。

---

## 本章用到的头文件、API 与命令参数

> [!note] 本章 `MiniLSM` 实验为纯标准库内存引擎。通用 `std::map` `std::vector` `std::move` `assert` 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

### `std::erase_if`（C++20）

在 Compaction 阶段按谓词原地清理全部墓碑记录：

```cpp
#include <map>

std::erase_if(merged, [](const auto& kv) { return kv.second.tombstone; }); // C++20
```

- 版本差异：**C++17 无 `std::erase_if`**，需改写为 `for (auto it = merged.begin(); it != merged.end(); ) { if (it->second.tombstone) it = merged.erase(it); else ++it; }`。

### `std::optional` 与 `std::string_view`（C++17）

- `std::optional<std::string>`（`<optional>` C++17）：区分“查到空字符串”与“键不存在或已被墓碑删除”（`std::nullopt`）。遇 `tombstone == true` 必须立刻 `return std::nullopt`，绝不能 `continue`，否则老 SSTable 旧值会“诈尸”。
- `std::string_view`（`<string_view>` C++17）：零拷贝接收键或阶段标签；计算 FNV-1a 字节哈希时遍历 `unsigned char c : s` 防止负值符号扩展。
- 位运算与容器：`std::vector::rbegin()` `rend()` 保证点查从最新 SSTable 开始；位图 `bits_` 用 `pos >> 3` 定位字节、`pos & 7` 定位比特。

### 本章编译与运行命令

```bash
mkdir -p ~/cs-lab/db-04 && cd ~/cs-lab/db-04
g++ -std=c++20 -O2 -Wall -Wextra db04_lsm.cpp -o db04_lsm
./db04_lsm
```

- **`-std=c++20` 必需**（因调用了 `std::erase_if`）。运行后核对 `BloomSkips=2` 与 `TotalEntries: 6 -> 3`。

---

## 三、动手实践：分步拆解与可运行实验

下面我们用标准 C++20 从零搭建一个约 130 行的迷你存储引擎 `MiniLSM`，完整包含**位压缩双哈希布隆过滤器**、**MemTable 自动 Flush**、**墓碑删除截断**与**最底层 Compaction 物理回收**。我们先逐个模块讲透设计细节，再拼装运行。

### 3.1 核心模块逐段拆解

#### 模块 1：位压缩双哈希布隆过滤器（`BloomFilter`）

很多初学者用 `std::vector<uint8_t>` 时一个元素只存 1 个布尔值，白白浪费 7/8 的内存。生产级实现必须用位运算把 8 个布尔位塞进 1 个字节：

```cpp
void Add(std::string_view key) {
    uint64_t h1 = Fnv1a(key, 0x9e3779b9ULL);
    uint64_t h2 = Fnv1a(key, 0x85ebca6bULL) | 1ULL; // 强制奇数步长，保证与 2^n 长度互质
    for (size_t i = 0; i < k_; ++i) {
        size_t pos = static_cast<size_t>((h1 + i * h2) % m_);
        bits_[pos >> 3] |= static_cast<uint8_t>(1u << (pos & 7));
    }
}
```

- `pos >> 3` 等价于 `pos / 8`，定位目标比特落在第几个字节。
- `pos & 7` 等价于 `pos % 8`，算出字节内的比特偏移（0~7），用按位或 `|=` 把该位置 `1`，绝不干扰同字节的其余 7 位。

#### 模块 2：倒序点查与“防诈尸”墓碑截断（`MiniLSM::Get`）

查询时为什么一旦遇到 `tombstone == true` 必须**立刻 `return std::nullopt`**，而不能 `continue` 跳过继续往后找？

```cpp
for (auto it = sstables_.rbegin(); it != sstables_.rend(); ++it) { // 从最新 SSTable 往最旧扫
    if (!it->bloom.MayContain(k)) {
        ++bloom_skips_;
        continue; // Bloom 说不在，100% 不在本文件，省掉一次读盘！
    }
    ++disk_reads_;
    if (auto dit = it->data.find(k); dit != it->data.end()) {
        // 命中最新记录：若是墓碑说明已被删除，必须当场截断返回空，绝不能继续去老文件翻旧值！
        return dit->second.tombstone ? std::nullopt : std::optional<std::string>(dit->second.val);
    }
}
```

- 如果这里误写成 `continue`，更老的 `SST #1` 里躺着的未清理旧值就会被翻出来返回给用户，造成严重的**已删数据复活（诈尸）Bug**！

#### 模块 3：多路归并 Compaction 与最底层墓碑清理（`CompactAllToBottom`）

当后台把所有 SSTable 归并到最底层时，同一个 Key 只保留最新文件里的版本，且因为底下再无更老文件，墓碑终于可以安全销毁：

```cpp
void CompactAllToBottom() {
    std::map<std::string, Entry> merged;
    // 从旧到新遍历，新版本自然覆盖旧版本（等价于多路归并保留最大 sequence）
    for (const auto& sst : sstables_) {
        for (const auto& [k, entry] : sst.data) merged[k] = entry;
    }
    // 因为已归并到最底层（底下没有任何旧 SSTable），所有墓碑使命完成，彻底物理移除！
    std::erase_if(merged, [](const auto& kv) { return kv.second.tombstone; });
    sstables_.clear();
    if (!merged.empty()) sstables_.emplace_back(next_sst_id_++, std::move(merged));
}
```

### 3.2 完整可运行源码（`db04_lsm.cpp`）

将以下完整源码保存为 `db04_lsm.cpp`：

```cpp
#include <cassert>
#include <cstdint>
#include <iostream>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

class BloomFilter {
    size_t m_, k_;
    std::vector<uint8_t> bits_;
    static uint64_t Fnv1a(std::string_view s, uint64_t seed) {
        uint64_t h = 14695981039346656037ULL ^ seed;
        for (unsigned char c : s) { h ^= c; h *= 1099511628211ULL; }
        return h;
    }
public:
    BloomFilter(size_t m_bits, size_t k_hashes)
        : m_(m_bits), k_(k_hashes), bits_((m_bits + 7) / 8, 0) {
        assert(m_bits > 0 && k_hashes > 0);
    }
    void Add(std::string_view key) {
        uint64_t h1 = Fnv1a(key, 0x9e3779b9ULL);
        uint64_t h2 = Fnv1a(key, 0x85ebca6bULL) | 1ULL;
        for (size_t i = 0; i < k_; ++i) {
            size_t pos = static_cast<size_t>((h1 + i * h2) % m_);
            bits_[pos >> 3] |= static_cast<uint8_t>(1u << (pos & 7));
        }
    }
    bool MayContain(std::string_view key) const {
        uint64_t h1 = Fnv1a(key, 0x9e3779b9ULL);
        uint64_t h2 = Fnv1a(key, 0x85ebca6bULL) | 1ULL;
        for (size_t i = 0; i < k_; ++i) {
            size_t pos = static_cast<size_t>((h1 + i * h2) % m_);
            if (!(bits_[pos >> 3] & (1u << (pos & 7)))) return false;
        }
        return true;
    }
};

struct Entry { std::string val; bool tombstone = false; };

struct SSTable {
    int id;
    std::map<std::string, Entry> data;
    BloomFilter bloom;
    SSTable(int id_, std::map<std::string, Entry> d)
        : id(id_), data(std::move(d)), bloom(256, 5) {
        for (const auto& [k, _] : data) bloom.Add(k);
    }
};

class MiniLSM {
    static constexpr size_t MEM_LIMIT = 3;
    std::map<std::string, Entry> memtable_;
    std::vector<SSTable> sstables_;
    int next_sst_id_ = 1, disk_reads_ = 0, bloom_skips_ = 0;

    void Flush() {
        sstables_.emplace_back(next_sst_id_++, std::move(memtable_));
        memtable_.clear();
    }
public:
    void Put(const std::string& k, const std::string& v) {
        memtable_[k] = Entry{v, false};
        if (memtable_.size() >= MEM_LIMIT) Flush();
    }
    void Delete(const std::string& k) {
        memtable_[k] = Entry{"", true};
        if (memtable_.size() >= MEM_LIMIT) Flush();
    }
    std::optional<std::string> Get(const std::string& k) {
        if (auto it = memtable_.find(k); it != memtable_.end())
            return it->second.tombstone ? std::nullopt : std::optional<std::string>(it->second.val);
        for (auto it = sstables_.rbegin(); it != sstables_.rend(); ++it) {
            if (!it->bloom.MayContain(k)) { ++bloom_skips_; continue; }
            ++disk_reads_;
            if (auto dit = it->data.find(k); dit != it->data.end())
                return dit->second.tombstone ? std::nullopt : std::optional<std::string>(dit->second.val);
        }
        return std::nullopt;
    }
    void CompactAllToBottom() {
        std::map<std::string, Entry> merged;
        for (const auto& sst : sstables_)
            for (const auto& [k, entry] : sst.data) merged[k] = entry;
        std::erase_if(merged, [](const auto& kv) { return kv.second.tombstone; });
        sstables_.clear();
        if (!merged.empty()) sstables_.emplace_back(next_sst_id_++, std::move(merged));
    }
    void PrintStats(std::string_view stage) const {
        size_t total_entries = 0;
        for (const auto& s : sstables_) total_entries += s.data.size();
        std::cout << "[" << stage << "] SSTables=" << sstables_.size()
                  << " | TotalEntries=" << total_entries << " | DiskReads=" << disk_reads_
                  << " | BloomSkips=" << bloom_skips_ << "\n";
    }
};

int main() {
    MiniLSM db;
    // 第 1 批凑满 3 条刷盘 -> SST #1: {k1: v1_old, k2: v2, k3: v3}
    db.Put("k1", "v1_old"); db.Put("k2", "v2"); db.Put("k3", "v3");
    // 第 2 批凑满 3 条刷盘 -> SST #2: {k1: v1_new, k2: <墓碑>, k4: v4}
    db.Put("k1", "v1_new"); db.Delete("k2"); db.Put("k4", "v4");

    auto show = [&](const std::string& k) {
        auto r = db.Get(k);
        std::cout << "Get(" << k << ") => " << (r ? *r : "<NOT_FOUND>") << "\n";
    };
    show("k1");       // 命中较新的 SST #2，返回 v1_new (DiskReads=1)
    show("k2");       // 命中 SST #2 里的墓碑，当场截断返回 NOT_FOUND (DiskReads=2)
    show("missing");  // 被 SST #2 与 SST #1 的布隆过滤器连续拦截 (BloomSkips=2, 0次读盘!)
    db.PrintStats("Before Compaction");

    db.CompactAllToBottom();
    db.PrintStats("After  Compaction"); // 旧版 v1_old 与 k2 墓碑及旧值全部物理清除，只剩 3 条有效记录
    return 0;
}
```

### 3.3 分步命令执行与输出解读

#### 步骤 1：创建独立实验目录并进入工作区

```bash
mkdir -p ~/cs-lab/db-04 && cd ~/cs-lab/db-04
```

- **参数与符号解释**：
  - `mkdir -p`：递归创建多层目录；如果父目录 `~/cs-lab` 不存在会自动补建，若目录已存在也不会报错。
  - `~`：代表当前 Linux 用户的家目录（如 `/home/ubuntu`）。
  - `&&`：逻辑与连接符，只有前一条 `mkdir` 成功返回 `0` 时，才会执行后面的 `cd` 切换目录。
- **预期结果**：无报错输出，终端当前路径切换至 `~/cs-lab/db-04`，在此目录下创建好 `db04_lsm.cpp`。

#### 步骤 2：使用 C++20 标准与严格告警编译源码

```bash
g++ -std=c++20 -O2 -Wall -Wextra db04_lsm.cpp -o db04_lsm
```

- **参数逐个解释**：
  - `-std=c++20`：启用 C++20 标准（代码中用到了 C++20 的 `std::erase_if` 和 `std::string_view`）。
  - `-O2`：开启二级编译器优化，贴近真实存储引擎发布态的位运算与内联性能。
  - `-Wall -Wextra`：开启常规与额外编译期警告，帮你提前揪出无符号整数溢出或未使用变量等隐患。
  - `-o db04_lsm`：指定输出的二进制可执行文件名为 `db04_lsm`（若省略则默认生成 `a.out`）。
- **预期结果**：终端静默返回（0 Error, 0 Warning），当前目录下多出可执行文件 `db04_lsm`。

#### 步骤 3：运行迷你 LSM 引擎并核对各项观测指标

```bash
./db04_lsm
```

- **符号解释**：`./` 显式告诉 Shell 在**当前目录**查找并执行 `db04_lsm`，防止与系统环境变量 `$PATH` 中的同名命令混淆。
- **预期输出**：

```text
Get(k1) => v1_new
Get(k2) => <NOT_FOUND>
Get(missing) => <NOT_FOUND>
[Before Compaction] SSTables=2 | TotalEntries=6 | DiskReads=2 | BloomSkips=2
[After  Compaction] SSTables=1 | TotalEntries=3 | DiskReads=2 | BloomSkips=2
```

- **输出关键字段逐行解读**：
  1. `Get(k1) => v1_new`：倒序先查最新的 `SST #2` 直接命中新版，不再去翻老 `SST #1`，消耗 `1` 次读盘。
  2. `Get(k2) => <NOT_FOUND>`：在 `SST #2` 撞见墓碑立即截断返回，成功屏蔽了 `SST #1` 里的旧值 `v2`。
  3. `BloomSkips=2`：查 `missing` 时，`SST #2` 和 `SST #1` 的布隆过滤器全部返回 `false`，`DiskReads` 保持 `2` 纹丝不动，实现了 **0 次无效读盘**！
  4. `TotalEntries: 6 -> 3`：归并前两份文件共躺着 6 条记录（含覆盖旧值与墓碑）；归并后合并为 1 个干净的 SSTable，仅保留 `k1`、`k3`、`k4` 三条存活数据，释放了一半物理空间。

### 3.4 动手微实验：改一行亲眼验证反例

1. **验证无布隆过滤器的读放大**：把 `Get()` 中 `if (!it->bloom.MayContain(k))` 那 4 行注释掉重新编译运行，观察 `DiskReads` 从 `2` 飙升至 `4`（每次空查被迫翻遍所有 SSTable）。
2. **验证墓碑未截断的“诈尸”事故**：把 `Get()` 返回语句改为 `if (dit->second.tombstone) continue; return dit->second.val;`，重跑会看到明明已 `Delete("k2")`，查询却诡异吐出了旧值 `v2`！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：未配置 BlockBasedTable 布隆过滤器，随机空查打满磁盘 IOPS

```cpp
// ❌ 错误写法：filter_policy 为空，每次查不存在的 Key 都要读盘穿透多层 SSTable
table_opts.filter_policy = nullptr;
// ✅ 正确写法：配置 10 bits/key 的布隆过滤器，拦截超 99% 的无效磁盘读
table_opts.filter_policy.reset(rocksdb::NewBloomFilterPolicy(10, false));
```

- **原因说明**：线上防重校验、缓存未命中回源等场景存在大量“Key 不存在”的点查；不挂布隆过滤器会让读放大直接乘以文件层数。

### 4.2 踩坑 2：用百万次单点 `Delete` 清理过期分区，引发“墓碑海啸”

```cpp
// ❌ 错误写法：逐条点删会在 L0/L1 堆积数百万个点墓碑，导致后续范围扫描 Seek() 卡死在跳过墓碑上
for (const auto& key : expired_day_keys) db->Delete(rocksdb::WriteOptions(), key);
// ✅ 正确写法：改用 DeleteRange 写入单条范围墓碑 [start_key, end_key)，O(1) 标记整片过期区间
db->DeleteRange(rocksdb::WriteOptions(), db->DefaultColumnFamily(), "2026-01-01:", "2026-01-02:");
```

- **原因说明**：LSM-Tree 的 `Iterator::Seek()` 遇到点墓碑不能停，必须逐条读取并跳过；当连续几十万个已删 Key 尚未归并到底层时，一次普通的 `LIMIT 10` 范围扫描会退化成秒级慢查询。

### 4.3 踩坑 3：非最底层 Compaction 提前丢弃墓碑，导致旧数据“诈尸”

```cpp
// ❌ 错误写法：在 L1 -> L2 中间层归并时看见墓碑就直接丢弃（L3/L4 里可能还躺着更早的老版本！）
if (entry.tombstone && target_level >= 2) continue;
// ✅ 正确写法：仅当归并到达最底层且无活跃旧快照引用时，才物理清理墓碑
if (entry.tombstone && is_bottommost_level && entry.seq < earliest_snapshot_seq) continue;
```

- **原因说明**：墓碑的职责是“遮住底下更老的版本”以及“服务可能正在读取删除前状态的 MVCC 快照”；在这两个条件同时解除前，墓碑必须原样保留并随 Compaction 一路下沉。

---

## 五、自测与面试追问

1. **为什么标准布隆过滤器不支持 `Delete(key)`？如果业务硬性要求支持删除，应该换什么数据结构？**
2. **为什么 LSM-Tree 做前缀范围扫描（如查 `"order:9527:*"`）时，传统的全 Key 布隆过滤器完全派不上用场？RocksDB 怎么解决？**
3. **存储引擎选型题：核心账务交易表 vs 用户行为埋点日志库，分别该选 InnoDB（B+ 树）还是 RocksDB（LSM-Tree）？为什么？**

> [!tip]- 💡 点击查看解析
> 1. **位共享冲突**：不同 Key 的哈希位置可能重叠在同一个比特位上。如果删除 `KeyA` 时把它的 $k$ 个比特位清零，可能顺手把恰好共用某一位的 `KeyB` 也抹成 `0`，导致查 `KeyB` 出现致命的**假阴性（明明存在却说不存在）**。需要删除时可改用 **Counting Bloom Filter**（每位扩成 4-bit 计数器，内存涨 4 倍）或更省空间的 **Cuckoo Filter（布谷鸟过滤器）**（存短指纹，支持动态增删且高负载下查询更快）。
> 2. **前缀布隆过滤器（Prefix Bloom Filter）**：哈希函数具有雪崩效应，不知道完整后缀就算不出 `"order:9527:001"` 的哈希值，无法查全 Key 过滤器。RocksDB 支持配置 `prefix_extractor`（如提取前 11 字节 `"order:9527:"`）：写入时把固定前缀也灌入专属 Prefix Bloom，做前缀 `Seek()` 时先问过滤器该 SSTable 是否包含此前缀，没有就直接整文件跳过。
> 3. **账务交易表选 InnoDB（B+ 树）**：读写均衡且高频原地修改单行余额，对 P99 读延迟毛刺极度敏感（不能容忍 Compaction 引发的 Write Stall 抖动）。**埋点日志库选 RocksDB（LSM-Tree）**：典型写多读少、持续高吞吐写入，且历史冷数据居多，LSM 的顺序写吞吐与块级高压缩率能大幅节省 SSD 采购成本。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] LSM-Tree 的写入和读取大致经过哪些组件？为什么它写吞吐极高？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：写请求先**顺序追加写 WAL**（防崩溃丢失），再写入内存有序结构 **MemTable**（如跳表）；写满后转为只读并**顺序刷盘生成不可变的 SSTable**；后台定期执行 **Compaction（归并压缩）**。读请求则按新到旧依次查 MemTable → 不可变 MemTable → 各层 SSTable。
> - **原理解释**：LSM-Tree 彻底把磁盘上的“随机原地更新”改造成了“**纯顺序追加写**”，消除了 B+ 树原地更新导致的大量随机写 I/O 和页分裂，因此非常适合写密集场景（如日志、监控指标、RocksDB LevelDB 底层）。
> - **常见误区**：误以为“数据先写进内存 MemTable，所以 LSM-Tree 断电就会丢刚写入的数据”。只要开启了 WAL 顺序落盘，崩溃重启时就能重放 WAL 恢复未刷盘的 MemTable。

### 2. [基础必答] 什么是 LSM-Tree 中的“读放大”“写放大”“空间放大”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**读放大**是读 1 条数据可能要查多个 SSTable 文件；**写放大**是 1 字节用户写入因多层 Compaction 被反复读写多倍字节；**空间放大**是历史覆盖版本和未清理的墓碑导致磁盘占用大于实际有效数据量。
> - **原理解释**：这三个指标通常互相牵制（著名的 RUM 猜想）。例如更激进的 Compaction（如 Leveled 策略）能降低读放大和空间放大，但会推高后台写放大；更宽松的 Compaction（如 Tiered 策略）写放大较低，但读和空间开销增大。
> - **常见误区**：只记“LSM-Tree 写快读慢”，却忽略了后台 Compaction 吃满磁盘带宽时会拖慢前台写入（触发 Write Stall 写停顿）。

### 3. [机制追问] LSM-Tree 中既然 SSTable 是磁盘上**不可变（Immutable）**的文件，那 `Delete` 和 `Update` 是怎么实现的？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：不原地修改旧文件，而是**追加写入**新记录：`Update` 写一条带更高版本号的新值，`Delete` 写一条特殊的**墓碑标记（Tombstone）**；真正释放旧数据空间要等到后台 Compaction。
> - **原理解释**：因为读取时是从最新层往最老层查，一旦在较新层撞到这个 `key` 的最新值或墓碑标记就立即返回（存在则返回新值，墓碑则返回“不存在”）。只有在 Compaction 合并到最底层、确认更老层里再也没有同名 `key` 时，墓碑和旧值才能被真正丢弃。
> - **常见误区**：误以为 `DELETE` 一个大键后磁盘空间会立刻降下来——在 Compaction 完成之前，该键的旧值依然占着磁盘，甚至大量墓碑还会拖慢范围扫描速度。

### 4. [基础必答] 布隆过滤器（Bloom Filter）的原理是什么？它说“存在”和说“不存在”哪个是 100% 确定的？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：布隆过滤器由一个**二进制位数组**和 **$k$ 个哈希函数**组成；它说**“一定不存在”是 100% 确定**的，说**“可能存在”允许有小概率假阳性（误判）**。
> - **原理解释**：插入键时，用 $k$ 个哈希函数算出 $k$ 个下标并全部置为 `1`。查询时检查这 $k$ 个位：只要有**任意一位是 `0`**，说明该键绝对没插入过；如果全为 `1`，可能是该键真的存在，也可能是其他多个键的哈希位置恰好凑齐了这几个 `1`。在 LSM-Tree 中，它能帮引擎瞬间跳过绝不包含目标键的 SSTable 文件，极大压低读放大。
> - **常见误区**：把假阳性（False Positive）和假阴性（False Negative）记反——标准布隆过滤器**绝不会漏判真正存在的数据**。

### 5. [易混辨析] 布隆过滤器能用来做“缓存穿透”防护吗？相比在 Redis 里缓存空值有什么优缺点？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**可以**。海量完全不同的恶意不存在键会把“缓存空值”撑爆内存，而布隆过滤器**只占极小比特位空间**；但它的缺点是**不支持直接删除**、存在小概率误放行，且数据变更后需重建或配合其他机制。
> - **原理解释**：如果要拦 1 亿个合法 ID，布隆过滤器在 1% 误判率下只需约百兆级别内存；而把 1 亿个不存在的随机查询串全塞进缓存当空值则会浪费大量内存。工程上经常将两者结合：布隆过滤器挡住绝大部分非法请求，少量误判或合法但暂为空的键再由短过期时间的空值缓存兜底。
> - **常见误区**：以为把布隆过滤器放在数据库前面后，就能省掉数据写入时的同步更新——新数据插入数据库时必须同步写入布隆过滤器，否则合法新用户会被永久拦在外面。

## 六、本课通关打卡

- [ ] 我能完整画出 `WAL -> MemTable -> Immutable -> L0 -> L1+` 的流转路径，并讲清为什么 L0 文件 Key 重叠而 L1+ 不重叠。
- [ ] 我已独立编译运行 `db04_lsm.cpp`，验证了布隆过滤器的 0 读盘拦截、墓碑截断防诈尸以及最底层 Compaction 空间回收。
- [ ] 我能结合读放大、写放大、空间放大（RUM 三角），清晰对比 B+ 树、Leveled LSM 与 Size-Tiered LSM 的适用边界。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[DB-03_B+树分裂合并聚簇索引与最左前缀]]
- **下一课**：[[DB-05_事务ACID隔离级别与MVCC_ReadView]]
- **进度打勾**：[[00_学习总控台(MOC)#09. 存储与数据库系统（6 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

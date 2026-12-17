---
id: DB-05
title: "事务 ACID、SQL 隔离级别与 MVCC ReadView 底层实现"
aliases:
  - DB-05
  - 事务隔离级别与MVCC
  - InnoDB ReadView与Undo链
module: "09_存储与数据库系统(CMU_15-445与DDIA核心)"
source_books:
  - "CMU 15-445 Database Systems (Andy Pavlo) — Lec 18 Multi-Version Concurrency Control"
  - "Designing Data-Intensive Applications (DDIA) — Ch.7 Transactions"
prerequisites:
  - "[[DB-03_B+树分裂合并聚簇索引与最左前缀]]"
  - "[[OS-06_死锁四大条件与锁序破环防线]]"
status: todo
estimated_minutes: 55
tags:
  - database
  - transaction
  - mvcc
  - innodb
  - ddia
---

# DB-05：事务 ACID、SQL 隔离级别与 MVCC ReadView 底层实现

> [!abstract] 🧭 本课定位
> 学完本课，你能讲透 ACID 四大特性的底层日志分工，用 4 条黄金法则手推 **InnoDB ReadView 可见性**，看穿 RC 与 RR 只差一行代码的真相，并在工程中精准防住**丢失更新**与**写偏斜（Write Skew）**。
> - **上一课**：[[DB-04_LSM-Tree_MemTable_SSTable与布隆过滤器]] ｜ **下一课**：[[DB-06_两阶段锁2PL死锁检测与WAL_ARIES恢复]]
> - **跨学科联动**：[[OS-06_死锁四大条件与锁序破环防线]]（并发互斥与锁竞争）

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 只靠读写锁做隔离，线上数据库会发生什么？

假设我们只用最传统的读写互斥锁（读加共享 S 锁、写加排他 X 锁，读写互斥）来保护银行账户表。只要财务系统跑一条耗时 20 秒的全表对账 `SELECT`，整张表所有行都会挂上 S 锁；这 20 秒内，线上成千上万笔用户充值扣款 `UPDATE` 因为拿不到 X 锁全部排队卡死，瞬间打满数据库连接池！

反过来，如果某个写事务改了一行余额还没来得及提交，所有扫过这一行的普通查询也得停下来干等。现代高并发 OLTP 数据库必须达成一个看似矛盾的目标：**既不能读到别人未提交的脏数据，又要做到“读不阻塞写、写不阻塞读”**。

### 1.2 ACID 底层分工与 MVCC 的破局直觉

在拆解并发控制前，必须先理清事务 **ACID** 四大承诺在存储引擎内部到底由谁负责实现：

- **A（Atomicity，原子性）**：事务要么全成功、要么全回滚——靠 **Undo Log（回滚日志）** 记录修改前的旧镜像，失败时逆向回放。
- **D（Durability，持久性）**：一旦返回 Commit 成功，断电也不丢数据——靠 **Redo Log（重做日志 / WAL）** 顺序刷盘兜底。
- **I（Isolation，隔离性）**：并发事务互不干扰——“写与写”互斥靠**行锁**，而“读与写”无锁并行靠 **MVCC（多版本并发控制）**。
- **C（Consistency，一致性）**：例如转账前后总金额守恒——它是 A + I + D 三者协同，配合业务层合法性约束共同维护的**最终不变量**。

**MVCC 的核心直觉**就像“**保留历次底稿的在线文档**”：写事务修改一行时，把旧值留在 **Undo Log 版本链**里，在最新行盖上自己的事务号；读事务（普通 `SELECT`）完全不加锁，只需在开读瞬间拍一张**活跃事务快照（ReadView）**，顺着版本链往回翻，找到第一份“拍照前就已经提交（或是我自己写的）”历史底稿直接读走即可。

> [!summary] ⚡ 核心结论
> 1. **MVCC 三大支柱**：每行隐藏列 `DB_TRX_ID`（最新写事务号）+ `DB_ROLL_PTR`（指向 Undo 历史链的回滚指针）+ 一致性视图 **ReadView**。
> 2. **链头最新设计**：InnoDB 永远把最新版本放在聚簇索引页内，旧版本挂在 Undo 链后方，保证 95% 以上读最新数据的请求 $O(1)$ 命中。
> 3. **RC 与 RR 只差拍照时机**：**RC（读已提交）**在每条普通 `SELECT` 前都重拍一张新 ReadView；**RR（可重复读）**仅在事务首条快照读时拍一次并全程复用。
> 4. **快照读不能直接当写条件**：普通 `SELECT` 不加锁且读历史快照，基于它做“先查后改”会引发**超卖（丢失更新）**与**写偏斜（Write Skew）**，写路径必须用 `FOR UPDATE` 当前读或原子条件更新。

---

## 二、核心原理分步讲透

### 2.1 聚簇索引隐藏列与 Undo Log 版本链

在 InnoDB 聚簇索引的每一行物理记录里，除了你定义的业务列，引擎还悄悄塞入了关键隐藏列：

- **`DB_TRX_ID`（6 Bytes）**：最后一次插入或修改这行数据的事务 ID（单调递增分配）。
- **`DB_ROLL_PTR`（7 Bytes）**：回滚指针，指向 Undo Log 表空间里该行的**上一个旧版本**；旧版本里同样带有当时的 `trx_id` 和更老的 `roll_ptr`，串成一条从新到旧的单向链表。
- **删除标记（`deleted_flag`）**：执行 `DELETE` 时并不会立刻抹掉物理字节，而是原地生成一个把 `deleted_flag` 标为 `1` 的新版本，否则老事务顺着版本链就没法回溯删除前的旧值了。

```mermaid
flowchart TD
    HEAD["聚簇索引页最新行: balance=500, trx_id=103"] -->|"DB_ROLL_PTR"| U1["Undo 版本 1: balance=800, trx_id=101"]
    U1 -->|"roll_ptr"| U2["Undo 版本 2: balance=1000, trx_id=90, roll_ptr=NULL"]
```

### 2.2 ReadView 四大水位字段与可见性决策树

当一个事务发起快照读拍下 `ReadView` 时，引擎会在微秒内记录以下 4 个核心快照元数据：

1. **`creator_trx_id`**：拍下这张 ReadView 的事务自身 ID（若是尚未执行过写操作的纯只读事务，默认为 `0`）。
2. **`m_ids`（活跃读写事务集）**：拍照**那一瞬间**，全库所有**已经开启但尚未 `COMMIT` 或 `ROLLBACK`** 的读写事务 ID 列表。
3. **`min_trx_id`（低水位）**：`m_ids` 里的最小事务 ID。凡是 `trx_id < min_trx_id` 的事务，说明拍照前早就全部提交了，**100% 可见**。
4. **`max_trx_id`（高水位）**：拍照瞬间系统**下一个即将分配**的全局事务 ID（注意：它不一定是 `m_ids` 最大值 + 1，因为更大号的事务可能刚抢先提交了）。凡是 `trx_id >= max_trx_id` 的事务，全是拍照之后才诞生的新事务，**100% 不可见**。

顺着版本链从头往后检查每个节点的 `trx_id` 时，严格按下面 4 步决策树判定：

```mermaid
flowchart TD
    S["取出当前版本节点的 trx_id"] --> R1{"1. trx_id == creator_trx_id ?"}
    R1 -- "是 (我自己刚改的)" --> OK["可见! 直接返回该版本数据"]
    R1 -- "否" --> R2{"2. trx_id < min_trx_id ?"}
    R2 -- "是 (拍照前早已提交)" --> OK
    R2 -- "否" --> R3{"3. trx_id >= max_trx_id ?"}
    R3 -- "是 (拍照后才开启的未来事务)" --> NEXT["不可见 -> 沿 DB_ROLL_PTR 取上一旧版本"]
    R3 -- "否 (落在 [min, max) 区间)" --> R4{"4. trx_id 在活跃集 m_ids 中吗?"}
    R4 -- "在 m_ids 中 (拍照时尚未提交)" --> NEXT
    R4 -- "不在 m_ids 中 (拍照前已抢先提交)" --> OK
    NEXT --> S
```

用一组真实数字带你亲手推演一遍：假设当前读事务为 `102`，拍照瞬间事务 `90` 和 `103` 已提交，事务 `101` 和 `102` 正在运行未提交，系统下一个待分配 ID 为 `104`。此时拍下的 ReadView 为：`creator=102, m_ids={101, 102}, min_trx_id=101, max_trx_id=104`：

| 遇到的版本 `trx_id` | 走哪条规则判定 | 判定结果与物理原因 |
| :--- | :--- | :--- |
| **`trx_id = 105`** | 命中规则 3（`105 >= 104`） | **不可见**：拍照后才新开的事务，哪怕它此刻已光速提交也不能看，顺指针往回翻 |
| **`trx_id = 103`** | 落在 `[101, 104)`，查规则 4 不在 `m_ids` | **可见**：虽然 `103 > 101`，但它在拍照前已抢先提交了，直接返回！ |
| **`trx_id = 101`** | 落在 `[101, 104)`，查规则 4 在 `m_ids` 中 | **不可见**：拍照那一刻 `101` 还没提交（即使后来提交了对本快照也不可见），继续往回翻 |
| **`trx_id = 90`** | 命中规则 2（`90 < 101`） | **可见**：比全场最老的未提交事务还早，肯定早已提交，安全返回！ |

### 2.3 RC vs RR 的本质区别，以及“快照读”与“当前读”

很多同学背了很久隔离级别，却不知道 InnoDB 代码里 **RC（读已提交）** 与 **RR（可重复读）** 的核心区别仅仅是 **`CreateReadView()` 的调用频率**：

- **Read Committed (RC)**：事务里**每一次**执行普通 `SELECT` 时，都会重新生成一张全新的 `ReadView`。如果别的事务在两次查询之间提交了修改，第二次新拍的 `m_ids` 里就没有它了，你立刻就能读到新值（所以会出现“不可重复读”）。
- **Repeatable Read (RR)**：只在事务内**第一次**执行普通 `SELECT` 时生成一张 `ReadView`，直到本事务 `COMMIT` 前一直复用这张老快照（注意：`BEGIN` 语句本身并不会立刻拍快照，第一条 `SELECT` 才拍！）。

同时必须严格区分 InnoDB 的两套读取通道：

1. **快照读（Snapshot Read）**：普通不带锁的 `SELECT ...`。只读 ReadView 历史版本，不加任何锁，也绝不会被写锁阻塞。
2. **当前读（Current Read）**：`SELECT ... FOR UPDATE`、`SELECT ... FOR SHARE` 以及所有的 `UPDATE`、`DELETE`、`INSERT`。它们**无视老 ReadView，强制读取聚簇索引上最新已提交的物理版本并加锁**！因为修改操作如果基于过期的历史快照去算新值，就会把别人刚刚提交的数据直接覆盖抹掉。

### 2.4 四大隔离级别与写偏斜（Write Skew）边界全景

| SQL 隔离级别 | 脏读 | 不可重复读 | 幻读（新插入行） | 写偏斜（Write Skew） | InnoDB 底层实现机制 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Read Uncommitted** | 可能 | 可能 | 可能 | 可能 | 不建 ReadView，直接裸读最新物理页（生产禁用） |
| **Read Committed (RC)** | **杜绝** | 可能 | 可能 | 可能 | 每条 `SELECT` 新拍 ReadView + 仅锁命中的记录行锁 |
| **Repeatable Read (RR)** | **杜绝** | **杜绝** | 快照读靠旧视图杜绝；当前读靠 **Next-Key Lock** | **可能发生！** | 首次 `SELECT` 拍一次 ReadView 复用 + 记录锁与间隙锁 |
| **Serializable** | **杜绝** | **杜绝** | **杜绝** | **杜绝** | InnoDB 把普通 `SELECT` 自动退化升级为加共享锁 `FOR SHARE` |

**为什么 RR 防不住写偏斜（Write Skew）？** 设想医院规定“每晚至少留 1 名医生值班”，当前 Alice 和 Bob 都在岗（共 2 人）。两人同时开启 RR 事务执行 `SELECT count(*) FROM doctors WHERE on_call = true`，都读到快照 `2 >= 2`，认为自己请假后还剩对方 1 人，于是 Alice 执行 `UPDATE ... WHERE name='Alice'`，Bob 执行 `UPDATE ... WHERE name='Bob'`。因为两人改的是**互不重叠的两行**，行锁完全不冲突，双双提交成功，结果当晚值班医生变成了 `0` 人！

> [!note]- 🔎 进阶拓展：长事务拖爆 Undo 表空间与 InnoDB vs PostgreSQL 路线之争
> - **为什么大厂 DBA 最怕 RR 长事务？** 如果一个 RR 事务拍下 ReadView 后挂着不提交，后台 Purge 线程为了保证它随时能顺着 `DB_ROLL_PTR` 回溯，**不敢物理清理这期间全库产生的任何关联 Undo Log**，导致 `History list length` 从几百飙升到百万级，磁盘空间暴涨且全库查询因链条过长而变慢。这也正是许多互联网大厂把 MySQL 默认隔离级别从 RR 调低为 **RC** 的核心原因之一（另一原因是 RC 大幅减少了 Gap Lock 间隙死锁）。
> - **InnoDB vs PostgreSQL 的 MVCC 物理布局对比**：InnoDB 采用“主表原地更新最新值 + 旧版本剥离到 Undo 段”，主表紧凑但回滚慢；PostgreSQL 没有独立 Undo 段，每次 `UPDATE` 直接在主表堆页里追加写入一条带 `(xmin, xmax)` 事务区间的新元组，`ROLLBACK` 瞬时完成，但高频更新会导致严重的**表膨胀（Table Bloat）**，极度依赖 `autovacuum` 进程后台清扫死元组。

---

## 三、动手实践：分步拆解与可运行实验

下面我们用约 140 行标准 C++20 编写一个完整的 `MVCCEngine`，不仅一比一还原 **InnoDB ReadView 四步可见性判定**、对比 **RC 与 RR 分叉行为**，还现场复现**医生排班写偏斜（Write Skew）事故**。

### 3.1 核心模块逐段拆解

#### 模块 1：头插法构建单行多版本 Undo 链（`VersionNode`）

为什么每次 `Update` 都要把新节点插在链表头部 `head_`，让旧版本挂在 `prev` 后面？

```cpp
struct VersionNode {
    std::string value;
    uint64_t trx_id;                    // 对应隐藏列 DB_TRX_ID
    std::shared_ptr<VersionNode> prev;  // 对应隐藏列 DB_ROLL_PTR，指向更老的一版
};

void Update(const std::string& key, uint64_t trx_id, const std::string& new_val) {
    rows_[key] = std::make_shared<VersionNode>(VersionNode{new_val, trx_id, rows_[key]});
}
```

- 真实业务中绝大多数事务读的都是最新已提交数据；新版本放链头能让 95% 以上的 `SELECT` 检查第 1 个节点就直接命中返回，只有遇到并发未提交事务或老快照时才需要顺着 `prev` 往后走。

#### 模块 2：ReadView 四步可见性法则（`ReadView::IsVisible`）

仔细观察这 4 条 `if` 判断的先后次序——**第 1 条和第 3 条绝对不能乱动**：

```cpp
bool IsVisible(uint64_t trx_id) const {
    if (trx_id == creator_trx_id) return true; // 规则1: 自写自见（否则自己也在 active_ids 里，连自己改的都看不见！）
    if (trx_id < min_trx_id) return true;      // 规则2: 拍照前早已提交的老事务，直接放行，无需查哈希表
    if (trx_id >= max_trx_id) return false;    // 规则3: 拍照后才开启的新事务，哪怕此刻已提交不在 active_ids 也严禁看见！
    return active_ids.find(trx_id) == active_ids.end(); // 规则4: 落在中间区间，不在未提交黑名单里才可见
}
```

- 如果不小心把规则 3 删掉只留规则 4：一个在拍照后才开启并瞬间提交的事务 `T105`，因为它没出现在旧快照的 `active_ids` 里，就会被误判为“可见”，直接击穿可重复读隔离！

#### 模块 3：无锁快照读回溯（`ReadWithView`）

快照读完全不需要互斥锁，顺着 `cur = cur->prev` 找到第一个 `IsVisible` 返回 `true` 的历史节点即可：

```cpp
std::optional<std::string> ReadWithView(const std::string& key, const ReadView& rv) const {
    auto it = rows_.find(key);
    if (it == rows_.end()) return std::nullopt;
    for (auto cur = it->second; cur != nullptr; cur = cur->prev) {
        if (rv.IsVisible(cur->trx_id)) return cur->value;
    }
    return std::nullopt; // 若遍历到链尾全不可见，说明该行是在本快照之后才首次 INSERT 的
}
```

### 3.2 完整可运行源码（`db05_mvcc.cpp`）

将以下完整源码保存为 `db05_mvcc.cpp`：

```cpp
#include <algorithm>
#include <cassert>
#include <cstdint>
#include <iostream>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>

struct VersionNode {
    std::string value;
    uint64_t trx_id;
    std::shared_ptr<VersionNode> prev;
};

struct ReadView {
    uint64_t creator_trx_id, min_trx_id, max_trx_id;
    std::unordered_set<uint64_t> active_ids;

    bool IsVisible(uint64_t trx_id) const {
        if (trx_id == creator_trx_id) return true;
        if (trx_id < min_trx_id) return true;
        if (trx_id >= max_trx_id) return false;
        return active_ids.find(trx_id) == active_ids.end();
    }
};

class MVCCEngine {
    uint64_t next_trx_id_ = 100;
    std::unordered_set<uint64_t> active_trxs_;
    std::unordered_map<std::string, std::shared_ptr<VersionNode>> rows_;
public:
    uint64_t Begin() {
        uint64_t id = next_trx_id_++;
        active_trxs_.insert(id);
        return id;
    }
    void Commit(uint64_t trx_id) { active_trxs_.erase(trx_id); }
    void Update(const std::string& key, uint64_t trx_id, const std::string& new_val) {
        rows_[key] = std::make_shared<VersionNode>(VersionNode{new_val, trx_id, rows_[key]});
    }
    ReadView CreateReadView(uint64_t creator) const {
        uint64_t min_id = next_trx_id_;
        for (uint64_t id : active_trxs_) min_id = std::min(min_id, id);
        return ReadView{creator, min_id, next_trx_id_, active_trxs_};
    }
    std::optional<std::string> ReadWithView(const std::string& key, const ReadView& rv) const {
        auto it = rows_.find(key);
        if (it == rows_.end()) return std::nullopt;
        for (auto cur = it->second; cur != nullptr; cur = cur->prev)
            if (rv.IsVisible(cur->trx_id)) return cur->value;
        return std::nullopt;
    }
};

int main() {
    MVCCEngine db;
    // === 实验 A：验证防脏读、RC vs RR 可重复读分叉、自写自见 ===
    uint64_t t100 = db.Begin(); db.Update("acct", t100, "1000"); db.Commit(t100);
    uint64_t t101 = db.Begin(); // 并发写事务
    uint64_t t102 = db.Begin(); // 并发读事务
    ReadView rr_view = db.CreateReadView(t102); // RR：首条查询拍一次快照并一直复用

    db.Update("acct", t101, "500_dirty"); // T101 修改但尚未提交
    auto rc_1 = *db.ReadWithView("acct", db.CreateReadView(t102));
    auto rr_1 = *db.ReadWithView("acct", rr_view);
    assert(rc_1 == "1000" && rr_1 == "1000");
    std::cout << "[1. Before T101 Commit] RC=" << rc_1 << " | RR=" << rr_1 << " (均成功拦截脏读)\n";

    db.Update("acct", t101, "200_committed"); db.Commit(t101); // T101 正式提交！
    auto rc_2 = *db.ReadWithView("acct", db.CreateReadView(t102)); // RC 重拍新视图
    auto rr_2 = *db.ReadWithView("acct", rr_view);                 // RR 复用老视图
    assert(rc_2 == "200_committed" && rr_2 == "1000");
    std::cout << "[2. After  T101 Commit] RC=" << rc_2 << " | RR=" << rr_2 << " (RC见新值, RR可重复读)\n";

    db.Update("acct", t102, "999_self"); // T102 自己更新
    std::cout << "[3. After  T102 Update] RR=" << *db.ReadWithView("acct", rr_view) << " (规则1自写自见)\n";
    db.Commit(t102);

    // === 实验 B：复现 RR 快照隔离下的 Write Skew（医生值班写偏斜） ===
    uint64_t init_doc = db.Begin();
    db.Update("doc_alice", init_doc, "ON_CALL"); db.Update("doc_bob", init_doc, "ON_CALL");
    db.Commit(init_doc);

    uint64_t t_alice = db.Begin(), t_bob = db.Begin();
    ReadView rv_alice = db.CreateReadView(t_alice), rv_bob = db.CreateReadView(t_bob);

    // 两人同时查快照，都看到对方处于 ON_CALL（在岗总人数 = 2 >= 1），各自安心修改自己那行请假
    int alice_cnt = (*db.ReadWithView("doc_alice", rv_alice) == "ON_CALL") + (*db.ReadWithView("doc_bob", rv_alice) == "ON_CALL");
    int bob_cnt   = (*db.ReadWithView("doc_alice", rv_bob) == "ON_CALL")   + (*db.ReadWithView("doc_bob", rv_bob) == "ON_CALL");
    if (alice_cnt >= 2) db.Update("doc_alice", t_alice, "OFF");
    if (bob_cnt >= 2)   db.Update("doc_bob",   t_bob,   "OFF");
    db.Commit(t_alice); db.Commit(t_bob);

    ReadView check_rv = db.CreateReadView(0);
    std::cout << "[4. Write Skew Result ] Alice=" << *db.ReadWithView("doc_alice", check_rv)
              << ", Bob=" << *db.ReadWithView("doc_bob", check_rv) << " (值班人数跌破0!)\n";
    return 0;
}
```

### 3.3 分步命令执行与输出解读

#### 步骤 1：创建本课实验目录并切换进去

```bash
mkdir -p ~/cs-lab/db-05 && cd ~/cs-lab/db-05
```

- **参数与符号解释**：
  - `-p`：若上级目录 `~/cs-lab` 不存在则一并创建，若目标已存在也不报错中断。
  - `&&`：确保目录成功建立后再执行 `cd` 切入，将上方的 `db05_mvcc.cpp` 保存在此目录中。
- **预期结果**：终端工作路径变为 `~/cs-lab/db-05`。

#### 步骤 2：开启编译优化与完整告警编译源码

```bash
g++ -std=c++20 -O2 -Wall -Wextra db05_mvcc.cpp -o db05_mvcc
```

- **参数逐个解释**：
  - `-std=c++20`：指定采用 C++20 语言标准进行编译。
  - `-O2`：启用二级优化，消除智能指针与哈希查找的调试态额外开销。
  - `-Wall -Wextra`：打开全部推荐警告开关，确保代码零潜在未定义行为。
  - `-o db05_mvcc`：输出名为 `db05_mvcc` 的可执行文件。
- **预期结果**：无任何报错与警告信息，生成二进制文件 `db05_mvcc`。

#### 步骤 3：运行实验并逐条验证 MVCC 与写偏斜现象

```bash
./db05_mvcc
```

- **符号解释**：`./` 指定运行当前目录下的可执行程序 `db05_mvcc`。
- **预期输出**：

```text
[1. Before T101 Commit] RC=1000 | RR=1000 (均成功拦截脏读)
[2. After  T101 Commit] RC=200_committed | RR=1000 (RC见新值, RR可重复读)
[3. After  T102 Update] RR=999_self (规则1自写自见)
[4. Write Skew Result ] Alice=OFF, Bob=OFF (值班人数跌破0!)
```

- **输出关键字段逐行解读**：
  1. **第 1 行**：`T101` 未提交前，`101` 躺在活跃列表 `active_ids` 里，因此无论 RC 还是 RR 都会跳过 `500_dirty` 顺着 `prev` 指针回溯到 `T100` 提交的 `1000`。
  2. **第 2 行**：`T101` 提交后，RC 现拍的新视图里 `101` 已从活跃集合消失，故直接读出 `200_committed`；而 RR 坚守老视图 `rr_view`（里面仍记录着拍照时 `101` 未提交），继续回溯返回 `1000`。
  3. **第 3 行**：`T102` 自己写入新版本后，虽然 `102` 也在 `rr_view.active_ids` 中，但被规则 1（`trx_id == creator_trx_id`）优先捕获放行，读到自己刚改的 `999_self`。
  4. **第 4 行**：`t_alice` 与 `t_bob` 基于各自快照都算得在岗人数为 `2`，又分别修改了不同的 Key（无写锁冲突），最终两人同时变成 `OFF`，直观印证了 **RR 快照隔离无法阻止写偏斜**。

### 3.4 动手微实验：改一行亲眼验证反例

1. **破坏规则 1 看“自写盲区”**：把 `IsVisible()` 第一行 `if (trx_id == creator_trx_id) return true;` 注释掉重跑，你会看到第 3 步 `T102` 改完数据后再查竟然还是旧值 `1000`！
2. **破坏规则 3 看“未来事务穿越”**：把 `if (trx_id >= max_trx_id) return false;` 注释掉，并在 `rr_view` 拍完后新开一个 `t103` 修改并立刻 `Commit(t103)`，你会看到 RR 事务居然读到了未来新事务的数据！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：在 RR 级别下用“先普通 `SELECT` 再 `UPDATE`”扣库存，导致严重超卖

```sql
-- ❌ 错误写法：普通 SELECT 是无锁快照读，100 个并发线程全读到 stock = 1，随后各自减 1 扣成负数！
BEGIN;
SELECT stock FROM sku WHERE id = 42;
-- 业务代码判断 if (stock >= 1) 后执行：
UPDATE sku SET stock = stock - 1 WHERE id = 42;
COMMIT;

-- ✅ 正确写法 A（悲观当前读）：加排他锁串行读取最新已提交物理值
BEGIN;
SELECT stock FROM sku WHERE id = 42 FOR UPDATE;
UPDATE sku SET stock = stock - 1 WHERE id = 42;
COMMIT;

-- ✅ 正确写法 B（推荐，高并发原子条件更新）：一条当前读 UPDATE 搞定，检查 affected_rows == 1 即可
UPDATE sku SET stock = stock - 1 WHERE id = 42 AND stock >= 1;
```

- **原因说明**：RR 隔离级别只能保证你“两次普通 `SELECT` 看到一致的历史画面”，绝不替你锁住这行不让别人改！凡是把查询结果作为后续写入前置条件的逻辑（含防写偏斜），必须走加锁当前读或带条件的原子 `UPDATE`。

### 4.2 踩坑 2：在事务内部夹带慢速 HTTP / RPC 调用，卡死全库 Undo 清理

```cpp
// ❌ 错误写法：开启事务拍下 ReadView 后去调第三方慢接口，抖动几十秒即卡住全库 Undo Purge！
db.Execute("BEGIN");
auto order = db.Query("SELECT * FROM orders WHERE id = 10086");
auto pay_res = HttpPostSlowThirdPartyGateway(order);
db.Execute("UPDATE orders SET status = 'PAID' WHERE id = 10086");
db.Execute("COMMIT");

// ✅ 正确写法：外部网络 I/O 统统移出事务边界，把数据库事务缩短到毫秒级
auto order = db.Query("SELECT * FROM orders WHERE id = 10086");
auto pay_res = HttpPostSlowThirdPartyGateway(order);
if (pay_res.ok) db.Execute("UPDATE orders SET status = 'PAID' WHERE id = 10086 AND status = 'INIT'");
```

- **原因说明**：只要一个持有老 `ReadView` 的事务迟迟不结束，数据库连接不仅被白白霸占，InnoDB 后台 Purge 线程也无法回收这期间其它高频事务产生的海量历史 Undo 版本。

### 4.3 踩坑 3：`SELECT ... FOR UPDATE` 查询条件没走索引，瞬间锁死整张表

```sql
-- ❌ 错误写法：若 phone 未建索引，InnoDB 全表扫描聚簇索引，把全表所有行和间隙全部锁死！
BEGIN; SELECT * FROM users WHERE phone = '13800138000' FOR UPDATE;
-- ✅ 正确写法：确保查询列建有索引（用 EXPLAIN 核对），仅精准锁住命中的那 1 条索引记录
CREATE INDEX idx_users_phone ON users(phone);
BEGIN; SELECT * FROM users WHERE phone = '13800138000' FOR UPDATE;
```

- **原因说明**：InnoDB 的行锁不是锁“物理数据行”，而是**加在扫描过的索引项（Index Record）上**！一旦索引失效退化为全表聚簇索引扫描，扫描沿途碰到的每一行乃至行间间隙都会被加上排他锁，直接酿成线上P0级锁表事故。

---

## 五、自测与面试追问

1. **经典夺命追问：MySQL `REPEATABLE READ` 下真的一点幻读都不会发生吗？请构造一个 4 步复现幻读的反例！**
2. **为什么事务开启语句 `BEGIN` / `START TRANSACTION` 执行时，InnoDB 还没有真正拍下 ReadView？怎么立刻拍快照？**
3. **既然医院排班的写偏斜（Write Skew）是因为两个医生锁了不同的行，在 MySQL RR 下应该怎么加锁防住它？**

> [!tip]- 💡 点击查看解析
> 1. **快照读混用当前读必出幻读**：① 事务 A 开启 RR 执行 `SELECT * FROM t WHERE id = 5`（查无此人，拍下老快照）；② 事务 B 插入 `id = 5` 并 `COMMIT`；③ 事务 A 盲目执行一条当前读更新 `UPDATE t SET name = 'x' WHERE id = 5`——因为 `UPDATE` 是当前读，它能看见事务 B 刚提交的这行并成功修改，同时**把 `id = 5` 这行的隐藏列 `DB_TRX_ID` 改成了事务 A 自己的 ID**！④ 事务 A 再执行普通 `SELECT * FROM t WHERE id = 5`，命中 ReadView 规则 1（`trx_id == creator_trx_id`），刚才不存在的行突然凭空冒了出来！
> 2. **延迟快照机制**：在 InnoDB 中，普通 `BEGIN` 只是标记事务上下文开始，直到执行**第一条快照读 `SELECT`** 时才会真正调用 `view_open` 分配 ReadView。如果你希望在事务开启瞬间就立刻冻结一致性视图，必须显式使用 `START TRANSACTION WITH CONSISTENT SNAPSHOT;`。
> 3. **两种工程解法**：① **范围当前读锁住全体候选集**：把两人的前置检查都改成 `SELECT * FROM doctors WHERE shift_date = '2026-11-24' AND on_call = true FOR UPDATE;`，利用排他锁（及索引间隙锁）强行让 Alice 和 Bob 的请假事务串行执行；② **物化冲突锁行（Materializing Conflicts）**：单独建一张排班锁表 `shift_lock(shift_date PRIMARY KEY)`，任何医生修改某天排班前先 `SELECT * FROM shift_lock WHERE shift_date = '2026-11-24' FOR UPDATE` 抢占当天唯一锁行。

---

## 六、本课通关打卡

- [ ] 我能默写出 ReadView 4 个核心字段与 4 步可见性判定顺序，并手工推演任意并发事务时序下的读取版本。
- [ ] 我已独立编译运行 `db05_mvcc.cpp`，验证了防脏读、RC 与 RR 快照分叉、自写自见及 Write Skew 写偏斜复现。
- [ ] 我能清晰区分“快照读”与“当前读”，并掌握防止库存超卖、长事务 Undo 膨胀与无索引锁表的正确写法。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[DB-04_LSM-Tree_MemTable_SSTable与布隆过滤器]]
- **下一课**：[[DB-06_两阶段锁2PL死锁检测与WAL_ARIES恢复]]
- **进度打勾**：[[00_学习总控台(MOC)#09. 存储与数据库系统（6 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

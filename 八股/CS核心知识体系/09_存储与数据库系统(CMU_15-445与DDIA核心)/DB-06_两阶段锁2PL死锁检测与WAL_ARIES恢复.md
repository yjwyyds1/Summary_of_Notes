---
id: DB-06
title: "两阶段锁 (2PL)、死锁检测与 WAL / ARIES 恢复概念"
aliases:
  - DB-06
  - 两阶段锁2PL与死锁检测
  - WAL预写日志与ARIES恢复
module: "09_存储与数据库系统(CMU_15-445与DDIA核心)"
source_books:
  - "CMU 15-445 Database Systems (Andy Pavlo) — Lec 16, 17, 19, 20"
  - "ARIES: A Transaction Recovery Method (C. Mohan et al., 1992)"
prerequisites:
  - "[[DB-02_磁盘Slotted-Page与Buffer_Pool_LRU-K]]"
  - "[[DB-05_事务ACID隔离级别与MVCC_ReadView]]"
status: todo
estimated_minutes: 55
tags:
  - database
  - 2pl
  - deadlock
  - wal
  - aries
  - cmu-15445
---

# DB-06：两阶段锁 (2PL)、死锁检测与 WAL ARIES 恢复概念

> [!abstract] 🧭 本课定位
> 学完本课，你能彻底搞懂 **Strict 2PL 与 Strong Strict 2PL 的放锁区别**、如何用 **等待图（Wait-For Graph）与时间戳预防（Wait-Die Wound-Wait）** 治理死锁，并亲手写出 **Steal + No-Force** 下基于 **WAL + ARIES（含 CLR 补偿日志）** 的内存恢复概念模拟器（没有真实磁盘持久化）。
> - **上一课**：[[DB-05_事务ACID隔离级别与MVCC_ReadView]] ｜ **下一课**：模块完结（建议回顾 [[DB-01_关系模型SQL执行顺序JOIN与窗口函数]]）
> - **跨学科联动**：[[ALGO-09_图论BFS_DFS拓扑排序Dijkstra与MST]]（等待图有向图三色判环）、Linux ext4 Journaling

> [!note] 入门过渡与最低通关（先从单键日志区分“残行、未提交、已提交”）
> 诊断日志给人看，恢复日志给程序重建状态。假设只存一个键 `tea`，旧值 `7` 想改成 `9`，写入依次分三层：**用户态流缓冲 → OS 页缓存 → 物理持久介质**。`ofstream.flush()` 和 `close()` 成功甚至立刻读回 `9`，都可能只是读到了 OS 页缓存，并不保证断电不丢。
> - **最小恢复规则**：换行 `\n` 回答“一条记录写完了吗”，`COMMIT` 回答“一笔事务完成了吗”。读到 `1 SET tea 7\n` 只放入 `pending`，见到同号 `1 COMMIT\n` 才更新 `visible = 7`；末尾缺换行的 `2 SET tea 9` 直接丢弃。
> - **最低通关**：能区分残行、完整但未提交的修改和错误提交，并解释为什么文件读回成功不足以证明断电安全。
> - **可暂缓**：并发多事务恢复、DPT/模糊检查点与硬件缓存协议可在掌握前缀恢复直觉后再深入。

---

## 一、为什么需要这个设计？（从痛点到直觉）

数据库事务引擎要同时解决两件天然矛盾的事：**运行时高并发读写不能出错**，**突发断电重启不能丢哪怕一分钱**。

### 1.1 痛点一：为什么普通 2PL 会引发灾难性的“级联回滚”？

假设事务 $T_1$ 把账户 $A$ 从 100 改成 200 后，觉得自己不再访问 $A$ 了，就提前放掉了 $A$ 的写锁。
紧接着事务 $T_2$ 读走了 $A=200$ 并提交给用户，随后 $T_1$ 突然因除零错误回滚（Abort）。

此时 $T_2$ 读到的是根本不存在的“脏数据”，如果要回滚 $T_2$，又得连带回滚所有读过 $T_2$ 结果的 $T_3, T_4 \dots$，这就是**级联回滚（Cascading Aborts）**。
**核心思路**：引入 **Strict 2PL（严格两阶段锁，S2PL）**，规定**所有排他锁（X Lock）必须死攥到事务 `COMMIT/ABORT` 结束瞬间才统一释放**，从根源斩断任何事务读到未提交数据的可能。

### 1.2 痛点二：为什么提交时不能直接把 16KB 数据页刷盘？

一个事务可能修改分布在磁盘不同角落的 20 个 16KB 数据页。
如果每次 `COMMIT` 都强行把这 20 个数据页随机刷回磁盘（即 **Force** 策略），增加数据页写入量与提交等待，吞吐取决于设备、批量、并发和事务访问模式；本课未测量 TPS。

反过来，如果内存 Buffer Pool 满了，而某个未提交的大事务占着几万个脏页不放，数据库难道要卡死拒绝服务吗？
**核心思路**：采用 **Steal（允许偷刷未提交脏页腾内存）+ No-Force（提交时不强刷数据页）**，配合 **WAL（预写日志）** 顺序追加几十字节日志落盘，断电后交由 **ARIES 算法** 按“分析 $\rightarrow$ 重演历史 $\rightarrow$ 逆序撤销”三步精确还原。

> [!summary] ⚡ 核心结论
> 1. **Strict 2PL (S2PL)**：在 2PL 基础上把 X 锁持有到提交 回滚结束；**Strong Strict 2PL (SS2PL Rigorous 2PL)** 把 S 与 X 锁都保留到结束。两者不要混用。
> 2. **死锁治理双路线**：**死锁检测**用 Wait-For Graph 有向图三色 DFS 判环并回滚代价最小者；**死锁预防**靠事务启动时间戳打破环路（**Wait-Die** 非抢占 **Wound-Wait** 抢占）。
> 3. **WAL 两条铁律**：① **脏页刷盘（Steal）前**，修改它的日志记录必须先落盘（保证能 Undo）；② **事务返回 Commit 成功前**，它的所有日志记录直至 `COMMIT` 必须先 `fsync` 落盘（保证能 Redo）。
> 4. **ARIES 三步曲**：**Analysis**（扫描识别未提交 Loser 事务与脏页表 DPT）$\rightarrow$ **Redo**（从最小 `recLSN` 起重演全部历史，幂等跳过 `pageLSN >= logLSN`）$\rightarrow$ **Undo**（逆序回滚 Loser，并写只做不撤的 **CLR** 防二次断电）。

---

## 二、核心原理分步讲透

### 2.1 普通 2PL、Strict 2PL 与 Strong Strict 2PL

按本页采用的 CMU Spring 2026 术语：

| 协议 | 首次释放锁之后 | X 锁何时释放 | S 锁何时释放 |
| --- | --- | --- | --- |
| Basic 2PL | 不再取得新锁 | 可在结束前释放 | 可在结束前释放 |
| Strict 2PL S2PL | 仍遵守 2PL | 提交 回滚结束后 | 可在结束前释放，但须遵守 2PL |
| Strong Strict 2PL SS2PL Rigorous | 所有锁都在结束时释放 | 结束后 | 结束后 |

只给现有行加锁不自动防幻读；要讨论可串行化范围查询，还需谓词 范围等锁定资源。下图的“一次性释放全部锁”画的是 SS2PL。

两阶段锁（Two-Phase Locking）把事务生命周期切分为**成长阶段（Growing Phase，只能申请锁）**和**缩减阶段（Shrinking Phase，只能释放锁）**。

```mermaid
flowchart TD
    subgraph Basic2PL["普通 2PL (存在级联回滚风险)"]
        B1["Growing: 不断申请 S/X 锁"] --> B2["Lock Point (锁数量峰值)"]
        B2 --> B3["Shrinking: 提前逐个释放锁 (别人可读未提交脏数据!)"]
    end
    subgraph Strict2PL["Strong Strict 2PL / SS2PL (全部锁持有到结束)"]
        S1["Growing: 不断申请 S/X 锁"] --> S2["保持所有 S/X 锁直到事务终点"]
        S2 --> S3["COMMIT / ABORT 瞬间一次性释放全部锁"]
    end
```

当表里有 1000 万行时，如果事务 $A$ 锁住了第 888 万行（行级 `X` 锁），事务 $B$ 想给整张表加表级 `X` 锁，难道要遍历 1000 万行检查有没有人持锁吗？
为了避免逐行扫描来判断表级锁与下层锁的冲突，数据库引入了**意向锁（Intention Locks）**：规定**加任何行级 `S/X` 锁之前，必须先在表级挂上 `IS`（意向共享）或 `IX`（意向排他）牌子**。

| 当前申请锁 \ 表上已持有锁 | **IS (意向共享)** | **IX (意向排他)** | **S (表级共享)** | **SIX (表共享+意向排他)** | **X (表级排他)** |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **IS** | ✅ 兼容 | ✅ 兼容 | ✅ 兼容 | ✅ 兼容 | ❌ 冲突 |
| **IX** | ✅ 兼容 | ✅ 兼容 | ❌ 冲突 | ❌ 冲突 | ❌ 冲突 |
| **S** | ✅ 兼容 | ❌ 冲突 | ✅ 兼容 | ❌ 冲突 | ❌ 冲突 |
| **SIX** | ✅ 兼容 | ❌ 冲突 | ❌ 冲突 | ❌ 冲突 | ❌ 冲突 |
| **X** | ❌ 冲突 | ❌ 冲突 | ❌ 冲突 | ❌ 冲突 | ❌ 冲突 |

注意看 `IX` 与 `IX` 是 **✅ 兼容** 的：因为两个事务各自打算改表里的某一行，在表级并不冲突，真正的冲突下放到它们争夺同一行 `X` 锁时才拦截！

### 2.2 死锁检测（Wait-For Graph）与死锁预防（Wait-Die Wound-Wait）

一旦锁必须持有到提交才放，事务 $T_1$ 锁住 $A$ 等 $B$、事务 $T_2$ 锁住 $B$ 等 $A$，就会陷入永久互等。数据库有两种破解方案：

1. **死锁检测（Deadlock Detection）**：后台维护一张有向等待图（边 $T_i \to T_j$ 表示 $T_i$ 在等 $T_j$ 释放锁），周期性或阻塞时运行 **有向图三色 DFS 判环**。一旦发现环路，挑一个“最年轻、改过行数最少（Undo 代价最小）”的事务作为 **牺牲者（Victim）** 强制回滚。
2. **死锁预防（Deadlock Prevention）**：在申请锁冲突的瞬间，直接按**事务启动时间戳 $TS(T)$**（越小越老，优先级越高）裁决，绝不允许等待图形成环路（被杀重启的事务**保留原时间戳**防止饥饿）：

| 死锁预防协议 | 策略性质 | 老事务申请年轻事务持有的锁 ($TS_{\text{req}} < TS_{\text{holder}}$) | 年轻事务申请老事务持有的锁 ($TS_{\text{req}} > TS_{\text{holder}}$) | 工业界特点 |
| :--- | :--- | :--- | :--- | :--- |
| **Wait-Die** | 非抢占式 | **Wait**：老事务允许等待年轻事务 | **Die**：年轻事务不准等老前辈，立刻自杀回滚 | 只允许“老等小”（时间戳递增方向），绝不成环，但年轻事务连续自杀较多 |
| **Wound-Wait** | 抢占式 | **Wound**：老事务直接刺死（强制回滚）年轻事务并夺锁 | **Wait**：年轻事务允许礼貌等待老事务用完 | 只允许“小等老”（时间戳递减方向），回滚次数与竞争和重试策略有关，不保证总少于 Wait-Die |

### 2.3 Buffer Pool 刷盘策略与 WAL 预写日志

为什么教学中常讨论 **Steal + No-Force**？不同引擎的日志、可见性与恢复实现并不相同，不能据此认定它们都原样实现 ARIES。看下面四象限对比就一目了然：

| 策略组合 | 未提交脏页能否刷盘 (Steal) | 提交时是否强刷数据页 (Force) | 运行期 I/O 性能 | 崩溃恢复代价 | 代表系统 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **No-Steal + Force** | 否（大事务撑爆内存） | 是（每次提交随机写盘） | 极差 | 无需 Redo，无需 Undo | 极简教学原型 |
| **No-Steal + No-Force** | 否（大事务撑爆内存） | 否 | 较好 | 只需 Redo，无需 Undo | 轻量内存缓存引擎 |
| **Steal + Force** | 是 | 是（每次提交随机写盘） | 差 | 无需 Redo，只需 Undo | 罕见 |
| **Steal + No-Force** | **是（内存随时换出）** | **否（提交仅顺序写日志）** | **可减少提交时强制页写入；数据页 I/O 并非全顺序** | **必须同时具备 Redo + Undo** | **教学 ARIES 模型；产品细节另查** |

为了在 **Steal + No-Force** 下既能撤销偷跑上盘的未提交脏页（Undo），又能找回已提交但没刷盘的数据页（Redo），每条 WAL 日志与每个磁盘数据页都植入了全局单调递增的 **LSN（Log Sequence Number）**：

- **`flushedLSN`（内存变量）**：当前已经 `fsync` 落到磁盘 WAL 文件里的最大日志编号。
- **`pageLSN`（存在每个 16KB 数据页头部）**：最后一次修改该数据页的那条日志的 `LSN`。**WAL 铁律强制要求**：一个脏页被刷回磁盘前，必须满足 $\text{pageLSN} \le \text{flushedLSN}$！
- **`recLSN`（存在脏页表 DPT 中）**：该数据页自从上次刷盘变干净后，**第一次**被再次改脏时的那条日志 `LSN`（决定了 Redo 最早需要从哪里开始扫）。

### 2.4 ARIES 崩溃恢复三阶段全流程与 CLR 补偿日志

```mermaid
flowchart TD
    C["断电重启: 读 Master Record 找到最近 Checkpoint"] --> P1["Phase 1: Analysis (前向扫描重建 ATT 与 DPT)"]
    P1 -->|"找到 DPT 中最小 recLSN 作为 Redo 起点"| P2["Phase 2: Redo (重演全部历史, 若 pageLSN < logLSN 则重做)"]
    P2 -->|"物理现场已还原到崩溃前一微秒"| P3["Phase 3: Undo (逆序回滚 ATT 中所有 Loser 并追加 CLR)"]
    P3 --> DONE["恢复完成: 全部 Loser 已抹除, 全部 Winner 已固化"]
```

很多同学初次学 ARIES 都会问两个灵魂问题：

1. **为什么 Phase 2 Redo 要“重演全部历史（Repeating History）”，连未提交的 Loser 事务也要先帮它重做一遍？**
   因为工业界采用的是**生理日志（Physiological Logging）**——日志记录的是“在 Page $P$ 的 Slot $k$ 插入记录，导致页内偏移重排甚至 B+ 树页分裂”。如果不先把崩溃前一微秒的物理页面状态（包含 Loser 的修改）丝毫不差地重演出来，Phase 3 Undo 时根本找不到正确的页内物理结构！
2. **如果 Phase 3 Undo 回滚到一半，机房又断电了怎么办？会重复回滚把数据搞坏吗？**
   绝对不会！ARIES 每次 Undo 一条日志（例如撤销 `LSN=50`，该事务上一条日志是 `LSN=20`），都会立刻在 WAL 末尾追加一条 **CLR（Compensation Log Record，补偿日志）**，并在 CLR 里写明 `UndoNextLSN = 20`。
   如果再次断电重启：Phase 2 Redo 会把这条 CLR 当成普通修改重放（把已回滚的进度恢复回来）；到了 Phase 3 Undo，遇到 CLR **绝不反向撤销 CLR**，而是直接顺着它的 `UndoNextLSN` 跳到 `LSN=20` 继续往前撤，保证恢复过程**无限次断电幂等**！

```mermaid
flowchart TD
    subgraph WAL["崩溃前 WAL 顺序日志流 (LSN 10 ~ 50)"]
        direction TB
        L10["LSN 10: T1 UPD P1"] --> L20["LSN 20: T2 UPD P2"]
        L20 --> L30["LSN 30: T1 CMT (Winner)"]
        L30 --> L40["LSN 40: CKPT — ATT=(T2), DPT=(P1:10, P2:20)"]
        L40 --> L50["LSN 50: T2 UPD P1 (Loser)"]
        L50 --> CRASH["CRASH! (突发断电)"]
    end
    L40 -.->|"1. Analysis 从 CKPT 向后扫"| L50
    L10 -.->|"2. Redo 从最小 recLSN=10 向后重演"| L50
    L50 -.->|"3. Undo 沿 prevLSN 逆序回滚并写 CLR"| L20
```

| 阶段 | 对上述日志流的具体动作 | 核心判据与状态变化 |
| :--- | :--- | :--- |
| **1. Analysis** | 从 `LSN 40 (CKPT)` 向后扫到末尾 `LSN 50` | 确认 `T1` 已提交（Winner），`ATT` 中仅剩 `T2` 未提交（Loser）；`DPT` 中最小 `recLSN = 10` |
| **2. Redo** | 从最小 `recLSN = 10` 起向后扫描所有更新日志 | 检查磁盘页头：若磁盘上 `P1.pageLSN < logLSN`，则重放写入后镜像并更新 `pageLSN`；若 `P2.pageLSN >= 20` 则幂等跳过 |
| **3. Undo** | 从 `T2` 最后一条日志 `LSN 50` 逆序往前追链 | 先回滚 `LSN 50`（写 `CLR 60, UndoNextLSN=20`），再跳到 `LSN 20` 回滚（写 `CLR 70, UndoNextLSN=0`），最后写 `T2 END` |

> [!note]- 🔎 进阶拓展：MySQL 内部两阶段提交（2PC）与 Group Commit（组提交）
> - **为什么 MySQL 需要内部 2PC？** MySQL 有两套日志：InnoDB 引擎层的 **Redo Log**（负责本机崩溃物理恢复）和 Server 层的 **Binlog**（负责主从复制与时间点恢复）。如果先写 Redo 后写 Binlog 中间断电，主库恢复了这笔事务但从库没收到 Binlog，主从永久不一致！因此 MySQL 提交时执行内部 2PC：① `Redo Log 写入并置为 PREPARE 刷盘` $\rightarrow$ ② `Binlog 写入并 fsync 刷盘` $\rightarrow$ ③ `Redo Log 置为 COMMIT`。崩溃重启时若发现 Redo 处于 `PREPARE`，就去查对应的 `XID` 是否已完整落入 Binlog，有则提交、无则回滚。
> - **Group Commit 为什么可能改善吞吐？** 多个事务可共享一次日志同步成本。收益依赖设备延迟、事务并发、批大小与配置；本课没有基准数据，不给出固定毫秒、倍数或 TPS 保证。

---

## 本章用到的头文件、API 与命令参数

> [!note] 本节覆盖死锁检测实验、内存 `MiniARIES` 模拟器、MySQL 配置及章末 C++17 单键 WAL 文件模型。通用容器见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

### 死锁检测与 ARIES 核心接口

- `std::unordered_map` `std::unordered_set`（`<unordered_map>` `<unordered_set>` C++11）：等待图邻接表与三色 DFS（`vis` `on_stack`）。DFS 里查出边**必须用 `find(u)`**，禁写 `wait_for_[u]`（会插入空节点触发 rehash 使迭代失效）。
- `std::vector::rbegin()` `rend()` `at()`（`<vector>`）：逆序 LIFO 回滚与带越界检查的日志下标访问。
- 其余 `std::string_view` `std::optional` `std::runtime_error` `uint64_t` `assert` 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

### `std::filesystem` 与文件流（章末 WAL 模型）

- `std::filesystem`（`<filesystem>` **C++17**）：创建唯一临时目录并在析构中使用带 `std::error_code` 重载的 `remove(path, ec)`（不抛异常，防止析构抛异常触发 `std::terminate()`）。
- `std::ofstream` `std::ifstream`（`<fstream>`，配 `std::ios::binary`）：二进制模式避免 Windows 换行转换。**`flush()` `close()` 不等于 Linux `fsync(fd)` 或 Windows `FlushFileBuffers`（不保掉电持久性）**；Windows 删文件前务必先 `in.close()`。
- `std::istreambuf_iterator<char>`（`<iterator>`）：外层多加一对括号 `((std::istreambuf_iterator<char>(in)), ...)` 避免 Most Vexing Parse。
- `std::istringstream`（`<sstream>`）：按空白分词解析 `tx op key value` 并检查多余 token。

### SQL 防死锁与 MySQL “双 1” 配置

- `LEAST(:from_id, :to_id)` `GREATEST(:from_id, :to_id)` + `SELECT ... FOR UPDATE`：强制转账事务按主键升序加锁，打破循环等待。
- `innodb_flush_log_at_trx_commit = 1` + `sync_binlog = 1`（`my.cnf`）：核心账务库必须开启的“双 1”，分别确保每次提交前 Redo Log 与 Binlog 调用 `fsync` 落盘。

### 本章编译与运行命令

```bash
mkdir -p ~/cs-lab/db-06 && cd ~/cs-lab/db-06
g++ -std=c++20 -O2 -Wall -Wextra exp1_deadlock.cpp -o exp1_deadlock && ./exp1_deadlock
g++ -std=c++20 -O2 -Wall -Wextra exp2_aries.cpp -o exp2_aries && ./exp2_aries
```

- 两个主实验亦兼容 `-std=c++17`；章末文件模型用 `-std=c++17`（老 GCC 8 需加 `-lstdc++fs`）。

---

## 三、动手实践：分步拆解与可运行实验

下面我们用两个完全独立、短小精悍的 C++20 实验，分别验证 **第一部分：2PL 死锁检测与 Wait-Die/Wound-Wait 预防**，以及 **第二部分：WAL + ARIES 三阶段与 CLR 的内存概念模拟**。

### 步骤 1：创建本地实验工作目录

我们先在终端创建本课专属的实验目录并进入：

```bash
mkdir -p ~/cs-lab/db-06 && cd ~/cs-lab/db-06
```

- **命令与参数逐个解释**：
  - `mkdir -p ~/cs-lab/db-06`：`-p`（`--parents`）表示递归创建父目录，若目录已存在则静默成功不报错。
  - `&&`：逻辑与连接符，仅当前一条 `mkdir` 命令返回退出码 `0`（成功）时，才执行后面的 `cd` 切换目录。

---

### 实验 1：Wait-For Graph 有向图三色判环与 Wait-Die Wound-Wait 裁决器

我们先编写一个 35 行核心逻辑的独立程序 `exp1_deadlock.cpp`，同时实测 **三色 DFS 等待图死锁检测**（区分真死锁环路与菱形无环等待）和 **时间戳死锁预防裁决**。

#### 1.1 编写实验 1 源码（`exp1_deadlock.cpp`）

将以下代码保存为 `~/cs-lab/db-06/exp1_deadlock.cpp`：

```cpp
#include <cassert>
#include <iostream>
#include <string_view>
#include <unordered_map>
#include <unordered_set>
#include <vector>

class DeadlockDetector {
    std::unordered_map<int, std::vector<int>> wait_for_;  // waiter -> [holders...]

    // 三色 DFS：未入 vis 为白色；在 on_stack 中为灰色（当前递归等待链）；出 on_stack 为黑色（已确认无环）
    bool Dfs(int u, std::unordered_set<int>& vis, std::unordered_set<int>& on_stack) const {
        vis.insert(u);
        on_stack.insert(u);
        if (auto it = wait_for_.find(u); it != wait_for_.end()) {  // 用 find 严禁 operator[] 污染容器
            for (int v : it->second) {
                if (on_stack.count(v)) return true;                // 撞见灰色祖先节点 -> 发现死锁环路！
                if (!vis.count(v) && Dfs(v, vis, on_stack)) return true;
            }
        }
        on_stack.erase(u);  // 退栈染黑：即使菱形路径再次访问 u 也不会误报死锁
        return false;
    }

public:
    void AddWaitEdge(int waiter, int holder) { wait_for_[waiter].push_back(holder); }
    bool HasCycle() const {
        std::unordered_set<int> vis, on_stack;
        for (const auto& [u, _] : wait_for_) {
            if (!vis.count(u) && Dfs(u, vis, on_stack)) return true;
        }
        return false;
    }
};

// 时间戳越小代表事务越老（优先级越高）
std::string_view WaitDie(int ts_req, int ts_holder) {
    return (ts_req < ts_holder) ? "WAIT (Older waits for Younger)" : "DIE (Younger aborts)";
}
std::string_view WoundWait(int ts_req, int ts_holder) {
    return (ts_req < ts_holder) ? "WOUND (Older preempts Younger)" : "WAIT (Younger waits for Older)";
}

int main() {
    DeadlockDetector cycle_graph, diamond_graph;
    cycle_graph.AddWaitEdge(101, 102); cycle_graph.AddWaitEdge(102, 103); cycle_graph.AddWaitEdge(103, 101);
    diamond_graph.AddWaitEdge(101, 102); diamond_graph.AddWaitEdge(102, 103); diamond_graph.AddWaitEdge(101, 103);

    std::cout << "[Cycle 101->102->103->101] Deadlock? " << (cycle_graph.HasCycle() ? "YES" : "NO") << "\n";
    std::cout << "[Diamond 101->102->103 & 101->103] Deadlock? " << (diamond_graph.HasCycle() ? "YES" : "NO") << "\n";
    std::cout << "[Wait-Die]   Old(TS=10) req Young(TS=20): " << WaitDie(10, 20) << "\n";
    std::cout << "[Wound-Wait] Old(TS=10) req Young(TS=20): " << WoundWait(10, 20) << "\n";
    assert(cycle_graph.HasCycle() && !diamond_graph.HasCycle());
    return 0;
}
```

- **代码逐段解读**：
  - **为什么必须同时维护 `vis` 和 `on_stack` 两个集合？** 在有向图中，如果 `101` 同时等待 `102` 和 `103`，而 `102` 也等待 `103`（菱形依赖），单靠一个 `vis` 集合会在第二次遇到 `103` 时误判成环。只有当目标节点 `v` 仍在**当前活跃递归栈 `on_stack`（灰色）**中时，才代表形成了闭环！
  - **为什么第 14 行必须用 `wait_for_.find(u)` 而不能写 `for (int v : wait_for_[u])`？** 因为 `103` 在菱形图中只有入边没有出边，如果对 `unordered_map` 调用 `wait_for_[103]`，它会隐式插入新键 `{103, {}}`，一旦触发哈希表扩容（Rehash），外层 `HasCycle()` 正在遍历的迭代器就会直接失效导致内存崩溃！

#### 1.2 编译并运行实验 1

执行以下编译与运行命令：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_deadlock.cpp -o exp1_deadlock && ./exp1_deadlock
```

- **命令参数逐个解释**：
  - `-std=c++20`：启用 C++20 标准（支持结构化绑定 `const auto& [u, _]` 与 `std::string_view`）。
  - `-O2`：开启二级编译优化。
  - `-Wall -Wextra`：打开全部常规警告与额外警告，诊断部分常见问题；不能保证代码零缺陷。
  - `-o exp1_deadlock`：指定输出可执行文件名为 `exp1_deadlock`。

- **预期输出与关键字段解读**：

```text
[Cycle 101->102->103->101] Deadlock? YES
[Diamond 101->102->103 & 101->103] Deadlock? NO
[Wait-Die]   Old(TS=10) req Young(TS=20): WAIT (Older waits for Younger)
[Wound-Wait] Old(TS=10) req Young(TS=20): WOUND (Older preempts Younger)
```

可以看到：环形等待被精准捕获为 `YES`，而菱形等待在 `103` 退栈染黑后正确判定为 `NO`；老事务（`TS=10`）碰到年轻事务（`TS=20`）时，在 `Wait-Die` 下选择等待，而在 `Wound-Wait` 下直接抢占刺死年轻事务。

---

### 实验 2：WAL + ARIES 崩溃恢复模拟器（含 Steal/No-Force 与 CLR 补偿日志）

接下来我们把 ARIES 恢复引擎拆解为 **模块 A（日志与磁盘页结构）** 和 **模块 B（Analysis Redo Undo 三阶段状态机）**，最后拼装成完整可运行的 `exp2_aries.cpp`。

#### 2.1 模块拆解一：WAL 日志记录（含 CLR）与带 `pageLSN` 的磁盘页

```cpp
enum class LogType { UPDATE, COMMIT, CLR };

struct LogRecord {
    uint64_t lsn;            // 全局单调递增日志序列号
    int tx_id;               // 事务 ID
    LogType type;            // UPDATE / COMMIT / CLR(补偿日志)
    int page_id;             // 受影响的数据页 ID
    int before_val;          // 前镜像 (Before-Image)：供 Undo 回滚使用
    int after_val;           // 后镜像 (After-Image)：供 Redo 重放使用
    uint64_t prev_lsn;       // 该事务的上一条日志 LSN（构成事务内部逆序 Undo 链）
    uint64_t undo_next_lsn;  // 仅 CLR 有效：指向下一条还没 Undo 的日志，二次断电时直接跳过去！
};

struct DiskPage {
    uint64_t page_lsn = 0;   // 页头烙印：最后一次落盘的日志 LSN，Redo 幂等跳过的唯一依据
    int value = 0;
};
```

- **设计精髓**：为什么 `LogRecord` 要有 `prev_lsn` 和 `undo_next_lsn`？
  真实数据库里，同一个事务的几十条日志散落在几 GB 的 WAL 文件各处。通过 `prev_lsn` 把同一个事务的日志串成单向反向链表，Undo 时无需全表倒着扫，顺着指针就能 $O(1)$ 跳到该事务的上一条修改；而一旦写了 `CLR`，`undo_next_lsn` 就像书签一样记下“下一步该撤哪条”，哪怕恢复中途断电 10 次也不会重撤已撤过的记录。

#### 2.2 模块拆解二：ARIES 三阶段恢复核心函数（`RecoverAfterCrash`）

```cpp
// Phase 1: Analysis —— 重建活跃未提交事务表 ATT (tx_id -> last_lsn)
std::unordered_map<int, uint64_t> att;
for (const auto& r : wal_) {
    if (r.type == LogType::COMMIT) att.erase(r.tx_id);
    else att[r.tx_id] = r.lsn;  // 记录该未提交事务最新写到哪条日志
}

// Phase 2: Redo (Repeating History) —— 只要磁盘 page_lsn < r.lsn 就重放（含 UPDATE 与 CLR！）
for (const auto& r : wal_) {
    if ((r.type == LogType::UPDATE || r.type == LogType::CLR) &&
        disk_pages_[r.page_id].page_lsn < r.lsn) {
        disk_pages_[r.page_id] = DiskPage{r.lsn, r.after_val};
    }
}
```

- **设计精髓**：注意看 Phase 2 Redo 的判断条件 `(r.type == LogType::UPDATE || r.type == LogType::CLR)`——**CLR 补偿日志在 Redo 阶段也必须被重放**！因为 CLR 的 `after_val` 存的就是回滚后的旧值，重放 CLR 才能把上次断电前已经完成的回滚进度恢复到内存页中。

#### 2.3 拼装完整可运行源码（`exp2_aries.cpp`）

将下面拼装好的完整程序保存为 `~/cs-lab/db-06/exp2_aries.cpp`：

```cpp
#include <cassert>
#include <cstdint>
#include <iostream>
#include <unordered_map>
#include <vector>

enum class LogType { UPDATE, COMMIT, CLR };

struct LogRecord {
    uint64_t lsn;
    int tx_id;
    LogType type;
    int page_id;
    int before_val;
    int after_val;
    uint64_t prev_lsn;
    uint64_t undo_next_lsn;
};

struct DiskPage {
    uint64_t page_lsn = 0;
    int value = 0;
};

class MiniARIES {
    std::vector<LogRecord> wal_;
    std::unordered_map<int, DiskPage> disk_pages_;
    std::unordered_map<int, uint64_t> tx_last_lsn_;

    const LogRecord& GetLog(uint64_t lsn) const { return wal_.at(lsn - 1); }

public:
    void InitDiskPage(int pid, int val) { disk_pages_[pid] = DiskPage{0, val}; }

    uint64_t AppendUpdate(int tx, int pid, int before_v, int after_v) {
        uint64_t lsn = wal_.size() + 1;
        uint64_t prev = tx_last_lsn_[tx];
        wal_.push_back({lsn, tx, LogType::UPDATE, pid, before_v, after_v, prev, 0});
        tx_last_lsn_[tx] = lsn;
        return lsn;
    }

    void AppendCommit(int tx) {
        uint64_t lsn = wal_.size() + 1;
        wal_.push_back({lsn, tx, LogType::COMMIT, -1, 0, 0, tx_last_lsn_[tx], 0});
    }

    // 模拟 Steal：未提交的脏页提前刷入磁盘，同时把页头 page_lsn 更新为对应日志 LSN
    void StealFlushPage(int pid, uint64_t lsn, int val) {
        disk_pages_[pid] = DiskPage{lsn, val};
    }

    int GetDiskVal(int pid) const { return disk_pages_.at(pid).value; }

    void RecoverAfterCrash() {
        // Phase 1: Analysis (识别未提交 Loser 事务及其最后一条日志 LSN)
        std::unordered_map<int, uint64_t> att;
        for (const auto& r : wal_) {
            if (r.type == LogType::COMMIT) att.erase(r.tx_id);
            else att[r.tx_id] = r.lsn;
        }

        // Phase 2: Redo (Repeating History，依靠 page_lsn < r.lsn 实现天然幂等)
        int redone = 0;
        for (const auto& r : wal_) {
            if ((r.type == LogType::UPDATE || r.type == LogType::CLR) &&
                disk_pages_[r.page_id].page_lsn < r.lsn) {
                disk_pages_[r.page_id] = DiskPage{r.lsn, r.after_val};
                ++redone;
            }
        }

        // Phase 3: Undo (顺着 prev_lsn / undo_next_lsn 逆序回滚 Loser，并追加 CLR 防二次断电)
        int undone = 0;
        for (auto& [tx, last_lsn] : att) {
            uint64_t curr = last_lsn;
            while (curr != 0) {
                LogRecord r = GetLog(curr);
                if (r.type == LogType::CLR) {
                    curr = r.undo_next_lsn;  // 遇到 CLR 绝不重撤，直接跳到 undo_next_lsn！
                } else if (r.type == LogType::UPDATE) {
                    uint64_t clr_lsn = wal_.size() + 1;
                    wal_.push_back({clr_lsn, tx, LogType::CLR, r.page_id,
                                    r.after_val, r.before_val, curr, r.prev_lsn});
                    disk_pages_[r.page_id] = DiskPage{clr_lsn, r.before_val};
                    ++undone;
                    curr = r.prev_lsn;
                }
            }
        }
        std::cout << "[ARIES] Losers=" << att.size() << " | Redone=" << redone
                  << " | Undone(CLRs written)=" << undone
                  << " | P1=" << disk_pages_[1].value << ", P2=" << disk_pages_[2].value << "\n";
    }
};

int main() {
    MiniARIES db;
    db.InitDiskPage(1, 100);
    db.InitDiskPage(2, 500);

    // T1 (Winner)：把 P1 从 100 改为 200 并提交，但脏页留在内存没刷盘 (No-Force)
    db.AppendUpdate(1, 1, 100, 200);
    db.AppendCommit(1);

    // T2 (Loser)：连续两次修改 P2 (500 -> 600 -> 999)，未提交但已被 Steal 偷刷上盘，随即断电！
    db.AppendUpdate(2, 2, 500, 600);
    uint64_t lsn_t2_2 = db.AppendUpdate(2, 2, 600, 999);
    db.StealFlushPage(2, lsn_t2_2, 999);

    std::cout << "--- 1st Crash Recovery ---\n";
    db.RecoverAfterCrash();
    assert(db.GetDiskVal(1) == 200 && db.GetDiskVal(2) == 500);

    std::cout << "--- 2nd Crash Recovery (Idempotency Check with CLRs) ---\n";
    db.RecoverAfterCrash();
    assert(db.GetDiskVal(1) == 200 && db.GetDiskVal(2) == 500);
    return 0;
}
```

#### 2.4 编译并运行实验 2

执行以下命令编译并运行 ARIES 模拟器：

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_aries.cpp -o exp2_aries && ./exp2_aries
```

- **预期输出与关键字段逐项解读**：

```text
--- 1st Crash Recovery ---
[ARIES] Losers=1 | Redone=1 | Undone(CLRs written)=2 | P1=200, P2=500
--- 2nd Crash Recovery (Idempotency Check with CLRs) ---
[ARIES] Losers=1 | Redone=0 | Undone(CLRs written)=0 | P1=200, P2=500
```

- **为什么第一次恢复 `Redone=1, Undone=2`？**
  - `T1` 提交了但 `P1` 没刷盘（`P1.page_lsn=0 < 1`），所以 Redo 重放了 `T1` 的 1 条日志，把 `P1` 恢复为 `200`；而 `T2` 的 `P2` 已经被 Steal 刷盘过（`P2.page_lsn=4`），Redo 自动跳过。
  - Undo 阶段顺着 `T2` 的 `prev_lsn` 逆序回滚了 2 步（先 `999 -> 600`，再 `600 -> 500`），并写下 2 条 `CLR` 日志，最终 `P2` 精确回到初始值 `500`。
- **为什么第二次恢复 `Redone=0, Undone=0`？**
  - 因为第一次 Undo 写下的最后一条 `CLR` 带有 `undo_next_lsn = 0`。第二次模拟恢复时，Undo 指针一上来读到这条 `CLR`，顺着 `undo_next_lsn = 0` 直接结束，验证了这组内存输入在连续两次调用恢复函数后值不变，尚未测试恢复中途断电或真实持久化！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：业务转账按传参顺序加行锁，引发高并发AB-BA死锁风暴

- **❌ 错误写法（按调用方传入的 `from_id`、`to_id` 原序加 `FOR UPDATE` 排他锁）**：

```sql
-- 事务 1 (100 -> 200) 先锁 100 再锁 200；事务 2 (200 -> 100) 先锁 200 再锁 100，必撞死锁！
BEGIN;
SELECT balance FROM accounts WHERE id = :from_id FOR UPDATE;
SELECT balance FROM accounts WHERE id = :to_id   FOR UPDATE;
UPDATE accounts SET balance = balance - 50 WHERE id = :from_id;
UPDATE accounts SET balance = balance + 50 WHERE id = :to_id;
COMMIT;
```

- **✅ 正确写法（在应用层或 SQL 层统一按主键升序加锁，从源头打破“循环等待”）**：

```sql
BEGIN;
SET @first_id  = LEAST(:from_id, :to_id);
SET @second_id = GREATEST(:from_id, :to_id);
SELECT balance FROM accounts WHERE id = @first_id  FOR UPDATE; -- 永远先锁小 ID
SELECT balance FROM accounts WHERE id = @second_id FOR UPDATE; -- 永远后锁大 ID
UPDATE accounts SET balance = balance - 50 WHERE id = :from_id;
UPDATE accounts SET balance = balance + 50 WHERE id = :to_id;
COMMIT;
```

- **详细原因**：死锁成立的四个必要条件之一是**循环等待**。只要所有事务对同一组资源严格按照全局固定全序（如主键 ID 从小到大）申请排他锁，等待图就必然是有向无环图（DAG），从数学上彻底消灭此类死锁。

### 4.2 踩坑 2：ARIES Undo 阶段正序遍历日志，导致同一行多次修改回滚成错误中间态

- **❌ 错误写法（正序扫描 WAL 回滚 Loser 事务）**：

```cpp
// ❌ 错误：若 T2 先后把 P2 从 500->600、600->999，正序回滚会先写 500，再被第二条的 before_val(600) 覆盖！
for (const auto& r : wal_) {
    if (r.type == LogType::UPDATE && att.count(r.tx_id)) {
        disk_pages_[r.page_id].value = r.before_val;
    }
}
```

- **✅ 正确写法（严格按 LIFO 逆序迭代器 `rbegin() -> rend()` 或沿着 `prev_lsn` 倒序回滚）**：

```cpp
// ✅ 正确：先撤销最后一步 (999 -> 600)，再撤销第一步 (600 -> 500)，最终落定在最初前镜像 500
for (auto it = wal_.rbegin(); it != wal_.rend(); ++it) {
    if (it->type == LogType::UPDATE && att.count(it->tx_id)) {
        disk_pages_[it->page_id].value = it->before_val;
    }
}
```

- **详细原因**：同一个事务对同一数据页连续修改 $V_0 \to V_1 \to V_2$ 时，只有严格按照**后进先出（LIFO）**逆序撤销，才能保证最后一次写入的是事务启动前的初始前镜像 $V_0$。

### 4.3 踩坑 3：为了跑分关闭 MySQL “双 1”持久化配置，导致机器断电丢订单且主从不一致

- **❌ 错误配置（`my.cnf` 中把 Redo 与 Binlog 刷盘降级为异步每秒刷盘）**：

```ini
innodb_flush_log_at_trx_commit = 0  # ❌ 提交时不写不刷 Redo，后台每秒刷一次，进程崩溃可能丢失尚未持久化事务，窗口受配置和调度影响
sync_binlog = 0                     # ❌ 依赖操作系统同步，断电可能丢失已提交事务的 binlog
```

- **✅ 正确配置（金融与核心交易库强制开启“双 1” + 依靠 Group Commit 保吞吐）**：

```ini
innodb_flush_log_at_trx_commit = 1  # ✅ 提交成功前确保相应 Redo 已同步，可通过组提交合并
sync_binlog = 1                     # ✅ 事务提交前同步其所属提交组的 binlog
```

- **详细原因**：违反 WAL 第二铁律（Commit 前日志必须落盘）会让 ACID 中的 **Durability（持久性）** 彻底失效。在现代 NVMe SSD 上配合 MySQL **Group Commit（组提交）**，开启“双 1”后的吞吐与尾延迟仍需按事务负载实测，切勿拿核心账务数据冒险。

### 4.4 踩坑 4：恢复时“跳过坏行”、先删旧日志再做 checkpoint，或 Windows 删文件前漏关流

- **不要跳过日志中间的未知操作**：末尾无换行的半行可以丢弃，但日志中间出现未知操作或多余 token 必须抛错停止恢复，否则后面的 `COMMIT` 可能错绑到前面的修改。
- **不要先删旧 WAL 再写 checkpoint**：崩溃若发生在删除后、新快照确认可恢复前，已提交数据会彻底丢失。
- **Windows 上 `~Scratch()` 删目录前务必先 `in.close()`**：未关闭的文件流句柄会阻止删除文件；析构清理应使用 `std::error_code` 重载避免异常传播。

---

## 五、自测与面试追问

1. 数据库内核里的 **Lock（锁）** 和 **Latch（闩）** 有什么本质区别？
2. 为什么 ARIES 的 Redo 阶段要“重演历史（Repeating History）”，把未提交的 Loser 事务也重做一遍，而不是只重做已提交的 Winner 事务？
3. 在 Steal + No-Force 策略下，如果一个脏页还没把对应的 WAL 日志刷盘就提前写回了磁盘，断电后会发生什么不可挽回的后果？

> [!tip]- 💡 点击查看解析
> 1. **Lock（事务逻辑锁） vs Latch（内存物理闩）**：
>    - **保护对象与周期**：**Lock** 保护表、行、间隙等数据库逻辑内容，由事务按所选协议持有（S2PL 的 S 锁可提前释放，SS2PL 全保留到结束）；**Latch**（如读写锁 `pthread_rwlock_t`）保护 Buffer Pool 页帧、B+ 树内存节点等内部数据结构，仅在单次读写内存的微秒级时间内持有。
>    - **死锁与回滚**：**Lock** 面对的是不可预测的用户 SQL 顺序，需要 Wait-For Graph 死锁检测与事务回滚；**Latch** 完全由数据库内核代码控制加锁顺序（如 B+ 树 Latch Crabbing 螃蟹锁），严禁发生死锁，也不支持回滚。
> 2. **为什么 Redo 必须 Repeating History？**
>    因为数据库使用的是**生理日志（Physiological Logging）**：一条日志记录的是“在 Page 5 的第 3 个槽位插入数据”。假设 Loser 事务 $T_1$ 先修改了 Page 5 引发页内空间移动（未刷盘），随后 Winner 事务 $T_2$ 也修改了 Page 5（未刷盘）。如果 Redo 跳过 $T_1$ 只重放 $T_2$，Page 5 的物理偏移量就全乱了！必须先在 Phase 2 把崩溃前一微秒的物理现场原封不动重演出来，Phase 3 才能安全地按逻辑逆序 Undo $T_1$。
> 3. **违反 WAL 先写日志铁律的后果**：
>    如果未提交脏页先落了盘，而包含其 **Before-Image（前镜像）** 的 WAL 日志还在内存里没落盘就断电了，重启后磁盘上已经是脏数据，但 WAL 文件里根本找不到它原来的旧值，ARIES 的 Phase 3 Undo 彻底无法回滚该脏页，直接破坏事务的 **Atomicity（原子性）**！

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] MySQL InnoDB 中的行锁（Record Lock）、间隙锁（Gap Lock）和临键锁（Next-Key Lock）分别锁住什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**行锁**只锁住具体的**索引记录**；**间隙锁**锁住两个索引记录之间的**开区间间隙**（阻止新行插入，防幻读）；**临键锁** = **行锁 + 间隙锁**，锁住**左开右闭区间**（如 `(5, 10]`），是 RR 级别默认的加锁单位。
> - **原理解释**：InnoDB 的行锁是加在**索引**上的——如果 `UPDATE` 或 `DELETE` 的 `WHERE` 条件没有命中任何索引，引擎被迫扫描整个聚簇索引，会给所有记录和间隙加锁，效果等价于**锁表**。间隙锁彼此之间**不互斥**（两个事务可以同时锁同一间隙），它只拦截别的事务往该间隙里 `INSERT`。
> - **常见误区**：以为两个事务对同一不存在的区间同时执行 `SELECT ... FOR UPDATE` 会互相阻塞——实际上它们会同时拿到间隙锁，直到随后各自尝试往该区间 `INSERT` 时才互相等待形成**死锁**。

### 2. [基础必答] 数据库中产生死锁后，InnoDB 怎么发现并解除？业务代码里如何尽量避免死锁？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：InnoDB 靠**等待超时（`innodb_lock_wait_timeout`）**和主动**死锁检测（构建等待图 Wait-for Graph 查环）**解除死锁，发现成环后会回滚代价较小的事务；业务侧最有效的预防是**按固定顺序加锁**和**缩短事务**。
> - **原理解释**：例如转账事务 A 先锁账户 1 再锁账户 2，事务 B 先锁账户 2 再锁账户 1，就极易构成循环等待。如果所有代码都约定“先按账户 ID 从小到大排序再加锁”，循环等待条件就被彻底打破。此外，合理建索引缩小锁范围、在允许时改用 `READ COMMITTED`（关闭间隙锁）也能显著降低死锁概率。
> - **常见误区**：在应用代码里把数据库报错“Deadlock found”当成系统彻底故障直接返回 500——其实被回滚的事务是安全撤销的，业务侧通常应该对幂等事务做有限次**重试**。

### 3. [易混辨析] MySQL 的 Redo Log、Undo Log 和 Binlog 有什么区别？为什么 Redo Log 是循环写而 Binlog 是追加写？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：**Undo Log**（InnoDB 层，逻辑日志）管回滚与 MVCC；**Redo Log**（InnoDB 层，物理日志）管崩溃恢复与持久性；**Binlog**（Server 层，逻辑日志）管主从复制与归档备份。
> - **原理解释**：Redo Log 记录的是“某个数据页改了什么”，只要对应的脏页已经刷盘持久化，那段旧 Redo Log 就可以覆盖重用，因此采用**固定大小循环写**。而 Binlog 需要保留完整历史变更供从库拉取和按时间点恢复（PITR），绝不能随意覆盖旧日志，因此采用**追加写**并在写满时滚动新建文件。
> - **常见误区**：以为有了 Binlog 就可以关掉 Redo Log——Binlog 是 Server 层日志，没有“按页定位哪些修改已刷盘、哪些没刷盘”的物理信息，无法独自完成 InnoDB 崩溃恢复（crash-safe）。

### 4. [机制追问] MySQL 为什么需要“两阶段提交（2PC）”来协调 Redo Log 和 Binlog？崩溃恢复时怎么裁决？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：为了防止事务提交一半宕机时，**Redo Log 和 Binlog 状态不一致**（导致主库恢复出来的数据和从库同步到的数据对不上）。
> - **原理解释**：两阶段提交流程是：① 写 Redo Log 并标为 **`PREPARE`** 状态并刷盘；② 写 **Binlog** 并刷盘；③ 将 Redo Log 改为 **`COMMIT`** 状态。崩溃重启恢复时：若 Redo Log 已是 `COMMIT`，直接提交；若 Redo Log 是 `PREPARE`，就去查 Binlog 里有没有对应事务记录——**有则提交，没有则回滚**。
> - **常见误区**：以为“先写完 Redo Log 再写 Binlog”就万事大吉。如果写完 Redo Log 后宕机且 Binlog 没写上，主库恢复时有了这笔交易，从库却永远同步不到这笔交易，造成主从数据永久分叉。

### 5. [易混辨析] 什么是严格两阶段封锁（Strict 2PL）？为什么数据库不采用普通 2PL（提前放锁）？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：普通 2PL 允许事务在“收缩阶段”边执行边提前放锁，但这会导致**级联回滚**；**Strict 2PL** 要求所有写锁（排他锁 X 锁）必须**一直持有到事务彻底提交或回滚后才释放**。
> - **原理解释**：假设事务 A 修改了行 X 后提前释放了 X 锁，事务 B 随即读到了 A 改过的值并继续操作；结果 A 后来出错回滚了，B 刚才读到的就是脏数据，也必须跟着一起回滚（级联回滚）。Strict 2PL 通过持有写锁到事务结束，从根源上杜绝了脏读和级联回滚。
> - **常见误区**：在业务事务里把耗时的外部 HTTP 调用或文件上传塞进数据库事务内部，导致持锁时间被拉长几秒钟，直接拖垮整张表的并发吞吐。

## 六、本课通关打卡

- [ ] 我能讲清普通 2PL 与 Strict 2PL 的区别，并已编译运行 `exp1_deadlock.cpp` 验证有向图三色 DFS 判环与 Wait-Die Wound-Wait 策略。
- [ ] 我已编译运行 `exp2_aries.cpp`，亲手验证了 Steal + No-Force 下 简化 Analysis Redo Undo 与连续两次恢复；理解这不是真实二次断电验证。
- [ ] 我能脱离笔记画出意向锁（IS/IX/S/SIX/X）兼容性矩阵，并能回答 Lock vs Latch、MySQL Redo/Binlog 两阶段提交的核心原理。


### 实验真实性边界

MiniARIES 的“磁盘”和 WAL 都是进程内容器，没有文件读写、fsync、截断日志处理、真实崩溃重启、DPT/模糊检查点或 END 记录。示例只针对指定日志与事务访问序列；不能据此证明完整 ARIES、任意多事务恢复顺序或真实断电耐久性。实验 1 只是等待图检测和时间戳裁决，也没有实现 S/X 锁管理器。理论图与小程序分别标明范围，避免把跑通内存模拟器当成数据库内核完成。

---

## 巩固自测与动手改写

### 最小单键 WAL 前缀恢复教学机制模型（C++17，非真实 `fsync` 掉电实测）

> [!warning] 实验边界说明
> 下面的 `Scratch` + `recover` 是**纯教学恢复机制模型**（使用 `std::ofstream` 写临时文件并读回校验前缀恢复规则，**没有调用 Linux `fsync(fd)` 目录 `fsync` 或 Windows `FlushFileBuffers`，未做真实掉电实验**），适合与上文 `MiniARIES` 模拟器对照阅读。

**预测**：事务 `1` 已提交（`visible = 7`），随后读到 `2 SET tea 9\n3 COMMIT\n`。`recover` 会返回 `7`、返回 `9`，还是报错？如果删去最后那个 `\n`，又会怎样？

> [!hint]- 想忽略最后一行时
> 先看最后一行有没有结束标记 `\n`；若行完整，再核对 `pending->first` 与提交行的事务号。

> [!tip]- 展开核对
> 报错！完整行必须校验，事务 `3` 不能提交事务 `2` 的修改。若删去最后一个 `\n`，`find('\n')` 找不到行尾就把最后一段当成未写完尾行直接丢弃，同时结束时舍弃未提交的 `pending`（事务 `2`），反而返回 `7`。

#### 执行轨迹表

| 输入 语句 | `pending` | `visible` | 行为说明 |
| :--- | :--- | :--- | :--- |
| `"1 SET tea 7\n"` | `{1, 7}` | `nullopt` | 仅暂存候选值，若此时结束则返回空。 |
| `"1 COMMIT\n"` | `nullopt` | `7` | 事务号匹配，公布到 `visible` 并清空 `pending`。 |
| `"2 SET tea 9"`（无 `\n`） | `nullopt` | `7` | 尾行不完整，`find('\n')` 返回 `npos` 并跳出循环。 |
| 若改为 `"2 SET tea 9\n"` | `{2, 9}` | `7` | 完整但无 `COMMIT`，结束时自动舍弃 `pending`。 |
| 若再追加 `"2 COMMIT\n"` | `nullopt` | `9` | 匹配提交，公布 `9`。 |

```cpp
// C++17：单写者、单键 WAL 前缀恢复教学模型（未调用 fsync/FlushFileBuffers，非掉电实测）
#include <filesystem>
#include <fstream>
#include <iostream>
#include <iterator>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <utility>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}

// 用目录创建的成功结果取得所有权；只清理自己的精确路径。
struct Scratch {
    std::filesystem::path dir;
    Scratch() {
        const auto root = std::filesystem::temp_directory_path();
        for (int i = 0; i < 10000; ++i) {
            const auto candidate = root / ("cpp17-journal-demo-" + std::to_string(i));
            if (std::filesystem::create_directory(candidate)) {
                dir = candidate;
                return;
            }
        }
        throw std::runtime_error("无法创建独立临时目录");
    }
    Scratch(const Scratch&) = delete;
    Scratch& operator=(const Scratch&) = delete;
    ~Scratch() {
        std::error_code ec;
        std::filesystem::remove(dir / "journal.txt", ec);
        std::filesystem::remove(dir, ec); // 只删除空目录，从不递归。
    }
};

// 教学格式：单写者、事务不交错、一个 SET 后紧跟同号 COMMIT。
std::optional<int> recover(const std::string& bytes) {
    std::optional<std::pair<int, int>> pending;
    std::optional<int> visible;
    std::size_t begin = 0;
    while (true) {
        const auto end = bytes.find('\n', begin);
        if (end == std::string::npos) break; // 没有换行的尾行视为未完成。
        std::istringstream line(bytes.substr(begin, end - begin));
        int tx = 0;
        std::string op, key, extra;
        int value = 0;
        require(static_cast<bool>(line >> tx >> op) && tx > 0, "损坏的记录头");
        if (op == "SET") {
            require(!pending && static_cast<bool>(line >> key >> value), "SET 不完整或交错");
            require(key == "tea" && !(line >> extra), "SET 字段错误");
            pending = std::make_pair(tx, value); // 仅暂存，尚不对外可见。
        } else if (op == "COMMIT") {
            require(!(line >> extra) && pending && pending->first == tx, "孤立的 COMMIT");
            visible = pending->second; // 完整提交后才更新恢复结果。
            pending.reset();
        } else {
            throw std::runtime_error("未知操作，停止恢复");
        }
        begin = end + 1;
    }
    return visible; // 末尾尚未提交的 pending 自动丢弃。
}

int main() {
    try {
        Scratch scratch;
        const auto file = scratch.dir / "journal.txt";
        std::ofstream out(file, std::ios::binary);
        require(static_cast<bool>(out), "打开输出失败");
        out << "1 SET tea 7\n1 COMMIT\n2 SET tea 9"; // 模拟截断的尾行。
        out.flush();
        require(static_cast<bool>(out), "flush 失败");
        out.close();
        require(static_cast<bool>(out), "close 失败");
        // flush/close 不等于 fsync 或断电持久性，此处只验证普通文件读回。
        std::ifstream in(file, std::ios::binary);
        require(static_cast<bool>(in), "打开输入失败");
        const std::string bytes((std::istreambuf_iterator<char>(in)),
                                std::istreambuf_iterator<char>());
        require(!in.bad(), "读取失败");
        in.close(); // 在 Scratch 清理之前释放句柄，兼容 Windows。
        const auto value = recover(bytes);
        require(value && *value == 7, "恢复暴露了未提交值");
        std::cout << "recovered tea=" << *value << " incomplete_tail_ignored\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

### 六道自测检查题（教学自编）

#### Q01 · 新学

> [!question] 检查 1/6
> `ofstream.flush` 成功是否说明掉电后一定保留？

> [!tip]- 回答后核对
> 不说明。它同步流的缓冲，底层系统和设备还有自己的缓存与协议。需要平台持久化接口、错误处理及明确硬件 文件系统故障假设；本例只验证普通文件读回。

- [ ] 能独立回答，并说明适用边界。

#### Q02 · 巩固

> [!question] 检查 2/6
> 上面的 `recover` 示例为什么恢复为 `7` 而不是 `9`？

> [!tip]- 回答后核对
> 事务 `1` 有完整 `SET` 与匹配 `COMMIT`，所以公布 `7`；事务 `2` 没有尾部换行，也没有提交记录，不能应用 `9`。`pending` 与 `visible` 分离，完整 `SET` 本身不产生提交。

- [ ] 能独立回答，并说明适用边界。

#### Q03 · 新学

> [!question] 检查 3/6
> 有换行但缺失 `COMMIT` 的末尾 `SET` 怎么办？

> [!tip]- 回答后核对
> 解析为 `pending`，恢复结束时舍弃，不更改 `visible`。单写者顺序格式下这表示事务未提交；若实际系统允许交错事务，需要按事务表恢复，不能直接套这个单 `pending` 模型。

- [ ] 能独立回答，并说明适用边界。

#### Q04 · 新学

> [!question] 检查 4/6
> Linux `fsync` 文件后，目录项一定也同步了吗？

> [!tip]- 回答后核对
> 不一定。Linux 手册单独指出目录项持久可能需要对目录描述符 `fsync`。创建、替换、重命名应有完整同步协议；Windows 需对应平台实现，本例没有执行这些底层 API。

- [ ] 能独立回答，并说明适用边界。

#### Q05 · 复习

> [!question] 检查 5/6
> 为什么显式 `close` 后还检查 `out`？析构不是会关文件吗？

> [!tip]- 回答后核对
> 析构负责释放资源，但业务成功判定还需要观察写出或关闭失败。显式 `close` 后检查流状态能把错误带回主路径；检查通过仍不自动获得断电持久性。

- [ ] 能独立回答，并说明适用边界。

#### Q06 · 新学

> [!question] 检查 6/6
> checkpoint 为什么不能先删日志再写快照？

> [!tip]- 回答后核对
> 崩溃可能发生在删除后、快照可恢复前，已提交数据会两边都丢。必须先建立并确认可恢复快照及其元数据，再按协议回收日志；本例未实现 checkpoint。

- [ ] 能独立回答，并说明适用边界。

### 动手改写练习（EX）

> [!question] 改写任务
> 基于上面内嵌的 `Scratch` + `recover` 程序，给 `recover` 增加三个内存字符串用例：完整事务 `2` 恢复为 `9`；事务 `2` 只有完整 `SET` 仍为 `7`；中间未知操作应抛异常。保留真实文件演示和独立临时目录清理。

> [!hint]- 卡住时先看提示
> 思路：在 `recover` 的三个字符串用例里，分别验证“有提交记录的事务生效”“缺提交记录的未完事务被忽略”“遇到未知操作抛异常”，不要改动原有真实文件演示的清理逻辑。

> [!tip]- 参考方法与验收
> 在 `main` 调用 `recover("1 SET tea 7\n1 COMMIT\n2 SET tea 9\n2 COMMIT\n")` 并检查 `9`；去掉末尾 `COMMIT` 时检查 `7`；用带换行的 `"1 BAD\n"` 在局部 `try/catch` 中确认 `std::runtime_error`。不要改成跳过坏行。完整性格式与断电持久性仍分开记录。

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


## 原始依据与本次核验

核验日期：2026-11-28。以下仅支持列出的修订点；`source_books` 是阅读线索，不表示已逐章核验。

- [CMU 15-445 Spring 2026 Lecture 18，课件页码 19](https://15445.courses.cs.cmu.edu/spring2026/slides/18-twophaselocking.pdf)：直接核对 S2PL、SS2PL 和 Rigorous 三种定义（PDF 第 34 页）；未以书籍章次代替核验。
- [CMU 15-445 Spring 2026 Lecture 23](https://15445.courses.cs.cmu.edu/spring2026/slides/23-recovery.pdf)：核对 WAL、重演历史和 Undo 日志三个概念；未逐页审查或复现完整恢复算法。
- [IBM Research ARIES 原论文目录页](https://research.ibm.com/publications/aries-a-transaction-recovery-method-supporting-fine-granularity-locking-and-partial-rollbacks-using-write-ahead-logging)：仅核对论文题名、作者与发表信息；未取得并通读论文全文，不据此声称全文核验。
- [MySQL 8.4 InnoDB 参数手册](https://dev.mysql.com/doc/refman/8.4/en/innodb-parameters.html#sysvar_innodb_flush_log_at_trx_commit)：核对提交日志写入 同步配置，具体收益须实测。
- [MySQL 8.4 sync_binlog](https://dev.mysql.com/doc/refman/8.4/en/replication-options-binary-log.html#sysvar_sync_binlog)：核对 binlog 同步和组提交的关系；同步可靠性仍受系统及存储实现约束。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[DB-05_事务ACID隔离级别与MVCC_ReadView]]
- **下一课**：终点：已完成全部 149 课
- **进度打勾**：[[00_学习总控台(MOC)#09. 存储与数据库系统（6 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

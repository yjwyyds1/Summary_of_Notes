---
id: DB-01
title: "关系模型、SQL 逻辑执行顺序、JOIN 物理算法与窗口函数"
aliases:
  - DB-01
  - 关系模型与SQL执行顺序
  - Hash Join与窗口函数
module: "09_存储与数据库系统(CMU_15-445与DDIA核心)"
source_books:
  - "CMU 15-445 Database Systems (Andy Pavlo) — Lec 01, 02, 11"
  - "Designing Data-Intensive Applications (DDIA) — Ch.2 Data Models & Query Languages"
prerequisites:
  - "[[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]]"
  - "[[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]]"
status: todo
estimated_minutes: 55
tags:
  - database
  - sql
  - cmu-15445
  - ddia
  - query-execution
---

# DB-01：关系模型、SQL 逻辑执行顺序、JOIN 物理算法与窗口函数

> [!abstract] 🧭 本课定位
> 学完本课，你能从底层关系代数视角看透 SQL 9 步逻辑求值流水线，掌握四大物理 JOIN 算子（含 Grace Hash Join 落盘分区）的 I/O 代价选型，并避开窗口函数 `ROWS` 与 `RANGE` 帧及 `NULL` 三值逻辑的经典线上事故。
> - **关联阅读**：[[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]]（Hash Join 内存哈希表）、[[CSAPP-06_Cache_Line组相联映射与局部性优化]]（CPU 缓存局部性与列存向量化执行）
> - **上一课**：无（本模块开篇） ｜ **下一课**：[[DB-02_磁盘Slotted-Page与Buffer_Pool_LRU-K]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在 1970 年 Edgar F. Codd 提出**关系模型（Relational Model）**之前，主流数据库（如 IBM IMS 层次库与 CODASYL 网状库）要求程序员在业务代码里手写物理磁盘指针跳转路径。一旦业务新增查询维度或调整底层存储结构，所有上层应用代码全部报废重写。

关系模型与 SQL 最伟大的工程突破，就是用**声明式语言（Declarative Query Language）**把“**你要什么数据（What）**”与“**引擎底层怎么找数据（How）**”彻底解耦。然而如果不懂数据库把 SQL 翻译成物理算子的内部规则，日常开发中会频繁踩中三大痛点：

1. **书写顺序与求值顺序错位导致语法报错或语义静默篡改**：明明在 `SELECT` 里写了 `salary * 12 AS annual`，紧接着 `WHERE annual > 300000` 却直接报错“列不存在”；写 `LEFT JOIN` 想保留无订单用户，随手加一句 `WHERE o.status = 'PAID'` 却把无订单用户全删光了。
2. **不懂物理 JOIN 算子导致线上慢查询雪崩**：两张 50 万行的无索引表做关联，朴素嵌套循环需要做 $2.5 \times 10^{11}$ 次比对把 CPU 跑死，而改用 **Hash Join** 只需在内存中扫一遍大表，几十毫秒即可返回。
3. **聚合折叠丢失明细行**：`GROUP BY` 会强行把同一部门的多名员工压成 1 行汇总值；想同时保留每名员工的明细并算出“部门内薪资排名”或“逐笔账户流水余额”，不用**窗口函数**就只能写极慢的自连接子查询。

当然关系模型也有**明确适用边界**（详见 DDIA 第 2 章）：对于字段高度动态嵌套的无模式文档（适合文档数据库）或需要连续跳 6~10 层的社交 反欺诈关系网遍历（多表 `JOIN` 爆炸，适合专用图数据库），不应强行拆成几十张范式化关系表。

> [!summary] ⚡ 核心结论
> 1. **SQL 9 步逻辑执行顺序**：`FROM / ON / JOIN` $\to$ `WHERE` $\to$ `GROUP BY` $\to$ `HAVING` $\to$ `WINDOW` $\to$ `SELECT` $\to$ `DISTINCT` $\to$ `ORDER BY` $\to$ `LIMIT`。
> 2. **物理 JOIN 选型铁律**：小表驱动且内表有索引选 **Index Nested Loop Join**；数据已有序或非等值范围连接选 **Sort-Merge Join**；无索引大表等值连接必选 **Hash Join**。
> 3. **Grace Hash Join 落盘秘诀**：内存装不下小表时，先用哈希函数 $h_1$ 把两表同步切分落盘，再用**独立哈希函数 $h_2$** 逐桶读入内存 Build/Probe，总磁盘 I/O 仅需 $3(M + N)$ 页且全是顺序读写。
> 4. **窗口函数默认帧陷阱**：`OVER (ORDER BY ...)` 不写帧边界时，SQL 标准默认采用 `RANGE`（会把排序值相等的同行全部打包提前累加），算流水余额务必显式声明 `ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW`。

---

## 二、核心原理分步讲透

### 2.1 SQL 9 步逻辑求值流水线（为什么书写顺序 $\neq$ 执行顺序）

人类写 SQL 总是以 `SELECT` 开头，但数据库查询引擎在逻辑上维护的是一条**虚拟表（Virtual Table）加工流水线**——每一步接收上一步产出的虚拟表，加工后交给下一步：

```mermaid
flowchart TD
    S1["1. FROM / ON / JOIN (连表与补 NULL)"] --> S2["2. WHERE (逐行过滤)"]
    S2 --> S3["3. GROUP BY (按组折叠)"]
    S3 --> S4["4. HAVING (按组过滤)"]
    S4 --> S5["5. WINDOW (窗口函数计算)"]
    S5 --> S6["6. SELECT (列投影与起别名)"]
    S6 --> S7["7. DISTINCT (结果集去重)"]
    S7 --> S8["8. ORDER BY (全局排序)"]
    S8 --> S9["9. LIMIT / OFFSET (截断输出)"]
```

把这条流水线拆成 4 个关键节点，所有 SQL 诡异现象瞬间迎刃而解：
- **节点 A（第 1 步 vs 第 2 步：`ON` 与 `WHERE` 的生死之别）**：在 `A LEFT JOIN B ON ...` 中，第 1 步先拿 `ON` 匹配两表，紧接着**立刻为没匹配上 `B` 的 `A` 表行补齐一排 `NULL` 列**放入虚拟表 `VT1`；第 2 步 `WHERE` 再对 `VT1` 逐行过滤。如果你在 `WHERE` 里写 `B.status = 'PAID'`，刚才好不容易补进来的 `B.status IS NULL` 行在 `WHERE` 里判为 `UNKNOWN` 被当场清退，`LEFT JOIN` 彻底退化成 `INNER JOIN`！
- **节点 B（第 2 步 vs 第 4 步：`WHERE` 与 `HAVING`）**：`WHERE` 在分组之前过滤原始明细行，因此既不能写 `SUM()` 等聚合函数，也能尽早减少参与分组的数据量；`HAVING` 在 `GROUP BY` 折叠之后专门过滤分组聚合结果（如 `HAVING COUNT(*) >= 5`）。
- **节点 C（第 5 步 `WINDOW` 的卡位）**：窗口函数在第 5 步求值——晚于 `WHERE / GROUP BY / HAVING`，早于 `SELECT`。这意味着① **窗口函数里可以直接包裹聚合结果**（如 `RANK() OVER (ORDER BY SUM(amount) DESC)`）；② **`WHERE` 里绝不能直接过滤窗口函数结果**（求每部门前 3 名必须套一层 CTE `WITH t AS (...) SELECT * FROM t WHERE rk <= 3`）。
- **节点 D（第 6 步 vs 第 8 步：`SELECT` 别名可见性）**：直到第 6 步 `SELECT` 投影时，列的别名（`AS annual`）才正式绑定生成。因此排在第 2~5 步的子句统统看不见该别名，只有排在第 8 步的 `ORDER BY annual DESC` 才能合法使用它！

### 2.2 四大物理 JOIN 算子机理与 Grace Hash Join 两阶段推导

SQL 只声明了 `R JOIN S ON R.id = S.id`，但磁盘上的表以固定大小的数据页（Page，如 `4 KB` 或 `16 KB`）存储。假设外表 $R$ 占 $M$ 页（共 $|R|$ 行），内表 $S$ 占 $N$ 页（共 $|S|$ 行），数据库 Buffer Pool 分配给该算子的内存为 $B$ 页，CMU 15-445 总结了四种核心物理实现：

1. **块嵌套循环连接（Block Nested Loop Join, BNLJ）**：
   - 若蠢到每读 $R$ 的 1 行就全表扫一遍 $S$（Simple NLJ），磁盘 I/O 高达 $M + |R| \cdot N$ 页。
   - BNLJ 榨干内存：留 1 页读内表 $S$、1 页写输出，把剩下 **$B - 2$ 页全部装满外表 $R$ 的数据块**，每装满一车才扫一遍内表 $S$，I/O 骤降至 $M + \lceil M / (B - 2) \rceil \cdot N$。这也是“**永远用小表做驱动表（外表）**”的物理根源。
2. **索引嵌套循环连接（Index Nested Loop Join, INLJ）**：
   - 若内表 $S$ 的连接键上建有 B+ 树索引（树高通常 3~4 层），则无需全表扫 $S$，对外表 $R$ 的每一行去 B+ 树里做一次点查即可，I/O 为 $M + |R| \cdot C_{\text{idx}}$。当外表经过 `WHERE` 过滤只剩几百行时极快；但若外表有几十万行，海量随机回表 I/O 反而不如顺序扫盘的 Hash Join。
3. **排序归并连接（Sort-Merge Join, SMJ）**：
   - 先用外部归并排序把 $R$ 和 $S$ 按连接键排好序，再用双指针从头到尾同步推进扫描一遍。如果两表本来就顺着聚簇索引有序读出，则省掉排序阶段，直接以 $M + N$ 线性完成，且能支持 `<`、`>=` 等范围连接。
4. **哈希连接（Hash Join）与外部 Grace Hash Join**：
   - 针对**无索引大表等值连接（`=`）**的终极武器。若内存装得下小表 $R$，直接 **Build** 阶段扫一遍 $R$ 建立内存哈希表，再 **Probe** 阶段流式扫一遍大表 $S$ 查哈希表，仅需 $M + N$ 次 I/O！
   - **追问：如果两张表各有 100 GB，连小表也塞不进 4 GB 内存怎么办？** 答案是 **Grace Hash Join** 两阶段分治：

```mermaid
flowchart TD
    subgraph P1["阶段 1: Partition 哈希同构分区 (使用哈希函数 h1)"]
        R["外表 R (M 页)"] -->|"h1(key) mod K"| RP["磁盘桶 R0, R1 .. Rk-1"]
        S["内表 S (N 页)"] -->|"h1(key) mod K"| SP["磁盘桶 S0, S1 .. Sk-1"]
    end
    subgraph P2["阶段 2: Build & Probe 逐桶内存连接 (使用独立哈希函数 h2)"]
        RP -->|"整桶读入内存 Ri"| HT["内存哈希表 (由 h2 散列)"]
        SP -->|"流式逐页扫描 Si"| HT
        HT --> OUT["输出匹配结果元组"]
    end
```

为什么 Grace Hash Join 如此高效？把账算清楚：
- **为什么只配对同号桶 $R_i$ 与 $S_i$**：因为相同的连接键 `key` 经过同一个函数 $h_1$ 必然落入完全相同的桶号 $i$，不同桶号（如 $R_0$ 与 $S_1$）绝不可能相等，直接免去跨桶比对！
- **为什么第 2 阶段必须换一个独立的哈希函数 $h_2$**：桶 $R_i$ 里的所有元素之所以聚在一起，正是因为它们的 $h_1(\text{key}) \bmod K$ 完全相同！如果进内存建哈希表还用 $h_1$，整桶数据会 100% 撞进同一个哈希槽退化成单链表。
- **总磁盘 I/O 精确核算**：阶段 1 读一遍两表 $(M+N)$ + 分区写回磁盘 $(M+N)$ = $2(M+N)$；阶段 2 逐对读入各桶 $(M+N)$，合计仅需 **$3(M + N)$ 页纯顺序磁盘 I/O**！

| 物理 JOIN 算子 | 磁盘 I/O 代价（页） | 连接条件限制 | 最佳出场时机 | 核心软肋 |
| :--- | :--- | :--- | :--- | :--- |
| **Block Nested Loop** | $M + \lceil M/(B-2) \rceil \cdot N$ | 任意条件（含 `!=`, `<`） | 无法用索引且非等值的兜底 | 两张大表关联时复杂度退化为 $O(M \cdot N)$ |
| **Index Nested Loop** | $M + \|R\| \cdot C_{\text{idx}}$ | 索引支持的比较符 | 外表极小 + 内表连接键有索引 | 外表行数大时引发海量随机磁盘 I/O |
| **Sort-Merge Join** | 排序 + $(M + N)$ | 等值或范围不等式 | 输入天然有序（走 B+ 树索引）或需排序输出 | 某键值大量重复时需反复回退指针重扫 |
| **Grace Hash Join** | $3(M + N)$（内存够则 $M+N$） | **严格仅限等值连接 `=`** | 无索引大表关联 OLAP 分析查询 | 极端数据倾斜（Skew）导致单桶超内存需递归分区 |

### 2.3 窗口函数：排名三剑客与 `ROWS` vs `RANGE` 帧边界陷阱

窗口函数的标准语法为 `函数() OVER (PARTITION BY 分区列 ORDER BY 排序列 [帧子句])`。它与 `GROUP BY` 的本质区别是：**`PARTITION BY` 只把数据按逻辑分组划界，绝不折叠合并原始行**，每行算完后依然原封不动保留。

面试必考第一点是**三大排名窗口函数**在遇到并列值时的行为差异（假设同部门三人薪资为 `28000, 28000, 22000`）：
- `ROW_NUMBER()`：强行分配唯一递增物理行号 $\to$ 输出 **`1, 2, 3`**（常用于分页去重或精确取 Top-K 条记录）。
- `RANK()`：奥运奖牌榜规则，并列占坑、后续跳号（两个并列金牌后直接发铜牌）$\to$ 输出 **`1, 1, 3`**。
- `DENSE_RANK()`：密集排名规则，并列不占坑、后续连续递增 $\to$ 输出 **`1, 1, 2`**（常用于“取薪资前 3 高的档位”）。

面试与生产环境最隐蔽的大坑是**窗口帧（Window Frame）的默认行为**！当你写下 `SUM(salary) OVER (PARTITION BY dept_id ORDER BY salary DESC)` 而不写帧边界时，SQL 标准**默认补全的不是物理行 `ROWS`，而是逻辑值域 `RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW`**：

| 物理行序与员工薪资 | 显式写 `ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW` | 不写帧边界（默认触发 `RANGE ... CURRENT ROW`） | 为什么默认 `RANGE` 会突变？ |
| :--- | :--- | :--- | :--- |
| **第 1 行：Alice (28000)** | **`28000`**（严格只累加第 1 行自己） | **`56000`**（第 1 行就变成了 56000！） | `RANGE` 按**排序键的值**划定终点：所有薪资 `>= 28000` 的同行（含第 2 行 Cathy）被视为同一 Peer Group 一次性全算进去！ |
| **第 2 行：Cathy (28000)** | **`56000`**（`28000 + 28000`） | **`56000`** | 与 Alice 处于同一值域帧边界 |
| **第 3 行：Bob (22000)** | **`78000`**（`56000 + 22000`） | **`78000`** | 累加所有薪资 `>= 22000` 的行 |

结论非常明确：只要做**逐笔流水累加、滑动均值（如近 7 行均值 `ROWS BETWEEN 6 PRECEDING AND CURRENT ROW`）**，永远手工显式写上 `ROWS`，严禁依赖默认 `RANGE`！

> [!note]- 🔎 进阶拓展：PostgreSQL `EXPLAIN ANALYZE` 算子树解读与火山 向量化执行引擎
> 1. **自底向上阅读真实物理执行计划**（以 PostgreSQL 16 执行带过滤、连接与窗口排名的 SQL 为例）：
>    ```text
>    WindowAgg  (actual time=12.4..15.8 rows=40000 loops=1)
>      -> Sort  (Sort Key: d.dept_id, e.salary DESC)
>           -> Hash Join  (Hash Cond: (e.dept_id = d.dept_id))
>                -> Seq Scan on employees e  (Filter: (salary > 15000))  -- 谓词下推：先过滤再进 Join！
>                -> Hash  (Buckets: 1024  Batches: 1  Memory Usage: 12kB) -- Batches=1 说明纯内存完成，未触发落盘！
>                     -> Seq Scan on departments d
>    ```
>    若看到 `Batches: 8`，就说明 `work_mem` 内存不足，PostgreSQL 已自动退化为落盘分区的 Hybrid Grace Hash Join！
> 2. **火山模型（Volcano Model）vs 向量化执行（Vectorized Execution）**：
>    - 传统行存 OLTP（MySQL PostgreSQL）采用**火山迭代器模型**，每个物理算子实现虚函数 `Next()`，上层每调一次 `Next()` 下层只吐出 **1 行元组**——逻辑极度解耦，但百万行查询会产生数百万次虚函数调用与分支预测失败，CPU 指令缓存（I-Cache）压力极大。
>    - 现代列存 OLAP 引擎（ClickHouse DuckDB Velox）改为**向量化模型**：每次 `Next()` 吐出 **1024 ~ 4096 行紧致列数组（Vector Batch）**，算子内部变成无分支紧凑循环，直接触发 CPU AVX-512 SIMD 单指令多数据流并行加速！

---

## 本章用到的头文件、API 与命令参数

> [!note] 本章两个 C++ 实验均为纯标准库、跨平台内存算子模拟（无真实数据库连接）。通用容器与算法基础见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]，编译参数见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `std::unordered_map`（Build 与 Probe 差异）

Hash Join 的 Build 阶段用 `hash_table[k] = &d` 写入，Probe 阶段**必须用 `find()`**：

```cpp
if (auto it = hash_table.find(e.dept_id); it != hash_table.end()) { // C++17 带初始化语句的 if
    // 命中部门
}
```

- 头文件：`<unordered_map>`（C++11）；`if (init; cond)` 为 **C++17** 语法。
- 易错点：Probe 阶段若错用 `operator[]`，会给不存在的 `dept_id=99` 静默插入空指针；`hash_table` 存的是 `&d` 裸指针，建表后 `depts` 不可 `push_back` 扩容，否则指针悬垂。
- 其余 `std::vector`、`std::sort`（比较器须满足严格弱序，写 `<=` `>=` 是 UB；并列保序用 `std::stable_sort`）、`std::string` `std::cout` 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

### 本章关键 SQL 子句与陷阱

- **`LEFT JOIN ... ON` vs `WHERE`**：`ON` 在补 `NULL` 前筛右表，`WHERE` 在补完 `NULL` 后筛整行。把右表条件错写进 `WHERE` 会把未匹配左表行过滤掉，导致 `LEFT JOIN` 静默退化为 `INNER JOIN`。
- **`WITH cte AS (...)`**：因为 `WHERE` 早于 `WINDOW` 执行，不能在同层 `WHERE` 中引用 `ROW_NUMBER()` 别名，需用 CTE 包一层再在外层 `WHERE rn <= 3`。
- **窗口函数与帧子句**：`ROW_NUMBER()` 连续不并列；`RANK()` 并列跳号（1,1,3）；`DENSE_RANK()` 并列不跳号（1,1,2）。显式写 `ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW` 按物理行累加；省略帧子句且带 `ORDER BY` 时默认是 `RANGE`，会把同值并列行提前合并累加。
- **`NOT EXISTS` vs `NOT IN`**：`NOT IN` 受三值逻辑影响，子查询只要混入 1 个 `NULL`，整条查询永远返回 0 行；生产一律优先 `NOT EXISTS (SELECT 1 ...)`。

### 本章编译与运行命令

```bash
mkdir -p ~/cs-lab/db-01 && cd ~/cs-lab/db-01
g++ -std=c++20 -O2 -Wall -Wextra <src.cpp> -o <bin> && ./<bin>
```

- 两个实验同样兼容 `-std=c++17`；`-Wall -Wextra` 用于开启严格告警。

---

## 三、动手实践：分步拆解与可运行实验

光背 SQL 概念很容易忘，本节我们用 C++20 亲手实现数据库内核里的两个核心物理算子——**实验 1 实现带谓词下推的内存 Hash Join 算子**，**实验 2 实现 WindowAgg 算子并同屏对比 `RANK` `DENSE_RANK` 与 `ROWS` `RANGE` 帧差异**。

### 步骤 0：创建本课实验目录

```bash
mkdir -p ~/cs-lab/db-01 && cd ~/cs-lab/db-01
```

- **参数与符号解释**：
  - `mkdir -p`：若上级 `~/cs-lab` 或目标 `db-01` 目录不存在则一并创建，已存在也不报错。
  - `&&`：前一条建目录命令执行成功后，立即切换当前工作目录至 `~/cs-lab/db-01`。

---

### 实验 1：手写内存 Hash Join（Build Probe）与谓词下推验证

本实验模拟 SQL：`SELECT d.name, e.name, e.salary FROM depts d JOIN emps e ON d.dept_id = e.dept_id WHERE e.salary > 15000;`。同时对比“先做 `WHERE` 过滤再探测哈希表（谓词下推）”与“不提前过滤”的哈希探测次数。将以下代码保存为 `exp1_hash_join.cpp`：

```cpp
// 文件: exp1_hash_join.cpp
#include <iostream>
#include <string>
#include <unordered_map>
#include <vector>

struct Dept { int dept_id; std::string name; };
struct Emp  { int emp_id; int dept_id; std::string name; int salary; };

int main() {
    std::vector<Dept> depts = {{10, "Infra"}, {20, "AI"}};  // 小表 (外表 / Build 表)
    std::vector<Emp> emps = {                               // 大表 (内表 / Probe 表)
        {1, 10, "Alice", 28000}, {2, 10, "Dave", 12000},
        {3, 20, "Eve",   35000}, {4, 99, "Ghost", 25000}    // dept_id=99 无匹配部门
    };

    // Phase 1 [Build]: 扫描小表 depts，在内存中构建 dept_id -> Dept* 哈希表
    std::unordered_map<int, const Dept*> hash_table;
    hash_table.reserve(depts.size() * 2);
    for (const auto& d : depts) hash_table[d.dept_id] = &d;

    // Phase 2 [Probe]: 流式扫描大表 emps，配合谓词下推 (Predicate Pushdown)
    int probes_with_pushdown = 0;
    std::cout << "Dept\tEmp\tSalary\n";
    for (const auto& e : emps) {
        if (e.salary <= 15000) continue;  // 谓词下推: Dave(12000) 当场淘汰，省掉哈希查找!
        ++probes_with_pushdown;
        if (auto it = hash_table.find(e.dept_id); it != hash_table.end()) {
            std::cout << it->second->name << "\t" << e.name << "\t" << e.salary << "\n";
        }
    }
    std::cout << "[Stats] Total emps = " << emps.size()
              << ", Hash probes after pushdown = " << probes_with_pushdown << "\n";
    return 0;
}
```

#### 编译并运行实验 1

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_hash_join.cpp -o exp1_hash_join && ./exp1_hash_join
```

- **编译参数逐个解释**：
  - `-std=c++20`：启用 C++20 标准（支持带初始化语句的 `if (auto it = ...; it != ...)` 紧凑语法）。
  - `-O2`：开启二级性能优化。
  - `-Wall -Wextra`：开启全面编译期警告检查。
  - `-o exp1_hash_join`：指定输出可执行文件名为 `exp1_hash_join`。

#### 预期输出与结果解读

```text
Dept	Emp	Salary
Infra	Alice	28000
AI	Eve	35000
[Stats] Total emps = 4, Hash probes after pushdown = 3
```

- **怎么看输出**：
  1. `hash_table` 只存小表 `depts` 的 2 条记录指针（内存占用极小），大表 `emps` 无需缓存在内存，流式读过一遍即完成关联。
  2. `Dave (12000)` 被下推到扫描层的 `salary > 15000` 提前拦截，`Hash probes` 从 4 次降为 3 次；`Ghost (dept_id=99)` 探测哈希表未命中，自动实现 `INNER JOIN` 丢弃语义（若要改成 `LEFT JOIN` 保留左表 `emps`，只需在 `else` 分支输出 `"NULL"` 部门名即可！）。

---

### 实验 2：手写 WindowAgg 算子对比 `RANK` `DENSE_RANK` 与 `ROWS` `RANGE` 帧

本实验直接复现 2.3 节的并列薪资场景（`Infra` 部门含 `Alice 28000`、`Cathy 28000`、`Bob 22000`），在一次排序扫描中同时算出 `RANK`、`DENSE_RANK`、`ROWS` 物理累加和与 `RANGE` 默认值域累加和。将以下代码保存为 `exp2_window_frame.cpp`：

```cpp
// 文件: exp2_window_frame.cpp
#include <algorithm>
#include <iostream>
#include <string>
#include <vector>

struct Staff { int dept_id; std::string dept; std::string name; int salary; };

int main() {
    std::vector<Staff> rows = {
        {10, "Infra", "Bob", 22000}, {10, "Infra", "Alice", 28000},
        {10, "Infra", "Cathy", 28000}, {20, "AI", "Eve", 35000}, {20, "AI", "Frank", 26000}
    };
    // 1. Window Sort 算子: 按 (PARTITION BY dept_id ASC, ORDER BY salary DESC) 复合排序
    std::sort(rows.begin(), rows.end(), [](const Staff& a, const Staff& b) {
        if (a.dept_id != b.dept_id) return a.dept_id < b.dept_id;
        if (a.salary != b.salary)   return a.salary > b.salary;
        return a.name < b.name;
    });

    // 2. WindowAgg 算子: 对比 RANK / DENSE_RANK 与 ROWS / RANGE 累加帧
    std::cout << "Dept\tName\tSalary\tRANK\tDENSE\tROWS_Sum\tRANGE_Sum\n";
    int pos = 0, rnk = 0, dense = 0, rows_sum = 0;
    for (size_t i = 0; i < rows.size(); ++i) {
        bool new_part = (i == 0 || rows[i].dept_id != rows[i - 1].dept_id);
        pos      = new_part ? 1 : pos + 1;
        rows_sum = new_part ? rows[i].salary : rows_sum + rows[i].salary;
        rnk      = (new_part || rows[i].salary != rows[i - 1].salary) ? pos : rnk;
        dense    = new_part ? 1 : (rows[i].salary == rows[i - 1].salary ? dense : dense + 1);

        // RANGE 帧需要把后面所有同分区且同 salary 的并列同行 (Peer Group) 一并提前卷入!
        int range_sum = rows_sum;
        for (size_t k = i + 1; k < rows.size() && rows[k].dept_id == rows[i].dept_id
                               && rows[k].salary == rows[i].salary; ++k) {
            range_sum += rows[k].salary;
        }
        std::cout << rows[i].dept << "\t" << rows[i].name << "\t" << rows[i].salary << "\t"
                  << rnk << "\t" << dense << "\t" << rows_sum << "\t\t" << range_sum << "\n";
    }
    return 0;
}
```

#### 编译并运行实验 2

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_window_frame.cpp -o exp2_window_frame && ./exp2_window_frame
```

- **命令说明**：编译独立的窗口聚合实验程序 `exp2_window_frame.cpp` 并立即打印对照表。

#### 预期输出与结果解读

```text
Dept	Name	Salary	RANK	DENSE	ROWS_Sum	RANGE_Sum
Infra	Alice	28000	1	1	28000		56000
Infra	Cathy	28000	1	1	56000		56000
Infra	Bob	22000	3	2	78000		78000
AI	Eve	35000	1	1	35000		35000
AI	Frank	26000	2	2	61000		61000
```

- **逐列核对核心现象**：
  - 看 `Bob (22000)` 这一行：前面有两个并列 `28000`，因此 `RANK` 跳号输出 **`3`**，而 `DENSE` 连续输出 **`2`**。
  - 看第 1 行 `Alice (28000)`：`ROWS_Sum` 严格等于她自己的 `28000`，但 `RANGE_Sum` 却在第 1 行就直接蹦到了 **`56000`**（把并列的 `Cathy` 提前合并进来了）——这就是为什么线上写账单流水 SQL 绝不能漏写 `ROWS` 帧子句！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：`LEFT JOIN` 把右表过滤条件写在 `WHERE` 里，导致外连接静默退化为内连接

❌ **错误写法**：
```sql
-- 本意：查出所有用户及其已支付订单金额（没下过单的用户也要保留显示 NULL）
SELECT u.user_id, u.name, o.amount
FROM users u
LEFT JOIN orders o ON u.user_id = o.user_id
WHERE o.status = 'PAID';  -- 致命错误！无订单用户的 o.status 为 NULL，在此处被全部杀光！
```

✅ **正确写法**：
```sql
-- 把针对右表的匹配限制放进 ON 子句，在 JOIN 阶段过滤右表，未匹配上的左表行仍会补 NULL 保留！
SELECT u.user_id, u.name, o.amount
FROM users u
LEFT JOIN orders o ON u.user_id = o.user_id AND o.status = 'PAID';
```

- **原因解析**：按照 2.1 节的求值顺序，`ON` 在补 `NULL` 之前生效，只决定“哪些右表行有资格连上来”；而 `WHERE` 在补完 `NULL` 之后生效，对 `NULL = 'PAID'` 求值得到 `UNKNOWN`，直接把左表未匹配行清出结果集。

### 4.2 踩坑 2：同层 `WHERE` 直接过滤窗口函数，或求流水累计忘写 `ROWS` 帧

❌ **错误写法**：
```sql
-- 错误 1：WHERE 在第 2 步执行，WINDOW 在第 5 步执行，此时 rn 根本还不存在，直接报语法错误！
-- 错误 2：SUM 窗口漏写 ROWS 帧，同一秒下单的两笔流水金额会在第 1 行被合并翻倍！
SELECT user_id, created_at, amount,
       ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY amount DESC) AS rn,
       SUM(amount)  OVER (PARTITION BY user_id ORDER BY created_at)  AS running_amt
FROM orders
WHERE rn <= 3;
```

✅ **正确写法**：
```sql
WITH ranked_orders AS (
    SELECT user_id, created_at, amount,
           ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY amount DESC) AS rn,
           SUM(amount)  OVER (
               PARTITION BY user_id ORDER BY created_at
               ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
           ) AS running_amt
    FROM orders
)
SELECT * FROM ranked_orders WHERE rn <= 3;
```

- **原因解析**：用 CTE（`WITH` 公用表表达式）把内层第 5~6 步算出的窗口列物化为派生表后，外层查询的 `WHERE` 就可以名正言顺地过滤 `rn <= 3` 了；同时显式 `ROWS` 帧彻底消除了同时间戳并列行的合并计费 Bug。

### 4.3 踩坑 3：`NOT IN (子查询)` 遇到单个 `NULL` 值导致整条 SQL 永远返回 0 行

❌ **错误写法**：
```sql
-- 只要 blacklist 表的 user_id 列混入哪怕 1 条 NULL 记录，整条查询永远返回 0 行空集！
SELECT * FROM users u
WHERE u.user_id NOT IN (SELECT user_id FROM blacklist);
```

✅ **正确写法**：
```sql
-- 永远优先使用 NOT EXISTS 替代 NOT IN，完全免疫 NULL 三值逻辑毒化！
SELECT * FROM users u
WHERE NOT EXISTS (
    SELECT 1 FROM blacklist b WHERE b.user_id = u.user_id
);
```

- **原因解析**：SQL 采用 `TRUE / FALSE / UNKNOWN` **三值逻辑**。假设子查询返回 `(101, NULL)`，那么 `u.user_id NOT IN (101, NULL)` 等价展开为 `u.user_id != 101 AND u.user_id != NULL`。对于 `user_id = 200` 的正常用户，前半截为 `TRUE`，但后半截 `200 != NULL` 的结果是 `UNKNOWN`！根据真值表 `TRUE AND UNKNOWN = UNKNOWN`，而 `WHERE` 只放行严格为 `TRUE` 的行，导致全表团灭。`EXISTS` 则只返回纯布尔值 `TRUE / FALSE`，天然免疫此坑。

---

## 五、自测与面试追问

1. **自测**：在一条复杂的分析 SQL 中，同时出现了 `WHERE`、`GROUP BY`、`HAVING`、`SELECT` 别名和 `ORDER BY`。请问：① `HAVING` 中能不能使用 `SELECT` 里定义的别名？② `WINDOW` 函数能不能写在 `GROUP BY` 查询里？如果能，它看到的是分组前的明细行还是分组折叠后的汇总行？
2. **自测**：Grace Hash Join 在第 1 阶段用 $h_1$ 分区落盘后，如果某个热键（如默认商户 ID `0`）占了全表 60% 的数据，导致单个磁盘分区 $R_k$ 依然大于内存容量 $B$，数据库引擎会怎么处理？
3. **面试追问**：MySQL 在 8.0.18 之前长达十几年只有 Nested Loop Join（INLJ 和 BNLJ），为什么在 MySQL 8.0.18 终于废弃了 BNLJ 并正式引入了 Hash Join？

> [!tip]- 💡 点击查看解析
> 1. **`HAVING` 别名作用域与 `GROUP BY + WINDOW` 交互**：
>    - **标准 SQL 中 `HAVING` 不能用 `SELECT` 别名**（因为 `HAVING` 在第 4 步，`SELECT` 在第 6 步；虽然 MySQL 方言做了非标扩展允许部分场景使用，但 PostgreSQL Oracle SQL Server 均会严格报错，工程上严禁在 `HAVING` 中引用别名）。
>    - **`WINDOW` 完全可以与 `GROUP BY` 共存**：因为 `GROUP BY` 在第 3 步，`WINDOW` 在第 5 步，所以窗口函数看到的是**已经按组折叠后的汇总行**！例如先 `GROUP BY dept_id` 算出各部门总营收 `SUM(rev)`，再在同层 `SELECT` 直接写 `RANK() OVER (ORDER BY SUM(rev) DESC)` 给各部门总营收排名，一气呵成无需套子查询。
> 2. **Grace Hash Join 应对分区溢出与数据倾斜（Skew）**：
>    - 若只是桶数量 $K$ 设少了导致单桶略超内存，引擎会对超标的那一对桶 $(R_k, S_k)$ 换用新哈希函数做**递归二次分区（Recursive Partitioning）**，直到子桶能装入内存。
>    - 若是单个热键值（如千万行全是 `id = 0`）导致的**绝对倾斜**（换任何哈希函数都会落进同一个桶），递归分区达到上限后，引擎会单独对这一个倾斜桶降级回退为 **Block Nested Loop Join**（或高频值广播倾斜优化 Skew Join）安全兜底。
> 3. **MySQL 8.0.18 用 Hash Join 取代 BNLJ 的原因**：
>    - MySQL 早期聚焦短平快的 OLTP 点查，默认关联都有索引可走 INLJ；一旦遇到报表分析或漏建索引的大表等值关联，旧版 BNLJ 即使开了 `join_buffer_size` 把外表分批缓存，内表每轮仍需对缓冲区做线性扫描比对，CPU 时间复杂度依然高达 $O(|R| \cdot |S|)$。
>    - 8.0.18 引入内存 + 落盘分片自适应的 **Hash Join** 后，把缓冲区内的线性查找变成了 $O(1)$ 哈希探测，无索引大表等值连接提速常常达到数十倍至上百倍。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] SQL 的书写顺序和数据库引擎的逻辑执行顺序有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：我们写 SQL 从 `SELECT` 开头，但数据库逻辑上先执行 **`FROM` 与 `JOIN` → `WHERE` → `GROUP BY` → `HAVING` → 窗口函数 → `SELECT` → `DISTINCT` → `ORDER BY` → `LIMIT`**。
> - **原理解释**：因此 `WHERE` 阶段还没有产出 `SELECT` 中定义的列别名，在 `WHERE` 里直接引用 `SELECT` 别名会报“列不存在”；而 `ORDER BY` 在 `SELECT` 之后执行，所以通常可以使用 `SELECT` 别名排序。
> - **常见误区**：以为 SQL 就像 C++ 代码一样从第一行逐行执行到最后一行，结果在 `WHERE` 子句里直接写 `WHERE total_price > 100`（而 `total_price` 是在 `SELECT` 里刚算出来的别名）。

### 2. [易混辨析] `WHERE` 和 `HAVING` 都是过滤条件，它们的核心区别是什么？性能上有什么注意？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`WHERE` 在**分组前**过滤原始行（不能用 `SUM` `COUNT` 等聚合函数）；`HAVING` 在**分组聚合后**过滤分组结果（可以用聚合函数）。
> - **原理解释**：能够放进 `WHERE` 的普通列条件（如 `WHERE status = 'paid'`）一定要尽早写在 `WHERE` 里，这样可以利用索引并大幅减少后续参与 `GROUP BY` 哈希或排序的数据量；如果硬挪到 `HAVING` 里，就得先把无效行全部聚完再扔掉。
> - **常见误区**：误以为 `HAVING` 只能和 `GROUP BY` 一起出现，或把本可以在 `WHERE` 中提前过滤的条件塞进 `HAVING` 导致全表扫描变慢。

### 3. [基础必答] `INNER JOIN`、`LEFT JOIN`、`RIGHT JOIN`、`FULL OUTER JOIN` 的结果差异是什么？`LEFT JOIN` 里把右表条件写在 `ON` 和 `WHERE` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`INNER JOIN` 只保留两表匹配行；`LEFT JOIN` 保留左表全部行（右表无匹配填 `NULL`）；把右表过滤条件放进 **`WHERE`** 会滤掉 `NULL` 行，导致 `LEFT JOIN` 实质退化成 `INNER JOIN`。
> - **原理解释**：`ON` 决定连接时哪些右表行算“匹配成功”，即使某左表行没有任何匹配，它依然会以右表全 `NULL` 的形式被保留下来；而 `WHERE` 在连接**之后**执行，此时 `WHERE right_tbl.flag = 1` 会把 `right_tbl.flag IS NULL` 的行全部过滤掉。
> - **常见误区**：想查“所有用户及其已支付订单（没下单的用户也要保留）”，却把 `AND orders.status = 'paid'` 写进了 `WHERE` 子句，结果没下单的用户全丢了。

### 4. [易混辨析] 窗口函数中的 `ROW_NUMBER()`、`RANK()`、`DENSE_RANK()` 在遇到并列排名时返回值有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：对分数 `[100, 90, 90, 80]` 降序排名：`ROW_NUMBER()` 得 **`1, 2, 3, 4`**；`RANK()` 得 **`1, 2, 2, 4`**（跳号）；`DENSE_RANK()` 得 **`1, 2, 2, 3`**（不跳号）。
> - **原理解释**：三者都不像 `GROUP BY` 那样把多行折叠成一行，而是给每一行附加计算结果。`ROW_NUMBER()` 强制给出唯一连续序号（常用于每组取 Top 1）；`RANK()` 适合奥赛排名等并列后空出名次的场景；`DENSE_RANK()` 适合求“第二高薪水”等去重名次场景。
> - **常见误区**：需要取“第 2 高薪水（允许并列）”时直接用 `ROW_NUMBER()` 截断 `rn = 2`，结果遇到两个最高薪时把最高薪误当成第二高。

### 5. [机制追问] 在 SQL 里，`NULL` 为什么不能用 `= NULL` 或 `!= NULL` 判断？`COUNT(*)` 和 `COUNT(col)` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：SQL 采用**三值逻辑（`TRUE` `FALSE` `UNKNOWN`）**，`NULL` 代表“未知”，任何值和 `NULL` 做 `=` `!=` 比较都得到 `UNKNOWN`（等同假），必须用 **`IS NULL` 或 `IS NOT NULL`**；`COUNT(*)` 统计**总行数（含 `NULL`）**，`COUNT(col)` 只统计该列**非 `NULL` 的行数**。
> - **原理解释**：同样的陷阱也出现在 `NOT IN (子查询)` 中：只要子查询返回的结果集里包含哪怕一个 `NULL`，`x NOT IN (1, 2, NULL)` 就会变成 `x != 1 AND x != 2 AND x != NULL`，整体永远无法为 `TRUE`，导致返回空集！此时应优先改用 `NOT EXISTS`。
> - **常见误区**：在业务逻辑里写 `WHERE deleted_at != '2026-01-01'` 期望选出未删除（`NULL`）的行，结果 `NULL` 行全部被丢弃。

## 六、本课通关打卡

- [ ] 我能完整默写 SQL 9 步逻辑求值顺序，并讲清为什么 `LEFT JOIN` 右表条件放 `WHERE` 会退化、为什么 `NOT IN` 怕 `NULL`。
- [ ] 我能推导出 Grace Hash Join 两阶段为什么需要两个独立哈希函数 $h_1, h_2$，并算出 $3(M + N)$ 页顺序 I/O 代价。
- [ ] 我已编译运行 `exp1_hash_join` 与 `exp2_window_frame` 两个实验，亲眼验证了谓词下推与 `ROWS` vs `RANGE` 窗口帧的运行差异。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ALGO-10_回溯剪枝与动态规划DP五步法]]
- **下一课**：[[DB-02_磁盘Slotted-Page与Buffer_Pool_LRU-K]]
- **进度打勾**：[[00_学习总控台(MOC)#09. 存储与数据库系统（6 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

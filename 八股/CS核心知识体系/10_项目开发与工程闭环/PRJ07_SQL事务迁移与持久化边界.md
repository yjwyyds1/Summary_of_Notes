# PRJ07：先画清事务边界，再讨论把内存项目接到数据库

## 先把词说清楚

**持久化**是数据在进程结束后仍按约定保存。**事务**将一组数据库操作放在同一提交或回滚边界。**原子性**关注这组操作的全有或全无，**隔离性**关注并发事务怎样互相看见。**提交（COMMIT）**是数据库协议中的边界，不能等同于“刚执行了一条UPDATE”。**迁移**是数据库结构或数据形态随版本演化。**乐观并发控制**通过版本条件发现冲突，**参数化查询**把值与SQL结构分开传递。

本实验没有数据库驱动、SQL执行器、日志恢复或持久化文件。本课先用已经运行的内存工程发现缺口，再给出数据库版的设计与可选SQL练习；SQL练习需另备PostgreSQL环境，本批未运行，不能计入C++测试成绩。

## 场景：用户要求“重启后不能再执行同一个请求”

当前Store里的data和history同寿命：进程结束，两者一起消失。即使你只把data保存到数据库，也没有完成新需求。设想业务变成“扣减库存”：库存UPDATE已提交，进程在写history前崩溃；重启后查不到该ID，又扣一次。缺的是业务变更与去重结果在**同一个持久化事务**中的原子关系。

反过来，先写“请求已成功”再执行库存UPDATE，崩溃后就可能永远重放一项没有发生的成功。分两步各自写盘，顺序怎么排都不能消除中间窗口。

## 由内存提交推导数据库事务

本工程用副本准备data/history，然后在单线程内交换。数据库版对应的概念是：在事务中准备业务状态与结果记录，提交成功后才把结果发给调用方；若任何一步失败，回滚整项变更。这里是概念映射，不是把swap函数直接替换成COMMIT就能工作。

事务边界可以按以下伪流程设计：

```text
开始事务
  争用唯一键(client_id, request_id)，确认谁拥有首次执行权
  若已有完整记录：比较操作、key、value
      相同 -> 读取原结果；不同 -> CONFLICT
  若取得首次执行权：检查并发约束，执行业务
      在同一事务保存完整原结果
提交事务
发送结果
```

“争用唯一键”需要依赖数据库的唯一约束、冲突处理和隔离语义，不能在应用里先SELECT再INSERT就宣称安全：两个事务都可能读到不存在。一个实现方向是用唯一键插入争用，未获得首次执行权的事务在冲突方提交后读取记录；具体语句和重试要按选定隔离级别验证。

去重记录至少应包含请求范围、ID、协议版本、完整语义载荷、结果码和结果值。只存“成功过”无法重放原GET值；只存哈希需要说明碰撞处理；多租户还要避免别人的ID冲突影响当前用户。记录保留多久、何时能清理、清理后旧ID再来怎样处理，都是产品契约的一部分。

> [!tip] 顺序与回放模型补充（`seq` + `seen` + `next_seq` 最低通关与预测）
> - 在有序事件流里，**必须先查 `seen`（并核对 `seq` / `key` / `value` 全负载），再对新 `id` 检查 `e.seq == next_seq`**，最后把 `data`、`seen`、`next_seq` 放在同一提交点更新（与本课“业务表和去重表共事务”是同一原理）。
> - **最低通关**：能从空表按 `a(1) -> b(2) -> c(3)` 顺序重做，再与“插入重复 `a`、缺口 `c` 被拒后补齐 `b`”的结果对照；磁盘恢复和历史淘汰可暂缓。
> - **预测**：当前已有 `a{1,"r1","tea",7}` 与 `b{2,"r2","tea",9}`，`next_seq=3`。此时递 `{3,"r1","tea",11}`，会写入、回放还是冲突？之后再递新 `id` 的 `c{3,"r3","tea",11}` 呢？
>
> > [!question]- 先比身份，再看位置
> > `{3,"r1","tea",11}` 命中旧 `id` `"r1"` 但序号和值都变了，返回 `Conflict`，`next_seq` 仍为 `3`。`c{3,"r3","tea",11}` 是新 `id` 且 `seq == 3`，成功写入 `11` 并推进 `next_seq` 到 `4`。

若在同一请求中还调用付款平台或发送邮件，数据库本地事务并不能回滚远端效果。可研究事务发件箱、消费者去重和补偿，但不能宣称加了数据库事务就实现跨系统exactly-once。

## SQL写得能执行，还不够保证业务正确

以库存为例，先SELECT剩余数量再在应用中算新值UPDATE，两个并发请求可能覆盖彼此。更可靠的单行条件更新形态是：

```sql
-- $1和$2是驱动绑定的参数；不是把用户文本拼进SQL。
UPDATE inventory
SET available = available - $2
WHERE sku = $1 AND available >= $2
RETURNING available;
```

还需要检查 `$2 > 0`、检查返回行数、用数据库约束防止负库存，并把去重结果纳入同一事务。如果没有返回行，不能无条件告诉用户扣减成功；还要区分SKU不存在、库存不足及并发变化。

多行不变量更复杂。例如“总共最多128个key”：两个事务分别COUNT都看到127，然后各插一行，可能得到129。单行条件更新的经验不能直接证明总容量安全。可以考虑锁定一行配额记录并在同一事务内增减计数，或使用适当隔离级别加完整事务重试；还要让删除与回滚正确维护计数。

隔离级别不是“越高就永远不报错”。PostgreSQL默认Read Committed按语句获取可见视图，同一事务连续两次查询可能看到不同已提交状态。更强隔离可能要求应用在序列化失败时重新执行**整个事务**。重试要有次数、总deadline与退避，并且事务外副作用不能随着重试重复发生。

## 参数化与版本：不要把业务文本当SQL语法

`"SELECT ... WHERE key='" + key + "'"`把输入与结构混在一起。即使当前CLI限制ASCII，单引号等字符仍可能合法，不能把本地token规则当SQL注入防线。数据库适配器应通过驱动参数绑定值，并用固定SQL文本。

如果两位用户编辑同一记录，可使用版本列：`UPDATE ... SET value=$1, version=version+1 WHERE key=$2 AND version=$3 RETURNING version`。返回0行代表版本不匹配或记录不存在，应用需决定重新读取、提示冲突或合并。它解决的是并发编辑冲突；request_id解决的是重复执行判定，两者不能相互替代。

## 迁移场景：给每条记录增加版本列

直接给一张大表改类型、补默认值或加约束，可能持有锁、扫描或重写数据，影响线上请求。迁移不是“在开发机执行过ALTER就发布”。先列出旧程序能读写什么、新程序能读写什么，再分步推进。

一个常见的扩展—迁移—收缩过程是：先增加可空新列并保持旧读写兼容；发布能理解新旧表示的程序；按可控批次回填并校验；建立必要约束；确认所有旧版本退出后才删除旧表示。每一步都需要锁等待预算、进度记录与失败后重跑策略。

对增加版本列的这个小例子，若没有旧新双表示，只需增加列、回填、设置默认及非空；但大表仍需评估锁与写入竞争。默认值只影响未来未显式赋值的写入，不能不加分析就认为所有历史行都已经满足期望。具体行为依数据库版本与ALTER形式而异，先看官方文档和演练结果。

“回滚程序”不等于“回滚数据”：新程序已经写入旧程序不理解的格式时，降级可能更危险。不可逆迁移必须在实施前安排备份/恢复演练或向前修复方案，不要把生产数据删除命令当通用后悔药。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 接口速查表（对应文末 `event_replay.cpp`）

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::uint64_t` | `<cstdint>`（C++11） | 固定 64 位无符号整数，用于单调递增序号 `seq` / `next_seq` | 跨平台位宽固定，比 `unsigned long` 更适合协议与回放模型 |
| `std::numeric_limits<std::uint64_t>::max()` | `<limits>`（C++98） | 获取无符号 64 位上限，防止 `++next.next_seq` 回绕溢出 | 到达上限返回 `Code::Exhausted`，避免与 `<climits>` 宏混用 |
| `std::map`（`find` / `end` / `emplace` / `swap` / `at` / `operator[]`） | `<map>`（C++98） | 红黑树映射存 `data` 与 `seen`；先整体复制 `State next = state_`，准备完再 `swap` | **`at(k)`** 查不到抛异常（适合只读断言），`find(k)` 不插入新键；必须先查 `seen` 再检查 `next_seq` |
| `std::to_string(v)` | `<string>`（C++11） | 将整数值格式化为十进制 `std::string`，拼接 `"OK:7"` 回复 | 同样保留原 `Event` 首次回复而非读取当前最新值 |
| `std::runtime_error` / `std::exception` / `std::cout` / `std::cerr` | `<stdexcept>` / `<iostream>` | 断言失败抛异常并打印原因 | 与 `assert` 不同，Release 构建下检查依然生效 |

### 2. PostgreSQL SQL 关键语句与参数拆解表（正文选修 SQL，需自备 PostgreSQL 环境）

| SQL 语句 / 子句 | 含义与作用 | 常见误用与提示 |
| :--- | :--- | :--- |
| `BEGIN;` ... `ROLLBACK;`（对照 `COMMIT;`） | 开启事务并在结束时全部回滚（演练不留脏对象）；生产确认成功才 `COMMIT` | 若事务中某条语句报错，PostgreSQL 会进入中止状态，必须先 `ROLLBACK` 才能继续 |
| `CREATE TEMP TABLE ... (PRIMARY KEY, NOT NULL)` | 仅在当前会话存活的临时表；主键提供唯一性约束，防并发重复插入 | 临时表随会话结束自动销毁，避免误改生产表 |
| `ALTER TABLE ... ADD COLUMN / SET DEFAULT / SET NOT NULL` | 分步迁移：先加可空列 → 回填 → 设默认值 → 设非空 | 大表 `ALTER` 可能拿重锁或扫描全表；`DEFAULT` 只影响后续新行，不自动回填历史 `NULL` |
| `UPDATE ... SET ... WHERE ... AND available >= $2 RETURNING ...` | 单行条件原子更新；`$1`/`$2`/`$3` 为参数化占位符（防 SQL 注入），`RETURNING` 返回更新后的行 | 必须检查**返回行数**：0 行表示不存在、库存不足或版本冲突，绝不可默认成功 |
| `PREPARE ... AS ...;` / `EXECUTE ...;` / `DEALLOCATE ...;` | 预编译带类型参数的会话级语句、传参执行、释放计划 | 乐观并发第二次用旧版本 `1` 执行会返回 `0` 行，证明旧版本条件拦截生效 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 动手步骤

**本批已支持的必修练习：**

1. 运行cli.integration里的restart_write/restart_read。两次是独立进程，第二次用相同ID做GET，必须返回NOT_FOUND而非CONFLICT或replayed=1。这同时证明数据和去重记录不能跨重启。
2. 画一张“内存／数据库事务／外部系统”三列图，把data、history、stdout、日志和假想邮件放进去。圈出哪两项必须共享提交边界。
3. 为数据库版画出四个崩溃点：业务前、业务后去重前、提交后响应前、响应后。给出每处重试该读什么，以及哪些点不能用当前内存版保证。
4. 用两列时间线推演两个请求同时检查容量127的情况，证明“先COUNT再INSERT”为什么不够。

**进阶选修，需自备PostgreSQL 18兼容环境，下面没有在本机执行：** 在个人临时数据库的同一会话中运行，所有对象为TEMP，最后ROLLBACK；不要改成生产表名。

```sql
BEGIN;
CREATE TEMP TABLE prj_kv (
    item_key text PRIMARY KEY,
    item_value text NOT NULL
);
INSERT INTO prj_kv VALUES ('course', 'cpp17');
ALTER TABLE prj_kv ADD COLUMN value_version integer;
UPDATE prj_kv SET value_version = 1 WHERE value_version IS NULL;
ALTER TABLE prj_kv ALTER COLUMN value_version SET DEFAULT 1;
ALTER TABLE prj_kv ALTER COLUMN value_version SET NOT NULL;
PREPARE prj_update(text, text, integer) AS
    UPDATE prj_kv SET item_value = $1, value_version = value_version + 1
    WHERE item_key = $2 AND value_version = $3
    RETURNING item_key, item_value, value_version;
EXECUTE prj_update('cpp20', 'course', 1); -- 返回版本2
EXECUTE prj_update('rust', 'course', 1);  -- 0行，旧版本条件已不满足
SELECT * FROM prj_kv;
DEALLOCATE prj_update;
ROLLBACK;
```

这个小练习展示参数、事务回滚和版本条件，不是在线大表迁移方案，也没有实现持久化KV。若练习报错，应先结束失败事务，再在新会话排查；不要忽略错误继续统计成功。

## 验收

必修部分应能提交崩溃窗口图、双请求容量时间线及重启测试记录。选修部分另外记录数据库版本、SQL输出、预期0行的冲突结果，以及迁移锁风险；未执行就写“未执行”，不能借C++测试通过冒充SQL已验证。

最重要的判断题是：如果只把key/value持久化，request_id账本仍在内存，能否承诺跨重启不重复业务？答案是否定的，原因是两个状态不在同一持久化提交边界。

## 常见错误及修正

- 把写文件、flush或正常退出等同于完整数据库持久化：还涉及崩溃、设备缓存、同步策略和恢复协议。
- 用进程mutex保证跨进程唯一：它只保护本进程，数据库唯一性要由数据库约束等机制承担。
- 遇到序列化错误只重试最后一条SQL：前面读到的状态可能已失效，应按设计重试完整事务。
- 为避免冲突自动换request_id：可能把同一业务变成一次全新执行。只有业务确定重新发起时才换ID。
- 默认DDL没有运行代价：查ALTER的锁级别、扫描/重写行为，在同规模测试数据上演练。
- 用日志重建数据库但没有格式、校验和、截断恢复协议：那只是调试输出，不能叫WAL。

## 官方原始资料与阅读任务

2026-11-28已实际联网核对；这里固定PostgreSQL 18文档链接，避免current后续换版导致语义漂移。

- [PostgreSQL 18 Transactions](https://www.postgresql.org/docs/18/tutorial-transactions.html)：对照BEGIN/COMMIT/ROLLBACK边界；解释本地多步原子操作的范围。
- [Transaction Isolation](https://www.postgresql.org/docs/18/transaction-iso.html)：阅读Read Committed、Repeatable Read与Serializable，核对整项事务重试要求。
- [PREPARE](https://www.postgresql.org/docs/18/sql-prepare.html)：核对参数、计划与会话寿命；SQL PREPARE示例不等于某个驱动API的写法。
- [Modifying Tables](https://www.postgresql.org/docs/18/ddl-alter.html)、[ALTER TABLE](https://www.postgresql.org/docs/18/sql-altertable.html)：为每步迁移写出锁与数据处理风险。
- [WAL Reliability](https://www.postgresql.org/docs/18/wal-reliability.html)：了解持久化需要考察到设备层的原因；本实验没有实现WAL。

---

## 巩固自测与动手改写

> [!note] 本节说明
> 以下 6 道检查题与 1 道确定性事件回放练习用于巩固“请求 `id` vs 序号 `seq`”“先查 `seen` 再查 `next_seq`”以及“业务与去重历史同边界提交”（C++17 单线程内存模型，无磁盘持久化，不实现分布式 `exactly-once`）。打分口径：`0`＝不会，`1`＝需答案，`2`＝主结论正确但漏边界，`3`＝能解释并完成变式。

### Q01 · 新学

> [!question] 检查 1/6
> 请求 `id` 与 `seq` 的职责有何不同？

> [!tip]- 回答后核对
> `id` 表达同一次业务意图，`seq` 表达已排序流中的位置；去重与补缺口不能互相替代。本模型约定重试 `seq` 也不变，允许重试占新位置的系统需要另一套规则。

- [ ] 能独立回答，并说明适用边界。

### Q02 · 巩固

> [!question] 检查 2/6
> 为什么查 `seen` 必须在检查 `next_seq` 之前？

> [!tip]- 回答后核对
> 历史事件的 `seq` 通常小于当前 `next_seq`，若先检查游标会把合法重试误判。先按 `id` 查历史并严格核对 `seq` 与负载，再对新 `id` 要求连续位置，既能回放又能拒绝冲突。

- [ ] 能独立回答，并说明适用边界。

### Q03 · 新学

> [!question] 检查 3/6
> 当前 `tea=9` 时，`r1` 的重试为什么仍返回 `OK:7`？

> [!tip]- 回答后核对
> 保存的首次结果属于请求 `r1`，不是当前 `tea` 值。重算回复会改变同一请求的语义；历史记录需保存规范请求和首次结果，而不能只记 `id` 存在。

- [ ] 能独立回答，并说明适用边界。

### Q04 · 新学

> [!question] 检查 4/6
> `data` 与 `seen` 分开提交有什么风险？

> [!tip]- 回答后核对
> 先改 `data` 后崩溃未记 `seen` 会重复执行；先记 `seen` 未改 `data` 会跳过未完成业务。需要共同原子边界；本例复制后交换只提供单线程内存边界，持久化则需同一数据库事务。

- [ ] 能独立回答，并说明适用边界。

### Q05 · 复习

> [!question] 检查 5/6
> 收到 `seq=3` 而期望 `2` 时，为什么不能直接把游标改成 `4`？

> [!tip]- 回答后核对
> 那会越过未知的事件 `2`，丢掉其业务影响并使后续恢复无法证明一致。本模型返回 `Gap` 且不改变任何状态，应由上游补齐缺口，再按序应用。

- [ ] 能独立回答，并说明适用边界。

### Q06 · 新学

> [!question] 检查 6/6
> 有限去重历史能声称永久幂等吗？

> [!tip]- 回答后核对
> 不能。清理后旧请求可能被当新请求，必须规定有效期或容量拒绝策略。本内存模型重启就失去历史，最终工程用 `HISTORY_FULL` 显式限制，均不构成跨重启永久承诺。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手改写练习

> [!question] 改写任务
> 在下方确定性事件回放器（C++17 教学示例，单线程内存模型）中，新增**重复 `b`、空 `id`（`Code::Invalid`）和缺口 `c` 在填补 `b` 后补齐**三组用例。验证任何拒绝均不改变 `data` 与 `next_seq`；在 `fresh` 对象顺序应用 `a`、`b`、`c` 后核对 `tea == 11` 且 `next_seq == 4`。

```cpp
// event_replay.cpp (C++17 教学示例：单线程确定性事件回放模型)
#include <cstdint>
#include <iostream>
#include <limits>
#include <map>
#include <stdexcept>
#include <string>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
struct Event { std::uint64_t seq; std::string id, key; int value; };
struct Saved { std::uint64_t seq; std::string key; int value; std::string reply; };
enum class Code { Applied, Duplicate, Conflict, Gap, Invalid, Exhausted };
struct Result { Code code; std::string reply; };
struct State {
    std::map<std::string, int> data;
    std::map<std::string, Saved> seen;
    std::uint64_t next_seq = 1;
};

class Replay {
public:
    Result apply(const Event& e) {
        if (e.id.empty() || e.key.empty()) return {Code::Invalid, ""};
        const auto old = state_.seen.find(e.id);
        if (old != state_.seen.end()) {
            const auto& saved = old->second;
            if (saved.seq != e.seq || saved.key != e.key || saved.value != e.value)
                return {Code::Conflict, ""};
            return {Code::Duplicate, saved.reply};
        }
        if (e.seq != state_.next_seq) return {Code::Gap, ""};
        if (state_.next_seq == std::numeric_limits<std::uint64_t>::max())
            return {Code::Exhausted, ""};
        State next = state_;  // 数据、身份历史与游标整体准备
        const std::string reply = "OK:" + std::to_string(e.value);
        next.data[e.key] = e.value;
        next.seen.emplace(e.id, Saved{e.seq, e.key, e.value, reply});
        ++next.next_seq;
        Result result{Code::Applied, reply};
        state_.data.swap(next.data);
        state_.seen.swap(next.seen);
        state_.next_seq = next.next_seq;
        return result;
    }
    const State& state() const { return state_; }
private:
    State state_;
};

int main() {
    try {
        const Event a{1, "r1", "tea", 7}, b{2, "r2", "tea", 9}, c{3, "r3", "tea", 11};
        Replay live;
        require(live.apply(a).code == Code::Applied, "首次事件失败");
        require(live.apply(a).code == Code::Duplicate && live.state().next_seq == 2,
                "重复事件推进了游标");
        require(live.apply(c).code == Code::Gap && live.state().data.at("tea") == 7,
                "缺口事件改变了状态");
        require(live.apply(b).code == Code::Applied, "第二个事件失败");
        require(live.apply(a).reply == "OK:7", "没有保留首次回复");
        require(live.apply({1, "r1", "tea", 99}).code == Code::Conflict, "冲突未拒绝");
        Replay fresh;
        require(fresh.apply(a).code == Code::Applied && fresh.apply(b).code == Code::Applied,
                "从空状态回放失败");
        require(live.state().data == fresh.state().data && live.state().next_seq == 3,
                "回放不一致");
        std::cout << "tea=9 next_seq=3 duplicate_reply=OK:7 replay_equal=1\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

> [!hint]- 卡住时先看提示
> 思路：分别测“重复 `id` `b`、空 `id`、跳号缺口”，每次拒绝后断言 `data` 与 `next_seq` 都不变；再在新对象 `fresh` 上按 `a → b → c` 顺序应用，验证最终状态和序号。

> [!tip]- 参考方法与验收
> 每次调用拒绝用例前保存 `data` 副本和游标，调用后比较相等；重复 `b` 应回 `Duplicate`、`reply == "OK:9"` 且游标不动。`fresh` 顺序提交三个 `Event`，每次核对 `Applied`，末尾核对 `tea == 11` 与 `next_seq == 4`。不使用系统时间或随机数，保留确定性。

### 轻量自测打分表

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| Q01 |  |  |  |
| Q02 |  |  |  |
| Q03 |  |  |  |
| Q04 |  |  |  |
| Q05 |  |  |  |
| Q06 |  |  |  |
| EX |  |  |  |

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[PRJ06_协议超时背压关闭]]
- **下一课**：[[PRJ08_交付复盘和性能口径]]
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]]
<!-- cs-navigation-end -->

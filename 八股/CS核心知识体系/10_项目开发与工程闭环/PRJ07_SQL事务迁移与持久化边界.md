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

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[PRJ06_协议超时背压关闭]]
- **下一课**：[[PRJ08_交付复盘和性能口径]]
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]] · [[学习/00_学习进度总控台(MOC)|40 天学习进度总控台]]
<!-- cs-navigation-end -->

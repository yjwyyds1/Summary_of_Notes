# MiniExchange 源码与面试讲解（免看代码速通版）

配套 [复习总入口](鼎匠创新_2026-11-24_面试复习总入口.md)。依据 `D:/project/MiniExchange` 源码整理（CMake `1.2.0`，C++20）。本文档把你面试前**没时间翻代码**时需要的类结构、核心字段、执行链路、手算示例、SPSC 内存序、性能口径与追问口述话术全部展开，照着读一遍即可脱稿讲解。

---

## 0. 模块与文件地图（被问项目结构时直接按这张表答）

```text
D:/project/MiniExchange/
├── include/exchange/
│   ├── types.hpp            # Price/Quantity/OrderId/Sequence 类型别名，Order/Trade/Snapshot/ErrorCode
│   ├── order_book.hpp       # OrderBook + PriceLevel（128位累计深度）+ Location 索引
│   ├── matching_engine.hpp  # MatchingEngine（核心撮合、orders_ 索引、4096 终态环、PMR 池实验开关）
│   ├── spsc.hpp             # SpscQueue<T, Capacity> 无锁单生产单消费环形队列（acquire/release + alignas(64)）
│   ├── frame_decoder.hpp    # FrameDecoder 增量拆帧（4 字节小端长度前缀 + payload，最大 1 MiB）
│   ├── gateway.hpp          # 文本命令协议 N/C/S/Q 分发给 MatchingEngine
│   ├── pipeline.hpp         # 双线程 SPSC 流水线压测入口
│   ├── market_data.hpp      # UDP 行情序列化 + LocalBook 序号缺口检测与快照重建状态机
│   ├── journal.hpp          # 持久化日志 Journal + 双槽 Checkpoint 基础设施
│   ├── order_generator.hpp  # 固定种子合成订单生成器（保证实验可复现）
│   ├── replay.hpp           # 离线回放与结果对拍
│   └── net.hpp              # Socket 非阻塞、TCP_NODELAY、帧编码工具
├── src/                     # 对应上述头文件的实现（核心逻辑在 matching_engine.cpp 与 order_book.cpp）
├── apps/
│   ├── epoll_gateway.cpp    # IO 线程(epoll) <-> 请求/响应 SPSC <-> 撮合线程 + eventfd 唤醒
│   ├── engine_bench.cpp     # 单线程撮合吞吐 & service 延迟基准
│   ├── pipeline.cpp         # src/pipeline.cpp 与 apps/pipeline.cpp：双线程 SPSC 延迟拆解
│   ├── md_publisher.cpp / md_receiver.cpp  # UDP 行情发布与接收端示例
│   └── exchange_server.cpp / replay.cpp / spsc_bench.cpp / gateway_bench.cpp
└── tests/                   # 8 个测试文件：matching/spsc/pipeline/replay/frame_decoder/framing/market_data/journal
```

---

## 1. 一分钟 & 两分钟口述参考

### 1.1 一句话定性
MiniExchange 是一个基于 **C++20 的事件驱动撮合仿真系统**：单线程撮合核心保证确定性（价格/时间优先、同价 FIFO、IOC 市价单、撤单与状态机），外围通过 **SPSC 无锁队列**连接网络 IO 线程（`epoll` + `eventfd`）与撮合线程。

### 1.2 两分钟口述稿（直接可背）
> 这个项目解决的核心问题是：在确定性规则下维护买卖双方的订单簿，把有序到达的新单和撤单事件实时撮合成交，并向外部发布成交、状态和盘口快照。
>
> 在核心数据结构上，订单簿 `OrderBook` 的买卖盘各用一棵 `std::map<Price, PriceLevel>` 存有序价格档位，买盘取 `rbegin()` 拿最高买价，卖盘取 `begin()` 拿最低卖价；每个 `PriceLevel` 内部用 `std::list<std::shared_ptr<Order>>` 维护同价订单的 FIFO 队列。同时引擎有 `orders_` 哈希表管理活动订单生命周期，订单簿有 `locations_` 哈希表保存订单所在方向、价格和链表迭代器，用来支持查询和撤单。价格全部用整数 `int64_t` tick 表示，避免浮点误差。
>
> 并发模型上，撮合本身严格单线程执行，避免锁竞争和撮合顺序的不确定性。外围的双线程模式和 `epoll` 网关通过 `SpscQueue` 连接 IO 线程与撮合线程：队列内部用 `alignas(64)` 分离 `head_` 和 `tail_` 减少伪共享，配合 `release/acquire` 内存序分别保证数据发布可见性和槽位安全复用；撮合线程处理完写回响应队列后，通过 `eventfd` 唤醒阻塞在 `epoll_wait` 的 IO 线程。
>
> 优化方面，我用 Callgrind 定位到订单终结维护 `unordered_map + deque` 的分配与删除开销较大（分配路径合计约 29%、`eraseIndex` 约 8.5%），于是把近期终态记录改成固定 4096 项的环形数组，代价是历史查询最多扫 4096 项、超出部分淘汰；在 WSL2 百万条合成限价为主订单下，三轮吞吐中位数提升约 20.6%，单次撮合 P99 降低 30.2%。我还做过 PMR 对象池对照实验，发现反而慢了 7%~11.6%，所以保留了开关默认关闭。

---

## 2. 核心对象与数据结构（不用看代码记住这 4 个类）

源码位置：[types.hpp](D:/project/MiniExchange/include/exchange/types.hpp)、[order_book.hpp](D:/project/MiniExchange/include/exchange/order_book.hpp)、[matching_engine.hpp](D:/project/MiniExchange/include/exchange/matching_engine.hpp)。

### 2.1 基础类型与订单模型 (`types.hpp`)
- `Price = int64_t`（整数 tick，1 tick = 0.01，规避浮点精度比较问题）、`Quantity = uint64_t`、`OrderId = uint64_t`、`Sequence = uint64_t`。
- `Side`：`Buy` / `Sell`；`OrderType`：`Limit`（限价单）/ `Market`（市价单，未成交部分按 IOC 立即撤销）。
- `OrderStatus` 5 个状态：
  - `New`：已挂簿、尚未成交
  - `PartialFilled`：部分成交、剩余仍在簿中
  - `Filled`：完全成交
  - `Cancelled`：已撤单（**注意：市价单 IOC 未成交被撤也归为 `Cancelled`**）
  - `Rejected`：入口校验失败（未进入撮合）
- `Order` 字段：`id`、`side`、`type`、`price`、`qty`（剩余量）、`seq`（引擎到达时分配）、`status`。
- `Trade` 字段：`buy_id`、`sell_id`、`price`（**成交价取簿内挂单价格**）、`qty`、`seq`。
- `Snapshot` 字段：`best_bid`、`bid_qty`、`best_ask`、`ask_qty`、`seq`（仅顶层一档，不含全深度）。

### 2.2 订单簿 `OrderBook` 与价格档位 `PriceLevel`
```text
MatchingEngine::orders_ (unordered_map<OrderId, shared_ptr<Order>>)
   └── 负责活动订单生命周期与状态查询（所有权之一）

OrderBook::bids_ / asks_ (std::map<Price, PriceLevel>，都是升序)
   ├── 买盘最优价：bids_.rbegin()（最大价格）
   ├── 卖盘最优价：asks_.begin()（最小价格）
   └── PriceLevel:
         ├── orders: std::list<std::shared_ptr<Order>>  (尾插 push_back，撮合取 front())
         └── low / high (两个 uint64_t 组成 128 位精确累计深度；对外 depth() 在溢出时饱和到 UINT64_MAX)

OrderBook::locations_ (unordered_map<OrderId, Location>)
   └── Location = { Side side; Price price; std::list<shared_ptr<Order>>::iterator iterator; }
```

**为什么要拆成 `orders_` 和 `locations_` 两个索引？**
- 职责分离：`MatchingEngine::orders_` 管订单是否存在/活动状态（与底层放在哪个链表无关）；`OrderBook::locations_` 只管挂单在哪个价格链表的哪个节点。
- 两者共享同一份 `std::shared_ptr<Order>`，所以撮合或撤单扣减 `order->qty`、改 `order->status` 后，两处都能直接看到最新状态。
- **面试注意**：`shared_ptr` 的引用计数是线程安全的，但 `Order` 内部字段（`qty`、`status`）不是原子的，之所以安全是因为**撮合核心严格单线程**。

**为什么用 `std::map + std::list`，而不是 `vector` 或 `unordered_map`？**
- 用 `std::map`：买卖需要按价格有序找最优档位（`begin()` / `rbegin()`），且盘口价格是动态插入/删空的；哈希表找不到最优价。
- 用 `std::list`：同价位按时间 FIFO（`push_back` 入队、取 `front()` 撮合），中间撤单时通过保存好的 `list::iterator` 原地 `erase` 为 **O(1)**，且**链表节点删除不使其他订单的迭代器失效**。如果用 `std::vector`，中间撤单不仅移动元素 O(n)，还会导致其他订单保存的下标/迭代器全部失效。
- **缺点也要能讲出**：`map` 和 `list` 每个节点都要堆分配，指针跳转对 CPU Cache 不够友好；工程上进一步优化可以把 `map` 换成平铺有序数组/B树或价格数组（价格范围有限时），把 `list` 换成侵入式双向链表（避免节点单独 `new`）。

### 2.3 撤单与撮合的真实复杂度（极高频追问！）
设当前价格档位数量为 $P$，活动订单数为 $A$，一笔吃单吃掉 $K$ 张挂单：

| 操作 | 实际平均复杂度 | 代码真相（面试官看源码能核对到） |
| --- | --- | --- |
| 取最优价 / 最优单 / 一档快照 | **O(1)** | `begin()`/`rbegin()`（C++11 起对红黑树首尾有缓存指针）+ `queue.front()` + 已累计的 `PriceLevel::depth()` |
| 挂单 `OrderBook::insert` | **O(log P)** | `levels.try_emplace(price)` 查/插价格树 + `list.push_back` + `locations_.emplace`（均摊 O(1)） |
| 减少挂单量 `OrderBook::reduce` | **O(log P)** | 先查 `locations_`，然后 `levels.find(order->price)` 扣档位深度 |
| 撤单 `OrderBook::remove` | **O(log P)** | 先 `locations_.find(id)` 平均 O(1)，**但里面仍有 `levels.find(order->price)` 去找 `PriceLevel` 扣深度和删空档** |
| 撮合吃掉 $K$ 张挂单 | **O(K log P)** | 每吃一笔都要 `reduce`，清空则 `remove`，每次都有树查找 |

**话术要点**：不要吹牛说“撤单绝对 O(1)”！准确说法是：
> “`locations_` 哈希表定位到链表迭代器并删除节点本身是平均 O(1)，但完整 `remove` 路径里还包含一次 `map::find(price)` 来更新该价格档位累计深度并在队列为空时删除空档，所以完整撤单是平均 **O(log P)**（P 为价格档位数），哈希极端冲突另计。如果要真正做到平均 O(1) 撤单，只需在 `Location` 里同时缓存 `std::map<Price, PriceLevel>::iterator`（`std::map` 插入删除不使其他元素迭代器失效），就能省掉那次树查找。”

---

## 3. 核心业务流程与状态流转

### 3.1 `submit(Order)` 全流程（对应 `src/matching_engine.cpp`）
1. **入口校验**（失败直接返回 `accepted=false`，**不分配 `seq`，不更新 `last_id_`**）：
   - `qty == 0` -> `InvalidQuantity`
   - `type == Limit && price <= 0` -> `InvalidPrice`
   - `id == 0` -> `InvalidOrderId`
   - `id <= last_id_` -> `DuplicateOrderId`（**重要约束：OrderId 必须严格递增，历史已终结淘汰的 ID 也不能复用，因此仅靠一个 `last_id_` 高水位即可 O(1) 判重**）
2. **登记到达**：
   - `order.seq = next_seq_++`、`last_id_ = order.id`
   - 创建 `shared_ptr<Order>`（按 `use_pool_` 选择 `allocate_shared` + PMR 池或 `make_shared`）并存入 `orders_`。
3. **循环撮合 `match(*sp)`**（只要吃单 `taker.qty > 0`）：
   - 取对手方 `best(opp)`，若无挂单则 `break`。
   - 若吃单是限价单，检查价格是否交叉：买单要求 `resting->price <= taker.price`，卖单要求 `resting->price >= taker.price`，不满足则 `break`。
   - 成交量 `qty = min(taker.qty, resting->qty)`，生成 `Trade{buy_id, sell_id, resting->price, qty, next_seq_++}`（**注意：成交价取挂单价，且订单与成交共用同一个单调 `next_seq_`**）。
   - 扣减 `taker.qty -= qty`，调用 `book_.reduce(resting, qty)` 扣减挂单余量和档位深度。
   - 若 `resting->qty == 0`：调用 `book_.remove(resting)` 移出订单簿、`resting->status = Filled`、调用 `eraseIndex(resting->id)` 从 `orders_` 移出并写入 4096 终态环；否则 `resting->status = PartialFilled`（**继续留在队首**）。
4. **吃单余量收尾**：
   - 若 `sp->qty == 0`：`status = Filled`，`eraseIndex(sp->id)`。
   - 若 `sp->qty > 0` 且是 `Market` 市价单：按 **IOC** 语义直接撤销余量，`status = Cancelled`，`eraseIndex(sp->id)`（注意 `accepted` 依然为 `true`，说明订单合法进入撮合，但余量未成交被撤）。
   - 若 `sp->qty > 0` 且是 `Limit` 限价单：如果产生了成交则 `PartialFilled`，否则 `New`，调用 `book_.insert(sp)` 挂入本方盘口队尾。

### 3.2 `cancel(OrderId)` 全流程
- 查 `orders_.find(id)`；找不到（不存在或已处于终态）直接返回 `false`。
- 调用 `book_.remove(order)`（扣减剩余 `order->qty` 深度、从 `list` 删节点、若档位为空删空档、从 `locations_` 删除）。
- 设置 `order->status = Cancelled`，调用 `eraseIndex(id)` 从 `orders_` 删除并写入 4096 终态环。
- **不变量**：即使在 `match` 里完全成交时 `reduce` 已经把 `qty` 减到 `0`，随后 `remove` 减去的也是 `0`，不会重复扣减深度。

### 3.3 `statusOf(OrderId)` 与 4096 终态环 (`terminal_`)
- 先查活动索引 `orders_`，命中直接返回当前状态。
- 未命中则从 `terminal_next_` 往前反向扫描最近 `terminal_count_` 条记录（上限 `kTerminalLimit = 4096`），命中则返回历史终态，否则 `std::nullopt`。
- **设计取舍**：原先用 `unordered_map + deque` 永久/有界记录终态，每笔订单终结都要做哈希插入和旧节点淘汰；改成固定长度 `std::array<TerminalEntry, 4096>` 环形覆盖，**写入变成 O(1) 零堆分配**，代价是查询变成最多 4096 次顺序扫描（且更早历史被覆盖，需靠外部 Journal/日志查）。

### 3.4 面试现场手算例子（背熟这 7 步，随时推演）
从空簿开始（价格单位 tick）：
1. `#1 卖 100 × 2`：`seq=0`，无买单，挂卖 100 队列 `[#1×2]`，状态 `New`。
2. `#2 卖 100 × 3`：`seq=1`，挂卖 100 队尾 `[#1×2, #2×3]`，深度=5，状态 `New`。
3. `#3 买 100 × 4`：`seq=2`。先吃队首 `#1`（按 100 成交 2，Trade `seq=3`，`#1 Filled` 离簿）；余 2 再吃 `#2`（按 100 成交 2，Trade `seq=4`，`#2` 余 1 变 `PartialFilled` 留在队首）；`#3` 余 0 变 `Filled`。
4. `#4 市价买 × 2`：`seq=5`。吃 `#2` 余量 1（按 100 成交 1，Trade `seq=6`，`#2 Filled` 离簿）；`#4` 仍余 1，市价单按 IOC 撤销，`#4` 状态 `Cancelled`（`accepted=true`、`trades` 含 1 笔成交、`unfilled_qty=1`）。
5. `#5 卖 99 × 10`：`seq=7`，挂卖 99 档（优于卖 100）。
6. `撤 #5`：从 `orders_` 找到 `#5`，`OrderBook::remove` 删节点与卖 99 空档，状态 `Cancelled`，不分配 `seq`。
7. `再撤 #5`：`orders_` 已无 `#5`，返回 `false`。

---

## 4. 并发与网络：SPSC 队列 + epoll 网关

### 4.1 `SpscQueue<T, Capacity>` 为什么无锁且安全 (`include/exchange/spsc.hpp`)
底层是一个固定数组 `std::array<T, Capacity>`，加上三个原子成员：
- `alignas(64) std::atomic<std::size_t> head_{0};`（消费者推进，读计数，单调递增不回绕取模时再 `% Capacity`）
- `alignas(64) std::atomic<std::size_t> tail_{0};`（生产者推进，写计数）
- `std::atomic<bool> overflow_{false};`（满时置位的粘性标记）

**为什么一定要双向 `release / acquire`？（面试必考）**
1. **发布数据（生产者 -> 消费者）**：
   - 生产者写入普通数组槽位 `slots_[tail % Capacity] = value;`
   - 然后执行 `tail_.store(tail + 1, std::memory_order_release);`
   - 消费者执行 `tail_.load(std::memory_order_acquire)` 读到新的 `tail` 后，C++ 内存模型保证消费者对 `slots_[head % Capacity]` 的读取一定能看到生产者写入的完整内容（不会指令重排到读槽位之后，也不会读到半成品）。
2. **复用槽位（消费者 -> 生产者）**：
   - 消费者先 `value = std::move(slots_[head % Capacity]);` 取走元素
   - 然后执行 `head_.store(head + 1, std::memory_order_release);`
   - 生产者检查 `tail - head_.load(std::memory_order_acquire) == Capacity` 来判断是否已满。只有通过这次 `acquire` 看到消费者已经把 `head` 推进，生产者才能覆盖那个旧槽位！
   - 如果只保护 `tail_` 不保护 `head_`，生产者可能以为空位可用而提前把正在被消费者读取的槽位覆盖掉。
3. **自己写、自己读自己的游标**：生产者读自己的 `tail_`、消费者读自己的 `head_` 只需 `memory_order_relaxed`，因为只有自己会修改它。
4. **`alignas(64)` 的作用**：x86 常见缓存行大小 64 字节。把 `head_` 和 `tail_` 分开到不同缓存行，避免生产者频繁写 `tail_` 时把消费者正要读的 `head_` 所在缓存行打成 Invalidated（伪共享 / False Sharing）。
5. **局限与前提**：
   - 严格只支持 **1 个生产者 + 1 个消费者**。多生产者同时读 `tail_` 会写撞同一个槽位。
   - 队列本身没有阻塞睡眠，满时 `try_push` 返回 `false` 并置 `overflow_`，由上层决定策略（`pipeline` 里是 `yield()` 自旋等待；`epoll_gateway` 里是暂存到连接的 `pending` 队列并暂停该连接 `EPOLLIN`）。
   - 注意槽位 `std::array<T, Capacity>` 是预构造的，出队用 `std::move` 移动赋值，要求元素支持默认构造和赋值/移动赋值。

### 4.2 `epoll_gateway` 完整链路 (`apps/epoll_gateway.cpp` + `src/gateway.cpp`)
```text
客户端 TCP Socket
   │ (IO 线程 epoll_wait)
   ▼ recv() 非阻塞循环读
FrameDecoder::next()  <── 4字节小端长度头 + payload (最大 1 MiB，0 非法)
   │ 拆出完整请求帧 (如 "N 1 B 100 10" / "C 1" / "S 1" / "Q")
   ▼ requests_.try_push({conn_id, payload})  (SPSC 容量 16384)
   │ (若队列满 -> 放进 conn.pending(上限4096) 并设 read_paused=true 摘掉 EPOLLIN)
   ▼
撮合线程 matching_loop()
   │ requests_.try_pop()
   ▼ apply_gateway_command(engine_, payload)  (单线程调用 submit/cancel/statusOf/snapshot)
   ▼ responses_.try_push({conn_id, resp_str}) (SPSC 容量 16384)
   ▼ ::write(event_fd_, &one, 8)  (写 eventfd 唤醒可能阻塞在 epoll_wait 的 IO 线程)
   │
   ▼ (IO 线程醒来)
drain_eventfd() -> drain_responses()
   │ 根据 conn_id -> id_to_fd_ -> connections_ 找到连接 (防 fd 复用串包！)
   │ encode_frame(resp) 追加到 conn.output (超过 1 MiB 视为慢客户端关闭)
   ▼ flush_output() 非阻塞 send()，未发完则挂 EPOLLOUT，发完摘掉 EPOLLOUT
```

**三个非常加分的工程细节**：
1. **为什么响应里带 `conn_id`（`uint64_t` 自增）而不是只带 `fd`？**
   如果客户端断连关闭了 `fd=5`，请求还在撮合线程处理；此时新客户端连进来被内核分配了同一个 `fd=5`。撮合线程返回的旧响应如果只按 `fd` 投递，就会发给新客户端导致串线！加上单调递增 `conn_id` + `id_to_fd_` 映射，旧连接关闭后映射被清除，旧响应会被安全丢弃。
2. **`eventfd` 合并唤醒**：撮合线程每推入一条响应就往 `event_fd_` 写 `1`，内核会把计数累加。所以 IO 线程被唤醒后 `read(event_fd_)` 读出的值哪怕是 `1` 或 `5`，也必须把 `responses_` 队列 **while 排空**，不能只取一次（`eventfd` 是通知信号，不是消息计数）。
3. **已知待完善点（可以主动提，展现代码审查能力）**：在 `epoll_gateway.cpp` 的 `process_frames` 里，当 `requests_` 满时虽然设置了 `read_paused = true` 并入队 `pending`，但 `process_frames` 返回 `true`，外层的 `read_available` 循环只有在 `recv` 返回 `EAGAIN` 时才停，如果 socket 仍有大量数据，`read_available` 会继续循环读取，此时若队列刚好被消费出一格空位，后拆出的帧可能直接 `try_push` 绕过 `pending` 里的旧帧造成同连接乱序。修法是把 `if (connection.read_paused) return;` 加在 `read_available` 和 `process_frames` 入口。

---

## 5. 扩展模块速记（万一面试官扫到源码问起）

1. **UDP 行情广播与接收端状态机 (`market_data.hpp/.cpp`、`md_publisher` / `md_receiver`)**：
   - 发布端发送单调递增 `seq` 的 `Trade`（增量）和 `Snapshot`（全量一档）文本消息。
   - 接收端 `LocalBook` 维护 `expected_`：收到 `seq == expected_` 正常应用；`seq < expected_` 判为 `Duplicate` 忽略；`seq > expected_` 判为 `GapDetected`（丢包），进入 `out_of_sync_` 失步态，忽略后续增量并向发布端发 `make_snapshot_request(expected_)` 请求快照，收到快照后 `Rebuilt` 重置基准。
   - 目前是独立 demo 应用，未直接并入 `epoll_gateway`。
2. **日志与双槽检查点 (`journal.hpp/.cpp`)**：
   - `Journal` 顺序追加记录并支持 `sync()` 落盘、截断尾部损坏检测（`truncated_tail`）。
   - `save_checkpoint` / `load_checkpoint` 采用 A/B 双槽轮替写入，防止写半截断电损坏唯一检查点。
   - 当前为独立基础设施，尚未接进 `MatchingEngine` 启动自动恢复全流程。
3. **回放与数据生成器 (`replay.hpp`、`order_generator.hpp`)**：
   - 固定随机种子生成订单序列，支持单线程执行与双线程流水线对比，以及两次回放成交文本与快照的逐字节一致性校验。

---

## 6. 性能优化故事与压测口径（严格说准，不夸大）

### 6.1 一次成功的优化（四步法闭环）
1. **定位**：用 `Callgrind` 分析百万条订单基准的指令分布，发现内存分配/释放相关路径累计约 **29%** 指令占比，订单终结时维护历史索引 `eraseIndex` 占约 **8.5%**。
2. **假设**：`eraseIndex` 原本使用 `unordered_map + deque` 维护终态记录与淘汰，每笔订单成交或撤单都要哈希插入、队列管理与旧键删除，且给每次撮合增加节点分配/释放。
3. **改动**：在 `MatchingEngine` 中用固定长度 `std::array<TerminalEntry, 4096>` 环形数组替代 `unordered_map + deque`，终态写入仅更新 `terminal_next_` 游标并覆盖写入，零动态内存分配。
4. **验证与代价**：
   - **环境口径**：WSL2、i5-12500H、4 vCPU、GCC 15.2、Release 编译、未绑核；100 万条固定种子合成事件（每 5 万条重置引擎），三轮交错取中位数。
   - **限价为主负载**（简历数字对应这组）：吞吐从 **3.32 M -> 4.01 M events/s（提升约 20.6%）**，单次撮合 `service` 耗时 P99 从 **744 ns -> 519 ns（降低 30.2%）**。
   - **成交密集负载**：吞吐 **6.78 M -> 7.49 M events/s**，P99 **388 -> 324 ns**；**撤单密集负载**：吞吐 **6.10 M -> 6.09 M events/s**，P99 **522 -> 489 ns**（撤单比例高时活动树查找占主导，收益主要在长尾）。
   - **清醒交代代价**：`statusOf` 查已终结订单从平均 O(1) 变成最多扫描 4096 项的线性遍历，且超过 4096 条的更早历史只能查外部 Journal，不再留在内存里。

### 6.2 一次诚实的负结果（极其加分！）
我尝试过用 `std::pmr::unsynchronized_pool_resource` 替代 `std::make_shared<Order>` 的默认分配器（代码里保留了 `use_pool` 开关，注意析构顺序把 `pool_` 声明在 `book_` 和 `orders_` 之前，保证容器先释放归还内存后再销毁池）。但实测下来，开启对象池反而**比 `malloc` 基线慢了约 7% ~ 11.6%**。原因是：
- PMR 池只接管了 `Order` 对象及其控制块，`std::map` 红黑树节点、`std::list` 节点、`std::unordered_map` 节点和返回的 `std::vector<Trade>` 依然在走默认分配器；
- `unsynchronized_pool_resource` 自身的分块索引和释放开销，在小对象高频场景下未必能打赢现代 glibc `malloc` 的线程本地缓存（tcache）。
- 所以我没有盲目上线，而是通过基准对照保留真实结论并默认关闭 `use_pool=false`。

---

## 7. 面试高频追问快答（12 题）

1. **为什么不用 `double` 存价格？**
   浮点数无法精确表示如 0.1 等十进制小数，连续加减后容易出现边界比较错误；改用 `int64_t` 整数 tick（如 1 tick = 0.01）后，价格比较和加减完全确定无误差。
2. **价格/时间优先在代码里怎么落地的？**
   价格优先靠两侧 `std::map`（买盘取 `rbegin()` 最高价，卖盘取 `begin()` 最低价）；时间优先靠 `PriceLevel` 里的 `std::list` 尾插队首取，部分成交留在队首，且整个引擎单线程串行分配单调 `seq`。
3. **你们的撤单真的是 O(1) 吗？**
   不是严格的 O(1)。哈希表 `locations_` 定位并删除链表节点本身平均 O(1)，但 `OrderBook::remove` 还要做一次 `levels.find(price)` 去更新该档位深度并在档位清空时删除节点，所以完整撤单是平均 **O(log P)**（P 是价格档位数）。若在 `Location` 里额外存价格档位迭代器可消掉这步。
4. **成交价怎么定？一张大单吃多档会怎样？**
   成交价永远取簿内**挂单（Maker）的价格**。一张大吃单跨多个价格档位时，会在 `match` 的 `while` 循环里逐档、逐笔生成多条不同价格的 `Trade`，每笔各自推进 `next_seq_`。
5. **为什么市价单有成交，最终状态却是 `Cancelled`？**
   市价单采用 **IOC（Immediate-Or-Cancel）** 语义：能吃到的立即成交，没吃掉的剩余数量直接撤销（不挂进订单簿），所以 `accepted=true`、`trades` 非空，但订单最终状态是 `Cancelled`，`unfilled_qty` 为被撤余量。
6. **PriceLevel 为什么存 `low` 和 `high` 两个 `uint64_t`？**
   防止某个价位挂单总量累加超过 64 位整数溢出导致撤单扣减错乱。内部用 128 位精确累增减，对外展示快照 `depth()` 时若 `high > 0` 则饱和到 `UINT64_MAX`。
7. **`MatchingEngine` 里 `pool_` 为什么声明在 `book_` 和 `orders_` 前面？**
   C++ 类成员析构顺序与声明顺序相反。`pool_` 声明在最前面，析构时最后销毁，保证 `book_` 和 `orders_` 里的 `pmr::allocate_shared` 订单先释放内存归还给池，避免悬空池访问。
8. **SPSC 队列能直接改成 MPSC（多生产者）吗？**
   不能。当前多个生产者同时 `tail_.load(relaxed)` 会读到相同槽位并相互覆盖，需要改用 CAS 抢槽位 + 槽位就绪标志（或每生产者独立 SPSC），不再是当前这套无锁协议。
9. **SPSC 只给 `tail_` 加 `release/acquire` 行吗？**
   不行。`tail_` 只保护“生产者写完数据 -> 消费者安全读”。还必须有消费者写 `head_` 的 `release` 和生产者读 `head_` 的 `acquire`，来保证“消费者已经把旧数据读走 -> 生产者才能安全覆写该槽位”。
10. **`epoll_wait` 收到 `eventfd` 可读读出 5，就只从响应队列 pop 5 个吗？**
    不对。`eventfd` 只是把多次写入累加合并成一个通知事件，代表“队列里可能有响应了”。IO 线程被唤醒后必须循环 `try_pop` 直到响应队列空为止。
11. **如果旧客户端断开了，新客户端恰好复用了同一个 `fd`，旧响应会发错人吗？**
    不会。`epoll_gateway` 为每次连接分配全局递增的 `uint64_t conn_id`，请求和响应携带 `conn_id`，IO 线程通过 `id_to_fd_` 查找活跃连接。旧连接关闭时已移除映射，旧响应会找不到映射并被安全丢弃。
12. **怎么保证重构/优化没有改坏撮合逻辑？**
    用 `order_generator` 生成固定种子的事件流，对比优化前后的成交记录、订单状态和最终盘口快照（`replay_test` 做 10 万事件的两次回放文本与快照逐字节对拍，`pipeline_test` 对比单线程与双线程成交总数和最终盘口/seq）；同时 `matching_test` 覆盖了 17 项核心边界用例。

## P125

> [!abstract] 第三方库扩展（用到再看）· gRPC 截止时间与幂等
> **适用场景**：分布式 RPC 调用中定义 `.proto` 服务契约、设置端到端截止时间、透传取消状态与设计写操作幂等重试。
> **返回主课**：[返回 CPP-39 · 给回放记录时间并定位输入文件](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-39_chrono双时钟体系与std_filesystem.md>)
> **相邻条目**：[P124 spdlog过滤与刷新](<P124_spdlog过滤与刷新.md>) ← 本篇 → [P126 pybind11对象寿命](<P126_pybind11对象寿命.md>)

### 一、核心心智与底层机制

客户端调用“扣减订单 A 库存 2 件”，等待 `100ms` 后收到 `DEADLINE_EXCEEDED`。页面提示失败并触发重试，结果库存被扣了 `4` 件。

服务端其实在 `70ms` 时就已提交事务，只是回包在 `120ms` 才到达。**`DEADLINE_EXCEEDED` 只证明客户端放弃等待，绝不证明服务端没有执行**。有副作用的写接口超时后，必须依靠业务幂等键兜底。

```mermaid
flowchart TD
    A["0ms: 客户端新建 ClientContext, 设 100ms 截止时间 (id=A)"] --> B["70ms: 服务端同事务扣库存并写入幂等表 id=A"]
    B --> C["响应在网络延迟"]
    A --> D["100ms: 等待耗尽 -> DEADLINE_EXCEEDED"]
    C --> E["120ms: 过晚响应被客户端丢弃"]
    D --> F["新建 ClientContext 沿用 id=A 重试 (attempt=2)"]
    F --> G["服务端命中幂等表 id=A, 直接回放原结果 8"]
```

核心机制要点：

- **绝对时间点**：`set_deadline` 接收的是 `system_clock::time_point` 绝对时刻，gRPC 会把它编码进 HTTP/2 请求头 `grpc-timeout` 发给服务端。
- **自动透传与检查**：下游收到请求后，通过 `ServerContext::deadline()` 读到剩余预算，并用 `IsCancelled()` 定期检查是否已超时或被上游取消。
- **单次上下文**：每个 `ClientContext` 严格绑定一次 RPC 尝试，重试必须重新构造新的上下文对象。

### 二、高频常用 API 与用法逐个拆解

#### 1. `.proto` 的 `service` 与 `rpc` 定义

`proto3` 文件先声明消息体再声明服务接口，经 `protoc` 与 `grpc_cpp_plugin` 生成 `*.pb.h`（消息）和 `*.grpc.pb.h`（Stub 与 Service 基类）：

- **一元 RPC**（最高频）：`rpc Reserve(ReserveRequest) returns (ReserveReply);`，一问一答。
- **流式 RPC**（了解即可）：在请求或响应类型前加 `stream` 关键字，可分别组成服务端流、客户端流与双向流。
- **设计建议**：所有写请求消息都显式携带 `string request_id = 1;` 作为业务幂等键。

#### 2. `ClientContext::set_deadline` 与 `TryCancel`

- **`context.set_deadline(deadline)`**：接收 `std::chrono::system_clock::time_point`（也支持 `gpr_timespec`）。超过该时刻仍未收到完整响应，调用立即返回 `StatusCode::DEADLINE_EXCEEDED`。
- **`context.TryCancel()`**：从另一线程主动取消正在进行的 RPC，客户端通常会收到 `StatusCode::CANCELLED`，服务端 `IsCancelled()` 变为 `true`。注意 `TryCancel` 是异步尽力通知，不能保证服务端在取消瞬间立刻回滚。
- **`server_ctx->deadline()`**：服务端获取本请求的截止时间，计算“本地剩余预算 = 截止时间 - 当前时间”，再留出序列化余量传给下一跳。

#### 3. 截止时间透传与重试幂等原则

- **剩余预算递减**：入口预算 `300ms`，本地耗时 `110ms`，下一跳 RPC 最多只能设 `190ms`，绝不能每一跳都重置满 `300ms`。
- **只重试可安全重试的失败**：读接口或带幂等键的写接口，通常仅对 `UNAVAILABLE` 和（在预算充足时）`DEADLINE_EXCEEDED` 做有限次指数退避加抖动重试。`INVALID_ARGUMENT`、`PERMISSION_DENIED` 等确定性错误重试多少次都不会成功。
- **双 ID 分离**：业务幂等键 `request_id` 在所有重试间保持不变；排障序号 `attempt` 每次传输递增。
- **同事务落库**：库存扣减与 `request_id` 唯一约束必须在同一数据库事务内提交，防止进程崩溃留下重复执行窗口。

#### 4. 常见 gRPC 状态码速记

| 状态码 | 含义 | 是否通常重试 |
| --- | --- | --- |
| `OK` | 调用成功 | 否 |
| `CANCELLED` | 调用方或框架主动取消 | 视业务而定 |
| `DEADLINE_EXCEEDED` | 等待超过截止时间（服务端可能已执行） | 仅幂等接口且有预算 |
| `INVALID_ARGUMENT` | 请求参数格式或取值非法 | 否（改参数） |
| `NOT_FOUND` | 目标资源不存在 | 否 |
| `ALREADY_EXISTS` | 唯一资源已存在 | 否 |
| `PERMISSION_DENIED` | 权限不足 | 否 |
| `UNAUTHENTICATED` | 身份凭证缺失或失效 | 刷票后重试 |
| `RESOURCE_EXHAUSTED` | 限流或配额耗尽 | 退避后限次重试 |
| `UNAVAILABLE` | 连接断开或服务暂不可用 | 退避后限次重试 |
| `INTERNAL` | 服务端内部严重错误 | 谨慎限次 |

#### 5. CMake 接入

```cmake
find_package(Protobuf REQUIRED)
find_package(gRPC CONFIG REQUIRED)

# 假设已通过 protoc 生成 inventory.pb.{h,cc} 与 inventory.grpc.pb.{h,cc}
add_executable(rpc_client
    client.cpp
    inventory.pb.cc
    inventory.grpc.pb.cc
)
target_link_libraries(rpc_client PRIVATE
    gRPC::grpc++
    protobuf::libprotobuf
)
```

### 三、完整可抄用的实战代码模板

#### 模板 1：真实 `.proto` 契约与 gRPC 客户端、服务端写法（需安装 gRPC）

`inventory.proto`：

```protobuf
syntax = "proto3";
package demo.inventory;

message ReserveRequest {
  string request_id = 1; // 业务幂等键：同一笔扣减的所有重试必须复用
  string sku = 2;
  int32 quantity = 3;
}

message ReserveReply {
  int32 remaining_stock = 1;
}

service InventoryService {
  rpc Reserve(ReserveRequest) returns (ReserveReply);
}
```

客户端与服务端关键代码：

```cpp
#include <chrono>          // std::chrono::system_clock milliseconds
#include <grpcpp/grpcpp.h> // Channel ClientContext ServerContext Status StatusCode
#include <iostream>        // std::cerr
#include <memory>          // std::unique_ptr
#include <string>          // std::string
#include "inventory.grpc.pb.h"

using demo::inventory::InventoryService;
using demo::inventory::ReserveReply;
using demo::inventory::ReserveRequest;

// 带截止时间与幂等重试的客户端封装
grpc::Status reserve_with_retry(InventoryService::Stub& stub,
                                const std::string& request_id,
                                const std::string& sku,
                                int qty,
                                std::chrono::milliseconds total_budget,
                                int max_attempts,
                                ReserveReply* out_reply) {
    // 计算整个业务动作的绝对总截止时间
    const auto hard_deadline = std::chrono::system_clock::now() + total_budget;
    ReserveRequest req;
    req.set_request_id(request_id); // 所有重试复用同一幂等键
    req.set_sku(sku);
    req.set_quantity(qty);

    grpc::Status last_status;
    for (int attempt = 1; attempt <= max_attempts; ++attempt) {
        const auto now = std::chrono::system_clock::now();
        if (now >= hard_deadline) {
            return grpc::Status(grpc::StatusCode::DEADLINE_EXCEEDED, "budget exhausted");
        }

        // 每次尝试必须新建独立的 ClientContext，禁止跨调用复用
        grpc::ClientContext ctx;
        ctx.set_deadline(hard_deadline);
        ctx.AddMetadata("x-attempt", std::to_string(attempt)); // 追踪序号随重试递增

        last_status = stub.Reserve(&ctx, req, out_reply);
        if (last_status.ok()) {
            return last_status;
        }

        // 仅对临时不可用或超时做重试；参数错误等确定性失败立即退出
        const auto code = last_status.error_code();
        if (code != grpc::StatusCode::UNAVAILABLE &&
            code != grpc::StatusCode::DEADLINE_EXCEEDED) {
            return last_status;
        }
        // 生产环境这里还应加上带随机抖动的指数退避（如 sleep_for）
    }
    return last_status;
}

// 服务端实现片段：检查取消与透传剩余 deadline
class InventoryImpl final : public InventoryService::Service {
public:
    grpc::Status Reserve(grpc::ServerContext* ctx,
                         const ReserveRequest* req,
                         ReserveReply* reply) override {
        // 1. 入口先看上游是否已经放弃等待
        if (ctx->IsCancelled()) {
            return grpc::Status(grpc::StatusCode::CANCELLED, "client cancelled");
        }
        // 2. 若需继续调用下游 RPC，应透传 ctx->deadline()（减去本地预留余量）
        const auto downstream_deadline = ctx->deadline() - std::chrono::milliseconds(20);
        (void)downstream_deadline;

        // 3. 真正写库时需在同一事务中完成“唯一幂等键检查与写入 + 库存扣减”
        (void)req;
        reply->set_remaining_stock(8);
        return grpc::Status::OK;
    }
};

// 创建通道与 Stub 的常规入口（示范未启动真实服务端）
void demo_connect() {
    auto ch = grpc::CreateChannel("127.0.0.1:50051", grpc::InsecureChannelCredentials());
    std::unique_ptr<InventoryService::Stub> stub = InventoryService::NewStub(ch);
    ReserveReply reply;
    auto st = reserve_with_retry(*stub, "order-A", "SKU-1", 2,
                                 std::chrono::milliseconds(300), 2, &reply);
    if (!st.ok()) {
        std::cerr << "rpc failed code=" << st.error_code()
                  << " msg=" << st.error_message() << '\n';
    }
}
```

#### 模板 2：纯标准 C++17 模拟截止时间预算透传与幂等账本

用 `g++ -std=c++17 -Wall -Wextra -Wpedantic` 直接编译运行，验证“超时已提交 → 重试回放原结果 → 同 ID 异参拒绝 → 剩余预算递减”。

```cpp
#include <algorithm> // std::max
#include <cassert>   // assert
#include <map>       // std::map
#include <string>    // std::string

struct Entry {
    int quantity; // 首次请求的参数
    int after;    // 首次提交后的剩余库存
};

struct Ledger {
    int stock = 10;
    std::map<std::string, Entry> done; // 模拟持久化幂等唯一索引表

    // 返回 >= 0 为扣减后库存；-1 为同 ID 参数冲突；-2 为数量或库存非法
    int reserve(const std::string& request_id, int qty) {
        auto it = done.find(request_id);
        if (it != done.end()) {
            // 同 ID 且参数一致：直接回放旧结果，不二次扣减
            // 同 ID 但参数不同：明确拒绝冲突请求
            return (it->second.quantity == qty) ? it->second.after : -1;
        }
        if (qty <= 0 || qty > stock) {
            return -2;
        }
        // 先完成可能抛异常的节点分配，再修改整数库存，保持强异常安全
        done.emplace(request_id, Entry{qty, stock - qty});
        stock -= qty;
        return stock;
    }
};

// 计算传给下游 RPC 的剩余预算（毫秒），保证不会出现负数
int next_hop_budget_ms(int total_budget_ms, int elapsed_ms, int reserve_ms) {
    return std::max(0, total_budget_ms - elapsed_ms - reserve_ms);
}

int main() {
    Ledger ledger;

    // 第 1 次尝试：服务端成功扣减 2 件（库存剩 8），假设回包在网络丢失导致客户端超时
    assert(ledger.reserve("order-A", 2) == 8);

    // 第 2 次尝试：沿用 request_id "order-A" 与相同数量 -> 回放 8，库存不重复扣减
    assert(ledger.reserve("order-A", 2) == 8 && ledger.stock == 8);

    // 同一 ID 却传不同数量 -> 拒绝冲突
    assert(ledger.reserve("order-A", 3) == -1 && ledger.stock == 8);

    // 预算透传：总 300ms，已耗时 90ms，预留组装响应 20ms -> 下游最多 190ms
    assert(next_hop_budget_ms(300, 90, 20) == 190);
    // 已超时时不再给下游派发正预算
    assert(next_hop_budget_ms(300, 310, 20) == 0);
    return 0;
}
```

### 四、生产最常踩的 3 个坑（错对同框）

**坑 1：重试时复用同一个 `ClientContext`**

```cpp
// 错：gRPC 禁止把已使用过的 ClientContext 再次传入 Stub 调用（会触发断言崩溃）
grpc::ClientContext ctx;
auto st = stub->Reserve(&ctx, req, &reply);
if (!st.ok()) {
    st = stub->Reserve(&ctx, req, &reply); // 危险：复用同一 ctx
}

// 对：每次重试都创建全新的 ClientContext 并重新设置 deadline
for (int attempt = 0; attempt < 2; ++attempt) {
    grpc::ClientContext ctx;
    ctx.set_deadline(hard_deadline);
    st = stub->Reserve(&ctx, req, &reply);
    if (st.ok()) break;
}
```

**坑 2：下游每一跳重新重置完整超时预算**

```cpp
// 错：上游只剩 40ms 就要放弃了，下游却新设 300ms 白白浪费数据库与线程
downstream_ctx.set_deadline(std::chrono::system_clock::now() + std::chrono::milliseconds(300));

// 对：继承上游剩余截止时间，并预留少许收尾时间
const auto remaining_deadline = server_ctx->deadline() - std::chrono::milliseconds(20);
downstream_ctx.set_deadline(remaining_deadline);
```

**坑 3：每次超时重试都换一个新的 `request_id`**

```cpp
// 错：每次重试生成新 UUID，服务端无法识别是同一笔扣减，导致双倍扣费
req.set_request_id(generate_uuid());
stub->Reserve(&ctx, req, &reply);

// 对：进入重试循环前固定业务幂等键；另用 metadata 记录 attempt 序号排障
req.set_request_id(order_idempotency_key); // 所有重试不变
ctx.AddMetadata("x-attempt", std::to_string(attempt));
```

### 五、记忆锚点与高频自测问答

- **超时≠未执行**：`DEADLINE_EXCEEDED` 只说明没等来回复，写接口必须有幂等键。
- **双 ID 规则**：`request_id` 全程不变负责去重，`attempt` 每次递增负责追踪。
- **单次上下文**：一次 RPC 尝试对应一个全新 `ClientContext`。
- **预算只减不加**：下游 deadline 只能等于或小于上游剩余 deadline。

**1. 客户端收到 `DEADLINE_EXCEEDED` 时，为什么不能断言服务端没有提交？**

> [!answer]- 展开参考回答
> 请求未送达、服务端卡在执行中、以及服务端已经提交但回包丢在网络里，在客户端都会表现为 `DEADLINE_EXCEEDED`。仅凭超时状态码无法推断服务端真实历史。

**2. 幂等键为什么不能只存在服务进程的 `std::unordered_set` 里？**

> [!answer]- 展开参考回答
> 第一，多副本负载均衡会把重试打到另一台实例；第二，服务重启内存记录会丢失；第三，“先改库再记集合”之间存在崩溃窗口。必须把业务变更与幂等键唯一约束放进同一数据库事务或持久化存储中原子提交。

**3. 入口总预算 `300ms`，排队 `50ms`、本地计算 `40ms`、预留返包 `20ms`，下一跳 RPC 最多设多少？**

> [!answer]- 展开参考回答
> 最多 `190ms`（`300 - 50 - 40 - 20`）。如果给下一跳也设 `300ms`，上游早已放弃返回，下游却继续占用线程、连接池与锁，极易引发级联雪崩。

**4. 调用 `TryCancel()` 后，服务端一定立刻停止执行并回滚吗？**

> [!answer]- 展开参考回答
> 不一定。`TryCancel()` 是异步尽力取消。如果服务端长循环从不检查 `ServerContext::IsCancelled()`，或事务已进入提交阶段，服务端仍会继续执行完。长耗时服务端代码应定期主动检查取消标志提前退出。

**5. `INVALID_ARGUMENT` 和 `UNAVAILABLE` 哪一个适合自动重试？**

> [!answer]- 展开参考回答
> `UNAVAILABLE`（网络闪断、节点重启等瞬态故障）适合加退避做有限次重试；`INVALID_ARGUMENT` 属于确定性入参错误，原样重试永远失败，只会放大无效流量。

**6. 同一 `request_id` 带着不同的 `quantity` 再次到达服务端，应当如何处理？**

> [!answer]- 展开参考回答
> 应当显式拒绝并返回冲突错误（例如 `INVALID_ARGUMENT` 或 `FAILED_PRECONDITION`）。若直接静默返回旧结果，会把调用方的参数错乱或重放攻击掩盖掉。

| 自测题号 | 0 分（不会） | 1 分（模糊） | 2 分（基本会） | 3 分（透彻能写） |
| --- | --- | --- | --- | --- |
| 第 1 题（超时语义） | ☐ | ☐ | ☐ | ☐ |
| 第 2 题（持久化幂等） | ☐ | ☐ | ☐ | ☐ |
| 第 3 题（预算计算） | ☐ | ☐ | ☐ | ☐ |
| 第 4 题（TryCancel） | ☐ | ☐ | ☐ | ☐ |
| 第 5 题（状态码重试） | ☐ | ☐ | ☐ | ☐ |
| 第 6 题（同 ID 异参） | ☐ | ☐ | ☐ | ☐ |

## P123

> [!abstract] 第三方库扩展（用到再看）· Protobuf 二进制往返
> **适用场景**：跨语言或跨版本 RPC 与存储协议中，掌握 `.proto` 高频语法、varint 与 ZigZag 编码、前后向兼容性规则、TCP 长度前缀分帧及 CMake `protobuf_generate` 接入。
> **返回主课**：[返回 CPP-24 · 存储分配和对象构造分开看](<../04_智能指针与现代内存模型/CPP-24_new_delete_placement_new与malloc区别.md>)
> **相邻条目**：[P122 TensorFlow张量布局](<P122_TensorFlow张量布局.md>) ← 本篇 → [P124 spdlog过滤与刷新](<P124_spdlog过滤与刷新.md>)

### 一、核心心智与底层机制

把 `value = 42` 放进 Protobuf 消息序列化后，线上只有两个字节 `08 2A`，完全没有 `"value"` 字段名。接收方却能精准还原，而且新版本加了字段后旧程序仍能跳过不认识的部分。

核心原理是 **TLV 变体编码**：每个字段前面是一个 `tag`（键），由 `(field_number << 3) | wire_type` 组成：

- **高位（右移 3 位）**：`.proto` 里声明的字段编号（`1..15` 的 tag 仅占 **1 字节**，高频字段优先占前 15 号）。
- **低 3 位**：线型 `wire_type`，告诉解码器“后面怎么切分字节”，因此未知字段也能被安全跳过。
- **Varint 编码**：每个字节低 `7` 位存数据，最高位 `0x80` 为 `1` 表示后面还有字节、为 `0` 表示结束；**低 7 位组在前（小端组序）**。
- **ZigZag 编码（`sint32` `sint64`）**：普通 `int32` 用补码编 `-1` 需要占满 **10 字节**；`sint32` 先做 ZigZag 映射 `(n << 1) ^ (n >> 31)` 把 `-1` 映成 `1`，只需 **1 字节**。
- **TCP 无消息边界**：Protobuf 本身不带帧长，走 TCP 必须自己加**4 字节大端长度前缀**，并设最大帧长上限防 OOM。

```mermaid
flowchart TD
    A["TCP 字节流到达接收缓冲"] --> B{"可读 >= 4 字节长度头?"}
    B -- 否 --> W["等待更多字节 (半包)"]
    B -- 是 --> C["读取大端 uint32 frame_len"]
    C --> D{"frame_len <= kMaxFrameSize?"}
    D -- 否 --> E["断开并告警 (防超大包 DoS)"]
    D -- 是 --> F{"可读 >= 4 + frame_len?"}
    F -- 否 --> W
    F -- 是 --> G["切出载荷并逐字段读 tag"]
    G --> H{"已知字段编号?"}
    H -- 是 --> I["按 wire_type 解码赋值"]
    H -- 否 --> J["按 wire_type 跳过保前向兼容"]
```

短词对照（常见 wire type 与解码方式）：

| `wire_type` | 名称 | 常见 `.proto` 类型 | 跳过方式 |
| --- | --- | --- | --- |
| `0` | Varint | `int32` `uint32` `sint32` `bool` `enum` | 读到最高位为 `0` 的字节 |
| `1` | I64 | `fixed64` `sfixed64` `double` | 固定跳过 `8` 字节 |
| `2` | LEN | `string` `bytes` 嵌套消息 `map` | 先读 varint 长度 `N`，跳过 `N` 字节 |
| `5` | I32 | `fixed32` `sfixed32` `float` | 固定跳过 `4` 字节 |

十六进制手工解码示例：

| 字节序列 | 解码过程 | 还原结果 |
| --- | --- | --- |
| `08 2A` | tag `0x08` → 字段 `1` 线型 `0`；值 `0x2A` | `42` |
| `08 96 01` | 低组 `0x96 & 0x7F = 22`，高组 `1 * 128` | `150` |
| `08 96` | 最高位仍为 `1` 但字节耗尽 | 截断错误 |
| `12 02 6D 73` | tag `0x12` → 字段 `2` 线型 `2`；长度 `2`；`"ms"` | `"ms"` |

### 二、高频常用 API 与用法逐个拆解

#### 1. `.proto` 高频语法要素

- **`syntax = "proto3";`**：文件首行声明版本，避免退回 proto2。
- **`message` 与 `field number`**：字段编号一旦上线就是二进制契约，**改名通常兼容，改编号必破坏兼容**。
- **`optional`（proto3.15+ 默认支持）**：开启**显式存在性**，生成 `has_xxx()` 与 `clear_xxx()`，用来区分“没传”和“传了默认值 `0` 或 `""`”。
- **`repeated`**：变长数组，C++ 中常用 `add_xxx()` `xxx_size()` `xxx(i)` `mutable_xxx(i)`。
- **`oneof`**：互斥联合体（同时最多一个成员生效），赋值新成员会自动清除旧成员；用 `xxx_case()` 枚举判断当前活跃分支。
- **`reserved`**：删除字段后同时封存编号与名称（`reserved 3, 4; reserved "old_name";`），防止新人复用旧编号引发静默数据错乱。

#### 2. 前后向兼容性规则速查

| 协议演进操作 | 兼容性 | 关键说明 |
| --- | --- | --- |
| 新增 `optional` 或 `repeated` 字段 | 安全 | 旧端按 unknown field 跳过 |
| 修改字段名称（保留编号） | 安全 | 二进制不含字段名（注意 JSON 会变） |
| 删除字段并加 `reserved` | 安全 | 防止未来误复用旧编号 |
| 删除字段后复用旧编号 | 危险 | 新旧语义混淆导致静默错解码 |
| `int32` 改成 `sint32` | 危险 | 线型虽同为 `0`，但负数编码完全不同 |
| 改变字段编号或 `wire_type` | 危险 | 解码失败或读取脏值 |

#### 3. C++ 高频序列化与反序列化 API

- **`msg.SerializeToString(&wire)`**：序列化到 `std::string`，**必须检查 `bool` 返回值**。
- **`msg.ParseFromString(wire)`**：从 `std::string` 反序列化，**必须检查 `bool` 返回值**；注意默认会先清空 `msg`（而 `MergeFromString` 是合并语义）。
- **`SerializeToArray(buf, size)` / `ParseFromArray(buf, size)`**：对接自定义内存池或零额外 `string` 分配的高频路径，配合 `msg.ByteSizeLong()` 预先计算字节数。
- **`msg.Clear()` / `msg.DebugString()`**：复用消息对象避免反复分配；`DebugString()` 仅用于调试排障，切勿用来做持久化或跨机协议。

#### 4. CMake 现代接入 `protobuf_generate`

```cmake
cmake_minimum_required(VERSION 3.16)
project(proto_demo LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

find_package(Protobuf REQUIRED)

# 先声明目标，再挂接 .proto 源码让构建系统自动调用 protoc 生成 .pb.h/.pb.cc
add_library(sensor_proto STATIC proto/sensor.proto)
target_include_directories(sensor_proto PUBLIC "${CMAKE_CURRENT_BINARY_DIR}")
target_link_libraries(sensor_proto PUBLIC protobuf::libprotobuf)

# 现代推荐写法（替代旧的 protobuf_generate_cpp 全局变量写法）
protobuf_generate(TARGET sensor_proto LANGUAGE cpp)

add_executable(proto_app src/main.cpp)
target_link_libraries(proto_app PRIVATE sensor_proto)
```

> 若使用较老版本的 CMake 或自定义 FindProtobuf 模块未提供 `protobuf_generate`，则退回 `protobuf_generate_cpp(PROTO_SRCS PROTO_HDRS proto/sensor.proto)`。

### 三、完整可抄用的实战代码模板

#### 模板 1：完整 `.proto` schema 与 C++ 长度前缀收发骨架

```protobuf
syntax = "proto3";
package telemetry;

message SensorEvent {
  // 高频字段放在 1..15 号，tag 只占 1 字节
  int32 value = 1;
  string unit = 2;

  // 区分“未采集”和“确实采集到了 0”
  optional int32 battery_pct = 4;

  // 变长标签列表
  repeated string tags = 5;

  // 互斥载荷：同时只携带一种详情
  oneof detail {
    string error_msg = 6;
    sint32 delta = 7; // 负数常见时用 sint32 省字节
  }

  // 已废弃字段编号与名字永久封存
  reserved 3;
  reserved "legacy_flag";
}
```

```cpp
#include <cstdint>
#include <cstring>
#include <stdexcept>
#include <string>
#include "sensor.pb.h" // 由 protoc 生成

constexpr std::uint32_t kMaxFrameBytes = 4u * 1024u * 1024u; // 4 MiB 防 DoS 上限

// 大端编码 4 字节长度头并追加 Protobuf 序列化载荷
std::string pack_length_prefixed(const telemetry::SensorEvent& msg) {
    std::string body;
    if (!msg.SerializeToString(&body)) {
        throw std::runtime_error("protobuf serialize failed");
    }
    if (body.size() > kMaxFrameBytes) {
        throw std::length_error("protobuf frame exceeds limit");
    }
    const auto len = static_cast<std::uint32_t>(body.size());
    std::string frame;
    frame.reserve(4 + body.size());
    // 统一使用网络字节序（大端），跨 x86/ARM 平台兼容
    frame.push_back(static_cast<char>((len >> 24) & 0xFFu));
    frame.push_back(static_cast<char>((len >> 16) & 0xFFu));
    frame.push_back(static_cast<char>((len >> 8) & 0xFFu));
    frame.push_back(static_cast<char>(len & 0xFFu));
    frame.append(body);
    return frame;
}

// 解析单条已知完整帧（先由外层拆帧器确保长度已齐）
telemetry::SensorEvent unpack_payload(const std::string& body) {
    telemetry::SensorEvent ev;
    if (!ev.ParseFromString(body)) {
        throw std::runtime_error("protobuf parse failed");
    }
    // 区分 optional 是否显式设置
    if (ev.has_battery_pct()) {
        // 即使值为 0 也会进入这里
    }
    // 判定 oneof 当前活跃分支
    if (ev.detail_case() == telemetry::SensorEvent::kDelta) {
        (void)ev.delta();
    }
    return ev;
}
```

#### 模板 2：纯标准 C++17 迷你 Protobuf 编码器、未知字段跳过与 TCP 拆帧器（可直接编译运行）

手写核心子集：varint 编解码（含截断与移位溢出防御）、ZigZag 编解码（验证 `-1` 只占 1 字节）、字段 `1` `optional` varint、字段 `2` LEN 字符串、遇到未知字段（如未来版本新增字段 `9`）按 `wire_type` 安全跳过，以及模拟 TCP 半包粘包的 4 字节长度前缀分帧器。

```cpp
#include <cassert>
#include <cstddef>
#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

using Bytes = std::vector<std::uint8_t>;

// 1. Varint 编码：每字节低 7 位数据，最高位 1 表示后面还有字节
void append_varint(Bytes& out, std::uint64_t value) {
    while (value >= 0x80u) {
        out.push_back(static_cast<std::uint8_t>((value & 0x7Fu) | 0x80u));
        value >>= 7;
    }
    out.push_back(static_cast<std::uint8_t>(value));
}

// Varint 解码：带截断检测与移位溢出保护（最多 10 字节 / 70 位）
bool read_varint(const Bytes& buf, std::size_t& pos, std::uint64_t& value) noexcept {
    value = 0;
    unsigned int shift = 0;
    while (pos < buf.size()) {
        const std::uint8_t b = buf[pos++];
        if (shift == 63 && (b & 0x7Eu) != 0) {
            return false; // 第 10 字节溢出 uint64_t
        }
        value |= static_cast<std::uint64_t>(b & 0x7Fu) << shift;
        if ((b & 0x80u) == 0) {
            return true; // 最高位为 0，本整数完整结束
        }
        shift += 7;
        if (shift >= 70) {
            return false; // 超过合法长度上限
        }
    }
    return false; // 数据截断（最高位仍为 1 但缓冲耗尽）
}

// 2. ZigZag 编解码：把负数交替映射到小正整数（-1 -> 1，1 -> 2，-2 -> 3）
constexpr std::uint32_t zigzag_encode32(std::int32_t n) noexcept {
    return (static_cast<std::uint32_t>(n) << 1) ^
           static_cast<std::uint32_t>(n >> 31);
}

constexpr std::int32_t zigzag_decode32(std::uint32_t z) noexcept {
    return static_cast<std::int32_t>((z >> 1) ^ static_cast<std::uint32_t>(-static_cast<std::int32_t>(z & 1u)));
}

// 3. 按 wire_type 跳过未知字段，保证旧端面对新端加字段时前向兼容
bool skip_field(const Bytes& buf, std::size_t& pos, std::uint64_t wire_type) noexcept {
    switch (wire_type) {
        case 0: { // Varint
            std::uint64_t ignored = 0;
            return read_varint(buf, pos, ignored);
        }
        case 1: // I64
            if (buf.size() - pos < 8) return false;
            pos += 8;
            return true;
        case 2: { // LEN: 先读长度 N 再跳过 N 字节
            std::uint64_t len = 0;
            if (!read_varint(buf, pos, len) || buf.size() - pos < len) return false;
            pos += static_cast<std::size_t>(len);
            return true;
        }
        case 5: // I32
            if (buf.size() - pos < 4) return false;
            pos += 4;
            return true;
        default:
            return false; // 非法线型直接拒收
    }
}

struct MiniReading {
    bool has_delta = false; // 模拟 optional 显式存在性
    std::int32_t delta = 0; // 字段 1：sint32 (ZigZag + Varint)
    std::string unit;       // 字段 2：string (LEN)
};

// 编码 MiniReading（含可选新版本未知字段 9，用于验证前向兼容）
Bytes encode_reading(const MiniReading& r, bool include_future_field = false) {
    Bytes out;
    // 字段 1 (wire_type = 0)：仅当显式设置时写入，即使值为 0 也能与“未传”区分
    if (r.has_delta) {
        append_varint(out, (1u << 3) | 0u); // tag = 0x08
        append_varint(out, zigzag_encode32(r.delta));
    }
    // 字段 2 (wire_type = 2)：先写长度再写 UTF-8 字节
    if (!r.unit.empty()) {
        append_varint(out, (2u << 3) | 2u); // tag = 0x12
        append_varint(out, r.unit.size());
        out.insert(out.end(), r.unit.begin(), r.unit.end());
    }
    // 模拟未来版本新增字段 9（string 类型）
    if (include_future_field) {
        const std::string_view extra = "v2";
        append_varint(out, (9u << 3) | 2u);
        append_varint(out, extra.size());
        out.insert(out.end(), extra.begin(), extra.end());
    }
    return out;
}

bool decode_reading(const Bytes& wire, MiniReading& out) noexcept {
    out = MiniReading{};
    std::size_t pos = 0;
    while (pos < wire.size()) {
        std::uint64_t tag = 0;
        if (!read_varint(wire, pos, tag)) {
            return false;
        }
        const std::uint64_t field_num = tag >> 3;
        const std::uint64_t wire_type = tag & 0x07u;
        if (field_num == 0) {
            return false; // 字段编号 0 在 Protobuf 中非法
        }

        if (field_num == 1 && wire_type == 0) {
            std::uint64_t z = 0;
            if (!read_varint(wire, pos, z)) return false;
            out.has_delta = true;
            out.delta = zigzag_decode32(static_cast<std::uint32_t>(z));
        } else if (field_num == 2 && wire_type == 2) {
            std::uint64_t len = 0;
            if (!read_varint(wire, pos, len) || wire.size() - pos < len) return false;
            out.unit.assign(reinterpret_cast<const char*>(wire.data() + pos),
                            static_cast<std::size_t>(len));
            pos += static_cast<std::size_t>(len);
        } else {
            // 未知字段编号：按线型跳过，保持前向兼容
            if (!skip_field(wire, pos, wire_type)) return false;
        }
    }
    return true;
}

// 4. 4 字节大端长度前缀分帧器（模拟 TCP 半包与粘包拆解）
constexpr std::uint32_t kMaxFrameLen = 1024u * 1024u;

Bytes frame_pack(const Bytes& payload) {
    const auto len = static_cast<std::uint32_t>(payload.size());
    Bytes f;
    f.reserve(4 + payload.size());
    f.push_back(static_cast<std::uint8_t>((len >> 24) & 0xFFu));
    f.push_back(static_cast<std::uint8_t>((len >> 16) & 0xFFu));
    f.push_back(static_cast<std::uint8_t>((len >> 8) & 0xFFu));
    f.push_back(static_cast<std::uint8_t>(len & 0xFFu));
    f.insert(f.end(), payload.begin(), payload.end());
    return f;
}

// 从 recv_buf 尝试弹出一条完整载荷；返回 false 表示半包等待，越界则抛异常
bool try_pop_frame(Bytes& recv_buf, Bytes& payload_out) {
    if (recv_buf.size() < 4) {
        return false; // 长度头尚未收齐
    }
    const std::uint32_t len =
        (static_cast<std::uint32_t>(recv_buf[0]) << 24) |
        (static_cast<std::uint32_t>(recv_buf[1]) << 16) |
        (static_cast<std::uint32_t>(recv_buf[2]) << 8) |
        static_cast<std::uint32_t>(recv_buf[3]);
    if (len > kMaxFrameLen) {
        throw std::length_error("frame too large");
    }
    if (recv_buf.size() - 4 < len) {
        return false; // 载荷尚未收齐
    }
    payload_out.assign(recv_buf.begin() + 4, recv_buf.begin() + 4 + len);
    recv_buf.erase(recv_buf.begin(), recv_buf.begin() + 4 + len);
    return true;
}

int main() {
    // 1. Varint 边界与 ZigZag 编码验证
    Bytes v;
    append_varint(v, 150);
    assert((v == Bytes{0x96, 0x01}));
    v.clear();
    append_varint(v, zigzag_encode32(-1));
    assert((v == Bytes{0x01})); // ZigZag 把 -1 压到仅 1 字节

    // 2. 截断 varint 必须被拒绝
    std::uint64_t tmp = 0;
    std::size_t pos = 0;
    assert(!read_varint(Bytes{0x96}, pos, tmp));

    // 3. 模拟新端发出带未知字段 9 的两条消息，并人为粘包+半包切分
    const Bytes m1 = encode_reading({true, 0, "ms"}, true);   // 显式传 0 保留 has_delta
    const Bytes m2 = encode_reading({false, 0, "us"}, false); // 未传 delta
    assert(m1[0] == 0x08 && m1[1] == 0x00); // optional 0 确实写出

    Bytes stream = frame_pack(m1);
    const Bytes f2 = frame_pack(m2);
    stream.insert(stream.end(), f2.begin(), f2.end());

    // 先喂前 3 字节（半包），确认拆不出完整帧
    Bytes recv(stream.begin(), stream.begin() + 3);
    Bytes payload;
    assert(!try_pop_frame(recv, payload));

    // 补齐剩余字节（粘包），连续拆出 2 条消息并验证前向兼容
    recv.insert(recv.end(), stream.begin() + 3, stream.end());
    assert(try_pop_frame(recv, payload));
    MiniReading r1;
    assert(decode_reading(payload, r1));
    assert(r1.has_delta && r1.delta == 0 && r1.unit == "ms");

    assert(try_pop_frame(recv, payload));
    MiniReading r2;
    assert(decode_reading(payload, r2));
    assert(!r2.has_delta && r2.unit == "us");
    assert(recv.empty());

    std::cout << "Mini Protobuf varint, ZigZag, unknown-field skip, and TCP framing passed.\n";
    return 0;
}
```

### 四、生产最常踩的 3 个坑（错对同框）

#### 坑 1：删字段后复用旧编号，或把 `int32` 直接改成 `sint32`

```protobuf
// ❌ 错误写法：删掉 old_timeout = 3 后直接把编号 3 挪给新字段 retry_count
message Config {
  int32 retry_count = 3; // 旧客户端会把重试次数当成超时时间
}

// ✅ 正确写法：永久 reserved 旧编号与旧名，新字段分配全新编号
message Config {
  reserved 3;
  reserved "old_timeout";
  int32 retry_count = 4;
}
```

#### 坑 2：TCP 裸发 Protobuf 不分帧，或拆帧不做最大长度校验

```cpp
// ❌ 错误写法：TCP 会粘包拆包，ParseFromString 会直接失败；无上限会被恶意大包打 OOM
socket.send(wire);
std::vector<uint8_t> body(frame_len); // 若对方伪造 frame_len = 2GB，进程崩溃

// ✅ 正确写法：4 字节大端长度前缀 + 严格上限校验
if (frame_len > kMaxFrameBytes) return close_connection();
```

#### 坑 3：忽略 `SerializeToString` `ParseFromString` 返回值或误解 proto3 默认值

```cpp
// ❌ 错误写法：失败仍继续用空对象；把没传和传了 0 混为一谈
dst.ParseFromString(wire);
if (dst.timeout_ms() == 0) { /* 无法区分“未设置”和“明确传 0” */ }

// ✅ 正确写法：必须检查返回值；需要区分存在性时在 .proto 中声明 optional
if (!dst.ParseFromString(wire)) return false;
if (dst.has_timeout_ms()) { /* 即使为 0 也能准确识别 */ }
```

### 五、记忆锚点与高频自测问答

记忆锚点：**认编号不认名字；`(编号 << 3) | 线型` 1..15 占 1 字节；varint 低组在前 0x80 续传；负数高频用 `sint32`；删字段必 `reserved`；TCP 必加 4 字节长度头并限最大帧长。**

**1. 为什么删除 Protobuf 字段后一定要加 `reserved`？**

> [!answer]- 展开参考回答
> 二进制流中只携带字段编号不携带字段名。如果删除编号 `3` 后没有 `reserved`，未来同事不小心把新字段也编为 `3`，旧消费者会把新字段按旧含义静默解码，导致极难排查的线上数据错乱。

**2. `int32` 和 `sint32` 在 C++ 里都是 `int32_t`，为什么互换会破坏兼容？**

> [!answer]- 展开参考回答
> 两者 `wire_type` 都是 `0`（Varint），但负数编码完全不同：`int32` 把 `-1` 符号扩展为 64 位补码，编出 10 字节；`sint32` 先做 ZigZag 映射把 `-1` 变成 `1`，只占 1 字节。直接互换会导致接收方把负数解码成天文数字或把正数解错。

**3. 为什么推荐把最常用的字段放在编号 `1` 到 `15` 之间？**

> [!answer]- 展开参考回答
> tag 由 `(编号 << 3) | 线型` 构成，低 3 位固定给线型，1 字节 varint 只剩低 4 位（数值 `0..15`）存放字段编号（编号 `0` 非法）。因此编号 `1..15` 的 tag 只需 1 字节，编号 `16..2047` 则要 2 字节。

**4. proto3 中怎么区分客户端“根本没传这个字段”和“明确传了 `0`”？**

> [!answer]- 展开参考回答
> 默认的隐式存在性标量字段在值为 `0` 时不写入字节流。应在 `.proto` 中为该字段加上 `optional` 关键字（开启显式存在性），C++ 代码中即可通过 `has_xxx()` 准确判断。

**5. 为什么 `ParseFromString` 不能直接用在 TCP `recv` 到的原始字节块上？**

> [!answer]- 展开参考回答
> TCP 是无边界字节流，一次 `recv` 可能只收到半条消息，也可能粘着两条半消息；而 Protobuf wire format 本身没有消息结束标记。必须在外层加长度前缀（常用 4 字节大端长度头）或使用 gRPC 等自带分帧的 RPC 框架。

**6. 两个逻辑字段完全相同的 Protobuf 对象，序列化出的字节一定逐字节相等吗？**

> [!answer]- 展开参考回答
> 不一定。字段写入顺序、map 键的迭代顺序、是否存在未知字段以及浮点 NaN 表现都可能导致字节序列不完全一致。测试与比对时应比较反序列化后的字段语义，不要把单次二进制输出当成哈希键。

#### 0–3 分轻量自测表

| 评分 | 判定标准 |
| --- | --- |
| 0 分 | 以为 Protobuf 二进制里存字段名且自带 TCP 消息边界 |
| 1 分 | 了解 tag 与 varint，但容易忘 `reserved` 或 `optional` |
| 2 分 | 能独立编写 `.proto`、`protobuf_generate` CMake 和长度前缀拆帧 |
| 3 分 | 能讲清 ZigZag、未知字段跳过、防 OOM 上限与完整兼容矩阵 |

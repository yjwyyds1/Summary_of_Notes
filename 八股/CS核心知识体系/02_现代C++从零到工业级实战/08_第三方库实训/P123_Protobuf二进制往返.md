# P123　Protobuf二进制往返

<!-- roadmap135:begin -->
## P123

[返回 CPP-24 · 存储分配和对象构造分开看](<../04_智能指针与现代内存模型/CPP-24_new_delete_placement_new与malloc区别.md>)　先完成语言主线，再按本节要求准备外部环境。

**protobuf**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 主实验未完成依赖验证 · 第二实验已运行

> [!abstract] 本课定位
> 从 Protobuf 的字段键、变长整数与消息演进解释二进制兼容性。
>
> 对照主课的这个问题重新推导一遍。重复构造后是否总要用 launder？
>
> **按 PDF 编号浏览**　[P122 TensorFlow张量布局](<P122_TensorFlow张量布局.md>) ← 本课 → [P124 spdlog过滤与刷新](<P124_spdlog过滤与刷新.md>)

### 一、一个整数变成了哪几个字节

发送方把数字 42 写进 Int32Value，接收方却没有收到变量名 value 的文本。调试者拿到的是两个字节 08 2A。为什么接收者能还原数值？

如果后来把字段改名、增加单位、删除旧字段，哪些改变会被旧程序察觉？从这两个字节开始，可以把源码中的字段与传输格式逐项对应起来。

> [!summary] 核心结论
> 二进制编码通过字段号和线型定位数据，名字主要作用于源码和文本接口。编号复用可能让旧数据被误解。这里用自带的 Int32Value 免去生成步骤，不能据此假设任意类型变更都兼容。

### 二、核心原理分步推演

#### 2.1　第一个字节怎样指明字段

本例 Int32Value 内的 value 是编号 1 的 int32 字段。普通字段的键由字段编号左移三位，再与线型编码组合。

这里表示变长整数的线型为 0，所以键等于 1 乘 8 加 0，结果为 8，十六进制写成 08。接收方读出键后，用高位得到编号 1，再根据线型决定怎样读取后续字节。字段名由接收方自己的消息定义提供，字节流里没有拼写这个名字。

#### 2.2　第二个字节为什么足以表示 42

变长整数的每个字节用低七位携带数据，最高位表示是否还要继续读取。42 小于 128，写成一个字节 2A 即可。

换成 150，除以 128 得商 1 余 22。低组先写，22 的十六进制是 16，再加继续标记得到 96。

最后一组写 01。整条消息变成 08 96 01。负的 int32 和使用 ZigZag 的 sint32 在编码上有区别，不能只因为两者在 C++ 中都像整数就直接互换。

#### 2.3　新旧版本怎样相处

假设在自定义 Reading 中新增编号 2 的字符串 unit。该字段采用长度分隔的线型，键为 12 十六进制。

若内容是 ms，则长度为 2，随后两个字符的编码是 6D、73。旧程序可以根据线型和长度跳过不认识的字段。

若把已删除的编号 1 用来表示完全不同的新含义，旧程序却可能成功解码出错误业务值。删除字段后保留其编号，必要时也保留旧名称。

对于 TCP 字节流，还需要外层消息边界，不能指望两次写入天然对应两次完整读取。

#### 2.4　逐项对照与预期结果

| 字节序列 | 读者动作 | 结果 |
|---|---|---|
| 08 2A | 读取字段1和单字节整数 | 42 |
| 08 96 01 | 低七位22再加128 | 150 |
| 08 96 | 仍要求后续字节 | 输入截断 |
| 12 02 6D 73 | 读取字段2和两字节文本 | 单位ms |

### 三、动手实践

#### 执行图解

定义消息后用 protoc 生成 C++ 类型，序列化再解析。加入新字段后让旧程序读取，验证原字段不变。删除字段时保留旧编号，禁止复用造成误解码。


```mermaid
flowchart LR
    N0["字段值42"]
    N0 --> N1["编码带编号字节"]
    N1 --> N2["解析新对象"]
    N2 --> N3["检查值"]
```

#### 完整实验

依赖与环境　Protobuf C++ 运行库，示例使用自带 wrappers.pb.h。

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <google/protobuf/wrappers.pb.h>
#include <string>

int main() {
    // 使用随库提供的消息类，分别处理序列化失败和解析失败。
    google::protobuf::Int32Value a, b;
    a.set_value(42);
    std::string wire;

    if (!a.SerializeToString(&wire))
        return 1;

    if (!b.ParseFromString(wire))
        return 2;

    // 预期结果　往返读取 42
    assert(b.value() == 42);
}
```

**预期结果**　往返读取 42。

#### 配套操作

```protobuf
syntax = "proto3";
message Reading {
  int32 value = 1;
  string unit = 2;
  reserved 3;
}
```

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P123 LANGUAGES CXX)
find_package(Protobuf REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE protobuf::libprotobuf)
```

#### 第二实验　逐字节构造字段 1 的正整数编码

只实现字段 1、非负整数和省略零值的特定规则。这个程序用于和前面的真实库结果对照，不能替代通用 Protobuf 编解码器。特别观察从 127 跨到 128 时多出来的字节。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <cassert>
#include <vector>

using Bytes = std::vector<unsigned char>;
Bytes field_one(unsigned value) {
    if (value == 0)
        return {}; // 仅模拟本课的隐式默认值规则。
    Bytes out{0x08};
    while (value >= 128) {
        // 保留低七位，最高位标记后面还有一组。
        out.push_back(static_cast<unsigned char>((value & 0x7fu) | 0x80u));
        value >>= 7;
    }
    out.push_back(static_cast<unsigned char>(value));
    return out;
}
int main() {
    assert(field_one(0).empty());
    assert((field_one(127) == Bytes{8, 127}));
    assert((field_one(128) == Bytes{8, 128, 1}));
    assert((field_one(150) == Bytes{8, 0x96, 1}));
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["字节序列"]
    S --> A0["08 2A"]
    A0 --> B0["42"]
    S --> A1["08 96 01"]
    A1 --> B1["150"]
    S --> A2["08 96"]
    A2 --> B2["输入截断"]
    S --> A3["12 02 6D 73"]
    A3 --> B3["单位ms"]
```

#### 为什么给默认值零时可能看不到 08 00？

对 proto3 隐式存在性的普通数值字段，默认值通常省略。空字节串仍可以表示一条所有字段都取默认值的有效消息。

如果业务要区分“根本没提供”和“明确写零”，需要选用支持存在性判断的设计，再分别验证这两种输入。

### 五、面试自测与追问

#### 面试自测

**修改字段名和修改编号有什么区别？**

> [!answer]- 展开参考回答
> 二进制编码通过字段号和线型定位数据，名字主要作用于源码和文本接口。结合程序说明时，使用随库提供的消息类，分别处理序列化失败和解析失败。

**追问　两端对象内容相同，序列化字节是否永远相同？**

> [!question]- 展开推理
> 兼容性测试优先验证解析后字段含义和需要保留的信息。不要把某个实现的一次输出直接当成所有版本必须逐字节一致的永久规范。对本课这个只有一个非默认字段的窄案例，具体字节非常适合手算；复杂消息还涉及字段排列和未知字段处理。

### 六、实战练习与通关验收

#### 实战练习

自己定义字段 1 为 int32 的消息，增加字段 2 后让旧读者读取，验证字段 1 保持。

> [!tip]- 验收思路与错误定位
> 用分别生成的两个小程序写入和读取消息，避免同名生成类型在同一可执行文件冲突。旧程序应保留字段 1 的值。数字字段默认零和显式存在的差异还要结合 schema 判断。

#### 综合任务

把示例改成依次编码 0、127、128、150。用无符号字节打印十六进制，预测每条消息长度。再截掉 150 的最后一个字节，要求解析失败且上层不消费结果。另建 Reading 的新旧版本验证增加 unit 后旧读者仍能取得 value。

- [ ] 能用自己的例子讲清“第一个字节怎样指明字段”。
- [ ] 能结合实验回答“为什么给默认值零时可能看不到 08 00？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　当前环境未完成主实验的编译运行。第二实验只验证文中列出的独立行为。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


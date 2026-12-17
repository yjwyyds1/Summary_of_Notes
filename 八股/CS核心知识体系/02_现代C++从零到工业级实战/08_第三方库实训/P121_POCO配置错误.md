# P121　POCO配置错误

<!-- roadmap135:begin -->
## P121

[返回 CPP-37 · 缺失、失败与一次完整提交](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-37_现代错误处理异常安全optional与variant.md>)　先完成语言主线，再按本节要求准备外部环境。

**POCO**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 主实验未完成依赖验证 · 第二实验已运行

> [!abstract] 本课定位
> 用 POCO 配置读取器演示缺键、坏值和整组配置的提交规则。
>
> 对照主课的这个问题重新推导一遍。接口返回 bool 再写输出参数有什么不足？
>
> **按 PDF 编号浏览**　[P120 OpenCV像素所有权](<P120_OpenCV像素所有权.md>) ← 本课 → [P122 TensorFlow张量布局](<P122_TensorFlow张量布局.md>)

### 一、端口配置写错后，服务应该沿用旧值还是回到默认值

服务正在端口 9000 上工作。管理员热更新时把 port 写成 90O0，中间是大写字母 O。

若程序发现错误便悄悄回退到默认端口 8080，进程看起来仍活着，原来的客户端却全部连不上。应当先区分三种输入：用户没有配置、用户提供了无法解析的配置、用户提供了合法但当前环境无法应用的配置。

> [!summary] 核心结论
> 缺键与键存在但格式错误应分开处理。默认值可处理前者，静默忽略后者会掩盖配置错误。解析整数后还要验证应用层范围，再把完整配置发布给其他线程。

### 二、核心原理分步推演

#### 2.1　键不存在与键的值为空

MapConfiguration 是一个便于控制输入的内存配置源。第一次 getInt 提供默认值 8080，只有在对应键缺失时才允许使用该默认值。设置空串后键已经存在，要按配置接口的转换规则处理。

若希望空串代表删除配置，应在产品协议中明确这一约定，并在转换之前处理。把所有异常都捕获后返回 8080 会把拼写错误、范围问题和缺键混在一起。

#### 2.2　从字符串到可用的端口

把值 9000 读出来得到一个 int，仍然没有确认它符合服务策略。

若固定监听端口要求 1 到 65535，应在较宽类型中检查上下界，再转换到无符号十六位字段。否则 65536 可能在收窄后变成零，负一也可能变成很大的正数。端口零在某些接口中有特殊用途，是否允许应由需求决定。

即使数字合法，也可能因端口占用等原因无法真正应用。

#### 2.3　一次热更新应如何提交

先读取全部键到局部候选对象，记录读取时的配置版本。完成单字段转换后再检查跨字段关系，例如最小线程数不超过最大值。涉及外部资源时，还要判断新资源能否先成功准备。

最后在受控位置一次替换整份只读配置。

若改完 port 后才发现第二项错误，逐字段更新会把旧配置和新配置拼成未验证过的组合。示例只覆盖读取与错误识别，实际热更新还要处理同步及外部资源失败。

#### 2.4　逐项对照与预期结果

| 输入情形 | 读取或校验阶段 | 本文建议的可观察行为 |
|---|---|---|
| 缺少 port | 采用约定默认值 | 得到8080 |
| 字符串9000 | 解析及范围通过 | 候选为9000 |
| 字符串bad | 转换失败 | 拒绝本次更新 |
| 整数65536 | 业务范围失败 | 保留旧快照 |
| 合法值但资源初始化失败 | 应用阶段 | 报告原因并保留可用服务 |

### 三、动手实践

#### 执行图解

用 Poco::Util::MapConfiguration 保存端口字符串并读取整数。分别测试缺少键、非法文本和合法值，区分使用默认值与解析失败。


```mermaid
flowchart TD
    N0["缺键"]
    N0 --> N1["回退8080"]
    N1 --> N2["设置9000"]
    N2 --> N3["解析整数"]
    N3 --> N4["非法文本报错"]
```

#### 完整实验

依赖与环境　Poco Util 与 Foundation。

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <Poco/AutoPtr.h>
#include <Poco/Exception.h>
#include <Poco/Util/MapConfiguration.h>
#include <cassert>

int main() {
    // 缺键路径和坏值路径分别测试，一旦格式非法就不应静默接受默认端口。
    Poco::AutoPtr<Poco::Util::MapConfiguration> cfg = new Poco::Util::MapConfiguration;

    // 预期结果　默认端口 8080，覆盖后 9000，非法文本被识别
    assert(cfg->getInt("port", 8080) == 8080);
    cfg->setString("port", "9000");

    assert(cfg->getInt("port") == 9000);
    cfg->setString("port", "bad");

    bool failed = false;
    try {
        (void)cfg->getInt("port");
    } catch (const Poco::Exception &) {
        failed = true;
    }
    assert(failed);
}
```

**预期结果**　默认端口 8080，覆盖后 9000，非法文本被识别。

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P121 LANGUAGES CXX)
find_package(Poco COMPONENTS Util Foundation REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE Poco::Util Poco::Foundation)
```

#### 第二实验　用一次失败更新检查整组提交

本例跳过外部读取，直接从已经解析好的整数开始。分别模拟一个单字段合法但组合非法的候选，以及一个全部检查通过的候选。这里限定单线程，仅保证校验失败时旧值不被部分改写。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <cassert>

struct Settings {
    int port, low, high;
};
bool replace(Settings &live, const Settings &next) {
    if (next.port < 1 || next.port > 65535)
        return false;
    if (next.low < 1 || next.high < next.low)
        return false;
    live = next; // 三个普通整数的赋值不抛出异常。
    return true;
}
int main() {
    Settings live{9000, 2, 8};
    bool ok = replace(live, {9100, 9, 4});
    assert(!ok && live.port == 9000 && live.low == 2 && live.high == 8);
    ok = replace(live, {9100, 4, 9});
    assert(ok && live.port == 9100 && live.low == 4 && live.high == 9);
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["输入情形"]
    S --> A0["缺少 port"]
    A0 --> B0["得到8080"]
    S --> A1["字符串9000"]
    A1 --> B1["候选为9000"]
    S --> A2["字符串bad"]
    A2 --> B2["拒绝本次更新"]
    S --> A3["整数65536"]
    A3 --> B3["保留旧快照"]
    S --> A4["合法值但资源初始化失败"]
    A4 --> B4["报告原因并保留可用服务"]
```

#### 为什么先 hasProperty 再 getInt 也可能有问题？

如果读取源允许并发修改，检查与转换之间可能已换成另一份配置。对同一份稳定快照执行所有检查，或者由上层在受保护的阶段完成读取。不要把多次独立的安全调用误解为整个更新具有原子性。

### 五、面试自测与追问

#### 面试自测

**为什么提供默认值仍要捕获配置异常？**

> [!answer]- 展开参考回答
> 缺键与键存在但格式错误应分开处理。结合程序说明时，缺键路径和坏值路径分别测试，一旦格式非法就不应静默接受默认端口。

**追问　配置日志该记录什么？**

> [!question]- 展开推理
> 记录配置版本、键名、失败阶段和生效版本。对于普通端口，可用受控示例展示格式错误；对口令或令牌等字段避免原值进入日志。对外只需明确“本次更新被拒绝，仍使用哪个版本”，避免运维人员误把候选值当成生效值。

### 六、实战练习与通关验收

#### 实战练习

加入 65536 和负端口，要求即使解析成功也拒绝生效。

> [!tip]- 验收思路与错误定位
> 把读取流程拆成读取字符串、转换整数、验证应用范围、提交四步。若端口策略只允许 1 到 65535，则 0 和 65536 都应被明确拒绝，且旧配置继续生效。

#### 综合任务

增加 minThreads 和 maxThreads。旧配置为端口 9000、线程范围 2 到 8。提交端口 9100、线程范围 9 到 4，要求三项全部保持旧值。再次提交 9100、4 到 9，确认读者只能看见两套完整配置之一。

- [ ] 能用自己的例子讲清“键不存在与键的值为空”。
- [ ] 能结合实验回答“为什么先 hasProperty 再 getInt 也可能有问题？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　当前环境未完成主实验的编译运行。第二实验只验证文中列出的独立行为。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


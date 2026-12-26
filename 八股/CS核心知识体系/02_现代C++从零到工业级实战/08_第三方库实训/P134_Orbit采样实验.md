## P134

> [!abstract] 定位：第三方库扩展（用到再看）
> **主题**：采样与插桩剖析、`perf` 火焰图读法、帧指针与调试符号、基准防优化消除与阿姆达尔定律
> **核心应用场景**：面向 C++ 服务、游戏与实时系统的低开销 CPU 性能定位，避开“靠直觉猜热点”和“假基准”
> **返回主课**：[CPP-39 chrono 双时钟体系与 std::filesystem](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-39_chrono双时钟体系与std_filesystem.md>)
> **前后导航**：[P133 Catch2测试隔离](<P133_Catch2测试隔离.md>) ← 本篇 → [P135 LibTorch维度归约](<P135_LibTorch维度归约.md>)

### 一、核心心智与底层机制

#### 1.1 Sampling 采样剖析 vs Instrumentation 插桩剖析

性能剖析主要有两条路线，选错工具会让耗时数据彻底失真：

| 对比维度 | 采样剖析（Sampling） | 插桩剖析（Instrumentation） |
|---|---|---|
| 采集方式 | 定时中断抓线程 PC 与调用栈 | 在每个函数入口出口插入计时 |
| 运行开销 | 很低（通常 1% 到 5%） | 高（高频小函数会严重膨胀） |
| 统计含义 | 时间占比的统计近似 | 精确调用次数与每次耗时 |
| 常见盲区 | 极短运行期容易漏采 | 严重扭曲内联与小函数比例 |
| 典型工具 | `perf` Orbit Instruments | 手写作用域计时 gprof 埋点 |

#### 1.2 先分清分母：墙钟时间、CPU 时间、等待时间

- **墙钟时间（Wall Time）**：用户实际等了多久。
- **CPU 时间（CPU Time）**：线程真正站在核心上跑指令的时间。多核并行时，两个线程在 1 秒墙钟里各耗 0.8 秒 CPU（合计 1.6 秒）完全正常。
- **等待时间**：锁阻塞、磁盘或网络 I/O、操作系统排队。如果一个请求慢在等待磁盘，CPU 采样报告再怎么看也找不到大头。

```mermaid
flowchart TD
    A["发布等级编译：-O2 -g -fno-omit-frame-pointer"] --> B["固定输入与环境，先执行预热消除冷启动"]
    B --> C["多次运行可校验负载，收集样本"]
    C --> D["读火焰图：区分自身时间 与 含子调用时间"]
    D --> E["实施单一针对性优化"]
    E --> F{"校验和与基线完全一致?"}
    F -->|"否"| G["回滚检查是否破坏正确性"]
    F -->|"是"| H["关闭采样器，比较未插桩中位数耗时"]
```

### 二、高频工具、编译选项与火焰图逐个拆解

#### 2.1 剖析编译选项（缺一不可）

Linux GCC Clang 下剖析推荐组合 `-O2 -g -fno-omit-frame-pointer`（CMake 对应 `-DCMAKE_BUILD_TYPE=RelWithDebInfo` 并附加帧指针选项）：

- **`-O2`**：开启常规发布优化。在 `-O0` Debug 下剖析完全没意义，因为热点全被未内联的迭代器包装和边界检查掩盖。
- **`-g`**：保留 DWARF 调试符号，让采样器能把十六进制地址翻译成可读的函数名、源码文件名与行号。
- **`-fno-omit-frame-pointer`**：保留栈帧指针（x86-64 上通常是 `rbp`）。开启 `-O2` 默认常会省略帧指针，导致 `perf` 与 Orbit 回溯调用栈时断掉，只看到顶层零碎地址。

#### 2.2 Linux `perf` 高频命令逐项拆解（Linux POSIX 环境，非 Windows 命令）

以下三步是 Linux 下采集与查看 CPU 火焰图最常用的基础流程：

```bash
# 1. 采样录制：
#    -F 99      每秒采样 99 次（选质数奇数可避免与系统 100Hz 定时任务同步共振）
#    -g         同时抓取调用栈（依赖 -fno-omit-frame-pointer 或 --call-graph dwarf）
#    --         分隔符，后面是要被运行和剖析的目标程序及它的参数
perf record -F 99 -g -- ./bench_app

# 2. 文本报告：
#    --stdio    不启动交互界面，直接把结果打印到终端
#    --no-inline 可按需关闭内联展开；默认会显示 Self（自身）与 Children（含子调用）
perf report --stdio

# 3. 导出原始栈：供 FlameGraph 等工具转成 SVG 火焰图
perf script > out.perf
```

说明：Orbit 是 Google 开源的跨平台 C++ 图形化性能分析器，适合连接到 Linux 目标机实时看线程时间线、调度切换与 CPU 采样火焰图；在 Windows 本地开发时则常用 Visual Studio Profiler 或 ETW，核心采样与火焰图读法完全相通。

#### 2.3 火焰图怎么读（30 秒速通）

- **纵轴（Y 轴）**：调用栈深度。最底行是入口（如 `main` 或线程入口），越往上越接近当前正在执行的函数。
- **横轴（X 轴）**：**不是时间顺序**，而是按字母合并后的样本宽度比例。方框越宽，说明该函数及其子调用在采样里出现得越多。
- **平顶（Plateau）**：顶层露出来宽宽一截、上面没有盖着其他子函数的地方，才是真正消耗自身 CPU 时间（Self Time）的瓶颈点。
- **切忌上下相加**：父框宽度已经包含了上面全部子框的宽度（Inclusive Time），不能把父子百分比直接相加。

#### 2.4 防止基准失真的两大技巧

- **防止死代码消除（Dead Code Elimination）**：发布优化下，如果一段计算的结果既没输出、也没影响外部可观察状态，编译器有权把整段循环直接删成 `0ns`。常见解法是把结果累加后打印出来（做校验和）、写入 `volatile` 接收变量（sink），或用 GCC Clang 内联汇编屏障 `do_not_optimize`。
- **热身（Warm-up）与多轮中位数**：第一轮往往掺杂指令缓存未命中、缺页加载与 CPU 升频，必须先跑预热轮再开始计时；对比优化前后时不要只看单次，应取 5 到 9 轮的**中位数**抵抗系统抖动。

### 三、完整可抄用的实战代码模板（带详细中文注释）

#### 3.1 CMake 发布剖析配置与防优化屏障写法

```cmake
cmake_minimum_required(VERSION 3.16)
project(profile_demo LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_executable(bench_app bench.cpp)

# 在 GCC 与 Clang 下统一保留：发布优化 + 调试符号 + 帧指针
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(bench_app PRIVATE -O2 -g -fno-omit-frame-pointer)
endif()
```

```cpp
// 轻量级防优化消除辅助函数（类似 Google Benchmark 的 DoNotOptimize 思路）。
// 注意：它只阻止编译器把计算结果优化掉，本身几乎不引入运行时开销。
template <typename T>
inline void do_not_optimize(const T& value) {
#if defined(__GNUC__) || defined(__clang__)
    // 空内联汇编 + "r,m" 输入约束 + "memory" 内存破坏声明：
    // 告诉编译器 value 在此处被外部未知逻辑读取，不得删除生成它的计算。
    asm volatile("" : : "r,m"(value) : "memory");
#else
    // 跨平台兜底（如 MSVC）：通过 volatile 指针读取一次产生可观察副作用。
    volatile const T* sink = &value;
    (void)sink;
#endif
}
```

#### 3.2 纯标准 `C++17` 可运行对比与阿姆达尔定律验证

下面代码可直接编译运行（推荐加 `-O2`），演示预热、`steady_clock` 多轮取中位数、防止死代码消除、以及阿姆达尔定律的加速比折算。

```cpp
#include <algorithm> // std::sort：计算多轮耗时的中位数
#include <cassert>   // assert
#include <chrono>    // std::chrono::steady_clock 单调时钟（不受系统校时影响）
#include <cmath>     // std::abs
#include <cstdint>   // std::uint32_t：无符号 32 位回绕在标准中有明确定义
#include <iostream>  // std::cout
#include <vector>    // std::vector

// 基准负载：线性同余迭代，每次输出喂给下一次输入，构造稳定的 CPU 热点。
std::uint32_t mix_heavy(std::uint32_t x, int iters) {
    for (int i = 0; i < iters; ++i) {
        x = x * 1664525u + 1013904223u;
    }
    return x;
}

// 通用基准计时器：先预热，再跑 rounds 轮，返回耗时中位数（毫秒）并把校验和写回 out_checksum。
template <typename Fn>
double measure_median_ms(int warmup, int rounds, Fn&& work, std::uint32_t& out_checksum) {
    std::uint32_t acc = 7;

    // 1. 预热轮：让指令缓存、分支预测与 CPU 频率进入稳定状态。
    for (int i = 0; i < warmup; ++i) {
        acc = work(acc);
    }

    // 2. 正式多轮测量。
    std::vector<double> samples_ms;
    samples_ms.reserve(rounds);
    for (int r = 0; r < rounds; ++r) {
        const auto t0 = std::chrono::steady_clock::now();
        acc = work(acc);
        const auto t1 = std::chrono::steady_clock::now();
        const double ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
        samples_ms.push_back(ms);
    }

    // 3. 写入 volatile sink，确保编译器无法把整段循环视为死代码消除。
    volatile std::uint32_t sink = acc;
    out_checksum = sink;

    std::sort(samples_ms.begin(), samples_ms.end());
    return samples_ms[samples_ms.size() / 2]; // 返回中位数以抵抗偶发抖动
}

// 阿姆达尔定律计算器：
// total   ：端到端总耗时
// active  ：所剖析阶段（如 CPU 运行态）在 total 中占的时间
// share   ：目标热点在 active 阶段里的采样占比（0 到 1）
// speedup ：把该热点局部提速的倍数
double predict_total(double total, double active, double share, double speedup) {
    const double affected = active * share;
    return (total - affected) + (affected / speedup);
}

int main() {
    std::uint32_t chk_base = 0;
    std::uint32_t chk_half = 0;

    // 运行 2 轮预热 + 7 轮正式采样，比较不同迭代量的中位数耗时。
    const double base_ms = measure_median_ms(
        2, 7, [](std::uint32_t x) { return mix_heavy(x, 2000000); }, chk_base);
    const double half_ms = measure_median_ms(
        2, 7, [](std::uint32_t x) { return mix_heavy(x, 1000000); }, chk_half);

    // 打印校验和与耗时，让结果对外可观察。
    std::cout << "base: checksum=" << chk_base << " median_ms=" << base_ms << '\n';
    std::cout << "half: checksum=" << chk_half << " median_ms=" << half_ms << '\n';

    // 情形 1：100ms 全是 CPU，热点占 60%，提速 2 倍 -> 新耗时 70ms（整体快 1.43x）。
    const double all_cpu = predict_total(100.0, 100.0, 0.6, 2.0);
    // 情形 2：100ms 中只有 50ms 是 CPU（另一半在 I/O 或锁等待），热点仅占 30ms -> 新耗时 85ms（仅快 1.18x）。
    const double half_cpu = predict_total(100.0, 50.0, 0.6, 2.0);

    assert(std::abs(all_cpu - 70.0) < 1e-8);
    assert(std::abs(half_cpu - 85.0) < 1e-8);
    assert(100.0 / all_cpu > 100.0 / half_cpu);

    std::cout << "Amdahl all_cpu=" << all_cpu << "ms half_cpu=" << half_cpu << "ms\n";
}
```

### 四、生产最常踩的 3 个坑（错对同框）

#### 坑 1：在 `-O0` 下剖析，或忘了 `-fno-omit-frame-pointer`

```bash
# 错误：Debug 无优化会测出一堆假的抽象开销；无帧指针则火焰图栈断成碎块。
g++ -O0 bench.cpp -o bench_bad

# 正确：开启发布优化、保留调试符号与帧指针。
g++ -std=c++17 -O2 -g -fno-omit-frame-pointer bench.cpp -o bench_good
```

#### 坑 2：微基准结果完全没被使用，编译器直接删掉循环

```cpp
// 错误：sum 从未被读取或输出，-O2 下整段循环会变成 0ns。
void bench_bad() {
    auto t0 = std::chrono::steady_clock::now();
    std::uint32_t sum = 0;
    for (int i = 0; i < 1000000; ++i) sum += i;
    auto t1 = std::chrono::steady_clock::now();
}

// 正确：把结果写进 volatile sink 或打印校验和，并做预热取中位数。
void bench_good() {
    auto t0 = std::chrono::steady_clock::now();
    std::uint32_t sum = 0;
    for (int i = 0; i < 1000000; ++i) sum += i;
    volatile std::uint32_t sink = sum;
    (void)sink;
    auto t1 = std::chrono::steady_clock::now();
}
```

#### 坑 3：把采样占比当成调用次数，或把 `system_clock` 用于耗时测量

```cpp
// 错误：system_clock 会受 NTP 校时影响跳变，耗时甚至可能算出负数。
auto start = std::chrono::system_clock::now();

// 正确：区间计时一律用单调时钟 steady_clock，采样占比只代表时间权重。
auto start_ok = std::chrono::steady_clock::now();
```

### 五、记忆锚点与高频问答

#### 记忆锚点

- **采样看耗时权重，插桩看精确次数**；优化先看瓶颈在 CPU 还是在等待。
- **剖析三件套**：`-O2 -g -fno-omit-frame-pointer`。
- **火焰图纵轴是调用栈，横轴是样本宽（非时间轴）**；平顶才是自身热点。
- **防死代码消除 + 预热 + 多轮中位数 + `steady_clock` + 校验和一致**。

#### 高频问答（先自己想，再展开核对）

**1. 采样剖析（Sampling）和插桩剖析（Instrumentation）核心区别是什么？**

> [!answer]- 展开参考答案
> 采样剖析按固定频率抓线程指令位置和调用栈，开销低，反映的是执行耗时占比；插桩剖析在函数入口出口埋点计时，能拿到精确调用次数，但对高频小函数会引入严重开销并扭曲内联行为。排查线上或大程序热点先用采样，局部精确计数再用插桩。

**2. 火焰图里横轴宽度、纵轴深度、顶层平顶分别代表什么？**

> [!answer]- 展开参考答案
> 纵轴是调用栈深度（下方为调用者，上方为被调用者）；横轴不是时间流逝顺序，而是按字母合并后的样本占比宽度；顶层没有被其他子函数盖住的宽平顶（plateau），才是真正耗费自身 CPU 时间的热点函数。

**3. 为什么性能剖析编译常同时加 `-O2 -g -fno-omit-frame-pointer`？**

> [!answer]- 展开参考答案
> `-O2` 保证测的是接近线上的发布性能；`-g` 保留调试符号以便把地址还原为函数名和源码行；`-fno-omit-frame-pointer` 防止优化器省掉帧指针导致采样器低开销回溯调用栈时断链。

**4. 怎样防止编译器在微基准测试中把核心循环当成死代码消除？**

> [!answer]- 展开参考答案
> 让循环输出产生外部可观察的副作用，例如把结果累加后打印校验和、写入 `volatile` 接收变量（sink），或使用 GCC Clang 的 `do_not_optimize` 内联汇编屏障，使编译器无法断定计算结果无用。

**5. 墙钟 1 秒里两个线程各耗 0.8 秒 CPU 合理吗？60% 热点提速 2 倍整体一定快 1.43 倍吗？**

> [!answer]- 展开参考答案
> 合理，多核可并行，CPU 时间之和允许大于墙钟时间。但 1.43 倍只在 100% 都是 CPU 计算时成立；如果 CPU 只占总请求耗时的一半（另一半在等待锁或 I/O），热点实际只占总时间的 30%，提速 2 倍后整体耗时只从 100 降到 85（仅快 1.18 倍）。

**6. 开启 `-O2` 后，原本的热点函数名在采样报告里“消失”了，怎么查？**

> [!question]- 展开推理
> 先别认定优化把开销清零了。优化器很可能把小函数内联进了调用方，让它的采样时间归到了父函数头上。应先检查总耗时与校验和是否真的变好，再结合 `-g` 调试符号看源码行号和内联栈归因。

#### 自测记录（0–3 分）

| 题号 | 主题 | 分值（0 没头绪 1 模糊 2 基本答出 3 透彻） |
|---|---|---|
| Q1 | 采样 vs 插桩 | `0 1 2 3` |
| Q2 | 火焰图三个视觉元素 | `0 1 2 3` |
| Q3 | 剖析三大编译选项 | `0 1 2 3` |
| Q4 | 防死代码消除技巧 | `0 1 2 3` |
| Q5 | 阿姆达尔定律与分母 | `0 1 2 3` |
| Q6 | `-O2` 内联导致函数消失 | `0 1 2 3` |

---
id: CSAPP-06
title: Cache Line、组相联映射与内存局部性优化
aliases:
  - CSAPP-06
  - CPU缓存与CacheLine
  - 局部性与伪共享
module: 04_深入理解计算机系统/01_核心原理篇
source_books:
  - "《深入理解计算机系统》(CS:APP 3rd Ed.) 第6章 §6.2-§6.6"
  - "Ulrich Drepper: What Every Programmer Should Know About Memory"
prerequisites:
  - "[[CSAPP-05_CPU五级流水线分支预测与SIMD]]"
status: todo
estimated_minutes: 55
tags:
  - csapp
  - cache
  - locality
  - false-sharing
  - memory-hierarchy
---

# CSAPP-06：Cache Line、组相联映射与内存局部性优化

> [!abstract] 🧭 本课定位
> 学完本课，你能手算任何缓存的地址切分位数，解释按行遍历为何快 10 倍、2 的幂数组为何会抖动，并用 `alignas(64)` 消灭多核伪共享。
> - **上一课**：[[CSAPP-05_CPU五级流水线分支预测与SIMD]] ｜ **下一课**：[[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]]
> - **跨学科联动**：[[LAB-04_Cache_Lab手写LRU与矩阵分块]] · [[CPP-08_std_array定长数组与C数组退化陷阱]] · [[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

现代 CPU 算一次加法只需 **0.3 ns**，但从主存（DRAM）取一次数据却要等 **80 ns**——差距高达 250 倍，这就是计算机体系结构最核心的“存储墙（Memory Wall）”痛点。

如果每次读变量都要跑去主存干等 80 ns，再快的多核流水线也只能 99% 的时间发呆。硬件用三层设计化解了这堵墙：

- **多级 Cache 金字塔**：在 CPU 与主存之间安插容量递增、速度递减的 SRAM 缓存：`寄存器(0.3ns) -> L1(1ns) -> L2(4ns) -> L3(15ns) -> DRAM(80ns)`，把常用热数据留在 1 ns 的灶台边。
- **Cache Line（64 字节）整行搬运**：主存每次不是按 1 字节搬货，而是整箱搬运连续 **64 字节**（能装 16 个 `int`）。顺序遍历吃满整箱（空间局部性），按列跳步则每拿 1 个 `int` 浪费 60 字节。
- **多核 MESI 协议与伪共享**：Cache Line 同时也是多核一致性同步的最小粒度；若两个核分别高频修改紧挨在**同一条 64B 缓存行**里的不同变量，硬件会不断相互作废整行，造成 5–10 倍性能暴跌。
- **明确边界**：海量随机指针跳表（如大图随机游走）或超大块一次性清零（如初始化几 GB 内存）无法受益于缓存；后者甚至应改用绕过 Cache 的非临时写指令（如 `_mm256_stream_si256`）避免冲刷热数据。

> [!summary] ⚡ 核心结论
> 1. **Cache 靠局部性对抗存储墙**：时间局部性（刚用过马上再用）与空间局部性（刚用过 `a[i]`，马上用 `a[i+1]`）决定了缓存命中率。
> 2. **Cache Line 是 64 字节搬运与同步粒度**：多线程独立高频写的变量必须用 `alignas(64)` 隔离到不同缓存行。
> 3. **地址切分 `[Tag | Set Index | Block Offset]`**：刻意用**中间位**做组索引（Set Index），让连续内存平铺分散到所有组，避免挤爆同一组。
> 4. **组相联 + 写回 + 写分配**：现代 L1/L2/L3 采用组相联兼顾低冲突与低功耗，写操作采用写回（Write-Back）标记 Dirty 位延迟刷盘。

---

## 二、核心原理分步讲透

### 2.1 组相联缓存查表与写回完整流程

```mermaid
flowchart TD
    A["CPU 发出内存地址 Addr (64-bit)"] --> B["拆分为 Tag / Set Index / Block Offset"]
    B --> C["用 Set Index 定位到目标组 Set_i"]
    C --> D["并行比对该组内 E 路的 Valid 与 Tag"]
    D --> E{"存在 Valid==1 且 Tag 匹配?"}
    E -- "是 (Cache Hit)" --> F["按 Offset 取出目标字节 并更新 LRU (~4周期)"]
    E -- "否 (Cache Miss)" --> G["向下级缓存或主存请求整条 64B Cache Line"]
    G --> H["按替换策略 (Pseudo-LRU) 选中牺牲行"]
    H --> I{"牺牲行是否 Dirty?"}
    I -- "是" --> J["先将 64B 脏行写回下级缓存"]
    I -- "否" --> K["写入新 64B 数据并置 Valid=1"]
    J --> K
```

1. **查表三步走**：CPU 拿到一个 64 位地址后，先抽出中间的 `Set Index` 锁定唯一一个组（Set）；随后硬件用 $E$ 个比较器**同时**比对该组内所有路（Way）的 `Valid == 1` 和 `Tag` 是否一致。
2. **命中（Hit）与未命中（Miss）**：命中则按 `Offset` 从 64B 行里截取目标字节直返 CPU；未命中则向下级请求整条 64B 行，并按 Pseudo-LRU 挑出一条最久未用的“牺牲行”腾位置。
3. **写回策略（Write-Back）**：修改缓存行时并不立刻穿透写主存，而是只在本地缓存行打上 `Dirty = 1` 标记；直到将来该行被替换踢出时，才整行 64B 写回下级，大幅节省总线带宽。

### 2.2 地址三段切分与手算推演

以典型现代 CPU 的 **32 KB、8 路组相联、64 字节行** L1 Data Cache 为例，三段位数手算如下：

1. **Block Offset（块内偏移）**：每行 $B = 64$ 字节，需要 $b = \log_2(64) = \mathbf{6}$ 位寻址行内每个字节。
2. **Set Index（组索引）**：总行数 $= 32768 / 64 = 512$ 行；每组有 $E = 8$ 路，所以共有组数 $S = 512 / 8 = 64$ 组，需要 $s = \log_2(64) = \mathbf{6}$ 位定位到具体哪一组。
3. **Tag（标记位）**：剩下的高位 $64 - 6 - 6 = \mathbf{52}$ 位作为 `Tag`，用于区分映射到同一组的不同主存地址。

```mermaid
flowchart TD
    subgraph Addr["64-bit 物理/虚拟地址切分 (32KB L1D, 8 路组相联, 64B 行)"]
        direction TB
        T["Bit 63..12: Tag 标记位 (52 bits)"] --> S["Bit 11..6: Set Index 组索引 (6 bits -> 定位 0..63 组)"]
        S --> O["Bit 5..0: Block Offset 块内偏移 (6 bits -> 定位 0..63 字节)"]
    end
    S --> SET["目标组 Set_i: 并行比对 Way 0 .. Way 7 共 8 路的 (Valid, Dirty, Tag, 64B Data)"]
```

- **动手算一笔**：访问地址 `0x00001084` 时，低 6 位 `0x04` $\Rightarrow$ `Offset = 4`；右移 6 位取中 6 位 `(0x1084 >> 6) & 0x3F = 2` $\Rightarrow$ `Set Index = 2`；再右移 6 位得 `Tag = 1`。硬件只需比对第 2 组内 8 路的 Tag 是否等于 1。
- **为什么用中间位做 `Set Index` 而不是最高位？** 若用最高位，一段连续数组所有元素的高位完全相同，会全部挤进同一个 Set 引发剧烈冲突；用中间位时，连续的 64 字节块恰好依次落入 Set 0、1、2……63，像发牌一样均匀铺满整个缓存。

| 映射方式 | 组数 $S$ 与路数 $E$ | 优点 | 缺点 | 典型应用 |
| :--- | :--- | :--- | :--- | :--- |
| **直接映射** | $E = 1$, $S = C/B$ | 只需 1 个比较器，延迟最低 | 极易发生冲突抖动 | 极简嵌入式 MCU |
| **组相联** | $E = 4 \sim 16$ | **冲突率极低 + 功耗可控** | 需 $E$ 路并行 Tag 比较 | **现代 CPU L1/L2/L3** |
| **全相联** | $S = 1$, $E = C/B$ | 零冲突未命中 | 比较器功耗爆炸 | **CPU TLB（64–128 项）** |

### 2.3 3C 未命中与“2 的幂数组冲突抖动”数学原理

缓存未命中按成因分为 **3C**：

- **Compulsory Miss（冷启动未命中）**：第一次访问某块数据，缓存里根本没有，无法避免。
- **Capacity Miss（容量未命中）**：活跃工作集超过缓存总容量（如扫 16 MB 数组远超 32 KB L1），可通过**矩阵分块（Loop Tiling）**把小方块锁在 L1 内复用吃干榨净。
- **Conflict Miss（冲突未命中）**：缓存总容量还很空，但多个地址恰好算出了**相同的 `Set Index`**，把某一个组的 8 个位置挤爆！

**经典案例**：为什么按列遍历 `2048 x 2048` 的 `int` 矩阵会慢十几倍？

- 每行占 $2048 \times 4 = 8192$ 字节，而上面 32 KB 8 路 L1 的“一组周期”恰好是 $64\text{ 组} \times 64\text{ B} = 4096$ 字节。
- $8192$ 是 $4096$ 的整倍数！这意味着第 0 行的第 0 列、第 1 行的第 0 列、第 2 行的第 0 列……**所有行的第 0 列全部精准撞进同一个 `Set 0`**。
- 8 路组相联最多只放得下 8 个冲突块，第 9 行刚来就把第 0 行踢出去，导致 **L1 命中率跌至 0%**。只要把列宽改成非 2 的幂（如 `2049`），每行偏移多出 4 字节，所有列就会被错开分散到不同组。

### 2.4 多核 MESI 协议与伪共享（False Sharing）

```mermaid
flowchart TD
    subgraph CL["同一条 64B Cache Line (伪共享现场)"]
        direction TB
        CA["0x00..0x07: counter_A (8B)"] --- CB["0x08..0x0F: counter_B (8B)"] --- PAD["0x10..0x3F: 剩余 48B"]
    end
    C0["Core 0 高频写 counter_A"] <-->|"MESI RFO 广播使对方整行 Invalid (乒乓风暴, 慢 5~10x)"| C1["Core 1 高频写 counter_B"]
    C0 --> CA
    C1 --> CB
```

多核 CPU 中每个核心都有自己的私有 L1/L2，硬件通过 **MESI 一致性协议**（Modified 独占修改、Exclusive 独占干净、Shared 多核只读共享、Invalid 已作废）保证所有核心看到一致的内存视图。

当 Core 0 要修改 `counter_A` 时，硬件必须在片上互连总线广播 **RFO（Read-For-Ownership）** 请求，把 Core 1 缓存里包含 `counter_A` 的**整条 64B 缓存行**置为 `Invalid`；紧接着 Core 1 修改毫无关系的 `counter_B` 时，发现整行已失效，被迫停等总线把最新 64B 拉回来并反过来作废 Core 0。两个核心全程在互相踢对方缓存，用 `alignas(64)` 各自独占 64B 行即可彻底消灭这场乒乓风暴。

### 2.5 先测再优化：微基准计时、吞吐与尾延迟直觉（C++17 过渡）

在动手调优 Cache 参数之前，先用最小例子把“**按行 vs 按列访问**”和“**怎么正确测量耗时**”拆开看。把两行两列的表摊成一维数组 `a = {1, 2, 3, 4}`（下标 `r * 2 + c`，校验和为 `10`）：

- **按行走**：下标依次为 `0、1、2、3`，累加过程 `1 → 3 → 6 → 10`。
- **按列走**：下标依次为 `0、2、1、3`，累加过程 `1 → 4 → 6 → 10`。

小表整张都能塞进缓存，**只能用来核对顺序，不能用来猜速度**。真正测量时必须守住三条规则：

1. **先校验后比速度**：两种遍历必须先输出完全相同的 `checksum`，否则只是在比较两个不同或错误的工作。
2. **用 `std::chrono::steady_clock` 隔离无关开销**：分配、初始化、暖身、`require` 校验、排序和打印全部放在计时区间外；`high_resolution_clock` 不保证单调不倒退。
3. **吞吐与延迟不可互换**：本节示例的 `elements_per_second` 是全部采样批次的总元素数除以总用时所得的每秒元素数，`batch_p50_ns` `batch_p99_ns` 是 20 轮批次耗时的**最近秩分位数**，不能直接外推为线上服务 QPS 或请求 SLA。

**四次假想计时手推 `report`**：假设同一种遍历 4 批耗时分别为 `5、2、10、3` ms（每批 4 格，共 16 格，总耗时 20 ms = 0.020 s）：

- 吞吐量 = `16 / 0.020 = 800` 格 秒（源码以纳秒计，因此乘 `1e9` 换算）。
- 排序后为 `2、3、5、10` ms，按最近秩排名 `ceil(p * N)`（排名从 1 开始，数组下标为 `rank - 1`）：`p50` 取 `ceil(0.50 * 4) = 2` → 第 2 项 `3` ms（`sorted[1]`）。

**预测**：上述 4 批耗时 `{2, 3, 5, 10}` ms 中，`p99` 是 `5`、`9.9` 还是 `10` ms？

> [!question]- 展开核对排名
> 选 **`10` ms**。`5` 只覆盖 3/4；`9.9` 是拿最大值乘比例，定义错误。最近秩应用样本数乘比例：`ceil(4 × 0.99) = 4`，向上取整后取第 4 项（`sorted[3]`）。若换作 20 批，`p50` 为第 10 项，`p99` 为第 20 项（即该小样本的最大值）。

**最低通关**：能写出 `2×2` 数组按行 按列两条下标序列，并解释 20 批采样中最近秩为何取第 10 和第 20 项。缓存硬件细节与线上排队尾延迟可随后再展开。

> [!note]- 🔎 进阶拓展：VIPT（虚索引、物标记）如何与 TLB 并行查找
> - **串行查表的慢点**：如果 L1 必须等 MMU/TLB 把虚拟地址翻译成物理地址后才开始查 Cache，每次 L1 访存都要平白多等一个 TLB 周期。
> - **VIPT（Virtually Indexed, Physically Tagged）黑科技**：4 KB 内存页的页内偏移（低 12 位）在虚拟地址与物理地址之间完全相同、无需翻译！只要 L1 缓存满足 `Set Index 位数 + Offset 位数 <= 12`（如 32 KB 8 路恰好 `6 + 6 = 12` 位），L1 就能直接拿**虚拟地址低 12 位**查 `Set Index`，**与 TLB 查物理页框号完全并行**，双方结果出来后直接比对物理 `Tag`，零等待且彻底杜绝虚地址别名问题。

---

## 本章用到的头文件、系统调用与命令参数拆解

> 基础接口与命令参数可参阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `std::stoull(str)`（`<string>`）

将命令行字符串解析为 `unsigned long long`；非法字符抛 `std::invalid_argument`，越界抛 `std::out_of_range`（C++11，跨平台）。严格工程代码可用 `<charconv>` 的 `std::from_chars`（C++17，无异常零分配）。

### `std::atomic<uint64_t>::fetch_add`（`<atomic>`）

原子自增并返回**自增前**的旧值（C++11，跨平台）。本章传 `std::memory_order_relaxed`，只保证原子性而不加额外内存栅栏，以便纯测 MESI 缓存行 RFO 争抢。

### `std::thread` 与 `alignas(64)`

- `std::thread`（`<thread>`，C++11）：析构前必须 `join()` 或 `detach()`，否则直接 `std::terminate()`。C++20 可改用 `std::jthread`。Linux GCC 编译必加 `-pthread`。
- `alignas(64)` 与 `std::hardware_destructive_interference_size`（`<new>`，**C++17**）：强制按 64 字节缓存行对齐隔离伪共享，必须标在**每个**被不同核心高频写的成员上。GCC 常给出 `-Winterference-size` ABI 告警。

### 统计、校验与基准辅助

- `std::chrono::steady_clock`（`<chrono>`，C++11）：分配、暖身、校验与排序隔离在计时区间之外。
- `std::ceil(x)`（`<cmath>`）：向上取整算最近秩分位 `rank = ceil(p * N)`，下标取 `rank - 1`。
- `std::accumulate(first, last, init)`（`<numeric>`）：第 3 个参数决定累加类型，浮点求和务必写 `0.0` 而非 `0`。
- `std::sort`（`<algorithm>`）：`report` 按值传 `std::vector<double>` 排序，避免修改调用方原始序列。
- `std::vector<T>`（`at()` `push_back()` `reserve()`）与 `std::runtime_error`（`<stdexcept>`）：`checksum` 校验失败时抛异常并在 `main` 顶层捕获返回非 0。
- `_mm256_stream_si256`（`<immintrin.h>`，拓展）：非临时存储绕过 Cache 直写主存，需 32 字节对齐并启用 `-mavx2`。

### 本章编译与性能观测命令

- `mkdir -p ~/cs-lab/csapp-06 && cd ~/cs-lab/csapp-06`：创建并进入实验目录。
- `g++ -std=c++20 -O2 -pthread -Wall -Wextra src.cpp -o out`：`-pthread` 链接 POSIX 线程库并定义 `_REENTRANT`（`std::thread` 在 Linux GCC 必需）。
- `g++ -std=c++17 -O0 -g -Wall -Wextra -Wpedantic -pthread`：实验 3 的 Windows 本机验证命令，`-Wpedantic` 严格检查 ISO C++ 兼容性。
- `./exp1 2048` `./exp1 2049`：通过 `argv[1]` 切换矩阵边长，对比 2 的幂冲突抖动与奇数边长差距。
- `perf stat -e L1-dcache-loads,L1-dcache-load-misses ./exp1 2048`：**Linux 专属**硬件 PMU 计数器汇总（WSL Windows 原生通常不可用或需特定内核权限），`-e` 指定逗号分隔事件名。

---

## 三、动手实践：分步拆解与可运行实验

### 步骤 0：建立本地实验目录

```bash
mkdir -p ~/cs-lab/csapp-06 && cd ~/cs-lab/csapp-06
```

- **命令解释**：`mkdir -p` 递归创建目录，`&& cd` 在创建成功后进入该实验目录。

---

### 实验 1：空间局部性与 2 的幂 Conflict Miss 实测

本实验通过命令行传参控制矩阵维度 `N`，直观对比行优先、列优先以及 `2048` vs `2049` 打散组冲突后的差距。

#### 步骤 1：编写 `exp1_locality.cpp`

```cpp
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <vector>

int main(int argc, char** argv) {
    // 默认 N=2048 (每行 8192B = 2 * 4096B)，可通过参数传 2049 打散 2 的幂冲突
    const size_t N = (argc > 1) ? std::stoull(argv[1]) : 2048;
    std::vector<int> mat(N * N, 1);

    auto t0 = std::chrono::steady_clock::now();
    volatile long long sum_row = 0;
    long long acc_row = 0;
    for (size_t i = 0; i < N; ++i) {
        for (size_t j = 0; j < N; ++j) {
            acc_row += mat[i * N + j]; // 步长 4B：吃满 64B 行的 16 个 int + 硬件预取
        }
    }
    sum_row = acc_row;
    auto t1 = std::chrono::steady_clock::now();

    volatile long long sum_col = 0;
    long long acc_col = 0;
    for (size_t j = 0; j < N; ++j) {
        for (size_t i = 0; i < N; ++i) {
            acc_col += mat[i * N + j]; // 按列跳跃：空间局部性归零 + 组冲突/TLB 抖动
        }
    }
    sum_col = acc_col;
    auto t2 = std::chrono::steady_clock::now();

    double ms_row = std::chrono::duration<double, std::milli>(t1 - t0).count();
    double ms_col = std::chrono::duration<double, std::milli>(t2 - t1).count();
    std::cout << "N=" << N << " | Row-major: " << ms_row << " ms"
              << " | Col-major: " << ms_col << " ms"
              << " (Row is " << (ms_col / ms_row) << "x faster! check="
              << (sum_row == sum_col) << ")\n";
    return 0;
}
```

#### 步骤 2：编译实验 1

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_locality.cpp -o exp1
```

- **参数逐个解释**：`-std=c++20` 启用 C++20；`-O2` 开启标准优化（`volatile` 防止整段求和被彻底消除）；`-Wall -Wextra` 开启严格警告；`-o exp1` 生成二进制文件 `exp1`。

#### 步骤 3：先以 `N=2048`（2 的幂）运行

```bash
./exp1 2048
```

预期输出：

```text
N=2048 | Row-major: 2.1 ms | Col-major: 28.4 ms (Row is 13.5x faster! check=1)
```

- **输出怎么看**：同样遍历 419 万个整数，行优先利用每条 64B 行全部 16 个元素外加流式预取，仅需 2 ms；列优先每读 1 个 `int` 就浪费 60 字节且撞进相同缓存组，慢了 **13 倍以上**。

#### 步骤 4：改传 `N=2049` 打散组冲突

```bash
./exp1 2049
```

- **预期现象**：`Row-major` 基本不变，而 `Col-major` 耗时往往明显下降——因为行宽不再是 `4096` 的整数倍，原本全挤进同一 Set 的列访问被分散到了其他缓存组。

---

### 实验 2：多核伪共享（False Sharing）与 `alignas(64)` 隔离实测

本实验让两个线程各做 1 亿次原子加，对比“挤在同一条缓存行”与“64 字节隔离”的真实吞吐差距。

#### 步骤 1：编写 `exp2_false_sharing.cpp`

```cpp
#include <atomic>
#include <chrono>
#include <cstdint>
#include <iostream>
#include <thread>

struct BadCounters {
    std::atomic<uint64_t> a{0}; // offset 0
    std::atomic<uint64_t> b{0}; // offset 8 -> 与 a 同处一条 64B Cache Line
};

struct alignas(64) GoodCounters {
    alignas(64) std::atomic<uint64_t> a{0}; // 独占前 64 字节 (8B + 56B padding)
    alignas(64) std::atomic<uint64_t> b{0}; // 独占后 64 字节，物理隔离到另一行
};

template <typename T>
double bench_false_sharing(T& c) {
    constexpr uint64_t ITERS = 100'000'000;
    auto t0 = std::chrono::steady_clock::now();
    // 使用 memory_order_relaxed 排除内存屏障干扰，纯测硬件 MESI RFO 争抢
    std::thread t1([&] {
        for (uint64_t i = 0; i < ITERS; ++i) c.a.fetch_add(1, std::memory_order_relaxed);
    });
    std::thread t2([&] {
        for (uint64_t i = 0; i < ITERS; ++i) c.b.fetch_add(1, std::memory_order_relaxed);
    });
    t1.join();
    t2.join();
    auto t1_end = std::chrono::steady_clock::now();
    return std::chrono::duration<double, std::milli>(t1_end - t0).count();
}

int main() {
    BadCounters bad;
    GoodCounters good;
    std::cout << "sizeof(Bad)=" << sizeof(bad) << "B | sizeof(Good)=" << sizeof(good) << "B\n";

    double ms_bad = bench_false_sharing(bad);
    double ms_good = bench_false_sharing(good);
    std::cout << "False Sharing (16B) : " << ms_bad << " ms\n";
    std::cout << "Cache Aligned (128B): " << ms_good << " ms (Speedup: "
              << (ms_bad / ms_good) << "x)\n";
    return 0;
}
```

#### 步骤 2：编译实验 2

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra exp2_false_sharing.cpp -o exp2
```

- **参数逐个解释**：`-pthread` 链接 POSIX 线程库并开启多线程编译支持，其余参数与实验 1 一致。

#### 步骤 3：运行并解读输出

```bash
./exp2
```

预期输出：

```text
sizeof(Bad)=16B | sizeof(Good)=128B
False Sharing (16B) : 920.5 ms
Cache Aligned (128B): 158.2 ms (Speedup: 5.8x)
```

- **输出怎么看**：两个线程明明操作的是毫无逻辑关系的两个变量 `a` 和 `b`，仅因它们在 `BadCounters` 里共用同一条 64B 缓存行，就触发近 1 秒的 MESI 核间乒乓；隔离成 128B 后速度立刻提升 **5 倍以上**。

#### 步骤 4（Linux 进阶观测）：用 `perf stat` 量化 L1 缓存未命中

```bash
perf stat -e L1-dcache-loads,L1-dcache-load-misses ./exp1 2048
```

- **参数逐个解释**：
  - `perf stat`：统计程序运行期间的硬件性能计数器。
  - `-e L1-dcache-loads,L1-dcache-load-misses`：只采集 L1 数据缓存总读取次数与未命中次数。
  - **预期现象**：能直接看到 `L1-dcache-load-misses` 占总读取的百分比，结合 [[LAB-04_Cache_Lab手写LRU与矩阵分块]] 的矩阵分块技巧可将 Miss 率大幅压低。

---

### 实验 3（C++17 对照短例）：带暖身、校验与分位数统计的 512×512 微基准

与前面 C++20 单次计时实验互补，本例采用 **C++17 标准**，固定 `512 × 512` 无符号整数矩阵，演示“计时外暖身与核对 `checksum` + 交替采样顺序 + 最近秩 `p50` `p99` 与吞吐分离计算”的完整流程：

```cpp
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <numeric>
#include <stdexcept>
#include <vector>

void require(bool ok, const char* why) {
    if (!ok) throw std::runtime_error(why);
}
using Sum = std::uint64_t;

Sum row_sum(const std::vector<unsigned>& a, std::size_t n) {
    Sum sum = 0;
    for (std::size_t r = 0; r < n; ++r)
        for (std::size_t c = 0; c < n; ++c)
            sum += a[r * n + c]; // 内层地址连续。
    return sum;
}
Sum col_sum(const std::vector<unsigned>& a, std::size_t n) {
    Sum sum = 0;
    for (std::size_t c = 0; c < n; ++c)
        for (std::size_t r = 0; r < n; ++r)
            sum += a[r * n + c]; // 内层跨行跳跃；仍访问完全相同的元素。
    return sum;
}

template<class F>
double measure(F fn, Sum expected) {
    const auto begin = std::chrono::steady_clock::now();
    const Sum result = fn();
    const auto end = std::chrono::steady_clock::now();
    require(result == expected, "优化前后的结果不一致"); // 检查在计时后。
    return std::chrono::duration<double, std::nano>(end - begin).count();
}

double nearest_rank(const std::vector<double>& sorted, double p) {
    require(!sorted.empty() && p > 0 && p <= 1, "分位数输入无效");
    const auto rank = static_cast<std::size_t>(std::ceil(p * sorted.size()));
    return sorted.at(rank - 1); // 最近秩定义，排名从1开始。
}
void report(const char* name, std::vector<double> samples, std::size_t elements) {
    const double total = std::accumulate(samples.begin(), samples.end(), 0.0);
    require(total > 0, "计时分辨率不足，不能计算吞吐");
    std::sort(samples.begin(), samples.end());
    std::cout << name << " batch_p50_ns=" << nearest_rank(samples, 0.50)
              << " batch_p99_ns=" << nearest_rank(samples, 0.99)
              << " elements_per_second=" << (elements * 1.0 * samples.size() * 1e9 / total)
              << '\n';
}
int main() {
    try {
        constexpr std::size_t n = 512; // 固定规模，n*n 不会溢出。
        std::vector<unsigned> a(n * n);
        for (std::size_t i = 0; i < a.size(); ++i) a[i] = static_cast<unsigned>(i % 97);
        const Sum expected = row_sum(a, n); // 暖身、正确性基线，不计时。
        require(col_sum(a, n) == expected, "暖身核对失败");
        std::vector<double> rows, cols;
        for (int i = 0; i < 20; ++i) {
            // 交替顺序减轻固定先后次序偏差；不宣称完全消除系统噪声。
            if (i % 2 == 0) {
                rows.push_back(measure([&] { return row_sum(a, n); }, expected));
                cols.push_back(measure([&] { return col_sum(a, n); }, expected));
            } else {
                cols.push_back(measure([&] { return col_sum(a, n); }, expected));
                rows.push_back(measure([&] { return row_sum(a, n); }, expected));
            }
        }
        std::cout << "checksum=" << expected << " samples_per_method=20\n";
        report("row", rows, a.size());
        report("column", cols, a.size());
        return 0; // 不断言某一种遍历必定更快。
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
```

| 阶段 | 关键语句 | 计入计时吗？ | 作用与关键细节 |
| :--- | :--- | :--- | :--- |
| 数据准备 | `std::vector<unsigned> a(n * n)` | 否 | 分配并填充 `262144` 个元素，消除首次分配抖动 |
| 暖身基线 | `expected = row_sum(a, n)` | 否 | 预先触碰页表与指令路径，同时确认 `col_sum == expected` |
| 单轮采样 | `measure([&] { return ...; }, expected)` | 仅 `fn()` | `const std::vector<unsigned>&` 零拷贝借用；`require` 在 `end` 之后 |
| 交替采样 | `if (i % 2 == 0) ... else ...` | 分别记录 | 缓解固定先后次序偏差，但不宣称完全消除系统噪声 |
| 分位与吞吐 | `report("row", rows, a.size())` | 否 | 按值传 `samples` 排序；`require(total > 0)` 防止时钟分辨率不足除以零 |

> [!note] 编译版本与实测边界说明
> - **本机 Windows 已验证（C++17 `-O0`）**：`win32/x64`、`g++ (GCC) 13.1.0` 使用 `g++ -std=c++17 -O0 -g -Wall -Wextra -Wpedantic -pthread` 编译并运行通过（退出码 `0`），固定输出 `checksum=12581737 samples_per_method=20`。注意 `-O0` 下未优化循环本身开销占比很高，按行（`batch_p50_ns=626400`）与按列（`batch_p50_ns=579200`）耗时几乎无差别；**对比局部性时应固定 `-O2` 等优化级别**。
> - **参考 `-O2` 输出形态**（随硬件与负载波动）：例如 `row batch_p50_ns=55900` vs `column batch_p50_ns=255600`，但本例**不断言固定加速倍数**。
> - **统计边界**：本程序是单线程串行微基准，不记录请求到达率与排队等待，**不能用于推导线上并发服务的 QPS 或 p99 SLA**；Linux 下 `perf stat` 命令需在真机自行执行。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：热路径用 `std::list` + AoS 结构体导致指针追逐与冷字段污染

```diff
- // ❌ 链表节点堆上散落 + 256B 冷字段塞在同一个结构体，遍历 score 时缓存利用率不足 5%
- struct PlayerAoS { int id; double score; char name[128]; char bio[128]; };
- std::list<PlayerAoS> players;
+ // ✅ 面向数据设计 (SoA): 热字段紧凑连续排布，1 条 64B 缓存行装满 8 个 score
+ struct PlayersSoA {
+     std::vector<int> ids;
+     std::vector<double> scores;
+     std::vector<std::string> profiles; // 冷数据分离存放
+ };
```

- **原因**：连续内存容器吃满硬件流式预取器，SoA 热冷分离避免无用冷字节挤占珍贵的 L1/L2 容量。

### 4.2 踩坑 2：并发队列只隔离 `head` `tail`，却忘了把只读字段 `mask_` 隔开

```diff
- // ❌ mask_ 与 head_ 同处一条缓存行，生产者写 head_ 时会连带作废消费者读取的 mask_
- struct RingQueue {
-     size_t mask_;
-     alignas(64) std::atomic<size_t> head_;
-     alignas(64) std::atomic<size_t> tail_;
- };
+ // ✅ 只读字段、生产者写字段、消费者写字段三方各自独占 64B 缓存行
+ struct RingQueue {
+     alignas(64) const size_t mask_;
+     alignas(64) std::atomic<size_t> head_{0};
+     alignas(64) std::atomic<size_t> tail_{0};
+ };
```

- **原因**：任何与高频写变量共处同一 64B 行的只读成员，都会在 MESI 一致性风暴中被无辜连坐失效。

### 4.3 踩坑 3：只给外层 `struct` 加 `alignas(64)`，忘记给内部第 2 个成员对齐

```diff
- // ❌ 结构体整体按 64B 对齐了，但 a (offset 0) 和 b (offset 8) 依然挤在第一条缓存行里！
- struct alignas(64) BrokenPad {
-     std::atomic<uint64_t> a{0};
-     std::atomic<uint64_t> b{0};
- };
+ // ✅ 必须对每个独立线程写的成员分别加 alignas(64)（或用 C++17 std::hardware_destructive_interference_size）
+ struct FixedPad {
+     alignas(64) std::atomic<uint64_t> a{0};
+     alignas(64) std::atomic<uint64_t> b{0};
+ };
```

- **原因**：`struct alignas(64)` 只决定整个结构体的起始地址与总大小对齐，不会自动在成员 `a` 和 `b` 之间插入 56 字节填充。

---

## 五、自测与面试追问

1. **地址切分**：一台 32 位机器有 16KB 的 4 路组相联 L1 Cache，Cache Line 为 64 字节。`Offset`、`Set Index`、`Tag` 各占多少位？
2. **面试高频**：为什么地址切分要用**中间位**做 Set Index，而不是用最高位？
3. **面试高频**：什么是 VIPT（虚索引、物标记）缓存？它如何既免去查表等待又避免虚地址别名问题？

> [!tip]- 💡 点击查看解析
> 1. **地址切分计算**：
>    - `Offset`：$B = 64 \Rightarrow b = \log_2 64 = \mathbf{6}$ 位。
>    - 总行数 $= 16384 / 64 = 256$ 行；4 路组相联组数 $S = 256 / 4 = 64$ 组 $\Rightarrow$ `Set Index` $s = \log_2 64 = \mathbf{6}$ 位。
>    - `Tag`：$32 - 6 - 6 = \mathbf{20}$ 位。
> 2. **中间位做 Set Index 的原因**：
>    - 若用高位做 Set Index，连续数组的所有地址高位几乎完全相同，会被全部挤进同一个 Set 发生剧烈抖动。
>    - 用中间位做索引，连续的 64 字节块就像轮盘一样均匀落入 Set 0, 1, ..., 63，最大化利用整个缓存容量。
> 3. **VIPT 原理**：
>    - 4KB 页内偏移（低 12 位）在虚拟地址与物理地址中完全一致。
>    - 只要 `Set Index + Offset <= 12` 位（如 32KB 8 路恰好 `6+6=12` 位），L1 可直接用虚拟地址低位索引 Set，**与 TLB 翻译物理页框号并行执行**，最后比对物理 Tag，做到零等待且无别名冲突。

---

## 六、本课通关打卡

- [ ] 能不查表算出给定 `(C, E, B)` 参数的 `(t, s, b)` 切分位数，并讲清 `2048x2048` 冲突抖动的数学原因。
- [ ] 已本地运行 `exp1_locality.cpp` 和 `exp2_false_sharing.cpp`，亲测行优先 vs 列优先的 10x+ 差距及 `alignas(64)` 消除伪共享的加速效果。
- [ ] 能向面试官讲清 VIPT 原理、MESI 伪共享乒乓效应及 SoA 热冷分离的设计思路。

## 巩固自测与动手改写

本节检查题均为教学自编，依据来自 C++17 工作草案 N4659 `time.clock.steady`（23.17.7）与 Google Benchmark 用户指南（重复测量、噪声与防优化局限）。先独立思考作答，再展开核对。

### CSAPP-06-Q01 · 新学

> [!question] 检查 1/6
> 吞吐和延迟为什么不能互相替代？

> [!tip]- 回答后核对
> 吞吐是观察窗口内完成量 时间，延迟是一项操作从约定起点到终点的时长。并发和批量可提高吞吐却增加排队或单项等待；本课微基准只测批次求和，不能推出网络请求 QPS。

- [ ] 能独立回答，并说明适用边界。

### CSAPP-06-Q02 · 新学

> [!question] 检查 2/6
> 20 个样本采用最近秩，p50 和 p99 分别取哪项？

> [!tip]- 回答后核对
> 排序后取第 10 项和第 20 项，因为排名是 `ceil(p * N)`。p99 在这个小样本里等于最大值，不能据此稳定推断真实服务 99 分位或承诺 SLA。

- [ ] 能独立回答，并说明适用边界。

### CSAPP-06-Q03 · 巩固

> [!question] 检查 3/6
> 计时包含了分配、输出和结果检查吗？

> [!tip]- 回答后核对
> 都不包含。矩阵在测量前初始化，`measure` 只包住 `fn` 求和，停止计时后才检查；报告和排序在全部采样后。此边界只适合比较遍历，不是完整请求成本。

- [ ] 能独立回答，并说明适用边界。

### CSAPP-06-Q04 · 复习

> [!question] 检查 4/6
> 为何 `row_sum` 与 `col_sum` 两个函数都用 `const std::vector<unsigned>&`？

> [!tip]- 回答后核对
> 借用同一数据且不允许通过该引用修改，避免测到矩阵复制成本；`vector` 的寿命覆盖两函数调用。`const` 不表示其他线程一定不能修改，本例微基准没有并发访问。

- [ ] 能独立回答，并说明适用边界。

### CSAPP-06-Q05 · 新学

> [!question] 检查 5/6
> 按行走访一定快于按列吗？

> [!tip]- 回答后核对
> 不能保证。连续访问有空间局部性优势，但缓存尺寸、预取、优化器和噪声都会影响实测（例如 `-O0` 下循环开销会掩盖访存差距）；应比较同输入多轮结果并保存配置，不能写固定倍数断言。

- [ ] 能独立回答，并说明适用边界。

### CSAPP-06-Q06 · 新学

> [!question] 检查 6/6
> 把返回值打印出来就彻底防止编译优化了吗？

> [!tip]- 回答后核对
> 没有。它使结果可观察，减少全部工作被无意义删除的机会，但编译器仍可合并或变换计算。严肃微基准需检查测量方法和必要屏障，不能把 `volatile` 当通用性能测量工具。

- [ ] 能独立回答，并说明适用边界。

### CSAPP-06-EX · 动手改写练习

基于上文**实验 3（C++17 512×512 微基准）**的代码进行改写：

> [!question] 一个练习
> 新增确定性统计检查：对 `{1, 2, 3, 4, 100}` 验证最近秩 `p50 = 3`、`p99 = 100`；再把 `n` 改为 `64` 与 `512` 各跑一组，保存真实结果，不断言加速比例。

> [!hint]- 卡住时先看提示
> 思路：先用小数组 `{1, 2, 3, 4, 100}` 验证最近秩 `p50 = 3`、`p99 = 100` 的确定性计算；再对 `n = 64` 和 `n = 512` 在同一编译配置下如实记录耗时数据，不做没有实测支撑的加速结论。

> [!tip]- 参考方法与验收
> 用已排序 `std::vector<double>{1, 2, 3, 4, 100}` 调用 `nearest_rank` 并 `require` 等于 `3` 和 `100`，保证统计定义正确。两种规模保持相同编译器、`-O2` 和 20 轮交替顺序；记录批次延迟、元素吞吐与 `checksum`，不比较不同编译配置，不把批次 p99 当请求 p99。

### 自测记录

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| CSAPP-06-Q01 |  |  |  |
| CSAPP-06-Q02 |  |  |  |
| CSAPP-06-Q03 |  |  |  |
| CSAPP-06-Q04 |  |  |  |
| CSAPP-06-Q05 |  |  |  |
| CSAPP-06-Q06 |  |  |  |
| CSAPP-06-EX |  |  |  |

0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 什么是时间局部性和空间局部性？CPU 从主存读数据时为什么按 Cache Line（通常 64 字节）而不是 1 字节加载？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：时间局部性指刚访问过的数据很快会再访问，空间局部性指相邻地址的数据很快会一起被访问；按 64 字节 Cache Line 搬运正是为了利用空间局部性并摊平访存开销。
> - **原理解释**：一次 DRAM 访存延迟远高于 L1 命中，每次只取 1 字节会让顺序扫描数组反复触发 Cache Miss；整行搬运把相邻数据顺便拉进缓存，后续访问直接命中。同时硬件只需以 64 字节为粒度维护 Tag 与一致性状态，元数据开销大幅降低。
> - **常见误区**：以为 Cache Line 越大越好——过大反而会让无关数据挤占有限容量，并加剧多核伪共享。

### 2. [易混辨析] Cache 的直接映射、全相联映射与组相联映射各有什么优缺点？现代 CPU 为什么选组相联？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：直接映射查表快但冲突率高，全相联冲突率低但硬件比较电路太昂贵；组相联折中了两者。
> - **原理解释**：直接映射里每个主存块只能放到固定的一行，两个地址只要组号相同就互相踢出（冲突缺失）；全相联可放任意行但每次访问都要并行比对所有 Tag；组相联把 Cache 分成若干组、每组有 $E$ 路（常见 4 路 8 路），只在组内并行比较，兼顾命中率、延迟与功耗。
> - **常见误区**：误以为“组相联的路数越多越快”，实际上路数过多会拉长查找延迟和标签对比功耗。

### 3. [易混辨析] Cache 的写策略里，写通（Write-Through）和写回（Write-Back）有什么区别？各自需要配合什么额外标记位？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：写通每次写都同时更新 Cache 和主存，写回只写 Cache 并标脏，直到该行被替换出去时才写回主存。
> - **原理解释**：写通实现简单、主存始终最新，但每次写都打满内存总线带宽；写回显著合并了重复写入、减少内存流量，但需要每行额外维护一个“脏位（Dirty Bit）”，在驱逐时决定是否必须落回下级缓存或主存。现代 CPU 多采用写回法。
> - **常见误区**：以为写回策略下其他核心会读到主存里的旧值——多核间依赖 MESI 等一致性协议直接从持有脏行的核心处获取最新数据。

### 4. [机制追问] 多核 CPU 中的伪共享（False Sharing）是如何产生的？在 C++ 中怎么用标准语法消除它？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：两个线程各自修改完全独立的变量，但这两个变量恰好落在同一条 64 字节 Cache Line 里，导致缓存行在多核间反复失效颠簸。
> - **原理解释**：缓存一致性以 Cache Line 为最小同步单位，核心 1 写 `a` 会让核心 2 的整行失效，核心 2 写 `b` 又让核心 1 的整行失效。消除办法是对热点变量做字节对齐隔离：C++11 可用 `alignas(64)`，C++17 可使用 `<new>` 中的 `std::hardware_destructive_interference_size` 作为对齐字节数。
> - **常见误区**：看到程序里没有任何锁和共享变量就断定不会发生多核缓存竞争，忽略了内存物理布局上的相邻性。

### 5. [机制追问] MESI 缓存一致性协议的四种状态分别是什么？它如何防止多核读到过期数据？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：Modified（已修改，独占且脏）、Exclusive（独占且干净）、Shared（多核共享且干净）、Invalid（无效）；通过总线嗅探或目录机制在写入前使其他核副本失效。
> - **原理解释**：当某核心要修改处于 `Shared` 状态的 Cache Line 时，会先广播失效消息（Invalidate），让其他核心把该行标为 `Invalid`，自己切到 `Modified` 后再写。其他核心之后再读时因命中 `Invalid` 被迫重新获取最新数据。
> - **常见误区**：以为 MESI 就等于线程安全——它只保证单次缓存行读写的可见一致性，不保证 `i++` 这类“读改写”复合操作的原子性。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CSAPP-05_CPU五级流水线分支预测与SIMD]]
- **下一课**：[[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

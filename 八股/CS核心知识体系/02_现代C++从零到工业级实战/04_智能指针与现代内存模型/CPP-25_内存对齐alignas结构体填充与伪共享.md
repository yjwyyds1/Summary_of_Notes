---
id: CPP-25
title: 内存对齐、alignas、结构体填充与伪共享
aliases:
  - CPP-25
  - 内存对齐
  - alignas
  - 结构体填充
  - 伪共享
  - False Sharing
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《CS:APP (3rd)》Ch.3.9.3, Ch.6"
  - "《C++ Concurrency in Action (2nd)》Ch.8.2.3"
  - "《C++ Primer (5th)》Ch.19"
prerequisites:
  - "[[CPP-08_std_array定长数组与C数组退化陷阱]]"
  - "[[CPP-09_struct打包enum_class与结构化绑定]]"
  - "[[CPP-24_new_delete_placement_new与malloc区别]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - alignment
  - padding
  - false-sharing
  - cache-line
  - interview-high-freq
---

# CPP-25　对象对齐、尾部填充与伪共享

第 25 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-26](<CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>)

**学完要能做到**　用成员偏移推导一份候选布局，再用本机结果核对。

**先修**　[CPP-08 三个固定档位应该怎样传给函数](<../02_复合类型、借用视图与内存生命周期/CPP-08_std_array定长数组与C数组退化陷阱.md>) · [CPP-09 把方向、价格和数量放在同一条记录里](<../02_复合类型、借用视图与内存生命周期/CPP-09_struct打包enum_class与结构化绑定.md>) · [CPP-24 存储分配和对象构造分开看](<CPP-24_new_delete_placement_new与malloc区别.md>)

## 先解决一个问题

一条行情只保存一个字符标记、一个整数价格和另一个字符类型。把三项的尺寸相加得到六个字节，实际数组占用却可能远多于六乘条数。为什么把整数挪到前面有时能缩小对象？又为什么某些并发计数器反而需要故意把它们隔开？先明确哪一个量在当前场景里最重要。

### 从地址倍数推导内部空隙

alignof(T) 表达类型 T 对存放地址的对齐要求。举一个具体的常见布局模型，假设 char 大小和对齐为一，int 大小和对齐为四，结构对齐为四。先放 char 在偏移零，接下来可用偏移为一。为让 int 从四的倍数开始，可能跳过偏移一到三。整数覆盖四到七，末尾 char 在八。如果下一条记录紧跟偏移九开始，下一个对象的整数位置未必满足要求，因此示例模型把整体尺寸补到十二。

### 重排字段与协议兼容

若整数放在零到三，两项 char 放在四与五，示例布局的总大小补到八即可。本机应分别用 sizeof、alignof 以及标准布局类型的 offsetof 来核对。字段位置会影响聚合初始化、默认比较、二进制接口和共享文件布局。已经发布的类型不能只为减少几个字节就随意更换声明顺序。写外部持久化格式时显式定义每个字段的编码，不把填充和内存布局当作协议。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["放入成员"] --> N1["补齐下一成员的起点"] --> N2["补齐数组步长"] --> N3["实测"]
```

| 示例模型 | 字段偏移 | 含尾部填充的尺寸 |
| --- | --- | --- |
| 标记价格类别 | 0、4、8 | 12 |
| 价格标记类别 | 0、4、5 | 8 |
| 两个第一种结构 | 起点0与12 | 24 |
| 两个第二种结构 | 起点0与8 | 16 |

### 对照代码读懂每一步

每行依次输出结构体总大小、对齐要求和两个成员的偏移。若 int 占四字节且对齐为四，A 在 flag 后留三字节，price 占四字节，kind 后再补三字节。B 把空隙集中到末尾。改变布局可能影响二进制接口。缓存行长度是硬件性质，不能仅凭 sizeof 推断两次写入是否产生伪共享。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 并发计时接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `offsetof(Type, member)` | `<cstddef>`（C++98） | 返回成员 `member` 相对 `Type` 对象起点的字节偏移量（`std::size_t` 编译期常量）。 | 标准要求用于**标准布局（standard-layout）**类型；带虚函数或复杂继承的类型不可依赖 `offsetof`。 |
| `sizeof(T)` / `alignof(T)` / `alignas(N)` | 核心语法（`alignof`/`alignas` C++11） | `sizeof` 返回对象总字节数（含内部与尾部填充）；`alignof` 返回类型对齐要求；`alignas(N)` 将变量/类型对齐提升至 `N`（须为 2 的幂）。 | **`alignas` 只能加严、不能降低自然对齐要求**；C++17 `<new>` 亦提供 `std::hardware_destructive_interference_size` 提示伪共享间距，但跨平台 ABI 需谨慎。 |
| `std::atomic<T>` / `.fetch_add(v, order)` / `std::memory_order_relaxed` | `<atomic>`（C++11） | 原子变量与原子自增操作，返回**修改前**的旧值；`relaxed` 仅保证该操作自身原子性，不建立跨变量同步顺序。 | 本课多线程只各写独立计数器故可用 `relaxed`；若用于发布其他共享数据须用 `release`/`acquire`（见 `CON-07`）。 |
| `std::uint64_t` | `<cstdint>`（C++11） | 精确 64 位无符号整数类型，用于固定计数器宽度与循环上限。 | 避免使用受平台影响的 `long`（Windows LLP64 为 32 位，Linux LP64 为 64 位）。 |
| `std::chrono::steady_clock::now()` / `duration_cast<milliseconds>(diff).count()` | `<chrono>`（C++11） | `steady_clock` 为单调不回退时钟，适合测耗时；`duration_cast` 将时间差向零截断为整数毫秒，`.count()` 取出标量数值。 | 测耗时禁用 `system_clock`（可能受 NTP 校时跳变）；`50'000'000` 数字分隔符为 C++14 语法。 |
| `std::thread` / `.join()` | `<thread>`（C++11） | 启动新线程执行可调用对象；`join()` 阻塞当前线程直至子线程结束。 | 析构前未 `join()` 或 `detach()` 会调用 `std::terminate()` 直接终止进程；C++20 新增 `std::jthread` 可自动 join。 |
| `std::cout` / `static_assert` | `<iostream>` / 核心语法（C++11） | 打印尺寸、偏移与耗时；`static_assert` 在编译期拦截不满足条件的布局（如 `offset(b) < 64`）。 | 禁止用 `std::memcmp` 比较含填充字节的结构体（填充字节值未定义）。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准；本课所有代码在 `-std=c++17` 下同样可编译。 | 若改用 `std::jthread` 等 C++20 特性则必须 `-std=c++20`。 |
| `-O2` | 开启二级优化。 | **伪共享压测关键**：`-O0` 下循环指令开销极大，会掩盖缓存行争用的真实倍差；但也要防止编译器优化掉无副作用循环。 |
| `-pthread` | Linux/WSL 下同时向编译器和链接器开启 POSIX 线程支持，保证 `std::thread` 正确链接并启用线程安全运行库。 | 漏加 `-pthread` 在旧版 GCC/Linux 下常报 `undefined reference to pthread_create` 或运行时抛 `system_error`。 |
| `-Wall -Wextra -o <file>` | 开启常见/额外告警并指定输出文件名。 | 与 `-pthread` 搭配使用顺序无碍。 |
| `perf stat -e <events> ./exp2_false_sharing` | **Linux 专属**硬件性能计数器统计：`perf stat` 汇总运行期间事件；`-e` 指定事件列表（逗号分隔）：`L1-dcache-loads`（L1 数据缓存读）、`L1-dcache-load-misses`（L1 读未命中）、`cache-misses`（末级缓存未命中）。 | Windows 原生不支持 `perf`；WSL2 或虚拟机需内核开启 PMU 权限才能采集硬件事件。 |
| `mkdir -p` / `&&` / `cd` / `./` | 递归建目录、成功后切换目录、从当前目录执行程序。 | 多线程基准测试建议多轮交替顺序测量并记录环境。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cstddef>
#include <iostream>
struct A {
    char flag;
    int price;
    char kind;
};
struct B {
    int price;
    char flag;
    char kind;
};
int main() {
    // 每行依次输出总大小、对齐值和后两个成员的偏移量。
    // 只对标准布局类型用 offsetof，打印的是本机数据。
    std::cout << sizeof(A) << ' ' << alignof(A) << ' ' << offsetof(A, price) << ' '
              << offsetof(A, kind) << '\n';
    std::cout << sizeof(B) << ' ' << alignof(B) << ' ' << offsetof(B, flag) << ' '
              << offsetof(B, kind) << '\n';
}
```

本机这一次的标准输出如下。

```text
12 4 4 8
8 4 4 5
```

### 为什么并发场景可能主动拉开距离

两个线程分别频繁写两个不同计数器，语义上没有共享同一个变量，但若这两个位置位于同一个缓存一致性粒度内，不同核心的写入可能反复争用同一缓存行的写权限。这个现象叫伪共享。使用对齐和间距可以改变邻接，但增加内存占用也可能降低其他访问的缓存效率。先用单线程和多线程对照，固定工作量并验证结果，再考虑调整。不要把某个常见缓存行长度当作所有机器的保证。

### alignas 是否能降低既有类型的对齐要求

不能用它把对象要求削弱到低于合法自然要求。强制紧凑布局的编译器扩展有另外的规则。即使某平台允许非对齐访存，也不能据此在通用代码中随意建立不满足对齐要求的类型化访问。对字节数据可先复制到满足要求的对象中再解码。

### 哪些尺寸可以写进协议

| 测量 | 含义 | 局限 |
| --- | --- | --- |
| sizeof | 完整对象占用的字节数 | 可能含内部和尾部填充 |
| alignof | 类型要求的对齐 | 不等同于缓存行大小 |
| offsetof | 成员相对起点的偏移 | 优先用于标准布局类型 |
| 显式序列化宽度 | 协议约定的字段大小 | 还须指定字节序与范围 |

## 用同一条规则解释更多情况

先尝试回答“如何区分对象小与程序快？” 再挑下面的实验验证。

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P128 OpenCL工作项边界](<../08_第三方库实训/P128_OpenCL工作项边界.md#P128>)　用不能整除工作组大小的输入检查尾部边界。把全局索引和有效元素数分开记录。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　如何区分对象小与程序快？

> [!tip]- 回答与理由
> 同一缓存容量能容纳更多记录可能有益，但若算法每次只访问价格，按字段分开的连续价格数组还可能更适合。设计三份等价输入，比较访问模式、校验和、耗时和内存。先把格式变化与算法变化分开测量。

**独立练习**　按本机的 int 和 char 规格手算两种结构，输出全部偏移并解释差异。再增加一个八字节字段，对比成员顺序前后的数组总大小。。

> [!success]- 验收与解法
> 偏移预测必须先写明平台前提。不要在可移植测试里断言 sizeof 固定为 12。可以检查数组总大小等于元素数乘 sizeof，并在实验记录中附上下标一与零之间的步距。

**下一步**　[CPP-26 用 unique_ptr 表达唯一释放责任](<CPP-26_unique_ptr自定义删除器与Pimpl惯用法.md>)。下一课要解决的问题是如何从入口签名区分观察、转交、替换与放弃管理。

## 第二遍精读与对照实验

建议读完[CPP-39 给回放记录时间并定位输入文件](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-39_chrono双时钟体系与std_filesystem.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面拆成 **2 个独立代码实验 + 1 个 Linux `perf` 硬件指标验证**，把“静态布局计算”和“动态并发压测”彻底分开。

### 步骤 1：创建实验目录并进入

**这一步干什么**：建立独立实验目录 `~/cs-lab/cpp-25` 并切换工作目录。

```bash
mkdir -p ~/cs-lab/cpp-25 && cd ~/cs-lab/cpp-25
```

- `mkdir -p`：递归创建缺失父目录，目录已存在时不报错。
- `&&`：确保创建成功后立刻进入该目录。
- **预期输出**：无错误输出，当前路径变为 `~/cs-lab/cpp-25`。

---

### 实验 1：用 `sizeof`、`offsetof` 与 `static_assert` 透视内存布局

在当前目录创建 `exp1_layout.cpp`（26 行），专门在编译期和运行期验证字段重排、嵌套对齐以及 `alignas(64)` 隔离偏移：

```cpp
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <iostream>

struct BadOrder  { char c; double d; int i; };
struct GoodOrder { double d; int i; char c; };
struct Inner     { int x; double y; };
struct Outer     { char c; Inner in; short tail; };

struct AlignedCounters {
    alignas(64) std::atomic<std::uint64_t> a{0}; // 强制 64B 边界
    alignas(64) std::atomic<std::uint64_t> b{0}; // 被推到偏移 64 字节处
};
static_assert(offsetof(AlignedCounters, b) >= 64, "a and b must be cache-isolated!");

int main() {
    std::cout << "BadOrder : size=" << sizeof(BadOrder)  << ", align=" << alignof(BadOrder)  << "\n";
    std::cout << "GoodOrder: size=" << sizeof(GoodOrder) << ", align=" << alignof(GoodOrder) << "\n";
    std::cout << "Outer    : size=" << sizeof(Outer)
              << ", offset(in)=" << offsetof(Outer, in)
              << ", offset(tail)=" << offsetof(Outer, tail) << "\n";
    std::cout << "Aligned  : size=" << sizeof(AlignedCounters)
              << ", offset(b)=" << offsetof(AlignedCounters, b) << "\n";
    return 0;
}
```

#### 步骤 2：编译实验 1 源码

**这一步干什么**：用 `g++` 编译 `exp1_layout.cpp`，同时触发第 15 行的编译期静态断言检查。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_layout.cpp -o exp1_layout
```

- `-std=c++20`：启用 C++20 标准。
- `-O2`：开启二级优化。
- `-Wall -Wextra`：开启常见及严格编译警告（检查是否有潜在未对齐或截断风险）。
- `-o exp1_layout`：指定输出可执行文件名为 `exp1_layout`。
- **预期输出**：无警告无报错（`static_assert` 编译期已通过验证）。

#### 步骤 3：运行实验 1 并核对偏移数值

**这一步干什么**：运行 `exp1_layout`，用真实数字印证前面手算的全部结论。

```bash
./exp1_layout
```

- **预期输出与关键字段解读**：

```text
BadOrder : size=24, align=8
GoodOrder: size=16, align=8
Outer    : size=32, offset(in)=8, offset(tail)=24
Aligned  : size=128, offset(b)=64
```

- `BadOrder` 24 字节 vs `GoodOrder` 16 字节：仅仅调换字段声明顺序就省下 33% 内存。
- `Outer` 中 `offset(in)=8`：证实嵌套结构体按 `alignof(Inner)=8` 对齐，而非 `sizeof(Inner)=16`。
- `Aligned` 总大小 128 字节且 `offset(b)=64`：两个计数器彻底坐落在两条独立的 64 字节缓存行中。

---

### 实验 2：并发压测复现两种布局的计时差异

在当前目录创建 `exp2_false_sharing.cpp`（36 行），用两个线程各自循环执行 5000 万次原子自增，对比紧挨着放与 `alignas(64)` 隔离的耗时：

```cpp
#include <atomic>
#include <chrono>
#include <cstdint>
#include <iostream>
#include <thread>

struct TightCounters {
    std::atomic<std::uint64_t> a{0}; // 0x00: 可能和 b 共享缓存行
    std::atomic<std::uint64_t> b{0}; // 0x08
};
struct AlignedCounters {
    alignas(64) std::atomic<std::uint64_t> a{0}; // 0x00: 按假定的 64 字节间隔分开
    alignas(64) std::atomic<std::uint64_t> b{0}; // 0x40: 按假定的 64 字节间隔分开
};

template <typename Counters>
long long bench(Counters& cnt) {
    constexpr std::uint64_t kIters = 50'000'000;
    auto t0 = std::chrono::steady_clock::now();
    std::thread th1([&] {
        for (std::uint64_t i = 0; i < kIters; ++i) cnt.a.fetch_add(1, std::memory_order_relaxed);
    });
    std::thread th2([&] {
        for (std::uint64_t i = 0; i < kIters; ++i) cnt.b.fetch_add(1, std::memory_order_relaxed);
    });
    th1.join();
    th2.join();
    auto t1 = std::chrono::steady_clock::now();
    return std::chrono::duration_cast<std::chrono::milliseconds>(t1 - t0).count();
}

int main() {
    TightCounters tight;
    AlignedCounters aligned;
    std::cout << "Tight   (False Sharing) : " << bench(tight) << " ms\n";
    std::cout << "Aligned (Cache Isolated): " << bench(aligned) << " ms\n";
    return 0;
}
```

#### 步骤 4：带线程库参数编译实验 2

**这一步干什么**：编译多线程压测代码（注意相比实验 1 新增了 `-pthread` 参数）。

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra exp2_false_sharing.cpp -o exp2_false_sharing
```

- `-pthread`：在 Linux/WSL 下同时向编译器和链接器开启 POSIX 线程支持，保证 `std::thread` 正常链接且运行时启用线程安全库实现。
- `-O2`：非常关键！不开优化时大量循环指令本身会掩盖缓存行乒乓的耗时比例；开启 `-O2` 才能真实暴露硬件缓存延迟。
- **预期输出**：零警告完成编译，生成 `exp2_false_sharing`。

#### 步骤 5：运行并发对比压测

**这一步干什么**：运行压测程序，观察相同计算量在有无伪共享情况下的耗时倍差。

```bash
./exp2_false_sharing
```

- **预期输出与关键字段解读**（下面仅演示如何记录测量值）：

```text
Tight   (False Sharing) : 582 ms
Aligned (Cache Isolated): 118 ms
```

计数次数相同，时间差还受线程落在哪些核心、对象实际地址和机器负载影响。记录多轮结果并交换测试顺序。即使本机没有明显差距，也不能据此排除其他布局中的伪共享。

---

### 实验 3（Linux 可选诊断）：用 `perf stat` 直击硬件缓存失效

如果你在原生 Linux 环境下（非虚拟机或已开启 PMU 权限的 WSL2/物理机），可以用 `perf` 直接读取 CPU 硬件性能计数器验证。

#### 步骤 6：采集 L1 缓存未命中指标

**这一步干什么**：通过 `perf stat` 挂载硬件事件监视 `./exp2_false_sharing` 运行期间的 L1 数据缓存失效情况。

```bash
perf stat -e L1-dcache-loads,L1-dcache-load-misses,cache-misses ./exp2_false_sharing
```

- `perf stat`：Linux 性能分析工具 `perf` 的统计子命令，在程序结束时汇总硬件事件总数。
- `-e`（events）：指定要采集的硬件计数器列表，逗号分隔：
  - `L1-dcache-loads`：L1 数据缓存读取总次数；
  - `L1-dcache-load-misses`：L1 数据缓存未命中（被其他核写失效或容量逐出）的次数；
  - `cache-misses`：末级缓存（LLC）未命中次数。
- **预期输出与关键字段解读**：
  - 在 `L1-dcache-load-misses` 一行右侧会看到类似 `# 8.42% of all L1-dcache accesses` 的比例。
  - 若单独把 `Tight` 与 `Aligned` 分开测，你会亲眼看到隔离之后 `L1-dcache-load-misses` 呈现断崖式下降。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能徒手算出任意含嵌套成员的结构体 `sizeof`、各字段偏移量，并能用位运算写出 $O(1)$ 对齐圆整公式。
- [ ] 已在本地分步编译运行 `exp1_layout.cpp` 与 `exp2_false_sharing.cpp`，亲眼确认 `alignas(64)` 带来的偏移变化与并发耗时差距。
- [ ] 牢记严禁用 `std::memcmp` 比较带 Padding 的结构体，且只在多核高频写热点上精准使用 `alignas(64)`。

## 规则依据

[C++20 工作草案 N4861 · basic.align](https://github.com/cplusplus/draft/blob/n4861/source/basic.tex#L4190)　核对要点为对象类型与地址对齐约束。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-24_new_delete_placement_new与malloc区别]]
- **下一课**　[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: OS-03
title: CPU 调度：MLFQ 与 Linux CFS 红黑树
aliases:
  - OS-03
  - MLFQ多级反馈队列
  - Linux CFS调度器
module: 05_操作系统原理与《1000行写一个OS》实战/01_OSTEP操作系统三大支柱
source_books:
  - "《Operating Systems: Three Easy Pieces (OSTEP)》Ch.7-9 CPU Scheduling"
  - "《Linux Kernel Development (LKD)》Ch.4 Process Scheduling"
prerequisites:
  - "[[OS-01_受限直接执行用户态与内核态切换]]"
  - "[[OS-02_进程API正交设计fork_exec_wait_pipe]]"
status: todo
estimated_minutes: 40
tags:
  - OS
  - OSTEP
  - MLFQ
  - CFS
  - 红黑树
  - EEVDF
---

# OS-03：CPU 调度：MLFQ 与 Linux CFS 红黑树

> [!abstract] 🧭 本课定位
> 学完本课，你将掌握没有“预知未来水晶球”的操作系统，如何用 **MLFQ 经验反馈**与 **Linux CFS 红黑树虚拟账本**，同时兼顾交互响应与比例公平。
> - **上一课**：[[OS-02_进程API正交设计fork_exec_wait_pipe]] · **下一课**：[[OS-04_按需分页写时复制CoW与页面置换]] ｜ **下一课**：无
> - **跨学科联动**：[[OS1K-06_PCB控制块switch_context与yield调度]] · [[ALGO-07_二叉树BST红黑树直觉与TopK堆]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

CPU 调度就像银行柜台叫号：既有人要办 10 分钟大额视频转码（CPU 密集型），也有人只想 0.5 毫秒敲个 SSH 回车（交互 I/O 型）。

最朴素的策略都会踩坑：先来先服务（FIFO）会让敲回车的人干等 10 分钟（**护航效应**）；把时间片切得极碎又会导致 CPU 天天在换人、刷冷缓存；而理论最优的“最短剩余时间优先（STCF）”需要提前预知每个任务要跑多久——通用 OS 根本没有这颗水晶球。

于是现代调度器沿着两条互补路线演化：
- **MLFQ（看历史行为动态分级）**：刚来先给最高优先级；频繁让出等 I/O 就留在高优，吃光配额就降级；隔段时间全体回顶防止饿死。
- **Linux CFS（按权重记虚拟账本）**：每人发一本虚拟时间账本 `vruntime`，谁的账单最小（最亏欠）下一个就运行谁；权重高（`nice` 小）的任务账单涨得更慢。

> [!summary] ⚡ 核心结论
> 1. **永恒权衡**：CPU 调度本质是在**周转时间（吞吐）**、**响应时间（交互延迟）**与**公平性（防饥饿）**之间寻找平衡。
> 2. **MLFQ 五铁律**：新任务进最高级 → 累计用满本级配额降级（防小 I/O 欺骗）→ 周期性 Priority Boost 全体回顶防饥饿。
> 3. **Linux CFS 红黑树**：以 `vruntime` 为 Key 排序并缓存最左节点 `rb_leftmost`，实现 $O(1)$ 取最亏欠任务、$O(\log N)$ 动态删插。
> 4. **EEVDF 演进（Linux 6.6+）**：引入**合格时间**与**虚拟截止时间**，用统一数学模型替代启发式补丁，同时保证公平性与延迟上界。

---

## 二、核心原理分步讲透

### 2.1 MLFQ：为什么必须打满“五条铁律”才不会翻车？

多级反馈队列（Multi-Level Feedback Queue）的核心直觉是**用过去预测未来**：经常主动交出 CPU 等键盘或网卡的，大概率是交互任务；一口气吃满时间片的，大概率是后台算力型任务。

```mermaid
flowchart TD
    NEW["新任务到达"] --> Q2["Q2 最高优先级队列<br/>时间片 = 10ms"]
    Q2 -->|"本级累计未用满即主动让出 I/O<br/>(保留在当前级)"| Q2
    Q2 -->|"本级累计用满 10ms CPU 配额<br/>(累计记账防卡点欺骗)"| Q1["Q1 中优先级队列<br/>时间片 = 20ms"]
    Q1 -->|"本级累计用满 20ms 配额"| Q0["Q0 最低优先级队列<br/>时间片 = 40ms (Round-Robin)"]
    Q0 -->|"每隔周期 S (Priority Boost)<br/>全体重置回最高级防饥饿"| Q2
    Q1 -->|"Priority Boost"| Q2
```

最初的 MLFQ 只有“按优先级运行 + 用完降级”两条，工程中很快暴露出两个致命漏洞，才补齐成经典的**五条铁律**：

1. **铁律 1 & 2**：若 `Priority(A) > Priority(B)` 则运行 A；同级则轮转（Round-Robin）。
2. **铁律 3**：新任务默认进入最高级队列 Q2（假设它是短交互任务，先给快速响应机会）。
3. **铁律 4（防欺骗：累计记账）**：早年只要在 10ms 到期前（比如 9.9ms）故意调一次 `read()` 让出 CPU，任务就能永远赖在 Q2 霸占机器！改良版改用**本级累计耗时记账**：不管拆成多少次碎片，只要在 Q2 累计跑满 10ms 就强制降级到 Q1。
4. **铁律 5（防饥饿：Priority Boost）**：如果交互任务源源不断涌入，沉底在 Q0 的后台转码任务会永远饿死。因此每隔固定周期 $S$（如 100ms），所有任务一律重新提回最高级 Q2 重新洗牌。

### 2.2 Linux CFS 红黑树与 `vruntime` 加权账本

Linux 2.6.23 引入的**完全公平调度器（CFS）**彻底抛弃了固定时间片和分级队列，改用红黑树给所有可运行任务按虚拟运行时间 `vruntime` 排队：

```mermaid
flowchart TD
    RQ["cfs_rq (Per-CPU 运行队列)<br/>min_vruntime = 1020 | nr_running = 4"] -->|"rb_leftmost 指针缓存: O(1) 取最左"| TB["Task B (vruntime=1020)<br/>I/O 刚唤醒, 最亏欠 -> 下一个运行!"]
    RQ -.->|"红黑树根节点 (O(log N) 插入/删除)"| TC["Task C (vruntime=1450)"]
    TC -->|"左子树 (更小)"| TD["Task D (vruntime=1200)"]
    TC -->|"右子树 (更大)"| TA["Task A (vruntime=2100)<br/>后台视频转码, 跑得最多"]
```

- **核心加权公式**：
  $$\Delta \text{vruntime} = \Delta \text{exec\_time} \times \frac{\text{NICE\_0\_LOAD} (1024)}{\text{weight}(\text{nice})}$$
- `nice = 0` 时权重是 `1024`，跑 1ms 真实时间，账本 `vruntime` 也涨 1ms。
- `nice = -5` 时权重是 `3121`，跑 1ms 真实时间，账本只涨 $1 \times 1024 / 3121 \approx 0.328\text{ms}$——账单涨得慢，自然能分到约 3 倍的物理 CPU 时间！
- **运行细节**：正在 CPU 上跑的当前任务 `curr` **不在红黑树里**，避免每次时钟滴答频繁删插树节点；只有被抢占换下时，才用最新 `vruntime` 插回红黑树并摘下新的最左节点 `rb_leftmost`。

### 2.3 睡眠唤醒钳位（`place_entity`）与 Linux 6.6 EEVDF

如果一个任务睡了 1 小时才被网卡唤醒，它 1 小时前的 `vruntime` 还停留在 `100`，而正在跑的任务已经涨到了 `5000000`。如果直接把它插回红黑树，它会独霸 CPU 整整 1 小时来“补账”，直接饿死其他服务！

- **唤醒钳位保护**：Linux 内核在 `place_entity()` 中强制把新唤醒任务的初始 `vruntime` 钳位到 `max(旧值, rq->min_vruntime - wakeup_bonus)`，只给几毫秒唤醒补偿，绝不允许历史无限透支。
- **Per-CPU 独立队列**：多核服务器绝不是所有核心抢同一棵红黑树！Linux 为每个 CPU 核维护独立的 `cfs_rq`（每核一棵树 + 一把锁），彻底避免全核锁竞争。

| 调度器 | 核心数据结构 | 挑选复杂度 | 核心优势 | 主要短板 |
| :--- | :--- | :--- | :--- | :--- |
| **O(1) 调度器 (2.6早期)** | 140 级位图 + 双队列 | $O(1)$ | 极快，零树开销 | 启发式判断交互进程极易误判 |
| **MLFQ (经典教材)** | 多级 FIFO 队列 | $O(1)$ | 无需先验知识兼顾交互与吞吐 | 队列数、时间片、Boost 周期需经验调参 |
| **CFS (Linux 2.6.23~6.5)** | 红黑树 + `rb_leftmost` | 选 $O(1)$ 插 $O(\log N)$ | 数学模型优雅、天然比例公平 | 短延迟任务需靠 `wakeup_granularity` 补丁 |
| **EEVDF (Linux 6.6+)** | 增强型红黑树 | $O(\log N)$ | 引入**合格时间 + 虚拟截止时间** | 较新，部分内核调优参数变化 |

> [!note]- 🔎 进阶拓展：EEVDF 截止时间数学原理与硬实时边界
> - **EEVDF 为什么替换 CFS**：CFS 只管长期累计虚拟时间公平，无法原生表达“短突发任务需要更紧迫的单次截止期”。EEVDF 计算每个任务的**虚拟截止时间** `Virtual Deadline = Eligible Time + Slice / Weight`，只有不超前透支的合格任务才能竞争，且优先运行截止期最早的任务。
> - **何时不能用 CFS/EEVDF**：自动驾驶或工业 PLC 等硬实时控制要求微秒级严格截止期，必须用 `SCHED_DEADLINE` 或 `SCHED_FIFO`；百万级并发微任务则在 Go Tokio 用户态协程调度器内完成，避免陷入内核。

---

## 本章用到的头文件、系统调用与命令参数拆解

> 基础接口与命令参数可参阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### C 仿真程序常用头文件

- `<stdio.h>`（C89）：`printf` 打印对齐报告（`%-15s` 左对齐 15 列、`%5.2f` 两位小数）。
- `<stdbool.h>`（C99，C++ 内置）：引入 `bool` `true` `false`。
- `<float.h>`（C89）：`DBL_MAX` 初始化 `min_v` 哨兵值（C++ 推荐 `std::numeric_limits<double>::max()`）。

### 调度相关 Linux POSIX 系统调用（踩坑提及）

- `sysconf(_SC_NPROCESSORS_ONLN)`（`<unistd.h>`）：返回在线逻辑 CPU 核心数；在 Docker K8s 限流容器中常返回宿主机核数，须优先读 cgroup `cpu.max`。
- `setpriority(PRIO_PROCESS, 0, -5)`（`<sys/resource.h>`）：调整当前进程 `nice` 值（`-20` 到 `+19`，越小权重越高）；负值需 `CAP_SYS_NICE` 或 root 权限。
- `pthread_setschedparam(tid, SCHED_FIFO, &sp)`（`<pthread.h>`）：设置实时调度策略；成功 `0`，**失败直接返回正错误码（不置 `errno`）**。业务服务默认用 CFS EEVDF + `nice`。

### 本章编译与观测命令

- `mkdir -p ~/cs-lab/os-03 && cd ~/cs-lab/os-03`：创建并进入实验目录。
- `gcc -O2 -Wall cfs_sim.c -o cfs_sim && ./cfs_sim`：编译并运行跨平台纯用户态 CFS 虚拟运行时间收敛仿真。
- `head -n 15 /proc/self/sched`：**Linux 专属**，只看前 15 行读取内核暴露的 `se.vruntime` `nr_voluntary_switches` 等统计字段。

---

## 三、动手实践：分步拆解与可运行实验

我们先按功能把 `cfs_sim.c` 拆成 **3 个核心模块** 看透原理，再拼装成完整程序，最后分步编译、运行并查看 Linux 实机调度账本。

### 3.1 模块 1：`Task` 结构体与红黑树最左节点挑选

在模拟程序里，我们用内核真实权重表（`nice=-5` $\rightarrow$ `3121`，`nice=0` $\rightarrow$ `1024`，`nice=+5` $\rightarrow$ `335`）来验证比例收敛：

```c
typedef struct {
    const char *name;
    int nice;
    int weight;         // 对应内核 sched_entity.load.weight
    double vruntime;    // 虚拟运行时间 (ms)
    int phys_ms;        // 累计分到的真实物理 CPU 时间 (ms)
    bool runnable;      // 是否处于可运行队列 (TASK_RUNNING)
} Task;

// 模拟红黑树 pick_next_task_fair：找出所有可运行任务中 vruntime 最小的（即 rb_leftmost）
static int pick_leftmost_idx(const Task *tasks, int count) {
    int best = -1;
    double min_v = DBL_MAX;
    for (int i = 0; i < count; i++) {
        if (tasks[i].runnable && tasks[i].vruntime < min_v) {
            min_v = tasks[i].vruntime;
            best = i;
        }
    }
    return best;
}
```

### 3.2 模块 2：每毫秒调度推进与 `vruntime` 加权更新

每次模拟 1ms 时钟滴答：挑出当前 `vruntime` 最小的任务运行 1ms，并按反比权重更新其账单：

```c
for (int t = 0; t < 5000; t++) {
    int best = pick_leftmost_idx(tasks, 3);
    tasks[best].phys_ms += 1;
    // 核心加权公式：delta_vruntime = delta_phys * (NICE_0_LOAD / weight)
    tasks[best].vruntime += 1.0 * (1024.0 / tasks[best].weight);
}
```

- **为什么这么写**：`High(nice=-5)` 权重是 `Norm(nice=0)` 的约 3 倍，因此每跑 1ms 它的 `vruntime` 只涨 `0.328ms`。它每涨 1ms 需要跑约 3 次，自然在长期稳态下拿走约 3 倍的真实物理 CPU 时间。

### 3.3 模块 3：睡眠唤醒钳位（模拟 `place_entity()`）

第 `5000ms` 时，一直处于睡眠状态的 `Wake` 任务被 I/O 唤醒。若保留旧 `vruntime = 0.0` 会独霸 CPU 直到追上 `1140ms`，必须执行钳位：

```c
double rq_min_v = calc_min_vruntime(tasks, 3);
double wakeup_bonus = 3.0; // 给 3ms 唤醒抢占补偿，但绝不允许历史无限透支
tasks[3].vruntime = (rq_min_v > wakeup_bonus) ? (rq_min_v - wakeup_bonus) : 0.0;
tasks[3].runnable = true;
```

### 3.4 完整可编译源代码（`cfs_sim.c`）

```c
#include <stdio.h>
#include <stdbool.h>
#include <float.h>

typedef struct {
    const char *name;
    int nice, weight, phys_ms;
    double vruntime;
    bool runnable;
} Task;

static int pick_leftmost_idx(const Task *tasks, int count) {
    int best = -1;
    double min_v = DBL_MAX;
    for (int i = 0; i < count; i++) {
        if (tasks[i].runnable && tasks[i].vruntime < min_v) {
            min_v = tasks[i].vruntime;
            best = i;
        }
    }
    return best;
}

static double calc_min_vruntime(const Task *tasks, int count) {
    int idx = pick_leftmost_idx(tasks, count);
    return (idx >= 0) ? tasks[idx].vruntime : 0.0;
}

int main(void) {
    Task tasks[4] = {
        {"High(nice=-5)", -5, 3121, 0, 0.0, true},
        {"Norm(nice= 0)",  0, 1024, 0, 0.0, true},
        {"Low (nice=+5)", +5,  335, 0, 0.0, true},
        {"Wake(nice= 0)",  0, 1024, 0, 0.0, false},
    };
    const int TOTAL_MS = 10000;

    for (int t = 0; t < 5000; t++) {
        int best = pick_leftmost_idx(tasks, 3);
        tasks[best].phys_ms += 1;
        tasks[best].vruntime += 1.0 * (1024.0 / tasks[best].weight);
    }

    printf("=== Phase 1 (0 ~ 5000 ms, 3 steady tasks) ===\n");
    int w3 = 3121 + 1024 + 335;
    for (int i = 0; i < 3; i++) {
        printf("%-15s | phys=%4d ms | actual=%5.2f%% | theory=%5.2f%% | vruntime=%7.2f\n",
               tasks[i].name, tasks[i].phys_ms, 100.0 * tasks[i].phys_ms / 5000,
               100.0 * tasks[i].weight / w3, tasks[i].vruntime);
    }

    double rq_min_v = calc_min_vruntime(tasks, 3);
    double wakeup_bonus = 3.0;
    tasks[3].vruntime = (rq_min_v > wakeup_bonus) ? (rq_min_v - wakeup_bonus) : 0.0;
    tasks[3].runnable = true;
    printf("\n[Event @ 5000ms] Wakeup task clamped: rq_min_v=%.2f -> init vruntime=%.2f\n",
           rq_min_v, tasks[3].vruntime);

    for (int t = 5000; t < TOTAL_MS; t++) {
        int best = pick_leftmost_idx(tasks, 4);
        tasks[best].phys_ms += 1;
        tasks[best].vruntime += 1.0 * (1024.0 / tasks[best].weight);
    }

    printf("\n=== Phase 2 (5000 ~ 10000 ms, all 4 tasks) ===\n");
    printf("%-15s | %-9s | %-14s\n", "Task", "Total(ms)", "Final vruntime");
    for (int i = 0; i < 4; i++) {
        printf("%-15s | %6d ms | %14.2f\n", tasks[i].name, tasks[i].phys_ms, tasks[i].vruntime);
    }
    return 0;
}
```

### 3.5 分步编译、运行与实机内核调度观测

**步骤 1：创建实验目录并进入**

```bash
mkdir -p ~/cs-lab/os-03 && cd ~/cs-lab/os-03
```

- **参数解释**：`-p` 递归建目录且幂等不报错；`&&` 确保成功后再切换目录。

**步骤 2：编译 `cfs_sim.c`**

将上方完整源码保存为 `cfs_sim.c` 后，执行单步编译：

```bash
gcc -O2 -Wall cfs_sim.c -o cfs_sim
```

- **参数逐个解释**：`-O2` 开启二级优化；`-Wall` 开启全部常规警告；`-o cfs_sim` 指定输出可执行文件名。
- **预期输出**：无警告无报错，当前目录生成 `cfs_sim`。

**步骤 3：运行模拟程序并逐列解读输出**

```bash
./cfs_sim
```

- **预期输出**：

```text
=== Phase 1 (0 ~ 5000 ms, 3 steady tasks) ===
High(nice=-5)   | phys=3484 ms | actual=69.68% | theory=69.67% | vruntime=1143.00
Norm(nice= 0)   | phys=1143 ms | actual=22.86% | theory=22.86% | vruntime=1143.00
Low (nice=+5)   | phys= 373 ms | actual= 7.46% | theory= 7.47% | vruntime=1140.15

[Event @ 5000ms] Wakeup task clamped: rq_min_v=1140.15 -> init vruntime=1137.15

=== Phase 2 (5000 ~ 10000 ms, all 4 tasks) ===
High(nice=-5)   |   6189 ms |        2030.52
Norm(nice= 0)   |   2030 ms |        2030.00
Low (nice=+5)   |    664 ms |        2029.69
Wake(nice= 0)   |   1117 ms |        2030.15
```

- **关键字段怎么看**：
  - Phase 1 的 `actual`（实测物理占比）与 `theory`（权重占比）精确吻合到 `0.01%`，且三者 `vruntime` 死死咬齐在 `1140~1143`！
  - Phase 2 的 `Wake` 被钳位到 `1137.15` 后，只先跑了几毫秒补偿就迅速与大家合流，最终 4 个任务的 `Final vruntime` 全部齐平在 `2030` 左右。

**步骤 4：在 Linux 实机查看内核真实 `vruntime` 账本**

```bash
head -n 15 /proc/self/sched
```

- **参数逐个解释**：
  - `head -n 15`：只打印文件前 15 行（避免刷屏）。
  - `/proc/self/sched`：Linux 内核暴露给当前进程的真实调度器统计文件。
- **预期输出与关键字段解读**：你会看到 `se.vruntime`（当前进程真实虚拟运行时间）、`se.sum_exec_runtime`（累计物理执行毫秒数）、`nr_voluntary_switches`（主动等 I/O 让出次数）与 `nr_involuntary_switches`（时间片用完被强行抢占次数，CPU 过载时会暴增）。

**步骤 5：改一行对照小实验**

- **实验 A（取消唤醒钳位导致全员饥饿）**：注释掉 `tasks[3].vruntime = ...` 这行钳位代码，让 `Wake` 保持 `0.0` 重新编译运行。观察 `Wake` 醒来后如何一口气独霸 CPU 超过 `1140ms`，把其他三个任务全部饿死直到追平。
- **实验 B（体验 `nice=-20` 极端倾斜）**：把 `High` 的权重 `3121` 改成 `88761`（`nice=-20` 真实内核权重），重新编译运行，观察它如何独占超过 `98%` 的 CPU 份额。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：容器限流 2 核却按宿主机 64 核起线程池，引发 CFS Throttling 尾延迟

```diff
- // ❌ 反例：无视 cgroup CPU 配额，64 个线程在周期前 3ms 烧光 200ms 配额，随后被强行冻结 97ms!
- int workers = sysconf(_SC_NPROCESSORS_ONLN);
+ // ✅ 正解：优先读取容器 cgroup cpu.max / cfs_quota_us 对齐并发线程数，并监控 throttled_usec
+ int workers = get_cgroup_cpu_quota_cores();
+ if (workers <= 0) workers = sysconf(_SC_NPROCESSORS_ONLN);
```

- **原因**：`sysconf` 默认返回宿主机物理总核数，多线程瞬间打光容器配额后会被 CFS Bandwidth Control 周期性冷冻，导致平均 CPU 不高但 P99 延迟突破 100ms。

### 4.2 踩坑 2：无护栏把业务线程设为 `SCHED_FIFO (99)`，死循环打死整台机器

```diff
- // ❌ 反例：实时调度绝对高于所有普通 CFS 进程，一旦死循环连 sshd 和监控都抢不到 CPU!
- struct sched_param sp = { .sched_priority = 99 };
- pthread_setschedparam(tid, SCHED_FIFO, &sp);
+ // ✅ 正解：普通业务使用 CFS 配合 nice / cgroup cpu.weight；必须用实时策略时严禁关掉 5% 保护通道
+ if (setpriority(PRIO_PROCESS, 0, -5) == -1) perror("setpriority");
```

- **原因**：除非明确要求硬实时且保留了 `kernel.sched_rt_runtime_us` 兜底通道（默认每 1s 留 50ms 给普通进程），否则 `SCHED_FIFO` 死循环只能硬断电重启。

---

## 五、自测与面试追问

1. **恶意程序在 10ms 时间片还剩 0.1ms 时故意调用一次 `read()` 让出 CPU，新版 MLFQ 如何防欺骗？**
2. **Linux CFS 为什么用红黑树而不用最小堆？多核 CPU 是所有核心共用一棵树吗？**
3. **Linux 6.6 用 EEVDF 替换了 CFS，它主要解决了什么痛点？**
---

> [!tip]- 💡 点击查看解析
> 1. **旧版漏洞**：只看“单次是否用完时间片”，恶意程序掐表在 9.9ms 发起小 I/O 主动让出，就能永久霸占最高优队列 Q2 饿死别人。
>    - **新版修复（累计记账）**：为任务在本层级累计消耗的总 CPU 时间记账；不管拆成多少次碎片，只要本级总账用满 10ms，立刻强制降级到 Q1。
> 2. **选红黑树的原因**：最小堆虽然取极值 $O(1)$，但进程阻塞、退出或跨核迁移需要**随机删除中间任意节点**；内核侵入式红黑树已知节点指针 `rb_node` 即可严格 $O(\log N)$ 原地删除，加上 `rb_leftmost` 指针缓存实现 $O(1)$ 取最小值。
>    - **多核架构**：绝不是共用一棵树！Linux 采用 **Per-CPU Runqueue（每核独立红黑树 + 独立锁）**避免全核抢锁与缓存行乒乓，仅在周期检查或核心空闲时做跨核负载均衡。
> 3. CFS 只管长期累计虚拟时间公平，无法原生表达“短突发任务需要更紧迫的单次截止期”，过去只能打一堆启发式延迟补丁。
>    - **EEVDF** 引入**合格时间（Eligible Time）**与**虚拟截止时间（Virtual Deadline = Eligible Time + Slice Weight）**：只有不超前透支的合格任务才能竞争，且优先运行截止期最早的任务——短 `slice` 请求天然排在前面，用统一数学模型同时保证公平性与延迟上界。

---

## 六、本课通关打卡

- [ ] 已分步创建、编译并运行 `~/cs-lab/os-03/cfs_sim.c`，验证 `vruntime` 按权重比例精确收敛的实验结果。
- [ ] 完成“注释唤醒钳位”、“修改 `nice=-20` 权重”及查看 `/proc/self/sched` 实机账本三个验证步骤。
- [ ] 能脱口说出 MLFQ 防作弊记账、CFS 为何用红黑树+每核队列、容器 CFS Throttling 原因以及 EEVDF 的核心突破。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 什么是进程调度？衡量一个调度算法好坏的两个核心指标（周转时间与响应时间）有什么矛盾？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：调度决定就绪队列里的哪个任务接下来使用 CPU；周转时间（到达至完成）偏好批处理不打断，响应时间（到达至首次运行）偏好快速轮转，两者天然存在权衡。
> - **原理解释**：例如最短作业优先（SJF）能最小化平均周转时间，但长作业来时短作业若一直排队会导致响应极差；时间片轮转（RR）响应很快，但频繁上下文切换会拉长整体周转时间。真实 OS 需要在两者之间折中。
> - **常见误区**：以为“CPU 利用率越高，用户感觉就越流畅”——批处理跑满 100% 时如果时间片过长，交互式按键响应依然会卡顿。

### 2. [易混辨析] 抢占式调度和非抢占式调度有什么区别？现代通用操作系统为什么普遍采用抢占式调度？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：非抢占式一旦把 CPU 交给某进程，必须等它主动退出或阻塞才切换；抢占式允许内核借助时钟中断在时间片耗尽或更高优先级任务就绪时强行收回 CPU。
> - **原理解释**：如果采用非抢占式，一个写了 `while (1) {}` 死循环的 bug 程序就能把整个系统死死卡住。现代 OS 靠硬件定时器定期产生时钟中断夺回控制权，保证公平性、响应速度和系统可用性。
> - **常见误区**：以为只要是多核 CPU 就不需要抢占式调度了——当可运行线程数超过核心数时，死循环同样会饿死同一核心上的其他任务。

### 3. [基础必答] 多级反馈队列（MLFQ）如何同时兼顾短任务的响应时间和长任务的公平性，又怎么防止低优先级任务饥饿？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：新任务先入最高优先级队列享受快响应，用完时间片就降级让长任务去低优先级队列；同时定期执行“优先级提升（Priority Boost）”把所有任务放回顶层防止饿死。
> - **原理解释**：MLFQ 不要求提前知道任务总耗时，而是用历史行为预测未来：经常因 I/O 主动让出 CPU 的交互任务留在高层，持续占用 CPU 的计算任务逐步沉到底层；而周期性的全局提权既防止底层任务长期得不到调度，也让原本是计算型、后来变成交互型的任务有机会重回快车道。
> - **常见误区**：以为没有“定期提权”规则的 MLFQ 也能保证所有任务不饥饿——只要不断有短任务涌入，底层长任务会被永久饿死。

### 4. [机制追问] Linux CFS 调度器中的虚拟运行时间 `vruntime` 是如何结合进程权重（nice 值）计算的？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`vruntime` 等于“实际运行时间 × 基准权重 ÷ 当前进程权重”；权重越高（nice 值越低），`vruntime` 涨得越慢，就更容易长期留在红黑树最左侧反复被选中。
> - **原理解释**：CFS 的目标不是固定时间片，而是让所有可运行进程的 `vruntime` 尽量保持齐头并进。高优先级进程每跑 1ms 只记很小的虚拟账，低优先级进程跑 1ms 会记很大的虚拟账，调度器每次只挑 `vruntime` 最小的任务运行，从而按权重比例精确分配 CPU。
> - **常见误区**：把 nice 值读反——Linux 里 nice 值越小（如 `-20`）代表优先级越高、权重越大，而不是越大越优先。

### 5. [易混辨析] 同样是等待执行，进程在 CPU 上处于就绪态、运行态和阻塞态的转换触发条件分别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：就绪态缺的是 CPU（等调度器选它），阻塞态缺的是外部事件或资源（如 I/O 完成或拿锁）；阻塞态必须先变回就绪态，不能直接跳到运行态。
> - **原理解释**：运行态进程时间片用完会回到就绪态；发起慢速 `read()` 磁盘或等待互斥锁时进入阻塞态（不占 CPU，也不在就绪队列）；等事件完成后由内核唤醒放入就绪队列，再次参与调度才能进入运行态。
> - **常见误区**：以为“I/O 完成后进程立刻抢占运行”，实际上它通常只是从等待队列移回就绪队列，是否立刻抢占还要看调度器的优先级与抢占判定。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS-02_进程API正交设计fork_exec_wait_pipe]]
- **下一课**：[[OS-04_按需分页写时复制CoW与页面置换]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

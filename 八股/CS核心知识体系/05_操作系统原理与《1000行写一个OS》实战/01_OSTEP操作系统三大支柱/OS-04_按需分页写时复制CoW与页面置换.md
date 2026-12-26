---
id: OS-04
title: 按需分页、写时复制 CoW 与页面置换
aliases:
  - OS-04
  - 写时复制CoW
  - 缺页异常与页面置换
module: 05_操作系统原理与《1000行写一个OS》实战/01_OSTEP操作系统三大支柱
source_books:
  - "《Operating Systems: Three Easy Pieces (OSTEP)》Ch.18-22 Virtual Memory"
  - "《深入理解计算机系统 (CS:APP)》Ch.9 虚拟内存"
prerequisites:
  - "[[OS-01_受限直接执行用户态与内核态切换]]"
  - "[[OS-02_进程API正交设计fork_exec_wait_pipe]]"
status: todo
estimated_minutes: 45
tags:
  - OS
  - OSTEP
  - 虚拟内存
  - PageFault
  - CoW
  - LRU
---

# OS-04：按需分页、写时复制 CoW 与页面置换

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底搞懂为什么 `malloc(1GB)` 不立刻消耗物理内存、`fork()` 如何毫秒级克隆大进程，以及内存吃紧时内核如何用近似 LRU 淘汰冷页。
> - **上一课**：[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]] ｜ **下一课**：[[OS-05_并发原语CAS自旋锁互斥锁与信号量]]
> - **跨学科联动**：[[OS1K-05_物理页分配器与Sv32两级页表映射]] | [[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

如果操作系统采用“申请多少内存就立刻分配多少物理页框、创建子进程就全量拷贝内存”的老实做法，现代服务器会在几秒内瘫痪。

- **痛点 1（空间虚高与浪费）**：200 个服务进程各 `mmap` 2GB 预留缓冲区，虚拟总量高达 400GB，但 80% 区域可能永远不被访问；若提前配齐物理页，16GB 机器直接 OOM。
- **痛点 2（`fork` 启动冻结）**：一个 8GB 的 Redis 实例执行 `fork()` 做快照，若全量 `memcpy` 8GB 内存会卡死主线程 500ms 以上；而 Shell 执行 `fork()` 后紧接着 `execve()` 会把旧内存全扔掉，提前拷贝纯粹白干。
- **痛点 3（物理内存有限）**：多进程并发时活跃页面总和可能逼近物理内存上限，若没有科学的冷页淘汰机制，热点数据会被反复踢出，系统陷入磁盘狂刷的“颠簸”状态。

因此，现代操作系统把虚拟内存玩成了**“先记账承诺，用到再兑现”**：

- **按需分页（Demand Paging）**：像进餐厅先占桌（记在内核 `VMA` 账本上），后厨先不上菜；等你真动筷子（首次读写）触发缺页异常，才现场分配并清零 1 个 4KB 物理页。
- **写时复制（Copy-on-Write, CoW）**：`fork()` 时只给父子进程发同一份讲义的“只读权限”；谁只看不改就一直共享，谁先落笔写某页，才单独复印那 **1 页** 给自己改。

> [!summary] ⚡ 核心结论
> 1. **虚拟承诺 vs 物理兑现**：`malloc()` `mmap()` 只在内核 `VMA` 划出地址范围，不填页表；首次触碰才触发 **Page Fault** 分配物理页框。
> 2. **CoW 靠硬件只读拦截**：`fork()` 复制页表后把可写页表项 `W` 位清零；谁写谁触发异常，物理页引用计数 `> 1` 才拷贝新页，`== 1` 直接恢复 `W=1`。
> 3. **次缺页 vs 主缺页差十万倍**：纯内存就能解决（零页分配、CoW）叫 **Minor Fault（微秒级）**；要从磁盘 Swap 读回的叫 **Major Fault（毫秒级）**。
> 4. **工程不用精确 LRU**：每次访存都进内核改链表代价不可接受，工程改用 **Clock（二次机会）** 或 **Linux 双链表 LRU** 抗扫盘污染。

---

## 二、核心原理分步讲透

### 2.1 按需分页：一次缺页异常（Page Fault）的 5 步救火流程

当 CPU 访问一个虚拟地址 `VA` 时，硬件 MMU 会先查 TLB 与多级页表。如果页表项（PTE）的 `Valid/Present` 位为 `0`，或者权限不匹配（如往只读页写数据），就会立刻触发 **Page Fault**。

```mermaid
flowchart TD
    ACC["CPU 访问虚拟地址 VA"] --> MMU{"MMU 查 TLB 与页表"}
    MMU -->|"Valid=1 且权限匹配"| HIT["直接读写物理内存 (纳秒级)"]
    MMU -->|"Valid=0 或 写只读页"| PF["触发 Page Fault\n硬件保存现场并陷入内核 do_page_fault()"]
    PF --> VMA{"查内核 VMA 账本: VA 合法吗?"}
    VMA -->|"不在任何 VMA 或越权写代码段"| SEGV["发送 SIGSEGV\n进程崩溃 (Segmentation Fault)"]
    VMA -->|"合法: 匿名页首次触碰 (Valid=0)"| ZERO["分配 4KB 物理零页\n回填 PTE (Valid=1, W=1) 并刷 TLB"]
    VMA -->|"合法: CoW 只读页被写 (Valid=1, W=0)"| COW["查物理页 refcount\n>1 则拷贝新页; 置 W=1 并刷 TLB"]
    VMA -->|"合法: 已被换出到磁盘 Swap"| SWAP["主缺页: 进程阻塞等磁盘读回\n完成后回填 PTE"]
    ZERO --> RETRY["iretq / sret 返回用户态\n重新执行刚才失败的那条指令"]
    COW --> RETRY
    SWAP --> RETRY
```

整套救火流程分为严密的 5 步：

1. **硬件拦截并记录现场**：MMU 发现 `Valid=0` 或违背写权限，立即中止当前指令，把出错的虚拟地址 `VA` 存入专用控制寄存器，然后通过异常向量陷入内核 `do_page_fault()`。
2. **查内核 VMA 账本判身份**：内核用 `VA` 去当前进程的红黑树 `mm_struct->mmap`（记录所有合法 `VMA` 区间）里查找；若找不到，说明是野指针越界，直接发 `SIGSEGV` 杀掉进程。
3. **区分三种合法缺页原因**：如果 `VA` 落在合法 `VMA` 内，内核检查是“首次触碰的匿名页”、“`VMA` 可写但 PTE 被临时设为只读的 CoW 页”，还是“PTE 里存着磁盘偏移量的已换出 Swap 页”。
4. **分配 拷贝并回填页表**：若是首次触碰，向伙伴系统申请 1 个 4KB 空闲物理页并清零（防泄露上一个进程的数据），把物理页号填入 PTE 置 `Valid=1`，刷新本核 TLB。
5. **返回用户态重执行原指令**：执行 `iretq`（x86）或 `sret`（RISC-V）回到用户态，**CPU 会重新执行刚才触发异常的那同一条访存指令**；这一次 TLB/页表命中，指令无感成功通过。

### 2.2 写时复制（CoW）：`fork()` 后父子进程页表如何动态分裂

`fork()` 并不会拷贝数据页，而是只复制一份轻量页表，然后把父子双方所有可写页的 PTE 硬件写权限位 `W` 都改成 `0`（只读），同时把对应物理页的引用计数 `refcount` 加 1。

| 阶段 | Parent PTE（VA `0x4000`） | Child PTE（VA `0x4000`） | 物理页框状态 |
| :--- | :--- | :--- | :--- |
| **1. `fork()` 刚完成** | `PFN=7, V=1, W=0`（只读） | `PFN=7, V=1, W=0`（只读） | `Frame #7` 存 `"Hello"`，`refcount = 2` |
| **2. 子进程只读 `buf[0]`** | 不变 | 不变（读权限匹配，0 缺页） | `Frame #7` 仍共享，`refcount = 2` |
| **3. 子进程写入 `'W'`** | `PFN=7, V=1, W=0`（不变） | `PFN=9, V=1, W=1`（新物理页） | `Frame #7` 降为 `refcount=1`；`Frame #9` 存 `"World"` |
| **4. 父进程随后写入** | `PFN=7, V=1, W=1`（免拷贝提权） | 不变 | 内核见 `refcount == 1`，零拷贝直接恢复 `W=1` |

注意看第 4 步的精妙之处：子进程拿走新页后，原页 `Frame #7` 的 `refcount` 已经降回 `1`；当父进程随后写入时，内核发现它是“独生子女”，**无需再拷贝一次 4KB**，直接把 `W` 位改回 `1` 即可。

### 2.3 页面置换：为什么不用精确 LRU，Linux 双链表怎么抗扫盘？

当可用物理页框跌破水线时，内核线程 `kswapd` 必须挑出冷页换出到 Swap（或直接丢弃干净的文件页）。为什么教科书讲的“精确 LRU”在工程上几乎没人用？

- **精确 LRU 的致命开销**：要做到“每次访问都把该页移到链表头”，必须在每一次内存读写时拦截并修改链表指针——现代 CPU 访存是纳秒级且全由硬件 MMU 完成，根本不通知软件，做不到也扛不住。
- **Clock（二次机会）算法**：硬件 MMU 在每次访问某页时，顺手把该 PTE 的 `A`（Accessed）硬件位自动置 `1`。内核扫描环形时钟表盘：遇到 `A=1` 就清零给它“第二次机会”继续走；遇到 `A=0` 说明一整轮没人碰过，直接淘汰。
- **Linux Active Inactive 双链表 LRU**：单链表 LRU 或标准 Clock 有个软肋——如果运维运行 `grep -r` 顺序扫一个 50GB 冷文件，只读 1 次的冷页会占满表头，把数据库真正的热数据全挤出去（**缓存污染**）。

Linux 的解法是设置两条链表：**新读入的页一律先放在 `Inactive` 链表**，只有当它在被淘汰前**再次被访问到**，才会被晋升到 `Active` 链表；一次性扫盘的冷数据永远进不了 `Active`，热工作集安然无恙。

| 算法 | 核心做法 | 硬件依赖 | 工程评价 |
| :--- | :--- | :--- | :--- |
| **OPT（最优）** | 淘汰未来最久不用的页 | 需预知未来 | 仅作理论天花板标尺 |
| **FIFO** | 先进先出队列淘汰 | 无 | 存在 **Belady 异常**（内存加大缺页反而变多） |
| **精确 LRU** | 每次访存都移到链表头 | 无 | 访存不进内核，软件无法零开销维护 |
| **Clock 二次机会** | 环形指针扫 PTE `A` 位：`1` 清 `0`，`0` 淘汰 | MMU 置位 `A` 位 | 低开销近似 LRU，经典 OS 标配 |
| **Linux 双链表 LRU** | 新页进 `Inactive`，二次访问才晋升 `Active` | `A` 位 + `PG_referenced` | 抗**一次性顺序大文件扫描**污染缓存 |

### 2.4 渐进心算：4 字节教学页与进程 线程共享视图

进入真实的 4KB Linux 页表实验前，可以先用 **4 字节一页** 的小算术把虚拟地址切分和“进程隔离 vs 同空间共享”分两步走通：

| 虚拟地址 | 整除 4 选页号 | 除以 4 取余选页内偏移 | 示例映射状态（仅映射页 1） |
| :--- | :--- | :--- | :--- |
| `6` | `1` | `2` | 可访问，取该页第 3 个元素 |
| `7` | `1` | `3` | 可访问，仍在页 1 内 |
| `8` | `2` | `0` | 尚未登记页 2，模型 `map::at` 抛异常 |

- **第一步（进程隔离与 CoW）**：父表页 1 指向页对象 `P`（偏移 `2` 存 `'A'`）。`AddressSpace child = parent;` 只复制映射表，表项里的指针仍指向 `P`。当 `child` 写 `'B'` 到地址 `6` 时，先复制整页得 `Q`，将 `child` 表项指向 `Q`，再修改 `Q[2] = 'B'`，父表仍读到 `'A'`。
- **第二步（同进程共享视图）**：同一进程的线程共享全局区、堆与描述符表，各自有独立寄存器、调用栈和 TLS（**注意**：独立栈不等于拿有效指针不能被其他线程访问，前提是寿命与同步合法）。`AddressSpace& thread_view = parent;` 连表都不复制，经它写地址 `6` 会直接改 `parent`；但若页 2 仍与 `child` 共享，写地址 `9` 依然会先触发 CoW 分离 `parent` 与 `child`。

**预测**：另建页 2，在复制 `child` 前往地址 `9` 写入 `'X'`。当 `child` 改完地址 `6` 后，父子读地址 `9` 都是 `'X'`，能据此断定页 2 仍共享吗？

> [!question]- 分别检查值与身份
> 不能。两份独立副本也可以都存 `'X'`。必须再比较指针身份 `parent.pages.at(2) == child.pages.at(2)`：改地址 `6` 只触及页 1，因此页 2 指针应相等（仍共享），页 1 指针应不等（已分离）。

| 易混维度 | 概念 API A | 概念 API B | 核心差异与常见误区 |
| :--- | :--- | :--- | :--- |
| CPU/MMU 事件 | TLB 未命中（需查页表装入转换） | 缺页异常 非法访问信号 | 按需分配、文件页载入和 CoW 缺页可修复后继续；均不等于“切线程” |
| 内存映射标志 | `MAP_PRIVATE`（私有写时复制） | `MAP_SHARED`（更新对其他映射者可见） | `MAP_SHARED` 只给可见性，**不自动解决互斥、消息完整性或持久化** |
| 内存统计 | 虚拟分配大小（如 `malloc` 申请量） | 驻留物理内存量（RSS） | 按需分页下两者不等价，不能单凭申请大小推导 RSS |
| 智能指针语义 | `std::shared_ptr` 控制块引用计数安全 | 所指页内数据的并发读写安全 | 模型用 `shared_ptr` 仅表达共享关系；无锁并发写普通数据仍触发数据竞争 UB |
| 观测对象 | `cat /proc/$$/maps`（`$$` 是当前 shell PID） | 目标探针进程的实际 `maps` | `maps` 展示虚拟区域与 `p` `s` 权限，不直接列物理页号，不能靠虚拟地址相等证明共享物理页 |

**最低通关**：能画出父子两张页表及它们指向的页对象，并说明给同一张表取引用别名会怎样。

> [!note]- 🔎 进阶拓展：硬件故障寄存器 `CR2` `stval` 与 TLB Shootdown 细节
> 1. **故障地址寄存器**：x86-64 发生 Page Fault 时，硬件自动把触发异常的线性地址写入 `CR2` 寄存器，并把错误码压栈（第 0 位 `P` 表示页是否存在，第 1 位 `W` 表示是否由写操作引发）；RISC-V 则写入 `stval` 寄存器并在 `scause` 区分 Instruction Load Store Page Fault。
> 2. **CoW 时的跨核 TLB Shootdown**：`fork()` 把父进程 PTE 的 `W` 位清零后，如果父进程在其他 CPU 核上还有旧的 TLB 缓存（里面记着 `W=1`），父进程就会绕过只读保护直接改写共享页！因此内核修改父进程 PTE 后，必须向其他运行过该进程的 CPU 核发送核间中断（IPI）执行 **TLB Shootdown**（刷掉旧缓存）。
> 3. **内存颠簸（Thrashing）**：当所有活跃进程频繁访问的**工作集（Working Set）**总和超过物理内存时，A 换出 B 的热页 → B 触发 Major Fault 等磁盘读回并踢出 C 的热页 → 进程全部堵在 `D`（不可中断睡眠）状态，CPU 利用率暴跌而 `iowait` 飙升。

---

## 本章用到的头文件、系统调用与命令参数拆解

> 基础接口与命令参数可参阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]；`mmap` `getrusage` `sysconf` 详见 [[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]]。

### `mmap` `munmap` `mlock`（`<sys/mman.h>`，Linux POSIX）

- `mmap`：`PROT_READ` `PROT_WRITE` 权限，`MAP_PRIVATE` `MAP_ANONYMOUS` 匿名私有（`fd=-1`），`MAP_SHARED` 关闭 CoW，`MAP_POPULATE` 预分配消缺页。**失败返 `MAP_FAILED`（`(void*)-1`）而非 `NULL`**。
- `munmap` 释放映射（多线程触发跨核 TLB Shootdown）；`mlock` 锁物理页防 Swap（受 `RLIMIT_MEMLOCK` 限制）。

### `getrusage` `sysconf` 与 `fork` `_exit` `waitpid`

- `getrusage(RUSAGE_SELF, &ru)` 读 `ru_minflt` 次缺页与 `ru_majflt` 主缺页；`sysconf(_SC_PAGESIZE)` 动态取页大小。
- `fork()` 克隆页表并将可写页标只读（CoW）；`fork` 前务必 `fflush(stdout)` 防双倍打印；子进程用 `_exit(0)` 退场，父进程用 `waitpid` 回收。

### C++17 模拟实验 3 说明

使用 `<array>` `<map>` `<memory>` 的纯单线程模拟模型。**注意**：`std::shared_ptr::unique()` 在 C++17 已废弃、C++20 已彻底移除，不能用于多线程写安全判断。

### 本章编译与观测命令

- `mkdir -p ~/cs-lab/os04-cow && cd ~/cs-lab/os04-cow`：创建并进入实验目录。
- `cat << 'EOF' > file.c ... EOF`：Here-Document 写入文本，`'EOF'` 加单引号禁止 Shell 展开 `$` 与反斜杠。
- `gcc -O2 -Wall exp1_demand_paging.c -o exp1_demand_paging`：编译 C 实验程序。
- `sed -i 's/OLD/NEW/' file.c`：原地正则替换（macOS BSD `sed` 需写 `sed -i ''`）。
- `/usr/bin/time -v ./exp2_cow_fork`：写全路径调用 GNU time，`-v` 打印 RSS 与 Major Minor page faults 账单。
- `getconf PAGESIZE` 与 `ps -o pid,ppid,nlwp,comm -p <PID>`：查看真实页大小与指定 PID 线程数（`nlwp`）。

---

## 三、动手实践：分步拆解与可运行实验

下面我们把实验拆成**创建目录 $\rightarrow$ 实验 1（按需分页与 `MAP_POPULATE`）$\rightarrow$ 实验 2（CoW 写时复制与 `MAP_SHARED` 对照）**，每一步都只做一件事，确保每跑完一个短程序就立刻验证一个核心原理。

### 步骤 1：创建独立实验工作目录

先建立一个干净的实验目录并切换进去，避免临时文件污染其他目录：

```bash
mkdir -p ~/cs-lab/os04-cow && cd ~/cs-lab/os04-cow
```

- **命令与参数解释**：
  - `mkdir -p`：创建目录，`-p`（parents）表示父目录不存在时自动补建，且目录已存在时不报错。
  - `&&`：前一条命令退出码为 `0`（成功）时，才执行后一条 `cd` 切换目录。

### 实验 1：验证按需分页（`mmap` 零缺页 vs 逐页写触发缺页）

#### 1. 编写最小实验源码 `exp1_demand_paging.c`

这段 28 行的小程序只做两件事：先 `mmap` 32MB 匿名内存并统计缺页数，再以 `4KB` 为步长每页写 1 个字节并再次统计缺页数。

```bash
cat << 'EOF' > exp1_demand_paging.c
#include <stdio.h>
#include <unistd.h>
#include <sys/mman.h>
#include <sys/resource.h>

static long get_minflt(void) {
    struct rusage ru;
    getrusage(RUSAGE_SELF, &ru);
    return ru.ru_minflt; // 返回当前进程累计的次缺页数
}

int main(void) {
    long page_sz = sysconf(_SC_PAGESIZE); // 动态查询系统页大小（通常 4096）
    const size_t PAGES = 8192;
    const size_t BYTES = PAGES * (size_t)page_sz; // 8192 * 4KB = 32MB

    long f0 = get_minflt();
    char *buf = mmap(NULL, BYTES, PROT_READ | PROT_WRITE,
                     MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (buf == MAP_FAILED) { perror("mmap"); return 1; }
    long f1 = get_minflt();
    printf("[1] After mmap(32MB)      : +%ld minor faults\n", f1 - f0);

    for (size_t i = 0; i < BYTES; i += (size_t)page_sz) {
        buf[i] = 'A'; // 每跨入一个新虚拟页写 1 字节，迫使内核兑现 1 个物理页
    }
    long f2 = get_minflt();
    printf("[2] After WRITE %zu pages : +%ld minor faults\n", PAGES, f2 - f1);

    munmap(buf, BYTES);
    return 0;
}
EOF
```

- **符号与代码逐点解释**：
  - `cat << 'EOF' > 文件名`：Here-Document 写入文件；给 `'EOF'` 加单引号可防止 Shell 误解析里面的 `$` 或反斜杠。
  - `PROT_READ | PROT_WRITE`：在 `VMA` 账本上声明该区间允许读写。
  - `MAP_PRIVATE | MAP_ANONYMOUS`：私有匿名映射，不关联任何磁盘文件（等价于大块 `malloc` 底层机制），所以最后一个 `fd` 参数填 `-1`。
  - `getrusage(RUSAGE_SELF, &ru)`：向内核索取当前进程的资源账单，其中 `ru_minflt` 记录纯内存解决的次缺页次数。

#### 2. 编译 `exp1_demand_paging.c`

```bash
gcc -O2 -Wall exp1_demand_paging.c -o exp1_demand_paging
```

- **参数逐个解释**：
  - `-O2`：开启二级优化（贴近真实生产编译，注意后面实验中我们会用 `volatile` 防循环被优化掉）。
  - `-Wall`：开启所有常见编译警告，提前拦截类型或未初始化隐患。
  - `-o exp1_demand_paging`：指定输出的可执行文件名。

#### 3. 运行并解读输出

```bash
./exp1_demand_paging
```

- **预期终端输出**：
  ```text
  [1] After mmap(32MB)      : +0 minor faults
  [2] After WRITE 8192 pages : +8192 minor faults
  ```
- **关键字段怎么看**：
  - `[1] +0 minor faults`：证明 `mmap` 申请 32MB 时内核**没有分配任何物理页**，只是在 `VMA` 里记了一笔账。
  - `[2] +8192 minor faults`：循环以 `4096` 字节为步长写 `8192` 次，每一次都精准撞上 `Valid=0` 触发 1 次按需分配零页。

#### 4. 微实验验证 `MAP_POPULATE` 预分配消峰

把源码第 18 行的 `MAP_ANONYMOUS` 替换为 `MAP_ANONYMOUS | MAP_POPULATE`，重新编译运行：

```bash
sed -i 's/MAP_ANONYMOUS/MAP_ANONYMOUS | MAP_POPULATE/' exp1_demand_paging.c && gcc -O2 -Wall exp1_demand_paging.c -o exp1_demand_paging && ./exp1_demand_paging
```

- **现象解读**：你会看到 `[2]` 写入时的缺页数直接掉回 **`+0 minor faults`**，因为 `MAP_POPULATE` 让内核在 `mmap()` 返回前就提前把 8192 个物理页和页表全部填好了——这就是低延迟服务启动预热的原理。

---

### 实验 2：验证写时复制（CoW）与内核 `time -v` 账单观测

#### 1. 编写 CoW 隔离实验源码 `exp2_cow_fork.c`

这段 38 行代码先由父进程写满 8192 页使其物理兑现，再 `fork()` 出子进程，分别测量子进程“全量只读”和“全量写入”各自触发的缺页数，最后检验父子数据是否隔离。

```bash
cat << 'EOF' > exp2_cow_fork.c
#include <stdio.h>
#include <unistd.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/wait.h>

static long get_minflt(void) {
    struct rusage ru;
    getrusage(RUSAGE_SELF, &ru);
    return ru.ru_minflt;
}

int main(void) {
    long page_sz = sysconf(_SC_PAGESIZE);
    const size_t PAGES = 8192;
    const size_t BYTES = PAGES * (size_t)page_sz;

    char *buf = mmap(NULL, BYTES, PROT_READ | PROT_WRITE,
                     MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    for (size_t i = 0; i < BYTES; i += (size_t)page_sz) buf[i] = 'A';
    fflush(stdout); // 必须刷新缓冲，防止 fork 后子进程把父进程缓冲区重复打印

    pid_t pid = fork();
    if (pid == 0) {
        long c0 = get_minflt();
        volatile long sum = 0; // volatile 防止编译器把纯求和循环直接优化删除
        for (size_t i = 0; i < BYTES; i += (size_t)page_sz) sum += buf[i];
        long c1 = get_minflt();
        printf("[1] Child READ  %zu pages : +%ld minor faults (sum=%ld)\n",
               PAGES, c1 - c0, sum);

        for (size_t i = 0; i < BYTES; i += (size_t)page_sz) buf[i] = 'B';
        long c2 = get_minflt();
        printf("[2] Child WRITE %zu pages : +%ld minor faults (CoW copied!)\n",
               PAGES, c2 - c1);
        printf("[3] Child buf[0]='%c'\n", buf[0]);
        fflush(stdout);
        _exit(0);
    }

    waitpid(pid, NULL, 0);
    printf("[4] Parent buf[0]='%c' (isolated!)\n", buf[0]);
    munmap(buf, BYTES);
    return 0;
}
EOF
```

#### 2. 编译 `exp2_cow_fork.c`

```bash
gcc -O2 -Wall exp2_cow_fork.c -o exp2_cow_fork
```

- **注意**：这里我们只做编译，下一条单独用内核级监控工具 `/usr/bin/time` 来跑它。

#### 3. 用 `/usr/bin/time -v` 运行并查看内核级缺页账单

```bash
/usr/bin/time -v ./exp2_cow_fork
```

- **参数逐个解释**：
  - `/usr/bin/time`：注意必须写全路径（不要直接写 `time`，因为 Shell 内置的简化版 `time` 不支持 `-v`）。
  - `-v`（verbose）：打印内核 `wait4()` 返回的完整进程资源统计报告，包含主 次缺页总数和最大常驻内存 RSS。
- **预期终端输出**（截取关键几行）：
  ```text
  [1] Child READ  8192 pages : +0 minor faults (sum=532480)
  [2] Child WRITE 8192 pages : +8192 minor faults (CoW copied!)
  [3] Child buf[0]='B'
  [4] Parent buf[0]='A' (isolated!)
      ...
      Maximum resident set size (kbytes): 34240
      Major (requiring I/O) page faults: 0
      Minor (reclaiming a frame) page faults: 16440
  ```
- **关键字段怎么看**：
  - `[1] +0 minor faults`：子进程读 8192 页零缺页，因为只读权限与 `Present=1, W=0` 完全匹配，父子共享同一份物理页。
  - `[2] +8192 minor faults`：子进程写 `'B'` 踩中 `W=0`，触发 8192 次写时复制，每次拷贝出新 4KB 页。
  - `Major page faults: 0` `Minor page faults: 16440`：父进程按需分配 8192 次 + 子进程 CoW 8192 次 + 进程启动基础缺页，全程零磁盘 I/O。

#### 4. 微实验验证 `MAP_SHARED` 不走 CoW

把 `exp2_cow_fork.c` 中的 `MAP_PRIVATE` 改为 `MAP_SHARED`，重新编译运行：你会发现 `[2]` 缺页掉回 **`+0`**，且 `[4] Parent buf[0]` 也被子进程改成了 `'B'`——因为共享映射就是用来做进程间通信的，内核刻意关闭了 CoW。

---

### 实验 3（C++17 单线程模拟模型）：4 字节教学页与 CoW 隔离推演

> [!warning] 模拟模型与版本 平台边界
> 以下代码是**纯 C++17 单线程内存模型**，页大小固定为 `4` 字节，**未调用 `mmap` `fork`、未创建真实线程**。注意 `std::shared_ptr::unique()` 仅适用于 **C++17 单线程模型**（在 C++20 中已移除），绝不能用来判断多线程并发写是否安全。本例已在 Windows `g++ 13.1.0`（`-std=c++17 -O0 -g -Wall -Wextra -Wpedantic -pthread`）编译运行通过（退出码 `0`），**不等同于 Linux 真实页表/CoW 实测**。真实 Linux 探针可用 `getconf PAGESIZE`、`ps -o pid,ppid,nlwp,comm -p <PID>` 及目标进程的 `/proc/<PID>/maps` 观测。

```cpp
#include <array>
#include <cstddef>
#include <iostream>
#include <map>
#include <memory>

// 教学页为4字节，不是Linux真实页大小；没有调用mmap/fork或创建线程。
struct Page { std::array<char, 4> bytes{}; };
struct AddressSpace { std::map<std::size_t, std::shared_ptr<Page>> pages; };

char read_byte(const AddressSpace& space, std::size_t address) {
    // at检查映射是否存在；本模型只访问显式映射页。
    return space.pages.at(address / 4)->bytes.at(address % 4);
}

void write_byte(AddressSpace& space, std::size_t address, char value) {
    auto& page = space.pages.at(address / 4);  // 引用表项，不增加共享计数
    if (!page.unique()) {
        page = std::make_shared<Page>(*page);  // 写前复制该页，其他映射不变
    }
    page->bytes.at(address % 4) = value;
}

int main() {
    AddressSpace parent;
    parent.pages.emplace(1, std::make_shared<Page>());
    write_byte(parent, 6, 'A');  // 页号1、页内偏移2
    AddressSpace child = parent;  // 独立映射表，暂时共享底层页
    std::cout << "before parent=" << read_byte(parent, 6)
              << " child=" << read_byte(child, 6) << '\n';
    write_byte(child, 6, 'B');
    std::cout << "after parent=" << read_byte(parent, 6)
              << " child=" << read_byte(child, 6) << '\n';
    AddressSpace& thread_view = parent;  // 顺序执行的共享视图，不是真实线程
    write_byte(thread_view, 6, 'C');
    std::cout << "shared-view parent=" << read_byte(parent, 6)
              << " child=" << read_byte(child, 6) << '\n';
    return read_byte(parent, 6) == 'C' && read_byte(child, 6) == 'B' ? 0 : 1;
}
```

**预期输出**（退出码 `0`）：

```text
before parent=A child=A
after parent=A child=B
shared-view parent=C child=B
```

| 执行阶段 | 关键语句 | 页表与 `Page` 引用状态 | 读取结果与原理 |
| :--- | :--- | :--- | :--- |
| 1. 建页并写入 | `parent.pages.emplace(1, ...); write_byte(parent, 6, 'A');` | 仅 `parent` 指向 `Page1`（`unique` 为真） | 地址 `6` → 页 `1` 偏移 `2`，直接写入 `'A'` |
| 2. 复制地址空间 | `AddressSpace child = parent;` | `parent` 与 `child` 表项指向同一 `Page1` | 输出 `before parent=A child=A` |
| 3. 子空间写入 | `write_byte(child, 6, 'B');` | `page.unique()` 为假 → 克隆出 `Page1'` 给 `child` | 输出 `after parent=A child=B`，`parent` 不受影响 |
| 4. 同空间共享写入 | `AddressSpace& thread_view = parent; write_byte(thread_view, 6, 'C');` | `thread_view` 与 `parent` 绑定同一空间（`Page1` 此时唯一） | 输出 `shared-view parent=C child=B`，单线程顺序展示同一地址空间可见性 |

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：低延迟服务 `mmap` 后不预热，在线首波请求爆发缺页毛刺

```diff
- // ❌ 错误：只建 VMA 不预热，开盘/早高峰首波请求边跑边触发海量 Page Fault
- void *pool = mmap(NULL, SIZE, PROT_READ | PROT_WRITE,
-                   MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
+ // ✅ 正确：启动阶段用 MAP_POPULATE 提前兑现物理页，并用 mlock 锁住防 Swap
+ void *pool = mmap(NULL, SIZE, PROT_READ | PROT_WRITE,
+                   MAP_PRIVATE | MAP_ANONYMOUS | MAP_POPULATE, -1, 0);
+ if (mlock(pool, SIZE) != 0) perror("mlock (check RLIMIT_MEMLOCK)");
```
**原因**：按需分页把物理页分配与清零延迟推迟到业务热路径；`MAP_POPULATE` + `mlock` 能把缺页毛刺消灭在启动期，并防止热页被换出成毫秒级主缺页。

### 4.2 踩坑 2：坑位 2：Redis 数据库宿主机开启透明大页（THP），引发 CoW 内存暴涨

```diff
- # ❌ 错误：默认开启 2MB 透明大页，BGSAVE fork 后写 1 字节被迫拷贝整整 2MB
- echo always > /sys/kernel/mm/transparent_hugepage/enabled
+ # ✅ 正确：数据库/缓存宿主机全局禁用透明大页（设为 never）
+ echo never > /sys/kernel/mm/transparent_hugepage/enabled
```
**原因**：CoW 的拷贝粒度等于页大小；在 2MB THP 下，分散写入 1 万个小 Key 会触发 `10000 × 2MB ≈ 20GB` 拷贝，瞬间打爆内存并拉高主线程延迟。

### 4.3 踩坑 3：坑位 3：`fork()` 之前忘记 `fflush(stdout)`，导致终端 重定向日志打印两遍

```diff
  printf("Starting worker...\n"); // 当输出被重定向到文件时，stdio 默认是全缓冲！
+ fflush(stdout);                 // ✅ 正确：fork 前强制刷空用户态 FILE 缓冲区
  pid_t pid = fork();
```
**原因**：`printf` 的内容先存在用户态 `libc` 缓冲区里；`fork()` 时子进程会连带这个缓冲区一起“写时复制”，结果父子进程退出刷缓冲时各打印一遍相同日志。

---

## 五、自测与面试追问

1. 为什么 `exp2_cow_fork.c` 中子进程只读 8192 个页面时，缺页增量是 `0` 而不是 `8192`？
2. 什么是内存**颠簸（Thrashing）**？为什么发生颠簸时 CPU 利用率会暴跌到个位数？
3. 为什么 Linux 的页面置换采用 **Active Inactive 双链表 LRU**，而不是标准单指针 Clock 或单链表 LRU？

> [!tip]- 💡 点击查看解析
> **1. 子进程只读 0 缺页的原因**
> - 父进程 `fork()` 前已写满这 8192 个页，页表项状态为 `Present=1, Writable=1`。
> - `fork()` 复制页表时只把 `Writable` 清零，`Present` 保持为 `1`。
> - 子进程读取 `buf[i]` 只需读权限，与 `Present=1, W=0` 完全匹配，MMU 直接翻译放行，无需陷入内核。
>
> **2. 颠簸（Thrashing）与 CPU 暴跌原因**
> - **成因**：所有活跃进程频繁访问的**工作集（Working Set）**总大小超过了可用物理内存。
> - **恶性循环**：A 换出 B 的热页 → B 触发 **Major Page Fault** 等磁盘读回并踢出 C 的热页 → C 又踢走 A。
> - **现象**：磁盘 I/O 是毫秒级（慢内存十万倍），进程全堵在 `D` 状态等磁盘，就绪队列为空，CPU 只能空转（`iowait` 极高）。
>
> **3. Linux 双链表 LRU 抗扫盘污染原理**
> - **单链表痛点**：`grep -r` 顺序扫一个 50GB 冷文件时，单链表 LRU 会把只读一次的冷页全塞到表头，瞬间把热点工作集挤出内存。
> - **双链表防线**：首次读取的页只能先进入 **Inactive 链表**，只有淘汰前**再次被访问**才能晋升 **Active 链表**；一次性扫盘冷页永远进不了 Active，热点集安然无恙。

---

## 六、本课通关打卡

- [ ] 我能独立画出从 CPU 访存到 Page Fault 判定（SIGSEGV 按需零页 CoW Swap）的完整 5 步流转。
- [ ] 我已分别运行 `exp1_demand_paging` 和 `exp2_cow_fork`，并用 `/usr/bin/time -v` 亲眼看到 `Minor` 缺页与 `MAP_POPULATE` 消峰效果。
- [ ] 我能讲清 Redis 为何禁用透明大页（THP）、`fork()` 前为何要 `fflush(stdout)`，以及双链表 LRU 如何抗扫盘污染。

## 巩固自测与动手改写

本节检查题均为教学自编，依据来自 OSTEP 地址空间章节与 Linux man-pages `pthreads(7)`、`fork(2)`、`mmap(2)`、`proc_pid_maps(5)`。先独立作答，再展开核对。

### OS-04-Q01 · 新学

> [!question] 检查 1/6
> 进程与线程分别共享哪些东西，线程有独立栈是否等于栈对象不能共享？

> [!tip]- 回答后核对
> 不同进程通常有独立地址空间；同进程线程共享全局区、堆和描述符表，各有执行状态、栈及 TLS。有效指针可让另一线程访问栈对象，但必须满足寿命与同步要求，独立栈不等于访问隔离。

- [ ] 能独立回答，并说明适用边界。

### OS-04-Q02 · 巩固

> [!question] 检查 2/6
> 实验 3 模型中地址 `6` 为何访问页 `1` 偏移 `2`，`child` 写 `'B'` 后为何 `parent` 仍是 `'A'`？

> [!tip]- 回答后核对
> 模型页大小为 `4`，`6 / 4 = 1`、`6 % 4 = 2`。`child` 先复制映射表，共享底层 `Page`；写时检测共享并复制页，仅替换 `child` 表项。真实页大小不一定为 `4`，真实实现靠内核页保护等机制。

- [ ] 能独立回答，并说明适用边界。

### OS-04-Q03 · 新学

> [!question] 检查 3/6
> TLB 未命中、缺页与非法访问能否当同一件事？

> [!tip]- 回答后核对
> 不能。TLB 未命中需要取得或建立转换；缺页可因合法按需分配、文件页载入或写时复制而被修复；非法或不可修复权限访问才可能导致信号。它们也不等于线程切换。

- [ ] 能独立回答，并说明适用边界。

### OS-04-Q04 · 新学

> [!question] 检查 4/6
> `MAP_PRIVATE` 与 `MAP_SHARED` 改变什么，后者是否自动解决数据竞争？

> [!tip]- 回答后核对
> `PRIVATE` 写入不传播给其他映射者，`SHARED` 使相同映射区域更新可见；可见性不提供完整同步协议，也不自动保证持久化。多执行流共享仍需锁、原子或其他合适同步。

- [ ] 能独立回答，并说明适用边界。

### OS-04-Q05 · 复习

> [!question] 检查 5/6
> `std::shared_ptr` 同时用于页模型和 `fd` 模型，能推导它管理的对象数据线程安全吗？

> [!tip]- 回答后核对
> 不能，`shared_ptr` 在这里表达生命周期与共享关系。控制块引用计数管理与对象内容同步是不同问题；本模拟模型全程单线程，真实并发修改对象需另行设计互斥锁或同步协议。

- [ ] 能独立回答，并说明适用边界。

### OS-04-Q06 · 新学

> [!question] 检查 6/6
> `/proc/$$/maps` 能证明探针进程的物理页身份吗？

> [!tip]- 回答后核对
> 不能，`$$` 指当前 shell 的 PID，`maps` 展示该进程虚拟区域和权限，不是探针本身，也不直接列每页物理页号。应按实际探针 PID 和存活时机取样，不能用相同虚拟地址证明共享物理页。

- [ ] 能独立回答，并说明适用边界。

### OS-04-EX · 动手改写练习

基于上文**实验 3（C++17 4 字节教学页与 CoW 模拟模型）**的代码进行改写：

> [!question] 一个练习
> 给模型再映射虚拟页 `2`，先把地址 `9` 写 `'X'`，再复制 `child`。`child` 仅修改地址 `6`。验证父子地址 `6` 分别 `'A'` `'B'`、地址 `9` 都为 `'X'`，并比较两个表中页指针：页 `1` 应已分离、页 `2` 仍共享。最后经 `parent` 引用视图（`thread_view`）改地址 `9` 为 `'Y'`，解释结果。

> [!hint]- 卡住时先看提示
> 思路：按步骤记录页 `1` 和页 `2` 各自指向的 `Page` 指针；写时复制发生前父子共享同一指针，`child` 写入页 `1` 后应只替换页 `1` 的指针，页 `2` 仍保持共享。

> [!tip]- 参考方法与验收
> 先 `parent.pages.emplace(2, std::make_shared<Page>());` 再写地址 `9`。复制映射表后 `child` 写 `6` 只触发页 `1` 复制，此时 `parent.pages.at(2) == child.pages.at(2)`。随后经 `thread_view` 写 `9` 会因页 `2` 仍与 `child` 共享触发 `parent` 自己的复制，`parent` 得 `'Y'`、`child` 仍 `'X'`。`thread_view` 引用的是 `parent` 地址空间，操作仍遵守 CoW 规则，且本模拟实验不替代真实 Linux `mmap` 验证。

### 自测记录

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| OS-04-Q01 |  |  |  |
| OS-04-Q02 |  |  |  |
| OS-04-Q03 |  |  |  |
| OS-04-Q04 |  |  |  |
| OS-04-Q05 |  |  |  |
| OS-04-Q06 |  |  |  |
| OS-04-EX |  |  |  |

0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 什么是写时复制（Copy-on-Write）？为什么它能让 `fork()` 后紧跟 `exec()` 的场景几乎零内存拷贝？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`fork()` 创建子进程时并不立刻拷贝物理内存页，而是让父子共享同一批物理页并把页表标为只读；直到任意一方写入触发缺页异常时，才真正复制那一页。
> - **原理解释**：Shell 启动新命令通常是 `fork()` 后紧接着调用 `execve()`（`<unistd.h>`），新程序马上会丢弃原有的地址空间。如果 `fork()` 时傻乎乎把几百 MB 物理内存全复制一遍，马上又扔掉，纯属巨大浪费；CoW 让只有被真正修改的个别页（如栈顶）才发生拷贝。
> - **常见误区**：以为 CoW 只在“读多写少”时有效——即使父子都要写不同页面，延迟到实际写那一刻按页拷贝也比一次性全量拷贝更快、更省峰值内存。

### 2. [基础必答] 当物理内存已满又发生缺页时，操作系统常见的四种页面置换算法（FIFO LRU Clock LFU）各有什么特点？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：FIFO 换出最早进来的页，LRU 换出最久未访问的页，Clock 用访问位循环扫描近似 LRU，LFU 换出总访问次数最少的页。
> - **原理解释**：FIFO 实现最简单但无视热点；LRU 最贴合时间局部性但每次访存都维护链表开销太大，硬件无法承受；Clock（二次机会算法）只需每页 1 个引用位和一个环形指针，成本低且效果接近 LRU；LFU 能保住长期热点但容易被历史上曾经很热、现在已冷却的页面占住槽位。
> - **常见误区**：以为 Linux 内核每次内存访问都会真的去挪动双向链表实现精确 LRU——实际只能借助页表 accessed bit 近似估算。

### 3. [易混辨析] FIFO 页面置换算法为什么会出现 Belady 异常？LRU 算法会出现吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：FIFO 不满足“栈性质”（分配 $k$ 帧时驻留的页面集合未必是分配 $k+1$ 帧时的子集），所以给更多物理内存反而可能缺页更多；LRU 满足栈性质，不会出现 Belady 异常。
> - **原理解释**：在 LRU 中，任何时刻内存里留下的都是“最近访问过的 $k$ 个不同页面”，增加 1 个页帧只会严格多留 1 个更旧的页面，绝不会把原本该命中的页面提前踢走。而 FIFO 只看进驻顺序，多 1 个页帧后淘汰节奏打乱，可能在特定访问序列下把刚要用的页换出去。
> - **常见误区**：凭直觉以为“物理内存越大，任何置换算法的缺页率都一定单调下降”。

### 4. [机制追问] 缺页异常发生后，如果目标页在磁盘交换分区（Swap），内核的处理流程和匿名零页缺页有什么不同？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：匿名零页缺页（次缺页）只需分配一个物理页帧并清零，纯内存微秒级完成；Swap 缺页（主缺页 Major Fault）必须发起磁盘 I/O 把页面读回内存，进程要阻塞等待毫秒级。
> - **原理解释**：匿名页刚 `malloc` 或 `mmap`（`<sys/mman.h>`）时还没有实际内容，首次写入触发缺页只需挂上零页即可；而被换出到 Swap 的页里存有旧数据，内核要先从页表项里的 Swap 槽位号发起块设备读操作，期间调度其他进程运行，等磁盘中断完成再唤醒它并恢复页表。
> - **常见误区**：把所有 `Page Fault` 都当成磁盘 I/O 性能灾难——真正拖垮服务延迟的是主缺页（Major Fault），普通的首次触页（Minor Fault）没有磁盘读写。

### 5. [易混辨析] 进程和线程的本质区别是什么？为什么线程切换通常比进程切换快得多？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：进程是操作系统资源分配的基本单位（拥有独立地址空间与文件描述符表），线程是 CPU 调度的基本单位（共享所属进程内存，仅各自拥有栈、寄存器和 TLS）；同进程切线程不用换页表和刷 TLB。
> - **原理解释**：跨进程切换必须修改 `%cr3` 切换到新进程的页表，导致大量 TLB 项失效，随后访存频繁触发昂贵的页表遍历；同进程切换线程只需保存恢复栈指针 `%rsp` 和通用寄存器，页表、堆、全局变量和打开的文件全部沿用。
> - **常见误区**：以为线程之间完全隔离互不影响——其实同进程任何一个线程出现野指针越界或未捕获的 `SIGSEGV`，都会把整个进程连同所有兄弟线程一起带崩。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]]
- **下一课**：[[OS-05_并发原语CAS自旋锁互斥锁与信号量]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

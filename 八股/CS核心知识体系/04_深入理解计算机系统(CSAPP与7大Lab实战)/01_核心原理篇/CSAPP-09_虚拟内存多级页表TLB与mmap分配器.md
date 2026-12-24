---
id: CSAPP-09
title: 虚拟内存、四级页表、TLB 与 mmap 内存分配器
aliases:
  - CSAPP-09
  - 虚拟内存与页表
  - TLB与mmap分配器
module: 04_深入理解计算机系统/01_核心原理篇
source_books:
  - "《深入理解计算机系统》(CS:APP 3rd Ed.) 第9章 §9.1-§9.9"
  - "Intel 64 SDM Vol. 3A Ch. 4 (Paging) & Linux Kernel mm/"
prerequisites:
  - "[[CSAPP-06_Cache_Line组相联映射与局部性优化]]"
  - "[[CSAPP-08_异常控制流中断进程与Linux信号安全]]"
status: todo
estimated_minutes: 60
tags:
  - csapp
  - virtual-memory
  - page-table
  - tlb
  - mmap
---

# CSAPP-09：虚拟内存、四级页表、TLB 与 mmap 内存分配器

> [!abstract] 🧭 本课定位
> 学完本课，你能算清 x86-64 四级页表为何按 `9+9+9+9+12` 切分，看懂 TLB 命中与缺页异常全链路，并用 `mmap`、`getrusage` 与 `mprotect` 亲手观测按需分页与越界哨兵页。
> - **上一课**：[[CSAPP-08_异常控制流中断进程与Linux信号安全]] ｜ **下一课**：[[LAB-01_Data_Lab位运算通关套路]]
> - **跨学科联动**：[[LAB-06_Malloc_Lab分离空闲链表堆分配器]] · [[CPP-01_C++20环境搭建与首程序解剖]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

如果早期程序直接读写物理内存条的真实地址，现代多任务操作系统一秒钟就会崩溃，核心痛点有三个：

1. **地址冲突**：程序 A 编译时把变量写死在 `0x401000`，程序 B 也写死在 `0x401000`，两个程序根本无法同时运行。
2. **毫无隔离**：任何进程只要构造一个野指针，就能直接读取内核密码或其他进程的隐私数据。
3. **内存碎片**：物理内存上只有两块不连续的 500MB 空闲区时，程序却无法申请一个 800MB 的连续大数组。

**虚拟内存（VM, Virtual Memory）** 的核心思路是在 CPU 与物理内存之间插入一层**地址翻译官——硬件 MMU（内存管理单元）**。操作系统为每个进程发放一本看似从 `0` 开始、完全独立且连续的“虚拟地址空间”，再通过**页表（Page Table）**把 4KB 为单位的虚拟页动态映射到物理内存中零散的物理页框上。

同时，VM 带来了极具威力的**按需分页（Demand Paging）**：当你调用 `malloc` 或 `mmap` 申请 1GB 内存时，内核根本不立刻分配物理内存，只在账本上登记；直到程序真正读写某一页的第一个字节，才触发缺页异常现场分配 4KB 物理页。

> [!summary] ⚡ 核心结论
> 1. **VM 三大核心价值**：把主存当作磁盘的缓存（按需调页）、给每个进程独立连续的地址假象（简化链接加载）、用页表项 PTE 的 `R/W/X/U` 权限位实现硬件级内存隔离。
> 2. **四级页表省空间，TLB 提速度**：48 位虚拟地址切分为 `9+9+9+9+12`，未用到的地址区间不分配下级页表；高频页映射缓存在 TLB 快表中，命中仅需约 1 个时钟周期。
> 3. **缺页异常分 3 类**：Minor Fault（仅配物理页或 COW，微秒级）、Major Fault（需读磁盘文件或 Swap，毫秒级）、Invalid Fault（越界或写只读页，触发 `SIGSEGV`）。
> 4. **`malloc` 双轨分配**：小块（`< 128KB`）走 `brk` 扩堆并在用户态复用；大块（`>= 128KB`）走 `mmap` 匿名映射，`free` 时直接 `munmap` 归还给内核。

---

## 二、核心原理分步讲透

### 2.1 地址翻译全链路：MMU + TLB + 四级页表 + 缺页异常

```mermaid
flowchart TD
    A["CPU 发出 48-bit 虚拟地址 VA: VPN 36位 + VPO 12位"] --> B["MMU 并行查询 TLB 快表"]
    B --> C{"TLB 是否命中"}
    C -- "Hit (约 99%)" --> D["用 PPN 拼接 PPO, 并检查 PTE 的 R/W/X 权限位"]
    C -- "Miss (TLB 未命中)" --> E["硬件 Page Table Walker 从 %cr3 开始查 4 级页表"]
    E --> F{"末级 PTE 的 Present 位是否为 1"}
    F -- "Present == 1" --> G["把映射写入 TLB 快表, 拼接得到物理地址 PA"]
    F -- "Present == 0 (触发 #PF)" --> H["CPU 陷入内核, 查进程 vm_area_struct 区间链表"]
    H --> I{"地址是否在合法 VMA 且权限匹配"}
    I -- "非法 (越界或违例)" --> J["内核向进程发送 SIGSEGV 段错误"]
    I -- "合法 (按需分配 / COW / 文件)" --> K["分配 4KB 物理页框, 填写 PTE 并置 Present=1, 重执原指令"]
    D --> L["用物理地址访问 L1/L2/L3 Cache 或主存 DRAM"]
    G --> L
```

### 2.2 数学推导：为什么 x86-64 要按 `9+9+9+9+12` 切分四级页表？

如果只用一张**单级线性页表**，会发生灾难性的空间爆炸：48 位虚拟地址共 $2^{48}$ 字节，每页 `4KB`（$2^{12}$ 字节），总共有 $2^{36}$ 个虚拟页。每条页表项（PTE）占 8 字节，单个进程光是一张空白页表就要吃掉 $2^{36} \times 8 = 512\text{ GB}$ 内存！

为了解决“单级页表过大”，x86-64 设计了**按需分配的多级树状页表**，而每一级恰好 **9 位** 是严丝合缝算出来的：

1. 一个物理页大小是 `4096` 字节，一条 PTE 大小是 `8` 字节。
2. 为了让**一张下级页表刚好塞满一整个 4KB 物理页**，它能容纳 $4096 / 8 = 512 = 2^9$ 条表项，因此每一级索引正好需要 **9 个 bit**。
3. 剩下的 36 位虚拟页号（VPN）恰好平均分成 `9 + 9 + 9 + 9` 四级。进程未使用的巨大虚拟地址空洞，顶级目录直接置 `NULL`，普通进程全部页表仅需约 **200KB**。

| 比特位区间 | `47..39` (9b) | `38..30` (9b) | `29..21` (9b) | `20..12` (9b) | `11..0` (12b) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **层级名称** | L4 PGD / PML4 | L3 PUD / PDPT | L2 PMD / PD | L1 PT | Page Offset (4KB) |
| **4KB 页行为** | 查第 1 级目录 | 查第 2 级目录 | 查第 3 级目录 | 查末级页表拿 PPN | 原封不动作为物理页内偏移 |
| **2MB 大页** | 查第 1 级目录 | 查第 2 级目录 | **直接指向 2MB 物理页** | *跳过第 4 级* | Offset 扩为 `20..0` (21b) |

### 2.3 Linux 进程虚拟地址空间与 `brk` vs `mmap` 双轨制

在 Linux x86-64 中，每个进程拥有一个 48 位用户态地址空间（低地址到高地址依次为：ELF 只读代码与数据段 $\rightarrow$ 向上生长的 Heap 堆 $\rightarrow$ 中间宽阔的 `mmap` 映射区 $\rightarrow$ 向下生长的 User Stack 栈）。

glibc 的 `malloc` 之所以同时使用 `brk` 和 `mmap`，是为了兼顾速度与内存归还能力：

| 对比维度 | `brk` / `sbrk`（推高堆顶） | `mmap` / `munmap`（匿名/文件映射） |
| :--- | :--- | :--- |
| **虚拟地址位置** | 紧贴 `.bss` 段上方向上延伸 | 位于堆和栈之间的 `mmap` 映射区 |
| **归还物理内存** | 只有最高地址块被 `free` 时堆顶才能收缩，中间空闲块会产生空洞留在进程内复用 | **`munmap` 立即彻底归还给 OS**，绝不被低地址未释放块卡住 |
| **系统调用与 TLB 开销** | 批发一次扩展较大空间后，后续小块分配零系统调用 | 每次映射与解除都要陷入内核，且 `munmap` 会向其他 CPU 核心发送 **TLB Shootdown** 中断 |
| **glibc 工程策略** | 用于 `< 128KB` 的中小块内存申请 | 用于 `>= 128KB` 的大块内存、动态库 `.so` 与共享内存 |

> [!note]- 🔎 进阶拓展：TLB Miss 代价、2MB HugePages 与线上预热
> - **TLB Miss 的真实代价**：TLB 缓存着最近翻译过的虚拟页到物理页映射。一旦 TLB 未命中，硬件 Page Table Walker 必须从控制寄存器 `%cr3`（存放 L4 页表物理基址）出发，连续发起 **4 次额外的 DRAM 内存访问**逐级查表，第 5 次访存才真正拿到你的业务数据！
> - **为什么 2MB HugePages 能提速 10%~30%**：启用 2MB 大页后，第 3 级 PMD 表项的 `PS` 位设为 1，直接指向 2MB 物理大页，从而跳过第 4 级查表；同时 1 条 TLB 表项就能覆盖 2MB（原本只能覆盖 4KB），TLB 覆盖范围扩大 **512 倍**，在数据库和 DPDK 网络处理中极大减少了 TLB Miss。
> - **高频交易 / 风控服务毛刺排查**：启动时 `mmap` 了 4GB 内存池却未触页，高峰期第一波请求并发写入会瞬间爆发上百万次 Minor Fault。低延迟服务通常会传入 `MAP_POPULATE` 或启动时循环写入首字节预热，并配合 `mlockall()` 锁定物理页防止被换出到磁盘 Swap。

---

## 本章用到的头文件、系统调用与命令参数速查

### 头文件与 C++/POSIX 接口速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、关键参数与返回值（含失败/`-1`/`errno`） | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `mmap(addr, len, prot, flags, fd, offset)` | `<sys/mman.h>`（**Linux/POSIX**，Windows 无） | 向内核申请虚拟内存映射（`PROT_READ\|PROT_WRITE` 权限；`MAP_PRIVATE\|MAP_ANONYMOUS` 匿名私有映射，`fd=-1, offset=0`）；**成功返回映射起始地址，失败返回 `MAP_FAILED`（即 `(void*)-1`）并置 `errno`** | **大坑**：绝不能写 `if (mem == nullptr)` 判错！Windows 等价 API 为 `VirtualAlloc`/`CreateFileMapping`；高频请求热路径勿反复 `mmap/munmap`（触发 TLB Shootdown） |
| `munmap(addr, len)` | `<sys/mman.h>`（Linux/POSIX） | 解除虚拟内存映射并立即归还物理页给内核；成功 `0`，失败 `-1` 并置 `errno`（`EINVAL` 等） | 多线程下会向其他核发 IPI 执行 TLB Shootdown；`addr` 须页对齐 |
| `mprotect(addr, len, prot)` | `<sys/mman.h>`（Linux/POSIX） | 修改已映射页的硬件权限位（如 `PROT_NONE` 打造越界哨兵 Guard Page，`PROT_READ` 只读保护）；成功 `0`，失败 `-1` 并置 `errno` | `addr` **必须按页大小（通常 4096）对齐**，否则返回 `EINVAL`；`PROT_NONE` 页触碰立即触发 `SIGSEGV` |
| `getrusage(who, &usage)` | `<sys/resource.h>`（Linux/POSIX） | 查询进程资源消耗；`who = RUSAGE_SELF` 查当前进程，其中 `ru_minflt` 为 Minor Page Fault（仅配物理页）、`ru_majflt` 为 Major Fault（需读盘）；成功 `0`，失败 `-1` 并置 `errno` | 同族有 `RUSAGE_CHILDREN` / `RUSAGE_THREAD`（Linux 扩展） |
| `sysconf(_SC_PAGESIZE)` | `<unistd.h>`（Linux/POSIX） | 运行期动态获取系统内存页大小（x86-64 通常 `4096`，Apple Silicon ARM64 通常 `16384`）；失败返回 `-1` | 切勿把页大小写死为 `4096`；跨平台编写内存映射或对齐代码应动态读取 |
| `pread(fd, buf, count, offset)`（踩坑提及） | `<unistd.h>`（Linux/POSIX） | 指定偏移读取文件而不修改文件描述符偏移指针；返回实际读字节数，EOF 返回 `0`，失败 `-1` 并置 `errno`（注意 `EINTR`） | 对可能被其他进程 `ftruncate` 截断的动态文件优先用 `pread`，避免 `mmap` 触发 `SIGBUS` |
| `MAP_POPULATE` / `mlockall()` / `brk()` / `sbrk()`（拓展与对比提及） | `<sys/mman.h>` / `<unistd.h>`（Linux/POSIX） | `MAP_POPULATE` 在 `mmap` 时预填页表消除运行时缺页抖动；`mlockall` 锁物理页防 Swap；`brk`/`sbrk` 推高堆顶供 glibc 小块（`<128KB`）分配复用 | 底层高频服务常用 `MAP_POPULATE` 预热；普通业务交给 `malloc`/jemalloc 管理即可 |
| `std::flush` | `<iostream>`（C++98，跨平台） | 强制立即冲刷 `std::cout` 缓冲，确保触发 `SIGSEGV` 崩掉前提示信息已落到终端 | 否则未刷新的输出会停留在用户态缓冲随进程崩溃一起丢失 |
| `uint8_t` / `SIGSEGV` | `<cstdint>` / `<csignal>`（C++11/98） | 字节类型指针用于按页步长触页写入；`<csignal>` 提供信号常量定义 | 实验 2 通过 `PROT_NONE` 哨兵页直接触发硬件 `SIGSEGV` |

### 命令与参数拆解表

| 命令 / 参数 | 作用与关键说明 |
| :--- | :--- |
| `mkdir -p ~/cs-lab/csapp-09 && cd ~/cs-lab/csapp-09` | 递归创建目录并进入 |
| `g++ -std=c++20 -O2 -Wall -Wextra src.cpp -o out` | C++20 二级优化编译并开启全面告警（实验 1 刻意靠 `volatile` 保留触页写入循环，防止 `-O2` 优化消除） |
| `./exp1_demand_paging` / `./exp2_guard_page` | 运行两个实验（`exp2_guard_page` 故意触发 `Segmentation fault (core dumped)` 验证硬件页表拦截） |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

我们把本课动手实验拆成 **2 个独立小实验**，分别亲眼观测 `mmap` 按需分页缺页计数，以及 `mprotect` 硬件级哨兵页拦截越界。

### 3.1 步骤 1：创建本课独立实验目录

```bash
mkdir -p ~/cs-lab/csapp-09 && cd ~/cs-lab/csapp-09
```

- **命令与参数解释**：
  - `mkdir -p`：创建目录 `~/cs-lab/csapp-09`，若上层目录不存在则自动补齐。
  - `&& cd ~/cs-lab/csapp-09`：创建成功后立即切换进该工作目录。
- **预期输出**：无报错，当前路径变为 `~/cs-lab/csapp-09`。

---

### 3.2 实验 1：用 `getrusage` 观测 `mmap` 三阶段按需分页（`exp1_demand_paging.cpp`）

**这一步干什么**：调用 `mmap` 申请 8MB（2048 页）匿名内存，分三阶段统计当前进程的 Minor Page Fault 增量，证明内存是在“首次写入时”才真正分配物理页的。

新建文件 `exp1_demand_paging.cpp` 并写入以下内容：

```cpp
#include <cstdint>
#include <iostream>
#include <sys/mman.h>     // mmap, munmap, PROT_READ, PROT_WRITE, MAP_PRIVATE, MAP_ANONYMOUS
#include <sys/resource.h> // getrusage, RUSAGE_SELF
#include <unistd.h>       // sysconf, _SC_PAGESIZE

long minor_faults() {
    struct rusage ru{};
    getrusage(RUSAGE_SELF, &ru);
    return ru.ru_minflt; // 读取当前进程累计的 Minor Fault 次数
}

int main() {
    const size_t page_sz = static_cast<size_t>(sysconf(_SC_PAGESIZE)); // 动态获取页大小(通常4096B)
    const size_t num_pages = 2048;
    const size_t total = num_pages * page_sz;

    long f0 = minor_faults();
    // 阶段 1：仅向内核登记一块 8MB 匿名可读可写 VMA 区域，不实际触碰内存
    void* mem = mmap(nullptr, total, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (mem == MAP_FAILED) return 1; // 注意：mmap 失败返回 MAP_FAILED ((void*)-1) 而非 nullptr
    long f1 = minor_faults();
    std::cout << "[1] After mmap(" << (total >> 20) << "MB): delta_faults=" << (f1 - f0) << "\n";

    // 阶段 2：用 volatile 防止 -O2 把“只写不读”的循环优化掉，按页步长写入首字节
    auto* p = static_cast<volatile uint8_t*>(mem);
    for (size_t i = 0; i < num_pages; ++i) p[i * page_sz] = 1;
    long f2 = minor_faults();
    std::cout << "[2] First touch 2048 pages: delta_faults=" << (f2 - f1) << "\n";

    // 阶段 3：第二遍修改已建好映射的页，此时 PTE.Present==1，不再陷入内核
    for (size_t i = 0; i < num_pages; ++i) p[i * page_sz] += 1;
    long f3 = minor_faults();
    std::cout << "[3] Second pass same pages: delta_faults=" << (f3 - f2) << "\n";

    munmap(mem, total);
    return 0;
}
```

#### 步骤 2：编译实验 1

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_demand_paging.cpp -o exp1_demand_paging
```

- **命令与参数解释**：
  - `-std=c++20`：启用 C++20 标准。
  - `-O2`：开启二级编译器优化（特意测试优化下 `volatile` 保留触页写入的效果）。
  - `-Wall -Wextra`：开启全面编译告警检查。
  - `-o exp1_demand_paging`：输出可执行文件 `exp1_demand_paging`。
- **预期输出**：无错误、无警告，生成 `exp1_demand_paging`。

#### 步骤 3：运行实验 1 并解读关键输出

```bash
./exp1_demand_paging
```

- **预期输出与关键字段解读**：

```text
[1] After mmap(8MB): delta_faults=0
[2] First touch 2048 pages: delta_faults=2048
[3] Second pass same pages: delta_faults=0
```

- `[1] delta_faults=0`：说明 `mmap` 只是建好了 `vm_area_struct` 账本，**1 个物理页都没分配**。
- `[2] delta_faults=2048`：每跳过 `page_sz` 写 1 字节，硬件 MMU 发现页表 `Present=0` 就触发 1 次 `#PF`，2048 个虚拟页精准产生 2048 次 Minor Fault。
- `[3] delta_faults=0`：页表与 TLB 已填好，第二轮全速通过 MMU 硬件翻译，0 次陷入内核。
- **动手对照**：把代码里 `volatile uint8_t*` 的 `volatile` 去掉再编译运行，在 `-O2` 下你会发现 `[2]` 的 `delta_faults` 变成了 `0`——优化器直接删掉了“写了又没人读”的循环！

---

### 3.3 实验 2：用 `mprotect` 打造零运行时开销的哨兵页 Guard Page（`exp2_guard_page.cpp`）

**这一步干什么**：分配连续的 2 个虚拟页，用 `mprotect` 将第 2 页权限设为 `PROT_NONE`（完全不可读写），验证第 1 页正常读写、一旦越界踏入第 2 页就被 MMU 硬件当场击毙（`SIGSEGV`）。

新建文件 `exp2_guard_page.cpp` 并写入以下内容：

```cpp
#include <csignal>
#include <cstdint>
#include <iostream>
#include <sys/mman.h> // mmap, mprotect, PROT_NONE, PROT_READ, PROT_WRITE
#include <unistd.h>

int main() {
    const size_t page_sz = static_cast<size_t>(sysconf(_SC_PAGESIZE));
    // 申请 2 个连续虚拟页：第 0 页做业务缓冲，第 1 页做越界警报哨兵页
    auto* base = static_cast<volatile uint8_t*>(
        mmap(nullptr, 2 * page_sz, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0));

    // 将第 1 页权限剥夺为 PROT_NONE，硬件 MMU 会在越界访问的同一周期拦截
    if (mprotect(const_cast<uint8_t*>(base) + page_sz, page_sz, PROT_NONE) != 0) return 1;

    base[page_sz - 1] = 42; // 合法访问：第 0 页的最后一个字节
    std::cout << "[OK] Last byte of page 0 = " << static_cast<int>(base[page_sz - 1]) << "\n";

    std::cout << "[TEST] Touching guard page (page 1) -> expecting SIGSEGV...\n" << std::flush;
    base[page_sz] = 99; // 越界仅 1 个字节！踏入 PROT_NONE 哨兵页
    return 0;
}
```

#### 步骤 4：编译实验 2

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_guard_page.cpp -o exp2_guard_page
```

- **参数说明**：同步骤 2，编译生成可执行文件 `exp2_guard_page`。
- **预期输出**：无错误、无警告。

#### 步骤 5：运行实验 2 并观察硬件拦截结果

```bash
./exp2_guard_page
```

- **预期输出与关键字段解读**：

```text
[OK] Last byte of page 0 = 42
[TEST] Touching guard page (page 1) -> expecting SIGSEGV...
Segmentation fault (core dumped)
```

- 第 0 页末尾 `base[page_sz - 1]` 正常读写；只要越界 1 字节踩到第 1 页，MMU 检查 PTE 权限位不通过，**零代码 `if` 检查开销**就立刻向进程发出 `SIGSEGV`（协程栈、线程栈防溢出就是靠它实现的）。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：在热路径高频调用 `mmap`/`munmap` 引发多核 TLB Shootdown 风暴

每次 `munmap` 解除映射时，如果进程是多线程的，内核不仅要改页表，还必须向正在运行该进程的其他 CPU 核心发送 **IPI 核间中断（TLB Shootdown）**，强制把过期 TLB 表项作废，高并发下会把 `sys%` 打爆。

```diff
- // ❌ 错误: 每次请求都临时 mmap/munmap，触发缺页清零 + 全核 TLB 刷新风暴
- void handle_request() {
-     void* buf = mmap(nullptr, 65536, PROT_READ|PROT_WRITE, MAP_PRIVATE|MAP_ANONYMOUS, -1, 0);
-     process(buf); munmap(buf, 65536);
- }
+ // ✅ 正确: 复用线程局部缓冲或交给 jemalloc/TCMalloc 用户态池化，零系统调用
+ void handle_request() {
+     thread_local std::vector<uint8_t> buf(65536);
+     process(buf.data());
+ }
```

### 4.2 踩坑 2：用 `mmap` 映射可能被其他进程截断的文件导致 `SIGBUS`

`mmap` 映射文件后，虚拟地址已经在进程的 `vm_area_struct` 里登记好了；但如果另一个进程调用 `ftruncate` 把文件缩小了，当你访问被截断部分的虚拟地址时，VMA 检查合法但底层磁盘块已消失，内核会直接下发 **`SIGBUS` 总线错误** 杀掉进程。

```diff
- // ❌ 错误: 对可能被并发截断的动态文件直接 mmap
- char* p = static_cast<char*>(mmap(nullptr, len, PROT_READ, MAP_SHARED, fd, 0));
- char c = p[offset];
+ // ✅ 正确: 对易变文件使用 pread()（只返回 EOF=0）；仅对只读不可变快照（如 SSTable）用 mmap
+ ssize_t n = pread(fd, local_buf, read_len, offset);
```

### 4.3 踩坑 3：把 `mmap` 失败判断写成 `if (mem == nullptr)`

与 `malloc` 返回 `nullptr` 不同，POSIX `mmap` 失败时返回的是 **`MAP_FAILED`**（即 `(void*)-1`）。写成 `== nullptr` 会让错误分支永远失效，紧接着解引用 `(void*)-1` 直接崩溃。

---

## 五、自测与面试追问

1. **页表体积计算**：请现场推算为什么 64 位系统（48 位有效地址、4KB 页、8B PTE）不能用单级线性页表，而要用四级页表？
2. **I/O 对比题**：`mmap` 映射大文件相比传统 `read()` / `write()` 系统调用有什么优势，为什么有些高性能网络框架反而禁止用 `mmap` 读文件？
3. **高频面试追问**：为什么同进程内切换线程比跨进程切换快得多？这和 `%cr3`、TLB 有什么关系？
---

> [!tip]- 💡 点击查看解析
> 1. **单级页表**：$2^{48} / 2^{12} = 2^{36}$ 个虚拟页，乘以每项 8 字节，单个进程需要 $512\text{ GB}$ 连续物理内存存页表，完全不可行。
>    - **四级页表**：$4096 / 8 = 512 = 2^9$，让每张下级页表正好占满 1 个 4KB 页框（9 位索引），36 位 VPN 拆成 `9+9+9+9`。未映射的虚拟地址空间不分配下级页表，典型进程仅消耗几百 KB 页表内存。
> 2. **优势**：`mmap` 把内核 Page Cache 直接映射到用户态虚拟地址，少了一次内核态到用户态缓冲的 CPU 数据拷贝；随机访问不用频繁 `lseek + read`。
>    - **禁用原因**：① 发生 Major Page Fault 从磁盘读页时，当前线程会被内核**同步阻塞挂起**，如果是单线程 `epoll` 事件循环（如 Nginx/Redis），1 次磁盘缺页会卡死整个进程的所有网络连接；② 文件被外部截断会触发 `SIGBUS`；③ 小文件短生命周期场景下建页表与 `munmap` TLB Shootdown 的代价远高于一次 `read()`。
> 3. **核心在于页表基址寄存器 `%cr3`**：同一进程内的所有线程共享同一套虚拟地址空间与页表。线程切换时无需修改 `%cr3`，TLB 里缓存的热门虚拟地址映射 **100% 有效保留**。
>    - **跨进程切换**：必须替换 `%cr3` 切换到新进程的页表，即使现代 CPU 有 PCID/ASID 硬件标签缓解，进程刚恢复运行后的冷启动 TLB Miss 与 L1/L2 Cache 污染依然非常昂贵。

---

## 六、本课通关打卡

- [ ] 能脱稿画出 MMU + TLB + 四级页表 + `#PF` 缺页异常的完整流程，并算清 `9+9+9+9+12` 每级 512 项与单级 512GB 的数学由来。
- [ ] 已在本地分步编译运行 `exp1_demand_paging.cpp` 与 `exp2_guard_page.cpp`，观测到 2048 次按需缺页、去 `volatile` 优化消失以及 `PROT_NONE` 哨兵页 `SIGSEGV`。
- [ ] 能向面试官讲清 `brk` vs `mmap` 分界、TLB Shootdown 风暴、HugePages 提速原因以及 `mmap` 读文件相比 `read()` 的阻塞与 `SIGBUS` 风险。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CSAPP-08_异常控制流中断进程与Linux信号安全]]
- **下一课**：[[LAB-01_Data_Lab位运算通关套路]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

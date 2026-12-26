---
id: OS-05
title: 并发原语：CAS、自旋锁、互斥锁与信号量
aliases:
  - OS-05
  - CAS与自旋锁
  - 互斥锁Futex与信号量
module: 05_操作系统原理与《1000行写一个OS》实战/01_OSTEP操作系统三大支柱
source_books:
  - "《Operating Systems: Three Easy Pieces (OSTEP)》Ch.28-31 Locks, CV & Semaphores"
  - "《C++ Concurrency in Action》Ch.5 Memory Model & Atomics"
prerequisites:
  - "[[OS-01_受限直接执行用户态与内核态切换]]"
  - "[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]]"
status: todo
estimated_minutes: 45
tags:
  - OS
  - OSTEP
  - CAS
  - Spinlock
  - Futex
  - Semaphore
---

# OS-05：并发原语：CAS、自旋锁、互斥锁与信号量

> [!abstract] 🧭 本课定位
> 学完本课，你将明白多核下普通 `if (flag==0)` 为何必崩、自旋锁 TTAS 如何避免总线风暴、`futex` 为何需要三态防丢唤醒，以及条件变量为何铁律使用 `while`。
> - **上一课**：[[OS-04_按需分页写时复制CoW与页面置换]] ｜ **下一课**：[[OS-06_死锁四大条件与锁序破环防线]]
> - **跨学科联动**：[[OS-06_死锁四大条件与锁序破环防线]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

并发原语解决的是：**多个 CPU 核同时读写同一块内存时，如何既不算错账，又不在等待时把 CPU 算力空烧光。**

- **痛点 1（普通代码锁不住）**：`counter++` 在汇编里拆成“读到寄存器 $\rightarrow$ 加 1 $\rightarrow$ 写回内存”三步；两个核同时读到 `0` 再各自写回 `1`，直接发生**丢失更新**。
- **痛点 2（纯软件算法也失效）**：早期单核能靠“关中断”防打断，但多核下 Core 0 关中断挡不住 Core 1 改内存；而现代 CPU 的乱序执行与 **Store Buffer** 会重排读写顺序，让不加屏障的 Peterson 纯软件锁直接失效。
- **痛点 3（忙等 vs 休眠的效率两难）**：如果锁只占 10 纳秒，进内核切换线程（微秒级）比业务本身还慢 100 倍；但如果锁要占 10 毫秒，原地死循环空转又会烧光 100% CPU。

因此，操作系统和编程语言分层构建了并发原语大厦：**硬件原子指令（CAS）作地基 $\rightarrow$ 自旋锁扛纳秒级临界区 $\rightarrow$ `futex` 互斥锁兼顾无竞争与长等待 $\rightarrow$ 条件变量 信号量管协作通知**。

> [!summary] ⚡ 核心结论
> 1. **原子指令是信任根**：CPU 通过缓存一致性协议独占缓存行，把“读-比较-写”封装成不可分割的硬件单步（如 CAS `xchg`）。
> 2. **TTAS 远胜朴素 TAS**：抢锁失败后只在本地 L1 Cache 只读轮询并配 `cpu_relax()`，避免多核反复写总线引发缓存行乒乓。
> 3. **Linux `futex` = 用户态快速路径 + 内核态休眠**：无竞争时 1 条原子指令（~5ns，零系统调用）；有竞争时用 `0 / 1 / 2` 三态防丢失唤醒。
> 4. **条件变量铁律 `while` + 传 `mtx`**：传锁把“解锁与睡眠”绑成原子语义，`while` 抵御虚假唤醒与被其他线程截胡。

---

## 二、核心原理分步讲透

### 2.1 硬件地基：CAS 与内存序（为什么不能只谈原子性）

硬件提供两类核心原子指令：`atomic_exchange`（无条件写入新值并返回旧值）和 **CAS（Compare-And-Swap）**。

CAS 的语义等价于下面这段**硬件保证不可打断**的逻辑：只有当 `*ptr == expected` 时，才把 `desired` 写入 `*ptr` 并返回 `true`，否则返回 `false` 并更新 `expected` 为当前最新值。

加锁解锁还必须配合**内存序（Memory Order）**，否则编译器和 CPU 会把临界区里的代码重排到锁外面：
- **加锁用 `memory_order_acquire`**：保证临界区内的所有读写操作，**绝对不能提前重排到加锁之前**。
- **解锁用 `memory_order_release`**：保证临界区内的所有修改，**必须先对其他核可见，才能把锁清成 `0`**。

### 2.2 自旋锁进化：朴素 TAS 为何拖垮多核总线，TTAS 如何救场？

最朴素的自旋锁叫 **TAS（Test-and-Set）**：`while (xchg(&locked, 1) == 1) {}`。但它在多核下会制造一场性能灾难：

- **TAS 的缓存行乒乓**：即使锁正被 Core 0 拿着，Core 1/2/3 每次 `while` 循环都在发 `xchg` **原子写请求**，迫使 MESI 协议不停地把这条缓存行设为 Invalid 并抢占写权限，总线被废流量塞满。
- **TTAS（Test-and-Test-and-Set）的解法**：把抢锁拆成两层——先试一次 `xchg`；如果失败，就退回到普通的只读 `load` 循环（维持缓存行处于本地 `Shared` 状态），直到看见值变成 `0` 才再发起一次 `xchg` 抢锁，同时在自旋体里插入 `cpu_relax()`（x86 为 `pause`）降低功耗并防止超线程流水线冲突。

```mermaid
sequenceDiagram
    participant C0 as "Core 0 (持锁者)"
    participant Bus as "MESI 缓存一致性总线"
    participant C12 as "Core 1 & Core 2 (TTAS 等待者)"
    Note over C0,C12: "阶段 1: Core 0 持锁执行临界区"
    C12->>Bus: "只读 load(lock) -> 缓存行保持 Shared (S) 状态"
    Note right of C12: "本地 L1 静默轮询 + cpu_relax()，总线零写入流量"
    Note over C0,C12: "阶段 2: Core 0 解锁释放"
    C0->>Bus: "store(lock, 0) 广播缓存行失效"
    Bus-->>C12: "本地缓存行失效，重新读到 lock == 0"
    C12->>Bus: "各自发起 1 次 atomic_exchange 抢锁，仅 1 核胜出"
```

**自旋锁适用边界**：只适合**几十纳秒内的极短临界区**（如内核链表操作、硬中断上下文，因为中断里严禁睡眠）；用户态绝不能用自旋锁包裹 `malloc()`、I/O 或长循环，否则持锁线程时间片被抢占后，其余核会空烧 100% CPU。

### 2.3 Linux `futex` 互斥锁：两阶段加锁与 `0 / 1 / 2` 三态防丢唤醒

Linux 的 `pthread_mutex_t` 底层基于 **`futex`（Fast Userspace Mutex）**，核心思想是**“没冲突就不进内核，真冲突了才去内核睡觉”**。

```mermaid
flowchart TD
    TRY["pthread_mutex_lock()\n用户态执行 CAS(state, 0 -> 1)"] --> OK{"CAS 成功?\n(无竞争快速路径)"}
    OK -->|"是 (~5ns, 零系统调用)"| CRIT["进入临界区执行业务"]
    OK -->|"否 (锁已被占)"| SET2["原子执行 xchg(state, 2)\n标记: 锁被占且有等待者"]
    SET2 --> OLD{"旧值 == 0 ?\n(正好趁机捡漏抢到?)"}
    OLD -->|"是"| CRIT
    OLD -->|"否"| WAIT["调用 sys_futex(FUTEX_WAIT, 2)\n内核二次校验 *state==2 后挂起休眠"]
    WAIT -->|"被唤醒后重新抢锁"| SET2
    CRIT --> UNLOCK["解锁: old = xchg(state, 0)"]
    UNLOCK --> CONT{"old == 2 ?\n(有人在内核等吗?)"}
    CONT -->|"否 (old==1)"| DONE["纯用户态直接返回 (零系统调用)"]
    CONT -->|"是 (old==2)"| WAKE["调用 sys_futex(FUTEX_WAKE, 1)\n唤醒内核队列中的一个等待线程"]
```

**为什么 `state` 必须设计 `0 / 1 / 2` 三种状态（而不能只用 `0 / 1`）？**
- `0` 表示空闲，`1` 表示已加锁且**无人等待**，`2` 表示已加锁且**可能有人在内核排队**。
- 假设没有 `2`：线程 B 抢锁失败准备调用 `FUTEX_WAIT` 睡觉，但在进入内核前的一微秒，持锁线程 A 恰好解锁把 `state` 改回 `0`；如果 A 不知道有人正准备去睡，就不发唤醒，B 进内核后就会**永久睡死（丢失唤醒）**。
- 有了三态协议：B 睡前先用 `xchg(&state, 2)` 留下“有人在等”的字据；进内核后内核锁住队列再次校验 `*(&state) == 2`，若已被 A 改成 `0` 则直接返回 `-EAGAIN` 拒绝睡眠；A 解锁看到旧值是 `2` 就必须调 `FUTEX_WAKE` 唤醒队列。

### 2.4 条件变量（CV）与信号量（Semaphore）

互斥锁解决“**排他访问**”，而条件变量和信号量解决“**等某个条件成立再继续**”（如队列非空才能消费）。

| 原语 | 抢锁失败策略 | 支持跨线程释放 | 典型适用场景 | 核心注意事项 |
| :--- | :--- | :--- | :--- | :--- |
| **Spinlock（自旋锁）** | 忙等（占满 CPU） | 否 | 内核极短临界区、中断上下文 | 禁用于长临界区与单核用户态 |
| **Mutex（Futex 互斥锁）** | 无竞争用户态，冲突休眠 | 否（拥有者解锁） | 通用共享内存读写保护 | 无竞争 ~5ns；冲突微秒级切换 |
| **Condition Variable** | 原子解锁并挂入等待队列 | 通知者发 `signal` | 等业务状态成立（如队列非空） | 必绑 Mutex 且铁律用 `while` 重检 |
| **Semaphore（信号量）** | 计数器 `<= 0` 时休眠 | **是**（A 等，B 释放） | 连接池限流、生产者-消费者 | 本质是带计数器的线程安全信号 |

- **为什么 `pthread_cond_wait(&cond, &mtx)` 必须传 `mtx`**：如果先在外面 `unlock(&mtx)` 再调等待，中间一微秒生产者可能刚好发完 `signal`（打空丢失），消费者随后永久睡死；传锁进去能让内核在锁保护下原子完成“解锁 + 入队休眠”。
- **为什么必须用 `while` 而不是 `if`**：Linux 采用 **Mesa 语义**，线程被 `signal` 唤醒到重新抢到 `mtx` 之间存在时间窗口，队列里唯一的数据可能已被路过的另一个消费者抢光；此外 POSIX 允许系统信号触发**虚假唤醒（Spurious Wakeup）**，只有 `while` 重新校验业务条件才绝对安全。

> [!note]- 🔎 进阶拓展：x86 与 RISC-V 原子汇编实现 & CAS 的 ABA 问题
> 1. **真实汇编指令**：x86-64 的 CAS 是 `lock cmpxchg %edx, (%rdi)`（总线 缓存锁 + 全内存屏障）；RISC-V（A 扩展）则是 **LL/SC 指令对**：`lr.w.aq`（保留加载，硬件给缓存行打标记）配 `sc.w.rl`（条件存储，若期间其他核动过该地址则存储失败，软件循环重试）。
> 2. **CAS 的 ABA 问题**：无锁栈 `Top -> A -> B -> C` 中，线程 1 准备 `CAS(&Top, A, B)` 前被挂起；线程 2 弹出 `A` 和 `B` 并 `free(B)`，又在同地址复用压入新 `A`（栈变成 `Top -> A -> C`）。线程 1 醒来比对 `Top == A` 误判没变，直接把栈顶改成野指针 `B`！工程解法是用 **Tagged Pointer（双字宽 CAS `cmpxchg16b` 捆绑 `(ptr, version)`）** 或 **Hazard Pointer Epoch 延迟内存回收**。

---

## 本章用到的头文件、系统调用与命令参数拆解

> 基础接口与命令参数可参阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### C11 原子操作与对齐（`<stdatomic.h>`）

- `atomic_long` `atomic_int` 与 `atomic_fetch_add_explicit` `atomic_exchange_explicit` `atomic_load_explicit` `atomic_store_explicit`：`fetch_add` `exchange` 均返**修改前旧值**。加锁用 `memory_order_acquire`，解锁用 `memory_order_release`。C++ 对应 `std::atomic<T>`（`<atomic>`）。
- `_Alignas(64)`（C11 关键字，C++ 对应 `alignas(64)`）：按 64 字节缓存行对齐隔离跨线程计数器。
- `__builtin_ia32_pause()` `__asm__ volatile("yield" ::: "memory")`：TTAS 自旋等待提示指令，降低功耗与超线程流水线冲突。

### POSIX 线程、互斥锁与条件变量（`<pthread.h>`）

- `pthread_create` `pthread_join`：**成功返 `0`，失败直接返回正错误码（不置 `errno`）**——绝不能用 `if (rc == -1)` 或 `perror` 判错，要用 `strerror(rc)`。
- `pthread_mutex_lock` `pthread_mutex_unlock` `PTHREAD_MUTEX_INITIALIZER`：底层 `futex`；用户态长临界区一律用互斥锁而非自旋锁。
- `pthread_cond_wait(&cv, &mtx)` `pthread_cond_broadcast(&cv)` `PTHREAD_COND_INITIALIZER`：`wait` 在持锁下原子解锁挂起，唤醒后自动重加锁；**外层必用 `while` 循环重检业务条件**以防虚假唤醒。

### 计时与休眠

`clock_gettime(CLOCK_MONOTONIC, &ts)` 单调时钟计时；`usleep(50000)` 已标记废弃，新代码建议用 `nanosleep`。

### 本章编译与绑核命令

- `mkdir -p ~/cs-lab/os05-locks && cd ~/cs-lab/os05-locks`：创建并进入实验目录。
- `gcc -O2 -Wall -pthread src.c -o out`：`-pthread` 同时启用多线程宏与链接 `libpthread`。
- `taskset -c 0 ./exp2_tas_vs_ttas`：**Linux 专属**，将所有线程绑死在第 0 号逻辑核上复现单核自旋锁灾变。

---

## 三、动手实践：分步拆解与可运行实验

我们把实验拆成 **3 个各自独立、仅 25~40 行的最小程序**：先看普通加法如何丢数据 $\rightarrow$ 再测 TAS 与 TTAS 自旋锁差距与单核灾变 $\rightarrow$ 最后实操条件变量 `while` 范式。

### 步骤 1：创建独立实验工作目录

```bash
mkdir -p ~/cs-lab/os05-locks && cd ~/cs-lab/os05-locks
```

- **命令解释**：`mkdir -p` 递归创建实验目录，`&& cd` 成功后立刻切换进该目录。

### 实验 1：复现无锁丢失更新 vs 硬件 `atomic_fetch_add`

#### 1. 编写最小实验源码 `exp1_race_atomic.c`

4 个线程各自累加 100 万次（期望总和 `4000000`），分别用普通 `long` 和 C11 `atomic_long` 对比结果。

```bash
cat << 'EOF' > exp1_race_atomic.c
#include <stdio.h>
#include <stdatomic.h>
#include <pthread.h>

#define THREADS 4
#define ITERS   1000000

static long g_unsafe = 0;
static atomic_long g_atomic = 0;

static void *worker_unsafe(void *arg) {
    (void)arg;
    for (int i = 0; i < ITERS; i++) g_unsafe++; // 非原子读-改-写：多核交错必丢更新
    return NULL;
}

static void *worker_atomic(void *arg) {
    (void)arg;
    for (int i = 0; i < ITERS; i++) {
        atomic_fetch_add_explicit(&g_atomic, 1, memory_order_relaxed); // 单条 lock xadd
    }
    return NULL;
}

int main(void) {
    pthread_t th[THREADS];
    for (int i = 0; i < THREADS; i++) pthread_create(&th[i], NULL, worker_unsafe, NULL);
    for (int i = 0; i < THREADS; i++) pthread_join(th[i], NULL);
    printf("Unsafe counter = %ld (expect %d)\n", g_unsafe, THREADS * ITERS);

    for (int i = 0; i < THREADS; i++) pthread_create(&th[i], NULL, worker_atomic, NULL);
    for (int i = 0; i < THREADS; i++) pthread_join(th[i], NULL);
    printf("Atomic counter = %ld (expect %d)\n", atomic_load(&g_atomic), THREADS * ITERS);
    return 0;
}
EOF
```

#### 2. 编译 `exp1_race_atomic.c`

```bash
gcc -O2 -Wall -pthread exp1_race_atomic.c -o exp1_race_atomic
```

- **参数逐个解释**：
  - `-O2`：开启二级优化（贴近真实生产环境）。
  - `-Wall`：开启全部常用警告。
  - `-pthread`：同时在编译期定义多线程宏并在链接期引入 POSIX 线程库 `libpthread`。
  - `-o exp1_race_atomic`：指定输出可执行文件名。

#### 3. 运行并解读输出

```bash
./exp1_race_atomic
```

- **预期终端输出**：
  ```text
  Unsafe counter = 1648392 (expect 4000000)
  Atomic counter = 4000000 (expect 4000000)
  ```
- **关键字段怎么看**：`Unsafe` 每次运行结果都不一样且远小于 `4000000`，亲眼证明非原子 `++` 在多核下会丢失一半以上更新；而 `Atomic` 单条 `lock xadd` 指令严格精确。

---

### 实验 2：对比朴素 TAS vs TTAS 自旋锁，并用 `taskset` 体验单核灾变

#### 1. 编写自旋锁对比源码 `exp2_tas_vs_ttas.c`

对比 `tas_lock`、`ttas_lock` 与 `pthread_mutex_t` 在 4 线程高竞争下的耗时：

```bash
cat << 'EOF' > exp2_tas_vs_ttas.c
#include <stdio.h>
#include <stdatomic.h>
#include <pthread.h>
#include <time.h>

#define THREADS 4
#define ITERS   1000000

static inline void cpu_relax(void) {
#if defined(__x86_64__) || defined(__i386__)
    __builtin_ia32_pause(); // 降低自旋功耗并避免流水线重排惩罚
#elif defined(__aarch64__)
    __asm__ volatile("yield" ::: "memory");
#endif
}

typedef struct { atomic_int locked; } spinlock_t;

static inline void tas_lock(spinlock_t *l) {
    while (atomic_exchange_explicit(&l->locked, 1, memory_order_acquire)) cpu_relax();
}

static inline void ttas_lock(spinlock_t *l) {
    for (;;) {
        if (!atomic_exchange_explicit(&l->locked, 1, memory_order_acquire)) return;
        while (atomic_load_explicit(&l->locked, memory_order_relaxed)) cpu_relax(); // 本地只读自旋
    }
}

static inline void spin_unlock(spinlock_t *l) {
    atomic_store_explicit(&l->locked, 0, memory_order_release); // 保证临界区写先于解锁可见
}

static long g_cnt = 0;
static spinlock_t g_tas = {0}, g_ttas = {0};
static pthread_mutex_t g_mtx = PTHREAD_MUTEX_INITIALIZER;

static void *w_tas(void *p)  { (void)p; for (int i=0;i<ITERS;i++){ tas_lock(&g_tas);   g_cnt++; spin_unlock(&g_tas); } return NULL; }
static void *w_ttas(void *p) { (void)p; for (int i=0;i<ITERS;i++){ ttas_lock(&g_ttas); g_cnt++; spin_unlock(&g_ttas); } return NULL; }
static void *w_mtx(void *p)  { (void)p; for (int i=0;i<ITERS;i++){ pthread_mutex_lock(&g_mtx); g_cnt++; pthread_mutex_unlock(&g_mtx); } return NULL; }

static void bench(const char *name, void *(*fn)(void *)) {
    pthread_t th[THREADS]; struct timespec t0, t1; g_cnt = 0;
    clock_gettime(CLOCK_MONOTONIC, &t0);
    for (int i = 0; i < THREADS; i++) pthread_create(&th[i], NULL, fn, NULL);
    for (int i = 0; i < THREADS; i++) pthread_join(th[i], NULL);
    clock_gettime(CLOCK_MONOTONIC, &t1);
    double ms = (t1.tv_sec - t0.tv_sec) * 1e3 + (t1.tv_nsec - t0.tv_nsec) / 1e6;
    printf("%-10s | result=%ld | time=%7.2f ms\n", name, g_cnt, ms);
}

int main(void) {
    bench("TAS Spin",   w_tas);
    bench("TTAS Spin",  w_ttas);
    bench("PthreadMtx", w_mtx);
    return 0;
}
EOF
```

#### 2. 编译并多核正常运行

```bash
gcc -O2 -Wall -pthread exp2_tas_vs_ttas.c -o exp2_tas_vs_ttas && ./exp2_tas_vs_ttas
```

- **预期终端输出**（4 核及以上 CPU）：
  ```text
  TAS Spin   | result=4000000 | time= 198.40 ms
  TTAS Spin  | result=4000000 | time=  76.20 ms
  PthreadMtx | result=4000000 | time= 112.10 ms
  ```
- **关键字段怎么看**：`TTAS Spin` 只用一半不到时间胜过 `TAS Spin`，证明把循环里的原子写换成只读 `load` 极大减少了 MESI 总线风暴。

#### 3. 用 `taskset` 强制单核运行，亲眼看自旋锁灾变

```bash
taskset -c 0 ./exp2_tas_vs_ttas
```

- **参数逐个解释**：
  - `taskset`：Linux 修改进程 CPU 亲和性（Affinity）的工具。
  - `-c 0`：指定 CPU 核心列表（`-c` = `--cpu-list`），强制把这 4 个线程全部绑死在第 `0` 号逻辑核上分时抢占。
- **预期现象解读**：在单核下，一旦持锁线程被时间片抢占，其余 3 个线程醒来后只能在同一颗核上空转自旋烧完整片时间片，导致 `TAS` `TTAS` 耗时暴涨数倍，反而远慢于知道主动让出 CPU 去休眠的 `PthreadMtx`！

---

### 实验 3：验证条件变量（`pthread_cond_wait` + `while` 范式）

#### 1. 编写生产者-消费者小实验 `exp3_cond_while.c`

```bash
cat << 'EOF' > exp3_cond_while.c
#include <stdio.h>
#include <pthread.h>
#include <unistd.h>

static pthread_mutex_t g_mtx = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t  g_cv  = PTHREAD_COND_INITIALIZER;
static int g_items = 0; // 共享缓冲区当前货物数

static void *consumer(void *arg) {
    long id = (long)arg;
    pthread_mutex_lock(&g_mtx);
    while (g_items == 0) { // 铁律用 while：防止被其他消费者截胡或虚假唤醒
        pthread_cond_wait(&g_cv, &g_mtx); // 内部原子解锁并挂起，醒来后自动重新加锁
    }
    g_items--;
    printf("[Consumer %ld] consumed 1 item, left=%d\n", id, g_items);
    pthread_mutex_unlock(&g_mtx);
    return NULL;
}

int main(void) {
    pthread_t c1, c2;
    pthread_create(&c1, NULL, consumer, (void *)1);
    pthread_create(&c2, NULL, consumer, (void *)2);
    usleep(50000); // 等两个消费者都进入 wait 状态

    pthread_mutex_lock(&g_mtx);
    g_items = 2;
    pthread_cond_broadcast(&g_cv); // 一次性唤醒所有等待者，靠 while 保证各自安全抢占
    pthread_mutex_unlock(&g_mtx);

    pthread_join(c1, NULL);
    pthread_join(c2, NULL);
    return 0;
}
EOF
```

#### 2. 编译并运行

```bash
gcc -O2 -Wall -pthread exp3_cond_while.c -o exp3_cond_while && ./exp3_cond_while
```

- **预期输出**：两个消费者安全依次取走 1 个货物，分别输出 `left=1` 和 `left=0`，绝对不会出现 `left=-1` 的超卖崩溃。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：条件变量用 `if` 判断条件，遭遇虚假唤醒或被插队崩溃

```diff
  pthread_mutex_lock(&mtx);
- // ❌ 错误：虚假唤醒或被其他消费者截胡后，直接对空队列 pop 崩溃！
- if (queue_is_empty(&q)) {
-     pthread_cond_wait(&not_empty, &mtx);
- }
+ // ✅ 正确：铁律使用 while 循环重检条件（Mesa 语义标准范式）
+ while (queue_is_empty(&q)) {
+     pthread_cond_wait(&not_empty, &mtx);
+ }
  item = queue_pop(&q);
  pthread_mutex_unlock(&mtx);
```
**原因**：从 `signal` 发出到等待线程重新抢回 `mtx` 之间，队列可能已被别的消费者清空；加上系统信号会引发虚假唤醒，唯有 `while` 能保证出循环时条件一定成立。

### 4.2 踩坑 2：坑位 2：跨线程计数器挤在同一条 64B 缓存行，触发伪共享（False Sharing）

```diff
  struct ThreadStat {
-     atomic_long count; // ❌ 错误：8 字节紧凑排列，相邻线程变量撞进同一 64B Cache Line 互踢失效
+     _Alignas(64) atomic_long count; // ✅ 正确：按 64 字节（C++17 用 hardware_destructive_interference_size）隔离
  };
```
**原因**：CPU 缓存一致性按 64B 缓存行同步；两个核各改相邻 8 字节字段会让整条缓存行在核间疯狂失效，跑得比用单把互斥锁还慢。

### 4.3 踩坑 3：坑位 3：在用户态用自旋锁保护 `malloc()` 或磁盘 I/O

```diff
- tas_lock(&g_spin);
- void *p = malloc(1024 * 1024); // ❌ 错误：malloc 可能触发 mmap/缺页甚至睡眠，其余核会烧满 100% CPU 等它
- tas_unlock(&g_spin);
+ pthread_mutex_lock(&g_mtx);
+ void *p = malloc(1024 * 1024); // ✅ 正确：长耗时或可能阻塞的操作一律用可休眠互斥锁
+ pthread_mutex_unlock(&g_mtx);
```
**原因**：用户态线程无法关闭时钟中断，一旦持自旋锁发生缺页睡眠或时间片耗尽（Lock Holder Preemption），其余等待核不仅白烧 CPU，还会挤占算力拖慢持锁者恢复运行。

---

## 五、自测与面试追问

1. 为什么在用户态极度不建议手写自旋锁去保护包含磁盘 I/O 或 `malloc()` 的临界区？
2. 什么是 CAS 的 **ABA 问题**？在无锁栈中如何破坏内存安全，工程上怎么解决？
3. 为什么 `pthread_cond_wait(&cond, &mtx)` 必须把互斥锁 `mtx` 传进去，而不能在外部手动先 `unlock` 再等待？

> [!tip]- 💡 点击查看解析
> **1. 用户态长临界区自旋锁灾变（Lock Holder Preemption）**
> - 用户态无权关闭时钟中断；持锁线程一旦时间片耗尽被换下 CPU（或调 `malloc` 缺页等待 Swap），其余几颗核会死死空转烧满 100% CPU，同时挤占算力拖慢持锁线程重新上台释放锁。
>
> **2. CAS 的 ABA 问题与解法**
> - **现场**：无锁栈 `Top -> A -> B -> C`。线程 1 读出 `A` 与 `B` 准备 `CAS(&Top, A, B)` 时被挂起；线程 2 弹出 `A` 和 `B` 并 `free(B)`，又复用同地址压回新 `A`（栈变成 `Top -> A -> C`）。
> - **后果**：线程 1 醒来比对 `Top == A` 成功，直接把栈顶篡改为已释放的野指针 `B`！
> - **解法**：用带递增版本号的**宽 CAS（Tagged Pointer `cmpxchg16b`）**捆绑比对 `(ptr, version)`，或用 **Hazard Pointer Epoch-Based Reclamation** 延迟回收。
>
> **3. `pthread_cond_wait` 必须传锁的原因**
> - 防止**丢失唤醒（Lost Wakeup）**：若手动先 `unlock(&mtx)` 再 `sleep()`，中间微秒缝隙里生产者可能抢先发完 `signal()`（打空丢失），消费者随后 `sleep()` 永久睡死。`pthread_cond_wait` 在内核锁保护下把“解锁”与“入队休眠”做成原子语义操作。

---

## 六、本课通关打卡

- [ ] 我能画出 Linux `futex` 的两条路径，并讲清为什么必须用 `0 / 1 / 2` 三种状态防止丢失唤醒。
- [ ] 我已分别运行 `exp1_race_atomic`、`exp2_tas_vs_ttas`（含 `taskset -c 0` 单核验证）与 `exp3_cond_while`，亲眼印证了丢失更新、TTAS 优势与单核自旋灾变。
- [ ] 我能讲清条件变量用 `while` + 传 `mtx` 的原因、伪共享 `_Alignas(64)` 防线，以及 CAS 的 ABA 问题解法。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 自旋锁（Spinlock）和互斥锁（Mutex）在抢锁失败时的行为有什么不同？各自适用于什么场景？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：自旋锁抢不到锁就在用户或内核循环里空转忙等，不让出 CPU；互斥锁（如 `<pthread.h>` 的 `pthread_mutex_lock`）抢不到时会挂起睡眠，让出 CPU 并引发上下文切换。
> - **原理解释**：如果临界区执行时间极短（例如只改几个内存字段，远小于两次上下文切换的微秒级耗时），用自旋锁避免线程睡下去再被唤醒的开销反而更划算；但如果临界区包含磁盘 I/O、网络等待或复杂计算，必须用互斥锁把 CPU 让给其他有活干的线程。
> - **常见误区**：以为自旋锁“永远比互斥锁快”，在长临界区或高争用场景下，自旋锁会把 CPU 烧成 100% 空转却没有任何业务产出。

### 2. [易混辨析] 单核 CPU 上使用自旋锁有什么隐患？为什么多核场景下短临界区才适合自旋锁？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：单核 CPU 上同时只能跑一个线程，等待线程自旋忙等时，持有锁的线程根本没机会上 CPU 释放锁，只能傻等时间片耗尽被强制抢占。
> - **原理解释**：在多核 CPU 上，核心 A 正在持有锁飞快干活，核心 B 自旋几十纳秒就能立刻接手，这叫“以极短的忙等换掉昂贵的上下文切换”。而单核上忙等没有任何并发推进效果，纯属浪费整段剩余时间片。
> - **常见误区**：只看锁保护的代码行数少就无脑上自旋锁，忽略了运行环境是否为单核容器或线程数远超物理核心数（过度订阅）。

### 3. [机制追问] 什么是 CAS（Compare-And-Swap）原子指令？硬件上为什么能保证它的“比较并交换”不被打断？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：CAS 包含三个操作数（内存地址、预期旧值、新值），仅当内存当前值等于预期旧值时才写入新值；x86 下靠 `lock cmpxchg` 前缀锁住缓存行（或总线）来保证多核原子性。
> - **原理解释**：现代 CPU 很少真的锁死整条内存总线，而是利用缓存一致性协议（MESI）先独占目标 Cache Line，在执行期间阻止其他核心访问该缓存行，从而把“读 比较 写”三步打包成硬件级不可分割的原子操作。C++ 中可通过 `<atomic>` 的 `compare_exchange_weak` 或 `compare_exchange_strong` 使用。
> - **常见误区**：以为 CAS 无锁循环就一定比互斥锁快——在几十个线程同时疯抢同一个热变量时，CAS 会反复失败重试并引发缓存行风暴，吞吐量可能骤降。

### 4. [易混辨析] 二元信号量（Binary Semaphore）和互斥锁（Mutex）有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：互斥锁有严格的“所有权”概念，必须由加锁的同一线程负责解锁；信号量（`<semaphore.h>` 的 `sem_wait` `sem_post`）只是计数协调原语，可以由 A 线程等待、B 线程释放。
> - **原理解释**：互斥锁专门用于保护临界区，因为有所有权，内核还能实现优先级继承防反转以及错误检查（如重复解锁检测）。信号量的计数初值可以是任意非负整数，既可以做资源池限流，也可以做跨线程事件通知。
> - **常见误区**：把初值为 1 的信号量完全等同于互斥锁，忘记了它在谁能解锁和优先级反转处理上的语义差异。

### 5. [机制追问] 使用条件变量等待条件时，为什么必须用 `while` 循环检查条件，而不能用 `if`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：为了防御“虚假唤醒（Spurious Wakeup）”以及“唤醒后锁被其他线程抢先拿走并把条件改回不满足”这两种情况。
> - **原理解释**：调用 `<pthread.h>` 的 `pthread_cond_wait(&cond, &mtx)`（或 C++ `<condition_variable>` 的 `wait`）返回时，只代表“有人可能发过通知，且你重新拿回了锁”，并不保证业务条件此刻真的成立。用 `while (!ready)` 可以确保只有条件确实为真时才继续向下执行。
> - **常见误区**：以为“只要我只发了一次 `signal` 且只有一个消费者”，用 `if` 就绝对安全——POSIX 明确允许操作系统因内部信号等原因产生虚假唤醒。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS-04_按需分页写时复制CoW与页面置换]]
- **下一课**：[[OS-06_死锁四大条件与锁序破环防线]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: LAB-05
title: Shell Lab（tsh）：手写 Unix Shell 作业控制、进程组与零竞态信号回收
aliases:
  - LAB-05
  - Shell Lab通关攻略
  - tsh作业控制与进程组
module: 04_深入理解计算机系统/02_CSAPP七大封神Lab逐关拆解篇
source_books:
  - "CMU 15-213 / CS:APP 3rd Ed. Lab 5 (Shell Lab: tsh.c)"
  - "《深入理解计算机系统》第8章 §8.5 信号与非本地跳转"
prerequisites:
  - "[[CSAPP-08_异常控制流中断进程与Linux信号安全]]"
status: todo
estimated_minutes: 60
tags:
  - csapp-lab
  - shell-lab
  - process-group
  - job-control
  - race-condition
---

# LAB-05：Shell Lab（tsh）：手写 Unix Shell 作业控制、进程组与零竞态信号回收

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底掌握 Unix Shell 的进程组隔离、`sigprocmask` 无竞态作业表同步、`waitpid` 三态收割与 `sigsuspend` 原子休眠等待机制。
> - **上一课**：[[LAB-04_Cache_Lab手写LRU与矩阵分块]] ｜ **下一课**：[[LAB-06_Malloc_Lab分离空闲链表堆分配器]]
> - **跨学科联动**：[[CSAPP-08_异常控制流中断进程与Linux信号安全]] · [[OS-03_CPU调度MLFQ与Linux_CFS红黑树]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

把 Shell 想象成一家餐厅的前台领班，每次执行命令就像 `fork()` 派一名厨师（子进程）进后厨炒菜。如果直接裸写 `fork` + `wait`，在并发与终端交互下会立刻撞上四大灾难：

1. **按 `Ctrl+C` 退菜，领班自己也被开除**：子进程默认和 Shell 共享同一个进程组，一旦转发中断信号给进程组，Shell 自己和所有后台作业会被一锅端。
2. **幽灵任务永久泄漏（Add-Delete 竞态）**：子进程刚 `fork()` 就秒退并触发 `SIGCHLD` 执行 `deletejob()`，结果父进程后脚才执行 `addjob()`，作业表里从此留下一个永远删不掉的假任务。
3. **干等前台的死锁或空转**：在 `waitfg()` 里写 `sleep(1)` 会让短命令白等 1 秒，写空循环会烧满 100% CPU，而“先解封掩码再 `pause()`”又会在两条系统调用间隙丢信号导致永久死睡。
4. **多进程信号合并与孙子进程逃逸**：`SIGCHLD` 是不排队的位图信号，多个子进程同时退出只触发一次处理函数；若不用 `while` 循环收割或 `kill` 漏掉负号，就会遗留大量僵尸进程。

> [!summary] ⚡ 核心结论
> 1. **进程组隔离**：子进程 `fork()` 后、`execve()` 前必须调用 `setpgid(0, 0)` 自立门户；转发 `SIGINT` `SIGTSTP` `SIGCONT` 时必须用 **`kill(-fg_pid, sig)`**（负号表示广播给整个前台进程组）。
> 2. **消灭 Add-Delete 竞态三步曲**：`fork()` 前先用 `sigprocmask` 阻塞 `SIGCHLD` → 父进程安全 `addjob()`、子进程恢复掩码后再 `execve()` → 父进程恢复掩码。
> 3. **单点三态收割**：全程序只在 `sigchld_handler` 一处用 `while` 循环调用 `waitpid(-1, &status, WNOHANG | WUNTRACED)`，区分正常退出（删表）、信号终止（打印并删表）和暂停（改为 `ST`）。
> 4. **零空转原子等前台**：`waitfg()` 在阻塞全部信号的条件下循环调用 `sigsuspend(&prev)`，做到 0% CPU 占用与零信号丢失。

---

## 二、核心原理分步讲透

### 2.1 无竞态作业启动与回收全时序

```mermaid
sequenceDiagram
    participant Shell as "tsh 主进程 (PGID = S)"
    participant Kernel as "Linux 内核"
    participant Child as "前台子进程 (PGID = C)"
    Shell->>Kernel: "1. sigprocmask(SIG_BLOCK, SIGCHLD)"
    Shell->>Child: "2. fork() 创建子进程"
    Child->>Kernel: "3. setpgid(0, 0) 自立新进程组"
    Child->>Kernel: "4. sigprocmask(SIG_SETMASK, prev) 恢复掩码"
    Child->>Child: "5. execve(argv[0], argv, environ) 替换程序"
    Shell->>Shell: "6. addjob(jobs, pid, FG) 安全入表"
    Shell->>Kernel: "7. waitfg(): 循环调用 sigsuspend(&prev)"
    Child-->>Kernel: "8. 退出或 Ctrl+C / Ctrl+Z -> 投递 SIGCHLD"
    Kernel-->>Shell: "9. 唤醒 sigchld_handler 循环 waitpid 收割"
    Shell->>Shell: "10. deletejob 或改状态为 ST -> 返回提示符"
```

### 2.2 进程组隔离与 `waitpid` 三态分发

```mermaid
flowchart TD
    TTY["终端按下 Ctrl+C 或 Ctrl+Z"] -->|"投递给 tsh 主进程"| TSH["tsh Shell (PID=100, PGID=100)"]
    TSH -->|"kill(-201, sig) 负号发给整组"| FG["前台进程组 (PGID=201, 含子进程与孙子进程)"]
    TSH -.->|"已 setpgid(0,0) 隔离, 不受影响"| BG["后台进程组 (PGID=305)"]

    FG -->|"状态变化触发 SIGCHLD"| WP["waitpid(-1, &st, WNOHANG | WUNTRACED)"]
    WP -->|"WIFEXITED(st)"| S1["正常退出 -> deletejob(pid)"]
    WP -->|"WIFSIGNALED(st)"| S2["信号终止 -> 打印提示并 deletejob(pid)"]
    WP -->|"WIFSTOPPED(st)"| S3["被暂停 (Ctrl+Z) -> job->state = ST"]
```

### 2.3 消灭 Add-Delete 竞态的 `sigprocmask` 三步曲

为什么子进程在 `execve()` 之前**必须把信号阻塞掩码恢复成 `prev`**？

POSIX 规定：`execve()` 会重置自定义的信号处理函数为默认行为（`SIG_DFL`），**但它会原样保留进程的信号阻塞掩码（Blocked Bitmask）**。如果子进程不调用 `sigprocmask(SIG_SETMASK, &prev, nullptr)`，被启动的新程序（如 `vim` 或子 `bash`）就会永久屏蔽 `SIGCHLD`，导致它自己无法回收孙子进程！

### 2.4 为什么 `sigsuspend(&prev)` 是等待前台任务的唯一正解？

很多初学者想省事，写成“先解封 `SIGCHLD`，再调用 `pause()` 休眠”。这是极其危险的并发 Bug：如果信号恰巧在**解封之后、`pause()` 尚未执行之前**的微秒级窗口里到达并处理完毕，进程随后会一头扎进 `pause()` **永久死睡**。

`sigsuspend(&prev)` 在内核锁的保护下，把**“临时恢复旧掩码 `prev` + 进程挂起休眠”**合二为一成一条不可打断的**原子操作**；当信号处理函数返回时，它又自动把掩码还原成全阻塞态，100% 消除信号丢失窗口。

### 2.5 核心系统调用与标志位速查表

| 系统调用 | 关键参数 标志位 | 底层作用 |
| :--- | :--- | :--- |
| `setpgid(0, 0)` | `pid=0, pgid=0` | 将当前子进程的 PGID 设为自身 PID，与 Shell 彻底隔离 |
| `kill(-pid, sig)` | 第 1 参数取**负值** | 向 PGID 为 `pid` 的**整个进程组**（含孙子进程）广播信号 |
| <code>waitpid(-1, &amp;st, WNOHANG &#124; WUNTRACED)</code> | <code>WNOHANG &#124; WUNTRACED</code> | 非阻塞轮询所有已终止**或已暂停**的子进程 |
| `sigsuspend(&prev)` | 恢复前的掩码指针 | 原子地“解除阻塞 + 休眠”，Handler 返回后自动恢复原掩码 |

> [!note]- 🔎 进阶拓展：评测 16 个 Trace 常见丢分点与多线程架构边界
> - **`trace05`–`trace08`**：漏掉 `setpgid(0, 0)` 或 `kill` 没加负号，孙子进程（`mysplit`）逃逸。
> - **`trace09`–`trace10`**：`do_bgfg` 唤醒必须用 `kill(-job->pid, SIGCONT)`；若是 `fg`，必须紧接着调用 `waitfg(job->pid)`。
> - **`trace14` & `trace16`**：`trace14` 要求严格校验非法输入（`fg` 无参数、`fg a`、`fg %99`）；`trace16` 从外部直接给子进程发 `SIGTSTP`，专测 `waitpid` 是否带了 `WUNTRACED`。
> - **多线程工程边界**：`sigprocmask` 屏蔽信号的同步法**只适用于单线程进程**；现代多线程 C++ 服务必须用专职线程调用 `sigwait`，或使用 Linux `signalfd` 把信号变成可读的文件描述符接入 `epoll`。

---

## 三、动手实践：分步拆解与可运行实验

我们用 C++20 编写一个自包含的迷你 `tsh` 实验程序，完整串起 **无竞态启动前台作业 `sleep 1` → 发送 `SIGTSTP` 暂停整组 → `sigsuspend` 捕获 `ST` → 发送 `SIGCONT` 唤醒并回收** 的全生命周期。

### 3.1 按功能模块拆解核心代码

#### 模块 A：作业表数据结构与查找原语

```cpp
enum JobState { UNDEF = 0, FG = 1, BG = 2, ST = 3 };
struct Job {
    pid_t pid = 0;
    JobState state = UNDEF;
};
static Job g_jobs[8]{}; // 简化版全局作业表

void add_job(pid_t pid, JobState st) { for (auto& j : g_jobs) if (j.pid == 0) { j = {pid, st}; return; } }
void del_job(pid_t pid) { for (auto& j : g_jobs) if (j.pid == pid) { j = {0, UNDEF}; return; } }
Job* find_job(pid_t pid) { for (auto& j : g_jobs) if (j.pid == pid) return &j; return nullptr; }
pid_t fg_pid() { for (auto& j : g_jobs) if (j.state == FG) return j.pid; return 0; }
```

- **为什么这么写**：全程序用固定数组存放作业状态，避免在信号处理函数 `sigchld_handler` 内执行异步不安全的动态内存分配（`malloc` `new`）。

#### 模块 B：`sigchld_handler` 单点三态收割机

```cpp
void sigchld_handler(int /*sig*/) {
    int old_errno = errno; // 铁律：进入 Handler 必先保存 errno!
    sigset_t mask_all, prev;
    sigfillset(&mask_all);

    int status = 0;
    pid_t pid;
    while ((pid = waitpid(-1, &status, WNOHANG | WUNTRACED)) > 0) {
        sigprocmask(SIG_BLOCK, &mask_all, &prev); // 访问全局 g_jobs 前阻塞全部信号
        if (WIFEXITED(status) || WIFSIGNALED(status)) {
            del_job(pid); // 正常退出或信号杀死 -> 彻底删除
        } else if (WIFSTOPPED(status)) {
            if (auto* j = find_job(pid)) j->state = ST; // 被暂停 -> 保留在表，改为 ST
        }
        sigprocmask(SIG_SETMASK, &prev, nullptr);
    }
    errno = old_errno; // 退出前恢复 errno
}
```

- **为什么这么写**：必须用 `while` 循环把当前所有状态变化的子进程一次收割干净；`WNOHANG` 保证没有可收割子进程时立即返回 0 而不阻塞主程序；`WUNTRACED` 负责捞出被 `SIGTSTP` 暂停的子进程。
- **不这么写会怎样**：若用 `if` 代替 `while`，当两个子进程同时退出时内核只投递 1 个 `SIGCHLD`，第 2 个子进程会永久变成 `<defunct>` 僵尸进程；若不保存 `errno`，Handler 里的 `waitpid` 报错 `ECHILD` 会破坏主线程的系统调用错误码。

#### 模块 C：无竞态启动前台作业与进程组隔离

```cpp
    sigprocmask(SIG_BLOCK, &mask_chld, &prev); // 1. fork 前先阻塞 SIGCHLD
    pid_t pid = fork();
    if (pid == 0) {
        setpgid(0, 0);                        // 2. 子进程自立新进程组
        sigprocmask(SIG_SETMASK, &prev, nullptr); // 3. exec 前必须恢复掩码!
        execlp("sleep", "sleep", "1", nullptr);
        _exit(127); // exec 失败用 _exit，避免冲刷父进程 stdio 缓冲区
    }
    sigprocmask(SIG_BLOCK, &mask_all, nullptr);
    add_job(pid, FG);                         // 4. 在 SIGCHLD 阻塞期内安全入表
    sigprocmask(SIG_SETMASK, &prev, nullptr); // 5. 解封信号
```

- **为什么这么写**：`execlp` 失败时调用 `_exit(127)` 而非 `exit(127)`，是为了防止子进程把从父进程复制过来的未刷新 `stdout` 缓冲再冲刷打印一遍。

#### 模块 D：`sigsuspend` 原子等前台与 `SIGTSTP` `SIGCONT` 闭环

```cpp
    usleep(50000);           // 等待 50ms 确保子进程已完成 exec 进入 sleep
    kill(-pid, SIGTSTP);     // 负号：向整个前台进程组发送暂停信号
    sigprocmask(SIG_BLOCK, &mask_all, &prev);
    while (fg_pid() == pid) {
        sigsuspend(&prev);   // 原子解封并休眠，直到 sigchld_handler 把状态改为 ST
    }
    find_job(pid)->state = FG;
    kill(-pid, SIGCONT);     // 模拟 fg 命令，向整组发 SIGCONT 唤醒并再次等待结束
    while (fg_pid() == pid) {
        sigsuspend(&prev);
    }
    sigprocmask(SIG_SETMASK, &prev, nullptr);
```

- **为什么这么写**：`while (fg_pid() == pid)` 是必须的循环条件，因为进程在 `sigsuspend` 期间可能被其他信号（如 `SIGINT` 或无关后台任务结束）唤醒，醒来后必须重新检查前台任务状态是否真的改变。

### 3.2 分步动手实验（命令逐条拆解）

#### 步骤 1：创建并进入实验目录

```bash
mkdir -p ~/cs-lab/lab-05 && cd ~/cs-lab/lab-05
```

- **参数与符号逐个解释**：
  - `mkdir -p`：递归创建 `~/cs-lab/lab-05`，目录已存在时不报错。
  - `&&`：确保创建成功后再执行 `cd` 切换进去。
- **预期输出**：无屏幕输出，终端当前路径切换为 `~/cs-lab/lab-05`。

#### 步骤 2：写入完整拼装源码 `lab05_mini_tsh.cpp`

```bash
cat << 'EOF' > lab05_mini_tsh.cpp
#include <cerrno>
#include <csignal>
#include <iostream>
#include <sys/wait.h>
#include <unistd.h>

enum JobState { UNDEF = 0, FG = 1, BG = 2, ST = 3 };
struct Job {
    pid_t pid = 0;
    JobState state = UNDEF;
};

static Job g_jobs[8]{};

void add_job(pid_t pid, JobState st) {
    for (auto& j : g_jobs) if (j.pid == 0) { j = {pid, st}; return; }
}
void del_job(pid_t pid) {
    for (auto& j : g_jobs) if (j.pid == pid) { j = {0, UNDEF}; return; }
}
Job* find_job(pid_t pid) {
    for (auto& j : g_jobs) if (j.pid == pid) return &j;
    return nullptr;
}
pid_t fg_pid() {
    for (auto& j : g_jobs) if (j.state == FG) return j.pid;
    return 0;
}

void sigchld_handler(int /*sig*/) {
    int old_errno = errno;
    sigset_t mask_all, prev;
    sigfillset(&mask_all);

    int status = 0;
    pid_t pid;
    while ((pid = waitpid(-1, &status, WNOHANG | WUNTRACED)) > 0) {
        sigprocmask(SIG_BLOCK, &mask_all, &prev);
        if (WIFEXITED(status) || WIFSIGNALED(status)) {
            del_job(pid);
        } else if (WIFSTOPPED(status)) {
            if (auto* j = find_job(pid)) j->state = ST;
        }
        sigprocmask(SIG_SETMASK, &prev, nullptr);
    }
    errno = old_errno;
}

int main() {
    struct sigaction sa{};
    sa.sa_handler = sigchld_handler;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = SA_RESTART;
    sigaction(SIGCHLD, &sa, nullptr);

    sigset_t mask_chld, mask_all, prev;
    sigfillset(&mask_all);
    sigemptyset(&mask_chld);
    sigaddset(&mask_chld, SIGCHLD);

    sigprocmask(SIG_BLOCK, &mask_chld, &prev);
    pid_t pid = fork();
    if (pid == 0) {
        setpgid(0, 0);
        sigprocmask(SIG_SETMASK, &prev, nullptr);
        execlp("sleep", "sleep", "1", nullptr);
        _exit(127);
    }

    sigprocmask(SIG_BLOCK, &mask_all, nullptr);
    add_job(pid, FG);
    sigprocmask(SIG_SETMASK, &prev, nullptr);
    std::cout << "[tsh] Started FG job pid=" << pid << " (PGID=" << getpgid(pid) << ")\n";

    usleep(50000);
    kill(-pid, SIGTSTP);

    sigprocmask(SIG_BLOCK, &mask_all, &prev);
    while (fg_pid() == pid) {
        sigsuspend(&prev);
    }
    std::cout << "[tsh] Job " << pid << " stopped! state=" << find_job(pid)->state << " (3=ST)\n";

    find_job(pid)->state = FG;
    kill(-pid, SIGCONT);
    std::cout << "[tsh] Sent SIGCONT to -" << pid << ", waiting for completion via sigsuspend...\n";

    while (fg_pid() == pid) {
        sigsuspend(&prev);
    }
    sigprocmask(SIG_SETMASK, &prev, nullptr);

    std::cout << "[tsh] Job " << pid << " cleanly finished & reaped!\n";
    return 0;
}
EOF
```

- **参数与符号逐个解释**：
  - `cat << 'EOF' > lab05_mini_tsh.cpp`：原样写入源码文件（注意本实验依赖 POSIX `<unistd.h>` 与 `<sys/wait.h>`，需在 Linux macOS WSL2 下运行）。
- **预期输出**：无错误输出，生成 `lab05_mini_tsh.cpp`。

#### 步骤 3：编译实验程序

```bash
g++ -std=c++20 -O2 -Wall -Wextra lab05_mini_tsh.cpp -o lab05
```

- **参数与符号逐个解释**：
  - `g++`：GNU C++ 编译器。
  - `-std=c++20`：使用 C++20 标准。
  - `-O2`：开启二级优化（同时考验代码在编译器优化下没有缺失 `volatile` 原子性引起的竞态死循环）。
  - `-Wall -Wextra`：开启所有常见与额外编译器警告。
  - `-o lab05`：输出可执行文件名为 `lab05`。
- **预期输出**：静默返回即代表编译成功。

#### 步骤 4：运行实验并逐行解读输出

```bash
./lab05
```

- **参数与符号逐个解释**：
  - `./lab05`：运行当前目录下刚刚编译好的迷你 Shell 实验程序。
- **预期输出与关键字段解读**：

```text
[tsh] Started FG job pid=25812 (PGID=25812)
[tsh] Job 25812 stopped! state=3 (3=ST)
[tsh] Sent SIGCONT to -25812, waiting for completion via sigsuspend...
[tsh] Job 25812 cleanly finished & reaped!
```

- **关键字段怎么看**：第 1 行的 `PGID=25812` 与 `pid=25812` 完全相等，证明 `setpgid(0, 0)` 成功把子进程独立成了新组长；第 2 行的 `state=3 (3=ST)` 证明 `WUNTRACED` 成功捕捉到了 `SIGTSTP` 暂停事件；第 3~4 行停顿约 1 秒后打印完成，证明 `SIGCONT` 成功唤醒 `sleep 1` 并最终在 `sigchld_handler` 中安全回收删除。

### 3.3 改一行对照小实验

- **实验 A（亲眼见证缺少 `WUNTRACED` 导致的死等）**：把 `sigchld_handler` 中的 `WNOHANG | WUNTRACED` 改为仅 `WNOHANG`，重新编译运行。你会发现程序**永久卡死在第 1 行输出之后**——因为没有 `WUNTRACED` 时，`waitpid` 根本抓不到被 `SIGTSTP` 暂停的子进程，`fg_pid()` 永远保持为 `pid`，导致 `sigsuspend` 无限死等。
- **实验 B（验证 `setpgid(0, 0)` 进程组隔离失效）**：注释掉子进程里的 `setpgid(0, 0);`，重新编译运行。你会发现第 1 行打印的 `PGID=` 不再等于子进程 `pid`，而是继承了父进程的 PGID，紧接着的 `kill(-pid, SIGTSTP)` 也会因为找不到该进程组而失败，导致程序后续卡住！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：`waitfg()` 用 `sleep(1)` 轮询或与信号处理器争抢 `waitpid`

```diff
- // ❌ 错误：既可能白等整整 1 秒导致测试超时，又可能被 -O2 优化成死循环
- while (fgpid(jobs) == pid) { sleep(1); }
+ // ✅ 正确：在持有全信号阻塞掩码下用 sigsuspend 原子休眠，微秒级唤醒且 0% CPU
+ sigprocmask(SIG_BLOCK, &mask_all, &prev);
+ while (fgpid(jobs) == pid) {
+     sigsuspend(&prev);
+ }
+ sigprocmask(SIG_SETMASK, &prev, nullptr);
```

- **原因**：全程序只允许在 `sigchld_handler` 一处调用 `waitpid`；`waitfg` 轮询既慢又烧 CPU，还存在判断后信号到达而白睡 1 秒的漏洞。

### 4.2 踩坑 2：信号转发漏负号，或未校验 `pid > 0` 导致 `kill(-0, sig)` 自杀

```diff
- // ❌ 错误：正号 pid 漏杀孙子进程；若未加锁保护导致 j->pid==0，kill(-0) 会杀掉整个 Shell 组
- struct job_t* j = getjobpid(jobs, pid);
- kill(j->pid, SIGINT);
+ // ✅ 正确：临界区全程阻塞信号，校验 pid > 0 后再对进程组取负号广播
+ sigprocmask(SIG_BLOCK, &mask_all, &prev);
+ struct job_t* j = getjobpid(jobs, pid);
+ if (j != nullptr && j->pid > 0) {
+     kill(-(j->pid), SIGINT);
+ }
+ sigprocmask(SIG_SETMASK, &prev, nullptr);
```

- **原因**：在 POSIX 中 `kill(0, sig)` 或 `kill(-0, sig)` 表示向**调用者自己所在的整个进程组**发信号，一旦读取到已清零的空槽位就会直接引发 Shell 自杀。

### 4.3 踩坑 3：`sigchld_handler` 用 `if` 代替 `while` 或忘记保存 `errno`

用 `if (waitpid(...) > 0)` 每次信号只能回收一个子进程，多个并发后台任务同时退出时必然漏掉一部分成为僵尸进程；另外任何信号处理器只要修改了 `errno` 却没在退出前还原，主程序里正在检查的 `errno` 就会被无声篡改。

---

## 五、自测与面试追问

1. **为什么子进程在 `execve()` 之前，必须把父进程阻塞的 `SIGCHLD` 掩码恢复回 `prev`？**
2. **在 Shell Lab 中，为什么 `fork()` 之前一定要阻塞 `SIGCHLD`？不阻塞会发生什么？**
3. **为什么 `sigsuspend(&prev)` 比“先 `sigprocmask(SIG_SETMASK, &prev)` 再 `pause()`”更安全？**
---

> [!tip]- 💡 点击查看解析
> 1. POSIX 规定：`execve()` 会重置自定义信号处理函数为 `SIG_DFL`，**但会原样保留进程的信号阻塞掩码（Blocked Bitmask）**。
>    - 如果子进程不调 `sigprocmask(SIG_SETMASK, &prev, nullptr)`，被启动的新程序（如 `vim` 或子 `bash`）将永久屏蔽 `SIGCHLD`，导致它无法回收自己创建的子进程。
> 2. 为了根治 **Add-Delete Race Condition（先删后加竞态）**。
>    - 若不提前阻塞，内核调度器可能先让子进程跑完退出并投递 `SIGCHLD`，使 `sigchld_handler` 抢在父进程 `addjob(pid)` 之前执行 `deletejob(pid)`（空删）。
>    - 随后父进程才把早已死亡的 `pid` 写入 `jobs[]`，由于该进程不可能再死第二次，这个幽灵条目将永久泄漏在作业表中。
> 3. 分开写是两条独立的系统调用：若在 `sigprocmask` 刚刚解封之后、`pause()` 尚未陷入休眠之前的微小窗口期，`SIGCHLD` 恰好递达并处理完毕，紧接着进程会一头扎进 `pause()` **永久死睡**。
>    - `sigsuspend(&prev)` 在内核锁保护下把“恢复掩码 + 挂起睡眠”合二为一为**原子操作**，100% 消除信号丢失窗口。

---

## 六、本课通关打卡

- [ ] 已分步创建并运行 `~/cs-lab/lab-05/lab05_mini_tsh.cpp`，观察到 `PGID == pid`、状态切换为 `ST(3)` 以及 `SIGCONT` 后安全回收。
- [ ] 完成“删掉 `WUNTRACED`”与“注释 `setpgid(0, 0)`”两个改一行实验，理解各自触发的卡死与隔离失效现象。
- [ ] 能脱稿写出消灭 `fork` `addjob` 竞态的 `sigprocmask` 三步曲，并解释子进程为何必须恢复掩码及为何使用 `_exit`。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LAB-04_Cache_Lab手写LRU与矩阵分块]]
- **下一课**：[[LAB-06_Malloc_Lab分离空闲链表堆分配器]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: OS-02
title: 进程 API 正交设计：fork、exec、wait 与 pipe
aliases:
  - OS-02
  - fork与exec分离设计
  - UNIX进程API
module: 05_操作系统原理与《1000行写一个OS》实战/01_OSTEP操作系统三大支柱
source_books:
  - "《Operating Systems: Three Easy Pieces (OSTEP)》Ch.5 Interlude: Process API"
  - "《UNIX 环境高级编程 (APUE)》Ch.8 进程控制"
prerequisites:
  - "[[OS-01_受限直接执行用户态与内核态切换]]"
status: todo
estimated_minutes: 35
tags:
  - OS
  - OSTEP
  - fork
  - exec
  - pipe
  - Shell原理
---

# OS-02：进程 API 正交设计：fork、exec、wait 与 pipe

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底理解 UNIX 为何把“创建进程”拆成 `fork()` 与 `exec()` 两步，并掌握管道重定向、引用计数防死锁与防僵尸收尸机制。
> - **上一课**：[[OS-01_受限直接执行用户态与内核态切换]] · **下一课**：[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]] ｜ **下一课**：无
> - **跨学科联动**：[[OS-04_按需分页写时复制CoW与页面置换]] · [[OS1K-06_PCB控制块switch_context与yield调度]] · [[OS1K-10_USTAR文件系统挂载与交互式Shell]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在终端敲下一句 `cat access.log | grep "500" > err.txt` 时，`cat` 和 `grep` 都是早就编译好的独立程序。它们写代码时根本不知道今天输出要进管道还是进文件，只认一条死理：**永远从 `FD 0`（标准输入）读，往 `FD 1`（标准输出）写。**

如果操作系统只提供一个大而全的创建函数 `CreateProcess(程序路径, 重定向文件, 环境变量, 权限, 工作目录, ...)`，每当内核新增一种隔离或重定向特性，这个接口就会多出几十个参数，彻底失控。

UNIX 设计者给出的正交解法是：**把“生孩子”和“换工作”拆成两步**：

- **第一步 `fork()`（克隆分身）**：复制出一个运行相同代码、且共享同一套打开文件描述符表的子进程。
- **中间黄金窗口期（Shell 暗中改造）**：在子进程还没变身之前，Shell 从容地用 `dup2()` 把子进程的 `FD 0` 或 `FD 1` 悄悄接上管道或文件。
- **第二步 `execve()`（原地换脑子）**：把新程序的可执行映像覆盖到子进程内存里，**保留原先的 PID 与已打开的 FD 表**，新程序一启动就无缝踩进预设轨道！

> [!summary] ⚡ 核心结论
> 1. **`fork()` 与 `exec()` 分离的天才设计**：两者之间留出的“黄金窗口期”，让 Shell 不改目标程序一行代码就能实现重定向、管道、降权与切目录。
> 2. **`fork()` 一次调用两次返回**：内核复制 PCB、写时复制（CoW）页表和 FD 表；父进程收到子进程 `PID > 0`，子进程收到 `0`。
> 3. **僵尸 vs 孤儿**：子死父不 `wait()` 变**僵尸**（占用内核 `PID` 与退出码槽位）；父先死子变**孤儿**，由 PID 1（`init`/`systemd`）自动领养收尸。
> 4. **管道防死锁铁律**：`pipe(pfd)` 创建内核缓冲后，所有进程（含父进程）必须 `close()` 掉自己不用的读/写端；只要还有哪怕 1 个写端没关，读端就永远等不到 `EOF`。

---

## 二、核心原理分步讲透

### 2.1 第 1 步：`fork()` 到底克隆了什么，为什么不立刻复制全部内存？

调用 `fork()` 时，如果父进程占用了 4GB 内存，操作系统绝不会傻傻拷贝 4GB 物理内存（那样起个 `ls` 命令都要卡死半秒）。

1. **写时复制（Copy-on-Write, CoW）**：内核只复制父进程的**页表**，并将所有物理内存页标记为**只读**。只要父子都不改写，就一直共享同一份物理页；谁一旦尝试写入，立刻触发缺页异常，内核才真正拷贝那一页（4KB）。
2. **文件描述符表共享**：子进程会得到一份完全相同的 FD 表副本，指向内核同一个打开文件对象（`struct file`），因此内核里的文件引用计数 `f_count` 会加 1。

### 2.2 第 2 步：为什么忘记 `close(pfd[1])` 会让管道永久卡死？

观察 Shell 执行 `echo ... | wc -w` 时，父进程与两个子进程之间的文件描述符引用关系：

```mermaid
flowchart TD
    SH["Shell 父进程<br/>pipe(pfd) 创建内核管道"] -->|"fork() #1"| C1["子进程 1 (echo)"]
    SH -->|"fork() #2"| C2["子进程 2 (wc -w)"]
    C1 -->|"dup2(pfd[1], 1)<br/>close(pfd[0], pfd[1])"| E1["execlp(echo)<br/>stdout 写入管道写端"]
    E1 -->|"内核 Pipe Buffer (64KB)"| E2["execlp(wc)<br/>stdin 读取管道读端"]
    C2 -->|"dup2(pfd[0], 0)<br/>close(pfd[0], pfd[1])"| E2
    SH -->|"close(pfd[0], pfd[1])<br/>waitpid() 回收双子进程"| DONE["完成: 无僵尸/无死锁"]
```

很多初学者只关闭子进程里的多余管道端，却忘了关**父进程自己手里**那份 `pfd[1]`。看看内核引用计数会怎样：

```mermaid
flowchart TD
    subgraph P["父进程 FD 表"]
        PF3["fd 3 (pfd[0])"]
        PF4["fd 4 (pfd[1])"]
    end
    subgraph C["子进程 1 (dup2 + close 后)"]
        CF1["fd 1 (stdout)"]
        CF3["fd 3 (已关闭)"]
        CF4["fd 4 (已关闭)"]
    end
    subgraph K["内核 Open File Table & Pipe Buffer"]
        FR["struct file (Read)<br/>f_count = 1 (仅读端)"]
        FW["struct file (Write)<br/>f_count = 2 -> 父关闭后=1"]
        BUF["64KB Ring Buffer<br/>(read_pos / write_pos)"]
        FR --> BUF
        FW --> BUF
    end
    PF3 --> FR
    PF4 --> FW
    CF1 --> FW
```

- 当上游 `echo` 写完数据并退出时，它持有的写端被关闭，`f_count` 从 `2` 减为 `1`。
- 如果父进程没关 `pfd[1]`，内核看到写端引用计数依然是 `1`，就会认为**“还有另一个写者（父进程）可能继续写数据”**。
- 于是下游 `wc` 在 `read()` 时收不到 `EOF`，永久阻塞挂起；而父进程又在 `waitpid(wc)` 上苦等子进程退出，形成**双向死锁**！

### 2.3 第 3 步：现代进程创建原语横向对比

| 创建原语 | 底层原理 | 性能与安全特征 | 典型适用场景 |
| :--- | :--- | :--- | :--- |
| **`fork()` + `execve()`** | 克隆页表（CoW），再覆盖映像 | 大内存进程复制页表本身仍有毫秒卡顿 | 经典 Shell、Nginx Master-Worker |
| **`vfork()`** | 借父地址空间并挂起父进程 | 极快，但子进程改栈变量会破坏父进程 | 极少数老嵌入式代码（不推荐手写） |
| **`posix_spawn()`** | 优先走 `clone(CLONE_VM\|CLONE_VFORK)` | 避开大页表卡顿与多线程死锁风险 | **JVM / Redis / 多线程 C++ 服务端** |

> [!note]- 🔎 进阶拓展：Linux `clone()` 统一模型与大内存多线程 `fork()` 禁用边界
> - **进程线程一家亲**：用 `strace` 跟踪会发现，`fork()` 底层调的是 `clone(SIGCHLD)`，而 `pthread_create()` 调的是带上 `CLONE_VM | CLONE_FILES | CLONE_SIGHAND` 标志的 `clone()`，内核里全是同一个 `task_struct`。
> - **128GB 内存服务器慎用裸 `fork()`**：哪怕开启 CoW，128GB 内存光 **4KB 页表本身就有 256MB**！`fork()` 同步拷贝页表会阻塞主线程几十毫秒，甚至因内存水位检查触发 `ENOMEM`。
> - **多线程禁用裸 `fork()`**：POSIX 规定 `fork()` 只克隆当前调用线程，其他线程在子进程里瞬间消失；若消失的线程正好持有 `malloc` 内部锁，子进程只要调一次 `malloc` 就会永久死锁，生产中必须用 `posix_spawn()`。

---

## 三、动手实践：分步拆解与可运行实验

不要把所有 API 糊进一个大文件里！我们拆成 **3 个独立小实验**，跑完一个再看下一个。

### 步骤 1：创建实验工作目录

```bash
mkdir -p ~/cs-lab/os-02 && cd ~/cs-lab/os-02
```

- **参数解释**：`-p` 自动建好父目录且重复运行不报错；`&&` 确保创建成功后自动进入 `~/cs-lab/os-02`。

### 实验 1：`fork()` 一次调用两次返回与 CoW 隔离（23 行）

保存以下最小代码为 `exp1_fork.c`，验证父子进程拿到不同返回值，且修改同名变量互不干扰：

```c
#include <stdio.h>
#include <unistd.h>
#include <sys/wait.h>

int main(void) {
    int secret = 100;
    printf("[Before fork] pid=%d, secret=%d\n", getpid(), secret);
    fflush(NULL); // 关键：fork 前清空输出缓冲，防止子进程继承未刷出内容造成重复打印

    pid_t pid = fork();
    if (pid == 0) {
        secret = 200; // 触发写时复制 (CoW)：内核此刻才为子进程分配新物理页
        printf("[Child ] pid=%d, ppid=%d, secret=%d\n", getpid(), getppid(), secret);
        return 0;
    }
    waitpid(pid, NULL, 0); // 等待子进程结束，防止变成僵尸或输出交错
    printf("[Parent] pid=%d, child_pid=%d, secret=%d\n", getpid(), pid, secret);
    return 0;
}
```

- **步骤 2（编译实验 1）**：

```bash
gcc -O2 -Wall exp1_fork.c -o exp1_fork
```

- **参数解释**：`-O2` 开启二级优化，`-Wall` 开启全部常规警告，`-o exp1_fork` 指定输出可执行文件。

- **步骤 3（运行实验 1 并解读）**：

```bash
./exp1_fork
```

- **预期输出**：

```text
[Before fork] pid=12051, secret=100
[Child ] pid=12052, ppid=12051, secret=200
[Parent] pid=12051, child_pid=12052, secret=100
```

- **输出怎么看**：`Child` 把 `secret` 改成了 `200`，但 `Parent` 里的 `secret` 依然是 `100`——虽然虚拟地址相同，但写操作触发了 CoW，父子拥有了各自独立的物理页。

### 实验 2：亲手抓拍僵尸进程（`Z` 状态）并解析 `waitpid` 状态字（28 行）

保存以下程序为 `exp2_zombie.c`，故意让子进程立刻退出而父进程睡 5 秒后再收尸：

```c
#include <stdio.h>
#include <unistd.h>
#include <sys/wait.h>

int main(void) {
    pid_t pid = fork();
    if (pid == 0) {
        printf("[Child ] pid=%d exiting with code 42...\n", getpid());
        _exit(42);
    }
    printf("[Parent] pid=%d sleeping 5s (child %d is now a Zombie!)...\n", getpid(), pid);
    sleep(5);

    int status = 0;
    waitpid(pid, &status, 0);
    // status 不是单纯的 42，高 8 位才是退出码，必须用 WIFEXITED 和 WEXITSTATUS 提取
    if (WIFEXITED(status)) {
        printf("[Parent] Reaped child %d, exit_code=%d, raw_status=0x%x\n",
               pid, WEXITSTATUS(status), status);
    }
    return 0;
}
```

- **步骤 4（编译实验 2）**：

```bash
gcc -O2 -Wall exp2_zombie.c -o exp2_zombie
```

- **步骤 5（后台运行并立刻抓拍僵尸进程状态）**：执行下面这条命令让程序在后台跑起来（它会睡 5 秒）：

```bash
./exp2_zombie &
```

- **参数解释**：末尾的 `&` 让 Shell 把程序放进后台异步运行，立刻把命令行控制权还给你，以便你在 5 秒窗口内执行下一条观测命令。

- **步骤 6（在 5 秒内立即查看进程状态表）**：

```bash
ps -o pid,ppid,stat,comm
```

- **参数逐个解释**：
  - `ps`：查看当前终端进程快照。
  - `-o`：自定义输出列（Output format）。
  - `pid,ppid,stat,comm`：分别显示进程号、父进程号、运行状态（`S` 睡眠 / `R` 运行 / `Z` 僵尸）、命令名。
- **预期输出（第 5 秒前 vs 第 5 秒后）**：

```text
  PID  PPID STAT COMMAND
12110 11900 S    exp2_zombie
12111 12110 Z+   [exp2_zombie] <defunct>
```

- **输出怎么看**：`PID 12111` 的 `STAT` 列清楚显示 **`Z+`** 和 `<defunct>`，这就是活生生的僵尸进程！5 秒后父进程醒来调用 `waitpid`，输出 `exit_code=42, raw_status=0x2a00`（`0x2a` 即十进制 `42` 左移 8 位），僵尸随即消失。

### 实验 3：用 `pipe` + `dup2` + `execlp` 组装 `echo ... | wc -w`（45 行）

把前面学到的黄金窗口期和全量关闭原则组装成 `exp3_pipe.c`：

```c
#include <stdio.h>
#include <unistd.h>
#include <sys/wait.h>

int main(void) {
    int pfd[2]; // pfd[0] 读端, pfd[1] 写端
    if (pipe(pfd) == -1) { perror("pipe"); return 1; }
    fflush(NULL);

    pid_t p1 = fork();
    if (p1 == 0) {
        dup2(pfd[1], STDOUT_FILENO); // 1. 把标准输出接到管道写端
        close(pfd[0]); close(pfd[1]); // 2. 关掉多余原句柄
        execlp("echo", "echo", "hello", "ostep", "unix", "pipe", "design", (char *)NULL);
        _exit(127); // execlp 失败才执行，绝不用 exit()
    }

    pid_t p2 = fork();
    if (p2 == 0) {
        dup2(pfd[0], STDIN_FILENO);  // 1. 把标准输入接到管道读端
        close(pfd[0]); close(pfd[1]); // 2. 必须关闭写端，否则 wc 自己持着写端永不结束
        execlp("wc", "wc", "-w", (char *)NULL);
        _exit(127);
    }

    // 3. 父进程必须关掉自己手里的管道两端！
    close(pfd[0]);
    close(pfd[1]);

    waitpid(p1, NULL, 0);
    waitpid(p2, NULL, 0);
    printf("[Parent] Pipeline finished cleanly.\n");
    return 0;
}
```

- **步骤 7（编译实验 3）**：

```bash
gcc -O2 -Wall exp3_pipe.c -o exp3_pipe
```

- **步骤 8（运行实验 3 并解读）**：

```bash
./exp3_pipe
```

- **预期输出**：

```text
5
[Parent] Pipeline finished cleanly.
```

- **输出怎么看**：`echo` 输出的 5 个单词没有出现在屏幕上，而是经由内核管道流进 `wc -w` 的标准输入，最终统计出 `5`；随后父进程回收两个子进程并正常退出。
- **改一行破坏实验**：把父进程里的 `close(pfd[1]);` 注释掉重新编译运行，程序会**永远卡死**（按 `Ctrl+C` 退出），亲手验证第 2.2 节的引用计数死锁推演！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：`fork()` 前不清空缓冲 + 子进程失败用 `exit()`

```diff
- printf("Starting worker..."); // 重定向到文件时停留在用户态全缓冲区
+ printf("Starting worker...");
+ fflush(NULL);                 // ✅ fork 前清空全部用户态 stdio 缓冲区
  pid_t pid = fork();
  if (pid == 0) {
      execlp("worker", "worker", NULL);
-     exit(1);                  // ❌ 再次刷出父进程遗留缓冲并触发父进程 atexit 钩子
+     _exit(127);               // ✅ 直接陷入内核退出，不碰用户态缓冲区
  }
```

- **原因**：输出重定向到文件/管道时 `stdout` 会变为全缓冲，`fork()` 会把用户态未刷新的缓冲内存完整克隆一份给子进程。

### 4.2 踩坑 2：`SIGCHLD` 里只调一次 `wait(NULL)`，漏掉并发退出的僵尸进程

```diff
  void sigchld_handler(int sig) {
+     int saved_errno = errno; // ✅ 保护主流程 errno 不被 waitpid 覆盖
-     wait(NULL);              // ❌ UNIX 非实时信号不排队，5 个同时退出只收 1 个!
+     while (waitpid(-1, NULL, WNOHANG) > 0) { } // ✅ 非阻塞循环榨干所有已死子进程
+     errno = saved_errno;
  }
```

- **原因**：多个子进程同时退出时内核会把多个 `SIGCHLD` 合并为一个，必须用 `WNOHANG` 循环收割，且信号处理函数退出前必须恢复 `errno`。

---

## 五、自测与面试追问

1. **为什么在多线程程序里调用 `fork()` 极易发生死锁？**
2. **僵尸进程和孤儿进程的区别是什么？大量僵尸进程怎么搞瘫服务器？**
3. **64GB 内存的 Redis 调用 `fork()` 做 RDB 快照，会不会立刻耗尽额外 64GB 内存？**
---

> [!tip]- 💡 点击查看解析
> 1. POSIX 规定 `fork()` **只克隆调用 `fork` 的那一条线程**，其他线程在子进程中瞬间消失。
>    - 如果另一条线程当时恰好持有 `malloc` 内部锁或日志锁，这把锁会以“已锁定”状态被克隆进子进程，但原先负责解锁的线程已不存在；子进程只要在 `exec` 前调一次 `malloc` 或 `printf`，立刻永久死锁。
> 2. **孤儿进程**：父进程先死，内核自动过继给 PID 1（`init`/`systemd`）回收，无害。
>    - **僵尸进程**：子进程已死但父进程没调 `wait`/`waitpid` 收尸；虽然释放了内存和 FD，但必须保留 `task_struct` 和 **PID 号**以存放退出码，最终会耗尽系统 `pid_max` 导致无法 `fork()`（连 SSH 都登不上去）。排查需找其 PPID 并修复父进程或重启父进程。
> 3. 不会立刻复制物理数据页（得益于**写时复制 CoW**）。
>    - 但 64GB 内存对应的 **4KB 页表本身就有约 128MB**，`fork()` 同步拷贝页表会导致主线程阻塞数十毫秒；且快照期间写入热点 Key 触发大量 CoW 仍可能把内存推高至翻倍，因此线上常把内存水位控在 50% 左右并关闭 THP。

---

## 六、本课通关打卡

- [ ] 已分步运行 `exp1_fork.c`、`exp2_zombie.c` 和 `exp3_pipe.c`，亲眼看到 CoW 隔离与 `ps` 里的 `Z+` 僵尸状态。
- [ ] 已完成“注释父进程 `close(pfd[1])` 制造管道死锁”对照实验，彻底理解内核引用计数归零才发 `EOF`。
- [ ] 能脱口讲出 `fork + exec` 分离设计的“黄金窗口期”、`_exit()` vs `exit()`、多线程 `fork()` 死锁隐患及 `posix_spawn()` 替代方案。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS-01_受限直接执行用户态与内核态切换]]
- **下一课**：[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

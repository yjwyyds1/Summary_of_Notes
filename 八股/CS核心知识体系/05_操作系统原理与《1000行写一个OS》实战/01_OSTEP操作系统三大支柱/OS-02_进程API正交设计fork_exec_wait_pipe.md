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
> 3. **僵尸 vs 孤儿**：子死父不 `wait()` 变**僵尸**（占用内核 `PID` 与退出码槽位）；父先死子变**孤儿**，由 PID 1（`init` `systemd`）自动领养收尸。
> 4. **管道防死锁铁律**：`pipe(pfd)` 创建内核缓冲后，所有进程（含父进程）必须 `close()` 掉自己不用的读 写端；只要还有哪怕 1 个写端没关，读端就永远等不到 `EOF`。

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
| **`posix_spawn()`** | 优先走 <code>clone(CLONE_VM&#124;CLONE_VFORK)</code> | 避开大页表卡顿与多线程死锁风险 | **JVM Redis 多线程 C++ 服务端** |

### 2.4 文件描述符三层模型、短读写契约与 `EINTR` 边界

理解管道与重定向前，先把**文件描述符 `fd`**、**打开文件描述（Open File Description）**和**底层文件**三层拆开。假想普通文件内容为 `"ABCDE"`：

- `int other = fd;` **只抄编号**：若 `fd` 是 `3`，两个整数变量都只是数字 `3`。关掉 `3` 后，`other` 里的数字还在，却已不能代表原文件（且编号可能很快被复用）。
- `dup(3)` 返回 `4`：进程描述符表里多出一格，但 **`3` 和 `4` 指向同一份打开文件描述**，共享同一个 `offset`（偏移量）。
- 独立 `open` 同一路径拿到 `5`：会创建另一份打开文件描述，拥有**独立 `offset = 0`**。

```mermaid
flowchart TD
    subgraph TBL["进程描述符表 (table)"]
        FD3["fd = 3"]
        FD4["fd = 4 (dup 复制)"]
        FD5["fd = 5 (独立 open)"]
    end
    OF1["OpenFile 1: bytes='ABCDE', offset (共享)"]
    OF2["OpenFile 2: bytes='ABCDE', offset=0 (独立)"]

    FD3 --> OF1
    FD4 --> OF1
    FD5 --> OF2
```

在下面实验 4 的教学模型里，约定单次读取量取 `min(请求量, 上限 2, 剩余量)`：经 `3` 读得 `min(4, 2, 5) = 2`（取走 `"AB"`），经 `4` 再读剩 `3` 字节故取走 `"CD"`，此时即使请求 `4` 也只剩 `"E"`。

**预测**：最后一次经 `4` 取到 `"E"`（返回长度 `1`）后立即结束，会漏掉哪个判断？改用独立的 `fd = 5` 读取会得到什么？

> [!question]- 展开核对
> 返回 `1` 只说明本次取得 1 字节，**短读本身不能证明已到 EOF**；应继续经 `4` 请求正数长度，在本例得到空（`0`）才判定结束。`fd = 5` 的偏移仍为 `0`，首次读取得到 `"AB"`。

**短写切分直觉（`AB|CDE`）**：让竖线左边始终等于接收方已拿到的前缀。写完 `"AB"` 后是 `AB|CDE`，下次起点向后移 `2`（`done = 2`），剩余长度从 `5` 减到 `3`（`source.size() - done`）。只改长度会重发 `"ABC"`，只改起点却仍传 `5` 可能越过有效数据。

| 对比维度 | 情况 A | 情况 B | 边界与正确处理 |
| :--- | :--- | :--- | :--- |
| 判断 `open` 失败 | `if (fd < 0)` | `if (!fd)`（错误） | `0`（stdin）也是合法描述符，不能用布尔假判断失败 |
| `read` 返回 `0` | 正长度读普通文件 字节流 | `count == 0` 或特殊字符设备 | 前者表示 EOF；`count == 0` 返回 `0` 不能推断 EOF，特殊设备须看其契约 |
| `-1` 错误类型 | 阻塞调用 `errno == EINTR` | 非阻塞 `EAGAIN` `EWOULDBLOCK` | `EINTR` 可重试剩余段；非阻塞不可无限忙等，应保留进度等待就绪 |
| `close` 遇到 `EINTR` | `read` `write` 重试剩余段 | `close` 盲目无限重试（危险） | Linux 上 `close` 编号可能已释放，盲目重试会误关被复用的新描述符 |
| `write` `close` 成功 | 接口已接收字节 | 持久化到存储介质 | 成功不自动等于已刷盘；`errno` 也仅在返回 `-1` 后才有意义 |

**最低通关**：能在纸上分别追踪共享打开描述的下一次读取位置，以及调用者尚未写出的剩余前缀。

> [!note]- 🔎 进阶拓展：Linux `clone()` 统一模型与大内存多线程 `fork()` 禁用边界
> - **进程线程一家亲**：用 `strace` 跟踪会发现，`fork()` 底层调的是 `clone(SIGCHLD)`，而 `pthread_create()` 调的是带上 `CLONE_VM | CLONE_FILES | CLONE_SIGHAND` 标志的 `clone()`，内核里全是同一个 `task_struct`。
> - **128GB 内存服务器慎用裸 `fork()`**：哪怕开启 CoW，128GB 内存光 **4KB 页表本身就有 256MB**！`fork()` 同步拷贝页表会阻塞主线程几十毫秒，甚至因内存水位检查触发 `ENOMEM`。
> - **多线程禁用裸 `fork()`**：POSIX 规定 `fork()` 只克隆当前调用线程，其他线程在子进程里瞬间消失；若消失的线程正好持有 `malloc` 内部锁，子进程只要调一次 `malloc` 就会永久死锁，生产中必须用 `posix_spawn()`。

---

## 本章用到的头文件、系统调用与命令参数拆解

> 基础接口与命令参数可参阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `fork` `getpid` `getppid` `waitpid`（Linux POSIX）

- `fork()`（`<unistd.h>`，Windows 对应 `CreateProcess`）：克隆当前进程（CoW 页表 + 复制 FD 表）。**父返子 PID（`>0`），子返 `0`，失败返 `-1` 并置 `errno`**。多线程程序慎用裸 `fork()`，生产推荐 `posix_spawn()`。
- `getpid()` `getppid()`：总是成功。父进程先退出成为孤儿后，子进程 `getppid()` 会变成 `1`（或 subreaper）。
- `waitpid(pid, &status, options)`（`<sys/wait.h>`）：回收子进程防僵尸；`options=0` 阻塞、`WNOHANG` 非阻塞；失败返 `-1` 并置 `errno`。`status` 须用 `WIFEXITED(status)` 判断并由 `WEXITSTATUS(status)` 取低 8 位退出码。

### `pipe` `dup2` `execlp` `close`（`<unistd.h>`，Linux POSIX）

- `pipe(pfd)`：创建匿名内核管道（`pfd[0]` 读、`pfd[1]` 写）；成功 `0`，失败 `-1`。**父与子都必须 `close()` 不用的读或写端**，所有写端关光读端才收到 `EOF`。
- `dup2(oldfd, newfd)`：原子关闭 `newfd` 并使其指向 `oldfd` 同一打开文件描述（共享 `offset`）；成功返 `newfd`，失败 `-1`。常用 `STDIN_FILENO` `STDOUT_FILENO` `STDERR_FILENO`；Windows CRT 近似 `_dup2`。
- `execlp(file, arg0, ..., NULL)`：在 `PATH` 搜索并覆盖当前进程映像（保留 PID 与 FD 表）；**成功永不返回，失败返 `-1` 并置 `errno`**。末尾必传 `(char *)NULL`，失败后须调 `_exit(127)`。
- `close(fd)`：释放 FD 表项并递减引用计数；**Linux 上报 `EINTR` 时编号可能已释放，绝不能盲目重试**。

### `_exit` `fflush(NULL)` `sleep` `perror`

`_exit` 直接退出不冲刷缓冲；`fork()` 前 `fflush(NULL)` 清空全部 `FILE*` 缓冲防双重输出。仅在系统调用刚返回 `-1` 后读 `errno` 或调用 `perror`。

### C++17 模拟实验 4 说明

实验 4 使用 `<map>` `<memory>` `<algorithm>` `<vector>` `<string>` 在纯内存中用 `shared_ptr<OpenFile>` 模拟 `dup` 共享打开文件描述，`table.at(fd)` 抛异常并非真实 `EBADF`。

### 本章编译与观测命令

- `mkdir -p ~/cs-lab/os-02 && cd ~/cs-lab/os-02`：创建并进入实验目录。
- `gcc -O2 -Wall src.c -o out`：编译 C 实验程序。
- `./exp2_zombie &`：`&` 放到后台异步运行，方便立刻抓拍 `Z+` 僵尸进程。
- `ps -o pid,ppid,stat,comm`：`-o` 自定义列查看进程状态（`Z+` 为僵尸）。
- `strace -e trace=openat,read,write,close`：Linux 专属，只打印指定的文件 I/O 系统调用。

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
  - `pid,ppid,stat,comm`：分别显示进程号、父进程号、运行状态（`S` 睡眠 `R` 运行 `Z` 僵尸）、命令名。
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

### 实验 4（C++17 跨平台内存模拟模型）：`fd` 三层共享与 `send_all` 短写重试

> [!warning] 模拟模型与真机实测边界
> 以下代码是**纯 C++17 内存状态模型**，**不调用任何 POSIX API**（未调用真实 `open` `dup` `read` `write` `close`）。其中 `std::shared_ptr<OpenFile>` 只用来表达 `dup` 共享打开文件描述的引用关系——Linux 内核并非用 `shared_ptr` 实现，直接赋值 `int other = fd;` 也不会增加内核引用。本例已在 Windows `g++ 13.1.0`（`-std=c++17 -O0 -g -Wall -Wextra -Wpedantic -pthread`）编译运行通过（退出码 `0`），**不等同于 Linux/POSIX 真机实测**。

```cpp
#include <algorithm>
#include <cstddef>
#include <iostream>
#include <map>
#include <memory>
#include <string>
#include <vector>

// 内存模型，不调用任何POSIX API；shared_ptr只表达别名关系。
struct OpenFile {
    std::string bytes;
    std::size_t offset = 0;
};

std::string read_some(std::map<int, std::shared_ptr<OpenFile>>& table,
                      int fd, std::size_t requested) {
    OpenFile& file = *table.at(fd);  // 本例只传有效编号；at异常不是EBADF
    const auto count = std::min({requested, std::size_t{2}, file.bytes.size() - file.offset});
    const auto result = file.bytes.substr(file.offset, count);
    file.offset += count;
    return result;
}

struct ScriptedSink {
    std::string bytes;
    std::vector<int> steps{-1, 2, 1, 2};  // -1在模型中代表“未传输便中断”
    std::size_t attempts = 0;
    int write_some(const std::string& source, std::size_t done) {
        const int step = attempts < steps.size() ? steps[attempts] : 2;
        ++attempts;
        if (step < 0) return -1;
        const auto count = std::min(source.size() - done, static_cast<std::size_t>(step));
        bytes.append(source, done, count);
        return static_cast<int>(count);  // 模型每次不超过2
    }
};

bool send_all(ScriptedSink& sink, const std::string& source) {
    std::size_t done = 0;
    while (done < source.size()) {
        const int count = sink.write_some(source, done);
        if (count == -1) continue;  // 仅此有限脚本中的中断，不代表任意错误都重试
        if (count == 0) return false;
        done += static_cast<std::size_t>(count);
    }
    return true;
}

int main() {
    std::map<int, std::shared_ptr<OpenFile>> table;
    table[3] = std::make_shared<OpenFile>(OpenFile{"ABCDE", 0});
    table[4] = table[3];  // 模拟dup，共享offset
    table[5] = std::make_shared<OpenFile>(OpenFile{"ABCDE", 0});  // 独立open
    const auto first = read_some(table, 3, 4);
    const auto second = read_some(table, 4, 4);
    table.erase(3);  // 只撤销一个引用，4仍然拥有打开状态
    const auto tail = read_some(table, 4, 4);
    const auto separate = read_some(table, 5, 4);
    std::cout << first << ' ' << second << ' ' << tail
              << " independent=" << separate << '\n';
    ScriptedSink sink;
    const bool sent = send_all(sink, "ABCDE");
    std::cout << "written=" << sink.bytes << " attempts=" << sink.attempts << '\n';
    return first == "AB" && second == "CD" && tail == "E"
        && separate == "AB" && sent && sink.bytes == "ABCDE" ? 0 : 1;
}
```

**预期输出**（退出码 `0`）：

```text
AB CD E independent=AB
written=ABCDE attempts=4
```

| 执行阶段 | 关键调用 | 模型状态变化 | 核心机制说明 |
| :--- | :--- | :--- | :--- |
| 1. `fd=3` 首读 | `read_some(table, 3, 4)` | `OpenFile1.offset: 0 -> 2`，得 `"AB"` | 请求 `4` 字节被模型上限限制为 `2`（模拟短读） |
| 2. `fd=4` 续读 | `read_some(table, 4, 4)` | `OpenFile1.offset: 2 -> 4`，得 `"CD"` | `3` 与 `4` 共享同一打开状态，从 `2` 继续前进 |
| 3. 关闭 `fd=3` 再读 `fd=4` | `table.erase(3); read_some(table, 4, 4);` | `OpenFile1.offset: 4 -> 5`，得 `"E"` | 移除 `3` 号槽位后 `4` 仍持有 `shared_ptr`，可继续读到尾 |
| 4. `fd=5` 独立读 | `read_some(table, 5, 4)` | `OpenFile2.offset: 0 -> 2`，得 `"AB"` | 独立 `open` 互不干扰 |
| 5. 脚本短写 | `send_all(sink, "ABCDE")` | `steps` 依次为 `-1, 2, 1, 2`；`done: 0 -> 0 -> 2 -> 3 -> 5` | 第 1 次中断不加 `done`，后续分别写 `"AB"`、`"C"`、`"DE"`，共 `4` 次尝试 |

**Linux 真机对照验收提醒**（本机 Windows 未执行）：真实阻塞文件复制需在 Linux 下用 `open(2)` `read(2)` `write(2)` `close(2)` 编写，并按 `errno == EINTR`（`close` 除外）区分错误，再用 `cmp` 与 `strace -e trace=openat,read,write,close` 验收（`open` 的 libc 封装常表现为 `openat`，且会混入动态加载器自身的 `read`）。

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

- **原因**：输出重定向到文件 管道时 `stdout` 会变为全缓冲，`fork()` 会把用户态未刷新的缓冲内存完整克隆一份给子进程。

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
> 2. **孤儿进程**：父进程先死，内核自动过继给 PID 1（`init` `systemd`）回收，无害。
>    - **僵尸进程**：子进程已死但父进程没调 `wait` `waitpid` 收尸；虽然释放了内存和 FD，但必须保留 `task_struct` 和 **PID 号**以存放退出码，最终会耗尽系统 `pid_max` 导致无法 `fork()`（连 SSH 都登不上去）。排查需找其 PPID 并修复父进程或重启父进程。
> 3. 不会立刻复制物理数据页（得益于**写时复制 CoW**）。
>    - 但 64GB 内存对应的 **4KB 页表本身就有约 128MB**，`fork()` 同步拷贝页表会导致主线程阻塞数十毫秒；且快照期间写入热点 Key 触发大量 CoW 仍可能把内存推高至翻倍，因此线上常把内存水位控在 50% 左右并关闭 THP。

---

## 六、本课通关打卡

- [ ] 已分步运行 `exp1_fork.c`、`exp2_zombie.c` 和 `exp3_pipe.c`，亲眼看到 CoW 隔离与 `ps` 里的 `Z+` 僵尸状态。
- [ ] 已完成“注释父进程 `close(pfd[1])` 制造管道死锁”对照实验，彻底理解内核引用计数归零才发 `EOF`。
- [ ] 能脱口讲出 `fork + exec` 分离设计的“黄金窗口期”、`_exit()` vs `exit()`、多线程 `fork()` 死锁隐患及 `posix_spawn()` 替代方案。

## 巩固自测与动手改写

本节检查题均为教学自编，依据来自 Linux man-pages `open(2)`、`dup(2)`、`read(2)`、`write(2)` 与 `close(2)`。先独立作答，再展开核对。

### OS-02-Q01 · 新学

> [!question] 检查 1/6
> `fd`、打开文件描述、磁盘文件分别是什么？

> [!tip]- 回答后核对
> `fd` 是进程表中的整数索引；表项引用打开文件描述，其中含偏移和状态；后者再关联底层文件。`dup` 共享打开描述，独立 `open` 通常独立偏移，不能把同路径或同编号当同一个状态。

- [ ] 能独立回答，并说明适用边界。

### OS-02-Q02 · 巩固

> [!question] 检查 2/6
> 实验 4 内存模型通过 `3` 读 `"AB"` 后，经 `4` 为什么读 `"CD"`？关闭 `3` 后 `4` 能否继续？

> [!tip]- 回答后核对
> `3` 与 `4` 指向同一 `OpenFile`，第一次推进共享 `offset` 到 `2`，第二次从 `2` 继续。删除 `3` 只减少一个引用，`4` 仍持有状态，因此可再读 `"E"`；独立 `5` 从自己的 `offset = 0` 读 `"AB"`。

- [ ] 能独立回答，并说明适用边界。

### OS-02-Q03 · 新学

> [!question] 检查 3/6
> `read` 返回 `2` 而请求 `16` 是否失败？返回 `0` 总是 EOF 吗？

> [!tip]- 回答后核对
> 正数 `2` 是成功短读，应处理这 `2` 字节，不能直接当错误。正长度读取普通文件 字节流时 `0` 可表示 EOF，但 `count = 0` 也可返回 `0`，特殊设备还要遵守各自契约。

- [ ] 能独立回答，并说明适用边界。

### OS-02-Q04 · 新学

> [!question] 检查 4/6
> 写 `"ABCDE"` 先成功 `2` 字节，下一次应传什么？

> [!tip]- 回答后核对
> 应传 `source + 2` 及剩余 `3` 字节，随后按实际正返回继续累计。`-1` 且 `EINTR` 才重试当前剩余段；其他错误需分类，非零请求返回 `0` 应防止无进展死循环。

- [ ] 能独立回答，并说明适用边界。

### OS-02-Q05 · 复习

> [!question] 检查 5/6
> 复制一个 `fd` 整数是否像复制 `std::shared_ptr` 那样增加内核引用？

> [!tip]- 回答后核对
> 不是，普通整数复制不会调用 `dup`，不创建新表项；关闭原 `fd` 后整数副本仍只是可能已复用的旧编号。实验 4 用 `shared_ptr` 赋值模拟的是 `dup` 的引用关系，不是直接赋值 `fd` 的真实效果。

- [ ] 能独立回答，并说明适用边界。

### OS-02-Q06 · 新学

> [!question] 检查 6/6
> 为什么不能把 `close` 与 `read` 的 `EINTR` 处理统一成无限重试？

> [!tip]- 回答后核对
> Linux 上 `close` 可能已经释放描述符编号，重试可能误关后来复用该编号的资源；应按 `close` 的专门契约处理并报告错误。`write` `close` 成功也不自动等于数据持久化。

- [ ] 能独立回答，并说明适用边界。

### OS-02-EX · 动手改写练习

基于上文**实验 4（C++17 `fd` 三层共享与短写重试内存模型）**的代码进行改写：

> [!question] 一个练习
> 把模型源文本改成 `"ABCDEFGHI"`，单次读取上限改 `3`，交替经 `3`、`4` 读取直至正长度请求得到空，拼接必须恰好原文；把写脚本改为中断（`-1`）、`1`、`3`、`2`、`3`，验证无重复无遗漏，增加无进展 `0` 返回能结束失败。

> [!hint]- 卡住时先看提示
> 思路：读取循环一直读到返回空（模拟 EOF），而不是假设一次读满；写入循环遇到“中断（`-1`）”就重试同一偏移量，遇到“无进展返回 `0`”则立即失败退出，防止死循环。

> [!tip]- 参考方法与验收
> 共享 `offset` 依次为 `0、3、6、9`，拼接 `"ABC" + "DEF" + "GHI"` 等于原文；再读一次得 `""`。写循环只在返回正数时推进 `done`，中断不改 `done`；遇到脚本 `{2, 0}` 等无进展 `0` 返回时返回 `false` 并保留已写前缀，不能永久循环。模型测试不证明真实系统调用已发生，Linux 真实文件复制另用 `cmp` 和 `strace` 验收。

### 自测记录

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| OS-02-Q01 |  |  |  |
| OS-02-Q02 |  |  |  |
| OS-02-Q03 |  |  |  |
| OS-02-Q04 |  |  |  |
| OS-02-Q05 |  |  |  |
| OS-02-Q06 |  |  |  |
| OS-02-EX |  |  |  |

0＝不会，1＝需答案，2＝主结论正确但漏边界，3＝能解释并完成变式。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] `fork()` 调用一次为什么会返回两次？父子进程拿到的返回值分别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`fork()`（`<unistd.h>`）在内核里克隆出一份几乎相同的子进程并让两者都从系统调用返回点继续执行；父进程拿到子进程 PID（大于 0），子进程拿到 `0`，失败返回 `-1`。
> - **原理解释**：父进程可能同时创建多个子进程，因此需要返回值记住每个子进程的 PID 以便后续 `waitpid` 管理；子进程随时可以用 `getppid()` 查到唯一父进程，因此返回 `0` 作为区分标记最简洁。
> - **常见误区**：以为“返回两次”是同一个进程执行了两次 `fork()`，实际上是内核分别在父进程和子进程的寄存器 `%rax` 里写入了不同的返回值。

### 2. [易混辨析] `exec` 系列系统调用（如 `execve`）和 `fork()` 有什么区别？调用 `exec` 后进程 PID 会变吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`fork()` 创建一个新进程（新 PID）；`execve()`（`<unistd.h>`）不创建新进程，而是用新程序的代码段、数据段、堆和栈覆盖当前进程映像，PID 保持不变。
> - **原理解释**：`exec` 成功后原程序后续代码再也不会执行，因为它已经被替换掉了；只有当文件不存在或权限不足等加载失败情况时，`exec` 才会返回 `-1` 并设置 `errno`。进程打开的文件描述符（除非设了 `FD_CLOEXEC` 标志）默认仍被保留。
> - **常见误区**：以为 `exec()` 像调用一个普通子程序那样“执行完新程序还会回到 `exec()` 的下一行”。

### 3. [机制追问] Shell 运行一条外部命令时，为什么采用 `fork()` 加 `exec()` 分离设计，而不是一个 `spawn` 函数直接搞定？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`fork()` 之后、`exec()` 之前的空档给了子进程自由调整运行环境的窗口（如重定向 I/O、建立管道、切换目录或改环境变量），而不会污染父 Shell。
> - **原理解释**：正是因为两步分离，Shell 才能用极少的正交原语拼出 `cmd1 | cmd2 > out.txt` 这类组合功能：子进程在 `exec` 前调用 `dup2` 把标准输出改到管道或文件，父 Shell 的标准输入输出毫发无损。
> - **常见误区**：觉得把 `fork` 和 `exec` 拆成两步纯属历史遗留冗余，忽略了这种正交组合带来的巨大灵活性。

### 4. [基础必答] 父进程如果不调用 `wait()` 或 `waitpid()`，子进程退出后会发生什么？如何用信号方式异步回收？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：子进程会变成僵尸进程（状态 `Z`），一直占用内核进程表里的 PID 与 PCB 退出码槽位；父进程可捕获 `SIGCHLD` 并在循环中调用非阻塞 `waitpid(-1, &status, WNOHANG)` 回收。
> - **原理解释**：`<sys/wait.h>` 中的 `waitpid` 传入 `WNOHANG`（不阻塞等待）和 `-1`（任意子进程）可在有退出子进程时立即回收、没有时立刻返回 `0`。因为多个子进程同时退出可能合并成一次 `SIGCHLD` 信号，所以必须用 `while` 循环收干净，而不是 `if` 只收一次。
> - **常见误区**：以为“僵尸进程占着大量内存没释放”——其实它的大部分用户态内存和页表在退出时已经释放了，真正危险的是长期积累耗尽有限的 PID 资源。

### 5. [易混辨析] 匿名管道 `pipe()` 的通信方向和数据边界有什么特点？为什么读端阻塞有时是因为忘记关闭写端？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：匿名管道（`<unistd.h>` 中 `pipe(int fd[2])`）是半双工无边界字节流，只能用于有亲缘关系的进程；内核只有在“所有指向写端的 `fd` 全部关闭”后才会给读端返回 `0`（EOF）。
> - **原理解释**：`fork()` 后父子进程各自同时持有读端 `fd[0]` 和写端 `fd[1]`。如果父进程只想读数据，却忘了先 `close(fd[1])`，即使子进程退出关闭了写端，内核引用计数依然为 `1`，父进程的 `read()` 会以为“还有人可能写数据”而永久阻塞等待。
> - **常见误区**：以为管道像消息队列一样保留每次 `write` 的边界——实际上它只是内核里的字节流缓冲区，两次小写入可能被一次 `read` 一起读出来。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS-01_受限直接执行用户态与内核态切换]]
- **下一课**：[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

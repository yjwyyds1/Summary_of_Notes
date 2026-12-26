---
id: CSAPP-08
title: 异常控制流（ECF）、中断、进程控制与 Linux 信号安全
aliases:
  - CSAPP-08
  - 异常控制流与信号
  - Linux信号安全与回收
module: 04_深入理解计算机系统/01_核心原理篇
source_books:
  - "《深入理解计算机系统》(CS:APP 3rd Ed.) 第8章 §8.1-§8.5"
  - "Michael Kerrisk《Linux/UNIX系统编程手册》(TLPI) 第20-26章"
prerequisites:
  - "[[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]]"
  - "[[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]]"
status: todo
estimated_minutes: 60
tags:
  - csapp
  - ecf
  - process
  - signals
  - async-signal-safe
---

# CSAPP-08：异常控制流（ECF）、中断、进程控制与 Linux 信号安全

> [!abstract] 🧭 本课定位
> 学完本课，你能讲清硬件异常、进程 `fork/waitpid` 与信号递达的底层机制，并写出“0 僵尸进程、0 Handler 死锁、0 竞态丢失”的 Linux 进程与信号处理代码。
> - **上一课**：[[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]] ｜ **下一课**：[[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]]
> - **跨学科联动**：[[LAB-05_Shell_Lab作业控制与信号回收]] · [[OS-03_CPU调度MLFQ与Linux_CFS红黑树]] · [[NET-08_Linux_epoll_LT与ET及Reactor架构]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

普通的 `if / for` 语句属于**顺序控制流**：CPU 只能响应程序自己内存里的变量变化，无法感知程序外部的突发事件。

如果程序没有“打断当前工作去应急”的机制，系统就会立刻瘫痪：网卡收到数据包没人接、用户按 `Ctrl+C` 无法终止死循环、子进程退出后父进程只能不停轮询浪费 CPU。

**异常控制流（ECF, Exceptional Control Flow）** 就是硬件与操作系统联手给 CPU 装上的“紧急插队机制”。它允许在任何指令边界暂停当前程序，切换进内核处理突发事件，事后再无缝恢复执行。

而 **POSIX 信号（Signal）** 则是内核暴露给用户进程的“异步通知机制”。为了保证内核在 $O(1)$ 时间和零动态内存分配下完成通知，Linux 对 1–31 号标准信号只用 **1 个 bit** 记录是否待处理。

> [!summary] ⚡ 核心结论
> 1. **硬件异常分 4 类**：中断（外部异步）、陷阱（主动 `syscall`）、故障（可修复如缺页 `#PF`）、终止（不可恢复致命错），返回位置各不相同。
> 2. **标准信号不排队**：内核只用 `Pending` 位图记 1 bit，5 个子进程同时退出可能合并成 1 次 `SIGCHLD`，Handler 内必须循环 `waitpid(..., WNOHANG)` 捞干。
> 3. **异步信号安全铁律**：信号会打断正持有 `malloc` 或 `FILE*` 锁的主线程，Handler 内严禁 `printf` `malloc` `std::cout`，且必须保存恢复 `errno`。
> 4. **竞态消除与工程首选**：`fork()` 前先阻塞 `SIGCHLD` 防父子乱序；等待信号必须用原子的 `sigsuspend()`；多线程服务端首选 `pthread_sigmask` + `sigwait()` `signalfd()`。

---

## 二、核心原理分步讲透

### 2.1 硬件层：4 类异常为什么返回的位置不一样？

当异常发生时，CPU 会根据异常表跳转到内核处理程序，处理完后有三种不同的返回策略：

| 异常类别 | 同步 异步 | 典型触发原因 | 处理后的返回行为与原因 |
| :--- | :--- | :--- | :--- |
| **Interrupt（中断）** | 异步 | 时钟滴答、网卡 DMA、键盘按下 | 总是返回到**下一条指令**（事件与当前指令无关） |
| **Trap（陷阱）** | 同步 | 主动执行 `syscall`（如 `read`、`fork`） | 总是返回到**下一条指令**（函数调用语义） |
| **Fault（故障）** | 同步 | 缺页异常 `#PF`、权限保护错 | 修复后**重新执行当前指令**（如补齐页表再读写），不可修复则终止 |
| **Abort（终止）** | 同步 | 硬件奇偶校验错误、机器检查异常 | **永不返回**，直接终止当前进程 |

### 2.2 进程控制：`fork()`、写时复制与 `_exit()` 为什么必须分清？

调用 `fork()` 时，内核会为子进程创建独立的虚拟地址空间描述，但**不会立即拷贝父进程的全部物理内存**。相反，父子进程暂时共享同一批物理页框，并将页表项设为只读（写时复制 COW）；只有某一方尝试写入时才触发 `#PF` 故障真正拷贝那一页。

很多人容易踩的坑是 `exit()` 与 `_exit()`：C 语言的 `printf` `std::cout` 在用户态有一块输出缓冲区。如果父进程 `fork()` 前输出了没有换行符的内容，缓冲区会连同数据一起被子进程继承；子进程若调用 `exit()` 会冲刷缓冲导致**同一句话被打印两次**，而 `_exit()` 直接陷入内核结束进程，绝不碰用户态缓冲。

### 2.3 信号生命周期：位图裁决与 Signal Frame 栈帧机制

```mermaid
flowchart TD
    A["触发事件: kill / Ctrl+C / 子进程退出"] --> B["内核把目标 PCB 的 Pending 对应 bit 置 1"]
    B --> C{"内核态返回用户态前计算: Pending & (~Blocked)"}
    C -- "结果为 0 (无未屏蔽信号)" --> D["恢复现场, 继续执行原程序下一条指令"]
    C -- "存在待递达信号 k" --> E["清除 Pending 第 k 位, 并在 Blocked 中临时屏蔽 k"]
    E --> F["在用户栈压入 Signal Frame 并修改 %rip 指向 Handler"]
    F --> G["Handler 执行完毕, 返回跳入 rt_sigreturn 系统调用"]
    G --> H["内核恢复原寄存器与原 Blocked 掩码"]
    H --> D
```

这个流程解释了两个极其关键的底层现象：

1. **为什么信号会“合并丢失”？**
   内核为每个进程维护两个 64 位整数掩码：`Pending`（待处理）和 `Blocked`（阻塞 屏蔽）。如果第 17 号 `SIGCHLD` 还没被递达时又死了 4 个子进程，内核只是重复把第 17 位设为 `1`——**1 个 bit 记不住次数**，所以 Handler 必须循环收割。
2. **信号究竟在什么时候打断主程序？**
   信号**不会**在 `kill()` 调用的那一微秒从硬件强行跳转，而是在进程“从内核态即将返回用户态”（如时间片中断结束或系统调用返回时）统一检查 `Pending & (~Blocked)`。递达时内核在用户栈伪造一个 **Signal Frame** 保存原寄存器，让 CPU 先跑你的 Handler，最后通过 `rt_sigreturn` 还原上下文。

### 2.4 异步信号安全：为什么在 Handler 里 `printf` 会死锁？

假设主线程正在执行 `std::string` 扩容，内部调用了 `malloc()` 并拿到了 glibc 的 `arena->mutex` 互斥锁。就在此时，进程收到 `SIGTERM`，从时钟中断返回前切进了你的信号处理函数。

如果你的 Handler 里调用了 `printf("bye\n")` 或 `malloc()`，它也会去抢同一把锁。由于是**单线程自己打断自己**，主线程被压在栈底永远无法继续释放锁，Handler 则永久卡死在加锁等待上——这就是**不可重入函数导致的自我死锁**。

| 类别 | 代表函数 类型 | 底层安全原因与使用规范 |
| :--- | :--- | :--- |
| **Async-Signal-Safe** | `write`, `_exit`, `waitpid`, `kill`, `sigprocmask` | 直接封装无锁系统调用，不依赖用户态全局静态数据结构 |
| **Unsafe（严禁放 Handler）** | `printf`, `malloc`, `free`, `std::cout`, `exit` | 内部持有 `FILE*` 或堆分配器全局互斥锁，重入即可能死锁或踩坏链表 |
| **共享状态变量** | `volatile sig_atomic_t` | `sig_atomic_t` 保证单指令读写不被撕裂；`volatile` 防止编译器把变量缓存在寄存器 |

> [!note]- 🔎 进阶拓展：用 `strace -f` 观察信号递达与 `rt_sigreturn`
> 当你在终端运行 `strace -f ./exp3_safe_reap` 时，能看到内核真实发出的系统调用序列：
> 1. `clone(...) = 12345`：Linux 底层通过 `clone` 创建子进程。
> 2. `--- SIGCHLD {si_signo=SIGCHLD, si_code=CLD_EXITED, si_pid=12345} ---`：内核向父进程递达信号。
> 3. `wait4(-1, ..., WNOHANG, NULL) = 12345`：Handler 捞出已退出子进程，随后再次 `wait4` 返回 `-1 ECHILD` 退出循环。
> 4. `rt_sigreturn({mask=[]}) = 0`：Handler 返回时自动触发，弹出 Signal Frame 还原主程序寄存器。

---

## 本章用到的头文件、系统调用与命令参数拆解

> 基础接口与命令参数可参阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `fork()` 与 `_exit()` vs `exit()`（`<unistd.h>` `<cstdlib>`）

- `fork()`（**Linux POSIX**，Windows 对应 `CreateProcess`）：复制当前进程（COW 写时复制）。**父进程返子 PID（`> 0`），子进程返 `0`，失败返 `-1` 并置 `errno`**（`EAGAIN` `ENOMEM`）。`fork` 前未刷新的 `stdio` `cout` 缓冲会被子进程继承，可能双倍输出。
- `_exit(status)` 直接陷入内核结束进程（不冲刷缓冲、不跑 `atexit`），`exit` 会先冲刷缓冲。子进程在 `fork()` 后失败或退出务必调用 `_exit()`。

### `waitpid(pid, &status, options)`（`<sys/wait.h>`）

回收子进程防僵尸（Linux POSIX，异步信号安全）。`pid=-1` 等任意子进程，`WNOHANG` 非阻塞；**成功返回收到的 PID，无已退出子进程返 `0`，失败返 `-1` 并置 `errno`**（`ECHILD` `EINTR`）。因 `SIGCHLD` 会合并，Handler 里必须 `while (waitpid(-1, nullptr, WNOHANG) > 0)` 循环捞干。

### `sigaction` `sigemptyset` `sigaddset`（`<csignal>`）

- `sigaction(signum, &act, &oldact)`：安装信号处理器（替代行为不统一的 `signal()`），成功 `0`，失败 `-1` 并置 `errno`。常用 `SA_RESTART`、`SA_NOCLDSTOP`，但带超时的 `epoll_wait` `poll` 仍可能返回 `EINTR`。
- `sigemptyset(&set)` `sigaddset(&set, sig)`：初始化空信号集并添加信号；切勿把未初始化的栈上 `sigset_t` 直接传给 `sigprocmask`。

### `sigprocmask` 与 `sigsuspend`（`<csignal>`）

- `sigprocmask(how, &set, &oldset)`：**仅限单线程**（多线程行为未定义，改用 `pthread_sigmask`）。`how` 取 `SIG_BLOCK` `SIG_UNBLOCK` `SIG_SETMASK`；成功 `0`，失败 `-1`。
- `sigsuspend(&mask)`：**原子地**临时替换阻塞掩码并休眠等待任意未屏蔽信号，Handler 返回后自动恢复；始终返回 `-1` 且 `errno == EINTR`。用于消灭 `while (!flag) pause();` 的信号丢失竞态。

### 多线程信号同步方案（拓展）

`pthread_sigmask` + 专职线程 `sigwait`，或 Linux `<sys/signalfd.h>` 的 `signalfd` 转成 fd 交给 `epoll`，把信号放回普通线程上下文处理。

### `volatile sig_atomic_t` `errno` 与异步信号安全

`sig_atomic_t` 是唯一保证在信号 Handler 内单指令读写不被撕裂的整型；Handler **首行保存 `errno`，返回前恢复**。Handler 内严禁 `std::printf` `std::cout` `malloc` `free`，只能调 `write` `_exit` `waitpid` 等异步信号安全函数。`usleep` 已标记废弃，现代替代为 `nanosleep` 或 `std::this_thread::sleep_for`。

### 本章编译与追踪命令

- `mkdir -p ~/cs-lab/csapp-08 && cd ~/cs-lab/csapp-08`：创建并进入目录。
- `g++ -std=c++20 -O2 -Wall -Wextra src.cpp -o out`：C++20 二级优化编译。
- `./exp1_fork_exit > out1.txt && cat out1.txt`：`>` 将 `stdout` 重定向到文件（触发 `stdio` 全缓冲），成功后用 `cat` 查看。
- `strace -f ./exp3_safe_reap`：**Linux 专属**，`-f` 追踪子进程系统调用，可直接观察 `clone` `SIGCHLD` `wait4` `rt_sigreturn`。

---

## 三、动手实践：分步拆解与可运行实验

我们把核心知识点拆成 **3 个独立小实验**，每个实验代码不超过 35 行，写完即编即跑，逐个验证一条核心规律。

### 3.1 步骤 1：创建本课独立实验目录

先建立专门存放本课实验代码的工作目录，并切换到该目录中：

```bash
mkdir -p ~/cs-lab/csapp-08 && cd ~/cs-lab/csapp-08
```

- **命令与参数解释**：
  - `mkdir`：创建目录的命令（make directory）。
  - `-p`：递归创建所有不存在的父目录，若目录已存在也不会报错退出。
  - `&&`：前一条命令成功（退出码为 `0`）后，再执行下一条命令。
  - `cd`：切换当前 Shell 工作目录到 `~/cs-lab/csapp-08`。
- **预期输出**：无报错输出，终端提示符路径切换至 `~/cs-lab/csapp-08`。

---

### 3.2 实验 1：验证 `fork()` 缓冲继承与 `_exit()` 避坑（`exp1_fork_exit.cpp`）

**这一步干什么**：编写一个 22 行的最小程序，观察父进程 `fork()` 前未刷新的标准输出缓冲如何被子进程继承，以及 `_exit(0)` 如何避免重复打印。

新建文件 `exp1_fork_exit.cpp` 并写入以下内容：

```cpp
#include <cstdio>     // std::printf, std::fflush
#include <sys/wait.h> // waitpid
#include <unistd.h>   // fork, _exit

int main() {
    // 故意不加 '\n'：让字符串停留在用户态 stdio 缓冲区中，尚未 write() 给内核
    std::printf("[before fork] buffered text | ");

    pid_t pid = fork();
    if (pid == 0) {
        std::printf("child prints and exits.\n");
        // 若改成 exit(0)，子进程会冲刷继承来的 "[before fork]" 缓冲导致打印两次！
        _exit(0);
    }

    waitpid(pid, nullptr, 0);
    std::printf("parent prints and exits.\n");
    return 0;
}
```

#### 步骤 2：编译实验 1

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_fork_exit.cpp -o exp1_fork_exit
```

- **命令与参数解释**：
  - `g++`：GNU C++ 编译器。
  - `-std=c++20`：启用 C++20 语言标准。
  - `-O2`：开启二级优化（贴近真实生产环境编译）。
  - `-Wall -Wextra`：打开常用及额外编译器警告，提前揪出潜在逻辑隐患。
  - `-o exp1_fork_exit`：指定生成的可执行文件名为 `exp1_fork_exit`。
- **预期输出**：无警告、无报错，当前目录生成可执行文件 `exp1_fork_exit`。

#### 步骤 3：重定向输出到文件并运行（复现全缓冲行为）

```bash
./exp1_fork_exit > out1.txt && cat out1.txt
```

- **命令与参数解释**：
  - `./exp1_fork_exit`：运行当前目录下的可执行文件。
  - `> out1.txt`：将标准输出重定向到文件（重定向到文件时 `stdio` 默认为**全缓冲**，更容易暴露缓冲未刷新问题）。
  - `cat out1.txt`：打印 `out1.txt` 的完整内容。
- **预期输出与关键字段解读**：

```text
[before fork] buffered text | parent prints and exits.
child prints and exits.
```

- 因为子进程调用了 `_exit(0)` 直接销毁进程，没有冲刷从父进程继承来的 `stdio` 缓冲区，所以 `[before fork]` **只出现 1 次**。你可以把 `_exit(0)` 临时改为 `exit(0)` 重编运行，会立刻看到 `[before fork]` 被打印了 **2 次**！

---

### 3.3 实验 2：复现标准信号合并，验证 `while + WNOHANG`（`exp2_signal_merge.cpp`）

**这一步干什么**：同时启动 5 个几乎瞬间退出的子进程，对比 Handler 里用 `while` 捞干的效果（以及改成 `if` 时为何会漏收卡死）。

新建文件 `exp2_signal_merge.cpp` 并写入以下内容：

```cpp
#include <cerrno>
#include <csignal>
#include <iostream>
#include <sys/wait.h>
#include <unistd.h>

static volatile sig_atomic_t g_reaped = 0;

void handler(int /*sig*/) {
    int saved_errno = errno; // 铁律 1：先保存主线程的 errno，防止被 waitpid 改写
    // 铁律 2：必须用 while + WNOHANG 捞干！如果改成 if，多子进程同时退出会漏收
    while (waitpid(-1, nullptr, WNOHANG) > 0) {
        ++g_reaped;
    }
    errno = saved_errno;
}

int main() {
    struct sigaction sa{};
    sa.sa_handler = handler;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = SA_RESTART;
    sigaction(SIGCHLD, &sa, nullptr);

    for (int i = 0; i < 5; ++i) {
        if (fork() == 0) _exit(0); // 5 个子进程全部立即退出，大概率合并 SIGCHLD
    }

    while (g_reaped < 5) {
        usleep(10000); // 每次等待 10ms 观察收割进度
    }
    std::cout << "Reaped all " << g_reaped << " children safely!\n";
    return 0;
}
```

#### 步骤 4：编译实验 2

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_signal_merge.cpp -o exp2_signal_merge
```

- **参数说明**：`-std=c++20 -O2 -Wall -Wextra -o` 含义同上，编译生成 `exp2_signal_merge`。
- **预期输出**：无警告无报错。

#### 步骤 5：运行实验 2 并做破坏性对照

```bash
./exp2_signal_merge
```

- **预期输出**：

```text
Reaped all 5 children safely!
```

- **动手对照**：把代码里的 `while (waitpid(-1, nullptr, WNOHANG) > 0)` 改成 `if (waitpid(-1, nullptr, WNOHANG) > 0)` 并重新编译运行，程序大概率会**永久卡住不动**（需按 `Ctrl+C` 终止），亲眼证实 5 次退出被合并成了少于 5 次信号递达！

---

### 3.4 实验 3：工业级无竞态模板：`fork` 前阻塞 + `sigsuspend` 原子等待（`exp3_safe_reap.cpp`）

**这一步干什么**：把实验 2 的粗糙 `usleep` 轮询升级为 0 轮询、0 竞态的工业级写法——`fork()` 前先阻塞 `SIGCHLD` 防止父进程记账前子进程已死，再用 `sigsuspend()` 原子挂起。

新建文件 `exp3_safe_reap.cpp` 并写入以下内容：

```cpp
#include <cerrno>
#include <csignal>
#include <iostream>
#include <sys/wait.h>
#include <unistd.h>

static volatile sig_atomic_t g_reaped = 0;

void sigchld_handler(int /*sig*/) {
    int old_errno = errno;
    while (waitpid(-1, nullptr, WNOHANG) > 0) ++g_reaped;
    errno = old_errno;
}

int main() {
    struct sigaction sa{};
    sa.sa_handler = sigchld_handler;
    sa.sa_flags = SA_RESTART | SA_NOCLDSTOP; // 仅在子进程真正终止时收信号
    sigaction(SIGCHLD, &sa, nullptr);

    sigset_t mask, prev_mask;
    sigemptyset(&mask);
    sigaddset(&mask, SIGCHLD);
    sigprocmask(SIG_BLOCK, &mask, &prev_mask); // 关键 1：fork 前屏蔽 SIGCHLD

    for (int i = 0; i < 3; ++i) {
        pid_t pid = fork();
        if (pid == 0) {
            sigprocmask(SIG_SETMASK, &prev_mask, nullptr); // 关键 2：子进程恢复掩码
            usleep(15000 * (i + 1));
            _exit(0);
        }
        std::cout << "[parent] recorded child pid=" << pid << "\n";
    }

    while (g_reaped < 3) {
        sigsuspend(&prev_mask); // 关键 3：原子完成“解封并休眠”，唤醒后自动重封
    }
    sigprocmask(SIG_SETMASK, &prev_mask, nullptr);
    std::cout << "[parent] zero-race reaped count=" << g_reaped << "\n";
    return 0;
}
```

#### 步骤 6：编译实验 3

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_safe_reap.cpp -o exp3_safe_reap
```

- **参数说明**：`-std=c++20 -O2 -Wall -Wextra -o` 编译生成 `exp3_safe_reap`。
- **预期输出**：编译通过，无任何警告。

#### 步骤 7：运行实验 3 并解读输出

```bash
./exp3_safe_reap
```

- **预期输出与关键字段解读**：

```text
[parent] recorded child pid=31204
[parent] recorded child pid=31205
[parent] recorded child pid=31206
[parent] zero-race reaped count=3
```

- 输出保证父进程先完成 `recorded child pid=...` 登记，才会在 `sigsuspend` 中放行 `SIGCHLD` 收割，彻底消除 `deletejob` 早于 `addjob` 的竞态。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：用 `while (!g_done) pause();` 等待信号导致永久死等

如果信号恰巧在判断 `!g_done` 为真之后、陷入 `pause()` 之前的几纳秒内递达，主线程就永远错过了那次唤醒，直接卡死在 `pause()` 里。

```diff
- // ❌ 错误: 判断与休眠是两条非原子步骤，中间存在信号丢失窗口
- while (!g_done) {
-     pause();
- }
+ // ✅ 正确: 先 SIG_BLOCK 阻塞该信号，再由 sigsuspend 原子完成“解封 + 挂起 + 唤醒后重封”
+ while (!g_done) {
+     sigsuspend(&prev_mask);
+ }
```

### 4.2 踩坑 2：在多线程程序里继续用 `sigprocmask` 和异步 Handler

POSIX 规定多线程中 `sigprocmask` 的行为未定义，而且异步信号会随机砸中某个正在持锁的线程，极难保证异步信号安全。

```diff
- // ❌ 错误: 多线程用 sigprocmask，或在 Handler 里写日志/释放内存
- sigprocmask(SIG_BLOCK, &mask, nullptr);
- std::signal(SIGTERM, [](int){ std::cout << "exit\n"; });
+ // ✅ 正确: 主线程在创建工作线程前用 pthread_sigmask 屏蔽信号，由专职线程 sigwait 同步接收
+ pthread_sigmask(SIG_BLOCK, &mask, nullptr);
+ int sig = 0;
+ sigwait(&mask, &sig); // 在普通线程上下文里安全处理退出，可用 std::cout/malloc/加锁
```

### 4.3 踩坑 3：以为设置 `SA_RESTART` 后就不用处理 `EINTR`

虽然 `SA_RESTART` 能让 `read` `waitpid` 等多数系统调用被信号打断后自动重启，但 Linux 上的 `epoll_wait`、`poll` 以及设置了 `SO_RCVTIMEO` 超时的 socket 读写**永远不会自动重启**，必定返回 `-1` 且 `errno == EINTR`。工业级循环必须手动判 `errno == EINTR` 重试。

---

## 五、自测与面试追问

1. **僵尸进程 vs 孤儿进程**：两者本质区别是什么？为什么生产环境容忍孤儿进程，却严防死守僵尸进程？
2. **现代事件循环**：基于 `epoll` 的 C++ 高并发服务如何不用写任何异步 Signal Handler 就优雅响应 `SIGINT` `SIGTERM`？
3. **高频面试追问**：Redis 执行 `bgsave` 时要调用 `fork()`，既然有写时复制（COW），为什么百 GB 大实例在 `fork()` 瞬间依然会出现几十毫秒的延迟抖动？
---

> [!tip]- 💡 点击查看解析
> 1. **孤儿进程**：父进程先退出，内核立刻把子进程过继给 `PID 1`（`init` `systemd`）收养，子进程结束时由 `PID 1` 自动 `wait` 回收，**无害**。
>    - **僵尸进程（`Z` 状态）**：子进程已终止但父进程既没调 `wait/waitpid` 也没忽略 `SIGCHLD`，内核只能保留它的进程描述符 `task_struct` 与退出码等待父进程查询，长期积累会耗尽全局 `pid_max` 导致无法创建新进程。
> 2. **Linux 首选 `signalfd`**：启动前用 `sigprocmask` `pthread_sigmask` 屏蔽 `SIGINT` `SIGTERM`，再用 `signalfd(-1, &mask, SFD_NONBLOCK | SFD_CLOEXEC)` 将信号转换成普通文件描述符挂进 `epoll`。信号到来时 `epoll_wait` 像收网络包一样唤醒主循环，直接 `read(sfd, ...)` 安全处理，彻底摆脱 Async-Signal-Safe 限制。
>    - **跨平台备选 Self-Pipe Trick**：Handler 内只执行异步安全的 `write(pipefd[1], &sig, 1)`，由 `epoll_wait` 监听读端 `pipefd[0]` 唤醒处理。
> 3. `fork()` 虽然不拷贝数据页本身，但必须**完整拷贝父进程的页表（Page Table）以及内核 VMA 结构体**。
>    - 一个 100GB 内存实例约有 2600 万个 4KB 页，页表本身就高达数百 MB，拷贝页表会阻塞主线程数十毫秒；此外若开启了 2MB 透明大页（THP），父进程只要修改 1 字节就会触发 2MB 整页的 COW 拷贝，使内存膨胀与延迟雪上加霜。

---

## 六、本课通关打卡

- [ ] 能脱稿说出硬件异常 4 大分类的返回策略，并讲清 `Pending & ~Blocked` 在内核返回用户态时的信号合并与递达机制。
- [ ] 已在本地分步编译运行 `exp1_fork_exit.cpp`、`exp2_signal_merge.cpp`、`exp3_safe_reap.cpp`，并亲眼复现了 `exit(0)` 双重缓冲和 `if` 漏收卡死现象。
- [ ] 能向面试官讲清异步信号安全死锁原因、Handler 三铁律（保 `errno`、`while+WNOHANG`、无锁安全函数）及 `signalfd` 同步化方案。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] CSAPP 中的硬件异常分为哪四类（中断 陷阱 故障 终止）？它们是同步还是异步？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：中断（外部设备触发）是异步的；陷阱（如系统调用）、故障（如缺页异常）和终止（如硬件致命错误）都是由当前执行指令直接触发的同步异常。
> - **原理解释**：返回策略各不相同：中断与陷阱处理完通常返回下一条指令；故障如果可修复（如按需缺页）就重新执行当前指令，不可修复则终止进程；终止直接放弃当前进程不再返回。
> - **常见误区**：把“缺页异常”归为不可恢复的错误，实际上它是操作系统按需分配和写时复制的核心正常机制。

### 2. [易混辨析] 硬件和操作系统层面的异常，与 C++ 的 `try...catch` 语言级异常是一回事吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：完全不是一回事：硬件 OS 异常是 CPU 特权态与内核协作的底层控制流突变，而 `try...catch` 是纯用户态编译器生成的栈展开逻辑。
> - **原理解释**：除以零或空指针解引用触发的是硬件故障，随后由内核转成 `SIGFPE` 或 `SIGSEGV` 信号发给进程；普通的 C++ `catch (...)` 根本抓不住它们，必须通过 `<csignal>` `<signal.h>` 中的 `sigaction` 等信号机制（或平台专用接口）处理。
> - **常见误区**：以为用 `try { *p = 1; } catch (...) {}` 就能兜底拦截空指针崩溃。

### 3. [机制追问] Linux 内核在什么时候检查并递达进程收到的信号？为什么未决信号集 `pending` 用位图会导致信号合并丢失？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：内核通常在从内核态返回用户态前检查 `pending & ~blocked`；因为标准信号在位图中只占 1 个 bit，同种信号在被处理前到达多次只会合并成 1 次。
> - **原理解释**：进程在用户态正常执行时不会随时被强行切入信号处理函数，而是等系统调用返回、中断结束或时间片重调度返回用户态的瞬间检查待处理且未阻塞的信号位图。既然每个信号只有“0 或 1”两种状态，它不记录到达次数，因此同时退出多个子进程可能只递达一次 `SIGCHLD`。
> - **常见误区**：以为 `SIGCHLD` 处理函数里调用一次 `wait` 就能收走所有退出的子进程，忽略了信号合并导致残留僵尸进程。

### 4. [机制追问] 为什么不能在异步信号处理函数（Signal Handler）里直接调用 `printf` 或 `malloc`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`printf` 和 `malloc` 内部都维护全局缓冲或内存池并持有锁，如果主流程正拿着锁时被信号打断，Handler 里再次申请同一把锁会导致单线程自己死锁自己。
> - **原理解释**：Signal Handler 可以打断主程序的任意两条指令之间，因此里面只能调用 POSIX 规定的异步信号安全函数（例如 `<unistd.h>` 中的 `write` 直接发系统调用而不经过 stdio 缓冲），并且不能破坏主流程的 `errno`（进出时需保存恢复）。
> - **常见误区**：为了图省事直接在 Handler 里写 `printf` 打日志，测试时偶尔正常，高并发线上却偶发卡死或内存损坏。

### 5. [易混辨析] `exit()` 和 `_exit()` 在退出进程时的行为有什么关键区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`exit()`（`<cstdlib>`）会先刷出 stdio 缓冲区并执行 `atexit` 注册的清理函数再陷入内核；`_exit()`（`<unistd.h>`）直接触发退出系统调用，不刷用户态缓冲。
> - **原理解释**：父进程调用 `fork()` 创建子进程时会把用户态 stdout 缓冲区也一起复制一份；如果子进程在执行失败路径里调用 `exit()`，就会把父进程还没输出的那份缓冲内容再打印一遍，造成双重输出。因此 `fork()` 后的子进程出错退出应使用 `_exit()`。
> - **常见误区**：以为只要调了 `exit(0)` 就不会有任何副作用，忽略了用户态 C 库缓冲被父子进程各自刷新一次的经典坑。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]]
- **下一课**：[[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

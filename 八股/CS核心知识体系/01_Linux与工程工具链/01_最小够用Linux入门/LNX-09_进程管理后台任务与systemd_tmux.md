---
id: LNX-09
title: "进程管理、后台任务与 systemd/tmux"
aliases:
  - LNX-09
  - Linux进程管理
  - 信号与kill
  - systemd与tmux
module: "01_Linux与工程工具链 / 01_最小够用Linux入门"
source_books:
  - "《只学够用的 Linux》第 9 章"
  - "《USTC Linux 101》第 10 章"
prerequisites:
  - "[[LNX-08_文本三剑客grep_find_sed_awk实战]]"
status: todo
estimated_minutes: 40
tags:
  - linux
  - process
  - signal
  - systemd
  - tmux
  - nohup
---

# LNX-09：进程管理、后台任务与 systemd/tmux

> [!abstract] 🧭 本课定位
> 学完本课你将彻底搞懂 Linux 信号控制（先 `SIGTERM` 后 `SIGKILL`）、`nohup/tmux/systemd` 后台保活原理，以及 `R/S/D/T/Z` 五种进程状态的底层排错逻辑。
> - **上一课**：[[LNX-08_文本三剑客grep_find_sed_awk实战]] ｜ **下一课**：[[LNX-10_SSH密钥免密与网络排错工具]]
> - **跨学科联动**：[[OS-03_CPU调度MLFQ与Linux_CFS红黑树]] · [[CSAPP-08_异常控制流中断进程与Linux信号安全]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在远程服务器上跑训练、编译或后台服务时，新手最常踩中三个连环坑：

1. **断网全军覆没**：你在命令末尾加了个 `&`（如 `python train.py &`），以为它进后台就稳了；结果笔记本一合盖、SSH 断开，跑了 4 小时的任务瞬间被系统连坐杀死。
2. **停机直接拔电源**：停服务时习惯性敲 `kill -9`，进程连刷盘和关闭数据库连接的机会都没有，直接留下损坏的半截文件。
3. **遇到“杀不死”的进程发懵**：`top` 里看到 Load Average 飙高，或者某个 `Z` 态进程怎么 `kill -9` 都纹丝不动。

要解决这些问题，核心只有两套工程直觉：

- **保活要脱离 SSH 会话树**：普通 `&` 只是把任务放进当前 Shell 的后台作业表，命根子依然拴在 SSH 控制终端上；想真正保活，必须通过 `nohup`、`tmux` 或 `systemd` 切断 `SIGHUP` 连坐链。
- **停机要分“通知”和“强杀”两步**：先发 `SIGTERM (15)` 让程序自己把内存数据刷盘再体面退出；实在卡死超时，才请内核用 `SIGKILL (9)` 强制回收。

> [!summary] ⚡ 核心结论
> 1. **优雅停机先 15 后 9**：`kill <PID>` 默认发 **`SIGTERM (15)`** 允许进程捕获并收尾；**`SIGKILL (9)`** 由内核直接终结进程，无法捕获，仅作超时兜底。
> 2. **后台保活分三档**：临时交互长任务用 **`tmux`**；一次性无交互脚本用 **`nohup cmd </dev/null > app.log 2>&1 &`**；生产常驻服务必须交由 **`systemd`** 托管。
> 3. **僵尸态 (`Z`) 与不可中断态 (`D`) 杀不死**：`Z` 态早已死透只等父进程 `wait()` 收尸；`D` 态卡在内核磁盘/NFS 驱动里，等硬件返回前绝不处理信号。
> 4. **进程体检三板斧**：`pgrep -af` / `ps` 精准找 PID，`top`/`htop` 看 CPU 与 Load，`ss`/`lsof` 查端口和句柄。

---

## 二、核心原理分步讲透

### 2.1 为什么 SSH 断网普通 `&` 会死，`tmux` 里的进程却没事？

当你通过 SSH 连上服务器时，系统会为你串联起一条父子进程链：`sshd` $\rightarrow$ `bash`（绑定控制终端如 `pts/0`）$\rightarrow$ 你启动的程序。

一旦网络断开或终端窗口关闭，内核发现控制终端失效，会立刻向这个会话的前台/后台进程组广播 **`SIGHUP (1)`（挂断信号）**。`SIGHUP` 的默认动作就是**终止进程**，所以裸 `&` 任务当场死亡。

`tmux` 采用 **Client-Server（客户端-服务端）** 架构彻底打破了这条锁链：

```mermaid
flowchart TB
    INIT["systemd (PID 1)"]

    subgraph CASE_A["Case A: 普通 SSH + & (断网即团灭)"]
        SSHD_A["sshd"] --> BASH_A["bash (控制终端 pts/0)"]
        BASH_A -->|"SSH 断开 -> 内核广播 SIGHUP"| PY_A["python train.py & (被连坐杀死)"]
    end

    subgraph CASE_B["Case B: tmux 会话 (进程树脱离 SSH)"]
        SSHD_B["sshd"] --> BASH_B["bash"] --> CLIENT["tmux client (断网仅它断开)"]
        TMUX_SRV["tmux server (独立后台守护进程)"] --> BASH_T["bash (虚拟终端 pts/3)"]
        BASH_T --> PY_B["python train.py (安然无恙, tmux attach 可恢复)"]
    end

    INIT --> CASE_A
    INIT --> CASE_B
```

- **真正在跑任务的是 `tmux server`**：它从当前终端脱离（daemonize），独立挂在用户会话或 `PID 1` 下，自己模拟出虚拟终端 `pts/3`。
- **你眼前的窗口只是 `tmux client`**：断网时死的只是客户端视图；服务器上的 `tmux server` 和 `python train.py` 甚至不知道你断过网，重连后 `tmux attach` 就能接回现场。

### 2.2 后台保活三档方案怎么选？

| 对比维度 | 裸 `&` | `nohup ... &` | `tmux` | `systemd` |
| :--- | :---: | :---: | :---: | :---: |
| **SSH 断开是否存活** | ❌ 收到 `SIGHUP` 死亡 | ✅ 屏蔽 `SIGHUP` | ✅ 脱离 SSH 进程树 | ✅ 由 `PID 1` 托管 |
| **能否随时重连看输出** | ❌ 无法重连 | ⚠️ 只能 `tail -f` 日志 | ✅ `attach` 完整恢复终端 | ⚠️ 通过 `journalctl` 看日志 |
| **进程崩溃自动重启** | ❌ 不会 | ❌ 不会 | ❌ 不会 | ✅ `Restart=on-failure` |
| **典型适用场景** | 临时几秒小命令 | 一次性跑批、后台导出 | 编译内核、模型训练、长调试 | Web 后端、数据库、Redis |

- **为什么生产服务不用 `tmux` 而必须用 `systemd`？** 因为 `tmux` 只是“防断网”，如果程序自己内存溢出（OOM）崩溃或服务器重启，`tmux` 不会帮你拉起它；`systemd` 则能做到开机自启、崩溃秒级重启、cgroup 资源限额以及统一日志轮转。

### 2.3 信号机制：为什么 `SIGTERM (15)` 能收尾，而 `SIGKILL (9)` 不能？

信号（Signal）是 Linux 内核发给进程的“软件中断”。需要理解一个关键底层事实：**内核并不是随时打断进程跑信号处理函数，而是在进程从内核态返回用户态的瞬间，检查有没有待处理信号。**

- **`SIGTERM (15)`（`kill` 默认信号）**：温和通知。程序可以提前用 `signal()` / `sigaction()`（或 Bash 的 `trap`）注册回调函数，收到后从容关闭监听端口、把缓冲区数据 `fsync` 刷盘，最后调用 `exit(0)`。
- **`SIGKILL (9)`**：强制清场。内核**不允许任何进程捕获、阻塞或忽略 `9` 号信号**；内核收到 `kill -9` 请求后，直接回收该进程的内存页表、文件描述符与 `task_struct`，用户代码连一行收尾指令都执行不到。

| 信号名 | 编号 | 能否捕获/忽略 | 触发方式与工程用途 |
| :--- | :---: | :---: | :--- |
| **`SIGHUP`** | `1` | 可以 | 终端挂断通知；Nginx/sshd 常复用它实现“不中断服务热重载配置” |
| **`SIGINT`** | `2` | 可以 | 键盘 `Ctrl+C` 发送给前台进程组的中断信号 |
| **`SIGKILL`** | `9` | **绝对不能** | 内核直接强杀，`SIGTERM` 超时无响应后的最后兜底手段 |
| **`SIGTERM`** | `15` | 可以 | `kill <PID>` 的默认信号，通知服务优雅停机（Graceful Shutdown） |
| **`SIGTSTP`** | `20` | 可以 | 键盘 `Ctrl+Z` 发送，将前台任务暂停并放到后台挂起 |
| **`SIGCONT`** | `18` | 仅可捕获 | 配合 `fg`/`bg` 命令唤醒处于 `T`（暂停）状态的进程 |

### 2.4 Linux 进程五种状态与“杀不死”之谜

在 `ps` 或 `top` 的 `STAT` 列里，你经常看到 `R`、`S`、`D`、`T`、`Z` 五个字母，它们之间的流转关系如下：

```mermaid
flowchart TD
    START["fork() + execve()"] --> R["R (Running/Runnable: 运行中或排队等CPU)"]
    R -->|"等网络/锁/sleep"| S["S (可中断睡眠: 可响应信号)"]
    S -->|"事件就绪或收到信号"| R
    R -->|"同步磁盘/NFS I/O"| D["D (不可中断睡眠: 无视 kill -9)"]
    D -->|"硬件 I/O 返回"| R
    R -->|"Ctrl+Z (SIGTSTP)"| T["T (已暂停: 可用 fg/bg 恢复)"]
    T -->|"fg / bg (SIGCONT)"| R
    R -->|"exit() 且父进程未 wait()"| Z["Z (Zombie 僵尸态: 等父进程或 PID 1 收尸)"]
```

- **为什么 `D` 态（Uninterruptible Sleep）连 `kill -9` 都杀不死？** 因为进程正陷在内核态等待磁盘控制器或 NFS 远程存储返回数据。如果此时强杀，正在进行中的 DMA 硬件传输可能写坏文件系统或内核锁状态，所以内核规定硬件返回前**绝不切回用户态处理任何信号**。
- **为什么 `Z` 态（Zombie）也杀不死？** 僵尸进程其实**已经死了**——它的代码段、堆栈和打开的文件早被内核释放，只剩下一条记录退出码的 `task_struct` 尸体条目，等着父进程调用 `wait()` / `waitpid()` 读取。对已经死掉的东西再发 `kill -9` 当然毫无反应。
- **孤儿进程 vs 僵尸进程**：父进程先死，子进程叫**孤儿进程**，内核会立刻让 `PID 1`（`systemd`）收养它并替它收尸，**没有危害**；子进程先死但父进程活着却一直不 `wait()`，才产生**僵尸进程**，堆积多了会耗尽系统 PID 号。

> [!note]- 🔎 进阶拓展：徒手透视 `/proc/<PID>`、忘记加 `tmux` 的补救、`systemd` 单元规范
> - **没有 `ps` 时查 `/proc/<PID>`**：`ps` 和 `top` 只是解析 `/proc` 虚拟文件系统的命令行外壳。在精简容器里，你可以直接 `ls -l /proc/$$/exe` 看真实可执行文件路径，`ls -l /proc/$$/fd` 看打开的文件与 Socket，`cat /proc/$$/status` 看状态与内存。
> - **任务跑一半忘了套 `tmux` 怎么救**：① 按 `Ctrl+Z` 暂停任务（进入 `T` 态）→ ② 敲 `bg` 让它在后台恢复运行 → ③ 敲 `disown -h %1` 把它从当前 Shell 的 `SIGHUP` 通知名单里摘除（注意此时它仍绑定当前 stdout，建议仅应急使用）。
> - **`systemd` 生产单元文件铁律**：新建 `/etc/systemd/system/myapp.service` 时，核心字段如下：
>   - `[Service]` 中 `ExecStart` **必须写完整绝对路径**（因为 `systemd` 默认不会读取你的 `~/.bashrc` `PATH`，默认工作目录是 `/`）；
>   - 务必显式配置 `WorkingDirectory=/opt/myapp`、`User=deploy`（禁止裸奔 `root`）以及 `Restart=on-failure`、`RestartSec=3s`；
>   - 改完配置后必须执行 `sudo systemctl daemon-reload` 让配置生效，再 `sudo systemctl enable --now myapp`。

---

## 本章用到的命令参数与接口速查

### 1. 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` / `rm -f` / `cat` | `coreutils` / Bash | 建目录、串联、切目录、强制删文件、打印文件内容 | 重复建目录 `-p` 不报错 |
| `cat <<'EOF' > worker.sh` / `chmod +x` | Here-Doc / `coreutils` | 写入脚本（单引号 `'EOF'` 保护内部 `$$` 不被提前展开）并加可执行权限 | 漏掉单引号会导致 `$$` 被替换为当前终端的 PID |
| `$$` / `$!` / `$?` | Bash 特殊变量 | `$$` 当前进程/脚本 PID；`$!` 最近一个后台作业的 PID；`$?` 上条命令退出码 | 进程被信号 `N` 杀掉时退出码遵循 `128 + N`（如 `SIGKILL(9)` → **`137`**） |
| `trap cleanup SIGTERM` | Bash 内置命令 | 注册信号回调：收到 `SIGTERM (15)` 时执行 `cleanup` 函数做刷盘收尾 | Bash 会等当前前台子命令（如 `sleep`）完成后才触发 `trap`，因此循环宜用短睡眠 `0.2` |
| `nohup cmd </dev/null > log 2>&1 &` | `coreutils` / Shell | `nohup` 屏蔽 `SIGHUP (1)` 防断网连坐；`</dev/null` 防止后台读 `stdin` 被挂起（`SIGTTIN`）；`> log 2>&1` 合并输出；末尾 `&` 异步放后台 | 裸 `&` 不免疫 `SIGHUP`，关闭 SSH 即团灭 |
| `ps -o pid,ppid,stat,cmd -p "$PID"` | `procps` `ps` | `-o` 自定义输出列（PID/父 PID/状态/命令）；`-p` 仅筛选指定 PID | `ps -eo ...` 列出全系统所有进程；`STAT` 常见 `R`/`S`/`D`/`T`/`Z` |
| `awk '$3 ~ /^Z/'` | `awk` | 正则匹配第 3 列（`STAT`）以 `Z` 开头的僵尸进程行 | 僵尸进程显示 `<defunct>`，发 `kill -9` 无效 |
| `kill -TERM` / `kill -KILL` | Bash builtin / `kill` | `-TERM`（默认 `-15`）发 `SIGTERM` 优雅停机；`-KILL`（`-9`）由内核直接强杀，无法捕获 | **先 15 后 9**；`kill` 的本质是“向进程发信号”，不是“杀死” |
| `wait "$PID"` / `\|\|` / `sleep` | Bash builtin / `coreutils` | `wait` 阻塞等后台子进程结束并回收其退出码；`\|\|` 失败时执行后句；`sleep` 休眠秒数 | 避免用 `ps aux \| grep` 抓 PID（容易连 `grep` 自身误杀） |
| `pgrep -f '/opt/app/svc'` | `procps` `pgrep` | 按完整命令行（`-f`）精准查找进程 PID，天然排除自身 | `pgrep -af` 可同时打印 PID 与命令行 |
| `timeout 10 tail --pid="$PID" -f /dev/null` | GNU `coreutils` | 最多等 10 秒，监听指定 PID 退出即立刻返回（不死等） | 生产优雅停机等待脚本的经典惯用写法 |
| `tmux new -s lab` / `tmux new -d -s name 'cmd'` | `tmux` 终端复用器 | `-s` 指定会话名；`-d`（detached）后台静默创建不立刻附着 | 会话内按 **`Ctrl+b` 松开再按 `d`** 无损脱离后台 |
| `tmux ls` / `tmux attach -t lab` | `tmux` | `ls` 列出所有存活会话；`attach -t`（简写 `a -t`）重新接回指定会话 | 进程挂在独立的 `tmux server` 下，抗 SSH 断网 |
| `ping 127.0.0.1` | `iputils-ping` | 持续向本机回环发 ICMP 探测包（实验中模拟前台持续运行任务） | `Ctrl+C` 发送 `SIGINT (2)` 中断 |
| `python3 -c '代码'` | Python 解释器 | 直接执行单行 Python 代码字符串，此处用于快速演示制造僵尸进程 | 末尾加 `&` 放后台观察其 `Z` 态 |
| `fg` / `bg` / `disown -h %1` | Bash 作业控制 | `Ctrl+Z` 暂停后：`fg` 回前台、`bg` 后台续跑、`disown -h %1` 从 `SIGHUP` 名单摘除 | 仅作“忘套 `tmux`”时的应急补救 |
| `sudo systemctl daemon-reload` / `enable --now` | `systemd` 控制 | 修改 `.service` 文件后 `daemon-reload` 重读配置；`enable --now` 设置开机自启并立即启动 | `[Service]` 内 `ExecStart` 必须写绝对路径 |

### 2. 本课涉及的 POSIX 进程与信号接口速查表

| 符号 / 接口 | 所属模块 / 头文件（平台） | 作用、参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `os.fork()` / `fork()` | Python `os` / `<unistd.h>` (POSIX) | 复制当前进程创建子进程；父进程收到子 PID，子进程收到 `0`，失败返回 `-1` | Windows 原生不支持 `fork()`；`os._exit(0)` 让子进程跳过缓冲清理立即退出 |
| `os._exit(0)` / `_exit()` | Python `os` / `<unistd.h>` (POSIX) | 直接触发内核退出系统调用，不执行用户态缓冲区冲洗或 `atexit` 钩子 | 实验 3 用它迅速造出 `Z` 态僵尸子进程 |
| `signal()` / `sigaction()` | `<csignal>` / `<signal.h>` (POSIX) | 注册信号处理函数（生产推荐更可靠的 `sigaction`）；`SIGKILL (9)` 绝不可捕获/忽略 | 信号处理函数内只能调用异步信号安全函数（勿在 C/C++ 里 `printf`/`malloc`） |
| `wait()` / `waitpid()` | `<sys/wait.h>` (POSIX) | 回收已退出子进程的 `task_struct` 退出记录，彻底消灭僵尸进程 | 父进程退出后孤儿进程由 `PID 1`（`systemd`）自动收尸 |

> 更多同族接口与参数详解见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

下面把实验拆成 **3 个独立小实验**，每一步只有一条核心命令，并逐一拆解参数和输出字段。

### 实验 1：亲手对比 `SIGTERM (15)` 优雅刷盘 vs `SIGKILL (9)` 强杀丢数据

#### 步骤 1：创建本课独立实验目录并进入

这一步创建干净的工作目录，避免污染主目录。

```bash
mkdir -p ~/cs-lab/lnx-09 && cd ~/cs-lab/lnx-09
```

- `mkdir -p`：递归创建目录，若目录已存在则不报错。
- `&&`：前一条命令成功（退出码为 0）后再执行后面的 `cd`。

#### 步骤 2：编写一个能捕获 `SIGTERM` 的模拟服务 `worker.sh`

这一步创建一个 14 行的后台模拟脚本，它会在收到 `15` 号信号时先把状态写入 `state.db` 再退出。

```bash
cat <<'EOF' > worker.sh
#!/usr/bin/env bash
cleanup() {
  echo "[Worker $$] Caught SIGTERM! Flushing state to disk..."
  echo "CLEAN_SHUTDOWN_OK" > state.db
  exit 0
}

trap cleanup SIGTERM
echo "[Worker $$] Started and running in background..."
while true; do sleep 0.2; done
EOF
chmod +x worker.sh
```

- `$$`：Bash 内置变量，表示当前脚本进程自己的 **PID**。
- `trap cleanup SIGTERM`：向内核注册信号处理器，收到 `SIGTERM (15)` 时跳去执行 `cleanup` 函数。
- `while true; do sleep 0.2; done`：故意用 `0.2` 秒短睡眠循环，因为 Bash 要等当前正在跑的前台子命令（`sleep`）结束后才触发 `trap`，短睡眠能确保信号在 0.2 秒内被响应。
- `chmod +x`：赋予脚本可执行权限。

#### 步骤 3：用 `nohup` 将服务放入后台，并记录它的 PID

这一步让 `worker.sh` 脱离终端挂断信号并在后台运行，同时把日志写进 `worker.log`。

```bash
nohup ./worker.sh > worker.log 2>&1 &
PID1=$!
```

- `nohup`：屏蔽 `SIGHUP` 信号，防止终端关闭时任务被连坐杀死。
- `> worker.log`：把标准输出（`stdout`，文件描述符 1）重定向到 `worker.log`。
- `2>&1`：把标准错误（`stderr`，文件描述符 2）合并重定向到标准输出同一个文件里。
- `&`：把命令放进后台异步执行，立即归还终端控制权。
- `$!`：Bash 专用变量，保存**最近一个放入后台的进程 PID**。

#### 步骤 4：用 `ps` 观察活着的后台进程状态

这一步定向查询刚才启动的 `$PID1`，验证它当前处于什么进程状态。

```bash
ps -o pid,ppid,stat,cmd -p "$PID1"
```

- `-o pid,ppid,stat,cmd`：自定义输出列（进程号、父进程号、进程状态、启动命令）。
- `-p "$PID1"`：只过滤指定的 PID，避免像 `ps aux` 那样刷屏。

**预期输出与字段解读**：

```text
    PID    PPID STAT CMD
  14520   14518 S    /usr/bin/env bash ./worker.sh
```

- `PID=14520` 是工人进程编号，`PPID=14518` 是启动它的当前终端 Bash。
- `STAT=S` 表示它正处于**可中断睡眠**（正在跑 `sleep 0.2`），随时准备响应信号。

#### 步骤 5：发送 `SIGTERM (15)` 实现优雅停机并验货

这一步向 `$PID1` 发送 `15` 号信号，等待它退出后检查日志和磁盘标记文件。

```bash
kill -TERM "$PID1" && sleep 0.5 && cat worker.log state.db
```

- `kill -TERM "$PID1"`：等价于 `kill -15 "$PID1"` 或直接写 `kill "$PID1"`（`SIGTERM` 就是 `kill` 的默认信号）。
- `sleep 0.5`：留 0.5 秒让它跑完 `cleanup` 写盘并退出。

**预期输出**：

```text
[Worker 14520] Started and running in background...
[Worker 14520] Caught SIGTERM! Flushing state to disk...
CLEAN_SHUTDOWN_OK
```

- 你看到程序拦截了 `SIGTERM`，打印收尾日志并成功落盘了 `CLEAN_SHUTDOWN_OK`。

#### 步骤 6：对比实验——用 `SIGKILL (9)` 强杀看后果

这一步清理掉 `state.db` 后启动第二个工人进程，直接用 `-KILL (9)` 强杀，并打印它的退出码。

```bash
rm -f state.db
nohup ./worker.sh > worker2.log 2>&1 &
PID2=$!
sleep 0.4
kill -KILL "$PID2"
wait "$PID2" || echo "Exit code: $?"
ls -l state.db 2>&1 || true
```

- `kill -KILL "$PID2"`：等价于 `kill -9 "$PID2"`，要求内核立刻销毁进程。
- `wait "$PID2"`：阻塞等待后台子进程退出并拿到它的退出码（若被信号杀死，退出码遵循 **`128 + 信号编号`** 规则）。

**预期输出与解读**：

```text
bash: line 1: 14682 Killed                  nohup ./worker.sh > worker2.log 2>&1
Exit code: 137
ls: cannot access 'state.db': No such file or directory
```

- **`Exit code: 137`**：正是 `128 + 9`（`SIGKILL`），在 Kubernetes/Docker 里看到 `OOMKilled (137)` 就是内核发 `SIGKILL` 杀的！
- **`state.db` 不存在**：证明 `SIGKILL` 直接跳过所有用户态清理代码，数据根本没来得及写盘。

---

### 实验 2：体验 `tmux` 断网重连工作流

#### 步骤 1：新建一个带名字的 `tmux` 会话

这一步创建一个名叫 `lab` 的持久化会话，你会被自动带入一个全新虚拟终端。

```bash
tmux new -s lab
```

- `new`：新建会话（`new-session` 简写）。
- `-s lab`：给会话命名为 `lab`（强烈建议起有意义的名字，否则默认叫 `0`、`1` 容易混）。

#### 步骤 2：在会话里跑一个持续输出，然后按快捷键脱离（Detach）

在 `tmux` 窗口里执行一条持续命令模拟长任务：

```bash
ping 127.0.0.1
```

接着在键盘按下 **`Ctrl+b`**（同时按并松开），紧接着按 **`d`**。你会回到原终端并看到 `[detached (from session lab)]`。

#### 步骤 3：确认后台会话仍在运行并重连恢复现场

这一步先查看当前存活的所有 `tmux` 会话，再重新接管 `lab` 会话。

```bash
tmux ls
```

- `tmux ls`：列出当前 `tmux server` 托管的所有后台会话及窗口数。

确认列表中有 `lab` 后，重新接入会话：

```bash
tmux attach -t lab
```

- `attach`：重新挂载回已存在的会话（简写为 `tmux a -t lab`）。
- `-t lab`：指定目标（target）会话名 `lab`。
- 回到现场后你会看到 `ping` 一秒都没停过！按 `Ctrl+C` 停止 `ping`，再输入 `exit` 即可彻底关闭这个测试会话。

---

### 实验 3：亲手制造并清理一个僵尸进程（`Z` 态）

#### 步骤 1：用一行 Python 脚本制造维持 25 秒的僵尸进程

这一步启动一个父进程：它 `fork` 出子进程后，子进程立刻 `exit(0)`，但父进程故意不调用 `wait()` 而是睡 25 秒，随后放到后台。

```bash
python3 -c 'import os, time; pid = os.fork(); os._exit(0) if pid == 0 else time.sleep(25)' &
```

- `os.fork()`：在子进程里返回 `0`，在父进程里返回子进程 PID。
- `os._exit(0)`：子进程立刻退出，变成等待父进程收尸的僵尸。
- `time.sleep(25)`：父进程只顾着睡觉不收尸，让僵尸维持 25 秒供我们观察。

#### 步骤 2：用 `ps` 找出这个僵尸进程及其父进程 PPID

这一步按状态列过滤出所有 `Z` 开头的僵尸进程。

```bash
ps -eo pid,ppid,stat,cmd | awk '$3 ~ /^Z/'
```

- `-eo`：显示系统所有进程（`-e`）并按指定列（`-o`）排版。
- `awk '$3 ~ /^Z/'`：第 3 列是 `STAT`，只打印以 `Z` 开头的行。

**预期输出与解读**：

```text
  14891   14890 Z    [python3] <defunct>
```

- `<defunct>` 和 `Z` 就是僵尸进程标志；尝试 `kill -9 14891` 会发现它依然还在列表里！
- 等 25 秒父进程 `14890` 自然退出（或直接执行 `kill 14890` 杀掉父进程），再运行上面的 `ps` 命令，僵尸进程会瞬间消失——因为 `PID 1` 接管并替它收了尸。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：用 `ps aux | grep` 抓 PID 后直接 `kill -9` 误杀自己

```diff
- # ❌ 错误：grep 本身的命令行里也包含 my_service，可能连 grep 或脚本自己一起误杀；且直接 -9 会丢数据
- kill -9 $(ps aux | grep my_service | awk '{print $2}')
+ # ✅ 正确：用 pgrep -f 精准匹配进程，先发 SIGTERM 等 10 秒，超时才兜底 SIGKILL
+ PID=$(pgrep -f '/opt/app/my_service' || true)
+ if [ -n "$PID" ]; then
+   kill -TERM "$PID"
+   timeout 10 tail --pid="$PID" -f /dev/null || kill -KILL "$PID"
+ fi
```

- **原因解析**：`ps aux | grep foo` 经常把 `grep foo` 自己也列出来。工程脚本应使用 `pgrep -f`（天然屏蔽自身）并遵循“先 `-TERM` 等待退出，超时再用 `-KILL`”的优雅停机流程。

### 4.2 踩坑 2：以为命令末尾加 `&` 就能抗住 SSH 断网

```diff
- # ❌ 错误：裸 & 仍挂在当前 SSH 会话的 PTY 下，关闭终端窗口瞬间收 SIGHUP 死亡
- python3 train.py > train.log 2>&1 &
+ # ✅ 正确：长耗时任务进 tmux，或用 nohup 屏蔽 SIGHUP 并重定向 stdin 为 /dev/null
+ tmux new -d -s train 'python3 train.py 2>&1 | tee train.log'
+ nohup python3 train.py </dev/null > train.log 2>&1 &
```

- **原因解析**：`&` 只决定“是否阻塞当前终端输入”，不改变进程所属的会话和信号归属；`nohup` 配合 `</dev/null` 还能避免后台程序意外试图读标准输入而被内核挂起（`SIGTTIN`）。

### 4.3 踩坑 3：`systemd` 的 `.service` 文件里写相对路径导致 `status=203/EXEC` 报错

```diff
  [Service]
- # ❌ 错误：systemd 不读 ~/.bashrc，找不到相对路径或非标准 PATH 下的命令
- ExecStart=python3 app.py
+ # ✅ 正确：必须写绝对路径，并显式指定工作目录与非 root 运行用户
+ User=deploy
+ WorkingDirectory=/opt/myapp
+ ExecStart=/usr/bin/python3 /opt/myapp/app.py
+ Restart=on-failure
```

- **原因解析**：`systemd` 在纯净隔离环境中拉起服务，默认工作目录是 `/`，必须使用绝对路径和 `WorkingDirectory`。

---

## 五、自测与面试追问

1. **负载排查**：一台 4 核服务器在 `top` 里显示 Load Average 为 `12.00`，但 CPU 使用率只有 15%，系统却卡得要命，为什么？
2. **信号与退出码**：`kill -15` 和 `kill -9` 的本质区别是什么？为什么在 Kubernetes/Docker 里看到容器退出码 `137` 往往意味着被强杀？
3. **面试高频**：孤儿进程（Orphan）和僵尸进程（Zombie）有什么区别？发现线上大量僵尸进程怎么处理？
---

> [!tip]- 💡 点击查看解析
> 1. Linux 的 Load Average 统计的不仅是排队等 CPU 的 **`R`（可运行）** 进程，还包含处于 **`D`（不可中断睡眠）** 状态的进程平均数。
>    - CPU 仅 15% 而 Load 高达 12，说明大量进程正卡死在 **`D` 状态等待慢速磁盘、坏道或僵死的 NFS 存储 I/O**，CPU 空闲但系统响应全卡死。
> 2. `kill -15`（`SIGTERM`）递交给进程信号处理器，允许程序关闭连接、刷新缓存后自行退出；`kill -9`（`SIGKILL`）由内核直接回收进程结构体，用户代码无法拦截。
>    - POSIX 规范约定进程被信号 $N$ 终止时，退出码为 $128 + N$。`137 = 128 + 9`，代表进程收到了 `SIGKILL (9)`（常见于宿主机 OOM Killer 强杀或优雅停机超时被强制击毙）。
> 3. **孤儿进程**：父进程先退出，内核自动将其过继给 `PID 1`（`systemd`），由 `PID 1` 负责收尸，**没有危害**。
>    - **僵尸进程**：子进程已退出但父进程忘了调用 `wait()`/`waitpid()` 回收退出状态，持续堆积会占满系统 PID 表导致无法 `fork` 新进程。
>    - **处理办法**：对僵尸进程 `kill -9` 无效。必须通过 `ps -eo pid,ppid,stat` 找到它的**父进程 PPID**，修复父进程代码（捕获 `SIGCHLD` 调 `waitpid`）或直接重启/杀掉父进程，让僵尸成为孤儿被 `PID 1` 清理。

---

## 六、本课通关打卡

- [ ] 我已在 `~/cs-lab/lnx-09` 分步完成实验 1，亲眼验证了 `SIGTERM (15)` 触发 `state.db` 落盘，而 `SIGKILL (9)` 导致退出码 `137` 且未清理。
- [ ] 我已掌握 `tmux new -s` / `Ctrl+b d` / `tmux ls` / `tmux attach -t` 断网保活工作流，不再用裸 `&` 跑长耗时任务。
- [ ] 我已在实验 3 亲手制造并清理过 `Z` 态僵尸进程，能清晰讲出 `R/S/D/T/Z` 五种状态与为什么 `D/Z` 不吃 `kill -9`。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LNX-08_文本三剑客grep_find_sed_awk实战]]
- **下一课**：[[LNX-10_SSH密钥免密与网络排错工具]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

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

# LNX-09：进程状态、信号、`tmux` 保活与 `systemd` 托管

> [!abstract] 本课定位
> - **核心目标**：一次讲透 `SIGHUP` 连坐与 `tmux` `nohup` `systemd` 三档保活方案、`SIGTERM (15)` vs `SIGKILL (9)` 与退出码 `137`、`R S D T Z` 五种进程状态（为何 `D` 和 `Z` 杀不死），以及 `systemd` 生产单元文件规范和资源排查三板斧。
> - **先修**：[[LNX-08_文本三剑客grep_find_sed_awk实战]]
> - **延伸阅读**：CPU 调度看 [[OS-03_CPU调度MLFQ与Linux_CFS红黑树]]；异常控制流与信号安全看 [[CSAPP-08_异常控制流中断进程与Linux信号安全]]；命令速查见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。
> - **上一课**：[[LNX-08_文本三剑客grep_find_sed_awk实战]] ｜ **下一课**：[[LNX-10_SSH密钥免密与网络排错工具]]

---

## 一、核心心智模型：为何 SSH 一断裸 `&` 就死，`tmux` 却没事？

SSH 登录时，系统串起一条会话树：`sshd` → `bash`（绑定伪终端 `pts/0`）→ 你启动的任务。命令末尾加 `&` 只是不阻塞当前输入，**进程依然挂在 SSH 控制终端下**。一旦断网或关窗，内核向该会话广播 **`SIGHUP (1)`** 挂断信号，默认终止任务。

`tmux` 采用 **Client-Server** 架构切断了这条连坐链：

```mermaid
flowchart TD
    INIT["systemd (PID 1)"]
    INIT --> SSH_A["Case A: 裸 & -> sshd -> bash (pts/0) -> python train.py &"]
    SSH_A -->|"断网广播 SIGHUP"| DIE["任务被连坐杀死"]
    INIT --> TMUX_S["Case B: tmux server (独立守护进程, 模拟 pts/3)"]
    TMUX_S --> WORK["python train.py (断网完全无感)"]
    CLIENT["tmux client (你眼前的窗口)"] -.->|"attach 接入 / 断网仅断开视图"| TMUX_S
```

### 三档后台保活方案选型

| 维度 | 裸 `&` | `nohup ... &` | `tmux` | `systemd` |
| :--- | :---: | :---: | :---: | :---: |
| SSH 断开是否存活 | 否 | 是（屏蔽 `SIGHUP`） | 是（脱离进程树） | 是（`PID 1` 托管） |
| 能否重连看交互界面 | 否 | 只能看日志 | 可以（`attach`） | 用 `journalctl` |
| 崩溃重启与资源限额 | 无 | 无 | 无 | 支持 |
| 典型场景 | 几秒小命令 | 一次性跑批导出 | 编译 训练 长调试 | 生产常驻服务 |

- **跑一半忘了套 `tmux` 的应急补救**：`Ctrl+Z` 暂停 → `bg` 后台继续 → `disown -h %1` 把该作业移出 Shell 的 `SIGHUP` 通知名单（仍绑定原 stdout，仅作应急）。

---

## 二、信号控制：优雅停机先 `15` 后 `9`

信号是内核发给进程的软件中断。内核通常在进程**从内核态返回用户态的瞬间**检查并投递待处理信号。

| 信号名 | 编号 | 可否捕获 忽略 | 高频用途 |
| :--- | :---: | :---: | :--- |
| `SIGHUP` | `1` | 可以 | 终端挂断；Nginx `sshd` 常复用为热重载配置 |
| `SIGINT` | `2` | 可以 | `Ctrl+C` 前台中断 |
| `SIGKILL` | `9` | **绝对不能** | 内核直接强杀回收，最后兜底 |
| `SIGTERM` | `15` | 可以 | `kill <PID>` 默认信号，通知优雅停机 |
| `SIGCONT` | `18` | 仅可捕获 | `fg` `bg` 唤醒暂停态进程 |
| `SIGTSTP` | `20` | 可以 | `Ctrl+Z` 暂停放后台 |

- **退出码 `128 + 信号编号` 规则**：在 Docker Kubernetes 里看到容器退出码 **`137`**，就是 `128 + 9`，代表收到了 `SIGKILL`（常见于 OOM Killer 强杀或优雅停机超时被击毙）。
- **C/C++ 注册信号处理**：`std::signal(SIGTERM, handler)`（`<csignal>`）或推荐用行为更确定的 POSIX `sigaction()`。信号处理函数内**只允许做异步信号安全操作**（例如只修改 `volatile std::sig_atomic_t` 标志位），绝不要调 `printf` `malloc` 或加锁。

### Shell 脚本捕获 `SIGTERM` 优雅落盘模板

```bash
#!/usr/bin/env bash
# 定义收到 SIGTERM 时的收尾函数：先把内存状态刷盘再正常退出
cleanup() {
  echo "[Worker $$] Caught SIGTERM, flushing state..."
  echo "CLEAN_SHUTDOWN_OK" > state.db
  exit 0
}

# 注册信号处理器（注意：Bash 需等当前前台子命令结束才触发 trap，所以循环内用短睡眠）
trap cleanup SIGTERM

echo "[Worker $$] Running..."
while true; do
  sleep 0.2
done
```

---

## 三、Linux 进程五种状态与“杀不死”之谜

```mermaid
flowchart TD
    NEW["fork() + execve()"] --> R["R 运行或排队等 CPU"]
    R -->|"等网络 锁 sleep"| S["S 可中断睡眠 (可响应信号)"]
    S -->|"事件就绪或信号"| R
    R -->|"同步磁盘或 NFS I/O"| D["D 不可中断睡眠 (无视 kill -9)"]
    D -->|"硬件 I/O 返回"| R
    R -->|"Ctrl+Z (SIGTSTP)"| T["T 已暂停 (fg/bg 恢复)"]
    T -->|"SIGCONT"| R
    R -->|"exit() 且父未 wait()"| Z["Z 僵尸态 (已死, 等收尸)"]
```

- **为什么 `D` 态连 `kill -9` 都杀不死**：进程正陷在内核态等磁盘或 NFS 返回，强杀可能破坏正在进行的 DMA 传输或内核锁，所以硬件返回前内核绝不处理任何信号。
- **面试经典：4 核 CPU 使用率仅 15%，Load Average 却高达 12**：因为 Linux 的 Load Average 同时统计 **`R`（可运行）和 `D`（不可中断睡眠）** 进程数。这说明大量进程卡死在慢磁盘、坏道或僵死的 NFS 存储 I/O 上。
- **为什么 `Z` 态（僵尸）也杀不死**：僵尸进程其实**已经死了**，只剩一条存着退出码的 `task_struct` 等父进程调 `wait()` `waitpid()` 读取。堆积过多会耗尽 PID 号。**处理办法**：用 `ps -eo pid,ppid,stat,cmd | awk '$3 ~ /^Z/'` 找到它的**父进程 `PPID`**，修复父进程回收逻辑或直接重启 杀掉父进程，让僵尸变成孤儿被 `PID 1` 收养清理。
- **孤儿进程 vs 僵尸进程**：父先死子活叫**孤儿进程**，会被 `PID 1`（`systemd`）自动收养并收尸，**无害**；子先死父不收尸才是**僵尸进程**。

---

## 四、高频进程 `tmux` 与 `systemd` 命令（就地拆解）

### 1. 进程 线程 内存体检

```bash
ps -eo pid,ppid,stat,cmd                         # -e 所有进程 -o 自定义输出列（查 Z 态/PPID）
ps aux --sort=-%cpu | head -n 10                 # --sort=-%cpu 降序（负号）找最吃 CPU 的前 10 进程；-%mem 按内存
pgrep -af 'my_service'                           # -f 匹配完整命令行 -a 带出 PID 与命令（天然不会把自身 grep 列出来）
top -H -p <PID>                                  # -H 线程视图，定位多线程进程里哪个 TID (LWP) 在满载（400% = 4 核）
free -h                                          # 看内存余量盯 available 列，别盯 free 列（空闲内存常被页缓存借走）
ls -l /proc/<PID>/exe /proc/<PID>/fd             # 精简容器没 ps 时，直接读 /proc 虚拟目录透视二进制与打开句柄
```

### 2. `nohup` 与 `tmux` 常用流

```bash
# nohup 标配：</dev/null 防后台读 stdin 触发 SIGTTIN 挂起，合并 stdout stderr 写日志
nohup ./worker.sh </dev/null > worker.log 2>&1 &
worker_pid=$!                                    # $! 记录最近后台作业 PID；$$ 是当前 Shell PID

# tmux 会话四连招
tmux new -s lab                                  # 新建名为 lab 的会话（窗口内按 Ctrl+b 松开再按 d 分离）
tmux ls                                          # 列出所有存活的后台会话
tmux attach -t lab                               # 接回 lab 会话（简写 tmux a -t lab）
tmux new -d -s train 'python3 train.py 2>&1 | tee train.log'   # -d 直接在后台创建会话运行任务
```

### 3. `systemd` 生产单元文件规范与操作

`systemd` 在纯净隔离环境启动服务，**不读取 `~/.bashrc`**，默认工作目录是 `/`，因此 `ExecStart` 必须写完整绝对路径：

```ini
# /etc/systemd/system/myapp.service
[Unit]
Description=My C++ Backend Service
# 等网络就绪后再启动
After=network.target

[Service]
# 禁止以 root 裸奔，指定专用低权限用户
User=deploy
# 显式指定工作目录，避免相对路径配置找不到
WorkingDirectory=/opt/myapp
# 必须写绝对路径（否则报 status=203/EXEC）
ExecStart=/opt/myapp/bin/server --config /opt/myapp/config.yaml
# 异常崩溃时 3 秒后自动拉起
Restart=on-failure
RestartSec=3s

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload                     # 修改 .service 文件后必须重载配置
sudo systemctl enable --now myapp                # enable 设开机自启，--now 同时立刻启动（不加不会马上拉起）
sudo journalctl -u myapp -n 50 -f                # -u 指定服务单元 -n 50 最近 50 行 -f 实时追踪日志
```

完整同族命令见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

---

## 五、最常栽的三个错（错对同框）

### 1. 用 `ps aux | grep` 抓 PID 后直接 `kill -9`

```bash
# 错误：可能把 grep 自己或脚本一起误杀，且直接 -9 让业务没机会刷盘收尾
kill -9 $(ps aux | grep my_service | awk '{print $2}')

# 正确：用 pgrep -f 精准查找，先发 SIGTERM 等最多 10 秒，超时才兜底 SIGKILL
PID=$(pgrep -f '/opt/app/my_service' || true)
if [ -n "$PID" ]; then
  kill -TERM "$PID"
  # timeout 10 限制等待时间；tail --pid 在进程消失时自动结束
  timeout 10 tail --pid="$PID" -f /dev/null || kill -KILL "$PID"
fi
```

### 2. `nohup` 漏掉 `</dev/null` 或以为裸 `&` 抗断网

```bash
# 错误：SSH 断开后收到 SIGHUP 直接死亡
python3 train.py > train.log 2>&1 &

# 正确：交互长任务进 tmux，无交互跑批用完整 nohup 写法
nohup python3 train.py </dev/null > train.log 2>&1 &
```

### 3. 以为 `systemctl enable myapp` 会立刻启动服务

- `enable` 只在开机启动目录创建软链接，**不会立刻启动**；必须写 `systemctl enable --now myapp` 或再补一条 `systemctl start myapp`。

---

## 六、记忆锚点速记卡

- **保活三档**：临时交互 `tmux`，跑批 `nohup ... </dev/null > log 2>&1 &`，常驻生产 `systemd`。
- **停机与退出码**：先 `SIGTERM (15)` 后 `SIGKILL (9)`；退出码 `137 = 128 + 9`（强杀 OOMKilled）。
- **状态与内存**：Load 高 CPU 低查 **`D` 态 I/O**；僵尸 **`Z` 态**找 `PPID` 杀父；内存余量盯 `free -h` 的 **`available`**。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `ps aux` 中的 `R`、`S`、`D`、`T`、`Z` 五种状态分别代表什么？为什么 `D` 和 `Z` 对 `kill -9` 无效？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `R` 运行或排队等 CPU，`S` 可中断睡眠（正常空闲服务大都在此态），`D` 不可中断睡眠（卡在内核磁盘或 NFS I/O），`T` 已暂停，`Z` 僵尸态（已退出未被父回收）。`D` 态等待底层硬件完成前内核拒绝递交信号以防损坏状态；`Z` 态已死透只剩退出码条目，需找父进程 `PPID` 处理。

### 2. [易混辨析] 孤儿进程和僵尸进程有什么区别？怎么清理僵尸进程？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 孤儿进程是父先死子仍活，内核立刻将其过继给 `PID 1`（`systemd`）负责收尸，无危害。僵尸进程是子先死但父进程未调 `wait()` `waitpid()` 回收，堆积会耗尽 PID 号。清理办法是修复父进程代码（处理 `SIGCHLD` 调 `waitpid`）或重启 杀掉父进程，让僵尸被 `PID 1` 接管回收。

### 3. [机制追问] 一台 4 核服务器 Load Average 为 12 但 CPU 使用率仅 15%，系统很卡，最可能是什么原因？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> Linux 的 Load Average 同时统计 **`R`（可运行）和 `D`（不可中断睡眠）** 状态的进程数。CPU 空闲但负载极高，通常意味着大量进程卡死在 **`D` 态等待慢速磁盘、坏道或僵死的 NFS 存储 I/O**。

### 4. [基础必答] `kill -15`（`SIGTERM`）和 `kill -9`（`SIGKILL`）的区别是什么？退出码 `137` 意味着什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `SIGTERM (15)` 是 `kill` 默认信号，进程可捕获并在退出前刷盘、关连接；`SIGKILL (9)` 不能被捕获或忽略，由内核直接强杀回收，容易丢数据。按 `128 + 信号编号` 规则，`137 = 128 + 9`，表示进程被 `SIGKILL` 终结（常见于容器 OOMKilled 或停机超时强杀）。

### 5. [易混辨析] `cmd &`、`nohup cmd &`、`tmux`、`systemd` 四种方式有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 裸 `&` 仍挂在当前 SSH 控制终端下，断网收 `SIGHUP` 会死；`nohup` 忽略 `SIGHUP`（配 `</dev/null > log 2>&1 &`）适合一次性跑批；`tmux` 是 Client-Server 架构，断网重连可 `attach` 恢复现场；`systemd` 提供开机自启、崩溃自动重启、资源配额和 `journald` 统一日志，是生产常驻服务标配。

### 6. [基础必答] 如何快速定位 CPU 或内存占用最高的进程？看 `free -h` 应该盯哪一列？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 交互式用 `top`（按 `P` 排 CPU、`M` 排内存）或 `htop`；快照用 `ps aux --sort=-%cpu | head -n 10` 或 `--sort=-%mem`；多线程内部排查用 `top -H -p <PID>`。看内存余量应盯 `free -h` 的 **`available` 列**而非 `free` 列，因为内核会把空闲内存借去做可随时回收的页缓存。

### 7. [易混辨析] 进程的 `PID`、`PPID`、`PGID` 和线程的 `TID`（LWP）分别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `PID` 是进程唯一编号（多线程共享同一个 `PID`/`TGID`）；`PPID` 是父进程编号；`PGID` 是进程组编号（便于把整条管道当整体收发终端信号）；`TID`/`LWP` 是内核调度的单个线程编号。多核上单线程最多跑满 100%，400% 说明至少有 4 个线程并发满载。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |
| Q7 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LNX-08_文本三剑客grep_find_sed_awk实战]]
- **下一课**：[[LNX-10_SSH密钥免密与网络排错工具]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

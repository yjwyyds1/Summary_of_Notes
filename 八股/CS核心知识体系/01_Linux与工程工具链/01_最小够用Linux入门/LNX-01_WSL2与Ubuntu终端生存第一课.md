---
id: LNX-01
title: "WSL2 与 Ubuntu 终端生存第一课"
aliases:
  - LNX-01
  - WSL2入门
  - Ubuntu终端生存
  - Shell与终端原理
module: "01_Linux与工程工具链 / 01_最小够用Linux入门"
source_books:
  - "《只学够用的 Linux》第 1 章"
  - "《USTC Linux 101》第 1-2 章"
prerequisites: []
status: todo
estimated_minutes: 30
tags:
  - linux
  - wsl2
  - ubuntu
  - shell
  - terminal
  - toolchain
---

# LNX-01：WSL2、终端分层与 Shell 生存第一课

> [!abstract] 本课定位
> - **核心目标**：一次讲透 WSL2 工作区选址铁律、终端与 Shell 三层分工、命令查找五级顺序、环境变量 `$PATH` 以及日常最高频的快捷键与离线手册查法。
> - **先修**：无（本模块起点）
> - **延伸阅读**：目录树与路径规则看 [[LNX-02_文件系统目录树与路径导航]]；进程创建与用户态内核态切换看 [[OS-01_受限直接执行用户态与内核态切换]]；命令参数速查见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。
> - **上一课**：起点：本体系首课 ｜ **下一课**：[[LNX-02_文件系统目录树与路径导航]]

---

## 一、核心心智模型：WSL2 架构与工作区选址铁律

C++ 服务端开发、数据库内核与容器生态几乎都运行在 Linux 上。如果在 Windows 原生 CMD 或 MinGW 下学习系统编程，`fork`、`epoll`、POSIX 权限语义与工具链都会与线上脱节。

WSL2 在轻量级 Hyper-V 虚拟化底座上直接运行**真实的 Linux 内核**，1～2 秒冷启动、内存按需弹性伸缩，系统调用完全兼容原生 Linux。它最容易踩的坑只有一件事：**源码该放哪块盘**。

```mermaid
flowchart TD
    APP["你的 C++ 项目与 Git 仓库"]
    APP --> FAST["推荐: ~/workspace (原生 ext4.vhdx)"]
    APP --> SLOW["禁区: /mnt/c/... (Windows NTFS)"]
    FAST --> VMBUS["走 VMBus 直通 Linux VFS 与页缓存"]
    SLOW --> P9["走 9P 协议跨虚拟机封包 + NTFS 权限模拟"]
    VMBUS --> GOOD["编译快 权限正常 Git diff 干净"]
    P9 --> BAD["小文件编译慢 5 到 20 倍 + 全变 0777"]
```

- **原生工作区 `~`（`/home/<用户名>`）**：落在 `ext4.vhdx` 虚拟磁盘上，享受 Linux 原生页缓存与目录项缓存。
- **跨界挂载盘 `/mnt/c` `/mnt/d`**：每次 `open`、`stat`、`read` 都要打包成 **9P 网络文件系统请求**跨虚拟机通信。C++ 编译动辄数万次头文件 `stat`，延迟会放大 5～20 倍，而且 NTFS 模拟的权限会把普通文件全标成 `0777`，污染 Git 的 `filemode` 变更记录。
- **正确工作流**：把源码 `git clone` 到 `~/workspace/`，在里面敲 `code .` 唤醒 Windows 端的 VS Code 远程连接编辑。

### WSL1 WSL2 与传统虚拟机快速对比

| 维度 | WSL1 | WSL2（推荐） | 传统虚拟机 |
| :--- | :--- | :--- | :--- |
| 内核形态 | 系统调用翻译层 | 真实 Linux 内核 | 完整内核与硬件模拟 |
| 容器兼容性 | 不完整 | 完整支持 Docker | 完整支持 |
| Linux 目录 I/O | 较慢 | 极快（原生 `ext4`） | 快 |
| 跨盘访问 Windows | 快 | 慢（9P 协议） | 需共享目录 |
| 启动与内存 | 秒开省内存 | 1～2 秒 动态内存 | 20 秒以上 固定占内存 |

---

## 二、一条命令如何跑起来：Terminal PTY 与 Shell 三层分工

很多人把“黑框终端”当成一个程序，其实它由三层接力完成：

```mermaid
flowchart TD
    USER["1. 敲击键盘 ls -l"] --> TERM["2. Terminal (如 Windows Terminal)"]
    TERM --> PTY["3. 伪终端 PTY (内核行规程缓存与信号拦截)"]
    PTY --> SH["4. Shell (/bin/bash 解析命令并寻址)"]
    SH --> KERN["5. Linux 内核 fork + execve 启动 /usr/bin/ls"]
    KERN --> OUT["6. stdout 字节流经 PTY 回传 Terminal 渲染"]
```

- **终端模拟器（Terminal）**：图形前端，只负责接收键盘输入和按字体颜色渲染文字，根本不懂 `ls` 是什么。
- **伪终端（PTY）**：Linux 内核提供的虚拟字符设备对。内部的**行规程（Line Discipline）**先暂存你正在输入的一行字（支持退格修改），直到按下 `Enter` 才把整行交给 Shell；同时直接拦截 `Ctrl+C`、`Ctrl+Z` 转成信号发给前台进程组。远程 SSH 连接时，`sshd` 同样向内核申请 PTY，所以远端也能流畅运行 `vim`、`top`。
- **Shell（如 `/bin/bash`）**：真正解释命令语法、展开通配符和变量、查路径并拉起子进程的管家。

---

## 三、命令查找五级顺序与 `cd` 为什么必须是内置命令

在 Bash 里敲出一个命令名（不包含 `/`）时，Shell 严格按以下顺序匹配，**命中即停**：

1. **别名（`alias`）**：自定义快捷替换，例如 `ll='ls -la'`。
2. **Shell 关键字（`keyword`）**：语法保留字，例如 `if`、`for`、`[[`。
3. **Shell 函数（`function`）**：当前会话定义的函数。
4. **内置命令（`builtin`）**：直接编译在 `/bin/bash` 内部，如 `cd`、`echo`、`export`、`ulimit`。
5. **外部程序（`$PATH`）**：按 `$PATH` 从左到右扫描目录，执行找到的第一个可执行文件。

### 面试常考：为什么 `cd` 不能做成 `/usr/bin/cd`？

- 每个进程的工作目录（`cwd`）独立存放在内核的进程结构体里。
- 如果 `cd` 是外部程序，Bash 必须先 `fork()` 出子进程去执行 `/usr/bin/cd`。子进程改完的是**它自己**的目录，运行完毕退出销毁后，**父进程（当前 Bash）的目录纹丝不动**。
- 同理，修改当前 Shell 环境变量的 `export` 和修改资源上限的 `ulimit` 也必须是内置命令。

### 安全原则：为什么当前目录 `.` 默认不在 `$PATH` 里？

- 如果 `.` 排在 `$PATH` 前面，攻击者在 `/tmp` 等公共目录放一个叫 `ls` 的木马脚本，你进去敲 `ls` 就会直接中招。
- 因此执行当前目录的程序必须显式写 `./a.out` 或 `./script.sh`。

---

## 四、每天必用的生存命令、快捷键与 `man` 手册

### 1. 身份 内核与环境排查命令

```bash
uname -srm              # -s 内核名 -r 发行版本（WSL2 含 microsoft-standard-WSL2） -m 架构（x86_64/aarch64）
id                      # 查看当前 UID GID 与所属附加组；id -u 只打印数字 UID（root 为 0）
tty                     # 打印当前标准输入连接的伪终端设备（如 /dev/pts/0）
df -Th "$HOME" /mnt/c   # -T 显示文件系统类型 -h 易读单位；核对 ~ 为 ext4 而 /mnt/c 为 9p
```

- `$HOME` 保存家目录路径，`$SHELL` 记录默认登录 Shell；**引用路径变量一律加双引号**防空格拆裂。
- `printf 'user=%s\n' "$(whoami)"`：`printf` 比 `echo` 跨平台行为更稳定，`$(...)` 为命令替换（去掉末尾换行）。

### 2. 看穿命令来源与拆解 `$PATH`

```bash
type -a cd printf ls                   # -a 列出所有同名来源（比 which 强，能识别 alias 和 builtin）
env printf "external\n"                # env 是外部程序，只能查 $PATH，可跳过 alias 与 builtin 强制调外部版
printf '%s\n' "$PATH" | tr ':' '\n'    # 用管道 | 把 stdout 喂给 tr，将冒号换成换行，按搜索顺序竖排显示
```

- `PATH` 常见前缀顺序为 `/usr/local/bin` 在 `/usr/bin` 之前，因此手动编译放进 `/usr/local/bin` 的新版软件会优先覆盖系统自带旧版。

### 3. 终端保命快捷键（Readline 行编辑与信号）

| 快捷键 | 底层动作 | 高频场景 |
| :--- | :--- | :--- |
| `Ctrl+C` | 发送 `SIGINT`（2 号） | 立刻终止卡住的命令 |
| `Ctrl+Z` | 发送 `SIGTSTP`（20 号） | 暂停任务到后台（误按后用 `fg` 恢复） |
| `Ctrl+D` | 发送 `EOF` | 空行时退出当前 Bash Python SSH 会话 |
| `Ctrl+L` | 发送清屏序列 | 日志刷屏后清空屏幕 |
| `Ctrl+R` | 历史反向增量搜索 | 输入关键词召回长命令 |
| `Ctrl+A` `Ctrl+E` | 光标跳行首 行尾 | 忘了加 `sudo` 时跳行首补上 |
| `Ctrl+W` `Ctrl+U` | 删前一词 清到行首 | 输错参数快速重写 |

### 4. 离线自救：`--help` `help` 与 `man` 分卷

同名条目在手册不同卷里意义完全不同，C/C++ 开发者必须记牢前三卷：

- **第 1 卷（用户命令）**：`man 1 printf`（终端里的 `printf` 命令）
- **第 2 卷（内核系统调用）**：`man 2 open`（Linux 系统调用原型与 `errno`）
- **第 3 卷（C 标准库函数）**：`man 3 printf`（`<stdio.h>` 里的库函数）
- **查内置命令**：`cd`、`export` 没有独立 `man` 页，用 `help cd` 查看。
- **查卷号索引**：`whatis printf` 列出所有同名条目及卷号；看 `man` 时按 `q` 退出。

### 5. `.wslconfig` 限制 WSL2 内存占用（按需配置）

Linux 会主动把空闲内存拿去做磁盘页缓存。若 WSL2 吃掉过多宿主机内存，可在 Windows 用户目录 `C:\Users\<用户名>\.wslconfig` 写入以下配置，并在 PowerShell 执行 `wsl --shutdown` 重启生效（保存好 WSL 内工作再执行）：

```ini
[wsl2]
# 限制 WSL2 虚拟机最大可用内存，防止宿主机卡顿
memory=8GB
# 限制分配给 WSL2 的逻辑 CPU 核数
processors=6
# 空闲时逐步回收页缓存归还给 Windows
autoMemoryReclaim=gradual
```

---

## 五、高频踩坑（错对同框）

### 1. 修改 `PATH` 漏写 `:$PATH` 导致所有命令消失

```bash
# 错误：直接覆盖 PATH，/usr/bin 被抹掉，ls vim grep 全部报 command not found
export PATH="$HOME/.local/bin"

# 正确：用冒号拼接并保留原有 $PATH
export PATH="$HOME/.local/bin:$PATH"
```

如果不慎覆盖导致命令失效，直接用绝对路径 `/usr/bin/nano ~/.bashrc` 改回并重启终端即可恢复。

### 2. 在 `/mnt/c` 里编译项目或用 `which` 误判命令来源

```bash
# 错误：在 9p 盘 clone 并编译，I/O 极慢且权限全乱
cd /mnt/c/Users/dev/Desktop && git clone https://example.com/repo.git

# 正确：放在 WSL2 原生 ext4 目录 ~/workspace 下开发
mkdir -p ~/workspace && cd ~/workspace && git clone https://example.com/repo.git
```

同理，排查“实际跑的是哪个命令”时别用外部命令 `which`（看不见 `alias` 和 `builtin`），一律用 **`type -a`**。

### 3. 把 `Ctrl+Z` 当成退出程序

- `Ctrl+Z` 只是发 `SIGTSTP` 把进程冻结塞进后台作业列表（`T` 态），它**仍占着内存、文件锁和端口**。
- 彻底终止前台程序请用 `Ctrl+C`。若误按了 `Ctrl+Z`，用 `jobs` 查看作业号，再敲 `fg %1` 拉回前台后按 `Ctrl+C`（或直接 `kill %1`）。

---

## 六、记忆锚点速记卡

- **工作区铁律**：代码放 `~`（`ext4`），绝不放 `/mnt/c`（`9p`）。
- **命令退出码秒判**：`127` = `command not found`（`PATH` 里没找到）；`126` = `Permission denied`（找到了但缺 `x` 权限或分区 `noexec`）。
- **查找优先级口诀**：别名 → 关键字 → 函数 → 内置 → `$PATH`。查来源用 `type -a`，查内置用 `help`，查调用分清 `man 1/2/3`。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `Ctrl+C` 和 `Ctrl+Z` 发出的信号分别是什么？按错 `Ctrl+Z` 后怎么恢复？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `Ctrl+C` 发送 `SIGINT`（2 号），请求中断并默认终止前台进程；`Ctrl+Z` 发送 `SIGTSTP`（20 号），将前台进程挂起到后台暂停态（`T` 态），依然占用内存和端口。按错后先 `jobs` 看作业号，用 `fg %1` 拉回前台继续（或再按 `Ctrl+C` 终止），也可用 `bg %1` 让它在后台继续跑。

### 2. [易混辨析] `PATH` 环境变量里的目录查找顺序有什么规则？为什么当前目录 `.` 默认不在 `PATH` 里？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 命令名不含 `/` 且未命中别名、关键字、函数、内置命令时，Shell 从左到右扫描 `PATH` 中冒号分隔的目录，命中第一个可执行文件即运行。不把 `.` 放进 `PATH` 是为了安全，防止在 `/tmp` 等公共目录误执行攻击者伪造的同名 `ls`。执行当前目录程序必须显式写 `./a.out`；追加路径必须写 `export PATH="/new/dir:$PATH"` 保留旧值。

### 3. [易混辨析] `command not found`（127）和 `Permission denied`（126）有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `command not found`（退出码 `127`）是 Shell 遍历 `PATH` 后根本没找到同名命令；`Permission denied`（退出码 `126`）是已经定位到文件，但缺少执行权限 `x`（脚本需 `chmod +x`）或所在文件系统以 `noexec` 挂载，导致内核 `execve` 拒绝启动。

### 4. [机制追问] 在 WSL2 里为什么在 `~` 下编译比在 `/mnt/c` 快很多？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `~` 位于 WSL2 虚拟机内部的原生 `ext4.vhdx` 虚拟盘上，直接走 Linux VFS 与页缓存，小文件元数据操作为微秒级；`/mnt/c` 必须通过 **9P 协议**跨虚拟化边界访问 Windows NTFS，并受安全检查影响，大量 `open` `stat` 操作延迟放大 5～20 倍，还会因权限模拟污染 Git `filemode`。

### 5. [机制追问] 为什么 `cd`、`export` 必须实现为 Shell 内置命令，而不能做成 `/usr/bin/` 下的外部程序？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 当前工作目录和环境变量是内核/进程各自私有的数据。如果做成外部程序，Bash 必须 `fork()` 出子进程执行，子进程修改完自身状态后立即退出销毁，父进程（当前 Bash）的目录与环境变量不会有任何改变。

### 6. [基础必答] 简述 Terminal、PTY、Shell 三层协作，以及如何快速判断一条命令的来源并查手册？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> Terminal 负责渲染文字与转发按键；PTY 伪终端的行规程负责行编辑缓冲与拦截 `Ctrl+C` 等控制信号；Shell 读取整行后按五级顺序寻址并调用 `fork + execve` 启动进程。查命令来源用 `type -a 命令名`（比只看 `$PATH` 的 `which` 全面）；查文档用 `--help`、`help 内置命令` 或 `man 1/2/3`（命令 系统调用 库函数）。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：起点：本体系首课
- **下一课**：[[LNX-02_文件系统目录树与路径导航]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

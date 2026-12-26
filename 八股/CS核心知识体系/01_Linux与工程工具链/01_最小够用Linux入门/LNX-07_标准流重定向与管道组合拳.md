---
id: LNX-07
title: "标准流重定向与管道组合拳"
aliases:
  - LNX-07
  - 重定向与管道
  - 标准输入输出
  - 文件描述符FD
module: "01_Linux与工程工具链 / 01_最小够用Linux入门"
source_books:
  - "《只学够用的 Linux》第 7 章"
  - "《USTC Linux 101》第 8 章"
prerequisites:
  - "[[LNX-06_用户权限sudo与rwx八进制模型]]"
status: todo
estimated_minutes: 35
tags:
  - linux
  - redirection
  - pipe
  - stdin-stdout-stderr
  - xargs
  - fd
---

# LNX-07：标准流重定向、匿名管道与进程衔接

> [!abstract] 本课定位
> - **核心目标**：一次讲透 `0 1 2` 三通道隔离、重定向从左到右的 `dup2` 求值顺序、64KB 内核匿名管道与 `EOF SIGPIPE` 语义、`tee` `xargs -0` `pipefail` 流水线工程习惯，并打通 Linux POSIX `fork exec waitpid` 的最小衔接心智。
> - **先修**：[[LNX-06_用户权限sudo与rwx八进制模型]]
> - **延伸阅读**：进程 API 深入看 [[OS-02_进程API正交设计fork_exec_wait_pipe]]；文本过滤统计看 [[LNX-08_文本三剑客grep_find_sed_awk实战]]；API 手册见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。
> - **上一课**：[[LNX-06_用户权限sudo与rwx八进制模型]] ｜ **下一课**：[[LNX-08_文本三剑客grep_find_sed_awk实战]]

---

## 一、核心心智模型：`0 1 2` 三通道与 64KB 匿名管道

Linux 为每个进程默认打开 3 个文件描述符（FD）：**`0` = `stdin`（标准输入）**、**`1` = `stdout`（正常输出）**、**`2` = `stderr`（错误诊断）**。把正常数据与报错物理分开，下游解析程序才不会被报错信息污染。

当你执行 `cmd1 | cmd2` 时，内核并不是等 `cmd1` 跑完存成临时文件再启动 `cmd2`，而是**同时启动两个进程**，在内核内存开辟一块默认 **64KB 环形缓冲区**（半双工单向字节流）并发流式传递：

```mermaid
flowchart TD
    P1["cmd1 (进程 1)"] -->|"FD 1 stdout write()"| BUF["内核 64KB 匿名管道缓冲区"]
    BUF -->|"FD 0 stdin read()"| P2["cmd2 (进程 2)"]
    P1 -.->|"FD 2 stderr 默认直通终端"| TTY["终端屏幕 (/dev/pts)"]
    P2 -->|"FD 1 stdout 与 FD 2 stderr"| TTY
```

### 管道运行的四条核心契约

1. **自动背压流控**：缓冲区写满时 `cmd1` 阻塞挂起，缓冲区读空时 `cmd2` 阻塞等待。
2. **默认只搬运 FD 1**：`|` 不传 `stderr`，避免报错混入数据流；想合并时用 `2>&1 |`（Bash 简写 `|&`）。
3. **何时会读到 EOF**：**所有写端副本全部关闭**且积存字节被读空后，读者 `read()` 才返回 `0`（EOF）。若父进程或其他子进程漏关继承的写端，读者就会永久死等！
4. **写端遇提前关闭（`SIGPIPE`）**：例如 `yes | head -n 5`，`head` 读满 5 行关掉读端退出后，`yes` 再写入会收到内核发来的 **`SIGPIPE`（13 号）**并被终止（退出码 `141 = 128 + 13`）。C++ 网络服务端写已断开的 TCP socket 时同理，通常需忽略 `SIGPIPE` 改为检查 `-1` + `EPIPE`。

---

## 二、重定向求值顺序与 `dup2` 本质

Shell 在 `execve` 启动目标程序**之前**，严格**从左到右**逐个调用 `dup2` 修改进程文件描述符表里的指针槽位：

```mermaid
flowchart TD
    subgraph OK["正确: cmd > out.log 2>&1"]
        R1["1. FD 1 指向 out.log"] --> R2["2. FD 2 复制 FD 1 当前指针 -> 也指向 out.log"]
    end
    subgraph BAD["错误: cmd 2>&1 > out.log"]
        W1["1. FD 2 复制 FD 1 当前指针 -> 仍指向终端 TTY"] --> W2["2. FD 1 改指 out.log (报错全漏在屏幕!)"]
    end
```

### 常用重定向符号一览

| 写法 | 含义 | 常见用途 |
| :--- | :--- | :--- |
| `< in.txt` | 重定向 FD 0 | 从文件喂输入 |
| `> out.log` | 覆盖写 FD 1（`O_TRUNC`） | 保存新结果 |
| `>> out.log` | 追加写 FD 1 | 持续写日志 |
| `2> err.log` | 仅重定向 FD 2 | 单独收报错 |
| `> out.log 2>&1` | 合并 FD 1 与 FD 2（简写 `&>`） | 全量落盘 |
| `> /dev/null 2>&1` | 丢弃全部输出（不改变退出码 `$?`） | 静音执行 |
| `>&2` | 把 FD 1 送入 FD 2 | 脚本打印报错 |

- **`/dev/null` 是什么**：内核提供的黑洞字符设备。写入的数据直接丢弃并报成功，读取立刻返回 EOF；注意它**不忽略命令失败的退出码 `$?`**。

---

## 三、管道工程粘合剂：`tee` `xargs -0` `pipefail` 与实用组合

### 1. 常用高频流水线组合（就地拆解）

```bash
# 经典日志 IP Top 3：cut 切第 1 列 -> sort 聚集相同行 -> uniq -c 相邻计数 -> sort -nr 数值降序 -> head 取前 3
cut -d' ' -f1 access.log | sort | uniq -c | sort -nr | head -n 3

# 命令组整体重定向：{ 后必须有空格，末条命令后必须有分号；Here-doc 结束标记加引号防止变量被提前展开
{ echo "INFO start"; echo "ERR fail" >&2; } > out.log 2> err.log

# T 型三通 tee：一份写文件，一份继续传下游（追加写用 tee -a）
make 2>&1 | tee build.log | grep -n 'error:'

# 进程替换 <(cmd)：不用建临时文件直接对比两段命令输出（底层用匿名管道映射为 /dev/fd/N）
diff -u <(ls dir1) <(ls dir2)

# 解决管道 stdio 全缓冲卡住不打印：命令接管道会从行缓冲变为 4KB/8KB 全缓冲
stdbuf -oL ./my_app | grep 'ERROR'     # -oL 强制 stdout 行缓冲（Python 用 python3 -u）
```

- **为何 `uniq` 前面必须先 `sort`**：`uniq` 是 **$O(1)$ 内存**的流式工具，只在内存里留“上一行”和当前行比较，不建全局哈希表，所以不排序就会漏合并隔行重复。

### 2. `xargs -0`：把 stdin 安全转成 `argv[]`

`rm`、`cp`、`chmod`、`stat` 等命令**只认命令行参数 `argv[]`，不读 `stdin`**，所以 `find . -name '*.log' | rm` 无效。同时文件名可能含空格或换行符，默认 `xargs` 按空格切分会把 `"my file.tmp"` 撕裂成两个假路径。

```bash
# 正确安全写法：-print0 与 -0 改用不可能出现在文件名里的 \0 字节作边界
# -r 在无输入时不启动子进程；-n 1 每次传 1 个参数（-P 8 可并发最多 8 个）
find . -maxdepth 1 -name '*.tmp' -print0 | xargs -0 -r rm -f
```

`xargs` 还能自动分批传参，避免文件过多撑爆内核 `ARG_MAX` 上限。

### 3. 容错开关：`set -euo pipefail` 与 `PIPESTATUS`

Bash 默认只取管道**最后一个命令**的退出码 `$?`。若上游 `mysqldump` 密码错崩了，下游 `gzip` 仍正常压完空流返回 `0`，会造出“假成功”的空备份！

```bash
set -euo pipefail                              # 任一环节失败则整条管道返回非零
mysqldump -u root mydb | gzip > db.sql.gz.tmp && mv db.sql.gz.tmp db.sql.gz

# 需要逐环节查退出码时，紧跟管道读取 Bash 数组 PIPESTATUS（后续任何命令都会覆盖它）
false | true
printf '%s\n' "${PIPESTATUS[*]}"               # 输出: 1 0
```

---

## 四、Linux POSIX 最小衔接：`fork` `exec` `waitpid`

*(本节仅适用于 Linux POSIX 环境，Windows 原生无 `fork`。)*

Shell 运行管道里的每个命令，底层都离不开这三步：
- **`fork()`**（`<unistd.h>`）：复制当前进程创建子进程。父进程拿到子进程 PID（`> 0`），子进程拿到 `0`，失败返回 `-1` 并置 `errno`。
- **`execl()` / `execve()`**（`<unistd.h>`）：用新程序**替换**当前进程映像，**不新建 PID**；成功**永不返回**，失败才返回 `-1`，此时子进程必须调用 `_exit(127)` 立即退出（避免重复刷新父进程 stdio 缓冲）。
- **`waitpid()`**（`<sys/wait.h>`）：等待并回收子进程防止变僵尸。被信号中断时会返回 `-1` 且 `errno == EINTR`（`<cerrno>`），必须循环重试；返回状态 `status` 是位打包整数，必须用宏解码。

```cpp
// Linux POSIX 专用：fork + execl + waitpid 最小安全骨架
#include <cerrno>       // errno 与 EINTR
#include <cstdio>       // std::perror std::fprintf stderr
#include <sys/types.h>  // pid_t
#include <sys/wait.h>   // waitpid WIFEXITED WEXITSTATUS WIFSIGNALED WTERMSIG
#include <unistd.h>     // fork execl _exit

int main() {
    const pid_t child = fork();                 // 父进程得子 PID，子进程得 0
    if (child == -1) { std::perror("fork"); return 1; }

    if (child == 0) {
        // 用 /bin/printf 替换子进程映像；参数表必须以空指针结尾
        execl("/bin/printf", "printf", "%s\n", "child image", static_cast<char*>(nullptr));
        std::perror("execl");                   // 只有 exec 失败才会走到这里
        _exit(127);                             // 直接内核退出，不刷新父进程缓冲
    }

    int status = 0;
    pid_t res;
    // 若等待期间被信号中断（EINTR），继续等待同一个子进程
    do {
        res = waitpid(child, &status, 0);
    } while (res == -1 && errno == EINTR);

    if (res == -1) { std::perror("waitpid"); return 1; }
    if (WIFEXITED(status)) return WEXITSTATUS(status);           // 正常退出时提取 0..255 退出码
    if (WIFSIGNALED(status)) {
        std::fprintf(stderr, "killed by signal %d\n", WTERMSIG(status));
    }
    return 1;
}
```

完整同族 API 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

---

## 五、最常栽的三个错（错对同框）

### 1. 用 `>` 原地覆写正在读取的源文件

```bash
# 错误：Shell 在启动 grep 之前就以 O_TRUNC 把 app.log 清成 0 字节！
grep -v "DEBUG" app.log > app.log

# 正确：先写临时文件，成功后再原子 mv 替换
grep -v "DEBUG" app.log > app.log.tmp && mv app.log.tmp app.log
```

### 2. `2>&1` 写在 `>` 前面，报错全漏回屏幕

```bash
# 错误：FD 2 先复制了终端屏幕，FD 1 之后才改指文件
make 2>&1 > build.log

# 正确：先定 stdout 去向，再让 stderr 跟随（Bash 也可写 make &> build.log）
make > build.log 2>&1
```

### 3. 备份管道漏开 `pipefail`

```bash
# 错误：mysqldump 挂掉时 gzip 仍返回 0，悄悄产出一个“成功”的空压缩包
mysqldump -u root mydb | gzip > db.sql.gz

# 正确：开启 pipefail 并配合临时文件落盘
set -euo pipefail
mysqldump -u root mydb | gzip > db.sql.gz.tmp && mv db.sql.gz.tmp db.sql.gz
```

---

## 六、记忆锚点速记卡

- **重定向顺序**：从左到右改指针，合并日志永远 `> file 2>&1`；原地改文件永远先写 `.tmp` 再 `mv`。
- **管道防坑三件套**：防空格撕裂用 `find -print0 | xargs -0`；防假成功开 `set -o pipefail`；实时输出卡顿加 `stdbuf -oL`。
- **端点与进程铁律**：所有写端全关读者才见 EOF；所有读端全关写者收 `SIGPIPE`；`exec` 失败调 `_exit(127)`；`waitpid` 处理 `EINTR` 并用宏解码 `status`。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [易混辨析] `cmd > out.log 2>&1` 和 `cmd 2>&1 > out.log` 的输出结果有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> Shell 从左到右按序执行 `dup2`。前者先让 FD 1 指向 `out.log`，再让 FD 2 复制 FD 1 当前指向，结果**正常输出与报错都进 `out.log`**；后者先让 FD 2 复制当时的终端屏幕，再把 FD 1 改指 `out.log`，结果**报错漏回屏幕**。

### 2. [基础必答] 为什么不能写 `sort a.txt > a.txt` 原地覆盖？`/dev/null` 是什么，它会吞掉命令失败码吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> Shell 在启动 `sort` 之前就以 `O_TRUNC` 截断打开 `a.txt`，导致源文件瞬间变成 0 字节；正确写法是先输出到临时文件再 `mv` 替换。`/dev/null` 是内核黑洞字符设备，丢弃写入的数据并返回 EOF 给读者，但**不会改变命令退出码 `$?`**。

### 3. [机制追问] Linux 匿名管道 `|` 的底层本质是什么？为什么会有 EOF 卡住和 `SIGPIPE`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 匿名管道是内核内存里的有界环形缓冲区（默认通常 64KB），提供单向半双工的并发流式通信，自带读写阻塞背压。读者只有在**所有写端副本关闭且读空积存字节**后才会见 EOF（漏关写端会死等）；所有读端关闭后再写入会收到 **`SIGPIPE`**（退出码 `141`），或忽略信号后得 `EPIPE`。

### 4. [工作高频] 为什么 `sort | uniq -c` 必须先 `sort`？为什么 `find | rm` 删不掉文件，要改用 `-print0 | xargs -0`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `uniq` 是 $O(1)$ 内存流式工具，只比较相邻两行，不先 `sort` 就会漏合并隔行重复。`rm` 只认命令行参数 `argv[]` 而不读 `stdin`，所以必须用 `xargs` 转换并分批防撑爆 `ARG_MAX`；加 `-print0` 和 `-0` 是为了用 `\0` 字节切分路径，防止带空格或换行的文件名被撕裂。

### 5. [基础必答] 管道末尾返回退出码 `0` 能否证明整条管道都成功？怎么查每一段的结果？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 默认不能，Bash 默认只取管道最后一条命令的退出码。生产脚本应在头部加 `set -o pipefail`，让任一环节失败都传出非零码；也可以紧跟管道读取数组 `${PIPESTATUS[*]}` 查看各阶段退出码（注意 `grep` 无匹配返回 `1` 属于契约而非崩溃）。

### 6. [机制追问] 为什么刚接上管道的 C 或 Python 程序半天看不到实时日志？怎么解决？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 标准库会通过 `isatty(1)` 检测输出目标。连终端默认行缓冲（遇 `\n` 刷新），接文件或管道后切为 4KB/8KB 全缓冲。可用 `stdbuf -oL cmd | grep ...`（针对标准 C 流程序）或 `python3 -u` 强制改为行缓冲或无缓冲。

### 7. [系统编程] Linux 下 `fork`、`exec`、`waitpid` 分别改变哪层状态？为什么 `exec` 失败要调 `_exit` 而不是 `exit`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `fork` 复制创建子进程（父得子 PID、子得 `0`）；`exec` 替换当前进程映像（不新建 PID、成功不返回）；`waitpid` 回收子进程状态防僵尸，需循环处理 `EINTR` 并用 `WIFEXITED` `WEXITSTATUS` `WTERMSIG` 解码。子进程 `exec` 失败应调 `_exit(127)` 直接内核退出，避免重复刷新从父进程继承来的 stdio 缓冲区导致双倍输出。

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

- **上一课**：[[LNX-06_用户权限sudo与rwx八进制模型]]
- **下一课**：[[LNX-08_文本三剑客grep_find_sed_awk实战]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: LNX-10
title: "SSH 密钥免密与网络排错工具"
aliases:
  - LNX-10
  - SSH免密登录
  - Linux网络排错
  - curl与ss实战
module: "01_Linux与工程工具链 / 01_最小够用Linux入门"
source_books:
  - "《只学够用的 Linux》第 10 章"
  - "《USTC Linux 101》第 11 章"
prerequisites:
  - "[[LNX-09_进程管理后台任务与systemd_tmux]]"
status: todo
estimated_minutes: 40
tags:
  - linux
  - ssh
  - networking
  - curl
  - ss
  - troubleshooting
---

# LNX-10：SSH 密钥免密、隧道转发与网络排错四层漏斗

> [!abstract] 本课定位
> - **核心目标**：一次讲透 Ed25519 SSH 非对称挑战-应答握手、`StrictModes` 权限铁律、`~/.ssh/config` 跳板机与端口转发，以及用“网络四层漏斗法”在 1 分钟内精准定位服务连不上、端口被拒还是防火墙丢包、接口慢在哪一阶段。
> - **先修**：[[LNX-09_进程管理后台任务与systemd_tmux]]
> - **延伸阅读**：TCP 握手挥手与状态看 [[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]]；DNS HTTP TLS 看 [[NET-11_DNS解析HTTP报文状态机与TLS握手]]；命令速查见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。
> - **上一课**：[[LNX-09_进程管理后台任务与systemd_tmux]] ｜ **下一课**：[[ENG-01_编译链接四阶段与nm_objdump符号透视]]

---

## 一、核心心智模型：SSH 免密不是“传私钥”

SSH 免密可以类比为**挂锁（公钥）与钥匙（私钥）**：公钥挂在远端服务器 `~/.ssh/authorized_keys` 上，私钥锁在你自己电脑里，**自始至终绝不离开本机、绝不在网络传输**。

```mermaid
sequenceDiagram
    participant C as "SSH Client (本地私钥 id_ed25519)"
    participant S as "SSH Server (远端公钥 authorized_keys)"
    C->>S: "1. 发起连接并声明本地公钥指纹"
    S->>S: "2. 核对 authorized_keys 是否登记该公钥"
    S->>C: "3. 下发随机挑战码 (Challenge)"
    C->>C: "4. 用本地私钥对 (会话ID + 挑战码) 签名"
    C->>S: "5. 只发回签名结果 (私钥绝不出本机)"
    S->>S: "6. 用公钥验签通过 -> 分配 PTY 启动远端 Shell"
```

- **算法首选 `Ed25519`**：比老旧 `RSA` 更短（公钥不到 100 字符）、签名更快、抗侧信道攻击。
- **`StrictModes` 权限铁律**：若远端 `~`、`~/.ssh` 或 `authorized_keys` 允许他人写入，其他用户就能偷塞他的公钥冒充你。因此 OpenSSH 强制要求：**`~` ≤ `755`、`~/.ssh` = `700`、私钥 `authorized_keys` `config` = `600`、公钥 `.pub` = `644`**。权限过宽会静默拒绝免密并退回输密码。

### 常用 SSH 密钥 配置与端口转发

```bash
# 生成 Ed25519 密钥：-t 指定算法 -C 公钥注释标签（方便服务器分辨是谁的钥匙）
ssh-keygen -t ed25519 -C "dev@laptop"

# 一条龙把公钥追加到远端 authorized_keys 并修好 700/600 权限
ssh-copy-id -i ~/.ssh/id_ed25519.pub deploy@10.0.0.10

# 免密失效时加 -vvv 看逐行认证调试日志；同时可查远端 sudo journalctl -u ssh -n 30
ssh -vvv deploy@10.0.0.10

# 服务器重装导致 known_hosts 指纹变更报错时，只删除该主机旧记录（严禁全局关校验）
ssh-keygen -R 10.0.0.10

# 本地端口转发 -L（本地开监听连远端内网 DB）：127.0.0.1 是以远端 prod-web 视角解析的
ssh -N -L 13306:127.0.0.1:3306 prod-web       # -N 不启动远端命令，仅保持加密隧道

# 远程端口转发 -R（远端开监听反向连回本地服务，用于调试回调）
ssh -N -R 8080:127.0.0.1:3000 prod-web
```

生产级 `~/.ssh/config` 模板（放好后执行 `chmod 600 ~/.ssh/config`）：

```sshconfig
Host prod-web
    # 目标服务器真实 IP 或域名
    HostName 10.0.0.10
    User deploy
    Port 2222
    # 明确指定私钥，避免多把钥匙逐个试错触发服务端连接上限
    IdentityFile ~/.ssh/id_ed25519
    # 每 60 秒发一次心跳，防止空闲连接被路由器防火墙断开
    ServerAliveInterval 60
    # 机器在内网时取消注释，经跳板机 bastion 自动中转直达
    # ProxyJump bastion
```

---

## 二、网络排错四层漏斗：一分钟精准定责

遇到“进程明明活着但连不上”，别急着重启或改代码。按**自底向上**顺序逐层排除，每层一条命令立刻证伪：

```mermaid
flowchart TD
    L1["1. 网络层 (网卡与路由): ip -br a / ip route get"] -->|"UP 且路由正确"| L2["2. 解析层 (域名变 IP): getent hosts / dig +short"]
    L2 -->|"IP 正确"| L3["3. 传输层 (监听与握手): 服务端 ss -tlnp / 客户端 nc -zv"]
    L3 -->|"监听 0.0.0.0 且 TCP 通"| L4["4. 应用层 (HTTP 与 TLS): curl -fsS -v / curl -w"]
```

### 第 1 层：网卡 IP 与出口路由

```bash
ip -br a                       # -br 简洁三列：网卡名 状态(UP/DOWN) IP 地址
ip route get 8.8.8.8           # 让内核模拟查表：输出 via(网关) dev(出口网卡) src(源 IP)
```

### 第 2 层：域名解析（为什么先用 `getent` 而不是 `dig`？）

```bash
getent hosts api.internal      # 遵循 /etc/nsswitch.conf（先查 /etc/hosts 再问 DNS），与 C++/Python 程序一致
dig +short api.internal        # 直接问 DNS 服务器，会跳过本地 /etc/hosts 静态映射
```

### 第 3 层：端口监听与防火墙（秒分 `refused` vs `timed out`）

```bash
# 服务端：-t TCP -u UDP -l 监听态 -n 纯数字不反解(快) -p 进程名与 PID(查他人服务需 sudo)
sudo ss -tlnp | grep 8080
ss -tan                        # 去掉 -l 加 -a 看全部 TCP 状态（如 ESTABLISHED TIME_WAIT CLOSE_WAIT）

# 客户端：-z 只握手不发数据 -v 打印细节 -w 3 最多等 3 秒
nc -zv -w 3 203.0.113.10 8080
```

- **秒回 `Connection refused`**：流量已穿透所有防火墙到达目标机器内核，对方回发了 TCP **`RST`**。99% 是服务没启动，或者只绑在了 **`127.0.0.1:8080`** 而非 `0.0.0.0:8080`。
- **干等 3 秒报 `timed out`**：SYN 包半路被防火墙（`sudo ufw status` `iptables`）或云安全组静默 **`DROP`** 了。
- **提醒**：很多云服务器默认拦截 ICMP，**`ping` 不通不代表 TCP 端口不通**。

### 第 4 层：HTTP 响应与分段耗时拆解

```bash
# 脚本健康检查标配：-f 遇 4xx/5xx 返回非零码，-sS 静音进度保留报错，双超时防永久挂起
curl -fsS --connect-timeout 3 --max-time 10 http://127.0.0.1:8080/health

# 定位接口慢在哪一阶段（各变量均为从开始算起的累计时间，相邻相减即该阶段耗时）
curl -fsS -o /dev/null \
  -w "CODE:%{http_code} DNS:%{time_namelookup}s TCP:%{time_connect}s TLS:%{time_appconnect}s TTFB:%{time_starttransfer}s TOTAL:%{time_total}s\n" \
  https://example.com/
```

- **高阶甩锅抓包**：怀疑是不是自己程序没收到包，在服务端跑 `sudo tcpdump -i any -nn -S port 8080`（`-nn` 不反解地址端口，`-S` 显示绝对序列号）。若客户端发请求时连一个 `[S]`（SYN）包都没闪出，就能实锤被上游防火墙拦了。
- **大量 `CLOSE_WAIT` 堆积**：对端发来 `FIN` 挥手后内核回了 `ACK`，但服务端业务代码迟迟没调用 `close(fd)` 释放句柄，几乎 100% 是代码泄漏 Bug，最终会触发 `Too many open files`。

---

## 三、现代网络工具 vs 老旧淘汰工具

| 排查目标 | 已淘汰老工具 | 现代推荐工具 | 核心优势 |
| :--- | :--- | :--- | :--- |
| 网卡 IP 与路由 | `ifconfig` `route` | `ip a` `ip route` | 对接 Netlink，支持策略路由与命名空间 |
| 监听与连接 | `netstat` | `ss` | 走内核 `tcp_diag` 二进制接口，十万连接秒出 |
| 域名解析 | `nslookup` | `getent` `dig` | `getent` 对齐应用路径，`dig` 查完整记录 |
| 探测端口 | `telnet` | `nc -zv -w` | 支持零数据扫描、超时与退出码判断 |
| 跨机传文件 | `scp` | `rsync -avzP` | 增量校验、压缩、断点续传、带进度条 |

*(注：`rsync -avzP ./src/ ./dst/` 中源目录末尾加 `/` 表示复制目录**内部内容**而非整个目录壳。)*

完整同族命令见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

---

## 四、最常栽的三个错（错对同框）

### 1. 给 `~/.ssh` 乱设 `777` 导致免密静默失效

```bash
# 错误：触发 OpenSSH StrictModes 拒绝公钥，每次登录退回输密码
chmod -R 777 ~/.ssh

# 正确：锁死目录 700 私钥与配置 600 公钥 644
chmod 700 ~/.ssh
chmod 600 ~/.ssh/id_ed25519 ~/.ssh/authorized_keys ~/.ssh/config
chmod 644 ~/.ssh/id_ed25519.pub
```

### 2. 健康检查脚本跑 `curl` 不加 `-f` 与超时

```bash
# 错误：服务端返回 500 Internal Server Error 时 curl 退出码依然是 0；网络假死时会永久卡住
curl http://api.internal/health

# 正确：加 -fsS 与连接/总超时限制
curl -fsS --connect-timeout 3 --max-time 10 http://api.internal/health
```

### 3. 服务只监听 `127.0.0.1` 导致外网或宿主机连不上

```bash
# 错误：只绑定回环网卡 lo，外部网卡进来的包会被内核丢弃
uvicorn main:app --host 127.0.0.1 --port 8000

# 正确：对外服务或容器内服务绑定通配地址 0.0.0.0（起完用 ss -tlnp 核对）
uvicorn main:app --host 0.0.0.0 --port 8000
```

---

## 五、记忆锚点速记卡

- **SSH 三数字**：`~/.ssh` = `700`，私钥 `authorized_keys` `config` = `600`，`.pub` = `644`。
- **排错四层漏斗**：`ip -br a` → `getent hosts` → `ss -tlnp` `nc -zv` → `curl -fsS -w`。
- **两句金口诀**：秒回 `refused` 是没监听或绑了 `127.0.0.1`，干等 `timed out` 是防火墙丢包；`CLOSE_WAIT` 堆积查自己代码漏 `close(fd)`。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] SSH 非对称密钥登录中，公钥和私钥分别放在哪台机器？为什么私钥永远不会泄露给服务器？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 私钥（`~/.ssh/id_ed25519`）只留在客户端本机，公钥（`.pub`）追加到远端服务器的 `~/.ssh/authorized_keys`。握手时采用挑战-应答机制：服务端下发随机挑战码，客户端用本地私钥签名后只发回签名结果，服务端用公钥验签。**私钥全程不出本机**。

### 2. [易混辨析] `ssh -L`（本地端口转发）和 `ssh -R`（远程端口转发）有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 看**谁开启监听端口**。`-L 本地端口:目标:目标端口 跳板机` 在本地开监听，把流量经 SSH 隧道送到远端内网（如本地连远端 DB）；`-R 远端端口:本地:本地端口 跳板机` 在远端开监听，把流量反向转回你本机服务（用于调试回调）。目标地址是以**隧道出口那台机器的视角**解析的。

### 3. [工作高频] 排查“服务器本机 `curl 127.0.0.1:8000` 正常，外网却连不上”的标准步骤是什么？如何区分 `refused` 与 `timed out`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 按四层漏斗逐层排查，核心一步是在外网机跑 `nc -zv -w 3 <公网IP> 8000`：若秒回 `Connection refused`，说明防火墙通畅，99% 是服务只绑定了 `127.0.0.1`（上服务器用 `ss -tlnp` 核实改为 `0.0.0.0`）；若干等超时 `timed out`，说明包在半路被云安全组或防火墙（`ufw` `iptables`）静默 `DROP`。

### 4. [易混辨析] `ss -tlnp` 的四个参数分别什么意思？为什么推荐用 `ss` 替代 `netstat`，用 `getent hosts` 先于 `dig`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `-t` 只看 TCP，`-l` 只看监听态，`-n` 纯数字不反解（快），`-p` 显示进程名与 PID（查他人需 `sudo`）。`netstat` 逐行扫 `/proc/net/tcp` 纯文本，十万连接卡死；`ss` 走内核 `tcp_diag` 二进制接口秒出。`getent hosts` 遵循 `nsswitch.conf`（先 `/etc/hosts` 再 DNS），与程序行为一致；`dig` 会跳过 `/etc/hosts`。

### 5. [机制追问] 已配好免密却仍要输密码怎么排查？遇到 `REMOTE HOST IDENTIFICATION HAS CHANGED` 怎么办？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 免密失效三步查：客户端 `ssh -vvv` 看是否递交正确私钥 → 核对远端权限（`~` ≤ `755`、`~/.ssh` `700`、`authorized_keys` `600`）→ 查远端 `sudo journalctl -u ssh -n 30`。主机指纹告警是防中间人攻击（MITM）机制，确认是合法重装系统后执行 `ssh-keygen -R <IP>` 清除单条旧记录，不要全局设 `StrictHostKeyChecking=no`。

### 6. [线上排查] 服务端 `ss -tan` 出现大量 `CLOSE_WAIT` 说明什么？用 `curl -w` 怎么判断接口慢在哪一阶段？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 大量 `CLOSE_WAIT` 几乎都是**服务端代码泄漏**：对端已发 `FIN` 挥手、内核回了 `ACK`，但业务代码未调用 `close(fd)` 释放套接字。`curl -w` 输出的 `time_namelookup`、`time_connect`、`time_appconnect`、`time_starttransfer` 是累计时间，相邻相减即可算出 DNS、TCP 建连、TLS 握手与后端处理（TTFB）各自耗时。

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

- **上一课**：[[LNX-09_进程管理后台任务与systemd_tmux]]
- **下一课**：[[ENG-01_编译链接四阶段与nm_objdump符号透视]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

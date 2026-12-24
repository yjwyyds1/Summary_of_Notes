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

# LNX-10：SSH 密钥免密与网络排错工具

> [!abstract] 🧭 本课定位
> 学完本课你将掌握 Ed25519 SSH 免密登录原理与 `~/.ssh/config` 别名管理，并能用“网络四层漏斗法”在 1 分钟内精准定位服务连不上、接口慢在哪一层。
> - **上一课**：[[LNX-09_进程管理后台任务与systemd_tmux]] ｜ **下一课**：本模块完结（建议进入 [[ENG-01_编译链接四阶段与nm_objdump符号透视|ENG-01 编译链接四阶段]]）
> - **跨学科联动**：[[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]] · [[NET-11_DNS解析HTTP报文状态机与TLS握手]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在服务端开发和日常运维中，有两个最浪费时间的日常痛点：

1. **登录既繁琐又不安全**：每次 `ssh` 或自动化部署脚本都要手动敲密码，密码太短怕被暴力破解，太长又记不住。
2. **服务“看着正常却连不上”**：后端进程明明跑起来了，本地测也好好的，但同事或用户访问就是卡死或报错，新手只能盲目重启服务或瞎改代码。

解决这两个痛点只需要建立两套清晰直觉：

- **SSH 免密（挂锁与钥匙）**：公钥就像一把**公开的挂锁**，挂在服务器 `~/.ssh/authorized_keys` 上；私钥就像**唯一匹配的钥匙**，锁在你自己电脑里。登录时服务器发一道随机考题，你的本机用私钥在本地算出签名答卷发过去——**私钥自始至终绝不离开你的电脑**。
- **网络排错四层漏斗**：不要一上来就怀疑业务代码。顺着“**网卡/路由 $\rightarrow$ 域名解析 $\rightarrow$ 端口监听与 TCP 握手 $\rightarrow$ HTTP/TLS 响应**”从下往上逐层排查，每一层只需一条命令就能立刻证伪。

> [!summary] ⚡ 核心结论
> 1. **SSH 权限铁律**：`~/.ssh` 目录必须 **`700`**，私钥与 `authorized_keys` 必须 **`600`**；权限一旦过宽，OpenSSH `StrictModes` 会静默拒绝免密并退回密码登录。
> 2. **别名与跳板机提效**：配置 `~/.ssh/config` 后，直接敲 `ssh prod-web` 即可自动带出 IP、端口、私钥和 `ProxyJump` 跳板机。
> 3. **四层漏斗秒定责**：`ip -br a`（网卡/IP）$\rightarrow$ `getent hosts`（解析）$\rightarrow$ `ss -tlnp` / `nc -zv`（监听与防火墙）$\rightarrow$ `curl -v`（HTTP 耗时与响应）。
> 4. **区分 `refused` 与 `timed out`**：秒回 `Connection refused` 说明包到了服务器但端口没开（收到内核 RST）；干等超时的 `timed out` 则是半路被防火墙或安全组静默丢包（DROP）。

---

## 二、核心原理分步讲透

### 2.1 SSH 公私钥免密握手是怎么完成的？

很多人误以为“免密登录就是把私钥发给服务器核对”，这是**完全错误**的。如果私钥在网上传输或存在服务器上，服务器一旦被黑，你用同一把钥匙登录的其他几十台机器也会跟着沦陷。

真实发生的是一场**基于非对称加密的“挑战-应答（Challenge-Response）”认证**：

```mermaid
sequenceDiagram
    participant C as "SSH Client (本地持有私钥 id_ed25519)"
    participant S as "SSH Server (远端存有公钥 authorized_keys)"
    C->>S: "1. 发起连接 + 声明本地有哪些公钥指纹"
    S->>S: "2. 翻看 authorized_keys 是否挂着这把公钥"
    S->>C: "3. 生成一段随机挑战码 (Challenge) 下发"
    C->>C: "4. 用本地私钥对 (会话ID + 挑战码) 做数字签名"
    C->>S: "5. 只把签名结果发回服务器 (私钥绝不出本机)"
    S->>S: "6. 用公钥验证签名是否合法"
    S->>C: "7. 验签通过 -> 分配 PTY 启动远端 Shell"
```

- **为什么算法优先选 `Ed25519`？** 相比老旧的 `RSA 2048/4096`，`Ed25519` 基于椭圆曲线密码学，密钥文件极短（公钥只有一行不到 100 字符）、加解密签名极快且抗侧信道攻击，已成为现代 Linux 发行版的默认首选。
- **为什么权限不对就静默失效？** 如果你的服务器家目录 `~` 或 `~/.ssh/authorized_keys` 允许同组或其他用户写入（比如误设成 `777`），意味着机器上的其他账号可以偷偷把他的公钥追加进你的 `authorized_keys` 里假冒你登录。因此 OpenSSH 默认开启 `StrictModes yes`，发现权限不安全就直接跳过公钥认证，让你输密码。

### 2.2 网络排错四层漏斗模型：一条命令排除一层嫌疑

当客户端连不上服务时，数据包要依次闯过四道关卡。排错的黄金法则是**按自底向上的顺序逐层验证，在哪一层卡住就只修哪一层**：

```mermaid
flowchart TB
    L3["1. 网络层 (网卡与路由): ip -br a / ip route get"] -->|"网卡 UP 且路由可达"| DNS["2. 解析层 (域名变IP): getent hosts / dig +short"]
    DNS -->|"解析出的 IP 正确"| L4["3. 传输层 (监听与握手): 服务端 ss -tlnp / 客户端 nc -zv"]
    L4 -->|"监听在 0.0.0.0 且 TCP 通"| L7["4. 应用层 (HTTP与TLS): curl -fsS -v / curl -w"]
```

1. **第一层（网卡与路由）**：先确认本机网卡有没有拿到合法 IP、状态是不是 `UP`、访问目标 IP 的流量从哪张网卡的哪个网关出去。
2. **第二层（域名解析）**：为什么推荐先用 **`getent hosts <域名>`** 而不是直接用 `dig`？因为 `dig` 直接询问 DNS 服务器，会**跳过 `/etc/hosts` 本地静态映射**；而 `getent` 严格遵循 glibc 的 `/etc/nsswitch.conf` 查询顺序，结果与你的 C++/Python/Go 程序 100% 一致。
3. **第三层（端口监听与防火墙）**：
   - 在**服务端**用 `ss -tlnp` 看程序到底绑定在 **`127.0.0.1:8080`** 还是 **`0.0.0.0:8080`**。`127.0.0.1` 是本机虚拟回环网卡 `lo`，外部网卡来的任何数据包都会被内核直接丢弃；对外提供服务必须监听通配地址 `0.0.0.0`（或 `[::]`）。
   - 在**客户端**用 `nc -zv -w 3 <IP> <端口>` 测 TCP 三次握手：若瞬间报 **`Connection refused`**，说明流量已穿过所有防火墙到达目标内核，对方回发了 TCP `RST`（仅是服务没启动或只绑了 `127.0.0.1`）；若死等 3 秒报 **`timed out`**，说明 `SYN` 包在路上被宿主机防火墙（`ufw`/`iptables`）或云控制台安全组静默 `DROP` 了。
4. **第四层（应用层响应与延迟拆解）**：TCP 通了但接口报错或奇慢，用 `curl -v` 看完整的请求头/响应头与 TLS 证书链，用 `curl -w` 切分 DNS、TCP 建连、首字节（TTFB）各阶段毫秒数。

### 2.3 现代网络排错与文件同步工具对照表

| 排查/操作目标 | 老旧已淘汰工具 | 现代推荐工具 | 核心原理与优势 |
| :--- | :--- | :--- | :--- |
| 查网卡 IP 与路由 | `ifconfig` / `route` | **`ip a`** / **`ip route`** | 属于 `iproute2` 套件，直接对接内核 Netlink，支持策略路由与网络命名空间 |
| 查监听端口与连接 | `netstat -tulpn` | **`ss -tulpn`** | `netstat` 逐行解析纯文本 `/proc/net/tcp`，十万连接卡死；`ss` 走内核 `tcp_diag` 二进制接口秒出 |
| 查域名解析 | `nslookup` | **`getent`** / **`dig`** | `getent` 对齐应用真实解析路径；`dig` 专查完整 DNS 记录链 |
| 测端口连通性 | `telnet` | **`nc` (netcat)** | 支持 `-z` 零数据扫描、`-w` 超时控制与脚本退出码判断 |
| 跨机文件传输 | `scp` | **`rsync -avzP`** | 支持增量块校验、压缩传输、断点续传与进度条 |

> [!note]- 🔎 进阶拓展：`CLOSE_WAIT` 排查、SSH 本地隧道、tcpdump 抓包定责
> - **看到大量 `CLOSE_WAIT` 连接堆积**：在 `ss -tan` 里看到成百上千条 `CLOSE_WAIT`，几乎 100% 是**服务端业务代码 Bug**——对端发来 `FIN` 挥手后，内核回复了 `ACK` 并进入 `CLOSE_WAIT`，但你自己的程序迟迟没有调用 `close(fd)` 释放套接字，最终会耗尽文件描述符上限（`Too many open files`）。
> - **SSH 本地端口转发（安全连内网数据库）**：线上 MySQL 只监听在远端内网 `127.0.0.1:3306`、防火墙严禁外网直连时，在本地跑 `ssh -N -L 13306:127.0.0.1:3306 prod-web`，即可通过加密隧道把本机的 `13306` 映射过去，本地数据库客户端直连 `127.0.0.1:13306` 即可。
> - **`tcpdump` 终极甩锅抓包**：怀疑是不是自己程序没收到请求，在服务端执行 `sudo tcpdump -i any -nn -S port 8080`。如果客户端发请求时抓包窗口连一个 `[S]`（SYN）包都没闪出来，就可以拿着空窗口截图 100% 证明是上游防火墙或云安全组拦截。

---

## 本章用到的命令参数与接口速查

### 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` | `coreutils` / Bash | 递归建隔离目录并切入 | 实验密钥放在 `~/cs-lab/lnx-10`，勿污染真实 `~/.ssh` |
| `ssh-keygen -t ed25519 -C "..." -N "" -f ./key` | OpenSSH `ssh-keygen` | 生成密钥对：`-t ed25519` 椭圆曲线算法；`-C` 公钥注释；`-N ""` 私钥空口令（测试用）；`-f` 输出文件前缀（自动产私钥与 `.pub` 公钥） | 生产个人电脑私钥建议设口令并配合 `ssh-agent` |
| `stat -c "%n -> mode:%a"` | GNU coreutils `stat` | 核对文件八进制权限数字 | 私钥/配置/`authorized_keys` 必须 **`600`**、`~/.ssh` 必须 **`700`**、公钥 **`644`** |
| `chmod 700/600/644` | GNU coreutils `chmod` | 锁死 SSH 目录与密钥权限 | 权限过宽会触发 OpenSSH `StrictModes` **静默拒绝免密** |
| `ssh-copy-id -i ~/.ssh/id_ed25519.pub user@srv` | OpenSSH | 自动把指定公钥追加到远端 `~/.ssh/authorized_keys` 并修好权限 | 需先能用密码登录一次（或由运维预置公钥） |
| `ssh -vvv user@srv` | OpenSSH `ssh` | 开启最高级别（3 个 `v`）调试输出，逐行打印密钥协商与被拒原因 | 免密失效排查第 1 步必加 `-vvv` |
| `ssh -N -L 13306:127.0.0.1:3306 host` | OpenSSH 本地转发 | `-N` 不开远端 Shell 仅建隧道；`-L 本地端口:远端目标IP:远端端口` 将内网服务加密映射到本地端口 | 安全连线网内 `127.0.0.1:3306` 数据库的神器 |
| `ip -br a` / `ip route get 8.8.8.8` | `iproute2` `ip` | `-br` 极简表格；`a`（`addr`）查网卡状态（`UP`）与 IP；`route get` 模拟内核路由查询（看出口网卡 `dev`、网关 `via` 与源 IP `src`） | 替代老式 `ifconfig`/`route` |
| `getent hosts localhost` / `dig +short` | glibc / `bind-utils` | `getent hosts` 按 `/etc/nsswitch.conf` 顺序解析（先 `/etc/hosts` 再 DNS），与应用程序 100% 一致 | `dig` **跳过 `/etc/hosts`**，只直询 DNS |
| `python3 -m http.server 18080 --bind 127.0.0.1` | Python 标准库模块 | 临时拉起静态 HTTP 服务；`--bind` 指定监听 IP（`127.0.0.1` 仅本机可达，`0.0.0.0` 全网卡可达） | 后面配 `>/dev/null 2>&1 &` 静默丢后台；测试完记得 `pkill` |
| `ss -tlnp` / `ss -tulpn` / `ss -tan` | `iproute2` `ss` | 查套接字：`-t` TCP、`-u` UDP、`-l` 监听态、`-n` 纯数字不反解、`-p` 显示进程 PID、`-a` 所有状态 | 走内核 Netlink 秒出，替代慢吞吞的 `netstat`；看他人进程加 `sudo` |
| `nc -zv -w 2 <IP> <PORT>` | `netcat` (`nc`) | TCP 连通性探测：`-z` 零 I/O 仅做握手、`-v` 打印结果、`-w 2` 设 2 秒超时 | 秒回 **`Connection refused`**=端口没开/绑了 `127.0.0.1`；干等 **`timed out`**=防火墙/安全组 DROP |
| `curl -fsS -o /dev/null -w "..." URL` | `curl` | `-f` HTTP 4xx/5xx 返回非零错误码；`-sS` 隐进度条但保留错误；`-o /dev/null` 丢正文；`-w` 输出状态码与各阶段累计耗时（`time_namelookup`/`time_connect`/`time_appconnect`/`time_starttransfer`/`time_total`） | CI/健康检查必加 `-f` 与 `--connect-timeout 3 --max-time 10`；`curl -w` 时间是**累计值**，算各阶段须相邻相减 |
| `\|\| true` | Shell 逻辑或 | 当测试探测命令（如 `nc` 测未开端口）预期失败时，保证整条命令退出码仍为 `0` | 仅用于教学演示或刻意忽略错误处 |
| `pkill -f "http.server 18080"` | `procps` `pkill` | 按完整命令行匹配并发送 `SIGTERM` 终止刚才的临时 HTTP 服务 | 关键词写具体些，避免误杀其他 Python 进程 |
| `rsync -avzP src dst` | `rsync` | `-a` 归档保留属性、`-v` 详细、`-z` 压缩传输、`-P` 断点续传+进度条 | 大文件跨机同步首选，全面优于 `scp` |
| `sudo tcpdump -i any -nn -S port 8080` | `tcpdump` | `-i any` 全网卡抓包、`-nn` 不解析域名端口、`-S` 绝对 TCP 序列号、`port 8080` 过滤条件 | 甩锅定责终极武器：没见到 `[S]`（SYN）包即上游拦截 |
| `sudo journalctl -u ssh -n 30` / `sudo ufw status` | `systemd` / `ufw` | 查 SSH 服务最近 30 行认证日志 / 查 Ubuntu 防火墙放行规则 | 排查免密失败与端口超时必看 |

> 更多同族接口与参数详解见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

下面将实践拆成 **2 个独立小实验**，每一步只执行一条核心命令，并逐一解释参数和输出字段。

### 实验 1：生成 Ed25519 密钥并验证 SSH 安全权限与配置模板

#### 步骤 1：创建独立实验目录并进入

这一步在 `~/cs-lab` 下建好本课目录，所有测试文件只放在这里，绝不污染真实的 `~/.ssh`。

```bash
mkdir -p ~/cs-lab/lnx-10 && cd ~/cs-lab/lnx-10
```

- `mkdir -p`：若父目录不存在一并创建，目录已存在时不报错。

#### 步骤 2：生成一对测试用 Ed25519 密钥

这一步使用现代推荐算法生成公钥与私钥文件。

```bash
ssh-keygen -t ed25519 -C "lab-test@local" -N "" -f ./test_ed25519
```

- `-t ed25519`：指定加密算法为 `Ed25519`（比传统 RSA 更短更快更安全）。
- `-C "lab-test@local"`：写在公钥末尾的注释标签，方便日后在服务器 `authorized_keys` 里分辨是谁的钥匙。
- `-N ""`：指定私钥保护密码（Passphrase）为空（测试用；生产环境个人电脑建议设置口令并配合 `ssh-agent` 缓存）。
- `-f ./test_ed25519`：输出文件前缀，会自动生成私钥 `./test_ed25519` 和公钥 `./test_ed25519.pub`。

**预期输出**：

```text
Generating public/private ed25519 key pair.
Your identification has been saved in ./test_ed25519
Your public key has been saved in ./test_ed25519.pub
```

#### 步骤 3：用 `stat` 检查生成的私钥与公钥权限

这一步验证 `ssh-keygen` 默认赋予的八进制权限位，确认符合 OpenSSH `StrictModes` 要求。

```bash
stat -c "%n -> mode:%a" ./test_ed25519 ./test_ed25519.pub
```

- `stat -c`：按自定义格式输出文件元数据。
- `%n`：文件名；`%a`：三位八进制权限数字（如 `600`、`644`）。

**预期输出与字段解读**：

```text
./test_ed25519 -> mode:600
./test_ed25519.pub -> mode:644
```

- 私钥必须是 **`600`**（仅自己可读写）；公钥是公开挂锁，默认 **`644`**（自己可读写，他人只读）。
- 顺带记住真实上云一条龙命令：`ssh-copy-id -i ~/.ssh/id_ed25519.pub user@server`（它会自动帮你把公钥追加进远端 `~/.ssh/authorized_keys` 并修好 `700/600` 权限）。

#### 步骤 4：准备一份生产级 `~/.ssh/config` 别名配置模板

这一步写出可供参考的别名配置 `ssh_config.example`，日后只需放进 `~/.ssh/config` 并执行 `chmod 600 ~/.ssh/config` 即可生效。

```bash
cat <<'EOF' > ssh_config.example
Host prod-web
    HostName 10.0.0.10
    User deploy
    Port 2222
    IdentityFile ~/.ssh/id_ed25519
    ServerAliveInterval 60
    # 若机器在内网、必须经跳板机 bastion 中转，取消下一行注释：
    # ProxyJump bastion
EOF
```

- `Host prod-web`：你在终端敲的简短别名（敲 `ssh prod-web` 即可）。
- `IdentityFile`：指定这台机器专用哪把私钥，避免多密钥逐个试错触发服务端连接次数上限。
- `ServerAliveInterval 60`：每 60 秒发一次心跳包，防止长时间不敲命令被路由器/防火墙掐断 SSH 连接。
- `ProxyJump bastion`：直接通过跳板机中转直达内网机器，无需先登录跳板机再二次 `ssh`。

---

### 实验 2：四层漏斗逐层体检（零副作用本地 HTTP 服务实测）

#### 步骤 1：【第 1 层】用 `ip -br a` 查看精简网卡与 IP

这一步替代冗长的老式 `ifconfig`，一屏看清所有网卡的开关状态与 IPv4/IPv6 地址。

```bash
ip -br a
```

- `-br`（`--brief`）：极简表格摘要模式，只打印核心三列。
- `a`（`addr`）：查看网络接口地址信息。

**预期输出与字段解读**：

```text
lo               UNKNOWN        127.0.0.1/8 ::1/128
eth0             UP             172.24.112.15/20 fe80::215:5dff:fe12:3456/64
```

- 第 1 列是网卡名（`lo` 是本地回环，`eth0` 是物理/虚拟网卡）；第 2 列 `UP` 表示物理链路正常激活；第 3 列是绑定的 IP 与子网掩码。

#### 步骤 2：【第 1 层】用 `ip route get` 确认出口路由

这一步询问内核：“如果我要发包给 `8.8.8.8`，你会走哪张网卡、哪个网关、用哪个源 IP？”

```bash
ip route get 8.8.8.8
```

- `route get <目标IP>`：直接模拟一次内核路由查表，比肉眼翻完整路由表更精准。

**预期输出与字段解读**：

```text
8.8.8.8 via 172.24.112.1 dev eth0 src 172.24.112.15 uid 1000
```

- `via 172.24.112.1` 是下一跳默认网关；`dev eth0` 是出口网卡；`src 172.24.112.15` 是本机发包使用的源地址。

#### 步骤 3：【第 2 层】用 `getent hosts` 验证应用程序视角的域名解析

这一步检查 `localhost` 在系统解析链路中的真实映射结果。

```bash
getent hosts localhost
```

- `getent`（Get Entries）：按 `/etc/nsswitch.conf` 顺序查询系统数据库（默认先查 `/etc/hosts` 再问 DNS），完全还原程序调用 `getaddrinfo()` 的真实结果。

**预期输出**：

```text
127.0.0.1       localhost
```

#### 步骤 4：【第 3 层】启动临时测试服务并用 `ss` 透视监听地址

这一步先用 Python 在本机回环地址 `127.0.0.1:18080` 拉起一个临时静态 HTTP 服务，方便后续实测。

```bash
python3 -m http.server 18080 --bind 127.0.0.1 >/dev/null 2>&1 &
```

接着用 `ss` 查看系统里所有正在监听 `18080` 的 TCP 端口：

```bash
ss -tlnp | grep 18080
```

- `-t`：只看 TCP 套接字（`-u` 看 UDP）。
- `-l`（listening）：只看处于监听状态的端口（不加则显示所有已建立连接）。
- `-n`（numeric）：纯数字显示端口号和 IP（不反解 `18080` 或域名，速度极快）。
- `-p`（processes）：顺带打印占用该端口的进程名与 PID（查其他用户的服务需加 `sudo`）。

**预期输出与字段解读**：

```text
LISTEN 0      5          127.0.0.1:18080      0.0.0.0:*    users:(("python3",pid=15120,fd=3))
```

- `Recv-Q=0`、`Send-Q=5`（监听态下 `Send-Q` 表示全连接队列 `backlog` 上限）。
- **`127.0.0.1:18080`**：关键排查点！这里显示 `127.0.0.1` 意味着**外网绝对连不上**；如果想让别人访问，必须看到 `0.0.0.0:18080` 或 `*:18080`。

#### 步骤 5：【第 3 层】用 `nc -zv` 对比“端口可达”与“Connection refused”

先探测已经启动的 `18080` 端口：

```bash
nc -zv -w 2 127.0.0.1 18080
```

再故意探测一个没人监听的 `18081` 端口，对比报错信息：

```bash
nc -zv -w 2 127.0.0.1 18081 || true
```

- `-z`：Zero-I/O 模式，只做 TCP 三次握手探测，握手成功就断开，不发业务数据。
- `-v`：打印详细连接结果（Verbose）。
- `-w 2`：设置 2 秒连接超时，防止被防火墙静默丢包时一直卡住。

**预期输出**：

```text
Connection to 127.0.0.1 18080 port [tcp/*] succeeded!
nc: connect to 127.0.0.1 port 18081 (tcp) failed: Connection refused
```

- 看到 `Connection refused` 且瞬间返回，立刻就能排除“防火墙拦截”——包确实到了目标机器，只是该端口没有进程在监听。

#### 步骤 6：【第 4 层】用 `curl -w` 拆解 HTTP 请求各阶段耗时，并清理实验进程

这一步请求刚才的本地服务，用格式化模板打印 DNS、TCP、首字节（TTFB）与总耗时。

```bash
curl -fsS -o /dev/null -w "CODE:%{http_code} | DNS:%{time_namelookup}s | TCP:%{time_connect}s | TTFB:%{time_starttransfer}s | TOTAL:%{time_total}s\n" http://127.0.0.1:18080/
```

- `-f`（`--fail`）：遇到 HTTP 4xx/5xx 错误时让 `curl` 返回非零退出码（自动化脚本必加！）。
- `-sS`：`-s` 隐藏进度条保持安静，`-S` 保证网络或 HTTP 出错时依然把错误信息打出来。
- `-o /dev/null`：丢弃网页正文，只关注状态码与耗时指标。
- `-w`（`--write-out`）：按内置变量打印累积耗时（注意它们都是**从请求开始算起的累计时间**：`TCP耗时 = time_connect - time_namelookup`，`后端处理耗时 = time_starttransfer - time_connect`）。

**预期输出**：

```text
CODE:200 | DNS:0.000112s | TCP:0.000421s | TTFB:0.001835s | TOTAL:0.002104s
```

最后清理掉刚才后台跑的测试 HTTP 服务器：

```bash
pkill -f "http.server 18080"
```

- **改一行小实验**：把步骤 4 的 `--bind 127.0.0.1` 改成 `--bind 0.0.0.0` 重新跑一遍 `ss -tlnp | grep 18080`，亲眼观察本地地址从 `127.0.0.1:18080` 变成 `0.0.0.0:18080`，记住最后同样执行 `pkill -f "http.server 18080"` 清理。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：权限乱改 `chmod 777 ~/.ssh`，导致免密登录静默失败

```diff
- # ❌ 错误：图省事直接 777，触发 OpenSSH StrictModes 静默拒绝公钥
- chmod -R 777 ~/.ssh
- ssh user@server
+ # ✅ 正确：严格锁死三处权限（家目录 <= 755），排错加 -vvv 看逐行握手日志
+ chmod 700 ~/.ssh
+ chmod 600 ~/.ssh/id_ed25519 ~/.ssh/authorized_keys ~/.ssh/config
+ chmod 644 ~/.ssh/id_ed25519.pub
+ ssh -vvv user@server
```

- **原因解析**：OpenSSH 出于安全考虑，若发现 `~`、`~/.ssh` 或 `authorized_keys` 对其他用户可写，会直接跳过免密流程退回输密码界面，加 `-vvv` 或查服务端 `/var/log/auth.log` 可秒看具体报错行。

### 4.2 踩坑 2：脚本健康检查跑 `curl` 不加 `-f` 与超时限制

```diff
- # ❌ 错误：服务端吐出 500 Internal Server Error 时，curl 退出码依然是 0；网络假死时会永久挂起
- curl http://api.internal/health
+ # ✅ 正确：-f 让 4xx/5xx 返回错误码 22；加上连接超时与总超时兜底
+ curl -fsS --connect-timeout 3 --max-time 10 http://api.internal/health
```

- **原因解析**：默认 `curl` 只关心“有没有拿到 HTTP 响应”，哪怕服务端返回 502/500 它也认为成功；CI/CD 与探活脚本必须加 `-fsS` 与 `--max-time`。

### 4.3 踩坑 3：服务启动默认绑在 `127.0.0.1`，容器或外网怎么都连不上

```diff
- # ❌ 错误：仅绑定本地回环网卡 lo，宿主机或外部请求全部被内核拒收
- uvicorn main:app --host 127.0.0.1 --port 8000
+ # ✅ 正确：对外服务或 Docker 容器内服务必须绑定通配地址 0.0.0.0
+ uvicorn main:app --host 0.0.0.0 --port 8000
```

- **原因解析**：很多开发框架（Flask、Vite、Uvicorn）出于本地调试安全默认只监听 `127.0.0.1`，放到服务器或 Docker 容器里暴露端口前，务必用 `ss -tlnp` 核对监听地址是否为 `0.0.0.0` 或 `*`。

---

## 五、自测与面试追问

1. **故障定位**：服务器本机 `curl http://127.0.0.1:8000` 返回 200 OK，但外部电脑访问 `http://<公网IP>:8000` 连不上，如何用一条命令两秒定责？
2. **SSH 排错**：已经把公钥写进远端 `~/.ssh/authorized_keys`，为什么每次 `ssh` 还是要输密码？你的排查顺序是什么？
3. **面试高频**：为什么高并发排查推荐用 `ss` 替代 `netstat`？用 `curl -w` 时怎么判断一个接口慢在 DNS、网络建连还是后端业务？
---

> [!tip]- 💡 点击查看解析
> 1. 在外部电脑运行 `nc -zv -w 3 <公网IP> 8000`：
>      - 若**瞬间报 `Connection refused`**：防火墙和安全组是通的，99% 是服务端只绑定在 `127.0.0.1:8000`，上服务器敲 `ss -tlnp | grep 8000` 核实后改为监听 `0.0.0.0:8000`。
>      - 若**卡住 3 秒报 `timed out`**：SYN 包在半路被丢弃，99% 是云控制台安全组或服务器防火墙（`sudo ufw status` / `iptables`）没放行 8000 端口。
> 2. **第 1 步（客户端侧）**：跑 `ssh -vvv user@host`，确认客户端有没有找到并递交正确的私钥（还是密钥路径不对/需要 `-i`）。
>    - **第 2 步（服务端权限）**：检查远端三层权限是否满足：`~` 不对他人可写（`<= 755`）、`~/.ssh` 为 `700`、`authorized_keys` 为 `600`，且文件属主必须是目标用户本人。
>    - **第 3 步（服务端日志）**：查看 `sudo journalctl -u ssh -n 30` 或 `/var/log/auth.log`，日志会明确写出拒绝原因（如 `Authentication refused: bad ownership or modes`）。
> 3. **`ss` vs `netstat`**：`netstat` 需要读取并逐行解析 `/proc/net/tcp` 纯文本文件，在 10 万级连接场景下遍历极慢且吃 CPU；`ss` 直接通过内核 Netlink 接口（`tcp_diag`）在内核态过滤并读取二进制套接字结构，毫秒级返回。
>    - **`curl -w` 分段算差值**：依次观察 `time_namelookup`（DNS 完成时间）、`time_connect`（TCP 握手完成时间）、`time_appconnect`（TLS 握手完成时间）和 `time_starttransfer`（收到首字节时间 TTFB）。相邻两项相减，就能精准看出耗时卡在解析、跨国握手还是后端业务查询。

---

## 六、本课通关打卡

- [ ] 我已用 `ssh-keygen -t ed25519` 生成过密钥并理解私钥 `600`、公钥 `644`、`~/.ssh` `700` 的安全权限铁律。
- [ ] 我已在 `~/cs-lab/lnx-10` 分步跑通实验 2，看懂了 `ip -br a`、`getent hosts`、`ss -tlnp` 与 `curl -w` 耗时字段。
- [ ] 我能用网络排错四层漏斗法，通过 `nc -zv` 秒分 `Connection refused`（监听问题）与 `Connection timed out`（防火墙问题）。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LNX-09_进程管理后台任务与systemd_tmux]]
- **下一课**：[[ENG-01_编译链接四阶段与nm_objdump符号透视]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: LNX-05
title: "软件包管理 apt/dpkg 与镜像源"
aliases:
  - LNX-05
  - apt包管理
  - dpkg原理
  - Ubuntu换源
module: "01_Linux与工程工具链 / 01_最小够用Linux入门"
source_books:
  - "《只学够用的 Linux》第 5 章"
  - "《USTC Linux 101》第 6 章"
prerequisites:
  - "[[LNX-04_文本查看与Nano_Vim编辑器生存]]"
status: todo
estimated_minutes: 35
tags:
  - linux
  - apt
  - dpkg
  - ubuntu
  - package-manager
---

# LNX-05：软件包管理 apt/dpkg 与镜像源

> [!abstract] 🧭 本课定位
> 学完本课，你将理解 `apt` 与 `dpkg` 的上下层分工，看懂 `.deb` 包内部结构与三级 GPG 信任链，并掌握国内换源、本地 `.deb` 一键补依赖与 `-dev` 头文件排查。
> - **上一课**：[[LNX-04_文本查看与Nano_Vim编辑器生存]] ｜ **下一课**：[[LNX-06_用户权限sudo与rwx八进制模型]]
> - **跨学科联动**：[[LNX-02_文件系统目录树与路径导航]] · [[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 没有包管理器时的“软件地狱”

早期 Linux 装软件往往要自己下载源码压缩包，手动执行编译并往 `/usr/local/bin` 和 `/usr/lib` 里拷贝文件。

这种“手工散装”方式很快会引发三大灾难：
- **依赖套娃**：你想装软件 A，报错缺动态库 B；找来 B 的源码去编，又报错缺 C 和 D，一层层卡死。
- **卸载留残渣**：手动拷贝的二进制文件、配置文件和 `.so` 库散落在十几个目录里，想卸载时根本记不清该删哪些。
- **安全补丁无从下手**：一旦底层压缩库或 SSL 库爆出高危漏洞，你无法一键升级所有依赖它的软件。

### 1.2 两层解耦的破局思路：`apt` 算账 + `dpkg` 搬砖

Debian 和 Ubuntu 没有把所有功能揉成一个黑盒，而是把包管理优雅地拆成上下两层：
- **`dpkg`（底层搬运工）**：不连网、不管依赖，只专心做两件事——把单个 `.deb` 文件解压写入系统目录，并在 `/var/lib/dpkg/` 账本里记下每个文件的归属。
- **`apt`（高层调度大脑）**：连网下载软件仓库清单、用依赖求解器算出“先装谁后装谁”的顺序、验签下载全部 `.deb`，最后批量交给 `dpkg` 执行。

### 1.3 国内镜像源为什么“既能满速，又不怕投毒”？

官方软件源服务器常在海外，直接下载只有几十 KB/s，换用清华 TUNA 或中科大 USTC 镜像站可以把带宽跑满。

镜像站本质上只是把官方仓库的文件原封不动同步过来，**它没有官方私钥**。只要保留官方 GPG 公钥验签，就算镜像站被黑客篡改了一个字节，本地 `apt` 也会当场报错拒绝安装。

> [!summary] ⚡ 核心结论
> 1. **`apt` 算依赖，`dpkg` 干体力活**：日常安装卸载全用 `apt`；想反查某个文件属于哪个包才用 `dpkg -S`。
> 2. **`update` 只更新菜单，`upgrade` 才真做菜**：`sudo apt update` 只刷新本地软件目录不改已装软件，装包前必先 `update`。
> 3. **本地 `.deb` 一定要带 `./` 交给 `apt`**：用 `sudo apt install ./pkg.deb`，让 `apt` 自动连网补全缺失依赖。
> 4. **编译缺 `.h` 头文件要装 `-dev` 包**：系统默认只装运行时库（如 `libssl3`），C/C++ 编译链接需要显式安装开发包（如 `libssl-dev`）。

---

## 二、核心原理分步讲透

### 2.1 `apt` 与 `dpkg` 协同流水线

当你从更新菜单到安装一个软件时，数据会按以下 4 步流过本地缓存与系统账本：

```mermaid
flowchart TD
    U["用户: sudo apt update"] --> MIRROR["国内镜像源 (TUNA / USTC)"]
    MIRROR -->|"下载 InRelease 与 Packages 并 GPG 验签"| CACHE["本地索引缓存: /var/lib/apt/lists/"]
    INSTALL["用户: sudo apt install nginx"] --> SOLVER["APT 依赖求解器 (计算 DAG 安装顺序)"]
    CACHE --> SOLVER
    SOLVER -->|"批量下载所需 .deb"| ARCHIVE["包文件缓存: /var/cache/apt/archives/"]
    ARCHIVE --> DPKG["底层 dpkg (解包写磁盘 + 执行配置脚本)"]
    DPKG --> DB["更新系统账本: /var/lib/dpkg/status"]
```

每一步在系统里到底发生了什么？
1. **刷新索引（`apt update`）**：`apt` 去配置文件指定的镜像源下载 `InRelease` 和 `Packages` 索引，存到 `/var/lib/apt/lists/`。此时不碰任何已安装软件。
2. **计算依赖树（`APT Solver`）**：当你执行 `apt install nginx`，`apt` 在本地索引里查出 `nginx` 依赖 `libc6`、`libpcre2` 等，按有向无环图（DAG）排好安装顺序。
3. **批量下载缓存**：`apt` 把缺失的 `.deb` 全部拉到本地 `/var/cache/apt/archives/`，并核对完所有文件的 SHA256 哈希。
4. **交接 `dpkg` 落盘**：`apt` 按顺序调用底层 `dpkg -i` 解压 `.deb` 到 `/` 目录树，运行包自带的 `postinst` 配置脚本（如自动创建系统服务用户），最后更新 `/var/lib/dpkg/status` 账本。

### 2.2 `.deb` 软件包里到底装了什么？

`.deb` 并不是什么神秘格式，它本质上就是一个标准的 Unix `ar` 归档文件，内部永远固定只有 3 样东西：

```mermaid
flowchart TD
    DEB["example_1.0_amd64.deb"] --> F1["1. debian-binary (格式版本号 2.0)"]
    DEB --> F2["2. control.tar.xz (元数据: 包名/Depends依赖/安装脚本)"]
    DEB --> F3["3. data.tar.xz (真实文件树: ./usr/bin/... 解压至 /)"]
```

- **`debian-binary`**：纯文本，写着 `2.0`，用来标识 `.deb` 封装格式版本。
- **`control.tar.*`**：包的大脑，包含 `control`（包名、版本、`Depends` 依赖列表）、`md5sums`（文件校验值）以及 `preinst`/`postinst`/`prerm` 等安装前后钩子脚本。
- **`data.tar.*`**：包的躯干，保存了完全按根目录 `/` 组织好的文件目录树，安装时会被直接释放到系统对应路径。

### 2.3 三级密码学验签与 Ubuntu 现代换源写法

为了防止中间人劫持或镜像站被黑，`apt` 建立了一条环环相扣的三级信任链：
1. **签名校验**：官方发布仓库时用私钥对 `InRelease` 文件签名；你的电脑用 `/usr/share/keyrings/` 里的官方公钥验签。
2. **索引校验**：`InRelease` 内部记录了 `Packages.xz` 索引文件的 SHA256 哈希，确保软件列表没被改过。
3. **包体校验**：`Packages` 文件内部又记录了每一个 `.deb` 包的 SHA256 哈希，下载后核对一致才准送给 `dpkg`。

**现代换源与第三方源规范**：
- **Ubuntu 24.04+（DEB822 新格式）**：配置文件在 `/etc/apt/sources.list.d/ubuntu.sources`，只需把 `URIs:` 字段改成 `https://mirrors.ustc.edu.cn/ubuntu/` 即可。
- **Ubuntu 22.04 及更早版**：配置在 `/etc/apt/sources.list`，先 `sudo cp /etc/apt/sources.list{,.bak}` 备份，再把 `archive.ubuntu.com` 替换为 `mirrors.ustc.edu.cn`。
- **第三方源安全隔离**：新版 Ubuntu 已彻底废弃危险的全局 `apt-key add`。添加 Docker 等第三方源时，必须把公钥放进 `/etc/apt/keyrings/docker.gpg`，并用 `[signed-by=...]` 限定该公钥只能验证这一个仓库。

### 2.4 为什么编译 C/C++ 时“明明装了库却缺 `.h` 头文件”？

生产环境跑一个程序，只需要动态链接库（如 `/usr/lib/x86_64-linux-gnu/libssl.so.3`），根本不需要几 MB 的 C 语言头文件和静态库。

因此 Debian/Ubuntu 故意把库拆成两个包来给服务器瘦身：
- **运行时包（如 `libssl3`）**：只包含 `.so` 动态库，供跑起来的二进制程序使用。
- **开发包（如 `libssl-dev`）**：包含 `.h` 头文件、`pkg-config` 元文件和链接符号，专供 `gcc`/`g++`/`cmake` 编译期使用。

> [!important] 系统包 vs 语言生态包的边界
> Ubuntu LTS 仓库以“极其稳定”为第一目标，库版本通常会滞后 1~2 年。不要指望用 `apt` 安装最新版 Python 包或现代 C++ 库——Python 请用 `venv` + `pip`，C++ 新库请用 `CMake FetchContent`、`vcpkg` 或 `Conan`。

### 2.5 核心命令与状态排查速查表

| 命令 | 底层动作 | 是否改已装软件? | 高频应用场景 |
| :--- | :--- | :---: | :--- |
| `sudo apt update` | 下载并验签仓库索引 | 否 | 每次装包或换源后必先执行 |
| `sudo apt upgrade` | 升级所有可更新的已装包 | 是 | 日常打安全补丁 |
| `sudo apt install ./a.deb` | 安装本地包并连网补全依赖 | 是 | 安装下载的 VS Code 等安装包 |
| `sudo apt remove` / `purge` | `remove` 留 `/etc` 配置 / `purge` 全删 | 是 | 卸载或彻底清除残余配置重装 |
| `sudo apt autoremove` | 清理不再被需要的自动安装依赖 | 是 | 卸载大软件后释放磁盘空间 |
| `dpkg -S /usr/bin/ls` | 反查本地某文件属于哪个包 | 否 | 定位系统工具或头文件来源 |
| `dpkg -L <pkg>` | 列出某包安装的所有文件路径 | 否 | 寻找软件把配置文件放去了哪里 |
| `apt-cache policy <pkg>` | 查看已装版本、候选版本与源地址 | 否 | 验证换源是否真正生效 |

> [!note]- 🔎 进阶拓展：dpkg 状态机、版本锁定（hold）与断电半装修复
> - **`dpkg -l` 前两列字母含义**：第 1 列是期望状态（`i` 安装/`r` 卸载/`p` 彻底清除），第 2 列是当前实际状态（`i` 已装好/`c` 仅剩配置文件/`u` 已解包未配置/`F` 半配置）。最常见的是 **`rc`**，代表软件已 `remove` 但配置还留在 `/etc`。
> - **锁死核心服务版本不升级**：线上 Redis/Nginx 不想在 `apt upgrade` 时被意外大升级，可执行 `sudo apt-mark hold nginx` 锁定（解锁用 `unhold`）。
> - **断电或误杀导致半装状态修复**：若 `apt` 提示 `dpkg was interrupted`，说明账本停在半配置状态，按顺序跑修复两件套即可自动续上：`sudo dpkg --configure -a` 然后 `sudo apt-get -f install`。

---

## 本章用到的命令参数与接口速查

### 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` | `coreutils` / Bash | 递归建实验目录并进入 | 重复执行 `-p` 不报错 |
| `grep -E` / `grep -vE` | GNU `grep` | `-E` 开启扩展正则（`^` 行首、`$` 行尾、`\|` 或）；`-v` **反向过滤**（排除匹配行，如跳过注释和空行） | 正则必须用单引号保护；`\s` 匹配空白字符 |
| `\|` / `head -n 6` / `wc -l` | 管道 / `coreutils` | `\|` 串联输出；`head -n` 截取前 N 行防刷屏；`wc -l` 统计输入总行数 | 管道只传递 `stdout`，不传 `stderr` |
| `apt-cache policy` | APT 只读查询工具 | 显示软件包已装版本（`Installed`）、候选版本（`Candidate`）、优先级权重（如 `500`/`100`）与源 URL | 无需 `sudo`；用于核验换源是否真正生效 |
| `apt-cache depends` | APT 只读查询工具 | 列出软件包的直接依赖（`PreDepends` 预依赖、`Depends` 硬依赖、`Suggests` 建议包） | `apt-cache rdepends` 可反查“谁依赖了这个包” |
| `dpkg -S` / `dpkg -L` | 底层 `dpkg` 账本工具 | `-S <路径>` 反查某文件归属哪个包；`-L <包名>` 正向列出该包安装到硬盘的全部文件清单 | 无需 `sudo`；`dpkg -S` 仅能查已安装的包，未安装需用 `apt-file search` |
| `dpkg -l` / `dpkg -i` | 底层 `dpkg` | `-l` 列已装/残余包状态（常见 `ii` 正常、`rc` 删包留配置）；`-i` 安装单个本地 `.deb` | `dpkg -i` **不连网不补依赖**，本地 `.deb` 优先改用 `sudo apt install ./a.deb` |
| `dpkg --configure -a` | 底层 `dpkg` | 断电/中断导致半配置状态后，继续完成所有已解包未配置包的收尾脚本 | 通常紧接 `sudo apt-get -f install` 修复依赖链 |
| `2>/dev/null \|\|` | Shell 重定向与逻辑或 | `2>/dev/null` 丢弃 `stderr` 报错信息；`\|\|` 仅在前一条命令失败（非 `0`）时执行后一条回退命令 | 切勿误把 `\|\|` 当成管道符 `\|` |
| `apt download` | APT 包管理 | 仅从软件源下载指定 `.deb` 到当前目录，不安装、不改系统状态、无需 `sudo` | 与 `apt install` 区分开 |
| `dpkg-deb -I` / `dpkg-deb -c` | `dpkg` 包剖析工具 | `-I` 查看 `.deb` 内 `control` 元信息与依赖；`-c` 预览 `data.tar.*` 将释放的全部路径与权限 | 大写 `-I` 看信息，小写 `-c` 看文件列表，均不实际安装 |
| `sudo` | 提权工具 | 临时以管理员身份执行系统级写操作（如装包、改 `/etc/apt/`） | 尽量只在必需的写操作上加 `sudo` |
| `apt update` / `apt upgrade` | APT 包管理 | `update` 仅刷新并验签本地 `/var/lib/apt/lists/` 索引；`upgrade` 才真正升级已装软件 | 换源或装新包前必先 `apt update` |
| `apt install ./pkg.deb` | APT 包管理 | 安装本地 `.deb` 文件并自动连网补全缺失依赖 | **必须带 `./`（或绝对路径）**，否则 `apt` 会把它当成远程仓库包名 |
| `apt remove` / `purge` / `autoremove` | APT 包管理 | `remove` 卸载但留 `/etc` 配置；`purge` 连配置彻底清除；`autoremove` 清理无用的自动安装依赖 | `remove` 后 `dpkg -l` 中会留 `rc` 状态 |
| `apt-mark hold` / `unhold` | APT 版本锁定 | 锁定/解锁核心服务包版本，防止 `apt upgrade` 意外大升级 | `apt-mark showhold` 查看当前锁定列表 |
| `apt-get -f install` | APT 脚本友好工具 | `-f`（`--fix-broken`）自动修复半安装或缺失的依赖关系 | Dockerfile/自动化脚本推荐用 `apt-get`（输出格式稳定） |
| `apt-file update` / `search` | `apt-file` 索引工具 | 同步全仓库文件名清单，搜索未安装包中包含某头文件（如 `openssl/ssl.h`）的 `-dev` 包 | 编译报缺 `.h` 头文件时的排查神器 |
| `lsof` | 进程打开文件排查 | 查看当前是哪个进程持有 `/var/lib/dpkg/lock-frontend` 锁 | 遇锁报错先查进程等待，**严禁粗暴 `rm -rf /var/lib/dpkg/lock*`** |
| `install -m 0755 -d` | GNU coreutils `install` | 创建目录并同时指定八进制权限（`-d` 建目录、`-m 0755` 设权限） | 创建 `/etc/apt/keyrings` 的标准写法 |
| `curl -fsSL` / `gpg --dearmor -o` | `curl` / `gpg` | `curl`: `-f` HTTP 失败返回非零、`-sS` 静默但报错可见、`-L` 跟随重定向；`gpg --dearmor -o` 将 ASCII 公钥转为二进制 `.gpg` 密钥环 | 替代已废弃且危险的全局 `apt-key add`，配合 `[signed-by=...]` 隔离信任 |
| `cp .../sources.list{,.bak}` | `coreutils` / 花括号展开 | 改源前原样留一份 `.bak` 备份 | 展开为 `cp /etc/apt/sources.list /etc/apt/sources.list.bak` |
| `rm -f` | GNU coreutils `rm` | 删除文件，不存在时不报错、不交互提示 | 用于清理下载的测试 `.deb` |

> 更多同族接口与参数详解见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

以下所有实操**全程只读或仅在 `/tmp` 与实验目录内操作，不需要 `sudo`**，请按步骤逐条执行并观察输出。

### 步骤 1：创建本地实验目录

这一步干什么：建立本课专属实验工作区并进入该目录。

```bash
mkdir -p ~/cs-lab/lnx-05 && cd ~/cs-lab/lnx-05
```

- **参数与符号解释**：
  - `mkdir -p`：创建目录；`-p`（parents）保证即使父目录 `~/cs-lab` 不存在也会自动递归建好，且目录已存在时不报错。
  - `~`：代表当前用户的家目录（如 `/home/alice`）。
  - `&&`：逻辑与连接符，只有前一条命令成功（退出码为 `0`），才会执行后面的 `cd` 切换目录。
- **预期输出**：无屏幕输出，终端提示符路径变为 `~/cs-lab/lnx-05`。

### 步骤 2：查看当前本机生效的 APT 软件源

这一步干什么：根据你的 Ubuntu 版本，只读查看系统当前正在使用的镜像源地址。

- 若你是 **Ubuntu 24.04+**（存在 `/etc/apt/sources.list.d/ubuntu.sources`），运行：

```bash
grep -E '^(URIs|Suites|Components):' /etc/apt/sources.list.d/ubuntu.sources | head -n 6
```

- 若你是 **Ubuntu 22.04 及更早版**（使用 `/etc/apt/sources.list`），运行：

```bash
grep -vE '^\s*(#|$)' /etc/apt/sources.list | head -n 5
```

- **参数与符号解释**：
  - `grep -E`：启用扩展正则表达式搜索文本行。
  - `'^(URIs|Suites|Components):'`：匹配行首（`^`）以 `URIs:`、`Suites:` 或 `Components:` 开头的配置行。
  - `-vE '^\s*(#|$)'`（22.04 命令）：`-v` 表示反向过滤，去掉所有注释行（`#` 开头）和空行（`$`），只看有效源。
  - `| head -n 6`：通过管道把结果交给 `head`，只截取前 6 行防刷屏。
- **预期输出与关键字段解读**：

```text
URIs: https://mirrors.tuna.tsinghua.edu.cn/ubuntu/
Suites: noble noble-updates noble-backports
Components: main restricted universe multiverse
```

- **`URIs`**：当前下载仓库的网址，如果还是 `http://archive.ubuntu.com/ubuntu/` 说明尚未换国内源。
- **`Suites`**：系统发行版代号（如 24.04 是 `noble`，22.04 是 `jammy`）及安全/补丁更新通道。
- **`Components`**：软件版权分类（`main` 官方自由软件、`universe` 社区维护软件等）。

### 步骤 3：用 `apt-cache policy` 查看版本仲裁表

这一步干什么：透视本机对 `bash` 软件包的已装版本、仓库最新候选版本以及下载优先级。

```bash
apt-cache policy bash
```

- **参数与符号解释**：
  - `apt-cache`：只读查询本地 `/var/lib/apt/lists/` 索引缓存的工具，无需 `sudo`。
  - `policy`：打印指定包的版本优先级决策表。
- **预期输出与关键字段解读**：

```text
bash:
  Installed: 5.2.21-2ubuntu4
  Candidate: 5.2.21-2ubuntu4
  Version table:
 *** 5.2.21-2ubuntu4 500
        500 https://mirrors.tuna.tsinghua.edu.cn/ubuntu noble/main amd64 Packages
        100 /var/lib/dpkg/status
```

- **`Installed` vs `Candidate`**：前者是当前硬盘里装的版本，后者是仓库里即将安装/升级的目标版本；如果两者不同，说明 `apt upgrade` 可以升级它。
- **`***` 与 `500`**：星号标出当前正在生效的版本；`500` 是远程仓库默认优先级，高于本地已装账本优先级 `100`，一旦仓库出了新版且优先级更高就会触发更新。

### 步骤 4：静态追踪软件包的直接依赖树

这一步干什么：在不实际安装或卸载的前提下，查看 `bash` 运行依赖哪些底层基础库。

```bash
apt-cache depends bash | grep -E 'Depends:' | head -n 6
```

- **参数与符号解释**：
  - `apt-cache depends bash`：列出 `bash` 所有的依赖关系（包括硬依赖、预依赖和推荐包）。
  - `grep -E 'Depends:'`：过滤出包含 `Depends:` 或 `PreDepends:` 的行（排除 `Suggests` 建议包）。
- **预期输出与关键字段解读**：

```text
  PreDepends: libc6 (>= 2.38)
  PreDepends: libtinfo6 (>= 6)
  Depends: base-files (>= 2.1.12)
  Depends: debianutils (>= 2.15)
```

- **`PreDepends`**：比普通依赖更严格，必须在 `bash` 解包之前就已经完成配置（例如 C 标准库 `libc6` 和终端控制库 `libtinfo6`）。
- **`(>= 2.38)`**：版本约束条件，`apt` 求解器正是靠这些版本号约束来做全局版本仲裁。

### 步骤 5：用 `dpkg -S` 与 `dpkg -L` 双向查账

这一步干什么：先反查 `/usr/bin/tar` 命令归属于哪个包，再正向列出这个包往硬盘里写了多少文件。

- **5a. 根据文件路径反查所属软件包**：

```bash
dpkg -S /usr/bin/tar 2>/dev/null || dpkg -S /bin/tar
```

- **5b. 根据软件包名列出前 10 个安装路径与总文件数**：

```bash
dpkg -L tar | head -n 10
```

```bash
dpkg -L tar | wc -l
```

- **参数与符号解释**：
  - `dpkg -S <路径>`（Search）：在 `/var/lib/dpkg/info/*.list` 账本里搜索是哪个包释放了该文件。
  - `2>/dev/null ||`：新旧 Ubuntu 合并 `/bin` 到 `/usr/bin` 后路径略有差异，若第一条找不到报错就屏蔽错误输出并尝试第二条。
  - `dpkg -L <包名>`（List）：列出该软件包在硬盘上的全部文件清单。
  - `wc -l`：统计输出一共有多少行（即多少个文件/目录）。
- **预期输出与关键字段解读**：

```text
tar: /usr/bin/tar
/.
/usr
/usr/bin
/usr/bin/tar
...
47
```

- 第一行 `tar: /usr/bin/tar` 中，冒号左侧 `tar` 就是软件包的准确名字，以后遇到缺失命令或头文件时就能用 `dpkg -S` 精准定位。

### 步骤 6：不安装直接“解剖”一个 `.deb` 包

这一步干什么：把一个轻量的官方软件包 `hello` 下载到当前实验目录，用 `dpkg-deb` 透视其内部的元数据与文件树，看完即删。

- **6a. 仅下载 `.deb` 到当前目录（不安装）**：

```bash
apt download hello
```

- **6b. 查看 `.deb` 内部 `control` 控制信息与依赖**：

```bash
dpkg-deb -I hello_*.deb
```

- **6c. 预览 `.deb` 内部即将释放到系统的目录树**：

```bash
dpkg-deb -c hello_*.deb | head -n 10
```

- **6d. 清理下载的测试包**：

```bash
rm -f hello_*.deb
```

- **参数与符号解释**：
  - `apt download <pkg>`：只从仓库拉取 `.deb` 文件到当前工作目录，不改系统任何状态也无需 `sudo`。
  - `dpkg-deb -I`（Info）：解开归档里的 `control.tar.*` 并打印软件包大小、架构、维护者、`Depends` 依赖和简介。
  - `dpkg-deb -c`（Contents）：列出归档里 `data.tar.*` 包含的全部目录与文件权限、大小和释放路径。
- **预期输出与关键字段解读**：
  - `-I` 输出中会清晰显示 `Architecture: amd64`（或 `arm64`）与 `Depends: libc6 (>= ...)`，印证了第二章的 `.deb` 三段式结构。
  - `-c` 输出中每一行左侧是权限和属主（如 `-rwxr-xr-x root/root`），右侧 `./usr/bin/hello` 就是安装时相对于 `/` 的最终落盘路径。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：遇到锁报错时直接 `rm -rf /var/lib/dpkg/lock*`

```bash
# ❌ 错误：粗暴删锁，可能让两个安装进程同时写坏系统账本
sudo rm -rf /var/lib/dpkg/lock* /var/lib/apt/lists/lock
```

```bash
# ✅ 正确：先查是谁占着锁，等它跑完；若因断电卡死再走官方修复
sudo lsof /var/lib/dpkg/lock-frontend
```

**详细原因**：Ubuntu 开机后 `unattended-upgrades` 服务常在后台悄悄打安全补丁并持有文件锁。强行删锁会让前后两个 `dpkg` 并发覆写 `/var/lib/dpkg/status`，轻则账本损坏，重则所有 `apt` 命令全报段错误或状态不一致。若确认进程已死（如断电），请按顺序执行 `sudo dpkg --configure -a` 与 `sudo apt-get -f install`。

### 4.2 踩坑 2：安装本地 `.deb` 时直接用 `dpkg -i` 或漏掉 `./`

```bash
# ❌ 错误 1：dpkg 不连网，遇到缺依赖直接半安装报错
sudo dpkg -i code_1.95_amd64.deb

# ❌ 错误 2：漏写 ./，apt 会把它当成远程仓库包名导致 E: Unable to locate package
sudo apt install code_1.95_amd64.deb
```

```bash
# ✅ 正确：必须带上 ./（或绝对路径）交给 apt，自动连网补齐全部依赖
sudo apt install ./code_1.95_amd64.deb
```

**详细原因**：`apt install` 默认把不带路径分隔符的字符串当成远程仓库包名去索引里查；加上 `./` 才会触发本地 `.deb` 解析模式，先读出它内部 `control` 里的 `Depends` 字段，再去仓库下载缺失依赖一并装好。

### 4.3 踩坑 3：为了查缺失文件装完软件却留下一堆 `rc` 残留或误信过时 `apt-key`

```bash
# ❌ 错误：用已被废弃的 apt-key add 导入全局公钥（所有仓库都信任该私钥，极度危险）
curl -fsSL https://example.com/key.gpg | sudo apt-key add -
```

```bash
# ✅ 正确：将公钥存到专用目录，并用 signed-by 绑定只信任对应单个仓库
sudo install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://example.com/key.gpg | sudo gpg --dearmor -o /etc/apt/keyrings/example.gpg
```

**详细原因**：以前 `apt-key add` 把第三方公钥直接放进全局信任圈，意味着任何第三方源的私钥都能合法签发甚至替换系统核心包（如 `sudo` 或 `libc6`）。现代 APT 强制每个第三方源通过 `[signed-by=/etc/apt/keyrings/xxx.gpg]` 做最小权限隔离。

---

## 五、自测与面试追问

1. **自测**：执行 `sudo apt remove nginx` 和 `sudo apt purge nginx` 之后，`/etc/nginx/nginx.conf` 分别还在不在？`dpkg -l` 里能看到什么现象？
2. **面试追问 1**：请简述 `apt`、`apt-get` 和 `dpkg` 三者之间的关系与区别。
3. **面试追问 2**：编译 C++ 项目报 `fatal error: openssl/ssl.h: No such file or directory`，系统里明明能敲 `openssl` 命令，为什么还编不过？如何快速找出该装哪个包？

> [!tip]- 💡 点击查看解析
> 1. **`remove` vs `purge`**：
>    - `remove` 只删除可执行文件、库文件和手册页，**保留** `/etc/nginx/nginx.conf`，此时 `dpkg -l | grep nginx` 会看到状态变为 `rc`（Removed, Config-files remain），方便日后重装沿用旧配置。
>    - `purge` 会把二进制和 `/etc` 下的配置文件一并彻底抹除。
> 2. **`apt` / `apt-get` / `dpkg` 的分工**：
>    - `dpkg` 是底层工具，负责本地单个 `.deb` 解包、运行生命周期脚本、维护 `/var/lib/dpkg/status` 账本，但不连网不解依赖。
>    - `apt-get` 是高层依赖调度引擎，拉取并验证仓库索引、求解依赖图后再调用 `dpkg`；其输出格式长期稳定，**适合写进自动化 Dockerfile 或 Shell 脚本**。
>    - `apt` 是把 `apt-get`、`apt-cache` 常用指令整合后的交互式命令行工具，默认开启进度条与颜色高亮，**适合人类日常手动操作**。
> 3. **缺失头文件排查思路**：
>    - 运行时包（如 `libssl3`）和开发包（如 `libssl-dev`）分离，`openssl` 命令行工具自带的并不是 C++ 编译所需的 `.h` 头文件。
>    - **本地已有类似文件查法**：用 `dpkg -S <路径>` 反查。
>    - **本地尚未安装时的查法**：安装 `apt-file` 并执行 `sudo apt-file update` 同步全仓库文件名索引后，运行 `apt-file search openssl/ssl.h` 即可秒级定位到目标包名 `libssl-dev`。

---

## 六、本课通关打卡

- [ ] 我能用自己的话讲清 `apt`、`dpkg` 与 `.deb` 包内部结构的关系，并分清 `update` vs `upgrade`、`remove` vs `purge`。
- [ ] 我已按步骤在 `~/cs-lab/lnx-05` 亲自跑通全部 6 个实操步骤，看懂了 `apt-cache policy` 与 `dpkg-deb -I/-c` 的关键输出字段。
- [ ] 我记住了本地 `.deb` 必须用 `sudo apt install ./xxx.deb` 安装，以及遇到缺 `.h` 头文件时用 `-dev` 包和 `apt-file search` 排查。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LNX-04_文本查看与Nano_Vim编辑器生存]]
- **下一课**：[[LNX-06_用户权限sudo与rwx八进制模型]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

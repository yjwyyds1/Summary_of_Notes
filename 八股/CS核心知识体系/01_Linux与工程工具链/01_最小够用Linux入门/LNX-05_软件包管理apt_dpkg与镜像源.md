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

# LNX-05：软件包管理 `apt` `dpkg` 与安全换源

> [!abstract] 本课定位
> - **核心目标**：搞清 `apt` `apt-get` `dpkg` 的上下层分工、`.deb` 三段式内部结构、三级 GPG 验签与现代换源写法，彻底解决“装了库却缺 `.h` 头文件”、锁文件报错和本地 `.deb` 依赖缺失三大日常痛点。
> - **先修**：[[LNX-04_文本查看与Nano_Vim编辑器生存]]
> - **延伸阅读**：目标文件与动态链接看 [[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]]；权限与 `sudo` 看 [[LNX-06_用户权限sudo与rwx八进制模型]]；命令速查见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。
> - **上一课**：[[LNX-04_文本查看与Nano_Vim编辑器生存]] ｜ **下一课**：[[LNX-06_用户权限sudo与rwx八进制模型]]

---

## 一、核心心智模型：`apt` 算账 + `dpkg` 搬砖

手工下载源码编译散装软件会遇到三大灾难：依赖套娃、卸载留残渣、安全补丁无从升级。Debian Ubuntu 把包管理优雅拆成上下两层：

- **`dpkg`（底层搬运工）**：不连网、不算依赖，只负责把单个 `.deb` 包解开写入 `/` 目录树，并在 `/var/lib/dpkg/status` 账本里记录每个文件的归属和状态。
- **`apt`（高层调度大脑）**：连网下载软件清单、用依赖求解器按有向无环图（DAG）算出安装顺序、核对哈希并批量下载 `.deb`，最后按顺序交给 `dpkg` 执行。
- **`apt-get` vs `apt`**：两者共用同一套底层引擎。`apt` 整合了常用命令并带进度条和高亮，适合**人敲终端**；`apt-get` 输出格式长期稳定，适合写进 **Dockerfile 和自动化脚本**。

```mermaid
flowchart TD
    U["1. sudo apt update"] --> MIRROR["国内镜像源 (TUNA / USTC)"]
    MIRROR -->|"下载 InRelease 与 Packages 并 GPG 验签"| LISTS["索引缓存 /var/lib/apt/lists/"]
    INS["2. sudo apt install nginx"] --> SOLVER["APT 依赖求解器"]
    LISTS --> SOLVER
    SOLVER -->|"批量下载并校验 SHA256"| ARCH["包缓存 /var/cache/apt/archives/"]
    ARCH --> DPKG["3. 底层 dpkg 解包 + 执行 postinst 脚本"]
    DPKG --> DB["更新系统账本 /var/lib/dpkg/status"]
```

---

## 二、`.deb` 结构、三级验签与现代换源

### 1. `.deb` 包里只有三样东西

`.deb` 本质上是一个 Unix `ar` 归档文件，解开后固定包含：
- **`debian-binary`**：纯文本版本号 `2.0`。
- **`control.tar.*`**：元信息大脑，含包名、版本、`Depends` 依赖列表、`md5sums` 校验值和 `preinst` `postinst` 安装前后钩子脚本。
- **`data.tar.*`**：真实目录树（如 `./usr/bin/...`），安装时直接按根目录 `/` 释放。

### 2. 国内镜像站为什么满速又不怕投毒？

镜像站只是同步官方文件，**没有官方私钥**。APT 依靠三级信任链防篡改：
1. 官方公钥（`/usr/share/keyrings/`）验证 `InRelease` 文件的数字签名。
2. `InRelease` 记录 `Packages.xz` 索引文件的 SHA256 哈希。
3. `Packages` 记录每一个 `.deb` 包的 SHA256 哈希，核对一致才准交给 `dpkg`。

### 3. 现代换源与第三方源隔离规范

- **Ubuntu 24.04+（DEB822 新格式）**：修改 `/etc/apt/sources.list.d/ubuntu.sources` 中的 `URIs:` 行，例如改为 `https://mirrors.ustc.edu.cn/ubuntu/`。
- **Ubuntu 22.04 及更早版**：先备份 `sudo cp /etc/apt/sources.list{,.bak}`，再将 `archive.ubuntu.com` 替换为 `mirrors.ustc.edu.cn`。
- **第三方源公钥隔离**：现代 Ubuntu 已废弃危险的全局 `apt-key add`。添加第三方源时，必须将公钥存到独立目录并用 `signed-by` 限定仅信任该仓库：

```bash
# 创建专用的第三方源密钥目录（权限 0755）
sudo install -m 0755 -d /etc/apt/keyrings
# 下载公钥并转成二进制格式；-f HTTP出错即失败 -sS 静默进度但保留报错 -L 跟随重定向
curl -fsSL https://example.org/key.asc | sudo gpg --dearmor -o /etc/apt/keyrings/example.gpg
# 在对应 .list 或 .sources 里通过 [signed-by=/etc/apt/keyrings/example.gpg] 限定作用域
```

---

## 三、开发高频痛点：为什么装了库却缺 `.h` 头文件？

为了给普通用户和生产容器瘦身，Debian Ubuntu 把同一个库拆成两个包：
- **运行时包（如 `libssl3` `libcurl4`）**：只装程序运行必需的 `.so` 动态库。
- **开发包（如 `libssl-dev` `libcurl4-openssl-dev`）**：包含编译链接必需的 `.h` 头文件、无主版本号软链（`libcurl.so -> libcurl.so.4`）和 `pkg-config` 描述文件。

所以 C/C++ 编译报 `fatal error: openssl/ssl.h: No such file or directory` 或 CMake `find_package` 找不到库时，第一反应是**补装 `-dev` 开发包**（CentOS RHEL 系叫 `-devel`）。

- **系统包 vs 语言包边界**：Ubuntu LTS 仓库追求稳定，库版本常滞后 1～2 年。Python 第三方包请用 `venv` + `pip`，现代 C++ 依赖请用 `CMake FetchContent`、`vcpkg` 或 `Conan`。

---

## 四、高频实用命令与核心区分（就地拆解）

### 1. 日常更新 安装 升级 卸载

```bash
sudo apt update                        # 只刷新本地 /var/lib/apt/lists/ 索引清单，不改任何已装软件
sudo apt upgrade                       # 安全升级：绝不为了升级而卸载其他已装包（冲突时 marked kept back）
sudo apt full-upgrade                  # 完整求解依赖图，允许新增依赖或移除冲突旧包（执行前务必看清单）
sudo apt remove nginx                  # 只删二进制和库，保留 /etc/nginx 配置（dpkg -l 状态变 rc）
sudo apt purge nginx                   # 连同包管理器管理的 /etc 配置文件一并清除
sudo apt clean                         # 清空 /var/cache/apt/archives/ 下所有已下载的 .deb 缓存
sudo apt autoclean                     # 只清仓库里已过期的旧 .deb 缓存
sudo apt autoremove                    # 卸载作为依赖自动装上、如今已无主包引用的孤儿包（看清列表再确认）
```

### 2. 版本仲裁 依赖排查与查账（无需 `sudo`）

```bash
apt-cache policy bash                  # 对比 Installed(已装) Candidate(候选) 与源优先级（仓库 500 > 本地 100）
apt-cache depends bash                 # 查直接依赖（PreDepends 必须在解包前完成配置）；rdepends 查反向依赖
dpkg -S /usr/bin/tar                   # 根据已安装文件路径反查所属软件包名
dpkg -L tar | head -n 10               # 正向列出某软件包往硬盘写了哪些文件
dpkg -l nginx                          # 看两列状态字母：ii 已装好，rc 已 remove 仅剩配置，uF 半配置
dpkg-deb -I ./pkg.deb                  # 不安装，直接查看本地 .deb 里的 control 元信息与依赖
dpkg-deb -c ./pkg.deb                  # 不安装，预览本地 .deb 解压后的文件树
apt-file search openssl/ssl.h          # 搜索未安装软件包里谁包含指定头文件（需先装 apt-file 并 update）
```

### 3. 版本锁定与断电半装修复

```bash
sudo apt-mark hold nginx               # 锁定核心服务版本，防止 apt upgrade 意外大升级（解锁用 unhold）
apt-mark showhold                      # 查看当前被锁定的包列表
sudo dpkg --configure -a               # 断电或强杀导致账本半装时，续完已解包未配置的包
sudo apt-get -f install                # 修复缺失或中断的依赖关系（-f 即 fix-broken）
```

完整同族命令见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

---

## 五、最常栽的三个错（错对同框）

### 1. 遇到 `lock-frontend` 锁报错就粗暴删锁

```bash
# 错误：可能让两个 dpkg 进程并发写坏 /var/lib/dpkg/status 账本
sudo rm -rf /var/lib/dpkg/lock* /var/lib/apt/lists/lock

# 正确：先查是谁占着锁（通常是开机自动更新 unattended-upgrades），等它结束
sudo lsof /var/lib/dpkg/lock-frontend
ps aux | grep -E 'apt|dpkg'
```

只有确认进程已经异常死去（如断电重启后），才执行 `sudo dpkg --configure -a` 与 `sudo apt-get -f install` 修复。

### 2. 安装本地 `.deb` 用 `dpkg -i` 或漏写 `./`

```bash
# 错误 A：dpkg 不连网，缺依赖直接报错并留下半装状态
sudo dpkg -i code_1.95_amd64.deb

# 错误 B：漏写 ./，apt 会把它当成远程仓库包名，报 Unable to locate package
sudo apt install code_1.95_amd64.deb

# 正确：带上 ./（或绝对路径）交给 apt，自动连网补齐全部缺失依赖
sudo apt install ./code_1.95_amd64.deb
```

### 3. 继续使用废弃的 `apt-key add`

```bash
# 错误：把第三方公钥塞进全局信任圈，该私钥可合法篡改系统核心包
curl -fsSL https://example.com/key.gpg | sudo apt-key add -

# 正确：存进 /etc/apt/keyrings/ 并用 signed-by 限定只信任对应单个仓库
sudo gpg --dearmor -o /etc/apt/keyrings/example.gpg key.asc
```

---

## 六、记忆锚点速记卡

- **分工口诀**：`apt` 管连网与依赖求解，`dpkg` 管解包与本地账本；写脚本用 `apt-get`，人敲终端用 `apt`。
- **`update` vs `upgrade`**：`update` 只更新菜单，`upgrade` 才真做菜；新源地址或新装软件前先 `update`（否则易报 `404`）。
- **三个高频补救**：缺 `.h` 装 `-dev`（定位用 `apt-file search`）；本地包写 `apt install ./pkg.deb`；半装故障跑 `dpkg --configure -a` + `apt-get -f install`。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `apt update` 和 `apt upgrade` 分别干什么？为什么装新软件前通常先跑 `apt update`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `apt update` 只刷新本地 `/var/lib/apt/lists/` 索引清单（包名、版本、依赖、哈希），不改动任何已装软件；`apt upgrade` 才根据新索引真正下载并升级软件。若本地索引过旧而镜像源已删掉旧版 `.deb`，直接 `install` 会报 `404 Not Found`。

### 2. [易混辨析] `apt upgrade` 和 `apt full-upgrade` 有什么区别？`remove` 和 `purge` 呢？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `upgrade` 只做安全升级，绝不卸载其他已装包（遇冲突标为 `kept back`）；`full-upgrade` 允许为解冲突新增或删除旧包。`remove` 只删二进制与库并保留 `/etc` 配置（`dpkg -l` 显示 `rc`）；`purge` 会把包管理器管理的配置文件一并清除。

### 3. [基础必答] 为什么在 Linux 装了 `libxxx` 还不能编译链接，必须再装 `libxxx-dev`？如何快速定位缺哪个包？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 运行时包只含程序运行所需的 `.so` 动态库；`-dev` 开发包才含编译链接所需的 `.h` 头文件、无主版本号的 `.so` 软链接及 `pkg-config` 文件。本地已有文件用 `dpkg -S <路径>` 反查；未安装的文件用 `apt-file search <头文件路径>` 检索。

### 4. [机制追问] 执行 `sudo apt install` 报错 `Could not get lock /var/lib/dpkg/lock-frontend` 是怎么回事？为什么不能直接删锁？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> APT `dpkg` 通过文件锁保证同一时刻只有一个进程修改系统包数据库。报错说明后台有另一个 `apt` `dpkg` 或自动更新服务 `unattended-upgrades` 正在运行。强删锁可能造成两个进程并发覆写 `/var/lib/dpkg/status` 写坏账本，应先用 `lsof` 或 `ps` 确认并等待其结束。

### 5. [易混辨析] `apt clean`、`apt autoclean` 和 `apt autoremove` 分别清理的是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `clean` 清空 `/var/cache/apt/archives/` 所有已下载 `.deb` 缓存；`autoclean` 只删除仓库已过期、再也无法下载的旧缓存；`autoremove` 卸载当初作为依赖自动装上、如今无主包引用的孤儿包。前两者不影响已装软件，后者会真实卸载包，执行前需核对列表。

### 6. [工作高频] 本地有一个 `.deb` 安装包，用 `sudo dpkg -i pkg.deb` 和 `sudo apt install ./pkg.deb` 有什么差别？为什么必须写 `./`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `dpkg -i` 不连网不解依赖，缺依赖直接报错留下半装状态；`apt install ./pkg.deb` 会解析包内 `Depends` 并自动连网补齐缺失依赖。漏写 `./` 时 `apt` 会把它当成远程仓库包名去索引里找，报 `Unable to locate package`。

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

- **上一课**：[[LNX-04_文本查看与Nano_Vim编辑器生存]]
- **下一课**：[[LNX-06_用户权限sudo与rwx八进制模型]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

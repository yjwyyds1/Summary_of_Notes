---
id: LNX-03
title: "文件增删改查与软硬链接"
aliases:
  - LNX-03
  - 文件操作
  - inode机制
  - 软链接与硬链接
module: "01_Linux与工程工具链 / 01_最小够用Linux入门"
source_books:
  - "《只学够用的 Linux》第 3 章"
  - "《USTC Linux 101》第 3-4 章"
prerequisites:
  - "[[LNX-02_文件系统目录树与路径导航]]"
status: todo
estimated_minutes: 35
tags:
  - linux
  - inode
  - symlink
  - hardlink
  - filesystem
---

# LNX-03：文件增删改查与软硬链接

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底看透 Linux “目录项 → inode → 数据块”三层解耦结构，掌握硬链接与软链接的本质区别，并能独立排查“删了大日志空间却不释放”与 `inode` 耗尽等线上故障。
> - **上一课**：[[LNX-02_文件系统目录树与路径导航]] ｜ **下一课**：[[LNX-04_文本查看与Nano_Vim编辑器生存]]
> - **跨学科联动**：[[OS-07_VFS_inode页缓存与WAL崩溃一致性]] · [[LNX-06_用户权限sudo与rwx八进制模型]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 如果“文件名”和“文件内容”绑死在一起会怎样？

假设操作系统把文件名直接写死在文件数据的头部。那么每当你把一个 20GB 的视频改名，磁盘都得重新搬运改写；每当你要把线上的 `current` 版本从 `v1` 切到 `v2`，就必须把几个 GB 的代码复制一份。

更麻烦的是，如果某个日志文件正被 Nginx 疯狂写入，你想把它删掉，系统要么粗暴报错“文件正在被占用禁止删除”（Windows 常见痛点），要么直接把底层数据块抽走让 Nginx 崩溃。

### 1.2 三层解耦的核心直觉

Linux 把一个文件拆成了三张独立的数据结构（详见 [[OS-07_VFS_inode页缓存与WAL崩溃一致性]]）：
- **目录项（dentry）**：只是一张通讯录，只记录 `"文件名" -> inode 编号` 的映射。
- **inode（索引节点）**：文件的真正身份证，存放权限、所有者、文件大小、时间戳、硬链接计数 `i_nlink` 和数据块指针，**唯独不存文件名**。
- **数据块（Data Blocks）**：磁盘上真正存放文件字节内容的地方。

正因为“文件名”和“inode”彻底解耦，Linux 才能自然演化出两种链接：
- **硬链接（Hard Link）**：通讯录里多添一行新名字，指向**完全相同的 inode**，共享同一份数据。
- **软链接（Symbolic Link）**：新建一个**独立的小文件**（有自己的新 inode），里面只保存另一条路径文本，访问时由内核自动跳转到目标路径。

> [!summary] ⚡ 核心结论
> 1. **硬链接 = 同一个 inode 的别名**：共享数据块、不能跨分区、不能指向目录；删掉原文件名后仍能正常读写。
> 2. **软链接 = 独立路径指针文件**：有独立 inode、可跨分区、可指目录；但目标被删后会变成红色“悬空死链”。
> 3. **删除释放空间的双重铁律**：必须同时满足 **硬链接数 `i_nlink == 0`** 且 **进程打开句柄数 `i_count == 0`**，内核才回收物理磁盘块。
> 4. **清理线上正在写的日志禁止 `rm`**：`rm` 只删目录项不释放占用，应使用 `truncate -s 0 app.log` 原地把文件清零。

---

## 二、核心原理分步讲透

### 2.1 硬链接 vs 软链接的内核指向关系

```mermaid
flowchart TD
    subgraph DIR["1. 目录项表 (Directory)"]
        D1["origin.txt"]
        D2["hard.txt (硬链接)"]
        D3["soft.txt (软链接)"]
    end

    subgraph INODE["2. Inode 元数据表"]
        I1["Inode #1042 (nlink=2, size=18B)"]
        I2["Inode #1043 (nlink=1, type=symlink, 存路径文本)"]
    end

    subgraph DISK["3. 物理数据块"]
        B1["Data Block #8801 (实际文件内容)"]
    end

    D1 --> I1
    D2 --> I1
    D3 --> I2
    I1 --> B1
    I2 -.->|"内核按文本二次解析"| D1
```

为什么硬链接有两条铁限制，而软链接几乎无所不能？看图就能推出答案：
- **为什么硬链接不能跨分区？** 因为每个分区的 inode 编号都是从 `1` 独立编排的，A 分区的 `#1042` 和 B 分区的 `#1042` 毫无关系。
- **为什么不允许给目录建硬链接？** 为了保证目录树是一棵严格的**无环树**。如果允许在 `/a/b` 硬链回父目录 `/a`，`find` 或 `tar` 遍历就会陷入死循环，而且子目录的 `..` 父指针将失去唯一性。

| 对比维度 | 硬链接 (`ln src dst`) | 软链接 (`ln -s src dst`) |
| :--- | :--- | :--- |
| **inode 编号** | 与源文件**完全相同** | 拥有**独立的新 inode** |
| **能否跨分区/挂载点** | 不能（受限于单分区 inode 域） | **可以**（仅存储目标路径字符串） |
| **能否指向目录** | 不能（防止目录树成环） | **可以**（广泛用于 Nginx/库版本切换） |
| **删除源文件后** | 仍可正常读写（`i_nlink` 减 1 未归零） | **变成悬空死链（Dangling Link）** |
| **工业界常见用途** | 快照备份（如 `rsync --link-dest`） | **极高**（`current -> v2.1` 发布、动态库 `.so` 链） |

### 2.2 为什么跨目录建软链接经常变成“死链”？

很多初学者站在 `/tmp/lab` 目录下，想在子目录 `sub/` 里建一个指向 `origin.txt` 的软链接，顺手敲出：
`ln -s origin.txt sub/soft.txt` —— 结果一访问就报 `No such file or directory`！

原因在于内核解析软链接的规则：**软链接里的相对路径，是以“软链接文件自己所在的目录（`sub/`）”为起点解析的**，而不是你敲 `ln -s` 时站的位置！

因此 `sub/soft.txt` 里写的 `origin.txt`，会被内核解析成 `sub/origin.txt`，自然找不到。工程上只有两种正确写法：
1. 目标写**绝对路径**：`ln -s /tmp/lab/origin.txt sub/soft.txt`。
2. 加上 **`-r` 参数（`ln -sr`）**：让 `ln` 自动帮你算好相对路径 `../origin.txt` 填进去。

### 2.3 删除文件的双重铁律：为什么 `rm` 了大日志，磁盘还是满的？

```mermaid
flowchart TD
    DIR["磁盘目录项: huge.log -> #1042"] -->|"1. rm 仅删映射 (i_nlink: 1 -> 0)"| INO["Inode #1042 (i_nlink=0, i_count=1)"]
    PROC["内存进程 nginx: fd[3] 仍打开文件"] -->|"2. 进程未 close(fd), i_count 仍为 1"| INO
    INO -->|"3. 只要 i_count > 0, 数据块绝不释放"| BLOCK["50GB 物理数据块 (已删未释放)"]
```

理解这个线上经典故障，只需盯住 inode 上的两个引用计数器：
- **`i_nlink`（磁盘硬链接数）**：还有多少个文件名指向这个 inode。敲 `rm` 底层调用的是 `unlink()` 系统调用，它**只把文件名从目录删掉，让 `i_nlink` 减 1**。
- **`i_count`（内存引用计数）**：当前还有多少个活跃进程通过 `open()` 打开着它。

只有当 **`i_nlink == 0` 且 `i_count == 0`** 时，内核才会真正回收磁盘块。如果 Nginx 正把 50GB 的 `huge.log` 握在手里，你直接 `rm` 它，文件名没了（`du` 统计不到它），但 `i_count` 依然是 `1`，磁盘空间纹丝不动（`df -h` 依然 100%）！

**线上不重启服务的急救步骤**：先用 `lsof +L1` 找出被删但仍被占用的进程 `PID` 和文件描述符 `FD`（例如 `PID=1234, FD=4`），再执行 `sudo truncate -s 0 /proc/1234/fd/4` 原地把数据块截断归零。

### 2.4 `stat` 三大时间戳与 `df -i` inode 耗尽故障

用 `stat` 查看文件时，会看到三个时间字段，分工非常明确：

| 时间戳 | 触发更新的时机 | 核心工程用途 |
| :--- | :--- | :--- |
| **`atime`** | 文件内容被读取（现代 Linux 默认启用 `relatime` 降频以减少写盘） | 排查长期未访问的冷数据 |
| **`mtime`** | **文件内容字节**发生修改 | **`make` / `Ninja` 编译系统据此判断源码是否需要重新编译** |
| **`ctime`** | **inode 元数据**变化（改权限 `chmod`、改属主 `chown`、`mv` 改名或写内容） | 安全审计（普通用户无法用 `touch` 把 `ctime` 伪造回过去） |

此外，在格式化磁盘分区（`mkfs.ext4`）时，**inode 的总数量就已经写死固定**。每个文件无论多小（哪怕 0 字节空文件）都要消耗 1 个 inode。如果业务在临时目录狂写几百万个 1KB 小文件，即使 `df -h` 显示空间还剩一半，新建文件照样会报错 `No space left on device`——此时用 **`df -i`** 就能看到 `IUse%` 已经达到 `100%`。

> [!note]- 🔎 进阶拓展：为什么同分区 `mv` 是 $O(1)$ 毫秒级操作？
> - 当你在同一个分区内把 100GB 的文件 `mv old.dat new.dat` 时，无论文件多大都能在 1 毫秒内完成。
> - 因为同分区 `mv` 底层调用 `rename()` 系统调用，只是把父目录表里的 `"old.dat" -> #1042` 改成 `"new.dat" -> #1042`，底层的物理数据块**一个字节都没搬动**。
> - 相反，如果你把文件 `mv` 到**另一个硬盘挂载点**（跨分区），内核无法跨分区共享 inode，只能退化为“逐字节复制过去 + 删除源文件”的 $O(N)$ 耗时操作。

---

## 本章用到的命令参数与接口速查

### 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` | `coreutils` / Bash | 递归建目录且幂等；`&&` 前成功才执行后；`cd` 切工作目录 | 删当前目录前先 `cd ~` 退到父级外 |
| `>` / `>>` | Shell 输出重定向 | `>` 覆盖写入（`O_TRUNC`，清空旧内容）；`>>` 追加写入（`O_APPEND`，接在末尾） | 千万别把 `>>` 误敲成 `>`，会直接抹光原日志或配置 |
| `ln src dst` | GNU coreutils `ln` | 不加 `-s` 默认创建**硬链接**（共享同一个 inode，`i_nlink` 加 1） | 硬链接不能跨分区、不能指向目录 |
| `ln -s` / `ln -sr` | GNU coreutils `ln` | `-s` 创建**软链接**（独立 inode，存路径文本）；`-r`（`--relative`）自动换算相对**软链接自身目录**的路径 | 跨目录建相对软链不加 `-r`（也不写绝对路径）必成死链 |
| `stat -c "..."` | GNU coreutils `stat` | 按自定义格式打印 inode 元数据：`%n` 文件名、`%i` inode 号、`%h` 硬链接数、`%F` 文件类型、`%s` 字节大小 | 不加 `-c` 可直接看完整的 `atime`/`mtime`/`ctime` 三大时间戳 |
| `cat` | GNU coreutils `cat` | 顺序读取并打印文件内容到 `stdout` | 仅限小文件；读悬空软链报 `No such file or directory` |
| `rm` / `rm -f` / `rm -rf` | GNU coreutils `rm` | 删除目录项（底层 `unlink()`，`i_nlink` 减 1）；`-f` 强制忽略缺失不提示；`-r` 递归删目录 | 删指向目录的软链**严禁加末尾 `/`**，会穿透清空真实目标目录 |
| `"${BUILD_DIR:?msg}"/*` | Bash 参数非空校验 | 若 `BUILD_DIR` 未定义或为空字符串，立即报错打印 `msg` 并中止命令 | 防止 `rm -rf $BUILD_DIR/*` 在变量为空时展开成灾难性的 `rm -rf /*` |
| `unlink` | GNU coreutils `unlink` | 直接调用 `unlink()` 系统调用移除单个文件或软链接，不支持递归 | 删目录软链接最安全的选择（且不带末尾 `/`） |
| `readlink` | GNU coreutils `readlink` | 读取并打印软链接内部保存的目标路径文本，不穿透打开目标 | `readlink -f` 会递归解析多层软链直到最终真实物理路径 |
| `mv src dst` | GNU coreutils `mv` | 同分区内为 $O(1)$ 的 `rename()`（inode 不变）；跨分区退化为复制 + 删除 | 可同时用来移动文件或重命名 |
| `ls -l` | GNU coreutils `ls` | 长格式显示文件类型（首字符 `l` 为软链）、权限、硬链接数与 `->` 链接指向 | 死链通常会标红闪烁告警 |
| `df -i .` | GNU coreutils `df` | 按 **inode 数量**（而非字节空间）查看当前目录所在分区的配额与 `IUse%` | 当 `df -h` 还有空余但报 `No space left on device` 时必查此项 |
| `truncate -s 0` | GNU coreutils `truncate` | 将文件长度原地截断为 `0` 字节（`-s` 指定目标大小），**保留原有 inode 与已打开 FD** | 清理线上正被进程写入的大日志必用它，勿用 `rm` |
| `lsof +L1` | `lsof` 工具 | 列出硬链接数小于 1（即已被 `rm` 删除但仍被进程打开占用）的文件及其 `PID` 和 `FD` | 配合 `sudo truncate -s 0 /proc/<PID>/fd/<FD>` 在线无重启急救释放空间 |
| `sudo` | `sudo` 提权工具 | 以超级管理员（默认 `root`）权限执行单条命令 | 仅对紧随其后的命令提权，不影响外层 Shell 重定向 |

> 更多同族接口与参数详解见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

请按以下 **9 个独立步骤**在终端依次执行，观察每条命令的单独输出，彻底验证 `inode`、`nlink`、`mv` 与跨目录软链行为。

### 步骤 1：搭建实验沙盒并写入 18 字节测试文件

**这一步干什么**：在 `/tmp` 下新建隔离实验目录 `/tmp/lnx03_lab` 和子目录 `sub`，切入后写入一个包含 `"Linux Inode Magic"` 的初始文件 `origin.txt`。

```bash
mkdir -p /tmp/lnx03_lab/sub && cd /tmp/lnx03_lab && echo "Linux Inode Magic" > origin.txt
```

- **参数与符号逐个解释**：
  - `mkdir -p /tmp/lnx03_lab/sub`：一次创建父目录 `/tmp/lnx03_lab` 及其子目录 `sub`。
  - `>`：输出重定向，把左边 `echo` 打印的内容写入 `origin.txt`（17 个可见字符加末尾自动换行符 `\n`，一共 **18 字节**）。
- **预期输出**：无屏幕输出，当前目录已就绪且存在 `origin.txt`。

---

### 步骤 2：分别创建硬链接与软链接

**这一步干什么**：为 `origin.txt` 创建一个硬链接 `hard.txt`，再创建一个指向其绝对路径的软链接 `soft.txt`。

先创建硬链接：

```bash
ln origin.txt hard.txt
```

- **参数与符号逐个解释**：
  - `ln`（不加 `-s`）：默认创建**硬链接**。
  - `origin.txt`：已有目标文件；`hard.txt`：新建的第二个目录项别名。

接着创建软链接：

```bash
ln -s /tmp/lnx03_lab/origin.txt soft.txt
```

- **参数与符号逐个解释**：
  - `-s`：Symbolic，指定创建**软链接（符号链接）**。
  - `/tmp/lnx03_lab/origin.txt`：写入软链接内部的目标路径字符串。
- **预期输出**：两条命令均静默成功。

---

### 步骤 3：用 `stat` 格式化透视三者的 `inode`、链接数与大小

**这一步干什么**：对比原文件、硬链接和软链接的底层元数据，看清谁共享了同一个 `inode`，谁又独立占用了新 `inode`。

```bash
stat -c "%n -> inode:%i  nlink:%h  type:%F  size:%sB" origin.txt hard.txt soft.txt
```

- **参数与符号逐个解释**：
  - `stat`：显示文件或文件系统的底层详细元数据。
  - `-c "..."`：自定义输出格式（Format）。
  - `%n`：文件名；`%i`：inode 编号；`%h`：硬链接计数（`i_nlink`）；`%F`：文件类型；`%s`：文件大小（字节）。
- **预期输出与关键字段解读**：

```text
origin.txt -> inode:262195  nlink:2  type:regular file  size:18B
hard.txt -> inode:262195  nlink:2  type:regular file  size:18B
soft.txt -> inode:262196  nlink:1  type:symbolic link  size:25B
```

  - **核心看点 1**：`origin.txt` 和 `hard.txt` 的 inode **完全一致**（例如都是 `262195`），且 `nlink` 同时变成了 **`2`**！它们地位完全平等，没有主从之分。
  - **核心看点 2**：`soft.txt` 有自己独立的 inode（`262196`），`type` 是 `symbolic link`，大小恰好是字符串 `"/tmp/lnx03_lab/origin.txt"` 的长度（**25 字节**）。

---

### 步骤 4：验证硬链接共享同一份底层数据块

**这一步干什么**：往 `hard.txt` 末尾追加一行新内容，然后读取 `origin.txt`，确认两个文件名背后操作的是同一块磁盘数据。

```bash
echo "Shared Data Block" >> hard.txt && cat origin.txt
```

- **参数与符号逐个解释**：
  - `>>`：追加重定向（Append），在文件末尾继续写入而不清空原内容（注意区别于 `>` 覆盖写入）。
  - `cat origin.txt`：打印原文件内容进行交叉验证。
- **预期输出与关键字段解读**：

```text
Linux Inode Magic
Shared Data Block
```

  - 你改的是 `hard.txt`，`origin.txt` 里也立刻多出了第二行，因为它们指向同一份数据块。

---

### 步骤 5：删除原文件 `origin.txt`，验证硬链接依然稳稳存活

**这一步干什么**：用 `rm` 删除最初的 `origin.txt`，观察硬链接 `hard.txt` 是否还能读写，以及它的 `nlink` 如何变化。

```bash
rm origin.txt && stat -c "%n -> inode:%i  nlink:%h" hard.txt
```

- **参数与符号逐个解释**：
  - `rm origin.txt`：底层调用 `unlink("origin.txt")`，只抹除 `origin.txt` 这个目录项，让对应 inode 的 `nlink` 从 `2` 减为 `1`。
  - 因为 `nlink` 还没归零，磁盘数据块毫发无损。
- **预期输出与关键字段解读**：

```text
hard.txt -> inode:262195  nlink:1
```

  - `hard.txt` 的 inode 没变，`nlink` 降回 `1`，用 `cat hard.txt` 依然能读出完整的两行文本。

---

### 步骤 6：检查软链接 `soft.txt` 变成“悬空死链”的状态

**这一步干什么**：在 `origin.txt` 被删之后，检查 `soft.txt` 的真实指向和读取报错。

```bash
readlink soft.txt && cat soft.txt
```

- **参数与符号逐个解释**：
  - `readlink`：直接打印软链接内部存储的目标路径文本，而不穿透打开目标。
  - `cat soft.txt`：尝试顺着软链接去打开目标文件并打印。
- **预期输出与关键字段解读**：

```text
/tmp/lnx03_lab/origin.txt
cat: soft.txt: No such file or directory
```

  - 软链接里面依然固执地记着 `/tmp/lnx03_lab/origin.txt`，但因为目录里已经没有这个名字了，`cat` 会直接报错找不到文件（此时在终端里敲 `ls -l` 会看到 `soft.txt` 泛红闪烁提示死链；如果重新 `echo "reborn" > origin.txt`，它又会自动复活）。

---

### 步骤 7：验证同分区 `mv` 改名保持 `inode` 完全不变

**这一步干什么**：把 `hard.txt` 重命名为 `renamed.txt`，核对 `inode` 编号是否发生改变。

```bash
mv hard.txt renamed.txt && stat -c "%n -> inode:%i  nlink:%h" renamed.txt
```

- **参数与符号逐个解释**：
  - `mv src dst`：同分区下底层执行 `rename()` 系统调用，只改通讯录里的名字。
- **预期输出与关键字段解读**：

```text
renamed.txt -> inode:262195  nlink:1
```

  - `inode` 依然是原来的 `262195`！无论这个文件有 18 字节还是 80GB，同分区 `mv` 都不碰数据块。

---

### 步骤 8：复现跨目录相对软链失效陷阱，并用 `ln -sr` 完美修复

**这一步干什么**：在当前目录分别用 `ln -s`（错误相对路径）和 `ln -sr`（自动换算相对路径）往子目录 `sub/` 创建软链接，用 `ls -l` 对比两者保存的内容。

先创建这两个跨目录软链接：

```bash
ln -s renamed.txt sub/bad_rel.txt && ln -sr renamed.txt sub/good_rel.txt
```

- **参数与符号逐个解释**：
  - `ln -s renamed.txt sub/bad_rel.txt`：原封不动把 `"renamed.txt"` 写进 `sub/bad_rel.txt`，内核会去寻找 `sub/renamed.txt`（不存在）。
  - `-r`（`--relative`）：让 `ln` 自动计算目标文件相对于**软链接所在目录 `sub/`** 的相对路径。

接着用 `ls -l` 查看结果并用 `test -e` 检查有效性：

```bash
ls -l sub/
```

- **预期输出与关键字段解读**：

```text
total 0
lrwxrwxrwx 1 dev dev 11 Nov 23 22:10 bad_rel.txt -> renamed.txt
lrwxrwxrwx 1 dev dev 14 Nov 23 22:10 good_rel.txt -> ../renamed.txt
```

  - 注意看箭头右侧：`bad_rel.txt -> renamed.txt` 是死链；而 `ln -sr` 自动帮你算成了 **`../renamed.txt`**，从 `sub/` 退回上一层刚好命中目标！

---

### 步骤 9：查看分区 `inode` 配额并清理沙盒

**这一步干什么**：检查当前分区是否还有充裕的 inode 名额，然后退回 `~` 清理整个实验目录。

```bash
df -i . && cd ~ && rm -rf /tmp/lnx03_lab
```

- **参数与符号逐个解释**：
  - `df -i .`：`-i` 表示按 **inode 数量**（而非字节容量）统计当前目录所在分区的配额与使用率。
  - `cd ~ && rm -rf /tmp/lnx03_lab`：退出沙盒后彻底删除实验临时文件。
- **预期输出与关键字段解读**：输出包含 `Inodes`、`IUsed`、`IFree` 和 `IUse%` 四列，确认 `IUse%` 远低于 `100%`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：`rm -rf $BUILD_DIR/*` 遇到空变量变身毁灭命令

- **❌ 错误做法**：在清理脚本里直接拼接未校验的变量。
  ```bash
  # 如果脚本前面漏定义了 BUILD_DIR，这行命令会展开成 rm -rf /* ！
  rm -rf $BUILD_DIR/*
  ```
- **✅ 正确做法**：使用 Bash 参数校验语法 `:?`，变量为空或未定义时立刻报错中止，绝不往下执行。
  ```bash
  rm -rf "${BUILD_DIR:?Error: BUILD_DIR is empty}"/*
  ```
- **原因解释**：`${VAR:?提示信息}` 是 Shell 的保命护栏。只要 `BUILD_DIR` 是空字符串或未设置，Bash 会直接中断并打印报错信息，根本不会触发 `rm`。

### 4.2 踩坑 2：删除指向目录的软链接时，手抖在末尾多打了一个 `/`

- **❌ 错误做法**：想撤下 `current -> /var/www/release_v2` 这个发布软链，习惯性按 `Tab` 补全出末尾斜杠并敲下 `rm -rf`。
  ```bash
  rm -rf /var/www/current/
  ```
- **✅ 正确做法**：删软链接**优先用 `unlink`**，或者确保路径末尾**绝对不能带 `/`**。
  ```bash
  unlink /var/www/current
  ```
- **原因解释**：一旦路径末尾加上了 `/`，Linux 内核就会把它解析为“穿透软链接进入真实目标目录”。`rm -rf /var/www/current/` 会把线上 `release_v2` 里的全部代码删得一干二净，却把 `current` 这个软链接留在了原地！

### 4.3 踩坑 3：线上磁盘爆满，直接 `rm` 正在被服务写入的超大日志

- **❌ 错误做法**：看到 `app.log` 占了 60GB，直接 `rm -f app.log`，然后疑惑为什么 `df -h` 还是 100%。
  ```bash
  rm -f /var/log/app/app.log
  ```
- **✅ 正确做法**：对于进程正在持续写入的日志文件，原地把长度截断为 `0`（不破坏原有 `inode` 和进程文件描述符）。
  ```bash
  truncate -s 0 /var/log/app/app.log
  ```
- **原因解释**：`rm` 只让 `i_nlink` 归零，只要进程没重启关闭句柄（`i_count > 0`），60GB 数据块依然不会归还给操作系统。如果不小心已经 `rm` 了，需通过 `lsof +L1` 找出对应 `PID` 与 `FD`，执行 `sudo truncate -s 0 /proc/<PID>/fd/<FD>` 急救。

---

## 五、自测与面试追问

1. **自测**：为什么有时 `df -h` 显示磁盘还有 50% 空闲容量，新建小文件却报错 `No space left on device`？如何用一条命令定位？
2. **面试追问 1**：为什么 Linux 允许给文件创建硬链接，却严禁给目录创建硬链接？
3. **面试追问 2**：线上报警磁盘占用 100%（`df -h`），但你用 `du -sh /*` 把所有目录加起来只占 30%，最可能的两大原因是什么？各自如何排查恢复？

> [!tip]- 💡 点击查看解析
> 1. **磁盘有空间却建不了文件**：
>    - 文件系统在格式化（`mkfs`）时 **inode 总数是固定写死的**，每个文件无论多小（哪怕 0 字节）都要消耗 1 个 inode。
>    - 当海量 1KB 小文件把所有 inode 耗光时就会报 `No space left on device`。用 **`df -i`** 检查 `IUse%` 是否达到 `100%`。
> 2. **为什么目录不能建硬链接**：
>    - 为了保持目录树是一个严格的**有向无环树**。如果允许在子目录 `/a/b` 硬链回父目录 `/a`，`find`、`tar` 或 `du` 遍历就会陷入死循环；同时子目录里的 `..` 父指针将出现二义性（不知道该指回哪个父目录）。
> 3. **`df` 100% 但 `du` 只有 30% 的两大真凶**：
>    - **首要真凶（已删未释放的句柄）**：存在已被 `rm` 删除、但仍被活跃进程打开的超大文件（`i_nlink == 0` 且 `i_count > 0`）。`du` 遍历目录树看不到文件名，而 `df` 读取超级块真实统计已分配块数。用 **`lsof +L1`**（或 `lsof | grep deleted`）定位 `PID` 和 `FD`，再用 `sudo truncate -s 0 /proc/<PID>/fd/<FD>` 原地清零（或优雅重启该进程）。
>    - **次要真凶（挂载遮蔽）**：某个原本放了几十 GB 旧文件的目录上，后来直接被 `mount` 挂载了一块新硬盘，把旧文件遮在下面导致 `du` 统计不到。

---

## 六、本课通关打卡

- [ ] 我能用“目录项 → inode → 数据块”三层模型解释硬链接与软链接的区别，并已跑通 9 步验证实验。
- [ ] 我已掌握 `df -i` 排查 inode 耗尽，以及用 `lsof +L1` 配合 `truncate -s 0` 处理线上被占用大日志的方法。
- [ ] 我已牢记 `rm -rf "${VAR:?}"` 判空护栏、删软链用 `unlink`（不带末尾 `/`）与 `ln -sr` 跨目录建链。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LNX-02_文件系统目录树与路径导航]]
- **下一课**：[[LNX-04_文本查看与Nano_Vim编辑器生存]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

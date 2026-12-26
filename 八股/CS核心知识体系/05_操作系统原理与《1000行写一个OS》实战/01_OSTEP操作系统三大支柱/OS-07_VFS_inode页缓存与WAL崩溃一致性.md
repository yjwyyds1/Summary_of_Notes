---
id: OS-07
title: VFS、inode、页缓存与 WAL 崩溃一致性
aliases:
  - OS-07
  - VFS与inode结构
  - 页缓存与WAL日志
module: 05_操作系统原理与《1000行写一个OS》实战/01_OSTEP操作系统三大支柱
source_books:
  - "《Operating Systems: Three Easy Pieces (OSTEP)》Ch.39-42 Files, Directories & Crash Consistency"
  - "《Understanding the Linux Kernel》Ch.12 The Virtual Filesystem"
prerequisites:
  - "[[OS-04_按需分页写时复制CoW与页面置换]]"
status: todo
estimated_minutes: 45
tags:
  - OS
  - OSTEP
  - VFS
  - inode
  - PageCache
  - WAL
  - fsync
---

# OS-07：VFS、inode、页缓存与 WAL 崩溃一致性

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底搞懂文件名与 `inode` 为何分离、`write()` 返回后断电为何照样丢数据，以及文件系统如何靠预写日志（WAL）防半截毁盘。
> - **上一课**：[[OS-06_死锁四大条件与锁序破环防线]] ｜ **下一课**：[[OS1K-01_RISC-V特权级与QEMU_OpenSBI启动]]
> - **跨学科联动**：[[OS1K-09_VirtIO-Blk磁盘驱动与Virtqueue队列]] | [[OS1K-10_USTAR文件系统挂载与交互式Shell]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

磁盘的物理读写比内存慢十万倍，且随时可能面临进程崩溃或突然断电。文件系统在“极速响应”与“绝对不丢不错”之间，靠三层精密机制走钢丝：

- **痛点 1（存储介质五花八门）**：本地硬盘是 Ext4/XFS、内存盘是 `tmpfs`、内核状态是 `/proc`、网络挂载是 NFS——如果每种都一套 API，应用程序根本没法写。**VFS（虚拟文件系统）** 统一抽象了 `open/read/write`，让所有存储长得一模一样。
- **痛点 2（直接按路径存数据会拖垮重命名和链接）**：如果文件大小、数据块指针直接跟着文件名走，重命名或移动一个 50GB 视频就得重写目录数据，且同一个文件没法起多个别名。因此内核把“人名（目录项）”和“身份证与财产清单（`inode`）”彻底拆开。
- **痛点 3（直写磁盘太慢，但写到一半断电必毁盘）**：为了掩盖磁盘慢，`write()` 默认只写进内存 **Page Cache** 就微秒级返回；而往文件追加 4KB 数据需要改磁盘上三个分散位置（数据块、位图、`inode`），断电只要写漏其中之一，磁盘结构就彻底错乱。

> [!summary] ⚡ 核心结论
> 1. **VFS 四大核心对象**：`super_block`（文件系统全局）、`inode`（文件元信息与块索引）、`dentry`（目录项路径缓存）、`file`（进程打开句柄与偏移量）。
> 2. **文件真正释放的双零条件**：只有硬链接计数 `i_nlink == 0` **且** 进程引用计数 `i_count == 0` 时，内核才真正回收磁盘空间。
> 3. **Page Cache vs `fsync` `fdatasync`**：`write()` 只写内存脏页；`fsync()` 刷数据 + 全量元数据，`fdatasync()` 在文件大小不变时跳过非关键元数据刷盘，延迟更低。
> 4. **WAL 两阶段防毁盘**：改主分区分散块之前，先把事务按顺序写进连续日志（Journal）并落盘 `Commit`，断电重放即可秒级恢复。

---

## 二、核心原理分步讲透

### 2.1 VFS 四大核心对象与硬链接 软链接本质

Linux 在内存中用四个核心结构体撑起整套文件抽象：

- **`super_block`（超级块）**：记录整个挂载分区的全局规则（块大小、空闲块总量、文件系统类型）。
- **`inode`（索引节点）**：**文件的唯一身份证**，存权限 `mode`、大小 `i_size`、硬链接数 `i_nlink` 和数据块指针数组，但**不存文件名**！
- **`dentry`（目录项）**：充当“文件名 $\rightarrow$ `inode` 号”的通讯录缓存；目录本身也是一个特殊文件，它的数据块里就存着一张张 `<文件名, inode号>` 映射表。
- **`file`（打开文件对象）**：进程每次 `open()` 独享一份，记录当前读写游标 `f_pos` 和打开模式；两个进程独立 `open` 同一文件会有两个 `file`，但指向同一个 `inode`。

**硬链接 vs 软链接的底层差异**：
- **硬链接（`ln a b`）**：只是在目录里多加一条指向**同一个 `inode` 号**的新名字，`inode` 上的 `i_nlink` 加 1；删掉 `a` 只是删掉一条名字（`i_nlink` 减 1），只要 `i_nlink > 0` 数据毫发无损。
- **软链接（`ln -s a c`）**：是一个**拥有独立 `inode`** 的小文件，它的数据内容里只存着 `"a"` 这串文本路径；若原文件 `a` 被删，软链接立刻变成“悬空死链”。

### 2.2 Page Cache 读写链路与 `fsync` `fdatasync` 差异

```mermaid
flowchart TD
    APP["用户进程 write(fd, buf, 4KB)"] --> VFS["VFS 虚拟文件系统层\nstruct file -> dentry -> inode"]
    VFS -->|"默认缓冲 I/O"| PC["Page Cache (内核页缓存)\n拷贝并标记 PG_dirty (微秒级返回)"]
    VFS -->|"O_DIRECT 绕过缓存"| BIO["通用块层 (Block Layer)\nI/O 调度合并请求"]
    PC -->|"后台 writeback 或显式 fsync()"| FS["具体文件系统 (Ext4 / XFS)\n写 Journal WAL 日志 + Checkpoint"]
    FS --> BIO
    BIO --> DRV["块设备驱动 (NVMe / VirtIO-Blk)"]
    DRV --> DISK["物理 SSD / HDD 磁盘"]
```

- **为什么 `write()` 成功返回后断电还会丢数据？** 默认缓冲 I/O 下，`write()` 只是把用户态 `buf` 拷贝进内核的 Page Cache 并把该页标为脏页（`PG_dirty`），微秒级直接返回成功；后台 `pdflush/writeback` 线程通常隔几十秒才异步刷盘。
- **`fsync(fd)` vs `fdatasync(fd)`**：`fsync()` 强制把脏数据块和**全量 `inode` 元数据**（包括最近修改时间 `mtime`）全部刷到物理闪存；而 `fdatasync()` 只刷数据块和**能把数据读回来所必需的元数据**（如果预先 `fallocate` 好了文件大小 `i_size` 没变，就能省掉一次随机写 `inode` 块！）。
- **数据库为何用 `O_DIRECT`**：MySQL InnoDB 等自带 Buffer Pool 的数据库如果再走 OS Page Cache，同一份数据会在内核和用户态各存一份（**双倍内存缓冲 Double Buffering**），配置 `O_DIRECT` 可直接绕过 Page Cache。

### 2.3 Ext4 磁盘布局与 WAL（`data=ordered`）如何防止半截毁盘

```mermaid
flowchart TD
    subgraph DISK["磁盘分区物理布局 (Block Group)"]
        SB["Superblock\n魔数与块总数"] --> IB["Inode Bitmap\n1 bit / inode"]
        IB --> DB["Data Bitmap\n1 bit / block"]
        DB --> IT["Inode Table\n固定大小数组"]
        IT --> DBL["Data Blocks\n文件内容与目录项"]
    end
    subgraph INODE["inode #42 元数据结构"]
        META["mode: -rw-r--r--\nsize: 120 KB\nnlink: 2 (硬链接计数)"]
        DIR["direct[0..11] -> 4KB Data Block"]
        IND["indirect_1 / Ext4 extents -> 多级块树"]
    end
    IT -.->|"定位到"| INODE
```

往文件末尾追加 4KB 新数据时，磁盘上**必须同时修改三处分散位置**：`Data Block #500`（新数据）、`Data Bitmap`（标为已用）、`inode #108`（大小加 4KB 并记录块号 #500）。如果写到一半断电：
- 若 `inode` 先落盘而 `Data Block` 没写完，下次读文件末尾就会读到**上一个已删文件的隐私残余数据（幽灵数据泄露）**；
- 若只写了 `Bitmap` 没写 `inode`，这块空间就永远没人用也回收不掉（**空间泄漏**）。

为了彻底解决半截毁盘，Ext4 默认采用 **`data=ordered` 模式 WAL**，严格分 4 步落盘：
1. **数据优先落盘**：先把 4KB 新数据写进 `Data Block #500` 并等磁盘写完（此时 `inode` 还没改，旧文件完好无损）。
2. **顺序写 Journal 事务**：把 `TxB`（事务头）+ 修改后的 `Bitmap` 和 `inode` 物理镜像块顺序追加到连续日志区。
3. **硬件刷盘提交**：发送刷盘指令确保带校验和的 `TxE`（提交尾块）落盘——只要 `TxE` 落盘，事务逻辑上就**永久提交**。
4. **异步 Checkpoint**：后台慢慢把日志里的 `Bitmap` `inode` 覆盖回主分区原位。断电重启时，内核只检查 Journal：**有完整 `TxE` 就幂等重放一遍，缺 `TxE` 就整笔丢弃**，几秒钟恢复如初。

| 方案 模式 | 写日志内容 | 写入放大 | 崩溃安全性 | 典型场景 |
| :--- | :--- | :--- | :--- | :--- |
| **`fsck`（无日志）** | 无 | `1x` | 开机扫盘极慢（TB 级需数小时） | 远古 Ext2、极简嵌入式 |
| **Ext4 `data=journal`** | 元数据 + 数据全写日志 | `2x`（最慢） | 最高（数据和元数据绝对原子） | 极少数高敏小文件 |
| **Ext4 `data=ordered`（默认）** | 先写数据块，再记元数据日志 | `~1.1x` | 高（不会出现指向垃圾数据的 inode） | 绝大多数 Linux 服务器 |
| **Ext4 `data=writeback`** | 只记元数据日志，不管数据顺序 | `~1.05x` | 中（断电可能读到旧残余数据） | 追求极速且上层自带校验 |
| **CoW 文件系统（ZFS Btrfs）** | 不原地覆盖，写新块后切根指针 | `1x` + 碎片 | 极高（天然秒级快照） | 企业存储与容器镜像层 |

> [!note]- 🔎 进阶拓展：硬件磁盘缓存欺骗与数据库组提交（Group Commit）
> 1. **磁盘内部缓存欺骗**：商用 SSD/HDD 内部自带易失性 DRAM Write Cache，收到写请求就提前给 OS 报“完成”；必须由 OS 发送 `REQ_FUA / FLUSH` 硬件屏障指令，才能把驱动器缓存真正强刷进 NAND 闪存介质。
> 2. **Group Commit（组提交）**：单次硬件 Flush 耗时数百微秒，若 1000 个并发事务各刷一次每秒最多 2000 TPS；RocksDB MySQL 会把同时到达的一批事务日志合并在内存里，由一个 Leader 线程调一次 `write + fdatasync` 批量落盘，吞吐直接翻 20~50 倍。

---

## 本章用到的头文件、系统调用与命令参数拆解

> 基础接口与命令参数可参阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `open` `write` `lseek` `close`（`<fcntl.h>` `<unistd.h>`，Linux POSIX）

- `open(path, flags, mode)`：返回非负 `fd`，失败 `-1` 并置 `errno`（**判错须写 `fd < 0`**）。含 `O_CREAT` 时必传第 3 参数权限（如 `0644`）；`O_RDONLY` `O_DIRECTORY` 用于打开目录做 `fsync`，`O_DIRECT` 绕过 Page Cache。Windows 近似 `_open`。
- `write(fd, buf, count)`：只拷进内核 Page Cache（不代表已落盘）；可能短写或被 `EINTR` 打断，工程写入需封装 `write_all`。
- `lseek(fd, offset, whence)`：移动打开文件描述偏移量（管道与 Socket 不支持，返 `ESPIPE`）。
- `close(fd)`：释放 `fd` 槽位；遇到 `EINTR` 切勿盲目重试。

### `fsync` vs `fdatasync` 与 `rename` `unlink` `stat`

- `fsync(fd)` 刷脏数据 + 全量元数据（含 `mtime`）；`fdatasync(fd)` 仅刷数据 + 读回必需元数据（固定大小的 WAL 延迟更低，高并发需配 Group Commit）。
- `rename(oldpath, newpath)`（`<stdio.h>`）：**同文件系统内**原子切换目录项指向新 `inode`（跨挂载点报 `EXDEV`）。崩溃安全四步法：写 `.tmp` → `fsync(file)` → `rename` → `fsync(父目录)`。
- `unlink(path)`：删目录项使 `i_nlink` 减 1（仅 `i_nlink==0 && i_count==0` 才释放磁盘块）。
- `stat(path, &st)`（`<sys/stat.h>`）：读 `st.st_ino` 等元数据；符号链接本身用 `lstat()`，已打开 `fd` 用 `fstat()`。

### 辅助工具函数

`clock_gettime(CLOCK_MONOTONIC, &ts)` 测微秒耗时；`memset(ptr, val, n)` 按字节填充缓冲（不可用于把 `int[]` 设为非 `0` `-1` 值）；`uint64_t` 存时间戳。

### 本章文件系统与追踪命令

- `mkdir -p ~/cs-lab/os07-wal && cd ~/cs-lab/os07-wal`：创建并进入目录。
- `ln a.txt b.txt` 与 `ln -s a.txt c.txt`：前者创建**硬链接**（共享 inode），后者创建**软链接**（独立 inode 存路径）。
- `stat -c "%n -> inode=%i links=%h type=%F" a.txt b.txt c.txt`：GNU `stat` 自定义输出文件名、inode 号、硬链接数与文件类型。
- `rm a.txt && cat b.txt && cat c.txt`：验证硬链接仍可读、软链接变死链。
- `strace -e trace=openat,write,fsync,rename ./exp3_atomic_rename` 配合 `2>&1` 与管道 `grep -E "cfg\.json|fsync|\."`：`2>&1` 将 `strace` 的 `stderr` 合并到 `stdout` 以便过滤。
- `df -h` `du -sh *` 与 `lsof` 配合管道 `grep deleted`：排查已 `rm` 但未 `close` 的占盘进程。

---

## 三、动手实践：分步拆解与可运行实验

下面拆成 **3 个独立小实验**：先用命令实操透视 `inode` 与硬 软链接 $\rightarrow$ 再用程序对比缓冲写、`fsync` 与 `fdatasync` $\rightarrow$ 最后实测四步原子文件替换并用 `strace` 看系统调用路径。

### 步骤 1：创建独立实验工作目录

```bash
mkdir -p ~/cs-lab/os07-wal && cd ~/cs-lab/os07-wal
```

- **命令解释**：`mkdir -p` 递归创建目录，`&& cd` 进入工作区。

### 实验 1：用 `ln` 与 `stat` 实操透视硬链接、软链接与 `inode`

#### 1. 生成原文件并分别建立硬链接和软链接

```bash
echo "hello wal" > a.txt && ln a.txt b.txt && ln -s a.txt c.txt
```

- **参数与符号解释**：
  - `ln a.txt b.txt`：不加 `-s` 表示创建**硬链接** `b.txt`，直接复用 `a.txt` 的 `inode`。
  - `ln -s a.txt c.txt`：`-s`（symbolic）表示创建**软链接（符号链接）** `c.txt`，分配新 `inode` 只存 `"a.txt"` 路径文本。

#### 2. 用 `stat` 精准透视三个文件的 `inode` 号与引用计数

```bash
stat -c "%n -> inode=%i links=%h type=%F" a.txt b.txt c.txt
```

- **参数逐个解释**：
  - `stat`：直接读取并格式化打印文件的 `struct stat` 元数据（来自 `inode`）。
  - `-c "..."`（format）：自定义输出格式模板，里面每个 `%` 占位符含义如下：
    - `%n`：文件名；`%i`：`inode` 编号；`%h`：硬链接计数（`i_nlink`）；`%F`：文件类型（普通文件 vs 符号链接）。
- **预期输出**：
  ```text
  a.txt -> inode=1310901 links=2 type=regular file
  b.txt -> inode=1310901 links=2 type=regular file
  c.txt -> inode=1310902 links=1 type=symbolic link
  ```
- **关键字段怎么看**：`a.txt` 和 `b.txt` 的 `inode` 完全相同（`1310901`）且 `links=2`；`c.txt` 是独立 `inode`（`1310902`），类型为 `symbolic link`。

#### 3. 删掉原文件 `a.txt`，验证硬链接无损而软链接悬空

```bash
rm a.txt && cat b.txt && cat c.txt
```

- **预期输出**：`cat b.txt` 依然正常输出 `hello wal`（因为 `links` 仅从 `2` 降为 `1`）；而 `cat c.txt` 会报错 `No such file or directory`（软链接变成悬空死链）。

---

### 实验 2：实测 Page Cache、`fsync` 与 `fdatasync` 的延迟代差

#### 1. 编写刷盘性能对比源码 `exp2_pagecache_fsync.c`

分别测试 200 次 4KB 写入在纯缓冲写、`fsync`、预分配 `fdatasync` 三种模式下的单次平均微秒耗时。

```bash
cat << 'EOF' > exp2_pagecache_fsync.c
#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <fcntl.h>
#include <unistd.h>
#include <time.h>

static uint64_t now_us(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000ULL + (uint64_t)ts.tv_nsec / 1000ULL;
}

int main(void) {
    char buf[4096];
    memset(buf, 'X', sizeof(buf));
    const int N = 200;

    // 1. 纯 Page Cache 缓冲写（只拷贝进内核内存页就返回）
    int fd1 = open("t_buf.bin", O_WRONLY | O_CREAT | O_TRUNC, 0644);
    uint64_t t0 = now_us();
    for (int i = 0; i < N; i++) write(fd1, buf, sizeof(buf));
    uint64_t t1 = now_us();
    close(fd1);

    // 2. 追加写 + 每次 fsync（强制刷数据 + 变长后的全量 inode 元数据）
    int fd2 = open("t_fsync.bin", O_WRONLY | O_CREAT | O_TRUNC, 0644);
    uint64_t t2 = now_us();
    for (int i = 0; i < N; i++) { write(fd2, buf, sizeof(buf)); fsync(fd2); }
    uint64_t t3 = now_us();
    close(fd2);

    // 3. 预分配文件覆写 + fdatasync（文件大小不变，跳过非关键元数据刷盘）
    int fd3 = open("t_fdata.bin", O_WRONLY | O_CREAT | O_TRUNC, 0644);
    write(fd3, buf, sizeof(buf)); fsync(fd3); // 先预分配确定 i_size
    uint64_t t4 = now_us();
    for (int i = 0; i < N; i++) {
        lseek(fd3, 0, SEEK_SET); // 模拟覆盖写已预分配的 WAL 槽位
        write(fd3, buf, sizeof(buf));
        fdatasync(fd3);
    }
    uint64_t t5 = now_us();
    close(fd3);

    printf("Buffered (PageCache)  : %8.2f us/op\n", (double)(t1 - t0) / N);
    printf("Append + fsync        : %8.2f us/op\n", (double)(t3 - t2) / N);
    printf("Prealloc + fdatasync  : %8.2f us/op\n", (double)(t5 - t4) / N);
    unlink("t_buf.bin"); unlink("t_fsync.bin"); unlink("t_fdata.bin");
    return 0;
}
EOF
```

#### 2. 编译并运行

```bash
gcc -O2 -Wall exp2_pagecache_fsync.c -o exp2_pagecache_fsync && ./exp2_pagecache_fsync
```

- **预期终端输出**（取决于本地 SSD WSL2 盘性能）：
  ```text
  Buffered (PageCache)  :     2.40 us/op
  Append + fsync        :   420.50 us/op
  Prealloc + fdatasync  :   290.15 us/op
  ```
- **关键字段怎么看**：纯 Page Cache 只要 **~2 微秒**，因为根本没碰磁盘；而真落盘的 `fsync` 慢了上百倍；预先固定大小改用 `fdatasync` 省去不必要元数据刷盘，稳定快于 `fsync`。

---

### 实验 3：崩溃安全文件更新四步法 + `strace` 透视系统调用

#### 1. 编写四步原子替换源码 `exp3_atomic_rename.c`

演示标准工业界配置更新：**写临时文件 `.tmp` $\rightarrow$ `fsync(fd)` $\rightarrow$ 原子 `rename` $\rightarrow$ `fsync(父目录)`**，并观察切换前后的 `inode` 变化。

```bash
cat << 'EOF' > exp3_atomic_rename.c
#include <stdio.h>
#include <fcntl.h>
#include <unistd.h>
#include <sys/stat.h>

static void atomic_save(const char *target, const char *tmp, const char *data, size_t len) {
    int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    write(fd, data, len);
    fsync(fd); // 1. 必须先让新文件数据与 inode 落盘！否则 rename 后断电会指向空文件
    close(fd);

    rename(tmp, target); // 2. POSIX 保证同文件系统内原子切换目录项指向的新 inode

    int dfd = open(".", O_RDONLY | O_DIRECTORY); // 3. 刷父目录 dentry，防目录项回滚
    if (dfd >= 0) { fsync(dfd); close(dfd); }
}

int main(void) {
    struct stat st1, st2;
    atomic_save("cfg.json", "cfg.json.tmp", "{\"v\":1}\n", 8);
    stat("cfg.json", &st1);
    atomic_save("cfg.json", "cfg.json.tmp", "{\"v\":2}\n", 8);
    stat("cfg.json", &st2);
    printf("Atomic replace: old inode=%lu -> new inode=%lu\n",
           (unsigned long)st1.st_ino, (unsigned long)st2.st_ino);
    unlink("cfg.json");
    return 0;
}
EOF
```

#### 2. 编译程序

```bash
gcc -O2 -Wall exp3_atomic_rename.c -o exp3_atomic_rename
```

#### 3. 用 `strace` 跟踪并验证四步系统调用轨迹

```bash
strace -e trace=openat,write,fsync,rename ./exp3_atomic_rename 2>&1 | grep -E "cfg\.json|fsync|\."
```

- **参数逐个解释**：
  - `strace`：跟踪进程发给内核的所有系统调用。
  - `-e trace=openat,write,fsync,rename`：只过滤显示我们关心的文件操作相关系统调用（屏蔽加载动态库等杂音）。
  - `2>&1`：因为 `strace` 默认把跟踪日志打到标准错误 `stderr (2)`，需合并到 `stdout (1)` 才能交给管道 `|` 过滤。
  - `grep -E "..."`：使用扩展正则 `-E` 只保留含 `cfg.json`、`fsync` 或当前目录 `.` 的关键调用行。
- **预期输出**：你会清晰看到 `openat("cfg.json.tmp")` $\rightarrow$ `write` $\rightarrow$ `fsync` $\rightarrow$ `rename("cfg.json.tmp", "cfg.json")` $\rightarrow$ `openat(".")` $\rightarrow$ `fsync`，以及程序最后打印的 `old inode -> new inode` 无缝切换！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：原地 `O_TRUNC` 覆写配置文件，崩溃或断电变 0 字节

```diff
- // ❌ 错误：O_TRUNC 瞬间清空旧文件，写入途中被杀或断电直接得到空/残缺文件
- int fd = open("state.dat", O_WRONLY | O_CREAT | O_TRUNC, 0644);
- write(fd, data, len);
- close(fd);
+ // ✅ 正确：同目录写 .tmp -> fsync(file) -> 原子 rename -> fsync(父目录)
+ int fd = open("state.dat.tmp", O_WRONLY | O_CREAT | O_TRUNC, 0644);
+ write(fd, data, len);
+ fsync(fd); close(fd);
+ rename("state.dat.tmp", "state.dat");
+ int dfd = open(".", O_RDONLY | O_DIRECTORY);
+ fsync(dfd); close(dfd);
```
**原因**：只有**同文件系统内**的 `rename()` 才具备原子切换 `inode` 的保证；切忌把临时文件放 `/tmp` 再 `rename` 到 `/var`，跨挂载点会直接报错 `EXDEV`。

### 4.2 踩坑 2：坑位 2：高并发每笔业务各自调 `fsync()`，把吞吐锁死在硬件 Flush 次数

```diff
  // 事务提交路径
- write(wal_fd, &tx_record, sizeof(tx_record));
- fsync(wal_fd); // ❌ 错误：每条 100B 日志触发一次磁盘 Flush，并发吞吐被锁死
+ // ✅ 正确：多请求写入内存环由 Leader 合并一批，一次 write + 一次 fdatasync 落盘
+ group_commit_append_and_wait(&tx_record, sizeof(tx_record));
```
**原因**：单次硬件 Flush Cache 耗时数百微秒且伴随严重写放大；数据库均靠 Group Commit 合并刷盘把并发吞吐提升数十倍。

### 4.3 踩坑 3：坑位 3：直接裸调一次 `write()` 假定能写完整个大缓冲区

```diff
- write(fd, buf, big_len); // ❌ 错误：信号中断 (EINTR) 或磁盘/管道满会导致部分写入 (Short Write)
+ // ✅ 正确：循环推进指针直到 left == 0，遇到 EINTR 自动重试
+ while (left > 0) {
+     ssize_t n = write(fd, p, left);
+     if (n < 0) { if (errno == EINTR) continue; return -1; }
+     p += n; left -= (size_t)n;
+ }
```
**原因**：POSIX 允许 `write()` 在返回正数时只写入了部分字节，或者因收到信号返回 `-1` 且 `errno == EINTR`；工程稳健写法必须封装 `write_all` 循环兜底。

---

## 五、自测与面试追问

1. 为什么硬链接（Hard Link）既不能跨文件系统，也不能链接到目录，而软链接（Symlink）都可以？
2. `fsync()` 和 `fdatasync()` 有什么区别？为什么 Redis AOF 和 RocksDB WAL 更偏爱 `fdatasync()`？
3. 线上 `df -h` 显示磁盘 100% 满了，但 `du -sh *` 加起来只有 20%，通常是什么原因，怎么处理？

> [!tip]- 💡 点击查看解析
> **1. 硬链接的限制原因**
> - **不能跨分区**：硬链接在目录项里记录 `<文件名, inode 号>`，而 `inode` 号只在单个文件系统分区内唯一。
> - **不能连目录**：若允许目录硬链接，目录树会变成带环有向图，导致 `find` `du` 死循环且引用计数永久 $\ge 1$ 无法回收。
> - **软链接**：独立 `inode`，内容只存路径文本，按路径解析所以无上述限制（内核靠最大递归深度防环）。
>
> **2. `fsync` vs `fdatasync`**
> - **`fsync(fd)`**：刷数据块 + **全部元数据**（含 `mtime` `atime` 等），哪怕文件大小不变也会多刷一次 inode。
> - **`fdatasync(fd)`**：只刷数据块 + **读回数据必需的元数据**（如 `i_size` 变大时）。对于预先 `fallocate` 固定大小的 WAL 文件，可省去非必要元数据落盘，延迟显著更低。
>
> **3. `df` 满但 `du` 很小的排查（已删未释放文件）**
> - 磁盘释放条件是 `i_nlink == 0` **且** `i_count == 0`。运维 `rm` 删了正在狂写日志的文件名（`i_nlink=0`，`du` 沿目录找不到），但服务进程仍握着 FD（`i_count > 0`），空间不释放。
> - 用 `lsof | grep deleted` 找出进程，优雅重启 切日志，或向 `/proc/<pid>/fd/<fd>` 重定向空字符截断释放空间。

---

## 六、本课通关打卡

- [ ] 我能讲清 `super_block`、`inode`、`dentry`、`file` 四大对象的职责，以及 `i_nlink == 0 && i_count == 0` 双零释放规则。
- [ ] 我已分别完成实验 1~3，亲眼验证了硬 软链接的 `inode` 差异、`fsync` vs `fdatasync` 耗时差以及 `strace` 下的四步原子替换链路。
- [ ] 我记住了崩溃安全替换四步法（同目录 `.tmp` $\rightarrow$ `fsync` $\rightarrow$ `rename` $\rightarrow$ `fsync` 目录）、`write_all` 循环和 `lsof | grep deleted` 排障套路。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] Linux 为什么要在应用层和具体文件系统（如 Ext4 XFS）之间加一层 VFS（虚拟文件系统）？它的四个核心数据结构分别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：VFS 向上提供统一的 `open` `read` `write` 接口，向下适配各种底层文件系统；四个核心结构是 `super_block`、`inode`、`dentry`、`file`。
> - **原理解释**：`super_block` 描述一个已挂载的整个文件系统全局信息；`inode` 描述单个文件的元数据与数据块位置；`dentry` 缓存“目录名 文件名 → `inode`”映射以加速路径查找；`file` 代表某个进程打开的一次文件实例，记录读写偏移量 `offset` 与打开标志（如 `O_RDONLY`）。
> - **常见误区**：以为多个进程同时 `open` 同一个文件会共享同一个读写偏移量 `offset`——实际上每个独立 `open` 都有自己的 `file` 对象，只有 `fork` 或 `dup` 出来的 `fd` 才共享它。

### 2. [基础必答] `inode` 里存了文件的哪些元数据？它为什么不包含文件名？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`inode` 存文件大小、权限、属主属组、时间戳、硬链接计数和数据块指针等定长元数据；文件名存在“目录的数据块”里，便于定长管理和支持硬链接。
> - **原理解释**：文件名长度可变，如果硬塞进 `inode` 会破坏定长索引数组的快速寻址；把文件名和 `inode` 解耦后，多个不同的目录项（即多个文件名）可以同时指向同一个 `inode` 编号，自然实现了硬链接和原子 `rename` 替换。
> - **常见误区**：以为修改文件名（`mv` 同分区）需要修改文件本身的数据块或 `inode` 内容——其实只需改动所属目录项里的映射。

### 3. [机制追问] `df -h` 显示磁盘还有大量剩余空间，但创建新文件却报 `No space left on device`，可能是什么原因？怎么排查？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：通常是磁盘分区的 `inode` 数量被海量小文件耗尽了，而不是数据块（Data Block）用完了；用 `df -i` 命令可以查看各分区的 `inode` 使用率。
> - **原理解释**：`df -h`（以人类可读单位显示容量）只展示块空间剩余情况；每个新建文件都必须占用 1 个 `inode`，如果有几百万个几十字节的日志或缓存小文件，数据块只用了一点点就会把 `inode` 池填满。此时往已有大文件里追加写入反而可能成功。
> - **常见误区**：遇到 `No space left on device` 只盯着找最大文件删除，忽略了可能是某个隐藏目录里堆满了海量小文件。

### 4. [机制追问] 从用户调用 `write()` 到数据真正落到磁盘，内核经过了 Page Cache 的哪些关键步骤？如果断电会怎样？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：默认缓冲 I/O 下，`write()`（`<unistd.h>`）只是把数据拷贝进内核内存的 Page Cache 并标记为“脏页”就立刻返回；内核后台线程随后异步刷盘，若在刷盘前突然断电则数据会丢失。
> - **原理解释**：如果只是用户态进程崩溃（如段错误），数据已安全躺在内核 Page Cache 里，不会丢失；但整机断电会清空易失性内存。因此数据库 WAL 或重要配置必须显式调用 `fsync(fd)`（数据+元数据落盘）或 `fdatasync(fd)`（仅数据与必要元数据落盘）才能确保崩溃一致性。
> - **常见误区**：以为 `write()` 和 `close()` 都返回了 `0`，数据就已经稳妥地写进硬盘磁性介质或闪存颗粒了。

### 5. [易混辨析] 硬链接和软链接删除源文件后各自的表现有什么不同？为什么 Linux 只有当 `i_nlink` 和 `i_count` 都归零时才真正回收文件数据块？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：删源文件后，硬链接依然能正常读写（只是 `i_nlink` 减 1），软链接则变成失效的断链；只有磁盘硬链接数 `i_nlink` 与内存打开引用数 `i_count` 同时归零，内核才会释放数据块。
> - **原理解释**：硬链接和原文件平起平坐指向同一 `inode`；软链接是独立文件，里面只存目标路径字符串，原路径没了自然找不到。内核保留“双零释放”规则，是为了避免正在读写该文件的进程突然踩到已被别人分配复用的空块，这也是为何 `rm` 掉大日志后若进程没重启，`df -h` 仍显示空间没回来。
> - **常见误区**：以为执行 `rm` 成功后磁盘空间一定会立刻释放。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS-06_死锁四大条件与锁序破环防线]]
- **下一课**：[[OS1K-01_RISC-V特权级与QEMU_OpenSBI启动]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: OS1K-10
title: USTAR 文件系统挂载与交互式 Shell
aliases:
  - OS1K-10
  - USTAR文件系统实现
  - 交互式Shell与千行OS收官
module: 05_操作系统原理与《1000行写一个OS》实战/02_《1000行写一个操作系统》RISC-V实战
source_books:
  - "《Operating System in 1,000 Lines》Ch.15-16 File System & Shell"
  - "《POSIX.1-1988 USTAR Archive Format Specification》"
prerequisites:
  - "[[OS-07_VFS_inode页缓存与WAL崩溃一致性]]"
  - "[[OS1K-09_VirtIO-Blk磁盘驱动与Virtqueue队列]]"
status: todo
estimated_minutes: 45
tags:
  - OS1K
  - USTAR
  - 文件系统
  - Shell
  - RISC-V
  - 完整OS
---

# OS1K-10：USTAR 文件系统挂载与交互式 Shell

> [!abstract] 🧭 本课定位
> 学完本课，你将用不到 100 行代码实现 POSIX USTAR 文件系统挂载与持久化刷盘，并编写运行在 U-Mode 的交互式命令行 Shell，完成从裸机汇编启动到磁盘持久化的千行 OS 终极闭环。
> - **跨课关联**：[[OS1K-08_ecall系统调用分发与sepc加4铁律]] · [[OS-07_VFS_inode页缓存与WAL崩溃一致性]] · [[OS-02_进程API正交设计fork_exec_wait_pipe]]
> - **上一课**：[[OS1K-09_VirtIO-Blk磁盘驱动与Virtqueue队列]] ｜ **下一课**：[[00_学习总控台(MOC)]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在上一课中，我们已经能通过 `read_write_disk(buf, sector, is_write)` 读写任意 512 字节扇区。但如果只停留在扇区层，用户想读一个文件还得在终端里输入“请读取第 3 号扇区的前 23 个字节”——没有文件名、没有文件大小、也没有目录结构，根本无法被人类和应用程序使用。

然而，如果我们在千行 OS 里照搬 Linux 的 Ext2/Ext4 或 FAT32 文件系统，会立刻遇到两个现实难题：
1. **代码量爆炸**：实现超级块（Superblock）、空闲块位图（Bitmap）、Inode 索引树和目录项解析，至少需要 1500~3000 行代码，喧宾夺主。
2. **宿主机造盘与验盘麻烦**：自定义的极简文件系统需要专门写一个宿主机 `mkfs` 格式化工具；而在 macOS 或 Windows WSL2 上直接挂载原始磁盘镜像又需要 root 权限或 loop 设备。

**《1000 行写一个 OS》的绝妙巧思是：“直接借用每台电脑自带的 `tar`（POSIX USTAR 格式）作为磁盘文件系统！”**
- **天然按 512 字节扇区对齐**：`tar` 原本就是为磁带（Tape ARchive）设计的，每个文件由 **1 个 512 字节的文件头（`tar_header`） + 按 512 字节向上补齐的文件数据区** 顺序拼接而成，与磁盘扇区严丝合缝！
- **宿主机一条命令造盘与验盘**：开机前在宿主机用 `tar cf disk.tar --format=ustar *.txt` 就能生成标准磁盘镜像；内核修改文件写回磁盘后，宿主机直接用 `tar xOf disk.tar hello.txt` 就能解压检验。
- **内存缓存 + 全量刷盘策略**：开机时 `fs_init()` 把磁盘扇区全量读入内存解析成 `files[]` 数组；用户修改文件时，`fs_flush()` 重新打包所有文件并重算校验和，一并刷回 VirtIO-Blk 磁盘。

> [!summary] ⚡ 核心结论
> 1. **USTAR 物理布局**：磁盘上顺序排列 `[512B tar_header] + [512B 对齐的文件内容]`，直到遇到 `name[0] == '\0'` 的全零块表示归档结束。
> 2. **八进制 ASCII 跨平台编码**：`tar_header` 中的文件大小 `size[12]` 和校验和 `checksum[8]` 均不存二进制整数，而是存**八进制 ASCII 字符串**（如十进制 `23` 存为 `"00000000027\0"`），彻底消除大小端字节序差异。
> 3. **校验和（Checksum）铁律**：计算 512B 头部校验和时，必须先把 `checksum[8]` 这 8 个字节**视作 8 个空格 `' '`（`0x20`）**，再按 **`(unsigned char)` 无符号字节**累加整个 512B 头部，最后格式化为 6 位八进制字符串。
> 4. **全栈闭环链路**：U-Mode `shell.c` 读取串口输入 → 发起 `ecall (SYS_READFILE / SYS_WRITEFILE)` → S-Mode 内核校验用户指针 → 读写 `files[]` 并触发 `fs_flush()` → 调用 `read_write_disk()` 落盘。

---

## 二、核心原理分步讲透

### 2.1 USTAR 磁盘镜像的 512 字节扇区对齐布局

在 `disk.tar` 中，每个文件不论大小，它的头部和数据块都严格对齐在 512 字节（`0x200`）扇区边界上：

```mermaid
flowchart TB
    H0["扇区 0 (0x0000..0x01FF): File #0 Header (512B)\nname='hello.txt' | mode='000644' | size='00000000027' (八进制27=十进制23)\nchecksum='012345\\0 ' | type='0' | magic='ustar\\0' | version='00'"]
    D0["扇区 1 (0x0200..0x03FF): File #0 Data (512B 对齐)\n前 23 字节为文件内容 'Hello from USTAR disk!\\n' + 后 489 字节全 0 填充"]
    H1["扇区 2 (0x0400..0x05FF): File #1 Header (512B)\n下一个文件的 512B USTAR 头部"]
    D1["扇区 3 (0x0600..): File #1 Data (按 512B 向上对齐)"]
    EOF["归档末尾: 连续 2 个 512B 全零扇区 (检测到 header->name[0] == '\\0' 即停止挂载)"]
    H0 --> D0 --> H1 --> D1 --> EOF
```

为什么 USTAR 头部不直接用 `uint32_t size` 存文件大小，而要用 `char size[12]` 存八进制 ASCII 字符串？
- 1980 年代磁带需要在大端机（如 Sun SPARC）和小端机（如 x86、VAX）之间跨机器交换。如果存二进制整数，不同机器读出来字节序完全相反。
- 存成纯 ASCII 文本（如 `"00000000027\0"`，其中 $2 \times 8^1 + 7 \times 8^0 = 23$ 字节），任何 CPU 按字节顺序读出来都一模一样！因此我们需要写一个 8 行的 `oct2int()` 辅助函数把八进制字符串还原为整数。

### 2.2 `tar_header` 校验和（Checksum）为什么要把自身当成 8 个空格？

当内核修改了文件内容并调用 `fs_flush()` 重新打包写回 `disk.tar` 时，如果随便填一个 `header->checksum`，宿主机执行 `tar xvf disk.tar` 时就会立刻报错 `tar: This does not look like a tar archive` 并拒绝解压。

POSIX USTAR 规范规定的校验和算法分为三步：
1. **假想填空**：在计算 512 字节头部的总和时，`header->checksum[0..7]` 这 8 个字节自己还没算出来。规范规定：**计算时必须把 `checksum[8]` 这一栏当成填满了 8 个 ASCII 空格 `' '`（即 $8 \times 32 = 256$）**。
2. **无符号字节累加**：先把其它字段（`name`、`mode`、`size`、`magic` 等）全部填好（此时 `checksum[8]` 还是全 `0`），然后用初值 `int checksum = ' ' * 8;`，把整个 512 字节头部按 **`(unsigned char)`** 逐字节相加。
3. **八进制回填**：把算出的 `checksum` 整数转成 6 位八进制 ASCII 数字填入 `header->checksum[0..5]`，并在末尾固定写 `header->checksum[6] = '\0'`、`header->checksum[7] = ' '`。

### 2.3 从 U-Mode Shell 输入 `writefile` 到宿主机落盘的全栈时序

```mermaid
sequenceDiagram
    participant SH as "U-Mode Shell (shell.c)"
    participant TRAP as "S-Mode Trap & Syscall (kernel.c)"
    participant FS as "USTAR 文件系统 (fs_lookup / fs_flush)"
    participant BLK as "VirtIO-Blk 驱动 (read_write_disk)"

    SH->>TRAP: "1. 用户敲入 writefile 回车 -> 调用 ecall (a3=SYS_WRITEFILE, a0=文件名, a1=buf, a2=len)"
    TRAP->>TRAP: "2. kernel_entry 保存 31 个寄存器，校验用户指针 a0/a1 落在合法用户区"
    TRAP->>FS: "3. fs_lookup('hello.txt') 找到内存槽位 files[i]"
    FS->>FS: "4. 更新 files[i].data 与 size，调用 fs_flush() 重建 disk[] 镜像与 checksum"
    FS->>BLK: "5. 循环调用 read_write_disk() 将 disk[] 逐扇区 DMA 写入 VirtIO-Blk"
    BLK-->>TRAP: "6. 磁盘落盘完成，设置返回值 f->a0 = len，sepc += 4"
    TRAP-->>SH: "7. sret 返回 U-Mode，Shell 打印下一行提示符 '> '"
```

### 2.4 教学级 USTAR 文件系统 vs 工业级 Ext4 对比

| 对比维度 | 本课 USTAR 内存镜像文件系统 | 工业级磁盘文件系统（Ext4 / XFS） |
| :--- | :--- | :--- |
| **磁盘布局结构** | 顺序线性拼接：`512B Header + 512B 对齐 Data` | 分区 Superblock + 块位图 + Inode 表 + Extent 树 |
| **文件查找复杂度** | 内存数组 `files[FILES_MAX]` 线性扫描 $O(N)$ | 目录项 Dentry 哈希缓存 / B+ 树索引 $O(1) \sim O(\log N)$ |
| **修改单文件代价** | `fs_flush()` 重打包全部文件全盘刷写（写入放大） | Page Cache 标记 4KB 脏页，仅异步刷写变更块与 Inode |
| **断电崩溃一致性** | 刷盘中途断电会损坏 tar 归档结构 | WAL 预写日志（JBD2）保证事务原子性（详见 [[OS-07_VFS_inode页缓存与WAL崩溃一致性]]） |
| **教学与调试优势** | **代码不足 90 行**，宿主机原生 `tar` 命令直接造盘验盘 | 代码数万行，需专用 `mkfs` 与挂载工具 |

> [!note]- 🔎 进阶拓展：千行 OS（OS1K-01 ~ OS1K-10）全书五大支柱总复盘
> 至此，你已经亲手写完了整本《Operating System in 1,000 Lines》！回顾这 10 课，一个五脏俱全的现代操作系统内核其实就建立在五大正交支柱之上：
> 1. **裸机引导与 C 运行时（OS1K-01 ~ 02）**：OpenSBI 固件初始化硬件后跳入 `0x80200000`，`kernel.ld` 排布内存段，`boot()` 清零 `.bss` 并设置栈指针 `sp`，通过 SBI 串口打印出第一行 `printf`。
> 2. **异常陷入与上下文现场（OS1K-03 ~ 04）**：设置 `stvec` 入口，在 `kernel_entry` 中借助 `sscratch` 巧妙交换用户栈与内核栈，把 31 个通用寄存器完整压入 `struct trap_frame`。
> 3. **物理内存与 Sv32 虚拟页表（OS1K-05 ~ 07）**：用 Bump Allocator 分配 4KB 物理页，构建 RISC-V Sv32 两级页表实现地址空间隔离，并用 `llvm-objcopy` 嵌入用户程序、通过 `sret` 降权进入 U-Mode。
> 4. **多进程调度与系统调用（OS1K-06 & 08）**：每个进程拥有独立 PCB、内核栈与页表，`switch_context` 切换 13 个被调用者保存寄存器实现协程级进程切换；U-Mode 执行 `ecall` 陷入内核，`handle_syscall` 处理后严格执行 `sepc += 4` 返回。
> 5. **块设备驱动、文件系统与 Shell（OS1K-09 ~ 10）**：通过 Virtqueue 共享内存环与 DMA 驱动 VirtIO-Blk 磁盘，在上面挂载 USTAR 文件系统，最终由运行在 U-Mode 的交互式 Shell 完成人机交互。

---

## 三、动手实践：分步拆解与可运行实验

我们将本课代码拆解为 **4 个核心模块**（数据结构与八进制解析 → 开机挂载 `fs_init` → 刷盘持久化 `fs_flush` → 系统调用与 U-Mode Shell），逐块讲清原理后再分步执行编译与验盘。

### 3.1 代码模块分步拆解

#### 模块 1：USTAR 512 字节头部定义与八进制转换函数（写入 `kernel.h` / `kernel.c`）

`struct tar_header` 必须严格按照 POSIX.1-1988 规范的字节偏移定义，总大小恰好为 512 字节。末尾的 `char data[]` 是 C99 **柔性数组成员（Flexible Array Member）**，它本身占 0 字节，但能让我们直接用 `header->data` 访问紧跟在 512B 头部后面的文件内容：

```c
#define FILES_MAX      2
#define DISK_MAX_SIZE  align_up(sizeof(struct file) * FILES_MAX, SECTOR_SIZE)
#define SYS_READFILE   4
#define SYS_WRITEFILE  5

// POSIX USTAR 512 字节标准头（所有数字字段均为八进制 ASCII 字符串）
struct tar_header {
    char name[100];     // [0..99]    文件名（以 '\0' 结尾）
    char mode[8];       // [100..107] 文件权限八进制字符串（如 "000644"）
    char uid[8];        // [108..115] 用户 ID
    char gid[8];        // [116..123] 组 ID
    char size[12];      // [124..135] 文件字节大小（11 位八进制 ASCII + '\0'）
    char mtime[12];     // [136..147] 修改时间戳
    char checksum[8];   // [148..155] 512B 头部无符号字节累加校验和
    char type;          // [156]      文件类型：'0' 或 '\0' 代表普通文件
    char linkname[100]; // [157..256] 硬链接/软链接目标名
    char magic[6];      // [257..262] USTAR 魔数，固定为 "ustar\0"
    char version[2];    // [263..264] 版本号 "00"
    char uname[32];     // [265..296] 所有者用户名
    char gname[32];     // [297..328] 所有者组名
    char devmajor[8];   // [329..336] 主设备号
    char devminor[8];   // [337..344] 次设备号
    char prefix[155];   // [345..499] 路径前缀
    char padding[12];   // [500..511] 末尾对齐填充，凑满 512 字节
    char data[];        // [512..]    柔性数组：紧接在头部之后的第一个数据扇区起始处
} __attribute__((packed));

// 内核内存中的文件缓存槽位
struct file {
    bool in_use;        // 该文件槽位是否有效
    char name[100];     // 文件名
    char data[1024];    // 文件内容缓冲区（教学简化上限为 1024 字节）
    size_t size;        // 实际有效字节数
};

static struct file files[FILES_MAX];
static uint8_t disk[DISK_MAX_SIZE];

// 将 USTAR 头部中的八进制 ASCII 字符串（如 "00000000027"）转为十进制 int (23)
static int oct2int(char *oct, int len) {
    int dec = 0;
    for (int i = 0; i < len; i++) {
        if (oct[i] < '0' || oct[i] > '7') break;
        dec = dec * 8 + (oct[i] - '0');
    }
    return dec;
}
```

#### 模块 2：开机挂载 `fs_init()` —— 逐扇区读盘与线性跨步解析

开机时，`fs_init()` 先把 VirtIO-Blk 磁盘扇区读入 `disk[]` 缓冲区，然后用游标 `off` 从 `0` 开始按 `align_up(512 + filesz, 512)` 跨步跳向下一个文件头：

```c
void fs_init(void) {
    // 1. 将磁盘镜像按扇区全量读入内存缓冲区 disk[]
    for (unsigned sector = 0; sector < sizeof(disk) / SECTOR_SIZE; sector++) {
        read_write_disk(&disk[sector * SECTOR_SIZE], sector, 0 /* read */);
    }

    // 2. 用偏移游标 off 依次解析每个文件的 tar_header
    unsigned off = 0;
    for (int i = 0; i < FILES_MAX; i++) {
        struct tar_header *header = (struct tar_header *)&disk[off];
        // 遇到空文件名（全零扇区）代表 tar 归档结束
        if (header->name[0] == '\0') break;

        // 校验 "ustar" 魔数，防止挂载了损坏或非 USTAR 格式的镜像
        if (strcmp(header->magic, "ustar") != 0) {
            PANIC("invalid tar header: magic=\"%s\"", header->magic);
        }

        int filesz = oct2int(header->size, sizeof(header->size));
        struct file *file = &files[i];
        file->in_use = true;
        memcpy(file->name, header->name, sizeof(file->name) - 1);
        file->name[sizeof(file->name) - 1] = '\0';

        // 有界拷贝文件内容，防止超大文件写穿 file->data[1024]
        size_t copy_sz = (size_t)filesz < sizeof(file->data) ? (size_t)filesz : sizeof(file->data);
        memcpy(file->data, header->data, copy_sz);
        file->size = copy_sz;
        printf("file: %s, size=%d\n", file->name, (int)file->size);

        // 关键跨步：下一个文件头位于 (512B 头部 + filesz 数据) 向上对齐到 512B 的位置
        off += align_up(sizeof(struct tar_header) + (unsigned)filesz, SECTOR_SIZE);
    }
}
```

#### 模块 3：持久化刷盘 `fs_flush()` —— 八进制反编码与 Checksum 校验和生成

当用户进程通过 `writefile` 修改了内存中的 `files[i]` 后，`fs_flush()` 会清空 `disk[]`，重新构建合法的 USTAR 头部与校验和，并逐扇区写回 VirtIO-Blk：

```c
void fs_flush(void) {
    memset(disk, 0, sizeof(disk));
    unsigned off = 0;
    for (int file_i = 0; file_i < FILES_MAX; file_i++) {
        struct file *file = &files[file_i];
        if (!file->in_use) continue;

        struct tar_header *header = (struct tar_header *)&disk[off];
        memset(header, 0, sizeof(*header));
        memcpy(header->name, file->name, sizeof(header->name) - 1);
        memcpy(header->mode, "000644", 7);
        memcpy(header->magic, "ustar", 6);
        memcpy(header->version, "00", 2);
        header->type = '0';

        // 1. 将十进制 file->size 从右向左逆序转成 11 位八进制 ASCII 字符串（末位留 '\0'）
        int filesz = (int)file->size;
        for (int i = (int)sizeof(header->size) - 1; i > 0; i--) {
            header->size[i - 1] = (char)((filesz % 8) + '0');
            filesz /= 8;
        }

        // 2. 计算 512B 头部校验和：先把 checksum[8] 视作 8 个空格 ' ' (8 * 32 = 256)
        int checksum = ' ' * (int)sizeof(header->checksum);
        for (unsigned i = 0; i < sizeof(struct tar_header); i++) {
            // 铁律：必须强转为 (unsigned char)，防止 >127 的字节符号扩展为负数！
            checksum += (unsigned char)disk[off + i];
        }
        for (int i = 5; i >= 0; i--) {
            header->checksum[i] = (char)((checksum % 8) + '0');
            checksum /= 8;
        }
        header->checksum[6] = '\0';
        header->checksum[7] = ' ';

        // 3. 拷贝文件数据并推进游标到下一个 512 字节扇区边界
        memcpy(header->data, file->data, file->size);
        off += align_up(sizeof(struct tar_header) + (unsigned)file->size, SECTOR_SIZE);
    }

    // 4. 将打包好的 disk[] 缓冲区逐扇区写入 VirtIO-Blk 磁盘
    for (unsigned sector = 0; sector < sizeof(disk) / SECTOR_SIZE; sector++) {
        read_write_disk(&disk[sector * SECTOR_SIZE], sector, 1 /* write */);
    }
    printf("wrote %d bytes to disk\n", (int)sizeof(disk));
}
```

#### 模块 4：文件读写系统调用分发与 U-Mode 交互式 `shell.c`

首先在 `kernel.c` 中补充 `fs_lookup` 和 `handle_syscall` 的 `SYS_READFILE` / `SYS_WRITEFILE` 分支：

```c
struct file *fs_lookup(const char *filename) {
    for (int i = 0; i < FILES_MAX; i++) {
        if (files[i].in_use && strcmp(files[i].name, filename) == 0) {
            return &files[i];
        }
    }
    return NULL;
}

// 在 handle_syscall(struct trap_frame *f) 的 switch (f->a3) 中新增：
case SYS_READFILE:
case SYS_WRITEFILE: {
    const char *filename = (const char *)f->a0;
    char *buf            = (char *)f->a1;
    int len              = (int)f->a2;
    struct file *file    = fs_lookup(filename);
    if (!file) {
        printf("file not found: %s\n", filename);
        f->a0 = (uint32_t)-1;
        break;
    }
    if (len > (int)sizeof(file->data)) len = (int)sizeof(file->data);

    if (f->a3 == SYS_WRITEFILE) {
        memcpy(file->data, buf, (size_t)len);
        file->size = (size_t)len;
        fs_flush(); // 写文件后立即持久化落盘
    } else {
        if (len > (int)file->size) len = (int)file->size;
        memcpy(buf, file->data, (size_t)len);
    }
    f->a0 = (uint32_t)len;
    break;
}
```

同时别忘了在 `kernel_main(void)` 中按顺序初始化磁盘和文件系统：
```c
// 在 kernel_main() 中启动第一个用户进程前调用：
virtio_blk_init();
fs_init();
```

最后是运行在用户态（U-Mode）的完整 `shell.c`（包含串口 `\r` 回车识别、退格删除回显与四大内置命令）：

```c
// 文件名：shell.c（运行在 U-Mode 特权级）
#include "user.h"

int readfile(const char *filename, char *buf, int len) {
    return syscall(4 /* SYS_READFILE */, (int)filename, (int)buf, len);
}

int writefile(const char *filename, const char *buf, int len) {
    return syscall(5 /* SYS_WRITEFILE */, (int)filename, (int)buf, len);
}

void main(void) {
    while (1) {
prompt:
        printf("> ");
        char cmdline[128];
        for (int i = 0;;) {
            char ch = (char)getchar();
            // QEMU 串口在按下回车键时默认发送 '\r' (Carriage Return, 0x0d)
            if (ch == '\r' || ch == '\n') {
                printf("\n");
                cmdline[i] = '\0';
                break;
            } else if ((ch == '\b' || ch == 0x7f) && i > 0) {
                // 处理退格键：游标回退 1 位，屏幕输出 "\b \b" 擦除最后一个字符
                i--;
                printf("\b \b");
                continue;
            } else if (ch == '\b' || ch == 0x7f) {
                continue;
            }

            putchar(ch); // 串口默认不自动回显，需由 Shell 主动调用 putchar 回显字符
            if (i >= (int)sizeof(cmdline) - 1) {
                printf("\ncommand line too long\n");
                goto prompt;
            }
            cmdline[i++] = ch;
        }

        if (strcmp(cmdline, "hello") == 0) {
            printf("Hello world from shell!\n");
        } else if (strcmp(cmdline, "exit") == 0) {
            exit();
        } else if (strcmp(cmdline, "readfile") == 0) {
            char buf[128];
            // 传入 sizeof(buf) - 1，为末尾的 '\0' 预留 1 字节安全空间
            int len = readfile("hello.txt", buf, sizeof(buf) - 1);
            if (len >= 0) {
                buf[len] = '\0';
                printf("%s\n", buf);
            }
        } else if (strcmp(cmdline, "writefile") == 0) {
            writefile("hello.txt", "Hello from shell!\n", 18);
        } else if (cmdline[0] != '\0') {
            printf("unknown command: %s\n", cmdline);
        }
    }
}
```

### 3.2 分步命令拆解：从打包 USTAR 磁盘到全栈交互验盘

我们把构建和验证拆成 4 个独立步骤，每一步单独运行并检查结果：

#### 步骤 1：创建测试文件并用 `tar` 打包生成标准 USTAR 磁盘镜像

**这一步干什么**：在 `disk/` 子目录下创建初始 `hello.txt`，并用 POSIX USTAR 标准格式打包为 `disk.tar`。

```bash
mkdir -p ~/cs-lab/os1k-10/disk && cd ~/cs-lab/os1k-10
echo "Hello from USTAR disk!" > disk/hello.txt
(cd disk && COPYFILE_DISABLE=1 tar cf ../disk.tar --format=ustar *.txt)
```

- **参数与符号逐个解释**：
  - `COPYFILE_DISABLE=1`（**macOS 用户必加**）：禁止 macOS 的 BSD `tar` 把 Finder 扩展属性打包成隐藏的 `._hello.txt` 文件（否则会白白占掉 `files[0]` 槽位）。在 Linux 上加该环境变量也完全兼容。
  - `tar cf ../disk.tar --format=ustar *.txt`：`c` 表示创建归档，`f ../disk.tar` 指定输出文件名，`--format=ustar` 强制使用 POSIX.1-1988 标准 512B 头部（而不是 GNU 或 PAX 扩展头）。
- **预期输出**：当前目录下生成 `disk.tar`（通常为 10240 字节，即 20 个扇区，因为 `tar` 默认按 10KB 记录块补零对齐）。

#### 步骤 2：编译 U-Mode `shell.c` 并转换为可嵌入内核的目标文件 `shell.bin.o`

**这一步干什么**：将用户态 Shell 编译为独立 ELF，剥离 ELF 头提取纯机器码镜像 `shell.bin`，再包装成可被内核链接器引用的 `.o` 文件。

```bash
clang -std=c11 -O2 -g3 -Wall -Wextra --target=riscv32 -ffreestanding -nostdlib \
  -Wl,-Tuser.ld -Wl,-Map=shell.map -o shell.elf shell.c user.c common.c
llvm-objcopy --set-section-flags .bss=alloc,contents -O binary shell.elf shell.bin
llvm-objcopy -I binary -O elf32-littleriscv shell.bin shell.bin.o
```

- **参数与符号逐个解释**：
  - `-Wl,-Tuser.ld`：使用第 7 课的用户态链接脚本（起始虚拟地址 `USER_BASE = 0x1000000`）。
  - `--set-section-flags .bss=alloc,contents -O binary`：将 `.bss` 未初始化全局变量段显式展开为零字节写入 `shell.bin`，確保内核按页拷贝时 `.bss` 空间已被分配并清零。
  - `-I binary -O elf32-littleriscv`：把纯二进制文件 `shell.bin` 重新封装为 RISC-V 32 位 ELF 目标文件，自动导出 `_binary_shell_bin_start` 和 `_binary_shell_bin_size` 符号供内核 `create_process` 使用。
- **预期输出**：生成 `shell.elf`、`shell.bin` 和 `shell.bin.o`。

#### 步骤 3：编译内核并挂载 `disk.tar` 启动 QEMU 交互测试

**这一步干什么**：将内核与 `shell.bin.o` 链接为 `kernel.elf`，挂载 `disk.tar` 启动虚拟机，并在交互式 Shell 中依次执行 `hello`、`readfile`、`writefile`、`readfile`、`exit`。

```bash
clang -std=c11 -O2 -g3 -Wall -Wextra --target=riscv32 -ffreestanding -nostdlib \
  -Wl,-Tkernel.ld -Wl,-Map=kernel.map -o kernel.elf kernel.c common.c shell.bin.o

qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot \
  -drive id=drive0,file=disk.tar,format=raw,if=none \
  -device virtio-blk-device,drive=drive0,bus=virtio-mmio-bus.0 \
  -kernel kernel.elf
```

- **交互操作与预期输出解读**：
  ```text
  virtio-blk: capacity is 10240 bytes (20 sectors)
  file: hello.txt, size=23
  > hello
  Hello world from shell!
  > readfile
  Hello from USTAR disk!

  > writefile
  wrote 3072 bytes to disk
  > readfile
  Hello from shell!

  > exit
  process 1 exited
  PANIC: kernel.c:xxx: switched to idle process
  ```
  - 开机打印 `file: hello.txt, size=23`：说明 `fs_init()` 成功读取 VirtIO-Blk 并用 `oct2int` 解析出 23 字节文件！
  - 输入 `writefile` 后打印 `wrote 3072 bytes to disk`：说明 `SYS_WRITEFILE` 陷入内核、触发 `fs_flush()` 将新内容与新校验和写回了 `disk.tar`！

#### 步骤 4：在宿主机用原生 `tar` 命令检验内核写回的磁盘镜像

**这一步干什么**：退出 QEMU（`Ctrl+A` 松开按 `X`）后，在宿主机终端直接用标准 `tar` 解读刚才被客户机内核改写过的 `disk.tar`。

```bash
tar tvf disk.tar
tar xOf disk.tar hello.txt
```

- **参数与符号逐个解释**：
  - `tar tvf disk.tar`：`t`（list）列出归档中的文件目录表，`v`（verbose）显示权限、大小（应变为 `18` 字节）和文件名，同时会自动校验 512B 头部的 `checksum` 是否合法。
  - `tar xOf disk.tar hello.txt`：`x`（extract）提取 `hello.txt`，`-O`（to-stdout）不落盘直接把提取出的文件内容打印到宿主机屏幕。
- **预期输出**：
  ```text
  -rw-r--r-- 0/0              18 1970-01-01 08:00 hello.txt
  Hello from shell!
  ```
  宿主机 `tar` 零报错直接解压出 `"Hello from shell!"`，标志着你亲手写的 1000 行操作系统已经实现了与真实世界文件系统的双向互通！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：计算 `checksum` 时未强转为 `(unsigned char)`，遇到非 ASCII 字节校验失败

```diff
  int checksum = ' ' * (int)sizeof(header->checksum);
  for (unsigned i = 0; i < sizeof(struct tar_header); i++) {
-     checksum += disk[off + i];                // ❌ 错误：若使用 char 数组，>127 的字节会变成负数！
+     checksum += (unsigned char)disk[off + i]; // ✅ 正确：严格按 POSIX 规范无符号字节 (0..255) 累加
  }
```

- **详细原因说明**：POSIX USTAR 规范明确规定校验和是 512 个头部字节的**无符号值（0~255）**之和。如果某字段包含 UTF-8 中文或高比特字节（`0x80..0xff`），有符号 `char` 会发生符号扩展变成负数，导致算出的八进制校验和与宿主机 `tar` 不一致。

### 4.2 踩坑 2：坑位 2：`shell.c` 只判断 `ch == '\n'`，导致在 QEMU 里按回车键毫无反应

```diff
  char ch = (char)getchar();
- if (ch == '\n') {                 // ❌ 错误：QEMU 串口按下 Enter 键发送的是 '\r' (0x0d)！
+ if (ch == '\r' || ch == '\n') {   // ✅ 正确：同时兼容串口 CR ('\r') 与换行 LF ('\n')
      printf("\n");
      cmdline[i] = '\0';
      break;
  }
```

- **详细原因说明**：在标准物理串口（UART）和 QEMU `-serial mon:stdio` 原始终端模式下，键盘敲下 Enter 发送的是回车符 `'\r'`（Carriage Return，ASCII 13），而不是宿主操作系统行缓冲转换后的 `'\n'`（Line Feed，ASCII 10）。如果只判断 `'\n'`，回车就会被当成普通字符塞进 `cmdline`，导致光标回到行首把提示符 `> ` 覆盖掉且永远无法执行命令。

### 4.3 踩坑 3：坑位 3：`readfile` 传入满缓冲区长度 `sizeof(buf)`，导致 `buf[len] = '\0'` 栈越界

```diff
  char buf[128];
- int len = readfile("hello.txt", buf, sizeof(buf));     // ❌ 错误：若文件 ≥128B，len=128，下一行写越界！
+ int len = readfile("hello.txt", buf, sizeof(buf) - 1); // ✅ 正确：预留最后 1 字节给字符串终止符 '\0'
  if (len >= 0) {
      buf[len] = '\0';
      printf("%s\n", buf);
  }
```

- **详细原因说明**：内核的 `SYS_READFILE` 语义与 POSIX `read()` 一致，只负责拷贝原始字节流，不会自动补 `'\0'`。当文件大小达到或超过 128 字节时，如果传入 `sizeof(buf)`（128），返回值 `len` 就是 `128`，随后执行 `buf[128] = '\0'` 会直接踩坏用户栈上的相邻变量或返回地址（典型 Off-by-one 漏洞）。

---

## 五、自测与面试追问

1. **核心自测**：在 `fs_init()` 遍历 `disk[]` 时，为什么跳向下一个文件的偏移量必须写成 `off += align_up(sizeof(struct tar_header) + filesz, SECTOR_SIZE)`，而不是 `off += sizeof(struct tar_header) + filesz`？
2. **面试追问 1**：为什么在 macOS 上直接运行 `tar cf disk.tar *.txt`，挂载进我们的内核后 `readfile("hello.txt")` 往往找不到文件或报 `invalid tar header`？
3. **面试追问 2**：至此我们已经用 1000 行 C 代码写完了一个完整的操作系统。如果在面试中被问到：“你的教学 OS 距离生产级 Linux 内核最核心的差距在哪里？如果要演进，前三个改进点是什么？”，你该如何回答？

> [!tip]- 💡 点击查看解析
> 1. **USTAR 512 字节块对齐规范**：
>    - USTAR 规定文件数据区结束后，如果不足 512 字节的整数倍，必须用 `\0` 补齐到 512 字节边界，下一个文件的 `tar_header` 永远从新的 512 字节扇区起点开始。如果不做 `align_up(..., 512)`，`off` 就会落入上一个文件尾部的零填充区，读出全零导致提前结束挂载。
> 2. **macOS BSD `tar` 的两个默认行为陷阱**：
>    - **扩展头污染**：macOS 默认可能生成 POSIX.1-2001 `pax` 扩展头（`type = 'x'`），必须显式加 `--format=ustar` 强制生成经典 USTAR 头。
>    - **AppleDouble `._` 隐藏文件**：macOS 会为带有扩展属性的文件额外打包一个 `._hello.txt` 放在最前面。由于本课 `FILES_MAX` 设为 `2`（若有两个文件就会挤掉真正的 `hello.txt`），打包时必须前缀 `COPYFILE_DISABLE=1`。
> 3. **从千行教学 OS 到生产级内核的三大演进方向**：
>    - **调度演进（协作式 → 抢占式多核 SMP）**：当前 OS 只有在进程主动调 `yield()` 或阻塞读串口时才切换；生产级需配置 RISC-V 时钟中断（`sie.STIE` + `sbi_set_timer`）在时间片耗尽时强制抢占，并引入自旋锁与 Per-CPU 队列支持多核并发。
>    - **内存演进（只分不收 Bump Allocator → 空闲链表/伙伴系统 + 按需分页）**：当前 `alloc_pages` 没有 `free_pages`；生产级需维护空闲页链表回收退出的进程内存，并通过 Page Fault 处理函数实现写时复制（CoW）与栈自动增长。
>    - **存储与加载演进（全盘 USTAR + 静态嵌入 Shell → 块级按需读写 + ELF 动态加载器）**：将 `fs_flush()` 的全量刷盘升级为带 Page Cache 和 WAL 日志的按需块读写，并在内核中编写 ELF Program Header 解析器，直接从磁盘上的 `/bin/sh` 文件动态创建进程，彻底告别 `llvm-objcopy` 静态嵌入。

---

## 六、本课通关打卡

- [ ] 能口述 USTAR 512B 头部布局、八进制 ASCII 跨平台设计原因以及 `checksum` 置空格无符号累加规则。
- [ ] 已分步完成 `disk.tar` 制作、`shell.bin.o` 转换、QEMU 交互运行 `hello / readfile / writefile / exit`。
- [ ] 已在宿主机用 `tar tvf disk.tar` 和 `tar xOf disk.tar hello.txt` 验证了内核写回的数据与校验和完全合法。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS1K-09_VirtIO-Blk磁盘驱动与Virtqueue队列]]
- **下一课**：[[NET-01_Beej网络心智SOCK_STREAM_DGRAM与字节序]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

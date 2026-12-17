---
id: OS1K-09
title: VirtIO-Blk 磁盘驱动与 Virtqueue 队列
aliases:
  - OS1K-09
  - VirtIO-Blk磁盘驱动
  - Virtqueue描述符环与MMIO
module: 05_操作系统原理与《1000行写一个OS》实战/02_《1000行写一个操作系统》RISC-V实战
source_books:
  - "《Operating System in 1,000 Lines》Ch.14 Disk I/O"
  - "《Virtual I/O Device (VIRTIO) Specification v1.1》"
prerequisites:
  - "[[OS1K-05_物理页分配器与Sv32两级页表映射]]"
  - "[[OS1K-08_ecall系统调用分发与sepc加4铁律]]"
status: todo
estimated_minutes: 45
tags:
  - OS1K
  - VirtIO
  - Virtqueue
  - MMIO
  - 磁盘驱动
  - DMA
---

# OS1K-09：VirtIO-Blk 磁盘驱动与 Virtqueue 队列

> [!abstract] 🧭 本课定位
> 学完本课，你将打通操作系统从易失内存走向**磁盘持久化存储**的最后一公里，深入理解半虚拟化（Paravirtualization）的共享内存队列机制，并在 QEMU RISC-V 上实现一套 150 行级的 VirtIO-Blk 块设备驱动。
> - **跨课关联**：[[OS1K-05_物理页分配器与Sv32两级页表映射]] · [[OS-07_VFS_inode页缓存与WAL崩溃一致性]]
> - **上一课**：[[OS1K-08_ecall系统调用分发与sepc加4铁律]] ｜ **下一课**：[[OS1K-10_USTAR文件系统挂载与交互式Shell]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

到第 8 课为止，我们的内核和用户进程都活在 RAM（随机存取内存）里，一旦关闭 QEMU 虚拟机，所有运行结果都会瞬间清零。要打造一个真正能保存文件的操作系统，我们必须编写块设备（硬盘）驱动。

但如果我们去写传统的物理硬盘控制器驱动（如 1990 年代的 IDE/ATA、SATA AHCI 或现代 NVMe），在教学和虚拟化场景下会立刻撞上两堵墙：
1. **硬件历史包袱重、代码极度臃肿**：真实物理硬盘控制器有成百上千个寄存器、复杂的状态机、DMA 散列表和错误处理，仅初始化代码就要上千行，远超我们“1000 行写完整个 OS”的预算。
2. **全虚拟化模拟（Full Emulation）性能极差**：在传统虚拟机里，客户机 OS 以为自己在操作真实 IDE 硬盘，每写一个端口寄存器都要触发一次 **VM-Exit（虚拟机退出陷入宿主机）**。读一个 512 字节扇区可能引发上百次上下文切换，慢如蜗牛。

**VirtIO（半虚拟化 I/O 标准）的核心思路是：“别让虚拟机和宿主机互相演戏了，直接摊牌用共享内存传纸条！”**
- **客户机 OS 知晓自己在虚拟机里**：驱动在客户机物理内存中划出一块环形队列（**Virtqueue**），把“我要读/写第几扇区、数据放哪个物理地址、执行结果写到哪里”填在内存表格里。
- **一次门铃触发零拷贝 DMA**：填好内存表格后，驱动只需要往设备的 MMIO 控制寄存器写一次数字（俗称“敲门铃”），QEMU 宿主机收到通知后直接读取客户机物理内存完成磁盘文件读写，全程仅需 **1 次陷入**！

> [!summary] ⚡ 核心结论
> 1. **VirtIO-MMIO 物理基址**：QEMU `virt` 开发板把第一个 VirtIO 设备挂载在物理地址 `0x10001000`；开启 Sv32 分页后，必须先把该页**恒等映射**进内核页表，CPU 才能访问设备寄存器。
> 2. **初始化 5 步握手**：校验魔数 `"virt"` / 版本 `1` / 设备号 `2` → 写 `0` 重置设备 → 置位 `ACK | DRIVER` → 置位 `FEAT_OK` → 注册 0 号 Virtqueue 的物理页框号（PFN）并置位 `DRIVER_OK`。
> 3. **一次扇区 I/O = 3 节描述符链**：因为单个描述符只能标一种读写方向，一次请求必须拆成 `desc[0]`（16B 请求头，设备只读） → `desc[1]`（512B 扇区数据，读盘时设备可写 / 写盘时设备只读） → `desc[2]`（1B 状态码，设备只写，`0` 代表成功）。
> 4. **编译器与硬件双重防线**：写入 `avail` 环后必须执行 `__sync_synchronize()` 内存屏障再敲门铃（防 CPU 乱序），且必须通过 `volatile` 指针轮询 `used.index`（防编译器 `-O2` 死循环优化）。

---

## 二、核心原理分步讲透

### 2.1 Virtqueue 三段式共享内存布局与 4KB 跨页对齐算账

Virtqueue 是驱动（Guest OS）与设备（QEMU Host）之间共享的一块连续物理内存，由三张表无缝拼接而成：

```mermaid
flowchart TB
    subgraph VQ["struct virtio_virtq (连续 2 个 4KB 物理页，共 8192 字节)"]
        direction TB
        D["1. Descriptor Table 描述符表 (16 项 x 16B = 256B)\n存放缓冲区物理地址 addr、长度 len、标志 flags(NEXT/WRITE)、下一项 next"]
        A["2. Available Ring 可用环 (2B flags + 2B index + 16x2B ring = 36B)\n驱动写入、设备读取：记录哪些描述符链头已经准备好交给设备处理"]
        P["4KB 页对齐填充区 (Padding = 4096 - 256 - 36 = 3804B)\n由 __attribute__((aligned(PAGE_SIZE))) 自动撑开"]
        U["3. Used Ring 已用环 (位于偏移 0x1000 第二页起始，4B + 16x8B = 132B)\n设备写入、驱动读取：记录设备已经处理完哪些描述符链头及写入长度"]
        D --> A --> P --> U
    end
```

为什么 `used` 环前面非要空出 3804 字节、强制对齐到第 2 个物理页（偏移 `0x1000`）？
1. **Legacy v1 规范的寻址约定**：在 VirtIO Legacy（v1）协议中，驱动只通过 `VIRTIO_REG_QUEUE_PFN` 寄存器告诉设备**整块队列的起始物理页框号**（一个整数），没有单独传 `avail` 和 `used` 地址的寄存器。
2. **设备端按死公式算地址**：QEMU 收到起始物理地址 `base` 后，固定在 `base + 0` 找 `descs`，在 `base + 256` 找 `avail`，然后**直接跳到下一个 4096 字节对齐边界（`base + 0x1000`）找 `used` 环**。如果驱动结构体里漏了 `aligned(4096)`，驱动和 QEMU 就会在错误地址上鸡同鸭讲。
3. **读写权限分离的历史设计**：把驱动写的 `descs + avail` 放在第 1 页，设备写的 `used` 放在第 2 页，便于虚拟化层按整页粒度隔离访存权限。这也意味着整个 `struct virtio_virtq` 占 $4096 + 132 = 4228$ 字节，分配时必须向上取整申请 **2 个连续物理页**。

### 2.2 为什么一次 512B 读写要拆成 3 节描述符链？

在块设备 I/O 中，每次请求都包含三部分信息：① **请求头**（读还是写？第几号扇区？）；② **512 字节数据区**；③ **1 字节执行状态码**（设备告诉驱动成功还是失败）。

初学者最常问：**“为什么不把这 $16 + 512 + 1 = 529$ 字节塞进 1 个描述符里？”**
- 因为 VirtIO 规范严格规定：**每一个描述符的 `VIRTQ_DESC_F_WRITE` 标志代表整块缓冲区的 DMA 方向（站在设备视角：置位表示设备往内存写 `Device-Writable`，清零表示设备从内存读 `Device-Readable`）**，同一个描述符不能前 16 字节只读、后 1 字节只写！
- 因此，驱动必须用 `VIRTQ_DESC_F_NEXT` 标志把 3 个描述符串成一条单向链表：

| 描述符节点 | 指向内容 | 字节长度 | `VIRTQ_DESC_F_WRITE`（永远站在设备视角！） | `next` 字段 | 职责说明 |
| :--- | :--- | :---: | :--- | :---: | :--- |
| **`descs[0]`** | 请求头 `type/reserved/sector` | `16 B` | **不设置**（设备只读） | `1`（有 `NEXT`） | 告诉设备操作类型（`IN=0` 读 / `OUT=1` 写）与目标扇区号 |
| **`descs[1]`** | 扇区数据 `data[512]` | `512 B` | **读盘设 `WRITE`；写盘清 `0`** | `2`（有 `NEXT`） | 读盘时设备往内存写数据；写盘时设备从内存读数据 |
| **`descs[2]`** | 状态回执 `status` | `1 B` | **必须设置**（设备只写） | `0`（无 `NEXT`） | 设备完成 DMA 后回写 `0`（成功）或非零错误码 |

### 2.3 一次扇区读写的完整 7 步时序与无锁环形游标

```mermaid
sequenceDiagram
    participant DRV as "OS 驱动 (read_write_disk)"
    participant MEM as "共享物理内存 Virtqueue"
    participant DEV as "QEMU VirtIO-Blk 设备"

    DRV->>MEM: "1. 填写 descs[0](Header) -> descs[1](Data) -> descs[2](Status)"
    DRV->>MEM: "2. 投递链头: avail.ring[avail.index % 16] = 0; avail.index++"
    DRV->>MEM: "3. __sync_synchronize() 内存屏障刷空写缓冲"
    DRV->>DEV: "4. 敲门铃: 写 MMIO QUEUE_NOTIFY (0x50) = 0"
    DEV->>MEM: "5. DMA 读取 Header，读写宿主机镜像文件，向 Status 写 0"
    DEV->>MEM: "6. 写回完成单: used.ring[used.index % 16].id = 0; used.index++"
    DRV->>MEM: "7. volatile 轮询直到 last_used_index == *used_index"
```

这里有两个非常精妙的系统级细节：
1. **无锁单调递增游标**：`avail.index`（只能由驱动递增）和 `used.index`（只能由设备递增）都是 `uint16_t` 无符号整数，从 `0` 一直加到 `65535` 自然回绕。只有访问数组 `ring[index % 16]` 时才取模，**绝不能对 `.index` 变量本身做 `%= 16` 清零**，否则当队列跑满一圈后驱动和设备就无法分辨队列是“空”还是“满”。
2. **为什么要同时用内存屏障与 `volatile`**：
   - **第 3 步的 `__sync_synchronize()`**：防止 CPU 或编译器把第 4 步的“敲门铃”提前到第 1、2 步“填描述符”之前执行（否则 QEMU 收到门铃去读内存时，看到的是半截未写完的垃圾描述符）。
   - **第 7 步的 `volatile uint16_t *used_index`**：在 C 语言编译器看来，`while (vq->last_used_index != *vq->used_index)` 循环体内没有任何代码修改 `used.index`。如果不加 `volatile`，`-O2` 优化器会把 `*vq->used_index` 只读一次存进寄存器，变成永远退不出的死循环！

### 2.4 VirtIO-MMIO 初始化 5 步握手与寄存器速查表

内核开机调用 `virtio_blk_init()` 时，必须严格按照 VirtIO 规范的设备状态机顺序与硬件握手：

| 寄存器宏名 | 偏移量 | 读写 | 初始化步骤与核心作用 |
| :--- | :---: | :---: | :--- |
| `VIRTIO_REG_MAGIC` | `0x00` | 只读 | **第 1 步（验明正身）**：返回值必须为 `0x74726976`（小端 ASCII `"virt"`） |
| `VIRTIO_REG_VERSION` | `0x04` | 只读 | **第 1 步**：Legacy 规范版本号必须为 `1` |
| `VIRTIO_REG_DEVICE_ID` | `0x08` | 只读 | **第 1 步**：设备类型号，`2` 代表块设备（Block Device），`1` 代表网卡 |
| `VIRTIO_REG_DEVICE_STATUS` | `0x70` | 读写 | **第 2~5 步（状态机推进）**：先写 `0` 复位 → 或上 `ACK(1)` → 或上 `DRIVER(2)` → 或上 `FEAT_OK(8)` → 配好队列后或上 `DRIVER_OK(4)` |
| `VIRTIO_REG_QUEUE_SEL` | `0x30` | 只写 | **第 4 步（配置队列）**：写入 `0`，选中第 0 号请求队列 |
| `VIRTIO_REG_QUEUE_NUM` | `0x38` | 只写 | **第 4 步**：写入队列长度 `16`（`VIRTQ_ENTRY_NUM`） |
| `VIRTIO_REG_QUEUE_ALIGN` | `0x3c` | 只写 | **第 4 步**：写入 `4096`，告知设备 `used` 环按 4KB 页边界对齐 |
| `VIRTIO_REG_QUEUE_PFN` | `0x40` | 读写 | **第 4 步**：写入 Virtqueue 起始物理页框号 `virtq_paddr / 4096`，激活共享内存 |
| `VIRTIO_REG_QUEUE_NOTIFY` | `0x50` | 只写 | **运行时敲门铃**：写入队列号 `0`，通知 QEMU 立即处理 `avail` 环中的新请求 |
| `VIRTIO_REG_DEVICE_CONFIG` | `0x100` | 读写 | **读取磁盘容量**：块设备配置空间起始处前 8 字节（64 位）存放磁盘总扇区数 |

> [!note]- 🔎 进阶拓展：轮询 vs 中断，以及 VirtIO v1.0 Modern 演进
> - **轮询（Polling）与中断（Interrupt）的取舍**：本课采用 `while (virtq_is_busy(vq))` 忙等轮询，省去了配置 RISC-V PLIC（平台级中断控制器）的数百行代码。有趣的是，在现代超高速 NVMe 与 DPDK/SPDK 存储引擎中，由于硬件响应只需几微秒，上下文切换和中断开销反而比 IO 本身还贵，工业界也在高频路径上重新切回了轮询模式（如 Linux `io_uring` 的 `IORING_SETUP_IOPOLL`）。
> - **Legacy v1 与 Modern v1.0 (MMIO v2) 的区别**：现代 VirtIO 1.0（`VERSION == 2`）废弃了 `QUEUE_ALIGN` 和强制连续物理页的 `QUEUE_PFN`，改为提供三组独立的 64 位物理地址寄存器（`QueueDescLow/High`、`QueueDriverLow/High`、`QueueDeviceLow/High`），允许驱动将三张表分别放在不连续的任意物理内存处。

---

## 三、动手实践：分步拆解与可运行实验

本实验承接第 8 课工程代码。我们先按功能模块**分 4 段拆解驱动核心代码**，理解每一行设计的来龙去脉，最后再汇总编译、启动 QEMU 并验证宿主机磁盘持久化落盘。

### 3.1 代码模块分步拆解

#### 模块 1：前置页表映射（在 `kernel.c` 的 `create_process` 中补充 1 行）

开启 Sv32 分页后，即使在内核态（S-Mode），CPU 发出的每一条访存指令都会经过 MMU 页表翻译。因此访问 `0x10001000` 处的 MMIO 寄存器前，必须把它恒等映射进内核页表：

```c
// 在 create_process() 创建页表、映射完内核代码段之后，追加这 1 行：
// 注意：权限仅设置 PAGE_R | PAGE_W（可读可写），绝不加 PAGE_U，禁止用户态直接篡改硬件寄存器！
map_page(page_table, VIRTIO_BLK_PADDR, VIRTIO_BLK_PADDR, PAGE_R | PAGE_W);
```

#### 模块 2：Virtqueue 与块设备请求结构体定义（写入 `kernel.h`）

下面定义与 QEMU 严格按字节对齐的共享内存结构体。注意每个结构体末尾的 `__attribute__((packed))`（禁止编译器插入未预期的对齐空洞）和 `used` 字段上的 `__attribute__((aligned(PAGE_SIZE)))`：

```c
#define SECTOR_SIZE       512
#define VIRTQ_ENTRY_NUM   16
#define VIRTIO_BLK_PADDR  0x10001000

// 单个描述符（16 字节）：描述一段物理缓冲区的起始地址、长度、读写权限与下一节点
struct virtq_desc {
    uint64_t addr;  // 物理内存地址（DMA 绕过 CPU MMU，绝不能填用户态虚拟地址！）
    uint32_t len;   // 缓冲区字节数
    uint16_t flags; // VIRTQ_DESC_F_NEXT(1) | VIRTQ_DESC_F_WRITE(2)
    uint16_t next;  // 链表下一节点的数组下标
} __attribute__((packed));

// 可用环（驱动写 -> 设备读）：存放待处理描述符链的头节点下标
struct virtq_avail {
    uint16_t flags;
    uint16_t index;                 // 驱动侧单调递增的投递游标
    uint16_t ring[VIRTQ_ENTRY_NUM]; // 环形数组，实际存放链头下标 (如 0)
} __attribute__((packed));

// 已用环元素与已用环（设备写 -> 驱动读）：设备处理完后写回链头 id 与写入字节数 len
struct virtq_used_elem {
    uint32_t id;
    uint32_t len;
} __attribute__((packed));

struct virtq_used {
    uint16_t flags;
    uint16_t index; // 设备侧单调递增的完成游标
    struct virtq_used_elem ring[VIRTQ_ENTRY_NUM];
} __attribute__((packed));

// 完整 Virtqueue：used 环强制对齐到下一页 (4096B) 边界
struct virtio_virtq {
    struct virtq_desc descs[VIRTQ_ENTRY_NUM];
    struct virtq_avail avail;
    struct virtq_used used __attribute__((aligned(PAGE_SIZE)));
    int queue_index;
    volatile uint16_t *used_index; // 必须 volatile，防止 -O2 把轮询优化成死循环！
    uint16_t last_used_index;      // 驱动本地记录的上次已处理完成游标
} __attribute__((packed));

// 一次块设备 I/O 的物理内存报文（前 16B 为 Header，中间 512B 为 Data，最后 1B 为 Status）
struct virtio_blk_req {
    uint32_t type;     // VIRTIO_BLK_T_IN(0=读盘) 或 VIRTIO_BLK_T_OUT(1=写盘)
    uint32_t reserved; // 保留字段，置 0
    uint64_t sector;   // 目标扇区编号（LBA，每扇区 512 字节）
    uint8_t data[512]; // 扇区数据区
    uint8_t status;    // 设备写回状态码：0=成功，非 0=失败
} __attribute__((packed));
```

#### 模块 3：MMIO 寄存器读写与 5 步握手初始化（写入 `kernel.c`）

读写 MMIO 寄存器必须通过 `volatile` 指针，告诉编译器**每一次读写都具有硬件副作用**，绝不能合并、重排或优化掉：

```c
static inline uint32_t virtio_reg_read32(unsigned offset) {
    return *((volatile uint32_t *)(VIRTIO_BLK_PADDR + offset));
}
static inline uint64_t virtio_reg_read64(unsigned offset) {
    return *((volatile uint64_t *)(VIRTIO_BLK_PADDR + offset));
}
static inline void virtio_reg_write32(unsigned offset, uint32_t value) {
    *((volatile uint32_t *)(VIRTIO_BLK_PADDR + offset)) = value;
}
static inline void virtio_reg_fetch_and_or32(unsigned offset, uint32_t value) {
    virtio_reg_write32(offset, virtio_reg_read32(offset) | value);
}

// 分配 2 个连续物理页并向硬件注册第 index 号 Virtqueue
struct virtio_virtq *virtq_init(unsigned index) {
    paddr_t virtq_paddr = alloc_pages(align_up(sizeof(struct virtio_virtq), PAGE_SIZE) / PAGE_SIZE);
    struct virtio_virtq *vq = (struct virtio_virtq *)virtq_paddr;
    vq->queue_index = (int)index;
    vq->used_index = (volatile uint16_t *)&vq->used.index;

    virtio_reg_write32(VIRTIO_REG_QUEUE_SEL, index);            // 1. 选中 0 号队列
    virtio_reg_write32(VIRTIO_REG_QUEUE_NUM, VIRTQ_ENTRY_NUM);  // 2. 设置队列深度为 16
    virtio_reg_write32(VIRTIO_REG_QUEUE_ALIGN, PAGE_SIZE);      // 3. 设置页对齐 4096
    virtio_reg_write32(VIRTIO_REG_QUEUE_PFN, virtq_paddr / PAGE_SIZE); // 4. 注册物理页框号
    return vq;
}
```

#### 模块 4：构造 3 节描述符链与同步读写扇区 `read_write_disk`

这是整个驱动最核心的函数。请重点对照 `descs[0]`、`descs[1]`、`descs[2]` 的 `flags` 写法，以及敲门铃前的 `__sync_synchronize()`：

```c
void read_write_disk(void *buf, unsigned sector, int is_write) {
    if (sector >= blk_capacity / SECTOR_SIZE) {
        printf("virtio: tried to access sector %d beyond capacity!\n", sector);
        return;
    }

    // 1. 填写请求头；如果是写盘，先把调用者 buf 数据拷入 DMA 缓冲区 blk_req->data
    blk_req->sector = sector;
    blk_req->type   = is_write ? VIRTIO_BLK_T_OUT : VIRTIO_BLK_T_IN;
    if (is_write) {
        memcpy(blk_req->data, buf, SECTOR_SIZE);
    }

    // 2. 串联 3 节描述符：descs[0](16B 头) -> descs[1](512B 数据) -> descs[2](1B 状态)
    struct virtio_virtq *vq = blk_request_vq;
    vq->descs[0].addr  = blk_req_paddr;
    vq->descs[0].len   = sizeof(uint32_t) * 2 + sizeof(uint64_t);
    vq->descs[0].flags = VIRTQ_DESC_F_NEXT; // 设备只读请求头
    vq->descs[0].next  = 1;

    vq->descs[1].addr  = blk_req_paddr + offsetof(struct virtio_blk_req, data);
    vq->descs[1].len   = SECTOR_SIZE;
    // 核心：读盘(is_write=0)时设备往内存写数据，必须加 VIRTQ_DESC_F_WRITE；写盘则不加
    vq->descs[1].flags = VIRTQ_DESC_F_NEXT | (is_write ? 0 : VIRTQ_DESC_F_WRITE);
    vq->descs[1].next  = 2;

    vq->descs[2].addr  = blk_req_paddr + offsetof(struct virtio_blk_req, status);
    vq->descs[2].len   = sizeof(uint8_t);
    vq->descs[2].flags = VIRTQ_DESC_F_WRITE; // 设备必须写回 1 字节状态码，且为链尾(无 NEXT)
    vq->descs[2].next  = 0;

    // 3. 将链头下标 0 写入可用环，并递增单调游标 avail.index
    vq->avail.ring[vq->avail.index % VIRTQ_ENTRY_NUM] = 0;
    vq->avail.index++;

    // 4. 全内存屏障：保证描述符与 avail.index 完全落入物理内存后，再写 QUEUE_NOTIFY 敲门铃
    __sync_synchronize();
    virtio_reg_write32(VIRTIO_REG_QUEUE_NOTIFY, vq->queue_index);
    vq->last_used_index++;

    // 5. 轮询等待 QEMU 完成 DMA 并推进 used.index
    while (virtq_is_busy(vq)) {}

    if (blk_req->status != 0) {
        printf("virtio: warn: failed to read/write sector=%d status=%d\n", sector, blk_req->status);
        return;
    }

    // 6. 如果是读盘，把设备刚 DMA 写进 blk_req->data 的数据拷回给调用者缓冲区
    if (!is_write) {
        memcpy(buf, blk_req->data, SECTOR_SIZE);
    }
}
```

### 3.2 完整可编译驱动源码汇总（可直接合入 `kernel.c`）

你可以将以下完整代码合入你的 `kernel.c`（并在 `kernel_main` 中调用 `virtio_blk_init()` 与 `test_virtio_disk()`）：

```c
// === VirtIO-Blk 完整驱动模块（合入 kernel.c） ===
typedef unsigned short     uint16_t;
typedef unsigned long long uint64_t;
#define offsetof(type, member) __builtin_offsetof(type, member)
#define align_up(value, align) __builtin_align_up(value, align)

#define SECTOR_SIZE              512
#define VIRTQ_ENTRY_NUM          16
#define VIRTIO_BLK_PADDR         0x10001000
#define VIRTIO_REG_MAGIC         0x00
#define VIRTIO_REG_VERSION       0x04
#define VIRTIO_REG_DEVICE_ID     0x08
#define VIRTIO_REG_QUEUE_SEL     0x30
#define VIRTIO_REG_QUEUE_NUM_MAX 0x34
#define VIRTIO_REG_QUEUE_NUM     0x38
#define VIRTIO_REG_QUEUE_ALIGN   0x3c
#define VIRTIO_REG_QUEUE_PFN     0x40
#define VIRTIO_REG_QUEUE_NOTIFY  0x50
#define VIRTIO_REG_DEVICE_STATUS 0x70
#define VIRTIO_REG_DEVICE_CONFIG 0x100

#define VIRTIO_STATUS_ACK        1
#define VIRTIO_STATUS_DRIVER     2
#define VIRTIO_STATUS_DRIVER_OK  4
#define VIRTIO_STATUS_FEAT_OK    8
#define VIRTQ_DESC_F_NEXT        1
#define VIRTQ_DESC_F_WRITE       2
#define VIRTIO_BLK_T_IN          0
#define VIRTIO_BLK_T_OUT         1

struct virtq_desc {
    uint64_t addr;
    uint32_t len;
    uint16_t flags;
    uint16_t next;
} __attribute__((packed));

struct virtq_avail {
    uint16_t flags;
    uint16_t index;
    uint16_t ring[VIRTQ_ENTRY_NUM];
} __attribute__((packed));

struct virtq_used_elem {
    uint32_t id;
    uint32_t len;
} __attribute__((packed));

struct virtq_used {
    uint16_t flags;
    uint16_t index;
    struct virtq_used_elem ring[VIRTQ_ENTRY_NUM];
} __attribute__((packed));

struct virtio_virtq {
    struct virtq_desc descs[VIRTQ_ENTRY_NUM];
    struct virtq_avail avail;
    struct virtq_used used __attribute__((aligned(PAGE_SIZE)));
    int queue_index;
    volatile uint16_t *used_index;
    uint16_t last_used_index;
} __attribute__((packed));

struct virtio_blk_req {
    uint32_t type;
    uint32_t reserved;
    uint64_t sector;
    uint8_t data[512];
    uint8_t status;
} __attribute__((packed));

static struct virtio_virtq *blk_request_vq;
static struct virtio_blk_req *blk_req;
static paddr_t blk_req_paddr;
static unsigned blk_capacity;

static inline uint32_t virtio_reg_read32(unsigned offset) {
    return *((volatile uint32_t *)(VIRTIO_BLK_PADDR + offset));
}
static inline uint64_t virtio_reg_read64(unsigned offset) {
    return *((volatile uint64_t *)(VIRTIO_BLK_PADDR + offset));
}
static inline void virtio_reg_write32(unsigned offset, uint32_t value) {
    *((volatile uint32_t *)(VIRTIO_BLK_PADDR + offset)) = value;
}
static inline void virtio_reg_fetch_and_or32(unsigned offset, uint32_t value) {
    virtio_reg_write32(offset, virtio_reg_read32(offset) | value);
}

static struct virtio_virtq *virtq_init(unsigned index) {
    paddr_t virtq_paddr = alloc_pages(align_up(sizeof(struct virtio_virtq), PAGE_SIZE) / PAGE_SIZE);
    struct virtio_virtq *vq = (struct virtio_virtq *)virtq_paddr;
    vq->queue_index = (int)index;
    vq->used_index = (volatile uint16_t *)&vq->used.index;

    virtio_reg_write32(VIRTIO_REG_QUEUE_SEL, index);
    virtio_reg_write32(VIRTIO_REG_QUEUE_NUM, VIRTQ_ENTRY_NUM);
    virtio_reg_write32(VIRTIO_REG_QUEUE_ALIGN, PAGE_SIZE);
    virtio_reg_write32(VIRTIO_REG_QUEUE_PFN, virtq_paddr / PAGE_SIZE);
    return vq;
}

void virtio_blk_init(void) {
    if (virtio_reg_read32(VIRTIO_REG_MAGIC) != 0x74726976)
        PANIC("virtio: invalid magic value");
    if (virtio_reg_read32(VIRTIO_REG_VERSION) != 1)
        PANIC("virtio: invalid version (expect legacy v1)");
    if (virtio_reg_read32(VIRTIO_REG_DEVICE_ID) != 2)
        PANIC("virtio: invalid device id (expect block=2)");

    virtio_reg_write32(VIRTIO_REG_DEVICE_STATUS, 0);
    virtio_reg_fetch_and_or32(VIRTIO_REG_DEVICE_STATUS, VIRTIO_STATUS_ACK);
    virtio_reg_fetch_and_or32(VIRTIO_REG_DEVICE_STATUS, VIRTIO_STATUS_DRIVER);
    virtio_reg_fetch_and_or32(VIRTIO_REG_DEVICE_STATUS, VIRTIO_STATUS_FEAT_OK);

    blk_request_vq = virtq_init(0);
    virtio_reg_fetch_and_or32(VIRTIO_REG_DEVICE_STATUS, VIRTIO_STATUS_DRIVER_OK);

    blk_capacity = (unsigned)(virtio_reg_read64(VIRTIO_REG_DEVICE_CONFIG + 0) * SECTOR_SIZE);
    printf("virtio-blk: capacity is %d bytes (%d sectors)\n", blk_capacity, blk_capacity / SECTOR_SIZE);

    blk_req_paddr = alloc_pages(align_up(sizeof(*blk_req), PAGE_SIZE) / PAGE_SIZE);
    blk_req = (struct virtio_blk_req *)blk_req_paddr;
}

static int virtq_is_busy(struct virtio_virtq *vq) {
    return vq->last_used_index != *vq->used_index;
}

void read_write_disk(void *buf, unsigned sector, int is_write) {
    if (sector >= blk_capacity / SECTOR_SIZE) {
        printf("virtio: tried to access sector %d beyond capacity!\n", sector);
        return;
    }
    blk_req->sector = sector;
    blk_req->type   = is_write ? VIRTIO_BLK_T_OUT : VIRTIO_BLK_T_IN;
    if (is_write) {
        memcpy(blk_req->data, buf, SECTOR_SIZE);
    }

    struct virtio_virtq *vq = blk_request_vq;
    vq->descs[0].addr  = blk_req_paddr;
    vq->descs[0].len   = sizeof(uint32_t) * 2 + sizeof(uint64_t);
    vq->descs[0].flags = VIRTQ_DESC_F_NEXT;
    vq->descs[0].next  = 1;

    vq->descs[1].addr  = blk_req_paddr + offsetof(struct virtio_blk_req, data);
    vq->descs[1].len   = SECTOR_SIZE;
    vq->descs[1].flags = VIRTQ_DESC_F_NEXT | (is_write ? 0 : VIRTQ_DESC_F_WRITE);
    vq->descs[1].next  = 2;

    vq->descs[2].addr  = blk_req_paddr + offsetof(struct virtio_blk_req, status);
    vq->descs[2].len   = sizeof(uint8_t);
    vq->descs[2].flags = VIRTQ_DESC_F_WRITE;
    vq->descs[2].next  = 0;

    vq->avail.ring[vq->avail.index % VIRTQ_ENTRY_NUM] = 0;
    vq->avail.index++;

    __sync_synchronize();
    virtio_reg_write32(VIRTIO_REG_QUEUE_NOTIFY, vq->queue_index);
    vq->last_used_index++;

    while (virtq_is_busy(vq)) {}

    if (blk_req->status != 0) {
        printf("virtio: warn: failed to read/write sector=%d status=%d\n", sector, blk_req->status);
        return;
    }
    if (!is_write) {
        memcpy(buf, blk_req->data, SECTOR_SIZE);
    }
}

void test_virtio_disk(void) {
    char buf[SECTOR_SIZE];
    read_write_disk(buf, 0, 0 /* read */);
    printf("first sector before write: %s\n", buf);

    memset(buf, 0, sizeof(buf));
    strcpy(buf, "hello from my 1000-line RISC-V kernel!\n");
    read_write_disk(buf, 0, 1 /* write */);
}
```

### 3.3 分步命令拆解：从制作测试磁盘到宿主机验盘

我们把实验操作拆成 4 个独立步骤，每一步聚焦一个动作并逐个解读参数：

#### 步骤 1：创建实验目录并制作 512 字节原始磁盘镜像 `lorem.txt`

**这一步干什么**：创建一个恰好 1 个扇区（512 字节）大小的原始镜像文件，并在开头写入测试字符串。

```bash
mkdir -p ~/cs-lab/os1k-09 && cd ~/cs-lab/os1k-09
dd if=/dev/zero of=lorem.txt bs=512 count=1
printf "Hello from VirtIO-Blk Disk!" | dd of=lorem.txt bs=1 conv=notrunc
```

- **参数与符号逐个解释**：
  - `if=/dev/zero of=lorem.txt`：`if`（input file）从全零设备读取字节，`of`（output file）写入 `lorem.txt`。
  - `bs=512 count=1`：单块大小（block size）设为 512 字节，共写入 1 块，因为 VirtIO-Blk 块设备必须以 512 字节扇区的整数倍为单位挂载。
  - `conv=notrunc`（**极重要**）：告诉 `dd` 覆写开头 27 个字符后**不要截断文件尾部**，保持 `lorem.txt` 严格为 512 字节。
- **预期输出**：`dd` 输出 `1+0 records in / 512 bytes copied` 和 `27+0 records in / 27 bytes copied`。

#### 步骤 2：交叉编译 RISC-V 32 位内核 ELF

**这一步干什么**：将合入了 `virtio_blk_init()` 和 `test_virtio_disk()` 的内核源码编译链接为裸机可执行文件 `kernel.elf`。

```bash
clang -std=c11 -O2 -g3 -Wall -Wextra --target=riscv32 -ffreestanding -nostdlib \
  -Wl,-Tkernel.ld -Wl,-Map=kernel.map -o kernel.elf kernel.c common.c shell.bin.o
```

- **参数与符号逐个解释**：
  - `--target=riscv32 -ffreestanding -nostdlib`：启用 Clang 内置的 32 位 RISC-V 交叉后端，脱离宿主操作系统环境且不链接标准 C 库。
  - `-O2 -g3`：开启二级优化（用于检验 `volatile` 和内存屏障是否经得住实战优化）并附带最完整的调试符号。
  - `-Wl,-Tkernel.ld -Wl,-Map=kernel.map`：通过 `-Wl,` 将参数透传给链接器 `lld`，指定内核链接脚本 `kernel.ld` 并导出符号地址映射表 `kernel.map`。
- **预期输出**：零警告、零错误静默完成，当前目录生成 `kernel.elf`。

#### 步骤 3：挂载 VirtIO-Blk 虚拟硬盘并启动 QEMU

**这一步干什么**：把宿主机文件 `lorem.txt` 包装成原始块设备驱动器 `drive0`，并挂载到 QEMU `virt` 主板的 `virtio-mmio-bus.0` 总线上（对应物理地址 `0x10001000`）。

```bash
qemu-system-riscv32 -machine virt -bios default -nographic -serial mon:stdio --no-reboot \
  -drive id=drive0,file=lorem.txt,format=raw,if=none \
  -device virtio-blk-device,drive=drive0,bus=virtio-mmio-bus.0 \
  -kernel kernel.elf
```

- **参数与符号逐个解释**：
  - `-drive id=drive0,file=lorem.txt,format=raw,if=none`：定义后端存储镜像 `drive0`，绑定宿主机 `lorem.txt`，`format=raw` 表示按字节直通（不加 qcow2 容器头），`if=none` 表示暂不挂到默认 IDE 接口。
  - `-device virtio-blk-device,drive=drive0,bus=virtio-mmio-bus.0`：实例化前端半虚拟化块设备，连接到 `drive0`，并插在第 0 号 MMIO 槽位（基址 `0x10001000`）。
  - **注意**：如果你使用的是 QEMU 8.0+ 且报错 `invalid version`（默认启用了 v2），请在命令行追加 `-global virtio-mmio.force-legacy=true`。
- **预期输出与关键字段解读**：
  ```text
  virtio-blk: capacity is 512 bytes (1 sectors)
  first sector before write: Hello from VirtIO-Blk Disk!
  ```
  第一行证明 `VIRTIO_REG_DEVICE_CONFIG` 成功读出 1 个扇区容量；第二行证明第 0 扇区 DMA 读取成功！随后按 `Ctrl+A` 松开再按 `X` 退出 QEMU。

#### 步骤 4：在宿主机验证磁盘持久化写回结果

**这一步干什么**：退出 QEMU 后，直接在宿主机查看 `lorem.txt` 的内容是否已被客户机内核改写。

```bash
strings lorem.txt
```

- **参数与符号逐个解释**：`strings` 命令会扫描二进制文件并过滤掉末尾的 `\0` 零填充字节，只打印可显示 ASCII 字符串。
- **预期输出**：
  ```text
  hello from my 1000-line RISC-V kernel!
  ```
  看到这行输出，说明你的内核已经穿透虚拟化层，把数据永久写进了宿主机硬盘！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：坑位 1：轮询 `used.index` 漏写 `volatile`，`-O2` 编译后永久卡死

```diff
  struct virtio_virtq {
      ...
-     uint16_t *used_index;          // ❌ 错误：普通指针，-O2 编译器将读取外提到循环外，导致死循环
+     volatile uint16_t *used_index; // ✅ 正确：强制每次循环都从物理内存重读 QEMU 写回的最新游标
  };
```

- **详细原因说明**：`vq->used.index` 是由 QEMU 宿主机进程通过 DMA 异步修改的。在 C 编译器眼中，`while (vq->last_used_index != *vq->used_index) {}` 循环内部没有任何语句修改该内存，因此 `-O2` 优化器只会把 `*vq->used_index` 读进寄存器一次，随后在寄存器上无限自旋。

### 4.2 踩坑 2：坑位 2：混淆“设备视角”与“驱动视角”，把 `VIRTQ_DESC_F_WRITE` 设反

```diff
  // 构造第 2 节数据区描述符 descs[1]：
- vq->descs[1].flags = VIRTQ_DESC_F_NEXT | (is_write ? VIRTQ_DESC_F_WRITE : 0); // ❌ 错误：站在了 CPU 视角
+ vq->descs[1].flags = VIRTQ_DESC_F_NEXT | (is_write ? 0 : VIRTQ_DESC_F_WRITE); // ✅ 正确：站在设备 DMA 视角
```

- **详细原因说明**：VirtIO 规范中 `VIRTQ_DESC_F_WRITE` 的定义是 **Device-Writable（允许设备往这块内存写数据）**。当我们**读磁盘**（`is_write == 0`）时，是设备把扇区数据写进 RAM，所以**读磁盘反而必须置位 `VIRTQ_DESC_F_WRITE`**；写磁盘时设备只从 RAM 读数据，必须清零该标志。一旦设反，QEMU 会拒绝传输并在 `status` 写回错误码。

### 4.3 踩坑 3：坑位 3：开启分页后漏映射 `0x10001000`，或把虚拟地址填进 `descs[].addr`

```diff
  // 1) 在 create_process() 构建内核页表时：
+ map_page(page_table, VIRTIO_BLK_PADDR, VIRTIO_BLK_PADDR, PAGE_R | PAGE_W); // ✅ 必须恒等映射 MMIO
  // 2) 在填写 DMA 描述符地址时：
- vq->descs[1].addr = (uint64_t)(uintptr_t)user_virtual_buf; // ❌ 错误：DMA 不走 CPU 页表，传虚拟地址必写飞
+ vq->descs[1].addr = blk_req_paddr + offsetof(struct virtio_blk_req, data); // ✅ 正确：只能传物理地址
```

- **详细原因说明**：CPU 读写 `0x10001000` 走的是 MMU 页表翻译，不映射会直接触发 `scause=13/15` Page Fault；而 QEMU 设备读取 `descs[].addr` 走的是物理内存总线 DMA，绕过 CPU MMU，所以描述符里只能填物理地址。

---

## 五、自测与面试追问

1. **核心自测**：为什么开启 Sv32 分页后，`VIRTIO_BLK_PADDR (0x10001000)` 必须映射进页表，而填进 `vq->descs[].addr` 的缓冲区地址却必须填物理地址？
2. **面试追问 1**：在 `read_write_disk` 中，`volatile` 关键字和 `__sync_synchronize()` 内存屏障各管什么？只留其中一个行不行？
3. **面试追问 2**：為什麼 `avail.index` 和 `used.index` 设计成一直自增的 `uint16_t`，而不是每次 `+1` 后立刻 `% 16`？

> [!tip]- 💡 点击查看解析
> 1. **CPU 访存路径 vs 设备 DMA 路径**：
>    - 驱动执行 `virtio_reg_read32()` 是 **CPU 核心发出的 Load/Store 指令**，开启 `satp` 分页后必经 MMU 页表转换，未映射 `0x10001000` 会直接触发 Page Fault。
>    - 设备读取 `descs[].addr` 是 **DMA 控制器直连物理内存总线**，完全不经过 CPU 的 MMU，因此必须填写物理地址。
> 2. **编译器防线 vs 硬件乱序防线（缺一不可）**：
>    - `volatile` 只约束**编译器**，禁止将 MMIO 寄存器读写或 `used.index` 轮询缓存在通用寄存器中。
>    - `__sync_synchronize()`（对应 RISC-V `fence iorw, iorw` 指令）约束 **CPU 硬件写缓冲（Store Buffer）与乱序执行引擎**，确保描述符和 `avail.index` 的内存写入对外部设备完全可见后，才发出 `QUEUE_NOTIFY` 门铃写入。
> 3. **无锁环形队列区分“空”与“满”的经典技巧**：
>    - 如果游标在 `0..15` 之间取模，当 `avail.index == used.index` 时，你无法区分队列是“完全为空（0 个待处理）”还是“完全装满（16 个待处理）”，只能浪费一个槽位。
>    - 让 `uint16_t` 游标单调递增到 `65535` 自然溢出回绕：只要 `(uint16_t)(avail.index - used.index) == 0` 就是空，等于 `16` 就是满，16 个槽位可 100% 满载利用，仅在寻址数组 `ring[idx % 16]` 时取模。

---

## 六、本课通关打卡

- [ ] 能画出 Virtqueue 三段式内存布局（`descs` + `avail` + 4KB 对齐 `used`），并说清 3 节描述符链的方向标志。
- [ ] 已分步跑通 `dd` 造盘、交叉编译、QEMU 挂载启动，并在宿主机用 `strings lorem.txt` 验证了扇区修改持久化落盘。
- [ ] 能清晰区分 MMIO 恒等映射、DMA 物理地址、`volatile` 与 `__sync_synchronize()` 四者的职责边界。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[OS1K-08_ecall系统调用分发与sepc加4铁律]]
- **下一课**：[[OS1K-10_USTAR文件系统挂载与交互式Shell]]
- **进度打勾**：[[00_学习总控台(MOC)#05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

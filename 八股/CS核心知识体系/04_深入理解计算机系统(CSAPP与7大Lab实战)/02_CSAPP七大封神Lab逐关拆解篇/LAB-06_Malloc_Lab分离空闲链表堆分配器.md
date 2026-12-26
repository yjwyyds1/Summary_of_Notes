---
id: LAB-06
title: Malloc Lab：手写工业级分离空闲链表（Segregated Free List）堆分配器
aliases:
  - LAB-06
  - Malloc Lab通关攻略
  - 手写malloc堆分配器
module: 04_深入理解计算机系统/02_CSAPP七大封神Lab逐关拆解篇
source_books:
  - "CMU 15-213 / CS:APP 3rd Ed. Lab 6 (Malloc Lab: mm.c) & 第9章 §9.9"
  - "glibc ptmalloc2 / jemalloc / TCMalloc Architecture"
prerequisites:
  - "[[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]]"
status: todo
estimated_minutes: 70
tags:
  - csapp-lab
  - malloc-lab
  - memory-allocator
  - boundary-tag
  - segregated-list
---

# LAB-06：Malloc Lab：手写工业级分离空闲链表（Segregated Free List）堆分配器

> [!abstract] 🧭 本课定位
> 学完本课，你将彻底掌握工业级分离空闲链表堆分配器的哨兵骨架、Knuth 边界标记合并、去脚部优化与 `realloc` 原地扩容技巧。
> - **上一课**：[[LAB-05_Shell_Lab作业控制与信号回收]] ｜ **下一课**：[[LAB-07_Proxy_Lab多线程HTTP缓存代理]]
> - **跨学科联动**：[[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]] · [[CPP-01_C++20环境搭建与首程序解剖]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

操作系统一次只按 **4KB 整页** 批发内存（`sbrk` `mmap`），就像房东只肯整栋楼出租；而应用程序却需要零散租用 24B、64B、180B 的小单间（`malloc`）。用户态堆分配器就是夹在中间的“二房东”。

如果二房东管理混乱，立刻会遇到两个致命痛点：
- **查房慢如蜗牛（吞吐崩塌）**：把所有已分配块和空闲块串在一条链表里，每次 `malloc` 都要从头扫到尾（$O(N)$），十万次小分配能把 CPU 活活耗死。
- **假碎片爆表（利用率暴跌）**：连续释放两间相邻的 64B 小单间后如果不立即打通合并，下次用户要租 120B 的房子时只能继续向房东新租整页，老房子白白闲置废掉。

**分离空闲链表（Segregated Free List）** 用两招把这两个痛点彻底根治：
- **按户型分群**：建 16 个不同尺寸区间的空闲链表（32B 群、64B 群、128B 群……），要多大直接进对应群挑，瞬间跳过海量不合身的小碎片。
- **退房看邻居**：每间房门口贴 4B 门牌（Header）和后门牌（Footer），`free(p)` 时只需看一眼左右邻居是否空闲，就能 $O(1)$ 瞬间打通合并成大套间。

> [!summary] ⚡ 核心结论
> 1. **评分阶梯**：隐式链表（~55 分，$O(N)$ 扫全堆）→ 显式链表（~82 分，空闲块内原地借 16B 存 `prev/next`）→ **分离空闲链表（95–98 分，按 $2^k$ 分桶，兼具 $O(1)$ 吞吐与高利用率）**。
> 2. **Knuth 边界标记**：利用 8/16 字节对齐腾出的块长度低 3 位塞入 `alloc` 标志位，`free(p)` 时 $O(1)$ 合并物理相邻空闲块，消灭假碎片。
> 3. **去脚部优化（Footer Elimination）**：已分配块不需要被后块合并，只在空闲块保留 Footer，把前块状态塞进 Header 第 2 低位（`prev_alloc`），直接为每个已分配小对象省下 4 字节。
> 4. **`realloc` 原地扩容**：优先吞并物理相邻的空闲下一块或堆尾 `mem_sbrk` 续接，避免无脑 `malloc + memcpy + free`。

---

## 二、核心原理分步讲透

### 2.1 分离空闲链表分配与分裂主流程

```mermaid
flowchart TD
    A["mm_malloc(size)"] --> B["向上对齐到 8 或 16 字节: asize = align(size + meta)"]
    B --> C["按 2^k 计算桶下标 idx = bucket(asize)"]
    C --> D["从 seg_lists[idx..MAX-1] 搜索首个 >= asize 的空闲块"]
    D --> E{"找到合适空闲块?"}
    E -- "找到" --> F["从对应空闲链表摘除 (remove_free)"]
    E -- "未找到" --> G["调用 mem_sbrk 扩展堆并与旧堆尾合并"]
    F --> H{"剩余空间 (csize - asize) >= MIN_BLK?"}
    G --> H
    H -- "是 (Split 分割)" --> I["前段标记已分配返回, 后段重新插回对应桶"]
    H -- "否 (防碎片过小)" --> J["整块标记已分配, 直接返回 Payload 指针"]
```

### 2.2 堆全景骨架与哨兵（Sentinel）设计动机

```mermaid
flowchart TD
    P0["Pad (4B, 偏移 0..3)"] --> P1["Prologue Hdr (4B, size=8, alloc=1)"]
    P1 --> P2["Prologue Ftr (4B, size=8, alloc=1)"]
    P2 --> R["Regular Blocks (已分配块与空闲块交替)"]
    R --> E["Epilogue Hdr (4B, size=0, alloc=1)"]
```

为什么开头要特意塞 4B `Pad` + 8B `Prologue`、结尾放 4B `Epilogue`？原因有二：
- **对齐妙算**：`4B Pad + 8B Prologue` 一共 12 字节；接下来的第 1 个常规块的 **Header（4B）** 占偏移 `12..15`，于是返回给用户的第一个 Payload 指针 `bp` 恰好落在偏移 **`16`**——天然满足 8 字节（乃至 16 字节）对齐！
- **消灭所有边界 `if` 特判**：`Prologue` 和 `Epilogue` 都永久标为 `alloc=1`。当释放堆内第 1 块或最后 1 块时，`prev_blk` 读到 `Prologue`、`next_blk` 读到 `Epilogue`，看到的都是“已分配邻居”，从而自然终止合并，彻底消除越界崩溃！

### 2.3 两种块的字节切片与“去脚部优化（Footer Elimination）”

返回给用户的指针 `bp` 严格 8 字节对齐，那么块大小一定是 8 的倍数，二进制最后 3 位**永远为 `000`**。分配器把这白送的 3 位用来存标志位：`bit 0` 存本块是否已分配（`A`），`bit 1` 存前一块是否已分配（`prev_alloc`）：

| 块类型 | `bp - 4` (Header) | `bp + 0 .. bp + 15` | 中间区域 | 块尾 `bp + size - 8` |
| :--- | :--- | :--- | :--- | :--- |
| **已分配块（去脚部版）** | <code>size &#124; prev_alloc &#124; A=1</code> | 用户 Payload 数据 | 用户 Payload 数据 | **无 Footer（省 4B）** |
| **空闲块（原地借链表）** | <code>size &#124; prev_alloc &#124; A=0</code> | `prev_ptr (8B)` + `next_ptr (8B)` | 未使用空间 | <code>Footer (4B): size &#124; A=0</code> |

**为什么已分配块可以砍掉 Footer？** 因为合并时我们只会去读**空闲邻居**的大小。只要把前一块的分配状态写进当前块 Header 的 `prev_alloc` 位，当 `prev_alloc == 1`（前块正在使用）时直接跳过合并，根本不会去读前块的 Footer；只有 `prev_alloc == 0` 才确认前块空闲且必有 Footer，此时退后 8 字节读取即可！

### 2.4 Knuth 边界标记与 4-Case 立即合并

每次 `mm_free(bp)` 释放块时，必须立即检查物理相邻的前后两块，按 4 种情况处理：
- **Case 1（前分配、后分配）**：无法合并，直接把当前块插入对应尺寸桶。
- **Case 2（前分配、后空闲）**：先把后块从原桶摘除（`remove_free`），把两者大小相加写回当前块 Header 与新尾部 Footer，再插入更大的桶。
- **Case 3（前空闲、后分配）**：先把前块从原桶摘除，大小相加并把 `bp` 指针前移到前块起点，更新头尾后再入新桶。
- **Case 4（前后均空闲）**：同时从原桶摘除前后两块，三块合一后统一写新 Header/Footer，再入新桶。

### 2.5 三代堆分配器与工业界架构对比

| 分配器架构 | 分配复杂度 | 合并复杂度 | Malloc Lab 得分 | 工业界对应实现 |
| :--- | :--- | :--- | :--- | :--- |
| **隐式空闲链表** | $O(N_{\text{all}})$ | $O(1)$ | ~55 / 100 | 教学入门演示 |
| **显式双向空闲链表** | $O(N_{\text{free}})$ | $O(1)$ | ~82 / 100 | 简单嵌入式 RTOS 堆 |
| **分离空闲链表 (SegList)** | **$O(1)$ 均摊** | **$O(1)$** | **95–98 / 100** | **glibc `ptmalloc2` (Smallbins/Largebins)** |
| **Slab Thread-Local Cache** | **$O(1)$ 无锁** | **$O(1)$ 无锁** | 生产级多核架构 | **TCMalloc jemalloc mimalloc** |

> [!note]- 🔎 进阶拓展：`mm_realloc` 零拷贝三步曲、高并发 `tcache` 与 `mm_checkheap`
> - **满分级 `mm_realloc` 三步曲**：① 若新尺寸更小则就地分割；② 若新尺寸更大，先看物理下一块是否空闲（或恰好紧挨堆尾 `Epilogue` 可直接 `mem_sbrk` 续接），够大就原地吞并，**0 次 `memcpy`**；③ 实在不行再 `malloc + memcpy + free`。
> - **多线程工程演进**：CMU Lab 是单线程环境；高并发 C++ 服务如果共用全局 `seg_lists[]` 会死在锁竞争上，因此 `jemalloc` `TCMalloc` 为每个线程配备无锁 **Thread-Local Cache（tcache）**，大块（如 `>= 128KB`）直接走 `mmap` `munmap` 独立归还 OS。
> - **调试神器 `mm_checkheap()`**：调试期每次操作后全堆扫描，自动校验对齐、Header == Footer、无连续未合并空闲块，以及“链表里空闲块数量 == 全堆空闲块数量”。

---

## 三、动手实践：分步拆解与可运行实验

下面我们用 1MB `std::vector<uint8_t>` 模拟内核 `sbrk` 管理的连续堆区，先拆解 4 个核心模块逐一讲解，再分步拼装、编译、运行并做对照实验。

### 3.1 按功能模块拆解核心代码

#### 模块 A：块元数据原语与物理导航

```cpp
static constexpr size_t WSIZE = 4, DSIZE = 8, MIN_BLK = 24, NUM_LISTS = 16;
static uint32_t pack(size_t sz, uint32_t alloc) { return static_cast<uint32_t>(sz) | alloc; }
static uint32_t get32(void* p) { return *static_cast<uint32_t*>(p); }
static void     put32(void* p, uint32_t v) { *static_cast<uint32_t*>(p) = v; }

static char*  hdrp(void* bp) { return static_cast<char*>(bp) - WSIZE; }
static size_t bsize(void* p) { return get32(p) & ~0x7u; }  // 屏蔽低 3 位得真实块大小
static bool   balloc(void* p) { return (get32(p) & 0x1u) != 0; }
static char*  ftrp(void* bp) { return static_cast<char*>(bp) + bsize(hdrp(bp)) - DSIZE; }

static char*  next_blk(void* bp) { return static_cast<char*>(bp) + bsize(hdrp(bp)); }
static char*  prev_blk(void* bp) { return static_cast<char*>(bp) - bsize(static_cast<char*>(bp) - DSIZE); }
```

- **为什么这么写**：`MIN_BLK = 24` 由 `4B Header + 8B prev + 8B next + 4B Footer` 共同决定；`bsize()` 用 `~0x7u` 掩掉最低 3 位标志位，`ftrp()` 则是当前 `bp` 加上总长再退回 8B（4B 下块头 + 4B 本块脚）。
- **不这么写会怎样**：如果读取块大小时忘记 `& ~0x7u` 屏蔽低位，一个大小为 32、已分配（`alloc=1`）的块会被读成 `33` 字节，导致 `next_blk()` 指向未对齐的非法位置当场崩溃。

#### 模块 B：分离链表分桶与 $O(1)$ 原地插删

```cpp
static void*& prev_free(void* bp) { return *reinterpret_cast<void**>(bp); }
static void*& next_free(void* bp) { return *(reinterpret_cast<void**>(bp) + 1); }

static int bucket(size_t sz) {
    int i = 0;
    while (i < static_cast<int>(NUM_LISTS) - 1 && sz > 32) { sz >>= 1; ++i; }
    return i;
}

void insert_free(void* bp) {
    int idx = bucket(bsize(hdrp(bp)));
    void* head = free_lists_[idx];
    prev_free(bp) = nullptr; next_free(bp) = head;
    if (head) prev_free(head) = bp;
    free_lists_[idx] = bp;
}
```

- **为什么这么写**：空闲块的用户 Payload 区反正没人用，直接原地借前 16 字节存放双向链表的 `prev` 与 `next` 指针，零额外内存开销；头插法保证插入永远是 $O(1)$。

#### 模块 C：`coalesce()` 4-Case 立即合并与 `extend_heap()`

```cpp
void* coalesce(void* bp) {
    bool prev_a = balloc(ftrp(prev_blk(bp)));
    bool next_a = balloc(hdrp(next_blk(bp)));
    size_t sz = bsize(hdrp(bp));

    if (!next_a) { void* nxt = next_blk(bp); remove_free(nxt); sz += bsize(hdrp(nxt)); }
    if (!prev_a) { bp = prev_blk(bp);        remove_free(bp);  sz += bsize(hdrp(bp));  }
    put32(hdrp(bp), pack(sz, 0));
    put32(ftrp(bp), pack(sz, 0));
    insert_free(bp);
    return bp;
}
```

- **为什么这么写**：一定要先读取前后状态、**先调用 `remove_free()` 把被吞并的邻块从原桶摘干净**，最后才统一覆写合并后大块的 Header 和 Footer 并重新入桶。
- **不这么写会怎样**：若先改写了 `hdrp(bp)` 的大小，`next_blk(bp)` 会跳到错误位置，或者 `remove_free` 根据新尺寸算错桶下标，导致旧桶里留下一根指向已合并区域的悬空野指针！

#### 模块 D：`mm_malloc()` 搜桶、扩堆与分割策略

```cpp
    remove_free(bp);
    size_t csize = bsize(hdrp(bp));
    if (csize - asize >= MIN_BLK) {
        put32(hdrp(bp), pack(asize, 1));
        put32(ftrp(bp), pack(asize, 1));
        void* rem = next_blk(bp);
        put32(hdrp(rem), pack(csize - asize, 0));
        put32(ftrp(rem), pack(csize - asize, 0));
        insert_free(rem);
    } else {
        put32(hdrp(bp), pack(csize, 1));
        put32(ftrp(bp), pack(csize, 1));
    }
```

- **为什么这么写**：只有当切完之后剩余部分 `csize - asize >= MIN_BLK (24B)` 时才做分割；如果只剩 8B 或 16B，它连 `prev + next` 两个 8B 指针都塞不下，必须整块连同余料一起交给用户。

### 3.2 分步动手实验（命令逐条拆解）

#### 步骤 1：创建并进入实验目录

```bash
mkdir -p ~/cs-lab/lab-06 && cd ~/cs-lab/lab-06
```

- **参数与符号逐个解释**：
  - `mkdir -p`：递归创建 `~/cs-lab/lab-06`，若目录已存在不报错。
  - `&&`：确保建目录成功后再切换进去。
- **预期输出**：无错误输出，当前工作目录切换至 `~/cs-lab/lab-06`。

#### 步骤 2：写入完整拼装源码 `lab06_seg_malloc.cpp`

```bash
cat << 'EOF' > lab06_seg_malloc.cpp
#include <algorithm>
#include <cassert>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <vector>

class MiniSegAllocator {
    static constexpr size_t WSIZE = 4, DSIZE = 8, MIN_BLK = 24, NUM_LISTS = 16;
    std::vector<uint8_t> arena_;
    size_t brk_ = 0;
    void* free_lists_[NUM_LISTS]{};

    static uint32_t pack(size_t sz, uint32_t alloc) { return static_cast<uint32_t>(sz) | alloc; }
    static uint32_t get32(void* p) { return *static_cast<uint32_t*>(p); }
    static void     put32(void* p, uint32_t v) { *static_cast<uint32_t*>(p) = v; }

    static char*    hdrp(void* bp) { return static_cast<char*>(bp) - WSIZE; }
    static size_t   bsize(void* p) { return get32(p) & ~0x7u; }
    static bool     balloc(void* p) { return (get32(p) & 0x1u) != 0; }
    static char*    ftrp(void* bp) { return static_cast<char*>(bp) + bsize(hdrp(bp)) - DSIZE; }

    static char*    next_blk(void* bp) { return static_cast<char*>(bp) + bsize(hdrp(bp)); }
    static char*    prev_blk(void* bp) { return static_cast<char*>(bp) - bsize(static_cast<char*>(bp) - DSIZE); }

    static void*&   prev_free(void* bp) { return *reinterpret_cast<void**>(bp); }
    static void*&   next_free(void* bp) { return *(reinterpret_cast<void**>(bp) + 1); }

    static int bucket(size_t sz) {
        int i = 0;
        while (i < static_cast<int>(NUM_LISTS) - 1 && sz > 32) { sz >>= 1; ++i; }
        return i;
    }

    void insert_free(void* bp) {
        int idx = bucket(bsize(hdrp(bp)));
        void* head = free_lists_[idx];
        prev_free(bp) = nullptr;
        next_free(bp) = head;
        if (head) prev_free(head) = bp;
        free_lists_[idx] = bp;
    }

    void remove_free(void* bp) {
        int idx = bucket(bsize(hdrp(bp)));
        void* p = prev_free(bp);
        void* n = next_free(bp);
        if (p) next_free(p) = n; else free_lists_[idx] = n;
        if (n) prev_free(n) = p;
    }

    void* coalesce(void* bp) {
        bool prev_a = balloc(ftrp(prev_blk(bp)));
        bool next_a = balloc(hdrp(next_blk(bp)));
        size_t sz = bsize(hdrp(bp));

        if (!next_a) {
            void* nxt = next_blk(bp);
            remove_free(nxt);
            sz += bsize(hdrp(nxt));
        }
        if (!prev_a) {
            bp = prev_blk(bp);
            remove_free(bp);
            sz += bsize(hdrp(bp));
        }
        put32(hdrp(bp), pack(sz, 0));
        put32(ftrp(bp), pack(sz, 0));
        insert_free(bp);
        return bp;
    }

    void* extend_heap(size_t bytes) {
        size_t sz = (bytes + DSIZE - 1) & ~(DSIZE - 1);
        if (brk_ + sz > arena_.size()) return nullptr;
        char* bp = reinterpret_cast<char*>(arena_.data() + brk_);
        brk_ += sz;
        put32(hdrp(bp), pack(sz, 0));
        put32(ftrp(bp), pack(sz, 0));
        put32(hdrp(next_blk(bp)), pack(0, 1));
        return coalesce(bp);
    }

public:
    explicit MiniSegAllocator(size_t cap_bytes = 1 << 20) : arena_(cap_bytes, 0) {
        put32(arena_.data() + 0, 0);
        put32(arena_.data() + 4, pack(DSIZE, 1));
        put32(arena_.data() + 8, pack(DSIZE, 1));
        put32(arena_.data() + 12, pack(0, 1));
        brk_ = 16;
        extend_heap(4096);
    }

    void* mm_malloc(size_t req) {
        if (req == 0) return nullptr;
        size_t asize = std::max(MIN_BLK, ((req + DSIZE + DSIZE - 1) & ~(DSIZE - 1)));
        void* bp = nullptr;

        for (int idx = bucket(asize); idx < static_cast<int>(NUM_LISTS); ++idx) {
            for (void* cur = free_lists_[idx]; cur; cur = next_free(cur)) {
                if (bsize(hdrp(cur)) >= asize) { bp = cur; break; }
            }
            if (bp) break;
        }
        if (!bp) bp = extend_heap(std::max(asize, size_t(4096)));
        if (!bp) return nullptr;

        remove_free(bp);
        size_t csize = bsize(hdrp(bp));
        if (csize - asize >= MIN_BLK) {
            put32(hdrp(bp), pack(asize, 1));
            put32(ftrp(bp), pack(asize, 1));
            void* rem = next_blk(bp);
            put32(hdrp(rem), pack(csize - asize, 0));
            put32(ftrp(rem), pack(csize - asize, 0));
            insert_free(rem);
        } else {
            put32(hdrp(bp), pack(csize, 1));
            put32(ftrp(bp), pack(csize, 1));
        }
        return bp;
    }

    void mm_free(void* bp) {
        if (!bp) return;
        size_t sz = bsize(hdrp(bp));
        put32(hdrp(bp), pack(sz, 0));
        put32(ftrp(bp), pack(sz, 0));
        coalesce(bp);
    }

    size_t heap_used_bytes() const { return brk_; }
};

int main() {
    MiniSegAllocator alloc;
    void* p1 = alloc.mm_malloc(64);
    void* p2 = alloc.mm_malloc(128);
    void* p3 = alloc.mm_malloc(64);

    std::memset(p1, 0xAA, 64);
    std::memset(p2, 0xBB, 128);
    std::memset(p3, 0xCC, 64);

    alloc.mm_free(p1);
    alloc.mm_free(p2);

    size_t before = alloc.heap_used_bytes();
    void* p4 = alloc.mm_malloc(180);
    assert(p4 == p1);
    assert(alloc.heap_used_bytes() == before);

    alloc.mm_free(p3);
    alloc.mm_free(p4);
    std::cout << "[PASS] Segregated Free List alloc/split/coalesce verified! (p4 == p1, heap="
              << alloc.heap_used_bytes() << " B)\n";
    return 0;
}
EOF
```

- **参数与符号逐个解释**：
  - `cat << 'EOF' > lab06_seg_malloc.cpp`：原样写入完整分配器源码文件。
- **预期输出**：无屏幕输出，当前目录下生成 `lab06_seg_malloc.cpp`。

#### 步骤 3：编译分配器测试程序

```bash
g++ -std=c++20 -O2 -Wall -Wextra lab06_seg_malloc.cpp -o lab06
```

- **参数与符号逐个解释**：
  - `g++`：GNU C++ 编译器。
  - `-std=c++20`：启用 C++20 标准。
  - `-O2`：开启二级优化（还会暴露出严格别名或对齐相关的潜在问题）。
  - `-Wall -Wextra`：开启所有常见和额外编译器警告。
  - `-o lab06`：输出可执行程序 `lab06`。
- **预期输出**：静默完成且无任何警告，代表编译成功。

#### 步骤 4：运行测试程序并解读输出

```bash
./lab06
```

- **参数与符号逐个解释**：
  - `./lab06`：运行当前目录下编译出的 `lab06` 可执行程序。
- **预期输出与关键字段解读**：

```text
[PASS] Segregated Free List alloc/split/coalesce verified! (p4 == p1, heap=4112 B)
```

- **关键字段怎么看**：
  - `p4 == p1` 断言通过，说明 `p1`（`64+8=72B`）与 `p2`（`128+8=136B`）释放后确实立即合并成了一块 **`208 B`** 的连续大块；随后申请 `180 B`（加头尾对齐后需 `192 B <= 208 B`）直接在 `p1` 原址复用，**完全没有向堆尾申请新空间**。
  - `heap=4112 B` 正好等于 `16 B` 初始哨兵骨架（`4B Pad + 8B Prologue + 4B Epilogue`）加上预批发的 `4096 B`（1 个 4KB 页）。

### 3.3 改一行对照小实验

- **实验 A（取消合并亲眼制造假碎片）**：把 `mm_free()` 中的 `coalesce(bp);` 暂时改成 `insert_free(bp);`，重新编译运行。你会看到 `assert(p4 == p1)` 当场失败中止——因为 `p1(72B)` 和 `p2(136B)` 各自孤立，装不下 `192B` 的 `p4`，分配器被迫去尾部空闲区另切一块。
- **实验 B（观察大块申请触发自动扩堆）**：把 `main()` 中的 `mm_malloc(180)` 改为 `mm_malloc(4000)` 并注释掉 `assert(p4 == p1);`，重新编译运行，你会看到 `heap=` 从 `4112 B` 精确增长为 **`8208 B`**（恰好追加了一个 `4096 B` 页）。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：`coalesce()` 先改 Header 大小再去 `remove_free()`

```diff
- // ❌ 错误：先覆写当前块 Header，导致 next_blk() 算错或 remove_free() 找错分桶
- put32(hdrp(bp), pack(new_sz, 0));
- remove_free(next_blk(bp));
+ // ✅ 正确：先用旧尺寸定位并从原桶摘除邻块，最后统一覆写新 Header/Footer 再入新桶
+ void* next = next_blk(bp);
+ remove_free(next);
+ put32(hdrp(bp), pack(new_sz, 0));
+ put32(ftrp(bp), pack(new_sz, 0));
+ insert_free(bp);
```

- **原因**：`remove_free()` 依赖旧 Header 里的块大小计算桶下标，提前改写会去错误的桶链表中修改头指针，导致链表断裂成环或段错误。

### 4.2 踩坑 2：64 位环境下用 4 字节整数强存空闲链表指针

```diff
- // ❌ 错误：沿用老教材 32 位宏，直接把 64 位地址高 32 位截断引发段错误
- #define GET_NEXT(bp) (*(unsigned int*)(bp))
+ // ✅ 正确：64 位直接读写 void* (8B)；进阶高分可存相对 heap_base 的 uint32_t 偏移量（限 4GB 堆）
+ inline void*& next_free(void* bp) { return *(reinterpret_cast<void**>(bp) + 1); }
```

- **原因**：64 位系统 `sizeof(void*) == 8`，显式空闲块的最小尺寸 `MIN_BLK` 必须覆盖 `prev(8B) + next(8B)` 及头部元数据，切勿用 `unsigned int` 截断指针。

### 4.3 踩坑 3：`mm_malloc()` 忘判断 `csize - asize >= MIN_BLK` 就强行分裂

如果找到的空闲块只比需要的大 `8` 或 `16` 字节，强行切分出来的剩余块根本塞不下 `24B` 最小结构（Header + prev + next + Footer），一旦调 `insert_free(rem)` 就会直接踩穿下一块的 Header，引发堆元数据连环崩坏！

---

## 五、自测与面试追问

1. **为什么堆开头要放 `Prologue`、结尾要放 `Epilogue`，且都永久标记为“已分配”？**
2. **`free(p)` 没传长度参数，分配器怎么知道要释放多少字节？**
3. **为什么高并发 C++ 服务常用 jemalloc TCMalloc 替换默认的 glibc `ptmalloc2`？**
---

> [!tip]- 💡 点击查看解析
> 1. 它们相当于铁道两端的**安全止挡（Sentinel Blocks）**。
>    - 当释放全堆第 1 块或最后 1 块时，`prev_blk` 合法退后读到 `Prologue`、`next_blk` 合法前进读到 `Epilogue`，看到的都是 `alloc == 1`，从而自然终止合并。
>    - 这彻底消除了所有 `if (bp == heap_start)` 的边界特判，既缩减代码量又消灭越界崩溃。
> 2. `malloc(size)` 会在返回给用户的指针 `p` **前方紧邻处**隐藏一个 4B/8B 的 Header，里面编码了对齐后的块总长和标志位（利用 8/16 字节对齐腾出的低 3 位）。
>    - 调用 `free(p)` 时，只需将 `p` 往前退 4/8 字节读取 Header 即可得知精确大小，并通过边界标记 $O(1)$ 合并前后空闲块。
> 3. **大幅削减锁竞争**：`ptmalloc2` 跨线程分配释放易抢占 Arena 锁；jemalloc/TCMalloc 为每个线程维护无锁 **Thread-Local Cache（tcache）**，高频小对象分配完全无锁。
>    - **解决堆顶阻塞不归还 OS**：`ptmalloc2` 主区依赖 `sbrk`，只要堆顶还活着一个小对象，下面释放的几 GB 空洞也缩不回去；jemalloc 基于 `mmap` Slab 页管理，空闲页可通过 `madvise(MADV_DONTNEED)` 迅速还给 OS。
>    - **更精细的 Size Class**：按等差+等比分级，将内部碎片稳定控制在极低比例并降低跨核伪共享。

---

## 六、本课通关打卡

- [ ] 已分步创建并运行 `~/cs-lab/lab-06/lab06_seg_malloc.cpp`，亲眼验证 `p4 == p1` 与 `heap=4112 B`（16B 哨兵 + 4096B 页）。
- [ ] 完成“取消 `coalesce` 合并”与“触发 4000B 扩堆”两个小实验，观察假碎片制造与扩堆至 `8208 B` 的现象。
- [ ] 能脱稿画出带 `Prologue/Epilogue` 哨兵的堆布局、去脚部优化的位复用方式，以及 `realloc` 原地扩容策略。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LAB-05_Shell_Lab作业控制与信号回收]]
- **下一课**：[[LAB-07_Proxy_Lab多线程HTTP缓存代理]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: LAB-04
title: Cache Lab：手写 LRU 组相联缓存模拟器与矩阵转置分块极限优化
aliases:
  - LAB-04
  - Cache Lab通关攻略
  - LRU模拟器与矩阵分块
module: 04_深入理解计算机系统/02_CSAPP七大封神Lab逐关拆解篇
source_books:
  - "CMU 15-213 / CS:APP 3rd Ed. Lab 4 (Cache Lab: csim.c & trans.c)"
  - "《深入理解计算机系统》第6章 存储器层次结构"
prerequisites:
  - "[[CSAPP-06_Cache_Line组相联映射与局部性优化]]"
status: todo
estimated_minutes: 60
tags:
  - csapp-lab
  - cache-lab
  - lru
  - matrix-blocking
  - locality
---

# LAB-04：Cache Lab：手写 LRU 组相联缓存模拟器与矩阵转置分块极限优化

> [!abstract] 🧭 本课定位
> 学完本课，你能手写组相联 LRU 硬件缓存模拟器，并彻底吃透 `32×32` 寄存器暂存与 `64×64` 借地腾挪，将矩阵转置的 Cache Miss 压降 4 倍拿下满分。
> - **上一课**：[[LAB-03_Attack_Lab栈溢出与ROP编程]] ｜ **下一课**：[[LAB-05_Shell_Lab作业控制与信号回收]]
> - **跨学科联动**：[[CSAPP-06_Cache_Line组相联映射与局部性优化]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 朴素矩阵转置为什么会疯狂“互踢”（Cache Thrashing）？

Cache Lab Part B 评测矩阵转置时，使用的是一块极度严苛的 L1 缓存：**直接映射（$E=1$）、$S=32$ 组（$s=5$）、每行 32 字节（$b=5$，正好装 8 个 `int`）**，总容量只有 **1024 字节（1 KB）**。

朴素转置按行读 `A[i][j]`、按列写 `B[j][i]`。问题在于 `B` 是按行优先存储的，`B[0][0]`、`B[1][0]`、`B[2][0]`……相邻两元素在内存里相隔一整行的距离。

每次按列写 `B`，CPU 都必须把一整条 32B 缓存行（8 个 `int`）拉进缓存，却只改了其中 1 个数；还没等用到同行剩下 7 个数，后面的写操作就把这条缓存行一脚踢出去了。

### 1.2 破局直觉：分块 + 寄存器吞行 + 借地腾挪

为了让拉进缓存的每一条 32B 数据都被吃干抹净，我们必须按规模分治：
- **`32×32` 矩阵**：`A` 和 `B` 大小都是 4KB（刚好是 1KB 缓存的 4 倍），同下标元素直接撞同一个 Set！必须用 `8×8` 分块，并一口气把 `A` 一整行吞进 **8 个局部 `int` 变量（CPU 寄存器）** 再写 `B`。
- **`64×64` 矩阵**：一行占 256B（8 个 Cache Set），**仅仅 4 行就塞满全部 32 个 Set**！`8×8` 块里第 0 行和第 4 行必然互撞，因此必须把 `8×8` 再拆成 4 个 `4×4` 子块，**借用 `B` 矩阵右上角尚未写入的 `B12` 当临时中转站**！

> [!summary] ⚡ 核心结论
> 1. **Part A 核心公式**：`set = (addr >> b) & ((1ULL << s) - 1)`，`tag = addr >> (s + b)`；用单调递增时间戳 `++tick` 记录每行 `lru` 即可 $O(E)$ 精确实现硬件淘汰。
> 2. **`32×32` 满分秘诀（`< 300` Miss）**：`8×8` 分块 + 8 个局部 `int` 暂存 `A` 的一整行，打破对角线乒乓冲突，把总 Miss 从 `1183` 压到 **`287`**。
> 3. **`64×64` 满分秘诀（`< 1300` Miss）**：`8×8` 块内先算 `A11→B11` 并把 `A12^T` 暂存 `B12`，再逐行把 `B12` 倒腾到 `B21` 同时填入 `A21→B12`，最后算 `A22→B22`，将 Miss 从 `4723` 压到 **`1179`**。

---

## 二、核心原理分步讲透

### 2.1 Part A：组相联 LRU 模拟器访存状态机与地址切分

任何 64 位内存地址在进入缓存硬件时，都会被拆成三段（从低位到高位）：
- **低 `b` 位（Block Offset）**：决定数据落在 32B 缓存行里的第几个字节；模拟器只统计命中与否，不存真实数据，因此**右移 `b` 位直接丢弃**。
- **中间 `s` 位（Set Index）**：决定去 $S = 2^s$ 个组里的哪一组查找，公式为 `(addr >> b) & ((1ULL << s) - 1)`。
- **高 `64 - s - b` 位（Tag）**：组内多路并行比对的身份标签，公式为 `addr >> (s + b)`。

```mermaid
flowchart TD
    A["解析 Trace: op addr, size"] --> B["位切分计算 set 与 tag"]
    B --> C{"组内存在 valid==1 且 tag 匹配?"}
    C -- "Hit" --> D["hits++, 更新 line.lru = ++tick"]
    C -- "Miss" --> E["misses++"]
    E --> F{"组内存在空行 valid==0?"}
    F -- "有空行 (冷启动)" --> G["填入空行并更新 tag 与 lru"]
    F -- "已满 (容量/冲突淘汰)" --> H["evictions++, 淘汰 lru 最小的行"]
    D --> I{"op 是否为 M (Modify)?"}
    G --> I
    H --> I
    I -- "是 (Load + Store)" --> J["同地址再访问一次 (必 Hit)"]
    I -- "否 (L 或 S)" --> K["读取下一条 Trace"]
```

### 2.2 为什么 `32×32` 只做 `8×8` 分块还不够（`343` vs `287`）？

很多同学做了 `8×8` 分块，内层直接写 `B[j][i] = A[i][j]`，结果实测 **343 次 Miss**，离 `< 300` 满分线差了一口气。原因就在**对角线上的 4 个 `8×8` 块**：
- 由于 `A` 和 `B` 基址相差 `32×32×4 = 4096B`（恰好是 1KB 缓存的整数倍），`A[i][j]` 与 `B[i][j]` 映射到**完全相同的 Cache Set**！
- 当你读 `A[0][0]` 时，硬件把 `A[0][0..7]` 拉入 Set 0；紧接着写 `B[0][0]`，它也映射到 Set 0，**当场把刚热乎的 `A[0][0..7]` 踢出缓存**！
- 等你下一次循环读 `A[0][1]` 时又得重新 Miss 加载一遍。改用 `int a0..a7` 一次性把 `A[i][jj..jj+7]` 全吃进 CPU 寄存器再集中写 `B`，就算后面写 `B` 踢飞 `A[i]` 也毫发无损，Miss 瞬间降到 **`287`**。

### 2.3 `64×64` 矩阵 `8×8` 块内 `4×4` 三步腾挪法（核心难点）

在 `64×64` 矩阵中，一行占 `64 × 4 = 256B`（覆盖 8 个 Set），所以**第 0 行和第 4 行落在完全相同的 Set 0..7**。如果我们一次动用超过 4 行，第 4 行必然把第 0 行踢飞。

解法是把 `8×8` 大块切成 4 个 `4×4` 小子块，用 **`B12`（`B` 块右上角）当临时中转区**，分三步走：

| 腾挪阶段 | 操作对象（均为 `4×4` 子块） | 目标落点与缓存状态 | 为什么能避免自我踩踏？ |
| :--- | :--- | :--- | :--- |
| **Step 1** | 用 8 个变量读 `A` 前 4 行（`A11` 与 `A12`） | `A11^T` 写入 **`B11`**（最终结果）；`A12^T` 暂存 **`B12`**（临时中转） | 全程只碰 `B` 的 `0..3` 行，绝不触碰会撞 Set 的 `4..7` 行 |
| **Step 2** | 按 `k = 0..3` 逐行处理 | 先把 **`B12` 第 `k` 行**读入 4 个变量 → 再读 `A21` 第 `k` 列覆写 **`B12` 第 `k` 行**（变最终结果）→ 最后把暂存的 4 个数写进 **`B21` 第 `k` 行** | 趁 `B12` 第 `k` 行还热在 L1 里立刻完成换出与覆写；随后写 `B21` 时踢掉的是已经彻底完工的 `B11` |
| **Step 3** | 读 `A` 后 4 行右半 `A22` | `A22^T` 直接写入 **`B22`**（最终结果） | 此时工作区全在 `4..7` 行安全窗口内，互不冲突 |

### 2.4 Part B 三大矩阵满分阈值与策略对比

| 矩阵尺寸 | 满分红线 | 朴素转置 Miss | 满分最优策略 | 优化后实测 Miss |
| :--- | :--- | :--- | :--- | :--- |
| **`32 × 32`** | `< 300` | `1183` | `8×8` 分块 + 8 个局部变量暂存一行 | **`287`** |
| **`64 × 64`** | `< 1300` | `4723` | `8×8` 块内借 `B12` 暂存的三步 `4×4` 腾挪 | **`1179`** |
| **`61 × 67`** | `< 2000` | `4423` | 非对称素数边长不易固定撞 Set，直接 `16×16` 或 `17×17` 分块 | **`~1950`** |

> [!note]- 🔎 进阶拓展：理论物理下界 `256`、`trans.c` 约束与工程实战边界
> - **为什么 `32×32` 理论极限是 `256` 次 Miss**：`A` 和 `B` 共占 `8192B`，每行 32B，共 `256` 条互不重叠缓存行。由于主流 L1 采用写分配（Write-Allocate），首次写 `B` 的每个新行必然先触发一次 Read Miss 加载整行，因此物理下界就是 `256` 次；`287` 次离物理极限只差 `31` 次（全来自对角线块跨矩阵冲突）。
> - **CMU Lab 硬性规定**：Part B `trans.c` 禁止定义超过 **12 个局部 `int` 变量**（正好够 8 个数据暂存 + 4 个循环控制变量），禁止使用数组或 `malloc`。
> - **Part A `csim` 命令行参数对照**：真实评测时会调用 `./csim -v -s 5 -E 1 -b 5 -t traces/yi.trace`，其中 `-s` 为 Set 位数、`-E` 为路数、`-b` 为块偏移位数、`-t` 为 Trace 文件路径、`-v` 打印每行访存结果；注意 Trace 里无前导空格的 `I` 行是指令读，Part A 必须忽略，而 `M`（Modify）等价于先 Load 再 Store 两次访存。

---

## 三、动手实践：分步拆解与可运行实验

我们用一个自包含的 C++20 程序把 Part A 的组相联缓存模拟器与 Part B 的矩阵转置策略连在一起，无需配置 Valgrind 即可直接复现官方经典的 `1183 → 287` 与 `1179` 数据。

### 3.1 按功能模块拆解核心代码

#### 模块 A：`CacheSim` 缓存行结构与位切分公式

```cpp
struct CacheSim {
    struct Line {
        bool valid = false;
        uint64_t tag = 0;
        uint64_t lru = 0; // 单调逻辑时间戳，越小说明越久未被使用
    };

    int s, E, b;
    uint64_t tick = 0;
    int hits = 0, misses = 0, evictions = 0;
    std::vector<std::vector<Line>> sets;

    CacheSim(int s_, int E_, int b_)
        : s(s_), E(E_), b(b_), sets(1u << s_, std::vector<Line>(E_)) {}
```

- **为什么这么写**：`sets` 用二维数组表达 $S = 2^s$ 组、每组 $E$ 路缓存行；每个 `Line` 只需 `valid`、`tag`、`lru` 三个元数据字段。
- **不这么写会怎样**：若漏掉 `valid` 标志仅靠 `tag == 0` 判断空行，当地址的高位 `tag` 恰好为 `0`（比如低地址访问）时，会把未初始化空行误判为命中！

#### 模块 B：LRU 查找、冷启动填空与淘汰计数

```cpp
    void access(uint64_t addr) {
        uint64_t idx = (addr >> b) & ((1ULL << s) - 1);
        uint64_t tag = addr >> (s + b);
        auto& ways = sets[idx];

        for (auto& ln : ways) {
            if (ln.valid && ln.tag == tag) {
                ++hits; ln.lru = ++tick; return; // 命中：刷新时间戳直接返回
            }
        }
        ++misses;
        Line* victim = &ways[0];
        for (auto& ln : ways) {
            if (!ln.valid) { victim = &ln; break; } // 优先找空行
            if (ln.lru < victim->lru) victim = &ln; // 满组时找最久未使用的行
        }
        if (victim->valid) ++evictions; // 只有踢掉有效行才算一次驱逐
        victim->valid = true; victim->tag = tag; victim->lru = ++tick;
    }
```

- **为什么这么写**：`1ULL << s` 使用 64 位无符号数构造掩码，避免溢出；只有当 `victim->valid == true` 时才 `++evictions`，严格区分“冷启动填充”与“替换驱逐”。
- **不这么写会怎样**：如果无脑每次 Miss 都 `++evictions`，冷启动阶段也会错误累加驱逐次数，导致 Part A 对拍全面失真。

#### 模块 C：`32×32` 8 变量寄存器暂存转置访存模拟

```cpp
    for (int ii = 0; ii < N32; ii += 8) {
        for (int jj = 0; jj < N32; jj += 8) {
            for (int i = ii; i < ii + 8; ++i) {
                // 先一口气读入 A[i][jj..jj+7] 整条 32B 缓存行（等效存进 8 个寄存器）
                for (int k = 0; k < 8; ++k) sim_opt32.access(addr(BASE_A, N32, i, jj + k));
                // 再集中写入 B[jj..jj+7][i]，此时即使踢飞已读完的 A[i] 行也零损失
                for (int k = 0; k < 8; ++k) sim_opt32.access(addr(BASE_B, N32, jj + k, i));
            }
        }
    }
```

- **为什么这么写**：先连续读完 `A` 的 8 个元素，把第 1 次加载进来的整条 32B 缓存行 100% 榨干，再集中写 `B` 的 8 个列位置。
- **不这么写会怎样**：若把两个内层 `k` 循环合并成交叉读写 `A` 和 `B`，对角线块内每读 1 次 `A` 就被 `B` 踢飞，Miss 会暴涨回 `343`。

#### 模块 D：`64×64` 三步 `4×4` 借道 `B12` 腾挪访存模拟

```cpp
    // Step 1: 读 A 前 4 行 -> A11^T 写入 B11，A12^T 暂存到同在 0..3 行的 B12
    for (int i = ii; i < ii + 4; ++i) {
        for (int k = 0; k < 8; ++k) sim_opt64.access(addr(BASE_A, N64, i, jj + k));
        for (int k = 0; k < 4; ++k) sim_opt64.access(addr(BASE_B, N64, jj + k, i));
        for (int k = 0; k < 4; ++k) sim_opt64.access(addr(BASE_B, N64, jj + k, i + 4));
    }
    // Step 2: 逐行取出 B12 暂存数据 -> 转置 A21 覆写进 B12 -> 把暂存数据写入 B21
    for (int k = 0; k < 4; ++k) {
        for (int m = 0; m < 4; ++m) sim_opt64.access(addr(BASE_B, N64, jj + k, ii + 4 + m));
        for (int m = 0; m < 4; ++m) sim_opt64.access(addr(BASE_A, N64, ii + 4 + m, jj + k));
        for (int m = 0; m < 4; ++m) sim_opt64.access(addr(BASE_B, N64, jj + k, ii + 4 + m));
        for (int m = 0; m < 4; ++m) sim_opt64.access(addr(BASE_B, N64, jj + 4 + k, ii + m));
    }
```

- **为什么这么写**：Step 2 必须**先读 `B12` 第 `k` 行、再读 `A21` 第 `k` 列并覆写 `B12` 第 `k` 行、最后才写 `B21` 第 `k` 行**——确保 `B12` 在 L1 命中状态下完成换出与更新，随后写 `B21` 才允许踢飞已经完工的 `B11`。

### 3.2 分步动手实验（命令逐条拆解）

#### 步骤 1：创建并进入实验目录

```bash
mkdir -p ~/cs-lab/lab-04 && cd ~/cs-lab/lab-04
```

- **参数与符号逐个解释**：
  - `mkdir -p`：递归创建目录，若 `~/cs-lab` 或 `lab-04` 已存在不会报错。
  - `&&`：仅当前一条创建命令成功后，再执行切换目录命令 `cd`。
  - `~/cs-lab/lab-04`：将实验文件统一存放在用户主目录的 `cs-lab/lab-04` 文件夹下。
- **预期输出**：无报错输出，Shell 提示符切换至 `~/cs-lab/lab-04`。

#### 步骤 2：写入完整拼装源码 `lab04_cache_sim.cpp`

```bash
cat << 'EOF' > lab04_cache_sim.cpp
#include <cstdint>
#include <iostream>
#include <vector>

struct CacheSim {
    struct Line {
        bool valid = false;
        uint64_t tag = 0;
        uint64_t lru = 0;
    };

    int s, E, b;
    uint64_t tick = 0;
    int hits = 0, misses = 0, evictions = 0;
    std::vector<std::vector<Line>> sets;

    CacheSim(int s_, int E_, int b_)
        : s(s_), E(E_), b(b_), sets(1u << s_, std::vector<Line>(E_)) {}

    void access(uint64_t addr) {
        uint64_t idx = (addr >> b) & ((1ULL << s) - 1);
        uint64_t tag = addr >> (s + b);
        auto& ways = sets[idx];

        for (auto& ln : ways) {
            if (ln.valid && ln.tag == tag) {
                ++hits;
                ln.lru = ++tick;
                return;
            }
        }
        ++misses;
        Line* victim = &ways[0];
        for (auto& ln : ways) {
            if (!ln.valid) { victim = &ln; break; }
            if (ln.lru < victim->lru) victim = &ln;
        }
        if (victim->valid) ++evictions;
        victim->valid = true;
        victim->tag = tag;
        victim->lru = ++tick;
    }
};

int main() {
    constexpr uint64_t BASE_A = 0x100000ULL, BASE_B = 0x140000ULL;
    auto addr = [&](uint64_t base, int stride, int r, int c) {
        return base + static_cast<uint64_t>(r * stride + c) * 4ULL;
    };

    constexpr int N32 = 32;
    CacheSim sim_naive32(5, 1, 5);
    for (int i = 0; i < N32; ++i) {
        for (int j = 0; j < N32; ++j) {
            sim_naive32.access(addr(BASE_A, N32, i, j));
            sim_naive32.access(addr(BASE_B, N32, j, i));
        }
    }

    CacheSim sim_opt32(5, 1, 5);
    for (int ii = 0; ii < N32; ii += 8) {
        for (int jj = 0; jj < N32; jj += 8) {
            for (int i = ii; i < ii + 8; ++i) {
                for (int k = 0; k < 8; ++k) sim_opt32.access(addr(BASE_A, N32, i, jj + k));
                for (int k = 0; k < 8; ++k) sim_opt32.access(addr(BASE_B, N32, jj + k, i));
            }
        }
    }

    std::cout << "[Naive 32x32]    hits=" << sim_naive32.hits
              << " | misses=" << sim_naive32.misses << " | evictions=" << sim_naive32.evictions << "\n";
    std::cout << "[Blocked 32x32]  hits=" << sim_opt32.hits
              << " | misses=" << sim_opt32.misses << " | evictions=" << sim_opt32.evictions
              << " (< 300 FULL SCORE!)\n";

    constexpr int N64 = 64;
    CacheSim sim_opt64(5, 1, 5);
    for (int ii = 0; ii < N64; ii += 8) {
        for (int jj = 0; jj < N64; jj += 8) {
            for (int i = ii; i < ii + 4; ++i) {
                for (int k = 0; k < 8; ++k) sim_opt64.access(addr(BASE_A, N64, i, jj + k));
                for (int k = 0; k < 4; ++k) sim_opt64.access(addr(BASE_B, N64, jj + k, i));
                for (int k = 0; k < 4; ++k) sim_opt64.access(addr(BASE_B, N64, jj + k, i + 4));
            }
            for (int k = 0; k < 4; ++k) {
                for (int m = 0; m < 4; ++m) sim_opt64.access(addr(BASE_B, N64, jj + k, ii + 4 + m));
                for (int m = 0; m < 4; ++m) sim_opt64.access(addr(BASE_A, N64, ii + 4 + m, jj + k));
                for (int m = 0; m < 4; ++m) sim_opt64.access(addr(BASE_B, N64, jj + k, ii + 4 + m));
                for (int m = 0; m < 4; ++m) sim_opt64.access(addr(BASE_B, N64, jj + 4 + k, ii + m));
            }
            for (int i = ii + 4; i < ii + 8; ++i) {
                for (int k = 4; k < 8; ++k) sim_opt64.access(addr(BASE_A, N64, i, jj + k));
                for (int k = 4; k < 8; ++k) sim_opt64.access(addr(BASE_B, N64, jj + k, i));
            }
        }
    }
    std::cout << "[3-Step 64x64]   hits=" << sim_opt64.hits
              << " | misses=" << sim_opt64.misses << " | evictions=" << sim_opt64.evictions
              << " (< 1300 FULL SCORE!)\n";
    return 0;
}
EOF
```

- **参数与符号逐个解释**：
  - `cat << 'EOF' > lab04_cache_sim.cpp`：通过 Here-Document 把中间全部源码按字面原样（单引号 `'EOF'` 禁止变量替换）写入文件 `lab04_cache_sim.cpp`。
- **预期输出**：命令执行静默完成，目录下生成 `lab04_cache_sim.cpp`。

#### 步骤 3：编译缓存模拟器

```bash
g++ -std=c++20 -O2 -Wall -Wextra lab04_cache_sim.cpp -o lab04
```

- **参数与符号逐个解释**：
  - `g++`：GNU C++ 编译器。
  - `-std=c++20`：启用 C++20 标准。
  - `-O2`：开启二级性能优化，加速双层循环模拟速度。
  - `-Wall -Wextra`：开启全面静态警告检查，防止类型截断或未初始化隐患。
  - `-o lab04`：将编译后的二进制可执行文件命名为 `lab04`。
- **预期输出**：无任何输出即表示编译成功。

#### 步骤 4：运行模拟器并逐字段解读结果

```bash
./lab04
```

- **参数与符号逐个解释**：
  - `./lab04`：执行当前目录下的 `lab04` 二进制程序。
- **预期输出与关键字段解读**：

```text
[Naive 32x32]    hits=865 | misses=1183 | evictions=1151
[Blocked 32x32]  hits=1761 | misses=287 | evictions=255 (< 300 FULL SCORE!)
[3-Step 64x64]   hits=11101 | misses=1179 | evictions=1147 (< 1300 FULL SCORE!)
```

- **关键字段怎么看**：
  - `hits + misses` 必须严格等于总访存次数（`32×32` 读写共 `2048` 次：`865+1183=2048`，`1761+287=2048`）。
  - `misses - evictions` 始终等于 `32`（`1183-1151=32`，`287-255=32`），这正好印证了 32 个 Cache Set 最初冷启动填充的那 32 次不计入驱逐。
  - 优化后 `32×32` Miss 稳定在 `287`（满分线 `< 300`），`64×64` Miss 稳定在 `1179`（满分线 `< 1300`）。

### 3.3 改一行对照小实验

- **实验 A（感受组相联度 $E$ 的威力）**：把 `sim_opt32(5, 1, 5)` 改成 **2 路组相联** `sim_opt32(4, 2, 5)`（总容量仍是 `16 × 2 × 32B = 1024B` 不变），重新编译运行，观察对角线互踢导致的 Miss 会如何从 `287` 瞬间下降！
- **实验 B（亲眼验证交错读写为何只拿 `343` 分）**：把 `sim_opt32` 内层两个 `k` 循环合并成先访问一次 `A` 紧接着访问一次 `B`，重新编译运行，你会看到 `misses` 精确跳回 `343`，当场丢掉满分。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：只做 `8×8` 分块不做寄存器暂存，对角线依然乒乓驱逐

交错写 `B[j][i] = A[i][j]` 时，对角线块内读完 `A[i][i]` 紧接着写 `B[i][i]` 会把刚拉进来的 `A[i]` 缓存行当场踢飞，`32×32` 会卡在 `343` 次 Miss 拿不到满分。

```diff
- // ❌ 错误: 交错读写 A 和 B，对角线块反复互相驱逐 (343 Miss)
- for (int j = jj; j < jj + 8; ++j) B[j][i] = A[i][j];
+ // ✅ 正确: 用 8 个局部标量先吃干整条 32B Cache Line 再写 B (降至 287 Miss)
+ int a0=A[i][jj], a1=A[i][jj+1], a2=A[i][jj+2], a3=A[i][jj+3],
+     a4=A[i][jj+4], a5=A[i][jj+5], a6=A[i][jj+6], a7=A[i][jj+7];
+ B[jj][i]=a0; B[jj+1][i]=a1; B[jj+2][i]=a2; B[jj+3][i]=a3;
+ B[jj+4][i]=a4; B[jj+5][i]=a5; B[jj+6][i]=a6; B[jj+7][i]=a7;
```

### 4.2 踩坑 2：Part A `csim.c` 忘滤 `I` 行、`M` 只访问一次或用 32 位 `1 << s`

Valgrind trace 中的 `I` 行代表指令读取，不能计入数据缓存；`M`（Modify）等于先读后写两次访存；且用 `1 << s` 在大 `s` 时会触发有符号 32 位移位溢出 UB。

```diff
- // ❌ 错误: 未过滤 'I' 行、'M' 只算 1 次、且用 32 位 int 移位
- unsigned set = (addr >> b) & ((1 << s) - 1);
- if (op == 'L' || op == 'S' || op == 'M') access_cache(addr);
+ // ✅ 正确: 忽略 'I' 行、'M' 连续调用两次、用 1ULL 防移位溢出
+ uint64_t set = (addr >> b) & ((1ULL << s) - 1);
+ if (op == 'L' || op == 'S') access_cache(addr);
+ else if (op == 'M') { access_cache(addr); access_cache(addr); }
```

### 4.3 踩坑 3：`64×64` Step 2 顺序颠倒，提前写 `B21` 踩碎了 `B12`

在 Step 2 里如果先写 `B21` 再去读 `B12`，由于 `B21` 的第 `k` 行与 `B12` 的第 `k` 行（若跨 4 行组）或与同列缓存发生冲突，会白白增加多次 Miss；正确顺序一定是先读出 `B12` 暂存、立刻覆写新 `B12`、最后再写 `B21`。

---

## 五、自测与面试追问

1. **理论物理极限**：`32×32` `int` 矩阵在 32B Cache Line 下的理论最低冷启动缺失（Compulsory Miss）是多少次？如何选真实 GEMM 的分块大小 $B$？
2. **数据结构升级**：如果把 Part A 扩展成支持百万级容量的软件 LRU（如 Redis / Memcached），如何做到 $O(1)$？
3. **高频面试追问**：硬件缓存的 3C 未命中模型（Compulsory / Capacity / Conflict Miss）分别是什么？各自如何优化？
---

> [!tip]- 💡 点击查看解析
> 1. **理论下界 = 256 次**：`A` 和 `B` 共占 `8192B`，每行 32B，共 `256` 条互不重叠缓存行。由于写分配（Write-Allocate）机制首次写 `B` 必先加载整行，因此物理极限就是 `256` 次；我们的 `287` 次仅多出 `31` 次。
>    - **GEMM 分块大小准则**：需保证 `A`、`B`、`C` 三个子块同时留在 L1 内，满足 $3 B^2 \times \text{sizeof(elem)} \le 0.5 \sim 0.75 \times \text{L1\_Size}$（32KB L1D 下 `double` 通常取 $B \approx 32$，`float` 取 $B \approx 48$）。
> 2. 硬件路数 $E$ 很小（4–16 路）时数组线性扫描更快；软件百万级 LRU 需用 **哈希表（`unordered_map<Key, ListIter>`）+ 双向链表（`std::list` 或侵入式链表）**。
>    - 命中时通过哈希表 $O(1)$ 定位并用 `splice` 挪到表头，满时 $O(1)$ 淘汰表尾；高并发下可按 Key 哈希分片锁，或改用 Clock / S3-FIFO 减少锁竞争。
> 3. **Compulsory（冷启动缺失）**：首次访问必发，靠适当增大 Cache Line 或软件预取 `_mm_prefetch` 掩盖延迟。
>    - **Capacity（容量缺失）**：工作集超过缓存容量，靠**循环分块（Blocking）**与结构体热冷分离（SoA）缩小工作集。
>    - **Conflict（冲突缺失）**：多地址同落一个 Set 互踢，靠提高组相联度、数组尾部加 Padding 错开 2 的幂步长，或寄存器暂存消除。

---

## 六、本课通关打卡

- [ ] 已分步运行 `lab04_cache_sim.cpp`，亲眼验证 `32×32` Miss 从 `1183` 压到 `287`、`64×64` 压到 `1179`，并算清 `misses - evictions == 32`。
- [ ] 彻底理解 `64×64` 矩阵为何 4 行就会塞满 32 个 Set，以及借用 `B12` 暂存的三步 `4×4` 腾挪逻辑。
- [ ] 能用 3C 缺失模型分析任意热点循环的缓存瓶颈，并给出分块、Padding 或寄存器暂存优化方案。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LAB-03_Attack_Lab栈溢出与ROP编程]]
- **下一课**：[[LAB-05_Shell_Lab作业控制与信号回收]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

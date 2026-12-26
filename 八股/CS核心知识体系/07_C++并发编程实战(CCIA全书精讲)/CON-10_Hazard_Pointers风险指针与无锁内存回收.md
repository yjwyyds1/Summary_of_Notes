---
id: CON-10
title: Hazard Pointers 风险指针与无锁内存回收
aliases:
  - CON-10
  - Hazard_Pointers风险指针
  - 无锁内存回收与SMR
module: 07_C++并发编程实战(CCIA全书精讲)
source_books:
  - "C++ Concurrency in Action (2nd Ed.) Ch.7.2.3 - 7.2.4 Detecting nodes in use with hazard pointers & Reference counting"
  - "ISO/IEC C++26 P2530R3 Hazard Pointers"
prerequisites:
  - "[[CON-09_无锁栈Lock-Free与ABA问题拆解]]"
status: todo
estimated_minutes: 50
tags:
  - cpp20
  - hazard-pointers
  - smr
  - lock-free
  - memory-reclamation
---

# CON-10：Hazard Pointers 风险指针与无锁内存回收

> [!abstract] 🧭 本课定位
> 学完本课，你能彻底搞懂无锁数据结构中“节点什么时候才敢 `delete`”的核心难题，掌握 Hazard Pointers（C++26 标准库核心组件）的二次校验协议、`seq_cst` 对称内存序原理，并亲手拼装出零 UAF、零泄漏的无锁栈内存回收器。
> - **上一课**：[[CON-09_无锁栈Lock-Free与ABA问题拆解]] ｜ **下一课**：[[CON-11_Cache伪共享对齐与并发性能剖析]]
> - **跨学科联动**：[[CON-07_六大内存序与Happens-Before同步图解]] · [[CON-09_无锁栈Lock-Free与ABA问题拆解]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 无锁并发的致命悬崖：谁敢按下 `delete`？

在互斥锁栈中，同一时刻只有一个线程能进入 `pop()`，摘下栈顶节点后当场 `delete` 绝对安全。
但在无锁栈里，当线程 A 刚刚读出栈顶指针 `old_head = P`、正准备解引用 `P->next` 时，线程 B 可能已经抢先把 `P` 弹出栈了。
如果线程 B 弹出 `P` 后立刻执行 `delete P`，线程 A 下一纳秒读取 `P->next` 就会踩中已释放内存（**Use-After-Free, UAF**），程序当场段错误崩溃。

### 1.2 为什么朴素的“在途线程计数”会引发 OOM？

为了避免误删，CCIA 7.2.2 节曾尝试维护一个原子计数器 `threads_in_pop`，记录当前有多少个线程正在执行 `pop()`。
只有当某个线程发现 `threads_in_pop == 1`（全场只有我自己在 `pop`）时，才敢把积压节点一次性释放；否则只能塞进待删链表。
在高并发生产环境中，每时每刻都有线程进出 `pop()`，计数器**永远降不到 1**，待删链表无限膨胀直至耗尽内存（OOM）。

### 1.3 Hazard Pointers（风险指针）的破局思路

既然没法等“所有人都退出函数”，我们只需精确追踪“**此刻到底哪个具体节点正在被别人盯着**”。
Hazard Pointers 在全局维护一块公开的“**请勿删除布告栏**”，每个读线程分到一个专属槽位：
1. **读线程先挂牌**：在解引用节点 `P` 之前，先把地址 `P` 写进自己的布告栏槽位，并再次确认 `P` 仍在栈顶。
2. **删线程先查表**：节点被 CAS 摘除后，扫描整块布告栏——**没人盯着的节点当场 `delete`；有人盯着的放进待回收链表稍后再删**。

> [!summary] ⚡ 核心结论
> 1. **SMR（安全内存回收）铁律**：只要全系统还有任何一个线程可能解引用节点 `P`，就绝不能调用 `delete P`。
> 2. **保护三部曲缺一不可**：初读 `old_head` -> `seq_cst` 写入风险指针槽位 -> `seq_cst` 二次校验 `head == old_head`（防止挂牌前节点已被删）。
> 3. **最坏内存严格有界**：每个线程同一时刻最多只保护极少数（栈为 1 个）节点，积压未删节点数被数学封死在 $O(N_{\text{threads}})$ 以内，彻底告别 OOM。
> 4. **顺手根治 ABA 问题**：只要线程 A 的风险指针还指着地址 `P`，`P` 就绝不会被释放重用，新节点不可能分到同一地址 `P`，ABA 从物理根源上消失。

---

## 二、核心原理分步讲透

### 2.1 读路径保护与回收路径扫描全景图

```mermaid
flowchart TD
    subgraph Reader["pop() 读线程保护路径"]
        R1["1. 初读: old_head = head.load()"] --> R2["2. 挂牌公示: hp.store(old_head, seq_cst)"]
        R2 --> R3{"3. 二次校验: old_head == head.load(seq_cst) ?"}
        R3 -- "不等 (挂牌前已被抢删, 重新读!)" --> R1
        R3 -- "相等 (成功钉死, 绝对不会变尸体)" --> R4["4. 安全解引用 old_head->next 并发起 CAS"]
        R4 -- "CAS 失败 (被别人抢先弹出)" --> R1
        R4 -- "CAS 成功 (夺得节点所有权)" --> R5["5. 摘牌: hp.store(nullptr, release)"]
    end

    subgraph Reclaim["Retire 与 Reclaim 内存回收路径"]
        R5 --> C1{"6. 扫描全局 HP 表: 还有别人盯着 old_head 吗?"}
        C1 -- "无人引用" --> C2["当场安全 delete old_head"]
        C1 -- "有人盯着" --> C3["挂入待回收链表, 后续顺手批量清理"]
    end
```

### 2.2 为什么写完 `hp` 后必须“二次校验 `head`”？

初学者最常犯的致命错误是：读出 `old_head` 后直接写 `hp.store(old_head)`，紧接着就去读 `old_head->next`。请看缺少二次校验的崩溃时间线：
1. **第 1 拍（初读后挂起）**：线程 A 执行 `old_head = head.load()` 拿到地址 `0x1000`，但**还没来得及写 `hp`** 就被操作系统切走了。
2. **第 2 拍（抢删释放）**：线程 B 进场 CAS 弹出 `0x1000`，扫描布告栏发现**没有任何槽位保护 `0x1000`**，于是合法执行 `delete 0x1000`！
3. **第 3 拍（死后挂牌）**：线程 A 恢复运行把 `0x1000` 写进 `hp`——但它保护的早已是一具被销毁的尸体，下一句 `old_head->next` 立刻 UAF！

**二次校验如何封死漏洞？** 写完 `hp.store(old_head, seq_cst)` 后，立刻再读一次 `head.load(seq_cst)`：
- 若 `head != 0x1000`，说明第 1~3 拍期间节点已被摘走（甚至已释放），线程 A **绝不解引用 `0x1000`**，直接拿新 `head` 重试。
- 若 `head == 0x1000`，说明挂牌完成那一刻节点完好无损地躺在栈顶；此后哪怕线程 B 把它弹出，查表时也必能看见线程 A 的牌子而不敢 `delete`！

### 2.3 为什么必须用 `memory_order_seq_cst`？（Store-Load 对称屏障）

能否把挂牌改成 `release`、把查表改成 `acquire`？**绝对不行！** 请对比双方的读写顺序（经典 Dekker 对称同步模型）：
- **读线程 A**：先 **Store `hp`**（挂牌），再 **Load `head`**（二次校验节点是否还在栈顶）。
- **回收线程 B**：先 **CAS Store `head`**（把节点摘下栈顶），再 **Load `hp[]`**（查表看有没有人挂牌）。

即便在 x86-64 上，每个核心也有私有写缓冲（Store Buffer）。`release/acquire` **无法阻止 Store-Load 重排**（后续 Load 绕过未刷出的 Store 提前读缓存）！
一旦双方同时发生 Store-Load 重排：A 读到旧 `head` 以为安全，B 读到空 `hp` 以为没人看并直接 `delete`，UAF 再次发生。
只有四处全用 `memory_order_seq_cst` 强制冲刷 Store Buffer，才能从数学上保证**全局全序中必有一方的 Load 排在另一方的 Store 之后**。

### 2.4 三大无锁内存回收（SMR）技术横向对比

| 回收技术 | 读路径开销 | 最坏内存积压 | 容忍慢 阻塞线程 | 工业界与 C++ 标准演进 |
| :--- | :--- | :--- | :--- | :--- |
| **Hazard Pointers（本课）** | 每次保护需 1 次 `seq_cst` 写 | **严格有界** $O(N_{\text{threads}})$ | **极强**（慢线程仅卡住 1 个节点） | **C++26 `<hazard_pointer>`**、Meta Folly |
| **Epoch-Based (EBR RCU)** | 极低（仅读写本地纪元号） | **无界积压**（慢线程拖死回收） | 弱（单线程挂起阻塞整批释放） | Linux RCU、Rust `crossbeam`、**C++26 `<rcu>`** |
| **分离引用计数（CCIA 7.2.4）** | 每次读需 128 位双字 CAS | 零积压（引用归零即删） | 极强 | 依赖硬件 `cmpxchg16b`，高竞争写热点重 |

> [!note]- 🔎 进阶拓展：Folly 与 C++26 的线程本地批量回收与 `sys_membarrier`
> 教学版在每次 `pop()` 时扫描全局 HP 数组，单次复杂度为 $O(K)$。工业级实现（Meta Folly 与 C++26 标准库）做了两项关键加速：
> 1. **$O(1)$ 均摊批量回收**：淘汰节点先放入无竞争的 `thread_local` 退休列表；攒够 $R \ge 2K$ 个后，才一次性提取活跃 HP 排序并二分查找——单次清扫至少释放一半节点，均摊开销降为 $O(1)$。
> 2. **非对称屏障（Asymmetric Fence）**：借助 Linux `membarrier()` 系统调用，高频读线程仅需零开销编译器屏障，把昂贵的全核缓存冲刷全部转嫁给低频执行的批量回收函数。

---

## 本章用到的头文件、库接口与命令参数

> [!note] 通用容器、`std::jthread` 与 `std::shared_ptr` 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]，编译与 ASan 参数见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `std::atomic<void*>` 与 `memory_order_seq_cst`

存储全局风险指针地址与槽位归属 `std::thread::id`：

```cpp
#include <atomic>
#include <thread>

// 挂牌、二次校验与查表扫描均须使用 memory_order_seq_cst
hp.store(old_head, std::memory_order_seq_cst);
```

- 头文件：`<atomic>` `<thread>`（C++11）。
- 关键注意点：`release` `acquire` **挡不住 Store-Load 重排**，会导致 UAF；抢占空槽位时 `empty_id` 必须在 `for` 循环内重新构造（CAS 失败会覆盖它）。

### `exchange` 与待回收链表遍历

原子将整条全局待回收链表替换为 `nullptr` 并返回旧表头，供当前线程无竞争遍历：

```cpp
DataToReclaim* current = nodes_to_reclaim.exchange(nullptr, std::memory_order_acq_rel);
while (current) {
    DataToReclaim* next = current->next; // 必须先备份 next 再 delete current
    delete current;
    current = next;
}
```

- 头文件：`<atomic>`（C++11）。`pop()` 夺取栈顶节点后务必先 `hp.store(nullptr, std::memory_order_release)` 摘牌，再查全局 HP 表决定当场 `delete` 还是延迟回收。

### `std::function<void(void*)>` 与 `thread_local`

- `std::function<void(void*)>`（`<functional>` C++11）：类型擦除保存真实 `delete static_cast<T*>(d)` 删除器，避免直接 `delete void*` 的 UB。有轻微堆或拷贝开销，工业级（Folly C++26）常用基类虚函数或模板侵入节点。
- `thread_local HPOwner` + `alignas(64)`（C++11 关键字）：每个线程自动借还一个独立槽位并隔离伪共享；线程析构归还时**先清 `pointer`，再清 `id`**。
- 版本说明：本课为 C++20 手写教学版；C++26 计划正式纳入标准库 `<hazard_pointer>` 与 `<rcu>`。

### 本章编译与 ASan 检测命令

```bash
mkdir -p ~/cs-lab/con-10 && cd ~/cs-lab/con-10
g++ -std=c++20 -O2 -pthread con10_hazard_pointers.cpp -o con10 && ./con10
g++ -std=c++20 -O1 -g -fsanitize=address -pthread con10_hazard_pointers.cpp -o con10_asan && ./con10_asan
```

- `-fsanitize=address`：开启 ASan + LSan，捕获哪怕 1 字节的 `heap-use-after-free` 与退出内存泄漏；删掉内层二次校验可当场复现 UAF。
- 其余 `std::shared_ptr::swap` `std::make_shared` `std::jthread` `std::vector` `std::cout` 见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 三、动手实践：分步拆解与可运行实验

我们先将整个系统拆成 **3 个独立职责的核心代码模块**逐一讲透，再拼装成单文件程序分步编译与消毒验证。

### 3.1 核心模块逐块精讲

#### 模块 1：全局风险指针表与 `HPOwner` 槽位自动借还

```cpp
struct alignas(64) HazardPointer {
    std::atomic<std::thread::id> id;     // 占用该槽位的线程 ID（默认为空 ID）
    std::atomic<void*> pointer{nullptr}; // 当前受保护、禁止 delete 的节点地址
};
HazardPointer g_hazard_pointers[kMaxHazardPointers];

// HPOwner 构造时 CAS 抢占空槽，配合 thread_local 在线程退出析构时自动归还：
for (unsigned i = 0; i < kMaxHazardPointers; ++i) {
    std::thread::id empty_id; // 每次循环必须重新构造空 ID！
    if (g_hazard_pointers[i].id.compare_exchange_strong(empty_id, std::this_thread::get_id())) {
        hp_ = &g_hazard_pointers[i]; break;
    }
}
```

- **为什么要 `alignas(64)`？** 各线程每次 `pop()` 都会高频写各自的 `pointer`，按 64B 缓存行对齐可防止相邻槽位伪共享（下一课详解）。
- **为什么 `empty_id` 必须在循环内定义？** CAS 失败时会把 `empty_id` 改写成当前占用者的线程 ID；若定义在循环外，后续迭代永远匹配不到空槽位。
- **析构顺序铁律**：`~HPOwner()` 必须先 `pointer.store(nullptr)`，再清空 `id` 归还槽位，避免新线程刚抢到槽位时残留脏指针。

#### 模块 2：类型擦除待回收链表与 `exchange(nullptr)` 整链摘取

```cpp
void delete_nodes_with_no_hazards() {
    DataToReclaim* current = g_nodes_to_reclaim.exchange(nullptr, std::memory_order_acq_rel);
    while (current) {
        DataToReclaim* const next = current->next; // 必须先存 next，防止 delete 后悬空！
        if (!outstanding_hazard_pointers_for(current->data)) delete current;
        else add_to_reclaim_list(current);         // 仍有人盯着，重新头插挂回全局链表
        current = next;
    }
}
```

- **为什么要用 `DataToReclaim` 包装 `deleter`？** C++ 直接 `delete void*` 是未定义行为（不调析构函数），构造时用模板 lambda 捕获真实类型 `T*` 即可实现通用安全析构。
- **`exchange(nullptr)` 妙在哪里？** 一条原子指令把整条全局待回收链表“连根拔起”变成当前线程私有的局部链表 `current`，遍历期间零并发冲突。

#### 模块 3：`pop()` 二次校验闭环与回收分流

```cpp
do {
    node* temp;
    do {
        temp = old_head;
        hp.store(old_head, std::memory_order_seq_cst);    // 1. 挂牌公示
        old_head = head_.load(std::memory_order_seq_cst); // 2. 二次校验栈顶未变
    } while (old_head != temp);
} while (old_head && !head_.compare_exchange_strong(
                         old_head, old_head->next, std::memory_order_seq_cst));
hp.store(nullptr, std::memory_order_release); // 3. 摘牌：节点已归我独占（或栈已空）
```

- **双层 `do-while` 分工**：内层循环确认挂牌瞬间 `old_head` 仍在栈顶；只有通过内层校验，外层条件里的 `old_head->next` 解引用才 100% 安全。
- **为什么必须先清零 `hp` 再查表回收？** 若不清零自己的 `hp`，紧接着扫全局表就会扫到**自己刚挂的牌子**，导致节点永远无法当场 `delete`。

---

### 3.2 完整拼装与分步编译验证

#### 步骤 1：创建本课独立实验目录

```bash
mkdir -p ~/cs-lab/con-10 && cd ~/cs-lab/con-10
```

- `-p`：若上级目录 `~/cs-lab` 不存在则一并创建，已存在也不报错；`&&` 确保建目录成功后才切换路径。

#### 步骤 2：编写完整可运行源码 `con10_hazard_pointers.cpp`

```cpp
#include <atomic>
#include <functional>
#include <iostream>
#include <memory>
#include <thread>
#include <vector>

constexpr unsigned kMaxHazardPointers = 64;
struct alignas(64) HazardPointer {
    std::atomic<std::thread::id> id;
    std::atomic<void*> pointer{nullptr};
} g_hazard_pointers[kMaxHazardPointers];

class HPOwner {
    HazardPointer* hp_{nullptr};
public:
    HPOwner() {
        for (unsigned i = 0; i < kMaxHazardPointers; ++i) {
            std::thread::id empty_id;
            if (g_hazard_pointers[i].id.compare_exchange_strong(empty_id, std::this_thread::get_id())) {
                hp_ = &g_hazard_pointers[i]; break;
            }
        }
        if (!hp_) throw "No hazard pointers available";
    }
    std::atomic<void*>& get_pointer() { return hp_->pointer; }
    ~HPOwner() {
        hp_->pointer.store(nullptr, std::memory_order_release);
        hp_->id.store(std::thread::id(), std::memory_order_release);
    }
    HPOwner(const HPOwner&) = delete;
};

std::atomic<void*>& get_hazard_pointer_for_current_thread() {
    thread_local HPOwner hazard;
    return hazard.get_pointer();
}
bool outstanding_hazard_pointers_for(void* p) {
    for (unsigned i = 0; i < kMaxHazardPointers; ++i)
        if (g_hazard_pointers[i].pointer.load(std::memory_order_seq_cst) == p) return true;
    return false;
}

struct DataToReclaim {
    void* data;
    std::function<void(void*)> deleter;
    DataToReclaim* next{nullptr};
    template <typename T>
    explicit DataToReclaim(T* p) : data(p), deleter([](void* d) { delete static_cast<T*>(d); }) {}
    ~DataToReclaim() { deleter(data); }
};
std::atomic<DataToReclaim*> g_nodes_to_reclaim{nullptr};
std::atomic<int> g_reclaimed_count{0};

void add_to_reclaim_list(DataToReclaim* node) {
    node->next = g_nodes_to_reclaim.load(std::memory_order_relaxed);
    while (!g_nodes_to_reclaim.compare_exchange_weak(
        node->next, node, std::memory_order_release, std::memory_order_relaxed)) {}
}
void delete_nodes_with_no_hazards() {
    DataToReclaim* current = g_nodes_to_reclaim.exchange(nullptr, std::memory_order_acq_rel);
    while (current) {
        DataToReclaim* const next = current->next;
        if (!outstanding_hazard_pointers_for(current->data)) {
            delete current;
            g_reclaimed_count.fetch_add(1, std::memory_order_relaxed);
        } else add_to_reclaim_list(current);
        current = next;
    }
}

template <typename T>
class LockFreeStackHP {
    struct node {
        std::shared_ptr<T> data;
        node* next{nullptr};
        explicit node(T const& d) : data(std::make_shared<T>(d)) {}
    };
    std::atomic<node*> head_{nullptr};
public:
    void push(T const& data) {
        node* const new_node = new node(data);
        new_node->next = head_.load(std::memory_order_relaxed);
        while (!head_.compare_exchange_weak(
            new_node->next, new_node, std::memory_order_release, std::memory_order_relaxed)) {}
    }
    std::shared_ptr<T> pop() {
        std::atomic<void*>& hp = get_hazard_pointer_for_current_thread();
        node* old_head = head_.load(std::memory_order_acquire);
        do {
            node* temp;
            do {
                temp = old_head;
                hp.store(old_head, std::memory_order_seq_cst);
                old_head = head_.load(std::memory_order_seq_cst);
            } while (old_head != temp);
        } while (old_head && !head_.compare_exchange_strong(
                                 old_head, old_head->next, std::memory_order_seq_cst));
        hp.store(nullptr, std::memory_order_release);
        std::shared_ptr<T> res;
        if (old_head) {
            res.swap(old_head->data);
            if (outstanding_hazard_pointers_for(old_head))
                add_to_reclaim_list(new DataToReclaim(old_head));
            else { delete old_head; g_reclaimed_count.fetch_add(1, std::memory_order_relaxed); }
            delete_nodes_with_no_hazards();
        }
        return res;
    }
};

int main() {
    LockFreeStackHP<int> st;
    constexpr int kPerThread = 10000;
    std::atomic<long long> pushed{0}, popped{0};
    {
        std::vector<std::jthread> workers;
        for (int t = 0; t < 4; ++t)
            workers.emplace_back([&] {
                for (int i = 1; i <= kPerThread; ++i) {
                    st.push(i); pushed.fetch_add(i, std::memory_order_relaxed);
                    if (auto p = st.pop()) popped.fetch_add(*p, std::memory_order_relaxed);
                }
            });
    }
    while (auto p = st.pop()) popped.fetch_add(*p, std::memory_order_relaxed);
    delete_nodes_with_no_hazards();
    std::cout << "[HazardPointers] Push总和 = " << pushed.load() << ", Pop总和 = " << popped.load()
              << "\n[HazardPointers] 安全动态回收节点总数 = " << g_reclaimed_count.load()
              << " (预期=" << (4 * kPerThread) << ")\n";
}
```

#### 步骤 3：开启 `-O2` 优化编译并执行并发压测

```bash
g++ -std=c++20 -O2 -pthread con10_hazard_pointers.cpp -o con10 && ./con10
```

- `-std=c++20`：启用 C++20 标准（使用 `std::jthread` 自动汇合线程）；`-O2`：开启二级指令重排与内联优化，暴露高并发竞争窗口。
- `-pthread`：链接 POSIX 多线程库；`-o con10`：指定输出可执行文件名为 `con10`。

预期输出如下：

```text
[HazardPointers] Push总和 = 200020000, Pop总和 = 200020000
[HazardPointers] 安全动态回收节点总数 = 40000 (预期=40000)
```

- **关键字段解读**：4 线程各自压入 `1..10000`，Push 与 Pop 总和精确同为 `200020000`（零丢数、零重复）；`安全动态回收节点总数 = 40000` 证明全部动态节点 100% 安全 `delete`。

#### 步骤 4：开启 AddressSanitizer 严苛检验零 UAF 与零泄漏

```bash
g++ -std=c++20 -O1 -g -fsanitize=address -pthread con10_hazard_pointers.cpp -o con10_asan && ./con10_asan
```

- `-fsanitize=address`：注入 ASan（捕获哪怕 1 字节 UAF）与 LSan（退出时检查内存泄漏）探针；`-O1 -g`：保留调试行号并开启轻量优化。
- **预期结果**：输出与步骤 3 一致且零红色报错。若删去内层 `do-while` 二次校验并将 `kPerThread` 改为 `100000` 重跑 `./con10_asan`，即可亲眼捕获 `heap-use-after-free` 现场！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：写入风险指针后漏掉二次校验 `head_`
- **根因**：从 `old_head = head_.load()` 到 `hp.store(old_head)` 之间存在时间缝隙，其他线程可能早已将该节点弹出并合法 `delete`，跳过二次校验等于保护一具尸体。
```cpp
// ❌ 错误写法：挂牌后直接解引用 old_head->next，挂牌前节点可能已被释放！
hp.store(old_head, std::memory_order_seq_cst);
head_.compare_exchange_strong(old_head, old_head->next);
// ✅ 正确写法：循环执行“挂牌 -> 二次读取 head_ 比对”，确认挂牌瞬间节点仍在栈顶
node* temp;
do {
    temp = old_head;
    hp.store(old_head, std::memory_order_seq_cst);
    old_head = head_.load(std::memory_order_seq_cst);
} while (old_head != temp);
```

### 4.2 踩坑 2：遍历待回收链表时先 `delete current` 再读 `current->next`
- **根因**：`delete current` 执行后包装节点内存已归还堆分配器，紧接着访问 `current->next` 属于直接的 UAF。
```cpp
// ❌ 错误写法：先释放 current，再读 current->next
if (!outstanding_hazard_pointers_for(current->data)) delete current;
current = current->next; // 崩溃！current 已被销毁
// ✅ 正确写法：进入循环体第一件事就是备份 next 指针
DataToReclaim* const next = current->next;
if (!outstanding_hazard_pointers_for(current->data)) delete current;
else add_to_reclaim_list(current);
current = next;
```

### 4.3 踩坑 3：CAS 成功摘下节点后，忘了先清空自己的 `hp` 就去查表回收
- **根因**：当前线程自己的 `hp` 里还存着 `old_head`！不先置空就会在全局扫描时扫到自己，导致节点永远走不到当场 `delete` 分支。
```cpp
// ❌ 错误写法：带着自己挂的牌子去扫全局表，百分之百扫到自己！
if (outstanding_hazard_pointers_for(old_head)) add_to_reclaim_list(new DataToReclaim(old_head));
hp.store(nullptr, std::memory_order_release);
// ✅ 正确写法：CAS 夺取成功后第一时间摘牌，再检查是否还有“其他线程”盯着它
hp.store(nullptr, std::memory_order_release);
if (outstanding_hazard_pointers_for(old_head)) add_to_reclaim_list(new DataToReclaim(old_head));
else delete old_head;
```

---

## 五、自测与面试追问

1. **槽位数量边界**：无锁栈每线程只需 1 个风险指针槽位；若实现**支持并发遍历与中间删除的无锁单链表**，1 个槽位还够吗？
2. **内存序追问**：为什么 `hp.store` 和查表 `load` 必须用 `memory_order_seq_cst`，改成 `release/acquire` 哪一步会出错？
3. **工程选型**：Hazard Pointers 与 RCU Epoch-Based Reclamation (EBR) 在生产中各自适合什么场景？
---

> [!tip]- 💡 点击查看解析
> 1. **不够！至少需要 2 个（常见实现用 2~3 个）槽位。**
>    链表向后遍历必须采用**交替接力保护（Hand-over-hand protection）**：槽位 0 先钉住 `curr`，读出 `next = curr->next` 后用槽位 1 钉住 `next` 并完成二次校验，随后才能释放或滚动覆盖前驱槽位。
> 2. 读线程是“先 Store `hp`、后 Load `head`”，回收线程是“先 Store `head`、后 Load `hp`”，构成 **Store-Load 对称同步**。`release/acquire` 挡不住同一线程内的 Store-Load 重排（x86-64 下写暂存于私有 Store Buffer，读可提前穿透），会导致双方互相错过写入而触发 UAF；必须用 `seq_cst` 强制全局全序。
> 3. **选 RCU EBR**：读多写极少、极致追求读路径零重屏障延迟，且所有读临界区极短绝不阻塞（如路由表、配置中心）。
>    - **选 Hazard Pointers**：读线程可能被 OS 长时间抢占挂起，或必须严格封死最坏积压内存上限 $O(N_{\text{threads}})$ 严防 OOM 的通用无锁容器。

---

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] 用一句话概括：Hazard Pointers（风险指针）是怎么解决无锁内存回收的？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：每个读线程在访问某个节点前，先把该节点地址写进自己公开的“风险指针槽位”声明我正在使用；删除线程摘下节点后先放进延迟回收列表，只有确认没有任何线程的风险指针槽位指向它时，才真正 `delete`。
> - **原理解释**：它是一种“先登记、后确认、再释放”的协议。因为每个线程只在访问少数几个节点时占用风险指针槽位，任意时刻系统中可能被保护但尚未释放的节点数量是有上界的，不会像无回收或某些卡死的 Epoch 方案那样无限膨胀内存。
> - **常见误区**：以为只要把节点放进自己的风险指针数组，就不需要再关心原子读写和内存序；实际上发布风险指针与删除线程扫描槽位之间必须严格同步。

### 2. [机制追问] 读线程把节点地址写入风险指针槽位后，为什么必须**再重新读取一次**共享指针核对？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：因为在“读到旧指针”和“把它写进风险指针槽位”之间存在一个时间窗口，期间另一个线程可能已经摘除、扫描完槽位并把这个节点 `delete` 掉了。
> - **原理解释**：正确的发布循环是：先 `p = head.load()`；再把 `p` 写进本线程的 `hp` 槽位（强内存序）；然后再 `if (head.load() == p)` 确认 `head` 还是 `p`。如果核对相等，说明“直到我公开声明保护之后，`p` 才确实还在链表里”，所以此时以后没有任何线程能跳过我的 `hp` 槽位把 `p` 删掉。如果核对不等，就用新值重试循环。
> - **常见误区**：以为只要写一次 `hp.store(head.load())` 就能直接安全解引用 `p->next`；这恰好漏掉了声明前的删除竞态窗口。

### 3. [基础必答] 节点被摘除后，为什么不能立刻扫描所有风险指针槽位决定删不删，而要攒够阈值再批量回收？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：逐个节点立即扫描所有线程的风险指针槽位开销太高（每次 `pop` 都是 $O(T)$）；攒入线程本地退休列表（Retire List）达到阈值后再批量扫描一次，能把回收开销摊销到极低水平。
> - **原理解释**：假设系统有 $T$ 个线程、每线程 $K$ 个风险指针槽位，那么全局受保护指针总数不超过 $T \times K$。批量回收时先把这些有效风险指针收集进排序数组或哈希集合，再一次性遍历本地退休列表，不在集合里的就安全 `delete`，仍在集合里的留到下一批。只要退休阈值设为大于 $2 \times T \times K$（例如经验上常用几倍），每次批量回收平均就能释放掉至少一半的退休节点。
> - **常见误区**：把退休阈值设得比总风险指针数还小，导致每次扫描几乎全部节点都还在被保护，频繁做无用扫描。

### 4. [易混辨析] 除了 Hazard Pointers，无锁数据结构还有哪些常见的安全内存回收思路？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：最常见的还有**基于纪元/宽限期的回收（EBR RCU）**和**原子引用计数（如 Split Reference Count）**；三者在读路径开销、内存上界和停滞容忍度上各有取舍。
> - **原理解释**：EBR/RCU 读路径开销极低（只需推进或读取局部 epoch），但若某个读线程被操作系统长时间卡住或发生阻塞，它所在纪元之后的**全部**退休节点都可能延迟回收导致内存暴涨；Hazard Pointers 的读路径需要逐节点发布并做强内存序核对（较重），但单个线程停滞最多只拖住它正指向的那少数几个节点。
> - **常见误区**：认为存在一种“在所有场景下读最快、写最快且内存占用最小”的万能无锁回收算法；真实工程中往往按读密集程度与是否允许线程阻塞来选型。

### 5. [基础必答] 使用 Hazard Pointers 的线程退出时，必须做什么清理？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：必须清空并归还自己的风险指针槽位，同时把自己线程本地退休列表里还没来得及删掉的节点移交给全局回收链表（或等无人保护时回收），否则会造成内存泄漏。
> - **原理解释**：如果线程退出了但槽位里还残存着旧指针，这个地址就会永远被当成“正在保护中”，导致对应节点永远删不掉；同样，该线程退休列表里尚未回收的节点如果直接随 `thread_local` 销毁丢弃指针，也会永久泄漏。工程上通常会用 RAII 对象（如线程退出时的守卫析构函数）统一处理槽位释放与退休节点托孤。
> - **常见误区**：把退休列表简单写成 `thread_local std::vector<Node*>` 却不写退出移交逻辑，导致短生命周期线程频繁创建销毁时内存持续上涨。

## 六、本课通关打卡

- [ ] 能够不看笔记画出“初读 `old_head` -> `seq_cst` 挂牌 -> `seq_cst` 二次校验 -> CAS 摘取 -> 摘牌 -> 查表分流回收”的完整状态流转图。
- [ ] 能向面试官清晰讲透“为什么漏掉二次校验会 UAF”以及“为什么 `release/acquire` 挡不住 Store-Load 重排”。
- [ ] 已在本地用 `-O2` 和 `-fsanitize=address` 跑通 `con10_hazard_pointers.cpp`，验证 40,000 个动态节点零泄漏全数安全回收。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CON-09_无锁栈Lock-Free与ABA问题拆解]]
- **下一课**：[[CON-11_Cache伪共享对齐与并发性能剖析]]
- **进度打勾**：[[00_学习总控台(MOC)#07. C++ 并发编程实战（CCIA 全书细拆 12 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

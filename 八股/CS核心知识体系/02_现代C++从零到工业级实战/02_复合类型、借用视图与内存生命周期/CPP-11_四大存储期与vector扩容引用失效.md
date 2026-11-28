---
id: CPP-11
title: 四大存储期与 vector 扩容引用失效
aliases:
  - CPP-11
  - 四大存储期与vector扩容引用失效
  - 迭代器失效与对象生命周期
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "LearnCpp.com Ch.7 (Scope, Duration, and Linkage) & Ch.18 (Iterators)"
  - "C++ Primer (5th Ed) Ch.6.1.1 & Ch.9.3.6 Container Operations May Invalidate Iterators"
  - "A Tour of C++ (3rd Ed) Ch.1.5 & Ch.12.2"
prerequisites:
  - "[[CPP-10_指针引用与const三层只读边界]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - lifetime
  - storage-duration
  - iterator-invalidation
---

# CPP-11：四大存储期与 vector 扩容引用失效

> [!abstract] 🧭 本课定位
> 学完本课，你能精准判断任意 C++ 对象在内存中的生灭周期，彻底根除 `std::vector` 扩容引起的悬空引用与迭代器失效崩溃，并用 ASan 在秒级内抓出内存越界。
> - **上一课**：[[CPP-10_指针引用与const三层只读边界]] ｜ **下一课**：[[CPP-12_string_view零拷贝切片与悬垂铁律]]
> - **跨学科联动**：[[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]] · [[CPP-07_string与vector实操及无符号size下溢]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 为什么对象必须划分“四大存储期”？

不同数据的寿命天差地别：函数里的临时中间变量只需活几纳秒（放栈上随用随销），全局配置要活到进程退出（放静态区），并发计数器不能跨线程打架（放 TLS），而运行时才决定大小的数据只能按需向堆区借。

如果全堆上分配会慢如蜗牛，全放栈上又会瞬间爆栈且无法跨函数存活——**四大存储期就是 C++ 在速度、寿命和线程隔离之间做的四档精准分工。**

### 1.2 为什么 `vector` 扩容会让引用瞬间悬垂？

**`vector` 扩容就像“租客搬家换大房”：你手里记着旧房间的门牌号（指针/引用/迭代器），房东一退租拆旧房，你再按旧门牌敲门就一脚踩空。**

`std::vector` 为了极致的 CPU 缓存命中率，强制要求所有元素在堆上 **100% 物理连续**；后面相邻内存可能已被别的变量占走，无法原地扩建，只能另寻空地整块搬家并立刻释放旧块。

> [!summary] ⚡ 核心结论
> 1. **四大存储期各司其职**：自动（栈，出块即死）、静态（`.data`/`.bss`，活到进程退出）、线程局部（`thread_local`，随所属线程生灭）、动态（堆，由 RAII/容器托管）。
> 2. **`vector` 扩容全失效铁律**：一旦 `push_back` 触发 `size() + 1 > capacity()`，旧堆区立刻释放，此前持有的**所有元素指针、引用和迭代器全部悬垂**。
> 3. **中间删改部分失效**：未扩容的中间 `insert` 或 `erase` 会挪动后续元素，使操作点**及之后**的引用/迭代器全部失效（之前的不受影响）。
> 4. **防坑三板斧**：提前 `reserve()` 锁死容量、跨容器修改改存逻辑下标 `std::size_t`、删元素直接用 C++20 `std::erase_if`。

---

## 二、核心原理分步讲透

### 2.1 `std::vector` 扩容三步搬迁与失效流程

```mermaid
flowchart TD
    A["vec = [10, 20], size=2, cap=2"] --> B["保存引用: int& r = vec[0] (指向旧堆块 0x5000)"]
    B --> C["执行 vec.push_back(30)"]
    C --> D{"size + 1 > capacity ?"}
    D -->|"否 (容量充足)"| E["直接在尾部原地构造, r 依然有效"]
    D -->|"是 (触发倍增扩容)"| F1

    subgraph SG_Realloc["倍增扩容三步物理搬迁"]
        F1["1. 申请 cap=4 新堆块 (0x9000)"] --> F2["2. 搬迁 10, 20 并构造 30"] --> F3["3. 析构并释放旧堆块 (0x5000)"]
    end

    F3 --> G["灾难: r 仍指向已释放的 0x5000 -> Heap-Use-After-Free"]
```

- **容易被忽视的 `noexcept` 搬迁加速**：在第 2 步把老元素搬到新堆块时，`vector` 底层通过 `std::move_if_noexcept` 做抉择。只有你的自定义类把移动构造函数标上了 `noexcept`，`vector` 才敢执行 $O(1)$ 移动；否则为保证“搬到一半抛异常时能完整回滚”，标准库会被迫退化为昂贵的全量深拷贝！

### 2.2 进程虚拟地址空间与四大存储期全景

```mermaid
flowchart TD
    subgraph SG_VAS["进程虚拟地址空间布局 (由上至下: 高地址 0x7FFF... -> 低地址)"]
        S_Stack["Stack (自动存储期 | 向低地址向下生长): 局部变量, 进块创建、出块析构"]
        S_TLS["TLS (线程局部存储期): thread_local 变量, 每线程独立隔离副本"]
        S_Heap["Heap (动态存储期 | 向高地址向上生长): vector 缓冲 / unique_ptr 堆区"]
        S_Data[".bss / .data (静态存储期): 全局变量与 static 局部变量"]
        S_Text[".rodata / .text (只读代码与常量段): 字符串字面量与机器码指令"]

        S_Stack --- S_TLS --- S_Heap --- S_Data --- S_Text
    end

    H_Old["旧堆块 0x5000 (扩容后立即释放!)"] -->|"倍增搬迁元素并切换 data()"| H_New["新堆块 0x9000 (新 vector 连续缓冲区)"]
    S_Heap -.->|"触发扩容搬迁"| H_Old
```

| 存储期 | 典型声明方式 | 所在内存区 | 生命周期 | 线程安全与工程要点 |
| :--- | :--- | :--- | :--- | :--- |
| 自动 (Automatic) | 函数内 `int x{1};` | 栈 | 进块创建，出块析构 | 每线程独立栈，天然无竞争 |
| 静态 (Static) | 全局 / `static int x;` | `.data`/`.bss` | 首次初始化至进程退出 | 局部 `static` 首次初始化线程安全（见下） |
| 线程 (Thread) | `thread_local int x;` | TLS | 随所属线程创建与销毁 | 每线程一份隔离副本，天然免锁 |
| 动态 (Dynamic) | `make_unique` / `vector` | 堆 | 随智能指针/容器析构 | 跨线程共享需加锁或原子同步 |

- **局部 `static` vs 全局初始化顺序灾难（SIOF）**：不同 `.cpp` 文件里的全局变量谁先初始化，C++ 标准未作规定，互相依赖就会读到未构造的内存（SIOF）。工程标准解法是 **Meyers Singleton**：把全局对象放进函数内写成局部 `static Config& get() { static Config cfg; return cfg; }`，利用 C++11 起“局部静态变量首次进入时自带线程安全互斥初始化”的保证彻底避坑。

### 2.3 常见容器迭代器与引用失效速查表

| 容器类型 | 尾部 `push_back` | 中间 `insert` / `erase` | 指针与引用稳定性 |
| :--- | :--- | :--- | :--- |
| `std::vector` | 扩容时**全失效**；未扩容仅 `end()` 失效 | 操作点**及之后**全失效 | 最差（整块连续内存搬迁） |
| `std::deque` | **迭代器可能失效，但元素指针/引用永不失效** | 中间增删全失效 | 首尾极稳（分段定长缓冲区） |
| `std::list` / `std::map` | **全不失效** | 仅被删节点自身失效 | **极稳**（节点永不搬迁） |
| `std::unordered_map` | 触发 rehash 时**迭代器全失效，元素指针/引用仍有效** | 仅被删节点自身失效 | 元素指针/引用极稳 |

> [!note]- 🔎 进阶拓展：局部 `static` 的 ABI 守卫与调试器强化
> - **局部 `static` 线程安全底层实现**：在 Itanium C++ ABI（Linux/GCC/Clang）下，编译器会在 `.bss` 段附带一个 8 字节守卫变量，首次进入函数时调用 `__cxa_guard_acquire` 加锁初始化并用 `__cxa_guard_release` 置位，后续千万次调用只需一条轻量的原子加载检查即可直接跳过。
> - **未扩容逻辑越界捕手**：AddressSanitizer（`-fsanitize=address`）只能抓“物理释放后读写”；若想连“未扩容时的逻辑迭代器失效”也一并揪出，开发测试期可加上 `-D_GLIBCXX_DEBUG`（GCC 标准库调试模式）。

---

## 三、动手实践：分步拆解与可运行实验

下面将四大存储期隔离验证与 `vector` 物理搬迁实验拆开，用 ASan 现场抓拍内存地址变化。

### 步骤 1：创建实验目录

```bash
mkdir -p ~/cs-lab/cpp-11
```

- `mkdir`：创建目录的命令。
- `-p`：若上级目录 `~/cs-lab` 尚不存在则连带创建，已存在时不报错。
- `~/cs-lab/cpp-11`：本次实验的专属文件夹。

### 步骤 2：进入实验目录

```bash
cd ~/cs-lab/cpp-11
```

- `cd`：切换当前工作目录至 `~/cs-lab/cpp-11`。

---

### 实验 1：对比静态存储期（`static`）与线程局部存储期（`thread_local`）

本实验验证：`static` 局部变量在多次调用间共享同一个跨周期状态，而 `thread_local` 会为每个新线程独立分配一份互不干扰的副本。

将下方代码保存为 `exp1_storage_duration.cpp`：

```cpp
// exp1_storage_duration.cpp — 对比 static 跨调用持久化 vs thread_local 线程隔离
#include <iostream>  // std::cout
#include <thread>    // std::thread

// 静态存储期：全进程唯一，首次进入时线程安全初始化，活到进程结束
int generate_seq() {
    static int seq{100};
    return ++seq;
}

// 线程局部存储期：每个线程各自拥有一份独立变量，互不干扰免加锁
int next_thread_local() {
    thread_local int tls_cnt{0};
    return ++tls_cnt;
}

int main() {
    std::cout << "1) Static seq: " << generate_seq() << ", " << generate_seq() << '\n';

    int worker_val{};
    std::thread worker([&worker_val]() {
        worker_val = next_thread_local();  // 子线程内的 tls_cnt 从 0 自增为 1
    });
    worker.join();  // 等待子线程执行结束

    std::cout << "2) TLS main=" << next_thread_local()
              << ", worker=" << worker_val << " (each starts from 1!)\n";
    return 0;
}
```

**步骤 1.1：编译实验 1**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic -pthread exp1_storage_duration.cpp -o exp1_storage_duration
```

- `-std=c++20`：使用 C++20 标准。
- `-Wall -Wextra -Wpedantic`：开启严格编译告警。
- `-pthread`：链接 POSIX 线程库并开启多线程编译支持（`std::thread` 必需）。
- `-o exp1_storage_duration`：生成的可执行文件名称。

**步骤 1.2：运行实验 1**

```bash
./exp1_storage_duration
```

预期输出：

```text
1) Static seq: 101, 102
2) TLS main=1, worker=1 (each starts from 1!)
```

- **结果怎么看**：`generate_seq()` 连续调用从 `101` 递增到 `102`，证明 `seq` 跨越函数退出继续存活；而子线程和主线程各自调用 `next_thread_local()` 都返回 `1`，证明 `tls_cnt` 在两个线程里拥有完全隔离的内存。

---

### 实验 2：直击 `vector` 扩容搬家、下标防悬垂与 `std::erase_if`

本实验故意将容量卡在 2，插入第 3 个元素触发搬迁，通过对比扩容前后的底层指针 `v.data()` 证明旧地址已被抛弃，并演示下标定位与安全删除。

将下方代码保存为 `exp2_vector_reallocation.cpp`：

```cpp
// exp2_vector_reallocation.cpp — 观察 vector 扩容搬迁、下标安全定位与 C++20 erase_if
#include <cstddef>   // std::size_t
#include <iostream>  // std::cout, std::boolalpha
#include <vector>    // std::vector, std::erase_if

int main() {
    std::vector<int> v;
    v.reserve(2);  // 精准分配刚好容下 2 个元素的堆块
    v.push_back(10);
    v.push_back(20);

    const int* old_addr = v.data();  // 记录旧堆首地址（扩容后它将变成致命悬垂野指针！）
    std::size_t target_idx{0};       // 正确防坑姿势：记逻辑下标，不记物理指针或引用
    std::cout << "1) Before growth: size=" << v.size()
              << ", cap=" << v.capacity() << ", data=" << old_addr << '\n';

    v.push_back(30);  // 超出 cap=2，强制触发倍增扩容并释放旧堆块！
    const int* new_addr = v.data();
    std::cout << "2) After  growth: size=" << v.size()
              << ", cap=" << v.capacity() << ", data=" << new_addr
              << ", moved=" << std::boolalpha << (old_addr != new_addr) << '\n';

    // 切勿再读取 *old_addr；通过保存的下标重新安全定位到新堆块元素
    std::cout << "3) Safe access via index: v[" << target_idx << "] = " << v[target_idx] << '\n';

    std::erase_if(v, [](int x) { return x == 20; });  // C++20 一行安全删除，零迭代器失效风险
    std::cout << "4) After erase_if(20): ";
    for (int x : v) {
        std::cout << x << ' ';
    }
    std::cout << '\n';
    return 0;
}
```

**步骤 2.1：开启 ASan + UBSan 编译实验 2**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic -fsanitize=address,undefined -g exp2_vector_reallocation.cpp -o exp2_vector_reallocation
```

- `-fsanitize=address`：开启地址消毒器（ASan），只要解引用已释放堆内存立刻报错终止并打印栈回溯。
- `-fsanitize=undefined`：开启未定义行为消毒器（UBSan），捕获越界、空指针解引用等未定义行为。
- `-g`：写入调试符号信息，让 ASan 报错时能精确指出崩溃在源码第几行。

**步骤 2.2：运行实验 2**

```bash
./exp2_vector_reallocation
```

预期输出（十六进制地址随系统 ASLR 随机化而异，关键看 `moved=true`）：

```text
1) Before growth: size=2, cap=2, data=0x55a1c2d01eb0
2) After  growth: size=3, cap=4, data=0x55a1c2d01ed0, moved=true
3) Safe access via index: v[0] = 10
4) After erase_if(20): 10 30 
```

- **结果怎么看**：第 1 行容量 `cap=2`，第 2 行追加 `30` 后 `cap` 倍增至 `4`，且 `data` 地址发生跃迁（`moved=true`），说明旧块 `0x55a1c2d01eb0` 已被 `free` 释放；第 3 行通过 `target_idx` 成功定位到了新堆块上的 `v[0]`。

### 实验 3（改一行看现象）

- **用 ASan 现场抓捕 `heap-use-after-free`**：在 `exp2_vector_reallocation.cpp` 的 `v.push_back(30);` 后面加上一行 `std::cout << *old_addr << '\n';`，按步骤 2.1 重新编译并运行。你会看到终端立刻弹出红色警报 `ERROR: AddressSanitizer: heap-use-after-free`，明确列出“这一行读了已释放内存”以及“旧块是在 `v.push_back(30)` 那一行被释放的”。
- **验证提前 `reserve` 免疫搬家**：把 `v.reserve(2);` 改成 `v.reserve(4);` 并去掉上面的危险打印行，重新编译运行后 `moved=false`，首地址自始至终纹丝不动。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：边遍历容器边调用 `erase()` 导致迭代器失效

```diff
- for (auto it = v.begin(); it != v.end(); ++it) {
-     if (*it % 2 == 0) v.erase(it); // ❌ erase 后 it 已失效，下一轮 ++it 直接触发 UB！
- }
+ std::erase_if(v, [](int x) { return x % 2 == 0; }); // ✅ C++20 一行安全删除
```

- **原因**：在 `vector` 上执行 `v.erase(it)` 会把后面所有元素往前搬一格，`it` 及之后的所有迭代器瞬间失效，若还要手写老式循环必须接住返回值 `it = v.erase(it);`，现代 C++ 一律改用 `std::erase_if`。

### 4.2 踩坑 2：跨越 `push_back` 保存 `vector` 元素引用或指针

```diff
  std::vector<int> ids{1, 2};
- int& head = ids[0];
- ids.push_back(3);          // ❌ 一旦触发扩容，head 瞬间变成悬垂引用！
- std::cout << head << '\n';
+ std::size_t head_idx{0};
+ ids.push_back(3);          // ✅ 即使底层整块搬家，逻辑下标 0 依然精准有效
+ std::cout << ids[head_idx] << '\n';
```

- **原因**：引用和裸指针绑定的是具体的物理虚拟地址，堆区重新分配并释放旧内存后，语言不会帮你自动更新外部旧引用。

### 4.3 踩坑 3：跨文件全局变量互相依赖引发 SIOF 崩溃

```diff
- // file_a.cpp: Config global_cfg;
- // file_b.cpp: Logger global_log(global_cfg.path); // ❌ 不确定谁先构造，可能读未初始化内存！
+ Config& get_config() {
+     static Config cfg; // ✅ Meyers Singleton：首次调用时按需且线程安全地构造
+     return cfg;
+ }
```

- **原因**：不同编译单元间的全局静态变量初始化顺序在 C++ 标准中是未定义的，借助函数内局部 `static` 可以把初始化时机精确推迟到第一次真正被调用之时。

---

## 五、自测与面试追问

1. 对 `std::vector` 调用 `v.erase(it)` 删除中间元素后，哪些迭代器/引用失效，哪些仍有效？调用 `v.clear()` 会缩减 `v.capacity()` 吗？
2. 为什么自定义类的移动构造函数漏写 `noexcept` 会让 `std::vector` 扩容性能暴跌？
3. `std::deque` 和 `std::vector` 在尾部 `push_back` 扩容时，对迭代器、指针和引用的失效规则有何本质差异？

> [!tip]- 💡 点击查看解析
> 1. **删除点及之后失效，`clear()` 不释放容量**：`erase(it)` 只把 `it` 之后的元素向前搬移，因此 `it` **之前**的迭代器/引用全部有效，而 `it` **及之后**的全部失效；`v.clear()` 只负责析构现有元素把 `size()` 归零，`capacity()` 保持不变以便下次复用，真要把堆内存还给系统需额外调用 `v.shrink_to_fit()`。
> 2. **强异常安全退化**：`vector` 扩容搬家时依靠 `std::move_if_noexcept` 决定移动还是拷贝；如果移动构造未标 `noexcept`，搬到一半抛出异常将无法回滚旧数据，因此标准库为了保障强异常安全，只能退化为全量深拷贝。
> 3. **分段缓冲区 vs 单块连续内存**：`std::deque` 底层是由多个固定大小的连续分段块加中控指针数组组成的，首尾追加新元素只需新挂接一块缓冲区，从不搬迁旧块里已有的元素，因此**迭代器可能因中控数组扩容而失效，但指向元素的指针和引用永不失效**。

---

## 六、本课通关打卡

- [ ] 能清晰对比自动、静态、线程局部、动态四大存储期的生命周期、所在内存区及 Meyers Singleton 的用途。
- [ ] 已在本地分别跑通 `exp1_storage_duration.cpp` 与 `exp2_vector_reallocation.cpp`，并用 `-fsanitize=address,undefined` 亲眼触发一次 `heap-use-after-free` 报错。
- [ ] 养成工程习惯：跨越 `vector` 增删操作存逻辑下标、删除元素首选 C++20 `std::erase_if`、自定义移动构造一律标注 `noexcept`。

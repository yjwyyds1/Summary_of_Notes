---
id: CPP-27
title: shared_ptr 控制块解剖与线程安全边界
aliases:
  - CPP-27
  - shared_ptr
  - 控制块
  - Control Block
  - enable_shared_from_this
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《Effective Modern C++》Item 19, 21"
  - "《C++ Concurrency in Action (2nd)》Ch.3, Ch.7"
  - "《C++ Core Guidelines》R.22, R.23"
prerequisites:
  - "[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - smart-pointer
  - shared-ptr
  - control-block
  - thread-safety
  - interview-high-freq
---

# CPP-27：shared_ptr 控制块解剖与线程安全边界

> [!abstract] 🧭 本课定位
> 学完本课后，你能徒手画出 `shared_ptr` 双指针与控制块内存布局、清晰回答“线程安全边界”高频三连问，并能结合 `enable_shared_from_this` 与 COW 模式写出零崩溃的多线程共享代码。
> - **上一课**：[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]] ｜ **下一课**：[[CPP-28_weak_ptr破除循环引用与弱引用缓存]]
> - **跨学科联动**：[[CPP-28_weak_ptr破除循环引用与弱引用缓存]] · [[CPP-25_内存对齐alignas结构体填充与伪共享]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在异步网络回调、线程池任务分发或配置热更新场景中，一个对象往往同时被 3 个后台任务引用，**到底谁最先跑完、谁最后一个退场，在编译期根本无法预测**。

如果把引用计数直接写死在业务类内部，第三方库结构体和 `int` 这类内置类型就无法共享了。为此，`std::shared_ptr` 采用了“**16 字节双指针 + 堆上非侵入式控制块**”设计：不改动业务类本身哪怕 1 个字节，靠控制块里的原子计数器，让“最后一个离场的人自动关灯析构”。

但要注意：**它是重型武器，不是免费午餐**。每次按值拷贝 `shared_ptr` 都会触发 CPU 原子总线指令（如 x86 `lock xadd`），不需要移交或共享所有权时，函数传参仍应首选 `const T&` 或 `T*`。

> [!summary] ⚡ 核心结论
> 1. **双指针 + 控制块架构**：`sizeof(shared_ptr<T>) == 16`（内部存 `T* ptr_` 和 `ControlBlock* cb_`）；控制块存放原子强/弱计数、类型擦除删除器与分配器。
> 2. **`make_shared` 的性能与滞留两面性**：合并为 **1 次连续堆分配**（减少 `malloc`、缓存极度友好）；但强计数归零仅调 `~T()`，只要仍有 `weak_ptr` 存活，整块包含 `T` 的内存就**无法归还 OS**。
> 3. **三大线程安全边界**：① 多线程各自拷贝/析构**独立副本**——安全（计数原子）；② 多线程并发一读一写**同一个 `shared_ptr` 变量**——**不安全**（双指针非原子撕裂）；③ 多线程并发改写 `*sp` 业务数据——**不安全**。
> 4. **严禁 `shared_ptr<T>(this)`**：会新建第二个控制块触发 Double Free；类内部获取自身共享指针必须 `public` 继承 `std::enable_shared_from_this<T>` 并调 `shared_from_this()`。

---

## 二、核心原理分步讲透

### 2.1 16 字节双指针布局：`shared_ptr(new T)` vs `make_shared<T>()`

打开 `std::shared_ptr<T>` 的外壳，里面其实只有两个 8 字节指针：**数据指针 `T* ptr_`**（解引用 `*sp` 时直接访问它，零额外跳转）和**控制块指针 `ControlBlock* cb_`**（拷贝或析构时负责增减引用计数）。

这两个指针分离存储，带来了两种截然不同的堆内存组织方式：

```mermaid
flowchart TD
    subgraph LA["Layout A: shared_ptr(new T) — 2 次独立堆分配"]
        direction LR
        subgraph SA["Stack 栈对象 (16B)"]
            SA_P["0x00..0x07: T* ptr_ (8B)"]
            SA_C["0x08..0x0F: ControlBlock* cb_ (8B)"]
        end
        HA1["Heap Block #1: T 业务对象 payload (strong == 0 时立即 delete)"]
        HA2["Heap Block #2: Control Block (vptr / strong_cnt / weak_cnt / deleter, weak == 0 时 free)"]
        SA_P -->|"直指业务对象"| HA1
        SA_C -->|"直指独立控制块"| HA2
    end

    subgraph LB["Layout B: make_shared — 1 次合并连续堆分配 (Cache 极度友好)"]
        direction LR
        subgraph SB["Stack 栈对象 (16B)"]
            SB_P["0x00..0x07: T* ptr_ (8B)"]
            SB_C["0x08..0x0F: ControlBlock* cb_ (8B)"]
        end
        subgraph HB["Single Combined Heap Block (strong == 0 仅调 ~T(), weak == 0 才整体 free)"]
            HB_C["前半段: Control Block (vptr / strong_cnt / weak_cnt)"]
            HB_P["后半段: T 业务对象 payload (相邻原地构造)"]
        end
        SB_C -->|"指向块首控制区"| HB_C
        SB_P -->|"指向相邻数据区"| HB_P
    end
```

| 内存区域 / 对比维度 | `std::shared_ptr<T>(new T)`（Layout A） | `std::make_shared<T>()`（Layout B） |
| :--- | :--- | :--- |
| **栈上双指针布局 (`16B`)** | `0x00..0x07`: `T* ptr_`；`0x08..0x0F`: `ControlBlock* cb_` | `0x00..0x07`: `T* ptr_`；`0x08..0x0F`: `ControlBlock* cb_` |
| **堆分配次数与局部性** | **2 次独立堆分配**（对象与控制块地址分离） | **1 次连续堆分配**（控制块与 `T` 紧邻，Cache 极友好） |
| **`strong_cnt == 0` 时** | 调用 `~T()` **并立即释放** Heap Block #1 | 仅原地调用 `~T()`，**合并块内存暂不归还 OS** |
| **`weak_cnt == 0` 时** | 释放 Heap Block #2（控制块内存） | **整体 `free`** 包含控制块与 `T` 槽位的单块内存 |

- **为什么 `make_shared` 快**：它只向操作系统申请 **1 块连续内存**，既省掉一次 `malloc` 锁开销，又把控制块与业务对象紧挨着放进同一片缓存区域；而且它消除了 `foo(shared_ptr(new A), bar())` 在老标准下因 `bar()` 抛异常引发的裸指针泄漏。
- **为什么 `make_shared` 也有禁忌**：在合并内存块里，业务对象 `T` 的内存和控制块粘在一起无法单独切出归还。如果你的 `T` 是一个 500MB 的图像帧缓冲区，同时外面又挂着一个长期不释放的 `weak_ptr` 观察者，哪怕所有 `shared_ptr` 全销毁了，500MB 物理内存也会被迫陪葬到最后一个 `weak_ptr` 销毁！

### 2.2 强/弱引用计数状态机（为什么初始 `weak = 1`？）

控制块内部维护着两个独立的原子整数：`strong_cnt`（强引用计数，控制**对象 `T` 何时析构**）和 `weak_cnt`（弱引用计数，控制**控制块内存何时释放**）。

```mermaid
flowchart TD
    A["初始创建: strong=1, weak=1 (控制块自身隐含 +1 弱计数)"] --> B["拷贝 shared_ptr: strong++ (原子 relaxed)"]
    B --> C["析构 shared_ptr: strong-- (原子 acq_rel)"]
    C --> D{"strong == 0 ?"}
    D -->|"否"| E["对象继续存活"]
    D -->|"是"| F["调用 ~T() 销毁业务对象"]
    F --> G["释放控制块隐含弱引用: weak--"]
    G --> H{"weak == 0 ?"}
    H -->|"否: 仍有 weak_ptr 存活"| I["保留控制块 (make_shared 大块内存暂不归还!)"]
    H -->|"是"| J["销毁并 free 控制块内存"]
```

新手最容易疑惑：**刚开始还没有任何 `weak_ptr`，为什么 `weak` 初始值不是 `0` 而是 `1`？**

原因非常精妙：如果 `weak` 初始为 0，当 `strong` 跌到 0 开始执行 `~T()` 时，万一 `~T()` 内部刚好有成员变量持有一个 `weak_ptr` 并发生析构把 `weak` 减到 0，控制块就会在 `~T()` 还没跑完时被提前释放！因此，**全体强引用共同代持 `1` 份隐含弱引用**，直到 `~T()` 完全执行完毕后才执行那次 `weak--`。

#### 牢记控制块创建的“四大铁律”

只有以下三种情况会**新建**控制块，其他途径一律共享已有控制块：
1. 调用 `std::make_shared` / `std::allocate_shared`；
2. 从独占指针 `std::unique_ptr` 移动构造转换而来；
3. **首次**从原始裸指针 `new T` 构造 `shared_ptr`。
4. 相反，从已有 `shared_ptr` 拷贝/移动，或从 `weak_ptr::lock()` 提升，**绝对不新建控制块**。

### 2.3 三大线程安全边界与“双指针撕裂”推演

面试官最爱问的一句“**`shared_ptr` 是线程安全的吗？**”，必须拆成三个层级精准作答：

| 并发操作场景 | 是否线程安全？ | 底层根因 | 正确并发写法 |
| :--- | :---: | :--- | :--- |
| 多线程拷贝/析构**各自的 `shared_ptr` 副本** | **✅ 安全** | 控制块内 `strong_cnt` 为硬件原子整型 | 放心按值拷贝副本投递给各个工作线程 |
| 多线程一读一写**同一个 `shared_ptr` 变量** | **❌ 不安全（UB）** | `ptr_` 与 `cb_` 占 16 字节，普通赋值非原子 | 极短 `std::mutex` 护航，或用 C++20 `std::atomic<std::shared_ptr<T>>` |
| 多线程通过各自副本修改 `*sp` 业务字段 | **❌ 不安全（UB）** | 智能指针只护生命周期，不管业务数据竞争 | 业务对象内部加锁，或使用 `shared_ptr<const T>` + COW 替换 |

#### 为什么一读一写同一个 `shared_ptr` 变量会引发 Use-After-Free 崩溃？

假设全局变量 `g_cfg` 正被线程 A 读取、同时被线程 B 替换新版本：

1. **线程 A（读一半被打断）**：刚把 `g_cfg.ptr_` 和旧 `g_cfg.cb_` 拷进自己的局部寄存器，还没来得及给旧 `cb_` 的 `strong_cnt` 执行原子 `+1`，操作系统就把线程 A 切走了。
2. **线程 B（覆盖并释放旧块）**：把新对象赋给 `g_cfg`，同时将旧 `cb_` 的强计数从 1 减到 0，**直接把旧 `cb_` 控制块和旧配置内存 `free` 掉**！
3. **线程 A 醒来（访问已释放内存）**：线程 A 继续执行旧 `cb_->strong_cnt++`，一脚踩进已被释放的内存里，程序随机崩溃！

因此，多线程共享同一个 `shared_ptr` 槽位时，**即使拷贝那一微秒也必须加锁**，或者使用 C++20 的 `std::atomic<std::shared_ptr<T>>`。

### 2.4 `enable_shared_from_this` 与别名构造函数

- **如何从成员函数内部安全返回自身的 `shared_ptr`？**：绝对不能写 `return std::shared_ptr<Conn>(this);`（这会违反铁律新建第二个控制块，导致 Double Free）。正确做法是让类 **`public` 继承 `std::enable_shared_from_this<Conn>`**，基类内部藏着一个 `weak_ptr`（libstdc++ 中叫 `_M_weak_this`）。当外部通过 `make_shared<Conn>()` 构造完成后，标准库会自动把控制块回填进这个内部弱指针；此后成员函数调用 `shared_from_this()` 就能安全共享同一控制块。
- **什么是别名构造函数（Aliasing Constructor）？**：假设 `Conn` 内部有个成员 `std::string peer_`，你想对外只暴露一个 `std::shared_ptr<const std::string>`，但希望只要这个子视图还活着，外层的整个 `Conn` 就不能销毁！写法正是：`std::shared_ptr<const std::string> view(self, &self->peer_);`——它的 `ptr_` 指向子成员 `&self->peer_`，但它的 `cb_` 死死咬住外层 `self` 的控制块！

> [!note]- 🔎 进阶拓展：atomic<shared_ptr> 底层锁、指针转换家族与 Passkey 技巧
> - **C++20 `std::atomic<std::shared_ptr<T>>` 并不是无锁的**：在主流 `libstdc++` 与 `libc++` 实现中，它的 `is_lock_free()` 普遍返回 `false`（内部通过指针低位自旋锁或全局分片锁表实现 16 字节原子更新）。高并发读多写少场景（如配置热更新），极短持锁拷贝局部副本往往比盲目迷信它更透明可控。
> - **多态与 `const` 转换必须用共享控制块家族**：严禁把 `sp.get()` 强转后喂给新 `shared_ptr`；必须用 `std::static_pointer_cast`、`std::dynamic_pointer_cast`、`std::const_pointer_cast`（内部借助别名构造共享原控制块，强计数 `+1`）。
> - **C++17+ 数组与 Passkey 技巧**：C++17 起支持 `std::shared_ptr<T[]>`，C++20 支持 `std::make_shared<int[]>(100)`；若构造函数设为私有防止栈上创建，可配合内部 `struct PrivateKey {};` 形参（Passkey Idiom），既防裸构造又能照样享受 `make_shared` 单次连续堆分配。

---

## 三、动手实践：分步拆解与可运行实验

下面拆成 **3 个短小独立实验**，分别验证“内部取自身指针与别名保活”、“未托管栈对象抛 `bad_weak_ptr`”，以及“多线程安全 COW 热更新”。

### 步骤 1：创建实验目录并进入

**这一步干什么**：创建独立的 `~/cs-lab/cpp-27` 目录并切换工作路径。

```bash
mkdir -p ~/cs-lab/cpp-27 && cd ~/cs-lab/cpp-27
```

- `mkdir -p`：递归创建缺失目录，目录已存在时不报错。
- `&&`：确保建目录成功后再执行 `cd`。
- **预期输出**：无错误提示，终端进入 `~/cs-lab/cpp-27`。

---

### 实验 1：`enable_shared_from_this` 与别名构造函数保活

在当前目录创建 `exp1_aliasing.cpp`（29 行），验证 `sizeof(shared_ptr) == 16`，以及子成员视图如何替宿主对象续命：

```cpp
#include <iostream>
#include <memory>
#include <string>

class AsyncConn : public std::enable_shared_from_this<AsyncConn> {
    std::string peer_;
public:
    explicit AsyncConn(std::string p) : peer_(std::move(p)) {
        std::cout << "  [AsyncConn Ctor] " << peer_ << "\n";
    }
    ~AsyncConn() { std::cout << "  [AsyncConn Dtor] " << peer_ << "\n"; }
    std::shared_ptr<AsyncConn> keep_alive() { return shared_from_this(); }
    const std::string& peer() const noexcept { return peer_; }
};

int main() {
    std::cout << "sizeof(shared_ptr) = " << sizeof(std::shared_ptr<AsyncConn>) << " bytes\n";
    std::shared_ptr<const std::string> peer_view;
    {
        auto conn = std::make_shared<AsyncConn>("10.0.0.8:8080"); // strong=1
        auto self = conn->keep_alive();                           // 共享控制块: strong=2
        peer_view = std::shared_ptr<const std::string>(self, &self->peer()); // 别名构造: strong=3
        std::cout << "inside scope use_count = " << conn.use_count() << "\n";
    } // conn 与 self 销毁 (strong: 3 -> 1), AsyncConn 仍由 peer_view 保活!
    std::cout << "outside scope peer_view = " << *peer_view
              << " (use_count=" << peer_view.use_count() << ")\n";
    return 0; // peer_view 离开作用域, strong -> 0, 触发 ~AsyncConn()!
}
```

#### 步骤 2：编译实验 1 源码

**这一步干什么**：把 `exp1_aliasing.cpp` 编译为可执行程序 `exp1_aliasing`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_aliasing.cpp -o exp1_aliasing
```

- `-std=c++20`：启用 C++20 标准。
- `-O2`：开启二级优化。
- `-Wall -Wextra`：启用常见及额外警告。
- `-o exp1_aliasing`：指定输出可执行文件名称。
- **预期输出**：无任何编译告警，生成 `exp1_aliasing`。

#### 步骤 3：运行实验 1 并观察生命周期

**这一步干什么**：运行程序，核对 `~AsyncConn()` 究竟是在大括号结束时析构，还是等到 `main()` 末尾才析构。

```bash
./exp1_aliasing
```

- **预期输出与关键字段解读**：

```text
sizeof(shared_ptr) = 16 bytes
  [AsyncConn Ctor] 10.0.0.8:8080
inside scope use_count = 3
outside scope peer_view = 10.0.0.8:8080 (use_count=1)
  [AsyncConn Dtor] 10.0.0.8:8080
```

明明 `conn` 和 `self` 都在大括号结束时退出了作用域，但 `[AsyncConn Dtor]` 一直等到 `outside scope` 打印完毕、`peer_view` 销毁时才触发，完美证实别名构造把控制块寿命绑定给了子视图！

---

### 实验 2：验证未托管栈对象调用 `shared_from_this()` 的异常行为

在当前目录创建 `exp2_bad_weak.cpp`（18 行），验证如果对象没有先交给 `shared_ptr` 托管，直接调用 `shared_from_this()` 会发生什么：

```cpp
#include <iostream>
#include <memory>

struct Node : public std::enable_shared_from_this<Node> {
    std::shared_ptr<Node> grab() { return shared_from_this(); }
};

int main() {
    Node stack_node; // 建在栈上，从未被 shared_ptr 托管，内部 weak_ptr 为空！
    try {
        auto sp = stack_node.grab();
    } catch (const std::bad_weak_ptr& e) {
        std::cout << "Caught expected exception: " << e.what() << "\n";
    }
    return 0;
}
```

#### 步骤 4：编译实验 2 源码

**这一步干什么**：编译 `exp2_bad_weak.cpp`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_bad_weak.cpp -o exp2_bad_weak
```

- 参数含义与步骤 2 相同。
- **预期输出**：零警告编译通过（运行时才会检测到控制块未绑定）。

#### 步骤 5：运行实验 2 并解读异常类型

**这一步干什么**：运行程序确认标准库主动抛出 `std::bad_weak_ptr`，而不是默默返回空指针或野指针。

```bash
./exp2_bad_weak
```

- **预期输出**：

```text
Caught expected exception: bad_weak_ptr
```

---

### 实验 3：高并发 COW 配置热更新（极短临界区 + 无锁读取）

在当前目录创建 `exp3_cow_swap.cpp`（31 行），演示工业级配置热更新标准范式：**读线程极短持锁拷贝局部 `shared_ptr<const Config>` 后立刻解锁，锁外无锁读；写线程锁外构造新版本，锁内仅做指针交换**。

```cpp
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <thread>

struct Config {
    int version;
    std::string endpoint;
    Config(int v, std::string ep) : version(v), endpoint(std::move(ep)) {
        std::cout << "  [Config Ctor] v" << version << "\n";
    }
    ~Config() { std::cout << "  [Config Dtor] v" << version << "\n"; }
};

int main() {
    std::mutex cfg_mtx;
    auto global_cfg = std::make_shared<const Config>(1, "api.v1"); // const 保证读者不可篡改

    std::thread reader([&] {
        std::shared_ptr<const Config> local_snap;
        {
            std::lock_guard lk(cfg_mtx); // 仅在拷贝指针那一微秒加锁，防止双指针撕裂!
            local_snap = global_cfg;
        }
        std::cout << "  [Reader] got v" << local_snap->version << " -> " << local_snap->endpoint << "\n";
    });

    auto next_cfg = std::make_shared<const Config>(2, "api.v2"); // 重型初始化放在锁外!
    {
        std::lock_guard lk(cfg_mtx);
        global_cfg = std::move(next_cfg); // 锁内仅转移所有权，极快!
    }
    reader.join();
    return 0;
}
```

#### 步骤 6：带线程库参数编译实验 3

**这一步干什么**：编译多线程配置热更新程序（必须加上 `-pthread`）。

```bash
g++ -std=c++20 -O2 -pthread -Wall -Wextra exp3_cow_swap.cpp -o exp3_cow_swap
```

- `-pthread`：开启 POSIX 线程编译与链接支持，确保 `std::thread` 与 `std::mutex` 正常运行。
- `-O2 -Wall -Wextra`：开启优化与严格告警检查。
- **预期输出**：零警告通过编译，生成 `exp3_cow_swap`。

#### 步骤 7：运行实验 3 并解读输出顺序

**这一步干什么**：执行程序观察两个配置版本的构造与无缝退场。

```bash
./exp3_cow_swap
```

- **预期输出与关键字段解读**（因线程调度时机不同，`Reader` 可能读到 `v1` 或 `v2`）：

```text
  [Config Ctor] v1
  [Config Ctor] v2
  [Reader] got v2 -> api.v2
  [Config Dtor] v1
  [Config Dtor] v2
```

注意关键细节：无论 `reader` 抢先拿到 `v1` 还是后拿到 `v2`，即使它刚拿到 `v1` 主线程就把 `global_cfg` 换成了 `v2`，`v1` 的引用计数依然为 `1`，会一直稳稳活到 `reader` 打印结束离开作用域才安全析构！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：从裸 `this` 直接构造 `std::shared_ptr<T>(this)`

```diff
 std::shared_ptr<AsyncConn> AsyncConn::keep_alive() {
-    return std::shared_ptr<AsyncConn>(this); // ❌ 创建第二个独立控制块, 必爆 Double Free!
+    return shared_from_this();               // ✅ 复用基类内部 weak_this 绑定的同一控制块
 }
```

- **原因**：把同一个原始地址两次交给 `shared_ptr(raw)` 构造，会生成两个彼此毫不相干的控制块，最终对同一对象地址执行两次 `delete` 崩溃。

### 4.2 踩坑 2：无锁多线程一读一写同一个全局 `shared_ptr`

```diff
-// 线程 A 直接拷贝: auto snap = g_cfg;
-// 线程 B 直接改写: g_cfg = std::make_shared<Config>(2, "v2"); // ❌ 双指针撕裂 + UAF 崩溃!
+// ✅ 极短持锁拷贝局部副本（或使用 C++20 std::atomic<std::shared_ptr<const Config>>）
+std::shared_ptr<const Config> snap;
+{ std::lock_guard lk(mtx); snap = g_cfg; }
```

- **原因**：`shared_ptr` 内部是 16 字节的双指针结构，无锁并发一写一读会产生“指针指向新/旧对不上”或控制块被提前释放的撕裂读写。

### 4.3 踩坑 3：拿 `sp.get()` 强转类型后再重新构造 `shared_ptr`

```diff
 std::shared_ptr<Base> b = std::make_shared<Derived>();
-std::shared_ptr<Derived> d(static_cast<Derived*>(b.get())); // ❌ 又新建控制块，Double Free!
+auto d = std::static_pointer_cast<Derived>(b);              // ✅ 共享原控制块，strong_cnt 安全 +1!
```

- **原因**：`sp.get()` 只是借出裸指针。一旦把裸指针重新喂给 `shared_ptr` 构造函数，就会违反“控制块唯一”原则，必须使用 `static_pointer_cast` / `dynamic_pointer_cast` 系列函数。

---

## 五、自测与面试追问

1. **如果 `Base` 没有虚析构函数，执行 `std::shared_ptr<Base> sp = std::make_shared<Derived>();`，析构时 `~Derived()` 会被调用吗？`std::unique_ptr<Base>` 呢？**
2. **为什么不能在类的构造函数内部调用 `shared_from_this()`？工程上如何彻底防止对象被误建在栈上？**
3. **`std::make_shared` 一定比 `std::shared_ptr<T>(new T)` 好吗？什么情况下绝对不该用 `make_shared`？**

> [!tip]- 💡 点击查看解析
> 1. **`shared_ptr` 会正确调用 `~Derived()`，`unique_ptr` 不会（触发 UB）**：
>    - `make_shared<Derived>()` 在构造期创建控制块时，就把调用 `delete (Derived*)p` 的**类型擦除删除器**存进了控制块；析构时直接走控制块虚函数/函数指针，因此即使 `Base` 没有 `virtual ~Base()` 也能完整析构派生类。
>    - 而 `unique_ptr<Base>` 的默认删除器静态绑定在 `Base` 类型上，没有虚析构只会调 `~Base()` 造成派生类资源泄漏。
> 2. **构造函数结束前，外部控制块还没来得及写入 `_M_weak_this`**：
>    - C++ 对象必须先跑完 `T` 的构造函数，外层的 `make_shared` 才能拿到完整对象并把控制块地址回填进 `enable_shared_from_this` 内部的 `_M_weak_this`，因此在构造期内调用必然抛出 `std::bad_weak_ptr`。
>    - 工程上可以把构造函数设为 `private`，只暴露静态工厂 `static std::shared_ptr<T> create(...)` 彻底杜绝对象建在栈上。
> 3. **三种绝对不适合 `make_shared` 的场景**：
>    - ① 需要绑定自定义删除器（`make_shared` 不支持传入删除器）；
>    - ② 构造函数是私有的且没写 Passkey 技巧；
>    - ③ **托管超大对象（如百 MB 缓存块）且外部存在生命周期很长的 `weak_ptr`**（合并单块要等 `weak == 0` 才整体 `free`，会导致大对象物理内存长期滞留无法归还 OS）。

---

## 六、本课通关打卡

- [ ] 能徒手画出 `shared_ptr(new T)`（两块堆内存）与 `make_shared<T>()`（单块合并内存）的双指针 + 控制块架构图，并说明 `weak = 1` 的初始设计原因。
- [ ] 能按“各自副本 / 同一个 `shared_ptr` 变量 / `*sp` 业务对象”三层准确答出线程安全边界与撕裂读写原理。
- [ ] 已在本地分步编译运行 `exp1_aliasing.cpp`、`exp2_bad_weak.cpp` 和 `exp3_cow_swap.cpp`，掌握别名保活与 COW 极小临界区写法。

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
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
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

# CPP-27：`std::shared_ptr` 控制块解剖与线程安全边界

> [!abstract] 本课定位
> - **核心目标**：这是智能指针面试**含金量最高**的一课。彻底掌握 `shared_ptr` 双指针与控制块结构、`make_shared` 合并分配的利弊、别名构造（Aliasing Constructor）、`enable_shared_from_this` 原理与 `bad_weak_ptr` 陷阱、**三层线程安全边界**，以及手写简版 `SharedPtr` 与 COW 配置热更新范式。
> - **先修**：[[CPP-11_四大存储期与vector扩容引用失效]] · [[CPP-15_RAII资源获取即初始化与异常栈展开]] · [[CPP-18_左右值分类移动构造与std_move真相]] · [[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]。
> - **本课暂不展开**：`weak_ptr` 循环引用破环与缓存设计（见下一课 `CPP-28`）；发布共享快照的内存序原理（见 `CON-07`）。
> - **上一课**：[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]] ｜ **下一课**：[[CPP-28_weak_ptr破除循环引用与弱引用缓存]]

---

## 一、双指针与控制块：对象指针 ≠ 释放责任

常见 64 位实现中，`sizeof(std::shared_ptr<T>)` 是 **16 字节**，它里面装了两个裸指针：

1. **存储指针（`T*`）**：调用 `get()` `*` `->` 时实际访问的地址。
2. **控制块指针（`ControlBlock*`）**：指向堆上共享的控制块，里面保存：
   - **强引用计数**（atomic）：归零时销毁被管理对象 `T`（调 `~T()` 或删除器）。
   - **弱引用计数**（atomic，含强计数合持的隐式 +1）：归零时才释放**控制块内存本身**。
   - **类型擦除的删除器与分配器**（所以不同删除器不改变 `shared_ptr<T>` 类型）。

### `shared_ptr<T>(new T)` vs `make_shared<T>()` 内存布局对比

```mermaid
flowchart TD
    subgraph S1["shared_ptr&lt;T&gt;(new T)：2 次堆分配"]
        A1["堆块 1：对象 T"]
        A2["堆块 2：控制块 (strong, weak, deleter)"]
    end
    subgraph S2["make_shared&lt;T&gt;()：1 次合并堆分配"]
        B1["单块连续堆内存：[控制块 | 对象 T]"]
    end
```

- **`make_shared` 的优势**：只分配 1 次堆内存，缓存局部性更好，且避免异常求值空档。
- **`make_shared` 的唯一重大代价**：**对象析构 ≠ 内存返还！** 强计数归零时 `~T()` 照常执行，但只要还有任意 `weak_ptr` 活着（控制块不能释放），与它合在同一块内存里的 **`T` 所占字节就无法归还给操作系统**。如果 `T` 体积很大（如几十 MB 的缓存块）且可能被长期 `weak_ptr` 观测，应慎用 `make_shared`。
- **其他局限**：`make_shared` 不支持自定义删除器，也不能直接调用非公有构造函数。

> [!warning] 严禁从同一裸指针构造两个独立 `shared_ptr`
> ```cpp
> int* raw = new int(42);
> std::shared_ptr<int> p1(raw); // 建控制块 A（strong = 1）
> // std::shared_ptr<int> p2(raw); // ❌ 建控制块 B（strong = 1）-> 退出时双重释放！
> ```
> 正解是直接拷贝智能指针 `auto p2 = p1;`，共享同一控制块。

---

## 二、别名构造函数（Aliasing Constructor）：看字段，保全局

如果异步任务只需要读取大快照 `Quote` 里的 `price` 字段，直接传 `&record->price` 裸指针可能悬空；把 `&record->price` 重新包成独立 `shared_ptr` 又会错删成员地址。

**别名构造**把“访问谁”和“保活谁”彻底拆开：

```cpp
#include <cassert> // assert
#include <memory>  // std::shared_ptr、std::weak_ptr、std::make_shared

struct Quote {
    int price = 105;
};

int main() {
    auto record = std::make_shared<Quote>(); // strong = 1
    std::weak_ptr<Quote> probe = record;

    // 别名构造：暴露的 get() 是 &record->price，但共享 record 的控制块！
    std::shared_ptr<const int> price(record, &record->price); // strong = 2

    // 判定两个 shared_ptr 是否共享同一个控制块，必须用双向 owner_before！
    assert(!record.owner_before(price) && !price.owner_before(record));

    record.reset(); // strong: 2 -> 1，Quote 依然活着！
    assert(!probe.expired() && *price == 105);

    price.reset();  // strong: 1 -> 0，此时整个 Quote 才析构
    assert(probe.expired());
    return 0;
}
```

**注意**：别名保活的是宿主对象本身；如果 `&record->vec[0]` 指向的是会扩容搬迁的 `std::vector` 元素，保活宿主也防不住元素指针失效。

---

## 三、`enable_shared_from_this`：安全获取自身的 `shared_ptr`

在类成员函数里想把“自己”交给异步回调保活时，**绝不能写 `std::shared_ptr<Self>(this)`**（会建第二个控制块导致双重释放）。

正确做法是**公开且无歧义继承** `std::enable_shared_from_this<T>`（`<memory>`，C++11；`weak_from_this()` C++17 新增）：

```cpp
#include <iostream> // std::cout
#include <memory>   // std::enable_shared_from_this、std::shared_ptr、std::make_shared
#include <string>   // std::string
#include <utility>  // std::move

class AsyncConn : public std::enable_shared_from_this<AsyncConn> {
    std::string peer_;
public:
    explicit AsyncConn(std::string p) : peer_(std::move(p)) {}
    std::shared_ptr<AsyncConn> keep_alive() {
        // 内部持有一个隐藏 weak_ptr，从它安全升级为共享同一控制块的 shared_ptr
        return shared_from_this();
    }
    const std::string& peer() const noexcept { return peer_; }
};

int main() {
    auto conn = std::make_shared<AsyncConn>("10.0.0.8:8080");
    auto self = conn->keep_alive(); // 共享同一控制块，use_count == 2
    std::cout << self->peer() << " count=" << self.use_count() << '\n';

    // ❌ 错误场景：栈对象或在构造函数内部调用 shared_from_this()
    // 此时控制块尚未建立，隐藏 weak_ptr 为空；C++17 起抛出 std::bad_weak_ptr！
    AsyncConn stack_conn("local");
    try {
        auto bad = stack_conn.keep_alive();
        (void)bad;
    } catch (const std::bad_weak_ptr& e) {
        std::cout << "Caught: " << e.what() << '\n';
    }
    return 0;
}
```

工程习惯：给继承了 `enable_shared_from_this` 的类配一个**私有构造函数 + 静态 `create()` 工厂函数**（返回 `shared_ptr`），从源头杜绝栈上误建对象。

---

## 四、面试最高频：三层线程安全边界！

背下这句话：**`shared_ptr` 不是“万能线程安全指针”，必须分三层回答！**

| 并发操作场景 | 涉及的状态 | 是否线程安全 |
| :--- | :--- | :--- |
| 多线程操作**各自不同的** `shared_ptr` 副本 | 控制块引用计数 | **安全**（原子增减） |
| 多线程同时读写**同一个** `shared_ptr` 变量（如一个赋新值、一个读） | 双指针变量本体（16B 撕裂风险） | **不安全**（须加锁或 C++20 `std::atomic<std::shared_ptr<T>>`） |
| 多线程同时修改被管理的 `*sp` 业务字段 | 业务对象内存 | **不安全**（仍须锁或原子） |
| 用 `sp.use_count() == 1` 判断独占并写入 | 瞬时近似计数 | **不安全**（不能当写锁） |

> [!note] C++17 vs C++20 原子智能指针写法
> - **C++17**：对同一个 `shared_ptr` 变量并发读写，常用 `std::mutex` 保护，或旧式自由函数 `std::atomic_load` `std::atomic_store`（C++20 已弃用）。
> - **C++20**：新增偏特化 **`std::atomic<std::shared_ptr<T>>`**（`<memory>`），可直接原子读写同一个共享指针变量。

### 工业高频范式：COW 配置热更新（极短临界区）

```cpp
#include <iostream> // std::cout
#include <memory>   // std::shared_ptr、std::make_shared
#include <mutex>    // std::mutex、std::lock_guard（CTAD 省模板实参需 C++17）
#include <string>   // std::string
#include <thread>   // std::thread
#include <utility>  // std::move

struct Config {
    int version;
    std::string endpoint;
};

int main() {
    std::mutex cfg_mtx;
    // 用 const Config：发布后业务字段只读，读者拿到句柄即可锁外无锁读！
    auto global_cfg = std::make_shared<const Config>(Config{1, "api.v1"});

    std::thread reader([&] {
        std::shared_ptr<const Config> local_snap;
        {
            std::lock_guard lk(cfg_mtx); // 只在拷贝双指针这一瞬间加锁，防撕裂
            local_snap = global_cfg;
        } // 立刻解锁：哪怕此时写线程切到 v2，v1 也被 local_snap 保活直到打印完毕
        std::cout << "Reader v" << local_snap->version << ' ' << local_snap->endpoint << '\n';
    });

    // 重型构造放在锁外完成，锁内只做极快的指针交换
    auto next_cfg = std::make_shared<const Config>(Config{2, "api.v2"});
    {
        std::lock_guard lk(cfg_mtx);
        global_cfg = std::move(next_cfg);
    }
    reader.join();
    return 0;
}
```

---

## 五、手写简版 `SharedPtr<T>` 核心骨架（面试白板常考）

理解引用计数怎么做到“原子安全且拷贝不漏减”，看懂这份简化实现就够了：

```cpp
#include <atomic>  // std::atomic<std::size_t>
#include <cstddef> // std::size_t

template <typename T>
class SimpleSharedPtr {
    struct ControlBlock {
        std::atomic<std::size_t> strong{1}; // 初始强计数为 1
    };

    T* ptr_ = nullptr;
    ControlBlock* ctrl_ = nullptr;

    // 统一释放逻辑：仅当 fetch_sub 返回减之前的旧值为 1 时，才是最后一个强持有者
    void release() noexcept {
        if (ctrl_ && ctrl_->strong.fetch_sub(1, std::memory_order_acq_rel) == 1) {
            delete ptr_;
            delete ctrl_;
        }
        ptr_ = nullptr;
        ctrl_ = nullptr;
    }

public:
    SimpleSharedPtr() noexcept = default;
    explicit SimpleSharedPtr(T* p) : ptr_(p), ctrl_(p ? new ControlBlock{} : nullptr) {}

    // 拷贝构造：共享同一组指针，强计数原子 +1
    SimpleSharedPtr(const SimpleSharedPtr& other) noexcept
        : ptr_(other.ptr_), ctrl_(other.ctrl_) {
        if (ctrl_) ctrl_->strong.fetch_add(1, std::memory_order_relaxed);
    }

    // 拷贝赋值：先递增右边（天然防自赋值误删！），再释放左边，最后覆盖成员
    SimpleSharedPtr& operator=(const SimpleSharedPtr& other) noexcept {
        if (this != &other) {
            if (other.ctrl_) other.ctrl_->strong.fetch_add(1, std::memory_order_relaxed);
            release();
            ptr_ = other.ptr_;
            ctrl_ = other.ctrl_;
        }
        return *this;
    }

    // 移动构造：直接偷走双指针并清空源，零原子计数操作！
    SimpleSharedPtr(SimpleSharedPtr&& other) noexcept
        : ptr_(other.ptr_), ctrl_(other.ctrl_) {
        other.ptr_ = nullptr;
        other.ctrl_ = nullptr;
    }

    ~SimpleSharedPtr() noexcept { release(); }

    T* get() const noexcept { return ptr_; }
    std::size_t use_count() const noexcept {
        return ctrl_ ? ctrl_->strong.load(std::memory_order_relaxed) : 0;
    }
    T& operator*() const noexcept { return *ptr_; }
    T* operator->() const noexcept { return ptr_; }
};
```

> [!note] 教学简化说明
> 省略了弱引用计数（`weak_ptr`）、类型擦除删除器、`make_shared` 合并分配、空异常安全（`new ControlBlock` 抛异常时需先回收 `p`）以及移动赋值运算符。细节见 `std::shared_ptr` 源码。

---

## 六、扩展案例与易错对照

### P031

> [!note]- 可选补充（P031）：用双向 `owner_before` 判定共享所有权
> - `get()` 地址相等不能证明两个 `shared_ptr` 共享同一控制块（可能是错从裸指针建了两个控制块）；反之别名构造下 `get()` 地址不同却共享同一控制块。
> - 只有 `!a.owner_before(b) && !b.owner_before(a)` 才证明两者属于同一所有权组。

### P082

> [!note]- 可选补充（P082）：写时复制（COW）的引用泄漏与并发风险
> - 单线程下 `if (p.use_count() > 1) p = std::make_shared<std::string>(*p);` 可以实现“读共享、写分离”。
> - 但一旦对外返回了可写引用 `char&`，调用方就能绕过写前分离直接改旧块；而且在多线程下 `use_count()` 检查后另一线程可能刚完成拷贝，**不能用 `use_count()` 替代锁**。

### 单线程写时复制（COW）快照范式与四条红线

把 `shared_ptr<std::string>` 封装在类内，读时共享同一块堆内存，真正写入且 `use_count() > 1` 时才复制新块并做 `swap`，可同时实现零拷贝快照与强异常安全：

```cpp
#include <iostream> // std::cout
#include <memory>   // std::shared_ptr std::make_shared
#include <string>   // std::string

class Note {
    std::shared_ptr<std::string> p_ = std::make_shared<std::string>();

public:
    // 只返回 const 视图共享指针：外部只能读，绝不暴露可写的 std::string&
    std::shared_ptr<const std::string> snapshot() const { return p_; }

    // 警告：仅限单线程！多线程下 use_count() 判断存在 TOCTOU 竞态
    void append(char c) {
        if (p_.use_count() > 1) {
            auto next = std::make_shared<std::string>(*p_);
            next->push_back(c);
            p_.swap(next); // 新块准备好后再 noexcept 切换，失败时旧值无损
        } else {
            p_->push_back(c); // 独占时原地追加，零额外堆拷贝
        }
    }
};

int main() {
    Note a;
    a.append('A');           // use_count == 1，原地追加
    Note b = a;              // 共享 "A"，use_count == 2
    auto old = a.snapshot(); // 只读快照，use_count == 3

    b.append('B');           // b 检测到 > 1，分离出 "AB"；原块剩 a 和 old
    a.append('C');           // a 检测到 > 1，分离出 "AC"；原块剩 old

    std::cout << "old=" << *old
              << " a=" << *a.snapshot()
              << " b=" << *b.snapshot() << '\n'; // old=A a=AC b=AB
    return 0;
}
```

- **仅限单线程**：`use_count()` 只是瞬时快照估算，并发下检查通过的瞬间其他线程可能刚拷贝了一份 `Note`，无法充当写锁。
- **严禁返回可写引用**：暴露 `std::string&` 或 `char&` 会让调用者绕过 `use_count()` 检查原地篡改，污染所有共享快照。
- **移动后判空**：默认移动会把源对象的 `p_` 置空；若业务允许移动后的源对象继续调用 `append`，必须显式处理空指针。
- **内存驻留代价**：长期保留一个小快照会钉住整块底层大内存，直到最后一个 `shared_ptr` 析构。

---

## 七、记忆锚点速记卡

- **结构**：双指针（对象指针 + 控制块指针 = 16B）；强计数归零析构对象，弱计数归零释放控制块。
- **`make_shared` 权衡**：1 次分配缓存友好；代价是 `weak_ptr` 存活期间大对象内存无法归还 OS。
- **线程安全三层**：各副本安全；**同变量读写不安全**（锁或 C++20 `atomic<shared_ptr>`）；`*sp` 业务字段不安全。
- **两个严禁**：严禁同裸指针建两份 `shared_ptr`；严禁 `shared_ptr(this)`（改用 `enable_shared_from_this`）。

更多接口见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]（官方参考：[std::shared_ptr](https://en.cppreference.com/w/cpp/memory/shared_ptr)）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `std::shared_ptr` 内部结构是什么？控制块里存了什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 常见实现含两个指针（64 位下 16B）：对象指针与控制块指针。控制块位于堆上，包含原子强引用计数、原子弱引用计数，以及类型擦除的删除器和分配器。强计数归零销毁对象，弱计数也归零才释放控制块本身。

### 2. [基础必答] `std::shared_ptr` 的线程安全边界到底在哪里？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 必须分三层：多线程操作各自不同的 `shared_ptr` 副本是安全的（引用计数原子操作）；多线程同时读写**同一个** `shared_ptr` 变量**不安全**（双指针撕裂风险，须加锁或用 C++20 `std::atomic<std::shared_ptr<T>>`）；多线程同时修改 `*sp` 业务字段同样**不安全**，需另加同步或发布为 `const` 只读快照。

### 3. [基础必答] 为什么优先用 `std::make_shared`？它有什么缺点？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `make_shared` 将对象和控制块合并为一次堆分配，缓存友好且异常安全。缺点：强计数归零时只析构对象，只要还有 `weak_ptr` 存活，整块内存无法归还 OS；此外不支持自定义删除器，也不能直接调用非公有构造函数。

### 4. [易混辨析] `use_count()` 准确吗？能否在多线程下用 `if (sp.use_count() == 1)` 做独占修改？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不准确，多线程下只是瞬时近似值且不提供跨线程同步保证。判断完的下一纳秒其他线程就可能拷贝 `shared_ptr`。它仅用于调试观察，不能充当写锁。

### 5. [高频踩坑] 如何在成员函数里安全返回指向自身的 `shared_ptr`？直接 `shared_ptr(this)` 会怎样？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 直接写 `std::shared_ptr<T>(this)` 会建第二个控制块导致双重释放。正确做法是公有且无歧义继承 `std::enable_shared_from_this<T>` 并调用 `shared_from_this()`。注意绝不能对栈对象或在构造函数内调用（C++17 起抛 `std::bad_weak_ptr`）。

### 6. [机制追问] 什么是 `shared_ptr` 的别名构造函数？它有什么用？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `std::shared_ptr<U>(owner, member_ptr)` 允许暴露成员指针 `member_ptr`，却共享宿主 `owner` 的控制块与强计数，保证读取子字段期间整个宿主对象不被销毁。判断两个句柄是否同属一个控制块应使用双向 `!a.owner_before(b) && !b.owner_before(a)`。

### 7. [机制追问] 移动一个 `shared_ptr` 会修改引用计数吗？为什么拷贝赋值要先加右计数再减左？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 移动只转移双指针并清空源，**完全不涉及原子引用计数操作**，零开销。拷贝赋值先递增右计数再递减左计数（或判 `this != &other`），防止自赋值或间接引用自赋值时先把唯一对象误删成悬空指针。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |
| Q7 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]
- **下一课**　[[CPP-28_weak_ptr破除循环引用与弱引用缓存]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

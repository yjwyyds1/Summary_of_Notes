---
id: CPP-24
title: new/delete、placement new 与 malloc 区别
aliases:
  - CPP-24
  - new和malloc区别
  - placement new
  - operator new
  - 内存分配器
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《Effective C++》Item 49, 51, 52"
  - "《STL 源码剖析》Ch.2"
  - "《C++ Primer (5th)》Ch.19.1"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-15_RAII资源获取即初始化与异常栈展开]]"
  - "[[CPP-17_析构拷贝控制与三五零法则]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - memory-management
  - new-delete
  - placement-new
  - interview-high-freq
---

# CPP-24：`new`/`delete`、`placement new` 与 `malloc`/`free` 全解

> [!abstract] 本课定位
> - **核心目标**：把“申请原始字节”和“让对象开始/结束寿命”彻底拆开看。学完后能脱口说出 `new` 表达式三步流程、构造抛异常时的自动回滚机制、`new`/`malloc` 全部核心差异、`placement new` 与 `std::construct_at`/`std::destroy_at`（C++17 C++20）的正确用法，以及四组分配释放严格配对铁律。
> - **先修**：[[CPP-11_四大存储期与vector扩容引用失效]] · [[CPP-15_RAII资源获取即初始化与异常栈展开]] · [[CPP-17_析构拷贝控制与三五零法则]]。
> - **本课暂不展开**：自定义内存池（Pool Allocator）与 `std::pmr` 多态分配器体系细节。
> - **上一课**：[[CPP-23_四种显式类型转换与RTTI边界]] ｜ **下一课**：[[CPP-25_内存对齐alignas结构体填充与伪共享]]

---

## 一、核心直觉：拿到内存 ≠ 对象已经活着

很多人把“分配存储空间”和“构造一个对象”当成一件事。其实在 C++ 对象模型里，它们是两个独立动作：

- **分配原始字节**：从堆管理器（或栈数组）拿到一块足够大且满足对齐要求的地址。
- **开始对象寿命**：在这块地址上执行构造函数，对象从此合法可用。

对应地，销毁也有两步：**调用析构函数结束对象寿命** → **把原始存储归还给对应分配器**。

```mermaid
flowchart TD
    A["new T(args...) 表达式"] --> B["1. 调用 operator new 申请 sizeof(T) 字节"]
    B -->|"分配失败"| E1["默认抛 std::bad_alloc (nothrow 版返回 nullptr)"]
    B -->|"分配成功"| C["2. 在该地址调用 T 的构造函数"]
    C -->|"构造成功"| OK["返回类型为 T* 的新对象指针"]
    C -->|"构造抛异常"| RB["3. 运行时自动调用匹配的 operator delete 回滚内存"]
    RB --> E2["继续向外传播原异常"]
```

---

## 二、`new`/`delete` 与 `malloc`/`free` 全维度对比

这是 C++ 面试最高频的基础题之一。答全下面 7 个维度才算满分：

| 对比维度 | `new` / `delete` | `malloc` / `free` |
| :--- | :--- | :--- |
| 性质与头文件 | C++ 运算符（可重载 `operator new`） | `<cstdlib>` 库函数（不可重载） |
| 内存大小计算 | 编译器自动计算 `sizeof(T)` | 须手动传字节数 `sizeof(T) * n` |
| 返回类型 | 强类型 `T*`，类型安全 | 无类型 `void*`，C++ 下须显式转型 |
| 构造与析构 | 自动调用构造与析构函数 | 只管生字节，不调用非平凡构造析构 |
| 分配失败行为 | 默认抛 `std::bad_alloc`（`<new>`） | 返回 `nullptr`（或 `NULL`） |
| 对齐支持 | 原生感知 `alignof(T)`（过对齐 C++17 起自动） | 仅保证基础最大标量对齐 |
| 扩缩容能力 | 无对应运算符（改用容器 `std::vector`） | 有 `realloc`（但不能用于非平凡 C++ 对象） |

> [!note] 易错区分：`new` 表达式 vs `operator new` 函数
> - **`new T(args)`** 是 **new 表达式**：先调 `operator new` 拿字节，再调构造函数。
> - **`operator new(sz)`** 是**分配函数**：只负责申请未初始化字节（类似 `malloc`），可以按类或全局重载，不能由它直接触发构造函数。

### 失败处理与 `std::nothrow`（`<new>`）

在禁用异常或极度内存受限的底层路径下，可使用不抛分配异常的 `std::nothrow` 重载：

```cpp
#include <new> // std::nothrow、std::bad_alloc

int* p = new (std::nothrow) int{99}; // 分配失败返回 nullptr，不抛 std::bad_alloc
if (p != nullptr) {
    delete p;
    p = nullptr; // 只防当前变量二次 delete，不能清空其他别名副本
}
```

**笔试大坑**：`std::nothrow` **只抑制内存分配失败的 `std::bad_alloc`**；如果内存分配成功了，但 `T` 的构造函数内部抛出了业务异常，该异常依然会正常向外传播（此时运行时仍会自动调用匹配的 `operator delete` 回收刚才申请的内存）。

### 构造抛异常时的自动回滚验证

下面的代码直接展示了 `new Boom()` 在指针还来不及赋给任何变量时就抛异常，运行时如何自动回滚 `operator delete`：

```cpp
#include <cstddef>   // std::size_t
#include <cstdlib>   // std::malloc、std::free
#include <iostream>  // std::cout
#include <new>       // std::bad_alloc
#include <stdexcept> // std::runtime_error

struct Boom {
    static void* operator new(std::size_t sz) {
        void* p = std::malloc(sz);
        std::cout << "[1] operator new(" << sz << "B) -> " << p << '\n';
        if (!p) throw std::bad_alloc();
        return p;
    }
    // 必须提供与上面 operator new 参数匹配的 operator delete，构造失败时才能自动调用
    static void operator delete(void* p) noexcept {
        std::cout << "[3] auto rollback operator delete(" << p << ")\n";
        std::free(p);
    }
    Boom() {
        std::cout << "[2] Boom() throws!\n";
        throw std::runtime_error("init failed");
    }
};

int main() {
    try {
        new Boom(); // 没机会接住返回值，但 [3] 仍会在进入 catch 前自动归还 [1] 的地址
    } catch (const std::exception& e) {
        std::cout << "[4] caught: " << e.what() << '\n';
    }
    return 0;
}
```

执行顺序严格是 `[1] -> [2] -> [3] -> [4]`，不存在内存泄漏。

---

## 三、`placement new`：在已有存储上原位构造

当你已经在栈上、内存池或 `std::vector` 预留缓冲区里准备好了足够大的原始字节，只差“把对象放进去构造”时，就需要 **placement new（定位 new，非分配形式）**。

### 核心契约（C++17 vs C++20）

- 必须 `#include <new>`（使用 `std::destroy_at` `std::construct_at` 还需 `#include <memory>`）。
- 缓冲区必须同时满足：**容量 ≥ `sizeof(T)`** 且 **首地址满足 `alignof(T)`**（通常用 `alignas(T) std::byte slot[sizeof(T)];` 保证）。
- **C++17 构造**：`::new (static_cast<void*>(slot)) Order(7);`（注意全局限定 `::new` 防止类重载干扰）；销毁用 `std::destroy_at(p);`（C++17，等价于 `p->~Order()`）。
- **C++20 构造**：新增 `std::construct_at(slot_ptr, 7);`（`<memory>`），语义更直观且支持 `constexpr`。
- **绝对禁止 `delete p`**：这块存储不属于普通堆分配，结束寿命只调 `destroy_at(p)`，底层数组按原作用域或原分配器回收。

```cpp
#include <cassert> // assert
#include <cstddef> // std::byte
#include <memory>  // std::destroy_at（C++17）、std::construct_at（C++20）
#include <new>     // placement ::new

struct Order {
    int qty;
    explicit Order(int q) : qty(q) {} // 没有默认构造函数，无法直接 new Order[2]
};

int main() {
    // 只预留 2 个槽位的对齐生内存，此时存活 Order 数为 0
    alignas(Order) std::byte pool[sizeof(Order) * 2];

    // 方式 1（C++17/C++20 通用）：通过 placement new 在第 0 槽位构造对象
    Order* slot0 = ::new (static_cast<void*>(pool)) Order(7);
    assert(slot0->qty == 7);

    // 方式 2（C++17/C++20 通用）：在第 1 槽位构造对象
    Order* slot1 = ::new (static_cast<void*>(pool + sizeof(Order))) Order(9);
    assert(slot1->qty == 9);

    // 结束对象寿命（推荐按构造逆序），绝不能对 pool 或 slot 执行 delete！
    std::destroy_at(slot1);
    std::destroy_at(slot0);

    // 复用第 0 槽位：保存新返回的指针，不要继续使用已经失效的旧 slot0
    Order* reused = ::new (static_cast<void*>(pool)) Order(42);
    assert(reused->qty == 42);
    std::destroy_at(reused);
    return 0;
}
```

### 手写对象池必须守住的 4 条不变量

1. 每个槽位任一时刻最多只有 1 个活动对象。
2. 先标槽位为“准备中”，**只有构造函数成功返回后**才发布并计入活动数；如果构造抛异常，不要对该槽位无条件调 `destroy_at`。
3. 回收时确认无人再借用，显式销毁 1 次后再允许重用。
4. 旧地址被复用不代表业务身份未变（工程常用递增版本号/代号区分跨轮借用）。

---

## 四、四组分配与释放严格配对铁律

错配就是**未定义行为（UB）**，哪怕对 `int` 偶尔“没崩溃”也不代表合法，在 GCC/Clang 下用 `-g -fsanitize=address` 运行会立刻报出 `alloc-dealloc-mismatch`。

| 获取方式 | 唯一合法释放方式 | 常见误用后果 |
| :--- | :--- | :--- |
| `new T` | `delete p` | 混用 `free` 漏调析构且破坏堆元数据 |
| `new T[n]` | `delete[] p` | 混用 `delete` 漏调元素析构，并传错含隐藏 Cookie 的首地址 |
| `std::malloc(sz)` | `std::free(p)` | 混用 `delete` 对未构造裸字节强行调析构 |
| `placement new` | `std::destroy_at(p)` | 混用 `delete` 试图把局部数组或池子地址还给全局堆 |

### 为什么 `new T[n]` 混用 `delete` 特别惨烈？

对于带非平凡析构函数的类（例如 `std::string`），很多编译器 ABI 会在 `new std::string[3]` 申请的内存头部多留一小块隐藏区域（常叫 Cookie）记录元素数量 `3`，然后返回偏移后的地址给调用方。

- `delete[]` 知道往前退几个字节读出 `3`，逆序调 3 次 `~string()` 再把真正首地址交给 `free`。
- 误用普通 `delete` 只析构 1 次并把偏移后的地址交给堆管理器，直接造成**内存泄漏 + 堆损坏崩溃**。
- 注意：**隐藏 Cookie 的具体大小与布局依赖 ABI 实现**，不能靠自己算指针偏移去“偷看数组长度”。

### 补充：`delete nullptr;`、`p = nullptr;` 与 `void*` 边界

- `delete nullptr;` 与 `std::free(nullptr)` 标准都保证安全无操作。
- 释放后写 `p = nullptr;` 只能防止**当前指针变量**二次释放，防不住其他副本成为悬垂指针；现代代码优先用 `std::unique_ptr` `std::vector` 托管。
- `void*` 可暂存任意对象地址，但**不能直接解引用、不能做指针算术**；读取前必须 `static_cast<T*>` 转回原真实类型。

---

## 五、分配成本与选型依据：栈 vs 堆 vs 预留容量 `reserve`

写完代码后最容易忽视的成本差，往往藏在“到底发生了多少次堆分配与扩容搬家”里：

| 方案 | 典型分配成本 | 尾延迟与失效特征 | 推荐选型场景 |
| --- | --- | --- | --- |
| 栈（自动存储期） | 几乎零成本（挪动栈指针） | 无碎片，容量小（通常几 MB） | 生命周期短、大小已知的小对象或小数组 |
| 堆（`new` 或自然增长容器） | 相对昂贵（涉及分配器与锁/元数据） | 扩容搬家时出现单次 O(n) 尖刺，旧借用全废 | 大小运行期可变、寿命长或体积较大的对象 |
| 提前 `reserve(N)` | 把多次小分配合并成 1 次预分配 | 前 `N` 次 `push_back` 仅原地构造，不搬家 | 已知大概规模且对尾延迟敏感的批量收集 |

- **均摊 O(1) 不代表没有 P99 卡顿**：连续容器满容量时必须申请更大的新块、搬移所有旧元素（强异常安全下搬完前不能释放旧块，峰值内存短暂接近新旧之和），再释放旧块。
- **`reserve(N)` 改容量不改 `size()`**：标准只保证 `capacity() >= N`（不承诺精确倍率或精确等于 `N`）。若批次大小波动极大，给每个请求都按最大上限 `reserve` 反而浪费内存。

```cpp
#include <cassert>  // assert
#include <cstddef>  // std::size_t
#include <iostream> // std::cout
#include <numeric>  // std::accumulate 求和核对三组数据完全一致
#include <vector>   // std::vector

int main() {
    // 0: 自然增长   1: 一次预留 64   2: 反例（每次只多要 1 个位置）
    for (int mode : {0, 1, 2}) {
        std::vector<int> v;
        if (mode == 1) {
            v.reserve(64); // 仅申请原始容量，size() 仍是 0
        }

        std::size_t realloc_count = 0;
        for (int i = 0; i < 64; ++i) {
            const std::size_t before = v.capacity();
            if (mode == 2) {
                // 反例：循环里每次精确 reserve(size + 1)，破坏倍增策略，可能退化为 O(n^2)
                v.reserve(v.size() + 1);
            }
            v.push_back(i);
            if (v.capacity() != before) {
                ++realloc_count;
            }
        }

        if (mode == 1) {
            assert(realloc_count == 0); // 预留后前 64 次零扩容
        }
        assert(std::accumulate(v.begin(), v.end(), 0) == 2016);
        std::cout << "mode=" << mode << " reallocs=" << realloc_count << '\n';
    }
    return 0;
}
```

> [!warning] 错对同框：`reserve` 与 `resize` 千万别混用
> ```cpp
> std::vector<int> a;
> a.reserve(64);
> // 错：此时 a.size() == 0，[0, 64) 只是未构造原始存储，a[0] = 42 是越界 UB！
> // 对：用 a.push_back(42) 在末尾构造，或需要 64 个默认初始化元素时改用 resize(64)
>
> std::vector<int> b;
> b.resize(64); // size() == 64 且已值初始化为 0，可直接写 b[0] = 42
> ```

- **基准对比提醒**：比较“自然增长 vs `reserve`”时必须把 `reserve()` 本身的耗时算进总账；跨批次复用时注意 `clear()` 不会降低 `capacity()`，不要让第二轮起点沾便宜。

---

## 六、扩展案例与易错对照

### P004

> [!note]- 可选补充（P004）：用 `unique_ptr` 安全接管 `malloc` 返回的 C 资源
> - 严禁把 `std::malloc` 得到的指针交给默认 `std::unique_ptr<T>`（默认删除器调 `delete`，配对错误！）。
> - 正确写法是指定匹配删除器：`std::unique_ptr<void, decltype(&std::free)> p(std::malloc(8), &std::free);`。
> - 若 `malloc` 失败返回 `nullptr`，`!p` 为真直接走错误返回，离开作用域时不会对空指针调用删除器。

### P034

> [!note]- 可选补充（P034）：`new X[3]` 构造数组中途抛异常会发生什么？
> - 正常情况下，`new X[3]` 构造 3 次，`delete[]` 逆序析构 3 次。
> - 如果第 2 个元素（下标 1）的构造函数抛异常：**已完成构造的第 1 个元素会自动析构**，第 2 个元素本身未完成构造不会调用析构，随后运行时自动调用匹配的 `operator delete[]` 释放整块内存。

---

## 七、记忆锚点速记卡

- **三步流程**：`operator new` 拿字节 → 构造函数起寿命 → 构造失败自动调匹配 `operator delete` 回滚。
- **四组配对**：`new`/`delete`、`new[]`/`delete[]`、`malloc`/`free`、`placement new`/`destroy_at`（不释放存储）。
- **两个易忘点**：`std::nothrow` 只吞 `bad_alloc` 不吞构造异常；`std::construct_at` 是 C++20，`std::destroy_at` 是 C++17。

更多内存与智能指针接口见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]（官方参考：[new expression](https://en.cppreference.com/w/cpp/language/new) · [placement new](https://en.cppreference.com/w/cpp/language/new#Placement_new)）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `new`/`delete` 与 `malloc`/`free` 的核心区别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 可从 7 点回答：`new`/`delete` 是 C++ 运算符（可重载），自动算 `sizeof`，返回强类型 `T*`，自动调用构造与析构，失败默认抛 `std::bad_alloc`，感知过对齐；`malloc`/`free` 是 `<cstdlib>` 函数，手动传字节数，返回 `void*`，不调用构造析构，失败返 `nullptr`。扩缩容上只有 `realloc`，但不能直接搬移非平凡 C++ 对象。

### 2. [基础必答] `new` 表达式和 `operator new` 函数有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `operator new(sz)` 只是一个分配原始字节的库函数（类似 `malloc`），可以重载；`new T(args)` 表达式先调用 `operator new` 分配内存，再在该地址上调用 `T` 的构造函数并返回 `T*`。构造失败时编译器自动调用匹配的 `operator delete` 回收内存。

### 3. [基础必答] 为什么 `malloc` 不能配 `delete`，`new[]` 不能配普通 `delete`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 配对错误都是未定义行为（UB）。`malloc` 的裸字节未经构造，`delete` 会对未构造内存调用析构并把指针交给错误的释放器；`new T[n]` 对于带非平凡析构的类型通常在隐藏头部记录元素个数，`delete` 只析构首元素并传错起始地址，导致泄漏或堆损坏。可用 `-g -fsanitize=address` 精准捕获 `alloc-dealloc-mismatch`。

### 4. [高频实用] 什么是 `placement new`？它适合什么场景，用完怎么清理？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `placement new`（`<new>`）是在**已分配且满足对齐要求的原始内存**上直接构造对象，不触发新的堆分配，常见于对象池、内存池和容器底层（`std::vector` 等）。用完后只能显式调用 `p->~T()` 或 `std::destroy_at(p)`（C++17）结束对象寿命，**严禁 `delete p`**，底层内存由外层统一管理释放。C++20 也可用 `std::construct_at`。

### 5. [易混辨析] `new (std::nothrow) T` 就一定不会抛异常了吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不是。`std::nothrow` 只阻止内存分配失败时抛出 `std::bad_alloc`（改返 `nullptr`）；如果内存分配成功了，但 `T` 的构造函数本身抛了异常，该异常仍会正常向外传播（此时运行时会自动调用对应的释放函数归还刚拿到的内存）。

### 6. [机制追问] `new T[3]` 构造第 2 个元素时抛异常，内存和第 1 个对象会怎样？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 标准保证：已完成构造的第 1 个元素会被自动析构，尚未完成构造的第 2 个元素不会调用完整析构函数，随后运行时自动调用匹配的释放函数回收整块数组存储，不会泄漏内存。

### 7. [易混辨析] 每次 `delete p; p = nullptr;` 能彻底解决悬垂指针问题吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不能。它只把当前变量 `p` 置空，防止通过 `p` 自身再次 `delete` 或误解引用（`delete nullptr` 安全无操作）；但此前拷贝出去的其他指针副本依然保存旧地址成为悬垂指针。根本方案是使用 `std::unique_ptr` `std::shared_ptr` 和标准容器管理所有权。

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

- **上一课**　[[CPP-23_四种显式类型转换与RTTI边界]]
- **下一课**　[[CPP-25_内存对齐alignas结构体填充与伪共享]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

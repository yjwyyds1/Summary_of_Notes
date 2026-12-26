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
  - "[[CPP-07_string与vector实操及无符号size下溢]]"
  - "[[CPP-10_指针引用与const三层只读边界]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - lifetime
  - storage-duration
  - iterator-invalidation
---

# CPP-11：四大存储期与 `vector` 扩容引用失效

> [!abstract] 本课定位
> - **核心目标**：严格区分**作用域、生命周期、存储期**三个概念，掌握 **C++ 四大存储期**与 **`static` 四种作用（含 C++11 Meyers 单例线程安全初始化）**、**野指针 vs 悬空指针**，以及 **`std::vector` 增删扩容的完整引用/迭代器失效规则与 C++20 `std::erase_if`**。
> - **先修**：[[CPP-07_string与vector实操及无符号size下溢]] · [[CPP-10_指针引用与const三层只读边界]]
> - **上一课**：[[CPP-10_指针引用与const三层只读边界]] ｜ **下一课**：[[CPP-16_class封装类不变量初始化列表与explicit]]

---

## 一、先分开三个容易搅在一起的时间概念

- **作用域（Scope，编译期）**：源码里**哪里能按名字找到**这个实体（如块作用域、函数作用域、命名空间作用域）。
- **存储期（Storage Duration，运行时）**：底层**那块存储空间能持续存在多久**。
- **生命周期（Lifetime，运行时）**：对象**从构造完成到析构开始**，允许按该类型合法访问的时间段。

**核心直觉**：*“名字还在作用域里”不代表对象活着；“内存还在（例如 `vector::clear()` 后 `capacity()` 不变）”也不代表里面的对象还活着！*

### 局部块结束时逆序析构实录

```cpp
#include <iostream> // 提供 std::cout

struct Trace {
    int id;
    explicit Trace(int n) : id{n} { std::cout << "construct " << id << '\n'; }
    ~Trace() { std::cout << "destroy " << id << '\n'; }
};

int main() {
    Trace outer{1};
    {
        Trace inner{2};
        // 离开内层右花括号时，inner 立刻析构（不是等 return 才统一清理！）
    }
    std::cout << "after inner\n";
    return 0; // outer 在 main 结束时析构
}
```

输出严格为：
`construct 1` → `construct 2` → `destroy 2` → `after inner` → `destroy 1`。

---

## 二、四大存储期与 `static` 的四种作用（面试必考）

| 存储期 | 典型声明 | 存在时间 | 常见分配区与注意点 |
| --- | --- | --- | --- |
| 自动（Automatic） | 普通局部变量 | 离开所在代码块即结束 | 常见在栈（几 MB 上限），**返回其地址必悬空** |
| 静态（Static） | 全局变量 局部 `static` | 进程启动至退出 | 局部 `static` 名字仅在函数内可见，**状态跨调用保留** |
| 线程局部（Thread） | `thread_local`（C++11） | 所属线程启动至退出 | 每线程各一份独立拷贝，免加锁 |
| 动态（Dynamic） | `new` 容器堆缓冲 | 手动/RAII 释放前一直存在 | 堆空间大但分配慢，**优先交由容器或智能指针托管** |

*(小提示：局部定义的 `std::vector<int> v;` 本身的控制头在栈上，但它管理的元素缓冲区在**堆**上。)*

### `static` 关键字的四种作用

1. **修饰局部变量**：延长为静态存储期，只初始化一次，跨调用保留状态。
2. **修饰全局变量**：限制为当前翻译单元（单个 `.cpp`）内部链接，防跨文件重名。
3. **修饰普通函数**：限制为当前 `.cpp` 可见（现代 C++ 也常用匿名命名空间 `namespace { ... }` 替代）。
4. **修饰类成员**：属于整个类而非单个对象；静态成员函数没有 `this` 指针，不能访问非静态成员。C++17 起支持 `inline static` 成员变量直接在类内定义并初始化。

### C++11 Magic Statics 与 `thread_local`

- **函数内 `static` 局部变量的寿命与析构顺序**：名字仅在函数内可见，但对象从**首次执行到声明处**时才构造，并一直存活到程序正常退出，届时与其余静态存储期对象按**构造完成顺序的逆序**析构（注意：调用 `std::exit` 正常退出会析构静态对象，但不会析构当前栈帧自动对象）。
- **线程安全的懒汉初始化（Magic Statics）**：C++11 标准强制要求，多个线程同时首次到达同一个局部 `static` 的初始化语句时，只有一个线程执行初始化，其余线程阻塞等待直到完成（若构造函数抛异常，下次进入允许重新尝试初始化）。
- **初始化安全 ≠ 后续读写安全**：初始化完成后，`++calls` 这类“读 改 写”三步**没有自动互斥**，多线程并发执行依然是数据竞争（UB），须改用 `std::atomic` 或 `std::mutex`。
- **`thread_local` 也救不了线程池复用**：一个工作线程会先后处理文件 A 和文件 B；若用 `thread_local`（或给 `static` 加锁）保存行号，处理文件 B 时仍会接着文件 A 的尾号往下编。**加锁只能修竞争，不能把一份错误共享的状态拆成两份**！属于每份文档的状态应放进类的非静态成员。

```cpp
#include <cassert>  // assert
#include <cstddef>  // std::size_t
#include <iostream> // std::cout
#include <thread>   // std::thread（Linux 编译需加 -pthread）

int generate_seq() {
    static int seq{100}; // 首次初始化线程安全，但后续 ++seq 仅限单线程或加同步
    return ++seq;
}

int next_tls() {
    thread_local int cnt{0}; // 线程局部存储期：每条线程各自一份独立副本
    return ++cnt;
}

// 正确建模：每份文档独立持有状态，交错调用或线程池复用都不会串扰
class LineCounter {
    std::size_t next_{1}; // 非静态成员，随实例生灭
public:
    std::size_t issue() { return next_++; }
};

int main() {
    std::cout << "static: " << generate_seq() << ' ' << generate_seq() << '\n'; // 101 102

    int worker_val{};
    // 注意：thread 对象析构前若仍 joinable()，未 join()/detach() 会直接调用 std::terminate()
    std::thread worker([&worker_val] {
        worker_val = next_tls(); // 子线程自己的 cnt 从 0 变 1
    });
    worker.join(); // 等待子线程完成并确保安全读取 worker_val

    std::cout << "tls main=" << next_tls() << " worker=" << worker_val << '\n'; // 1 与 1

    LineCounter file_a, file_b;
    // 交错调用可立刻暴露“单文件测试掩盖的共享状态 Bug”
    assert(file_a.issue() == 1 && file_a.issue() == 2);
    assert(file_b.issue() == 1 && file_a.issue() == 3);
    return 0;
}
```

---

## 三、`std::vector` 扩容搬迁与引用/迭代器失效全表（高频必考）

`std::vector` 底层内存严格连续，任何可能移动元素的操作都会让旧借用失效：

```mermaid
flowchart TD
    A["对 std::vector 做修改操作"] --> B{"操作类型"}
    B -->|"push_back / emplace_back 触发扩容"| C["全部迭代器 指针 引用 失效"]
    B -->|"push_back / insert 未扩容"| D["插入点及之后失效；插入点之前仍有效"]
    B -->|"erase 删除元素"| E["被删位置及之后失效；被删位置之前仍有效"]
    B -->|"clear()"| F["全部元素已析构，全部借用失效（但 capacity 通常保留）"]
```

### P028

> [!note]- 可选补充（P028）：`reserve` 预留容量 vs `clear` 结束元素寿命
> 下例用存活计数器 `live` 证明：即使 `clear()` 后 `capacity() >= 2`（存储还在），元素对象也已经被彻底析构销毁了。
> ```cpp
> #include <cassert> // 提供 assert
> #include <vector>  // 提供 std::vector
>
> struct Item {
>     int* live;
>     explicit Item(int& n) : live{&n} { ++n; }
>     ~Item() { --*live; }
>     Item(const Item&) = delete;
>     Item(Item&& x) noexcept : live{x.live} { ++*live; }
> };
>
> int main() {
>     int live{0};
>     std::vector<Item> v;
>     v.reserve(2);         // 此时 live == 0，存储已留但无对象
>     v.emplace_back(live); // 构造第 1 个对象 -> live == 1
>     assert(live == 1);
>     v.clear();            // 析构全部对象 -> live == 0，但 capacity 仍 >= 2
>     assert(live == 0 && v.capacity() >= 2);
> }
> ```

### 三个正确工程习惯

1. **跨越 `vector` 增删时，存逻辑下标或业务 ID，不存物理指针/引用**（注意前方 `erase` 后连旧下标代表的业务记录都会前移错位，最稳是存业务 ID 再查）。
2. **遍历时删除元素**：
   - 传统写法：`it = v.erase(it);`（接住返回的新有效迭代器；**切忌 `erase` 后无脑 `++it`**）。
   - **C++20 首选**：`std::erase(v, val)` / `std::erase_if(v, pred)`（`#include <vector>`），一行搞定且返回删除元素个数。
3. **验证扩容不靠猜 1.5 倍还是 2 倍**：保存 `old = v.capacity()`，再 `v.reserve(old + 1)` 必定触发重分配。

```cpp
#include <cassert>  // 提供 assert
#include <cstddef>  // 提供 std::size_t
#include <iostream> // 提供 std::cout
#include <vector>   // 提供 std::vector 与 C++20 std::erase_if

int main() {
    std::vector<int> v;
    v.reserve(2);
    v.push_back(10);
    v.push_back(20);

    const std::size_t target_idx{0}; // 安全：记下标（前提是前面不删元素）
    {
        const int* first = &v[0];
        v.push_back(25); // 若此时恰好超过 capacity，first 即失效！
        (void)first;
    }

    auto old_cap = v.capacity();
    v.reserve(old_cap + 1); // 必定触发重分配搬家，此前任何旧指针引用全部作废
    assert(v.capacity() > old_cap && v[target_idx] == 10);

    // 错误反例：如果此时仍解引用扩容前的 old_addr（用 ASan 会报 heap-use-after-free）
    auto removed = std::erase_if(v, [](int x) { return x == 20; }); // C++20 安全删除
    std::cout << "removed=" << removed << " size=" << v.size() << '\n'; // removed=1 size=2
    return 0;
}
```

---

## 四、野指针 vs 悬空指针与三种借用对比

- **野指针（Wild Pointer）**：**从未初始化**，一开始就指向随机垃圾地址（如 `int* p;`）。防治：**声明即初始化**（`int* p{nullptr};`）。
- **悬空指针（Dangling Pointer）**：**曾经指向有效对象**，但对象已被销毁或容器已搬家，指针仍留着旧地址。防治：RAII 管理寿命、不返回局部地址、容器改动后重取借用。**判空 `p != nullptr` 完全拦不住悬空指针！**

*(延伸预览：非拥有视图 `std::string_view`（C++17）同样只是借用，原字符串销毁或扩容后视图立刻悬垂，详见 [[CPP-12_string_view零拷贝切片与悬垂铁律]]；类设计、RAII 与智能指针将在 [[CPP-16_class封装类不变量初始化列表与explicit]] 起系统展开。)*

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `static` 关键字在 C++ 中有哪四种常见作用？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 修饰局部变量：延长至静态存储期，跨调用保留状态。
> - 修饰全局变量：限制为当前 `.cpp` 内部链接。
> - 修饰普通函数：限制为当前 `.cpp` 可见。
> - 修饰类成员：属于整个类而非单个对象（静态成员函数无 `this` 指针；C++17 起支持 `inline static` 类内定义初始化）。

### 2. [机制追问] 为什么函数内的 `static` 局部变量在 C++11 后保证线程安全初始化？之后读写还安全吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - C++11 Magic Statics 规定多线程同时首次到达定义点时，只有唯一线程执行初始化，其余等待完成（抛异常可重试），因此 Meyers 单例天生线程安全懒加载。
> - **后续读写不自动线程安全**！并发修改仍需加锁或使用原子类型。

### 3. [易混辨析] `std::vector` 执行 `push_back`、`insert`、`erase`、`clear` 时分别让哪些迭代器/指针/引用失效？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - `push_back` / `insert` 若触发扩容：**全部**失效；若未扩容：仅**插入点及之后**失效。
> - `erase`：**被删点及之后**失效（循环里需 `it = v.erase(it);` 或 C++20 `std::erase_if`）。
> - `clear`：**全部**失效（即使 `capacity()` 不变）。

### 4. [基础必答] 栈（自动存储期）与堆（动态存储期）有何区别？`std::vector<int> v;` 存在哪？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 栈由编译器随作用域自动分配释放，极快但容量小（通常几 MB）；堆空间大但分配开销更高，须靠 RAII 容器或智能指针防止泄漏与重复释放。
> - `std::vector<int> v;` 声明在函数内时，`v` 的控制头（指针、大小、容量）在栈上，元素缓冲区在**堆**上。

### 5. [易混辨析] 野指针和悬空指针有什么区别？判空能防住悬空指针吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 野指针是**从未初始化**的垃圾地址；悬空指针是**曾经合法但目标已销毁或搬家**的旧地址。
> - 判空 `if (p != nullptr)` **防不住悬空指针**，因为旧地址依然是非空的。

### 6. [笔试必考] 下面代码输出顺序是什么？
```cpp
#include <iostream>
struct Trace {
    int id;
    explicit Trace(int n) : id{n} { std::cout << '+' << id << ' '; }
    ~Trace() { std::cout << '-' << id << ' '; }
};
int main() {
    Trace a{1};
    { Trace b{2}; }
    std::cout << "mid ";
}
```
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - **输出**：`+1 +2 -2 mid -1 `。对象在离开所属花括号时立刻逆序析构，不是等 `main` 末尾统一清理。

### 7. [机制追问] 函数按值返回局部 `std::vector` 为什么安全，而返回其中首元素指针 `&v[0]` 或 `std::string_view` 为什么危险？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 按值返回把拥有权交给调用方（且通常触发 NRVO 或移动，开销极低）。
> - 返回局部容器的元素指针、引用或 `string_view` 时，局部拥有者退出即析构缓冲，外部拿到的只是悬空借用。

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

---

## 学习记录

- [ ] 能分清作用域、存储期、生命周期，以及自动、静态、线程局部、动态四大存储期与 Meyers 单例。
- [ ] 熟背 `std::vector` 增删扩容失效规则，删除首选 C++20 `std::erase_if` 或 `it = v.erase(it)`。
- [ ] 牢记判空不能防悬空，跨越增删不存裸指针或引用，优先存业务 ID。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-10_指针引用与const三层只读边界]]
- **下一课**　[[CPP-16_class封装类不变量初始化列表与explicit]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

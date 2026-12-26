---
id: CPP-28
title: weak_ptr 破除循环引用与弱引用缓存
aliases:
  - CPP-28
  - weak_ptr
  - 循环引用
  - 弱引用缓存
  - 观察者模式
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《Effective Modern C++》Item 20"
  - "《C++ Primer (5th)》Ch.12.1.6"
  - "《C++ Core Guidelines》R.24"
prerequisites:
  - "[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]"
  - "[[CPP-27_shared_ptr控制块解剖与线程安全边界]]"
status: todo
estimated_minutes: 30
tags:
  - cpp
  - smart-pointer
  - weak-ptr
  - circular-reference
  - cache
  - interview-high-freq
---

# CPP-28：`std::weak_ptr` 破除循环引用与弱引用缓存

> [!abstract] 本课定位
> - **核心目标**：掌握 `std::weak_ptr` 不增强计数的本质、如何画所有权图定位并破除循环引用（含 Lambda 强捕获隐蔽环）、为什么**严禁先 `expired()` 再 `lock()`**、有序容器存 `weak_ptr` 为何必须配 `std::owner_less<>`，以及如何写出线程安全的弱引用资源缓存。
> - **先修**：[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]] · [[CPP-27_shared_ptr控制块解剖与线程安全边界]]。
> - **本课暂不展开**：跨线程异步取消与对象销毁竞争（见 `CON-01` `CON-06`）。
> - **上一课**：[[CPP-27_shared_ptr控制块解剖与线程安全边界]] ｜ **下一课**：[[CPP-29_临时对象延长与RVO_NRVO必消拷贝]]

---

## 一、循环引用：强计数卡死在 1 的内存泄漏

当对象 A 和对象 B 各自用 `std::shared_ptr` 指向对方时，外部所有句柄退出作用域后，A 和 B 互相手拉手，强计数双双停在 `1`，**永远无法归零析构**。

```mermaid
flowchart TD
    subgraph BAD["错误：双向 shared_ptr（外部释放后仍泄漏）"]
        PA["Parent (strong=1)"] -->|"shared_ptr child"| CB["Child (strong=1)"]
        CB -->|"shared_ptr parent"| PA
    end
    subgraph GOOD["正确：所有权方向强引用，回指弱引用"]
        P2["Parent (strong=1)"] -->|"shared_ptr child"| C2["Child (strong=1)"]
        C2 -.->|"weak_ptr parent（不增计数）"| P2
    end
```

**破环原则**：沿着实线（`shared_ptr`）找环，根据业务归属把**不负责延长对方寿命的回边**改成 `std::weak_ptr`（`<memory>`，C++11）。

```cpp
#include <iostream> // std::cout
#include <memory>   // std::shared_ptr、std::weak_ptr、std::make_shared
#include <string>   // std::string
#include <utility>  // std::move

struct Child; // 前向声明

struct Parent {
    std::string name;
    std::shared_ptr<Child> child; // 父拥有子：强引用
    explicit Parent(std::string n) : name(std::move(n)) {}
    ~Parent() { std::cout << "[Dtor] Parent: " << name << '\n'; }
};

struct Child {
    std::string name;
    std::weak_ptr<Parent> parent; // 子回指父：弱引用，不增加 Parent 强计数
    explicit Child(std::string n) : name(std::move(n)) {}
    ~Child() { std::cout << "[Dtor] Child : " << name << '\n'; }
};

int main() {
    {
        auto p = std::make_shared<Parent>("Root"); // Parent strong=1
        auto c = std::make_shared<Child>("Leaf");  // Child  strong=1
        p->child = c;  // Child  strong: 1 -> 2
        c->parent = p; // Parent strong: 仍为 1！
        std::cout << "Parent=" << p.use_count() << " Child=" << c.use_count() << '\n';
    } // p 析构 Parent: 1->0 -> ~Parent() 释放 child -> Child: 1->0 -> ~Child()
    return 0;
}
```

> [!warning] 隐蔽的循环引用：Lambda 强捕获 `shared_from_this()`
> 即使成员表里没有显式双向指针，如果对象 `obj` 长期持有一个回调函数 `std::function`，而该回调按值捕获了 `obj` 自己的 `shared_ptr`（`[self = shared_from_this()]`），一样会形成隐蔽闭环！长寿回调应弱捕获 `[weak = weak_from_this()]`（C++17），执行时先 `lock()` 判空。

---

## 二、安全访问铁律：一步 `lock()`，绝不先 `expired()`

`std::weak_ptr` **没有重载 `*` 和 `->`**。访问目标只有一条安全路径：

```cpp
// ❌ 错误写法（TOCTOU 竞态窗口）：
// if (!wp.expired()) {           // T1：此刻还活着
//     auto sp = wp.lock();       // T2：另一线程恰好释放了最后的强引用，sp 变空！
//     sp->do_something();        // T3：空指针解引用崩溃！
// }

// ✅ 唯一正确写法：原子检查并提升为局部 shared_ptr，保活整个使用区间
if (auto sp = wp.lock()) {
    // 只要 sp 还在作用域内，目标对象 100% 不会被销毁
    // （注意：它只保活对象寿命，不保护对象成员的并发写！）
    std::cout << *sp << '\n';
}
```

**常用成员速查（`<memory>`，C++11）**：

- `wp.lock()`：原子检测目标是否存活；存活则返回强引用 `shared_ptr<T>`（强计数 +1），否则返回空。
- `wp.expired()`：返回瞬时 `bool`（仅适合单线程调试或清理过期缓存项，绝不能用来门控后续解引用）。
- `wp.reset()`：清空当前弱观察，不影响原对象寿命。

---

## 三、有序容器存放 `weak_ptr`：必须用 `std::owner_less<>`

`std::weak_ptr` 没有重载 `==` 或 `<`，因为目标对象可能随时析构，拿对象地址比较没有稳定语义。

如果要把 `weak_ptr` 放进 `std::map` 或 `std::set`，必须指定按**控制块身份**排序的比较器 `std::owner_less<>`（`<memory>`，C++11；透明尖括号 `<>` 需 C++14）：

```cpp
#include <map>    // std::map
#include <memory> // std::weak_ptr、std::owner_less

// 按控制块身份稳定排序，即使所指对象已析构也不会破坏红黑树顺序
std::map<std::weak_ptr<int>, int, std::owner_less<>> observer_scores;
```

---

## 四、工业实战：线程安全的弱引用资源缓存

场景：图片/配置缓存表只存 `std::weak_ptr<Texture>`。热资源被业务方持有时直接复用；所有业务方都释放后资源自动析构，缓存不会无限膨胀。

```cpp
#include <iostream>      // std::cout
#include <memory>        // std::shared_ptr、std::weak_ptr、std::make_shared
#include <mutex>         // std::mutex、std::lock_guard（CTAD 需 C++17）
#include <string>        // std::string
#include <unordered_map> // std::unordered_map
#include <utility>       // std::move

struct Texture {
    std::string path;
    explicit Texture(std::string p) : path(std::move(p)) {
        std::cout << "  [Load] " << path << '\n';
    }
    ~Texture() { std::cout << "  [Free] " << path << '\n'; }
};

class TextureCache {
    std::mutex mtx_; // 保护“查表 -> 未命中创建 -> 写回”完整临界区，防并发重复加载
    std::unordered_map<std::string, std::weak_ptr<Texture>> table_;

public:
    std::shared_ptr<Texture> get(const std::string& path) {
        std::lock_guard lk(mtx_);

        // 注意：table_[path] 在键缺失时会自动插入默认空 weak_ptr；
        // 用 find() 避免查不存在或高频试探时堆积空壳键（这里为简洁演示直接复用）
        if (auto it = table_.find(path); it != table_.end()) {
            if (auto sp = it->second.lock()) {
                std::cout << "  [Hit ] " << path << '\n';
                return sp; // 命中：返回临时强引用，保活至调用方使用完毕
            }
        }
        // 未命中或已过期：重新创建，仅在表中保留弱引用
        auto sp = std::make_shared<Texture>(path);
        table_[path] = sp;
        return sp;
    }

    // 生产环境应定期清理已过期的键值对，防止键名本身堆积造成泄漏
    void sweep_expired() {
        std::lock_guard lk(mtx_);
        for (auto it = table_.begin(); it != table_.end();) {
            if (it->second.expired()) {
                it = table_.erase(it);
            } else {
                ++it;
            }
        }
    }
};

int main() {
    TextureCache cache;
    {
        auto t1 = cache.get("hero.png"); // [Load]
        auto t2 = cache.get("hero.png"); // [Hit ] 复用同一份
    } // t1 t2 退出 -> [Free] 自动释放，缓存并未吊住对象！
    cache.sweep_expired();
    auto t3 = cache.get("hero.png");     // 再次 [Load]
    return 0;
}
```

**易错点**：
- `weak_ptr::lock()` 是单点原子的，但它**防不住两个线程同时查表未命中而重复创建两份对象**，因此仍需 `std::mutex` 护住“查 → 建 → 写”三步。
- 缓存对象释放后，`table_` 里的**空壳 key 不会自动消失**，生产缓存需要 `sweep_expired()` 定期清扫（C++20 也可用 `std::erase_if`）。

---

## 五、扩展案例与易错对照

### P030

> [!note]- 可选补充（P030）：一次 `lock()` 覆盖一次完整操作
> - `auto hold = w.lock(); p.reset();` 期间，`hold` 作为强持有者保证对象依然可读。
> - `hold.reset();` 后再 `w.lock()` 必定返回空。不要在同一逻辑里先 `lock()` 丢弃结果再第二次 `lock()`。

### P035

> [!note]- 可选补充（P035）：带外部子节点的级联回收边界
> - `struct Node { std::shared_ptr<Node> child; std::weak_ptr<Node> parent; };`。
> - 若外部同时持有子节点强指针，根节点析构后子节点仍可存活，但 `child->parent.lock()` 返回空；最后一个子节点句柄释放后才完全销毁。

---

## 六、记忆锚点速记卡

- **破环原则**：沿强边找环，非拥有回指（及长寿回调捕获）改用 `weak_ptr` / `weak_from_this()`。
- **访问铁律**：永远写 `if (auto sp = wp.lock())`，绝不先 `expired()` 再 `lock()`。
- **两个计数**：强计数管对象析构，弱计数管控制块释放；`make_shared` 合并分配下整块内存等弱计数归零才回收。
- **容器与缓存**：有序容器存 `weak_ptr` 配 `std::owner_less<>`；弱缓存加锁防并发重复创建，并定期清理过期空壳键。

更多智能指针接口见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]（官方参考：[std::weak_ptr](https://en.cppreference.com/w/cpp/memory/weak_ptr)）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 什么是 `shared_ptr` 的循环引用？`weak_ptr` 如何打破它？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 两个或多个对象通过 `shared_ptr` 形成强引用闭环，外部句柄释放后彼此强计数仍 ≥ 1，永远无法归零析构。将非拥有方向的回指改成 `weak_ptr`（`<memory>`，C++11），它只观察不增加强计数，外部句柄释放时即可级联归零释放。

### 2. [基础必答] 为什么访问 `weak_ptr` 必须直接调用 `lock()`，不能先判 `expired()`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `expired()` 和后续 `lock()` 之间存在时间窗口（TOCTOU 竞态）：多线程下另一线程可能在这两行之间释放最后一个强引用，导致后续拿到空指针解引用崩溃。`lock()` 把“判活”和“强计数 +1”合并为一个原子操作，返回的局部 `shared_ptr` 保活整个使用区间。

### 3. [易混辨析] 强引用计数与弱引用计数分别控制什么释放？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 强引用计数归零时销毁被管理对象（调用析构函数/删除器）；弱引用计数归零时才释放控制块内存本身。因此 `weak_ptr` 才能在对象销毁后依然安全得知其已过期。若对象由 `make_shared` 合并分配，整块底层内存要等到弱引用也归零才返还给分配器。

### 4. [高频实用] 除破除循环引用外，`weak_ptr` 还有哪些典型工程用途？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 观察者模式的订阅者列表（避免发布者吊死已销毁订阅者）、不延长寿命的弱引用资源缓存、以及长寿异步回调中通过 `weak_from_this()`（C++17）避免捕获环。

### 5. [高频踩坑] `weak_ptr` 做资源缓存时，只靠 `lock()` 就线程安全了吗？还有什么隐患？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不够。`lock()` 无法防止多个线程同时查表未命中后重复创建两个实例，所以“查表 → 创建 → 写回”仍须加 `std::mutex`。此外对象销毁后哈希表里的过期 key 不会自动删除，必须定期清扫（如 `sweep_expired` 或 C++20 `std::erase_if`）。

### 6. [机制追问] 为什么 `weak_ptr` 不能直接放进 `std::set` `std::map`？怎么解决？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `weak_ptr` 没有重载 `operator<` 或 `operator==`，因为目标对象可能已销毁或地址被复用，按裸地址比较无稳定语义。放入有序容器时必须指定比较器 `std::owner_less<>`（`<memory>`，C++14 透明版），按控制块身份稳定排序。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-27_shared_ptr控制块解剖与线程安全边界]]
- **下一课**　[[CPP-29_临时对象延长与RVO_NRVO必消拷贝]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

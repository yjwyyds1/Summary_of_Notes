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

# CPP-28：weak_ptr 破除循环引用与弱引用缓存

> [!abstract] 🧭 本课定位
> 学完本课，你将理解 `std::weak_ptr` 与控制块的协作机制，能够根除 `shared_ptr` 循环引用泄漏，并独立写出线程安全的弱引用缓存与弱回调。
> - **上一课**：[[CPP-27_shared_ptr控制块解剖与线程安全边界]] ｜ **下一课**：[[CPP-29_临时对象延长与RVO_NRVO必消拷贝]]
> - **跨学科联动**：[[CPP-27_shared_ptr控制块解剖与线程安全边界]] · [[CPP-15_RAII资源获取即初始化与异常栈展开]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 只靠 `shared_ptr` 与裸指针会撞上的三个死结

在 [[CPP-27_shared_ptr控制块解剖与线程安全边界]] 中，我们用引用计数解决了共享所有权问题。但在真实项目里，只靠 `shared_ptr` 或裸指针会遇到三种死结：
- **死结 1：双向引用变成内存孤岛**。父节点用 `shared_ptr` 持有子节点，子节点也用 `shared_ptr` 指回父节点。外部局部指针销毁后，双方强计数都卡在 `1`，析构函数永远不执行。
- **死结 2：观察者列表的两难选择**。事件总线若存 `shared_ptr<Observer>`，关闭窗口后对象被总线强行续命而死不掉；若存裸指针 `Observer*`，窗口先销毁后总线通知会踩野指针崩溃。
- **死结 3：大资源缓存无法自动淘汰**。贴图缓存若用 `unordered_map<string, shared_ptr<Texture>>`，离开副本后贴图依然占满内存；改存裸指针又不知道对象何时被销毁。

### 1.2 核心直觉：只看不占名额的“旁观者”

**`std::weak_ptr` 是 `shared_ptr` 的弱观察者：它共享同一个控制块，能感知对象是否存活，想用时临时借一张强引用保活，不用时绝不阻止对象销毁。**

就像图书馆的“借阅记录本”与“巡检员”：借书人（`shared_ptr`）只要还有 1 个，书就不能下架；巡检员（`weak_ptr`）只登记在旁观名单里不占名额。最后一个借书人还书后书立刻销毁，巡检员下次一查就知道“书已不在”。

> [!summary] ⚡ 核心结论
> 1. **只加弱计数，不加强计数**：`weak_ptr` 指向控制块但只递增 `weak_cnt`，不改变 `strong_cnt`，绝不阻碍对象析构。
> 2. **破环黄金法则**：明确所有权方向——**父节点持有子节点用 `shared_ptr`（或 `unique_ptr`），子节点回指父节点一律用 `weak_ptr`**。
> 3. **唯一安全访问姿势 `wp.lock()`**：绝不先查 `expired()` 再转换，而是用 `if (auto sp = wp.lock())` 原子完成“检查存活 + 提升强引用”。
> 4. **适用边界**：`weak_ptr` 必须依附 `shared_ptr` 控制块；若父节点用 `unique_ptr<Child>` 独占且严格保证子绝不比父长寿，子回指父直接用裸指针 `Parent*` 更轻量。

---

## 二、核心原理分步讲透

### 2.1 循环引用为什么会让强计数卡在 `1`？

假设 `Parent` 拥有 `shared_ptr<Child> child`，同时 `Child` 也错误地拥有 `shared_ptr<Parent> parent`。我们按时间线追踪控制块里的 `strong_cnt`（强引用计数）：

1. **创建对象**：`auto p = make_shared<Parent>()` 与 `auto c = make_shared<Child>()` 后，两个控制块的 `strong_cnt` 都是 `1`。
2. **建立双向链接**：执行 `p->child = c` 使 `Child` 强计数升为 `2`；执行 `c->parent = p` 使 `Parent` 强计数也升为 `2`。
3. **外部变量离开作用域**：`c` 先销毁，使 `Child.strong` 从 `2` 降为 `1`（因为 `p->child` 还在指着它）；接着 `p` 销毁，使 `Parent.strong` 从 `2` 降为 `1`（因为 `c->parent` 还在指着它）。
4. **互锁死局**：此时外部已经没有任何变量能访问它们，但双方强计数都卡在 `1`，`~Parent()` 和 `~Child()` 永远不会被调用，形成永久内存泄漏。

如果把 `Child::parent` 改为 `std::weak_ptr<Parent>`，情况就会彻底反转：

```mermaid
flowchart LR
    subgraph Bad["反例: 双向 shared_ptr (循环泄漏)"]
        direction LR
        A1["Parent 对象 (strong = 1)"] -- "child (shared_ptr)" --> B1["Child 对象 (strong = 1)"]
        B1 -- "parent (shared_ptr)" --> A1
    end

    subgraph Good["正解: 父强子弱 (级联归零释放)"]
        direction LR
        P["Parent 对象 (strong = 1)"] -- "child (shared_ptr)" --> C["Child 对象 (strong = 1)"]
        C -. "parent (weak_ptr)" .-> P
    end
```

| 阶段 | 反例：双向 `shared_ptr` 计数变化 | 正解：子回指父改用 `weak_ptr` 计数变化 |
| :--- | :--- | :--- |
| **双向绑定完成** | `Parent.strong = 2`，`Child.strong = 2` | `Parent.strong = 1`（`weak` 增至 2），`Child.strong = 2` |
| **局部变量 `c` 销毁** | `Child.strong` 从 `2 -> 1` | `Child.strong` 从 `2 -> 1` |
| **局部变量 `p` 销毁** | `Parent.strong` 从 `2 -> 1`（卡死！） | `Parent.strong` 从 `1 -> 0`，触发 `~Parent()` |
| **级联清理结果** | 两个对象永久泄漏，析构函数不执行 | `~Parent()` 销毁成员 `child`，使 `Child.strong` 从 `1 -> 0`，触发 `~Child()` |

### 2.2 控制块里的两个计数器：`strong_cnt` 与 `weak_cnt`

很多人疑惑：“既然对象已经销毁了，为什么 `weak_ptr::expired()` 不会因为访问已释放内存而崩溃？”答案就在控制块的两个独立计数器里：

- **`strong_cnt`（强引用计数）**：记录当前有多少个 `shared_ptr` 拥有对象。一旦它减到 `0`，控制块就会立刻调用目标对象 `T` 的析构函数销毁对象本身。
- **`weak_cnt`（弱引用计数）**：记录控制块自身还被多少个观测者依赖（libstdc++ 中只要还有 `shared_ptr` 存活，控制块本身也算占 1 个弱计数）。只有当 **`strong_cnt == 0` 且 `weak_cnt == 0`** 时，控制块这块内存才会被 `delete`。

也就是说，对象死了，但只要还有 `weak_ptr` 活着，**控制块这座“墓碑”就不会拆**。`weak_ptr` 查询 `expired()` 时，只是读取还活着的控制块里的 `strong_cnt == 0`，因此绝对安全。

### 2.3 为什么 `weak_ptr` 禁止直接解引用？`lock()` 的原子保活流程

`std::weak_ptr` 故意不提供 `operator*` 和 `operator->`。原因很简单：在多线程环境里，“检查对象还活着”和“使用对象”之间存在时间差（TOCTOU 竞态）。

如果先调用 `if (!wp.expired())`，在下一纳秒另一个线程可能正好销毁了最后一个 `shared_ptr`，此时再去读取对象就会访问已释放内存。因此，必须调用 `wp.lock()`，用**原子 CAS（Compare-And-Swap）循环**把“检查”和“续命”合并成不可分割的动作：

```mermaid
flowchart TD
    A["线程调用 sp = wp.lock()"] --> B["原子读取控制块 strong_cnt"]
    B --> C{"strong_cnt == 0 ?"}
    C -- "是 (对象已析构或正在析构)" --> D["返回空 shared_ptr (nullptr)"]
    C -- "否 (strong_cnt > 0)" --> E["原子 CAS: 尝试将 strong_cnt 从 old 改为 old + 1"]
    E --> F{"CAS 成功?"}
    F -- "失败 (并发线程修改了计数)" --> B
    F -- "成功" --> G["返回有效 shared_ptr (局部保活期间对象绝不会死)"]
```

只有拿到 `lock()` 返回的非空 `shared_ptr` 后，当前线程才算正式借到了一张“强引用护身符”。只要这个局部 `sp` 还没离开作用域，哪怕其他线程全都 `reset()`，对象也绝对不会被销毁。

| 指针类型 | 是否增加 `strong_cnt` | 能否检测对象已死 | 多线程安全访问 | 典型适用场景 |
| :--- | :---: | :---: | :---: | :--- |
| `std::shared_ptr<T>` | ✅ 是 | 永远持有存活权 | ✅ 是（各自持有副本） | 明确的多方共享所有权 |
| `std::weak_ptr<T>` | ❌ 否 | **✅ 是（`lock()` 判空）** | **✅ 是（原子 CAS 保活）** | 破除循环引用、弱缓存、观察者/异步回调 |
| 裸指针 `T*` | ❌ 否 | ❌ 否（易成悬垂指针） | 需外部保证宿主存活 | 宿主生命周期严格覆盖借用者的短时间访问 |

### 2.4 工程典型应用：弱引用缓存与异步弱回调

在游戏引擎或后端服务中，大资源（贴图、模型、配置快照）的缓存最适合用 `std::unordered_map<std::string, std::weak_ptr<Texture>>`：

1. 调用方请求 `cache.get("hero.png")` 时，缓存加锁并用 `table_[path].lock()` 尝试提升。
2. 如果外部还有地方在使用这张贴图，`lock()` 成功并返回同一份 `shared_ptr`，实现零拷贝复用。
3. 一旦外部所有调用方都释放了 `shared_ptr`，`Texture` 自动析构释放显存/内存；下次再请求时，`lock()` 返回空，缓存按需重新加载。

同理，在定时器或网络异步回调中，如果对象继承了 `std::enable_shared_from_this<T>`，千万不要用 `[self = shared_from_this()]` 把自己锁死在回调里，而应该捕获 `[w = weak_from_this()]`（C++17 新增），回调触发时先 `if (auto s = w.lock())` 再操作对象。

> [!note]- 🔎 进阶拓展：CAS 底层代码、`make_shared` 内存滞留与僵尸 Key 清理
> - **1. libstdc++ `lock()` 的 CAS 死守底线**：
>   ```cpp
>   auto count = __atomic_load_n(&_M_use_count, __ATOMIC_RELAXED);
>   do {
>       if (count == 0) return false; // 一旦触及 0，严禁加回 1（绝不复活正在析构的对象）
>   } while (!__atomic_compare_exchange_n(
>       &_M_use_count, &count, count + 1,
>       true, __ATOMIC_ACQ_REL, __ATOMIC_RELAXED));
>   return true;
>   ```
> - **2. `make_shared` 与大对象内存延迟释放**：
>   `std::make_shared<T>()` 会把 `T` 对象和控制块分配在**同一块连续堆内存**里。当最后一个 `shared_ptr` 销毁时，会调用 `~T()` 析构对象，但**整块堆内存必须等到最后一个 `weak_ptr` 也销毁后才能 `free`**。如果 `T` 占几百 MB 且缓存里长期留着过期 `weak_ptr`，改用 `std::shared_ptr<T>(new T(...))` 分离分配可让本体内存立即归还堆管理器。
> - **3. 清理哈希表里的僵尸 Key**：
>   `table_` 存 `weak_ptr` 虽然释放了大对象，但 `std::string` Key 还会留在表里。工业级写法是在创建 `shared_ptr` 时传入自定义删除器，弱捕获缓存自身 `[weak_cache, key](T* p) { delete p; if (auto c = weak_cache.lock()) c->evict_if_expired(key); }`，并在锁内二次检查 `expired()` 后 `erase(key)`。

---

## 三、动手实践：分步拆解与可运行实验

### 3.1 环境准备（单条命令拆解）

#### 步骤 1：创建本课专属实验目录
```bash
mkdir -p ~/cs-lab/cpp-28
```
- `mkdir`：创建目录命令；`-p`：父目录不存在时一并创建，已存在不报错；`~/cs-lab/cpp-28`：目标路径（`~` 为用户主目录）。
- **预期输出**：无输出且退出码为 `0`。

#### 步骤 2：进入实验目录
```bash
cd ~/cs-lab/cpp-28
```
- `cd`：切换当前终端工作路径到 `~/cs-lab/cpp-28`。
- **预期输出**：终端当前路径变为 `~/cs-lab/cpp-28`。

### 3.2 实验 1：验证 `weak_ptr` 破除循环引用与级联析构

将以下代码保存为 `exp1_cycle.cpp`，观察父子互指时 `use_count()` 的变化及离开作用域后的级联析构顺序。

```cpp
#include <iostream>
#include <memory>
#include <string>

struct Child; // 前向声明，打破相互引用

struct Parent {
    std::string name;
    std::shared_ptr<Child> child; // 父 -> 子：强引用
    explicit Parent(std::string n) : name(std::move(n)) {
        std::cout << "[Ctor] Parent: " << name << "\n";
    }
    ~Parent() { std::cout << "[Dtor] Parent: " << name << "\n"; }
};

struct Child {
    std::string name;
    std::weak_ptr<Parent> parent; // 子 -> 父：弱引用，只看不占名额
    explicit Child(std::string n) : name(std::move(n)) {
        std::cout << "[Ctor] Child : " << name << "\n";
    }
    ~Child() { std::cout << "[Dtor] Child : " << name << "\n"; }
};

int main() {
    {
        auto p = std::make_shared<Parent>("Root");
        auto c = std::make_shared<Child>("Leaf");
        p->child = c;  // Child 强计数变成 2
        c->parent = p; // Parent 强计数依然是 1
        std::cout << "Parent strong count = " << p.use_count() << "\n";
        std::cout << "Child  strong count = " << c.use_count() << "\n";
        std::cout << "--- Leaving scope ---\n";
    } // c(Child: 2->1) -> p(Parent: 1->0 -> ~Parent -> ~Child)
    std::cout << "--- Scope exited ---\n";
    return 0;
}
```

#### 步骤 1：编译实验 1 源码
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_cycle.cpp -o exp1_cycle
```
- `g++`：GNU C++ 编译器；`-std=c++20`：启用 C++20 标准；`-O2`：二级优化；`-Wall -Wextra`：开启常见与额外警告；`exp1_cycle.cpp`：输入源码；`-o exp1_cycle`：指定输出可执行文件名。
- **预期输出**：无报错和警告（退出码 `0`），目录中出现 `exp1_cycle`。

#### 步骤 2：运行实验 1 程序
```bash
./exp1_cycle
```
- `./`：指定在当前目录寻找可执行文件（Unix/Git Bash 默认不从当前目录搜命令）；`exp1_cycle`：待运行程序名。
- **预期输出与字段解读**：
```text
[Ctor] Parent: Root
[Ctor] Child : Leaf
Parent strong count = 1
Child  strong count = 2
--- Leaving scope ---
[Dtor] Parent: Root
[Dtor] Child : Leaf
--- Scope exited ---
```
- `Parent strong count = 1` 证明 `c->parent = p` 未增加强计数；两个 `[Dtor]` 在 `--- Scope exited ---` 前按先父后子顺序全部触发。
- **改一行验证泄漏**：把第 18 行 `std::weak_ptr<Parent>` 改成 `std::shared_ptr<Parent>` 后重编运行，会看到 `Parent strong count = 2` 且两行 `[Dtor]` 全部消失。

### 3.3 实验 2：验证 `lock()` 的安全保活与过期检测

新建 `exp2_lock.cpp`，验证对象存活与销毁两种状态下 `wp.lock()` 的返回值及临时强计数变化。

```cpp
#include <iostream>
#include <memory>

void inspect(const std::weak_ptr<int>& wp, const char* stage) {
    if (auto sp = wp.lock()) { // 原子检查并提升为局部 shared_ptr
        std::cout << "[" << stage << "] alive! value=" << *sp
                  << ", strong_count_during_lock=" << sp.use_count() << "\n";
    } else {
        std::cout << "[" << stage << "] expired! lock() returned nullptr\n";
    }
}

int main() {
    auto owner = std::make_shared<int>(42);
    std::weak_ptr<int> observer = owner;
    std::cout << "Before lock, owner.use_count() = " << owner.use_count() << "\n";
    inspect(observer, "Step 1"); // lock() 期间强计数临时变成 2
    owner.reset();               // 释放唯一强引用，int(42) 立即销毁
    std::cout << "After owner.reset(), observer.expired() = "
              << std::boolalpha << observer.expired() << "\n";
    inspect(observer, "Step 2"); // lock() 安全返回空指针
    return 0;
}
```

#### 步骤 1：编译实验 2 源码
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_lock.cpp -o exp2_lock
```
- 各编译参数同实验 1，输入替换为 `exp2_lock.cpp`，输出指定为 `exp2_lock`。
- **预期输出**：无报错无警告，生成 `exp2_lock`。

#### 步骤 2：运行实验 2 程序
```bash
./exp2_lock
```
- `./exp2_lock`：执行当前目录下的 `exp2_lock`。
- **预期输出与字段解读**：
```text
Before lock, owner.use_count() = 1
[Step 1] alive! value=42, strong_count_during_lock=2
After owner.reset(), observer.expired() = true
[Step 2] expired! lock() returned nullptr
```
- `strong_count_during_lock=2` 证明 `lock()` 在 `if` 作用域内临时把强计数从 `1` 抬升为 `2`；`owner.reset()` 后 `expired()` 为 `true`，`lock()` 安全返回空指针。

### 3.4 实验 3：手写线程安全的 `weak_ptr` 弱引用缓存

新建 `exp3_cache.cpp`，演示贴图缓存“首次加载 -> 命中复用 -> 无人引用后自动释放 -> 再次请求自动重载”的闭环。

```cpp
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>

struct Texture {
    std::string path;
    explicit Texture(std::string p) : path(std::move(p)) { std::cout << "  [Load] " << path << "\n"; }
    ~Texture() { std::cout << "  [Free] " << path << "\n"; }
};

class TextureCache {
    std::mutex mtx_;
    std::unordered_map<std::string, std::weak_ptr<Texture>> table_;
public:
    std::shared_ptr<Texture> get(const std::string& path) {
        std::lock_guard lk(mtx_);
        auto sp = table_[path].lock();
        if (!sp) {
            sp = std::make_shared<Texture>(path);
            table_[path] = sp; // 仅存弱引用，不延长生命周期
        } else {
            std::cout << "  [Hit ] " << path << "\n";
        }
        return sp;
    }
};

int main() {
    TextureCache cache;
    {
        auto t1 = cache.get("hero.png"); // 首次加载
        auto t2 = cache.get("hero.png"); // 命中复用
    } // t1、t2 销毁 -> Texture 自动释放
    auto t3 = cache.get("hero.png");     // 自动重新加载
    return 0;
}
```

#### 步骤 1：编译实验 3 源码
```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_cache.cpp -o exp3_cache
```
- 编译参数同前（旧版 Linux 如遇线程库链接报错可追加 `-pthread`），输出为 `exp3_cache`。
- **预期输出**：无报错无警告，生成 `exp3_cache`。

#### 步骤 2：运行实验 3 程序
```bash
./exp3_cache
```
- `./exp3_cache`：运行当前目录下的 `exp3_cache`。
- **预期输出与字段解读**：
```text
  [Load] hero.png
  [Hit ] hero.png
  [Free] hero.png
  [Load] hero.png
  [Free] hero.png
```
- 内层 `{}` 结束瞬间立刻打印 `[Free] hero.png`，说明缓存完全没有拖住对象内存；第 4 行 `t3` 再次请求时 `lock()` 失效并自动重新 `[Load]`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：先 `expired()` 判断，再用 `weak_ptr` 构造 `shared_ptr`
- **错误写法**：
  ```cpp
  if (!wp.expired()) {
      std::shared_ptr<Widget> sp(wp); // ❌ 危险！存在 TOCTOU 竞态窗口
      sp->draw();
  }
  ```
- **正确写法**：
  ```cpp
  if (auto sp = wp.lock()) {          // ✅ 原子检查并提升，失败只返回 nullptr
      sp->draw();
  }
  ```
- **原因**：多线程下 `expired()` 返回 `false` 后、构造 `sp` 前，其他线程可能已销毁最后一个强引用，导致构造函数抛出 `std::bad_weak_ptr` 崩溃。

### 4.2 踩坑 2：直接把 `weak_ptr` 放入 `std::set` / `std::map` 或比较相等
- **错误写法**：
  ```cpp
  std::set<std::weak_ptr<Node>> observers; // ❌ 编译报错：weak_ptr 没有 operator<
  if (wp1 == wp2) { ... }                  // ❌ 编译报错：weak_ptr 没有 operator==
  ```
- **正确写法**：
  ```cpp
  std::set<std::weak_ptr<Node>, std::owner_less<>> observers; // ✅ 按控制块地址比较
  ```
- **原因**：`weak_ptr` 指向的对象随时可能失效，按“值”或“裸指针”比较语义模糊，因此标准库禁用比较符，强制使用 `std::owner_less<>` 按控制块地址排序。

### 4.3 踩坑 3：异步 Lambda 回调捕获 `shared_from_this()` 形成隐式自环
- **错误写法**：
  ```cpp
  timer_.on_tick = [self = shared_from_this()]() { self->tick(); }; // ❌ 自己锁死自己
  ```
- **正确写法**：
  ```cpp
  timer_.on_tick = [w = weak_from_this()]() { // ✅ C++17 weak_from_this 弱捕获
      if (auto self = w.lock()) self->tick();
  };
  ```
- **原因**：对象成员持有捕获自身 `shared_from_this()` 的回调会制造单节点自环，`strong_cnt` 永远多 `1`，必须改用 `weak_from_this()`。

---

## 五、自测与面试追问

1. **64 位平台上一个 `std::weak_ptr<T>` 占多少字节？构造它时需要额外在堆上分配控制块吗？**
2. **如果线程 A 刚观测到 `wp.expired() == true`，能断言目标对象的析构函数 `~T()` 已经彻底执行完了吗？**
3. **如果用 `std::make_shared<Texture>()` 创建一张 500MB 贴图并放进 `weak_ptr` 缓存，外部所有 `shared_ptr` 都销毁后，这 500MB 内存会立刻 `free` 吗？**

> [!tip]- 💡 点击查看解析
> 1. **16 字节，零额外堆分配**：64 位系统下 `sizeof(std::weak_ptr<T>) == 16`（内部包含一个对象指针 `ptr_` 和一个控制块指针 `cb_`），直接复用已有 `shared_ptr` 的控制块并把 `weak_cnt` 加 `1`，不会触发新的 `new`。
> 2. **不能**：最后一个 `shared_ptr` 析构时，流程是**先**把 `strong_cnt` 原子减为 `0`（此时另一线程已经会看到 `expired() == true`），**随后**才开始执行 `~T()`。在 `~T()` 运行的那几微秒里，标准只保证 `lock()` 绝不会再复活这个对象，不保证析构体已经收尾。
> 3. **不会立刻 `free`**：`std::make_shared` 把 `Texture` 对象和控制块合并在同一块大堆内存里，虽然 `~Texture()` 会立刻执行（释放它内部持有的显存或子资源），但 `Texture` 结构体本身占用的那整块堆内存必须等到缓存里的 `weak_ptr` 也被擦除或覆盖、`weak_cnt` 归零时才会 `free`。**解法**：对超大对象缓存改用 `std::shared_ptr<Texture>(new Texture(...))` 分离分配，强计数归零瞬间立刻 `delete` 500MB 本体，只滞留几十字节控制块。

---

## 六、本课通关打卡

- [ ] 能向他人画图讲清循环引用为何卡在 `strong_cnt == 1`，以及 `weak_ptr` 如何让父子关系实现级联归零释放。
- [ ] 已逐个编译运行 `exp1_cycle.cpp`、`exp2_lock.cpp`、`exp3_cache.cpp`，并亲自把 `exp1` 改回 `shared_ptr` 观察析构日志消失。
- [ ] 形成条件反射：访问 `weak_ptr` 一律写 `if (auto sp = wp.lock())`，有序容器里存 `weak_ptr` 一律配 `std::owner_less<>`。

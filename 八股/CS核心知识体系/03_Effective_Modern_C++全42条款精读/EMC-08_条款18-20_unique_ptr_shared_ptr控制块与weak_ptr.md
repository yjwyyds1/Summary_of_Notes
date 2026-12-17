---
id: EMC-08
title: "条款18-20：unique_ptr、shared_ptr 控制块与 weak_ptr"
aliases:
  - EMC-08
  - unique_ptr零开销与自定义删除器
  - shared_ptr控制块与双重释放
  - weak_ptr打破循环引用
module: "03_Effective_Modern_C++全42条款精读"
source_books:
  - "Scott Meyers, Effective Modern C++, Item 18, Item 19 & Item 20"
  - "C++20 Standard [unique.ptr], [util.smartptr.shared], [util.smartptr.weak]"
prerequisites:
  - "[[EMC-07_条款15-17_constexpr线程安全const与特殊成员表]]"
status: todo
estimated_minutes: 35
tags:
  - cpp/modern-cpp
  - cpp/smart-pointers
  - cpp/memory-management
  - interview/high-freq
---

# EMC-08：条款18-20：unique_ptr、shared_ptr 控制块与 weak_ptr

> [!abstract] 🧭 本课定位
> 学完本课，你能用三种智能指针精确建模“独占、共享、观察”三类资源所有权，并彻底杜绝控制块分裂与循环引用导致的崩溃或泄漏。
> - **上一课**：[[EMC-07_条款15-17_constexpr线程安全const与特殊成员表]] ｜ **下一课**：[[EMC-09_条款21-22_make系列边界与Pimpl析构位置]]
> - **跨学科联动**：[[EMC-09_条款21-22_make系列边界与Pimpl析构位置]] · [[EMC-13_条款31-32_Lambda默认捕获悬空与初始化移动捕获]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在传统 C++ 中，裸指针 `T*` 最大的缺陷是**不表达所有权**：拿到一个指针，你不知道它指向栈还是堆，也不知道自己该不该 `delete` 它。

一旦函数提前 `return` 或抛出异常，手动 `delete` 极易遗漏造成泄漏；多人共持同一指针时，又容易重复释放（Double Free）或访问已释放的悬空内存。

现代 C++ 没有引入重型垃圾回收器（GC），而是通过 RAII 把**“谁拥有资源、何时释放”**直接写进三种智能指针的类型契约里：

1. **独占所有权 `std::unique_ptr`（Item 18）**：90% 的堆资源同时只需一个主人，大小与裸指针完全一致（64 位下 8 字节），零原子操作开销，只允许移动不允许拷贝。
2. **共享所有权 `std::shared_ptr`（Item 19）**：多方异步共持同一对象、无法预知谁最后退出时使用，通过堆上的**控制块（Control Block）**做原子引用计数。
3. **非拥有观察 `std::weak_ptr`（Item 20）**：像一张“观察者门票”，不增加强引用计数，专治双向指针循环引用，访问前必须用原子的 `lock()` 确认对象仍存活。

> [!summary] ⚡ 核心结论
> 1. **默认首选 `unique_ptr`**：工厂函数返回 `unique_ptr` 最灵活，调用方需要共享时一行移动即可无缝升级为 `shared_ptr`。
> 2. **无捕获 Lambda 是最佳自定义删除器**：删除器是 `unique_ptr` 类型的一部分，无捕获 Lambda 可触发空基类优化（EBO）保持 8B 零膨胀。
> 3. **严禁同一个裸指针变量创建多个 `shared_ptr`**：这会造出多个互不知晓的控制块导致 Double Free；类内从 `this` 生成必须继承 `std::enable_shared_from_this<T>`。
> 4. **检测 `weak_ptr` 必须用原子的 `wp.lock()`**：禁止先 `if (!wp.expired())` 再构造 `shared_ptr`，防止多线程下的 TOCTOU 竞态。

---

## 二、核心原理分步讲透

### 2.1 `unique_ptr` 的零开销秘诀与工厂升级（Item 18）

默认情况下，`std::unique_ptr<T>` 内部只存一个裸指针 `T*`，因此 `sizeof` 严格等于 `sizeof(T*)`（64 位平台为 8 字节），解引用也和裸指针一样快。

当资源不能用普通 `delete` 释放（例如需要 `fclose` 关闭文件或写日志）时，我们需要自定义删除器，而**删除器类型是 `unique_ptr<T, D>` 模板参数的一部分**。

- **无捕获 Lambda（推荐）**：空类没有任何数据成员，标准库利用 EBO（空基类优化）或 `[[no_unique_address]]` 把它压缩成 **0 字节**，`unique_ptr` 依然只有 **8 字节**。
- **函数指针（如 `void(*)(T*)`）**：指针本身占 8 字节，导致 `unique_ptr` 体积立刻翻倍到 **16 字节**。
- **带捕获的 Lambda**：捕获了多少状态变量，对象体积就跟着膨胀多少（通常 16 字节以上）。

为什么推荐工厂函数返回 `std::unique_ptr`？因为 `std::shared_ptr` 提供了接收 `unique_ptr` 右值的构造函数，可以把所有权和删除器一键搬进控制块；反之却无法把共享指针降级为独占。

### 2.2 `shared_ptr` 控制块创建规则与防 Double Free（Item 19）

每个 `std::shared_ptr` 内部包含**两个指针**（共 16 字节）：一个指向托管对象 `T*`，另一个指向堆上的**控制块（Control Block）**。

```mermaid
flowchart TD
    A["创建 std::shared_ptr"] --> B{"通过 make_shared 创建?"}
    B -- "是" --> C["新建 1 个控制块 (与对象单次合并分配)"]
    B -- "否" --> D{"从 unique_ptr 移动转换?"}
    D -- "是" --> E["新建 1 个控制块, unique_ptr 置空 (安全)"]
    D -- "否" --> F{"直接从裸指针 T* 构造?"}
    F -- "是" --> G{"该裸指针是否已被其他 shared_ptr 托管?"}
    G -- "是" --> H["灾难! 生成第 2 个控制块 -> 必然 Double Free!"]
    G -- "否" --> I["新建 1 个控制块 (仅限传入 new T 匿名表达式)"]
    F -- "否 (从已有 shared_ptr / weak_ptr 拷贝)" --> J["复用同一控制块, 强引用计数原子 +1 (安全)"]
```

控制块一旦多建，两个控制块的强引用计数都会独立归零，触发两次 `delete`，程序在运行期必定发生 Double Free 崩溃。

如果类的成员函数需要把 `this` 作为 `shared_ptr` 注册给外部容器，绝不能写 `std::shared_ptr<T>(this)`（那会新建第二控制块），而必须继承 `std::enable_shared_from_this<T>`：

1. 基类内部隐藏着一个 `mutable std::weak_ptr<T> _M_weak_this` 成员。
2. 当外部首次用 `shared_ptr<T>` 托管该对象时，构造函数会自动把新建的控制块悄悄绑定到 `_M_weak_this` 上。
3. 此后在成员函数里调用 `shared_from_this()`，本质就是调用 `_M_weak_this.lock()`，安全复用同一个控制块。
4. **构造期禁区**：在构造函数执行期间，外部 `shared_ptr` 还没拿到对象地址，`_M_weak_this` 尚未绑定，此时调用 `shared_from_this()` 在 C++17 起会直接抛出 `std::bad_weak_ptr`。工程上常用私有 `Passkey` 标签 + 静态 `create()` 工厂强制对象只能通过 `make_shared` 创建。

### 2.3 `weak_ptr` 内存拓扑、原子 `lock()` 与两段式回收（Item 20）

当节点 `A` 持有指向 `B` 的 `shared_ptr`，而 `B` 又持有指回 `A` 的 `shared_ptr` 时，离开作用域后两者的强引用计数都停在 `1`，互锁等待对方释放，造成永久内存泄漏。

把其中一个方向（如父指针或 `prev` 指针）改为 `std::weak_ptr` 即可破局：它只观察不拥有，不增加强引用计数。

```mermaid
flowchart TD
    subgraph S1["栈上: std::shared_ptr"]
        SP_OBJ["obj_ptr (T*)"]
        SP_CB["cb_ptr (ControlBlock*)"]
    end
    subgraph S2["栈上: std::weak_ptr"]
        WP_OBJ["obj_ptr (T*)"]
        WP_CB["cb_ptr (ControlBlock*)"]
    end
    subgraph H1["堆上: Control Block"]
        SC["strong_ref (atomic): 强归0则析构对象"]
        WC["weak_ref (atomic): 强与弱全归0才释放控制块"]
        DEL["类型擦除的 Deleter 与 Allocator"]
    end
    subgraph H2["堆上: Managed Object T"]
        OBJ["实际业务对象 T"]
    end

    SP_OBJ --> OBJ
    SP_CB --> H1
    WP_OBJ -. "不可直接解引用, 需 lock()" .-> OBJ
    WP_CB --> H1
```

`weak_ptr` 不能直接解引用，因为对象可能已被其他线程销毁。千万不要写成“先 `if (!wp.expired())` 再 `shared_ptr<T> sp(wp);`”——在两步之间对象随时可能被别的线程释放（TOCTOU 竞态）。

正确做法永远是调用原子的 `if (auto sp = wp.lock())`：它在一个原子操作内检查 `strong_ref > 0` 并将其加 1；若对象已死，则直接返回空 `shared_ptr`。

同时要注意控制块的**两段式回收**：当最后一个 `shared_ptr` 析构（`strong_ref == 0`）时，对象 `~T()` 立刻执行；但只要还有 `weak_ptr` 活着（`weak_ref > 0`），控制块内存就必须保留，直到最后一个 `weak_ptr` 也析构。

### 2.4 三大智能指针核心属性对照表

| 维度 | `std::unique_ptr` | `std::shared_ptr` | `std::weak_ptr` |
| :--- | :--- | :--- | :--- |
| **所有权语义** | 独占（只移不拷） | 共享（原子强引用计数） | 非拥有观察（原子弱引用计数） |
| **典型体积（64位）** | 8B（默认或无捕获 Lambda）；16B（函数指针） | 16B（对象指针 + 控制块指针） | 16B（对象指针 + 控制块指针） |
| **删除器位置** | **类型的一部分**（模板参数，EBO 零开销） | 存入堆上控制块（**类型擦除**，不改类型） | 随控制块共享 |
| **支持数组 `T[]`** | 原生支持（业务仍推荐 `std::vector`） | C++17 起支持 `shared_ptr<T[]>` | 跟随 `shared_ptr` |
| **判空与访问** | `if (p)` 直接解引用 | `if (p)` 直接解引用 | **必须用 `auto sp = wp.lock()`** |

> [!note]- 🔎 进阶拓展：控制块隐含 `weak_ref = 1` 技巧与线程安全边界
> - **隐含弱引用计数**：主流标准库（libstdc++ / libc++）常将控制块的 `weak_ref` 初始化为 `1`，代表“所有强引用整体对控制块的占用”。当 `strong_ref` 归 0 析构完对象后，才会顺手把这 `1` 个隐含弱引用减掉；若此时 `weak_ref` 也归 0，说明没有任何 `weak_ptr` 存活，立即释放控制块内存。
> - **`shared_ptr` 线程安全边界**：控制块的引用计数增减是原子的，多线程拷贝或析构指向同一对象的不同 `shared_ptr` 副本是安全的；但**托管对象本身的读写**以及**多线程同时修改同一个 `shared_ptr` 变量（如 `reset()`）**都不安全，需要额外加锁或使用 C++20 `std::atomic<std::shared_ptr<T>>`。

---

## 三、动手实践：分步拆解与可运行实验

下面我们把三个条款拆成 **3 个独立小实验**，每跑通一个概念再进入下一个。

### 步骤 1：创建本课实验工作目录

- **这一步干什么**：在用户主目录下新建 `cs-lab/emc-08` 文件夹并进入，用于存放本课的三个独立实验源码。

```bash
mkdir -p ~/cs-lab/emc-08 && cd ~/cs-lab/emc-08
```

- **参数与符号逐个解释**：
  - `mkdir`：创建目录的 Linux/macOS 命令（Windows Git Bash 同样可用）。
  - `-p`：递归创建父目录（即使 `~/cs-lab` 不存在也会自动一并创建，且目录已存在时不报错）。
  - `~`：当前用户的家目录（如 `/home/alice`）。
  - `&&`：逻辑与连接符，只有前一条命令成功（返回退出码 0），才执行下一条命令。
  - `cd`：切换当前工作目录到刚建好的 `~/cs-lab/emc-08`。
- **预期结果**：终端提示符路径切换为 `~/cs-lab/emc-08`，无任何错误输出。

---

### 实验 1（Item 18）：验证 `unique_ptr` 删除器体积差异与无缝升级 `shared_ptr`

将以下 30 行代码保存为 `exp1_unique.cpp`：

```cpp
// exp1_unique.cpp
#include <iostream>
#include <memory>

struct Investment {
    virtual ~Investment() = default;
    virtual const char* kind() const = 0;
};
struct Stock : Investment {
    const char* kind() const override { return "Stock"; }
};

auto makeInvestment() {
    auto customDel = [](Investment* p) {
        std::cout << "[Item 18] custom deleting " << p->kind() << '\n';
        delete p;
    };
    return std::unique_ptr<Investment, decltype(customDel)>(new Stock(), customDel);
}

int main() {
    int tag = 99;
    auto delStateless = [](int* p) { delete p; };
    auto delStateful  = [tag](int* p) { (void)tag; delete p; };

    std::cout << "raw=" << sizeof(int*)
              << ", stateless=" << sizeof(std::unique_ptr<int, decltype(delStateless)>)
              << ", stateful="  << sizeof(std::unique_ptr<int, decltype(delStateful)>)
              << ", fn_ptr="    << sizeof(std::unique_ptr<int, void(*)(int*)>) << '\n';

    std::shared_ptr<Investment> sp = makeInvestment(); // 独占指针一键升级为共享指针
    std::cout << "upgraded kind=" << sp->kind() << ", use_count=" << sp.use_count() << '\n';
    return 0;
}
```

- **这一步干什么**：使用 C++20 标准编译 `exp1_unique.cpp` 并立即执行，观察不同删除器对 `unique_ptr` 体积的影响及删除器转移进控制块的效果。

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp1_unique.cpp -o exp1 && ./exp1
```

- **参数与符号逐个解释**：
  - `g++`：GNU C++ 编译器。
  - `-std=c++20`：启用 C++20 语言标准。
  - `-Wall -Wextra`：开启常规与额外编译警告，帮你提前揪出未使用的变量或隐式转换隐患。
  - `-O2`：开启二级优化（贴近真实生产环境，但不影响逻辑观察）。
  - `-o exp1`：指定输出可执行文件名为 `exp1`。
  - `&& ./exp1`：编译成功后立刻运行当前目录（`./`）下的 `exp1`。
- **预期输出与关键字段解读**：

```text
raw=8, stateless=8, stateful=16, fn_ptr=16
upgraded kind=Stock, use_count=1
[Item 18] custom deleting Stock
```

- `stateless=8`：无捕获 Lambda 借助 EBO 不占任何额外字节，和裸指针 `raw=8` 一样大。
- `stateful=16` 与 `fn_ptr=16`：捕获 `int tag`（对齐到 8B）或存函数指针（8B），均使指针膨胀为 16 字节。
- 最后一行输出 `[Item 18] custom deleting Stock`：证明 `makeInvestment()` 返回的 `unique_ptr` 删除器已被无缝搬进 `shared_ptr` 的控制块，并在 `sp` 析构时正确执行。

---

### 实验 2（Item 19）：用 `enable_shared_from_this` + `Passkey` 杜绝双控制块

将以下 29 行代码保存为 `exp2_shared_this.cpp`：

```cpp
// exp2_shared_this.cpp
#include <iostream>
#include <memory>
#include <unordered_map>

class Session : public std::enable_shared_from_this<Session> {
    struct Passkey {}; // 私有类型标签：外部无法构造，封死栈对象或裸 new 的误用
    int id_;
public:
    Session(Passkey, int id) : id_(id) {}

    static std::shared_ptr<Session> create(int id) {
        return std::make_shared<Session>(Passkey{}, id); // 类内部可见 Passkey
    }

    void registerSelf(std::unordered_map<int, std::shared_ptr<Session>>& reg) {
        reg[id_] = shared_from_this(); // 安全复用控制块（绝不可写 shared_ptr<Session>(this)）
    }
};

int main() {
    std::unordered_map<int, std::shared_ptr<Session>> registry;
    auto s = Session::create(7);
    s->registerSelf(registry);
    std::cout << "Session use_count = " << s.use_count() << '\n';
    return 0;
}
```

- **这一步干什么**：编译并运行 `exp2_shared_this.cpp`，验证类内获取 `shared_ptr` 复用同一控制块且安全退出。

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp2_shared_this.cpp -o exp2 && ./exp2
```

- **参数与符号逐个解释**：与实验 1 相同，`-o exp2` 生成名为 `exp2` 的独立可执行程序并运行。
- **预期输出与关键字段解读**：

```text
Session use_count = 2
```

- `use_count = 2`：说明 `main` 中的 `s` 和 `registry[7]` **共享同一个控制块**（强引用计数安全变为 2），程序退出时正常析构一次。
- **逐行原理解析**：`Session::create(7)` 调用 `make_shared` 时，控制块会自动绑定到基类隐藏的 `_M_weak_this`；随后 `registerSelf` 里的 `shared_from_this()` 通过 `_M_weak_this.lock()` 拿到新句柄。
- **改一行看现象**：若把 `shared_from_this()` 改成 `std::shared_ptr<Session>(this)`，虽然 `main` 里不会立刻报错，但退出时两个控制块各做一次 `delete`，当场触发 Double Free 崩溃（`SIGABRT`）。

---

### 实验 3（Item 20）：用 `weak_ptr` 打破循环引用与原子 `lock()`

将以下 27 行代码保存为 `exp3_weak_cycle.cpp`：

```cpp
// exp3_weak_cycle.cpp
#include <iostream>
#include <memory>

struct Node {
    const char* name;
    std::shared_ptr<Node> next;
    std::weak_ptr<Node> prev; // 若改成 shared_ptr，A 与 B 将形成死锁环永不析构
    explicit Node(const char* n) : name(n) {}
    ~Node() { std::cout << "~Node(" << name << ")\n"; }
};

int main() {
    std::weak_ptr<Node> observer;
    {
        auto a = std::make_shared<Node>("A");
        auto b = std::make_shared<Node>("B");
        a->next = b; // B 强计数 = 2
        b->prev = a; // A 强计数仍 = 1，不增加强引用
        observer = a;

        if (auto locked = observer.lock()) {
            std::cout << "locked alive: " << locked->name
                      << ", strong_count=" << locked.use_count() << '\n';
        }
    } // 离开作用域：a 强计数归 0 -> ~Node(A) -> a->next 释放 -> B 强计数归 0 -> ~Node(B)
    std::cout << "after scope, observer expired = " << std::boolalpha << observer.expired() << '\n';
    return 0;
}
```

- **这一步干什么**：编译并运行 `exp3_weak_cycle.cpp`，验证 `weak_ptr` 打破双向强引用环及 `lock()` 临时提升强计数。

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp3_weak_cycle.cpp -o exp3 && ./exp3
```

- **参数与符号逐个解释**：`-o exp3` 输出可执行文件 `exp3`，`&& ./exp3` 运行并查看析构顺序输出。
- **预期输出与关键字段解读**：

```text
locked alive: A, strong_count=2
~Node(A)
~Node(B)
after scope, observer expired = true
```

- `strong_count=2`：`observer.lock()` 原子抢到强引用后，同时存在 `a` 和 `locked` 两个强引用，确保访问 `locked->name` 期间对象绝不会被其他线程销毁。
- `~Node(A)` 与 `~Node(B)` 依次打印：证明离开内部作用域后两个堆节点全部正常释放，无任何泄漏。
- `observer expired = true`：强引用全部归零后，虽然外层 `observer`（弱引用）还活着，它已能感知对象死亡，此时控制块才会在 `main` 结束 `observer` 析构后最终释放。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：把同一个裸指针变量喂给两个 `shared_ptr`

```cpp
// ❌ 错误写法：raw 被两次用于构造控制块，退出作用域必然 Double Free
auto* raw = new Widget();
std::shared_ptr<Widget> sp1(raw);
std::shared_ptr<Widget> sp2(raw);

// ✅ 正确写法：单次创建，随后拷贝 shared_ptr 共享同一控制块
auto sp1 = std::make_shared<Widget>();
auto sp2 = sp1;
```

- **原因解析**：`shared_ptr` 的裸指针构造函数无法知道该地址是否已被托管，每次都会在堆上分配一个全新的控制块，最终触发两次 `delete raw`。

### 4.2 踩坑 2：先调用 `expired()` 再用构造函数升级 `weak_ptr`

```cpp
// ❌ 错误写法：多线程 TOCTOU 竞态（检查完还没构造，另一线程已析构对象）
if (!wp.expired()) {
    std::shared_ptr<Widget> sp(wp); // 可能当场抛出 std::bad_weak_ptr！
}

// ✅ 正确写法：一步原子检查并提升，失败则返回空指针
if (auto sp = wp.lock()) {
    sp->doWork();
}
```

- **原因解析**：`expired()` 判断与 `shared_ptr(wp)` 构造是两个分离操作，中间存在时间窗口；`wp.lock()` 在底层通过原子 CAS 操作把“判活 + 强计数加 1”合成不可分割的一步。

### 4.3 踩坑 3：在构造函数内调用 `shared_from_this()`

```cpp
// ❌ 错误写法：构造期间控制块尚未创建与绑定，C++17 起直接抛 std::bad_weak_ptr
class Session : public std::enable_shared_from_this<Session> {
public:
    Session() { registerSelf(shared_from_this()); }
};

// ✅ 正确写法：构造函数保持纯粹，通过静态 create() 工厂先完成 shared_ptr 托管再注册
static std::shared_ptr<Session> create() {
    auto sp = std::make_shared<Session>(Passkey{});
    sp->registerSelf(sp->shared_from_this());
    return sp;
}
```

- **原因解析**：外部调用 `std::make_shared<Session>()` 时，必须先执行完 `Session` 构造函数，才能把控制块指针写入基类的 `_M_weak_this`。

---

## 五、自测与面试追问

1. **`std::shared_ptr` 是线程安全的吗？**
2. **为什么带不同删除器的 `std::shared_ptr<T>` 能放进同一个 `vector`，而 `std::unique_ptr<T, D>` 不行？**
3. **最后一个 `std::shared_ptr` 析构、但仍有 `std::weak_ptr` 存活时，对象和控制块分别释放了吗？**

> [!tip]- 💡 点击查看解析
> 1. **分两层看线程安全**：① **控制块的引用计数增减是原子的**，多线程拷贝或析构指向同一对象的不同 `shared_ptr` 副本安全；② **托管对象本身的读写，以及多线程同时修改同一个 `shared_ptr` 变量（如 `reset()`）不安全**，需要加锁或使用 C++20 `std::atomic<std::shared_ptr<T>>`。
> 2. **删除器存储位置差异**：`shared_ptr` 把删除器类型擦除后存进堆上的控制块里，不改变 `shared_ptr<T>` 静态类型；而 `unique_ptr<T, D>` 把删除器直接放进模板参数中，不同删除器对应不同静态类型。
> 3. **两段式回收**：强计数归 0 时立即调用 `~T()` 析构对象（若是独立 `new` 分配，对象堆内存也立刻释放）；但只要弱计数 $> 0$，**控制块必须保留**以便 `weak_ptr` 查询状态。若用 `make_shared` 合并分配，整块大内存要等到最后一个 `weak_ptr` 析构后才真正释放。

---

## 六、本课通关打卡

- [ ] 能画出 `shared_ptr`、`weak_ptr`、控制块（强/弱计数 + 删除器）和托管对象的完整内存拓扑图。
- [ ] 能说出 `enable_shared_from_this` 避免双重释放的底层机制及其构造期禁区。
- [ ] 已本地依次编译运行 `exp1_unique.cpp`、`exp2_shared_this.cpp`、`exp3_weak_cycle.cpp`，亲眼验证删除器体积、控制块复用与 `weak_ptr` 打破循环引用。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[EMC-07_条款15-17_constexpr线程安全const与特殊成员表]]
- **下一课**：[[EMC-09_条款21-22_make系列边界与Pimpl析构位置]]
- **进度打勾**：[[00_学习总控台(MOC)#03. 《Effective Modern C++》全 42 条款精读（16 课进阶选读；本轮未逐条核验）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

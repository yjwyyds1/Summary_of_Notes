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
  - "[[CPP-23_四种显式类型转换与RTTI边界]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - memory-management
  - new-delete
  - placement-new
  - interview-high-freq
---

# CPP-24：new/delete、placement new 与 malloc 区别

> [!abstract] 🧭 本课定位
> 学完本课后，你能讲清 `new` 表达式与 `operator new`、`placement new` 的分层职责，看懂 `new[]`/`delete[]` 的 8 字节 Cookie 偏移机制，并能独立使用 `std::construct_at` 在预留缓冲区上构造与销毁对象。
> - **上一课**：[[CPP-23_四种显式类型转换与RTTI边界]] ｜ **下一课**：[[CPP-25_内存对齐alignas结构体填充与伪共享]]
> - **跨学科联动**：[[LAB-06_Malloc_Lab分离空闲链表堆分配器]] · [[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在 C 语言里，申请堆内存只有一件事：`malloc` 给你一块原始字节，写完直接 `free`。但 C++ 对象不仅占用字节，还有**生命周期**（构造函数初始化内部指针与虚表指针 `vptr`，析构函数释放资源）。

如果只用 `malloc` 申请一块 `sizeof(std::string)` 的内存就直接使用，里面的指针成员全是随机垃圾值，写入瞬间就会触发段错误。反过来，如果把“申请字节”和“构造对象”永久绑死，也会在容器场景下撞墙：

- **场景痛点 1（无效构造浪费）**：`std::vector<Task>::reserve(1000)` 只需先圈出 1000 个槽位的空地，此时 `size() == 0`；如果用 `new Task[1000]`，会强行把 1000 个对象全构造一遍再赋值覆盖，性能白白浪费。
- **场景痛点 2（无默认构造函数直接编不过）**：若 `Task` 只有带参构造 `Task(int id)` 而没有无参默认构造，`new Task[1000]` 连编译都通不过。

因此，C++ 用“买地”和“装修入住”两步拆解内存操作：`operator new` / `malloc` 只管**买地（分配原始字节）**，而 `placement new` / `std::construct_at` 只管**装修（在已对齐的空地上调用构造函数）**。

> [!summary] ⚡ 核心结论
> 1. **`new` = 买地 + 装修**：先调用 `operator new(sizeof(T))` 申请原始字节，再在原地调用 `T::T(args)`；若构造抛异常，运行时自动调用 `operator delete` 归还内存。
> 2. **`delete` = 退房 + 还地**：严格先调用 `p->~T()` 销毁对象状态，再调用 `operator delete(p)` 释放底层字节。
> 3. **`new[]` 的 8 字节 Cookie 秘密**：对非平凡析构类型，`new T[N]` 会在返回指针前方多分配 8 字节保存数量 `N`；误用 `delete p` 会传给 `free()` 一个错位 8 字节的地址导致堆崩溃。
> 4. **四组配对严禁跨界**：`malloc`/`free`、`new`/`delete`、`new[]`/`delete[]`、placement new/`std::destroy_at` 必须严格成对使用。

---

## 二、核心原理分步讲透

### 2.1 `new T(args)` 表达式的三步底层拆解

当你在代码里写下一句 `Task* p = new Task(1, "job");` 时，编译器会将其展开成一段受异常保护的三步序列：

1. **步骤一（申请原始字节）**：调用全局或类重载的 `void* raw = operator new(sizeof(Task))`。它的底层通常转调 `malloc`，若失败则循环触发 `new_handler` 尝试腾空间，仍失败则抛出 `std::bad_alloc`。
2. **步骤二（调用构造函数）**：编译器在拿到 `raw` 地址后，执行类似 `Task::Task(raw, 1, "job")` 的构造调用，把虚表指针 `vptr` 与成员变量全部初始化完毕。
3. **步骤三（异常自动回滚）**：如果构造函数中途抛出异常，用户还没拿到指针 `p`，无法手动 `delete`。此时 C++ 运行时会自动调用配对的 `operator delete(raw)` 释放刚申请的字节，再将原异常继续向外传播，保证**绝不泄漏内存**。

```mermaid
flowchart LR
    A["new T(args)"] --> B["Step 1: operator new(sizeof(T))"]
    B --> C{"分配成功?"}
    C -->|"失败"| D["调用 new_handler 或抛 std::bad_alloc"]
    C -->|"成功 (得 raw 指针)"| E["Step 2: 在 raw 上调用 T::T(args)"]
    E --> F{"构造函数抛异常?"}
    F -->|"是"| G["运行时自动调 operator delete(raw) 归还内存并重抛"]
    F -->|"否"| H["返回 T* 指针"]
```

执行 `delete p;` 则是严格的逆过程：编译器先检查 `if (p != nullptr)`，随后调用 `p->~Task()` 清理对象持有的文件句柄或堆内存，最后再调用 `operator delete(p)` 把裸块还给堆管理器。

### 2.2 `new[]` 的 Array Cookie 与为什么混用 `delete` 会炸

对于 `new std::string[3]`，编译器面临一个难题：`delete[] arr;` 时只拿到了一个首指针 `arr`，**它怎么知道要调用 3 次 `~string()` 而不是 1 次或 10 次**？

在主流 Itanium C++ ABI（Linux / macOS 下 GCC 与 Clang 默认遵循）中，解决方案是在数组头部悄悄塞入一块 **8 字节的 Array Cookie**：

1. **分配阶段**：假设 `sizeof(std::string) == 32`，`new std::string[3]` 不会只向 `operator new[]` 要 `96` 字节，而是多要 8 字节，共申请 `104` 字节（假设起始地址 `0x2000`）。
2. **写入计数与指针偏移**：运行时把元素个数 `3` 写入 `0x2000..0x2007`，逐个构造 3 个 `std::string`，然后把 **`0x2008`（往后偏移 8 字节）** 返回给用户变量 `arr`。
3. **释放阶段**：`delete[] arr` 会把用户指针 `arr` 往回退 8 字节找到 `0x2000`，读出 `N = 3`，先逆序调用 `arr[2] -> arr[1] -> arr[0]` 的析构函数，最后把真正的块首地址 `0x2000` 传给 `operator delete[]`。

```mermaid
flowchart LR
    subgraph Heap["operator new[] 申请的 104B 连续堆块 (起点 0x2000)"]
        C["0x2000..0x2007 (8B): Array Cookie (记录 N = 3)"]
        E0["0x2008..0x2027 (32B): arr[0]"]
        E1["0x2028..0x2047 (32B): arr[1]"]
        E2["0x2048..0x2067 (32B): arr[2]"]
    end

    U["用户指针 arr 指向 0x2008 (+8B 偏移)"] --> E0
    D1["✅ delete[] arr: 回退到 0x2000 读 N=3 -> 逆序析构 -> free(0x2000)"] -.-> C
    D2["❌ 误写 delete arr: 只析构 arr[0] -> free(0x2008) 指针错位崩溃!"] -.-> E0
```

如果你手误写成了 `delete arr;`，灾难会连环发生：首先 `arr[1]` 和 `arr[2]` 的内部缓冲区永远不会被析构而泄漏；更致命的是它会把错位地址 `0x2008` 直接送进 `free()`，堆分配器读不到合法块头元数据，当场触发 `munmap_chunk(): invalid pointer` 或段错误。

> 补充边界：对于 `int`、`double` 等**平凡析构类型**（`std::is_trivially_destructible_v<T> == true`），编译器知道无需调用析构函数，因此**会省掉这 8 字节 Cookie**。即便如此，对 `new int[3]` 使用 `delete` 依然属于标准未定义行为（UB），开启 AddressSanitizer 会直接报错拦截。

### 2.3 `placement new` 与 C++20 `std::construct_at` 的核心用法

想自己控制内存池或像 `std::vector` 一样先预留再按需构造，就需要 **定位构造（placement new）**：

```cpp
alignas(Task) std::byte raw_buf[sizeof(Task)]; // 1. 先准备对齐的生内存（栈、静态区或大块堆切片）
Task* p = new (raw_buf) Task(1, "Compile");    // 2. 传统写法：在 raw_buf 地址原地构造
// C++20 更推荐等价标准库函数（支持 constexpr 且语义更清晰）：
Task* p2 = std::construct_at(reinterpret_cast<Task*>(raw_buf), 1, "Compile");
```

使用 placement new 时必须死守三条约束：

- **对齐必须达标**：目标缓冲区绝不能只写 `char buf[sizeof(Task)]`，因为 `char` 的对齐要求只有 1 字节，而 `Task` 内部指针要求 8 字节对齐。必须加上 `alignas(Task)` 修饰，且优先用 `std::byte` 表达未类型化生内存。
- **销毁只能显式析构**：当槽位对象用完时，**绝对禁止写 `delete p;`**（内存不是 `operator new` 单独向堆申请的），必须调用 `std::destroy_at(p)`（C++17 起提供，等价于 `p->~Task()`）只做“退房”不还地。
- **按构造逆序清理**：如果在一块数组缓冲区里通过游标 `count_` 构造了前 2 个槽位（容量为 4），容器析构时**只能析构这 2 个已激活槽位**，对未初始化的第 2、3 号空槽位调用析构函数会直接引发未定义崩溃。

### 2.4 三大内存操作方式全景对比

| 对比维度 | `new` / `delete` | `malloc` / `free` | `placement new` / `std::destroy_at` |
| :--- | :--- | :--- | :--- |
| **所属层级** | C++ 语言运算符（可重载 `operator new`） | C 标准库函数（不可重载） | 特殊 `new` 语法 / C++20 标准库工具 |
| **构造与析构** | **自动调用**构造函数与析构函数 | **完全不调用**，仅处理裸字节 | **仅调用**构造/析构，不向 OS 申请/释放内存 |
| **大小与类型** | 编译期自动计算 `sizeof(T)`，返回 `T*` | 需手动计算字节数，返回 `void*` 需强转 | 需调用方保证缓冲区大小与 `alignof(T)` 对齐 |
| **失败处理** | 默认抛 `std::bad_alloc`（`nothrow` 版除外） | 返回 `NULL` / `nullptr` | 本身不分配内存；异常取决于 `T` 的构造函数 |
| **工程首选场景** | 底层封装（业务层优先用智能指针） | 对接纯 C API、实现底层分配器（如 `LAB-06`） | STL 容器底层、`std::optional`、内存池、共享内存 |

> [!note]- 🔎 进阶拓展：nothrow 误区、Sized Deallocation 与 std::launder
> - **`new (std::nothrow) T` 并非绝对不抛异常**：它仅保证 `operator new` 分配内存失败时返回 `nullptr` 而不抛 `std::bad_alloc`；若后续 `T` 的构造函数自身抛出异常，依然会正常向外传播。
> - **C++14 Sized Deallocation**：编译器在对象类型大小已知时优先调用 `operator delete(void* ptr, std::size_t bytes)`，帮助 `jemalloc`/`tcmalloc` 省去查询内存块尺寸的元数据查找开销。
> - **C++17 过对齐分配**：对于 `alignas(64) struct Node {};`，C++17 起 `new Node` 会自动分派到 `operator new(sizeof(Node), std::align_val_t{64})`，确保堆地址严格按 64 字节对齐。
> - **`std::launder`（C++17）**：若你在同一块内存地址销毁旧对象（含 `const` 成员或虚表 `vptr`）后又用 placement new 构造了新对象，直接复用旧类型指针可能让编译器依据“不可变字段缓存”做错误优化。套一层 `std::launder(ptr)` 可在运行时零指令开销的前提下刷新编译器指针溯源。
> - **类内重载 `operator new` 守卫**：类内自定义 `static void* operator new(std::size_t bytes)` 时，必须先判断 `if (bytes != sizeof(Self)) return ::operator new(bytes);`，防止未来派生类体积变大时从固定池分配导致越界。

---

## 三、动手实践：分步拆解与可运行实验

为避免把多个概念糊成一大段代码，下面拆成 **3 个独立微实验**，每个实验代码仅 20 行左右，聚焦验证一个核心机理，并逐条拆解编译与诊断命令。

### 步骤 1：创建实验目录并进入

**这一步干什么**：在用户主目录下新建独立的练习目录并切换进去，避免实验产生的二进制文件污染笔记仓库。

```bash
mkdir -p ~/cs-lab/cpp-24 && cd ~/cs-lab/cpp-24
```

- `mkdir -p`：创建目录；`-p`（parents）表示如果上层 `~/cs-lab` 还不存在则自动递归创建，且目标目录已存在时不报错。
- `&&`：逻辑与连接符，只有前一条创建目录命令成功（退出码为 `0`），才执行后面的 `cd` 切换工作目录。
- **预期输出**：无报错输出，终端提示符路径切换为 `~/cs-lab/cpp-24`。

---

### 实验 1：验证 `new` 构造抛异常时自动回滚 `operator delete`

在 `~/cs-lab/cpp-24` 下创建 `exp1_new_rollback.cpp`，只包含 23 行代码，专门观测构造中途失败时内存是否会自动归还：

```cpp
#include <cstdlib>
#include <iostream>
#include <new>
#include <stdexcept>

struct Boom {
    static void* operator new(std::size_t sz) {
        void* p = std::malloc(sz);
        std::cout << "[1] operator new(" << sz << "B) -> " << p << "\n";
        return p ? p : throw std::bad_alloc();
    }
    static void operator delete(void* p) noexcept {
        std::cout << "[3] auto rollback operator delete(" << p << ")\n";
        std::free(p);
    }
    Boom() {
        std::cout << "[2] Boom() throws exception!\n";
        throw std::runtime_error("init failed");
    }
};

int main() {
    try {
        new Boom(); // 指针甚至来不及赋给任何变量
    } catch (const std::exception& e) {
        std::cout << "[4] caught: " << e.what() << "\n";
    }
    return 0;
}
```

#### 步骤 2：编译实验 1 源码

**这一步干什么**：调用 `g++` 把 `exp1_new_rollback.cpp` 编译成名为 `exp1_new_rollback` 的可执行程序。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_new_rollback.cpp -o exp1_new_rollback
```

- `-std=c++20`：启用 C++20 标准语法与标准库支持。
- `-O2`：开启二级编译器优化（贴近真实生产环境的编译行为）。
- `-Wall -Wextra`：打开常用及额外告警，确保代码没有隐式类型转换或未处理分支隐患。
- `-o exp1_new_rollback`：指定输出可执行文件名为 `exp1_new_rollback`（不写时默认叫 `a.out`）。
- **预期输出**：终端无任何警告或错误信息，退出码为 `0`，当前目录下生成 `exp1_new_rollback`。

#### 步骤 3：运行实验 1 并解读输出

**这一步干什么**：执行刚才生成的可执行文件，观察构造函数抛异常前后调用链的真实顺序。

```bash
./exp1_new_rollback
```

- `./`：显式告诉 Shell 从当前目录查找可执行文件（Linux/macOS 默认不会在当前目录搜索命令）。
- **预期输出与关键字段解读**：

```text
[1] operator new(1B) -> 0x55a1b2c03eb0
[2] Boom() throws exception!
[3] auto rollback operator delete(0x55a1b2c03eb0)
[4] caught: init failed
```

注意 `[3]` 打印的地址 `0x55a1b2c03eb0` 与 `[1]` **完全一致**，而且它在 `main` 的 `catch` 块接住异常**之前**就已经被 C++ 运行时自动归还了。

---

### 实验 2：用栈上缓冲区实现无默认构造对象的 `placement new`

在当前目录创建 `exp2_placement.cpp`（26 行），对比 `new Task[2]` 的限制，亲眼看到“内存预留”与“按需构造/逆序析构”如何分离：

```cpp
#include <cstddef>
#include <iostream>
#include <memory>
#include <string>
#include <utility>

struct Task {
    int id;
    std::string label;
    Task(int i, std::string l) : id(i), label(std::move(l)) {
        std::cout << "  [Ctor] id=" << id << " @ " << this << "\n";
    }
    ~Task() noexcept {
        std::cout << "  [Dtor] id=" << id << " @ " << this << "\n";
    }
};

int main() {
    // 1. 栈上预留 2 个槽位生内存（此时构造了 0 个 Task，且无默认构造函数也能过编译）
    alignas(Task) std::byte buf[sizeof(Task) * 2];
    Task* slot0 = reinterpret_cast<Task*>(buf);
    Task* slot1 = reinterpret_cast<Task*>(buf + sizeof(Task));

    std::cout << "sizeof(Task) = " << sizeof(Task) << " bytes\n";
    std::construct_at(slot0, 1, "Compile"); // 2. 原地构造第 0 个槽位
    std::construct_at(slot1, 2, "Link");    // 3. 原地构造第 1 个槽位

    std::destroy_at(slot1); // 4. 按构造逆序显式析构（绝对不能 delete!）
    std::destroy_at(slot0);
    return 0;
}
```

#### 步骤 4：编译实验 2 源码

**这一步干什么**：将 `exp2_placement.cpp` 编译为可执行文件 `exp2_placement`。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_placement.cpp -o exp2_placement
```

- 参数含义与步骤 2 相同；这里 C++20 的 `-std=c++20` 是必需的，因为 `std::construct_at` 在 C++20 才进入 `<memory>` 标准库。
- **预期输出**：零警告零报错完成编译。

#### 步骤 5：运行实验 2 并验证地址偏移

**这一步干什么**：运行程序，核对两个相邻槽位的首地址差值是否精确等于 `sizeof(Task)`，以及析构是否按逆序触发。

```bash
./exp2_placement
```

- **预期输出与关键字段解读**：

```text
sizeof(Task) = 40 bytes
  [Ctor] id=1 @ 0x7ffde4a1b120
  [Ctor] id=2 @ 0x7ffde4a1b148
  [Dtor] id=2 @ 0x7ffde4a1b148
  [Dtor] id=1 @ 0x7ffde4a1b120
```

观察十六进制地址差值：`0x...48 - 0x...20 = 0x28 = 40`，恰好等于 `sizeof(Task)`（随编译器标准库实现，可能为 32 或 40 字节）。你可以试着在 `main` 中加一行 `auto* p = new Task[2];`，编译器会立刻拒绝通过，直观感受解耦的必要性。

---

### 实验 3：用 AddressSanitizer (ASan) 现场抓获 `new[]` 混用 `delete`

千万不要靠运气猜测内存错误是否发生了。创建 `exp3_cookie_ub.cpp`（14 行），故意对普通 `int[3]` 数组错配 `delete`（即使没有 Cookie，它依然是标准 UB），看 ASan 如何精准捕获：

```cpp
#include <iostream>

int main() {
    int* arr = new int[3]{10, 20, 30};
    std::cout << "arr[0] = " << arr[0] << "\n";

    // 故意写错！把 delete[] arr 错写成 delete arr（若换成 std::string[3] 会更惨烈）
    delete arr;
    return 0;
}
```

#### 步骤 6：开启 AddressSanitizer 消毒器编译

**这一步干什么**：加上内存错误检测器（ASan）和调试符号重新编译 `exp3_cookie_ub.cpp`，让所有堆分配/释放错配无所遁形。

```bash
g++ -std=c++20 -g -fsanitize=address exp3_cookie_ub.cpp -o exp3_cookie_ub
```

- `-g`：在可执行文件中保留源码文件名与行号映射表，方便报错时精准指到第几行。
- `-fsanitize=address`：启用 AddressSanitizer 运行时插桩，接管 `new`/`new[]`/`delete`/`delete[]`/`malloc`/`free`，记录每一块堆内存的分配方式与边界。
- **预期输出**：编译成功。若开启 `-Wall`，GCC 在高版本下甚至会在编译期直接给出 `-Wmismatched-new-delete` 警告。

#### 步骤 7：运行并读懂 ASan 诊断报告

**这一步干什么**：运行带 ASan 插桩的二进制文件，观察工具如何在生产崩溃前抓到“配对违规”。

```bash
./exp3_cookie_ub
```

- **预期输出与关键字段解读**：

```text
arr[0] = 10
=================================================================
==12345==ERROR: AddressSanitizer: alloc-dealloc-mismatch (operator new [] vs operator delete) on 0x602000000010
    #0 0x... in operator delete(void*, unsigned long)
    #1 0x... in main exp3_cookie_ub.cpp:8
SUMMARY: AddressSanitizer: alloc-dealloc-mismatch ...
```

- `alloc-dealloc-mismatch (operator new [] vs operator delete)`：一针见血地指出第 8 行把数组分配 `new[]` 错配给了标量释放 `delete`。
- 排查完成后，把第 8 行改为 `delete[] arr;`（或业务层直接用 `std::vector<int> arr{10, 20, 30};`）重新编译运行即可通过。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：对 placement new 构造出的对象调用 `delete`

```diff
 alignas(Task) std::byte buf[sizeof(Task)];
 Task* t = new (buf) Task(1, "Job");
-delete t;               // ❌ 灾难! buf 在栈上并非 operator new 分配，free() 直接崩溃!
+std::destroy_at(t);     // ✅ 正解: 只显式调用析构函数 (等价于 t->~Task();)
```

- **原因**：`buf` 属于栈空间或外层内存池切片，内存归还由外层宿主负责。把栈地址或切片地址交给 `delete`，等价于把假指针送进堆管理器的 `free()` 链表。

### 4.2 踩坑 2：混用 `new[]` 与 `delete`，或忘记对原始缓冲区加 `alignas(T)`

```diff
-char raw[sizeof(Task)];                 // ❌ char 仅保证 1 字节对齐，直接强转构造触发未对齐 UB!
-std::string* arr = new std::string[10];
-delete arr;                             // ❌ 只析构 arr[0]，且传给 free() 的指针错位 8B Cookie!
+alignas(Task) std::byte raw[sizeof(Task)]; // ✅ 严格对齐且语义明确（std::aligned_storage 已在 C++23 废弃）
+std::vector<std::string> arr(10);          // ✅ 业务层首选容器，或严格配对 delete[] arr
```

- **原因**：ARM 等严格对齐架构上访问未对齐指针会直接触发硬件 `SIGBUS` 崩溃；而错配 `delete` 会漏掉 9 个析构函数并直接破坏堆块元数据。

### 4.3 踩坑 3：对持有 `std::string` / `std::vector` 成员的 C++ 数组用 `realloc` 扩容

```diff
 Task* pool = static_cast<Task*>(std::malloc(sizeof(Task) * 4));
 // ... 假设已构造若干 Task ...
-pool = static_cast<Task*>(std::realloc(pool, sizeof(Task) * 8)); // ❌ 灾难!
+// ✅ 请使用 std::vector<Task> 扩容（内部会通过移动构造函数搬迁对象并销毁旧槽位）
```

- **原因**：`std::realloc` 原地扩不开时会按字节执行 `memcpy` 并 `free` 旧块。`std::string` 在短字符串优化（SSO）下常持有指向自身内部缓冲区的指针，按位搬家后内部指针依然指向已释放的旧内存地址，当场形成悬垂指针。

---

## 五、自测与面试追问

1. **对 `nullptr` 执行 `delete nullptr;` 安全吗？需要事先判断 `if (p != nullptr)` 吗？**
2. **为什么面试官常说“永远别手写 `new` 和 `delete`，改用 `make_unique` / `vector`”，学习本课底层原理的意义在哪里？**
3. **如果 `new` 申请内存失败，除了默认抛 `std::bad_alloc`，还有哪些处理方式？`new (std::nothrow) T()` 绝对不抛异常吗？**

> [!tip]- 💡 点击查看解析
> 1. **完全安全，无需额外判空！**
>    - C++ 标准明确规定 `delete nullptr;` 与 `delete[] nullptr;` 是合法的空操作（no-op），多写一层 `if (p)` 反而冗余。
> 2. **为了看懂异常根因与写出高性能底层设施**：
>    - 业务代码确实应当用 `std::vector` 和智能指针彻底告别裸 `new`/`delete`。
>    - 但一旦要写内存池、无锁环形队列、对象池、`std::optional` 级别组件，或者排查 ASan `alloc-dealloc-mismatch` 与 `SIGBUS` 崩溃，底层“分配与构造解耦、Cookie 偏移、对齐约束”就是绕不开的基本功。
> 3. **两种途径，但构造函数仍可能抛异常**：
>    - 可以写 `new (std::nothrow) T(...)` 让**分配阶段**失败时返回 `nullptr`；或者用 `std::set_new_handler` 注册全局回调函数在内存耗尽时主动释放缓存并重试。
>    - 注意：`nothrow` 仅约束 `operator new` 本身不抛异常，若 `T` 的构造函数内部抛出异常，依然会照常向外传播。

---

## 六、本课通关打卡

- [ ] 能脱口说出 `new` 表达式的三步流程（`operator new` $\rightarrow$ 构造函数 $\rightarrow$ 异常自动回滚 `operator delete`）及与 `malloc` 的本质差异。
- [ ] 已在本地分步编译并运行 `exp1_new_rollback.cpp`、`exp2_placement.cpp` 与 `exp3_cookie_ub.cpp`，亲手用 ASan 抓过一次配对错误。
- [ ] 能徒手画出 `new std::string[3]` 的 8 字节 Array Cookie 内存布局，并牢记四组分配/释放严格配对铁律。

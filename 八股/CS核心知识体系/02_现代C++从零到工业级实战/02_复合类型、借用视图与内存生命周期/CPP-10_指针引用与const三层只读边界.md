---
id: CPP-10
title: 指针、引用与 const 三层只读边界
aliases:
  - CPP-10
  - 指针引用与const三层只读边界
  - 顶层const与底层const
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "LearnCpp.com Ch.12.7-12.10 (Pointers, Null Pointers, and Const)"
  - "C++ Primer (5th Ed) Ch.2.3-2.4 Compound Types & const Qualifier"
  - "A Tour of C++ (3rd Ed) Ch.1.7 Pointers, Arrays, and References"
prerequisites:
  - "[[CPP-09_struct打包enum_class与结构化绑定]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - pointers
  - references
  - const-correctness
---

# CPP-10：指针、引用与 const 三层只读边界

> [!abstract] 🧭 本课定位
> 学完本课，你能 1 秒拆解任意 `const` 指针写法，用 `nullptr` 彻底根除空指针重载歧义，并清晰划分引用与裸指针的现代工程边界。
> - **上一课**：[[CPP-09_struct打包enum_class与结构化绑定]] ｜ **下一课**：[[CPP-11_四大存储期与vector扩容引用失效]]
> - **跨学科联动**：[[CPP-06_函数传参值与引用及悬空引用灾难]] · [[CPP-12_string_view零拷贝切片与悬垂铁律]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 指针、引用与 `const` 的直观心智模型

**指针是一块“可擦写门牌号的独立小黑板”（自身占 8 字节内存，可空、可改写别的地址），引用则是“出生即终身绑定的外号”（与原变量同址，永不改绑），而 `const` 是贴在门牌或房间门上的编译期只读封条。**

- **为什么必须分清两层 `const`**：指针本身有两处可能被篡改的地方——**目标房间里的数值（`*p`）** 和 **黑板上写的门牌号（`p`）**。接口本意只想读数据，若 `const` 贴错位置，就会变成“门牌锁死但数据依然被改写”。
- **为什么必须彻底抛弃 `NULL`**：历史宏 `NULL` 在 C++ 中常展开成整型 `0`，当函数同时重载了 `f(int)` 和 `f(int*)` 时，传入 `NULL` 要么引发二义性编译报错，要么悄悄调用成整数版本。
- **引用和指针到底怎么选**：如果目标必须存在且从一而终，直接用引用（`T&` / `const T&`）；只有当“允许传空值 `nullptr`”或“需要中途切换指向目标”时才使用裸指针。

> [!summary] ⚡ 核心结论
> 1. **以 `*` 为界，从右向左读 `const`**：`*` 左边锁死**目标值**（底层 `const`），`*` 右边锁死**指针指向**（顶层 `const`）。
> 2. **认清等价写法**：`const int* p` 与 `int const* p` 完全等价，因为 `const` 默认修饰左侧类型，左侧没东西才向右看。
> 3. **一律使用 `nullptr`**：`nullptr` 拥有独立类型 `std::nullptr_t`，永远精确匹配指针重载，绝不与 `int` 混淆。
> 4. **默认优先用引用**：能用 `const T&` 绝不传 `const T*`；现代 C++ 中裸指针仅代表“可空或可重绑的非拥有借用”。

---

## 二、核心原理分步讲透

### 2.1 三层 `const` 边界判定流程

以声明里的星号 `*` 作为分界线，把内存权限分成“目标房间”与“门牌变量”两层：

```mermaid
flowchart TD
    subgraph SG_Syntax["声明语法拆解: const int * const p = &x (以 * 为界从右向左读)"]
        T1["* 左侧: const int (或 int const)"]
        T2["分界符: *"]
        T3["* 右侧: const"]
        T4["变量与初值: p = &x"]
    end

    T1 --> L1["底层 const: 锁死目标房间数据 (*p 只读)"]
    T2 --> L2["权限分界线: 左侧管 *p, 右侧管 p"]
    T3 --> L3["顶层 const: 锁死门牌指向 (p 不可改指向)"]
    T4 --> L4["顶层 const 变量声明时必须初始化"]
```

```mermaid
flowchart TD
    A["判断指针声明中的 const 位置"] --> B["const 在 * 左侧: const int* p (底层 const)"]
    A --> C["const 在 * 右侧: int* const p (顶层 const)"]
    A --> D["* 左右两侧都有: const int* const p (双层锁死)"]
    B --> B1["*p = 10 编译报错 | p = &y 合法"]
    C --> C1["*p = 10 合法 | p = &y 编译报错"]
    D --> D1["*p = 10 与 p = &y 均编译报错"]
```

### 2.2 裸指针 vs 引用的底层与语义对比

虽然底层汇编层面引用通常也借助地址寄存器实现，但语言层面两者在契约与安全度上有天壤之别：

| 对比维度 | 裸指针 (`T*`) | 引用 (`T&`) | 工程选型建议 |
| :--- | :--- | :--- | :--- |
| 是否必须初始化 | 否（不初始化即随机野指针） | **必须初始化** | 指针声明必须立刻写 `&obj` 或 `nullptr` |
| 是否允许为空 | **允许 (`nullptr`)** | 绝不允许 | 表达“可选存在”时才用指针 |
| 能否中途换目标 | 可以（非 `T* const` 时） | **永不改绑**（`ref = y` 是赋值） | 需切换指向（如链表游标）用指针 |
| 自身内存占用 | 独立占 8 字节（64 位） | 语法别名，`&ref == &obj` | 两者作为函数参数传递开销等价 |
| 所有权语义 | **仅作非拥有借用** | 非拥有别名 | 独占堆所有权一律交由 `std::unique_ptr` |

### 2.3 权限传递铁律、`this` 指针与常见推导陷阱

1. **权限收紧放行，权限放大拦截**：把 `int*` 传给 `const int*` 形参叫**权限收紧**（主动把“可读写门禁”降级为“只读参观证”），编译器完全放行；反之把 `const int*` 赋给 `int*` 叫**权限放大**，直接编译报错。
2. **成员函数末尾 `const` 的真相**：给类方法写 `int size() const`，实质是把隐藏的 `this` 指针从 `T* const` 收紧成 `const T* const`，这样 `const` 常量对象也能安全调用该方法。
3. **`auto` 推导对两层 `const` 的区别对待**：`const int x = 1; auto a = x;` 会自动丢掉顶层 `const`（`a` 是普通 `int`，因为拷贝值互不影响）；但 `const int* p = &x; auto q = p;` 会严格保留底层 `const`（`q` 仍是 `const int*`，否则就能通过 `q` 篡改 `x`）。
4. **为什么 `int**` 不能隐式转成 `const int**`**：假设允许 `int* p = &x; const int** pp = &p;`，紧接着 `*pp = &c;`（`c` 是 `const int`）完全合法，这会悄悄把 `p` 改指向常量 `c`；随后通过原本的 `*p = 0;` 就绕过保护篡改了常量！因此二级指针收紧必须双层加锁：`int**` → `const int* const*`。

> [!note]- 🔎 进阶拓展：编译期零开销、硬件 `SIGSEGV` 与 `mutable`
> - **零运行时开销**：`const` 是纯粹的编译期类型契约，不会多生成哪怕 1 字节的运行时检查指令。但如果对真正声明在 `.rodata` 只读内存段的全局 `const` 变量强行使用 `const_cast` 写入，操作系统页表保护会直接触发硬件段错误 `SIGSEGV`（局部常量则可能因常量折叠导致原变量与指针读出两个不同值）。
> - **逻辑常量性与 `mutable`**：当一个只读 `const` 成员函数内部需要加互斥锁 `std::mutex` 或更新查询命中计数时，可在这些不影响对象逻辑状态的成员前加上 `mutable`，允许它们在 `const` 方法内被合法修改。

---

## 三、动手实践：分步拆解与可运行实验

下面将引用改绑陷阱、三层 `const` 权限和 `nullptr` 重载拆分为 3 个 20 行级的独立实验，逐一编译运行。

### 步骤 1：创建实验目录

```bash
mkdir -p ~/cs-lab/cpp-10
```

- `mkdir`：创建新目录的 Shell 命令。
- `-p`：若上级目录 `~/cs-lab` 不存在则一并创建，且目录已存在时不报错。
- `~/cs-lab/cpp-10`：本次实验专属目录。

### 步骤 2：进入实验目录

```bash
cd ~/cs-lab/cpp-10
```

- `cd`：将终端工作目录切换到 `~/cs-lab/cpp-10`。

---

### 实验 1：验证引用“终身绑定、永不改绑”的本质

本实验验证：执行 `ref = y;` 并不是让引用 `ref` 改绑到 `y`，而是把 `y` 的值拷贝覆盖进它绑定的原变量 `x` 里。

将下方代码保存为 `exp1_ref_vs_ptr.cpp`：

```cpp
// exp1_ref_vs_ptr.cpp — 证明引用初始化后永不改绑，ref = y 本质是给原变量赋值
#include <iostream>  // std::cout, std::boolalpha

int main() {
    int x{100};
    int y{200};

    int& ref{x};  // 必须初始化，此后 ref 一辈子就是 x 的别名
    ref = y;      // 注意：这不是让 ref 改指 y，而是等价于 x = y！

    std::cout << std::boolalpha;
    std::cout << "1) Values: x=" << x << ", y=" << y << '\n';
    std::cout << "2) Same address (&ref == &x): " << (&ref == &x) << '\n';
    std::cout << "3) Same address (&ref == &y): " << (&ref == &y) << '\n';
    return 0;
}
```

**步骤 1.1：编译实验 1**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_ref_vs_ptr.cpp -o exp1_ref_vs_ptr
```

- `-std=c++20`：按 C++20 标准编译。
- `-Wall -Wextra -Wpedantic`：开启全部常用及严格标准检查警告。
- `exp1_ref_vs_ptr.cpp`：输入源文件。
- `-o exp1_ref_vs_ptr`：指定输出可执行文件名称。

**步骤 1.2：运行实验 1**

```bash
./exp1_ref_vs_ptr
```

预期输出：

```text
1) Values: x=200, y=200
2) Same address (&ref == &x): true
3) Same address (&ref == &y): false
```

- **结果怎么看**：`x` 被改成了 `200`，且 `&ref == &x` 依然为 `true`，说明引用的绑定关系从始至终纹丝不动。

---

### 实验 2：三层 `const` 指针权限矩阵与只读借用传参

本实验动手测试底层 `const`（锁值不锁指向）、顶层 `const`（锁指向不锁值）、双层锁死，以及合法的权限收紧传参。

将下方代码保存为 `exp2_const_layers.cpp`：

```cpp
// exp2_const_layers.cpp — 演示三层 const 边界与可空只读借用指针
#include <iostream>  // std::cout

// 裸指针在现代 C++ 的正经用途：允许传 nullptr 的可选只读观察借用
void inspect_readonly(const int* ptr) {
    if (ptr == nullptr) {
        std::cout << "2a) inspect: nullptr safely skipped\n";
        return;
    }
    // *ptr = 999;  // 编译期拦截：底层 const 禁止通过 ptr 修改目标
    std::cout << "2b) inspect value = " << *ptr << '\n';
}

int main() {
    int x{100};
    int y{200};

    const int* p_to_const{&x};  // 底层 const（等价于 int const*）：可换指向，禁改 *p
    p_to_const = &y;            // 合法：改指向 y

    int* const const_p{&x};     // 顶层 const：禁换指向，可改 *p
    *const_p = 300;             // 合法：把 x 从 100 改成 300

    const int* const locked{&y};  // 双层锁死：指向与目标值皆不可改
    std::cout << "1) *p_to_const=" << *p_to_const
              << ", *const_p=" << *const_p
              << ", *locked=" << *locked << '\n';

    inspect_readonly(nullptr);
    inspect_readonly(&x);       // 权限收紧：int* 自动转为 const int*
    return 0;
}
```

**步骤 2.1：编译实验 2**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_const_layers.cpp -o exp2_const_layers
```

**步骤 2.2：运行实验 2**

```bash
./exp2_const_layers
```

预期输出：

```text
1) *p_to_const=200, *const_p=300, *locked=200
2a) inspect: nullptr safely skipped
2b) inspect value = 300
```

- **结果怎么看**：`p_to_const` 成功改指 `y` 读出 `200`，`const_p` 成功把 `x` 改写为 `300`，同时把可变地址 `&x` 传入 `const int*` 形参完成安全收紧。

---

### 实验 3：`0` vs `nullptr` 重载决议对比

本实验验证：`0` 在类型系统里永远是 `int`，只有 `nullptr` 才属于 `std::nullptr_t` 并精确命中指针重载。

将下方代码保存为 `exp3_nullptr.cpp`：

```cpp
// exp3_nullptr.cpp — 验证 0 与 nullptr 在函数重载时的类型区别
#include <iostream>  // std::cout

void overloaded(int n) {
    std::cout << "1) matched overloaded(int)  : " << n << '\n';
}

void overloaded(int* p) {
    std::cout << "2) matched overloaded(int*) : "
              << (p == nullptr ? "nullptr" : "non-null") << '\n';
}

int main() {
    overloaded(0);        // 字面量 0 的类型是 int
    overloaded(nullptr);  // nullptr 的类型是 std::nullptr_t，专配指针
    return 0;
}
```

**步骤 3.1：编译实验 3**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp3_nullptr.cpp -o exp3_nullptr
```

**步骤 3.2：运行实验 3**

```bash
./exp3_nullptr
```

预期输出：

```text
1) matched overloaded(int)  : 0
2) matched overloaded(int*) : nullptr
```

- **结果怎么看**：第 1 次调用被路由到了整数版，只有传入 `nullptr` 才精准命中指针版。

### 实验 4（改一行看现象）

- **对比两层 `const` 编译报错**：在 `exp2_const_layers.cpp` 里分别取消注释 `*p_to_const = 5;` 或写一行 `const_p = &y;`，重新编译即可看到编译器明确区分出 `assignment of read-only location`（目标只读）与 `assignment of read-only variable`（指针变量只读）。
- **复现 `NULL` 重载灾难**：在 `exp3_nullptr.cpp` 的 `main()` 中加一行 `overloaded(NULL);` 再编译，立刻触发 `call of overloaded 'overloaded(NULL)' is ambiguous` 编译期歧义报错。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：一行声明多个指针漏写 `*` 且未初始化

```diff
- int* p1, p2;       // ❌ 陷阱！p2 其实是普通 int，且 p1 是未初始化野指针
+ int* p1{nullptr};  // ✅ 每行只声明一个指针，并立刻初始化为 nullptr 或有效地址
+ int* p2{nullptr};
```

- **原因**：在 C/C++ 声明语法中，`*` 只绑定在紧邻的变量名 `p1` 上，不会自动延续给逗号后面的 `p2`。

### 4.2 踩坑 2：用 `const_cast` 强改原本就是 `const` 的真常量

```diff
- const int k = 10;
- *const_cast<int*>(&k) = 20;    // ❌ 致命未定义行为（UB）：可能段错误或读写分裂！
+ int mutable_val{10};
+ const int* view{&mutable_val}; // ✅ 源头本身非 const，仅对外提供只读视图
+ mutable_val = 20;              // 修改必须走原可变所有者
```

- **原因**：`const_cast` 的唯一合法用途是剥离“指向原本非 `const` 对象的只读视图”（比如适配不写 `const` 的老旧 C 接口），强改真常量属于未定义行为。

### 4.3 踩坑 3：给值传递指针形参乱加顶层 `const` 噪音

```diff
- void read_cfg(const Config* const cfg); // ❌ 多余的顶层 const 噪音
+ void read_cfg(const Config* cfg);       // ✅ 可空时用 const T*，非空首选 const T&
```

- **原因**：按值传入的指针本身就是函数内部的局部副本，调用方根本感知不到函数内部是否修改这个副本指向；只保留底层 `const` 即可干净表达“绝不改写目标数据”的接口契约。

---

## 五、自测与面试追问

1. 请用“从右向左读法”翻译并说明权限：`int const* p1`、`int* const p2`、`const int* const p3`。
2. 下面这段代码能编译通过吗？为什么？
   ```cpp
   int x = 5;
   int& const r = x;
   ```
3. 为什么 `int**` 不能隐式转换为 `const int**`，但可以转换为 `const int* const*`？

> [!tip]- 💡 点击查看解析
> 1. **三层读法拆解**：
>    - `int const* p1`（等价 `const int* p1`）：`p1` 是指针，指向 `const int` → **底层 `const`**（可换指向，禁改目标值）。
>    - `int* const p2`：`p2` 本身是 `const` 指针，指向 `int` → **顶层 `const`**（禁换指向，可改目标值）。
>    - `const int* const p3`：`p3` 本身是 `const` 指针，且指向 `const int` → **双层锁死**。
> 2. **编译直接报错**：引用从诞生起就不可更改绑定对象，语言规定不能对引用本身再加顶层 `const`；若想声明“只读引用”，必须把 `const` 写在 `&` 左边：`const int& r = x;`。
> 3. **防止绕过只读保护篡改真常量**：如果允许 `int* p = &x; const int** pp = &p;`，就能合法执行 `*pp = &c` 把非底层只读的 `p` 悄悄改指向常量 `c`，随后 `*p = 0` 就会非法修改 `c`。加上第二层 `const`（`const int* const*`）后，`*pp` 自身也变成只读不可改，漏洞立刻堵死。

---

## 六、本课通关打卡

- [ ] 能用“从右向左读法” 1 秒拆解 `const int*`、`int* const`、`const int* const`，并能口述 `int**` 为何不能转 `const int**`。
- [ ] 在本地跑通 `exp1_ref_vs_ptr.cpp`、`exp2_const_layers.cpp` 与 `exp3_nullptr.cpp`，并动手复现 `NULL` 重载歧义和两层 `const` 编译报错。
- [ ] 在日常代码中彻底弃用 `NULL`，养成“一行只声明一个指针、声明必初始化、非空只读优先写 `const T&`”的习惯。

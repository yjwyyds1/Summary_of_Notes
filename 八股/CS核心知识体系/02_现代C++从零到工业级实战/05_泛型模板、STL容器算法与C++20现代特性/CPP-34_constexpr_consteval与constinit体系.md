---
id: CPP-34
title: constexpr、consteval 与 constinit 体系
aliases:
  - CPP-34
  - constexpr
  - consteval
  - constinit
  - 编译期求值
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++20 - The Complete Guide Ch.11"
  - "Effective Modern C++ Item 15"
  - "ISO/IEC 14882:2020 (C++20) [dcl.constexpr], [dcl.constinit], [expr.const]"
prerequisites:
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
  - "[[CPP-32_变参模板折叠表达式与if_constexpr]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - cpp20
  - constexpr
  - consteval
  - constinit
  - compile-time
---

# CPP-34：constexpr、consteval 与 constinit 体系

> [!abstract] 🧭 本课定位
> 学完本课，你能精准区分编译期计算与运行期可变性，彻底消灭跨文件全局初始化顺序灾难（SIOF）和 `constexpr` 静默退化。
> - **上一课**：[[CPP-33_C++20_Concepts与requires编译期约束]] ｜ **下一课**：[[CPP-35_STL三大容器内存布局与迭代器失效全表]]
> - **跨学科联动**：[[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]]、[[CPP-40_未定义行为UB三级边界与O2优化真相]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

把程序启动比作开餐厅：**能提前在后厨做好的半成品（编译期），绝不留到客人点单后现炒（运行期）**。在 C++20 之前，只有一个 `constexpr` 挑大梁，实际工程中频频暴露三大痛点：

- **痛点 1：`constexpr` 会悄悄退化到运行期执行**。`constexpr` 函数原本是“双栖”的：传常量就在编译期算，传运行期变量就悄悄在运行期算。如果你想在编译期强制校验格式串或路由哈希，它算不出来时不会报错，而是把错误拖到线上才炸。
- **痛点 2：跨文件全局初始化顺序灾难（SIOF）**。跨 `.cpp` 文件的动态全局变量初始化顺序是未定义的，极易发生“读到未初始化全局变量”的崩溃；而用 `constexpr` 虽能避免顺序问题，却会把变量锁死成只读，运行期改不了。
- **痛点 3：编译期不能用动态容器**。早年要在编译期生成质数表或查找表，不能用 `std::vector`，只能用极其晦涩的递归模板硬写。

C++20 用 `constexpr`、`consteval` 和 `constinit` 三个关键字，把**“何时求值/初始化”**与**“运行期能不能改”**拆成了彻底正交的工程控制开关。

> [!summary] ⚡ 核心结论
> 1. **`constexpr`（双栖计算 / 只读常量）**：修饰变量时隐含 `const` 且必须编译期初始化；修饰函数时既能编译期算也能运行期算。
> 2. **`consteval`（纯编译期立即函数）**：每次调用都**必须在编译期算出结果**，绝不静默退化到运行期，目标文件里也不留函数体符号。
> 3. **`constinit`（静态初始化 + 运行期可改）**：只保证全局或线程局部变量的**初值在编译期算好**，**不隐含 `const`**，运行期可自由读写，专治 SIOF。
> 4. **适用边界（何时不该用）**：编译期沙盒严禁系统调用、文件 I/O、网络通信与未定义行为；编译期动态内存也绝不能跨越边界逃逸到运行期变量上。

---

## 二、核心原理分步讲透

### 2.1 三大关键字选型决策流与四维对比

```mermaid
flowchart TD
    A["需要控制求值或初始化时机"] --> B{"修饰目标是什么?"}
    B -- "函数" --> C{"是否允许接收运行期变量?"}
    C -- "允许 (双栖函数)" --> D["constexpr 函数 (可配合 is_constant_evaluated)"]
    C -- "禁止 (必须编译期)" --> E["consteval 立即函数 (零运行时符号)"]
    B -- "变量" --> F{"运行期是否需要修改?"}
    F -- "只读不可变" --> G["constexpr 变量 (隐含 const, 落入 .rodata)"]
    F -- "运行期需修改" --> H["constinit 变量 (仅静态/线程存储期, 防 SIOF)"]
```

| 关键字 | 适用目标 | 求值/初始化时机 | 变量是否隐含 `const` | 典型工程场景 |
| :--- | :--- | :--- | :--- | :--- |
| `const` | 变量、成员函数 | 编译期或运行期 | 是 | 运行期只读视图、防误改 |
| `constexpr` | 变量、函数、构造函数 | 变量必编译期；函数双栖 | **是**（修饰变量时） | 只读查找表、通用工具函数 |
| `consteval` | 仅函数、构造函数 | **强制纯编译期** | 不适用 | `std::format` 格式串检查、路由哈希 |
| `constinit` | 仅静态/线程存储期变量 | **强制编译期初始化** | **否（运行期可改）** | 全局计数器/配置/TLS 状态，根治 SIOF |

### 2.2 ELF 目标文件段映射：为什么 `constinit` 能消灭 SIOF

理解 `constinit` 的关键在于看清程序加载进内存时，变量到底落在了 ELF 可执行文件的哪个段里：

```mermaid
flowchart LR
    subgraph ELF["ELF 可执行文件段映射"]
        R[".rodata (只读常量段)"] --- R1["constexpr std::array kCrcTable (加载即就绪, 硬件写保护)"]
        D[".data (可写已初始化段)"] --- D1["constinit int g_quota = 55 (加载即就绪, 运行期可改写)"]
        I[".init_array (动态初始化表 - SIOF 祸源)"] --- I1["int g_bad = runtime_fn() (跨 .cpp 顺序随机, constinit 禁止落入此段)"]
    end
```

- **动态初始化（`.init_array`）的祸根**：普通全局变量调用非常量函数初始化时，编译器会生成 `_GLOBAL__sub_I_xxx` 桩函数注册到 `.init_array`，在 `main()` 之前按链接顺序逐个执行，跨文件极易相互踩空。
- **静态初始化（`.data` / `.rodata`）的保障**：加上 `constinit` 后，初值必须在编译期算出并直接写死进 `.data` 段。OS 加载镜像时一步映射到位（`O(1)` 耗时），在任何代码运行前就已就绪，同时又保持可写状态。
- **补充规则**：`constinit` 同样能修饰 `thread_local` 变量，直接消除线程首次访问时的隐式初始化判定分支与锁；在头文件里定义全局 `constinit` 变量时，必须额外加 `inline`（它不像 `constexpr` 那样隐含 `inline`）。

### 2.3 C++20 编译期沙盒与短暂动态分配（Transient Allocation）

C++20 允许在 `constexpr` / `consteval` 函数内部使用 `new`/`delete` 以及 `std::vector`、`std::string`，这背后依赖一条硬性规则——**短暂动态分配红线**：

1. **沙盒内可自由扩容**：函数执行期间，`std::vector` 可以在编译期模拟堆上任意扩容和销毁。
2. **离开边界前必须净分配归零**：当常量求值结束准备把结果带到运行期时，所有在编译期 `new` 出来的内存**必须已经 100% 释放完毕**。通常做法是把算好的 `std::vector` 拷贝进定长 `std::array` 再返回。
3. **编译期 UB 零容忍**：一旦函数里触发除零、数组越界、有符号整数溢出或解引用悬空指针，常量求值器立刻将其判定为非法表达式并拒绝编译，不会留下隐蔽的未定义行为。

### 2.4 `std::is_constant_evaluated()` 双栖分流与致命陷阱

在 `constexpr` 双栖函数里，有时你希望编译期走可移植慢路径，运行期走硬件指令（如 `__builtin_bswap32`）或汇编加速路径。此时需要内置探针 `std::is_constant_evaluated()`：

- **正确用法**：必须写在**普通 `if (std::is_constant_evaluated())`** 中。编译期求值时它返回 `true`，运行期调用时返回 `false`，两条路径都能保留。
- **致命误区**：绝不能写成 `if constexpr (std::is_constant_evaluated())`！因为 `if constexpr` 的圆括号本身就是一个强制编译期求值上下文，会导致探针**永远返回 `true`**，进而把整个 `else` 运行期加速分支当成死代码永久裁剪掉（C++23 可直接改用专属语法 `if consteval`）。

> [!note]- 🔎 进阶拓展：从汇编视角看 `consteval` 与 `constinit`
> - 用 `g++ -std=c++20 -O2 -S` 查看汇编时，`constinit int g_val = sq(12);` 会在 `.data` 段直接生成 `.long 144`，找不到任何 `_GLOBAL__sub_I_` 初始化桩函数。
> - `consteval` 函数既不会在汇编中输出函数体代码，也不会在符号表里留下链接符号，所有调用点在前端就已经被折叠成纯粹的立即数（如 `mov esi, 49`）。

---

## 三、动手实践：分步拆解与可运行实验

下面通过 **3 个 20~28 行的独立小实验**，逐一验证 `constinit`、`consteval` 与编译期 `std::vector` / 双栖分流的行为边界。

### 环境准备：创建实验目录

**步骤 1：创建本课工作目录**

```bash
mkdir -p ~/cs-lab/cpp-34
```

- `mkdir`：创建目录。
- `-p`：父目录不存在时自动递归创建，目录已存在时不报错。

**步骤 2：进入工作目录**

```bash
cd ~/cs-lab/cpp-34
```

- `cd`：切换当前目录到 `~/cs-lab/cpp-34`。

---

### 实验 1：`constinit` 的静态初始化与运行期可变性

本实验验证 `constinit` 修饰全局变量与 `thread_local` 变量时，既要求编译期算好初值，又允许运行期修改。

**步骤 1：编写 `exp1_constinit.cpp`**

```cpp
#include <iostream>

constexpr int calc_initial(int base) {
    return base * 10 + 5;
}

// 编译期直接算好为 55 写入 ELF .data 段（无 SIOF），且运行期可修改
constinit int g_quota = calc_initial(5);

// 同样支持 thread_local，消除线程首次访问时的隐式初始化检查分支
constinit thread_local int tls_req_counter = 100;

int main() {
    std::cout << "g_quota (boot initial) = " << g_quota << "\n";
    g_quota += 100; // 若误用 constexpr，此行会直接编译报错
    tls_req_counter += 5;
    std::cout << "g_quota (modified)     = " << g_quota
              << ", tls_req_counter = " << tls_req_counter << "\n";
    return 0;
}
```

**步骤 2：编译实验 1**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_constinit.cpp -o exp1_constinit
```

- `-std=c++20`：`constinit` 和 `consteval` 均为 C++20 新增关键字。
- `-O2`：开启二级编译优化。
- `-Wall -Wextra`：启用标准及额外编译器警告。
- `-o exp1_constinit`：指定输出的可执行文件名为 `exp1_constinit`。

**步骤 3：运行实验 1 并解读输出**

```bash
./exp1_constinit
```

**预期输出与关键字段解读**：

```text
g_quota (boot initial) = 55
g_quota (modified)     = 155, tls_req_counter = 105
```

- `55`：程序刚启动进入 `main()` 时，`g_quota` 已在编译期写死为 `55`。
- `155` 与 `105`：证明 `constinit` 不会隐含 `const`，全局变量和线程局部变量均可在运行期安全修改。

---

### 实验 2：`consteval` 编译期路由哈希与零运行时符号

本实验演示 `consteval` 如何强制字面量路由在编译期算出 FNV-1a 哈希充当 `switch` 标签，并拒绝运行期变量误传入。

**步骤 1：编写 `exp2_consteval.cpp`**

```cpp
#include <cstdint>
#include <iostream>
#include <string>

// consteval：强制每次调用在编译期折叠为 uint32_t 立即数
consteval std::uint32_t fnv1a_32(const char* s) {
    std::uint32_t h = 2166136261u;
    while (*s) {
        h ^= static_cast<unsigned char>(*s++);
        h *= 16777619u;
    }
    return h;
}

// 运行期版本：供 switch 匹配动态收到的请求字符串
constexpr std::uint32_t runtime_fnv1a_32(const char* s) noexcept {
    std::uint32_t h = 2166136261u;
    while (*s) {
        h ^= static_cast<unsigned char>(*s++);
        h *= 16777619u;
    }
    return h;
}

int main() {
    std::string route = "GET /health";
    switch (runtime_fnv1a_32(route.c_str())) {
        case fnv1a_32("GET /health"):
            std::cout << "Matched [GET /health], hash=" << fnv1a_32("GET /health") << "\n";
            break;
        case fnv1a_32("POST /order"):
            std::cout << "Matched [POST /order]\n";
            break;
        default:
            std::cout << "404 Not Found\n";
            break;
    }
    return 0;
}
```

**步骤 2：编译实验 2**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_consteval.cpp -o exp2_consteval
```

**步骤 3：运行实验 2 并解读输出**

```bash
./exp2_consteval
```

**预期输出与关键字段解读**：

```text
Matched [GET /health], hash=3592023309
```

- `3592023309`：该哈希值在编译阶段就已经替换成整数立即数嵌进指令中，运行期无需任何字符串逐字节比较（`strcmp`）。

> [!tip] 改一行小实验
> 把 `std::cout` 里打印用的 `fnv1a_32("GET /health")` 改成 `fnv1a_32(route.c_str())`，重新编译会立刻报错：`call to consteval function ... is not a constant expression`，验证 `consteval` 对运行期参数的零容忍拦截。

---

### 实验 3：编译期 `std::vector` 算质数表与双栖分流探针

本实验同时演示 C++20 编译期短暂动态分配（用 `std::vector` 算前 5 个质数并转存进 `std::array`）以及 `std::is_constant_evaluated()` 的两路分流。

**步骤 1：编写 `exp3_sandbox.cpp`**

```cpp
#include <array>
#include <cstddef>
#include <iostream>
#include <type_traits>
#include <vector>

template <std::size_t Count>
consteval std::array<int, Count> make_first_primes() {
    std::vector<int> primes; // 在编译期沙盒内动态扩容，离开函数前自动析构释放
    for (int cand = 2; primes.size() < Count; ++cand) {
        bool ok = true;
        for (int p : primes) {
            if (p * p > cand) break;
            if (cand % p == 0) { ok = false; break; }
        }
        if (ok) primes.push_back(cand);
    }
    std::array<int, Count> out{};
    for (std::size_t i = 0; i < Count; ++i) out[i] = primes[i];
    return out;
}

constexpr int dual_path(int x) noexcept {
    // 必须写普通 if！编译期求值走 +1 路，运行期调用走 +2 路
    if (std::is_constant_evaluated()) return x * 10 + 1;
    return x * 10 + 2;
}

int main() {
    constexpr auto kPrimes = make_first_primes<5>();
    for (int p : kPrimes) std::cout << p << " ";
    std::cout << "\n";

    constexpr int ct_res = dual_path(5);
    int runtime_x = 5;
    int rt_res = dual_path(runtime_x);
    std::cout << "compile-time=" << ct_res << ", runtime=" << rt_res << "\n";
    return 0;
}
```

**步骤 2：编译实验 3**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_sandbox.cpp -o exp3_sandbox
```

**步骤 3：运行实验 3 并解读输出**

```bash
./exp3_sandbox
```

**预期输出与关键字段解读**：

```text
2 3 5 7 11 
compile-time=51, runtime=52
```

- `2 3 5 7 11`：编译期用 `std::vector` 算完质数并释放内存，仅把结果保存在 `.rodata` 的固定 `std::array` 中。
- `compile-time=51, runtime=52`：同一份 `dual_path` 代码在编译期和运行期自动走了不同分支。

> [!tip] 改一行小实验
> 把 `if (std::is_constant_evaluated())` 改成 `if constexpr (std::is_constant_evaluated())` 后重跑，会发现 `runtime` 也变成了 `51`——因为运行期分支已经被编译器永远裁剪掉了！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：把 `std::is_constant_evaluated()` 写进 `if constexpr`

- **原因**：`if constexpr` 的圆括号是强常量上下文，导致探针恒返回 `true`，`else` 运行期分支直接变死代码被删掉。

```cpp
// ❌ 错误写法：else 分支永远被裁剪，运行期也走不到 __builtin_bswap32
constexpr std::uint32_t fast_bswap32(std::uint32_t x) noexcept {
    if constexpr (std::is_constant_evaluated()) {
        return ((x & 0xff000000u) >> 24) | ((x & 0x00ff0000u) >> 8) |
               ((x & 0x0000ff00u) << 8)  | ((x & 0x000000ffu) << 24);
    }
    return __builtin_bswap32(x);
}

// ✅ 正确写法：用普通 if（或 C++23 的 if consteval）实现双栖分流
constexpr std::uint32_t fast_bswap32(std::uint32_t x) noexcept {
    if (std::is_constant_evaluated()) {
        return ((x & 0xff000000u) >> 24) | ((x & 0x00ff0000u) >> 8) |
               ((x & 0x0000ff00u) << 8)  | ((x & 0x000000ffu) << 24);
    }
    return __builtin_bswap32(x);
}
```

### 4.2 踩坑 2：让编译期动态分配的 `std::vector` 或长 `std::string` 逃逸到运行期

- **原因**：C++20 禁止编译期 `new` 出的堆内存在 `constexpr` 全局/局部变量上存活到运行期（短 `std::string` 侥幸编过只是因为触发了栈上小字符串优化 SSO，未真正调用 `new`）。

```cpp
// ❌ 错误写法：动态堆内存跨边界逃逸到运行期，直接编译报错
constexpr std::vector<int> kIds = {101, 102, 103};
constexpr std::string kTitle = "Very Long Server Banner That Exceeds SSO...";

// ✅ 正确写法：定长静态集合用 std::array，静态字符串用 std::string_view
constexpr std::array<int, 3> kIds = {101, 102, 103};
constexpr std::string_view kTitle = "Very Long Server Banner That Exceeds SSO...";
```

### 4.3 踩坑 3：头文件定义 `constinit` 全局变量时漏写 `inline`

- **原因**：`constexpr` 变量默认隐含内部链接（或 `static` 语义），而 `constinit` **不隐含 `inline`**。把 `constinit int g_x = 1;` 放进头文件被两个 `.cpp` 包含，链接时必报多重定义错误，必须显式写成 `inline constinit int g_x = 1;`。

---

## 五、自测与面试追问

1. **能否同时给一个变量写 `constexpr constinit`？头文件里定义 `constinit int g_x = 1;` 被多个 `.cpp` 包含会怎样？**
2. **为什么说 `consteval` 比 `constexpr` 更适合做 `std::format` 的编译期格式串检查？**
3. **为什么局部栈变量不能加 `constinit`？一个 `extern constinit int g_x;` 能放进 `std::array<int, g_x>` 当模板维度吗？**

> [!tip]- 💡 点击查看解析
> 1. **互斥且不隐含 `inline`**：标准明确禁止 `constexpr` 与 `constinit` 混用（只读与可变语义冲突）。此外 `constinit` 不像 `constexpr` 那样隐含内部链接，头文件定义全局 `constinit` 变量必须显式写成 `inline constinit int g_x = 1;`，否则必报多重定义链接错误。
> 2. **彻底杜绝运行期静默退化**：`constexpr` 函数传入运行期参数时会静默退化到运行期执行，格式串拼写错误上线才会崩溃；`consteval` 强制每次调用在编译期解析 `{}` 占位符与类型匹配，编译阶段当场拦死且不产生任何运行时解析代码。
> 3. **两问皆否**：栈变量每次进函数在栈帧新建，无静态存储期初始化概念，故禁止修饰；`g_x` 也不能当模板实参，因为 `constinit` 只保证“初始化时机在编译期”，不保证变量值运行期不可变。

---

## 六、本课通关打卡

- [ ] 能清晰说出 `constexpr`、`consteval`、`constinit` 的求值时机与 `const` 隐含性差异，并解释 `constinit` 如何借 ELF `.data` 段消灭 SIOF。
- [ ] 已独立编译运行 `exp1_constinit.cpp`、`exp2_consteval.cpp` 与 `exp3_sandbox.cpp`，并完成 `if constexpr (std::is_constant_evaluated())` 的错改验证。
- [ ] 彻底理解 C++20 Transient Allocation 红线：编译期 `new` 必须在编译期 `delete`，持久静态数据转存 `std::array` / `std::string_view`。

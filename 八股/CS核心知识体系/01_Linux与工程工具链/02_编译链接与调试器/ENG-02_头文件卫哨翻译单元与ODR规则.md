---
id: ENG-02
title: 头文件卫哨、翻译单元与ODR规则
aliases:
  - ENG-02
  - 翻译单元与ODR规则
  - 头文件卫哨
module: 01_Linux与工程工具链 / 02_编译链接与调试器
source_books:
  - "C++ Standard [basic.def.odr]"
  - "Effective C++ Item 31: Minimize Compilation Dependencies"
  - "MIT Missing Semester: C++ Build Model"
prerequisites:
  - "[[ENG-01_编译链接四阶段与nm_objdump符号透视|ENG-01]]"
status: todo
estimated_minutes: 40
tags:
  - engineering
  - cpp
  - odr
  - translation-unit
  - header-guard
---

# ENG-02：头文件卫哨、翻译单元与ODR规则

> [!abstract] 🧭 本课定位
> 学完本课你将彻底搞懂“为什么明明加了 `#pragma once` 还会报 `multiple definition`”，掌握翻译单元（TU）隔离模型、`inline` 弱符号 `COMDAT` 去重机制，以及前置声明解耦技巧。
> - **上一课**：[[ENG-01_编译链接四阶段与nm_objdump符号透视|ENG-01]] ｜ **下一课**：[[ENG-03_静态库与动态库制作及链接排错|ENG-03 静态库与动态库制作及链接排错]]
> - **跨学科联动**：[[CPP-01_C++20环境搭建与首程序解剖|C++ 内存分区与对象模型]] · [[ENG-06_Modern_CMake核心Target与属性传播|ENG-06 Modern CMake]]
> - **最低通关**：能把声明、调用和定义分别放对文件（`.hpp` 声明、单个 `.cpp` 定义且自己包含 `.hpp` 校对签名），遇到报错能判断是漏了头文件还是漏了链接输入；符号修饰和模板显式实例化可暂缓。

---

## 一、为什么需要这个设计？（从痛点到直觉）

学习多文件 C++ 工程时，几乎所有人都会撞上这两个“违背直觉”的诡异现象：

1. **卫哨失灵幻觉**：你在 `util.hpp` 第一行老老实实写了 `#pragma once`（或 `#ifndef`），结果只要在 `a.cpp` 和 `b.cpp` 里同时 `#include "util.hpp"`，链接器还是会大喊 `multiple definition of ...`！
2. **数据莫名其妙不同步**：你听说加个 `static` 就能解决重定义，于是在头文件写了 `static int g_count = 0;`。编译确实不报错了，但跑起来发现 `a.cpp` 把 `g_count` 加到了 `5`，`b.cpp` 读出来竟然还是 `0`！

破解这两个谜题，全靠厘清“预处理”和“链接”两道完全独立的防线：

- **头文件卫哨管的是“单个 `.cpp` 内部别贴重”**：`#include` 只是纯文本复制粘贴；一个 `.cpp` 展开所有头文件后称为一个**翻译单元（Translation Unit, TU）**。卫哨的作用域仅限于**单次编译这一个 `.cpp` 的过程中**，避免它通过两条间接路径把同一个 `struct` 贴两次。
- **ODR（单一定义规则）管的是“多个 `.cpp` 拼一起别打架”**：`a.cpp` 和 `b.cpp` 是两次完全独立的编译，前一次定义的卫哨宏在后一次里根本不存在。若头文件里放了普通函数或全局变量，就会在 `a.o` 和 `b.o` 里各生一份强定义，最终在链接期当场撞车。

> [!summary] ⚡ 核心结论
> 1. **翻译单元相互失忆**：每个 `.cpp` 独立完成预处理与编译；`a.cpp` 预处理结束时 `#define` 的宏全部清空，`b.cpp` 从零开始重新展开头文件。
> 2. **卫哨防单 TU，ODR 管跨 TU**：`#ifndef` / `#pragma once` 无法阻止多个 `.cpp` 各自粘贴出一份非 `inline` 函数体或全局变量定义。
> 3. **`inline` 是跨 TU 的 ODR 通行证**：在现代 C++ 中，`inline` 函数与 C++17 `inline` 变量允许多 TU 重复出现，链接器通过 ELF **`COMDAT` 弱符号（`W`/`V`）**去重合并为同一物理实体。
> 4. **前置声明斩断编译依赖**：头文件里只要仅使用指针 `T*` 或引用 `T&`，就写 `class T;` 替代 `#include "T.hpp"`，既能打破循环包含又能大幅缩短编译时间。

---

## 二、核心原理分步讲透

### 2.1 为什么加了 `#pragma once` 依然会报 `multiple definition`？

假设 `util.h` 里既有 `#pragma once`，又直接写了一个普通函数实现 `int bad_fn() { return 1; }`。我们跟踪编译器处理 `a.cpp` 和 `b.cpp` 的全过程：

```mermaid
flowchart TD
    H["util.h (#pragma once + 普通函数 bad_fn 定义)"]
    A["a.cpp (#include util.h)"] -->|"第 1 次独立预处理: 复制 1 份"| TU1["TU 1 -> a.o (导出强符号 T bad_fn)"]
    B["b.cpp (#include util.h)"] -->|"第 2 次独立预处理: 再复制 1 份"| TU2["TU 2 -> b.o (导出强符号 T bad_fn)"]
    H --> A
    H --> B
    TU1 --> LD["链接器 ld"]
    TU2 --> LD
    LD -->|"两个强符号冲突: 违反 ODR"| ERR["Error: multiple definition of bad_fn"]
```

- **第 1 步（编译 `a.cpp`）**：预处理器打开 `util.h`，记下“本轮已读过 `util.h`”，把 `bad_fn` 复制进 `a.cpp`；如果 `a.cpp` 间接又包含了一次 `util.h`，卫哨会拦截这第二次。随后编译产出 `a.o`，里面带有一个强符号 `T _Z6bad_fnv`。
- **第 2 步（编译 `b.cpp`）**：编译器重启一个全新的翻译单元，`#pragma once` 记录表是**空的**！于是 `util.h` 再次被复制进 `b.cpp`，产出 `b.o`，里面同样带有一个强符号 `T _Z6bad_fnv`。
- **第 3 步（链接 `a.o` 和 `b.o`）**：链接器 `ld` 看到两份同名强符号 `T`，分不清该留哪一份，直接抛出 `multiple definition` 终止构建。

> [!tip] `#ifndef` 传统卫哨 vs `#pragma once` 怎么选？
> - `#ifndef MY_PROJECT_UTIL_H` 是 ISO C++ 标准语法，纯靠宏名判断，在分布式编译、NFS 网络挂载或存在软/硬链接导致同一个文件有两条路径时 **100% 稳定**（缺点是宏名必须全工程唯一）。
> - `#pragma once` 写法简洁不会宏名冲突，但在极少见的多路径硬链接挂载场景下可能失效。大型基础库通常用 `#ifndef`，现代业务项目用 `#pragma once` 即可，两者**绝对都管不到跨 `.cpp` 重复定义**。

### 2.2 ODR 规则与 `inline` 的现代 C++ 真相

**ODR（One Definition Rule，单一定义规则）** 包含两条硬性约束：
1. **单 TU 内部**：任何变量、函数、类或模板在一个翻译单元内可以**声明多次**，但最多只能**定义一次**（由头文件卫哨保证）。
2. **跨整个程序**：普通非 `inline` 函数和全局变量在整个程序所有 `.o` 里**只能存在唯一一份定义**；而类定义、模板、`inline` 函数与 C++17 `inline` 变量**允许在多个 TU 中重复定义**——前提是它们在每个 TU 里的定义代码必须一字不差（Token-for-token identical）。

很多人以为 `inline` 是“命令编译器把函数指令原地展开以提升性能”，这在现代编译器里早已过时（`-O2` 下编译器自主决定是否内联）。**`inline` 在现代 C++ 中真正不可替代的语义，是给符号贴上 ELF `COMDAT` 弱符号标签，发放 ODR 豁免权**：

```mermaid
flowchart TD
    subgraph BAD["普通函数/变量放头文件 -> 强符号撞车"]
        BA["a.o: T _Z6bad_fnv (强符号)"] --> BLD["ld 报错: multiple definition"]
        BB["b.o: T _Z6bad_fnv (强符号)"] --> BLD
    end

    subgraph GOOD["inline 函数/变量或模板放头文件 -> COMDAT 弱符号合并"]
        GA["a.o: W/V 弱符号 + COMDAT 组"] --> GLD["ld 保留第 1 份实体, 静默丢弃其余重复段"]
        GB["b.o: W/V 弱符号 + COMDAT 组"] --> GLD
    end
```

### 2.3 头文件放置元素合法性速查表

| 写在 `.h / .hpp` 中的代码 | 多 `.cpp` 包含结果 | 底层符号机制与原因解析 |
| :--- | :---: | :--- |
| 函数声明 `int add(int, int);` | ✅ 完全安全 | 只告诉编译器参数和返回值类型，不生成符号实体 |
| `struct / class` 完整定义 | ✅ 完全安全 | 仅描述内存布局元数据；写在类体内的成员函数**隐式带 `inline`** |
| `inline` 函数 / `inline` 变量 (C++17+) | ✅ 完全安全 | 生成 `W`（弱函数）/ `V`（弱变量）+ `COMDAT` 组，链接期合并为唯一地址 |
| 函数模板 / 类模板 `template<...>` | ✅ 完全安全 | 实例化生成的符号默认带有弱符号 / `COMDAT` 属性，链接期自动去重 |
| `constexpr` / `const` 全局常量 | ✅ 安全（注意副本） | C++ 中全局 `const` 变量默认具有**内部链接（等同于加了 `static`）** |
| 普通函数定义 `int f() { ... }` | ❌ 链接报错 | 每个 `.o` 生成强符号 `T`，触发 `multiple definition` |
| 普通全局变量 `int g = 1;` | ❌ 链接报错 | 每个 `.o` 生成强符号 `D`，触发 `multiple definition` |
| `static int g = 1;` | ⚠️ **状态撕裂陷阱** | 内部链接不冲突，但每个 `.cpp` 私自克隆一份独立内存，各自改各自的！ |

### 2.4 头文件解耦利器：什么时候能用前置声明（Forward Declaration）？

如果在 `session.hpp` 里包含 `server.hpp`，而 `server.hpp` 又包含了 `session.hpp`，就会产生死锁般的**循环包含**——即使加了卫哨，先跳过的一方也会导致另一方报错“找不到类定义”。

判断能不能把 `#include "server.hpp"` 简化成一句 `class Server;`（前置声明），只需问编译器一个问题：**“当前头文件里需要知道 `Server` 占几个字节（`sizeof(Server)`）或调用它的成员吗？”**

- **✅ 可以用前置声明**：只声明 `Server* ptr;` 指针、`Server& ref` 引用，或仅作函数参数/返回值声明（`void bind(const Server& s);`）。因为在 64 位系统上任何指针或引用都是固定 8 字节，编译器不需要看到 `Server` 内部字段。
- **❌ 必须 `#include` 完整头文件**：定义按值成员变量（`Server srv_;`）、继承它（`class MySrv : public Server`）、调用它的方法或使用 `sizeof(Server)`。

> [!note]- 🔎 进阶拓展：最凶险的“静默 ODR 违背”与标准库禁区
> - **比链接报错更可怕的“静默 ODR 违背”**：假设 `user.hpp` 依据 `#ifdef ENABLE_AUDIT` 决定结构体里多加一个 8 字节的 `long audit_id;`。如果 `a.cpp` 在 `#include "user.hpp"` 之前写了 `#define ENABLE_AUDIT`（结构体 16 字节），而 `b.cpp` 没写（结构体 8 字节），**编译器和链接器全程一个警告都不会报**！运行期 `a.cpp` 把 16 字节对象传给 `b.cpp`，直接引发越界踩内存。因此**条件编译宏严禁写在单个 `.cpp` 里，必须由 CMake `target_compile_definitions` 全局统一传递**。
> - **禁止对 `std::` 标准库类型自己手写前置声明**：例如自己写 `namespace std { class string; }` 属于未定义行为（`std::string` 实际是复杂的模板别名 `basic_string<char, ...>`）。需要前置声明标准流时应使用官方提供的 `<iosfwd>`，其余类型老实 `#include` 对应头文件。

---

## 本章用到的命令参数与接口速查

### 1. 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` / `cat <<'EOF' >` / `echo ... >` / `>>` | `coreutils` / Bash | 建目录、串联、切目录、多行写入、覆盖写（`>`）、追加写（`>>`） | 单引号 `'EOF'` 保护文本内容不被 Bash 展开 |
| `g++ -std=c++17 -c` / `-o` | GCC C++ 驱动 | 启用 C++17（支持 `inline` 变量）；`-c` 仅产出 `.o` 目标文件不链接 | `-std=c++17` / `-std=c++20` 按需切换；`-E` 可查看宏展开结果（`.ii`） |
| `g++ -Wall -Wextra -pedantic-errors` | GCC 警告门禁 | 开启常用与额外警告，把非标准扩展直接报为编译错误 | 适合单文件/教学实验严格排雷 |
| `nm -C worker.o` | GNU Binutils `nm` | 列出目标文件符号表并反修饰 C++ 签名（`-C`） | 关键字母：小写 **`d`**=内部私有 `static` 数据、大写 **`V`**=全局弱数据对象（`inline` 变量）、大写 **`W`**=弱函数、大写 **`T`**=强函数 |
| `readelf -g worker.o` | GNU Binutils `readelf` | 查看 ELF 节区组（Section Groups），用于确认 `COMDAT` 去重标记 | 同名 `COMDAT` 组链接时只保留第 1 份，其余静默丢弃 |
| `grep -E "a\|b\|c"` / `head -n 4` | GNU `grep` / `coreutils` | 扩展正则多关键词匹配（`\|` 表示或）；截取前 4 行 | 与管道 `\|` 配合快速筛选工具输出 |
| `2>&1 \|\| true` | Shell 重定向 / 逻辑或 | 把 `ld` 的报错信息合并到 `stdout`，并防止预期失败命令中止脚本 | 演示 `multiple definition` 报错时常用 |

### 2. 头文件与 C++ 语言机制速查表

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `#pragma once` / `#ifndef ... #define ... #endif` | 预处理器指令 | 头文件卫哨：防止**单个翻译单元（单个 `.cpp`）内**重复粘贴同一头文件 | **无法防止跨多个 `.cpp` 的 `multiple definition`**；分布式/硬链接多路径下 `#ifndef` 更稳 |
| `inline` 函数 / `inline` 变量 | C++98 / **C++17+** | 授予跨 TU 的 ODR 豁免权，在 ELF 中生成 `W`/`V` 弱符号 + `COMDAT` 组，全程序合并为唯一地址 | **严禁在头文件写 `static int g = 0;`**（会让每个 `.cpp` 各自克隆独立内存导致状态撕裂） |
| `extern` / `class T;` 前置声明 | C++ 声明语法 | `extern` 声明实体定义在别处；`class T;` 仅声明类型名而不给出成员布局 | 仅存 `T*`/`T&`/声明参数返回值时可用前置声明；按值成员/继承/求 `sizeof(T)` 必须 `#include`；**禁止手写 `std::` 前置声明**（标准流用 `<iosfwd>`） |
| `std::cout` | `<iostream>` (C++98+) | 打印变量地址 `&var` 与值，验证是否指向同一实体 | 对比 `&g_shared` 与 `&g_per_tu` 可直接验证 `inline` vs `static` |
| `std::optional<int>` / `std::nullopt` | `<optional>` (C++17+) | 显式表达“可能没有值”的返回类型（合法 `0` vs 非法空值 `nullopt`） | 取值前必须先判空（`if (opt)` 或 `opt.has_value()`），直接解引用空 `optional` 是未定义行为 |
| `assert(...)` | `<cassert>` (C++98+) | 运行期调试断言 | 若定义 `NDEBUG` 会被移除 |
| `namespace` / `using a::parse;` / `using namespace` | C++ 作用域 | 隔离同名符号避免冲突 | 头文件里**禁止**写 `using namespace`，会污染所有包含该头文件的 `.cpp` |
| `#define TWICE(x)` 宏 | 预处理器 | 纯文本记号替换，**不会只求值一次实参** | 即使加满括号也防不了 `TWICE(++n)` 副作用重复求值；优先改用 `inline` 函数或 `constexpr` |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

下面把实验拆成 **2 个独立小实验**，分别验证“真共享（`inline`）vs 状态撕裂（`static`）”以及“卫哨拦不住跨 TU 撞车”。

### 实验 1：用 `nm -C` 和 `readelf -g` 透视 `inline`（真共享）vs `static`（假共享）

#### 步骤 1：创建本课实验目录并进入

```bash
mkdir -p ~/cs-lab/eng-02 && cd ~/cs-lab/eng-02
```

#### 步骤 2：写入共享头文件 `shared.hpp` 与两个翻译单元 `worker.cpp`、`main.cpp`

先写入头文件 `shared.hpp`（对比 `inline int g_shared` 与 `static int g_per_tu`）：

```bash
cat <<'EOF' > shared.hpp
#ifndef SHARED_HPP
#define SHARED_HPP

inline int g_shared = 100;
static int g_per_tu = 100;
inline int get_magic() { return 42; }

#endif
EOF
```

再写入第一个翻译单元 `worker.cpp`（在内部对两个变量各加 `1` 并打印它们的内存地址）：

```bash
cat <<'EOF' > worker.cpp
#include "shared.hpp"
#include <iostream>

void mutate_in_worker() {
    g_shared += 1;
    g_per_tu += 1;
    std::cout << "[worker] &g_shared=" << &g_shared << " val=" << g_shared
              << " | &g_per_tu=" << &g_per_tu << " val=" << g_per_tu << "\n";
}
EOF
```

最后写入第二个翻译单元 `main.cpp`（先调用 `mutate_in_worker()`，再从 `main` 自己的视角打印地址与值）：

```bash
cat <<'EOF' > main.cpp
#include "shared.hpp"
#include <iostream>

void mutate_in_worker();

int main() {
    mutate_in_worker();
    std::cout << "[main  ] &g_shared=" << &g_shared << " val=" << g_shared
              << " | &g_per_tu=" << &g_per_tu << " val=" << g_per_tu << "\n";
    return get_magic() - 42;
}
EOF
```

#### 步骤 3：独立编译两个翻译单元为目标文件

这一步用 `-std=c++17`（C++17 起才正式支持 `inline` 变量）分别把两个 `.cpp` 编译成 `.o`。

```bash
g++ -std=c++17 -c worker.cpp -o worker.o && g++ -std=c++17 -c main.cpp -o main.o
```

- `-std=c++17`：启用 C++17 标准以支持 `inline int g_shared = 100;` 语法。
- `-c`：只编译汇编成 `.o`，暂不链接，方便我们透视单个 `.o` 里的符号属性。

#### 步骤 4：用 `nm -C` 对比 `g_shared` 与 `g_per_tu` 的符号类型

```bash
nm -C worker.o | grep -E "g_shared|g_per_tu|get_magic"
```

- `grep -E`：用扩展正则表达式一次匹配多个符号名。

**预期输出与字段解读**：

```text
0000000000000000 d g_per_tu
0000000000000000 V g_shared
```

- **`d g_per_tu`（小写 `d`）**：表明它是 `worker.o` 的**内部私有已初始化数据**，外部看不到也不参与合并，`main.o` 里还有另一份独立的 `d g_per_tu`。
- **`V g_shared`（大写 `V`）**：表示全局弱数据对象（Weak Object）——这正是 `inline` 变量赋予它的“可跨文件去重”身份证！
- （小细节：`get_magic()` 在此可能未出现在符号表里，因为编译器看到它只返回常数 `42`，直接在 `main.cpp` 里优化内联掉了；若加 `-O0` 且取它的函数指针，就会看到 `W get_magic()`）。

#### 步骤 5：用 `readelf -g` 透视 ELF `COMDAT` 去重组

这一步直接读取 `worker.o` 的 ELF 节区组（Section Group）元数据，验证底层去重标记。

```bash
readelf -g worker.o | grep -E "group|g_shared" | head -n 4
```

- `readelf -g`：专门打印 ELF 文件中的节区组（Section Groups），`COMDAT` 信息就存在这里。

**预期输出**：

```text
COMDAT group section [    5] `.group' [g_shared] contains 1 sections:
```

- 这行证明编译器为 `g_shared` 专门建了一个名为 `[g_shared]` 的 **`COMDAT` 组**，告诉链接器：“看到多个同名 `COMDAT` 组时，只保留第一份，其余全部安全丢弃！”

#### 步骤 6：链接运行并对比物理内存地址

```bash
g++ worker.o main.o -o app && ./app
```

**预期输出与关键字段对比**：

```text
[worker] &g_shared=0x55a1b2c04010 val=101 | &g_per_tu=0x55a1b2c04014 val=101
[main  ] &g_shared=0x55a1b2c04010 val=101 | &g_per_tu=0x55a1b2c04018 val=100
```

- 看 `&g_shared`：在 `[worker]` 和 `[main]` 里地址**一模一样**（`...4010`），值都是 `101`！
- 看 `&g_per_tu`：地址差了 4 个字节（`...4014` vs `...4018`），`worker` 改成了 `101`，`main` 里依然是 `100`——`static` 在头文件中制造了一次隐蔽的状态撕裂！

---

### 实验 2：亲手证明 `#pragma once` 拦不住跨 TU 的 `multiple definition`

#### 步骤 1：创建带 `#pragma once` 但含普通函数定义的头文件与两个 `.cpp`

```bash
cat <<'EOF' > bad.hpp
#pragma once
int bad_add(int a, int b) { return a + b; }
EOF
echo '#include "bad.hpp"' > tu1.cpp
echo '#include "bad.hpp"' > tu2.cpp
echo 'int main() { return bad_add(1, 2) - 3; }' >> tu2.cpp
```

#### 步骤 2：直接编译链接，观察即使有 `#pragma once` 依然报错

```bash
g++ tu1.cpp tu2.cpp -o bad_app 2>&1 || true
```

**预期输出**：

```text
/usr/bin/ld: /tmp/ccXXXXXX.o: in function `bad_add(int, int)':
tu2.cpp:(.text+0x0): multiple definition of `bad_add(int, int)'; /tmp/ccYYYYYY.o:tu1.cpp:(.text+0x0): first defined here
collect2: error: ld returned 1 exit status
```

- **结论验证**：报错来自 `/usr/bin/ld`（链接期），明确指出 `tu2.o` 里的 `bad_add` 与 `tu1.o` 里的定义冲突。
- **动手修复**：把 `bad.hpp` 里的 `int bad_add` 改成 `inline int bad_add`，再重新运行 `g++ tu1.cpp tu2.cpp -o bad_app && ./bad_app`，立刻编译通过且返回退出码 `0`！

---

## 四、高频踩坑逐个排雷

> [!tip] 单步预测：金额与 `std::optional` 边界（C++17 教学示例）
> 设 `discounted_price(int count, int cents)` 限制 `count` 与 `cents` 均在 `[0, 10000]` 内（本课 32 位 `int` 环境最大乘积 `1e8` 不溢出），满 3 件九折（`total / 10 * 9 + total % 10 * 9 / 10`），非法返回 `std::nullopt`；再设 `delivery_fee(int count)` 在 `1..2` 件收 `20` 分、`3..10000` 件免费（`0` 分）、`0` 或非法返回 `std::nullopt`。
>
> **预测**：买 `0` 件时，原价款函数和新运费函数分别应返回什么？买 `2` 件和 `3` 件（各 `100` 分）的应付合计分别是多少？
>
> > [!question]- 核对两个函数的有效范围
> > 原价款函数允许 `0` 件，返回有值的 `0`；运费要求至少 `1` 件，返回 `std::nullopt`，因此不能直接相加。`2` 件合计 `200 + 20 = 220` 分，`3` 件合计 `270 + 0 = 270` 分。免费运费仍有值，必须先用 `if (price && fee)` 判空再解引用相加。

### 4.1 踩坑 1：在头文件写 `static` 全局变量试图“绕过重定义报错”

```diff
  // config.hpp
  #ifndef CONFIG_HPP
  #define CONFIG_HPP
- static bool g_debug_mode = false; // ❌ 错误：每个 #include 它的 .cpp 私自建一份内存，模块间状态不同步
+ inline bool g_debug_mode = false; // ✅ 正确 (C++17+)：COMDAT 去重，全程序共享唯一物理地址
+ // 若工程受限于 C++11/14：头文件写 extern bool g_debug_mode; 并在唯一 config.cpp 中定义 bool g_debug_mode = false;
  #endif
```

- **原因解析**：`static` 修改的是链接属性（内部链接），它没有消灭多余副本，而是把副本藏进了各自 `.o` 的私有空间里，导致开关被模块 A 打开后模块 B 根本感知不到。

### 4.2 踩坑 2：两个头文件互相 `#include` 导致循环包含报错

```diff
  // session.hpp
  #ifndef SESSION_HPP
  #define SESSION_HPP
- #include "server.hpp"  // ❌ 错误：若 server.hpp 也包含 session.hpp，形成循环包含导致某一方类型未定义
+ class Server;          // ✅ 正确：头文件只存 Server* 指针或引用，用前置声明彻底打破循环依赖

  class Session {
      Server* owner_;
  public:
      explicit Session(Server* s);
      void notify();     // 函数体实现放到 session.cpp 里，在 .cpp 中再 #include "server.hpp"
  };
  #endif
```

- **原因解析**：只要不访问 `Server` 的成员或求 `sizeof(Server)`，前置声明 `class Server;` 足以让所有使用 `Server*`/`Server&` 的头文件顺利通过编译，还能避免改动 `server.hpp` 时连累所有依赖 `session.hpp` 的文件重编。

### 4.3 踩坑 3：在单个 `.cpp` 里 `#define` 条件编译宏后再 `#include` 公共头文件

```diff
  // worker.cpp
- #define ENABLE_METRICS // ❌ 灾难：worker.cpp 看到的 User 结构体大小与没写这行的 main.cpp 不同，引发静默 ODR 越界
  #include "user.hpp"
```

- **原因解析**：`ENABLE_METRICS` 这类改变类内存布局或虚函数表排布的开关，必须在构建脚本（如 CMake 的 `target_compile_definitions` 或 `-DENABLE_METRICS`）全局统一下发，确保所有翻译单元看到的头文件展开结果逐字一致。

---

## 五、自测与面试追问

1. **核心概念**：为什么头文件里明明加了 `#pragma once`，多个 `.cpp` 包含后链接时依然报 `multiple definition`？
2. **现代 C++ 语义**：在 `-O2` 优化已经很聪明的今天，`inline` 关键字在现代 C++ 中真正不可替代的作用是什么？
3. **面试高频**：什么情况下可以用前置声明（Forward Declaration）替代 `#include`？什么情况绝对不行？
---

> [!tip]- 💡 点击查看解析
> 1. `#pragma once` 和 `#ifndef` 都是**预处理器指令**，作用域严格局限在**单个翻译单元（单次编译单个 `.cpp`）内部**，只防同一 `.cpp` 通过不同头文件形成菱形包含时被粘贴两次。
>    - `a.cpp` 和 `b.cpp` 各自独立预处理和编译；如果头文件里放了普通函数或非 `inline` 全局变量，`a.o` 和 `b.o` 就会各自生成一份同名强符号（`T` / `D`），最终在链接阶段撞车报错。
> 2. 在指令优化层面，现代编译器完全根据函数体积和调用频次成本模型自行决定是否展开，基本忽略手写 `inline` 的内联建议。
>    - `inline` 真正核心、不可替代的语义是**授予外部链接实体 ODR 豁免权**：允许函数或变量（C++17 `inline` 变量）的定义出现在多个翻译单元中，并让编译器在 ELF 中标记为 **`COMDAT` 弱符号（`W`/`V`）**，由链接器合并为全程序唯一的实体。
> 3. **核心判断标准**：当前头文件里编译器是否需要知道该类型的**完整大小（`sizeof(T)`）**、继承基类布局或调用其成员。
>    - **可以前置声明**：类成员变量只存指针 `T*`、引用 `T&`、`std::unique_ptr<T>`（Pimpl 手法需将析构函数声明放头文件、定义放 `.cpp`），或仅用于函数参数/返回值声明（注意：禁止对 `std::` 标准库类型自行手写前置声明）。
>    - **必须 `#include`**：定义按值成员变量（`T obj;`）、继承 `T`、调用 `T` 的成员方法/构造函数或求 `sizeof(T)`。

---

## 六、本课通关打卡

- [ ] 我能清晰区分“单 TU 重复包含（头文件卫哨解决）”与“多 TU 重复定义（ODR 与 `inline` `COMDAT` 解决）”。
- [ ] 我已在 `~/cs-lab/eng-02` 分步跑通实验 1 和实验 2，亲眼用 `nm -C`、`readelf -g` 和内存地址对比看透了 `inline`（真共享）与 `static`（状态撕裂）的本质区别。
- [ ] 我掌握了前置声明打破循环包含的适用边界，以及统一通过构建系统传递宏以避免静默 ODR 违背的工程规范。

---

## 巩固自测与动手改写

> [!note] 本节说明
> 以下 6 道检查题与 1 道多文件改写练习用于检验翻译单元、ODR、`-E/-S/-c` 与模板组织规则（C++17 教学示例；Windows MinGW 生成 `.exe`，Linux/WSL 用 `nm -C` 查看符号格式随工具链版本而异）。打分表口径：`0`＝不会，`1`＝需答案，`2`＝主结论正确但漏边界，`3`＝能解释并完成变式。

### Q01 · 新学

> [!question] 检查 1/6
> 只有函数声明没有定义，为什么编译可能成功但链接失败？

> [!tip]- 回答后核对
> 声明足够让调用翻译单元检查签名并生成待解析引用；链接需要找到对应外部定义。遗漏实现目标文件、库或签名不一致都可能导致 `undefined reference`。

- [ ] 能独立回答，并说明适用边界。

### Q02 · 新学

> [!question] 检查 2/6
> 头文件卫哨能防止两个 `.cpp` 造成普通函数重复定义吗？

> [!tip]- 回答后核对
> 不能。卫哨只作用于每个翻译单元的预处理，两个 `.cpp` 各有独立宏状态。普通外部函数通常在头文件声明、在单个 `.cpp` 定义；模板和 `inline` 另有跨单元规则。

- [ ] 能独立回答，并说明适用边界。

### Q03 · 巩固

> [!question] 检查 3/6
> 按上方 `discounted_price` 规则，3 件各 100 分得到多少？零数量和负数量怎样处理？

> [!tip]- 回答后核对
> 3 件原总价 300 分，九折 270 分；零数量合法得到有值的 `0`，负数量不合法返回 `std::nullopt`。不能用返回 `0` 同时表示错误，否则混淆合法零价。

- [ ] 能独立回答，并说明适用边界。

### Q04 · 新学

> [!question] 检查 4/6
> `-E`、`-S`、`-c` 分别在哪停止？

> [!tip]- 回答后核对
> `-E` 在预处理后输出展开文本，`-S` 在生成汇编文本后停止，`-c` 生成目标文件不链接。直接 `g++ main.o price.o` 再执行链接，由驱动补 C++ 标准库；目标文件不是可直接运行程序。

- [ ] 能独立回答，并说明适用边界。

### Q05 · 复习

> [!question] 检查 5/6
> 模板实现藏在 `.cpp` 里，为什么与普通函数不同？

> [!tip]- 回答后核对
> 普通函数调用只需声明，定义可由链接器解析；模板使用处通常需要看到定义以生成具体实例。可用显式实例化另行组织，但不能只声明一个任意 `T` 模板就期望链接器凭空生成所有类型。

- [ ] 能独立回答，并说明适用边界。

### Q06 · 新学

> [!question] 检查 6/6
> 改实现 `.cpp` 与改公共头文件 `.hpp`，重建范围有何区别？

> [!tip]- 回答后核对
> 只改 `price.cpp` 通常重编其目标文件并重链；改公共头文件可能影响所有包含者，需重编相关翻译单元。静态库归档变化也会触发链接，不能仅看 `main.cpp` 有没有修改。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手改写练习

> [!question] 改写任务
> 将下面三份最小多文件工程放到独立临时目录，新增 `delivery_fee(int count)` 声明和单个定义：数量 `1..2` 收 `20` 分，`3..10000` 免费（`0` 分），`0` 或非法数量返回 `std::nullopt`。在 `main` 中调用并验收 `2` 件合计 `220` 分、`3` 件合计 `270` 分；**先分别用 `-c` 编译两个 `.o`，再一起链接**。

```cpp
// price.hpp
#ifndef LESSON_PRICE_HPP
#define LESSON_PRICE_HPP
#include <optional>
std::optional<int> discounted_price(int count, int cents);
#endif
```

```cpp
// price.cpp
#include "price.hpp"
std::optional<int> discounted_price(int count, int cents) {
    if (count < 0 || count > 10000 || cents < 0 || cents > 10000) return std::nullopt;
    const int total = count * cents;
    return count >= 3 ? total / 10 * 9 + total % 10 * 9 / 10 : total;
}
```

```cpp
// main.cpp
#include "price.hpp"
#include <iostream>
int main() {
    const auto result = discounted_price(3, 100);
    if (!result) return 1;
    std::cout << "multi-file price=" << *result << '\n';
    return *result == 270 ? 0 : 1;
}
```

> [!hint]- 卡住时先看提示
> 思路：头文件只放函数声明和 include guard，`price.cpp` 里只放一次定义（并 `#include "price.hpp"` 校对签名）；先分别用 `g++ -std=c++17 -c` 生成目标文件，再把多个 `.o` 链接成一个可执行文件。

> [!tip]- 参考方法与验收
> `price.hpp` 加 `std::optional<int> delivery_fee(int count);`，实现放 `price.cpp` 且先检查范围；`main.cpp` 先检查两个 `optional` 都有效再相加，避免空值解引用。验证 `0`、`-1`、`10001` 均返回空；`2` 件得 `220`、`3` 件得 `270`。漏链 `price.o` 应仅作为可解释的链接失败实验，不要留在最终工程中。

### 轻量自测打分表

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| Q01 |  |  |  |
| Q02 |  |  |  |
| Q03 |  |  |  |
| Q04 |  |  |  |
| Q05 |  |  |  |
| Q06 |  |  |  |
| EX |  |  |  |

<!-- roadmap135:begin -->
## P036

[返回 CPP-06 · 把解析、校验与更新拆成函数](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-06_函数传参值与引用及悬空引用灾难.md>)　与主线对照，完成实验后回原课继续。

### 翻译单元的职责 · Structuring Codebase

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

公共声明放头文件，实现放源文件。用一个只包含该头的空翻译单元编译，若缺类型，补齐直接依赖，避免依赖 include 顺序。

每个源文件独立做类型检查。若实现自行抄写签名，细微差异可能形成另一个重载，直到链接才发现。公共头还能统一默认参数与可见属性。

#### 执行图解

```mermaid
flowchart LR
    N0["声明"]
    N0 --> N1["调用点检查"]
    N1 --> N2["定义提供符号"]
    N2 --> N3["链接完成"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 每个源文件独立做类型检查。
namespace api {
int fee(int);
}
int total(int n) {
    return n + api::fee(n);
}
int api::fee(int n) {
    return n / 10;
}

int main() {
    // 先让调用点只看见声明，再在后面提供签名相同的实现。
    int n = 100;

    // 预期结果　本金与费用之和为 110
    assert(total(n) == 110);
}
```

**预期结果**　本金与费用之和为 110。

#### 面试自测

**为什么声明和实现都应包含同一头？**

> [!answer]- 展开参考回答
> 每个源文件独立做类型检查。结合程序说明时，先让调用点只看见声明，再在后面提供签名相同的实现。

#### 实战练习

把前两行接口拆进头，函数定义单独放一个 cpp。漏链该文件应出现未定义引用。

> [!tip]- 验收思路与错误定位
> 把实现端 fee 的参数改为 long。即使两份源码都能单独编译，调用方仍要求 int 版本。对比目标文件反修饰后的未定义符号和已定义符号，找出第一个不同参数。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。

## P037

[返回 CPP-16 · 让一笔订单只能处于允许的状态](<../../02_现代C++从零到工业级实战/03_RAII、面向对象与多态底层机制/CPP-16_class封装类不变量初始化列表与explicit.md>)　与主线对照，完成实验后回原课继续。

### 前置声明与完整类型 · Forward Declaration

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

声明 class Engine 后可以保存 Engine*，却无法按值嵌入 Engine。把析构放到定义完整的 cpp，可支持 unique_ptr 持有隐藏实现。

指针布局无需知道所指类的大小。按值成员需要在计算外层对象布局时知道其大小，访问成员时也必须能查到定义。双向关系通常至少有一个方向是借用。

#### 执行图解

```mermaid
flowchart LR
    N0["声明Node"]
    N0 --> N1["声明观察者"]
    N1 --> N2["补全Node"]
    N2 --> N3["读取字段"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 指针布局无需知道所指类的大小。
struct Node;
struct Observer {
    Node *p;
    int read() const;
};
struct Node {
    int n;
};
int Observer::read() const {
    return p->n;
}

int main() {
    // Observer 借用 n，调用 read 时实际节点仍在当前作用域。
    Node n{4};
    Observer o{&n};

    // 预期结果　经观察者读到 4
    assert(o.read() == 4);
}
```

**预期结果**　经观察者读到 4。

#### 面试自测

**前置声明为什么能打破循环依赖？**

> [!answer]- 展开参考回答
> 指针布局无需知道所指类的大小。结合程序说明时，Observer 借用 n，调用 read 时实际节点仍在当前作用域。

#### 实战练习

把 Observer 中的指针改成按值成员，观察不完整类型错误，再调整定义顺序。

> [!tip]- 验收思路与错误定位
> 仅声明 Node* 不需要创建节点。将成员替换为 Node 后，编译器必须计算 Observer 的大小及后续成员偏移；这正是需要把完整定义提前的位置。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。

## P038

[返回 CPP-09 · 把方向、价格和数量放在同一条记录里](<../../02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期/CPP-09_struct打包enum_class与结构化绑定.md>)　与主线对照，完成实验后回原课继续。

### 头文件与跨文件状态 · Headers / CPP Files

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

同一头被两个 cpp 包含时会进入两个翻译单元。卫哨只处理单个翻译单元内重复。把普通外部函数定义移到一个 cpp 后再链接。

宏状态随翻译单元隔离。C++17 外部链接 inline 变量在满足单一定义规则时允许多处定义，程序中对应同一个实体。头文件内 static 则会给每个翻译单元独立副本。

#### 执行图解

```mermaid
flowchart LR
    N0["头中inline变量"]
    N0 --> N1["两个使用点"]
    N1 --> N2["共享一个对象"]
    N2 --> N3["值2"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 宏状态随翻译单元隔离。
inline int hits = 0;
void hit() {
    ++hits;
}

int main() {
    // 两处调用更新同一个实体；跨文件实验需另外建立第二个翻译单元。
    hit();

    hit();
    // 预期结果　两个调用共同累计到 2
    assert(hits == 2);
}
```

**预期结果**　两个调用共同累计到 2。

#### 面试自测

**为什么头文件卫哨不能解决跨文件重复定义？**

> [!answer]- 展开参考回答
> 宏状态随翻译单元隔离。结合程序说明时，两处调用更新同一个实体；跨文件实验需另外建立第二个翻译单元。

#### 实战练习

把变量放到头里，让两个 cpp 分别取地址，比较 inline 和 static 的地址是否相同。

> [!tip]- 验收思路与错误定位
> 两个分别编译的函数各自返回 hits 的地址，由 main 比较。头中外部 inline 变量应得到同一地址。换为各自独立的内部链接变量后，取址函数也分别放在各自源文件，避免引入无关的 ODR 问题。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。

## P039

[返回 CPP-06 · 把解析、校验与更新拆成函数](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-06_函数传参值与引用及悬空引用灾难.md>)　与主线对照，完成实验后回原课继续。

### 命名空间查找 · Namespaces

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

将两个 parse 放入不同命名空间，分别限定调用。头文件里的 using namespace 会扩大所有包含者的候选集，改用局部 using 声明。

单个 using 声明把特定名字带入当前作用域。using namespace 让未限定查找考虑整个命名空间，后续新增同名函数可能让其他文件也出现歧义。

#### 执行图解

```mermaid
flowchart LR
    N0["两个命名空间"]
    N0 --> N1["局部引入A"]
    N1 --> N2["限定调用B"]
    N2 --> N3["结果不同"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 单个 using 声明把特定名字带入当前作用域。
namespace a {
int parse() {
    return 1;
}
} // namespace a
namespace b {
int parse() {
    return 2;
}
} // namespace b

int main() {
    // 局部 using 只引入一个名字，另一路始终写明归属。
    using a::parse;

    // 预期结果　未限定与限定调用分别返回 1 和 2
    assert(parse() == 1 && b::parse() == 2);
}
```

**预期结果**　未限定与限定调用分别返回 1 和 2。

#### 面试自测

**using 声明与 using 指令如何取舍？**

> [!answer]- 展开参考回答
> 单个 using 声明把特定名字带入当前作用域。结合程序说明时，局部 using 只引入一个名字，另一路始终写明归属。

#### 实战练习

在同一块中引入两个同签名函数，复现歧义，再加限定名修复。

> [!tip]- 验收思路与错误定位
> 两种 parse 如果参数列表也相同，单靠赋给不同类型的变量不会帮编译器选择。限定调用直接缩小名字查找的范围，适合在第三方接口交叉处使用。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。

## P063

[返回 CPP-04 · 表达式分组、短路与状态位](<../../02_现代C++从零到工业级实战/01_零基础起步与核心语法/CPP-04_运算符优先级陷阱短路与求值顺序.md>)　与主线对照，完成实验后回原课继续。

### 宏展开与重复求值 · Macros

[全部实验](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../../02_现代C++从零到工业级实战/06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 已编译运行

#### 机制与边界

预处理先替换记号。定义两次使用参数的宏会重复求值，加括号只能修复分组。用 -E 查看展开，改为按值函数再比较。

宏替换不创建临时参数。示例用逗号运算符保证两次求值有先后顺序，安全观察次数。普通平方宏把两次递增放在乘号两侧会产生未定义行为。

#### 执行图解

```mermaid
flowchart LR
    N0["预处理记号替换"]
    N0 --> N1["宏参数重复出现"]
    N1 --> N2["两次求值；函数实参"]
    N2 --> N3["一次求值"]
```

#### 完整实验

将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>

// 宏替换不创建临时参数。
#define TWICE(x) ((void)(x), (x))
inline int once(int x) {
    return x;
}

int main() {
    // 逗号操作符给递增操作排序，避免用未排序的重复修改做实验。
    int n = 0;
    int a = TWICE(++n);

    int b = once(++n);
    // 预期结果　宏递增两次，函数再递增一次
    assert(a == 2 && b == 3);
}
```

**预期结果**　宏递增两次，函数再递增一次。

#### 配套操作

```sh
g++ -std=c++20 -E demo.cpp -o demo.ii
```

#### 面试自测

**为什么完整括号仍解决不了宏副作用？**

> [!answer]- 展开参考回答
> 宏替换不创建临时参数。结合程序说明时，逗号操作符给递增操作排序，避免用未排序的重复修改做实验。

#### 实战练习

用 -E 找到展开结果，再改成 lambda 并验证实参只执行一次。

> [!tip]- 验收思路与错误定位
> 函数实参先完成一次递增，再把结果传入。若宏只使用了一次参数也可能碰巧通过计数测试，所以还要检查预处理结果中是否重复展开表达式。

**验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。

<!-- roadmap135:end -->

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-01_编译链接四阶段与nm_objdump符号透视]]
- **下一课**：[[ENG-03_静态库与动态库制作及链接排错]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

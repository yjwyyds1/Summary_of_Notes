---
id: CPP-40
title: 未定义行为（UB）三级边界与 -O2 优化真相
aliases:
  - CPP-40
  - 未定义行为
  - UB
  - 严格别名规则
  - Strict Aliasing
  - Sanitizer
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "ISO/IEC 14882:2020 (C++20) [intro.defs], [basic.lval], [expr]"
  - "LLVM Blog: What Every C Programmer Should Know About Undefined Behavior (Chris Lattner)"
  - "Effective Modern C++ & CppCoreGuidelines"
prerequisites:
  - "[[CPP-03_隐式转换整数提升与混合符号比较坑]]"
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-23_四种显式类型转换与RTTI边界]]"
  - "[[CPP-24_new_delete_placement_new与malloc区别]]"
  - "[[CPP-35_STL三大容器内存布局与迭代器失效全表]]"
  - "[[CPP-38_C++20_Ranges惰性视图投影与dangling]]"
  - "[[CPP-39_chrono双时钟体系与std_filesystem]]"
status: todo
estimated_minutes: 45
tags:
  - cpp
  - undefined-behavior
  - ub
  - compiler-optimization
  - strict-aliasing
  - sanitizer
---

# CPP-40：未定义行为（UB）三级边界与 `-O2` 优化真相

> [!abstract] 本课定位
> - **核心目标**：这是现代 C++ 40 课收官基石。彻底分清实现定义行为（IB）、未指定行为、未定义行为（UB）三级边界；看懂为什么 `-O0` 下看似正常的溢出检查与判空逻辑一开 `-O2` 就会被编译器“蒸发”；掌握无 UB 的溢出检查不等式、C++20 `std::bit_cast` 与 `std::as_bytes` 合法按位查看、C++20 补码移位规则，以及 ASan UBSan TSan 消毒器的用法。
> - **先修**：[[CPP-03_隐式转换整数提升与混合符号比较坑]] · [[CPP-11_四大存储期与vector扩容引用失效]] · [[CPP-23_四种显式类型转换与RTTI边界]] · [[CPP-24_new_delete_placement_new与malloc区别]] · [[CPP-35_STL三大容器内存布局与迭代器失效全表]] · [[CPP-38_C++20_Ranges惰性视图投影与dangling]] · [[CPP-39_chrono双时钟体系与std_filesystem]]
> - **版本说明**：C++20 正式规定有符号整数采用二进制补码（并允许 `1 << 31`），但**有符号溢出依然是 UB**；`std::bit_cast`（`<bit>`）与 `std::as_bytes`（`<span>`）为 **C++20**（C++17 用 `std::memcpy`）。
> - **上一课**：[[CPP-39_chrono双时钟体系与std_filesystem]] ｜ **下一站**：[[EMC-01_条款01-02_模板与auto类型推导三大分支]]

---

## 一、先分清三级行为边界

很多初学者把所有“不同机器/编译器结果不一致”的问题都笼统喊成 UB，其实 C++ 标准分成了三层：

| 级别 | 标准约束 | 典型例子 | 应对方式 |
| --- | --- | --- | --- |
| **实现定义行为（IB）** | 实现选定并在文档写明，保持一致 | `sizeof(int)`、`char` 符号性、字节序 | 查 ABI 文档或 `static_assert` 断言 |
| **未指定行为** | 从若干合法结果中任选，无需文档化 | 无关函数实参谁先求值 | 拆开语句显式规定顺序 |
| **未定义行为（UB）** | **标准不做任何保证** | 有符号溢出、越界、UAF、除零、数据竞争 | **绝对禁止**，在执行前证明前提 |

另外要与“异常抛出”（如 `vector::at()` 越界抛 `std::out_of_range`）和“返回业务错误码”区分开：前两者都有明确契约，UB 则是整个程序失去契约保护。

---

## 二、为什么 `-O0` 下正常，一开 `-O2` 防线就蒸发？

**核心真相：优化器假设“合法的程序绝不会发生 UB”。**

当你写出下面两段代码时：
1. `int sum = a + b; return sum < a;`：`-O0` 老老实实按补码算出负数并返回 `true`；`-O2` 认为既然 `a + b` 不可能溢出，那么 `a + b < a` 在数学上就等价于 `b < 0`，已知 `b = 1` 时直接折叠成 **`return false;`**。
2. `int v = *p; if (p == nullptr) return;`：`-O2` 认为既然前面已经合法解引用了 `*p`，`p` 就绝不可能为空，于是把后面的判空 `if` **整个删掉**。

```mermaid
flowchart TD
    A["源码写出 UB（如先算 a+b 再判 sum<a）"] --> B{"编译优化级别"}
    B -- "-O0（关闭优化）" --> C["逐句翻译为补码指令"]
    C --> D["看似检测成功（掩盖 Bug 的假象）"]
    B -- "-O2（开启优化）" --> E["优化器假设合法执行无 UB"]
    E --> F["直接化简/删除防御分支（结果反转）"]
```

---

## 三、高频 UB 场景与标准安全写法

### P060

### 1. 有符号整数溢出（运算前用减法移项检查）

**C++20 虽然规定有符号整数采用二进制补码，但有符号算术溢出依然是 UB！** 必须把检查移到计算之前，且**绝不能先写 `-b`**（当 `b == INT_MIN` 时，`-b` 本身就是有符号溢出 UB）。

```cpp
#include <iostream> // std::cout
#include <limits>   // std::numeric_limits
#include <optional> // std::optional std::nullopt（C++17）

// Wrong: 先计算 a + b 已经触发有符号溢出 UB，-O2 可把检查折叠掉
bool naive_overflow(int a, int b) {
    int sum = a + b;
    return sum < a;
}

// Right: 用减法移项在合法值域内拦截，绝不触碰溢出（P060）
std::optional<int> safe_add(int a, int b) noexcept {
    using Bound = std::numeric_limits<int>;
    if (b > 0 && a > Bound::max() - b) return std::nullopt; // b>0 时 max-b 一定不溢出
    if (b < 0 && a < Bound::min() - b) return std::nullopt; // b<0 时 min-b 一定不溢出
    return a + b;
}

int main() {
    constexpr int H = std::numeric_limits<int>::max();
    constexpr int L = std::numeric_limits<int>::min();
    // 两侧越界返回空，边界值 H+0 和 0+L 正常返回
    std::cout << (!safe_add(H, 1) && !safe_add(L, -1) &&
                  safe_add(H, 0) == H && safe_add(0, L) == L) << '\n'; // 1
}
```

> [!note]- 可选补充（P060）：无符号数会回绕，能直接存余额吗？
> 无符号回绕（模 2ⁿ）虽然**不是 UB**（`-O2` 不能删掉 `(x + 1u) < x`），但业务上依然可能出错：余额 `2` 扣 `3` 必须在扣款前拒绝，不能让它回绕成巨大的正数。还要留心 `uint8_t` `uint16_t` 在表达式里会先经历整数提升为 `int`。

### 2. 严格别名违规（Strict Aliasing）→ 改用 `std::bit_cast` 或 `std::memcpy`

把 `float*` 强制 `reinterpret_cast<uint32_t*>` 解引用违反严格别名规则（属于 UB，`-O2` TBAA 优化可能直接误重排读写）。

```cpp
#include <bit>     // std::bit_cast（C++20；C++17 请用 <cstring> 的 std::memcpy）
#include <cstddef> // std::byte std::to_integer（C++17）
#include <cstdint> // std::uint32_t
#include <iomanip> // std::hex std::dec std::setw std::setfill
#include <iostream>
#include <span>    // std::span std::as_bytes（C++20）

// 1. 编译期合法提取 IEEE-754 浮点数位模式，零严格别名 UB
constexpr std::uint32_t bits = std::bit_cast<std::uint32_t>(1.0f); // 0x3f800000

// 2. 运行期合法查看任意对象底层字节序（标准特许 std::byte/unsigned char 别名）
template <typename T>
void dump_bytes(const T& obj) {
    auto bytes = std::as_bytes(std::span<const T, 1>(&obj, 1));
    for (std::byte b : bytes) {
        std::cout << std::hex << std::setw(2) << std::setfill('0')
                  << std::to_integer<unsigned int>(b) << ' ';
    }
    std::cout << std::dec << '\n'; // 小端机器上 0x12345678 输出：78 56 34 12
}
```

### 3. 移位边界（C++20 补码）

- **C++20 起**：`static_cast<std::int32_t>(1) << 31` 变为良定义（得 `-2147483648`）。
- **依然是 UB**：左移或右移的位数 **≥ 类型位宽**（如对 32 位整数移位 `32`）或为负数。

### 4. 其他五大高频 UB（速查避雷）

- **解引用空指针 / 悬空指针 / UAF / 越界读写**。
- **读取未初始化的局部基础类型变量**。
- **整数除零** 或 **`INT_MIN / -1`**（商超出 `int` 最大值）。
- **多线程数据竞争**：两线程同时访问同一非原子内存且至少一个是写。优化器可能把 `while (!flag) {}` 中的普通 `bool flag` 提到循环外变成死循环（`volatile` 也不能代替 `std::atomic` 或 `std::mutex`）。
- **失效迭代器解引用 / 对空 `optional` 解引用**。

---

## 四、测试期抓捕神器：Sanitizer 消毒器（编译参数速查）

肉眼和 `-O0` 都靠不住，开发测试与 CI 阶段应常开 Sanitizer（**生产压测须关闭**，它们会增加耗时与内存）：

| 参数 | 工具名 | 专抓哪类错误 | 注意点 |
| --- | --- | --- | --- |
| `-fsanitize=address` | **ASan** | 堆/栈/全局越界、释放后使用（UAF）、泄漏 | **不能与 TSan 同时开** |
| `-fsanitize=undefined` | **UBSan** | 有符号溢出、越界移位、空指针、除零、错位对齐 | 可与 ASan 联用 |
| `-fsanitize=thread` | **TSan** | 多线程数据竞争、锁序隐患 | **不能与 ASan 同时开** |

推荐调试构建组合（GCC Clang）：

```bash
g++ -std=c++20 -O1 -g -fno-omit-frame-pointer -Wall -Wextra -fsanitize=address,undefined app.cpp -o app
```

- `-O1`：保留一定优化同时避免栈帧过度失真。
- `-g`：生成文件名与行号调试符号，报错能精准指向源码行列。
- `-fno-omit-frame-pointer`：保留栈帧指针，保证异常堆栈完整可读。
- `-Wall -Wextra`：在编译期先拦掉一批明显告警。

**提醒**：消毒器只检测本次运行**真正走到**的执行路径，零报错不能代替边界数学证明。

---

## 五、笔试找 Bug：错对同框

```cpp
// Wrong 1: 先算有符号加法再判溢出
// if (a + b < a) return false; // UB！-O2 下对正 b 直接折叠为 false

// Wrong 2: 检查 INT_MIN 时先写 -b
// if (b < 0 && a < INT_MIN + (-b)) // 当 b == INT_MIN 时，-b 本身溢出 UB！
// Fix: 直接写成 a < INT_MIN - b

// Wrong 3: 用 reinterpret_cast 强转指针读浮点数位模式
// float f = 1.0f; std::uint32_t u = *reinterpret_cast<std::uint32_t*>(&f); // 严格别名 UB！
// Fix: C++20 用 std::bit_cast<std::uint32_t>(f)；C++17 用 std::memcpy(&u, &f, sizeof(u))

// Wrong 4: 以为 volatile 能解决多线程数据竞争
// volatile bool ready = false; // 错！不保证原子性也不建立 happens-before，仍属 UB
// Fix: 改用 std::atomic<bool> 或 std::mutex
```

---

## 六、记忆锚点速记卡

- **三级边界**：IB 查文档、未指定拆顺序、UB 绝不碰。
- **优化真相**：`-O2` 不是编译器写错了，而是它严格利用“合法程序无 UB”删掉了你的错误防御分支。
- **三大安全替换**：溢出用减法移项（禁 `-b`）；按位转换用 `std::bit_cast`（C++17 `memcpy`）；跨线程共享用 `atomic` / `mutex`（禁 `volatile`）。
- **C++20 补码**：`1 << 31` 合法，**但有符号溢出与移位 ≥ 位宽依然是 UB**。
- **消毒器**：ASan（内存）UBSan（UB）TSan（竞争），ASan 与 TSan 互斥。

---

## 本章高频基础八股问答

先合上正文口述核心结论，再展开核对，把薄弱题记进 0–3 分表。

### 1. [基础必答] C++ 中 UB、未指定行为和实现定义行为有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 实现定义行为（IB）由编译器明确文档化并保持一致（如 `sizeof(int)`、`char` 符号性）；未指定行为从几种合法结果中任选但不必文档化（如独立实参求值顺序）；未定义行为（UB）标准不做任何保证，程序可能崩溃、静默算错或被优化器改写。

### 2. [基础必答] 为什么 `-O0` 下运行“正常”的程序，一开 `-O2` 就突然出错或反转？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 代码潜藏了 UB（如有符号溢出、解引用后判空、严格别名违规）。`-O2` 假设合法程序绝不发生 UB，从而进行激进代数化简与死代码消除，例如把 `a + 1 > a` 恒定优化为 `true`、把解引用后的 `if (p == nullptr)` 直接删除。

### 3. [易混辨析] C++20 确定有符号整数采用补码后，有符号整数溢出还是 UB 吗？`1 << 31` 呢？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 有符号溢出**依然是 UB**（为了保留循环和优化推导能力），不能指望它像无符号数那样模 2ⁿ 回绕。C++20 下 32 位 `int` 的 `1 << 31` 已变为良定义（`-2147483648`），但移位量 `>= 32` 或为负数依然是 UB。

### 4. [基础必答] 如何安全地检查有符号加法 `a + b` 是否溢出？为什么不能写 `-b`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 运算前按 `b` 的符号移项检查：`b > 0 && a > INT_MAX - b` 或 `b < 0 && a < INT_MIN - b`（常量来自 `<limits>`）。不能写 `-b`，因为当 `b == INT_MIN` 时 `-b` 本身就会触发有符号溢出 UB。

### 5. [易混辨析] 什么是严格别名规则（Strict Aliasing）？怎么合法提取 `float` 的二进制位模式？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 标准禁止通过不相关类型的指针（如 `uint32_t*`）直接访问另一类型（如 `float`）对象（特许 `char` `unsigned char` `std::byte` 除外），否则优化器 TBAA 会产生错误重排。合法做法：C++20 用 `std::bit_cast<uint32_t>(f)`（`<bit>`，支持 `constexpr`）；C++17 用 `std::memcpy`。

### 6. [机制追问] 为什么多线程数据竞争是 UB，而不是“顶多值算错一点”？`volatile` 能救吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 没有同步的数据竞争在 C++ 内存模型里是严格 UB，编译器可以假设单线程视角下共享变量不会在循环内被他人修改，把 `while (!flag) {}` 优化成死循环。`volatile` 不保证原子性也不建立 happens-before 内存屏障，不能用于线程同步，必须改用 `std::atomic` 或 `std::mutex`。

### 7. [工程工具] ASan、UBSan、TSan 分别抓什么错误？使用时有哪些注意点？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> ASan 抓越界与 UAF；UBSan 抓溢出、移位越界、空指针、除零等；TSan 抓数据竞争。推荐开发/CI 期配合 `-g -O1 -fno-omit-frame-pointer` 使用；ASan 与 TSan **不能同时开启**；压测和生产环境应关闭；且消毒器只覆盖实际执行路径，零报错不等于证明无 UB。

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

- **上一课**　[[CPP-39_chrono双时钟体系与std_filesystem]]
- **下一课**：[[EMC-01_条款01-02_模板与auto类型推导三大分支]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

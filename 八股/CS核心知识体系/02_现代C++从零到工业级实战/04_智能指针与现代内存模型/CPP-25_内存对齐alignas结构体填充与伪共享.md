---
id: CPP-25
title: 内存对齐、alignas、结构体填充与伪共享
aliases:
  - CPP-25
  - 内存对齐
  - alignas
  - 结构体填充
  - 伪共享
  - False Sharing
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《CS:APP (3rd)》Ch.3.9.3, Ch.6"
  - "《C++ Concurrency in Action (2nd)》Ch.8.2.3"
  - "《C++ Primer (5th)》Ch.19"
prerequisites:
  - "[[CPP-08_std_array定长数组与C数组退化陷阱]]"
  - "[[CPP-09_struct打包enum_class与结构化绑定]]"
  - "[[CPP-24_new_delete_placement_new与malloc区别]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - alignment
  - padding
  - false-sharing
  - cache-line
  - interview-high-freq
---

# CPP-25：内存对齐、`alignas`、结构体填充与伪共享

> [!abstract] 本课定位
> - **核心目标**：掌握结构体大小与偏移的三条手算铁律、嵌套结构体对齐规则、`sizeof`/`alignof`/`alignas`/`offsetof` 边界、空类大小为 1 与 EBO/`[[no_unique_address]]`（C++20）优化、位运算对齐圆整公式，以及多核高并发下**伪共享（False Sharing）**的成因与 `alignas(64)` 隔离方案。
> - **先修**：[[CPP-08_std_array定长数组与C数组退化陷阱]] · [[CPP-09_struct打包enum_class与结构化绑定]] · [[CPP-24_new_delete_placement_new与malloc区别]]。
> - **本课暂不展开**：原子内存序推导（见 `CON-07`）与 SIMD 向量化对齐指令。
> - **上一课**：[[CPP-24_new_delete_placement_new与malloc区别]] ｜ **下一课**：[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]

---

## 一、为什么需要内存对齐？

CPU 不是按单个字节零散搬运内存，而是按机器字（常见 8 字节）或缓存行（常见 64 字节）整块读取。

如果一个 8 字节整数横跨了两个边界：

- 在 x86-64 上，处理器可能要发两次访存再拼接，原子操作性能更是骤降。
- 在部分严格 RISC 架构上，未对齐访问会直接触发硬件总线异常崩溃。

C++ 用少量**填充字节（Padding）**换取每个成员都落在自身对齐值的整数倍地址上，保证访问既正确又快。

---

## 二、手算结构体大小的三条铁律（笔试高频必考）

遇到“求 `sizeof(struct S)`”的笔试题，按以下三步逐字节推演：

1. **成员偏移规则**：每个非静态成员相对结构体首地址的偏移量，必须是**自身有效对齐值**的整数倍（缺多少就在前面补多少内部填充）。
2. **嵌套对齐规则**：嵌套成员结构体 `Inner` 的对齐值是 **`alignof(Inner)`（它内部最大成员的对齐值）**，**绝不是 `sizeof(Inner)`**！
3. **整体尾部填充规则**：所有成员放完后，结构体总大小必须是**结构体自身对齐值**（所有成员对齐值的最大值）的整数倍，这样在连续数组 `S arr[N]` 里，第 2 个元素的每个成员也依然满足对齐。

```mermaid
flowchart TD
    S["从偏移 0 开始放置成员"] --> M["计算当前成员对齐值 a"]
    M --> P["偏移向上圆整为 a 的倍数（补内部填充）"]
    P --> ADD["偏移 += sizeof(成员)"]
    ADD -->|"还有下一个成员"| M
    ADD -->|"所有成员已放完"| END["总大小向上圆整为 max(a) 的倍数（补尾部填充）"]
```

### 笔试实战：重排字段省下 33% 内存

假设常见 64 位模型下 `char` 1B，`int` 4B，`double` 8B（对齐均等于自身大小）：

```cpp
#include <cstddef>  // offsetof（仅适用于标准布局类型）
#include <iostream> // std::cout

struct BadOrder {
    char c;    // 偏移 0（1B） -> 后面跳过 1..7 共 7 字节填充
    double d;  // 偏移 8（8B）
    int i;     // 偏移 16（4B） -> 总长 20，不是 8 的倍数，尾部补 4 字节 -> 总共 24B
};

struct GoodOrder {
    double d;  // 偏移 0（8B）
    int i;     // 偏移 8（4B）
    char c;    // 偏移 12（1B） -> 总长 13，尾部补 3 字节 -> 总共 16B
};

struct Inner {
    int x;     // 偏移 0（4B），补 4 字节
    double y;  // 偏移 8（8B） -> sizeof(Inner)=16, alignof(Inner)=8
};

struct Outer {
    char c;     // 偏移 0（1B），补 7 字节（按 alignof(Inner)=8 对齐，而非 16！）
    Inner in;   // 偏移 8..23（16B）
    short tail; // 偏移 24..25（2B），尾部补 6 字节 -> 总共 32B
};

int main() {
    std::cout << "BadOrder : " << sizeof(BadOrder)  << " align=" << alignof(BadOrder)  << '\n';
    std::cout << "GoodOrder: " << sizeof(GoodOrder) << " align=" << alignof(GoodOrder) << '\n';
    std::cout << "Outer    : " << sizeof(Outer)
              << " offset(in)=" << offsetof(Outer, in)
              << " offset(tail)=" << offsetof(Outer, tail) << '\n';
    return 0;
}
```

**易错提醒（工程与协议）：**
- 按对齐值**从大到小**排列成员通常最省空间。
- 但**已发布的对外接口或二进制协议**不能随意调换字段顺序，更不能把带填充的 `struct` 直接写盘或用 **`std::memcmp`** 比较两个结构体是否相等（填充字节里的垃圾值可能不同，导致逻辑相等的两个对象 `memcmp` 返回非零！）。

---

## 三、`alignof`、`alignas`、`offsetof` 与对齐圆整公式

| 工具 | 所属 | 作用与核心限制 |
| :--- | :--- | :--- |
| `alignof(T)` | C++11 关键字 | 编译期返回类型 `T` 要求的字节对齐值 |
| `alignas(N)` | C++11 关键字 | 显式**提高**对齐边界；`N` 须为 2 的幂，**不能小于自然对齐** |
| `offsetof(T, m)` | `<cstddef>` 宏 | 计算成员 `m` 相对首地址偏移；仅保证适用于标准布局类型 |
| `#pragma pack(n)` | 非标准编译器扩展 | 强制压缩对齐，可能导致未对齐访存性能骤降或硬件异常 |

**常见误区**：很多人以为能用 `alignas(1)` 压扁结构体省空间。标准明确规定 **`alignas` 只能加严，不能降低类型自然对齐**，写 `alignas(1) int x;` 会直接编译报错。

### 面试手写高频：$O(1)$ 向上对齐圆整公式

当对齐值 `align` 是 **2 的幂**（例如 8 16 64 4096）时，把任意无符号大小 `n` 向上圆整到 `align` 倍数的经典位运算公式为：

```cpp
#include <cstddef> // std::size_t

// align 必须是 2 的幂（如 8 64 4096）；利用 (align - 1) 生成低位全 1 掩码
constexpr std::size_t align_up(std::size_t n, std::size_t align) noexcept {
    return (n + align - 1) & ~(align - 1);
}
// 例：align_up(13, 8) = (13 + 7) & ~7 = 20 & 0x...F8 = 16
//     align_up(16, 8) = (16 + 7) & ~7 = 23 & 0x...F8 = 16
```

记忆锚点：**先加 `align - 1` 顶过边界，再 `& ~(align - 1)` 抹掉低位余数**。

---

## 四、空类为什么大小是 1？EBO 与 C++20 `[[no_unique_address]]`

```cpp
struct Empty {};
static_assert(sizeof(Empty) == 1); // 保证 Empty arr[2] 里 &arr[0] != &arr[1]
```

为了保证两个互不相同的独立空对象拥有**不同的内存地址**，C++ 规定空类 `sizeof` 至少为 1。

但在下面两种场景中，空类可以真正做到 **0 字节开销**：

1. **空基类优化（EBO, Empty Base Optimization）**：作为基类继承时，编译器允许无状态基类与派生类首成员地址重叠（例如 `std::unique_ptr` 保存无状态删除器、STL 容器保存无状态分配器）。
2. **`[[no_unique_address]]` 属性（C++20）**：直接修饰数据成员时，允许空成员与邻近成员重叠地址，不再需要为了省 1 字节强行写继承。

```cpp
struct Empty {};

struct WithMember {
    Empty e; // 普通成员：至少占 1B，后面补 3B -> 共 8B
    int x;
};

struct WithAttr {
    [[no_unique_address]] Empty e; // C++20：可重叠存储，不再多占 4B 填充 -> 通常 4B
    int x;
};
```

> [!note] 版本与平台说明
> `[[no_unique_address]]` 是 **C++20** 属性（C++17 不可用）。部分编译器 ABI（如 MSVC）对其有专门兼容性写法 `[[msvc::no_unique_address]]`。

---

## 五、多核并发性能杀手：伪共享（False Sharing）

有时为了性能，我们反而要**故意拉大**两个字段之间的距离。

假设两个线程各写各的独立计数器 `a` 和 `b`，业务上没有任何共享：

```mermaid
flowchart TD
    CL["同一条 64B 缓存行：含 counter_a 与 counter_b"]
    CL --> T1["核心 1 写 counter_a"]
    CL --> T2["核心 2 写 counter_b"]
    T1 --> INV["MESI 协议将整个 64B 缓存行在核心 2 置为无效"]
    T2 --> INV2["核心 2 重新拉取缓存行后写入，又让核心 1 缓存行失效"]
    INV --> PING["缓存行在双核间高频乒乓同步，性能骤降数倍"]
    INV2 --> PING
```

多核 CPU 不是按字节维护缓存一致性，而是以**缓存行（Cache Line，常见为 64 字节）**为单位。只要两个高频写入的原子变量落在同一条缓存行里，即使变量名不同，也会彼此打废对方的缓存。

### 解决方案：用 `alignas(64)` 隔离热写字段

```cpp
#include <atomic>  // std::atomic、std::memory_order_relaxed
#include <cstddef> // offsetof
#include <cstdint> // std::uint64_t

// 反例：a(偏移 0) 与 b(偏移 8) 紧邻，极易落入同一条 64B 缓存行导致伪共享
struct TightCounters {
    std::atomic<std::uint64_t> a{0};
    std::atomic<std::uint64_t> b{0};
};

// 正解：各自强制 64B 边界对齐，通常坐落在两条独立缓存行上（总大小 128B）
struct AlignedCounters {
    alignas(64) std::atomic<std::uint64_t> a{0}; // 偏移 0
    alignas(64) std::atomic<std::uint64_t> b{0}; // 偏移 64
};
static_assert(offsetof(AlignedCounters, b) >= 64);
```

- **关于 `std::hardware_destructive_interference_size`（C++17 `<new>`）**：标准提供了表达伪共享最小间距的常量，但因跨平台 ABI 差异部分编译器会发警告（GCC `-Winterference-size`），工程里也常见直接写 `alignas(64)` 并按目标硬件压测确认。
- **不要滥用 `alignas(64)`**：只在**多线程高频写热点**且压测证实存在伪共享时使用；普通小结构体乱加 `alignas(64)` 只会暴涨内存占用、降低缓存命中率。
- **Linux 观测提示**：在原生 Linux（或已开启 PMU 权限的机器）上可用 `perf stat -e L1-dcache-loads,L1-dcache-load-misses,cache-misses ./prog` 观察缓存失效比例；`perf` 为 Linux 专属工具，Windows 原生不可用。

---

## 六、记忆锚点速记卡

- **三条手算**：成员偏移整除自身对齐；嵌套结构体按 **`alignof(Inner)`** 而非 `sizeof(Inner)`；总大小整除最大成员对齐。
- **对齐圆整**：`(n + align - 1) & ~(align - 1)`（仅限 `align` 为 2 的幂）。
- **空类与伪共享**：空类大小至少 1（EBO 与 C++20 `[[no_unique_address]]` 可归零）；伪共享靠 `alignas(64)` 隔离热写字段。
- **两大禁区**：`alignas` 不能缩小自然对齐；严禁用 `memcmp` 比较带填充字节的结构体。

更多相关工具见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 为什么 C++ 结构体需要内存对齐？不对齐会有什么后果？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> CPU 按机器字或缓存行批量访存。对齐确保成员不跨边界，一次读取即可完成；未对齐在 x86-64 上会带来拆分访存与原子性能惩罚，在严格 RISC 架构上甚至触发总线异常崩溃。本质是以少量填充空间换取访问正确性与速度。

### 2. [基础必答] 结构体成员排序和大小计算遵循哪三条规则？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 1. 成员偏移量必须是自身有效对齐值的整数倍（不足补内部填充）。
> 2. 嵌套结构体成员以 **`alignof(Inner)`** 对齐，而非 `sizeof(Inner)`。
> 3. 结构体总大小必须是最大成员对齐值的整数倍（不足补尾部填充，保证数组元素连续对齐）。

### 3. [基础必答] 什么是伪共享（False Sharing）？如何解决？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 多个线程各自高频修改逻辑独立的变量，但这些变量恰好落在同一个 CPU 缓存行（常见 64B）内，导致缓存一致性协议（如 MESI）反复使对方缓存行失效，性能骤降。解决方式是在确认存在争用后用 `alignas(64)`（或 C++17 `std::hardware_destructive_interference_size`）让热写字段独占缓存行，或改为线程局部累加后再汇总。

### 4. [易混辨析] `alignof`、`alignas`、`offsetof` 的区别？能写 `alignas(1)` 去掉填充吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `alignof`（C++11）查询类型对齐值；`alignas`（C++11）提高对齐边界；`offsetof`（`<cstddef>`）查询标准布局结构体成员偏移。**不能用 `alignas(1)` 去掉填充**，因为 `alignas` 的参数必须是 2 的幂且只能加严、不能小于自然对齐。

### 5. [机制追问] 空类 `sizeof(Empty)` 为什么是 1？什么时候它能占 0 字节？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 为保证数组里两个独立空对象地址互不相同（`&a[0] != &a[1]`），独立空类大小至少为 1。作为基类时可触发空基类优化（EBO）占 0 字节；C++20 起作为成员加上 `[[no_unique_address]]` 属性也可重叠存储不占额外空间。

### 6. [笔试手写] 如何用位运算把任意大小 `n` 向上圆整到 2 的幂 `align` 的倍数？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `(n + align - 1) & ~(align - 1)`。前提是 `align` 为 2 的幂且 `n + align - 1` 不发生无符号溢出。

### 7. [高频踩坑] 为什么不能用 `std::memcmp` 直接比较两个含填充字节的结构体？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 填充字节的值在赋值或局部初始化后可能是未定义的垃圾数据。两个所有业务字段完全相等的结构体，其填充字节可能不同，导致 `memcmp` 误判不相等。应逐字段比较，或在 C++20 中使用默认三路比较 `auto operator<=>(const S&) const = default;`。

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

- **上一课**　[[CPP-24_new_delete_placement_new与malloc区别]]
- **下一课**　[[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

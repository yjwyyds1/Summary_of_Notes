---
id: CPP-37
title: 现代错误处理：异常安全、std::optional 与 std::variant
aliases:
  - CPP-37
  - 异常安全等级
  - std::optional
  - std::variant
  - std::visit
  - 现代错误处理
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++17 - The Complete Guide Ch.15, Ch.16"
  - "Effective C++ Item 29"
  - "ISO/IEC 14882:2020 (C++20) [optional], [variant]"
prerequisites:
  - "[[CPP-32_变参模板折叠表达式与if_constexpr]]"
  - "[[CPP-36_Lambda闭包匿名类与std_function成本]]"
status: todo
estimated_minutes: 40
tags:
  - cpp
  - error-handling
  - exception-safety
  - optional
  - variant
  - cpp17
---

# CPP-37：现代错误处理：异常安全、std::optional 与 std::variant

> [!abstract] 🧭 本课定位
> 学完本课，你能按失败频率精准分层设计现代 C++ 错误处理体系，用零堆分配的 `optional` / `variant` 取代脆弱魔法值，并用 Copy-and-Swap 守住强异常安全。
> - **上一课**：[[CPP-36_Lambda闭包匿名类与std_function成本]] ｜ **下一课**：[[CPP-38_C++20_Ranges惰性视图投影与dangling]]
> - **跨学科联动**：[[CPP-15_RAII资源获取即初始化与异常栈展开]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在传统 C/C++ 代码里，函数表达“可能失败”常见两种极端错误做法：

- **痛点 1：用 `-1`、`""`、`nullptr` 等魔法哨兵值（Sentinel）表达失败**。返回值和正常数据挤在同一个 `int` 里，调用方一旦忘记写 `if (port == -1)`，后续逻辑就会把 `-1` 当成合法端口号继续往下算，引发隐蔽灾难。
- **痛点 2：把 C++ 异常用于高频常规错误**。正常执行路径虽然几乎零指令，但一旦 `throw`，运行时必须在 `.eh_frame` 表里逐帧查表展开调用栈，单次耗时达微秒级。拿它处理用户输入错误或缓存未命中，就像“拿大炮打蚊子”，高并发下直接拖垮延迟。

现代 C++ 的核心直觉是**按失败频率和语义分层**：预期内高频的“有或无”用 `std::optional`，需要携带具体错误原因的“多选一”用 `std::variant`（栈上零堆分配），极罕见且需跨多层传递的灾难才交给异常并用 RAII 与 Copy-and-Swap 兜底。

> [!summary] ⚡ 核心结论
> 1. **Zero-Cost 异常真相**：正常路径零额外分支开销，但 `throw` 触发栈展开查 `.eh_frame` 极慢，异常只用于**罕见非预期灾难**。
> 2. **异常安全三级阶梯**：① **基本保证**（不漏资源、对象合法）；② **强保证**（成功或完美回滚，靠 **Copy-and-Swap**）；③ **Nothrow 保证**（析构/移动/`swap` 必守 `noexcept`）。
> 3. **`std::optional<T>`**：栈上 `T` 存储区 + 1 字节 `bool` 标志，**零堆分配**；为空时不调用 `T` 的构造函数，类型系统强迫解包。
> 4. **`std::variant<Ts...>`**：类型安全标记联合体，配合 `std::visit` + `overloaded` 在编译期生成 `O(1)` 跳转表，强制穷举所有分支。

---

## 二、核心原理分步讲透

### 2.1 错误处理选型决策流与 Zero-Cost 异常真相

面对一个可能失败的函数，如何决定返回值设计？顺着下面这张决策流判断就不会选错：

```mermaid
flowchart TD
    A["函数可能失败或返回多态结果"] --> B{"失败是否为预期内高频事件?"}
    B -- "是 (高频/预期内)" --> C{"需要携带具体错误原因吗?"}
    C -- "不需要 (仅有/无)" --> D["返回 std::optional<T> (栈上零堆分配)"]
    C -- "需要 (值或错误/多状态)" --> E["返回 std::variant<T, Error> (或 C++23 std::expected)"]
    B -- "否 (极罕见/跨多层栈)" --> F{"项目是否开启异常?"}
    F -- "允许异常" --> G["throw 异常 + RAII / Copy-and-Swap 强保证"]
    F -- "禁用 (-fno-exceptions)" --> E
```

所谓 **Zero-Cost Exception（零成本异常）**，指的是编译器采用“表驱动模型”：在正常代码路径上**不插任何 `if (error)` 判断指令**，而是把栈展开所需的恢复指令偏移表存进 ELF 可执行文件的只读段 `.eh_frame` 中。只有在真正发生 `throw` 时，运行时才会在异常区分配对象并二分查找 `.eh_frame`，逐帧调用局部对象的析构函数。

### 2.2 异常安全三级阶梯与 Copy-and-Swap 事务模型

一旦允许异常传播，函数在任何一句可能抛异常的操作处都可能突然中断退出。为了保证系统状态不崩溃，C++ 将函数的异常安全分为三个严格递进的等级：

1. **基本保证（Basic Guarantee）**：即使抛出异常，也不会发生内存或文件句柄泄漏（靠 RAII 守护），且所有对象仍处于“合法可析构状态”（但内容可能已被改了一半）。
2. **强保证（Strong Guarantee / Commit-or-Rollback）**：要么完全成功，要么抛出异常且**所有状态 100% 恢复到调用前的样子**。实现它的标准工业手法就是 **Copy-and-Swap 三步事务**：
   - **准备期（可抛异常）**：在局部临时对象 `temp` 上完成所有堆内存分配、数据拷贝与校验计算。哪怕中途抛出异常，`this` 内部成员纹丝不动。
   - **提交期（绝对 `noexcept`）**：调用 `this->data_.swap(temp)`。交换两个 `vector` 或智能指针仅仅是交换几个内部指针，永不失败。
   - **清理期**：局部 `temp` 带着旧数据离开作用域，自动析构释放。
3. **不抛异常保证（Nothrow Guarantee）**：承诺函数绝对不向外抛异常，标记为 `noexcept`。**析构函数、移动构造函数、`swap` 函数**必须死守这一级别（比如 `std::vector` 扩容时，只有元素的移动构造标了 `noexcept`，才敢放心移动而不是退化为慢速拷贝）。

### 2.3 `std::optional` 与 `std::variant` 内存布局与 `O(1)` 调度

这两个 C++17 核心类型**完全驻留在栈上（0 次 `malloc`）**，它们的内存大小由内部存储区与对齐字节共同决定：

| 类型示例 | 64 位典型内存布局 | 典型 `sizeof` | 关键特性 |
| :--- | :--- | :--- | :--- |
| `std::optional<int>` | `[aligned_storage<int> 4B]` + `[bool engaged 1B]` + `[padding 3B]` | **8 B** | `engaged=false` 时绝不调用 `T` 的构造函数，省去默认初始化成本 |
| `std::variant<int, double, std::string>` | `[union{int, double, string} 32B]` + `[index 1B]` + `[padding 7B]` | **40 B** | 体积由最大成员 `std::string` 决定，`index` 记录当前活跃类型下标 |

使用 `std::variant` 时，如何做到既不漏掉任何一种状态、又写得像模式匹配一样干净？标准写法是 **`std::visit` + `overloaded` 辅助器**：

1. **聚合继承汇入重载集**：`template<class... Ts> struct overloaded : Ts... { using Ts::operator()...; };` 利用 C++17 变参 `using` 声明，把多个互不相干的 Lambda 的 `operator()` 合并到同一个结构体里。
2. **编译期强制穷举**：如果 `variant` 有 3 种类型而你的 `overloaded` 只写了 2 个 Lambda，**编译阶段直接报错**，杜绝上线后漏处理某个错误分支。
3. **`std::monostate` 挽救无默认构造类型**：`std::variant` 默认构造时会尝试构造**第 0 个备选类型**。如果首位类型删除了默认构造函数（如 `Socket() = delete;`），必须把空占位符 `std::monostate` 放在首位，让它可以安全地默认初始化为空状态。

### 2.4 三大错误处理范式对比表

| 对比维度 | C++ 异常 (`try/throw`) | `std::optional<T>` | `std::variant<T, Err>` |
| :--- | :--- | :--- | :--- |
| **正常路径开销** | 几乎 0（表驱动模型） | 仅多 1B 标志 + 判空 | 仅多 1B 下标 + 查表 |
| **失败路径开销** | **极高**（查 `.eh_frame` 栈展开） | 极低（栈值返回） | 极低（栈值返回） |
| **强制调用方处理** | 否（可静默跨多层冒泡） | 是（必须判空或解包） | 是（`std::visit` 强制穷举） |
| **堆内存分配** | 抛异常时需在异常区分配 | **零堆分配** | **零堆分配** |

> [!note]- 🔎 进阶拓展：`std::visit` 跳转表汇编、无值异常态与 C++23 `expected`
> - **`std::visit` 的 `O(1)` 汇编跳转表**：GCC `-O2` 下，编译器为所有类型组合生成静态函数指针表，运行时只需 `movzx eax, BYTE PTR [rdi+32]` 读取 `index`，再执行 `jmp QWORD PTR [.L_jump_table + rax*8]` 直达目标分支，没有任何 `if-else` 分支预测惩罚。
> - **罕见状态 `valueless_by_exception`**：对 `variant` 赋新值时，必须**先析构旧对象，再在原址构造新对象**。如果新对象的构造函数中途抛了异常，就会出现“旧的没了、新的没成”的中间态，此时 `var.index()` 变成 `std::variant_npos`（`-1`）。
> - **C++23 `std::expected<T, E>` 与 `-fno-exceptions`**：C++23 引入了专为“成功值/错误”设计的 `std::expected`，即使 `T` 和 `E` 同为 `int` 也不会冲突，还支持 `.and_then()`、`.transform()` 链式调用。注意在开启 `-fno-exceptions` 时，调用 `opt.value()` 或 `std::get<T>(var)` 失败会直接触发 **`abort()` 强杀进程**，必须改用 `if (opt)`、`std::get_if` 或 `std::visit`。

---

## 三、动手实践：分步拆解与可运行实验

下面把三个核心知识点拆成 **3 个最小独立可运行程序**，逐个编译、运行并核对输出。

### 3.1 准备实验目录

**这一步干什么**：创建本课专属实验目录并切换到该目录下。

```bash
mkdir -p ~/cs-lab/cpp-37 && cd ~/cs-lab/cpp-37
```

**参数与符号解释**：
- `mkdir -p`：按需递归创建目录，若已存在则不报错。
- `&&`：前一条建目录命令成功后，再执行 `cd` 切换工作目录。

**预期输出**：无输出，终端当前工作路径变为 `~/cs-lab/cpp-37`。

---

### 3.2 实验 1：`std::optional` 消除魔法哨兵值与观测 8B 栈布局

**这一步干什么**：编写 `exp1_optional.cpp`，用 `std::optional<int>` 替代返回 `-1` 的端口解析函数，并打印 `sizeof(std::optional<int>)` 验证其栈布局大小。

```cpp
// exp1_optional.cpp
#include <iostream>
#include <optional>
#include <string_view>

std::optional<int> parse_port(std::string_view s) {
    if (s.empty()) return std::nullopt;
    int val = 0;
    for (char c : s) {
        if (c < '0' || c > '9') return std::nullopt; // 非数字立即返回空状态
        val = val * 10 + (c - '0');
        if (val > 65535) return std::nullopt;        // 拦截超限端口号
    }
    return val > 0 ? std::optional<int>{val} : std::nullopt;
}

int main() {
    std::cout << "sizeof(std::optional<int>) = " << sizeof(std::optional<int>) << "B\n";
    std::cout << "port(\"8080\")  = " << parse_port("8080").value_or(-1) << "\n";
    std::cout << "port(\"99999\") = " << parse_port("99999").value_or(-1) << "\n";

    if (auto ok = parse_port("443")) {
        std::cout << "Parsed https port = " << *ok << "\n";
    }
    return 0;
}
```

**步骤 1：编译 `exp1_optional.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_optional.cpp -o exp1_optional
```

- `-std=c++20`：启用 C++20 标准（`optional` 自 C++17 起进入标准库）。
- `-O2`：开启优化；`-Wall -Wextra`：开启全面编译器告警检查；`-o exp1_optional`：输出目标可执行文件名。
- **预期输出**：无错误和警告，生成 `exp1_optional`。

**步骤 2：运行 `exp1_optional`**

```bash
./exp1_optional
```

- **预期输出与关键字段解读**：

```text
sizeof(std::optional<int>) = 8B
port("8080")  = 8080
port("99999") = -1
Parsed https port = 443
```

- `8B` 说明 `int`（4B）加上 `bool engaged`（1B）与 3 字节对齐填充恰好占 8 字节，全程无堆分配。
- `value_or(-1)` 让调用方在知情的前提下显式提供兜底值，而不是被函数内部偷偷返回 `-1` 欺骗。

---

### 3.3 实验 2：`std::variant` + `overloaded` 模式匹配与 `std::monostate`

**这一步干什么**：编写 `exp2_variant_visit.cpp`，演示用 `std::variant<int, ParseError>` 返回带详细原因的错误，并用 `overloaded` + `std::visit` 穷举分支，同时演示 `std::monostate` 占位。

```cpp
// exp2_variant_visit.cpp
#include <iostream>
#include <string>
#include <string_view>
#include <variant>

// 工业级模式匹配辅助器：把多个 Lambda 的 operator() 汇入同一重载集
template <class... Ts>
struct overloaded : Ts... {
    using Ts::operator()...;
};
template <class... Ts>
overloaded(Ts...) -> overloaded<Ts...>; // C++17 推导指引（C++20 可省略但保留更稳妥）

struct ParseError { int code; std::string msg; };
using ConfigResult = std::variant<int, ParseError>;

struct StrictSocket {
    int fd;
    StrictSocket() = delete; // 故意禁用默认构造
    explicit StrictSocket(int f) : fd(f) {}
};

ConfigResult load_timeout(std::string_view raw) {
    if (raw == "3000") return 3000;
    return ParseError{400, "invalid timeout: " + std::string(raw)};
}

int main() {
    for (std::string_view input : {"3000", "abc"}) {
        ConfigResult res = load_timeout(input);
        std::visit(overloaded{
            [](int ms) { std::cout << "[OK] timeout = " << ms << "ms\n"; },
            [](const ParseError& e) { std::cout << "[ERR " << e.code << "] " << e.msg << "\n"; }
        }, res);
    }

    // 首位放 std::monostate，让禁用默认构造的 StrictSocket 也能先默认构造为空
    std::variant<std::monostate, StrictSocket> sock_state;
    std::cout << std::boolalpha << "Empty monostate? "
              << std::holds_alternative<std::monostate>(sock_state) << "\n";
    sock_state.emplace<StrictSocket>(9); // 在栈联合体内原地构造，零堆分配
    std::cout << "StrictSocket fd = " << std::get<StrictSocket>(sock_state).fd << "\n";
    return 0;
}
```

**步骤 1：编译 `exp2_variant_visit.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_variant_visit.cpp -o exp2_variant_visit
```

- **预期输出**：编译静默通过，生成 `exp2_variant_visit`。

**步骤 2：运行 `exp2_variant_visit`**

```bash
./exp2_variant_visit
```

- **预期输出与关键字段解读**：

```text
[OK] timeout = 3000ms
[ERR 400] invalid timeout: abc
Empty monostate? true
StrictSocket fd = 9
```

- 前两行证明 `std::visit` 根据内部 `index` 精确跳转到了对应的 Lambda 分支；后两行证明 `emplace<StrictSocket>(9)` 直接原地激活了没有默认构造函数的类型。

---

### 3.4 实验 3：验证 Copy-and-Swap 强异常安全回滚

**这一步干什么**：编写 `exp3_strong_safety.cpp`，故意往配置更新函数里喂入非法负数触发异常，验证旧配置 `{1, 2, 3}` 是否 100% 完好无损。

```cpp
// exp3_strong_safety.cpp
#include <iostream>
#include <stdexcept>
#include <utility>
#include <vector>

class SafeConfig {
    std::vector<int> rules_;
public:
    explicit SafeConfig(std::vector<int> r) : rules_(std::move(r)) {}

    void update_with_validation(const std::vector<int>& raw_rules) {
        // 阶段 A（准备期）：所有可能抛异常的操作都在局部 temp 上进行
        std::vector<int> temp;
        temp.reserve(raw_rules.size());
        for (int r : raw_rules) {
            if (r < 0) throw std::invalid_argument("negative rule rejected");
            temp.push_back(r * 10);
        }
        // 阶段 B（提交期）：vector::swap 标记 noexcept，交换指针绝不失败
        rules_.swap(temp);
        // 阶段 C（清理期）：temp 携带旧数组离开作用域自动释放
    }

    std::size_t size() const noexcept { return rules_.size(); }
    int first() const noexcept { return rules_.empty() ? -1 : rules_.front(); }
};

int main() {
    SafeConfig cfg({1, 2, 3});
    try {
        cfg.update_with_validation({10, -5, 30}); // 处理到 -5 时抛出异常
    } catch (const std::exception& ex) {
        std::cout << "Caught: " << ex.what()
                  << " | rollback check -> size=" << cfg.size()
                  << ", first=" << cfg.first() << "\n";
    }
    return 0;
}
```

**步骤 1：编译 `exp3_strong_safety.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_strong_safety.cpp -o exp3_strong_safety
```

- **预期输出**：编译静默通过，生成 `exp3_strong_safety`。

**步骤 2：运行 `exp3_strong_safety`**

```bash
./exp3_strong_safety
```

- **预期输出与关键字段解读**：

```text
Caught: negative rule rejected | rollback check -> size=3, first=1
```

- 尽管 `{10}` 已经先处理成功、`-5` 才抛出异常，但因为准备期全部隔离在局部 `temp` 里，`cfg` 依然保持着原有的 `size=3, first=1`，实现了真正的原子级回滚。

> [!tip] 顺手小挑战（改一行毁掉强保证）
> 试着把 `update_with_validation` 里的 `temp` 删掉，直接写 `rules_.clear();` 后往 `rules_` 里 `push_back`。重新运行后会看到 `size=1, first=100`——配置被撕裂成残缺的半成品，彻底丢失了原来的 `{1, 2, 3}`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：对空 `std::optional` 直接解引用 `*opt` 或 `opt->`

**原因解析**：为了追求与裸指针一致的零开销，`std::optional::operator*` **不做任何判空检查**，也不会抛异常；解引用空 `optional` 会直接读取未构造的联合体内存，属于未定义行为（UB）。

```cpp
// ❌ 错误写法：未判空直接解引用
std::optional<int> opt = parse_port("bad");
int x = *opt; // 致命 UB！直接读取未构造内存或崩溃
```

```cpp
// ✅ 正确写法：先判空、用 value_or 给默认值、或用 value() 触发异常兜底
std::optional<int> opt = parse_port("bad");
int x = opt.value_or(80);        // 方式 1：无值时给出安全默认值 80
if (opt) { use(*opt); }          // 方式 2：显式判空后再解引用
// int y = opt.value();          // 方式 3：为空时明确抛 std::bad_optional_access
```

### 4.2 踩坑 2：让异常逃出析构函数，引发 `std::terminate()` 强杀进程

**原因解析**：自 C++11 起，所有类的析构函数**默认隐式带有 `noexcept(true)`**。一旦异常从析构函数体逃出（或者在栈展开清理局部对象时再抛出第二个异常），C++ 运行时别无选择，只能立刻调用 `std::terminate()` 强行杀掉整个进程。

```cpp
// ❌ 错误写法：析构函数内直接 throw 异常
~FileGuard() {
    if (close(fd_) != 0) {
        throw std::runtime_error("close failed"); // 直接触发 std::terminate 崩溃！
    }
}
```

```cpp
// ✅ 正确写法：析构内自己消化错误并记日志；额外提供显式 close_checked() 给关心错误的人
~FileGuard() noexcept {
    if (fd_ >= 0 && close(fd_) != 0) {
        log_error("close failed in destructor"); // 吞掉并记录，绝不向外抛出
    }
}
```

### 4.3 踩坑 3：把不可默认构造的类型放进 `std::variant` 首位

**原因解析**：`std::variant` 的默认构造函数会去默认构造它的**第 0 个备选类型**。若第 0 个类型 `StrictSocket` 删除了默认构造函数，直接声明 `std::variant<StrictSocket, int> v;` 会导致编译直接失败。

```cpp
// ❌ 错误写法：首位类型无默认构造函数，无法默认初始化 variant
std::variant<StrictSocket, ParseError> conn; // 编译报错！
```

```cpp
// ✅ 正确写法：把 std::monostate 放在第 0 位作为安全空状态占位符
std::variant<std::monostate, StrictSocket, ParseError> conn; // 第 0 位可默认构造
```

---

## 五、自测与面试追问

1. `std::optional<T&>` 在 C++17/20 中合法吗？工程上“可能为空的引用”应该怎么表达？
2. `std::variant` 相比传统虚函数继承多态有什么优缺点？C++23 `std::expected` 又专门解决什么痛点？
3. 执行 `auto opt2 = std::move(opt1);` 之后，`opt1.has_value()` 是 `true` 还是 `false`？为什么？

> [!tip]- 💡 点击查看解析
> 1. **C++17/20 非法**：因为标准委员会在“赋值给一个已有引用的 `optional<T&>` 时，究竟应该重绑定引用还是透传修改原对象”问题上长期未达成一致，故标准暂时禁用（C++26 已确定采用 rebind 语义重新引入）。工程上的替代方案是直接返回非拥有裸指针 `T*`（空即 `nullptr`），或者使用 `std::optional<std::reference_wrapper<T>>`。
> 2. **封闭高效 vs 开放扩展**：`std::variant` 平铺在栈上、零堆分配无虚表开销、`std::visit` 编译为 `O(1)` 跳转表，非常适合**集合固定封闭**的返回值/状态机；缺点是每新增一个备选类型都得改公共头文件并重编译所有 `visit` 调用点，开放式插件架构仍应选虚函数多态。C++23 `std::expected<T, E>` 专精“成功值 vs 错误”，即使 `T` 和 `E` 同为 `int` 也不会歧义（`variant<int, int>` 必须用下标区分），且原生支持单子式链式调用。
> 3. **依然是 `true`！** 移动构造 `opt2` 只是把 `opt1` 内部装着的 `T` 对象移动走，留下一个处于 moved-from 状态的 `T` 壳子，并不会自动把 `opt1` 的 `engaged` 标志重置为 `false`（因为 `T` 的析构尚未执行）。如需彻底清空 `opt1`，必须显式调用 `opt1.reset()`。

---

## 六、本课通关打卡

- [ ] 能清晰复述 Zero-Cost 异常模型、异常安全三个等级，以及 Copy-and-Swap 事务模型三步法
- [ ] 能不查资料默写 `overloaded` 结构体并用 `std::visit` 穷举 `std::variant`，了解 `std::visit` 跳转表原理
- [ ] 牢记 `std::monostate` 占位用法、禁止对空 `optional` 直接解引用 `*opt`，以及绝不让异常逃出析构函数

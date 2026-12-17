---
id: EMC-13
title: "条款31-32：Lambda 默认捕获悬空与初始化移动捕获"
aliases:
  - EMC-13
  - Lambda默认捕获悬空
  - 按值捕获this指针陷阱
  - 广义初始化捕获与移动捕获
module: "03_Effective_Modern_C++全42条款精读"
source_books:
  - "Scott Meyers, Effective Modern C++, Item 31 & Item 32"
  - "C++20 Standard [expr.prim.lambda.capture]"
prerequisites:
  - "[[EMC-08_条款18-20_unique_ptr_shared_ptr控制块与weak_ptr]]"
  - "[[EMC-10_条款23-25_move_forward本质万能引用与RVO禁move]]"
status: todo
estimated_minutes: 35
tags:
  - cpp/modern-cpp
  - cpp/lambda
  - cpp/dangling-reference
  - cpp/move-capture
  - interview/high-freq
---

# EMC-13：条款31-32：Lambda 默认捕获悬空与初始化移动捕获

> [!abstract] 🧭 本课定位
> 学完本课，你将识破 Lambda `[=]` 默认按值捕获隐藏的 `this` 悬空与 `static` 共享陷阱，并掌握用 C++14 初始化捕获安全移入 `unique_ptr` 等只移资源。
> - **上一课**：[[EMC-12_条款28-30_引用折叠移动失效与完美转发失败边界]] ｜ **下一课**：[[EMC-14_条款33-34_泛型Lambda转发与优先Lambda胜过bind]]
> - **跨学科联动**：[[EMC-03_条款05-06_auto优势与vector_bool代理悬空]] · [[EMC-08_条款18-20_unique_ptr_shared_ptr控制块与weak_ptr]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 Lambda 的本质：它不是函数指针，而是一个“匿名类对象”
很多初学者把 Lambda 当成一段随手写的小函数，其实编译器在背后会为你生成一个**匿名类（Closure Class）**，每次运行到 Lambda 表达式就会构造出该类的一个实例（闭包 Closure）。

你在中括号里写的每一个捕获项，都会变成这个匿名类里的**私有成员变量**；而小括号和花括号里的逻辑，则会变成这个类的 `operator()` 成员函数。

### 1.2 为什么默认捕获 `[&]` 和 `[=]` 是定时炸弹？（Item 31）
`[&]` 默认按引用捕获，只要局部变量在异步回调执行前走出作用域销毁，闭包里存的引用就立刻变成悬空引用（Dangling Reference）。

更具有欺骗性的是 `[=]`：很多程序员以为写了 `[=]` 就等于“全员安全拷贝一份”，完全不会悬空。但实际上，**Lambda 只能捕获当前作用域里的局部变量**，根本不能直接捕获类的成员变量或 `static` 变量！

当你在类的成员函数里写 `[=]` 并读取成员变量 `divisor_` 时，编译器真正放进闭包里的，其实是**按值拷贝的 `this` 裸指针**（门牌号）。一旦所属对象提前析构，异步任务通过 `this->divisor_` 读写就是典型的 Use-After-Free 崩溃。

### 1.3 怎么把独占资源塞进闭包？（Item 32）
C++11 的捕获列表只能按值拷贝或按引用绑定。如果你手上有一个不可拷贝的 `std::unique_ptr`，按值捕获直接编译报错，按引用捕获又会导致资源所有权留在外部而悬空。

C++14 引入的**广义初始化捕获**（`[up = std::move(up)]`），允许你在捕获列表里直接“声明闭包新成员并用表达式初始化”，从而把独占资源零拷贝地**搬进**闭包内部。

> [!summary] ⚡ 核心结论
> 1. **严禁滥用默认捕获（Item 31）**：`[&]` 易引发局部引用悬空；`[=]` 在成员函数里隐式捕获裸 `this` 指针，且**完全不捕获 `static` 或全局变量**，给人安全的假象。
> 2. **彻底消灭 `this` 悬空**：只用小变量时写 `[d = divisor_]` 拷出字段值；需要整个对象副本时用 C++17 `[*this]`；需要共享生命周期时用 `[self = weak_from_this()]`。
> 3. **C++14 移动捕获（Item 32）**：`[up = std::move(up)]` 遵循“双作用域规则”——等号左边归闭包类成员，右边在外层作用域求值，完美移入只移资源。
> 4. **只移闭包与容器兼容**：一旦闭包内持有了 `unique_ptr`，这个闭包本身也变成**只移不拷（Move-only）**，不能塞进要求可拷贝的 `std::function`（C++23 可改用 `std::move_only_function`）。

---

## 二、核心原理分步讲透

### 2.1 `[=]` 隐式捕获 `this` 的悬空过程 vs 安全捕获路径（Item 31）

```mermaid
flowchart TD
    A["成员函数 Widget::addFilter 创建异步 Lambda"] --> B{"采用哪种捕获写法?"}
    B -- "[=] 并读取成员 divisor_" --> C["编译器实际捕获: Widget* const __this (裸指针)"]
    C --> D["Widget 对象离开作用域析构"]
    D --> E["异步回调执行 __this->divisor_ -> Use-After-Free 崩溃"]
    B -- "[d = divisor_] (C++14)" --> F["闭包成员直接保存 int d 的值副本 (完全脱离 Widget)"]
    B -- "[*this] (C++17)" --> G["闭包成员完整拷贝整个 Widget 对象副本"]
    F --> H["Widget 析构后, 回调安全读取闭包自有成员"]
    G --> H
```

我们来拆解一下为什么 `[=]` 会有两个“反直觉陷阱”：
1. **对类成员变量：只捕 `this` 指针，不拷成员本身**。因为 `divisor_` 属于 `this->divisor_`，而 `this` 恰好是成员函数隐藏的局部参数，所以 `[=]` 把 `this` 指针按值拷贝进了闭包。**C++20 标准（P0806R2）已正式将 `[=]` 隐式捕获 `this` 标记为废弃（Deprecated）**，要求显式写出 `[=, this]` 或 `[=, *this]`。
2. **对 `static` 局部变量与全局变量：压根不捕获，直接共享原变量**。由于静态存储期变量在程序生命周期内地址固定，Lambda 直接在 `operator()` 中通过静态地址访问它，闭包大小甚至可能是空类的 `1 B`！后续外部修改该 `static` 变量会立刻影响到看似“按值捕获”的闭包。

### 2.2 闭包类（Closure Class）底层内存布局对比

```mermaid
flowchart TD
    subgraph Bad["Case A: [=] 访问成员 divisor_ (危险)"]
        C1["闭包成员: Widget* const __this (8 B)"] -. "指向已释放内存 (悬空!)" .-> W1["已销毁的 Widget::divisor_"]
    end
    subgraph Good["Case B: [d = divisor_, up = std::move(up)] (安全)"]
        C2["闭包成员: int d | unique_ptr up"] --> R2["堆上 Resource (随闭包析构自动释放)"]
    end
```

### 2.3 Lambda 捕获模式安全性与适用场景速查表

| 捕获写法 | 闭包类里实际存了什么？ | 是否可能悬空？ | 最低 C++ 版本 | 工程推荐度 |
| :--- | :--- | :---: | :---: | :--- |
| `[&]` | 用到的所有局部变量的引用 | **极高风险** | C++11 | 仅限同步立即执行算法，异步**严禁** |
| `[=]` | 局部变量副本 + **隐式裸 `this` 指针**（不含 `static`） | **隐蔽高风险** | C++11（C++20 警告） | **不推荐** |
| `[x, &y]` | 显式按值存 `x`，按引用存 `y` | 可控、易审计 | C++11 | **推荐** |
| `[d = divisor_]` / `[up = std::move(up)]` | 用等号右侧表达式初始化闭包新成员 | **极安全** | C++14 | **强烈推荐** |
| `[*this]` / `[=, *this]` | 按值完整拷贝当前 `*this` 对象副本 | **安全**（注意拷贝成本） | C++17 | **推荐（小对象异步）** |

> [!note]- 🔎 进阶拓展：初始化捕获的双作用域规则、`mutable` 与 C++11 历史替代
> - **编译器如何展开 `[pw = std::make_unique<Widget>()](int x) { return pw->check(x); }`？**
>   ```cpp
>   class __lambda_1 {
>       std::unique_ptr<Widget> pw; // 等号左边：闭包类的数据成员
>   public:
>       explicit __lambda_1(std::unique_ptr<Widget>&& _pw) : pw(std::move(_pw)) {}
>       bool operator()(int x) const { return pw->check(x); }
>   };
>   ```
> - **双作用域规则**：为什么 `[up = std::move(up)]` 左右同名不会报错？标准规定等号**左边**位于新生成的闭包类作用域，等号**右边**在创建 Lambda 的外层函数作用域中求值。
> - **何时必须加 `mutable`？**：闭包类的 `operator()` 默认带有 `const` 修饰。如果只是解引用修改指针指向的堆内容（如 `*up += 1`），`up` 指针本身没变，**不需要** `mutable`；只有当你要修改闭包成员本身（如递增计数器 `++cnt` 或把 `std::move(up)` 移出置空）时，才必须加上 `mutable`。

---

## 三、动手实践：分步拆解与可运行实验

我们把本课的 3 个核心知识点拆成 **3 个独立可编译的小程序**，通过观测闭包的 `sizeof` 大小与实际输出，亲眼验证编译器到底往闭包里塞了什么。

### 3.1 准备独立实验目录

**步骤 1：创建本课实验目录并切换进去**

```bash
mkdir -p ~/cs-lab/emc-13
```

- `mkdir -p`：创建多级目录 `~/cs-lab/emc-13`，父目录不存在时自动补齐。

```bash
cd ~/cs-lab/emc-13
```

- `cd`：进入该目录，后续所有 `.cpp` 文件与编译产物都保存在此。

---

### 3.2 实验 1：对比 `[=]`、`[d = divisor_]` 与 `[*this]` 的闭包大小及安全性（Item 31）

本实验用 `sizeof(fn)` 透视闭包底层存了什么：如果 `Widget` 体积是 `16 B`，`[=]` 存裸 `this` 指针占 `8 B`，`[d = divisor_]` 只拷 `int` 占 `4 B`，而 `[*this]` 拷贝完整对象占 `16 B`。保存为 `exp1_this_capture.cpp`：

```cpp
#include <functional>
#include <iostream>
#include <vector>

class Widget {
    int divisor_;
    int padding_[3]{1, 2, 3}; // 故意垫大 Widget 体积到 16 B，方便观察 sizeof
public:
    explicit Widget(int d) : divisor_(d) {}

    void addMemberCopyFilter(std::vector<std::function<bool(int)>>& filters) const {
        auto fn = [d = divisor_](int value) { return value % d == 0; };
        std::cout << "[C++14 d=divisor_] sizeof(fn) = " << sizeof(fn) << " B (仅存 int d)\n";
        filters.emplace_back(fn);
    }

    void addWholeObjectFilter(std::vector<std::function<bool(int)>>& filters) const {
        auto fn = [*this](int value) { return value % divisor_ == 0; };
        std::cout << "[C++17 *this     ] sizeof(fn) = " << sizeof(fn) << " B (拷贝整个 Widget)\n";
        filters.emplace_back(fn);
    }
};

int main() {
    std::vector<std::function<bool(int)>> filters;
    {
        Widget w(5);
        w.addMemberCopyFilter(filters);
        w.addWholeObjectFilter(filters);
    } // w 在此处彻底析构！若上面用了 [=] 隐式捕 this，下方调用即 Use-After-Free！

    std::cout << std::boolalpha
              << "15 % 5 == 0 ? [d=divisor_]: " << filters[0](15)
              << ", [*this]: " << filters[1](15) << '\n';
    return 0;
}
```

**步骤 2：编译实验 1 源码**

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp1_this_capture.cpp -o exp1
```

- `-std=c++20`：启用 C++20 标准（允许观察现代 `[*this]` 语法）。
- `-Wall -Wextra`：开启全面警告检查。
- `-O2`：开启二级优化。
- `-o exp1`：指定输出可执行文件名为 `exp1`。

**步骤 3：运行 `exp1` 并分析输出**

```bash
./exp1
```

```text
[C++14 d=divisor_] sizeof(fn) = 4 B (仅存 int d)
[C++17 *this     ] sizeof(fn) = 16 B (拷贝整个 Widget)
15 % 5 == 0 ? [d=divisor_]: true, [*this]: true
```

- **改一行看现象**：把 `addMemberCopyFilter` 中的 `[d = divisor_]` 改成 `[=]` 并把函数体改成 `return value % divisor_ == 0;`。重新用 `-std=c++20` 编译，你会看到编译器直接报出 `warning: implicit capture of 'this' via '[=]' is deprecated in C++20`，同时 `sizeof(fn)` 变成 `8 B`（刚好是一个指针的大小）！

---

### 3.3 实验 2：验证 `[=]` 根本不捕获 `static` 变量（Item 31）

本实验演示一个最容易在面试中被问倒的坑：`[=]` 看起来什么都按值拷贝，但遇到 `static` 局部变量时，闭包大小只有空类的 `1 B`，外部改写 `static` 变量会直接穿透进闭包。保存为 `exp2_static_trap.cpp`：

```cpp
#include <iostream>

auto makeMultiplier() {
    static int factor = 2; // 静态存储期变量：不在栈上，Lambda 根本不会拷贝它！
    auto fn = [=](int x) {
        return x * factor;
    };
    std::cout << "sizeof(fn) = " << sizeof(fn) << " B (空闭包! 未存储 factor 副本)\n";
    factor = 10; // 在外层修改 static 变量，直接影响看似“按值捕获”的 fn
    return fn;
}

int main() {
    auto fn = makeMultiplier();
    std::cout << "fn(3) = " << fn(3) << " (若真按值拷贝应为 6，实际输出 30!)\n";
    return 0;
}
```

**步骤 4：编译并运行实验 2**

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp2_static_trap.cpp -o exp2
```

- 将 `exp2_static_trap.cpp` 编译为 `exp2`（注意编译器甚至不会产生任何警告，极具隐蔽性）。

```bash
./exp2
```

```text
sizeof(fn) = 1 B (空闭包! 未存储 factor 副本)
fn(3) = 30 (若真按值拷贝应为 6，实际输出 30!)
```

- **输出解读**：C++ 空类占 `1 B` 用来保证不同对象有唯一地址。`sizeof(fn) == 1` 铁证了闭包内部压根没存 `int factor`（否则至少 `4 B`），`fn(3)` 输出 `30` 说明 `[=]` 对静态变量完全失效，必须改用 `[factor = factor]` 才能真正按值捕获。

---

### 3.4 实验 3：C++14 初始化移动捕获与 `mutable` 移出所有权（Item 32）

本实验演示如何把不可拷贝的 `std::unique_ptr` 移入闭包，并区分“修改指针指向的值（无需 `mutable`）”与“移动掏空指针成员本身（必须 `mutable`）”。保存为 `exp3_move_capture.cpp`：

```cpp
#include <iostream>
#include <memory>
#include <utility>

int main() {
    // 1. 等号左边是闭包成员 up，右边在外层作用域求值 std::move(up)
    auto up = std::make_unique<int>(99);
    auto readAndAdd = [up = std::move(up)](int delta) {
        *up += 1; // 修改堆上内容，闭包成员 up 指针本身未变，operator() const 即可通过！
        return *up + delta;
    };
    std::cout << std::boolalpha
              << "移动捕获后外层 up 为空? " << (up == nullptr)
              << ", readAndAdd(10) = " << readAndAdd(10) << '\n';

    // 2. 就地构造独占资源 + mutable 从闭包内部再次移出所有权
    auto takeOwnership = [res = std::make_unique<int>(500)]() mutable {
        auto taken = std::move(res); // 需要改写闭包成员 res 本身（置空），必须加 mutable！
        return taken;
    };
    auto out = takeOwnership();
    std::cout << "移出闭包后的资源值 = " << *out << '\n';
    return 0;
}
```

**步骤 5：编译并运行实验 3**

```bash
g++ -std=c++20 -Wall -Wextra -O2 exp3_move_capture.cpp -o exp3
```

```bash
./exp3
```

```text
移动捕获后外层 up 为空? true, readAndAdd(10) = 110
移出闭包后的资源值 = 500
```

- **改一行看现象**：把 `takeOwnership` 参数列表后的 `mutable` 删掉再编译，编译器会立刻报 `error: cannot bind rvalue reference ... to lvalue` 或 `passing 'const std::unique_ptr<int>' as 'this' argument discards qualifiers`，因为没有 `mutable` 时 `res` 在 `operator() const` 里是只读的。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：异步回调里随手写 `[=]` 导致 `this` 悬空崩溃

```cpp
// ❌ 错误写法：Session 销毁后定时器回调触发，访问裸指针 this 直接段错误
void Session::startTimer() {
    timer_.async_wait([=](int ec) {
        handleTimeout(ec); // 隐式等价于 this->handleTimeout(ec)
    });
}
```

```cpp
// ✅ 正确写法：结合 std::enable_shared_from_this，用初始化捕获传递 weak_ptr
void Session::startTimer() {
    timer_.async_wait([self = weak_from_this()](int ec) {
        if (auto sp = self.lock()) { // 原子检查对象是否依然存活
            sp->handleTimeout(ec);
        }
    });
}
```

- **踩坑原因**：异步网络回调的执行时间不受当前函数作用域控制。写 `[=]` 让人误以为安全，实则存下的是最危险的裸指针 `this`；用 `[self = weak_from_this()]` 既不增加引用计数造成循环引用，又能在执行前安全探测对象生死。

### 4.2 踩坑 2：把只移闭包直接塞进 `std::function`

```cpp
// ❌ 错误写法：std::function 内部类型擦除要求可拷贝，编译直接报错
std::function<void()> job = [p = std::make_unique<int>(1)]() {
    std::cout << *p << '\n';
};
```

```cpp
// ✅ 正确写法：用模板形参直接接收闭包（或 C++23 std::move_only_function）
template <typename Fn>
void submitJob(Fn&& job) {
    job();
}
```

- **踩坑原因**：`std::function` 本身是一个支持拷贝赋值的类型擦除包装器，因此标准强制要求它装入的可调用对象必须满足 `CopyConstructible`（可拷贝构造）。含 `unique_ptr` 成员的闭包拷贝构造被编译器隐式删除，只能用泛型模板参数、`auto` 或 C++23 的 `std::move_only_function` 持有。

---

## 五、自测与面试追问

1. 为什么在 C++20 中，成员函数里写 `[=]` 并访问成员变量会触发编译器废弃警告？
2. 为什么将移动捕获了 `std::unique_ptr` 的 Lambda 赋值给 `std::function<void()>` 会编译失败？
3. 在 `[pw = std::move(pw)]` 中，等号左右两边的 `pw` 属于同一个作用域吗？如果内部只读 `*pw` 需要加 `mutable` 吗？

> [!tip]- 💡 点击查看解析
> 1. **C++20 废弃隐式捕获 `this`（P0806R2）**：`[=]` 会误导开发者以为成员变量已按值拷贝，实则闭包内部存的是最容易悬空的 `this` 裸指针。C++20 要求显式写 `[=, this]` 明确表达意图，或写 `[=, *this]` 拷贝对象副本。
> 2. **`std::function` 的可拷贝契约**：`std::function` 支持拷贝构造与拷贝赋值，所以要求底层包装的可调用对象必须可拷贝。持有 `std::unique_ptr` 成员的闭包不可拷贝，应改用模板形参、`auto` 或 C++23 `std::move_only_function`。
> 3. **双作用域解析规则与 `mutable`**：左右不在同一作用域——等号**左边**是新生成闭包类的私有成员变量，等号**右边**在创建 Lambda 的外层作用域求值。只读或修改 `*pw` 指向的堆内存时指针本身未变，**不需要**加 `mutable`；只有要重绑定或移出 `pw` 本身时才需要 `mutable`。

---

## 六、本课通关打卡

- [ ] 能脱口而出 `[=]` 暗藏的 2 大错觉（隐式捕 `this` 裸指针、不捕获 `static` 变量）。
- [ ] 能用 C++14 `[p = std::move(p)]`、C++17 `[*this]` 以及 `[self = weak_from_this()]` 写出零悬空的异步回调。
- [ ] 已在本地分步编译运行 `exp1`、`exp2`、`exp3` 三个独立实验，亲眼验证 `sizeof(fn)` 变化及 `static` 陷阱输出 `30` 而非 `6`。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[EMC-12_条款28-30_引用折叠移动失效与完美转发失败边界]]
- **下一课**：[[EMC-14_条款33-34_泛型Lambda转发与优先Lambda胜过bind]]
- **进度打勾**：[[00_学习总控台(MOC)#03. 《Effective Modern C++》全 42 条款精读（16 课进阶选读；本轮未逐条核验）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

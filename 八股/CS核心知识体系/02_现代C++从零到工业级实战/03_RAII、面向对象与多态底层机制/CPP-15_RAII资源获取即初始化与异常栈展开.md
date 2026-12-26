---
id: CPP-15
title: RAII 资源获取即初始化与异常栈展开
aliases:
  - CPP-15
  - RAII
  - 异常栈展开
  - Stack Unwinding
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 13, 14"
  - "《The C++ Programming Language (4th)》Ch.13"
  - "《C++ Core Guidelines》R.1, E.6"
prerequisites:
  - "[[CPP-16_class封装类不变量初始化列表与explicit]]"
  - "[[CPP-17_析构拷贝控制与三五零法则]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - raii
  - exception
  - stack-unwinding
  - interview-high-freq
---

# CPP-15：RAII 资源获取即初始化与异常栈展开

> [!abstract] 本课定位
> - **核心目标**：掌握 C++ 工程最重要的资源管理哲学 **RAII**，彻底理解异常**栈展开（Stack Unwinding）**的严格逆序析构规则、**半构造对象**的清理边界、**析构双轨关闭**（为何析构不能让异常逃逸），以及三大异常安全级别与 `noexcept` 对容器的实质影响。
> - **先修**：[[CPP-16_class封装类不变量初始化列表与explicit]] · [[CPP-17_析构拷贝控制与三五零法则]]
> - **课程地图**：[模块 README](<../README.md>) ｜ **上一课**：[[CPP-17_析构拷贝控制与三五零法则]] ｜ **下一课**：[[CPP-12_string_view零拷贝切片与悬垂铁律]]

---

## 一、RAII 到底解决什么问题？

在 C 语言或手动管理资源的代码里，你必须在**每一个** `return` 分支、失败分支和 `catch` 分支重复写释放逻辑（`free` `fclose` `unlock`）。业务一复杂，早晚漏一条出口导致内存泄漏或死锁。

**RAII（Resource Acquisition Is Initialization，资源获取即初始化）**把“释放资源的责任”绑定到栈对象的生命周期上：

1. **构造函数**：获取资源并建立有效状态（失败就抛异常，不产出半成品对象）。
2. **析构函数**：释放资源（无论函数是正常结束、提前 `return` 还是被异常打断，离开作用域时编译器**保证**自动调用）。
3. **禁止拷贝**：对独占资源（如锁、文件句柄、限额名额），通常用 `= delete`（C++11）删除拷贝构造和拷贝赋值，避免“获取一次、归还两次”。

**两个常见误区澄清**：
- **RAII 不只管内存**：还包括文件描述符、`std::mutex`（`<mutex>` 的 `std::lock_guard`）、网络连接、数据库事务和业务配额。
- **RAII 不自动回滚业务副作用**：它保证资源句柄被归还；如果已经扣了款、写日志失败，余额恢复仍需事务或补偿逻辑。
- **`= delete` ≠ `delete` 表达式**：`Slot(const Slot&) = delete;` 是编译期禁用成员函数；`delete ptr;` 是运行期释放堆内存。

```mermaid
flowchart TD
    A["进入作用域：构造 RAII 守卫获取资源"] --> B{"执行业务逻辑"}
    B -->|"正常走到末尾"| D["离开作用域：自动逆序析构归还资源"]
    B -->|"提前 return / break"| D
    B -->|"抛出异常 throw"| C["栈展开 Stack Unwinding 逐层退出"]
    C --> D
    D --> E["外层 catch 接住异常（资源已归还）"]
```

---

## 二、异常栈展开（Stack Unwinding）与半构造清理铁律

抛出异常后，运行时沿调用栈逐层向上寻找匹配的 `catch` 块；每退出一层栈帧，都会按**构造的严格逆序（LIFO）**析构该层**已完整构造**的局部自动对象。

### 关键时序表：异常抛在哪儿，谁来析构？

| 抛出位置 | 外层完整对象析构 | 已构造完成的成员或基类 |
| --- | --- | --- |
| 获取资源之前（如参数检查失败） | 不调用 | 按实际已完成部分清理 |
| 初始化列表构造第 2 个成员时 | **不调用外层析构** | **第 1 个已构造完成的成员自动析构** |
| 构造函数体 `{}` 内 | **不调用外层析构** | **所有已完成构造的成员与基类自动析构** |
| 构造完成后的普通函数体内 | 栈展开时正常调用 | 随完整对象一并清理 |
| 析构函数内抛出并逃出 | **直接 `std::terminate()`** | 进程强行终止 |

### 完整模板：栈展开 LIFO 顺序 + 半构造成员清理

```cpp
#include <iostream>   // std::cout
#include <stdexcept>  // std::runtime_error std::exception
#include <string>     // std::string
#include <utility>    // std::move

// 可追踪构造和析构顺序的 RAII 守卫（禁止拷贝防双重归还）
class TraceGuard {
    std::string name_;
public:
    explicit TraceGuard(std::string name) : name_(std::move(name)) {
        std::cout << "[Ctor] " << name_ << '\n';
    }
    // 析构函数从 C++11 起隐式为 noexcept，显式写出更清晰
    ~TraceGuard() noexcept {
        std::cout << "[Dtor] " << name_ << '\n';
    }
    TraceGuard(const TraceGuard&) = delete;
    TraceGuard& operator=(const TraceGuard&) = delete;
};

// 演示半构造对象：成员 m1 构造成功后 m2 抛异常
struct Composite {
    TraceGuard m1; // 声明第 1 位，先构造、后析构
    TraceGuard m2; // 声明第 2 位，构造抛异常
    Composite()
        : m1("m1"),
          m2((throw std::runtime_error("m2 init failed"), "m2")) {
        std::cout << "[Composite body] never reached\n";
    }
    // 因为 Composite 从未完成构造，它的析构函数绝不会被调用！
    ~Composite() noexcept {
        std::cout << "[~Composite] never called!\n";
    }
};

void deep_call() {
    TraceGuard g1("deep::g1");
    TraceGuard g2("deep::g2");
    throw std::runtime_error("boom inside deep_call");
    TraceGuard g3("deep::g3 (skipped)"); // 永远不会执行到这里
}

int main() {
    // 场景 1：验证栈展开严格 LIFO 顺序（先析构完，再进 catch）
    try {
        TraceGuard outer("main::outer");
        deep_call();
    } catch (const std::exception& e) {
        std::cout << "[Catch 1] " << e.what() << '\n';
    }

    // 场景 2：验证半构造对象（m1 自动析构，~Composite 不执行）
    try {
        Composite c;
    } catch (const std::exception& e) {
        std::cout << "[Catch 2] " << e.what() << '\n';
    }
    return 0;
}
```

输出：

```text
[Ctor] main::outer
[Ctor] deep::g1
[Ctor] deep::g2
[Dtor] deep::g2
[Dtor] deep::g1
[Dtor] main::outer
[Catch 1] boom inside deep_call
[Ctor] m1
[Dtor] m1
[Catch 2] m2 init failed
```

> [!warning] 半构造泄漏大坑
> 如果类里直接放裸指针 `FILE* f1 = fopen(...); FILE* f2 = fopen(...);`，在构造函数体打开 `f2` 失败抛异常时，`~MyClass()` 不会执行，`f1` 直接泄漏！正确做法是把每个资源立刻交给独立的 RAII 成员（如 `std::unique_ptr<std::FILE, decltype(&std::fclose)>`），这样半构造时已建成的成员会自动清理。

---

## 三、双轨安全关闭：为什么析构函数不能抛异常？

从 **C++11** 起，析构函数默认被隐式标记为 `noexcept(true)`。即使你没写 `noexcept`，只要在析构函数里让未捕获异常逃出（尤其在另一个异常的栈展开期间），C++ 运行时无法同时传播两个异常，会立刻调用 **`std::terminate()`**（`<exception>`）直接杀掉整个进程。

**工业标准双轨关闭模式**：
- **轨道 1（正常路径）**：提供显式 `close()` 接口，允许抛异常或返回错误码，让调用方感知写入 刷新失败并决定重试或报警。
- **轨道 2（兜底路径）**：析构函数 `~SafeChannel() noexcept` 只负责补位清理，内部用 `try/catch` 吞掉并记录异常，绝不让异常逃逸。

```cpp
#include <iostream>   // std::cout
#include <stdexcept>  // std::runtime_error std::exception

class SafeChannel {
    bool open_{true}; // 跟踪通道是否仍处于打开状态（防重复关闭）
public:
    // 轨道 1：显式关闭，调用方能捕获刷新/关闭失败并做业务处理
    void close() {
        if (!open_) return; // 幂等：已关闭则直接返回
        open_ = false;
        throw std::runtime_error("flush failed while closing channel");
    }

    // 轨道 2：析构函数兜底清理，必须拦截所有异常，防止触发 std::terminate()
    ~SafeChannel() noexcept {
        if (!open_) return;
        try {
            close();
        } catch (const std::exception& e) {
            std::cout << "[Dtor fallback] swallowed: " << e.what() << '\n';
        } catch (...) {
            std::cout << "[Dtor fallback] swallowed unknown error\n";
        }
    }
};

int main() {
    try {
        SafeChannel ch1;
        ch1.close(); // 主动感知错误
    } catch (const std::exception& e) {
        std::cout << "[Main catch] " << e.what() << '\n';
    }
    {
        SafeChannel ch2; // 忘记显式关闭，析构安全兜底，程序不崩溃
    }
    std::cout << "exited cleanly\n";
    return 0;
}
```

输出：

```text
[Main catch] flush failed while closing channel
[Dtor fallback] swallowed: flush failed while closing channel
exited cleanly
```

---

## 四、异常安全三级别与 `noexcept` 的实质作用

### 1. 三个异常安全保证级别（面试必背）

- **基本保证（Basic）**：抛异常后不泄漏资源、对象仍处于合法有效状态（但具体值可能变了）。
- **强保证（Strong）**：具备事务性，要么完全成功，要么状态**完全回滚到调用前**（常用 **Copy-and-Swap** 实现：先在临时副本上干完所有可能失败的分配，再用 `noexcept` `swap` 提交）。
- **不抛异常保证（Nothrow）**：承诺绝不抛异常（标记 `noexcept`），常见于析构函数、移动操作和 `swap`。

### 2. `noexcept` 不只是文档注释

- 允许编译器省略部分栈展开表，生成更紧凑的机器码。
- **关键影响**：`std::vector` 扩容搬迁元素时，**只有元素移动构造标记为 `noexcept`** 才会走移动；否则为了维持强异常安全，会保守退化为**深拷贝**（详见 [[CPP-18_左右值分类移动构造与std_move真相]]）。

### 3. 管理 C 风格句柄的现代标准写法（`<memory>` `<cstdio>`）

用 `std::unique_ptr` 配自定义删除器接管 `std::FILE*`，无需自己手写析构：

```cpp
#include <cstdio>   // std::FILE std::tmpfile std::fputs std::fflush std::fclose
#include <memory>   // std::unique_ptr

int write_temp() {
    // 第二个模板参数是删除器类型；离开作用域自动调用 std::fclose
    std::unique_ptr<std::FILE, decltype(&std::fclose)>
        file{std::tmpfile(), &std::fclose};
    if (!file) return 1;
    if (std::fputs("hello", file.get()) == EOF) return 2; // get() 只借用裸指针，不转移所有权
    if (std::fflush(file.get()) == EOF) return 3;         // 显式检查刷新结果
    return 0;
}
```

---

## 五、错对同框：笔试最常出的 3 个 Bug

```cpp
// 错误 1：创建了“匿名临时守卫”！
void critical_section(std::mutex& mtx) {
    std::lock_guard<std::mutex>(mtx); // 致命 Bug！分号结束瞬间临时对象立刻析构解锁！
    shared_data += 1;                 // 这行其实完全没上锁！
}
// 正确：必须起名字 -> std::lock_guard<std::mutex> lock(mtx);

// 错误 2：按值捕获异常（发生对象切片！）且把基类 catch 放前面
try {
    throw std::runtime_error("io");
} catch (std::exception e) {          // Bug 1：按值捕获切掉派生信息；Bug 2：抢先吞掉派生异常
    throw e;                          // Bug 3：throw e 按静态类型重新拷贝抛出，丢失 runtime_error！
}
// 正确：派生放前、基类放后、按 const& 捕获、无参数 throw; 原样重抛

// 错误 3：以为析构时一定会执行（忽略硬杀进程）
// kill -9、std::abort()、段错误、std::exit()（局部栈对象）都不会跑局部析构函数
```

---

## 六、补充专题（P051 P078 P083）与进阶联动

### P051

> [!note]- 可选补充（P051）：按 `const&` 捕获与无参 `throw;` 原样重抛
> 按值抛出、按 `const` 引用捕获，派生类 `catch` 写在基类前面。中间层捕获后若要继续向上抛，必须写**无参数 `throw;`**（保留原始动态类型），不能写 `throw e;`（会按静态类型重新构造造成切片）。
>
> ```cpp
> #include <cassert>
> #include <stdexcept>
>
> struct Guard {
>     bool& done;
>     ~Guard() noexcept { done = true; }
> };
>
> int main() {
>     bool done = false;
>     try {
>         Guard g{done};
>         throw std::runtime_error("bad");
>     } catch (const std::exception&) {
>         assert(done); // 到达处理器前 g 已经完成析构
>     }
>     assert(done);
> }
> ```

### P078

> [!note]- 可选补充（P078）：作用域守卫（Scope Guard）临时修改与自动恢复
> 当需要把某状态临时改成新值，并在多条退出路径上自动恢复旧值时，用局部不可拷贝守卫在构造时记录旧值、析构时还原（前提：被引用状态活得比守卫久，恢复动作不抛异常）：
>
> ```cpp
> #include <cassert>
>
> struct Restore {
>     int& target;
>     int old;
>     explicit Restore(int& x) : target(x), old(x) {}
>     Restore(const Restore&) = delete;
>     Restore& operator=(const Restore&) = delete;
>     ~Restore() noexcept { target = old; }
> };
>
> void temp_mode(int& x) {
>     Restore guard(x);
>     x = 9;
>     if (x == 9) return; // 提前返回依然恢复为 3
> }
>
> int main() {
>     int mode = 3;
>     temp_mode(mode);
>     assert(mode == 3);
> }
> ```

### P083

> [!note]- 可选补充（P083）：`unique_ptr` 自定义删除器托管 `std::FILE*` 与显式错误检查
> `unique_ptr<std::FILE, decltype(&std::fclose)>` 可兜底关闭文件句柄，但业务上需要确认写入是否成功时，仍须显式检查 `std::fputs` 与 `std::fflush` 返回值（失败为 `EOF`）：
>
> ```cpp
> #include <cstdio>
> #include <memory>
>
> int main() {
>     std::unique_ptr<std::FILE, decltype(&std::fclose)> f(std::tmpfile(), &std::fclose);
>     if (!f) return 1;
>     return std::fputs("ok", f.get()) < 0 ? 2 : 0;
> }
> ```

并发场景延伸：[P069 条件变量交接](<../../07_C++并发编程实战(CCIA全书精讲)/CON-04_condition_variable防虚假唤醒与阻塞队列.md#P069>) · [[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]]

---

## 七、记忆锚点速记卡

- **RAII 三步**：构造获取、析构释放、独占禁拷贝（`= delete`）。**守卫必须起名字**，匿名临时量语句结束立刻析构。
- **栈展开**：LIFO 严格逆序；**半构造对象不调自身析构，只析构已建成的成员与基类**。
- **析构铁律**：C++11 起析构隐式 `noexcept`；异常逃出即 `std::terminate()`；用“显式 `close()` + 析构 `try/catch` 兜底”双轨法。
- **捕获铁律**：派生放前、基类放后、按 `const&` 捕获、重抛用无参 `throw;`。
- **参考**：[except.ctor](https://github.com/cplusplus/draft/blob/n4861/source/exceptions.tex#L363)

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 什么是 RAII？它为什么比手写 `try/catch` 释放资源更可靠？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> RAII（资源获取即初始化）把资源（内存、文件、锁、套接字）的获取放进构造函数、释放放进析构函数。无论正常结束、提前 `return` 还是抛异常，只要离开作用域就会确定性析构，避免在每个分支重复手写清理代码而遗漏。

### 2. [基础必答] 什么是异常栈展开（Stack Unwinding）？构造函数中途抛异常会调用该类的析构函数吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 异常抛出后沿调用栈逐层回退寻找 `catch`，按构造的**严格逆序**销毁每层已完整构造的局部自动对象。构造函数中途抛异常时，**不会调用当前类自身的析构函数**，但会按逆序自动析构那些**已经构造完成的基类和成员子对象**。

### 3. [机制追问] 为什么析构函数不能让异常逃逸？需要报告关闭错误时怎么办？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> C++11 起析构函数隐式为 `noexcept(true)`。若异常逃出析构（尤其正在栈展开处理另一个异常时），运行时无法同时传播两个异常，会直接调用 `std::terminate()` 强杀进程。解法是双轨设计：提供显式 `close()` 返回错误或抛异常供调用方检查；析构只做兜底并在内部 `try/catch` 吞掉异常。

### 4. [基础必答] 异常安全保证的三个级别是什么？强保证常用什么惯用法实现？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 基本保证（不泄漏资源、对象仍有效）；强保证（事务性，异常后状态完全回滚到调用前）；不抛异常保证（`noexcept`）。强保证常用 **Copy-and-Swap**：先在临时副本上完成所有可能失败的操作，再用 `noexcept` `swap` 提交。

### 5. [笔试必考] 为什么 `std::lock_guard<std::mutex>(mtx);` 是严重 Bug？为什么 `catch (std::exception e)` 后 `throw e;` 是错的？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 前者创建的是匿名临时对象，分号结束瞬间就析构解锁，后面的共享变量毫无保护，必须命名。后者按值捕获会触发异常对象切片，`throw e;` 会按静态类型重新构造抛出而丢失派生异常类型；应按 `const std::exception&` 捕获并用无参 `throw;` 重抛。

### 6. [易混辨析] `noexcept` 对 `std::vector` 有什么实质影响？RAII 能覆盖 `kill -9` 或 `std::exit` 吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `std::vector` 扩容搬迁元素时，只有元素的移动构造标了 `noexcept` 才会优先走移动，否则退化为深拷贝以维持强保证。RAII 只在正常退出作用域和异常栈展开时触发；`kill -9`、`abort()`、段错误以及 `std::exit()`（对局部自动对象）都不会执行局部析构函数。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

## 学习记录

- [ ] 能准确手推栈展开 LIFO 顺序及半构造对象的成员清理规则。
- [ ] 牢记析构双轨关闭（显式 `close()` + 析构 `try/catch` 兜底）与匿名临时守卫陷阱。
- [ ] 日常资源管理全面使用 RAII 封装，按 `const&` 捕获异常并用无参 `throw;` 重抛。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-17_析构拷贝控制与三五零法则]]
- **下一课**　[[CPP-12_string_view零拷贝切片与悬垂铁律]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

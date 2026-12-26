---
id: CPP-06
title: 函数传参、值与引用及悬空引用灾难
aliases:
  - CPP-06
  - 函数传参值与引用及悬空引用灾难
  - 悬空引用与传参选型
module: 02_现代C++从零到工业级实战/01_零基础起步与核心语法
source_books:
  - "LearnCpp.com Ch.12.3-12.12 (Lvalue References & Return by Reference)"
  - "C++ Primer (5th Ed) Ch.6 Functions"
  - "A Tour of C++ (3rd Ed) Ch.1.3 & Ch.1.8"
prerequisites:
  - "[[CPP-05_分支循环初始化语句与cin_getline坑]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - functions
  - references
  - dangling-reference
---

# CPP-06：函数传参、值与引用及悬空引用灾难

> [!abstract] 本课定位
> - **核心目标**：掌握现代 C++ 函数设计的全部高频决策：**传值 `T` vs `const T&` vs `T&` vs `T*`**、**失败不污染旧状态的提交模式**、**悬空引用与返回值优化（NRVO / C++17 强制复制消除 / `return std::move` 反优化）**、**重载决议与默认参数规则**、**命令行 `argc` `argv` 安全解析（`std::stoi` vs `atoi`）**、以及**函数指针 `using` 别名与递归边界**。
> - **先修**：[[CPP-05_分支循环初始化语句与cin_getline坑]]
> - **上一课**：[[CPP-05_分支循环初始化语句与cin_getline坑]] ｜ **下一课**：[[CPP-07_string与vector实操及无符号size下溢]]

---

## 一、函数传参四选一（日常写代码与面试必背）

从调用方视角看，形参类型直接决定函数对实参有什么承诺：

| 形参写法 | 调用方看到的语义 | 典型适用场景 |
| --- | --- | --- |
| `T x`（按值） | 得到独立副本，函数内改不动原对象 | 小标量（`int` `double` `bool`）及廉价视图（`std::string_view` `std::span`） |
| `const T& x` | 只读借用，零拷贝（但不能阻止外部其他可写别名修改） | 大对象只读（`std::string` `std::vector` 结构体） |
| `T& x` | 原地修改调用方对象，**且必不为空** | 输出参数、原地扣款或更新 |
| `T* p` | 可修改目标，**允许传 `nullptr` 表达可选** | 可空借用（解引用前必须判空） |

> [!tip] 传参直觉
> - `int` 只有 4 字节，按值通常直接走 CPU 寄存器；强行写 `const int&` 反而多一次间接寻址。
> - 想把**调用者手中的指针变量本身**置空或改指向，须传 `T*&`；普通 `T* p` 在函数内写 `p = nullptr;` 只改局部副本。
> - **非 `const` 左值引用 `int&` 禁止绑定字面量 `42` 或临时对象**（修改马上销毁的临时量没有意义且易掩盖 bug）；`const int&` 可以绑定，并把该临时对象寿命延长至**当前引用作用域结束**（但绝不能穿透 `return`！）。

### P016

> [!note]- 可选补充（P016）：传值 vs 传引用与同对象别名
> ```cpp
> #include <cassert> // 提供 assert
>
> int next(int n) { return ++n; } // 按值：只改形参副本
> void bump(int& n) { ++n; }      // 按引用：直接改原对象
>
> int main() {
>     int a{3};
>     assert(next(a) == 4 && a == 3); // 原值未变
>     bump(a);
>     assert(a == 4);                 // 原值被写回
> }
> ```
> 若函数有 `inc2(int& a, int& b)` 两个引用形参，调用 `inc2(x, x)` 时两个引用绑定同一个对象，连续自增会把 `x` 加 2（这叫**别名效应 Aliasing**，写复杂函数时务必留意输入引用和输出引用是否可能指向同一对象）。

---

## 二、失败不污染旧状态：局部候选 + 单点提交

看一个真实工程契约：传入一行文本和上次价格，合法时返回 `true` 并更新价格，失败时返回 `false` **且旧价格原封不动**。

```cpp
#include <cassert>  // 提供 assert
#include <sstream>  // 提供 std::istringstream
#include <string>   // 提供 std::string

// line 按 const& 零拷贝只读；current 按 & 仅在全部校验通过后回写
bool update_price(const std::string& line, int& current) {
    std::istringstream in(line);
    int candidate{}; // 关键：先读进局部候选变量，绝不能直接 in >> current！
    char extra{};

    // 流遇到 "103x" 会先成功读出 103，再在 (in >> extra) 发现多余字符 'x'
    // 如果提前写进了 current，即便返回 false，旧状态也已经被污染了
    if (!(in >> candidate) || (in >> extra) || candidate <= 0) {
        return false;
    }

    current = candidate; // 唯一的提交点
    return true;
}

int main() {
    int last_price{105};
    // 铁律：带副作用的调用必须放在 assert 外面！
    // 若写 assert(update_price(...))，发布版开启 -DNDEBUG 时整次调用会被编译器直接删掉
    bool first_ok{update_price("103x", last_price)};
    assert(!first_ok && last_price == 105);

    bool second_ok{update_price("103", last_price)};
    assert(second_ok && last_price == 103);
    return 0;
}
```

---

## 三、悬空引用灾难 vs 按值返回（NRVO 零拷贝）

### 1. 绝对红线：禁止返回局部变量的引用或地址

局部变量存在函数栈帧里，函数一返回栈帧就收回了。返回的引用虽然非空，却指向废墟内存（UB）：

```cpp
// 错误：致命悬空引用！GCC 会发 [-Wreturn-local-addr] 警告
const int& bad_ref() {
    int local{42};
    return local; // local 马上销毁，调用方读到的是垃圾值或段错误
}
```

**返回 `T&` 何时才合法？** 仅当被引用对象的寿命**严格长于本次函数调用**，例如调用方传入的参数引用（`int& pick_max(int& a, int& b)`）或类成员。

### 2. 按值返回大对象其实通常零拷贝！（NRVO 与强制复制消除）

```mermaid
flowchart TD
    A["func() 内创建局部对象 out"] --> B{"return out; 还是 return std::move(out);?"}
    B -->|"return out;"| C["触发 NRVO：直接构造在调用方接收槽位（0 拷贝 0 移动）"]
    B -->|"return std::move(out);"| D["破坏 NRVO！退化为 1 次移动构造（-Wpessimizing-move）"]
```

- **纯右值（C++17 强制复制消除）**：`return std::string{"ok"};` 在 C++17 起保证直接原地构造，连移动构造函数都不调用。
- **具名局部变量（NRVO）**：`return out;` 在主流编译器下通常直接把 `out` 建在调用方栈槽里，**0 次拷贝、0 次移动**。
- **反优化暗坑**：自作聪明写 `return std::move(out);` 反而会破坏 NRVO（GCC 报 `-Wpessimizing-move`）。

```cpp
#include <iostream> // 提供 std::cout
#include <utility>  // 提供 std::move
#include <vector>   // 提供 std::vector

struct Tracer {
    int copies{0};
    int moves{0};
    std::vector<int> data;

    Tracer() = default;
    Tracer(const Tracer& o) : copies{o.copies + 1}, moves{o.moves}, data{o.data} {
        std::cout << "  [Copy ctor]\n";
    }
    Tracer(Tracer&& o) noexcept : copies{o.copies}, moves{o.moves + 1}, data{std::move(o.data)} {
        std::cout << "  [Move ctor]\n";
    }
};

Tracer make_squares(int n) {
    Tracer out;
    for (int i{1}; i <= n; ++i) {
        out.data.push_back(i * i);
    }
    return out; // 正确：不要写 return std::move(out);
}

int main() {
    Tracer seq = make_squares(4);
    std::cout << "size=" << seq.data.size()
              << " copies=" << seq.copies
              << " moves=" << seq.moves << '\n'; // 通常输出 size=4 copies=0 moves=0
    return 0;
}
```

> [!tip] 用工具抓悬空引用
> 在 Linux GCC Clang 下，给测试构建加上 `-O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined`，运行时前置环境变量 `ASAN_OPTIONS=detect_stack_use_after_return=1`，即可现场捕获 `stack-use-after-return` 报错并精确打印行号。

---

## 四、函数重载决议与默认参数规则

### 1. 重载决议三步与歧义陷阱

编译器选同名重载按：**精确匹配** → **提升（`short` → `int`、`float` → `double`）** → **标准转换（`int` → `double`）** → 用户定义转换。

- **不能仅靠返回类型区分重载**。
- `void f(int);` 和 `void f(const int&);` 同时存在时，传入普通 `int` 左值会导致二义性编译错误。

### P018

> [!note]- 可选补充（P018）：重载决议中提升优于普通转换
> ```cpp
> #include <cassert> // 提供 assert
>
> int pick(int) { return 1; }
> int pick(double) { return 2; }
>
> int main() {
>     short s{2};
>     // short -> int 属于整数提升，优先于 short -> double 浮点转换
>     assert(pick(s) == 1 && pick(2.5) == 2);
> }
> ```
> 若再增加 `pick(long)`，原本能过的 `pick(s)` 会因为 `short` 仍精确提升为 `int` 而继续选 `1`，但传入 `1L` 就会精确命中 `long`；某些情况下新增重载反而会让旧调用变成歧义。

### 2. 默认参数两条死规矩

1. **必须从右向左连续写**：因为调用按位置匹配实参，不能跳着省略中间参数。
2. **写在头文件声明里，不要在 `.cpp` 定义里重复写**：默认参数是在**调用点编译期**由编译器补全的；只写 `.cpp` 其他文件看不到，两边都写则会报重定义默认参数错误。

---

## 五、命令行参数 `argc` `argv`、安全解析与函数指针

### 1. 安全读取命令行参数（`std::stoi` vs 弃用 `std::atoi`）

- `argc` 是参数总个数（至少为 1，含程序名）；`argv[0]` 为程序名，`argv[1..argc-1]` 才是用户输入，`argv[argc]` 是 `nullptr`。
- **绝对别用 `std::atoi`（`<cstdlib>`）**：它无法区分 `"abc"` 和 `"0"`（都返回 `0`），而且溢出直接 UB。
- **推荐 `std::stoi`（`<string>`）+ 尾缀检查 + 异常捕获**（极致高性能无异常解析在 CPP-12 学 `std::from_chars`）：

```cpp
#include <cstddef>   // 提供 std::size_t
#include <iostream>  // 提供 std::cout std::cerr
#include <stdexcept> // 提供 std::exception（涵盖 invalid_argument 与 out_of_range）
#include <string>    // 提供 std::string std::stoi

int main(int argc, char* argv[]) {
    if (argc < 2) { // 必查边界：未传参时严禁读 argv[1]
        std::cerr << "Usage: " << argv[0] << " <non-negative-age>\n";
        return 1;
    }
    try {
        std::string raw{argv[1]};
        std::size_t pos{}; // stoi 会把成功消耗的字符数写进 pos
        int age{std::stoi(raw, &pos)};
        // 检查 pos == raw.size() 拒绝 "25x" 等带尾缀脏参数
        if (pos != raw.size() || age < 0) {
            std::cerr << "Invalid age: " << raw << '\n';
            return 1;
        }
        std::cout << "age=" << age << '\n';
    } catch (const std::exception& e) { // 同时捕获 invalid_argument 和 out_of_range
        std::cerr << "Parse failed: " << e.what() << '\n';
        return 1;
    }
    return 0;
}
```

### 2. 原生函数指针与 `using` 别名

声明 `int (*fp)(int, int);` 时**圆括号不能省**，否则就变成“返回 `int*` 的函数”。现代 C++ 推荐用 `using` 别名写清楚：

```cpp
#include <cassert> // 提供 assert

int add(int a, int b) { return a + b; }
int mul(int a, int b) { return a * b; }

using BinOp = int(*)(int, int); // 类型别名：接收两个 int 返回 int 的函数指针

int apply(int x, int y, BinOp op) {
    assert(op != nullptr); // 调用可能为空的函数指针前务必判空
    return op(x, y);       // 可直接调用，不必写 (*op)(x, y)
}

int main() {
    BinOp fn = add; // 函数名自动退化为函数指针
    assert(apply(3, 4, fn) == 7);
    assert(apply(3, 4, mul) == 12);
}
```

### 3. 递归两要素与尾递归真相

- **终止条件（Base Case）** + **状态严格收敛**：缺一或条件写窄（如只判 `n == 0` 却传了 `-1`）必栈溢出。
- **尾递归真相**：C++ 标准**不保证尾调用优化（TCO）**。在 `-O0` 调试模式下，尾递归一样会不断累加栈帧。深度较大的逻辑在工程上优先改写为循环。

### 4. 变量遮蔽（Shadowing）与防误用

作用域在编译期决定“未限定名字绑定哪个声明”。内层块或函数形参若声明了与外层同名的变量，就会**遮蔽**外层名字，极易造成读错变量或改错对象：

```cpp
#include <cassert> // assert

int n = 9; // 全局命名空间变量

int main() {
    int n = 3; // 内层局部 n 遮蔽外层全局 n
    assert(n == 3 && ::n == 9); // ::n 显式绕过局部遮蔽，访问全局命名空间

    // 错对同框：最阴险的遮蔽陷阱 `int n = n;`
    {
        // 错误：声明符 `local` 结束时名字已进入作用域，右侧读到的是尚未初始化的自己（UB）！
        // int local = local;

        // 正确：确实想用外层值初始化时，换不同变量名或显式写 ::n
        int local_copy = ::n;
        assert(local_copy == 9);
    }
    return 0;
}
```

- **编译期防线**：GCC 和 Clang 开启 `-Wshadow` 即可在编译期抓出内层同名遮蔽隐患（如形参与成员同名、嵌套块重名）。
- **把“名字可见性”与“状态归属”分开**：遮蔽只决定编译器找哪个名字；如果是为了跨调用保存状态而随便加 `static` 局部变量，还要警惕多线程串扰与数据竞争（详见 [[CPP-11_四大存储期与vector扩容引用失效]]）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 指针和引用的核心区别有哪些？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - **指针**：独立保存地址的对象，可空、可不初始化（危险）、可改指向、可多级、`sizeof` 是指针自身大小。
> - **引用**：已有对象的别名，定义时必初始化、不可空、不可换绑（`r = b` 是值赋值）、无多级引用语法（`T&&` 是右值引用不是引用的引用）、`sizeof` 是目标对象大小。

### 2. [易混辨析] 函数传参什么时候用值、`const T&`、`T&`、`T*`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 小标量（`int` `double` `bool`）和小视图（`std::string_view` `std::span`）直接传值。
> - 只读大对象传 `const T&`；必不为空且要原地修改传 `T&`；可选可为空的借用传 `T*`（解引用前判空）。

### 3. [机制追问] 为什么非 `const` 引用 `int&` 不能绑定字面量或临时对象，而 `const int&` 可以？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 绑定非 `const` 引用意味着意图修改它；修改马上销毁的临时量毫无意义且易掩盖隐式转换 bug。
> - `const int&` 承诺只读，并把直接绑定的临时对象寿命延长至该引用作用域结束（**但绝不能穿透 `return` 返回！**）。

### 4. [面试高频] 为什么返回局部引用必悬空，而按值返回局部 `std::string` 安全且通常零拷贝？写 `return std::move(s);` 有什么问题？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 局部变量在函数返回时随栈帧销毁，引用变成悬空 UB。
> - 按值返回纯右值受 C++17 **强制复制消除**保护；返回具名局部对象触发 **NRVO**，通常直接在调用方位置构造（0 拷贝 0 移动），即使未触发也会自动按移动处理。
> - 手写 `return std::move(s);` 反而会破坏 NRVO 优化，强制多出一次移动构造（`-Wpessimizing-move`）。

### 5. [基础必答] 默认参数为什么必须从右向左连续写？应该写在头文件还是 `.cpp` 里？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - C++ 按位置传参，中间省略会有解析歧义。
> - 默认参数在调用点编译期补全，必须写在**头文件声明**里，且同一作用域不能在声明和定义里重复指定默认值。

### 6. [笔试必考] 下面代码输出什么？为什么把动作放 `assert` 里危险？
```cpp
#include <cassert>
#include <iostream>

int preview(int x) { x -= 10; return x; }
bool charge(int& bal, int amt) {
    if (amt < 0 || amt > bal) return false;
    bal -= amt;
    return true;
}

int main() {
    int bal{100};
    int p{preview(bal)};
    bool ok1{charge(bal, -1)};
    bool ok2{charge(bal, 30)};
    std::cout << p << ' ' << ok1 << ' ' << ok2 << ' ' << bal << '\n';
}
```
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - **输出**：`90 0 1 70`。`preview` 按值只改副本；`charge(bal, -1)` 在短路 `||` 左侧就返回 `false`；`charge(bal, 30)` 扣成 `70`。
> - 发布版开启 `-DNDEBUG` 会移除 `assert(...)` 里的整段表达式，若写成 `assert(charge(bal, 30))`，线上根本不会扣款！

### 7. [易混辨析] 为什么不要用 `std::atoi` 解析命令行参数？`std::stoi` 怎么拒绝 `"25x"`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - `std::atoi` 无法区分 `"0"` 和 `"abc"`（都返回 `0`），溢出直接 UB。
> - `std::stoi(str, &pos)` 会把消耗掉的字符数写入 `pos`，检查 `pos == str.size()` 即可拒绝尾缀，并配合 `try/catch (const std::exception&)` 捕获 `invalid_argument` 与 `out_of_range`。

### 8. [易混辨析] C++ 保证尾递归优化（TCO）吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - **不保证**。尾递归在 `-O0` 调试模式下仍会持续增长栈帧，大深度场景应改写为循环。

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
| Q8 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

---

## 学习记录

- [ ] 牢记传参四选一法则（廉价小对象按值、只读大对象 `const T&`、必改 `T&`、可空 `T*`）。
- [ ] 记住失败不污染状态的“局部候选 + 单点提交”模式，以及副作用绝不放进 `assert(...)`。
- [ ] 能在 Review 中一眼揪出返回局部引用、`return std::move(local)` 反优化、`std::atoi` 和默认参数重复定义。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-05_分支循环初始化语句与cin_getline坑]]
- **下一课**　[[CPP-07_string与vector实操及无符号size下溢]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

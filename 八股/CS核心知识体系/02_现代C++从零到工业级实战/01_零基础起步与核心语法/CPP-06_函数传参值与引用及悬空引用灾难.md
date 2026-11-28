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

> [!abstract] 🧭 本课定位
> 学完本课，你能按 CppCoreGuidelines 精准选型函数传参方式，从函数栈帧机制看透悬空引用（Dangling Reference）的成因，并彻底明白为什么现代 C++ 按值返回大容器反而能做到零拷贝。
> - **上一课**：[[CPP-05_分支循环初始化语句与cin_getline坑]] ｜ **下一课**：[[CPP-07_string与vector实操及无符号size下溢]]
> - **跨学科联动**：[[CPP-11_四大存储期与vector扩容引用失效]] · [[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

函数传参和返回值设计，本质上是在回答两个问题：**数据要不要复制？谁来为被引用数据的寿命负责？**

开发中最常见的两种错误极端，全都是因为没理清这两个问题：

- **过度拷贝或过度引用**：有人把几万个元素的 `std::vector` 直接按值传参，每次调用都在堆上狂拷贝；还有人矫枉过正，连 4 字节的 `int` 都写成 `const int&`，反而逼着 CPU 多做一次内存寻址。
- **自作聪明返回局部引用**：害怕工厂函数 `return vector` 会深拷贝太慢，于是强行把返回值改成 `const std::vector<int>&`，结果函数一返回局部变量就销毁，线上直接炸出随机崩溃或读取垃圾值的悬空引用灾难。

> [!summary] ⚡ 核心结论
> - **形参三选一法则**：小类型/视图（$\le 16$ 字节且拷贝廉价）按值传 `T`；只读大对象传 `const T&`；需要原地修改实参传 `T&`。
> - **严禁返回局部引用或指针**：函数结束时局部栈帧立即释放，返回的引用瞬间变成悬空炸弹（`stack-use-after-return`）。
> - **按值返回大对象零拷贝**：工厂函数直接写 `return res;`，现代 C++ 会通过 RVO/NRVO 原地构造实现 0 拷贝 0 移动；**千万别写 `return std::move(res);`**。
> - **生命周期延长不跨函数**：`const T& r = temp()` 能延长直接绑定临时量的寿命，但中间隔了一层函数返回 `const T&` 时，`r` 会在分号结束瞬间悬空。

---

## 二、核心原理分步讲透

### 2.1 函数形参怎么选？（寄存器 vs 内存地址）

选择传值还是传引用，底层比拼的是 **CPU 寄存器直传** 与 **8 字节指针间接寻址** 的代价：

```mermaid
flowchart TD
    A["设计函数形参"] --> B{"函数内部需要修改调用方的实参?"}
    B -->|"是"| C["使用 T& (非常量左值引用)"]
    B -->|"否 (只读输入)"| D{"类型体积 <= 16B 且无堆分配?"}
    D -->|"是: int, double, string_view, span"| E["按值传递 T (直接进 CPU 寄存器, 最快)"]
    D -->|"否: string, vector, 大 struct"| F["按 const T& 传递 (只传 8B 地址, 零拷贝且防误改)"]
```

- **为什么 `const int&` 比 `int` 更慢**：在 64 位 Linux（System V ABI）下，按值传递 `int` 直接放进 CPU 寄存器（如 `edi`），函数内部零访存；如果传 `const int&`，底层实际传的是 8 字节内存地址，函数里每次读取 `x` 都要解引用去内存拿数据，还可能因指针别名顾虑阻碍编译器优化。

### 2.2 悬空引用是怎么发生的？（栈帧崩坏四步过程）

引用在汇编层面本质上就是一个**不能重新改指的指针**。一旦它记住的地址属于已经退栈的局部变量，灾难就开始倒计时：

```mermaid
flowchart TD
    F1["第 1 步: 调用 bad_ref(), CPU 压入栈帧, 局部变量 local=42 放在地址 0x1004"] --> F2["第 2 步: 执行 return local, 调用方引用 r 记住了栈地址 0x1004"]
    F2 --> F3["第 3 步: bad_ref() 结束, 栈顶指针 RSP 回退, 0x1004 变为已释放废墟"]
    F3 --> F4["第 4 步: 调用其他函数压入新栈帧, 0x1004 被覆盖成别的数据, 读取 r 触发崩溃或错乱!"]
```

除此之外，还有一种极易忽略的**跨函数临时量悬空**：如果函数签名是 `const int& max_ref(const int& a, const int& b)`，调用 `const int& r = max_ref(3, 5);` 时，字面量 `3` 和 `5` 产生的临时 `int` 只在当前这一行表达式内存活；分号一过临时量销毁，`r` 立刻悬空。

### 2.3 为什么工厂函数按值返回大容器反而零拷贝？（NRVO 机理）

很多人不敢按值 `return vec;`，是以为“函数内部先造好 `vec`，返回时再整个深拷贝给外面的接收变量”。实际上现代 C++ 编译器完全不会这么干：

1. **隐藏槽位协议（NRVO，具名返回值优化）**：调用方 `Tracer seq = make_squares(4);` 会在**自己的栈帧上**提前预留好 `seq` 的空间，并把 `&seq` 当作一个隐藏参数悄悄传给 `make_squares`。
2. **就地直接构造**：`make_squares` 内部写 `Tracer out;` 时，编译器压根不在被调栈帧里造 `out`，而是**直接把 `out` 构造在外部 `seq` 的内存槽位上**！
3. **隐式移动兜底**：即使遇到极少数无法触发 NRVO 的复杂多分支函数，C++ 标准也会自动把局部返回值当成右值执行 $O(1)$ 移动构造（只交换 3 根指针），绝不退化为深拷贝。

| 签名形式 | 能否接收临时量/字面量 | 运行期拷贝开销 | 典型适用场景 |
| :--- | :--- | :--- | :--- |
| `void f(int x)` | 可以 | 极低（走寄存器） | 内置类型、裸指针、`std::string_view`、`std::span` |
| `void f(const std::string& s)` | **可以**（`const&` 绑定右值） | 零拷贝（传地址） | 只读大对象（纯只读字符串更推荐 `string_view`） |
| `void f(std::vector<int>& v)` | **不可以**（非 `const&` 仅绑定左值） | 零拷贝 | 需要原地修改调用方容器内容 |
| `std::vector<int> make()` | N/A | **零拷贝（RVO/NRVO）** | 工厂函数构造并返回新容器或新对象 |
| `void set_name(std::string s)` | 可以 | 右值 0 拷贝，左值 1 拷贝 | Sink 参数：函数内需要把 `s` 存起来（`name_ = std::move(s);`） |

> [!note]- 🔎 进阶拓展：C++17 强制拷贝消除与安全返回引用的边界
> - **RVO vs NRVO**：对于 `return Tracer{};`（直接返回匿名纯右值），C++17 标准**强制要求**编译器消除拷贝和移动，哪怕该类把拷贝和移动构造函数全都 `= delete` 也能编译通过（称为 Guaranteed Copy Elision）。而对具名变量 `Tracer out; return out;`（NRVO），虽然标准允许消除，但要求类必须存在可用的拷贝或移动构造函数；主流编译器在 Debug 模式下通常也能启用 NRVO。
> - **什么时候才能安全返回引用**：只有一条铁律——**被引用对象的寿命必须严格长于函数本次调用**。常见合法场景仅有三种：① 返回本身就以引用传进来的参数（如 `std::ostream& operator<<` 返回 `os`）；② 返回存活宿主对象的成员变量（如 `std::vector::operator[]`）；③ 返回全局或 `static` 局部对象。

---

## 三、动手实践：分步拆解与可运行实验

下面将本课知识拆成 **3 个独立实验**，逐步验证地址传递、NRVO 零拷贝与 AddressSanitizer 抓悬空引用。

### 步骤 1：创建并进入实验目录

```bash
mkdir -p ~/cs-lab/cpp-06 && cd ~/cs-lab/cpp-06
```

- **命令与参数解释**：
  - `mkdir -p`：递归创建目录 `~/cs-lab/cpp-06`，若已存在则不报错。
  - `&& cd ~/cs-lab/cpp-06`：目录创建成功后立即切换当前终端路径进去。

---

### 实验 1：验证 `const T&` 地址别名与 `T&` 原地修改

将以下 **29 行**代码保存为 `exp1_param_passing.cpp`，通过打印内存地址证明 `const T&` 没有发生任何拷贝：

```cpp
// [文件名称] exp1_param_passing.cpp
#include <cstddef>
#include <iostream>
#include <string>
#include <vector>

// 只读大对象用 const T&：打印形参地址，与调用方实参地址对比
std::size_t sum_chars(const std::vector<std::string>& words, const void* caller_addr) {
    std::cout << "  caller &words = " << caller_addr
              << "\n  param  &words = " << static_cast<const void*>(&words)
              << "\n  same object?  = " << std::boolalpha << (caller_addr == &words) << '\n';
    std::size_t total{};
    for (const auto& w : words) {
        total += w.size();
    }
    return total;
}

// 原地修改用 T&：循环变量也必须写 int& 才能改回原容器
void double_all(std::vector<int>& nums) {
    for (int& v : nums) {
        v *= 2;
    }
}

int main() {
    std::vector<std::string> words{"Modern", "C++20", "Safe"};
    std::cout << "Total chars = " << sum_chars(words, &words) << '\n';

    std::vector<int> nums{1, 3, 5};
    double_all(nums);
    std::cout << "Doubled     = " << nums[0] << ", " << nums[1] << ", " << nums[2] << '\n';
    return 0;
}
```

#### 步骤 2：编译实验 1

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp1_param_passing.cpp -o exp1_param_passing
```

- **参数逐个解释**：
  - `-std=c++20`：启用 C++20 标准。
  - `-Wall -Wextra -Wpedantic`：开启完整编译警告集合。
  - `-o exp1_param_passing`：指定生成的可执行文件名称。

#### 步骤 3：运行实验 1

```bash
./exp1_param_passing
```

- **预期终端输出（十六进制地址每次运行不同）**：

```text
  caller &words = 0x7ffd4c2a1b30
  param  &words = 0x7ffd4c2a1b30
  same object?  = true
Total chars = 15
Doubled     = 2, 6, 10
```

`caller &words` 与 `param &words` 内存地址一模一样（`same object? = true`），证明 `const std::vector<std::string>&` 直接借用了原对象，没有任何副本诞生。

---

### 实验 2：用探针类亲眼观测 NRVO 零拷贝与 `std::move` 反优化

将以下 **29 行**代码保存为 `exp2_nrvo_tracer.cpp`：

```cpp
// [文件名称] exp2_nrvo_tracer.cpp
#include <iostream>
#include <utility>
#include <vector>

struct Tracer {
    int copies{};
    int moves{};
    std::vector<int> data;

    Tracer() = default;
    Tracer(const Tracer& o) : copies(o.copies + 1), moves(o.moves), data(o.data) {
        std::cout << "  [Tracer] Copy ctor!\n";
    }
    Tracer(Tracer&& o) noexcept : copies(o.copies), moves(o.moves + 1), data(std::move(o.data)) {
        std::cout << "  [Tracer] Move ctor!\n";
    }
};

Tracer make_squares(int n) {
    Tracer out;
    for (int i{1}; i <= n; ++i) {
        out.data.push_back(i * i);
    }
    return out;  // 触发 NRVO：直接构造在调用方 seq 所在栈槽位
}

int main() {
    std::cout << "Calling make_squares(4):\n";
    Tracer seq = make_squares(4);
    std::cout << "Result -> size=" << seq.data.size()
              << ", copies=" << seq.copies << ", moves=" << seq.moves << '\n';
    return 0;
}
```

#### 步骤 4：编译实验 2

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic exp2_nrvo_tracer.cpp -o exp2_nrvo_tracer
```

#### 步骤 5：运行实验 2

```bash
./exp2_nrvo_tracer
```

- **预期终端输出**：

```text
Calling make_squares(4):
Result -> size=4, copies=0, moves=0
```

注意既没有打印 `[Tracer] Copy ctor!`，也没有打印 `[Tracer] Move ctor!`，`copies=0, moves=0` 铁证了 NRVO 原地构造！

- **动手改一行观察反优化**：把第 24 行 `return out;` 改成 `return std::move(out);` 再重新执行步骤 4 和步骤 5。你会看到编译器立刻发出 `-Wpessimizing-move` 警告，且输出变成 `[Tracer] Move ctor!` 与 `moves=1`——写 `std::move` 反而帮倒忙多了一次移动构造！

---

### 实验 3：用 AddressSanitizer (ASan) 现场抓获悬空引用

将以下 **17 行**危险演示代码保存为 `exp3_dangling_asan.cpp`（注意：此程序**故意包含悬空引用 UB**，仅用于学习诊断工具）：

```cpp
// [文件名称] exp3_dangling_asan.cpp
#include <iostream>

// 故意制造悬空引用：禁止编译器直接内联消除栈帧，以模拟真实跨模块调用
__attribute__((noinline))
const int& bad_ref() {
    int local{42};
    return local;  // 致命错误：返回局部栈变量引用！
}

int main() {
    const int& r = bad_ref();  // r 此时已指向已释放的废墟栈内存
    std::cout << "Dangling value = " << r << '\n';
    return 0;
}
```

#### 步骤 6：挂载 AddressSanitizer 编译实验 3

```bash
g++ -std=c++20 -O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined exp3_dangling_asan.cpp -o exp3_dangling_asan
```

- **参数逐个解释**：
  - `-O1 -g`：开启轻度优化并保留源码行号调试符号，让报错信息精确到具体哪一行。
  - `-fno-omit-frame-pointer`：保留栈帧基址指针，确保运行时能够完整打印调用栈。
  - `-fsanitize=address,undefined`：同时注入地址消毒剂（ASan）和未定义行为消毒剂（UBSan）检查代码。

- **编译期警告怎么看**：GCC 在编译时就已经能看出局部返回问题，发出 `warning: reference to local variable 'local' returned [-Wreturn-local-addr]`。

#### 步骤 7：开启栈返回后使用检测并运行实验 3

```bash
ASAN_OPTIONS=detect_stack_use_after_return=1 ./exp3_dangling_asan
```

- **环境变量解释**：`ASAN_OPTIONS=detect_stack_use_after_return=1` 告诉 ASan 运行时启用“伪栈帧隔离（Fake Stack）”机制，一旦函数返回就立刻把它的局部栈区标为有毒（Poisoned）状态，谁再解引用立刻抓现行。
- **预期报错关键字段解读**（GCC/Clang 下输出如下，若编译器直接把 `bad_ref` 置为返回 `0` 则会报 `SEGV on unknown address 0x000000000000`）：

```text
==12345==ERROR: AddressSanitizer: stack-use-after-return on address 0x7f...
READ of size 4 at 0x7f... thread T0
    #0 0x... in main exp3_dangling_asan.cpp:13
```

无论捕获到 `stack-use-after-return` 还是空地址段错误 `SEGV`，都说明你在上线前就靠编译器警告 + ASan 拦截了一场致命的内存崩坏。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：返回局部变量的引用（经典悬空引用 UB）

```cpp
// ❌ 错误写法：msg 在函数结束瞬间析构并释放栈内存，返回的引用立刻悬空
const std::string& build_greeting(const std::string& user) {
    std::string msg = "Hello, " + user;
    return msg;
}

// ✅ 正确写法：直接按值返回 std::string，依赖 NRVO / 隐式移动实现零深拷贝
std::string build_greeting(const std::string& user) {
    std::string msg = "Hello, " + user;
    return msg;
}
```

- **排雷说明**：绝对不要用“加 `const`”或“怕拷贝”作借口返回局部对象引用。现代 C++ 按值返回局部容器和字符串既安全又快。

### 4.2 踩坑 2：返回传入临时实参的引用（跨函数悬空陷阱）

```cpp
// ❌ 错误写法：3 和 5 产生的临时 int 在分号处销毁，r 变成悬空引用
const int& max_ref(const int& a, const int& b) {
    return (a > b) ? a : b;
}
const int& r = max_ref(3, 5); // 分号一过，r 指向的临时对象已死！

// ✅ 正确写法：对于内置小类型或可能传入临时量的场景，直接按值返回
int max_val(int a, int b) {
    return (a > b) ? a : b;
}
```

- **排雷说明**：`const T&` 延长临时对象生命期的规则**不会穿透函数调用边界**。只要函数可能收到字面量或临时表达式，就不要返回形参的引用。

### 4.3 踩坑 3：在 `return` 中画蛇添足写 `std::move` 阻断 NRVO

```cpp
// ❌ 错误写法：破坏了 NRVO 的前置条件，强制降级为一次移动构造（无移动构造时甚至退化成深拷贝）
std::vector<int> make_data() {
    std::vector<int> res(1000, 42);
    return std::move(res);
}

// ✅ 正确写法：直接写 return 局部变量名，首选 0 拷贝 0 移动，兜底自动隐式移动
std::vector<int> make_data() {
    std::vector<int> res(1000, 42);
    return res;
}
```

- **排雷说明**：记住一条简单规则——只要 `return` 后面直接是一个本函数内定义的局部非引用变量，永远不要在它外面套 `std::move(...)`。

---

## 五、自测与面试追问

1. 下面两行代码能通过编译吗？运行时会发生什么？
   ```cpp
   const int& pick(const int& a, const int& b) { return (a > b) ? a : b; }
   const int& r = pick(3, 5);
   ```
2. 为什么 `void print(std::string& s)` 不能用 `print("hello");` 调用，而改成 `const std::string&` 就可以？
3. 为什么说在 64 位系统下对 `int` 使用 `const int&` 传参反而比直接按值传 `int` 更慢？

> [!tip]- 💡 点击查看解析
> 1. **编译通过，但构成致命悬空引用 UB**：字面量 `3` 和 `5` 会各自隐式生成两个临时 `int` 对象，它们的生命周期仅限于 `pick(3, 5)` 所在的这一条完整语句内。虽然 `r` 是 `const int&`，但 C++ 规定“生命周期延长不穿透函数返回边界”，分号一结束两个临时对象全部销毁，`r` 立刻悬空。正确写法是按值返回 `int`。
> 2. **左值与右值的引用绑定规则**：字面量 `"hello"` 的类型是 `const char[6]`，传给 `std::string` 形参时会先隐式构造出一个**临时 `std::string` 右值**。C++ 禁止非常量左值引用 `T&` 绑定临时右值（因为修改一个立刻销毁的临时对象毫无意义且极易出错），而只读的 `const T&` 允许绑定临时右值。如果纯只读访问，现代 C++ 更推荐直接按值传 `std::string_view`。
> 3. **CPU 寄存器直传 vs 内存间接寻址**：在 x86-64 ABI 下，4 字节 `int` 直接放进 CPU 通用寄存器传递给被调函数，函数内零访存；而 `const int&` 底层被迫传递 8 字节内存地址，函数每次读取都需要做一次内存解引用加载，而且由于指针别名（Pointer Aliasing）的顾虑，编译器不敢把该值一直缓存在寄存器里。

---

## 六、本课通关打卡

- [ ] 牢记函数传参三选一法则（$\le 16$B 廉价类型按值传、只读大对象 `const T&`、原地修改 `T&`）。
- [ ] 在 `~/cs-lab/cpp-06` 分步跑通 `exp1`、`exp2`、`exp3`，亲眼验证 `copies=0, moves=0` 的 NRVO 效果，并用 ASan 捕获悬空引用报错。
- [ ] 能在日常 Code Review 中一眼揪出“返回局部引用”、“返回临时实参引用”以及 `return std::move(local)` 反优化。

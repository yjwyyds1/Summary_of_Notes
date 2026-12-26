---
id: CPP-29
title: 临时对象延长与 RVO/NRVO 必消拷贝
aliases:
  - CPP-29
  - RVO
  - NRVO
  - 返回值优化
  - 拷贝消除
  - 临时对象生命周期延长
module: 02_现代C++从零到工业级实战 / 04_智能指针与现代内存模型
source_books:
  - "《C++17 - The Complete Guide》Ch.13"
  - "《Effective Modern C++》Item 25"
  - "《Inside The C++ Object Model》Ch.2.3"
prerequisites:
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-17_析构拷贝控制与三五零法则]]"
  - "[[CPP-18_左右值分类移动构造与std_move真相]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - cpp17
  - rvo
  - nrvo
  - copy-elision
  - lifetime-extension
  - interview-high-freq
---

# CPP-29：临时对象寿命延长与 RVO/NRVO 拷贝消除

> [!abstract] 本课定位
> - **核心目标**：掌握 C++17 强制拷贝消除（URVO）与可选具名返回值优化（NRVO）的本质区别、为什么 `return std::move(local);` 反而会破坏 NRVO、NRVO 容易失效的 4 种写法，以及临时对象绑定 `const T&` `T&&` 延长寿命的全部合法与失效边界（含 `string_view` 悬空大坑）。
> - **先修**：[[CPP-11_四大存储期与vector扩容引用失效]] · [[CPP-17_析构拷贝控制与三五零法则]] · [[CPP-18_左右值分类移动构造与std_move真相]]。
> - **本课暂不展开**：复杂值类别（glvalue xvalue prvalue）完整形式化分类。
> - **上一课**：[[CPP-28_weak_ptr破除循环引用与弱引用缓存]] ｜ **下一课**：[[CPP-30_类模板特化偏特化与非类型模板参数]]

---

## 一、返回大对象该不该“返回局部引用”？

**绝对不行！** 返回局部变量的引用会产生确定的悬空引用（UB）。现代 C++ 中，**直接按值返回**通常是既安全又零拷贝的标准做法，这背后靠的是 **RVO/NRVO** 和 **C++17 强制拷贝消除**。

| 返回写法 | 机制名称 | C++14 及以前 | C++17 / C++20 规则 |
| :--- | :--- | :--- | :--- |
| `return Ticket{7};` | URVO（无名纯右值） | 可选优化（仍须拷贝/移动构造可访问） | **强制消除**（删除拷贝和移动也能编译！） |
| `return local;` | NRVO（具名局部变量） | 可选优化 | **仍是可选优化**（须保留移动或拷贝构造） |
| `return std::move(local);` | 显式转亡值 | 阻止 NRVO，降级为移动 | **阻止 NRVO**，触发 `-Wpessimizing-move` 警告 |
| `return cond ? a : b;` | 三目表达式 | 通常阻断 NRVO | 通常阻断 NRVO，降级移动或拷贝 |

---

## 二、C++17 强制拷贝消除（URVO）：纯右值是“初始化配方”

C++17 重新定义了纯右值（prvalue）语义：它不再代表一个“先建好再搬走的临时对象”，而是一份**“直接在调用方内存槽位里构造对象的配方”**。

```cpp
#include <cassert> // assert

struct NonMovable {
    int id;
    explicit NonMovable(int n) : id(n) {}
    NonMovable(const NonMovable&) = delete; // 删除拷贝构造
    NonMovable(NonMovable&&) = delete;      // 删除移动构造
};

NonMovable make_ticket() {
    return NonMovable{7}; // C++17+ 直接在调用方槽位原地构造，0 拷贝 0 移动
}

int main() {
    NonMovable t = make_ticket(); // 在 C++14 下会编译失败！
    assert(t.id == 7);
    return 0;
}
```

**版本边界提醒**：
- 切到 `-std=c++14` 会因找不到拷贝或移动构造而编译报错。
- 即使在 C++17/20 下，`NonMovable` 的**析构函数仍必须可访问且未删除**。
- `-fno-elide-constructors`（GCC Clang 编译开关）可以关闭**可选 NRVO** 来观察后备移动路径，但在 C++17+ 下**不会取消强制 URVO**。

---

## 三、NRVO 与经典负优化：`return std::move(local);`

函数先声明局部变量再返回时，涉及 **NRVO（Named Return Value Optimization）**。虽然它仍是可选优化，但主流编译器在常见单出口路径下几乎都会启用它。

```cpp
#include <iostream> // std::cout
#include <string>   // std::string
#include <utility>  // std::move

struct Probe {
    std::string tag;
    explicit Probe(std::string t) : tag(std::move(t)) {
        std::cout << "  [Ctor] " << tag << " @ " << this << '\n';
    }
    Probe(const Probe& o) : tag(o.tag) { std::cout << "  [Copy] " << tag << '\n'; }
    Probe(Probe&& o) noexcept : tag(std::move(o.tag)) {
        std::cout << "  [Move] " << tag << " @ " << this << '\n';
    }
    ~Probe() { std::cout << "  [Dtor] " << tag << " @ " << this << '\n'; }
};

// ✅ 正解：直接返回局部变量名，触发 NRVO（地址完全重合，仅 1 次 Ctor + 1 次 Dtor）
Probe good_nrvo() {
    Probe p("Good");
    return p;
}

// ❌ 反例：画蛇添足，表达式不再是单纯局部对象名，亲手扼杀 NRVO！
// 在 -Wall 下 GCC/Clang 会报 warning: -Wpessimizing-move
Probe bad_move() {
    Probe p("Bad");
    return std::move(p); // 多出 1 次 Move 和 1 次空对象 Dtor！
}

int main() {
    Probe a = good_nrvo();
    Probe b = bad_move();
    (void)a; (void)b;
    return 0;
}
```

**即使 NRVO 没能触发**，标准也规定编译器在 `return p;` 中会自动把 `p` 当作右值优先匹配移动构造（隐式移动）。所以**返回普通局部变量时，永远不要手写 `std::move(p)`！**

### 容易让 NRVO 失效的 4 种写法

1. **多出口返回不同局部变量**：`if (flag) return a; else return b;`（编译器难以提前把两个变量映射到同一槽位）。
2. **返回函数形参**：`return param;`（形参由调用方栈帧/寄存器决定，不适用 NRVO，但按值形参会尝试隐式移动）。
3. **显式写 `return std::move(local);`**。
4. **用三目运算符包装**：`return flag ? a : b;`。

> [!note] 什么时候才应该在 `return` 里写 `std::move`？
> 例如返回**局部对象的某个成员** `return std::move(local.data);`，或者返回按值传入的右值引用形参 `return std::move(rval_param);`（这些情况本来就无法触发 NRVO，显式 `std::move` 才有意义）。

---

## 四、临时对象寿命延长与 3 大悬空陷阱

正常情况下，无名临时对象在**包含它的完整表达式末尾（分号处）**立刻析构。如果**直接**将它绑定到局部 `const T&` 或 `T&&` 引用上，它的寿命会延长到该引用离开作用域为止：

```cpp
#include <iostream> // std::cout
#include <string>   // std::string

int main() {
    {
        // 直接绑定：临时 string 寿命延长到当前 } 结束，T&& 还支持就地修改
        std::string&& ext = std::string("temp");
        ext += "_ok";
        std::cout << ext << '\n';
    } // 此处才析构
    return 0;
}
```

### 笔试超高频：不会延长寿命的 3 种悬空陷阱！

1. **跨函数接力不延寿**：
   ```cpp
   const std::string& pass(const std::string& r) { return r; }
   // ❌ 临时 string 在分号处销毁！second 引用不会接力延寿
   const std::string& bad = pass(std::string("boom"));
   ```
2. **`std::string_view` / `std::span` 借用视图不延寿**：
   ```cpp
   // ❌ string_view 只是普通结构体（指针 + 长度），分号处临时 string 立刻析构！
   std::string_view sv = std::string("boom");
   ```
3. **范围 `for` 链式临时对象悬空**：
   `for (char c : get_obj().make_temp_str())` 在 C++20 中，内层链式返回的中间临时宿主对象 `get_obj()` 会在进入循环前提前析构（C++23 才修复此问题）；**C++20 安全写法**是用范围 `for` 初始化语句先接住宿主：`for (auto obj = get_obj(); char c : obj.str())`。

---

## 五、记忆锚点速记卡

- **URVO（C++17+）**：`return T{...};` 强制消除拷贝/移动，删除拷贝与移动构造也能返回。
- **NRVO**：`return local;` 仍可选，须留合法后备移动/拷贝构造；**绝不写 `return std::move(local);`**。
- **寿命延长**：仅限直接绑定局部 `const T&` `T&&`；**跨函数返回引用、`string_view`、C++20 链式范围 `for` 宿主均不延寿**。

更多值类别与移动语义见 [[CPP-18_左右值分类移动构造与std_move真相]]（官方参考：[copy elision](https://en.cppreference.com/w/cpp/language/copy_elision)）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 什么是 RVO 和 NRVO？C++17 对返回值优化做了什么关键改变？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> RVO（URVO）针对返回无名临时纯右值 `return T{...};`，NRVO 针对返回具名局部变量 `return local;`。C++17 起满足条件的纯右值返回变成**强制拷贝消除**（纯右值被定义为直接初始化目标的配方，不再需要拷贝/移动构造存在）。NRVO 在 C++17 和 C++20 中**仍是可选优化**。

### 2. [基础必答] 为什么不要写 `return std::move(local);`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 返回局部对象时直接写 `return local;` 既允许 NRVO（零拷贝零移动），即使未触发 NRVO 也会隐式按右值优先移动。强加 `std::move` 会让表达式不再是局部对象名，破坏 NRVO 资格并多出一次移动构造和空对象析构（`-Wall` 下报 `-Wpessimizing-move`）。

### 3. [易混辨析] 哪些常见写法会导致 NRVO 失效？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 多条路径返回不同的局部变量（`if/else`）、返回函数形参、显式 `return std::move(local);`、以及用三目运算符 `cond ? a : b` 包装返回。

### 4. [高频踩坑] `const T&` 绑定临时对象延长寿命有哪些常见失效边界？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 寿命延长不会跨函数返回接力（`const auto& r = pass(make_tmp());` 会悬空）；`std::string_view` 等普通借用视图类不触发延长（分号处即悬空）；C++20 下链式范围 `for` 的中间临时宿主不会延长到循环结束（可用范围 `for` 初始化语句先接住宿主）。

### 5. [机制追问] 类同时删除了拷贝构造和移动构造，在 C++17 下还能按值返回吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 只有直接返回同类型纯右值 `return NonMovable{7};` 时可以（强制拷贝消除），且析构函数仍须可访问未删除。若是先建具名变量 `NonMovable x{7}; return x;`，因 NRVO 仍属可选，编译器要求后备移动/拷贝构造存在，会编译失败。

### 6. [编译理解] 加上 `-fno-elide-constructors` 后，所有拷贝消除都会消失吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不会。在 `-std=c++17` 及以上模式下，该开关只能关闭可选的 NRVO 帮助观察后备移动路径，**不会取消 C++17 强制纯右值拷贝消除（URVO）**。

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

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-28_weak_ptr破除循环引用与弱引用缓存]]
- **下一课**　[[CPP-30_类模板特化偏特化与非类型模板参数]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CPP-10
title: 指针、引用与 const 三层只读边界
aliases:
  - CPP-10
  - 指针引用与const三层只读边界
  - 顶层const与底层const
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "LearnCpp.com Ch.12.7-12.10 (Pointers, Null Pointers, and Const)"
  - "C++ Primer (5th Ed) Ch.2.3-2.4 Compound Types & const Qualifier"
  - "A Tour of C++ (3rd Ed) Ch.1.7 Pointers, Arrays, and References"
prerequisites:
  - "[[CPP-06_函数传参值与引用及悬空引用灾难]]"
  - "[[CPP-09_struct打包enum_class与结构化绑定]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - pointers
  - references
  - const-correctness
---

# CPP-10：指针、引用与 `const` 三层只读边界

> [!abstract] 本课定位
> - **核心目标**：用“房间与纸条”直觉彻底打通指针与引用的全部语义差别，熟练掌握 **三层 `const`（顶层 `const` vs 底层 `const`）**、**成员函数末尾 `const`**、**`nullptr` vs `NULL` vs `0`**、**`const_cast` 合法边界**、**`int**` 为何不能转 `const int**`**，以及可失败查找接口的设计与防悬空意识。
> - **先修**：[[CPP-06_函数传参值与引用及悬空引用灾难]] · [[CPP-09_struct打包enum_class与结构化绑定]]
> - **上一课**：[[CPP-09_struct打包enum_class与结构化绑定]] ｜ **下一课**：[[CPP-11_四大存储期与vector扩容引用失效]]

---

## 一、同一个 `*` 和 `&`，声明和表达式里意思完全不同

把变量 `x` 想象成**一间房间**：

- **表达式中的 `&x`**：**查门牌号**（取 `x` 的内存地址）。
- **声明中的 `int* p{&x}`**：**写门牌号的纸条**（`p` 是独立变量，有自己内存，存放地址）。
- **表达式中的 `*p` / `p->price`**：**按门牌号找到房间并读写**（`p->price` 就是 `(*p).price` 的简写）。
- **声明中的 `int& r{x}`**：**给房间起外号**（不是新房间，`&r == &x`，终身绑定不能改指）。

### 指针 vs 引用 核心对照

| 对比维度 | 裸指针 `T*` | 引用 `T&` |
| --- | --- | --- |
| 能否为空 | 可以（一律用 `nullptr`） | 不可以 |
| 能否不初始化 | 语法允许但产生野指针 | 编译报错，必须初始化 |
| `=` 赋值与 `++` | `p = &b;` 改指向；`p++` 跳 `sizeof(T)` 字节 | `r = b;` 把 `b` 的值写入原对象；`r++` 原对象值加 1 |
| 所有权语义 | **本身不表达所有权** | 借用语义，不延长被引用对象寿命 |

### P025

> [!note]- 可选补充（P025）：重绑定指针 vs 给引用赋值
> ```cpp
> #include <cassert> // 提供 assert
>
> int main() {
>     int a{1}, b{2};
>     int& r{a};   // 终身绑定 a
>     int* p{&a};  // 暂时指向 a
>
>     r = b;       // 本质是 a = b，r 依然是 a 的别名（&r == &a）！
>     p = &b;      // 只有指针真正改变了指向
>     *p = 8;      // 改的是 b，a 保持 2
>     assert(&r == &a && a == 2 && b == 8);
> }
> ```

---

## 二、可失败查找接口：返回指针的契约与隐蔽陷阱

想在 `vector` 里找一条记录并在命中时修改它：按值返回改不到原件，返回引用不好表达“找不到”，这时**返回 `Tick*`** 最直接：找到返回元素地址，找不到返回 `nullptr`。

```cpp
#include <cassert> // 提供 assert
#include <vector>  // 提供 std::vector

struct Tick {
    int id;
    int price;
};

Tick* find_tick(std::vector<Tick>& rows, int id) {
    // 关键：循环变量必须是 auto&，绑定到容器原元素！
    // 若误写成 auto row（按值拷贝），返回 &row 会直接变成悬空指针！
    for (auto& row : rows) {
        if (row.id == id) {
            return &row;
        }
    }
    return nullptr; // 未找到
}

int main() {
    std::vector<Tick> rows{{1, 105}, {2, 106}};
    Tick* p = find_tick(rows, 2);
    assert(p != nullptr);

    Tick* q = p;      // 复制指针只是复制“同一张门牌号”
    q->price = 108;   // 通过 q 修改，p 和 rows[1] 都会看到 108
    p = nullptr;      // 只擦空了 p 自己这张纸条，没有销毁对象，也没有清空 q！

    assert(rows[1].price == 108 && q == &rows[1]);
    assert(find_tick(rows, 9) == nullptr);
    return 0;
}
```

**为什么“判空”拦不住悬空？**
`p != nullptr` 只保证纸条上写着一个非零门牌号，不保证房间还在。只要 `rows` 发生扩容、擦除或销毁，旧指针虽然仍非空，解引用已是 UB。跨结构修改请保存**业务 ID**，下次重新查。

**函数参数 `void clear_ptr(Tick* p)` 里写 `p = nullptr;` 为什么改不到调用方指针？**
因为形参 `p` 是指针的**副本**。想改外部指针本身，要么返回新指针让调用方赋值，要么传 `Tick*& p`（指针引用）。

### P033

> [!note]- 可选补充（P033）：裸指针 + 长度契约（指针范围的旧写法）
> 数组传给裸指针参数后会退化丢长度，必须同时传入长度并约定 `nullptr` 配 `0` 的含义（C++20 推荐直接用 [[CPP-13_std_span连续内存视图与读写边界]] 的 `std::span`）：
> ```cpp
> #include <cassert> // 提供 assert
> #include <cstddef> // 提供 std::size_t
>
> int sum_range(const int* p, std::size_t n) {
>     int s{0};
>     for (std::size_t i{0}; i < n; ++i) {
>         s += p[i];
>     }
>     return s;
> }
>
> int main() {
>     int a[]{3, 4};
>     assert(sum_range(a, 2) == 7 && sum_range(nullptr, 0) == 0);
> }
> ```
> 更严谨的接口还应拒绝 `p == nullptr && n > 0` 的非法组合。

---

## 三、`const` 三层只读边界：顶层 vs 底层（面试必考）

记住唯一口诀：**以 `*` 为界从右往左读**（`const` 修饰它左边的东西；左边没东西就修饰右边，所以 `const int*` 与 `int const*` 完全等价）：

```mermaid
flowchart TD
    A["以 * 为分界读 const"] --> B["const int* p（底层 const）"]
    B --> B1["*p 只读（禁经 p 改值）；p 可改指向"]
    A --> C["int* const p（顶层 const）"]
    C --> C1["p 自身只读（禁换指向）；*p 可改"]
    A --> D["const int* const p（双层锁死）"]
    D --> D1["p 与 *p 均不可改"]
```

```cpp
#include <iostream> // 提供 std::cout

// 现代 C++ 中裸指针的合理用途：允许传 nullptr 的可选只读借用
void inspect(const int* ptr) {
    if (ptr == nullptr) {
        std::cout << "nullptr safely skipped\n";
        return;
    }
    // *ptr = 999; // 错误：底层 const 禁止通过 ptr 修改目标
    std::cout << "value=" << *ptr << '\n';
}

int main() {
    int x{100}, y{200};

    const int* p_to_const{&x};  // 底层 const：可换指向，禁改 *p
    p_to_const = &y;            // 合法

    int* const const_p{&x};     // 顶层 const：必初始化，禁换指向，可改 *p
    *const_p = 300;             // 合法，x 变为 300
    // const_p = &y;            // 错误：pointer 自身是 read-only

    const int* const locked{&y}; // 双层锁死
    std::cout << *p_to_const << ' ' << *const_p << ' ' << *locked << '\n'; // 200 300 200

    inspect(nullptr);
    inspect(&x); // 权限收紧：int* 自动隐式转为 const int*
    return 0;
}
```

### 三个必考 `const` 规则

1. **权限只准收紧，不准放宽**：`int*` 可以隐式转 `const int*`；反过来 `const int*` 不能隐式转 `int*`。拷贝/传参时**顶层 `const` 可忽略，底层 `const` 不可丢弃**。
2. **为什么 `int**` 不能隐式转成 `const int**`？（进阶加分题）
   如果允许，就可以先建一个 `const int c = 1; int* p = nullptr; const int** pp = &p; *pp = &c;`（合法！），结果普通指针 `p` 悄悄指向了常量 `c`，接着写 `*p = 2;` 就**不用 `const_cast` 直接改写了真常量**！所以 C++ 标准禁止这一转换（只允许两边都加 `const` 变成 `const int* const*`）。
3. **成员函数末尾的 `const`**：修饰的是隐式形参 `this` 指针（从 `T* const this` 变为 `const T* const this`）。`const` 对象只能调用 `const` 成员函数；在 `const` 成员函数内不能修改非 `mutable` 成员。**易错**：如果 `const` 成员函数错误返回了非 `const` 的 `int&` 成员引用，仍会打破只读封装！

---

## 四、`nullptr` vs `NULL` vs `0` 与 `const_cast` 红线

### 1. 为什么现代 C++ 一律用 `nullptr`？

`nullptr`（C++11 起，类型 `std::nullptr_t` 定义于 `<cstddef>`）**只能隐式转为任意指针，绝不会匹配整型重载**。而 C++ 里 `NULL` 通常被定义为整数 `0`，遇到重载直接翻车：

```cpp
#include <iostream> // 提供 std::cout

void f(int)  { std::cout << "matched int\n"; }
void f(int*) { std::cout << "matched int*\n"; }

int main() {
    f(0);        // matched int（字面量 0 是 int）
    f(nullptr);  // matched int*（精确匹配指针）
    // f(NULL);  // 错误：ambiguous（二义性编译错误）或误命中 int 重载
    return 0;
}
```

### 2. `const_cast` 什么时候合法，什么时候是 UB？

- **UB 禁区**：对一个**原本就定义为 `const`** 的对象用 `const_cast` 去 `const` 后强行写入是 **未定义行为**（可能被放进只读段 `.rodata` 触发段错误，或编译期直接内联折叠导致读到旧值）。
- **唯一合法写入场景**：原对象**本身不是 `const`**，只是中途经过了一层 `const T*` 或 `const T&` 借用路径（常见于对接缺少 `const` 修饰的历史 C API）。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 如何快速区分 `const int* p`、`int* const p`、`const int* const p`？什么是顶层/底层 `const`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 以 `*` 为界从右向左读：`const int* p`（等价 `int const* p`）是底层 `const`，值只读、指针可改指向；`int* const p` 是顶层 `const`，指针本身不可改指向、值可改；`const int* const p` 两者皆只读。
> - 顶层 `const` 指对象本身不可改，拷贝时可忽略；底层 `const` 指所指对象不可经该路径改，转换时不可丢弃。

### 2. [易混辨析] 成员函数末尾的 `const` 修饰了什么？`const` 对象能调非 `const` 成员函数吗？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 修饰隐式参数 `this`（变为 `const T* const this`）。
> - 不能。`const` 对象地址是 `const T*`，无法隐式绑定给非 `const` 成员函数的 `T* this`。

### 3. [基础必答] 为什么现代 C++ 规定使用 `nullptr` 而不是 `NULL` 或 `0`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - `nullptr` 有独立类型 `std::nullptr_t`（`<cstddef>`），可转任意指针但绝不匹配整数重载；`NULL` 通常定义为 `0`（整型），会引起重载歧义或模板 `auto` 误推成整型。

### 4. [易混辨析] 指针执行 `p++` 和引用执行 `r++` 分别发生了什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - `p++` 是指针算术，地址向后移动 `sizeof(*p)` 字节。
> - `r++` 直接把被引用对象的值加 `1`，绑定关系不变。

### 5. [机制追问] 为什么用 `const_cast` 去掉真 `const` 对象的只读属性并修改会 UB？什么时候才合法？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 真 `const` 对象可能放在只读内存段 `.rodata` 或被编译器常量折叠，强写会崩溃或读值矛盾。
> - 仅当原对象本身**非 `const`**，只是通过 `const` 指针或引用借用时，去 `const` 写入才合法。

### 6. [面试进阶] 为什么 `int**` 不能隐式转换为 `const int**`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 若允许，就能把 `const int*`（指向真常量 `c`）经 `const int**` 写入原本非 `const` 的 `int* p`，随后通过 `*p = 2;` 绕过 `const` 篡改常量 `c`。只允许 `int**` 转为 `const int* const*`。

### 7. [笔试必考] 函数内 `void reset(int* p) { p = nullptr; }` 能否把调用方的指针置空？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> - 不能。形参 `p` 是指针的值副本，置空只改局部变量。想改调用方指针本身，应返回 `nullptr` 让调用方赋值，或把形参写成 `int*& p`。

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

---

## 学习记录

- [ ] 能用从右向左读法 1 秒拆解三层 `const`，并能讲清 `int**` 为何不能转 `const int**`。
- [ ] 彻底弃用 `NULL` 改用 `nullptr`，分清 `p++` 与 `r++`、`T*` 与 `T*&`。
- [ ] 记住判空 `p != nullptr` 不能防悬空，范围 `for` 取地址返回前确认写的是 `auto&`。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-09_struct打包enum_class与结构化绑定]]
- **下一课**　[[CPP-11_四大存储期与vector扩容引用失效]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

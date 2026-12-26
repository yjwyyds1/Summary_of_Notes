---
id: CPP-22
title: 纯虚接口类与对象切片内存截断防御
aliases:
  - CPP-22
  - 纯虚函数
  - 抽象类
  - 对象切片
  - Object Slicing
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 7, 20, 34"
  - "《C++ Core Guidelines》C.67, C.121"
  - "《Inside The C++ Object Model》Ch.4"
prerequisites:
  - "[[CPP-20_继承vs组合override_final与名字隐藏]]"
  - "[[CPP-21_虚函数表vtable与vptr内存布局]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - abstract-class
  - pure-virtual
  - object-slicing
  - interview-high-freq
---

# CPP-22：纯虚接口类与对象切片内存截断防御

> [!abstract] 本课定位
> - **核心目标**：掌握**纯虚函数与抽象类**（含“编译过链接挂”的纯虚析构陷阱与纯虚默认实现）、彻底攻克**对象切片（Object Slicing）**的成因与 **C.67 防御三件套**（禁拷贝 + `clone()` + 智能指针容器），并理清**多重继承多 `vptr` / `this` 偏移调整**与**菱形虚继承**的核心原理。
> - **先修**：[[CPP-20_继承vs组合override_final与名字隐藏]] · [[CPP-21_虚函数表vtable与vptr内存布局]]
> - **课程地图**：[模块 README](<../README.md>) ｜ **上一课**：[[CPP-21_虚函数表vtable与vptr内存布局]] ｜ **下一课**：[[CPP-23_四种显式类型转换与RTTI边界]]

---

## 一、纯虚函数与抽象类（接口契约）

在基类虚函数末尾写 `= 0` 即为**纯虚函数**。包含至少一个未覆盖纯虚函数的类称为**抽象类**：
- **不能**直接实例化对象（`Rule r;` 直接编译报错）。
- **可以**定义指针、引用或 `std::unique_ptr<Rule>`（`<memory>`）。
- **可以**有成员变量、普通成员函数、以及 `protected` 构造函数（供派生类初始化复用）。
- 派生类只有重写**全部**纯虚函数后才能成为具体类。

### 两个最常考的“反直觉”细节

1. **普通纯虚函数允许有类外函数体**（不能写在类内 `= 0 { ... }`）：类依然是抽象类，派生类仍必须显式重写，但可在覆盖体内写 `Base::draw();` 主动复用默认实现。
2. **纯虚析构函数 `virtual ~Marker() = 0;` 必须提供类外定义！**
   如 `inline Marker::~Marker() = default;`。
   原因：派生类析构结束时一定要链式调用基类析构。若漏写定义，单文件加 `-c` 编译生成 `.o` **不会报错**，直到链接阶段才爆 **`undefined reference to Marker::~Marker()`**！

---

## 二、对象切片（Object Slicing）：零警告的静默杀手

把派生类对象**按值**赋给或传给基类对象时（`void f(Base b)` 或 `std::vector<Base>`），编译器只会造一个全新的 `Base` 副本：
1. 派生类新增的成员变量被**齐根切掉**。
2. 新对象的 **`vptr` 被重置为 `Base::vtable`**，多态彻底退化！
3. **最可怕的是**：哪怕开启 `-Wall -Wextra`，大多数编译器对对象切片**零报错、零警告**！

```mermaid
flowchart TD
    D["SliceableDerived d（48B）<br/>[vptr -> Derived] [id=1] [extra='SECRET']"]
    D -->|"按值传参 void f(Base b)"| S["切片发生！新对象 b（16B）<br/>[vptr -> Base] [id=1]（extra 丢失）"]
    D -->|"按引用传参 void f(const Base& b)"| R["完整保留原对象（零拷贝）<br/>vptr 仍指 Derived，extra 完好"]
```

### 多态基类防切片三件套（Core Guidelines C.67）

1. **`public virtual ~IShape() = default;`**：保证经基类指针销毁安全。
2. **禁止拷贝赋值与拷贝构造**：`IShape(const IShape&) = delete; IShape& operator=(const IShape&) = delete;`（或者放到 `protected:`），从源头堵死通过基类引用做“部分赋值切片”。
3. **容器存指针不存值**：用 `std::vector<std::unique_ptr<IShape>>`（或非拥有 `std::array<const Rule*, N>`）；确实需要多态复制时提供虚函数 **`virtual std::unique_ptr<IShape> clone() const = 0;`**。

---

## 三、完整高频实战模板

```cpp
#include <iostream>  // std::cout std::ostream
#include <memory>    // std::unique_ptr std::make_unique
#include <string>    // std::string
#include <vector>    // std::vector

// 纯虚接口类 + C.67 防切片三件套 + 多态流输出惯用法
class IShape {
public:
    virtual ~IShape() = default;
    IShape(const IShape&) = delete;            // C.67：禁止拷贝构造防切片
    IShape& operator=(const IShape&) = delete; // C.67：禁止拷贝赋值防部分赋值

    virtual double area() const = 0;
    virtual std::unique_ptr<IShape> clone() const = 0; // 多态深拷贝标准入口
    virtual void print(std::ostream& os) const = 0;

    // 多态 operator<< 惯用法：隐藏友元转发给虚成员 print()
    friend std::ostream& operator<<(std::ostream& os, const IShape& s) {
        s.print(os);
        return os;
    }

protected:
    IShape() = default; // 允许派生类默认构造，同时阻止外部直接构造
};

class Circle final : public IShape {
    double r_;
public:
    explicit Circle(double r) : r_(r) {}
    double area() const override { return 3.14159 * r_ * r_; }
    std::unique_ptr<IShape> clone() const override { return std::make_unique<Circle>(r_); }
    void print(std::ostream& os) const override { os << "Circle(r=" << r_ << ", area=" << area() << ")"; }
};

class Rect final : public IShape {
    double w_, h_;
public:
    Rect(double w, double h) : w_(w), h_(h) {}
    double area() const override { return w_ * h_; }
    std::unique_ptr<IShape> clone() const override { return std::make_unique<Rect>(w_, h_); }
    void print(std::ostream& os) const override { os << "Rect(" << w_ << "x" << h_ << ", area=" << area() << ")"; }
};

// 纯虚析构必须类外提供定义（否则 -c 编译通过，链接报 undefined reference）
struct Marker {
    virtual ~Marker() = 0;
};
inline Marker::~Marker() = default;

int main() {
    std::vector<std::unique_ptr<IShape>> canvas;
    canvas.push_back(std::make_unique<Circle>(2.0));
    canvas.push_back(std::make_unique<Rect>(3.0, 4.0));
    canvas.push_back(canvas[0]->clone()); // 在不知具体子类时完成多态深拷贝

    // 按 const 引用遍历：零拷贝、零切片
    for (const auto& shape : canvas) {
        std::cout << *shape << '\n';
    }
    // IShape s = *canvas[0]; // 编译期双重拦截：抽象类 + 拷贝构造已删除
    return 0;
}
```

输出：

```text
Circle(r=2, area=12.5664)
Rect(3x4, area=12)
Circle(r=2, area=12.5664)
```

> [!tip] 下行转换提示
> 需要从 `IShape*` `IShape&` 拿具体子类独有接口时使用 `dynamic_cast`（指针失败返 `nullptr`，引用失败抛 `std::bad_cast`，详讲见 [[CPP-23_四种显式类型转换与RTTI边界]]）；若业务代码频繁使用 `dynamic_cast`，往往说明接口缺少合适的虚函数。

---

## 四、多重继承与菱形虚继承（面试核心原理）

### 1. 多重继承下的多 `vptr` 与 `this` 指针调整

当 `Derived` 同时继承两个带虚函数的基类 `Base1` `Base2` 时：
- 在常见 ABI 中，`Derived` 内部会保留**两个 `vptr`**（`Base1` 子对象在偏移 `0`，`Base2` 子对象在非零偏移处）。
- 因此 `Base2* p2 = &d;` 的数值地址**未必等于** `Base1* p1 = &d;`（`static_cast` 会按需加减偏移，`reinterpret_cast` 盲目强转则会指错子对象）。
- 通过 `Base2*` 调用被 `Derived` 重写的虚函数时，编译器会在虚表入口生成跳板代码（thunk），先把 `this` 减回 `Derived` 起点再执行函数体。

### 2. 菱形继承：普通双继承 vs `virtual` 虚继承

面对 `Device` → `Reader` `Writer` → `Duplex` 结构，先问业务问题：修改读端编号时写端是否应受影响？若不应受影响，直接用**组合**保存两个成员；只有要求共享同一份设备身份时，才用**虚继承**：

```mermaid
flowchart TD
    subgraph N["普通继承（两份独立 Device）"]
        ND1["Device(1)"] --> NR["Reader"]
        ND2["Device(2)"] --> NW["Writer"]
        NR --> NDu["Duplex"]
        NW --> NDu
    end
    subgraph V["虚继承（共享同一份 Device）"]
        VD["Device(9)"] --> VR["Reader (virtual)"]
        VD --> VW["Writer (virtual)"]
        VR --> VDu["Duplex"]
        VW --> VDu
    end
```

| 维度 | 普通继承（无 `virtual`） | 虚继承（`L : virtual Root` `R : virtual Root`） |
| --- | --- | --- |
| 公共基类份数 | **2 份**（访问 `d.id` 二义性） | **1 份**（两条路径共享同一地址） |
| 公共基类构造次数 | 2 次 | **1 次** |
| 谁负责初始化虚基类 | 各中间层各自初始化 | **最派生类 `D` 直接初始化**（中间层初始化器在构造 `D` 时被忽略） |
| 左右都重写同一虚函数 `name()` | 歧义 | 即使共享唯一基类，**`Duplex` 仍须自己覆盖**以消除最终覆盖冲突 |

**虚继承构造顺序**：先**虚基类** → 再非虚基类（按声明顺序）→ 最后最派生类；析构严格逆序。注意：`virtual` 写在**基类列表**里控制子对象是否共享，写在**成员函数**前控制动态派发，两者相互独立。

#### 交叉 `dynamic_cast`（cross-cast）与运行期类型检查

```cpp
#include <iostream> // std::cout
#include <typeinfo> // typeid 运行期类型识别

struct Device {
    explicit Device(int n) : id(n) {}
    virtual ~Device() = default; // 虚析构：保证多态删除安全，也让类成为多态类型
    int id;
};

// virtual 出现在基类列表中：若下游再次汇聚，共享同一份 Device 子对象
struct Reader : virtual Device {
    Reader() : Device(1) {} // 单独构造 Reader 时生效；作为 Duplex 基类时被忽略
};

struct Writer : virtual Device {
    Writer() : Device(2) {}
};

struct Duplex : Reader, Writer {
    // 最派生类必须直接初始化虚基类 Device（漏写且无默认构造会直接编译报错）
    Duplex() : Device(9) {}
};

int main() {
    Duplex d;
    Reader* r = &d;
    Writer* w = &d;

    // 比较两条路径是否共享同一基类，必须都先转为 Device* 再比较
    Device* from_reader = r;
    Device* from_writer = w;
    std::cout << "same Device=" << (from_reader == from_writer)
              << " id=" << from_reader->id << '\n'; // 1 9

    // 兄弟接口交叉转换（cross-cast）：r 实际指向 Duplex，可安全转为 Writer*
    std::cout << "cross-cast ok=" << (dynamic_cast<Writer*>(r) == w) << '\n'; // 1
    std::cout << "is Duplex=" << (typeid(*r) == typeid(Duplex)) << '\n';      // 1

    Reader solo; // Reader 自己是最派生类，Device(1) 生效
    Reader* sr = &solo;
    // 指针版失败返回 nullptr；若写引用版 dynamic_cast<Writer&>(*sr) 会抛 std::bad_cast
    std::cout << "solo id=" << solo.id
              << " cross-cast null=" << (dynamic_cast<Writer*>(sr) == nullptr) << '\n'; // 1 1
    return 0;
}
```

- **绝对别用 `reinterpret_cast` 替代 `dynamic_cast`**：前者不做任何运行期检查，也不调整多继承基类偏移，遇到真实类型不符直接 UB。
- **设计提醒**：若共同基类只是无状态的纯虚接口类，通常不需要虚继承；能用组合就尽量别搞复杂菱形继承。

---

## 五、补充专题（P045 P046 P047）

### P045

> [!note]- 可选补充（P045）：按值副本切片 vs 引用保留动态类型
> ```cpp
> #include <cassert>
>
> struct B { virtual int f() const { return 1; } virtual ~B() = default; };
> struct D : B { int f() const override { return 2; } };
>
> int main() {
>     D d;
>     B copy = d;       // 切片！动态类型变为 B
>     const B& ref = d; // 绑定原对象，保留动态类型 D
>     assert(copy.f() == 1 && ref.f() == 2);
> }
> ```

### P046

> [!note]- 可选补充（P046）：多基类接口与偏移调整
> 同一 `Device` 对象转成 `Reader&` 和 `Writer&` 时，合法转换会自动调整子对象偏移，不可假设两个地址数值完全相同。
>
> ```cpp
> #include <cassert>
>
> struct Reader { int read() const { return 4; } };
> struct Writer { int last{0}; void write(int n) { last = n; } };
> struct Device : Reader, Writer {};
>
> int main() {
>     Device d;
>     Reader& r = d;
>     Writer& w = d;
>     w.write(r.read());
>     assert(d.last == 4);
> }
> ```

### P047

> [!note]- 可选补充（P047）：菱形虚继承由最派生类 `D` 初始化共享 `Root`
> ```cpp
> #include <cassert>
>
> struct Root { int id; explicit Root(int n) : id(n) {} };
> struct L : virtual Root { L() : Root(1) {} };
> struct R : virtual Root { R() : Root(2) {} };
> struct D : L, R { D() : Root(9) {} }; // 中间层 Root(1)/Root(2) 被忽略
>
> int main() {
>     D d;
>     Root* a = static_cast<L*>(&d);
>     Root* b = static_cast<R*>(&d);
>     assert(a == b && a->id == 9); // 两条路径同址且值为 9
> }
> ```

---

## 六、记忆锚点速记卡

- **纯虚析构**：`virtual ~M() = 0;` **必须类外定义**，否则 `-c` 编译过、链接期报 `undefined reference`。
- **防切片 C.67**：`public virtual` 析构 + 禁拷贝（`= delete`）+ 容器存 `unique_ptr<Base>` + 需要拷贝就写 `clone()`。
- **多态输出**：`friend operator<<` 转发给虚成员 `print(std::ostream&) const`。
- **多继承 / 菱形**：非首基类指针地址可不为 `0` 偏移（需 thunk 调 `this`）；两条都加 `virtual` 继承才共享唯一虚基类，且由**最派生类**负责初始化。
- **参考**：[class.abstract](https://github.com/cplusplus/draft/blob/n4861/source/classes.tex#L4105)

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] 什么是纯虚函数和抽象类？抽象类能否定义指针 引用或构造函数？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 虚函数声明末尾写 `= 0` 即为纯虚函数；含至少一个未覆盖纯虚函数的类是抽象类。不能直接实例化，但**可以**定义指针、引用和智能指针，也**可以**有 `protected` 构造函数、成员变量和普通成员函数供派生类复用。

### 2. [基础必答] 什么是对象切片（Object Slicing）？如何从根本上防止？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 把派生对象按值传参、返回或存入基类值容器时，只会构造 `Base` 副本：派生新增成员被截断，`vptr` 被重置为 `Base::vtable`（且 `-Wall -Wextra` 常无警告）。防治三件套：传引用或指针、容器存 `std::unique_ptr<Base>`、删除多态基类的拷贝构造与赋值（需要拷贝用 `clone()`）。

### 3. [机制追问] 纯虚函数可以有函数体吗？纯虚析构不写定义为什么“编译过、链接挂”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 可以，但必须写在**类外**（类仍是抽象类，派生类仍须重写，可显式 `Base::f()` 复用）。纯虚析构**必须**有类外定义，因为派生类析构结束一定会链式调基类析构；`-c` 只编译单个 `.o` 时只需签名，直到链接阶段找机器码才报 `undefined reference`。

### 4. [基础必答] 菱形继承有什么问题？虚继承怎么解决、谁初始化虚基类？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 普通菱形继承会产生两份公共基类子对象，导致数据冗余与访问二义性。两条中间路径都用 `virtual` 继承后，最派生对象只共享一份虚基类；构造顺序为**虚基类 → 非虚基类 → 最派生类**，虚基类由**最派生类**直接初始化（中间层初始化器被忽略）。

### 5. [机制追问] 多重继承下对象可以有多个 `vptr` 吗？为何 `Base2*` 与 `Base1*` 地址数值可能不同？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 可以。常见 ABI 中每个多态基类子对象各保留一个 `vptr`，第二基类子对象在完整对象内部偏移不为 `0`，所以合法转换（`static_cast`）会调整地址值；经 `Base2*` 调派生重写函数时，编译器通过跳板代码（thunk）将 `this` 偏移回派生起点。

### 6. [易混辨析] 为什么不能把 `operator<<` 写成虚成员函数？工程里怎么实现多态打印？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `operator<<` 左操作数是 `std::ostream&`，只能写成非成员（常为隐藏友元）函数，不能标 `virtual`。惯用法是在基类提供 `friend operator<<` 转发给虚成员函数 `print(std::ostream&) const`。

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

- [ ] 能讲清纯虚析构“编译过、链接挂”原因及对象切片的截断 + `vptr` 重置机制。
- [ ] 牢记多态基类 C.67 三件套（`public virtual` 析构、禁拷贝、存 `unique_ptr<Base>` + `clone()`）。
- [ ] 掌握多重继承多 `vptr` / `this` 调整以及菱形虚继承由最派生类初始化的原理。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-21_虚函数表vtable与vptr内存布局]]
- **下一课**　[[CPP-23_四种显式类型转换与RTTI边界]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

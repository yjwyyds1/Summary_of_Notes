---
id: CPP-23
title: 四种显式类型转换与 RTTI 边界
aliases:
  - CPP-23
  - static_cast
  - dynamic_cast
  - const_cast
  - reinterpret_cast
  - RTTI
module: 02_现代C++从零到工业级实战 / 03_RAII、面向对象与多态底层机制
source_books:
  - "《Effective C++》Item 27"
  - "《Inside The C++ Object Model》Ch.7"
  - "《C++ Core Guidelines》ES.48, ES.49"
prerequisites:
  - "[[CPP-21_虚函数表vtable与vptr内存布局]]"
  - "[[CPP-22_纯虚接口类与对象切片内存截断防御]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - casting
  - rtti
  - dynamic-cast
  - strict-aliasing
---

# CPP-23：四种显式类型转换与 RTTI 边界

> [!abstract] 🧭 本课定位
> 学完本课，你能精准区分四种 C++ 具名转换与 `std::bit_cast` 的适用边界，彻底告别危险的 C 风格强转 `(T)x`，并从 `vtable[-1]` 看穿 `dynamic_cast` 与 RTTI 的运行期开销。
> - **上一课**：[[CPP-22_纯虚接口类与对象切片内存截断防御]] ｜ **下一课**：[[CPP-24_new_delete_placement_new与malloc区别]]
> - **跨学科联动**：[[CPP-21_虚函数表vtable与vptr内存布局]] · [[CPP-25_内存对齐alignas结构体填充与伪共享]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 痛点一：C 风格强转 `(T)x` 是一把“蒙着眼睛挥舞的大锤”
在 C 语言里，不管你想截断小数 `(int)3.14`、剥离只读属性 `(char*)cstr`，还是把无关内存强行当结构体读 `(TcpConn*)ctx`，全部写成同一个括号 `(T)x`。

这在大型 C++ 工程里非常致命：**C 风格强转会在编译期悄悄退化**。
比如某次重构漏掉了一个头文件 `#include "TcpConn.h"`（只有前向声明），`static_cast<TcpConn*>(base_ptr)` 会立刻编译报错提醒你继承关系未知；而 `(TcpConn*)base_ptr` 却会静默退化成暴力按原地址重解释，上线后直接踩内存崩溃！

### 1.2 痛点二：权限无法最小化，也无法审计
在百万行代码仓库里，如果你想排查“到底哪几处代码在危险地修改只读内存或强转指针”，面对满屏的 `(int)` 和 `(MyClass*)` 根本无从搜起。

**核心直觉**：C++ 把强转拆成 4 个**权限各异、编译器各司其职**的具名操作符（再加上 C++20 的 `std::bit_cast`），让最安全的事走编译期零开销检查，让最危险的事一眼就能被 `grep` 审计出来。

> [!summary] ⚡ 核心结论
> 1. **严禁 C 风格强转 `(T)x`**：工程编译应开启 `-Wold-style-cast`，一律使用四种具名转换表达明确意图。
> 2. **`static_cast` vs `dynamic_cast`**：前者纯编译期计算（零运行开销，多重继承会自动加减常量偏移）；后者依赖 **RTTI（`vtable[-1]` 的 `typeinfo*`）** 在运行期验明真身，指针失败返 `nullptr`，引用失败抛 `std::bad_cast`。
> 3. **`const_cast` 唯一合法边界**：只能用来剥离**原对象本身非 `const`** 的只读视图修饰（如兼容老旧 C 接口）；修改真正定义为 `const` 的对象是 **未定义行为（UB）**。
> 4. **读二进制位模式改用 `std::bit_cast`**：`reinterpret_cast` 只用于指针与 `std::uintptr_t` 互转或底层硬件地址映射；拿 `*reinterpret_cast<uint32_t*>(&f)` 读浮点数比特会违反**严格别名规则（Strict Aliasing）**，C++20 必须用 `std::bit_cast`。

---

## 二、核心原理分步讲透

### 2.1 四种显式转换选型决策树与对照表

```mermaid
flowchart TD
    A["需要显式类型转换"] --> B{"是否仅增删 const / volatile 属性?"}
    B -->|"是"| C["const_cast (严禁写入真 const 对象)"]
    B -->|"否"| D{"是否是多态类的安全下行或交叉转换?"}
    D -->|"是"| E["dynamic_cast (依赖 RTTI, 查 vtable)"]
    D -->|"否"| F{"是否是数值转换/上行/已知下行/void* 还原?"}
    F -->|"是"| G["static_cast (编译期算偏移, 零开销)"]
    F -->|"否: 指针整数化或硬件寄存器映射"| H["reinterpret_cast (读位模式改用 std::bit_cast)"]
```

| 转换操作符 | 检查时机 | 典型合法用途 | 失败后果 | 运行期开销 |
| :--- | :---: | :--- | :--- | :--- |
| `static_cast` | 编译期 | 数值转换、上行、已知确切类型的下行、`void*` 还原 | 类型不相关直接编译报错；误猜下行则 UB | **零**（多重继承加减常量偏移） |
| `dynamic_cast` | 运行期 | 多态安全下行、多重继承兄弟类交叉转换（Cross-cast） | 指针返回 `nullptr`；引用抛 `std::bad_cast` | **中等**（查 `type_info` 并遍历继承图） |
| `const_cast` | 编译期 | 剥离指向非 `const` 对象的 `const` 只读视图 | 写入真 `const` 对象触发 UB / 段错误 | **零** |
| `reinterpret_cast` | 编译期 | 指针与 `std::uintptr_t` 互转、硬件寄存器地址映射 | 违反严格别名规则或未对齐访问触发 UB | **零** |

### 2.2 `static_cast` vs `reinterpret_cast`：多重继承下的地址差异

很多人以为指针转换“只是换个类型标签，地址数值不变”——在单继承时确实如此，**但在多重继承下大错特错！**

假设 `struct C : A, B {};`，其中 `A` 占 16 字节位于对象起始偏移 `0x00`，`B` 紧随其后位于偏移 `+0x10`（+16 字节）：
- **`static_cast<B*>(pc)`**：编译器认识完整继承图，在编译期自动生成指令：`pc == nullptr ? nullptr : (char*)pc + 16`，精准挪到 `B` 子对象的起始地址！
- **`reinterpret_cast<B*>(pc)`**：编译器**完全忽略类继承关系**，只把原始比特地址原封不动贴上 `B*` 标签，地址依然停在 `0x00`（`A` 的头部）。一旦通过该指针读写 `B` 的成员，瞬间发生内存错乱！

### 2.3 `dynamic_cast` 与 RTTI 底层查询机制（Itanium ABI）

为什么 `dynamic_cast` 要求基类**至少有一个虚函数**？因为 RTTI（运行时类型识别）元数据就挂在虚函数表的负偏移位置！

```mermaid
flowchart LR
    subgraph Obj["堆上 Derived 对象"]
        O1["0x00: vptr"]
        O2["Base1 子对象"]
        O3["Base2 子对象"]
    end

    subgraph VT["Derived::vtable (.rodata 只读段)"]
        V_2["vtable[-2]: offset-to-top (-16, 多重继承回到对象首地址)"]
        V_1["vtable[-1]: &typeinfo(Derived) (RTTI 元数据)"]
        V0["vtable[0]: &Derived::~Derived()"]
        V1["vtable[1]: &Derived::foo()"]
    end

    O1 -->|"指向 vtable[0] 起始处"| V0
    V_1 -.->|"__dynamic_cast 反向读取"| R["遍历继承图 DAG 校验目标类型"]
```

执行 `dynamic_cast<Target*>(base_ptr)` 时，运行时库 `__dynamic_cast` 按以下 4 步工作：
1. **判空拦截**：若 `base_ptr == nullptr`，直接返回 `nullptr`，不访问内存。
2. **定位真实类型**：读取 `base_ptr` 指向对象的 `vptr`，往**负偏移 `-8B`**（即 `vtable[-1]`）取出该对象真实动态类型的 `typeinfo*`。
3. **计算对象首地址**：通过 `vtable[-2]` 的 `offset_to_top`（多重继承下可能非 0），把指针回调到完整派生类对象的真正起点。
4. **继承图校验与偏移调整**：遍历继承图（DAG）核对 `Target` 是否是真实类型的基类、自身或兄弟类（**交叉转换 Cross-cast**，即无父子关系的 `A*` 转 `B*`）；匹配成功则返回调整好偏移的目标指针，否则指针返回 `nullptr`（引用版抛出 `std::bad_cast`）。

### 2.4 `const_cast` 的唯一合法边界与 `std::bit_cast`

- **`const_cast` 为什么不能改真 `const` 变量？**
  - 真 `const` 局部变量常被编译器直接**常量折叠**（使用处直接替换成字面量立即数）；全局 `const` 变量更可能被放进操作系统保护的**只读 `.rodata` 段**，强行写入会当场触发 `SIGSEGV` 段错误。
  - `const_cast` 唯一合法的场景是：底层数据本身是非 `const` 的（比如 `int val = 10;`），只是经由 `const int&` 传参或对接只接收 `char*` 的老旧 C 库函数时，临时剥离只读壳。
- **为什么 `*reinterpret_cast<uint32_t*>(&f)` 在 `-O2` 下会出诡异 Bug？**
  - 优化器遵循**严格别名规则（Strict Aliasing）**：认为 `float*` 和 `uint32_t*` 绝不可能指向同一份数据，因此可能把 `f = -2.5f;` 的写入指令重排甚至优化掉，导致读出垃圾值。
  - **C++20 `std::bit_cast<To>(from)`**（位于 `<bit>` 头文件）在编译期强制校验 `sizeof(To) == sizeof(From)` 且两者均为 `trivially_copyable`，直接编译为单条寄存器搬运指令（如 `movd`），既合规又零开销。

> [!note]- 🔎 进阶拓展：`void*` 还原铁律、`-fno-rtti` 影响与跨 `.so` 符号冲突
> - **`void*` 还原铁律**：通过 `void*` 透传（如 `pthread_create` 回调参数）的 `Derived*` 指针，还原时必须先 `static_cast<Derived*>(void_ptr)` 恢复成**当初转入 `void*` 时的完全相同类型**，然后再转基类指针，否则会跳过多重继承偏移修正。
> - **关闭 RTTI（`-fno-rtti`）的影响与替代**：`-fno-rtti` 只禁用 `dynamic_cast`（下行/交叉）和 `typeid`，**普通虚函数多态完全不受影响**（只是把 `vtable[-1]` 填 `0`）。游戏引擎与 LLVM 常用枚举标签 `enum class Kind` + `static_cast` 实现自己的 `isa<T>()` / `dyn_cast<T>()`，速度比 `__dynamic_cast` 快一个数量级。
> - **跨动态库（`.so`）隐患**：开启 `-fvisibility=hidden` 时如果隐藏了多态基类/派生类符号，不同 `.so` 会各自生成独立地址的 `type_info`，导致 `dynamic_cast` 比对失败；对外暴露的多态类需显式标注默认可见性。

---

## 三、动手实践：分步拆解与可运行实验

### 3.0 准备本地实验目录

**步骤 1：创建并进入实验目录**
这一步干什么：建立 `~/cs-lab/cpp-23` 实验目录并切换进去，分别完成 3 个独立验证实验。

```bash
mkdir -p ~/cs-lab/cpp-23 && cd ~/cs-lab/cpp-23
```

- 参数解释：`mkdir -p` 递归创建目录且已存在时不报错；`&& cd` 成功后切入目录。
- 预期结果：当前路径变为 `~/cs-lab/cpp-23`。

---

### 实验 1：`dynamic_cast` 安全验身与 `-fno-rtti` 边界测试

这一实验干什么：分别验证 `dynamic_cast` 指针版返回 `nullptr`、引用版抛出 `std::bad_cast`，并对比关闭 RTTI（`-fno-rtti`）后的编译行为。

在当前目录新建 `exp1_dynamic_cast.cpp`：

```cpp
// 文件名：exp1_dynamic_cast.cpp
#include <iostream>
#include <memory>
#include <typeinfo>

struct Base {
    virtual ~Base() = default; // 必须有虚函数才能生成 vtable 与 vtable[-1] RTTI
};

struct Dog : Base {
    void bark() const { std::cout << "[Dog] Woof!\n"; }
};

struct Cat : Base {
    void meow() const { std::cout << "[Cat] Meow!\n"; }
};

int main() {
    std::unique_ptr<Base> pet = std::make_unique<Dog>();

    // 1. 指针版 dynamic_cast + C++17 if 初始化语句
    if (auto* d = dynamic_cast<Dog*>(pet.get())) {
        d->bark();
    }
    if (auto* c = dynamic_cast<Cat*>(pet.get())) {
        c->meow();
    } else {
        std::cout << "Cat* cast returned nullptr safely\n";
    }

    // 2. 引用版 dynamic_cast：不存在“空引用”，失败必抛 std::bad_cast
    try {
        [[maybe_unused]] auto& c_ref = dynamic_cast<Cat&>(*pet);
    } catch (const std::bad_cast& e) {
        std::cout << "Cat& cast threw: " << e.what() << "\n";
    }
    return 0;
}
```

**步骤 1：默认开启 RTTI 编译实验 1**
这一步干什么：正常编译 `exp1_dynamic_cast.cpp`（GCC 默认开启 RTTI）。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_dynamic_cast.cpp -o exp1
```

- 参数解释：`-std=c++20` 启用 C++20；`-O2` 开启优化；`-Wall -Wextra` 开启警告；`-o exp1` 指定输出程序名。
- 预期结果：编译成功无警告。

**步骤 2：运行实验 1**
这一步干什么：执行 `./exp1` 观察指针判空与异常捕获输出。

```bash
./exp1
```

- 预期输出：
```text
[Dog] Woof!
Cat* cast returned nullptr safely
Cat& cast threw: std::bad_cast
```

**步骤 3：加 `-fno-rtti` 参数重编，验证 RTTI 边界**
这一步干什么：模拟嵌入式或游戏引擎禁用 RTTI 的编译选项，观察编译器报错。

```bash
g++ -std=c++20 -fno-rtti exp1_dynamic_cast.cpp -o exp1_nortti
```

- 参数解释：
  - `-fno-rtti`：禁止编译器为多态类生成 `type_info` 元数据（`vtable[-1]` 置空），并禁用运行期类型识别操作。
- 预期输出（报错核心片段）：
```text
error: 'dynamic_cast' not permitted with '-fno-rtti'
```
- 输出解读：`dynamic_cast` 向下转型强依赖 RTTI 表，关掉 `-fno-rtti` 会立刻被编译器拒绝，而普通虚函数调用依然正常工作。

---

### 实验 2：多重继承下 `static_cast` 与 `reinterpret_cast` 指针偏移实测

这一实验干什么：用最直观的地址打印，验证 `static_cast` 如何自动修正多重继承偏移，而 `reinterpret_cast` 如何原址强贴导致读错成员！

在当前目录新建 `exp2_multi_inherit_cast.cpp`：

```cpp
// 文件名：exp2_multi_inherit_cast.cpp
#include <cstdint>
#include <iostream>

struct A { std::int64_t a = 111; };
struct B { std::int64_t b = 222; };
struct C : A, B {}; // 内存布局：[0x00: A::a (8B)] [0x08: B::b (8B)]

int main() {
    C obj;
    C* pc = &obj;

    B* p_static = static_cast<B*>(pc);           // ✅ 编译器自动加偏移 +8 字节
    B* p_reinterp = reinterpret_cast<B*>(pc);    // ❌ 强行原址贴标签，地址未挪动！

    std::cout << "pc         = " << pc << "\n";
    std::cout << "p_static   = " << p_static   << " -> b = " << p_static->b << "\n";
    std::cout << "p_reinterp = " << p_reinterp << " -> b = " << p_reinterp->b << " (WRONG! read A::a)\n";
    return 0;
}
```

**步骤 1：编译实验 2**
这一步干什么：编译多重继承偏移测试程序。

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_multi_inherit_cast.cpp -o exp2
```

- 参数解释：同实验 1，`-o exp2` 指定生成可执行文件 `exp2`。
- 预期结果：编译通过，注意 `reinterpret_cast` 甚至不会报任何警告！

**步骤 2：运行实验 2**
这一步干什么：执行 `./exp2` 对比两个指针地址及读出的成员值。

```bash
./exp2
```

- 预期输出（具体栈地址每次不同，但 `p_static` 恒比 `pc` 多 `0x8` 字节）：
```text
pc         = 0x7ffc8a1b2c40
p_static   = 0x7ffc8a1b2c48 -> b = 222
p_reinterp = 0x7ffc8a1b2c40 -> b = 111 (WRONG! read A::a)
```
- 输出解读：`p_static` 的地址精确加了 `8` 字节（`...40 -> ...48`），读出了正确的 `222`；而 `p_reinterp` 地址停在 `...40`，把 `A::a` 的 `111` 当成了 `B::b` 读出来！这就是为什么 C 风格强转一旦意外退化会造成极难排查的隐蔽内存错乱。

---

### 实验 3：C++20 `std::bit_cast` 与 `const_cast` 合法用法

这一实验干什么：演示如何用 `std::bit_cast` 安全读取 IEEE-754 浮点数二进制位，以及用 `const_cast` 合法剥离非 `const` 对象的临时只读视图，同时用 `-Wold-style-cast` 拦截 C 风格强转。

在当前目录新建 `exp3_bit_and_const_cast.cpp`：

```cpp
// 文件名：exp3_bit_and_const_cast.cpp
#include <bit>
#include <cstdint>
#include <iomanip>
#include <iostream>

// 模拟只接收非 const 指针的老旧 C 接口（实际只读不写或修改传入的可变缓冲）
void legacy_c_api(int* p) {
    *p += 50;
}

int main() {
    // 1. C++20 std::bit_cast 读取 IEEE 754 单精度浮点数比特模式
    float f = -2.5f; // -1.01 * 2^1 -> 符号位1, 阶码128(0x80), 尾数010... -> 0xc0200000
    auto bits = std::bit_cast<std::uint32_t>(f);
    std::cout << "float(-2.5f) hex = 0x" << std::hex << std::setw(8)
              << std::setfill('0') << bits << std::dec << "\n";

    // 2. const_cast 唯一合法场景：底层原对象本身非常量，仅剥离外层 const 视图
    int real_val = 100;
    const int* ro_ptr = &real_val;
    legacy_c_api(const_cast<int*>(ro_ptr));
    std::cout << "real_val after legacy_c_api = " << real_val << "\n";

    // 3. reinterpret_cast 核心合法用途：指针转为 uintptr_t 打印或对齐计算
    auto addr_num = reinterpret_cast<std::uintptr_t>(&real_val);
    std::cout << "address aligned to 4? " << ((addr_num % 4) == 0) << "\n";
    return 0;
}
```

**步骤 1：带上 `-Wold-style-cast` 编译实验 3**
这一步干什么：加上老式强转警告标志编译，确保代码中不存在任何漏网的 C 风格强转。

```bash
g++ -std=c++20 -O2 -Wall -Wextra -Wold-style-cast exp3_bit_and_const_cast.cpp -o exp3
```

- 参数解释：
  - `-Wold-style-cast`：只要代码中出现 `(int)x` 这类 C 风格强转就立即发出警告（工程上常配合 `-Werror` 直接禁止）。
- 预期结果：编译零警告通过。

**步骤 2：运行实验 3**
这一步干什么：执行 `./exp3` 查看浮点位模式与 `const_cast` 合法修改效果。

```bash
./exp3
```

- 预期输出：
```text
float(-2.5f) hex = 0xc0200000
real_val after legacy_c_api = 150
address aligned to 4? 1
```
- 输出解读：`std::bit_cast` 精准还原了 `-2.5f` 的 IEEE-754 编码 `0xc0200000`，且没有任何严格别名未定义行为；`real_val` 本身非 `const`，经 `const_cast` 传给 C 接口后安全变成 `150`。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：用 `reinterpret_cast` 读取浮点数二进制位

```cpp
std::uint32_t float_to_bits(float f) {
    // ❌ 错误：float* 与 uint32_t* 指向同一块内存违反 Strict Aliasing，-O2 下是 UB！
    // return *reinterpret_cast<std::uint32_t*>(&f);

    // ✅ 正确：C++20 使用 std::bit_cast（C++17 及更早版本用 std::memcpy）
    return std::bit_cast<std::uint32_t>(f);
}
```

### 4.2 踩坑 2：用 `const_cast` 强行修改真正的 `const` 变量

```cpp
// ❌ 错误：limit 定义时就是 const，常量折叠会导致 cout 仍打印 100，全局常量更会直接段错误！
const int bad_limit = 100;
// *const_cast<int*>(&bad_limit) = 200; // UB!

// ✅ 正确：原对象本身非 const，仅对只读引用/指针视图去 const
int good_limit = 100;
const int& ro_view = good_limit;
const_cast<int&>(ro_view) = 200;
```

### 4.3 踩坑 3：用 C 风格强转 `(T)x` 替代具名转换

**排雷要点**：永远在 CMake / 构建脚本里开启 `-Wold-style-cast`（MSVC 为编译检查项或 Clang-Tidy `google-readability-casting`）。当只需做数值或继承转换时用 `static_cast`，不确定动态类型时用 `dynamic_cast`，彻底杜绝 `(T)x` 悄无声息退化为暴力重解释。

---

## 五、自测与面试追问

1. **多重继承 `struct C : A, B {};` 中，把 `C*` 转为 `B*` 时，`static_cast<B*>(pc)` 和 `reinterpret_cast<B*>(pc)` 得到的地址一样吗？为什么？**
2. **`typeid(*base_ptr)` 在什么时候是编译期求值，什么时候是运行期求值？如果 `base_ptr == nullptr` 会怎样？**
3. **什么情况下不能用 `static_cast` 做下行转换而必须用 `dynamic_cast`？（提示：虚继承）**

> [!tip]- 💡 点击查看解析
> 1. **不一样！**
>    - `C` 内存布局中 `A` 在 `0x00`，`B` 在 `sizeof(A)` 偏移处。`static_cast<B*>(pc)` 理解继承关系，会在指针非空时自动加上 `sizeof(A)` 偏移。
>    - `reinterpret_cast<B*>(pc)` 只做地址原样重贴，地址仍停在 `A` 头部，解引用直接把 `A` 的内存当 `B` 读写。
> 2. **取决于 `Base` 是否是多态类型（是否含虚函数）**：
>    - **多态类型**：运行期解引用 `vptr -> vtable[-1]` 读取真实动态 `type_info`；若 `base_ptr == nullptr`，直接抛出 `std::bad_typeid`。
>    - **非多态类型**：纯编译期返回静态类型 `Base` 的 `type_info`，**根本不解引用指针**（哪怕 `base_ptr == nullptr` 也不抛异常）。
> 3. **动态类型不确定时，以及虚基类（`virtual public Base`）下行转换时**：
>    - 虚继承（如菱形继承）中，虚基类子对象在派生类里的偏移不是编译期固定常量，必须在运行期查表推算，因此 `static_cast` 会直接编译报错，必须使用 `dynamic_cast`。

---

## 六、本课通关打卡

- [ ] 能清楚说明四种具名转换各自解决的问题，以及多重继承下 `static_cast` 与 `reinterpret_cast` 的地址差异
- [ ] 已在本地独立跑通 `exp1`、`exp2`、`exp3`，实测了 `-fno-rtti` 报错、偏移差与 `std::bit_cast`
- [ ] 在个人项目中启用 `-Wold-style-cast`，彻底告别 `(T)x` 和指针双关违规写法

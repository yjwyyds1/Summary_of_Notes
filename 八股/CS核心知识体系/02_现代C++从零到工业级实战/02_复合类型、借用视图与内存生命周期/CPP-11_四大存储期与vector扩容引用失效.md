---
id: CPP-11
title: 四大存储期与 vector 扩容引用失效
aliases:
  - CPP-11
  - 四大存储期与vector扩容引用失效
  - 迭代器失效与对象生命周期
module: 02_现代C++从零到工业级实战/02_复合类型、借用视图与内存生命周期
source_books:
  - "LearnCpp.com Ch.7 (Scope, Duration, and Linkage) & Ch.18 (Iterators)"
  - "C++ Primer (5th Ed) Ch.6.1.1 & Ch.9.3.6 Container Operations May Invalidate Iterators"
  - "A Tour of C++ (3rd Ed) Ch.1.5 & Ch.12.2"
prerequisites:
  - "[[CPP-07_string与vector实操及无符号size下溢]]"
  - "[[CPP-10_指针引用与const三层只读边界]]"
status: todo
estimated_minutes: 45
tags:
  - cpp20
  - lifetime
  - storage-duration
  - iterator-invalidation
---

# CPP-11　地址还在，对象还在吗

第 11 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-16](<../03_RAII、面向对象与多态底层机制/CPP-16_class封装类不变量初始化列表与explicit.md>)

**学完要能做到**　用存储期、对象寿命和失效规则判断一次访问是否合法。

**先修**　[CPP-07 用字符串和动态数组保留多笔记录](<CPP-07_string与vector实操及无符号size下溢.md>) · [CPP-10 空指针、别名与只读边界](<CPP-10_指针引用与const三层只读边界.md>)

## 先解决一个问题

交易列表里有三笔数据，界面记住第一笔的位置。后台往列表末尾追加，随后界面显示错乱。首先检查保存的是什么：业务编号、当时的下标、对象副本，还是旧元素地址。四者在追加、排序、擦除时有不同含义。今天不去读取失效地址，用有定义的操作确定它从哪一步起不能再用。

### 把三个时间范围分开画

作用域决定某个源码位置能否使用一个名字。存储期描述支撑对象的存储可以持续多久。对象寿命则规定何时存在一个可以按该类型访问的对象。例如在函数里声明 static int n=0，函数外看不见 n，下一次进入函数时同一对象仍在。vector 清空后常常保留之前的容量，但那些元素的寿命已经结束。知道一片内存还被保留，不足以证明其中仍有原来的对象。

### 四种存储期分别回答什么

普通局部变量通常有自动存储期，离开相关块时结束；命名空间变量和局部 static 通常有静态存储期；thread_local 使不同线程各自有对应实例；动态存储期的对象可由分配操作取得，通常交给拥有者管理。局部 vector 本身和它管理的元素可以处在不同的存储区域。语言规则没有要求所有局部量都对应实际栈槽，尤其是被优化掉的临时值。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["预留位置"] --> N1["构造首项"] --> N2["在容量内追加"] --> N3["主动请求更大容量"] --> N4["清空"]
```

| 事件 | 容器状态 | 旧借用能否使用 |
| --- | --- | --- |
| reserve 后 | 至少能放两项但大小为0 | 还没有元素 |
| 追加第一项 | 大小1 | 可取得首元素地址 |
| 容量内追加 | 不必更换存储 | 首元素地址仍有效 |
| 请求超出现有容量 | 发生重新分配 | 旧地址失效 |
| clear | 大小0 | 所有元素借用均失效 |

### 对照代码读懂每一步

自动、静态、线程和动态是四类存储期。普通局部 vector 的管理对象通常在退出代码块时结束，所管理的动态区域可能更早更换。静态局部量可跨调用保留，线程局部量每线程各有一份。存储期只描述存储存在的区间，还要考虑对象何时构造和销毁。reserve(2) 只保证至少两格，主例使用实际容量加一来触发重新分配。

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <vector>
int main() {
    // 先给两项留足空间，之后单独请求超过现有容量的空间。
    std::vector<int> v;
    v.reserve(2);
    v.push_back(7);
    {
        const int *first = &v[0];
        v.push_back(9); // 这次已有容量，首元素没有移动。
        assert(*first == 7);
    }
    auto old = v.capacity();
    v.reserve(old + 1); // 从这里开始重新取元素，不保留旧借用。
    assert(v.capacity() > old && v.at(0) == 7);
    v.clear();
    assert(v.empty() && v.capacity() > old);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 为什么 reserve 后还会有失效

预留只解决一段时间内因空间不足而重新分配的问题。即使没有重新分配，中间插入也会让插入位置及之后的旧迭代器和引用失效。擦除会使擦除点及之后的位置失去原来的含义。保存索引可以跨过单纯扩容，但在前方删除一项后，原索引指向的业务记录已经变化。因此稳定身份最好由业务层生成，读取前重新解析到当前存储。

### 测试扩容不靠猜增长倍率

先保存 v.capacity() 的数值，再请求 reserve(capacity+1)。本例容量很小且调用成功，因此确实越过原界限。把临时借用限制在调用之前的内层块，扩容后通过 v[0] 重新读取。不要用输出旧指针内容是否变化作为证据。即使某次读到旧值，也没有恢复原先的访问资格。

### 用四种存储期解释同名变量

| 示例 | 存储持续时间 | 最常见的误判 |
| --- | --- | --- |
| 普通块内 int n | 所在块的本次执行期间 | 返回其地址不会延长寿命 |
| 块内 static int n | 静态存储期 | 名字只在块内可见，不等于每次调用都重新初始化 |
| thread_local int n | 对应线程的存续期间 | 不同线程不共享同一份普通线程局部对象 |
| 动态分配的对象 | 按分配与释放协议管理 | 指针变量离开作用域不自动释放裸指针指向的对象 |

## 用同一条规则解释更多情况

先尝试回答“函数返回 vector 为什么安全，返回其中首项地址为什么危险？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P028

预留空间后先查询 size，再创建首项。解释为什么有空间仍不能读第零项。

> [!example]- 容量与元素寿命 · Lifetime of Objects
> C++20 · 已编译运行
>
> **机制与边界**
>
> 存储存在不代表其中对象仍活着。vector reserve 只预留容量，size 仍为零，不能写 v[0]。调用 resize(1) 后第一个元素才存在。
>
> 即便存储未归还，元素对象也可能已被销毁。clear 结束所有元素寿命，旧指针不能再用于访问已销毁元素，后续插入后重新获取位置。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["预留存储"]
>     N0 --> N1["构造元素"]
>     N1 --> N2["clear析构"]
>     N2 --> N3["容量保留"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <vector>
>
> // 即便存储未归还，元素对象也可能已被销毁。
> struct Item {
>     int *live;
>     explicit Item(int &n) : live(&n) {
>         ++n;
>     }
>     ~Item() {
>         --*live;
>     }
>     Item(const Item &) = delete;
>     Item(Item &&x) noexcept : live(x.live) {
>         ++*live;
>     }
> };
>
> int main() {
>     // 外部计数器先创建、最后销毁，确保元素析构时仍可访问。
>     int live = 0;
>     std::vector<Item> v;
>     v.reserve(2);
>
>     v.emplace_back(live);
>     // 预期结果　存活数归零，仍能容纳两项
>     assert(live == 1);
>
>     v.clear();
>     assert(live == 0 && v.capacity() >= 2);
> }
> ```
>
> **预期结果**　存活数归零，仍能容纳两项。
>
> **面试自测**
>
> **容量足够时旧引用一定可用吗？**
>
> > [!answer]- 展开参考回答
> > 即便存储未归还，元素对象也可能已被销毁。结合程序说明时，外部计数器先创建、最后销毁，确保元素析构时仍可访问。
>
> **实战练习**
>
> 将 clear 改为 pop_back，验证最后一项销毁且此前元素仍存在。
>
> > [!tip]- 验收思路与错误定位
> > 预留两个元素并分别构造。pop_back 后 live 应从 2 降到 1，第一项仍可访问。随后 clear 才变成 0。不要通过已被删除的地址检查析构是否发生。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P052 访问冲突与边界检查](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-05_ASan与UBSan内存越界溢出秒抓实战.md#P052>)　从容器失效案例出发，先缩小到第一处越界或过期访问，再读工具报告对应的分配与访问位置。
- [P094 Windows转储分析](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-04_GDB调试器5分钟实战排错手册.md#P094>)　把崩溃转储与同一构建的符号文件配对，查出最后一个能对应到业务对象的栈帧。
- [P096 调试符号与源码行](<../../01_Linux与工程工具链/02_编译链接与调试器/ENG-04_GDB调试器5分钟实战排错手册.md#P096>)　保存同一源文件两次构建的命令和符号信息。确认调试器显示的变量对应哪一版源码。

## 合上代码做一次复盘

**面试问题**　函数返回 vector 为什么安全，返回其中首项地址为什么危险？

> [!tip]- 回答与理由
> 返回按值容器时，调用者获得能拥有元素的对象，返回过程还可能省去复制。若只返回局部容器元素的裸地址，局部拥有者退出时会结束元素寿命。换用引用、迭代器或视图包装同一个地址，并没有补上缺失的拥有者。

**独立练习**　设计一张失效记录表，覆盖仅追加、前方擦除、主动扩容和清空。将编号 7 存在第二项，删除第一项后重新查找它。。

> [!success]- 验收与解法
> 删除前编号 7 的下标为 1，删除后为 0。单纯扩大容量时下标可保持，借用要重取。清空后任何编号查询都应返回未找到。为每一行写明这项结论来自容器规则还是当前一次观察。

**下一步**　[CPP-16 让一笔订单只能处于允许的状态](<../03_RAII、面向对象与多态底层机制/CPP-16_class封装类不变量初始化列表与explicit.md>)。下一课要解决的问题是如何定义类、初始化成员、阻止意外转换并维护不变量。

## 第二遍精读与对照实验

建议读完[CPP-18 std::move 到底改变了什么](<../03_RAII、面向对象与多态底层机制/CPP-18_左右值分类移动构造与std_move真相.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

下面将四大存储期隔离验证与 `vector` 物理搬迁实验拆开，用 ASan 现场抓拍内存地址变化。

### 步骤 1：创建实验目录

```bash
mkdir -p ~/cs-lab/cpp-11
```

- `mkdir`：创建目录的命令。
- `-p`：若上级目录 `~/cs-lab` 尚不存在则连带创建，已存在时不报错。
- `~/cs-lab/cpp-11`：本次实验的专属文件夹。

### 步骤 2：进入实验目录

```bash
cd ~/cs-lab/cpp-11
```

- `cd`：切换当前工作目录至 `~/cs-lab/cpp-11`。

---

### 实验 1：对比静态存储期（`static`）与线程局部存储期（`thread_local`）

本实验验证：`static` 局部变量在多次调用间共享同一个跨周期状态，而 `thread_local` 会为每个新线程独立分配一份互不干扰的副本。

将下方代码保存为 `exp1_storage_duration.cpp`：

```cpp
// exp1_storage_duration.cpp — 对比 static 跨调用持久化 vs thread_local 线程隔离
#include <iostream>  // std::cout
#include <thread>    // std::thread

// 静态存储期：全进程唯一，首次进入时线程安全初始化，活到进程结束
int generate_seq() {
    static int seq{100};
    return ++seq;
}

// 线程局部存储期：每个线程各自拥有一份独立变量，互不干扰免加锁
int next_thread_local() {
    thread_local int tls_cnt{0};
    return ++tls_cnt;
}

int main() {
    std::cout << "1) Static seq: " << generate_seq() << ", " << generate_seq() << '\n';

    int worker_val{};
    std::thread worker([&worker_val]() {
        worker_val = next_thread_local();  // 子线程内的 tls_cnt 从 0 自增为 1
    });
    worker.join();  // 等待子线程执行结束

    std::cout << "2) TLS main=" << next_thread_local()
              << ", worker=" << worker_val << " (each starts from 1!)\n";
    return 0;
}
```

**步骤 1.1：编译实验 1**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic -pthread exp1_storage_duration.cpp -o exp1_storage_duration
```

- `-std=c++20`：使用 C++20 标准。
- `-Wall -Wextra -Wpedantic`：开启严格编译告警。
- `-pthread`：链接 POSIX 线程库并开启多线程编译支持（`std::thread` 必需）。
- `-o exp1_storage_duration`：生成的可执行文件名称。

**步骤 1.2：运行实验 1**

```bash
./exp1_storage_duration
```

预期输出：

```text
1) Static seq: 101, 102
2) TLS main=1, worker=1 (each starts from 1!)
```

- **结果怎么看**：`generate_seq()` 连续调用从 `101` 递增到 `102`，证明 `seq` 跨越函数退出继续存活；而子线程和主线程各自调用 `next_thread_local()` 都返回 `1`，证明 `tls_cnt` 在两个线程里拥有完全隔离的内存。

---

### 实验 2：直击 `vector` 扩容搬家、下标防悬垂与 `std::erase_if`

先记录实际容量，再请求多一个位置来保证发生重新分配。观察地址仅作辅助，判据来自容量契约。

将下方代码保存为 `exp2_vector_reallocation.cpp`：

```cpp
// exp2_vector_reallocation.cpp — 观察 vector 扩容搬迁、下标安全定位与 C++20 erase_if
#include <cstddef>   // std::size_t
#include <iostream>  // std::cout, std::boolalpha
#include <vector>    // std::vector, std::erase_if

int main() {
    std::vector<int> v;
    v.reserve(2);  // 保证至少能容纳两个元素
    v.push_back(10);
    v.push_back(20);

    const int* old_addr = v.data();  // 记录旧堆首地址（扩容后它将变成致命悬垂野指针！）
    std::size_t target_idx{0};       // 正确防坑姿势：记逻辑下标，不记物理指针或引用
    std::cout << "1) Before growth: size=" << v.size()
              << ", cap=" << v.capacity() << ", data=" << old_addr << '\n';

    const auto before = v.capacity();
    v.reserve(before + 1); // 小规模实验，假设分配成功。
    v.push_back(30);
    const int* new_addr = v.data();
    std::cout << "2) After  growth: size=" << v.size()
              << ", cap=" << v.capacity() << ", data=" << new_addr
              << ", moved=" << std::boolalpha << (v.capacity() > before) << '\n';

    // 切勿再读取 *old_addr；通过保存的下标重新安全定位到新堆块元素
    std::cout << "3) Safe access via index: v[" << target_idx << "] = " << v[target_idx] << '\n';

    std::erase_if(v, [](int x) { return x == 20; });  // C++20 一行安全删除，调用后重新取得迭代器
    std::cout << "4) After erase_if(20): ";
    for (int x : v) {
        std::cout << x << ' ';
    }
    std::cout << '\n';
    return 0;
}
```

**步骤 2.1：开启 ASan + UBSan 编译实验 2**

```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic -fsanitize=address,undefined -g exp2_vector_reallocation.cpp -o exp2_vector_reallocation
```

- `-fsanitize=address`：开启地址消毒器（ASan），只要解引用已释放堆内存立刻报错终止并打印栈回溯。
- `-fsanitize=undefined`：开启未定义行为消毒器（UBSan），捕获越界、空指针解引用等未定义行为。
- `-g`：写入调试符号信息，让 ASan 报错时能精确指出崩溃在源码第几行。

**步骤 2.2：运行实验 2**

```bash
./exp2_vector_reallocation
```

预期输出（十六进制地址随系统 ASLR 随机化而异，关键看 `moved=true`）：

```text
1) Before growth: size=2, cap=2, data=0x55a1c2d01eb0
2) After  growth: size=3, cap=3, data=0x55a1c2d01ed0, moved=true
3) Safe access via index: v[0] = 10
4) After erase_if(20): 10 30 
```

- 这里的容量与地址只是一次可能的输出。容量增长即证明发生了重新分配，随后从 v 重新取位置。保存的下标仅在对应元素没有被删除或挪到其他下标时有意义。

### 实验 3（改一行看现象）

- **用 ASan 现场抓捕 `heap-use-after-free`**：在 `exp2_vector_reallocation.cpp` 的 `v.push_back(30);` 后面加上一行 `std::cout << *old_addr << '\n';`，按步骤 2.1 重新编译并运行。你会看到终端立刻弹出红色警报 `ERROR: AddressSanitizer: heap-use-after-free`，明确列出“这一行读了已释放内存”以及“旧块是在 `v.push_back(30)` 那一行被释放的”。
- **验证提前 `reserve` 免疫搬家**：把 `v.reserve(2);` 改成 `v.reserve(4);` 并去掉上面的危险打印行，重新编译运行后 `moved=false`，首地址自始至终纹丝不动。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能清晰对比自动、静态、线程局部、动态四大存储期的生命周期、所在内存区及 Meyers Singleton 的用途。
- [ ] 已在本地分别跑通 `exp1_storage_duration.cpp` 与 `exp2_vector_reallocation.cpp`，并用 `-fsanitize=address,undefined` 亲眼触发一次 `heap-use-after-free` 报错。
- [ ] 养成工程习惯：跨越 `vector` 增删操作存逻辑下标、删除元素首选 C++20 `std::erase_if`、自定义移动构造一律标注 `noexcept`。

## 规则依据

[C++20 工作草案 N4861 · basic.life](https://github.com/cplusplus/draft/blob/n4861/source/basic.tex#L3388)　核对要点为对象寿命的开始与结束及寿命外访问限制。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-10_指针引用与const三层只读边界]]
- **下一课**　[[CPP-16_class封装类不变量初始化列表与explicit]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

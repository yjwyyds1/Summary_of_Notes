---
id: CPP-35
title: STL 三大容器内存布局与迭代器失效全表
aliases:
  - CPP-35
  - STL容器内存布局
  - 迭代器失效
  - vector扩容
  - deque分段连续
  - unordered_map哈希表
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "Effective STL Item 14, Item 17, Item 24"
  - "ISO/IEC 14882:2020 (C++20) [containers], [vector], [deque], [unord]"
  - "GCC libstdc++ & LLVM libc++ 源码分析"
prerequisites:
  - "[[CPP-07_string与vector实操及无符号size下溢]]"
  - "[[CPP-11_四大存储期与vector扩容引用失效]]"
  - "[[CPP-19_运算符重载规范与C++20三路比较]]"
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
status: todo
estimated_minutes: 45
tags:
  - cpp
  - stl
  - vector
  - deque
  - unordered_map
  - iterator-invalidation
---

# CPP-35　选择容器之后，哪些位置还能用

第 35 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-36](<CPP-36_Lambda闭包匿名类与std_function成本.md>)

**学完要能做到**　围绕追加、查找和删除选择容器，写出不会跳项的过滤循环。

**先修**　[CPP-07 用字符串和动态数组保留多笔记录](<../02_复合类型、借用视图与内存生命周期/CPP-07_string与vector实操及无符号size下溢.md>) · [CPP-11 地址还在，对象还在吗](<../02_复合类型、借用视图与内存生命周期/CPP-11_四大存储期与vector扩容引用失效.md>) · [CPP-19 给价格定义加法和排序](<../03_RAII、面向对象与多态底层机制/CPP-19_运算符重载规范与C++20三路比较.md>) · [CPP-30 让类型和长度成为编译期参数](<CPP-30_类模板特化偏特化与非类型模板参数.md>)

## 先解决一个问题

你收到四笔价格 4、0、0、7。打算删掉无效的零值。有人写了一个按下标递增的循环，发现第二个零还在。即使每次访问都没有越界，仍然会漏数据。先把“我要访问第几格”换成“哪一格开始还没检查”，再选择合适的工具。

### 先用半开区间描述工作

容器保存对象。迭代器是标记位置、按一定规则移动的对象。对 vector 而言可以像指针一样解引用、递增和求距离。begin 指向第一个元素，end 代表最后一个元素之后的位置，不能解引用。区间 [first,last) 包括左端，排除右端。空时两个位置相等。处理循环的不变量是 begin 到 it 之前全都合法，从 it 到 end 尚待处理。每轮必须让未处理的元素个数减少。

### 擦除为什么改变后面的位置

vector 的普通元素连续排列。删除中间一格后，后面的值要向前移，末尾多出来的对象被销毁。删除点以及后面的迭代器和引用失效，包括旧 end。erase 的返回值指向填补缺口的后继，删掉末项时返回新的 end。这里已经完成一次推进。只有保留当前项时才自行递增。追加若引发重新分配则全部失效，即使没有重分配，旧 end 也不能继续使用。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["检查当前值"] --> N1["删除则接回后继"] --> N2["保留则推进"] --> N3["汇总计数"]
```

| 操作 | 容器内容 | 下一次检查 |
| --- | --- | --- |
| 保留4 | 4 0 0 7 | 下标1 |
| 擦去首个0 | 4 0 7 | 仍是下标1 |
| 再擦0 | 4 7 | 仍是下标1 |
| 保留7 | 4 7 | 到达end |

### 对照代码读懂每一步

把两次删除时的下标都写成 1。下标相同而记录不同，原因是第一次删除后后缀前移。把最后的 map 替换成 unordered_map 仍可做计数，但遍历顺序不能再当成按价格排序。若报告要求稳定的价格顺序，应显式排序或保留有序容器。

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <map>
#include <vector>
int main() {
    // 放两个相邻的零来检测擦除后错误地多推进一次的写法。
    std::vector<int> prices{4, 0, 0, 7};
    for (auto it = prices.begin(); it != prices.end();) {
        // 擦除分支接住新的位置，不能再额外前进一步。
        if (*it == 0)
            it = prices.erase(it);
        else
            ++it;
    }
    assert((prices == std::vector<int>{4, 7}));
    std::map<int, int> counts;
    for (int p : prices)
        ++counts[p]; // 有意创建缺少的计数项。
    assert(counts.find(0) == counts.end() && counts.size() == 2);
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 把复杂度换成可数的搬移

从 n 个元素的开头反复擦除，搬移量可能接近 (n−1)+(n−2)+…+1。可以改为沿序列读一遍，把每个保留值写到下一个空位，最后一次性销毁尾部。C++20 的 std::erase_if 就能表达这种意图。需要有序按标识查找时用 map，比较器定义等价，查找是对数复杂度。unordered_map 用散列定位桶，再判断相等，查找平均常数、最坏线性，相等键必须有相同散列值。重哈希会使迭代器失效，指向未删除元素的引用仍有效。

### 为什么读一次计数表就多了一行

对 map 使用 counts[key]，当键不存在时会插入一项，本例的 int 会从零开始。统计时很方便，查存在性却会污染结果。把只读查询改成 find，先比较 end 再取 second。分别记录查前查后的 size，能把问题定位到具体表达式。

### 把本课用在回放程序里

按品种保存统计，用有序遍历产生稳定报告。 [查看分步任务与验收样本](<../行情回放实践.md>)

### 容器修改后先丢掉哪些位置

| 操作 | 迭代器 | 指向未删除元素的引用 |
| --- | --- | --- |
| vector 重新分配 | 原有全部失效 | 全部失效 |
| vector 未重分配的尾部追加 | 原来的 end 失效 | 原元素引用保持有效 |
| vector 擦除非空区间 | 起点及之后失效 | 起点之后失效 |
| deque 两端追加 | 全部失效 | 已有元素的引用保持有效 |
| map 插入 | 已有迭代器有效 | 保持有效 |
| unordered_map 重哈希 | 全部失效 | 保持有效 |
| map 与 unordered_map 擦除 | 只使被删元素的迭代器失效 | 其他元素保持有效 |

## 用同一条规则解释更多情况

先尝试回答“先 reserve 足够容量能修好删除循环吗？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P064

把同一个区间求和过程改成迭代器接口。分别检查首尾相等和只有一项时能否正确停止。

> [!example]- 标准库的迭代器协议 · Standard Library + STL
> C++20 · 已编译运行
>
> **机制与边界**
>
> 标准库还覆盖流、时间、线程等。STL 风格用迭代器把算法与容器解耦。让同一个 find 调用分别处理 vector 与 list，再比较 sort 对迭代器的要求。
>
> 迭代器提供访问、推进和比较协议。find 只需要单遍遍历，不关心物理布局。更强的操作如随机跳转需要额外能力，无法由所有容器高效提供。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["同一查找算法"]
>     N0 --> N1["连续存储范围与链表范围"]
>     N1 --> N2["相同元素"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <algorithm>
> #include <cassert>
> #include <list>
> #include <vector>
>
> // 迭代器提供访问、推进和比较协议。
> template <class C> bool has(const C &c, int n) {
>     return std::find(c.begin(), c.end(), n) != c.end();
> }
>
> int main() {
>     // 迭代器隐藏存储布局，两个容器都能提供 find 要求的遍历能力。
>     std::vector<int> a{1, 2};
>     std::list<int> b{1, 2};
>
>     // 预期结果　两种容器都能找到 2，链表找不到 9
>     assert(has(a, 2) && has(b, 2) && !has(b, 9));
> }
> ```
>
> **预期结果**　两种容器都能找到 2，链表找不到 9。
>
> **面试自测**
>
> **算法为何能脱离容器实现？**
>
> > [!answer]- 展开参考回答
> > 迭代器提供访问、推进和比较协议。结合程序说明时，迭代器隐藏存储布局，两个容器都能提供 find 要求的遍历能力。
>
> **实战练习**
>
> 把目标换成 9，两条路径都应返回各自的 end，不能解引用。
>
> > [!tip]- 验收思路与错误定位
> > 让输入为空和元素恰好在最后一位，分别检查 end 与最后有效位置。迭代器能否随机跳转与能否找到目标是不同问题。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P065

连续删除相邻无效价格时，标出哪次 erase 已经把后继交回。再检查尾部删除。

> [!example]- 擦除与迭代器推进 · Iterators
> C++20 · 已编译运行
>
> **机制与边界**
>
> 半开范围左闭右开。空范围 begin 等于 end，不可解引用。删除元素时使用 erase 返回的新位置继续，测试相邻两个元素都需删除。
>
> vector 擦除会搬移后续元素，删除点及以后位置的旧迭代器失效。返回值已经对准下一待查元素，再递增会漏项。反复搬移最坏可达平方复杂度。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["定位负数"]
>     N0 --> N1["擦除并接收返回位置"]
>     N1 --> N2["再查相邻负数"]
>     N2 --> N3["保留3"]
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
> int main() {
>     // 删除分支直接接收返回位置；只有保留当前元素才显式递增。
>     std::vector<int> v{-1, -2, 3};
>
>     for (auto it = v.begin(); it != v.end();) {
>         if (*it < 0)
>             it = v.erase(it);
>         else
>             ++it;
>     }
>
>     // 预期结果　只剩元素 3
>     assert(v.size() == 1 && v.front() == 3);
> }
> ```
>
> **预期结果**　只剩元素 3。
>
> **面试自测**
>
> **为什么删除后不能照常递增？**
>
> > [!answer]- 展开参考回答
> > vector 擦除会搬移后续元素，删除点及以后位置的旧迭代器失效。结合程序说明时，删除分支直接接收返回位置；只有保留当前元素才显式递增。
>
> **实战练习**
>
> 改为先压缩再批量删除，比较全负输入的搬移次数。
>
> > [!tip]- 验收思路与错误定位
> > 全负输入会迫使每次 vector 擦除都将剩余元素前移。对 n 项可累计约 n 乘 n−1 再除二次移动，批量压缩则只需一次线性遍历。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P067

给同价记录增加原始序号。比较排序前后等价元素的相对顺序，解释比较器为什么不能使用小于等于。

> [!example]- 稳定排序和等价关系 · Algorithms
> C++20 · 已编译运行
>
> **机制与边界**
>
> 选算法前明确是否保留顺序、是否修改源和是否需要完整排序。对同分组截断的输入检查身份顺序，单验分数会漏错。
>
> 比较器对两个方向都返回假时，两个元素等价，即使其他字段不同。稳定算法保留原相对次序。比较器必须满足严格弱序，用大于等于会破坏自反检查。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["同分A与B"]
>     N0 --> N1["高分C前移"]
>     N1 --> N2["稳定保留A在B之前"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <algorithm>
> #include <cassert>
> #include <vector>
>
> // 比较器对两个方向都返回假时，两个元素等价，即使其他字段不同。
> struct Row {
>     char id;
>     int score;
> };
>
> int main() {
>     // 比较器只比较分数，用身份顺序检查稳定性是否真的保留。
>     std::vector<Row> v{{'A', 2}, {'B', 2}, {'C', 3}};
>
>     std::stable_sort(v.begin(), v.end(),
>                      [](Row a, Row b) { return a.score > b.score; });
>
>     // 预期结果　排序顺序为 C、A、B
>     assert(v[0].id == 'C' && v[1].id == 'A');
> }
> ```
>
> **预期结果**　排序顺序为 C、A、B。
>
> **面试自测**
>
> **稳定排序中的相等如何判断？**
>
> > [!answer]- 展开参考回答
> > 比较器对两个方向都返回假时，两个元素等价，即使其他字段不同。结合程序说明时，比较器只比较分数，用身份顺序检查稳定性是否真的保留。
>
> **实战练习**
>
> 增加第二名截断，验证保留 C、A 且排除 B。
>
> > [!tip]- 验收思路与错误定位
> > 先按到达顺序记录 A、B，再添加更高分的 C。截断到两个输出时仅需检查 C 和 A，恰能抓住不稳定排序导致的错误入选。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P070

分别用下标和 find 查询一个不存在的品种。记录表大小，区分只读查询和插入。

> [!example]- 有序容器的读写契约 · Containers
> C++20 · 已编译运行
>
> **机制与边界**
>
> 连续遍历优先考察 vector，按键有序遍历考虑 map，平均常数查找考虑 unordered_map。记录一次插入后旧迭代器和旧引用是否分别有效。
>
> map 的下标在键缺失时会按规则创建映射值，读操作可能意外改变大小。find 可区分不存在和存在但值为零。try_emplace 支持仅在插入时构造映射对象。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["插入键2与1"]
>     N0 --> N1["树保持顺序"]
>     N1 --> N2["重复键不覆盖"]
>     N2 --> N3["查找缺失不插入"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <map>
>
> int main() {
>     // 插入重复键时检查标志及原值，查询缺失键时额外检查大小没有变化。
>     std::map<int, int> m{{2, 5}, {1, 0}};
>     auto r = m.try_emplace(2, 9);
>
>     // 预期结果　重复键保留 5，缺键查询不增加大小
>     assert(!r.second && r.first->second == 5);
>
>     assert(m.begin()->first == 1 && m.find(3) == m.end() && m.size() == 2);
> }
> ```
>
> **预期结果**　重复键保留 5，缺键查询不增加大小。
>
> **面试自测**
>
> **为什么只读查找不宜随意用下标？**
>
> > [!answer]- 展开参考回答
> > map 的下标在键缺失时会按规则创建映射值，读操作可能意外改变大小。结合程序说明时，插入重复键时检查标志及原值，查询缺失键时额外检查大小没有变化。
>
> **实战练习**
>
> 改用 unordered_map，删除首项顺序断言，观察 rehash 后迭代器有效性。
>
> > [!tip]- 验收思路与错误定位
> > 对于 unordered_map，强制 rehash 后重新查找键，比较对应对象地址而非继续用旧迭代器。节点引用的有效期和遍历位置的有效期是两份不同的承诺。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

<!-- roadmap135:begin -->
### P080

把算法处理后的逻辑终点与容器真实末尾分别记下。确认哪一步才减少 size。

> [!example]- 逻辑删除与物理删除 · Erase-Remove
> C++20 · 已编译运行
>
> **机制与边界**
>
> remove_if 压紧保留项并返回逻辑末尾，erase 才改变容器大小。用全删、全留、相邻删除验证。C++20 可用 erase_if。
>
> 算法允许将保留元素移动覆盖旧位置。尾部仍有对象但其值未指定，不能据此还原被删除项。要保留两组数据可以先分区再分别复制。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["四项输入"]
>     N0 --> N1["压紧两项"]
>     N1 --> N2["逻辑末尾2"]
>     N2 --> N3["物理大小2"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <algorithm>
> #include <cassert>
> #include <vector>
>
> int main() {
>     // 算法阶段只改变有效前缀，容器的实际缩短发生在 erase。
>     std::vector<int> v{1, 0, 0, 2};
>     auto cut = std::remove(v.begin(), v.end(), 0);
>
>     // 预期结果　删除前大小仍为四，最后留下 1 和 2
>     assert(v.size() == 4 && cut - v.begin() == 2);
>
>     v.erase(cut, v.end());
>     assert((v == std::vector<int>{1, 2}));
> }
> ```
>
> **预期结果**　删除前大小仍为四，最后留下 1 和 2。
>
> **面试自测**
>
> **为什么 remove 后不能阅读尾部作为被删列表？**
>
> > [!answer]- 展开参考回答
> > 算法允许将保留元素移动覆盖旧位置。结合程序说明时，算法阶段只改变有效前缀，容器的实际缩短发生在 erase。
>
> **实战练习**
>
> 加入空范围和全删输入，核对逻辑末尾分别等于原始 begin。
>
> > [!tip]- 验收思路与错误定位
> > 全留时 cut 等于原 end，erase 空范围不会改变大小。全删时 cut 等于 begin，擦除整个范围。用这两项可以发现错误地只删除 cut 处一个元素的实现。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P110 包版本与传递约束](<../07_语言与工具扩展/P110_包版本与传递约束.md#P110>)　把依赖版本约束也当作一组必须同时满足的条件。列出直接依赖和间接依赖各自提出的范围。 完成主线后按项目需要选做。
- [P111 vcpkg清单](<../07_语言与工具扩展/P111_vcpkg清单.md#P111>)　为同一个小程序声明 vcpkg 清单。核对依赖名与 CMake 导出的目标名有何区别。 完成主线后按项目需要选做。
- [P112 Conan双配置](<../07_语言与工具扩展/P112_Conan双配置.md#P112>)　分开记录构建机工具与目标机库的配置。解释为何生成器能运行却不能链接目标库。 完成主线后按项目需要选做。
- [P113 Spack具体化](<../07_语言与工具扩展/P113_Spack具体化.md#P113>)　改变一个编译器或变体选项，比较具体依赖图，指出哪些下游节点随之改变。 完成主线后按项目需要选做。
- [P114 NuGet原生依赖](<../07_语言与工具扩展/P114_NuGet原生依赖.md#P114>)　给原生项目接入一个包，单独检查包含路径、链接输入与部署产物。 完成主线后按项目需要选做。
- [P117 许可证材料核对](<../07_语言与工具扩展/P117_许可证材料核对.md#P117>)　为项目依赖保留版本、原始许可文件及分发材料清单，单独标出待确认项。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　先 reserve 足够容量能修好删除循环吗？

> [!tip]- 回答与理由
> 它可以减少未来追加导致的重新分配，却无法阻止中间删除移动后缀。继续使用 erase 返回值，或者把批量删除交给算法。还要检查别处保存的索引是否仍指同一条业务记录。

**独立练习**　改成删除所有小于 5 的项，比较空输入、全删、连续删除和全保留。

> [!success]- 验收与解法
> 分别用空序列、{1,2}、{8,0,1,9}、{5,6} 检查。结果应为空、空、{8,9}、{5,6}。再用 erase_if 重写并逐组比较，检查保留元素顺序。

**下一步**　[CPP-36 把一条筛选规则装进闭包](<CPP-36_Lambda闭包匿名类与std_function成本.md>)。下一课要解决的问题是如何推导捕获发生的时刻，判断回调交出去后谁还活着。

## 第二遍精读与对照实验

建议读完[CPP-38 跟着一个元素走过惰性流水线](<CPP-38_C++20_Ranges惰性视图投影与dangling.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

本节把三大机制拆成 **3 个 18~25 行的最小独立程序**，逐个编译运行并观察输出。

### 环境准备：创建实验目录

**步骤 1：创建本课工作目录**

```bash
mkdir -p ~/cs-lab/cpp-35
```

- `mkdir`：创建目录命令。
- `-p`：父目录不存在时自动补建，目录已存在时不报错。

**步骤 2：进入工作目录**

```bash
cd ~/cs-lab/cpp-35
```

- `cd`：切换当前工作目录到 `~/cs-lab/cpp-35`。

---

### 实验 1：`vector` 扩容时 `noexcept` 移动 vs 退化深拷贝

本实验构造两个类：仅相差一个 `noexcept` 关键字，观察 `std::vector` 扩容搬迁元素时调用的到底是谁。

**步骤 1：编写 `exp1_vec_move.cpp`**

```cpp
#include <iostream>
#include <vector>

struct FastItem {
    int id;
    explicit FastItem(int i) : id(i) {}
    FastItem(const FastItem& o) : id(o.id) { std::cout << "  [FastItem] Copy " << id << "\n"; }
    FastItem(FastItem&& o) noexcept : id(o.id) { std::cout << "  [FastItem] Move " << id << "\n"; }
};

struct SlowItem {
    int id;
    explicit SlowItem(int i) : id(i) {}
    SlowItem(const SlowItem& o) : id(o.id) { std::cout << "  [SlowItem] Copy " << id << "\n"; }
    SlowItem(SlowItem&& o) /* 故意不标 noexcept */ : id(o.id) { std::cout << "  [SlowItem] Move " << id << "\n"; }
};

int main() {
    std::vector<FastItem> vf;
    vf.emplace_back(1);
    const auto old_cap = vf.capacity();
    vf.emplace_back(2); // 本次若实际容量为 1，追加时必须搬迁
    std::cout << "vf capacity grew? " << std::boolalpha << (vf.capacity() > old_cap)
              << " (capacity=" << vf.capacity() << ")\n";

    std::vector<SlowItem> vs;
    vs.emplace_back(1);
    vs.emplace_back(2); // 移动可能抛出且提供了复制，扩容时常选复制
    return 0;
}
```

**步骤 2：编译实验 1**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_vec_move.cpp -o exp1_vec_move
```

- `-std=c++20`：启用 C++20 标准。
- `-O2`：开启二级优化（先查看这次追加是否真的扩容）。
- `-Wall -Wextra`：开启全面警告检查。
- `-o exp1_vec_move`：指定生成可执行文件名为 `exp1_vec_move`。

**步骤 3：运行实验 1 并解读输出**

```bash
./exp1_vec_move
```

**预期输出与关键字段解读**：

```text
  [FastItem] Move 1
vf capacity grew? true (capacity=2)
  [SlowItem] Copy 1
```

- `[FastItem] Move 1`：有 `noexcept` 担保，`vector` 放心使用廉价的移动构造迁移旧元素。
- `vf capacity grew? true`：扩容后底层堆地址已经换新，扩容前的元素指针不能继续使用。
- `[SlowItem] Copy 1`：本次库选择了复制。移动可能抛出而复制可用时，复制有助于保留原值。如果元素只有移动操作，容器仍可能使用它，抛出后的保证需按具体操作检查。

> [!tip] 改一行小实验
> 在 `vf.emplace_back(1);` 前加上一行 `vf.reserve(4);`，重新运行应见 `vf capacity grew? false`，FastItem 无需搬迁，SlowItem 的实验仍独立进行。

---

### 实验 2：`deque` 与 `unordered_map` 的指针稳定性验证

本实验在容器发生大量头部扩充和剧烈 `rehash` 后，验证提前取出的元素指针是否依然指向合法原值。

**步骤 1：编写 `exp2_stability.cpp`**

```cpp
#include <cstddef>
#include <deque>
#include <iostream>
#include <string>
#include <unordered_map>

int main() {
    std::deque<int> dq{10, 20};
    const int* dq_ptr = &dq[0]; // 指向首个 Chunk 内的 10
    for (int i = 0; i < 1000; ++i) {
        dq.push_front(i); // 不断新建头部 Chunk 并可能重分配中控 map
    }
    std::cout << "deque saved ptr val = " << *dq_ptr << "\n";

    std::unordered_map<int, std::string> um{{1, "alpha"}, {2, "beta"}};
    const std::string* um_ptr = &um[1];
    std::size_t old_buckets = um.bucket_count();
    um.rehash(128); // 本次请求至少 128 个桶，实际桶数不要求为质数，重新获取迭代器
    std::cout << "buckets: " << old_buckets << " -> " << um.bucket_count()
              << ", ptr unchanged? " << std::boolalpha << (um_ptr == &um[1])
              << ", val = " << *um_ptr << "\n";
    return 0;
}
```

**步骤 2：编译实验 2**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_stability.cpp -o exp2_stability
```

**步骤 3：运行实验 2 并解读输出**

```bash
./exp2_stability
```

**预期输出与关键字段解读**（初始桶数因 STL 实现可能是 7、11 或 13）：

```text
deque saved ptr val = 10
buckets: 11 -> 131, ptr unchanged? true, val = alpha
```

- `deque saved ptr val = 10`：经历 1000 次 `push_front` 后旧 Chunk 未曾移动，指针依然有效（但绝不可再使用旧 `dq.begin()` 迭代器）。
- `ptr unchanged? true`：桶数组从 11 扩到 131，但链表节点地址纹丝不动。

---

### 实验 3：C++20 `std::erase_if` 安全线性删除

本实验演示如何用 C++20 统一算法安全删除满足条件的元素，彻底替代容易写错的手动迭代器循环。

**步骤 1：编写 `exp3_erase_if.cpp`**

```cpp
#include <iostream>
#include <string>
#include <unordered_map>
#include <vector>

int main() {
    std::vector<int> nums{1, 2, 3, 4, 5, 6};
    // vector 底层自动走双指针原地覆盖 + 一次尾部缩减，时间复杂度 O(N)
    auto erased_vec = std::erase_if(nums, [](int x) { return x % 2 == 0; });

    std::unordered_map<int, std::string> um{{1, "alpha"}, {2, "beta"}, {3, "gamma"}};
    // 被删除元素的迭代器失效，算法内部负责推进
    auto erased_map = std::erase_if(um, [](const auto& kv) { return kv.first == 2; });

    std::cout << "erased from vector = " << erased_vec << ", remain size = " << nums.size() << "\n";
    std::cout << "erased from map    = " << erased_map << ", remain size = " << um.size() << "\n";
    return 0;
}
```

**步骤 2：编译实验 3**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_erase_if.cpp -o exp3_erase_if
```

**步骤 3：运行实验 3 并解读输出**

```bash
./exp3_erase_if
```

**预期输出与关键字段解读**：

```text
erased from vector = 3, remain size = 3
erased from map    = 1, remain size = 2
```

- `erased from vector = 3`：直接返回被删元素个数，所有偶数 `{2, 4, 6}` 在一趟扫描中安全移除。

---

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 能画出三种容器的常见实现模型并说明哪些尺寸与组织方式由实现决定。
- [ ] 能从强异常安全回滚角度精准解释为什么移动可能抛出且元素可复制时，`vector` 扩容常选择复制，并讨论只能移动时的例外。
- [ ] 已独立编译运行 `exp1_vec_move.cpp`、`exp2_stability.cpp` 与 `exp3_erase_if.cpp`，并牢记各容器增删时的迭代器 vs 引用/指针失效边界。

## 规则依据

[C++20 工作草案 N4861 · vector.modifiers](https://github.com/cplusplus/draft/blob/n4861/source/containers.tex#L5984)　核对要点为插入与擦除操作对迭代器和引用的影响。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-34_constexpr_consteval与constinit体系]]
- **下一课**　[[CPP-36_Lambda闭包匿名类与std_function成本]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

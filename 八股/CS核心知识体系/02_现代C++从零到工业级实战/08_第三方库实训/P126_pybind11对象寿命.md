# P126　pybind11对象寿命

<!-- roadmap135:begin -->
## P126

[返回 CPP-28 · 弱引用如何打断环，何时又会失去目标](<../04_智能指针与现代内存模型/CPP-28_weak_ptr破除循环引用与弱引用缓存.md>)　先完成语言主线，再按本节要求准备外部环境。

**pybind11**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 两份程序均已运行

> [!abstract] 本课定位
> 用 pybind11 嵌入实验追踪解释器、包装器和被借用对象的寿命。
>
> 对照主课的这个问题重新推导一遍。缓存命中后再取一次 lock 有什么问题？
>
> **按 PDF 编号浏览**　[P125 gRPC截止时间](<P125_gRPC截止时间.md>) ← 本课 → [P127 fmt格式串](<P127_fmt格式串.md>)

### 一、调用结束了，Python 对象为什么还能牵涉到 C++ 析构

一个 C++ 应用把计算函数交给 Python 脚本使用。调用结果始终正确，程序退出时却偶发访问冲突。

另一个构建甚至还没调用计算函数，就在解释器初始化附近崩溃。遇到这样的现象，先把问题拆成二进制兼容、解释器是否仍存活、暴露出去的 C++ 对象是否仍然有效三层，再决定该观察哪条路径。

> [!summary] 核心结论
> pybind11 包装器通常持有 Python 引用，析构时可能操作引用计数。先构造解释器守卫，再在其作用域内构造包装器，使包装器先销毁。返回借用对象还要考虑父对象及其底层存储。

### 二、核心原理分步推演

#### 2.1　沿着 twice(6) 追一次类型转换

scoped_interpreter 建立运行环境。cpp_function 把一个接收 int 的 C++ 可调用对象包装成 Python 可调用对象。以整数 6 调用它时，参数跨过包装边界，绑定层负责把对象转换到声明要求的 C++ 类型，执行乘法后再把结果包装成 Python 对象。result.cast<int>() 又把结果取回 C++。示例的 12 表明这一组小整数可以往返。它没有覆盖大整数越界、类型转换失败或脚本抛异常等分支。

#### 2.2　逆序析构怎样保证解释器仍在

包装对象通常管理 Python 引用，离开作用域时可能减少引用计数，进而触发更多清理逻辑。守卫最先创建，函数对象随后创建，result 最后创建。

因此退出时先销毁 result，再释放函数包装，最后才由守卫结束解释器。

若把包装器藏进一个寿命更长的静态对象中，局部作用域的顺序就不足以保证安全。后台任务也应先结束，再销毁它们可能触及的解释器资源。

#### 2.3　借用关系里还有第二个时钟

设 C++ 的 Parent 内部持有一个 vector，Python 取得其中某个元素的引用。为子对象设置合适的保活关系可以让 Parent 在访问期间仍存在。

若 Parent 自己又扩容了 vector，旧元素地址依旧会失效。要分别回答“谁让父对象活着”和“谁让内部地址不移动”。返回值副本、稳定标识重新查找以及限制修改期都是可能方案，取决于调用者是否必须观察实时变化。

#### 2.4　逐项对照与预期结果

| 阶段 | 资源或转换 | 必须满足的条件 |
|---|---|---|
| 初始化 | 解释器运行时 | 头与实际动态库匹配 |
| 包装 | 保存可调用对象 | 运行时可用 |
| 调用 | 整数往返 | 输入可按函数签名转换 |
| 回收结果 | 释放Python引用 | 解释器仍存活 |
| 关闭 | 守卫结束运行时 | 包装器和相关任务已退场 |

### 三、动手实践

#### 执行图解

把 C++ 容器的内部对象暴露给 Python 时先决定是副本还是借用。测试删除父对象后子对象的保活策略。即使父对象仍活着，容器扩容也可能使引用失效。


```mermaid
flowchart TD
    N0["启动解释器"]
    N0 --> N1["注册C++函数"]
    N1 --> N2["Python对象调用"]
    N2 --> N3["转换回int"]
    N3 --> N4["关闭解释器"]
```

#### 完整实验

依赖与环境　pybind11 3.0.1 和 Python 3.14 开发头、解释器与导入库，三者架构一致。

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#include <cassert>
#include <pybind11/embed.h>

// pybind11 包装器通常持有 Python 引用，析构时可能操作引用计数。
namespace py = pybind11;

int main() {
    // 解释器最后销毁，使函数对象和调用结果释放时解释器仍可工作。
    py::scoped_interpreter runtime{};

    py::cpp_function twice([](int x) { return x * 2; });

    py::object result = twice(6);
    // 预期结果　Python 桥接调用返回 12
    assert(result.cast<int>() == 12);
}
```

**预期结果**　Python 桥接调用返回 12。

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P126 LANGUAGES CXX)
find_package(pybind11 CONFIG REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE pybind11::embed)
```

**Windows 自由线程构建**　使用 CPython 3.14t 的头与 python314t.dll 时，本机还需要编译选项 `-DPy_GIL_DISABLED=1`，或对 lab 设置 `target_compile_definitions(lab PRIVATE Py_GIL_DISABLED=1)`。省略该宏的初次运行在 PyType_HasFeature 中访问冲突。匹配宏后重编并运行通过。此选项只适用于相应自由线程构建。

#### 第二实验　把保活与地址稳定拆成两个可测条件

用共享所有者模拟包装器保活关系。扩容前保存逻辑下标，扩容后通过仍存活的父对象重新定位。程序不会保留或读取已失效的元素指针。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <cassert>
#include <memory>
#include <vector>

int main() {
    using Parent = std::vector<int>;
    auto parent = std::make_shared<Parent>(1, 7);
    std::weak_ptr<Parent> probe = parent;
    {
        auto keeper = parent;
        auto index = std::size_t{0};
        parent.reset();
        assert(!probe.expired()); // 父对象仍在。
        auto old_capacity = keeper->capacity();
        keeper->reserve(old_capacity + 1); // 原元素地址失效。
        assert(keeper->at(index) == 7);    // 重新定位，取值成功。
    }
    assert(probe.expired());
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["阶段"]
    S --> A0["初始化"]
    A0 --> B0["头与实际动态库匹配"]
    S --> A1["包装"]
    A1 --> B1["运行时可用"]
    S --> A2["调用"]
    A2 --> B2["输入可按函数签名转换"]
    S --> A3["回收结果"]
    A3 --> B3["解释器仍存活"]
    S --> A4["关闭"]
    A4 --> B4["包装器和相关任务已退场"]
```

#### 为什么第一次构建成功，运行却在类型检查处失败？

本机自由线程 CPython 3.14t 实验中，链接到 python314t.dll 但消费端编译设置未匹配，调试器停在 PyType_HasFeature。补上对应宏并重新编译后通过。这条证据只适用于该构建组合。排查其他机器时应重新记录解释器路径、头目录、导入库、实际加载模块、架构和线程构建方式，避免把同一个宏套到普通解释器上。

### 五、面试自测与追问

#### 面试自测

**嵌入式解释器中对象应按什么顺序销毁？**

> [!answer]- 展开参考回答
> pybind11 包装器通常持有 Python 引用，析构时可能操作引用计数。结合程序说明时，解释器最后销毁，使函数对象和调用结果释放时解释器仍可工作。

**追问　如何分辨两类退出故障？**

> [!question]- 展开推理
> 先把测试缩减为仅创建解释器再退出，随后逐层加入函数包装、真实调用和全局缓存。若第一步已失败，先查运行时匹配；若只有加入缓存后才在退出期间失败，记录缓存清理时机，验证它是否晚于解释器守卫析构。避免直接运行已知会使用失效对象的反例。

### 六、实战练习与通关验收

#### 实战练习

把返回值换成内部成员并比较复制与 reference_internal，记录父对象析构时机。

> [!tip]- 验收思路与错误定位
> 拆开解释器作用域和包装对象作用域，先释放所有 Python 对象再结束解释器。Windows 自由线程解释器还要匹配编译宏与动态库，二者不一致可能在调用转换器之前就发生 ABI 故障。

#### 综合任务

把调用逻辑放进独立内层作用域，记录进入解释器、建立函数、取值、离开内层、结束解释器五个事件。再为非法类型参数增加受控的异常处理，确保错误发生后仍能按原顺序清理，并附上解释器构建信息。

- [ ] 能用自己的例子讲清“沿着 twice(6) 追一次类型转换”。
- [ ] 能结合实验回答“为什么第一次构建成功，运行却在类型检查处失败？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


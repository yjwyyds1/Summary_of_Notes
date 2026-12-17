# P128　OpenCL工作项边界

<!-- roadmap135:begin -->
## P128

[返回 CPP-25 · 对象对齐、尾部填充与伪共享](<../04_智能指针与现代内存模型/CPP-25_内存对齐alignas结构体填充与伪共享.md>)　先完成语言主线，再按本节要求准备外部环境。

**opencl**

[全部实验](<../06_Roadmap专题实训/逐课实验导航.md>) · [PDF 路径](<../06_Roadmap专题实训/PDF逐项对照/原图路径.md>) · C++20 · 两份程序均已运行

> [!abstract] 本课定位
> 沿 OpenCL 主机代码、设备程序和命令队列检查缓冲区边界。
>
> 对照主课的这个问题重新推导一遍。如何区分对象小与程序快？
>
> **按 PDF 编号浏览**　[P127 fmt格式串](<P127_fmt格式串.md>) ← 本课 → [P129 range-v3惰性组合](<P129_range-v3惰性组合.md>)

### 一、只有三个整数，为什么发出四个工作项

在 CPU 上写循环时，循环上界通常就是数组长度。换到 OpenCL 后，主机先决定发出多少个工作项，设备端每个工作项再根据自己的编号选择触碰哪些元素。只要这两个数量来自不同的变量，数组长度和执行范围就可能分离。示例故意使用三个元素与四个工作项，让最后一个编号暴露这条边界。

> [!summary] 核心结论
> 全局工作项数量可为满足布局而上取整，最后几项可能没有对应元素。主机端缓冲区只保存真实长度，越界工作项必须在任何访问前返回。阻塞读依赖默认顺序队列。

### 二、核心原理分步推演

#### 2.1　从平台到队列，谁负责什么

平台提供一组设备。选择设备后建立上下文，缓冲区、程序和命令队列都需要在兼容的上下文中使用。队列把写入、内核执行和读回等命令提交给指定设备。选第一个平台和设备只是为了缩短演示，生产程序还要核对设备类型、驱动、资源上限和所需能力。设备根本没被枚举出来时，修改内核源码不会解决问题。

#### 2.2　主机编译与设备编译为什么会分别失败

C++ 编译器看到内核时，它只是一段字符串。主机程序成功生成可执行文件，说明包装器调用和加载器链接通过。执行 prog.build 时，设备工具链才处理内核源码。此处出现错误应同时记录设备名称、内核版本、构建选项和对应设备的构建日志。示例用 try 捕获构建阶段错误，其他阶段如枚举或分配失败要在外围另行处理。运行时错误需要按照失败发生的 API 定位。

#### 2.3　从三个元素推导实际读写范围

主机数组有三个 int，缓冲区字节数取自整个数组的 sizeof。设备端取得第一维的全局编号 i。编号 0、1、2 各自只读写一个不同元素，编号 3 先检查条件，因此不会访问数组。检查必须在第一次读取之前。

若主机改成指针参数，sizeof 指针只得到地址大小，应显式传入长度，并先检查长度乘元素大小能否表示。跨平台时还要确认主机元素与设备 int 的宽度匹配。

#### 2.4　逐项对照与预期结果

| 全局编号 | 工作项读取与写回 | 结果 |
|---|---|---|
| 0 | 读1并乘二 | 写2 |
| 1 | 读2并乘二 | 写4 |
| 2 | 读3并乘二 | 写6 |
| 3 | 条件不满足 | 无内存访问 |
| 主机读回 | 等待前序命令 | 得到2、4、6 |

### 三、动手实践

#### 执行图解

OpenCL 主机侧选择设备、创建上下文和队列、编译内核、传入缓冲区、提交工作并读回。用长度非工作组整数倍的数组验证边界，分别计传输与计算时间。


```mermaid
flowchart TD
    N0["查询平台"]
    N0 --> N1["选择设备"]
    N1 --> N2["创建队列"]
    N2 --> N3["编译内核"]
    N3 --> N4["提交4项"]
    N4 --> N5["读回3项"]
```

#### 完整实验

依赖与环境　OpenCL 1.2 接口、CLHPP 头、ICD 加载器和可用设备。无平台时异常也可能在枚举阶段抛出。

将下面的程序保存为 `demo.cpp`。保留断言，勿定义 `NDEBUG`。

```cpp
#define CL_HPP_ENABLE_EXCEPTIONS
#define CL_HPP_TARGET_OPENCL_VERSION 120
#define CL_HPP_MINIMUM_OPENCL_VERSION 120
#include <CL/opencl.hpp>
#include <cassert>
#include <iostream>
#include <vector>

int main() {
    // 只有前三个工作项可以触碰缓冲区，第四个工作项必须跳过访问。
    std::vector<cl::Platform> ps;
    cl::Platform::get(&ps);
    if (ps.empty())
        return 1;

    std::vector<cl::Device> ds;
    ps.front().getDevices(CL_DEVICE_TYPE_ALL, &ds);
    if (ds.empty())
        return 2;

    cl::Context ctx(ds.front());
    cl::CommandQueue queue(ctx, ds.front());

    cl::Program prog(ctx, "__kernel void twice(__global int* a){size_t "
                          "i=get_global_id(0);if(i<3)a[i]*=2;}");

    // 保留设备端编译日志，主机端编译通过仍可能在这里失败。
    try {
        prog.build({ds.front()});
    } catch (const cl::Error &) {
        std::cerr << prog.getBuildInfo<CL_PROGRAM_BUILD_LOG>(ds.front());
        return 3;
    }

    int a[]{1, 2, 3};
    cl::Buffer buf(ctx, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR, sizeof a, a);

    // 为三个有效元素发出四个工作项，最后一个由内核保护。
    cl::Kernel k(prog, "twice");
    k.setArg(0, buf);
    queue.enqueueNDRangeKernel(k, cl::NullRange, cl::NDRange(4));

    queue.enqueueReadBuffer(buf, CL_TRUE, 0, sizeof a, a);
    // 预期结果　读回 2、4、6
    assert(a[0] == 2 && a[1] == 4 && a[2] == 6);
}
```

**预期结果**　读回 2、4、6。

#### CMake 接入

将以下内容保存为同目录的 `CMakeLists.txt`。要求本地已提供可被查找到的依赖包。配置命令可用 `cmake -S . -B build`，再执行 `cmake --build build --config Debug`。

```cmake
cmake_minimum_required(VERSION 3.20)
project(P128 LANGUAGES CXX)
find_package(OpenCL REQUIRED)
add_executable(lab demo.cpp)
target_compile_features(lab PRIVATE cxx_std_20)
target_link_libraries(lab PRIVATE OpenCL::OpenCL)
```

#### 第二实验　在 CPU 上先核对全局范围与保护条件

对每项记录写入次数，以检测漏算和重复计算。它只模拟工作项的编号映射，不能模拟并行时序、内存可见性或设备编译器。这里把输入限制为不超过 31，保证向上取整不会溢出。

> [!example] 独立运行 · C++17
> 提取为 `practice.cpp`，在对应目录执行 `g++ -std=c++17 -Wall -Wextra -pedantic-errors practice.cpp -o practice.exe`，再运行 `.\practice.exe`。本机已通过默认输入与断言。此文件独立编译，不能和含有另一个 main 的 demo.cpp 链接在一起。

```cpp
#include <cassert>
#include <cstddef>
#include <vector>

int main() {
    for (unsigned n : {0u, 1u, 15u, 16u, 17u, 31u}) {
        const unsigned global = ((n + 15) / 16) * 16;
        std::vector<unsigned> data(n), writes(n);
        for (unsigned i = 0; i < n; ++i)
            data[i] = i + 1;
        for (unsigned gid = 0; gid < global; ++gid) {
            // 必须在任何读取、写入之前完成保护。
            if (gid >= n)
                continue;
            data.at(gid) *= 2;
            ++writes.at(gid);
        }
        for (unsigned i = 0; i < n; ++i)
            assert(writes[i] == 1 && data[i] == 2 * (i + 1));
    }
}
```

### 四、对照实验与错误定位

#### 机制与边界

```mermaid
flowchart LR
    S["全局编号"]
    S --> A0["0"]
    A0 --> B0["写2"]
    S --> A1["1"]
    A1 --> B1["写4"]
    S --> A2["2"]
    A2 --> B2["写6"]
    S --> A3["3"]
    A3 --> B3["无内存访问"]
    S --> A4["主机读回"]
    A4 --> B4["得到2、4、6"]
```

#### 为什么这份程序不需要在读回前显式 finish？

本例使用同一个默认顺序队列，内核命令先入队，阻塞式读回随后入队，读回返回时目标主机数组已可读。

若拆成两个队列，不能仅靠两次主机调用的先后顺序推断设备端依赖。要记录内核完成事件并将它加入读操作的等待列表，或者用明确的同步策略。

### 五、面试自测与追问

#### 面试自测

**为何需要在内核里判断下标？**

> [!answer]- 展开参考回答
> 全局工作项数量可为满足布局而上取整，最后几项可能没有对应元素。结合程序说明时，只有前三个工作项可以触碰缓冲区，第四个工作项必须跳过访问。

**追问　怎样解释设备内核比 CPU 快，但整个程序更慢？**

> [!question]- 展开推理
> 本例只有三个数，初始化上下文、运行时编译、命令提交和数据传输都可能远大于三次乘法。先分别测冷启动与复用上下文后的稳定运行，再测写入、计算和读回。启用队列性能记录时要确认时间戳来自同一设备时钟，不能直接和主机绝对时间相减。

### 六、实战练习与通关验收

#### 实战练习

改成 17 个数并发出 32 个工作项，对照 CPU 结果并单独记录内核编译与执行时间。

> [!tip]- 验收思路与错误定位
> 扩大输入时要同步调整内核保护条件、主机缓冲区和读回大小。推荐将逻辑长度作为独立内核参数，避免只改了主机端却仍用常量 3 导致尾项没有被计算。

#### 综合任务

把逻辑长度作为独立内核参数，工作项总数按 16 的倍数向上取整。测试长度 0、1、15、16、17、31，空输入在主机端直接结束。非空输入先按索引生成不同小整数，再逐项与 CPU 对照，故意改变最后一个输入来证明确实处理了尾部。

- [ ] 能用自己的例子讲清“从平台到队列，谁负责什么”。
- [ ] 能结合实验回答“为什么这份程序不需要在读回前显式 finish？”
- [ ] 已记录自己的实验输入、结果和仍需验证的条件。

**主实验验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。配套命令、其他编译器与第三方环境的验收范围见实验导航。

<!-- roadmap135:end -->


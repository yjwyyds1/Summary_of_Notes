## P128

> [!abstract] 第三方库扩展（用到再看）· OpenCL 工作项边界与同步
> **适用场景**：跨平台异构并行计算（GPU 与多核 CPU 加速器），理解对象层级、工作组对齐、越界守卫、内存拷贝与事件同步。
> **返回主课**：[返回 CPP-25 · 内存对齐 alignas 结构体填充与伪共享](<../04_智能指针与现代内存模型/CPP-25_内存对齐alignas结构体填充与伪共享.md>)
> **相邻条目**：[P127 fmt格式串](<P127_fmt格式串.md>) ← 本篇 → [P129 range-v3惰性组合](<P129_range-v3惰性组合.md>)

### 一、核心心智与底层机制

GPU 拥有数千个轻量计算单元，OpenCL 用一套跨厂商抽象把“主机端 C++ 调度”与“设备端 C 风格内核”连起来。理解整个执行模型只需抓住两件事：

- **6 层对象职责清晰**：先找平台与设备，再建上下文与命令队列，编译程序取出内核，创建设备缓冲区并提交任务。
- **对齐总数 `global_work_size` 与真实长度 `n` 分离**：为了凑齐工作组大小 `local_work_size`，常向上取整发出多余工作项；**越界工作项必须在任何数组读写前直接返回**。

```mermaid
flowchart TD
    A["Platform (厂商实现) -> Device (GPU CPU)"] --> B["Context (统一管理缓冲与程序)"]
    B --> C["CommandQueue (顺序或乱序派发)"]
    B --> D["Program::build 编译内核字符串"]
    D -- 失败 --> E["读取 CL_PROGRAM_BUILD_LOG"]
    D -- 成功 --> F["Kernel 设置参数 (Buffer 与真实长度 n)"]
    B --> G["Buffer 分配并上传主机数据"]
    F --> H["enqueueNDRangeKernel (global 向上对齐 local)"]
    G --> H
    H --> I{"内核判断 gid < n ?"}
    I -- 否 --> J["直接 return 不访存"]
    I -- 是 --> K["执行元素计算"]
    K --> L["Event 依赖等待 或 顺序队列阻塞读回"]
```

### 二、高频常用 API 与用法逐个拆解

#### 1. 核心 6 层对象

| 对象 | 职责 | 常见陷阱 |
| --- | --- | --- |
| `cl::Platform` | 驱动提供的厂商实现 | 一台机器可能有多个平台 |
| `cl::Device` | 具体计算设备（GPU CPU） | 需按 `CL_DEVICE_TYPE_GPU` 筛选 |
| `cl::Context` | 绑定设备，管理内存与程序 | 缓冲不能跨无关 Context 共用 |
| `cl::CommandQueue` | 提交内核与拷贝命令 | 区分顺序队列与乱序队列 |
| `cl::Buffer` | 设备端线性内存块 | `sizeof` 只对真数组有效 |
| `cl::Kernel` | 从 `Program` 抽出的可执行入口 | `setArg` 索引从 0 开始逐个对齐 |

#### 2. `global_work_size` 与 `local_work_size`

- **`global_work_size`**：本次提交的逻辑工作项（线程）总数。
- **`local_work_size`**：每个工作组（Work-group）内包含的工作项数。在 OpenCL 1.x 中，显式指定 `local` 时 `global` 必须是 `local` 的整数倍。
- **编号关系**（以一维为例）：`get_global_id(0) == get_group_id(0) * get_local_size(0) + get_local_id(0)`。
- **向上取整公式**：`global = ((n + local - 1) / local) * local`（工程大数需先防 `n + local - 1` 溢出）。

#### 3. 边界守卫 `if (gid >= n) return;`

- **普通逐元素内核**：直接放在内核开头，`if (gid >= n) return;`，彻底阻止尾部多余工作项越界读写 `__global` 内存。
- **涉及工作组同步屏障时**：若内核后面使用了 `barrier(CLK_LOCAL_MEM_FENCE)`，**不能**让部分工作项提前 `return` 跳过屏障，否则同组线程会死锁。此时应改为条件读写：`if (gid < n) { local_buf[lid] = a[gid]; } else { local_buf[lid] = 0; } barrier(...);`。

#### 4. 主机与设备内存拷贝

- **常用标志**：`CL_MEM_READ_ONLY`（内核只读）、`CL_MEM_WRITE_ONLY`（内核只写）、`CL_MEM_READ_WRITE`（读写）；叠加 `CL_MEM_COPY_HOST_PTR` 可在创建缓冲时直接从主机指针拷贝初值。
- **显式拷贝**：`enqueueWriteBuffer`（主机到设备）与 `enqueueReadBuffer`（设备到主机）。
- **阻塞 vs 非阻塞**：`CL_TRUE` 会等到拷贝真正完成才返回；`CL_FALSE` 立即返回，主机在等待事件完成前**不得**读写该主机缓冲区。

#### 5. 事件同步与错误处理

- **`cl::Event` 等待链表**：多队列或乱序队列里，前序操作产出 `cl::Event ev1`，后续命令通过 `&wait_list` 参数等待 `ev1` 完成，比粗暴调用全局 `queue.finish()` 更精细。
- **两种错误处理**：
  - 定义 `#define CL_HPP_ENABLE_EXCEPTIONS`：OpenCL 报错会抛出 `cl::Error`，可读取 `e.what()` 与 `e.err()`。
  - 不开启异常：检查每个接口返回的 `cl_int`，仅 `CL_SUCCESS`（值为 `0`）表示成功。
- **内核编译日志**：主机编译器只把内核当普通 C 字符串，语法错误只在运行期 `prog.build` 暴露，失败务必提取 `CL_PROGRAM_BUILD_LOG`。

#### 6. CMake 接入

```cmake
find_package(OpenCL REQUIRED)

add_executable(ocl_demo main.cpp)
target_link_libraries(ocl_demo PRIVATE OpenCL::OpenCL)
# 若使用 CLHPP C++ 头文件 <CL/opencl.hpp>，需确保已安装 OpenCL-CLHPP
```

### 三、完整可抄用的实战代码模板

#### 模板 1：真实 OpenCL C++ 向量加法（含对齐、`cl::Event` 与构建日志）

```cpp
#define CL_HPP_ENABLE_EXCEPTIONS       // 开启后错误码转为 cl::Error 异常
#define CL_HPP_TARGET_OPENCL_VERSION 120
#define CL_HPP_MINIMUM_OPENCL_VERSION 120
#include <CL/opencl.hpp> // OpenCL C++ 封装头文件
#include <cassert>       // assert
#include <cstddef>       // std::size_t
#include <iostream>      // std::cerr
#include <vector>        // std::vector

int main() {
    // 1. 枚举平台与设备
    std::vector<cl::Platform> platforms;
    cl::Platform::get(&platforms);
    if (platforms.empty()) return 1;

    std::vector<cl::Device> devices;
    platforms.front().getDevices(CL_DEVICE_TYPE_ALL, &devices);
    if (devices.empty()) return 2;

    // 2. 创建上下文与默认顺序命令队列
    cl::Context ctx(devices.front());
    cl::CommandQueue queue(ctx, devices.front());

    // 3. 设备端内核：逻辑长度 n 作为参数传入，严禁写死常量
    const char* src = R"(
        __kernel void vec_add(__global const float* a,
                              __global const float* b,
                              __global float* c,
                              const unsigned int n) {
            size_t gid = get_global_id(0);
            if (gid >= n) return; // 越界保护：必须在任何访存之前
            c[gid] = a[gid] + b[gid];
        }
    )";

    cl::Program prog(ctx, src);
    try {
        prog.build({devices.front()});
    } catch (const cl::Error& e) {
        // 运行期编译失败时必须读取该设备的构建日志
        std::cerr << "Build failed (" << e.err() << "):\n"
                  << prog.getBuildInfo<CL_PROGRAM_BUILD_LOG>(devices.front()) << '\n';
        return 3;
    }

    // 4. 准备主机端数据（故意选非 16 倍数长度 19）
    constexpr unsigned int n = 19;
    constexpr std::size_t bytes = n * sizeof(float);
    std::vector<float> a(n, 1.5f), b(n, 2.5f), c(n, 0.0f);

    // 5. 分配设备缓冲并显式写入（使用事件记录写入完成）
    cl::Buffer buf_a(ctx, CL_MEM_READ_ONLY, bytes);
    cl::Buffer buf_b(ctx, CL_MEM_READ_ONLY, bytes);
    cl::Buffer buf_c(ctx, CL_MEM_WRITE_ONLY, bytes);

    cl::Event ev_a, ev_b, ev_kernel;
    queue.enqueueWriteBuffer(buf_a, CL_FALSE, 0, bytes, a.data(), nullptr, &ev_a);
    queue.enqueueWriteBuffer(buf_b, CL_FALSE, 0, bytes, b.data(), nullptr, &ev_b);

    // 6. 设置内核参数，按工作组大小 16 向上对齐 global_work_size = 32
    cl::Kernel kernel(prog, "vec_add");
    kernel.setArg(0, buf_a);
    kernel.setArg(1, buf_b);
    kernel.setArg(2, buf_c);
    kernel.setArg(3, n);

    const std::size_t local = 16;
    const std::size_t global = ((n + local - 1) / local) * local; // 32

    // 传入事件依赖列表（即便乱序队列也保证写入完成后再启动内核）
    std::vector<cl::Event> write_done{ev_a, ev_b};
    queue.enqueueNDRangeKernel(kernel, cl::NullRange,
                               cl::NDRange(global), cl::NDRange(local),
                               &write_done, &ev_kernel);

    // 7. 等待内核事件并阻塞读回结果
    std::vector<cl::Event> kernel_done{ev_kernel};
    queue.enqueueReadBuffer(buf_c, CL_TRUE, 0, bytes, c.data(), &kernel_done);

    for (unsigned int i = 0; i < n; ++i) {
        assert(c[i] == 4.0f);
    }
    return 0;
}
```

#### 模板 2：纯标准 C++17 模拟 NDRange 对齐、防溢出与越界统计

用 `g++ -std=c++17 -Wall -Wextra -Wpedantic` 直接编译运行，验证工作组对齐与每个有效元素恰好被计算一次。注意它验证的是索引映射逻辑，不能替代真机 GPU 时序测试。

```cpp
#include <cassert> // assert
#include <cstddef> // std::size_t
#include <limits>  // std::numeric_limits
#include <vector>  // std::vector

// 安全向上取整到 group_size 的整数倍，先判断是否会无符号溢出
bool align_up(std::size_t n, std::size_t group_size, std::size_t* out) {
    if (group_size == 0) return false;
    if (n == 0) {
        *out = 0;
        return true;
    }
    const std::size_t rem = n % group_size;
    const std::size_t pad = (rem == 0) ? 0 : (group_size - rem);
    if (n > std::numeric_limits<std::size_t>::max() - pad) {
        return false; // 溢出拒绝
    }
    *out = n + pad;
    return true;
}

int main() {
    constexpr std::size_t local = 16;
    const std::size_t cases[]{0, 1, 15, 16, 17, 31};
    for (std::size_t n : cases) {
        std::size_t global = 0;
        assert(align_up(n, local, &global));
        assert(global % local == 0);
        assert(global >= n);

        std::vector<int> data(n, 3);
        std::vector<int> writes(n, 0);
        const std::size_t num_groups = global / local;

        // 模拟工作组与组内线程编号映射
        for (std::size_t grp = 0; grp < num_groups; ++grp) {
            for (std::size_t lid = 0; lid < local; ++lid) {
                const std::size_t gid = grp * local + lid;
                if (gid >= n) {
                    continue; // 越界保护
                }
                data.at(gid) *= 2;
                ++writes.at(gid);
            }
        }

        for (std::size_t i = 0; i < n; ++i) {
            assert(writes[i] == 1 && data[i] == 6);
        }
    }
    return 0;
}
```

### 四、生产最常踩的 3 个坑（错对同框）

**坑 1：忽略 `global > n`，内核直接读写 `a[gid]`**

```c
// 错：n=19 而 global=32 时，gid=19..31 会越界踩坏相邻显存
__kernel void bad_scale(__global int* a) {
    size_t gid = get_global_id(0);
    a[gid] *= 2;
}

// 对：显式传入 n，在任何数组读写前拦截越界工作项
__kernel void good_scale(__global int* a, const unsigned int n) {
    size_t gid = get_global_id(0);
    if (gid >= n) return;
    a[gid] *= 2;
}
```

**坑 2：在 `barrier` 之前让部分线程提前 `return`**

```c
// 错：尾部工作项提前 return，组内其余线程会永久卡在 barrier 造成死锁
__kernel void bad_reduce(__global int* a, __local int* tile, const unsigned int n) {
    size_t gid = get_global_id(0);
    size_t lid = get_local_id(0);
    if (gid >= n) return; // 跳过下面的 barrier！
    tile[lid] = a[gid];
    barrier(CLK_LOCAL_MEM_FENCE);
}

// 对：用零值填充越界槽位，保证组内全部工作项都抵达 barrier
__kernel void good_reduce(__global int* a, __local int* tile, const unsigned int n) {
    size_t gid = get_global_id(0);
    size_t lid = get_local_id(0);
    tile[lid] = (gid < n) ? a[gid] : 0;
    barrier(CLK_LOCAL_MEM_FENCE);
}
```

**坑 3：对函数形参指针用 `sizeof`，或非阻塞读回后立刻读取**

```cpp
// 错：arr 退化为指针，sizeof(arr) 只有 8 字节；且 CL_FALSE 尚未完成就读数据
void upload_and_read(cl::CommandQueue& q, cl::Buffer& buf, float* arr) {
    q.enqueueReadBuffer(buf, CL_FALSE, 0, sizeof(arr), arr);
    std::cout << arr[0] << '\n'; // 竞态与字节数全错
}

// 对：显式传元素数量并乘 sizeof(float)，阻塞读回或显式等待 Event
void upload_and_read_ok(cl::CommandQueue& q, cl::Buffer& buf, float* arr, std::size_t n) {
    q.enqueueReadBuffer(buf, CL_TRUE, 0, n * sizeof(float), arr);
    std::cout << arr[0] << '\n';
}
```

### 五、记忆锚点与高频自测问答

- **对齐归对齐，边界归边界**：`global` 满足工作组倍数，内核必写 `if (gid >= n)`。
- **有屏障不提前退**：带 `barrier` 时越界项填中性值（如 0），全员过屏障再退出。
- **报错先看构建日志**：运行期 `prog.build` 失败必抓 `CL_PROGRAM_BUILD_LOG`。
- **同步靠队列或事件**：乱序队列和多队列绝不靠主机提交顺序猜完成时机。

**1. 只有 19 个元素，为什么 `global_work_size` 却经常设为 32？**

> [!answer]- 展开参考回答
> GPU 以工作组（Work-group）为单位调度计算资源，且 OpenCL 1.x 要求显式指定 `local_work_size` 时 `global` 必须是 `local` 的整数倍。向上取整到 32 后，再在内核里通过 `if (gid >= n) return;` 让多出的 13 个线程安全空转。

**2. `get_global_id(0)`、`get_group_id(0)`、`get_local_id(0)` 三者是什么关系？**

> [!answer]- 展开参考回答
> 满足 `get_global_id(0) == get_group_id(0) * get_local_size(0) + get_local_id(0)`。`group_id` 定位所属工作组，`local_id` 定位组内偏移（常用于索引 `__local` 共享内存），`global_id` 定位全局数组元素。

**3. 什么时候不能简单写 `if (gid >= n) return;`？**

> [!answer]- 展开参考回答
> 当内核后续包含工作组同步屏障 `barrier(CLK_LOCAL_MEM_FENCE)` 时。OpenCL 要求同组所有工作项都必须执行到同一处屏障，提前 `return` 会导致未定义行为或死锁，应改为给越界项赋中性值并照常到达屏障。

**4. `enqueueReadBuffer` 最后一个阻塞参数 `CL_FALSE` 与 `CL_TRUE` 有什么区别？**

> [!answer]- 展开参考回答
> `CL_TRUE` 会阻塞主机线程直到数据拷贝回主机内存完成，返回后立即可读；`CL_FALSE` 只是把拷贝命令投进队列就立即返回，主机必须等待关联的 `cl::Event` 或 `queue.finish()` 完成后才能读取目标数组。

**5. 为什么 GPU 算力很高，但用 OpenCL 跑 100 个数的向量加法反而比单线程 CPU 慢得多？**

> [!answer]- 展开参考回答
> 创建上下文、运行期编译内核、命令调度以及主机到设备的 PCIe 拷贝都有毫秒级固定开销。小数据量下传输与启动成本远超计算收益。做性能评估应拆开统计冷启动、拷贝耗时与热内核执行耗时。

**6. OpenCL 启用 `#define CL_HPP_ENABLE_EXCEPTIONS` 与不启用分别怎么查错？**

> [!answer]- 展开参考回答
> 启用后所有非 `CL_SUCCESS` 错误都会抛出 `cl::Error`（可通过 `e.err()` 拿错误码）；不启用时需给调用传入 `cl_int* err` 参数或检查返回值是否等于 `CL_SUCCESS`。无论哪种方式，内核编译失败都要额外读取 `CL_PROGRAM_BUILD_LOG`。

| 自测题号 | 0 分（不会） | 1 分（模糊） | 2 分（基本会） | 3 分（透彻能写） |
| --- | --- | --- | --- | --- |
| 第 1 题（向上取整） | ☐ | ☐ | ☐ | ☐ |
| 第 2 题（三编号公式） | ☐ | ☐ | ☐ | ☐ |
| 第 3 题（barrier 死锁） | ☐ | ☐ | ☐ | ☐ |
| 第 4 题（阻塞非阻塞） | ☐ | ☐ | ☐ | ☐ |
| 第 5 题（端到端开销） | ☐ | ☐ | ☐ | ☐ |
| 第 6 题（错误处理） | ☐ | ☐ | ☐ | ☐ |

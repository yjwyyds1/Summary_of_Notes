## P122

> [!abstract] 第三方库扩展（用到再看）· TensorFlow 张量布局
> **适用场景**：C++ 推理服务中正确校验输入输出张量的 `dtype`、秩、形状、NHWC 与 NCHW 内存排布步长，并守住零拷贝借用缓冲区的生命周期契约。
> **返回主课**：[返回 CPP-13 · 用 span 把地址和长度一起交给算法](<../02_复合类型、借用视图与内存生命周期/CPP-13_std_span连续内存视图与读写边界.md>)
> **相邻条目**：[P121 POCO配置错误](<P121_POCO配置错误.md>) ← 本篇 → [P123 Protobuf二进制往返](<P123_Protobuf二进制往返.md>)

### 一、核心心智与底层机制

内存中连续存放着 `1 2 3 4` 四个浮点数，但训练端按 `2×2` 解释，推理端按 `1×4` 解释，算子结果截然不同。如果模型要求 `NHWC`（TensorFlow CPU 默认），却把 PyTorch 导出的 `NCHW` 缓冲直接塞进去，程序甚至**不会报错**，只会静默吐出毫无意义的预测分数。

张量的完整语义由三部分组成：**原始字节块 + `dtype`（元素类型）+ `shape`（各轴长度与排布语义）**。

四维图像张量最核心的两种内存排布（`N` 批次 `H` 高 `W` 宽 `C` 通道）：

- **NHWC**（通道最后，TensorFlow CPU OpenCV 默认）：同一像素的 R G B 紧挨着，下标公式为 `((n * H + h) * W + w) * C + c`，步长 `[H*W*C, W*C, C, 1]`。
- **NCHW**（通道优先，PyTorch cuDNN 常见）：同一通道的整张二维平面紧挨着，下标公式为 `((n * C + c) * H + h) * W + w`，步长 `[C*H*W, H*W, W, 1]`。

牢记一条铁律：**`reshape` 只改元数据不搬动元素；修改轴顺序（如 NCHW ↔ NHWC）必须显式 `transpose` 重排内存字节**。

```mermaid
flowchart TD
    A["接收输入/输出张量"] --> B{"指针非空且 dtype 匹配?"}
    B -- 否 --> E["直接拒绝: 不获取类型视图"]
    B -- 是 --> C{"秩 dims() 与各轴长度匹配?"}
    C -- 否 --> E
    C -- 是 --> D["防溢出校验总元素数与字节容量"]
    D -- 不足 --> E
    D -- 通过 --> F{"排布与模型约定一致?"}
    F -- 否 --> G["显式 transpose 重排 NHWC 与 NCHW"]
    F -- 是 --> H["零拷贝访问并保活底层缓冲直至 Run() 结束"]
```

短词对照（NHWC 与 NCHW 排布对比）：

| 排布 | 最内层连续轴 | 下标公式 | 常见生态 |
| --- | --- | --- | --- |
| `NHWC` | 通道 `C` | `((n*H + h)*W + w)*C + c` | TensorFlow CPU OpenCV |
| `NCHW` | 宽度 `W` | `((n*C + c)*H + h)*W + w` | PyTorch cuDNN ONNX |

### 二、高频常用 API 与用法逐个拆解

#### 1. `tensorflow::Tensor` 与 `tensorflow::TensorShape`（`tensorflow/core/framework/tensor.h`）

解决什么问题：封装带引用计数的张量存储、`dtype` 与维度元数据。

- **高频元数据接口**：
  - `t.dtype()`：返回 `DT_FLOAT` `DT_INT32` `DT_UINT8` `DT_INT64` 等枚举。
  - `t.dims()`：返回张量的秩（如 4D 图像张量返回 `4`）。
  - `t.dim_size(axis)`：返回第 `axis` 维的长度（注意从 `0` 开始）。
  - `t.NumElements()`：返回总元素个数。
  - `t.TotalBytes()`：返回底层字节数。
- **常见陷阱**：模型签名的动态维度常写作 `-1`（如 `[-1, 224, 224, 3]`），运行时实际输入张量的每一维必须 `> 0`（或显式允许空 batch `0`）。

#### 2. `matrix<T>()` `tensor<T, N>()` `flat<T>()` 视图访问

- **核心语义**：这些模板方法**不做隐式类型转换**，也不复制数据，它们只是对同一块底层内存提供不同维度的索引视角。
- **硬前提**：调用 `t.tensor<float, 4>()` 之前必须先确认 `t.dtype() == DT_FLOAT && t.dims() == 4`，否则会触发运行时 `CHECK` 崩溃或异常。
- **性能提示**：大批量填充数据时直接用 `t.flat<float>().data()` 或 `std::memcpy`（前提是源布局与目标布局完全一致），避免逐像素多重索引开销。

#### 3. 零拷贝借用外部缓冲区与生命周期

在 C++ 高吞吐推理中，常希望直接借用上游分配的对齐内存而不额外拷贝。

- **TensorFlow C API 写法**：`TF_NewTensor(type, dims, num_dims, data, len, deallocator, deallocator_arg)`。它把 `data` 直接挂进张量，并在张量引用计数归零时调用你的 `deallocator` 回调。
- **生死铁律**：
  - 绝不能把局部栈数组或马上释放的 `std::vector::data()` 交给零拷贝张量。
  - 如果传入空释放函数或外部仍要复用缓冲，必须保证**在推理 `Run()` 返回且没有异步输出仍引用该缓冲之前**，底层内存不被释放、覆写或扩容。

#### 4. CMake 与 ABI 常见构建坑

- 依赖目标通常是 `tensorflow_cc` 与 `tensorflow_framework`（或 C API 的 `libtensorflow`）。
- **Linux 高频崩溃坑**：预编译 libtensorflow 可能使用旧版 `_GLIBCXX_USE_CXX11_ABI=0`，而你的工程默认是 `1`，链接时会出现大量 `std::string` 未定义符号；必须保持业务代码与预编译库 ABI 一致，或优先考虑边界更干净的 **TensorFlow C API**（`c_api.h`）隔离 C++ ABI。

### 三、完整可抄用的实战代码模板

#### 模板 1：真实 TensorFlow C++ 输入校验与 C API 零拷贝借用骨架

```cpp
#include <cstddef>
#include <cstdint>
#include <stdexcept>
#include <tensorflow/core/framework/tensor.h> // tensorflow::Tensor TensorShape DT_FLOAT
// 若使用 C API 零拷贝，则额外包含 <tensorflow/c/c_api.h>

// 校验外部传入的 4D NHWC 浮点图像张量（允许动态 batch >= 1）
void validate_nhwc_input(const tensorflow::Tensor& t,
                         std::int64_t expected_h,
                         std::int64_t expected_w,
                         std::int64_t expected_c) {
    // 1. 先验 dtype：防止 tensor<float, 4>() 运行时崩溃
    if (t.dtype() != tensorflow::DT_FLOAT) {
        throw std::invalid_argument("expected DT_FLOAT tensor");
    }
    // 2. 再验秩
    if (t.dims() != 4) {
        throw std::invalid_argument("expected rank-4 NHWC tensor");
    }
    // 3. 逐轴核对：动态 batch 必须为正，H W C 必须精确匹配
    if (t.dim_size(0) <= 0 || t.dim_size(1) != expected_h ||
        t.dim_size(2) != expected_w || t.dim_size(3) != expected_c) {
        throw std::invalid_argument("NHWC shape mismatch");
    }
}

// 构造并校验输出张量：防御下游模型升级导致的输出形状悄悄变化
const float* read_logits_output(const tensorflow::Tensor& out,
                                std::int64_t expected_batch,
                                std::int64_t num_classes) {
    if (out.dtype() != tensorflow::DT_FLOAT || out.dims() != 2 ||
        out.dim_size(0) != expected_batch || out.dim_size(1) != num_classes) {
        throw std::runtime_error("unexpected output tensor metadata");
    }
    return out.flat<float>().data();
}

// C API 零拷贝示意（用自定义 deallocator 把外部 vector 保活到张量销毁）
/*
void delete_owned_buffer(void* data, size_t len, void* arg) {
    (void)data; (void)len;
    delete static_cast<std::vector<float>*>(arg); // 引用计数归零时安全释放
}
auto* heap_buf = new std::vector<float>(n * h * w * c, 0.0f);
int64_t dims[4] = {n, h, w, c};
TF_Tensor* t = TF_NewTensor(
    TF_FLOAT, dims, 4,
    heap_buf->data(), heap_buf->size() * sizeof(float),
    &delete_owned_buffer, heap_buf);
*/
```

精简 CMake 片段（以 C++ 库或 C API 为例）：

```cmake
cmake_minimum_required(VERSION 3.16)
project(tf_tensor_demo LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# 实际工程中通过环境变量或 CMAKE_PREFIX_PATH 指向 libtensorflow 解压目录
set(TF_ROOT "/opt/libtensorflow" CACHE PATH "Path to TensorFlow SDK")

add_executable(tf_demo main.cpp)
target_include_directories(tf_demo PRIVATE "${TF_ROOT}/include")
target_link_directories(tf_demo PRIVATE "${TF_ROOT}/lib")
target_link_libraries(tf_demo PRIVATE tensorflow) # 若使用 C++ 接口改为 tensorflow_cc tensorflow_framework
```

#### 模板 2：纯标准 C++17 张量校验、NHWC ↔ NCHW 转换与零拷贝保活模拟（可直接编译运行）

用 `N=1 H=2 W=3 C=2` 且全部 `12` 个元素互不相同的非对称样本，直观对比“正确显式转置”与“错误 `reshape`”，同时演示防溢出元素数校验与自定义释放回调保活。

```cpp
#include <cassert>
#include <cstddef>
#include <cstdint>
#include <iostream>
#include <limits>
#include <stdexcept>
#include <vector>

enum class DType { f32, i32, u8 };

constexpr std::size_t dtype_bytes(DType dt) noexcept {
    switch (dt) {
        case DType::f32: return sizeof(float);
        case DType::i32: return sizeof(std::int32_t);
        case DType::u8:  return sizeof(std::uint8_t);
    }
    return 0;
}

// 乘法防溢出：安全计算 shape 各轴乘积（发现 0 或 size_t 溢出时返回 false）
bool checked_numel(const std::vector<std::size_t>& shape, std::size_t& total) noexcept {
    if (shape.empty()) {
        total = 1; // 0 维标量张量有 1 个元素
        return true;
    }
    std::size_t acc = 1;
    for (std::size_t d : shape) {
        if (d == 0) {
            return false; // 此处拒绝空维度输入
        }
        if (acc > std::numeric_limits<std::size_t>::max() / d) {
            return false; // 提前拦截乘法溢出
        }
        acc *= d;
    }
    total = acc;
    return true;
}

// 轻量借用视图：类似 TF_Tensor 的元数据与零拷贝指针（不接管所有权）
struct BorrowedTensorView {
    const void* data = nullptr;
    std::size_t byte_size = 0;
    DType dtype = DType::f32;
    std::vector<std::size_t> shape;
};

// 统一元数据校验：按 空指针 -> dtype -> 秩 -> 形状溢出与容量 顺序检查
void validate_4d_tensor(const BorrowedTensorView& t,
                        DType expected_dtype,
                        std::size_t expected_d1,
                        std::size_t expected_d2,
                        std::size_t expected_d3) {
    if (t.data == nullptr) {
        throw std::invalid_argument("null tensor buffer");
    }
    if (t.dtype != expected_dtype) {
        throw std::invalid_argument("dtype mismatch");
    }
    if (t.shape.size() != 4) {
        throw std::invalid_argument("rank mismatch");
    }
    if (t.shape[0] == 0 || t.shape[1] != expected_d1 ||
        t.shape[2] != expected_d2 || t.shape[3] != expected_d3) {
        throw std::invalid_argument("shape mismatch");
    }
    std::size_t elems = 0;
    if (!checked_numel(t.shape, elems)) {
        throw std::overflow_error("shape element count overflow");
    }
    const std::size_t elem_size = dtype_bytes(t.dtype);
    if (elems > std::numeric_limits<std::size_t>::max() / elem_size ||
        t.byte_size < elems * elem_size) {
        throw std::invalid_argument("backing buffer too small");
    }
}

// 显式转置 NHWC -> NCHW：真正搬动内存元素，而不是只改 shape
std::vector<float> nhwc_to_nchw(const float* src,
                                std::size_t N,
                                std::size_t H,
                                std::size_t W,
                                std::size_t C) {
    std::vector<float> dst(N * C * H * W);
    for (std::size_t n = 0; n < N; ++n) {
        for (std::size_t h = 0; h < H; ++h) {
            for (std::size_t w = 0; w < W; ++w) {
                for (std::size_t c = 0; c < C; ++c) {
                    const std::size_t in_idx = ((n * H + h) * W + w) * C + c;
                    const std::size_t out_idx = ((n * C + c) * H + h) * W + w;
                    dst[out_idx] = src[in_idx];
                }
            }
        }
    }
    return dst;
}

// 显式转置 NCHW -> NHWC
std::vector<float> nchw_to_nhwc(const float* src,
                                std::size_t N,
                                std::size_t C,
                                std::size_t H,
                                std::size_t W) {
    std::vector<float> dst(N * H * W * C);
    for (std::size_t n = 0; n < N; ++n) {
        for (std::size_t c = 0; c < C; ++c) {
            for (std::size_t h = 0; h < H; ++h) {
                for (std::size_t w = 0; w < W; ++w) {
                    const std::size_t in_idx = ((n * C + c) * H + h) * W + w;
                    const std::size_t out_idx = ((n * H + h) * W + w) * C + c;
                    dst[out_idx] = src[in_idx];
                }
            }
        }
    }
    return dst;
}

// 模拟 TF_NewTensor 托管零拷贝所有权：销毁时触发释放回调
struct OwnedZeroCopyTensor {
    using Deallocator = void (*)(void*);
    void* data = nullptr;
    void* ctx = nullptr;
    Deallocator dealloc = nullptr;

    OwnedZeroCopyTensor(void* d, void* c, Deallocator fn)
        : data(d), ctx(c), dealloc(fn) {}
    OwnedZeroCopyTensor(const OwnedZeroCopyTensor&) = delete;
    OwnedZeroCopyTensor& operator=(const OwnedZeroCopyTensor&) = delete;
    ~OwnedZeroCopyTensor() {
        if (dealloc != nullptr) {
            dealloc(ctx);
        }
    }
};

struct ReleaseTracker {
    bool released = false;
    std::vector<float> storage;
};

void release_tracker_buf(void* ctx) {
    auto* t = static_cast<ReleaseTracker*>(ctx);
    t->storage.clear();
    t->released = true;
}

int main() {
    // 1. 非对称 NHWC 样本：N=1 H=2 W=3 C=2，12 个元素互不相同
    // 像素值写成 100*h + 10*w + c，便于肉眼一眼看出坐标
    const std::size_t N = 1, H = 2, W = 3, C = 2;
    std::vector<float> nhwc;
    for (std::size_t h = 0; h < H; ++h) {
        for (std::size_t w = 0; w < W; ++w) {
            for (std::size_t c = 0; c < C; ++c) {
                nhwc.push_back(static_cast<float>(100 * h + 10 * w + c));
            }
        }
    }

    // 2. 校验合法 NHWC 视图
    BorrowedTensorView view{nhwc.data(), nhwc.size() * sizeof(float), DType::f32, {N, H, W, C}};
    validate_4d_tensor(view, DType::f32, H, W, C);

    // 3. 显式转置往返验证
    const auto nchw = nhwc_to_nchw(nhwc.data(), N, H, W, C);
    // 通道 0 应连续存放全部 6 个像素的 c=0 值：{0, 10, 20, 100, 110, 120}
    assert((std::vector<float>(nchw.begin(), nchw.begin() + 6) ==
            std::vector<float>{0, 10, 20, 100, 110, 120}));
    // 若错误地把 NHWC 当 NCHW 直接 reshape，通道 0 第 2 个元素读到的是 c=1 的值(1)，全错
    assert(nhwc[1] == 1.0f && nchw[1] == 10.0f);

    const auto roundtrip = nchw_to_nhwc(nchw.data(), N, C, H, W);
    assert(roundtrip == nhwc);

    // 4. 拦截错误 dtype、溢出 shape 与容量不足
    std::size_t overflow_check = 0;
    assert(!checked_numel({std::numeric_limits<std::size_t>::max(), 2}, overflow_check));

    bool bad_dtype = false;
    try {
        BorrowedTensorView wrong = view;
        wrong.dtype = DType::i32;
        validate_4d_tensor(wrong, DType::f32, H, W, C);
    } catch (const std::invalid_argument&) {
        bad_dtype = true;
    }
    assert(bad_dtype);

    // 5. 零拷贝保活与 deallocator 释放时机
    ReleaseTracker tracker;
    tracker.storage = nhwc;
    {
        OwnedZeroCopyTensor zc(tracker.storage.data(), &tracker, &release_tracker_buf);
        assert(!tracker.released); // 张量存活期间缓冲有效
    }
    assert(tracker.released); // 张量销毁后才归还/释放

    std::cout << "Tensor validation, NHWC<->NCHW transpose, and zero-copy lifetime passed.\n";
    return 0;
}
```

### 四、生产最常踩的 3 个坑（错对同框）

#### 坑 1：误把 `reshape` 当作 `NHWC ↔ NCHW` 转置

```cpp
// ❌ 错误写法：只改形状元数据不搬动元素，模型不报错但推理精度暴跌
TensorView wrong = nchw_view;
wrong.shape = {N, H, W, C};

// ✅ 正确写法：使用显式转置函数（或 SIMD/cuDNN transpose 算子）重排内存
auto nhwc_buf = nchw_to_nhwc(nchw_buf.data(), N, C, H, W);
```

#### 坑 2：跳过 `dtype` 与 `shape` 检查，或乘法计算总元素数溢出

```cpp
// ❌ 错误写法：dtype 不匹配直接崩进程；外部恶意 dims 可能让 rows * cols 溢出
auto m = t.matrix<float>();
std::size_t bytes = dims[0] * dims[1] * sizeof(float);

// ✅ 正确写法：先验 dtype dims() 各轴长度，并用除法防溢出后再取视图
if (t.dtype() != DT_FLOAT || t.dims() != 2) throw std::invalid_argument("bad tensor");
std::size_t elems = 0;
if (!checked_numel({d0, d1}, elems)) throw std::overflow_error("shape overflow");
```

#### 坑 3：零拷贝张量借用了马上析构的局部缓冲

```cpp
// ❌ 错误写法：函数返回后 local 释放，返回的张量持有悬垂指针
TF_Tensor* make_bad() {
    std::vector<float> local(12, 1.0f);
    return TF_NewTensor(TF_FLOAT, dims, 4, local.data(), 48, noop_free, nullptr);
}

// ✅ 正确写法：堆托管并绑定自定义 deallocator，随张量引用计数归零才释放
auto* heap = new std::vector<float>(12, 1.0f);
return TF_NewTensor(TF_FLOAT, dims, 4, heap->data(), 48, delete_vec_float, heap);
```

### 五、记忆锚点与高频自测问答

记忆锚点：**张量 = 字节块 + dtype + shape；NHWC 像素紧挨，NCHW 平面紧挨；`reshape` 不搬字节，`transpose` 才搬字节；先验元数据防溢出再取视图；零拷贝谁借谁保活。**

**1. 同样大小的图片，NHWC 和 NCHW 的内存排布差在哪里？**

> [!answer]- 展开参考回答
> NHWC 把同一个像素的各个通道（如 R G B）紧挨着存放在最内层，下标为 `((n*H + h)*W + w)*C + c`，与 OpenCV 图像格式天然对齐；NCHW 把同一个通道的整张平面紧挨着存放，下标为 `((n*C + c)*H + h)*W + w`，更利于 GPU 卷积对单通道做批量计算。

**2. 为什么不能用 `reshape` 修复 NHWC 与 NCHW 搞反的问题？**

> [!answer]- 展开参考回答
> `reshape` 只是重新解释维度元数据，底层字节顺序纹丝不动。要把通道连续变成平面连续，必须把每个元素搬到新下标位置，即执行显式 `transpose`。

**3. 为什么自测张量布局时要用非对称且互不相同的测试数据？**

> [!answer]- 展开参考回答
> 如果用全零、全一、单位矩阵或单通道 `1×H×W×1` 数据，即使轴顺序写反或通道错位，输出结果也可能碰巧完全一样。必须用多通道、高宽不等（如 `H=2 W=3 C=2`）且元素值编码坐标的样本（如 `100*h + 10*w + c`），一次断言就能暴露排布错误。

**4. 调用 `t.tensor<float, 4>()` 之前必须检查哪些条件？**

> [!answer]- 展开参考回答
> 依次检查底层数据非空、`t.dtype() == DT_FLOAT`、`t.dims() == 4`、每个维度长度合法（动态 batch 需 `> 0`，静态 H W C 精确匹配）以及防溢出校验字节容量足够。

**5. 零拷贝 `TF_NewTensor` 在什么场景下最容易造成悬垂指针？**

> [!answer]- 展开参考回答
> 最常见的是把局部 `std::vector` 的 `data()` 或即将复用的网络 相机帧缓冲传进去，却传了空 `deallocator`。只要函数返回或下一帧覆盖缓冲，仍在排队或执行中的推理就会读到脏数据或崩溃。

**6. 为什么很多生产项目宁愿通过 C API（`c_api.h`）而不是 C++ 接口（`tensorflow_cc`）接入模型？**

> [!answer]- 展开参考回答
> C++ 接口暴露大量模板与 `std::string`，对编译器版本和 `_GLIBCXX_USE_CXX11_ABI` 极其敏感，升级库版本常需整体重编；C API 遵循稳定的 C ABI，更容易做模块边界隔离和零拷贝自定义释放回调。

#### 0–3 分轻量自测表

| 评分 | 判定标准 |
| --- | --- |
| 0 分 | 分不清 NHWC 与 NCHW，以为 `reshape` 等价转置 |
| 1 分 | 知道轴顺序不同，但容易漏 `dtype` 校验或乘法溢出 |
| 2 分 | 能手写四维元数据校验与 NHWC ↔ NCHW 显式转换 |
| 3 分 | 能讲清零拷贝 `deallocator` 生命周期与 C++ ABI 隔离策略 |

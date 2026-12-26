## P135

> [!abstract] 定位：第三方库扩展（用到再看）
> **主题**：LibTorch 张量布局（`shape` `stride` `dtype` `device`）、维度归约 `keepdim`、`contiguous()`、`NoGradGuard` 与 `from_blob` 寿命陷阱
> **核心应用场景**：在 C++ 生产服务中直接加载 PyTorch 导出模型（TorchScript）并执行零 Python 依赖的张量预处理与推理
> **返回主课**：[CPP-38 C++20 Ranges 惰性视图投影与 dangling](<../05_泛型模板、STL容器算法与C++20现代特性/CPP-38_C++20_Ranges惰性视图投影与dangling.md>)
> **前后导航**：[P134 Orbit采样实验](<P134_Orbit采样实验.md>) ← 本篇 → [课程总览](<../README.md>)

### 一、核心心智与底层机制

#### 1.1 `torch::Tensor` 是“视图元数据 + 共享存储”

理解 LibTorch 最关键的心智是：**张量本身不是一块死板的二维数组，而是一份轻量的视图描述符，指向底层一段一维连续内存（Storage）**。

- **`shape`（`sizes()`）**：逻辑维度大小，例如 `{2, 3}` 表示 2 行 3 列。
- **`stride`（`strides()`）**：在某个维度上走 1 步，底层一维内存要跳过多少个元素。连续的 `2×3` 行主序张量步长是 `{3, 1}`。
- **`offset`**：该视图从底层存储的第几个元素开始。
- **`dtype`**：元素数据类型（如 `torch::kFloat32` `torch::kInt64`）。
- **`device`**：内存所在设备（如 `torch::kCPU` `torch::kCUDA`）。

正因为元数据与存储分离，切片和 `transpose()` 常常只需改 `shape` 和 `stride`，**零拷贝**即可完成，但也因此埋下了“逻辑连续但物理不连续”的坑。

#### 1.2 广播规则与方阵静默算错

两个张量做逐元素运算时，LibTorch 按以下规则对齐形状：

1. **从最右边（尾轴）向左逐轴对齐**。
2. 某轴长度相同，或其中一个为 `1`，则兼容（长度为 `1` 的轴会被逻辑拉长）。
3. 维度数少的一方，在**左侧**自动补 `1`。

设输入 `x` 是 `2×3`（轴 0 为样本，轴 1 为特征）。`x.sum(1)` 默认 `keepdim=false`，得到一维 `[2]`，和 `2×3` 运算时尾轴 `2` 对不上 `3` 会直接报错。但一旦输入是 `3×3` 方阵，一维 `[3]` 会被左侧补 `1` 对齐成 `1×3`，**不报任何错误地按列广播算错**。

```mermaid
flowchart TD
    A["输入 3x3 张量 (轴 0 样本，轴 1 特征)"] --> B["沿轴 1 计算 sum 或 mean"]
    B --> C{"keepdim 是否为 true?"}
    C -->|"false"| D["输出一维形状 [3]"]
    D --> E["尾轴向右对齐成 1x3，静默按列广播算错"]
    C -->|"true"| F["输出二维形状 [3, 1]"]
    F --> G["长度为 1 的列轴正确扩展，逐行归一化"]
    G --> H{"后续需要连续内存接口 (view 或 data_ptr)?"}
    H -->|"转置或切片后不连续"| I["先调 is_contiguous 检查，必要时调用 contiguous()"]
    H -->|"已连续"| J["直接安全读取或送入模型"]
```

### 二、高频常用 API 与用法逐个拆解

#### 2.1 张量元信息与设备数据类型转换

- **`t.dim()` `t.sizes()` `t.strides()` `t.numel()`**：分别返回维度数、各轴长度、各轴步长和元素总数。
- **`t.dtype()` `t.device()`**：分别查询数据类型和设备。**两个张量运算前必须同设备，且注意整浮点类型匹配**。
- **`t.to(device, dtype)`**：跨设备搬运或转类型（如把整数标签转为 `torch::kFloat32` 后再求均值）。

#### 2.2 维度归约 `sum` `mean` 与 `keepdim`

- **`x.sum(dim, keepdim)`**：沿 `dim` 轴求和。`dim=0` 消样本轴，`dim=1` 消特征轴。
- **`x.mean(dim, keepdim)`**：沿 `dim` 轴求均值。**易错点**：对整数张量（如 `torch::kInt64`）直接调 `mean()` 会报错，必须先 `.to(torch::kFloat32)`。
- **工程铁律**：凡是归约结果还要继续和原张量做加减乘除广播，**一律显式写 `keepdim=true`**。

#### 2.3 内存连续性：`is_contiguous()` `contiguous()` `view()` `reshape()`

- **`t.transpose(0, 1)` `t.permute(...)`**：通常只交换 `sizes` 和 `strides`，零拷贝，但返回结果往往不再物理连续。
- **`t.is_contiguous()`**：检查当前元素逻辑顺序是否正好按行主序紧凑排布在底层内存中。
- **`t.contiguous()`**：若已经连续则直接返回自身（零拷贝）；否则分配新存储并按逻辑顺序重排拷贝。
- **`view()` 与 `reshape()`**：`view()` 严格要求内存连续否则抛异常；`reshape()` 能零拷贝就返回视图，不能就自动拷贝。当你要通过 `data_ptr<float>()` 按一维数组读数据前，**必须确保 `is_contiguous()` 为真**。

#### 2.4 推理两件套：`torch::NoGradGuard` 与 `model->eval()`

两者各管一摊，**互不替代**：

- **`torch::NoGradGuard no_grad;`**（RAII 守卫）：只在当前作用域内关闭 `autograd` 计算图与梯度记录，大幅节省内存与计算量。
- **`model->eval();`**：切换神经网络层的行为（例如关闭 Dropout 随机丢弃、让 BatchNorm 使用训练期统计均值方差而不是当前批数据统计）。漏调会直接让推理输出不稳定甚至错误。

#### 2.5 `torch::from_blob` 零拷贝寿命陷阱

- **`torch::from_blob(raw_ptr, sizes, options)`**：把已有的 C++ 缓冲（如 `std::vector<float>` 或 OpenCV `cv::Mat` 数据区）零拷贝包装成 `torch::Tensor`。
- **关键契约**：它**不接管内存所有权**！只要原缓冲销毁或发生 `vector` 扩容重分配，该张量立刻悬垂。需要跨作用域返回或脱离原缓冲时，必须立刻调用 **`.clone()`** 复制一份由 LibTorch 自己托管的内存。

#### 2.6 `item<T>()`、GPU 异步性与 CMake 接入

- **`t.item<float>()`**：从单元素张量取出 C++ 标量。若张量在 GPU 上，此调用会强制等待 GPU 队列同步完成，测吞吐时注意区分同步边界。
- **CMake `find_package(Torch REQUIRED)`**：

```cmake
cmake_minimum_required(VERSION 3.16)
project(libtorch_demo LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# 运行 cmake 时通过 -DCMAKE_PREFIX_PATH=/path/to/libtorch 指向解压后的发行包目录。
find_package(Torch REQUIRED)
set(CMAKE_CXX_FLAGS "${CMAKE_CXX_FLAGS} ${TORCH_CXX_FLAGS}")

add_executable(infer_app infer.cpp)
target_link_libraries(infer_app PRIVATE "${TORCH_LIBRARIES}")
# Windows 提示：运行期需保证 libtorch/lib 目录下的 DLL 位于 PATH 中或复制到 exe 同级目录。
```

### 三、完整可抄用的实战代码模板（带详细中文注释）

#### 3.1 真实 LibTorch 推理预处理与归约模板

```cpp
#include <cassert>       // assert
#include <cstdint>       // std::int64_t
#include <torch/torch.h> // LibTorch 核心张量、autograd 与模块头文件
#include <vector>        // std::vector

// 安全地把外部 std::vector<float> 转为 LibTorch 独立拥有的二维张量。
torch::Tensor make_owned_tensor(const std::vector<float>& input,
                                std::int64_t rows,
                                std::int64_t cols) {
    assert(static_cast<std::int64_t>(input.size()) == rows * cols);

    // 1. 指定数据类型为 float32，位于 CPU。
    const auto opts = torch::TensorOptions().dtype(torch::kFloat32).device(torch::kCPU);

    // 2. from_blob 只借用指针不拥有内存；由于 const_cast 接口要求 void*，
    //    必须紧接 .clone() 生成深拷贝，避免调用方释放 input 后出现悬垂指针。
    return torch::from_blob(const_cast<float*>(input.data()), {rows, cols}, opts).clone();
}

int main() {
    // 1. 推理作用域内关闭自动求导记录，节省内存和计算开销。
    //    若包含 Dropout 或 BatchNorm 的模型，还必须额外调用 model->eval()。
    torch::NoGradGuard no_grad;

    // 2. 构造非对称 2x3 输入：每行均值分别为 2.0 与 5.0。
    std::vector<float> raw = {1.0f, 2.0f, 3.0f,
                              4.0f, 5.0f, 6.0f};
    torch::Tensor x = make_owned_tensor(raw, 2, 3);
    raw.clear(); // 即使原 vector 已清空甚至销毁，x 依然安全（因已 clone）

    // 3. 正确示范：keepdim=true 保留长度为 1 的列轴，得到形状 [2, 1]。
    torch::Tensor row_mean = x.mean(/*dim=*/1, /*keepdim=*/true);
    assert(row_mean.dim() == 2 && row_mean.size(0) == 2 && row_mean.size(1) == 1);

    // 4. 广播减法：2x3 减去 2x1，每行中心化后行和严格为 0。
    torch::Tensor centered = x - row_mean;
    assert(torch::allclose(centered.sum(1), torch::zeros({2})));

    // 5. 转置通常零拷贝，但会导致物理内存不连续。
    torch::Tensor t = x.transpose(0, 1);
    assert(!t.is_contiguous());

    // 6. 需要按连续一维数组读取 data_ptr 或调用 view() 前，先整理成连续布局。
    torch::Tensor t_contig = t.contiguous();
    assert(t_contig.is_contiguous());
    const float* ptr = t_contig.data_ptr<float>();
    assert(ptr[0] == 1.0f && ptr[1] == 4.0f); // 行主序第 0 行：{1, 4}
}
```

#### 3.2 纯标准 `C++17` 等价机制模拟（无需安装 LibTorch）

下面用纯标准 C++ 手写一个极简 `TensorView`，让你不用装几个 GB 的 LibTorch 也能亲眼跑通并理解：零拷贝转置、`is_contiguous()` 变 `false`、`contiguous()` 拷贝重排、以及 `3×3` 方阵下漏写 `keepdim` 的静默算错。

```cpp
#include <array>    // std::array
#include <cassert>  // assert
#include <cmath>    // std::abs
#include <cstddef>  // std::size_t
#include <iostream> // std::cout
#include <memory>   // std::shared_ptr std::make_shared
#include <vector>   // std::vector

// 极简二维张量视图：用 shape stride offset 与共享底层 Storage 模拟 torch::Tensor。
struct Tensor2D {
    std::shared_ptr<std::vector<double>> storage;
    std::size_t rows = 0;
    std::size_t cols = 0;
    std::size_t stride_r = 0;
    std::size_t stride_c = 0;

    static Tensor2D from_values(std::size_t r, std::size_t c, std::vector<double> vals) {
        assert(vals.size() == r * c);
        return Tensor2D{std::make_shared<std::vector<double>>(std::move(vals)), r, c, c, 1};
    }

    // 通过步长计算逻辑坐标 (r, c) 在底层一维数组中的真实下标。
    double at(std::size_t r, std::size_t c) const {
        return (*storage)[r * stride_r + c * stride_c];
    }

    // 零拷贝转置：只交换 rows cols 和对应 stride，完全不搬运底层数据。
    Tensor2D transpose() const {
        return Tensor2D{storage, cols, rows, stride_c, stride_r};
    }

    // 检查是否严格按行主序紧凑连续排列（忽略长度为 1 的退化轴简化说明）。
    bool is_contiguous() const {
        return stride_c == 1 && stride_r == cols;
    }

    // 若不连续，则分配新 Storage 并按行主序拷贝重排。
    Tensor2D contiguous() const {
        if (is_contiguous()) {
            return *this;
        }
        std::vector<double> buf;
        buf.reserve(rows * cols);
        for (std::size_t r = 0; r < rows; ++r) {
            for (std::size_t c = 0; c < cols; ++c) {
                buf.push_back(at(r, c));
            }
        }
        return from_values(rows, cols, std::move(buf));
    }
};

int main() {
    // 1. 演示零拷贝转置与 contiguous() 重排。
    auto x = Tensor2D::from_values(2, 3, {1, 2, 3, 4, 5, 6});
    assert(x.is_contiguous());

    auto t = x.transpose();
    assert(t.rows == 3 && t.cols == 2);
    assert(t.storage == x.storage); // 共享同一块底层内存，零拷贝！
    assert(!t.is_contiguous());     // stride 变为 {1, 3}，不再行主序连续
    assert(t.at(0, 1) == 4.0);

    auto tc = t.contiguous();
    assert(tc.is_contiguous());
    assert(tc.storage != x.storage); // 已开辟新内存重排
    assert((*tc.storage)[0] == 1.0 && (*tc.storage)[1] == 4.0);

    // 2. 演示 3x3 方阵下漏写 keepdim 导致的静默广播错误。
    const double mat[3][3] = {{1, 2, 3}, {4, 5, 6}, {7, 8, 9}};
    std::array<double, 3> row_means{};
    for (int r = 0; r < 3; ++r) {
        for (int c = 0; c < 3; ++c) {
            row_means[r] += mat[r][c] / 3.0; // 行均值分别是 2 5 8
        }
    }

    for (int r = 0; r < 3; ++r) {
        double correct_row_sum = 0.0;
        double wrong_row_sum = 0.0;
        for (int c = 0; c < 3; ++c) {
            // 正确方向（等效 keepdim=true 得到的 3x1 广播）：随行号 r 取均值。
            correct_row_sum += mat[r][c] - row_means[r];
            // 错误方向（等效一维 [3] 从尾轴对齐成 1x3）：随列号 c 取均值。
            wrong_row_sum += mat[r][c] - row_means[c];
        }
        assert(std::abs(correct_row_sum) < 1e-8);
        if (r == 0) {
            // 第 0 行变成 (1-2)+(2-5)+(3-8) = -9，无报错却静默算错。
            assert(std::abs(wrong_row_sum + 9.0) < 1e-8);
        }
    }

    std::cout << "Tensor2D stride & keepdim simulation ok\n";
}
```

### 四、生产最常踩的 3 个坑（错对同框）

#### 坑 1：归约漏写 `keepdim=true` 导致方阵下静默按列广播

```cpp
// 错误：输入为 3x3 时，x.mean(1) 变成一维 [3]，广播时从尾轴对齐成 1x3 按列减。
auto centered_bad = x - x.mean(1);

// 正确：显式保留维度为 [3, 1]，确保逐行正确对齐。
auto centered_good = x - x.mean(1, /*keepdim=*/true);
```

#### 坑 2：把局部 `std::vector` 传给 `from_blob` 直接返回

```cpp
// 错误：函数返回后 data 销毁，返回张量内部保存的是悬垂指针。
torch::Tensor bad_wrap() {
    std::vector<float> data = {1.0f, 2.0f, 3.0f, 4.0f};
    return torch::from_blob(data.data(), {2, 2}, torch::kFloat32);
}

// 正确：立刻 .clone() 让 LibTorch 自己拷贝并接管内存。
torch::Tensor good_wrap() {
    std::vector<float> data = {1.0f, 2.0f, 3.0f, 4.0f};
    return torch::from_blob(data.data(), {2, 2}, torch::kFloat32).clone();
}
```

#### 坑 3：推理漏调 `eval()`，或转置后直接 `data_ptr()` 当连续数组读

```cpp
// 错误：只关梯度未切 eval（Dropout 仍随机丢弃）；转置后不连续直接读指针会读串元素。
torch::NoGradGuard guard;
auto out = model->forward({x}).toTensor();
float second = out.transpose(0, 1).data_ptr<float>()[1]; // 步长错乱！

// 正确：eval 与 NoGradGuard 同开；读取原始指针前确保连续。
model->eval();
torch::NoGradGuard guard_ok;
auto out_t = model->forward({x}).toTensor().transpose(0, 1).contiguous();
float second_ok = out_t.data_ptr<float>()[1];
```

### 五、记忆锚点与高频问答

#### 记忆锚点

- **`Tensor` 是元数据视图 + 共享 Storage**；转置改步长零拷贝，读连续指针前必查 `contiguous()`。
- **归约后继续运算，必开 `keepdim=true`**；测试必须用非方阵加非对称方阵。
- **推理两件套**：`model->eval()` 切层行为，`torch::NoGradGuard` 关梯度记录。
- **`from_blob` 只借不拥有**；跨函数或原缓冲会变时，立刻 `.clone()`。

#### 高频问答（先自己想，再展开核对）

**1. `shape` 和 `stride` 分别描述什么？为什么 `transpose()` 通常是零拷贝的？**

> [!answer]- 展开参考答案
> `shape` 描述每个逻辑维度的长度，`stride` 描述沿着某个维度走 1 步时在底层一维内存中需要跳过多少元素。`transpose()` 只需把对应维度的长度和步长互换，不搬运任何底层像素或浮点数据，因此是零拷贝的。

**2. 为什么漏写 `keepdim=true` 在非方阵上容易发现，而在方阵上最危险？**

> [!answer]- 展开参考答案
> 以 `2×3` 为例，漏写后形状 `[2]` 从尾轴无法匹配 `3`，运行时会立刻报错暴露。但在 `3×3` 方阵下，一维 `[3]` 会被左侧补 `1` 合法对齐成 `1×3`，程序不报任何错误地静默按列广播算错。

**3. `torch::NoGradGuard` 和 `model->eval()` 分别管什么？只写一个行不行？**

> [!answer]- 展开参考答案
> 不行。`NoGradGuard` 只在当前作用域内禁止记录计算图和梯度（省内存与算力）；`eval()` 切换模块行为（关闭 Dropout、让 BatchNorm 用统计均值方差而非当前批）。互不替代，推理时通常两个都要写。

**4. `torch::from_blob` 返回的张量拥有底层内存吗？跨作用域返回时怎么做才安全？**

> [!answer]- 展开参考答案
> 不拥有，它只保存调用方传进来的裸指针视图。一旦原 `std::vector` 销毁或触发扩容重分配就会变成悬垂指针。跨作用域返回或需要脱离原缓冲时，必须紧接调用 `.clone()` 复制一份独立存储。

**5. `view()` 和 `reshape()` 有什么区别？什么情况必须显式调用 `contiguous()`？**

> [!answer]- 展开参考答案
> `view()` 要求张量内存布局必须满足连续性条件否则直接抛异常；`reshape()` 能零拷贝就返回视图，不满足时自动执行拷贝。当你准备调用 `view()`，或通过 `data_ptr<T>()` 按紧凑一维数组读取数据、或接入要求连续输入的算子时，必须确保 `is_contiguous()` 为真（必要时先调 `contiguous()`）。

**6. 为什么单元测试不能只用全 `1` 方阵验证归约逻辑？**

> [!question]- 展开推理
> 全 `1` 方阵的行均值和列均值完全相同，形状上又正好兼容错误的尾轴广播，无论沿哪个轴归约、怎么广播结果都一样，完全发现不了 Bug。必须同时准备非方阵（如 `2×3` 抓轴错配）和非对称方阵（如 `{{1,2,3},{4,5,6},{7,8,9}}` 抓静默广播错误）。

#### 自测记录（0–3 分）

| 题号 | 主题 | 分值（0 没头绪 1 模糊 2 基本答出 3 透彻） |
|---|---|---|
| Q1 | `shape` `stride` 与零拷贝转置 | `0 1 2 3` |
| Q2 | `keepdim` 与方阵静默广播 | `0 1 2 3` |
| Q3 | `NoGradGuard` 与 `eval()` | `0 1 2 3` |
| Q4 | `from_blob` 悬垂寿命陷阱 | `0 1 2 3` |
| Q5 | `view()` `reshape()` `contiguous()` | `0 1 2 3` |
| Q6 | 全 `1` 方阵盲区 | `0 1 2 3` |

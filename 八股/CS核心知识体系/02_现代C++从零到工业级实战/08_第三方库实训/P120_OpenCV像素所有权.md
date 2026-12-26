## P120

> [!abstract] 第三方库扩展（用到再看）· OpenCV 像素所有权
> **适用场景**：计算机视觉与图像处理中正确管理 `cv::Mat` 引用计数浅拷贝、`clone()` 与 `copyTo()`、`isContinuous()` 与行步长 `step`、BGR 与 RGB 通道顺序、ROI 生命周期及外部缓冲区接入。
> **返回主课**：[返回 CPP-13 · 用 span 把地址和长度一起交给算法](<../02_复合类型、借用视图与内存生命周期/CPP-13_std_span连续内存视图与读写边界.md>)
> **相邻条目**：[P119 Boost异步取消](<P119_Boost异步取消.md>) ← 本篇 → [P121 POCO配置错误](<P121_POCO配置错误.md>)

### 一、核心心智与底层机制

把一张 `2×3` 的灰度图（像素为 `1 2 3 4 5 6`）裁出左边两列，调试器显示 `rows == 2`、`cols == 2`。如果直接从 `mat.data` 起 `memcpy` 连续拷贝 `4` 个字节，会得到 `1 2 3 4`，而不是正确的 `1 2 4 5`。

根本原因在于 `cv::Mat` 是**矩阵头与像素存储分离**的双层结构：

- **矩阵头**：保存尺寸（`rows` `cols`）、类型（`CV_8UC3` 等）、起点指针 `data`、行字节跨度 `step` 以及指向引用计数块的指针。
- **像素存储**：由引用计数共享托管。**赋值 `=`、拷贝构造与 ROI 切片都只复制矩阵头**，不复制像素数据。
- **步长与连续性**：裁出的 ROI 宽高变小了，但换行时仍需跨过父图一行的字节跨度 `step`，因此通常**不再连续**（`isContinuous() == false`）。
- **外部借用指针**：使用 `cv::Mat(rows, cols, type, external_ptr, step)` 包装相机帧或共享内存时，**OpenCV 不会接管释放责任**，引用计数块为空，调用方必须自己保活底层内存。

```mermaid
flowchart TD
    A["父图 Mat A (2x3, 像素 1..6, step=3)"] --> B["浅拷贝 B = A (共享像素, refcount+1)"]
    A --> C["左侧 ROI (2x2, data=A, step=3, 不连续)"]
    A --> D["右侧 ROI (2x2, data=A+1, step=3, 部分重叠)"]
    A --> E["深拷贝 C = A.clone() (独立缓冲, 连续)"]
    C --> F{"isContinuous()?"}
    F -- 否 --> G["按 row * step 逐行处理 cols * elemSize() 字节"]
    F -- 是 --> H["可按 rows * cols * elemSize() 整体连续处理"]
```

短词对照（常见操作的所有权与连续性对比）：

| 操作 | 分配新缓冲 | 共享像素 | `isContinuous()` | 典型用途 |
| --- | --- | --- | --- | --- |
| `Mat b = a;` | 否 | 是 | 同原图 | 零成本传参 |
| `Mat r = a(rect);` | 否 | 是 | 通常否 | 局部裁剪视图 |
| `Mat c = a.clone();` | 是 | 否 | 是 | 跨线程独立副本 |
| `a.copyTo(dst);` | 按需 | 否 | 目标若重建则是 | 复用已分配缓冲 |
| `Mat ext(h,w,t,ptr);` | 否 | 借用外部 | 默认是 | 零拷贝包装相机帧 |

### 二、高频常用 API 与用法逐个拆解

#### 1. `cv::Mat` 类型宏与尺寸查询（`<opencv2/core.hpp>`）

常见类型宏遵循 `CV_<位深><符号><C通道数>` 规律：

- `CV_8UC1`：8 位无符号单通道（灰度图或掩码）。
- `CV_8UC3`：8 位无符号三通道（OpenCV 默认为 **B G R** 顺序）。
- `CV_32FC1` `CV_32FC3`：32 位浮点单或三通道（深度学习预处理常用）。

关键查询成员（切勿混淆 `elemSize` 与 `elemSize1`）：

- `mat.empty()`：判断矩阵是否为空（读图失败时务必先检查）。
- `mat.elemSize()`：**整像素字节数**（如 `CV_8UC3` 为 `3`，`CV_32FC3` 为 `12`）。
- `mat.elemSize1()`：**单通道字节数**（如 `CV_8UC3` 为 `1`，`CV_32FC3` 为 `4`）。
- `mat.step[0]`（简写 `mat.step`）：相邻两行之间的**字节跨度**，可能大于 `cols * elemSize()`（因 ROI 裁剪或内存对齐填充）。

#### 2. `clone()` 与 `copyTo()` 的关键差别

- **`clone()`**：无条件分配一块全新的连续像素缓冲，然后把有效像素复制进去，返回值一定与原图独立且 `isContinuous() == true`。
- **`copyTo(dst)`**：如果 `dst` 已经具有相同的尺寸与类型，**直接复用 `dst` 原有内存不重新分配**；否则才重新分配。另外支持掩码重载 `src.copyTo(dst, mask)`，仅拷贝掩码非零位置的像素。
- **容易踩的坑**：如果 `dst` 原本是父图的某个 ROI 视图且尺寸类型恰好匹配，`src.copyTo(dst)` 会直接把数据写回父图的对应区域。

#### 3. `isContinuous()` 与行指针访问 `ptr<T>(r)`

- **`mat.isContinuous()`**：判断全部像素是否在内存中首尾紧挨、没有任何行尾填充间隙。`true` 时可以把 `rows * cols` 个像素视作一维连续数组。
- **高速安全遍历**：优先按行调用 `const auto* row = mat.ptr<std::uint8_t>(r);` 再按列索引 `row[c]`。它比逐像素调用带断言检查的 `at<T>(r, c)` 快得多，且自动考虑 `step`。

#### 4. `cv::Rect` ROI 视图与生命周期

- `cv::Mat roi = parent(cv::Rect(x, y, w, h));`（坐标顺序为左上角 `x, y` 与宽高 `w, h`，注意 `x` 是列、`y` 是行）。
- **托管内存场景**：即使 `parent` 局部变量先离开作用域，只要 `roi` 还活着，底层像素块因引用计数大于 `0` 仍保持有效，不会悬垂。
- **外部裸指针场景**：若 `parent` 是包装外部相机缓冲创建的，**引用计数并不存在**；外部缓冲一旦复用或释放，`parent` 与 `roi` 同时变成悬垂视图。
- **大块内存滞留提醒**：裁出一个 `16×16` 小 ROI 长期塞进缓存，会把整张 `4K` 父图缓冲全部拖着不释放；需要长期保存小图时应 `clone()`。

#### 5. BGR vs RGB 通道顺序

OpenCV 历史沿袭采用 **BGR** 排布（字节依次为蓝 绿 红）。而 PyTorch、TensorFlow、Qt `QImage::Format_RGB888` 和大多数 Web GUI 库默认期望 **RGB**。

- 转换接口：`cv::cvtColor(bgr, rgb, cv::COLOR_BGR2RGB);`（需要 `#include <opencv2/imgproc.hpp>`）。
- 现象特征：忘了转换时程序不会崩溃，但人像会变成“阿凡达蓝”，红色交通灯会变成蓝色，分类与检测模型精度显著下跌。

#### 6. CMake 接入 `find_package(OpenCV)`

```cmake
cmake_minimum_required(VERSION 3.16)
project(opencv_ownership_demo LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# 按需声明组件，避免把不需要的视频或 GUI 模块一并拉入
find_package(OpenCV REQUIRED COMPONENTS core imgproc imgcodecs)

add_executable(cv_demo main.cpp)
# OpenCV 官方 Config 文件提供 ${OpenCV_LIBS} 与头文件目录
target_include_directories(cv_demo PRIVATE ${OpenCV_INCLUDE_DIRS})
target_link_libraries(cv_demo PRIVATE ${OpenCV_LIBS})
```

> 说明：部分包管理器（如 vcpkg 或自行编译的较新 OpenCV）同时导出 `opencv_core` `opencv_imgproc` 等命名空间或导入目标；以你本机 `OpenCVConfig.cmake` 实际导出的目标名为准。

### 三、完整可抄用的实战代码模板

#### 模板 1：真实 OpenCV 实战封装（含 `clone` `copyTo` 连续导出与 BGR 转 RGB）

```cpp
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <opencv2/core.hpp>    // cv::Mat cv::Rect CV_8UC3
#include <opencv2/imgproc.hpp> // cv::cvtColor COLOR_BGR2RGB
#include <stdexcept>
#include <vector>

// 将任意 cv::Mat（含非连续 ROI）安全导出为紧凑连续的字节数组
std::vector<std::uint8_t> pack_contiguous_bytes(const cv::Mat& src) {
    if (src.empty()) {
        return {};
    }
    // 行内有效字节数必须乘 elemSize()（整像素字节数），不能只乘 cols
    const std::size_t row_bytes = static_cast<std::size_t>(src.cols) * src.elemSize();
    const std::size_t total_bytes = row_bytes * static_cast<std::size_t>(src.rows);
    std::vector<std::uint8_t> out(total_bytes);

    if (src.isContinuous()) {
        // 连续内存：单次 memcpy 完成，性能最佳
        std::memcpy(out.data(), src.data, total_bytes);
    } else {
        // 非连续 ROI：逐行拷贝，跳过父图行尾被裁剪的字节
        for (int r = 0; r < src.rows; ++r) {
            std::memcpy(out.data() + static_cast<std::size_t>(r) * row_bytes,
                        src.ptr<std::uint8_t>(r),
                        row_bytes);
        }
    }
    return out;
}

// 接收外部 BGR 缓冲（如相机驱动帧），转成独立 RGB Mat 送给异步推理线程
cv::Mat take_owned_rgb_frame(std::uint8_t* external_bgr,
                             int rows,
                             int cols,
                             std::size_t stride_bytes) {
    if (external_bgr == nullptr || rows <= 0 || cols <= 0) {
        throw std::invalid_argument("invalid external frame");
    }
    // 借用视图：不拷贝也不接管释放责任，stride_bytes 支持驱动对齐行步长
    cv::Mat borrowed_bgr(rows, cols, CV_8UC3, external_bgr, stride_bytes);

    // cvtColor 写入新分配的 owned_rgb；函数返回后 external_bgr 即可安全归还驱动
    cv::Mat owned_rgb;
    cv::cvtColor(borrowed_bgr, owned_rgb, cv::COLOR_BGR2RGB);
    return owned_rgb;
}

// 安全裁切小 ROI 并脱离大父图缓冲，防止 4K 整帧长期滞留内存
cv::Mat crop_detached_roi(const cv::Mat& parent, const cv::Rect& box) {
    const cv::Rect valid = box & cv::Rect(0, 0, parent.cols, parent.rows);
    if (valid.empty()) {
        return {};
    }
    // ROI 切片后再 clone()，得到紧凑连续且不拖住 parent 缓冲的小图
    return parent(valid).clone();
}
```

#### 模板 2：纯标准 C++17 迷你 `MiniMat` 引用计数与行步长模拟（可直接编译运行）

用 `std::shared_ptr<std::vector<uint8_t>>` 模拟 OpenCV 引用计数像素块，用裸指针分支模拟外部相机缓冲借用，完整验证浅拷贝、ROI 行步长、深拷贝 `clone()`、`copy_to()` 复用以及 `BGR -> RGB` 转换。

```cpp
#include <algorithm>
#include <cassert>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <vector>

// 模拟 cv::Mat 的核心结构：矩阵头与共享像素存储分离
class MiniMat {
public:
    // 1. 创建自有托管缓冲的图像（类似 cv::Mat(rows, cols, type)）
    MiniMat(std::size_t rows, std::size_t cols, std::size_t channels)
        : rows_(rows),
          cols_(cols),
          channels_(channels),
          step_(cols * channels),
          owner_(std::make_shared<std::vector<std::uint8_t>>(rows * cols * channels)),
          data_(owner_->data()) {}

    // 2. 借用外部裸指针（类似 cv::Mat(rows, cols, type, ptr, step)）
    // 注意：owner_ 为空，本对象绝不负责释放 external_ptr
    MiniMat(std::size_t rows,
            std::size_t cols,
            std::size_t channels,
            std::uint8_t* external_ptr,
            std::size_t step_bytes)
        : rows_(rows),
          cols_(cols),
          channels_(channels),
          step_(step_bytes),
          owner_(nullptr),
          data_(external_ptr) {
        if (external_ptr == nullptr || step_bytes < cols * channels) {
            throw std::invalid_argument("invalid external buffer or step");
        }
    }

    // 默认拷贝即为浅拷贝：只复制矩阵头与 shared_ptr，共享底层像素
    MiniMat(const MiniMat&) = default;
    MiniMat& operator=(const MiniMat&) = default;

    // 查询元数据
    std::size_t rows() const noexcept { return rows_; }
    std::size_t cols() const noexcept { return cols_; }
    std::size_t channels() const noexcept { return channels_; }
    std::size_t step() const noexcept { return step_; }
    std::uint8_t* data() const noexcept { return data_; }
    bool owns_storage() const noexcept { return owner_ != nullptr; }

    // 只有单行或每行步长恰好等于有效行字节数时，整幅图才是连续的
    bool is_continuous() const noexcept {
        return rows_ <= 1 || step_ == cols_ * channels_;
    }

    // 按行取指针（等价于 mat.ptr<uint8_t>(r)），自动跨越 step_
    std::uint8_t* row_ptr(std::size_t r) const {
        if (r >= rows_) {
            throw std::out_of_range("row out of range");
        }
        return data_ + r * step_;
    }

    // 创建 ROI 子视图：起点移到 (r0, c0)，step_ 仍沿用父图跨度
    MiniMat roi(std::size_t r0, std::size_t c0, std::size_t h, std::size_t w) const {
        if (r0 + h > rows_ || c0 + w > cols_) {
            throw std::out_of_range("roi out of range");
        }
        MiniMat view(*this); // 复用 owner_（若有）延长托管寿命
        view.rows_ = h;
        view.cols_ = w;
        view.data_ = data_ + r0 * step_ + c0 * channels_;
        // 关键：view.step_ 保持父图 step_ 不变
        return view;
    }

    // 深拷贝 clone()：无条件分配全新连续缓冲
    MiniMat clone() const {
        MiniMat out(rows_, cols_, channels_);
        copy_to(out);
        return out;
    }

    // copy_to(dst)：尺寸通道一致时直接复用 dst 原缓冲，不重新分配
    void copy_to(MiniMat& dst) const {
        if (dst.rows_ != rows_ || dst.cols_ != cols_ || dst.channels_ != channels_) {
            dst = MiniMat(rows_, cols_, channels_);
        }
        const std::size_t row_bytes = cols_ * channels_;
        if (is_continuous() && dst.is_continuous()) {
            std::memcpy(dst.data_, data_, rows_ * row_bytes);
        } else {
            // 非连续 ROI 必须逐行拷贝，跳过父图行尾被裁掉的像素
            for (std::size_t r = 0; r < rows_; ++r) {
                std::memcpy(dst.row_ptr(r), row_ptr(r), row_bytes);
            }
        }
    }

    // 导出紧凑连续字节数组
    std::vector<std::uint8_t> pack_contiguous() const {
        const std::size_t row_bytes = cols_ * channels_;
        std::vector<std::uint8_t> out(rows_ * row_bytes);
        for (std::size_t r = 0; r < rows_; ++r) {
            std::memcpy(out.data() + r * row_bytes, row_ptr(r), row_bytes);
        }
        return out;
    }

private:
    std::size_t rows_ = 0;
    std::size_t cols_ = 0;
    std::size_t channels_ = 0;
    std::size_t step_ = 0;
    std::shared_ptr<std::vector<std::uint8_t>> owner_; // 非空表示托管内存
    std::uint8_t* data_ = nullptr;                     // 当前视图左上角起点
};

// BGR -> RGB 通道重排（仅处理 3 通道），输出独立新图
MiniMat bgr_to_rgb(const MiniMat& bgr) {
    if (bgr.channels() != 3) {
        throw std::invalid_argument("expected 3 channels");
    }
    MiniMat rgb(bgr.rows(), bgr.cols(), 3);
    for (std::size_t r = 0; r < bgr.rows(); ++r) {
        const std::uint8_t* src = bgr.row_ptr(r);
        std::uint8_t* dst = rgb.row_ptr(r);
        for (std::size_t c = 0; c < bgr.cols(); ++c) {
            const std::size_t idx = c * 3;
            dst[idx + 0] = src[idx + 2]; // R <- B 组里的第 3 字节
            dst[idx + 1] = src[idx + 1]; // G 保持中间
            dst[idx + 2] = src[idx + 0]; // B <- 原第 1 字节
        }
    }
    return rgb;
}

int main() {
    // 1. 浅拷贝 vs clone()
    MiniMat a(2, 3, 1);
    const std::uint8_t init_vals[] = {1, 2, 3, 4, 5, 6};
    std::memcpy(a.data(), init_vals, sizeof(init_vals));

    MiniMat shallow = a;
    MiniMat deep = a.clone();
    a.row_ptr(0)[1] = 99;
    assert(shallow.row_ptr(0)[1] == 99); // 浅拷贝跟着变
    assert(deep.row_ptr(0)[1] == 2);     // 深拷贝保持原值
    a.row_ptr(0)[1] = 2;                 // 还原

    // 2. ROI 非连续性与行步长验证
    MiniMat left = a.roi(0, 0, 2, 2);
    MiniMat right = a.roi(0, 1, 2, 2);
    assert(!left.is_continuous() && left.step() == 3);
    assert((left.pack_contiguous() == std::vector<std::uint8_t>{1, 2, 4, 5}));
    assert((right.pack_contiguous() == std::vector<std::uint8_t>{2, 3, 5, 6}));
    // 两个 ROI 起点不同（data 不同），但中间一列仍重叠
    assert(left.data() != right.data());
    assert(&left.row_ptr(0)[1] == &right.row_ptr(0)[0]);

    // 3. copy_to 复用目标缓冲验证
    MiniMat dst(2, 2, 1);
    std::uint8_t* old_dst_ptr = dst.data();
    left.copy_to(dst);
    assert(dst.data() == old_dst_ptr); // 尺寸类型匹配，未重新分配内存

    // 4. 外部缓冲借用 + BGR -> RGB 独立拷贝
    std::vector<std::uint8_t> cam_buf = {10, 20, 30, 40, 50, 60}; // 1x2 BGR
    MiniMat borrowed(1, 2, 3, cam_buf.data(), 6);
    assert(!borrowed.owns_storage());
    MiniMat owned_rgb = bgr_to_rgb(borrowed);
    cam_buf[0] = 255; // 模拟驱动覆盖下一帧
    assert((owned_rgb.pack_contiguous() == std::vector<std::uint8_t>{30, 20, 10, 60, 50, 40}));

    std::cout << "MiniMat ownership, step ROI, copyTo, and BGR->RGB checks passed.\n";
    return 0;
}
```

### 四、生产最常踩的 3 个坑（错对同框）

#### 坑 1：忽略 `isContinuous()` 对 ROI 直接 `memcpy`

```cpp
// ❌ 错误写法：ROI 每行后仍有父图裁剪掉的字节，整块 memcpy 会串行错位
std::memcpy(dst, roi.data, roi.rows * roi.cols * roi.elemSize());

// ✅ 正确写法：先判连续性，不连续就逐行拷 cols * elemSize()
if (roi.isContinuous()) {
    std::memcpy(dst, roi.data, roi.rows * roi.cols * roi.elemSize());
} else {
    const std::size_t row_bytes = roi.cols * roi.elemSize();
    for (int r = 0; r < roi.rows; ++r)
        std::memcpy(dst + r * row_bytes, roi.ptr<std::uint8_t>(r), row_bytes);
}
```

#### 坑 2：把外部裸指针包装的 `cv::Mat` 直接塞进异步队列

```cpp
// ❌ 错误写法：相机回调返回后驱动立刻覆写 buffer，工作线程读到半新半旧撕裂帧
void on_camera_frame(std::uint8_t* buf, int h, int w) {
    cv::Mat frame(h, w, CV_8UC3, buf);
    queue_.push(frame); // 浅拷贝矩阵头，不拥有 buf
}

// ✅ 正确写法：在归还驱动前完成 clone()（或改用驱动提供的帧句柄保活）
void on_camera_frame(std::uint8_t* buf, int h, int w) {
    cv::Mat frame(h, w, CV_8UC3, buf);
    queue_.push(frame.clone());
}
```

#### 坑 3：默认 BGR 直接喂给 RGB 模型或误用 `elemSize1()`

```cpp
// ❌ 错误写法：忘了 BGR2RGB 颜色反转；row_bytes 漏算通道数（应乘 elemSize）
infer_rgb_model(bgr_mat);
std::size_t bad_row_bytes = mat.cols * mat.elemSize1();

// ✅ 正确写法：显式转换通道顺序，整像素字节数用 elemSize()
cv::cvtColor(bgr_mat, rgb_mat, cv::COLOR_BGR2RGB);
std::size_t row_bytes = mat.cols * mat.elemSize();
```

### 五、记忆锚点与高频自测问答

记忆锚点：**头与数据分离；赋值与 ROI 只拷头；独立副本必 `clone()`；`copyTo` 匹配可复用；跨行看 `step` 行内看 `cols * elemSize()`；OpenCV 默认是 BGR。**

**1. 既然 `cv::Mat` 有引用计数，为什么包装外部相机指针时仍会悬垂？**

> [!answer]- 展开参考回答
> 只有由 OpenCV 自己分配像素缓冲的 `cv::Mat` 才会创建引用计数控制块。用 `cv::Mat(rows, cols, type, external_ptr)` 构造的矩阵头只是借用视图，引用计数指针为空，复制这个矩阵头不会延长外部内存寿命，外部释放或覆写后视图立即失效。

**2. `clone()` 和 `copyTo(dst)` 在什么情况下性能差异明显？**

> [!answer]- 展开参考回答
> `clone()` 每次都会向内存池或堆申请新缓冲。如果在视频处理循环里每帧都把结果写进尺寸类型相同的复用缓冲 `dst`，使用 `src.copyTo(dst)` 会直接原地覆写而不重新分配，显著减少内存抖动。

**3. 两个 `cv::Mat` ROI 的 `data` 指针不相等，就能断定它们没有共享像素吗？**

> [!answer]- 展开参考回答
> 不能。例如在一张 `2×3` 父图上裁出左侧 `2×2`（起点 `B`）和右侧 `2×2`（起点 `B+1`），两者 `data` 指针不同，但中间那一列像素实际上指向同一批字节，修改其中一个 ROI 会改变另一个。

**4. 把 `4K` 大图的一个 `32×32` 检测框 ROI 直接放进缓存队列有什么隐患？**

> [!answer]- 展开参考回答
> 该小 ROI 持有对整张 `4K` 缓冲的引用计数，只要它留在缓存里，整张 `4K` 内存就无法回收，极易导致内存暴涨。应调用 `clone()` 脱离父图，只保留 `32×32` 的独立紧凑内存。

**5. `elemSize()` 和 `elemSize1()` 在 `CV_32FC3` 上分别返回什么？**

> [!answer]- 展开参考回答
> `CV_32FC3` 表示 32 位（4 字节）浮点 3 通道。`elemSize1()` 返回单个通道元素的字节数 `4`；`elemSize()` 返回整个像素所有通道合起来的字节数 `4 * 3 = 12`。计算一行有效字节数时必须用 `cols * elemSize()`。

**6. 什么时候需要调用 `cv::cvtColor(img, out, cv::COLOR_BGR2RGB)`？**

> [!answer]- 展开参考回答
> OpenCV 读图和相机接口默认按 BGR 排布。只要下游库（如 PyTorch、TensorFlow 推理、Qt `Format_RGB888`、PNG Web 渲染器）约定的是 RGB 顺序，就在送入前显式做一次 BGR 到 RGB 的转换。

#### 0–3 分轻量自测表

| 评分 | 判定标准 |
| --- | --- |
| 0 分 | 以为 `cv::Mat b = a;` 是独立深拷贝 |
| 1 分 | 知道 `clone()`，但处理 ROI 时容易忘 `step` 和 `isContinuous()` |
| 2 分 | 能正确写出逐行导出、外部帧 `clone()` 与 BGR 转 RGB |
| 3 分 | 能讲清 `copyTo` 复用、ROI 内存滞留、重叠判断与 `elemSize` 区别 |

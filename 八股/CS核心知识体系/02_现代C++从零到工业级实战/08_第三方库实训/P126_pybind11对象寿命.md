## P126

> [!abstract] 第三方库扩展（用到再看）· pybind11 对象寿命
> **适用场景**：将 C++ 类与函数导出为 Python 扩展模块，或在 C++ 中嵌入 Python 解释器时管控析构顺序、保活策略与 GIL。
> **返回主课**：[返回 CPP-28 · 弱引用如何打断环，何时又会失去目标](<../04_智能指针与现代内存模型/CPP-28_weak_ptr破除循环引用与弱引用缓存.md>)
> **相邻条目**：[P125 gRPC截止时间](<P125_gRPC截止时间.md>) ← 本篇 → [P127 fmt格式串](<P127_fmt格式串.md>)

### 一、核心心智与底层机制

C++ 给 Python 绑好业务类后，运行全程结果正确，却在程序退出瞬间崩溃，或读取列表元素时偶发段错误。

跨语言边界的寿命问题集中在三层：

- **运行库 ABI 一致**：头文件、导入库、动态库版本与架构必须匹配（尤其是 Windows 自由线程 `python314t.dll` 构建宏）。
- **包装器早于解释器析构**：所有 `py::object`、`py::cpp_function` 析构时都会修改 Python 引用计数，必须死在 `scoped_interpreter` 之前。
- **借用与地址稳定分离**：`py::keep_alive` 与 `reference_internal` 只能保证父对象不被析构，**拦不住**父对象内部 `std::vector` 扩容搬迁导致的悬垂元素指针。

```mermaid
flowchart TD
    A["1. 构造 py::scoped_interpreter (嵌入场景最先)"] --> B["2. 注册模块或创建 py::cpp_function"]
    B --> C["3. Python 调用 C++ (按需 gil_scoped_release)"]
    C --> D["4. 返回对象 (按 return_value_policy 与 keep_alive 管理)"]
    D --> E["5. 逆序销毁全部 py::object 与工作线程"]
    E --> F["6. 最后销毁 scoped_interpreter 关闭运行时"]
```

### 二、高频常用 API 与用法逐个拆解

#### 1. `PYBIND11_MODULE` 与 `py::class_`

- **`PYBIND11_MODULE(mod_name, m)`**：导出 Python 扩展模块的入口宏，`mod_name` 必须与生成的动态库文件名（如 `mod_name.so` 或 `mod_name.pyd`）完全一致。
- **`m.doc()` 与 `m.def(...)`**：设置模块说明与导出自由函数；配合 `py::arg("x") = 1` 支持 Python 关键字参数和默认值。
- **`py::class_<T>(m, "PyName")`**：绑定 C++ 类：
  - `.def(py::init<...>())`：暴露构造函数。
  - `.def("name", &T::method)`：暴露成员方法。
  - `.def_readwrite("x", &T::x)` 与 `.def_readonly("y", &T::y)`：直接暴露成员变量。
  - `.def_property("val", &T::get, &T::set)`：通过 getter setter 暴露计算属性。
  - `.def_static("make", &T::make)`：绑定静态工厂函数。

#### 2. `return_value_policy` 四大常用策略

当 C++ 函数返回**指针或引用**时，pybind11 必须知道谁负责释放对象：

| 策略 | 所有权与动作 | 典型场景 |
| --- | --- | --- |
| `take_ownership` | Python 接管并负责 `delete`（指针默认） | C++ `new` 出裸指针移交 Python |
| `reference_internal` | 不接管，自动保活 `self`（成员访问器默认） | 返回成员子对象的引用或指针 |
| `copy` | 拷贝一份新对象交 Python 管理 | 返回小值对象或避免容器扩容悬垂 |
| `move` | 移动构造新对象交 Python 管理 | 返回可移动的大对象右值 |

补充警示：`return_value_policy::reference` 既不接管也不保活父对象，若 C++ 端提前销毁该对象，Python 端立刻变成悬垂引用。

#### 3. `py::keep_alive<Nurse, Patient>()`

用于表达“只要 `Nurse`（保姆）还活着，就必须让 `Patient`（被照顾者）活着”：

- **索引编号规则**：`0` 表示**返回值**，`1` 表示第 1 个实参（成员方法里就是 `self`），`2` 表示第 2 个实参，以此类推。
- **典型例子**：`py::keep_alive<1, 2>()` 表示把第 2 个参数绑定到 `self`（如容器保存外部传入的回调或元素引用），防止外部 Python 变量先被回收。
- **反向例子**：`py::keep_alive<0, 1>()` 表示返回值存活期间保活 `self`（正是 `reference_internal` 内部做的事）。

#### 4. GIL（全局解释器锁）与多线程

常规 CPython 同一时刻只允许一个线程执行 Python 字节码：

- **`py::gil_scoped_release`**：在进入耗时纯 C++ 计算、文件 I/O 或网络等待前释放 GIL，让其他 Python 线程并行运行。**释放期间严禁访问任何 `py::object`**。
- **`py::gil_scoped_acquire`**：从纯 C++ 线程回调 Python 函数或创建 `py::object` 之前，必须先获取 GIL，离开作用域自动释放。

#### 5. CMake 接入与 Windows 自由线程提示

```cmake
find_package(pybind11 CONFIG REQUIRED)

# 场景 A：编译给 Python import 的扩展模块（自动处理 .so / .pyd 后缀）
pybind11_add_module(math_ext bindings.cpp)

# 场景 B：在 C++ 可执行文件中嵌入 Python 解释器
add_executable(embed_app main.cpp)
target_link_libraries(embed_app PRIVATE pybind11::embed)

# 重要平台提示：若在 Windows 上链接自由线程构建的 CPython（如 python314t.dll），
# 必须给消费端显式加上 Py_GIL_DISABLED=1，否则可能在 PyType_HasFeature 处访问冲突。
# 普通带 GIL 的 Python 构建千万不要加这个宏！
# target_compile_definitions(embed_app PRIVATE Py_GIL_DISABLED=1)
```

### 三、完整可抄用的实战代码模板

#### 模板 1：真实 `PYBIND11_MODULE` 绑定完整业务类（需安装 pybind11）

```cpp
#include <cstddef>             // std::size_t
#include <pybind11/pybind11.h> // PYBIND11_MODULE class_ arg keep_alive gil_scoped_release
#include <pybind11/stl.h>      // 自动转换 std::vector std::string 等 STL 容器
#include <string>              // std::string
#include <vector>              // std::vector

namespace py = pybind11;

class Buffer {
public:
    explicit Buffer(std::string name) : name_(std::move(name)) {}

    void push(double v) { data_.push_back(v); }
    std::size_t size() const { return data_.size(); }
    const std::string& name() const { return name_; }

    // 按值拷贝返回，天然隔离后续扩容造成的悬垂问题
    double get_copy(std::size_t idx) const { return data_.at(idx); }

    // 模拟耗时纯 C++ 聚合计算（期间不碰任何 Python 对象）
    double heavy_sum() const {
        double acc = 0.0;
        for (double v : data_) {
            acc += v;
        }
        return acc;
    }

    std::string tag = "default"; // 示例读写属性

private:
    std::string name_;
    std::vector<double> data_;
};

// 扩展模块名 math_ext 须与目标动态库名一致
PYBIND11_MODULE(math_ext, m) {
    m.doc() = "Buffer binding demo with lifetime and GIL controls";

    // 自由函数示例：带默认参数与关键字参数名
    m.def("scale", [](double x, double factor) { return x * factor; },
          py::arg("x"), py::arg("factor") = 2.0);

    py::class_<Buffer>(m, "Buffer")
        .def(py::init<std::string>(), py::arg("name"))
        .def("push", &Buffer::push, py::arg("value"))
        .def("size", &Buffer::size)
        .def("get", &Buffer::get_copy, py::arg("idx"))
        // 返回成员只读引用，并用 reference_internal 保活 Buffer 对象（0 保活 1）
        .def("name", &Buffer::name, py::return_value_policy::reference_internal)
        // 读写属性
        .def_readwrite("tag", &Buffer::tag)
        // 只读属性（绑定 getter）
        .def_property_readonly("length", &Buffer::size)
        // 耗时纯 C++ 计算：释放 GIL，允许其他 Python 线程并发执行
        .def("heavy_sum", [](const Buffer& self) {
            py::gil_scoped_release release;
            return self.heavy_sum();
        })
        // 若需要把外部传入对象保存在 self 内部引用中，可搭配 keep_alive<1, 2>()
        .def_static("make_default", []() { return new Buffer("auto"); },
                    py::return_value_policy::take_ownership); // Python 接管 delete
}
```

#### 模板 1B：嵌入解释器最小闭环

```cpp
#include <cassert>
#include <pybind11/embed.h> // py::scoped_interpreter py::cpp_function py::object

namespace py = pybind11;

int main() {
    // 守卫必须最先构造；栈对象逆序析构保证它在全部 py::object 死后才关闭解释器
    py::scoped_interpreter runtime{};
    py::cpp_function twice([](int x) { return x * 2; });
    py::object result = twice(6);
    assert(result.cast<int>() == 12);
    // 析构顺序：result -> twice -> runtime
    return 0;
}
```

#### 模板 2：纯标准 C++17 模拟“保活父对象 + 下标防扩容悬垂”

无需安装 pybind11，用 `g++ -std=c++17 -Wall -Wextra -Wpedantic` 直接编译运行。

```cpp
#include <cassert> // assert
#include <cstddef> // std::size_t
#include <memory>  // std::shared_ptr std::weak_ptr
#include <vector>  // std::vector

// 模拟 Python 端持有的子句柄：只保存父对象强引用（keep_alive）与稳定逻辑下标
struct SafeElementHandle {
    std::shared_ptr<std::vector<int>> owner; // 模拟 reference_internal 保活父对象
    std::size_t index;                       // 逻辑下标，不存裸指针 &vec[index]

    int read() const {
        return owner->at(index); // 每次通过仍存活的父容器重新定位，扩容也安全
    }
};

int main() {
    auto parent = std::make_shared<std::vector<int>>();
    parent->push_back(7);
    std::weak_ptr<std::vector<int>> probe = parent;

    {
        SafeElementHandle handle{parent, 0};

        // 模拟外部变量释放了对 parent 的引用
        parent.reset();
        assert(!probe.expired()); // handle 模拟 keep_alive，父对象仍活着

        // 强制容器扩容：若先前存的是 int* ptr = &(*parent)[0]，此刻已成为悬垂指针
        handle.owner->reserve(handle.owner->capacity() + 16);
        handle.owner->push_back(99);

        // 通过逻辑下标重新寻址，读取依然安全且数值准确
        assert(handle.read() == 7);
    }

    // handle 离开作用域后最后一个强引用释放，父对象立即析构
    assert(probe.expired());
    return 0;
}
```

### 四、生产最常踩的 3 个坑（错对同框）

**坑 1：`py::object` 或 `py::cpp_function` 寿命长于 `scoped_interpreter`**

```cpp
// 错：静态全局 py::object 在 main 退出之后才析构，此时解释器早已关闭
static py::object g_cache;
int main() {
    py::scoped_interpreter runtime{};
    g_cache = py::int_(42);
} // 崩溃：g_cache 析构晚于 runtime

// 对：包装器放在守卫内层作用域；若必须缓存，在 runtime 析构前显式清空释放
int main() {
    py::scoped_interpreter runtime{};
    py::object local_cache = py::int_(42);
    return 0;
} // local_cache 先死，runtime 后死
```

**坑 2：以为 `reference_internal` 能防住 `std::vector` 扩容悬垂**

```cpp
// 错：返回 vector 元素引用虽保活了 parent，但后续 push_back 扩容会释放旧缓冲区
m.def("bad_item", [](Container& c, std::size_t i) -> Item& { return c.items.at(i); },
      py::return_value_policy::reference_internal);

// 对：按值拷贝返回，或改传稳定标识/句柄查表；确实要返回引用则禁止修改期扩容
m.def("good_item", [](const Container& c, std::size_t i) { return c.items.at(i); },
      py::return_value_policy::copy);
```

**坑 3：持有 GIL 跑重计算，或在释放 GIL 后碰 Python 对象**

```cpp
// 错：在 gil_scoped_release 作用域内继续构造或访问 py::object，触发崩溃
py::gil_scoped_release release;
py::list out; // 未定义行为：无 GIL 访问 Python API

// 对：先备好纯 C++ 输入输出，释放 GIL 只跑纯 C++ 计算，出作用域后再回填 Python 对象
std::vector<double> input = fetch_from_python();
double result = 0.0;
{
    py::gil_scoped_release release;
    result = heavy_compute(input); // 纯 C++，无 Python 对象
}
return py::float_(result); // 已自动重新持 GIL
```

### 五、记忆锚点与高频自测问答

- **守卫包一切**：`scoped_interpreter` 最先构造、最后销毁，严禁全局 `py::object`。
- **保活≠地址稳**：`reference_internal` 防父对象早死，防不住内部容器扩容搬迁。
- **keep_alive 口诀**：`0` 返回值、`1` 为 `self` 或首参，左边活多久右边就活多久。
- **GIL 铁律**：纯 C++ 重活放 GIL，碰 Python 对象必持 GIL。

**1. 嵌入 Python 时，为什么退出阶段崩溃通常指向 `py::object` 析构顺序？**

> [!answer]- 展开参考回答
> `py::object` 等包装器在析构时会执行 `Py_DECREF` 操作 Python 引用计数。如果它们声明在 `scoped_interpreter` 之前或放在静态全局区，解释器关闭后才执行析构就会访问已销毁的运行时状态，引发崩溃。

**2. `py::keep_alive<0, 1>()` 和 `py::keep_alive<1, 2>()` 分别是什么意思？**

> [!answer]- 展开参考回答
> `keep_alive<Nurse, Patient>` 表示保活 `Nurse` 期间绝不销毁 `Patient`。`0` 是返回值，`1` 是 `self`（成员函数）或第一个参数，`2` 是第二个参数。因此 `<0, 1>` 是返回值保活 `self`（如返回内部成员引用）；`<1, 2>` 是 `self` 保活第二个参数（如容器保存外部传入对象引用）。

**3. 为什么 `take_ownership` 不能随意用在指向栈对象或成员变量的裸指针上？**

> [!answer]- 展开参考回答
> `take_ownership` 会让 Python 在对象回收时调用 `delete`。对栈对象或由 C++ 类成员拥有的地址执行 `delete`，会导致双重释放或破坏堆结构。成员引用应改用 `reference_internal` 或 `copy`。

**4. Windows 上链接 `python314t.dll` 刚启动就在 `PyType_HasFeature` 崩溃，该查什么？**

> [!answer]- 展开参考回答
> 先精简到只构造并销毁 `scoped_interpreter`。重点检查头文件、导入库、动态库版本架构是否一致，以及自由线程构建是否漏传 `-DPy_GIL_DISABLED=1` 编译宏（注意普通带 GIL 的构建不能加此宏）。

**5. 在 `gil_scoped_release` 作用域内，把一个 `py::str` 传入辅助函数只做只读打印，安全吗？**

> [!answer]- 展开参考回答
> 不安全。哪怕是读取、引用计数变化或销毁 `py::object`，在普通 CPython 下都要求持有 GIL。应先在释放 GIL 前转为 `std::string`，在无锁区只操作纯 C++ 数据。

**6. 什么情况下返回 `copy` 比 `reference_internal` 更合适？**

> [!answer]- 展开参考回答
> 当返回的是小对象、基础数值，或底层存储是可能发生扩容重分配的 `std::vector` 元素时，`copy` 开销极小且能彻底消除悬垂指针与跨语言共享可变状态的隐患。

| 自测题号 | 0 分（不会） | 1 分（模糊） | 2 分（基本会） | 3 分（透彻能写） |
| --- | --- | --- | --- | --- |
| 第 1 题（析构顺序） | ☐ | ☐ | ☐ | ☐ |
| 第 2 题（keep_alive） | ☐ | ☐ | ☐ | ☐ |
| 第 3 题（take_ownership） | ☐ | ☐ | ☐ | ☐ |
| 第 4 题（自由线程宏） | ☐ | ☐ | ☐ | ☐ |
| 第 5 题（GIL 边界） | ☐ | ☐ | ☐ | ☐ |
| 第 6 题（copy 取舍） | ☐ | ☐ | ☐ | ☐ |

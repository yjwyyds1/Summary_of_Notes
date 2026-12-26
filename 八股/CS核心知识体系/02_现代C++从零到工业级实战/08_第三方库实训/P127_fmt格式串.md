## P127

> [!abstract] 第三方库扩展（用到再看）· fmt 格式串与编译期检查
> **适用场景**：类型安全、高性能的字符串拼装与日志模板，也是 `C++20 std::format` 与 `C++23 std::print` 的主要前身。
> **返回主课**：[返回 CPP-14 · 文件流状态位与 C++20 std::format](<../02_复合类型、借用视图与内存生命周期/CPP-14_文件流状态位与C++20_std_format.md>)
> **相邻条目**：[P126 pybind11对象寿命](<P126_pybind11对象寿命.md>) ← 本篇 → [P128 OpenCL工作项边界](<P128_OpenCL工作项边界.md>)

### 一、核心心智与底层机制

传统 `printf` 写错 `%d` `%s` 就是未定义行为；`std::iostream` 虽然类型安全，但写法冗长且 `std::hex` 等状态会污染后续输出。`fmt` 兼具简洁占位符 `{}`、严格类型安全与极高吞吐。

两条核心心智：

- **编译期拦下绝大多数错误**：字面量格式串会在编译期校验语法与实参类型；外部运行期模板必须显式走 `fmt::runtime` 并捕获 `fmt::format_error`。
- **最小宽度不是截断上限**：`{:04d}` 只规定**至少** 4 个字符，`12345` 仍输出 `12345`；负数的 `-` 也占 1 位宽度。

```mermaid
flowchart TD
    A["收到格式化调用"] --> B{"格式串是否为编译期常量?"}
    B -- 是 --> C["consteval 或 FMT_COMPILE 校验语法与类型"]
    B -- 否 --> D["显式调用 fmt::runtime (运行期解析)"]
    D --> E{"解析与类型校验通过?"}
    E -- 否 --> F["抛出 fmt::format_error, 输出固定诊断"]
    C --> G["检查动态宽度是否在业务上限内"]
    E -- 是 --> G
    G -- 超限 --> H["提前拒绝, 避免海量填充分配"]
    G -- 合法 --> I["执行格式化写入 string 或 stdout"]
```

### 二、高频常用 API 与用法逐个拆解

#### 1. `fmt::format`、`fmt::print` 与 `fmt::format_to`

- **`fmt::format(fmt_str, args...)`**：返回新构建的 `std::string`。适合拼装消息、错误文本与协议载荷。
- **`fmt::print(fmt_str, args...)`**：直接输出到 `stdout`（也支持首个参数传 `FILE*` 如 `stderr`），免去中间 `std::string` 分配。
- **`fmt::format_to(out_iter, fmt_str, args...)`**：把结果直接追加到输出迭代器（如 `std::back_inserter(buf)`），在高频循环里可复用同一缓冲区避免反复分配。

#### 2. 位置索引 `{0}` `{1}`（严禁混用）

- **自动索引**：`fmt::format("{} + {} = {}", 2, 3, 5)` 按顺序消费参数。
- **手动索引**：`fmt::format("{1} before {0}, repeat {1}", "A", "B")` 可重排或复用同一参数，输出 `"B before A, repeat B"`。
- **硬规则**：**严禁**在同一条格式串里混用自动 `{}` 和手动 `{0}`，无论运行期还是编译期都会直接报错。

#### 3. 常用格式说明符

完整语法形如 `{[索引]:[填充][对齐][符号][#][0][宽度][.精度][类型]}`：

| 写法 | 示例输入 | 输出结果 | 说明 |
| --- | --- | --- | --- |
| `{:.2f}` | `3.14159` | `3.14` | 保留 2 位小数 |
| `{:04d}` | `7` `-7` `12345` | `0007` `-007` `12345` | 十进制补零最小宽度 4 |
| `{:#x}` | `255` | `0xff` | 带前缀十六进制（`#X` 大写） |
| `{:#b}` | `10` | `0b1010` | 带前缀二进制 |
| `{:>6}` | `"hi"` | `"    hi"` | 右对齐最小宽度 6 |
| `{:<6}` | `"hi"` | `"hi    "` | 左对齐最小宽度 6 |
| `{:*^6}` | `"hi"` | `"**hi**"` | 用 `*` 居中填充到 6 |
| `{:+d}` | `7` | `+7` | 正数也显式带 `+` 号 |
| `{:0{}}` | `-7, 4` | `-007` | 动态宽度（模板保持常量） |

#### 4. 自定义类型 `fmt::formatter<T>`

只要特化 `fmt::formatter<T>` 并提供 `parse` 与 `format` 两个成员函数，自定义结构体就能直接传给 `fmt::format`、`fmt::print` 与 `spdlog`：

- **`parse(fmt::format_parse_context& ctx)`**：解析冒号后的格式选项，最简实现直接返回 `ctx.begin()`（若不支持自定义选项且当前不是 `}` 或末尾，应抛 `fmt::format_error` 或检查）。
- **`format(const T& obj, fmt::format_context& ctx) const`**：注意必须加 **`const`** 限定符（`fmt` 9+ 与 `C++20 std::format` 强制要求），用 `fmt::format_to(ctx.out(), ...)` 写出内容并返回迭代器。

#### 5. 编译期检查与 `FMT_COMPILE`

- **默认检查**：在支持 `C++20 consteval` 的编译器上，普通字面量（如 `fmt::format("{:04", 7)`）直接编译失败。
- **`FMT_COMPILE("...")`**：位于 `<fmt/compile.h>`，在编译阶段把格式串彻底展开为直接格式化代码，省去运行期解析循环，适合热路径高频输出。
- **`fmt::runtime(str)`**：当格式串来自外部配置文件时才使用，它会关闭编译期检查并在运行期抛 `fmt::format_error`。

#### 6. CMake 接入

```cmake
find_package(fmt REQUIRED)

add_executable(fmt_demo main.cpp)
# 编译库模式（推荐）
target_link_libraries(fmt_demo PRIVATE fmt::fmt)
# 纯头文件模式可改为：fmt::fmt-header-only
```

### 三、完整可抄用的实战代码模板

#### 模板 1：真实 `fmt` 综合用法（含自定义 `formatter` 与 `FMT_COMPILE`）

```cpp
#include <cassert>       // assert
#include <fmt/compile.h> // FMT_COMPILE
#include <fmt/core.h>    // fmt::print
#include <fmt/format.h>  // fmt::format fmt::formatter fmt::runtime fmt::format_error
#include <iterator>      // std::back_inserter
#include <string>        // std::string

struct Order {
    int id;
    double price;
};

// 自定义类型格式化特化：让 Order 可直接用于 {} 占位符
template <>
struct fmt::formatter<Order> {
    // 最小 parse：本例不接受冒号后的自定义说明符
    constexpr auto parse(fmt::format_parse_context& ctx) {
        auto it = ctx.begin();
        if (it != ctx.end() && *it != '}') {
            throw fmt::format_error("Order does not support custom format specifiers");
        }
        return it;
    }

    // format 必须是 const 成员函数，向 ctx.out() 写出结果并返回新迭代器
    auto format(const Order& o, fmt::format_context& ctx) const {
        return fmt::format_to(ctx.out(), "Order(#{:04d}, {:.2f})", o.id, o.price);
    }
};

int main() {
    // 1. 位置索引与常用格式说明符
    assert(fmt::format("{1}-{0}", "end", "start") == "start-end");
    assert(fmt::format("{:.2f}", 3.14159) == "3.14");
    assert(fmt::format("{:04d}", 7) == "0007");
    assert(fmt::format("{:#x}", 255) == "0xff");
    assert(fmt::format("{:*^6}", "hi") == "**hi**");

    // 2. 动态宽度安全写法：模板保持常量，先校验宽度上限
    const int width = 4;
    if (width >= 0 && width <= 12) {
        assert(fmt::format("{:0{}}", -7, width) == "-007");
    }

    // 3. FMT_COMPILE 编译期展开，消除运行期格式解析开销
    std::string buf;
    fmt::format_to(std::back_inserter(buf), FMT_COMPILE("id={:04d} "), 12);
    assert(buf == "id=0012 ");

    // 4. 自定义类型直接使用
    Order ord{9, 19.5};
    fmt::print("{}\n", ord); // 直接输出到 stdout：Order(#0009, 19.50)

    // 5. 运行期外部模板必须显式包裹 fmt::runtime 并捕获异常
    bool caught = false;
    try {
        const std::string bad_tpl = "{";
        (void)fmt::format(fmt::runtime(bad_tpl), 7);
    } catch (const fmt::format_error&) {
        caught = true;
    }
    assert(caught);
    return 0;
}
```

#### 模板 2：纯标准 C++17 模拟零填充预算与防索引混用校验

不依赖第三方库，直接用 `g++ -std=c++17 -Wall -Wextra -Wpedantic` 编译运行。若使用 `C++20` 且标准库已提供 `<format>`，同样可直接对照 `std::format`。

```cpp
#include <cassert>  // assert
#include <cstddef>  // std::size_t
#include <optional> // std::optional
#include <string>   // std::string std::to_string

// 1. 模拟十进制零填充，严格限制宽度预算并避免无符号下溢
std::optional<std::string> pad_int(int value, int width) {
    if (width < 0 || width > 12) {
        return std::nullopt; // 在分配前直接拒绝非法或超大宽度
    }
    std::string text = std::to_string(value);
    const auto target = static_cast<std::size_t>(width);

    // 必须先比较 text.size() < target 再做减法，否则无符号下溢会算出接近 SIZE_MAX 的长度
    if (text.size() < target) {
        const std::size_t pos = (value < 0) ? 1 : 0; // 负号占第 0 位，零插在负号后
        text.insert(pos, target - text.size(), '0');
    }
    return text;
}

// 2. 简化扫描格式串，演示“严禁混用自动索引 {} 与手动索引 {0}”的规则
bool has_mixed_indexing(const std::string& tpl) {
    bool saw_auto = false;
    bool saw_manual = false;
    for (std::size_t i = 0; i < tpl.size(); ++i) {
        if (tpl[i] != '{') {
            continue;
        }
        // 转义的 "{{" 代表字面量 '{'，跳过两字符
        if (i + 1 < tpl.size() && tpl[i + 1] == '{') {
            ++i;
            continue;
        }
        if (i + 1 < tpl.size()) {
            const char next = tpl[i + 1];
            if (next == '}' || next == ':') {
                saw_auto = true; // {} 或 {:04d}
            } else if (next >= '0' && next <= '9') {
                saw_manual = true; // {0} 或 {1:.2f}
            }
        }
    }
    return saw_auto && saw_manual;
}

int main() {
    assert(pad_int(7, 4) == "0007");
    assert(pad_int(-7, 4) == "-007");
    assert(pad_int(12345, 4) == "12345"); // 最小宽度不会截断高位
    assert(!pad_int(7, 13));              // 超预算被拒绝

    assert(!has_mixed_indexing("{} + {}"));
    assert(!has_mixed_indexing("{0} + {1}"));
    assert(has_mixed_indexing("{} + {0}")); // 混用被检出
    assert(!has_mixed_indexing("{{0}} {}")); // 转义字面量不算手动索引
    return 0;
}
```

### 四、生产最常踩的 3 个坑（错对同框）

**坑 1：混用自动索引 `{}` 与手动索引 `{0}`**

```cpp
// 错：自动索引与手动索引混用，编译期（或运行期）直接报错
auto bad = fmt::format("{} and {0}", 10, 20);

// 对：要么全部自动，要么全部显式编号
auto ok1 = fmt::format("{} and {}", 10, 20);
auto ok2 = fmt::format("{0} and {1} again {0}", 10, 20);
```

**坑 2：把用户文本当格式串，或在 catch 块里重用坏模板**

```cpp
// 错：user_msg 若含花括号会抛异常；catch 里再拿 bad_tpl 格式化会二次抛异常
try {
    auto s = fmt::format(fmt::runtime(bad_tpl), 7);
} catch (const fmt::format_error&) {
    fmt::print(fmt::runtime(bad_tpl), 0); // 二次异常！
}

// 对：普通文本进 "{}"；异常处理分支只打印不依赖 bad_tpl 的固定诊断
try {
    auto s = fmt::format(fmt::runtime(bad_tpl), 7);
} catch (const fmt::format_error&) {
    fmt::print(stderr, "invalid format template id={}\n", template_id);
}
```

**坑 3：把 `{:04d}` 当截断，或动态宽度不设上限**

```cpp
// 错：未校验外部 width（若传入 100000000 会瞬间分配上百 MB 内存）
auto s = fmt::format("{:0{}}", value, untrusted_width);

// 对：模板保持常量，传入前强制检查业务宽度上下限
if (untrusted_width >= 0 && untrusted_width <= 12) {
    auto s = fmt::format("{:0{}}", value, untrusted_width);
}
```

### 五、记忆锚点与高频自测问答

- **索引不混用**：`{}` 和 `{0}` 只能二选一；`{{` 与 `}}` 转义字面量花括号。
- **宽度是下限**：`{:04d}` 只补零不截断，负号占 1 位。
- **自定义必 const**：`fmt::formatter<T>::format` 必须带 `const`。
- **热路径编译展开**：热点循环用 `FMT_COMPILE` 与 `fmt::format_to` 复用缓冲。

**1. 为什么 `fmt::format("{:04d}", 12345)` 返回 `"12345"` 而不是 `"2345"`？**

> [!answer]- 展开参考回答
> 格式说明符中的宽度 `4` 定义的是**最小字段宽度**而非最大截断长度。值不足 4 位时补前导零（负号占 1 位）；超过 4 位时完整输出以防数值失真。

**2. 同一个格式串里写 `"{} {0}"` 为什么会失败？**

> [!answer]- 展开参考回答
> `fmt` 与 `C++20 std::format` 规范都禁止混用自动顺序索引与手动数字索引，因为这会让参数消费游标产生歧义。必须统一写成 `"{} {}"` 或 `"{0} {1}"`。

**3. `fmt::print` 相比 `std::cout << fmt::format(...)` 有什么优势？**

> [!answer]- 展开参考回答
> `fmt::print` 直接把格式化字节写入底层 `FILE*` 流缓冲，省去了一次中间 `std::string` 的构造与堆内存分配，同时避免 `iostream` 的全局格式状态污染。

**4. 自定义 `fmt::formatter<T>` 最常见的编译错误是什么？**

> [!answer]- 展开参考回答
> 常见有两点：一是漏给 `format(...)` 函数加 `const` 限定符（新版本 `fmt` 与 `std::format` 强制要求）；二是未实现 `parse` 或未正确返回 `ctx.begin()` 或结束位置迭代器。

**5. `FMT_COMPILE("...")` 和普通字面量 `fmt::format("...")` 有什么区别？**

> [!answer]- 展开参考回答
> 普通字面量在 `C++20` 下做编译期语法与类型检查，但默认仍可能在运行期解析格式串；`FMT_COMPILE` 会把格式串在编译期直接展开成最优的拼接与写入指令，消除运行期解析循环，代价是稍微增加编译时间。

**6. 外部配置传入的动态格式串为什么不能直接传给 `fmt::format(tpl, x)`？**

> [!answer]- 展开参考回答
> 编译期检查要求格式串是常量表达式，非常量字符串无法通过 `consteval` 检查。必须显式包一层 `fmt::runtime(tpl)` 表明“接受运行期解析”，并放在 `try catch (const fmt::format_error&)` 中防御损坏模板。

| 自测题号 | 0 分（不会） | 1 分（模糊） | 2 分（基本会） | 3 分（透彻能写） |
| --- | --- | --- | --- | --- |
| 第 1 题（宽度语义） | ☐ | ☐ | ☐ | ☐ |
| 第 2 题（索引混用） | ☐ | ☐ | ☐ | ☐ |
| 第 3 题（print 优势） | ☐ | ☐ | ☐ | ☐ |
| 第 4 题（formatter） | ☐ | ☐ | ☐ | ☐ |
| 第 5 题（FMT_COMPILE） | ☐ | ☐ | ☐ | ☐ |
| 第 6 题（runtime 防护） | ☐ | ☐ | ☐ | ☐ |

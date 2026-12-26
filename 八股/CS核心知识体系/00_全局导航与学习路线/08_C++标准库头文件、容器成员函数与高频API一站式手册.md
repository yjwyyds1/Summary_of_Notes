---
id: TOOL-08
title: "C++ 标准库头文件、容器成员函数与高频 API 一站式手册"
aliases:
  - "C++标准库速查"
  - "STL容器API手册"
  - "C++头文件速查"
  - "08_C++标准库头文件、容器成员函数与高频API一站式手册"
status: active
tags:
  - 工具箱
  - C++
  - STL
  - 标准库
  - 速查手册
---

# TOOL-08：C++ 标准库头文件、容器成员函数与高频 API 一站式手册

> [!abstract] 🧭 手册定位与用法
> 本手册是写 C++ 与阅读知识库代码时的**一站式自包含参考**：涵盖高频头文件、容器全套常用成员函数、参数与返回值、C++17 C++20 版本边界、极简示例与高频踩坑。无需反复切去 cppreference。
> - 命令与 POSIX 系统调用查 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。
> - 编译 链接报错与崩溃排查查 [[03_C++常见编译链接报错与运行时崩溃排错字典]]。
> - 章节正文中的关键接口仍会就地讲解，本表用于系统对比与随时反查。

---

## 0. 目录跳转、按问题反查头文件与 C++17 C++20 差异

### 0.0 快速目录跳转

> [!tip] 用法提示
> 在 Obsidian 或编辑器中按 `Ctrl+F` 搜索头文件名称（如 `<algorithm>` `<memory>` `<mutex>`），或直接点击下面分组锚点跳转。

- **1. I/O 与流格式化**：`1.1 <iostream>` `1.2 <iomanip>` `1.3 <sstream>` `1.4 <fstream>` `1.5 <format>`(C++20)
- **2. 字符串与数值转换**：`2.1 <string>` `2.2 <string_view>`(C++17) `2.3 <cctype>` `2.4 <cstring>` `2.5 <charconv>`(C++17)
- **3. 核心容器**：`3.1 选型与复杂度总览` `3.2 <vector>` `3.3 <array> <deque> <list>` `3.4 <map> <unordered_map>` `3.5 <set> <unordered_set> <stack> <queue> <priority_queue>`
- **4. 迭代器与常用算法**：`4.1 <iterator>` `4.2 <algorithm>` `4.3 <numeric>`
- **5. 智能指针、工具与类型基础**：`5.1 <memory>` `5.2 <utility> <tuple>` `5.3 <optional> <variant>`(C++17) `5.4 <stdexcept> <cassert>` `5.5 <cstddef> <cstdint> <limits>` `5.6 <functional> <type_traits> <bit>(C++20) <span>(C++20)`
- **6. 时间与文件系统**：`6.1 <chrono>` `6.2 <filesystem>`(C++17)
- **7. 并发原语**：`7.1 <thread>` `7.2 <mutex> <shared_mutex>` `7.3 <condition_variable>` `7.4 <future>` `7.5 <atomic>`
- **8. 数学、随机数、正则与位集合**：`8.1 <cmath> <numbers>(C++20)` `8.2 <random>(C++11)` `8.3 <regex>(C++11)` `8.4 <bitset>`
- **9. 进阶容器与任意类型擦除**：`9.1 <forward_list>(C++11)` `9.2 <any>(C++17)`
- **10. C++20 现代核心库**：`10.1 <ranges>` `10.2 <concepts>` `10.3 <compare>` `10.4 <source_location>`
- **11. C++20 进阶并发协作与同步**：`11.1 <stop_token>` `11.2 <semaphore>` `11.3 <latch>` `11.4 <barrier>`
- **12. C++23 新兴高频库识读速览**：`12.1 <expected>` `12.2 <print>`
- **13. 十五条高频避坑铁律速查**

### 0.1 按用途分组反查头文件

#### I/O、格式化与文件
- **`<iostream>`**：标准输入输出 `std::cin` `std::cout` `std::cerr` `std::clog` 与流状态位
- **`<iomanip>`**：流格式化操纵器 `std::setw` `std::setfill` `std::setprecision` `std::fixed` `std::hex`
- **`<format>`（C++20）**：类型安全文本格式化 `std::format` `std::format_to`
- **`<sstream>`**：内存字符串流 `std::istringstream` `std::ostringstream` `std::stringstream`
- **`<fstream>`**：磁盘文本与二进制文件读写 `std::ifstream` `std::ofstream`

#### 字符串、字符与数值互转
- **`<string>`**：动态拥有型字符串 `std::string` `std::getline` `std::stoi` `std::to_string`
- **`<string_view>`（C++17）**：零拷贝只读字符串借用视图 `std::string_view`
- **`<cctype>`**：ASCII 字符分类与大小写转换 `std::isdigit` `std::isalpha` `std::tolower`
- **`<cstring>`**：裸内存与 C 风格字符串函数 `std::memcpy` `std::memmove` `std::memset` `std::strlen`
- **`<charconv>`（C++17）**：零堆分配高速数值与文本互转 `std::from_chars` `std::to_chars`

#### 容器与适配器
- **序列容器**：`<vector>`（首选动态数组） `<array>`（栈上定长） `<deque>`（双端队列） `<list>`（双向链表）
- **有序关联容器**：`<map>` `<set>`（底层红黑树，有序，按 $O(\log n)$ 查找）
- **无序哈希容器**：`<unordered_map>` `<unordered_set>`（底层哈希桶，均摊 $O(1)$ 查找）
- **容器适配器**：`<stack>`（栈） `<queue>`（队列与 `std::priority_queue` 堆）

#### 迭代器与算法
- **`<iterator>`**：迭代器辅助与插入器 `std::next` `std::prev` `std::distance` `std::back_inserter`
- **`<algorithm>`**：排序、二分、查找、计数、去重、变换与极值钳位
- **`<numeric>`**：累加、序列填充、最大公约数 `std::gcd` 与最小公倍数 `std::lcm`

#### 所有权、工具、类型与错误
- **`<memory>`**：智能指针 `std::unique_ptr` `std::shared_ptr` `std::weak_ptr` 与工厂函数
- **`<utility>` `<tuple>`**：`std::move` `std::forward` `std::exchange` `std::pair` `std::tuple` `std::tie`
- **`<optional>` `<variant>`（C++17）**：可空返回值 `std::optional` 与类型安全联合体 `std::variant`
- **`<stdexcept>` `<cassert>`**：标准异常层级、`what()`、`assert` 与 `NDEBUG`
- **`<cstddef>` `<cstdint>` `<limits>`**：`size_t` `ptrdiff_t` `std::byte`、定宽整数与数值极值
- **`<functional>` `<type_traits>`**：`std::function` `std::ref` `std::less` `std::greater` 与编译期类型萃取
- **`<bit>` `<span>`（C++20）**：安全按位重解释 `std::bit_cast`、位计数与连续内存视图 `std::span`

#### 时间、文件系统与并发
- **`<chrono>`**：时钟 `steady_clock` `system_clock`、耗时转换 `duration_cast` 与时间单位
- **`<filesystem>`（C++17）**：跨平台路径 `fs::path`、文件属性检查与目录遍历
- **`<thread>`**：`std::thread`、`std::jthread`（C++20）与 `std::this_thread`
- **`<mutex>` `<shared_mutex>`（C++17）**：互斥锁、RAII 守卫 `lock_guard` `unique_lock` `scoped_lock` 与读写锁
- **`<condition_variable>`**：条件变量等待与通知 `wait` `wait_for` `notify_one` `notify_all`
- **`<future>`**：一次性异步通道 `promise` `future` `packaged_task` `async`
- **`<atomic>`**：原子类型与内存序 `relaxed` `acquire` `release` `seq_cst`
- **`<stop_token>`（C++20）**：协作式取消 `stop_source` `stop_token` `stop_callback`
- **`<semaphore>` `<latch>` `<barrier>`（C++20）**：计数二元信号量、一次性门闩与可复用屏障

#### 数学、随机数、正则与位集合
- **`<cmath>`**：绝对值 `abs` `fabs`、根式幂指对 `sqrt` `cbrt` `pow` `exp` `log`、取整、`fmod` `hypot` `isnan` `isinf` `isfinite`、三角函数 `atan2`
- **`<numbers>`（C++20）**：标准编译期数学常数 `pi` `e` `sqrt2` `ln2` `phi`
- **`<random>`（C++11）**：`random_device` `mt19937` `uniform_int_distribution` `uniform_real_distribution` `normal_distribution` `bernoulli_distribution`（配合 `std::shuffle`）
- **`<regex>`（C++11）**：`regex` `regex_match` `regex_search` `smatch` `sregex_iterator` `regex_replace`
- **`<bitset>`**：编译期定长位集合 `std::bitset<N>`

#### 进阶容器、类型擦除与 C++20 23 现代库
- **`<forward_list>`（C++11）**：极省内存单向链表 `before_begin` `insert_after` `erase_after` `splice_after`
- **`<any>`（C++17）**：类型安全开放式单值容器 `std::any` 与 `std::any_cast`
- **`<ranges>`（C++20）**：惰性视图管道 `views::filter` `transform` `take` `drop` `reverse` `keys` `values` `iota`、投影与 `ranges::dangling`
- **`<concepts>`（C++20）**：`same_as` `convertible_to` `derived_from` `integral` `floating_point` `invocable` `predicate` 与自定义 `concept`
- **`<compare>`（C++20）**：三路比较 `<=>` 与 `strong_ordering` `weak_ordering` `partial_ordering`
- **`<source_location>`（C++20）**：无宏捕获调用点文件 行 列 函数名
- **`<expected>`（C++23）**：无异常“值或错误”返回值 `std::expected<T, E>` 与 `std::unexpected`
- **`<print>`（C++23，GCC 14+）**：直接格式化输出 `std::print` `std::println`

### 0.2 C++17 vs C++20 高频特性差异

#### 文本与格式化
- **字符串格式化**：C++17 用 `std::ostringstream` 配合 `<iomanip>` 或 `snprintf`；C++20 新增 `<format>` 的 `std::format("x={:.2f}", 3.14159)`，类型安全且不污染流状态。
- **前后缀判断**：C++17 用 `s.rfind("pre", 0) == 0` 或 `compare`；C++20 的 `string` 与 `string_view` 直接提供 `starts_with` `ends_with`。

#### 容器与算法
- **字典与集合判存在**：C++17 用 `m.find(k) != m.end()` 或 `m.count(k) > 0`；C++20 新增 `m.contains(k)` 直接返回 `bool`。
- **按值或按条件删元素**：C++17 用 `v.erase(std::remove_if(v.begin(), v.end(), pred), v.end())`；C++20 直接写 `std::erase(v, val)` `std::erase_if(v, pred)`。
- **定长数组推断**：C++20 新增 `std::to_array({1, 2, 3})` 自动推导长度与元素类型。
- **字典就地构造与覆写（C++17 已引入）**：`try_emplace` 与 `insert_or_assign` 在 C++17 与 C++20 中均可用。

#### 内存视图、位操作与类型工具
- **连续内存切片**：C++17 常传 `(const T* ptr, size_t len)` 裸对；C++20 新增 `<span>` 的 `std::span<const T>` `std::span<T>`。
- **按位重解释（防 UB）**：C++17 需写 `std::memcpy(&dst, &src, sizeof(dst))`；C++20 新增 `<bit>` 的 `std::bit_cast<Dst>(src)`，支持 `constexpr`。
- **去掉引用与 cv 限定**：C++17 常用 `std::decay_t<T>`（会把数组与函数退化成指针）或手写组合；C++20 新增 `std::remove_cvref_t<T>` 更精确。
- **结构化绑定**：C++17 引入 `auto [k, v] = pair;`；C++20 进一步允许 lambda 直接捕获结构化绑定变量。

#### 并发与同步
- **线程生命周期与取消**：C++17 用 `std::thread` 配手写 RAII 与 `std::atomic<bool>` 通知退出；C++20 新增 `std::jthread` 自动 `join()` 并内置 `std::stop_token` 协作取消。
- **多锁防死锁（C++17 已引入）**：`std::scoped_lock lk(m1, m2);` 在 C++17 与 C++20 中均可用。

> [!tip] 编译标准选择
> 学习现代特性建议 `-std=c++20`；兼容老工具链或做 C++17 对照时用 `-std=c++17`。**注意**：`<format>` 需较新编译器（GCC 13+、Clang 17+、MSVC 19.29+）。

---

## 1. I/O 与流格式化

### 1.1 `<iostream>`：标准输入输出与流状态

以下示例需要 `#include <iostream>`。交互式片段放进 `main` 函数运行。

#### `std::cin` 读取标准输入

```cpp
int count{};
if (std::cin >> count) {
    std::cout << count << '\n';
}
```

输入 `12` 后输出 `12`。`>>` 跳过前导空白并尝试读取整数，失败时条件为假。

#### `std::cout` 写入标准输出

```cpp
std::cout << "count=" << 12 << '\n';  // count=12
```

`<<` 按顺序向输出流写文字、数字和换行符。

#### `std::cerr` 写入错误信息

```cpp
std::cerr << "open failed\n";
```

写入标准错误流。它默认带 `unitbuf` 标志，每次输出操作后请求刷新。

#### `std::clog` 写入日志

```cpp
std::clog << "processing\n";
```

同样关联标准错误输出，可用于一般日志。它默认没有 `cerr` 的 `unitbuf` 自动刷新设置。

#### `std::endl` 换行并刷新

```cpp
std::cout << "ready" << std::endl;
```

写入换行符，再刷新输出流。仅需换行时可用 `'\n'`，避免每次都主动刷新。

#### `sync_with_stdio` 控制 C 与 C++ 标准流同步

```cpp
bool was_synced = std::ios::sync_with_stdio(false);
```

参数 `false` 请求关闭同步，返回调用前的同步状态。应在标准流发生输入输出之前设置。关闭同步后混用两套流时，输出顺序可能与书写顺序不同。

#### `tie` 设置关联的输出流

```cpp
std::cin.tie(nullptr);
std::cout << "number: " << std::flush;
int value{};
std::cin >> value;
```

`tie(nullptr)` 解除 `cin` 与原输出流的关联。读取前不会再因此自动刷新提示，所以此处用 `std::flush` 主动刷新。

#### `good` 判断流状态是否正常

```cpp
bool ready = std::cin.good();
```

没有设置错误或到达文件尾标志时返回 `true`。

#### `fail` 检查读取失败

```cpp
int value{};
std::cin >> value;
bool failed = std::cin.fail();
```

如果输入 `abc`，整数读取失败，`failed` 为 `true`。条件 `if (std::cin >> value)` 也可直接判断这次读取是否成功。

#### `eof` 检查文件尾标志

```cpp
bool at_end = std::cin.eof();
```

读取操作遇到输入结束后，该标志可能被设置。用读取操作本身作为循环条件可以避免多处理一次。

#### `bad` 检查严重流错误

```cpp
bool serious_error = std::cin.bad();
```

出现严重输入输出错误时返回 `true`。

#### `clear` 清除流状态

```cpp
std::cin.clear();
```

重置错误标志，未读取的字符仍留在输入中。

#### `ignore` 丢弃输入

```cpp
#include <iostream>
#include <limits>

int main() {
    // 丢弃当前行剩余字符直到遇到换行符 '\n'（含换行符本身）
    std::cin.ignore(std::numeric_limits<std::streamsize>::max(), '\n');
    return 0;
}
```

第一个参数是最多丢弃的字符数，第二个是终止字符。丢弃到换行符时也会丢弃该换行符，或在达到数量上限和输入结束时停止。输入失败后通常先 `clear()` 再调用。

### 1.2 `<iomanip>`：流操纵器（格式化输出）

以下示例需 `#include <iomanip>` 与 `#include <iostream>`。流操纵器大多是**持久状态**（会一直影响后续输出），只有 **`std::setw`** 是一次性的。

#### `std::setw` 设置最小字段宽度

作用：指定**下一次**输出项占用的最小字符宽度（`C++98` 起）。

```cpp
#include <iomanip>
#include <iostream>

int main() {
    std::cout << "[" << std::setw(5) << 42 << "]\n";  // 输出 [   42]
    std::cout << "[" << 42 << "]\n";                  // 输出 [42]，setw 已失效
}
```

参数为整数宽度 `n`，返回流操纵器。易错点：**`setw` 仅对紧随其后的那一次输出生效**，连续打印多列必须每次重写；若内容本身超过宽度 `n`，不会截断，而是完整输出。

#### `std::setfill` 设置补齐字符

作用：将宽度不足时的填充字符从默认空格改成指定字符（`C++98` 起）。

```cpp
#include <iomanip>
#include <iostream>

int main() {
    std::cout << std::setfill('0');                   // 持久改成 '0'
    std::cout << std::setw(4) << 7 << '\n';           // 输出 0007
    std::cout << std::setw(4) << 12 << '\n';          // 输出 0012
    std::cout << std::setfill(' ');                   // 用完记得恢复为空格
}
```

参数为字符 `ch`。易错点：**`setfill` 是持久的**，改过 `'0'` 后若忘记恢复，后面所有带 `setw` 的表格对齐都会被补零。

#### `std::setprecision` 设置浮点精度

作用：控制浮点数的输出位数（`C++98` 起）。

```cpp
#include <iomanip>
#include <iostream>

int main() {
    double pi = 3.1415926;
    std::cout << std::setprecision(4) << pi << '\n';              // 输出 3.142（总有效数字 4 位）
    std::cout << std::fixed << std::setprecision(2) << pi << '\n'; // 输出 3.14（小数点后 2 位）
}
```

参数为整数 `n`，状态持久。易错点：未搭配 `std::fixed` 或 `std::scientific` 时，`n` 表示**有效数字总位数**而不是小数位数；想固定保留两位小数必须先开 `std::fixed`。

#### `std::fixed` 固定小数点格式

作用：将浮点数切换为定点小数格式，避免自动跳到科学计数法（`C++98` 起，另有 `std::scientific` 与 C++11 的 `std::defaultfloat`）。

```cpp
#include <iomanip>
#include <iostream>

int main() {
    double big = 1234567.5;
    std::cout << std::fixed << std::setprecision(1) << big << '\n'; // 输出 1234567.5
    std::cout << std::defaultfloat << big << '\n';                  // 恢复默认，输出 1.23457e+06
}
```

状态持久。易错点：与 `setprecision` 配合后会对后续所有浮点输出生效，需要恢复时显式输出 `std::defaultfloat`（C++11）。

#### `std::left` 与 `std::right` 对齐方式

作用：指定内容在 `setw` 宽度内靠左或靠右对齐（`C++98` 起，默认右对齐）。

```cpp
#include <iomanip>
#include <iostream>

int main() {
    std::cout << std::left << std::setw(6) << "hi" << "|\n";  // 输出 hi    |
    std::cout << std::right << std::setw(6) << "hi" << "|\n"; // 输出     hi|
}
```

状态持久，无参数。易错点：没有搭配 `setw` 时对齐操纵器看不出任何效果。

#### `std::boolalpha` 布尔值英文输出

作用：把 `bool` 输出为 `true` 或 `false`，而非 `1` 或 `0`（`C++98` 起，用 `std::noboolalpha` 恢复）。

```cpp
#include <iomanip>
#include <iostream>

int main() {
    bool ok = true;
    std::cout << std::boolalpha << ok << '\n';   // 输出 true
    std::cout << std::noboolalpha << ok << '\n'; // 输出 1
}
```

状态持久。易错点：同样影响 `std::cin >> std::boolalpha >> ok`，开启后只接受字面 `"true"` `"false"`。

#### `std::hex` `std::dec` `std::oct` 整数进制

作用：切换后续整数的输入输出进制为十六进制、十进制或八进制（`C++98` 起，仅影响整数）。

```cpp
#include <iomanip>
#include <iostream>

int main() {
    int n = 255;
    std::cout << std::hex << n << '\n'; // 输出 ff
    std::cout << std::oct << n << '\n'; // 输出 377
    std::cout << std::dec << n << '\n'; // 恢复十进制，输出 255
}
```

状态持久。易错点：**极易忘记切回 `std::dec`**，导致后续打印下标或报错行号全部变成十六进制。

#### `std::showbase` 显示进制前缀

作用：为十六进制输出 `0x`、八进制输出 `0` 前缀（`C++98` 起，用 `std::noshowbase` 关闭）。

```cpp
#include <iomanip>
#include <iostream>

int main() {
    std::cout << std::showbase << std::hex << 42 << '\n';    // 输出 0x2a
    std::cout << std::noshowbase << std::dec << 42 << '\n';  // 恢复十进制并关闭前缀，输出 42
}
```

状态持久。易错点：数值为 `0` 时，`std::showbase` **不会**输出 `0x` 前缀，仍只打印 `0`。

### 1.3 `<sstream>`：内存字符串流

#### `std::istringstream` 从字符串读取

```cpp
#include <cassert>
#include <sstream>
#include <string>

int main() {
    std::istringstream input("12 apple");
    int count{};
    std::string name;
    input >> count >> name;
    assert(count == 12 && name == "apple");
}
```

构造参数提供要读取的字符串。`>>` 按类型读取，读取失败会设置流状态。可以写 `while (input >> name)` 持续读取单词。

#### `std::ostringstream` 向字符串写入

```cpp
#include <cassert>
#include <sstream>

int main() {
    std::ostringstream output;
    output << "count=" << 12;
    assert(output.str() == "count=12");
}
```

`<<` 将内容写入内存中的流。`str()` 返回当前内容的 `std::string` 副本。

#### `std::stringstream` 同时读写

```cpp
#include <cassert>
#include <sstream>

int main() {
    std::stringstream stream;
    stream << 12;
    int value{};
    stream >> value;
    assert(value == 12);
    stream.str("");  // 清空内容
    stream.clear();  // 清除可能已有的失败状态
}
```

复用之前可以用 `str("")` 更换底层内容，再用 `clear()` 清除错误状态。

### 1.4 `<fstream>`：文件流

下面使用 `<fstream>`，文件名均相对于当前工作目录。写入示例使用单独的实验文件。

#### `std::ifstream` 打开文件读取

```cpp
std::ifstream input("sample.txt");
if (!input) {
    // 打开失败，处理错误
}
```

构造时提供路径，打开失败后流状态为失败。读取前先检查流状态。

#### `std::ofstream` 打开文件写入

```cpp
std::ofstream output("sample.txt");
output << "hello\n";
```

默认打开方式会截断已有文件。在实验目录使用示例，正式程序应检查打开和写入是否成功。

#### `std::ios::app` 追加内容

```cpp
std::ofstream output("sample.txt", std::ios::app);
output << "next\n";
```

第二个参数指定追加模式，每次写入都发生在文件末尾。

#### `std::ios::binary` 使用二进制模式

```cpp
std::ifstream input("sample.bin", std::ios::binary);
```

二进制模式避免文本模式的换行转换。读取二进制文件时使用该模式。

#### `std::ios::ate` 打开后定位到末尾

```cpp
std::ifstream input("sample.bin", std::ios::binary | std::ios::ate);
auto end_position = input.tellg();
```

`|` 组合打开模式。打开时定位到末尾，之后可以用 `seekg` 调整读取位置。

#### `std::ios::trunc` 截断已有内容

```cpp
std::ofstream output("sample.txt", std::ios::trunc);
```

打开成功时清空已有内容。普通 `ofstream` 默认打开方式也会截断，使用前确认文件可覆盖。

#### `read` 读取固定数量的字符

```cpp
char buffer[4]{};
std::ifstream input("sample.bin", std::ios::binary);
input.read(buffer, 4);
auto actual = input.gcount();  // 最后一次非格式化读取取得的字节数
```

第一个参数是目标缓冲区，第二个是最多读取的字符数。文件不足四字节时用 `gcount()` 观察实际数量。

#### `write` 写入固定数量的字符

```cpp
const char bytes[] = {'A', 'B'};
std::ofstream output("sample.bin", std::ios::binary);
output.write(bytes, 2);
```

第一个参数指向数据，第二个是写入的字符数。写入后检查流状态，关闭文件时也可能出现错误。

#### `close` 显式关闭

```cpp
std::ofstream output("sample.txt");
output << "hello";
output.close();
if (!output) {
    // 写入或关闭失败，处理错误
}
```

流对象析构时会自动关闭。需要检查关闭阶段的错误时，可显式调用 `close()` 并检查状态。

### 1.5 `<format>`（C++20）：现代类型安全格式化

需要 `#include <format>` 与 `-std=c++20`（GCC 13+、Clang 17+、MSVC 19.29+）。与 `<iomanip>` 不同，它**不修改全局流状态**，格式串在编译期完成类型校验。

#### 基础占位 `{}` 自动顺序填充

作用：按实参出现顺序把值格式化进新 `std::string`（`C++20`）。

```cpp
#include <format>
#include <string>

int main() {
    // 依次填入 "C++" 和 7
    std::string msg = std::format("lang={}, level={}", "C++", 7);
    // msg 为 "lang=C++, level=7"
    // 需要输出字面花括号时成对转义 {{ 和 }}
    std::string braced = std::format("{{key:{}}}", 42);
    // braced 为 "{key:42}"
}
```

参数为编译期格式字符串与任意可格式化实参，返回 `std::string`。易错点：格式串必须是编译期常量；若格式串来自运行时变量，需用 `std::vformat`（一般极少用到）。

#### 手动索引 `{0}` `{1}` 复用与重排

作用：按参数下标指定替换位置，支持重复引用或调换顺序（`C++20`）。

```cpp
#include <format>
#include <string>

int main() {
    // 第 0 个参数是 "Alice"，第 1 个参数是 95
    std::string s = std::format("{1} pts for {0} ({0})", "Alice", 95);
    // s 为 "95 pts for Alice (Alice)"
}
```

易错点：**严禁在同一个格式串中混用自动占位 `{}` 与手动索引 `{0}`**，例如 `std::format("{} {0}", 1)` 会直接**编译报错**。

#### 格式说明 `{:.2f}` `{:04d}` `{:x}`

作用：在冒号 `:` 后控制小数位数、补零宽度、进制前缀与对齐（`C++20`）。

```cpp
#include <format>
#include <string>

int main() {
    std::string f = std::format("{:.2f}", 3.14159);     // "3.14"：定点小数点后 2 位
    std::string p = std::format("{:04d}", 7);           // "0007"：十进制补零至宽度 4
    std::string h = std::format("{:x}", 255);           // "ff"：小写十六进制
    std::string hp = std::format("{:#06x}", 42);        // "0x002a"：# 加 0x 前缀并补零到总宽 6
    std::string al = std::format("[{:<5}] [{:>5}]", "a", "b"); // "[a    ] [    b]"：左对齐 右对齐
}
```

常见语法口诀：`[[填充]对齐][符号][#][0][宽度][.精度][类型]`。易错点：给整数加 `.2` 精度（如 `{:.2d}`）属于非法格式说明，编译期直接报错。

#### `std::format_to` 直接写入输出缓冲区

作用：把格式化结果直接写入迭代器目标，避免先构造临时 `std::string`（`C++20`）。

```cpp
#include <format>
#include <iterator>
#include <string>

int main() {
    std::string buf = "log: ";
    // 追加写入已有 string，避免多一次堆分配
    std::format_to(std::back_inserter(buf), "id={:03d}, ok={}", 5, true);
    // buf 为 "log: id=005, ok=true"
}
```

第一个参数为输出迭代器（如 `std::back_inserter(buf)` 或原生字符数组指针），返回写入末尾后的迭代器。易错点：写入固定大小裸数组时不会自动补 `'\0'`，有长度上限请优先使用 `std::format_to_n` 防越界写。

> [!warning] 工具链回退说明
> 若老编译器不支持 `<format>`，可退回 `<sstream>` 或 C 函数 `snprintf`（注意传缓冲区总长度并检查截断返回值）。

---

## 2. 字符串与数值转换

### 2.1 `<string>`：动态拥有型字符串

以下示例需 `#include <string>`。`std::string` 内部管理字节数组，在堆上按需扩容（短串通常启用小字符串优化 SSO），并保证末尾隐式维护 `'\0'`。

#### `size` `length` `empty` `clear` 长度、判空与清空

作用：查询字节长度、判断是否为空，以及清空内容（`C++98` 起）。

```cpp
#include <string>

int main() {
    std::string s = "hello";
    std::size_t n1 = s.size();   // 5，按字节计数（不是 UTF-8 字符数）
    std::size_t n2 = s.length(); // 5，与 size() 完全等价
    bool is_empty = s.empty();   // false
    s.clear();                   // 清空为 ""，通常不释放已分配容量
    is_empty = s.empty();        // true
}
```

`size()` 与 `length()` 均返回无符号 `std::size_t`。易错点：处理中文 UTF-8 字符串时，一个汉字通常占 3 字节，`size()` 返回的是字节数而非视觉字符数；`clear()` 不等于归还堆内存。

#### `push_back` `pop_back` `append` `+=` 尾部增删与拼接

作用：在字符串末尾追加字符、子串，或弹出最后一个字符（`push_back` `append` `+=` 为 `C++98`，`pop_back` 为 `C++11`）。

```cpp
#include <string>

int main() {
    std::string s = "ab";
    s.push_back('c');   // "abc"：末尾追加单个字符
    s += "de";          // "abcde"：最常用拼接写法
    s.append(2, '!');   // "abcde!!"：追加 2 个 '!'
    s.pop_back();       // "abcde!"：删除末尾字符
}
```

易错点：**对空字符串调用 `pop_back()` 是未定义行为（UB）**，弹出前必须先确认 `!s.empty()`；大量循环拼接前先调 `reserve(n)` 可减少多次扩容拷贝。

#### `substr` 截取子串副本

作用：从指定下标截取一段新 `std::string`（`C++98` 起）。

```cpp
#include <string>

int main() {
    std::string s = "hello world";
    std::string a = s.substr(6, 5); // "world"：从下标 6 起最多取 5 字节
    std::string b = s.substr(6);    // "world"：省略长度时默认取到末尾（npos）
}
```

参数为 `(pos = 0, count = std::string::npos)`，返回**全新拷贝**。易错点：`pos > s.size()` 会抛出 `std::out_of_range`；`pos + count` 超出尾端时自动截断到末尾，不报错。仅需只读借用时（C++17）优先用 `std::string_view::substr` 避免拷贝。

#### `find` `rfind` `find_first_of` `find_first_not_of` 与 `npos` 查找

作用：查找子串位置或字符集合中任意字符的位置（`C++98` 起）。

```cpp
#include <string>

int main() {
    std::string s = "  foo/bar/foo";
    auto p1 = s.find("foo");                 // 2：首次出现完整子串的位置
    auto p2 = s.rfind("foo");                // 10：最后一次出现完整子串的位置
    auto p3 = s.find_first_of("/\\");        // 5：命中 '/' 或 '\' 中任意一个字符
    auto p4 = s.find_first_not_of(" \t");    // 2：跳过前导空白，常用于 trim
    bool miss = (s.find("xyz") == std::string::npos); // true：未找到返回 npos
}
```

均返回 `std::size_t`，找不到时返回哨兵常量 `std::string::npos`（值为无符号最大值）。易错点：**禁止**把返回值存进 `int` 再和 `-1` 比较；`find_first_of("ab")` 找的是 `'a'` **或** `'b'`，不是完整子串 `"ab"`。

#### `replace` `erase` `insert` 原地修改

作用：在指定位置插入、删除或替换一段内容（`C++98` 起）。

```cpp
#include <string>

int main() {
    std::string s = "hello world";
    s.insert(5, ",");           // "hello, world"：在下标 5 前插入
    s.replace(7, 5, "C++");     // "hello, C++"：把从 7 开始的 5 字节换成 "C++"
    s.erase(5, 1);              // "hello C++"：删掉下标 5 起的 1 字节
}
```

三者均会移动后续字符并可能导致扩容（使已有指针 引用 迭代器失效）。易错点：`erase(pos, count)` 传下标时删一段；若传迭代器 `s.erase(it)` 只删单个字符并**返回下一位置的迭代器**。

#### `compare` 字典序比较

作用：按字典序比较两个字符串或子串，返回负 零 正整数（`C++98` 起）。

```cpp
#include <string>

int main() {
    std::string a = "apple";
    std::string b = "banana";
    int r = a.compare(b);            // 负数：表示 "apple" < "banana"
    int sub = a.compare(0, 3, "app"); // 0：只比 a[0..2] 与 "app"
}
```

返回值 `< 0` 表示小于、`== 0` 表示相等、`> 0` 表示大于。易错点：仅做完整字符串判等或排序时直接写 `a == b` `a < b` 更清晰；需要零拷贝比较子串片段时才用 `compare`。

#### `starts_with` `ends_with` 判断前后缀

作用：直接判断字符串是否以指定前缀开头或后缀结尾（`C++20`）。

```cpp
#include <string>

int main() {
    std::string file = "report.pdf";
    bool is_rep = file.starts_with("report"); // true
    bool is_pdf = file.ends_with(".pdf");     // true
}
```

参数可为 `std::string_view`、`char` 或 `const char*`，返回 `bool`。C++17 无此成员，可退回 `file.rfind("report", 0) == 0` 或转 `std::string_view`。

#### `c_str` 与 `data` 获取底层字符指针

作用：拿到连续字符数组的首地址，常用于对接 C 接口或系统调用（`C++98` 起；非 const `data()` 返回 `char*` 为 `C++17`）。

```cpp
#include <cstdio>
#include <string>

int main() {
    std::string s = "config.ini";
    const char* cptr = s.c_str(); // 保证末尾有 '\0'，适合 printf/open
    char* raw = s.data();         // C++17 起非 const string 可写 raw[0]
    raw[0] = 'C';                 // s 变为 "Config.ini"
    std::puts(cptr);              // 打印 Config.ini
}
```

易错点：一旦对 `s` 执行追加或清空触发重分配，`c_str()` 与 `data()` 返回的旧指针**立即失效**；绝不能写入 `raw[s.size()]`（末尾隐式 `'\0'` 位置只允许写 `'\0'`，不能改成其他字符）。

#### `std::getline` 读取整行

作用：从输入流读取直到分隔符（默认 `'\n'`）的内容到 `std::string`（`C++98` 起）。

```cpp
#include <iostream>
#include <limits>
#include <sstream>
#include <string>

int main() {
    std::istringstream in("42\nhello world\n");
    int n = 0;
    in >> n;                                                  // 读走 42，缓冲区仍留有 '\n'
    in.ignore(std::numeric_limits<std::streamsize>::max(), '\n'); // 先丢弃残留换行符
    std::string line;
    std::getline(in, line);                                   // line 为 "hello world"（不含 '\n'）
}
```

返回输入流引用，可直接作 `while (std::getline(in, line))` 条件。易错点：**`in >> n` 后紧跟 `std::getline` 会读到空行**，因为 `>>` 把回车留在缓冲区了，必须先用 `ignore` 清掉换行。

#### `std::stoi` `std::stol` `std::stod` 与 `std::to_string` 数值文本互转

作用：在 `std::string` 与整数 浮点数之间转换（`C++11` 起）。

```cpp
#include <cstddef>
#include <string>

int main() {
    std::string num_text = std::to_string(42); // "42"
    std::size_t pos = 0;
    // base 默认 10；pos 返回停止解析时的下标
    int x = std::stoi("12abc", &pos, 10);      // x 为 12，pos 为 2（并未报错！）
    bool strict_ok = (pos == std::string("12abc").size()); // false：存在尾缀垃圾字符
    long lv = std::stol("ff", nullptr, 16);    // 255（十六进制）
    double dv = std::stod("3.14");             // 3.14
}
```

易错点（高频面试笔试坑）：
- **异常**：无有效数字时抛 `std::invalid_argument`，超出目标类型范围时抛 `std::out_of_range`。
- **尾缀陷阱**：`"12abc"` 会**静默成功返回 `12`**，想严格校验整串都是数字，必须传入 `&pos` 并检查 `pos == s.size()`。
- **`std::to_string` 浮点精度**：默认固定输出 6 位小数，需要精确格式时改用 `std::format` 或 `std::ostringstream`。

### 2.2 `<string_view>`（C++17）：只读借用切片

`std::string_view` 本质上只是 `{const char* ptr, size_t len}`，**不拥有内存，不负责释放，也不保证以 `'\0'` 结尾**。

下面各段使用 C++17，分别包含 `<string_view>` 并以 `std::string_view sv = "hello";` 开始。

#### `data` 取视图的起点

```cpp
const char* p = sv.data();  // p[0] 是 'h'
```

返回指向第一个字符的指针。视图本身不保证结尾有空字符，不能直接当作 C 字符串使用。

#### `size` 查看长度

```cpp
auto n = sv.size();  // 5
```

返回视图中的字符单元数，对 `char` 字符串对应字节数。

#### `empty` 检查空视图

```cpp
bool is_empty = sv.empty();  // false
```

返回布尔值，长度为 0 时结果为 `true`。

#### `substr` 取得一段视图

```cpp
auto part = sv.substr(1, 3);  // "ell"
```

第一个参数是起始下标，第二个是最多取多少个字符。结果仍借用原文字，起始位置超过长度时抛出 `std::out_of_range`。

#### `remove_prefix` 移动视图起点

```cpp
sv.remove_prefix(2);  // sv 看到 "llo"
```

参数是从左侧移除的字符数，原文字不变。数量不能超过当前长度。

#### `remove_suffix` 移动视图终点

```cpp
sv.remove_suffix(2);  // sv 看到 "hel"
```

参数是从右侧移除的字符数，原文字不变。数量不能超过当前长度。

#### `find` 查找内容

```cpp
auto pos = sv.find("ll");  // 2
```

返回第一次匹配的位置。找不到时返回 `std::string_view::npos`，可先比较再使用下标。

#### `starts_with` 判断前缀

```cpp
bool yes = sv.starts_with("he");  // true，C++20
```

参数可以是视图、字符或 C 字符串，返回 `bool`。

#### `ends_with` 判断后缀

```cpp
bool yes = sv.ends_with("lo");  // true，C++20
```

参数和返回值与 `starts_with` 相同。

> [!danger] `string_view` 两大悬垂铁律
> 1. **绝不返回局部 `string` 的 `string_view`**：函数返回后局部 `string` 析构，`string_view` 立刻悬垂。
> 2. **绝不把 `sv.data()` 当 C 字符串传给 `printf("%s")`、`open()`、`atoi()` 等**：切片未必以 `'\0'` 结尾，会越界读。

### 2.3 `<cctype>`：字符分类与大小写

下面的示例使用 `#include <cctype>`，结果受当前 C 语言环境影响。判断函数都返回 `int`，非零表示符合条件。

#### `std::isdigit` 判断数字

```cpp
bool digit = std::isdigit('7') != 0;  // true
```

参数是字符对应的整数值，这里判断十进制数字字符。

#### `std::isalpha` 判断字母

```cpp
bool letter = std::isalpha('A') != 0;  // true
```

返回非零表示该字符在当前语言环境中属于字母。

#### `std::isalnum` 判断字母或数字

```cpp
bool word = std::isalnum('7') != 0;  // true
```

适合按字符检查字母或数字，不包含下划线。

#### `std::isspace` 判断空白

```cpp
bool space = std::isspace('\n') != 0;  // true
```

换行符、空格和制表符属于常见空白字符。

#### `std::isxdigit` 判断十六进制数字

```cpp
bool hex_digit = std::isxdigit('F') != 0;  // true
```

例如数字字符以及 `A` 到 `F` 和 `a` 到 `f` 都可作为十六进制数字。

#### `std::islower` 判断小写字母

```cpp
bool lower = std::islower('a') != 0;  // true
```

返回非零表示属于当前语言环境中的小写字符。

#### `std::isupper` 判断大写字母

```cpp
bool upper = std::isupper('A') != 0;  // true
```

返回非零表示属于当前语言环境中的大写字符。

#### `std::tolower` 转为小写

```cpp
char lower = static_cast<char>(std::tolower('A'));  // 'a'
```

返回转换后的字符值，类型为 `int`。没有对应小写形式时返回原值。

#### `std::toupper` 转为大写

```cpp
char upper = static_cast<char>(std::toupper('a'));  // 'A'
```

返回转换后的字符值，类型为 `int`。没有对应大写形式时返回原值。

> [!danger] `unsigned char` 强转铁律
> `<cctype>` 要求实参是 `unsigned char` 可表示的值或 `EOF`。在 `char` 有符号的平台上，UTF-8 中的某些字节会表现为负值，直接传入可能产生未定义行为。传入普通 `char` 前先转换：
> ```cpp
> std::isdigit(static_cast<unsigned char>(c))
> static_cast<char>(std::tolower(static_cast<unsigned char>(c)))
> ```

### 2.4 `<cstring>`：C 风格内存与字符串

下面的片段分别放在 `main` 中运行。字节复制对象时，要确认目标对象和复制方式符合类型要求。

#### `std::memcpy` 复制不重叠的字节

```cpp
char source[]{'A', 'B', 'C'};
char target[3]{};
std::memcpy(target, source, 3);  // target 为 {'A', 'B', 'C'}
```

三个参数依次是目标地址、源地址和字节数，返回目标地址。两段范围必须有效且不能重叠。含所有权的非平凡对象不应靠复制其对象字节来复制对象。

#### `std::memmove` 复制允许重叠的字节

```cpp
char text[]{"ABCDE"};
std::memmove(text + 1, text, 4);  // text 为 "AABCD"
```

参数和返回值与 `memcpy` 类似，允许源范围和目标范围重叠。

#### `std::memset` 按字节填充

```cpp
char buffer[4]{};
std::memset(buffer, 'A', 3);  // buffer 为 "AAA"
```

第二个参数先转成 `unsigned char`，第三个参数为字节数。它逐字节填充，`memset(int_array, 1, sizeof int_array)` 并不等于把每个 `int` 设为 1。

#### `std::memcmp` 比较字节

```cpp
char a[]{'A', 'B'};
char b[]{'A', 'C'};
int result = std::memcmp(a, b, 2);  // 负数
```

比较前 `n` 个字节，返回负数、零或正数，分别表示小于、等于或大于。结构体可能有填充字节，比较对象值时应比较成员。

#### `std::strlen` 计算 C 字符串长度

```cpp
const char* text = "ABC";
auto length = std::strlen(text);  // 3
```

返回第一个空字符之前的字节数，不包含末尾空字符。输入必须指向有效且以空字符结尾的字符串。

#### `std::strcmp` 比较 C 字符串

```cpp
int result = std::strcmp("ABC", "ABC");  // 0
```

两字符串内容相等时返回零，其他情况返回负数或正数。两个输入都必须以空字符结尾。

### 2.5 `<charconv>`（C++17）：零分配高速数值转换

需要 `#include <charconv>` 与 `#include <system_error>`。它**不分配堆内存、不抛异常、不受 locale 语言环境影响**，是高性能解析与日志序列化的首选。

#### `std::from_chars` 将字符区间解析为数值

作用：把左闭右开字符区间 `[first, last)` 解析为整数或浮点数（`C++17`）。

```cpp
#include <charconv>
#include <string_view>
#include <system_error>

int main() {
    std::string_view text = "1234";
    int value = 0;
    const char* first = text.data();
    const char* last = first + text.size();

    // 可选第四参数指定进制（整数默认 10）
    auto res = std::from_chars(first, last, value);
    // 必须同时检查 ec 和 ptr！只查 ec 会放过 "12x" 这类尾缀垃圾
    bool strict_ok = (res.ec == std::errc{}) && (res.ptr == last);
    // strict_ok 为 true，value 为 1234
}
```

返回 `std::from_chars_result{ptr, ec}`：成功时 `ec == std::errc{}`，无有效数字为 `std::errc::invalid_argument`，溢出为 `std::errc::result_out_of_range`。易错点：
- **不会跳过前导空白，也不接受前导 `'+'` 号**。
- **必须同时检查 `ec == std::errc{}` 和 `ptr == last`**，否则 `"12x"` 会被当作成功解析出 `12`。

#### `std::to_chars` 将数值写入字符缓冲区

作用：把整数或浮点数直接格式化写入调用者提供的缓冲区间 `[first, last)`（`C++17`）。

```cpp
#include <charconv>
#include <cstddef>
#include <string_view>
#include <system_error>

int main() {
    char buf[32]{};
    // 向 buf 写入十进制整数 42（不追加 '\0'）
    auto res = std::to_chars(buf, buf + sizeof(buf), 42);
    if (res.ec == std::errc{}) {
        std::string_view out(buf, static_cast<std::size_t>(res.ptr - buf));
        // out 为 "42"
    }
}
```

返回 `std::to_chars_result{ptr, ec}`：`ptr` 指向写入结束的尾后位置，空间不足时 `ec == std::errc::value_too_large`。易错点：**结果不会自动补 `'\0'`**，若要传给 C 函数，必须预留 1 字节并手动写入 `*res.ptr = '\0'`。

---

## 3. 核心容器全套高频成员函数与避坑

### 3.1 容器选型与复杂度总览

| 容器 | 底层结构 | 随机访问 `[]` | 头增删 | 尾增删 | 中间增删（已知迭代器） | 查找 | 迭代器失效风险 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `vector` | 单块连续数组 | $O(1)$ | $O(n)$ | 均摊 $O(1)$ | $O(n)$ | $O(n)$ | 扩容全失效；插删使操作点及之后失效 |
| `array<T,N>` | 栈上定长数组 | $O(1)$ | 不支持 | 不支持 | 不支持 | $O(n)$ | 永不失效 |
| `deque` | 分段连续块数组 | $O(1)$ | 均摊 $O(1)$ | 均摊 $O(1)$ | $O(n)$ | $O(n)$ | 首尾插使迭代器失效（引用通常仍有效）；中间全失效 |
| `list` | 双向链表 | 不支持 | $O(1)$ | $O(1)$ | $O(1)$ | $O(n)$ | 仅被删节点失效 |
| `map` `set` | 红黑树（有序） | 不支持 | 不支持 | 不支持 | $O(\log n)$ | $O(\log n)$ | 仅被删节点失效 |
| `unordered_map` `unordered_set` | 哈希桶（无序） | 不支持 | 不支持 | 不支持 | 均摊 $O(1)$ | 均摊 $O(1)$ | `rehash` 使迭代器全失效（引用 指针仍有效） |

### 3.2 `<vector>`：首选动态数组

下面的片段采用 C++17，分别从 `#include <vector>` 和 `std::vector<int> v{10, 20};` 开始。每段独立执行。

#### `push_back` 尾部添加已有值

```cpp
v.push_back(30);  // v 是 {10, 20, 30}
```

参数是要追加的值，返回类型为 `void`。扩容时原来的元素引用、指针和迭代器失效。

#### `emplace_back` 在尾部构造元素

```cpp
v.emplace_back(30);  // v 是 {10, 20, 30}
```

参数传给元素的构造函数。C++17 起返回新元素的引用，C++11 和 C++14 返回 `void`。扩容同样会使已有引用失效。

#### `pop_back` 删除末尾

```cpp
v.pop_back();  // v 是 {10}
```

没有参数，返回 `void`。先保证容器非空，空容器调用会产生未定义行为。

#### `size` 查询元素数量

```cpp
auto count = v.size();  // count 是 2
```

返回无符号的容器大小类型。空容器上 `v.size() - 1` 会发生无符号下溢。

#### `empty` 判断是否为空

```cpp
bool no_elements = v.empty();  // false
```

返回 `bool`，没有参数。它用于判断是否有元素。

#### `capacity` 查看当前容量

```cpp
auto slots = v.capacity();  // 至少是 2
```

返回当前无需重新分配就能容纳的元素数量。容量的具体值由实现决定。

#### `reserve` 预留空间

```cpp
v.reserve(10);  // size 仍为 2，capacity 至少为 10
```

参数是期望的最低容量，返回 `void`。它不创建元素，不能用 `v[2]` 访问预留空间。发生重新分配时原引用和迭代器失效。

#### `resize` 调整元素数量

```cpp
v.resize(4, 7);  // v 是 {10, 20, 7, 7}
```

第一个参数是新数量，第二个参数是新增元素的值。省略第二个参数时，新 `int` 元素初始化为 0。缩小时删除尾部元素。

#### `shrink_to_fit` 请求收缩容量

```cpp
v.shrink_to_fit();  // 内容仍是 {10, 20}
```

返回 `void`。实现可以忽略该请求，若重新分配则已有引用和迭代器失效。

#### `clear` 清空所有元素

```cpp
v.clear();  // v.empty() 为 true
```

返回 `void`，删除所有元素，容量保持不变。

#### `operator[]` 按下标访问

```cpp
v[0] = 15;  // v 是 {15, 20}
```

下标从 0 开始，返回元素引用。访问越界下标会产生未定义行为。

#### `at` 检查下标后访问

```cpp
int first = v.at(0);  // first 是 10
```

返回元素引用。下标不小于 `size()` 时抛出 `std::out_of_range`。

#### `front` 取首元素

```cpp
int first = v.front();  // 10
```

返回首元素引用，调用前须确保容器非空。

#### `back` 取末元素

```cpp
int last = v.back();  // 20
```

返回末元素引用，调用前须确保容器非空。

#### `data` 取得连续存储的首地址

```cpp
int* ptr = v.data();  // ptr[0] 是 10
```

返回指向元素存储的指针。空容器的结果不可解引用，扩容可能使指针失效。

#### `insert` 在指定位置插入

```cpp
auto inserted = v.insert(v.begin() + 1, 15);  // v 是 {10, 15, 20}
```

第一个参数是插入位置，第二个是值，返回指向新元素的迭代器。插入可能使原有迭代器失效。

#### `erase` 删除指定位置或区间

```cpp
auto next = v.erase(v.begin());  // v 是 {20}，next 指向 20
```

返回被删元素之后的迭代器，删到末尾则返回新的 `end()`。也可写 `v.erase(first, last)` 删除左闭右开区间。循环删除时使用返回值继续遍历。

**三大必背写法：**
```cpp
// 1. () vs {} 构造大坑
std::vector<int> a(5, 10);  // 5 个 10：{10, 10, 10, 10, 10}
std::vector<int> b{5, 10};  // 2 个元素：{5, 10}（优先匹配 initializer_list！）

// 2. 按值/按谓词删除（C++17 erase-remove 惯用法 vs C++20 erase_if）
v.erase(std::remove_if(v.begin(), v.end(), [](int x) { return x < 0; }), v.end()); // C++17
std::erase_if(v, [](int x) { return x < 0; });                                     // C++20

// 3. 扩容与迭代器/引用失效
auto& ref = v[0];
v.push_back(99); // 若触发扩容，v 搬家到新内存，ref 与旧 begin()/end() 全部悬垂！
```

> [!warning] `std::vector<bool>` 特化陷阱
> 标准库将 `vector<bool>` 按位压缩存储，**`v[0]` 返回的是代理对象而非 `bool&`**，取地址 `&v[0]` 编不过。需普通布尔数组用 `std::vector<uint8_t>` 或 `std::vector<char>`。

### 3.3 `<array>` `<deque>` `<list>`：其他序列容器

#### 3.3.1 `<array>`：栈上编译期定长数组

需要 `#include <array>`（`C++11` 起）。与 C 原生数组相比，**不会退化成裸指针**，支持整体赋值、按值传参以及 `==` `<` 比较。

##### `size` `empty` 查询定长大小

作用：返回编译期固定的元素个数与是否为空（`C++11`）。

```cpp
#include <array>

int main() {
    std::array<int, 3> a{10, 20, 30};
    constexpr std::size_t n = a.size(); // 3，编译期常量
    bool is_empty = a.empty();          // false（仅 N == 0 时为 true）
}
```

返回 `std::size_t` 与 `bool`。易错点：未显式提供初值列表的局部 `std::array<int, 3> a;` 元素值未初始化；写 `std::array<int, 3> a{};` 才会全部清零。

##### `fill` 批量填充统一值

作用：把数组内所有元素赋为同一个值（`C++11`）。

```cpp
#include <array>

int main() {
    std::array<int, 4> a{};
    a.fill(7); // a 为 {7, 7, 7, 7}
}
```

返回 `void`。与 `memset` 不同，它按元素赋值，对 `int` `double` 与自定义类型都完全安全。

##### `at` 与 `operator[]` 随机下标访问

作用：按 0 起始下标读写元素（`C++11`）。

```cpp
#include <array>

int main() {
    std::array<int, 3> a{10, 20, 30};
    a[1] = 25;           // 无越界检查，速度最快
    int x = a.at(2);     // 30，越界时抛出 std::out_of_range
}
```

易错点：`a[3]` 越界属于未定义行为；调试或面对外部索引时优先用 `at()`。

##### `front` `back` `data` 首尾元素与连续内存指针

作用：访问首尾元素引用，或取得底层连续数组首地址（`C++11`）。

```cpp
#include <array>

int main() {
    std::array<int, 3> a{10, 20, 30};
    int first = a.front(); // 10
    int last = a.back();   // 30
    int* p = a.data();     // p[0] 为 10，可用于对接 C API
}
```

易错点：`N == 0` 时调用 `front()` 或 `back()` 是未定义行为；由于永不扩容，`array` 的指针与迭代器只要对象存活就永不失效。

##### `std::to_array` 从原生数组推导定长容器

作用：把 C 数组自动转换成 `std::array`，省去手写长度 `N`（`C++20`）。

```cpp
#include <array>

int main() {
    auto arr = std::to_array({1, 2, 3, 4}); // 推导为 std::array<int, 4>
    auto msg = std::to_array("hi");         // std::array<char, 3>（含末尾 '\0'）
}
```

易错点：对字符串字面量使用 `std::to_array("hi")` 会包含末尾 `'\0'`，因此长度是 `3` 而非 `2`。

#### 3.3.2 `<deque>`：双端队列

需要 `#include <deque>`。底层由**多段定长连续内存块**拼接而成，因此头尾增删均摊 $O(1)$ 且支持 `[]` 随机访问，但**没有 `data()` 与 `capacity()`**。

##### `push_back` `push_front` 首尾追加元素

作用：在队尾或队首插入已有元素（`C++98` 起）。

```cpp
#include <deque>

int main() {
    std::deque<int> dq{20};
    dq.push_front(10); // {10, 20}
    dq.push_back(30);  // {10, 20, 30}
}
```

返回 `void`。易错点：首尾插入会使所有**迭代器**失效，但指向已有元素的引用和指针通常仍有效。

##### `pop_back` `pop_front` 首尾弹出元素

作用：删除队尾或队首元素（`C++98` 起）。

```cpp
#include <deque>

int main() {
    std::deque<int> dq{10, 20, 30};
    dq.pop_front(); // {20, 30}
    dq.pop_back();  // {20}
}
```

返回 `void`（不返回被删元素！）。易错点：对空 `deque` 调用是未定义行为，先用 `empty()` 判断，需要取值先读 `front()` 或 `back()`。

##### `emplace_back` 尾部原地构造元素

作用：直接把参数转发给元素构造函数在尾部构造（`C++11` 起，另有 `emplace_front`）。

```cpp
#include <deque>
#include <string>

int main() {
    std::deque<std::string> dq;
    auto& ref = dq.emplace_back(3, 'a'); // C++17 起返回新元素引用，值为 "aaa"
}
```

C++17 起返回新元素引用，C++11 C++14 返回 `void`。

##### `operator[]` `at` 与 `clear` 下标访问与清空

作用：按 0 起始下标随机访问元素或清空整个队列（`C++98` 起）。

```cpp
#include <deque>

int main() {
    std::deque<int> dq{10, 20, 30};
    int a = dq[1];    // 20，无越界检查
    int b = dq.at(2); // 30，越界抛 std::out_of_range
    dq.clear();       // 清空所有元素，dq.empty() 为 true
}
```

易错点：`deque` 内存不是整块连续的，所以**不要**写 `&dq[0] + 1` 去遍历元素，也不要指望它有 `data()`。

#### 3.3.3 `<list>`：双向链表

需要 `#include <list>`。节点分散在堆上，任意已知迭代器位置插删都是 $O(1)$，但**不支持 `[]` 随机访问**，因此**不能传给 `std::sort`**。

##### `push_back` `push_front` 首尾添加节点

作用：在链表尾部或头部插入新节点（`C++98` 起）。

```cpp
#include <list>

int main() {
    std::list<int> lst{20};
    lst.push_front(10); // {10, 20}
    lst.push_back(30);  // {10, 20, 30}
}
```

插入节点**不会使任何已有元素引用或迭代器失效**。

##### `insert` `erase` 指定位置插入与删除

作用：在给定迭代器前插入新节点，或删除指定节点（`C++98` 起）。

```cpp
#include <list>

int main() {
    std::list<int> lst{10, 30};
    auto it = lst.insert(std::next(lst.begin()), 20); // {10, 20, 30}，it 指向 20
    it = lst.erase(it);                               // {10, 30}，it 指向 30
}
```

`erase` 返回被删节点之后的迭代器，仅被删节点本身的迭代器失效。易错点：循环删除时必须接住返回值 `it = lst.erase(it);`。

##### `splice` $O(1)$ 零拷贝转移节点

作用：把另一条链表中的节点直接“摘接”到当前链表指定位置（`C++98` 起）。

```cpp
#include <list>

int main() {
    std::list<int> a{1, 4};
    std::list<int> b{2, 3};
    // 把 b 的全部节点挪到 a 的 4 前面（只改指针，不拷贝移动元素）
    a.splice(std::next(a.begin()), b);
    // a 为 {1, 2, 3, 4}，b 变为空
}
```

也可传单个迭代器 `a.splice(pos, b, it)` 实现 LRU 缓存 $O(1)$ 把命中节点挪到队头。易错点：两链表分配器需相等，且切勿把节点 splice 到自身区间内部。

##### `remove` `remove_if` 按值或谓词删除节点

作用：原地删除所有匹配值的节点，释放内存（`C++98` 起；C++20 返回删除个数 `size_type`，此前返回 `void`）。

```cpp
#include <list>

int main() {
    std::list<int> lst{1, 2, 3, 4, 2};
    lst.remove(2);                                  // {1, 3, 4}
    lst.remove_if([](int x) { return x % 2 == 0; }); // {1, 3}
}
```

易错点：与 `std::remove` 不同，**成员函数 `lst.remove` 会真正删除节点**，无需再配合 `erase`。

##### `sort` 成员排序

作用：对双向链表执行稳定归并排序（`C++98` 起）。

```cpp
#include <functional>
#include <list>

int main() {
    std::list<int> lst{3, 1, 2};
    lst.sort();                  // 升序 {1, 2, 3}
    lst.sort(std::greater<int>{}); // 降序 {3, 2, 1}
}
```

易错点：**`std::sort(lst.begin(), lst.end())` 会直接编译报错**，因为 `std::sort` 要求随机访问迭代器；链表必须用成员 `lst.sort()`。

##### `unique` 去重相邻重复节点

作用：删除**连续相等**的多余节点，只保留每段第一个（`C++98` 起；C++20 返回删除个数）。

```cpp
#include <list>

int main() {
    std::list<int> lst{3, 1, 2, 1, 2};
    lst.sort();   // 先排序 {1, 1, 2, 2, 3}
    lst.unique(); // 再去重 {1, 2, 3}
}
```

易错点：不先 `sort()` 的话，非相邻的重复元素不会被去除。

##### `merge` 合并两条有序链表

作用：把另一条**已按同样顺序排好序**的链表归并进当前链表（`C++98` 起）。

```cpp
#include <list>

int main() {
    std::list<int> a{1, 4};
    std::list<int> b{2, 3, 5};
    a.merge(b); // a 为 {1, 2, 3, 4, 5}，b 变为空（节点直接转移）
}
```

易错点：合并前 `a` 与 `b` 都必须已按同一比较器有序，否则行为未定义；只改指针不拷贝元素。

### 3.4 `<map>` 与 `<unordered_map>`：键值对字典

每段独立运行，先包含 `<map>` 和 `<string>`，建立 `std::map<std::string, int> m{{"apple", 2}};`。除特别说明外，也可换成 `<unordered_map>` 中的 `std::unordered_map`。

#### `operator[]` 查找或创建键

```cpp
m["pear"] = 3;  // 新增 pear，值为 3
```

返回值的引用。键缺失时先插入默认构造的值，所以读取缺失键也会改变容器。

#### `at` 按键访问已有值

```cpp
int n = m.at("apple");  // 2
```

返回值的引用。键不存在时抛出 `std::out_of_range`，也可用于 `const` 容器。

#### `find` 查找元素

```cpp
auto it = m.find("apple");
if (it != m.end()) {
    int n = it->second;  // 2
}
```

返回指向键值对的迭代器，找不到返回 `end()`。访问前必须先检查。

#### `count` 统计键

```cpp
auto count = m.count("pear");  // 0
```

对这两种唯一键容器返回 0 或 1，C++17 可用它判断键是否存在。

#### `contains` 判断键是否存在

```cpp
bool found = m.contains("apple");  // true，C++20
```

返回 `bool`。编译时选择 C++20。

#### `insert` 尝试插入

```cpp
auto [it, inserted] = m.insert({"apple", 5});
// inserted 为 false，it->second 仍是 2
```

键已存在时保留原值。返回的 `pair` 包含元素迭代器和插入是否成功。

#### `emplace` 构造并尝试插入

```cpp
auto [it, inserted] = m.emplace("pear", 3);
// inserted 为 true，it->second 是 3
```

用参数构造键值对。即使键已存在，实现也可能先构造元素。

#### `try_emplace` 在键缺失时构造值

```cpp
auto [it, inserted] = m.try_emplace("apple", 5);
// inserted 为 false，已有值仍是 2
```

C++17 起可用。键已存在时不会在容器中构造新值，但调用时的实参表达式仍会求值。

#### `insert_or_assign` 插入或更新

```cpp
auto [it, inserted] = m.insert_or_assign("apple", 5);
// inserted 为 false，it->second 是 5
```

C++17 起可用。新插入时布尔值为 `true`，覆盖已有值时为 `false`。

#### `erase` 删除键或迭代器

```cpp
auto removed = m.erase("apple");  // removed 是 1，m 为空
```

按键删除返回删除数量。按迭代器删除时返回下一个迭代器，遍历中删除可写 `it = m.erase(it)`。

#### `lower_bound` 查找不小于指定键的位置

```cpp
auto it = m.lower_bound("apple");  // 指向 apple
```

有序 `map` 返回第一个不小于该键的元素，找不到时返回 `end()`。无序容器没有这个成员。

#### `upper_bound` 查找大于指定键的位置

```cpp
auto it = m.upper_bound("apple");  // m.end()
```

有序 `map` 返回第一个大于该键的元素。解引用前先检查 `end()`。

#### `bucket_count` 查看哈希桶数量

```cpp
std::unordered_map<std::string, int> h{{"apple", 2}};
auto buckets = h.bucket_count();
```

需要 `<unordered_map>`。结果是当前桶数量，具体数量由实现决定。

#### `load_factor` 查看平均每桶元素数

```cpp
std::unordered_map<std::string, int> h{{"apple", 2}};
float load = h.load_factor();
```

返回元素数量除以桶数量的浮点值，供观察哈希表装载情况。

#### `reserve` 为预计元素数量准备哈希桶

```cpp
std::unordered_map<std::string, int> h;
h.reserve(100);
```

参数是预计元素数量，容器可能重哈希，原有迭代器可能失效。

#### `rehash` 调整哈希桶数量

```cpp
std::unordered_map<std::string, int> h;
h.rehash(20);  // 桶数至少为 20
```

参数是最低桶数。实际桶数还须满足当前元素数量与最大负载因子的约束。

#### `extract` 取出节点

```cpp
auto node = m.extract("apple");
if (!node.empty()) {
    node.key() = "pear";
    m.insert(std::move(node));
}
// m 现在包含 pear，值为 2
```

C++17 起可用，`std::move` 需要 `<utility>`。取出后可修改节点的键，再插回容器。插入已有键时应检查返回值并处理未插入的节点。

#### `merge` 合并节点

```cpp
std::map<std::string, int> other{{"pear", 3}};
m.merge(other);  // pear 移入 m
```

C++17 起可用。键冲突的节点留在来源容器中。两个容器的分配器等条件需满足接口要求。

### 3.5 `<set>` `<unordered_set>` `<stack>` `<queue>` `<priority_queue>`

#### 3.5.1 `<set>`：有序唯一集合（红黑树）

需要 `#include <set>`。元素本身就是键，默认升序排列，增删查均为 $O(\log n)$；同头文件的 `std::multiset` 允许重复元素。

##### `insert` `emplace` 插入元素

作用：插入新键，若已存在则保持原状（`insert` `C++98`，`emplace` `C++11`）。

```cpp
#include <set>

int main() {
    std::set<int> s{10, 30};
    auto [it, inserted] = s.insert(20); // C++17 结构化绑定；inserted 为 true
    auto [it2, inserted2] = s.emplace(10); // inserted2 为 false（10 已存在）
}
```

返回 `std::pair<iterator, bool>`。易错点：**`*it` 是 `const T&`，不能原地修改**（否则破坏红黑树顺序），需要改值必须先 `erase` 再 `insert`（或 C++17 `extract`）。

##### `find` `count` `contains` 查找与判存在

作用：按值查找元素是否存在（`find` `count` `C++98`，`contains` `C++20`）。

```cpp
#include <set>

int main() {
    std::set<int> s{10, 20, 30};
    auto it = s.find(20);       // 找到则指向 20，否则等于 s.end()
    auto cnt = s.count(20);     // set 中只返回 0 或 1
    bool has = s.contains(20);  // true（C++20）
}
```

易错点：对 `std::multiset`，`count(k)` 返回重复元素个数，`find(k)` 返回首个匹配迭代器。

##### `erase` `lower_bound` `upper_bound` 删除与有序二分

作用：按值或迭代器删除元素，或定位首个 `>= k` 与 `> k` 的元素（`C++98` 起）。

```cpp
#include <set>

int main() {
    std::set<int> s{10, 20, 30};
    auto lb = s.lower_bound(20); // 指向 20（第一个 >= 20）
    auto ub = s.upper_bound(20); // 指向 30（第一个 > 20）
    s.erase(20);                 // 按键删除，返回删掉的数量（0 或 1），此时 lb 已失效
    if (ub != s.end()) {
        s.erase(ub);             // 删掉 30（set 节点容器只有被删节点本身迭代器失效）
    }
}
```

易错点：对 **`std::multiset`** 调用 `erase(key)` 会删掉**所有**同键元素；只想删一个时应写 `if (auto it = ms.find(key); it != ms.end()) ms.erase(it);`。另外，对 `set` 做二分**务必用成员 `s.lower_bound(x)`**（$O(\log n)$），不要用自由函数 `std::lower_bound`（在非随机访问迭代器上会退化为 $O(n)$）。

#### 3.5.2 `<unordered_set>`：无序哈希唯一集合

需要 `#include <unordered_set>`（`C++11` 起）。增删查均摊 $O(1)$，最坏退化 $O(n)$；元素同样不可原地修改。

##### `insert` `find` `contains` `erase` 核心操作

作用：哈希表式插入、查找、判存在与删除（`contains` 为 `C++20`）。

```cpp
#include <string>
#include <unordered_set>

int main() {
    std::unordered_set<std::string> seen;
    auto [it, ok] = seen.insert("alice"); // ok 为 true
    bool found = seen.contains("alice");  // true（C++20）；C++17 用 seen.count("alice") > 0
    seen.erase("alice");                  // 返回删除个数 1
}
```

易错点：没有 `lower_bound` `upper_bound`；遍历顺序不确定；若触发 `rehash` 会使所有迭代器失效（元素指针 引用仍有效）。自定义类型作键需同时提供 `operator==` 与 `std::hash` 特化或自定义哈希函数对象。

##### `reserve` `bucket_count` `load_factor` 桶管理

作用：预留预计元素数量以减少中途重哈希开销（`C++11` 起）。

```cpp
#include <unordered_set>

int main() {
    std::unordered_set<int> s;
    s.reserve(1024);                   // 按 1024 个元素预先分配足够哈希桶
    std::size_t bc = s.bucket_count(); // 当前桶数量
    float lf = s.load_factor();        // 元素数 / 桶数
}
```

易错点：`reserve(n)` 按预计**元素数**传参，而 `rehash(b)` 按最低**桶数**传参，两者概念不同。

#### 3.5.3 `<stack>`：后进先出栈适配器

需要 `#include <stack>`。默认封装 `std::deque<T>`，屏蔽了中间访问与遍历，只暴露栈顶。

##### `push` `emplace` `pop` `top` `empty` `size`

作用：完成入栈、出栈与查看栈顶（`emplace` 为 `C++11`，其余 `C++98`）。

```cpp
#include <stack>

int main() {
    std::stack<int> st;
    st.push(10);      // 栈顶为 10
    st.emplace(20);   // 栈顶为 20
    int v = st.top(); // 20（返回引用，可改值）
    st.pop();         // 弹出 20，返回 void
    bool e = st.empty(); // false
    std::size_t n = st.size(); // 1
}
```

易错点：**`pop()` 返回 `void` 而不是弹出的元素**；对空栈调用 `top()` 或 `pop()` 都是未定义行为。

#### 3.5.4 `<queue>`：先进先出队列适配器

需要 `#include <queue>`。默认封装 `std::deque<T>`，常用于 BFS 与任务排队。

##### `push` `emplace` `pop` `front` `back` `empty` `size`

作用：队尾入队、队首出队、读写队首与队尾（`emplace` 为 `C++11`，其余 `C++98`）。

```cpp
#include <queue>

int main() {
    std::queue<int> q;
    q.push(1);         // 队: [1]
    q.emplace(2);      // 队: [1, 2]
    int head = q.front(); // 1
    int tail = q.back();  // 2
    q.pop();              // 弹出 1，返回 void；队: [2]
}
```

易错点：`pop()` 同样返回 `void`；空队列调用 `front()` `back()` `pop()` 均为未定义行为；标准库 `std::queue` **不是线程安全的**。

#### 3.5.5 `<priority_queue>`：二叉堆优先队列

需要 `#include <queue>`（与 `std::queue` 同头文件）。默认底层容器 `std::vector<T>`，默认比较器 `std::less<T>`，即**默认大顶堆**（`top()` 是最大元素）。

##### `push` `emplace` `pop` `top` 基本堆操作

作用：按优先级插入元素与弹出最高优先级元素（`emplace` 为 `C++11`，其余 `C++98`）。

```cpp
#include <queue>

int main() {
    std::priority_queue<int> max_pq; // 默认大顶堆
    max_pq.push(10);
    max_pq.push(30);
    max_pq.emplace(20);
    int top_val = max_pq.top(); // 30（返回 const T&，不能原地修改）
    max_pq.pop();               // 弹出 30，返回 void；新堆顶为 20
}
```

`push` 与 `pop` 均为 $O(\log n)$，`top()` 为 $O(1)$。易错点：`top()` 返回 **`const T&`**，不能修改元素值（否则破坏堆序）。

##### 大顶堆与小顶堆自定义比较器写法

作用：构建小顶堆或按结构体字段排序的优先队列（`C++11`）。

记忆口诀：`Compare(a, b)` 回答的是“**`a` 是否应该排在 `b` 下面（优先级更低、先沉底）**”。因此 `std::greater<int>`（当 `a > b` 返回 `true`，即大数沉底）产生的是**小顶堆**！

```cpp
#include <functional>
#include <queue>
#include <vector>

struct Task {
    int id;
    int cost;
};

// 写法 3 配套：函数对象（仿函数）写法，适合作为类成员类型声明
struct TaskMinCmp {
    bool operator()(const Task& a, const Task& b) const {
        return a.cost > b.cost; // cost 大的沉底，所以 cost 小的在堆顶
    }
};

int main() {
    // 写法 1：内置类型小顶堆
    std::priority_queue<int, std::vector<int>, std::greater<int>> min_pq;
    min_pq.push(30);
    min_pq.push(10);
    int smallest = min_pq.top(); // 10

    // 写法 2：Lambda 比较器（注意必须同时写 decltype(cmp) 并把 cmp 传入构造函数）
    auto cmp = [](const Task& a, const Task& b) { return a.cost > b.cost; };
    std::priority_queue<Task, std::vector<Task>, decltype(cmp)> pq_lambda(cmp);
    pq_lambda.push({1, 50});
    pq_lambda.push({2, 10}); // top() 是 id=2, cost=10

    // 写法 3：仿函数比较器（无需在构造时传对象，最稳妥）
    std::priority_queue<Task, std::vector<Task>, TaskMinCmp> pq_functor;
    pq_functor.push({1, 50});
    pq_functor.push({2, 10});
}
```

易错点：比较器必须满足严格弱序（相等时必须返回 `false`），**严禁写 `>=` 或 `<=`**；用 lambda 时忘记把 `cmp` 传给构造函数在 C++17 下会直接编译报错。

---

## 4. 迭代器与常用算法

### 4.1 `<iterator>`：迭代器辅助

以下例子各自放入 `main`，使用 C++17。

#### `std::begin` 获取起点

```cpp
int values[]{10, 20, 30};
auto it = std::begin(values);  // *it 为 10
```

`std::begin` 支持原生数组和提供 `begin()` 的容器。空范围不能解引用起点。

#### `std::end` 获取尾后位置

```cpp
int values[]{10, 20, 30};
auto last = std::end(values);  // 指向尾后位置
```

尾后位置作为范围终点，不能解引用。`std::cbegin` 和 `std::cend` 可获取只读迭代器。

#### `std::rbegin` 反向遍历

```cpp
int values[]{10, 20, 30};
auto it = std::rbegin(values);  // *it 为 30
```

`std::rend(values)` 是反向遍历的尾后位置。

#### `std::advance` 原地移动迭代器

```cpp
std::list<int> values{10, 20, 30};
auto it = values.begin();
std::advance(it, 2);  // *it 为 30
```

需要 `<list>`。`advance` 修改传入的迭代器，返回 `void`。负步数需要支持反向移动的迭代器，移动范围须有效。

#### `std::next` 获取后面的迭代器

```cpp
std::vector<int> values{10, 20, 30};
auto it = values.begin();
auto later = std::next(it, 2);  // *later 为 30，*it 仍为 10
```

需要 `<vector>`。返回移动后的副本，不改变原迭代器。默认移动一步。

#### `std::prev` 获取前面的迭代器

```cpp
std::vector<int> values{10, 20, 30};
auto last = std::prev(values.end());  // *last 为 30
```

需要可向后移动的迭代器，移动后必须处于有效范围。空容器的 `end()` 不能这样退一步。

#### `std::distance` 计算距离

```cpp
std::vector<int> values{10, 20, 30};
auto count = std::distance(values.begin(), values.end());  // 3
```

返回迭代器的有符号差值类型。对非随机访问迭代器，终点需要能从起点前进到达，计算可能逐步遍历。

#### `std::back_inserter` 追加输出

```cpp
std::vector<int> source{1, 2};
std::vector<int> target;
std::copy(source.begin(), source.end(), std::back_inserter(target));
// target 为 {1, 2}
```

需要 `<algorithm>` 和 `<vector>`。插入迭代器将写入转换成容器的 `push_back` 调用。

#### `std::front_inserter` 向前端输出

```cpp
std::deque<int> target;
std::fill_n(std::front_inserter(target), 2, 7);  // {7, 7}
```

需要 `<algorithm>` 和 `<deque>`。目标容器必须支持 `push_front`。

#### `std::inserter` 在指定位置插入

```cpp
std::set<int> target;
std::fill_n(std::inserter(target, target.end()), 2, 7);  // 仅一个 7
```

需要 `<algorithm>` 和 `<set>`。插入迭代器使用容器的 `insert`，集合中的相同键不会重复插入。

### 4.2 `<algorithm>`：核心算法（左闭右开 `[first, last)`）

以下示例需 `#include <algorithm>`，容器部分另需 `#include <vector>`。STL 算法统一操作左闭右开区间 `[first, last)`，**不直接改变容器自身大小**（需要真删元素时必须配合容器 `erase` 或 C++20 `std::erase_if`）。

#### 排序：`std::sort` 原地排序

作用：对支持随机访问迭代器的区间执行 $O(n \log n)$ 原地排序（`C++98` 起，默认升序，不稳定）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{3, 1, 4, 1, 5};
    std::sort(v.begin(), v.end());                           // 升序 {1, 1, 3, 4, 5}
    std::sort(v.begin(), v.end(), [](int a, int b) {
        return a > b;                                        // 降序 {5, 4, 3, 1, 1}
    });
}
```

底层通常为 Introsort（快排 堆排 插入排序混合）。易错点：只适用于 `vector` `deque` `array` 原生数组，**不能用于 `std::list`**（链表用 `lst.sort()`）；比较器必须严格弱序。

#### 排序：`std::stable_sort` 稳定排序

作用：排序同时**保留相等元素的原始相对顺序**（`C++98` 起，通常基于归并排序，需额外内存）。

```cpp
#include <algorithm>
#include <string>
#include <vector>

struct Item { int key; std::string name; };

int main() {
    std::vector<Item> v{{2, "a"}, {1, "b"}, {2, "c"}};
    std::stable_sort(v.begin(), v.end(), [](const Item& x, const Item& y) {
        return x.key < y.key; // {1,"b"}, {2,"a"}, {2,"c"}（"a" 仍在 "c" 前）
    });
}
```

适用于多关键字分级排序（先按次关键字排，再稳定按主关键字排）。

#### 排序：`std::partial_sort` 取前 K 个有序元素

作用：只让 `[first, middle)` 有序且存放全区间最小（或最大）的 `middle - first` 个元素（`C++98` 起，复杂度 $O(n \log k)$）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{5, 2, 9, 1, 7, 3};
    // 只排前 3 小：{1, 2, 3, ...}，后面 3 个顺序未定义
    std::partial_sort(v.begin(), v.begin() + 3, v.end());
}
```

易错点：只关心 Top K 而不关心其余元素顺序时，比全局 `sort` 更快。

#### 排序：`std::nth_element` 平均 $O(n)$ 找第 K 小

作用：将原本排完序后位于 `nth` 的元素放到 `nth` 位置，左侧均 `<= *nth`，右侧均 `>= *nth`（`C++98` 起）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{9, 1, 7, 3, 5};
    auto mid = v.begin() + v.size() / 2;
    std::nth_element(v.begin(), mid, v.end());
    int median = *mid; // 5（两侧内部不保证有序）
}
```

常用于快速求中位数或无序 Top K 划分。

#### 查找：`std::find` 与 `std::find_if`

作用：顺序查找首个等于目标值或满足谓词的元素迭代器（`C++98` 起，$O(n)$）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{10, 20, 30, 40};
    auto it1 = std::find(v.begin(), v.end(), 20);                         // 指向 20
    auto it2 = std::find_if(v.begin(), v.end(), [](int x) { return x > 25; }); // 指向 30
    bool miss = (std::find(v.begin(), v.end(), 99) == v.end());           // true
}
```

找不到时返回 `last`（即 `v.end()`），解引用前务必判 `!= v.end()`。

#### 计数：`std::count` 与 `std::count_if`

作用：统计区间内等于目标值或满足谓词的元素个数（`C++98` 起，$O(n)$）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{1, 2, 2, 3, 4};
    auto c1 = std::count(v.begin(), v.end(), 2);                            // 2
    auto c2 = std::count_if(v.begin(), v.end(), [](int x) { return x >= 3; }); // 2
}
```

返回有符号差值类型 `difference_type`（通常为 `ptrdiff_t`）。

#### 谓词判定：`std::all_of` `std::any_of` `std::none_of`

作用：判断区间内是否全部、至少一个或没有任何元素满足谓词（`C++11` 起，短路求值）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{2, 4, 6};
    bool all_even = std::all_of(v.begin(), v.end(), [](int x) { return x % 2 == 0; });  // true
    bool any_big  = std::any_of(v.begin(), v.end(), [](int x) { return x > 5; });       // true
    bool none_neg = std::none_of(v.begin(), v.end(), [](int x) { return x < 0; });      // true
}
```

易错点：**对空区间**，`all_of` 与 `none_of` 都返回 **`true`**，`any_of` 返回 `false`。

#### 二分：`std::binary_search` 判断有序区间是否存在

作用：在**已排序**区间中二分查找目标值是否存在，返回 `bool`（`C++98` 起）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{1, 2, 2, 4, 7}; // 必须已升序
    bool ok = std::binary_search(v.begin(), v.end(), 4); // true
}
```

易错点：前置条件是区间已按相同比较器有序（或至少关于 `val` 分区）；不满足时结果未定义。

#### 二分：`std::lower_bound` 与 `std::upper_bound`

作用：在有序区间二分查找首个 **`>= val`** 与首个 **`> val`** 的迭代器（`C++98` 起）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{1, 2, 2, 4, 7};
    auto lb = std::lower_bound(v.begin(), v.end(), 2); // 指向下标 1（首个 >= 2 的 2）
    auto ub = std::upper_bound(v.begin(), v.end(), 2); // 指向下标 3（首个 > 2 的 4）
    auto count_of_2 = ub - lb;                         // 2（重复元素个数）
}
```

易错点：在 `std::set` `std::map` 上应调用**成员函数** `s.lower_bound(x)` 以保持 $O(\log n)$，避免自由函数退化为线性步进。

#### 二分：`std::equal_range` 一次拿齐上下界

作用：在有序区间一次返回 `{lower_bound, upper_bound}` 组成的 `std::pair`（`C++98` 起）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{1, 2, 2, 4, 7};
    auto [lb, ub] = std::equal_range(v.begin(), v.end(), 2); // C++17 结构化绑定
    auto cnt = ub - lb;                                      // 2
}
```

#### 重排：`std::reverse` 与 `std::rotate`

作用：原地反转区间，或把 `middle` 位置循环左旋到 `first` 处（`C++98` 起，$O(n)$）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> a{1, 2, 3, 4};
    std::reverse(a.begin(), a.end());                  // {4, 3, 2, 1}

    std::vector<int> b{1, 2, 3, 4, 5};
    std::rotate(b.begin(), b.begin() + 2, b.end());    // {3, 4, 5, 1, 2}（左旋 2 位）
}
```

`std::rotate` 自 C++11 起返回原 `first` 元素的新位置迭代器。

#### 去重：`std::unique`（erase-unique 惯用法）

作用：压缩移除**相邻重复元素**，返回新逻辑尾迭代器，**不真正缩短容器**（`C++98` 起）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{3, 1, 2, 1, 3, 2};
    std::sort(v.begin(), v.end());                      // 1. 全量去重必先排序：{1,1,2,2,3,3}
    auto new_end = std::unique(v.begin(), v.end());     // 2. 前移去重，返回逻辑尾迭代器
    v.erase(new_end, v.end());                          // 3. 真删除尾部冗余：{1, 2, 3}
}
```

易错点：忘记先 `sort` 只会合并相邻重复；忘记调 `v.erase` 容器尾部会留下值未指定的垃圾元素。

#### 删除：`std::remove` `std::remove_if`（erase-remove 与 C++20 `std::erase_if`）

作用：把保留元素前移并返回新逻辑尾迭代器，**不真正改变容器大小**（`C++98` 起）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{1, -2, 3, -4, 5};
    // C++17 及之前：erase-remove 惯用法
    v.erase(std::remove(v.begin(), v.end(), 5), v.end());                     // {1, -2, 3, -4}
    v.erase(std::remove_if(v.begin(), v.end(), [](int x) { return x < 0; }),
            v.end());                                                         // {1, 3}

    // C++20 更推荐：直接真删，一行搞定
    std::erase(v, 1);                                                         // {3}
    std::erase_if(v, [](int x) { return x > 2; });                            // {}
}
```

易错点：对 `std::vector` 单独调用 `std::remove_if(...)` 而忘记套 `v.erase(..., v.end())` 是经典高频 Bug。

#### 拷贝：`std::copy` 与 `std::copy_if`

作用：按顺序拷贝区间元素（或仅拷贝满足谓词的元素）到输出迭代器（`copy` `C++98`，`copy_if` `C++11`）。

```cpp
#include <algorithm>
#include <iterator>
#include <vector>

int main() {
    std::vector<int> src{1, 2, 3, 4};
    std::vector<int> dst;
    std::copy_if(src.begin(), src.end(), std::back_inserter(dst),
                 [](int x) { return x % 2 == 0; }); // dst 为 {2, 4}
    std::vector<int> dup(src.size());
    std::copy(src.begin(), src.end(), dup.begin()); // dup 为 {1, 2, 3, 4}
}
```

易错点：目标区间**必须已有足够空间**，否则传入 `std::back_inserter(dst)` 自动 `push_back`，直接传空 `dst.begin()` 会越界崩溃。

#### 变换与遍历：`std::transform` `std::for_each` `std::fill`

作用：逐元素映射输出、逐元素执行副作用回调，以及批量赋固定值（`C++98` 起）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> a{1, 2, 3};
    std::vector<int> out(a.size());
    // 一元映射：out 变为 {10, 20, 30}（也可把 out.begin() 换成 a.begin() 原地改）
    std::transform(a.begin(), a.end(), out.begin(), [](int x) { return x * 10; });

    int sum = 0;
    std::for_each(out.begin(), out.end(), [&sum](int x) { sum += x; }); // sum 为 60

    std::fill(a.begin(), a.end(), 0); // a 变为 {0, 0, 0}
}
```

易错点：遍历仅读改元素时，范围 `for (auto& x : a)` 通常比 `std::for_each` 更简洁直观。

#### 极值与钳位：`std::min` `std::max` `std::minmax` `std::clamp`

作用：求两值或多值列表的最小 最大值，或把值限制在 `[lo, hi]` 闭区间内（`minmax` `C++11`，`clamp` `C++17`）。

```cpp
#include <algorithm>

int main() {
    int a = std::min(3, 5);            // 3
    int b = std::max({3, 9, 2, 7});    // 9（初始化列表重载，返回拷贝）
    int x = 8, y = 2;
    auto [lo, hi] = std::minmax(x, y); // lo 为 2，hi 为 8（传左值避免临时引用悬垂）
    int clamped = std::clamp(15, 0, 10); // 10（C++17）
}
```

易错点：两参数版本 `std::min(a, b)` 与 `std::minmax(a, b)` 返回 **`const T&` 或引用对 `pair<const T&, const T&>`**，绝不要用 `const int& r = std::min(1, 2);` 或 `auto [lo, hi] = std::minmax(8, 2);` 绑定临时字面量导致悬垂引用；按值接收 `int m = std::min(1, 2);` 或先存进具名变量再调 `minmax` 才安全。`clamp(v, lo, hi)` 要求 `lo <= hi`。

#### 极值位置：`std::min_element` `std::max_element` `std::minmax_element`

作用：返回指向区间内最小 最大元素位置的**迭代器**（`minmax_element` `C++11`，其余 `C++98`）。

```cpp
#include <algorithm>
#include <vector>

int main() {
    std::vector<int> v{4, 1, 9, 2};
    auto it_min = std::min_element(v.begin(), v.end());        // 指向 1
    auto [mi, ma] = std::minmax_element(v.begin(), v.end());   // *mi 为 1，*ma 为 9
    auto min_idx = it_min - v.begin();                         // 1
}
```

易错点：对空区间返回 `v.end()`，解引用前务必先判 `!v.empty()` 或 `it != v.end()`。

#### 交换：`std::swap` 与 `std::iter_swap`

作用：交换两个对象的值，或交换两个迭代器指向的元素（`std::swap` 位于 `<utility>` 自 C++11 起，`<algorithm>` 通常也间接引入；`std::iter_swap` 位于 `<algorithm>`）。

```cpp
#include <algorithm>
#include <utility>
#include <vector>

int main() {
    int x = 1, y = 2;
    std::swap(x, y); // x 为 2，y 为 1

    std::vector<int> v{10, 20, 30};
    std::iter_swap(v.begin(), v.begin() + 2); // v 为 {30, 20, 10}
}
```

> [!danger] 严格弱序铁律（Strict Weak Ordering）
> `sort` `map` `set` `lower_bound` 等比较器**必须满足“相等时返回 `false`”**：永远写 `a < b`，**绝不能写 `a <= b` 或 `a >= b`**，否则触发越界崩溃（UB）。

### 4.3 `<numeric>`：数值汇总与数论

以下片段分别放入 `main` 执行，使用 C++17。

#### `std::accumulate` 按顺序累加

```cpp
std::vector<int> values{10, 20, 30};
long long total = std::accumulate(values.begin(), values.end(), 0LL);  // 60
```

需要 `<numeric>` 和 `<vector>`。前两个参数是半开区间，第三个参数是初值。累加器的类型由初值决定，`0LL` 使这里使用 `long long` 累加。可选的第四个参数是二元操作。

#### `std::iota` 填充递增值

```cpp
std::vector<int> values(3);
std::iota(values.begin(), values.end(), 5);  // {5, 6, 7}
```

将初值写入第一个元素，每次递增后写入下一项。需要 `<numeric>` 和 `<vector>`。

#### `std::gcd` 计算最大公约数

```cpp
int divisor = std::gcd(12, 18);  // 6
int zero = std::gcd(0, 0);      // 0
```

C++17 起可用，返回两个整数的最大公约数。两个实参的绝对值必须能以共同类型表示。

#### `std::lcm` 计算最小公倍数

```cpp
int multiple = std::lcm(12, 18);  // 36
```

C++17 起可用。任一参数为零时结果为零。参数绝对值与结果必须能以共同类型表示。

#### `std::reduce` 归约一组数

```cpp
std::vector<int> values{10, 20, 30};
int total = std::reduce(values.begin(), values.end(), 0);  // 60
```

C++17 起可用。与 `accumulate` 不同，归约时可以改变结合顺序，部分重载接受执行策略并可能并行。使用浮点数或非结合运算时，不同结合顺序可能得到不同结果。

---

## 5. 智能指针、工具、错误处理与类型基础

### 5.1 `<memory>`：所有权与智能指针

需要 `#include <memory>`。现代 C++ 优先用智能指针表达所有权，**默认首选 `std::unique_ptr`**，仅在确实需要多方共同持有同一对象寿命时再升级为 `std::shared_ptr`。

#### `std::make_unique` 安全创建独占指针

作用：在堆上构造对象并返回 `std::unique_ptr<T>`，避免裸 `new` 与异常泄漏（`C++14` 起）。

```cpp
#include <memory>
#include <string>

int main() {
    auto p = std::make_unique<std::string>("hello"); // 单对象
    auto arr = std::make_unique<int[]>(5);           // 动态数组（值初始化为 0）
    arr[0] = 42;
}
```

易错点：C++11 标准没有 `std::make_unique`；需要自定义删除器时无法直接用 `make_unique`，需直接构造 `std::unique_ptr<T, Deleter>`。

#### `std::unique_ptr` 独占所有权与成员操作

作用：独占管理资源，**禁止拷贝、仅可 `std::move` 转移**，析构自动释放（`C++11` 起）。

```cpp
#include <cstdio>
#include <memory>

int main() {
    auto p = std::make_unique<int>(10);
    int* raw = p.get();           // 只借用裸指针，不转移所有权（绝不能 delete raw！）
    *raw = 20;

    p.reset(new int(30));         // 释放旧对象 20，改为接管新对象 30
    auto q = std::make_unique<int>(99);
    p.swap(q);                    // 交换托管对象：*p==99, *q==30

    int* detached = p.release();  // 放弃所有权，p 变为空；调用者负责 delete detached
    delete detached;
}
```

**自定义删除器（RAII 封装 C 句柄利器）：**

```cpp
#include <cstdio>
#include <memory>

int main() {
    auto file_deleter = [](std::FILE* f) { if (f) std::fclose(f); };
    // 只在打开成功时才交给 unique_ptr，析构时自动 fclose
    std::unique_ptr<std::FILE, decltype(file_deleter)> fp(
        std::fopen("demo.txt", "r"), file_deleter);
}
```

易错点：**绝对不要 `delete p.get()`** 或把 `p.get()` 喂给第二个智能指针（导致 double free 崩溃）。

#### `std::make_shared` 一次分配创建共享指针

作用：一次性分配“对象本体 + 引用计数控制块”并构造对象，返回 `std::shared_ptr<T>`（`C++11` 起）。

```cpp
#include <memory>

int main() {
    auto sp = std::make_shared<int>(42); // 比 shared_ptr<int>(new int(42)) 少一次堆分配
}
```

易错点：若有 `weak_ptr` 长期存活，由于对象与控制块在同一块内存里，整块内存要等所有强 弱引用都归零才归还操作系统。

#### `std::shared_ptr` 共享所有权与引用计数

作用：通过控制块原子引用计数让多个持有者共享同一对象，最后一个释放时才析构（`C++11` 起）。

```cpp
#include <memory>

int main() {
    auto a = std::make_shared<int>(100);
    auto b = a;                   // 拷贝构造：强引用计数变为 2
    long c1 = a.use_count();      // 2
    int* raw = a.get();           // 借用裸指针，不增减引用计数
    (void)raw;

    b.reset();                    // b 放弃所有权，计数降为 1，对象仍存活
    long c2 = a.use_count();      // 1
    a.reset();                    // 计数归 0，对象立刻析构释放
}
```

易错点：**引用计数增减本身是线程安全的，但 `*sp` 指向的对象读写不是线程安全的**，多线程修改同一对象仍需加锁；两个 `shared_ptr` 互相指向会导致循环引用内存泄漏，必须把其中一边改成 `std::weak_ptr`。

#### `std::weak_ptr` 弱引用观察者

作用：观察 `shared_ptr` 管理的对象但**不增加强引用计数**，用于打破循环引用与实现缓存（`C++11` 起）。

```cpp
#include <memory>

int main() {
    std::weak_ptr<int> wp;
    {
        auto sp = std::make_shared<int>(7);
        wp = sp;                           // 强计数仍为 1
        bool dead_now = wp.expired();      // false
        long cnt = wp.use_count();         // 1（仅作调试观测）
        (void)dead_now; (void)cnt;

        // 正确使用方式：原子地尝试升级为 shared_ptr，保证使用期间对象不会被释放
        if (auto locked = wp.lock()) {
            int val = *locked;             // 7
            (void)val;
        }
    } // sp 析构，对象释放
    bool dead_after = wp.expired();        // true
    auto empty_sp = wp.lock();             // 返回空 shared_ptr
    (void)dead_after; (void)empty_sp;
}
```

易错点：多线程下**绝不要先判断 `if (!wp.expired())` 再去解引用或 `lock()`**（检查与使用之间可能被另一线程析构，存在 TOCTOU 竞态）；直接写 `if (auto sp = wp.lock())`。

### 5.2 `<utility>` 与 `<tuple>`

#### `std::move` 转为右值引用

作用：无条件把实参转换为右值引用类型，以触发移动构造或移动赋值（`<utility>`，`C++11`）。

```cpp
#include <string>
#include <utility>

int main() {
    std::string a = "hello world";
    std::string b = std::move(a); // 触发移动构造，接管 a 的内部缓冲区
    // 此后 b 为 "hello world"，a 处于“有效但未指定状态”（不要依赖其内容，可重新赋值或销毁）
}
```

易错点：**`std::move` 本身不搬动任何字节，只做编译期类型转换**；对 **`const`** 对象调用 `std::move` 仍会静默退化为拷贝构造！

#### `std::forward` 完美转发

作用：在模板万能引用 `T&&` 中保留实参原本的左值或右值属性（`<utility>`，`C++11`）。

```cpp
#include <utility>

template <typename T>
void sink(T&&) {}

template <typename T>
void relay(T&& arg) {
    sink(std::forward<T>(arg)); // 实参传左值就按左值转，传右值就按右值转
}
```

易错点：具名右值引用变量在函数体内部本身是左值，不包 `std::forward<T>` 就会丧失移动语义。

#### `std::swap` 与 `std::exchange` 交换与替换返回旧值

作用：`swap` 交换两值（`C++11`）；`exchange` 用新值覆盖对象并返回**旧值**（`C++14`，`<utility>`）。

```cpp
#include <utility>

int main() {
    int a = 1, b = 2;
    std::swap(a, b);                    // a==2, b==1

    int* ptr = new int(7);
    int* old = std::exchange(ptr, nullptr); // ptr 变为 nullptr，old 接管原地址（写移动构造神器）
    delete old;
}
```

#### `std::pair` 与 `std::make_pair` 二元组

作用：把两个值（可不同类型）打包成一个轻量结构体，成员为 `.first` 与 `.second`（`<utility>`，`C++98`）。

```cpp
#include <string>
#include <utility>

int main() {
    auto p1 = std::make_pair(1, std::string("ok")); // 自动推导 pair<int, string>
    std::pair p2(2, 3.14);                          // C++17 类模板参数推导（CTAD）
    auto first = p1.first;                          // 1
    auto second = p1.second;                        // "ok"
    (void)p2; (void)first; (void)second;
}
```

`pair` 自带按 `first` 再 `second` 的字典序 `<` `==` 比较。

#### `std::tuple` 与 `std::make_tuple` 异构多元组

作用：打包任意固定数量的异构值，常用于函数返回多项结果（`<tuple>`，`C++11`）。

```cpp
#include <string>
#include <tuple>

int main() {
    auto t = std::make_tuple(42, 3.5, std::string("tag"));
    std::tuple<int, double> t2(1, 2.0);
    (void)t; (void)t2;
}
```

#### `std::get` 按索引或类型读取元组

作用：提取 `tuple` 或 `pair` 中指定位置的引用（`<tuple>`，`C++11`；按类型取为 `C++14`）。

```cpp
#include <string>
#include <tuple>

int main() {
    auto t = std::make_tuple(42, 3.5, std::string("tag"));
    int id = std::get<0>(t);             // 42（下标必须是编译期常量）
    double score = std::get<double>(t);  // 3.5（仅当该类型在 tuple 中唯一时合法）
    (void)id; (void)score;
}
```

易错点：运行期变量 `i` 不能写 `std::get<i>(t)`；元组中有两个 `int` 时，`std::get<int>(t)` 会因二义性编译报错。

#### `std::tie` 解包与多字段字典序比较

作用：把多个左值引用临时打包成 `tuple`，用于解包赋值或手写比较运算符（`<tuple>`，`C++11`）。

```cpp
#include <string>
#include <tuple>

struct Point {
    int x, y;
    bool operator<(const Point& other) const {
        // 一行搞定先比 x 再比 y 的严格弱序比较
        return std::tie(x, y) < std::tie(other.x, other.y);
    }
};

int main() {
    int id = 0;
    std::string name;
    auto rec = std::make_tuple(7, 3.14, std::string("bob"));
    std::tie(id, std::ignore, name) = rec; // 用 std::ignore 丢弃不需要的字段
}
```

#### 结构化绑定（C++17 语法）

作用：直接按名称拆开 `pair` `tuple` 定长数组或纯数据结构体（`C++17` 语法特性）。

```cpp
#include <map>
#include <string>

int main() {
    std::map<std::string, int> m{{"apple", 2}};
    // 加 const auto& 避免逐项拷贝
    for (const auto& [key, val] : m) {
        (void)key; (void)val;
    }
}
```

易错点：遍历容器不修改元素时务必写 `const auto& [k, v]` 而非 `auto [k, v]`；C++17 中 lambda 不能直接按名捕获结构化绑定变量，C++20 已放宽支持。

### 5.3 `<optional>` 与 `<variant>`（C++17）

#### `std::optional`：`std::nullopt` 与 `has_value`

作用：在类型层面表达“可能有值，也可能无值”，替代魔法值 `-1` 或裸指针 `nullptr`（`<optional>`，`C++17`）。

```cpp
#include <optional>

std::optional<int> find_positive(int x) {
    if (x > 0) return x;
    return std::nullopt; // 显式返回“无值”哨兵
}

int main() {
    auto res = find_positive(-3);
    bool ok = res.has_value(); // false；也可直接写 if (res)
    (void)ok;
}
```

#### `std::optional`：`value` `value_or` `emplace` `reset`

作用：安全取值、带默认值回退、原地构造新值与清空为无值（`<optional>`，`C++17`）。

```cpp
#include <optional>
#include <string>

int main() {
    std::optional<std::string> opt;
    std::string a = opt.value_or("guest"); // "guest"（无值时返回默认值的拷贝）
    opt.emplace(3, 'x');                   // 原地构造 "xxx"，避免临时对象
    std::string b = opt.value();           // "xxx"；无值时抛出 std::bad_optional_access
    opt.reset();                           // 析构内部对象，回到 std::nullopt 状态
    (void)a; (void)b;
}
```

易错点：**`*opt` 与 `opt->m` 不做检查**，在无值时解引用是未定义行为；有默认回退用 `value_or`，需要异常保护用 `value()`。

#### `std::variant`：`std::holds_alternative` 与 `index`

作用：类型安全联合体（tagged union），同一时刻只能保存候选类型之一，比裸 `union` 安全（`<variant>`，`C++17`）。

```cpp
#include <string>
#include <variant>

int main() {
    std::variant<int, double, std::string> v = 3.14;
    bool is_dbl = std::holds_alternative<double>(v); // true
    std::size_t idx = v.index();                     // 1（对应类型列表第 1 项，0 起始）
    (void)is_dbl; (void)idx;
}
```

易错点：默认构造的 `variant` 会默认构造列表里的**第 0 个类型**；若第 0 个类型不可默认构造，可在列表最前放 `std::monostate` 作空占位。

#### `std::variant`：`std::get` 与 `std::get_if`

作用：按类型或索引取出内部值（`<variant>`，`C++17`）。

```cpp
#include <string>
#include <variant>

int main() {
    std::variant<int, std::string> v = std::string("hi");
    // 不抛异常的安全取法：传入指针，类型不匹配时返回 nullptr
    if (auto* p = std::get_if<std::string>(&v)) {
        *p += "!"; // "hi!"
    }
    // 抛异常取法：类型不匹配时抛出 std::bad_variant_access
    std::string s = std::get<std::string>(v);
    (void)s;
}
```

#### `std::variant`：`std::visit` 穷尽式分派

作用：对当前活跃的候选类型调用匹配的回调，编译期保证所有类型都被处理（`<variant>`，`C++17`）。

```cpp
#include <iostream>
#include <string>
#include <variant>

int main() {
    std::variant<int, std::string> v = 42;
    // 泛型 lambda 可统一处理所有候选类型（也可搭配 overloaded 结构体区分分支）
    std::visit([](const auto& val) {
        std::cout << val << '\n'; // 输出 42
    }, v);
}
```

易错点：若回调遗漏了某一种候选类型，编译器会在编译期直接报错，这是 `variant` 相比手写 `enum + union` 最大的安全优势。

### 5.4 `<stdexcept>` 与 `<cassert>`

#### 常用标准异常层级与 `what()`

作用：表达调用违约（`logic_error` 分支）或运行期外部与数值故障（`runtime_error` 分支），均继承自 `std::exception`（`<stdexcept>`，`C++98` 起）。

- **`std::logic_error`**（编程违约，理论上可在调用前预防）：
  - `std::invalid_argument`：传入非法参数（如 `std::stoi("abc")`）
  - `std::out_of_range`：下标或范围越界（如 `vec.at(99)`）
  - `std::length_error` `std::domain_error`：超出容器最大长度 数学定义域错误
- **`std::runtime_error`**（运行期才能发现的外部或数值错误）：
  - `std::overflow_error`：算术上溢
  - `std::underflow_error` `std::range_error`：算术下溢 结果越界

```cpp
#include <iostream>
#include <stdexcept>

int divide_checked(int a, int b) {
    if (b == 0) {
        throw std::invalid_argument("divisor must not be zero");
    }
    return a / b;
}

int main() {
    try {
        int r = divide_checked(10, 0);
        (void)r;
    } catch (const std::exception& e) {
        // 务必按 const 引用捕获，避免按值捕获导致派生异常对象切片
        std::cerr << e.what() << '\n'; // 输出 divisor must not be zero
    }
}
```

易错点：**捕获异常永远写 `catch (const std::exception& e)`**，绝不要按值捕获 `catch (std::exception e)`（会把派生类信息切片丢失）。

#### `assert` 调试断言与 `NDEBUG`

作用：在调试构建中校验“绝对不该发生”的内部不变量，为假时打印文件 行号并直接 `abort()`（`<cassert>`，`C++98` 起）。

```cpp
#include <cassert>

void process(int* ptr) {
    assert(ptr != nullptr && "ptr must not be null"); // 条件失败立即中止
    *ptr = 42;
}
```

易错点：**Release 构建加上 `-DNDEBUG` 宏后，整行 `assert(...)` 会被预处理器完全移除！** 因此绝不要把带副作用的逻辑写进 `assert` 里（如 `assert(init_db())` 在 Release 下根本不会执行）。编译期不变量请用核心关键字 `static_assert(sizeof(int) == 4, "need 32-bit int");`，不受 `NDEBUG` 影响。

### 5.5 `<cstddef>` `<cstdint>` `<limits>`

#### `<cstddef>`：`std::size_t` `std::ptrdiff_t` `std::byte`

作用：提供与平台字长匹配的尺寸类型、指针差值类型和纯裸字节类型（`std::byte` 为 `C++17`）。

```cpp
#include <cstddef>

int main() {
    int arr[4]{1, 2, 3, 4};
    std::size_t bytes = sizeof(arr);           // 无符号尺寸/下标类型
    std::ptrdiff_t diff = &arr[3] - &arr[0];   // 有符号指针差值（3）
    std::byte b{0x0F};                         // C++17 裸字节：不能做 + -，只能位运算
    auto v = std::to_integer<int>(b);          // 显式转整数 15
    (void)bytes; (void)diff; (void)v;
}
```

易错点：**`size_t` 是无符号整数**，与有符号 `int` 混比会发生隐式转换陷阱（例如 `-1 < 1u` 求值结果为 **`false`**，因为 `-1` 被提升为极大无符号数）。

#### `<cstdint>`：`int32_t` `uint32_t` `int64_t` `uint64_t` `uint8_t`

作用：提供**跨平台确定位宽**的定宽整数类型（`C++11` 起），写协议、序列化与位操作时首选。

```cpp
#include <cstdint>
#include <iostream>

int main() {
    std::int32_t  i32 = -42;        // 精确 32 位有符号
    std::uint32_t u32 = 42u;        // 精确 32 位无符号
    std::int64_t  i64 = 1LL << 40;  // 精确 64 位有符号
    std::uint64_t u64 = 0xFFFFULL;  // 精确 64 位无符号
    std::uint8_t  byte_val = 65;    // 通常是 unsigned char 的别名

    // 注意：直接 cout << byte_val 会打印字符 'A'，需强转为 int
    std::cout << static_cast<int>(byte_val) << '\n'; // 输出 65
    (void)i32; (void)u32; (void)i64; (void)u64;
}
```

易错点：`int8_t` 与 `uint8_t` 通常是 `signed char` `unsigned char` 的别名，直接用 `std::cout` 输出会显示 ASCII 字符而非十进制数字。

#### `<limits>`：`std::numeric_limits<T>::max` `min` `lowest`

作用：查询任意算术类型的极值、最小精度与符号特性（`max` `min` `C++98`，`lowest` `C++11`）。

```cpp
#include <limits>

int main() {
    int imax = std::numeric_limits<int>::max();          // 2147483647
    int imin = std::numeric_limits<int>::min();          // -2147483648

    // 浮点必考大坑！
    double dmax = std::numeric_limits<double>::max();    // 约 1.797e+308
    double dmin = std::numeric_limits<double>::min();    // 最小【正】正规数，约 2.225e-308！
    double dlow = std::numeric_limits<double>::lowest(); // 最小负有限值，约 -1.797e+308
    (void)imax; (void)imin; (void)dmax; (void)dmin; (void)dlow;
}
```

易错点（高频笔试面试坑）：**对浮点数，`numeric_limits<double>::min()` 不是负最大值，而是最小的正正规数！** 初始化“求最大值变量”时，务必写 `std::numeric_limits<double>::lowest()`。

### 5.6 `<functional>` `<type_traits>` `<bit>`(C++20) `<span>`(C++20)

#### `<functional>`：`std::function` 通用可调用包装器

作用：通过类型擦除统一存放函数指针、lambda、成员函数或仿函数（`C++11` 起）。

```cpp
#include <functional>

int main() {
    std::function<int(int, int)> op = [](int a, int b) { return a + b; };
    int r = op(3, 4); // 7
    (void)r;
}
```

易错点：调用**空的 `std::function`** 会抛出 `std::bad_function_call`；相比直接传模板参数或 `auto` lambda，它有少量间接调用开销（有时还会堆分配），仅在需要容器存储或跨模块回调签名时使用。

#### `<functional>`：`std::bind` `std::ref` `std::cref`

作用：`bind` 预先绑定部分参数生成新可调用对象；`ref` `cref` 把左值包装成可拷贝的引用包装器（`C++11` 起）。

```cpp
#include <functional>

int add(int a, int b) { return a + b; }

int main() {
    // 现代 C++ 绑定参数通常直接写 lambda，比 bind 更清晰且易内联
    auto add10 = std::bind(add, 10, std::placeholders::_1);
    int r = add10(5); // 15

    int x = 1;
    auto rx = std::ref(x);   // 可拷贝的 int& 包装（std::thread 传引用必用！）
    rx.get() = 99;           // 原变量 x 也变为 99
    auto crx = std::cref(x); // const int& 包装
    (void)r; (void)crx;
}
```

易错点：`std::thread` 与 `std::bind` 默认**按值拷贝**实参，想让它们真正引用外部变量必须包裹 `std::ref(x)` 或 `std::cref(x)`。

#### `<functional>`：`std::less` `std::greater` `std::hash`

作用：标准比较器与哈希函数对象，常作为容器模板参数（`less` `greater` `C++98`，`hash` `C++11`）。

```cpp
#include <functional>
#include <queue>
#include <string>
#include <vector>

int main() {
    std::priority_queue<int, std::vector<int>, std::greater<int>> min_pq;
    min_pq.push(5);
    min_pq.push(1); // top() 为 1

    std::hash<std::string> hasher;
    std::size_t h = hasher("cpp"); // 计算字符串哈希值
    (void)h;
}
```

#### `<type_traits>`：高频编译期类型判断与变换

作用：在编译期检查类型属性或去除引用 修饰符（`_t` 别名 `C++14`，`_v` 变量模板 `C++17`，`remove_cvref_t` `C++20`）。

```cpp
#include <type_traits>

template <typename T>
std::enable_if_t<std::is_integral_v<T>, T> double_int(T x) {
    return x * 2;
}

int main() {
    static_assert(std::is_same_v<std::decay_t<const int&>, int>);
    static_assert(std::is_integral_v<long>);
    // C++20：精准去除引用和 const/volatile，不退化数组和函数
    static_assert(std::is_same_v<std::remove_cvref_t<const int&>, int>);
    // 编译期三目选择类型
    using Chosen = std::conditional_t<sizeof(void*) == 8, long long, int>;
    static_assert(std::is_trivially_copyable_v<Chosen>); // 判断能否安全 memcpy 的金标准
    int r = double_int(21); // 42
    (void)r;
}
```

易错点：C++17 起优先使用带 **`_v`** 的变量模板和带 **`_t`** 的别名模板，省去冗长的 `::value` 与 `typename ...::type`。

#### `<bit>`（C++20）：`std::bit_cast` 与位计数函数

作用：提供无未定义行为的按位重解释与硬件指令级位运算（`C++20`）。

```cpp
#include <bit>
#include <cstdint>

int main() {
    float f = 1.0f;
    // 安全按位重解释（替代 reinterpret_cast 违反严格别名的 UB）
    auto bits = std::bit_cast<std::uint32_t>(f); // 0x3f800000

    std::uint32_t mask = 0b00101100u;
    int ones = std::popcount(mask);      // 3（二进制中 1 的个数）
    int lz   = std::countl_zero(mask);   // 26（高位连续 0 的个数）
    bool p2  = std::has_single_bit(16u); // true（是否为 2 的幂）
    (void)bits; (void)ones; (void)lz; (void)p2;
}
```

易错点：`std::popcount` `std::countl_zero` 等仅接受**无符号整数**（传有符号 `int` 直接编译报错）；`std::bit_cast` 要求源和目标 `sizeof` 完全相等且均为平凡可拷贝类型。

#### `<span>`（C++20）：连续内存非拥有视图

作用：用一个 `{T* ptr, size_t len}` 轻量对象统一接管原生数组、`std::vector` 与 `std::array`（`C++20`）。

```cpp
#include <cstddef>
#include <span>
#include <vector>

void inspect(std::span<const int> view) {
    if (view.empty()) return;
    std::size_t n = view.size();     // 元素个数
    const int* p = view.data();      // 连续内存首地址
    auto head = view.first(2);       // 前 2 个元素视图
    auto tail = view.last(2);        // 后 2 个元素视图
    auto mid  = view.subspan(1, 2);  // 从下标 1 开始取 2 个元素的视图
    (void)n; (void)p; (void)head; (void)tail; (void)mid;
}

int main() {
    std::vector<int> v{10, 20, 30, 40};
    inspect(v); // 零拷贝传递
}
```

易错点：`std::span` **不拥有内存**，与 `std::string_view` 一样严禁返回指向局部容器的 `span`，且底层容器扩容后 `span` 立即悬垂。`first(n)` `last(n)` `subspan` 越界属于未定义行为。

---

## 6. 时间与文件系统

### 6.1 `<chrono>`：高精度计时与时钟

需要 `#include <chrono>`（`C++11` 起，时间字面量 `100ms` `2s` 为 `C++14`）。

#### `steady_clock` vs `system_clock` 与 `now()`

作用：获取当前时间点；**测耗时与超时永远选 `steady_clock`**，记录墙钟日期与 Unix 时间戳才选 `system_clock`（`C++11` 起）。

```cpp
#include <chrono>

int main() {
    auto t0 = std::chrono::steady_clock::now(); // 单调递增，不受 NTP 校时或系统改表回拨影响
    // ... 被测业务逻辑 ...
    auto t1 = std::chrono::steady_clock::now();

    auto wall = std::chrono::system_clock::now(); // 墙钟时间，可用于打印日期或转 time_t
    (void)t0; (void)t1; (void)wall;
}
```

易错点：用 `system_clock` 算耗时差时，若系统在运行期间发生了时钟回拨，差值可能变为**负数**。

#### `duration_cast` 与时间单位 `milliseconds` `microseconds` `seconds`

作用：在粗 细时间单位之间转换（向零截断小数），并用 `.count()` 取出底层整数值（`C++11` 起）。

```cpp
#include <chrono>

int main() {
    using namespace std::chrono_literals; // 开启 C++14 字面量 100ms 2s 50us
    auto t0 = std::chrono::steady_clock::now();
    auto t1 = t0 + 250ms;

    auto elapsed_us = std::chrono::duration_cast<std::chrono::microseconds>(t1 - t0).count(); // 250000
    auto elapsed_ms = std::chrono::duration_cast<std::chrono::milliseconds>(t1 - t0).count(); // 250
    auto elapsed_s  = std::chrono::duration_cast<std::chrono::seconds>(t1 - t0).count();      // 0（截断！）
    (void)elapsed_us; (void)elapsed_ms; (void)elapsed_s;
}
```

易错点：从细单位转粗单位（如 `ms` 转 `seconds`）必须显式写 `duration_cast`，会向零截断；若需要保留小数秒，可转 `std::chrono::duration<double>`。

#### `time_since_epoch` 获取时间戳数值

作用：返回时间点距时钟纪元的 `duration`，常用于对 `system_clock` 取 Unix 时间戳（`C++11` 起）。

```cpp
#include <chrono>

int main() {
    auto now = std::chrono::system_clock::now();
    auto epoch_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                        now.time_since_epoch())
                        .count(); // Unix 毫秒时间戳（C++20 标准明确 system_clock 纪元为 1970-01-01 UTC）
    (void)epoch_ms;
}
```

易错点：`steady_clock::time_since_epoch()` 的起点是开机时间或实现自定义纪元，**不能跨进程或跨重启比较**，只适合在同一进程内相减算耗时。

### 6.2 `<filesystem>`（C++17）：跨平台路径与目录

需要 `#include <filesystem>` 与 `#include <system_error>`（`C++17` 起），惯例写别名 `namespace fs = std::filesystem;`。大部分函数同时提供**抛异常版**与带 `std::error_code& ec` 的**不抛异常版**。

#### `fs::path` 路径拼接与组件拆解

作用：跨平台表示路径，用 `/` 运算符自动处理 Windows 与 POSIX 分隔符（`C++17`）。

```cpp
#include <filesystem>
#include <string>

namespace fs = std::filesystem;

int main() {
    fs::path p = fs::path("logs") / "2026" / "app.log"; // logs/2026/app.log
    std::string fname = p.filename().string();          // "app.log"
    std::string stem  = p.stem().string();              // "app"（去掉最后一层扩展名）
    std::string ext   = p.extension().string();         // ".log"（包含前导点）
    fs::path parent   = p.parent_path();                // logs/2026
    (void)fname; (void)stem; (void)ext; (void)parent;
}
```

易错点：`p.extension()` 包含前导点 `'.'`；无扩展名时返回空字符串。在 Windows 上 `p.c_str()` 返回 `const wchar_t*`，需要 UTF-8 或窄字符时用 `p.string()`。

#### `exists` `is_regular_file` `is_directory` 状态检查

作用：查询路径是否存在、是否为普通文件或目录（`C++17`）。

```cpp
#include <filesystem>
#include <system_error>

namespace fs = std::filesystem;

int main() {
    fs::path p = "demo.txt";
    std::error_code ec;
    bool ok  = fs::exists(p, ec);          // 权限不足等错误写入 ec 而非抛异常
    bool reg = fs::is_regular_file(p, ec); // 是否为普通文件
    bool dir = fs::is_directory(p, ec);    // 是否为目录
    (void)ok; (void)reg; (void)dir;
}
```

易错点：遇到无权限目录时，不带 `ec` 的版本会直接抛 `fs::filesystem_error`；生产服务代码推荐统一传 `std::error_code ec`。

#### `create_directories` 递归创建目录

作用：类似 Linux `mkdir -p`，一次性创建缺失的多级目录（`C++17`）。

```cpp
#include <filesystem>
#include <system_error>

namespace fs = std::filesystem;

int main() {
    std::error_code ec;
    bool created = fs::create_directories("data/cache/2026", ec);
    // 若目录已存在，ec 仍为无错误（!ec 为 true），created 返回 false
    (void)created;
}
```

易错点：`create_directory`（单数）只能创建最后一级，父目录缺失会失败；日常几乎都用复数 **`create_directories`**。

#### `remove` 与 `remove_all` 删除文件与目录树

作用：`remove` 删除单个文件或空目录；`remove_all` 递归删除整个目录树（`C++17`）。

```cpp
#include <cstdint>
#include <filesystem>
#include <system_error>

namespace fs = std::filesystem;

int main() {
    std::error_code ec;
    bool one_removed = fs::remove("tmp.txt", ec);
    // remove_all 极度危险：调用前务必校验路径非空、不是根目录或重要目录
    std::uintmax_t count = fs::remove_all("tmp_dir", ec);
    (void)one_removed; (void)count;
}
```

#### `file_size` 读取文件字节大小

作用：返回普通文件的字节数（`C++17`）。

```cpp
#include <cstdint>
#include <filesystem>
#include <system_error>

namespace fs = std::filesystem;

int main() {
    fs::path p = "demo.txt";
    std::error_code ec;
    if (fs::is_regular_file(p, ec)) {
        std::uintmax_t bytes = fs::file_size(p, ec);
        (void)bytes;
    }
}
```

易错点：对目录调用 `fs::file_size` 在标准下是未定义或报错，**调用前必须先确认 `is_regular_file`**。

#### `directory_iterator` 与 `recursive_directory_iterator` 遍历目录

作用：枚举单层目录项，或递归遍历所有子目录（`C++17`）。

```cpp
#include <filesystem>
#include <iostream>
#include <system_error>

namespace fs = std::filesystem;

int main() {
    std::error_code ec;
    // 带 ec 的重载在路径不存在或无权限时不抛异常
    for (const auto& entry : fs::directory_iterator(".", ec)) {
        std::cout << entry.path().filename().string() << '\n';
    }
    // 需要递归子目录时改用 recursive_directory_iterator
    for (const auto& entry : fs::recursive_directory_iterator(".", ec)) {
        if (entry.is_regular_file(ec)) {
            (void)entry.path();
        }
    }
}
```

易错点：遍历过程不保证按字母序输出；需要稳定排序时应先收集到 `std::vector<fs::path>` 再 `std::sort`。

---

## 7. 并发原语

### 7.1 `<thread>`：线程管理

需要 `#include <thread>`（Linux GCC 编译通常需加 `-pthread` 参数）。

#### `std::thread` 创建与 `join` `detach` `joinable` `hardware_concurrency`

作用：启动 OS 线程并管理其回收生命周期（`C++11` 起）。

```cpp
#include <algorithm>
#include <functional>
#include <thread>

void add_one(int& x) { ++x; }

int main() {
    int count = 0;
    // 默认按值拷贝实参！想传引用必须包裹 std::ref(count)
    std::thread t(add_one, std::ref(count));

    if (t.joinable()) {
        t.join(); // 阻塞等待线程结束；析构前未 join 或 detach 会直接 std::terminate()
    }
    // 查询建议并发线程数（可能返回 0，因此常用 max(1u, ...) 保底）
    unsigned cores = std::max(1u, std::thread::hardware_concurrency());
    (void)cores;
}
```

易错点：
- **析构前未调用 `join()` 或 `detach()` 会直接触发 `std::terminate()` 崩溃**。
- `detach()` 分离后的线程可能在后台访问已销毁的栈局部对象，极易悬垂崩溃，日常业务优先 `join()` 或 C++20 `std::jthread`。

#### `std::jthread` 自动汇合与协作取消

作用：析构时自动调用 `request_stop()` 与 `join()`，内置协作式停止令牌 `std::stop_token`（`C++20`）。

```cpp
#include <chrono>
#include <thread>

int main() {
    using namespace std::chrono_literals;
    // 首参数为 std::stop_token 时，jthread 会自动注入内部令牌
    std::jthread worker([](std::stop_token st) {
        while (!st.stop_requested()) {
            std::this_thread::sleep_for(5ms);
        }
    });
    std::this_thread::sleep_for(15ms);
    worker.request_stop(); // 也可以不手写：worker 离开作用域析构时会自动请求停止并 join
}
```

易错点：若线程函数本身阻塞在外部 I/O 或 `sleep` 中不检查 `stop_requested()`，析构依然会一直等到它退出。

#### `std::this_thread::sleep_for` `yield` `get_id`

作用：控制或查询当前正在执行的线程（`C++11` 起）。

```cpp
#include <chrono>
#include <thread>

int main() {
    using namespace std::chrono_literals;
    std::thread::id tid = std::this_thread::get_id(); // 当前线程唯一标识
    std::this_thread::yield();                        // 提示调度器让出当前时间片
    std::this_thread::sleep_for(10ms);                // 休眠至少 10 毫秒
    (void)tid;
}
```

易错点：**休眠 `sleep_for` 不能替代锁或条件变量同步**，不能用来“等另一个线程把变量写好”。

### 7.2 `<mutex>` 与 `<shared_mutex>`：互斥锁与 RAII 守卫

需要 `#include <mutex>`（读写锁需 `#include <shared_mutex>` 与 `C++17`）。核心铁律：**永远用 RAII 守卫自动解锁，不要裸调 `lock()` `unlock()`**。

#### `std::mutex` 基本独占互斥锁

作用：保护共享临界区，同一时刻只允许一个线程进入（`C++11` 起）。

```cpp
#include <mutex>

int main() {
    std::mutex mtx;
    int shared_val = 0;
    {
        std::lock_guard<std::mutex> lk(mtx); // 构造加锁
        ++shared_val;
    } // 离开作用域自动解锁，即使中间 throw 异常也不会死锁
}
```

易错点：`std::mutex` **不可重入**，同一线程连续加锁两次会立刻自死锁（递归场景需反思设计，确实需要时用 `std::recursive_mutex`）。

#### `std::lock_guard` 最轻量 RAII 锁守卫

作用：构造时加锁，析构时解锁，零额外状态开销（`C++11` 起）。

```cpp
#include <mutex>

std::mutex mtx;
int counter = 0;

void inc() {
    std::lock_guard<std::mutex> lk(mtx); // C++17 可省略模板实参：std::lock_guard lk(mtx);
    ++counter;
}
```

易错点：不可中途手动解锁，也不可移动或返回。

#### `std::unique_lock` 灵活 RAII 锁守卫

作用：支持手动 `unlock()` `lock()`、`try_lock()`、移动语义以及配合条件变量等待（`C++11` 起）。

```cpp
#include <mutex>

int main() {
    std::mutex mtx;
    std::unique_lock<std::mutex> lk(mtx, std::defer_lock); // 先不加锁
    if (lk.try_lock()) {                                   // 非阻塞尝试加锁
        // 临界区操作
        lk.unlock();                                       // 可提前释放锁再做耗时计算
    }
    // 析构时仅在当前仍持锁（lk.owns_lock()）时自动解锁
}
```

易错点：使用 `std::condition_variable::wait` 时**必须传 `std::unique_lock<std::mutex>`**，不能传 `std::lock_guard`。

#### `std::scoped_lock` 多锁防死锁守卫

作用：通过免死锁算法一次性同时锁住多个互斥量，析构统一解锁（`C++17`）。

```cpp
#include <mutex>

struct Account {
    std::mutex mtx;
    int balance = 100;
};

void transfer(Account& from, Account& to, int amount) {
    // 无论两个线程以 (A,B) 还是 (B,A) 调用，都不会发生 AB-BA 死锁
    std::scoped_lock lk(from.mtx, to.mtx);
    from.balance -= amount;
    to.balance += amount;
}
```

易错点：若 `from` 和 `to` 可能是同一个对象（自锁），调用前必须先判 `if (&from == &to) return;`。

#### `std::shared_mutex` 与 `std::shared_lock` 读写锁

作用：允许多个读线程并发共享持锁，但写线程独占排他锁（`C++17`；`shared_lock` 为 `C++14`）。

```cpp
#include <mutex>
#include <shared_mutex>
#include <unordered_map>

class Cache {
    mutable std::shared_mutex rw_mtx_;
    std::unordered_map<int, int> data_;
public:
    int get(int k) const {
        std::shared_lock lk(rw_mtx_); // 多读并发进入
        auto it = data_.find(k);
        return it == data_.end() ? -1 : it->second;
    }
    void set(int k, int v) {
        std::unique_lock lk(rw_mtx_); // 写操作独占，阻塞其他读写
        data_[k] = v;
    }
};
```

易错点：仅在“读远多于写且临界区较长”时比普通 `std::mutex` 更快；高频小临界区下读写锁自身维护开销反而可能更高。

#### `std::call_once` 与 `std::once_flag` 线程安全单次初始化

作用：保证某个初始化函数在多线程并发竞争下**严格只执行一次**（`C++11` 起）。

```cpp
#include <mutex>

std::once_flag init_flag;
int config_val = 0;

void init_config() {
    std::call_once(init_flag, [] {
        config_val = 42; // 即使多线程同时调用 init_config，这里也只跑一次
    });
}
```

易错点：若被调用函数抛出异常，该次执行视为未完成，后续线程仍会再次尝试调用。

### 7.3 `<condition_variable>`：等待与通知

需要 `#include <condition_variable>` 与 `#include <mutex>`（`C++11` 起）。

#### `wait`（必带谓词）

作用：原子地释放锁并挂起当前线程，被唤醒后重新加锁并检查谓词是否满足（`C++11` 起）。

```cpp
#include <condition_variable>
#include <mutex>
#include <queue>

std::mutex mtx;
std::condition_variable cv;
std::queue<int> q;
bool stopping = false;

int pop_task() {
    std::unique_lock<std::mutex> lk(mtx);
    // 必传谓词！同时防御“虚假唤醒”与“先 notify 后 wait 丢失通知”
    cv.wait(lk, [] { return !q.empty() || stopping; });
    if (q.empty()) return -1;
    int v = q.front();
    q.pop();
    return v;
}
```

易错点：**严禁只写裸 `cv.wait(lk);`** 而不在外面套 `while` 循环或谓词 Lambda，否则 OS 虚假唤醒会让线程在队列仍为空时直接 `q.front()` 崩溃。

#### `wait_for` 与 `wait_until` 带超时等待

作用：分别按相对时长或绝对时间点超时等待（`C++11` 起）。

```cpp
#include <chrono>
#include <condition_variable>
#include <mutex>

bool wait_ready(std::mutex& mtx, std::condition_variable& cv, bool& ready) {
    using namespace std::chrono_literals;
    std::unique_lock<std::mutex> lk(mtx);
    // 返回最终谓词的值：true 表示条件达成，false 表示超时仍未达成
    return cv.wait_for(lk, 50ms, [&] { return ready; });
}
```

使用绝对时间点时用 `auto deadline = std::chrono::steady_clock::now() + 50ms; cv.wait_until(lk, deadline, pred);`（推荐基于 `steady_clock` 防校时回拨）。

#### `notify_one` 与 `notify_all`

作用：在共享状态修改后唤醒一个或全部正在等待的线程（`C++11` 起）。

```cpp
#include <condition_variable>
#include <mutex>
#include <queue>

void push_task(std::mutex& mtx, std::condition_variable& cv, std::queue<int>& q, int v) {
    {
        std::lock_guard<std::mutex> lk(mtx);
        q.push(v); // 必须持锁修改共享状态
    } // 先解锁再 notify，避免被唤醒线程刚醒来就立刻撞锁阻塞
    cv.notify_one();
}
```

易错点：停机广播（如置 `stopping = true`）必须用 **`notify_all()`**，防止部分等待线程永远睡死。

### 7.4 `<future>`：一次性异步结果通道

需要 `#include <future>`（`C++11` 起）。

#### `std::promise` 与 `std::future` 跨线程传递一次结果

作用：`promise` 作为生产者写入结果或异常，配对的 `future` 作为消费者读取结果（`C++11` 起）。

```cpp
#include <future>
#include <thread>

int main() {
    std::promise<int> prom;
    std::future<int> fut = prom.get_future();

    std::thread worker([p = std::move(prom)]() mutable {
        p.set_value(42); // 若出错可调用 p.set_exception(std::current_exception())
    });

    int ans = fut.get(); // 阻塞直到值就绪；42
    worker.join();
    (void)ans;
}
```

易错点：同一个 `std::future` 的 **`get()` 只能调用一次**，再次调用会抛出 `std::future_error`；需多线程多次读取时应调用 `fut.share()` 转为 `std::shared_future<T>`。

#### `std::packaged_task` 包装任务并绑定 `future`

作用：把普通可调用对象包装成任务，调用时自动把返回值或异常写入关联的 `future`，常用于线程池队列（`C++11` 起）。

```cpp
#include <future>
#include <thread>

int main() {
    std::packaged_task<int(int, int)> task([](int a, int b) { return a + b; });
    std::future<int> fut = task.get_future();

    std::thread t(std::move(task), 20, 22);
    int res = fut.get(); // 42
    t.join();
    (void)res;
}
```

#### `std::async` 启动异步任务（`launch::async` vs `deferred`）

作用：一行代码异步执行函数并返回结果 `future`（`C++11` 起）。

```cpp
#include <future>

int main() {
    // 显式指定 std::launch::async 强制立刻在新线程执行
    auto fut = std::async(std::launch::async, [] { return 7 * 6; });
    int res = fut.get(); // 42
    (void)res;
}
```

易错点（高频面试坑）：
- **不传启动策略**时，默认是 `launch::async | launch::deferred`，实现可能惰性延迟到 `get()` 才在当前线程执行。
- **绝不要丢弃 `std::async` 返回的 `future`**（如裸写 `std::async(std::launch::async, fn);`），因为临时 `future` 在本行末尾析构时会**阻塞等待任务跑完**，瞬间退化为同步调用！

#### `get` `wait` `wait_for` 状态查询与取结果

作用：`wait()` 只等待完成不取值；`wait_for()` 可非阻塞轮询状态（`C++11` 起）。

```cpp
#include <chrono>
#include <future>

int main() {
    using namespace std::chrono_literals;
    auto fut = std::async(std::launch::async, [] { return 123; });

    if (fut.wait_for(0ms) == std::future_status::ready) {
        int v = fut.get();
        (void)v;
    } else {
        fut.wait(); // 或直接 fut.get() 阻塞等待
        int v = fut.get();
        (void)v;
    }
}
```

易错点：对 `std::launch::deferred` 的任务调用 `wait_for` 会返回 `std::future_status::deferred`，而不是 `timeout` 或 `ready`。

### 7.5 `<atomic>`：原子操作与三种常用内存序

需要 `#include <atomic>`（`C++11` 起）。

#### `load` `store` `exchange` 原子读写与替换

作用：无数据竞争地读取、写入或原子替换单个变量的值（`C++11` 起，默认 `memory_order_seq_cst`）。

```cpp
#include <atomic>

int main() {
    std::atomic<bool> flag{false};
    flag.store(true);               // 原子写
    bool cur = flag.load();         // 原子读：true
    bool prev = flag.exchange(false); // 原子置为 false 并返回旧值 true
    (void)cur; (void)prev;
}
```

#### `fetch_add` `fetch_sub` 原子加减

作用：原子地加上或减去 delta，并返回**修改前的旧值**（`C++11` 起）。

```cpp
#include <atomic>

int main() {
    std::atomic<int> count{10};
    int old1 = count.fetch_add(5); // old1 为 10，count 变为 15
    int old2 = count.fetch_sub(3); // old2 为 15，count 变为 12
    (void)old1; (void)old2;
}
```

易错点：不要写成 `count.store(count.load() + 1)`，那样把读改写拆成两步原子操作，**依然存在竞态丢更新**！必须用 `fetch_add` 或 `++count`。

#### `compare_exchange_weak` 与 `compare_exchange_strong`（CAS）

作用：若当前值等于 `expected` 则原子更新为 `desired` 并返回 `true`；否则把 `expected` 刷写为当前真实值并返回 `false`（`C++11` 起）。

```cpp
#include <atomic>

void update_max(std::atomic<int>& target, int candidate) {
    int cur = target.load();
    // weak 允许硬件虚假失败（LL/SC 架构更快），因此必须放在循环中重试
    while (cur < candidate && !target.compare_exchange_weak(cur, candidate)) {
        // 失败时 cur 已被自动更新为 target 的最新值，直接进入下一轮比较
    }
}
```

易错点：循环 CAS 优先用 `compare_exchange_weak`；单次无循环条件切换（如状态机从 `0` 切 `1`）用 `compare_exchange_strong`，避免虚假失败导致误判。

#### 三种高频内存序（`relaxed` `acquire` `release` `seq_cst`）

- **`std::memory_order_relaxed`**：仅保证本原子变量自身操作原子性，**不约束周围其他普通变量的读写重排**。适用场景：纯统计计数器（如 `total_req.fetch_add(1, std::memory_order_relaxed)`）。
- **`std::memory_order_release`（写端）与 `std::memory_order_acquire`（读端）**：写端 `release` 之前的普通读写不能越过它往后排，读端 `acquire` 之后的普通读写不能越过它往前排，配对形成跨线程的“发布-订阅”同步边。

```cpp
#include <atomic>

int payload = 0;
std::atomic<bool> ready{false};

void producer() {
    payload = 42;                                // 必须在 store(release) 之前完成
    ready.store(true, std::memory_order_release);
}

void consumer() {
    if (ready.load(std::memory_order_acquire)) { // 看到 true 后，必定看到 payload == 42
        int v = payload;
        (void)v;
    }
}
```

- **`std::memory_order_seq_cst`（默认）**：除具备 acquire 与 release 约束外，还保证所有线程观察到同一个全局操作全序。**拿不准内存序时，一律保持默认 `seq_cst`**。

---

## 8. 数学、随机数、正则与位集合

### 8.1 `<cmath>` 与 `<numbers>`（C++20）：数学计算、浮点判别与标准常数

日常数学函数放在 `<cmath>`（C 时代源自 `<math.h>`），标准高精度数学常数放在 C++20 新增的 `<numbers>`。以下示例均为独立可编译程序，编译无需额外链接参数（Linux GCC 下若仅使用极老 C 库或特定环境偶需 `-lm`，g++ 通常自动链接 libm）。

#### `std::abs` 与 `std::fabs`：整数与浮点绝对值

作用：计算绝对值（`<cstdlib>` 提供整数重载，`<cmath>` 提供浮点重载，`C++11` 起完善了全部整数与浮点重载）。

```cpp
#include <cmath>    // std::fabs 以及浮点版 std::abs
#include <cstdlib>  // 整数版 std::abs (int long long long)
#include <iostream>

int main() {
    int i = -42;
    long long ll = -100000000000LL;
    double d = -3.75;

    // 推荐养成习惯：整数用 <cstdlib> 的 std::abs，浮点明确写 std::fabs 或 std::abs
    std::cout << "abs(int)   = " << std::abs(i) << '\n';
    std::cout << "abs(ll)    = " << std::abs(ll) << '\n';
    std::cout << "fabs(d)    = " << std::fabs(d) << '\n';
    std::cout << "abs(d)     = " << std::abs(d) << '\n';
    return 0;
}
```

输出：

```text
abs(int)   = 42
abs(ll)    = 100000000000
fabs(d)    = 3.75
abs(d)     = 3.75
```

参数、返回值与易错点：
- **最经典陷阱（漏写 `std::` 或漏引 `<cmath>`）**：如果误调用到全局 C 函数 `::abs(int)`，`abs(-3.75)` 会先把 `-3.75` 截断成 `-3`，结果变成 `3` 而非 `3.75`。**永远带 `std::` 并同时包含 `<cstdlib>` 与 `<cmath>`**，浮点计算推荐直接写 `std::fabs`。
- **最小负整数溢出**：对 `INT_MIN`（`-2147483648`）调用 `std::abs` 是未定义行为（其正值超出 `int` 上界），需要时先转为 `long long`。
- **浮点数判等**：不要写 `a == b`，改写 `std::fabs(a - b) < 1e-9`（或相对误差）。

#### `std::sqrt` 与 `std::cbrt`：平方根与立方根

作用：计算非负数的平方根 `std::sqrt` 与任意实数的立方根 `std::cbrt`（`<cmath>`，`C++11` 起有 `cbrt`）。

```cpp
#include <cmath>
#include <iomanip>
#include <iostream>

int main() {
    double a = std::sqrt(2.0);    // 平方根，返回 double
    double b = std::cbrt(-27.0);  // 立方根，支持负数
    double bad = std::sqrt(-1.0); // 负实数开平方产生 NaN

    std::cout << std::fixed << std::setprecision(4);
    std::cout << "sqrt(2)   = " << a << '\n';
    std::cout << "cbrt(-27) = " << b << '\n';
    std::cout << "sqrt(-1) isNaN = " << std::boolalpha << std::isnan(bad) << '\n';
    return 0;
}
```

输出：

```text
sqrt(2)   = 1.4142
cbrt(-27) = -3.0000
sqrt(-1) isNaN = true
```

参数、返回值与易错点：
- 传入整数时（如 `std::sqrt(2)`）标准库会隐式转为 `double`，返回 `double`。
- `std::sqrt` 传入负数不会抛异常，而是静默返回 `NaN`（非数值）；若需判断几何合法性，先检查 `x >= 0`。
- `std::cbrt` 正确处理负数，而 `std::pow(-27.0, 1.0 / 3.0)` 会直接返回 `NaN`。

#### `std::pow`：幂运算

作用：计算底数的指数次幂 `std::pow(base, exp)`（`<cmath>`，`C++98` 起，C++11 完善重载）。

```cpp
#include <cmath>
#include <iostream>

int main() {
    double p1 = std::pow(2.0, 10.0); // 1024
    double p2 = std::pow(9.0, 0.5);  // 3（等价于 sqrt(9.0)）
    double p3 = std::pow(-2.0, 3.0); // -8（负底数配整数指数有效）
    double p4 = std::pow(-2.0, 0.5); // NaN（负底数配非整数指数无实数解）

    std::cout << p1 << ' ' << p2 << ' ' << p3 << ' '
              << std::boolalpha << std::isnan(p4) << '\n';
    return 0;
}
```

输出：

```text
1024 3 -8 true
```

参数、返回值与易错点：
- **小整数幂别用 `std::pow`**：写 `x * x` `x * x * x` 既快几十倍又无浮点误差；大整数幂取模（算法题）用**快速幂**，别用 `std::pow`（`double` 只有 53 位有效尾数，超过 `2^53` 会丢失精度）。
- 负底数配非整数指数（包括 `1.0 / 3.0`）直接返回 `NaN`。

#### `std::exp` `std::log` `std::log2` `std::log10`：指数与对数

作用：计算以 `e` 为底的指数函数以及以 `e` `2` `10` 为底的对数（`<cmath>`，`C++11` 起补全 `log2`）。

```cpp
#include <cmath>
#include <iomanip>
#include <iostream>

int main() {
    std::cout << std::fixed << std::setprecision(4);
    std::cout << "exp(1)     = " << std::exp(1.0) << '\n';      // e^1
    std::cout << "log(e)     = " << std::log(std::exp(1.0)) << '\n'; // 自然对数 ln
    std::cout << "log2(1024) = " << std::log2(1024.0) << '\n';  // 以 2 为底
    std::cout << "log10(1000)= " << std::log10(1000.0) << '\n'; // 以 10 为底
    return 0;
}
```

输出：

```text
exp(1)     = 2.7183
log(e)     = 1.0000
log2(1024) = 10.0000
log10(1000)= 3.0000
```

参数、返回值与易错点：
- **命名记忆**：C++ 里 `std::log` 是**自然对数 $\ln$**，不是以 10 为底；以 10 为底必须写 `std::log10`。
- 输入 `0` 返回 `-inf`，输入负数返回 `NaN`。
- 求任意整数二进制位数或向下取整 $\lfloor \log_2 n \rfloor$ 时，C++20 优先用 `<bit>` 的 `std::bit_width(u) - 1`，避免浮点精度边界问题。

#### `std::ceil` `std::floor` `std::trunc` `std::round` `std::lround`：五种取整策略

作用：按不同方向把浮点数舍入为整数值（`<cmath>`，`trunc` `round` `lround` 为 `C++11`）。

```cpp
#include <cmath>
#include <iostream>

int main() {
    // 对比正负两个代表值：2.7 与 -2.7，以及中间点 2.5 与 -2.5
    double xs[] = {2.7, -2.7, 2.5, -2.5};
    for (double x : xs) {
        std::cout << "x=" << x
                  << " ceil="  << std::ceil(x)   // 向 +∞ 取整
                  << " floor=" << std::floor(x)  // 向 -∞ 取整
                  << " trunc=" << std::trunc(x)  // 向 0 截断
                  << " round=" << std::round(x)  // 四舍五入，.5 远离 0
                  << '\n';
    }
    // lround 直接返回 long 整数，省去再写 static_cast<long>
    long n = std::lround(2.5);
    std::cout << "lround(2.5) = " << n << '\n';
    return 0;
}
```

输出：

```text
x=2.7 ceil=3 floor=2 trunc=2 round=3
x=-2.7 ceil=-2 floor=-3 trunc=-2 round=-3
x=2.5 ceil=3 floor=2 trunc=2 round=3
x=-2.5 ceil=-2 floor=-3 trunc=-2 round=-3
lround(2.5) = 3
```

参数、返回值与易错点：
- `ceil` `floor` `trunc` `round` 返回类型**仍是浮点数**（与实参同浮点类型），直接拿去当下标会报错或需转换；`lround` 返回 `long`，`llround` 返回 `long long`。
- 负数时 `floor` 与 `trunc` 不同：`floor(-2.7)` 是 `-3`，`trunc(-2.7)` 是 `-2`。
- `round` 遇到 `.5` 会**远离零方向**取整（`2.5` 得 `3`，`-2.5` 得 `-3`），与部分语言“银行家舍入”不同。

#### `std::fmod`：浮点数取余

作用：计算两个浮点数的余数 `x - trunc(x / y) * y`（`<cmath>`，`C++98` 起）。

```cpp
#include <cmath>
#include <iomanip>
#include <iostream>

int main() {
    // 浮点数不能直接用 % 运算符（编译报错），必须用 std::fmod
    std::cout << std::fixed << std::setprecision(2);
    std::cout << "fmod(5.3, 2.0)  = " << std::fmod(5.3, 2.0) << '\n';
    std::cout << "fmod(-5.3, 2.0) = " << std::fmod(-5.3, 2.0) << '\n';
    return 0;
}
```

输出：

```text
fmod(5.3, 2.0)  = 1.30
fmod(-5.3, 2.0) = -1.30
```

参数、返回值与易错点：
- 余数符号与**被除数 `x`** 相同。
- 除数为 `0.0` 时返回 `NaN`。

#### `std::hypot`：防溢出的欧氏距离

作用：安全计算 $\sqrt{x^2 + y^2}$ 或三维 $\sqrt{x^2 + y^2 + z^2}$（二参 `C++11`，三参 `C++17`）。

```cpp
#include <cmath>
#include <iomanip>
#include <iostream>

int main() {
    // 若直接写 sqrt(big*big + big*big)，big*big 会先溢出成 inf
    double big = 1e200;
    double naive = std::sqrt(big * big + big * big);
    double safe  = std::hypot(big, big);       // 内部自动缩放，不溢出
    double d3    = std::hypot(2.0, 3.0, 6.0);  // C++17 三维距离：sqrt(4+9+36) = 7

    std::cout << "naive = " << naive << '\n';
    std::cout << std::scientific << std::setprecision(4) << "safe  = " << safe << '\n';
    std::cout << std::fixed << std::setprecision(1) << "d3    = " << d3 << '\n';
    return 0;
}
```

输出：

```text
naive = inf
safe  = 1.4142e+200
d3    = 7.0
```

参数、返回值与易错点：
- 内部会先除以最大绝对值再平方，因此既防**上溢**（变 `inf`）也防**下溢**（变 `0`）。代价是比手写 `std::sqrt(x*x + y*y)` 略慢，数值稳定优先场景用 `hypot`。

#### `std::isnan` `std::isinf` `std::isfinite`：特殊浮点值判别与 `x != x`

作用：检测浮点数是否为 `NaN`、无穷大 `inf` 或有限实数（`<cmath>`，`C++11`）。

```cpp
#include <cmath>
#include <iostream>
#include <limits>

int main() {
    double nan_v = std::numeric_limits<double>::quiet_NaN();
    double inf_v = std::numeric_limits<double>::infinity();
    double ok_v  = 3.14;

    std::cout << std::boolalpha;
    // IEEE 754 铁律：NaN 不等于任何值，包括它自己！
    std::cout << "nan == nan : " << (nan_v == nan_v) << '\n';
    std::cout << "nan != nan : " << (nan_v != nan_v) << '\n';
    std::cout << "isnan(nan) : " << std::isnan(nan_v) << '\n';
    std::cout << "isinf(inf) : " << std::isinf(inf_v) << '\n';
    std::cout << "isfinite(3.14) : " << std::isfinite(ok_v) << '\n';
    std::cout << "isfinite(inf)  : " << std::isfinite(inf_v) << '\n';
    return 0;
}
```

输出：

```text
nan == nan : false
nan != nan : true
isnan(nan) : true
isinf(inf) : true
isfinite(3.14) : true
isfinite(inf)  : false
```

参数、返回值与易错点：
- **高频面试题**：为什么不能写 `if (x == NaN)`？因为根据 IEEE 754 标准，`NaN` 与包括自身在内的**任何值比较都返回 `false`**。虽然 `x != x` 可以判断 `NaN`，但开启 `-ffast-math` 优化后编译器可能把它折叠成 `false`，工程中**一律用 `std::isnan(x)`**。
- `std::isfinite(x)` 最适合做输入合法性闸门，它一次排除 `NaN` `+inf` `-inf`。

#### `std::sin` `std::cos` `std::tan` `std::atan2`：三角与象限安全反正切

作用：计算弧度制三角函数与完整四象限反正切 `std::atan2(y, x)`（`<cmath>`，`C++98` 起）。

```cpp
#include <cmath>
#include <iomanip>
#include <iostream>
#include <numbers> // C++20 数学常数 pi

int main() {
    constexpr double deg60 = 60.0 * std::numbers::pi / 180.0; // 角度转弧度
    std::cout << std::fixed << std::setprecision(4);
    std::cout << "sin(60 deg) = " << std::sin(deg60) << '\n';
    std::cout << "cos(60 deg) = " << std::cos(deg60) << '\n';
    std::cout << "tan(45 deg) = " << std::tan(std::numbers::pi / 4.0) << '\n';
    // atan2 参数顺序是 (y, x)，返回 (-π, π]，自动识别第二三象限且 x=0 不除零
    double angle = std::atan2(1.0, -1.0) * 180.0 / std::numbers::pi;
    std::cout << "atan2(1,-1) = " << angle << " deg\n";
    return 0;
}
```

输出：

```text
sin(60 deg) = 0.8660
cos(60 deg) = 0.5000
tan(45 deg) = 1.0000
atan2(1,-1) = 135.0000 deg
```

参数、返回值与易错点：
- **所有三角函数只接受弧度**，直接传 `60` 会算 60 弧度。
- 求向量 `(x, y)` 的极角时永远优先用 `std::atan2(y, x)`（**注意 `y` 在前 `x` 在后**），避免 `atan(y / x)` 在 `x == 0` 时除零且丢失象限信息。

#### `<numbers>`（C++20）：`std::numbers::pi` `e` `sqrt2` 等数学常数

作用：提供标准库内置、精确到目标浮点精度的编译期数学常数模板（`<numbers>`，`C++20`）。

```cpp
#include <iomanip>
#include <iostream>
#include <numbers>

int main() {
    // 默认无后缀为 double；也可显式选模板变体 pi_v<float> / pi_v<long double>
    double area = std::numbers::pi * 2.0 * 2.0;
    float  pi_f = std::numbers::pi_v<float>;

    std::cout << std::fixed << std::setprecision(6);
    std::cout << "pi    = " << std::numbers::pi << '\n';
    std::cout << "pi_f  = " << pi_f << '\n';
    std::cout << "e     = " << std::numbers::e << '\n';
    std::cout << "sqrt2 = " << std::numbers::sqrt2 << '\n';
    std::cout << "ln2   = " << std::numbers::ln2 << '\n';
    std::cout << "area  = " << area << '\n';
    return 0;
}
```

输出：

```text
pi    = 3.141593
pi_f  = 3.141593
e     = 2.718282
sqrt2 = 1.414214
ln2   = 0.693147
area  = 12.566371
```

参数、返回值与易错点：
- 替代非标准的 `M_PI` 宏（MSVC 默认未定义 `M_PI`，容易跨平台编译失败）。
- 常用常数族：`pi` `e` `sqrt2` `sqrt3` `ln2` `ln10` `log2e` `log10e` `phi`（黄金比例），都有对应的 `_v<T>` 模板变量。

---

### 8.2 `<random>`（C++11）：现代高质量随机数

为什么**不要再用 C 语言的 `rand() % N`**：
- **取模偏置**：假设 `RAND_MAX` 是 `32767` 而 `N = 10000`，则 `0..2767` 出现概率比 `2768..9999` 高约 33%。
- **低位随机性差且周期短**：旧实现常用简单线性同余，低比特周期极短，Windows MSVC 上 `RAND_MAX` 甚至只有 `32767`。
- **全局隐藏状态**：跨线程或跨模块调用容易互相干扰。

现代 C++ 把随机数拆成三层：**种子源（`random_device`） → 引擎（`mt19937`） → 分布器（`uniform_*_distribution`）**。

#### `std::random_device`：非确定性种子源

作用：向操作系统或硬件熵池请求真随机种子，用于初始化伪随机引擎（`<random>`，`C++11`）。

```cpp
#include <iostream>
#include <random>

int main() {
    std::random_device rd;
    unsigned int seed = rd(); // 调用 operator() 获取一个无符号整数种子
    // entropy() 返回估算熵；部分老 MinGW 上可能返回 0（退化为固定序列）
    std::cout << "seed non-zero? " << std::boolalpha << (seed != 0u || rd.entropy() >= 0.0) << '\n';
    return 0;
}
```

输出（示例，实际值随环境变化）：

```text
seed non-zero? true
```

参数、返回值与易错点：
- **不要在热循环里反复直接调 `rd()` 取随机数**：开销远高于引擎，且在某些老旧平台（如早期 MinGW）上 `random_device` 可能是确定性的。正确做法是**只在初始化引擎时调用一次**。
- 单元测试或复现 Bug 时，改传**固定整数种子**（如 `std::mt19937 rng(42);`）即可获得完全可复现序列。

#### `std::mt19937` 与 `std::mt19937_64`：梅森旋转伪随机引擎

作用：提供周期长达 $2^{19937}-1$ 的高质量伪随机数序列（`<random>`，`C++11`）。

```cpp
#include <cstdint>
#include <iostream>
#include <random>

int main() {
    // 固定种子 2026，保证结果 100% 可复现
    std::mt19937 rng32(2026);
    std::mt19937_64 rng64(2026);

    std::uint32_t a = rng32(); // 生成 [min(), max()] 的 32 位无符号整数
    std::uint64_t b = rng64(); // 生成 64 位无符号整数

    std::cout << "rng32 first = " << a << '\n';
    std::cout << "rng64 first = " << b << '\n';
    return 0;
}
```

输出：

```text
rng32 first = 942082305
rng64 first = 5856769961467801901
```

参数、返回值与易错点：
- **引擎不是线程安全的**：多线程程序用 `thread_local std::mt19937 rng{std::random_device{}()};` 让每个线程独占一份引擎。
- 别直接对 `rng()` 做 `% N`，必须配合下面的分布器使用。
- `mt19937` 内部状态约 2.5 KB，**别放进高频创建销毁的小函数栈帧里反复构造**；要么复用，要么用 `thread_local` 或成员对象持有。

#### `std::uniform_int_distribution`：闭区间整数均匀分布

作用：把引擎输出无偏地映射到**双闭区间 `[a, b]`** 上的整数（`<random>`，`C++11`）。

```cpp
#include <iostream>
#include <random>

int main() {
    std::mt19937 rng(42); // 固定种子方便核对输出
    // 注意：两个端点都包含！这里是模拟掷骰子 [1, 6]
    std::uniform_int_distribution<int> dice(1, 6);

    for (int i = 0; i < 6; ++i) {
        std::cout << dice(rng) << (i + 1 == 6 ? '\n' : ' ');
    }
    return 0;
}
```

输出（GCC 13.1 libstdc++ 实测；分布映射算法在不同标准库间可能略有差异）：

```text
3 5 6 2 5 5
```

参数、返回值与易错点：
- 区间是 **`[a, b]` 双闭区间**，包含 `b` 本身。
- 模板参数只接受整数类型（`short` `int` `long` `long long` 及对应无符号类型），**不能传 `char` 或 `uint8_t`**（标准未定义行为，改用 `int` 再强转）。

#### `std::uniform_real_distribution`：左闭右开浮点均匀分布

作用：把引擎输出映射到**左闭右开区间 `[a, b)`** 上的浮点数（`<random>`，`C++11`）。

```cpp
#include <iomanip>
#include <iostream>
#include <random>

int main() {
    std::mt19937 rng(42);
    // 注意与整数分布不同：右端点 b 不包含，区间为 [0.0, 1.0)
    std::uniform_real_distribution<double> dist(0.0, 1.0);

    std::cout << std::fixed << std::setprecision(4);
    for (int i = 0; i < 4; ++i) {
        std::cout << dist(rng) << (i + 1 == 4 ? '\n' : ' ');
    }
    return 0;
}
```

输出（GCC 13.1 libstdc++ 实测）：

```text
0.7965 0.1834 0.7797 0.5969
```

参数、返回值与易错点：
- 区间记忆口诀：**整数 `[a, b]` 双闭，浮点 `[a, b)` 左闭右开**（极少数舍入边缘情况下旧实现偶见返回 `b`）。

#### `std::normal_distribution`：正态（高斯）分布

作用：按指定均值 `mean` 与标准差 `stddev` 生成正态分布浮点数（`<random>`，`C++11`）。

```cpp
#include <iomanip>
#include <iostream>
#include <random>

int main() {
    std::mt19937 rng(42);
    // 均值 100.0，标准差 15.0（第二个参数是标准差而非方差！）
    std::normal_distribution<double> norm(100.0, 15.0);

    std::cout << std::fixed << std::setprecision(2);
    for (int i = 0; i < 4; ++i) {
        std::cout << norm(rng) << (i + 1 == 4 ? '\n' : ' ');
    }
    return 0;
}
```

输出（GCC 13.1 libstdc++ 实测）：

```text
91.75 107.73 107.11 120.53
```

参数、返回值与易错点：
- 第二个参数是**标准差 $\sigma$**，不是方差 $\sigma^2$，且必须 `> 0`。

#### `std::bernoulli_distribution`：伯努利分布

作用：按概率 `p` 返回 `true`，按 `1 - p` 返回 `false`（`<random>`，`C++11`）。

```cpp
#include <iostream>
#include <random>

int main() {
    std::mt19937 rng(42);
    // 30% 概率返回 true（例如灰度放量或模拟抛硬币）
    std::bernoulli_distribution hit(0.3);

    int trues = 0;
    for (int i = 0; i < 10; ++i) {
        if (hit(rng)) ++trues;
    }
    std::cout << "trues in 10 trials = " << trues << '\n';
    return 0;
}
```

输出（GCC 13.1 libstdc++ 实测）：

```text
trues in 10 trials = 3
```

参数、返回值与易错点：
- 它不是模板类（直接写 `std::bernoulli_distribution`，不用加 `<>`），返回值固定为 `bool`。概率 `p` 必须满足 `0.0 <= p <= 1.0`。

#### `std::shuffle`：现代原地随机洗牌

作用：使用 Fisher-Yates 算法配合 `<random>` 引擎等概率打乱序列（定义在 `<algorithm>`，配合 `<random>` 使用，`C++11`）。

```cpp
#include <algorithm>
#include <iostream>
#include <random>
#include <vector>

int main() {
    std::vector<int> cards{1, 2, 3, 4, 5, 6};
    std::mt19937 rng(42);

    // 替代 C++17 已彻底删除的 std::random_shuffle
    std::shuffle(cards.begin(), cards.end(), rng);

    for (std::size_t i = 0; i < cards.size(); ++i) {
        std::cout << cards[i] << (i + 1 == cards.size() ? '\n' : ' ');
    }
    return 0;
}
```

输出（GCC 13.1 libstdc++ 实测）：

```text
2 4 3 1 6 5
```

参数、返回值与易错点：
- 要求传入随机访问迭代器（如 `vector` `array` `deque`），`std::list` 不能直接传给 `std::shuffle`。
- **注意**：`std::random_shuffle` 在 C++14 弃用、**C++17 已彻底移除**，现在一律用 `std::shuffle`。

---

### 8.3 `<regex>`（C++11）：正则表达式与性能陷阱

`<regex>` 默认采用 ECMAScript 正则语法。注意它是标准库中最容易**写慢**也最容易触发**回溯爆炸**的模块之一。

#### `std::regex` 与原始字符串 `R"(...)"`

作用：把模式文本编译为可复用的正则状态机，配合 `R"(...)"` 避免双重反斜杠转义（`<regex>`，`C++11`）。

```cpp
#include <iostream>
#include <regex>
#include <string>

int main() {
    // 原始字符串 R"(...)" 里 \d 就表示数字，不用写成 "\\d"
    static const std::regex pattern(R"(\d{4}-\d{2}-\d{2})");
    std::string date = "2026-12-26";

    std::cout << std::boolalpha << std::regex_match(date, pattern) << '\n';
    return 0;
}
```

输出：

```text
true
```

参数、返回值与易错点：
- 若正则语法非法（例如括号未闭合），构造函数会在运行时**抛出 `std::regex_error`**。
- 常用标志：`std::regex_constants::icase` 忽略大小写，`std::regex_constants::optimize` 多花编译时间换略快匹配。

#### `std::regex_match` 与 `std::regex_search`：整串匹配 vs 子串查找

作用：`regex_match` 要求**整个字符串**完全符合模式；`regex_search` 只要**包含符合模式的子串**即返回 `true`（`<regex>`，`C++11`）。

```cpp
#include <iostream>
#include <regex>
#include <string>

int main() {
    static const std::regex num(R"(\d+)");
    std::string text = "order-1234-ok";

    // 最常见误用：想查字符串里有没有数字，却错用了 regex_match
    std::cout << std::boolalpha;
    std::cout << "match : " << std::regex_match(text, num) << '\n';  // false
    std::cout << "search: " << std::regex_search(text, num) << '\n'; // true
    return 0;
}
```

输出：

```text
match : false
search: true
```

参数、返回值与易错点：
- 校验手机号 邮箱 日期格式用 **`regex_match`**；从日志 文本里捞片段用 **`regex_search`**。
- 切勿传**临时 `std::string` 右值**去接收 `std::smatch`（C++11 起已 `= delete` 防止迭代器悬垂）。

#### `std::smatch`：提取捕获组与匹配位置

作用：保存针对 `std::string` 的一次匹配结果及各个括号 `(...)` 捕获组（`<regex>`，`C++11`）。

```cpp
#include <iostream>
#include <regex>
#include <string>

int main() {
    static const std::regex kv(R"((\w+)=(\d+))");
    std::string line = "status=200 latency=15";
    std::smatch m; // 针对 const char* 匹配则改用 std::cmatch

    if (std::regex_search(line, m, kv)) {
        std::cout << "full : " << m[0].str() << '\n';       // 整段匹配
        std::cout << "key  : " << m[1].str() << '\n';       // 第 1 个捕获组
        std::cout << "val  : " << m[2].str() << '\n';       // 第 2 个捕获组
        std::cout << "pos  : " << m.position(0) << '\n';    // 起始下标
        std::cout << "len  : " << m.length(0) << '\n';      // 匹配长度
    }
    return 0;
}
```

输出：

```text
full : status=200
key  : status
val  : 200
pos  : 0
len  : 10
```

参数、返回值与易错点：
- `m[0]` 永远是整个匹配，`m[1]` 起才是圆括号捕获组；`m.size()` 等于 `1 + 捕获组个数`。
- `std::smatch` 内部只保存指向原 `std::string` 的迭代器，**原字符串修改或销毁后 `m` 立即失效**。

#### `std::sregex_iterator`：遍历全部不重叠匹配

作用：像普通迭代器一样依次遍历字符串中所有符合模式的子串（`<regex>`，`C++11`）。

```cpp
#include <iostream>
#include <regex>
#include <string>

int main() {
    static const std::regex word_num(R"(\d+)");
    std::string text = "ports: 80, 443, 8080";

    // 默认构造的 sregex_iterator 代表“结束哨兵”
    std::sregex_iterator it(text.begin(), text.end(), word_num);
    std::sregex_iterator end;

    for (; it != end; ++it) {
        std::cout << it->str() << '\n'; // 解引用得到 std::smatch
    }
    return 0;
}
```

输出：

```text
80
443
8080
```

参数、返回值与易错点：
- 传入的 `std::regex` **不能是临时右值**（C++14 起已 `= delete` 防止迭代器内部持悬垂指针），务必先存进具名变量（如 `static const`）。

#### `std::regex_replace`：正则替换与反向引用

作用：把所有匹配到的子串替换为目标格式串，并返回新字符串（`<regex>`，`C++11`）。

```cpp
#include <iostream>
#include <regex>
#include <string>

int main() {
    static const std::regex date_pat(R"((\d{4})-(\d{2})-(\d{2}))");
    std::string text = "due: 2026-12-26 and 2027-01-05";

    // $1 $2 $3 引用前面的捕获组；原 text 不会被修改
    std::string out = std::regex_replace(text, date_pat, "$1/$2/$3");
    std::cout << out << '\n';
    return 0;
}
```

输出：

```text
due: 2026/12/26 and 2027/01/05
```

参数、返回值与易错点：
- `regex_replace` **不原地修改输入串**，务必接住返回值。
- 只需替换固定字面子串时别动用 `<regex>`，用 `std::string::find` 配合 `replace` 快得多。

#### 性能陷阱：`static const` 复用与灾难性回溯

- **编译正则极慢**：构造一次 `std::regex` 可能耗时数十微秒到数毫秒，在循环里反复构造会导致性能崩塌。**把固定模式声明为 `static const std::regex`**，编译一次反复复用。
- **灾难性回溯（ReDoS）**：libstdc++ 的 `std::regex` 基于回溯式 NFA，遇到嵌套量词如 `R"((a+)+$)"` 匹配 `"aaaaaaaaaaaaaaaaaaaa!"` 时耗时呈 $O(2^n)$ 指数爆炸甚至卡死。**生产环境接收用户自定义正则时，禁用 `std::regex`**，改用 RE2 或简单字符串解析。
- **简单场景不用正则**：判断前缀 后缀 用 C++20 `starts_with` `ends_with`；切分 CSV 或校验纯数字直接扫字符（`<cctype>`）。

---

### 8.4 `<bitset>`：编译期定长位集合

`std::bitset<N>` 把 `N` 个比特紧凑打包（通常是 `N / 8` 字节对齐到字长），既像定长布尔数组一样好读，又支持整组硬件级按位运算。注意 **`N` 必须是编译期常量**；运行时才决定长度用 `std::vector<uint8_t>` 或按位掩码。

#### `std::bitset<N>` 构造：整数、二进制串与默认清零

作用：创建定长位集合并支持从无符号整数或 `'0'` `'1'` 字符串初始化（`<bitset>`，`C++98` 起，`constexpr` 自 `C++11`）。

```cpp
#include <bitset>
#include <iostream>
#include <string>

int main() {
    std::bitset<8> b0;                      // 默认全 0: 00000000
    std::bitset<8> b1(42);                  // 从整数初始化: 00101010
    std::bitset<8> b2(std::string("10110")); // 高位补 0: 00010110

    std::cout << "b0 = " << b0 << '\n';
    std::cout << "b1 = " << b1 << '\n';
    std::cout << "b2 = " << b2 << '\n';
    return 0;
}
```

输出：

```text
b0 = 00000000
b1 = 00101010
b2 = 00010110
```

参数、返回值与易错点：
- **索引 0 是最低有效位（最右边一位）**！`b2` 字符串 `"10110"` 里 `b2[0]` 是 `0`，`b2[1]` 是 `1`，`b2[4]` 是 `1`。
- 字符串含非法字符（非 `'0'` `'1'`）会抛出 **`std::invalid_argument`**。

#### `set` `reset` `flip` `test` 与 `operator[]`：单比特修改与读取

作用：设置置 1、清零置 0、按位取反以及带越界检查或不检查的读取（`<bitset>`，`C++98` 起）。

```cpp
#include <bitset>
#include <iostream>

int main() {
    std::bitset<8> b;   // 00000000
    b.set(1);           // 第 1 位置 1 -> 00000010
    b.set(3, true);     // 第 3 位置 1 -> 00001010
    b.flip(0);          // 第 0 位取反 -> 00001011
    b.reset(3);         // 第 3 位清 0 -> 00000011

    // test(pos) 会做越界检查并抛 std::out_of_range；operator[] 不检查（越界 UB）
    std::cout << "b       = " << b << '\n';
    std::cout << "test(1) = " << std::boolalpha << b.test(1) << '\n';
    std::cout << "b[2]    = " << b[2] << '\n';
    b.flip();           // 无参 flip() 全部取反
    std::cout << "flipped = " << b << '\n';
    return 0;
}
```

输出（注意上一行 `std::boolalpha` 为持久状态，故 `b[2]` 打印为 `false`）：

```text
b       = 00000011
test(1) = true
b[2]    = false
flipped = 11111100
```

参数、返回值与易错点：
- `set()` `reset()` `flip()` **无参调用时作用于全部 `N` 位**，带下标时只改那一位。
- 返回的是代理引用 `std::bitset<N>::reference`，不是 `bool&`，因此不能写 `bool* p = &b[0];`。

#### `any` `all` `none` `count` `size`：整体状态查询

作用：快速统计 1 的个数或检查是否全 0 全 1（`<bitset>`，`all()` 为 `C++11`）。

```cpp
#include <bitset>
#include <iostream>

int main() {
    std::bitset<8> b("00101100");
    std::cout << std::boolalpha;
    std::cout << "any   = " << b.any() << '\n';   // 至少有一个 1
    std::cout << "all   = " << b.all() << '\n';   // 全部都是 1
    std::cout << "none  = " << b.none() << '\n';  // 全部都是 0
    std::cout << "count = " << b.count() << '\n'; // 1 的个数
    std::cout << "size  = " << b.size() << '\n';  // 编译期总位数 N
    return 0;
}
```

输出：

```text
any   = true
all   = false
none  = false
count = 3
size  = 8
```

参数、返回值与易错点：
- `count()` 底层常编译为 CPU 的 `popcnt` 指令，非常快，适合算法题集合计数与权限位掩码统计。

#### `to_ulong` `to_ullong` `to_string`：与整数和字符串互转

作用：导出为无符号整数或 `'0'` `'1'` 字符串（`<bitset>`，`to_ullong` 为 `C++11`）。

```cpp
#include <bitset>
#include <iostream>
#include <string>

int main() {
    std::bitset<8> b("00101010");
    unsigned long v1 = b.to_ulong();
    unsigned long long v2 = b.to_ullong();
    std::string s = b.to_string(); // 可选传自定义字符替代 '0' '1'

    std::cout << "ulong  = " << v1 << '\n';
    std::cout << "ullong = " << v2 << '\n';
    std::cout << "string = " << s << '\n';
    return 0;
}
```

输出：

```text
ulong  = 42
ullong = 42
string = 00101010
```

参数、返回值与易错点：
- **溢出抛异常**：如果 `bitset` 高于目标整数位宽的位置上有 `1`（例如 128 位 `bitset` 的第 70 位为 1），`to_ulong()` 和 `to_ullong()` 会抛出 **`std::overflow_error`**。

#### 按位运算符：`&` `|` `^` `~` `<<` `>>`

作用：直接对两个同长度 `bitset` 做集合交 并 异或 取反与移位运算（`<bitset>`，`C++98` 起）。

```cpp
#include <bitset>
#include <iostream>

int main() {
    std::bitset<8> a("00001100");
    std::bitset<8> b("00001010");

    std::cout << "a & b  = " << (a & b) << '\n';   // 交集
    std::cout << "a | b  = " << (a | b) << '\n';   // 并集
    std::cout << "a ^ b  = " << (a ^ b) << '\n';   // 对称差
    std::cout << "~a     = " << (~a) << '\n';      // 补集
    std::cout << "a << 2 = " << (a << 2) << '\n';  // 左移 2 位，低位补 0
    return 0;
}
```

输出：

```text
a & b  = 00001000
a | b  = 00001110
a ^ b  = 00000110
~a     = 11110011
a << 2 = 00110000
```

参数、返回值与易错点：
- 两个参与 `&` `|` `^` 的 `bitset` 模板参数 **`N` 必须完全相同**。
- 经典用法：用 `bitset` 加速 0-1 背包可达性 DP（`dp |= dp << weight`），一次批量转移几万个状态。

---

## 9. 进阶容器与任意类型擦除

### 9.1 `<forward_list>`（C++11）：极省内存的单向链表

`std::forward_list` 是为了“零额外开销替代 C 手写单链表”而设计的。每个节点只有一个 `next` 指针，**没有尾指针也没有长度计数器**。

#### 对比：`std::forward_list` vs `std::list`

| 维度 | `std::forward_list` | `std::list` |
| --- | --- | --- |
| 节点指针开销 | 每节点 1 个 `next` 指针 | 每节点 2 个指针 `prev` `next` |
| 迭代器类型 | 前向迭代器（只能 `++`） | 双向迭代器（`++` `--`） |
| `size()` 成员 | **没有**（需 `std::distance` 耗时 $O(n)$） | 有（$O(1)$） |
| `push_back` `back()` | **没有** | 有（$O(1)$） |
| 插删接口 | `insert_after` `erase_after`（需前驱） | `insert` `erase`（传目标位置） |
| 适用场景 | 内存敏感 头插为主 哈希桶底层链 | 需双向遍历或尾插删除 |

#### `push_front` `pop_front` `emplace_front`：头部增删

作用：在单链表头部以 $O(1)$ 原地构造 插入或弹出元素（`<forward_list>`，`C++11`）。

```cpp
#include <forward_list>
#include <iostream>

int main() {
    std::forward_list<int> fl{20, 30};
    fl.push_front(10);      // 头部插入 10
    fl.emplace_front(5);    // 头部原地构造 5
    fl.pop_front();         // 弹出头部 5

    for (int x : fl) std::cout << x << ' ';
    std::cout << '\n';
    return 0;
}
```

输出：

```text
10 20 30
```

参数、返回值与易错点：
- **没有 `push_back` 和 `size()`**，如果发现自己频繁需要尾插或查长度，直接换 `std::vector` 或 `std::list`。
- 对空表调用 `pop_front()` 或 `front()` 是未定义行为。

#### `before_begin` `insert_after` `erase_after`：前驱定位插删

作用：用虚头哨兵 `before_begin()` 配合 `*_after` 在任意位置之后以 $O(1)$ 插入或删除节点（`<forward_list>`，`C++11`）。

```cpp
#include <forward_list>
#include <iostream>

int main() {
    std::forward_list<int> fl{20, 30};
    // before_begin() 指向首元素之前的虚拟哨兵位置，绝对不能解引用！
    auto prev = fl.before_begin();
    prev = fl.insert_after(prev, 10); // 在哨兵后插 10 -> {10, 20, 30}，返回指向 10 的迭代器
    fl.erase_after(prev);             // 删掉 10 后面的 20 -> {10, 30}

    for (int x : fl) std::cout << x << ' ';
    std::cout << '\n';
    return 0;
}
```

输出：

```text
10 30
```

参数、返回值与易错点：
- 为什么是 `insert_after` 而不是 `insert`？因为单链表没有 `prev` 指针，不知道前驱就无法改写前驱的 `next`。
- **`before_begin()` 绝不能解引用**，也不能传给 `++` 以外的普通取值操作。

#### `splice_after`：零拷贝搬运节点

作用：直接重连节点指针，把另一条 `forward_list` 的节点以 $O(1)$（搬单个或整表）移入当前链表（`<forward_list>`，`C++11`）。

```cpp
#include <forward_list>
#include <iostream>

int main() {
    std::forward_list<int> a{1, 4};
    std::forward_list<int> b{2, 3};

    // 把 b 里的全部节点（不拷贝不分配内存）接在 a 首元素 1 后面
    a.splice_after(a.begin(), b);

    std::cout << "a:";
    for (int x : a) std::cout << ' ' << x;
    std::cout << "\nb empty? " << std::boolalpha << b.empty() << '\n';
    return 0;
}
```

输出：

```text
a: 1 2 3 4
b empty? true
```

参数、返回值与易错点：
- 搬运后源链表 `b` 变为空，原有指向被搬节点的指针和迭代器依然有效。

#### `remove_if` `sort` `unique` `merge`：链表专属成员算法

作用：提供只重连指针不搬数据的排序 去重 归并与条件删除（`<forward_list>`，`C++11`；C++20 中 `remove_if` 与 `unique` 返回被删节点个数）。

```cpp
#include <forward_list>
#include <iostream>

int main() {
    std::forward_list<int> fl{3, 1, 2, 2, 4, 1};
    fl.sort();                                     // 不能用 std::sort（需随机访问迭代器）
    fl.unique();                                   // 删除相邻重复 -> {1, 2, 3, 4}
    fl.remove_if([](int x) { return x % 2 == 0; }); // 删偶数 -> {1, 3}

    std::forward_list<int> other{2, 5};
    fl.merge(other); // 归并两条已升序链表 -> {1, 2, 3, 5}，other 变空

    for (int x : fl) std::cout << x << ' ';
    std::cout << '\n';
    return 0;
}
```

输出：

```text
1 2 3 5
```

参数、返回值与易错点：
- `std::sort` 不支持 `forward_list` 也不支持 `list`，必须调用**成员函数 `sort()`**。
- `unique()` 只删除**相邻**重复，通常先 `sort()` 再 `unique()`；`merge()` 要求两条链表都已按相同比较器有序。

---

### 9.2 `<any>`（C++17）：类型安全的单值任意容器

`std::any` 可以保存**任意可拷贝构造类型**的单个值（类似类型安全的 `void*`），适合配置字典 插件消息等“类型集合不固定”的场景。

#### 构造 `emplace` `reset` `has_value` `type`：管理动态类型值

作用：存入 原地构造 清空并运行时查询当前存放的动态类型信息（`<any>`，`C++17`）。

```cpp
#include <any>
#include <iostream>
#include <string>

int main() {
    std::any box; // 默认为空
    std::cout << std::boolalpha << "empty? " << !box.has_value() << '\n';

    box = 42;                         // 存入 int
    box.emplace<std::string>("hello"); // 原地构造 std::string，避免临时对象
    std::cout << "has_value = " << box.has_value() << '\n';
    std::cout << "is string = " << (box.type() == typeid(std::string)) << '\n';

    box.reset(); // 析构内部对象，回到空状态
    std::cout << "after reset = " << box.has_value() << '\n';
    return 0;
}
```

输出：

```text
empty? true
has_value = true
is string = true
after reset = false
```

参数、返回值与易错点：
- `std::any` 要求存入的类型必须**可拷贝构造**，因此不能直接存 `std::unique_ptr`。
- 内部通常带有**小对象优化（SBO）**，小对象（如 `int` 小结构体）不触发堆分配，大对象自动分配到堆上。
- `box.type()` 返回 `const std::type_info&`，空状态下为 `typeid(void)`。

#### `std::any_cast`：值版抛异常 vs 指针版返回 `nullptr`

作用：安全取出 `std::any` 内部存放的精确类型值（`<any>`，`C++17`）。

```cpp
#include <any>
#include <iostream>
#include <string>

int main() {
    std::any box = std::string("cpp");

    // 推荐指针版：传入 &box，类型不匹配或为空时返回 nullptr，不抛异常
    if (auto* s = std::any_cast<std::string>(&box)) {
        *s += "20"; // 可原地修改
    }
    if (auto* bad = std::any_cast<int>(&box)) {
        std::cout << *bad << '\n';
    } else {
        std::cout << "not int (nullptr)\n";
    }

    // 值版：类型不匹配时抛出 std::bad_any_cast
    try {
        std::cout << "value = " << std::any_cast<std::string>(box) << '\n';
        (void)std::any_cast<double>(box); // 触发异常
    } catch (const std::bad_any_cast& e) {
        std::cout << "caught bad_any_cast: " << e.what() << '\n';
    }
    return 0;
}
```

输出：

```text
not int (nullptr)
value = cpp20
caught bad_any_cast: bad any_cast
```

参数、返回值与易错点：
- **精确类型匹配**：存进去的是 `int`，用 `std::any_cast<long>(box)` 或 `std::any_cast<double>(box)` 都会失败（不做隐式数值转换）。
- 字符串字面量 `std::any a = "hi";` 存进去的实际类型是 **`const char*`**，不是 `std::string`！

#### 选型对比：`std::any` vs `std::variant` vs `void*`

| 维度 | `std::any`（C++17） | `std::variant`（C++17） | `void*`（C 风格） |
| --- | --- | --- | --- |
| 候选类型集合 | 开放（运行时任意类型） | 封闭（编译期列出全部） | 开放（无类型记录） |
| 类型安全 | 安全（运行时 RTTI 核验） | 最安全（编译期穷尽检查） | 不安全（错转直接 UB） |
| 内存分配 | 大对象堆分配 小对象 SBO | 始终无堆分配（栈上内联） | 手动管理 |
| 推荐优先级 | 仅在类型集合完全开放时用 | **类型集合已知时首选** | 仅限 C API 互操作 |

---

## 10. C++20 现代核心库

### 10.1 `<ranges>`（C++20）：惰性视图管道与范围算法

`<ranges>` 让算法可以直接接收容器（不必重复写 `v.begin(), v.end()`），并提供**零分配 惰性求值**的视图适配器管道 `|`。

#### `views::filter` 与 `views::transform`：惰性过滤与映射管道

作用：用管道符 `|` 把过滤和变换串联起来，**不产生中间 `std::vector`**，仅在遍历时按需计算（`<ranges>`，`C++20`）。

```cpp
#include <iostream>
#include <ranges>
#include <vector>

int main() {
    std::vector<int> nums{1, 2, 3, 4, 5, 6};

    // 管道组合本身是 O(1) 构造，此时一行元素运算都还没发生
    auto pipeline = nums
        | std::views::filter([](int x) { return x % 2 == 0; })
        | std::views::transform([](int x) { return x * x; });

    for (int v : pipeline) {
        std::cout << v << ' ';
    }
    std::cout << '\n';
    return 0;
}
```

输出：

```text
4 16 36
```

参数、返回值与易错点：
- 视图是**非拥有借用对象**，原容器 `nums` 销毁后继续遍历视图属于悬垂未定义行为。
- `filter` 会缓存 `begin()` 位置以保持均摊 $O(1)$，因此很多 `filter` 视图**不是 `const` 可迭代的**（传参给 `auto&&` 或按值传递，不要盲写 `const auto&`）。

#### `views::take` `views::drop` `views::reverse`：截取、跳过与反转

作用：按数量截取前 N 项、跳过前 N 项或反向遍历（`<ranges>`，`C++20`）。

```cpp
#include <iostream>
#include <ranges>
#include <vector>

int main() {
    std::vector<int> v{10, 20, 30, 40, 50};

    // 反转后跳过第 1 个（50），再取前 3 个：40 30 20
    auto view = v | std::views::reverse | std::views::drop(1) | std::views::take(3);
    for (int x : view) {
        std::cout << x << ' ';
    }
    std::cout << '\n';
    return 0;
}
```

输出：

```text
40 30 20
```

参数、返回值与易错点：
- `take(n)` `drop(n)` 遇到 `n > 元素总数` 时**安全截断或返回空视图**，不会越界崩溃。
- `reverse` 要求底层是**双向范围**（如 `vector` `list` `map`），`forward_list` 编译报错。

#### `views::keys` `views::values`：提取键值视图

作用：直接遍历 `std::map` `std::unordered_map` 或 `pair` 数组中的第 0 项（键）或第 1 项（值）（`<ranges>`，`C++20`）。

```cpp
#include <iostream>
#include <map>
#include <ranges>
#include <string>

int main() {
    std::map<std::string, int> scores{{"alice", 95}, {"bob", 88}};

    std::cout << "keys:";
    for (const auto& k : std::views::keys(scores)) std::cout << ' ' << k;
    std::cout << "\nvalues:";
    for (int v : std::views::values(scores)) std::cout << ' ' << v;
    std::cout << '\n';
    return 0;
}
```

输出：

```text
keys: alice bob
values: 95 88
```

参数、返回值与易错点：
- 支持直接调用 `std::views::values(scores)`，也支持管道写法 `scores | std::views::values`。
- 实际底层是 `std::views::elements<0>` 和 `elements<1>` 的别名，同样适用于 `std::tuple` 序列。

#### `views::iota`：惰性整数序列生成器

作用：生成左闭右开连续整数序列 `[start, bound)` 或无限序列 `[start, ∞)`（`<ranges>`，`C++20`）。

```cpp
#include <iostream>
#include <ranges>

int main() {
    // 有界序列 [1, 5)
    for (int i : std::views::iota(1, 5)) {
        std::cout << i << ' ';
    }
    std::cout << "| ";

    // 无界序列必须搭配 take 截断，否则死循环
    for (int i : std::views::iota(10) | std::views::take(3)) {
        std::cout << i << ' ';
    }
    std::cout << '\n';
    return 0;
}
```

输出：

```text
1 2 3 4 | 10 11 12
```

参数、返回值与易错点：
- `views::iota(1, 5)` **不包含 `5`**（左闭右开）。
- 零额外内存占用，常配合 `filter` `transform` 替代手写计数循环。

#### `ranges::sort` `find` `count` `copy`：直接传容器的范围算法

作用：`<algorithm>` 中对应算法的现代版本，直接接收整个容器并受 Concepts 约束（`<algorithm>` `<ranges>`，`C++20`）。

```cpp
#include <algorithm>
#include <iostream>
#include <iterator>
#include <ranges>
#include <vector>

int main() {
    std::vector<int> v{4, 1, 3, 2, 3};
    std::ranges::sort(v); // 不再写 v.begin(), v.end()

    auto it = std::ranges::find(v, 3);
    auto cnt = std::ranges::count(v, 3);

    std::vector<int> out;
    std::ranges::copy(v, std::back_inserter(out));

    std::cout << "found idx=" << (it - v.begin()) << " count=" << cnt
              << " out_size=" << out.size() << '\n';
    return 0;
}
```

输出：

```text
found idx=2 count=2 out_size=5
```

参数、返回值与易错点：
- `std::ranges::sort` 要求随机访问范围，报错信息比旧版 `std::sort` 清晰得多。
- 别与旧的 `std::sort` 混用命名空间导致歧义；习惯上统一用 `std::ranges::` 前缀。

#### 投影参数（Projection）：免写简单 Lambda

作用：绝大多数 `std::ranges::` 算法接受一个**投影 callable**，把元素先映射到比较键（如成员指针 `&Item::price`），省去手写繁琐比较 lambda（`<algorithm>` `<ranges>`，`C++20`）。

```cpp
#include <algorithm>
#include <functional>
#include <iostream>
#include <ranges>
#include <string>
#include <vector>

struct Item {
    std::string name;
    int price;
};

int main() {
    std::vector<Item> items{{"pen", 5}, {"book", 40}, {"bag", 25}};

    // 参数依次为：范围 比较器（默认 less） 投影（直接传成员指针）
    std::ranges::sort(items, std::ranges::less{}, &Item::price);

    for (const auto& it : items) {
        std::cout << it.name << ':' << it.price << ' ';
    }
    std::cout << '\n';

    // find 也支持投影：按字段直接查对象
    auto found = std::ranges::find(items, 25, &Item::price);
    if (found != items.end()) {
        std::cout << "price 25 is " << found->name << '\n';
    }
    return 0;
}
```

输出：

```text
pen:5 bag:25 book:40 
price 25 is bag
```

参数、返回值与易错点：
- 投影参数永远放在**比较器之后**；若只想按默认升序并加投影，比较器传 `{}`（默认 `std::ranges::less{}`）即可。

#### `ranges::dangling`：临时右值容器的悬垂防线

作用：当把一个**即将销毁的临时容器**传给 `std::ranges::find` 等返回迭代器的算法时，返回类型会变成 `std::ranges::dangling` 占位类型，在编译期拦截悬垂解引用（`<ranges>`，`C++20`）。

```cpp
#include <algorithm>
#include <iostream>
#include <ranges>
#include <type_traits>
#include <vector>

std::vector<int> make_vec() { return {1, 2, 3}; }

int main() {
    // 危险写法：make_vec() 是临时右值，函数返回后立刻析构
    // 旧版 std::find 会返回悬垂迭代器，解引用直接 UB；
    // ranges::find 返回 std::ranges::dangling，直接 *it 会编译报错！
    auto bad_it = std::ranges::find(make_vec(), 2);
    static_assert(std::is_same_v<decltype(bad_it), std::ranges::dangling>);

    // 正确写法：先存具名变量再查找
    auto v = make_vec();
    auto good_it = std::ranges::find(v, 2);
    if (good_it != v.end()) {
        std::cout << "safe value = " << *good_it << '\n';
    }
    return 0;
}
```

输出：

```text
safe value = 2
```

参数、返回值与易错点：
- 对于非拥有视图（如 `std::string_view` `std::span`），标准标记为 `borrowed_range`，即使传临时视图也不会触发 `dangling`。

#### `transform | filter` 重复求值陷阱

作用：理解管道顺序对性能的影响。把 `transform` 放在 `filter` **前面**时，`filter` 会先算一次变换值用于判断谓词，随后解引用结果元素时**又会再算一次**。

```cpp
#include <iostream>
#include <ranges>
#include <vector>

int main() {
    std::vector<int> nums{1, 2, 3, 4};
    int calls_tf = 0;
    int calls_ft = 0;

    // 顺序 A：先 transform 再 filter（每个命中元素会被变换函数调用两次！）
    auto tf = nums
        | std::views::transform([&](int x) { ++calls_tf; return x * 10; })
        | std::views::filter([](int y) { return y >= 30; });
    for (int v : tf) (void)v;

    // 顺序 B：先 filter 再 transform（命中元素只变换一次）
    auto ft = nums
        | std::views::filter([](int x) { return x * 10 >= 30; })
        | std::views::transform([&](int x) { ++calls_ft; return x * 10; });
    for (int v : ft) (void)v;

    std::cout << "transform|filter calls = " << calls_tf << '\n';
    std::cout << "filter|transform calls = " << calls_ft << '\n';
    return 0;
}
```

输出：

```text
transform|filter calls = 6
filter|transform calls = 2
```

参数、返回值与易错点：
- 牢记口诀：**先 `filter` 筛掉无关数据，再 `transform` 做重计算**。

---

### 10.2 `<concepts>`（C++20）：编译期约束与概念

`<concepts>` 用可读的名字替代晦涩的 `std::enable_if` SFINAE 模板报错，让泛型函数在调用点就精准告诉读者“为什么这个类型不满足要求”。

#### `std::same_as` 与 `std::convertible_to`：精确相同 vs 隐式可转

作用：在编译期区分“类型完全一致”与“能隐式转换到目标类型”（`<concepts>`，`C++20`）。

```cpp
#include <concepts>
#include <iostream>
#include <string>

template <typename T>
    requires std::convertible_to<T, std::string>
void log_msg(T&& msg) {
    std::string s(std::forward<T>(msg));
    std::cout << s << '\n';
}

int main() {
    static_assert(std::same_as<int, int>);
    static_assert(!std::same_as<int, long>);          // 严格相等：int 与 long 不同
    static_assert(std::convertible_to<int, double>);  // 允许隐式转换
    static_assert(std::convertible_to<const char*, std::string>);

    log_msg("hello concepts");
    return 0;
}
```

输出：

```text
hello concepts
```

参数、返回值与易错点：
- `std::same_as<A, B>` **不去掉 `const` 和引用**（`int` 与 `const int&` 不满足 `same_as`），需要忽略修饰时配合 `std::remove_cvref_t<T>`。

#### `std::derived_from`：公有继承约束

作用：检查 `Derived` 是否公有且无歧义地继承自 `Base`（`<concepts>`，`C++20`）。

```cpp
#include <concepts>
#include <iostream>

struct Shape { virtual ~Shape() = default; };
struct Circle : Shape {};
struct SecretCircle : private Shape {};

template <std::derived_from<Shape> T>
void register_shape(const T&) {
    std::cout << "shape registered\n";
}

int main() {
    static_assert(std::derived_from<Circle, Shape>);
    // 与 std::is_base_of_v 不同：private 继承不满足 derived_from！
    static_assert(!std::derived_from<SecretCircle, Shape>);

    Circle c;
    register_shape(c);
    return 0;
}
```

输出：

```text
shape registered
```

参数、返回值与易错点：
- 与 `<type_traits>` 的 `std::is_base_of_v` 相比，`std::derived_from` 额外要求继承是 **`public` 且无歧义**的，更贴近面向对象语义。

#### `integral` `signed_integral` `unsigned_integral` `floating_point`：数值类别约束

作用：直接把模板参数限制在整数 有符号整数 无符号整数或浮点族（`<concepts>`，`C++20`）。

```cpp
#include <concepts>
#include <iostream>

template <std::integral T>
T double_exact(T x) { return x * 2; }

template <std::floating_point T>
T half_float(T x) { return x / 2; }

int main() {
    static_assert(std::signed_integral<int>);
    static_assert(std::unsigned_integral<unsigned int>);
    static_assert(!std::floating_point<int>);

    std::cout << double_exact(21) << ' ' << half_float(7.0) << '\n';
    return 0;
}
```

输出：

```text
42 3.5
```

参数、返回值与易错点：
- **`bool` 和 `char` 也满足 `std::integral`**！若只希望接受真正的数学整数，需自己排除 `bool`。

#### `std::invocable` 与 `std::predicate`：可调用与布尔谓词约束

作用：检查某个函数对象能否以指定参数列表调用（`predicate` 还额外要求返回值可转为 `bool`）（`<concepts>`，`C++20`）。

```cpp
#include <concepts>
#include <iostream>
#include <vector>

template <typename Pred>
    requires std::predicate<Pred, int>
int count_match(const std::vector<int>& v, Pred p) {
    int c = 0;
    for (int x : v) if (p(x)) ++c;
    return c;
}

int main() {
    auto is_big = [](int x) { return x > 10; };
    static_assert(std::invocable<decltype(is_big), int>);
    static_assert(std::predicate<decltype(is_big), int>);

    std::vector<int> data{5, 12, 8, 30};
    std::cout << count_match(data, is_big) << '\n';
    return 0;
}
```

输出：

```text
2
```

参数、返回值与易错点：
- 传入普通返回 `void` 的函数给 `std::predicate` 会直接触发清晰的编译期约束失败报错。

#### 自定义 `concept` 与 `requires` 表达式

作用：把常用接口能力（如“支持 `size()` 且返回值可转为 `size_t`”）封装为可复用概念，并支持简写语法 `void f(MyConcept auto x)`（`<concepts>`，`C++20`）。

```cpp
#include <concepts>
#include <cstddef>
#include <iostream>
#include <string>
#include <vector>

// 定义概念：要求类型 T 拥有 .size() 方法且返回值可转换为 std::size_t
template <typename T>
concept HasSize = requires(const T& x) {
    { x.size() } -> std::convertible_to<std::size_t>;
};

// C++20 简写函数模板语法（abbreviated function template）
void print_size(const HasSize auto& c) {
    std::cout << "size = " << c.size() << '\n';
}

int main() {
    std::vector<int> v{1, 2, 3};
    std::string s = "hello";
    print_size(v);
    print_size(s);
    // print_size(42); // 若取消注释，编译器会明确提示 int 不满足 HasSize
    return 0;
}
```

输出：

```text
size = 3
size = 5
```

参数、返回值与易错点：
- `requires` 花括号内的表达式**只做编译期类型检查，绝不真正求值**。
- 当两个重载都满足各自 concept 时，编译器会按**更严格的子约束关系（subsumption）**自动挑选更特化的那个重载。

---

### 10.3 `<compare>`（C++20）：三路比较与太空船运算符

`<compare>` 引入太空船运算符 `<=>`，让你只需定义一次比较逻辑，编译器就能自动补齐 `==` `!=` `<` `<=` `>` `>=` 全部六种运算符。

#### `strong_ordering` `weak_ordering` `partial_ordering`：三种序强度

作用：在返回类型上明确表达两个对象比较后的数学序语义（`<compare>`，`C++20`）。

| 返回类型 | 典型例子 | 含义与取值 |
| --- | --- | --- |
| `std::strong_ordering` | `int` `std::string` | `equal` 表示完全不可区分（可互换）；`less` `equal` `greater` |
| `std::weak_ordering` | 忽略大小写的字符串 | `equivalent` 表示排序等价但内容可能不同（如 `"Ab"` 与 `"aB"`） |
| `std::partial_ordering` | `double`（含 `NaN`） | 可能**不可比较**，多出第四个取值 `unordered` |

```cpp
#include <compare>
#include <iostream>
#include <limits>

int main() {
    int a = 3, b = 5;
    std::strong_ordering r1 = (a <=> b);
    std::cout << std::boolalpha << "3 < 5 ? " << (r1 < 0) << '\n';

    double nan_v = std::numeric_limits<double>::quiet_NaN();
    std::partial_ordering r2 = (nan_v <=> 1.0);
    std::cout << "nan unordered? " << (r2 == std::partial_ordering::unordered) << '\n';
    return 0;
}
```

输出：

```text
3 < 5 ? true
nan unordered? true
```

参数、返回值与易错点：
- **比较结果永远和字面量 `0` 比较**（如 `r < 0` `r == 0`），不要试图和 `1` `-1` 比较或转为 `int`。

#### `operator<=> = default`：一行自动生成全部六种比较运算符

作用：编译器按成员声明顺序逐字段做字典序比较，并同时隐式生成 `operator==` `!=` `<` `<=` `>` `>=`（`<compare>`，`C++20`）。

```cpp
#include <compare>
#include <iostream>
#include <string>

struct Version {
    int major;
    int minor;
    int patch;

    // 这一行同时自动生成 == != < <= > >= 六个运算符！
    auto operator<=>(const Version&) const = default;
};

int main() {
    Version v1{1, 10, 0};
    Version v2{1, 9, 5};
    std::cout << std::boolalpha;
    std::cout << "v1 >  v2 : " << (v1 > v2) << '\n';
    std::cout << "v1 == v2 : " << (v1 == v2) << '\n';
    std::cout << "v1 != v2 : " << (v1 != v2) << '\n';
    return 0;
}
```

输出：

```text
v1 >  v2 : true
v1 == v2 : false
v1 != v2 : true
```

参数、返回值与易错点：
- **大坑（手写 `<=>` 不会自动生成 `==`）**：只有写成 **`= default`** 时，编译器才会顺带生成 `operator==`。如果手写了自定义 `operator<=>`，必须**另外手动提供 `operator==`**（编译器会自动由 `==` 补全 `!=`）。
- 成员中包含 `double` 时，`auto operator<=> = default` 会自动推导为 `std::partial_ordering`。

#### 自定义 `operator<=>`：按业务优先级比较

作用：当比较逻辑不同于成员默认字典序（例如跳过内部缓存字段、或反向排序）时手动编写（`<compare>`，`C++20`）。

```cpp
#include <compare>
#include <iostream>
#include <string>

struct Task {
    int priority;       // 数值越大优先级越高
    std::string label;
    int cache_id = 0;   // 不参与逻辑比较

    // 手写 <=> 时，必须显式写 ==（否则 a == b 编译失败）
    bool operator==(const Task& other) const {
        return priority == other.priority && label == other.label;
    }
    std::strong_ordering operator<=>(const Task& other) const {
        if (auto cmp = priority <=> other.priority; cmp != 0) return cmp;
        return label <=> other.label;
    }
};

int main() {
    Task t1{2, "io", 101};
    Task t2{2, "io", 999};
    Task t3{5, "net", 102};

    std::cout << std::boolalpha;
    std::cout << "t1 == t2 : " << (t1 == t2) << '\n'; // 忽略 cache_id
    std::cout << "t3 >  t1 : " << (t3 > t1) << '\n';
    return 0;
}
```

输出：

```text
t1 == t2 : true
t3 >  t1 : true
```

参数、返回值与易错点：
- C++20 规定：定义了 `a == b` 后，`b == a` 和 `a != b` 会由编译器自动重写匹配，不要再手写一堆重复对称重载。

---

### 10.4 `<source_location>`（C++20）：零宏源码位置信息

`<source_location>` 用标准库类型彻底取代旧的 `__FILE__` `__LINE__` `__func__` 预处理器宏，让你不必再为了自动抓调用点行号而写危险的多行宏。

#### `current()` 与五大字段：现代日志函数写法

作用：作为默认参数放在函数签名中时，自动捕获**调用者所在的文件 行 列与函数名**（`<source_location>`，`C++20`）。

```cpp
#include <iostream>
#include <source_location>
#include <string_view>

// 关键技巧：把 loc 作为默认实参，它会在“调用点”求值，而不是在函数定义内部求值！
void log_info(std::string_view msg,
              const std::source_location loc = std::source_location::current()) {
    std::cout << loc.file_name() << ':' << loc.line() << ':' << loc.column()
              << " [" << loc.function_name() << "] " << msg << '\n';
}

int main() {
    log_info("server started");
    return 0;
}
```

输出（文件名路径与函数签名格式因编译器与路径而异）：

```text
.../test.cpp:13:13 [int main()] server started
```

参数、返回值与易错点：
- **千万别把 `current()` 写在函数体第一行**，否则永远打印日志函数自己的行号，必须写成**默认形参**。
- `file_name()` 和 `function_name()` 返回 `const char*`（静态生命周期），`line()` 和 `column()` 返回 `std::uint_least32_t`。
- 兼容要求：GCC 11+、Clang 16+、MSVC 19.29+。

---

## 11. C++20 进阶并发协作与同步原语

本节代码在 Linux GCC 下编译需加 `-pthread` 参数（Windows MinGW GCC 13.1 同理或内置 pthread 线程库）。

### 11.1 `<stop_token>`（C++20）：线程协作式取消机制

`<stop_token>` 为线程取消提供了标准的“发起端 只读观察端 回调端”三件套，彻底告别手写裸 `std::atomic<bool> stop_flag`。

#### `std::stop_source` `std::stop_token` 与 `request_stop` `stop_requested`

作用：由 `stop_source` 发出停止信号，持有 `stop_token` 的工作线程安全轮询是否被请求停止（`<stop_token>`，`C++20`）。

```cpp
#include <chrono>
#include <iostream>
#include <stop_token>
#include <thread>

int main() {
    using namespace std::chrono_literals;
    std::stop_source src;
    std::stop_token tok = src.get_token(); // 获取只读令牌（可拷贝传给多个线程）

    std::thread worker([tok]() {
        int ticks = 0;
        while (!tok.stop_requested()) {
            ++ticks;
            std::this_thread::sleep_for(5ms);
        }
        std::cout << "worker stopped gracefully, ticks >= 1: "
                  << std::boolalpha << (ticks >= 1) << '\n';
    });

    std::this_thread::sleep_for(20ms);
    src.request_stop(); // 向所有关联 token 广播停止请求（幂等，重复调用安全）
    worker.join();
    return 0;
}
```

输出：

```text
worker stopped gracefully, ticks >= 1: true
```

参数、返回值与易错点：
- **协作式而非强制抢占**：`request_stop()` 不会杀掉线程，线程必须自己检查 `stop_requested()` 或在阻塞原语上响应停止。
- `stop_source` 内部引用计数共享状态，跨线程拷贝安全且无锁读取 `stop_requested()`。

#### `std::stop_callback`：取消瞬间触发清理或唤醒

作用：向 `stop_token` 注册一个 RAII 回调，一旦 `request_stop()` 被调用，立即触发该回调（例如关闭 socket 或唤醒阻塞等待）（`<stop_token>`，`C++20`）。

```cpp
#include <iostream>
#include <stop_token>

int main() {
    std::stop_source src;
    std::stop_token tok = src.get_token();

    // RAII 对象：析构时自动注销回调；若注册前已停止，则会当场立刻同步执行！
    std::stop_callback cb(tok, []() {
        std::cout << "stop_callback triggered!\n";
    });

    std::cout << "before request_stop\n";
    src.request_stop(); // 触发上面的回调
    std::cout << "after request_stop\n";
    return 0;
}
```

输出：

```text
before request_stop
stop_callback triggered!
after request_stop
```

参数、返回值与易错点：
- 若在 `stop_callback` **构造函数执行时** `request_stop()` 已经发生，回调会在构造线程上**立即同步执行**。
- `cb` 对象离开作用域析构时，会保证正在其他线程执行的回调结束后才返回，避免悬垂访问。

#### 与 `std::jthread` 协作取消

作用：`std::jthread` 内置 `std::stop_source`，线程函数首个参数声明为 `std::stop_token` 时自动注入（`<thread>` `<stop_token>`，`C++20`）。

```cpp
#include <chrono>
#include <iostream>
#include <stop_token>
#include <thread>

int main() {
    using namespace std::chrono_literals;
    {
        std::jthread t([](std::stop_token st) {
            while (!st.stop_requested()) {
                std::this_thread::sleep_for(5ms);
            }
            std::cout << "jthread exited cleanly\n";
        });
        std::this_thread::sleep_for(15ms);
        // 即使不手动调 t.request_stop()，离开作用域析构时也会自动：
        // 1) 调用 request_stop()；2) 调用 join()
    }
    std::cout << "scope closed\n";
    return 0;
}
```

输出：

```text
jthread exited cleanly
scope closed
```

参数、返回值与易错点：
- 若线程阻塞在 `std::condition_variable` 上，可改用 C++20 **`std::condition_variable_any::wait(lock, st, pred)`**，这样 `request_stop()` 会自动唤醒等待中的线程。

---

### 11.2 `<semaphore>`（C++20）：计数与二元信号量

信号量用于控制**同时访问某资源的许可数量**（限流 并发槽位）或做**跨线程事件通知**。

#### `counting_semaphore` 与 `binary_semaphore`：`acquire` `release` `try_acquire`

作用：`acquire()` 申请许可（计数减 1，若为 0 则阻塞）；`release()` 归还许可（计数加 1 并唤醒等待者）；`binary_semaphore` 即最大计数为 1 的特例（`<semaphore>`，`C++20`）。

```cpp
#include <chrono>
#include <iostream>
#include <semaphore>
#include <thread>

int main() {
    using namespace std::chrono_literals;
    // 初始许可为 0：用于线程间“准备就绪 -> 开始执行”的发令信号
    std::binary_semaphore ready(0);
    int payload = 0;

    std::thread worker([&]() {
        ready.acquire(); // 阻塞直到主线程 release()
        std::cout << "worker got payload = " << payload << '\n';
    });

    payload = 99;
    ready.release(); // 释放 1 个许可并建立 happens-before 内存同步
    worker.join();

    // 计数信号量：最多允许 2 个并发槽位
    std::counting_semaphore<4> pool(2);
    bool g1 = pool.try_acquire();                    // 立即成功（剩 1）
    bool g2 = pool.try_acquire_for(5ms);             // 立即成功（剩 0）
    bool g3 = pool.try_acquire_for(5ms);             // 超时失败（false）
    pool.release(2);                                 // 可一次归还多个许可
    std::cout << std::boolalpha << g1 << ' ' << g2 << ' ' << g3 << '\n';
    return 0;
}
```

输出：

```text
worker got payload = 99
true true false
```

参数、返回值与易错点：
- **与 `std::mutex` 的核心区别**：`mutex` 必须由加锁的同一个线程解锁；而信号量**允许 A 线程 `acquire()`、B 线程 `release()`**，因此既能限流又能发信号。
- `counting_semaphore<LeastMaxValue>` 中模板参数表示保证能容纳的最大计数，默认值随实现而定，建议显式写出上限。

---

### 11.3 `<latch>`（C++20）：一次性线程门闩

`std::latch` 是**倒计时门闩**（只减不增，计数归零后永久放行，**不可重置复用**）。

#### `count_down` `wait` `arrive_and_wait` 与 `try_wait`

作用：让多个线程等待某一组初始化任务全部完成（“集齐 N 个到达信号再一起放行”）（`<latch>`，`C++20`）。

```cpp
#include <iostream>
#include <latch>
#include <thread>
#include <vector>

int main() {
    constexpr int kWorkers = 3;
    std::latch done(kWorkers); // 初始计数 3，归零后永久打开

    std::vector<std::jthread> workers;
    for (int i = 0; i < kWorkers; ++i) {
        workers.emplace_back([&done, i]() {
            (void)i;
            done.count_down(); // 计数减 1，不阻塞自己
        });
    }

    done.wait(); // 主线程阻塞直到 3 个工人全部 count_down
    std::cout << "all done, try_wait = " << std::boolalpha << done.try_wait() << '\n';
    return 0;
}
```

输出：

```text
all done, try_wait = true
```

参数、返回值与易错点：
- `arrive_and_wait()` 等价于先 `count_down()` 再立刻 `wait()`（适合所有参与线程互相等齐再开跑）。
- **不可重置**：第二轮同步必须新建一个 `std::latch`，或者改用下面可复用的 `std::barrier`。

---

### 11.4 `<barrier>`（C++20）：可循环复用屏障

`std::barrier` 用于**分阶段并行计算**（例如每轮模拟所有线程算完后统一汇合进入下一轮），归零后自动重置并可选触发一次**阶段完成回调**。

#### `std::barrier`：`arrive_and_wait` 与完成回调

作用：每阶段凑齐所有参与线程后执行一次完成回调，随后自动把计数重置并同时放行全部线程进入下一阶段（`<barrier>`，`C++20`）。

```cpp
#include <barrier>
#include <iostream>
#include <thread>
#include <vector>

int main() {
    constexpr int kThreads = 2;
    int phase = 0;

    // 完成回调必须标为 noexcept！每轮最后一个到达的线程会执行它一次，然后再放行所有线程
    std::barrier sync_point(kThreads, [&phase]() noexcept {
        ++phase;
        std::cout << "--- phase " << phase << " complete ---\n";
    });

    std::vector<std::jthread> threads;
    for (int i = 0; i < kThreads; ++i) {
        threads.emplace_back([&sync_point]() {
            sync_point.arrive_and_wait(); // 第 1 轮汇合
            sync_point.arrive_and_wait(); // 自动复用，第 2 轮汇合
        });
    }
    return 0;
}
```

输出：

```text
--- phase 1 complete ---
--- phase 2 complete ---
```

参数、返回值与易错点：
- **完成回调要求 `noexcept`**：若回调里抛出异常，程序直接 `std::terminate()`。
- 如果某个线程中途提前退出不再参与后续轮次，调用 `arrive_and_drop()`，可同时减少后续阶段的期望线程数，防止剩余线程永久死等。

#### 选型对比：`semaphore` vs `latch` vs `barrier` vs `condition_variable`

| 原语 | 是否可复用 | 跨线程释放 | 典型场景 |
| --- | --- | --- | --- |
| `std::counting_semaphore` | 是（动态增减） | 允许 | 并发限流 连接池 槽位控制 |
| `std::latch` | 否（一次性） | 允许（任意调 `count_down`） | 启动发令 等待一组任务全部完成 |
| `std::barrier` | 是（自动重置） | 仅参与者到达 | 多阶段迭代仿真 每轮同步汇总 |
| `std::condition_variable` | 是 | 需配合 `mutex` 谓词 | 复杂业务条件等待（如队列非空） |

---

## 12. C++23 新兴高频库识读速览

本节聚焦两个在现代开源项目和面试前沿话题中最常看到的 C++23 标准库。

> [!note] 编译器支持边界（实测与版本说明）
> - **`<expected>`**：需 `-std=c++23`（GCC 13.1+、Clang 16+、MSVC 19.33+ 已支持，本文代码已用 GCC 13.1 `-std=c++23` 实测通过）。
> - **`<print>`**：需 `-std=c++23` 且库版本更新（**GCC 14+**、Clang 18+、MSVC 19.37+；GCC 13.1 尚未提供该头文件，仅供识读参考）。

### 12.1 `<expected>`（C++23）：无异常的“值或错误”返回值

`std::expected<T, E>` 类似 Rust 的 `Result<T, E>`：要么包含正常结果 `T`，要么包含具体错误原因 `E`，**不抛异常、无堆分配**，把错误契约直接写进函数签名。

#### `std::expected<T, E>` 与 `std::unexpected`

作用：用返回值同时承载成功数据与失败原因，替代 `bool` + 输出参数或魔法值 `-1`（`<expected>`，`C++23`）。

```cpp
#include <expected>
#include <iostream>
#include <string>

enum class ParseErr { Empty, Negative };

std::expected<int, ParseErr> parse_pos(const std::string& s) {
    if (s.empty()) return std::unexpected(ParseErr::Empty); // 显式返回错误分支
    int v = std::stoi(s);
    if (v < 0) return std::unexpected(ParseErr::Negative);
    return v; // 隐式构造成功分支
}

int main() {
    auto ok  = parse_pos("42");
    auto bad = parse_pos("-5");

    std::cout << std::boolalpha;
    std::cout << "ok has_value  = " << ok.has_value() << ", val = " << *ok << '\n';
    std::cout << "bad has_value = " << bad.has_value()
              << ", err is Negative = " << (bad.error() == ParseErr::Negative) << '\n';
    return 0;
}
```

输出：

```text
ok has_value  = true, val = 42
bad has_value = false, err is Negative = true
```

参数、返回值与易错点：
- **必须先判断再访问**：在有错误时调 `*res` 或 `res.error()`（当其实有值时）属于未定义行为。

#### `has_value` `value` `value_or` `error` `error_or`

作用：安全解包、缺省回退与带异常保护读取（`<expected>`，`C++23`）。

```cpp
#include <expected>
#include <iostream>
#include <string>

std::expected<int, std::string> divide(int a, int b) {
    if (b == 0) return std::unexpected("division by zero");
    return a / b;
}

int main() {
    auto r1 = divide(10, 2);
    auto r2 = divide(10, 0);

    std::cout << "r1 value_or = " << r1.value_or(-1) << '\n';       // 5
    std::cout << "r2 value_or = " << r2.value_or(-1) << '\n';       // -1
    std::cout << "r2 error    = " << r2.error() << '\n';            // division by zero
    std::cout << "r1 error_or = " << r1.error_or("none") << '\n';   // none

    try {
        (void)r2.value(); // 无值时抛出 std::bad_expected_access<E>
    } catch (const std::bad_expected_access<std::string>& e) {
        std::cout << "caught: " << e.error() << '\n';
    }
    return 0;
}
```

输出：

```text
r1 value_or = 5
r2 value_or = -1
r2 error    = division by zero
r1 error_or = none
caught: division by zero
```

参数、返回值与易错点：
- 与 `std::optional` 相比：`optional` 只告诉你“失败了”，`expected` 额外携带**为什么失败**的 `E`。
- C++23 同时支持链式组合操作 `and_then` `transform` `or_else`（编译器需完整支持 P2505R5）。

### 12.2 `<print>`（C++23）：现代直接格式化输出

`<print>` 把 C++20 `<format>` 与输出流合二为一，让你不再写 `std::cout << std::format(...)`。

#### `std::print` 与 `std::println`（识读速览，GCC 14+）

作用：直接按类型安全格式串输出到 stdout 或指定 `FILE*`（如 `stderr`），`println` 自动追加换行并支持 Unicode（`<print>`，`C++23`）。

```cpp
// 识读示例：需 -std=c++23 且工具链为 GCC 14+ / Clang 18+ / MSVC 19.37+
// GCC 13.1 尚未包含 <print> 头文件
#include <cstdio>
#include <print>
#include <string_view>

int main() {
    std::string_view lang = "C++";
    int ver = 23;

    std::print("hello ");                        // 不自动换行
    std::println("{} {}!", lang, ver);           // 自动换行
    std::println(stderr, "err code = {}", 404);  // 直接输出到 stderr
    return 0;
}
```

预期输出：

```text
hello C++ 23!
err code = 404   (写入 stderr)
```

参数、返回值与易错点：
- 与 `std::cout` 相比：语法更紧凑、格式化与文本解耦、不污染流状态（不再需要记 `std::fixed` `std::hex` 复位）。
- 在 GCC 13 等尚未升级的环境中，使用 `<format>` + `std::cout << std::format(...) << '\n'` 作为过渡写法。

---

## 13. 十五条高频避坑铁律速查

1. **只读查字典禁 `m[key]`**，用 `find` 或 C++20 `contains`。
2. **遍历容器时 `erase` 必须接返回值**：`it = c.erase(it);`；`remove` `unique` 不真删，必配 `erase`。
3. **传给 `<cctype>` 的 `char` 必强转 `static_cast<unsigned char>(c)`**。
4. **`memset` 按字节填充**，只对 `0` 或 `-1` 安全，别用来填 `int` 数组的 `1`。
5. **`string_view` 与 `span` 是借用视图**，防悬垂、防无 `'\0'` 传给 C 函数。
6. **`vector` 扩容使旧指针 引用 迭代器全部失效**；`size()` 是无符号，小心 `v.size() - 1` 下溢。
7. **自定义比较器严禁 `<=` `>=`**；`priority_queue` 里 `>` 是小顶堆。
8. **`accumulate` 返回类型看初值**（防溢出传 `0LL`）；浮点最小负值是 `numeric_limits<double>::lowest()`。
9. **测耗时用 `steady_clock`**，不用 `system_clock`；`endl` 频繁刷缓冲，批量输出用 `'\n'`。
10. **多线程 `cv.wait` 必带谓词**；`thread` 析构前必 `join` `detach`（C++20 优先 `jthread`）；`atomic` 拿不准就保持默认 `seq_cst`。
11. **浮点判等与判 NaN 别直接 `==`**：判 NaN 一律用 `std::isnan(x)`；绝对值带 `std::` 并引 `<cmath>` `<cstdlib>` 防误调整数版 `::abs`。
12. **随机数告别 `rand() % N`**：固定模式 `static const std::regex` 复用且警惕回溯爆炸；`mt19937` 配分布器（整数 `[a,b]` 双闭，浮点 `[a,b)` 左闭右开）。
13. **范围视图记得顺序与寿命**：先 `filter` 再 `transform` 防重复求值；`std::ranges::find` 传临时右值会返回 `dangling`。
14. **手写 `operator<=>` 不自动生成 `==`**，只有 `= default` 才会自动补齐全部六个运算符。
15. **同步原语选对寿命与归属**：`latch` 一次性不可重置，`barrier` 回调必标 `noexcept`，`source_location::current()` 必放默认形参里。

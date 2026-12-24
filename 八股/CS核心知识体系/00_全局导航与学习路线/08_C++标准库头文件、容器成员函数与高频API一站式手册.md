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
> 本手册是写 C++ 与阅读知识库代码时的**一站式自包含参考**：涵盖高频头文件、容器全套常用成员函数、参数与返回值、C++17 / C++20 版本边界、极简示例与高频踩坑。无需反复切去 cppreference。
> - 命令与 POSIX 系统调用查 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。
> - 编译/链接报错与崩溃排查查 [[03_C++常见编译链接报错与运行时崩溃排错字典]]。
> - 章节正文中的关键接口仍会就地讲解，本表用于系统对比与随时反查。

---

## 0. 按问题反查头文件 & C++17 / C++20 特性对照

### 0.1 按需求反查头文件

| 你想做什么 | 包含头文件 | 核心类型 / 函数 |
| --- | --- | --- |
| 控制台输入输出、格式化 | `<iostream>` / `<iomanip>` / `<format>`(C++20) | `cin`, `cout`, `cerr`, `setw`, `fixed`, `std::format` |
| 内存字符串拼接与解析 | `<sstream>` | `istringstream`, `ostringstream` |
| 读写磁盘文本/二进制文件 | `<fstream>` | `ifstream`, `ofstream` |
| 动态字符串 / 零拷贝只读视图 | `<string>` / `<string_view>`(C++17) | `std::string`, `std::string_view`, `getline`, `stoi` |
| 字符分类大小写 / 裸内存拷贝 | `<cctype>` / `<cstring>` | `isdigit`, `tolower`, `memcpy`, `memmove`, `memset` |
| 零分配高速数字与文本互转 | `<charconv>`(C++17) | `from_chars`, `to_chars` |
| 变长数组 / 定长数组 / 双端 / 链表 | `<vector>` / `<array>` / `<deque>` / `<list>` | 序列容器 |
| 有序或哈希字典 / 集合 | `<map>` / `<unordered_map>` / `<set>` / `<unordered_set>` | 关联容器与无序容器 |
| 栈 / 队列 / 优先队列（堆） | `<stack>` / `<queue>` | `stack`, `queue`, `priority_queue` |
| 迭代器辅助、排序查找算法、数值汇总 | `<iterator>` / `<algorithm>` / `<numeric>` | `next`, `sort`, `lower_bound`, `accumulate`, `gcd` |
| 智能指针与内存资源 | `<memory>` | `unique_ptr`, `shared_ptr`, `weak_ptr`, `make_unique` |
| `pair`、`move`、`forward`、元组 | `<utility>` / `<tuple>` | `std::move`, `std::forward`, `std::pair`, `std::tie` |
| 可能无值 / 多选一类型 / 连续切片视图 | `<optional>`(C++17) / `<variant>`(C++17) / `<span>`(C++20) | `std::optional`, `std::variant`, `std::span` |
| 异常类、断言、定宽整数、极值 | `<stdexcept>` / `<cassert>` / `<cstdint>` / `<cstddef>` / `<limits>` | `runtime_error`, `assert`, `int64_t`, `size_t`, `numeric_limits` |
| 回调封装、比较器、类型萃取、位操作 | `<functional>` / `<type_traits>` / `<bit>`(C++20) | `std::function`, `std::greater`, `is_same_v`, `bit_cast` |
| 计时、时间戳、路径与目录遍历 | `<chrono>` / `<filesystem>`(C++17) | `steady_clock`, `duration_cast`, `fs::path` |
| 线程、锁、条件变量、异步、原子变量 | `<thread>` / `<mutex>` / `<shared_mutex>`(C++17) / `<condition_variable>` / `<future>` / `<atomic>` | 并发原语全家桶 |

### 0.2 C++17 vs C++20 高频特性差异速查

| 能力 | C++17 写法 | C++20 新增/改进 |
| --- | --- | --- |
| 格式化文本 | `ostringstream` + `<iomanip>` 或 `snprintf` | `<format>` 的 `std::format("x={:.2f}", 3.14159)` |
| 检查字典/集合是否含某键 | `m.find(k) != m.end()` 或 `m.count(k) > 0` | `m.contains(k)`（返回 `bool`） |
| 字符串前后缀判断 | `s.rfind("pre", 0) == 0` / `compare` | `s.starts_with("pre")` / `s.ends_with("suf")` |
| 按条件删除容器元素 | `v.erase(std::remove_if(...), v.end())` | `std::erase(v, val)` / `std::erase_if(v, pred)` |
| 传递连续内存只读/可写切片 | `(const T* ptr, size_t len)` | `std::span<const T>` / `std::span<T>`（`<span>`） |
| 按位重解释（防 UB） | `std::memcpy(&dst, &src, sizeof(dst))` | `std::bit_cast<Dst>(src)`（`<bit>`） |
| 线程自动 join 与协作取消 | `std::thread` + 手写 RAII + `atomic<bool>` | `std::jthread` + `std::stop_token` |
| 多锁防死锁 | `std::scoped_lock lk(m1, m2);`（C++17 已引入） | 同左 |
| 去除引用和 cv 限定符 | `std::decay_t<T>`（会退化数组/函数）或 `remove_cv_t<remove_reference_t<T>>` | `std::remove_cvref_t<T>`（更精确） |
| 字典按需构造 / 覆写 | `try_emplace` / `insert_or_assign`（C++17 已引入） | 同左 |
| 结构体绑定 | `auto [k, v] = pair;`（C++17 已引入） | 同左，lambda 也可捕获结构化绑定 |

> [!tip] 编译标准选择
> 学习现代特性建议 `-std=c++20`；兼容老工具链或做 C++17 对照时用 `-std=c++17`。**注意**：`<format>` 需较新编译器（GCC 13+、Clang 17+、MSVC 19.29+）。

---

## 1. I/O 与流格式化

### 1.1 `<iostream>`：标准输入输出与流状态

| 对象 / 函数 | 作用与参数 / 返回值 | 关键避坑 |
| --- | --- | --- |
| `std::cin` / `std::cout` | 标准输入流 / 带缓冲标准输出流 | `cin >> x` 跳过空白，遇类型不匹配会置 `failbit` 并停止读取 |
| `std::cerr` / `std::clog` | 标准错误流（默认无缓冲） / 标准错误流（带缓冲） | 报错写 `cerr`，程序崩溃前也能即时看到 |
| `std::endl` vs `'\n'` | `endl` = 输出 `'\n'` **并强制刷新缓冲区 `flush()`** | 循环大量输出用 `'\n'`，误用 `endl` 会慢数倍 |
| `std::ios::sync_with_stdio(false)` | 取消 C++ 流与 C 的 `stdio` 同步 | 开启后**禁止混用** `cin/cout` 与 `scanf/printf` |
| `std::cin.tie(nullptr)` | 解除 `cin` 与 `cout` 绑定（读前不再自动 flush） | 交互式提示先手动 `cout << flush` 再 `cin` |
| `s.good()` / `s.fail()` / `s.eof()` / `s.bad()` | 查流状态：正常 / 格式或逻辑失败 / 到文件尾 / 严重 I/O 错 | **推荐**直接写 `if (cin >> x)`（检查流转为 `bool`，等价于 `!fail()`） |
| `s.clear()` | 重置流错误标志位 | **不丢弃**缓冲区里的坏字符，常须配合 `ignore` |
| `s.ignore(n, delim)` | 丢弃最多 `n` 个字符或直到遇 `delim` | 清掉非法输入：`cin.ignore(std::numeric_limits<std::streamsize>::max(), '\n');` |

### 1.2 `<iomanip>`：流操纵器（格式化输出）

| 操纵器 | 作用 | 持久性（是否只作用于下一次输出） |
| --- | --- | --- |
| `std::setw(n)` | 设置最小字段宽度为 `n` | **仅下一次**（一次性，每次都要重写） |
| `std::setfill(ch)` | 宽度不足时的填充字符（默认空格） | 持久 |
| `std::left` / `std::right` | 左对齐 / 右对齐 | 持久 |
| `std::fixed` / `std::scientific` / `std::defaultfloat` | 定点小数 / 科学计数法 / 默认浮点格式 | 持久 |
| `std::setprecision(n)` | 配合 `fixed` 为小数点后 `n` 位；单独用为总有效数字位数 | 持久 |
| `std::hex` / `std::dec` / `std::oct` | 十六 / 十 / 八进制（仅影响整数） | 持久（**记得改回 `std::dec`**） |
| `std::showbase` / `std::noshowbase` | 输出 `0x` / `0` 前缀 | 持久 |
| `std::boolalpha` / `std::noboolalpha` | 将 `bool` 输出为 `true`/`false` 而非 `1`/`0` | 持久 |

```cpp
#include <iomanip>
#include <iostream>
int main() {
    double pi = 3.1415926;
    std::cout << std::fixed << std::setprecision(2) << pi << '\n'; // 3.14
    std::cout << std::setw(6) << std::setfill('0') << 42 << '\n';  // 000042
    std::cout << std::showbase << std::hex << 255 << std::dec << '\n'; // 0xff
}
```

### 1.3 `<sstream>`：内存字符串流

| 类型 / 方法 | 作用与返回值 | 避坑 |
| --- | --- | --- |
| `std::istringstream iss(str)` | 把字符串当输入流按空白切分、解析数字 | `while (iss >> token)` 读全部单词 |
| `std::ostringstream oss` | 往内存缓冲拼接各种类型并格式化 | 调用 `oss.str()` 取走 `std::string` 结果 |
| `std::stringstream ss` | 同时支持读写 | **复用前两步缺一不可**：`ss.str(""); ss.clear();` |

### 1.4 `<fstream>`：文件流

| 类型 / 模式 | 含义 | 注意点 |
| --- | --- | --- |
| `std::ifstream fin(path, mode)` | 读文件（默认带 `std::ios::in`） | 构造后立刻 `if (!fin.is_open())` 或 `if (!fin)` |
| `std::ofstream fout(path, mode)` | 写文件（默认 `out \| trunc`，会清空原文件！） | 想追加必须显式加 `std::ios::app` |
| `std::ios::binary` | 二进制模式（不转换 `\r\n`） | Windows 上读写二进制数据**必加**，Linux 下无害 |
| `std::ios::ate` | 打开后文件指针定位到末尾 | 与 `app` 不同：`ate` 之后仍可 `seekp` 改位置 |
| `std::ios::trunc` | 若文件已存在则截断清空 | `ofstream` 默认隐含此标志 |
| `fin.read(buf, n)` / `fout.write(buf, n)` | 读写 `n` 字节（`char*` / `const char*`） | `fin.gcount()` 获取实际读到的字节数 |
| `close()` | 显式关闭（析构函数会自动调用，遵循 RAII） | 需要检查刷盘失败时显式调用并查状态 |

### 1.5 `<format>`（C++20）：现代类型安全格式化

| 写法 | 输出 | 说明 |
| --- | --- | --- |
| `std::format("hi {}, n={}", "C++", 7)` | `"hi C++, n=7"` | 自动推导类型，不改流全局状态 |
| `std::format("{:.2f}", 3.14159)` | `"3.14"` | 小数点后 2 位 |
| `std::format("{:#010x}", 42)` | `"0x0000002a"` | `#` 加 `0x`，`010` 补零到总宽 10 |
| `std::format("[{:<6}] [{:>6}]", "ab", "cd")` | `"[ab    ] [    cd]"` | `<` 左对齐，`>` 右对齐 |
| `std::format("{{escaped}} {0} {0}", 1)` | `"{escaped} 1 1"` | `{{` 输出字面 `{`，支持位置索引 |
| `std::format_to(out_it, fmt, args...)` | 返回输出迭代器 | 直接写到缓冲区，避免临时 `string` |

> [!warning] C++20 注意
> 若编译器不支持 `<format>`，可退回 `<sstream>` 或 C 函数 `snprintf`（注意缓冲区长度与返回截断检测）。

---

## 2. 字符串与数值转换

### 2.1 `<string>`：动态拥有型字符串

| 成员 / 自由函数 | 参数与返回值 | 作用与坑 |
| --- | --- | --- |
| `size()` / `length()` | 返回 `size_t` | 完全等价，均为**字节数**（非 UTF-8 字符数） |
| `empty()` | 返回 `bool` | 判空优先用 `empty()` |
| `clear()` / `reserve(n)` | 清空内容 / 预分配容量 | `clear()` 通常不释放已申请堆内存 |
| `substr(pos, count = npos)` | 返回**新** `std::string` | `pos > size()` 抛 `out_of_range`；`count` 超出尾端自动截断 |
| `find(sub, pos = 0)` / `rfind(...)` | 返回下标 `size_t`，找不到返回 `std::string::npos` | **禁止**存进 `int` 与 `-1` 比较，直接比 `== std::string::npos` |
| `find_first_of(chars)` / `find_last_of(chars)` | 查找 `chars` 中**任意一个字符**首次/末次位置 | 不是找子串！找整串用 `find` |
| `append(s)` / `+=` / `push_back(c)` / `pop_back()` | 尾追加字符串/字符或弹出末字符 | `pop_back()` 对空串是 UB |
| `c_str()` / `data()` | 返回 `const char*`（C++17 起非 const `data()` 返回 `char*`） | 均保证末尾有 `'\0'`；字符串被修改或扩容后指针**失效** |
| `starts_with(x)` / `ends_with(x)` | 返回 `bool`（**C++20**） | 接受 `string_view`/`char`/`const char*` |
| `std::getline(in, s, delim = '\n')` | 从流读一行（丢弃分隔符）返回 `istream&` | 若前面刚用 `cin >> n`，缓冲留有 `'\n'`，需先 `cin.ignore()` |
| `std::to_string(num)` | 返回 `std::string` | 浮点默认 6 位小数，精确格式用 `format`/`ostringstream` |
| `std::stoi/stol/stoll/stoul/stoull/stod(s, &pos, base)` | 文本转数值；`base` 仅整数有（默认 10） | 非法输入抛 `invalid_argument`，溢出抛 `out_of_range`；**前缀 `"12abc"` 会返回 `12`**，想严格校验必须检查 `pos == s.size()` |

### 2.2 `<string_view>`（C++17）：只读借用切片

`std::string_view` 本质上只是 `{const char* ptr, size_t len}`，**不拥有内存，不负责释放，也不保证以 `'\0'` 结尾**。

| 成员函数 | 作用 | 复杂度 |
| --- | --- | --- |
| `data()` / `size()` / `empty()` | 取底层首指针与长度 | $O(1)$ |
| `substr(pos, count)` | 返回切片视图（**零拷贝**） | $O(1)$ |
| `remove_prefix(n)` / `remove_suffix(n)` | 收缩左端 / 右端视图边界（不改原字符串） | $O(1)$ |
| `find(...)` / `starts_with`(C++20) / `ends_with`(C++20) | 与 `string` 语义一致 | 同左 |

> [!danger] `string_view` 两大悬垂铁律
> 1. **绝不返回局部 `string` 的 `string_view`**：函数返回后局部 `string` 析构，`string_view` 立刻悬垂。
> 2. **绝不把 `sv.data()` 当 C 字符串传给 `printf("%s")`、`open()`、`atoi()` 等**：切片未必以 `'\0'` 结尾，会越界读。

### 2.3 `<cctype>`：字符分类与大小写

| 函数 | 含义 | 返回值约定 |
| --- | --- | --- |
| `std::isdigit(c)` / `isalpha(c)` / `isalnum(c)` | 数字 / 字母 / 字母或数字 | 非 0 为真，0 为假（非标准 `bool`） |
| `std::isspace(c)` / `isxdigit(c)` | 空白（空格/`\t`/`\n`/`\r`等）/ 十六进制字符 | 同上 |
| `std::islower(c)` / `isupper(c)` | 小写 / 大写字母 | 同上 |
| `std::tolower(c)` / `toupper(c)` | 转小写 / 转大写 | 返回 `int`，需强转回 `char` |

> [!danger] `unsigned char` 强转铁律
> `<cctype>` 要求实参在 `[0, 255]` 或 `EOF(-1)` 范围内。在 `char` 有符号的平台上，中文 UTF-8 字节（负值）直接传入是 **UB**！**正确写法**：
> ```cpp
> std::isdigit(static_cast<unsigned char>(c))
> static_cast<char>(std::tolower(static_cast<unsigned char>(c)))
> ```

### 2.4 `<cstring>`：C 风格裸内存与 C 字符串

| 函数原型（简化） | 作用 | 高频踩坑 |
| --- | --- | --- |
| `memcpy(dst, src, n)` | 拷贝 `n` 字节 | **区间不能重叠**（重叠是 UB）；禁用于含指针/析构的非平凡 C++ 对象（`!is_trivially_copyable`） |
| `memmove(dst, src, n)` | 拷贝 `n` 字节 | **允许区间重叠**，语义安全 |
| `memset(dst, val, n)` | 将连续 `n` 字节**每字节**填成 `static_cast<unsigned char>(val)` | **`memset(arr, 1, sizeof(arr))` 对 `int` 数组会填成 `0x01010101`，不是 `1`！** 只适合填 `0` 或 `-1`(`0xFF`) |
| `memcmp(a, b, n)` | 按无符号字节序比较前 `n` 字节 | 返回 `<0` / `0` / `>0`；**结构体有 padding 填充字节时不能直接 `memcmp`** |
| `strlen(s)` | 从 `s` 数到首个 `'\0'` 的字节数（不含 `'\0'`） | $O(n)$；无 `'\0'` 会越界崩 |
| `strcmp(a, b)` | 字典序比较两个 C 字符串 | 相等返回 `0`（**不是 `true`**） |

### 2.5 `<charconv>`（C++17）：零分配高速数值转换

无堆分配、不抛异常、不受 locale 影响，比 `stoi`/`stringstream` 快得多。

```cpp
#include <charconv>
#include <string_view>
#include <system_error>

int val = 0;
std::string_view sv = "1234";
auto [ptr, ec] = std::from_chars(sv.data(), sv.data() + sv.size(), val); // 支持 base，默认 10
bool ok = (ec == std::errc{}) && (ptr == sv.data() + sv.size()); // 必查 ec 和 ptr！

char buf[32];
auto [end_ptr, ec2] = std::to_chars(buf, buf + sizeof(buf), 42);
// ec2 == std::errc{} 时，结果为 std::string_view(buf, end_ptr - buf)（不自动补 '\0'！）
```

- 常见 `ec`：`std::errc{}` 成功、`invalid_argument` 无合法字符、`result_out_of_range` 溢出/缓冲太小。
- **注意**：`from_chars` **不跳过前导空白**，也不接受 `+123` 的前导 `+` 号；浮点版本在老 libstdc++ 上需 GCC 11+。

---

## 3. 核心容器全套高频成员函数与避坑

### 3.1 容器选型与复杂度总览

| 容器 | 底层结构 | 随机访问 `[]` | 头增删 | 尾增删 | 中间增删（已知迭代器） | 查找 | 迭代器失效风险 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `vector` | 单块连续数组 | $O(1)$ | $O(n)$ | 均摊 $O(1)$ | $O(n)$ | $O(n)$ | 扩容全失效；插删使操作点及之后失效 |
| `array<T,N>` | 栈上定长数组 | $O(1)$ | 不支持 | 不支持 | 不支持 | $O(n)$ | 永不失效 |
| `deque` | 分段连续块数组 | $O(1)$ | 均摊 $O(1)$ | 均摊 $O(1)$ | $O(n)$ | $O(n)$ | 首尾插使迭代器失效（引用通常仍有效）；中间全失效 |
| `list` | 双向链表 | 不支持 | $O(1)$ | $O(1)$ | $O(1)$ | $O(n)$ | 仅被删节点失效 |
| `map`/`set` | 红黑树（有序） | 不支持 | — | — | $O(\log n)$ | $O(\log n)$ | 仅被删节点失效 |
| `unordered_map`/`unordered_set` | 哈希桶（无序） | 不支持 | — | — | 均摊 $O(1)$ | 均摊 $O(1)$ | `rehash` 使迭代器全失效（引用/指针仍有效） |

### 3.2 `<vector>`：首选动态数组

| 成员函数 | 签名与作用 | 避坑 |
| --- | --- | --- |
| `push_back(x)` | 拷贝或移动一个已构造好的对象到末尾 | 可能触发扩容（通常 1.5x 或 2x） |
| `emplace_back(args...)` | 在尾部**原地**用构造函数参数构造对象，返回引用(C++17) | 少一次临时对象移动；`push_back` 已够清晰时二者都可 |
| `pop_back()` | 删除末尾元素（返回 `void`） | 空容器调用是 UB |
| `size()` / `capacity()` / `empty()` | 当前元素数 / 已分配槽位数 / 是否为空 | `size()` 是无符号 `size_t`，循环**别写** `i < v.size() - 1`（空时下溢成极大数！） |
| `reserve(n)` | **只改容量 `capacity`**，不构造元素、`size()` 不变 | 之后不能用 `v[i]` 访问未构造位置，要用 `push_back` |
| `resize(n)` / `resize(n, val)` | **改元素个数 `size`**，多的析构、少的构造 | 需要“直接下标填值”时用 `resize` |
| `shrink_to_fit()` | 请求释放多余容量 | **非强制**，标准库可忽略 |
| `clear()` | 析构所有元素，`size()==0` | **`capacity` 不变**（不归还堆内存） |
| `operator[](i)` vs `at(i)` | 均返回引用：`[]` **不检查越界**(快/UB)；`at()` **检查并抛 `out_of_range`** | 索引来自外部输入或排错期优先 `at()` |
| `front()` / `back()` / `data()` | 首元素引用 / 尾元素引用 / 底层 `T*`（空时可能为 `nullptr`） | 空容器调用 `front()`/`back()` 是 UB |
| `insert(it, x)` / `erase(it)` / `erase(l, r)` | 插入或删除，返回**新有效迭代器** | **循环删除必须接住返回值**：`it = v.erase(it);` |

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

### 3.3 `<array>`、`<deque>`、`<list>`

| 容器 | 核心专属接口 | 关键区别 / 避坑 |
| --- | --- | --- |
| `<array>` `std::array<T, N>` | `size()` / `at()` / `[]` / `front()` / `back()` / `data()` / `fill(val)` | 编译期定长、在栈上；**不像 C 数组会退化成指针**，支持直接赋值和 `==` |
| `<deque>` `std::deque<T>` | `push_front` / `pop_front` / `push_back` / `pop_back` / `emplace_front` / `[]` / `at` | 头尾操作都是 $O(1)$；**底层非整块连续，没有 `data()` 方法** |
| `<list>` `std::list<T>` | `push_front` / `pop_front` / `splice(pos, other, it)` / `lst.sort()` / `lst.remove(x)` / `lst.unique()` | 迭代器非随机访问，**不能用 `std::sort`**，必须用成员 `lst.sort()`；`splice` 是 $O(1)$ 挪节点（不拷贝元素） |

### 3.4 `<map>` 与 `<unordered_map>`：键值对字典

| 成员函数 | 作用与返回值 | `<map>` | `<unordered_map>` | 版本 / 避坑 |
| --- | --- | :---: | :---: | --- |
| `m[key]` | 查找键；**若不存在则自动插入默认值**并返回引用！ | ✅ | ✅ | **只读场景绝不要用 `m[key]`**（会污染字典、编译期要求 `T` 可默认构造、且 `const map` 无法调用） |
| `m.at(key)` | 查找键，不存在抛 `std::out_of_range` | ✅ | ✅ | 确认存在或 `const` 只读时可用 |
| `m.find(key)` | 返回指向元素的迭代器，找不到返回 `m.end()` | ✅ | ✅ | 只读最安全写法：`if (auto it = m.find(k); it != m.end())` |
| `m.count(key)` | 键出现次数（唯一键容器返回 `0` 或 `1`） | ✅ | ✅ | C++17 判存在常用 |
| `m.contains(key)` | 是否存在该键，返回 `bool` | ✅ | ✅ | **C++20**，语义最清晰 |
| `m.insert({k, v})` | 不存在才插入，返回 `pair<iterator, bool>` | ✅ | ✅ | `bool` 表示是否真的插入成功 |
| `m.emplace(k, v)` | 原地尝试构造，返回 `pair<iterator, bool>` | ✅ | ✅ | **即使键已存在，也可能会先构造一次临时对象** |
| `m.try_emplace(k, args...)` | **键不存在时才用 `args...` 构造值**，避免无效开销 | ✅ | ✅ | **C++17**，构造代价高或值含 `unique_ptr` 必选 |
| `m.insert_or_assign(k, v)` | 不存在则插，已存在则覆写值 | ✅ | ✅ | **C++17**，返回值 `.second` 指示是插(`true`)还是改(`false`) |
| `m.erase(key)` / `m.erase(it)` | 按键删（返回删掉个数）/ 按迭代器删（返回下一迭代器） | ✅ | ✅ | 遍历中删除同样必须接住返回值 `it = m.erase(it)` |
| `lower_bound(k)` / `upper_bound(k)` | 首个 `>= k` / 首个 `> k` 的迭代器 | ✅ | ❌ | 仅有序树容器支持 |
| `bucket_count()` / `load_factor()` | 哈希桶数量 / 负载因子（`size / bucket_count`） | ❌ | ✅ | 超过 `max_load_factor()`（默认 1.0）自动扩容 |
| `reserve(n)` / `rehash(b)` | 预留容纳 `n` 个元素不重哈希 / 指定至少 `b` 个桶 | ❌ | ✅ | 已知元素量先 `reserve(n)`，避免反复 `rehash` |
| `extract(k)` / `merge(other)` | 摘出节点句柄零拷贝挪动 / 合并另一容器 | ✅ | ✅ | **C++17**，支持无拷贝修改 `key` |

### 3.5 `<set>` / `<unordered_set>` 与容器适配器

- **`<set>` / `<unordered_set>`**：接口与对应 `map` 几乎一致，但元素本身就是键，**迭代器解引用是 `const` 引用，不能原地修改元素**（否则破坏树序/哈希桶）；想改必须 `erase` 后重新 `insert`（或 C++17 `extract`）。`multimap`/`multiset` 允许重复键，`erase(key)` 会删掉**所有**同键元素，只删一个用 `erase(m.find(key))`（先判 `!= end()`）。
- **`<stack>`**（默认底层 `deque`）：`push(x)` / `emplace(...)` / `pop()`（返回 `void`）/ `top()` / `empty()` / `size()`。
- **`<queue>`**：
  - `std::queue<T>`：`push` / `emplace` / `pop`（`void`）/ `front()` / `back()` / `empty()` / `size()`。
  - `std::priority_queue<T, Container, Compare>`：**默认是大顶堆**（`top()` 是最大元素）。`top()` 返回 `const T&`（不能改）。

**自定义小顶堆比较器（最易写反！）：**
> 口诀：`priority_queue` 问的是“**a 是否比 b 优先级低（应该沉下去）**”。所以 `std::greater<T>`（`a > b` 时 a 优先级低）产生的是**小顶堆**。
```cpp
#include <functional>
#include <queue>
#include <vector>

// 写法 1：内置类型小顶堆
std::priority_queue<int, std::vector<int>, std::greater<int>> min_pq;

// 写法 2：自定义结构体小顶堆（按 cost 升序出队）
struct Node { int id, cost; };
auto cmp = [](const Node& a, const Node& b) { return a.cost > b.cost; }; // > 为小顶堆
std::priority_queue<Node, std::vector<Node>, decltype(cmp)> pq(cmp);
```

---

## 4. 迭代器与常用算法

### 4.1 `<iterator>`：迭代器辅助

| 函数 | 作用 | 注意 |
| --- | --- | --- |
| `std::begin(c)` / `std::end(c)` | 获取首/尾后迭代器（也支持原生数组 `int a[5]`） | `cbegin`/`cend` 取只读，`rbegin`/`rend` 取反向 |
| `std::advance(it, n)` | **原地**将 `it` 前进/后退 `n` 步（无返回值） | 对随机访问迭代器 $O(1)$，对 `list`/`set` 是 $O(n)$ |
| `std::next(it, n = 1)` / `std::prev(it, n = 1)` | 返回偏移后的**新**迭代器（不改原 `it`） | 最常用于取相邻元素或倒数元素 `std::prev(end)` |
| `std::distance(first, last)` | 返回 `ptrdiff_t` 距离 | 双向迭代器上不可传反向顺序（否则 UB） |
| `std::back_inserter(c)` / `front_inserter(c)` / `inserter(c, it)` | 包装成插入迭代器，供 `copy`/`transform` 动态 `push_back` | 避免目标容器大小不足越界写 |

### 4.2 `<algorithm>`：核心算法（左闭右开 `[first, last)`）

| 分类 | 算法 | 作用 / 前置条件 / 返回值 |
| --- | --- | --- |
| **排序** | `std::sort(b, e, cmp)` | 快速排序变体（Introsort），$O(n\log n)$，不稳定，需随机访问迭代器 |
| | `std::stable_sort(b, e, cmp)` | 稳定排序（保留相等元素原序），需额外内存 |
| | `std::partial_sort(b, mid, e, cmp)` | 仅保证 `[b, mid)` 有序且为最小（大）的 `mid-b` 个 |
| | `std::nth_element(b, nth, e, cmp)` | 平均 $O(n)$ 将第 `nth` 小元素归位，左侧 `<=` 右侧 `>=` |
| **二分**（**必须先有序！**） | `std::lower_bound(b, e, val, cmp)` | 首个 **`>= val`** 的迭代器（$O(\log n)$） |
| | `std::upper_bound(b, e, val, cmp)` | 首个 **`> val`** 的迭代器 |
| | `std::binary_search(b, e, val, cmp)` | 仅返回是否存在（`bool`） |
| | `std::equal_range(b, e, val, cmp)` | 一次返回 `{lower_bound, upper_bound}` |
| **查找计数** | `std::find(b, e, val)` / `find_if(b, e, pred)` | 返回首个匹配迭代器，找不到返回 `e` |
| | `std::count(b, e, val)` / `count_if(b, e, pred)` | 返回匹配个数 |
| | `std::all_of` / `any_of` / `none_of(b, e, pred)` | 全部/任一/无一满足谓词（空区间：`all_of`/`none_of` 为 `true`，`any_of` 为 `false`） |
| **修改重排** | `std::remove` / `remove_if(b, e, ...)` | **不真删元素！** 仅把保留元素前移，返回**新逻辑尾迭代器**，必配 `c.erase(new_end, c.end())` |
| | `std::unique(b, e)` | **仅去除相邻重复元素**，返回新逻辑尾迭代器；全量去重前先 `sort` |
| | `std::reverse(b, e)` / `rotate(b, mid, e)` | 原地反转 / 原地循环左旋 |
| | `std::transform(b, e, out, fn)` | 逐元素映射写入 `out`（`out` 必须有空间或用 `back_inserter`） |
| | `std::copy(b, e, out)` / `copy_if(b, e, out, pred)` | 拷贝元素到 `out` |
| | `std::fill(b, e, val)` / `swap(a, b)` | 批量赋值 / 交换两个对象 |
| **极值钳位** | `std::min(a, b)` / `max(a, b)` / `minmax(a, b)` | 可传 `{a, b, c}` 初始化列表；返回引用（注意别接临时值的引用） |
| | `std::clamp(v, lo, hi)`（**C++17**） | 将 `v` 限制在 `[lo, hi]` 内返回 |
| | `std::min_element(b, e)` / `max_element(b, e)` | 返回指向最小/最大元素的**迭代器**（空区间返回 `e`） |

> [!danger] 严格弱序铁律（Strict Weak Ordering）
> `sort`、`map`/`set`、`lower_bound` 等比较器**必须满足“相等时返回 `false`”**：永远写 `a < b`，**绝不能写 `a <= b` 或 `a >= b`**，否则触发越界崩溃（UB）。

### 4.3 `<numeric>`：数值汇总与数论

| 函数 | 作用 | 高频踩坑 |
| --- | --- | --- |
| `std::accumulate(b, e, init, op = +)` | 顺序累加/归约 | **结果类型取决于 `init`！** `long long` 累加若传 `0`（`int`）会溢出，必须传 **`0LL`**；浮点传 `0.0` |
| `std::iota(b, e, start)` | 填入递增序列 `start, start+1, ...` | 快速生成 `0..n-1` 下标表 |
| `std::gcd(a, b)` / `std::lcm(a, b)` | 最大公约数 / 最小公倍数（**C++17**） | `gcd(0, 0) == 0` |
| `std::reduce(b, e, init)` | 可乱序/并行的归约（**C++17**） | 不保证从左到右结合顺序，浮点可能有微小差异 |

---

## 5. 智能指针、工具、错误处理与类型基础

### 5.1 `<memory>`：所有权与智能指针

| 类型 / 函数 | 核心语义与高频成员 | 避坑 |
| --- | --- | --- |
| `std::unique_ptr<T>` | **独占所有权**，不可拷贝，只可 `std::move`；析构自动 `delete` | 默认首选；数组用 `std::make_unique<T[]>(n)` |
| `std::make_unique<T>(args...)` | 安全创建 `unique_ptr` | 优先替代裸 `new` |
| `std::shared_ptr<T>` | **引用计数共享所有权**；控制块引用计数本身线程安全，但**指向的对象读写仍需加锁** | 尽量用 `make_shared<T>(args...)`（一次内存分配，缓存友好） |
| `std::weak_ptr<T>` | 弱引用，不增加强引用计数，**用于打破 `shared_ptr` 循环引用** | 使用前必先 `if (auto sp = wp.lock())` 升级成 `shared_ptr`；`expired()` 在多线程下有 TOCTOU 竞态 |
| `p.get()` | 返回裸指针（**不转移所有权**） | **绝不要 `delete p.get()`** 或再用它构造第二个智能指针（double free） |
| `p.reset(new_ptr = nullptr)` | 释放旧资源（或减计数），接管新裸指针或置空 | `shared_ptr` 只有计数归 0 时才真析构 |
| `up.release()` | **仅 `unique_ptr` 有**：放弃所有权并返回裸指针 | 调用者负责后续 `delete`，否则泄漏 |
| 自定义删除器 | `std::unique_ptr<FILE, decltype(&fclose)> fp(f, &fclose);` | RAII 封装 C 句柄/文件/socket 利器 |

### 5.2 `<utility>` 与 `<tuple>`

| 头文件 | 符号 | 含义与坑 |
| --- | --- | --- |
| `<utility>` | `std::pair<A, B>` / `std::make_pair(a, b)` | 成员 `.first` / `.second`；C++17 可直接 `std::pair p(1, "hi");` |
| `<utility>` | `std::move(x)` | **无条件转为右值引用（不搬动任何字节！）**。若对象是 `const`，仍会静默退化为拷贝；移后源对象处于“有效但未指定状态” |
| `<utility>` | `std::forward<T>(x)` | 仅用于模板万能引用 `T&&` 的完美转发，保留左/右值属性 |
| `<utility>` | `std::exchange(obj, new_val)` | 把 `obj` 设成 `new_val`，并返回 `obj` 的**旧值**（写移动构造函数神器） |
| `<utility>` | `std::swap(a, b)` | 交换两值 |
| `<tuple>` | `std::tuple<Ts...>` / `std::make_tuple(...)` | 异构定长集合 |
| `<tuple>` | `std::get<I>(t)` / `std::get<T>(t)` | 编译期索引 `I` 必须为常量；按类型取仅在该类型唯一时合法 |
| `<tuple>` | `std::tie(a, b, c)` / `std::ignore` | 解包赋值或快速实现多字段字典序比较：`return std::tie(x, y) < std::tie(o.x, o.y);` |
| 语法 | `auto [k, v] = pair;`（**C++17**） | 结构化绑定，可用 `const auto& [k, v]` 避免拷贝 |

### 5.3 `<optional>` 与 `<variant>`（C++17）

| 类型 | 高频成员 / 自由函数 | 作用与避坑 |
| --- | --- | --- |
| `std::optional<T>` | `std::nullopt`（无值哨兵）、`has_value()` / `bool(opt)`、`value()`（无值抛 `bad_optional_access`）、`value_or(def)`、`*opt` / `opt->m`（无值解引用是 **UB**）、`emplace(...)`、`reset()` | 表达“可能没结果”，替代魔法值 `-1` 或裸指针 `nullptr` |
| `std::variant<Ts...>` | `std::holds_alternative<T>(v)`、`std::get<T>(v)`（错类型抛 `bad_variant_access`）、`std::get_if<T>(&v)`（返回指针或 `nullptr`，不抛异常）、`v.index()`、`std::visit(fn, v)`、`std::monostate`（空占位） | 类型安全联合体（tagged union）；比裸 `union` 安全得多 |

### 5.4 `<stdexcept>` 与 `<cassert>`

| 头文件 | 常用类 / 宏 | 语义 |
| --- | --- | --- |
| `<stdexcept>` | `std::logic_error` → `invalid_argument` / `out_of_range` / `domain_error` / `length_error` | 程序调用违约/前置条件错误 |
| `<stdexcept>` | `std::runtime_error` → `overflow_error` / `underflow_error` / `range_error` | 运行期才能发现的外部/数值错误 |
| 均继承 `std::exception` | `e.what()` 返回 `const char*` | 捕获推荐 `catch (const std::exception& e)`（**按 `const` 引用捕获，防对象切片**） |
| `<cassert>` | `assert(expr)` | 调试断言，条件为假立即打印位置并 `abort()`；**Release 编译加 `-DNDEBUG` 后整行被完全移除！** 绝不要放有副作用的调用（如 `assert(init())`） |
| 核心关键字 | `static_assert(cond, "msg")` | 编译期断言，不受 `NDEBUG` 影响 |

### 5.5 `<cstddef>`、`<cstdint>`、`<limits>`

| 头文件 | 核心类型 / 函数 | 坑与说明 |
| --- | --- | --- |
| `<cstddef>` | `size_t`（无符号大小/下标）、`ptrdiff_t`（有符号指针差）、`std::byte`(C++17 裸字节，不能做算术运算) | `size_t` 与 `int` 混比易出错（`-1 < 1u` 是 `false`！） |
| `<cstdint>` | `int8_t`/`int16_t`/`int32_t`/`int64_t` 及对应 `uint*_t`、`intptr_t`/`uintptr_t` | **`int8_t` / `uint8_t` 通常是 `signed/unsigned char` 别名**，直接 `cout << x` 会打印字符而非数字，需 `static_cast<int>(x)` 或 `+x` |
| `<limits>` | `std::numeric_limits<T>::max()` / `min()` / `lowest()` / `epsilon()` / `is_signed` | **浮点大坑**：`numeric_limits<double>::min()` 是**最小正正规数**（约 `2.2e-308`），不是负无穷！取最小负有限值要用 **`lowest()`** |

### 5.6 `<functional>`、`<type_traits>`、`<bit>`(C++20)、`<span>`(C++20)

| 头文件 | 高频内容 | 典型用法 |
| --- | --- | --- |
| `<functional>` | `std::function<R(Args...)>`、`std::less<T>`、`std::greater<T>`、`std::hash<T>`、`std::ref(x)` / `std::cref(x)`、`std::bind` | `std::thread` 按引用传参必须包 `std::ref(obj)`；日常回调优先 lambda，需类型擦除时再用 `std::function` |
| `<type_traits>` | `is_same_v<A,B>`、`is_integral_v<T>`、`is_floating_point_v<T>`、`is_pointer_v<T>`、`is_reference_v<T>`、`is_trivially_copyable_v<T>`、`remove_reference_t<T>`、`remove_cvref_t<T>`(C++20)、`decay_t<T>`、`conditional_t<B,T,F>`、`enable_if_t<B,T>` | C++17 起优先用带 `_v` 的变量模板和 `_t` 的别名模板；`is_trivially_copyable_v<T>` 是判断能否 `memcpy` 的金标准 |
| `<bit>`(C++20) | `std::bit_cast<To>(from)`、`std::popcount(u)`（1 的个数）、`std::countl_zero(u)`、`std::countr_zero(u)`、`std::has_single_bit(u)`（是否为 2 的幂）、`std::endian::native` | `popcount`/`countl_zero` 等仅接受**无符号整数**；`bit_cast` 要求源目标 `sizeof` 相等且平凡可拷贝 |
| `<span>`(C++20) | `std::span<T>` / `std::span<const T>`：`data()`、`size()`、`size_bytes()`、`empty()`、`front()`、`back()`、`subspan(off, cnt)`、`first(n)`、`last(n)` | 统一接管原生数组、`vector`、`array` 的连续内存视图；**不拥有内存，与 `string_view` 一样有悬垂风险** |

---

## 6. 时间与文件系统

### 6.1 `<chrono>`：高精度计时与时钟

| 类型 / 函数 | 含义 | 用途选择 |
| --- | --- | --- |
| `std::chrono::steady_clock` | **单调递增时钟**（不受系统校时/NTP 回拨影响） | **测耗时/超时唯一推荐** |
| `std::chrono::system_clock` | 系统墙钟时间（可转日历/Unix 时间戳） | 记录日志时间、绝对日期（不可靠用于耗时差） |
| `std::chrono::duration_cast<Target>(d)` | 转换时间单位（会截断小数） | `ms` / `us` / `ns` / `seconds` |
| 字面量 `100ms`, `2s`, `50us` | 需 `using namespace std::chrono_literals;` | `std::this_thread::sleep_for(200ms);` |

```cpp
#include <chrono>
auto t0 = std::chrono::steady_clock::now();
// ... 被测逻辑 ...
auto t1 = std::chrono::steady_clock::now();
auto us = std::chrono::duration_cast<std::chrono::microseconds>(t1 - t0).count();
```

### 6.2 `<filesystem>`（C++17）：跨平台路径与目录

```cpp
namespace fs = std::filesystem;
```

| 类 / 函数 | 作用 | 注意 |
| --- | --- | --- |
| `fs::path p = fs::path("dir") / "a.txt"` | **`/` 重载**自动按平台拼分隔符 | `.filename()`→`a.txt`，`.stem()`→`a`，`.extension()`→`.txt`，`.parent_path()`→`dir` |
| `fs::exists(p)` / `is_regular_file(p)` / `is_directory(p)` | 判断存在与文件类型 | 默认大多有抛异常版和 `std::error_code ec` **不抛异常版** |
| `fs::file_size(p, ec)` | 获取字节数 | 对目录调用会报错，先判 `is_regular_file` |
| `fs::create_directories(p, ec)` | 递归创建多级目录（类似 `mkdir -p`） | `create_directory` 只能建最后一级 |
| `fs::remove(p)` / `fs::remove_all(p)` | 删单文件/空目录 / 递归全删（危险！） | 删前务必校验路径非空非根目录 |
| `fs::directory_iterator(dir)` | 遍历当前目录项 | 递归用 `recursive_directory_iterator`；`entry.path()` 取路径 |

---

## 7. 并发原语

### 7.1 `<thread>`：线程管理

| 类型 / 函数 | 含义 | 避坑 |
| --- | --- | --- |
| `std::thread t(fn, args...)` | 创建并启动新线程 | 默认**按值拷贝**实参；需引用必包 `std::ref(x)` |
| `t.join()` | 阻塞等待线程结束 | 析构前**必须** `join()` 或 `detach()`，否则直接 `std::terminate()` 崩程序 |
| `t.detach()` | 分离成后台守护线程 | 极易导致悬垂引用（访问已销毁的栈局部对象），新手尽量避免 |
| `t.joinable()` | 是否仍可 `join`/`detach` | 移出或已 join 后为 `false` |
| `std::thread::hardware_concurrency()` | 硬件并发线程数（提示值） | 可能返回 `0`，用时写 `std::max(1u, ...)` |
| `std::this_thread::sleep_for(dur)` / `yield()` | 当前线程休眠 / 提示让出时间片 | 休眠不能替代同步原语（锁/条件变量） |
| `std::jthread`（**C++20**） | **析构时自动请求停止并 `join()`**，可接收 `std::stop_token` | 彻底消除忘记 `join()` 的崩溃；`t.request_stop()` 协作式取消 |

### 7.2 `<mutex>` 与 `<shared_mutex>`：互斥锁与 RAII 守卫

| 类型 / 函数 | 作用与特点 | 版本 / 避坑 |
| --- | --- | --- |
| `std::mutex` | 基本独占互斥锁（不可重入，同线程锁两次直接死锁） | 永远**不要**裸调 `lock()`/`unlock()`，防异常/早返回泄漏 |
| `std::lock_guard<std::mutex> lk(m)` | 最轻量 RAII 锁守卫（构造加锁，析构解锁） | 不可中途解锁，也不可移动 |
| `std::unique_lock<std::mutex> lk(m)` | 灵活 RAII 锁守卫：支持手动 `unlock()`/`lock()`、移动、`defer_lock`/`try_to_lock` | **配合 `condition_variable::wait` 必用** |
| `std::scoped_lock lk(m1, m2)` | **一次无死锁锁住多个互斥量**（C++17） | 单锁也可用；多锁场景彻底防 AB-BA 死锁 |
| `std::call_once(flag, fn, args...)` | 配合 `std::once_flag` 保证函数多线程下**严格只执行一次** | 线程安全惰性初始化利器 |
| `std::shared_mutex`（C++17） | 读写锁：多读共享（`std::shared_lock`）、单写独占（`std::unique_lock`） | 读远多于写且临界区较长时才比普通 `mutex` 划算 |

### 7.3 `<condition_variable>`：等待与通知

| 方法 | 作用 | 必背铁律 |
| --- | --- | --- |
| `cv.wait(lk, pred)` | **原子地**释放锁并挂起，唤醒后重新加锁并检查 `pred()` | **务必传谓词 `pred`**！防“虚假唤醒”与“先 notify 后 wait 丢失通知” |
| `cv.wait_for(lk, dur, pred)` | 带超时等待；返回最终 `pred()` 是否为 `true` | `wait_until` 为绝对时间点版本 |
| `cv.notify_one()` / `cv.notify_all()` | 唤醒一个 / 全部等待线程 | 改完共享状态后再通知；通知时不必持锁（通常先解锁再 notify 减少无谓争抢） |

```cpp
// 最小消费者范式（lk 必须是 std::unique_lock）
std::unique_lock<std::mutex> lk(mtx);
cv.wait(lk, [&] { return !q.empty() || stopping; }); // 循环检查条件，无惧虚假唤醒
```

### 7.4 `<future>`：一次性异步结果通道

| 组件 | 作用 | 避坑 |
| --- | --- | --- |
| `std::promise<T>` | 生产者端：调 `set_value(v)` 或 `set_exception(ptr)` | 通过 `p.get_future()` 拿到配对 `future` |
| `std::future<T>` | 消费者端：`get()` 阻塞取结果（**只能调用一次**！） | 需多次/多线程读结果时调 `.share()` 转 `std::shared_future<T>` |
| `std::packaged_task<R(Args...)>` | 把可调用对象包装成任务并绑定 `future` | 线程池常用 |
| `std::async(policy, fn, args...)` | 启动异步任务并返回 `future` | **务必显式传 `std::launch::async`**（不传默认可能惰性延迟执行）；**丢弃返回值会导致析构阻塞同步执行！** |

### 7.5 `<atomic>`：原子操作与三种常用内存序

| 成员函数 | 含义 | 说明 |
| --- | --- | --- |
| `a.load(order)` / `a.store(val, order)` | 原子读 / 原子写 | 默认 `memory_order_seq_cst` |
| `a.exchange(val, order)` | 原子替换并返回旧值 | 常用实现简单标志位 |
| `a.fetch_add(d, order)` / `fetch_sub(d, order)` | 原子加减并返回**旧值** | `a++` 同样返回旧值 |
| `a.compare_exchange_weak(expected, desired)` | 若 `a == expected` 则改成 `desired` 返回 `true`；否则把 `expected` 刷成当前 `a` 返回 `false` | **可能虚假失败**，必须放在 `while` 循环里（常见于无锁链表/栈） |
| `a.compare_exchange_strong(expected, desired)` | 同上，但不允许虚假失败 | 单次条件切换用 `strong` |

**三大最常用 `memory_order` 速查：**

| 内存序 | 语义 | 适用场景 |
| --- | --- | --- |
| `memory_order_relaxed` | 仅保证本原子变量自身操作原子性与单变量修改序，**不约束其他读写重排** | 纯统计计数器（如 `total_requests.fetch_add(1, relaxed)`） |
| `memory_order_release`（写） / `memory_order_acquire`（读） | 写端 `release` 之前的普通读写不能越过它往后排；读端 `acquire` 之后的普通读写不能越过它往前排，**构成跨线程发布-订阅同步边** | 标志位发布数据（`data = 42; ready.store(true, release);` 配 `if (ready.load(acquire)) use(data);`） |
| `memory_order_seq_cst`（默认） | 除 acquire/release 外，所有线程看到同一个全局全序 | 默认最安全；**不确定时就用它** |

---

## 8. 十条高频避坑铁律速查

1. **只读查字典禁 `m[key]`**，用 `find` 或 C++20 `contains`。
2. **遍历容器时 `erase` 必须接返回值**：`it = c.erase(it);`；`remove`/`unique` 不真删，必配 `erase`。
3. **传给 `<cctype>` 的 `char` 必强转 `static_cast<unsigned char>(c)`**。
4. **`memset` 按字节填充**，只对 `0` 或 `-1` 安全，别用来填 `int` 数组的 `1`。
5. **`string_view` 与 `span` 是借用视图**，防悬垂、防无 `'\0'` 传给 C 函数。
6. **`vector` 扩容使旧指针/引用/迭代器全部失效**；`size()` 是无符号，小心 `v.size() - 1` 下溢。
7. **自定义比较器严禁 `<=` / `>=`**；`priority_queue` 里 `>` 是小顶堆。
8. **`accumulate` 返回类型看初值**（防溢出传 `0LL`）；浮点最小负值是 `numeric_limits<double>::lowest()`。
9. **测耗时用 `steady_clock`**，不用 `system_clock`；`endl` 频繁刷缓冲，批量输出用 `'\n'`。
10. **多线程 `cv.wait` 必带谓词**；`thread` 析构前必 `join`/`detach`（C++20 优先 `jthread`）；`atomic` 拿不准就保持默认 `seq_cst`。

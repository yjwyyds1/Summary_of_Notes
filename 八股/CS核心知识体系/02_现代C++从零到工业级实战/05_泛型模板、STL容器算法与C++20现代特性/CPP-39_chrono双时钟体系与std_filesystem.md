---
id: CPP-39
title: std::chrono 双时钟体系与 std::filesystem
aliases:
  - CPP-39
  - std::chrono
  - steady_clock
  - system_clock
  - std::filesystem
module: 05_泛型模板、STL容器算法与C++20现代特性
source_books:
  - "C++17 - The Complete Guide Ch.20 (Filesystem)"
  - "C++20 - The Complete Guide Ch.15 (Chrono Calendar/Timezone)"
  - "ISO/IEC 14882:2020 (C++20) [time], [filesystems]"
prerequisites:
  - "[[CPP-30_类模板特化偏特化与非类型模板参数]]"
  - "[[CPP-37_现代错误处理异常安全optional与variant]]"
status: todo
estimated_minutes: 35
tags:
  - cpp
  - chrono
  - filesystem
  - cpp17
  - cpp20
  - clock
---

# CPP-39：std::chrono 双时钟体系与 std::filesystem

> [!abstract] 🧭 本课定位
> 学完本课，你能彻底杜绝 NTP 校时导致的超时假死与时间单位混用事故，并写出跨平台、防目录穿越、无异常高频探测的文件系统代码。
> - **上一课**：[[CPP-38_C++20_Ranges惰性视图投影与dangling]] ｜ **下一课**：[[CPP-40_未定义行为UB三级边界与O2优化真相]]
> - **跨学科联动**：[[OS-07_VFS_inode页缓存与WAL崩溃一致性]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

在传统 C/C++ 系统编程里，时间和路径操作一直是线上事故的重灾区：

- **痛点 1：裸整数混用导致量纲灾难**。接口参数只写 `int timeout`，调用方以为单位是毫秒传了 `5000`，实现方按秒去睡，直接卡死 1 小时；不同模块间互相传值全靠注释祈祷。
- **痛点 2：拿挂钟算超时，被 NTP 校时一巴掌拍死**。用 `gettimeofday` 或 `system_clock` 算耗时和超时，一旦运维触发 NTP 时钟回拨（例如往前调回 2 秒），`end - start` 瞬间变成负数，无符号下溢成几十亿秒或导致连接池彻底假死。
- **痛点 3：手拼文件路径脆弱且易遭目录穿越**。手动拼 `dir + "/" + file` 跨 Windows/Linux 容易出双斜杠或反斜杠错乱；遇到用户传入 `/etc/passwd` 或 `../../key` 更会直接打穿沙盒目录。

理解 `<chrono>` 只需记住生活里的**两块表**：**`steady_clock` 是运动秒表**（只往前走绝不倒退，专测耗时与超时）；**`system_clock` 是墙上挂钟**（对齐标准北京时间，会被 NTP 校准跳变，专管日志日期与日历）。

> [!summary] ⚡ 核心结论
> 1. **双时钟红线分工**：**测耗时、做超时/定时器永远只用 `steady_clock`**；**打日志、算日期/时区才用 `system_clock`**；工程禁用 `high_resolution_clock`（标准不保证它单调）。
> 2. **零开销静态单位系统**：`duration<Rep, Period>` 内存里只存 1 个整数（8B），换算比例纯属编译期类型信息；细转粗截断（如 `ms -> s`）必须显式 `duration_cast`。
> 3. **`fs::path::operator/` 覆写特性**：用 `/` 拼路径虽自动补分隔符，但**右侧是绝对路径时会直接丢弃左侧基础路径**，拼接外部输入必须防目录穿越。
> 4. **双重载异常模型**：冷路径加载核心配置可用异常版重载；高频探测文件或遍历系统目录务必传 `std::error_code& ec` 走无异常路径。

---

## 二、核心原理分步讲透

### 2.1 `std::chrono` 三大抽象与零开销单位系统

`<chrono>` 的设计哲学是“把物理量纲编码进静态类型”，由三个严密咬合的组件构成：

```mermaid
flowchart TD
    A["std::chrono 体系"] --> B["Duration 时间段 (整数 Rep + 编译期比例 Period)"]
    A --> C["Clock 时钟 (提供 now() 与底层 tick 周期)"]
    A --> D["Time Point 时间点 (所属 Clock 纪元 + Duration)"]
    C --> C1["system_clock -> Linux CLOCK_REALTIME (可跳变/转日历)"]
    C --> C2["steady_clock -> Linux CLOCK_MONOTONIC (严格单调递增)"]
    C1 --> E["用途: 日志时间戳、HTTP Date、C++20 时区日历"]
    C2 --> F["用途: 接口耗时统计、超时控制、心跳/限流器"]
```

1. **`Duration` 为何零运行开销？**：`std::chrono::milliseconds` 本质上是 `duration<int64_t, std::milli>`。它的对象内存里**只存一个 8 字节的 `int64_t`**；分数比例 `std::ratio<1, 1000>` 完全写在模板参数里，运行期不占 1 字节。
2. **为什么粗转细隐式，细转粗必须 `duration_cast`？**：把 `1s` 转成 `1000ms` 只是乘 `1000`，绝不会丢精度，标准允许直接隐式转换；但把 `1500ms` 转成 `seconds` 会整除截断丢掉 `500ms`，标准在编译期直接拦截，逼你显式写 `duration_cast<seconds>(d)` 表态“我确认接受截断”（如果目标是浮点 `duration<double>`，不存在整数截断，也允许隐式转换）。
3. **`Time Point` 的跨时钟类型隔离**：每个时间点都绑定了自己的时钟模板参数（如 `steady_clock::time_point`）。试图把 `steady_clock::now() - system_clock::now()` 相减会直接在编译期报错，从根源消灭时钟混用。

### 2.2 双时钟实现原理：vDSO 零系统调用与 `high_resolution_clock` 陷阱

在 Linux x86-64 上调用 `steady_clock::now()` 到底有多快？很多人以为它会触发昂贵的内核系统调用，其实不然：

```mermaid
flowchart LR
    subgraph DUR["1. std::chrono::milliseconds (sizeof = 8B)"]
        D1["仅存 int64_t __r (8字节)"] --- D2["Period = std::ratio<1, 1000> 纯编译期类型, 运行期 0B"]
    end

    subgraph VDSO["2. Linux steady_clock::now() 执行路径 (~20ns)"]
        V1["用户态: steady_clock::now()"] --> V2["clock_gettime(CLOCK_MONOTONIC, &ts)"]
        V2 --> V3["vDSO 用户态共享页直接读 CPU TSC 寄存器 (无需 syscall 陷入内核!)"]
    end
```

为什么工业规范明确**禁止使用 `high_resolution_clock`**？因为 C++ 标准只说它是“精度最高的时钟”，却允许它直接作为 **`system_clock` 的别名**（不少主流标准库正是这么实现的）。如果代码里写了 `high_resolution_clock`，表面看似高精度测时，换个平台或库版本后一遇到 NTP 校时照样崩掉。

| 时钟类型 | 单调递增 (`is_steady`) | 底层 Linux 接口 | 能否转日历/`time_t` | 工程选型结论 |
| :--- | :--- | :--- | :--- | :--- |
| **`steady_clock`** | **保证 `true`** | `CLOCK_MONOTONIC` | 不能 | **测耗时、超时、定时器唯一选择** |
| **`system_clock`** | `false`（NTP 可回调） | `CLOCK_REALTIME` | **可以**（Unix Epoch） | **日志时间戳、日期/时区计算** |
| **`high_resolution_clock`** | **实现定义（无保证）** | 常为 `system_clock` 别名 | 实现定义 | **工程禁用**，显式选用前两者 |

### 2.3 `std::filesystem` 核心机制与工程防坑要点

C++17 `<filesystem>` 把不同操作系统的路径与文件元数据统一成了强类型接口，重点掌握四组区别：

| `filesystem` 组件/函数 | 核心作用 | 工程关键注意点 |
| :--- | :--- | :--- |
| `fs::path` | 跨平台路径表示 | Windows 下 `.c_str()` 返回 `const wchar_t*`，传传统 C 接口需用 `.string()` |
| `status` vs `symlink_status` | 查询文件类型 | `status` 会穿透追踪软链接指向的目标；判断自身是否为软链接必须用 `symlink_status` |
| `canonical` vs `weakly_canonical` | 消除 `.` / `..` 规范化 | `canonical` 要求整条路径已存在；`weakly_canonical` 允许尾部待创建的新文件名不存在 |
| `fs::space(p, ec)` | 查询挂载点磁盘空间 | 返回 `space_info{capacity, free, available}`，日志清理与磁盘监控必备 |

几乎每个 `<filesystem>` 查询和修改函数都有两个重载版本：**不传 `ec` 的版本**失败时抛出 `std::filesystem::filesystem_error` 异常；**传入 `std::error_code& ec` 的版本**失败时不抛异常，只把 OS 错误码写入 `ec`。在高频探测或递归扫描系统目录（极易遇到无权限的 `EACCES` 子目录）时，务必走 `ec` 版本避免异常开销与程序崩溃。

> [!note]- 🔎 进阶拓展：汇编零开销铁证、C++20 日历时区与原子换盘
> - **汇编零开销铁证（`g++ -O2 -S`）**：函数 `auto add_timeout(seconds s, milliseconds ms) { return s + ms; }` 编译后仅生成 2 条指令：`imul rdi, rdi, 1000; lea rax, [rdi+rsi]; ret`，与手写裸整数一模一样。
> - **C++20 原生 `<chrono>` 日历与时区**：支持编译期日期运算 `constexpr year_month_day d = 2026y / February / last;`（自动算 `2026-02-28`）；在 GCC 13+ / MSVC 19.30+ 下还可用 `zoned_time{current_zone(), tp}` 与 `std::format("{:%Y-%m-%d %H:%M:%S}", tp)` 彻底替代线程不安全的 `std::localtime`。
> - **原子替换配置文件**：`fs::copy_file` 默认遇到已存在目标会失败，需传 `fs::copy_options::overwrite_existing`；而在同一文件系统挂载点内更新配置，推荐先写临时文件再调 `fs::rename(tmp, target, ec)`，利用 POSIX 原子语义避免读者读到半截文件。

---

## 三、动手实践：分步拆解与可运行实验

下面将 `<chrono>` 与 `<filesystem>` 拆成 **3 个各自独立、20~30 行的微实验**，逐个编译运行并解读关键字段。

### 3.1 准备实验目录

**这一步干什么**：创建本课专属实验目录并切换到该目录。

```bash
mkdir -p ~/cs-lab/cpp-39 && cd ~/cs-lab/cpp-39
```

**参数与符号解释**：
- `mkdir -p`：若父目录不存在则递归创建，已存在时不报错。
- `&&`：仅当前面创建成功后再执行 `cd` 进入目标目录。

**预期输出**：静默完成，终端当前路径切换至 `~/cs-lab/cpp-39`。

---

### 3.2 实验 1：`duration` 零开销编译期换算与 `steady_clock` 测时

**这一步干什么**：编写 `exp1_steady_duration.cpp`，验证 `1s + 250ms` 在编译期直接折叠为 `1250ms`（且对象大小仅 8 字节），并用 `steady_clock` 测量 `sleep_for(10ms)` 的真实单调耗时。

```cpp
// exp1_steady_duration.cpp
#include <chrono>
#include <iostream>
#include <thread>

using namespace std::chrono_literals; // 引入 1s, 250ms, 10ms 字面量

int main() {
    constexpr auto total_wait = 1s + 250ms; // 编译期自动通分为 milliseconds
    static_assert(total_wait.count() == 1250, "Must be 1250ms at compile time");
    static_assert(sizeof(total_wait) == sizeof(total_wait.count())); // 仅 8B 整数
    std::cout << "1s + 250ms = " << total_wait.count()
              << "ms (sizeof=" << sizeof(total_wait) << "B)\n";

    auto start = std::chrono::steady_clock::now();
    std::this_thread::sleep_for(10ms);
    auto raw_diff = std::chrono::steady_clock::now() - start;

    // 细粒度(ns) -> 粗粒度(us) 会截断尾数，必须显式 duration_cast
    auto elapsed_us = std::chrono::duration_cast<std::chrono::microseconds>(raw_diff);
    // 转浮点秒 duration<double> 无整数截断，可直接隐式转换
    std::chrono::duration<double> elapsed_sec_fp = raw_diff;

    std::cout << "steady elapsed >= 9000us: " << std::boolalpha
              << (elapsed_us.count() >= 9000)
              << " (" << elapsed_sec_fp.count() << "s)\n";
    return 0;
}
```

**步骤 1：编译 `exp1_steady_duration.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_steady_duration.cpp -o exp1_steady_duration
```

- `-std=c++20`：启用 C++20 标准；`-O2 -Wall -Wextra`：开启优化与全面编译警告；`-o exp1_steady_duration`：指定输出可执行文件名称。
- **预期输出**：`static_assert` 编译期全部通过，静默生成 `exp1_steady_duration`。

**步骤 2：运行 `exp1_steady_duration`**

```bash
./exp1_steady_duration
```

- **预期输出与关键字段解读**：

```text
1s + 250ms = 1250ms (sizeof=8B)
steady elapsed >= 9000us: true (0.010xxx s)
```

- `sizeof=8B` 证明比例因子 `std::milli` 根本不占运行期内存；`0.010xxx s` 展示了操作系统调度唤醒后的真实毫秒级休眠时间。

---

### 3.3 实验 2：`system_clock` 挂钟纪元与 C++20 编译期日历校验

**这一步干什么**：编写 `exp2_system_calendar.cpp`，获取当前 `system_clock` 的 Unix 纪元秒数，并体验 C++20 新增的 `year_month_day` 合法性编译期校验。

```cpp
// exp2_system_calendar.cpp
#include <chrono>
#include <iostream>

int main() {
    auto wall_now = std::chrono::system_clock::now();
    auto unix_sec = std::chrono::duration_cast<std::chrono::seconds>(
        wall_now.time_since_epoch());
    std::cout << "Unix epoch seconds > 1700000000? "
              << std::boolalpha << (unix_sec.count() > 1700000000) << "\n";

    // C++20 原生日期类型：编译期直接构造并判断闰年合法性
    constexpr std::chrono::year_month_day valid_ymd = std::chrono::year{2026} / 11 / 22;
    constexpr std::chrono::year_month_day bad_leap  = std::chrono::year{2026} / 2 / 29;
    std::cout << "2026-11-22 valid? " << valid_ymd.ok()
              << ", 2026-02-29 valid? " << bad_leap.ok() << "\n";
    return 0;
}
```

**步骤 1：编译 `exp2_system_calendar.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_system_calendar.cpp -o exp2_system_calendar
```

- `-std=c++20` 是使用 `std::chrono::year_month_day` 与 `/` 日期拼装语法的必要参数。
- **预期输出**：编译静默通过，生成 `exp2_system_calendar`。

**步骤 2：运行 `exp2_system_calendar`**

```bash
./exp2_system_calendar
```

- **预期输出与关键字段解读**：

```text
Unix epoch seconds > 1700000000? true
2026-11-22 valid? true, 2026-02-29 valid? false
```

- 2026 年不是闰年，`bad_leap.ok()` 无需手动写闰年判断逻辑即可直接得出 `false`。

---

### 3.4 实验 3：`std::filesystem` 无异常探测与 `operator/` 覆写验证

**这一步干什么**：编写 `exp3_filesystem.cpp`，在系统临时目录创建一个沙盒文件读取大小，演示用 `std::error_code` 无异常探测不存在的文件，并直观演示 `operator/` 遇到绝对路径时如何覆写左侧目录。

```cpp
// exp3_filesystem.cpp
#include <filesystem>
#include <fstream>
#include <iostream>
#include <system_error>

namespace fs = std::filesystem;

int main() {
    std::error_code ec; // 传给文件系统接口，出错写入 ec 而不抛异常
    fs::path tmp_dir = fs::temp_directory_path(ec) / "cpp39_demo_sandbox";
    fs::create_directories(tmp_dir, ec);
    if (ec) {
        std::cerr << "Create dir failed: " << ec.message() << "\n";
        return 1;
    }

    fs::path file_path = tmp_dir / "metrics.log";
    {
        std::ofstream ofs(file_path); // fs::path 可直接传给 fstream
        ofs << "status=ok\n";
    }

    auto fsize = fs::file_size(file_path, ec);
    std::cout << "File: " << file_path.filename().string()
              << ", size=" << fsize << "B, ec=" << ec.value() << "\n";

    // 探测不存在的文件：失败时返回 static_cast<uintmax_t>(-1) 并设置 ec
    auto missing = fs::file_size(tmp_dir / "non_existent.bin", ec);
    std::cout << std::boolalpha << "Missing probe: size=" << missing
              << ", has_error=" << static_cast<bool>(ec) << "\n";

    ec.clear();
    fs::remove_all(tmp_dir, ec);

    // 演示 fs::path::operator/ 的绝对路径覆写行为
    fs::path joined_rel = fs::path("/var/log") / "app.log";
    fs::path joined_abs = fs::path("/var/log") / "/etc/passwd";
    std::cout << "Join rel: " << joined_rel.generic_string()
              << " | Join abs: " << joined_abs.generic_string() << "\n";
    return 0;
}
```

**步骤 1：编译 `exp3_filesystem.cpp`**

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_filesystem.cpp -o exp3_filesystem
```

- **预期输出**：编译静默通过，生成 `exp3_filesystem`（GCC 9+ 已内置 `<filesystem>` 无需额外 `-lstdc++fs`）。

**步骤 2：运行 `exp3_filesystem`**

```bash
./exp3_filesystem
```

- **预期输出与关键字段解读**：

```text
File: metrics.log, size=10B, ec=0
Missing probe: size=18446744073709551615, has_error=true
Join rel: /var/log/app.log | Join abs: /etc/passwd
```

- 探测不存在的文件时返回 `uintmax_t(-1)`（即 `18446744073709551615`）同时 `ec` 置为非零错误码，全程 **0 次异常栈展开**。
- 最后一行 `Join abs: /etc/passwd` 直观警醒你：左侧 `/var/log` 被右侧绝对路径彻底丢弃了！

> [!tip] 顺手小挑战（验证编译期防错护栏）
> 1. **截断拦截**：在 `exp1_steady_duration.cpp` 中删掉 `duration_cast<std::chrono::microseconds>` 直接写 `std::chrono::microseconds elapsed_us = raw_diff;`，编译器立刻报错拦截精度丢失。
> 2. **跨时钟隔离**：尝试加上 `auto bad = std::chrono::steady_clock::now() - std::chrono::system_clock::now();`，编译器直接拒绝不同时钟的时间点相减。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：用 `system_clock` 算耗时，或 `condition_variable::wait_until` 误传 `system_clock`

**原因解析**：`system_clock` 会受 NTP 自动校时或人工改表影响而向前/向后跳变。一旦往回跳变，耗时相减变负数、条件变量 `wait_until` 可能会多等甚至卡死。

```cpp
// ❌ 错误写法：挂钟回拨即引发耗时失真或等待假死
auto start = std::chrono::system_clock::now();
do_work();
auto elapsed = std::chrono::system_clock::now() - start;

cv.wait_until(lk, std::chrono::system_clock::now() + 5s);
```

```cpp
// ✅ 正确写法：测耗时认准 steady_clock，相对等待优先用 wait_for
auto start = std::chrono::steady_clock::now();
do_work();
auto elapsed = std::chrono::steady_clock::now() - start;

cv.wait_for(lk, 5s); // 标准库内部强制按单调时钟语义计时
```

### 4.2 踩坑 2：直接用 `base_dir / user_input` 拼接外部输入路径

**原因解析**：除了右侧为 `/etc/passwd` 这种绝对路径会直接覆盖丢弃 `base_dir` 外，传入 `../../secret.key` 也能通过 `..` 逃逸出预期沙盒目录。

```cpp
// ❌ 错误写法：无校验直接拼接外部路径，存在目录穿越漏洞
fs::path full = base_dir / user_input;
```

```cpp
// ✅ 正确写法：拦截绝对路径并用 weakly_canonical 归一化后校验前缀
fs::path base = fs::weakly_canonical(base_dir);
fs::path sub(user_input);
if (sub.is_absolute()) {
    throw std::invalid_argument("Absolute path forbidden");
}
fs::path full = fs::weakly_canonical(base / sub);
// 随后检查 full.native() 是否仍以 base.native() 开头（防 .. 穿越）
```

### 4.3 踩坑 3：遍历目录时只在构造函数传了 `ec`，循环步进却写了 `++it`

**原因解析**：构造函数传 `ec` 只保护“打开根目录”那一步不抛异常；在遍历途中一旦遇到无权限子目录（`EACCES`）或目录刚被删掉导致 IO 错误，裸写 `++it` 依然会直接抛出 `filesystem_error` 异常导致进程崩溃。

```cpp
// ❌ 错误写法：构造传了 ec，但 ++it 遇到坏块或无权限目录仍会抛异常崩溃
std::error_code ec;
for (auto it = fs::recursive_directory_iterator("/var", ec);
     it != fs::recursive_directory_iterator(); ++it) {}
```

```cpp
// ✅ 正确写法：配合 skip_permission_denied 并在步进时使用 it.increment(ec)
std::error_code ec;
auto opts = fs::directory_options::skip_permission_denied;
for (auto it = fs::recursive_directory_iterator("/var", opts, ec);
     !ec && it != fs::recursive_directory_iterator(); it.increment(ec)) {
    // 全程无异常安全遍历
}
```

---

## 五、自测与面试追问

1. 为什么工程规范要求禁用 `std::chrono::high_resolution_clock`？
2. `std::this_thread::sleep_for` 内部受系统挂钟（NTP 回拨）影响吗？那 `sleep_until` 呢？
3. 在遍历 `fs::directory_iterator` 时，为什么构造函数传了 `ec` 之后，循环步进也必须改用 `it.increment(ec)`？

> [!tip]- 💡 点击查看解析
> 1. **标准未保证其单调性**：C++ 标准允许 `high_resolution_clock` 仅作为 `system_clock` 的类型别名（事实上在主流 libstdc++ 等实现中它就是 `system_clock`）。这会导致同一份代码暗藏随 NTP 校时跳变的风险，工程上应明确按需求二选一使用 `steady_clock` 或 `system_clock`。
> 2. **`sleep_for` 单调 vs `sleep_until` 看时钟类型**：标准明确规定 `sleep_for(duration)` 内部必须采用单调时钟语义计时，不受系统挂钟往前/往回调整的干扰；而 `sleep_until(time_point)` 则完全取决于你传入的时钟类型，做相对延迟请务必传 `steady_clock::now() + 5s`。
> 3. **防止遍历中途抛异常**：构造函数传 `ec` 仅仅保护了“打开起始目录流”那一次系统调用；在后续循环每次读取下一条目录项（`readdir`）时如果发生权限不足或磁盘/网络文件系统 IO 错误，不带参数的 `++it` 无处返回错误码，只能抛出 `std::filesystem::filesystem_error` 异常；唯有调用 `it.increment(ec)` 才能全程走无异常通道。

---

## 六、本课通关打卡

- [ ] 彻底记住 `steady_clock`（耗时/超时）与 `system_clock`（日志/日历）的红线分工，放弃 `high_resolution_clock`
- [ ] 能熟练使用 `chrono_literals`、`duration_cast`、无截断浮点 `duration<double>` 与 C++20 `year_month_day`
- [ ] 掌握 `fs::path::operator/` 绝对路径覆写陷阱、目录穿越防御，以及 `error_code` + `it.increment(ec)` 无异常遍历写法

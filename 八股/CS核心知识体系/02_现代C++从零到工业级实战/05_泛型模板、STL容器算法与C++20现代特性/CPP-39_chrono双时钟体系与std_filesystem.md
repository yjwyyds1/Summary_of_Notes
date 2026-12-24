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
  - "[[CPP-14_文件流状态位与C++20_std_format]]"
  - "[[CPP-19_运算符重载规范与C++20三路比较]]"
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

# CPP-39　给回放记录时间并定位输入文件

第 39 站 / 40　[课程地图](<../README.md>) · [下一站 CPP-40](<CPP-40_未定义行为UB三级边界与O2优化真相.md>)

**学完要能做到**　区分墙上时间、持续量和截止点，诊断相对路径与文件错误。

**先修**　[CPP-14 读取文件、区分流状态并生成报告](<../02_复合类型、借用视图与内存生命周期/CPP-14_文件流状态位与C++20_std_format.md>) · [CPP-19 给价格定义加法和排序](<../03_RAII、面向对象与多态底层机制/CPP-19_运算符重载规范与C++20三路比较.md>) · [CPP-37 缺失、失败与一次完整提交](<CPP-37_现代错误处理异常安全optional与variant.md>)

## 先解决一个问题

同事报告一次回放耗时为负，而你在另一台机器上连文件都找不到。这两个问题有共同的起点。一个数字没有说明对应哪个时间原点，一串相对路径也没有说明从哪个目录出发。把参照系一起记录下来，结果才有解释。

### 用带单位的类型代替裸数字

duration 表示一段时间，包含计数和每个计数对应多少秒的比例。milliseconds{1500} 表示 1500 个千分之一秒。time_point 是某个时钟原点加上一段持续量。同一时钟的两个时间点相减得到持续量，时间点加持续量得到新的时间点。system_clock 适合记录现实日期时间，系统校时可能使读数跳变。steady_clock 适合测经过的时间，不能把它的原点当成现实日期。

### 截止点只计算一次

预算 100 毫秒，第一次等了 60 毫秒。如果每次重试都重新给 100 毫秒，累计就可能远超预算。先记录 start，再算 deadline，每轮比较 now 与 deadline，仅在尚未到期时计算剩余量。若接口只接受整数毫秒，duration_cast 对整数目标向零截断。还剩 0.8 毫秒时得到 0，如何解释 0 取决于接口，需明确是立即返回还是另有含义。

## 跟踪一次执行

```mermaid
flowchart LR
    N0["起点加预算"] --> N1["与当前点相减"] --> N2["检查余量"] --> N3["组合输出路径"]
```

| 相对开始时刻 | 到期判断 | 可用预算 |
| --- | --- | --- |
| 0毫秒 | 未到 | 100毫秒 |
| 60毫秒 | 未到 | 40毫秒 |
| 99毫秒 | 未到 | 1毫秒 |
| 100毫秒 | 已到 | 0毫秒 |

### 对照代码读懂每一步

100ms 是带类型的字面量，命名空间引入只在函数内部生效。实验用人为构造的时间点精确验证边界，测真实任务时再把起止点换成两次 now()。文件名测试只比较最后一段，既没有创建 data 目录，也没有证明 today.txt 可读。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 标准库 / 时间与文件系统接口速查表

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| --- | --- | --- | --- |
| `std::chrono::steady_clock` / `system_clock` / `.now()` / `.time_since_epoch()` | `<chrono>`（C++11） | **`steady_clock`**：单调递增，专用于**耗时与超时截止点**；**`system_clock`**：墙上挂钟（受 NTP 校时影响可能跳变），专用于**现实日期与 Unix 纪元时间戳**。 | 禁止不同时钟的 `time_point` 相减（编译期拦截）；慎用 `high_resolution_clock`（常只是前两者别名，不保证单调）。 |
| `std::chrono::duration<Rep, Period>` / `duration_cast<To>(d)` / `.count()` / `chrono_literals` (`1s`/`250ms`/`100ms`/`10ms`) | `<chrono>`（C++11；字面量 C++14） | `duration` 为带编译期比例单位的持续量（如 `sizeof(1s + 250ms) == 8B`）；`duration_cast` 整数转换**向零截断**（细转粗必须显式调用）；浮点 `duration<double>` 可无截断隐式转换。 | 负值分窗需向负无穷取整时用 **`std::chrono::floor`**（C++17）；使用字面量前需 `using namespace std::chrono_literals;`。 |
| `std::chrono::year_month_day` / `std::chrono::year` / `.ok()` | `<chrono>`（**C++20**） | C++20 原生日历类型，支持 `year{2026} / 11 / 22` 编译期构造与闰年合法性校验（`2026-02-29` 的 `.ok()` 为 `false`）。 | **C++17 无日历/时区库**，不能编译 `year_month_day`；需退回传统 `<ctime>` 或第三方 `date` 库。 |
| `std::filesystem::path`：`operator/` / `operator/=` / `.filename()` / `.string()` / `.generic_string()` / `.lexically_normal()` | `<filesystem>`（**C++17**） | 跨平台路径对象（构造与拼接**不访问磁盘**）；`generic_string()` 统一用 `/` 分隔符输出；`lexically_normal()` 仅词法化简（遇到符号链接可能偏离真实目标）。 | **核心避坑**：`operator/` 右侧是**绝对路径**（如 `fs::path("/var/log") / "/etc/passwd"`）会**直接丢弃左侧**！ |
| `temp_directory_path(ec)` / `create_directory(p, ec)` / `file_size(p, ec)` / `remove(p, ec)` | `<filesystem>`（**C++17**） | 传 `std::error_code& ec` 走无异常错误路径：`file_size` 失败返回 `static_cast<uintmax_t>(-1)`（`18446744073709551615`）并置位 `ec`，必须先查 `ec` 再用返回值。 | 先查 `exists` 再打开存在 TOCTOU 竞态，应直接打开文件并检查流状态。 |
| `std::error_code`：`.message()` / `.value()` / `.clear()` / `bool(ec)` | `<system_error>`（C++11） | 保存操作系统/库错误码而不抛出异常；复用前注意 `ec.clear()`。 | GCC 9+ 默认内置 `<filesystem>`，无需再手动链接 `-lstdc++fs`。 |
| `std::ofstream` / `std::this_thread::sleep_for` / `std::cout` / `std::cerr` / `assert` | `<fstream>` / `<thread>` / `<iostream>` / `<cassert>` | 文件输出流（直接接收 `fs::path`）、线程休眠、标准输出/错误流与运行期断言。 | Windows 文本模式 `\n` 会转为 `\r\n`（2B），故同一份 `"status=ok\n"` 在 Windows 常见为 11B、Linux 为 10B。 |

### 2. 编译与终端命令参数拆解表

| 命令 / 参数 / 符号 | 含义与作用 | 避坑 / 版本与平台备注 |
| --- | --- | --- |
| `g++ -std=c++20` | 启用 C++20 标准（实验 2 `year_month_day` **必需**）。 | `<filesystem>` 与主实验/`exp1`/`exp3` 在 **C++17**（`-std=c++17`）下即可编译；GCC 8 需追加 `-lstdc++fs`。 |
| `-O2` / `-Wall -Wextra -pedantic-errors` / `-o <file>` | 二级优化、全面警告、严格报错非标准扩展、指定输出文件名。 | `exp1` 若删掉 `duration_cast` 直接转整数微秒会被编译器拦截精度丢失。 |
| `mkdir -p` / `&&` / `cd` / `./` / `.\demo.exe` | 递归建目录、成功后切目录、从当前目录运行程序。 | 相对路径依赖进程当前工作目录，排障时务必记录 `current_path`。 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

## 主实验

<!-- lesson:main -->
```cpp
#include <cassert>
#include <chrono>
#include <filesystem>
int main() {
    // 用可控的起点避免真实等待引入调度误差。
    using namespace std::chrono;
    using namespace std::chrono_literals;
    // 固定时间点模拟两次采样，测试无需真的等待。
    const auto start = steady_clock::time_point{};
    auto deadline = start + 100ms;
    auto now = start + 60ms;
    assert(deadline - now == 40ms && now < deadline);
    std::filesystem::path dir{"data"};
    auto file = dir / "today.txt"; // 只构造路径，不要求文件已存在。
    assert(file.filename() == "today.txt");
}
```

本例用断言核对结果。开启断言运行时，正常结束没有标准输出，进程状态为 0。把一个预期值改错再运行，定位最先失败的条件，随后恢复。

### 路径组合和真实访问分开

filesystem::path 保存路径，斜杠运算符按路径规则拼接分量。相对路径通常从进程当前工作目录解析，IDE 的运行目录可能与源码目录不同。lexically_normal 只按字符串分量化简，不访问磁盘。遇到符号链接时化简可能改变实际指向。需要知道文件是否可读时直接尝试打开并检查流状态。提前查 exists 到打开之间文件仍可能改变。

### 把环境问题变成可复查的记录

分别从工程根和构建目录启动，记录 current_path、传入的原始参数与打开结果。文件系统查询的 error_code 重载可在失败时返回错误，先看 ec 再解释结果。如果两个启动点读到同名不同文件，把实验改成显式传入绝对路径再对照。

### 把本课用在回放程序里

从命令行接受路径，检查找不到文件的路径。 [查看分步任务与验收样本](<../行情回放实践.md>)

### 读时间与文件错误时区分层次

| 问题 | 可观察证据 | 后续判断 |
| --- | --- | --- |
| 耗时是否为正 | 稳定时钟的差值 | 短任务可能得到零个刻度 |
| 日期是否可展示 | 系统时间点 | 还要确定时区与格式 |
| 目录是否如预期 | 当前工作目录和路径分量 | 不能凭拼接成功推断可读取 |
| 文件大小查询失败 | error_code | 失败哨兵不能当作真实字节数 |

## 用同一条规则解释更多情况

先尝试回答“高分辨率时钟一定适合计时吗？” 再挑下面的实验验证。每个编号对应一份独立程序。先按题目前的任务作出预测。在 Obsidian 中展开题名查看图解、源码和追问。

<!-- roadmap135:begin -->
### P068

把剩余时间从微秒转成毫秒。让结果恰好小于一毫秒，检查截断是否提前触发超时。

> [!example]- 时钟与时间单位 · Date / Time
> C++20 · 已编译运行
>
> **机制与边界**
>
> steady_clock 计算耗时，system_clock 记录时间点。1500 毫秒转换为整数秒丢掉 500 毫秒。日历日期转本地时刻时还需明确时区及重复时刻处理策略。
>
> time_point 绑定时钟与纪元，duration 只表示长度。相同时钟的两个时刻相减得到长度。单位换算由比例完成，整数目标会向零截断。
>
> **执行图解**
>
> ```mermaid
> flowchart LR
>     N0["1500毫秒"]
>     N0 --> N1["整数秒1"]
>     N1 --> N2["剩余500毫秒"]
>     N2 --> N3["浮点秒1.5"]
> ```
>
> **完整实验**
>
> 将下面的程序保存为 `demo.cpp`。用 `g++ -std=c++20 -Wall -Wextra -pedantic-errors demo.cpp -o demo.exe` 编译，PowerShell 中执行 `.\demo.exe`。保留断言，勿定义 `NDEBUG`。
>
> ```cpp
> #include <cassert>
> #include <chrono>
>
> // time_point 绑定时钟与纪元，duration 只表示长度。
> using namespace std::chrono;
>
> int main() {
>     // 先用整数秒观察截断，再用浮点秒观察保留的小数部分。
>     milliseconds d{1500};
>     auto sec = duration_cast<seconds>(d);
>
>     duration<double> precise = d;
>
>     // 预期结果　整秒为 1，剩余 500 毫秒
>     assert(sec.count() == 1 && d - sec == milliseconds{500} && precise.count() == 1.5);
> }
> ```
>
> **预期结果**　整秒为 1，剩余 500 毫秒。
>
> **面试自测**
>
> **时间点和时间段为什么要分类型？**
>
> > [!answer]- 展开参考回答
> > time_point 绑定时钟与纪元，duration 只表示长度。结合程序说明时，先用整数秒观察截断，再用浮点秒观察保留的小数部分。
>
> **实战练习**
>
> 对 -1500 毫秒分别用 duration_cast 和 floor 到秒，预期 -1 与 -2。
>
> > [!tip]- 验收思路与错误定位
> > 整数 duration_cast 将负值向零截断，floor 则向负无穷方向取整。在把时间戳划分为固定窗口时，零点之前的事件需要尤其注意这一位差异。
>
> **验证范围**　本机 MinGW GCC 13.1.0，C++20，完整 C++ 程序退出码为 0。改写练习由读者独立完成。
<!-- roadmap135:end -->

### 到其他章节验证

以下是可选的复习任务。尚未学到涉及的概念时，先沿主线往下走。

- [P124 spdlog过滤与刷新](<../08_第三方库实训/P124_spdlog过滤与刷新.md#P124>)　把日志过滤阈值与缓冲刷新分开试验。没有看到日志时判断是未生成还是尚未刷新。 完成主线后按项目需要选做。
- [P125 gRPC截止时间](<../08_第三方库实训/P125_gRPC截止时间.md#P125>)　给一次请求设总截止点，比较多次重试共享预算和每次重置预算的实际差别。 完成主线后按项目需要选做。
- [P134 Orbit采样实验](<../08_第三方库实训/P134_Orbit采样实验.md#P134>)　以同一负载比较多轮采样，区分墙上经过时间、热点函数与采样波动。 完成主线后按项目需要选做。

## 合上代码做一次复盘

**面试问题**　高分辨率时钟一定适合计时吗？

> [!tip]- 回答与理由
> 分辨率说明可表达的刻度，单调性说明读数是否倒退。high_resolution_clock 可能是其他时钟的别名。测短任务要重复采样并检查结果是否真的被使用，单次读数还包括读时钟等开销。

**独立练习**　把预算改为 1500 微秒，比较经过 1499 和 1500 微秒。

> [!success]- 验收与解法
> 前者还剩 1 微秒，转为整数毫秒得到 0，后者确实到期。先比较原精度的时间点，再决定报告用什么单位。用构造的时间点测试可避免依赖系统调度。

**下一步**　[CPP-40 给程序的每一次访问和计算写出依据](<CPP-40_未定义行为UB三级边界与O2优化真相.md>)。下一课要解决的问题是如何区分三种行为边界，先证明加法、访问与对象寿命合法再执行。

## 第二遍精读与对照实验

建议读完[CPP-40 给程序的每一次访问和计算写出依据](<CPP-40_未定义行为UB三级边界与O2优化真相.md>)再回来。以下保留分文件实验，命令按 Bash 书写，另建空目录操作。环境相关的布局、计时、分配次数和诊断以实际观察为准。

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

**这一步干什么**：编写 `exp3_filesystem.cpp`，在系统临时目录创建一个沙盒文件读取大小，演示用 `std::error_code` 接收文件系统错误并探测不存在的文件，并直观演示 `operator/` 遇到绝对路径时如何覆写左侧目录。

```cpp
// exp3_filesystem.cpp
#include <filesystem>
#include <fstream>
#include <iostream>
#include <system_error>

namespace fs = std::filesystem;

int main() {
    std::error_code ec; // 传给文件系统接口，出错写入 ec 而不抛异常
    fs::path tmp_dir = fs::temp_directory_path(ec);
    if (ec) return 1;
    tmp_dir /= "cpp39_demo_sandbox";
    // 在私人实验环境运行。已有同名目录时退出，避免覆盖旧文件。
    if (!fs::create_directory(tmp_dir, ec)) {
        std::cerr << "Directory exists or creation failed: " << ec.message() << "\n";
        return 1;
    }

    fs::path file_path = tmp_dir / "metrics.log";
    {
        std::ofstream ofs(file_path); // fs::path 可直接传给 fstream
        ofs << "status=ok\n";
        ofs.close();
        if (!ofs) return 2;
    }

    auto fsize = fs::file_size(file_path, ec);
    if (ec) return 5;
    std::cout << "File: " << file_path.filename().string()
              << ", size=" << fsize << "B, ec=" << ec.value() << "\n";

    // 探测不存在的文件：失败时返回 static_cast<uintmax_t>(-1) 并设置 ec
    auto missing = fs::file_size(tmp_dir / "non_existent.bin", ec);
    std::cout << std::boolalpha << "Missing probe: size=" << missing
              << ", has_error=" << static_cast<bool>(ec) << "\n";

    ec.clear();
    if (!fs::remove(file_path, ec)) return 3;
    if (!fs::remove(tmp_dir, ec)) return 4;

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
File: metrics.log, size=11B, ec=0
Missing probe: size=18446744073709551615, has_error=true
Join rel: /var/log/app.log | Join abs: /etc/passwd
```

- 探测不存在的文件时返回 `uintmax_t(-1)`（即 `18446744073709551615`）同时 `ec` 置为非零错误码，全程 **0 次异常栈展开**。
- 最后一行 `Join abs: /etc/passwd` 直观警醒你：左侧 `/var/log` 被右侧绝对路径彻底丢弃了！

> [!tip] 顺手小挑战（验证编译期防错护栏）
> 1. **截断拦截**：在 `exp1_steady_duration.cpp` 中删掉 `duration_cast<std::chrono::microseconds>` 直接写 `std::chrono::microseconds elapsed_us = raw_diff;`，编译器立刻报错拦截精度丢失。
> 2. **跨时钟隔离**：尝试加上 `auto bad = std::chrono::steady_clock::now() - std::chrono::system_clock::now();`，编译器直接拒绝不同时钟的时间点相减。

---

Windows 文本模式可能把换行写成两个字节，本次得到 11 字节。单字节换行环境通常得到 10 字节。若实验目录已存在，程序会提前退出，换一个新的私有实验目录再试。

## 学习记录

下列打卡沿用原有进度。已勾选表示过去做过对应实验。

- [ ] 彻底记住 `steady_clock`（耗时/超时）与 `system_clock`（日志/日历）的红线分工，放弃 `high_resolution_clock`
- [ ] 能熟练使用 `chrono_literals`、`duration_cast`、无截断浮点 `duration<double>` 与 C++20 `year_month_day`
- [ ] 掌握 `fs::path::operator/` 绝对路径覆写陷阱、目录穿越防御，以及 `error_code` + `it.increment(ec)` 无异常遍历写法

## 规则依据

[C++20 工作草案 N4861 · time.clock.steady](https://github.com/cplusplus/draft/blob/n4861/source/time.tex#L3431)　核对要点为稳定时钟的单调性与稳定节拍。2026-12-15 对照草案源文件。书单供延伸阅读。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-38_C++20_Ranges惰性视图投影与dangling]]
- **下一课**　[[CPP-40_未定义行为UB三级边界与O2优化真相]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

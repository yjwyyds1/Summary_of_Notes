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

# CPP-39：`std::chrono` 双时钟体系与 `std::filesystem`

> [!abstract] 本课定位
> - **核心目标**：掌握 `<chrono>` 强类型时间单位与双时钟分工（`steady_clock` 测耗时/超时 vs `system_clock` 挂钟/日历）、截止点预算计算、`duration_cast` 与 `floor` 截断差异，以及 `<filesystem>` 路径拼接安全陷阱（`operator/` 绝对路径覆写）、无异常 `std::error_code` 重载与 TOCTOU 规避。
> - **先修**：[[CPP-14_文件流状态位与C++20_std_format]] · [[CPP-19_运算符重载规范与C++20三路比较]] · [[CPP-37_现代错误处理异常安全optional与variant]]
> - **版本说明**：`<chrono>` 基础时钟与 `duration` 为 C++11（字面量 `1s` `10ms` 为 C++14，`floor` 为 C++17，日历 `year_month_day` 与时区为 **C++20**）；`<filesystem>` 为 **C++17**（GCC 8 及更老版本需额外链接 `-lstdc++fs`，GCC 9+ 已内置）。
> - **上一课**：[[CPP-38_C++20_Ranges惰性视图投影与dangling]] ｜ **下一课**：[[CPP-40_未定义行为UB三级边界与O2优化真相]]

---

## 一、`std::chrono`：用强类型消灭单位混用与负耗时

裸数字 `int timeout = 100;` 从不告诉你它是秒还是毫秒，也不知道参考哪个时钟原点。`<chrono>` 把时间拆成三个强类型概念：

- **`duration`（时间段）**：计数 + 编译期比例因子 `std::ratio`（例如 `1s + 250ms` 编译期通分为 `1250ms`，对象大小仅 `8B` 整数，零额外开销）。
- **`clock`（时钟）**：定义原点（Epoch）和节拍。
- **`time_point`（时间点）**：绑定某个具体时钟的原点 + 一段 `duration`。**不同时钟的时间点不能相减**（编译期直接拦截）。

### 三大时钟严格分工

| 时钟 | 是否保证单调 | 适用场景 | 踩坑后果 |
| --- | --- | --- | --- |
| `steady_clock` | **保证永不回退** | 测耗时、超时截止点 `deadline` | 不能当现实日期展示 |
| `system_clock` | 不保证（受 NTP 校时影响） | 日志时间戳、Unix 纪元、C++20 日历 | NTP 回拨会导致耗时变负数 |
| `high_resolution_clock` | **不保证**（常为前两者别名） | **不推荐直接使用** | 别名成 `system_clock` 时踩回拨坑 |

```mermaid
flowchart TD
    A["需要使用时间"] --> B{"是测耗时/设超时，还是记现实日期?"}
    B -- "测耗时 / 超时 deadline" --> C["std::chrono::steady_clock"]
    C --> D["先算一次总 deadline，每轮算 deadline - now()"]
    B -- "日志时间戳 / 日期" --> E["std::chrono::system_clock"]
    E --> F["C++20 可配合 year_month_day 与时区"]
```

---

## 二、单位转换、截断与截止点模板

### P068

`duration` 单位转换遵守“**无损隐式放行，有损必须显式转换**”：

- 细 → 粗（如 `milliseconds` 转 `seconds`）必须显式调用 `duration_cast<seconds>(d)`（向零截断），或 C++17 `std::chrono::floor<seconds>(d)`（向负无穷取整）。
- 转浮点秒 `duration<double>` 不会截断整数位，可直接隐式转换。

```cpp
#include <chrono>   // std::chrono::steady_clock duration_cast floor year_month_day
#include <iostream> // std::cout

int main() {
    using namespace std::chrono;
    using namespace std::chrono_literals; // C++14：引入 1s 250ms 100ms 字面量

    // 1. 编译期自动通分为 milliseconds，比例因子不占运行期内存
    constexpr auto total = 1s + 250ms;
    static_assert(total.count() == 1250);

    // 2. 正数与负数截断差异（P068）：duration_cast 向零截断，floor 向负无穷取整
    milliseconds pos{1500};
    milliseconds neg{-1500};
    std::cout << "1500ms -> cast=" << duration_cast<seconds>(pos).count() << "s "
              << "remain=" << (pos - duration_cast<seconds>(pos)).count() << "ms\n"; // 1s 500ms
    std::cout << "-1500ms -> cast=" << duration_cast<seconds>(neg).count() << "s "
              << "floor=" << floor<seconds>(neg).count() << "s\n"; // -1s -2s

    // 3. 总截止点只算一次：避免多次重试每次都重置 100ms 导致总超时翻倍
    const auto start = steady_clock::now();
    const auto deadline = start + 100ms;
    const auto now = start + 60ms; // 模拟已过 60ms
    if (now < deadline) {
        auto left_ms = duration_cast<milliseconds>(deadline - now).count();
        std::cout << "remaining=" << left_ms << "ms\n"; // 40ms
    }

    // 4. C++20 原生日历类型（C++17 无此特性，需退回平台安全的 gmtime_r/localtime_r）
    constexpr year_month_day ok_date = year{2026} / 11 / 22;
    constexpr year_month_day bad_leap = year{2026} / 2 / 29;
    std::cout << "ok=" << ok_date.ok() << " bad_leap=" << bad_leap.ok() << '\n'; // 1 0
}
```

> [!note]- 可选补充（P068）：剩 `0.8ms` 转整数毫秒会怎样？
> `duration_cast<milliseconds>` 向零截断会得到 `0`，容易被误判为“已超时”。**先在原高精度时间点上比较 `now < deadline`**，再决定对外显示或传递的整数单位。

---

## 三、`std::filesystem`：路径拼接陷阱与无异常探测（C++17）

需要 `#include <filesystem>`（C++17）和 `#include <system_error>`（C++11）。

### 1. 常用路径操作与 `operator/` 大坑

- `fs::path` 只负责管理路径字符串分量，**构造或拼接路径不会访问磁盘，也不证明文件存在**。
- **高频安全陷阱**：`operator/` 在右侧是**相对路径**时自动补平台分隔符拼接；但如果右侧是**绝对路径**（如 `"/etc/passwd"` 或带盘符），它会**直接丢弃左侧路径，完全返回右侧路径**！
  - 处理外部用户输入文件名时，必须校验不是绝对路径，并配合 `lexically_normal()` 或 `weakly_canonical()` 确认结果仍在 `base_dir` 之下（防目录穿越）。
- `filename()` 取文件名；`generic_string()` 输出统一使用 `/` 的跨平台字符串。
- `lexically_normal()` 仅做词法化简，不访问磁盘；存在符号链接时化简结果可能改变真实指向。

### 2. 双重载设计：抛异常 vs `std::error_code`

绝大多数 `<filesystem>` 函数都提供两个版本：
- **不传 `ec`**：失败时直接抛 `std::filesystem::filesystem_error`（注意：即使 `fs::exists(p)` 在无权限时也会抛异常！）。
- **传 `std::error_code& ec`**：失败时写入 `ec` 并返回哨兵值（例如 `file_size` 失败返回 `static_cast<uintmax_t>(-1)`），**零异常开销**。

**工程原则**：文件缺失、权限不足属于常态分支，优先使用 `std::error_code` 重载；复用同一个 `ec` 对象前记得 `ec.clear()`。另外，**不要“先 `exists()` 再打开”**（存在 TOCTOU 竞态窗口：检查完文件可能就被删掉了），正确做法是**直接打开文件并检查流状态**。

```cpp
#include <filesystem>   // std::filesystem（C++17）
#include <fstream>      // std::ifstream
#include <iostream>     // std::cout
#include <system_error> // std::error_code

namespace fs = std::filesystem;

int main() {
    // 1. 演示 operator/ 遇到绝对路径直接丢弃左侧的陷阱
    fs::path p_rel = fs::path("/var/log") / "app.log";
    fs::path p_abs = fs::path("/var/log") / "/etc/passwd";
    std::cout << "rel=" << p_rel.generic_string()
              << " abs=" << p_abs.generic_string() << '\n';
    // 输出：rel=/var/log/app.log abs=/etc/passwd

    // 2. 无异常探测文件大小：先看 ec，绝不能把失败哨兵 uintmax_t(-1) 当真实字节数
    std::error_code ec;
    auto sz = fs::file_size("data/today.txt", ec);
    if (ec) {
        std::cout << "probe failed: " << ec.message() << '\n';
    } else {
        std::cout << "size=" << sz << "B\n";
    }

    // 3. 读取文件直接打开检查流状态，避免先 exists() 再 open() 的 TOCTOU 竞态
    std::ifstream ifs("data/today.txt");
    if (!ifs) {
        std::cout << "open failed\n";
    }
    // 注：Windows 文本模式下 '\n' 写入后会变成 '\r\n'（2 字节），与 Linux 字节数差 1
}
```

---

## 四、笔试找 Bug：错对同框

```cpp
// Wrong 1: 用 system_clock 算耗时或等待 deadline（NTP 回拨会导致负数或长时死等）
// auto t0 = std::chrono::system_clock::now();
// Fix: 改用 std::chrono::steady_clock::now()

// Wrong 2: 不同时间单位直接隐式截断赋值，或不同时钟相减
// std::chrono::milliseconds ms = 1500ms;
// std::chrono::seconds s = ms; // 编译错误！必须 duration_cast<seconds>(ms)
// auto bad = steady_clock::now() - system_clock::now(); // 编译错误！

// Wrong 3: 未校验用户输入直接 base / user_path
// fs::path target = base_dir / user_input; // 若 user_input 是 "/etc/passwd"，base_dir 被完全丢弃！

// Wrong 4: 以为 fs::exists(p) 绝不抛异常
// if (fs::exists(secret_dir)) { ... } // 无权限时无 ec 版本照样抛 filesystem_error！
```

---

## 五、记忆锚点速记卡

- **双时钟红线**：耗时超时必用 `steady_clock`，日志日历必用 `system_clock`，放弃 `high_resolution_clock`。
- **总截止点**：`deadline = start + budget` 只算一次，每轮先比原精度 `now < deadline`。
- **截断方向**：`duration_cast` 向零截断，C++17 `floor` 向负无穷取整；转 `duration<double>` 免强转。
- **路径与探测**：`operator/` 右侧绝对路径会吞掉左侧；常态探测用 `error_code` 重载（先查 `ec`）；直接打开文件避 TOCTOU。
- **版本分界**：`year_month_day` 与时区为 C++20，`<filesystem>` 为 C++17。

更多 `<chrono>` `<filesystem>` 速查见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]。

---

## 本章高频基础八股问答

先合上正文口述核心结论，再展开核对，把薄弱题记进 0–3 分表。

### 1. [基础必答] `system_clock` `steady_clock` `high_resolution_clock` 有什么区别？测耗时必须用哪个？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `system_clock` 是墙上时间，受 NTP 校时或夏令时影响可能回跳，用于日志时间戳与日历；`steady_clock` 保证单调递增永不回退，**测耗时和超时必须用 `steady_clock`**；`high_resolution_clock` 标准不保证单调，常常只是前两者的别名，不推荐直接使用。

### 2. [基础必答] `duration` 转换何时可隐式、何时必须 `duration_cast`？`duration_cast` 与 `floor` 对负数有何区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 无损转换（如 `seconds` → `milliseconds` 或转浮点 `duration<double>`）可隐式进行；可能截断的反向转换（如 `milliseconds` → `seconds`）必须显式 `duration_cast`。对 `-1500ms` 转秒，`duration_cast` 向零截断得 `-1s`，C++17 `floor` 向负无穷取整得 `-2s`。

### 3. [易混辨析] 为什么时间点 `time_point` 和时间段 `duration` 要分成两种类型？为什么重试超时不能每轮重新算 `now() + budget`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `time_point` 绑定了时钟与原点，`duration` 只表示长度，分开后编译器能拦截“两个不同时钟相减”或“两个时间点相加”等无意义运算。重试时若每轮重置 `budget`，累计等待会远超总预算；应记录一次 `deadline = start + budget`，每轮比较 `now < deadline` 并计算剩余量。

### 4. [基础必答] `std::filesystem::path::operator/` 拼接路径时有什么安全陷阱？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 右侧是相对路径时智能补分隔符拼接；但如果右侧是**绝对路径**（如 `"/etc/passwd"` 或带盘符），它会**直接丢弃左侧路径**只返回右侧。拼接外部用户输入前必须拒绝绝对路径并规范化校验仍在允许目录内（防目录穿越）。

### 5. [易混辨析] `<filesystem>` 双重载（抛异常 vs `std::error_code`）怎么选？为什么不建议“先 `exists` 再打开”？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 文件缺失、权限不足属于常态分支，优先传 `std::error_code& ec`（不抛异常，先判 `ec` 再用返回值；无 `ec` 的 `exists` 在无权限时也会抛 `filesystem_error`）。“先 `exists` 再 `open`”存在 TOCTOU 竞态窗口（中间文件可能被删或改权限），应直接打开并检查流状态。

### 6. [版本对照] C++20 对 `<chrono>` 做了哪些重要扩展？相比 C++17 解决了什么痛点？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> C++17 只有时间段、时钟和时间点，转年月日常需退回非线程安全的 `std::localtime` `std::gmtime`。C++20 新增了原生日历类型（如 `year_month_day` 及 `.ok()` 合法性检查）、IANA 时区库（`zoned_time`）以及配合 `std::format` 的格式化能力（使用前需确认编译器标准库实现是否完整）。

### 自测记录

| 题号 | 得分 0–3 | 忘记或易混的点 | 复习日期 |
| --- | --- | --- | --- |
| Q1 |  |  |  |
| Q2 |  |  |  |
| Q3 |  |  |  |
| Q4 |  |  |  |
| Q5 |  |  |  |
| Q6 |  |  |  |

0 = 不会，1 = 看答案才想起，2 = 主结论对但漏细节，3 = 能脱稿讲透。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**　[[CPP-38_C++20_Ranges惰性视图投影与dangling]]
- **下一课**　[[CPP-40_未定义行为UB三级边界与O2优化真相]]
- **进度打勾**：[[00_学习总控台(MOC)#02. 现代 C++ 从零到工业级实战（40 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

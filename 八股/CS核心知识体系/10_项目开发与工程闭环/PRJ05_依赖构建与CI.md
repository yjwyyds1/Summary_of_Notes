# PRJ05：把“我的电脑能编译”变成一条可重复的交付路径

## 先把词说清楚

**源文件**是人维护的输入；**目标文件**是编译器产物；**链接**把它们与需要的库组合成程序。**构建系统**根据依赖图决定执行什么。CMake负责配置和生成，Make或Ninja等后端负责实际调度。**工具链**包括编译器、链接器、标准库和运行时。**依赖**既包含编译所需头文件，也包含链接与运行时所需组件。**CI（持续集成）**在固定触发条件下自动检查一个确定版本，不等于自动部署。

**可重复执行**表示别人能依照步骤得到等价行为；**位级可复现构建**要求产物字节一致，条件更严格。本课程只验证前者，不声称消除了时间戳、路径和工具链差异。

## 场景：你修改了核心，同学却链接不到函数

你把 parse 实现从头文件移到 cpp，只在IDE里运行成功。另一台机器直接编译 cli.cpp，链接器找不到 parse。修复方向不该是“把函数再复制回main”，而是把模块依赖写入构建图：CLI依赖kv_core，kv_core包含实现及公开头文件路径。

本实验的目标图如下：

```text
lab_options（C++17、编译警告）
  ├─ kv_core（kv.cpp、config.cpp；公开 include/）
  │    ├─ kv_cli
  │    └─ test_core
  └─ test_queue + Threads::Threads
CTest -> 6组core + 3组queue + CLI集成 + 源码镜像
```

`target_include_directories(... PUBLIC ...)`让依赖核心的目标获得接口头文件路径。警告和语言标准通过接口目标传递，避免往全局变量里塞选项。队列测试显式链接Threads::Threads，由CMake适配线程相关选项，而不是假设所有系统都接受相同命令。

## 依赖边界：无第三方不等于没有环境要求

本工程只用C++17标准库，不使用FetchContent、gtest或包管理器；配置和测试不会下载库。但仍需要编译器、CMake、构建后端，Windows的MinGW程序还可能依赖同一工具链的运行时DLL。把exe发给没装工具链的人，不能只凭“我本机能启动”宣称可以独立部署。

第一版交付的是**源码、构建步骤及验证证据**。若下一版交付独立exe，应在干净机器验证运行时依赖、架构和许可证，把需要的运行时按工具链规则打包，并记录产物来源。本课不替你下载或发布任何依赖。

> [!tip] 最低通关与单步预测：`from_chars` + `WILL_FAIL` 门禁
> - **最低通关**：能区分缺参数、尾部多字符（如 `16x`）、数字越界，并为下界 `1` 与超界 `4097` 分别选择正常或拒绝测试；远程 CI 配置与跨机打包可暂缓。
> - **预测**：给 `--capacity -1` 登记拒绝测试并设 `WILL_FAIL TRUE`。若程序错误地接受了它并返回 `0`，该 CTest 用例是通过还是失败？
>
> > [!question]- 从测试的预期反推
> > 测试失败，因为 `WILL_FAIL TRUE` 期待普通的非零退出。另需注意它本身区分不了普通退出码 `1` 与 `2`，精确核对退出码需在脚本或包装测试中另查。

## 真实环境问题：中文源码路径与MinGW Makefiles

本次本地验证先从中文目录直接配置，CMake生成成功，但mingw32-make报告源码依赖“No rule to make target”，而文件实际存在。仅“配置成功”不能证明构建可用。

验证脚本现在先检查仓库中的源码镜像，再把CMakeLists、include、src、tests复制到系统TEMP下新建的英文路径，最后构建和测试该独立副本。这样也能防止依靠仓库其他模块的未声明文件。副本中所有编译输入都来自本实验，既不修改共享工程，也不在repo留下测试exe。

这项证据只支持“当前Windows + GCC13.1 + CMake4.2.2 + MinGW Makefiles组合存在该路径问题，英文暂存方案可通过”。不能扩张成“所有MinGW都不支持中文”，更不该通过改名整个仓库解决局部实验问题。

## 本章用到的头文件、库接口与命令参数速查

### 1. 头文件与 C++ 接口速查表（对应文末 `config_gate.cpp`）

| 符号 / 接口 | 所属头文件（版本） | 作用、关键参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::from_chars(first, last, value)` | `<charconv>`（C++17） | 无分配、无区域依赖解析十进制整数；返回 `{ptr, ec}` 结构体 | **必须同时校验** `ec == std::errc{}`、`ptr == text.data() + text.size()`（拒 `"16x"`）及业务范围 `1..4096` |
| `std::errc{}` | `<system_error>`（C++11） | 值初始化代表“无错误”；溢出返回 `std::errc::result_out_of_range`，无数字返回 `invalid_argument` | 不修改 `errno`，多错误分支可分别判别 |
| `std::string_view` | `<string_view>`（C++17） | 零拷贝包装 `argv[1]` / `argv[2]` C 字符串进行比对与解析 | `data()` 不保证以 `'\0'` 结尾，因此传给 `from_chars` 必须同时给 `data()` 与 `data() + size()` |
| `std::invalid_argument` / `std::exception` | `<stdexcept>`（C++98） | 配置非法时抛出，由 `main` 捕获打印 `config_error` 并返回退出码 `2` | 区分配置错（`2`）与运行/业务错（`1`） |
| `std::cout` / `std::cerr` | `<iostream>`（C++98） | 正常配置输出至 stdout，错误提示输出至 stderr | 符合命令行工具流分离约定 |

### 2. CMake / CTest / CI 命令与参数拆解表

| 命令 / 参数 / 指令 | 含义与作用 | 常见误用与提示 |
| :--- | :--- | :--- |
| `cmake -S <src> -B <build> -DCMAKE_CXX_COMPILER=g++ -DCMAKE_BUILD_TYPE=Debug` | `-S` 源码目录，`-B` 构建目录（目录外构建）；`-D` 设置缓存变量（编译器与构建类型 `Debug`/`Release`） | 不要在同一个 `<build>` 里切换生成器或编译器；Windows 中文路径问题用英文 TEMP 副本规避 |
| `cmake --build $build --parallel 2` | 调用底层构建后端（Make/Ninja）并行编译，`--parallel 2`（同 `-j 2`）限制 2 路并发 | 多配置生成器（如 MSVC）还需加 `--config Debug/Release` |
| `ctest --test-dir $build --output-on-failure --no-tests=error` | 运行已注册测试；失败时打印输出；**`--no-tests=error` 杜绝 0 测试伪绿灯** | CI 与本地验收脚本强烈建议常驻 `--no-tests=error` |
| `cmake --install <build> --prefix stage` | 执行 `install(...)` 规则把可执行文件复制到 `stage/bin` | 安装成功不自动证明目标机缺少的 MinGW 运行时 DLL 已打包 |
| `target_include_directories(... PUBLIC ...)` / `Threads::Threads` | `PUBLIC` 把头文件路径同时传给自身及依赖目标；`Threads::Threads`（`FindThreads`）跨平台适配 `-pthread` | 优于全局 `include_directories` 和硬编码线程参数 |
| `set_target_properties(... CXX_STANDARD 17 CXX_STANDARD_REQUIRED YES CXX_EXTENSIONS NO)` | 锁定纯 ISO C++17 标准并禁用 GNU 私有扩展（对应 `-std=c++17`） | 防止代码悄悄依赖 GCC 扩展导致换编译器失败 |
| `include(CTest)` / `add_test` / `set_tests_properties(... PROPERTIES WILL_FAIL TRUE)` | 引入 `BUILD_TESTING` 开关并注册测试；`WILL_FAIL TRUE` 将非零退出视为通过 | 只能验证“非零”，精确核对退出码 `2` 需外层包装脚本 |
| `./verify.ps1 -Configuration Debug` / `-TempRoot D:/Temp` | 仓库自包含验证脚本：核对镜像、复制到英文 TEMP、构建并运行 CTest | 完成后检查 `$LASTEXITCODE`；默认不自动删除旧 TEMP 目录 |
| `mkdir -p` / `cp -R` / `-Wall -Wextra -Wpedantic` | CI 示例中的 Bash 递归建目录与递归复制；GCC 三件套严格告警选项 | `-Wpedantic` 额外检查标准合规性 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 动手步骤：从空构建目录开始

在PowerShell进入实验工程，运行：

```powershell
./sync_mirrors.ps1
./verify.ps1 -Configuration Debug
./verify.ps1 -Configuration Release
```

脚本优先发现PATH中的CMake；找不到时使用 `D:/CLion/bin/cmake/win/x64/bin/cmake.exe`，CTest从同目录取。g++和mingw32-make需要在PATH。若你的TEMP本身含非ASCII字符，指定 `./verify.ps1 -TempRoot D:/Temp`，该目录必须可写。

然后在一次脚本输出的BUILD_DIR上分步操作：

```powershell
$cmake = 'D:/CLion/bin/cmake/win/x64/bin/cmake.exe'
$ctest = 'D:/CLion/bin/cmake/win/x64/bin/ctest.exe'
$build = '填入 BUILD_DIR'
& $cmake --build $build --parallel 2
if ($LASTEXITCODE -ne 0) { throw 'build failed' }
& $ctest --test-dir $build --output-on-failure
if ($LASTEXITCODE -ne 0) { throw 'tests failed' }
```

区分三层错误：配置阶段找不到编译器，构建阶段缺符号或源码依赖，测试阶段行为不符。记录出错阶段和第一条有效诊断，比截图最后一个“Error 2”有用。

脚本每次创建新TEMP目录，所以不会误用旧缓存；也不自动清理旧目录，避免删除用户文件。完成后只处理自己确认的那一个暂存目录。新手先学会确定构建输出位置，再考虑缓存加速。

## CI示例：让机器重复相同检查

下面是供未来接入GitHub Actions的**示例**，没有写入仓库共享 `.github/`，也没有执行线上CI。本次实际验证平台仅为Windows。示例使用Linux runner中的CMake/g++，应先检查所选runner的工具版本；它不是承诺云镜像永远不变。

```yaml
name: prj-kv-example
on: [push, pull_request]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    strategy:
      matrix:
        kind: [Debug, Release]
    steps:
      - uses: actions/checkout@v7
        with:
          persist-credentials: false
      - name: Stage independent source
        shell: bash
        run: |
          mkdir -p "$RUNNER_TEMP/prj-source"
          cp -R "$GITHUB_WORKSPACE/八股/CS核心知识体系/10_项目开发与工程闭环/实验工程/." "$RUNNER_TEMP/prj-source/"
          cmake --version
          g++ --version
      - name: Configure
        run: >-
          cmake -S "$RUNNER_TEMP/prj-source" -B "$RUNNER_TEMP/prj-build"
          -DCMAKE_CXX_COMPILER=g++ -DCMAKE_BUILD_TYPE=${{ matrix.kind }}
      - name: Build
        run: cmake --build "$RUNNER_TEMP/prj-build" --parallel 2
      - name: Test
        run: ctest --test-dir "$RUNNER_TEMP/prj-build" --output-on-failure
```

教学示例的checkout版本来自核验时的官方用法；正式流水线应按团队供应链策略固定经过审核的完整提交SHA，并制定更新流程。它是CI取源码的工具，不是实验C++程序的第三方库依赖。无需为本地运行接入GitHub。

CI第一轮先保证“确定源码版本—构建—测试—保存失败诊断”闭环，再考虑缓存。缓存key应包含编译器、系统、构建类型及依赖信息；拿Debug缓存冒充Release结果会掩盖问题。绿灯只属于触发的那个版本，合并后如果版本改变，还需要检查新版本。

## 验收

在新TEMP目录中完成Debug与Release；测试检查不会被NDEBUG关闭；所有11个CTest入口都被发现并执行。你能用目标图解释为何test_queue需要线程依赖，而核心不需要引入终端或网络库。

检查repo内没有exe、obj、o、CMakeCache或构建目录；同名md包含完整源码与全部中文注释。将来在另一平台执行CI后，再补充那次环境与结果，不能提前把示例当成已通过的证据。

## 常见错误及修正

- 把CMake当编译器：先看生成器，再看实际编译器与链接命令。
- 在一个build里切换不同生成器或编译器：缓存含旧工具链路径，使用新目录。
- 只编译CLI不构建测试：测试目标也是交付输入的一部分。默认全构建后再运行CTest。
- 用源码目录当前文件证明可复现：独立暂存副本更容易发现未声明依赖；但它仍不是第二台干净机器验证。
- 把命令用分号连在一起，最后一步成功就认为全成功：脚本每步检查退出码，任何失败立即停止。
- 为了快速演示在线拉库：第一版自包含测试足够，增加依赖要有明确收益和固定版本策略。

## 官方原始资料与阅读任务

2026-11-28实际联网核对：

- [CMake buildsystem手册](https://cmake.org/cmake/help/latest/manual/cmake-buildsystem.7.html)：重点看目标、使用要求和PUBLIC/PRIVATE/INTERFACE传播；本机CMake版本单独记录，网页latest不等于本机版本。
- [CMake FindThreads](https://cmake.org/cmake/help/latest/module/FindThreads.html)：理解Threads::Threads为什么比硬编码线程选项更合适。
- [GCC Warning Options](https://gcc.gnu.org/onlinedocs/gcc/Warning-Options.html)：查看Wall、Wextra与Wpedantic的覆盖范围；没有警告不等于没有错误。
- [GitHub Actions workflow语法](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)、[checkout官方仓库](https://github.com/actions/checkout)、[托管runner参考](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)：核对示例的矩阵、权限与执行环境含义。未实际运行示例工作流。

---

## 巩固自测与动手改写

> [!note] 本节说明
> 以下 6 道检查题与 1 道配置门禁/安装练习围绕纯 C++17 `config_gate` 示例（`std::from_chars` 严格解析 + CMake/CTest/Install）展开；本机未触发远程云端 CI。打分口径：`0`＝不会，`1`＝需答案，`2`＝主结论正确但漏边界，`3`＝能解释并完成变式。

### Q01 · 新学

> [!question] 检查 1/6
> `"16x"` 为什么必须拒绝，即使 `std::from_chars` 已经读出了 `16`？

> [!tip]- 回答后核对
> `from_chars` 的 `ptr` 会停在 `'x'` 处；若不要求 `ptr == end`，就只验证了前缀。配置合同要求整串十进制且在 `1..4096` 内，所以解析成功与业务合法都要检查。

- [ ] 能独立回答，并说明适用边界。

### Q02 · 巩固

> [!question] 检查 2/6
> 无参数、`--capacity 16`、`--capacity 0` 的输出和退出码分别是什么？

> [!tip]- 回答后核对
> 无参数输出 `version=1 capacity=32` 并返回 `0`；`16` 输出 `capacity=16` 并返回 `0`；`0` 在 `stderr` 报告 `config_error` 并返回 `2`。配置错误不是正常空队列，也不是程序崩溃。

- [ ] 能独立回答，并说明适用边界。

### Q03 · 复习

> [!question] 检查 3/6
> 配置、构建、测试、安装四个步骤分别产出什么？

> [!tip]- 回答后核对
> 配置生成构建系统，构建生成可执行文件，CTest 运行已注册测试，安装按规则把产物放到 `stage` 目录。只配置或只构建都不能代表测试已执行，安装成功也不自动证明运行库齐全。

- [ ] 能独立回答，并说明适用边界。

### Q04 · 新学

> [!question] 检查 4/6
> 为什么执行 CTest 要带 `--no-tests=error`？

> [!tip]- 回答后核对
> 防止测试未注册或 `BUILD_TESTING` 关闭后“零测试通过”的伪绿灯被当作回归通过。测试发现数量必须有证据；还应核对期待的用例名，而不是只看最后一行绿色状态。

- [ ] 能独立回答，并说明适用边界。

### Q05 · 新学

> [!question] 检查 5/6
> GitHub Actions 的 `needs` 解决什么？

> [!tip]- 回答后核对
> 让后续 job 依赖指定 job 成功，默认阻止测试失败后继续打包或发布。若用 `always()` 等条件绕过会改变语义，`needs` 本身不替代测试，也不会自动上传或部署任何产物。

- [ ] 能独立回答，并说明适用边界。

### Q06 · 新学

> [!question] 检查 6/6
> `stage/bin` 里有可执行文件就能直接称为跨平台安装包吗？

> [!tip]- 回答后核对
> 不能。它仍针对构建平台和架构，动态运行库或系统能力可能缺失。应从安装位置实际运行验证，记录工具链和依赖；本练习只演示本机配置程序的构建、测试与安装。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手改写练习

> [!question] 改写任务
> 将下方程序与 `CMakeLists.txt` 放入英文临时目录，增补 3 个 CTest 用例：`--capacity -1`、`--capacity 4097`、`--capacity 1`（前两项为预期配置拒绝，后一项正常返回 `0`）。运行 `ctest --no-tests=error` 确认总数从 `4` 增至 `7`，再安装到 `stage/bin` 并实际执行 `config_gate --capacity 1`。

```cpp
// config_gate.cpp (C++17 教学示例：无第三方依赖，strict from_chars 校验)
#include <charconv>
#include <iostream>
#include <stdexcept>
#include <string_view>
#include <system_error>

int parse_capacity(std::string_view text) {
    int value = 0;
    const auto result = std::from_chars(text.data(), text.data() + text.size(), value);
    if (result.ec != std::errc{} || result.ptr != text.data() + text.size()
        || value < 1 || value > 4096)
        throw std::invalid_argument("capacity 必须为 1 到 4096 的完整十进制整数");
    return value;
}

int main(int argc, char* argv[]) {
    try {
        int capacity = 32;  // 明确默认值，无隐藏环境变量覆盖
        if (argc == 3 && std::string_view(argv[1]) == "--capacity") {
            capacity = parse_capacity(argv[2]);
        } else if (argc != 1) {
            throw std::invalid_argument("用法: config_gate [--capacity N]");
        }
        std::cout << "version=1 capacity=" << capacity << '\n';
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "config_error: " << e.what() << '\n';
        return 2;
    }
}
```

```cmake
# CMakeLists.txt
cmake_minimum_required(VERSION 3.20)
project(ConfigGateLab LANGUAGES CXX)
add_executable(config_gate config_gate.cpp)
set_target_properties(config_gate PROPERTIES CXX_STANDARD 17 CXX_STANDARD_REQUIRED YES CXX_EXTENSIONS NO)
include(CTest)
if(BUILD_TESTING)
    add_test(NAME default_config COMMAND config_gate)
    add_test(NAME valid_capacity COMMAND config_gate --capacity 16)
    add_test(NAME reject_zero COMMAND config_gate --capacity 0)
    add_test(NAME reject_suffix COMMAND config_gate --capacity 16x)
    set_tests_properties(reject_zero reject_suffix PROPERTIES WILL_FAIL TRUE)
endif()
install(TARGETS config_gate RUNTIME DESTINATION bin)
```

> [!hint]- 卡住时先看提示
> 思路：沿现有 `add_test` 新增三条测试（`-1`、`4097`、`1`），前两条设置 `WILL_FAIL TRUE`；重新构建后跑 CTest 确认总数从 `4` 变成 `7`，最后 `cmake --install ... --prefix stage` 并从 `stage/bin` 实测。

> [!tip]- 参考方法与验收
> 负数和越界设置 `WILL_FAIL TRUE`，下界 `1` 正常返回 `0`。先 `cmake --build` 再 `ctest --no-tests=error --output-on-failure` 核对 `7/7` 通过；安装后用本机平台文件名运行 `config_gate --capacity 1` 核对输出 `version=1 capacity=1`。注意不把普通配置程序通过说成 TCP 服务上线。

### 轻量自测打分表

| 题号 | 得分 0–3 | 具体错误或卡住的词 | 实际日期 |
| --- | --- | --- | --- |
| Q01 |  |  |  |
| Q02 |  |  |  |
| Q03 |  |  |  |
| Q04 |  |  |  |
| Q05 |  |  |  |
| Q06 |  |  |  |
| EX |  |  |  |

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[PRJ04_测试分层与故障注入]]
- **下一课**：[[PRJ06_协议超时背压关闭]]
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]]
<!-- cs-navigation-end -->

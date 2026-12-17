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

## 真实环境问题：中文源码路径与MinGW Makefiles

本次本地验证先从中文目录直接配置，CMake生成成功，但mingw32-make报告源码依赖“No rule to make target”，而文件实际存在。仅“配置成功”不能证明构建可用。

验证脚本现在先检查仓库中的源码镜像，再把CMakeLists、include、src、tests复制到系统TEMP下新建的英文路径，最后构建和测试该独立副本。这样也能防止依靠仓库其他模块的未声明文件。副本中所有编译输入都来自本实验，既不修改共享工程，也不在repo留下测试exe。

这项证据只支持“当前Windows + GCC13.1 + CMake4.2.2 + MinGW Makefiles组合存在该路径问题，英文暂存方案可通过”。不能扩张成“所有MinGW都不支持中文”，更不该通过改名整个仓库解决局部实验问题。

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

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[PRJ04_测试分层与故障注入]]
- **下一课**：[[PRJ06_协议超时背压关闭]]
- **返回目录与总控台**：[返回项目开发与工程闭环目录](README.md) · [[00_学习总控台(MOC)|CS 核心知识体系学习总控台]] · [[学习/00_学习进度总控台(MOC)|40 天学习进度总控台]]
<!-- cs-navigation-end -->

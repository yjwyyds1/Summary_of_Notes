---
id: TOOL-02
title: "Linux / GDB / CMake / Git 高频命令一页纸速查"
aliases:
  - "高频命令速查"
  - "Cheatsheet"
  - "GDB速查"
  - "Git速查"
status: active
tags:
  - 工具箱
  - Linux
  - GDB
  - CMake
  - Git
---

# TOOL-02：Linux / GDB / CMake / Git 高频命令一页纸速查

> [!abstract] 🧭 速查定位
> 写代码、排错、提 PR 时忘记参数，按 `Ctrl + O` 搜索 `Cheatsheet` 秒查本页。深入原理与逐课打卡见 [[00_学习总控台(MOC)]]。

---

## 一、Linux 终端高频生存命令

| 场景 | 一键命令 | 核心说明 |
| :--- | :--- | :--- |
| 按文件名递归搜索 | `find . -name "*.cpp" -o -name "*.hpp"` | 找源码与头文件 |
| 在源码里搜关键字 | `grep -rn --color=auto "vtable" src/` | `-r` 递归，`-n` 显示行号 |
| 实时跟踪日志末尾 | `tail -f -n 100 app.log` | `-f` 持续追加刷新 |
| 统计文件行数/大小 | `wc -l file.cpp` / `du -sh *` | 看代码行数与目录占用 |
| 查看端口被谁占用 | `ss -tulnp \| grep 8080` | 替代老旧 `netstat` |
| 查看进程树与资源 | `ps aux \| grep app` / `htop` | 查 PID 后 `kill -15 <pid>` 优雅退出 |
| 修改脚本可执行权限 | `chmod +x run.sh` / `chmod 600 ~/.ssh/id_ed25519` | `r=4, w=2, x=1` |

---

## 二、GCC / Clang 编译与 Sanitizer 排错命令

| 场景 | 一键命令 | 核心说明 |
| :--- | :--- | :--- |
| **日常严格编译** | `g++ -std=c++20 -Wall -Wextra -Wpedantic -g demo.cpp -o demo && ./demo` | C++20 + 常用告警 + 调试符号；不是全部告警 |
| **内存越界 / 溢出秒抓** | `g++ -std=c++20 -g -O1 -fsanitize=address,undefined -fno-omit-frame-pointer demo.cpp -o demo && ./demo` | ASan + UBSan 组合拳 |
| **多线程数据竞争秒抓** | `g++ -std=c++20 -g -O1 -fsanitize=thread -pthread demo.cpp -o demo && ./demo` | TSan（不能与 ASan 同开） |
| **查未定义 / 已定义符号** | `nm -C -u main.o` / `nm -C libfoo.a` | 排查 `undefined reference` 必备 |

---

## 三、GDB 调试器 5 分钟救命命令

| 场景 | GDB 命令 | 核心说明 |
| :--- | :--- | :--- |
| 启动调试 / 带参启动 | `gdb ./demo` 或 `gdb --args ./demo --port 8080` | 建议编译加 `-g -O0`；优化构建也可调试，但变量/单步可受影响 |
| 下断点 / 条件断点 | `b main` / `b server.cpp:42 if fd == 5` | 精准停在异常条件现场 |
| 运行与单步控制 | `r`（运行）、`n`（单步跳过函数）、`s`（步入函数）、`c`（继续） | 最常用四键 |
| 崩溃调用栈与局部变量 | `bt`（完整栈回溯）、`f 2`（切到第 2 帧）、`info locals` | 段错误秒看死在哪一行 |
| 多线程死锁现场排查 | `gdb -p <pid>` 后执行 `thread apply all bt` | 一键打印所有线程卡住的锁位置 |

---

## 四、Modern CMake 与 CTest 常用流水线

| 步骤 | 一键命令 | 核心说明 |
| :--- | :--- | :--- |
| **1. 生成构建目录** | `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug -DCMAKE_EXPORT_COMPILE_COMMANDS=ON` | 导出 `compile_commands.json` 供 clangd 代码跳转 |
| **2. 多核并行编译** | `cmake --build build -j` | 自动按 CPU 核心数满速编译 |
| **3. 运行单元测试** | `ctest --test-dir build --output-on-failure` | 失败时自动打印详细断言日志 |

---

## 五、Git 日常与后悔药速查

| 场景 | 命令 | 安全级别 |
| :--- | :--- | :--- |
| 丢弃工作区单个文件的未暂存修改 | `git restore <file>` | 覆盖工作区 |
| 把 `git add` 进暂存区的文件撤回工作区 | `git restore --staged <file>` | 安全 |
| 撤销最近一次 commit，**保留代码修改** | `git reset --soft HEAD~1` | 安全 |
| 已 push 到远程的提交要安全回滚 | `git revert <commit-hash>` | 保留历史的常用回滚方式；仍需检查冲突 |
| 误删分支或误 `reset --hard` 找回历史 | `git reflog` 找到 hash 后 `git branch rescue <hash>` | 先建救援分支检查，避免覆盖当前工作区 |
| 查看清爽的分支提交拓扑图 | `git log --oneline --graph --decorate --all` | 只读 |


## 按练习解锁工具

开始只需会进入目录、创建文件、编译和运行。第一次报错学 GDB；第一次多文件学 CMake；出现边界测试再接 CTest；保存工作时学 Git。ASan/TSan 的可用性依编译器和平台，Windows MinGW 不能直接假定支持 Linux 教程中的全部 sanitizer。

`-Wall -Wextra -Wpedantic` 不保证诊断全部隐式转换或所有 UB。需要时另加 `-Wconversion -Wsign-conversion`，没有告警也不是正确性证明。依据：[GCC Warning Options](https://gcc.gnu.org/onlinedocs/gcc/Warning-Options.html#index-Wconversion)，本项核验日期 2026-11-28；其余命令未逐条跨平台运行。

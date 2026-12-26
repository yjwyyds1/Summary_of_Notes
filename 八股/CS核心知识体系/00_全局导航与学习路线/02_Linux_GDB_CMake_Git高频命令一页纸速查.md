---
id: TOOL-02
title: "Linux GDB CMake Git 高频命令一页纸速查"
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

# TOOL-02：Linux GDB CMake Git 高频命令一页纸速查

> [!abstract] 速查定位
> 写代码、排错、提交时忘记某个常用参数，按 `Ctrl + O` 搜 `Cheatsheet` 直达本页。完整原理与拆解见 [[00_学习总控台(MOC)]] 与 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

---

## 一、Linux 终端高频命令

### 找文件与搜文本
```bash
find . -name "*.cpp" -o -name "*.hpp"   # 按文件名递归查找源码与头文件
grep -rn --color=auto "vtable" src/     # -r 递归，-n 显示行号
```

### 看日志、行数与占用
```bash
tail -f -n 100 app.log                  # 实时跟踪末尾 100 行
wc -l file.cpp                          # 统计行数
du -xh --max-depth=1 /var               # 查一级子目录磁盘占用（不跨文件系统）
```

### 查进程、端口与权限
```bash
ss -tulnp | grep 8080                   # 查端口监听与占用进程（替代 netstat）
ps aux | grep app                       # 查进程 PID，再 kill -15 <pid> 优雅停止
chmod +x run.sh                         # 给脚本加执行权限
chmod 600 ~/.ssh/id_ed25519             # SSH 私钥必须仅本人可读写
```

---

## 二、GCC Clang 编译与 Sanitizer 命令

### 日常严格编译
```bash
g++ -std=c++20 -Wall -Wextra -Wpedantic -O0 -g demo.cpp -o demo && ./demo
```
需要更严的隐式转换诊断时可另加 `-Wconversion -Wsign-conversion`。

### 抓内存越界、释放后使用与 UB
```bash
g++ -std=c++20 -g -O1 -fsanitize=address,undefined -fno-omit-frame-pointer demo.cpp -o demo && ./demo
```

### 抓多线程数据竞争（TSan，不能与 ASan 同开）
```bash
g++ -std=c++20 -g -O1 -fsanitize=thread -pthread demo.cpp -o demo && ./demo
```

### 查符号表（排查 `undefined reference`）
```bash
nm -C -u main.o                         # -C 还原 C++ 函数名，-u 只看未定义符号
nm -C libfoo.a                          # 看静态库里定义了哪些符号
```

*(提示：Windows MinGW 不一定支持全部 Linux Sanitizer，并发与内存检测建议在 WSL2 Ubuntu 下运行。)*

---

## 三、GDB 调试器救命命令

- **启动**：`gdb ./demo`，带参数用 `gdb --args ./demo --port 8080`（编译时加 `-g -O0`）。
- **下断点**：`b main`、`b server.cpp:42 if fd == 5`（条件断点）。
- **单步与继续**：`r` 运行、`n` 跳过函数、`s` 步入函数、`c` 继续。
- **看崩溃现场**：`bt` 打印完整调用栈、`f 2` 切到第 2 帧、`info locals` 看局部变量。
- **排查多线程卡死**：`gdb -p <pid>` 附加进程后执行 `thread apply all bt`，看所有线程卡在哪个位置。

---

## 四、Modern CMake 与 CTest 常用三步

```bash
# 1. 生成构建目录，同时导出 compile_commands.json 供编辑器跳转
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug -DCMAKE_EXPORT_COMPILE_COMMANDS=ON

# 2. 多核并行编译
cmake --build build -j

# 3. 运行单元测试，失败时打印断言详情
ctest --test-dir build --output-on-failure
```

---

## 五、Git 日常与后悔药

- **丢弃工作区单文件未暂存修改**：`git restore <file>`（会覆盖当前修改）。
- **撤销 `git add`（退回工作区，不丢代码）**：`git restore --staged <file>`。
- **撤销最近一次 commit 但保留修改**：`git reset --soft HEAD~1`。
- **安全回滚已 push 的提交**：`git revert <commit-hash>`（生成新提交抵消，不改历史）。
- **找回误删分支或误 `reset --hard` 的提交**：先 `git reflog` 查 hash，再 `git branch rescue <hash>` 建救援分支检查。
- **查看分支拓扑图**：`git log --oneline --graph --decorate --all`。

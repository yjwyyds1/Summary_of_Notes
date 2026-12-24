---
id: TOOL-09
title: "Linux 高频命令参数与 POSIX 系统调用 API 速查手册"
aliases:
  - "Linux命令参数速查"
  - "POSIX系统调用手册"
  - "Socket_API速查"
  - "09_Linux高频命令参数与POSIX系统调用API速查手册"
status: active
tags:
  - 工具箱
  - Linux
  - POSIX
  - Shell
  - 网络编程
  - 速查手册
---

# TOOL-09：Linux 高频命令参数与 POSIX 系统调用 API 速查手册

> [!abstract] 🧭 手册定位与平台边界
> 本手册用于**查表即看懂每个参数、符号与系统调用契约**，无需再单独翻 `man` 手册。
> - **适用范围**：第一、二部分针对 **Linux / Bash（及 POSIX Shell）**；第三部分针对 **Linux / POSIX 系统调用（C/C++）**。
> - **联动**：C++ 标准库与容器接口查 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]]；一页纸速记查 [[02_Linux_GDB_CMake_Git高频命令一页纸速查]]；编译崩溃查 [[03_C++常见编译链接报错与运行时崩溃排错字典]]。

### Linux/POSIX 与 Windows 关键差异总表

| 维度 | Linux / POSIX | Windows（CMD / PowerShell 5.1） |
| --- | --- | --- |
| 路径分隔符 / 文件名大小写 | `/`；大小写敏感（`A.h` ≠ `a.h`） | `\`（API 多接受 `/`）；默认不敏感 |
| 文本换行符 | `LF` (`\n`) | `CRLF` (`\r\n`)；脚本放 Linux 须转 LF |
| 命令链与管道语法 | Bash 原生支持 `&&`、`\|\|`、`2>&1` | **Windows PowerShell 5.1 不支持 `&&`/`\|\|`**，改用 `;` 与 `$LASTEXITCODE` |
| 权限模型 | `rwx`（属主/属组/其他）与 `root` | ACL 权限体系 |
| 系统调用与句柄 | 一切皆 `fd`（`int`，失败 `-1` 置 `errno`） | `HANDLE` / `SOCKET`（失败 `INVALID_HANDLE_VALUE` / `SOCKET_ERROR`，查 `GetLastError()` / `WSAGetLastError()`） |
| 网络库初始化 | 无需初始化，直接 `socket()` | 需 `WSAStartup()` / `WSACleanup()`，关闭用 `closesocket()` |
| 多路复用 | `epoll`（Linux 专有）/ `poll` / `select` | IOCP（原生）/ `WSAPoll` / `select` |

---

## 第一部分：Shell 语法、重定向与高频符号拆解

### 1.1 三个默认文件描述符（fd）

| 编号 | 名称 | 默认连接 | 说明 |
| --- | --- | --- | --- |
| `0` | `stdin`（标准输入） | 键盘 | 供程序读取输入 |
| `1` | `stdout`（标准输出） | 终端屏幕 | 正常输出 |
| `2` | `stderr`（标准错误） | 终端屏幕 | 报错/诊断输出，可与 `stdout` 分开重定向 |

### 1.2 管道、重定向、连接符、通配符与引号

| 符号 | 含义 | 示例与效果 |
| --- | --- | --- |
| `\|` | 管道：把左命令的 **stdout** 接到右命令的 **stdin** | `ps aux \| grep nginx` |
| `>` | 将 `stdout` **覆盖写入**文件（先清空） | `ls > files.txt` |
| `>>` | 将 `stdout` **追加写入**文件末尾 | `echo ok >> app.log` |
| `<` | 将文件内容作为 `stdin` 喂给命令 | `wc -l < main.cpp` |
| `2>` | 仅重定向 `stderr`（错误输出） | `g++ a.cpp 2> err.log` |
| `2>&1` | 把 fd `2` 指向 fd `1` **当前所指向的目标** | 见下方顺序大坑！ |
| `&>` | Bash 简写：同时覆盖重定向 `stdout` 和 `stderr` | `make &> build.log`（等价 `> build.log 2>&1`） |
| `&&` | 左命令**成功**（退出码 `0`）才执行右命令 | `g++ a.cpp -o a && ./a` |
| `\|\|` | 左命令**失败**（退出码非 `0`）才执行右命令 | `test -d out \|\| mkdir out` |
| `;` | 顺序执行，**无论前一条成败** | `cd src; ls` |
| `&`（末尾） | 把命令放后台运行（注意不是 `&&`） | `./server &` |
| `$?` | 上一条命令的**退出码** | `echo $?`（`0` 为成功） |
| `~` / `.` / `..` / `-` | 家目录 / 当前目录 / 上级目录 / 上一次工作目录 | `cd -` 在两目录间切换 |
| `{a,b}` | 花括号展开（文本拼接，**不查磁盘是否存在**） | `cp a.{h,cpp} bak/` → `cp a.h a.cpp bak/` |
| `*` / `?` / `[abc]` | 通配符：任意字符 / 单个字符 / 字符集匹配（**查磁盘**） | `rm *.o`、`ls test[1-3].cpp` |
| `$(cmd)` | 命令替换：先跑括号内命令，把 stdout 填回原处 | `echo "now: $(date +%F)"` |
| `'...'` | **单引号**：强引用，内部所有符号原样保留 | `echo '$HOME'` 输出字面 `$HOME` |
| `"..."` | **双引号**：弱引用，保留空格为一个参数，但**仍展开 `$变量` 与 `$(cmd)`** | `echo "$HOME"` 输出家目录路径 |
| `\` | 转义单个后续字符，或放行尾续行 | `rm file\ with\ space.txt` |
| `/dev/null` | 黑洞设备：写入全丢弃，读出立刻 EOF | `find / -name foo 2>/dev/null` 静音权限报错 |

> [!warning] 重定向顺序经典大坑
> - **`cmd > out.log 2>&1`**（✅ 正确）：先让 `1` 指向 `out.log`，再让 `2` 复制 `1` 的目标 → **两者都进文件**。
> - **`cmd 2>&1 > out.log`**（❌ 错）：先把 `2` 指到当时还是终端的 `1`，再把 `1` 改去 `out.log` → **错误仍打到屏幕**！

### 1.3 常见退出码（`$?`）

| 退出码 | 含义 | 常见原因 |
| --- | --- | --- |
| `0` | 成功 | 正常退出 |
| `1` | 一般错误 | 程序主动 `return 1` 或参数/逻辑报错 |
| `2` | 命令行用法/语法错误 | Shell 语法错或命令参数非法 |
| `126` | 找到命令但不可执行 | 缺少 `x` 执行权限 |
| `127` | 未找到命令 | 拼写错或不在 `PATH` |
| `128 + N` | 被信号 `N` 杀死 | 下面三个最常见： |
| `130` | `128 + 2`（`SIGINT`） | 按 `Ctrl+C` 中断 |
| `137` | `128 + 9`（`SIGKILL`） | 被 `kill -9` 或 **OOM Killer** 强杀 |
| `139` | `128 + 11`（`SIGSEGV`） | **段错误**（野指针/空指针/栈溢出） |
| `143` | `128 + 15`（`SIGTERM`） | 收到优雅退出信号 |

---

## 第二部分：Linux 高频命令与常用参数全拆解

### 2.1 文件与目录管理

| 命令 | 逐项参数拆解 | 典型组合示例 |
| --- | --- | --- |
| `ls` | `-l` 详单（权限/属主/大小/时间）；`-a` 含 `.` 开头隐藏文件；`-h` 人类可读大小（K/M/G）；`-t` 按修改时间新到旧；`-r` 反转排序；`-d` 仅看目录本身而非内部 | `ls -laht`（最新改动在前，详单+隐藏+易读单位） |
| `cd` | 无参或 `~` 回用户家目录；`..` 上级；`-` 切回上次目录 | `cd -` |
| `pwd` | `-P` 解析软链接显示物理路径 | `pwd -P` |
| `mkdir` | `-p` 递归建父目录且**已存在不报错** | `mkdir -p build/debug/bin` |
| `rm` | `-r` 递归删目录；`-f` 强制不提示且不存在也不报错；`-i` 删前逐个确认 | `rm -rf build/`（**慎用！严防变量为空误删 `/`**） |
| `cp` | `-r` 递归拷目录；`-p` 保留权限/时间戳；`-a` 归档（约等于 `-dR --preserve=all`，含软链接）；`-v` 显示过程 | `cp -av src/ backup/` |
| `mv` | `-i` 覆盖前确认；`-v` 显示过程；`-n` 不覆盖已存在目标（同时作移动和重命名） | `mv -i old.cpp new.cpp` |
| `ln` | `-s` 创建**符号链接（软链接）**；不加为硬链接（不可跨文件系统/不可链目录） | `ln -s /opt/gcc13/bin/g++ ~/bin/g++` |
| `touch` | 若不存在则建空文件，存在则仅更新时间戳 | `touch README.md` |
| `stat` | 显示 inode、权限八进制、大小、硬链接数、`atime/mtime/ctime` | `stat main.cpp` |
| `du` | `-s` 仅汇总总计；`-h` 易读单位；`-x` 不跨文件系统/挂载点；`--max-depth=1` 只展开 1 层子目录 | `du -xh --max-depth=1 .`（排查哪一层占满磁盘） |
| `df` | `-h` 查看各挂载点总容量/已用/可用（看 inode 加 `-i`） | `df -h` |
| `findmnt` | 树状列出当前所有挂载点、设备与文件系统类型 | `findmnt -t ext4,tmpfs` |
| `realpath` | 解析所有 `..` 与软链接，输出规范化绝对路径 | `realpath ./a.out` |
| `readlink` | `-f` 递归跟随软链接直到最终真实目标路径 | `readlink -f $(which python3)` |

### 2.2 文本查看、搜索与流水线处理

| 命令 | 逐项参数拆解 | 典型组合示例 |
| --- | --- | --- |
| `cat` | `-n` 显示行号；`-A` 显示隐藏字符（`^I` 为 Tab，`$` 为行尾，`\r` 为 `^M`） | `cat -A script.sh`（查 CRLF 换行坑） |
| `less` | 分页查看大文件（不一次读爆内存）。按键：`q` 退出、`/kw` 搜、`n`/`N` 下/上一个、`g`/`G` 顶/底、`F` 实时跟随（似 `tail -f`） | `less +G app.log`（打开即跳末尾） |
| `head` / `tail` | `-n N` 前/后 `N` 行；`tail -f` 持续跟踪新追加（日志轮转后继续跟用 `-F`） | `tail -n 100 -f app.log` |
| `wc` | `-l` 行数；`-w` 单词数；`-c` 字节数 | `wc -l src/*.cpp` |
| `grep` | `-r` 递归目录；`-n` 行号；`-i` 忽略大小写；`-v` **反向**排除；`-E` 扩展正则（支持 `\|`、`+`、`()`）；`-w` 全词匹配；`-l` 只列文件名；`-C N` 打印前后 `N` 行上下文 | `grep -rnE "epoll_ctl\|epoll_wait" src/` |
| `find` | `-name` 通配文件名（加引号防 Shell 提前展开）；`-type f/d/l` 文件/目录/软链；`-maxdepth N` 限层数；`-size +100M` 大于 100MB；`-mtime -3` 3 天内修改；`-exec cmd {} +` 批量执行（比 `\;` 少起进程） | `find . -type f -name "*.cpp" -exec wc -l {} +` |
| `sed` | `-n` 抑制默认自动打印（配 `p`）；`-i` **原地修改文件**（`-i.bak` 留备份）；`-E` 扩展正则。`s/旧/新/g` 全局替换，`d` 删除行 | `sed -n '10,25p' a.cpp`；`sed -i 's/foo/bar/g' a.cpp` |
| `awk` | `-F:` 指定分隔符（默认空白）；`$0` 整行、`$1` 第 1 列；`NR` 当前行号、`NF` 当前列数；`BEGIN{}`/`END{}` 首尾块 | `awk -F: '{print $1, $3}' /etc/passwd` |
| `sort` | `-n` 按数值排（默认字典序 `"10" < "2"`）；`-r` 降序；`-k N` 按第 `N` 列；`-u` 去重 | `sort -k2 -nr scores.txt` |
| `uniq` | `-c` 统计重复次数（**只合并相邻重复行，常须先 `sort`！**） | `sort ips.txt \| uniq -c \| sort -nr \| head` |
| `cut` | `-d:` 分隔符；`-f1,3` 取第 1 和第 3 字段；`-c1-10` 按字符列切片 | `cut -d',' -f2 data.csv` |
| `tr` | 字符映射替换；`-d` 删除集合内字符；`-s` 压缩连续重复字符 | `tr -d '\r' < win.sh > unix.sh` |
| `diff` | `-u` 统一上下文格式（补丁/评审可读）；`-r` 递归比较两目录 | `diff -u old.cpp new.cpp` |
| `tee` | 把 `stdin` 同时写屏和写文件；`-a` 追加 | `./run.sh 2>&1 \| tee run.log` |

### 2.3 权限、进程、网络排查、包管理与远程

| 命令 | 逐项参数拆解 | 典型组合示例 |
| --- | --- | --- |
| `chmod` | `r=4, w=2, x=1`（三组：属主/属组/其他）；`+x` 加执行；`-R` 递归 | `chmod +x run.sh`；`chmod 600 ~/.ssh/id_ed25519` |
| `chown` | `user:group` 改属主属组；`-R` 递归 | `sudo chown -R $USER:$USER ./data` |
| `ps` | `aux` BSD 风格列出全部进程及 CPU/内存；`-ef` 标准风格显示 `PPID`（父进程 ID） | `ps aux \| grep server` |
| `top` / `htop` | 交互式实时资源监控（`top` 内按 `P` CPU/`M` 内存/`H` 切线程视图/`q` 退出） | `top -H -p <pid>`（看单进程各线程占用） |
| `kill` | `-15` (`SIGTERM`) 优雅终止（默认）；`-9` (`SIGKILL`) 内核强杀（进程无权捕获）；`-2` (`SIGINT`) 同 Ctrl+C；`-0` 仅探测进程存活 | `kill -15 <pid>`（无效再 `-9`） |
| `lsof` | 列出打开的文件/套接字；`-i :8080` 查端口占用；`-p <pid>` 查某进程打开的所有 fd | `lsof -i :8080`（排查端口被占） |
| `ss` / `netstat` | `-t` TCP；`-u` UDP；`-l` 仅监听；`-p` 显示进程/PID（常需 `sudo`）；`-n` 禁 DNS 反解直接显示数字 | `ss -tulpn \| grep 8080`（推荐用 `ss` 替代老 `netstat`） |
| `curl` | `-i` 含响应头；`-I` 仅 HEAD；`-v` 打印完整握手与收发细节；`-s` 静默进度条；`-L` 跟随 301/302；`-X` 请求方法；`-H` 请求头；`-d` 请求体；`-o` 保存文件 | `curl -i -X POST -H "Content-Type: application/json" -d '{"a":1}' http://127.0.0.1:8080/api` |
| `apt` / `dpkg` | `apt update` 刷索引；`install`/`remove`/`search`；`dpkg -i` 装本地 `.deb`；`-l` 列已装；`-L` 列包释放的文件；`-S` 反查某文件归属哪个包 | `sudo apt update && sudo apt install -y g++ cmake gdb` |
| `ssh` | `-p` 指定端口；`-i` 指定私钥；`-L 本地:目标:目标端口` 本地端口转发 | `ssh -i ~/.ssh/key -p 2222 user@host` |
| `scp` | `-r` 递归目录；`-P`（**大写！**）端口；`-i` 私钥 | `scp -r ./src user@host:/tmp/src` |
| `rsync` | `-a` 归档保留属性；`-v` 详单；`-z` 传输压缩；`--progress` 进度；`--delete` 同步删除多余文件；`-n` **演练不真改** | `rsync -avzn ./dist/ user@host:/srv/app/`（先加 `-n` 确认！） |

### 2.4 编译、链接、调试、分析与构建工具链

#### (a) `g++` / `clang++` 参数逐个拆解

| 参数 | 含义与作用 | 备注 |
| --- | --- | --- |
| `-std=c++17` / `-std=c++20` | 指定语言标准版本 | 不指定随编译器默认版本漂移 |
| `-O0` / `-O1` / `-O2` / `-O3` | 优化等级：无优化 / 基础（配 Sanitizer 常用）/ 发布默认 / 激进向量化 | 调试用 `-O0`，测性能用 `-O2` |
| `-g` / `-g3` | 生成 DWARF 调试符号；`-g3` 连宏定义也收入 | 没 `-g`，GDB 看不到源码行与局部变量 |
| `-Wall -Wextra -Wpedantic` | 开启常用严格告警与标准一致性检查 | **并非“全部告警”**，但日常必开 |
| `-Werror` | 把所有告警升级为编译错误 | 工程 CI 常用 |
| `-I<dir>` | 添加头文件 `#include "..."` / `<...>` 搜索路径 | 如 `-Iinclude` |
| `-L<dir>` / `-l<name>` | 添加库搜索路径 / 链接库 `lib<name>.so` 或 `.a` | **`-l` 必须写在引用它的 `.o`/`.cpp` 之后！** |
| `-Wl,-rpath,<dir>` | 把运行期动态库搜索路径写进 ELF，免设 `LD_LIBRARY_PATH` | `-Wl` 表示将逗号后的参数传给链接器 `ld` |
| `-E` / `-S` / `-c` | 仅**预处理** / 停在**汇编** `.s` / 停在**目标文件** `.o`（不链接） | 对应编译四阶段 |
| `-o <file>` | 指定输出文件名 | 省略默认输出 `a.out` |
| `-fPIC` + `-shared` | 生成位置无关代码 + 输出动态库 `.so` | 编译共享库二者缺一不可 |
| `-pthread` | 启用 POSIX 线程（同时影响编译宏与链接库） | 写 `std::thread` 必加 |
| `-fsanitize=address,undefined` | 启用 **ASan**（越界/释放后用/泄漏）与 **UBSan**（未定义行为） | 调试期神器，慢约 2x |
| `-fsanitize=thread` | 启用 **TSan** 检测多线程数据竞争 | **不能与 ASan 同时开启** |
| `-fno-omit-frame-pointer` | 保留栈帧指针 `rbp` | 让崩溃回溯/性能采样 `perf` 栈更准确 |
| `-MMD -MP` | 自动生成 `.d` 头文件依赖文件（防改头文件未重编） | Makefile 自动追踪依赖必配 |

**日常黄金编译组合：**
```bash
g++ -std=c++20 -g -O1 -Wall -Wextra -Wpedantic \
    -fsanitize=address,undefined -fno-omit-frame-pointer \
    -pthread main.cpp -o main && ./main
```

#### (b) 二进制、符号与系统调用透视工具

| 工具 | 参数与用途 | 典型命令 |
| --- | --- | --- |
| `ar` | `r` 替换/插入，`c` 创建，`s` 建符号索引；打包静态库 `.a` | `ar rcs libmath.a add.o mul.o` |
| `nm` | `-C` C++ 符号去混淆（demangle）；`-u` 只看未定义符号；`-D` 看动态符号 | `nm -C -u main.o`（查 `undefined reference` 缺谁） |
| `objdump` | `-d` 反汇编代码段；`-C` 去混淆；`-h` 段表头；`-t` 符号表 | `objdump -d -C main.o \| head -n 40` |
| `readelf` | `-h` ELF 头（架构/入口）；`-S` 节头；`-s` 符号；`-d` 动态依赖 | `readelf -d ./app \| grep NEEDED` |
| `ldd` | 列出可执行文件运行期依赖的 `.so` 及是否找到（`not found`） | `ldd ./app` |
| `strace` | 追踪进程系统调用：`-f` 跟子进程；`-e trace=openat,read,write` 过滤；`-p <pid>` 附着；`-o` 输出 | `strace -f -e trace=network ./server` |

#### (c) `gdb` 调试器高频命令

| GDB 命令 | 作用 | 说明 |
| --- | --- | --- |
| `gdb --args ./app -p 8080` | 带命令行参数启动调试 | 推荐编译加 `-g -O0` |
| `b main` / `b a.cpp:42 if i==5` | 普通断点 / **条件断点** | `info b` 查看，`d 1` 删 1 号断点 |
| `r` / `c` | 运行 / 继续跑到下一个断点或崩溃 | — |
| `n` / `s` / `finish` | 单步跳过 / 单步步入 / 跑完当前函数并停在返回点 | — |
| `bt` / `f 2` | 打印完整调用栈 / 切换到第 2 帧 | 崩溃定位首选 |
| `p expr` / `display expr` | 打印表达式 / 每次停下自动打印 | `p/x val` 十六进制打印 |
| `info locals` / `info args` / `info threads` | 看当前帧局部变量 / 形参 / 全部线程 | — |
| `watch x` | 数据观察点（变量 `x` 被修改时自动暂停） | 抓“谁改坏了我的值”神器 |
| `x/16bx addr` | 检查内存：`16` 个单元，`b` 字节(`h`/`w`/`g` 为 2/4/8 字节)，`x` 十六进制 | 看原始字节序/越界现场 |
| `thread apply all bt` | **打印所有线程的调用栈** | 排查死锁/卡死一键利器 |
| `gdb ./app core` | 分析崩溃转储文件 | 先在 Shell 开 `ulimit -c unlimited` |

#### (d) `cmake`、`ctest`、`ninja` 与 `git`

| 工具 | 常用命令与参数 | 说明 |
| --- | --- | --- |
| `cmake` | `-S .` 源码目录；`-B build` 构建目录；`-G Ninja` 指定生成器；`-DKEY=VAL` 传变量（如 `-DCMAKE_BUILD_TYPE=Debug -DCMAKE_EXPORT_COMPILE_COMMANDS=ON`） | 配置生成阶段 |
| `cmake --build` | `cmake --build build -j --target my_app`（`-j` 并行；`--target` 仅编指定目标） | 跨生成器统一构建 |
| `ctest` | `ctest --test-dir build --output-on-failure -R "parser" -V`（`-R` 正则过滤；`-V` 详显） | 运行单元测试 |
| `ninja` | `-C build` 切构建目录；`-j N` 并行度；`-v` 显示真实编译命令行；`-t targets` 列目标 | 极速构建工具 |
| `git` 常用 | `status`、`diff`（`--staged` 看暂存）、`add -p`（交互按块暂存）、`commit -m`、`log --oneline --graph --decorate -n 20` | 查看与提交 |
| `git` 分支 | `switch -c feat`（建并切新分支）、`merge`、`rebase`、`stash push -m "..."` / `pop` | 分支与临时暂存 |
| `git` 撤销 | `restore <f>`（丢工作区改动）、`restore --staged <f>`（退暂存区）、`reset --soft HEAD~1`（撤提交留代码）、`revert <hash>`（新提交反向回滚，适合已 push）、`reflog`（找回误删提交） | 破坏性操作 `--hard` 前先确认 |

---

## 第三部分：POSIX 系统调用与网络 / 并发 API 契约速查

> [!note] 通用失败约定
> 绝大多数 POSIX 系统调用成功返回 `0`（或非负 `fd` / 字节数），**失败返回 `-1` 并设置线程局部 `errno`**（`mmap` 失败返回 `MAP_FAILED`，`getaddrinfo` 直接返回错误码而不置 `errno`）。
> - **`EINTR`**：阻塞调用被信号打断，通常应循环重试。
> - **`EAGAIN` / `EWOULDBLOCK`**：非阻塞 fd 当前无数据可读写（或内核发送缓冲满），**不是致命错误**，应等 `epoll` 再次就绪。

### 3.1 文件与底层 I/O

| 函数原型与头文件 | 核心参数 / 常用标志 | 返回值与常见 `errno` | 关键陷阱 |
| --- | --- | --- | --- |
| `int open(const char *path, int flags, ... /* mode_t mode */);`<br>`<fcntl.h>` | `flags` 必选其一：`O_RDONLY` / `O_WRONLY` / `O_RDWR`。<br>可 `\|` 组合：`O_CREAT`(不存在则建)、`O_TRUNC`(截断为 0)、`O_APPEND`(原子追加)、`O_NONBLOCK`(非阻塞)、`O_CLOEXEC`(exec 时自动关闭 fd) | 成功返回新 `fd >= 0`；失败 `-1`<br>`ENOENT` / `EACCES` / `EISDIR` / `EMFILE` | **带 `O_CREAT` 时必须传第 3 参数 `mode`（如 `0644`）**，否则新文件权限是栈垃圾！实际权限为 `mode & ~umask` |
| `int close(int fd);`<br>`<unistd.h>` | 要关闭的文件描述符 | 成功 `0`；失败 `-1`（`EBADF`/`EINTR`/`EIO`） | 不可 double close（可能误关已被其他线程复用的同号 fd） |
| `ssize_t read(int fd, void *buf, size_t count);`<br>`<unistd.h>` | 缓冲区与请求读取的最大字节数 | `>0` 实际字节数；**`0` 表示 EOF（对端正常关闭）**；`-1` 错误（`EINTR`/`EAGAIN`/`ECONNRESET`） | **允许短读**（返回 `< count` 不代表 EOF）；流套接字/管道需循环读直到满足协议长度 |
| `ssize_t write(int fd, const void *buf, size_t count);`<br>`<unistd.h>` | 源数据与长度 | `>=0` 实际写入字节数；`-1` 错误（`EINTR`/`EAGAIN`/`EPIPE`/`ENOSPC`） | **允许短写**，必须循环补写剩余字节；向已关闭对端的 socket/管道写会触发 `SIGPIPE` 默认杀死进程！ |
| `off_t lseek(int fd, off_t offset, int whence);`<br>`<unistd.h>` | `whence`：`SEEK_SET`(开头) / `SEEK_CUR`(当前) / `SEEK_END`(末尾) | 成功返回新偏移；失败 `(off_t)-1`（`ESPIPE`） | 管道、FIFO、socket 不支持 `lseek` |
| `int fsync(int fd);` / `int fdatasync(int fd);`<br>`<unistd.h>` | 刷写脏页到持久化存储（`fdatasync` 跳过非必要元数据如 `atime`） | 成功 `0`；失败 `-1` | `write()` 返回仅表示进了内核页缓存，断电保护须 `fsync` |
| `int fcntl(int fd, int cmd, ...);`<br>`<fcntl.h>` | 常用：`F_GETFL`/`F_SETFL`（改 `O_NONBLOCK`）；`F_GETFD`/`F_SETFD`（改 `FD_CLOEXEC`） | 视 `cmd` 而定；失败 `-1` | 设非阻塞须“先读再按位或再写”：`int fl = fcntl(fd, F_GETFL, 0); fcntl(fd, F_SETFL, fl \| O_NONBLOCK);` |
| `int stat(const char *path, struct stat *st);`<br>`int fstat(int fd, struct stat *st);`<br>`<sys/stat.h>` | 填充文件大小 `st_size`、权限与类型 `st_mode`、修改时间等 | 成功 `0`；失败 `-1`（`ENOENT`） | 类型判断用宏 `S_ISREG(st.st_mode)`、`S_ISDIR(st.st_mode)` |
| `int pipe(int pipefd[2]);`<br>`<unistd.h>` | `pipefd[0]` 为**读端**，`pipefd[1]` 为**写端** | 成功 `0`；失败 `-1`（`EMFILE`） | Linux 有 `pipe2(fds, O_CLOEXEC \| O_NONBLOCK)`；父子进程各须关掉不用的那端，否则读端永不见 EOF |
| `int dup(int oldfd);` / `int dup2(int oldfd, int newfd);`<br>`<unistd.h>` | 复制 fd（共享同一内核打开文件描述与偏移）；`dup2` 原子地将 `newfd` 重定向到 `oldfd` | 成功返回新 fd；失败 `-1` | Shell 重定向核心：`dup2(file_fd, STDOUT_FILENO);` |

### 3.2 进程与信号

| 函数原型与头文件 | 核心参数与常用宏 | 返回值与陷阱 |
| --- | --- | --- |
| `pid_t fork(void);`<br>`<unistd.h>` | 无参数；写时复制（COW）克隆当前进程 | **一次调用两次返回**：父进程得子 PID (`>0`)，子进程得 `0`，失败 `-1`（`EAGAIN`/`ENOMEM`）。**`fork` 前应先 `fflush(stdout)`**，否则缓冲会被拷贝两份打印两次！ |
| `int execve(const char *path, char *const argv[], char *const envp[]);`<br>`int execvp(const char *file, char *const argv[]);`<br>`<unistd.h>` | `argv` 末尾必以 `NULL` 结束；`execvp` 会自动按 `PATH` 搜可执行文件 | **成功不返回**（原进程映像被替换）；只有失败才返回 `-1`（`ENOENT`/`EACCES`）。紧接着通常调 `_exit(127)` |
| `pid_t wait(int *wstatus);`<br>`pid_t waitpid(pid_t pid, int *wstatus, int options);`<br>`<sys/wait.h>` | `pid=-1` 等任意子进程；`options=WNOHANG` 非阻塞轮询。解码宏：`WIFEXITED(st)`→`WEXITSTATUS(st)`；`WIFSIGNALED(st)`→`WTERMSIG(st)` | 返回回收的子 PID；`WNOHANG` 且无子退出返回 `0`；失败 `-1`（`ECHILD`）。不回收产生僵尸进程 `Z` |
| `void _exit(int status);`<br>`<unistd.h>` | 仅传递退出码给内核，立刻终止进程 | **不刷新 stdio 缓冲、不跑 `atexit`/析构**。`fork` 后的子进程失败退出必用 `_exit` 而非 `exit` |
| `pid_t getpid(void);` / `pid_t getppid(void);`<br>`<unistd.h>` | 获取当前进程 PID / 父进程 PID | 永远成功 |
| `int sigaction(int signum, const struct sigaction *act, struct sigaction *oldact);`<br>`<signal.h>` | `act->sa_handler` 设为回调/`SIG_IGN`/`SIG_DFL`；`sigemptyset(&act->sa_mask)`；`sa_flags` 常用 `0` 或 `SA_RESTART` | 成功 `0`；失败 `-1`。比老式 `signal()` 行为跨平台稳定。<br>**⚠️ 异步信号安全（async-signal-safe）铁律**：信号处理函数内**绝不可调用** `printf`、`malloc`/`new`、加锁 `mutex` 或 `std::cout`！只设 `volatile sig_atomic_t` 标志位或用 `write()`/`eventfd` |

### 3.3 内存映射

| 函数原型与头文件 | 核心参数与常用宏 | 返回值与陷阱 |
| --- | --- | --- |
| `void *mmap(void *addr, size_t len, int prot, int flags, int fd, off_t off);`<br>`<sys/mman.h>` | `addr` 常传 `nullptr`；`prot`：`PROT_READ`/`PROT_WRITE`/`PROT_EXEC`/`PROT_NONE`；`flags`：**必选其一** `MAP_PRIVATE`(写时复制不回写文件) 或 `MAP_SHARED`(改动回写文件/进程间共享)，纯匿名堆分配加 `MAP_ANONYMOUS`（此时 `fd=-1, off=0`）；`off` 须按页（通常 4096）对齐 | **失败返回 `MAP_FAILED`（即 `(void*)-1`），不是 `NULL`！** 映射 0 字节返回 `EINVAL` |
| `int munmap(void *addr, size_t len);`<br>`<sys/mman.h>` | 解除映射（`addr` 须页对齐） | 成功 `0`；失败 `-1` |
| `int mprotect(void *addr, size_t len, int prot);`<br>`<sys/mman.h>` | 动态修改映射区读写执行权限 | 成功 `0`；失败 `-1`。JIT/守护页常用 |

### 3.4 Socket 网络、字节序与 I/O 多路复用

#### (a) Socket 核心生命周期

| 函数原型与头文件 | 核心参数 | 返回值与常见 `errno` / 陷阱 |
| --- | --- | --- |
| `int socket(int domain, int type, int proto);`<br>`<sys/socket.h>` | `domain`：`AF_INET`(IPv4)/`AF_INET6`/`AF_UNIX`；`type`：`SOCK_STREAM`(TCP)/`SOCK_DGRAM`(UDP)，Linux 可 `\| SOCK_NONBLOCK \| SOCK_CLOEXEC`；`proto` 常 `0` | 成功 `fd >= 0`；失败 `-1` |
| `int bind(int fd, const struct sockaddr *addr, socklen_t len);` | 绑定本地 IP 与端口 | 失败 `-1`（`EADDRINUSE` 端口被占或 `TIME_WAIT`；`EACCES` 普通用户绑 `<1024`） |
| `int listen(int fd, int backlog);` | 把主动 socket 变为监听 socket；`backlog` 为全连接队列上限建议值 | 成功 `0`；失败 `-1` |
| `int accept(int fd, struct sockaddr *addr, socklen_t *len);` | 从全连接队列取一条连接（Linux 可用 `accept4(..., SOCK_NONBLOCK \| SOCK_CLOEXEC)`） | 成功新连接 `conn_fd >= 0`；非阻塞无连接时 `-1` + `EAGAIN` |
| `int connect(int fd, const struct sockaddr *addr, socklen_t len);` | 发起连接 | 阻塞成功 `0`；**非阻塞返回 `-1` + `errno == EINPROGRESS`**（正常！需等 `epoll` 可写后再 `getsockopt(SO_ERROR)` 查真成败） |
| `ssize_t send(int fd, const void *buf, size_t n, int flags);`<br>`ssize_t recv(int fd, void *buf, size_t n, int flags);` | `flags`：`MSG_NOSIGNAL`(Linux 禁止写断连时发 `SIGPIPE`，改返 `EPIPE`)、`MSG_PEEK`(偷看不出队) | TCP 是**字节流无消息边界**（会粘包/拆包），`recv` 返回 `0` 代表对端正常关闭（FIN） |
| `ssize_t sendto(..., dst, dstlen);`<br>`ssize_t recvfrom(..., src, &srclen);` | UDP 无连接收发，每次携对端地址 | UDP 保留报文边界；接收缓冲过小会截断丢弃多余字节 |
| `int shutdown(int fd, int how);` | `SHUT_RD` / `SHUT_WR`(发 FIN，半关闭！) / `SHUT_RDWR` | **`shutdown` 立即发 FIN，不管引用计数；`close` 只减 fd 引用计数**（归 0 才断连） |
| `int setsockopt(int fd, int level, int opt, const void *val, socklen_t len);`<br>`int getsockopt(...);` | 常用：`SOL_SOCKET` + `SO_REUSEADDR`（允许重启立刻重绑 `TIME_WAIT` 端口）；`IPPROTO_TCP` + `TCP_NODELAY`（禁 Nagle 算法降延迟）；`SOL_SOCKET` + `SO_ERROR`（取并清除异步连接错误码） | 成功 `0`；失败 `-1`。**`SO_REUSEADDR` 须在 `bind()` 之前设置！** |
| `int getaddrinfo(const char *node, const char *svc, const struct addrinfo *hints, struct addrinfo **res);`<br>`<netdb.h>` | 现代推荐域名/IP/端口解析（兼容 IPv4/IPv6）；用完必调 `freeaddrinfo(res)` | **失败直接返回非 0 错误码，不置 `errno`**，用 `gai_strerror(rc)` 翻译 |
| `int inet_pton(int af, const char *src, void *dst);`<br>`const char *inet_ntop(int af, const void *src, char *dst, socklen_t sz);`<br>`<arpa/inet.h>` | 文本 IP 与二进制网络字节序互转 | **`inet_pton` 特别约定：成功返回 `1`，格式非法返回 `0`，协议族错返回 `-1`！** |
| `int socketpair(int domain, int type, int proto, int sv[2]);`<br>`<sys/socket.h>` | 创建一对相连的匿名全双工 `AF_UNIX` 套接字（常用于事件唤醒/进程间通信） | 成功 `0`；失败 `-1` |

#### (b) 字节序转换（主机序 ↔ 网络大端序）

| 函数 | 宽度 / 方向 | 头文件（Linux） |
| --- | --- | --- |
| `htons` / `ntohs` | 16 位无符号（端口 `sin_port` 必调！） | `<arpa/inet.h>` |
| `htonl` / `ntohl` | 32 位无符号（IPv4 地址等） | `<arpa/inet.h>` |
| `htobe64` / `be64toh` | 64 位无符号（自定义二进制协议） | `<endian.h>`（**Linux/glibc 专有**，Windows 无此头，需用 `htonll`/手写移位） |

#### (c) I/O 多路复用：`select` / `poll` / `epoll`

| 函数原型与头文件 | 核心参数与常用事件宏 | 关键特性 / 避坑 |
| --- | --- | --- |
| `int select(int nfds, fd_set *r, fd_set *w, fd_set *e, struct timeval *tv);`<br>`<sys/select.h>` | `nfds = max_fd + 1`；每次调用会修改 `fd_set` 与 Linux 下的 `tv` | 跨平台，但受 **`FD_SETSIZE`（默认 1024）硬上限**且每次 $O(n)$ 拷贝扫描 |
| `int poll(struct pollfd *fds, nfds_t nfds, int timeout_ms);`<br>`<poll.h>` | `events` 监听 / `revents` 返回：`POLLIN`、`POLLOUT`、`POLLERR`、`POLLHUP`；`timeout_ms`: `-1` 永久等，`0` 立刻返回 | 无 1024 上限，但内核仍每次 $O(n)$ 扫描全部 `fds` |
| `int epoll_create1(int flags);`<br>`<sys/epoll.h>` | `flags` 传 `EPOLL_CLOEXEC`（或 `0`） | Linux 专有；返回 epoll 实例 fd（用完记得 `close`） |
| `int epoll_ctl(int epfd, int op, int fd, struct epoll_event *ev);`<br>`<sys/epoll.h>` | `op`：`EPOLL_CTL_ADD` / `MOD` / `DEL`。<br>常用事件：`EPOLLIN`(可读)、`EPOLLOUT`(可写)、`EPOLLET`(边缘触发)、`EPOLLRDHUP`(对端半关闭)、`EPOLLONESHOT`(触发一次后自动禁用防多线程重入)、`EPOLLERR`/`EPOLLHUP`(内核自动监听，无需显式加) | **同一 fd 不可重复 `ADD`（返 `EEXIST`）**；`close(fd)` 会从内核树移除（但若被 `dup` 过副本仍在，好习惯是先 `DEL` 再 `close`） |
| `int epoll_wait(int epfd, struct epoll_event *events, int maxevents, int timeout_ms);`<br>`<sys/epoll.h>` | 填入就绪数组；`timeout_ms`: `-1` 阻塞，`0` 非阻塞 | 返回就绪个数 `n`（`0` 超时；`-1` 错误，注意 **`EINTR` 应重试**）。<br>**LT vs ET 铁律**：默认 LT（水平触发）未读完会反复通知；**ET（边缘触发 `EPOLLET`）仅在状态变化时通知一次，必须配合 `O_NONBLOCK` 循环 `read`/`write`/`accept` 直到返回 `EAGAIN`！** |

### 3.5 错误码与诊断函数

| 函数原型与头文件 | 含义与坑 |
| --- | --- |
| `errno`（`<cerrno>` / `<errno.h>`） | 线程局部 `int` 变量；**失败后立刻保存 `int err = errno;`**，否则后续 `printf`/`close` 可能覆盖它 |
| `void perror(const char *s);`（`<cstdio>` / `<stdio.h>`） | 直接向 `stderr` 打印 `"s: <errno 描述>\n"` |
| `char *strerror(int errnum);`（`<cstring>` / `<string.h>`） | 将错误码转为可读字符串（非保证线程安全） |
| `int strerror_r(int errnum, char *buf, size_t len);` | 线程安全版。**Linux glibc 大坑**：默认可能导出 **GNU 版本**（返回 `char*` 且未必写 `buf`！），想用返回 `int` 的 **POSIX 版本**需确保 `_POSIX_C_SOURCE >= 200112L && !_GNU_SOURCE` |

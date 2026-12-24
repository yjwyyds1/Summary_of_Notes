---
id: ENG-09
title: Git三棵树快照模型与对象原理
aliases:
  - ENG-09
  - Git三棵树与对象原理
  - Git底层存储模型
module: 01_Linux与工程工具链 / 04_Git版本控制精髓
source_books:
  - "Pro Git 2e Ch.10 Git Internals"
  - "MIT Missing Semester: Version Control (Git)"
  - "Learn Git Branching"
prerequisites:
  - "[[ENG-08_GoogleTest单元测试与CTest回归锁死|ENG-08]]"
status: todo
estimated_minutes: 35
tags:
  - engineering
  - git
  - internals
  - version-control
---

# ENG-09：Git三棵树快照模型与对象原理

> [!abstract] 🧭 本课定位
> 学完本课，你能彻底看透 `git add`、`git commit`、`git status -s` 与 `.git/` 目录的底层机制，靠底层模型推导命令，不再死记硬背。
> - **前置依赖**：[[ENG-08_GoogleTest单元测试与CTest回归锁死|ENG-08 GoogleTest 单元测试与 CTest 回归锁死]]
> - **上一课**：[[ENG-08_GoogleTest单元测试与CTest回归锁死|ENG-08]] ｜ **下一课**：[[ENG-10_分支指针流转merge与rebase黄金法则|ENG-10 分支指针流转：merge 与 rebase 黄金法则]]
> - **跨学科联动**：[[ENG-11_合并冲突拆解与后悔药全集|ENG-11 合并冲突与后悔药]] · [[OS-07_VFS_inode页缓存与WAL崩溃一致性|OS 文件系统与内容寻址]]
> - **最低通关**：能指出“改完 `v2` 暂存后再改 `v3`”时测试跑的是哪一版、普通提交会带走哪一版，以及如何发现漏交的新增测试；复杂变基与历史重写可暂缓。

---

## 一、为什么需要这个设计？（从痛点到直觉）

传统版本控制系统（如 SVN）把每次提交当成“按行记录增删改的补丁本”，而 **Git 本质上是一个“给整个项目拍全量快照的内容寻址数据库”**。不理解这层差异，日常用 Git 时一定会遇到三个经典困惑：

- **困惑 1（修改凭空消失）**：改完代码敲了 `git add`，提交前发现有个变量名拼错又在编辑器改了一行，却忘了再 `add`；直接 `git commit` 后，推送到远程的居然是**上一个半成品版本**。
- **困惑 2（极速切分支的秘密）**：几万个文件的 C++ 仓库，切换分支往往只需几十毫秒，它是怎么做到的？
- **困惑 3（删了文件体积不减）**：不小心把一个 100MB 的模型或编译产物提交进了历史，哪怕下个版本立刻 `git rm` 删掉并提交，`.git/` 目录体积依然纹丝不动。

只要建立**“三棵树 + 不可变快照”**心智模型，这三个现象瞬间迎刃而解：
- **工作区（Working Directory）**：你在硬盘上肉眼可见的真实文件（相当于超市货架）。
- **暂存区（Index / Staging Area）**：准备拍进下一张快照的预览清单（推在手里的**购物车**）。`git commit` **只打包购物车里的内容**，根本不看货架！
- **仓库历史（HEAD Commit）**：放进 `.git/objects/` 的**不可变历史相册**。历史一旦落盘只增不改，且相同内容的文件永远只存一份。

> [!summary] ⚡ 核心结论
> 1. **内容寻址 KV 存储**：`.git/objects` 仅靠 `blob`（纯文件内容）、`tree`（目录结构与文件名）和 `commit`（根树指针与父提交）三种不可变对象支撑整个历史。
> 2. **全量快照 + 自动去重**：每次提交都会生成当前目录树的完整快照，未修改的文件直接复用旧 `blob` 的 40 位 SHA-1 哈希指针，绝不重复存盘。
> 3. **三棵树边界清晰**：`git diff` 对比“工作区 vs 暂存区”，`git diff --staged` 对比“暂存区 vs `HEAD`”，`git commit` 永远只读取暂存区。

---

## 二、核心原理分步讲透

### 2.1 三棵树流转：为什么 Git 要多设计一个暂存区？

很多初学者觉得“多一个 `git add` 好麻烦”，其实**暂存区（Index）是实现干净“原子提交”的核心机制**：

```mermaid
flowchart TD
    WD["1. 工作区 (Working Directory)"] -->|"git add 文件"| IDX["2. 暂存区 (Index 购物车)"]
    IDX -->|"git commit"| REPO["3. 仓库历史 (HEAD 不可变快照)"]
    REPO -->|"git restore --staged 文件"| IDX
    IDX -->|"git restore 文件"| WD
    WD -.->|"git diff (未暂存改动)"| IDX
    IDX -.->|"git diff --staged (待提交终审)"| REPO
```

假如你在修复 Bug 的同时，顺手重构了另一个模块的代码，还加了两行临时调试日志。有了暂存区，你就可以用 `git add -p` 把 Bug 修复的几行代码块放进购物车先提交一次，再把重构代码单独提交一次，调试日志留在工作区不提交——**绝不会把三件事混成一团提交到历史里**。

### 2.2 读懂 `git status -s` 的双列状态密码

运行简短状态命令 `git status -s` 时，每个文件名前面都有 **2 个字符宽的状态槽位**（左边一列 `X`，右边一列 `Y`），它们正好对应三棵树之间的两次对比：
- **左列（`X`）**：比较的是 **暂存区（Index） vs 仓库最新提交（HEAD）**（代表“购物车里放了什么新改动”）。
- **右列（`Y`）**：比较的是 **工作区（Working） vs 暂存区（Index）**（代表“磁盘上还有哪些没放进购物车的改动”）。

| 状态码 | 含义解析（左列=Index vs HEAD，右列=Working vs Index） | 此时若直接 `git commit` 会发生什么？ | 下一步推荐动作 |
| :--- | :--- | :--- | :--- |
| **`??`** | 全新未跟踪文件（Index 与 HEAD 均无记录） | 不会被提交，留在工作区 | 写 `git add` 纳入跟踪，或写入 `.gitignore` |
| **` M`**（右 M） | 工作区已修改，但尚未执行 `git add` | **什么都不会被提交**（提示无暂存修改） | 用 `git diff` 查看具体改动 |
| **`M `**（左 M） | 已执行 `git add`，工作区与暂存区完全一致 | 正常将本次修改提交进历史 | 用 `git diff --staged` 终审后 `commit` |
| **`MM`**（双 M） | **三棵树全不同**：`add` 过一次后，磁盘上又改了新内容！ | **只提交暂存区的中间旧版**，工作区最新版留在磁盘 | 再次执行 `git add` 用新版覆盖暂存区 |
| **`A `**（左 A） | 新文件已放进暂存区（HEAD 中尚无此文件） | 正常将新文件写入新提交 | 提交前核对是否误加了临时文件 |

### 2.3 `.git/objects` 的三大不可变对象与引用链

当你敲下 `git add` 和 `git commit` 时，Git 并没有在暗处偷偷存“改了第几行”，而是自底向上构建了这样一条引用链：

```mermaid
flowchart TD
    HEAD["HEAD (.git/HEAD)"] -->|"ref: refs/heads/main"| MAIN["main 分支指针 (40位哈希)"]
    MAIN --> COMMIT["Commit 9f3a1c (tree + parent + author + msg)"]
    COMMIT -->|"tree 指针"| ROOT["Tree 7d8e22 (根目录清单)"]
    ROOT -->|"100644 main.cpp"| B1["Blob a1b2c3 (内容: int main...)"]
    ROOT -->|"100644 copy_main.cpp"| B1
    ROOT -->|"040000 src/"| SUB["Tree c4d5e6 (子目录清单)"]
```

这个精妙设计背后有两条必须吃透的底层规则：
1. **`blob` 只存纯内容，绝不存文件名和权限**：文件名（如 `main.cpp`）和权限（`100644`）只保存在上级 `tree` 对象里。因此，就算两个文件名字不同、甚至放在不同子目录，只要内容一模一样，它们的哈希值就完全相同，`.git/objects/` 里**永远只存一份 `blob`**。
2. **Merkle DAG 防篡改雪崩效应**：`commit` 文本里写死了根 `tree` 的哈希以及上一个 `parent` 提交的哈希。只要历史中任意一个文件的任意 1 个比特被改动，对应的 `blob` 哈希就会变，连带导致 `tree` 哈希、`commit` 哈希以及后面所有子孙提交的哈希全盘改变——历史在数学上不可能被静默篡改。

> [!note]- 🔎 进阶拓展：哈希计算格式、`.git/` 目录地图与历史考古命令
> - **`blob` 哈希是怎么算出来的？**：Git 并不是直接对文件内容做 SHA-1，而是拼接头部字符串 `"blob <字节数>\0<文件原始内容>"` 后计算 40 位十六进制 SHA-1，再用 zlib 压缩后存为 `.git/objects/前2位/后38位`（按前两位分目录是为了避免单目录下文件过多拖慢文件系统查找）。
> - **`.git/` 核心文件地图**：
>   - `.git/HEAD`：正常状态下里面是一行文本 `ref: refs/heads/main`；如果直接存了一个 40 位哈希值，就说明处于游离态（`detached HEAD`）。
>   - `.git/index`：二进制暂存区账本，记录每个跟踪文件的路径、修改时间戳（用于加速 `git status` 判断是否被改动）以及对应的 `blob` 哈希。
>   - `.git/refs/`：`heads/` 存本地分支指针，`remotes/origin/` 存远端跟踪指针，`tags/` 存标签指针。
> - **工程排错考古利器**：
>   - `git log -S "func_name"`：Pickaxe 搜索，精准找出历史上哪次提交新增或删除了某段代码字符串。
>   - `git blame -L 20,40 -w file.cpp`：按行追溯最后修改者与提交（`-w` 忽略纯空格与缩进变动）。
>   - `git config --list --show-origin`：排查生效的 Git 配置项及其来自哪一层配置文件（`system` < `global` < `local`）。

---

## 本章用到的命令参数与接口速查

### 1. 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` / `echo >` / `cat` / `rm -rf` | `coreutils` / Bash | 建沙盒、条件串联、切目录、写文件、读文件、清理临时目录 | 练习放在独立沙盒 `~/cs-lab/eng09_repo`，勿污染共用仓库 |
| `git init -b main` | Git 仓库初始化 | 初始化 `.git/` 并显式将默认分支命名为 `main` | 避免老版 Git 默认创建 `master` |
| `git config --local` / `--list --show-origin` | Git 配置 | `--local` 仅写入当前仓库 `.git/config`；`--list --show-origin` 排查生效配置项及其来源文件 | 优先级：`system` < `global` < `local` |
| `git add <文件>` / `git add -p` | Git 暂存区 | 将当前时刻的工作区内容写入 `.git/objects` 生成 `blob` 并更新暂存区（Index）；`-p`（patch）按代码块逐段交互筛选暂存 | `git add` 后再改文件**不会自动更新暂存区**（会进入 `MM` 状态）；戒掉无脑 `git add .` |
| `find .git/objects -type f \| wc -l` | `find` + `wc` | 统计 `.git/objects` 内实际落盘的普通对象文件数（验证相同内容共享 1 个 `blob`） | `commit` 前对象就已在 `git add` 阶段落盘 |
| `git commit -m "..."` | Git 提交 | 只读取**暂存区（Index）**生成不可变 `tree` 与 `commit` 对象，忽略工作区未暂存改动 | `-m` 直接传说明，不弹编辑器 |
| `cat .git/HEAD` / `cat .git/refs/heads/main` | 查看 Git 内部指针 | 正常时 `.git/HEAD` 存 `ref: refs/heads/main`；游离态直接存 40 位哈希；分支指针只是 40 字节文本文件 | 直观破除“分支=复制一份代码目录”的误解 |
| `git cat-file -p HEAD` / `"HEAD^{tree}"` | Git 底层配管命令 | `-p` 按类型解压并格式化打印对象内容；`HEAD^{tree}` 解析出该提交的根 `tree` 哈希 | 部分 Shell 会转义 `^`，建议用双引号包住 `"HEAD^{tree}"` |
| `git status -s`（`--short`） | Git 状态 | 双列简写状态：左列 = `Index vs HEAD`、右列 = `Working vs Index` | `??` 未跟踪、` M` 未暂存、`M ` 已暂存、`MM` 三棵树全不同、`A ` 新文件已暂存 |
| `git diff` / `--staged`（`--cached`） / `HEAD` / `--unified=0` | Git 差异对比 | 无参数：**工作区 vs 暂存区**；`--staged`：**暂存区 vs `HEAD`**；`HEAD`：**工作区 vs `HEAD`**；`--unified=0` 不带上下文行 | 普通 `git diff` **看不到 `??` 未跟踪新文件** |
| `git show HEAD:state.txt` | Git 对象提取 | 直接从指定提交的历史快照中读取某文件内容（不改动工作区） | 核验“刚刚提交进去的到底是哪一版” |
| `git switch --detach HEAD~1` / `git switch -c rescue_branch` | Git 分支切换 | `--detach` 脱离分支直接检出历史提交（制造游离 `HEAD`）；`-c` 原地创建新分支接住游离提交 | 在游离态提交后直接切回 `main` 会丢失分支引用 |
| `git rm --cached` | Git 停止跟踪 | 仅把文件从暂存区（Index）移除，**保留磁盘文件** | 搭配 `.gitignore` 补救误跟踪的二进制/密钥；单纯 `git rm` 不缩小历史 `.git/` 体积 |
| `git filter-repo` / `git gc` | Git 历史清理与回收 | 彻底重写历史抹除大文件引用，再由 `gc` 回收无引用对象 | 仅在必须为仓库瘦身且团队协商一致时使用 |
| `git log -S "fn"` / `git blame -L 20,40 -w` | Git 考古定位 | `-S`（Pickaxe）搜增删过某字符串的提交；`blame -L` 追溯指定行作者（`-w` 忽略空白变动） | 定位“这段代码谁何时为什么加的” |

### 2. 头文件与 C++ 接口速查表（`git_model.cpp` 内存模型）

| 符号 / 接口 | 所属头文件（版本/平台） | 作用、参数与返回值 | 同族高频用法与避坑 |
| :--- | :--- | :--- | :--- |
| `std::map<std::string, std::string>` / `.at(key)` | `<map>` (C++98+) | 有序键值映射表；`.at(key)` 查不存在的键抛 `std::out_of_range`（不意外插入空项） | 对比 `operator[]`：键不存在时会默认插入空值；本模型**不访问 `.git`、不计算 SHA-1** |
| `std::optional<std::string>` / `std::nullopt` / `.has_value()` | `<optional>` (C++17+) | 显式区分“自动合并成功得字符串”与“三方冲突需人工裁决（`nullopt`）” | 解引用 `*opt` 前必先判空 |
| `std::string` | `<string>` (C++98+) | 表示文件名与单行内容值副本 | 值复制模拟快照捕获，不改变源 `map` |
| `std::cout` | `<iostream>` (C++98+) | 打印 `head`/`index`/`work`/`captured` 状态 | 输出仅用于核对概念模型，不等同真实 Git 验证 |

> 更多同族接口与参数详解见 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] · [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

下面我们不用任何“一键黑盒脚本”，而是一步一步手动敲命令，亲眼看着 `.git/objects` 里的对象如何诞生，以及 `MM` 状态下三棵树如何各自独立演化。

### 步骤 1：初始化隔离沙盒仓库并配置本地身份

**这一步干什么**：创建一个干净的临时练习目录，初始化 `main` 分支，并仅在该仓库内设置作者身份，避免污染你的全局 Git 配置。

```bash
mkdir -p ~/cs-lab/eng09_repo && cd ~/cs-lab/eng09_repo
```

- **参数解释**：`-p` 递归建目录；`&& cd` 确保目录创建成功后立刻进入。

接着初始化仓库并设置仓库级局部配置：

```bash
git init -b main
```

- **参数解释**：`-b main` 指定初始默认分支名为 `main`（老版本 Git 默认是 `master`，显式指定可与现代工程对齐）。

然后配置仅当前仓库生效的用户名和邮箱：

```bash
git config --local user.name "Alice" && git config --local user.email "alice@example.com"
```

- **参数解释**：`--local` 表示只写入当前仓库的 `.git/config`，不改动用户的 `~/.gitconfig`。

---

### 步骤 2：创建两个内容相同的文件并 `git add`，验证内容寻址去重

**这一步干什么**：在工作区生成两个**文件名不同、内容完全一致**的 C++ 文件，执行 `git add` 后立刻检查 `.git/objects` 里实际生成了几个对象文件。

```bash
echo "int main() { return 0; }" > main.cpp && echo "int main() { return 0; }" > copy_main.cpp
```

- **命令解释**：用 `echo "..." > 文件` 分别写入完全相同的 25 个字节（含末尾换行符）。

现在将两个文件放进暂存区：

```bash
git add main.cpp copy_main.cpp
```

接着统计 `.git/objects` 目录下的普通文件数量：

```bash
find .git/objects -type f | wc -l
```

- **参数与符号解释**：
  - `find .git/objects`：递归扫描 Git 底层对象库目录。
  - `-type f`：只统计普通文件（过滤掉 `info/`、`pack/` 等目录项）。
  - `| wc -l`：通过管道把结果传给 `wc -l` 统计行数（即对象文件总数）。
- **预期输出**：
```text
1
```
- **关键结论**：你明明 `add` 了 2 个文件，却**还没执行 `git commit`**，`.git/objects` 里就已经出现了对象，而且总数只有 **`1`** 个！这直接证明了两件事：① `blob` 在 `git add` 时就立刻生成落盘；② 内容相同的两个文件共享同一份 `blob` 实现自动去重。

---

### 步骤 3：执行 `git commit` 并解剖 `HEAD` 到 `Commit` 的引用链

**这一步干什么**：把购物车（暂存区）里的快照正式提交，然后顺着 `HEAD -> 分支文件 -> Commit 对象` 一层层剥开看。

```bash
git commit -m "feat: add identical files"
```

- **参数解释**：`-m "..."` 直接在命令行传入提交说明，不弹出交互式文本编辑器。

先查看 `.git/HEAD` 到底存了什么：

```bash
cat .git/HEAD
```

- **预期输出**：
```text
ref: refs/heads/main
```
- **字段解读**：`HEAD` 并不是直接指向某个提交，而是通过 `ref:` 符号引用指向了 `main` 分支指针文件。

再查看 `main` 分支指针文件的内容：

```bash
cat .git/refs/heads/main
```

- **预期输出**：一串 40 位十六进制 SHA-1 哈希（例如 `a1b2c3d4...`，你的机器上因时间戳不同哈希值会不一样）。这说明**分支在底层真的只是一个 40 字节的纯文本文件**。

最后用底层命令窥探 `HEAD` 指向的 `Commit` 对象内部文本：

```bash
git cat-file -p HEAD
```

- **参数解释**：`cat-file` 是专门读取 `.git/objects` 压缩对象的底层配管命令；`-p`（pretty-print）表示按对象类型自动解压并格式化打印可读文本。
- **预期输出与关键字段解读**：
```text
tree 9e1f8a...
author Alice <alice@example.com> 1700000000 +0800
committer Alice <alice@example.com> 1700000000 +0800

feat: add identical files
```
- 注意第一行的 `tree <哈希>`，它指向本次提交根目录的快照清单（因为是首个提交，此时没有 `parent` 行）。

---

### 步骤 4：解剖 `Tree` 对象，亲眼见证双文件名指向同一个 `Blob`

**这一步干什么**：顺着上一步看到的 `tree` 指针，列出本次提交的根目录清单。

```bash
git cat-file -p "HEAD^{tree}"
```

- **参数与符号解释**：`HEAD^{tree}` 是 Git 的对象解析语法，表示“取出 `HEAD` 所指向的那个 `Commit` 里面的根 `Tree` 对象”（在部分 shell 中用双引号包裹可防止 `^` 被转义）。
- **预期输出与关键字段解读**：
```text
100644 blob 3c4e5f...	copy_main.cpp
100644 blob 3c4e5f...	main.cpp
```
- **输出逐列解读**：
  - `100644`：文件模式（普通不可执行文件；若是可执行脚本则是 `100755`，子目录则是 `040000 tree`）。
  - `blob`：对象类型。
  - `3c4e5f...`：两行显示的 **SHA-1 哈希一模一样**！文件名 `copy_main.cpp` 和 `main.cpp` 只存在于这棵 `tree` 里，共同指向磁盘上那唯一的一份 `blob`。

---

### 步骤 5：制造三棵树全不同的 `MM` 状态（`OTHER` $\rightarrow$ `UNKNOWN` $\rightarrow$ `FALLBACK`）

**这一步干什么**：亲手构造“工作区、暂存区、`HEAD` 三个地方内容互不相同”的场景，彻底搞懂 `git status -s` 与两个 `git diff` 的边界。

首先创建 `state.txt` 并提交第一版 `OTHER`（此时三棵树全是 `OTHER`）：

```bash
echo "OTHER" > state.txt && git add state.txt && git commit -m "chore: init state"
```

接着把文件改成 `UNKNOWN` 并放入暂存区（此时 `HEAD=OTHER`，`Index=UNKNOWN`，`Working=UNKNOWN`）：

```bash
echo "UNKNOWN" > state.txt && git add state.txt
```

然后再在编辑器/命令行里把工作区文件改成 `FALLBACK`，**故意不执行 `git add`**（此时三棵树分别是 `HEAD=OTHER`、`Index=UNKNOWN`、`Working=FALLBACK`）：

```bash
echo "FALLBACK" > state.txt
```

现在用简短状态命令查看双列状态码：

```bash
git status -s
```

- **参数解释**：`-s`（short）以紧凑的两列状态码形式展示每文件状态，比默认 `git status` 更直观暴露三棵树差异。
- **预期输出**：
```text
MM state.txt
```
- **解读**：左列 `M` 表示暂存区（`UNKNOWN`）相对 `HEAD`（`OTHER`）有修改；右列 `M` 表示工作区（`FALLBACK`）相对暂存区（`UNKNOWN`）又有新修改。

分别运行两条 `diff` 命令验证对比目标：

```bash
git diff --unified=0 state.txt
```

- **参数解释**：不加参数的 `git diff` 永远对比 **工作区 vs 暂存区**；`--unified=0` 表示不打印上下多余上下文行，只显示改动行本身。
- **预期关键输出**：`-UNKNOWN` / `+FALLBACK`（工作区相对暂存区把 `UNKNOWN` 改成了 `FALLBACK`）。

```bash
git diff --staged --unified=0 state.txt
```

- **参数解释**：`--staged`（等价于 `--cached`）表示把对比目标切换为 **暂存区 vs `HEAD`**。
- **预期关键输出**：`-OTHER` / `+UNKNOWN`（暂存区准备提交的内容相对 `HEAD` 把 `OTHER` 改成了 `UNKNOWN`）。

---

### 步骤 6：在 `MM` 状态下直接 `git commit`，验证到底提交了哪一版

**这一步干什么**：不重新 `git add`，在 `MM` 状态下直接提交，检验 `git commit` 究竟打包了 `UNKNOWN` 还是 `FALLBACK`。

```bash
git commit -m "test: commit during MM state"
```

接着分别读取最新 `HEAD` 里的文件内容与磁盘工作区里的文件内容：

```bash
git show HEAD:state.txt
```

- **参数解释**：`git show <Commit>:<路径>` 直接从仓库历史对象库中提取指定版本的文件内容打印到屏幕。
- **预期输出**：`UNKNOWN`（证明 `git commit` 真的只把暂存区/购物车里的 `UNKNOWN` 拍进了历史！）。

再查看当前磁盘文件与状态：

```bash
cat state.txt && git status -s
```

- **预期输出**：`cat state.txt` 打印 `FALLBACK`，而 `git status -s` 打印 ` M state.txt`（注意左列变为空格，只剩右列 `M`，因为此时 `HEAD` 和暂存区已经同步为 `UNKNOWN`，只剩工作区还是 `FALLBACK`）。

---

### 步骤 7：体验 `detached HEAD`（游离态）与零损失抢救

**这一步干什么**：故意切到某一个历史提交上制造“游离 HEAD”，观察 `.git/HEAD` 的变化，并用一条命令创建分支接住它。

```bash
git switch --detach HEAD~1
```

- **参数解释**：`--detach` 显式允许脱离分支直接检出某个 Commit；`HEAD~1` 表示当前提交的上一代父提交。

查看此时的 `.git/HEAD`：

```bash
cat .git/HEAD
```

- **预期输出**：不再是 `ref: refs/heads/...`，而是直接变成了一串 40 位哈希（例如 `a1b2c3d4...`）！这就是游离态的本质——**`HEAD` 直接指向了一个 Commit，脚下没有分支名字牵着**。

如果此时在游离态新建了提交，切回 `main` 之前只需执行以下命令即可原地新建分支稳妥接住：

```bash
git switch -c rescue_branch
```

- **参数解释**：`-c`（create）以当前游离 `HEAD` 所指提交为起点创建一个名为 `rescue_branch` 的正式分支，并让 `HEAD` 重新指向 `ref: refs/heads/rescue_branch`。（实验完成后可执行 `cd ~ && rm -rf ~/cs-lab/eng09_repo` 清理临时目录）。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：把大文件或密钥提交后，才补写 `.gitignore`

- ❌ **错误做法**：
```bash
echo "app.exe" >> .gitignore
git commit -m "ignore binary"
```
- ✅ **正确做法**：
```bash
git rm --cached app.exe
echo "app.exe" >> .gitignore
git commit -m "stop tracking app.exe and ignore it"
```
- **深层原因**：`.gitignore` **只对尚未被跟踪（`??` 状态）的文件生效**。一旦文件已经进入暂存区（`.git/index`），Git 就会继续忠实追踪它的每次改动。必须先用 `git rm --cached` 把它从暂存区踢出（同时保留磁盘文件不被删除），`.gitignore` 才会起效。

### 4.2 踩坑 2：无脑 `git add .` 导致临时调试代码或敏感文件进仓库

- ❌ **错误做法**：
```bash
git add . && git commit -m "update"
```
- ✅ **正确做法**：
```bash
git add -p
git diff --staged
git commit -m "fix(engine): handle empty input safely"
```
- **深层原因**：`git add .` 会把目录下所有新文件和未过滤的临时脚本一股脑塞进购物车；先用 `git add -p` 按代码块逐段确认放入暂存区，再用 `git diff --staged` 终审一遍即将写入历史的完整内容，才能避免把 `.env` 密钥或调试代码永久焊死在不可变历史里。

### 4.3 踩坑 3：以为用 `git rm` 删掉大文件，仓库体积就会变小

- ❌ **错误认知**：提交了一个 100MB 的数据包，下个提交运行 `git rm data.bin && git commit` 后以为问题已解决。
- ✅ **正确处理**：如果尚未推送到公共仓库，立即用 `git reset` 回退并在提交前剔除；如果已经进入长久历史，必须借助 `git filter-repo` 等工具重写历史彻底抹除旧 `tree` 对该 `blob` 的引用，再配合垃圾回收 `git gc` 释放体积。
- **深层原因**：`git rm` 只是在**新版本**里生成了一棵不再包含 `data.bin` 的新 `tree`，而上一个 `commit` 的旧 `tree` 依然死死抓住那份 100MB 的 `blob` 不放，Git 垃圾回收绝不会删掉仍有引用的对象。

---

## 五、自测与面试追问

**1. 为什么把一个 100MB 的二进制文件 `git commit` 后，下个提交用 `git rm` 删掉，`.git/` 仓库体积依然有 100MB？**
**2. 什么是 `detached HEAD`（游离 `HEAD`）？如果在游离状态下提交了新 Commit，切回 `main` 前怎么挽救？**
**3. 面试追问：`git diff` 和 `git diff --staged` 分别对比哪两棵树？为什么 Git 要专门设计暂存区？**
---

> [!tip]- 💡 点击查看解析
> 1. **不可变快照与引用机制**：Git 的每次提交都保存完整快照，`git rm` 只是让新提交生成了一棵不再包含该文件的新 `tree`，但旧提交的 `tree` 依然保留着指向那份 100MB `blob` 的哈希指针。只要还能通过历史提交访问到它，Git 就绝不会清理该对象。彻底瘦身必须用 `git filter-repo` 重写所有相关提交并执行 GC。
> 2. **游离态本质**：正常情况下 `.git/HEAD` 存放 `ref: refs/heads/main`（间接指向分支指针）；当你直接检出某个哈希或标签时，`.git/HEAD` 直接写入了 40 位 Commit 哈希，此时没有任何分支名字跟着你往前走。
>    - **零损失挽救**：如果直接切回 `main`，游离期间的新提交会失去分支引用变成“悬空提交”（最终被 GC 清理）。抢救方法非常简单：在当前位置运行 **`git switch -c rescue`** 原地建一条新分支把这些新提交牵住即可。
> 3. **三棵树对比边界**：不带参数的 `git diff` 对比的是**工作区 vs 暂存区**（检查还有哪些本地修改未放进购物车）；`git diff --staged` 对比的是**暂存区 vs `HEAD`**（终审本次提交到底要写入什么）。如果要跨越暂存区看工作区相对上次提交的全部变化，则使用 `git diff HEAD`。
>    - **暂存区工程价值**：像购物车一样把“写代码”和“打包提交”解耦，支持用 `git add -p` 从同一个文件里拆出不同逻辑的修改分批提交，从而保持每次 `commit` 都是职责单一、可独立回滚的**原子提交**。

---

## 六、本课通关打卡

- [ ] 我能徒手画出 `HEAD -> branch -> commit -> tree -> blob` 的引用链，并解释为什么两个同名或不同名但内容一致的文件只占一份 `blob` 存储。
- [ ] 我已按步骤完成三棵树实验，亲眼验证了 `MM` 状态码含义及 `git commit` 只打包暂存区版本的机制。
- [ ] 我已掌握 `git rm --cached` 解除误跟踪、用 `git add -p` 与 `git diff --staged` 把关提交的工程习惯。

---

## 巩固自测与动手改写

> [!note] 本节说明
> 以下 6 道检查题与 1 道内存模型练习用于检验“三棵树状态分离”“三方合并冲突判断”与“可复现交付清单”。注意：练习代码仅用 `std::map` 模拟三状态值复制和单行三方合并，**不访问 `.git`、不计算哈希、不产生真实提交**；请在独立练习仓库或临时目录中动手，勿误改动共用笔记仓库。打分口径：`0`＝不会，`1`＝需答案，`2`＝主结论正确但漏边界，`3`＝能解释并完成变式。

### 动手前的单步预测

假设 `count.cpp` 依次经历了 `HEAD=v1`、`git add` 锁住 `Index=v2`、继续编辑使 `Work=v3`。**预测**：此刻重新构建并通过测试，同学只拿到按暂存区提交的版本，能否说“他拿到的源码已经通过这次测试”？

> [!question]- 展开核对
> 不能。构建读的是工作区 `v3`，普通提交只取暂存区 `v2`。还要确认测试文件本身也在交付内容中，并在干净环境用交付源码和构建定义独立重建、重跑相同测试，同时记录工具链版本与命令。

### 单行三方合并判定树（`merge_line(base, ours, theirs)`）

```mermaid
flowchart TD
    M["输入 base, ours, theirs"] --> C1{"ours == theirs ?"}
    C1 -- "是" --> R1["返回 ours (双方未改或改得一致)"]
    C1 -- "否" --> C2{"ours == base ?"}
    C2 -- "是 (仅对方改)" --> R2["返回 theirs"]
    C2 -- "否" --> C3{"theirs == base ?"}
    C3 -- "是 (仅我方改)" --> R3["返回 ours"]
    C3 -- "否 (双方都改且不同)" --> R4["返回 std::nullopt -> 冲突, 需人工裁决并重测"]
```

### Q01 · 新学

> [!question] 检查 1/6
> 暂存 `v2` 后继续编辑 `v3`，不再次 `git add` 会保存哪份到下次提交？

> [!tip]- 回答后核对
> 通常保存暂存区的 `v2`，工作区仍保留 `v3`。`git add` 记录的是执行那一刻的内容，不会持续追踪后续编辑，因此同一路径可同时存在已暂存与未暂存修改。

- [ ] 能独立回答，并说明适用边界。

### Q02 · 新学

> [!question] 检查 2/6
> 普通 `git diff` 没有内容，能证明工作区没有未交付文件吗？

> [!tip]- 回答后核对
> 不能，未跟踪新文件不会出现在普通 `git diff` 里；还要结合 `git status --short`、`git diff --cached`（等价 `--staged`）和新增文件正文。忽略文件与生成物也需按交付规则判断。

- [ ] 能独立回答，并说明适用边界。

### Q03 · 巩固

> [!question] 检查 3/6
> 下方内存模型输出 `captured=v2`，是否意味着产生了真实 Git 提交？

> [!tip]- 回答后核对
> 没有。`std::map` 值复制仅模拟三状态分离，不访问 `.git`、不计算 Git 对象、不创建提交引用。它解释机制，真实 Git 操作和验证范围另列。

- [ ] 能独立回答，并说明适用边界。

### Q04 · 新学

> [!question] 检查 4/6
> `base=A, ours=A, theirs=C` 与 `base=A, ours=B, theirs=C` 分别如何选择？

> [!tip]- 回答后核对
> 前者仅对方修改，可取 `C`；后者双方都改且内容不同，应报告冲突交由人工决策。真实 Git 处理文件上下文更复杂，即使自动合并无文本冲突也必须重新构建并跑测试。

- [ ] 能独立回答，并说明适用边界。

### Q05 · 复习

> [!question] 检查 5/6
> 测试通过后，为什么交付时还要记录构建命令、工具版本和工作区状态？

> [!tip]- 回答后核对
> 测试结果只对应实际执行的代码及环境。仅给提交号无法表达未提交修改，缓存和工具链差异也会改变结果；下一环境应能从源文件独立构建并复现测试。

- [ ] 能独立回答，并说明适用边界。

### Q06 · 新学

> [!question] 检查 6/6
> `merge` 与 `rebase` 怎样影响提交历史身份？何时不能随意 `rebase`？

> [!tip]- 回答后核对
> `merge` 保留双方历史并可能创建合并提交（快进时只移动指针）；`rebase` 会重放改动生成新的提交身份。**已共享的历史**会影响他人基点，不能未经协商擅自改写。

- [ ] 能独立回答，并说明适用边界。

### EX · 动手改写练习

> [!question] 改写任务
> 只修改下方内存模型（C++17 教学示例，不接触 `.git`）：让 `work` 先为 `v2`、`index` 记录 `v2`、`work` 再改为 `v3`，证明 `captured` 仍是 `v2`；给 `merge_line` 补全**双方相同、仅我方变、仅对方变、双方冲突**四类断言验收；并附上一段在真实仓库中做**只读** `git status --short` / `git diff` / `git diff --cached` 检查时应各自核对哪些状态的说明（不执行提交）。

```cpp
// git_model.cpp (C++17 教学示例：纯内存模拟，不访问 .git)
#include <iostream>
#include <map>
#include <optional>
#include <string>

std::optional<std::string> merge_line(const std::string& base,
                                      const std::string& ours,
                                      const std::string& theirs) {
    if (ours == theirs) return ours;
    if (ours == base) return theirs;
    if (theirs == base) return ours;
    return std::nullopt;  // 双方都改且不同，需人工决策
}

int main() {
    const std::map<std::string, std::string> head{{"count.cpp", "v1"}};
    auto index = head;
    auto work = head;
    work.at("count.cpp") = "v2";
    index = work;                 // 模拟 git add 记录“此刻内容”
    work.at("count.cpp") = "v3";  // 后续编辑不自动进入 index
    const auto captured = index;
    std::cout << "head=" << head.at("count.cpp")
              << " index=" << index.at("count.cpp")
              << " work=" << work.at("count.cpp") << '\n';
    const auto conflict = merge_line("A", "B", "C");
    const auto one_side = merge_line("A", "A", "C");
    std::cout << "captured=" << captured.at("count.cpp")
              << " conflict=" << !conflict.has_value() << '\n';
    return captured.at("count.cpp") == "v2" && !conflict
        && one_side && *one_side == "C" ? 0 : 1;
}
```

> [!hint]- 卡住时先看提示
> 思路：严格按“改工作区 → 复制进暂存区 → 再改工作区”三步推进内存模型，确认提交快照读到的是暂存区版本。四类 `merge_line` 情况逐一用独立条件检查（空 `optional` 先判空再取值）。

> [!tip]- 参考方法与验收
> 保留值复制，核对 `head=v1` / `index=v2` / `work=v3` 且 `captured=v2`。补全 `(A, B, B) -> B`、`(A, B, A) -> B`、`(A, A, C) -> C`、`(A, B, C) -> nullopt` 四组测试。只读检查说明需覆盖：未跟踪文件（`??`）、已暂存改动（`git diff --cached`）与未暂存改动（`git diff`），不把内存模型结果冒充真实 Git 验证。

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

- **上一课**：[[ENG-08_GoogleTest单元测试与CTest回归锁死]]
- **下一课**：[[ENG-10_分支指针流转merge与rebase黄金法则]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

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

# ENG-09：Git 三棵树快照模型与对象原理

> [!abstract] 本课定位
> - **核心目标**：建立“三棵树 + 内容寻址不可变快照”心智模型，彻底看懂 `git add` `git commit` `git status -s` `git diff` 与 `.git/objects` 底层原理，靠模型推导命令而非死记硬背。
> - **先修**：[[ENG-08_GoogleTest单元测试与CTest回归锁死]]
> - **延伸阅读**：分支流转与变基见 [[ENG-10_分支指针流转merge与rebase黄金法则]]；冲突与后悔药见 [[ENG-11_合并冲突拆解与后悔药全集]]。
> - **上一课**：[[ENG-08_GoogleTest单元测试与CTest回归锁死]] ｜ **下一课**：[[ENG-10_分支指针流转merge与rebase黄金法则]]

---

## 一、Git 不是“补丁本”，而是“快照数据库”

传统集中式工具把提交看作按行增删的补丁；**Git 本质上是一个给整个项目拍全量快照的内容寻址数据库**。看清这三棵树，日常所有困惑瞬间迎刃而解：

- **工作区（Working Directory）**：磁盘上肉眼可见的文件（超市货架）。
- **暂存区（Index Staging Area，`.git/index`）**：准备拍进下次快照的预览清单（**购物车**）。**`git commit` 只打包购物车，不看货架！**
- **仓库历史（`HEAD` 指向的 Commit）**：写入 `.git/objects/` 的不可变快照相册，只增不改。

```mermaid
flowchart TD
    WD["1. 工作区 (Working Directory)"] -->|"git add 文件"| IDX["2. 暂存区 (Index 购物车)"]
    IDX -->|"git commit"| REPO["3. 仓库历史 (HEAD 不可变快照)"]
    REPO -->|"git restore --staged 文件"| IDX
    IDX -->|"git restore 文件 (覆盖本地改动)"| WD
    WD -.->|"git diff (未暂存改动)"| IDX
    IDX -.->|"git diff --staged (待提交终审)"| REPO
```

**为什么多设计一个暂存区？** 支持**原子提交**：修 Bug 和重构混在同一个文件里时，用 `git add -p` 按代码块分两次暂存和提交，保持每次提交职责单一、可独立回滚。

---

## 二、读懂 `git status -s` 双列状态密码与三个 `diff`

`git status -s`（短格式）每行前面有两个字符槽位（左列 `X`，右列 `Y`）：

- **左列 `X`**：对比 **暂存区 vs `HEAD`**（购物车里准备提交的新改动）。
- **右列 `Y`**：对比 **工作区 vs 暂存区**（磁盘上还没放进购物车的新改动）。

| 状态码 | 含义 | 此时直接 `git commit` 会发生什么 | 下一步动作 |
| :---: | :--- | :--- | :--- |
| `??` | 未跟踪新文件 | 不会提交，留在工作区 | `git add` 或写进 `.gitignore` |
| ` M`（右 M） | 工作区改了，未 `add` | 什么都不提交 | `git diff` 看未暂存改动 |
| `M `（左 M） | 已 `add`，与工作区一致 | 正常提交该修改 | `git diff --staged` 终审后提交 |
| **`MM`（双 M）** | **`add` 过 `v2` 后磁盘又改了 `v3`** | **只提交暂存区的旧版 `v2`！** | 再次 `git add` 用新版覆盖购物车 |
| `A `（左 A） | 新文件已进暂存区 | 正常写入新提交 | 核对是否误加了临时文件 |

**三条 `diff` 精准分工**：

- `git diff`：工作区 vs 暂存区（**注意：不包含未跟踪新文件 `??`**）。
- `git diff --staged`（等价 `--cached`）：暂存区 vs `HEAD`（终审本次到底会提交什么）。
- `git diff HEAD`：工作区 vs `HEAD`（跳过暂存区看总变动）。

---

## 三、`.git/objects` 四大对象与内容寻址引用链

```mermaid
flowchart TD
    HEAD[".git/HEAD (ref: refs/heads/main)"] --> MAIN["main 分支指针 (40位哈希)"]
    MAIN --> COMMIT["Commit (根 tree + parent + author + msg)"]
    COMMIT -->|"tree"| ROOT["Tree (目录清单: 权限 + 文件名 + 哈希)"]
    ROOT -->|"100644 main.cpp"| B1["Blob (纯文件内容, 不含文件名)"]
    ROOT -->|"100644 copy_main.cpp"| B1
    ROOT -->|"040000 src/"| SUB["子 Tree (src 目录清单)"]
```

四大核心对象：

- **`blob`**：存**纯文件内容**，不含文件名和权限。只要两个文件内容完全相同（哪怕文件名和目录不同），计算的 SHA-1 哈希完全相同，物理上**只存一份**。`git add` 时 `blob` 就立刻生成落盘。
- **`tree`**：存目录结构映射（权限 `100644` 普通 `100755` 可执行 `040000` 子目录、文件名与对应对象哈希）。
- **`commit`**：存根 `tree` 哈希、父 `commit` 哈希、作者时间与提交说明。未改文件直接复用旧 `blob` 哈希指针，切换分支和查看历史瞬间完成。
- **`tag`**：**附注标签对象**（`git tag -a v1.0 -m "release"`），记录打标人、时间、说明并支持签名；区别于只存一行哈希指针的**轻量标签**（`git tag v1.0`）。发版推荐附注标签，`git push` 默认不推标签，需 `git push origin v1.0`。

**Merkle DAG 防篡改**：历史任一文件改 1 比特，对应 `blob` → `tree` → `commit` 及所有子孙提交哈希全变，不可能静默篡改。

### 游离 `HEAD`（Detached HEAD）与抢救

- 正常 `.git/HEAD` 存放符号引用 `ref: refs/heads/main`。
- 执行 `git switch --detach HEAD~1` 或直接检出某哈希/标签时，`.git/HEAD` 会直接变成 40 位 Commit 哈希，脚下没有分支牵着。
- 若在游离态写了新提交，切回 `main` 前执行 **`git switch -c rescue_branch`** 原地建分支接住即可零损失挽救。

> [!note]- 可选补充：常用检查与历史考古命令
> - `git cat-file -p HEAD`：格式化查看当前提交对象内部文本；`git cat-file -p "HEAD^{tree}"` 查看根目录 `tree` 清单。
> - `git show HEAD:state.txt`：不改工作区直接查看某提交里的文件内容。
> - `git log -S "func_name"`：找出历史上哪次提交新增或删除了某段字符串。
> - `git blame -L 20,40 -w file.cpp`：逐行追溯修改者（`-w` 忽略纯空白变化）。
> - `git config --local --list --show-origin`：排查配置来源与优先级（`system` < `global` < `local`）。
> - `git check-ignore -v <路径>`：查看某文件命中了哪条 `.gitignore` 规则。

---

## 四、高频踩坑（错对同框）

```bash
# 错 1：文件已经 commit 进仓库后，才补写 .gitignore（完全无效！）
echo "app.exe" >> .gitignore && git commit -m "ignore binary"

# 对：先用 --cached 从暂存区踢出（保留磁盘文件），再写入 .gitignore 提交
git rm --cached app.exe
echo "app.exe" >> .gitignore
git commit -m "stop tracking app.exe"

# 错 2：无脑 git add . 把临时文件/密钥塞进提交
git add . && git commit -m "update"

# 对：交互式按块暂存 + 提交前终审
git add -p
git diff --staged
git commit -m "fix(engine): handle empty input"
```

- **`git add -A` vs `git add .` vs `git add -u`**：`-A` 管全仓库（含新增 修改 删除）；`.` 管当前目录及子目录（Git 2.x 起）；`-u` **只管已追踪文件**的修改和删除，**不加新文件**。
- **删了 100MB 大文件仓库体积为何不变？** `git rm` 只是让新提交的 `tree` 不再指向该 `blob`，旧 `commit` 的 `tree` 仍紧紧引用它。彻底瘦身需用 `git filter-repo` 重写历史再 `git gc`；若泄露的是密钥，**第一时间先吊销轮换密钥**！

---

## 五、记忆锚点速记卡

- **三棵树**：工作区（改） → `git add` → 暂存区（挑） → `git commit` → 仓库历史（存）。`MM` 态直接提交只进暂存旧版。
- **四对象**：`blob` 存内容（去重）、`tree` 存名字和权限、`commit` 串快照链、`tag` 标里程碑。
- **三铁律**：`.gitignore` 只管未追踪文件；`git diff` 看不到 `??` 新文件；游离 `HEAD` 抢救用 `git switch -c`。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] Git 的三棵树是什么？`MM` 状态下直接 `git commit` 会提交哪个版本？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 工作区（磁盘文件）、暂存区（`.git/index` 购物车）和版本库（`HEAD` 指向的快照）。`MM` 表示 `git add` 过一次 `v2` 后工作区又改了 `v3`；因 `git commit` 只读取暂存区，直接提交进去的是 `v2`，`v3` 仍留在工作区。

### 2. [机制追问] Git 对象库有哪四种对象？为何说 Git 存的是快照而不是差异补丁？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `blob`（纯文件内容，不含文件名）、`tree`（目录清单与权限）、`commit`（根树、父提交与元数据）和 `tag`（附注标签）。每次提交都记录完整目录树快照，未改动文件直接复用旧 `blob` 哈希指针去重，因此切分支和查历史极快。

### 3. [基础必答] 提交了 100MB 大文件后下个提交用 `git rm` 删掉，为什么 `.git/` 体积不变？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `git rm` 只在新提交的新 `tree` 里移除引用，历史旧提交的 `tree` 仍指着那份 100MB 的 `blob`，GC 不会回收仍有引用的对象。彻底缩小体积必须用 `git filter-repo` 等工具重写历史并执行 GC。

### 4. [易混辨析] `git diff` `git diff --staged` `git diff HEAD` 分别对比哪两棵树？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `git diff` 对比工作区 vs 暂存区（不含未跟踪文件 `??`）；`git diff --staged`（`--cached`）对比暂存区 vs `HEAD`；`git diff HEAD` 对比工作区 vs `HEAD`。

### 5. [基础必答] 为什么 `.gitignore` 写了规则仍出现在 `git status`？如何停止追踪但保留本地文件？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `.gitignore` 只对未追踪（`??`）文件生效，对已入库追踪的文件无效。须先执行 `git rm --cached 文件名`（仅从暂存区移除，保留磁盘副本）再提交，此后忽略规则才会生效。

### 6. [易混辨析] 什么是 `detached HEAD`？轻量标签与附注标签、以及 `git add -A` `.` `-u` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `detached HEAD` 指 `.git/HEAD` 直接存放 40 位 Commit 哈希而非分支引用，抢救新提交用 `git switch -c <名>`。轻量标签只是哈希指针，附注标签（`-a`）是含作者说明的独立 `tag` 对象。`git add -A` 暂存全仓，`.` 暂存当前目录及子目录，`-u` 只暂存已追踪文件的修改删除（不含新文件）。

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

- **上一课**：[[ENG-08_GoogleTest单元测试与CTest回归锁死]]
- **下一课**：[[ENG-10_分支指针流转merge与rebase黄金法则]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

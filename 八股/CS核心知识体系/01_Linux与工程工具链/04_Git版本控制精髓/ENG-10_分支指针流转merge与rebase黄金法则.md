---
id: ENG-10
title: 分支指针流转：merge与rebase黄金法则
aliases:
  - ENG-10
  - merge与rebase黄金法则
  - Git分支流转
module: 01_Linux与工程工具链 / 04_Git版本控制精髓
source_books:
  - "Pro Git 2e Ch.3 Git Branching"
  - "Learn Git Branching (Visual Interactive)"
  - "Atlassian Git Tutorials: Merging vs. Rebasing"
prerequisites:
  - "[[ENG-09_Git三棵树快照模型与对象原理|ENG-09]]"
status: todo
estimated_minutes: 35
tags:
  - engineering
  - git
  - branch
  - merge
  - rebase
---

# ENG-10：分支指针流转：merge与rebase黄金法则

> [!abstract] 🧭 本课定位
> 学完本课，你能彻底分清 Fast-Forward、3-Way Merge 与 Rebase 的底层拓扑差异，告别脏乱的 `Merge branch` 蛛网历史和危险的强推覆盖事故。
> - **前置依赖**：[[ENG-09_Git三棵树快照模型与对象原理|ENG-09 Git 三棵树快照模型与对象原理]]
> - **上一课**：[[ENG-09_Git三棵树快照模型与对象原理|ENG-09]] ｜ **下一课**：[[ENG-11_合并冲突拆解与后悔药全集|ENG-11 合并冲突拆解与后悔药全集]]
> - **跨学科联动**：[[ENG-09_Git三棵树快照模型与对象原理|ENG-09 Commit DAG 模型]] · [[ENG-11_合并冲突拆解与后悔药全集|ENG-11 冲突解决与 reflog 救命]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

很多人刚学 Git 时以为“建一个新分支”就是把整个代码目录复制一份，其实**分支在 Git 里只是 `.git/refs/heads/` 下的一个 40 字节纯文本文件（指向某个 Commit 的便利贴）**。

团队并行开发时，你切出 `feat` 分支写了两个提交，同时同事往 `main` 主干合入了一个紧急修复，两条历史就此“分叉”。要把两条线重新合到一起，Git 只提供两种思路截然不同的机制：
- **`git merge`（打结系在一起）**：保留双方真实的历史分叉，以共同祖先为基准对比双方差异，生成一个新的**双父节点合并提交 `M`** 把两条线系在一起，**旧提交哈希一个都不变**。
- **`git rebase`（拆掉重接成直线）**：把你本地分支上的几个提交“拔起来”，按顺序重新贴到 `main` 最新提交的顶端，抹平分叉形成一条干干净净的直线，但**会生成全新的提交哈希**。

> [!summary] ⚡ 核心结论
> 1. **建分支零成本**：`git switch -c feat` 只是新建一个指向当前 Commit 的 40 字节指针文件，耗时不到 1 毫秒。
> 2. **Rebase 黄金法则**：**只对本地私有、尚未推给别人协作的分支做 `rebase`**；已经推送到公共主干或多人共享分支的历史**绝不能 `rebase`**。
> 3. **拉代码防蛛网**：设置 `git config --global pull.rebase true`，避免每次 `git pull` 都产生无意义的 `Merge branch 'main'` 蛛网提交。

---

## 二、核心原理分步讲透

### 2.1 分叉合流的拓扑对比：3-Way Merge vs Fast-Forward vs Rebase

下面这张拓扑图展示了分叉后的两种典型合流结果：

```mermaid
flowchart TD
    subgraph Before["1. 分叉初始状态"]
        C1["C1 (共同祖先)"] --> C2["C2 (main)"]
        C1 --> C3["C3"] --> C4["C4 (feat)"]
    end

    subgraph Merge["2. 策略 A: git merge feat (三方合并)"]
        M1["C1"] --> M2["C2"] --> MM["M (双父合并提交, main)"]
        M1 --> M3["C3"] --> M4["C4 (feat)"] --> MM
    end

    subgraph Rebase["3. 策略 B: git rebase main (线性变基)"]
        R1["C1"] --> R2["C2 (main)"] --> R3["C3' (新哈希)"] --> R4["C4' (新哈希, feat)"]
    end

    Before ~~~ Merge ~~~ Rebase
```

为什么 `git merge` 又叫**三方合并（3-Way Merge）**？因为它并不是只对比 `main`（`C2`）和 `feat`（`C4`），而是自动找到两者的最近共同祖先 **`C1`**，同时对比 `C1 -> C2` 和 `C1 -> C4` 各自改了什么，再将两边互不冲突的改动合成新节点 `M`（拥有两个 `parent` 指针）。

而当 `main` 自切出 `feat` 之后**没有任何新提交**时，两条线并没有分叉，此时执行 `git merge feat` 会触发 **Fast-Forward（快进合并）**：

```mermaid
flowchart TD
    F1["C1"] --> F2["C3"] --> F3["C4 (main 与 feat 指针同时指向此处)"]
```

- Fast-Forward 不需要创建新的 `M` 提交，Git 只是直接把 `main` 便利贴往前挪到 `C4`。如果团队希望明确记录“这个功能是什么时候合进来的”，可以加 `--no-ff` 强制生成双父提交 `M`。

### 2.2 `git rebase main` 内部到底做了哪 5 步？为什么公共分支禁止 Rebase？

当你在 `feat` 分支上敲下 `git rebase main` 时，Git 在底层其实依次执行了以下 5 个动作：

1. **找出独有提交**：算出在 `feat` 上但不在 `main` 上的提交序列（即 `C3`、`C4`）。
2. **进入临时游离态**：把 `HEAD` 临时移到目标基底 `main` 的最新提交 `C2` 上。
3. **逐个重放打补丁**：把 `C3` 的改动重新应用到 `C2` 上。因为父提交从 `C1` 变成了 `C2` 且提交时间变了，Git 必然计算出一个**全新的 Commit 哈希 `C3'`**。
4. **继续重放下一个**：把 `C4` 的改动应用到 `C3'` 上，生成**全新的 `C4'`**。
5. **挪动分支便利贴**：把 `feat` 指针从旧 `C4` 拔起来贴到 `C4'` 上（旧 `C3`/`C4` 变成悬空对象，暂时留在 `reflog` 里兜底）。

**这也就解释了为什么“公共分支绝对不能 `rebase`”**：假如 `main` 或共享分支 `team-dev` 已经被同事拉到本地并基于旧的 `C4` 继续开发了 `C5`；此时如果你把共享分支 `rebase` 成 `C4'` 并强推，同事下次拉代码时，他的仓库里会同时出现“内容相同但哈希完全不同”的 `C4` 与 `C4'`，进而引发灾难性的重复冲突与历史分叉。

### 2.3 常用合流与远程同步策略对比

| 操作命令 | 底层行为 | Commit 哈希变化 | 最佳适用场景 |
| :--- | :--- | :---: | :--- |
| **`git merge --ff-only`** | 仅允许纯指针快进；若历史已分叉则直接拒绝报错 | 不变 | 要求严格线性历史时把更新合入本地主干 |
| **`git merge --no-ff`** | 哪怕能快进，也强制生成双父节点合并提交 `M` | 新增 1 个 `M` | 保留完整 Feature 边界（出事故可一键 `revert -m 1` 整组回滚） |
| **`git rebase main`** | 在 `main` 顶端逐个重放当前分支独有提交 | **全部生成新哈希** | **个人私有特性分支**同步主干最新进展，保持历史一条直线 |
| **`git pull --rebase`** | 等价于 `git fetch` + `git rebase origin/main` | 本地未推提交变新 | 日常拉取远程更新，消灭毫无意义的 `Merge branch` 提交 |
| **`git fetch origin`** | **100% 只读下载**远端新对象与更新 `origin/*` 指针 | 无本地分支变动 | 合流前先用 `git log ..origin/main` 安全预览同事提交了什么 |

> [!note]- 🔎 进阶拓展：`rebase -i` 整理碎提交、`--onto` 精准嫁接与 `~` vs `^` 定位
> - **交互式压碎提交 `git rebase -i HEAD~4`**：编辑器按**从旧到新**列出最近 4 个提交。常用动词有：`pick`（保留）、`reword`（只改提交说明）、`edit`（暂停修改代码）、`squash`（合并进前一个提交并保留两段说明）、`fixup`（合并进前一个提交并**直接丢弃碎信息**）、`drop`（删除该提交）。
> - **跨分支精准剪枝 `git rebase --onto main featA featB`**：当 `featB` 误从 `featA` 切出时，这条命令会只摘出 `featA..featB` 之间的提交，干净地嫁接到 `main` 上。
> - **`HEAD~N` 与 `HEAD^N` 在双父节点 `M` 上的区别**：`M~1` 与 `M^1` 都退回第 1 父节点（合并前的主干 `main`）；只有 **`M^2`** 才能横向跳进第 2 父节点（被合入的 `feat` 分支顶端），`~` 符号无法切换到第二父链。

---

## 本章用到的命令参数与接口速查

### 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` / `echo >` / `>>` / `rm -rf` | `coreutils` / Bash | 建沙盒、串联、切目录、覆盖写（`>`）/追加写（`>>`）、清理临时目录 | 练习结束后记得先 `git worktree remove` 再删沙盒 |
| `git init -b main` / `git config --local` | Git 初始化与配置 | 建 `main` 默认分支并仅在本地仓库设作者信息 | 避免改写全局 `~/.gitconfig` |
| `git config --global pull.rebase true` | Git 全局配置 | 让日常 `git pull` 等价 `git fetch` + `git rebase`，消灭无意义的 `Merge branch` 蛛网 | 仅对尚未推送的本地提交做变基 |
| `git switch -c feat` / `git switch main` / `git restore` | Git 2.23+ 分支与还原 | `switch -c` 创建并切到新分支；`switch` 专职切分支；`restore` 专职还原文件 | 替代职责混杂、易撞名的老式 `git checkout` |
| `git add` / `git commit -m "..."` | Git 暂存与提交 | 把改动放进暂存区并生成提交节点 | 提交说明清晰区分 `C1`/`C2`/`C3`/`C4` |
| `git log --oneline --graph --all --decorate` | Git 图形拓扑日志 | `--oneline` 一行摘要；`--graph` 画 ASCII 分叉线；`--all` 显示所有分支；`--decorate` 标注分支与 `HEAD` 指针 | `git log --oneline main..feat` 只看在 `feat` 上但未合入 `main` 的提交 |
| `git merge --ff-only feat` | Git 合并安全锁 | 仅当目标分支是当前分支直系后代时才允许纯指针快进；已分叉则报错中止 | 用来确保线性合流，防止隐式产生合并节点 |
| `git merge feat --no-ff -m "..."` | Git 三方合并 | 即使能快进也强制生成双父节点合并提交 `M` | 保留完整 Feature 边界，便于日后 `git revert -m 1` 整组回滚 |
| `git cat-file -p HEAD \| grep "^parent"` | Git 底层 / `grep` | 打印最新提交元数据并筛选 `parent` 行，验证合并提交确实有 **2 个父节点** | 第 1 父节点为合并前主干 `main`，第 2 父节点为被合入的 `feat` |
| `git reset --hard HEAD~1` | Git 指针回退 | 将分支、暂存区与工作区一并回退到上一代提交（本课用于复原分叉状态） | 高危，**严禁用于已推送公共分支** |
| `git rev-parse --short feat` | Git 哈希解析 | 将分支名解析为 7 位短哈希，用来验证 `rebase` 后哈希必变 | 不加 `--short` 输出完整 40 位哈希 |
| `git rebase main` / `git rebase -i HEAD~4` / `--onto` | Git 变基 | 把当前分支独有提交拔起并逐个重放到 `main` 顶端（**生成新哈希**）；`-i` 交互整理（`pick`/`reword`/`edit`/`squash`/`fixup`/`drop`）；`--onto` 精准嫁接 | **黄金铁律：已推送的公共/共享分支绝对禁止 `rebase`** |
| `git fetch origin` / `git pull --rebase` | Git 远端同步 | `fetch` 100% 只读下载远端新对象与更新 `origin/*`；`pull --rebase` 拉取后变基本地未推提交 | 合流前先 `fetch` 再预览 `git log ..origin/main` |
| `git push --force-with-lease` vs `--force` | Git 推送 | `--force-with-lease` 校验远端指针未被人改动（CAS 乐观锁）才允许强推；`--force` 盲目覆盖 | `rebase` 私有 PR 分支后**只允许 `--force-with-lease`** |
| `git worktree add ../hotfix_wt -b hotfix/urgent HEAD~1` | Git 旁路工作树 | 在相邻目录另挂一个共享 `.git/objects` 的独立工作目录，不破坏当前 `build/` 编译缓存 | `git worktree list` 查看；修完后 `git worktree remove ../hotfix_wt` 干净卸载 |
| `HEAD~N` vs `HEAD^N` | Git 修订引用语法 | `~N` 沿第 1 父链回退 N 代；`^2` 横向切进双父合并提交的**第 2 父分支** | `~` 无法跳转到第 2 父链 |

> 更多同族接口与参数详解见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

本节不用大段黑盒脚本，我们通过 **10 个独立小步骤**，一步一条命令亲眼验证三方合并的双父节点、`rebase` 后的哈希重写以及旁路工作树 `worktree`。

### 实验 1：构造分叉历史并体验 3-Way Merge

#### 步骤 1：初始化隔离沙盒仓库并提交公共祖先 `C1`

**这一步干什么**：创建独立测试目录 `eng10_merge`，初始化 `main` 分支，写入首个提交 `C1`。

```bash
mkdir -p ~/cs-lab/eng10_merge && cd ~/cs-lab/eng10_merge
```

初始化仓库并设置局部作者信息：

```bash
git init -b main && git config --local user.name "Dev" && git config --local user.email "dev@example.com"
```

- **参数解释**：`-b main` 指定默认分支名；`--local` 仅对当前实验仓库生效。

创建基础文件并提交 `C1`：

```bash
echo "base" > base.txt && git add base.txt && git commit -m "C1: base"
```

#### 步骤 2：切出 `feat` 分支并推进两个提交（`C3`、`C4`）

**这一步干什么**：基于 `C1` 创建特性分支 `feat`，模拟开发新功能。

```bash
git switch -c feat
```

- **参数解释**：`git switch -c feat` 表示创建并立刻切换到新分支 `feat`（替代易混淆的旧命令 `git checkout -b`）。

在 `feat` 分支连续做两次独立提交：

```bash
echo "f1" > feat.txt && git add feat.txt && git commit -m "C3: feat part1"
```

```bash
echo "f2" >> feat.txt && git add feat.txt && git commit -m "C4: feat part2"
```

#### 步骤 3：切回 `main` 提交热修 `C2`，用图形日志观察分叉

**这一步干什么**：回到 `main` 分支写入一个紧急修复提交 `C2`，让两条分支真正发生分叉。

```bash
git switch main && echo "m2" > main.txt && git add main.txt && git commit -m "C2: main hotfix"
```

用图形化日志查看此时两分支的拓扑结构：

```bash
git log --oneline --graph --all --decorate
```

- **参数逐个解释**：
  - `--oneline`：每个提交压缩为“短哈希 + 标题”一行。
  - `--graph`：在左侧画出 ASCII 分叉与连线。
  - `--all`：同时显示仓库里所有分支（不只看当前 `HEAD` 所在分支）。
  - `--decorate`：在提交旁标出 `HEAD`、`main`、`feat` 等分支便利贴位置。
- **预期输出**：
```text
* 3f4e5d6 (HEAD -> main) C2: main hotfix
| * 7c9d0e1 (feat) C4: feat part2
| * 5a6b7c8 C3: feat part1
|/  
* 1a2b3c4 C1: base
```
- **关键观察**：右侧 `feat` 线与左侧 `main` 线在 `C1` 处分道扬镳。顺带一提，运行 `git log --oneline main..feat` 可以精准列出“在 `feat` 上但尚未合进 `main` 的提交”（即 `C4` 和 `C3`）。

#### 步骤 4：先用 `--ff-only` 测试快进安全锁

**这一步干什么**：故意尝试只允许快进的合并方式，观察 Git 如何阻止隐式分叉合并。

```bash
git merge --ff-only feat
```

- **参数解释**：`--ff-only` 强制要求“只有目标分支是当前分支的直系后代时才允许合并”。
- **预期报错输出**：
```text
fatal: Not possible to fast-forward, aborting.
```
- **解读**：因为 `main` 往前走了 `C2`，历史已经分叉，Git 立刻安全中止，不会静默生成合并节点。

#### 步骤 5：执行三方合并 `--no-ff` 并验证双父节点 `M`

**这一步干什么**：正式执行三方合并生成合并节点 `M`，再用图形日志与底层 `cat-file` 验证它确实有两个父节点。

```bash
git merge feat --no-ff -m "M: merge feat into main"
```

- **参数解释**：`--no-ff` 显式生成合并节点；`-m` 指定合并提交的说明信息。

查看合并后的拓扑图：

```bash
git log --oneline --graph --all --decorate
```

- **预期输出**：
```text
*   e8a1b2c (HEAD -> main) M: merge feat into main
|\  
| * 7c9d0e1 (feat) C4: feat part2
| * 5a6b7c8 C3: feat part1
* | 3f4e5d6 C2: main hotfix
|/  
* 1a2b3c4 C1: base
```

再用底层命令检查 `M` 内部到底记录了几个 `parent`：

```bash
git cat-file -p HEAD | grep "^parent"
```

- **参数解释**：`git cat-file -p HEAD` 打印最新合并提交的文本内容；`grep "^parent"` 只筛选以 `parent` 开头的行。
- **预期输出**：
```text
parent 3f4e5d6...
parent 7c9d0e1...
```
- **关键解读**：第 1 个 `parent` 是合并前的 `main`（`C2`），第 2 个 `parent` 是被合入的 `feat`（`C4`），完美印证了双父节点结构，且 `C3`、`C4` 的短哈希丝毫未变！

---

### 实验 2：用 `git rebase` 拉直分叉历史并亲眼验证哈希改写

#### 步骤 6：回退实验 1 的合并节点 `M`，记录变基前 `feat` 的哈希

**这一步干什么**：复用刚才的分叉仓库，先用 `git reset --hard HEAD~1` 把 `main` 退回合并前的 `C2`，恢复到分叉状态并记下 `feat` 当前哈希。

```bash
git reset --hard HEAD~1 && git rev-parse --short feat
```

- **参数解释**：
  - `git reset --hard HEAD~1`：将当前 `main` 分支指针退回第 1 父节点 `C2`（撤销刚刚的 `M` 提交）。
  - `git rev-parse --short feat`：把分支名 `feat` 解析成 7 位短哈希方便前后肉眼对比。
- **预期输出**：例如 `7c9d0e1`（记住这个旧哈希！）。

#### 步骤 7：切到 `feat` 执行 `git rebase main` 并对比新哈希

**这一步干什么**：把 `feat` 上的 `C3`、`C4` 拔起来，重新贴到 `main`（`C2`）后面。

```bash
git switch feat && git rebase main
```

再次查询变基后 `feat` 指向的短哈希：

```bash
git rev-parse --short feat
```

- **预期输出**：变成了一个**截然不同的新哈希**（例如 `9f8e7d6`）。尽管 `feat.txt` 里的代码内容跟刚才一模一样，但因为父节点从 `C1` 换成了 `C2`，Git 生成了全新的提交 `C3'` 与 `C4'`！

#### 步骤 8：切回 `main` 用 `--ff-only` 完成一条直线合流

**这一步干什么**：此时 `main`（`C2`）已经是 `feat`（`C4'`）的直系祖先，执行 `--ff-only` 直接把 `main` 指针往前挪即可。

```bash
git switch main && git merge --ff-only feat
```

打印最终拓扑图检查结果：

```bash
git log --oneline --graph --all --decorate
```

- **预期输出**：
```text
* 9f8e7d6 (HEAD -> main, feat) C4: feat part2
* 8e7d6c5 C3: feat part1
* 3f4e5d6 C2: main hotfix
* 1a2b3c4 C1: base
```
- **关键观察**：左边的分叉树彻底消失了！整个仓库变成一条干干净净的单行直线。

---

### 实验 3：大型 C++ 项目救星——`git worktree` 旁路工作树

当你的大型 C++ 项目编一次 `build/` 需要 15 分钟时，突然来了个紧急线上 Bug 要切回旧版本排查，如果直接 `git switch` 切换分支，大量头文件时间戳变动会触发全量重编。`git worktree` 可以让你**在不碰当前工作区和 `build/` 缓存的情况下，在旁边目录同时挂出第二个分支**！

#### 步骤 9：在相邻目录新建一个临时工作树

**这一步干什么**：基于 `HEAD~1` 创建一个名为 `hotfix/urgent` 的新分支，并直接检出到上层目录的 `hotfix_wt` 文件夹中。

```bash
git worktree add ../hotfix_wt -b hotfix/urgent HEAD~1
```

- **参数逐个解释**：
  - `worktree add ../hotfix_wt`：在旁路路径 `../hotfix_wt` 展开一份独立的工作目录（共享同一份 `.git/objects`，不重复克隆仓库）。
  - `-b hotfix/urgent HEAD~1`：顺手基于 `HEAD~1` 新建热修分支并检出到该旁路目录。

#### 步骤 10：查看当前挂载的所有工作树，修完后干净拆除

```bash
git worktree list
```

- **预期输出**：
```text
/home/user/cs-lab/eng10_merge  9f8e7d6 [main]
/home/user/cs-lab/hotfix_wt    8e7d6c5 [hotfix/urgent]
```

问题排查并提交完毕后，安全卸载旁路目录（保留你原来的 `eng10_merge` 与构建缓存毫发无损）：

```bash
git worktree remove ../hotfix_wt
```

- **清理实验环境**：练习结束后可执行 `cd ~ && rm -rf ~/cs-lab/eng10_merge` 清理沙盒。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：变基自己的 PR 分支后，直接用 `--force` 强推覆盖同事提交

- ❌ **错误写法**：
```bash
git push --force origin feat/my-pr
```
- ✅ **正确写法**：
```bash
git push --force-with-lease origin feat/my-pr
```
- **深层原因**：当你对本地私有分支做过 `rebase` 后，由于生成了新哈希，正常 `git push` 会被远端拒绝。此时若用 `--force`，一旦正好有同事或 CI 往这个分支刚推了一个新 Commit，你的强推会把它悄无声息地直接抹掉！`--force-with-lease` 就像并发编程里的 CAS 乐观锁，会先核对远端分支指针是否等于你本地上次 `fetch` 看到的 `origin/feat/my-pr` 哈希，若不等则立刻拒绝推送。

### 4.2 踩坑 2：还在用老旧的 `git checkout` 同时干“切分支”和“丢弃文件修改”两件事

- ❌ **错误写法**：
```bash
git checkout fix # 如果目录里恰好有个叫 fix 的文件，语义极度危险！
```
- ✅ **正确写法**：
```bash
git switch fix   # 专职切分支（Git 2.23+）
git restore fix  # 专职还原工作区文件内容（Git 2.23+）
```
- **深层原因**：老版 `git checkout` 身兼数职，一旦遇到分支名和文件名冲突，极易手滑把辛辛苦苦写了半天的文件还原覆盖掉；现代 Git 将其拆为正交的 `switch` 与 `restore` 双指令，彻底消除误操作风险。

### 4.3 踩坑 3：直接敲 `git pull` 把主干变成密密麻麻的 `Merge branch 'main'` 蛛网

- ❌ **错误做法**：每次提交前直接 `git pull`，把本地还没推送的 1 个小提交和远端提交自动做三方合并，制造出大量毫无信息量的 `Merge branch 'main' of ...`。
- ✅ **正确做法**：执行一次全局配置，把默认的 `pull` 策略改为变基拉取：
```bash
git config --global pull.rebase true
```
- **深层原因**：`pull.rebase true` 让 `git pull` 等价于先 `git fetch` 再把你**尚未推送到远端的本地提交**平滑贴到远端最新提交后面，完美保持线性历史（同时记得配合 `merge` 规则：只变基本地未推送提交，已推送的绝不变基）。

---

## 五、自测与面试追问

**1. 为什么对 `feat` 分支执行 `git rebase main` 时，如果 `feat` 有 5 个提交都改了同一行，会连续弹 5 次冲突？怎么把 5 次合并成 1 次？**
**2. `git push --force` 和 `git push --force-with-lease` 的核心区别是什么？**
**3. 面试追问：`git merge` 和 `git rebase` 的本质区别是什么？实际工程团队通常怎么配合使用？**
---

> [!tip]- 💡 点击查看解析
> 1. **重放机制**：`rebase` 的底层逻辑是把 `feat` 上的 5 个提交按从旧到新顺序**逐个**在 `main` 顶端打补丁重放。只要每个提交都改了那一行，重放每一步都会和 `main` 撞上，因此必须连解 5 次冲突。
>    - **两种化解方案**：① 先运行 `git rebase -i HEAD~5`，用 `fixup` 或 `squash` 把这 5 个碎提交压成 1 个逻辑完整的提交，再去 `rebase main`，就最多只需解 1 次冲突；② 直接改用 `git merge main`，因为三方合并只对比共同祖先、当前分支末端与目标分支末端这 3 张快照，最多只裁决 1 次。
> 2. `--force` 是无条件强行覆盖，直接把远端分支指针硬指成你本地的 Commit，不管远端是不是刚被人追加了新代码。
>    - `--force-with-lease` 相当于分布式协作的 **CAS（Compare-And-Swap）乐观锁**：推送前会校验远端分支当前的最新哈希是否与你本地 `origin/<branch>` 上次拉取到的记录一致。如果期间有人往远端推了新提交导致哈希对不上，Git 会立刻拒绝强推，提醒你先 `git fetch` 合并对端修改。
> 3. **本质区别**：`git merge` 通过新建双父合并提交来忠实记录历史分叉，**绝对不改变已有提交的哈希**；`git rebase` 通过修改父指针并逐个重放来重构一条干净的线性历史，**会生成全新的提交哈希**。
>    - **团队黄金工作流**：**“个人私有分支同步主干与整理碎片时用 `rebase` 保持线性 + 功能开发完合入公共主干 `main` 时用 `PR Squash` 或 `Merge --no-ff`”**。既保证主干提交记录整洁可追溯，又严格遵守“绝不重写公共分支历史”的底线。

---

## 六、本课通关打卡

- [ ] 我能看懂 `git log --oneline --graph --all --decorate`，准确区分 Fast-Forward、3-Way Merge 与 Rebase 后的拓扑图及哈希变化。
- [ ] 我已分步做完实验 1~3，亲眼验证了合并提交 `M` 拥有两个 `parent`、`rebase` 后哈希必变，以及 `git worktree` 的旁路挂接。
- [ ] 我已养成用 `git switch` / `git restore`、`git config --global pull.rebase true` 和 `--force-with-lease` 的规范工作流。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-09_Git三棵树快照模型与对象原理]]
- **下一课**：[[ENG-11_合并冲突拆解与后悔药全集]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

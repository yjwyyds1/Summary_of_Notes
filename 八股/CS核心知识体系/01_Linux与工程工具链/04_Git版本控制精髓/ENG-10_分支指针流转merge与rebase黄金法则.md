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

# ENG-10：分支指针流转：`merge` 与 `rebase` 黄金法则

> [!abstract] 本课定位
> - **核心目标**：一次讲透分支指针本质、Fast-Forward 与 3-Way Merge 与 Rebase 拓扑差异、公共分支禁 Rebase 铁律、`--force-with-lease` 安全强推、`git fetch` vs `pull`、`cherry-pick`、`stash` 和大型 C++ 仓库救星 `git worktree`。
> - **先修**：[[ENG-09_Git三棵树快照模型与对象原理]]
> - **延伸阅读**：合并冲突与后悔药见 [[ENG-11_合并冲突拆解与后悔药全集]]。
> - **上一课**：[[ENG-09_Git三棵树快照模型与对象原理]] ｜ **下一课**：[[ENG-11_合并冲突拆解与后悔药全集]]

---

## 一、分支本质与分叉合流两大思路

Git 分支**不是复制代码目录**，而是 `.git/refs/heads/` 下一个仅 **41 字节**的纯文本文件（40 位 Commit 哈希 + 换行符）。新建分支 `git switch -c feat` 只需微秒级写入一个指针文件。

两条分支分叉后（各自提交了新节点），合流只有两种核心机制：

```mermaid
flowchart TD
    subgraph Before["1. 分叉初始状态"]
        C1["C1 (共同祖先)"] --> C2["C2 (main)"]
        C1 --> C3["C3"] --> C4["C4 (feat)"]
    end

    subgraph Merge["2. git merge feat (三方合并)"]
        M1["C1"] --> M2["C2"] --> MM["M (双父合并提交, main)"]
        M1 --> M3["C3"] --> M4["C4 (feat)"] --> MM
    end

    subgraph Rebase["3. git rebase main (线性变基)"]
        R1["C1"] --> R2["C2 (main)"] --> R3["C3' (新哈希)"] --> R4["C4' (新哈希, feat)"]
    end

    Before ~~~ Merge ~~~ Rebase
```

- **Fast-Forward（快进合并）**：若 `main` 自切出 `feat` 后**没有新提交**，默认 `git merge feat` 只是直接把 `main` 指针往前挪到 `C4`，不创建合并节点。加 `--no-ff` 则强制生成双父提交 `M`，保留功能边界（便于将来 `git revert -m 1` 整包回滚）。
- **3-Way Merge（三方合并）**：不是只比 `C2` 和 `C4`，而是自动找到共同祖先 `C1`，同时对比 `C1 -> C2` 和 `C1 -> C4` 各自改了什么，合成双父节点 `M`（`git cat-file -p HEAD` 可见两行 `parent`）。**旧提交哈希一个不变。**
- **Rebase（线性变基）**：把 `feat` 独有提交（`C3` `C4`）按顺序拔起，临时切到 `main` 顶端 `C2` 后逐个打补丁重放，最后挪动 `feat` 指针。因父提交与时间变了，**必然生成全新的提交哈希 `C3'` `C4'`**。

**为什么公共共享分支绝对禁止 `rebase`？** 若同事已基于旧 `C4` 开发了 `C5`，你把 `C4` 变基成 `C4'` 并强推，同事仓库会同时出现内容相同但哈希不同的 `C4` 和 `C4'`，引发连环重复冲突。

**团队黄金法则**：个人私有分支同步主干与整理碎提交用 `rebase`；功能合入公共主干用 PR Squash 或 `merge --no-ff`。

---

## 二、日常高频命令与远端协作对比

| 命令 | 底层行为 | 哈希变化 | 典型场景 |
| :--- | :--- | :---: | :--- |
| `git log --oneline --graph --all --decorate` | 画全部分支 ASCII 拓扑图 | 无 | 合并前看清分叉结构 |
| `git log --oneline main..feat` | 列出 `feat` 有但 `main` 没有的提交 | 无 | 查看待合入提交清单 |
| `git merge --ff-only feat` | 仅允许纯指针快进，分叉即拒绝 | 不变 | 严格线性合入 |
| `git merge --no-ff -m "..." feat` | 强制生成双父合并提交 `M` | 新增 `M` | 保留完整功能合入边界 |
| `git rebase main` | 在 `main` 顶端重放当前分支提交 | **全变新** | 私有分支同步主干 |
| `git fetch origin` | 只读下载远端更新 `origin/*` | 无本地变动 | 安全预览 `HEAD..origin/main` |
| `git pull --rebase` | `fetch` + 变基方式整合本地未推提交 | 本地未推变新 | 消灭无意义 `Merge branch` |
| `git cherry-pick <hash>` | 复制某几条指定提交到当前分支 | 生成新哈希 | 把 hotfix 同步到 `release` |

**全局防蛛网推荐配置**：`git config --global pull.rebase true`

### 两个易忽略但超级好用的工具

- **`git stash`（临时切分支救急）**：工作区有未提交改动会撞冲突导致拒绝切分支时，执行 `git stash push -m "wip"`（加 `-u` 连未追踪文件一起收起），忙完切回后用 `git stash pop` 弹回（想保留备份用 `apply`）。跨天工作建议直接建 WIP 分支提交，别在 `stash` 栈里囤十几条。
- **`git worktree`（大型 C++ 工程救星）**：编一次 `build/` 要 15 分钟时，突然要切旧版本排查线上 Bug，直接 `git switch` 会触发全量重编。用旁路工作树零污染挂载第二个分支（共享同一份 `.git/objects`）：
```bash
git worktree add -b hotfix/urgent ../hotfix_wt HEAD~1  # 在相邻目录开第二个分支目录
git worktree list                                     # 查看所有挂载工作树
git worktree remove ../hotfix_wt                      # 修完安全拆除，原 build/ 缓存毫发无损
```

> [!note]- 可选补充：`rebase -i` 压碎提交与 `HEAD~N` vs `HEAD^N`
> - **交互式整理 `git rebase -i HEAD~4`**：按**从旧到新**列出最近 4 个提交。常用动词：`pick` 保留、`reword` 改说明、`edit` 暂停改代码、`squash` 并入前一条并合并说明、`fixup` 并入前一条并丢弃碎说明、`drop` 删除。若 `feat` 上 5 个碎提交都改了同一行，先 `fixup` 压成 1 个再 `rebase main`，能把 5 次冲突降为 1 次！
> - **父指针符号**：在双父合并节点 `M` 上，`M~1` 与 `M^1` 都指向第 1 父（合并前主干 `main`）；只有 **`M^2`** 才能跳进第 2 父（被合入的 `feat`）。

---

## 三、高频踩坑（错对同框）

```bash
# 错 1：变基 PR 分支后用无条件强推，悄悄抹掉同事刚推上来的新提交
git push --force origin feat/my-pr

# 对：用乐观锁 --force-with-lease，若远端哈希与本地上次 fetch 记录不符则拒绝推送
git push --force-with-lease origin feat/my-pr

# 错 2：继续用职责混乱的旧命令 git checkout（分支名与文件名撞车极危险）
git checkout fix

# 对：Git 2.23+ 正交拆分为 switch（切分支）与 restore（还原文件）
git switch fix
git restore fix
```

- **别误以为 `git status` 会联网**：不先执行 `git fetch origin` 刷新远端跟踪分支，`git status` 永远只比对本地缓存的旧 `origin/main`。
- **删分支不会立刻丢数据**：`git branch -d feat` 只是删掉 41 字节指针（未合并会拦截；`-D` 强删），短期内仍可通过 `git reflog` 找回。

---

## 四、记忆锚点速记卡

- **一句话记区别**：`merge` 留分叉保旧哈希（双父节点 `M`）；`rebase` 拉直线改新哈希（仅限本地私有分支）。
- **三个好习惯**：`git switch` `restore` 替代 `checkout`；`pull.rebase true` 防蛛网；强推永远用 `--force-with-lease`。
- **大工程效率招**：紧急排查用 `git worktree add` 旁路挂载，绝不弄脏主 `build/` 缓存。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] Git 分支本质是什么？为何建分支和切分支几乎零开销？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 分支只是 `.git/refs/heads/` 下一个 41 字节的纯文本文件，存着 40 位 Commit 哈希和换行。创建分支只是新建该小文件，不复制源码目录；提交时也只需更新文件里的哈希字符串。

### 2. [基础必答] `git merge` 与 `git rebase` 本质区别是什么？为何公共分支不能 `rebase`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `merge` 通过新建双父合并提交保留分叉历史，不改变旧哈希；`rebase` 在目标基底顶端逐个重放提交拉平历史，生成全新提交哈希。公共分支若 `rebase` 并强推，会让他人仓库出现内容相同哈希不同的重复提交，引发连环冲突。

### 3. [易混辨析] Fast-Forward 与 `--no-ff`、`git fetch` 与 `git pull` 有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 目标分支无分叉时默认 Fast-Forward 只前移指针不生合并节点；`--no-ff` 强制生成双父提交保留功能边界（便于整包 `revert -m 1`）。`fetch` 只下载更新 `origin/*` 不动当前分支和工作区；`pull` 等价 `fetch` + `merge`（或 `--rebase`）。

### 4. [工作高频] `git push --force` 与 `--force-with-lease` 的核心区别是什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `--force` 无条件覆盖远端分支；`--force-with-lease` 类似 CAS 乐观锁，先校验远端哈希是否仍等于本地上次 `fetch` 看到的 `origin/<branch>`，不一致说明他人有新推送，立刻拒绝以防误抹。

### 5. [进阶追问] 为何 `rebase` 含 5 个碎提交的分支可能连解 5 次冲突？如何化解？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 因为 `rebase` 逐个按顺序重放补丁，每条提交只要改了同一处就会撞冲突。可先用 `git rebase -i` 的 `fixup`/`squash` 把 5 条压成 1 条再变基，或改用三方 `merge` 最多只裁决 1 次。

### 6. [易混辨析] `git cherry-pick` 适用什么场景？`HEAD~1` 与 `HEAD^2` 在双父合并节点上有何区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `cherry-pick` 用于将指定单条提交（如线上 hotfix）复制到另一条分支（如 `release`），会生成新哈希。在双父合并节点上，`HEAD~1` 和 `HEAD^1` 都指第 1 父（合并前主干）；只有 `HEAD^2` 能切进第 2 父（被合入支线）。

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

- **上一课**：[[ENG-09_Git三棵树快照模型与对象原理]]
- **下一课**：[[ENG-11_合并冲突拆解与后悔药全集]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: ENG-11
title: 合并冲突拆解与后悔药全集
aliases:
  - ENG-11
  - 合并冲突与后悔药
  - Git时光机与reflog
module: 01_Linux与工程工具链 / 04_Git版本控制精髓
source_books:
  - "Pro Git 2e Ch.7.7 Reset Demystified & Ch.10.5 Data Recovery"
  - "MIT Missing Semester: Version Control (Git)"
  - "Oh Shit, Git!?!"
prerequisites:
  - "[[ENG-09_Git三棵树快照模型与对象原理|ENG-09]]"
  - "[[ENG-10_分支指针流转merge与rebase黄金法则|ENG-10]]"
status: todo
estimated_minutes: 45
tags:
  - engineering
  - git
  - conflict
  - reset
  - reflog
---

# ENG-11：合并冲突拆解与后悔药全集

> [!abstract] 本课定位
> - **核心目标**：建立冲突裁决与安全撤销的完整直觉：配好 `diff3`/`zdiff3` 看清三方底稿、牢记 `rebase` 时 `ours`/`theirs` 身份反转、分清 `restore` `reset` `revert` `--amend` 边界，并掌握 `git reflog` 时光机复活与 `git bisect` 自动二分抓虫。
> - **先修**：[[ENG-09_Git三棵树快照模型与对象原理]] · [[ENG-10_分支指针流转merge与rebase黄金法则]]
> - **上一课**：[[ENG-10_分支指针流转merge与rebase黄金法则]] ｜ **下一课**：[[CPP-01_C++20环境搭建与首程序解剖]]

---

## 一、看懂冲突标记：必开 `diff3` 与警惕 `rebase` 反转

冲突不是 Git 坏了，而是两条分支都改了同一区域，Git 拒绝瞎猜请你当裁判。

**推荐一次配置**：

```bash
git config --global merge.conflictstyle diff3   # Git 2.35+ 也可设精简版 zdiff3
```

开启后冲突块会完整呈现**三段**（状态码显示为 **`UU`**，即 Unmerged both modified）：

```text
<<<<<<< HEAD          # 当前所在分支（merge 时是你自己）
timeout=5
||||||| a1b2c3d       # 共同祖先 Base 原始值（没开 diff3 看不到这一段！）
timeout=3
=======
timeout=10
>>>>>>> feat          # 待合入分支（merge 时是对方）
```

> [!warning] 致命陷阱：`rebase` 期间 `ours` 与 `theirs` 身份完全反转！
> - **`git merge feat`**：`HEAD` 指向你自己，所以 `--ours` 是你自己，`--theirs` 是 `feat`。
> - **`git rebase main`**：Git 先把 `HEAD` 切到目标基底 `main` 再逐个重放你的提交，所以此时 **`--ours` 反而是 `main`（别人），`--theirs` 才是你自己的代码**！盲敲 `git checkout --ours` 会直接覆盖丢掉你自己的功能。

**解决冲突标准四步闭环**：

1. 看清三方意图，人工整合出正确代码，**彻底删掉所有标记行**（`<<<<<<<` `|||||||` `=======` `>>>>>>>`）。
2. **`git diff --check`**：若残留冲突标记或行尾空白会报错拦截（无输出退出码 `0` 才干净）。
3. **重编并跑通测试**（哪怕无文本冲突也可能有语义冲突）。
4. `git add <文件>` → `git commit`（`merge`）或 `git rebase --continue`（`rebase`）。

**解到一半想彻底反悔**：分别用 `git merge --abort`、`git rebase --abort`、`git cherry-pick --abort`，Git 会依据 `ORIG_HEAD` 无损还原到操作前状态。

---

## 二、全场景后悔药决策树

面对“想撤销”，先问两个问题：**① 改动 `commit` 了吗？ ② 这个 `commit` 推到公共共享分支了吗？**

```mermaid
flowchart TD
    ERR["想撤销改动"] --> Q1{"是否已经 commit?"}
    Q1 -->|"未 commit"| A1["工作区: git restore / 暂存区: git restore --staged"]
    Q1 -->|"已 commit"| Q2{"是否已 push 到公共分支?"}
    Q2 -->|"已 push (公共历史)"| A2["只能用 git revert HASH (新增反向提交)"]
    Q2 -->|"未 push (纯本地私有)"| Q3{"只改最近 1 次提交?"}
    Q3 -->|"是"| A3["git commit --amend (只改说明可加 --no-edit)"]
    Q3 -->|"否"| A4["git reset --soft / --mixed / --hard HEAD~N"]
    A4 -->|"手滑 --hard 误删"| RESCUE["git reflog 找旧哈希 -> git reset --hard OLD_HASH"]
```

### `git reset` 三种模式影响哪几棵树

| 模式 | 1. `HEAD` 指针 | 2. 暂存区 Index | 3. 工作区磁盘 | 典型场景 |
| :--- | :--- | :--- | :--- | :--- |
| **`--soft`** | 回退 | 保留 | 保留 | 撤 `commit`，改动留购物车重编提交 |
| **`--mixed`**（默认） | 回退 | **重置** | 保留 | 撤 `commit + add`，回工作区重挑文件 |
| **`--hard`**（高危） | 回退 | **重置** | **强行覆盖丢弃** | 彻底丢弃写崩的本地实验 |

- **`git revert <commit>`（公共分支唯一安全回滚）**：不往回拨指针，而是新增一个反向补丁提交追加到末尾，不改任何旧哈希。
  - **易错细节（`revert` 双父 Merge Commit）**：必须加 **`-m 1`**（`git revert -m 1 <merge_hash>`），指定保留第 1 父主干线；而且如果以后修好 bug 想再合入同一个旧 `feat` 分支，Git 会认为它“已合并过”而忽略旧提交，必须先 `revert` 掉那次 `revert` 提交。

---

## 三、时光机 `git reflog` 与二分抓虫 `git bisect`

### 1. `git reflog`：起死回生能救什么、救不了什么？

- `.git/logs/HEAD` 像行车记录仪一样记下本地每次 `commit` `switch` `merge` `reset` 前后的哈希坐标（默认保留 30~90 天）。
- 手滑 `git reset --hard HEAD~1` 误删提交后：
```bash
git reflog -n 5                 # 查误删前一秒对应的编号（例如 HEAD@{1}）或哈希
git reset --hard HEAD@{1}       # 一键原样复活
```
- **救命边界**：`reflog` 只能救回**曾经 `commit` 过**的对象；**从未 `add` 也没 `commit`** 就被 `--hard` 覆盖的工作区文件在对象库毫无备份，永远无法找回。
- **补充**：如果曾执行过 `git add`（`blob` 已落盘）但没 `commit` 就被冲掉，可运行 `git fsck --lost-found` 去 `.git/lost-found/other/` 按文本内容抢救。

### 2. `git bisect`：1000 个提交里 10 步自动揪出元凶

只要确认早先某个版本 `v1.0` 是好的、当前 `HEAD` 坏了，二分法只需约 10 步（log2(1000)）就能锁定第一个坏提交：

```bash
git bisect start HEAD v1.0
# 自动在每个中点执行检查：退出码 0=好，1~127(除125)=坏，125=跳过无法编译的提交
git bisect run bash -c 'cmake --build build || exit 125; ctest --test-dir build'
git bisect reset   # 查完务必退出二分模式，否则一直停留在 detached HEAD！
```

---

## 四、高频踩坑（错对同框）

```bash
# 错 1：在已推送的公共 main 上 reset --hard 并强推（同事一拉又会把坏提交合回来）
git reset --hard HEAD~1 && git push -f origin main

# 对：公共分支永远新增反向提交
git revert <坏提交哈希> && git push origin main

# 错 2：解完冲突肉眼删标记后，不检查不测试就直接 git add . && git commit
git add . && git commit -m "fix conflict"

# 对：先查残余标记与空白，再重编跑测试，最后精确 add 并提交
git diff --check && cmake --build build && ctest --test-dir build --output-on-failure && git add config.ini && git commit -m "fix conflict"
```

---

## 五、记忆锚点速记卡

- **冲突三铁律**：开 `diff3` 看祖先；`rebase` 时 `--theirs` 才是自己；提交前必跑 `git diff --check` + 编译测试。
- **撤销口诀**：未提交用 `restore`；本地私有微调 `--amend`、多步 `reset`；已推公共用 `revert`（合并节点加 `-m 1`）；误删找 `reflog`。
- **二分抓虫**：`bisect start BAD GOOD` → `run`（`125` 跳过编不过） → 必跑 `bisect reset`。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [易混辨析] `git reset` 的 `--soft` `--mixed` `--hard` 各自影响三棵树里的哪几棵？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `--soft` 只回退 `HEAD`（暂存区与工作区不动）；`--mixed`（默认）回退 `HEAD` 并重置暂存区（保留工作区改动）；`--hard` 三棵树全部回滚并强行覆盖丢弃工作区改动。

### 2. [基础必答] 看到 `diff3` 冲突标记时各段代表什么？`rebase` 时 `ours` `theirs` 有何陷阱？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `merge` 时 `<<<<<<< HEAD` 到 `|||||||` 是当前分支，`|||||||` 到 `=======` 是共同祖先 Base，`=======` 到 `>>>>>>>` 是待合入分支。但 `rebase main` 时 Git 先切到 `main` 再重放你的提交，因此 `--ours` 反而是 `main`，`--theirs` 才是你自己的代码。

### 3. [基础必答] `git reset` 与 `git revert` 本质区别？`revert` 合并提交要注意什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `reset` 向后拨指针改写历史，仅限本地未推分支；`revert` 向前追加反向补丁提交，不改旧哈希，是公共分支唯一安全回滚方式。`revert` 双父合并提交必须加 `-m 1` 指定保留主干父节点；再次合并同一旧分支前需先 revert 掉该 revert 提交。

### 4. [机制追问] 为什么 `git reflog` 能救回误 `reset --hard` 的提交，却救不回从未入库的工作区文件？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `commit` 过的数据已写入不可变的 `.git/objects/`，且 `.git/logs/HEAD` 记录了 `HEAD` 每次移动的哈希（保留 30~90 天），跳回即可复活。从未 `add` 或 `commit` 的文件在对象库无备份，被 `--hard` 覆盖后无法找回（若仅 `add` 过可用 `git fsck --lost-found` 尝试抢救）。

### 5. [基础必答] 刚提交完（未 push）发现漏了个文件或写错说明怎么办？冲突解一半想反悔怎么办？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 补漏文件 `git add` 后跑 `git commit --amend`（只补文件不改说明加 `--no-edit`）；注意它也会产生新哈希，只限未推提交。合流冲突解一半想反悔，分别用 `git merge --abort` `git rebase --abort` `git cherry-pick --abort` 安全还原。

### 6. [工作高频] 线上 1000 个提交中某个引入了 Bug，怎么用 `git bisect` 自动定位？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `git bisect start HEAD <已知好提交>`，再跑 `git bisect run <检查脚本>`（退出码 `0` 好、非零坏、`125` 跳过无法编译的提交），约 10 步锁定元凶，结束后务必 `git bisect reset` 退出游离态。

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

- **上一课**：[[ENG-10_分支指针流转merge与rebase黄金法则]]
- **下一课**：[[CPP-01_C++20环境搭建与首程序解剖]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

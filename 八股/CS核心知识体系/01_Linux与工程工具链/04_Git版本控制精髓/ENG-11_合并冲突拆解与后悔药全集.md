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

> [!abstract] 🧭 本课定位
> 学完本课，你能看懂三方合并冲突标记并安全裁决，分清 `restore`、`reset`、`revert` 的使用边界，并用 `git reflog` 与 `git bisect` 抢救误删提交或二分定位 Bug。
> - **上一课**：[[ENG-10_分支指针流转merge与rebase黄金法则|ENG-10]] ｜ **下一课**：进入 C++ 核心模块（[[CPP-01_C++20环境搭建与首程序解剖|CPP-01]]）
> - **跨学科联动**：[[ENG-09_Git三棵树快照模型与对象原理|ENG-09 三棵树流转]] · [[ENG-10_分支指针流转merge与rebase黄金法则|ENG-10 Merge/Rebase]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

**冲突不是 Git 坏掉了，而是两条分支同时改了同一处代码，Git 拒绝瞎猜并暂停合并请你当裁判。**

日常协作中最容易把仓库搞砸的，往往不是代码写错，而是出事后胡乱撤销：
- **盲猜冲突误删代码**：默认两段式冲突只显示“你改的”和“对方改的”，如果两人分别删改了相邻语句，没有原始底稿根本看不出谁加了什么、谁删了什么。
- **公共分支乱用回退**：在已经推送到远程的 `main` 上执行 `git reset --hard` 并强推，会直接改写团队历史，导致同事下次合并时把删掉的 Bug 重新带回来。
- **手滑清库彻底绝望**：本地刚写完功能不小心 `reset --hard` 抹掉提交，误以为代码永远丢失，其实只要提交过，Git 底层对象库里依然留着完整快照。

为了把风险关进笼子，Git 把“未入库修改”、“本地私有提交”和“公共历史提交”拆成完全隔离的撤销路径。

> [!summary] ⚡ 核心结论
> 1. **冲突裁决铁律**：配置 `merge.conflictstyle` 为 `diff3` 或 `zdiff3`，看清三方版本并改对逻辑 → `git diff --check` 查残余标记 → **重编跑通测试** → `git add` 并提交。
> 2. **撤销三剑客边界**：未提交的修改用 `restore`；本地私有提交用 `reset` 或 `--amend`；**已推送的公共分支只能用 `revert` 新增反向提交**。
> 3. **时光机与二分捕手**：`git reflog` 记录本地每次 `HEAD` 移动，可随时复活误删提交；`git bisect` 用 $O(\log N)$ 二分法自动揪出引入 Bug 的第一个提交。

---

## 二、核心原理分步讲透

### 2.1 三方合并与 `diff3`：为什么必须看“共同祖先”？

当你把 `feat` 分支合并进 `main` 时，Git 并不是只比较两个分支的当前快照，而是找到它们分叉前的**共同祖先（Base）**做三方合并。

如果只有 `main` 改了某一行、`feat` 没改，Git 自动采纳 `main` 的改动；只有当两边**都修改了同一区域**，Git 才会把控制权交给你。

开启 `diff3`（或 Git 2.35+ 精简版 `zdiff3`）后，冲突块会分成三段：
- `<<<<<<< HEAD` 到 `|||||||`：当前所在分支（Ours）改后的样子。
- `|||||||` 到 `=======`：分叉前**共同祖先（Base）**原本长什么样。
- `=======` 到 `>>>>>>> feat`：待合并分支（Theirs）改后的样子。

对比 `Base` 后，你一眼就能分辨“对方把配置从 `3` 改成了 `10`，我改成了 `5`”，而不是盲目二选一。

> [!warning] 注意 `rebase` 时的 `ours` / `theirs` 身份反转
> 执行 `git merge feat` 时，`HEAD` 指向当前分支，所以 `ours` 是你自己，`theirs` 是 `feat`。但在执行 `git rebase main` 时，Git 会先把 `HEAD` 切到 `main` 再逐个重放你的提交，此时 **`ours` 反而变成了 `main`，`theirs` 才是你自己的代码**。

### 2.2 全场景后悔药决策树

面对“想撤销”的场景，先问自己两个问题：**改动 commit 了吗？这个 commit push 到公共分支了吗？**

```mermaid
flowchart TD
    ERR["出事故了: 你想撤销什么?"] --> Q1{"改动是否已经 commit?"}
    Q1 -->|"未 commit (工作区或暂存区)"| A1["工作区: git restore / 暂存区: git restore --staged"]
    Q1 -->|"已 commit"| Q2{"是否已 push 到公共共享分支?"}
    Q2 -->|"已 push (公共分支)"| A2["必须用 git revert HASH (新增反向提交, 不改旧历史)"]
    Q2 -->|"未 push (纯本地私有)"| Q3{"只微调最新一次提交?"}
    Q3 -->|"是"| A3["git commit --amend"]
    Q3 -->|"否, 要回退多个提交"| A4["git reset --soft / --mixed / --hard HEAD~N"]
    A4 -->|"手滑 --hard 删错啦"| RESCUE["救命通道: git reflog 找旧哈希 -> git reset --hard OLD_HASH"]
```

### 2.3 `restore`、`reset` 与 `revert` 的本质差异

Git 内部维护着三棵树（详见 [[ENG-09_Git三棵树快照模型与对象原理|ENG-09]]）：**`HEAD`（分支指针）**、**暂存区（Index）** 和 **工作区（磁盘文件）**。`reset` 的三个参数本质上决定“**回退到第几棵树**”：

| 命令 `git reset [模式] HEAD~1` | 1. HEAD 分支指针 | 2. 暂存区 (Index) | 3. 工作区 (磁盘文件) | 典型适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **`--soft`** | **回退到 `HEAD~1`** | 保持不动 | 保持不动 | 撤销 `commit`，改动留在暂存区准备重写或合并提交 |
| **`--mixed`**（默认） | **回退到 `HEAD~1`** | **重置为 `HEAD~1`** | 保持不动 | 撤销 `commit + add`，改动退回工作区重新挑选文件 |
| **`--hard`**（高危） | **回退到 `HEAD~1`** | **重置为 `HEAD~1`** | **强制覆盖丢弃** | 彻底丢弃写崩的本地实验代码（不可直接恢复未入库文件） |

而 **`git revert <hash>`** 完全不往回拨 `HEAD` 指针，而是计算 `<hash>` 的反向补丁并生成一个**全新的提交**追加在分支末尾，因此绝对安全地适用于公共分支。

### 2.4 时光机 `reflog` 与二分抓虫 `bisect` 的工作机制

- **为什么 `git reflog` 能起死回生？**
  - Git 每次提交都会把快照写进 `.git/objects/`，这些对象不会因为指针回退而立即删除。
  - `.git/logs/HEAD` 像行车记录仪一样记下了本地每一次 `commit`、`checkout`、`merge`、`reset` 前后的哈希坐标（默认保留 30~90 天）。
  - 只要在 `reflog` 里查到灾难前那一刻的哈希或编号 `HEAD@{n}`，再 `reset --hard` 过去就能原样复原。
- **为什么 `git bisect` 能秒级抓虫？**
  - 面对 1000 个提交，从新到旧逐个编译测试需要 1000 次；只要确定“早先某个版本是好的、当前版本是坏的”，`bisect` 每次把候选区间折半，最多 $\lceil \log_2 1000 \rceil = 10$ 次就能锁定第一个引入 Bug 的提交。

> [!note]- 🔎 进阶拓展：冲突槽位 Stage 1/2/3 与 `lost-found` 抢救
> - **冲突时暂存区发生了什么**：正常文件的暂存索引处于 Stage `0`；一旦发生冲突，Git 会在 `.git/index` 中同时记录 Stage `1`（共同祖先 Base）、Stage `2`（`HEAD` / Ours）、Stage `3`（Theirs），状态显示为 `UU`（Unmerged, both modified）。执行 `git add` 后，三槽合并为新的 Stage `0`。
> - **只 `git add` 没 `commit` 就被 `reset --hard` 冲掉了怎么办**：虽然 `reflog` 里没有记录，但 `git add` 时文件内容已作为 `blob` 对象落盘到 `.git/objects/`。运行 `git fsck --lost-found` 后，去 `.git/lost-found/other/` 目录里按文本内容就能捞回源码。

---

## 本章用到的命令参数与接口速查

### 命令、参数与符号逐项拆解表

| 命令 / 参数 / 符号 | 所属工具或 Shell 机制 | 具体含义与作用 | 高频易错点 / 同族常用参数 |
| :--- | :--- | :--- | :--- |
| `mkdir -p` / `&&` / `cd` / `echo >` / `cat` | `coreutils` / Bash | 建沙盒、条件串联、切目录、写文件、看文件内容 | 冲突排查先 `cat` 看清三段标记再动手 |
| `git init -b main` / `git config --local merge.conflictstyle diff3` | Git 初始化与配置 | 建 `main` 分支；开启 `diff3` 三段冲突样式（额外展示共同祖先 Base；Git 2.35+ 可选 `zdiff3`） | `git config --get <键>` 确认当前生效值 |
| `git add` / `git commit -m` / `git commit -am` | Git 暂存与提交 | `-a` 自动暂存**已被跟踪的已修改文件**（不包含 `??` 新文件）；`-m` 指定说明 | 解决冲突后务必先 `git diff --check` + 编译测试再 `add`/`commit` |
| `git switch -c feat` / `git switch main` | Git 分支切换 | 创建并切换 / 切回已有分支 | 清晰替代老式 `git checkout` |
| `git merge feat` / `git merge --abort` | Git 合并与中止 | 触发三方合并；遇冲突想放弃回退合并前状态时执行 `--abort` | 合并中断期间不要胡乱 `reset` |
| `git status -s` | Git 状态简写 | 双列状态：`UU` 表示双方修改冲突（暂存区同时留存 Stage 1/2/3 三槽） | `git add` 裁决后合并为正常 Stage 0 |
| `git diff --check` | Git 冲突残余安检 | 检测工作区是否残留 `<<<<<<<`/`=======`/`>>>>>>>` 标记或多余行尾空格，有则报行号并返回非零 | 无输出且退出码 `0` 才算干净 |
| `git restore` / `git restore --staged` | Git 撤销未提交改动 | 还原工作区文件 / 把已 `add` 的文件撤出暂存区（保留磁盘改动） | 专用于**尚未 `commit`** 的修改 |
| `git commit --amend` | Git 修补最近提交 | 用当前暂存区重写本地最新一次提交（会生成新哈希） | 仅限**尚未推送到公共分支**的提交 |
| `git reset --soft / --mixed / --hard HEAD~1` | Git 指针回退 | `--soft` 仅回退 `HEAD`；`--mixed`（默认）再重置暂存区；`--hard` 连工作区磁盘文件一起强行覆盖丢弃 | **高危！公共分支绝对禁用**；`--hard` 冲掉从未 `add/commit` 的文件无法靠 `reflog` 找回 |
| `git revert <hash>` / `git revert -m 1 <merge_hash>` | Git 安全回滚 | 新增一个反向补丁提交抵消旧改动，**不改历史哈希**；回滚双父合并提交须加 `-m 1` 指定保留主干父节点 | **已推送公共分支唯一合法的回滚手段** |
| `git reflog -n 5` / `HEAD@{1}` | Git 行车记录仪 | 显示本地最近 5 次 `HEAD` 移动坐标（含 `reset --hard` 前的旧哈希） | 默认保留 30~90 天；只记录**本地**操作，不随 `push` 同步 |
| `for i in {1..8}; do ...; done` | Bash 循环与花括号序列 | 连续生成 8 个提交（前 4 个 `VALID_OK`，后 4 个 `BROKEN`）供二分抓虫实验 | `[ "$i" -lt 5 ]` 为整型小于判断；`git commit -q` 静默输出 |
| `GOOD_HASH=$(git log --grep="..." --format=%H -n 1)` | 命令替换 / Git 日志 | 按提交说明关键字搜索，仅输出 1 条完整 40 位哈希（`%H`）存入变量 | 给 `git bisect start` 提供已知好提交起点 |
| `git bisect start HEAD "$GOOD_HASH"` / `run` / `reset` | Git 二分定位 | `start <坏> <好>` 启动二分；`run <cmd>` 自动执行测试（退出码 **`0`=好、`1~127`=坏、`125`=跳过无法编译提交**）；`reset` 退出二分回到原分支 | 忘跑 `git bisect reset` 会一直卡在游离 `HEAD` |
| `grep -q "VALID_OK" app.txt` | GNU `grep` | `-q`（`--quiet`）静默模式不打印文本，仅靠退出码（找到 `0`/没找到 `1`）供 `bisect run` 判定 | 极简自动化判定器写法 |
| `git checkout --ours` / `--theirs` | Git 冲突单侧选取 | 直接选取当前 `HEAD` 侧或对方侧覆盖冲突文件 | **`rebase` 期间身份反转**：`--ours` 其实是目标基底 `main`，`--theirs` 才是你的提交 |
| `git fsck --lost-found` | Git 对象库急救 | 扫描已 `git add`（生成 `blob`）但未 `commit` 就被 `reset --hard` 冲掉的悬空对象，输出到 `.git/lost-found/other/` | 最后的救命稻草 |

> 更多同族接口与参数详解见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]

---

## 三、动手实践：分步拆解与可运行实验

下面我们用一套循序渐进的本地实验，把**制造三方冲突 → `diff3` 拆解与校验 → `reset --hard` 翻车 → `reflog` 复活 → `bisect` 自动抓虫**拆成 7 个独立步骤逐一操作。

### 步骤 1：创建练习目录并初始化开启 `diff3` 的仓库

先创建一个独立的沙盒目录，避免污染现有项目：

```bash
mkdir -p ~/cs-lab/eng11 && cd ~/cs-lab/eng11
```

接着初始化仓库并把默认分支命名为 `main`：

```bash
git init -b main
```

- `git init`：在当前目录创建 `.git` 仓库元数据。
- `-b main`：指定初始分支名为 `main`（避免旧版 Git 默认建 `master`）。

配置本仓库的提交者身份与 `diff3` 冲突样式：

```bash
git config --local user.name "Dev" && git config --local user.email "dev@example.com"
git config --local merge.conflictstyle diff3
```

- `--local`：仅写入当前仓库的 `.git/config`，不影响你的全局配置。
- `merge.conflictstyle diff3`：让冲突块额外显示共同祖先版本（Git 2.35+ 也可设为 `zdiff3`）。

预期输出（正常配置无报错输出；可用 `git config --get merge.conflictstyle` 确认返回 `diff3`）。

---

### 步骤 2：构造共同祖先提交（C1）与分叉修改（C2、C3）

先在 `main` 上创建初始配置 `timeout=3` 并提交作为共同祖先：

```bash
echo "timeout=3" > config.ini && git add config.ini && git commit -m "C1: default timeout=3"
```

- `echo "timeout=3" > config.ini`：写入测试配置。
- `git add config.ini`：把文件纳入暂存区；`git commit -m "..."`：生成提交 `C1`。

预期输出（关键字段为你本机的短哈希与分支名）：

```text
[main (root-commit) a1b2c3d] C1: default timeout=3
 1 file changed, 1 insertion(+)
 create mode 100644 config.ini
```

现在切出新分支 `feat`，把 `timeout` 改成 `10` 并提交 `C2`：

```bash
git switch -c feat && echo "timeout=10" > config.ini && git commit -am "C2: feat timeout=10"
```

- `git switch -c feat`：创建并切换到 `feat` 分支（`-c` 即 create）。
- `-am`：`-a` 自动暂存**已被跟踪的已修改文件**，`-m` 附带提交信息。

再切回 `main`，把同一行改成 `timeout=5` 并提交 `C3`（故意制造分叉冲突）：

```bash
git switch main && echo "timeout=5" > config.ini && git commit -am "C3: main timeout=5"
```

---

### 步骤 3：触发合并冲突并查看 `UU` 状态

在 `main` 上尝试把 `feat` 合并进来：

```bash
git merge feat
```

预期输出（注意 Git 主动中止自动合并并提示冲突文件）：

```text
Auto-merging config.ini
CONFLICT (content): Merge conflict in config.ini
Automatic merge failed; fix conflicts and then commit the result.
```

接着用精简状态命令确认当前仓库处于什么状态：

```bash
git status -s
```

- `-s`（`--short`）：以双列简写状态输出文件改动，比完整 `git status` 更直观。

预期输出及关键字段解读：

```text
UU config.ini
```

- 第一列 `U` 与第二列 `U` 分别表示**我方与对方都未完成合并（Unmerged, both modified）**；如果此时想反悔放弃，运行 `git merge --abort` 即可无损退回合并前。

---

### 步骤 4：解剖三段式冲突、用 `git diff --check` 排雷并提交

查看发生冲突的文件内容：

```bash
cat config.ini
```

预期输出（关注四行分隔标记）：

```text
<<<<<<< HEAD
timeout=5
||||||| a1b2c3d
timeout=3
=======
timeout=10
>>>>>>> feat
```

- `<<<<<<< HEAD` 下方是当前 `main` 分支改出的 `5`。
- `||||||| a1b2c3d` 下方是共同祖先 `C1` 原有的 `3`（没开 `diff3` 就看不到这一段）。
- `>>>>>>> feat` 上方是 `feat` 分支改出的 `10`。

假设我们裁决折中取 `timeout=8`，覆盖写入文件：

```bash
echo "timeout=8" > config.ini
```

在 `git add` 之前，先用内置检查命令确认没有残余的 `<<<<<<<` 标记或多余行尾空格：

```bash
git diff --check
```

- `--check`：若工作区仍残留冲突标记（`<<<<<<<`、`=======`、`>>>>>>>`）或尾随空白，命令会打印行号并返回**非零退出码**报错拦截；无输出且退出码为 `0` 代表干净通过。

检查无误后暂存并完成合并提交：

```bash
git add config.ini && git commit -m "M: resolve timeout conflict to 8"
```

---

### 步骤 5：模拟 `reset --hard` 手滑误删，再用 `git reflog` 满血复活

假设此时手滑执行了硬回退，直接把刚解决好的合并提交抹掉：

```bash
git reset --hard HEAD~1
```

- `--hard`：同时回退 `HEAD` 指针、重置暂存区，并**强行覆盖工作区文件**。
- `HEAD~1`：表示当前 `HEAD` 的上一个父提交（即回到合并前的 `C3`）。

验证此时文件内容，发现 `timeout=8` 已经消失变回 `timeout=5`：

```bash
cat config.ini
```

不要慌，立刻调出本地指针行车记录仪 `reflog` 查看最近 5 条移动记录：

```bash
git reflog -n 5
```

- `-n 5`：限制只看最近 5 条 `HEAD` 变动记录，避免历史过长刷屏。

预期输出及关键字段解读：

```text
3f4e5d6 HEAD@{0}: reset: moving to HEAD~1
9a8b7c6 HEAD@{1}: commit (merge): M: resolve timeout conflict to 8
3f4e5d6 HEAD@{2}: commit: C3: main timeout=5
...
```

- `HEAD@{0}` 是你刚刚手滑执行 `reset` 的现状；`HEAD@{1}` 就是误删前一秒的合并提交 `9a8b7c6`！

现在直接跳回 `HEAD@{1}` 复活代码：

```bash
git reset --hard HEAD@{1}
```

再次运行 `cat config.ini` 验证，输出已经恢复为 `timeout=8`，一字不差。

---

### 步骤 6：用 `git bisect` 自动二分揪出坏提交

先用一小段循环快速生成 8 个连续提交，其中第 1~4 个提交包含 `VALID_OK`，从第 5 个提交开始变成 `BROKEN`：

```bash
for i in {1..8}; do if [ "$i" -lt 5 ]; then echo "VALID_OK" > app.txt; else echo "BROKEN" > app.txt; fi; git add app.txt && git commit -m "build step $i" -q; done
```

- `-q`（`--quiet`）：静默提交日志，只保留干净输出。

找到好提交 `build step 1` 的哈希并启动二分排查：

```bash
GOOD_HASH=$(git log --grep="build step 1" --format=%H -n 1)
git bisect start HEAD "$GOOD_HASH"
```

- `--grep="build step 1"`：按提交说明关键字过滤；`--format=%H`：只输出完整 40 位提交哈希。
- `git bisect start <bad> <good>`：告诉 Git 当前 `HEAD` 是坏的，`$GOOD_HASH` 是好的。

接下来让 Git 自动在每个中间节点运行校验命令：

```bash
git bisect run grep -q "VALID_OK" app.txt
```

- `git bisect run <cmd>`：自动把代码切到区间中点并执行 `<cmd>`；命令返回 **`0` 判定为好提交**，返回 **`1~127`（除 `125` 外）判定为坏提交**，返回 **`125` 表示跳过当前无法编译的提交**。
- `grep -q "VALID_OK" app.txt`：静默检查文件里是否还有 `VALID_OK`（找到返回 `0`，找不到返回 `1`）。

预期输出末尾关键行：

```text
5e6f7a8b9c... is the first bad commit
commit 5e6f7a8b9c...
    build step 5
```

最后务必退出二分模式，让 `HEAD` 回到原来的 `main` 分支：

```bash
git bisect reset
```

- 如果不执行 `git bisect reset`，你的工作区会一直停留在游离 `HEAD`（Detached HEAD）状态。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：在已推送的公共分支 `main` 上用 `reset --hard` + 强推

- **❌ 错误写法**：
```bash
git reset --hard HEAD~1 && git push -f origin main
```
- **✅ 正确写法**：
```bash
git revert <坏提交哈希> && git push origin main
```
- **原因解析**：`reset` 会直接抹掉已有哈希并改写历史。只要同事之前拉过旧 `main`，他下次合并或推送时会把被你抹掉的“坏提交”作为新分支历史重新合回来；`revert` 通过新增一个反向补丁抵消改动，所有人顺着拉取即可（如果要回滚一个合并提交，需加 `-m 1` 指定保留主干父节点）。

### 4.2 踩坑 2：执行 `git rebase` 遇到冲突时，盲目使用 `--ours` 保留“自己”的代码

- **❌ 错误写法**：
```bash
git rebase main
# 遇到冲突后以为 ours 是自己的 feat 分支，直接执行：
git checkout --ours config.ini
```
- **✅ 正确写法**：先用 `cat` 或开启 `diff3` 看清三方内容再手工裁决；或者记住 **`rebase` 期间 `--theirs` 才代表你的提交、`--ours` 代表目标基底分支 `main`**。
- **原因解析**：`rebase` 的动作机制是先切换到基底 `main`，再把你的提交一个个摘过来重放。切换后 `HEAD` 指向的是 `main`，因此 `--ours`（即 `HEAD`）指的是别人合入的 `main`，盲选会直接把你自己写的功能覆盖丢掉。

### 4.3 踩坑 3：解完冲突肉眼删掉标记后，不检查、不编译就直接 `commit`

- **❌ 错误写法**：
```bash
git add . && git commit -m "fix conflict"
```
- **✅ 正确写法**：
```bash
git diff --check && cmake --build build && ctest --test-dir build && git add config.ini && git commit -m "fix conflict"
```
- **原因解析**：大文件冲突时极易漏删一行 `>>>>>>> branch`，或者只保留了 `if` 开头却删掉了对应的 `}`。提交前用 `git diff --check` 拦下残余标记，并重跑一次编译与测试，才能保证合并提交本身不是坏版本。

---

## 五、自测与面试追问

1. **为什么 `git reflog` 能救回曾经 `commit` 过的代码，却救不回从未 `add / commit` 就被 `reset --hard` 抹掉的工作区代码？**
2. **线上 1000 个 Commit 里 `v1.0` 是好的、今天 `HEAD` 挂了，怎么用 `git bisect` 自动定位元凶（遇到中间无法编译的提交怎么跳过）？**
3. **面试追问：`git reset`（`--soft` / `--mixed` / `--hard`）和 `git revert` 的本质区别是什么？**

> [!tip]- 💡 点击查看解析
> 1. **对象落盘边界**：只有执行过 `git add`（生成 `blob`）和 `git commit`（写入 `tree` 与 `commit` 并记录到 `.git/logs/HEAD`），数据才落盘进不可变的 `.git/objects/`。从未入库的工作区文件被 `--hard` 覆写后在对象库里毫无备份。
> 2. **自动化二分脚本**：执行 `git bisect start HEAD v1.0`，再跑 `git bisect run bash -c 'cmake --build build || exit 125; ctest --test-dir build'`，约 10 步即可精准定位；`125` 是约定的“跳过无法编译提交”专用退出码；结束后执行 `git bisect reset`。
> 3. **指针回拨 vs 正向抵消**：`reset` 是向后拨指针改写历史（`--soft` 只动 `HEAD`、`--mixed` 重置 `Index`、`--hard` 连带覆盖工作区），仅限本地未推送分支；`revert` 是向前追加反向补丁提交，不改任何旧哈希，用于回滚公共分支。

---

## 六、本课通关打卡

- [ ] 我已配置 `merge.conflictstyle diff3`（或 `zdiff3`），能看清三方版本并用 `git diff --check` 与测试验证收尾。
- [ ] 我彻底分清了 `restore`、`reset`（`--soft`/`--mixed`/`--hard`）与 `revert` 的安全边界，并理解 `rebase` 时的 `ours`/`theirs` 反转。
- [ ] 我已按步骤亲手完成制造冲突、裁决提交、`reset --hard` 后用 `git reflog` 复活以及 `git bisect run` 自动抓虫实验。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[ENG-10_分支指针流转merge与rebase黄金法则]]
- **下一课**：[[CPP-01_C++20环境搭建与首程序解剖]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: LNX-08
title: "文本三剑客 grep/find/sed/awk 实战"
aliases:
  - LNX-08
  - Linux三剑客
  - grep与find
  - sed与awk实战
module: "01_Linux与工程工具链 / 01_最小够用Linux入门"
source_books:
  - "《只学够用的 Linux》第 8 章"
  - "《USTC Linux 101》第 8-9 章"
prerequisites:
  - "[[LNX-07_标准流重定向与管道组合拳]]"
status: todo
estimated_minutes: 45
tags:
  - linux
  - grep
  - find
  - sed
  - awk
  - regex
---

# LNX-08：文本处理四把刀：`find` `grep` `sed` `awk` 实战

> [!abstract] 本课定位
> - **核心目标**：一次讲透 `find` `grep` `sed` `awk` 的正交分工、`find -prune` 剪枝与 `-exec {} +`、`grep -E -F -C`、`sed -i.bak` 原子替换与分隔符技巧、`awk` 三段式引擎与分组统计报表，让你在服务器上 10 秒搭出应急日志分析流水线。
> - **先修**：[[LNX-07_标准流重定向与管道组合拳]]
> - **延伸阅读**：大日志查看与 CRLF 处理看 [[LNX-04_文本查看与Nano_Vim编辑器生存]]；命令速查见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。
> - **上一课**：[[LNX-07_标准流重定向与管道组合拳]] ｜ **下一课**：[[LNX-09_进程管理后台任务与systemd_tmux]]

---

## 一、核心心智模型：四把流式小刀的正交分工

面对服务器上 15GB 的日志目录，既不可能拖回本地用 Excel 打开，用 `vim` 载入又会打爆内存。Unix 提供四把各司其职、用管道串联的流式小刀（处理 20GB 日志也只占几 MB 内存）：

```mermaid
flowchart TD
    DISK["磁盘目录 /var/log"] -->|"find: 只扫元数据圈定文件"| FILES["目标文件列表"]
    FILES -->|"grep: 按正则筛出异常行与上下文"| LINES["命中日志行"]
    LINES -->|"sed: 逐行替换 脱敏 删注释"| CLEAN["清洗后文本流"]
    CLEAN -->|"awk: 自动切列 条件过滤 分组聚合"| REPORT["健康度统计报表"]
```

- **单引号保护铁律**：`find -name`、`grep -E`、`sed -E`、`awk` 的模式与代码块**一律用单引号 `'...'`** 包裹，防止 Bash 提前展开 `*` 或 `$1`。
- **工具边界（何时不用三剑客）**：嵌套的 **JSON YAML XML** 绝不要用正则硬切，JSON 请直接用 **`jq`**；如果一行 `awk` 膨胀到 20～30 行以上，果断换 Python 脚本维护。

---

## 二、`find`：只看元数据与 `-prune` 剪枝

### 1. 为什么 `-prune` 比 `-not -path` 快十倍？

在大型仓库里找 `.log` 时，`-not -path './.git/*'` 依然会傻傻钻进 `.git` 扫完几十万个碎文件，最后才丢弃输出。正确做法是用 `-prune` 在入口处直接剪枝整棵子树：

```bash
# 遇 ./.git 直接剪枝不进入，只有未剪枝的节点才进入 -o 右侧条件；末尾显式写 -print 避免打印剪枝节点自身
find . -path './.git' -prune -o -type f -name '*.log' -print

# 按大小和时间找待清理日志：-size +50M 大于 50 MiB；-mtime +30 修改超过 30 天（-1 为不足 24 小时）
find /var/log -type f -size +50M -mtime +30 -print

# 多后缀分组：-o 优先级低于默认“与”，必须用转义括号 \( ... \) 括起来
find . -type f \( -name '*.c' -o -name '*.h' \) -print0 | xargs -0 -r wc -l
```

### 2. `-exec {} \;` vs `-exec {} +` 与解决 `Argument list too long`

- **`-exec cmd {} \;`**：每找到 1 个文件就 `fork + execve` 启动 1 次 `cmd`，5000 个文件要起 5000 次进程，慢。
- **`-exec cmd {} +`**：像 `xargs` 一样把尽可能多的路径打包成少数几次调用，严守 `ARG_MAX` 上限且免疫文件名空格。
- **清理 200 万个过期小文件**：`rm -rf /tmp/cache/*` 会因参数展开超 `ARG_MAX` 报 `Argument list too long`。最优解是直接 **`find /tmp/cache -type f -mtime +30 -delete`**，由 `find` 边遍历边直接调 `unlinkat`，完全不启动外部 `rm`。

---

## 三、`grep` 与 `sed`：扩展正则 `-E`、`-F` 与原子替换

### 1. `grep` 必背高频参数

| 参数 | 含义 | 典型场景 |
| :--- | :--- | :--- |
| `-E` | 扩展正则（ERE），<code>&#124;</code> `+` `?` `()` 免转义 | `grep -E '(500&#124;502)' app.log` |
| `-F` | 纯字面字符串匹配（快，`.` 不当通配符） | 搜 IP `10.0.0.1` 或 `std::vector` |
| `-i` | 忽略大小写 | `grep -i 'timeout'` |
| `-v` | 反向过滤，输出**不匹配**的行 | 去掉注释和空行 `grep -vE '^\s*(#&#124;$)'` |
| `-n` | 打印行号 | 定位代码或异常行 |
| `-r` | 递归目录（配合 `--include='*.cpp'`） | 全工程搜符号 |
| `-A` `-B` `-C` | 后几行 前几行 前后各几行上下文 | `grep -n -C 3 'ERROR'` |

- **细节提示**：默认 `grep` 用 1970 年代基本正则（BRE），不加 `-E` 时 `|` `+` `()` 都被当普通字符，极易写错。另外 `grep -C 1` 输出里，命中行行号后是冒号 **`:`**，上下文陪跑行后是短横线 **`-`**。
- **提速小技巧**：纯 ASCII 日志可临时加 `LC_ALL=C grep ...` 跳过多字节字符解析开销（实际加速效果视数据与环境而定，且排序分类规则会按 C locale 变化）。

### 2. `sed`：流式预览、`-i.bak` 与 `#` 分隔符

操作系统不支持在文件正中间凭空插入或删短几个字节。`sed -i.bak` 底层是先把原文件改名为 `.bak`，再把修改后的新流写进临时文件，最后调用 `rename()` 原子替换回原名。

```bash
# 第 1 步：不加 -i 先在屏幕预览，确认没有误伤（末尾 g 表示替换每行全部匹配，不加 g 只换每行第 1 个）
sed -E 's/token=[a-z0-9]+/token=***MASKED***/g' logs/api.log | head -n 5

# 第 2 步：加 -i.bak 备份并原地落盘，随后用 diff -u 逐行核对差异（兼容 GNU 与 BSD sed）
sed -i.bak -E 's/token=[a-z0-9]+/token=REDACTED/g' logs/api.log && diff -u logs/api.log.bak logs/api.log

# 替换 URL 或路径时换用 # 作分隔符，告别 \/\/ 反斜杠“牙签阵”
sed -i.bak 's#/usr/local/bin#/opt/app/bin#g' env.conf

# 只提取大文件第 800..820 行并在第 821 行立即退出（不加 821q 会白扫后面几 GB）
sed -n '800,820p;821q' app.log
```

---

## 四、`awk`：专为列处理与分组聚合而生的引擎

`awk` 对任何输入流都严格执行三段式生命周期：

```mermaid
flowchart TD
    IN["输入文件或管道文本流"] --> B["1. BEGIN 块 (读第一行前执行 1 次: 初始化变量)"]
    B --> LOOP{"还有下一行?"}
    LOOP -->|"是: 按分隔符切出 $0, $1..$NF, 更新 NR 与 NF"| MAIN["2. /pattern/ 主循环 (条件过滤与哈希累加)"]
    MAIN --> LOOP
    LOOP -->|"否: 到达 EOF"| E["3. END 块 (全部读完后执行 1 次: 汇总输出)"]
```

- **四个核心内置变量**：**`$0`** 整行文本；**`$1..$NF`** 各列（**`$NF` 永远是最后一列**，注意 `$0` 不是第 1 列）；**`NR`** 当前总行号（`NR>1` 常用于跳过表头）；**`NF`** 当前行列数。
- **默认分隔符优势**：`awk` 默认把**任意连续空格和 Tab** 合并为一个分隔符，切 `ps` `df` 对齐列完胜 `cut -d' '`；CSV 文件加 `-F','` 指定逗号。
- **外部变量传参**：用 `-v limit="$LIMIT"` 安全传入，不要在双引号里硬拼 Shell 变量。

### 实战示例：按 HTTP 状态码聚合请求数与平均耗时

假设 `logs/api.log` 每行格式为 `日期 时间 方法 URL 状态码($5) 耗时ms($6)`：

```awk
# 保存为 agg.awk，用 awk -f agg.awk logs/api.log 调用
{
  # 关联数组无需预先声明，直接按第 5 列状态码自动分组计数与累加耗时
  count[$5]++
  total_ms[$5] += $6
}
END {
  for (s in count) {
    # 防御除零习惯：仅在计数值大于 0 时计算平均耗时
    if (count[s] > 0) {
      # %-8s 左对齐占 8 格，%.1f 保留 1 位小数
      printf "%-8s %-8d %-10.1f\n", s, count[s], total_ms[s] / count[s]
    }
  }
}
```

运行并排序时，**表头必须在 `sort` 之外单独打印**，否则 `"STATUS"` 会混入数字排序错位：

```bash
printf "%-8s %-8s %-10s\n" "STATUS" "COUNT" "AVG_MS" && awk -f agg.awk logs/api.log | sort -n
```

CSV 快捷一行求和均值（防空行和空文件除零）：

```bash
awk -F',' 'NF>=3 {sum += $3; cnt++} END {if (cnt>0) printf "Total=%d Avg=%.2f\n", sum, sum/cnt}' users.csv
```

完整同族参数见 [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

---

## 五、最常栽的三个错（错对同框）

### 1. 通配符和 `awk` 代码没加单引号

```bash
# 错误：当前目录若有 a.log，*.log 会被 Shell 展开成 a.log 漏搜子目录；双引号里的 $1 被展开成空串
find /var/log -name *.log
awk "{if ($3 > $LIMIT) print $1}" data.txt

# 正确：模式与 awk 代码用单引号保护，外部变量通过 -v 传递
find /var/log -name '*.log'
awk -v limit="$LIMIT" '$3 > limit {print $1}' data.txt
```

### 2. 切多空格对齐列误用 `cut -d' '`

```bash
# 错误：df -h 列间有多个不等长空格，cut 把每个空格都算成一列，结果全错位
df -h | cut -d' ' -f5

# 正确：awk 自动合并连续空白，且用 NR>1 跳过表头
df -h | awk 'NR>1 {print $5, $6}'
```

### 3. `sed` 替换含 `/` 的路径硬写反斜杠转义

```bash
# 错误：斜杠和反斜杠糊成一团，极易漏转义改坏配置
sed -i 's/\/usr\/local\/bin/\/opt\/app\/bin/g' env.conf

# 正确：改用 # 或 | 作分隔符，原路径里的 / 免转义
sed -i.bak 's#/usr/local/bin#/opt/app/bin#g' env.conf
```

---

## 六、记忆锚点速记卡

- **四剑客分工**：`find` 找文件、`grep` 筛行、`sed` 改行、`awk` 算列；嵌套 JSON 用 `jq`。
- **保命习惯**：模式与 `awk` 代码必加单引号；`sed -i` 先预览再 `-i.bak` 并 `diff -u`；`grep` 搜 IP 字面串加 `-F`；`find` 剪枝用 `-prune`、批量删超大规模文件用 `-delete`。

---

## 本章高频基础八股问答

先合上正文口述要点，再展开核对，把薄弱题记进 0–3 分表里。

### 1. [基础必答] `find`、`grep`、`sed`、`awk` 这四个工具各自的核心分工是什么？何时不该硬用它们？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `find` 按元数据（名字 大小 修改时间 类型）找文件路径；`grep` 按正则或字面串过滤行；`sed` 逐行流式替换、删除、截取文本；`awk` 按列切片、过滤与分组聚合统计。遇到嵌套 JSON YAML XML 时别硬用正则，JSON 用 `jq`；逻辑超过 20～30 行时改用 Python。

### 2. [易混辨析] `grep` 的 `-E`、`-F`、`-i`、`-v`、`-r`、`-C` 参数分别什么意思？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `-E` 扩展正则（`|` `+` `?` `()` 免转义）；`-F` 纯字面字符串匹配（快且 `.` 不被当成通配符，搜 IP 如 `127.0.0.1` 必加）；`-i` 忽略大小写；`-v` 反向输出不匹配行；`-r` 递归目录；`-C N` 同时显示匹配行前后各 N 行上下文。

### 3. [易混辨析] `sed 's/old/new/g'` 和 `sed -i.bak 's/old/new/g'` 有什么区别？不加 `g` 会怎样？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> 不加 `-i` 只把修改后的流打印到屏幕，原文件不变；加 `-i.bak` 先将原文件备份为 `.bak`，写完临时文件后原子 `rename` 替换原文件。不加末尾 `g`（global）时，每一行只替换**第一次出现**的 `old`。替换路径时可用 `#` 代替 `/` 作分隔符。

### 4. [基础必答] `awk` 内置变量 `NR`、`NF`、`$0`、`$1`、`$NF` 分别代表什么？为什么切 `ps` `df` 列首选 `awk` 而非 `cut`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `NR` 是已读总行号，`NF` 是当前行列数，`$0` 是整行文本，`$1` 是第 1 列（不是 `$0`），`$NF` 是最后一列。`cut -d' '` 死板按单个空格切分，遇多空格对齐列会切出大量空列错位；`awk` 默认把任意连续空格和 Tab 合并为一个分隔符，并可用 `NR>1` 跳过表头。

### 5. [机制追问] `find . -name '*.cpp' -exec cmd {} \;` 和 `find . -name '*.cpp' -exec cmd {} +` 有什么区别？为何要给 `'*.cpp'` 加单引号？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `\;` 结尾每匹配 1 个文件就单独起 1 次 `cmd` 进程，开销大；`+` 结尾会把多个路径打包成尽量少的调用并遵守 `ARG_MAX` 上限。不加单引号时，若当前目录刚好有 `a.cpp`，Shell 会先把 `*.cpp` 展开成 `a.cpp`，导致 `find` 漏搜其他子目录。

### 6. [线上排查] 清理某目录下 200 万个 30 天前的碎片文件时，`rm -rf dir/*` 报 `Argument list too long`，怎么解决？`find` 如何高效跳过 `.git`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开回答与记忆点
> `*` 展开出的路径总字节超过了内核 `execve` 的 `ARG_MAX` 上限。最优解是 `find dir -type f -mtime +30 -delete`（边遍历边直接调 `unlinkat`，不起外部 `rm`）或 `find ... -print0 | xargs -0 rm -f`。跳过 `.git` 应使用 `find . -path './.git' -prune -o -type f -name '*.log' -print`，直接在入口剪枝整棵子树，比扫完再过滤快得多。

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

- **上一课**：[[LNX-07_标准流重定向与管道组合拳]]
- **下一课**：[[LNX-09_进程管理后台任务与systemd_tmux]]
- **进度打勾**：[[00_学习总控台(MOC)#01. Linux 与工程工具链（21 课，按需穿插）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

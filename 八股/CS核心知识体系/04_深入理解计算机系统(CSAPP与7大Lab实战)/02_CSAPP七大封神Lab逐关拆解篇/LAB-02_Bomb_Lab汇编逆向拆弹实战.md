---
id: LAB-02
title: Bomb Lab：GDB + objdump x86-64 汇编逆向拆弹实战
aliases:
  - LAB-02
  - Bomb Lab拆弹攻略
  - x86汇编逆向实战
module: 04_深入理解计算机系统/02_CSAPP七大封神Lab逐关拆解篇
source_books:
  - "CMU 15-213 / CS:APP 3rd Ed. Lab 2 (Binary Bomb)"
  - "《深入理解计算机系统》第3章 程序的机器级表示"
prerequisites:
  - "[[CSAPP-03_x86-64寄存器寻址与Godbolt汇编对照]]"
  - "[[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]]"
status: todo
estimated_minutes: 65
tags:
  - csapp-lab
  - bomb-lab
  - gdb
  - reverse-engineering
  - x86-64
---

# LAB-02：Bomb Lab：GDB + objdump x86-64 汇编逆向拆弹实战

> [!abstract] 🧭 本课定位
> 学完本课，你能掌握 `objdump` 静态抓骨架 + `GDB` 动态偷看内存的逆向工作流，系统拆解 Bomb Lab 6+1 关的经典汇编套路，并把这套能力直接用到线上无源码 Core Dump 排障。
> - **上一课**：[[LAB-01_Data_Lab位运算通关套路]] ｜ **下一课**：[[LAB-03_Attack_Lab栈溢出与ROP编程]]
> - **跨学科联动**：[[CSAPP-03_x86-64寄存器寻址与Godbolt汇编对照]] · [[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

当你接手一个没有源码的二进制程序（比如线上的 Release Core Dump，或者安全分析样本）时，硬着头皮从第一行汇编读到最后一行是最容易崩溃的做法——几百条寄存器搬运很快就会把人绕晕。

Bomb Lab 故意规定“只要输错一次就调用 `explode_bomb` 扣分”，本质是在训练一套工业级**“先装保险丝，再动静结合抓锚点”**的确定性逆向方法：
1. **静态看骨架（`objdump`）**：先反汇编整份代码，不读细枝末节，专门搜索 `call explode_bomb`、`jmpq *table` 和向回跳的循环边，30 秒定性这是 `switch`、递归还是链表。
2. **动态看明文（`GDB`）**：进 GDB 第一条永远先设 `b explode_bomb` 保险断点，运行到关键 `cmp` 前直接用 `info reg` 和 `x/...` 偷看寄存器与 `.rodata` 常量内存。

> [!summary] ⚡ 核心结论
> 1. **保命第一铁律**：进 GDB 第一条命令永远是 `b explode_bomb`，就算输入错了也会被断点拦停在引爆函数入口，零扣分风险。
> 2. **六关结构全景映射**：`phase_1` 字符串比对 $\rightarrow$ `phase_2` 循环递推 $\rightarrow$ `phase_3` `switch` 跳表 $\rightarrow$ `phase_4` 二分递归 `func4` $\rightarrow$ `phase_5` 低 4 位查表 $\rightarrow$ `phase_6` 链表按 `val` 降序重排。
> 3. **AT&T 读码黄金法则**：`cmp src, dst` 计算的是 **`dst - src`**；`ja/jb` 是无符号比较（会把负数当作极大值一起拦下），`jg/jl` 才是带符号比较。

---

## 二、核心原理分步讲透

### 2.1 Bomb Lab 动静结合拆弹标准工作流（SOP）

```mermaid
flowchart TD
    A["拿到二进制可执行文件 bomb"] --> B["静态反汇编: objdump -d bomb > bomb.asm"]
    B --> C["搜索 call explode_bomb 与 jmpq 定位每关分支结构"]
    C --> D["启动 GDB 并先打兜底断点: b explode_bomb"]
    D --> E["给目标关下断点 b phase_X, 用 r answers.txt 运行"]
    E --> F{"识别核心汇编代码模式"}
    F -- "jmpq *table(,%rax,8)" --> G["phase_3 跳表: 用 x/8gx table 查分支地址"]
    F -- "函数内部 call 自身" --> H["phase_4 二分递归: 还原逻辑后写循环枚举解"]
    F -- "mov 0x8(%rbx), %rbx" --> I["phase_6 链表追逐: 用 x/12gx 读节点 val 与 id"]
```

### 2.2 两大必懂底层原理：无符号双边拦截与 `switch` 跳表

#### ① 为什么 `if (x < 0 || x > 7)` 在汇编里只剩两条指令？

在 `phase_3` 开头经常看到这样的代码：

```asm
cmpl   $7, 0x8(%rsp)         ; 比较栈上第 1 个输入整数与 7
ja     explode_bomb          ; 无符号大于 (jump above) 则直接爆炸
mov    0x8(%rsp), %eax       ; 把 x 装入 %eax 作为跳表下标
jmpq   *0x402470(,%rax,8)    ; 跳转到 *(0x402470 + x * 8) 处的 case 代码
```

很多人看到 `ja`（Jump Above，无符号大于）会疑惑：“负数不是小于 7 吗，为什么不会漏过去？”原因在于：**32 位补码负数最高位是 `1`，在无符号视角下落在 $[2^{31}, 2^{32}-1]$ 区间，全部严格大于 7！** 因此一条 `ja` 就能同时拦截 `< 0` 和 `> 7`，省掉一次分支判断。

| 下标 `%rax` | 跳表偏移 | 跳表中存储的代码地址 | 跳转后的 `case` 校验逻辑 |
| :--- | :--- | :--- | :--- |
| **`0`** | `+0x00` | `0x400f7c (case 0)` | 要求第 2 个输入等于 `0xcf`（`207`） |
| **`1`** | `+0x08` | `0x400fb9 (case 1)` | 要求第 2 个输入等于 `0x137`（`311`） |
| **`2`** | `+0x10` | `0x400f83 (case 2)` | 要求第 2 个输入等于 `0x2c3`（`707`） |

### 2.3 Bomb Lab 6+1 关全景通关图谱

| 关卡 | 汇编关键锚点（看到它立刻定性） | 对应 C 结构 | 破局核心动作 |
| :--- | :--- | :--- | :--- |
| **`phase_1`** | `mov $0x402400, %esi; call strings_not_equal` | 字符串比对 | GDB 中执行 `x/s 0x402400` 直接读出明文答案 |
| **`phase_2`** | `call read_six_numbers` + 回跳循环 `add` / `imul` | `for` 递推 | 看清第 1 个数初值与循环体里的递推公式（如翻倍 `2*a[i-1]`） |
| **`phase_3`** | `ja explode` + `jmpq *table(,%rax,8)` | `switch` 跳表 | `x/8gx table` 任选一个 case 地址反汇编读第 2 个数 |
| **`phase_4`** | `func4(x, 0, 14)` 内含 `shr $31` 除 2 与自身递归 | 二分递归 | 抄出 `func4` 逻辑写 5 行 C++ 循环枚举 `0..14` 找返回值 `0` |
| **`phase_5`** | `and $0xf, %edx` + `mov table(%rdx), %al` | 低 4 位查表 | `x/s table` 拿 16 字节字典，找出目标串下标拼回 `0x60 + idx` |
| **`phase_6`** | 三段循环：1–6 排列校验 $\rightarrow$ 重连 `next` $\rightarrow$ 降序比对 | 链表重排 | `x/12gx &node1` 打印 6 个节点的 `(val, id)`，按 `val` 降序排 `id` |
| **`secret_phase`** | `phase_4` 行末多输入 `"DrEvil"` 进入 `fun7` | 二叉搜索树 | 往左 `2*ret`、往右 `2*ret+1`，把目标返回值转二进制反推路径 |

> [!note]- 🔎 进阶拓展：`phase_5` 字符映射巧解与 `phase_6` 三段切分细节
> - **`phase_5` 为什么有无数个正确密码？** 汇编用 `and $0xf, %edx` 只保留输入字符 ASCII 码的低 4 位（`0..15`），高 4 位完全丢弃！只要在 `.rodata` 16 字符表（如 `"maduiersnfotvbyl"`）里查出目标词 `"flyers"` 对应的下标 `[9, 15, 14, 5, 6, 7]`，给每个下标统一加上小写字母区高 4 位 `0x60`（即 `0x60 + idx`），就能立即得到合法输入 `"ionefg"`。
> - **`phase_6` 极易中招的 `7 - x` 反转陷阱**：读取链表前先校验 6 个输入互异且在 `1..6`，有些版本的炸弹紧接着会把每个输入替换成 `7 - a[i]` 再去重排链表！查看第二段循环时务必留意有没有 `mov $7, %eax; sub ...` 指令。

---

## 三、动手实践：分步拆解与可运行实验

我们不用干啃理论，直接在本地造一个最小 `mini_bomb` 靶场，拆成 **2 个独立小实验 + 逐条拆解的反汇编/GDB 操作步骤**，亲手验证逆向全流程。

### 3.1 步骤 1：创建本课独立实验目录

```bash
mkdir -p ~/cs-lab/lab-02 && cd ~/cs-lab/lab-02
```

- **命令与参数解释**：
  - `mkdir -p`：创建工作目录 `~/cs-lab/lab-02`。
  - `&& cd ~/cs-lab/lab-02`：创建完成后切换进入该目录。
- **预期输出**：无报错，当前终端路径切换至 `~/cs-lab/lab-02`。

---

### 3.2 实验 1：编译并静态反汇编 `func4`（`exp1_func4_solve.cpp`）

**这一步干什么**：写出 Bomb Lab Phase 4 的核心递归函数 `func4` 并禁止内联，自己编译出一个微型二进制程序，再用 `objdump` 反汇编对照观察编译器如何翻译 `(hi - lo) / 2`。

新建文件 `exp1_func4_solve.cpp` 并写入以下内容：

```cpp
#include <iostream>

// __attribute__((noinline)) 禁止编译器把 func4 内联进 main，保留独立函数符号供反汇编练习
__attribute__((noinline))
int func4(int target, int lo, int hi) {
    // 有符号整数除以 2 在汇编里会出现 shr $31 偏置修复，然后才是 sar $1
    int mid = lo + (hi - lo) / 2;
    if (mid > target) return 2 * func4(target, lo, mid - 1);
    if (mid < target) return 2 * func4(target, mid + 1, hi) + 1;
    return 0;
}

int main() {
    std::cout << "[Phase 4] Valid x in [0, 14] where func4(x, 0, 14) == 0:\n  ";
    for (int x = 0; x <= 14; ++x) {
        if (func4(x, 0, 14) == 0) std::cout << x << " ";
    }
    std::cout << "\n";
    return 0;
}
```

#### 步骤 2：编译生成保留独立函数的二进制文件

```bash
g++ -std=c++20 -O1 -fno-inline -Wall -Wextra exp1_func4_solve.cpp -o exp1_func4
```

- **命令与参数解释**：
  - `-std=c++20`：启用 C++20 标准。
  - `-O1`：开启一级优化（既还原真实 Bomb Lab 的寄存器传参风格，又不过度展开逻辑）。
  - `-fno-inline`：禁止函数内联优化，确保 `func4` 拥有独立的代码段和 `call` 调用指令。
  - `-Wall -Wextra`：打开编译警告检查。
  - `-o exp1_func4`：输出可执行文件名为 `exp1_func4`。
- **预期输出**：无警告无报错，生成 `exp1_func4`。

#### 步骤 3：运行程序求得 Phase 4 所有合法解

```bash
./exp1_func4
```

- **预期输出与关键字段解读**：

```text
[Phase 4] Valid x in [0, 14] where func4(x, 0, 14) == 0:
  0 1 3 7 
```

- 只要从汇编还原出 `func4` 的逻辑，根本不用在脑子里人肉模拟递归树，用 4 行 `for` 循环瞬间枚举 `[0, 14]` 即可拿到全部合法解 `0, 1, 3, 7`。

#### 步骤 4：使用 `objdump` 反汇编并截取 `func4` 片段

```bash
objdump -d -C exp1_func4 | grep -A 30 "<func4"
```

- **命令与参数解释**：
  - `objdump`：GNU 二进制目标文件分析工具。
  - `-d`（`--disassemble`）：反汇编可执行代码段（`.text`）。
  - `-C`（`--demangle`）：将 C++ 修饰后的符号名（如 `_Z5func4iii`）还原为可读的 `func4(int, int, int)`。
  - `|`：管道符，将左侧反汇编文本交给右侧过滤命令处理。
  - `grep -A 30 "<func4"`：匹配包含 `<func4` 的函数入口行，并额外打印其后（After）30 行汇编指令。
- **预期输出与关键指令解读**：

```text
0000000000001169 <func4(int, int, int)>:
    1169: 89 d0         mov    %edx,%eax       # eax = hi (第3参数 %edx)
    116b: 29 f0         sub    %esi,%eax       # eax = hi - lo (第2参数 %esi)
    116d: 89 c1         mov    %eax,%ecx
    116f: c1 e9 1f      shr    $0x1f,%ecx      # 取 (hi - lo) 的符号位 (负数加 1 偏置)
    1172: 01 c8         add    %ecx,%eax
    1174: d1 f8         sar    %eax            # 算术右移 1 位完成有符号向零除以 2
```

- 以后在真实 Bomb Lab 里看到 `shr $0x1f` + `add` + `sar` 这套组合拳，立刻就能条件反射认出：**编译器在做有符号整数向零除以 2**！

---

### 3.3 实验 2：GDB 动态拆弹核心命令逐条演练

在真实 Bomb Lab 中启动 `gdb ./bomb` 后，下面这 5 条单步命令构成了完整排障闭环（切勿一股脑乱敲）：

#### 步骤 5：挂上保险断点并带参数运行

```gdb
(gdb) b explode_bomb
```

- **命令解释**：`b`（`break`）在引爆函数入口设断点，确保任何输错的测试都不会真正执行爆炸扣分逻辑。

```gdb
(gdb) b func4
```

- **命令解释**：在要分析的关卡函数（如 `phase_1` 或本实验中的 `func4`）入口下断点。

```gdb
(gdb) r answers.txt
```

- **命令解释**：`r`（`run`）启动程序并传入文件参数（Bomb Lab 支持从文本文件逐行读取已解出的前几关答案，省去每次手敲）。

#### 步骤 6：停在断点后查看栈帧内存与寄存器明文

```gdb
(gdb) info reg
```

- **命令解释**：打印所有通用寄存器当前值（x86-64 下前 6 个整数/指针参数依次在 `%rdi, %rsi, %rdx, %rcx, %r8, %r9`）。

```gdb
(gdb) x/s 0x402400
```

- **命令解释**：`x`（examine）检查指定地址内存；`/s` 表示按 `\0` 结尾的字符串（string）格式打印，专门用于秒杀 `phase_1` 和 `phase_5` 字典表。

```gdb
(gdb) x/12gx 0x6032d0
```

- **命令解释**：`x/12gx` 中的 `12` 表示打印 12 个单元，`g`（giant）表示每个单元 8 字节（64 位），`x` 表示十六进制。`phase_6` 的链表节点每节点占 16 字节（含 4B `val` + 4B `id` + 8B `next`），正好用 12 个 8 字节一次性把 `node1..node6` 全打印出来！

---

### 3.4 实验 3：Phase 5 查表反推与 Phase 6 链表降序重排（`exp2_phase5_6.cpp`）

**这一步干什么**：把从 GDB 内存里偷看到的 `phase_5` 16 字节字典与 `phase_6` 节点数值写成独立求解器，验证字符串编码逆推和链表降序排列。

新建文件 `exp2_phase5_6.cpp` 并写入以下内容：

```cpp
#include <algorithm>
#include <array>
#include <iostream>
#include <string>

struct ListNode { int val; int id; ListNode* next; };

int main() {
    // 1. Phase 5: 已知 .rodata 字典与目标串 "flyers"，反推高 4 位为 0x60 的合法输入
    const std::string dict = "maduiersnfotvbyl";
    const std::string target = "flyers";
    std::string input;
    for (char ch : target) {
        size_t idx = dict.find(ch);
        input.push_back(static_cast<char>(0x60 + idx)); // 低 4 位为 idx，高 4 位取 0x60 小写区
    }
    std::cout << "[Phase 5] input=\"" << input << "\" -> mapped=\"";
    for (char c : input) std::cout << dict[static_cast<unsigned char>(c) & 0x0F];
    std::cout << "\"\n";

    // 2. Phase 6: 填好通过 GDB x/12gx 读出的 6 个节点 (val, id)，按 val 降序排 id
    std::array<ListNode, 6> nodes = {{{332,1,nullptr},{168,2,nullptr},{924,3,nullptr},
                                      {691,4,nullptr},{477,5,nullptr},{443,6,nullptr}}};
    std::sort(nodes.begin(), nodes.end(), [](auto& a, auto& b) { return a.val > b.val; });
    std::cout << "[Phase 6] desc node IDs: ";
    for (const auto& n : nodes) std::cout << n.id << " ";
    std::cout << "\n";
    return 0;
}
```

#### 步骤 7：编译实验 3

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp2_phase5_6.cpp -o exp2_phase5_6
```

- **参数说明**：`-std=c++20 -O2 -Wall -Wextra -o` 编译生成 `exp2_phase5_6`。
- **预期输出**：无错误无警告。

#### 步骤 8：运行实验 3 并解读输出

```bash
./exp2_phase5_6
```

- **预期输出与关键字段解读**：

```text
[Phase 5] input="ionefg" -> mapped="flyers"
[Phase 6] desc node IDs: 3 4 5 6 1 2 
```

- Phase 5 中 `"ionefg"` 经 `& 0x0F` 取低 4 位查表精确还原出 `"flyers"`；Phase 6 按 `val` 降序（924 > 691 > 477 > 443 > 332 > 168）排出的节点编号顺序为 `3 4 5 6 1 2`（若你的炸弹存在 `7 - x` 反转逻辑，输入 `4 3 2 1 6 5`）。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：把 AT&T 汇编的 `cmp` 方向看反，或误解 `ja` / `jg`

AT&T 汇编与 Intel 汇编操作数顺序完全相反：`cmp A, B` 计算的是 **`B - A`**！此外 `a/b`（above/below）是无符号比较，`g/l`（greater/less）是有符号比较。

```diff
- ; ❌ 误读: cmpl %esi, %edi; jle .L2 -> 以为是 %esi <= %edi 时跳转
- ; ❌ 误读: cmpl $7, %eax;   ja  exp -> 以为负数 < 7 可以绕过跳转
+ ; ✅ 正解: AT&T cmp src, dst 看成 dst 与 src 比较
+ ;       cmpl %esi, %edi; jle .L2 -> 当 %edi <= %esi (有符号) 时跳转
+ ;       cmpl $7, %eax;   ja  exp -> 当 (unsigned)%eax > 7 (即 <0 或 >7) 时引爆
```

### 4.2 踩坑 2：线上发布二进制时直接 `strip --strip-all` 却不保留 `.debug` 符号文件

生产包瘦身没问题，但如果构建机直接剥光符号且不做归档，线上崩溃产生 Core Dump 后，GDB 看到的调用栈全是一堆问号 `?? ()`，彻底丧失排查能力。

```diff
- # ❌ 错误: 直接彻底剥离全部符号，事后 Core Dump 无法还原源码行号
- strip --strip-all my_server
+ # ✅ 正确: 先把调试信息分离归档为 .debug，再对线上包瘦身并建立关联
+ objcopy --only-keep-debug my_server my_server.debug
+ strip --strip-debug --strip-unneeded my_server
```

---

## 五、自测与面试追问

1. **GDB 实战速答**：线上一个无源码 C++ 服务崩在 `mov 0x18(%rdi), %eax` 这一行，你在 GDB 里怎么 3 秒内完成定性？
2. **汇编模式识别**：在没有符号表的反汇编代码里，如何一眼分辨某段循环是在遍历**连续数组**还是在遍历**链表**？
3. **高频面试追问**：为什么在 GDB 调试 `phase_6` 时，静态链表 `node1..node6` 的地址总是固定落在 `0x60xxxx` 附近，它位于 ELF 的哪个节区？
---

> [!tip]- 💡 点击查看解析
> 1. 立即敲 `info reg rdi` 查看基址指针 `%rdi` 的值。
>    - 如果 `$rdi == 0x0`（或极小非法偏移如 `0x10`），说明**解引用了空指针对象**，并且试图访问该对象内存偏移 `+24` 字节（`0x18`）处的成员变量，结合结构体定义直接锁死崩溃字段。
> 2. **连续数组**：通常使用基址加比例变址寻址，如 `mov (%rdi, %rax, 8), %edx`，配合下标自增 `add $1, %rax`。
>    - **链表**：典型特征是“指针解引用覆盖自身”的追逐模式，如 `mov 0x8(%rbx), %rbx`（执行 `p = p->next`），紧接着 `test %rbx, %rbx` 判断是否到达 `nullptr`。
> 3. `node1..node6` 在源码里是带有初始值（`val` 与 `id`）的**全局静态结构体变量**，链接器将其放入 ELF 文件的 **`.data` 节区**。
>    - `bomb` 二进制在编译时关闭了地址随机化位置无关可执行文件（`-no-pie`），因此 `.data` 节加载到虚拟内存的基址被静态链接死在 `0x60xxxx` 附近，每次运行都完全一致。

---

## 六、本课通关打卡

- [ ] 牢记 GDB 保命断点 `b explode_bomb`、AT&T `cmp` 方向与 `ja/jg` 区别，以及 `x/s`、`x/12gx`、`info reg` 的含义。
- [ ] 已在本地分步编译运行 `exp1_func4_solve.cpp` 与 `exp2_phase5_6.cpp`，并用 `objdump -d -C` 观察了 `shr $0x1f` + `sar` 除法汇编。
- [ ] 能脱稿识别 Bomb Lab 6 关对应 C 语言控制结构，并会把 `mov 0x18(%rdi), %eax` 空指针偏移与 `objcopy --only-keep-debug` 迁移到线上排障。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LAB-01_Data_Lab位运算通关套路]]
- **下一课**：[[LAB-03_Attack_Lab栈溢出与ROP编程]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

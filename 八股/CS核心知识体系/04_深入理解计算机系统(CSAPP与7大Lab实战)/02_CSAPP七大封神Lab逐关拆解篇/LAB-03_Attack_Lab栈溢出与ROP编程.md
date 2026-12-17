---
id: LAB-03
title: Attack Lab：栈溢出代码注入（CTARGET）与 ROP 面向返回编程（RTARGET）
aliases:
  - LAB-03
  - Attack Lab通关攻略
  - 栈溢出与ROP攻击
module: 04_深入理解计算机系统/02_CSAPP七大封神Lab逐关拆解篇
source_books:
  - "CMU 15-213 / CS:APP 3rd Ed. Lab 3 (Attack Lab)"
  - "Hovav Shacham: The Geometry of Innocent Flesh on the Bone (ROP 奠基论文)"
prerequisites:
  - "[[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]]"
  - "[[LAB-02_Bomb_Lab汇编逆向拆弹实战]]"
status: todo
estimated_minutes: 60
tags:
  - csapp-lab
  - attack-lab
  - buffer-overflow
  - rop
  - security
---

# LAB-03：Attack Lab：栈溢出代码注入（CTARGET）与 ROP 面向返回编程（RTARGET）

> [!abstract] 🧭 本课定位
> 学完本课，你能彻底看穿栈溢出如何从早期“注入机器码”演变为现代“ROP 借刀杀人”，并掌握 x86-64 变长指令错位挖掘与纵深防御体系。
> - **上一课**：[[LAB-02_Bomb_Lab汇编逆向拆弹实战]] ｜ **下一课**：[[LAB-04_Cache_Lab手写LRU与矩阵分块]]
> - **跨学科联动**：[[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]] · [[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

### 1.1 早期栈溢出的做法与天花板

在早期的程序（对应本 Lab 的 **CTARGET**）中，栈内存同时拥有**可读、可写、可执行（RWX）**权限，且程序每次加载的栈地址完全固定。

此时如果 `getbuf()` 调用了不检查长度的 `Gets(buf)`，攻击者只需把手写好的机器码（Shellcode）塞进栈缓冲区，再把函数返回地址改成缓冲区的首地址，函数一执行 `ret` 就会跳进栈里运行攻击者注入的指令。

### 1.2 防线升级：NX 与 ASLR 封死代码注入

为了堵住这条路，现代操作系统与硬件联手推出了两道核心防线（对应本 Lab 的 **RTARGET**）：
- **NX（No-Execute，数据执行保护）**：在页表里把栈区标为“只读写、不可执行（`RW-`）”，一旦 CPU 试图把栈上的数据当成指令取指执行，MMU 直接触发段错误杀死进程。
- **ASLR（地址空间布局随机化）**：每次运行程序时，栈的基地址都会随机漂移，攻击者再也无法提前猜中自己注入的数据到底落在哪个绝对地址。

### 1.3 ROP 的核心直觉：借刀杀人，让 `%rsp` 充当指令指针

面对 NX 铁壁，**ROP（Return-Oriented Programming，面向返回编程）** 换了一套完全合法的思路：既然栈上不能放机器码，那我就**只在栈上放一串地址**。

这些地址全部指向程序自己 `.text` 代码段里合法的可执行指令片段（称为 **Gadget**），且每个片段的最后一条指令都是 `ret`（机器码 `0xc3`）。

每当一个 Gadget 执行到末尾的 `ret` 时，CPU 会从栈顶弹出下一个 Gadget 的地址送入 `%rip`，同时让栈指针 `%rsp` 自动向高地址移动 8 字节——于是 **`%rsp` 摇身一变成了驱动整条攻击链的虚拟程序计数器**，全程没有向栈写入哪怕 1 字节机器码！

> [!summary] ⚡ 核心结论
> 1. **CTARGET（无 NX/ASLR，Level 1–3）**：溢出 `getbuf()` 的 40B 缓冲区覆写返回地址；Level 1 直接跳 `touch1`，Level 2/3 把 Shellcode 注入栈中执行并跳往 `touch2`/`touch3`。
> 2. **RTARGET（开启 NX/ASLR，Level 4–5）**：在栈上排布 `[&Gadget1] + [数据] + [&Gadget2] + [&target]`，利用每次 `ret` 推进 `%rsp` 串联 `.text` 里的合法指令片段。
> 3. **x86-64 变长指令错位挖掘**：x86 指令 1–15 字节变长且不要求对齐，常量赋值指令的操作数字节里往往“藏着”现成的 `pop` 与 `ret`，从中间字节跳入即可解码出全新指令序列！

---

## 二、核心原理分步讲透

### 2.1 CTARGET（代码注入）vs RTARGET（ROP 链）控制流对比

```mermaid
flowchart TD
    A["getbuf 调用无边界 Gets(buf), 返回地址在 buf + 40B"] --> B{"目标防护级别"}
    B -- "CTARGET 无 NX 与 ASLR" --> C["Payload = Shellcode + Padding + &buf"]
    C --> D["ret 跳入栈上 buf 执行注入机器码并跳往 touch2"]
    B -- "RTARGET 开启 NX 与 ASLR" --> E["Payload = 40B Pad + &Gadget1 + cookie + &Gadget2 + &touch2"]
    E --> F["ret 跳入 .text 执行 pop %rax 与 ret, 吃掉 cookie"]
    F --> G["ret 跳入 .text 执行 mov %rax, %rdi 与 ret, 传参进入 touch2"]
```

### 2.2 CTARGET（Level 1–3）栈帧覆写与字符串避坑原理

调用 `getbuf()` 时，CPU 先通过 `call` 指令把返回地址压栈，随后 `sub $0x28, %rsp` 为局部数组 `buf` 分配 40 字节空间，因此返回地址正好位于 `buf + 40` 处：

- **Level 1（精准改写返回地址）**：只需写入 40 字节任意填充，再紧跟 8 字节小端序的 `touch1` 地址（如 `0x4017c0` 写成 `c0 17 40 00 00 00 00 00`），`getbuf` 返回时就会直接跳入 `touch1`。
- **Level 2（注入机器码传参）**：`touch2(unsigned val)` 需要一个参数。按 System V AMD64 ABI，第 1 个参数放在 **`%rdi`**，因此需要在 `buf` 开头放入 `mov $cookie, %rdi; push $touch2; ret` 的机器码，再把返回地址改成通过 GDB 查到的 `&buf`。
- **Level 3（字符串参数放在高地址安全区）**：`touch3(char *sval)` 内部会调用 `hexmatch()` 分配新的栈帧，这会向低地址压栈并直接踩碎 `buf[0..39]`！因此 cookie 字符串 `"59b997fa\0"` **绝不能放在 `buf` 里**，必须紧贴在被覆写的返回地址**上方（高地址侧）**才能躲过踩踏。

### 2.3 RTARGET（Level 4）ROP 伪造栈帧步步推演

在开启 NX 后，Level 4 要把个人 `cookie`（假设为 `0x59b997fa`）送入 `%rdi` 再进入 `touch2`。我们无法直接写 `mov $cookie, %rdi`，但可以通过两段 Gadget 接力完成：

| 栈偏移（低→高） | 填入内容（每槽 8 字节小端序） | 执行到该槽时 CPU 的动作（每步弹出使 `%rsp += 8`） |
| :--- | :--- | :--- |
| **`%rsp + 0..39`** | `00` 任意填充（40 字节） | 填满 `getbuf` 局部数组 `buf`，直抵旧返回地址前缘 |
| **`%rsp + 40..47`** | **`&Gadget1`** (`pop %rax; ret`) | **(1)** `getbuf` 的 `ret` 弹出此地址到 `%rip`，跳转执行 `pop %rax` |
| **`%rsp + 48..55`** | **`0x59b997fa`**（个人 `cookie`） | **(2)** `pop %rax` 把此数据吃进 `%rax`，`%rsp` 自动跨过它指向下一槽 |
| **`%rsp + 56..63`** | **`&Gadget2`** (`mov %rax, %rdi; ret`) | **(3)** `Gadget1` 末尾的 `ret` 弹出此地址到 `%rip`，把 `%rax` 复制给 `%rdi` |
| **`%rsp + 64..71`** | **`&touch2`** (`0x4017ec`) | **(4)** `Gadget2` 末尾的 `ret` 弹出 `touch2` 地址，携合法 `%rdi` 进入验证 |

### 2.4 为什么 `.text` 里能抠出 Gadget？x86-64 错位解码原理

你可能会好奇：编译器明明没有写 `pop %rax; ret` 这种函数，攻击者是怎么从程序里找到它的？秘密在于 **x86-64 采用 1~15 字节变长指令集，且不要求指令按 4 字节对齐**。

假设 `rtarget` 的 `gadget_farm` 里有一条看似毫无害处的常量赋值指令：
- 原指令位于 `0x4019a0`：`48 c7 c0 58 90 c3 00`（把 32 位立即数送入 `%rax`）。
- 如果跳转目标**故意往后错开 3 个字节**，从 `0x4019a3` 开始取指，CPU 完全不知道前面还有字节，直接把剩下的 `58 90 c3` 解码成 **`pop %rax; nop; ret`**！
- 同理，指令 `c7 07 48 89 c7 c3`（`movl $0xc3c78948, (%rdi)`）只要往后错开 2 字节，暴露出的 `48 89 c7 c3` 正好就是 **`mov %rax, %rdi; ret`**。

### 2.5 五大关卡速查与现代纵深防御体系

| 关卡 | 程序 | 防护机制 | Payload 核心结构 | 关键注意点 |
| :--- | :--- | :--- | :--- | :--- |
| **Level 1** | `ctarget` | 无 | `40B Pad + &touch1` | 8 字节地址严格按小端序倒排字节 |
| **Level 2** | `ctarget` | 无 | `Shellcode(13B) + 27B Pad + &buf` | 用 GDB 查看 `getbuf` 分配完栈帧后的 `$rsp` 即 `&buf` |
| **Level 3** | `ctarget` | 无 | `Shellcode + Pad + &buf + "cookie\0"` | 字符串必须放返回地址上方高地址，避开 `hexmatch` 覆写 |
| **Level 4** | `rtarget` | **NX+ASLR** | `40B Pad + &pop_rax + cookie + &mov_rax_rdi + &touch2` | 从 `gadget_farm` 错位解码搜刮 `58 c3` 与 `48 89 c7 c3` |
| **Level 5** | `rtarget` | **NX+ASLR** | 8 步 ROP 链动态算 `%rsp + offset` | 栈基址随机，靠读取实时 `%rsp` 加上固定相对偏移寻址 |

要彻底终结这类攻击，生产环境必须同时开启多层防御，缺一不可：
- **Stack Canary（`-fstack-protector-strong`）**：在局部数组与返回地址之间埋入随机金丝雀值，`ret` 前校验被改立即中止。
- **NX + Full PIE（`-fPIE -pie`）**：不仅栈不可执行，连主程序 `.text` 段基址也随 ASLR 一起随机化，让硬编码 Gadget 地址彻底失效。
- **Intel CET Shadow Stack（`-fcf-protection=full`）**：CPU 在硬件保护区另存一份不可篡改的返回地址副本，`ret` 时差 1 bit 直接触发 `#CP` 异常。

> [!note]- 🔎 进阶拓展：Level 5 ASLR 动态寻址与 `exploit.s` 机器码生成
> - **Level 5 如何在 ASLR 下算出字符串地址**：虽然每次运行栈的绝对地址随机变化，但从执行 `mov %rsp, %rax` 那一刻的栈顶到紧贴在 ROP 链末尾的字符串之间的**相对字节偏移量**是固定常数。通过 `mov %rsp, %rax` → 存 `%rdi` → `pop %rax` 取出偏移常数 → 移入 `%rsi` → 调用 `add_xy` 相加 → 移入 `%rdi` → 跳 `touch3` 即可稳定通关。
> - **用汇编器生成 Level 2 Shellcode**：把 `movq $0x59b997fa, %rdi; pushq $0x4017ec; ret` 写入 `exploit.s`，执行 `gcc -c exploit.s && objdump -d exploit.o` 即可提取出纯净的 13 字节机器码 `48 c7 c7 fa 97 b9 59 68 ec 17 40 00 c3`。

---

## 三、动手实践：分步拆解与可运行实验

为了在不依赖外部二进制靶机的情况下直观体会 ROP 的执行机理，我们用 C++20 编写一个用户态 ROP 虚拟机模拟器，先逐模块拆解核心代码，再拼装运行并反汇编验证。

### 3.1 按功能模块拆解核心代码

#### 模块 A：虚拟 CPU 与 `do_ret`（为什么 `ret` 能串联控制流）

```cpp
struct MiniCPU {
    uint64_t rax = 0;
    uint64_t rdi = 0;              // System V AMD64 ABI 第 1 个函数参数寄存器
    const uint64_t* rsp = nullptr; // ROP 虚拟机的真正“指令指针”：向高地址递增
};

using Gadget = void (*)(MiniCPU&);

inline void do_ret(MiniCPU& cpu) {
    auto next = reinterpret_cast<Gadget>(*cpu.rsp++); // 取栈顶地址，同时 rsp += 8B
    next(cpu);                                        // 移交控制权给下一个 Gadget
}
```

- **为什么这么写**：真实 CPU 执行 `ret` 时做两件事——从 `[%rsp]` 读出返回地址送进 `%rip`，再把 `%rsp` 加 8。这里用 `*cpu.rsp++` 精准还原了“取地址 + 栈指针推进 8 字节”的原子动作。
- **不这么写会怎样**：如果忘记 `rsp++`，`ret` 就会永远卡在同一个栈槽无限递归自己，直到真栈溢出崩溃。

#### 模块 B：Gadget 片段（数据与控制流交替推进）

```cpp
void gadget_pop_rax(MiniCPU& cpu) {
    cpu.rax = *cpu.rsp++; // 吃掉紧跟在 Gadget 1 地址后面的数据载荷 (cookie)
    std::cout << "  -> [Gadget 1] pop %rax  => rax = 0x" << std::hex << cpu.rax << std::dec << "\n";
    do_ret(cpu);          // 再次触发 ret，跳往下一个 Gadget
}

void gadget_mov_rax_rdi(MiniCPU& cpu) {
    cpu.rdi = cpu.rax;    // 把参数搬运到 %rdi
    std::cout << "  -> [Gadget 2] mov %rax, %rdi => rdi = 0x" << std::hex << cpu.rdi << std::dec << "\n";
    do_ret(cpu);          // 触发 ret，跳往目标函数 touch2
}
```

- **为什么这么写**：`gadget_pop_rax` 消耗掉 1 个数据槽后，末尾紧跟着 `do_ret(cpu)`，所以它前后一共让 `%rsp` 推进了 `16` 字节（8B 数据 + 8B 下一个 Gadget 地址）。
- **不这么写会怎样**：真实 Gadget 末尾若没有 `ret`（`0xc3`），执行完 `pop %rax` 后 CPU 会顺着 `.text` 继续往下执行无关代码，整条 ROP 链就会当场脱轨。

#### 模块 C：小端序 Hex 编码器与坏字符检查

```cpp
void print_le64(const char* label, uint64_t val) {
    std::cout << std::left << std::setw(14) << label << ": ";
    for (int i = 0; i < 8; ++i) {
        std::cout << std::hex << std::setw(2) << std::setfill('0')
                  << ((val >> (i * 8)) & 0xFF) << " "; // 从低位字节到高位字节依次提取
    }
    std::cout << std::dec << std::setfill(' ') << "\n";
}
```

- **为什么这么写**：x86-64 是小端序架构，数字的低字节存放在内存的低地址处，因此输入给 `hex2raw` 的字节序列必须把 64 位地址每两字符一组倒过来写。
- **不这么写会怎样**：如果按人类阅读顺序正着写 `00 00 00 00 00 40 17 ec`，CPU 读进 `%rip` 会变成 `0xec17400000000000`，立刻跳到非法内核地址触发段错误。

#### 模块 D：伪造栈帧 `rop_stack` 组装

```cpp
std::vector<uint64_t> rop_stack = {
    reinterpret_cast<uint64_t>(&gadget_pop_rax),      // 槽位 0: getbuf 的返回地址
    0x59b997faULL,                                    // 槽位 1: 数据载荷 cookie (被 pop 消费)
    reinterpret_cast<uint64_t>(&gadget_mov_rax_rdi),  // 槽位 2: Gadget 1 ret 后跳到这里
    reinterpret_cast<uint64_t>(&touch2_target)        // 槽位 3: Gadget 2 ret 后跳往 touch2
};
```

- **布局铁律**：`pop` 类 Gadget 后面必须紧跟它要弹出的**数据**，随后才能放下一个 Gadget 的**地址**；多一个或少一个 8B 槽位都会导致 `%rsp` 错位。

### 3.2 分步动手实验（命令逐条拆解）

#### 步骤 1：创建并进入本课实验目录

```bash
mkdir -p ~/cs-lab/lab-03 && cd ~/cs-lab/lab-03
```

- **参数与符号逐个解释**：
  - `mkdir`：创建目录的命令。
  - `-p`：如果父目录 `~/cs-lab` 不存在就一并递归创建，且目录已存在时不报错。
  - `~`：当前用户的主目录路径（如 `/home/alice`）。
  - `&&`：逻辑与连接符，只有前一条创建目录命令成功（退出码为 0）时，才执行后面的 `cd`。
  - `cd ~/cs-lab/lab-03`：切换当前终端工作目录到新建的实验文件夹。
- **预期输出**：命令成功执行后无屏幕输出，终端提示符左侧的路径会变成 `~/cs-lab/lab-03`。

#### 步骤 2：写入完整可编译源码 `lab03_rop_sim.cpp`

这一步我们把上面拆解的 4 个模块拼装成完整程序，通过终端重定向写入 `lab03_rop_sim.cpp`：

```bash
cat << 'EOF' > lab03_rop_sim.cpp
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <vector>

struct MiniCPU {
    uint64_t rax = 0;
    uint64_t rdi = 0;
    const uint64_t* rsp = nullptr;
};

using Gadget = void (*)(MiniCPU&);

inline void do_ret(MiniCPU& cpu) {
    auto next = reinterpret_cast<Gadget>(*cpu.rsp++);
    next(cpu);
}

void touch2_target(MiniCPU& cpu) {
    constexpr uint64_t EXPECTED_COOKIE = 0x59b997faULL;
    std::cout << "[touch2] Entered with %rdi = 0x" << std::hex << cpu.rdi << std::dec << "\n";
    if (cpu.rdi == EXPECTED_COOKIE) {
        std::cout << "[PASS] Level 4 ROP chain succeeded! NX & ASLR bypassed conceptually.\n";
    }
}

void gadget_pop_rax(MiniCPU& cpu) {
    cpu.rax = *cpu.rsp++;
    std::cout << "  -> [Gadget 1] pop %rax  => rax = 0x" << std::hex << cpu.rax << std::dec << "\n";
    do_ret(cpu);
}

void gadget_mov_rax_rdi(MiniCPU& cpu) {
    cpu.rdi = cpu.rax;
    std::cout << "  -> [Gadget 2] mov %rax, %rdi => rdi = 0x" << std::hex << cpu.rdi << std::dec << "\n";
    do_ret(cpu);
}

void print_le64(const char* label, uint64_t val) {
    std::cout << std::left << std::setw(14) << label << ": ";
    for (int i = 0; i < 8; ++i) {
        std::cout << std::hex << std::setw(2) << std::setfill('0')
                  << ((val >> (i * 8)) & 0xFF) << " ";
    }
    std::cout << std::dec << std::setfill(' ') << "\n";
}

int main() {
    std::vector<uint64_t> rop_stack = {
        reinterpret_cast<uint64_t>(&gadget_pop_rax),
        0x59b997faULL,
        reinterpret_cast<uint64_t>(&gadget_mov_rax_rdi),
        reinterpret_cast<uint64_t>(&touch2_target)
    };

    std::cout << "=== Simulating Attack Lab Level 4 ROP Chain ===\n";
    MiniCPU cpu{};
    cpu.rsp = rop_stack.data();
    do_ret(cpu);

    std::cout << "\n=== Little-Endian Byte Encoding (for hex2raw) ===\n";
    print_le64("touch2_addr", 0x00000000004017ecULL);
    print_le64("cookie_val",  0x0000000059b997faULL);
    return 0;
}
EOF
```

- **参数与符号逐个解释**：
  - `cat`：从标准输入读取内容并原样输出。
  - `<< 'EOF'`：Here-Document 语法，表示把接下来直到单独一行 `EOF` 之间的文本都作为输入；`EOF` 加单引号可以防止里面的 `$` 或反斜杠被 Shell 提前展开。
  - `> lab03_rop_sim.cpp`：输出重定向，把内容覆盖写入 `lab03_rop_sim.cpp` 文件中。
- **预期输出**：终端无报错输出，当前目录下会生成 `lab03_rop_sim.cpp` 文件。

#### 步骤 3：编译模拟器程序

```bash
g++ -std=c++20 -O2 -Wall -Wextra lab03_rop_sim.cpp -o lab03
```

- **参数与符号逐个解释**：
  - `g++`：GNU C++ 编译器。
  - `-std=c++20`：按 C++20 语言标准编译代码。
  - `-O2`：开启二级优化（还会让尾调用更贴近跳转行为，同时不牺牲调试可读性）。
  - `-Wall`：打开所有常见编译器警告（如未使用变量、有符号无符号混用等）。
  - `-Wextra`：打开额外严格警告，尽早暴露隐蔽 Bug。
  - `lab03_rop_sim.cpp`：待编译的源文件。
  - `-o lab03`：指定输出的可执行文件名为 `lab03`（不加 `-o` 默认会生成 `a.out`）。
- **预期输出**：无任何警告或错误信息，说明编译 100% 通过。

#### 步骤 4：运行模拟器并解读输出

```bash
./lab03
```

- **参数与符号逐个解释**：
  - `./`：明确告诉 Shell 从**当前目录**寻找可执行文件（Linux 默认不会在当前目录搜索命令）。
  - `lab03`：上一步编译生成的可执行程序。
- **预期输出与关键字段解读**：

```text
=== Simulating Attack Lab Level 4 ROP Chain ===
  -> [Gadget 1] pop %rax  => rax = 0x59b997fa
  -> [Gadget 2] mov %rax, %rdi => rdi = 0x59b997fa
[touch2] Entered with %rdi = 0x59b997fa
[PASS] Level 4 ROP chain succeeded! NX & ASLR bypassed conceptually.

=== Little-Endian Byte Encoding (for hex2raw) ===
touch2_addr   : ec 17 40 00 00 00 00 00 
cookie_val    : fa 97 b9 59 00 00 00 00 
```

- **关键字段怎么看**：前 4 行证明两条 Gadget 通过 `%rsp` 接力成功把 `cookie` 送进了参数寄存器 `%rdi` 并通过 `touch2` 验证；最后两行展示 `0x4017ec` 在 x86-64 栈上必须写成低字节在前的 `ec 17 40 00 00 00 00 00`。

#### 步骤 5：用 `objdump` 反汇编观察二进制字节与 `ret`（选做验证）

在真实的 Attack Lab 中，你就是靠下面这条命令在目标程序里“翻找”现成 Gadget 的：

```bash
objdump -d -M intel lab03 | grep -B 2 -A 2 -w "ret" | head -n 18
```

- **参数与符号逐个解释**：
  - `objdump`：GNU 二进制目标文件分析工具。
  - `-d`：反汇编（disassemble）可执行代码段中的机器指令。
  - `-M intel`：使用 Intel 汇编语法（目的操作数在左，无 `%` 前缀，也可去掉看默认 AT&T 语法）。
  - `|`：管道符，把左侧 `objdump` 的输出传给右侧 `grep` 过滤。
  - `grep -B 2 -A 2 -w "ret"`：搜索整词（`-w`）匹配的 `ret` 指令，并把每处匹配前 2 行（`-B 2`）和后 2 行（`-A 2`）一并打印出来，方便直接看到 `ret` 前面的 1~2 条前置指令。
  - `head -n 18`：只截取前 18 行输出预览，防止刷屏。
- **预期输出与解读**：你会看到每条指令左边是十六进制地址，中间是机器码字节（比如 `c3` 就是 `ret`），右边是汇编助记符；如果在真实 `rtarget` 的机器码字节列中看到 `58 c3`，就代表这里藏着一个 `pop %rax; ret` Gadget。

### 3.3 改一行对照小实验

- **实验 A（体会 ROP 链对 8B 对齐的绝对敏感性）**：在 `rop_stack` 的第 2 个元素 `0x59b997faULL` 和第 3 个元素 `&gadget_mov_rax_rdi` 之间，多插入一个脏数据 `0xdeadbeefULL` 再编译运行。你会发现 `gadget_pop_rax` 的 `ret` 直接把 `0xdeadbeef` 当函数指针跳转，程序立刻触发段错误崩溃——直观验证栈槽错位 1 格就会全盘崩溃。
- **实验 B（用 `print_le64` 排查 `Gets` 坏字符）**：在 `main()` 末尾新增一行 `print_le64("bad_gadget", 0x401a0aULL);` 并重新运行。你会看到最低字节显示为 **`0a`**（即 ASCII 换行符 `\n`）；在真实 `Gets()` 输入中，一旦字节流里出现 `0a`，`Gets()` 会误以为一行结束而提前截断 Payload！

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：以为开了系统级 ASLR + NX，不加 `-fPIE -pie` 也安全

即使操作系统开启了 NX 和 ASLR，只要主程序编译时没开 PIE，主程序的 `.text` 代码段依然固定加载在 `0x400000` 附近，攻击者仍能稳定搜刮 Gadget 构造 ROP 链。

```diff
- # ❌ 错误: 缺 Canary、缺 PIE、缺 Full RELRO，主程序代码段地址固定，易被 ROP 击穿
- gcc -O2 server.c -o server
+ # ✅ 正确: 编译器 + 链接器 + 硬件 CFI 全栈纵深加固
+ gcc -O2 -fstack-protector-strong -fPIE -pie -Wl,-z,relro,-z,now -fcf-protection=full server.c -o server
```

### 4.2 踩坑 2：Level 3 把 Cookie 字符串放在 `buf[0..39]` 内被 `hexmatch` 踩碎

`touch3` 调用 `hexmatch` 时会向低地址压栈并分配局部变量，正好覆盖掉 `getbuf` 原先的 `buf[0..39]`，把藏在里面的字符串改写得面目全非。

```diff
- # ❌ 错误 (Level 3): [Shellcode + "59b997fa\0" + Pad] + [&buf] -> 字符串会被 hexmatch 覆写
+ # ✅ 正确 (Level 3): [Shellcode + Pad (40B)] + [&buf (8B)] + ["59b997fa\0"] -> 放高地址安全区
```

### 4.3 踩坑 3：挑选或构造的 Gadget 地址里包含字节 `0x0a`

`Gets()` 以 `\n`（`0x0a`）作为行结束标志。若某个错位找出的 Gadget 地址正好以 `0a` 结尾（如 `0x401a0a`），小端序编码后 `0a` 会成为第一个字节，`Gets()` 读到此处立即停止，后面的 ROP 链全部丢失。挑 Gadget 时一旦发现地址字节含 `0a`，必须果断放弃，改换同功能但地址不含 `0a` 的备用 Gadget。

---

## 五、自测与面试追问

1. **防御三件套**：一句话区分 Stack Canary、NX（DEP）、ASLR 分别防什么？为什么 ROP 能绕过 NX？
2. **终极硬件防线**：现代 CPU 的 **Intel CET Shadow Stack（影子栈）** 如何从芯片层终结 ROP？
3. **高频面试追问**：Attack Lab Level 5 在开启 ASLR 的情况下，为什么依然能精准把栈上字符串指针传给 `touch3`？
---

> [!tip]- 💡 点击查看解析
> 1. **分工**：Canary 防“返回地址被溢出悄然覆盖”；NX 防“把栈/堆等数据页当成机器码取指执行”；ASLR 防“硬编码绝对地址跳转”。
>    - **ROP 绕过 NX 原理**：NX 按内存页权限拦截非 `X` 页的执行；而 ROP 栈上不放机器码，只放指向合法 `R-X` `.text` 代码段里以 `ret` 结尾片段的地址指针，借刀杀人完全合规地绕开了 NX。
> 2. CPU 在受页表隔离保护的区域单独维护一条普通 `mov` 指令绝对无法修改的影子栈。
>    - 每次 `call` 会同时把真返回地址压入普通栈与影子栈；每次 `ret` 硬件强行比对两份地址——**哪怕只差 1 bit，CPU 立刻触发 `#CP` 控制保护异常杀掉进程**，彻底封死普通栈篡改。
> 3. 虽然每次运行栈的绝对基址会随机变化，但从执行 `mov %rsp, %rax` 那一刻的栈顶指针，到紧跟在 ROP 链末尾的字符串之间的**相对字节偏移量**是固定常数。
>    - 攻击者只需用 ROP 链读取实时 `%rsp` 再加上固定偏移量，就能在全随机 ASLR 环境下算出运行时准确地址。

---

## 六、本课通关打卡

- [ ] 能清晰区分 CTARGET（代码注入）与 RTARGET（ROP 链）的 Payload 结构，以及 x86-64 变长指令错位解码原理。
- [ ] 已分步运行 `lab03_rop_sim.cpp` 并用 `objdump -d -M intel` 查看反汇编，理解 `%rsp` 如何驱动 ROP 链及 `0x0a` 坏字符限制。
- [ ] 掌握现代 C/C++ 纵深加固选项（Canary + NX + ASLR/PIE + Full RELRO + Intel CET）的各自防线。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[LAB-02_Bomb_Lab汇编逆向拆弹实战]]
- **下一课**：[[LAB-04_Cache_Lab手写LRU与矩阵分块]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

---
id: CSAPP-04
title: 函数调用栈帧、System V ABI 与缓冲区溢出
aliases:
  - CSAPP-04
  - 函数调用栈帧
  - ABI与缓冲区溢出
module: 04_深入理解计算机系统/01_核心原理篇
source_books:
  - "《深入理解计算机系统》(CS:APP 3rd Ed.) 第3章 §3.7 & §3.10"
  - "System V Application Binary Interface AMD64 Architecture Processor Supplement"
prerequisites:
  - "[[CSAPP-03_x86-64寄存器寻址与Godbolt汇编对照]]"
status: todo
estimated_minutes: 50
tags:
  - csapp
  - stack-frame
  - abi
  - buffer-overflow
  - security
---

# CSAPP-04：函数调用栈帧、System V ABI 与缓冲区溢出

> [!abstract] 🧭 本课定位
> 学完本课，你能看懂函数调用时栈指针的精确坐标，理解 `%rsp` 为何必须 16 字节对齐、哪些寄存器归谁保存，并掌握栈溢出攻击与现代防御机制。
> - **上一课**：[[CSAPP-03_x86-64寄存器寻址与Godbolt汇编对照]] ｜ **下一课**：[[CSAPP-05_CPU五级流水线分支预测与SIMD]]
> - **跨学科联动**：[[LAB-03_Attack_Lab栈溢出与ROP编程]] · [[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]] · [[CPP-01_C++20环境搭建与首程序解剖]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

如果把 CPU 执行函数比作做数学题，寄存器就像手边的 16 支笔，数量有限；当函数 A 调用函数 B、B 又递归调用自己时，立刻会遇到三个致命痛点：

- **痛点 1：没有隔离工作区，递归和多层调用会互相覆盖**。若所有函数共用固定的全局内存存局部变量与返回地址，B 一运行就会把 A 的数据和“回家路条”抹掉。
- **痛点 2：没有统一二进制规则，不同模块无法互调**。C++ 业务代码、C 标准库和第三方 `.so` 必须事先约定“前几个参数放哪、谁负责备份寄存器”，否则互相踩坏数据。
- **痛点 3：数组写入方向与栈生长方向迎面相撞**。栈向低地址扩张，而字符串或数组从 `buf[0]` 向高地址写入，一旦写超就会精准踩穿保存的返回地址。

为此，现代 x86-64 Linux 系统用三套设计协同解决上述问题：

- **栈帧（Stack Frame）**：每次函数调用只需把栈顶指针 `%rsp` 往下挪（向低地址减），就 $O(1)$ 划出一块私有工作区；返回时往上加即瞬间回收，零内存碎片。
- **System V AMD64 ABI**：充当跨模块二进制“交通规则”，明确传参寄存器顺序、Caller/Callee 保存责任划分以及 16 字节栈对齐要求。
- **明确边界**：Linux 默认线程栈上限仅 **8 MB**（可通过 `ulimit -s` 查看），超大缓冲区或生命周期逃逸出当前函数的对象必须改用堆分配。

> [!summary] ⚡ 核心结论
> 1. **`call` 与 `ret` 配对切换控制流**：`call` 先将下一条指令地址（返回地址）压入栈顶再跳转；`ret` 从栈顶弹出返回地址装入 `%rip`。
> 2. **传参与 16 字节对齐铁律**：前 6 个整型 指针参数依次走 `%rdi, %rsi, %rdx, %rcx, %r8, %r9`，第 7 个起倒序压栈；`call` 执行前 `%rsp` 必须 16 字节对齐。
> 3. **寄存器保存责任二分**：`%rbx, %rbp, %r12–%r15` 归被调用者保存（Callee-Saved），子函数要用就必须先压栈、返回前恢复；其余临时寄存器归调用者保存。
> 4. **现代栈安全三板斧**：Stack Canary（金丝雀防写穿）、NX（栈页不可执行）、ASLR（地址随机化）。

---

## 二、核心原理分步讲透

### 2.1 函数调用与返回的完整生命周期

一次普通函数调用从准备参数到安全返回，硬件与编译器生成的汇编代码会严格按下面 6 个阶段配合：

```mermaid
sequenceDiagram
    participant Caller as "调用者 (Caller)"
    participant Stack as "运行时栈 (高地址到低地址)"
    participant Callee as "被调用者 (Callee)"
    Caller->>Caller: "1. 装填前 6 个参数到 rdi..r9，第 7+ 个压栈"
    Caller->>Stack: "2. 执行 call：压入返回地址 %rip (%rsp -= 8)"
    Caller->>Callee: "3. 跳转到 Callee 入口"
    Callee->>Stack: "4. Prologue：push %rbp 并保存 Callee-Saved 寄存器"
    Callee->>Stack: "5. sub $N, %rsp 分配局部变量并埋入 Canary"
    Callee->>Callee: "6. 执行函数体，返回值写入 %rax"
    Callee->>Stack: "7. Epilogue：校验 Canary，恢复寄存器与 %rsp"
    Callee->>Caller: "8. 执行 ret：弹出返回地址到 %rip"
```

1. **备参对齐**：Caller 把前 6 个整型参数装入寄存器；若有第 7+ 个参数，则从右到左倒序压栈，并保证 `call` 前 `%rsp` 是 16 的倍数。
2. **压入路条**：`call` 指令由 CPU 硬件原子完成两件事——把下一条指令地址压入栈顶（`%rsp -= 8`），然后修改 `%rip` 跳入 Callee。
3. **序言建帧（Prologue）**：Callee 先 `push %rbp` 保存上一层的帧底坐标，再把需要的 Callee-Saved 寄存器备份入栈，最后 `sub $N, %rsp` 划出局部空间并写入 Canary。
4. **尾声拆帧（Epilogue）**：函数算完把返回值放进 `%rax` 后，先比对 Canary 是否被篡改，再恢复保存过的寄存器和 `%rsp`，最后执行 `ret` 回到 Caller。

### 2.2 栈帧内存坐标：为什么溢出能劫持控制流？

把内存从高地址到低地址画成竖直坐标，就能一眼看清“数组向上写、返回地址在头顶”的危险布局：

```mermaid
flowchart TD
    subgraph Stack["x86-64 运行时栈帧布局 (上为高地址 -> 下为低地址，栈向下生长)"]
        direction TB
        S1["Caller 栈帧 + 第 7/8 个栈传参 (%rbp + 16, %rbp + 24)"] --> S2["Return Address 返回地址 (8B, %rbp + 8 — 溢出劫持终极目标)"]
        S2 --> S3["Saved %rbp 与 Callee-Saved 寄存器备份 (%rbp 基准坐标)"]
        S3 --> S4["Stack Canary 金丝雀随机值 (8B, 来自 %fs:0x28 — 被改写则立即 abort)"]
        S4 --> S5["Local Buffer: char buf (越界写时反方向往高地址踩穿上面!)"]
        S5 --> S6["Red Zone 红区 (%rsp 下方 128B, 用户态叶子函数免调 %rsp 临时区)"]
    end
    S5 -.->|"strcpy 越界向高地址覆盖"| S2
```

因为第 7、8 个参数是**从右到左倒序压栈**，压栈过程中栈往低地址走，所以最终在内存里从低到高排成正序：`Arg 7` 在 `%rbp + 16`，`Arg 8` 在 `%rbp + 24`，方便可变参数宏 `va_list` 按地址递增扫描。

局部缓冲 `buf[16]` 位于比 Canary 和 `Return Address` 更低的地址；一旦 `strcpy` 不检查长度，多出来的字节就会沿着地址升高方向一路覆写 `Canary`、`Saved %rbp` 直到 `Return Address`。

### 2.3 System V AMD64 ABI 寄存器职责与 16 字节对齐铁律

| 寄存器 | 核心角色 | 保存责任方 | 工程关联 |
| :--- | :--- | :--- | :--- |
| `%rax` | 返回值（64-bit） | Caller-Saved | 128-bit 返回值用 `%rdx:%rax` |
| `%rdi, %rsi, %rdx, %rcx, %r8, %r9` | 第 1–6 个整型 指针参数 | Caller-Saved | 浮点参数独立走 `%xmm0`–`%xmm7` |
| `%r10, %r11` | 临时寄存器 | Caller-Saved | `syscall` 会破坏 `%rcx` 和 `%r11` |
| `%rbx, %rbp, %r12–%r15` | 跨调用持久变量 | **Callee-Saved** | 有栈协程切换只需保存这 6 个 + `%rsp` + `%rip` |
| `%rsp` | 栈顶指针 | **Callee-Saved** | `call` 前必须 16 字节对齐（满足 SSE `movaps`） |

**为什么划分 Caller-Saved 与 Callee-Saved？**

- 如果函数内部不再调别人（叶子函数），它大可放肆使用 Caller-Saved 寄存器，全程免压栈、零额外访存。
- 如果函数要跨多次子调用保留一个循环计数器，编译器就会把它放进 Callee-Saved 寄存器，只由需要复用该寄存器的子函数负责备份恢复。

**为什么 `call` 前 `%rsp` 必须 16 字节对齐？**

- `printf` 等标准库函数入口常直接用 SSE 指令 `movaps` 将 `%xmm0–%xmm7` 存入栈中，该指令在硬件层面要求内存地址必须能被 16 整除，否则直接触发 `#GP` 崩溃。
- `call` 执行前若满足 `%rsp % 16 == 0`，压入 8 字节返回地址进入函数入口时恰好变成 `%rsp % 16 == 8`；紧接着函数头一句 `pushq %rbp` 再减 8，栈指针立刻重新对齐到 16 字节边界。

### 2.4 现代栈安全防御三板斧

1. **Stack Canary（金丝雀值）**：函数入口从线程局部存储 `%fs:0x28` 读取一个随机 64 位值（最低字节常为 `0x00` 以阻断字符串越界读泄漏），垫在局部数组与返回地址之间；函数返回前校验该值是否被改写，一旦不等立即跳向 `__stack_chk_fail` 终止进程。
2. **NX（No-Execute，不可执行栈）**：操作系统通过页表 `NX` 位把栈区标记为 `RW-`（可读可写但不可执行），即使攻击者把恶意机器码写进 `buf`，跳转到栈地址也会在取指阶段被硬件拦截报 `SIGSEGV`。
3. **ASLR（地址空间布局随机化）**：每次启动程序时，内核随机打乱栈基址、堆基址和 `libc.so` 映射基址，使攻击者无法写死目标跳转地址。

> [!note]- 🔎 进阶拓展：Canary 汇编指令与内核 `-mno-red-zone` 细节
> - **GCC `-fstack-protector-strong` 典型汇编**：
>   ```asm
>   movq    %fs:40, %rax        ; 从 TLS 偏移 0x28(40) 读取随机 Canary
>   movq    %rax, 24(%rsp)      ; 放在局部数组与返回地址之间
>   ; ... 执行业务逻辑 ...
>   movq    24(%rsp), %rax
>   subq    %fs:40, %rax        ; 异或或相减校验是否被写穿
>   jne     __stack_chk_fail@PLT
>   ```
> - **128B Red Zone 与内核编译选项**：Linux 用户态 ABI 允许叶子函数在 `%rsp` 下方 128 字节临时存数据而免去调整 `%rsp`；但内核发生硬件中断时 CPU 会直接向当前 `%rsp` 下方压入中断现场，因此编译内核和驱动必须加 `-mno-red-zone`。

---

## 本章用到的头文件、系统调用与命令参数拆解

> 基础接口与命令参数可参阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `uintptr_t` `uint8_t`（`<cstdint>`）

`uintptr_t` 可无损存放对象指针转成的无符号整数，用于字节差值与取模对齐检查（C++11，跨平台）。不能直接对指针做 `% 16`，必须先 `reinterpret_cast<uintptr_t>(ptr)`。

### `std::strcpy` 与 `std::snprintf`（`<cstring>` `<cstdio>`）

- `std::strcpy(dst, src)`：复制到 `'\0'` 为止，**不检查容量**（实验 2 刻意演示栈溢出；生产禁用）。
- `std::snprintf(buf, n, fmt, ...)`：最多写 `n-1` 字节并保证 `'\0'` 结尾，返回应写长度，编码错返回负值。格式化字符串务必固定为 `"%s"` `"%.*s"`，避免格式化漏洞。

### `std::string_view` `std::to_string`（`<string_view>` `<string>`）

`string_view`（C++17）是零拷贝只读切片，`to_string`（C++11）按值构造 `std::string`。严禁返回局部 `char buf[32]` 的指针或指向已销毁临时 `string` 的 `string_view`。

### 栈帧与对齐相关内建及关键字

- `__builtin_frame_address(0)`：返回当前栈帧基址指针 `%rbp`（GCC Clang 内建，实验需配 `-fno-omit-frame-pointer`）。
- `__builtin_return_address(0)`：返回当前函数的返回地址（非 0 层级优化后易崩）。
- `alignas(16)`：强制按 16 字节边界对齐（C++11，对齐值须为 2 的幂）。
- `volatile`：阻止把 `local_var` 优化进寄存器；**不是**线程同步原语。

### `std::exit` `abort` 与 `std::cout`

栈金丝雀校验失败时由 `__stack_chk_fail` 触发异常中止（`SIGABRT`），与 `_exit` 的区别见 [[CSAPP-08_异常控制流中断进程与Linux信号安全]]。用 `std::cout` 打印 `uint8_t*` 地址时先转 `static_cast<const void*>`，避免被当成 C 字符串输出。

### 本章编译与安全选项

- `mkdir -p ~/cs-lab/csapp-04 && cd ~/cs-lab/csapp-04`：创建目录，成功后进入。
- `g++ -std=c++20 -O1 -g -fno-omit-frame-pointer -fstack-protector-strong src.cpp -o out`：`-O1` 避免激进尾递归消除；`-g` 保留调试符号；`-fno-omit-frame-pointer` 保留 `%rbp` 链表；`-fstack-protector-strong` 插入 Stack Canary 守卫。
- 管道 `objdump -d -C exp2` + `grep -A 25 "<copy_name"`：定位 `%fs:0x28` 金丝雀校验与 `__stack_chk_fail@plt`。
- `ulimit -s`：查看设置进程默认线程栈上限（Linux 通常 `8192` KB）。
- `-mno-red-zone`：编译内核驱动时禁用 `%rsp` 下方 128B 红区。
- `-D_FORTIFY_SOURCE=2 -Wl,-z,relro,-z,now`：增强边界检查并开启 Full RELRO 只读 GOT。

---

## 三、动手实践：分步拆解与可运行实验

### 步骤 0：建立本地实验目录

在终端执行下面这条命令创建并进入实验目录：

```bash
mkdir -p ~/cs-lab/csapp-04 && cd ~/cs-lab/csapp-04
```

- **命令与符号解释**：`mkdir -p` 递归创建多级目录（已存在不报错）；`&&` 表示前一条命令成功后再执行后面的 `cd` 切换工作目录。

---

### 实验 1：观察栈帧生长方向与 ABI 参数落点

本实验用不到 30 行的最小程序，亲眼验证“栈向低地址生长”以及“第 7、8 个参数通过栈传递且位于 `%rbp` 之上”。

#### 步骤 1：编写 `exp1_frame_args.cpp`

在 `~/cs-lab/csapp-04` 下新建 `exp1_frame_args.cpp`：

```cpp
#include <cstdint>  // uintptr_t: 无损存放虚拟内存地址
#include <iostream>

// 禁止内联，确保每次调用都执行完整的 call / push %rbp / ret
__attribute__((noinline))
void inspect_frame(int depth, long a1, long a2, long a3,
                   long a4, long a5, long a6, long a7, long a8) {
    // volatile 防止编译器把变量放进寄存器而不落栈
    volatile long local_var = depth;

    std::cout << "[Depth " << depth << "] %rbp=" << __builtin_frame_address(0)
              << " | &local=" << static_cast<const void*>(const_cast<long*>(&local_var))
              << " | ret=" << __builtin_return_address(0) << "\n";

    if (depth == 1) {
        // depth..a5 占满 rdi..r9 共 6 个寄存器；a6, a7, a8 必走栈传参
        std::cout << "  -> Stack args: &a6=" << &a6 << ", &a7=" << &a7 << ", &a8=" << &a8
                  << " (&a8 - &a7 = "
                  << (reinterpret_cast<uintptr_t>(&a8) - reinterpret_cast<uintptr_t>(&a7))
                  << " bytes)\n";
        inspect_frame(2, a1, a2, a3, a4, a5, a6, a7, a8);
    }
}

int main() {
    inspect_frame(1, 10, 20, 30, 40, 50, 60, 70, 80);
    return 0;
}
```

#### 步骤 2：编译生成可执行文件 `exp1`

```bash
g++ -std=c++20 -O1 -fno-omit-frame-pointer exp1_frame_args.cpp -o exp1
```

- **参数逐个解释**：
  - `-std=c++20`：启用 C++20 语言标准。
  - `-O1`：开启基础优化（既剔除调试冗余代码，又避免默认 `-O2` 直接做尾递归消除把第 2 层栈帧吃掉）。
  - `-fno-omit-frame-pointer`：强制保留 `%rbp` 作为帧指针，使 `__builtin_frame_address(0)` 能读到真实栈帧基准地址。
  - `-o exp1`：指定输出可执行文件名为 `exp1`。

#### 步骤 3：运行并解读关键输出

```bash
./exp1
```

预期输出（地址每次因 ASLR 变化，但相对差值与大小关系恒定）：

```text
[Depth 1] %rbp=0x7ffdc8a1b430 | &local=0x7ffdc8a1b420 | ret=0x55a8f2001362
  -> Stack args: &a6=0x7ffdc8a1b440, &a7=0x7ffdc8a1b448, &a8=0x7ffdc8a1b450 (&a8 - &a7 = 8 bytes)
[Depth 2] %rbp=0x7ffdc8a1b3d0 | &local=0x7ffdc8a1b3c0 | ret=0x55a8f20012ea
```

- **怎么看输出**：
  - `Depth 2` 的 `%rbp`（`...b3d0`）比 `Depth 1`（`...b430`）小了 `0x60`（96 字节），证明栈确实**向低地址生长**。
  - `&local` 比当前 `%rbp` 小 `0x10`（16 字节），说明局部变量在帧指针下方。
  - `&a6`、`&a7`、`&a8` 依次比 `Depth 1` 的 `%rbp` 高 `16`、`24`、`32` 字节，且相邻间隔恒为 `8` 字节，印证“第 7+ 参数在 `%rbp + 16` 起正序排列”。

#### 步骤 4：改编译参数验证尾递归优化（TCO）

```bash
g++ -std=c++20 -O2 -fno-omit-frame-pointer exp1_frame_args.cpp -o exp1_o2
```

- **命令解释**：把 `-O1` 换成 `-O2` 重新编译为 `exp1_o2`，随后运行 `./exp1_o2`。
- **预期现象**：由于 `inspect_frame(2, ...)` 位于函数最后一步，`-O2` 会把 `call` 改成 `jmp` 复用当前栈帧，你会看到 `Depth 1` 与 `Depth 2` 的 `%rbp` 几乎相同甚至完全一致。

---

### 实验 2：验证 16 字节对齐与 Stack Canary 金丝雀保护

本实验带你用反汇编工具亲眼看到编译器插入的 Canary 汇编指令，并安全触发一次越界保护拦截。

#### 步骤 1：编写 `exp2_canary_demo.cpp`

在 `~/cs-lab/csapp-04` 下新建 `exp2_canary_demo.cpp`：

```cpp
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <iostream>

// 故意不使用安全边界检查，以演示 -fstack-protector-strong 的底层拦截效果
__attribute__((noinline))
void copy_name(const char* src) {
    char buf[16];
    std::strcpy(buf, src);
    std::cout << "Copied name: " << buf << "\n";
}

int main(int argc, char** argv) {
    alignas(16) uint8_t simd_buf[16]{};
    std::cout << "simd_buf addr=" << static_cast<const void*>(simd_buf)
              << " (mod 16 == " << (reinterpret_cast<uintptr_t>(simd_buf) % 16) << ")\n";

    const char* input = (argc > 1) ? argv[1] : "Alice";
    copy_name(input);
    return 0;
}
```

#### 步骤 2：开启栈保护编译 `exp2`

```bash
g++ -std=c++20 -O1 -g -fstack-protector-strong exp2_canary_demo.cpp -o exp2
```

- **参数逐个解释**：
  - `-g`：保留调试符号，方便反汇编工具关联函数名。
  - `-fstack-protector-strong`：现代发行版默认策略，只要函数包含局部数组（如 `char buf[16]`）或取栈地址，就在函数出入口自动插入 Stack Canary 校验。

#### 步骤 3：反汇编查找 Canary 校验指令

```bash
objdump -d -C exp2 | grep -A 25 "<copy_name"
```

- **参数与符号解释**：
  - `objdump -d`：对可执行文件 `.text` 代码段进行反汇编。
  - `-C`：自动对 C++ 修饰符号做 Demangle（把 `_Z9copy_namePKc` 还原成 `copy_name(char const*)`）。
  - `| grep -A 25 "<copy_name"`：管道过滤出 `<copy_name` 标签及之后紧接着的 25 行汇编。
- **预期输出关键字段怎么看**：在函数开头能看到 `mov %fs:0x28,%rax` 并存入栈槽；在函数返回前能看到 `xor %fs:0x28,%rax`（或 `sub`）以及 `jne ... <__stack_chk_fail@plt>`——这就是金丝雀守卫。

#### 步骤 4：正常输入与超长输入对比测试

先运行正常输入（长度小于 16）：

```bash
./exp2 "Alice"
```

- **预期输出**：打印 `mod 16 == 0` 和 `Copied name: Alice`，程序正常返回 0。

再传入 32 个 `'A'` 模拟缓冲区溢出（仅用于验证保护拦截）：

```bash
./exp2 "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
```

- **预期输出**：终端立刻打印 `*** stack smashing detected ***: terminated` 并以 `Aborted (core dumped)` 退出——证明 Canary 在 `ret` 跳向被污染的返回地址之前，成功拦截了这次栈溢出。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：使用无长度限制 API（`gets` `strcpy` `printf(buf)`）写栈缓冲

```diff
- // ❌ 输入超长直接踩穿 Canary / 返回地址；printf(buf) 还存在格式化字符串读写漏洞
- void handle_user(const char* input) {
-     char buf[64];
-     strcpy(buf, input);
-     printf(buf);
- }
+ // ✅ 使用 std::string_view + snprintf 限制长度，并固定格式串 "%.*s"
+ void handle_user(std::string_view input) {
+     char buf[64];
+     int n = std::snprintf(buf, sizeof(buf), "%.*s",
+                           static_cast<int>(std::min(input.size(), sizeof(buf) - 1)),
+                           input.data());
+     if (n >= 0) std::fputs(buf, stdout);
+ }
```

- **原因**：栈数组向高地址写入，一旦越界就会覆写返回地址；生产编译建议叠加 `-fstack-protector-strong -D_FORTIFY_SOURCE=2 -Wl,-z,relro,-z,now`。

### 4.2 踩坑 2：返回局部栈变量的指针或引用（Dangling Stack Pointer）

```diff
- // ❌ 函数 ret 后 %rsp 回退，下一个函数调用瞬间覆写这块栈内存
- const char* format_id(int id) {
-     char buf[32];
-     std::snprintf(buf, sizeof(buf), "ID-%d", id);
-     return buf;
- }
+ // ✅ 按值返回 std::string（短字符串触发 SSO，连堆都无需分配）
+ std::string format_id(int id) {
+     return "ID-" + std::to_string(id);
+ }
```

- **原因**：栈帧在 `ret` 后逻辑失效，返回栈地址指针或异步任务里 `[&]` 捕获局部变量都会造成严重的 Use-After-Return 悬垂引用。

### 4.3 踩坑 3：内联汇编或裸跳转破坏 `%rsp` 16 字节对齐

```diff
- ; ❌ 函数入口 %rsp%16==8，直接再压 8B 参数就 call printf 导致 %rsp%16==0 错位成 8！
- pushq %rax
- call  printf
+ ; ✅ 确保 call 前栈顶满足 16 字节对齐，必要时用 subq $8, %rsp 补齐
+ subq  $8, %rsp
+ call  printf
+ addq  $8, %rsp
```

- **原因**：`printf`、浮点格式化等函数内部广泛使用要求 16B 对齐的 `movaps` 保存 `%xmm` 寄存器，未对齐在看似正常的函数里直接段错误。

---

## 五、自测与面试追问

1. **协程底层**：如果要手写一个用户态有栈协程切换函数 `ctx_switch(old_ctx, new_ctx)`，最少需要保存哪几个寄存器？
2. **面试高频**：有了 NX（栈不可执行）和 ASLR，栈溢出漏洞还能怎么被利用？
3. **面试高频**：为什么很多线上 C++ 服务在 `-O2` 下还要特意加上 `-fno-omit-frame-pointer`？

> [!tip]- 💡 点击查看解析
> 1. **协程最小寄存器集合**：
>    - `ctx_switch` 以普通函数形式被调用，Caller-Saved 寄存器由编译器在调用前自行保存。
>    - 切换函数只需保存全部 **Callee-Saved 寄存器**（`%rbx, %rbp, %r12–%r15`）+ `%rsp` + 返回地址 `%rip`（共 64 字节左右），切换仅需 10–20 ns。
> 2. **绕过 NX 与 ASLR（ROP 攻击）**：
>    - NX 禁止执行栈上数据，但程序 `.text` 和 `libc.so` 天然可执行。
>    - 攻击者拼接现有代码末尾带 `ret` 的短片段（Gadgets，如 `pop %rdi; ret`），靠 `ret` 链式弹出下一段地址组合出任意系统调用（详见 [[LAB-03_Attack_Lab栈溢出与ROP编程]]）。
>    - 配合格式化字符串或越界读先泄露一个 `libc` 地址，即可推算出 ASLR 基址。
> 3. **线上加 `-fno-omit-frame-pointer` 的原因**：
>    - `-O2` 默认把 `%rbp` 释放当通用寄存器，导致 `perf` 或 eBPF 生成火焰图时只能解析复杂的 DWARF `.eh_frame` 表来回溯栈，CPU 开销高达 5%–10% 且常断链。
>    - 保留 `%rbp` 性能损耗通常 `< 1%`，却能让内核态沿帧指针链表以 $O(1)$ 步进秒级抓取全链路调用栈。

---

## 六、本课通关打卡

- [ ] 能脱稿画出 x86-64 栈帧从高地址到低地址的完整坐标布局（Arg7+ -> RetAddr -> Saved RBP -> Canary -> Local Buf）。
- [ ] 已本地运行 `exp1_frame_args.cpp` 和 `exp2_canary_demo.cpp`，验证栈向低地址生长、第 7/8 参数相距 8 字节及 Canary 拦截效果。
- [ ] 能向他人讲清 Caller-Saved Callee-Saved 划分、16B 对齐原因及 Canary + NX + ASLR + ROP 的攻防关系。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] x86-64 一次完整的函数调用和返回时，`call`、`push %rbp`、`mov %rsp, %rbp` 与 `ret` 各自做了什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`call` 压入返回地址并跳转；序言保存旧栈底并建立新栈底；`ret` 弹出返回地址并跳回调用点继续执行。
> - **原理解释**：调用前 `call func` 等价于“把下一条指令地址（`%rip`）压栈，然后把 `%rip` 设为 `func` 入口”；被调函数序言 `push %rbp` 保存上层帧基址、`mov %rsp, %rbp` 定位当前帧基址，再 `sub` 预留局部变量空间；返回时恢复 `%rsp` 和 `%rbp`，最后 `ret` 弹出返回地址赋给 `%rip`。
> - **常见误区**：以为 `ret` 会自动清理局部变量和保存的 `%rbp`，实际上它只负责把栈顶 8 字节弹进 `%rip`。

### 2. [易混辨析] 调用者保存寄存器（Caller-Saved）与被调用者保存寄存器（Callee-Saved）有什么区别？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：Caller-Saved 在调用别的函数前由调用方自己决定要不要备份（被调函数可随意改）；Callee-Saved 由被调函数负责进门备份、出门原样恢复。
> - **原理解释**：在 x86-64 System V ABI 中，`%rbx` `%rbp` `%r12` 到 `%r15` 是 Callee-Saved，适合存放跨函数调用还要继续用的值；其余如 `%rax` `%rcx` `%rdx` `%rsi` `%rdi` `%r8` 到 `%r11` 是 Caller-Saved，短寿命临时值放这里无需额外压栈。
> - **常见误区**：误以为所有寄存器都要在函数入口全部压栈保存，造成无谓的内存读写开销。

### 3. [基础必答] 什么是栈缓冲区溢出？它为什么能够劫持程序的控制流？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：向栈上的定长数组写入超长数据时，越界字节会向高地址覆写保存的 `%rbp` 和返回地址，在 `ret` 时把 CPU 引向恶意地址。
> - **原理解释**：栈向低地址生长，而数组写入通常向高地址推进，两者方向相反。如果使用不检查长度的函数（如 `<cstdio>` 中已废除的 `gets`，应改用带长度上限的 `fgets` 或 `snprintf`），多出的字节就会覆盖紧邻其上的栈帧管理数据。
> - **常见误区**：以为缓冲区溢出只会改坏某个无关的局部变量值，忽略了返回地址本身就明晃晃地躺在栈帧上方。

### 4. [机制追问] 现代操作系统和编译器提供的 Stack Canary、NX DEP 与 ASLR 三道防线分别防什么？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：Canary 防栈溢出篡改返回地址，NX 防栈上数据被当指令执行，ASLR 防攻击者硬编码跳转目标地址。
> - **原理解释**：Canary 在局部变量和返回地址之间放一个随机金丝雀值，函数返回前校验它是否被改动；NX（不可执行页）利用页表权限位禁止 CPU 取指执行栈和堆；ASLR 在每次启动进程时随机化栈、堆与动态库的加载基址。三者常叠加启用。
> - **常见误区**：以为只要开启了其中一项就彻底免疫漏洞，实际上工程上需要编译参数、OS 内核与安全编码多层配合。

### 5. [机制追问] 为什么 x86-64 ABI 要求在执行 `call` 指令前，栈指针 `%rsp` 必须满足 16 字节对齐？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：为了满足 SSE 等 SIMD 向量指令（如 `movaps`）对 16 字节内存对齐的硬件要求，避免触发段错误或性能退化。
> - **原理解释**：`movaps` 操作未 16 字节对齐的栈地址时会直接触发硬件通用保护异常（Linux 下表现为 `SIGSEGV`）。因此 ABI 规定 `call` 之前 `%rsp % 16 == 0`；执行 `call` 压入 8 字节返回地址后，被调函数入口处恰好满足 `%rsp % 16 == 8`，再 `push %rbp`（8 字节）又回到 16 字节对齐。
> - **常见误区**：手写汇编或协程栈切换时随便分配一块地址赋给 `%rsp`，忘记按 16 字节对齐，结果一调用 `printf` 就崩溃。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CSAPP-03_x86-64寄存器寻址与Godbolt汇编对照]]
- **下一课**：[[CSAPP-05_CPU五级流水线分支预测与SIMD]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

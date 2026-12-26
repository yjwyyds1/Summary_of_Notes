---
id: CSAPP-07
title: ELF 目标文件、符号重定位与 PLT/GOT 动态链接
aliases:
  - CSAPP-07
  - ELF与链接器
  - PLT与GOT延迟绑定
module: 04_深入理解计算机系统/01_核心原理篇
source_books:
  - "《深入理解计算机系统》(CS:APP 3rd Ed.) 第7章 §7.1-§7.13"
  - "俞甲子《程序员的自我修养：链接、装载与库》第3-7章"
prerequisites:
  - "[[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]]"
status: todo
estimated_minutes: 55
tags:
  - csapp
  - elf
  - linker
  - plt-got
  - dynamic-linking
---

# CSAPP-07：ELF 目标文件、符号重定位与 PLT/GOT 动态链接

> [!abstract] 🧭 本课定位
> 学完本课，你能看懂编译链接报错的底层原因，掌握 ELF 节区划分、静态库扫描顺序、PIC 位置无关代码以及 PLT/GOT 延迟绑定的完整跳转链。
> - **上一课**：[[CSAPP-06_Cache_Line组相联映射与局部性优化]] ｜ **下一课**：[[CSAPP-08_异常控制流中断进程与Linux信号安全]]
> - **跨学科联动**：[[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]] · [[ENG-01_编译链接四阶段与nm_objdump符号透视]]

---

## 一、为什么需要这个设计？（从痛点到直觉）

现代大型 C++ 项目由成百上千个 `.cpp` 文件和系统库组成，直接编译执行会立刻遭遇三大工程痛点：

- **痛点 1：分文件编译时根本不知道外部函数在哪**。编译器编译 `main.cpp` 时看不到 `libc` 里 `printf` 的真实地址，只能在机器码里先填 `0x00000000` 占位，留待链接器事后补全。
- **痛点 2：全静态打包会让内存与磁盘爆炸**。如果系统里 500 个进程每人把 2 MB 的 `libc` 复制一份焊死进自己体内，物理内存会严重浪费，修一次安全漏洞还要重编全部软件。
- **痛点 3：共享库被 ASLR 加载到不同地址，不能直接改写代码段**。如果为了填地址去修改 `libc.so` 的 `.text` 代码段，就会触发写时复制（COW），彻底破坏全系统共享同一份物理代码页的初衷。

为此，ELF 与 Linux 动态链接器通过“静态整合 + 查表解耦”化解了这些矛盾：

- **链接器（Linker）**：在生成可执行文件前完成**符号解析**（找齐所有外部引用的唯一定义）与**重定位**（合并同类节区并填平占位地址）。
- **PIC + PLT/GOT**：让代码段通过固定的 `%rip` 相对偏移去查进程私有的可写指针表（GOT），实现“代码段全系统只读共享、地址表各自私有并按需延迟填表”。
- **明确边界**：需要单文件零依赖分发（如 Alpine 容器极简镜像）或禁止运行期解析抖动的内核 固件场景，应选用静态链接或 `-static-pie`。

> [!summary] ⚡ 核心结论
> 1. **链接器只干两件事**：**符号解析**（把未定义引用绑定到唯一定义）和**重定位**（合并同类节区并修正 `0x0` 占位符为真实地址）。
> 2. **静态库必须放依赖者右边**：链接器从左到右单遍扫描，只从 `.a` 提取能补救当前“未解析集合 `U`”的模块。
> 3. **PIC 靠“代码段与数据段相对距离恒定”**：用 `%rip` 相对寻址读取本模块私有的 **GOT（全局偏移表）**，保证 `.text` 永远只读共享。
> 4. **PLT + GOT 实现延迟绑定**：首次调用 `printf@plt` 时才陷入 `_dl_runtime_resolve` 解析并回填 `GOT`，第二次起直接一步直达。

---

## 二、核心原理分步讲透

### 2.1 链接器职责与静态库扫描顺序（`E / U / D`）

链接器从左到右单遍扫描命令行传入的 `.o` 目标文件和 `.a` 静态库时，内部维护三个集合：

- **`E`（已选目标文件集合）**：最终将被合并进可执行文件的 `.o` 列表。
- **`U`（未解析引用集合）**：当前已经遇到的、但还没找到实现代码的外部符号（如 `sqrt`）。
- **`D`（已定义符号集合）**：目前已经收集到的函数与全局变量定义。

**为什么 `-lmylib` 写在 `main.o` 左边会报 `undefined reference`？**

- 若写成 `gcc -lmylib main.o`，链接器先扫 `-lmylib` 时，`U` 集合还是空的！链接器认为当前什么都不缺，于是**直接丢弃整个 `libmylib.a`** 并不再回头看它。
- 等随后扫到 `main.o` 才把缺失的符号放进 `U`，此时已经到了命令行终点，`U` 非空，直接报错退出。把静态库永远放在依赖它的 `.o` 右边（`gcc main.o -lmylib`），才能让 `main.o` 先把缺口写进 `U`，再由右边的 `.a` 精准补货。

### 2.2 ELF 双视图与核心节区（Section）划分

```mermaid
flowchart TD
    subgraph LinkView["链接视图 (.o 目标文件)"]
        direction TB
        EH1["ELF Header"]
        TXT[".text (机器指令)"]
        ROD[".rodata (只读常量)"]
        DAT[".data (初值非零)"]
        BSS[".bss (初值为零, NOBITS)"]
        SYM[".symtab / .rela (符号与重定位表)"]
    end

    subgraph ExecView["执行视图 (内存中的可执行文件 / .so)"]
        direction TB
        EH2["ELF Header + Program Headers"]
        SEG1["Segment 1 (R-X 全系统共享): .text + .rodata + .plt"]
        SEG2["Segment 2 (RW- 进程私有 COW): .data + .bss + .got.plt"]
    end

    EH1 -- "生成程序头表" --> EH2
    TXT -- "按权限合并 (R-X)" --> SEG1
    ROD -- "按权限合并 (R--)" --> SEG1
    DAT -- "按权限合并 (RW-)" --> SEG2
    BSS -- "加载时按需映射零页" --> SEG2
    SYM -. "完成重定位后不加载进内存段" .-> SEG2
```

| 节区名 | 存放内容 | 占磁盘空间 | 内存权限 | 关键工程细节 |
| :--- | :--- | :--- | :--- | :--- |
| `.text` | 编译后的机器指令 | 是 (`PROGBITS`) | `R-X` | 共享库中所有进程共用同一物理页 |
| `.rodata` | 字符串字面量、`const` 常量 | 是 (`PROGBITS`) | `R--` | 试图修改字符串字面量直接触发 `SIGSEGV` |
| `.data` | **已初始化非零**全局 静态变量 | 是 (`PROGBITS`) | `RW-` | 进程私有（写时复制 COW） |
| `.bss` | **未初始化或初值为 0** 全局 静态变量 | **否 (`NOBITS`，只记大小)** | `RW-` | Better Save Space！加载时按需映射零页 |
| `.got.plt` | 动态函数真实地址缓存表 | 是 (`PROGBITS`) | `RW-` | 开 Full RELRO (`-Wl,-z,now`) 后锁死为只读 |

### 2.3 PIC 位置无关代码与 PLT/GOT 延迟绑定（Lazy Binding）

**1. 为什么 PIC 永远不用修改 `.text` 代码段？**

无论 ASLR 把共享库 `libfoo.so` 映射到哪个随机虚拟地址，只要它被整体映射进内存，内部 `.text` 代码段与 `.got` 数据表之间的**相对距离（例如恒为 `+0x3000` 字节）在编译链接时就已固定**。代码里只需写 `movq 0x3000(%rip), %rax` 就能精准拿到各自进程私有的 GOT 表项，`.text` 永远一尘不染。

**2. 为什么需要 PLT 和 GOT 两张表，而不是只留一张？**

如果只有 GOT 表，动态链接器在启动 `main` 之前就必须把依赖库里的成千上万个符号全部解析填满，大型 C++ 程序的冷启动会慢到不可忍受。为此引入了 **PLT（过程链接表，代码桩）+ GOT（全局偏移表，数据指针）** 的双表协同机制：

```mermaid
flowchart TD
    A["业务代码执行: call printf@plt"] --> B["PLT[n]: jmp *GOT[n](%rip)"]
    B --> C{"是否首次调用 printf?"}
    C -- "首次调用 (GOT[n] 指回 PLT 下一行)" --> D["PLT[n]+6: push reloc_index; jmp PLT[0]"]
    D --> E["PLT[0]: 压入 link_map 并调 _dl_runtime_resolve"]
    E --> F["查出 libc 中 printf 真地址并回填 GOT[n]"]
    F --> G["跳转执行真实 printf()"]
    C -- "第 2..N 次调用 (GOT[n] 已存真地址)" --> G
```

- **首次调用**：`PLT[n]` 第一句去跳 `*GOT[n]`，而 `GOT[n]` 初始存的恰好是 `PLT[n]` 紧接着的下一行地址！于是落入压重定位索引并调用 `_dl_runtime_resolve` 的流程，查出 `libc` 里真实地址并**写回 `GOT[n]`**。
- **第 2..N 次调用**：再次执行 `PLT[n]` 第一句 `jmp *GOT[n](%rip)` 时，`GOT[n]` 已经存着真实函数地址，直接一步跳转直达，兼顾启动速度与运行时开销。

> [!note]- 🔎 进阶拓展：强弱符号 3 条铁律与 Full RELRO 防 GOT 劫持
> - **强弱符号 3 条铁律**：函数与已初始化全局变量为强符号；未初始化全局变量（旧 GCC `-fcommon` 模式下）为弱符号。规则为：① 不允许多个同名强符号；② 一强多弱时强覆盖弱；③ 多个弱符号并存时链接器任选其一（极易引发结构体大小踩踏，GCC 10+ 已默认 `-fno-common` 直接报错）。
> - **Full RELRO 防 GOT 劫持**：若黑客利用堆 栈越界写篡改可写的 `.got.plt`（把 `GOT[printf]` 改成 `system`），下次调用就会执行任意命令。编译加 `-Wl,-z,relro,-z,now` 可让加载器在启动时一次性填完所有 GOT 并将 `.got.plt` 内存页锁定为只读 `R--`。

---

## 本章用到的头文件、系统调用与命令参数拆解

> 基础接口与命令参数可参阅 [[08_C++标准库头文件、容器成员函数与高频API一站式手册]] [[09_Linux高频命令参数与POSIX系统调用API速查手册]]。

### `puts(s)`（`<stdio.h>`）

向 `stdout` 输出以 `'\0'` 结尾的字符串并自动追加 `'\n'`，成功返非负值，失败返 `EOF`（C89，跨平台）。编译器常把末尾带 `'\n'` 且无占位符的 `printf` 优化为 `puts`。

### `dlopen` `dlsym` `dlerror` `dladdr` `dlclose`（`<dlfcn.h>`，Linux POSIX）

运行时动态加载共享库 `.so` 的 POSIX 接口（需链接 `-ldl`，Windows 对应 `LoadLibrary` 等）：

- `dlopen(filename, flags)`：`RTLD_LAZY` 延迟绑定符号、`RTLD_NOW` 立即全量解析；**失败返回 `nullptr`**，原因用 `dlerror()` 读取。
- `dlsym(handle, symbol)`：查找符号地址；**符号合法值可能为 `nullptr`**，判错须先调用一次 `dlerror()` 清旧错，再查 `dlerror() != nullptr`。`handle` 传 `RTLD_NEXT` 可查加载链中下一个同名符号（常用于 `LD_PRELOAD` 拦截）。
- `dlerror()`：返回最近一次错误字符串（无错返 `nullptr`），**调用即清空错误状态**。
- `dladdr(addr, &info)`：GNU POSIX 扩展，按函数指针反查所属 `.so` 路径（`dli_fname`）、映射基址（`dli_fbase`）及符号地址（`dli_saddr`）；成功返非 0，失败返 `0`。
- `dlclose(handle)`：引用计数减 1，归零卸载；仍有活跃指针引用该 `.so` 虚表或代码时严禁调用。

### `extern "C" __attribute__((visibility("default")))`

`extern "C"` 禁用 C++ Name Mangling，`visibility("default")` 确保开启 `-fvisibility=hidden` 时该入口仍对外导出（Windows DLL 对应 `__declspec(dllexport)`）。

### 本章 ELF 与链接观测命令

- `ls -lh exp1`：`-l` 长格式，`-h` 按 KB MB 可读单位显示（对比 `.bss` 4MB 数组实际磁盘仅 ~20KB）。
- `readelf -S exp1` 配合管道 `grep -E "Name|data|bss|got|plt"`：查看 ELF 节区头表，`grep -E` 启用扩展正则。
- `gcc -c -O2 exp2_reloc.c -o exp2_reloc.o`：`-c` 只编译汇编生成 `.o`，不链接，保留未填坑的重定位条目。
- `objdump -dr exp2_reloc.o`：`-d` 反汇编，`-r` 同步打印重定位记录（如 `R_X86_64_PLT32 puts-0x4`）。
- `objdump -d -j .plt exp2`：`-j .plt` 只反汇编 `.plt` 节区。
- `g++ -std=c++20 -O2 -Wall -Wextra exp3_dlopen.cpp -ldl -o exp3`：`-ldl` 链接 `libdl`（glibc 2.34+ 已并入 libc，保留以兼容旧发行版）。
- `-Wl,--start-group ... -Wl,--end-group` 与 `-Wl,-z,relro,-z,now`：透传选项给链接器 `ld`，前者解决静态库循环依赖，后者开启 **Full RELRO** 只读 GOT。
- `-fno-common` `-static-pie`：GCC 10+ 默认 `-fno-common` 禁止跨文件未初始化全局变量合并；`-static-pie` 生成支持 ASLR 的静态独立可执行文件。

---

## 三、动手实践：分步拆解与可运行实验

### 步骤 0：建立本地实验目录

```bash
mkdir -p ~/cs-lab/csapp-07 && cd ~/cs-lab/csapp-07
```

- **命令解释**：`mkdir -p` 递归创建目录，`&& cd` 在成功后切换到实验工作目录。

---

### 实验 1：验证 ELF 四大节区布局与 `.bss` 零磁盘占位

本实验亲手验证 4 MB 的全零全局数组究竟是否占用硬盘空间，以及如何在节区表里区分 `PROGBITS` 和 `NOBITS`。

#### 步骤 1：编写 `exp1_sections.cpp`

```cpp
#include <iostream>

const char* const g_rodata = "hello_elf"; // 字面量 -> .rodata (R--)
int g_data = 42;                          // 非零全局 -> .data (RW-, 占磁盘)
int g_bss_array[1024 * 1024];             // 4MB 全零全局 -> .bss (RW-, 不占磁盘!)

int main() {
    std::cout << ".text   (&main)        = " << reinterpret_cast<void*>(&main) << "\n";
    std::cout << ".rodata (literal)      = " << static_cast<const void*>(g_rodata) << "\n";
    std::cout << ".data   (&g_data)      = " << static_cast<void*>(&g_data) << "\n";
    std::cout << ".bss    (&g_bss_array) = " << static_cast<void*>(g_bss_array) << "\n";
    return 0;
}
```

#### 步骤 2：编译实验 1

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp1_sections.cpp -o exp1
```

- **参数解释**：`-std=c++20` 指定 C++20 标准；`-O2` 开启优化；`-Wall -Wextra` 开启编译警告；`-o exp1` 生成可执行文件 `exp1`。

#### 步骤 3：运行程序查看虚拟地址布局

```bash
./exp1
```

预期输出（PIE/ASLR 开启下地址随机，但按 `.text < .rodata < .data < .bss` 依次升高）：

```text
.text   (&main)        = 0x55d8a1201240
.rodata (literal)      = 0x55d8a1202004
.data   (&g_data)      = 0x55d8a1204010
.bss    (&g_bss_array) = 0x55d8a1204040
```

#### 步骤 4：检查磁盘文件实际体积

```bash
ls -lh exp1
```

- **参数解释**：`ls` 列出文件信息；`-l` 长格式显示详细属性；`-h`（human-readable）以 KB/MB 易读单位显示大小。
- **预期结果**：虽然程序拥有一个 4 MB 大的全局数组，但 `exp1` 磁盘体积只有 **~16–24 KB**！

#### 步骤 5：用 `readelf` 核验 `.bss` 的 `NOBITS` 标记

```bash
readelf -S exp1 | grep -E "Name|data|bss|got|plt"
```

- **参数逐个解释**：
  - `readelf -S exp1`：读取 ELF 文件的**节区头表（Section Header Table）**。
  - `| grep -E "..."`：通过扩展正则表达式过滤保留表头 `Name` 以及包含 `data`、`bss`、`got`、`plt` 的行。
- **输出怎么看**：你会看到 `.data` 的 Type 是 `PROGBITS`（真实占用磁盘字节），而 `.bss` 的 Size 是 `00400000`（恰好 4 MB），但 Type 却是 **`NOBITS`**（表示不占任何磁盘文件内容）。

#### 步骤 6（小改动验证）：把 `.bss` 改成 `.data` 看体积暴涨

将 `exp1_sections.cpp` 第 3 行改为 `int g_bss_array[1024 * 1024] = {1};`，重新编译并运行 `ls -lh exp1`，观察文件瞬间暴涨到 **4.0 MB+**（因为非零初值无法放进 `.bss`，必须落盘到 `.data`）。

---

### 实验 2：用 `objdump` 透视重定位占位与 PLT/GOT 桩代码

本实验用极简 6 行 C 程序，完整追踪 `puts` 从 `.o` 里的 `0x00000000` 空白坑位变成可执行文件里 `.plt` 跳转桩的全过程。

#### 步骤 1：编写 `exp2_reloc.c`

```c
#include <stdio.h>

int main(void) {
    puts("hello plt got");
    return 0;
}
```

#### 步骤 2：只编译不链接，生成目标文件 `.o`

```bash
gcc -c -O2 exp2_reloc.c -o exp2_reloc.o
```

- **参数解释**：`-c` 表示只执行预处理、编译、汇编到机器码为止，**不做链接**，直接生成可重定位目标文件 `exp2_reloc.o`。

#### 步骤 3：查看未填坑的重定位条目

```bash
objdump -dr exp2_reloc.o
```

- **参数解释**：`-d` 反汇编 `.text` 代码段；`-r` 把每个指令旁边对应的**重定位记录（Relocation Entries）**一并打印出来。
- **预期输出关键字段怎么看**：在 `main` 中会看到类似下面两行：
  - `e8 00 00 00 00  callq  ...` —— 操作数全是 `00 00 00 00` 占位符！
  - `R_X86_64_PLT32  puts-0x4` —— 告诉链接器：“将来链接时请把 `puts` 的相对偏移填进上面那 4 个零字节坑里”。

#### 步骤 4：完成链接并反汇编 `.plt` 桩代码

先链接生成可执行文件 `exp2`：

```bash
gcc exp2_reloc.o -o exp2
```

再单独反汇编 `.plt` 节区：

```bash
objdump -d -j .plt exp2
```

- **参数解释**：`-d` 反汇编；`-j .plt` 只聚焦查看 `.plt`（过程链接表）这一个节区，避免被无关代码刷屏。
- **输出怎么看**：在 `<puts@plt>`（或 `.plt.sec`）里能清晰看到三段核心指令：`jmp *0x2fe2(%rip)`（先查 GOT 表，首次跳下一行，二次直接跳真地址）、`push $0x0`（压入重定位索引）、`jmp <.plt>`（跳回 `PLT[0]` 唤醒 `_dl_runtime_resolve`）。

---

### 实验 3：运行时动态加载共享库（`dlopen` `dlsym` `dladdr`）

本实验演示插件系统如何在运行期间手动加载 `libm.so.6` 并反查动态库的真实加载基址。

#### 步骤 1：编写 `exp3_dlopen.cpp`

```cpp
#include <dlfcn.h> // dlopen, dlsym, dlclose, dlerror, dladdr
#include <iostream>

int main() {
    // RTLD_LAZY: 启用延迟绑定，符号在真正首次调用时才解析
    void* handle = dlopen("libm.so.6", RTLD_LAZY);
    if (!handle) {
        std::cerr << "dlopen failed: " << dlerror() << "\n";
        return 1;
    }

    dlerror(); // 清空历史错误状态
    using SqrtFn = double (*)(double);
    auto my_sqrt = reinterpret_cast<SqrtFn>(dlsym(handle, "sqrt"));
    if (const char* err = dlerror(); err != nullptr || !my_sqrt) {
        std::cerr << "dlsym failed: " << (err ? err : "null") << "\n";
        dlclose(handle);
        return 1;
    }

    Dl_info info{};
    if (dladdr(reinterpret_cast<void*>(my_sqrt), &info)) {
        std::cout << "sqrt(144.0) = " << my_sqrt(144.0) << "\n";
        std::cout << "Loaded from : " << (info.dli_fname ? info.dli_fname : "unknown")
                  << " | base=" << info.dli_fbase << " | sym=" << info.dli_saddr << "\n";
    }
    dlclose(handle); // 引用计数归零时动态链接器从页表 munmap 卸载
    return 0;
}
```

#### 步骤 2：编译实验 3

```bash
g++ -std=c++20 -O2 -Wall -Wextra exp3_dlopen.cpp -ldl -o exp3
```

- **参数解释**：`-ldl` 显式链接 POSIX 动态加载器库 `libdl`（较新 glibc 已并入 libc，但保留 `-ldl` 可兼容所有 Linux 发行版）。

#### 步骤 3：运行并解读输出

```bash
./exp3
```

预期输出：

```text
sqrt(144.0) = 12
Loaded from : /lib/x86_64-linux-gnu/libm.so.6 | base=0x7f9c2a400000 | sym=0x7f9c2a42f3a0
```

- **输出怎么看**：`base=0x7f...` 是 `libm.so.6` 被 ASLR 随机 mmap 进进程高地址共享库区间的基址，`sym` 是 `sqrt` 在本进程里的虚拟入口地址；两者差值恒等于 `libm.so.6` 内部的节区偏移。

---

## 四、高频踩坑逐个排雷

### 4.1 踩坑 1：静态库写在依赖者左边，引发莫名 `undefined reference`

```diff
- # ❌ 链接器扫到 -lmylib 时 U 集合为空，直接丢弃整个库导致后面报错！
- gcc -lmylib main.o -o app
+ # ✅ 被依赖的库永远放右边；循环依赖用 --start-group/--end-group；并开启 Full RELRO
+ gcc main.o -Wl,--start-group -llibA -llibB -Wl,--end-group -Wl,-z,relro,-z,now -o app
```

- **原因**：链接器对静态库采用从左到右单遍扫描，不会回头翻看已经跳过的 `.a` 文件。

### 4.2 踩坑 2：`dlsym` 查找 C++ 导出函数忘了 `extern "C"` 被 Name Mangling 坑死

```diff
- // ❌ C++ 编译器将符号修饰为 _Z13create_pluginv，dlsym(handle, "create_plugin") 返回 nullptr！
- Plugin* create_plugin() { return new MyPlugin(); }
+ // ✅ 跨模块 ABI 边界接口加 extern "C" 禁止修饰，并显式导出符号可见性
+ extern "C" __attribute__((visibility("default")))
+ Plugin* create_plugin() { return new MyPlugin(); }
```

- **原因**：C++ 为支持函数重载会对符号名编码参数类型，插件入口与跨语言 FFI 必须按 C 规则导出原名。

### 4.3 踩坑 3：把字符串字面量赋给非 `const` 指针并尝试修改，直接 `SIGSEGV`

```diff
- // ❌ "hello" 位于只读节区 .rodata (R--)，运行期改写触发硬件写保护段错误！
- char* s = (char*)"hello";
- s[0] = 'H';
+ // ✅ 要么用栈上可写字符数组拷贝一份，要么保持 const char* 只读约束
+ char s[] = "hello";
+ s[0] = 'H';
```

- **原因**：字符串字面量存放在不可写的 `.rodata` 页中；`char s[]` 则会在栈上开辟局部数组并复制内容，修改安全合法。

---

## 五、自测与面试追问

1. **链接规则**：简述静态链接与动态链接的本质区别，以及 PIC 代码是如何做到全系统共用同一份物理内存 `.text` 的？
2. **面试高频**：为什么需要 PLT 和 GOT 两张表，而不是只留一张表？
3. **面试高频**：`LD_PRELOAD` 为什么能不改代码就替换掉 `malloc`，且替换后自己又该如何调用到原本的 `libc` `malloc`？

> [!tip]- 💡 点击查看解析
> 1. **静态 vs 动态与 PIC 原理**：
>    - 静态链接在编译期将 `.a` 抽出的 `.o` 直接缝进可执行文件；动态链接推迟到加载 运行期由 `ld-linux.so` 映射共享库。
>    - PIC 利用“同一模块内 `.text` 与 `.got` 的相对距离恒定”这一几何不变量，代码段用 `%rip` 相对寻址查阅进程私有的 GOT 表，从而保持 `.text` 纯只读全系统共享。
> 2. **PLT + GOT 双表设计**：
>    - 若只有 GOT，程序启动 `main` 前就得解析成千上万个外部符号，启动极慢。
>    - 加上 PLT 桩后，GOT 初始指回 PLT 第二条指令，**直到首次调用才延迟解析并回填 GOT**；第 2 次起一步跳转直达，兼顾启动速度与运行性能。
> 3. **`LD_PRELOAD` 劫持原理**：
>    - 动态链接器按广度优先顺序遵循**全局符号介入（Interposition）**原则，先加载的同名符号覆盖后加载的。
>    - `LD_PRELOAD` 指定的 `.so` 会插队排在 `libc.so` 之前抢占 `malloc`；内部再通过 `dlsym(RTLD_NEXT, "malloc")` 顺着加载链找到真正的 `libc` 分配器转发即可。

---

## 六、本课通关打卡

- [ ] 能徒手画出 PLT + GOT 首次调用与二次调用的跳转路径，并讲清为何需要两张表。
- [ ] 已本地运行 `exp1_sections.cpp`、`exp2_reloc.c` 和 `exp3_dlopen.cpp`，并用 `ls -lh`、`readelf -S` 与 `objdump -dr` 亲眼验证 `.bss` 零占位、重定位坑位与 `.plt` 桩指令。
- [ ] 彻底掌握静态库从左到右扫描顺序、C++ `extern "C"` 导出与 Full RELRO 防 GOT 劫持的原理。

## 本章高频基础八股问答

> [!note] 脱稿检索建议：先合上正文看着问题口述或写下要点，再点开折叠核对“一句话结论 → 原理解释 → 常见误区”。

### 1. [基础必答] Linux ELF 文件里的 `.text` `.rodata` `.data` `.bss` `.symtab` 各自存什么？为什么 `.bss` 不占磁盘空间？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：`.text` 存机器指令，`.rodata` 存只读常量，`.data` 存已初始化非零全局或静态变量，`.bss` 存未初始化或零初始化的全局或静态变量，`.symtab` 存符号表。
> - **原理解释**：`.bss` 里的变量初值全都是 `0`，如果在可执行文件里存一大串零纯属浪费磁盘空间。ELF 只需在节头表里记录 `.bss` 的起始地址和总字节大小，加载运行的时候由操作系统按页统一清零即可。
> - **常见误区**：以为定义 `static char buf[1024 * 1024] = {0};` 会让可执行文件体积立刻暴涨 1MB。

### 2. [基础必答] 链接过程分为哪两个核心阶段（符号解析与重定位）？各自解决什么问题？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：符号解析把每个符号引用绑定到唯一的符号定义；重定位合并相同类型的节并把临时占位地址填成真实运行时地址。
> - **原理解释**：编译阶段生成 `.o` 目标文件时，编译器不知道外部函数和全局变量的最终地址，只能留空并记下重定位条目。链接器先把所有 `.o` 中同名的符号关联起来（找不到就报未定义引用），然后确定每个节的最终布局并回填所有跳转与取址偏移。
> - **常见误区**：把编译报错和链接报错混淆——头文件漏声明通常是编译错误，实现了但没把 `.o` 或库传给链接器才是链接阶段的 `undefined reference`。

### 3. [机制追问] 延迟绑定（Lazy Binding）下，动态库函数第一次调用和第二次调用经过 PLT 与 GOT 的路径有什么不同？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：第一次调用经 PLT 跳到 GOT 后会落入动态链接器解析真实地址并回填 GOT；后续调用经 PLT 读 GOT 就能直接跳到目标函数，无需再解析。
> - **原理解释**：程序启动时如果一次性解析所有动态库函数会拖慢启动速度。延迟绑定初始时让 `foo@got` 指向 `foo@plt` 的下一条指令，从而触发 `_dl_runtime_resolve` 完成查表并覆盖 `foo@got`；第二次再调用 `foo@plt` 时直接跳转到真实函数地址。
> - **常见误区**：以为每次调用动态库函数都要进动态链接器查符号表，忽略了回填 GOT 后只有一次间接跳转。

### 4. [易混辨析] 强符号和弱符号在链接冲突时遵循哪三条决议规则？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：不允许存在多个同名的强符号；一个强符号与多个弱符号同名时选强符号；多个弱符号同名时链接器任选其一。
> - **原理解释**：在 C 链接模型中，函数和已初始化的全局变量属于强符号，未初始化的全局变量属于弱符号。C++ 通过名字修饰和 `inline` 等规则约束得更严格，但底层理解强弱符号有助于读懂 `gcc` 里的 `__attribute__((weak))` 覆盖机制。
> - **常见误区**：在多个 `.c` 文件里定义了同名未初始化全局变量（例如 `int count;`），误以为它们是各自私有的局部变量，结果被链接器合并到同一块内存。

### 5. [机制追问] 为什么静态库在 `gcc` 命令行里的摆放顺序会影响链接是否报 `undefined reference`？
- [ ] 能脱稿讲清核心结论与原因

> [!tip]- 点击展开标准回答与常见误区
> - **一句话结论**：传统 GNU 链接器按命令行从左到右单遍扫描静态库，只从当前库中提取“此刻尚未解析的引用”对应的目标文件。
> - **原理解释**：如果库 `A` 依赖库 `B`（使用 `-lA -lB` 参数指定链接库名），必须把被依赖的 `-lB` 放在 `-lA` 右边。若反过来写 `-lB -lA`，扫完 `B` 时还没有任何未解析符号引用 `B`，链接器就会直接丢弃它，后面扫到 `A` 时反而报错。
> - **常见误区**：以为链接器会自动来回扫多遍静态库，遇到未定义引用时盲目怀疑库文件本身编译坏了。

<!-- cs-navigation-start -->
---

## 学习进度与跳转

- **上一课**：[[CSAPP-06_Cache_Line组相联映射与局部性优化]]
- **下一课**：[[CSAPP-08_异常控制流中断进程与Linux信号安全]]
- **进度打勾**：[[00_学习总控台(MOC)#04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）|返回学习总控台打勾（本模块）]] · [[00_学习总控台(MOC)|全局总控台]] · [[04_分层学习路线与阶段成果|分层路线]]
<!-- cs-navigation-end -->

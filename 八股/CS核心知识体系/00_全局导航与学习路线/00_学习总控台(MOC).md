---
id: MOC-00
title: "计算机系统与现代 C++ 全局学习总控台（MOC）"
aliases:
  - "学习总控台"
  - "MOC"
  - "全局技能树"
status: active
tags:
  - MOC
  - 学习路线
  - 总控台
---

# MOC-00：计算机系统与现代 C++ 全局学习总控台（MOC）

[现代 C++ 40 课主线地图](<../02_现代C++从零到工业级实战/README.md>) · [行情回放实践](<../02_现代C++从零到工业级实战/行情回放实践.md>)

> [!abstract] 本仓库的使用方式
> - **一课一条主线，重理解与记忆**：`01`、`02`（以及样板 `CON-04`）已按“全面透彻、高频实用、少偏僻冷门、大段代码详注、短段拆表、竖排流程图”重构完成；其余模块后续按同样标准逐步推进。
> - **全局打勾追踪**：下方总打卡表支持直接在 Obsidian 里勾选 `- [ ]` 记录进度；学完一课可同时把该课顶部 `status: todo` 改为 `status: done`。
> - **统一主干目录**：原按日期拆分的 `学习/`、`八股测试/` 与 `GLM_for_C++学习路线.md` 已于 2026-12-23 合并融入对应知识点章节。返回 [八股总入口](../../README.md) 或按需查看 [后续生态了解清单](../01_Linux与工程工具链/后续生态了解清单.md)。

---

## 先选路线，再用目录打卡

新手先看 [[04_分层学习路线与阶段成果]]，卡在具体概念时查 [[01_跨学科前置依赖速查表]]；[[05_概念主讲扩展映射与149课分级]] 给出每课层级和前置。远期第三方生态库见 [[后续生态了解清单]]。

保留下面 149 课全部链接与复选框（打勾表示学习进度，历史核验记录见 [[07_修订范围与来源核验记录]]）。

## 📊 模块总览（149 课；模块号是分类，不是整模块先修顺序）

| 模块 | 课数 | 从哪里开始 | 分层与阶段产出 |
| --- | ---: | --- | --- |
| 01 Linux 与工程工具链 | 21 | CPP-01 遇到终端 安装问题时配 LNX-01～05 | L0 生存工具穿插；多文件后学构建 测试/Git，其余按需 |
| 02 现代 C++ | 40 | CPP-01～10 → CPP-11 → CPP-16/17 → CPP-15 | L0 到 L2；先函数与类后 RAII，交付可运行 CLI 与资源管理练习 |
| 03 EMC | 16 | 已用过对应语言设施后选条款 | 全部 L2；不要求先读全书才能做项目 |
| 04 CSAPP Lab | 9+7 | 类型 指针后按问题读原理 | 原理 L1/L2，Lab 全部 L3；Lab-07 仅 URI+缓存组件 |
| 05 OS OS1K | 7+10 | 进程 虚拟内存 同步按需学 | OS 概念 L1；OS1K 全部 L3 裸机专项 |
| 06 网络 | 11 | NET-01～04，再 NET-07 分帧 | 常用协议 L1，事件驱动 拥塞 L2；NET-11 是受限 CL 教学解析器 |
| 07 并发 | 12 | 类/RAII/lambda 后 CON-01/02/04/05 | 有锁协作 L1；内存序、性能、教学窃取池 L2；无锁回收 L3 |
| 08 算法 | 10 | CPP-07 后 ALGO-01 起 | 常用操作 L1，字符串 图/DP 等 L2；和项目并行练习 |
| 09 数据库 | 6 | SQL、索引、事务 DB-01/03/05 | 应用知识 L1，存储 恢复 L2；不以手写内核为应用前提 |

## 一、按具体知识解锁的路线图

```mermaid
flowchart TD
    C[CPP-01～10 语法、函数、容器、指针] --> L[CPP-11 生命周期]
    C --> K[CPP-16/17 类、构造、析构]
    K --> R[CPP-15 RAII]
    L --> R
    T[LNX-01～05 最少终端工具] -.按需穿插.-> C
    R --> P[CPP-18/26～28 所有权与移动]
    C --> A[ALGO-01 起 常用算法并行]
    P --> E[多文件 + 构建 + 测试 + Git]
    E --> N[NET-01～04/07 可靠收发与分帧]
    E --> Q[CON-01/02/04/05 有锁协作]
    E --> D[DB-01/03/05 SQL索引事务]
    N --> I[有限范围的服务练习与验收]
    Q --> I
    D -.需要持久化再接.-> I
    P -.按需深入.-> EMC[EMC / 语言进阶 L2]
    E -.按问题补.-> S[CSAPP / OS 概念 L1-L2]
    S -.专项选修.-> X[CSAPP Lab / OS1K / 无锁回收 L3]
```

虚线表示按需补充，不是做项目的硬性门槛。图省略了逐课前置，完整范围见 [[05_概念主讲扩展映射与149课分级]]。不要将一个模块的最后一课当成进入其他所有模块的通行证。

---

## 二、九大核心知识库导航与原进度

### 00. 全局导航与实战速查工具箱
- [[00_学习总控台(MOC)|00_学习总控台（当前页）]]
- [[01_跨学科前置依赖速查表|01_跨学科前置依赖速查表（卡壳时跳哪一课补课）]]
- [[02_Linux_GDB_CMake_Git高频命令一页纸速查|02_Linux / GDB / CMake / Git 高频命令一页纸速查]]
- [[03_C++常见编译链接报错与运行时崩溃排错字典|03_C++ 常见编译链接报错与运行时崩溃（Segfault/UB）排错字典]]
- [[04_分层学习路线与阶段成果]]
- [[05_概念主讲扩展映射与149课分级]]
- [[07_修订范围与来源核验记录]]
- [[08_C++标准库头文件、容器成员函数与高频API一站式手册|08_C++ 标准库头文件、容器成员函数与高频 API 一站式手册（按头文件逐项详解）]]
- [[09_Linux高频命令参数与POSIX系统调用API速查手册|09_Linux 高频命令参数与 POSIX 系统调用 API 速查手册（命令与系统调用速查）]]
- [[10_分模块高频基础八股脱稿自检总表|10_分模块高频基础八股脱稿自检总表]]
- [[后续生态了解清单|后续生态了解清单（远期按需）]]

### 01. Linux 与工程工具链（21 课，按需穿插）
- **01_最小够用 Linux 入门**（融合《只学够用的 Linux》&《USTC Linux 101》）
  - [ ] [[LNX-01_WSL2与Ubuntu终端生存第一课]] — L0
  - [ ] [[LNX-02_文件系统目录树与路径导航]] — L0
  - [ ] [[LNX-03_文件增删改查与软硬链接]] — L0
  - [ ] [[LNX-04_文本查看与Nano_Vim编辑器生存]] — L0
  - [ ] [[LNX-05_软件包管理apt_dpkg与镜像源]] — L0
  - [ ] [[LNX-06_用户权限sudo与rwx八进制模型]] — L1
  - [ ] [[LNX-07_标准流重定向与管道组合拳]] — L1
  - [ ] [[LNX-08_文本三剑客grep_find_sed_awk实战]] — L1
  - [ ] [[LNX-09_进程管理后台任务与systemd_tmux]] — L1
  - [ ] [[LNX-10_SSH密钥免密与网络排错工具]] — L1
- **02_编译链接与调试器**（融合 MIT Missing Semester & Beej GDB）
  - [ ] [[ENG-01_编译链接四阶段与nm_objdump符号透视]] — L1
  - [ ] [[ENG-02_头文件卫哨翻译单元与ODR规则]] — L1
  - [ ] [[ENG-03_静态库与动态库制作及链接排错]] — L2
  - [ ] [[ENG-04_GDB调试器5分钟实战排错手册]] — L1
  - [ ] [[ENG-05_ASan与UBSan内存越界溢出秒抓实战]] — L1
- **03_Modern CMake 与自动化测试**
  - [ ] [[ENG-06_Modern_CMake核心Target与属性传播]] — L1
  - [ ] [[ENG-07_CMake多目录工程与FetchContent管理]] — L2
  - [ ] [[ENG-08_GoogleTest单元测试与CTest回归锁死]] — L1
- **04_Git 版本控制精髓**（融合 Pro Git & Learn Git Branching）
  - [ ] [[ENG-09_Git三棵树快照模型与对象原理]] — L1
  - [ ] [[ENG-10_分支指针流转merge与rebase黄金法则]] — L2
  - [ ] [[ENG-11_合并冲突拆解与后悔药全集]] — L2

### 02. 现代 C++ 从零到工业级实战（40 课）
- **01_零基础起步与核心语法**
  - [x] [[CPP-01_C++20环境搭建与首程序解剖]] — L0
  - [x] [[CPP-02_变量类型字面量后缀与花括号防窄化]] — L0
  - [ ] [[CPP-03_隐式转换整数提升与混合符号比较坑]] — L0
  - [ ] [[CPP-04_运算符优先级陷阱短路与求值顺序]] — L0
  - [ ] [[CPP-05_分支循环初始化语句与cin_getline坑]] — L0
  - [ ] [[CPP-06_函数传参值与引用及悬空引用灾难]] — L0
- **02_复合类型、借用视图与内存生命周期**
  - [ ] [[CPP-07_string与vector实操及无符号size下溢]] — L0
  - [ ] [[CPP-08_std_array定长数组与C数组退化陷阱]] — L0
  - [ ] [[CPP-09_struct打包enum_class与结构化绑定]] — L0
  - [ ] [[CPP-10_指针引用与const三层只读边界]] — L0
  - [ ] [[CPP-11_四大存储期与vector扩容引用失效]] — L1
  - [ ] [[CPP-12_string_view零拷贝切片与悬垂铁律]] — L1
  - [ ] [[CPP-13_std_span连续内存视图与读写边界]] — L2
  - [ ] [[CPP-14_文件流状态位与C++20_std_format]] — L1
- **03_RAII、面向对象与多态底层机制**
  - [ ] [[CPP-15_RAII资源获取即初始化与异常栈展开]] — L1
  - [ ] [[CPP-16_class封装类不变量初始化列表与explicit]] — L1
  - [ ] [[CPP-17_析构拷贝控制与三五零法则]] — L1
  - [ ] [[CPP-18_左右值分类移动构造与std_move真相]] — L1
  - [ ] [[CPP-19_运算符重载规范与C++20三路比较]] — L2
  - [ ] [[CPP-20_继承vs组合override_final与名字隐藏]] — L1
  - [ ] [[CPP-21_虚函数表vtable与vptr内存布局]] — L2
  - [ ] [[CPP-22_纯虚接口类与对象切片内存截断防御]] — L1
  - [ ] [[CPP-23_四种显式类型转换与RTTI边界]] — L2
- **04_智能指针与现代内存模型**
  - [ ] [[CPP-24_new_delete_placement_new与malloc区别]] — L1
  - [ ] [[CPP-25_内存对齐alignas结构体填充与伪共享]] — L2
  - [ ] [[CPP-26_unique_ptr自定义删除器与Pimpl惯用法]] — L1
  - [ ] [[CPP-27_shared_ptr控制块解剖与线程安全边界]] — L1
  - [ ] [[CPP-28_weak_ptr破除循环引用与弱引用缓存]] — L1
  - [ ] [[CPP-29_临时对象延长与RVO_NRVO必消拷贝]] — L1
- **05_泛型模板、STL 容器算法与 C++20 现代特性**
  - [ ] [[CPP-30_类模板特化偏特化与非类型模板参数]] — L2
  - [ ] [[CPP-31_万能引用引用折叠与std_forward完美转发]] — L2
  - [ ] [[CPP-32_变参模板折叠表达式与if_constexpr]] — L2
  - [ ] [[CPP-33_C++20_Concepts与requires编译期约束]] — L2
  - [ ] [[CPP-34_constexpr_consteval与constinit体系]] — L2
  - [ ] [[CPP-35_STL三大容器内存布局与迭代器失效全表]] — L1
  - [ ] [[CPP-36_Lambda闭包匿名类与std_function成本]] — L1
  - [ ] [[CPP-37_现代错误处理异常安全optional与variant]] — L1
  - [ ] [[CPP-38_C++20_Ranges惰性视图投影与dangling]] — L2
  - [ ] [[CPP-39_chrono双时钟体系与std_filesystem]] — L1
  - [ ] [[CPP-40_未定义行为UB三级边界与O2优化真相]] — L1

### 03. 《Effective Modern C++》全 42 条款精读（16 课进阶选读；本轮未逐条核验）
- [ ] [[EMC-01_条款01-02_模板与auto类型推导三大分支]] — L2
- [ ] [[EMC-02_条款03-04_decltype规则与编译期类型诊断]] — L2
- [ ] [[EMC-03_条款05-06_auto优势与vector_bool代理悬空]] — L2
- [ ] [[EMC-04_条款07-08_括号花括号劫持与nullptr转发]] — L2
- [ ] [[EMC-05_条款09-11_using模板别名enum_class与delete]] — L2
- [ ] [[EMC-06_条款12-14_override引用限定cbegin与noexcept]] — L2
- [ ] [[EMC-07_条款15-17_constexpr线程安全const与特殊成员表]] — L2
- [ ] [[EMC-08_条款18-20_unique_ptr_shared_ptr控制块与weak_ptr]] — L2
- [ ] [[EMC-09_条款21-22_make系列边界与Pimpl析构位置]] — L2
- [ ] [[EMC-10_条款23-25_move_forward本质万能引用与RVO禁move]] — L2
- [ ] [[EMC-11_条款26-27_万能引用重载黑洞与5大替代方案]] — L2
- [ ] [[EMC-12_条款28-30_引用折叠移动失效与完美转发失败边界]] — L2
- [ ] [[EMC-13_条款31-32_Lambda默认捕获悬空与初始化移动捕获]] — L2
- [ ] [[EMC-14_条款33-34_泛型Lambda转发与优先Lambda胜过bind]] — L2
- [ ] [[EMC-15_条款35-40_async任务并发jthread与atomic_vs_volatile]] — L2
- [ ] [[EMC-16_条款41-42_按值传参条件与emplace原地构造边界]] — L2

### 04. 深入理解计算机系统（CS:APP 第 3 版 + 7 大 Lab：16 课）
- **01_核心原理篇**
  - [ ] [[CSAPP-01_整数补码位运算与溢出边界]] — L1
  - [ ] [[CSAPP-02_IEEE754浮点数与大小端字节序]] — L1
  - [ ] [[CSAPP-03_x86-64寄存器寻址与Godbolt汇编对照]] — L2
  - [ ] [[CSAPP-04_函数调用栈帧ABI与缓冲区溢出]] — L2
  - [ ] [[CSAPP-05_CPU五级流水线分支预测与SIMD]] — L2
  - [ ] [[CSAPP-06_Cache_Line组相联映射与局部性优化]] — L1
  - [ ] [[CSAPP-07_ELF目标文件符号重定位与PLT_GOT]] — L1
  - [ ] [[CSAPP-08_异常控制流中断进程与Linux信号安全]] — L1
  - [ ] [[CSAPP-09_虚拟内存多级页表TLB与mmap分配器]] — L1
- **02_CSAPP 七大封神 Lab 逐关拆解篇**
  - [ ] [[LAB-01_Data_Lab位运算通关套路]] — L3
  - [ ] [[LAB-02_Bomb_Lab汇编逆向拆弹实战]] — L3
  - [ ] [[LAB-03_Attack_Lab栈溢出与ROP编程]] — L3
  - [ ] [[LAB-04_Cache_Lab手写LRU与矩阵分块]] — L3
  - [ ] [[LAB-05_Shell_Lab作业控制与信号回收]] — L3
  - [ ] [[LAB-06_Malloc_Lab分离空闲链表堆分配器]] — L3
  - [ ] [[LAB-07_Proxy_Lab多线程HTTP缓存代理]] — L3（URI/cache 组件）

### 05. 操作系统原理（OSTEP）与《1000 行写一个 OS》（17 课）
- **01_OSTEP 操作系统三大支柱**
  - [ ] [[OS-01_受限直接执行用户态与内核态切换]] — L1
  - [ ] [[OS-02_进程API正交设计fork_exec_wait_pipe]] — L1
  - [ ] [[OS-03_CPU调度MLFQ与Linux_CFS红黑树]] — L1
  - [ ] [[OS-04_按需分页写时复制CoW与页面置换]] — L1
  - [ ] [[OS-05_并发原语CAS自旋锁互斥锁与信号量]] — L1
  - [ ] [[OS-06_死锁四大条件与锁序破环防线]] — L1
  - [ ] [[OS-07_VFS_inode页缓存与WAL崩溃一致性]] — L1
- **02_《1000 行写一个操作系统》RISC-V 实战**
  - [ ] [[OS1K-01_RISC-V特权级与QEMU_OpenSBI启动]] — L3
  - [ ] [[OS1K-02_裸机链接脚本kernel_ld与boot入口]] — L3
  - [ ] [[OS1K-03_SBI串口手写printf与PANIC宏]] — L3
  - [ ] [[OS1K-04_CSR寄存器stvec与trap_frame现场保存]] — L3
  - [ ] [[OS1K-05_物理页分配器与Sv32两级页表映射]] — L3
  - [ ] [[OS1K-06_PCB控制块switch_context与yield调度]] — L3
  - [ ] [[OS1K-07_用户态构建user_ld与sret进入U-Mode]] — L3
  - [ ] [[OS1K-08_ecall系统调用分发与sepc加4铁律]] — L3
  - [ ] [[OS1K-09_VirtIO-Blk磁盘驱动与Virtqueue队列]] — L3
  - [ ] [[OS1K-10_USTAR文件系统挂载与交互式Shell]] — L3

### 06. 计算机网络与《Beej 网络编程指南》（11 课）
- [ ] [[NET-01_Beej网络心智SOCK_STREAM_DGRAM与字节序]] — L1
- [ ] [[NET-02_IPv4_IPv6双栈addrinfo与showip实战]] — L1
- [ ] [[NET-03_Socket全链路调用与SO_REUSEADDR复用]] — L1
- [ ] [[NET-04_TCP可靠收发与UDP_talker_listener实战]] — L1
- [ ] [[NET-05_非阻塞IO_select与多人广播聊天室]] — L2
- [ ] [[NET-06_poll事件驱动与pollserver动态扩容]] — L2
- [ ] [[NET-07_TCP短写sendall分帧与pack754序列化]] — L1
- [ ] [[NET-08_Linux_epoll_LT与ET及Reactor架构]] — L2
- [ ] [[NET-09_TCP三次握手四次挥手TIME_WAIT与RST]] — L1
- [ ] [[NET-10_滑动窗口超时重传与拥塞控制BBR]] — L2
- [ ] [[NET-11_DNS解析HTTP报文状态机与TLS握手]] — L1

### 07. C++ 并发编程实战（CCIA 全书细拆 12 课）
- [ ] [[CON-01_线程管控jthread与stop_token协作取消]] — L1
- [ ] [[CON-02_互斥锁lock_guard_unique_lock与scoped_lock防死锁]] — L1
- [ ] [[CON-03_shared_mutex读写锁与call_once单例初始化]] — L2
- [ ] [[CON-04_condition_variable防虚假唤醒与阻塞队列]] — L1
- [ ] [[CON-05_future_promise_packaged_task与并发超时]] — L1
- [ ] [[CON-06_C++内存模型atomic无锁判定与CAS循环]] — L2
- [ ] [[CON-07_六大内存序与Happens-Before同步图解]] — L2
- [ ] [[CON-08_细粒度双锁虚节点线程安全队列设计]] — L2
- [ ] [[CON-09_无锁栈Lock-Free与ABA问题拆解]] — L3
- [ ] [[CON-10_Hazard_Pointers风险指针与无锁内存回收]] — L3
- [ ] [[CON-11_Cache伪共享对齐与并发性能剖析]] — L2
- [ ] [[CON-12_工作窃取线程池完整工程实现]] — L2（有边界的教学实现）

### 08. 数据结构与算法（10 课）
- [ ] [[ALGO-01_复杂度均摊分析与循环不变量]] — L1
- [ ] [[ALGO-02_数组前缀和差分与双指针滑动窗口]] — L1
- [ ] [[ALGO-03_链表虚拟头节点与快慢指针环检测]] — L1
- [ ] [[ALGO-04_栈队列单调栈与单调队列模板]] — L1
- [ ] [[ALGO-05_哈希表冲突负载因子与手写LRU_Cache]] — L1
- [ ] [[ALGO-06_半开区间二分上下界零Bug模板]] — L1
- [ ] [[ALGO-07_二叉树BST红黑树直觉与TopK堆]] — L1
- [ ] [[ALGO-08_并查集Trie字典树与KMP字符串哈希]] — L2
- [ ] [[ALGO-09_图论BFS_DFS拓扑排序Dijkstra与MST]] — L2
- [ ] [[ALGO-10_回溯剪枝与动态规划DP五步法]] — L2

### 09. 存储与数据库系统（6 课）
- [ ] [[DB-01_关系模型SQL执行顺序JOIN与窗口函数]] — L1
- [ ] [[DB-02_磁盘Slotted-Page与Buffer_Pool_LRU-K]] — L2
- [ ] [[DB-03_B+树分裂合并聚簇索引与最左前缀]] — L1
- [ ] [[DB-04_LSM-Tree_MemTable_SSTable与布隆过滤器]] — L2
- [ ] [[DB-05_事务ACID隔离级别与MVCC_ReadView]] — L1
- [ ] [[DB-06_两阶段锁2PL死锁检测与WAL_ARIES恢复]] — L2

# 现代 C++ 从基础到中级：40 课主线地图

从 [[CPP-01_C++20环境搭建与首程序解剖|CPP-01]] 开始按站次顺序往下学。每课围绕高频核心机制、常用接口、大段详注代码、错对同框和笔面试高频问答展开。

## 五个学习阶段

- **第 1～6 站（起步与语法地基）**
  - 打通编译运行链路、类型与隐式转换、运算符优先级、输入循环、函数传参与引用。
- **第 7～11 站（复合类型、指针与生命周期）**
  - 掌握 `string` `vector` `array`、`struct` `enum class`、指针与三层 `const`、存储期与引用失效。
- **第 12～17 站（封装、RAII、视图与文件流）**
  - 先学会类、构造、析构和拷贝控制，再学 RAII、`string_view` `span` 与文件流格式化。
- **第 18～29 站（移动语义、多态、内存与智能指针）**
  - 啃透左右值与 `std::move`、虚表与对象切片、四种 `cast`、`new` 与 `malloc`、内存对齐、三种智能指针和 RVO/NRVO。
- **第 30～40 站（模板、STL、错误处理与现代特性）**
  - 覆盖模板特化、完美转发、折叠表达式、Concepts、`constexpr` 体系、STL 失效规则、Lambda、`optional` `variant`、Ranges、`chrono` 和 UB。

*(版本约定：主线以 `C++20` 为准，涉及 `C++17` 与 `C++20` 差异处会在课内显式标注。)*

---

## 阶段一：起步与语法地基（第 1～6 站）

- **1.** [[CPP-01_C++20环境搭建与首程序解剖|CPP-01]]：源码到可执行程序、编译四阶段、标准流与高频 `g++` 参数
- **2.** [[CPP-02_变量类型字面量后缀与花括号防窄化|CPP-02]]：基本类型、字面量后缀、`auto` 与花括号初始化
- **3.** [[CPP-03_隐式转换整数提升与混合符号比较坑|CPP-03]]：隐式转换、整数提升与有符号无符号混比陷阱
- **4.** [[CPP-04_运算符优先级陷阱短路与求值顺序|CPP-04]]：优先级陷阱、短路求值、位运算与求值顺序
- **5.** [[CPP-05_分支循环初始化语句与cin_getline坑|CPP-05]]：分支循环、初始化语句与 `cin` `getline` 换行坑
- **6.** [[CPP-06_函数传参值与引用及悬空引用灾难|CPP-06]]：传值传引用、`const&`、重载与悬空引用

## 阶段二：复合类型、指针与生命周期（第 7～11 站）

- **7.** [[CPP-07_string与vector实操及无符号size下溢|CPP-07]]：`string` 与 `vector` 高频用法及无符号下溢
- **8.** [[CPP-08_std_array定长数组与C数组退化陷阱|CPP-08]]：`std::array` 与 C 数组退化陷阱
- **9.** [[CPP-09_struct打包enum_class与结构化绑定|CPP-09]]：`struct`、`enum class`、聚合初始化与结构化绑定
- **10.** [[CPP-10_指针引用与const三层只读边界|CPP-10]]：指针、引用、`nullptr` 与 `const` 三层只读边界
- **11.** [[CPP-11_四大存储期与vector扩容引用失效|CPP-11]]：四大存储期、对象生命周期与 `vector` 扩容失效

## 阶段三：封装、RAII、视图与文件流（第 12～17 站）

- **12.** [[CPP-16_class封装类不变量初始化列表与explicit|CPP-16]]：`class` 封装、类不变量、初始化列表与 `explicit`
- **13.** [[CPP-17_析构拷贝控制与三五零法则|CPP-17]]：析构、拷贝控制与三五零法则
- **14.** [[CPP-15_RAII资源获取即初始化与异常栈展开|CPP-15]]：RAII 与异常栈展开
- **15.** [[CPP-12_string_view零拷贝切片与悬垂铁律|CPP-12]]：`std::string_view` 零拷贝切片与悬垂铁律
- **16.** [[CPP-13_std_span连续内存视图与读写边界|CPP-13]]：`std::span` 连续内存视图与读写边界
- **17.** [[CPP-14_文件流状态位与C++20_std_format|CPP-14]]：文件流状态位与 `std::format`

## 阶段四：移动语义、多态、内存与智能指针（第 18～29 站）

- **18.** [[CPP-18_左右值分类移动构造与std_move真相|CPP-18]]：左右值分类、移动构造与 `std::move` 真相
- **19.** [[CPP-19_运算符重载规范与C++20三路比较|CPP-19]]：运算符重载与 `C++20` 三路比较
- **20.** [[CPP-20_继承vs组合override_final与名字隐藏|CPP-20]]：继承与组合、`override` `final` 与名字隐藏
- **21.** [[CPP-21_虚函数表vtable与vptr内存布局|CPP-21]]：虚函数表 `vtable` 与 `vptr` 内存布局
- **22.** [[CPP-22_纯虚接口类与对象切片内存截断防御|CPP-22]]：纯虚接口类、虚析构与对象切片防御
- **23.** [[CPP-23_四种显式类型转换与RTTI边界|CPP-23]]：四种显式类型转换与 RTTI 边界
- **24.** [[CPP-24_new_delete_placement_new与malloc区别|CPP-24]]：`new` `delete`、placement new 与 `malloc` 区别
- **25.** [[CPP-25_内存对齐alignas结构体填充与伪共享|CPP-25]]：内存对齐、`alignas`、填充与伪共享
- **26.** [[CPP-26_unique_ptr自定义删除器与Pimpl惯用法|CPP-26]]：`unique_ptr`、自定义删除器与 Pimpl
- **27.** [[CPP-27_shared_ptr控制块解剖与线程安全边界|CPP-27]]：`shared_ptr` 控制块与线程安全边界
- **28.** [[CPP-28_weak_ptr破除循环引用与弱引用缓存|CPP-28]]：`weak_ptr` 破除循环引用与弱引用缓存
- **29.** [[CPP-29_临时对象延长与RVO_NRVO必消拷贝|CPP-29]]：临时对象延长与 RVO/NRVO 返回值优化

## 阶段五：模板、STL、错误处理与现代特性（第 30～40 站）

- **30.** [[CPP-30_类模板特化偏特化与非类型模板参数|CPP-30]]：类模板、全特化、偏特化与非类型模板参数
- **31.** [[CPP-31_万能引用引用折叠与std_forward完美转发|CPP-31]]：万能引用、引用折叠与 `std::forward` 完美转发
- **32.** [[CPP-32_变参模板折叠表达式与if_constexpr|CPP-32]]：变参模板、折叠表达式与 `if constexpr`
- **33.** [[CPP-33_C++20_Concepts与requires编译期约束|CPP-33]]：`C++20` Concepts 与 `requires` 约束
- **34.** [[CPP-34_constexpr_consteval与constinit体系|CPP-34]]：`constexpr` `consteval` 与 `constinit`
- **35.** [[CPP-35_STL三大容器内存布局与迭代器失效全表|CPP-35]]：STL 常用容器底层与迭代器失效规则
- **36.** [[CPP-36_Lambda闭包匿名类与std_function成本|CPP-36]]：Lambda 闭包与 `std::function` 开销
- **37.** [[CPP-37_现代错误处理异常安全optional与variant|CPP-37]]：异常安全级别、`optional` 与 `variant`
- **38.** [[CPP-38_C++20_Ranges惰性视图投影与dangling|CPP-38]]：`C++20` Ranges 惰性视图与悬垂防御
- **39.** [[CPP-39_chrono双时钟体系与std_filesystem|CPP-39]]：`chrono` 双时钟体系与 `std::filesystem`
- **40.** [[CPP-40_未定义行为UB三级边界与O2优化真相|CPP-40]]：未定义行为 UB 与 `-O2` 优化陷阱

---

## 综合收口与归档扩展

- **综合案例**：[[行情回放实践|行情回放实践]]（把文件流、`map`、`variant`、溢出检查和退出码串成一个完整小程序）
- **返回总目录**：[[00_学习总控台(MOC)|学习总控台]] · [[README|CS 核心知识体系总入口]]

> [!note] 扩展说明
> - 原 `06_Roadmap专题实训/` 与 `07_语言与工具扩展/` 的有用增量已于 2026-12-26 全部融入 `01_Linux与工程工具链/` 与本目录 40 课主线（低频冷门工具记入 [[../01_Linux与工程工具链/后续生态了解清单|后续生态了解清单]]），旧目录已删除。
> - `08_第三方库实训/`：已全面扩充为 **17 篇实战参考笔记**（含 Boost.Asio、OpenCV、Protobuf、spdlog、gRPC、pybind11、fmt、OpenCL、range-v3、Qt、Catch2、Orbit、LibTorch 等），按工作与项目需要随用随查（入口：[[08_第三方库实训/归档说明|扩展总览]]）。

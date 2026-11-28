# 实验工程：C++17内存KV与有界队列关闭

这是可离线构建的教学工程：内存key/value核心、严格行命令CLI、自包含单元与进程集成测试，以及独立bounded_queue/最小worker关闭实验。没有第三方C++库、不下载gtest。**没有TCP监听、数据库、文件持久化、WAL或跨进程去重；数据和request_id历史均在进程退出后消失。** Store只允许单线程、非重入调用；队列线程安全不代表Store线程安全。

## 架构与阅读顺序

```text
include/kv.hpp     Request / Result / Config / Store接口
src/kv.cpp         严格解析、结果格式化、内存操作与去重、提交gate
include/config.hpp + src/config.cpp   命令行配置验证
src/cli.cpp        有界行读取、stdin/stdout、stderr日志与退出码
include/bounded_queue.hpp            独立有界队列模板
tests/test_core.cpp                  6组核心单元
tests/test_queue.cpp                 3组队列/worker单元
tests/integration.cmake              多会话真实CLI集成
tests/mirrors.cmake                  全量源码镜像检查
CMakeLists.txt                       目标依赖与11个CTest入口
verify.ps1 / sync_mirrors.ps1         Windows验证与镜像更新/检查
```

每个cpp/hpp旁的同名md保留**完整源码、全部中文注释**，例如[核心实现镜像](src/kv.md)、[CLI镜像](src/cli.md)、[队列镜像](include/bounded_queue.md)。先读接口再读实现；详细的状态与生命周期图见[架构说明](架构说明.md)。

数据流为 `stdin -> 有界行读取 -> parse -> Request -> Store.apply -> Result -> render -> stdout`；CLI另外向stderr写元数据。core不操作流；bounded_queue不与Store连在一起，worker只对整数求和，以便独立验证关闭。

## Windows快速验证

已在Windows PowerShell 5.1、GCC 13.1.0 MinGW、CMake 4.2.2上执行（脚本采用UTF-8 BOM以同时兼容PowerShell 5.1与PowerShell 7）；确切记录见[验证记录](验证记录.md)。要求CMake>=3.20、支持C++17的g++、mingw32-make在PATH。默认路径中发现不了CMake时脚本使用：

```text
D:/CLion/bin/cmake/win/x64/bin/cmake.exe
D:/CLion/bin/cmake/win/x64/bin/ctest.exe
```

从任意位置进入本实验工程目录后：

```powershell
./sync_mirrors.ps1
./verify.ps1 -Configuration Debug
./verify.ps1 -Configuration Release
```

保存输出的 `BUILD_DIR=...`，后续所有exe从那里启动。脚本先比较原始源码镜像，再把CMakeLists、include、src、tests复制到新建的英文TEMP路径后构建；Debug与Release各自新目录，不混用缓存，不自动删除用户文件。

当前MinGW Makefiles组合直接使用中文绝对源码路径曾报告“No rule to make target”；英文TEMP副本已实际验证可行。TEMP路径若含非ASCII，可指定 `./verify.ps1 -TempRoot D:/Temp`，该目录需可写。所有编译产物在TEMP，**不要把build/exe复制回repo**。

若PowerShell按机器策略阻止脚本，请按本机组织策略运行脚本或使用下面分步命令，不需要修改系统级安全策略。

### 不运行包装脚本的分步入口

以下同样在实验工程目录执行，构建输入暂存到TEMP：

```powershell
$cmake = 'D:/CLion/bin/cmake/win/x64/bin/cmake.exe'
$ctest = 'D:/CLion/bin/cmake/win/x64/bin/ctest.exe'
$stage = Join-Path $env:TEMP ('prj-manual-' + [guid]::NewGuid().ToString('N'))
$source = Join-Path $stage 'source'
$build = Join-Path $stage 'build'
New-Item -ItemType Directory -Path $source -Force | Out-Null
foreach ($part in @('CMakeLists.txt', 'include', 'src', 'tests')) {
    Copy-Item -LiteralPath (Join-Path (Get-Location) $part) -Destination $source -Recurse
}
& $cmake -S $source -B $build -G 'MinGW Makefiles' -DCMAKE_BUILD_TYPE=Debug
if ($LASTEXITCODE -ne 0) { throw 'configure failed' }
& $cmake --build $build --parallel 2
if ($LASTEXITCODE -ne 0) { throw 'build failed' }
& $ctest --test-dir $build --output-on-failure
if ($LASTEXITCODE -ne 0) { throw 'tests failed' }
$build
```

分步入口要求TEMP为英文可写路径。如果CMake不可用，可直接g++编译，仍在**实验工程目录**执行，保持输入路径相对且输出位于TEMP：

```powershell
$direct = Join-Path $env:TEMP ('prj-gpp-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $direct | Out-Null
g++ -std=c++17 -O2 -Wall -Wextra -Wpedantic -Iinclude src/kv.cpp src/config.cpp src/cli.cpp -o "$direct/kv_cli.exe"
if ($LASTEXITCODE -ne 0) { throw 'CLI compile failed' }
g++ -std=c++17 -O2 -Wall -Wextra -Wpedantic -Iinclude src/kv.cpp src/config.cpp tests/test_core.cpp -o "$direct/test_core.exe"
if ($LASTEXITCODE -ne 0) { throw 'core compile failed' }
g++ -std=c++17 -O2 -Wall -Wextra -Wpedantic -pthread -Iinclude tests/test_queue.cpp -o "$direct/test_queue.exe"
if ($LASTEXITCODE -ne 0) { throw 'queue compile failed' }
& "$direct/test_core.exe"
if ($LASTEXITCODE -ne 0) { throw 'core tests failed' }
& "$direct/test_queue.exe"
if ($LASTEXITCODE -ne 0) { throw 'queue tests failed' }
```

直接g++路径没有CTest的外层进程超时，也不自动执行CMake集成和镜像检查；正常环境优先完整CTest入口。CLI集成可单独运行：`& $cmake "-DCLI=$direct/kv_cli.exe" "-DWORK=$direct/integration" -P ./tests/integration.cmake`。其他平台可使用CMake目标，但本批未验证Linux、macOS或MSVC。

## 精确命令与结果约定

```text
id SET key value
id GET key
id DELETE key
```

- 操作必须大写；每字段间恰好一个ASCII空格，无首尾空格。不接受多余字段、tab、引号语法、空key/空value、控制字符或非ASCII字节。引号若出现只是普通可打印token字符，不会包围空格。
- ID为1~32字节，限定 `[A-Za-z0-9_-]`；key为1~64字节；value为1~256字节。key/value允许ASCII33~126，区分大小写。上限按字节计算。
- 输入行不含行结束符最多512字节。CLI接受LF、CRLF，以及EOF前没有换行的最后一条；空行INVALID。超长行只保留有界前缀，消耗整条坏行后继续处理下一行。
- 每行输出 `id<TAB>STATUS<TAB>value或-<TAB>replayed=0或1`。SET/DELETE成功没有value；GET成功返回value；失败没有value。合法值`-`由STATUS=OK区别于无值。坏输入不回显原文，ID为`-`。

状态名为OK、NOT_FOUND、INVALID、CONFLICT、CAPACITY、HISTORY_FULL、FAULT。Result结构中的optional值和枚举比展示文本更明确。FAULT只通过核心构造参数CommitGate注入，CLI没有隐藏故障开关。

### 幂等与两个容量上限

| 条件 | 确切行为 |
| --- | --- |
| 同一进程内同ID、同操作/key/value | 返回第一次结果并置replayed=1，不再执行，包括旧GET值与旧失败结果 |
| 同ID、不同任一载荷字段 | CONFLICT，原数据和原历史不变 |
| 新key且当前数据条目已达cap | CAPACITY；更新已存在key允许；DELETE可释放数据条目 |
| 新ID且history已满 | HISTORY_FULL；不执行、不自动清理；已有ID重放/冲突判断仍有效 |
| NOT_FOUND或CAPACITY | 首次结果记入history；条件变化后同ID仍是旧结果，重新发起用新ID |
| INVALID、CONFLICT、HISTORY_FULL、提交前FAULT | 不新增history；CONFLICT不覆盖旧记录 |
| 重启 | **data和history全部丢失，无跨重启幂等保证** |

检查顺序为合法性→旧ID重放/冲突→新ID历史容量→计算业务容量与结果→提交前gate→统一提交。cap与history是条目数限制，不是精确内存配额。无自动过期或淘汰，因此达到history后只能继续重放旧请求或结束会话；不要把重启清空当恢复方案。

每个新ID通过副本准备两张map后交换，开销O(N+H)及字符串复制；重放不重新执行。这个直观方案服务于一致性教学，未声称高吞吐。分配或回调异常发生在交换前时保留原状态，异常继续传播；CLI对意外异常输出固定诊断并退出3。

## 配置、日志与退出码

`kv_cli [--cap N] [--history N] [--log-level info|error]`；默认128、1024、info。N为1~100000十进制整数，拒绝正负号、前导零、尾部垃圾、溢出、未知参数和重复参数。`--help`必须单独使用。只有命令行来源，没有环境变量或配置文件覆盖。

stderr默认记录启动参数和请求ID、枚举状态、重放标记；不记录key、value、原始坏输入或未知参数值。error级只省略正常成功及启动信息，仍记录错误。stdout只保留协议响应。

| 退出码 | 含义 |
| --- | --- |
| 0 | 所有请求OK，或空输入/help成功 |
| 1 | 会话有业务错误或INVALID；其余行仍处理 |
| 2 | 配置非法；未读取业务请求 |
| 3 | 意外异常或流I/O失败；不保证结果已送达 |

```powershell
$build = '填入 BUILD_DIR'
@('a SET course cpp17', 'b GET course', 'a SET course cpp17', 'c DELETE course') |
    & "$build/kv_cli.exe" --cap 2 --history 16
$LASTEXITCODE
```

四条均OK，第三条重放；退出0。让同ID的value不同会出现CONFLICT并使整场会话退出1。stdin可无限等待用户输入，本CLI没有请求级I/O超时；有限deadline是队列API与测试进程的边界。

## 队列与最小worker

`bounded_queue<T>`接受正容量，要求T移动构造不抛异常。push_until/pop_until使用steady_clock绝对deadline与条件谓词；timeout不是硬实时保证。条件已就绪时，即使deadline已到也可立即成功。

close幂等、拒绝新push、notify_all唤醒等待push/pop；pop继续FIFO排空，空且已关闭才返回closed。按值传入push意味着move进来的对象即使失败也已被消耗；需要保留失败任务必须另设计返回所有权。调用方负责close、join全部使用者，再析构队列。

worker测试只消费整数1/2/3，close后排空并join，断言数量3、总和6以及新push拒绝。它不处理真实网络请求，不是生产线程池，也不能强制取消任意阻塞任务。

## 测试与镜像维护

11个CTest入口：core.parser、operations、idempotency、capacity、fault、config；queue.basic、wakeups、worker；cli.integration；source.mirrors。单元/镜像8秒超时，集成外层30秒，单个CLI子进程3秒；queue辅助操作2秒deadline，关闭后检查1秒内就绪。

集成含成功、ID冲突、数据满及history满重放、错误日志、无效命令、长行后恢复、CRLF/EOF、空输入、静默成功、错误配置、重复配置、两个进程重启与help。测试不用assert，Release仍执行断言。没有分配器级、真实断电、TCP或数据库注入，也未运行sanitizer。

更新源码后显式执行 `./sync_mirrors.ps1 -Update`，随后 `./sync_mirrors.ps1` 检查；CTest也逐字比较完整镜像。不要只摘部分函数到md或省略中文注释。源文件采用UTF-8；若编辑器自动换行格式，镜像要同时更新。

只有实验子目录构建输入参与验证，不依赖八股验证器、全局导航、父目录CMake工程或网络下载。实际运行证据、已知限制及工具链问题统一见[验证记录](验证记录.md)。

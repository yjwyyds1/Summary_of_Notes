# config.hpp

完整源码镜像（包含全部中文注释）。修改源码后运行 `./sync_mirrors.ps1 -Update`，检查用 `./sync_mirrors.ps1`。

```cpp
#pragma once
#include "kv.hpp"
#include <string>
#include <vector>

namespace lab {
struct ConfigResult {
    bool ok = false;
    bool help = false;
    Config config;
    std::string error;
};
// 参数只来自命令行；没有隐藏的环境变量或配置文件覆盖顺序。
ConfigResult parse_config(const std::vector<std::string>& args);
} // namespace lab
```

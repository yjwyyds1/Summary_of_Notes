# D15 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
#include <algorithm>
#include <iostream>
#include <string>
#include <vector>

// 教学模型，不调用 CMake。只演示“自身设置”和“公开使用要求”分开存放。
struct Target {
    std::string name;
    std::vector<std::string> private_options;
    std::vector<std::string> public_options;
};

int main() {
    const Target library{"totals", {"implementation"}, {"cxx_std_17", "TOTALS_SCALE=2"}};
    const Target app{"app", {"app_only"}, {}};
    auto app_options = app.private_options;
    // 实际 CMake 有依赖图和多种属性；本模型只复制公开列表。
    app_options.insert(app_options.end(), library.public_options.begin(),
                       library.public_options.end());
    const bool leaked = std::find(app_options.begin(), app_options.end(),
                                  "implementation") != app_options.end();
    std::cout << "library-private=" << library.private_options.size()
              << " app-options=" << app_options.size() << '\n';
    for (const auto& option : app_options) std::cout << option << '\n';
    return !leaked && app_options.size() == 3 ? 0 : 1;
}
```

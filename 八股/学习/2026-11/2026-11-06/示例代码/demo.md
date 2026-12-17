# D18 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
#include <iostream>
#include <sstream>
#include <string>

// 跨平台流模型：所有阶段在同一进程内顺序执行，不创建Linux管道或子进程。
void produce(std::ostream& data, std::ostream& diagnostics) {
    data << "INFO start\nERR disk\nERR timeout\n";
    diagnostics << "producer: 3 records\n";  // 诊断不混入数据协议
}

int filter_errors(std::istream& input, std::ostream& output) {
    int count = 0;
    std::string line;
    while (std::getline(input, line)) {
        if (line.rfind("ERR ", 0) == 0) {  // 前缀匹配，位置0表示开头
            output << line << '\n';
            ++count;
        }
    }
    return count;
}

int main() {
    std::ostringstream data, diagnostics, selected;
    produce(data, diagnostics);
    std::istringstream input(data.str());  // 复制文本作为下一阶段输入
    const int count = filter_errors(input, selected);
    std::cout << "filtered=" << count << '\n' << selected.str();
    std::cout << diagnostics.str();  // 为展示单独打印；实际可交给cerr
    return count == 2 && selected.str() == "ERR disk\nERR timeout\n" ? 0 : 1;
}
```

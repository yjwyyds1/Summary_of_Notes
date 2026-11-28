# D20 示例源码镜像

下面代码块与 demo.cpp 逐字一致（含末尾换行）。

```cpp
#include <array>
#include <cstddef>
#include <iostream>
#include <map>
#include <memory>

// 教学页为4字节，不是Linux真实页大小；没有调用mmap/fork或创建线程。
struct Page { std::array<char, 4> bytes{}; };
struct AddressSpace { std::map<std::size_t, std::shared_ptr<Page>> pages; };

char read_byte(const AddressSpace& space, std::size_t address) {
    // at检查映射是否存在；本模型只访问显式映射页。
    return space.pages.at(address / 4)->bytes.at(address % 4);
}

void write_byte(AddressSpace& space, std::size_t address, char value) {
    auto& page = space.pages.at(address / 4);  // 引用表项，不增加共享计数
    if (!page.unique()) {
        page = std::make_shared<Page>(*page);  // 写前复制该页，其他映射不变
    }
    page->bytes.at(address % 4) = value;
}

int main() {
    AddressSpace parent;
    parent.pages.emplace(1, std::make_shared<Page>());
    write_byte(parent, 6, 'A');  // 页号1、页内偏移2
    AddressSpace child = parent;  // 独立映射表，暂时共享底层页
    std::cout << "before parent=" << read_byte(parent, 6)
              << " child=" << read_byte(child, 6) << '\n';
    write_byte(child, 6, 'B');
    std::cout << "after parent=" << read_byte(parent, 6)
              << " child=" << read_byte(child, 6) << '\n';
    AddressSpace& thread_view = parent;  // 顺序执行的共享视图，不是真实线程
    write_byte(thread_view, 6, 'C');
    std::cout << "shared-view parent=" << read_byte(parent, 6)
              << " child=" << read_byte(child, 6) << '\n';
    return read_byte(parent, 6) == 'C' && read_byte(child, 6) == 'B' ? 0 : 1;
}
```

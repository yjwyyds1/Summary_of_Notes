```cpp
#include <cassert>
#include <iostream>
#include <string>
#include <string_view> // C++17 的非拥有字符视图。

struct Trace {
    int id;
    explicit Trace(int number) : id{number} {
        std::cout << "construct " << id << '\n';
    }
    ~Trace() { // 析构函数由离开作用域的清理过程调用。
        std::cout << "destroy " << id << '\n';
    }
};

int make_number() {
    int local{42};
    return local; // 按值返回；调用者不借用这个局部对象。
}

int main() {
    Trace outer{1};
    {
        Trace inner{2};
        int value{make_number()};
        int* borrowed{&value}; // & 在表达式中取地址。
        assert(*borrowed == 42); // * 在表达式中通过地址访问对象。
        int& alias{value}; // & 在类型声明中建立引用别名。
        alias = 43;
        assert(*borrowed == 43);
        std::string owner{"alpha"};
        std::string_view part{owner.data(), 3}; // 只观察前三个字符，不复制字符。
        assert(part == "alp");
        std::cout << "value=" << value << " view=" << part << '\n';
        borrowed = nullptr; // 清空这个指针，不会销毁 value，也不修改其他别名。
        assert(borrowed == nullptr); // 空指针只比较，不解引用。
    } // inner 在此自动析构，owner 和 value 也结束本块内的使用。
    std::cout << "after inner\n";
    return 0; // outer 随 main 的局部清理而析构。
}
```

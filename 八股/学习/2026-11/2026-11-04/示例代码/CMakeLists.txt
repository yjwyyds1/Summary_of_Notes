cmake_minimum_required(VERSION 3.16)
project(lesson16 LANGUAGES CXX)
add_executable(count_test demo.cpp)
target_compile_features(count_test PRIVATE cxx_std_17)
enable_testing()
# CTest 将目标名解析为构建后可执行文件的实际路径。
add_test(NAME equal_count COMMAND count_test)

cmake_minimum_required(VERSION 3.16)
project(lesson15 LANGUAGES CXX)
# 目标而非全局变量承载包含路径、宏与标准。
add_library(totals STATIC src/totals.cpp)
target_include_directories(totals PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/include")
target_compile_features(totals PUBLIC cxx_std_17)
target_compile_definitions(totals PUBLIC TOTALS_SCALE=2)
add_executable(app main.cpp)
target_link_libraries(app PRIVATE totals)

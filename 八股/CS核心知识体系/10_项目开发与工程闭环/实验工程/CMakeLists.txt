cmake_minimum_required(VERSION 3.20)
project(prj_memory_kv VERSION 1.0 LANGUAGES CXX)

set(CMAKE_CXX_EXTENSIONS OFF)
set(THREADS_PREFER_PTHREAD_FLAG ON)
find_package(Threads REQUIRED)

# 所有编译选项作用于 target，不污染调用方的全局 flags。
add_library(lab_options INTERFACE)
target_compile_features(lab_options INTERFACE cxx_std_17)
if(MSVC)
    target_compile_options(lab_options INTERFACE /W4 /utf-8)
else()
    target_compile_options(lab_options INTERFACE -Wall -Wextra -Wpedantic)
endif()

add_library(kv_core src/kv.cpp src/config.cpp)
target_include_directories(kv_core PUBLIC "${CMAKE_CURRENT_SOURCE_DIR}/include")
target_link_libraries(kv_core PUBLIC lab_options)
add_executable(kv_cli src/cli.cpp)
target_link_libraries(kv_cli PRIVATE kv_core)

include(CTest)
if(BUILD_TESTING)
    add_executable(test_core tests/test_core.cpp)
    target_link_libraries(test_core PRIVATE kv_core)
    foreach(case IN ITEMS parser operations idempotency capacity fault config)
        add_test(NAME "core.${case}" COMMAND test_core "${case}")
        set_tests_properties("core.${case}" PROPERTIES TIMEOUT 8 LABELS unit)
    endforeach()

    add_executable(test_queue tests/test_queue.cpp)
    target_include_directories(test_queue PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/include")
    target_link_libraries(test_queue PRIVATE lab_options Threads::Threads)
    foreach(case IN ITEMS basic wakeups worker)
        add_test(NAME "queue.${case}" COMMAND test_queue "${case}")
        set_tests_properties("queue.${case}" PROPERTIES TIMEOUT 8 LABELS "unit;concurrency")
    endforeach()

    add_test(NAME cli.integration COMMAND "${CMAKE_COMMAND}"
        "-DCLI=$<TARGET_FILE:kv_cli>" "-DWORK=${CMAKE_CURRENT_BINARY_DIR}/integration"
        -P "${CMAKE_CURRENT_SOURCE_DIR}/tests/integration.cmake")
    set_tests_properties(cli.integration PROPERTIES TIMEOUT 30 LABELS integration)
    add_test(NAME source.mirrors COMMAND "${CMAKE_COMMAND}"
        "-DROOT=${CMAKE_CURRENT_SOURCE_DIR}"
        -P "${CMAKE_CURRENT_SOURCE_DIR}/tests/mirrors.cmake")
    set_tests_properties(source.mirrors PROPERTIES TIMEOUT 8 LABELS documentation)
endif()

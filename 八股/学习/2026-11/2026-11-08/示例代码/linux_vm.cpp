// Linux专用探针；Windows未编译、未运行，不用于演示真实多线程。
#include <cerrno>
#include <cstdio>
#include <sys/mman.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

int main() {
    const long page_size = sysconf(_SC_PAGESIZE);
    if (page_size <= 0) { std::fprintf(stderr, "invalid page size\n"); return 1; }
    const auto length = static_cast<std::size_t>(page_size);
    void* region = mmap(nullptr, length, PROT_READ | PROT_WRITE,
                        MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (region == MAP_FAILED) { std::perror("mmap"); return 1; }
    auto* value = static_cast<unsigned char*>(region);
    value[0] = 7;
    const pid_t child = fork();
    if (child == -1) { std::perror("fork"); munmap(region, length); return 1; }
    if (child == 0) {
        value[0] = 9;  // 私有映射的子进程修改不应覆盖父进程的值
        _exit(value[0] == 9 ? 0 : 1);
    }
    int status = 0;
    pid_t waited;
    do { waited = waitpid(child, &status, 0); }
    while (waited == -1 && errno == EINTR);
    if (waited == -1) { std::perror("waitpid"); munmap(region, length); return 1; }
    const bool ok = WIFEXITED(status) && WEXITSTATUS(status) == 0 && value[0] == 7;
    std::printf("parent=%u child_ok=%d\n", static_cast<unsigned>(value[0]), ok ? 1 : 0);
    if (munmap(region, length) == -1) { std::perror("munmap"); return 1; }
    return ok ? 0 : 1;
}

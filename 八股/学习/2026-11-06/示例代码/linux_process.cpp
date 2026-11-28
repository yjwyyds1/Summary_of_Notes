// Linux/POSIX 专用；本机Windows未编译、未运行。
#include <cerrno>
#include <cstdio>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

int main() {
    const pid_t child = fork();
    if (child == -1) { std::perror("fork"); return 1; }
    if (child == 0) {
        // exec成功不返回；结尾空指针终止参数列表。
        execl("/bin/printf", "printf", "%s\n", "child image",
              static_cast<char*>(nullptr));
        std::perror("execl");  // 只有失败才执行这里
        _exit(127);  // 不重新刷新从父进程复制来的stdio缓冲
    }
    int status = 0;
    pid_t result;
    do { result = waitpid(child, &status, 0); }
    while (result == -1 && errno == EINTR);
    if (result == -1) { std::perror("waitpid"); return 1; }
    if (WIFEXITED(status)) return WEXITSTATUS(status);
    if (WIFSIGNALED(status)) {
        std::fprintf(stderr, "child killed by signal %d\n", WTERMSIG(status));
    }
    return 1;
}

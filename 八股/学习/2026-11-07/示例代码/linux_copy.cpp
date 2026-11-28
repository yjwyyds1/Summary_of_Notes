// Linux/POSIX专用，未在本机Windows编译或运行；面向阻塞的普通文件复制。
#include <cerrno>
#include <cstddef>
#include <cstdio>
#include <fcntl.h>
#include <unistd.h>

int main(int argc, char* argv[]) {
    if (argc != 2) { std::fprintf(stderr, "usage: copy_demo input\n"); return 2; }
    const int fd = open(argv[1], O_RDONLY);
    if (fd == -1) { std::perror("open"); return 1; }  // 0也可能合法
    char buffer[16];
    for (;;) {
        const ssize_t count = read(fd, buffer, sizeof buffer);
        if (count == 0) break;  // 本次请求长度为正，普通文件EOF
        if (count == -1) {
            if (errno == EINTR) continue;
            std::perror("read");
            close(fd);
            return 1;
        }
        std::size_t done = 0;
        const auto total = static_cast<std::size_t>(count);
        while (done < total) {
            const ssize_t written = write(STDOUT_FILENO, buffer + done, total - done);
            if (written == -1) {
                if (errno == EINTR) continue;
                std::perror("write");  // EAGAIN不在本课阻塞循环里忙重试
                close(fd);
                return 1;
            }
            if (written == 0) {
                std::fprintf(stderr, "write made no progress\n");
                close(fd);
                return 1;
            }
            done += static_cast<std::size_t>(written);
        }
    }
    // 不盲目重试close；这不是持久化承诺，也没有关闭调用者的stdout。
    if (close(fd) == -1) { std::perror("close"); return 1; }
    return 0;
}

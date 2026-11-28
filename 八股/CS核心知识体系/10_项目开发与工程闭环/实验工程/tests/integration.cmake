cmake_minimum_required(VERSION 3.20)
if(NOT DEFINED CLI OR NOT DEFINED WORK)
    message(FATAL_ERROR "CLI and WORK are required")
endif()
file(MAKE_DIRECTORY "${WORK}")

# 执行真实 CLI；比较完整 stdout 与退出码，子进程最多运行 3 秒。
function(run_case name input expected exit_code)
    file(WRITE "${WORK}/${name}.in" "${input}")
    execute_process(COMMAND "${CLI}" ${ARGN}
        INPUT_FILE "${WORK}/${name}.in"
        OUTPUT_VARIABLE out ERROR_VARIABLE err RESULT_VARIABLE rc TIMEOUT 3)
    string(REPLACE "\r\n" "\n" out "${out}")
    if(NOT "${rc}" STREQUAL "${exit_code}" OR NOT "${out}" STREQUAL "${expected}")
        message(FATAL_ERROR "${name}: rc=${rc} expected=${exit_code}\nstdout=[${out}]\nstderr=[${err}]")
    endif()
    set(LAST_ERR "${err}" PARENT_SCOPE)
    message(STATUS "PASS ${name}")
endfunction()

run_case(happy "a SET k secret\nb GET k\nc DELETE k\n"
    "a\tOK\t-\treplayed=0\nb\tOK\tsecret\treplayed=0\nc\tOK\t-\treplayed=0\n" 0)
if(NOT LAST_ERR MATCHES "request_id=a code=OK" OR LAST_ERR MATCHES "secret")
    message(FATAL_ERROR "request log missing or payload leaked")
endif()
run_case(conflict "a SET k old\na SET k old\na SET k new\nb GET k\n"
    "a\tOK\t-\treplayed=0\na\tOK\t-\treplayed=1\na\tCONFLICT\t-\treplayed=0\nb\tOK\told\treplayed=0\n" 1)
run_case(capacity "a SET k v\nb SET z x\na SET k v\nc GET k\n"
    "a\tOK\t-\treplayed=0\nb\tCAPACITY\t-\treplayed=0\na\tOK\t-\treplayed=1\nc\tOK\tv\treplayed=0\n" 1 --cap 1)
run_case(history "a SET k v\nb DELETE k\na SET k v\na SET k x\n"
    "a\tOK\t-\treplayed=0\nb\tHISTORY_FULL\t-\treplayed=0\na\tOK\t-\treplayed=1\na\tCONFLICT\t-\treplayed=0\n" 1 --history 1)
run_case(invalid "a SET k\na  GET k\na GET k tail\na set k v\na SET k v\nb GET k\n"
    "-\tINVALID\t-\treplayed=0\n-\tINVALID\t-\treplayed=0\n-\tINVALID\t-\treplayed=0\n-\tINVALID\t-\treplayed=0\na\tOK\t-\treplayed=0\nb\tOK\tv\treplayed=0\n" 1)
string(REPEAT "x" 10000 long_line)
run_case(long_line "${long_line}\na SET k v\nb GET k\n"
    "-\tINVALID\t-\treplayed=0\na\tOK\t-\treplayed=0\nb\tOK\tv\treplayed=0\n" 1)
run_case(crlf_eof "a SET k v\r\nb GET k"
    "a\tOK\t-\treplayed=0\nb\tOK\tv\treplayed=0\n" 0)
run_case(empty "" "" 0 --log-level error)
if(NOT "${LAST_ERR}" STREQUAL "")
    message(FATAL_ERROR "quiet empty session logged unexpectedly")
endif()
run_case(quiet "a SET k secret\n" "a\tOK\t-\treplayed=0\n" 0 --log-level error)
if(NOT "${LAST_ERR}" STREQUAL "")
    message(FATAL_ERROR "info log was not suppressed")
endif()
run_case(error_log "a GET missing\n" "a\tNOT_FOUND\t-\treplayed=0\n" 1 --log-level error)
if(NOT LAST_ERR MATCHES "level=error.*request_id=a code=NOT_FOUND")
    message(FATAL_ERROR "error log missing")
endif()
run_case(bad_config "a SET k v\n" "" 2 --cap -1)
if(NOT LAST_ERR MATCHES "event=config")
    message(FATAL_ERROR "configuration error missing")
endif()
run_case(repeated_config "" "" 2 --cap 1 --cap 2)
# 两次 run_case 启动两个独立进程：验证数据及去重账本都不跨重启。
run_case(restart_write "same SET k v\n" "same\tOK\t-\treplayed=0\n" 0)
run_case(restart_read "same GET k\n" "same\tNOT_FOUND\t-\treplayed=0\n" 1)
execute_process(COMMAND "${CLI}" --help OUTPUT_VARIABLE help ERROR_VARIABLE err
    RESULT_VARIABLE rc TIMEOUT 3)
if(NOT rc EQUAL 0 OR NOT help MATCHES "Usage: kv_cli" OR NOT "${err}" STREQUAL "")
    message(FATAL_ERROR "help contract failed")
endif()
message(STATUS "PASS help")

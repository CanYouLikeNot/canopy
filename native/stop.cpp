#include "stop.h"
#include "process.hpp"
#include <cerrno>
#include <ctime>
#include <memory>
#include <signal.h>

// This file is linked into the Mac executable only. No CLI, Node add-on,
// URL handler or MCP implementation can send a signal through the bridge.
using namespace canopy::process;
struct CanopyStop {
    Instance entry;
    audit_token_t token{};
    uint64_t created = 0;
    int pid = 0;
    int mode = 0;
    bool spent = false;
};
namespace {
bool tokenFor(int pid, audit_token_t& token) {
    mach_port_t name = MACH_PORT_NULL;
    if (task_name_for_pid(mach_task_self(), pid, &name) != KERN_SUCCESS)
        return false;
    mach_msg_type_number_t length = TASK_AUDIT_TOKEN_COUNT;
    const auto ok = task_info(name, TASK_AUDIT_TOKEN, reinterpret_cast<task_info_t>(&token), &length);
    mach_port_deallocate(mach_task_self(), name);
    return ok == KERN_SUCCESS && length == TASK_AUDIT_TOKEN_COUNT;
}
bool valid(CanopyStop& stop) {
    Instance current;
    if (!current.load(stop.pid) || current.protection != Allowed || current.key != stop.entry.key ||
        current.path != stop.entry.path ||
        current.ru.ri_proc_start_abstime != stop.entry.ru.ri_proc_start_abstime)
        return false;
    char path[PROC_PIDPATHINFO_MAXSIZE] = {};
    return proc_pidpath_audittoken(&stop.token, path, sizeof(path)) > 0 && current.path == path;
}
} // namespace
CanopyStop* canopy_prepare_stop(int pid, const char* expected, int force) {
    try {
        if (pid <= 1 || pid == getpid() || !expected || (force != 0 && force != 1))
            return nullptr;
        auto stop = std::make_unique<CanopyStop>();
        stop->pid = pid;
        stop->mode = force ? SIGKILL : SIGTERM;
        if (!stop->entry.load(pid) || stop->entry.protection != Allowed || stop->entry.key != expected ||
            !tokenFor(pid, stop->token) || !valid(*stop))
            return nullptr;
        stop->created = clock_gettime_nsec_np(CLOCK_MONOTONIC);
        return stop.release();
    } catch (...) {
        return nullptr;
    }
}
const char* canopy_stop_path(const CanopyStop* stop) {
    return stop ? stop->entry.path.c_str() : nullptr;
}
int canopy_submit_stop(CanopyStop* stop) {
    if (!stop || stop->spent)
        return EINVAL;
    stop->spent = true;
    try {
        if (clock_gettime_nsec_np(CLOCK_MONOTONIC) - stop->created > 90ull * 1000000000)
            return ETIMEDOUT;
        if (!valid(*stop))
            return ESRCH;
        // macOS checks the PID generation again inside the signal operation.
        // Never retry against a bare PID or escalate an ignored termination.
        const int result = proc_signal_with_audittoken(&stop->token, stop->mode);
        return result < 0 ? (errno ? errno : EPERM) : result;
    } catch (...) {
        return EINVAL;
    }
}
int canopy_original_ended(const CanopyStop* stop) {
    if (!stop)
        return -1;
    proc_bsdinfo b{};
    errno = 0;
    if (proc_pidinfo(stop->pid, PROC_PIDTBSDINFO, 0, &b, sizeof(b)) != sizeof(b))
        return errno == ESRCH ? 1 : -1;
    if (b.pbi_status == SZOMB || b.pbi_start_tvsec * 1000000ull + b.pbi_start_tvusec != stop->entry.start)
        return 1;
    char path[PROC_PIDPATHINFO_MAXSIZE] = {};
    return proc_pidpath_audittoken(const_cast<audit_token_t*>(&stop->token), path, sizeof(path)) > 0 ? 0 : -1;
}
void canopy_discard_stop(CanopyStop* stop) {
    delete stop;
}

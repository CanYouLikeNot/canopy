#pragma once
// Shared process identity and eligibility checks. Only the installed Mac
// window links the implementation that can send a signal.
#include <array>
#include <charconv>
#include <cstdint>
#include <cstring>
#include <libproc.h>
#include <mach/mach.h>
#include <string>
#include <string_view>
#include <sys/proc.h>
#include <sys/resource.h>
#include <sys/sysctl.h>
#include <unistd.h>

namespace canopy::process {
using std::string;
using std::string_view;

inline string pathFor(int pid) {
    char path[PROC_PIDPATHINFO_MAXSIZE] = {};
    if (pid < 1 || proc_pidpath(pid, path, sizeof(path)) <= 0)
        return {};
    return string(path, strnlen(path, sizeof(path)));
}
inline string_view leaf(string_view path) {
    return path.substr(path.find_last_of('/') + 1);
}
inline string keyFor(int pid, uint64_t start, const rusage_info_v4* usage) {
    constexpr char hex[] = "0123456789abcdef";
    string out = std::to_string(pid) + "-" + std::to_string(start) + "-";
    if (!usage)
        return out + "limited";
    for (const auto ch : usage->ri_uuid) {
        out += hex[ch >> 4];
        out += hex[ch & 15];
    }
    return out;
}
inline bool canopyProgram(string_view path) {
    const auto file = leaf(path);
    return file == "Canopy" || file.starts_with("Canopy 2") || file == "Canopy Test" ||
           file == "canopy-scan" || file == "canopy-transfer" ||
           (path.find("/Canopy 2.") != string_view::npos && path.find(".app/Contents/") != string_view::npos);
}
inline bool sessionProgram(string_view path) {
    const auto name = leaf(path);
    for (auto critical : {"loginwindow", "WindowServer", "launchd", "kernel_task", "Finder", "Dock",
                          "SystemUIServer", "ControlCenter", "UserEventAgent", "runningboardd", "tccd",
                          "securityd", "trustd", "CoreServicesUIAgent", "authd", "login", "logind"})
        if (name == critical)
            return true;
    return (path.starts_with("/System/") && !path.starts_with("/System/Applications/")) ||
           path.starts_with("/usr/libexec/") || path.starts_with("/usr/sbin/") || path.starts_with("/sbin/");
}
// A code of zero only indicates eligibility for a review. The window re-reads
// every field and obtains a kernel audit token independently of the renderer.
enum Guard { Allowed, Foreign, System, Canopy, Unavailable };
inline Guard guard(int pid, uid_t uid, uint32_t flags, bool stable, string_view path, bool appChild) {
    if (pid <= 1 || !uid || (flags & PROC_FLAG_SYSTEM))
        return System;
    if (uid != getuid() || uid != geteuid())
        return Foreign;
    if (path.empty() || !stable || (flags & (PROC_FLAG_INEXIT | PROC_FLAG_PSUGID)))
        return Unavailable;
    if (pid == getpid() || canopyProgram(path) || appChild)
        return Canopy;
    if (sessionProgram(path))
        return System;
    return Allowed;
}
struct Instance {
    proc_bsdinfo b{};
    rusage_info_v4 ru{};
    string path;
    string key;
    uint64_t start = 0;
    Guard protection = Unavailable;
    bool load(int pid) {
        if (pid < 1 || proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &b, sizeof(b)) != sizeof(b) ||
            b.pbi_pid != static_cast<uint32_t>(pid) || b.pbi_status == SZOMB)
            return false;
        path = pathFor(pid);
        if (path.empty() || proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t*)&ru))
            return false;
        start = b.pbi_start_tvsec * 1000000ull + b.pbi_start_tvusec;
        key = keyFor(pid, start, &ru);
        const bool stable = start && b.pbi_ruid == b.pbi_uid && b.pbi_svuid == b.pbi_uid;
        protection = guard(pid, b.pbi_uid, b.pbi_flags, stable, path, canopyProgram(pathFor(b.pbi_ppid)));
        return true;
    }
};
} // namespace canopy::process

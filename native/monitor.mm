#include "monitor.h"
#include "process.hpp"
#import <Foundation/Foundation.h>
#include <algorithm>
#include <cerrno>
#include <dlfcn.h>
#include <mach/mach_time.h>
#include <stdexcept>
#include <vector>

namespace {
using namespace canopy::process;
template <class T> bool sysval(const char* name, T& data) {
    size_t length = sizeof(T);
    return sysctlbyname(name, &data, &length, nullptr, 0) == 0 && length == sizeof(T);
}
std::vector<kinfo_proc> processes() {
    int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_ALL, 0};
    for (int attempt = 0; attempt < 3; ++attempt) {
        size_t bytes = 0;
        if (sysctl(mib, 4, nullptr, &bytes, nullptr, 0) < 0 || !bytes)
            break;
        std::vector<kinfo_proc> rows(bytes / sizeof(kinfo_proc) + 64);
        bytes = rows.size() * sizeof(kinfo_proc);
        if (!sysctl(mib, 4, rows.data(), &bytes, nullptr, 0)) {
            rows.resize(bytes / sizeof(kinfo_proc));
            return rows;
        }
        if (errno != ENOMEM)
            break;
    }
    throw std::runtime_error("Process list unavailable");
}
void quote(string& out, string_view value) {
    out += '"';
    // A command name may be truncated within a code point. Never let a
    // single broken name invalidate a complete snapshot.
    if (std::any_of(value.begin(), value.end(), [](unsigned char c) { return c >= 128; }) &&
        ![[NSString alloc] initWithBytes:value.data() length:value.size() encoding:NSUTF8StringEncoding])
        value = "Unnamed";
    for (const unsigned char c : value) {
        if (c == '"' || c == '\\')
            out += '\\';
        out += c < 32 || c == 127 ? ' ' : static_cast<char>(c);
    }
    out += '"';
}
struct Host {
    mach_port_t port = mach_host_self();
    ~Host() { mach_port_deallocate(mach_task_self(), port); }
};
// Detailed numeric counters for one selected instance. The kernel's task
// name port permits statistics only. No task memory, argv or environment
// data is requested. A failed check leaves the extra counters unavailable.
string memoryDetail(int pid, const string& key, const string& path) {
    mach_port_t port = MACH_PORT_NULL;
    if (task_name_for_pid(mach_task_self(), pid, &port) != KERN_SUCCESS)
        return {};
    task_vm_info_data_t vm{};
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    audit_token_t token{};
    mach_msg_type_number_t length = TASK_AUDIT_TOKEN_COUNT;
    const bool ok =
        task_info(port, TASK_AUDIT_TOKEN, reinterpret_cast<task_info_t>(&token), &length) == KERN_SUCCESS &&
        length == TASK_AUDIT_TOKEN_COUNT &&
        task_info(port, TASK_VM_INFO, reinterpret_cast<task_info_t>(&vm), &count) == KERN_SUCCESS &&
        count >= TASK_VM_INFO_REV1_COUNT;
    mach_port_deallocate(mach_task_self(), port);
    if (!ok)
        return {};
    char verified[PROC_PIDPATHINFO_MAXSIZE] = {};
    Instance current;
    if (proc_pidpath_audittoken(&token, verified, sizeof(verified)) <= 0 || path != verified ||
        !current.load(pid) || current.key != key || current.path != path || current.b.pbi_uid != getuid())
        return {};
    string result = ",\"selectedMemory\":{\"identity\":\"" + key + "\"";
    const auto metric = [&](const char* field, auto value) {
        result += ",\"";
        result += field;
        result += "\":";
        result += std::to_string(value);
    };
    metric("residentPeak", vm.resident_size_peak);
    metric("compressed", vm.compressed);
    metric("compressedPeak", vm.compressed_peak);
    metric("internal", vm.internal);
    metric("external", vm.external);
    metric("reusable", vm.reusable);
    metric("regions", vm.region_count);
    if (count >= TASK_VM_INFO_REV3_COUNT) {
        metric("graphics", vm.ledger_tag_graphics_footprint);
        metric("media", vm.ledger_tag_media_footprint);
        metric("neural", vm.ledger_tag_neural_footprint);
    }
    result += '}';
    return result;
}
string snapshot(string_view focus) {
    Host host;
    vm_statistics64_data_t vm{};
    host_cpu_load_info_data_t cpu{};
    mach_msg_type_number_t vmCount = HOST_VM_INFO64_COUNT;
    mach_msg_type_number_t cpuCount = HOST_CPU_LOAD_INFO_COUNT;
    uint64_t ram = 0;
    int cores = 0, pressure = 0;
    xsw_usage swap{};
    if (!sysval("hw.memsize", ram) || !ram ||
        host_statistics64(host.port, HOST_VM_INFO64, (host_info64_t)&vm, &vmCount) != KERN_SUCCESS ||
        host_statistics(host.port, HOST_CPU_LOAD_INFO, (host_info_t)&cpu, &cpuCount) != KERN_SUCCESS)
        throw std::runtime_error("Host counters unavailable");
    sysval("hw.logicalcpu", cores);
    sysval("kern.memorystatus_vm_pressure_level", pressure);
    bool swapKnown = sysval("vm.swapusage", swap);
    mach_timebase_info_data_t timebase{};
    mach_timebase_info(&timebase);
    const double micros = static_cast<double>(timebase.numer) / timebase.denom / 1000;
    const uint64_t page = vm_page_size;
    const auto stamp = static_cast<uint64_t>(mach_absolute_time() * micros);
    timeval now{};
    gettimeofday(&now, nullptr);
    const auto list = processes();
    string out;
    out.reserve(205 * list.size() + 512);
    // Write directly into one reserved buffer. Most samples have over
    // 15,000 counters and should not need a temporary string for each.
    auto decimal = [&](auto value) {
        char digits[32];
        auto result = std::to_chars(digits, digits + sizeof(digits), value);
        out.append(digits, result.ptr);
    };
    out += "{\"at\":";
    decimal(now.tv_sec * 1000ll + now.tv_usec / 1000);
    auto item = [&](const char* name, auto value) {
        out += ",\"";
        out += name;
        out += "\":";
        decimal(value);
    };
    item("us", stamp);
    item("uid", getuid());
    item("total", ram);
    item("wired", vm.wire_count * page);
    item("compressed", vm.compressor_page_count * page);
    item("free", vm.free_count * page);
    item("fileBacked", vm.external_page_count * page);
    item("speculative", vm.speculative_count * page);
    item("purgeable", vm.purgeable_count * page);
    item("swapIn", vm.swapins * page);
    item("swapOut", vm.swapouts * page);
    item("swap", swapKnown ? static_cast<int64_t>(swap.xsu_used) : -1);
    item("swapCapacity", swapKnown ? static_cast<int64_t>(swap.xsu_total) : -1);
    item("pressure", pressure);
    item("cores", cores);
    item("user", cpu.cpu_ticks[CPU_STATE_USER]);
    item("nice", cpu.cpu_ticks[CPU_STATE_NICE]);
    item("system", cpu.cpu_ticks[CPU_STATE_SYSTEM]);
    item("idle", cpu.cpu_ticks[CPU_STATE_IDLE]);
    out += ",\"rows\":[";
    // Used only to attribute otherwise unparented XPC workers. Identity and
    // signal checks never depend on this optional macOS attribution hint.
    const auto responsible =
        reinterpret_cast<int (*)(int)>(dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid"));
    bool comma = false;
    int skipped = 0;
    string detail;
    for (const auto& row : list) {
        const int pid = row.kp_proc.p_pid;
        if (pid <= 0)
            continue;
        const auto started = row.kp_proc.p_starttime;
        const uint64_t start = started.tv_sec * 1000000ull + started.tv_usec;
        const int parent = row.kp_eproc.e_ppid;
        uid_t uid = row.kp_eproc.e_ucred.cr_uid;
        const auto path = pathFor(pid);
        const auto file = path.empty() ? string_view(row.kp_proc.p_comm,
                                                     strnlen(row.kp_proc.p_comm, sizeof(row.kp_proc.p_comm)))
                                       : leaf(path);
        rusage_info_v4 ru{};
        const bool known = !proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t*)&ru);
        proc_taskallinfo task{};
        bool taskKnown =
            known && proc_pidinfo(pid, PROC_PIDTASKALLINFO, 0, &task, sizeof(task)) == sizeof(task);
        const auto& b = task.pbsd;
        if (taskKnown && (b.pbi_start_tvsec * 1000000ull + b.pbi_start_tvusec != start || b.pbi_uid != uid ||
                          b.pbi_pid != static_cast<uint32_t>(pid))) {
            ++skipped;
            continue;
        }
        if (!known && path.empty() && uid == getuid() && row.kp_proc.p_stat != SZOMB) {
            ++skipped;
            continue;
        }
        // Some CLI launchers symlink to a bare version. Use the package
        // directory for a human-readable name, never its arguments.
        string label;
        const auto versions = path.rfind("/versions/");
        if (versions != string::npos && versions + 10 + file.size() == path.size() && !file.empty() &&
            file.find_first_not_of("0123456789.") == string_view::npos) {
            const auto package = leaf(string_view(path).substr(0, versions));
            if (!package.empty() && package.size() <= 60)
                label = string(package) + " " + string(file);
        }
        auto bundle = path.find(".app/");
        string_view app;
        if (bundle != string::npos)
            app = leaf(string_view(path).substr(0, bundle));
        // Managed XPC helpers often have launchd as their immediate parent.
        int hostPid = 0;
        if (responsible && parent == 1 && uid == getuid() && path.find(".xpc/") != string::npos) {
            int r = responsible(pid);
            if (r > 1 && r != pid)
                hostPid = r;
        }
        bool stable = taskKnown && start && b.pbi_ruid == uid && b.pbi_svuid == uid && b.pbi_status != SZOMB;
        bool child = parent > 1 && (parent == getpid() || (file == "node" && canopyProgram(pathFor(parent))));
        const auto protection = guard(pid, uid, b.pbi_flags, stable, path, child);
        if (comma)
            out += ',';
        comma = true;
        out += '[';
        decimal(pid);
        auto add = [&](auto value) {
            out += ',';
            decimal(value);
        };
        add(parent);
        add(uid);
        add(start);
        out += ',';
        const auto key = keyFor(pid, start, known ? &ru : nullptr);
        if (!focus.empty() && focus == key && uid == getuid() && known && stable)
            detail = memoryDetail(pid, key, path);
        quote(out, key);
        out += ',';
        quote(out, label.empty() ? file : string_view(label));
        out += ',';
        quote(out, app);
        add(hostPid);
        add(static_cast<int>(protection));
        add(static_cast<int>(row.kp_proc.p_stat));
        add(taskKnown ? task.ptinfo.pti_threadnum : -1);
        auto available = [&](uint64_t n) { add(known ? static_cast<int64_t>(n) : -1); };
        available(ru.ri_phys_footprint);
        available(ru.ri_resident_size);
        available(ru.ri_lifetime_max_phys_footprint);
        available(static_cast<uint64_t>((ru.ri_user_time + ru.ri_system_time) * micros));
        available(ru.ri_diskio_bytesread);
        available(ru.ri_diskio_byteswritten);
        available(ru.ri_interrupt_wkups);
        out += ']';
    }
    out += ']';
    item("skipped", skipped);
    out += detail;
    out += '}';
    return out;
}
} // namespace
char* canopy_resource_snapshot(const char* selected) {
    @autoreleasepool {
        try {
            return strdup(snapshot(selected ? selected : "").c_str());
        } catch (...) {
            return nullptr;
        }
    }
}
char* canopy_process_path(int pid, const char* expected) {
    using namespace canopy::process;
    try {
        Instance entry;
        if (!expected || !entry.load(pid) || entry.key != expected || entry.b.pbi_uid != getuid())
            return nullptr;
        return strdup(entry.path.c_str());
    } catch (...) {
        return nullptr;
    }
}

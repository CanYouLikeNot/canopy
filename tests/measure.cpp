// Per-process macOS physical footprint and time, including work in children
// already collected by wait(). Only call for the app and its helpers.
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <dlfcn.h>
#include <libproc.h>
#include <mach/mach_time.h>
#include <sys/resource.h>
#include <unistd.h>

// Sample an already verified set of PIDs in one long-lived helper. Starting
// another process per sample would contaminate a live process-list benchmark.
static int series(int argc, char** argv) {
    if (argc < 4)
        return 1;
    const int duration = atoi(argv[2]);
    if (duration < 500 || duration > 300000)
        return 1;
    const auto start = clock_gettime_nsec_np(CLOCK_MONOTONIC);
    const auto until = start + 1000000ull * duration;
    unsigned long long count = 0, low = ~0ull, high = 0, sum = 0;
    while (clock_gettime_nsec_np(CLOCK_MONOTONIC) < until) {
        unsigned long long total = 0;
        for (int i = 3; i < argc; ++i) {
            const int pid = atoi(argv[i]);
            rusage_info_v4 r{};
            if (pid <= 0 || proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t*)&r))
                return 2;
            total += r.ri_phys_footprint;
        }
        low = std::min(low, total);
        high = std::max(high, total);
        sum += total;
        ++count;
        const auto now = clock_gettime_nsec_np(CLOCK_MONOTONIC);
        if (now < until)
            usleep(static_cast<useconds_t>(std::min(200000ull, (until - now + 999) / 1000)));
    }
    if (!count)
        return 2;
    printf("{\"samples\":%llu,\"minBytes\":%llu,\"meanBytes\":%llu,\"maxBytes\":%llu}\n", count, low,
           sum / count, high);
    return 0;
}

int main(int argc, char** argv) {
    if (argc > 1 && !strcmp(argv[1], "--series"))
        return series(argc, argv);
    mach_timebase_info_data_t scale;
    mach_timebase_info(&scale);
    double ms = double(scale.numer) / scale.denom / 1000000;
    // macOS launches the web, graphics and network helpers under launchd.
    // Resolve ownership only for benchmark builds. Never ship this diagnostic
    // in Canopy or assume every WebKit process belongs to this application.
    auto responsible =
        reinterpret_cast<int (*)(int)>(dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid"));
    for (int i = 1; i < argc; ++i) {
        int pid = atoi(argv[i]);
        rusage_info_v4 r{};
        if (pid <= 0 || proc_pid_rusage(pid, RUSAGE_INFO_V4, (rusage_info_t*)&r))
            continue;
        printf("{\"pid\":%d,\"responsible\":%d,\"physical\":%llu,\"peak\":%llu,\"cpuMs\":%.3f,\"childrenMs\":"
               "%.3f,"
               "\"wakeups\":%llu,\"read\":%llu,\"written\":%llu}\n",
               pid, responsible ? responsible(pid) : -1, r.ri_phys_footprint,
               r.ri_lifetime_max_phys_footprint, ms * (r.ri_user_time + r.ri_system_time),
               ms * (r.ri_child_user_time + r.ri_child_system_time),
               r.ri_interrupt_wkups + r.ri_child_interrupt_wkups, r.ri_diskio_bytesread,
               r.ri_diskio_byteswritten);
    }
}

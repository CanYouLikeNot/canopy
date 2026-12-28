#pragma once
#include "scan.hpp"
#include <CoreServices/CoreServices.h>
#include <ctime>
#include <dispatch/dispatch.h>
#include <set>

namespace canopy {
// The journal belongs to a filesystem. A disk number alone is not stable
// across reboots, restores or unplugging a drive.
string journalId(dev_t device) {
    CFUUIDRef ref = FSEventsCopyUUIDForDevice(device);
    if (!ref)
        return "";
    CFStringRef name = CFUUIDCreateString(nullptr, ref);
    CFRelease(ref);
    char buffer[128]{};
    if (name) {
        CFStringGetCString(name, buffer, sizeof(buffer), kCFStringEncodingUTF8);
        CFRelease(name);
    }
    return buffer;
}
string eventCursor(const Identity& root) {
    auto dev = root.st.st_dev;
    if (!(root.fs.f_flags & MNT_LOCAL))
        return "";
    const auto uuid = journalId(dev);
    if (uuid.empty())
        return "";
    auto value = FSEventsGetLastEventIdForDeviceBeforeTime(dev, static_cast<double>(time(nullptr)) + 2.0);
    if (!value || value == kFSEventStreamEventIdSinceNow)
        return "";
    return uuid + "/" + to_string(value);
}
struct Journal {
    string prefix;
    string error;
    std::unordered_map<string, unsigned> events;
    bool dropped = false;
    dispatch_semaphore_t ready = dispatch_semaphore_create(0);
    bool complete = false;
    FSEventStreamEventId last = 0;
    ~Journal() { dispatch_release(ready); }
};
void collectEvents(ConstFSEventStreamRef, void* context, size_t n, void* data,
                   const FSEventStreamEventFlags flags[], const FSEventStreamEventId ids[]) {
    auto& j = *static_cast<Journal*>(context);
    auto paths = static_cast<char**>(data);
    for (size_t i = 0; i < n && !j.complete; i++) {
        auto f = flags[i];
        if (f & (kFSEventStreamEventFlagMustScanSubDirs | kFSEventStreamEventFlagKernelDropped |
                 kFSEventStreamEventFlagUserDropped | kFSEventStreamEventFlagEventIdsWrapped |
                 kFSEventStreamEventFlagRootChanged)) {
            j.dropped =
                bool(f & kFSEventStreamEventFlagUserDropped) && !(f & kFSEventStreamEventFlagKernelDropped);
            j.error = "The event history has gaps. Run a full scan.";
        } else if (f & kFSEventStreamEventFlagHistoryDone) {
            j.complete = true;
        } else if (f & (kFSEventStreamEventFlagMount | kFSEventStreamEventFlagUnmount)) {
            j.error = "A mount changed under this folder. Run a full scan.";
        } else {
            string path = paths[i];
            while (!path.empty() && path[0] == '/')
                path.erase(0, 1);
            if (!j.prefix.empty()) {
                if (!path.starts_with(j.prefix + "/"))
                    continue;
                path.erase(0, j.prefix.size() + 1);
            }
            if (path.empty() || path == ".")
                continue;
            j.last = std::max(j.last, ids[i]);
            if (j.events.size() >= 240000)
                j.error = "Too many changes to refresh safely. Run a full scan.";
            else
                j.events[path] |= f;
        }
        if (!j.error.empty())
            j.complete = true;
        if (j.complete)
            dispatch_semaphore_signal(j.ready);
    }
}
void replay(const string& path, const string& mark) {
    FD fd = open(path.c_str(), (directoryFlags & ~O_NOFOLLOW) | O_NOFOLLOW_ANY);
    Identity root(fd);
    auto uuid = journalId(root.st.st_dev);
    if (uuid.empty() || !mark.starts_with(uuid + "/"))
        throw runtime_error("Journal identity changed. Run a full scan.");
    auto previous = strtoull(mark.c_str() + uuid.length() + 1, nullptr, 10);
    if (!previous || previous == kFSEventStreamEventIdSinceNow)
        throw runtime_error("Invalid event cursor.");
    const auto before = eventCursor(root);
    if (before.empty())
        throw runtime_error("Journal unavailable. Run a full scan.");
    const auto threshold = strtoull(before.c_str() + uuid.size() + 1, nullptr, 10);
    if (previous > FSEventsGetCurrentEventId() && threshold < previous)
        throw runtime_error("The event journal has reset. Run a full scan.");
    Journal j;
    string mount = root.fs.f_mntonname;
    if (mount != "/" && path.starts_with(mount + "/"))
        j.prefix = path.substr(mount.length() + 1);
    else if (path != mount)
        j.prefix = path.substr(1);
    j.events.reserve(16000);
    for (int attempt = 0; attempt < 6; attempt++) {
        j.error.clear();
        j.complete = false;
        j.dropped = false;
        CFStringRef name = CFStringCreateWithFileSystemRepresentation(nullptr, j.prefix.c_str());
        if (!name)
            throw runtime_error("The folder name cannot be watched.");
        const void* vals[] = {name};
        auto paths = CFArrayCreate(nullptr, vals, 1, &kCFTypeArrayCallBacks);
        FSEventStreamContext ctx{0, &j, nullptr, nullptr, nullptr};
        auto stream = FSEventStreamCreateRelativeToDevice(nullptr, collectEvents, &ctx, root.st.st_dev, paths,
                                                          previous, 0.1, kFSEventStreamCreateFlagFileEvents);
        CFRelease(paths);
        CFRelease(name);
        if (!stream)
            throw runtime_error("Unable to read the disk journal.");
        auto queue = dispatch_queue_create(
            "uk.canopy.events",
            dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INITIATED, 0));
        FSEventStreamSetDispatchQueue(stream, queue);
        const bool started = FSEventStreamStart(stream);
        if (started) {
            dispatch_semaphore_wait(j.ready, dispatch_time(DISPATCH_TIME_NOW, 55LL * NSEC_PER_SEC));
            FSEventStreamStop(stream);
        }
        FSEventStreamInvalidate(stream);
        dispatch_sync_f(queue, nullptr, [](void*) {});
        FSEventStreamRelease(stream);
        dispatch_release(queue);
        // If the receiving queue overflowed locally, retry from the last
        // successfully delivered historical event. Never accept a partial stream.
        if (j.dropped && attempt < 5 && j.last > previous) {
            previous = j.last;
            continue;
        }
        if (!j.error.empty())
            throw runtime_error(j.error);
        if (!j.complete)
            throw runtime_error("Disk journal did not respond. Run a full scan.");
        break;
    }
    // Publish a cursor only on HistoryDone. Edits after that sentinel are
    // picked up by the next replay.
    printf("%s/%llu\n", uuid.c_str(),
           (unsigned long long)std::max<FSEventStreamEventId>(
               std::max<FSEventStreamEventId>(threshold, previous), j.last));
    for (auto& [p, f] : j.events) {
        printf("%u\t", f);
        for (unsigned char ch : p)
            printf("%02x", ch);
        putchar('\n');
    }
}
} // namespace canopy

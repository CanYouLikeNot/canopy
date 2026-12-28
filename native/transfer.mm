// Only the signed desktop app bundles this helper. The MCP and CLI cannot
// authorise a transfer. One invocation handles one reviewed path.
#include "measure.hpp"
#import <Foundation/Foundation.h>
#include <copyfile.h>
#include <sys/stdio.h>
namespace canopy {
string plain(NSString* s) {
    if (![s isKindOfClass:[NSString class]] || !s.UTF8String)
        throw runtime_error("Invalid transfer field.");
    string value = s.UTF8String;
    if (value.size() != [s lengthOfBytesUsingEncoding:NSUTF8StringEncoding])
        throw runtime_error("Invalid path.");
    return value;
}
NSString* native(const string& text) {
    return [NSString stringWithUTF8String:text.c_str()];
}
void guardPath(const string& p) {
    if (p.empty() || p.front() != '/' || p == "/" || p.find("//") != string::npos ||
        p.find("/../") != string::npos || p.find("/./") != string::npos)
        throw runtime_error("A complete local path is required.");
}
struct Manifest {
    string stamp, hash, id;
    Number files, folders;
};
Manifest check(int parent, const string& name, bool hash, const string& expected = "") {
    Inspection review(hash, 0);
    review.visit(parent, name, Identity(parent).st.st_dev);
    if (review.skipped || review.cloud || review.protectedEntries || !review.links.empty() ||
        review.truncated)
        throw runtime_error("A linked, protected or inaccessible item is present.");
    auto stamp = review.stamp.final();
    if (!expected.empty() && stamp != expected)
        throw runtime_error("The source changed after the preview. Review a refreshed plan.");
    return {stamp, hash ? review.bytes.final() : "", review.firstId, review.files, review.folders};
}
void ensureFree(int parent, const string& name) {
    struct stat dst{};
    if (!fstatat(parent, name.c_str(), &dst, AT_SYMLINK_NOFOLLOW) || errno != ENOENT)
        throw runtime_error("The destination is occupied or inaccessible. Nothing was overwritten.");
}
void duplicateTree(int from, int to, const string& name, dev_t device, unsigned depth = 0) {
    if (!Scanner::valid(name) || depth > 384)
        throw runtime_error("Invalid or excessively deep archive name.");
    struct stat stat{}, before{}, after{};
    if (fstatat(from, name.c_str(), &stat, AT_SYMLINK_NOFOLLOW) || stat.st_dev != device ||
        stat.st_flags & (SF_DATALESS | SF_FIRMLINK | UF_IMMUTABLE | SF_IMMUTABLE | SF_RESTRICTED | UF_APPEND |
                         SF_APPEND) ||
        stat.st_uid != geteuid() || (!S_ISREG(stat.st_mode) && !S_ISDIR(stat.st_mode)) ||
        (S_ISREG(stat.st_mode) && stat.st_nlink > 1))
        throw runtime_error("Unexpected or changed source while archiving. The original was kept.");
    FD src = openat(from, name.c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (src < 0 || fstat(src, &before) || !sameStamp(before, stat))
        throw runtime_error("Archive input changed. The original was kept.");
    if (S_ISREG(stat.st_mode)) {
        FD out = openat(to, name.c_str(), O_EXCL | O_CREAT | O_NOFOLLOW | O_WRONLY | O_CLOEXEC, 0600);
        if (out < 0)
            throw runtime_error("Could not create a new archive file. Existing files are never overwritten.");
        if (fcopyfile(src, out, nullptr, COPYFILE_ALL | COPYFILE_NOCACHE) ||
            (fcntl(out, F_FULLFSYNC) == -1 && fsync(out)))
            throw runtime_error(
                "Could not finish the copy. The original was kept. Check the partial destination.");
    } else {
        if (mkdirat(to, name.c_str(), 0700))
            throw runtime_error("Could not exclusively create an archive folder.");
        FD out = openat(to, name.c_str(), directoryFlags);
        if (out < 0)
            throw runtime_error("Cannot open the new archive folder.");
        int copy = dup(src);
        DIR* listing = copy < 0 ? nullptr : fdopendir(copy);
        if (!listing) {
            if (copy >= 0)
                close(copy);
            throw runtime_error("Cannot enumerate the source.");
        }
        vector<string> names;
        for (;;) {
            errno = 0;
            auto entry = readdir(listing);
            if (!entry) {
                int code = errno;
                closedir(listing);
                if (code)
                    throw runtime_error("Incomplete source listing.");
                break;
            }
            if (Scanner::valid(entry->d_name))
                names.emplace_back(entry->d_name);
        }
        for (auto& child : names)
            duplicateTree(src, out, child, device, depth + 1);
        if (fcopyfile(src, out, nullptr, COPYFILE_METADATA))
            throw runtime_error("Could not preserve folder metadata. The original was kept.");
        if (fsync(out) && errno != EINVAL)
            throw runtime_error("Could not flush the archive directory. The original was kept.");
    }
    if (fstat(src, &after) || !sameStamp(before, after) ||
        fstatat(from, name.c_str(), &after, AT_SYMLINK_NOFOLLOW) || !sameStamp(before, after))
        throw runtime_error("Input changed while copying. Check the partial destination.");
}
NSDictionary* perform(NSDictionary* data) {
    const auto mode = plain(data[@"action"]), source = plain(data[@"source"]), stamp = plain(data[@"stamp"]);
    guardPath(source);
    if (stamp.size() != 64)
        throw runtime_error("A fresh review is required.");
    SafeParent src(source);
    const Identity origin(src.fd);
    if (origin.key() != plain(data[@"parent"]))
        throw runtime_error("Original parent changed.");
    if (mode == "bin") {
        const auto approved = check(src.fd, src.name, false, stamp);
        NSURL* out = nil;
        NSError* error = nil;
        NSURL* url = [NSURL fileURLWithFileSystemRepresentation:source.c_str()
                                                    isDirectory:approved.folders > 0
                                                  relativeToURL:nil];
        if (![[NSFileManager defaultManager] trashItemAtURL:url resultingItemURL:&out error:&error] || !out)
            throw runtime_error(
                "macOS could not send this item to the Bin. Check Finder before trying again.");
        string path = out.fileSystemRepresentation;
        struct stat st{};
        const bool checked =
            !lstat(path.c_str(), &st) && to_string(st.st_dev) + "." + to_string(st.st_ino) == approved.id;
        return @{@"path" : native(path), @"confirmed" : @(checked), @"verified" : @NO};
    }
    const auto dest = plain(data[@"target"]);
    guardPath(dest);
    SafeParent dst(dest);
    const Identity location(dst.fd);
    if (location.key() != plain(data[@"destinationParent"]))
        throw runtime_error("Destination changed. Preview the plan again.");
    ensureFree(dst.fd, dst.name);
    if (mode == "move" || mode == "restore") {
        if (!origin.sameVolume(location))
            throw runtime_error("Move and restore require the same volume.");
        const auto approved = check(src.fd, src.name, false, stamp);
        if (renameatx_np(src.fd, src.name.c_str(), dst.fd, dst.name.c_str(), RENAME_EXCL))
            throw runtime_error("Move refused. The destination may be occupied.");
        struct stat st{};
        bool checked = !fstatat(dst.fd, dst.name.c_str(), &st, AT_SYMLINK_NOFOLLOW) &&
                       to_string(st.st_dev) + "." + to_string(st.st_ino) == approved.id;
        return @{@"path" : native(dest), @"confirmed" : @(checked), @"verified" : @NO};
    }
    if (mode != "archive" || origin.sameVolume(location) || src.name != dst.name)
        throw runtime_error("Archive requires a different volume and the original name.");
    const auto approved = check(src.fd, src.name, false, stamp);
    duplicateTree(src.fd, dst.fd, src.name, origin.st.st_dev);
    const auto original = check(src.fd, src.name, true, stamp), result = check(dst.fd, dst.name, true);
    if (original.hash != result.hash || approved.files != result.files || approved.folders != result.folders)
        throw runtime_error("Archive verification failed. The original was kept. Inspect the destination.");
    check(src.fd, src.name, false, stamp);
    check(dst.fd, dst.name, false, result.stamp);
    return @{
        @"path" : native(dest),
        @"confirmed" : @YES,
        @"verified" : @YES,
        @"targetStamp" : native(result.stamp)
    };
}
} // namespace canopy
int main() {
    umask(0077);
    @autoreleasepool {
        try {
            NSData* input = [[NSFileHandle fileHandleWithStandardInput] readDataToEndOfFile];
            if (!input || input.length > 262144)
                throw std::runtime_error("Invalid operation.");
            NSDictionary* data = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
            if (![data isKindOfClass:[NSDictionary class]])
                throw std::runtime_error("Invalid transfer.");
            NSDictionary* result = canopy::perform(data);
            NSData* output = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
            [[NSFileHandle fileHandleWithStandardOutput] writeData:output];
        } catch (const std::exception& e) {
            fprintf(stderr, "%s\n", e.what());
            return 1;
        }
    }
    return 0;
}

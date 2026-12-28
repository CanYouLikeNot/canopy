#pragma once
#include "scan.hpp"
#include <CommonCrypto/CommonDigest.h>
#include <memory>
#include <set>
#include <sstream>
#include <sys/xattr.h>

namespace canopy {
struct Digest {
    CC_SHA256_CTX ctx;
    Digest() { CC_SHA256_Init(&ctx); }
    void add(const void* p, size_t n) {
        if (n)
            CC_SHA256_Update(&ctx, p, static_cast<CC_LONG>(n));
    }
    void value(const string& s) {
        uint64_t n = s.size();
        add(&n, sizeof(n));
        add(s.data(), n);
    }
    void number(uint64_t n) { add(&n, sizeof(n)); }
    string final() {
        unsigned char digest[CC_SHA256_DIGEST_LENGTH];
        CC_SHA256_Final(digest, &ctx);
        string text;
        const char* chars = "0123456789abcdef";
        for (auto ch : digest) {
            text += chars[ch >> 4];
            text += chars[ch & 15];
        }
        return text;
    }
};
constexpr int safeDir = (directoryFlags & ~O_NOFOLLOW) | O_NOFOLLOW_ANY;
struct SafeParent {
    string dir, name;
    FD fd;
    explicit SafeParent(const string& path)
        : dir(path.substr(0, path.find_last_of('/'))), name(path.substr(path.find_last_of('/') + 1)),
          fd(open(dir.empty() ? "/" : dir.c_str(), safeDir)) {
        if (path.empty() || path[0] != '/' || !Scanner::valid(name) || fd < 0)
            throw runtime_error("Cannot open the original parent folder safely.");
    }
};
bool sameStamp(const struct stat& a, const struct stat& b) {
    return a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_mode == b.st_mode && a.st_size == b.st_size &&
           a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec &&
           a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec &&
           a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec &&
           a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec && a.st_nlink == b.st_nlink;
}
struct LiveSpace {
    Number disk = 0, priv = -1, logical = 0;
    uint64_t stream = 0;
    unsigned references = 0;
};
LiveSpace storage(int fd, const string& name, const struct stat& s) {
    LiveSpace r;
    r.disk = s.st_blocks * 512;
    r.logical = s.st_size;
    attrlist attr{};
    attr.bitmapcount = ATTR_BIT_MAP_COUNT;
    attr.commonattr = ATTR_CMN_RETURNED_ATTRS | ATTR_CMN_FILEID;
    attr.fileattr = ATTR_FILE_TOTALSIZE | ATTR_FILE_ALLOCSIZE;
    attr.forkattr = ATTR_CMNEXT_PRIVATESIZE | ATTR_CMNEXT_CLONEID | ATTR_CMNEXT_CLONE_REFCNT;
    alignas(8) char buf[512];
    if (getattrlistat(fd, name.c_str(), &attr, buf, sizeof(buf), FSOPT_NOFOLLOW | FSOPT_ATTR_CMN_EXTENDED) !=
        0)
        return r;
    const char* p = buf;
    auto length = take<uint32_t>(p, buf + sizeof(buf));
    if (length < 24 || length > sizeof(buf))
        throw runtime_error("Invalid allocation response.");
    auto end = buf + length;
    auto a = take<attribute_set_t>(p, end);
    if ((a.commonattr & ATTR_CMN_FILEID) && take<uint64_t>(p, end) != s.st_ino)
        throw runtime_error("File changed during allocation check.");
    if (a.fileattr & ATTR_FILE_TOTALSIZE)
        r.logical = take<Number>(p, end);
    if (a.fileattr & ATTR_FILE_ALLOCSIZE)
        r.disk = take<Number>(p, end);
    if (a.forkattr & ATTR_CMNEXT_PRIVATESIZE)
        r.priv = take<Number>(p, end);
    if (a.forkattr & ATTR_CMNEXT_CLONEID)
        r.stream = take<uint64_t>(p, end);
    if (a.forkattr & ATTR_CMNEXT_CLONE_REFCNT)
        r.references = take<uint32_t>(p, end);
    return r;
}
struct LinkInfo {
    LiveSpace blocks;
    unsigned seen = 0, names = 0;
};
struct SharedInfo {
    Number limit = 0;
    unsigned seen = 0, refs = 0;
};
struct Inspection {
    Digest stamp, bytes;
    bool contents;
    bool singleFile = false;
    Number limit;
    Number visited = 0, files = 0, folders = 0, logical = 0, disk = 0, priv = 0, uncertain = 0, retained = 0,
           multi = 0, clones = 0, coSelected = 0;
    Number skipped = 0, cloud = 0, protectedEntries = 0, newest = 0;
    bool truncated = false;
    std::map<std::pair<dev_t, ino_t>, LinkInfo> links;
    std::map<std::pair<dev_t, uint64_t>, SharedInfo> streams;
    std::unique_ptr<char[]> buffer;
    string firstId;
    Number firstModified = 0;
    explicit Inspection(bool hash, Number cap)
        : contents(hash), limit(cap), buffer(hash ? new char[1024 * 1024] : nullptr) {}
    void invalid(const char* error) {
        if (contents)
            throw runtime_error(error);
        ++skipped;
    }
    void readFile(int parent, const string& name, const struct stat& before) {
        FD fd = openat(parent, name.c_str(), O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
        struct stat first{}, last{};
        if (fd < 0 || fstat(fd, &first) || !S_ISREG(first.st_mode) || !sameStamp(first, before) ||
            first.st_flags & SF_DATALESS)
            throw runtime_error("File moved or became inaccessible before verification.");
        fcntl(fd, F_NOCACHE, 1);
        bytes.number(first.st_size);
        Number total = 0;
        while (true) {
            auto n = read(fd, buffer.get(), 1024 * 1024);
            if (n < 0 && errno == EINTR)
                continue;
            if (n < 0)
                throw runtime_error("Could not read the entire file.");
            if (n == 0)
                break;
            bytes.add(buffer.get(), n);
            total += n;
        }
        if (total != first.st_size)
            throw runtime_error("File size changed during verification.");
        // macOS resource forks may carry actual file content.
        ssize_t length = fgetxattr(fd, "com.apple.ResourceFork", nullptr, 0, 0, 0);
        if (length < 0 && errno != ENOATTR && errno != ENOTSUP)
            throw runtime_error("Could not inspect resource fork.");
        bytes.number(length > 0 ? length : 0);
        for (ssize_t offset = 0; offset < length;) {
            if (offset > UINT32_MAX)
                throw runtime_error("Resource fork too large to verify.");
            const ssize_t n =
                fgetxattr(fd, "com.apple.ResourceFork", buffer.get(),
                          std::min<ssize_t>(1024 * 1024, length - offset), static_cast<uint32_t>(offset), 0);
            if (n <= 0)
                throw runtime_error("Could not compare resource fork.");
            bytes.add(buffer.get(), n);
            offset += n;
        }
        if (fstat(fd, &last) || !sameStamp(first, last) ||
            fstatat(parent, name.c_str(), &last, AT_SYMLINK_NOFOLLOW) || !sameStamp(first, last))
            throw runtime_error("File changed during the comparison.");
    }
    void addBlocks(const LiveSpace& b, dev_t device) {
        disk += b.disk;
        if (b.priv >= 0) {
            priv += std::min(b.disk, b.priv);
            uncertain += std::max<Number>(0, b.disk - b.priv);
        } else
            uncertain += b.disk;
        if (b.references > 1) {
            clones += b.disk;
            if (b.stream) {
                auto& group = streams[{device, b.stream}];
                group.refs = std::max(group.refs, b.references);
                group.seen++;
                group.limit = std::max(group.limit, b.disk);
            }
        }
    }
    static bool protectedName(string value) {
        // Match every descendant as well as the top-level source. APFS is
        // commonly case insensitive. Recognise mixed-case suffixes too.
        for (auto& ch : value)
            if (ch >= 'A' && ch <= 'Z')
                ch = ch - 'A' + 'a';
        static const std::unordered_set<string> exact = {".git",
                                                         ".svn",
                                                         ".hg",
                                                         ".ssh",
                                                         ".gnupg",
                                                         ".aws",
                                                         ".codex",
                                                         ".config",
                                                         ".kube",
                                                         ".docker",
                                                         ".hermes",
                                                         ".claude",
                                                         ".keys",
                                                         ".password-store",
                                                         "keychains",
                                                         "cloudstorage",
                                                         "mobile documents",
                                                         "icloud drive",
                                                         "icloud drive (archive)",
                                                         "dropbox",
                                                         "google drive",
                                                         "id_rsa",
                                                         "id_ed25519",
                                                         ".env",
                                                         "robloxstudioautosaves",
                                                         "autosave information",
                                                         "mail",
                                                         "messages",
                                                         "package.json",
                                                         "default.project.json",
                                                         "cargo.toml",
                                                         "pyproject.toml",
                                                         "package.swift",
                                                         "go.mod",
                                                         "aftman.toml",
                                                         "settings.gradle",
                                                         "gemfile",
                                                         "cmakelists.txt",
                                                         ".trash",
                                                         ".trashes",
                                                         "backups.backupdb",
                                                         ".mobilebackups",
                                                         "time machine",
                                                         ".timemachine",
                                                         "timemachine",
                                                         "backup",
                                                         "backups",
                                                         ".spotlight-v100",
                                                         ".fseventsd"};
        if (exact.count(value) || value.starts_with(".env.") || value.starts_with("onedrive") ||
            value.starts_with("backup - ") || value.starts_with("backups - "))
            return true;
        for (auto suffix : {".rbxl",
                            ".rbxlx",
                            ".rbxm",
                            ".rbxmx",
                            ".app",
                            ".framework",
                            ".xcodeproj",
                            ".xcarchive",
                            ".xcworkspace",
                            ".entitlements",
                            ".mobileprovision",
                            ".p12",
                            ".pem",
                            ".key",
                            ".dmg",
                            ".sparseimage",
                            ".sparsebundle",
                            ".photoslibrary",
                            ".photolibrary",
                            ".backupbundle",
                            ".keychain-db",
                            ".backup",
                            ".timemachine"})
            if (value.ends_with(suffix))
                return true;
        return value.find_first_of("\r\n\t") != string::npos;
    }
    void visit(int parent, const string& name, dev_t device, unsigned depth = 0) {
        if (limit > 0 && visited >= limit) {
            truncated = true;
            return;
        }
        visited++;
        if (depth > 384 || !Scanner::valid(name))
            return invalid("Invalid or extremely deep path.");
        struct stat st{};
        if (fstatat(parent, name.c_str(), &st, AT_SYMLINK_NOFOLLOW))
            return invalid("Path became unreadable or disappeared.");
        if (st.st_dev != device || (st.st_flags & SF_FIRMLINK))
            return invalid("Other filesystems cannot be included.");
        if (st.st_flags & SF_DATALESS) {
            cloud++;
            return invalid("Cloud-only entries are excluded from verification.");
        }
        if (!(S_ISREG(st.st_mode) || S_ISDIR(st.st_mode)))
            return invalid("Links and special files are excluded.");
        if (singleFile && !S_ISREG(st.st_mode))
            throw runtime_error("Choose an individual regular file for verification.");
        if (st.st_flags & (UF_IMMUTABLE | SF_IMMUTABLE | SF_RESTRICTED | UF_APPEND | SF_APPEND))
            protectedEntries++;
        if (st.st_uid != geteuid())
            protectedEntries++;
        if (protectedName(name))
            protectedEntries++;
        if (!depth) {
            firstId = to_string(st.st_dev) + "." + to_string(st.st_ino);
            firstModified = st.st_mtimespec.tv_sec;
        }
        stamp.value(name);
        for (auto n : std::array<uint64_t, 13>{
                 (uint64_t)st.st_dev, st.st_ino, st.st_mode, st.st_uid, st.st_gid, st.st_nlink, st.st_flags,
                 (uint64_t)st.st_size, (uint64_t)st.st_mtimespec.tv_sec, (uint64_t)st.st_mtimespec.tv_nsec,
                 (uint64_t)st.st_ctimespec.tv_sec, (uint64_t)st.st_ctimespec.tv_nsec,
                 (uint64_t)st.st_birthtimespec.tv_sec})
            stamp.number(n);
        newest = std::max<Number>(newest, st.st_mtimespec.tv_sec);
        if (contents) {
            bytes.value(depth ? name : "");
            bytes.number(S_ISREG(st.st_mode) ? 1 : 0);
        }
        if (S_ISREG(st.st_mode)) {
            files++;
            auto alloc = storage(parent, name, st);
            logical += alloc.logical;
            if (st.st_nlink > 1) {
                auto& info = links[{device, st.st_ino}];
                info.blocks = alloc;
                info.seen++;
                info.names = st.st_nlink;
            } else
                addBlocks(alloc, device);
            if (contents)
                readFile(parent, name, st);
            return;
        }
        folders++;
        FD fd = openat(parent, name.c_str(), directoryFlags);
        struct stat start{}, after{};
        if (fd < 0 || fstat(fd, &start) || !sameStamp(st, start))
            return invalid("Folder changed or cannot be opened.");
        int dupfd = dup(fd);
        DIR* dir = dupfd < 0 ? nullptr : fdopendir(dupfd);
        if (!dir) {
            if (dupfd >= 0)
                close(dupfd);
            return invalid("Cannot enumerate a folder safely.");
        }
        vector<string> names;
        for (;;) {
            errno = 0;
            auto entry = readdir(dir);
            if (!entry) {
                int code = errno;
                closedir(dir);
                if (code)
                    return invalid("Incomplete folder listing.");
                break;
            }
            string child = entry->d_name;
            if (Scanner::valid(child))
                names.push_back(child);
        }
        std::sort(names.begin(), names.end());
        for (const auto& child : names) {
            visit(fd, child, device, depth + 1);
            if (truncated)
                break;
        }
        if (fstat(fd, &after) || !sameStamp(start, after))
            invalid("Folder changed while being checked.");
        stamp.value("/");
        if (contents)
            bytes.value("/");
    }
    void path(const string& value) {
        SafeParent dir(value);
        Identity parent(dir.fd);
        visit(dir.fd, dir.name, parent.st.st_dev);
    }
    string finish() {
        for (auto& [key, g] : links) {
            multi++;
            if (g.seen == g.names)
                addBlocks(g.blocks, key.first);
            else {
                retained += g.blocks.disk;
                disk += g.blocks.disk;
            }
        }
        for (auto& [key, g] : streams)
            if (g.refs > 1 && g.seen == g.refs)
                coSelected += g.limit;
        std::ostringstream out;
        out << "{\"files\":" << files << ",\"folders\":" << folders << ",\"logical\":" << logical
            << ",\"allocated\":" << disk << ",\"privateBytes\":" << priv << ",\"unknownBytes\":" << uncertain
            << ",\"retainedByLinks\":" << retained << ",\"hardLinkGroups\":" << multi
            << ",\"cloneBytes\":" << clones << ",\"selectedCloneGroupsBytes\":" << coSelected
            << ",\"skipped\":" << skipped << ",\"cloud\":" << cloud
            << ",\"protectedEntries\":" << protectedEntries << ",\"newest\":" << newest
            << ",\"truncated\":" << (truncated ? "true" : "false") << ",\"identity\":\"" << firstId
            << "\",\"modified\":" << firstModified << ",\"stamp\":\"" << stamp.final() << "\",\"digest\":\""
            << (contents ? bytes.final() : "") << "\"}";
        return out.str();
    }
};
inline string inspectSelection(int argc, char** argv) {
    if (argc < 5)
        throw runtime_error("Missing selection");
    Inspection review(string(argv[2]) == "verify", strtoll(argv[3], nullptr, 10));
    review.singleFile = review.contents;
    if (review.contents && (argc != 5 || review.limit))
        throw runtime_error("Select an individual source to verify.");
    for (int i = 4; i < argc; i++)
        review.path(argv[i]);
    return review.finish();
}
} // namespace canopy

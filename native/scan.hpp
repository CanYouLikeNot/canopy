// Canopy's low-priority, metadata-only Mac scanner. Its directory descriptors
// never follow child links. Each published transaction is a consistent prefix
// of a depth-first walk, including up-to-date totals on unfinished ancestors.
#pragma once
#include "db.hpp"
#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <dirent.h>
#include <fcntl.h>
#include <map>
#include <sys/attr.h>
#include <sys/file.h>
#include <sys/mount.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/vnode.h>
#include <unistd.h>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace canopy {
using std::runtime_error;
using std::to_string;
using std::vector;
namespace clock = std::chrono;
Number now() {
    return clock::duration_cast<clock::milliseconds>(clock::system_clock::now().time_since_epoch()).count();
}
struct FD {
    int value;
    FD(int fd) : value(fd) {}
    FD(const FD&) = delete;
    ~FD() {
        if (value >= 0)
            close(value);
    }
    operator int() const { return value; }
};
constexpr int directoryFlags = O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK | O_RDONLY;
struct Identity {
    struct stat st{};
    struct statfs fs{};
    explicit Identity(int fd) {
        if (fd < 0 || fstat(fd, &st) || fstatfs(fd, &fs))
            throw runtime_error(strerror(errno));
    }
    string key() const {
        return to_string(fs.f_fsid.val[0]) + "." + to_string(fs.f_fsid.val[1]) + "." + to_string(st.st_ino);
    }
    bool sameVolume(const Identity& b) const { return memcmp(&fs.f_fsid, &b.fs.f_fsid, sizeof(fsid_t)) == 0; }
};
enum Kind {
    Folder = 0,
    File = 1,
    Link = 2,
    Special = 3,
    HardLink = 4,
    Boundary = 5,
    Unreadable = 6,
    Cloud = 7,
    Excluded = 8
};
enum Flags { Hidden = 1, Dataless = 2, Shared = 4, UnknownSharing = 8, MultipleLinks = 16 };
struct Entry {
    string name;
    uint32_t type = 0;
    uint64_t inode = 0;
    uint32_t flags = 0;
    Number uid = -1, modified = 0, accessed = 0, birth = 0, logical = 0, allocated = 0;
    unsigned links = 1;
    int clones = -1;
    bool mounted = false;
};
struct Totals {
    Number allocated = 0, logical = 0, files = 0, folders = 0, skips = 0, shared = 0;
    void add(Number disk, Number size) {
        allocated += disk;
        logical += size;
        files++;
    }
};
struct Branch {
    Number id;
    Totals before;
    Number newest = 0;
};
struct Cancelled {};
struct Job {
    string id, path, signature;
    Number started = 0;
};
struct Groups {
    struct Counts {
        Number allocated = 0, logical = 0, files = 0;
    };
    std::unordered_map<string, Counts> data;
};
string extension(const string& name) {
    auto dot = name.rfind('.');
    if (dot == string::npos || dot == 0 || dot == name.size() - 1 || name.size() - dot > 33)
        return "";
    string out = name.substr(dot + 1);
    for (char& ch : out)
        if (ch >= 'A' && ch <= 'Z')
            ch += 32;
    return out;
}
template <typename T> T take(const char*& p, const char* end) {
    if (end - p < static_cast<ptrdiff_t>(sizeof(T)))
        throw runtime_error("Invalid Mac metadata record");
    T value;
    memcpy(&value, p, sizeof(T));
    p += sizeof(T);
    return value;
}

const char* schema = R"sql(
 PRAGMA page_size=8192;
 PRAGMA journal_mode=WAL;
 PRAGMA synchronous=NORMAL;
 PRAGMA cache_size=-12288;
 PRAGMA wal_autocheckpoint=1024;
 PRAGMA temp_store=MEMORY;
 CREATE TABLE node(
    id INTEGER PRIMARY KEY, parent INTEGER NOT NULL, name TEXT NOT NULL, kind INTEGER NOT NULL,
    allocated INTEGER NOT NULL, logical INTEGER NOT NULL, modified INTEGER NOT NULL,
    uid INTEGER NOT NULL, flags INTEGER NOT NULL,
    accessed INTEGER, birth INTEGER, ext TEXT,
    files INTEGER, folders INTEGER, last INTEGER, skips INTEGER, shared INTEGER, inodeHint INTEGER
 );
 CREATE INDEX children ON node(parent);
 CREATE INDEX large_disk ON node(allocated DESC,id) WHERE kind=1 AND allocated>=1000000;
 CREATE INDEX large_size ON node(logical DESC,id) WHERE kind IN (1,4) AND logical>=1000000;
 CREATE INDEX large_folder ON node(allocated DESC,id) WHERE kind=0 AND allocated>=1000000;
 CREATE TABLE problem(node INTEGER,category TEXT,message TEXT);
 CREATE INDEX problem_item ON problem(node);
 CREATE TABLE summary(facet TEXT,label TEXT,allocated INTEGER,logical INTEGER,files INTEGER,
                     PRIMARY KEY(facet,label)) WITHOUT ROWID;
 CREATE TABLE fragments(first INTEGER PRIMARY KEY, final INTEGER NOT NULL, anchor INTEGER NOT NULL);
 CREATE INDEX by_anchor ON fragments(anchor);
 CREATE TABLE folder_times(node INTEGER PRIMARY KEY, newest INTEGER NOT NULL);
 CREATE TABLE hard_ledger(node INTEGER PRIMARY KEY,inode TEXT NOT NULL,disk INTEGER NOT NULL);
 CREATE INDEX by_inode ON hard_ledger(inode);
 PRAGMA user_version=2;
)sql";

struct Scanner {
    Database& catalog;
    Database& db;
    Job job;
    Identity root;
    string self;
    uint64_t selfInode = 0;
    Statement insert, update, problem, progress, ledger, hasLink, saveTime;
    std::map<string, unsigned> touchedLinks;
    static Number hint(uint64_t inode) { return static_cast<Number>(inode & 0x0000ffffffffffffULL); }
    bool patching = false;
    Number ageEpoch = 0;
    Number nextID = 0, errors = 0, hardLinks = 0, hardBytes = 0, linkCount = 0, placeholderCount = 0;
    Totals totals;
    vector<Branch> stack;
    vector<string> ignored;
    std::unordered_set<uint64_t> linked;
    std::map<string, Groups> groups;
    Groups& extensions = groups["extension"];
    Groups& owners = groups["owner"];
    Groups& ages = groups["age"];
    Groups& special = groups["special"];
    // Keep the hot accumulator small on projects with generated extensions.
    // Cold buckets are merged directly into the new index, never dropped.
    void flushFacets() {
        Statement save(db, "INSERT INTO summary VALUES(?,?,?,?,?) ON CONFLICT(facet,label) DO UPDATE SET "
                           "allocated=allocated+excluded.allocated,logical=logical+excluded.logical,files="
                           "files+excluded.files");
        for (auto& [facet, group] : groups) {
            for (const auto& [label, t] : group.data)
                save.run(facet, label, t.allocated, t.logical, t.files);
            group.data.clear();
        }
    }
    string current;
    attrlist attrs{};
    alignas(8) char buffer[128 * 1024];
    clock::steady_clock::time_point publishAt{};
    unsigned tick = 0;
    Scanner(Database& catalog, Database& db, const Job& job, const Identity& identity, const string& self)
        : catalog(catalog), db(db), job(job), root(identity), self(self),
          insert(
              db,
              "INSERT INTO "
              "node(id,parent,name,kind,allocated,logical,modified,uid,flags,accessed,birth,ext,inodeHint) "
              "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)"),
          update(
              db,
              "UPDATE node SET allocated=?,logical=?,files=?,folders=?,last=?,skips=?,shared=? WHERE id=?"),
          problem(db, "INSERT INTO problem VALUES(?,?,?)"),
          progress(catalog, "UPDATE scans SET "
                            "status=?,heartbeat=?,current=?,allocated=?,logical=?,files=?,folders=?,skips=?,"
                            "shared=?,errors=?,hardlinks=?,hardBytes=?,links=?,placeholders=? WHERE id=?"),
          ledger(db, "INSERT INTO hard_ledger VALUES (?,?,?)"),
          hasLink(db, "SELECT 1 FROM hard_ledger WHERE inode=? LIMIT 1"),
          saveTime(db, "INSERT OR REPLACE INTO folder_times VALUES (?,?)") {
        ageEpoch = job.started;
        FD home = open(self.c_str(), directoryFlags);
        Identity destination(home);
        if (destination.sameVolume(root))
            selfInode = destination.st.st_ino;
        attrs.bitmapcount = ATTR_BIT_MAP_COUNT;
        attrs.commonattr = ATTR_CMN_RETURNED_ATTRS | ATTR_CMN_ERROR | ATTR_CMN_NAME | ATTR_CMN_OBJTYPE |
                           ATTR_CMN_CRTIME | ATTR_CMN_MODTIME | ATTR_CMN_ACCTIME | ATTR_CMN_OWNERID |
                           ATTR_CMN_FLAGS | ATTR_CMN_FILEID;
        attrs.dirattr = ATTR_DIR_MOUNTSTATUS;
        attrs.fileattr = ATTR_FILE_LINKCOUNT | ATTR_FILE_TOTALSIZE | ATTR_FILE_ALLOCSIZE;
        attrs.forkattr = ATTR_CMNEXT_CLONE_REFCNT;
        Statement exclusions(catalog, "SELECT path FROM exclusions WHERE scan=?");
        exclusions.begin(job.id);
        while (exclusions.next())
            ignored.push_back(exclusions.text(0));
    }
    void report(Number id, const string& category, const string& message) {
        problem.run(id, category, message);
        totals.skips++;
        if (category == "access" || category == "error")
            errors++;
    }
    void error(Number id, int code) {
        report(id, code == EPERM || code == EACCES ? "access" : "error", strerror(code));
    }
    void aggregate(const Branch& b, bool finished) {
        const auto& t = b.before;
        update.run(totals.allocated - t.allocated, totals.logical - t.logical, totals.files - t.files,
                   totals.folders - t.folders, finished ? nextID : 0, totals.skips - t.skips,
                   totals.shared - t.shared, b.id);
    }
    void checkpoint(bool force = false) {
        if (!force && (++tick & 255u))
            return;
        auto instant = clock::steady_clock::now();
        if (!force && instant < publishAt)
            return;
        for (auto& b : stack)
            aggregate(b, false);
        db.run("COMMIT");
        bool paused = false;
        for (;;) {
            string action;
            {
                Statement check(catalog, "SELECT action FROM scans WHERE id=?");
                check.begin(job.id);
                if (!check.next())
                    throw Cancelled{};
                action = check.text(0);
            }
            if (action == "cancel")
                throw Cancelled{};
            // A paused scan has no new totals. Publish the transition once,
            // without rewriting the catalogue and waking every viewer on each check.
            if (!paused || action != "pause")
                progress.run(action == "pause" ? "paused" : "running", now(), patching ? "" : current,
                             totals.allocated, totals.logical, totals.files, totals.folders, totals.skips,
                             totals.shared, errors, hardLinks, hardBytes, linkCount, placeholderCount,
                             job.id);
            if (action != "pause")
                break;
            paused = true;
            usleep(350000);
        }
        struct statfs space{};
        if (!statfs(self.c_str(), &space) && (uint64_t)space.f_bavail * space.f_bsize < 512ull * 1024 * 1024)
            throw runtime_error("Less than 512 MiB free on the index disk");
        db.run("BEGIN");
        publishAt = clock::steady_clock::now() + clock::milliseconds(650);
    }
    static bool valid(const string& name) {
        return !name.empty() && name != "." && name != ".." && name.find('/') == string::npos &&
               name.find('\0') == string::npos;
    }
    static unsigned flags(const Entry& e) {
        return ((!e.name.empty() && e.name[0] == '.') || (e.flags & UF_HIDDEN) ? Hidden : 0) |
               (e.flags & SF_DATALESS ? Dataless : 0);
    }
    Number add(Number parent, const Entry& e, Kind kind, Number disk = 0, Number size = 0, unsigned extra = 0,
               const string& ext = "") {
        Number id = ++nextID;
        insert.run(id, parent, e.name, kind, disk, size, e.modified, e.uid, flags(e) | extra, e.accessed,
                   e.birth, ext, kind == File || kind == HardLink || kind == Folder ? hint(e.inode) : 0);
        if (!stack.empty() && (kind == File || kind == HardLink || kind == Folder))
            stack.back().newest = std::max(stack.back().newest, e.modified);
        return id;
    }
    void accept(Number parent, Entry e, vector<Entry>& dirs) {
        if (!valid(e.name)) {
            error(parent, EINVAL);
            return;
        }
        if (e.type == VDIR) {
            dirs.push_back(std::move(e));
            return;
        }
        if (e.type == VLNK) {
            linkCount++;
            add(parent, e, Link);
            return;
        }
        if (e.type != VREG) {
            add(parent, e, Special);
            return;
        }
        unsigned extra = 0;
        bool duplicate = false;
        if (e.links > 1 && e.inode) {
            extra |= MultipleLinks;
            // hard_ledger also covers the first name, so it remains authoritative
            // even when the in-memory set reaches its limit.
            if (patching || linked.size() >= 131072) {
                const auto inode = to_string(e.inode);
                if (patching)
                    touchedLinks[inode] = e.links;
                hasLink.begin(inode);
                duplicate = hasLink.next();
                sqlite3_reset(hasLink.stmt);
            } else
                duplicate = !linked.insert(e.inode).second;
            if (duplicate) {
                hardLinks++;
                hardBytes += e.allocated;
            }
        }
        Number bytes = duplicate ? 0 : e.allocated;
        if (e.clones > 1) {
            extra |= Shared;
            totals.shared += bytes;
        }
        if (e.clones < 0)
            extra |= UnknownSharing;
        if (e.flags & SF_DATALESS)
            placeholderCount++;
        totals.add(bytes, e.logical);
        auto ext = extension(e.name);
        auto id = add(parent, e, duplicate ? HardLink : File, bytes, e.logical, extra, ext);
        if (extra & MultipleLinks)
            ledger.run(id, to_string(e.inode), e.allocated);
        facets(ext, e.uid, e.modified, flags(e) | extra, bytes, e.logical, duplicate, 1);
    }
    void facets(const string& ext, Number uid, Number modified, unsigned f, Number bytes, Number logical,
                bool duplicate, Number change) {
        Number age = (ageEpoch / 1000 - modified) / 86400;
        auto account = [&](Groups& group, const string& label) {
            auto& t = group.data[label];
            t.allocated += bytes * change;
            t.logical += logical * change;
            t.files += change;
        };
        string band = modified <= 0 ? "unknown"
                      : age < 7     ? "week"
                      : age < 30    ? "month"
                      : age < 180   ? "half"
                      : age < 365   ? "year"
                      : age < 730   ? "two"
                                    : "old";
        account(extensions, ext);
        account(owners, to_string(uid));
        account(ages, band);
        if (f & Shared)
            account(special, "shared");
        if (f & UnknownSharing)
            account(special, "unknown");
        if (f & Dataless)
            account(special, "cloud");
        if (duplicate)
            account(special, "links");
        if (!duplicate && logical > bytes)
            account(special, "sparse");
        if (extensions.data.size() + owners.data.size() >= 16384)
            flushFacets();
    }
    void statOne(int fd, Number parent, string name, vector<Entry>& dirs) {
        struct stat s{};
        if (!valid(name)) {
            error(parent, EINVAL);
            return;
        }
        Entry e{std::move(name)};
        if (fstatat(fd, e.name.c_str(), &s, AT_SYMLINK_NOFOLLOW)) {
            int code = errno;
            error(add(parent, e, Unreadable), code);
            return;
        }
        e.type = S_ISREG(s.st_mode) ? VREG : S_ISDIR(s.st_mode) ? VDIR : S_ISLNK(s.st_mode) ? VLNK : 0;
        e.inode = s.st_ino;
        e.links = s.st_nlink;
        e.uid = s.st_uid;
        e.flags = s.st_flags;
        e.modified = s.st_mtimespec.tv_sec;
        e.accessed = s.st_atimespec.tv_sec;
        e.birth = s.st_birthtimespec.tv_sec;
        e.logical = s.st_size;
        e.allocated = s.st_blocks * 512;
        accept(parent, std::move(e), dirs);
    }
    void fallback(int fd, Number parent, vector<Entry>& dirs) {
        int copy = openat(fd, ".", directoryFlags);
        if (copy < 0) {
            error(parent, errno);
            return;
        }
        DIR* stream = fdopendir(copy);
        if (!stream) {
            error(parent, errno);
            close(copy);
            return;
        }
        try {
            for (;;) {
                errno = 0;
                dirent* row = readdir(stream);
                if (!row) {
                    if (errno)
                        error(parent, errno);
                    break;
                }
                if (!strcmp(row->d_name, ".") || !strcmp(row->d_name, ".."))
                    continue;
                statOne(fd, parent, row->d_name, dirs);
                checkpoint();
            }
        } catch (...) {
            closedir(stream);
            throw;
        }
        closedir(stream);
    }
    void list(int fd, Number parent, vector<Entry>& dirs) {
        bool readAny = false;
        for (;;) {
            int count = getattrlistbulk(fd, &attrs, buffer, sizeof(buffer), FSOPT_ATTR_CMN_EXTENDED);
            if (count < 0) {
                int code = errno;
                if (code == EINTR)
                    continue;
                if (!readAny && (code == ENOTSUP || code == EINVAL || code == EOPNOTSUPP || code == ENOSYS))
                    fallback(fd, parent, dirs);
                else
                    error(parent, code);
                return;
            }
            if (!count)
                return;
            readAny = true;
            const char* cursor = buffer;
            for (int i = 0; i < count; ++i) {
                checkpoint();
                const char* p = cursor;
                auto length = take<uint32_t>(p, buffer + sizeof(buffer));
                if (length < 24 || length > buffer + sizeof(buffer) - cursor)
                    throw runtime_error("Invalid Mac metadata length");
                cursor += length;
                auto a = take<attribute_set_t>(p, cursor);
                auto common = a.commonattr;
                unsigned code = common & ATTR_CMN_ERROR ? take<unsigned>(p, cursor) : 0;
                if (!(common & ATTR_CMN_NAME)) {
                    error(parent, code ? code : EIO);
                    continue;
                }
                const char* ref = p;
                auto nm = take<attrreference_t>(p, cursor);
                if (nm.attr_dataoffset < 0 || nm.attr_dataoffset > cursor - ref || !nm.attr_length ||
                    nm.attr_length > cursor - ref - nm.attr_dataoffset) {
                    error(parent, EINVAL);
                    continue;
                }
                Entry e{string(ref + nm.attr_dataoffset, nm.attr_length - 1)};
                if (!valid(e.name)) {
                    error(parent, EINVAL);
                    continue;
                }
                if (code) {
                    error(add(parent, e, Unreadable), code);
                    continue;
                }
                if (common & ATTR_CMN_OBJTYPE)
                    e.type = take<uint32_t>(p, cursor);
                if (common & ATTR_CMN_CRTIME)
                    e.birth = take<timespec>(p, cursor).tv_sec;
                if (common & ATTR_CMN_MODTIME)
                    e.modified = take<timespec>(p, cursor).tv_sec;
                if (common & ATTR_CMN_ACCTIME)
                    e.accessed = take<timespec>(p, cursor).tv_sec;
                if (common & ATTR_CMN_OWNERID)
                    e.uid = take<uint32_t>(p, cursor);
                if (common & ATTR_CMN_FLAGS)
                    e.flags = take<uint32_t>(p, cursor);
                if (common & ATTR_CMN_FILEID)
                    e.inode = take<uint64_t>(p, cursor);
                if (a.dirattr & ATTR_DIR_MOUNTSTATUS)
                    e.mounted = take<uint32_t>(p, cursor) & DIR_MNTSTATUS_MNTPOINT;
                if (a.fileattr & ATTR_FILE_LINKCOUNT)
                    e.links = take<unsigned>(p, cursor);
                if (a.fileattr & ATTR_FILE_TOTALSIZE)
                    e.logical = take<Number>(p, cursor);
                if (a.fileattr & ATTR_FILE_ALLOCSIZE)
                    e.allocated = take<Number>(p, cursor);
                if (a.forkattr & ATTR_CMNEXT_CLONE_REFCNT)
                    e.clones = static_cast<int>(take<uint32_t>(p, cursor));
                if (!e.type || !e.inode ||
                    (e.type == VREG && (a.fileattr & attrs.fileattr) != attrs.fileattr))
                    statOne(fd, parent, std::move(e.name), dirs);
                else
                    accept(parent, std::move(e), dirs);
            }
        }
    }
    void walk(int fd, const Entry& entry, Number parent) {
        if (parent)
            totals.folders++;
        Number id = add(parent, entry, Folder);
        stack.push_back({id, totals, entry.modified});
        checkpoint(parent == 0);
        vector<Entry> dirs;
        list(fd, id, dirs);
        // Stable sibling order also makes the first counted hard link predictable.
        std::sort(dirs.begin(), dirs.end(), [](const Entry& a, const Entry& b) { return a.name < b.name; });
        for (auto& e : dirs)
            descend(fd, id, e);
        aggregate(stack.back(), true);
        auto latest = stack.back().newest;
        if (totals.allocated - stack.back().before.allocated >= 1000000)
            saveTime.run(id, latest);
        stack.pop_back();
        if (!stack.empty())
            stack.back().newest = std::max(stack.back().newest, latest);
    }
    // One descriptor-based call normally supplies both identifiers. Fall
    // back to the full stat structures when a driver omits either field.
    static int directoryIdentity(int fd, fsid_t& volume, uint64_t& inode) {
        struct attrlist request{};
        request.bitmapcount = ATTR_BIT_MAP_COUNT;
        request.commonattr = ATTR_CMN_RETURNED_ATTRS | ATTR_CMN_FILEID;
        // ATTR_CMN_FSID alone can merge a paired System/Data volume. Ask for
        // the real filesystem ID while retaining the ordinary directory ID.
        request.forkattr = ATTR_CMNEXT_REALFSID;
        struct {
            uint32_t length;
            attribute_set_t returned;
            uint64_t file;
            fsid_t fsid;
        } meta{};
        static_assert(sizeof(meta) == 40);
        if (!fgetattrlist(fd, &request, &meta, sizeof(meta), FSOPT_ATTR_CMN_EXTENDED) &&
            meta.length == sizeof(meta) && (meta.returned.commonattr & ATTR_CMN_FILEID) &&
            (meta.returned.forkattr & ATTR_CMNEXT_REALFSID) && meta.file) {
            volume = meta.fsid;
            inode = meta.file;
            return 0;
        }
        struct statfs fs{};
        struct stat st{};
        if (fstatfs(fd, &fs) || fstat(fd, &st))
            return errno;
        volume = fs.f_fsid;
        inode = st.st_ino;
        return 0;
    }
    void descend(int fd, Number id, const Entry& e) {
        const size_t len = current.size();
        if (current != "/")
            current.push_back('/');
        current += e.name;
        checkpoint();
        if (e.mounted || (e.flags & SF_FIRMLINK)) {
            report(add(id, e, Boundary), "mount", "Separate mount or system firmlink");
        } else if (e.flags & SF_DATALESS) {
            placeholderCount++;
            report(add(id, e, Cloud), "cloud", "Cloud-only folder left online");
        } else if (e.inode == selfInode || current == self ||
                   std::find(ignored.begin(), ignored.end(), current) != ignored.end()) {
            report(add(id, e, Excluded), "excluded",
                   (e.inode == selfInode || current == self) ? "Canopy index" : "Excluded from this scan");
        } else if (stack.size() >= 512) {
            error(add(id, e, Unreadable), ELOOP);
        } else {
            FD child = openat(fd, e.name.c_str(), directoryFlags);
            if (child < 0) {
                int code = errno;
                error(add(id, e, Unreadable), code);
            } else {
                fsid_t volume{};
                uint64_t inode = 0;
                if (const int code = directoryIdentity(child, volume, inode)) {
                    error(add(id, e, Unreadable), code);
                } else if (memcmp(&volume, &root.fs.f_fsid, sizeof(fsid_t))) {
                    report(add(id, e, Boundary), "mount", "Separate mounted volume");
                } else if (e.inode && e.inode != inode) {
                    error(add(id, e, Unreadable), ESTALE);
                } else
                    walk(child, e, id);
            }
        }
        current.resize(len);
    }
    void execute(int fd) {
        db.run("BEGIN");
        current = job.path;
        Entry first;
        first.name = current == "/" ? "/" : current.substr(current.rfind('/') + 1);
        first.uid = root.st.st_uid;
        first.modified = root.st.st_mtimespec.tv_sec;
        first.birth = root.st.st_birthtimespec.tv_sec;
        first.accessed = root.st.st_atimespec.tv_sec;
        walk(fd, first, 0);
        flushFacets();
        current.clear();
        checkpoint(true);
        db.run("COMMIT");
    }
};
} // namespace canopy

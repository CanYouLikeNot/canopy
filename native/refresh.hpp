#pragma once
#include "scan.hpp"
#include <memory>
#include <set>
#include <sys/clonefile.h>

namespace canopy {
// An incremental index is an APFS clone of the previous, closed, immutable
// index. Remove only the affected ranges in the new file, then append new
// ranges. A fragment's anchor is its existing enclosing directory. The original
// depth-first numbers remain stable outside the refreshed branches.
struct Patch {
    Scanner& scan;
    Database& db;
    std::set<Number, std::greater<Number>> dirty;
    std::set<string> orphan, previousLinks;
    Number removed = 0;
    Patch(Scanner& s) : scan(s), db(s.db) {}
    struct Path {
        string parent, name;
        Number anchor = 1;
    };
    static bool contains(const string& base, const string& value) {
        return value == base || value.starts_with(base + "/");
    }
    Path resolve(int fd, const string& rel) {
        Path p;
        if (rel.empty() || rel[0] == '/')
            throw runtime_error("A refresh needs a path below the scan root.");
        string part;
        size_t from = 0;
        Statement locate(db, "SELECT id,kind FROM node WHERE parent=? AND name=?");
        for (;;) {
            size_t split = rel.find('/', from);
            part = rel.substr(from, split == string::npos ? string::npos : split - from);
            if (!Scanner::valid(part))
                throw runtime_error("Invalid refresh path.");
            p.name = part;
            if (split == string::npos)
                break;
            locate.begin(p.anchor, part);
            if (!locate.next() || locate.number(1) != Folder)
                break;
            string proposed = p.parent.empty() ? part : p.parent + "/" + part;
            // A moved ancestor may have vanished before its child event arrived.
            FD next = openat(fd, proposed.c_str(), (directoryFlags & ~O_NOFOLLOW) | O_NOFOLLOW_ANY);
            if (next < 0)
                break;
            Identity current(next);
            if (!current.sameVolume(scan.root) || (current.st.st_flags & (SF_DATALESS | SF_FIRMLINK)))
                break;
            p.parent = proposed;
            p.anchor = locate.number(0);
            from = split + 1;
        }
        return p;
    }
    // Case-insensitive APFS can resolve the old and new spelling to one entry.
    // Remove the old index key, but only append the current directory entry once.
    string actualName(int root, const Path& p) {
        FD fd = openat(root, p.parent.empty() ? "." : p.parent.c_str(),
                       (directoryFlags & ~O_NOFOLLOW) | O_NOFOLLOW_ANY);
        if (fd < 0)
            return p.name;
        attrlist a{};
        a.bitmapcount = ATTR_BIT_MAP_COUNT;
        a.commonattr = ATTR_CMN_NAME;
        alignas(8) char raw[2048];
        if (getattrlistat(fd, p.name.c_str(), &a, raw, sizeof(raw), FSOPT_NOFOLLOW))
            return p.name;
        const char* cursor = raw;
        auto length = take<uint32_t>(cursor, raw + sizeof(raw));
        if (length > sizeof(raw) || length < sizeof(uint32_t) + sizeof(attrreference_t))
            return p.name;
        const auto ref = cursor;
        auto nm = take<attrreference_t>(cursor, raw + length);
        if (nm.attr_dataoffset < 0 || nm.attr_dataoffset > raw + length - ref || !nm.attr_length ||
            nm.attr_length > raw + length - ref - nm.attr_dataoffset)
            return p.name;
        string result(ref + nm.attr_dataoffset, nm.attr_length - 1);
        return Scanner::valid(result) ? result : p.name;
    }
    string relative(Number node) {
        Statement ancestor(db, "SELECT parent,name FROM node WHERE id=?");
        string result;
        while (node > 1) {
            ancestor.begin(node);
            if (!ancestor.next() || ancestor.number(0) >= node || !Scanner::valid(ancestor.text(1)))
                throw runtime_error("Invalid hard-link ancestor.");
            result = ancestor.text(1) + (result.empty() ? "" : "/" + result);
            node = ancestor.number(0);
        }
        return result;
    }
    void mark(Number id) {
        Statement up(db, "SELECT parent FROM node WHERE id=? AND kind=0");
        while (id && dirty.insert(id).second) {
            up.begin(id);
            if (!up.next())
                throw runtime_error("Missing directory in base index.");
            id = up.number(0);
        }
    }
    void eraseRange(Number lo, Number hi) {
        Statement items(
            db, "SELECT id,kind,allocated,logical,modified,uid,flags,ext FROM node WHERE id BETWEEN ? AND ?");
        items.begin(lo, hi);
        Statement links(db, "SELECT inode,disk FROM hard_ledger WHERE node=?");
        while (items.next()) {
            removed++;
            auto id = items.number(0), k = items.number(1), f = items.number(6);
            if (k == Link)
                scan.linkCount--;
            if (k == Cloud || ((k == File || k == HardLink) && (f & Dataless)))
                scan.placeholderCount--;
            if (k == File || k == HardLink) {
                scan.facets(items.text(7), items.number(5), items.number(4), f, items.number(2),
                            items.number(3), k == HardLink, -1);
                if (f & MultipleLinks) {
                    links.begin(id);
                    if (!links.next())
                        throw runtime_error("Missing hard link accounting. Run a full scan.");
                    previousLinks.insert(links.text(0));
                    if (k == HardLink) {
                        scan.hardLinks--;
                        scan.hardBytes -= links.number(1);
                    } else
                        orphan.insert(links.text(0));
                }
            }
        }
        Statement(db, "DELETE FROM folder_times WHERE node BETWEEN ? AND ?").run(lo, hi);
        Statement(db, "DELETE FROM problem WHERE node BETWEEN ? AND ?").run(lo, hi);
        Statement(db, "DELETE FROM hard_ledger WHERE node BETWEEN ? AND ?").run(lo, hi);
        Statement(db, "DELETE FROM fragments WHERE first BETWEEN ? AND ?").run(lo, hi);
        Statement(db, "DELETE FROM node WHERE id BETWEEN ? AND ?").run(lo, hi);
        scan.checkpoint();
    }
    void erase(const Path& p) {
        vector<std::pair<Number, Number>> ranges;
        {
            Statement old(db, "SELECT id,COALESCE(last,id) FROM node WHERE parent=? AND name=?");
            old.begin(p.anchor, p.name);
            if (!old.next())
                return;
            ranges.emplace_back(old.number(0), old.number(1));
        }
        for (size_t i = 0; i < ranges.size(); ++i) {
            auto [lo, hi] = ranges[i];
            Statement more(db, "SELECT first,final FROM fragments WHERE anchor BETWEEN ? AND ?");
            more.begin(lo, hi);
            while (more.next())
                ranges.emplace_back(more.number(0), more.number(1));
        }
        for (auto [lo, hi] : ranges)
            eraseRange(lo, hi);
    }
    void promote() {
        // Deleting the first occurrence of a hard link transfers the allocation
        // to one remaining path. File totals and the type/age/owner groups agree.
        for (auto& inode : orphan) {
            Statement old(
                db, "SELECT n.id,n.parent,n.kind,l.disk,n.logical,n.modified,n.uid,n.flags,n.ext FROM "
                    "hard_ledger l JOIN node n ON n.id=l.node WHERE inode=? ORDER BY n.kind,n.id LIMIT 1");
            old.begin(inode);
            if (!old.next() || old.number(2) == File)
                continue;
            auto id = old.number(0), disk = old.number(3);
            mark(old.number(1));
            scan.facets(old.text(8), old.number(6), old.number(5), old.number(7), 0, old.number(4), true, -1);
            scan.facets(old.text(8), old.number(6), old.number(5), old.number(7), disk, old.number(4), false,
                        1);
            Statement(db, "UPDATE node SET kind=1,allocated=? WHERE id=?").run(disk, id);
            scan.hardLinks--;
            scan.hardBytes -= disk;
        }
    }
    void put(int root, const Path& p) {
        const string directory = p.parent.empty() ? "." : p.parent;
        FD fd = openat(root, directory.c_str(), (directoryFlags & ~O_NOFOLLOW) | O_NOFOLLOW_ANY);
        Identity check(fd);
        if (!check.sameVolume(scan.root) || check.st.st_flags & SF_DATALESS)
            throw runtime_error("The path is no longer on this drive.");
        scan.current = scan.job.path;
        if (!p.parent.empty())
            scan.current += (scan.current == "/" ? "" : "/") + p.parent;
        const Number first = scan.nextID + 1;
        struct stat s{};
        Entry e{p.name};
        if (fstatat(fd, p.name.c_str(), &s, AT_SYMLINK_NOFOLLOW)) {
            int code = errno;
            if (code == ENOENT) {
                Statement(db, "UPDATE node SET modified=?,accessed=? WHERE id=?")
                    .run(check.st.st_mtimespec.tv_sec, check.st.st_atimespec.tv_sec, p.anchor);
                return;
            }
            scan.error(scan.add(p.anchor, e, Unreadable), code);
        } else {
            e.type = S_ISREG(s.st_mode) ? VREG : S_ISDIR(s.st_mode) ? VDIR : S_ISLNK(s.st_mode) ? VLNK : 0;
            e.inode = s.st_ino;
            e.links = s.st_nlink;
            e.flags = s.st_flags;
            e.uid = s.st_uid;
            e.birth = s.st_birthtimespec.tv_sec;
            e.modified = s.st_mtimespec.tv_sec;
            e.accessed = s.st_atimespec.tv_sec;
            e.logical = s.st_size;
            e.allocated = s.st_blocks * 512;
            e.mounted = s.st_dev != scan.root.st.st_dev;
            if (e.type == VDIR)
                scan.descend(fd, p.anchor, e);
            else {
                if (e.type == VREG) {
                    attrlist a{};
                    a.bitmapcount = ATTR_BIT_MAP_COUNT;
                    a.commonattr = ATTR_CMN_RETURNED_ATTRS;
                    a.fileattr = ATTR_FILE_TOTALSIZE | ATTR_FILE_ALLOCSIZE;
                    a.forkattr = ATTR_CMNEXT_CLONE_REFCNT;
                    alignas(8) char raw[512];
                    if (!getattrlistat(fd, p.name.c_str(), &a, raw, sizeof(raw),
                                       FSOPT_NOFOLLOW | FSOPT_ATTR_CMN_EXTENDED)) {
                        const char* start = raw;
                        auto length = take<uint32_t>(start, raw + sizeof(raw));
                        if (length < 24 || length > sizeof(raw))
                            throw runtime_error("Invalid file attributes.");
                        const char* end = raw + length;
                        auto attr = take<attribute_set_t>(start, end);
                        if (attr.fileattr & ATTR_FILE_TOTALSIZE)
                            e.logical = take<Number>(start, end);
                        if (attr.fileattr & ATTR_FILE_ALLOCSIZE)
                            e.allocated = take<Number>(start, end);
                        if (attr.forkattr & ATTR_CMNEXT_CLONE_REFCNT)
                            e.clones = static_cast<int>(take<uint32_t>(start, end));
                    }
                }
                vector<Entry> ignored;
                scan.accept(p.anchor, std::move(e), ignored);
            }
        }
        if (first <= scan.nextID)
            Statement(db, "INSERT INTO fragments VALUES(?,?,?)").run(first, scan.nextID, p.anchor);
        Statement(db, "UPDATE node SET modified=?,accessed=? WHERE id=?")
            .run(check.st.st_mtimespec.tv_sec, check.st.st_atimespec.tv_sec, p.anchor);
    }
    void reconcileLinks(int root, Number start) {
        // Writes through one path change the other hard links too. Refresh all
        // indexed aliases of a touched inode, even outside the selected branch.
        std::set<Number> aliases;
        std::set<string> candidates = previousLinks;
        for (const auto& pair : scan.touchedLinks)
            candidates.insert(pair.first);
        if (candidates.empty())
            return;
        std::map<Number, vector<string>> hints;
        Statement all(db, "SELECT node FROM hard_ledger WHERE inode=?");
        for (auto& key : candidates) {
            all.begin(key);
            unsigned known = 0;
            while (all.next()) {
                known++;
                if (all.number(0) <= start)
                    aliases.insert(all.number(0));
            }
            // A file whose link count grew from one had no ledger row. Look
            // for it by inode hint, then independently validate its current inode.
            auto inserted = scan.touchedLinks.find(key);
            if (!previousLinks.count(key) && inserted != scan.touchedLinks.end() && known < inserted->second)
                hints[Scanner::hint(strtoull(key.c_str(), nullptr, 10))].push_back(key);
        }
        if (!hints.empty()) {
            db.run("CREATE TEMP TABLE lookup_links(token INTEGER PRIMARY KEY)");
            Statement add(db, "INSERT INTO lookup_links VALUES(?)");
            for (auto& pair : hints)
                add.run(pair.first);
            Statement possible(
                db, "SELECT id FROM node WHERE id<=? AND kind=1 AND flags&16=0 AND (inodeHint IN (SELECT "
                    "token FROM lookup_links) OR (inodeHint IS NULL AND (logical,uid,birth) IN (SELECT "
                    "n.logical,n.uid,n.birth FROM hard_ledger l JOIN node n ON n.id=l.node WHERE n.id>?)))");
            possible.begin(start, start);
            while (possible.next()) {
                const auto node = possible.number(0);
                auto rel = relative(node);
                FD file = openat(root, rel.c_str(), O_EVTONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW_ANY);
                struct stat st{};
                if (file < 0 || fstat(file, &st) || !S_ISREG(st.st_mode) ||
                    st.st_dev != scan.root.st.st_dev || st.st_nlink < 2)
                    continue;
                const auto token = Scanner::hint(st.st_ino);
                if (hints.count(token) && candidates.count(to_string(st.st_ino)))
                    aliases.insert(node);
            }
        }
        vector<Path> again;
        for (auto id : aliases) {
            const auto rel = relative(id);
            auto p = resolve(root, rel);
            if ((p.parent.empty() ? p.name : p.parent + "/" + p.name) != rel)
                throw runtime_error("A linked folder changed while refreshing. Run a full scan.");
            again.push_back(p);
        }
        for (auto& p : again) {
            mark(p.anchor);
            erase(p);
        }
        promote();
        for (auto& p : again) {
            p.name = actualName(root, p);
            put(root, p);
            scan.checkpoint();
        }
    }
    void rebuild() {
        Statement update(db, R"sql(
     UPDATE node SET (allocated,logical,files,folders,skips,shared)=(
       SELECT COALESCE(sum(allocated),0),COALESCE(sum(logical),0),COALESCE(sum(coalesce(files,kind IN (1,4))),0),
       COALESCE(sum(coalesce(folders,0)+(kind=0)),0),
       COALESCE(sum(coalesce(skips,kind>=5)),0)+(SELECT count(*) FROM problem WHERE node=?),
       COALESCE(sum(coalesce(shared,CASE WHEN flags&4 THEN allocated ELSE 0 END)),0)
       FROM node WHERE parent=?) WHERE id=?)sql");
        Statement invalidate(db, "DELETE FROM folder_times WHERE node=?");
        for (auto parent : dirty) {
            update.run(parent, parent, parent);
            invalidate.run(parent);
        }
        Statement top(db, "SELECT allocated,logical,files,folders,skips,shared FROM node WHERE id=1");
        top.begin();
        if (!top.next())
            throw runtime_error("Root metadata unavailable.");
        scan.totals = {top.number(0), top.number(1), top.number(2),
                       top.number(3), top.number(4), top.number(5)};
        Statement errors(db, "SELECT count(*) FROM problem WHERE category IN ('access','error')");
        errors.begin();
        errors.next();
        scan.errors = errors.number(0);
        scan.flushFacets();
        db.run("DELETE FROM summary WHERE files=0 AND allocated=0 AND logical=0");
        Statement verify(
            db,
            "SELECT coalesce(sum(allocated),0),coalesce(sum(logical),0),coalesce(sum(files),0),min(files) "
            "FROM summary WHERE facet=?");
        for (const char* k : {"extension", "owner", "age"}) {
            verify.begin(string(k));
            if (!verify.next() || verify.number(0) != scan.totals.allocated ||
                verify.number(1) != scan.totals.logical || verify.number(2) != scan.totals.files ||
                verify.number(3) < 0)
                throw runtime_error("Incremental totals did not reconcile. The previous scan is unchanged.");
        }
    }
    void apply(int root, const string& previous) {
        scan.patching = true;
        {
            Statement prior(
                scan.catalog,
                "SELECT s.links,s.hardlinks,s.hardBytes,s.placeholders,coalesce(i.epoch,s.started) FROM "
                "scans s LEFT JOIN scan_details i ON i.scan=s.id WHERE s.id=? AND s.status='complete'");
            prior.begin(previous);
            if (!prior.next())
                throw runtime_error("Base scan no longer available.");
            scan.linkCount = prior.number(0);
            scan.hardLinks = prior.number(1);
            scan.hardBytes = prior.number(2);
            scan.placeholderCount = prior.number(3);
            scan.ageEpoch = prior.number(4);
            Statement maxId(db,
                            "SELECT max((SELECT max(id) FROM node),(SELECT last FROM node WHERE "
                            "id=1),coalesce((SELECT final FROM fragments ORDER BY first DESC LIMIT 1),0))");
            maxId.begin();
            maxId.next();
            scan.nextID = maxId.number(0);
        }
        std::map<string, Path> replace;
        {
            Statement paths(
                scan.catalog,
                "SELECT relative FROM refresh_paths WHERE scan=? ORDER BY length(relative),relative");
            paths.begin(scan.job.id);
            while (paths.next()) {
                const auto rel = paths.text(0);
                bool covered = false;
                for (auto n = rel.find('/'); n != string::npos; n = rel.find('/', n + 1)) {
                    if (replace.count(rel.substr(0, n))) {
                        covered = true;
                        break;
                    }
                }
                if (covered)
                    continue;
                auto p = resolve(root, rel);
                auto key = p.parent.empty() ? p.name : p.parent + "/" + p.name;
                replace[key] = p;
            }
        }
        if (replace.empty())
            throw runtime_error("No selected changes.");
        db.run("BEGIN");
        const auto start = scan.nextID;
        std::map<string, Path> current;
        for (auto& [path, p] : replace) {
            mark(p.anchor);
            erase(p);
            auto spelling = actualName(root, p);
            if (spelling != p.name) {
                p.name = spelling;
                erase(p);
            }
            current[p.parent.empty() ? p.name : p.parent + "/" + p.name] = p;
        }
        promote();
        for (auto& [path, p] : current) {
            put(root, p);
            scan.checkpoint();
        }
        reconcileLinks(root, start);
        rebuild();
        scan.current.clear();
        scan.checkpoint(true);
        db.run("COMMIT");
        Statement(scan.catalog, "UPDATE scan_details SET epoch=?,refreshed=?,added=?,removed=? WHERE scan=?")
            .run(scan.ageEpoch, replace.size(), scan.nextID - start, removed, scan.job.id);
    }
};
} // namespace canopy

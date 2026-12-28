#include "allocation.hpp"
#include "journal.hpp"
#include "measure.hpp"
#include "mounts.hpp"
#include "refresh.hpp"
#include "scan.hpp"
#include "timeline.hpp"
#include <memory>
#include <pwd.h>
#include <sys/types.h>

namespace canopy {
bool validID(const string& id) {
    return id.size() == 36 && id.find_first_not_of("abcdef0123456789-") == string::npos;
}
void runJob(Database& catalog, const string& home, const Job& job, bool& ownsIndex) {
    if (!validID(job.id))
        throw runtime_error("Invalid scan ID");
    string file = home + "/" + job.id + ".sqlite";
    FD root = open(job.path.c_str(), directoryFlags);
    Identity source(root);
    if (source.key() != job.signature)
        throw runtime_error("The selected folder or mounted drive has changed. Choose it again.");
    if (source.st.st_flags & SF_DATALESS)
        throw runtime_error("The selected folder is a cloud placeholder.");
    string previous;
    {
        Statement rec(catalog, "SELECT base FROM scan_details WHERE scan=?");
        rec.begin(job.id);
        if (rec.next())
            previous = rec.text(0);
    }
    if (!previous.empty()) {
        if (!validID(previous))
            throw runtime_error("Invalid baseline.");
        Statement origin(
            catalog,
            "SELECT a.path FROM scans a JOIN scans b ON a.target=b.target AND a.signature=b.signature AND "
            "a.path=b.path WHERE a.id=? AND b.id=? AND a.status='complete'");
        origin.begin(previous, job.id);
        if (!origin.next())
            throw runtime_error("The original drive, path or baseline has changed.");
        string original = home + "/" + previous + ".sqlite";
        struct stat wal{}, base{};
        if (lstat(original.c_str(), &base) || !S_ISREG(base.st_mode) || base.st_uid != getuid() ||
            base.st_nlink != 1)
            throw runtime_error("Invalid original index.");
        if (!lstat((original + "-wal").c_str(), &wal) && wal.st_size > 0)
            throw runtime_error("Index is still being finalised. Retry the refresh.");
        if (clonefile(original.c_str(), file.c_str(), CLONE_NOFOLLOW))
            throw runtime_error("This index disk cannot create an APFS clone. Use a full scan.");
    } else {
        Statement(catalog, "UPDATE scan_details SET cursor=?,epoch=? WHERE scan=?")
            .run(eventCursor(source), job.started, job.id);
        FD index = open(file.c_str(), O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, 0600);
        if (index < 0)
            throw runtime_error("Could not reserve a private index file");
    }
    ownsIndex = true;
    {
        Database db(file);
        if (previous.empty())
            db.run(schema);
        else {
            db.run("PRAGMA trusted_schema=OFF;PRAGMA cache_size=-12288;PRAGMA synchronous=NORMAL;");
            // Early 2.0 baselines did not store per-folder dates or inode hints.
            // Schema adjustments apply to the new clone only.
            db.run(
                "CREATE TABLE IF NOT EXISTS folder_times(node INTEGER PRIMARY KEY,newest INTEGER NOT NULL);");
            if (sqlite3_table_column_metadata(db.handle, nullptr, "node", "inodeHint", nullptr, nullptr,
                                              nullptr, nullptr, nullptr) != SQLITE_OK)
                db.run("ALTER TABLE node ADD COLUMN inodeHint INTEGER");
        }
        auto scanner = std::make_unique<Scanner>(catalog, db, job, source, home);
        if (previous.empty())
            scanner->execute(root);
        else
            Patch(*scanner).apply(root, previous);
        db.run("PRAGMA wal_checkpoint(TRUNCATE)");
        retainTimeline(catalog, db, job, scanner->nextID);
        FD check = open(job.path.c_str(), directoryFlags);
        if (check < 0 || Identity(check).key() != job.signature)
            throw runtime_error("Drive was disconnected or folder replaced during the scan");
    }
}
void removeIndex(const string& home, const string& id) {
    if (!validID(id))
        return;
    for (auto suffix : {".sqlite-wal", ".sqlite-shm", ".sqlite"}) {
        auto name = home + "/" + id + suffix;
        if (unlink(name.c_str()) && errno != ENOENT)
            throw runtime_error("Cannot clear the incomplete index");
    }
}
void processQueue(const string& home) {
    FD guard = open((home + "/worker.lock").c_str(), O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (guard < 0 || flock(guard, LOCK_EX))
        throw runtime_error("Cannot lock scan queue");
    Database catalog(home + "/catalog.sqlite");
    // Only the worker holding this exclusive lock may change a running job
    // into an interrupted one. A long read or sleeping Mac cannot trigger it.
    vector<string> interrupted;
    {
        Statement stale(catalog, "SELECT id FROM scans WHERE status IN ('running','paused')");
        stale.begin();
        while (stale.next())
            interrupted.push_back(stale.text(0));
    }
    for (const auto& id : interrupted) {
        Statement(catalog,
                  "UPDATE scans SET status='failed',message='Scan interrupted. Start another scan to "
                  "retry.',finished=?,current='',pid=0 WHERE id=? AND status IN ('running','paused')")
            .run(now(), id);
        if (sqlite3_changes(catalog.handle))
            removeIndex(home, id);
    }
    for (;;) {
        Job job;
        {
            Statement next(
                catalog, "SELECT id,path,signature FROM scans WHERE status='queued' ORDER BY rowid LIMIT 1");
            next.begin();
            if (!next.next())
                return;
            job = {next.text(0), next.text(1), next.text(2), now()};
        }
        Statement(
            catalog,
            "UPDATE scans SET status='running',heartbeat=?,started=?,pid=? WHERE id=? AND status='queued'")
            .run(job.started, job.started, getpid(), job.id);
        if (!sqlite3_changes(catalog.handle))
            continue;
        string state = "complete", message;
        bool ownsIndex = false;
        try {
            runJob(catalog, home, job, ownsIndex);
        } catch (const Cancelled&) {
            state = "cancelled";
        } catch (const std::exception& e) {
            state = "failed";
            message = e.what();
        }
        struct stat index{};
        if (state == "complete")
            stat((home + "/" + job.id + ".sqlite").c_str(), &index);
        else if (ownsIndex)
            removeIndex(home, job.id);
        // Controls can arrive while the index is checkpointed or its timeline
        // is being recorded. Publish completion only if the same SQL write
        // observes no outstanding pause or cancellation.
        Statement finish(
            catalog,
            "UPDATE scans SET status=?,message=?,finished=?,heartbeat=?,current='',pid=0,cacheBytes=? "
            "WHERE id=? AND (?!='complete' OR coalesce(action,'') NOT IN ('pause','cancel'))");
        for (;;) {
            finish.run(state, message, now(), now(), index.st_size, job.id, state);
            if (sqlite3_changes(catalog.handle))
                break;
            string action;
            {
                Statement get(catalog, "SELECT action FROM scans WHERE id=?");
                get.begin(job.id);
                if (!get.next())
                    throw runtime_error("Queued scan is missing.");
                action = get.text(0);
            }
            if (action == "cancel") {
                if (ownsIndex) {
                    removeIndex(home, job.id);
                    Statement(catalog, "DELETE FROM timelines WHERE scan=?").run(job.id);
                    Statement(catalog, "DELETE FROM timeline_status WHERE scan=?").run(job.id);
                }
                index.st_size = 0;
                state = "cancelled";
            } else if (action == "pause") {
                Statement(catalog, "UPDATE scans SET status='paused',heartbeat=? WHERE id=? AND "
                                   "status='running' AND action='pause'")
                    .run(now(), job.id);
                usleep(350000);
            }
        }
        Statement(catalog, "DELETE FROM refresh_paths WHERE scan=?").run(job.id);
        Statement(catalog,
                  "DELETE FROM analysis_cache WHERE scan IN (SELECT id FROM scans WHERE status='history')")
            .run();
        // Keep the latest two full, unpinned indexes for each target, plus
        // all explicitly saved indexes. Analytics history stays in the catalogue.
        if (state == "complete") {
            vector<string> expired;
            {
                Statement old(catalog,
                              "SELECT id FROM scans WHERE target=(SELECT target FROM scans WHERE id=?) AND "
                              "status='complete' AND kept=0 AND id IN (SELECT scan FROM scan_details WHERE "
                              "method!='legacy') "
                              "AND id NOT IN (SELECT base FROM scan_details JOIN scans s ON s.id=scan WHERE "
                              "s.status IN ('running','paused','queued')) "
                              "AND id NOT IN (SELECT scan FROM plan_sources) AND id NOT IN (SELECT scan FROM "
                              "pinned_history) ORDER BY finished DESC,rowid DESC LIMIT -1 OFFSET 2");
                old.begin(job.id);
                while (old.next())
                    expired.push_back(old.text(0));
            }
            for (auto& id : expired) {
                Statement(catalog, "UPDATE scans SET status='history',cacheBytes=0 WHERE id=? AND "
                                   "status='complete' AND kept=0 AND id NOT IN (SELECT scan FROM "
                                   "plan_sources) AND id NOT IN (SELECT scan FROM pinned_history)")
                    .run(id);
                if (sqlite3_changes(catalog.handle))
                    removeIndex(home, id);
            }
        }
    }
}
} // namespace canopy

int main(int argc, char** argv) {
    using namespace canopy;
    umask(0077);
    try {
        if (argc < 3)
            return 64;
        string action = argv[1];
        if (action == "--measure") {
            setpriority(PRIO_PROCESS, 0, 12);
            puts(inspectSelection(argc, argv).c_str());
        } else if (action == "--cursor") {
            FD fd = open(argv[2], (directoryFlags & ~O_NOFOLLOW) | O_NOFOLLOW_ANY);
            puts(eventCursor(Identity(fd)).c_str());
        } else if (action == "--events" && argc == 4) {
            replay(argv[2], argv[3]);
        } else if (action == "--allocation" && argc == 5) {
            inspectPath(argv[2], argv[3], argv[4]);
        } else if (action == "--mounts") {
            fputs(mountTable(!strcmp(argv[2], "identities")).c_str(), stdout);
        } else if (action == "--identify") {
            FD fd = open(argv[2], directoryFlags);
            Identity ident(fd);
            printf("%s\n%s", ident.key().c_str(), ident.fs.f_mntonname);
        } else if (action == "--owners") {
            for (int i = 2; i < argc; ++i) {
                auto owner = getpwuid(static_cast<uid_t>(strtoul(argv[i], nullptr, 10)));
                if (owner)
                    printf("%s\t%s\n", argv[i], owner->pw_name);
            }
        } else if (action == "--work") {
            setpriority(PRIO_PROCESS, 0, 12);
            struct rlimit files{};
            if (!getrlimit(RLIMIT_NOFILE, &files) && files.rlim_cur < 1024) {
                files.rlim_cur = std::min<rlim_t>(1024, files.rlim_max);
                setrlimit(RLIMIT_NOFILE, &files);
            }
            processQueue(argv[2]);
        } else
            return 64;
    } catch (const std::exception& e) {
        fprintf(stderr, "%s\n", e.what());
        return 1;
    }
    return 0;
}

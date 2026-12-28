// Exercise the scanner's memory limits without creating thousands of files.
// The directory descriptor supplies a volume identity only. Both databases
// live entirely in memory and no filesystem traversal is requested.
#include "../native/scan.hpp"
#include <cassert>

using namespace canopy;

static Number scalar(Database& db, const char* sql) {
    Statement query(db, sql);
    query.begin();
    assert(query.next());
    return query.number(0);
}

int main() {
    Database catalogue(":memory:"), db(":memory:");
    catalogue.run("CREATE TABLE scans(status,heartbeat,current,allocated,logical,files,folders,skips,"
                  "shared,errors,hardlinks,hardBytes,links,placeholders,id);"
                  "CREATE TABLE exclusions(scan,path)");
    db.run(schema);
    db.run("BEGIN");
    FD fd(open(".", directoryFlags));
    Scanner scan(catalogue, db, {"test", ".", "", now()}, Identity(fd), ".");
    // Model a directory with a different extension per item, then account
    // for two more instances of a previously flushed key in a new batch.
    for (int n = 0; n < 17000; ++n)
        scan.facets("type" + to_string(n), 501, 1, 0, 4, 8, false, 1);
    assert(scan.extensions.data.size() < 1000);
    assert(scalar(db, "SELECT count(*) FROM summary WHERE facet='extension'") >= 16000);
    scan.facets("type0", 501, 1, 0, 4, 8, false, 1);
    scan.facets("type0", 501, 1, 0, 4, 8, false, 1);
    scan.flushFacets();
    assert(scalar(db, "SELECT sum(files) FROM summary WHERE facet='extension'") == 17002);
    assert(scalar(db, "SELECT allocated FROM summary WHERE facet='extension' AND label='type0'") == 12);
    assert(scalar(db, "SELECT logical FROM summary WHERE facet='owner' AND label='501'") == 17002 * 8);
    // Exercise the same merge with negative deltas used in partial rescans.
    scan.facets("type0", 501, 1, 0, 4, 8, false, -1);
    scan.flushFacets();
    assert(scalar(db, "SELECT files FROM summary WHERE facet='extension' AND label='type0'") == 2);
    // Prime the hot set one inode below the cut-off. Both a cached inode
    // and an uncached one must still resolve through the on-disk ledger.
    for (uint64_t i = 1; i < 131072; ++i)
        scan.linked.insert(i);
    vector<Entry> dirs;
    Entry root;
    root.name = "root";
    root.type = VDIR;
    const auto parent = scan.add(0, root, Folder);
    for (uint64_t i = 0; i < 6; ++i) {
        Entry file;
        file.name = "part-" + to_string(i) + ".mov";
        file.type = VREG;
        file.inode = 200000 + i % 2;
        file.links = 3;
        file.logical = 127;
        file.allocated = 4096;
        scan.accept(parent, file, dirs);
        assert(scan.linked.size() == 131072);
    }
    assert(scan.totals.allocated == 2 * 4096 && scan.totals.logical == 6 * 127);
    assert(scan.hardLinks == 4 && scan.hardBytes == 4 * 4096);
    assert(scalar(db, "SELECT count(*) FROM hard_ledger") == 6);
    assert(scalar(db, "SELECT count(*) FROM node WHERE kind=1") == 2);
    assert(scalar(db, "SELECT count(*) FROM node WHERE kind=4") == 4);
    db.run("COMMIT");
    puts("Bounded scanner counters, incremental deltas and hard-link spillover passed.");
}

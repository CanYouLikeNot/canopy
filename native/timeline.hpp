#pragma once
#include "scan.hpp"
namespace canopy {
// Retain a bounded sample even when an unpinned full index ages out.
// Keep major branches, the first level, and every folder in small trees.
inline void retainTimeline(Database& catalogue, Database& db, const Job& job, const Number entries) {
    const char* sql =
        entries <= 10000
            ? "SELECT id,parent,name,allocated,logical,files FROM node WHERE kind=0 ORDER BY allocated DESC "
              "LIMIT 2000"
            : "SELECT id,parent,name,allocated,logical,files FROM (SELECT "
              "id,parent,name,allocated,logical,files FROM node INDEXED BY large_folder WHERE kind=0 AND "
              "allocated>=1000000 ORDER BY allocated DESC,id LIMIT 2000) UNION SELECT "
              "id,parent,name,allocated,logical,files FROM (SELECT id,parent,name,allocated,logical,files "
              "FROM node WHERE parent=1 AND kind=0 ORDER BY allocated DESC LIMIT 512)";
    struct Point {
        string path;
        Number disk, logical, files;
    };
    vector<Point> points;
    {
        Statement rows(db, sql);
        Statement up(db, "SELECT parent,name FROM node WHERE id=? AND kind=0");
        rows.begin();
        while (rows.next()) {
            if (rows.number(0) == 1)
                continue;
            auto parent = rows.number(1);
            auto name = rows.text(2);
            while (parent > 1) {
                up.begin(parent);
                if (!up.next() || up.number(0) >= parent)
                    throw runtime_error("Cannot save timeline for invalid folder.");
                parent = up.number(0);
                name = up.text(1) + "/" + name;
            }
            points.push_back({name, rows.number(3), rows.number(4), rows.number(5)});
        }
    }
    catalogue.run("BEGIN IMMEDIATE");
    try {
        Statement save(catalogue, "INSERT OR REPLACE INTO timelines VALUES(?,?,?,?,?)");
        for (auto& p : points)
            save.run(job.id, p.path, p.disk, p.logical, p.files);
        Statement(catalogue, "INSERT OR REPLACE INTO timeline_status VALUES(?,?,?)")
            .run(job.id, points.size(), now());
        catalogue.run("COMMIT");
    } catch (...) {
        catalogue.run("ROLLBACK");
        throw;
    }
}
} // namespace canopy

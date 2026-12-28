#pragma once
#include <sqlite3.h>
#include <stdexcept>
#include <string>

namespace canopy {
using std::string;
using Number = sqlite3_int64;
struct Database {
    sqlite3* handle = nullptr;
    explicit Database(const string& file) {
        // Each connection belongs to this scanner thread. SQLite still takes
        // normal file locks and honours WAL readers in the app and MCP.
        int rc = sqlite3_open_v2(file.c_str(), &handle,
                                 SQLITE_OPEN_READWRITE | SQLITE_OPEN_NOFOLLOW | SQLITE_OPEN_NOMUTEX, nullptr);
        if (rc != SQLITE_OK) {
            string message = sqlite3_errmsg(handle);
            sqlite3_close(handle);
            throw std::runtime_error(message);
        }
        sqlite3_busy_timeout(handle, 10000);
    }
    Database(const Database&) = delete;
    ~Database() { sqlite3_close(handle); }
    void run(const char* sql) {
        if (sqlite3_exec(handle, sql, nullptr, nullptr, nullptr) != SQLITE_OK)
            throw std::runtime_error(sqlite3_errmsg(handle));
    }
};
struct Statement {
    sqlite3_stmt* stmt = nullptr;
    sqlite3* db;
    int parameterCount;
    Statement(Database& file, const char* sql) : db(file.handle) {
        check(sqlite3_prepare_v2(db, sql, -1, &stmt, nullptr));
        parameterCount = sqlite3_bind_parameter_count(stmt);
    }
    Statement(const Statement&) = delete;
    ~Statement() { sqlite3_finalize(stmt); }
    void check(int rc) {
        if (rc != SQLITE_OK)
            throw std::runtime_error(sqlite3_errmsg(db));
    }
    void bind(int i, Number value) { check(sqlite3_bind_int64(stmt, i, value)); }
    void bind(int i, const string& value) {
        check(sqlite3_bind_text(stmt, i, value.data(), static_cast<int>(value.size()), SQLITE_TRANSIENT));
    }
    template <typename... Args> void begin(const Args&... args) {
        check(sqlite3_reset(stmt));
        int i = 0;
        (bind(++i, args), ...);
        if (i != parameterCount)
            throw std::runtime_error("Incorrect SQL arguments");
    }
    template <typename... Args> void run(const Args&... args) {
        begin(args...);
        if (sqlite3_step(stmt) != SQLITE_DONE)
            throw std::runtime_error(sqlite3_errmsg(db));
        // begin() resets the statement before its next use. SQLITE_DONE has
        // already finished this write; resetting it twice adds per-row work.
    }
    bool next() {
        int rc = sqlite3_step(stmt);
        if (rc == SQLITE_ROW)
            return true;
        if (rc == SQLITE_DONE)
            return false;
        throw std::runtime_error(sqlite3_errmsg(db));
    }
    string text(int i) {
        auto p = sqlite3_column_text(stmt, i);
        return p ? reinterpret_cast<const char*>(p) : "";
    }
    Number number(int i) { return sqlite3_column_int64(stmt, i); }
};
} // namespace canopy

#pragma once
#include <cstdlib>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <sys/attr.h>
#include <sys/mount.h>
#include <unistd.h>
#include <uuid/uuid.h>

namespace canopy {
// The scanner and the in-process desktop/CLI path share the same wire format.
// Use a private table: more than one query worker may enumerate mounts at once.
inline std::string mountTable(bool identities) {
    struct statfs* table = nullptr;
    int count = getmntinfo_r_np(&table, MNT_NOWAIT);
    std::unique_ptr<struct statfs, decltype(&std::free)> guard(table, &std::free);
    if (count <= 0)
        throw std::runtime_error("Cannot list mounts");
    constexpr char hex[] = "0123456789abcdef";
    std::string out;
    out.reserve(200 * count);
    for (int i = 0; i < count; i++) {
        const auto& row = table[i];
        out += std::to_string(row.f_flags);
        out += '\t';
        out += std::to_string((uint64_t)row.f_bsize * row.f_blocks);
        out += '\t';
        out += std::to_string((uint64_t)row.f_bsize * row.f_bavail);
        for (const char* value : {row.f_mntonname, row.f_mntfromname, row.f_fstypename}) {
            out += '\t';
            while (*value) {
                const auto ch = static_cast<unsigned char>(*value++);
                out += hex[ch >> 4];
                out += hex[ch & 15];
            }
        }
        // Never query an offline network drive for a provisional drive label.
        if (identities && (row.f_flags & MNT_LOCAL) && !strncmp(row.f_mntfromname, "/dev/disk", 9)) {
            struct attrlist attr{};
            attr.bitmapcount = ATTR_BIT_MAP_COUNT;
            attr.volattr = ATTR_VOL_INFO | ATTR_VOL_UUID;
            struct {
                uint32_t length;
                uuid_t uuid;
            } result{};
            if (!getattrlist(row.f_mntonname, &attr, &result, sizeof(result), FSOPT_NOFOLLOW) &&
                result.length == sizeof(result) && !uuid_is_null(result.uuid)) {
                uuid_string_t uuid;
                uuid_unparse_upper(result.uuid, uuid);
                out += '\t';
                out += uuid;
            }
        }
        out += '\n';
    }
    return out;
}
} // namespace canopy

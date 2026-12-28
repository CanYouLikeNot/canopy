// A live inspection is explicit and applies only to an indexed regular file.
// Directory descriptors keep traversal on the original mount. Neither file
// contents nor the destination of a symlink are opened.
#pragma once
#include "scan.hpp"
#include <sstream>

namespace canopy {
void inspectAllocation(int fd, const Identity& root, const string& relative) {
    size_t slash = relative.find('/');
    string part = relative.substr(0, slash);
    if (!Scanner::valid(part))
        throw runtime_error("Invalid relative path.");
    if (slash != string::npos) {
        FD child = openat(fd, part.c_str(), directoryFlags);
        Identity sub(child);
        if (!sub.sameVolume(root))
            throw runtime_error("The path crosses another volume.");
        if (sub.st.st_flags & SF_DATALESS)
            throw runtime_error("The parent folder is now offline.");
        inspectAllocation(child, root, relative.substr(slash + 1));
        return;
    }
    attrlist attrs{};
    attrs.bitmapcount = ATTR_BIT_MAP_COUNT;
    attrs.commonattr =
        ATTR_CMN_RETURNED_ATTRS | ATTR_CMN_OBJTYPE | ATTR_CMN_MODTIME | ATTR_CMN_FLAGS | ATTR_CMN_FILEID;
    attrs.fileattr = ATTR_FILE_LINKCOUNT | ATTR_FILE_TOTALSIZE | ATTR_FILE_ALLOCSIZE;
    attrs.forkattr = ATTR_CMNEXT_PRIVATESIZE | ATTR_CMNEXT_CLONEID | ATTR_CMNEXT_CLONE_REFCNT;
    alignas(8) char out[1024];
    if (getattrlistat(fd, part.c_str(), &attrs, out, sizeof(out), FSOPT_NOFOLLOW | FSOPT_ATTR_CMN_EXTENDED) !=
        0)
        throw runtime_error(strerror(errno));
    const char* p = out;
    const auto length = take<unsigned>(p, out + sizeof(out));
    if (length < 24 || length > sizeof(out))
        throw runtime_error("Unexpected attribute length.");
    const char* end = out + length;
    auto a = take<attribute_set_t>(p, end);
    if (!(a.commonattr & ATTR_CMN_OBJTYPE) || take<unsigned>(p, end) != VREG)
        throw runtime_error("The path is no longer a regular file.");
    auto modified = a.commonattr & ATTR_CMN_MODTIME ? take<timespec>(p, end).tv_sec : 0;
    auto flags = a.commonattr & ATTR_CMN_FLAGS ? take<unsigned>(p, end) : 0;
    auto inode = a.commonattr & ATTR_CMN_FILEID ? take<uint64_t>(p, end) : 0;
    auto links = a.fileattr & ATTR_FILE_LINKCOUNT ? take<unsigned>(p, end) : 0;
    auto size = a.fileattr & ATTR_FILE_TOTALSIZE ? take<Number>(p, end) : -1;
    auto disk = a.fileattr & ATTR_FILE_ALLOCSIZE ? take<Number>(p, end) : -1;
    auto priv = a.forkattr & ATTR_CMNEXT_PRIVATESIZE ? take<Number>(p, end) : -1;
    auto stream = a.forkattr & ATTR_CMNEXT_CLONEID ? take<uint64_t>(p, end) : 0;
    auto references = a.forkattr & ATTR_CMNEXT_CLONE_REFCNT ? take<unsigned>(p, end) : 0;
    if (size < 0 || disk < 0)
        throw runtime_error("The filesystem did not report allocation information.");
    std::ostringstream json;
    json << "{\"logical\":" << size << ",\"allocated\":" << disk << ",\"modified\":" << modified
         << ",\"privateBytes\":" << (priv < 0 ? "null" : to_string(priv))
         << ",\"cloneReferences\":" << (references ? to_string(references) : "null")
         << ",\"hardLinks\":" << links << ",\"offline\":" << (flags & SF_DATALESS ? "true" : "false")
         << ",\"inode\":\"" << inode
         << "\",\"stream\":" << (stream ? "\"" + to_string(stream) + "\"" : "null") << "}";
    puts(json.str().c_str());
}
void inspectPath(const string& path, const string& signature, const string& relative) {
    FD fd = open(path.c_str(), directoryFlags);
    Identity origin(fd);
    if (origin.key() != signature)
        throw runtime_error("The scan root has changed or the original device is offline.");
    inspectAllocation(fd, origin, relative);
}
} // namespace canopy

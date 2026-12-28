// Read-only macOS storage and process counters. This module has no file-operation,
// arbitrary path or shell command API. Node loads it once per process.
#include "mounts.hpp"
#include "monitor.h"
#import <Foundation/Foundation.h>
#include <node_api.h>

static napi_value fail(napi_env env, const char* message) {
    napi_throw_error(env, nullptr, message);
    return nullptr;
}
static napi_value mounts(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value arg, result;
    bool identities = false;
    if (napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr) != napi_ok || !count ||
        napi_get_value_bool(env, arg, &identities) != napi_ok)
        return fail(env, "Missing mount options.");
    try {
        const auto rows = canopy::mountTable(identities);
        if (napi_create_string_utf8(env, rows.data(), rows.size(), &result) != napi_ok)
            return fail(env, "Could not read mount table.");
        return result;
    } catch (const std::exception& ex) {
        return fail(env, ex.what());
    }
}
static napi_value decode(napi_env env, napi_callback_info info) {
    size_t count = 1, bytes = 0;
    napi_value arg, result;
    void* data = nullptr;
    if (napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr) != napi_ok || !count ||
        napi_get_buffer_info(env, arg, &data, &bytes) != napi_ok || !data || !bytes ||
        bytes > 16 * 1024 * 1024)
        return fail(env, "Missing Disk Utility property list.");
    @autoreleasepool {
        NSData* source = [NSData dataWithBytesNoCopy:data length:bytes freeWhenDone:NO];
        id object = [NSPropertyListSerialization propertyListWithData:source
                                                              options:NSPropertyListImmutable
                                                               format:nil
                                                                error:nil];
        if (![object isKindOfClass:[NSDictionary class]] || ![NSJSONSerialization isValidJSONObject:object])
            return fail(env, "Invalid Disk Utility property list.");
        NSData* json = [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
        if (!json || napi_create_string_utf8(env, static_cast<const char*>(json.bytes), json.length,
                                             &result) != napi_ok)
            return fail(env, "Cannot decode Disk Utility properties.");
        return result;
    }
}
static napi_value processString(napi_env env, char* data) {
    if (!data)
        return fail(env, "macOS could not verify this reading. Refresh and try again.");
    napi_value result;
    auto status = napi_create_string_utf8(env, data, NAPI_AUTO_LENGTH, &result);
    free(data);
    if (status != napi_ok)
        return fail(env, "Cannot read process data.");
    return result;
}
static napi_value snapshot(napi_env env, napi_callback_info info) {
    char selected[80] = {};
    napi_value arg;
    size_t count = 1, length = 0;
    if (napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr) != napi_ok ||
        (count && (napi_get_value_string_utf8(env, arg, selected, sizeof(selected), &length) != napi_ok ||
                   length >= sizeof(selected) - 1 || strlen(selected) != length)))
        return fail(env, "Invalid selected process.");
    return processString(env, canopy_resource_snapshot(selected));
}
static napi_value processPath(napi_env env, napi_callback_info info) {
    napi_value args[2];
    size_t count = 2, length = 0;
    int32_t pid = 0;
    char expected[80];
    if (napi_get_cb_info(env, info, &count, args, nullptr, nullptr) != napi_ok || count != 2 ||
        napi_get_value_int32(env, args[0], &pid) != napi_ok || pid < 1 ||
        napi_get_value_string_utf8(env, args[1], expected, sizeof(expected), &length) != napi_ok ||
        !length || length >= sizeof(expected) - 1 || strlen(expected) != length)
        return fail(env, "Invalid process reference.");
    return processString(env, canopy_process_path(pid, expected));
}
NAPI_MODULE_INIT() {
    napi_property_descriptor fns[] = {
        {"resources", nullptr, snapshot, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"processPath", nullptr, processPath, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"mounts", nullptr, mounts, nullptr, nullptr, nullptr, napi_default, nullptr},
        {"plist", nullptr, decode, nullptr, nullptr, nullptr, napi_default, nullptr},
    };
    if (napi_define_properties(env, exports, sizeof(fns) / sizeof(fns[0]), fns) != napi_ok)
        return fail(env, "Cannot initialise system queries.");
    return exports;
}

#pragma once
#ifdef __cplusplus
extern "C" {
#endif
// Both read-only clients free the returned UTF-8 data after copying it.
char* canopy_resource_snapshot(const char* selected);
char* canopy_process_path(int pid, const char* expected);
#ifdef __cplusplus
}
#endif

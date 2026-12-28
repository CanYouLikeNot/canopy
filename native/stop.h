#pragma once
#include "monitor.h"
#ifdef __cplusplus
extern "C" {
#endif
// Desktop only. The handle holds the inspected process identity and mode
// across the native sheet. It expires and can only be used once.
typedef struct CanopyStop CanopyStop;
CanopyStop* canopy_prepare_stop(int pid, const char* expected, int force);
const char* canopy_stop_path(const CanopyStop* stop);
int canopy_submit_stop(CanopyStop* stop);
int canopy_original_ended(const CanopyStop* stop);
void canopy_discard_stop(CanopyStop* stop);
#ifdef __cplusplus
}
#endif

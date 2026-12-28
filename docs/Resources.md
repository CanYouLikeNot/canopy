# Canopy Resource Monitor

Open **Resource monitor** with ⌘8. Use ⌘1 to return to **All drives**. Both views are local. The monitor can start before drive capacity checks finish.

## Find a memory increase

1. Read **Physical memory** and the pressure indicator. Press the card for a guide. A Mac can use most of its RAM while pressure remains normal.
2. Select **By app** and sort by **Memory**. Expand a group with its arrow. The count includes individual instances and helpers. A process with no group arrow opens directly.
3. Choose **Reset baseline**, start the job you want to observe, then select **Growing**. The change column compares current footprints with the baseline. A dash means the process is new or one of the measurements is missing. Group changes can also reflect processes starting or exiting.
4. Choose **Processes** for a flat list. Search with ⌘F by process name, app or exact PID. Search temporarily shows individual matches. Filters include applications, services, your account and system processes. Select any column heading again to reverse the order. Use the arrow keys, Home, End, Page Up, Page Down and Return to navigate the list.
5. Click an individual row. The inspector follows that exact process while other rows change rank. **Process tree** lists its parent chain and descendants. Selecting another entry follows that instance. A new process with a recycled PID does not inherit the selection. Escape closes the inspector.

**Auto** starts with two readings close together so CPU and disk rates appear quickly. It then updates every two seconds. Elevated or critical memory pressure or at least 85% CPU usage changes the interval to five seconds. It returns to two seconds once pressure eases and CPU usage falls to 70% or less. The toolbar shows the interval. For a fixed rate, choose one, two, five or ten seconds.

While the monitor is open, the drive sidebar keeps its most recent capacity figures. Connecting or disconnecting a drive still updates the list. Returning to storage refreshes capacity figures older than 90 seconds. This keeps routine disk checks out of your CPU and RAM readings.

**Pause** holds the last reading. Refresh or ⌘R takes one more reading. Returning from a pause or sleep starts a fresh rate interval. Charts show up to 45 readings at equal spacing and rescale to the current range. CPU is shown on a 0–100% scale in the summary card. The first sample has no prior time interval for rates.

## What the numbers mean

| Label                   | Interpretation                                                                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Physical memory         | Estimated use from host page counts. Free, file-backed and purgeable pages are treated as available. Wired and compressed amounts are separated from the remaining used pages. This estimate can differ from Activity Monitor.              |
| Pressure                | The Mac’s reported pressure level. Elevated or critical pressure is a reason to investigate. An unavailable signal is marked unknown.                                                                                                       |
| Swap                    | Disk space macOS currently uses for memory pages. The allocated swap pool can resize. Click the card for movement into and out of swap.                                                                                                     |
| Memory                  | Footprint attributed to an individual process by macOS. Compressed and swapped pages can be charged. Adding footprints can exceed the capacity of the Mac. Bars compare the visible rows with the largest entry.                            |
| Resident                | Pages currently resident in physical memory. They can include shared mappings. The highest resident reading and the highest footprint are separate counters.                                                                                |
| Compressed and graphics | Extra task counters for the selected instance, where allowed. Compressed bytes describe that task’s accounting. Tagged graphics, media and neural charges can overlap other counters and may omit untagged use. Avoid summing these fields. |
| CPU                     | One fully used logical core is 100% for a process. The card measures the whole Mac across all logical cores. A multithreaded process can exceed 100%.                                                                                       |
| Read/s and Write/s      | Per-second disk activity from processes observable at both ends of the interval. They exclude unmeasured services and are separate from drive capacity.                                                                                     |
| Limited data            | macOS can withhold counters. A grey dash denotes an unavailable result. A group with missing members shows the measured subtotal and a partial marker. Some protected processes expose a resident value only on inspection.                 |

Memory and transfer sizes use binary units. One GiB equals 1,073,741,824 bytes. Storage can use a different unit preference. Apple describes [Mac memory pressure and swap](https://support.apple.com/en-gb/guide/activity-monitor/actmntr1004/mac) and [process activity](https://support.apple.com/en-gb/guide/activity-monitor/actmntr1001/mac).

When estimating available memory, Canopy counts speculative file reads once. Apple’s [host counters](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/kern/host.c) include those pages in the free count, and [the page manager](https://github.com/apple-oss-distributions/xnu/blob/main/osfmk/vm/vm_resident.c) includes them in the file-backed count.

## Groups and process trees

Groups use the account and the outer app bundle name or executable name. Some XPC workers can be attributed to their host app. Tools that run from a versioned executable can show the package and version. Separate installations with the same name may appear together. **Process tree** uses live parent relationships. It can show children outside the app group or omit a helper started independently by macOS. Branch totals include the root once. A parent which started later than its alleged child is excluded.

## Stopping one process

Save your work first. For a normal application, quitting from its own menu gives it an opportunity to show its save prompts. Canopy offers two explicit actions for eligible processes in your account.

- **Terminate…** sends SIGTERM after confirmation. A process can handle or ignore the request. Canopy never escalates automatically.
- **Force Kill…** sends SIGKILL after a separate confirmation. This can lose unsaved work and interrupt related jobs.

The native Mac sheet displays the signal, PID and executable. Cancel is the default. Confirmations expire after 90 seconds. The Mac window rechecks the owner, process start, executable identity, path and kernel audit token. If any check fails it refuses the action. No password, elevated privilege or group signal is used. Other users, protected system and session processes and Canopy itself are unavailable for control.

The Mac window reports whether the original instance exited, was still running or could not be confirmed. A supervisor may start a replacement with a new identity. Stopping a process leaves login items, service settings and files alone. The application being stopped may have its own shutdown behaviour. Apple also explains [the risks of force quitting](https://support.apple.com/en-gb/guide/activity-monitor/actmntr1002/mac).

## Privacy and Codex

Sampling stops when the window is hidden or the page closes. Canopy keeps a bounded recent history and baseline in memory. Only the interval preference is saved. No command lines, process environments, document contents or process memory contents are collected. The inspector may request a selected executable path and a launch service label. Process names and labels are untrusted text.

Ask Codex which groups are using the most memory, which increased over ten seconds, or which processes a given parent started. The [MCP reference](MCP.md#live-resources) describes the six tools. Codex can open one process for review. The Mac window needs a separate action and confirmation by the owner before a signal can be sent. No process-control code ships in the add-on used by the MCP.

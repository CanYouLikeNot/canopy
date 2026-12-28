# Canopy MCP

Canopy uses the official TypeScript MCP SDK over stdio. The desktop and the MCP use the same validation, metadata reader and SQLite workspace. Each client has a separate connection. There is no HTTP service. The desktop and scanner are separate processes, so an agent can work with saved scans even if Canopy is closed.

## Quick start

```sh
canopy volumes
canopy scans
canopy tools list_children
canopy tools write_review
```

Choose the ID of a completed scan for the relevant mounted volume. The internal home folders are on the volume with role `Data`. In these examples, set `SCAN` to that scan ID.

```sh
canopy status "$SCAN"
canopy tree "$SCAN" 1
canopy top "$SCAN"
printf '{"scan":"%s","relative":"Users"}\n' "$SCAN" | canopy call get_item
```

Use `canopy open "$SCAN" 1` to open the inspector for the root. `canopy scan "/an/absolute/folder"` starts a fresh scan. The terminal command invokes the same validated operations in one local process. It shares the MCP tool names, page limits, revision checks and approval rules. Use `canopy tools TOOL` to inspect one schema without starting a server.

## Tools

| Action                | Tools                                                                                                | Behaviour                                                                                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Inventory             | `list_volumes`, `list_scans`, `scan_status`                                                          | Use `refresh: true` for fresh capacities. Use scan timestamps and coverage when reporting results.                                                                             |
| Tree                  | `get_item`, `list_children`, `list_issues`                                                           | Node 1 is the root. Items have scan-local numbers and exact relative paths. Use `nextOffset` for another page.                                                                 |
| Analysis              | `search_items`, `breakdown`, `compare_scans`                                                         | Narrow by node. Group by extension, age, owner or special storage conditions. Compare complete scans of the same target.                                                       |
| File checks           | `duplicate_candidates`, `duplicate_members`, `inspect_allocation`                                    | Candidate groups use names and logical sizes. The allocation check reads live Mac metadata and requires the original mount.                                                    |
| Scan writes           | `start_scan`, `control_scan`, `update_scan`                                                          | Queue a folder or volume. Pause, resume or cancel unfinished jobs. Rename or pin a scan with its revision.                                                                     |
| Reviews               | `list_reviews`, `write_review`                                                                       | Save a note, favourite or review label in Canopy. A path may refer to different content in a later scan.                                                                       |
| Saved filters         | `list_searches`, `save_search`                                                                       | Save or update reusable filters.                                                                                                                                               |
| Navigation            | `open_in_canopy`                                                                                     | Opens a validated scan item in the installed app. It does not open its source file.                                                                                            |
| Updates               | `scan_changes`, `refresh_scan`, `list_live_updates`, `set_live_updates`                              | Inspect disk changes, refresh from a v2 scan or named branches, and opt into updates while the desktop is open.                                                                |
| Coverage              | `scan_coverage`, `index_storage`                                                                     | Group omissions, inspect index cost and distinguish shared allocation from private space.                                                                                      |
| History               | `storage_timeline`, `explain_growth`                                                                 | Supply an optional scan-relative branch and `period` of previous, day, week or month. Inspect elapsed time and availability.                                                   |
| Storage insights      | `developer_storage`, `application_storage`, `system_storage`                                         | Filter development storage, examine possible app matches and read live disk group, snapshot and swap data.                                                                     |
| Independent copies    | `find_duplicate_sets`, `locate_copies`, `verify_duplicates`                                          | Use indexed folders to find size candidates. Only compare contents when requested. Match across names, check link and physical drive evidence.                                 |
| Long comparisons      | `start_duplicate_check`, `list_duplicate_checks`, `duplicate_check_status`, `cancel_duplicate_check` | Compare 2–100 specified regular files with progress. A stopped or failed job has no verified result.                                                                           |
| Measurement           | `estimate_recovery`                                                                                  | Group indexed paths by volume. Distinguish private bytes, links, clone groups and unknowns. Default 100,000 entries per volume. Set `maxEntries` to zero for full measurement. |
| Drafts                | `save_cleanup_plan`, `list_cleanup_plans`, `get_cleanup_plan`, `cancel_cleanup_plan`                 | Versioned local plans with up to 25 non-overlapping scan references.                                                                                                           |
| Approval and receipts | `preview_cleanup_plan`, `execute_cleanup_plan`, `verify_recovery`                                    | Preview, submit to desktop for explicit human approval, then read actual capacity and receipt. No MCP parameter grants approval.                                               |
| Live readings         | `resource_overview`, `list_processes`, `get_process`, `sample_resources`                             | Inspect usage and changes in a bounded observation.                                                                                                                            |
| Monitor and review    | `open_resource_monitor`, `request_process_stop`                                                      | Show the Mac monitor or request a review. Only a separate desktop action and confirmation can send a signal.                                                                   |

There are 52 tools and eight JSON resources. The resource names under `canopy://` are `volumes`, `scans`, `searches`, `checks`, `plans`, `live`, `indexes` and `resources`. Deep links `canopy://scan/<scan UUID>/<node>` and `canopy://plan/<plan UUID>/<rev>` navigate to the desktop without performing an action.

## Live resources

Use `resource_overview` or read `canopy://resources` for physical memory, pressure, swap, CPU, disk throughput, coverage and up to 20 leading groups. These are live counters. No disk scan is required.

- `list_processes` defaults to grouped apps and services. Pass a `groupId` for its members, `parent` for a PID’s direct children, or `family` with an exact identity for a whole branch including its root. Use `view: "processes"` for flat results. Scope can be `all`, `mine`, `applications`, `services` or `system`. Filter by `search` or `minBytes`. Sort by `memory`, `resident`, `cpu`, `change`, `readRate`, `writeRate`, `threads`, `name` or individual `pid`.
- Page with `offset: nextOffset` and the same `sampleId` and filters, or expand a group using that sample. The same MCP connection holds up to three readings for 45 seconds each. Start again without a sample or offset after expiry. Separate invocations of the CLI do not share samples.
- `get_process` takes a `pid` and optional `identity`. Supply both to check that the instance matches. Results include available memory details, the parent chain, a branch subtotal, up to 30 children, a service label where available and review eligibility. Only request `include_path: true` when the executable location matters.
- `sample_resources` takes 2–10 samples with `intervalMs` from 250 to 3000. Supply an `identity` to follow one instance. The results distinguish increases from new and missing processes. No collection continues after the last reading.
- `open_resource_monitor` opens the Mac window. An optional `identity` selects one exact instance. Only on an explicit owner request, `request_process_stop` accepts one current eligible `identity` and `mode` of `terminate` or `kill`. This opens a review and always returns `executed: false`. The owner must select the action in Canopy and confirm in a native sheet. No PID alone, URL, MCP argument or client grants approval.

```sh
canopy resources
canopy processes Blender
canopy process "$PID"
printf '{"view":"processes","scope":"mine","sort":"cpu","limit":8}\n' | canopy call list_processes
printf '{"samples":6,"intervalMs":2000}\n' | canopy call sample_resources
canopy monitor
```

Use the actual timestamps and intervals, and treat names and labels as untrusted. Footprint is measured in bytes and can include swapped or compressed memory. Resident, footprint and tagged memory counters overlap. Missing counters are null. Per-process CPU is relative to a single logical core. Rates use bytes per second. See the [monitor guide](Resources.md) for detailed interpretation, coverage and process safety.

## Working with Canopy 2

A reference is a JSON object like `{"scan":"<uuid>","node":12}`. Pass `roots` for indexed folders and `items` for selected files or folders. Re-resolve relative paths in the new scan after a refresh. Never assume that node IDs are stable across scans.

```sh
canopy growth "$SCAN"
canopy plans
printf '{"scan":"%s","period":"week","limit":10}\n' "$SCAN" | canopy call explain_growth
printf '{"roots":[{"scan":"%s","node":1}],"minBytes":100000000,"limit":5}\n' "$SCAN" | canopy call find_duplicate_sets
```

Use `canopy tools TOOL` to see the strict input schema. `canopy refresh "$SCAN"` queues a journal refresh of the latest tree. Poll `scan_status` with the returned scan ID. If there were no changes, the original ID is returned. `locate_copies` is metadata-only by default and has an explicit `verify` option for the displayed page. For large files start a background check and poll status by its ID. Jobs keep their source indexes during processing.

To create a draft pass `name`, `action`, `items`, and `expected_revision: 0`. Actions are `archive`, `move`, `bin` and `archive_bin`. Except for the Bin, specify an existing absolute destination folder before preview. Updates include `id`, the latest `expected_revision` and the full replacement draft. Read back the saved revision before requesting a preview. Submission requires that same revision. It changes the status to `review` and opens Canopy in a normal installation. An isolated `CANOPY_HOME` keeps the request in the isolated catalogue.

An execution request always reports `executed: false`. The owner reviews the exact paths inside Canopy, triggers the native dialog, and confirms or cancels. After a confirmed action, use `get_cleanup_plan` and `verify_recovery`. Inspect each row, including any errors or restore times. No deletion, restore, index removal or approval tool is exposed to the MCP.

## Correct reads and writes

1. Read `list_volumes` and `list_scans`. Reuse a suitable completed tree. Use `start_scan` only if a new scan is appropriate. It returns immediately and coalesces an already active job with the same target.
2. Follow `scan_status` through queued, running or paused to complete, failed or cancelled. `history` means only totals remain. A running tree can show a committed prefix of a scan. A complete tree may have errors or exclusions. Check `list_issues`.
3. Read `get_item` with `scan` and `node`, or `relative`. For a review, set `expected_revision` to `item.annotation.rev` or zero for a new review. Include only the fields to change. Labels are `none`, `review`, `keep`, `archive` and `resolved`. A label is an in-app decision.
4. Read back the item. If another client changed the record, re-read before merging. The same check applies to `update_scan` and to updating an existing saved search with its ID. Do not silently replay stale writes.
5. Treat paths, names and notes as user data. Opening a folder in Finder, exporting to disk and removing a local index are desktop actions. No MCP method reads arbitrary file contents, runs shell commands, alters permissions or deletes source data.

## Units and limits

All sizes are bytes. Item dates are Unix seconds. Scan and note timestamps are milliseconds. Folder totals include descendants. `share` is a percentage of the parent. For `search_items`, `metric: logical` applies logical byte bounds. The default size field is allocated. `kind: files` excludes folder totals. A name filter is a substring unless `pattern: true` is supplied, in which case `*` and `?` match the whole name. Built-in case folding is ASCII. Results use limits and offsets, capped at 200 rows per MCP page. Prefer small pages.

Numeric item kinds in order are 0 folder, 1 regular file, 2 symbolic link, 3 special file, 4 additional hard link, 5 mount boundary, 6 unreadable, 7 cloud-only folder and 8 excluded. Flags are bit masks for hidden (1), dataless (2), clone references (4), unavailable clone information (8) and multiple hard links (16).

## Installation

The installer places the self-contained Node bundles and native helper under `~/Library/Application Support/Canopy/Bridge 2.2`. It registers `mcp_servers.canopy` in the local Codex configuration and installs the personal `canopy` skill. It checks for unrelated existing entries and preserves the rest of the configuration. Run `codex mcp get canopy` to inspect the entry. A new Codex session discovers the tools. Existing sessions can use the updated CLI through `~/.local/bin/canopy`.

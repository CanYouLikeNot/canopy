# Building and verifying Canopy 2.2

Canopy uses the same local application pattern as Folio. It has its own source tree, bundle ID, user data, database, app icon, CLI and MCP. It never needs a Folio database or an online account.

## Signed desktop updates

See [release verification, signing and rollback](../Updates/README.md). Run `bash Updates/test.sh` after packaging the app.

## Rebuild on an Apple silicon Mac

Use macOS with Xcode Command Line Tools, a recent Node release with `node:sqlite`, npm and Python 3.11 or later. Development and verification on this Mac used Node 26.10 and Python 3.14. Dependencies are pinned in `package-lock.json`. The release window uses AppKit and the system WebKit framework. The desktop app includes a verified Node runtime. The optional CLI and MCP bridge use the development machine’s Node installation. Building the read-only mount adapter requires the headers included with the Homebrew Node installation. The app is built for Apple silicon and macOS 14 or later for the bundled runtime.

```sh
npm ci
npm run check
npm run test:transfers
npm run package
python3 scripts/install-local.py --configure-codex
```

`npm run install:mac` runs the final two steps together. Quit Canopy 2.2 before updating an installed build. The installer verifies signatures and the bundle identity and refuses conflicting registrations. It installs `~/Applications/Canopy 2.2.app` alongside earlier builds. The bridge is under `~/Library/Application Support/Canopy/Bridge 2.2`. Previous Canopy integration files are copied to `Before Canopy 2.2`. Earlier bridge versions stay in place so existing processes can finish using their original native modules. The installer verifies that a new registration or upgrade changes only the Canopy entry. This is a local ad hoc signature. This community build has no Apple notarisation.

`npm start` opens the development Electron harness. Use `npm run package` to build the signed native window in `out-v22/`. It uses the same workspace by default. Use `CANOPY_HOME` to point the development harness, CLI and bridge at disposable test data. The production window always uses its private workspace. The bundled inspector, picker and export UI tests use private temporary directories.

## Main components

| Code                                                              | Purpose                                                                                                                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `native/main.cpp`, `native/scan.hpp`, `native/db.hpp`             | C++20 worker with a private catalogue lock, serial queue, no-follow traversal, metadata batches, low priority, progress, error reporting and retention. |
| `native/allocation.hpp`                                           | Explicit live allocation check for one indexed file. It traverses by directory descriptor and checks volume identity.                                   |
| `core/volumes.ts`                                                 | Discovers mounted filesystems and reconciles Disk Utility data, APFS containers, physical devices, roles and disk images.                               |
| `core/catalog.ts`, `core/snapshot.ts`                             | SQLite scan catalogue, individual indexes, settings for saved searches and revision-checked reviews.                                                    |
| `core/api.ts`, `core/mcp.ts`, `core/cli.ts`                       | Shared input validation, 52 tools, eight resources, stdio transport and terminal client.                                                                |
| `desktop/`                                                        | Validated desktop service, private local pipe transport, query and export workers and the Electron development harness.                                 |
| `mac/`                                                            | AppKit window, system WebKit, native menus, approval sheets and catalogue and volume observers.                                                         |
| `native/mounts.hpp`, `native/system.mm`                           | Thread-safe read-only mount table and conversion of property lists from Disk Utility.                                                                   |
| `ui/`                                                             | React interface, virtualised rows, optional split folder tree, charts, search, comparisons and inspector.                                               |
| `native/journal.hpp`, `native/refresh.hpp`, `native/timeline.hpp` | Replay per-volume events, refresh a copy-on-write tree and save bounded folder history.                                                                 |
| `native/monitor.mm`, `core/resources.ts`, `core/monitor.ts`       | Shared Mac readings, identity matching, calculation of rates, group and branch rollups, bounded live MCP observations.                                  |
| `mac/Resources.swift`, `native/stop.cpp`                          | Utility queue sampling, local icon cache, native confirmation and single-use, instance-bound process control for the Mac window.                        |
| `ui/ResourceMonitor.tsx`, `ui/resourceFeed.ts`, `ui/motion.css`   | Virtual process list, charts, visibility-aware cadence and motion preferences shared with storage.                                                      |
| `native/measure.hpp`, `native/transfer.mm`                        | Check private allocation and file contents. The desktop-only transfer helper handles exclusive moves, verified archives, Bin and restore.               |
| `core/history.ts`, `core/insights.ts`                             | Change attribution, timeline, project age, app footprint, macOS storage and coverage.                                                                   |
| `core/checks.ts`, `core/check-worker.ts`, `core/recovery.ts`      | Cancellable content checks, per-volume selection estimates and duplicate groups.                                                                        |
| `core/plans.ts`, `desktop/operations.ts`                          | Versioned drafts, preview checks, native confirmation, receipts and restore.                                                                            |
| `scripts/`                                                        | Reproducible builds, icon rendering, local installation, initial scans by explicit mount, and acceptance checks.                                        |

Each scan has a dedicated SQLite file under `~/Library/Application Support/Canopy/Workspace`. The catalogue stores job progress, notes and saved filters. A pre-order traversal gives a folder an ID range covering all descendants. Partial indexes accelerate largest-file queries. The scanner publishes consistent prefixes, updates unfinished ancestor totals and records inaccessible entries. `getattrlistbulk` provides the fast path. Filesystems without those attributes use a metadata fallback.

The scan worker does not cross devices, follow directory symlinks, enter cloud-only directories or read file contents. A file with additional hard links gets allocation at the first encountered path. APFS clone bytes remain visible as a subset of allocation. A scan is a walk over time, so files can change while it runs. The worker checks the source identity before and after walking. All scans share one queue and can continue with the window closed. The two most recent unpinned completed version 2 indexes per target are retained alongside legacy and pinned trees. An active plan, verification job or incremental refresh protects its source indexes. A scan of a different root or exclusion set has a separate history.

The per-volume journal is checked for identity and discontinuities. Canopy falls back to requesting a full scan if safe replay is unavailable. A single-branch refresh updates only that selection and keeps the prior journal position. Appended subtrees have a separate range table. A hard-link ledger reconciles aliases crossing a changed branch. Live monitoring is opt-in while the desktop runs. There is no scheduled agent.

A complete version 2 scan stores major folder totals independently of its full index. When upgrading a previous catalogue, `node --import tsx scripts/upgrade-history.mjs` can add the missing folder summaries without editing any original indexes. Running it again skips completed upgrades. Confirmed index compression checks the compressed file byte for byte and runs SQLite checks. It preserves the original if a new copy could cost more than the private allocation.

Only the desktop approval broker can request a transfer through the app. It requires a fresh preview, a single-use five-minute token and a separate native dialogue that defaults to Cancel. Before executing it compares the latest plan revision, file metadata, open handles, original mount and destination identity. Plans stop on the first failure. Review receipt rows before taking any further action. An archive verifies the source and destination contents, relative names, file counts and macOS resource forks. The Bin option also requires a separate physical drive. The MCP can open a review and read the final receipt. It cannot grant approval, empty the Bin or undo a move.

The [resource monitor](Resources.md) collects counters in the Mac window without keeping the storage service awake. Its Node add-on exposes read-only counters and a selected executable path. Signal handling is linked only into the window. A deep link preselects an instance. A foreground native sheet, a fresh identity check and a single-use kernel audit token check protect the subsequent action. No automatic escalation, service disabling or scheduled monitoring is installed.

## Verification commands

| Command                                                | Checks                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`                                        | Type checks, builds the scanner and bundles, then runs core, stdio MCP, CLI, Electron and native WebKit tests. Test trees contain sparse files, links, special names, exclusions, conflicting writes and changes between scans.                                                                                |
| `python3 tests/install.py`                             | Creates a disposable home and verifies refusal of an unrelated MCP entry, backup of an existing bridge registration, unchanged user settings and repeat installation.                                                                                                                                          |
| `npm run test:signals`                                 | After building, checks the same signal code used by the app against disposable child processes. The native window tests cancel both dialogues.                                                                                                                                                                 |
| `node tests/probe-growth.mjs --installed`              | Uses a temporary process and six MCP readings to check a 16 MiB allocation, identity checks after exit and sample expiry. Omit the flag for the development build.                                                                                                                                             |
| `npm run test:transfers`                               | Creates a disposable APFS volume, verifies folder copies and tests Bin, undo and the physical independence guard.                                                                                                                                                                                              |
| `node --import tsx tests/physical.mjs "/Volumes/TEST"` | Optional test with a named external volume. Creates its own scratch folders and checks a small random file across two physical drives through archive, Bin and restore. Use an ordinary writable test volume.                                                                                                  |
| `npm run test:mounts`                                  | Creates private APFS and exFAT disk images, attaches each new image, selects it in the drive picker, browses an expanded tree offline and reconnects. Only the throwaway mounts are ejected.                                                                                                                   |
| `node --import tsx tests/mounts.mjs HFS+J --installed` | Applies the check to a Mac OS Extended image with the installed scanner and an isolated Mac window. Substitute `MS-DOS` or `FAT32` for the FAT16 or sparse FAT32 fixture.                                                                                                                                      |
| `npm run test:installed`                               | Verifies the signed production app byte for byte, exercises identical resources with isolated test data and checks the installed bridge. A real Codex client opens the saved Data scan in the installed window. Expects the saved Data scan and Files over 1 GB filter.                                        |
| `npm run test:codex`                                   | Uses a real Codex app-server stdio session with no model turn. Discovers the personal skill, MCP tools and resources, then reads saved results. `--starter` creates the Files over 1 GB search if absent. `--open` checks an isolated process review without sending any signal, then opens the internal scan. |
| `npm run check:live -- --deep`                         | Read-only checks of all completed indexes. Runs SQLite integrity checks, recalculates totals across every node and reconciles summaries, root ranges, ancestor totals and skipped paths.                                                                                                                       |

`tests/inspect.mjs` uses a temporary copy-on-write clone of the completed indexes with watches disabled. Its test-only Mac executable refuses to open the owner’s catalogue. The production app contains no window automation interface. Keep `test-results/` private. Git excludes screenshots, build output, dependencies and scan databases. The installer does not rely on the source directory after installation.

Use `CANOPY_TEST_STOP_EXPIRY=1 npm run test:signals` to include the slower native expiry check. It waits 91 seconds with a disposable child, checks that the pending request times out, verifies the child is still alive and releases it with a fresh request. The compiled test accepts no PID.

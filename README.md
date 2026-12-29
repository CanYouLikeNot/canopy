<img align="right" src="docs/icon.png" width="96" alt="Canopy icon">

# Canopy

**Find out where your Mac’s disk space went and which apps are using its memory.** Explore folders by size, compare two scans to see what grew, and inspect live CPU and memory use. Canopy keeps its catalogue on your Mac.

**[Download Canopy for Apple silicon](https://github.com/CanYouLikeNot/canopy/releases/latest)** · [Build from source](docs/Development.md) · [Resource monitor](docs/Resources.md) · [Report an issue](https://github.com/CanYouLikeNot/canopy/issues)

![Canopy treemap of a fictional project](docs/treemap.png)

## Get started

1. Download **Canopy-2.2.1-mac-arm64.zip** from the release assets, unzip it and move **Canopy 2.2.app** to your Applications folder. Use an Apple silicon Mac with macOS 14 or later. The desktop ZIP includes Node. No account or separate runtime installation is required.
2. Open **All drives** and start with a folder you know. Compare the folder totals with the largest files, then repeat the scan later to see changes.
3. Open **Resource monitor** with ⌘8 to see what is using memory or CPU right now.

The community build is ad hoc signed and has no Apple notarisation. macOS may block it. You can [build it yourself](docs/Development.md). The separate command-line and Codex tools are optional and use the source installer.

### Updating Canopy

**Coming from 2.2.0?** Install this ZIP once. Keep the name **Canopy 2.2.app**. From 2.2.1, choose **Canopy → Check for Updates…** or tick **Check for Updates Automatically** for a daily check when the app is active and idle. Checks are opt-in. You decide when to download and restart.

Finish or cancel any queued or paused scans, comparisons and file operations first. Updates replace the desktop app only. Your catalogue stays on your Mac. The optional CLI and Codex installation have their own [source installer](docs/Development.md).

[Update privacy, verification and recovery](Updates/README.md) · [Report a security concern privately](SECURITY.md)

![Comparing two scans in an isolated demonstration folder](docs/changes.png)

## Before you share a scan

File paths, process details and exported reports can reveal private information. Check reports before sharing them. Review any file operation carefully and keep a backup. The download contains the app and licence notices only.

## Finding what is using RAM

1. Open **Resource monitor** (⌘8). The top cards show physical RAM, memory pressure, CPU, swap and disk activity. The **Memory** column sorts by macOS process footprint. The **Resident** column shows pages in RAM. These figures overlap and can include shared or swapped memory.
2. Expand an app or service to see individual processes. Select **Processes** for a flat list. Search by name or exact PID with ⌘F. Click a column to sort. Choose **Growing** to see increases since you opened the monitor. Use **Reset baseline** before starting a job.
3. Click one process to see how it has changed, its CPU and disk use, compressed memory, resident peak, tagged graphics charges and service label where available. **Process tree** shows the parent chain and branch. The total for a branch already includes the selected process.
4. **Auto** refreshes every two seconds, slowing to five under load. Choose a fixed interval of 1, 2, 5 or 10 seconds if you prefer. **Pause** holds a reading and the refresh button steps forward. Switching pages stops sampling. Both the storage and monitor views respect Reduce Motion.
5. For a process you own, **Terminate…** requests a normal exit with SIGTERM. **Force Kill…** requests an immediate exit with SIGKILL. Both can lose unsaved work. Check the PID and executable in the native confirmation. Cancel is the default. Only one verified process is targeted. A service may restart. No startup configuration is changed.

Return to storage with **All drives** (⌘1). Read the [resource monitor guide](docs/Resources.md) for coverage, interpretation and the Codex tools.

## Finding the largest folders

1. Open **All drives** (⌘1). The cards show current physical usage and free space. The table below shows the latest scan of each volume. Its Date column shows the scan time on a drive row and the last change date on an item.
2. Use **›** beside a drive or folder to reveal each level. The largest allocations come first. Click **Show more** for the rest of that level. Double-click a folder or press Return to focus it. Use the breadcrumbs or ⌘↑ to go up.
3. Open a volume from the sidebar. The split view button beside **Folder tree** keeps a second folder navigator open as you switch tabs. Drag column edges to resize them. Use **View options** for compact rows, folders only, hidden items, shading or extra columns.
4. **Treemap** (⌘3) shows proportional blocks, bars and a pie chart. **Largest files** (⌘4) looks through the entire focused branch. **Breakdown** groups by extension, modification age, owner or special storage properties. Click a group to see the matching files.
5. Select any item and press Space or ⌘I for its details. For a file, **Check live disk usage** asks macOS about its current allocation, private bytes and links. Right-click for **Show in Finder**, paths, a Canopy link and review actions.

Use **Search** (⌘F) to find names, wildcard patterns, dates or size ranges. Filter all indexed main volumes or choose a scan and branch. A saved search stores reusable filters in **Review list**. Notes, labels and stars are stored against the path within a scan target. Press **Save review** after editing.

## Keeping results current

- **Scan drives** (⇧⌘O) lets you choose one or more mounted volumes. Internal Data and connected external storage are selected initially. Use **Show other volumes** to include system, network or image mounts individually. Queued scans run one at a time.
- The circular **refresh** icon (⇧⌘R) updates the list of drives and their capacity. **Rescan** (⌘R inside a drive) builds a fresh tree. Drive detection continues while the app is open. Connecting a new drive alone starts no scan.
- **Scan folder** (⌘O) creates a separate tree with optional exclusions. Use one exact relative folder path per line. After a full Canopy 2 scan, **Updates → Apply disk changes** reads the volume’s recorded changes. **Live while open** is opt-in for each target. Right-click a file or folder to refresh just that part of the tree. Use a full rescan after a journal gap or when upgrading a v1 scan.
- **Scan history** (⌘5) shows progress, pause, resume and cancel controls. A scan continues after the app closes. Cancelling discards that unfinished index. The previous completed tree is still available.
- **Changes** compares two completed scans of the same drive or folder, including added and removed paths. Open a changed folder to drill further. Check **Skipped** in both scans before attributing growth. **Export report** (⌘E) saves one level, all folders, or all descendants to a new CSV, JSON or printable HTML file.
- Unplugged drives stay browsable through their completed scans. Live checks and Finder need the original mount. **Scan history** keeps the newest two unpinned indexes per target, plus pins. Earlier totals, major folder samples and existing version 1 indexes stay available. **Compress index…** compares the compressed copy byte for byte and checks the database before it can replace a local index. **Actions → Remove index…** asks before removing a local unpinned tree and leaves source files, notes and totals alone.

## Reading the sizes

| Measure             | Meaning                                                                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drive card          | macOS capacity and free space. A shared APFS container contributes its capacity once. Click the information button for a per-volume reconciliation.                                 |
| Allocated / On disk | Blocks attributed to the files under a path. Additional hard links within the same scan count once. Clones may share physical blocks.                                               |
| Size / Logical      | Bytes visible through file names. A sparse disk image can have a much larger logical size than its allocation.                                                                      |
| % of parent         | Share of the enclosing folder in the selected measure. Overview volume rows show the capacity share charged to that volume.                                                         |
| Clone bytes         | Full allocation of files reporting multiple APFS clone references. This is a warning about possible overlap.                                                                        |
| Private bytes       | A live estimate of the space exclusive to the selection. Overlapping paths and hard links are counted once. Retained links, snapshots and concurrent writes can affect the outcome. |

The internal **Macintosh HD** entry scans the writable Data volume. The sealed system, VM, Preboot and other mounts have separate trees under **System volumes**. The scanner stays on one filesystem. Disk images and backup snapshots can represent data already counted elsewhere. Never add a parent to its descendants or infer deletion savings from a tree total. See [Apple’s APFS space sharing guide](https://support.apple.com/guide/disk-utility/add-delete-or-erase-apfs-volumes-dskua9e6a110/mac).

An amber triangle opens the exact skipped entries. Reasons include access restrictions, other mounts, cloud-only folders and exclusions. A finished scan can have gaps. Settings provides a link to macOS privacy settings if you choose to grant wider access. Changing access requires a fresh scan to affect the tree.

## Storage insights

Open **Storage insights** (⌘6) from a drive or focused folder. Switch the scan with the menu at the top.

- **Timeline** ranks growth and shrinkage since a previous scan, a day, a week or 30 days. It shows the period actually available. Pin both indexes for detailed path comparisons. Limited history cannot establish a longer trend.
- **Developer** finds project markers, Roblox places and models, dependencies, Docker data, Xcode files, build output and caches. The inactivity filter uses the newest indexed modification inside a project or cache. Older projects, build tools and offline caches can still be essential.
- **Applications** groups bundles with likely data in Library. Expand an entry to check every location. A name match is an estimate of ownership.
- **System** separates live disk group usage, storage assigned to each system volume, available snapshot information and swap from the indexed folders. The figures overlap.
- **Copies** looks for matching logical sizes irrespective of name. Include other volumes to find external copies. Open a group and choose **Verify** to read and compare those exact files, or use **Find copies** in an individual file’s inspector. Open **Recent content checks** to review results, progress or cancel an active comparison.
- **Coverage** groups known omissions and links to their paths. Permission changes remain your choice.

## Recovery

1. Choose **Select** in a tree or ⌘-click up to 25 files and folders. Click **Review selection** or open **Recovery** (⌘7). The live calculation distinguishes private, shared or uncertain space and space retained by other links. A partial check is labelled.
2. Select an action, choose a destination if needed and **Save draft**. No file action takes place. **Archive a verified copy** keeps the originals. **Move** requires the same volume. **Archive, verify, then move originals to Bin** requires a demonstrably different physical disk. A mounted image alone cannot establish independence.
3. **Preview plan** checks coverage, activity, current metadata, destination safety and protections. Inspect every path and warning. **Review & confirm…** opens a separate native confirmation with Cancel selected. Each preview is single-use and expires after five minutes. Any edit needs a new preview.
4. After approval, Canopy rechecks each source, refuses overwrites and stops at the first failure. An archive is read back and verified before any Bin step. The receipt lists each attempted item and compares physical free space by disk group. Partial copies are left for inspection. Review the receipt before retrying.
5. **Restore originals…** is available for verified moves or Bin entries when the original parent is intact, the source path is free and the moved item is unchanged and accessible. Archive copies stay in place. If an item has been changed or the Bin has been emptied externally, automatic recovery may be unavailable.

Canopy never empties the Bin. Items there usually continue to occupy storage. The live estimate is not a promise of immediate savings. Protect important paths with **Keep** or a favourite. System folders, project sources, backups, active files, cloud placeholders and linked or inaccessible trees have additional protections.

## Privacy and scope

Canopy reads names and filesystem metadata. It skips symbolic link destinations, leaves cloud-only folders online and excludes its own index directory. **Duplicates** groups exact names and logical sizes. This original view uses metadata only. An explicit verification reads the local file data and macOS resource forks. Results record groups and paths without saving contents or file hashes. Archive verification checks contents and relative names, not the meaning of a document or the completeness of a backup.

The local files contain names, paths and review text. Keep the workspace, exported reports and test screenshots private. Codex receives metadata returned by its calls. There is no Canopy server listening on the network, account requirement or subscription.

Canopy is an independent Mac implementation of the disk analysis workflow in [TreeSize’s desktop views](https://www.jam-software.com/treesize/screens.shtml) and [folder columns](https://manuals.jam-software.com/treesize/EN/details.html). It also includes a local Mac resource monitor. Windows-specific administration, remote management and automated deletion are outside this build.

## Using Codex

Ask “Which apps are using the most RAM?”, “What grew over the next ten seconds?” or “Show the parent and children of this process”. Codex can open an exact process in Canopy. Only a person in the Mac window can approve a process stop.

Try “Use Canopy to show the largest five folders under Users on my internal SSD”, “Compare the two latest scans of this drive” or “Mark that folder for review in Canopy”. The **canopy** MCP can read results, queue scans, save reviews and filters, pin indexes and open a result on the Mac. Canopy 2 adds growth explanations, permission coverage, live estimates, cross-disk content checks and editable recovery drafts. The MCP can submit a draft to the desktop. Only the owner can approve a file action there. A Codex session started before installation can use the same tools through `~/.local/bin/canopy`.

See [the MCP reference](docs/MCP.md) and [build and verification notes](docs/Development.md).

## Licence

[GNU GPL version 3](LICENSE). See [third-party notices](NOTICE.txt).

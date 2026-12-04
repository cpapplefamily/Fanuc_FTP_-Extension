# Change Log

All notable changes to the "robot-ftp" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

## [0.11.2-dev] - 2026-12-04

- Integration tests (`test/integration/`, run by `npm test`) in a fixture workspace: the context-menu Send Descriptions asks for the robot, LS comment diagnostics, Set Description and Update Descriptions finish when their notification is ignored, the comment check before Send This LS File, and `:` / `;` auto-close. `npm run test:unit` runs only the unit tests.
- Fixed: the LS Verifier reported "MN line must contain a colon" on the `------ ;` line that closes a `POINT_LOGIC` block after a motion instruction. The instructions inside the block are still checked.

## [0.11.1-dev] - 2026-11-18

- Update descriptions while writing an LS program:
  - Inline comments such as `DO[5:Clamp Closed]` that differ from the descriptions files are marked, with a quick fix to save them. Comments the robot cut short in downloaded files (12 or more characters that start the description) are not marked. This is the LS Verifier's new `descriptions` rule (rules version 5, added to existing rules files automatically): a **warning** by default, checked live while editing. Turn it off with `enabled: false` in `ls-verifier-rules.json`.
  - **Send This LS File** / **Send Folder** list LS comments that differ from the descriptions before connecting: **Save and Send to Robot** (saves them, uploads, then sends the changed descriptions without asking again), **Send Without Saving**, or Cancel.
  - `Ctrl+.` on any key (`DO[5]`, `R[10]`) → **Set description of …**; the description hover has an **Edit description** link.
  - **Update Descriptions from LS Comments** (editor right-click, and MNAutomation → Descriptions) saves all differing comments in a file after you pick them.
  - Saves change only that row in the CSV, then offer **Send to Robot**.
- After **Send This LS File** / **Send Folder**, the robot's comments are compared with the project's descriptions in the same connection. If some differ, a popup offers **Send Descriptions**, **Not This Session** or **Don't Ask Again** (for all robots; **Reset Reminders** turns it back on).
- Fixed: the Explorer's progress bar kept running after a command when its last notification (for example **Send to Robot** after saving a description, the Git commit question, or the reminder after an upload) timed out without an answer. Commands now finish when their work is done, and those questions stay in the notification center. After a download, the commit is no longer held back by the create-descriptions question; a descriptions file created later is offered for its own commit.
- Typing `:` adds the line-ending `;` only at the start of a line (`:` or `  12:`), not inside `DO[7:` or `R[10:` comments.

## [0.11.0-dev] - 2026-11-18

- New **MNAutomation → Descriptions → Send Descriptions to Robot**: sends the robot's descriptions (and `shared.csv`) to the robot as I/O and register comments. Reads the robot's comments first and sends only the rows that differ, after a confirmation that lists them; then reads them back to check. Uses the controller's built-in `ComSet` web program (no KAREL option needed; KAREL must be unlocked under Setup → Host Comm → HTTP). `UI`/`UO` are skipped.
- Robots in `.vscode/robot-ftp.json` can set `httpPort` for the robot's web server (RoboGuide, port forwarding). Default 80.

## [0.10.0] - 2026-11-17

First Marketplace release since 0.5.0. Highlights (details in the `-dev` entries below):

- **Menus:** right-click → **MNAutomation** now has **Get from Robot**, **Send to Robot**, **LS Checker**, **Descriptions** and **Snippets** submenus.
- **Named robots:** save robots with a name, IP, optional folder and FTP port in `.vscode/robot-ftp.json` (**Edit Robot List**). Recent IPs are shared by the whole project.
- **LS checker:** checks LS files for common errors (colons, semicolons, sections, brackets, labels/jumps, positions, motion fields, `--eg:` remarks) with editable rules. Files are checked before every upload; critical errors block the upload.
- **Rename LS File:** renames the program and updates `/PROG` and the program comment.
- **Descriptions:** I/O and register comments shown next to `DO[..]`, `R[..]`, `PR[..]` etc., from per-robot CSV files in `.vscode/descriptions`. Create them from the robot or from a backup.
- **Sorted backups:** **Get ALL Files** sorts files into sub-folders by type; **Make Restore Folder** copies a backup into one flat folder for a USB restore.
- **Git:** optionally commit the transferred files after each download or upload.
- **Snippets:** triggers without spaces (`frames`, `todo`, `LBL`, `JMP`, `eg`, `CALL`).

### Upgrading from 0.5.0

- `ip.txt` and `recent-ips.json` are no longer used. Pick or type the robot IP once; it is remembered for the project. Use **Edit Robot List** to save robots by name.
- `descriptions.csv` files next to LS files are no longer read. Use **MNAutomation → Descriptions** to create the new files.

## [0.10.0-dev] - 2026-11-16

- **Get ALL Files** and **Get All LS Files** sort the downloaded files into sub-folders by type: Programs (with `.tp` in `Programs/TP`), Registers, IO, KAREL, Vision, Web, System/Programs, System/Variables, System/Config, Diagnostics. Rules based on 45 real backups. New settings: `robotFtp.downloadSort` (`sorted` / `flat`), `robotFtp.downloadFolders` (folder name template), `robotFtp.systemPrograms` (FANUC program names).
- New **Get from Robot → Make Restore Folder**: copies a sorted backup into one flat folder for restoring a controller from a USB stick or memory card.
- `robotFtp.git.ignorePatterns` now also includes `*-Restore*/` by default, so new repositories do not track restore folders.
- **Create Descriptions from Backup** and the after-download descriptions prompt find the comment files in sub-folders.

## [0.9.11-dev] - 2026-11-16

- **Get from Robot** and **Send to Robot** are now at the top of the MNAutomation menu.

## [0.9.10-dev] - 2026-11-16

- Group the robot transfer commands into **MNAutomation → Get from Robot** (Get ALL Files, Get All LS Files, Get Update LS Folder, Get Update For This LS File) and **MNAutomation → Send to Robot** (Send This LS File, Send Folder) submenus.

## [0.9.9-dev] - 2026-11-16

- Move the four snippet commands into a **MNAutomation → Snippets** submenu.
- Menu items that only apply to an LS file (**Verify LS File**, **Rename LS File**) or a folder (**Send Folder**, **Create Descriptions from Backup**) are now shown greyed out instead of hidden when they do not apply.
- Git not available: clearer warning ("Git isn't installed or VS Code's Git is turned off") with a link to https://git-scm.com/install, and **OK** / **Don't Remind Me** buttons. Transfers are never affected.
- Never offer to create a git repository inside an SVN working copy (`.svn` in the folder or above). An existing git repository there is still used.
- New **MNAutomation → Reset Robot FTP Reminders** turns back on every "Don't Remind Me" / "Don't ask again" choice (Git warning, create-descriptions question).

## [0.9.8-dev] - 2026-11-16

- New **MNAutomation → LS Checker** submenu with **Verify LS File**, **Edit LS Verifier Rules**, and the new **Reset LS Verifier Rules to Defaults** (asks first and saves a backup of your current rules).
- When an update changes a built-in default of an existing rule, the next verification or upload offers the change for rules that still have the old default (rules you changed are left alone). First use: `extraColon` and `delimiters` error → critical.

## [0.9.7-dev] - 2026-11-16

- LS verifier: new severity level `critical`. A critical finding blocks sending to the robot (no "Send with Errors"); with Send Folder, one critical file blocks the whole upload. In the Problems panel critical findings are errors labeled "Critical:". `extraColon` and `delimiters` are critical by default; existing rules files keep their own severities. README: new "Severity levels" section.

## [0.9.6-dev] - 2026-11-16

- LS verifier: new `extraColon` rule reports a second `:` after the line number (`1: :!text ;`), which makes the robot reject the file. It usually comes from inserting a snippet on a numbered line. Default severity `error`. Rules files move to version 4; existing files get the new rule automatically, in template order. README: added to "Common LS errors".

## [0.9.5-dev] - 2026-11-16

- LS verifier: "JMP LBL[n] has no matching label" is now its own rule, `jumpTargets`, so its severity can be changed (or the check turned off) without affecting duplicate-label checks. Rules files move to version 3; existing files are upgraded automatically and the new rule copies your `labels` setting. README: new "Common LS errors" section with the steps.
- Check LS files before upload: **Send This LS File** and **Send Folder** run the LS verifier on every LS file first. If any have errors, a dialog warns that they may fail to load on the robot and offers **Send with Errors**, **Show Problems**, or cancel. Warnings do not stop the upload.
- Fix: the LS verifier reported "Unclosed bracket or parenthesis" when `!` was used as NOT, e.g. `WAIT (!DO[110])` or `IF (!DI[1]) THEN`. Only a statement that starts with `!` is a remark.
- Fix: the "MN line must end with a semicolon" rule flagged instructions that continue on the next line, such as circular moves (`20:  C P[5]` followed by `    :  P[6] ... ;`), also when commented out with `//`. A line followed by a `:` continuation line no longer needs its own `;`; the last line still does.

## [0.9.4-dev] - 2026-11-16

- The "not in a git repository" question is now a pick list with short names and the full path on a second line, instead of notification buttons that cut the paths off.

## [0.9.3-dev] - 2026-11-16

- When the extension has just created the repository, ask whether the first commit includes all files already in the folder (earlier downloads, `.vscode`) or only this transfer. Before, only the transfer was committed and everything else stayed untracked.

## [0.9.2-dev] - 2026-11-16

- When the extension creates a git repository, it also writes `.gitignore` from the new setting `robotFtp.git.ignorePatterns` (default `*.Sem`, `*.Wrk`) and includes it in the first commit. An existing `.gitignore` only gets the missing patterns.

## [0.9.1-dev] - 2026-11-16

- Folder pickers (Get ALL / Get All LS / Get Update LS Folder / Get Update For This LS File / Create Descriptions from Backup) now open at the right-clicked folder, then the open file's folder, then the workspace root, instead of the last folder any dialog used. Load External Fanuc Snippets opens at the current external file's folder.

## [0.9.0-dev] - 2026-11-16

- Git integration: after a successful download, update, or upload, enter a commit message to commit only the transferred files (VS Code's built-in Git). Offers `git init` when the folder is not a repository; never commits after an error. Settings: `robotFtp.git.onDownload`, `onUpload`, `commitMode`, `messageTemplate`, `push`, `offerInit`.
- New setting `robotFtp.downloadLayout`: `dated` (default) or `fixed` (download into `ALL` / `LS` and overwrite, so git shows what changed).

## [0.8.8-dev] - 2026-11-16

- Fix snippet triggers that contained spaces, which VS Code cannot match: **Set Frames** now triggers on `frames` or `setframes`, **To DO** on `todo`, **CALL** on `CALL` (no trailing space), **Label** on `LBL`, both **Jump Label** snippets on `JMP` or `jmplbl`, and **Multi Line Text** on `eg`. The old triggers still work when picked from the list.
- Fix the **Wait Sec** snippet description.
- README: how to use snippets, a **Ctrl+Space** tip to open the snippet list, and that grey italic suggestions come from AI tools such as Copilot, not snippets.

## [0.8.7-dev] - 2026-11-16

- After **Get ALL Files** or **Get All LS Files**, if the robot (found by folder, then by IP) has no descriptions file, ask to create it from the robot's I/O and register comments: **Create**, **Not now**, or **Don't ask again** for that robot.

## [0.8.6-dev] - 2026-11-16

- Add **Get Descriptions from Robot**: connects to the robot, downloads only the five comment files, and saves the comments to a descriptions file.
- Add **Create Descriptions from Backup**: reads the I/O and register comments from a robot backup folder (`ioconfig.dg`, `iostate.dg`, `numreg.va`, `posreg.va`, `strreg.va`) and saves them to a robot's descriptions file or `shared.csv`. If the file already has descriptions, choose **Merge** (keep your other rows) or **Replace**.
- Move the description commands into a **MNAutomation → Descriptions** submenu.

## [0.8.5-dev] - 2026-11-16

- Fix: descriptions were missing after a NOT operator, e.g. `IF (!DO[17]) THEN`. Only lines whose statement starts with `!` are treated as remarks.

## [0.8.4-dev] - 2026-11-16

- Move I/O and register descriptions to `.vscode/descriptions`: one CSV per named robot (`<name>.csv`), plus an optional `shared.csv` for all robots. The robot is found from the open LS file's folder, like the IP picker. A robot can point to another file with `"descriptions"` in `robot-ftp.json`.
- Shared descriptions are shown in their own color. Both colors can be changed (`robotFtp.robotDescriptionForeground`, `robotFtp.sharedDescriptionForeground`), and hovering shows the source file.
- Add descriptions for `RI`, `RO`, `AI`, `AO`, `GI`, `GO`, `UI`, `UO`, `PR`, and `SR` (in addition to `DI`, `DO`, `R`, `F`).
- Descriptions update when you switch files or save a CSV, instead of loading once at startup.
- Add **Edit Descriptions** to the MNAutomation menu. Remove **Select CSV File For Hints**. Old `descriptions.csv` files are ignored and no blank CSV files are created next to LS files.
- Fix: **List ls Programs** (Ctrl+Shift+L) was not registered when no file was open at startup.

## [0.8.3-dev] - 2026-11-16

- Add named robots to `.vscode/robot-ftp.json`. Each robot has a name and IP, and optionally a folder and an FTP port. Named robots stay in the list permanently, unlike the last-five recent IPs.
- The robot whose folder contains the current file or folder is listed first in the picker.
- A robot's own `port` is used when set; when it is missing or `null`, the `robotFtp.port` setting is used.
- After entering a custom IP, you can save it as a named robot with a folder and port.
- Add **Edit Robot List** to the MNAutomation menu.

## [0.8.2-dev] - 2026-11-16

- Recent robot IPs are now shared across the whole project in `.vscode/robot-ftp.json`, so every command (including sending an LS file from a new or dated download folder) shows them. Outside a workspace folder they are kept in VS Code storage. Per-folder `recent-ips.json` files are no longer read or created.

## [0.8.1-dev] - 2026-11-16

- Remove `ip.txt` support. The robot IP is always chosen from the picker, which lists recent IPs from `recent-ips.json`. Existing `ip.txt` files are ignored.

## [0.8.0-dev] - 2026-11-16

- Add "Robot FTP Settings" to the MNAutomation context menu to open this extension's settings.

## [0.7.1-dev] - 2026-11-08

- Accept robot-wrapped multi-line `--eg:` remarks (bare `:` continuation lines, `;` only on the last line) and skip code checks inside remark text.

- Require /APPL between /ATTR and /MN while accepting repeated /APPL headers produced by robot round trips.

- Add configurable LS checks for section structure, program names, delimiters, labels/jumps, position references, motion fields, and local program calls. Preserve existing rules when upgrading; omit line-number checks.

## [0.7.0-dev] - 2026-11-05

- Add LS verification with editable JSON rules and Problems-panel diagnostics for missing colons and final semicolons in the /MN section.

## [0.6.0-dev] - 2026-11-05

- Prompt for and validate a 16-character FANUC program comment after rename validation, updating the LS COMMENT attribute.

- Add Rename LS File to the Explorer context menu, validating FANUC program names up to 36 characters and updating the /PROG header.

## [0.6.0] - 2026-11-05

- Log the descriptions-loaded message only once per extension activation.

## Previous releases

- Initial release
- 0.3.0 Added ip.txt file check to get a default IP if the FIle exsists and if not will prompt user if we should create one. 
- 0.3.4 Adds Get Update for This LS file
- 0.4.3 Adds FTP connection settings, connection timeout handling, and byte-level transfer progress for large uploads/downloads.
- 0.4.4 Adds recent robot IP history with `recent-ips.json` and the last five valid addresses shown in the IP picker.
- 0.5.0 Adds three-level snippet loading: built-in defaults, persistent user/global snippets, and native project-only `.vscode` snippets. Additional external Fanuc snippet files can also be loaded and automatically reloaded.

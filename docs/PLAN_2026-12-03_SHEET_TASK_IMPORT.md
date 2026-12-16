# Implementation plan: Skipped/Cancelled statuses and the sheet task import (2026-12-03)

Status (2026-12-04):
- **Part A** is built on branch `feature/skipped-cancelled`. Its update was run live and it has been reviewed. Not pushed: it must be deployed before the real import run (B6), because the import can write Skipped and Cancelled.
- **Part B:** B1 and B2 are ready:
  - `scripts/sheet-export.gs` (the export script);
  - `supabase/setup/sheet_import_precheck.sql` (read-only; tested on a local copy of the live setup).

  Both CSVs were received on 2026-12-04.
- **B3:** the mapping is built by `supabase/setup/sheet_import_build.mjs` into `sheet_import_mapping.csv` (both git-ignored):
  - 175 updates, 19 recurring updates, 53 custom tasks, 24 junk rows skipped;
  - 39 lines waiting for the user's decisions.
- **People:** only Rohit gets an account, created by the admin in Admin › Users. Ratna's rows come in unassigned and are flagged in the mapping file.

- **Part A:** Skipped and Cancelled task statuses. This is a normal feature update: migration, screens, tests, push.
- **Part B:** a one-time backend import of the Operations Tracker sheet. It runs only after Part A is live.

Client names and task data never go into this public repo. The export and the import SQL are git-ignored files.

## Decisions (confirmed 2026-12-03)

| # | Decision |
|---|---|
| Q1 | Keep each client's template tasks. A sheet row **updates** the template task it matches; any row that matches nothing becomes a **custom task**. Every match is approved by you in the mapping file. |
| Q2 | Add real **Skipped** and **Cancelled** statuses (Part A). |
| Q3 | Repeating reviews: every occurrence due on or before the import day takes the sheet's status; later ones stay To do. The sheet's person goes on every occurrence, and future ones inherit it. |
| Q4 | You create Rohit's account before the import; the pre-check confirms it. Ratna gets no account: her rows come in unassigned and flagged. |
| Q5 | Older tabs' "Type of work" is stored as the task's milestone label. |
| Q6 | The summary tab's Ads Launch dates update the PMS, the same way as the stage calendar icon. |
| Q7 | Bulls Edge is left out for now. Its tab is not imported. |
| Q8 | **The sheet is the source of truth** until cutover. The import writes the sheet's values. The pre-check still lists any task changed in the PMS since 27-11, so you can see what will be overwritten before it happens. |

---

## Part A: Skipped and Cancelled statuses

### A1. Database (one new migration)
- Add `skipped` and `cancelled` to the `task_status` type.
- New helper `private.task_closed(status)` returns true for `done`, `skipped` and `cancelled`. It
  compares as text so the update can run in one transaction: Postgres refuses to use a newly added
  enum value in the same transaction, and a text comparison avoids that.
- Every place that means "finished" switches to the helper, kept exactly as it is otherwise
  (re-created with `create or replace`):

| Where | Today | After |
|---|---|---|
| Stage completion (`recompute_stage`) | Stage done when all blocking tasks are `done` | …are closed |
| Schedule shift (`shift_client_schedule`) | Moves tasks that aren't `done` | …that aren't closed |
| Board view (`board_cells`) | Counts done, overdue, pending | Closed counts as finished; a new `closed_other_count` shows skipped and cancelled separately |
| Due-today, overdue and manager-summary alerts (scheduled job) | Skip `done` and waiting | Skip closed and waiting |
| Reports (`get_reports`) | open / overdue / due this week / done | Closed tasks are not open or overdue. **Done stays only `done`**, so skipped tasks don't inflate output. New counts for skipped and cancelled. |
| Stage date edit (`set_stage_dates`) | Moves open tasks | Moves tasks that aren't closed |
| Status change (`set_task_status`) | | Skip and Cancel are allowed only to managers and admins (`can_manage_task`). A member gets "Ask your manager to skip or cancel this task". Reopening a skipped or cancelled task is also manager-only. `completed_at` is set for all three closed statuses. |
| Repeating tasks | Next occurrence created regardless of status | Unchanged. Skipping one occurrence doesn't stop the series; to stop it, a manager pauses the client, as today. |

- Unchanged: stage statuses, the `done` meaning everywhere else, and every existing task.

### A2. Screens
- `constants`: labels and colours for Skipped (grey) and Cancelled (grey, struck through), plus one
  `isClosed()` helper that the screens below use.
- **Task drawer and card status menu:** managers and admins get **Skip** and **Cancel** (with an
  optional reason, saved as a comment) and **Reopen** on a closed task. Members don't see them.
- **My Tasks:** closed tasks leave the open list, the overdue count and the stat tiles. The
  **Completed** tab shows all closed tasks, with a badge on Skipped and Cancelled.
- **My Team, member sheet, client workspace, client card stats:** "open" means not closed; progress
  counts closed as finished.
- **Board cell:** shows "Done" for a stage as today. Only the stage tooltip gains "2 skipped".
- **Reports:** adds Skipped and Cancelled columns.

### A3. Tests (`npm run test:db`)
- A stage whose blocking task is Skipped completes; one with a Cancelled task completes; finishing
  late still shifts as before.
- A skipped task is never in overdue alerts, the board overdue count or the report's open count.
- A member can't skip, cancel or reopen; a manager can; `completed_at` is set and cleared correctly.
- All 71 existing tests still pass.

### A4. Ship
- One update file, `update_after_20261127001600.sql`, that you run in the SQL Editor.
- Then lint, build, and a check of the live smoke tests. I push only when you say so.
- After that, Skipped and Cancelled are available in the app before the import.

---

## Part B: one-time import of the sheet tasks

### B1. Export (you, about 5 minutes)
1. Tell the team the sheet is frozen from this moment. Edits after the export are not imported.
2. In the sheet: **Extensions › Apps Script**. Paste the script I'll provide (read-only; about 30
   lines) and run it once. It writes **one CSV in your Drive** with every row of every client tab,
   containing:
   - the tab name;
   - all columns, including hidden F–H;
   - each cell's real **link URL**, even when the cell only shows "Website Link" or "Transcript Link";
   - dates exactly as typed.
3. Download the CSV and put it in `supabase/setup/` (git-ignored). Don't paste it into chat.

### B2. Pre-check (you run, read-only)
One SQL query I'll provide. It changes nothing and returns:
- client names and ids;
- active users (to confirm Rohit and Ratna exist);
- each client's task count;
- each client's stage 8 date;
- every task changed in the PMS since 27-11 (Q8).

You paste the result back.

### B3. Mapping file (me → you approve)
I generate `supabase/setup/sheet_import_mapping.csv` (git-ignored). It has one line per sheet row
with these columns:

| tab | row | client | sheet task | action | PMS task matched | person | due date | status | link | note / flag |

Rules I apply. Nothing is guessed, and every judgement call is flagged:

- **Client:** tab name → PMS client, through an explicit name list I show you first
  (e.g. "Achlaa" → "Achla - Mindset Coach").
- **Newer tabs (7):** S.No 1–24 maps to the template task with the same number **only if the
  titles also match**. One tab inserts "Access Request – Google" as no. 21, so its later numbers
  shift and the title decides. Any number/title mismatch is flagged.
- **Older tabs (5 imported; Bulls Edge left out):**
  - A row updates a template task only when the titles clearly name the same task. Examples:
    "Client Onboarding Sheet Creation"; "Pixel setup" is not a template task.
  - Rows that combine several template tasks (e.g. "Landing Page, VSL – Content, Ads Script.") are
    **flagged** with my suggested matches, and you choose.
  - Everything else becomes a custom task.
- **Template tasks with no sheet row** stay exactly as they are now.
- **Person:** first name → active user. An empty cell leaves it unassigned; an unknown name is
  flagged and blocks the import.
- **Date:**
  - a full date is used as is;
  - a date with no year ("17-Nov") is filled as 2026 **and flagged**;
  - a 2025 date among 2026 dates is **flagged**;
  - an empty date stays empty.
- **Status:**

  | Sheet | PMS |
  |---|---|
  | Completed | `done`, with the completed date = the deadline, or the import day if the deadline is empty |
  | In-process | `in_progress` |
  | Skipped | `skipped` |
  | Cancelled | `cancelled` |
  | empty | `todo` |

- **Remarks:** a URL goes to **Link to the work**. Other text ("PPT", "Website Link" with no URL)
  goes into the description as "Remarks (sheet): …".
- **Milestone:**
  - newer tabs use their MileStones column;
  - older tabs use "Type of work" (Q5);
  - matched template tasks keep their own milestone unless the sheet has one.
- **New custom tasks:**
  - **Stage:** none, so finished stages don't reopen.
  - **Department:** from the milestone (Foundation → Foundation, Content → Content, Tech Setup → Tech,
    Media → Media, Advertising → Advertising, Operations → Account Manager). If there's no milestone,
    no department is set. You confirm this map in the mapping file.
- **Repeating reviews (Q3):** "Ads performance Review" and "Monthly Performance Review" rows apply
  to that client's series as decided.
- **Launch date (Q6):** taken from the summary tab, one line per client:
  - "Done" → keep the current stage 8 date;
  - a date → stage 8 is set to it.

You review the file. I change only what you tell me to, and the import is built from the approved version.

### B4. Import SQL (me)
`supabase/setup/import_sheet_tasks_<date>.sql` (git-ignored). Like the first client import, it:
- runs in **one transaction** as the admin. If any line fails, nothing changes;
- **refuses a second run**: it records `sheet_tasks_<date>` in `private.applied_migrations`;
- turns on `app.bulk_create`, so nobody gets hundreds of alerts, and `app.skip_shift`, so old
  stages finishing don't push dates;
- **updates** matched tasks: title, person, due date, status, completed date, link, milestone,
  description note;
- **inserts** custom tasks with `is_custom = true` and the sheet's S.No as `task_no`;
- applies the launch dates through the same logic as the stage calendar icon;
- lets stage statuses recompute themselves from the task statuses (existing triggers);
- **never deletes** a client, stage or task;
- ends with the **report**:
  - per client: sheet rows = updated + created + skipped rows, which must match;
  - counts per status;
  - any flagged row;
  - stage progress before → after.

### B5. Rehearsal (me, before you see the SQL)
- Rebuild the current live state locally: same migrations, plus the first client import file.
- Run the import, check the report, and run it a second time to confirm it's refused.
- Check the database rules still hold:
  - each member sees only their clients;
  - stage statuses are consistent;
  - no duplicate `task_no` per client.

### B6. Dry run → real run (you)
1. Run the **dry-run** version. It does everything, prints the report, then rolls back. Send me
   the report.
2. If it matches the mapping file, run the **real** version. The same report is printed and saved.

### B7. Verify and cut over (together)
- In the app, check 3 clients against the sheet: one newer tab, one older tab, one with launch done.
- Check My Tasks for Priyansh, Saurabh and Rudra, the Board, and Reports.
- Then set the sheet to **view only**. From then on, every new task is created in the PMS.
- If anything is wrong, it's fixed in the app (managers can edit everything), or I write a small
  correcting SQL file.

---

## What I need from you to start
1. Approval of this plan, or changes to it.
2. Part A first. Once you approve, I build it and you review it in the app before the import.
3. For Part B: Rohit's and Ratna's accounts, then the CSV export.

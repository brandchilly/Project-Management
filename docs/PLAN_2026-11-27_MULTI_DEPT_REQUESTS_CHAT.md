# Plan: multi-department tasks, task requests, task updates, chat people list (2026-11-27)

Status: **built on branch `feature/multi-dept-requests` (2026-11-27), not pushed.** Migration
`20261127001600_multi_department_and_requests.sql`, delivered as
`supabase/setup/update_after_20261127001500.sql`. Test steps W8–W11 are in ROUTE_CATALOG.md.

Built differently from the first draft:
- A template task's extra departments are a column on the task, `template_tasks.extra_department_ids`,
  not a separate table. That way they save with the task and bump the template version as usual.
- The per-department copies are made by two triggers on `tasks`. That covers client creation and
  import without rewriting those functions.
- Requests have one page, **Requests** (`#/requests`), in the sidebar for everyone. Deciders also
  see a badge and a "waiting for your decision" banner on My Tasks. Members get **Request a task** and
  **My requests** on My Tasks.

Same rules as before: additive migrations only (never edit applied ones), delivered as one file
`supabase/setup/update_after_20261127001500.sql`; existing clients, tasks and chats keep working
unchanged; `npm run test:db`, lint and build pass before anything ships.

## Decisions (confirmed 2026-11-27)
- **Q1 → A.** A task with several departments becomes **one copy per department**.
- **Q2 →** Add **Request a task**, and also let a member **send updates on an ongoing task** (a note
  or a message in the task) that notifies the task's manager and the admin who assigned it.
- **Q3 →** Template changes apply to **clients added from now on**. The 12 existing clients are not
  changed. Their tasks can still be edited one by one, and a one-time update can be done later if asked.

## Review of the request

| # | Asked for | What the app does today | Gap |
|---|-----------|-------------------------|-----|
| 1 | A template task can belong to **more than one department** | `template_tasks.department_id` is one column; the sheet has one dropdown | Schema change + multi-select |
| 2 | Same for tasks the admin/manager adds | `create_custom_task(p_department_id)` takes one department | Same |
| 3 | A member can **request a new task** with a description and pointers | Members cannot create tasks (`create_custom_task` is manager/admin only) | New request + approval flow |
| 4 | On an **ongoing task**, the member adds a note or chat and the **manager and the admin who assigned it** are notified | Editing the description notifies all admins, the client manager and the member's manager (`member_edit`). A task comment notifies **only @mentioned people**. Nothing records **who assigned** a task (only `created_by`) | Notify on task comments; record the assigner |
| 5 | Chat: pick a **teammate** and message them | Exists but hidden: Chat → **New** → *Direct message*. The sidebar lists only existing chats and Teams | Frontend only: People list |

## 1. More than one department on a task (Option A: one copy per department)

Picking *Content* + *Media* on "Ad creatives" creates two linked tasks, one for Content's default person
and one for Media's. Each team completes its own part. If *Blocks the stage* is on, the stage is done
when both are done. Members of both departments see the client. Each copy is a normal
single-department task, so client access, My Tasks, the department board, reports, department chat
and repeating tasks all keep working without changes.

Build:
- New table `template_task_departments(template_task_id, department_id)` holds the **extra**
  departments. `template_tasks.department_id` stays as the first one, so existing templates need no change.
- New column `tasks.split_group uuid` links the copies, so the task shows "Also with: Media".
- Client creation (`create_client_from_template`), `import_client` and the schedule preview create one
  task per department. Each repeating copy repeats on its own series; the repeat job already works per series.
- `create_custom_task` gains `p_extra_department_ids uuid[] default '{}'`. The current live app keeps
  working until the new screens are deployed. The admin picks the person for the first department.
  Each extra department's copy goes to its default person, or stays unassigned if it has none.
- UI changes:
  - Department **multi-select** (chips) in the Template task sheet and the Add task dialog.
  - The template list shows all of a task's departments.
  - The Departments page "template tasks" count includes extras.
  - The schedule preview on New client lists each copy with its person.
- Tests cover:
  - A 2-department template task makes 2 tasks with the right people.
  - The stage is blocked until both copies are done.
  - Each copy repeats on its own series.
  - Members of each department see the client.
  - A single-department template behaves exactly as before.

## 2. Request a task (member → manager/admin)

A member clicks **Request a task** on My Tasks or on a client page, and fills in:
- title;
- client (only clients they work on), or none for a team task;
- department(s);
- description;
- **pointers**, a list that becomes the task's checklist;
- suggested deadline and priority.

What happens next:
- It goes to the member's **reporting manager** (`reports_to`), the **client's manager** if a client
  is picked, and **all admins**. They get a notification, and the request appears in a **Requests**
  list (My Team for managers, Admin for admins).
- The manager or admin opens the request, can edit any field and picks the assignee. Then they:
  - **Approve**, which creates the task through `create_custom_task` (multi-department included), so
    every existing rule applies; or
  - **Decline** with a reason.
- The member is notified either way and sees their requests with Pending / Approved / Declined in My Tasks.
- Build:
  - Table `task_requests` with RLS: the member sees their own requests; their manager, the client
    manager and admins see and decide.
  - RPCs `submit_task_request`, `decide_task_request`.
  - Notification types `task_request`, `task_request_decided`.

## 3. Updates on an ongoing task (member ↔ manager/admin)

Each task already has a comment thread with files and @mentions. It becomes the task's **Updates & chat**:
- **Who assigned it:**
  - New column `tasks.assigned_by`, filled automatically with the signed-in person whenever the
    assignee is set or changed.
  - Existing tasks are back-filled with `created_by`. For template tasks, that is the person who
    added the client (today, the admin).
- **When the member posts an update or message on their task,** a notification (`task_update`, with
  the first line of the message and a link to the task) goes to:
  - the admin/manager who **assigned** it;
  - the **client's manager**;
  - the member's **reporting manager**.

  People are not notified twice: not the author, and not anyone already @mentioned in that message.
- **Two-way:** when a manager or admin replies on the task, the **assignee** is notified, so the
  conversation flows both ways.
- **Editing the description** keeps its current notification, and now also reaches the admin who assigned it.
- UI changes:
  - The task drawer labels the thread **Updates & chat** with the hint "Your manager and the person
    who assigned this task will be notified".
  - The task drawer shows "Assigned by …".
  - The Notifications page gets icons for the new types.
- No change for client-level threads or chat.

## 4. Chat: message any teammate

- A **People** section in the chat sidebar lists every active teammate with their online dot and
  department. Clicking a person opens the existing direct chat, or creates it. `start_direct_chat`
  returns the same conversation if one exists, so no duplicates are made.
- The sidebar search also filters people. My Team member cards get a **Message** button.
- No database change: the people directory and the direct-chat function already exist and are tested.
- People appear once the admin has created their account (Admin → Users).

## Order of work
1. **Chat people list.** Frontend only, ships on its own first.
2. **Database migration** for multi-department, task requests, task updates and assigned-by, with tests.
3. **Screens:**
   - department multi-select;
   - Request a task, plus the Requests list;
   - Updates & chat in the task drawer;
   - notification icons.
4. **Shipping:**
   - one update SQL file for you to run;
   - regenerated types, lint and build;
   - test steps added to ROUTE_CATALOG.

   I push only when you say so.

## Safety
- Nothing is removed or renamed. New columns have defaults, new function parameters are optional,
  and old screens keep working against the new database until the deploy.
- Replaced functions (`create_client_from_template`, `import_client`, the schedule preview,
  `create_custom_task`, `notify_member_edit`) keep the same results for single-department tasks.
  The tests check this.
- The update file refuses to run twice, and it runs in one transaction, so a failure changes nothing.

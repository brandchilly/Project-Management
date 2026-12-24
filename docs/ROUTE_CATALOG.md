# Route Catalog and Test Guide

Every screen in the app: who can open it, what it does, and what to check. Run the app locally with `npm run dev`, open http://localhost:5173, and sign in.

**Testing more than one person at once:** use a normal window for the Admin and an **Incognito / Private window** for a Member. Each window keeps its own login, so you can watch live updates move between them.

Issues already known from the audit are listed in [AUDIT_2026-11-26.md](AUDIT_2026-11-26.md) and don't need reporting again.

## Who can open what

| Screen | Route | Admin | Manager | Member |
|---|---|:-:|:-:|:-:|
| Login | `#/login` | ✓ | ✓ | ✓ |
| My Tasks (member home) | `#/my-tasks` | ✓ | ✓ | ✓ |
| Client Board (manager home) | `#/board` | ✓ | ✓ | – |
| My Team | `#/team` | ✓ | ✓ | – |
| Clients | `#/clients` | all | all | only clients they have a task on |
| Add Client | `#/clients/new` | ✓ | ✓ | – |
| Client page | `#/clients/:id` | ✓ (+ vault) | ✓ (vault only for their own clients) | read-only, no vault |
| Task (also opens as a side drawer) | `#/tasks/:id` | ✓ | ✓ | tasks on their clients |
| Chat | `#/chat`, `#/chat/:id`, `#/chat/client/:id` | ✓ (not DMs or groups they aren't in) | ✓ | ✓ (client threads only for their own clients) |
| Alerts | `#/notifications` | ✓ | ✓ | ✓ |
| Account ("Me" on phones) | `#/account` | ✓ | ✓ | ✓ |
| Reports | `#/reports` | ✓ | ✓ | – |
| Admin: Users | `#/admin/users` | ✓ | – | – |
| Admin: Departments | `#/admin/departments` | ✓ | – | – |
| Admin: Templates | `#/admin/templates` | ✓ | – | – |
| Admin: Settings | `#/admin/settings` | ✓ | – | – |
| Admin: Import | `#/admin/import` | ✓ | – | – |

If someone opens a screen they aren't allowed to see, they're sent to My Tasks. The database refuses the data too, even if someone calls the API directly.

---

## Suggested test order (about 30 minutes)

Each step builds on the one before it.

### 1. Login: `#/login`
- [ ] Wrong password shows "Wrong email or password."
- [ ] An Admin lands on the **Board**; a Member lands on **My Tasks**.
- [ ] There is no sign-up link and no demo buttons.

### 2. Departments: `#/admin/departments`
The 8 departments are pre-loaded: Account Manager, Strategist, Copywriter, Designer, Tech, Video Team, Editor and Ads Manager.
- [ ] Add a job role inside a department (e.g. Copywriter → "Script Writer"), then rename it and delete it.
- [ ] Move a department up and down.
- [ ] Add a department and delete it.
- [ ] "Default person" stays disabled until the department has a member.

### 3. Users: `#/admin/users`
- [ ] **Add user** (a Manager): the password is generated, and on save the email and password are copied to the clipboard.
- [ ] Add two **Members**. For each, tick departments and job roles and choose the Manager as **Reporting manager**.
- [ ] Back on Departments, the new people appear as members. Set each department's **default person**.
- [ ] Edit a user and change their departments. The default person in departments they kept is not cleared.
- [ ] **Reset password**: it's copied, and the user can log in with it.
- [ ] **Deactivate**: that user is signed out and can't log in. **Reactivate** restores access.
- [ ] Filters (All, Admins, Super users, Managers, Members, Inactive) and search work.

### 4. Settings: `#/admin/settings`
- [ ] Add a holiday (e.g. a festival date) and switch between years.
- [ ] Delete a holiday.
- [ ] The client reminders switch saves. Email shows as "not set up yet", which is expected.

### 5. Templates: `#/admin/templates`
- [ ] Digital Sales Engine shows 8 stages plus Post-Launch, launches on Day 14, and has 24 tasks.
- [ ] Open a task and change its department, due day or flags, then save. The version number goes up.
- [ ] **Duplicate** creates a copy you can rename.
- [ ] Add a stage and delete it. Add a task and delete it.
- [ ] Existing clients do not change after template edits (check one in step 7).

### 6. Add Client: `#/clients/new`
- [ ] Pick a Sunday as the onboarding date. The form says Day 0 moves to Monday.
- [ ] The schedule preview shows every stage date and the **Ads launch** date (14 working days, skipping Sundays and holidays).
- [ ] "Who gets the tasks" lists each department's default person. Departments without one show "Unassigned" in amber.
- [ ] Save. You land on Clients with a toast that shows the launch date.

### 7. Board: `#/board`
- [ ] The new client is a row with 8 stage cells plus Post-launch.
- [ ] Colours: green = Done, orange = in progress, gold = upcoming, crimson = overdue, grey with a clock = waiting on client.
- [ ] Stage 1 shows a key icon while access requests are pending.
- [ ] Filters work: My clients, Delayed, Launching this week, Service.
- [ ] Click a cell to see that stage's tasks. Click a task to open the drawer. Use **Add custom task to this stage**.

### 8. Client page: `#/clients/:id`
- [ ] The info card shows the dates, manager, package and progress %. The call, WhatsApp and email buttons open the right apps.
- [ ] **Stages & tasks** lists every task. Use **+** to add a custom task (it shows the "Custom" tag).
- [ ] **Thread**: post a message with `@Name`. That person gets an alert.
- [ ] **Files**: upload a file, download it, delete it.
- [ ] **Vault**: add a login, reveal it (it hides after 30 seconds), copy it. "Recent reveals" lists you. Edit it, delete it.
- [ ] **Activity** shows the history.
- [ ] Menu: **Edit details**, **Pause** (the client drops out of the Delayed filter), **Resume** (the status returns correctly), **Mark completed** (the client leaves the Board).

### 9. My Tasks as a Member (Incognito window): `#/my-tasks`
- [ ] Sections: Overdue, Today, Waiting on client, Upcoming (collapsed), Sent for review (collapsed).
- [ ] **Done** on a normal task: it disappears at once, and a toast offers **Undo**, which brings it back.
- [ ] A review task shows **Send for Review** (never "Done"). It asks for a link, and an empty link with no file is refused.
- [ ] A client-dependent task: open it, choose **Waiting on client**, and it moves to that section. **Client replied** moves it back.
- [ ] In the task drawer: edit the title, description and link of **your own** task. The Admin and your Manager each get a "edited a task" alert.
- [ ] Another person's task on the same client opens **read-only**.
- [ ] Tick checklist items, add one, remove one.
- [ ] Attach a file and comment on the task.

### 10. Review as Manager or Admin
- [ ] On My Tasks, **Waiting for your review** lists the member's task.
- [ ] **Changes** needs a comment. The task returns to the member as In Progress and they get an alert.
- [ ] The member sends it again. **Approve** marks it Done. In the drawer, "round 2" shows.
- [ ] The Board cell turns green **without refreshing** once the stage's tasks are all Done (live update).

### 11. Late stage shifting
- [ ] Add a client with an onboarding date a few working days in the past, then finish Stage 1's two Onboarding tasks.
- [ ] The later stages and the launch date move forward. The client page shows "Planned …" with the original date, and the Board shows **+Nd**.

### 12. My Team: `#/team`
- [ ] The Manager sees the members who report to them, with open, overdue and in-review counts. Expand a member to see their tasks.
- [ ] **Team task** for a department: every member of that department sees it on My Tasks, and anyone there can complete it.
- [ ] Admin: switch between "My reports" and "Everyone".

### 13. Alerts: `#/notifications`
- [ ] The bell badge counts unread alerts (in the sidebar, and in the bottom bar on phones).
- [ ] Clicking an alert opens the task or client and marks it read. **Mark all read** works.

### 14. Reports: `#/reports`
- [ ] Tiles: Active clients, Launching this week, Delayed now, Average delay.
- [ ] On time vs delayed, average working days per stage (planned vs actual), workload per person, days lost waiting on clients.

### 15. Import: `#/admin/import`
- [ ] Download **Template**, fill in 1–2 clients, paste or upload it, then **Check rows**.
- [ ] Bad dates, an unknown manager, duplicates and existing names are flagged and skipped.
- [ ] **Import**: Done stages show green on the Board, and the client is not marked delayed.

### 16. Account: `#/account` ("Me" on phones)
- [ ] Change your name and phone. Change your password, then log out and back in with it.
- [ ] Email preference switches save. They take effect once email is turned on.
- [ ] On a phone, admins see Admin shortcuts here, and managers see My Team.

### 17. Phone check
- [ ] Use Chrome DevTools device mode. Or run `npm run dev -- --host` and open the "Network" address it prints on a phone on the same Wi-Fi.
- [ ] Bottom tab bar, large buttons, drawers slide up from the bottom, no sideways scrolling except the Board table.

---

## Workspace, task UI, team UI and chat (branch feature/workspace-chat)

First run the database update in the Supabase SQL Editor; see [PLAN_2026-11-26_WORKSPACE_CHAT.md](PLAN_2026-11-26_WORKSPACE_CHAT.md). Then run `npm run dev`.

### W1. Assign task with a client (Admin, or the client's Manager)
- [ ] My Tasks → **New task** and My Team → **Assign task** both open a form with a **Client** picker. It lists only clients you manage; an Admin sees every open client.
- [ ] Choose a client and the **Stage** list fills with its stages (see W16 for the current form).
- [ ] Choose a Department: the assignee becomes its default person, and the list shows only that department's members. **Show everyone** widens it.
- [ ] Set **Priority** to Urgent and save. The task appears on the client page and in the assignee's My Tasks with an **Urgent** flag, without a refresh.
- [ ] As a Member, open your own task: you can't change its priority (the database refuses it).

### W2. My Tasks: `#/my-tasks`
- [ ] Six tiles: Overdue, Due today, Pending, In progress, In review, Completed (30 days). Clicking a tile filters the list; clicking it again clears the filter.
- [ ] Tabs: All open, Pending, In progress, In review, Waiting on client, Overdue and Completed, each with a count.
- [ ] Search matches title, description and client. The client filter includes **Team tasks**. Sorting works by Due date, Priority and Newest first.
- [ ] Each card shows the client, stage, priority, title, a 2-line description, status, deadline and assigned date. The coloured left edge is red when overdue.
- [ ] A **To Do** card has **Start**, which moves it to In progress.
- [ ] Loading no longer flashes "All clear" before the tasks appear (audit item A-03).

### W3. My Team: `#/team` (Admin or Manager)
- [ ] Summary tiles, search, a department filter and three sorts: Needs attention, Most open, Name.
- [ ] Each card shows the person's departments and job roles, their open, today, in-review and done counts, and a progress bar of recent work. Overdue shows in red.
- [ ] **View tasks** opens a profile sheet with contact details, departments, job roles, and Open and Completed tabs. **Assign** opens the task form with that person preset.
- [ ] **Message** opens a direct chat with that person.
- [ ] Open team tasks are grouped by department, in cards.

### W4. Clients: `#/clients`
- [ ] Tiles: All, Onboarding, Active, Launched and Delayed. Clicking one filters the list.
- [ ] Each card shows the current stage (e.g. "Stage 3 of 8 · Script"), progress, open, overdue and in-review counts, the team's avatars and the manager.
- [ ] **Assign task** appears only on clients you can manage.
- [ ] A newly added client's card appears straight away.
- [ ] As a Member, you see only clients where you have a task, with no Assign button.

### W5. Client workspace: `#/clients/:id`
- [ ] **By department** tab: one card per department, with its default person, counts and tasks. Done tasks are collapsed. **Assign** presets that department and its default person.
- [ ] **Team** tab: the client manager comes first, then everyone with tasks here, with progress and counts. **Tasks** expands each person's list, and the chat icon messages them.
- [ ] As a Member, both tabs are visible and read-only.

### W6. Chat: `#/chat`
- [ ] **New → Direct message** with a person. Starting it again from either side reopens the same conversation.
- [ ] **New → New group** with a name and people. Settings (the gear icon) let the creator or an Admin rename the group and add or remove people. Anyone can **Leave**.
- [ ] **Teams** lists one channel per department. Its members, managers and admins can post; other members don't see it.
- [ ] **Clients** opens each client's thread, the same one shown on the client page.
- [ ] A message sent in one window appears in the other within a second or two. The **Chat** badge in the sidebar and phone nav counts unread messages, and opening the conversation clears it.
- [ ] Enter sends and Shift+Enter starts a new line. **@name** suggests only people in that conversation, and the mentioned person gets an Alert that opens the chat.
- [ ] You can delete your own messages (hover a message; on phones the bin is always faintly visible). Typing "password: …" shows the Vault warning.
- [ ] On a phone, the list and the conversation take turns, with a back arrow.
- [ ] An Admin can't see direct messages or groups they aren't part of.

### W7. Chat v2
- [ ] Scroll up in a long conversation: older messages load 50 at a time, and the view doesn't jump.
- [ ] Use the paperclip to attach a photo and a PDF. The photo is compressed and shown inline; the PDF opens on click. A file over 10 MB is refused.
- [ ] A green dot shows who is online. While someone types in the other window, "Rahul is typing…" appears.
- [ ] Use the reply icon on a message: a thread opens beside it and the parent shows "1 reply". On phones the thread fills the screen.
- [ ] React with the smiley icon; click the reaction again to remove it.
- [ ] Type 3+ letters in the Chat search: **Messages found** lists matching messages from your conversations only.
- [ ] Admin › Settings › **Usage and storage** shows database and file meters and how long data is kept (Keep chat: 6 months). **Remove** cleans up unused chat files.

## Multi-department tasks, task requests, task updates, chat people (branch feature/multi-dept-requests)

Run `supabase/setup/update_after_20261127001500.sql` in the SQL Editor first.

### W8. Chat: People
- [ ] `#/chat` lists **People**: every active teammate with their department and online dot. Clicking someone opens your direct chat with them, or starts one. Clicking again reopens the same chat, with no duplicates.
- [ ] The chat search box also filters People.

### W9. More than one department
- [ ] Admin › Templates: open a task. **Departments** are chips; pick two (the first shows **Main**). The task list shows "Content + Media".
- [ ] Admin › Departments: the "template tasks" count includes tasks where the department is an extra.
- [ ] Add a test client from that template. The task appears once per department, each with that department's default person. The task drawer shows **Also with: Media · Rudra** (click it to open that copy).
- [ ] With **Blocks the stage** on, the stage finishes only when every copy is Done.
- [ ] My Tasks › **New task**: pick a main department, then **Also for** another. Two linked tasks are created.
- [ ] A task with one department behaves exactly as before.

### W10. Task updates (Updates & chat in the task drawer)
- [ ] The task drawer shows **Assigned by** and an **Updates & chat** section.
- [ ] As the assignee (Member), post an update. The person who assigned it, the client's manager and your reporting manager get an Alert "… posted an update". Nobody gets two Alerts for one message, and an @mentioned person gets only the mention.
- [ ] As the manager or admin, reply. The assignee gets "… replied on your task".
- [ ] Editing the description as a Member still sends the "edited a task" Alert, now also to the person who assigned it.

### W11. Task requests: `#/requests`
- [ ] As a Member: My Tasks › **Request a task**. Fill in the title, client (only your clients are listed), departments, description, pointers (one per line), needed-by date and priority, then **Send request**.
- [ ] The admins, the client's manager and the member's reporting manager get an Alert, and the **Requests** sidebar badge counts it. My Tasks shows "1 task request waiting for your decision" to them.
- [ ] As one of them: **Review** → change anything and pick who does it → **Approve and create task**. The task opens, and the pointers are its checklist. The member gets "Task request approved".
- [ ] **Decline** with a note: the member sees **Declined** and the note under **My requests**.
- [ ] A Member can **Withdraw** a pending request. Another manager (not the member's, and not the client's) does not see the request.

## Skipped and Cancelled statuses (branch feature/skipped-cancelled)

Run `supabase/setup/update_after_20261127001600.sql` in the SQL Editor first.

### W12. Skip / Cancel / Reopen
- [ ] As an Admin or the client's Manager, open an open task. The drawer shows **Skip** and **Cancel task**. Pick one, add an optional reason, and confirm. The badge reads Skipped (or Cancelled, struck through), and the reason appears under Updates & chat.
- [ ] If it was the stage's last open blocking task, the stage turns Done. A skipped task never appears as overdue (My Tasks, Board, alerts).
- [ ] My Tasks: the task leaves the open list and appears under **Completed**.
- [ ] Reports › Workload: it counts under **Skipped/cancelled (30d)**, not under Done.
- [ ] **Reopen** (Admin/Manager) returns it to In Progress.
- [ ] As a Member: no Skip/Cancel buttons, and you can't reopen a skipped task.

## All Tasks (admins and super users)

### W13. All Tasks: `#/all-tasks`
- [ ] As an Admin or Super user: the sidebar shows **All Tasks** (on phones: Me › Admin › All Tasks). As a Manager or Member it isn't in the menu, and opening `#/all-tasks` sends you away.
- [ ] The list shows every open task across all clients and team tasks. Each one shows the client, title, description (two lines), the person, the due date and the status. Clicking one opens the task drawer with all its details.
- [ ] The filters work together: status (Open, All, or one status), person (including **Unassigned**), client (including **Team tasks**), department, and due date (Overdue, Due today, Next 7 days, No due date). The search box matches the title, description, client, person and department.
- [ ] **List / By person / By client** groups the same tasks, with a count per group; "Unassigned" and "Team tasks" come last.
- [ ] Change a task's status in the drawer, and the list updates.

## Fresh start (go-live 16-12-2026)

Run `supabase/setup/update_after_20261204001700.sql` in the SQL Editor first.

### W14. Old data hidden
- [ ] **Alerts** and the bell badge show only alerts from 16-12-2026 on. **Requests** and its badge show only requests from that date on.
- [ ] Old tasks (created before 16-12 and unassigned) don't count in the daily overdue summary or in Reports' waiting-on-client. Assign one and it counts again.
- [ ] Reports: Done/Skipped (30d) and the stage "finished / actual days" figures count only from 16-12 on. Client counts and launches are unchanged.
- [ ] Clients, their stages and old tasks themselves are untouched (All Tasks › Unassigned still lists the old tasks).

### W15. Updates and sign-out
- [ ] Keep a tab open, deploy a new version, then open a screen you haven't visited (e.g. Clients). The app reloads once onto the new version instead of showing "Something went wrong".
- [ ] If the error screen does appear after an update, **Try again** reloads the page.
- [ ] Close the tab (or the installed app) and open the site again: you are asked to log in. Refreshing a tab keeps you logged in. A new tab asks for the login.

### W16. Task form (Assign task / Add custom task)
Same form from My Tasks, My Team, a client page, a client card and a board stage. No database update.
- [ ] **Client**, **Stage** and **Assign to** are required; there is no "No client" option. Team tasks still come from approved Requests.
- [ ] The stage starts on **Post-launch**. From a client page stage or the board it starts on that stage instead.
- [ ] Picking a person sets the **Department** to theirs. With several departments you can switch between them; with none it stays empty.
- [ ] **Priority** follows the due date and can't be edited: today/tomorrow (or overdue) Urgent, 2 days High, 3–4 Normal, 5+ Low, no date Normal.
- [ ] **Also for** and **Blocks the stage** are gone. New tasks never hold a stage open or move launch dates.
- [ ] **Checklist** and **Description** sit under the client and stage. Type an item, then press **+** or Enter; it appears as a tile with an ✕ to remove it. Text left in the box when you press **Add task** is kept as the last item.

### W17. My Tasks cards
No database update. The row of tabs under the cards is gone; the 8 cards are the filters (click again to go back to Open tasks).
- [ ] **Open tasks**: every task not Done, Skipped or Cancelled (the default view, grouped as before).
- [ ] **In progress**: status In progress. **Pending internal**: To do or In review. **Pending client**: Waiting on client.
- [ ] **Due soon**: due tomorrow or the day after. **Due today** and **Overdue** as before. Tasks waiting on the client or in review are not counted by date in these three.
- [ ] **Closed**: Done, Skipped and Cancelled, all time by default. With Closed selected a **Closed:** filter appears (all time / 7 / 30 / 90 days); the card shows the exact count and the list the newest 200.
- [ ] Search, client and sort work in every view.

### W18. Clients stage cards
No database update. The cards are now All clients plus one per launch stage (Onboarding, Niche Problems, Offer Creation, Landing Page VSL Content Ads Script, Tech, VSL Shoot & Ads Edit, Campaign Setup, Ads Launch) and Post-launch.
- [ ] Each client counts under its current stage: the first launch stage not Done (same as "Stage N of 8" on its card). With all launch stages Done it counts under Post-launch.
- [ ] Clicking a card shows only those clients; clicking it again (or All clients) shows everyone. The status, service, My clients and search filters still apply on top.
- [ ] Stages are matched by their number (1–8), so a renamed stage keeps its card.

## Request support (17-12-2026)

Run `supabase/setup/update_after_20261216001800.sql` in the SQL Editor first.

### W19. Support requests
The Requests section is now **Request support**; "Request a task" is gone (old task requests stay in the database, unseen).
- [ ] **Request support** (button on the page): pick one of your open tasks, the person to ask, what help you need and an optional "Needed by" date. You can't ask yourself, use a past date, or ask the same person twice for the same task while it's pending.
- [ ] The person asked gets an alert and a badge on **Request support**, plus a banner on My Tasks. Your reporting manager gets an info alert.
- [ ] **Asked of me** → **Accept**: a "Support: <task>" task appears in their My Tasks, on the same client and stage, due on the "Needed by" date, priority from that date, never blocking the stage. You're told it was accepted, and they can now open your task.
- [ ] **Decline** with an optional reason; you're told, and no task is created.
- [ ] **Sent by me**: withdraw a pending request. **Answered**: what you accepted or declined. Managers/admins also get a **Team** tab with requests on tasks they manage.

## Client type and business (17-12-2026)

Run `supabase/setup/update_after_20261217001900.sql` in the SQL Editor first.

### W20. Add / Edit client
- [ ] Add Client: **Client business** (required) sits under the client name; **Service opt for** replaces "Service"; **Onboarding date** (no "Day 0"); **Client type** (Gold / Diamond, required) replaces Package; **Client brief** replaces Notes. There is no Manager field: whoever adds the client manages it (change it later in Edit client).
- [ ] Edit client (client page) has the same fields. Saving an older client asks for its business and type once.
- [ ] Client page shows Client type, plus Business and Client brief under the facts. An old free-text Package still shows if one was saved. Client cards show the service · type.
- [ ] Clients imported from a CSV (Admin › Import) still work; they get no type or business until edited.

## Departments get the tasks (17-12-2026)

Run `supabase/setup/department_mapping_2026-12-17.sql` (once) and `supabase/setup/update_after_20261217002000.sql` in the SQL Editor.

### W21. Who gets a new client's tasks
- [ ] Standard tasks: Foundation (onboarding sheet, call, 4 access requests, client photos), Content (brainstorming, offer, LP copy, VSL script, ads scripts), Tech (LP/Forms, CRM), Media (shoot, brand colours, still graphics, VSL edit, ads editing; Editor was merged into Media by editor_to_media_2026-12-17.sql), Advertising (campaign setup, launch, weekly and monthly reviews). Client Testimonials stays with Account Manager.
- [ ] Add Client › Who gets the tasks: each department shows its default person; with no default and exactly one active member, that member; otherwise Unassigned. Creating the client assigns the same people.
- [ ] Existing clients' open tasks moved department; nobody's assignment changed.
- [ ] After `supabase/setup/standard_tasks_update_2026-12-17.sql`: Foundation (Saurabh) onboarding sheet, call, Client Contact Details (new, after the call), brainstorming, testimonials; Content (Alok) offer, LP copy, VSL script, ads scripts, brand colours; Tech (Tushar) LP/Forms, CRM, Access Request – Domain; Media (Rudra) client photos, shoot, VSL edit, ads editing, still graphics; Advertising (Priyansh) access requests IG / Meta / FB, campaign setup, launch, weekly ads review. Monthly Performance Review is gone: open copies Cancelled, no new copies. Add Client shows no "Unassigned".

## Phone/tablet and light theme (18-12-2026)

No database update.

### W22. Phone and tablet (below 1024px)
- [ ] Bottom bar: My Tasks, Board (members: Clients), Chat, Alerts, More. Badges on Chat and Alerts; More shows the Request support count.
- [ ] More opens a panel (bottom sheet on phones, right panel on tablets) with every other screen the role can open (All Tasks, My Team, Clients/Board, Request support, Reports, Admin, My account) and Sign out. Tapping one opens it and closes the panel.
- [ ] Board on phones: the client column scrolls away with the stages (pinned again from 768px wide).
- [ ] My Tasks (8 cards) and Clients (10 cards): one swipeable row on phones; the usual grid from 640px.

### W23. Light / dark theme
- [ ] Account › Appearance › **Light theme** switch (only place; no button on screens or Login). One tap switches the whole app; the choice is remembered on that device; the default is dark.
- [ ] Reload in light: no dark flash. The browser/installed-app top bar turns white.
- [ ] Dark looks exactly as before. In light: white pages and cards, near-black text, light grey borders; red/gold/green text readable; buttons and red count badges keep white text; switch knob stays white.
- [ ] After login (any role) and when opening the site's root address, you land on **My Tasks**, not the Board.
- [ ] Light theme logo: "Brand" shows in black (side menu, Login, setup screen); dark theme keeps the white "Brand" logo. Source: assets/brand/brandchilly-logo-light-source.png → `npm run brand:assets` → public/assets/images/brandchilly-logo-light.webp.

## Import assistant (18-12-2026)

Setup (once): run `supabase/setup/update_after_20261217002100.sql`; add the secret `ANTHROPIC_API_KEY` (Supabase › Edge Functions › Secrets); deploy the edge function `import-agent` with both files `supabase/functions/import-agent/index.ts` and `agent.ts` ("Verify JWT with legacy secret" off, like admin-users).

### W24. Admin › Import › Import assistant (admins only)
- [ ] Choose a client, upload its sheet tab CSV (File › Download › CSV), optional note, **Analyse** (about a minute). Nothing is saved yet.
- [ ] The proposal lists every change in words with old → new values (status, person, due date, link, note), new tasks (stage, team, person), the launch date, each with the sheet row it came from, the reason and a confidence tag ("Check this" on low confidence). Rows not imported are listed with the reason.
- [ ] Questions, system-check problems, a file that looks like another client, or no changes block **Approve & deploy**. Answer or correct in the box and **Send changes to the assistant**; it returns the full revised proposal. Repeat until right.
- [ ] **Approve & deploy** asks to confirm, then saves everything in one go. If any task changed since the analysis, nothing is saved (run the analysis again). No alert per change; finishing old stages moves no dates.
- [ ] Import history lists each deploy; **Undo** on a client's newest import restores tasks nobody changed since, removes untouched new tasks and restores the launch date, and reports what it kept.
- [ ] Managers and members can't open it; the database refuses deploys from non-admins.

### W25. Alert pop-ups (everyone; admins also for others)
- [ ] After login, a bar offers **Turn on**; the browser asks once. **Not now** hides the bar for good on that device (Account › Pop-ups can still turn it on).
- [ ] With BrandChilly open (also in a background tab or minimised), each new alert pops up once, even with several tabs open. Clicking it brings BrandChilly to the front on that task or page.
- [ ] With every BrandChilly tab and the browser closed, a new alert still pops up (Windows/Mac: the browser must be allowed to run in the background; iPhone/iPad: only from the Home Screen app). Clicking it opens BrandChilly; after login it continues to that page.
- [ ] Account › Pop-ups: device status (on, off, not asked, blocked with how to unblock, unsupported with the iPhone steps), **Send a test** (a real alert), **Turn off for this device**, and a switch per alert type (members don't see manager-only types). Everything still shows in Alerts.
- [ ] Admin › Users › a person: the same switches for them, saved straight away. Managers and members can't change anyone else's.
- [ ] Sign out stops pop-ups for that person on that device; the next person to sign in there gets their own.
- [ ] A new version of the app: a tab opened in the last 20 seconds reloads itself; an older tab shows **A new version of BrandChilly is ready · Reload**. Open tabs look for new versions every 30 minutes and when brought back into view.
- [ ] Installed iPhone app: page titles and buttons sit below the clock and battery, in both themes.

### W26. Super user (needs update_after_20261218002300.sql and the updated admin-users function)
- [ ] Admin › Users › Add user: **Permission role** offers Member, Manager, Super user and Admin.
- [ ] Admin › Users › a person's ⋮ menu › **Edit / change role**: change Member to Super user and back. Not possible for your own account.
- [ ] After moving a manager or Super user down to Member (or deactivating them), work sent for review by their people alerts the admins (needs update_after_20261224002400.sql), and those people can still be edited in Users.
- [ ] A Super user's menu: My Tasks, All Tasks, Board, My Team, Clients, Chat, Request support, Alerts, Reports. No Admin; opening `#/admin/users` sends them to My Tasks.
- [ ] They see every client and everyone's tasks, and can give any task to anyone, change its due date, approve it, skip it or cancel it.
- [ ] They can add a client (they become its manager), edit any client, change stage dates, and pause or complete it.
- [ ] No **Vault** tab on any client, including ones they added.
- [ ] No delete on tasks, or on other people's checklist items, comments, files or chat messages. Their own comments, files and messages can still be removed.
- [ ] Admins, Managers and Members work exactly as before.

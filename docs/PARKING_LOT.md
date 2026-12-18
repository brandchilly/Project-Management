# Parking lot

Features that are built (or planned) but deliberately switched off until needed.

## 1. AI import assistant (parked 18-12-2026)

**What it is.** Admin › Import: upload one client's sheet tab as CSV; an AI agent (Claude Opus 5.5) works out
which tasks, people, dates, stages and launch date it affects and shows every change (old → new, the sheet row,
the reason, a confidence tag). The admin answers its questions or asks for corrections in plain words, the agent
revises, and only **Approve & deploy** saves anything. Import history with Undo. Plan and decisions: see the
megamemory concept "Import assistant (AI agent, 2026-12-18)" and docs/ROUTE_CATALOG.md W24.

**State when parked.**

| Part | Where | State |
|---|---|---|
| Database: `import_runs`, `apply_import_plan`, `undo_import_run` | `supabase/migrations/20261218002200_import_runs.sql` | **Live** (update_after_20261217002100.sql was run 18-12); unused |
| Database tests | `scripts/test-db.mjs` "import plans: …" | Passing |
| Agent knowledge base, answer format, answer checker | `supabase/functions/import-agent/agent.ts` | Built; checker self-tested |
| Edge function | `supabase/functions/import-agent/index.ts` | Built; **not deployed** |
| Screen | `src/features/admin/ImportAssistant.tsx` | Built; **hidden** (`IMPORT_ASSISTANT_ENABLED = false` in `ImportPage.tsx`) |
| Quality test (git-ignored, uses client data) | `supabase/setup/import_agent_eval.mjs` | Written; **not run** (needs the API key, costs ~$1–2) |
| Anthropic API key | — | Being arranged ($5 credit) |

**Resume steps (in order).**
1. Put the key in the project's `.env` as `ANTHROPIC_API_KEY=...` (git-ignored; never in chat or the repo).
2. Run the quality test on real tabs and tune `SYSTEM_PROMPT` in `agent.ts` until it matches the hand-approved mapping:
   `node supabase/setup/import_agent_eval.mjs "Achlaa" "Achla - Mindset Coach"`, then `"ICFM - Stock Market" "ICFM - Stock Market"`,
   then Divyang (no hand mapping: review its proposal by eye). The test uses the 17-12 snapshot and export files in `supabase/setup/`.
3. Supabase › Edge Functions › Secrets: add `ANTHROPIC_API_KEY`.
4. Supabase › Edge Functions: create `import-agent` with both files `index.ts` and `agent.ts`; "Verify JWT with legacy secret" **off** (same as `admin-users`).
5. Set `IMPORT_ASSISTANT_ENABLED = true` in `src/features/admin/ImportPage.tsx`, build, test one real import end to end (analyse → revise → deploy → undo), then push.

**Know before resuming.** About $0.15–0.40 per analysis round; the CSV and the client's task list are sent to Anthropic;
Google's CSV download drops links that are only clickable text; a round takes about a minute (Supabase edge functions
have a wall-clock limit, so very large tabs may need splitting).

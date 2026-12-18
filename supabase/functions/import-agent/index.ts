// Import assistant (admin only). One call = one analysis round: the agent reads the uploaded CSV, compares
// it with the client's live PMS data and returns a proposal. It never writes: the admin reviews the
// proposal in the app, and only an approved plan is deployed, through apply_import_plan.
// Secret needed: ANTHROPIC_API_KEY (Supabase > Edge Functions > Secrets). Deploy with both files.
import Anthropic from 'npm:@anthropic-ai/sdk@1.22.0';
import { jsonSchemaOutputFormat } from 'npm:@anthropic-ai/sdk@1.22.0/helpers/json-schema';
import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { PROPOSAL_SCHEMA, runRound, type AgentContext } from './agent.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
const fail = (message: string, status = 400) => json({ error: message }, status);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CSV = 400_000; // characters
const MAX_HISTORY = 3_000_000; // characters of the serialized conversation

function istToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return fail('Method not allowed', 405);

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
  if (!apiKey) return fail('The import assistant is not set up yet: add ANTHROPIC_API_KEY in Supabase.', 500);

  // Everything below runs as the calling admin (their JWT), so row-level security still applies.
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
  const { data: who } = await db.auth.getUser(jwt);
  if (!who?.user) return fail('Not signed in', 401);
  const { data: me } = await db.from('profiles').select('role, is_active').eq('id', who.user.id).maybeSingle();
  if (!me || me.role !== 'admin' || !me.is_active) return fail('Only admins can use the import assistant', 403);

  let body: { client_id?: string; csv?: string; file_name?: string; instruction?: string; feedback?: string; history?: unknown[] };
  try {
    body = await req.json();
  } catch {
    return fail('Invalid request');
  }
  const history = Array.isArray(body.history) ? body.history : [];
  if (!body.client_id || !UUID_RE.test(body.client_id)) return fail('Choose the client');
  if (typeof body.csv !== 'string' || !body.csv.trim()) return fail('The CSV file is empty');
  if (body.csv.length > MAX_CSV) return fail('The CSV file is too large; export one client tab at a time');
  if (history.length > 0 && !body.feedback?.trim()) return fail('Write what should change');
  if (JSON.stringify(history).length > MAX_HISTORY) return fail('This review has grown too long; start a new analysis');

  // Live data for this client: the agent's view of the PMS.
  const clientId = body.client_id;
  const [client, stages, tasks, people, departments] = await Promise.all([
    db.from('clients').select('id, name, service, onboarding_date, launch_date, lifecycle').eq('id', clientId).maybeSingle(),
    db.from('client_stages').select('position, name, is_post_launch, start_date, due_date, status').eq('client_id', clientId).order('position'),
    db
      .from('tasks')
      .select('id, task_no, title, status, due_date, recurrence, occurrence, is_custom, stage:client_stages(position), department:departments(name), assignee:profiles!tasks_assignee_id_fkey(email, full_name)')
      .eq('client_id', clientId)
      .order('task_no', { nullsFirst: false })
      .order('occurrence', { nullsFirst: true }),
    db.from('profiles').select('id, full_name, email, role, is_active'),
    db.from('departments').select('name, department_members(user_id)').order('position'),
  ]);
  const failed = [client, stages, tasks, people, departments].find((r) => r.error);
  if (failed?.error) return fail(`Could not read the PMS data: ${failed.error.message}`, 500);
  if (!client.data) return fail('Client not found', 404);

  const deptRows = departments.data ?? [];
  const context: AgentContext = {
    today: istToday(),
    client: client.data,
    stages: stages.data ?? [],
    tasks: (tasks.data ?? []).map((t) => {
      // deno-lint-ignore no-explicit-any
      const r = t as any;
      return {
        id: r.id,
        no: r.task_no,
        title: r.title,
        stage: r.stage?.position ?? null,
        department: r.department?.name ?? null,
        assignee_email: r.assignee?.email ?? null,
        assignee_name: r.assignee?.full_name ?? null,
        status: r.status,
        due_date: r.due_date,
        recurring: r.recurrence,
        occurrence: r.occurrence,
        custom: r.is_custom,
      };
    }),
    people: (people.data ?? [])
      .filter((p) => p.is_active)
      .map((p) => ({
        name: p.full_name,
        email: p.email,
        role: p.role,
        departments: deptRows.filter((d) => d.department_members.some((m: { user_id: string }) => m.user_id === p.id)).map((d) => d.name),
      })),
    departments: deptRows.map((d) => d.name),
  };

  try {
    const anthropic = new Anthropic({ apiKey });
    const round = await runRound(anthropic, jsonSchemaOutputFormat(PROPOSAL_SCHEMA as never), {
      context,
      csv: body.csv,
      fileName: body.file_name ?? 'upload.csv',
      instruction: body.instruction ?? '',
      feedback: body.feedback ?? '',
      history,
    });
    // The current values go back with the proposal so the screen can show "old -> new" and Deploy can
    // check that nothing changed in between.
    return json({ ...round, context });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return fail('The assistant is busy; try again in a minute.', 429);
    if (e instanceof Anthropic.AuthenticationError) return fail('The Anthropic API key is not valid.', 500);
    if (e instanceof Anthropic.APIError) return fail(`The assistant could not run (${e.status}): ${e.message}`, 502);
    return fail(e instanceof Error ? e.message : 'The assistant could not run', 500);
  }
});

import type { Command } from 'commander';
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { fnRequest } from '../api.js';
import { output, fail } from '../output.js';

// The agent work queue and media uploads, through the api-agent-tasks edge function.
// Same operations as /v1/agent/* and the MCP tools next_tasks, get_task, complete_task,
// skip_task, release_task and upload_media.
const FN = 'api-agent-tasks';

interface Task {
  id: string;
  kind: string;
  status: string;
  title: string;
  due_at: string | null;
  overdue: boolean;
  subject: { type: string; id: string; url: string | null };
  attempts: number;
  claim: { by: string; at: string; expires_at: string | null } | null;
}

function ago(iso: string): string {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (Math.abs(mins) < 60) return mins >= 0 ? `${mins} min ago` : `in ${-mins} min`;
  const hours = Math.round(mins / 60);
  if (Math.abs(hours) < 48) return hours >= 0 ? `${hours} h ago` : `in ${-hours} h`;
  const days = Math.round(hours / 24);
  return days >= 0 ? `${days} d ago` : `in ${-days} d`;
}

async function readJson(file: string | undefined): Promise<unknown> {
  let text: string;
  if (!file || file === '-') {
    if (process.stdin.isTTY) fail('Give the result: --file result.json (or pipe the JSON in)');
    const chunks: Buffer[] = [];
    for await (const c of process.stdin) chunks.push(c as Buffer);
    text = Buffer.concat(chunks).toString('utf8');
  } else {
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      fail(`Cannot read ${file}`);
    }
  }
  try {
    return JSON.parse(text!);
  } catch {
    fail(`${file && file !== '-' ? file : 'stdin'} is not valid JSON`);
  }
}

export function registerWork(program: Command): void {
  const work = program.command('work').description('The agent work queue: tasks waiting for your agent (fill slots…)');

  work
    .command('ls', { isDefault: true })
    .description('Open and claimed tasks, due first')
    .option('--kind <kinds>', 'Only these kinds, comma-separated (fill_slot, draft_reply, …)')
    .option('--status <status>', 'open,claimed (default), done, skipped, cancelled or all')
    .option('--limit <n>', 'Max tasks (max 200)', '50')
    .option('--json', 'Emit JSON')
    .action(async (opts: { kind?: string; status?: string; limit: string; json?: boolean }) => {
      const data = await fnRequest<{ total: number; tasks: Task[]; last_claim: { by: string; at: string } | null }>('GET', FN, {
        resource: 'tasks', kind: opts.kind, status: opts.status, limit: opts.limit,
      });
      if (opts.json) return output(data, { json: true });
      output(data.tasks.map((t) => ({
        id: t.id,
        kind: t.kind,
        due: t.due_at ? `${ago(t.due_at)}${t.overdue ? ' (overdue)' : ''}` : '',
        status: t.status === 'claimed' && t.claim ? `claimed by ${t.claim.by}` : t.status,
        title: t.title.slice(0, 60),
      })));
      if (data.total > data.tasks.length) console.log(`(${data.tasks.length} of ${data.total}; raise --limit)`);
      console.log(data.last_claim ? `Last claim: ${data.last_claim.by}, ${ago(data.last_claim.at)}` : 'No runner has claimed a task yet.');
    });

  work
    .command('next')
    .description('The next tasks with everything needed to do each (JSON). --claim takes them for 30 minutes')
    .option('--kind <kinds>', 'Only these kinds, comma-separated')
    .option('--limit <n>', 'Max tasks (max 20)', '3')
    .option('--claim', 'Claim them so no other runner takes them (30-minute lease)')
    .option('--due-before <datetime>', 'Only tasks due before this time')
    .action(async (opts: { kind?: string; limit: string; claim?: boolean; dueBefore?: string }) => {
      let due_before: string | undefined;
      if (opts.dueBefore) {
        const at = new Date(opts.dueBefore);
        if (!Number.isFinite(at.getTime())) fail(`--due-before is not a date: ${opts.dueBefore}`);
        due_before = at.toISOString();
      }
      const data = await fnRequest('POST', FN, { resource: 'tasks', action: 'next' }, {
        kinds: opts.kind ? opts.kind.split(',').map((k) => k.trim()).filter(Boolean) : undefined,
        limit: Number(opts.limit),
        claim: !!opts.claim,
        due_before,
      });
      output(data, { json: true });
    });

  work
    .command('show')
    .description('One task with its context (JSON)')
    .argument('<id>')
    .action(async (id: string) => {
      output(await fnRequest('GET', FN, { resource: 'tasks', id }), { json: true });
    });

  work
    .command('done')
    .description('Complete a task with its result. fill_slot: { "caption": "…", "images": ["https://…"] }')
    .argument('<id>')
    .option('--file <path>', 'Result JSON file (or - / pipe it in)')
    .option('--json', 'Emit JSON')
    .action(async (id: string, opts: { file?: string; json?: boolean }) => {
      const result = await readJson(opts.file);
      const data = await fnRequest<{ task: Task; post_id?: string; post_status?: string; issues?: Array<{ message: string }>; keyword_campaigns?: { created: string[]; warnings: string[] } }>(
        'POST', FN, { resource: 'tasks', id, action: 'complete' }, { result },
      );
      if (opts.json) return output(data, { json: true });
      console.log(`${data.task.id}  done${data.post_id ? `  post ${data.post_id} (${data.post_status})` : ''}`);
      for (const i of data.issues ?? []) console.log(`fix before approving: ${i.message}`);
      for (const c of data.keyword_campaigns?.created ?? []) console.log(`keyword DM campaign set up: ${c}`);
      for (const w of data.keyword_campaigns?.warnings ?? []) console.log(`keyword warning: ${w}`);
    });

  work
    .command('skip')
    .description("Skip a task you won't do, with the reason (fill_slot: the slot is skipped, its idea goes back)")
    .argument('<id>')
    .requiredOption('--reason <text>', 'Why it is not worth doing')
    .action(async (id: string, opts: { reason: string }) => {
      const data = await fnRequest<{ task: Task }>('POST', FN, { resource: 'tasks', id, action: 'skip' }, { reason: opts.reason });
      console.log(`${data.task.id}  ${data.task.status}`);
    });

  work
    .command('release')
    .description('Give a claimed task back to the queue')
    .argument('<id>')
    .action(async (id: string) => {
      const data = await fnRequest<{ task: Task }>('POST', FN, { resource: 'tasks', id, action: 'release' }, {});
      console.log(`${data.task.id}  ${data.task.status}`);
    });
}

const TYPES: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};

export function registerMedia(program: Command): void {
  const media = program.command('media').description('Media for posts (pictures, carousel slides, videos)');

  media
    .command('upload')
    .description('Upload files and print their public URLs (25 MB per image, 200 MB per video)')
    .argument('<files...>')
    .option('--json', 'Emit JSON')
    .action(async (files: string[], opts: { json?: boolean }) => {
      const uploaded: Array<{ file: string; url: string }> = [];
      for (const file of files) {
        let size: number;
        try {
          size = statSync(file).size;
        } catch {
          fail(`Cannot read ${file}`);
        }
        const ext = (file.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase();
        const contentType = TYPES[ext];
        if (!contentType) fail(`${file}: unsupported type. Upload png, jpg, webp, gif, pdf, mp4, mov or webm.`);
        const target = await fnRequest<{ upload_url: string; public_url: string; headers: Record<string, string> }>(
          'POST', FN, { resource: 'media' }, { filename: basename(file), size: size!, content_type: contentType },
        );
        const res = await fetch(target.upload_url, { method: 'PUT', headers: target.headers, body: readFileSync(file) });
        if (!res.ok) fail(`${file}: upload failed (${res.status}) ${(await res.text()).slice(0, 200)}`);
        uploaded.push({ file, url: target.public_url });
      }
      if (opts.json) return output(uploaded, { json: true });
      for (const u of uploaded) console.log(u.url);
    });
}

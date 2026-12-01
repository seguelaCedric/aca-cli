import { readFileSync } from 'node:fs';
import type { Command } from 'commander';
import { fnRequest } from '../api.js';
import { output, fail } from '../output.js';
import { parseList, readStdinIfPiped } from '../util.js';

// Workspace memory through the api-context edge function (same operations as
// /v1/context and the MCP tools get_context, update_context, append_log, search_log).
const FN = 'api-context';
const TYPED = ['business_overview', 'offers', 'positioning', 'current_goal', 'writing_rules', 'channels'];

interface Section { slug: string; title: string; content: string; updated_at: string | null; updated_by: string | null }
interface LogEntry { id: string; kind: string; summary: string; tags: string[]; created_by_label: string | null; created_at: string }
interface Digest {
  organization: { id: string; name?: string };
  sections: Section[];
  custom_sections: Section[];
  missing_sections: string[];
  competitors: Array<{ domain: string; name: string | null; notes: string | null }>;
  brand_kit: Record<string, Array<{ id: string; name: string; default: boolean; summary: string | null }>>;
  recent_log: LogEntry[];
  open_work: Record<string, number>;
}

const logRow = (e: LogEntry) => ({
  when: e.created_at.slice(0, 16).replace('T', ' '),
  kind: e.kind,
  summary: e.summary.replace(/\s+/g, ' ').slice(0, 90),
  tags: e.tags.join(','),
  by: e.created_by_label ?? '',
});

async function readContent(opts: { content?: string; file?: string }): Promise<string> {
  if (opts.content !== undefined) return opts.content;
  if (opts.file) return readFileSync(opts.file, 'utf8');
  const piped = await readStdinIfPiped();
  if (piped === null || piped === undefined) fail('Give the text: --content, --file, or pipe it in');
  return piped as string;
}

export function registerContext(program: Command): void {
  const context = program
    .command('context')
    .description('Workspace memory: what the AI knows about this business (read it first)')
    .option('--json', 'Emit the full digest as JSON (what agents read)')
    .action(async (opts: { json?: boolean }) => {
      const d = await fnRequest<Digest>('GET', FN);
      if (opts.json) return output(d, { json: true });
      console.log(`# ${d.organization.name ?? d.organization.id}\n`);
      for (const s of [...d.sections, ...d.custom_sections]) {
        console.log(`## ${s.title} (${s.slug})${s.content ? '' : '  · empty'}`);
        if (s.content) console.log(`${s.content}\n`);
      }
      if (d.competitors.length) console.log(`Competitors: ${d.competitors.map((c) => c.domain).join(', ')}`);
      for (const [kind, items] of Object.entries(d.brand_kit)) {
        if (items.length) console.log(`${kind}: ${items.map((i) => `${i.name}${i.default ? ' (default)' : ''}`).join(', ')}`);
      }
      const work = Object.entries(d.open_work).map(([k, n]) => `${n} ${k}`).join(', ');
      if (work) console.log(`Open work: ${work}`);
      if (d.missing_sections.length) console.log(`Empty: ${d.missing_sections.join(', ')} (fill with \`aca context set\` or /aca:setup)`);
      if (d.recent_log.length) {
        console.log('\nRecent log:');
        output(d.recent_log.slice(0, 10).map(logRow));
      }
    });

  context
    .command('set')
    .description(`Write a section: ${TYPED.join(', ')}, or any custom slug with --title`)
    .argument('<section>')
    .option('--content <text>', 'The section text (or --file, or pipe it in)')
    .option('--file <path>', 'Read the text from a file')
    .option('--title <text>', 'Title, for a custom section')
    .option('--json', 'Emit JSON')
    .action(async (section: string, opts: { content?: string; file?: string; title?: string; json?: boolean }) => {
      const content = await readContent(opts);
      const op = TYPED.includes(section) ? { section, content } : { custom_section: section, content, ...(opts.title ? { title: opts.title } : {}) };
      output(await fnRequest('PATCH', FN, {}, { ops: [op] }), { json: opts.json });
    });

  context
    .command('unset')
    .description('Remove a custom section (typed sections: `aca context set <slug> --content ""`)')
    .argument('<slug>')
    .action(async (slug: string) => {
      output(await fnRequest('PATCH', FN, {}, { ops: [{ remove_custom_section: slug }] }));
    });

  const competitor = context.command('competitor').description('Competitors in workspace memory');
  competitor
    .command('add')
    .argument('<domain>')
    .option('--name <name>')
    .option('--notes <text>', 'What they claim, how we answer it')
    .action(async (domain: string, opts: { name?: string; notes?: string }) => {
      output(await fnRequest('PATCH', FN, {}, { ops: [{ add_competitors: [{ domain, name: opts.name, notes: opts.notes }] }] }));
    });
  competitor
    .command('rm')
    .argument('<domain>')
    .action(async (domain: string) => {
      output(await fnRequest('PATCH', FN, {}, { ops: [{ remove_competitor: domain }] }));
    });

  const log = program.command('log').description('Workspace log: research, learnings and decisions');
  log
    .command('ls')
    .description('Newest first')
    .option('--kind <kind>', 'research, learning or decision')
    .option('--query <words>', 'Words that must all appear')
    .option('--tag <tag>')
    .option('--since <days|date>', 'e.g. 30, or 2026-11-01')
    .option('--limit <n>', 'Max entries (max 100)', '20')
    .option('--json', 'Emit JSON')
    .action(async (opts: { kind?: string; query?: string; tag?: string; since?: string; limit: string; json?: boolean }) => {
      const data = await fnRequest<{ entries: LogEntry[] }>('GET', FN, { resource: 'log', kind: opts.kind, query: opts.query, tag: opts.tag, since: opts.since, limit: opts.limit });
      if (opts.json) return output(data, { json: true });
      output(data.entries.map(logRow));
    });
  log
    .command('add')
    .description('Add an entry (summary as argument, --file, or piped)')
    .argument('<kind>', 'research, learning or decision')
    .argument('[summary]')
    .option('--file <path>', 'Read the summary from a file')
    .option('--tags <list>', 'Comma-separated slugs, e.g. reply,linkedin')
    .option('--ref <key=id>', 'An id it is about, e.g. campaign_id=... (repeatable)', (v: string, prev: string[] = []) => [...prev, v])
    .option('--json', 'Emit JSON')
    .action(async (kind: string, summary: string | undefined, opts: { file?: string; tags?: string; ref?: string[]; json?: boolean }) => {
      const text = summary ?? (await readContent({ file: opts.file }));
      const refs: Record<string, string> = {};
      for (const r of opts.ref ?? []) {
        const i = r.indexOf('=');
        if (i < 1) fail(`--ref needs key=id, got "${r}"`);
        refs[r.slice(0, i)] = r.slice(i + 1);
      }
      output(await fnRequest('POST', FN, { resource: 'log' }, { kind, summary: text, tags: opts.tags ? parseList(opts.tags) : undefined, refs }), { json: opts.json });
    });
}

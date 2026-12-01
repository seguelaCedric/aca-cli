import type { Command } from 'commander';
import { fnRequest } from '../api.js';
import { output, fail } from '../output.js';
import { collect, readCaption, readCaptionsFor } from './scheduler.js';

// Formats (blueprints as Claude reads them) and open slots (posts an autopilot ordered
// for Claude to write), through the api-scheduler edge function. Same operations as
// /v1/scheduler/formats|slots and the MCP tools list_formats, get_format,
// list_open_slots and fill_slot.
const FN = 'api-scheduler';

interface Format {
  id: string;
  name: string;
  kind: string;
  prompt?: string;
  prompt_preview?: string;
  updated_at?: string;
}
interface Slot {
  id: string;
  scheduled_for: string;
  autopilot: { id: string; name: string; lands_as: string } | null;
  accounts: Array<{ id: string; platform: string }>;
  format: Format & { missing?: boolean };
  idea: { id: string; title?: string; missing?: boolean };
}

export function registerFormats(program: Command): void {
  const formats = program.command('formats').description('Formats: the prompt, kind, look and Brand Kit Claude writes with');

  formats
    .command('ls')
    .description('List formats')
    .option('--kind <kind>', 'text, image, carousel, video, article')
    .option('--search <text>', 'Part of the name')
    .option('--limit <n>', 'Max formats (max 200)', '50')
    .option('--json', 'Emit JSON')
    .action(async (opts: { kind?: string; search?: string; limit: string; json?: boolean }) => {
      const data = await fnRequest<{ total: number; formats: Format[] }>('GET', FN, { resource: 'formats', kind: opts.kind, search: opts.search, limit: opts.limit });
      if (opts.json) return output(data, { json: true });
      output(data.formats.map((f) => ({ id: f.id, kind: f.kind, name: f.name, prompt: (f.prompt_preview ?? '').replace(/\s+/g, ' ').slice(0, 60) })));
      if (data.total > data.formats.length) console.log(`(${data.formats.length} of ${data.total}; raise --limit)`);
    });

  formats
    .command('show')
    .description('One format: full prompt, render settings, reference photos and resolved Brand Kit (JSON)')
    .argument('<id>')
    .action(async (id: string) => {
      output(await fnRequest('GET', FN, { resource: 'formats', id }), { json: true });
    });
}

export function registerSlots(program: Command): void {
  const slots = program.command('slots').description('Open slots: posts autopilots ordered for Claude to write');

  slots
    .command('ls')
    .description('Open slots, soonest first (--json gives format, idea and Brand Kit for each)')
    .option('--autopilot <id>', "Only this autopilot's slots")
    .option('--before <datetime>', 'Only slots due before this time')
    .option('--limit <n>', 'Max slots (max 50)', '10')
    .option('--json', 'Emit JSON (everything needed to write each post)')
    .action(async (opts: { autopilot?: string; before?: string; limit: string; json?: boolean }) => {
      let before: string | undefined;
      if (opts.before) {
        const at = new Date(opts.before);
        if (!Number.isFinite(at.getTime())) fail(`--before is not a date: ${opts.before}`);
        before = at.toISOString();
      }
      const data = await fnRequest<{ total: number; slots: Slot[]; truncated: boolean }>('GET', FN, { resource: 'slots', autopilot_id: opts.autopilot, before, limit: opts.limit });
      if (opts.json) return output(data, { json: true });
      output(data.slots.map((s) => ({
        id: s.id,
        when: s.scheduled_for.slice(0, 16).replace('T', ' '),
        format: `${s.format.name ?? '?'} (${s.format.kind ?? '?'})`,
        idea: (s.idea.title ?? '').slice(0, 50),
        platforms: [...new Set(s.accounts.map((a) => a.platform))].join(','),
        lands_as: s.autopilot?.lands_as ?? '',
      })));
      if (data.truncated) console.log(`(${data.slots.length} of ${data.total}; raise --limit)`);
    });

  slots
    .command('fill')
    .description('Fill an open slot with the post you wrote')
    .argument('<id>')
    .option('--caption <text>', 'Caption for every platform (or --caption-file, or pipe it in)')
    .option('--caption-file <path>', 'Read the caption from a file')
    .option('--for <platform=text>', 'Caption for one platform (repeatable)', collect)
    .option('--image <url>', 'Picture URL, https (repeatable, in order: carousel slides)', collect)
    .option('--video <url>', 'One video URL, https')
    .option('--first-comment <text>', 'Posted as the first comment (LinkedIn, Facebook, Instagram)')
    .option('--story', 'Post Instagram/Facebook as a Story')
    .option('--draft', 'Land as a draft to review, whatever the autopilot says')
    .option('--scheduled', 'Go out at the slot time, whatever the autopilot says')
    .option('--json', 'Emit JSON')
    .action(async (id: string, opts: { caption?: string; captionFile?: string; for?: string[]; image?: string[]; video?: string; firstComment?: string; story?: boolean; draft?: boolean; scheduled?: boolean; json?: boolean }) => {
      const body: Record<string, unknown> = {};
      const caption = await readCaption(opts);
      if (caption !== undefined) body.caption = caption;
      const captions = readCaptionsFor(opts.for);
      if (captions) body.captions = captions;
      if (body.caption === undefined && !captions) fail('Give the post: --caption, --caption-file, --for or pipe it in');
      if (opts.image?.length) body.images = opts.image;
      if (opts.video) body.video = opts.video;
      if (opts.firstComment !== undefined) body.first_comment = opts.firstComment;
      if (opts.story) body.format = 'story';
      if (opts.draft) body.status = 'draft';
      if (opts.scheduled) body.status = 'scheduled';
      const result = await fnRequest<{ post: { id: string; status: string; scheduled_for: string }; issues: Array<{ message: string }> }>('POST', FN, { resource: 'slots', id, action: 'fill' }, body);
      if (opts.json) return output(result, { json: true });
      console.log(`${result.post.id}  ${result.post.status}  ${result.post.scheduled_for.slice(0, 16).replace('T', ' ')}`);
      for (const i of result.issues ?? []) console.log(`fix before approving: ${i.message}`);
    });
}

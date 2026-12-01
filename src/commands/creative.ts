import { readFileSync } from 'node:fs';
import type { Command } from 'commander';
import { fnRequest } from '../api.js';
import { output, fail } from '../output.js';
import { readStdinIfPiped } from '../util.js';

// Creative strategist through the api-creative edge function (same operations as
// /v1/creative and the MCP tools get_strategy_board, add_voc, upsert_angles, create_briefs…).
const FN = 'api-creative';
type Json = Record<string, any>;

const one = (s: unknown, n = 80) => String(s ?? '').replace(/\s+/g, ' ').slice(0, n);

/** Bulk input: --file <json>, or JSON piped in. Accepts an array or { key: [...] }. */
async function readItems(key: string, file?: string): Promise<unknown[]> {
  const raw = file ? readFileSync(file, 'utf8') : await readStdinIfPiped();
  if (!raw) fail(`Give the ${key} as JSON: --file <path>, or pipe it in`);
  let parsed: any;
  try { parsed = JSON.parse(raw as string); } catch { fail(`${file ?? 'stdin'} is not valid JSON`); }
  const items = Array.isArray(parsed) ? parsed : parsed?.[key];
  if (!Array.isArray(items)) fail(`Expected a JSON array or { "${key}": [...] }`);
  return items;
}

export function registerCreative(program: Command): void {
  const cr = program.command('creative').description('Creative strategist: customer words → angles → hooks → briefs → tests → learnings');

  cr.command('board')
    .description('The strategy at a glance (what a strategist session reads first)')
    .option('--json', 'Emit JSON')
    .action(async (opts: { json?: boolean }) => {
      const b = await fnRequest<Json>('GET', FN, { resource: 'board' });
      if (opts.json) return output(b, { json: true });
      const voc = Object.entries(b.voice_of_customer.counts).map(([k, n]) => `${n} ${k}`).join(', ');
      console.log(`Customer quotes: ${voc || 'none yet'}`);
      console.log(`Briefs: ${Object.entries(b.counts.briefs_by_status).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'} · open tests: ${b.counts.open_tests}\n`);
      if (b.angles.length) {
        output(b.angles.map((a: Json) => ({
          code: a.code, status: a.status, kind: a.kind, name: one(a.name, 40),
          hooks: a.hooks.length, briefs: a.live_briefs.length,
          lift: a.organic ? `${a.organic.avg_lift ?? '-'}${a.organic.confident ? '' : ' (low n)'}` : '',
        })));
      }
      if (b.recent_learnings.length) {
        console.log('\nRecent learnings:');
        for (const l of b.recent_learnings.slice(0, 5)) console.log(`- ${one(l.summary, 140)}`);
      }
      if (b.next_steps.length) {
        console.log('\nNext:');
        for (const s of b.next_steps) console.log(`- ${s}`);
      }
      console.log(`\n${b.app_url}`);
    });

  // --- voice of customer ---------------------------------------------------
  const voc = cr.command('voc').description('Voice of customer: verbatim quotes');
  voc.command('ls')
    .option('--kind <kind>', 'pain, desire, objection, trigger, phrase, proof, alternative')
    .option('--source <source>')
    .option('--query <words>')
    .option('--limit <n>', 'Max rows', '50')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'voc', kind: o.kind, source: o.source, query: o.query, limit: o.limit });
      if (o.json) return output(d, { json: true });
      output(d.snippets.map((s: Json) => ({ kind: s.kind, source: s.source, quote: one(s.quote, 100), id: s.id })));
    });
  voc.command('add')
    .description('One quote with --quote/--kind, or many as JSON (--file or stdin)')
    .option('--quote <text>')
    .option('--kind <kind>')
    .option('--source <source>', 'inbox, comment, review, call, survey, reddit, ad_comment, social, manual', 'manual')
    .option('--file <path>', 'JSON array of { quote, kind, source?, source_ref?, icp_id? }')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const snippets = o.quote ? [{ quote: o.quote, kind: o.kind, source: o.source }] : await readItems('snippets', o.file);
      output(await fnRequest('POST', FN, { resource: 'voc' }, { snippets }), { json: o.json });
    });
  voc.command('sources')
    .description('Replies not mined yet (read them, then `aca creative voc add`)')
    .option('--since <date>')
    .option('--limit <n>', 'Max messages', '60')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'voc-sources', since: o.since, limit: o.limit });
      if (o.json) return output(d, { json: true });
      console.log(`Since ${d.since} · ${d.messages.length} message(s) · mined_until ${d.mined_until}`);
      output(d.messages.map((m: Json) => ({ at: m.at.slice(0, 16).replace('T', ' '), channel: m.channel, text: one(m.text, 110), id: m.message_id })));
    });

  // --- angles and hooks ------------------------------------------------------
  const angles = cr.command('angles').description('Angles (A-001…) and their hooks');
  angles.command('ls')
    .option('--status <list>', 'hypothesis,testing,winner,loser,retired')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'angles', status: o.status });
      if (o.json) return output(d, { json: true });
      for (const a of d.angles) {
        console.log(`${a.code}  [${a.status}] ${a.kind}/${a.awareness}  ${a.name}\n      ${one(a.thesis, 140)}`);
        for (const h of a.hooks) console.log(`      ${h.code} (${h.hook_type}${h.status !== 'hypothesis' ? `, ${h.status}` : ''}): ${one(h.text, 110)}`);
      }
    });
  angles.command('upsert')
    .description('Create or update angles from JSON (--file or stdin). New angles need name, thesis, kind, evidence.')
    .option('--file <path>')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => output(await fnRequest('POST', FN, { resource: 'angles' }, { angles: await readItems('angles', o.file) }), { json: o.json }));
  angles.command('status')
    .description('Set an angle\'s status')
    .argument('<code>')
    .argument('<status>', 'hypothesis, testing, winner, loser, retired')
    .action(async (code: string, status: string) => output(await fnRequest('POST', FN, { resource: 'angles' }, { angles: [{ code, status }] })));

  const hooks = cr.command('hooks').description('Hooks (A-001-H1…)');
  hooks.command('add')
    .description('One hook with --angle/--text/--type, or many as JSON (--file or stdin)')
    .option('--angle <code>')
    .option('--text <text>')
    .option('--type <type>', 'question, stat, callout, contrarian, story, pattern_interrupt, demo, before_after, promise, curiosity')
    .option('--modality <m>', 'spoken, on_screen, caption, headline, visual')
    .option('--file <path>')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const items = o.text ? [{ angle: o.angle, text: o.text, hook_type: o.type, modality: o.modality }] : await readItems('hooks', o.file);
      output(await fnRequest('POST', FN, { resource: 'hooks' }, { hooks: items }), { json: o.json });
    });

  // --- briefs ------------------------------------------------------------------
  const briefs = cr.command('briefs').description('Briefs (B-0001…): one angle + one hook, organic or paid');
  briefs.command('ls')
    .option('--status <list>', 'draft,approved,in_production,live,done,killed')
    .option('--channel <channel>', 'organic or paid')
    .option('--angle <code>')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'briefs', status: o.status, channel: o.channel, angle: o.angle });
      if (o.json) return output(d, { json: true });
      output(d.briefs.map((b: Json) => ({
        code: b.code, status: b.status, channel: b.channel, platform: b.platform, format: b.format,
        angle: b.angle?.code, hook: b.hook?.code ?? '', posts: b.assets.length, ad_name: b.ad_name ?? '',
      })));
    });
  briefs.command('show')
    .argument('<code>')
    .option('--json', 'Emit JSON')
    .action(async (code: string, o: Json) => {
      const { brief: b, app_url } = await fnRequest<Json>('GET', FN, { resource: 'briefs', id: code });
      if (o.json) return output(b, { json: true });
      console.log(`${b.code} [${b.status}] ${b.channel} · ${b.platform} · ${b.format} · ${b.objective}`);
      console.log(`Angle ${b.angle.code}: ${b.angle.name}\n  ${b.angle.thesis}`);
      if (b.hook) console.log(`Hook ${b.hook.code}: ${b.hook.text}`);
      for (const beat of b.beats) console.log(`  ${beat.t ? `[${beat.t}] ` : ''}${beat.says ?? ''}${beat.shows ? `  (shows: ${beat.shows})` : ''}`);
      if (b.proof) console.log(`Proof: ${b.proof}`);
      if (b.cta) console.log(`CTA: ${b.cta}${b.destination_url ? ` → ${b.destination_url}` : ''}`);
      if (b.ad_name) console.log(`Ad name: ${b.ad_name}`);
      console.log(app_url);
    });
  briefs.command('new')
    .description('Create briefs from JSON (--file or stdin)')
    .option('--file <path>')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('POST', FN, { resource: 'briefs' }, { briefs: await readItems('briefs', o.file) });
      if (o.json) return output(d, { json: true });
      output(d.briefs.map((b: Json) => ({ code: b.code, channel: b.channel, platform: b.platform, format: b.format, angle: b.angle?.code, hook: b.hook?.code ?? '', ad_name: b.ad_name ?? '' })));
    });
  for (const [verb, status] of [['approve', 'approved'], ['kill', 'killed']] as const) {
    briefs.command(verb).argument('<code>').action(async (code: string) => output(await fnRequest('PATCH', FN, { resource: 'briefs', id: code }, { status })));
  }
  briefs.command('to-idea')
    .description('Turn an organic brief into a content idea (optionally into an autopilot pool)')
    .argument('<code>')
    .option('--autopilot <id>')
    .action(async (code: string, o: Json) => output(await fnRequest('POST', FN, { resource: 'briefs', id: code, action: 'to-idea' }, { autopilot_id: o.autopilot })));
  briefs.command('link')
    .description('Link a Scheduler post or an ad to a brief')
    .argument('<code>')
    .option('--post <id>', 'Scheduler post id')
    .option('--ad <id>', 'Ad id on the ad platform')
    .option('--ad-name <name>')
    .action(async (code: string, o: Json) => {
      if (!o.post && !o.ad) fail('Give --post <id> or --ad <id>');
      output(await fnRequest('POST', FN, { resource: 'briefs', id: code, action: 'link' }, { post_id: o.post, external_ad_id: o.ad, ad_name: o.adName }));
    });

  // --- tests and results ---------------------------------------------------------
  const tests = cr.command('tests').description('Creative tests (T-001…)');
  tests.command('ls')
    .option('--status <list>', 'planned,running,decided,inconclusive')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'tests', status: o.status });
      if (o.json) return output(d, { json: true });
      for (const t of d.tests) {
        console.log(`${t.code} [${t.status}] ${t.variable} · ${t.channel} · ${t.primary_metric}: ${one(t.hypothesis, 100)}`);
        for (const v of t.variants) console.log(`   ${v.code}${t.winner_brief_id === v.brief_id ? ' ★' : ''}  ${v.organic ? `${v.organic.posts} posts, lift ${v.organic.avg_lift ?? '-'}${v.organic.confident ? '' : ' (low n)'}` : 'no results yet'}`);
        if (t.decision) console.log(`   → ${t.decision}`);
      }
    });
  tests.command('new')
    .requiredOption('--hypothesis <text>')
    .requiredOption('--variable <v>', 'hook, angle, format, persona, offer, cta, visual')
    .option('--channel <channel>', 'organic or paid', 'organic')
    .option('--metric <metric>', 'engagement_lift, saves, comments, clicks, leads, hook_rate, hold_rate, ctr, cpa, roas')
    .option('--briefs <codes>', 'Comma list of brief codes (the variants)')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => output(await fnRequest('POST', FN, { resource: 'tests' }, {
      hypothesis: o.hypothesis, variable: o.variable, channel: o.channel, primary_metric: o.metric,
      briefs: o.briefs ? String(o.briefs).split(',').map((s) => s.trim()) : undefined,
    }), { json: o.json }));
  tests.command('decide')
    .argument('<code>')
    .requiredOption('--decision <text>', 'What we now believe, with the numbers')
    .option('--winner <brief>')
    .option('--inconclusive')
    .action(async (code: string, o: Json) => {
      if (!o.winner && !o.inconclusive) fail('Give --winner <brief code> or --inconclusive');
      output(await fnRequest('POST', FN, { resource: 'tests', id: code, action: 'decide' }, { winner: o.winner, inconclusive: !!o.inconclusive, decision: o.decision }));
    });

  cr.command('perf')
    .description('Organic results rolled up (lift = engagement rate / the account\'s usual)')
    .option('--by <group>', 'angle, hook, hook_type, angle_kind, awareness, format, platform, icp, brief', 'angle')
    .option('--days <n>', 'Window', '90')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'performance', group_by: o.by, days: o.days });
      if (o.json) return output(d, { json: true });
      output(d.rows.map((r: Json) => ({ [o.by]: r.group_key, label: one(r.label, 40), posts: r.posts, impressions: r.impressions, lift: r.avg_lift, best: r.best_lift, confident: r.confident ? 'yes' : 'no' })));
    });

  // --- research ----------------------------------------------------------------
  cr.command('trending')
    .description('Outlier posts in the niche (ratio = times their usual)')
    .option('--platform <p>')
    .option('--days <n>', 'Window', '30')
    .option('--limit <n>', 'Max rows', '25')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'trending', platform: o.platform, days: o.days, limit: o.limit });
      if (o.json) return output(d, { json: true });
      output(d.posts.map((p: Json) => ({ ratio: `${p.ratio.toFixed(1)}x`, platform: p.platform, author: p.author ?? '', title: one(p.title, 60), formula: one(p.formula, 40), id: p.id })));
    });
  cr.command('teardown').argument('<id>').option('--json', 'Emit JSON')
    .action(async (id: string, o: Json) => output(await fnRequest('GET', FN, { resource: 'trending', id }), { json: o.json ?? true }));
  cr.command('pulse')
    .description('What the niche is talking about now')
    .option('--days <n>', 'Window', '7')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'pulse', days: o.days });
      if (o.json) return output(d, { json: true });
      output(d.stories.map((s: Json) => ({ fit: s.fit_score ?? '', headline: one(s.headline, 60), angle: one(s.angle, 70), id: s.id })));
    });
}

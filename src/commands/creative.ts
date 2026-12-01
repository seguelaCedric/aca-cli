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
    .description('Results rolled up. Organic: lift = engagement rate / the account\'s usual. Paid (Meta): hook/hold rate, CTR, CPA, ROAS')
    .option('--by <group>', 'angle, hook, hook_type, angle_kind, awareness, format, platform, icp, brief', 'angle')
    .option('--channel <c>', 'organic or paid', 'organic')
    .option('--days <n>', 'Window (default 90 organic, 30 paid)')
    .option('--event <e>', 'Paid conversion: auto, purchase, lead, complete_registration')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'performance', group_by: o.by, days: o.days, channel: o.channel, event: o.event });
      if (o.json) return output(d, { json: true });
      if (d.note) console.error(d.note);
      if (o.channel === 'paid') {
        return output(d.rows.map((r: Json) => ({
          [o.by]: r.group_key, label: one(r.label, 30), ads: r.ads, impressions: r.impressions, spend: `${r.spend} ${r.currency ?? ''}`.trim(),
          hook: r.hook_rate === null ? '' : `${r.hook_rate}%`, hold: r.hold_rate === null ? '' : `${r.hold_rate}%`, ctr: r.ctr === null ? '' : `${r.ctr}%`,
          [r.event ?? 'conv']: r.conversions, cpa: r.cpa ?? '', roas: r.roas ?? '', confident: r.confident ? 'yes' : 'no',
        })));
      }
      output(d.rows.map((r: Json) => ({ [o.by]: r.group_key, label: one(r.label, 40), posts: r.posts, impressions: r.impressions, lift: r.avg_lift, best: r.best_lift, confident: r.confident ? 'yes' : 'no' })));
    });

  // --- research: competitor ads and reviews (Apify, quote first) -------------------------
  const rs = cr.command('research').description('Competitor ads and reviews via Apify: quote first, nothing runs until you confirm');
  rs.command('quote')
    .description('Quote a scrape (nothing runs, nothing is charged)')
    .requiredOption('--source <s>', 'meta_ad_library, trustpilot, g2 or google_maps')
    .option('--competitor <c>', 'Competitor id, name or domain (omit for your own reviews)')
    .option('--target <t>', 'Facebook page URL or brand / domain / G2 slug / Google Maps place URL (remembered after a run)')
    .option('--max <n>', 'Max ads or reviews')
    .option('--focus <f>', 'Reviews: complaints (1-3 stars), praise or all')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('POST', FN, { resource: 'scrapes' }, { source: o.source, competitor: o.competitor, target: o.target, max_items: o.max ? Number(o.max) : undefined, focus: o.focus });
      if (o.json) return output(d, { json: true });
      console.log(`${d.what}\nQuote: $${d.quote_usd} (${d.price})\n\nRun it: aca creative research confirm ${d.scrape.id}`);
    });
  rs.command('confirm').argument('<id>').description('Start a quoted scrape, capped at its quote')
    .action(async (id: string) => {
      const d = await fnRequest<Json>('POST', FN, { resource: 'scrapes', id, action: 'confirm' }, {});
      console.log(`Running (${d.scrape.source}, up to $${d.scrape.quote_usd}). Check with: aca creative research ls`);
    });
  rs.command('cancel').argument('<id>').action(async (id: string) => output(await fnRequest('POST', FN, { resource: 'scrapes', id, action: 'cancel' }, {}), { json: true }));
  rs.command('ls').description('Recent scrapes with quote and real cost').option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'scrapes' });
      if (o.json) return output(d, { json: true });
      output(d.scrapes.map((s: Json) => ({ id: s.id, source: s.source, whose: s.whose === 'own' ? 'us' : one(s.target_label, 20), status: s.status, items: s.items_ingested, quote: `$${s.quote_usd}`, spent: s.cost_usd === null ? '' : `$${s.cost_usd}` })));
    });
  cr.command('competitor-ads')
    .description('Competitor ads, longest-running first (proven = ran 90+ days)')
    .option('--competitor <c>')
    .option('--proven', 'Only ads that ran 90+ days')
    .option('--limit <n>', 'Max rows', '40')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'competitor-ads', competitor: o.competitor, proven: o.proven ? 'true' : undefined, limit: o.limit });
      if (o.json) return output(d, { json: true });
      output(d.ads.map((a: Json) => ({ id: a.id, competitor: one(a.competitor, 18), days: a.days_running ?? '', proven: a.proven ? 'yes' : '', live: a.is_active ? 'yes' : '', format: a.display_format ?? '', copy: one(a.title ?? a.body, 70) })));
      console.error(`\n${d.proven} proven of ${d.total}.`);
    });
  cr.command('reviews')
    .description("Scraped reviews (ours and competitors')")
    .option('--whose <w>', 'own or competitor')
    .option('--unmined', 'Only reviews no quotes were pulled from')
    .option('--limit <n>', 'Max rows', '50')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'reviews', whose: o.whose, unmined: o.unmined ? 'true' : undefined, limit: o.limit });
      if (o.json) return output(d, { json: true });
      output(d.reviews.map((r: Json) => ({ platform: r.platform, about: r.whose === 'own' ? 'us' : one(r.subject, 16), rating: r.rating ?? '', review: one(r.body, 90) })));
      console.error(`\n${d.unmined} not mined yet. Pull quotes: aca creative generate --mode voc`);
    });

  // --- generation in ACA + concepts -------------------------------------------------
  cr.command('generate')
    .description('Have the strategist write ideas in ACA (your OpenRouter key): angles (default), hooks, concepts, a brief, formats, or episodes of a format')
    .option('--mode <m>', 'angles, hooks, concepts, brief, voc (pull verbatim quotes), formats (spot reusable formats) or apply (a format on angles)', 'angles')
    .option('--count <n>', 'How many (angles 1-6, hooks 1-10, concepts 1-6)')
    .option('--focus <text>', 'What to work on ("angles for agency owners who burned their domains")')
    .option('--angle <code>', 'Angle (hooks, concepts, brief)')
    .option('--concept <code>', 'Concept to brief (A-003-C1)')
    .option('--hook <code>', 'Opening hook for the brief (A-003-H2)')
    .option('--platform <p>', 'Brief platform (linkedin, instagram, meta_ads, ...)')
    .option('--format <code>', 'Format to apply (F-001), with --mode apply')
    .option('--angles <codes>', 'Angles for --mode apply (A-001,A-003); default: up to 3 without an episode yet')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('POST', FN, { resource: 'generate' }, {
        mode: o.mode, count: o.count ? Number(o.count) : undefined, focus: o.focus, angle: o.angle, concept: o.concept, hook: o.hook,
        creative_format: o.format, angles: o.angles ? String(o.angles).split(',') : undefined,
        platform: o.platform, channel: o.platform ? (/_ads$/.test(o.platform) ? 'paid' : 'organic') : undefined,
      });
      if (o.json) return output(d, { json: true });
      if (d.angles) {
        if (d.summary) console.log(d.summary + '\n');
        output(d.angles.map((a: Json) => ({ angle: a.code, name: one(a.name, 60), hooks: a.hooks, concepts: a.concepts })));
        if (d.dropped_without_evidence) console.error(`${d.dropped_without_evidence} dropped: no evidence in your material.`);
      } else if (d.mode === 'voc') {
        console.log(`${d.added} new quotes from ${d.read.reviews} reviews and ${d.read.replies} replies${d.rejected_not_verbatim ? ` (${d.rejected_not_verbatim} left out: not word for word)` : ''}.`);
      } else if (d.mode === 'formats') {
        if (d.summary) console.log(d.summary + '\n');
        output(d.formats.map((f: Json) => ({ format: f.code, kind: f.kind, status: f.status, name: one(f.name, 60) })));
        if (d.dropped_without_proof) console.error(`${d.dropped_without_proof} left out: not enough proof it is a format.`);
        console.error('\nApply one: aca creative generate --mode apply --format F-001');
      } else if (d.brief) {
        console.log(`${d.brief.code} drafted (${d.brief.channel}/${d.brief.platform}). aca creative briefs show ${d.brief.code}`);
      } else {
        output((d.hooks ?? d.concepts ?? []).map((x: Json) => ({ code: x.code, text: one(x.text ?? x.title, 90) })));
      }
    });
  cr.command('concepts')
    .description('Concepts (the producible idea under an angle)')
    .option('--angle <code>')
    .option('--status <s>', 'idea, approved, briefed, retired (comma-separated)')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'concepts', angle: o.angle, status: o.status });
      if (o.json) return output(d, { json: true });
      output(d.concepts.map((c: Json) => ({ code: c.code, format: c.format ?? '', status: c.status, title: one(c.title, 50), premise: one(c.premise, 70) })));
    });

  // --- formats: reusable vehicles above concepts -------------------------------------
  const fm = cr.command('formats').description('Reusable formats (F-001): a recurring cast, a series, a template, a trend mechanic');
  fm.command('ls', { isDefault: true }).description('Formats with their scoreboard (hit rate, trend)')
    .option('--status <s>', 'spotted, trial, proven, worn_out, retired (comma-separated)')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'formats', status: o.status });
      if (o.json) return output(d, { json: true });
      output(d.formats.map((f: Json) => {
        const s = f.scoreboard ?? {};
        return {
          code: f.code, kind: f.kind, status: f.status, name: one(f.name, 40),
          angles: s.angles ?? 0, episodes: s.concepts ?? 0,
          hit_rate: s.organic ? `${s.organic.hit_rate}% of ${s.organic.briefs_with_results}` : '',
          trend: s.organic?.trend ?? '', spend: s.paid ? `${s.paid.spend} ${s.paid.currency ?? ''}`.trim() : '',
        };
      }));
    });
  fm.command('show <code>').description('One format: mechanic, rules, cast, episodes, scoreboard')
    .action(async (code: string) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'formats' });
      const f = d.formats.find((x: Json) => x.code === code.toUpperCase() || x.id === code);
      if (!f) throw new Error(`No format ${code}`);
      const c = await fnRequest<Json>('GET', FN, { resource: 'concepts', creative_format: f.code });
      console.log(`${f.code} ${f.name} (${f.kind}, ${f.status})\n\nMechanic: ${f.mechanic}`);
      if (f.rules) console.log(`Rules: ${f.rules}`);
      if (f.example) console.log(`Example: ${f.example}`);
      if (f.cast?.length) console.log(`Cast: ${f.cast.map((x: Json) => x.name ?? x.id).join(', ')}`);
      if (f.blueprint) console.log(`Blueprint: ${f.blueprint.name ?? f.blueprint.id}`);
      const s = f.scoreboard;
      if (s?.organic) console.log(`\nOrganic: ${s.organic.hit_rate}% hit rate over ${s.organic.briefs_with_results} briefs, avg lift ${s.organic.avg_lift}x${s.organic.trend ? `, ${s.organic.trend}` : ''}`);
      if (s?.paid) console.log(`Paid: ${s.paid.spend} ${s.paid.currency ?? ''} spent, hook rate ${s.paid.hook_rate ?? '-'}%`);
      console.log(`\nEpisodes (${c.concepts.length}):`);
      for (const e of c.concepts) console.log(`  ${e.code}  ${one(e.title, 70)}  [${e.status}]`);
    });
  fm.command('add').description('Create a format: name, mechanic and where it was seen working')
    .requiredOption('--name <name>')
    .requiredOption('--mechanic <text>', 'The one rule every episode follows')
    .option('--kind <k>', 'character, series, template or trend', 'template')
    .option('--rules <text>')
    .option('--example <text>', 'One episode for us')
    .option('--medium <m>', 'short_video, carousel, ugc, ...')
    .option('--evidence <ids>', 'Trending post ids (research_content) that show it, comma-separated')
    .option('--from-concept <code>', 'Promote our own winning concept (A-003-C2)')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('POST', FN, { resource: 'formats' }, { formats: [{
        name: o.name, mechanic: o.mechanic, kind: o.kind, rules: o.rules, example: o.example, medium: o.medium,
        evidence: o.evidence ? String(o.evidence).split(',').map((id: string) => ({ type: 'research_content', id: id.trim() })) : undefined,
        from_concept: o.fromConcept,
      }] });
      const f = d.formats[0];
      console.log(`${f.code} ${f.name} (${f.status}). Apply it: aca creative generate --mode apply --format ${f.code}`);
    });
  fm.command('set <code>').description('Change a format: status, rules, mechanic')
    .option('--status <s>', 'spotted, trial, proven, worn_out, retired')
    .option('--rules <text>')
    .option('--mechanic <text>')
    .action(async (code: string, o: Json) => {
      const d = await fnRequest<Json>('POST', FN, { resource: 'formats' }, { formats: [{ code, status: o.status, rules: o.rules, mechanic: o.mechanic }] });
      console.log(`${d.formats[0].code} is ${d.formats[0].status}.`);
    });

  // --- paid: Meta Ads (read-only) --------------------------------------------------
  const ads = cr.command('ads').description('Meta Ads, read-only: connect, choose ad accounts, see ads and link them to briefs');
  ads.command('status').description('Connection, ad accounts and setup steps').option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'ad-connection' });
      if (o.json) return output(d, { json: true });
      if (!d.connected) {
        console.log('Meta Ads is not connected.\n');
        console.log(`Token (recommended): ${d.setup.token}\n  then: aca creative ads connect < token.txt\n`);
        console.log(`OAuth: ${d.setup.oauth}\n  then: aca creative ads oauth --app-id <id> --app-secret <secret>`);
        return;
      }
      const c = d.connection;
      console.log(`Meta Ads: ${c.status} via ${c.auth_method}${c.user ? ` as ${c.user}` : ''}; last sync ${c.last_synced_at ?? 'never'}${c.token_expires_at ? `; token expires ${c.token_expires_at}` : ''}${c.last_error ? `\nLast error: ${c.last_error}` : ''}`);
      output(d.accounts.map((a: Json) => ({ account: a.external_id, name: one(a.name, 40), currency: a.currency, enabled: a.enabled ? 'yes' : 'no', last_sync: a.last_synced_at ?? '', error: one(a.sync_error, 60) })));
    });
  ads.command('connect')
    .description('Connect with a System User token (ads_read). Pass it on stdin so it stays out of your shell history')
    .option('--accounts <ids>', 'Ad accounts to enable (act_… comma-separated); default: the only one, or none')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const token = ((await readStdinIfPiped()) ?? '').trim();
      if (!token) fail('Pipe the token on stdin: aca creative ads connect < token.txt');
      const d = await fnRequest<Json>('POST', FN, { resource: 'ad-connection' }, { method: 'token', token, ad_account_ids: o.accounts ? String(o.accounts).split(',') : undefined });
      if (o.json) return output(d, { json: true });
      console.log(`Connected as ${d.connection.user}. Ad accounts:`);
      output(d.accounts.map((a: Json) => ({ account: a.external_id, name: one(a.name, 40), enabled: a.enabled ? 'yes' : 'no' })));
      if (!d.accounts.some((a: Json) => a.enabled)) console.log('\nEnable the ones to sync: aca creative ads accounts --enable act_…');
    });
  ads.command('oauth')
    .description('Connect through your own Meta app: prints the Facebook login URL to open')
    .requiredOption('--app-id <id>', 'Meta App ID')
    .option('--app-secret <secret>', 'Meta App secret (only needed the first time)')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('POST', FN, { resource: 'ad-connection' }, { method: 'oauth', app_id: o.appId, app_secret: o.appSecret });
      console.log(`Valid OAuth Redirect URI for your Meta app: ${d.redirect_uri}\n\nOpen to connect:\n${d.url}`);
    });
  ads.command('accounts')
    .description('Choose which ad accounts sync')
    .option('--enable <ids>', 'act_… comma-separated')
    .option('--disable <ids>', 'act_… comma-separated')
    .option('--refresh', 'Re-read the accounts the token can see')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('POST', FN, { resource: 'ad-accounts' }, { enabled: o.enable ? String(o.enable).split(',') : undefined, disabled: o.disable ? String(o.disable).split(',') : undefined, refresh: !!o.refresh });
      output(d.accounts.map((a: Json) => ({ account: a.external_id, name: one(a.name, 40), enabled: a.enabled ? 'yes' : 'no' })));
    });
  ads.command('ls')
    .description('Ads with spend in the window, their brief (if linked), hook rate and CTR')
    .option('--unlinked', 'Only ads not linked to a brief')
    .option('--days <n>', 'Window', '30')
    .option('--limit <n>', 'Max rows', '100')
    .option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('GET', FN, { resource: 'ads', unlinked: o.unlinked ? 'true' : undefined, days: o.days, limit: o.limit });
      if (o.json) return output(d, { json: true });
      output(d.ads.map((a: Json) => ({ ad_id: a.ad_id, name: one(a.name, 40), status: a.status ?? '', brief: a.brief ?? '-', impressions: a.impressions, spend: a.spend, hook: a.hook_rate === null ? '' : `${a.hook_rate}%`, ctr: a.ctr === null ? '' : `${a.ctr}%` })));
      if (d.unlinked) console.error(`\n${d.unlinked} unlinked. ${d.how_to_link}`);
    });
  ads.command('link').argument('<adId>', 'Meta ad id').requiredOption('--brief <code>', 'Paid brief (B-0012)')
    .description('Link an ad to a paid brief by hand')
    .action(async (adId: string, o: Json) => output(await fnRequest('POST', FN, { resource: 'ads', id: adId, action: 'link' }, { brief: o.brief }), { json: true }));
  ads.command('sync').description('Sync now (it also runs every 6 hours)').option('--json', 'Emit JSON')
    .action(async (o: Json) => {
      const d = await fnRequest<Json>('POST', FN, { resource: 'ads-sync' }, {});
      if (o.json) return output(d, { json: true });
      if (d.note) console.log(d.note);
      output((d.synced ?? []).map((s: Json) => ({ account: s.account, ads: s.ads ?? '', days: s.days ?? '', linked: s.newly_linked ?? '', error: one(s.error, 80) })));
    });
  ads.command('disconnect').description('Forget the Meta connection, its ad accounts, ads and metrics')
    .action(async () => output(await fnRequest('DELETE', FN, { resource: 'ad-connection' }), { json: true }));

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

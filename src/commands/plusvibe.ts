import type { Command } from 'commander';
import { invokeFn } from '../api.js';
import { output, fail } from '../output.js';

interface Connection {
  id: string;
  name: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  replySync: boolean;
  lastWebhookAt: string | null;
  lastAlert: { alert?: string } | null;
  error: string | null;
}

const csv = (v?: string) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
const pct = (v: unknown) => (typeof v === 'number' ? `${Math.round(v * 10) / 10}%` : '');

type Common = { connection?: string; json?: boolean };

function common(cmd: Command): Command {
  return cmd
    .option('--connection <id>', 'PlusVibe connection id (needed only with several; see `aca plusvibe ls`)')
    .option('--json', 'Emit JSON');
}

// Without --connection the server uses the organization's only PlusVibe connection.
export function registerPlusVibe(program: Command): void {
  const pv = program.command('plusvibe').description('PlusVibe: campaigns, lead pushes, sending accounts');

  common(pv.command('ls').description('List PlusVibe connections in the active organization (one per workspace)')).action(async (opts: Common) => {
    const { connections: list } = await invokeFn<{ connections: Connection[] }>('plusvibe-campaigns', { action: 'connections' });
    if (opts.json) return output(list, { json: true });
    output(
      list.map((c) => ({
        id: c.id,
        workspace: c.workspaceName ?? c.workspaceId ?? '(none, reconnect)',
        reply_sync: c.replySync ? 'on' : 'off',
        last_webhook: c.lastWebhookAt ? new Date(c.lastWebhookAt).toLocaleString() : '',
        alert: c.error || c.lastAlert?.alert || '',
      })),
    );
  });

  common(pv.command('campaigns').description('List PlusVibe campaigns with stats')).action(async (opts: Common) => {
    const connectionId = opts.connection;
    const res = await invokeFn<{ campaigns: Array<Record<string, any>> }>('plusvibe-campaigns', { action: 'list', connectionId });
    if (opts.json) return output(res.campaigns, { json: true });
    output(
      res.campaigns.map((c) => ({
        id: c.id,
        name: c.name,
        status: c.status,
        leads: c.stats?.leads ?? '',
        sent: c.stats?.sent ?? '',
        replied: c.stats?.replied ?? '',
        positive: c.stats?.positive ?? '',
        bounced: c.stats?.bounced ?? '',
        sequence: c.linkedSequence?.name ?? '',
      })),
    );
  });

  common(
    pv
      .command('create')
      .description('Create a PlusVibe campaign from an ACA email sequence (paused unless --launch)')
      .requiredOption('-s, --sequence <id>', 'ACA email sequence id')
      .option('-n, --name <name>', 'Campaign name (defaults to the sequence name)')
      .option('--accounts <ids>', 'PlusVibe sending account ids, comma-separated (see `aca plusvibe mailboxes`)')
      .option('--launch', 'Launch right away')
      .option('--preview', 'Only show the translated steps and warnings; create nothing'),
  ).action(async (opts: Common & { sequence: string; name?: string; accounts?: string; launch?: boolean; preview?: boolean }) => {
    const connectionId = opts.connection;
    if (opts.preview) {
      const res = await invokeFn('plusvibe-campaigns', { action: 'preview_sequence', connectionId, sequenceId: opts.sequence });
      return output(res, { json: true });
    }
    const res = await invokeFn<{ campaignId: string; name: string; steps: number; warnings: string[]; launched: boolean; launchError: string | null }>(
      'plusvibe-campaigns',
      { action: 'create_from_sequence', connectionId, sequenceId: opts.sequence, name: opts.name, emailAccountIds: csv(opts.accounts), launch: !!opts.launch },
    );
    if (opts.json) return output(res, { json: true });
    console.log(`Created "${res.name}" (${res.campaignId}), ${res.steps} step(s), ${res.launched ? 'launched' : 'paused'}.`);
    if (res.launchError) console.log(`Launch failed: ${res.launchError}`);
    for (const w of res.warnings ?? []) console.log(`  note: ${w}`);
  });

  for (const [name, description] of [
    ['launch', 'Launch a PlusVibe campaign'],
    ['pause', 'Pause a PlusVibe campaign'],
    ['archive', 'Archive a PlusVibe campaign'],
    ['sync', 'Re-sync a campaign\'s steps from the ACA sequence it was built from'],
  ] as const) {
    common(pv.command(name).description(description).argument('<campaignId>')).action(async (campaignId: string, opts: Common) => {
      const connectionId = opts.connection;
      const res = await invokeFn<{ warnings?: string[]; steps?: number }>('plusvibe-campaigns', {
        action: name === 'sync' ? 'sync_sequence' : name,
        connectionId,
        campaignId,
      });
      if (opts.json) return output(res, { json: true });
      console.log(name === 'sync' ? `Synced ${res.steps ?? ''} step(s).` : `Campaign ${campaignId}: ${name} done.`);
      for (const w of res.warnings ?? []) console.log(`  note: ${w}`);
    });
  }

  common(
    pv.command('rename').description('Rename a PlusVibe campaign').argument('<campaignId>').requiredOption('-n, --name <name>', 'New name'),
  ).action(async (campaignId: string, opts: Common & { name: string }) => {
    const connectionId = opts.connection;
    const res = await invokeFn('plusvibe-campaigns', { action: 'rename', connectionId, campaignId, name: opts.name });
    if (opts.json) return output(res, { json: true });
    console.log(`Renamed to "${opts.name}".`);
  });

  common(
    pv
      .command('push')
      .description('Add ACA contacts to a PlusVibe campaign (max 1000 per call)')
      .requiredOption('-c, --campaign <id>', 'PlusVibe campaign id (see `aca plusvibe campaigns`)')
      .option('--contacts <ids>', 'ACA contact ids, comma-separated')
      .option('-l, --list <id>', 'ACA lead list id (every member)')
      .option('--skip-existing', 'Skip leads already anywhere in the PlusVibe workspace'),
  ).action(async (opts: Common & { campaign: string; contacts?: string; list?: string; skipExisting?: boolean }) => {
    const contactIds = csv(opts.contacts);
    if (!contactIds?.length && !opts.list) fail('Pass --contacts <ids> or --list <id>.');
    const connectionId = opts.connection;
    const res = await invokeFn<Record<string, unknown>>('push-to-plusvibe', {
      connectionId,
      campaignId: opts.campaign,
      contactIds,
      listId: opts.list,
      skipIfInWorkspace: !!opts.skipExisting,
    });
    if (opts.json) return output(res, { json: true });
    output({
      pushed: res.pushed,
      already_in_campaign: res.alreadyInCampaign,
      duplicates: res.duplicates,
      invalid: res.invalid,
      skipped_by_plusvibe: res.skipped,
      not_sendable_in_aca: res.notSendable ?? 0,
      remaining_in_plan: res.remainingInPlan ?? '',
    });
  });

  common(
    pv.command('mailboxes').description('PlusVibe sending accounts with warmup and sending stats').option('--days <n>', 'Stats window, 1-90', '14'),
  ).action(async (opts: Common & { days: string }) => {
    const connectionId = opts.connection;
    const res = await invokeFn<{ accounts: Array<Record<string, any>> }>('plusvibe-mailboxes', { action: 'list', connectionId, days: Number(opts.days) || 14 });
    if (opts.json) return output(res.accounts, { json: true });
    output(
      res.accounts.map((a) => ({
        id: a.id,
        email: a.email,
        status: a.status ?? '',
        warmup: a.warmupStatus ?? '',
        inbox: pct(a.warmup?.inboxPercent),
        spam: pct(a.warmup?.spamPercent),
        sent: a.sending?.sent ?? '',
        reply: pct(a.sending?.replyRate),
        bounce: pct(a.sending?.bounceRate),
        aca: a.acaMailbox ? 'yes' : '',
      })),
    );
  });

  common(
    pv
      .command('warmup')
      .description('Turn PlusVibe warmup on or off')
      .argument('<state>', 'on or off')
      .argument('<accountIds>', 'PlusVibe account ids, comma-separated'),
  ).action(async (state: string, accountIds: string, opts: Common) => {
    if (state !== 'on' && state !== 'off') fail('State must be on or off.');
    const connectionId = opts.connection;
    const res = await invokeFn<{ updated: number }>('plusvibe-mailboxes', { action: 'warmup', connectionId, accountIds: csv(accountIds), enable: state === 'on' });
    if (opts.json) return output(res, { json: true });
    console.log(`Warmup ${state} for ${res.updated} account(s).`);
  });

  common(
    pv
      .command('add-mailboxes')
      .description('Send ACA mailboxes (their SMTP/IMAP logins) to PlusVibe as sending accounts')
      .requiredOption('-m, --mailboxes <ids>', 'ACA mailbox ids, comma-separated')
      .option('--warmup', 'Turn on PlusVibe warmup with ramp-up')
      .option('--warmup-limit <n>', 'Warmup emails per day to start with', '20')
      .option('--daily-limit <n>', 'Campaign daily limit (defaults to the ACA mailbox limit)'),
  ).action(async (opts: Common & { mailboxes: string; warmup?: boolean; warmupLimit: string; dailyLimit?: string }) => {
    const connectionId = opts.connection;
    const res = await invokeFn<{ submitted: number; skipped: Array<{ email: string; reason: string }>; notFound: number }>('plusvibe-mailboxes', {
      action: 'push',
      connectionId,
      mailboxIds: csv(opts.mailboxes),
      enableWarmup: !!opts.warmup,
      warmupDailyLimit: Number(opts.warmupLimit) || undefined,
      dailyLimit: Number(opts.dailyLimit) || undefined,
    });
    if (opts.json) return output(res, { json: true });
    console.log(`Sent ${res.submitted} mailbox(es) to PlusVibe. PlusVibe adds them in the background and emails the results to the account owner.`);
    for (const s of res.skipped) console.log(`  skipped ${s.email}: ${s.reason}`);
    if (res.notFound) console.log(`  ${res.notFound} id(s) not found in this organization`);
  });
}

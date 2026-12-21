import { readFile } from 'node:fs/promises';
import type { Command } from 'commander';
import { invokeFn } from '../api.js';
import { readConfig } from '../config.js';
import { output } from '../output.js';

export function registerLeadMagnets(program: Command): void {
  const cmd = program.command('lead-magnets').description('Operate ACA lead magnets');
  cmd.command('test-one')
    .description('Preview, send or check one opt-in LinkedIn resource test without restarting any workflow')
    .requiredOption('--workflow <uuid>', 'Existing ACA lead magnet workflow')
    .requiredOption('--lead <uuid>', 'Exactly one captured LinkedIn lead')
    .option('--organization <uuid>', 'Override the active ACA organization')
    .option('--message-file <file>', 'Approved UTF-8 DM, with optional {first name}')
    .option('--send', 'Queue the single previewed DM; never changes the workflow')
    .option('--confirm-lead <uuid>', 'Repeat the exact lead ID when sending')
    .option('--status', 'Read the status of the one-person test')
    .option('--json', 'Emit JSON')
    .action(async (opts: { workflow: string; lead: string; organization?: string; messageFile?: string;
      send?: boolean; confirmLead?: string; status?: boolean; json?: boolean }) => {
      const org = opts.organization || readConfig().active_org_id;
      if (!org) throw new Error('No active organization. Run aca org switch or pass --organization.');
      if (opts.status && (opts.send || opts.messageFile || opts.confirmLead)) throw new Error('--status is read-only and cannot be combined with send options.');
      if (!opts.status && !opts.messageFile) throw new Error('Provide --message-file to preview or send.');
      if (opts.send && opts.confirmLead !== opts.lead) throw new Error('Pass --confirm-lead matching --lead for a live test.');
      if (!opts.send && opts.confirmLead) throw new Error('--confirm-lead only applies with --send.');
      const message = opts.messageFile ? await readFile(opts.messageFile, 'utf8') : undefined;
      if (message !== undefined && message.length > 2000) throw new Error('The message file is too long.');
      const result = await invokeFn('workflow-runner', {
        action: opts.status ? 'lead_magnet_test_status' : opts.send ? 'lead_magnet_test_send' : 'lead_magnet_test_preview',
        organization_id: org, workflow_id: opts.workflow, lead_id: opts.lead, confirm_lead_id: opts.confirmLead, message,
      });
      output(result, { json: opts.json });
    });
}

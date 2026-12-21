#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { registerAuth } from './commands/auth.js';
import { registerOrg } from './commands/org.js';
import { registerEnroll } from './commands/enroll.js';
import { registerLists } from './commands/lists.js';
import { registerTables } from './commands/tables.js';
import { registerLeads } from './commands/leads.js';
import { registerInbox } from './commands/inbox.js';
import { registerLeadMagnets } from './commands/lead-magnets.js';
import { registerReply } from './commands/reply.js';
import { registerScheduled } from './commands/scheduled.js';
import { registerCampaign } from './commands/campaign.js';
import { registerSequence } from './commands/sequence.js';
import { registerContact } from './commands/contact.js';
import { registerSignals } from './commands/signals.js';
import { registerAutopilot } from './commands/autopilot.js';
import { registerMessaging } from './commands/messaging.js';
import { registerScheduler } from './commands/scheduler.js';
import { registerPlusVibe } from './commands/plusvibe.js';
import { registerFormats, registerSlots } from './commands/slots.js';
import { registerMedia, registerWork } from './commands/work.js';
import { registerWorkWatch } from './commands/work-watch.js';
import { registerCarousel } from './commands/carousel.js';
import { registerContext } from './commands/context.js';
import { registerCreative } from './commands/creative.js';
import { registerConfig } from './commands/config.js';
import { registerCompletion } from './commands/completion.js';
import { maybeCheckForUpdate } from './update-check.js';

// Read from package.json rather than hardcoding — a hardcoded copy has
// drifted from the real version at least once before (see CHANGELOG 0.4.0).
const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, '../package.json'), 'utf8')) as { version: string };
const VERSION = pkg.version;

const program = new Command();
program
  .name('aca')
  .description('Command-line interface for ACA — outreach, inbox, campaigns from your terminal.')
  .version(VERSION);

registerAuth(program);
registerOrg(program);
registerEnroll(program);
registerLists(program);
registerTables(program);
registerLeads(program);
registerInbox(program);
registerLeadMagnets(program);
registerReply(program);
registerScheduled(program);
registerCampaign(program);
registerSequence(program);
registerContact(program);
registerSignals(program);
registerAutopilot(program);
registerMessaging(program);
registerScheduler(program);
registerPlusVibe(program);
registerFormats(program);
registerSlots(program);
registerWork(program);
registerWorkWatch(program);
registerMedia(program);
registerCarousel(program);
registerContext(program);
registerCreative(program);
registerConfig(program);
registerCompletion(program);

async function main(): Promise<void> {
  // Fire-and-forget update check (best-effort, ≤1.5s timeout).
  void maybeCheckForUpdate(VERSION);

  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    const e = err as { message?: string; stack?: string } | undefined;
    process.stderr.write(`error: ${e?.message ?? String(err)}\n`);
    process.exit(1);
  }
}

void main();

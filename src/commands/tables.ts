import { readFile } from 'node:fs/promises';
import type { Command } from 'commander';
import { fnRequest } from '../api.js';
import { output } from '../output.js';
import { readStdinIfPiped } from '../util.js';

const FN = 'api-tables';

interface TablesPage {
  data: Array<Record<string, unknown>>;
  next_cursor: string | null;
  has_more: boolean;
}

interface OutputOptions {
  json?: boolean;
}

interface FileOptions extends OutputOptions {
  file?: string;
}

async function readColumnInput(file?: string): Promise<Record<string, unknown>> {
  const path = file === '-' ? undefined : file;
  const raw = path ? await readFile(path, 'utf8') : await readStdinIfPiped();
  if (!raw) throw new Error('Provide a column JSON object with --file <path> or pipe it in.');
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${path ?? 'stdin'} is not valid JSON.`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a column JSON object.');
  }
  return value as Record<string, unknown>;
}

export function registerTables(program: Command): void {
  const tables = program.command('tables').description('List tables and manage their columns');

  tables
    .command('ls')
    .description('List tables in the current workspace')
    .option('--limit <n>', 'Max tables per page', '50')
    .option('--cursor <cursor>', 'Continue from the previous page')
    .option('--json', 'Emit JSON')
    .action(async (opts: { limit: string; cursor?: string; json?: boolean }) => {
      const page = await fnRequest<TablesPage>('GET', FN, { limit: opts.limit, cursor: opts.cursor });
      if (opts.json) return output(page, { json: true });
      output(page.data);
      if (page.next_cursor) console.log(`Next page: aca tables ls --cursor ${page.next_cursor}`);
    });

  const columns = tables.command('columns').description('List, inspect, create, and update table columns');

  columns
    .command('ls <table-id>')
    .description('List a table’s columns in display order')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: OutputOptions) => {
      output(await fnRequest('GET', FN, { table_id: tableId }), opts);
    });

  columns
    .command('show <table-id> <column-id>')
    .description('Show a column and its full configuration')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, columnId: string, opts: OutputOptions) => {
      output(await fnRequest('GET', FN, { table_id: tableId, column_id: columnId }), opts);
    });

  columns
    .command('create <table-id>')
    .description('Create a column from a JSON object with name, type, and optional configuration')
    .option('--file <path>', 'Column JSON file. Use - for stdin.')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: FileOptions) => {
      const body = await readColumnInput(opts.file);
      output(await fnRequest('POST', FN, { table_id: tableId }, body), opts);
    });

  columns
    .command('update <table-id> <column-id>')
    .description('Patch a column’s name, configuration, visibility, width, or position')
    .option('--file <path>', 'Column JSON patch. Use - for stdin.')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, columnId: string, opts: FileOptions) => {
      const body = await readColumnInput(opts.file);
      output(await fnRequest('PATCH', FN, { table_id: tableId, column_id: columnId }, body), opts);
    });
}

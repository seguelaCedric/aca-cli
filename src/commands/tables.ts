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

async function readJsonInput(file?: string, label = 'JSON object'): Promise<unknown> {
  const path = file === '-' ? undefined : file;
  const raw = path ? await readFile(path, 'utf8') : await readStdinIfPiped();
  if (!raw) throw new Error(`Provide a ${label} with --file <path> or pipe it in.`);
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${path ?? 'stdin'} is not valid JSON.`);
  }
}

async function readColumnInput(file?: string): Promise<Record<string, unknown>> {
  const value = await readJsonInput(file, 'column JSON object');
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Expected a column JSON object.');
  }
  return value as Record<string, unknown>;
}

function parseRowIds(raw?: string): number[] | undefined {
  if (!raw) return undefined;
  const ids = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Number(s));
  if (!ids.length || ids.some((n) => !Number.isSafeInteger(n) || n <= 0)) {
    throw new Error('--row-ids must be a comma-separated list of positive integers.');
  }
  return ids;
}

export function registerTables(program: Command): void {
  const tables = program.command('tables').description('Create and manage data tables, columns, rows, runs, and promotions');

  tables
    .command('ls')
    .description('List tables in the current workspace')
    .option('--limit <n>', 'Max tables per page', '50')
    .option('--cursor <cursor>', 'Continue from the previous page')
    .option('--include-archived', 'Include archived tables')
    .option('--json', 'Emit JSON')
    .action(async (opts: { limit: string; cursor?: string; includeArchived?: boolean; json?: boolean }) => {
      const params: Record<string, string | number | boolean | undefined> = {
        limit: opts.limit,
        cursor: opts.cursor,
      };
      if (opts.includeArchived) params.include_archived = 'true';
      const page = await fnRequest<TablesPage>('GET', FN, params);
      if (opts.json) return output(page, { json: true });
      output(page.data);
      if (page.next_cursor) console.log(`Next page: aca tables ls --cursor ${page.next_cursor}`);
    });

  tables
    .command('show <table-id>')
    .description('Show a table’s metadata and columns')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: OutputOptions) => {
      output(await fnRequest('GET', FN, { resource: 'table', table_id: tableId }), opts);
    });

  tables
    .command('create [name]')
    .description('Create a new data table (optionally with columns and initial rows via --file or stdin)')
    .option('--name <name>', 'Table name')
    .option('--description <text>', 'Optional table description')
    .option('--file <path>', 'JSON file with { name, description?, columns?, rows? }. Use - for stdin.')
    .option('--json', 'Emit JSON')
    .action(async (positionalName: string | undefined, opts: { name?: string; description?: string; file?: string; json?: boolean }) => {
      let body: Record<string, unknown> = {};
      if (opts.file !== undefined) {
        const parsed = await readJsonInput(opts.file, 'table JSON object');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Expected a table JSON object.');
        }
        body = { ...(parsed as Record<string, unknown>) };
      }
      const name = opts.name ?? positionalName ?? (typeof body.name === 'string' ? body.name : undefined);
      if (!name?.trim()) {
        throw new Error('Provide a table name (e.g. aca tables create "Q1 Leads") or pass --file <path>.');
      }
      body.name = name.trim();
      if (opts.description !== undefined) body.description = opts.description;
      output(await fnRequest('POST', FN, {}, body), opts);
    });

  tables
    .command('update <table-id>')
    .description('Update a table’s name, description, or status')
    .option('--name <name>', 'New table name')
    .option('--description <text>', 'New table description')
    .option('--status <status>', 'Table status (active or archived)')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: { name?: string; description?: string; status?: string; json?: boolean }) => {
      const body: Record<string, unknown> = {};
      if (opts.name !== undefined) body.name = opts.name;
      if (opts.description !== undefined) body.description = opts.description;
      if (opts.status !== undefined) body.status = opts.status;
      if (!Object.keys(body).length) throw new Error('Supply at least one of --name, --description, or --status.');
      output(await fnRequest('PATCH', FN, { table_id: tableId }, body), opts);
    });

  tables
    .command('delete <table-id>')
    .description('Archive (delete) a data table')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: OutputOptions) => {
      output(await fnRequest('DELETE', FN, { table_id: tableId }), opts);
    });

  tables
    .command('promote <table-id>')
    .description('Promote table rows to CRM contacts (and optionally a list, sequence, or campaign)')
    .option('--preview', 'Preview match counts without creating contacts')
    .option('--row-ids <ids>', 'Comma-separated row IDs to promote (default: all rows)')
    .option('--limit <n>', 'Max rows to promote')
    .option('--target-list-id <id>', 'Existing static lead list UUID')
    .option('--new-list-name <name>', 'Create a new static lead list with this name')
    .option('--sequence-id <id>', 'Email sequence UUID to enroll promoted contacts in')
    .option('--campaign-id <id>', 'LinkedIn campaign UUID to enroll promoted contacts in')
    .option('--require-email', 'Only promote rows with a valid email')
    .option('--only-unlinked', 'Only promote rows not yet linked to a CRM contact')
    .option('--file <path>', 'Optional JSON file with mapping/selection options. Use - for stdin.')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: {
      preview?: boolean;
      rowIds?: string;
      limit?: string;
      targetListId?: string;
      newListName?: string;
      sequenceId?: string;
      campaignId?: string;
      requireEmail?: boolean;
      onlyUnlinked?: boolean;
      file?: string;
      json?: boolean;
    }) => {
      let body: Record<string, unknown> = {};
      if (opts.file !== undefined) {
        const parsed = await readJsonInput(opts.file, 'promote JSON object');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Expected a JSON object for promote options.');
        }
        body = { ...(parsed as Record<string, unknown>) };
      }
      if (opts.preview) body.preview = true;
      const rowIds = parseRowIds(opts.rowIds);
      if (rowIds) body.row_ids = rowIds;
      if (opts.limit) body.row_limit = Number(opts.limit);
      if (opts.targetListId) body.target_list_id = opts.targetListId;
      if (opts.newListName) body.new_list_name = opts.newListName;
      if (opts.sequenceId) body.sequence_id = opts.sequenceId;
      if (opts.campaignId) body.campaign_id = opts.campaignId;
      if (opts.requireEmail) body.require_email = true;
      if (opts.onlyUnlinked) body.only_unlinked = true;
      output(await fnRequest('POST', FN, { resource: 'promote', table_id: tableId }, body), opts);
    });

  // ── Columns ───────────────────────────────────────────────────────────────
  const columns = tables.command('columns').description('List, inspect, create, update, delete, and run table columns');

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
    .description('Create a column from flags (--name --type) or a JSON object (--file / stdin)')
    .option('--name <name>', 'Column display name')
    .option('--type <type>', 'Column type (text, number, url, email, phone, boolean, ai, waterfall, enrichment, formula, signal, agent)')
    .option('--key <key>', 'Optional stable column key')
    .option('--config <json>', 'Optional JSON string for column config')
    .option('--file <path>', 'Column JSON file. Use - for stdin.')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: FileOptions & { name?: string; type?: string; key?: string; config?: string }) => {
      let body: Record<string, unknown>;
      if (opts.name && !opts.file) {
        body = { name: opts.name, type: opts.type ?? 'text' };
        if (opts.key) body.key = opts.key;
        if (opts.config) {
          try {
            body.config = JSON.parse(opts.config);
          } catch {
            throw new Error('--config must be valid JSON.');
          }
        }
      } else {
        body = await readColumnInput(opts.file);
      }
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

  columns
    .command('delete <table-id> <column-id>')
    .description('Delete a column from a table')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, columnId: string, opts: OutputOptions) => {
      output(await fnRequest('DELETE', FN, { table_id: tableId, column_id: columnId }), opts);
    });

  columns
    .command('run <table-id> <column-id>')
    .description('Run an AI, waterfall, enrichment, formula, or signal column on table rows')
    .option('--scope <scope>', 'Rows to run: empty, all, or rows', 'empty')
    .option('--row-ids <ids>', 'Comma-separated row IDs (required when --scope rows)')
    .option('--limit <n>', 'Optional max number of rows to run')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, columnId: string, opts: { scope: string; rowIds?: string; limit?: string; json?: boolean }) => {
      const body: Record<string, unknown> = { scope: opts.scope };
      const rowIds = parseRowIds(opts.rowIds);
      if (rowIds) body.row_ids = rowIds;
      if (opts.limit) body.row_limit = Number(opts.limit);
      output(await fnRequest('POST', FN, { resource: 'run', table_id: tableId, column_id: columnId }, body), opts);
    });

  columns
    .command('runs <table-id>')
    .description('List recent column runs and progress for a table')
    .option('--column-id <id>', 'Filter runs to a specific column')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: { columnId?: string; json?: boolean }) => {
      output(await fnRequest('GET', FN, { resource: 'runs', table_id: tableId, column_id: opts.columnId }), opts);
    });

  columns
    .command('stop <table-id> [column-id]')
    .description('Stop an active or queued column run')
    .option('--run-id <id>', 'Specific run UUID to stop')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, columnId: string | undefined, opts: { runId?: string; json?: boolean }) => {
      if (!columnId && !opts.runId) throw new Error('Provide a <column-id> or --run-id <id>.');
      output(await fnRequest('DELETE', FN, { resource: 'run', table_id: tableId, column_id: columnId, run_id: opts.runId }), opts);
    });

  // ── Rows ──────────────────────────────────────────────────────────────────
  const rows = tables.command('rows').description('List, add, update, and delete table rows');

  rows
    .command('ls <table-id>')
    .description('List rows in a table')
    .option('--limit <n>', 'Max rows per page', '50')
    .option('--cursor <cursor>', 'Continue from the previous page')
    .option('--fields <keys>', 'Comma-separated column keys to include')
    .option('--filters <json>', 'JSON object of exact-match column filters')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: { limit: string; cursor?: string; fields?: string; filters?: string; json?: boolean }) => {
      const page = await fnRequest<TablesPage>('GET', FN, {
        resource: 'rows',
        table_id: tableId,
        limit: opts.limit,
        cursor: opts.cursor,
        fields: opts.fields,
        filters: opts.filters,
      });
      if (opts.json) return output(page, { json: true });
      output(page.data);
      if (page.next_cursor) console.log(`Next page: aca tables rows ls ${tableId} --cursor ${page.next_cursor}`);
    });

  rows
    .command('add <table-id>')
    .description('Add rows from a JSON array (or { rows: [...] }) via --file or stdin')
    .option('--file <path>', 'JSON file containing an array of row objects. Use - for stdin.')
    .option('--no-auto-columns', 'Do not automatically create columns for unknown keys')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: { file?: string; autoColumns?: boolean; json?: boolean }) => {
      const parsed = await readJsonInput(opts.file, 'JSON array of rows');
      let body: Record<string, unknown>;
      if (Array.isArray(parsed)) {
        body = { rows: parsed, auto_create_columns: opts.autoColumns !== false };
      } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).rows)) {
        body = {
          ...(parsed as Record<string, unknown>),
          ...(opts.autoColumns === false ? { auto_create_columns: false } : {}),
        };
      } else {
        throw new Error('Expected a JSON array of row objects or { rows: [...] }.');
      }
      output(await fnRequest('POST', FN, { resource: 'rows', table_id: tableId }, body), opts);
    });

  rows
    .command('update <table-id> <row-id>')
    .description('Update cell values on a row')
    .option('--data <json>', 'JSON object of column_key: value pairs')
    .option('--file <path>', 'JSON file of cell updates. Use - for stdin.')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, rowId: string, opts: { data?: string; file?: string; json?: boolean }) => {
      let body: Record<string, unknown>;
      if (opts.data) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(opts.data);
        } catch {
          throw new Error('--data must be valid JSON.');
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('--data must be a JSON object.');
        }
        body = parsed as Record<string, unknown>;
      } else {
        const parsed = await readJsonInput(opts.file, 'row JSON object');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Expected a JSON object of cell values.');
        }
        body = parsed as Record<string, unknown>;
      }
      output(await fnRequest('PATCH', FN, { resource: 'rows', table_id: tableId, row_id: rowId }, body), opts);
    });

  rows
    .command('delete <table-id>')
    .description('Delete specific rows by ID')
    .requiredOption('--row-ids <ids>', 'Comma-separated row IDs to delete')
    .option('--json', 'Emit JSON')
    .action(async (tableId: string, opts: { rowIds: string; json?: boolean }) => {
      const ids = parseRowIds(opts.rowIds)!;
      output(await fnRequest('DELETE', FN, { resource: 'rows', table_id: tableId, row_ids: ids.join(',') }), opts);
    });
}

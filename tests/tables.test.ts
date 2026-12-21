import { Command } from 'commander';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fnRequest } from '../src/api.js';
import { registerTables } from '../src/commands/tables.js';
import { output } from '../src/output.js';
import { readStdinIfPiped } from '../src/util.js';

vi.mock('../src/api.js', () => ({ fnRequest: vi.fn() }));
vi.mock('../src/output.js', () => ({ output: vi.fn() }));
vi.mock('../src/util.js', () => ({ readStdinIfPiped: vi.fn() }));

async function run(...args: string[]) {
  const cli = new Command().exitOverride();
  registerTables(cli);
  await cli.parseAsync(['tables', ...args], { from: 'user' });
}

describe('table commands', () => {
  beforeEach(() => vi.resetAllMocks());

  it('passes the page cursor and includes the next cursor in JSON output', async () => {
    const page = { data: [{ id: 'table-id' }], has_more: true, next_cursor: 'next-page' };
    vi.mocked(fnRequest).mockResolvedValue(page);
    await run('ls', '--limit', '10', '--cursor', 'previous-page', '--json');
    expect(fnRequest).toHaveBeenCalledWith('GET', 'api-tables', { limit: '10', cursor: 'previous-page' });
    expect(output).toHaveBeenCalledWith(page, { json: true });
  });

  it('addresses the table’s column collection and individual column separately', async () => {
    await run('columns', 'ls', 'table-id');
    await run('columns', 'show', 'table-id', 'column-id');
    expect(fnRequest).toHaveBeenNthCalledWith(1, 'GET', 'api-tables', { table_id: 'table-id' });
    expect(fnRequest).toHaveBeenNthCalledWith(2, 'GET', 'api-tables', { table_id: 'table-id', column_id: 'column-id' });
  });

  it('creates a classifier with the supplied JSON configuration', async () => {
    const column = { name: 'Fit', type: 'ai', config: { use_case: 'classify', categories: ['Fit', 'Not fit'] } };
    vi.mocked(readStdinIfPiped).mockResolvedValue(JSON.stringify(column));
    await run('columns', 'create', 'table-id', '--file', '-');
    expect(fnRequest).toHaveBeenCalledWith('POST', 'api-tables', { table_id: 'table-id' }, column);
  });

  it('sends only the patch and forwards explicit config deletion and false values', async () => {
    const patch = { hidden: false, config: { prompt: 'Summarize {{Company}}.', auto_run: null } };
    vi.mocked(readStdinIfPiped).mockResolvedValue(JSON.stringify(patch));
    await run('columns', 'update', 'table-id', 'column-id', '--file', '-');
    expect(fnRequest).toHaveBeenCalledWith('PATCH', 'api-tables', { table_id: 'table-id', column_id: 'column-id' }, patch);
  });

  it('rejects invalid patches before sending a request', async () => {
    vi.mocked(readStdinIfPiped).mockResolvedValue('[]');
    await expect(run('columns', 'update', 'table-id', 'column-id', '--file', '-')).rejects.toThrow('Expected a column JSON object.');
    expect(fnRequest).not.toHaveBeenCalled();
  });

  it('creates, shows, updates, and deletes a table', async () => {
    await run('create', 'Q1 Prospects', '--description', 'Target accounts');
    expect(fnRequest).toHaveBeenCalledWith('POST', 'api-tables', {}, { name: 'Q1 Prospects', description: 'Target accounts' });

    await run('show', 'table-id');
    expect(fnRequest).toHaveBeenCalledWith('GET', 'api-tables', { resource: 'table', table_id: 'table-id' });

    await run('update', 'table-id', '--name', 'Q2 Prospects', '--status', 'active');
    expect(fnRequest).toHaveBeenCalledWith('PATCH', 'api-tables', { table_id: 'table-id' }, { name: 'Q2 Prospects', status: 'active' });

    await run('delete', 'table-id');
    expect(fnRequest).toHaveBeenCalledWith('DELETE', 'api-tables', { table_id: 'table-id' });
  });

  it('creates a table with columns and rows from stdin JSON', async () => {
    const spec = { name: 'Signals', columns: [{ name: 'Company', type: 'text' }], rows: [{ company: 'Acme' }] };
    vi.mocked(readStdinIfPiped).mockResolvedValue(JSON.stringify(spec));
    await run('create', '--file', '-');
    expect(fnRequest).toHaveBeenCalledWith('POST', 'api-tables', {}, spec);
  });

  it('deletes, runs, lists runs, and stops table columns', async () => {
    await run('columns', 'delete', 'table-id', 'column-id');
    expect(fnRequest).toHaveBeenCalledWith('DELETE', 'api-tables', { table_id: 'table-id', column_id: 'column-id' });

    await run('columns', 'run', 'table-id', 'column-id', '--scope', 'rows', '--row-ids', '1,2,3', '--limit', '10');
    expect(fnRequest).toHaveBeenCalledWith(
      'POST',
      'api-tables',
      { resource: 'run', table_id: 'table-id', column_id: 'column-id' },
      { scope: 'rows', row_ids: [1, 2, 3], row_limit: 10 },
    );

    await run('columns', 'runs', 'table-id', '--column-id', 'column-id');
    expect(fnRequest).toHaveBeenCalledWith('GET', 'api-tables', { resource: 'runs', table_id: 'table-id', column_id: 'column-id' });

    await run('columns', 'stop', 'table-id', 'column-id');
    expect(fnRequest).toHaveBeenCalledWith('DELETE', 'api-tables', { resource: 'run', table_id: 'table-id', column_id: 'column-id', run_id: undefined });
  });

  it('lists, adds, updates, and deletes table rows', async () => {
    vi.mocked(fnRequest).mockResolvedValueOnce({ data: [{ id: 1, data: { company: 'Acme' } }], next_cursor: null, has_more: false });
    await run('rows', 'ls', 'table-id', '--limit', '20', '--fields', 'company');
    expect(fnRequest).toHaveBeenCalledWith('GET', 'api-tables', {
      resource: 'rows',
      table_id: 'table-id',
      limit: '20',
      cursor: undefined,
      fields: 'company',
      filters: undefined,
    });

    vi.mocked(readStdinIfPiped).mockResolvedValue(JSON.stringify([{ company: 'Acme', email: 'a@acme.com' }]));
    await run('rows', 'add', 'table-id', '--file', '-');
    expect(fnRequest).toHaveBeenCalledWith(
      'POST',
      'api-tables',
      { resource: 'rows', table_id: 'table-id' },
      { rows: [{ company: 'Acme', email: 'a@acme.com' }], auto_create_columns: true },
    );

    await run('rows', 'update', 'table-id', '42', '--data', '{"company":"Beta"}');
    expect(fnRequest).toHaveBeenCalledWith(
      'PATCH',
      'api-tables',
      { resource: 'rows', table_id: 'table-id', row_id: '42' },
      { company: 'Beta' },
    );

    await run('rows', 'delete', 'table-id', '--row-ids', '42,43');
    expect(fnRequest).toHaveBeenCalledWith('DELETE', 'api-tables', {
      resource: 'rows',
      table_id: 'table-id',
      row_ids: '42,43',
    });
  });

  it('promotes table rows to CRM contacts', async () => {
    await run('promote', 'table-id', '--preview', '--require-email', '--new-list-name', 'Hot Leads');
    expect(fnRequest).toHaveBeenCalledWith(
      'POST',
      'api-tables',
      { resource: 'promote', table_id: 'table-id' },
      { preview: true, require_email: true, new_list_name: 'Hot Leads' },
    );
  });
});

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
});

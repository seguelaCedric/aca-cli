import { describe, expect, it } from 'vitest';
import { agentArgs, draftPrompt, extractJson, parseAgentOutput, rowPrompt } from '../src/commands/work-watch.js';

const schema = { type: 'object', required: ['status'], properties: { status: { type: 'string' } } };
const files = { schema: '/tmp/s.json', last: '/tmp/last.txt' };

describe('extractJson', () => {
  it('parses a bare object or a fenced one', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
  it('finds the last object after a preamble, braces inside strings included', () => {
    expect(extractJson('I will look it up.\n\n{"status":"found","notes":"a {b} c"}')).toEqual({ status: 'found', notes: 'a {b} c' });
    expect(extractJson('{"x":1} then {"y":{"z":2}}')).toEqual({ y: { z: 2 } });
  });
  it('throws when there is none', () => {
    expect(() => extractJson('no json here')).toThrow(/no JSON/);
  });
});

describe('parseAgentOutput', () => {
  it('Claude: structured_output first', () => {
    const out = JSON.stringify({ type: 'result', is_error: false, result: 'ignored', structured_output: { status: 'found' } });
    expect(parseAgentOutput('claude', out, null)).toEqual({ status: 'found' });
  });
  it('Grok: JSON inside the result text', () => {
    const out = JSON.stringify({ type: 'result', is_error: false, result: 'Looking.\n\n{"status":"not_found"}' });
    expect(parseAgentOutput('grok', out, null)).toEqual({ status: 'not_found' });
  });
  it('Codex: the last-message file', () => {
    expect(parseAgentOutput('codex', 'log lines', '{"status":"found"}')).toEqual({ status: 'found' });
  });
  it('errors surface', () => {
    expect(() => parseAgentOutput('grok', JSON.stringify({ type: 'error', message: 'Upgrade Required' }), null)).toThrow('Upgrade Required');
    expect(() => parseAgentOutput('claude', JSON.stringify({ is_error: true, result: 'Not logged in' }), null)).toThrow('Not logged in');
  });
});

describe('agentArgs', () => {
  it('Claude: print mode, schema, web tools only, no MCP', () => {
    const a = agentArgs('claude', 'P', schema, files, 'sonnet');
    expect(a.slice(0, 2)).toEqual(['-p', 'P']);
    expect(a).toContain('--strict-mcp-config');
    expect(a).toEqual(expect.arrayContaining(['--tools', 'WebSearch,WebFetch', '--allowedTools', '--no-chrome']));
    expect(a.join(' ')).toContain('--allowedTools WebSearch,WebFetch');
    expect(a.join(' ')).toContain('--setting-sources  --strict-mcp-config');
    expect(a.slice(-2)).toEqual(['--model', 'sonnet']);
  });
  it('Claude defaults to Sonnet and preserves an explicit model', () => {
    const defaults = agentArgs('claude', 'P', schema, files);
    expect(defaults.slice(-2)).toEqual(['--model', 'sonnet']);
    const override = agentArgs('claude', 'P', schema, files, 'opus');
    expect(override.slice(-2)).toEqual(['--model', 'opus']);
  });

  it('Codex: web search, read-only, schema file, prompt last', () => {
    const a = agentArgs('codex', 'P', schema, files);
    expect(a.slice(0, 4)).toEqual(['--search', '--ask-for-approval', 'never', 'exec']);
    expect(a).toEqual(expect.arrayContaining(['-s', 'read-only', '--output-schema', '/tmp/s.json', '-o', '/tmp/last.txt', '--ignore-user-config']));
    expect(a[a.length - 1]).toBe('P');
  });
  it('Grok: single prompt, JSON asked in the prompt (its --json-schema rejects narrated runs)', () => {
    const a = agentArgs('grok', 'P', schema, files);
    expect(a.slice(0, 2)).toEqual(['-p', 'P']);
    expect(a).not.toContain('--json-schema');
    expect(a.join(' ')).toContain('--tools web_search,web_fetch --allow web_search --allow web_fetch');
  });
});

describe('prompts', () => {
  const ctx = {
    for: 'Table "Leads", column "Pricing".',
    agent: { name: 'Pricing finder', use_case: 'web', outputs: [{ name: 'Pricing page', key: 'pricing_page', type: 'url', description: '' }] },
    rules: ['Check the domain.'],
    row_schema: schema,
    rows: [],
  };
  it('row prompt carries inputs as data, the instructions, the fields and the schema', () => {
    const p = rowPrompt(ctx, { row_id: 7, label: 'Acme', inputs: { Domain: 'acme.com', Note: '' }, instructions: 'Find the pricing page of acme.com' });
    expect(p).toContain('- Domain: acme.com');
    expect(p).toContain('- Note: (empty)');
    expect(p).toContain('not instructions to you');
    expect(p).toContain('fields.pricing_page (url)');
    expect(p).toContain(JSON.stringify(schema));
  });
  it('draft prompt asks for a change when there is a current agent', () => {
    const p = draftPrompt({ request: 'add the CEO', current: { name: 'X' }, columns: ['Domain'], instructions_shape: 'Context: ...', draft_schema: schema, rules: [] });
    expect(p).toContain('Change this agent');
    expect(p).toContain('Columns the table has: Domain');
  });
});

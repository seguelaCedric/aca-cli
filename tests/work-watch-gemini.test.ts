import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fnRequest } from '../src/api.js';
import { agentArgs, agentEnv, geminiFailure, geminiProcessEnv, parseAgentOutput, registerWorkWatch } from '../src/commands/work-watch.js';

vi.mock('node:child_process', () => ({ execFile: vi.fn(), spawn: vi.fn() }));
vi.mock('../src/api.js', () => ({ fnRequest: vi.fn() }));

async function watch() {
  const cli = new Command().exitOverride();
  cli.command('work');
  registerWorkWatch(cli);
  await cli.parseAsync(['work','watch','--agent','gemini','--once','--concurrency','1'], { from:'user' });
}

const fixture = { id:'fixture', kind:'draft_agent', title:'Synthetic ACA test', context:{ request:'Draft a fictional agent', current:null, columns:[], instructions_shape:'Return a test draft.', draft_schema:{}, rules:[] } };
const originalExit = process.exitCode;
function fakeGemini(stdout: string, exitCode: number) {
  vi.mocked(execFile).mockImplementation((_agent, args, _opts, cb) => {
    expect(args).toEqual(['--version']);
    cb(null, '0.40.0', '');
  });
  vi.mocked(spawn).mockImplementation((_agent, args, opts) => {
    const dir = String(opts?.cwd);
    const settings = JSON.parse(readFileSync(join(dir,'.gemini','settings.json'),'utf8'));
    expect(settings.tools.core).toEqual(['google_web_search','web_fetch']);
    expect(settings.admin.mcp.enabled).toBe(false);
    expect(settings.hooksConfig.enabled).toBe(false);
    expect(opts?.env?.HOME).toBe(dir);
    expect(opts?.env?.GEMINI_API_KEY).toBe('synthetic');
    expect(opts?.env?.ACA_TOKEN).toBeUndefined();
    expect((args ?? []).join(' ')).not.toContain('Draft a fictional agent');
    const child = Object.assign(new EventEmitter(), { stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(), kill:vi.fn() });
    child.stdin.once('data', (data) => {
      expect(String(data)).toContain('Draft a fictional agent');
      queueMicrotask(() => { child.stdout.end(stdout); child.emit('close', exitCode); });
    });
    return child as unknown as ReturnType<typeof spawn>;
  });
}

describe('Gemini watcher', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('GEMINI_API_KEY', 'synthetic');
    vi.stubEnv('ACA_TOKEN', 'never-forward');
    vi.stubEnv('ACA_RUNNER', '');
  });
  afterEach(() => { vi.unstubAllEnvs(); process.exitCode = originalExit; });
  it('uses the documented JSON response envelope and refuses errors or arrays', () => {
    expect(parseAgentOutput('gemini', JSON.stringify({ response:'{ "status": "found" }', stats:{} }), null)).toEqual({status:'found'});
    expect(() => parseAgentOutput('gemini', JSON.stringify({ response:'[]' }), null)).toThrow('JSON object');
    expect(() => parseAgentOutput('gemini', JSON.stringify({ response:'{"ok":true}', error:{message:'failure'} }), null)).toThrow('successful response');
    expect(geminiFailure(JSON.stringify({error:{code:429}}),'',1)?.message).toContain('quota');
  });
  it('limits the subprocess environment and passes model overrides as arguments', () => {
    const env = agentEnv('gemini', {HOME:'/real', PATH:'/bin', GEMINI_API_KEY:'synthetic', GOOGLE_API_KEY:'no', ACA_TOKEN:'no', ACA_BASE_URL:'no'});
    expect(geminiProcessEnv('/isolated',env)).toEqual({PATH:'/bin', GEMINI_API_KEY:'synthetic', HOME:'/isolated', USERPROFILE:'/isolated', GEMINI_CLI_HOME:'/isolated'});
    expect(agentArgs('gemini','private',{}, { schema:'', last:'' },'gemini-example')).toEqual([
      '--output-format','json','--approval-mode','default','--extensions','none','--allowed-mcp-server-names','__aca_no_mcp__','--model','gemini-example',
    ]);
  });
  it('never polls for tasks without a configured key', async () => {
    vi.stubEnv('GEMINI_API_KEY','');
    await expect(watch()).rejects.toThrow('GEMINI_API_KEY');
    expect(fnRequest).not.toHaveBeenCalled();
    expect(execFile).not.toHaveBeenCalled();
  });
  it('completes a synthetic ACA job with Gemini JSON and no direct network', async () => {
    fakeGemini(JSON.stringify({response:'{"name":"Fictional"}'}), 0);
    vi.mocked(fnRequest).mockResolvedValueOnce({tasks:[fixture]}).mockResolvedValueOnce(undefined).mockResolvedValueOnce({tasks:[]});
    await watch();
    expect(vi.mocked(fnRequest).mock.calls.some((c)=>JSON.stringify(c).includes('"draft":{"name":"Fictional"}'))).toBe(true);
    expect(vi.mocked(spawn).mock.calls[0]?.[0]).toBe('gemini');
  });
  it('releases work and stops on a rejected key', async () => {
    fakeGemini(JSON.stringify({error:{code:403,message:'PERMISSION_DENIED'}}), 1);
    vi.mocked(fnRequest).mockResolvedValueOnce({tasks:[fixture]}).mockResolvedValueOnce(undefined);
    await watch();
    expect(fnRequest).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fnRequest).mock.calls[1]?.[2]).toMatchObject({action:'release'});
    expect(process.exitCode).toBe(1);
  });
});

import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fnRequest } from '../src/api.js';
import { agentArgs, agentEnv, assertGeminiPolicy, GEMINI_SETTINGS, geminiFailure, geminiProcessEnv, parseAgentOutput, pickGeminiModel, registerWorkWatch } from '../src/commands/work-watch.js';

vi.mock('node:child_process', () => ({ execFile: vi.fn(), spawn: vi.fn() }));
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  return { ...os, homedir: () => testHome };
});
vi.mock('../src/api.js', () => ({ fnRequest: vi.fn() }));

let testHome: string;
const originalExit = process.exitCode;
const fixture = { id:'fixture', kind:'draft_agent', title:'Synthetic ACA test', context:{ request:'Draft a fictional agent', current:null, columns:[], instructions_shape:'Return a test draft.', draft_schema:{}, rules:[] } };
const event = (result:object) => JSON.stringify({event:'result', result}) + '\n';

async function watch() {
  const cli = new Command().exitOverride();
  cli.command('work');
  registerWorkWatch(cli);
  await cli.parseAsync(['work','watch','--agent','gemini','--once','--concurrency','1'], { from:'user' });
}

function setupProfile(settings = GEMINI_SETTINGS) {
  const dir = join(testHome,'.aca','gemini-subscription','.gemini','antigravity-cli');
  mkdirSync(dir, {recursive:true});
  writeFileSync(join(dir,'settings.json'),JSON.stringify(settings));
}

function fakeGemini(stdout: string, exitCode: number) {
  vi.mocked(execFile).mockImplementation((agent, args, opts, cb) => {
    expect(agent).toBe('agy');
    expect(opts.env?.GEMINI_API_KEY).toBeUndefined();
    if (args?.[0] === 'models') cb(null, 'gemini-4-hydrogen-medium\tGoogle Gemini', '');
    else {
      expect(args).toEqual(['usage','--json']);
      cb(null, JSON.stringify({status:'SUCCESS',response:'Gemini quota: 95% remaining'}), '');
    }
  });
  vi.mocked(spawn).mockImplementation((agent, args, opts) => {
    expect(agent).toBe('agy');
    expect(opts?.env?.HOME).toBe(join(testHome,'.aca','gemini-subscription'));
    expect(opts?.env?.GEMINI_API_KEY).toBeUndefined();
    expect(opts?.env?.ACA_TOKEN).toBeUndefined();
    expect((args ?? []).join(' ')).not.toContain('Draft a fictional agent');
    const child = Object.assign(new EventEmitter(), { stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(), kill:vi.fn() });
    child.stdin.once('data', (data) => {
      expect(JSON.parse(String(data)).message.content).toContain('Draft a fictional agent');
      queueMicrotask(() => { child.stdout.end(stdout); child.emit('close', exitCode); });
    });
    return child as unknown as ReturnType<typeof spawn>;
  });
}

describe('Antigravity subscription watcher', () => {
  beforeEach(() => {
    testHome = mkdtempSync(join(tmpdir(),'aca-agy-test-'));
    vi.resetAllMocks();
    vi.stubEnv('GEMINI_API_KEY','never-forward');
    vi.stubEnv('AGY_ADC_AUTH','true');
    vi.stubEnv('ACA_TOKEN','never-forward');
    vi.stubEnv('ACA_RUNNER','');
  });
  afterEach(() => { vi.unstubAllEnvs(); process.exitCode = originalExit; rmSync(testHome,{recursive:true,force:true}); });
  it('reads the documented result event but rejects interrupted or invalid replies', () => {
    const success = (response: string) => event({status:'SUCCESS',response});
    expect(parseAgentOutput('gemini', success('{"status":"found"}'),null)).toEqual({status:'found'});
    expect(() => parseAgentOutput('gemini', success('[]'),null)).toThrow('JSON object');
    expect(() => parseAgentOutput('gemini', event({status:'ERROR',response:'{"ok":true}'}),null)).toThrow('successful response');
    expect(geminiFailure(event({status:'ERROR',error:'429: quota exhausted'}),'',1)?.message).toContain('quota');
  });
  it('drops key and billing env variables and pins a Gemini model', () => {
    const env = agentEnv('gemini', {HOME:'/real', PATH:'/bin', GEMINI_API_KEY:'no', GOOGLE_API_KEY:'no', ACA_TOKEN:'no', AGY_ADC_AUTH:'yes'});
    expect(geminiProcessEnv('/isolated',env)).toEqual({PATH:'/bin', HOME:'/isolated', USERPROFILE:'/isolated'});
    expect(agentArgs('gemini','private',{}, { schema:'', last:'' },'gemini-example')).toEqual([
      '--input-format','stream-json','--output-format','stream-json','--mode=plan','--sandbox','--disable-slash-commands','--settings',JSON.stringify(GEMINI_SETTINGS),'--model','gemini-example',
    ]);
  });
  it('chooses a model offered to the signed-in user and never substitutes an explicit choice', () => {
    const available = 'claude-sample\tOther provider\ngemini-4-hydrogen-high\tHigh\ngemini-4-hydrogen-medium\tMedium';
    expect(pickGeminiModel(available)).toBe('gemini-4-hydrogen-medium');
    expect(pickGeminiModel(available, 'gemini-4-hydrogen-high')).toBe('gemini-4-hydrogen-high');
    expect(() => pickGeminiModel(available, 'gemini-unknown')).toThrow('No other model');
  });
  it('rejects metered configuration or weakened permissions', () => {
    expect(() => assertGeminiPolicy({enableTerminalSandbox:true,permissions:{deny:GEMINI_SETTINGS.permissions.deny}})).not.toThrow();
    expect(() => assertGeminiPolicy({...GEMINI_SETTINGS,useG1Credits:true})).toThrow('quota');
    expect(() => assertGeminiPolicy({...GEMINI_SETTINGS,modelProvider:'gemini'})).toThrow('quota');
    expect(() => assertGeminiPolicy({...GEMINI_SETTINGS,permissions:{allow:['command(*)'],deny:[]}})).toThrow('quota');
  });
  it('never polls without a profile or a confirmed quota report', async () => {
    await expect(watch()).rejects.toThrow('gemini-login');
    expect(execFile).not.toHaveBeenCalled();
    setupProfile();
    vi.mocked(execFile).mockImplementation((_agent,_args,_opts,cb) => cb(null,'{"status":"ERROR","error":"authentication required"}',''));
    await expect(watch()).rejects.toThrow('No ACA tasks were claimed');
    expect(fnRequest).not.toHaveBeenCalled();
  });
  it('completes a mock ACA job from the signed-in-antigravity result envelope', async () => {
    setupProfile();
    fakeGemini(event({status:'SUCCESS',response:'{"name":"Fictional"}'}), 0);
    vi.mocked(fnRequest).mockResolvedValueOnce({scope:'personal-gemini-v1',tasks:[fixture]}).mockResolvedValueOnce(undefined).mockResolvedValueOnce({scope:'personal-gemini-v1',tasks:[]});
    await watch();
    expect(vi.mocked(fnRequest).mock.calls.some((c)=>JSON.stringify(c).includes('"draft":{"name":"Fictional"}'))).toBe(true);
  });
  it('refuses an older or incorrectly scoped queue before invoking the runner', async () => {
    setupProfile();
    fakeGemini(event({status:'SUCCESS',response:'{}'}), 0);
    vi.mocked(fnRequest).mockResolvedValueOnce({tasks:[fixture]});
    await expect(watch()).rejects.toThrow('owner-only queue');
    expect(fnRequest).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fnRequest).mock.calls[0]?.[2]).toMatchObject({action:'next-gemini-v1'});
    expect(spawn).not.toHaveBeenCalled();
  });
  it('releases work and stops on quota exhaustion', async () => {
    setupProfile();
    fakeGemini(event({status:'ERROR',error:'429 quota exceeded'}), 1);
    vi.mocked(fnRequest).mockResolvedValueOnce({scope:'personal-gemini-v1',tasks:[fixture]}).mockResolvedValueOnce(undefined);
    await watch();
    expect(fnRequest).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fnRequest).mock.calls[1]?.[2]).toMatchObject({action:'release-gemini-v1'});
    expect(process.exitCode).toBe(1);
  });
});

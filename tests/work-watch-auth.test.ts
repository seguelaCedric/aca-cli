import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Command } from 'commander';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fnRequest } from '../src/api.js';
import { agentEnv, assertSubscriptionLogin, registerWorkWatch, subscriptionLimit } from '../src/commands/work-watch.js';

vi.mock('node:child_process', () => ({ execFile: vi.fn(), spawn: vi.fn() }));
vi.mock('../src/api.js', () => ({ fnRequest: vi.fn() }));

function nativeStatus(stdout: string, stderr = '', error: Error | null = null) {
  vi.mocked(execFile).mockImplementation((_agent, _args, _options, callback) => {
    callback(error, stdout, stderr);
  });
}

async function watch(agent: string) {
  const cli = new Command().exitOverride();
  cli.command('work');
  registerWorkWatch(cli);
  await cli.parseAsync(['work', 'watch', '--agent', agent, '--once', '--concurrency', '1'], { from: 'user' });
}

describe('subscription-only work watcher', () => {
  beforeEach(() => vi.resetAllMocks());

  it('accepts a native ChatGPT login reported on stderr', async () => {
    nativeStatus('', 'Warning from the native CLI\nLogged in using ChatGPT\n');
    await expect(assertSubscriptionLogin('codex')).resolves.toBeUndefined();
    expect(execFile).toHaveBeenCalledWith('codex', ['login', 'status'], expect.any(Object), expect.any(Function));
  });

  it.each(['max', 'ultra'])('accepts a first-party Claude %s subscription login', async (subscriptionType) => {
    nativeStatus(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType }));
    await expect(assertSubscriptionLogin('claude')).resolves.toBeUndefined();
    expect(execFile).toHaveBeenCalledWith('claude', ['--setting-sources', '', 'auth', 'status', '--json'], expect.any(Object), expect.any(Function));
  });

  it.each([
    ['codex', '', 'API key configured'],
    ['codex', '', 'Logged in using personal access token'],
    ['claude', '{"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"}', ''],
    ['claude', '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":null}', ''],
    ['claude', '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max","apiKeySource":"apiKeyHelper"}', ''],
    ['claude', '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"bedrock","subscriptionType":"max"}', ''],
    ['claude', 'unavailable authentication data', ''],
  ])('rejects %s without a verified subscription before polling', async (agent, stdout, stderr) => {
    nativeStatus(stdout, stderr);
    await expect(watch(agent)).rejects.toThrow('subscription');
    expect(fnRequest).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('rejects a failed login status without exposing the status payload', async () => {
    nativeStatus('', 'internal status', Object.assign(new Error('internal auth output'), { code: 1 }));
    await expect(watch('codex')).rejects.toThrow('needs a signed-in ChatGPT subscription');
    expect(fnRequest).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('keeps native account discovery and removes model credentials and routing overrides', () => {
    const env = {
      PATH: '/example/bin', HOME: '/example/home', CODEX_HOME: '/example/codex', CLAUDE_CONFIG_DIR: '/example/claude',
      OPENAI_API_KEY: 'test', CODEX_API_KEY: 'test', OPENAI_BASE_URL: 'test', CHATGPT_BASE_URL: 'test',
      ANTHROPIC_API_KEY: 'test', ANTHROPIC_AUTH_TOKEN: 'test', ANTHROPIC_BASE_URL: 'test', CLAUDE_CODE_OAUTH_TOKEN: 'test',
      CLAUDE_CODE_USE_BEDROCK: 'test', CLAUDE_CODE_USE_VERTEX: 'test', CLAUDE_CODE_USE_FOUNDRY: 'test',
      GOOGLE_APPLICATION_CREDENTIALS: 'test', AWS_PROFILE: 'test', ACA_TOKEN: 'test', HTTPS_PROXY: 'test',
    };
    expect(agentEnv('codex', env)).toEqual({ PATH: env.PATH, HOME: env.HOME, CODEX_HOME: env.CODEX_HOME });
    expect(agentEnv('claude', env)).toEqual({ PATH: env.PATH, HOME: env.HOME, CLAUDE_CONFIG_DIR: env.CLAUDE_CONFIG_DIR });
    expect(agentEnv('grok', env)).toBe(env);
  });

  it('releases a partially answered task and stops when the native subscription hits its limit', async () => {
    const cap = "You've hit your weekly limit · resets 11pm (Europe/Paris)";
    const result = JSON.stringify({ type: 'result', subtype: 'success', result: cap });
    expect(subscriptionLimit('claude', result, '', 1)).toBe(cap);
    expect(subscriptionLimit('claude', result, '', 0)).toBeNull();

    nativeStatus(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max' }));
    const rows = [1, 2, 3].map((row_id) => ({ row_id, label: 'Test ' + row_id, inputs: {}, instructions: 'Classify the row.' }));
    const context = { for: 'test', agent: { name: 'Test', outputs: [], categories: ['Match'] }, row_schema: {}, rules: [], rows };
    vi.mocked(fnRequest)
      .mockResolvedValueOnce({ tasks: [{ id: 'task-1', kind: 'research_rows', title: 'Test', context }] })
      .mockResolvedValueOnce(undefined);

    function modelProcess(stdout: string, exitCode: number): ReturnType<typeof spawn> {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
      queueMicrotask(() => {
        child.stdout.end(stdout);
        child.emit('close', exitCode);
      });
      return child as unknown as ReturnType<typeof spawn>;
    }
    vi.mocked(spawn)
      .mockImplementationOnce(() => modelProcess(JSON.stringify({ structured_output: { status: 'found', value: 'Match' } }), 0))
      .mockImplementationOnce(() => modelProcess(result, 1));
    const signalHandlers = { SIGINT: process.listeners('SIGINT'), SIGTERM: process.listeners('SIGTERM') };
    vi.stubEnv('ACA_RUNNER', 'CLI test');
    const logger = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errorLogger = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await watch('claude');
      expect(spawn).toHaveBeenCalledTimes(2);
      expect(fnRequest).toHaveBeenCalledTimes(2);
      expect(fnRequest).toHaveBeenLastCalledWith('POST', 'api-agent-tasks', { resource: 'tasks', id: 'task-1', action: 'release' }, {});
      expect(errorLogger).toHaveBeenCalledWith(expect.stringContaining(cap));
    } finally {
      logger.mockRestore();
      errorLogger.mockRestore();
      vi.unstubAllEnvs();
      for (const signal of ['SIGINT', 'SIGTERM'] as const) {
        process.listeners(signal).filter((handler) => !signalHandlers[signal].includes(handler))
          .forEach((handler) => process.removeListener(signal, handler));
      }
    }
  });
});

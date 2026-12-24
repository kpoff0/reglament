import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { platform } from 'node:process';
import { fileURLToPath } from 'node:url';
import { test as base } from '@playwright/test';
import { startModel } from './model.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dbScript = fileURLToPath(new URL('./database.py', import.meta.url));
const localPython = fileURLToPath(new URL(platform === 'win32' ? '../../.venv/Scripts/python.exe' : '../../.venv/bin/python', import.meta.url));
const python = process.env.REGLATRIX_E2E_PYTHON || (existsSync(localPython) ? localPython : 'python');

function testDatabase() {
  const address = process.env.REGLATRIX_E2E_DATABASE_URL;
  if (!address) throw new Error('Set REGLATRIX_E2E_DATABASE_URL for a dedicated local reglatrix_e2e database.');
  const url = new URL(address);
  if (url.protocol !== 'postgresql:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
      || url.pathname !== '/reglatrix_e2e' || url.search || url.hash) {
    throw new Error('Browser tests require a local postgresql:// URL for the reglatrix_e2e database.');
  }
  return url;
}

async function startBackend(env) {
  const command = env.REGLATRIX_E2E_OPENROUTER_URL ? ['-m', 'frontend.e2e.router_stub']
    : ['-m', 'uvicorn', 'backend.main:app', '--host', '127.0.0.1', '--port', '0', '--no-use-colors'];
  const child = spawn(python, command, {
    cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
  });
  let log = '';
  const exited = new Promise((resolve) => child.once('close', resolve));
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
  const startup = Promise.withResolvers();
  const timeout = setTimeout(() => startup.reject(new Error(`Backend startup timed out.\n${log}`)), 30_000);
  child.once('error', startup.reject);
  child.once('close', (code) => startup.reject(new Error(`Backend exited (${code}).\n${log}`)));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (data) => {
    log = (log + data).slice(-6000);
    const url = log.match(/Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (url) startup.resolve(url);
  });
  try {
    return { url: await startup.promise, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export const test = base.extend({
  fakeOpenRouter: [false, { option: true }],
  app: async ({ fakeOpenRouter }, use) => {
    const database = testDatabase();
    const schema = `e2e_${randomUUID().replaceAll('-', '')}`;
    const dbEnv = { ...process.env, REGLATRIX_E2E_DATABASE_URL: database.href, REGLATRIX_E2E_SCHEMA: schema };
    execFileSync(python, [dbScript, 'create'], { cwd: root, env: dbEnv, windowsHide: true });
    database.searchParams.set('options', `-csearch_path=${schema}`);
    let model;
    let backend;
    try {
      model = await startModel();
      const env = {
        ...process.env, DATABASE_URL: database.href, PYTHON_DOTENV_DISABLED: '1',
        OLLAMA_URL: fakeOpenRouter ? '' : model.url, OLLAMA_MODEL: 'reglatrix-e2e', NO_PROXY: '127.0.0.1,localhost',
        REGLATRIX_E2E_OPENROUTER_URL: fakeOpenRouter ? model.url : '',
        OPENROUTER_ACCOUNTS: '[]', OPENROUTER_API_KEY: fakeOpenRouter ? 'test-placeholder' : '', OPENROUTER_CREDITS_KEY: '',
        LANGSMITH_TRACING: 'false', LANGCHAIN_TRACING_V2: 'false',
        LLM_DOCUMENT_BUDGET_USD: '', LLM_OPERATION_BUDGET_USD: '',
      };
      backend = await startBackend(env);
      await use({
        get url() { return backend.url; },
        calls: model.calls,
        failNext: model.failNext,
        async restart() {
          await backend.stop();
          backend = await startBackend(env);
        },
      });
    } finally {
      try {
        await backend?.stop();
      } finally {
        try { await model?.stop(); }
        finally { execFileSync(python, [dbScript, 'drop'], { cwd: root, env: dbEnv, windowsHide: true }); }
      }
    }
  },
});

export { expect } from '@playwright/test';

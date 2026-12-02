import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';

// CognitionAI/devin-marketplace at 1cdf1ae1e52896e2a5a30bab67886488a61bd951.
const cases = {
  slack: {
    args: ['-y', '@modelcontextprotocol/server-slack'],
    env: { SLACK_BOT_TOKEN: 'xoxb-receipt-placeholder', SLACK_TEAM_ID: 'T00000000', SLACK_CHANNEL_IDS: 'C00000000' },
  },
  firecrawl: {
    args: ['-y', 'firecrawl-mcp'],
    env: { FIRECRAWL_API_KEY: 'fc-receipt-placeholder' },
  },
  mongodb: {
    args: ['-y', 'mongodb-mcp-server'],
    env: {
      MDB_MCP_CONNECTION_STRING: 'mongodb://127.0.0.1:27017',
      MDB_MCP_API_CLIENT_ID: 'receipt-placeholder',
      MDB_MCP_API_CLIENT_SECRET: 'receipt-placeholder',
    },
  },
};

function cachedVersion(name) {
  const npx = join(process.env.NPM_CONFIG_CACHE, '_npx');
  for (const directory of readdirSync(npx, { throwIfNoEntry: false }) ?? []) {
    try {
      const pkg = JSON.parse(readFileSync(join(npx, directory, 'node_modules', name, 'package.json'), 'utf8'));
      if (pkg.name === name && typeof pkg.version === 'string' && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(pkg.version)) {
        return pkg.version;
      }
    } catch {
      continue;
    }
  }
  return null;
}

function sampleProcessChains(root, chains) {
  const snapshot = new Map();
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const [, name, parent] = /^\d+ \((.*)\) \S+ (\d+) /s.exec(readFileSync(`/proc/${entry}/stat`, 'utf8')) ?? [];
      if (name === undefined) continue;
      const label = name === 'MainThread' ? basename(readlinkSync(`/proc/${entry}/exe`)) : name;
      snapshot.set(Number(entry), { name: label, parent: Number(parent) });
    } catch (error) {
      if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    }
  }
  for (const pid of snapshot.keys()) {
    const chain = [];
    for (let current = pid; snapshot.has(current) && chain.length < snapshot.size;) {
      const { name, parent } = snapshot.get(current);
      chain.unshift(name);
      if (current === root) {
        if (chains.size < 32) chains.add(JSON.stringify(chain));
        break;
      }
      current = parent;
    }
  }
}

const selected = process.argv[2];
if (!Object.hasOwn(cases, selected)) throw new Error('Unknown MCP case');
const { args, env } = cases[selected];
const child = spawn('npx', args, {
  detached: true,
  env: { ...process.env, ...env },
  stdio: ['pipe', 'pipe', 'pipe'],
});
const lines = createInterface({ input: child.stdout });
const chains = new Set();
const stderrLimit = 2048;
let stderr = Buffer.alloc(0);
let stderrTruncated = false;
let initialized = false;
let finished = false;

function finish(outcome, details = {}) {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  clearInterval(sampler);
  sampleProcessChains(child.pid, chains);
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (err) {
      if (err.code !== 'ESRCH') throw err;
    }
  }
  child.stdin.destroy();
  lines.close();
  console.log(JSON.stringify({ launcherStderrTail: stderr.toString('utf8'), stderrTruncated, sampledChains: [...chains].map((chain) => JSON.parse(chain)) }));
  console.log(JSON.stringify({ mcp: selected, version: cachedVersion(args[1]), initialized, outcome, ...details }));
  if (outcome !== 'tools-listed') process.exitCode = 1;
}

function send(message) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

const deadline = setTimeout(() => finish('timeout'), 60_000);
const sampler = setInterval(() => sampleProcessChains(child.pid, chains), 25);
child.once('error', () => finish('launcher-error'));
child.once('close', (code) => finish('launcher-closed', { code }));
child.stdin.on('error', () => {});
child.stderr.on('data', (chunk) => {
  const total = stderr.length + chunk.length;
  stderrTruncated ||= total > stderrLimit;
  stderr = Buffer.concat([stderr, chunk]).subarray(Math.max(0, total - stderrLimit));
});
lines.on('line', (line) => {
  if (finished) return;
  let reply;
  try {
    reply = JSON.parse(line);
  } catch {
    return;
  }
  if (reply?.jsonrpc !== '2.0') return;
  if (reply.id === 1 && !initialized) {
    if (typeof reply.result?.protocolVersion !== 'string') return finish('initialize-rejected');
    initialized = true;
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
  } else if (reply.id === 2 && initialized) {
    if (!Array.isArray(reply.result?.tools)) return finish('tools-list-rejected');
    finish('tools-listed', { toolCount: reply.result.tools.length });
  }
});
send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'marketplace-receipt', version: '1.0.0' } } });

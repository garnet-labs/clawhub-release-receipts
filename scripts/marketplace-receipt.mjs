import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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

const selected = process.argv[2];
if (!Object.hasOwn(cases, selected)) throw new Error('Unknown MCP case');
const { args, env } = cases[selected];
const child = spawn('npx', args, {
  detached: true,
  env: { ...process.env, ...env },
  stdio: ['pipe', 'pipe', 'ignore'],
});
const lines = createInterface({ input: child.stdout });
let initialized = false;
let finished = false;

function finish(outcome, details = {}) {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (err) {
      if (err.code !== 'ESRCH') throw err;
    }
  }
  child.stdin.destroy();
  lines.close();
  console.log(JSON.stringify({ mcp: selected, version: cachedVersion(args[1]), initialized, outcome, ...details }));
  if (outcome !== 'tools-listed') process.exitCode = 1;
}

function send(message) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

const deadline = setTimeout(() => finish('timeout'), 60_000);
child.once('error', () => finish('launcher-error'));
child.once('close', (code) => finish('launcher-closed', { code }));
child.stdin.on('error', () => {});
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

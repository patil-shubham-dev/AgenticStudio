import http from 'node:http';
import { spawn } from 'node:child_process';
import { createOfficeAuthSession } from '../electron/office/microsoft-auth.cjs';
import { OfficeMcpProcess, resolveOfficeCommand } from '../electron/office/mcp-process.cjs';

const clientId = process.env.OPENCLAUDE_MS_CLIENT_ID;
const tenantId = process.env.OPENCLAUDE_MS_TENANT_ID || 'common';
const port = Number(process.env.OPENCLAUDE_MS_CALLBACK_PORT || 8765);
const redirectUri = `http://127.0.0.1:${port}/callback`;
if (!clientId) throw new Error('Set OPENCLAUDE_MS_CLIENT_ID to a Microsoft public-client app registration before starting login.');
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('OPENCLAUDE_MS_CALLBACK_PORT is invalid.');

const callback = new Promise((resolve, reject) => {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, redirectUri);
    if (url.pathname !== '/callback') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('Agentic Studio Office login received. You may close this window.');
    server.close();
    if (url.searchParams.get('error')) reject(new Error(`Microsoft login failed: ${url.searchParams.get('error')}`));
    else resolve({ code: url.searchParams.get('code'), state: url.searchParams.get('state') });
  });
  server.once('error', reject);
  server.listen(port, '127.0.0.1');
  setTimeout(() => { server.close(); reject(new Error('Microsoft login timed out.')); }, 5 * 60_000).unref();
});

const auth = createOfficeAuthSession({ clientId, tenantId, redirectUri, scope: process.env.OPENCLAUDE_MS_SCOPE });
const login = auth.beginLogin();
console.log(`Opening Microsoft consent for tenant ${tenantId}. Required redirect URI: ${redirectUri}`);
const opener = process.platform === 'win32' ? ['cmd.exe', ['/c', 'start', '', login.url]] : ['xdg-open', [login.url]];
spawn(opener[0], opener[1], { stdio: 'ignore', windowsHide: true }).on('error', () => console.log(`Open this URL manually: ${login.url}`));
const result = await callback;
if (!result.code || !result.state) throw new Error('Microsoft callback did not contain an authorization code and state.');
const snapshot = await auth.completeLogin(result.code, result.state);
console.log(`Microsoft login completed; granted scopes: ${snapshot.scope || '(none reported)'}`);

const launch = resolveOfficeCommand({ env: process.env });
const processHandle = new OfficeMcpProcess({ command: launch.command, args: launch.args, env: launch.env });
try {
  await processHandle.start();
  await processHandle.setAccessToken(auth.currentAccessToken());
  const tools = await processHandle.listTools();
  console.log(`Office MCP connected; discovered ${tools.length} tools.`);
  if (tools.some(tool => tool.name === 'get_me')) {
    await processHandle.callTool('get_me', {});
    console.log('Office MCP get_me completed successfully; response content was not printed.');
  }
} finally {
  await processHandle.stop().catch(() => {});
  auth.logout();
}

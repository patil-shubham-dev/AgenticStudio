import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { OfficeMcpProcess, resolveOfficeCommand, validateTools } from '../electron/office/mcp-process.cjs';

const fixture = path.join(import.meta.dirname, '..', 'scripts', 'office-mcp-fixture.cjs');
const launch = (args = []) => ({ command: process.execPath, args: [fixture, ...args] });

test('Office MCP command uses an explicit override or packaged resource', () => {
  assert.equal(resolveOfficeCommand({ command: 'C:\\office\\office365-mcp.exe' }).source, 'override');
  assert.equal(resolveOfficeCommand({ command: null, env: { OPENCLAUDE_OFFICE_MCP_COMMAND: 'C:\\office\\custom.exe' }, resourcesPath: null }).command, 'C:\\office\\custom.exe');
  const packaged = resolveOfficeCommand({ command: '', env: { OPENCLAUDE_OFFICE_MCP_DIR: 'C:\\office' }, resourcesPath: null, exists: file => file.endsWith('office365-mcp.exe') });
  assert.deepEqual(packaged, { command: path.join('C:\\office', 'office365-mcp.exe'), args: [], source: 'packaged' });
  const nested = resolveOfficeCommand({ command: '', env: {}, resourcesPath: 'C:\\resources', runtime: 'C:\\node.exe', exists: file => file.endsWith(path.join('office365-mcp', 'office365-mcp-stdio.mjs')) });
  assert.deepEqual(nested, { command: 'C:\\node.exe', args: [path.join('C:\\resources', 'office365-mcp', 'office365-mcp-stdio.mjs')], source: 'packaged' });
  assert.throws(() => resolveOfficeCommand({ command: '', env: {}, resourcesPath: 'C:\\resources', exists: () => false }), /configured explicitly/);
});

test('Office MCP initializes, lists tools, and maps tool failures', async t => {
  const mcp = new OfficeMcpProcess(launch());
  t.after(() => mcp.shutdown());
  const initialized = await mcp.initialize({ protocolVersion: '2025-06-18' });
  assert.equal(initialized.protocolVersion, '2025-06-18');
  assert.equal(initialized.serverInfo.name, 'office-fixture');
  const tools = await mcp.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['outlook_mail_search', 'onedrive_list']);
  assert.deepEqual(await mcp.setAccessToken('fixture-token'), { accepted: true });
  await assert.rejects(() => mcp.call('tools/call', { name: 'broken' }), error => error.code === -32000 && /fixture tool failure/.test(error.message));
  assert.deepEqual(await mcp.call('tools/call', { name: 'outlook_mail_search' }), { content: [{ type: 'text', text: 'ok' }] });
});

test('Office MCP rejects invalid catalogs and unconfigured tool names', () => {
  assert.throws(() => validateTools({ tools: [{ name: 'bad name' }] }), /invalid name/);
  assert.throws(() => validateTools({ tools: [{ name: 'a' }, { name: 'a' }] }), /duplicate/);
  assert.throws(() => validateTools({}), /invalid result/);
});

test('Office MCP times out stalled calls and survives a server crash', async t => {
  const stalled = new OfficeMcpProcess({ ...launch(), timeoutMs: 100 });
  t.after(() => stalled.shutdown());
  await assert.rejects(() => stalled.call('hang'), /timed out/);
  assert.deepEqual(await stalled.call('tools/list'), { tools: [{ name: 'outlook_mail_search', description: 'Search mail', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }, { name: 'onedrive_list', description: 'List files', inputSchema: { type: 'object' } }] });

  const crashed = new OfficeMcpProcess(launch());
  t.after(() => crashed.shutdown());
  await assert.rejects(() => crashed.call('crash'), /Office MCP exited \(7\)/);
  assert.equal(crashed.child, null);
  assert.deepEqual(await crashed.call('tools/list'), { tools: [{ name: 'outlook_mail_search', description: 'Search mail', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }, { name: 'onedrive_list', description: 'List files', inputSchema: { type: 'object' } }] });
});

test('Office MCP answers a server-initiated request and shuts down cleanly', async t => {
  const requests = [];
  const mcp = new OfficeMcpProcess({ ...launch(), onRequest: message => { requests.push(message.method); return { result: { roots: [] } }; } });
  t.after(() => mcp.shutdown());
  assert.deepEqual(await mcp.call('triggerRequest'), { triggered: true });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(requests, ['roots/list']);
  await mcp.shutdown();
  assert.equal(mcp.child, null);
});

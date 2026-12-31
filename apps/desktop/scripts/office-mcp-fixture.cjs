'use strict';

// Minimal newline-JSON MCP peer for Office lifecycle tests. It implements only
// the shapes the clone validates, never talks to Microsoft, and never handles a
// real credential.
const readline = require('node:readline');

const send = value => process.stdout.write(`${JSON.stringify(value)}\n`);
readline.createInterface({ input: process.stdin }).on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  const { id, method, params = {} } = message ?? {};
  if (method === 'notifications/initialized') return;
  if (method === 'initialize') {
    send({ jsonrpc: '2.0', id, result: { protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'office-fixture', version: '1.0.0' } } });
    return;
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: [
      { name: 'outlook_mail_search', description: 'Search mail', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
      { name: 'onedrive_list', description: 'List files', inputSchema: { type: 'object' } },
    ] } });
    return;
  }
  if (method === 'tools/call') {
    if (params.name === 'broken') send({ jsonrpc: '2.0', id, error: { code: -32000, message: 'fixture tool failure' } });
    else send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ok' }] } });
    return;
  }
  if (method === 'office/auth/setAccessToken') {
    send({ jsonrpc: '2.0', id, result: { accepted: params.accessToken === 'fixture-token' } });
    return;
  }
  if (method === 'crash') {
    process.exit(7);
  }
  if (method === 'triggerRequest') {
    send({ jsonrpc: '2.0', id: 900, method: 'roots/list', params: {} });
    send({ jsonrpc: '2.0', id, result: { triggered: true } });
    return;
  }
  // `hang` deliberately never answers; the client timeout covers it.
  if (method === 'hang') return;
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'unsupported fixture method' } });
});

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { checkSettings, normaliseSecurity, resolve } from '../dist/index.js';

const offline = (d) => resolve(d, { methods: ['dataset'] });

test('security spellings from common libraries', () => {
  assert.equal(normaliseSecurity(true), 'ssl');
  assert.equal(normaliseSecurity(false), 'none');
  assert.equal(normaliseSecurity('SSL/TLS'), 'ssl');
  assert.equal(normaliseSecurity('STARTTLS'), 'starttls');
  assert.equal(normaliseSecurity('banana'), null);
});

test('correct settings pass, and the sign-in note comes with them', async () => {
  const r = await offline('aol.com');
  const c = checkSettings(r, { protocol: 'smtp', host: 'smtp.aol.com', port: 465, security: 'ssl' });
  assert.equal(c.verdict, 'correct', JSON.stringify(c));
  assert.ok(c.notes.some((n) => n.startsWith('Sign-in:')));
});

test('wrong host, wrong port and the secure:true on 587 mistake are each named', async () => {
  const r = await offline('aol.com');
  const c = checkSettings(r, { protocol: 'smtp', host: 'smtp.aol.co', port: 587, security: true });
  assert.equal(c.verdict, 'wrong');
  assert.ok(c.problems.some((p) => p.includes('Host should be smtp.aol.com')));
  assert.ok(c.problems.some((p) => p.includes('handshake')));
});

test('STARTTLS on 465 is wrong even for an unknown domain', async () => {
  const r = await offline('no-such-provider.example');
  const c = checkSettings(r, { protocol: 'smtp', host: 'mail.no-such-provider.example', port: 465, security: 'starttls' });
  assert.equal(c.verdict, 'wrong');
  assert.equal(checkSettings(r, { protocol: 'smtp', host: 'x.example', port: 587, security: 'starttls' }).verdict, 'unverifiable');
});

test('a documented alternative port is accepted', async () => {
  const r = await offline('mailbox.org');
  const alt = r.smtp?.alternative;
  if (!alt) return; // dataset row without an alternative: nothing to test
  const c = checkSettings(r, { protocol: 'smtp', host: r.smtp.host, port: alt.port, security: alt.security });
  assert.notEqual(c.verdict, 'wrong', JSON.stringify(c));
  assert.ok(c.notes.some((n) => n.includes('alternative')));
});

test('a provider without client access is never "correct"', async () => {
  const r = await offline('tuta.com');
  assert.equal(r.clientAccess, false);
  assert.equal(checkSettings(r, { protocol: 'imap', host: 'imap.tuta.com', port: 993, security: 'ssl' }).verdict, 'wrong');
});

test('MCP server over stdio: initialize, list, call, errors', async () => {
  const child = spawn(process.execPath, ['dist/mcp.js']);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  send({ id: 3, method: 'tools/call', params: { name: 'get_email_settings', arguments: { address_or_domain: 'me@aol.com', offline: true } } });
  send({ id: 4, method: 'tools/call', params: { name: 'check_email_settings', arguments: { address_or_domain: 'aol.com', protocol: 'smtp', host: 'smtp.aol.com', port: 587, security: true, offline: true } } });
  send({ id: 5, method: 'tools/call', params: { name: 'list_email_providers', arguments: { search: 'tuta' } } });
  send({ id: 6, method: 'tools/call', params: { name: 'check_email_settings', arguments: { address_or_domain: 'aol.com', protocol: 'smtp', host: 'x', port: 99999 } } });
  send({ id: 7, method: 'no/such' });
  child.stdin.end();
  await new Promise((r) => child.on('close', r));
  const m = Object.fromEntries(out.trim().split('\n').map(JSON.parse).map((x) => [x.id, x]));
  assert.equal(Object.keys(m).length, 7);
  assert.match(m[1].result.instructions, /get_email_settings/);
  assert.match(m[1].result.serverInfo.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(m[2].result.tools.map((t) => t.name), ['get_email_settings', 'check_email_settings', 'list_email_providers']);
  assert.equal(m[3].result.structuredContent.provider, 'AOL Mail');
  assert.equal(m[3].result.structuredContent.confidence, 'documented');
  assert.equal(m[4].result.structuredContent.verdict, 'wrong');
  assert.ok(m[5].result.structuredContent.providers.some((p) => p.slug === 'tuta'));
  assert.equal(m[6].result.isError, true);
  assert.equal(m[7].error.code, -32601);
});

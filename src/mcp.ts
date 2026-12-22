#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { checkSettings, type Protocol } from './check.ts';
import { bundledDataset } from './dataset.ts';
import { resolve } from './resolve.ts';
import type { Method, Resolution } from './types.ts';

/**
 * `npx -y -p emails-help emails-help-mcp`
 *
 * A Model Context Protocol server over stdio, so AI assistants and coding
 * agents can look up mail settings instead of guessing them. It reads only
 * public data: the dataset bundled with this package, and, unless told not
 * to, the domain's own autoconfig files, Mozilla's ISPDB and its MX records.
 * It never asks for or receives a password.
 *
 * EMAILS_HELP_LIVE=1 makes it fetch the newest dataset from emails.help.
 */

const VERSION = process.env.EMAILS_HELP_PKG_VERSION ?? 'dev';
const LIVE = process.env.EMAILS_HELP_LIVE === '1';

const INSTRUCTIONS = `Email server settings from the emails.help dataset, read off each provider's own documentation.
Call get_email_settings before writing IMAP, POP3 or SMTP settings into code, a .env file or a mail app, and use its values instead of guessing.
- confidence "documented": the provider states the values. "inferred": matched through the domain's MX records; tell the user.
- client_access false: the provider offers no IMAP or SMTP at all. Do not configure one; say so.
- security_documented false: the provider does not say which encryption that port uses. Do not present a guess as fact.
- Repeat the "authentication" text to the user: many providers need an app password, not the account password.
Call check_email_settings to test settings that already exist, such as a config the user pasted or one you wrote.`;

const target = { type: 'string', description: 'An email address or domain, for example me@fastmail.com or example.com' };
const TOOLS = [
  {
    name: 'get_email_settings',
    title: 'Get email server settings',
    description: 'IMAP, POP3 and SMTP host, port and encryption for an email address or domain, with how the answer was found, how certain it is, sign-in requirements and the provider pages it comes from.',
    inputSchema: {
      type: 'object',
      required: ['address_or_domain'],
      properties: {
        address_or_domain: target,
        offline: { type: 'boolean', description: 'Use only the bundled dataset and make no network requests. Default false.' },
        allow_inference: { type: 'boolean', description: 'Allow a match through MX records for custom domains. Default true.' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'check_email_settings',
    title: 'Check email server settings',
    description: 'Checks a host, port and encryption setting against what the provider documents, and against rules that hold for every provider (such as STARTTLS on port 465). Returns correct, wrong or unverifiable, with each problem.',
    inputSchema: {
      type: 'object',
      required: ['address_or_domain', 'protocol', 'host', 'port'],
      properties: {
        address_or_domain: target,
        protocol: { type: 'string', enum: ['imap', 'pop3', 'smtp'] },
        host: { type: 'string' },
        port: { type: 'integer', minimum: 1, maximum: 65535 },
        security: { type: ['string', 'boolean'], description: 'ssl, tls, starttls or none; true and false as in Nodemailer\'s "secure".' },
        offline: { type: 'boolean', description: 'Use only the bundled dataset. Default false.' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'list_email_providers',
    title: 'List email providers',
    description: 'Mail services in the bundled dataset, with their domains and the date their settings were last checked. Optionally filtered by a search word.',
    inputSchema: { type: 'object', properties: { search: { type: 'string' } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

function brief(r: Resolution) {
  const { trail, checkedAt, input, ...rest } = r;
  return { ...rest, how: trail.map((t) => `${t.method}: ${t.outcome}${t.detail ? ` (${t.detail})` : ''}`) };
}

function summary(r: Resolution): string {
  if (!r.found) return `No settings found for ${r.domain}. Nothing was guessed.`;
  if (!r.clientAccess) return `${r.provider ?? r.domain} offers no IMAP or SMTP access.`;
  const s = (label: string, x: Resolution['imap']) => (x ? `${label} ${x.host}:${x.port ?? '?'} ${x.security ?? 'encryption not stated'}` : null);
  return [`${r.provider ?? r.domain} (${r.confidence}, via ${r.method})`, s('IMAP', r.imap), s('SMTP', r.smtp), s('POP3', r.pop3)].filter(Boolean).join('; ');
}

async function lookup(value: unknown, offline: unknown, inference: unknown): Promise<Resolution> {
  if (typeof value !== 'string' || !value.trim()) throw new Error('"address_or_domain" is required');
  let methods: Method[] | undefined = offline === true ? ['dataset'] : undefined;
  if (inference === false) methods = (methods ?? ['dataset', 'autoconfig', 'well-known', 'ispdb', 'autodiscover', 'mx']).filter((m) => m !== 'mx');
  return resolve(value, { methods, live: LIVE && offline !== true });
}

export async function callTool(name: string, args: Record<string, unknown> = {}): Promise<{ text: string; data: unknown }> {
  if (name === 'get_email_settings') {
    const r = await lookup(args.address_or_domain, args.offline, args.allow_inference);
    return { text: summary(r), data: brief(r) };
  }
  if (name === 'check_email_settings') {
    const protocol = args.protocol as Protocol;
    if (!['imap', 'pop3', 'smtp'].includes(protocol)) throw new Error('"protocol" must be imap, pop3 or smtp');
    if (typeof args.host !== 'string' || !args.host.trim()) throw new Error('"host" is required');
    const port = Number(args.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('"port" must be a whole number from 1 to 65535');
    const r = await lookup(args.address_or_domain, args.offline, true);
    const c = checkSettings(r, { protocol, host: args.host, port, security: args.security as string | boolean | null | undefined });
    return { text: `${c.verdict.toUpperCase()}${c.problems.length ? ': ' + c.problems.join(' ') : ''}`, data: c };
  }
  if (name === 'list_email_providers') {
    const q = typeof args.search === 'string' ? args.search.trim().toLowerCase() : '';
    const rows = bundledDataset().providers
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.slug.includes(q) || p.domains.some((d) => d.includes(q)))
      .map((p) => ({ slug: p.slug, name: p.name, domains: p.domains, client_access: p.client_access, verified: p.verified, guide: p.guide }));
    return { text: `${rows.length} provider${rows.length === 1 ? '' : 's'}`, data: { count: rows.length, providers: rows } };
  }
  throw new Error(`Unknown tool: ${name}`);
}

type Message = { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: Record<string, any> };

export async function handle(m: Message): Promise<object | null> {
  if (m.id === undefined || m.id === null) return null; // notifications need no answer
  const reply = (result: object) => ({ jsonrpc: '2.0', id: m.id, result });
  switch (m.method) {
    case 'initialize':
      return reply({
        protocolVersion: typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'emails-help', title: 'Emails.help email settings', version: VERSION },
        instructions: INSTRUCTIONS,
      });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      try {
        const out = await callTool(String(m.params?.name), m.params?.arguments ?? {});
        return reply({ content: [{ type: 'text', text: `${out.text}\n\n${JSON.stringify(out.data, null, 2)}` }], structuredContent: out.data });
      } catch (e) {
        return reply({ isError: true, content: [{ type: 'text', text: (e as Error).message }] });
      }
    }
    default:
      return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } };
  }
}

function main(): void {
  const send = (o: object) => process.stdout.write(JSON.stringify(o) + '\n');
  const pending: Promise<void>[] = [];
  createInterface({ input: process.stdin })
    .on('line', (line) => {
      if (!line.trim()) return;
      let m: Message;
      try { m = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
      pending.push(handle(m).then((r) => { if (r) send(r); }));
    })
    .on('close', () => { void Promise.all(pending); });
}

if (process.argv[1] && /emails-help-mcp|mcp\.(c?js|ts)$/.test(process.argv[1])) main();

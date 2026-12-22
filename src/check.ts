import type { Resolution, Security, Server, SmtpServer } from './types.ts';

/**
 * Checks settings someone is about to use (a .env file, a mail app, code an
 * AI agent just wrote) against what the provider documents.
 *
 * Two kinds of problem are reported. Some are wrong for every provider, such
 * as STARTTLS on port 465, which no server answers. The rest are differences
 * from the provider's own documentation. A check never says "correct" for a
 * value the provider does not state: it says so instead.
 */

export type Protocol = 'imap' | 'pop3' | 'smtp';
export type Verdict = 'correct' | 'wrong' | 'unverifiable';

export interface CheckInput {
  protocol: Protocol;
  host: string;
  port: number;
  /**
   * Accepts the spellings libraries use: `ssl`, `tls`, `implicit`, `secure`
   * and `true` mean implicit TLS; `starttls` means upgrade after connecting;
   * `none`, `plain` and `false` mean no encryption. `null` means not given.
   */
  security?: string | boolean | null;
}

export interface CheckResult {
  verdict: Verdict;
  problems: string[];
  notes: string[];
  /** What the provider documents for this protocol, when it documents it. */
  expected: Server | SmtpServer | null;
  provider: string | null;
  confidence: Resolution['confidence'];
  sources: string[];
}

export function normaliseSecurity(value: string | boolean | null | undefined): Security {
  if (value === undefined || value === null || value === '') return null;
  if (value === true) return 'ssl';
  if (value === false) return 'none';
  const v = String(value).trim().toLowerCase().replace(/[\s_/-]+/g, '');
  if (['ssl', 'tls', 'ssltls', 'implicit', 'implicittls', 'secure', 'true'].includes(v)) return 'ssl';
  if (['starttls', 'tlsstarttls', 'explicit', 'explicittls'].includes(v)) return 'starttls';
  if (['none', 'plain', 'plaintext', 'false', 'off', 'insecure'].includes(v)) return 'none';
  return null;
}

const IMPLICIT_PORTS: Record<Protocol, number> = { imap: 993, pop3: 995, smtp: 465 };
const STARTTLS_PORTS: Record<Protocol, number[]> = { imap: [143], pop3: [110], smtp: [587, 25, 2525] };
const LABEL: Record<Protocol, string> = { imap: 'IMAP', pop3: 'POP3', smtp: 'SMTP' };

/** Problems that hold for every provider, whatever it documents. */
function protocolProblems(input: CheckInput, security: Security): string[] {
  const out: string[] = [];
  const name = LABEL[input.protocol];
  if (security === 'starttls' && input.port === IMPLICIT_PORTS[input.protocol]) {
    out.push(`Port ${input.port} expects TLS from the first byte, not STARTTLS. Use implicit TLS (often "SSL", or secure: true) on ${input.port}.`);
  }
  if (security === 'ssl' && STARTTLS_PORTS[input.protocol].includes(input.port)) {
    out.push(`Port ${input.port} starts unencrypted and upgrades with STARTTLS. Implicit TLS (secure: true) on it fails with a handshake error; use STARTTLS (secure: false with requireTLS) or port ${IMPLICIT_PORTS[input.protocol]}.`);
  }
  if (security === 'none') {
    out.push(`${name} without encryption sends the password in clear text. Use TLS.`);
  }
  if (input.protocol === 'smtp' && input.port === 25) {
    out.push('Port 25 is for server-to-server delivery. Mail apps and code should submit on 587 or 465; many networks block 25 outright.');
  }
  return out;
}

export function checkSettings(resolution: Resolution, input: CheckInput): CheckResult {
  const security = normaliseSecurity(input.security);
  const host = input.host.trim().toLowerCase().replace(/\.$/, '');
  const result: CheckResult = {
    verdict: 'unverifiable',
    problems: protocolProblems(input, security),
    notes: [],
    expected: null,
    provider: resolution.provider,
    confidence: resolution.confidence,
    sources: resolution.sources,
  };
  if (input.security !== undefined && input.security !== null && security === null) {
    result.notes.push(`"${input.security}" is not a security setting this check recognises (ssl, starttls or none).`);
  }

  if (!resolution.found) {
    result.notes.push(`No documented settings were found for ${resolution.domain}, so only general ${LABEL[input.protocol]} rules were checked.`);
    if (result.problems.length) result.verdict = 'wrong';
    return result;
  }
  if (!resolution.clientAccess) {
    result.problems.push(`${resolution.provider ?? resolution.domain} offers no ${LABEL[input.protocol]} access, so no host or port will work. Use the provider's own apps or its export tools.`);
    result.verdict = 'wrong';
    return result;
  }

  const expected = resolution[input.protocol];
  result.expected = expected;
  if (expected === null) {
    result.problems.push(`${resolution.provider ?? resolution.domain} does not document ${LABEL[input.protocol]} access.`);
    result.verdict = 'wrong';
    return result;
  }

  if (host !== expected.host.toLowerCase()) {
    result.problems.push(`Host should be ${expected.host}, not ${host}.`);
  }

  const alt = input.protocol === 'smtp' ? (expected as SmtpServer).alternative : undefined;
  const onMain = expected.port === null || input.port === expected.port;
  const onAlt = alt !== undefined && alt.port !== null && input.port === alt.port;
  const wantSecurity = onAlt ? alt!.security : expected.security;

  if (!onMain && !onAlt) {
    const ports = [expected.port, alt?.port].filter((p) => p !== null && p !== undefined).join(' or ');
    result.problems.push(`Port should be ${ports}, not ${input.port}.`);
  } else if (onAlt) {
    result.notes.push(`Port ${input.port} is the provider's documented alternative.`);
  }
  if (expected.port === null) result.notes.push(`${resolution.provider ?? 'The provider'} does not state the ${LABEL[input.protocol]} port.`);

  const securityStated = onAlt ? alt!.security !== null : expected.securityDocumented && expected.security !== null;
  if (security !== null && securityStated && wantSecurity !== null && security !== wantSecurity && (onMain || onAlt)) {
    result.problems.push(`Encryption on port ${input.port} should be ${wantSecurity === 'ssl' ? 'implicit TLS (SSL)' : wantSecurity.toUpperCase()}, not ${security === 'ssl' ? 'implicit TLS' : security}.`);
  }
  if (!securityStated) result.notes.push(`${resolution.provider ?? 'The provider'} does not say which encryption port ${input.port} uses, so that part cannot be confirmed.`);
  if (security === null) result.notes.push('No encryption setting was given, so it was not checked.');

  if (resolution.confidence === 'inferred') {
    result.notes.push('These settings were matched through the domain\'s MX records. The provider documents them; that this domain uses that provider is inferred.');
  }
  if (resolution.authentication) result.notes.push(`Sign-in: ${resolution.authentication}`);

  result.problems = [...new Set(result.problems)];
  result.verdict = result.problems.length ? 'wrong' : securityStated && security !== null && expected.port !== null ? 'correct' : 'unverifiable';
  if (result.verdict === 'unverifiable' && !result.problems.length && host === expected.host.toLowerCase() && (onMain || onAlt)) {
    result.notes.unshift('Host and port match the provider\'s documentation.');
  }
  return result;
}

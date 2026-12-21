import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

export interface SecretValue {
  name: string;
  value: string;
}

/** Shorter secret values are not redacted: they would garble ordinary text. */
export const MIN_REDACT_LENGTH = 4;
/** Each line of a multi-line secret (PEM keys, JSON) is redacted on its own. */
export const MIN_REDACT_LINE_LENGTH = 8;
/** Base64 forms shorter than this could match unrelated text. */
const MIN_BASE64_LENGTH = 8;

const UNICODE_ESCAPE_RE = /[\u0080-\uffff]/g;

function lowerHex(encoded: string): string {
  return encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
}

/** The value as it appears inside a JSON string, for common JSON encoders. */
function jsonForms(value: string): string[] {
  const json = JSON.stringify(value).slice(1, -1);
  // Python's json.dumps escapes non-ASCII by default; PHP also escapes '/'.
  const ascii = json.replace(
    UNICODE_ESCAPE_RE,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  return [json, ascii, json.replace(/\//g, '\\/'), ascii.replace(/\//g, '\\/')];
}

/** The value percent-encoded for URLs and form bodies. */
function urlForms(value: string): string[] {
  let component: string;
  try {
    component = encodeURIComponent(value);
  } catch {
    return []; // lone surrogates cannot be percent-encoded
  }
  // RFC 3986 encoders also escape !'()*; Python's quote() keeps '/'.
  const strict = component.replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const pathSafe = component.replace(/%2F/g, '/');
  // application/x-www-form-urlencoded: spaces become '+'.
  const form = new URLSearchParams([['', value]]).toString().slice(1);
  const forms = [component, strict, pathSafe, form, component.replace(/%20/g, '+')];
  return [...forms, ...forms.map(lowerHex)];
}

/**
 * The value in base64 when it was encoded on its own, as `echo $X | base64`
 * or `echo -n $X | base64` print it. The prefix of whole 3-byte groups also
 * matches when more data was encoded right after the value.
 */
function base64Forms(value: string): string[] {
  const out: string[] = [];
  for (const input of [value, `${value}\n`]) {
    const bytes = Buffer.from(input, 'utf8');
    const std = bytes.toString('base64');
    out.push(std, std.replace(/=+$/, ''), bytes.toString('base64url'));
  }
  const bytes = Buffer.from(value, 'utf8');
  const whole = bytes.subarray(0, Math.floor(bytes.length / 3) * 3);
  if (whole.length > 0) out.push(whole.toString('base64'), whole.toString('base64url'));
  return out.filter((form) => form.length >= MIN_BASE64_LENGTH);
}

/** Every form of a secret value that the scrubber looks for, longest first. */
export function secretForms(value: string): string[] {
  const forms = new Set<string>();
  if (value.length >= MIN_REDACT_LENGTH) {
    forms.add(value);
    for (const form of [...jsonForms(value), ...urlForms(value)]) {
      if (form.length >= MIN_REDACT_LENGTH) forms.add(form);
    }
    for (const form of base64Forms(value)) forms.add(form);
  }
  if (/\r?\n/.test(value)) {
    for (const line of value.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length >= MIN_REDACT_LINE_LENGTH) forms.add(trimmed);
    }
  }
  return [...forms].sort((a, b) => b.length - a.length);
}

export interface SecretScrubber {
  /** False when there is nothing to look for. */
  readonly active: boolean;
  /** Replaces every known form of every secret with `[redacted:NAME]`. */
  redact(text: string): string;
  /** Like `redact`, and also reports which secrets were found. */
  scrub(text: string): { text: string; names: string[] };
  /** Names of the secrets that occur in the text, in any known form. */
  find(text: string): string[];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Finds secret values in text: as plain text, JSON-escaped, URL- or
 * form-encoded, and base64-encoded on their own. Matching is literal, so a
 * value that was transformed in any other way (split, reversed, encrypted,
 * encoded together with other data) is not found.
 */
export function createSecretScrubber(secrets: SecretValue[]): SecretScrubber {
  const owner = new Map<string, string>();
  for (const secret of secrets) {
    for (const form of secretForms(secret.value)) {
      if (!owner.has(form)) owner.set(form, secret.name);
    }
  }
  if (owner.size === 0) {
    return {
      active: false,
      redact: (text) => text,
      scrub: (text) => ({ text, names: [] }),
      find: () => [],
    };
  }
  // Longest first, so a form that contains another is replaced whole.
  const pattern = [...owner.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
  // String.replace resets lastIndex of a global regex, so one instance is reusable.
  const regex = new RegExp(pattern, 'g');
  const scrub = (text: string) => {
    const names = new Set<string>();
    const out = text.replace(regex, (match) => {
      const name = owner.get(match) ?? 'secret';
      names.add(name);
      return `[redacted:${name}]`;
    });
    return { text: out, names: [...names] };
  };
  return {
    active: true,
    redact: (text) => (text ? scrub(text).text : text),
    scrub,
    find: (text) => (text ? scrub(text).names : []),
  };
}

// ---------------------------------------------------------------------------
// Redaction list for the vm_bridge process
// ---------------------------------------------------------------------------

/**
 * The bridge runs as its own process, started by the worker CLI. It reads the
 * task's secret values from a private file on the host (never from the
 * sandbox, which the agent controls), so it can scrub tool output before the
 * worker CLI sends it to the model provider.
 */
interface RedactionFileBody {
  v: 1;
  secrets: SecretValue[];
}

export interface RedactionHit {
  tool: string;
  kind: 'redacted' | 'withheld';
  names: string[];
  at: string;
}

const TASK_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
/** Stop recording hits past this size; the counts are only for the usage log. */
const MAX_HITS_FILE_BYTES = 256 * 1024;

export function redactionDir(dataDir: string): string {
  return join(dataDir, 'redact');
}

export function hitsFilePath(redactFile: string): string {
  return redactFile.replace(/\.json$/, '') + '.hits.jsonl';
}

/** Writes the task's secret values to a 0600 file in a 0700 directory. */
export function writeRedactionFile(
  dataDir: string,
  taskId: string,
  secrets: SecretValue[],
): string {
  if (!TASK_ID_RE.test(taskId)) throw new Error(`Unexpected task id: ${taskId}`);
  const dir = redactionDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = join(dir, `${taskId}.json`);
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  const body: RedactionFileBody = { v: 1, secrets };
  writeFileSync(tmp, JSON.stringify(body), { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
  rmSync(hitsFilePath(file), { force: true });
  return file;
}

/** Reads a redaction list; throws when it is missing or malformed. */
export function readRedactionFile(file: string): SecretValue[] {
  if (!file.endsWith('.json') || !statSync(file).isFile()) {
    throw new Error(`Not a redaction file: ${file}`);
  }
  const body = JSON.parse(readFileSync(file, 'utf8')) as Partial<RedactionFileBody>;
  if (body.v !== 1 || !Array.isArray(body.secrets)) {
    throw new Error(`Unsupported redaction file format: ${file}`);
  }
  return body.secrets.filter(
    (s): s is SecretValue =>
      typeof s?.name === 'string' && typeof s?.value === 'string',
  );
}

/** Appends one hit for the usage log. Best effort: a failure never blocks output. */
export function appendRedactionHit(redactFile: string, hit: Omit<RedactionHit, 'at'>): void {
  try {
    const file = hitsFilePath(redactFile);
    if (existsSync(file) && statSync(file).size > MAX_HITS_FILE_BYTES) return;
    const line = JSON.stringify({ ...hit, at: new Date().toISOString() });
    appendFileSync(file, `${line}\n`, { mode: 0o600 });
  } catch {
    // the usage log is informational
  }
}

export function readRedactionHits(redactFile: string): RedactionHit[] {
  const file = hitsFilePath(redactFile);
  if (!existsSync(file)) return [];
  const hits: RedactionHit[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const hit = JSON.parse(line) as RedactionHit;
      if (typeof hit.tool === 'string' && Array.isArray(hit.names)) hits.push(hit);
    } catch {
      // skip a torn line
    }
  }
  return hits;
}

export function removeRedactionFiles(redactFile: string): void {
  rmSync(redactFile, { force: true });
  rmSync(hitsFilePath(redactFile), { force: true });
}

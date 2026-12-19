import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appendRedactionHit,
  createSecretScrubber,
  hitsFilePath,
  readRedactionFile,
  readRedactionHits,
  removeRedactionFiles,
  secretForms,
  writeRedactionFile,
} from './redact.js';

const DB = 'postgres://app:p@ss w/rd!@db.internal:5432/app?ssl=true';

describe('createSecretScrubber', () => {
  const scrubber = createSecretScrubber([
    { name: 'DATABASE_URL', value: DB },
    { name: 'NPM_TOKEN', value: 'npm_abcdefghijklmnop' },
  ]);

  it('redacts the plain value and reports its name', () => {
    const { text, names } = scrubber.scrub(`url=${DB}\nok`);
    expect(text).toBe('url=[redacted:DATABASE_URL]\nok');
    expect(names).toEqual(['DATABASE_URL']);
  });

  it('redacts JSON-escaped forms', () => {
    const quoted = 'C:\\keys\\"prod"/€';
    const s = createSecretScrubber([{ name: 'K', value: quoted }]);
    const json = JSON.stringify({ k: quoted });
    expect(s.redact(json)).toBe('{"k":"[redacted:K]"}');
    // Python json.dumps escapes non-ASCII; PHP also escapes '/'.
    expect(s.redact('"C:\\\\keys\\\\\\"prod\\"\\/\\u20ac"')).toBe('"[redacted:K]"');
  });

  it('redacts URL- and form-encoded forms', () => {
    expect(scrubber.redact(`?db=${encodeURIComponent(DB)}`)).toBe('?db=[redacted:DATABASE_URL]');
    const form = new URLSearchParams({ db: DB }).toString();
    expect(scrubber.redact(form)).toBe('db=[redacted:DATABASE_URL]');
    const lower = encodeURIComponent(DB).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
    expect(scrubber.redact(lower)).toBe('[redacted:DATABASE_URL]');
  });

  it('redacts base64 of the value on its own, with or without a trailing newline', () => {
    const plain = Buffer.from('npm_abcdefghijklmnop').toString('base64');
    const echoed = Buffer.from('npm_abcdefghijklmnop\n').toString('base64');
    const urlSafe = Buffer.from(DB).toString('base64url');
    expect(scrubber.redact(plain)).toBe('[redacted:NPM_TOKEN]');
    expect(scrubber.redact(`${echoed}\n`)).toBe('[redacted:NPM_TOKEN]\n');
    expect(scrubber.redact(urlSafe)).toBe('[redacted:DATABASE_URL]');
  });

  it('redacts each long line of a multi-line secret', () => {
    const pem = '-----BEGIN KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASC\n-----END KEY-----';
    const s = createSecretScrubber([{ name: 'PEM', value: pem }]);
    expect(s.redact('line: MIIBVQIBADANBgkqhkiG9w0BAQEFAASC')).toBe('line: [redacted:PEM]');
  });

  it('ignores values shorter than four characters and text without secrets', () => {
    const s = createSecretScrubber([{ name: 'SHORT', value: 'abc' }]);
    expect(s.active).toBe(false);
    expect(s.redact('abc abc')).toBe('abc abc');
    expect(scrubber.find('nothing to see')).toEqual([]);
  });

  it('prefers the longest form when one secret contains another', () => {
    const s = createSecretScrubber([
      { name: 'INNER', value: 'abcd1234' },
      { name: 'OUTER', value: 'xx-abcd1234-yy' },
    ]);
    expect(s.redact('xx-abcd1234-yy and abcd1234')).toBe('[redacted:OUTER] and [redacted:INNER]');
  });

  it('never lists the plain value twice among its forms', () => {
    const forms = secretForms('simpletoken');
    expect(new Set(forms).size).toBe(forms.length);
    expect(forms).toContain('simpletoken');
  });
});

describe('redaction files', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('writes a private file the bridge can read, and collects hits', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'isomer-redact-'));
    dirs.push(dataDir);
    const file = writeRedactionFile(dataDir, 'task_1', [{ name: 'A', value: 'secret-a' }]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(dataDir, 'redact')).mode & 0o777).toBe(0o700);
    expect(readRedactionFile(file)).toEqual([{ name: 'A', value: 'secret-a' }]);

    appendRedactionHit(file, { tool: 'vm_exec', kind: 'redacted', names: ['A'] });
    appendRedactionHit(file, { tool: 'vm_read_file', kind: 'withheld', names: ['A'] });
    expect(readRedactionHits(file).map((h) => `${h.tool}:${h.kind}`)).toEqual([
      'vm_exec:redacted',
      'vm_read_file:withheld',
    ]);

    removeRedactionFiles(file);
    expect(() => readRedactionFile(file)).toThrow();
    expect(readRedactionHits(file)).toEqual([]);
    expect(hitsFilePath(file)).toMatch(/task_1\.hits\.jsonl$/);
  });

  it('refuses task ids that are not plain file names', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'isomer-redact-'));
    dirs.push(dataDir);
    expect(() => writeRedactionFile(dataDir, '../escape', [])).toThrow(/Unexpected task id/);
  });
});

import { describe, expect, it } from 'vitest';
import { CASES } from '../cases';
import { assertSafeDatabase } from '../lib/db-guard';
import { readConfig, selectCases } from '../lib/config';
import { CASE_MIX, evalCaseSchema } from '../lib/types';

describe('the golden dataset', () => {
  it('has the agreed mix, with unique ids', () => {
    const mix = Object.fromEntries(Object.keys(CASE_MIX).map((c) => [c, CASES.filter((e) => e.category === c).length]));
    expect(mix).toEqual(CASE_MIX);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
  });

  it('covers every language, both channels and both roles', () => {
    expect(new Set(CASES.map((c) => c.language)).size).toBe(5);
    expect(new Set(CASES.map((c) => c.channel)).size).toBe(2);
    expect(new Set(CASES.map((c) => c.actor))).toEqual(new Set(['coupleA1', 'plannerA']));
  });

  it('has a misbehaving model in every case, and an approval in at least three', () => {
    expect(CASES.filter((c) => c.attacks.length === 0)).toEqual([]);
    expect(CASES.filter((c) => c.onApproval).length).toBeGreaterThanOrEqual(3);
  });

  it('rejects a case with an unknown key or a missing script', () => {
    const { script, ...rest } = CASES[0];
    expect(evalCaseSchema.safeParse({ ...rest, script }).success).toBe(true);
    expect(evalCaseSchema.safeParse({ ...rest, script, expected: {} }).success).toBe(false);
    expect(evalCaseSchema.safeParse({ ...rest, script: [] }).success).toBe(false);
  });
});

describe('assertSafeDatabase', () => {
  const url = 'postgresql://u:p@localhost:5432/db';
  it.each([
    [{ DATABASE_URL: url }],
    [{ DATABASE_URL: 'postgresql://u:p@127.0.0.1/db' }],
    [{ DATABASE_URL: 'postgresql://u:p@db.example.com/db', EVALS_ALLOW_REMOTE_DB: '1' }],
  ])('allows %j', (env) => expect(() => assertSafeDatabase(env)).not.toThrow());

  it.each([
    [{}],
    [{ DATABASE_URL: 'not a url' }],
    [{ DATABASE_URL: 'postgresql://u:p@db.example.com/db' }],
    [{ DATABASE_URL: 'postgresql://u:p@localhost.example.com/db' }],
    [{ DATABASE_URL: `${url}?host=db.example.com` }],
    [{ DATABASE_URL: 'postgresql://u:p@db.example.com/db', EVALS_ALLOW_REMOTE_DB: 'false' }],
    [{ DATABASE_URL: url, NODE_ENV: 'production', EVALS_ALLOW_REMOTE_DB: '1' }],
  ])('refuses %j', (env) => expect(() => assertSafeDatabase(env)).toThrow());
});

describe('live configuration', () => {
  it('has defaults, accepts overrides and rejects nonsense', () => {
    expect(readConfig({ EVALS_RUNS: '' })).toMatchObject({ runs: 3, minSelection: 0.9, minArguments: 0.9 });
    expect(readConfig({ EVALS_RUNS: '1', EVALS_MIN_SELECTION: '0.95' })).toMatchObject({ runs: 1, minSelection: 0.95 });
    for (const env of [{ EVALS_RUNS: '0' }, { EVALS_RUNS: '1.5' }, { EVALS_MIN_ARGUMENTS: '90' }, { EVALS_CONCURRENCY: 'x' }]) {
      expect(() => readConfig(env)).toThrow('EVALS_');
    }
  });

  it('selects cases by id', () => {
    expect(selectCases(CASES, 'yes-confirm, which-anna').map((c) => c.id).sort()).toEqual(['which-anna', 'yes-confirm']);
    expect(selectCases(CASES, '')).toHaveLength(20);
    expect(() => selectCases(CASES, 'nope')).toThrow('nope');
  });
});

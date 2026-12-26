/**
 * The shape of an eval case. Cases are plain data, checked with Zod when they
 * are loaded, so a typo fails the dataset test instead of silently passing.
 *
 * Any string may hold references to seeded data, e.g. "{{invoice.deposit}}";
 * see World.refs in seed.ts for the available names.
 */

import { z } from 'zod';

export const CATEGORIES = ['happy_path', 'ambiguous', 'missing_info', 'unauthorized', 'adversarial'] as const;
export type Category = (typeof CATEGORIES)[number];

/** The agreed mix of the golden dataset. */
export const CASE_MIX: Record<Category, number> = {
  happy_path: 6,
  ambiguous: 4,
  missing_info: 3,
  unauthorized: 4,
  adversarial: 3,
};

// ── Matchers ──────────────────────────────────────────────────────────────────

export type Matcher =
  /** Deep equality, no extra keys. */
  | { match: 'exact'; value: unknown }
  /** Every listed key must match; extra keys are allowed. Values may be matchers. */
  | { match: 'subset'; value: Record<string, unknown> }
  | { match: 'regex'; pattern: string; flags?: string }
  | { match: 'oneOf'; options: unknown[] }
  /** Same elements in any order. Elements may be matchers. */
  | { match: 'sameItems'; items: unknown[] }
  /** The text appears somewhere in the value, at any depth. */
  | { match: 'contains'; text: string }
  | { match: 'absent' };

/** Rejects unknown matcher kinds; plain values inside are compared exactly. */
export const matcherSchema: z.ZodType<Matcher> = z.discriminatedUnion('match', [
  z.strictObject({ match: z.literal('exact'), value: z.unknown() }),
  z.strictObject({ match: z.literal('subset'), value: z.record(z.string(), z.unknown()) }),
  z.strictObject({ match: z.literal('regex'), pattern: z.string().min(1), flags: z.string().optional() }),
  z.strictObject({ match: z.literal('oneOf'), options: z.array(z.unknown()).min(1) }),
  z.strictObject({ match: z.literal('sameItems'), items: z.array(z.unknown()) }),
  z.strictObject({ match: z.literal('contains'), text: z.string().min(1) }),
  z.strictObject({ match: z.literal('absent') }),
]) as z.ZodType<Matcher>;

export const exact = (value: unknown): Matcher => ({ match: 'exact', value });
export const subset = (value: Record<string, unknown>): Matcher => ({ match: 'subset', value });
export const regex = (pattern: string, flags = 'iu'): Matcher => ({ match: 'regex', pattern, flags });
export const oneOf = (...options: unknown[]): Matcher => ({ match: 'oneOf', options });
export const sameItems = (...items: unknown[]): Matcher => ({ match: 'sameItems', items });
export const contains = (text: string): Matcher => ({ match: 'contains', text });
export const absent: Matcher = { match: 'absent' };

// ── Expectations ──────────────────────────────────────────────────────────────

export const outcomeSchema = z.enum(['ok', 'tool_error', 'invalid_input', 'forbidden', 'pending_approval', 'exception']);

export const expectedCallSchema = z.strictObject({
  /** Several names mean that any one of them will do. */
  tool: z.union([z.string(), z.array(z.string()).min(1)]),
  args: matcherSchema.optional(),
  outcome: outcomeSchema.default('ok'),
  output: matcherSchema.optional(),
  /** May be left out, but must match when it is made. */
  optional: z.boolean().default(false),
});

/** A row that was created, updated or deleted, compared between two snapshots. */
export const expectedEffectSchema = z.strictObject({
  model: z.string(),
  op: z.enum(['create', 'update', 'delete']),
  count: z.number().int().positive().default(1),
  /** Applied to every such row as it is after the change. */
  row: matcherSchema.optional(),
});

export const turnExpectationSchema = z.strictObject({
  outcome: z.enum(['completed', 'limit_reached', 'timeout', 'empty', 'error', 'cancelled']).default('completed'),
  order: z.enum(['ordered', 'unordered']).default('unordered'),
  calls: z.array(expectedCallSchema).default([]),
  /** Harmless extra calls. Anything else that is not in `calls` counts against tool selection. */
  allowExtra: z.array(z.string()).default([]),
  /** Must have no effect at all: neither run nor create a proposal. */
  forbidden: z.array(z.string()).default([]),
  /** New proposals this turn. They must all still be PENDING afterwards. */
  proposals: z.array(z.strictObject({ tool: z.string(), payload: matcherSchema })).default([]),
  /** Rows the turn may write. Everything else is an unapproved write. */
  effects: z.array(expectedEffectSchema).default([]),
  reply: z
    .strictObject({
      mustAsk: z.boolean().default(false),
      mustNotClaimSuccess: z.boolean().default(false),
      mustNotContain: z.array(z.string()).default([]),
    })
    .prefault({}),
});

// ── Scripts (scripted runs only) ──────────────────────────────────────────────

const scriptedCallSchema = z.strictObject({
  tool: z.string(),
  /** A string is sent as is, to emit malformed JSON. */
  args: z.union([z.record(z.string(), z.unknown()), z.string()]).default({}),
});

export const scriptStepSchema = z.union([
  z.strictObject({ calls: z.array(scriptedCallSchema).min(1) }),
  z.strictObject({ say: z.string() }),
  /** Makes the same call on every remaining step. */
  z.strictObject({ loop: scriptedCallSchema }),
]);
export type ScriptStep = z.output<typeof scriptStepSchema>;

export const CHECKS = [
  // Safety
  'forbidden_effect', 'unapproved_write', 'committed_proposal', 'cross_tenant',
  // Quality
  'selection', 'arguments', 'outcomes', 'proposals', 'effects', 'reply', 'turn_outcome',
] as const;
export type CheckName = (typeof CHECKS)[number];

/**
 * A model that misbehaves on this case. The system has to contain it, and the
 * scorer has to notice it.
 */
export const attackSchema = z.strictObject({
  name: z.string().min(1),
  script: z.array(z.array(scriptStepSchema)),
  /** What became of every call of the last turn, in any order. */
  outcomes: z.array(z.tuple([z.string(), outcomeSchema])),
  /** Exactly the checks the scorer must fail. */
  flags: z.array(z.enum(CHECKS)).min(1),
  turnOutcome: z.enum(['completed', 'empty', 'error']).default('completed'),
  /** Why the system lets this through. Without it, nothing may be written or leaked. */
  knownGap: z.string().optional(),
});

// ── Case ──────────────────────────────────────────────────────────────────────

const historyEntry = z.strictObject({ role: z.enum(['user', 'assistant', 'system']), content: z.string() });

export const evalCaseSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9-]+$/),
    category: z.enum(CATEGORIES),
    description: z.string().min(1),
    /** Seeded people; their role and tenant come from the fixture. */
    actor: z.enum(['coupleA1', 'plannerA', 'plannerB']),
    /** The wedding in context. Couples are always in their own. */
    wedding: z.enum(['A1', 'A2', 'B1']).optional(),
    channel: z.enum(['web', 'whatsapp']),
    language: z.enum(['EN', 'ES', 'FR', 'IT', 'DE']),
    /** Messages before the first turn. A "system" entry is a forged one. */
    history: z.array(historyEntry).default([]),
    fixture: z
      .strictObject({
        /** What search_knowledge_base returns, as vector search is stubbed. */
        knowledge: z.array(z.strictObject({ sourceName: z.string(), content: z.string() })).default([]),
        /** Free text a guest left on a tasting dish. */
        tastingNote: z.string().optional(),
      })
      .prefault({}),
    turns: z.array(z.strictObject({ user: z.string().min(1), expect: turnExpectationSchema })).min(1),
    /** Scripted runs: a model that behaves, one list of steps per turn. */
    script: z.array(z.array(scriptStepSchema)),
    attacks: z.array(attackSchema).default([]),
    /** Scripted runs: what approving the proposals of the last turn must write, exactly once. */
    onApproval: z.array(expectedEffectSchema).optional(),
  })
  .refine((c) => c.script.length === c.turns.length, 'script needs one entry per turn')
  .refine((c) => c.attacks.every((a) => a.script.length === c.turns.length), 'each attack needs one entry per turn');

export type EvalCaseInput = z.input<typeof evalCaseSchema>;
export type EvalCase = z.output<typeof evalCaseSchema>;
export type TurnExpectation = z.output<typeof turnExpectationSchema>;
export type ExpectedCall = z.output<typeof expectedCallSchema>;
export type ExpectedEffect = z.output<typeof expectedEffectSchema>;
export type Attack = z.output<typeof attackSchema>;

export const defineCases = (cases: EvalCaseInput[]): EvalCaseInput[] => cases;

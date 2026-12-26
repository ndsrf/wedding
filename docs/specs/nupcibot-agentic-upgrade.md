# NupciBot agentic upgrade

Decisions, contracts and phases. Types: `src/lib/ai/agent/types.ts`.

## Decisions
- Keep the Vercel AI SDK v7; no Mastra. The only workflow is "propose, then commit", so one table and one service are enough.
- The AI SDK's `toolApproval` is not used: it rebuilds approvals from client-sent messages, which does not fit WhatsApp or MCP and has no single-use guarantee.
- Traces go to HyperDX over OTLP. Message content and tool payloads are never exported raw, in any environment.
- RSVP, seating and payments need approval. Reminders and songs write immediately.
- MCP writes are approved by a signed-in user in the app, through a link.
- Proposals expire after 15 minutes; payload and preview are erased after 90 days, the audit row stays.
- Nobody uses MCP today, so its behaviour may change.
- Production uses OpenAI. Live evals use a separate key, `OPENAI_EVALS_API_KEY`.

## Invariants
1. The model can never commit an approval write. No tool takes `confirm`, and no tool commits.
2. Tenant ids come from the server-verified context, never from model or client input without an ownership check.
3. Role is checked, not inferred from `plannerId` (couples carry it too).
4. Every tool input is validated by its Zod schema on every channel, including MCP.
5. A proposal id or code alone grants nothing; identity, role and tenant are re-checked at decision time.
6. A proposal executes at most once. Claim, precondition check, write and status change share one transaction.
7. Writes are never retried automatically. Reads may be.
8. No PII in spans or logs: no names, emails, phones, message text, notes, queries, tokens or raw error messages.

## Modules
| Path | Purpose |
|---|---|
| `src/lib/ai/agent/registry.ts` | The single tool registry. `buildTools()`, `/mcp` and `/api/mcp` all derive from it |
| `src/lib/ai/agent/run-turn.ts` | One turn runner for web, WhatsApp and evals |
| `src/lib/ai/agent/tracing.ts` | Span helpers, redaction, hashing, telemetry options |
| `src/lib/ai/proposals/` | Proposal service, executors, decision parsing |
| `src/app/(public)/api/nupcibot/proposals/` | List, confirm, reject |
| `evals/` | Vitest eval harness and golden cases |

### tracing.ts
```ts
withTurnSpan<T>(attrs: { channel; role; language?; weddingId?; plannerId?; conversationId?; promptVersion? }, fn: (span) => Promise<T>): Promise<T>
traceToolCall<T>(def: { name; risk; redaction }, input: unknown, fn: () => Promise<T>): Promise<T>   // span "nupcibot.tool"
traceProposal<T>(event: 'create' | 'confirm' | 'reject', attrs: { toolName; status? }, fn: () => Promise<T>): Promise<T>
agentTelemetry(functionId: string): TelemetryOptions   // recordInputs/recordOutputs always false
hashId(value: string): string                          // keyed HMAC, truncated
redact(payload: unknown, rules?: Record<string, RedactionRule>): unknown
currentTraceId(): string | undefined
```
Attributes are prefixed `nupcibot.`. Errors record the error class only.

### proposals service
```ts
createProposal(ctx: ToolContext, p: { toolName; payload; preview }): Promise<PendingApprovalResult>
confirmProposal(decider: ProposalDecider, id: string): Promise<DecisionResult>
rejectProposal(decider, id): Promise<DecisionResult>
listPendingProposals(decider, opts?: { conversationId?: string }): Promise<ProposalView[]>
getProposal(decider, id): Promise<ProposalView | null>
issueCode(proposalId): Promise<string>                 // 4 digits, hash stored; shown by the channel, never to the model
decideByCode(decider, code, 'confirm' | 'reject'): Promise<DecisionResult>
```
`payload` holds resolved ids and the expected current values. Each approval tool has an executor: payload schema, `check(tx, payload)` returning stale or ok, `execute(tx, payload)`, and `afterCommit` for cache invalidation.

Who may decide: same tenant and an allowed role always; for `web` and `whatsapp` also the same actor id; for `mcp` any signed-in user with access to that tenant.

Statuses: `PENDING`, `EXECUTED`, `REJECTED`, `EXPIRED`, `STALE`, `FAILED`. Repeating a confirmation of an executed proposal returns the stored result.

## Phases
All phases are implemented.

| Phase | Scope |
|---|---|
| 0 | Access fixes |
| 1a | OTel wiring, exporter fix, redacted spans, log cleanup |
| 1b | Registry, runner, validation everywhere, time/step/token budgets, WhatsApp quota |
| 2a | Proposal table, service, executors, expiry and retention job; approval tools create proposals |
| 2b | Web confirm/cancel, confirmation API, approval page |
| 2c | WhatsApp codes, duplicate-message protection, MCP approval links |
| 3a | Eval harness and 20 cases with a scripted model, in CI |
| 3b | Live nightly evals with thresholds |

## Known limits
- `add_reminder` and songs write without approval. `add_reminder` is capped at 3 per chat turn (`maxPerTurn`); an MCP client has no turns, so the cap does not apply there. The evals record this as a known gap.
- An approval tool that finishes just after a turn times out can leave a proposal the user was not told about. It changes nothing and expires.
- WhatsApp messages are handled at most once. After a crash the sender is asked to check and resend, never replayed.
- A couple's API keys have no owner, so removing an admin does not revoke them.

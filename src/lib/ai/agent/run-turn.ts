/**
 * NupciBot turn runner
 *
 * Runs one chat turn for every channel: quota, wedding context, the model/tool
 * loop, budgets, usage accounting and the turn span. A turn always ends with
 * text for the user: when the model fails, runs out of time or says nothing, a
 * localized fallback takes its place.
 */

import { isStepCount, NoSuchToolError, streamText, type LanguageModel } from 'ai';
import { Language, ResourceType } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';
import { checkResourceLimit, formatLimitError, recordResourceUsage } from '@/lib/license/usage';
import type { ChatMessage } from '../nupcibot';
import { getChatModel } from '../provider';
import { buildTools } from '../tools';
import { MAX_MESSAGE_LENGTH, parseHistory } from './chat-input';
import { buildSystemPrompt, PROMPT_VERSION } from './prompt';
import { agentTelemetry, errorClass, withTurnSpan } from './tracing';
import type { AgentActor, AgentChannel, AgentRole, PendingApprovalResult, ToolCallRecord } from './types';

// ============================================================================
// CONTRACT
// ============================================================================

export interface TurnBudget {
  maxSteps: number;
  /** Per step. */
  maxOutputTokens: number;
  totalMs: number;
}

export interface TurnParams {
  userMessage: string;
  history: ChatMessage[];
  language: string;
  userName?: string;
  weddingId?: string;
  plannerId?: string;
  role: AgentRole;
  actor: AgentActor;
  /** Date.now() when the request arrived, if work was done before the turn. */
  startedAt?: number;
  /** For tests and evals. */
  model?: LanguageModel;
  budget?: Partial<TurnBudget>;
}

export type TurnOutcome = 'completed' | 'limit_reached' | 'timeout' | 'empty' | 'error' | 'cancelled';

export interface TurnResult {
  outcome: TurnOutcome;
  /** Never blank. */
  text: string;
  toolCalls: ToolCallRecord[];
  proposals: PendingApprovalResult[];
}

export interface TurnStream {
  textStream: ReadableStream<string>;
  result: Promise<TurnResult>;
  /** Set when the quota is used up. The stream then only holds the same message. */
  limitMessage?: string;
}

// ============================================================================
// BUDGETS AND FALLBACKS
// ============================================================================

// Twilio drops the webhook at 15 s, and the reply still has to be formatted.
const BUDGETS: Record<AgentChannel, TurnBudget> = {
  whatsapp: { maxSteps: 5, maxOutputTokens: 1500, totalMs: 12_000 },
  web: { maxSteps: 5, maxOutputTokens: 2500, totalMs: 45_000 },
  mcp: { maxSteps: 5, maxOutputTokens: 2500, totalMs: 45_000 },
};
const MIN_TOTAL_MS = 1_000;

/** Past this share of the time budget, a turn that already ran tools must answer with what it has. */
const WRAP_UP_AT = 0.6;

type FallbackKind = 'timeout' | 'error' | 'maybeSaved' | 'pendingApproval';

const FALLBACKS: Record<Language, Record<FallbackKind, string>> = {
  EN: {
    timeout: 'Sorry, that took too long and I could not finish. Please try again, perhaps with a more specific question.',
    error: 'Sorry, something went wrong and I could not answer. Please try again in a moment.',
    maybeSaved: 'Sorry, I could not finish my answer. Some changes may already have been saved, so please check before asking again.',
    pendingApproval: 'I prepared a change and it is waiting for your approval. Nothing has been applied yet.',
  },
  ES: {
    timeout: 'Lo siento, he tardado demasiado y no he podido terminar. Inténtalo de nuevo, quizá con una pregunta más concreta.',
    error: 'Lo siento, algo ha fallado y no he podido responder. Inténtalo de nuevo en un momento.',
    maybeSaved: 'Lo siento, no he podido terminar la respuesta. Puede que algunos cambios ya se hayan guardado, así que compruébalo antes de volver a pedirlo.',
    pendingApproval: 'He preparado un cambio y está pendiente de tu aprobación. Todavía no se ha aplicado nada.',
  },
  FR: {
    timeout: "Désolé, cela a pris trop de temps et je n'ai pas pu terminer. Réessayez, peut-être avec une question plus précise.",
    error: "Désolé, un problème est survenu et je n'ai pas pu répondre. Réessayez dans un instant.",
    maybeSaved: "Désolé, je n'ai pas pu terminer ma réponse. Certaines modifications ont peut-être déjà été enregistrées : vérifiez avant de refaire la demande.",
    pendingApproval: "J'ai préparé une modification qui attend votre approbation. Rien n'a encore été appliqué.",
  },
  IT: {
    timeout: 'Mi dispiace, ci è voluto troppo tempo e non sono riuscito a finire. Riprova, magari con una domanda più specifica.',
    error: 'Mi dispiace, qualcosa è andato storto e non sono riuscito a rispondere. Riprova tra un momento.',
    maybeSaved: 'Mi dispiace, non sono riuscito a completare la risposta. Alcune modifiche potrebbero essere già state salvate: controlla prima di ripetere la richiesta.',
    pendingApproval: 'Ho preparato una modifica che è in attesa della tua approvazione. Non è ancora stato applicato nulla.',
  },
  DE: {
    timeout: 'Es hat leider zu lange gedauert und ich konnte nicht fertig werden. Bitte versuche es noch einmal, vielleicht mit einer genaueren Frage.',
    error: 'Leider ist etwas schiefgelaufen und ich konnte nicht antworten. Bitte versuche es gleich noch einmal.',
    maybeSaved: 'Leider konnte ich meine Antwort nicht beenden. Einige Änderungen wurden möglicherweise schon gespeichert. Bitte prüfe das, bevor du noch einmal fragst.',
    pendingApproval: 'Ich habe eine Änderung vorbereitet, die auf deine Freigabe wartet. Es wurde noch nichts übernommen.',
  },
};

function toLanguage(language: unknown): Language {
  return typeof language === 'string' && Object.hasOwn(Language, language) ? (language as Language) : Language.EN;
}

// ============================================================================
// WEDDING CONTEXT AND QUOTA
// ============================================================================

async function loadWedding(weddingId: string) {
  const wedding = await prisma.wedding.findUnique({
    where: { id: weddingId },
    select: {
      planner_id: true,
      wedding_date: true,
      couple_names: true,
      spotify_playlist_url: true,
      song_question_family_enabled: true,
      song_question_individual_enabled: true,
    },
  });
  if (!wedding) return undefined;
  return {
    plannerId: wedding.planner_id,
    weddingDate: wedding.wedding_date.toISOString().split('T')[0],
    coupleNames: wedding.couple_names,
    spotifyPlaylistUrl: wedding.spotify_playlist_url,
    songQuestionsEnabled: wedding.song_question_family_enabled || wedding.song_question_individual_enabled,
  };
}

/** The localized refusal when the planner's monthly AI quota is used up. */
async function quotaRefusal(plannerId: string, role: AgentRole, language: Language): Promise<string | undefined> {
  const result = await checkResourceLimit({ plannerId, type: ResourceType.AI_STANDARD });
  if (result.allowed) return undefined;
  return formatLimitError({
    resourceType: result.resourceType!,
    limit: result.limit!,
    used: result.used!,
    role,
    language,
  });
}

// ============================================================================
// THE TURN
// ============================================================================

interface TurnSink {
  /** The quota allowed the turn and the model is about to be called. */
  onStart?: () => void;
  onText?: (text: string) => void;
  signal?: AbortSignal;
}

async function executeTurn(params: TurnParams, sink: TurnSink = {}): Promise<TurnResult> {
  const { weddingId, role, actor } = params;
  const language = toLanguage(params.language);
  const budget = { ...BUDGETS[actor.channel], ...params.budget };
  const startedAt = params.startedAt ?? Date.now();
  const elapsed = () => Date.now() - startedAt;

  const toolCalls: ToolCallRecord[] = [];
  let writeStarted = false;
  let emitted = '';
  let stepText = '';
  let timedOut = false;
  let plannerId = params.plannerId;
  let answered = false;

  const emit = (text: string) => {
    emitted += text;
    sink.onText?.(text);
  };

  const finish = (outcome: TurnOutcome, text: string): TurnResult => {
    const calls = [...toolCalls];
    return {
      outcome,
      text,
      toolCalls: calls,
      proposals: calls
        .filter((call) => call.outcome === 'pending_approval')
        .map((call) => call.output as PendingApprovalResult),
    };
  };

  const finishWithFallback = (outcome: TurnOutcome): TurnResult => {
    let kind: FallbackKind = outcome === 'timeout' ? 'timeout' : 'error';
    if (writeStarted) kind = 'maybeSaved';
    else if (toolCalls.some((call) => call.outcome === 'pending_approval')) kind = 'pendingApproval';
    emit(emitted.trim() ? `\n\n${FALLBACKS[language][kind]}` : FALLBACKS[language][kind]);
    return finish(outcome, emitted);
  };

  const controller = new AbortController();
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(budget.totalMs - elapsed(), Math.min(budget.totalMs, MIN_TOTAL_MS)));
  const cancel = () => controller.abort();
  sink.signal?.addEventListener('abort', cancel, { once: true });

  // Raced against every wait, so a provider or database that ignores the signal
  // cannot hold the turn past its deadline.
  const aborted = new Promise<never>((_resolve, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error('turn aborted')), { once: true });
  });
  aborted.catch(() => undefined);
  const beforeDeadline = <T>(work: PromiseLike<T>): Promise<T> => Promise.race([work, aborted]);

  try {
    let wedding: Awaited<ReturnType<typeof loadWedding>>;
    if (weddingId) {
      try {
        wedding = await beforeDeadline(loadWedding(weddingId));
      } catch (err) {
        // Without the wedding there is no planner to charge, so only go on if we know them.
        if (controller.signal.aborted || !params.plannerId) throw err;
        console.warn(`[RAG-CHAT] Failed to fetch wedding info: ${errorClass(err)}`);
      }
    }

    plannerId ??= wedding?.plannerId;
    if (plannerId) {
      const refusal = await beforeDeadline(quotaRefusal(plannerId, role, language));
      if (refusal) {
        console.warn('[RAG-CHAT] AI quota reached');
        emit(refusal);
        return finish('limit_reached', refusal);
      }
    }
    sink.onStart?.();

    const result = streamText({
      model: params.model ?? getChatModel(),
      instructions: buildSystemPrompt({
        ...wedding,
        language,
        role,
        // Client-supplied and placed in the prompt: one short line at most.
        userName:
          typeof params.userName === 'string'
            ? params.userName.replace(/\s+/g, ' ').trim().slice(0, 100)
            : undefined,
      }),
      messages: [
        ...parseHistory(params.history),
        { role: 'user' as const, content: params.userMessage.slice(0, MAX_MESSAGE_LENGTH) },
      ],
      tools: buildTools(
        { weddingId, plannerId, role, actor },
        {
          collector: toolCalls,
          onExecute: (def) => {
            writeStarted ||= def.risk === 'low_write';
          },
        },
      ),
      stopWhen: isStepCount(budget.maxSteps),
      prepareStep: ({ stepNumber }) =>
        stepNumber >= budget.maxSteps - 1 || (stepNumber > 0 && elapsed() > budget.totalMs * WRAP_UP_AT)
          ? { toolChoice: 'none' }
          : undefined,
      maxOutputTokens: budget.maxOutputTokens,
      abortSignal: controller.signal,
      telemetry: agentTelemetry('nupcibot-chat'),
      onStepEnd: (step) => {
        // Calls the SDK rejects itself (unknown tool, malformed JSON) never reach executeTool.
        for (const call of step.toolCalls) {
          if (!('invalid' in call) || !call.invalid) continue;
          toolCalls.push({
            toolName: call.toolName,
            input: call.input,
            outcome: NoSuchToolError.isInstance(call.error) ? 'forbidden' : 'invalid_input',
            durationMs: 0,
          });
        }
      },
      // The default handler logs the error whole, and API errors carry the prompt.
      onError: () => undefined,
    });

    const parts = result.stream[Symbol.asyncIterator]();
    for (;;) {
      const { done, value: part } = await beforeDeadline(parts.next());
      if (done) break;
      if (part.type === 'start-step') stepText = '';
      else if (part.type === 'text-delta') {
        stepText += part.text;
        answered ||= part.text.trim() !== '';
        emit(part.text);
      } else if (part.type === 'error') throw part.error;
      else if (part.type === 'abort') throw new Error('turn aborted');
    }

    return stepText.trim() ? finish('completed', stepText) : finishWithFallback('empty');
  } catch (err) {
    if (timedOut) {
      console.warn(`[RAG-CHAT] Turn timed out after ${elapsed()} ms`);
      return finishWithFallback('timeout');
    }
    if (sink.signal?.aborted) return finishWithFallback('cancelled');
    console.error(`[RAG-CHAT] Turn failed: ${errorClass(err)}`);
    return finishWithFallback('error');
  } finally {
    // Also for a reply cut short, or disconnecting early would bypass the quota.
    const leftAfterTools = toolCalls.length > 0 && sink.signal?.aborted;
    if (plannerId && (answered || leftAfterTools)) {
      void recordResourceUsage({ plannerId, weddingId: weddingId ?? null, type: ResourceType.AI_STANDARD });
    }
    clearTimeout(timer);
    sink.signal?.removeEventListener('abort', cancel);
  }
}

function startTurn(params: TurnParams, sink?: TurnSink): Promise<TurnResult> {
  return withTurnSpan(
    {
      channel: params.actor.channel,
      role: params.role,
      language: toLanguage(params.language),
      weddingId: params.weddingId,
      plannerId: params.plannerId,
      conversationId: params.actor.conversationId,
      promptVersion: PROMPT_VERSION,
    },
    () => executeTurn(params, sink),
  );
}

/** Runs a turn and returns the whole reply (WhatsApp, evals). */
export function runTurn(params: TurnParams): Promise<TurnResult> {
  return startTurn(params);
}

/**
 * Runs a turn and streams its text. Resolves once the quota check is done, so
 * the caller can still pick an HTTP status. Cancelling the stream stops the turn.
 */
export async function streamTurn(params: TurnParams): Promise<TurnStream> {
  const cancelled = new AbortController();
  let controller!: ReadableStreamDefaultController<string>;
  const textStream = new ReadableStream<string>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled.abort();
    },
  });

  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const result = startTurn(params, {
    onStart: markStarted,
    onText: (text) => {
      if (!cancelled.signal.aborted) controller.enqueue(text);
    },
    signal: cancelled.signal,
  }).finally(() => {
    if (!cancelled.signal.aborted) controller.close();
  });

  result.catch(() => undefined);
  const early = await Promise.race([started, result]);
  return {
    textStream,
    result,
    limitMessage: early && early.outcome === 'limit_reached' ? early.text : undefined,
  };
}

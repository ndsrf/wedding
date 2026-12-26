'use client';

import { Fragment, useState, useRef, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import type { ChatMessage } from '@/lib/ai/nupcibot';
import type { ProposalCardData } from '@/app/(public)/api/nupcibot/proposals/card';
import { ProposalCard, withDeadline, type CardProposal, type ProposalOutcome } from './ProposalCard';

// ── Message renderer ────────────────────────────────────────────────────────
// Parses assistant replies that may include a trailing [LINKS] block.
// Format: text...\n[LINKS]\n/path|Label\n/path|Label
interface ParsedMessage {
  text: string;
  links: Array<{ path: string; label: string }>;
}

/** A page of this app. Browsers read "//host" and "/\\host" as another site. */
const isInternalPath = (path: string) => /^\/(?![/\\])/.test(path);

function parseMessageContent(raw: string): ParsedMessage {
  const marker = '[LINKS]';
  const markerIndex = raw.indexOf(marker);
  if (markerIndex === -1) return { text: raw.trim(), links: [] };

  const text = raw.slice(0, markerIndex).trim();
  const linksSection = raw.slice(markerIndex + marker.length).trim();
  const links = linksSection
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const pipeIndex = line.indexOf('|');
      if (pipeIndex === -1) return { path: line, label: line };
      return { path: line.slice(0, pipeIndex).trim(), label: line.slice(pipeIndex + 1).trim() };
    })
    .filter(({ path }) => isInternalPath(path));

  return { text, links };
}

function LinkIcon({ className }: { className: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
    </svg>
  );
}

// Parse "References\n- file1.pdf|url1\n- file2.docx" section from assistant replies
function parseReferences(raw: string): { body: string; references: Array<{ label: string; url?: string }> } {
  const refPattern = /\n+(?:\*\*)?References(?:\*\*)?:?\n([\s\S]*)$/i;
  const match = raw.match(refPattern);
  if (!match) return { body: raw.trim(), references: [] };

  const body = raw.slice(0, raw.length - match[0].length).trim();
  const references = match[1]
    .split('\n')
    .map((l) => l.replace(/^[-*]\s*/, '').trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split('|');
      const url = parts[1]?.trim();
      return {
        label: parts[0].trim(),
        // The model wrote it, possibly from a document: no "javascript:" and the like.
        url: url && (/^https?:\/\//i.test(url) || isInternalPath(url)) ? url : undefined,
      };
    });

  return { body, references };
}

function AssistantMessage({ content, t }: { content: string; t: (key: string) => string }) {
  const { text, links } = parseMessageContent(content);
  const { body, references } = parseReferences(text);

  return (
    <div className="flex flex-col gap-1.5 max-w-[85%]">
      <div className="bg-gray-50 text-gray-700 rounded-xl rounded-bl-none px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap">
        {body}
      </div>
      {references.length > 0 && (
        <div className="bg-gray-50 rounded-xl rounded-tl-none px-3 py-2 border-t border-gray-200">
          <p className="text-xs font-semibold text-gray-500 mb-1">{t('referencesTitle')}</p>
          <ul className="text-xs text-gray-400 space-y-0.5">
            {references.map((ref, idx) => (
              <li key={idx} className="truncate">
                • {ref.url ? (
                  <a 
                    href={ref.url} 
                    target="_blank" 
                    rel="noopener noreferrer"
                    className="hover:text-rose-500 underline decoration-rose-200 underline-offset-2 transition-colors"
                  >
                    {ref.label}
                  </a>
                ) : (
                  ref.label
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {links.length > 0 && (
        <div className="flex flex-col gap-1">
          {links.map(({ path, label }) => (
            <Link
              key={path}
              href={path}
              className="flex items-center gap-2 px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg text-xs font-medium text-rose-700 transition-colors group"
            >
              <LinkIcon className="h-3 w-3 flex-shrink-0 text-rose-400 group-hover:text-rose-600 transition-colors" />
              <span>{label}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

type Screen = 'menu' | 'message-planner' | 'chat' | 'contact-support';

// ── Icons ──────────────────────────────────────────────────────────────────

function BotIcon({ className }: { className: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
    </svg>
  );
}

function ChevronIcon({ className }: { className: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
    </svg>
  );
}

function CloseIcon({ className }: { className: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
    </svg>
  );
}

function BackIcon({ className }: { className: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
    </svg>
  );
}

function SendIcon({ className }: { className: string }) {
  return (
    <svg className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
    </svg>
  );
}

// ── Header ─────────────────────────────────────────────────────────────────

function PanelHeader({
  title,
  subtitle,
  onClose,
  onBack,
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
  onBack?: () => void;
}) {
  return (
    <div className="bg-gradient-to-r from-rose-500 to-pink-600 px-4 py-3 flex items-center justify-between flex-shrink-0">
      <div className="flex items-center gap-2.5">
        {onBack && (
          <button
            onClick={onBack}
            className="text-white/70 hover:text-white transition-colors p-1 -ml-1"
            aria-label="Back"
          >
            <BackIcon className="h-4 w-4" />
          </button>
        )}
        <div className="w-8 h-8 bg-white/20 rounded-full flex items-center justify-center">
          <BotIcon className="h-4 w-4 text-white" />
        </div>
        <div>
          <p className="text-white font-bold text-sm leading-none">{title}</p>
          <p className="text-rose-100 text-xs mt-0.5">{subtitle}</p>
        </div>
      </div>
      <button
        onClick={onClose}
        className="text-white/70 hover:text-white transition-colors p-1"
        aria-label="Close"
      >
        <CloseIcon className="h-5 w-5" />
      </button>
    </div>
  );
}

// ── Session storage helpers ─────────────────────────────────────────────────

const VALID_SCREENS: Screen[] = ['menu', 'message-planner', 'chat', 'contact-support'];

interface BotState {
  isOpen: boolean;
  screen: Screen;
  chatHistory: ChatMessage[];
  conversationId: string | null;
}

const DEFAULT_BOT_STATE: BotState = {
  isOpen: false,
  screen: 'menu',
  chatHistory: [],
  conversationId: null,
};

/** crypto.randomUUID only exists on HTTPS and localhost. */
function newConversationId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) =>
    (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16),
  );
}

/** A proposal card, placed under the chat message at `after`. */
type ChatProposal = CardProposal & { after: number };

function loadBotState(key: string): BotState {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return DEFAULT_BOT_STATE;
    const parsed = JSON.parse(raw);
    return {
      isOpen: parsed.isOpen === true,
      screen: VALID_SCREENS.includes(parsed.screen) ? parsed.screen : DEFAULT_BOT_STATE.screen,
      chatHistory: Array.isArray(parsed.chatHistory) ? parsed.chatHistory : DEFAULT_BOT_STATE.chatHistory,
      conversationId: typeof parsed.conversationId === 'string' ? parsed.conversationId : null,
    };
  } catch {
    return DEFAULT_BOT_STATE;
  }
}

function saveBotState(key: string, state: BotState) {
  try {
    sessionStorage.setItem(key, JSON.stringify(state));
  } catch { /* ignore */ }
}

function clearBotState(key: string) {
  try {
    sessionStorage.removeItem(key);
  } catch { /* ignore */ }
}

// ── Main Component ─────────────────────────────────────────────────────────

interface NupciBotProps {
  variant?: 'admin' | 'planner';   // default: 'admin'
  apiEndpoint?: string;            // default: '/api/admin/nupcibot/chat'
  storageKey?: string;             // default: 'nupcibot_admin_state'
  weddingId?: string;              // optional — passed to chat API body
}

export function NupciBot({
  variant = 'admin',
  apiEndpoint = '/api/admin/nupcibot/chat',
  storageKey = 'nupcibot_admin_state',
  weddingId,
}: NupciBotProps) {
  const t = useTranslations(variant === 'planner' ? 'planner.nupcibot' : 'admin.nupcibot');
  const tProposals = useTranslations('nupcibotProposals.card');
  const locale = useLocale();
  const { data: session } = useSession();
  const userName = session?.user?.name ?? undefined;
  const [isOpen, setIsOpen] = useState(false);
  const [screen, setScreen] = useState<Screen>('menu');
  const [isLoading, setIsLoading] = useState(false);
  const router = useRouter();

  // Form state (used for both Message Planner and Contact Support)
  const [topic, setTopic] = useState('');
  const [formMessage, setFormMessage] = useState('');
  const [messageSent, setMessageSent] = useState(false);
  const [sendError, setSendError] = useState('');

  // Chat state
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [menuChatInput, setMenuChatInput] = useState('');
  const [isChatLoading, setIsChatLoading] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Proposals of this conversation. Outcomes wait here while a reply is
  // streaming, because the stream rewrites the history.
  const [conversationId, setConversationId] = useState<string | null>(null);
  const conversationRef = useRef<string | null>(null);
  const [proposals, setProposals] = useState<ChatProposal[]>([]);
  const [outcomes, setOutcomes] = useState<string[]>([]);
  const proposalsRef = useRef(proposals);
  proposalsRef.current = proposals;
  const reportedRef = useRef(new Set<string>());

  const refreshProposals = useCallback(
    async (after: number) => {
      const id = conversationRef.current;
      if (!id) return;
      try {
        const res = await fetch(`/api/nupcibot/proposals?conversationId=${id}&language=${locale}`, { cache: 'no-store' });
        if (!res.ok) return;
        const found: ProposalCardData[] = (await res.json()).data?.proposals ?? [];
        // The chat may have been closed while this was loading.
        if (conversationRef.current !== id) return;
        setProposals((current) => {
          const known = new Set(current.map((p) => p.id));
          const added = found.filter((p) => !known.has(p.id)).map((p) => ({ ...withDeadline(p), after }));
          return added.length > 0 ? [...current, ...added] : current;
        });
      } catch {
        // Fetched again after the next reply or reload.
      }
    },
    [locale],
  );

  const handleDecided = useCallback(
    (id: string, outcome: ProposalOutcome) => {
      const proposal = proposalsRef.current.find((p) => p.id === id);
      if (!proposal || reportedRef.current.has(id)) return;
      reportedRef.current.add(id);
      setProposals((current) => current.map((p) => (p.id === id ? { ...p, ...outcome } : p)));
      // In the history, so the model knows what happened on the next turn.
      const summary = tProposals('outcome', {
        title: proposal.title,
        subject: proposal.subject,
        message: outcome.message ?? '',
      });
      setOutcomes((current) => [...current, summary]);
    },
    [tProposals],
  );

  useEffect(() => {
    if (isChatLoading || outcomes.length === 0) return;
    setChatHistory((history) => [...history, ...outcomes.map((content) => ({ role: 'assistant' as const, content }))]);
    setOutcomes([]);
  }, [isChatLoading, outcomes]);

  // Restore state from sessionStorage on mount
  useEffect(() => {
    const saved = loadBotState(storageKey);
    if (saved.isOpen) setIsOpen(true);
    if (saved.screen) setScreen(saved.screen);
    if (saved.chatHistory.length > 0) setChatHistory(saved.chatHistory);
    if (saved.conversationId) {
      conversationRef.current = saved.conversationId;
      setConversationId(saved.conversationId);
      void refreshProposals(saved.chatHistory.length - 1);
    }
  }, [storageKey, refreshProposals]);

  // Only persist state when the bot is open — prevents re-saving cleared state
  // after handleClose calls clearBotState()
  useEffect(() => {
    if (isOpen) {
      saveBotState(storageKey, { isOpen, screen, chatHistory, conversationId });
    }
  }, [isOpen, screen, chatHistory, conversationId, storageKey]);

  useEffect(() => {
    if (screen === 'chat' && chatEndRef.current) {
      chatEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatHistory, screen, proposals.length]);

  function handleOpen() {
    setIsOpen((v) => !v);
  }

  // Explicit close: clears sessionStorage immediately, then resets internal
  // state after the panel's closing animation has finished (300 ms)
  function handleClose() {
    setIsOpen(false);
    // The card is the only way to approve a change from here, so the chat waits
    // for it. While a reply is loading, one may still be on its way.
    if (isChatLoading || proposals.some((p) => p.status === 'PENDING')) {
      setScreen('chat');
      saveBotState(storageKey, { isOpen: false, screen: 'chat', chatHistory, conversationId: conversationRef.current });
      return;
    }
    clearBotState(storageKey);
    conversationRef.current = null;
    reportedRef.current.clear();
    setTimeout(() => {
      setScreen('menu');
      setMessageSent(false);
      setSendError('');
      setTopic('');
      setFormMessage('');
      setChatHistory([]);
      setChatInput('');
      setConversationId(null);
      setProposals([]);
      setOutcomes([]);
    }, 300);
  }

  function handleBack() {
    setScreen('menu');
    setMessageSent(false);
    setSendError('');
  }

  // ── Navigate: configure wizard ──
  async function handleHelpConfigure() {
    setIsLoading(true);
    try {
      await fetch('/api/admin/wizard/reset', { method: 'POST' });
    } catch {
      // ignore
    }
    router.push('/admin/wizard');
  }

  // ── Navigate: reports ──
  function handleViewReports() {
    router.push(variant === 'planner' ? '/planner/reports' : '/admin/reports');
  }

  // ── Navigate: weddings ──
  function handleViewWeddings() {
    router.push('/planner/weddings');
  }

  // ── Send message to planner or support ──
  async function handleSendForm() {
    if (!topic.trim() || !formMessage.trim()) return;
    setIsLoading(true);
    setSendError('');

    const endpoint = variant === 'planner' 
      ? '/api/planner/nupcibot/contact-support' 
      : '/api/admin/nupcibot/message-planner';

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic: topic.trim(), message: formMessage.trim() }),
      });
      const data = await res.json();
      if (data.success) {
        setMessageSent(true);
        setTopic('');
        setFormMessage('');
      } else {
        const defaultError = variant === 'planner' ? t('contactSupport.errorGeneric') : t('messagePlanner.errorGeneric');
        setSendError(data.error?.message || defaultError);
      }
    } catch {
      const defaultError = variant === 'planner' ? t('contactSupport.errorGeneric') : t('messagePlanner.errorGeneric');
      setSendError(defaultError);
    } finally {
      setIsLoading(false);
    }
  }

  const limitReached = chatHistory.filter((m) => m.role === 'user').length >= 5;

  // ── Chat submit ──
  async function handleChatSubmit(inputOverride?: string) {
    const trimmed = (inputOverride !== undefined ? inputOverride : chatInput).trim();
    if (!trimmed || isChatLoading || limitReached) return;

    const newHistory: ChatMessage[] = [...chatHistory, { role: 'user', content: trimmed }];
    const userMsgCount = newHistory.filter((m) => m.role === 'user').length;
    setChatHistory(newHistory);
    if (inputOverride === undefined) setChatInput('');
    setIsChatLoading(true);
    if (!conversationRef.current) {
      conversationRef.current = newConversationId();
      setConversationId(conversationRef.current);
    }

    try {
      const res = await fetch(apiEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: trimmed,
          history: chatHistory,
          language: locale.toUpperCase(),
          userName,
          conversationId: conversationRef.current,
          ...(weddingId ? { weddingId } : {}),
        }),
      });

      const contentType = res.headers.get('content-type') ?? '';

      if (contentType.includes('text/event-stream') || contentType.includes('text/plain')) {
        // Streaming response — consume the Vercel AI SDK data stream
        const reader = res.body?.getReader();
        const decoder = new TextDecoder();
        let accumulated = '';

        if (reader) {
          // Add a placeholder assistant message for progressive rendering
          const streamingHistory: ChatMessage[] = [...newHistory, { role: 'assistant', content: '' }];
          setChatHistory(streamingHistory);

          let leftover = '';
          let isDataStream = false;
          let firstChunk = true;

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            const chunk = decoder.decode(value, { stream: true });
            
            if (firstChunk) {
              // Vercel AI SDK Data Stream protocol uses prefixes like 0:, 1:, etc.
              isDataStream = chunk.startsWith('0:') || chunk.includes('\n0:');
              firstChunk = false;
            }

            if (isDataStream) {
              const combined = leftover + chunk;
              const lines = combined.split('\n');
              leftover = lines.pop() || '';

              for (const line of lines) {
                if (line.startsWith('0:')) {
                  try {
                    const token = JSON.parse(line.slice(2));
                    accumulated += token;
                    setChatHistory([
                      ...newHistory,
                      { role: 'assistant', content: accumulated },
                    ]);
                  } catch { /* ignore parse errors */ }
                }
              }
            } else {
              // Raw text stream fallback
              accumulated += chunk;
              setChatHistory([
                ...newHistory,
                { role: 'assistant', content: accumulated },
              ]);
            }
          }
          
          // Process final leftover if any (only for data stream)
          if (isDataStream && leftover.startsWith('0:')) {
            try {
              const token = JSON.parse(leftover.slice(2));
              accumulated += token;
            } catch { /* ignore */ }
          }
        }

        const replyContent = accumulated || t('chat.errorReply');
        const updatedHistory: ChatMessage[] = [...newHistory, { role: 'assistant', content: replyContent }];
        if (userMsgCount >= 5) {
          updatedHistory.push({ role: 'assistant', content: t('chat.limitReached') });
        }
        setChatHistory(updatedHistory);
      } else {
        // JSON fallback response
        const data = await res.json();
        const replyContent = data.success && data.data?.reply ? data.data.reply : (data.error?.message || t('chat.errorReply'));
        const updatedHistory: ChatMessage[] = [...newHistory, { role: 'assistant', content: replyContent }];
        if (userMsgCount >= 5) {
          updatedHistory.push({ role: 'assistant', content: t('chat.limitReached') });
        }
        setChatHistory(updatedHistory);
      }
    } catch {
      setChatHistory([...newHistory, { role: 'assistant', content: t('chat.errorReply') }]);
    } finally {
      setIsChatLoading(false);
      // Also after an error: the tool may have run before the reply failed.
      void refreshProposals(newHistory.length);
    }
  }

  function handleChatKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleChatSubmit();
    }
  }

  async function handleMenuChatSubmit() {
    const trimmed = menuChatInput.trim();
    if (!trimmed) return;
    setMenuChatInput('');
    setScreen('chat');
    await handleChatSubmit(trimmed);
  }

  function handleMenuChatKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleMenuChatSubmit();
    }
  }

  // ── Render screens ──────────────────────────────────────────────────────

  function renderMenu() {
    return (
      <div className="p-4 flex flex-col gap-2">
        {/* Greeting bubble */}
        <div className="flex items-start gap-2.5 mb-2">
          <div className="flex-shrink-0 w-7 h-7 bg-rose-100 rounded-full flex items-center justify-center mt-0.5">
            <BotIcon className="h-3.5 w-3.5 text-rose-600" />
          </div>
          <div className="bg-gray-50 rounded-xl rounded-tl-none px-3 py-2.5 flex-1">
            <p className="text-sm text-gray-700 leading-relaxed">{t('greeting')}</p>
          </div>
        </div>

        {variant === 'planner' ? (
          <>
            {/* Planner Option: view my weddings */}
            <button
              onClick={handleViewWeddings}
              className="w-full text-left flex items-center gap-3 p-3 rounded-xl border-2 border-rose-100 hover:border-rose-300 hover:bg-rose-50 transition-all group"
            >
              <div className="flex-shrink-0 w-8 h-8 bg-rose-50 group-hover:bg-rose-100 rounded-lg flex items-center justify-center transition-colors">
                <svg className="h-4 w-4 text-rose-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
              </div>
              <span className="text-sm font-medium text-gray-800 flex-1">{t('viewWeddings')}</span>
              <ChevronIcon className="h-4 w-4 text-gray-300 group-hover:text-rose-400 transition-colors flex-shrink-0" />
            </button>

            {/* Planner Option: view reports */}
            <button
              onClick={handleViewReports}
              className="w-full text-left flex items-center gap-3 p-3 rounded-xl border-2 border-emerald-100 hover:border-emerald-300 hover:bg-emerald-50 transition-all group"
            >
              <div className="flex-shrink-0 w-8 h-8 bg-emerald-50 group-hover:bg-emerald-100 rounded-lg flex items-center justify-center transition-colors">
                <svg className="h-4 w-4 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
              </div>
              <span className="text-sm font-medium text-gray-800 flex-1">{t('viewReports')}</span>
              <ChevronIcon className="h-4 w-4 text-gray-300 group-hover:text-emerald-400 transition-colors flex-shrink-0" />
            </button>

            {/* Planner Option: contact support */}
            <button
              onClick={() => setScreen('contact-support')}
              className="w-full text-left flex items-center gap-3 p-3 rounded-xl border-2 border-blue-100 hover:border-blue-300 hover:bg-blue-50 transition-all group"
            >
              <div className="flex-shrink-0 w-8 h-8 bg-blue-50 group-hover:bg-blue-100 rounded-lg flex items-center justify-center transition-colors">
                <svg className="h-4 w-4 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 5.636l-3.536 3.536m0 5.656l3.536 3.536M9.172 9.172L5.636 5.636m3.536 9.192l-3.536 3.536M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-5 0a4 4 0 11-8 0 4 4 0 018 0z" />
                </svg>
              </div>
              <span className="text-sm font-medium text-gray-800 flex-1">{t('contactSupport.button')}</span>
              <ChevronIcon className="h-4 w-4 text-gray-300 group-hover:text-blue-400 transition-colors flex-shrink-0" />
            </button>
          </>
        ) : (
          <>
            {/* Admin Option: configure wedding */}
            <button
              onClick={handleHelpConfigure}
              disabled={isLoading}
              className="w-full text-left flex items-center gap-3 p-3 rounded-xl border-2 border-rose-100 hover:border-rose-300 hover:bg-rose-50 transition-all disabled:opacity-50 group"
            >
              <div className="flex-shrink-0 w-8 h-8 bg-rose-50 group-hover:bg-rose-100 rounded-lg flex items-center justify-center transition-colors">
                <svg className="h-4 w-4 text-rose-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
              </div>
              <span className="text-sm font-medium text-gray-800 flex-1">
                {isLoading ? '...' : t('helpConfigure')}
              </span>
              {!isLoading && <ChevronIcon className="h-4 w-4 text-gray-300 group-hover:text-rose-400 transition-colors flex-shrink-0" />}
            </button>

            {/* Admin Option: view reports */}
            <button
              onClick={handleViewReports}
              className="w-full text-left flex items-center gap-3 p-3 rounded-xl border-2 border-emerald-100 hover:border-emerald-300 hover:bg-emerald-50 transition-all group"
            >
              <div className="flex-shrink-0 w-8 h-8 bg-emerald-50 group-hover:bg-emerald-100 rounded-lg flex items-center justify-center transition-colors">
                <svg className="h-4 w-4 text-emerald-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
              </div>
              <span className="text-sm font-medium text-gray-800 flex-1">{t('viewReports')}</span>
              <ChevronIcon className="h-4 w-4 text-gray-300 group-hover:text-emerald-400 transition-colors flex-shrink-0" />
            </button>

            {/* Admin Option: message planner */}
            <button
              onClick={() => setScreen('message-planner')}
              className="w-full text-left flex items-center gap-3 p-3 rounded-xl border-2 border-blue-100 hover:border-blue-300 hover:bg-blue-50 transition-all group"
            >
              <div className="flex-shrink-0 w-8 h-8 bg-blue-50 group-hover:bg-blue-100 rounded-lg flex items-center justify-center transition-colors">
                <svg className="h-4 w-4 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                </svg>
              </div>
              <span className="text-sm font-medium text-gray-800 flex-1">{t('messagePlanner.button')}</span>
              <ChevronIcon className="h-4 w-4 text-gray-300 group-hover:text-blue-400 transition-colors flex-shrink-0" />
            </button>
          </>
        )}

        {/* Chat input */}
        <div className="flex gap-2 mt-1">
          <input
            type="text"
            value={menuChatInput}
            onChange={(e) => setMenuChatInput(e.target.value)}
            onKeyDown={handleMenuChatKeyDown}
            placeholder={t('chat.menuPlaceholder')}
            className="flex-1 text-sm border border-gray-200 rounded-xl px-3 py-2.5 focus:outline-none focus:ring-2 focus:ring-rose-300 focus:border-transparent"
          />
          <button
            onClick={handleMenuChatSubmit}
            disabled={!menuChatInput.trim()}
            className="flex-shrink-0 w-10 h-10 bg-gradient-to-br from-rose-500 to-pink-600 text-white rounded-xl flex items-center justify-center hover:from-rose-600 hover:to-pink-700 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
            aria-label="Send"
          >
            <SendIcon className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  function renderForm(type: 'planner' | 'support') {
    const isPlanner = type === 'planner';
    const prefix = isPlanner ? 'messagePlanner' : 'contactSupport';

    return (
      <div className="p-4 flex flex-col gap-3">
        {messageSent ? (
          <div className="text-center py-6">
            <div className="w-12 h-12 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-3">
              <svg className="h-6 w-6 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <p className="text-sm font-semibold text-gray-800 mb-1">{t(`${prefix}.successTitle`)}</p>
            <p className="text-xs text-gray-500">{t(`${prefix}.successDesc`)}</p>
            <button
              onClick={handleBack}
              className="mt-4 text-sm text-rose-600 hover:text-rose-700 font-medium"
            >
              {t(`${prefix}.back`)}
            </button>
          </div>
        ) : (
          <>
            <p className="text-xs text-gray-500 leading-relaxed">{t(`${prefix}.description`)}</p>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">{t(`${prefix}.topicLabel`)}</label>
              <input
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder={t(`${prefix}.topicPlaceholder`)}
                className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-rose-300 focus:border-transparent"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">{t(`${prefix}.messageLabel`)}</label>
              <textarea
                value={formMessage}
                onChange={(e) => setFormMessage(e.target.value)}
                placeholder={t(`${prefix}.messagePlaceholder`)}
                rows={4}
                className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-rose-300 focus:border-transparent resize-none"
              />
            </div>
            {sendError && (
              <p className="text-xs text-red-500">{sendError}</p>
            )}
            <button
              onClick={handleSendForm}
              disabled={isLoading || !topic.trim() || !formMessage.trim()}
              className="w-full py-2.5 bg-gradient-to-r from-rose-500 to-pink-600 text-white text-sm font-semibold rounded-xl hover:from-rose-600 hover:to-pink-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {isLoading ? (
                <span>{t(`${prefix}.sending`)}</span>
              ) : (
                <>
                  <SendIcon className="h-4 w-4" />
                  {t(`${prefix}.send`)}
                </>
              )}
            </button>
          </>
        )}
      </div>
    );
  }

  function renderProposal(proposal: ChatProposal) {
    return (
      <ProposalCard key={proposal.id} proposal={proposal} language={locale} onDecided={handleDecided} />
    );
  }

  function renderChat() {
    return (
      <div className="flex flex-col" style={{ height: '340px' }}>
        {/* Messages area */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3 min-h-0">
          {chatHistory.length === 0 && (
            <div className="flex items-start gap-2.5">
              <div className="flex-shrink-0 w-7 h-7 bg-rose-100 rounded-full flex items-center justify-center mt-0.5">
                <BotIcon className="h-3.5 w-3.5 text-rose-600" />
              </div>
              <div className="bg-gray-50 rounded-xl rounded-tl-none px-3 py-2.5 flex-1">
                <p className="text-sm text-gray-700 leading-relaxed">{t('chat.greeting')}</p>
              </div>
            </div>
          )}
          {chatHistory.map((msg, i) => (
            <Fragment key={i}>
              <div className={`flex items-end gap-2 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                {msg.role === 'assistant' && (
                  <div className="flex-shrink-0 w-6 h-6 bg-rose-100 rounded-full flex items-center justify-center mb-0.5">
                    <BotIcon className="h-3 w-3 text-rose-600" />
                  </div>
                )}
                {msg.role === 'assistant' ? (
                  <AssistantMessage content={msg.content} t={t} />
                ) : (
                  <div className="max-w-[85%] px-3 py-2 rounded-xl text-sm leading-relaxed bg-rose-500 text-white rounded-br-none">
                    {msg.content}
                  </div>
                )}
              </div>
              {proposals.filter((p) => p.after === i).map(renderProposal)}
            </Fragment>
          ))}
          {proposals.filter((p) => p.after < 0 || p.after >= chatHistory.length).map(renderProposal)}
          {isChatLoading && (
            <div className="flex items-end gap-2">
              <div className="flex-shrink-0 w-6 h-6 bg-rose-100 rounded-full flex items-center justify-center mb-0.5">
                <BotIcon className="h-3 w-3 text-rose-600" />
              </div>
              <div className="bg-gray-50 rounded-xl rounded-bl-none px-3 py-2.5">
                <div className="flex gap-1">
                  <span className="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                  <span className="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                  <span className="w-1.5 h-1.5 bg-gray-400 rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
                </div>
              </div>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Input area */}
        <div className="border-t border-gray-100 p-3 flex gap-2 flex-shrink-0">
          <input
            type="text"
            value={chatInput}
            onChange={(e) => setChatInput(e.target.value)}
            onKeyDown={handleChatKeyDown}
            placeholder={limitReached ? '' : t('chat.placeholder')}
            disabled={isChatLoading || limitReached}
            className="flex-1 text-sm border border-gray-200 rounded-xl px-3 py-2 focus:outline-none focus:ring-2 focus:ring-rose-300 focus:border-transparent disabled:opacity-50 disabled:bg-gray-50"
          />
          <button
            onClick={() => handleChatSubmit()}
            disabled={isChatLoading || !chatInput.trim() || limitReached}
            className="flex-shrink-0 w-9 h-9 bg-gradient-to-br from-rose-500 to-pink-600 text-white rounded-xl flex items-center justify-center hover:from-rose-600 hover:to-pink-700 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label="Send"
          >
            <SendIcon className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  // ── Panel content by screen ──────────────────────────────────────────────

  const screenTitles: Record<Screen, { title: string; subtitle: string }> = {
    menu: { title: 'NupciBot', subtitle: t('subtitle') },
    chat: { title: t('chat.title'), subtitle: t('chat.subtitle') },
    'message-planner': { 
      title: variant === 'admin' ? t('messagePlanner.title') : 'Message Planner', 
      subtitle: variant === 'admin' ? t('messagePlanner.subtitle') : '' 
    },
    'contact-support': { 
      title: variant === 'planner' ? t('contactSupport.title') : 'Contact Support', 
      subtitle: variant === 'planner' ? t('contactSupport.subtitle') : '' 
    },
  };

  return (
    <>
      {/* Chat panel */}
      {isOpen && (
        <div className="fixed bottom-24 right-6 z-50 w-80 bg-white rounded-2xl shadow-2xl border border-rose-100 overflow-hidden flex flex-col">
          <PanelHeader
            title={screenTitles[screen].title}
            subtitle={screenTitles[screen].subtitle}
            onClose={handleClose}
            onBack={screen !== 'menu' ? handleBack : undefined}
          />
          <div className="flex-1 overflow-hidden">
            {screen === 'menu' && renderMenu()}
            {screen === 'message-planner' && renderForm('planner')}
            {screen === 'contact-support' && renderForm('support')}
            {screen === 'chat' && renderChat()}
          </div>
        </div>
      )}

      {/* Floating button */}
      <button
        onClick={handleOpen}
        className={`fixed bottom-6 right-6 z-50 h-14 bg-gradient-to-br from-rose-500 to-pink-600 rounded-full shadow-lg shadow-rose-200 flex items-center justify-center hover:shadow-xl hover:shadow-rose-300 hover:scale-105 transition-all ${isOpen ? 'w-14' : 'px-5 gap-2'}`}
        aria-label="NupciBot"
      >
        {isOpen ? (
          <CloseIcon className="h-6 w-6 text-white" />
        ) : (
          <>
            <svg className="h-6 w-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
            </svg>
            <span className="text-white font-bold text-sm whitespace-nowrap">NupciBot</span>
          </>
        )}
      </button>
    </>
  );
}

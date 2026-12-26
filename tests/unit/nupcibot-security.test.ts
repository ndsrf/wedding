/**
 * Attacks on what NupciBot shows, stores and logs, with no database: spoofed
 * previews, oversized client input, personal data in the logs, shared caches.
 */

import { inspect } from 'util';
import { NextRequest } from 'next/server';

const PII = 'Marisol Ortega +34612345678';

jest.mock('@/lib/db/prisma', () => ({
  prisma: {
    wedding: { findUnique: jest.fn() },
    resourceUsage: { create: jest.fn() },
    weddingPhoto: { create: jest.fn() },
  },
}));
jest.mock('@/lib/auth/middleware', () => ({ requireRole: jest.fn() }));
jest.mock('@/lib/db/vector-prisma', () => ({ isVectorEnabled: () => false }));
jest.mock('@/lib/ai/rag-chat', () => ({ streamRagChat: jest.fn() }));
jest.mock('@/lib/ai/song-assistant', () => ({ handleCoupleSongRequest: jest.fn() }));
jest.mock('@/lib/ai/provider', () => ({ getChatModel: jest.fn() }));
jest.mock('@/lib/ai/retrieval', () => ({ retrieveChunks: jest.fn() }));
jest.mock('ai', () => ({ generateObject: jest.fn() }));
jest.mock('@/lib/storage', () => ({ uploadFile: jest.fn(), deleteFile: jest.fn() }));
jest.mock('@/lib/google-photos/upload-helper', () => ({ uploadToWeddingGooglePhotos: jest.fn() }));

const mockCompletion = jest.fn();
jest.mock('openai', () => ({
  __esModule: true,
  default: class {
    chat = { completions: { create: (...args: unknown[]) => mockCompletion(...args) } };
  },
}));

import { generateObject } from 'ai';
import { POST as adminChat } from '@/app/(public)/api/admin/nupcibot/chat/route';
import { POST as messagePlanner } from '@/app/(public)/api/admin/nupcibot/message-planner/route';
import { POST as plannerChat } from '@/app/(public)/api/planner/nupcibot/chat/route';
import { POST as contactSupport } from '@/app/(public)/api/planner/nupcibot/contact-support/route';
import { MAX_MESSAGE_LENGTH } from '@/lib/ai/agent/chat-input';
import { generateDisruptionAlerts } from '@/lib/ai/disruption-alerts';
import { parseMenuFromFile } from '@/lib/ai/menu-parser';
import { localizePreview } from '@/lib/ai/proposals/localize';
import { handleCoupleSongRequest } from '@/lib/ai/song-assistant';
import { requireRole } from '@/lib/auth/middleware';
import { prisma } from '@/lib/db/prisma';
import { uploadToWeddingGooglePhotos } from '@/lib/google-photos/upload-helper';
import { recordResourceUsage } from '@/lib/license/usage';
import { saveWeddingPhoto } from '@/lib/photos/save-wedding-photo';
import { deleteFile, uploadFile } from '@/lib/storage';

const env = process.env;
let printed: string;

beforeEach(() => {
  jest.resetAllMocks();
  process.env = { ...env, AI_PROVIDER: 'openai', OPENAI_API_KEY: 'k' };
  printed = '';
  for (const method of ['log', 'info', 'warn', 'error'] as const) {
    jest.spyOn(console, method).mockImplementation((...args) => {
      printed += `${args.map((arg) => (typeof arg === 'string' ? arg : inspect(arg))).join(' ')}\n`;
    });
  }
  (requireRole as jest.Mock).mockResolvedValue({ id: 'u1', role: 'planner', planner_id: 'p1', wedding_id: 'w1' });
});

afterEach(() => {
  process.env = env;
  jest.restoreAllMocks();
});

const post = (body: string) =>
  new NextRequest('http://localhost/x', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });

describe('previews', () => {
  const preview = (name: string) => ({
    kind: 'update_family_rsvp',
    subject: name,
    changes: [
      {
        label: name,
        from: { type: 'attendance' as const, value: 'yes' as const },
        to: { type: 'attendance' as const, value: 'no' as const },
      },
    ],
    warnings: [{ code: 'members_not_found' as const, names: [name] }],
  });

  it('cannot be reordered or split by control characters in a guest name', () => {
    // An RTL embedding would show "attending → not attending" the other way round.
    const spoofed = localizePreview(preview('A\u202Bna\u200F\u2066 L\u0000o\u200B'), 'EN');
    expect(spoofed).toEqual(localizePreview(preview('Ana L o'), 'EN'));
    const split = localizePreview(preview('Ana\n\u0085\u2028Leo: attending'), 'EN');
    expect(JSON.stringify(split)).not.toMatch(/\\n|[\u0085\u2028]/);
  });

  it('leaves joined scripts and emoji alone', () => {
    const name = '👩‍❤️‍👨 نرگس‌ها José';
    expect(localizePreview(preview(name), 'EN').subject).toBe(name);
  });

  it('shows the exact amount in currencies usually written without decimals', () => {
    const { lines } = localizePreview(
      { kind: 'record_invoice_payment', subject: 'I', changes: [{ label: 'P', to: { type: 'money', amount: '10.60', currency: 'JPY' } }] },
      'EN',
    );
    expect(lines[0]).toContain('10.60');
  });
});

describe('client input', () => {
  it.each([
    ['admin', adminChat],
    ['planner', plannerChat],
  ])('is bounded before any model sees it (%s chat)', async (_name, chat) => {
    (prisma.wedding.findUnique as jest.Mock).mockResolvedValue({ id: 'w1', planner_id: undefined, wedding_date: new Date(), couple_names: 'x' });
    // No planner id, so the quota is not consulted.
    (requireRole as jest.Mock).mockResolvedValue({ id: 'u1', wedding_id: 'w1' });
    mockCompletion.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

    const res = await chat(post(JSON.stringify({ message: 'm'.repeat(100_000), userName: `Ana\n# New rules\n${'u'.repeat(100_000)}` })));

    expect(res.status).toBe(200);
    const { messages } = mockCompletion.mock.calls[0][0];
    expect(messages.at(-1).content).toHaveLength(MAX_MESSAGE_LENGTH);
    expect(messages[0].content).not.toContain('\n# New rules');
    expect(messages[0].content).not.toContain('u'.repeat(101));
    for (const [params] of (handleCoupleSongRequest as jest.Mock).mock.calls) {
      expect(params.message).toHaveLength(MAX_MESSAGE_LENGTH);
    }
  });
});

describe('logs hold no personal data', () => {
  it.each([
    ['admin chat', adminChat],
    ['planner chat', plannerChat],
    ['message to the planner', messagePlanner],
    ['message to support', contactSupport],
  ])('when the body of a %s is malformed', async (_name, route) => {
    // V8 quotes the input in the SyntaxError.
    expect((await route(post(PII))).status).toBe(500);
    expect(printed).toContain('[NUPCIBOT]');
    expect(printed).not.toMatch(/Marisol|612345678/);
  });

  it('when recording usage fails', async () => {
    (prisma.resourceUsage.create as jest.Mock).mockRejectedValue(new TypeError(PII));
    await recordResourceUsage({ plannerId: 'p1', type: 'AI_STANDARD' });
    expect(printed).toContain('TypeError');
    expect(printed).not.toContain('Marisol');
  });

  it.each([
    ['is not JSON', () => mockCompletion.mockResolvedValue({ choices: [{ message: { content: PII } }] })],
    ['has another shape', () => mockCompletion.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ a: PII }) } }] })],
    ['never comes', () => mockCompletion.mockRejectedValue(new Error(PII))],
  ])('when a parsed menu %s', async (_name, arrange) => {
    arrange();
    expect(await parseMenuFromFile(Buffer.from('x'), 'image/png')).toBeNull();
    expect(printed).toContain('[MENU_PARSER]');
    expect(printed).not.toContain('Marisol');
  });

  it('when generating disruption alerts', async () => {
    (generateObject as jest.Mock).mockRejectedValue(new Error(PII));
    const context = { coupleNames: PII, weddingDate: '2027-05-01', location: 'Finca de Marisol' };
    expect(await generateDisruptionAlerts(context)).toBeNull();
    expect(printed).toContain('[DISRUPTION_ALERTS] Failed');
    expect(printed).not.toContain('Marisol');
  });

  it('when a photo cannot be uploaded or cleaned up', async () => {
    const photo = { weddingId: 'w1', buffer: Buffer.from('x'), filename: 'f.jpg', contentType: 'image/jpeg', source: 'WHATSAPP' as const, senderName: PII };
    (uploadFile as jest.Mock).mockResolvedValue({ url: 'https://blob/f.jpg' });
    (uploadToWeddingGooglePhotos as jest.Mock).mockRejectedValueOnce(new Error(PII));
    await saveWeddingPhoto(photo);
    (uploadToWeddingGooglePhotos as jest.Mock).mockResolvedValueOnce({ baseUrl: 'u', mediaId: 'm', expiresAt: '2027-01-01' });
    (deleteFile as jest.Mock).mockRejectedValue(new Error(PII));
    await saveWeddingPhoto(photo);
    expect(printed).toContain('Google Photos upload failed');
    expect(printed).toContain('Failed to delete temp blob');
    expect(printed).not.toContain('Marisol');
  });
});

describe('shared caches', () => {
  it('may never keep the approval page, whatever the platform', async () => {
    process.env.PLATFORM_OPTIMIZATION = 'cloudflare';
    const rules: Array<{ source: string; headers: Array<{ key: string; value: string }> }> = await require('../../next.config.js').headers();
    // The last matching rule wins.
    const rule = rules.filter(({ source }) => source.startsWith('/nupcibot/approvals/')).at(-1);
    expect(rule?.headers).toContainEqual({ key: 'Cache-Control', value: 'private, no-store' });
  });
});

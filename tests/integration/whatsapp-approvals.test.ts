/**
 * Integration tests - the couple's WhatsApp messages to NupciBot
 *
 * Signed requests go through the real webhook, proposal service and PostgreSQL.
 * Only the model is replaced: `runTurn` runs a scripted tool call instead.
 */

import { createHmac, randomInt, randomUUID } from 'crypto';
import { NextRequest } from 'next/server';

jest.mock('@/lib/ai/agent/run-turn', () => ({ runTurn: jest.fn() }));
jest.mock('@/lib/ai/song-assistant', () => ({ handleSongRequest: jest.fn(), handleCoupleSongRequest: jest.fn() }));
jest.mock('@/lib/ai/nupcibot', () => ({ generateNupciBotReply: jest.fn() }));
jest.mock('@/lib/ai/wedding-assistant', () => ({ generateWeddingReply: jest.fn() }));
jest.mock('@/lib/ai/retrieval', () => ({ retrieveChunks: jest.fn() }));
jest.mock('@/lib/db/vector-prisma', () => ({ isVectorEnabled: () => true }));
jest.mock('@/lib/guests/api-handlers', () => ({ invalidateStatsForWedding: jest.fn() }));
jest.mock('@/lib/ai/admin-chat-history', () => ({
  ...jest.requireActual('@/lib/ai/admin-chat-history'),
  getAdminWhatsappHistory: jest.fn(),
  appendAdminWhatsappTurn: jest.fn(),
}));

import { POST } from '@/app/(public)/api/webhooks/twilio/inbound/route';
import { appendAdminWhatsappTurn, getAdminWhatsappHistory } from '@/lib/ai/admin-chat-history';
import { executeTool } from '@/lib/ai/agent/registry';
import { runTurn, type TurnParams, type TurnResult } from '@/lib/ai/agent/run-turn';
import type { PendingApprovalResult } from '@/lib/ai/agent/types';
import { localizeDecision, localizePreview } from '@/lib/ai/proposals/localize';
import { deleteOldMessages } from '@/lib/ai/proposals/whatsapp-inbox';
import { whatsappTexts } from '@/lib/ai/proposals/whatsapp-reply';
import { handleCoupleSongRequest } from '@/lib/ai/song-assistant';
import { prisma } from '@/lib/db/prisma';

process.env.NEXTAUTH_SECRET ??= 'test-secret';
const AUTH_TOKEN = 'twilio-test-token';
const URL = 'https://nupci.test/api/webhooks/twilio/inbound';
const EMPTY = '<?xml version="1.0" encoding="UTF-8"?><Response></Response>';
const texts = whatsappTexts('ES');

const mockTurn = runTurn as jest.Mock;
const mockSong = handleCoupleSongRequest as jest.Mock;
const mockAppend = appendAdminWhatsappTurn as jest.Mock;

let plannerId: string;
let weddingId: string;
let adminId: string;
let phone: string;
let family: { id: string; name: string };
let logs: jest.SpyInstance[];
const sids: string[] = [];

const newPhone = () => `+34${randomInt(100_000_000, 999_999_999)}`;
const newSid = () => {
  const sid = `SM${randomUUID().replace(/-/g, '')}`;
  sids.push(sid);
  return sid;
};

async function createWedding(adminPhone: string, status: 'ACTIVE' | 'ARCHIVED' = 'ACTIVE') {
  const wedding = await prisma.wedding.create({
    data: {
      planner_id: plannerId,
      couple_names: 'Ana & Leo',
      wedding_date: new Date('2027-06-15'),
      wedding_time: '17:00',
      location: 'Test',
      rsvp_cutoff_date: new Date('2027-06-01'),
      created_by: plannerId,
      default_language: 'ES',
      status,
    },
  });
  const admin = await prisma.weddingAdmin.create({
    data: {
      name: 'Ana',
      email: `ana-${randomUUID()}@test.com`,
      phone: adminPhone,
      auth_provider: 'GOOGLE',
      wedding_id: wedding.id,
      invited_by: plannerId,
    },
  });
  return { weddingId: wedding.id, adminId: admin.id };
}

function request(body: string, sid: string, { from = phone, signature }: { from?: string; signature?: string | null } = {}) {
  const params: Record<string, string> = { From: `whatsapp:${from}`, Body: body, NumMedia: '0' };
  if (sid) params.MessageSid = sid;
  const data = URL + Object.keys(params).sort().map((key) => key + params[key]).join('');
  const signed = signature === undefined ? createHmac('sha1', AUTH_TOKEN).update(data, 'utf-8').digest('base64') : signature;
  return new NextRequest(URL, {
    method: 'POST',
    body: new URLSearchParams(params),
    headers: signed === null ? {} : { 'x-twilio-signature': signed },
  });
}

async function send(body: string, sid = newSid(), from = phone): Promise<string> {
  const res = await POST(request(body, sid, { from }));
  expect(res.status).toBe(200);
  return res.text();
}

/** A turn in which the model calls the RSVP tool and answers with `text`. */
function proposeOnTurn(text = 'He preparado el cambio.', outcome: TurnResult['outcome'] = 'completed') {
  mockTurn.mockImplementation(async ({ weddingId: wedding, plannerId: planner, role, actor }: TurnParams) => {
    const { output } = await executeTool(
      'update_family_rsvp',
      { weddingId: wedding, plannerId: planner, role, actor },
      { familyName: family.name, attending: true },
    );
    return { outcome, text, toolCalls: [], proposals: [output as PendingApprovalResult] };
  });
}

const codeIn = (xml: string) => /SI (\d{4}) para confirmar/.exec(xml)![1];
const wrongCode = (code: string) => String((Number(code) + 1) % 10_000).padStart(4, '0');
const attendance = async () =>
  (await prisma.familyMember.findMany({ where: { family_id: family.id } })).map((m) => m.attending);
const proposals = () => prisma.agentActionProposal.findMany({ where: { wedding_id: weddingId } });

beforeAll(async () => {
  process.env.TWILIO_AUTH_TOKEN = AUTH_TOKEN;
  ({ id: plannerId } = await prisma.weddingPlanner.create({
    data: { name: 'WA Planner', email: `wa-${randomUUID()}@test.com`, auth_provider: 'GOOGLE', created_by: 'test' },
  }));
});

beforeEach(async () => {
  jest.resetAllMocks();
  (getAdminWhatsappHistory as jest.Mock).mockResolvedValue([]);
  mockSong.mockResolvedValue(null);
  mockTurn.mockResolvedValue({ outcome: 'completed', text: 'Hola Ana', toolCalls: [], proposals: [] });
  logs = (['log', 'warn', 'error'] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
  phone = newPhone();
  ({ weddingId, adminId } = await createWedding(phone));
  family = await prisma.family.create({
    data: {
      wedding_id: weddingId,
      name: 'García',
      magic_token: randomUUID(),
      members: { create: [{ name: 'Eva', type: 'ADULT' }, { name: 'Luis', type: 'ADULT' }] },
    },
  });
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
  await prisma.whatsappInboundMessage.deleteMany({ where: { message_sid: { in: sids } } });
  await prisma.weddingPlanner.delete({ where: { id: plannerId } });
  await prisma.$disconnect();
});

describe('signature', () => {
  it.each([
    ['missing', null, 400],
    ['wrong', 'bm90IGEgc2lnbmF0dXJl', 403],
    ['of the right length but wrong', Buffer.alloc(20).toString('base64'), 403],
  ])('refuses a %s signature before doing anything', async (_name, signature, status) => {
    const sid = newSid();
    expect((await POST(request('hola', sid, { signature }))).status).toBe(status);
    expect(await prisma.whatsappInboundMessage.count({ where: { message_sid: sid } })).toBe(0);
    expect(mockTurn).not.toHaveBeenCalled();
  });

  it('does nothing when the auth token is not configured', async () => {
    delete process.env.TWILIO_AUTH_TOKEN;
    try {
      expect(await send('hola')).toBe(EMPTY);
      expect(mockTurn).not.toHaveBeenCalled();
    } finally {
      process.env.TWILIO_AUTH_TOKEN = AUTH_TOKEN;
    }
  });
});

describe('approving with a code', () => {
  it('shows the change and its code, and applies it only once confirmed', async () => {
    proposeOnTurn();
    const reply = await send('los García vienen');
    const [proposal] = await proposals();
    const preview = localizePreview(proposal.preview as never, 'ES');
    expect(reply).toContain('He preparado el cambio.');
    expect(reply).toContain(preview.subject);
    const code = codeIn(reply);
    expect(await attendance()).toEqual([null, null]);

    mockTurn.mockClear();
    mockSong.mockClear();
    const outcome = await send(`Sí, ${code}.`);
    expect(await attendance()).toEqual([true, true]);
    const [executed] = await proposals();
    expect(executed).toMatchObject({ status: 'EXECUTED', decided_by: adminId });
    const text = localizeDecision(
      { status: 'executed', proposalId: executed.id, result: executed.result as never, alreadyDecided: false },
      'ES',
    );
    expect(mockAppend).toHaveBeenLastCalledWith(adminId, 'Sí, .', text);
    expect(outcome).toContain('<Message>');
    expect(mockTurn).not.toHaveBeenCalled();
    expect(mockSong).not.toHaveBeenCalled();
  });

  it('cancels, in any of the languages', async () => {
    proposeOnTurn();
    const code = codeIn(await send('los García vienen'));
    await send(`nein ${code}`);
    expect(await attendance()).toEqual([null, null]);
    expect((await proposals())[0].status).toBe('REJECTED');
  });

  it.each([
    ['a fallback text', 'Lo siento, he tardado demasiado.', 'timeout'],
    ['no text', '', 'empty'],
  ] as const)('still sends the code with %s', async (_name, text, outcome) => {
    proposeOnTurn(text, outcome);
    const code = codeIn(await send('los García vienen'));
    await send(`SI ${code}`);
    expect(await attendance()).toEqual([true, true]);
  });

  it('says so when no code can be issued', async () => {
    proposeOnTurn();
    const transaction = jest.spyOn(prisma, '$transaction').mockRejectedValueOnce(new Error('db down'));
    const reply = await send('los García vienen');
    transaction.mockRestore();
    expect(reply).toContain(texts.cannotApprove);
    expect(reply).not.toMatch(/SI \d{4}/);
  });

  it('keeps the code out of the history, the model and the logs', async () => {
    proposeOnTurn();
    const code = codeIn(await send('los García vienen'));
    mockTurn.mockResolvedValue({ outcome: 'completed', text: 'Usa la opción.', toolCalls: [], proposals: [] });
    await send(`pues sí al ${code} por favor`);
    expect(mockTurn).toHaveBeenLastCalledWith(expect.objectContaining({ userMessage: 'pues sí al **** por favor' }));
    expect(await attendance()).toEqual([null, null]);
    await send(`SI ${code}`);

    const seen = JSON.stringify([mockAppend.mock.calls, mockTurn.mock.calls, mockSong.mock.calls.map(([p]) => p.message)]);
    expect(seen).not.toMatch(new RegExp(`(?<!\\d)${code}(?!\\d)`));
    for (const log of logs) {
      expect(JSON.stringify(log.mock.calls)).not.toMatch(new RegExp(`(SI|sí al) ${code}|García`));
    }
    const stored = await prisma.whatsappInboundMessage.findMany({ where: { message_sid: { in: sids } } });
    for (const { reply } of stored) expect(reply).not.toMatch(/SI \d{4}|Message/);
  });

  it('locks after five wrong codes', async () => {
    proposeOnTurn();
    const code = codeIn(await send('los García vienen'));
    for (let i = 0; i < 5; i++) await send(`SI ${wrongCode(code)}`);
    expect((await proposals())[0]).toMatchObject({ status: 'PENDING', code_attempts: 5 });
    await send(`SI ${code}`);
    expect(await attendance()).toEqual([null, null]);
    expect(mockAppend).toHaveBeenLastCalledWith(adminId, 'SI', localizeDecision({ status: 'locked' }, 'ES'));
    expect(mockTurn).toHaveBeenCalledTimes(1);
  });

  it('refuses an expired proposal', async () => {
    proposeOnTurn();
    const code = codeIn(await send('los García vienen'));
    const [{ id }] = await proposals();
    await prisma.agentActionProposal.update({ where: { id }, data: { expires_at: new Date(Date.now() - 1000) } });
    await send(`SI ${code}`);
    expect(await attendance()).toEqual([null, null]);
    expect((await proposals())[0].status).toBe('EXPIRED');
    expect(mockAppend).toHaveBeenLastCalledWith(adminId, 'SI', localizeDecision({ status: 'expired', proposalId: id }, 'ES'));
  });

  it("does not accept another couple's code", async () => {
    proposeOnTurn();
    const code = codeIn(await send('los García vienen'));
    const otherPhone = newPhone();
    await createWedding(otherPhone);
    await send(`SI ${code}`, newSid(), otherPhone);
    expect(await attendance()).toEqual([null, null]);
    expect((await proposals())[0]).toMatchObject({ status: 'PENDING', code_attempts: 0 });
  });
});

describe('a yes or no without its code', () => {
  it('gets a reminder while a code is pending', async () => {
    proposeOnTurn();
    const code = codeIn(await send('los García vienen'));
    mockTurn.mockClear();
    for (const message of ['sí', 'no', code]) expect(await send(message)).toContain(texts.codeReminder);
    expect(mockTurn).not.toHaveBeenCalled();
    expect(await attendance()).toEqual([null, null]);
  });

  const lastSaid = (content: string, awaitsApproval?: boolean) =>
    (getAdminWhatsappHistory as jest.Mock).mockResolvedValue([{ role: 'assistant', content, awaitsApproval }]);

  it('answers the model when it has just asked something, even with a code pending', async () => {
    proposeOnTurn();
    await send('los García vienen');
    lastSaid('¿Te refieres a los García López? 🙂');
    mockTurn.mockClear();
    mockTurn.mockResolvedValue({ outcome: 'completed', text: 'Vale', toolCalls: [], proposals: [] });
    expect(await send('sí')).toContain('Vale');
    expect(mockTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        userMessage: 'sí',
        history: [{ role: 'assistant', content: '¿Te refieres a los García López? 🙂' }],
      }),
    );
    expect(await attendance()).toEqual([null, null]);
  });

  it('still reminds when the question came with the change itself', async () => {
    proposeOnTurn('¿Lo confirmas?');
    await send('los García vienen');
    expect(mockAppend).toHaveBeenLastCalledWith(adminId, 'los García vienen', '¿Lo confirmas?', { awaitsApproval: true });
    lastSaid('¿Lo confirmas?', true);
    mockTurn.mockClear();
    expect(await send('sí')).toContain(texts.codeReminder);
    expect(mockTurn).not.toHaveBeenCalled();
  });

  it('treats a no followed by a number as conversation when no code was ever sent', async () => {
    expect(await send('no, 2027')).toContain('Hola Ana');
    expect(mockTurn).toHaveBeenCalledWith(expect.objectContaining({ userMessage: 'no, 2027' }));
  });

  it('goes to the model when nothing is pending', async () => {
    expect(await send('sí')).toContain('Hola Ana');
    expect(mockTurn).toHaveBeenCalledWith(expect.objectContaining({ userMessage: 'sí' }));
  });
});

describe('duplicate deliveries', () => {
  it('runs a turn once and repeats the original reply, code included', async () => {
    proposeOnTurn();
    const sid = newSid();
    const first = await send('los García vienen', sid);
    expect(await send('los García vienen', sid)).toBe(first);
    expect(mockTurn).toHaveBeenCalledTimes(1);
    expect(await proposals()).toHaveLength(1);
    await send(`SI ${codeIn(first)}`);
    expect(await attendance()).toEqual([true, true]);
  });

  it('runs once under parallel deliveries, which get an empty reply', async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    mockSong.mockImplementation(async () => {
      await finished;
      return { replyText: 'Añadida' };
    });
    const sid = newSid();
    const deliveries = Array.from({ length: 5 }, () => send('añade una canción', sid));
    // The winner is held until every other delivery has been answered.
    const early: string[] = [];
    deliveries.forEach((d) => void d.then((xml) => { early.push(xml); if (early.length === 4) finish(); }));
    const replies = await Promise.all(deliveries);
    expect(early.slice(0, 4)).toEqual([EMPTY, EMPTY, EMPTY, EMPTY]);
    expect(replies.filter((xml) => xml.includes('Añadida'))).toHaveLength(1);
    expect(mockSong).toHaveBeenCalledTimes(1);
  });

  it('decides once and does not count a repeated wrong code twice', async () => {
    proposeOnTurn();
    const code = codeIn(await send('los García vienen'));
    const wrong = newSid();
    expect(await send(`SI ${wrongCode(code)}`, wrong)).toBe(await send(`SI ${wrongCode(code)}`, wrong));
    expect((await proposals())[0].code_attempts).toBe(1);

    const right = newSid();
    const first = await send(`SI ${code}`, right);
    expect(await send(`SI ${code}`, right)).toBe(first);
    expect(await prisma.trackingEvent.count({ where: { family_id: family.id } })).toBe(1);
  });

  it('never runs a message again after a failure, and says it may be half done', async () => {
    const sid = newSid();
    mockTurn.mockRejectedValue(new Error('boom'));
    const first = await send('recuérdame llamar', sid);
    expect(first).toContain(texts.interrupted);
    expect(await send('recuérdame llamar', sid)).toBe(first);
    expect(mockTurn).toHaveBeenCalledTimes(1);
  });

  it('treats an old claim without a reply as a crashed run', async () => {
    const sid = newSid();
    await prisma.whatsappInboundMessage.create({ data: { message_sid: sid } });
    expect(await send('recuérdame llamar', sid)).toBe(EMPTY);
    await prisma.whatsappInboundMessage.update({
      where: { message_sid: sid },
      data: { created_at: new Date(Date.now() - 60_000) },
    });
    expect(await send('recuérdame llamar', sid)).toContain(texts.interrupted);
    expect(mockTurn).not.toHaveBeenCalled();
  });

  it('asks Twilio to retry when the message could not be claimed', async () => {
    const claim = jest.spyOn(prisma.whatsappInboundMessage, 'createMany').mockRejectedValueOnce(new Error('db down'));
    const sid = newSid();
    expect((await POST(request('hola', sid))).status).toBe(503);
    claim.mockRestore();
    expect(mockTurn).not.toHaveBeenCalled();
    expect(await send('hola', sid)).toContain('Hola Ana');
  });

  it('ignores an admin message without a MessageSid', async () => {
    expect(await send('hola', '')).toBe(EMPTY);
    expect(mockTurn).not.toHaveBeenCalled();
  });

  it('forgets messages after a day', async () => {
    const [old, recent] = [newSid(), newSid()];
    await prisma.whatsappInboundMessage.createMany({
      data: [{ message_sid: old, created_at: new Date(Date.now() - 25 * 3_600_000) }, { message_sid: recent }],
    });
    await deleteOldMessages();
    const left = await prisma.whatsappInboundMessage.findMany({ where: { message_sid: { in: [old, recent] } } });
    expect(left.map((m) => m.message_sid)).toEqual([recent]);
  });
});

describe('a number shared by admins', () => {
  it('neither runs a turn nor accepts a decision across weddings', async () => {
    proposeOnTurn();
    const code = codeIn(await send('los García vienen'));
    mockTurn.mockClear();
    mockSong.mockClear();
    await createWedding(phone);
    for (const message of ['los García vienen', `SI ${code}`, 'sí']) {
      expect(await send(message)).toContain(texts.ambiguousPhone);
    }
    expect(mockTurn).not.toHaveBeenCalled();
    expect(mockSong).not.toHaveBeenCalled();
    expect(await attendance()).toEqual([null, null]);
    expect((await proposals())[0]).toMatchObject({ status: 'PENDING', code_attempts: 0 });
  });

  it('serves a couple who share one phone, whoever of them proposed', async () => {
    await prisma.weddingAdmin.create({
      data: {
        name: 'Leo',
        email: `leo-${randomUUID()}@test.com`,
        phone,
        auth_provider: 'GOOGLE',
        wedding_id: weddingId,
        invited_by: plannerId,
      },
    });
    proposeOnTurn();
    const code = codeIn(await send('los García vienen'));
    await send(`SI ${code}`);
    expect(await attendance()).toEqual([true, true]);
  });

  it('ignores admins of weddings that are not active', async () => {
    await createWedding(phone, 'ARCHIVED');
    expect(await send('hola')).toContain('Hola Ana');
  });
});

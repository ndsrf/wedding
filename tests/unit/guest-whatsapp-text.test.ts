/**
 * Unit Tests for getGuestWhatsAppTextHandler
 * Verifies template selection for confirmed and unconfirmed guests
 */

import { getGuestWhatsAppTextHandler } from '@/lib/guests/api-handlers';
import { prisma } from '@/lib/db/prisma';
import { getTemplateForSending } from '@/lib/templates/crud';

jest.mock('@/lib/db/prisma', () => ({
  prisma: {
    family: {
      findUnique: jest.fn(),
    },
  },
}));

jest.mock('@/lib/templates/crud', () => ({
  getTemplateForSending: jest.fn(),
}));

jest.mock('@/lib/short-url', () => ({
  getShortUrlPath: jest.fn(() => Promise.resolve('/inv/ABC/123')),
}));

jest.mock('@/lib/date-formatter', () => ({
  formatDateByLanguage: jest.fn((date: Date) => date.toISOString().split('T')[0]),
}));

describe('getGuestWhatsAppTextHandler', () => {
  const baseWedding = {
    couple_names: 'Ana & Carlos',
    wedding_date: new Date('2026-06-15T12:00:00Z'),
    wedding_time: '18:00',
    location: 'Madrid',
    rsvp_cutoff_date: new Date('2026-05-15T12:00:00Z'),
    save_the_date_enabled: false,
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('uses REMINDER template for a confirmed guest (invitation already sent)', async () => {
    (prisma.family.findUnique as jest.Mock).mockResolvedValue({
      id: 'fam-1',
      wedding_id: 'wed-1',
      name: 'García',
      preferred_language: 'ES',
      reference_code: null,
      save_the_date_sent: false,
      members: [{ attending: true }],
      tracking_events: [{ id: 'ev-1' }],
      wedding: baseWedding,
    });
    (getTemplateForSending as jest.Mock).mockResolvedValue({
      body: 'Reminder for {{familyName}}',
    });

    const res = await getGuestWhatsAppTextHandler('fam-1', 'wed-1');
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(getTemplateForSending).toHaveBeenCalledWith('wed-1', 'REMINDER', 'ES', 'WHATSAPP');
    expect(json).toEqual({ success: true, data: { text: 'Reminder for García' } });
  });

  it('uses CONFIRMATION template for a confirmed guest when no invitation has been sent', async () => {
    (prisma.family.findUnique as jest.Mock).mockResolvedValue({
      id: 'fam-2',
      wedding_id: 'wed-1',
      name: 'López',
      preferred_language: 'EN',
      reference_code: null,
      save_the_date_sent: false,
      members: [{ attending: false }],
      tracking_events: [],
      wedding: baseWedding,
    });
    (getTemplateForSending as jest.Mock).mockResolvedValue({
      body: 'Confirmation for {{familyName}}',
    });

    const res = await getGuestWhatsAppTextHandler('fam-2', 'wed-1');
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(getTemplateForSending).toHaveBeenCalledWith('wed-1', 'CONFIRMATION', 'EN', 'WHATSAPP');
    expect(json).toEqual({ success: true, data: { text: 'Confirmation for López' } });
  });

  it('falls back to hardcoded reminder text for a confirmed guest when no REMINDER template is configured', async () => {
    (prisma.family.findUnique as jest.Mock).mockResolvedValue({
      id: 'fam-3',
      wedding_id: 'wed-1',
      name: 'Smith',
      preferred_language: 'EN',
      reference_code: null,
      save_the_date_sent: false,
      members: [{ attending: true }],
      tracking_events: [{ id: 'ev-1' }],
      wedding: baseWedding,
    });
    (getTemplateForSending as jest.Mock).mockResolvedValue(null);

    const res = await getGuestWhatsAppTextHandler('fam-3', 'wed-1');
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.data.text).toContain('Smith');
    expect(json.data.text).toContain('/inv/ABC/123');
  });

  it('uses INVITATION template for an unconfirmed guest with no invitation sent', async () => {
    (prisma.family.findUnique as jest.Mock).mockResolvedValue({
      id: 'fam-4',
      wedding_id: 'wed-1',
      name: 'Martínez',
      preferred_language: 'ES',
      reference_code: null,
      save_the_date_sent: false,
      members: [{ attending: null }],
      tracking_events: [],
      wedding: baseWedding,
    });
    (getTemplateForSending as jest.Mock).mockResolvedValue({
      body: 'Invite for {{familyName}}',
    });

    const res = await getGuestWhatsAppTextHandler('fam-4', 'wed-1');
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(getTemplateForSending).toHaveBeenCalledWith('wed-1', 'INVITATION', 'ES', 'WHATSAPP');
    expect(json).toEqual({ success: true, data: { text: 'Invite for Martínez' } });
  });

  it('uses SAVE_THE_DATE template for an unconfirmed guest when save-the-date is enabled and not sent', async () => {
    (prisma.family.findUnique as jest.Mock).mockResolvedValue({
      id: 'fam-5',
      wedding_id: 'wed-1',
      name: 'Ruiz',
      preferred_language: 'ES',
      reference_code: null,
      save_the_date_sent: false,
      members: [{ attending: null }],
      tracking_events: [],
      wedding: { ...baseWedding, save_the_date_enabled: true },
    });
    (getTemplateForSending as jest.Mock).mockResolvedValue({
      body: 'Save the date for {{familyName}}',
    });

    const res = await getGuestWhatsAppTextHandler('fam-5', 'wed-1');
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(getTemplateForSending).toHaveBeenCalledWith('wed-1', 'SAVE_THE_DATE', 'ES', 'WHATSAPP');
    expect(json).toEqual({ success: true, data: { text: 'Save the date for Ruiz' } });
  });
});

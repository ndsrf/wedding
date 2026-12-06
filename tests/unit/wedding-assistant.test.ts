/**
 * Unit tests for the AI Wedding Assistant service
 *
 * Tests prompt construction, provider selection, language handling,
 * and graceful degradation when API keys are missing.
 */

// ─── Mock AI SDKs before importing the module under test ────────────────────
// jest.mock is hoisted, so factories must not reference variables declared
// in this file. We expose the inner jest.fn() through module-level state
// that the factories close over.

const mockOpenAICreate = jest.fn();
const mockGeminiGenerateContent = jest.fn();

jest.mock('openai', () => {
  const MockOpenAI = jest.fn().mockImplementation(() => ({
    chat: { completions: { create: mockOpenAICreate } },
  }));
  return { default: MockOpenAI, __esModule: true };
});

jest.mock('@google/genai', () => {
  const MockGoogleGenAI = jest.fn().mockImplementation(() => ({
    models: { generateContent: mockGeminiGenerateContent },
  }));
  return { GoogleGenAI: MockGoogleGenAI };
});

jest.mock('@/lib/db/prisma', () => ({
  prisma: {
    plannerLicense: { findUnique: jest.fn().mockResolvedValue(null) },
    resourceUsage: {
      create: jest.fn().mockResolvedValue({}),
      aggregate: jest.fn().mockResolvedValue({ _sum: { count: 0 } }),
    },
  },
}));

// ─── Imports (after mocks) ───────────────────────────────────────────────────

import { generateWeddingReply } from '@/lib/ai/wedding-assistant';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const baseWedding = {
  id: 'wedding-1',
  planner_id: 'planner-1',
  theme_id: null,
  wedding_day_theme_id: null,
  wedding_day_invitation_template_id: null,
  invitation_template_id: null,
  couple_names: 'Alice & Bob',
  wedding_date: new Date('2026-09-15T00:00:00Z'),
  wedding_time: '16:00',
  location: 'Villa Sunset, Marbella',
  rsvp_cutoff_date: new Date('2026-08-01T00:00:00Z'),
  dress_code: 'Black Tie',
  additional_info: 'Ceremony starts promptly at 16:00',
  payment_tracking_mode: 'MANUAL' as const,
  allow_guest_additions: true,
  default_language: 'EN' as const,
  wedding_country: 'ES',
  status: 'ACTIVE' as const,
  created_at: new Date(),
  created_by: 'admin',
  updated_at: new Date(),
  updated_by: null,
  transportation_question_enabled: false,
  transportation_question_text: null,
  dietary_restrictions_enabled: true,
  accessibility_needs_enabled: false,
  save_the_date_enabled: false,
  whatsapp_mode: 'BUSINESS' as const,
  short_url_initials: null,
  extra_question_1_enabled: false,
  extra_question_1_text: null,
  extra_question_2_enabled: false,
  extra_question_2_text: null,
  extra_question_3_enabled: false,
  extra_question_3_text: null,
  extra_info_1_enabled: false,
  extra_info_1_label: null,
  extra_info_2_enabled: false,
  extra_info_2_label: null,
  extra_info_3_enabled: false,
  extra_info_3_label: null,
  family_dropdown_question_1_enabled: false,
  family_dropdown_question_1_label: null,
  family_dropdown_question_1_options: null,
  guest_yn_question_1_enabled: false,
  guest_yn_question_1_text: null,
  guest_yn_question_2_enabled: false,
  guest_yn_question_2_text: null,
  guest_yn_question_3_enabled: false,
  guest_yn_question_3_text: null,
  guest_dropdown_question_1_enabled: false,
  guest_dropdown_question_1_label: null,
  guest_dropdown_question_1_options: null,
  guest_dropdown_question_2_enabled: false,
  guest_dropdown_question_2_label: null,
  guest_dropdown_question_2_options: null,
  guest_dropdown_question_3_enabled: false,
  guest_dropdown_question_3_label: null,
  guest_dropdown_question_3_options: null,
  guest_text_question_1_enabled: false,
  guest_text_question_1_label: null,
  guest_text_question_2_enabled: false,
  guest_text_question_2_label: null,
  guest_text_question_3_enabled: false,
  guest_text_question_3_label: null,
  song_question_family_enabled: false,
  song_question_family_text: null,
  song_question_family_source: null,
  song_question_individual_enabled: false,
  song_question_individual_text: null,
  song_question_individual_source: null,
  spotify_playlist_id: null,
  spotify_playlist_url: null,
  layout_elements: null,
  deleted_at: null,
  deleted_by: null,
  license_deleted: false,
  disabled_at: null,
  disabled_by: null,
  is_disabled: false,
  gift_iban: 'ES91 2100 0418 4502 0005 1332',
  show_iban_on_rsvp: true,
  show_nupcibot_whatsapp_link: true,
  show_nupci_banner: true,
  couple_table_id: null,
  couple_member_1_seat_angle: null,
  couple_member_2_seat_angle: null,
  couple_member_1_seat_index: null,
  couple_member_2_seat_index: null,
  main_event_location_id: null,
  wizard_completed: false,
  wizard_current_step: null,
  wizard_completed_at: null,
  wizard_skipped: false,
  google_photos_album_id: null,
  google_photos_share_url: null,
  google_photos_refresh_token: null,
  google_photos_access_token: null,
  google_photos_token_expiry: null,
  customer_id: null,
  contract_id: null,
  planned_guests: null,
  planned_gift_per_person: null,
  design_system: null,
  admin_schedule_token: null,
  planner_schedule_token: null,
};

const baseFamily = {
  name: 'The Smith Family',
  magic_token: 'token-abc123',
  preferred_language: 'EN' as const,
  extra_question_1_answer: null,
  extra_question_2_answer: null,
  extra_question_3_answer: null,
  extra_info_1_value: null,
  extra_info_2_value: null,
  extra_info_3_value: null,
  family_dropdown_question_1_answer: null,
  members: [
    {
      name: 'John Smith',
      attending: true,
      guest_yn_question_1_answer: null,
      guest_yn_question_2_answer: null,
      guest_yn_question_3_answer: null,
      guest_dropdown_question_1_answer: null,
      guest_dropdown_question_2_answer: null,
      guest_dropdown_question_3_answer: null,
      guest_text_question_1_answer: null,
      guest_text_question_2_answer: null,
      guest_text_question_3_answer: null,
    },
    {
      name: 'Jane Smith',
      attending: null,
      guest_yn_question_1_answer: null,
      guest_yn_question_2_answer: null,
      guest_yn_question_3_answer: null,
      guest_dropdown_question_1_answer: null,
      guest_dropdown_question_2_answer: null,
      guest_dropdown_question_3_answer: null,
      guest_text_question_1_answer: null,
      guest_text_question_2_answer: null,
      guest_text_question_3_answer: null,
    },
  ],
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function setEnv(vars: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(vars)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('generateWeddingReply', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    // Start each test with a clean env
    setEnv({
      OPENAI_API_KEY: undefined,
      GEMINI_API_KEY: undefined,
      AI_PROVIDER: undefined,
      OPENAI_MODEL: undefined,
      GEMINI_MODEL: undefined,
      APP_URL: 'https://wedding.example.com',
    });
  });

  afterAll(() => {
    // Restore original env
    process.env = { ...originalEnv };
  });

  // ── Provider selection ─────────────────────────────────────────────────────

  describe('provider selection', () => {
    it('returns null when no AI provider key is configured', async () => {
      const result = await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');
      expect(result).toBeNull();
    });

    it('uses OpenAI when OPENAI_API_KEY is set and AI_PROVIDER is unset', async () => {
      setEnv({ OPENAI_API_KEY: 'sk-test-key' });
      mockOpenAICreate.mockResolvedValue({
        choices: [{ message: { content: 'OpenAI reply' } }],
      });

      const result = await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');

      expect(mockOpenAICreate).toHaveBeenCalledTimes(1);
      expect(result).toBe('OpenAI reply');
    });

    it('uses Gemini when AI_PROVIDER=gemini and GEMINI_API_KEY is set', async () => {
      setEnv({ GEMINI_API_KEY: 'gemini-key', AI_PROVIDER: 'gemini' });
      mockGeminiGenerateContent.mockResolvedValue({
        text: 'Gemini reply',
      });

      const result = await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');

      expect(mockGeminiGenerateContent).toHaveBeenCalledTimes(1);
      expect(result).toBe('Gemini reply');
    });

    it('uses OpenAI when AI_PROVIDER=openai explicitly', async () => {
      setEnv({ OPENAI_API_KEY: 'sk-test-key', AI_PROVIDER: 'openai' });
      mockOpenAICreate.mockResolvedValue({
        choices: [{ message: { content: 'OpenAI explicit reply' } }],
      });

      const result = await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');

      expect(mockOpenAICreate).toHaveBeenCalledTimes(1);
      expect(result).toBe('OpenAI explicit reply');
    });

    it('falls back to Gemini when OPENAI_API_KEY is absent but GEMINI_API_KEY is set', async () => {
      setEnv({ GEMINI_API_KEY: 'gemini-key' });
      mockGeminiGenerateContent.mockResolvedValue({
        text: 'Gemini fallback',
      });

      const result = await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');

      expect(mockGeminiGenerateContent).toHaveBeenCalledTimes(1);
      expect(result).toBe('Gemini fallback');
    });
  });

  // ── Prompt content ─────────────────────────────────────────────────────────

  describe('prompt content', () => {
    beforeEach(() => {
      setEnv({ OPENAI_API_KEY: 'sk-test-key', AI_PROVIDER: 'openai' });
    });

    function captureSystemPrompt(): string {
      return (mockOpenAICreate.mock.calls[0][0].messages as { role: string; content: string }[])
        .find(m => m.role === 'system')?.content ?? '';
    }

    it('includes couple names in the system prompt', async () => {
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
      await generateWeddingReply('Who is getting married?', baseWedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('Alice & Bob');
    });

    it('includes the venue/location', async () => {
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
      await generateWeddingReply('Where is the wedding?', baseWedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('Villa Sunset, Marbella');
    });

    it('includes the gift IBAN', async () => {
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
      await generateWeddingReply('How do I send a gift?', baseWedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('ES91 2100 0418 4502 0005 1332');
    });

    it('includes the dress code when set', async () => {
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
      await generateWeddingReply('What should I wear?', baseWedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('Black Tie');
    });

    it('omits dress code section when not set', async () => {
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
      const weddingNoDressCode = { ...baseWedding, dress_code: null };
      await generateWeddingReply('What to wear?', weddingNoDressCode, baseFamily, 'EN');
      expect(captureSystemPrompt()).not.toContain('Dress Code');
    });

    it('omits IBAN section when gift_iban is null', async () => {
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
      const weddingNoIban = { ...baseWedding, gift_iban: null };
      await generateWeddingReply('Gift?', weddingNoIban, baseFamily, 'EN');
      expect(captureSystemPrompt()).not.toContain('IBAN');
    });

    it('includes the guest family name', async () => {
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
      await generateWeddingReply('Am I invited?', baseWedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('The Smith Family');
    });

    it('includes the RSVP link for the family', async () => {
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
      await generateWeddingReply('How do I RSVP?', baseWedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('https://wedding.example.com/rsvp/token-abc123');
    });

    it('lists attending and pending members', async () => {
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
      await generateWeddingReply('Who is confirmed?', baseWedding, baseFamily, 'EN');
      const prompt = captureSystemPrompt();
      expect(prompt).toContain('John Smith');
      expect(prompt).toContain('Jane Smith');
    });

    it('works without a family (null) — omits guest section', async () => {
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
      await generateWeddingReply('Where is the wedding?', baseWedding, null, 'EN');
      const prompt = captureSystemPrompt();
      expect(prompt).not.toContain('Guest Family');
      expect(prompt).not.toContain('RSVP Link');
    });
  });

  // ── Language handling ──────────────────────────────────────────────────────

  describe('language handling', () => {
    beforeEach(() => {
      setEnv({ OPENAI_API_KEY: 'sk-test-key', AI_PROVIDER: 'openai' });
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'reply' } }] });
    });

    function captureSystemPrompt(): string {
      return (mockOpenAICreate.mock.calls[0][0].messages as { role: string; content: string }[])
        .find(m => m.role === 'system')?.content ?? '';
    }

    it.each([
      ['EN', 'English', 'contact the couple directly'],
      ['ES', 'Spanish', 'contactar directamente con los novios'],
      ['FR', 'French', 'contacter les mariés directement'],
      ['IT', 'Italian', 'contattare direttamente gli sposi'],
      ['DE', 'German', 'Brautleute gerne direkt kontaktieren'],
    ])('language %s → instructs model to respond in %s and uses correct suffix', async (lang: string, langLabel: string, suffix: string) => {
      await generateWeddingReply('Hello?', baseWedding, baseFamily, lang);
      const prompt = captureSystemPrompt();
      expect(prompt).toContain(langLabel);
      expect(prompt).toContain(suffix);
    });

    it('defaults to English for unknown language codes', async () => {
      await generateWeddingReply('Hello?', baseWedding, baseFamily, 'XX');
      const prompt = captureSystemPrompt();
      expect(prompt).toContain('English');
    });
  });

  // ── Error handling ─────────────────────────────────────────────────────────

  describe('error handling', () => {
    it('returns null when OpenAI throws an error', async () => {
      setEnv({ OPENAI_API_KEY: 'sk-test-key', AI_PROVIDER: 'openai' });
      mockOpenAICreate.mockRejectedValue(new Error('OpenAI API error'));

      const result = await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');

      expect(result).toBeNull();
    });

    it('returns null when Gemini throws an error', async () => {
      setEnv({ GEMINI_API_KEY: 'gemini-key', AI_PROVIDER: 'gemini' });
      mockGeminiGenerateContent.mockRejectedValue(new Error('Gemini API error'));

      const result = await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');

      expect(result).toBeNull();
    });

    it('returns null when OpenAI returns an empty choices array', async () => {
      setEnv({ OPENAI_API_KEY: 'sk-test-key', AI_PROVIDER: 'openai' });
      mockOpenAICreate.mockResolvedValue({ choices: [] });

      const result = await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');

      expect(result).toBeNull();
    });

    it('returns null when Gemini returns empty text', async () => {
      setEnv({ GEMINI_API_KEY: 'gemini-key', AI_PROVIDER: 'gemini' });
      mockGeminiGenerateContent.mockResolvedValue({
        text: '',
      });

      const result = await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');

      expect(result).toBeNull();
    });
  });

  // ── OpenAI model configuration ─────────────────────────────────────────────

  describe('model configuration', () => {
    it('uses gpt-4o-mini by default for OpenAI', async () => {
      setEnv({ OPENAI_API_KEY: 'sk-test-key', AI_PROVIDER: 'openai' });
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

      await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');

      expect(mockOpenAICreate).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'gpt-4o-mini' })
      );
    });

    it('respects OPENAI_MODEL env override', async () => {
      setEnv({ OPENAI_API_KEY: 'sk-test-key', AI_PROVIDER: 'openai', OPENAI_MODEL: 'gpt-4o' });
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

      await generateWeddingReply('Hello?', baseWedding, baseFamily, 'EN');

      expect(mockOpenAICreate).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'gpt-4o' })
      );
    });

    it('passes the guest message as the user role message to OpenAI', async () => {
      setEnv({ OPENAI_API_KEY: 'sk-test-key', AI_PROVIDER: 'openai' });
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

      await generateWeddingReply('What is the dress code?', baseWedding, baseFamily, 'EN');

      const messages = mockOpenAICreate.mock.calls[0][0].messages as { role: string; content: string }[];
      const userMessage = messages.find(m => m.role === 'user');
      expect(userMessage?.content).toBe('What is the dress code?');
    });
  });

  // ── Transportation and extra questions ─────────────────────────────────────

  describe('optional wedding fields', () => {
    beforeEach(() => {
      setEnv({ OPENAI_API_KEY: 'sk-test-key', AI_PROVIDER: 'openai' });
      mockOpenAICreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
    });

    function captureSystemPrompt(): string {
      return (mockOpenAICreate.mock.calls[0][0].messages as { role: string; content: string }[])
        .find(m => m.role === 'system')?.content ?? '';
    }

    it('includes transportation info when enabled', async () => {
      const wedding = {
        ...baseWedding,
        transportation_question_enabled: true,
        transportation_question_text: { en: 'Shuttle bus from Hotel Marbella at 15:00', es: 'Autobús desde el Hotel Marbella a las 15:00' },
      };
      await generateWeddingReply('How do I get there?', wedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('Shuttle bus from Hotel Marbella at 15:00');
    });

    it('omits transportation when disabled', async () => {
      await generateWeddingReply('How do I get there?', baseWedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).not.toContain('Transportation');
    });

    it('includes extra questions when enabled', async () => {
      const wedding = {
        ...baseWedding,
        extra_question_1_enabled: true,
        extra_question_1_text: { en: 'Will you need a parking space?', es: '¿Necesitas aparcamiento?' },
      };
      await generateWeddingReply('Parking?', wedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('Will you need a parking space?');
    });

    it('mentions dietary restrictions when enabled', async () => {
      await generateWeddingReply('Food options?', baseWedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('Dietary restrictions');
    });

    it('mentions guest additions when allowed', async () => {
      await generateWeddingReply('Can I bring a plus one?', baseWedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('additional family members');
    });

    it('includes location address when provided', async () => {
      await generateWeddingReply('Where is the venue?', baseWedding, baseFamily, 'EN', null, null, {
        address: 'Carrer de la Pau 12, Barcelona',
        url: null,
        google_maps_url: null,
        notes: null,
      });
      expect(captureSystemPrompt()).toContain('Carrer de la Pau 12, Barcelona');
    });

    it('includes venue website when provided', async () => {
      await generateWeddingReply('Where is the venue?', baseWedding, baseFamily, 'EN', null, null, {
        address: null,
        url: 'https://venue.example.com',
        google_maps_url: null,
        notes: null,
      });
      expect(captureSystemPrompt()).toContain('https://venue.example.com');
    });

    it('includes Google Maps URL when provided', async () => {
      await generateWeddingReply('Where is the venue?', baseWedding, baseFamily, 'EN', null, null, {
        address: null,
        url: null,
        google_maps_url: 'https://maps.google.com/?q=venue',
        notes: null,
      });
      expect(captureSystemPrompt()).toContain('https://maps.google.com/?q=venue');
    });

    it('includes location notes when provided', async () => {
      await generateWeddingReply('Where is the venue?', baseWedding, baseFamily, 'EN', null, null, {
        address: null,
        url: null,
        google_maps_url: null,
        notes: 'Ring the doorbell on arrival',
      });
      expect(captureSystemPrompt()).toContain('Ring the doorbell on arrival');
    });

    it('omits location fields when no location is provided', async () => {
      await generateWeddingReply('Where is the venue?', baseWedding, baseFamily, 'EN', null, null, null);
      const prompt = captureSystemPrompt();
      expect(prompt).not.toContain('Address:');
      expect(prompt).not.toContain('Venue Website:');
      expect(prompt).not.toContain('Google Maps:');
      expect(prompt).not.toContain('Location Notes:');
    });

    it('includes the Spotify playlist link when the playlist exists', async () => {
      const wedding = { ...baseWedding, spotify_playlist_url: 'https://open.spotify.com/playlist/abc123' };
      await generateWeddingReply('Is there a playlist?', wedding, baseFamily, 'EN');
      const prompt = captureSystemPrompt();
      expect(prompt).toContain('https://open.spotify.com/playlist/abc123');
      expect(prompt).toContain('built only from songs guests have requested');
    });

    it('mentions the playlist is not created yet when song suggestions are enabled but no playlist exists', async () => {
      const wedding = { ...baseWedding, spotify_playlist_url: null, song_question_family_enabled: true };
      await generateWeddingReply('Is there a playlist?', wedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).toContain('not created yet');
    });

    it('omits any Spotify playlist mention when song suggestions are disabled and no playlist exists', async () => {
      await generateWeddingReply('Is there a playlist?', baseWedding, baseFamily, 'EN');
      expect(captureSystemPrompt()).not.toContain('Spotify');
    });
  });
});

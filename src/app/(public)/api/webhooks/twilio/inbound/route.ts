/**
 * Twilio Inbound WhatsApp Webhook
 *
 * Receives incoming WhatsApp messages sent by guests, records them as
 * MESSAGE_RECEIVED tracking events, and auto-replies with an AI-generated
 * response using the wedding's context.
 *
 * POST /api/webhooks/twilio/inbound
 *
 * Setup: In the Twilio console, set this URL as the "When a message comes in"
 * webhook for your WhatsApp sender (Messaging → Senders → WhatsApp).
 * The URL must be publicly accessible (not localhost).
 *
 * The response uses TwiML so Twilio sends the AI reply directly to the guest.
 * AI calls typically complete in 2–5 s; Twilio's webhook timeout is 15 s.
 */

import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { validateTwilioSignature } from '@/lib/webhooks/twilio-validator';
import { generateWeddingReply, type InvitationTemplateContext, type LocationContext, type MenuContext, type ItineraryItemContext } from '@/lib/ai/wedding-assistant';
import { handleSongRequest, handleCoupleSongRequest } from '@/lib/ai/song-assistant';
import { getAdminWhatsappHistory, appendAdminWhatsappTurn } from '@/lib/ai/admin-chat-history';
import { generateNupciBotReply } from '@/lib/ai/nupcibot';
import { generateRagReply } from '@/lib/ai/rag-chat';
import { isVectorEnabled } from '@/lib/db/vector-prisma';
import { getShortUrlPath } from '@/lib/short-url';
import { isWeddingDay } from '@/lib/date-formatter';
import type { TemplateDesign } from '@/types/invitation-template';
import { generateUniqueFilename } from '@/lib/storage';
import { saveWeddingPhoto } from '@/lib/photos/save-wedding-photo';
import { t as translate } from '@/lib/i18n/server';
import type { Language } from '@/lib/i18n/config';
import { errorClass, withTurnSpan } from '@/lib/ai/agent/tracing';

export const runtime = 'nodejs';

// ============================================================================
// TWIML HELPERS
// ============================================================================

/** Escape special XML characters in a string */
function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** TwiML with no outbound message (acknowledge only) */
function emptyTwiML(): NextResponse {
  return new NextResponse('<?xml version="1.0" encoding="UTF-8"?><Response></Response>', {
    status: 200,
    headers: { 'Content-Type': 'text/xml' },
  });
}

/** TwiML that sends a WhatsApp reply back to the sender */
function messageTwiML(text: string): NextResponse {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(text)}</Message></Response>`;
  return new NextResponse(xml, {
    status: 200,
    headers: { 'Content-Type': 'text/xml' },
  });
}

// ============================================================================
// PHONE NORMALISATION
// ============================================================================

/**
 * Strip the "whatsapp:" prefix and any surrounding whitespace.
 * Returns the E.164 phone number (e.g. "+34612345678").
 */
function extractPhone(raw: string): string {
  return raw.replace(/^whatsapp:/i, '').trim();
}

// ============================================================================
// RETRY LOGIC FOR DATABASE OPERATIONS
// ============================================================================

/**
 * Retry a database operation with exponential backoff.
 * Useful for handling transient connection timeouts.
 *
 * @param operation - Async function to retry
 * @param maxRetries - Maximum number of retry attempts (default: 2)
 * @param baseDelay - Base delay in milliseconds (default: 100ms)
 * @returns Result of the operation
 */
async function retryDbOperation<T>(
  operation: () => Promise<T>,
  maxRetries = 2,
  baseDelay = 100
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;

      // Check if error is a connection timeout that's worth retrying
      const errorMessage = error instanceof Error ? error.message : String(error);
      const isRetryable = errorMessage.includes('timeout') ||
                          errorMessage.includes('Connection terminated');

      if (attempt < maxRetries && isRetryable) {
        // Exponential backoff: 100ms, 200ms, 400ms, etc.
        const delay = baseDelay * Math.pow(2, attempt);
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }

      // If not retryable or max retries reached, throw the error
      throw error;
    }
  }

  throw lastError;
}

// ============================================================================
// NUPCIBOT LINK FORMATTING FOR WHATSAPP
// ============================================================================

/**
 * Convert Nupcibot's [LINKS] and References blocks into WhatsApp-friendly text.
 *
 * [LINKS] input:
 *   [LINKS]
 *   /admin/guests|Guest Management
 *
 * References input (from RAG):
 *   References
 *   - checklist.pdf|https://blob.example.com/checklist.pdf
 *   - platform-docs          ← no URL → plain label only
 *
 * Both are converted to "Label: url" plain-text lines that WhatsApp auto-hyperlinks.
 */
async function formatNupcibotReplyForWhatsApp(reply: string, language: string): Promise<string> {
  const appUrl = (process.env.APP_URL ?? '').replace(/\/$/, '');

  // Convert [LINKS] block (/path|Label) → "Label: APP_URL/path"
  let formatted = reply.replace(
    /\[LINKS\]\s*((?:\/\S+\|[^\n]+\n?)*)/g,
    (_match, linksBlock: string) => {
      const lines = linksBlock
        .split('\n')
        .map((line) => {
          const [path, ...labelParts] = line.trim().split('|');
          const label = labelParts.join('|').trim();
          return path && label ? `${label}: ${appUrl}${path.trim()}` : '';
        })
        .filter(Boolean);
      return lines.length ? `\n\n${lines.join('\n')}` : '';
    },
  );

  // Convert References block (filename|url or plain filename) → translated bold heading + "filename: url" lines
  const referencesHeading = await translate('admin.nupcibot.referencesTitle', language as Parameters<typeof translate>[1]);
  formatted = formatted.replace(
    /\n+(?:\*\*)?References(?:\*\*)?:?\n([\s\S]*)$/i,
    (_match, refsBlock: string) => {
      const lines = refsBlock
        .split('\n')
        .map((line) => {
          const cleaned = line.replace(/^[-*]\s*/, '').trim();
          if (!cleaned) return '';
          const pipeIdx = cleaned.indexOf('|');
          if (pipeIdx === -1) return cleaned;
          const label = cleaned.slice(0, pipeIdx).trim();
          const url = cleaned.slice(pipeIdx + 1).trim();
          return url ? `${label}: ${url}` : label;
        })
        .filter(Boolean);
      return lines.length ? `\n\n*${referencesHeading}*\n${lines.join('\n')}` : '';
    },
  );

  return formatted.trim();
}

// ============================================================================
// WEBHOOK HANDLER
// ============================================================================

export async function POST(request: NextRequest) {
  try {
    // --- Parse form data -------------------------------------------------
    const formData = await request.formData();
    const params: Record<string, string> = {};
    for (const [key, value] of formData.entries()) {
      params[key] = value as string;
    }

    // --- Validate Twilio signature ----------------------------------------
    const signature = request.headers.get('x-twilio-signature');
    if (!signature) {
      console.warn('[TWILIO_INBOUND] Missing X-Twilio-Signature header');
      return NextResponse.json({ success: false }, { status: 400 });
    }

    const authToken = process.env.TWILIO_AUTH_TOKEN;
    if (!authToken) {
      console.error('[TWILIO_INBOUND] TWILIO_AUTH_TOKEN not configured');
      return emptyTwiML();
    }

    const isValid = validateTwilioSignature(request.url, params, signature, authToken);
    if (!isValid) {
      console.warn('[TWILIO_INBOUND] Invalid Twilio signature', {
        messageSid: params.MessageSid,
      });
      return NextResponse.json({ success: false }, { status: 403 });
    }

    // --- Extract message fields -------------------------------------------
    const fromPhone = extractPhone(params.From ?? '');
    const body = (params.Body ?? '').trim();
    const messageSid = params.MessageSid ?? '';
    const numMedia = parseInt(params.NumMedia ?? '0', 10);

    console.log('[TWILIO_INBOUND] Received message', {
      messageSid,
      bodyLength: body.length,
      numMedia,
    });

    if (!fromPhone) {
      return emptyTwiML();
    }

    // --- Check if sender is a wedding admin --------------------------------
    // Admin messages are routed through NupciBot instead of the guest AI.
    // Scope to ACTIVE weddings only to prevent cross-tenant information leakage
    // in a multi-tenant system where phone numbers are not globally unique.
    if (body) {
      const matchingAdmin = await prisma.weddingAdmin.findFirst({
        where: {
          phone: fromPhone,
          wedding: { status: 'ACTIVE' },
        },
        include: { wedding: true },
      });

      if (matchingAdmin) {
        console.log('[TWILIO_INBOUND] Sender is wedding admin, routing to NupciBot', {
          adminId: matchingAdmin.id,
          weddingId: matchingAdmin.wedding_id,
        });

        const language = String(matchingAdmin.wedding?.default_language ?? 'EN');

        const turn = {
          channel: 'whatsapp' as const,
          role: 'wedding_admin' as const,
          language,
          weddingId: matchingAdmin.wedding_id,
          plannerId: matchingAdmin.wedding?.planner_id,
          conversationId: matchingAdmin.id,
        };
        const nupcibotReply = await withTurnSpan(turn, async () => {
          // Admin WhatsApp messages aren't logged as TrackingEvent (that model
          // requires a family_id, which an admin message doesn't have), so
          // reconstruct short-lived history from Redis instead — without it,
          // a clarifying "which song?" and the guest's next message ("Bohemian
          // Rhapsody by Queen") would look like two disconnected messages.
          const chatHistory = await getAdminWhatsappHistory(matchingAdmin.id);

          // Give the couple's own song requests the same shortcut guests get
          // (see handleSongRequest below) — if this message looks like a song
          // suggestion, handle it directly and skip NupciBot for this turn.
          let nupcibotReply: string | null = null;
          if (matchingAdmin.wedding) {
            try {
              const songResult = await handleCoupleSongRequest({
                wedding: matchingAdmin.wedding,
                message: body,
                history: chatHistory,
                language,
              });
              nupcibotReply = songResult?.replyText ?? null;
            } catch (err) {
              console.error('[TWILIO_INBOUND] Couple song assistant failed, falling back to NupciBot:', errorClass(err));
            }
          }

          if (!nupcibotReply) {
            if (isVectorEnabled()) {
              nupcibotReply = await generateRagReply({
                userMessage: body,
                history: chatHistory,
                language,
                userName: matchingAdmin.name,
                weddingId: matchingAdmin.wedding_id,
                role: 'wedding_admin',
              });
            } else {
              nupcibotReply = await generateNupciBotReply(
                body,
                chatHistory,
                language,
                matchingAdmin.name,
                matchingAdmin.wedding_id,
              );
            }
          }

          return nupcibotReply;
        });

        if (!nupcibotReply) {
          console.warn('[TWILIO_INBOUND] NupciBot returned no reply for admin', matchingAdmin.id);
          return emptyTwiML();
        }

        void appendAdminWhatsappTurn(matchingAdmin.id, body, nupcibotReply);

        const whatsappReply = await formatNupcibotReplyForWhatsApp(nupcibotReply, language);
        return messageTwiML(whatsappReply);
      }
    }

    // --- Handle media attachments (photos sent via WhatsApp) --------------
    if (numMedia > 0) {
      // Find the family first so we know the wedding_id.
      // Scope to ACTIVE weddings to prevent cross-tenant leakage.
      const mediaFamily = await prisma.family.findFirst({
        where: {
          OR: [{ whatsapp_number: fromPhone }, { phone: fromPhone }],
          wedding: { status: 'ACTIVE' },
        },
        select: { id: true, wedding_id: true, name: true, preferred_language: true },
      });

      if (mediaFamily) {
        for (let i = 0; i < numMedia; i++) {
          const mediaUrl = params[`MediaUrl${i}`];
          const mediaContentType = params[`MediaContentType${i}`] ?? 'image/jpeg';

          if (!mediaUrl || !mediaContentType.startsWith('image/')) continue;

          try {
            // Fetch the media from Twilio (requires Twilio auth)
            const accountSid = process.env.TWILIO_ACCOUNT_SID;
            const authToken = process.env.TWILIO_AUTH_TOKEN;
            const fetchRes = await fetch(mediaUrl, {
              headers: {
                Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
              },
            });

            if (!fetchRes.ok) {
              console.warn('[TWILIO_INBOUND] Failed to fetch media', { messageSid, index: i, status: fetchRes.status });
              continue;
            }

            const buffer = Buffer.from(await fetchRes.arrayBuffer());
            const ext = mediaContentType.split('/')[1]?.split(';')[0] ?? 'jpg';
            const filename = generateUniqueFilename(`whatsapp-photo.${ext}`);

            await saveWeddingPhoto({
              weddingId: mediaFamily.wedding_id,
              buffer,
              filename,
              contentType: mediaContentType,
              source: 'WHATSAPP',
              senderName: mediaFamily.name,
              approved: true,
              logPrefix: '[TWILIO_INBOUND]',
            });

            console.log('[TWILIO_INBOUND] Saved WhatsApp photo to gallery', {
              wedding_id: mediaFamily.wedding_id,
              familyId: mediaFamily.id,
            });
          } catch (err) {
            console.error('[TWILIO_INBOUND] Error saving WhatsApp photo:', errorClass(err));
          }
        }
      }

      // If the message has only media and no text body, acknowledge and return
      if (!body) {
        const guestLanguage = (mediaFamily?.preferred_language.toLowerCase() ?? 'es') as Language;
        const photoSharedMsg = await translate('guest.gallery.whatsappPhotoShared', guestLanguage);
        return messageTwiML(photoSharedMsg);
      }
    }

    if (!body) {
      return emptyTwiML();
    }

    // --- Look up family by phone number -----------------------------------
    // We search both whatsapp_number and phone fields.
    // Scoped to ACTIVE weddings to prevent cross-tenant leakage in multi-tenant
    // deployments where the same phone number may appear across weddings.
    const family = await prisma.family.findFirst({
      where: {
        OR: [
          { whatsapp_number: fromPhone },
          { phone: fromPhone },
        ],
        wedding: { status: 'ACTIVE' },
      },
      include: {
        wedding: {
          include: {
            main_event_location: {
              select: { address: true, url: true, google_maps_url: true, notes: true },
            },
          },
        },
        members: {
          select: {
            id: true,
            name: true,
            attending: true,
            guest_yn_question_1_answer: true,
            guest_yn_question_2_answer: true,
            guest_yn_question_3_answer: true,
            guest_dropdown_question_1_answer: true,
            guest_dropdown_question_2_answer: true,
            guest_dropdown_question_3_answer: true,
            guest_text_question_1_answer: true,
            guest_text_question_2_answer: true,
            guest_text_question_3_answer: true,
          },
        },
      },
    });

    // --- Track the incoming message ---------------------------------------
    // We await creation so we can later update this event with the AI reply.
    let messageReceivedEventId: string | null = null;
    if (family) {
      try {
        const messageEvent = await prisma.trackingEvent.create({
          data: {
            family_id: family.id,
            wedding_id: family.wedding_id,
            event_type: 'MESSAGE_RECEIVED',
            channel: 'WHATSAPP',
            metadata: {
              message_sid: messageSid,
              from: fromPhone,
              body: body.substring(0, 1000),
            },
            admin_triggered: false,
          },
        });
        messageReceivedEventId = messageEvent.id;
      } catch (err) {
        console.error('[TWILIO_INBOUND] Failed to track MESSAGE_RECEIVED:', errorClass(err));
      }
    } else {
      console.warn('[TWILIO_INBOUND] No family found for sender', { messageSid });
    }

    // --- Check AI provider availability ----------------------------------
    const hasOpenAI = !!process.env.OPENAI_API_KEY;
    const hasGemini = !!process.env.GEMINI_API_KEY;

    if (!hasOpenAI && !hasGemini) {
      console.warn('[TWILIO_INBOUND] No AI provider configured – skipping auto-reply');
      return emptyTwiML();
    }

    // --- Generate AI reply -----------------------------------------------
    if (!family) {
      // Cannot build a contextual reply without wedding info
      return emptyTwiML();
    }

    const language = String(family.preferred_language ?? family.wedding.default_language ?? 'EN');

    // --- Song suggestion handling (add a song via WhatsApp) ---------------
    // Runs ahead of the general FAQ assistant: if this message (or a reply
    // continuing a song conversation from a prior turn) is about suggesting
    // a song, it's handled entirely here and the FAQ assistant is skipped
    // for this turn.
    let songReply: string | null = null;
    try {
      const songResult = await handleSongRequest({
        wedding: family.wedding,
        familyId: family.id,
        message: body,
        language,
      });
      songReply = songResult?.replyText ?? null;
    } catch (err) {
      console.error('[TWILIO_INBOUND] Song assistant failed, falling back to FAQ assistant:', errorClass(err));
    }

    let aiReply: string | null = songReply;

    // The song assistant already produced a reply for this turn — skip the
    // FAQ assistant (and the context fetches it needs) entirely.
    if (!aiReply) {
      // Generate short URL for RSVP link in AI response
      const appUrl = process.env.APP_URL || 'http://localhost:3000';
      let shortRsvpUrl: string | null = null;
      try {
        const shortPath = await getShortUrlPath(family.id);
        shortRsvpUrl = `${appUrl}${shortPath}`;
      } catch (err) {
        console.warn('[TWILIO_INBOUND] Failed to generate short URL, will use long URL:', errorClass(err));
      }

      // --- Fetch the active invitation template ----------------------------
      // Use the wedding-day template override on the day of the wedding,
      // otherwise use the standard invitation template.
      let invitationTemplate: InvitationTemplateContext | null = null;
      const activeTemplateId =
        isWeddingDay(family.wedding.wedding_date) && family.wedding.wedding_day_invitation_template_id
          ? family.wedding.wedding_day_invitation_template_id
          : family.wedding.invitation_template_id;

      if (activeTemplateId) {
        try {
          const template = await prisma.invitationTemplate.findUnique({
            where: { id: activeTemplateId },
            select: { design: true },
          });
          if (template) {
            invitationTemplate = { design: template.design as unknown as TemplateDesign };
          }
        } catch (err) {
          console.warn('[TWILIO_INBOUND] Failed to fetch invitation template, proceeding without it:', errorClass(err));
        }
      }

      // --- Fetch selected wedding menu dishes ------------------------------
      let menuContext: MenuContext | null = null;
      try {
        const tastingMenus = await prisma.tastingMenu.findMany({
          where: { wedding_id: family.wedding_id },
          select: {
            sections: {
              orderBy: { order: 'asc' },
              select: {
                name: true,
                dishes: {
                  where: { is_selected: true },
                  orderBy: { order: 'asc' },
                  select: { name: true, description: true },
                },
              },
            },
          },
        });
        if (tastingMenus.length > 0) {
          // Consolidate selected dishes across all rounds
          const sectionMap = new Map<string, { name: string; dishes: typeof tastingMenus[0]['sections'][0]['dishes'] }>();
          const sectionOrder: string[] = [];
          for (const menu of tastingMenus) {
            for (const section of menu.sections) {
              const key = section.name.trim().toLowerCase();
              if (!sectionMap.has(key)) {
                sectionMap.set(key, { name: section.name.trim(), dishes: [] });
                sectionOrder.push(key);
              }
              sectionMap.get(key)!.dishes.push(...section.dishes);
            }
          }
          menuContext = {
            sections: sectionOrder.map(k => sectionMap.get(k)!),
          };
        }
      } catch (err) {
        console.warn('[TWILIO_INBOUND] Failed to fetch tasting menu, proceeding without it:', errorClass(err));
      }

      // --- Fetch wedding itinerary -----------------------------------------
      let itineraryContext: ItineraryItemContext[] | null = null;
      try {
        const items = await prisma.itineraryItem.findMany({
          where: { wedding_id: family.wedding_id },
          orderBy: { order: 'asc' },
          include: {
            location: {
              select: { name: true, address: true, google_maps_url: true },
            },
          },
        });
        if (items.length > 0) {
          itineraryContext = items.map(item => ({
            item_type: item.item_type,
            date_time: item.date_time,
            location_name: item.location.name,
            location_address: item.location.address,
            location_google_maps_url: item.location.google_maps_url,
            notes: item.notes,
          }));
        }
      } catch (err) {
        console.warn('[TWILIO_INBOUND] Failed to fetch itinerary, proceeding without it:', errorClass(err));
      }

      aiReply = await generateWeddingReply(
        body,
        family.wedding,
        {
          name: family.name,
          magic_token: family.magic_token,
          preferred_language: family.preferred_language,
          extra_question_1_answer: family.extra_question_1_answer,
          extra_question_2_answer: family.extra_question_2_answer,
          extra_question_3_answer: family.extra_question_3_answer,
          extra_info_1_value: family.extra_info_1_value,
          extra_info_2_value: family.extra_info_2_value,
          extra_info_3_value: family.extra_info_3_value,
          family_dropdown_question_1_answer: family.family_dropdown_question_1_answer,
          members: family.members,
        },
        language,
        shortRsvpUrl,
        invitationTemplate,
        family.wedding.main_event_location as LocationContext | null,
        menuContext,
        itineraryContext
      );
    }

    if (!aiReply) {
      console.warn('[TWILIO_INBOUND] AI returned no reply for family', family.id);
      return emptyTwiML();
    }

    // --- Update MESSAGE_RECEIVED event with the AI reply -----------------
    // This lets admins see the full conversation (message + reply) in one place.
    if (messageReceivedEventId) {
      try {
        await retryDbOperation(() =>
          prisma.trackingEvent.update({
            where: { id: messageReceivedEventId },
            data: {
              metadata: {
                message_sid: messageSid,
                from: fromPhone,
                body: body.substring(0, 1000),
                ai_reply: aiReply,
                // Lets the song assistant's cheap pre-filter recognize the
                // next message as continuing a clarification it just asked,
                // without needing another AI call to detect that.
                assistant_source: songReply ? 'song' : 'faq',
              },
            },
          })
        );
      } catch (err) {
        console.error('[TWILIO_INBOUND] Failed to update MESSAGE_RECEIVED with AI reply after retries:', errorClass(err));
      }
    }

    // --- Track the AI reply as its own event (for engagement analytics) --
    try {
      await retryDbOperation(() =>
        prisma.trackingEvent.create({
          data: {
            family_id: family.id,
            wedding_id: family.wedding_id,
            event_type: 'AI_REPLY_SENT',
            channel: 'WHATSAPP',
            metadata: {
              message_sid: messageSid,
              reply_preview: aiReply.substring(0, 300),
            },
            admin_triggered: false,
          },
        })
      );
    } catch (err) {
      console.error('[TWILIO_INBOUND] Failed to track AI_REPLY_SENT after retries:', errorClass(err));
    }

    // --- Return TwiML reply ----------------------------------------------
    return messageTwiML(aiReply);
  } catch (error) {
    console.error('[TWILIO_INBOUND] Unhandled error:', errorClass(error));
    // Always return 200 + empty TwiML so Twilio does not retry
    return emptyTwiML();
  }
}

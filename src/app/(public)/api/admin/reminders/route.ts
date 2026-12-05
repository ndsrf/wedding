/**
 * Wedding Admin - Send Reminders API Route
 *
 * POST /api/admin/reminders - Send manual reminders to families without RSVP
 *
 * Features:
 * - Identifies families with no RSVP response (all members have attending=null)
 * - Prepares personalized messages with magic links in family's preferred language
 * - Creates TrackingEvents with event_type='REMINDER_SENT' and admin_triggered=true
 * - Validates channel selection (WHATSAPP, EMAIL, SMS)
 * - Respects RSVP cutoff date
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/db/prisma';
import { requireRole } from '@/lib/auth/middleware';
import { sendRSVPReminder, sendDynamicEmail } from '@/lib/email/resend';
import { sendDynamicMessage, MessageType } from '@/lib/sms/twilio';
import {
  renderTemplate,
  buildQuestionVariables,
  WEDDING_QUESTION_CONFIG_SELECT,
  MEMBER_QUESTION_ANSWERS_SELECT,
} from '@/lib/templates';
import { getTemplateForSending } from '@/lib/templates/crud';
import { getWeddingDisplayLocation } from '@/lib/wedding-utils';
import { sendInvitation } from '@/lib/notifications/invitation';
import { invalidateStatsForWedding } from '@/lib/guests/api-handlers';
import type { Language as I18nLanguage } from '@/lib/i18n/config';
import type { APIResponse, SendRemindersResponse } from '@/types/api';
import { API_ERROR_CODES } from '@/types/api';
import type { Channel } from '@prisma/client';
import { formatDateByLanguage } from '@/lib/date-formatter';
import { buildWhatsAppLink } from '@/lib/notifications/whatsapp-links';
import { getShortUrlPath } from '@/lib/short-url';
import { toAbsoluteUrl } from '@/lib/images/url-utils';

// Validation schema for send reminders request
const sendRemindersSchema = z.object({
  channel: z.enum(['WHATSAPP', 'EMAIL', 'SMS', 'PREFERRED']),
  message_template: z.string().optional(),
  family_ids: z.array(z.string()).optional(),
});

// Personalized reminder messages in all supported languages
const REMINDER_MESSAGES: Record<I18nLanguage, {
  subject: string;
  greeting: (familyName: string) => string;
  body: (coupleNames: string, weddingDate: string, cutoffDate: string) => string;
  cta: string;
}> = {
  es: {
    subject: 'Recordatorio: Confirma tu asistencia',
    greeting: (familyName) => `Hola, Familia ${familyName}!`,
    body: (coupleNames, weddingDate, cutoffDate) =>
      `Te recordamos que aún no hemos recibido tu confirmación de asistencia para la boda de ${coupleNames} el ${weddingDate}. Por favor, confirma antes del ${cutoffDate}.`,
    cta: 'Confirmar asistencia',
  },
  en: {
    subject: 'Reminder: Please confirm your attendance',
    greeting: (familyName) => `Hello, ${familyName} Family!`,
    body: (coupleNames, weddingDate, cutoffDate) =>
      `This is a friendly reminder that we haven't received your RSVP for ${coupleNames}'s wedding on ${weddingDate}. Please confirm by ${cutoffDate}.`,
    cta: 'Confirm attendance',
  },
  fr: {
    subject: 'Rappel: Confirmez votre présence',
    greeting: (familyName) => `Bonjour, Famille ${familyName}!`,
    body: (coupleNames, weddingDate, cutoffDate) =>
      `Nous vous rappelons que nous n'avons pas encore reçu votre confirmation de présence pour le mariage de ${coupleNames} le ${weddingDate}. Merci de confirmer avant le ${cutoffDate}.`,
    cta: 'Confirmer la présence',
  },
  it: {
    subject: 'Promemoria: Conferma la tua partecipazione',
    greeting: (familyName) => `Ciao, Famiglia ${familyName}!`,
    body: (coupleNames, weddingDate, cutoffDate) =>
      `Ti ricordiamo che non abbiamo ancora ricevuto la tua conferma di partecipazione al matrimonio di ${coupleNames} il ${weddingDate}. Per favore, conferma entro il ${cutoffDate}.`,
    cta: 'Conferma partecipazione',
  },
  de: {
    subject: 'Erinnerung: Bitte bestätigen Sie Ihre Teilnahme',
    greeting: (familyName) => `Hallo, Familie ${familyName}!`,
    body: (coupleNames, weddingDate, cutoffDate) =>
      `Wir möchten Sie daran erinnern, dass wir noch keine Rückmeldung zu Ihrer Teilnahme an der Hochzeit von ${coupleNames} am ${weddingDate} erhalten haben. Bitte bestätigen Sie bis zum ${cutoffDate}.`,
    cta: 'Teilnahme bestätigen',
  },
};

/**
 * POST /api/admin/reminders
 * Send manual reminders to families without RSVP response
 */
export async function POST(request: NextRequest) {
  try {
    // Check authentication and require wedding_admin role
    const user = await requireRole('wedding_admin');

    if (!user.wedding_id) {
      const response: APIResponse = {
        success: false,
        error: {
          code: API_ERROR_CODES.FORBIDDEN,
          message: 'Wedding ID not found in session',
        },
      };
      return NextResponse.json(response, { status: 403 });
    }

    // Parse and validate request body
    const body = await request.json();
    const { channel, message_template, family_ids } = sendRemindersSchema.parse(body);

    // Get wedding details for magic link generation and message content
    const wedding = await prisma.wedding.findUnique({
      where: { id: user.wedding_id },
      select: {
        id: true,
        planner_id: true,
        couple_names: true,
        wedding_date: true,
        wedding_time: true,
        location: true,
        rsvp_cutoff_date: true,
        default_language: true,
        whatsapp_mode: true,
        main_event_location: { select: { name: true } },
        ...WEDDING_QUESTION_CONFIG_SELECT,
      },
    });

    if (!wedding) {
      const response: APIResponse = {
        success: false,
        error: {
          code: API_ERROR_CODES.NOT_FOUND,
          message: 'Wedding not found',
        },
      };
      return NextResponse.json(response, { status: 404 });
    }

    // Find families - filter by family_ids if provided, otherwise get all without RSVP response
    const familiesWithoutRsvp = await prisma.family.findMany({
      where: {
        wedding_id: user.wedding_id,
        ...(family_ids && family_ids.length > 0 ? { id: { in: family_ids } } : {}),
      },
      include: {
        members: {
          select: MEMBER_QUESTION_ANSWERS_SELECT,
          orderBy: { created_at: 'asc' },
        },
      },
    });

    // Filter families where no member has responded (skip this check if specific family_ids are provided)
    const eligibleFamilies = family_ids && family_ids.length > 0
      ? familiesWithoutRsvp // When specific families are requested, send to them regardless
      : familiesWithoutRsvp.filter(
          (family) => family.members.every((member) => member.attending === null)
        );

    if (eligibleFamilies.length === 0) {
      const response: SendRemindersResponse = {
        success: true,
        data: {
          sent_count: 0,
          failed_count: 0,
          recipient_families: [],
        },
      };
      return NextResponse.json(response, { status: 200 });
    }

    // Prepare personalized messages for each family in their preferred language
    const baseUrl = process.env.APP_URL || 'http://localhost:3000';

    // Send reminders
    let sentCount = 0;
    let failedCount = 0;
    const waLinks: { family_name: string; wa_link: string }[] = [];

    // Helper function to send email reminder to a family
    const sendEmailReminder = async (family: typeof eligibleFamilies[0]): Promise<boolean> => {
      // Only send if family has an email
      if (!family.email) {
        console.log('[REMINDER DEBUG] Family', family.name, 'has no email, skipping');
        return false;
      }

      console.log('[REMINDER DEBUG] Processing family', family.name);

      try {
        // Check if INVITATION_SENT event exists for this family
        const invitationSent = await prisma.trackingEvent.findFirst({
          where: {
            family_id: family.id,
            event_type: 'INVITATION_SENT',
          },
        });

        let result;
        let isInvitation = false;

        // Families who already replied get a reminder even without a recorded invitation
        const hasReplied = family.members.some((member) => member.attending !== null);

        if (!invitationSent && !hasReplied) {
          // No invitation sent yet, send invitation email
          console.log('[REMINDER DEBUG] No invitation sent yet for', family.name, ', sending invitation');
          isInvitation = true;
          result = await sendInvitation({
            family_id: family.id,
            wedding_id: user.wedding_id!,
            admin_id: user.id,
          });
        } else {
          // Invitation already sent, send reminder email
          console.log('[REMINDER DEBUG] Invitation already sent for', family.name, ', sending reminder');

          const familyLanguage = family.preferred_language || wedding.default_language;
          const language = (familyLanguage).toLowerCase() as I18nLanguage;
          const weddingDate = formatDateByLanguage(wedding.wedding_date, language);
          const cutoffDate = formatDateByLanguage(wedding.rsvp_cutoff_date, language);
          const shortPath = await getShortUrlPath(family.id);
          const magicLink = `${baseUrl}${shortPath}`;

          // Try to fetch template from database
          const template = await getTemplateForSending(
            user.wedding_id!,
            'REMINDER',
            familyLanguage,
            'EMAIL'
          );

          if (template) {
            // Use database template
            console.log('[REMINDER DEBUG] Using database template for', familyLanguage);
            console.log('[REMINDER DEBUG] Template image_url:', template.image_url);

            const variables = {
              familyName: family.name,
              coupleNames: wedding.couple_names,
              weddingDate,
              weddingTime: wedding.wedding_time || '',
              location: getWeddingDisplayLocation(wedding) ?? '',
              magicLink,
              rsvpCutoffDate: cutoffDate,
              referenceCode: family.reference_code ?? '',
              ...buildQuestionVariables(wedding, family, language),
            };

            const renderedSubject = renderTemplate(template.subject, variables);
            const renderedBody = renderTemplate(template.body, variables);

            // Convert relative image URL to absolute URL for email clients
            const absoluteImageUrl = toAbsoluteUrl(template.image_url, baseUrl) ?? null;
            console.log('[REMINDER DEBUG] Absolute image URL:', absoluteImageUrl);

            result = await sendDynamicEmail(
              family.email,
              renderedSubject,
              renderedBody,
              language,
              wedding.couple_names,
              absoluteImageUrl,
              wedding.planner_id,
              wedding.id,
              'wedding_admin'
            );
          } else {
            // Fallback to hardcoded template
            console.log('[REMINDER DEBUG] Using hardcoded template for', familyLanguage);
            result = await sendRSVPReminder(
              family.email,
              language,
              family.name,
              wedding.couple_names,
              weddingDate,
              magicLink,
              wedding.wedding_time || undefined,
              getWeddingDisplayLocation(wedding) || undefined,
              wedding.planner_id,
              wedding.id
            );
          }
        }

        if (result.success) {
          console.log('[REMINDER DEBUG] Email sent successfully to', family.email);

          // Only create REMINDER_SENT event if we sent a reminder, not an invitation
          // (invitation service already creates INVITATION_SENT event)
          if (!isInvitation) {
            // Create tracking event with message_sid if available
            const rawLanguage = family.preferred_language || wedding.default_language;
            const language = rawLanguage.toLowerCase() as I18nLanguage;
            const messages = REMINDER_MESSAGES[language];
            const weddingDate = formatDateByLanguage(wedding.wedding_date, language);
            const cutoffDate = formatDateByLanguage(wedding.rsvp_cutoff_date, language);
            const trackShortPath = await getShortUrlPath(family.id);
            const trackMagicLink = `${baseUrl}${trackShortPath}?channel=email`;

            const personalizedMessage = {
              language,
              subject: messages.subject,
              greeting: messages.greeting(family.name),
              body: message_template || messages.body(wedding.couple_names, weddingDate, cutoffDate),
              cta: messages.cta,
              magic_link: trackMagicLink,
            };

            await prisma.trackingEvent.create({
              data: {
                family_id: family.id,
                wedding_id: user.wedding_id!,
                event_type: 'REMINDER_SENT',
                channel: 'EMAIL' as Channel,
                metadata: {
                  admin_id: user.id,
                  admin_triggered: true,
                  reminder_type: 'manual',
                  personalized_message: personalizedMessage,
                  family_language: language,
                  channel_used: 'EMAIL',
                  ...(result.messageId && { message_sid: result.messageId }),
                },
                admin_triggered: true,
              },
            });
          }

          return true;
        } else {
          console.error('[REMINDER DEBUG] Failed to send email to', family.email, ':', result.error);
          return false;
        }
      } catch (error) {
        console.error('[REMINDER DEBUG] Error sending email to', family.email, ':', error);
        return false;
      }
    };

    // Helper function to send SMS/WhatsApp reminder to a family
    const sendSmsOrWhatsappReminder = async (family: typeof eligibleFamilies[0], targetChannel: Channel): Promise<boolean> => {
      // Validate family has required contact info
      const contactInfo = targetChannel === 'SMS' ? family.phone : family.whatsapp_number;

      if (!contactInfo) {
        console.log('[REMINDER DEBUG] Family', family.name, 'has no', targetChannel, 'contact, skipping');
        return false;
      }

      console.log('[REMINDER DEBUG] Processing family', family.name);

      try {
        // Check if INVITATION_SENT event exists for this family
        const invitationSent = await prisma.trackingEvent.findFirst({
          where: {
            family_id: family.id,
            event_type: 'INVITATION_SENT',
          },
        });

        let result;
        let isInvitation = false;

        // Families who already replied get a reminder even without a recorded invitation
        const hasReplied = family.members.some((member) => member.attending !== null);

        if (!invitationSent && !hasReplied) {
          // No invitation sent yet, send invitation
          console.log('[REMINDER DEBUG] No invitation sent yet for', family.name, ', sending invitation');
          isInvitation = true;
          result = await sendInvitation({
            family_id: family.id,
            wedding_id: user.wedding_id!,
            admin_id: user.id,
          });
          // Collect waLink from invitation result (LINKS mode)
          if (result.waLink) {
            waLinks.push({ family_name: family.name, wa_link: result.waLink });
          }
        } else {
          // Invitation already sent, send reminder
          console.log('[REMINDER DEBUG] Invitation already sent for', family.name, ', sending reminder');

          const familyLanguage = family.preferred_language || wedding.default_language;
          const language = familyLanguage.toLowerCase() as I18nLanguage;
          const weddingDate = formatDateByLanguage(wedding.wedding_date, language);
          const cutoffDate = formatDateByLanguage(wedding.rsvp_cutoff_date, language);
          const smsShortPath = await getShortUrlPath(family.id);
          const magicLink = `${baseUrl}${smsShortPath}`;

          // Fetch template from database
          const template = await getTemplateForSending(
            user.wedding_id!,
            'REMINDER',
            familyLanguage,
            targetChannel
          );

          let renderedBody: string;

          if (template) {
            console.log('[REMINDER DEBUG] Using database template for', familyLanguage, targetChannel);
            const variables = {
              familyName: family.name,
              coupleNames: wedding.couple_names,
              weddingDate,
              weddingTime: wedding.wedding_time || '',
              location: getWeddingDisplayLocation(wedding) ?? '',
              magicLink,
              rsvpCutoffDate: cutoffDate,
              referenceCode: family.reference_code ?? '',
              ...buildQuestionVariables(wedding, family, language),
            };
            renderedBody = renderTemplate(template.body, variables);
          } else {
            console.log('[REMINDER DEBUG] No template found, using fallback message');
            const messages = REMINDER_MESSAGES[language];
            renderedBody = `${messages.greeting(family.name)}\n\n${messages.body(wedding.couple_names, weddingDate, cutoffDate)}\n\n${messages.cta}: ${magicLink}`;
          }

          // LINKS mode: generate wa.me link instead of sending via Twilio
          if (targetChannel === 'WHATSAPP' && wedding.whatsapp_mode === 'LINKS') {
            const waLink = buildWhatsAppLink(family.whatsapp_number!, renderedBody);
            waLinks.push({ family_name: family.name, wa_link: waLink });
            console.log('[REMINDER DEBUG] LINKS mode – wa.me link generated for', family.name);
            result = { success: true };
          } else if (template) {
            const absoluteImageUrl = targetChannel === 'WHATSAPP'
              ? toAbsoluteUrl(template.image_url, baseUrl)
              : undefined;
            result = await sendDynamicMessage(
              contactInfo,
              renderedBody,
              targetChannel === 'SMS' ? MessageType.SMS : MessageType.WHATSAPP,
              absoluteImageUrl
            );
          } else {
            result = await sendDynamicMessage(
              contactInfo,
              renderedBody,
              targetChannel === 'SMS' ? MessageType.SMS : MessageType.WHATSAPP
            );
          }
        }

        if (result.success) {
          console.log('[REMINDER DEBUG] Message sent successfully to', contactInfo);

          // Only create REMINDER_SENT event if we sent a reminder, not an invitation
          // (invitation service already creates INVITATION_SENT event)
          if (!isInvitation) {
            // ... (keep tracking logic)
            const rawLanguage = family.preferred_language || wedding.default_language;
            const language = rawLanguage.toLowerCase() as I18nLanguage;
            const messages = REMINDER_MESSAGES[language];
            const weddingDate = formatDateByLanguage(wedding.wedding_date, language);
            const cutoffDate = formatDateByLanguage(wedding.rsvp_cutoff_date, language);
            const smsTrackShortPath = await getShortUrlPath(family.id);
            const smsTrackMagicLink = `${baseUrl}${smsTrackShortPath}?channel=${targetChannel.toLowerCase()}`;

            const personalizedMessage = {
              language,
              subject: messages.subject,
              greeting: messages.greeting(family.name),
              body: message_template || messages.body(wedding.couple_names, weddingDate, cutoffDate),
              cta: messages.cta,
              magic_link: smsTrackMagicLink,
            };

            await prisma.trackingEvent.create({
              data: {
                family_id: family.id,
                wedding_id: user.wedding_id!,
                event_type: 'REMINDER_SENT',
                channel: targetChannel,
                metadata: {
                  admin_id: user.id,
                  admin_triggered: true,
                  reminder_type: 'manual',
                  personalized_message: personalizedMessage,
                  family_language: language,
                  channel_used: targetChannel,
                  ...(result.messageId && { message_sid: result.messageId }),
                },
                admin_triggered: true,
              },
            });
          }

          return true;
        } else {
          console.error('[REMINDER DEBUG] Failed to send message to', contactInfo, ':', result.error);
          // If error is a license limit error, stop the process and throw
          const isLimitError = 
            result.error?.includes('cupo') || 
            result.error?.includes('quota') || 
            result.error?.includes('limit') || 
            result.error?.includes('plan') || 
            result.error?.includes('licencia') ||
            result.error?.includes('license');

          if (isLimitError) {
            throw new Error(result.error);
          }
          return false;
        }
      } catch (error) {
        console.error('[REMINDER DEBUG] Error sending message to', contactInfo, ':', error);
        return false;
      }
    };

    // Handle PREFERRED mode: send via each family's preferred channel
    if (channel === 'PREFERRED') {
      console.log('[REMINDER DEBUG] Sending via PREFERRED channel to', eligibleFamilies.length, 'families');

      for (const family of eligibleFamilies) {
        const familyChannel = (family.channel_preference || 'EMAIL') as Channel;

        let success = false;
        if (familyChannel === 'EMAIL') {
          success = await sendEmailReminder(family);
        } else {
          success = await sendSmsOrWhatsappReminder(family, familyChannel);
        }

        if (success) {
          sentCount++;
        } else {
          failedCount++;
        }
      }
    } else if (channel === 'EMAIL') {
      console.log('[REMINDER DEBUG] Sending emails to', eligibleFamilies.length, 'families');

      for (const family of eligibleFamilies) {
        const success = await sendEmailReminder(family);
        if (success) {
          sentCount++;
        } else {
          failedCount++;
        }
      }
    } else {
      // For WhatsApp and SMS, send via Twilio
      console.log('[REMINDER DEBUG] Sending', channel, 'messages to', eligibleFamilies.length, 'families');

      for (const family of eligibleFamilies) {
        const success = await sendSmsOrWhatsappReminder(family, channel as Channel);
        if (success) {
          sentCount++;
        } else {
          failedCount++;
        }
      }
    }

    if (sentCount > 0) {
      await invalidateStatsForWedding(user.wedding_id!);
    }

    const response = {
      success: true,
      data: {
        sent_count: sentCount,
        failed_count: failedCount,
        recipient_families: eligibleFamilies.map((f) => f.id),
        ...(waLinks.length > 0 && { wa_links: waLinks }),
      },
    };

    return NextResponse.json(response, { status: 200 });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : '';

    // Check if it's a license limit error
    if (errorMessage.includes('cupo') || errorMessage.includes('quota') || errorMessage.includes('limit')) {
      const response: APIResponse = {
        success: false,
        error: {
          code: 'LIMIT_REACHED',
          message: errorMessage,
        },
      };
      return NextResponse.json(response, { status: 403 });
    }

    // Handle authentication errors
    if (errorMessage.includes('UNAUTHORIZED')) {
      const response: APIResponse = {
        success: false,
        error: {
          code: API_ERROR_CODES.UNAUTHORIZED,
          message: 'Authentication required',
        },
      };
      return NextResponse.json(response, { status: 401 });
    }

    if (errorMessage.includes('FORBIDDEN')) {
      const response: APIResponse = {
        success: false,
        error: {
          code: API_ERROR_CODES.FORBIDDEN,
          message: 'Wedding admin role required',
        },
      };
      return NextResponse.json(response, { status: 403 });
    }

    // Handle validation errors
    if (error instanceof z.ZodError) {
      const response: APIResponse = {
        success: false,
        error: {
          code: API_ERROR_CODES.VALIDATION_ERROR,
          message: 'Invalid request data',
          details: error.issues,
        },
      };
      return NextResponse.json(response, { status: 400 });
    }

    // Handle unexpected errors
    console.error('Error sending reminders:', error);
    const response: APIResponse = {
      success: false,
      error: {
        code: API_ERROR_CODES.INTERNAL_ERROR,
        message: 'Failed to send reminders',
      },
    };
    return NextResponse.json(response, { status: 500 });
  }
}

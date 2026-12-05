/**
 * RSVP question template variables
 *
 * Exposes the answers to a wedding's configurable RSVP questions as template
 * placeholders (e.g. {{rsvpQuestion1}}). Only questions enabled for the wedding
 * are offered in the admin UI; values are rendered in the family's language.
 *
 * These variables are only rendered for CONFIRMATION and REMINDER templates,
 * and never for WhatsApp Business content templates (fixed positional mapping).
 */

import type { TemplateType } from "@prisma/client";
import type { TemplateVariables } from "./renderer";
import { resolveLabel, resolveOptions, optionLabel, parseOption } from "@/lib/rsvp-questions/localized";

/** Template types that support RSVP answer variables */
export const QUESTION_VARIABLE_TEMPLATE_TYPES: readonly TemplateType[] = ["CONFIRMATION", "REMINDER"];

export function supportsQuestionVariables(type: TemplateType | string): boolean {
  return (QUESTION_VARIABLE_TEMPLATE_TYPES as readonly string[]).includes(type);
}

/** Wedding question configuration needed to build placeholders/values */
export interface WeddingQuestionConfig {
  dietary_restrictions_enabled: boolean;
  accessibility_needs_enabled: boolean;
  transportation_question_enabled: boolean;
  transportation_question_text: unknown;
  extra_question_1_enabled: boolean;
  extra_question_1_text: unknown;
  extra_question_2_enabled: boolean;
  extra_question_2_text: unknown;
  extra_question_3_enabled: boolean;
  extra_question_3_text: unknown;
  extra_info_1_enabled: boolean;
  extra_info_1_label: unknown;
  extra_info_2_enabled: boolean;
  extra_info_2_label: unknown;
  extra_info_3_enabled: boolean;
  extra_info_3_label: unknown;
  family_dropdown_question_1_enabled: boolean;
  family_dropdown_question_1_label: unknown;
  family_dropdown_question_1_options: unknown;
  guest_yn_question_1_enabled: boolean;
  guest_yn_question_1_text: unknown;
  guest_yn_question_2_enabled: boolean;
  guest_yn_question_2_text: unknown;
  guest_yn_question_3_enabled: boolean;
  guest_yn_question_3_text: unknown;
  guest_dropdown_question_1_enabled: boolean;
  guest_dropdown_question_1_label: unknown;
  guest_dropdown_question_1_options: unknown;
  guest_dropdown_question_2_enabled: boolean;
  guest_dropdown_question_2_label: unknown;
  guest_dropdown_question_2_options: unknown;
  guest_dropdown_question_3_enabled: boolean;
  guest_dropdown_question_3_label: unknown;
  guest_dropdown_question_3_options: unknown;
  guest_text_question_1_enabled: boolean;
  guest_text_question_1_label: unknown;
  guest_text_question_2_enabled: boolean;
  guest_text_question_2_label: unknown;
  guest_text_question_3_enabled: boolean;
  guest_text_question_3_label: unknown;
}

export interface MemberQuestionAnswers {
  name: string;
  attending: boolean | null;
  dietary_restrictions: string | null;
  accessibility_needs: string | null;
  guest_yn_question_1_answer: boolean | null;
  guest_yn_question_2_answer: boolean | null;
  guest_yn_question_3_answer: boolean | null;
  guest_dropdown_question_1_answer: string | null;
  guest_dropdown_question_2_answer: string | null;
  guest_dropdown_question_3_answer: string | null;
  guest_text_question_1_answer: string | null;
  guest_text_question_2_answer: string | null;
  guest_text_question_3_answer: string | null;
}

export interface FamilyQuestionAnswers {
  transportation_answer: boolean | null;
  extra_question_1_answer: boolean | null;
  extra_question_2_answer: boolean | null;
  extra_question_3_answer: boolean | null;
  extra_info_1_value: string | null;
  extra_info_2_value: string | null;
  extra_info_3_value: string | null;
  family_dropdown_question_1_answer: string | null;
  members: MemberQuestionAnswers[];
}

/** Prisma `select` for the wedding question configuration */
export const WEDDING_QUESTION_CONFIG_SELECT = {
  dietary_restrictions_enabled: true,
  accessibility_needs_enabled: true,
  transportation_question_enabled: true,
  transportation_question_text: true,
  extra_question_1_enabled: true,
  extra_question_1_text: true,
  extra_question_2_enabled: true,
  extra_question_2_text: true,
  extra_question_3_enabled: true,
  extra_question_3_text: true,
  extra_info_1_enabled: true,
  extra_info_1_label: true,
  extra_info_2_enabled: true,
  extra_info_2_label: true,
  extra_info_3_enabled: true,
  extra_info_3_label: true,
  family_dropdown_question_1_enabled: true,
  family_dropdown_question_1_label: true,
  family_dropdown_question_1_options: true,
  guest_yn_question_1_enabled: true,
  guest_yn_question_1_text: true,
  guest_yn_question_2_enabled: true,
  guest_yn_question_2_text: true,
  guest_yn_question_3_enabled: true,
  guest_yn_question_3_text: true,
  guest_dropdown_question_1_enabled: true,
  guest_dropdown_question_1_label: true,
  guest_dropdown_question_1_options: true,
  guest_dropdown_question_2_enabled: true,
  guest_dropdown_question_2_label: true,
  guest_dropdown_question_2_options: true,
  guest_dropdown_question_3_enabled: true,
  guest_dropdown_question_3_label: true,
  guest_dropdown_question_3_options: true,
  guest_text_question_1_enabled: true,
  guest_text_question_1_label: true,
  guest_text_question_2_enabled: true,
  guest_text_question_2_label: true,
  guest_text_question_3_enabled: true,
  guest_text_question_3_label: true,
} as const;

/** Prisma `select` for a family member's question answers */
export const MEMBER_QUESTION_ANSWERS_SELECT = {
  name: true,
  attending: true,
  dietary_restrictions: true,
  accessibility_needs: true,
  guest_yn_question_1_answer: true,
  guest_yn_question_2_answer: true,
  guest_yn_question_3_answer: true,
  guest_dropdown_question_1_answer: true,
  guest_dropdown_question_2_answer: true,
  guest_dropdown_question_3_answer: true,
  guest_text_question_1_answer: true,
  guest_text_question_2_answer: true,
  guest_text_question_3_answer: true,
} as const;

/** Prisma `select` for the family's question answers (including members) */
export const FAMILY_QUESTION_ANSWERS_SELECT = {
  transportation_answer: true,
  extra_question_1_answer: true,
  extra_question_2_answer: true,
  extra_question_3_answer: true,
  extra_info_1_value: true,
  extra_info_2_value: true,
  extra_info_3_value: true,
  family_dropdown_question_1_answer: true,
  members: {
    select: MEMBER_QUESTION_ANSWERS_SELECT,
    orderBy: { created_at: "asc" as const },
  },
} as const;

// ============================================================================
// Localized words
// ============================================================================

const WORDS: Record<string, { yes: string; no: string; noAnswer: string; none: string; nobody: string }> = {
  es: { yes: "Sí", no: "No", noAnswer: "Sin respuesta", none: "Ninguna", nobody: "Ninguno" },
  en: { yes: "Yes", no: "No", noAnswer: "No answer", none: "None", nobody: "Nobody" },
  fr: { yes: "Oui", no: "Non", noAnswer: "Pas de réponse", none: "Aucune", nobody: "Aucun" },
  it: { yes: "Sì", no: "No", noAnswer: "Nessuna risposta", none: "Nessuna", nobody: "Nessuno" },
  de: { yes: "Ja", no: "Nein", noAnswer: "Keine Antwort", none: "Keine", nobody: "Niemand" },
};

function words(language: string) {
  return WORDS[language.toLowerCase()] ?? WORDS.es;
}

// ============================================================================
// Question definitions
// ============================================================================

type QuestionKind = "yesno" | "text" | "dropdown";

interface QuestionDef {
  key: string;
  enabled: (w: WeddingQuestionConfig) => boolean;
  label: (w: WeddingQuestionConfig) => unknown;
  options?: (w: WeddingQuestionConfig) => unknown;
  kind: QuestionKind;
  /** Set when the question is usable without a configured label */
  defaultLabel?: QuestionPlaceholder["fallback"];
  /** Word for a blank answer, when it means something other than "No answer" */
  emptyWord?: "none" | "nobody";
  /** Family-level answer getter (mutually exclusive with memberAnswer) */
  familyAnswer?: (f: FamilyQuestionAnswers) => boolean | string | null;
  /** Per-guest answer getter (aggregated across attending members) */
  memberAnswer?: (m: MemberQuestionAnswers) => boolean | string | null;
}

const QUESTIONS: QuestionDef[] = [
  {
    key: "rsvpDietaryRestrictions",
    kind: "text",
    enabled: (w) => w.dietary_restrictions_enabled,
    label: () => null,
    defaultLabel: "dietaryRestrictions",
    emptyWord: "none",
    memberAnswer: (m) => m.dietary_restrictions,
  },
  {
    key: "rsvpAccessibilityNeeds",
    kind: "text",
    enabled: (w) => w.accessibility_needs_enabled,
    label: () => null,
    defaultLabel: "accessibilityNeeds",
    emptyWord: "none",
    memberAnswer: (m) => m.accessibility_needs,
  },
  {
    key: "attendingNames",
    kind: "text",
    enabled: () => true,
    label: () => null,
    defaultLabel: "attendingNames",
    emptyWord: "nobody",
    // "" (→ "Nobody") only once everyone declined; null (→ "No answer") while
    // nobody is attending and someone has yet to reply
    familyAnswer: (f) => {
      const names = f.members.filter((m) => m.attending === true).map((m) => m.name);
      if (names.length > 0) return names.join(", ");
      const awaitingReply = f.members.length === 0 || f.members.some((m) => m.attending === null);
      return awaitingReply ? null : "";
    },
  },
  ...([1, 2, 3] as const).map((n): QuestionDef => ({
    key: `rsvpQuestion${n}`,
    kind: "yesno",
    enabled: (w) => w[`extra_question_${n}_enabled`],
    label: (w) => w[`extra_question_${n}_text`],
    familyAnswer: (f) => f[`extra_question_${n}_answer`],
  })),
  {
    key: "rsvpTransportation",
    kind: "yesno",
    defaultLabel: "transportation",
    enabled: (w) => w.transportation_question_enabled,
    label: (w) => w.transportation_question_text,
    familyAnswer: (f) => f.transportation_answer,
  },
  ...([1, 2, 3] as const).map((n): QuestionDef => ({
    key: `rsvpInfo${n}`,
    kind: "text",
    enabled: (w) => w[`extra_info_${n}_enabled`],
    label: (w) => w[`extra_info_${n}_label`],
    familyAnswer: (f) => f[`extra_info_${n}_value`],
  })),
  {
    key: "rsvpDropdown1",
    kind: "dropdown",
    enabled: (w) => w.family_dropdown_question_1_enabled,
    label: (w) => w.family_dropdown_question_1_label,
    options: (w) => w.family_dropdown_question_1_options,
    familyAnswer: (f) => f.family_dropdown_question_1_answer,
  },
  ...([1, 2, 3] as const).map((n): QuestionDef => ({
    key: `rsvpGuestQuestion${n}`,
    kind: "yesno",
    enabled: (w) => w[`guest_yn_question_${n}_enabled`],
    label: (w) => w[`guest_yn_question_${n}_text`],
    memberAnswer: (m) => m[`guest_yn_question_${n}_answer`],
  })),
  ...([1, 2, 3] as const).map((n): QuestionDef => ({
    key: `rsvpGuestDropdown${n}`,
    kind: "dropdown",
    enabled: (w) => w[`guest_dropdown_question_${n}_enabled`],
    label: (w) => w[`guest_dropdown_question_${n}_label`],
    options: (w) => w[`guest_dropdown_question_${n}_options`],
    memberAnswer: (m) => m[`guest_dropdown_question_${n}_answer`],
  })),
  ...([1, 2, 3] as const).map((n): QuestionDef => ({
    key: `rsvpGuestText${n}`,
    kind: "text",
    enabled: (w) => w[`guest_text_question_${n}_enabled`],
    label: (w) => w[`guest_text_question_${n}_label`],
    memberAnswer: (m) => m[`guest_text_question_${n}_answer`],
  })),
];

/** True when the label JSON has any non-blank text in some language. */
function hasAnyLabel(json: unknown): boolean {
  if (typeof json === "string") return json.trim() !== "";
  if (!json || typeof json !== "object") return false;
  return Object.values(json as Record<string, unknown>).some(
    (v) => typeof v === "string" && v.trim() !== ""
  );
}

/**
 * A question is active when enabled AND it has a label — the RSVP form hides
 * enabled questions without a label, so they can never be answered.
 * Questions with a `defaultLabel` are the exception: the form shows built-in text.
 */
function isActive(q: QuestionDef, wedding: WeddingQuestionConfig): boolean {
  if (!q.enabled(wedding)) return false;
  return !!q.defaultLabel || hasAnyLabel(q.label(wedding));
}

/** All RSVP question variable keys (enabled or not) */
export const QUESTION_VARIABLE_KEYS: readonly string[] = QUESTIONS.map((q) => q.key);

// ============================================================================
// Public API
// ============================================================================

export interface QuestionPlaceholder {
  key: string;
  /** The question text in the requested language (may be empty if not set) */
  description: string;
  /** True when the answer is per guest (rendered as "Name: answer; ...") */
  perGuest: boolean;
  /** Default-question hint for the UI when description is empty */
  fallback?: "transportation" | "dietaryRestrictions" | "accessibilityNeeds" | "attendingNames";
}

/**
 * Placeholders for the questions enabled in this wedding, with the question
 * text in the given language as description.
 */
export function getQuestionPlaceholders(
  wedding: WeddingQuestionConfig,
  language: string
): QuestionPlaceholder[] {
  return QUESTIONS.filter((q) => isActive(q, wedding)).map((q) => ({
    key: q.key,
    description: resolveLabel(q.label(wedding), language),
    perGuest: !!q.memberAnswer,
    ...(q.defaultLabel && { fallback: q.defaultLabel }),
  }));
}

function formatAnswer(
  q: QuestionDef,
  wedding: WeddingQuestionConfig,
  answer: boolean | string | null | undefined,
  language: string
): string {
  const w = words(language);
  const blank = typeof answer === "string" && answer.trim() === "";
  // For per-guest free text, an attending guest who left the field empty has answered
  if (q.emptyWord && (blank || (q.memberAnswer && answer == null))) return w[q.emptyWord];
  if (answer === null || answer === undefined || blank) return w.noAnswer;
  if (q.kind === "yesno") return answer ? w.yes : w.no;
  if (q.kind === "dropdown" && q.options) {
    return optionLabel(String(answer), resolveOptions(q.options(wedding), language));
  }
  return String(answer);
}

/**
 * Build the RSVP answer variables for a family.
 * - Enabled questions render the answer in `language` (or a localized "No answer").
 * - Per-guest questions render "Name: answer; Name: answer" for attending members.
 * - Disabled (or label-less) questions render as an empty string so no raw placeholder leaks.
 */
export function buildQuestionVariables(
  wedding: WeddingQuestionConfig,
  family: FamilyQuestionAnswers,
  language: string
): TemplateVariables {
  const result: TemplateVariables = {};
  const attending = family.members.filter((m) => m.attending === true);

  for (const q of QUESTIONS) {
    if (!isActive(q, wedding)) {
      result[q.key] = "";
      continue;
    }
    if (q.familyAnswer) {
      result[q.key] = formatAnswer(q, wedding, q.familyAnswer(family), language);
    } else if (q.memberAnswer) {
      const getter = q.memberAnswer;
      result[q.key] =
        attending.length === 0
          ? words(language).noAnswer
          : attending
              .map((m) => `${m.name}: ${formatAnswer(q, wedding, getter(m), language)}`)
              .join("; ");
    }
  }

  return result;
}

/**
 * Sample values for template previews (no real family data).
 */
export function buildSampleQuestionVariables(
  wedding: WeddingQuestionConfig,
  language: string
): TemplateVariables {
  const w = words(language);
  const result: TemplateVariables = {};
  for (const q of QUESTIONS) {
    if (!isActive(q, wedding)) {
      result[q.key] = "";
      continue;
    }
    if (q.key === "attendingNames") {
      result[q.key] = "John, Jane";
      continue;
    }
    let sample: string;
    if (q.kind === "yesno") sample = w.yes;
    else if (q.kind === "dropdown") {
      const first = q.options ? resolveOptions(q.options(wedding), language)[0] : undefined;
      sample = first ? parseOption(first).label : "…";
    } else sample = "…";
    result[q.key] = q.memberAnswer ? `John: ${sample}; Jane: ${sample}` : sample;
  }
  return result;
}

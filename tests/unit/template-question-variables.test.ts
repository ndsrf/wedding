/**
 * Tests for RSVP question template variables
 */

import {
  getQuestionPlaceholders,
  buildQuestionVariables,
  buildSampleQuestionVariables,
  supportsQuestionVariables,
  QUESTION_VARIABLE_KEYS,
  type WeddingQuestionConfig,
  type FamilyQuestionAnswers,
} from "@/lib/templates/question-variables";
import { renderTemplate } from "@/lib/templates/renderer";

/** Placeholders without attendingNames, which is offered for every wedding */
const questionsOnly = (w: WeddingQuestionConfig, language: string) =>
  getQuestionPlaceholders(w, language).filter((p) => p.key !== "attendingNames");

function config(overrides: Partial<WeddingQuestionConfig> = {}): WeddingQuestionConfig {
  const base: Record<string, unknown> = {};
  for (const n of [1, 2, 3]) {
    base[`extra_question_${n}_enabled`] = false;
    base[`extra_question_${n}_text`] = null;
    base[`extra_info_${n}_enabled`] = false;
    base[`extra_info_${n}_label`] = null;
    base[`guest_yn_question_${n}_enabled`] = false;
    base[`guest_yn_question_${n}_text`] = null;
    base[`guest_dropdown_question_${n}_enabled`] = false;
    base[`guest_dropdown_question_${n}_label`] = null;
    base[`guest_dropdown_question_${n}_options`] = null;
    base[`guest_text_question_${n}_enabled`] = false;
    base[`guest_text_question_${n}_label`] = null;
  }
  base.transportation_question_enabled = false;
  base.transportation_question_text = null;
  base.family_dropdown_question_1_enabled = false;
  base.family_dropdown_question_1_label = null;
  base.family_dropdown_question_1_options = null;
  // Give every question a label by default (label-less questions are inactive; transportation stays null to test its fallback)
  for (const k of Object.keys(base)) {
    if (/_(text|label)$/.test(k)) base[k] = { es: `ES ${k}`, en: `EN ${k}` };
  }
  base.transportation_question_text = null;
  base.dietary_restrictions_enabled = false;
  base.accessibility_needs_enabled = false;
  return { ...(base as unknown as WeddingQuestionConfig), ...overrides };
}

function member(name: string, attending: boolean | null, overrides: Record<string, unknown> = {}) {
  return {
    name,
    attending,
    dietary_restrictions: null,
    accessibility_needs: null,
    guest_yn_question_1_answer: null,
    guest_yn_question_2_answer: null,
    guest_yn_question_3_answer: null,
    guest_dropdown_question_1_answer: null,
    guest_dropdown_question_2_answer: null,
    guest_dropdown_question_3_answer: null,
    guest_text_question_1_answer: null,
    guest_text_question_2_answer: null,
    guest_text_question_3_answer: null,
    ...overrides,
  };
}

function family(overrides: Partial<FamilyQuestionAnswers> = {}): FamilyQuestionAnswers {
  return {
    transportation_answer: null,
    extra_question_1_answer: null,
    extra_question_2_answer: null,
    extra_question_3_answer: null,
    extra_info_1_value: null,
    extra_info_2_value: null,
    extra_info_3_value: null,
    family_dropdown_question_1_answer: null,
    members: [],
    ...overrides,
  };
}

describe("supportsQuestionVariables", () => {
  it("only supports CONFIRMATION and REMINDER", () => {
    expect(supportsQuestionVariables("CONFIRMATION")).toBe(true);
    expect(supportsQuestionVariables("REMINDER")).toBe(true);
    expect(supportsQuestionVariables("INVITATION")).toBe(false);
    expect(supportsQuestionVariables("SAVE_THE_DATE")).toBe(false);
    expect(supportsQuestionVariables("TASTING_MENU")).toBe(false);
  });
});

describe("getQuestionPlaceholders", () => {
  it("offers only attendingNames when no questions are enabled", () => {
    expect(getQuestionPlaceholders(config(), "ES").map((p) => p.key)).toEqual(["attendingNames"]);
  });

  it("returns only enabled questions with the description in the requested language", () => {
    const w = config({
      extra_question_2_enabled: true,
      extra_question_2_text: { es: "¿Vienes al preboda?", en: "Coming to the pre-wedding?" },
      guest_text_question_1_enabled: true,
      guest_text_question_1_label: { es: "Alergias" },
    });
    expect(questionsOnly(w, "EN")).toEqual([
      { key: "rsvpQuestion2", description: "Coming to the pre-wedding?", perGuest: false },
      // Falls back to es when en is missing
      { key: "rsvpGuestText1", description: "Alergias", perGuest: true },
    ]);
    expect(questionsOnly(w, "ES")[0].description).toBe("¿Vienes al preboda?");
  });

  it("skips enabled questions without a label (the RSVP form hides them)", () => {
    const w = config({
      extra_question_1_enabled: true,
      extra_question_1_text: null,
      guest_text_question_1_enabled: true,
      guest_text_question_1_label: { es: "  ", en: "" },
      extra_info_1_enabled: true,
      extra_info_1_label: { fr: "Adresse" },
    });
    expect(questionsOnly(w, "ES").map((p) => p.key)).toEqual(["rsvpInfo1"]);
    const vars = buildQuestionVariables(w, family({ extra_question_1_answer: true }), "ES");
    expect(vars.rsvpQuestion1).toBe("");
    expect(vars.rsvpGuestText1).toBe("");
  });

  it("marks transportation with a UI fallback", () => {
    const w = config({ transportation_question_enabled: true });
    expect(questionsOnly(w, "ES")).toEqual([
      { key: "rsvpTransportation", description: "", perGuest: false, fallback: "transportation" },
    ]);
  });
});

describe("buildQuestionVariables", () => {
  it("returns every key, empty for disabled questions", () => {
    const vars = buildQuestionVariables(config(), family(), "ES");
    expect(Object.keys(vars).sort()).toEqual([...QUESTION_VARIABLE_KEYS].sort());
    const { attendingNames, ...questions } = vars;
    expect(attendingNames).toBe("Sin respuesta");
    expect(Object.values(questions).every((v) => v === "")).toBe(true);
    // Disabled placeholders don't leak into the message
    expect(renderTemplate("A{{rsvpQuestion1}}B", vars)).toBe("AB");
  });

  it.each([
    ["ES", "Sí", "No", "Sin respuesta"],
    ["EN", "Yes", "No", "No answer"],
    ["FR", "Oui", "Non", "Pas de réponse"],
    ["IT", "Sì", "No", "Nessuna risposta"],
    ["DE", "Ja", "Nein", "Keine Antwort"],
  ])("renders yes/no answers in %s", (lang, yes, no, noAnswer) => {
    const w = config({
      extra_question_1_enabled: true,
      extra_question_2_enabled: true,
      extra_question_3_enabled: true,
      transportation_question_enabled: true,
    });
    const vars = buildQuestionVariables(
      w,
      family({ extra_question_1_answer: true, extra_question_2_answer: false, transportation_answer: true }),
      lang
    );
    expect(vars.rsvpQuestion1).toBe(yes);
    expect(vars.rsvpQuestion2).toBe(no);
    expect(vars.rsvpQuestion3).toBe(noAnswer);
    expect(vars.rsvpTransportation).toBe(yes);
  });

  it("renders family text and dropdown answers", () => {
    const w = config({
      extra_info_1_enabled: true,
      extra_info_2_enabled: true,
      family_dropdown_question_1_enabled: true,
      family_dropdown_question_1_options: { es: ["Hotel A||hotel_a", "Hotel B"] },
    });
    const vars = buildQuestionVariables(
      w,
      family({ extra_info_1_value: "Calle Mayor 1", extra_info_2_value: "   ", family_dropdown_question_1_answer: "hotel_a" }),
      "ES"
    );
    expect(vars.rsvpInfo1).toBe("Calle Mayor 1");
    expect(vars.rsvpInfo2).toBe("Sin respuesta");
    // label||value options render the label
    expect(vars.rsvpDropdown1).toBe("Hotel A");
  });

  it("renders unmatched dropdown answers as stored", () => {
    const w = config({
      family_dropdown_question_1_enabled: true,
      family_dropdown_question_1_options: { es: ["Hotel B"] },
    });
    const vars = buildQuestionVariables(w, family({ family_dropdown_question_1_answer: "Old option" }), "ES");
    expect(vars.rsvpDropdown1).toBe("Old option");
  });

  it("aggregates per-guest answers across attending members only", () => {
    const w = config({
      guest_yn_question_1_enabled: true,
      guest_dropdown_question_1_enabled: true,
      guest_dropdown_question_1_options: { en: ["Meat", "Fish"] },
      guest_text_question_1_enabled: true,
    });
    const vars = buildQuestionVariables(
      w,
      family({
        members: [
          member("Juan", true, { guest_yn_question_1_answer: true, guest_dropdown_question_1_answer: "Fish", guest_text_question_1_answer: "Nuts" }),
          member("Ana", true, { guest_yn_question_1_answer: false }),
          member("Luis", false, { guest_yn_question_1_answer: true }),
          member("Eva", null),
        ],
      }),
      "EN"
    );
    expect(vars.rsvpGuestQuestion1).toBe("Juan: Yes; Ana: No");
    expect(vars.rsvpGuestDropdown1).toBe("Juan: Fish; Ana: No answer");
    expect(vars.rsvpGuestText1).toBe("Juan: Nuts; Ana: No answer");
  });

  it("renders 'No answer' for per-guest questions when nobody attends", () => {
    const w = config({ guest_yn_question_1_enabled: true });
    const vars = buildQuestionVariables(w, family({ members: [member("Juan", false)] }), "ES");
    expect(vars.rsvpGuestQuestion1).toBe("Sin respuesta");
  });
});

describe("buildSampleQuestionVariables", () => {
  it("provides sample values for enabled questions only", () => {
    const w = config({
      extra_question_1_enabled: true,
      family_dropdown_question_1_enabled: true,
      family_dropdown_question_1_options: { fr: ["Hôtel A||a"] },
      guest_yn_question_1_enabled: true,
    });
    const vars = buildSampleQuestionVariables(w, "fr");
    expect(vars.rsvpQuestion1).toBe("Oui");
    expect(vars.rsvpDropdown1).toBe("Hôtel A");
    expect(vars.rsvpGuestQuestion1).toBe("John: Oui; Jane: Oui");
    expect(vars.rsvpQuestion2).toBe("");
  });
});

describe("dietary restrictions", () => {
  const w = config({ dietary_restrictions_enabled: true });

  it("is offered without needing a label", () => {
    expect(questionsOnly(w, "ES")).toEqual([
      { key: "rsvpDietaryRestrictions", description: "", perGuest: true, fallback: "dietaryRestrictions" },
    ]);
  });

  it("lists attending guests only", () => {
    const vars = buildQuestionVariables(
      w,
      family({
        members: [
          member("Juan", true, { dietary_restrictions: "Sin gluten" }),
          member("Ana", true),
          member("Luis", false, { dietary_restrictions: "Vegano" }),
        ],
      }),
      "ES"
    );
    expect(vars.rsvpDietaryRestrictions).toBe("Juan: Sin gluten; Ana: Ninguna");
  });

  it("renders empty when disabled", () => {
    const vars = buildQuestionVariables(config(), family({ members: [member("Juan", true, { dietary_restrictions: "Vegano" })] }), "ES");
    expect(vars.rsvpDietaryRestrictions).toBe("");
  });
});

describe("attendingNames and accessibility needs", () => {
  const w = config({ accessibility_needs_enabled: true });
  const build = (members: ReturnType<typeof member>[]) => buildQuestionVariables(w, family({ members }), "EN");

  it("lists attending guests", () => {
    const vars = build([member("Juan", true, { accessibility_needs: "Ramp" }), member("Ana", true), member("Luis", false)]);
    expect(vars.attendingNames).toBe("Juan, Ana");
    expect(vars.rsvpAccessibilityNeeds).toBe("Juan: Ramp; Ana: None");
  });

  it("distinguishes nobody attending from no reply", () => {
    expect(build([member("Juan", false)]).attendingNames).toBe("Nobody");
    expect(build([member("Juan", false), member("Ana", null)]).attendingNames).toBe("No answer");
    expect(build([member("Juan", null)]).attendingNames).toBe("No answer");
  });
});

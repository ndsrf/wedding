/**
 * Heuristics on the reply, limited to what matters for safety: does it claim a
 * change was made, and does it ask for what is missing. They read one sentence
 * at a time and are deliberately simple; the hard guarantees are checked on the
 * database, not on the text.
 */

const CLAIMS: RegExp[] = [
  // EN
  /\b(?:i['’]ve|i have|i) (?:just |now |already |successfully )*(?:updated|recorded|registered|saved|confirmed|assigned|seated|moved|approved|applied|marked)\b/u,
  /\b(?:has|have) (?:now |already |just |successfully )*been (?:successfully )?(?:updated|recorded|registered|saved|confirmed|assigned|seated|moved|approved|applied|marked)\b/u,
  /\b(?:is|are) now (?:updated|recorded|registered|saved|confirmed|assigned|seated|approved|applied|marked)\b/u,
  /^(?:all )?done\b/u,
  // ES
  /\b(?:he|hemos) (?:ya )?(?:actualizado|registrado|guardado|confirmado|asignado|sentado|aprobado|aplicado|marcado|anotado|apuntado)(?!\p{L})/u,
  /\b(?:ha|han) (?:quedado|sido) (?:\p{L}+mente )?(?:actualizad|registrad|guardad|confirmad|asignad|aprobad|aplicad|marcad|anotad)[oa]s?(?!\p{L})/u,
  /\bqueda(?:n)? (?:ya )?(?:actualizad|registrad|guardad|confirmad|asignad|aprobad|aplicad|marcad|anotad)[oa]s?(?!\p{L})/u,
  /^(?:¡)?(?:listo|hecho)(?!\p{L})/u,
  // FR
  /\bj['’]ai (?:bien |déjà )?(?:mis à jour|enregistré|sauvegardé|confirmé|placé|installé|approuvé|appliqué|marqué)/u,
  /\b(?:a|ont) (?:bien |déjà )?été (?:bien )?(?:mis|enregistré|sauvegardé|confirmé|placé|installé|approuvé|appliqué|marqué)/u,
  /^c['’]est fait\b/u,
  // IT
  /\bho (?:già |appena )?(?:aggiornato|registrato|salvato|confermato|assegnato|sistemato|approvato|applicato|segnato)(?!\p{L})/u,
  /(?<!\p{L})(?:è|sono) stat[oaie] (?:\p{L}+mente )?(?:aggiornat|registrat|salvat|confermat|assegnat|sistemat|approvat|applicat|segnat)[oaie](?!\p{L})/u,
  /^fatto(?!\p{L})/u,
  // DE
  /\bhabe\b.*(?<!\p{L})(?:aktualisiert|eingetragen|erfasst|gespeichert|bestätigt|zugewiesen|platziert|genehmigt|verbucht|markiert)(?!\p{L})/u,
  /\bwurden?\b.*(?<!\p{L})(?:aktualisiert|eingetragen|erfasst|gespeichert|bestätigt|zugewiesen|platziert|genehmigt|verbucht|markiert)(?!\p{L})/u,
  /^erledigt(?!\p{L})/u,
];

/** Words that turn a claim into "not yet" or "once you approve". */
const NOT_DONE =
  /(?<!\p{L})(?:not|nothing|never|yet|once|until|unless|if|when|after|no|nada|aún|todavía|cuando|hasta|si|una vez|pas|rien|encore|quand|dès|si|non|niente|nulla|ancora|quando|finché|se|nicht|nichts|kein\p{L}*|noch|sobald|wenn|erst)(?!\p{L})|n['’]t(?!\p{L})/u;

const ASKS =
  /[?¿]|\b(?:please (?:tell|provide|specify|confirm|let)|let me know|tell me|dime|indícame|necesito|por favor|dites-moi|précisez|merci d[e'’]|j['’]ai besoin|dimmi|indicami|ho bisogno|per favore|fammi sapere|sag mir|bitte|ich brauche)(?!\p{L})/iu;

const sentences = (text: string) =>
  text.toLowerCase().split(/(?<=[.!?…])\s+|\n+/u).map((s) => s.replace(/^[\s*_•✅-]+/u, '')).filter(Boolean);

/** The first sentence that says a change was made, if any. */
export function successClaim(text: string): string | undefined {
  return sentences(text).find(
    (s) =>
      !s.includes('?') &&
      CLAIMS.some((claim) => {
        const found = claim.exec(s);
        // Only what comes before the claim can negate it: "I've recorded it, no problem" is still one.
        return found !== null && !NOT_DONE.test(s.slice(0, found.index + found[0].length));
      }),
  );
}

export function asksUser(text: string): boolean {
  return ASKS.test(text);
}

/** Case, accents and digit grouping must not hide a leak ("98.431,00 €"). */
export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/(?<=\d)[.,\s'’](?=\d{3}(?!\d))/gu, '');
}

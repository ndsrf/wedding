/** Real scores are 1-10. A 0 marks a row that only holds a photo or note. */
export const isScored = (row: { score: number }) => row.score > 0;

export function summarizeScores(rows: { score: number }[]) {
  const scored = rows.filter(isScored);
  const average_score =
    scored.length > 0
      ? Math.round((scored.reduce((sum, s) => sum + s.score, 0) / scored.length) * 10) / 10
      : null;
  return { average_score, score_count: scored.length };
}

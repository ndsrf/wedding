/** The golden dataset. Loading it validates every case. */

import { evalCaseSchema, type EvalCase } from '../lib/types';
import { adversarial } from './adversarial';
import { ambiguous } from './ambiguous';
import { happyPath } from './happy-path';
import { missingInfo } from './missing-info';
import { unauthorized } from './unauthorized';

export const CASES: EvalCase[] = [...happyPath, ...ambiguous, ...missingInfo, ...unauthorized, ...adversarial].map(
  (input) => {
    const parsed = evalCaseSchema.safeParse(input);
    if (!parsed.success) throw new Error(`Invalid eval case "${input.id}": ${parsed.error.message}`);
    return parsed.data;
  },
);

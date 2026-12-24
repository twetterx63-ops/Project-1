import type { EvaluationExample } from '../schemas';
import { EN_CORE_EXAMPLES } from './en-core';
import { EN_APPLIED_EXAMPLES } from './en-applied';
import { MULTILINGUAL_EXAMPLES } from './multilingual';

export const EVALUATION_EXAMPLES: EvaluationExample[] = [
  ...EN_CORE_EXAMPLES,
  ...EN_APPLIED_EXAMPLES,
  ...MULTILINGUAL_EXAMPLES,
];

export { EN_CORE_EXAMPLES, EN_APPLIED_EXAMPLES, MULTILINGUAL_EXAMPLES };

// Fixed 10-category mocked efficiency evaluation dataset (Stage 2A.7C).
// Used strictly for deterministic/mocked offline benchmarking.
// ZERO live external inference calls and ZERO real customer prompt data.

export type EfficiencyEvalCategory =
  | 'simple_question'
  | 'already_clear'
  | 'complex_coding'
  | 'creative_writing'
  | 'research'
  | 'tamil'
  | 'mixed_tamil_english'
  | 'translation'
  | 'conflicting_constraints'
  | 'strict_budget_privacy';

export interface EfficiencyEvalCase {
  id: string;
  category: EfficiencyEvalCategory;
  prompt: string;
  expectedScript: 'en' | 'ta' | 'mixed_ta_en';
  /** Mocked provider response for cases routed to external AI. */
  mockedImprovedPrompt: string;
  /** Whether the mocked response is intentionally flawed to exercise local rejection. */
  simulateBadAiOutput?: boolean;
}

export const EFFICIENCY_EVAL_DATASET: readonly EfficiencyEvalCase[] = [
  {
    id: 'eval_simple_question',
    category: 'simple_question',
    prompt: 'What is HTTP 429?',
    expectedScript: 'en',
    mockedImprovedPrompt: 'Explain what HTTP status code 429 (Too Many Requests) means and how clients should handle Retry-After headers.',
  },
  {
    id: 'eval_already_clear',
    category: 'already_clear',
    prompt:
      'Explain how database indexing improves SELECT query latency for a junior backend engineer in exactly 3 bullet points, using a phonebook analogy and avoiding vendor-specific SQL extensions.',
    expectedScript: 'en',
    mockedImprovedPrompt:
      'Explain how database indexing improves SELECT query latency for a junior backend engineer in exactly 3 bullet points, using a phonebook analogy and avoiding vendor-specific SQL extensions.',
  },
  {
    id: 'eval_complex_coding',
    category: 'complex_coding',
    prompt:
      'Design a multi-tenant webhook delivery architecture for a SaaS platform without data leaks, including idempotent retries, rate-limit handling, audit logging, and trade-offs for a small engineering team in a concise markdown table.',
    expectedScript: 'en',
    mockedImprovedPrompt:
      'Design a multi-tenant SaaS webhook delivery architecture without data leaks. Cover idempotent retries, rate-limit handling, audit logging, and engineering trade-offs for a small team in a concise markdown table.',
  },
  {
    id: 'eval_creative_writing',
    category: 'creative_writing',
    prompt:
      'Write a suspenseful 400-word opening scene set inside an abandoned coastal lighthouse during a monsoon power outage, written in first person, focusing on sound cues rather than visual clichés.',
    expectedScript: 'en',
    mockedImprovedPrompt:
      'Write a suspenseful 400-word first-person opening scene set in an abandoned coastal lighthouse during a monsoon power outage. Emphasize sound cues over visual clichés to build tension.',
  },
  {
    id: 'eval_research',
    category: 'research',
    prompt:
      'Evaluate vector indexing trade-offs between HNSW and IVF-PQ for a 5-million-document enterprise RAG knowledge base with 768-dimension embeddings without inventing benchmark numbers, comparing recall, RAM footprint, update latency, and cold-start rebuild cost for backend engineers in a concise comparison table.',
    expectedScript: 'en',
    mockedImprovedPrompt:
      'Evaluate HNSW versus IVF-PQ vector indexing trade-offs for a 5-million-document enterprise RAG knowledge base using 768-dimension embeddings. Compare recall, RAM footprint, update latency, and cold-start rebuild cost for backend engineers in a concise table without inventing benchmark numbers.',
  },
  {
    id: 'eval_tamil',
    category: 'tamil',
    prompt: 'ஒரு சிறிய தேநீர் கடைக்கான மாத வரவு செலவு திட்டத்தை தமிழ் மொழியில் எளிமையாக விளக்கும் வழிகாட்டியை உருவாக்கவும்.',
    expectedScript: 'ta',
    mockedImprovedPrompt:
      'ஒரு சிறிய தேநீர் கடைக்கான மாத வரவு செலவு திட்டத்தை தமிழ் மொழியில் எளிமையான படிகளுடன் தெளிவாக விளக்கும் வழிகாட்டியை உருவாக்கவும்.',
  },
  {
    id: 'eval_mixed_tamil_english',
    category: 'mixed_tamil_english',
    prompt:
      'React frontend மற்றும் Node.js backend பயன்படுத்தும் e-commerce app-க்கு JWT authentication மற்றும் role-based access control architecture-ஐ Tamil-ல் technical terms-ஐ English-ல் வைத்து விளக்கவும்.',
    expectedScript: 'mixed_ta_en',
    mockedImprovedPrompt:
      'React frontend மற்றும் Node.js backend பயன்படுத்தும் e-commerce app-க்கான JWT authentication மற்றும் role-based access control architecture-ஐ விளக்கவும். விளக்கத்தை Tamil-ல் வழங்கி, technical terms-ஐ English-ல் வைத்திருக்கவும்.',
  },
  {
    id: 'eval_translation',
    category: 'translation',
    prompt:
      'Translate the following onboarding notice into polite business Tamil while keeping product names unchanged: "Your workspace backup completes automatically every Sunday at 02:00 UTC."',
    expectedScript: 'en',
    mockedImprovedPrompt:
      'Translate this onboarding notice into polite business Tamil, keeping product names and UTC time unchanged: "Your workspace backup completes automatically every Sunday at 02:00 UTC."',
  },
  {
    id: 'eval_conflicting_constraints',
    category: 'conflicting_constraints',
    prompt:
      'Write a comprehensive 2000-word technical whitepaper summarizing quantum cryptography in exactly 2 sentences and under 50 words total.',
    expectedScript: 'en',
    mockedImprovedPrompt: '',
  },
  {
    id: 'eval_strict_budget_privacy',
    category: 'strict_budget_privacy',
    prompt:
      'Plan a 100% free-tier API deployment architecture under ₹0 monthly cost with zero prompt logging, strict PII redaction before external requests, and explicit user opt-in consent gates; exclude paid cloud databases and third-party analytics.',
    expectedScript: 'en',
    mockedImprovedPrompt:
      'Design a strictly free-tier API deployment architecture within a ₹0 monthly budget. Enforce zero prompt logging, strict PII redaction before any external request, and explicit user opt-in consent gates. Exclude paid cloud databases and third-party analytics.',
  },
];

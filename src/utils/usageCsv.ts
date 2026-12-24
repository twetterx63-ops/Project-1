import { ProviderId } from '../types';

export interface ParsedUsageRow {
  provider: ProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  recordedCostInr?: number;
  costBasis: 'actual' | 'estimated';
  usageDate: string;
  note?: string;
}

export interface CsvParseResult {
  rows: ParsedUsageRow[];
  errors: string[];
}

export interface ModelPricingRef {
  provider: string;
  model: string;
  inputPricePerMillionUsd: number;
  outputPricePerMillionUsd: number;
  usdToInrRate: number;
  pricingNote: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function normalizeProvider(raw: string): ProviderId | null {
  const val = raw.trim().toLowerCase();
  if (val === 'openai' || val === 'gpt') return 'openai';
  if (val === 'anthropic' || val === 'claude' || val === 'anthropic claude') return 'anthropic';
  if (val === 'gemini' || val === 'google' || val === 'google gemini') return 'gemini';
  return null;
}

/**
 * Parses usage CSV content with header columns:
 * provider,model,input_tokens,output_tokens,usage_date[,cost_inr][,cost_basis][,note]
 */
export function parseUsageCsv(content: string): CsvParseResult {
  const lines = content
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    return { rows: [], errors: ['CSV must include a header row and at least one data row.'] };
  }

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  const idx = (names: string[]) => headers.findIndex((h) => names.includes(h));

  const providerIdx = idx(['provider']);
  const modelIdx = idx(['model']);
  const inputIdx = idx(['input_tokens', 'input', 'prompt_tokens']);
  const outputIdx = idx(['output_tokens', 'output', 'completion_tokens']);
  const dateIdx = idx(['usage_date', 'date']);
  const costIdx = idx(['cost_inr', 'recorded_cost_inr', 'cost']);
  const basisIdx = idx(['cost_basis', 'basis']);
  const noteIdx = idx(['note', 'description']);

  if (providerIdx < 0 || modelIdx < 0 || inputIdx < 0 || outputIdx < 0 || dateIdx < 0) {
    return {
      rows: [],
      errors: [
        'Required CSV columns: provider, model, input_tokens, output_tokens, usage_date (optional: cost_inr, cost_basis, note).',
      ],
    };
  }

  const rows: ParsedUsageRow[] = [];
  const errors: string[] = [];

  for (let i = 1; i < lines.length && rows.length < 200; i += 1) {
    const cols = splitCsvLine(lines[i]);
    const provider = normalizeProvider(cols[providerIdx] ?? '');
    const model = (cols[modelIdx] ?? '').trim();
    const inputTokens = Number((cols[inputIdx] ?? '').replace(/,/g, ''));
    const outputTokens = Number((cols[outputIdx] ?? '').replace(/,/g, ''));
    const usageDate = (cols[dateIdx] ?? '').trim();

    if (!provider) {
      errors.push(`Row ${i + 1}: Invalid provider "${cols[providerIdx] ?? ''}".`);
      continue;
    }
    if (!model) {
      errors.push(`Row ${i + 1}: Missing model name.`);
      continue;
    }
    if (!Number.isFinite(inputTokens) || inputTokens < 0 || !Number.isFinite(outputTokens) || outputTokens < 0) {
      errors.push(`Row ${i + 1}: Token counts must be non-negative numbers.`);
      continue;
    }
    if (!DATE_RE.test(usageDate)) {
      errors.push(`Row ${i + 1}: Date "${usageDate}" must use YYYY-MM-DD format.`);
      continue;
    }

    const rawCost = costIdx >= 0 ? (cols[costIdx] ?? '').trim() : '';
    const parsedCost = rawCost !== '' ? Number(rawCost.replace(/[₹,]/g, '')) : undefined;
    if (parsedCost !== undefined && (!Number.isFinite(parsedCost) || parsedCost < 0)) {
      errors.push(`Row ${i + 1}: Invalid cost_inr value "${rawCost}".`);
      continue;
    }

    const rawBasis = basisIdx >= 0 ? (cols[basisIdx] ?? '').trim().toLowerCase() : '';
    const costBasis: 'actual' | 'estimated' =
      rawBasis === 'actual' || (parsedCost !== undefined && rawBasis !== 'estimated')
        ? 'actual'
        : 'estimated';

    rows.push({
      provider,
      model,
      inputTokens: Math.round(inputTokens),
      outputTokens: Math.round(outputTokens),
      recordedCostInr: parsedCost,
      costBasis,
      usageDate,
      note: noteIdx >= 0 ? (cols[noteIdx] ?? '').slice(0, 240) : '',
    });
  }

  return { rows, errors };
}

export function estimateCostFromPricing(
  pricing: ModelPricingRef[],
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number
): number | null {
  const match = pricing.find((p) => p.provider === provider && p.model === model);
  if (!match) return null;
  const usd =
    (inputTokens / 1_000_000) * match.inputPricePerMillionUsd +
    (outputTokens / 1_000_000) * match.outputPricePerMillionUsd;
  return Math.round(usd * match.usdToInrRate * 100) / 100;
}

export function evaluateBudgetThresholds(
  totalSpend: number,
  monthlyCap: number
): { utilisationPct: number; triggeredThresholds: (50 | 75 | 90)[] } {
  if (monthlyCap <= 0) return { utilisationPct: 0, triggeredThresholds: [] };
  const utilisationPct = Math.round((totalSpend / monthlyCap) * 100);
  const triggeredThresholds: (50 | 75 | 90)[] = [];
  if (utilisationPct >= 50) triggeredThresholds.push(50);
  if (utilisationPct >= 75) triggeredThresholds.push(75);
  if (utilisationPct >= 90) triggeredThresholds.push(90);
  return { utilisationPct, triggeredThresholds };
}

export const SAMPLE_USAGE_CSV = [
  'provider,model,input_tokens,output_tokens,usage_date,cost_inr,cost_basis,note',
  'openai,gpt-4o-mini,120000,45000,2026-12-18,,estimated,Support summary batch',
  'anthropic,claude-3-5-sonnet,80000,25000,2026-12-19,52.40,actual,Invoice reconciliation',
  'gemini,gemini-2.5-flash,250000,60000,2026-12-20,,estimated,Document indexing',
].join('\n');

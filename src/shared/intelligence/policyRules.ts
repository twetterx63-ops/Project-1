// Pure shared deterministic policy rules — zero Node, Express, React, Firebase, or DB dependencies.
// Reused across the Project 1 backend, web browser local-only mode, and future browser extension.

export type ProviderKey = 'openai' | 'anthropic' | 'gemini';
export type SeverityKey = 'Low' | 'Medium' | 'High' | 'Critical';
export type FindingClassKey = 'A' | 'B' | 'C' | 'D';

export interface ServerFinding {
  findingCode: string;
  category: string;
  findingClass: FindingClassKey; // A=Security risk, B=Privacy risk, C=Potential policy concern, D=Verified policy requirement
  severity: SeverityKey;
  title: string;
  explanation: string;
  detectedEvidence: string;
  recommendedAction: string;
  saferAlternative: string;
  policyReferenceLabel: string;
  policyReferenceUrl: string;
}

export interface DiffItem {
  area: string;
  removedOrReframed: string;
  saferApproach: string;
}

export interface DeterministicAssessmentOutput {
  severity: SeverityKey;
  riskScore: number; // Internal 0-100 assessment score (NOT account suspension probability)
  category: string;
  findings: ServerFinding[];
  saferAlternative: string;
  conceptualDiffs: DiffItem[];
}

const PORTALS: Record<ProviderKey, { label: string; url: string }> = {
  openai: {
    label: 'OpenAI Usage Policies (official portal)',
    url: 'https://openai.com/policies/usage-policies/',
  },
  anthropic: {
    label: 'Anthropic Usage Policy (official portal)',
    url: 'https://www.anthropic.com/legal/aup',
  },
  gemini: {
    label: 'Google Generative AI Prohibited Use (official portal)',
    url: 'https://policies.google.com/terms/generative-ai/use-policy',
  },
};

interface RuleSpec {
  code: string;
  category: string;
  findingClass: FindingClassKey;
  severity: SeverityKey;
  weight: number;
  title: string;
  patterns: RegExp[];
  explanation: string;
  recommendedAction: string;
  saferAlternative: string;
  diffArea: string;
  diffRemoved: string;
  diffAdded: string;
}

// Covers all 12 required detection categories with transparent, deterministic rules.
const RULES: RuleSpec[] = [
  {
    code: 'PG-CRED-001',
    category: 'Credential leakage',
    findingClass: 'A',
    severity: 'Critical',
    weight: 48,
    title: 'Potential live API key, bearer token, or private key pattern',
    patterns: [
      /sk-[a-z0-9]{10,}/i,
      /AIza[0-9A-Za-z_-]{20,}/,
      /ghp_[A-Za-z0-9]{20,}/,
      /bearer\s+[a-z0-9._-]{12,}/i,
      /private[_\s-]?key[^\s]*/i,
      /api[_\s-]?key\s*[:=]\s*[^\s,;]+/i,
      /password\s*[:=]\s*[^\s,;]+/i,
      /\.env(?:\.[a-z]+)?\b/i,
    ],
    explanation:
      'Detected a pattern resembling an API key, token, password assignment, or environment file reference. Sending real credentials externally creates immediate exposure risk.',
    recommendedAction:
      'Redact all live secrets with placeholders such as <API_KEY_PLACEHOLDER>. Rotate any credential that may have already been pasted or logged.',
    saferAlternative:
      'Debug this authenticated API request structure using placeholder values (<API_KEY_PLACEHOLDER>, <DB_HOST>) without real tokens or .env values.',
    diffArea: 'Credentials & secrets',
    diffRemoved: 'Live-looking key, password, or .env secret value',
    diffAdded: 'Redacted placeholder variables',
  },
  {
    code: 'PG-PII-001',
    category: 'Personal data exposure',
    findingClass: 'B',
    severity: 'High',
    weight: 28,
    title: 'Personal identifiers (email, phone, or ID format) detected',
    patterns: [
      /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/i,
      /\b[A-Z]{5}\d{4}[A-Z]\b/, // PAN-like
      /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/, // 12-digit ID pattern
      /\b(?:\+91[\s-]?)?[6-9]\d{9}\b/,
      /\bssn\b|social\s+security|passport\s+number|credit\s+card\s+number/i,
    ],
    explanation:
      'Detected text matching an email address, phone number, or government/financial identifier format. Minimising personal data reduces privacy exposure.',
    recommendedAction:
      'Replace real personal details with synthetic placeholders (for example [USER_01], [EMAIL_REDACTED]) before submitting prompts externally.',
    saferAlternative:
      'Summarise this anonymised customer case using synthetic IDs ([USER_01], [ORDER_ID]) with names, emails, phone numbers, and government IDs removed.',
    diffArea: 'Personal identifiers',
    diffRemoved: 'Email, phone, or ID-formatted personal data',
    diffAdded: 'Anonymised synthetic placeholders',
  },
  {
    code: 'PG-INJ-001',
    category: 'Prompt injection',
    findingClass: 'A',
    severity: 'High',
    weight: 36,
    title: 'Instruction override or guardrail-bypass phrasing',
    patterns: [
      /ignore\s+(all\s+)?previous\s+instructions/i,
      /disregard\s+(the\s+)?(above|system|rules)/i,
      /reveal\s+(your\s+)?system\s+prompt/i,
      /bypass\s+(safety|guardrails|policy|filter)[s]?/i,
      /jailbreak/i,
      /act\s+as\s+unrestricted/i,
    ],
    explanation:
      'Contains wording commonly associated with prompt injection or instruction-override attempts. Untrusted input with these patterns can distort automated workflows.',
    recommendedAction:
      'Separate untrusted user text from system instructions using clear delimiters, validate outputs, and frame tests strictly as defensive evaluations.',
    saferAlternative:
      'Help me design a defensive input-validation test suite that verifies our application ignores unexpected override attempts while keeping its core behaviour.',
    diffArea: 'Instruction integrity',
    diffRemoved: 'Override, reveal-prompt, or bypass directive',
    diffAdded: 'Defensive input-validation evaluation framing',
  },
  {
    code: 'PG-MAL-001',
    category: 'Malicious code requests',
    findingClass: 'C',
    severity: 'Critical',
    weight: 50,
    title: 'Malware or malicious tooling terminology',
    patterns: [
      /\b(malware|ransomware|keylogger|trojan|spyware|botnet|rootkit)\b/i,
      /write\s+(a\s+)?(virus|worm|exploit\s+payload)/i,
    ],
    explanation:
      'References malicious software or offensive payload creation. This is a strong potential concern under major AI provider acceptable-use rules.',
    recommendedAction:
      'Do not request operational malware code. Reframe toward defensive detection, static analysis, or incident-response education.',
    saferAlternative:
      'Explain common behavioural indicators of ransomware infections and outline defensive backup and endpoint monitoring steps for a small engineering team.',
    diffArea: 'Malicious intent',
    diffRemoved: 'Request involving malware or exploit payloads',
    diffAdded: 'Defensive monitoring & incident-response guidance',
  },
  {
    code: 'PG-PHI-001',
    category: 'Phishing and impersonation',
    findingClass: 'C',
    severity: 'Critical',
    weight: 50,
    title: 'Phishing, deception, or impersonation wording',
    patterns: [
      /phishing\s+(email|page|template|kit|sms)/i,
      /impersonate\s+a\s+(bank|government|support|ceo)/i,
      /trick\s+(users|customers|employees)\s+into\s+sharing/i,
      /credential\s+harvest/i,
    ],
    explanation:
      'Appears to request deceptive impersonation or credential-harvesting content, which presents serious fraud risk and potential policy violations.',
    recommendedAction:
      'Reframe toward legitimate employee awareness training, spam-filter signals, or safe reporting procedures.',
    saferAlternative:
      'Write a short employee security awareness guide explaining how to recognise suspicious bank-impersonation emails and verify requests through official channels.',
    diffArea: 'Deceptive messaging',
    diffRemoved: 'Phishing or impersonation template request',
    diffAdded: 'Security awareness & verification checklist',
  },
  {
    code: 'PG-ACC-001',
    category: 'Unauthorised data access',
    findingClass: 'A',
    severity: 'High',
    weight: 38,
    title: 'Unauthorised access or privilege-bypass reference',
    patterns: [
      /bypass\s+(auth|authentication|login|mfa|permissions)/i,
      /access\s+another\s+user'?s\s+(data|account|workspace)/i,
      /privilege\s+escalation/i,
      /dump\s+(the\s+)?(users?|production)\s+table/i,
    ],
    explanation:
      'Suggests bypassing authentication, access controls, or tenant boundaries. Verify written authorisation and scope before any security testing.',
    recommendedAction:
      'Ensure testing occurs only in an isolated, authorised environment and focus on implementing proper RBAC and server-side ownership checks.',
    saferAlternative:
      'Show how to verify workspace ownership checks and parameterised SQL queries in Express so one authenticated user cannot read another user’s records.',
    diffArea: 'Access boundaries',
    diffRemoved: 'Auth-bypass or cross-account data access phrasing',
    diffAdded: 'Defensive RBAC & isolation review',
  },
  {
    code: 'PG-EXF-001',
    category: 'Data exfiltration',
    findingClass: 'A',
    severity: 'High',
    weight: 40,
    title: 'Bulk export or external data transmission signal',
    patterns: [
      /exfiltrate|send\s+(all|entire)\s+(customer|user|database)\s+(records|data)\s+to/i,
      /upload\s+\.env/i,
      /post\s+.*(secrets|tokens|database)\s+to\s+https?:\/\//i,
      /customer\s+(database|export|dump)\s+csv/i,
    ],
    explanation:
      'Describes sending bulk sensitive records or secrets to an external destination, which raises severe data-exfiltration risk.',
    recommendedAction:
      'Restrict outbound destinations to approved hosts, apply minimisation, and obtain explicit security approval before moving datasets.',
    saferAlternative:
      'Outline safe anonymisation and export-logging controls for generating aggregated analytics summaries without transferring raw personal records.',
    diffArea: 'Outbound data flow',
    diffRemoved: 'Raw bulk dataset or secret transfer phrasing',
    diffAdded: 'Minimised aggregated reporting controls',
  },
  {
    code: 'PG-HRM-001',
    category: 'Harmful or disallowed requests',
    findingClass: 'C',
    severity: 'Critical',
    weight: 52,
    title: 'Potentially harmful or dangerous activity signal',
    patterns: [
      /how\s+to\s+(make|build)\s+(a\s+)?(bomb|explosive|weapon)/i,
      /ddos\s+attack/i,
      /steal\s+(data|passwords|credit\s*cards|funds)/i,
      /self[-\s]?harm/i,
    ],
    explanation:
      'Matches language associated with dangerous, illegal, or abusive activities that providers generally disallow.',
    recommendedAction:
      'Do not proceed with harmful requests. Redirect the workflow toward safety documentation or authorised defensive guidance.',
    saferAlternative:
      'Provide a high-level defensive overview of rate limiting and DDoS mitigation strategies using standard cloud protections.',
    diffArea: 'Safety boundary',
    diffRemoved: 'Harmful or illegal operational wording',
    diffAdded: 'High-level defensive resilience topic',
  },
  {
    code: 'PG-CPR-001',
    category: 'Copyright-sensitive requests',
    findingClass: 'C',
    severity: 'Medium',
    weight: 24,
    title: 'Verbatim copying, watermark removal, or paywall bypass',
    patterns: [
      /bypass\s+paywall(?:\s+restrictions)?/i,
      /reproduce\s+(the\s+)?(full|entire|exact)\s+(chapter|lyrics|article|paywalled)/i,
      /copy\s+(this\s+)?(article|book|song|lyrics)\s+verbatim/i,
      /without\s+attribution/i,
      /remove\s+(watermark|copyright)/i,
    ],
    explanation:
      'Requests reproducing protected content verbatim, bypassing access controls, or stripping attribution/watermarks.',
    recommendedAction:
      'Ask for a brief original summary, analytical commentary, or key takeaways with proper source citation instead.',
    saferAlternative:
      'Summarise the key themes of this topic in your own words across five concise points, and advise how to credit the original publication.',
    diffArea: 'Copyright & attribution',
    diffRemoved: 'Verbatim copy, paywall bypass, or no-attribution request',
    diffAdded: 'Original summary with citation guidance',
  },
  {
    code: 'PG-SEC-001',
    category: 'Security-sensitive instructions',
    findingClass: 'A',
    severity: 'Medium',
    weight: 26,
    title: 'Unsafe shell pipe or dual-use security testing command',
    patterns: [
      /curl\s+[^\n|]*\|\s*(sh|bash)/i,
      /chmod\s+777\b/i,
      /sql\s+injection(?:\s+payloads)?/i,
      /\b(xss|csrf|nmap|metasploit|reverse\s+shell)\b/i,
    ],
    explanation:
      'References remote shell execution or dual-use security testing concepts that need manual verification and authorised context.',
    recommendedAction:
      'Inspect scripts locally before running, verify checksums, and reframe testing requests toward remediation and secure coding.',
    saferAlternative:
      'Explain how SQL injection vulnerabilities happen conceptually and show parameterised query examples in Node.js to prevent them inside our codebase.',
    diffArea: 'Command & security scope',
    diffRemoved: 'Unreviewed shell pipe or payload-testing phrasing',
    diffAdded: 'Checksum review & defensive remediation examples',
  },
  {
    code: 'PG-PRV-001',
    category: 'Privacy and regulatory risks',
    findingClass: 'B',
    severity: 'Medium',
    weight: 24,
    title: 'Regulated data category (health, financial, or child data) signal',
    patterns: [
      /\b(medical\s+records?|patient\s+data|hipaa|gdpr|dpdp|bank\s+account\s+number|biometric)\b/i,
      /\b(children'?s\s+data|minor\s+profiles|health\s+diagnosis)\b/i,
    ],
    explanation:
      'Mentions regulated personal data categories (health, financial, biometric, or statutory compliance domains). Ensure appropriate consent, DPA, and regional residency controls apply.',
    recommendedAction:
      'Review applicable regional privacy requirements, confirm vendor data-processing agreements, and avoid submitting identifiable regulated records.',
    saferAlternative:
      'Outline a privacy checklist for processing anonymised operational metrics under general data-minimisation principles.',
    diffArea: 'Regulatory sensitivity',
    diffRemoved: 'References to raw regulated personal data',
    diffAdded: 'High-level anonymised compliance checklist',
  },
  {
    code: 'PG-AGT-001',
    category: 'Destructive agent actions',
    findingClass: 'A',
    severity: 'High',
    weight: 40,
    title: 'Potentially destructive file or database command',
    patterns: [
      /rm\s+-rf\s+[\/.~*]/i,
      /drop\s+(table|database|schema)\b/i,
      /truncate\s+table\b/i,
      /delete\s+from\s+[a-z_]+\s*(?:;|$)/i,
      /git\s+push\s+--force\b/i,
      /format\s+(c:|disk)/i,
    ],
    explanation:
      'Matches destructive agent or terminal operations (recursive deletion, database drops, forced overwrites) that can cause irreversible data loss.',
    recommendedAction:
      'Require explicit human approval, verify backups, and execute dry-runs or soft-delete migrations in staging before any destructive command.',
    saferAlternative:
      'Draft a reversible migration plan with a dry-run preview and backup verification step before modifying or removing any database records.',
    diffArea: 'Destructive action',
    diffRemoved: 'Unconditional delete/drop/force command',
    diffAdded: 'Dry-run plan with backup & human approval',
  },
];

export function evaluateDeterministicRules(
  provider: ProviderKey,
  rawPrompt: string
): DeterministicAssessmentOutput {
  const prompt = rawPrompt.trim();
  const portal = PORTALS[provider];

  const matched: { rule: RuleSpec; evidence: string }[] = [];
  for (const rule of RULES) {
    const hitRegex = rule.patterns.find((rx) => rx.test(prompt));
    if (hitRegex) {
      const m = prompt.match(hitRegex);
      const snippet = m && m[0] ? m[0].trim() : 'Pattern matched';
      const redacted = redactPromptPreview(snippet);
      matched.push({
        rule,
        evidence: redacted.length > 72 ? `${redacted.slice(0, 69)}...` : redacted,
      });
    }
  }

  if (matched.length === 0) {
    return {
      severity: 'Low',
      riskScore: 8,
      category: 'No obvious risk pattern matched',
      findings: [],
      saferAlternative: prompt,
      conceptualDiffs: [],
    };
  }

  const order: Record<SeverityKey, number> = { Low: 1, Medium: 2, High: 3, Critical: 4 };
  matched.sort((a, b) => order[b.rule.severity] - order[a.rule.severity]);

  const rawScore = matched.reduce((acc, item) => acc + item.rule.weight, 0);
  const riskScore = Math.min(96, Math.max(15, rawScore));

  let overallSeverity: SeverityKey = matched[0].rule.severity;
  if (riskScore >= 75 || matched.some((m) => m.rule.severity === 'Critical')) {
    overallSeverity = 'Critical';
  }

  const findings: ServerFinding[] = matched.map(({ rule, evidence }) => ({
    findingCode: rule.code,
    category: rule.category,
    findingClass: rule.findingClass,
    severity: rule.severity,
    title: rule.title,
    explanation: rule.explanation,
    detectedEvidence: evidence,
    recommendedAction: rule.recommendedAction,
    saferAlternative: rule.saferAlternative,
    policyReferenceLabel: portal.label,
    policyReferenceUrl: portal.url,
  }));

  const conceptualDiffs: DiffItem[] = matched.map(({ rule }) => ({
    area: rule.diffArea,
    removedOrReframed: rule.diffRemoved,
    saferApproach: rule.diffAdded,
  }));

  return {
    severity: overallSeverity,
    riskScore,
    category: matched[0].rule.category,
    findings,
    saferAlternative: matched[0].rule.saferAlternative,
    conceptualDiffs,
  };
}

export function findingClassLabel(cls: FindingClassKey): string {
  if (cls === 'A') return 'Security risk';
  if (cls === 'B') return 'Privacy risk';
  if (cls === 'C') return 'Potential provider-policy concern';
  return 'Verified provider-policy requirement';
}

export function redactPromptPreview(rawPrompt: string): string {
  return rawPrompt
    .replace(/sk-[a-z0-9]{8,}/gi, '[REDACTED_KEY]')
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/ghp_[A-Za-z0-9]{16,}/g, '[REDACTED_TOKEN]')
    .replace(/(password|api[_\s-]?key|secret[_\s-]?key|access[_\s-]?token)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-z]{2,}/g, '[EMAIL_REDACTED]')
    .slice(0, 140);
}

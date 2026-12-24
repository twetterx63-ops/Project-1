// Knowledge-aware deterministic local prompt refinement — ZERO external AI calls, ZERO quota used.
// Consumes the selective slice from Project 1's Internal Intelligence Knowledge Base.
// Stage 2A.4 hardening guarantees:
// - NEVER replaces a specific user request with a generic template that drops subjects,
//   characters, word/sentence limits, exclusions, audience, tone, or requested output language.
// - Domain-specific app-building guidance is strictly conditional (finance rules ONLY on finance prompts).
// - Natural Tamil refinement for pure Tamil prompts (no English boilerplate appended).
// - Mixed Tamil-English preservation keeping technical terms, code, and names in English.
// - Honest "Your prompt is already clear. No changes needed." for clear prompts.
// - Honest limitation disclosure when deterministic rules cannot safely improve a prompt.

import { defaultKnowledgeLoader } from '../../intelligence-knowledge/loader.ts';
import type { TaskCategoryId } from '../../intelligence-knowledge/schemas.ts';
import { analyzePromptIntent } from './intentAnalyzer.ts';
import {
  detectRequestedOutputLanguage,
  preserveMultilingualPrompt,
  type DetectedScript,
} from './multilingual.ts';
import { selectRefinementStrategy } from './strategySelector.ts';
import { computeTokenEstimateSummary } from './tokenEstimator.ts';
import type {
  IntentAnalysisResult,
  LocalRefinementResult,
  RefinementStrategyId,
  TargetAiProfileId,
} from './types.ts';

const SENSITIVE_PATTERNS: { pattern: RegExp; warning: string; taWarning: string }[] = [
  {
    pattern: /\b(sk-[a-zA-Z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gsk_[a-zA-Z0-9_-]{16,})\b/,
    warning: 'Possible API key or token detected — remove secrets before pasting into any AI platform.',
    taWarning: 'API key அல்லது token போன்ற இரகசியத் தகவல் தெரிகிறது — AI தளங்களில் ஒட்டுவதற்கு முன் நீக்கவும்.',
  },
  {
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,
    warning: 'Email address detected — consider replacing with a placeholder if not required.',
    taWarning: 'மின்னஞ்சல் முகவரி உள்ளது — அவசியமில்லை எனில் பொதுவான குறிப்பால் மாற்றவும்.',
  },
  {
    pattern: /\b(password|passcode|ssn|social security|aadhaar|pan card|credit card)\b/i,
    warning: 'Potentially sensitive personal or credential data referenced — redact real values.',
    taWarning: 'தனிப்பட்ட அல்லது முக்கிய அணுகல் தகவல் குறிப்பிடப்பட்டுள்ளது — உண்மையான விவரங்களை மறைக்கவும்.',
  },
];

const NO_CHANGE_MESSAGE = 'Your prompt is already clear. No changes needed.';

const TAMIL_TASK_LABELS: Record<TaskCategoryId, string> = {
  general_informational: 'பொதுவான கேள்வி',
  learning_education: 'கல்வி மற்றும் கற்றல்',
  coding_debugging: 'குறியீடு மற்றும் பிழைத்திருத்தம்',
  research_fact_verification: 'ஆராய்ச்சி மற்றும் தகவல் சரிபார்ப்பு',
  writing_content_creation: 'எழுத்து மற்றும் உள்ளடக்கம்',
  translation: 'மொழிபெயர்ப்பு',
  summarisation: 'சுருக்கம்',
  data_analysis: 'தரவு / ஆவணப் பகுப்பாய்வு',
  business_strategy: 'வணிகத் திட்டமிடல்',
  planning: 'திட்டமிடல்',
  creative_work: 'படைப்பாற்றல் எழுத்து',
  comparison_decision_support: 'ஒப்பீடு மற்றும் முடிவு ஆதரவு',
  spiritual_philosophical_cultural: 'ஆன்மிகம், தத்துவம் மற்றும் பண்பாடு',
};

const TAMIL_OPTIONAL_CONTEXT: Partial<Record<TaskCategoryId, string[]>> = {
  general_informational: ['விரும்பும் விளக்க அளவு (சுருக்கம் / விரிவானது)'],
  learning_education: ['படிக்கும் நிலை / முன் அறிவு', 'பயிற்சிக் கேள்விகள் தேவையா என்பது'],
  coding_debugging: ['சரியான error message அல்லது code பகுதி', 'பயன்படுத்தும் runtime / library பதிப்பு'],
  research_fact_verification: ['தேவையான கால வரம்பு அல்லது பகுதி', 'முதன்மை ஆதாரங்கள் தேவையா என்பது'],
  writing_content_creation: ['சேர்க்க / தவிர்க்க வேண்டிய முக்கிய குறிப்புகள்', 'இறுதியில் எதிர்பார்க்கும் நடவடிக்கை'],
  translation: ['இலக்கு மொழியின் நடை (சாதாரணம் / முறையானது)', 'மொழிபெயர்க்காமல் வைத்திருக்க வேண்டிய பெயர்கள்'],
  summarisation: ['முக்கிய கவனம் செலுத்த வேண்டிய பகுதி (முடிவுகள் / செயல்கள்)'],
  data_analysis: ['மதிப்பீட்டுக் கணக்கீடுகளின் வரையறை', 'எதிர்பார்க்கும் அட்டவணை / வடிவம்'],
  business_strategy: ['இலக்கு வாடிக்கையாளர் பிரிவு', 'சரிபார்க்க வேண்டிய முக்கிய அனுமானங்கள்'],
  planning: ['கால அளவு / நாள் ஒன்றுக்கு கிடைக்கும் நேரம்', 'முக்கிய தடைகள்'],
  creative_work: ['கதை / கவிதையின் நீளம் அல்லது நடை', 'தவிர்க்க வேண்டிய கூறுகள்'],
  comparison_decision_support: ['முடிவுக்கான முக்கிய முன்னுரிமைகள்'],
  spiritual_philosophical_cultural: ['சுருக்கமான அறிமுகமா அல்லது ஆழமான மூல விளக்கமா என்பது'],
};

type AppDomainId =
  | 'finance'
  | 'agriculture_dairy'
  | 'education'
  | 'ecommerce'
  | 'productivity'
  | 'general';

function detectAppDomain(prompt: string): AppDomainId {
  if (
    /\b(finance|financial|expense|budget\s*tracker|budgeting|bank(?:ing)?|payment|invoice|tax|investment|savings|loan)\b/i.test(
      prompt
    ) ||
    /(நிதி|வங்கி|செலவுக்?\s*கணக்கு|சேமிப்பு|முதலீடு)/.test(prompt)
  ) {
    return 'finance';
  }
  if (
    /\b(farm(?:ing|er|ers)?|dairy|crop|agri(?:culture|cultural)?|livestock|cattle|milk|irrigation|harvest|rural)\b/i.test(
      prompt
    ) ||
    /(விவசாய|பண்ணை|பால்|பயிர்|கால்நடை)/.test(prompt)
  ) {
    return 'agriculture_dairy';
  }
  if (
    /\b(education|school|student|teacher|quiz|course|tutor|classroom|homework|study\s*app|learning\s*app)\b/i.test(
      prompt
    ) ||
    /(கல்வி|மாணவர்|பள்ளி|பாடம்)/.test(prompt)
  ) {
    return 'education';
  }
  if (
    /\b(ecommerce|e-commerce|online\s*store|shop|storefront|catalog|cart|checkout|seller|inventory|retail|marketplace)\b/i.test(
      prompt
    ) ||
    /(விற்பனை|கடை|சரக்கு|பொருட்கள்)/.test(prompt)
  ) {
    return 'ecommerce';
  }
  if (
    /\b(productivity|to-?do|task\s*(?:manager|tracker|list)|habit|notes?\s*app|planner|journal|calendar|reminder)\b/i.test(
      prompt
    ) ||
    /(பணிப்\s*பட்டியல்|குறிப்பு|நினைவூட்டல்|நேர\s*மேலாண்மை)/.test(prompt)
  ) {
    return 'productivity';
  }
  return 'general';
}

function getEnglishAppDomainGuidance(domain: AppDomainId): { domainBullet: string; closingChecklist: string } {
  switch (domain) {
    case 'finance':
      return {
        domainBullet: '- Domain considerations: Keep personal financial records minimal, handle sensitive numbers safely, and avoid giving regulated financial advice claims.',
        closingChecklist: 'Include: (1) simplest practical approach to start, (2) core MVP features only, (3) step-by-step build roadmap, and (4) privacy/security reminders for handling personal finance data.',
      };
    case 'agriculture_dairy':
      return {
        domainBullet: '- Domain considerations: Design for practical day-to-day field or farm record-keeping, low-connectivity/offline-friendly use, simple icon-driven navigation, and local-language readiness.',
        closingChecklist: 'Include: (1) simplest practical approach to start, (2) core MVP features only (e.g. daily logs, simple summaries, alerts), (3) step-by-step build roadmap, and (4) offline/usability reminders for rural users.',
      };
    case 'education':
      return {
        domainBullet: '- Domain considerations: Focus on clear learner progression, distraction-free navigation, accessible reading level, and simple practice/progress feedback.',
        closingChecklist: 'Include: (1) simplest practical approach to start, (2) core MVP features only, (3) step-by-step build roadmap, and (4) accessibility and student-privacy basics.',
      };
    case 'ecommerce':
      return {
        domainBullet: '- Domain considerations: Prioritise clear product listings, straightforward order/inventory tracking, and transparent seller/buyer workflows.',
        closingChecklist: 'Include: (1) simplest practical approach to start, (2) core MVP features only, (3) step-by-step build roadmap, and (4) basic order/customer data-handling precautions.',
      };
    case 'productivity':
      return {
        domainBullet: '- Domain considerations: Optimise for fast daily capture, low friction, clear status views, and easy local export/backup.',
        closingChecklist: 'Include: (1) simplest practical approach to start, (2) core MVP features only, (3) step-by-step build roadmap, and (4) simple data backup/sync trade-offs.',
      };
    default:
      return {
        domainBullet: '- Domain considerations: Keep workflows focused strictly on the stated user problem without adding unrelated domain features.',
        closingChecklist: 'Include: (1) simplest practical approach to start, (2) core MVP features only, (3) step-by-step build roadmap, and (4) basic privacy/data-handling reminders relevant to the app.',
      };
  }
}

function getTamilAppDomainGuidance(domain: AppDomainId): { domainBullet: string; closingChecklist: string } {
  switch (domain) {
    case 'finance':
      return {
        domainBullet: '- நிதித் துறை கவனம்: தனிப்பட்ட நிதித் தகவல்களைப் பாதுகாப்பாகக் கையாள்வதும் குறைந்தபட்சத் தரவுகளை மட்டும் சேமிப்பதும் முக்கியம்.',
        closingChecklist: 'இதில் சேர்க்கவும்: (1) தொடங்குவதற்கான எளிய வழி, (2) அத்தியாவசிய MVP அம்சங்கள் மட்டும், (3) படிப்படியான உருவாக்கத் திட்டம், (4) நிதித் தரவு பாதுகாப்பு நினைவூட்டல்கள்.',
      };
    case 'agriculture_dairy':
      return {
        domainBullet: '- விவசாயம் / பண்ணை கவனம்: இணைய இணைப்பு குறைவாக உள்ள இடங்களிலும் பயன்படுத்தக்கூடிய (offline-friendly), எளிய வழிசெலுத்தல் மற்றும் உள்ளூர் மொழி ஆதரவு கொண்ட வடிவமைப்பைக் கருத்தில் கொள்ளவும்.',
        closingChecklist: 'இதில் சேர்க்கவும்: (1) தொடங்குவதற்கான எளிய வழி, (2) அத்தியாவசிய MVP அம்சங்கள் மட்டும் (தினசரி பதிவுகள், சுருக்கமான பார்வை), (3) படிப்படியான உருவாக்கத் திட்டம், (4) கிராமப்புறப் பயனர்களுக்கான எளிய பயன்பாட்டுக் குறிப்புகள்.',
      };
    case 'education':
      return {
        domainBullet: '- கல்வித் துறை கவனம்: மாணவர்கள் எளிதில் பின்பற்றக்கூடிய படிநிலை வடிவமைப்பையும் முன்னேற்றப் பதிவையும் முன்னுரிமையாகக் கொள்ளவும்.',
        closingChecklist: 'இதில் சேர்க்கவும்: (1) தொடங்குவதற்கான எளிய வழி, (2) அத்தியாவசிய MVP அம்சங்கள் மட்டும், (3) படிப்படியான உருவாக்கத் திட்டம், (4) மாணவர் தரவுப் பாதுகாப்பு அடிப்படைகள்.',
      };
    case 'ecommerce':
      return {
        domainBullet: '- விற்பனைத் துறை கவனம்: தெளிவான பொருட்கள் பட்டியல், எளிய ஆர்டர்/சரக்கு கண்காணிப்பு ஆகியவற்றை முன்னுரிமையாகக் கொள்ளவும்.',
        closingChecklist: 'இதில் சேர்க்கவும்: (1) தொடங்குவதற்கான எளிய வழி, (2) அத்தியாவசிய MVP அம்சங்கள் மட்டும், (3) படிப்படியான உருவாக்கத் திட்டம், (4) வாடிக்கையாளர் தரவுப் பாதுகாப்பு அடிப்படைகள்.',
      };
    case 'productivity':
      return {
        domainBullet: '- தனிப்பட்ட செயல்திறன் கவனம்: வேகமான பதிவு, குறைந்த சிக்கல், மற்றும் எளிய காப்பு (backup) வசதிகளை முன்னுரிமையாகக் கொள்ளவும்.',
        closingChecklist: 'இதில் சேர்க்கவும்: (1) தொடங்குவதற்கான எளிய வழி, (2) அத்தியாவசிய MVP அம்சங்கள் மட்டும், (3) படிப்படியான உருவாக்கத் திட்டம், (4) தரவு சேமிப்புக் குறிப்புகள்.',
      };
    default:
      return {
        domainBullet: '- நோக்க வரம்பு: குறிப்பிடப்பட்ட பயனர் தேவைக்குப் பொருத்தமற்ற அம்சங்களைச் சேர்க்காமல் நேரடியான தீர்வை வழங்கவும்.',
        closingChecklist: 'இதில் சேர்க்கவும்: (1) தொடங்குவதற்கான எளிய வழி, (2) அத்தியாவசிய MVP அம்சங்கள் மட்டும், (3) படிப்படியான உருவாக்கத் திட்டம்.',
      };
  }
}

function hasChildAudience(prompt: string): boolean {
  return /\b(\d+[-\s]?year[-\s]?old|kids?|children|child)\b/i.test(prompt) || /(குழந்தை|சிறுவர்)/.test(prompt);
}

function hasStrictLengthCap(prompt: string): boolean {
  return /\b(in\s+exactly|exactly\s+(?:one|two|three|four|five|\d+)|one sentence|two sentences|three sentences|under\s+\d+\s+words?|at most\s+\d+\s+(?:words?|sentences?)|max(?:imum)?\s+\d+\s+(?:words?|sentences?|lines?))\b/i.test(
    prompt
  ) || /(?:\d+\s*(?:வார்த்தைகளுக்குள்|வார்த்தைகளில்|சொற்களுக்குள்|சொற்களில்)|(?:ஒரு|இரண்டு|மூன்று|நான்கு|ஐந்து|\d+)\s*வாக்கியங்களில்)/.test(prompt);
}

function hasExplicitExampleRequirement(prompt: string): boolean {
  return (
    /\b(?:no|without|zero)\s+examples?\b/i.test(prompt) ||
    /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:[a-z-]+\s+){0,3}examples?\b/i.test(
      prompt
    ) ||
    /\b(?:with|using|include|give)\s+(?:an?\s+)?(?:everyday|real[-\s]?world|simple|concrete|practical)\s+example\b/i.test(
      prompt
    ) ||
    /(?:உதாரண(?:ம்|ங்கள்)?\s*(?:வேண்டாம்|இல்லாமல்)|எடுத்துக்காட்டு(?:கள்)?\s*(?:வேண்டாம்|இல்லாமல்))/.test(
      prompt
    ) ||
    /(?:ஒரு|இரண்டு|மூன்று|நான்கு|ஐந்து|\d+)\s*(?:அன்றாட\s+|எளிய\s+|நடைமுறை\s+)*(?:உதாரணம்|உதாரணங்கள்|உதாரணங்களுடன்|உதாரணத்துடன்|உதாரணத்தை|எடுத்துக்காட்டு|எடுத்துக்காட்டுகள்|எடுத்துக்காட்டுகளுடன்|எடுத்துக்காட்டுடன்)/.test(
      prompt
    ) ||
    /(?:உதாரணங்கள்|உதாரணங்களுடன்|எடுத்துக்காட்டுகள்|எடுத்துக்காட்டுகளுடன்)/.test(prompt)
  );
}

function parseTamilIntroPrompt(original: string): {
  subject: string;
  kind: 'who' | 'what';
  modifiers: string;
  safeToRewrite: boolean;
} | null {
  const trimmed = original.trim();
  const whoMatch = trimmed.match(/^(.+?)\s+யார்\??(?:\s+([^.?!]+)[.!]?)?$/);
  const whatMatch = !whoMatch ? trimmed.match(/^(.+?)\s+என்றால் என்ன\??(?:\s+([^.?!]+)[.!]?)?$/) : null;
  const match = whoMatch ?? whatMatch;
  if (!match) return null;

  const subject = match[1].trim();
  if (subject.length < 2 || subject.length > 60) return null;
  const modifiers = (match[2] ?? '').trim();

  // Only rewrite when NO explicit foreign output language, exact sentence/word/example limit,
  // exclusion, or extra named detail would be dropped by a rewrite.
  const hasOutputLangOverride = /(ஆங்கிலத்தில்|english|இந்தியில்|hindi|பிரெஞ்சில்|french)/i.test(modifiers);
  const hasStrictLimit = hasStrictLengthCap(modifiers);
  const hasExampleSpec = hasExplicitExampleRequirement(modifiers);
  const hasExclusion = /(வேண்டாம்|கூடாது|தவிர|இல்லாமல்)/.test(modifiers);
  const hasExtraSentences = modifiers.includes('.');
  const safeToRewrite =
    !hasOutputLangOverride &&
    !hasStrictLimit &&
    !hasExampleSpec &&
    !hasExclusion &&
    !hasExtraSentences;

  return {
    subject,
    kind: whoMatch ? 'who' : 'what',
    modifiers,
    safeToRewrite,
  };
}

function buildTamilIntroRefinement(
  parsed: { subject: string; kind: 'who' | 'what'; modifiers: string },
  primaryTask: TaskCategoryId
): string {
  const wantsConcise = /சுருக்கமாக|குறுகிய/.test(parsed.modifiers);
  const wantsChild = /குழந்தை|சிறுவர்/.test(parsed.modifiers);
  const wantsSteps = /படிப்படியாக/.test(parsed.modifiers);
  const wantsExample = /உதாரணம்|உதாரணத்துடன்|எடுத்துக்காட்டு/.test(parsed.modifiers);

  if (parsed.kind === 'who') {
    if (primaryTask === 'spiritual_philosophical_cultural') {
      return `${parsed.subject} யார் என்பதையும், அவரின் வாழ்க்கை, போதனைகள் மற்றும் முக்கியத்துவத்தையும் எளிய தமிழில் ${wantsConcise ? 'சுருக்கமாக ' : ''}விளக்கவும்.`;
    }
    return `${parsed.subject} யார் என்பதையும், அவரின் முக்கிய பின்னணி மற்றும் பங்களிப்பையும் எளிய தமிழில் ${wantsConcise ? 'சுருக்கமாக ' : ''}அறிமுகப்படுத்தவும்.`;
  }

  if (wantsChild) {
    return `${parsed.subject} என்றால் என்ன? குழந்தைகளுக்கு எளிதில் புரியும் தமிழில், அன்றாட வாழ்க்கையிலிருந்து ஒரு உதாரணத்துடன் விளக்கவும்.`;
  }
  if (wantsSteps) {
    return `${parsed.subject} என்றால் என்ன? அதன் அடிப்படைக் கருத்தை எளிய தமிழில் படிப்படியாக, ஒரு உதாரணத்துடன் விளக்கவும்.`;
  }
  if (wantsConcise && !wantsExample) {
    return `${parsed.subject} என்றால் என்ன என்பதை அதன் அடிப்படைக் கருத்துடன் எளிய தமிழில் சுருக்கமாக விளக்கவும்.`;
  }
  return `${parsed.subject} என்றால் என்ன? அதன் அடிப்படைக் கருத்தை எளிய தமிழில், அன்றாட வாழ்க்கையிலிருந்து ஒரு உதாரணத்துடன் விளக்கவும்.`;
}

function buildEnglishIntroRefinement(original: string, primaryTask: TaskCategoryId): string {
  const cleaned = original.replace(/\?+\s*$/, '').trim();
  const whoMatch = cleaned.match(/^(who)\s+(is|was)\s+(.+)$/i);
  if (whoMatch) {
    const subject = whoMatch[3].trim();
    if (primaryTask === 'spiritual_philosophical_cultural') {
      return `Give a concise, respectful introduction to ${subject}, covering their life, teachings, and significance.`;
    }
    return `Give a concise, clear introduction to ${subject}, covering key background and significance.`;
  }

  const whatMatch = cleaned.match(/^(what)\s+(is|are)\s+(.+)$/i);
  if (whatMatch) {
    const subject = whatMatch[3].trim();
    return `Give a concise, clear explanation of ${subject}.`;
  }

  return original;
}

function buildTamilCreativeRefinement(original: string, constraints: string[]): string {
  const isChildren = hasChildAudience(original);
  const isPoem = /கவிதை|குறுங்கவிதை/.test(original);
  const isStory = /சிறுகதை|குறுங்கதை|கதை/.test(original);
  const noDialogues = /(உரையாடல்(?:கள்)?\s*வேண்டாம்)/.test(original);

  // Detect whether the prompt carries specific user details (topic, character, word/sentence cap,
  // exclusions, explicit foreign output language, or extra sentences). When present, NEVER replace
  // the user's text with a generic template — preserve it verbatim and append non-contradictory guidance.
  const hasSpecificDetails =
    constraints.length > 0 ||
    /(நாயகன்|நாயகி|பெயர்|பற்றிய|பற்றி|வேண்டாம்|கூடாது|ஆங்கிலத்தில்|english)/i.test(original) ||
    hasStrictLengthCap(original);

  if (hasSpecificDetails) {
    const rules: string[] = [];
    if (constraints.length > 0) {
      rules.push(`கீழ்க்கண்ட நிபந்தனைகளைக் கண்டிப்பாகப் பாதுகாக்கவும்: ${constraints.join(', ')}.`);
    }
    if (noDialogues) {
      rules.push('கதையை விவரிப்பு நடையில் மட்டுமே எழுதி, உரையாடல்களை முற்றிலும் தவிர்க்கவும்.');
    }
    if (isChildren) {
      rules.push('குழந்தைகள் எளிதில் புரிந்துகொள்ளும் எளிய சொற்களைப் பயன்படுத்தவும்.');
    }
    if (hasStrictLengthCap(original)) {
      rules.push('குறிப்பிடப்பட்டுள்ள சொல் / வாக்கிய எண்ணிக்கை வரம்பை மீறாமல் எழுதவும்.');
    } else if (isStory) {
      rules.push('தெளிவான கதைக்களமும் பொருத்தமான முடிவும் இருக்குமாறு இயல்பான தமிழில் எழுதவும்.');
    }
    return `${original}\n\n${rules.join(' ')}`.trim();
  }

  // Safe rewrite only for ultra-generic Tamil story/poem requests with zero extra details
  if (isStory && isChildren) {
    return 'குழந்தைகள் எளிதில் புரிந்துகொண்டு ரசிக்கும் வகையில் எளிய தமிழில் ஒரு சிறுகதையை எழுதவும். தெளிவான கதைக்களமும், சிறிய உரையாடல்களும், முடிவில் ஒரு நல்ல கருத்தும் இருக்கட்டும்.';
  }
  if (isPoem && isChildren) {
    return 'குழந்தைகள் எளிதில் புரிந்துகொண்டு ரசிக்கும் வகையில் எளிய தமிழ்ச் சொற்களில் ஒரு குறுங்கவிதை எழுதவும்.';
  }
  if (isStory) {
    return `${original}\n\nதெளிவான கதைக்களமும், இயல்பான தமிழ் நடையும், பொருத்தமான முடிவும் இருக்குமாறு எழுதவும்.`;
  }
  if (isPoem) {
    return `${original}\n\nஇயல்பான தமிழ் நடையிலும், எளிதில் உணரக்கூடிய கருத்துடனும் எழுதவும்.`;
  }
  return `${original}\n\nஇயல்பான, தெளிவான தமிழ் நடையில் நேரடியாகப் பயன்படுத்தக்கூடிய வகையில் எழுதவும்.`;
}

function buildMixedCodingDebugRefinement(original: string, constraints: string[]): string {
  const hasExclusion = constraints.some((c) => /மாற்ற வேண்டாம்|வேண்டாம்|do not|without/i.test(c));
  const exclusionNote = hasExclusion
    ? ' குறிப்பிடப்பட்டுள்ள மாற்றக்கூடாத பகுதிகளை அப்படியே பாதுகாக்கவும்.'
    : '';
  return `${original}\n\nசாத்தியமான காரணங்களைத் தெளிவாகக் கண்டறிந்து, சரிசெய்யும் படிகளை படிப்படியாகக் கொடுக்கவும். Technical terms, code மற்றும் names-ஐ English-லயே வைத்துக் கொண்டு தமிழ் + English-ல் விளக்கவும்.${exclusionNote}`;
}

function buildEnglishCodingAppBuildRefinement(
  original: string,
  analysis: IntentAnalysisResult
): string {
  const domain = detectAppDomain(original);
  const domainGuidance = getEnglishAppDomainGuidance(domain);
  const lines: string[] = [
    original,
    '',
    'Please structure the guidance clearly around my stated constraints:',
  ];

  const isNoCode = /no coding experience|non-technical|beginner/i.test(original);
  const isZeroBudget = /zero[-\s]?budget|no budget|₹\s*0|\bfree\b/i.test(original);
  const hasIndianUsers = /indian users|india\b/i.test(original);
  const hasRuralFarmers = /rural farmers|farmers\b/i.test(original);

  if (hasIndianUsers) {
    lines.push('- Target users: Keep workflows, categories, currency (INR), and practical examples relevant to Indian users.');
  } else if (hasRuralFarmers) {
    lines.push('- Target users: Keep interfaces simple, low-text, mobile-friendly, and practical for rural farmers.');
  }
  if (isNoCode) {
    lines.push('- Experience level: Assume no coding experience — recommend approachable no-code/low-code or guided starting options and explain steps in plain language.');
  }
  if (isZeroBudget) {
    lines.push('- Budget: Stick strictly to free / zero-budget options (do not suggest paid tools or unverified free-tier limits; flag anything that may change over time).');
  }

  lines.push(domainGuidance.domainBullet);

  for (const c of analysis.constraints) {
    const low = c.toLowerCase();
    if (
      !low.includes('zero budget') &&
      !low.includes('zero-budget') &&
      !low.includes('no coding experience') &&
      low !== 'free'
    ) {
      lines.push(`- Preserve requirement: ${c}`);
    }
  }

  lines.push('');
  lines.push(domainGuidance.closingChecklist);
  return lines.join('\n');
}

function buildTamilAppBuildRefinement(
  original: string,
  analysis: IntentAnalysisResult
): string {
  const domain = detectAppDomain(original);
  const domainGuidance = getTamilAppDomainGuidance(domain);
  const lines: string[] = [
    original,
    '',
    'கீழ்க்கண்ட தேவைகளைக் கருத்தில் கொண்டு தெளிவான திட்டத்தைத் தமிழில் வழங்கவும்:',
  ];

  if (/பட்ஜெட் இல்லை|₹\s*0|இலவசம்/.test(original)) {
    lines.push('- பட்ஜெட்: முழுமையாக இலவசமான (zero-budget) வழிகளை மட்டுமே பரிந்துரைக்கவும்; கட்டணச் சேவைகளைத் தவிர்க்கவும் (இலவச வரம்புகள் மாறலாம் என்பதைக் குறிப்பிடவும்).');
  }
  lines.push(domainGuidance.domainBullet);

  for (const c of analysis.constraints) {
    if (!/பட்ஜெட் இல்லை/.test(c)) {
      lines.push(`- நிபந்தனையைப் பாதுகாக்கவும்: ${c}`);
    }
  }

  lines.push('');
  lines.push(domainGuidance.closingChecklist);
  return lines.join('\n');
}

function buildEnglishCodingDebugRefinement(original: string, constraints: string[]): string {
  const keepLine =
    constraints.length > 0
      ? `\n\nStrictly preserve these constraints: ${constraints.join('; ')}.`
      : '';
  return `${original}\n\nIdentify the most likely root causes, walk through targeted debugging steps, and suggest minimal safe code changes with edge cases to verify.${keepLine}`;
}

function buildEnglishEducationRefinement(original: string, primaryTask: TaskCategoryId): string {
  const lower = original.toLowerCase();
  const isChild = hasChildAudience(original);
  const strictCap = hasStrictLengthCap(original);
  const explicitExamples = hasExplicitExampleRequirement(original);
  const isBroadHelp = /^help me understand\s+[a-z][a-z\s]{1,30}[.!?]?$/i.test(original.trim());

  if (primaryTask === 'spiritual_philosophical_cultural') {
    if (strictCap) {
      return `${original}\n\nKeep the explanation clear, respectful, and strictly within the requested sentence or word limit.`;
    }
    if (explicitExamples) {
      return `${original}\n\nKeep the explanation clear, respectful, and follow the requested example count and audience level.`;
    }
    if (isChild) {
      return `${original}\n\nUse simple, age-appropriate language and one relatable everyday example while keeping the explanation respectful and clear.`;
    }
    return `${original}\n\nKeep the explanation clear, respectful, and focused on the core ideas without unnecessary complexity.`;
  }

  if (isBroadHelp) {
    const topic = original
      .replace(/^help me understand\s+/i, '')
      .replace(/[.!?]+$/, '')
      .trim();
    return `Help me understand ${topic} from the basics. Explain core concepts in plain language with one simple everyday example each, list a logical learning order, and end with 2–3 quick practice questions.`;
  }

  if (strictCap && explicitExamples) {
    return `${original}\n\n${isChild ? 'Use plain, age-appropriate language,' : 'Use plain language,'} follow the exact requested example count, and stay strictly within the requested sentence or word limit.`;
  }

  if (strictCap) {
    return `${original}\n\n${isChild ? 'Use plain, age-appropriate language and stay' : 'Use plain language and stay'} strictly within the requested sentence or word limit.`;
  }

  if (explicitExamples) {
    return `${original}\n\n${isChild ? 'Use plain, age-appropriate language and' : 'Use plain language and'} follow the exact requested example count and exclusions without adding or dropping examples.`;
  }

  if (isChild) {
    return `${original}\n\nUse plain, age-appropriate language and one relatable everyday example.`;
  }

  if (/\bbeginner|new to\b/i.test(lower)) {
    return `${original}\n\nExplain step by step in plain language with a clear everyday example.`;
  }

  return `${original}\n\nExplain in plain language with one clear, relatable example.`;
}

function getLanguageMatchedTaskGuidance(
  primaryTask: TaskCategoryId,
  script: DetectedScript,
  constraints: string[],
  expectedOutput: string | null,
  original: string
): string | null {
  const isTamil = script === 'ta';
  const isMixed = script === 'mixed_ta_en';
  const strictCap = hasStrictLengthCap(original);
  const explicitExamples = hasExplicitExampleRequirement(original);
  const requestedOutputLang = detectRequestedOutputLanguage(original);

  if (isTamil) {
    const outputLangClause =
      requestedOutputLang === 'en'
        ? 'கேட்கப்பட்டுள்ளபடி ஆங்கிலத்தில்'
        : 'எளிய தமிழில்';
    const limitClause = strictCap
      ? ' குறிப்பிட்ட வாக்கியம் அல்லது சொல் எண்ணிக்கை வரம்பை மீற வேண்டாம்.'
      : '';
    const exampleClause = explicitExamples
      ? ' குறிப்பிடப்பட்டுள்ள உதாரண எண்ணிக்கையை மாற்றாமல் அப்படியே பின்பற்றவும்.'
      : '';

    switch (primaryTask) {
      case 'spiritual_philosophical_cultural':
        return `பதிலைத் தெளிவாகவும், மரியாதையுடனும், ${outputLangClause} வழங்கவும்.${exampleClause}${limitClause}`;
      case 'learning_education':
        return strictCap || explicitExamples
          ? `கருத்தை ${outputLangClause} தெளிவாக விளக்கவும்.${exampleClause}${limitClause}`
          : `கருத்தை ${outputLangClause} படிப்படியாக, ஒரு அன்றாட உதாரணத்துடன் விளக்கவும்.`;
      case 'creative_work':
        return `இயல்பான, எளிதில் புரியும் நடையில் ${outputLangClause} நேரடியாகப் பயன்படுத்தக்கூடிய வகையில் எழுதவும்.${limitClause}`;
      case 'writing_content_creation':
        return `குறிப்பிட்ட நடை மற்றும் நீளத்தைப் பின்பற்றி, இல்லாத தகவல்களைச் சேர்க்காமல் நேரடியாகப் பயன்படுத்தக்கூடிய வரைவை ${outputLangClause} வழங்கவும்.${limitClause}`;
      case 'summarisation':
        return `கொடுக்கப்பட்ட உள்ளடக்கத்தை மட்டும் அடிப்படையாகக் கொண்டு, வெளியே உள்ள தகவல்களைச் சேர்க்காமல் ${outputLangClause} சுருக்கமாகக் கூறவும்.${limitClause}`;
      case 'translation':
        return 'மூல அர்த்தத்தையும் குறிப்பிட்ட மொழி வழிமுறைகளையும் மாறாமல் பாதுகாத்து மொழிபெயர்க்கவும். பெயர்கள் மற்றும் technical terms-ஐ அவசியமிருப்பின் அப்படியே வைத்திருக்கவும்.';
      case 'coding_debugging':
        return 'சிக்கலுக்கான சாத்தியமான காரணங்களையும் சரிசெய்யும் படிகளையும் தெளிவாக விளக்கவும். குறிப்பிட்ட கட்டுப்பாடுகளை மாற்ற வேண்டாம்.';
      case 'research_fact_verification':
        return 'உறுதிப்படுத்தப்பட்ட தகவல்களையும் சரிபார்க்க வேண்டியவற்றையும் தனித்தனியாகக் காட்டவும். பொய்யான ஆதாரங்களை உருவாக்க வேண்டாம்.';
      case 'data_analysis':
        return 'கொடுக்கப்பட்ட தரவை மட்டுமே அடிப்படையாகக் கொண்டு தெளிவான கணக்கீடுகளுடன் பகுப்பாய்வை வழங்கவும்.';
      case 'business_strategy':
      case 'planning': {
        const hasBudget = constraints.some((c) => /₹|பட்ஜெட்|budget|free|paid/i.test(c));
        return hasBudget
          ? 'குறிப்பிட்ட பட்ஜெட் மற்றும் வளக் கட்டுப்பாடுகளைக் கண்டிப்பாகப் பின்பற்றி, நடைமுறைக்கு ஏற்ற படிகளைத் தமிழில் வழங்கவும்.'
          : 'இல்லாத எண்களை உருவாக்காமல், நடைமுறைக்கு ஏற்ற படிப்படியான திட்டத்தைத் தமிழில் வழங்கவும்.';
      }
      case 'comparison_decision_support':
        return 'குறிப்பிட்ட முன்னுரிமைகளை அடிப்படையாகக் கொண்டு தெளிவான ஒப்பீட்டை வழங்கி, நிபந்தனைக்குட்பட்ட பரிந்துரையுடன் முடிக்கவும்.';
      default:
        return `கேள்விக்கு நேரடியாகவும், தெளிவாகவும், ${outputLangClause} சுருக்கமாகப் பதிலளிக்கவும்.${exampleClause}${limitClause}`;
    }
  }

  if (isMixed) {
    switch (primaryTask) {
      case 'coding_debugging':
        return 'சாத்தியமான காரணங்கள் மற்றும் சரிசெய்யும் படிகளை தெளிவாகக் கூறுக. Technical terms, code மற்றும் names-ஐ English-லயே வைத்திருக்கவும்.';
      case 'learning_education':
        return explicitExamples || strictCap
          ? 'எளிய Tamil + English நடையில், குறிப்பிடப்பட்ட எண்ணிக்கை மற்றும் வரம்புகளை மாற்றாமல் தெளிவாக விளக்குக.'
          : 'எளிய Tamil + English நடையில், ஒரு சின்ன example-உடன் step by step விளக்குக.';
      case 'business_strategy':
      case 'planning': {
        const hasBudget = constraints.some((c) => /₹|பட்ஜெட்|budget|free|paid/i.test(c));
        return hasBudget
          ? 'குறிப்பிட்ட budget மற்றும் constraints-ஐக் கண்டிப்பாகப் பின்பற்றி, paid tools தவிர்த்து நடைமுறைப் படிகளை Tamil + English-ல கொடுக்கவும்.'
          : 'நடைமுறைக்கு ஏற்ற step-by-step plan-ஐ Tamil + English-ல கொடுக்கவும்.';
      }
      case 'comparison_decision_support':
        return 'முக்கிய trade-offs-ஐ தெளிவாக Tamil + English-ல compare பண்ணி, சுருக்கமான பரிந்துரையைக் கொடுக்கவும்.';
      case 'translation':
        return 'குறிப்பிட்ட language மற்றும் technical terms விதிகளை அப்படியே பாதுகாத்து translate பண்ணவும்.';
      default:
        return 'Prompt-ல உள்ள அதே Tamil + English நடையைப் பாதுகாத்து, technical terms-ஐ மாற்றாமல் தெளிவாகப் பதிலளிக்கவும்.';
    }
  }

  // Pure English / other Latin script
  if (primaryTask === 'translation') {
    return 'Translate faithfully without unrequested commentary.';
  }
  if (primaryTask === 'summarisation') {
    return 'Stick strictly to the supplied content without inventing outside facts.';
  }
  if (primaryTask === 'coding_debugging') {
    return 'Provide clean, working guidance, state assumptions clearly, and highlight relevant edge cases.';
  }
  if (primaryTask === 'research_fact_verification') {
    return 'Separate confirmed facts from unknowns or claims that need official-source verification. Do not fabricate citations.';
  }
  if (primaryTask === 'data_analysis') {
    return 'Base observations strictly on the provided data, explain calculations clearly, and avoid claiming unverified causation.';
  }
  if (primaryTask === 'comparison_decision_support') {
    return expectedOutput
      ? 'Keep trade-offs grounded in the stated priorities without inventing pricing or benchmarks.'
      : 'Present a concise side-by-side comparison grounded in the stated priorities and end with a conditional recommendation.';
  }
  if (primaryTask === 'business_strategy' || primaryTask === 'planning') {
    const hasBudget = constraints.some((c) => /₹|budget|free|paid/i.test(c));
    return hasBudget
      ? 'Strictly respect stated budget and resource limits, mark rough estimates clearly, and avoid recommending excluded paid options.'
      : 'Organise steps cleanly with realistic milestones while avoiding fabricated numbers.';
  }
  if (primaryTask === 'learning_education') {
    if (strictCap && explicitExamples) {
      return `${hasChildAudience(original) ? 'Use plain, age-appropriate language,' : 'Use plain language,'} follow the exact requested example count, and stay strictly within the requested sentence or word limit.`;
    }
    if (strictCap) {
      return `${hasChildAudience(original) ? 'Use plain, age-appropriate language and stay' : 'Use plain language and stay'} strictly within the requested sentence or word limit.`;
    }
    if (explicitExamples) {
      return `${hasChildAudience(original) ? 'Use plain, age-appropriate language and' : 'Use plain language and'} follow the exact requested example count without adding or dropping examples.`;
    }
    return hasChildAudience(original)
      ? 'Use plain, age-appropriate language and one relatable everyday example.'
      : 'Explain in plain language with one clear, relatable example.';
  }
  if (primaryTask === 'writing_content_creation') {
    return 'Deliver a ready-to-use draft matching the stated tone and length without inventing unstated facts or promises.';
  }
  if (primaryTask === 'creative_work') {
    return 'Stay faithful to the stated mood and count without rigid checklists.';
  }
  if (primaryTask === 'spiritual_philosophical_cultural') {
    return 'Keep the response clear, respectful, and focused on the core question.';
  }

  return null;
}

export function refinePromptLocally(
  rawPrompt: string,
  options: {
    strategyOverride?: RefinementStrategyId | 'auto';
    targetProfileId?: TargetAiProfileId;
  } = {}
): LocalRefinementResult {
  const original = preserveMultilingualPrompt(rawPrompt);
  const analysis = analyzePromptIntent(original, {
    strategyOverride: options.strategyOverride,
  });
  const selection = selectRefinementStrategy(original, options.strategyOverride);
  const script = analysis.language.script;
  const isPureTamil = script === 'ta';
  const isMixed = script === 'mixed_ta_en';
  const requestedOutputLang = detectRequestedOutputLanguage(original);

  const sensitiveDataWarnings = SENSITIVE_PATTERNS.filter((p) => p.pattern.test(original)).map(
    (p) => (isPureTamil ? p.taWarning : p.warning)
  );

  // Pull ONLY the relevant slice from the validated Internal Intelligence Knowledge Base
  const knowledgeSlice = defaultKnowledgeLoader.selectKnowledge({
    taskCategories: [analysis.primaryTask, ...analysis.secondaryTasks],
    targetProfileId: options.targetProfileId ?? 'generic',
    language: isPureTamil ? 'ta' : isMixed ? 'mixed_ta_en' : 'en',
    includeCorePrinciples: true,
    includeContextRules: true,
    includeEfficiencyRules: true,
    includeEvaluationCriteria: false,
    includeBoundaryPolicies: false,
    maxGuidelinesPerSection: 3,
  });

  const detectedTasks: TaskCategoryId[] = [analysis.primaryTask, ...analysis.secondaryTasks];
  const kbVersion = knowledgeSlice?.knowledgeBaseVersion ?? analysis.knowledgeBaseVersion;
  const keyChanges: string[] = [];
  const clarificationQuestions: string[] = [];
  let improvedPrompt = original;
  let isNoChange = false;
  let isContradictory = false;
  let outcomeKind: LocalRefinementResult['outcomeKind'] = 'refined';
  let explanation = '';

  const tamilIntroParsed = isPureTamil ? parseTamilIntroPrompt(original) : null;
  const isEnglishIntroSafe =
    !analysis.language.hasTamil &&
    analysis.constraints.length === 0 &&
    analysis.explicitRequirements.length === 0 &&
    !/\b(in|under|for|to|with|without|using)\b/i.test(original) &&
    /^(who|what)\s+(is|was|are|were)\s+[^?.,]{2,60}\??$/i.test(original.trim());
  const isEnglishAppBuild =
    !analysis.language.hasTamil &&
    /\bbuild\s+(?:a|an)\s+[^.]{0,60}\bapp\b/i.test(original);
  const isTamilAppBuild = isPureTamil && /(செயலி|செயலியை)/.test(original);
  const isTamilCreative =
    isPureTamil &&
    (analysis.primaryTask === 'creative_work' ||
      (analysis.primaryTask === 'writing_content_creation' && /சிறுகதை|குறுங்கதை|கதை|கவிதை/.test(original)));

  if ((analysis.contradictions?.length ?? 0) > 0) {
    isContradictory = true;
    outcomeKind = 'contradictory';
    improvedPrompt = original;
    for (const conflict of (analysis.contradictions ?? []).slice(0, 3)) {
      clarificationQuestions.push(conflict);
    }
    keyChanges.push(
      isPureTamil
        ? 'முரண்பட்ட நிபந்தனைகள் கண்டறியப்பட்டதால் உங்கள் மூல prompt மாற்றப்படாமல் பாதுகாக்கப்பட்டது.'
        : 'Contradictory instructions detected — preserved your original prompt without silently dropping either constraint.'
    );
    keyChanges.push(
      isPureTamil
        ? 'வெளிப்புற AI அழைக்கப்படவில்லை மற்றும் எந்தக் கட்டண வரம்பும் பயன்படுத்தப்படவில்லை.'
        : 'No external AI model was called and no quota was consumed.'
    );
    explanation = isPureTamil
      ? `முரண்பட்ட வழிமுறைகள் உள்ளன. எந்த நிபந்தனையைத் தொடர விரும்புகிறீர்கள் என்பதைத் தெளிவுபடுத்தவும்: ${clarificationQuestions[0]}`
      : `Contradictory instructions detected. Please clarify which constraint you prefer before refining: ${clarificationQuestions[0]}`;
  } else if (analysis.refinementDepth === 'no_change') {
    isNoChange = true;
    outcomeKind = 'already_clear';
    improvedPrompt = original;
    keyChanges.push(
      isPureTamil
        ? 'உங்கள் prompt ஏற்கனவே தெளிவாகவும் முழுமையாகவும் உள்ளதால் மாற்றப்படாமல் அப்படியே பாதுகாக்கப்பட்டது.'
        : 'Prompt is already clear, well-scoped, and ready to use — kept unchanged.'
    );
    explanation = NO_CHANGE_MESSAGE;
  } else if (analysis.refinementDepth === 'clarification_needed') {
    outcomeKind = 'missing_information';
    improvedPrompt = original;
    for (const amb of analysis.importantAmbiguities.slice(0, 3)) {
      clarificationQuestions.push(
        isPureTamil && /missing|not included/i.test(amb)
          ? 'சுருக்க அல்லது செயலாக்க வேண்டிய மூல உரை / ஆவணம் வழங்கப்படவில்லை.'
          : amb
      );
    }
    keyChanges.push(
      isPureTamil
        ? 'வழங்கப்படாத உரை, தரவு அல்லது விவரங்களைக் கற்பனையாக உருவாக்காமல் உங்கள் prompt அப்படியே பாதுகாக்கப்பட்டது.'
        : 'Preserved your prompt without inventing missing source text, data, or conflicting choices.'
    );
    keyChanges.push(
      isPureTamil
        ? `விரிவுபடுத்துவதற்கு முன் தெளிவுபடுத்த வேண்டிய ${clarificationQuestions.length} முக்கிய விவரம் அடையாளம் காணப்பட்டது.`
        : `Identified ${clarificationQuestions.length} essential detail(s) to clarify before expanding.`
    );
    explanation = isPureTamil
      ? 'முக்கிய மூலத் தகவல் இல்லாததால் பாதுகாப்பாக விரிவுபடுத்த முடியவில்லை. எந்தத் தகவலும் கற்பனையாகச் சேர்க்கப்படவில்லை (வெளிப்புற AI அழைக்கப்படவில்லை).'
      : 'Clarification needed before safe expansion. No missing facts, source content, or assumptions were invented, and no AI model was called.';
  } else if (analysis.isUncertain && !tamilIntroParsed && !isEnglishIntroSafe) {
    improvedPrompt = original;
    isNoChange = true;
    outcomeKind = 'unable_to_refine';
    explanation = isPureTamil
      ? 'இந்த prompt-ன் நோக்கத்தை உள்ளூர் விதிகளால் உறுதியாகப் புரிந்து கொள்ள முடியவில்லை. தவறான மாற்றங்களைத் தவிர்க்க உங்கள் prompt மாற்றப்படாமல் பாதுகாக்கப்பட்டது (AI model அழைக்கப்படவில்லை).'
      : 'The local deterministic engine could not confidently improve this prompt without guessing your intent, so it was kept unchanged (no external AI model called).';
    keyChanges.push(
      isPureTamil
        ? 'துல்லியமற்ற ஊகத்தைத் தவிர்க்க மூல உரை அப்படியே வைக்கப்பட்டது.'
        : 'Kept original text verbatim instead of claiming an uncertain heuristic improvement.'
    );
  } else if (tamilIntroParsed?.safeToRewrite) {
    improvedPrompt = buildTamilIntroRefinement(tamilIntroParsed, analysis.primaryTask);
    keyChanges.push('தமிழ் கேள்விக்கு இயல்பான, சுருக்கமான மற்றும் எளிதில் புரியும் விளக்க அமைப்பு உருவாக்கப்பட்டது.');
    keyChanges.push('ஆங்கிலச் சொற்றொடர்கள் அல்லது தேவையற்ற கட்டுப்பாடுகள் எதுவும் சேர்க்கப்படவில்லை.');
    explanation =
      'உள்ளூர் அறிவு விதிகளின்படி (வெளிப்புற AI அழைக்கப்படாமல்) எளிய தமிழில் சீரமைக்கப்பட்டது. இது விதி-அடிப்படையிலான சீரமைப்பு மட்டுமே.';
  } else if (tamilIntroParsed && !tamilIntroParsed.safeToRewrite) {
    // Explicit output language, sentence/word count, or exclusion present — preserve verbatim!
    const guidance = getLanguageMatchedTaskGuidance(
      analysis.primaryTask,
      script,
      analysis.constraints,
      analysis.expectedOutput,
      original
    );
    improvedPrompt = guidance ? `${original}\n\n${guidance}` : original;
    keyChanges.push('உங்கள் மூலக் கேள்வி, கேட்ட வெளியீட்டு மொழி மற்றும் அளவுக் கட்டுப்பாடுகள் மாற்றப்படாமல் அப்படியே பாதுகாக்கப்பட்டன.');
    explanation =
      'வெளிப்படையான மொழி/அளவுக் கட்டுப்பாடுகள் உள்ளதால் மூலக் கேள்வி மாற்றப்படாமல் பாதுகாக்கப்பட்டு, அதற்குப் பொருத்தமான வழிகாட்டுதல் மட்டுமே சேர்க்கப்பட்டது (AI அழைக்கப்படவில்லை).';
  } else if (isTamilCreative) {
    improvedPrompt = buildTamilCreativeRefinement(original, analysis.constraints);
    keyChanges.push(
      analysis.constraints.length > 0
        ? `உங்கள் கதைத் தேவைகள் மற்றும் கட்டுப்பாடுகள் (${analysis.constraints.join(', ')}) மாற்றப்படாமல் பாதுகாக்கப்பட்டன.`
        : 'தமிழில் படைப்பாற்றல் எழுத்திற்கான தெளிவான, இயல்பான வழிமுறைகள் சேர்க்கப்பட்டன.'
    );
    keyChanges.push('“தமிழில்” என்பதை மொழிபெயர்ப்பு எனத் தவறாகக் கருதாமல் நேரடி எழுத்துப் பணியாகச் சீரமைக்கப்பட்டது.');
    explanation =
      'உங்கள் தமிழ் படைப்புக் கோரிக்கை ஆங்கிலச் சொற்றொடர்கள் இன்றி இயல்பான தமிழில் சீரமைக்கப்பட்டது (வெளிப்புற AI அழைக்கப்படவில்லை).';
  } else if (isTamilAppBuild) {
    improvedPrompt = buildTamilAppBuildRefinement(original, analysis);
    const domain = detectAppDomain(original);
    keyChanges.push('செயலி உருவாக்கத்திற்கான படிநிலை அமைப்பும் குறிப்பிடப்பட்ட பட்ஜெட்/துறைக் கட்டுப்பாடுகளும் பாதுகாக்கப்பட்டன.');
    if (domain !== 'general') {
      keyChanges.push('கோரப்பட்ட துறைக்கு மட்டுமே பொருத்தமான வழிகாட்டுதல் சேர்க்கப்பட்டது.');
    }
    explanation = `உள்ளூர் அறிவு v${kbVersion} மூலம் தமிழில் கட்டமைக்கப்பட்டது (வெளிப்புற AI அழைக்கப்படவில்லை; கட்டணம் இல்லை).`;
  } else if (isMixed && analysis.primaryTask === 'coding_debugging') {
    improvedPrompt = buildMixedCodingDebugRefinement(original, analysis.constraints);
    keyChanges.push('Technical terms, code மற்றும் names-ஐ English-லயே பாதுகாத்து, தமிழ் + English-ல் பிழைத்திருத்த வழிகாட்டுதல் சேர்க்கப்பட்டது.');
    if (analysis.constraints.length > 0) {
      keyChanges.push(`கட்டுப்பாடு பாதுகாக்கப்பட்டது: ${analysis.constraints.join(', ')}`);
    }
    explanation =
      'கலப்பு தமிழ்-ஆங்கில (Mixed Tamil & English) நடை மற்றும் அனைத்துத் தொழில்நுட்பச் சொற்களும் பாதுகாக்கப்பட்டு உள்ளூரில் சீரமைக்கப்பட்டது (AI அழைக்கப்படவில்லை).';
  } else if (isEnglishAppBuild) {
    improvedPrompt = buildEnglishCodingAppBuildRefinement(original, analysis);
    const domain = detectAppDomain(original);
    keyChanges.push(
      `Structured actionable app-build guidance tailored to the ${domain === 'agriculture_dairy' ? 'agriculture/dairy' : domain} domain.`
    );
    keyChanges.push('Preserved stated user, skill, and budget constraints without adding unrelated domain assumptions or unverified prices.');
    explanation = `Refined locally (${analysis.refinementDepth}) using Project 1 internal knowledge v${kbVersion}. No external AI model was called and no quota was used.`;
  } else if (!analysis.language.hasTamil && analysis.primaryTask === 'coding_debugging') {
    improvedPrompt = buildEnglishCodingDebugRefinement(original, analysis.constraints);
    keyChanges.push('Added targeted debugging steps while preserving all stated constraints.');
    explanation = `Refined locally (${analysis.refinementDepth}) for debugging. No external AI model was called and no quota was used.`;
  } else if (
    !analysis.language.hasTamil &&
    (analysis.primaryTask === 'learning_education' ||
      (analysis.primaryTask === 'spiritual_philosophical_cultural' && !isEnglishIntroSafe))
  ) {
    improvedPrompt = buildEnglishEducationRefinement(original, analysis.primaryTask);
    keyChanges.push(
      hasStrictLengthCap(original)
        ? 'Preserved the explicit sentence or word limit without adding conflicting expansion requirements.'
        : hasChildAudience(original)
          ? 'Tailored clarity guidance to the stated age/audience without adding unnecessary complexity.'
          : 'Added plain-language structure proportionate to the question.'
    );
    explanation = `Refined locally (${analysis.refinementDepth}) using Project 1 internal task guidance. No external AI model was called and no quota was used.`;
  } else if (analysis.refinementDepth === 'light') {
    if (
      isEnglishIntroSafe &&
      (analysis.primaryTask === 'general_informational' ||
        analysis.primaryTask === 'spiritual_philosophical_cultural')
    ) {
      improvedPrompt = buildEnglishIntroRefinement(original, analysis.primaryTask);
      keyChanges.push('Refined into a concise, ready-to-use introductory prompt without unnecessary scope expansion.');
      keyChanges.push('Avoided generic placeholders and fabricated assumptions.');
    } else {
      const guidance = getLanguageMatchedTaskGuidance(
        analysis.primaryTask,
        script,
        analysis.constraints,
        analysis.expectedOutput,
        original
      );
      improvedPrompt = guidance ? `${original}\n\n${guidance}` : original;
      keyChanges.push(
        isPureTamil
          ? `${TAMIL_TASK_LABELS[analysis.primaryTask]} பணிக்கு ஏற்ற சுருக்கமான தமிழ் வழிகாட்டுதல் சேர்க்கப்பட்டது.`
          : isMixed
            ? 'Prompt-ன் Tamil + English நடையை மாற்றாமல் சுருக்கமான வழிகாட்டுதல் சேர்க்கப்பட்டது.'
            : 'Applied light task-specific clarity guidance while keeping length proportionate.'
      );
    }
    explanation = isPureTamil
      ? 'உள்ளூர் விதிகளின்படி எளிய தமிழில் லேசாகச் சீரமைக்கப்பட்டது (வெளிப்புற AI அழைக்கப்படவில்லை).'
      : isMixed
        ? 'Mixed Tamil & English prompt-ஐ மாற்றாமல் உள்ளூரில் லேசாகச் சீரமைக்கப்பட்டது (AI அழைக்கப்படவில்லை).'
        : 'Light local refinement using Project 1 internal task guidance. No external AI model was called and no quota was used.';
  } else {
    // 'balanced' or 'detailed' — proportionate structure without generic placeholders
    const sections: string[] = [original];

    const meaningfulConstraints = analysis.constraints.filter(
      (c) => c.trim().length < original.trim().length * 0.85
    );
    if (meaningfulConstraints.length > 0 && (analysis.refinementDepth === 'detailed' || original.includes('\n'))) {
      const header = isPureTamil
        ? 'கீழ்க்கண்ட நிபந்தனைகளைப் பாதுகாக்கவும்:'
        : 'Preserve these requirements:';
      sections.push(`${header}\n${meaningfulConstraints.map((c) => `- ${c}`).join('\n')}`);
      keyChanges.push(
        isPureTamil
          ? `${meaningfulConstraints.length} வெளிப்படையான கட்டுப்பாடு(கள்) பாதுகாக்கப்பட்டன.`
          : `Highlighted ${meaningfulConstraints.length} explicit constraint(s) from your prompt.`
      );
    }

    const guidance = getLanguageMatchedTaskGuidance(
      analysis.primaryTask,
      script,
      analysis.constraints,
      analysis.expectedOutput,
      original
    );
    const primaryProfile = knowledgeSlice?.tasks[0];
    const formatHint =
      !isPureTamil && !isMixed && analysis.refinementDepth === 'detailed' && primaryProfile?.usefulOutputFormats[0]
        ? ` Suggested format: ${primaryProfile.usefulOutputFormats[0]}.`
        : '';

    if (guidance || formatHint) {
      sections.push(
        `${guidance ?? (isPureTamil ? 'இல்லாத தகவல்களை உருவாக்காமல் தெளிவாகப் பதிலளிக்கவும்.' : 'Respond clearly, note assumptions honestly, and do not invent missing facts.')}${formatHint}`.trim()
      );
    }

    if (analysis.refinementDepth === 'detailed' && primaryProfile?.id === 'coding_debugging') {
      sections.push(
        isPureTamil
          ? 'விளிம்பு நிலைகளையும் (edge cases) சரிபார்ப்புப் படிகளையும் சேர்க்கவும்; கூறப்படாத சார்புகளை உருவாக்க வேண்டாம்.'
          : 'Include clear edge-case handling and concrete verification checks without inventing unstated dependencies.'
      );
      keyChanges.push(
        isPureTamil
          ? 'தொழில்நுட்பத் தேவைகளுக்கு ஏற்ற கட்டமைப்பு சேர்க்கப்பட்டது.'
          : 'Added proportional engineering structure matching the prompt’s explicit technical constraints.'
      );
    } else if (
      analysis.refinementDepth === 'detailed' &&
      (detectedTasks.includes('business_strategy') || detectedTasks.includes('planning'))
    ) {
      sections.push(
        isPureTamil
          ? 'உறுதியான கட்டுப்பாடுகளையும் அனுமானங்களையும் தனித்தனியாகக் காட்டி, நடைமுறைக்கு ஏற்ற அடுத்த படிகளை வரிசைப்படுத்தவும்.'
          : 'Separate confirmed constraints from assumptions and list realistic phased next steps.'
      );
      keyChanges.push(
        isPureTamil
          ? 'திட்டமிடல் மற்றும் பட்ஜெட் கட்டுப்பாடுகளுக்கு ஏற்ற படிநிலை அமைப்பு சேர்க்கப்பட்டது.'
          : 'Added phased structure aligned with your stated planning/budget constraints.'
      );
    } else {
      keyChanges.push(
        isPureTamil
          ? `"${TAMIL_TASK_LABELS[analysis.primaryTask]}" சுயவிவரத்தின்படி சமச்சீரான வழிகாட்டுதல் சேர்க்கப்பட்டது.`
          : `Applied balanced guidance from "${primaryProfile?.name ?? 'General'}" task profile.`
      );
    }

    improvedPrompt = sections.join('\n\n');
    explanation = isPureTamil
      ? `உள்ளூர் அறிவு v${kbVersion} மூலம் தமிழில் கட்டமைக்கப்பட்டது (வெளிப்புற AI அழைக்கப்படவில்லை; கட்டணம் இல்லை).`
      : isMixed
        ? `Mixed Tamil & English prompt-ஐ பாதுகாத்து உள்ளூரில் கட்டமைக்கப்பட்டது (AI அழைக்கப்படவில்லை).`
        : `Refined locally (${analysis.refinementDepth}) using Project 1 internal knowledge v${kbVersion}. No external AI model was called and no quota was used.`;
  }

  if (!isNoChange && requestedOutputLang && isMixed) {
    keyChanges.push(
      `Requested output language preserved (${requestedOutputLang === 'ta' ? 'Tamil' : requestedOutputLang === 'en' ? 'English' : 'Tamil + English'}).`
    );
  }
  if (sensitiveDataWarnings.length > 0) {
    keyChanges.push(
      isPureTamil
        ? 'பாதுகாப்புக் கவனத்திற்காக முக்கியமான தகவல் இருப்பது சுட்டிக்காட்டப்பட்டது.'
        : 'Flagged potentially sensitive text so you can review it before pasting elsewhere.'
    );
  }

  const tokenEstimate = computeTokenEstimateSummary(original, improvedPrompt);
  const targetedAspects = isNoChange
    ? ['Intent preserved']
    : analysis.refinementDepth === 'clarification_needed'
      ? ['Ambiguity check', 'Non-fabrication']
      : ['Clarity', 'Scope control', ...(analysis.constraints.length > 0 ? ['Constraints'] : [])];

  const optionalMissing =
    isPureTamil && !(tamilIntroParsed?.safeToRewrite)
      ? (TAMIL_OPTIONAL_CONTEXT[analysis.primaryTask] ?? []).slice(0, 2)
      : isPureTamil
        ? []
        : analysis.contextAnalysis.helpfulOptional;

  return {
    improvedPrompt,
    explanation,
    keyChanges,
    missingInformation: optionalMissing,
    targetedAspects,
    strategy: selection.strategy,
    strategyReason: selection.reason,
    provenanceLabel: 'Local refinement — no AI model called.',
    sensitiveDataWarnings,
    tokenEstimate,
    scriptInfo: analysis.language,
    detectedTasks,
    refinementDepth: analysis.refinementDepth,
    refinementDepthReason: analysis.refinementDepthReason,
    knowledgeBaseVersion: kbVersion,
    isNoChange,
    isContradictory,
    outcomeKind,
    clarificationQuestions,
    contextBreakdown: analysis.contextAnalysis,
    detectionMethod: analysis.detectionMethod,
  };
}

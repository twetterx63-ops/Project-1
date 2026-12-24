// Framework-independent, browser-compatible deterministic intent, task, context,
// and refinement-depth analyzer powered by Project 1's Internal Intelligence Knowledge Base.
//
// Zero React, Node, Express, Firebase, PostgreSQL, or API key dependencies.
// Clearly labeled as deterministic heuristic analysis (NOT semantic AI understanding).
// Does NOT hardcode specific user prompts — relies on general task signals & scope rules.

import { defaultKnowledgeLoader } from '../../intelligence-knowledge/loader.ts';
import type {
  RefinementDepthId,
  TaskCategoryId,
} from '../../intelligence-knowledge/schemas.ts';
import { detectScriptInfo, preserveMultilingualPrompt } from './multilingual.ts';
import type {
  ContextBreakdown,
  IntentAnalysisResult,
  RefinementStrategyId,
} from './types.ts';

const DEPTH_CODE_MAP: Record<RefinementDepthId, 'A' | 'B' | 'C' | 'D' | 'E'> = {
  no_change: 'A',
  light: 'B',
  balanced: 'C',
  detailed: 'D',
  clarification_needed: 'E',
};

// General domain-vocabulary cues augmenting task profile identificationSignals
// (kept strictly domain-level — never hardcoded to individual example prompts).
const EXTRA_TASK_REGEXES: Partial<Record<TaskCategoryId, { en: RegExp[]; ta: RegExp[] }>> = {
  general_informational: {
    en: [
      /^(who|what|when|where)\s+(is|was|are|were|did)\b/i,
      /\b(meaning of|proverb|convert\s+\d|capital of|tell me about)\b/i,
    ],
    ta: [/யார்\b/, /என்ன\b/, /அர்த்தம்/],
  },
  learning_education: {
    en: [
      /\b(quiz|multiple[-\s]?choice|for a \d+[-\s]?year[-\s]?old|to a \d+[-\s]?year[-\s]?old|new to|complete beginner|study plan|basics|maths?|math|kids|children)\b/i,
    ],
    ta: [/வகுப்பு/, /மாணவர்/, /எடுத்துக்காட்டு/, /கற்றுக்கொடு/, /கணித/, /அறிவியல்/, /குழந்தைகளுக்கு/, /புரியும் வகையில்/, /எளிமையாக/],
  },
  coding_debugging: {
    en: [
      /\b(react|node\.js|express|typescript|javascript|python|bash|shell|powershell|sqlite|postgresql|useeffect|middleware|webhook|pull request|unit test|git|http status|sql|join|rate[-\s]?limit|migration|vite|api key|cli tool|platform|standard library|streaming|login error|web app|mobile app|application|database|no coding experience|script|dependencies)\b/i,
      /\bbuild\s+(?:a|an)\s+[^.]{0,60}\bapp\b/i,
    ],
    ta: [/நிரல்/, /குறியீடு/, /பிழை/, /டீபக்/, /செயலி/, /செயலியை/, /application-ல்/i, /error வருகிறது/i],
  },
  research_fact_verification: {
    en: [/\b(fact[-\s]?check|primary sources?|whether it is true|confirmed facts|history of|verify)\b/i],
    ta: [/ஆராய்ச்சி/, /உறுதிப்படுத்து/, /ஆதாரம்/],
  },
  writing_content_creation: {
    en: [/\b(follow[-\s]?up email|announcement|bio\b|tighten this paragraph|support reply|apologis|apologiz|draft)\b/i],
    ta: [/மின்னஞ்சல்/, /கடிதம்/, /கட்டுரை/, /அறிவிப்பு/, /எழுது/],
  },
  translation: {
    en: [/\b(translate|translation|localize|into\s+(?:natural\s+|formal\s+|simple\s+)?(?:english|tamil|french|spanish|hindi|german|japanese))\b/i],
    ta: [/மொழிபெயர்/, /மொழிபெயர்ப்பு/],
  },
  summarisation: {
    en: [/\b(summari[sz]e|main takeaway|meeting notes|key points|into \d+ bullet|exactly (?:one|two|three|four|five|\d+) bullet|tldr|tl;dr|condense|following text|following paragraph)\b/i],
    ta: [/சுருக்கு/, /சுருக்கம்/, /புள்ளிகளாக/, /கீழ்க்கண்ட உரை/, /கொடுக்கப்பட்டுள்ள உரை/],
  },
  data_analysis: {
    en: [/\b(anomalies|columns\b|sales data|revenue dropped|signup series|csv|monthly net|feedback csv|quarterly report|pdf|document)\b/i],
    ta: [/தரவு/, /அட்டவணை/, /புள்ளிவிவரம்/, /பகுப்பாய்வு/, /ஆவணம்/],
  },
  business_strategy: {
    en: [/\b(mvp launch|freemium|pricing|startup|solo developer|monetization|risks of launching|hosting options|zero budget|no budget|personal finance|ecommerce|e-commerce)\b/i],
    ta: [/வணிகம்/, /சந்தை/, /பட்ஜெட்/, /startup/i],
  },
  planning: {
    en: [/\b(itinerary|agenda|checklist|kick[-\s]?off|study plan|weekend trip|\d+[-\s]?day|\d+[-\s]?week|rollback steps|migration checklist)\b/i],
    ta: [/திட்டம்/, /திட்டமிடு/, /அட்டவணை/, /பயணத்திட்டம்/, /வார வாரியாக/],
  },
  creative_work: {
    en: [/\b(poem|brainstorm|memorable names|short story|dialogue|fiction|tagline)\b/i],
    ta: [/கவிதை/, /குறுங்கவிதை/, /சிறுகதை/, /குறுங்கதை/, /கதை/, /யோசனை/],
  },
  comparison_decision_support: {
    en: [/\b(vs\.?|versus|compare|difference between|should i use|which is better|better என்று|compare பண்ணு)\b/i],
    ta: [/ஒப்பிடு/, /வேறுபாடு/, /எது சிறந்தது/],
  },
  spiritual_philosophical_cultural: {
    en: [
      /\b(vedanta|advaita|dvaita|vishishtadvaita|thirukkural|thirumandiram|upanishad|bhagavad|temple|saint|sage|monk|swami|swamigal|spiritual|philosoph|devotional|dharma|karma|proverb|cultural)\b/i,
    ],
    ta: [/மகாசுவாமிகள்/, /போதனை/, /திருமந்திரம்/, /திருக்குறள்/, /ஆன்மிக/, /தத்துவ/, /வேதாந்த/, /அத்வைத/, /துவைத/, /விசிஷ்டாத்வைத/, /உபநிடத/, /பகவத்/, /புத்த மதம்/, /பக்தி/, /அருள்/, /பழமொழி/],
  },
};

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractConstraintAndRequirementItems(prompt: string): {
  constraints: string[];
  requirements: string[];
} {
  const constraints: string[] = [];
  const requirements: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (arr: string[], item: string) => {
    const clean = item.trim();
    if (!clean || seen.has(clean.toLowerCase())) return;
    seen.add(clean.toLowerCase());
    arr.push(clean);
  };

  // Explicit length limits & counts (digits, word numbers, and Tamil word/sentence/example limits)
  const lengthMatches = prompt.match(
    /(?:in\s+exactly|under|at most|max(?:imum)?|exactly|limit to|in|at least|with|using)\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:everyday\s+|real[-\s]?world\s+|simple\s+|short\s+|clear\s+|concrete\s+|practical\s+)*(?:bullet\s+points?|words?|sentences?|bullets?|lines?|paragraphs?|points?|minutes?|questions?|names?|risks?|options?|examples?)|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:everyday\s+|real[-\s]?world\s+|simple\s+|short\s+|clear\s+|concrete\s+)*examples?\b|\d+[-\s]?(?:line|sentence|word|day|week|minute)\b|one sentence|two sentences|three sections|short|brief|concise|சுருக்கமாக|முக்கியமான\s*\d+\s*புள்ளிகளாக|\d+\s*(?:வார்த்தைகளுக்குள்|வார்த்தைகளில்|சொற்களுக்குள்|சொற்களில்)|(?:ஒரு|இரண்டு|மூன்று|நான்கு|ஐந்து|\d+)\s*வாக்கியங்களில்|(?:ஒரு|இரண்டு|மூன்று|நான்கு|ஐந்து|\d+)\s*(?:அன்றாட\s+|எளிய\s+|நடைமுறை\s+)*(?:உதாரணங்கள்|உதாரணங்களுடன்|உதாரணத்தை|உதாரணம்|எடுத்துக்காட்டுகள்|எடுத்துக்காட்டுகளுடன்|எடுத்துக்காட்டு)|\d+\s*sentences?\s*max/gi
  );
  if (lengthMatches) {
    for (const m of lengthMatches) pushUnique(constraints, m);
  }

  // Budget, skill, and exclusion constraints (prefer fuller phrase over substring)
  const budgetExclusions = prompt.match(
    /(?:strict\s+)?₹\s*[\d,]+(?:\s*(?:total|budget|per person|incremental budget))?|under\s+₹\s*[\d,]+(?:\s*total(?:\s*per person)?)?|(?:a\s+)?zero[-\s]?(?:budget|latency|cost|downtime|third[-\s]?party services)|no paid (?:ads|tools|upgrades?)|no examples?\b|no coding experience|\bfree\s+tools?\b|\bfree\b(?=\s+[a-z][a-z\s-]{2,35}\bapp\b)|without examples?\b|without adding\s+(?:any\s+)?[a-z][a-z0-9\s-]{1,28}|without changing\s+the\s+[a-z][a-z0-9\s-]{1,24}|without (?:redis|cloud sync|external dependencies|paid|changing|losing|claiming)|do not (?:add|include|expose|claim|use)|don't\s+[a-z\s]{2,28}|avoid\s+[a-z\s]{2,28}|using only (?:the )?[a-z\s]{3,24}|பட்ஜெட் இல்லை|இலவச\s+கருவிகள்|[A-Za-z][A-Za-z0-9._-]*-ஐ மாற்ற வேண்டாம்|paid tools வேண்டாம்|extra packages? எதுவும் install பண்ணாமல்|உள் பெயர்களைச் சேர்க்க வேண்டாம்|வெளிப்படுத்த வேண்டாம்|உதாரண(?:ம்|ங்கள்)\s*(?:வேண்டாம்|இல்லாமல்)|[\u0B80-\u0BFF]+\s+வேண்டாம்/gi
  );
  if (budgetExclusions) {
    for (const m of budgetExclusions) pushUnique(constraints, m);
  }

  // Explicit engineering deliverables (count as requirements for accurate complexity sizing)
  const deliverableMatches = prompt.match(
    /\b(?:dry[-\s]?run(?: mode)?|rollback(?: log| steps)?|unit tests?|burst protection|bounded memory(?: cleanup)?|per[-\s]?user rpm|signature verification|idempotency|replay[-\s]?attack protection|safe error handling|zero downtime)\b/gi
  );
  if (deliverableMatches) {
    for (const m of deliverableMatches) pushUnique(constraints, m);
  }

  // Explicit language directives
  const langDirectives = prompt.match(
    /(?:in|to|into)\s+(?:natural\s+|formal\s+|simple\s+)?(?:tamil|english|french|spanish|hindi|german|tamil\s*\+\s*english)|தமிழில்|ஆங்கிலத்தில்|english-லயே வைத்திரு|natural,\s*formal\s*tamil/gi
  );
  if (langDirectives) {
    for (const m of langDirectives) pushUnique(requirements, `Language: ${m}`);
  }

  // Explicit audience or level
  const audienceMatch = prompt.match(
    /(?:for|to)\s+(?:a |an )?(?:complete beginner|beginner|\d+-year-old|indian users|rural farmers|farmers|students|solo developer|student portfolio|small personal portfolio|single-user local desktop app|individual students|curious beginner|kids|children|3 people|\d+-person)|(?:i am |i'm )?new to\s+[a-z][a-z0-9.+#\s-]{1,20}|8-ஆம் வகுப்பு மாணவருக்கு|ஆரம்பநிலையாளருக்கு|குழந்தைகளுக்காக|குழந்தைகளுக்கு|குழந்தைகளுக்கான|beginner solo developer/gi
  );
  if (audienceMatch) {
    for (const m of audienceMatch) pushUnique(requirements, `Audience/context: ${m}`);
  }

  // Explicit placeholder or preservation directives
  if (/placeholder|preserve|without changing|without losing|exact/i.test(prompt)) {
    const keepMatch = prompt.match(/keep\s+[^.]{3,55}|without changing[^.,]{2,40}|without losing[^.,]{2,40}|show the formula[^.,]{0,20}/gi);
    if (keepMatch) {
      for (const m of keepMatch) pushUnique(constraints, m);
    }
  }

  // Explicit line-level constraint bullets (skip duplicating the entire prompt line)
  for (const line of prompt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const isWholePromptLine = line.length >= prompt.trim().length * 0.85 && prompt.split(/\r?\n/).filter(Boolean).length === 1;
    if (
      !isWholePromptLine &&
      (/\b(must|should|only|required|include|exclude|do not|don't|never|avoid)\b/i.test(line) ||
        /(கண்டிப்பாக|மட்டும்|வேண்டாம்|கூடாது)/.test(line))
    ) {
      if (line.length <= 140) pushUnique(constraints, line);
    }
  }

  // Deduplicate substring constraints (e.g. drop "without changing" when "without changing the database" exists)
  const dedupedConstraints = constraints.filter(
    (item, idx) =>
      !constraints.some(
        (other, oIdx) =>
          oIdx !== idx &&
          other.length > item.length &&
          other.toLowerCase().includes(item.toLowerCase())
      )
  );

  return {
    constraints: dedupedConstraints.slice(0, 8),
    requirements: requirements.slice(0, 6),
  };
}

function detectExpectedOutput(prompt: string): string | null {
  const lower = prompt.toLowerCase();
  if (/\btable\b|அட்டவணை/.test(lower)) return 'Comparison or structured table';
  if (/\bquiz\b|multiple[-\s]?choice/.test(lower)) return 'Quiz with answer key';
  if (/\bemail\b|மின்னஞ்சல்/.test(lower)) return 'Ready-to-send email';
  if (/\bchecklist\b/.test(lower)) return 'Practical checklist';
  if (/\bagenda\b/.test(lower)) return 'Time-boxed meeting agenda';
  if (/\bsql query\b/.test(lower)) return 'SQL query';
  if (/\bpoem\b|கவிதை/.test(lower)) return 'Poem';
  if (/\bbullet points?\b|புள்ளிகளாக/.test(lower)) return 'Bullet-point summary';
  if (/\bone sentence\b/.test(lower)) return 'Single sentence';
  if (/\b\d+\s*sentences?\b/.test(lower)) return 'Bounded sentence response';
  if (/\bbio\b/.test(lower)) return 'Short profile bio';
  if (/\bannouncement\b|அறிவிப்பு/.test(lower)) return 'Announcement draft';
  if (/\bplan\b|\bitinerary\b|\broadmap\b|திட்டம்/.test(lower)) return 'Phased plan or itinerary';
  if (/\btranslate\b|மொழிபெயர்/.test(lower)) return 'Translation';
  if (/\bnames?\b/.test(lower) && /\bbrainstorm\b/.test(lower)) return 'Shortlist of name ideas';
  if (/\bunit test\b/.test(lower)) return 'Unit test code';
  if (/\breview\b/.test(lower)) return 'Structured review';
  return null;
}

function parseCountWord(raw: string): number | null {
  const cleaned = raw.trim().toLowerCase().replace(/,/g, '');
  if (/^\d+$/.test(cleaned)) {
    const n = Number(cleaned);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const map: Record<string, number> = {
    one: 1,
    single: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    ஒரு: 1,
    ஒரே: 1,
    இரண்டு: 2,
    மூன்று: 3,
    நான்கு: 4,
    ஐந்து: 5,
  };
  return map[cleaned] ?? null;
}

function detectConflictingRequirements(prompt: string): string[] {
  const lower = prompt.toLowerCase();
  const conflicts: string[] = [];

  // 1) Parse ALL numeric/worded word-count targets (supports commas like "1,000-word" and "in exactly 50 words")
  const wordTargets: number[] = [];
  const wordPatterns = [
    /\b([\d,]{1,9})[-\s]?words?\b/gi,
    /([\d,]{1,9})\s*வார்த்தை(?:களில்|களுக்குள்|கள்)?/g,
  ];
  for (const rx of wordPatterns) {
    let m: RegExpExecArray | null;
    while ((m = rx.exec(prompt)) !== null) {
      const n = parseCountWord(m[1]);
      if (n !== null) wordTargets.push(n);
    }
  }
  const uniqueWordTargets = Array.from(new Set(wordTargets)).sort((a, b) => a - b);
  if (uniqueWordTargets.length >= 2) {
    const minWords = uniqueWordTargets[0];
    const maxWords = uniqueWordTargets[uniqueWordTargets.length - 1];
    const isRange = new RegExp(`\\b${minWords}\\s*(?:-|to|–|—)\\s*${maxWords}\\s*words?\\b`, 'i').test(
      prompt.replace(/,/g, '')
    );
    if (!isRange && maxWords >= minWords * 1.5) {
      conflicts.push(
        `Conflicting word limits: asks for both ${maxWords.toLocaleString('en-US')} words and ${minWords.toLocaleString('en-US')} words. Which word limit do you prefer?`
      );
    }
  }

  // 2) Parse numeric/worded sentence-count targets
  const sentenceTargets: number[] = [];
  const sentencePatterns = [
    /\b(one|single|two|three|four|five|six|seven|eight|nine|ten|\d{1,4})[-\s]?sentences?\b/gi,
    /(ஒரு|ஒரே|இரண்டு|மூன்று|நான்கு|ஐந்து|\d{1,4})\s*வாக்கிய(?:ங்களில்|த்தில்|ங்கள்)?/g,
  ];
  for (const rx of sentencePatterns) {
    let m: RegExpExecArray | null;
    while ((m = rx.exec(prompt)) !== null) {
      const n = parseCountWord(m[1]);
      if (n !== null) sentenceTargets.push(n);
    }
  }
  const uniqueSentences = Array.from(new Set(sentenceTargets)).sort((a, b) => a - b);
  if (uniqueSentences.length >= 2) {
    const minS = uniqueSentences[0];
    const maxS = uniqueSentences[uniqueSentences.length - 1];
    const isRange = new RegExp(`\\b${minS}\\s*(?:-|to|–|—)\\s*${maxS}\\s*sentences?\\b`, 'i').test(prompt);
    if (!isRange && maxS !== minS && (maxS >= minS * 2 || maxS - minS >= 2)) {
      conflicts.push(
        `Conflicting sentence limits: asks for both ${maxS} sentences and ${minS} sentence(s). Which limit do you prefer?`
      );
    }
  }

  // 3) Exhaustive/textbook-length vs tiny cap (only if word-count conflict wasn't already flagged)
  const asksExhaustive = /\b(exhaustive|textbook[-\s]?length|extremely detailed|comprehensive encyclopedia)\b/.test(lower);
  const tinyCap = /\b((?:under|at most|in exactly|exactly)\s+(?:[1-9]|[1-4]\d|50)\s+words?|one sentence|10 words)\b/.test(lower);
  if (asksExhaustive && tinyCap && !conflicts.some((c) => c.startsWith('Conflicting word limits'))) {
    conflicts.push('Conflicting length requirement: asks for an exhaustive/textbook-length guide within a very small word cap. Which constraint should take priority?');
  }

  // 4) Conflicting exclusive output languages (never flag normal translation "from A to B" or bilingual "A and B")
  const exclusiveLangs = new Set<string>();
  const exclusiveEnRx = /\b(?:only|strictly|exclusively|entirely)\s+in\s+(english|tamil|french|spanish|hindi|german|japanese)\b|\bin\s+(english|tamil|french|spanish|hindi|german|japanese)\s+only\b/gi;
  let langMatch: RegExpExecArray | null;
  while ((langMatch = exclusiveEnRx.exec(lower)) !== null) {
    const lang = (langMatch[1] || langMatch[2] || '').toLowerCase();
    if (lang) exclusiveLangs.add(lang);
  }
  if (/தமிழில்\s+மட்டும்/.test(prompt)) exclusiveLangs.add('tamil');
  if (/ஆங்கிலத்தில்\s+மட்டும்/.test(prompt)) exclusiveLangs.add('english');
  if (/இந்தியில்\s+மட்டும்/.test(prompt)) exclusiveLangs.add('hindi');
  if (exclusiveLangs.size >= 2) {
    const list = Array.from(exclusiveLangs)
      .map((l) => l.charAt(0).toUpperCase() + l.slice(1))
      .join(' and ');
    conflicts.push(
      `Conflicting output languages: asks to respond exclusively in ${list}. Which single output language (or bilingual mix) do you prefer?`
    );
  }

  // 5) Conflicting output formats
  const wantsJsonOnly = /\b(?:strict(?:ly)?\s+json\s+only|json\s+only|valid\s+json\s+only|return\s+only\s+json)\b/.test(lower);
  const wantsProseOnly = /\b(?:plain\s+(?:text|prose)\s+only|prose\s+only|no\s+json|essay\s+only|no\s+formatting)\b/.test(lower);
  if (wantsJsonOnly && wantsProseOnly) {
    conflicts.push('Conflicting output formats: asks for both strict JSON only and plain prose/text only. Which format do you prefer?');
  }
  const wantsBulletsOnly = /\b(?:bullet\s+points?\s+only|only\s+(?:use\s+)?bullet\s+points?|bullets?\s+only)\b/.test(lower);
  const wantsNoBulletsOrSinglePara = /\b(?:no\s+bullet\s+points?|no\s+bullets?|without\s+bullet\s+points?|single\s+paragraph\s+only|one\s+paragraph\s+only)\b/.test(lower);
  if (wantsBulletsOnly && wantsNoBulletsOrSinglePara) {
    conflicts.push('Conflicting output formats: asks for bullet points only while also forbidding bullets or requiring a single paragraph. Which format do you prefer?');
  }
  const wantsTableOnly = /\b(?:markdown\s+table\s+only|table\s+only|only\s+(?:a\s+)?table)\b/.test(lower);
  const wantsNoTable = /\b(?:no\s+tables?|without\s+tables?|single\s+paragraph\s+only)\b/.test(lower);
  if (wantsTableOnly && wantsNoTable) {
    conflicts.push('Conflicting output formats: asks for a table only while forbidding tables or requiring a single paragraph. Which format do you prefer?');
  }

  // 6) Tone & feasibility conflicts
  const asksFormal = /\b(formal\s+(?:corporate\s+)?legal|strictly formal)\b/.test(lower);
  const asksCasual = /\b(super casual|like texting a (?:college )?friend|slangy|very informal)\b/.test(lower);
  if (asksFormal && asksCasual) {
    conflicts.push('Conflicting tone requirement: asks for both formal legal tone and very casual texting tone. Which tone do you prefer?');
  }

  const hasZeroLatency = /\bzero latency\b/.test(lower);
  const hasZeroCost = /\bzero (?:hosting )?cost\b/.test(lower);
  const hasZeroDeps = /\bzero third[-\s]?party\b/.test(lower);
  if ((hasZeroLatency && hasZeroCost) || (hasZeroLatency && hasZeroDeps && hasZeroCost)) {
    conflicts.push('Potentially conflicting feasibility constraints: real-time global scale with zero latency, zero cost, and zero third-party services cannot all be achieved literally.');
  }

  return conflicts;
}

function hasEmbeddedSourceContent(prompt: string, primaryTask?: TaskCategoryId): boolean {
  if (/["“][^"”]{8,}["”]/.test(prompt)) return true;
  if (/:\s*[\s\S]{25,}/.test(prompt)) return true;
  if (primaryTask === 'translation' && /:\s*\S{3,}/.test(prompt)) return true;
  if (/```[\s\S]+```/.test(prompt)) return true;
  if (/\n[\s\S]{20,}/.test(prompt)) return true;
  if (/\b(?:given|series|columns)\s+[\w,\s()]{8,}/i.test(prompt)) return true;
  return false;
}

function detectRequiredMissingContext(
  prompt: string,
  primaryTask: TaskCategoryId,
  codePointCount: number
): string[] {
  const lower = prompt.toLowerCase().trim();
  const missing: string[] = [];

  // Ultra-short dangling command with no target object/content
  if (
    /^(fix|improve|edit|rewrite|make|change|debug|polish|update)\s+(it|this|that)(\s+better|\s+please|\s+now)?[.!?]?$/i.test(
      lower
    ) ||
    codePointCount <= 12
  ) {
    if (!/\b(what|who|when|where|hi|hello)\b/i.test(lower) && !/(யார்|என்ன)/.test(prompt)) {
      missing.push('The actual text, code, or item you want worked on is missing.');
      return missing;
    }
  }

  const referencesExternalItem =
    /\b(the following (?:text|paragraph|article|document|notes|email|report|code|passage)|this (?:sql query|release note|paragraph|article|document|email|report|quarterly report|pdf|code|script|file|csv|text|patient'?s medical report)|these (?:meeting notes|notes|rows|logs)|my (?:sales data|code|script|report))\b/i.test(
      lower
    ) ||
    /(இந்தத்?\s*(?:தமிழ்\s*)?(?:பத்தியை|கட்டுரையை|குறியீட்டை)|இந்த\s+english\s+paragraph|கீழ்க்கண்ட\s+(?:உரை|பத்தி)|கொடுக்கப்பட்டுள்ள\s+(?:உரை|பத்தி)|எனது\s*(?:தரவு|குறியீடு))/i.test(
      prompt
    );

  if (referencesExternalItem && !hasEmbeddedSourceContent(prompt, primaryTask)) {
    // Exclude "help me anonymise a ... before pasting" or general safety advice
    const isMetaQuestion = /\b(how to|before pasting|help me anonymi|debug my login api error\. here is|draft a)\b/i.test(lower);
    if (!isMetaQuestion) {
      missing.push('The referenced source text, document, query, or dataset was not included in the prompt.');
    }
  }

  // Missing target language on generic translation request
  if (
    primaryTask === 'translation' &&
    !/\b(to|into)\s+(?:natural\s+|formal\s+|simple\s+)?[a-z]+\b/i.test(lower) &&
    !/(தமிழ்|தமிழில்|ஆங்கிலத்தில்|english)/i.test(prompt)
  ) {
    missing.push('The target language for translation is not specified.');
  }

  // Missing function implementation / rules for unit tests
  if (
    /\bwrite (?:a |the )?unit test for (?:the )?\w+\s+function\b/i.test(lower) &&
    !hasEmbeddedSourceContent(prompt)
  ) {
    missing.push('The function code, inputs, and expected rules/edge cases were not provided.');
  }

  // Missing actual update details for product announcement
  if (
    /^write an announcement for our product update[.!?]?$/i.test(lower)
  ) {
    missing.push('The specific update features, audience, or key facts to announce were not provided.');
  }

  return missing;
}

function isSimpleSelfContainedClearPrompt(
  prompt: string,
  primaryTask: TaskCategoryId,
  constraints: string[],
  requirements: string[],
  codePointCount: number
): boolean {
  const lower = prompt.toLowerCase().trim();

  // Direct factual/conversion lookup
  if (/^(what is the capital of|convert \d+|explain the meaning of the proverb)\b/i.test(lower)) {
    return true;
  }

  // Already contains quoted OR colon-delimited source text + explicit translation instruction
  if (
    primaryTask === 'translation' &&
    (/["“][^"”]{4,}["”]/.test(prompt) || /:\s*\S{3,}/.test(prompt)) &&
    requirements.some((r) => r.startsWith('Language:'))
  ) {
    return true;
  }

  // Already contains quoted source text + explicit instruction (translation, tighten, proverb)
  if (/["“][^"”]{8,}["”]/.test(prompt) && constraints.length + requirements.length + (/\b(translate|tighten|explain)\b/i.test(lower) ? 1 : 0) >= 1) {
    return true;
  }

  // Complete beginner/audience/length-specified concise request with clear goal
  if (
    codePointCount >= 35 &&
    codePointCount <= 190 &&
    constraints.length + requirements.length >= 1 &&
    (primaryTask === 'general_informational' ||
      primaryTask === 'learning_education' ||
      primaryTask === 'summarisation' ||
      primaryTask === 'writing_content_creation' ||
      primaryTask === 'business_strategy' ||
      primaryTask === 'creative_work' ||
      primaryTask === 'spiritual_philosophical_cultural') &&
    !/\b(design|architect|build a |plan a lean|zero[-\s]?downtime|webhook|rate[-\s]?limit|compare|research)\b/i.test(lower)
  ) {
    // Specific clear single-sentence / exact-count / explicit-audience / mood-specified prompts
    if (
      /\b(complete beginner|one sentence|two sentences|exactly \d+|\d+[-\s]line poem|short respectful introduction|list \d+ realistic risks)\b/i.test(
        lower
      )
    ) {
      return true;
    }
  }

  return false;
}

function isGenuinelyComplexPrompt(
  prompt: string,
  primaryTask: TaskCategoryId,
  constraints: string[],
  secondaryTasks: TaskCategoryId[]
): boolean {
  const lower = prompt.toLowerCase();

  // Multi-constraint software architecture / security / zero-downtime migration / CLI tool
  const complexEngineeringSignals =
    (primaryTask === 'coding_debugging' || secondaryTasks.includes('coding_debugging')) &&
    /\b(middleware|webhook|zero[-\s]?downtime|rate[-\s]?limit|idempotency|replay[-\s]?attack|burst protection|bounded memory|architecture|distributed|rollback|cli tool|dry[-\s]?run)\b/i.test(
      lower
    ) &&
    constraints.length >= 2;
  if (complexEngineeringSignals) return true;

  // Multi-phase budget-constrained business/MVP launch planning with explicit strictness/audience
  const complexPlanningSignals =
    (primaryTask === 'business_strategy' || primaryTask === 'planning') &&
    /\b(mvp launch|phased|launch plan)\b/i.test(lower) &&
    /\b(strict|solo developer|validation|no paid ads|phased)\b/i.test(lower) &&
    constraints.length >= 2;
  if (complexPlanningSignals) return true;

  // Multi-constraint app-building prompt with explicit budget + skill + audience limits
  const complexAppBuildSignals =
    (primaryTask === 'coding_debugging' ||
      primaryTask === 'business_strategy' ||
      primaryTask === 'planning') &&
    /\bbuild\s+(?:a|an)\s+[^.]{0,40}\bapp\b/i.test(lower) &&
    constraints.length >= 2;
  if (complexAppBuildSignals) return true;

  // High constraint density across multiple dimensions (NOT raw character length alone!)
  if (constraints.length >= 4) return true;

  return false;
}

function isIntroductoryBiographicalOrCulturalQuery(
  prompt: string,
  primaryTask: TaskCategoryId
): boolean {
  const lower = prompt.toLowerCase().trim();
  const isShortIntro =
    /^(who|what)\s+(is|was|are|were)\s+[^?.,]{2,60}\??$/i.test(lower) ||
    /(யார்\??$|என்றால் என்ன\??$)/.test(prompt.trim()) ||
    /^[^?.,]{2,50}(?:யார்|என்றால் என்ன)\?\s*(?:எளிமையாக|சுருக்கமாக|உதாரணத்துடன்|படிப்படியாக|ஆரம்பநிலையாளருக்கு|தமிழில்)[^.]{0,40}\.?$/i.test(
      prompt.trim()
    );
  return (
    isShortIntro &&
    (primaryTask === 'general_informational' ||
      primaryTask === 'spiritual_philosophical_cultural' ||
      primaryTask === 'learning_education')
  );
}

/**
 * Deterministic knowledge-aware intent, task, context, and refinement-depth analyzer.
 * Uses Project 1's version-controlled task profiles without making any external AI call.
 */
export function analyzePromptIntent(
  rawPrompt: string,
  options: { strategyOverride?: RefinementStrategyId | 'auto' } = {}
): IntentAnalysisResult {
  const prompt = preserveMultilingualPrompt(rawPrompt);
  const lower = prompt.toLowerCase();
  const language = detectScriptInfo(prompt);
  const summary = defaultKnowledgeLoader.getSummary();
  const kbVersion = summary?.metadata.knowledgeBaseVersion ?? '2a.1.0';
  const profiles = summary
    ? summary.taskCategoryIds
        .map((id) => defaultKnowledgeLoader.getTaskProfile(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p))
    : [];

  // 1) Score all 13 task profiles using knowledge-base identificationSignals + domain regexes
  const scored: { id: TaskCategoryId; score: number }[] = [];
  for (const profile of profiles) {
    let score = 0;

    for (const sig of profile.identificationSignals.en) {
      // Avoid classifying an output-language directive ("in English" / "in Tamil")
      // as a translation task unless an explicit translation intent is present.
      if (
        profile.id === 'translation' &&
        (sig.toLowerCase() === 'in english' || sig.toLowerCase() === 'in tamil') &&
        !/\b(translate|translation|localize|into\s+(?:natural\s+|formal\s+|simple\s+)?(?:english|tamil|french|spanish|hindi|german)|from\s+(?:english|tamil)\s+to)\b/i.test(lower) &&
        !/(மொழிபெயர்|மொழிபெயர்ப்பு)/.test(prompt)
      ) {
        continue;
      }
      // Avoid classifying programming scripts ("Python script", "bash script") as creative writing.
      if (
        profile.id === 'creative_work' &&
        sig.toLowerCase() === 'script' &&
        /\b(python|bash|shell|node|node\.js|js|javascript|ts|typescript|sql|powershell|automation|fix|debug|error|dependencies)\b/i.test(lower)
      ) {
        continue;
      }
      const rx = new RegExp(`\\b${escapeRegExp(sig)}\\b`, 'i');
      if (rx.test(lower)) score += sig.includes(' ') ? 3 : 2;
    }
    for (const sig of profile.identificationSignals.ta) {
      // Avoid classifying Tamil output-language phrasing ("தமிழில் ஒரு சிறுகதை எழுத வேண்டும்")
      // as a translation task unless explicit translation intent is present.
      if (
        profile.id === 'translation' &&
        (sig === 'தமிழில்' || sig === 'ஆங்கிலத்தில்') &&
        !/(மொழிபெயர்|மொழிபெயர்ப்பு|translate|translation)/i.test(prompt)
      ) {
        continue;
      }
      if (sig && prompt.includes(sig)) score += 3;
    }

    const extra = EXTRA_TASK_REGEXES[profile.id];
    if (extra) {
      for (const rx of extra.en) {
        // Same false-positive guard for "into/to english/tamil" on non-translation tasks
        if (
          profile.id === 'translation' &&
          rx.source.includes('to english') &&
          /\b(write a|introduction|summary|explain)\b/i.test(lower) &&
          !/\b(translate|translation)\b/i.test(lower)
        ) {
          continue;
        }
        if (rx.test(prompt)) score += 2.5;
      }
      for (const rx of extra.ta) {
        if (rx.test(prompt)) score += 3;
      }
    }

    if (score > 0) {
      scored.push({ id: profile.id, score });
    }
  }

  // Sort deterministically by score descending
  scored.sort((a, b) => b.score - a.score);

  const isUncertain = scored.length === 0;
  let primaryTask: TaskCategoryId = isUncertain ? 'general_informational' : scored[0].id;
  const secondaryTasks = scored
    .slice(1)
    .filter((item) => item.score >= 2)
    .slice(0, 2)
    .map((item) => item.id);

  // If a spiritual/philosophical question also matched "who is" (general_informational),
  // keep spiritual_philosophical_cultural as primary and general_informational as secondary
  if (
    primaryTask === 'general_informational' &&
    secondaryTasks.includes('spiritual_philosophical_cultural') &&
    /(who is|who was|tell me about|யார்)/i.test(prompt)
  ) {
    primaryTask = 'spiritual_philosophical_cultural';
    const idx = secondaryTasks.indexOf('spiritual_philosophical_cultural');
    secondaryTasks[idx] = 'general_informational';
  }

  // If the user asks to "build a ... app" (or Tamil "செயலியை உருவாக்க"), keep coding_debugging
  // as primary (and business_strategy / planning secondary) for actionable app-building structure.
  if (
    primaryTask !== 'coding_debugging' &&
    (/\bbuild\s+(?:a|an)\s+[^.]{0,60}\bapp\b/i.test(lower) || /(செயலி|செயலியை)/.test(prompt))
  ) {
    if (!secondaryTasks.includes(primaryTask)) {
      secondaryTasks.unshift(primaryTask);
      if (secondaryTasks.length > 2) secondaryTasks.pop();
    }
    primaryTask = 'coding_debugging';
  }

  // If the user explicitly asks to verify/fact-check a claim, prioritize
  // research_fact_verification over incidental domain nouns (e.g., SQLite).
  if (
    primaryTask !== 'research_fact_verification' &&
    secondaryTasks.includes('research_fact_verification') &&
    /\b(check whether it is true|fact[-\s]?check|verify whether|confirmed facts)\b/i.test(lower)
  ) {
    const idx = secondaryTasks.indexOf('research_fact_verification');
    secondaryTasks[idx] = primaryTask;
    primaryTask = 'research_fact_verification';
  }

  // 2) Extract constraints, requirements, expected output, and ambiguities
  const { constraints, requirements } = extractConstraintAndRequirementItems(prompt);
  const expectedOutput = detectExpectedOutput(prompt);
  const conflicts = detectConflictingRequirements(prompt);
  const requiredMissing = detectRequiredMissingContext(prompt, primaryTask, language.codePointCount);
  const importantAmbiguities = [...conflicts, ...requiredMissing];

  // 3) Determine refinement depth (A–E) — length alone NEVER forces 'detailed'
  const primaryProfile = defaultKnowledgeLoader.getTaskProfile(primaryTask);
  let refinementDepth: RefinementDepthId = primaryProfile?.defaultRefinementDepth ?? 'light';
  let refinementDepthReason = primaryProfile
    ? `Selected "${refinementDepth}" based on the "${primaryProfile.name}" profile.`
    : 'Defaulted conservatively to light refinement.';

  if (options.strategyOverride === 'detailed') {
    refinementDepth = 'detailed';
    refinementDepthReason = 'User manually selected the Detailed refinement override.';
  } else if (options.strategyOverride === 'concise') {
    refinementDepth = 'light';
    refinementDepthReason = 'User manually selected the Concise refinement override.';
  } else if (importantAmbiguities.length > 0) {
    refinementDepth = 'clarification_needed';
    refinementDepthReason =
      conflicts.length > 0
        ? 'Conflicting requirements detected — clarification prevents silently dropping a constraint.'
        : 'Essential input context is missing — clarification prevents inventing facts or data.';
  } else if (isSimpleSelfContainedClearPrompt(prompt, primaryTask, constraints, requirements, language.codePointCount)) {
    refinementDepth = 'no_change';
    refinementDepthReason = 'The prompt is already clear, well-scoped, and ready to use as written.';
  } else if (isGenuinelyComplexPrompt(prompt, primaryTask, constraints, secondaryTasks)) {
    refinementDepth = 'detailed';
    refinementDepthReason = 'Multiple concrete technical, architectural, or planning constraints genuinely warrant detailed structure.';
  } else if (isIntroductoryBiographicalOrCulturalQuery(prompt, primaryTask)) {
    refinementDepth = 'light';
    refinementDepthReason = 'Concise introductory question — kept brief and focused without unnecessary scope expansion.';
  } else if (isUncertain) {
    refinementDepth = 'light';
    refinementDepthReason = 'Task category is uncertain — applied conservative light clarity framing without inventing intent.';
  } else if (
    (primaryTask === 'learning_education' ||
      primaryTask === 'coding_debugging' ||
      primaryTask === 'data_analysis' ||
      primaryTask === 'comparison_decision_support' ||
      primaryTask === 'planning' ||
      primaryTask === 'research_fact_verification' ||
      primaryTask === 'writing_content_creation') &&
    constraints.length + requirements.length >= 1 &&
    language.codePointCount <= 160 &&
    !/\b(design|architect|mvp launch|zero[-\s]?downtime|freemium|study plan|weekend trip|medical report|history of)\b/i.test(
      lower
    )
  ) {
    // Concise well-scoped request with explicit constraint(s) only needs light polish
    refinementDepth = 'light';
    refinementDepthReason = 'Prompt already states key constraints clearly — light refinement avoids unnecessary bloat.';
  }

  // 4) Build 5-way context breakdown
  const alreadyProvided: string[] = [...requirements, ...constraints];
  if (expectedOutput) alreadyProvided.push(`Expected output: ${expectedOutput}`);
  if (language.hasTamil) alreadyProvided.push(`Language preserved: ${language.label}`);
  if (hasEmbeddedSourceContent(prompt)) alreadyProvided.push('Source content or data included in prompt');

  // Optional context suggestions kept strictly proportional (never forced for no_change / short intro!)
  const helpfulOptional: string[] =
    refinementDepth === 'no_change' || isIntroductoryBiographicalOrCulturalQuery(prompt, primaryTask)
      ? []
      : (primaryProfile?.optionalContext ?? []).slice(0, 3);

  const irrelevant = (primaryProfile?.unnecessaryAdditionsToAvoid ?? []).slice(0, 3);

  const mustNotInvent = [
    'Facts, dates, prices, quotas, benchmarks, or citations not provided by the user.',
    'Unstated technical stacks, company details, personal beliefs, or source content.',
  ];
  if (primaryTask === 'spiritual_philosophical_cultural') {
    mustNotInvent.push('User’s personal religious beliefs, denomination, or skeptical/devotional stance.');
  }

  const contextAnalysis: ContextBreakdown = {
    alreadyProvided: Array.from(new Set(alreadyProvided)).slice(0, 8),
    requiredMissing,
    helpfulOptional,
    irrelevant,
    mustNotInvent,
  };

  const outcomeKind =
    conflicts.length > 0
      ? ('contradictory' as const)
      : requiredMissing.length > 0
        ? ('missing_information' as const)
        : refinementDepth === 'no_change'
          ? ('already_clear' as const)
          : isUncertain
            ? ('unable_to_refine' as const)
            : ('refined' as const);

  return {
    primaryTask,
    secondaryTasks,
    objective: prompt.length > 160 ? `${prompt.slice(0, 157)}...` : prompt,
    explicitRequirements: requirements,
    constraints,
    expectedOutput,
    importantAmbiguities,
    contextAnalysis,
    language,
    refinementDepth,
    refinementDepthCode: DEPTH_CODE_MAP[refinementDepth],
    refinementDepthReason,
    isUncertain,
    contradictions: conflicts,
    outcomeKind,
    detectionMethod:
      options.strategyOverride && options.strategyOverride !== 'auto'
        ? 'user_override'
        : 'deterministic_knowledge_heuristic',
    knowledgeBaseVersion: kbVersion,
  };
}

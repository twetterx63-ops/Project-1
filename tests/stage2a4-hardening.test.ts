import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  analyzePromptIntent,
  buildRecommendedAiHint,
  refinePromptLocally,
} from '../src/shared/intelligence/index.ts';

test('Stage 2A.4: No unseen regression test prompts are hardcoded inside production intelligence files', () => {
  for (const file of [
    'src/shared/intelligence/intentAnalyzer.ts',
    'src/shared/intelligence/localRefiner.ts',
    'src/shared/intelligence/strategySelector.ts',
    'src/shared/intelligence/multilingual.ts',
  ]) {
    const content = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(
      content,
      /கண்ணன்|நேர்மையைப்|விவசாய செயலியை|dairy farm|photosynthesis/i,
      `Found hardcoded prompt string in ${file}`
    );
  }
});

test('Stage 2A.4: All 6 unseen prompts preserve intent, characters, limits, exclusions, output language, and domain accuracy', () => {
  // 1) Tamil story with audience, topic, word limit, character name, and NO-DIALOGUES exclusion
  const storyPrompt =
    'குழந்தைகளுக்காக நேர்மையைப் பற்றிய 100 வார்த்தைகளுக்குள் ஒரு கதை எழுதவும். கதையின் நாயகன் கண்ணன். உரையாடல்கள் வேண்டாம்.';
  const story = refinePromptLocally(storyPrompt);
  assert.ok(story.detectedTasks?.includes('creative_work'));
  assert.ok(story.improvedPrompt.includes('நேர்மையைப் பற்றிய'));
  assert.ok(story.improvedPrompt.includes('100 வார்த்தைகளுக்குள்'));
  assert.ok(story.improvedPrompt.includes('கண்ணன்'));
  assert.ok(story.improvedPrompt.includes('உரையாடல்கள் வேண்டாம்'));
  // Must NOT contradict the exclusion with "சிறிய உரையாடல்களும்"
  assert.doesNotMatch(story.improvedPrompt, /சிறிய உரையாடல்களும்/);
  assert.doesNotMatch(story.improvedPrompt, /[A-Za-z]{4,}/, 'No English boilerplate in pure Tamil creative refinement');

  // 2) Tamil agriculture app with zero budget — NO finance assumptions!
  const agriTaPrompt = 'ஒரு விவசாய செயலியை உருவாக்க வேண்டும். என்னிடம் பட்ஜெட் இல்லை.';
  const agriTa = refinePromptLocally(agriTaPrompt);
  assert.ok(agriTa.detectedTasks?.includes('coding_debugging'));
  assert.ok(agriTa.improvedPrompt.includes('விவசாய'));
  assert.ok(agriTa.improvedPrompt.includes('பட்ஜெட் இல்லை'));
  assert.match(agriTa.improvedPrompt, /விவசாயம்|பண்ணை|offline-friendly/);
  assert.doesNotMatch(agriTa.improvedPrompt, /நிதி|personal finance|banking/i, 'Agriculture app must NOT get finance guidance');

  // 3) Tamil intro question requesting ENGLISH output in TWO sentences — preserve BOTH!
  const advaitaEnPrompt = 'அத்வைதம் என்றால் என்ன? ஆங்கிலத்தில் இரண்டு வாக்கியங்களில் விளக்கவும்.';
  const advaitaEn = refinePromptLocally(advaitaEnPrompt);
  assert.ok(advaitaEn.detectedTasks?.includes('spiritual_philosophical_cultural'));
  assert.ok(advaitaEn.improvedPrompt.includes('ஆங்கிலத்தில்'), 'Must preserve requested English output language');
  assert.ok(advaitaEn.improvedPrompt.includes('இரண்டு வாக்கியங்களில்'), 'Must preserve two-sentence limit');
  assert.doesNotMatch(advaitaEn.improvedPrompt, /எளிய தமிழில், அன்றாட வாழ்க்கையிலிருந்து ஒரு உதாரணத்துடன்/, 'Must NOT overwrite English output instruction with Tamil explanation');

  // 4) Free dairy farm management app for rural farmers — NO finance assumptions!
  const dairyPrompt = 'Build a free dairy farm management app for rural farmers.';
  const dairy = refinePromptLocally(dairyPrompt);
  assert.ok(dairy.detectedTasks?.includes('coding_debugging'));
  assert.match(dairy.improvedPrompt, /rural farmers/i);
  assert.match(dairy.improvedPrompt, /free|zero-budget/i);
  assert.match(dairy.improvedPrompt, /farm|offline|low-connectivity/i);
  assert.doesNotMatch(dairy.improvedPrompt, /personal finance|financial records|banking/i, 'Dairy farm app must NOT contain finance security text');

  // 5) Python script debugging without adding dependencies — NOT creative_work!
  const pyPrompt = 'Fix my Python script without adding any dependencies.';
  const pyAnalysis = analyzePromptIntent(pyPrompt);
  const py = refinePromptLocally(pyPrompt);
  assert.ok(py.detectedTasks?.includes('coding_debugging'));
  assert.ok(!pyAnalysis.secondaryTasks.includes('creative_work') && pyAnalysis.primaryTask !== 'creative_work', 'Python script must NOT be classified as creative_work');
  assert.match(py.improvedPrompt, /without adding any dependencies/i);

  // 6) Photosynthesis for 12-year-old in exactly three sentences — strict cap respected!
  const photoPrompt = 'Explain photosynthesis to a 12-year-old in exactly three sentences.';
  const photo = refinePromptLocally(photoPrompt);
  assert.ok(photo.detectedTasks?.includes('learning_education'));
  assert.match(photo.improvedPrompt, /age-appropriate/i);
  assert.match(photo.improvedPrompt, /strictly within the requested sentence or word limit/i);
  assert.doesNotMatch(photo.improvedPrompt, /and one relatable everyday example/i, 'Should not tack on extra example requirement conflicting with exact 3-sentence limit');
});

test('Stage 2A.4: Domain-conditional app-building guidance isolates finance, agriculture, education, ecommerce, and productivity', () => {
  const finance = refinePromptLocally('Build a personal finance app for Indian users. I have no coding experience and a zero budget.');
  assert.match(finance.improvedPrompt, /personal finance data/i);

  const edu = refinePromptLocally('Build a free quiz app for middle school students.');
  assert.match(edu.improvedPrompt, /learner progression|student-privacy/i);
  assert.doesNotMatch(edu.improvedPrompt, /personal finance/i);

  const ecom = refinePromptLocally('Build an ecommerce store app for local handmade crafts.');
  assert.match(ecom.improvedPrompt, /product listings|order\/inventory/i);
  assert.doesNotMatch(ecom.improvedPrompt, /personal finance/i);

  const prod = refinePromptLocally('Build a personal productivity todo and habit tracker app.');
  assert.match(prod.improvedPrompt, /fast daily capture|backup/i);
  assert.doesNotMatch(prod.improvedPrompt, /personal finance/i);
});

test('Stage 2A.4: Recommendation transparency distinguishes heuristic vs user override and card simplifies UI without auto-submit', () => {
  const autoRec = buildRecommendedAiHint('auto', 'coding', {
    primaryTask: 'coding_debugging',
    approxPromptTokens: 50,
  });
  assert.equal(autoRec.isHeuristic, true);
  assert.match(autoRec.dataNote ?? '', /Heuristic platform suggestion/i);
  assert.match(autoRec.dataNote ?? '', /not a verified model benchmark/i);
  assert.ok(autoRec.alternativeLabel);

  const overrideRec = buildRecommendedAiHint('gemini', 'coding', {
    primaryTask: 'coding_debugging',
    approxPromptTokens: 50,
  });
  assert.equal(overrideRec.isHeuristic, false);
  assert.equal(overrideRec.targetId, 'gemini');

  const cardSource = fs.readFileSync('src/components/intelligence/RefinementResultCard.tsx', 'utf8');
  assert.match(cardSource, /View details/);
  assert.match(cardSource, /Hide details/);
  assert.match(cardSource, /Suggested \(heuristic\): /);
  assert.match(cardSource, /est\. input tokens/);
  assert.match(cardSource, /Open \{result\.recommendedAi\.label\}/);
  assert.match(cardSource, /never submits or transmits your prompt automatically/i);
  // Confirm zero auto-POST/fetch inside the result card
  assert.doesNotMatch(cardSource, /\bfetch\(/);
});

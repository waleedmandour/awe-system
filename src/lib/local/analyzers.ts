/**
 * ─── AWE System — Deterministic essay analyzers (Arm L, Tier B core) ────────
 *
 * Spec §10.3 step 1: fast, private, reproducible feature extraction. These
 * run in milliseconds on essay-length texts, feed the B1 baseline and the
 * Tier B scoring chain, and provide the combination model's inputs.
 *
 * All functions are PURE and unit-tested. The only async piece is the
 * optional spellchecker (dictionary loading), injected as a callback so the
 * core stays dependency-free; the worker wires nspell with a vendored
 * Hunspell dictionary.
 */

export interface WordTarget {
  min: number;
  max: number;
  ideal: number;
  label?: string;
}

export interface AnalyzerInput {
  text: string;
  targetWordCount?: WordTarget | null;
  topic?: string | null;
  sourceTexts?: { title: string; content: string }[];
}

export interface SentenceStats {
  count: number;
  meanLength: number;
  sdLength: number;
  longest: number;
}

export interface ParagraphStats {
  count: number;
  meanSentencesPerParagraph: number;
}

export interface AnalyzerFeatures {
  wordCount: number;
  wordCountOk: boolean | null;
  wordCountDirection: 'within' | 'below' | 'above' | null;
  percentOfIdeal: number | null;
  typeTokenRatio: number;
  mtld: number;
  sentences: SentenceStats;
  paragraphs: ParagraphStats;
  cohesiveDeviceCount: number;
  cohesiveDeviceDensity: number; // per 100 words
  spellingErrorRate: number | null; // null when no dictionary provided
  sourceOverlapRatio: number | null;
  longestVerbatimSpanWords: number | null;
  topicRelevance: number | null;
  lexicalBandShare: number; // share of words outside the 2,000 most common English words
}

export const COHESIVE_DEVICES = [
  'first', 'second', 'third', 'finally', 'in addition', 'moreover', 'furthermore',
  'however', 'nevertheless', 'on the other hand', 'in contrast', 'therefore',
  'as a result', 'consequently', 'for example', 'for instance', 'in conclusion',
  'to sum up', 'overall', 'according to', 'whereas', 'although', 'because',
  'firstly', 'secondly', 'lastly', 'then', 'next', 'after that', 'in my opinion',
];

// A compact stoplist approximating the most frequent English words; used for
// the lexical-band share feature. Deliberately approximate: the analyzer's
// consumers treat it as a relative range signal, not an absolute CEFR level.
const COMMON_WORDS = new Set(
  `the be to of and a in that have i it for not on with he as you do at this but his by from they we say her she or an will my one all would there their what so up out if about who get which go me when make can like time no just him know take people into year your good some could them see other than then now look only come its over think also back after use two how our work first well way even new want because any these give day most us is are was were been has had said each she them may should did having going very much many more little own same few large great old new little important early young several public bad same able family student school home life hand part child eye woman place week case point government company number group problem fact`.split(/\s+/)
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

export function splitSentences(text: string): string[] {
  return (text.match(/[^.!?]+[.!?]+/g) ?? [text])
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Mean length of type sequences — MTLD approximation with a 0.72 TTR threshold. */
export function mtld(tokens: string[]): number {
  if (tokens.length < 20) {
    const ttr = tokens.length > 0 ? new Set(tokens).size / tokens.length : 0;
    return Number(ttr.toFixed(4));
  }
  const threshold = 0.72;
  let factors = 0;
  let run = (factorsRun: string[]) => {
    if (factorsRun.length === 0) return 0;
    const ttrRun = new Set(factorsRun).size / factorsRun.length;
    if (ttrRun <= threshold) return 1;
    // Partial factor via linear interpolation.
    let lo = 0;
    const seen = new Set<string>();
    for (let i = 0; i < factorsRun.length; i += 1) {
      seen.add(factorsRun[i]);
      const t = seen.size / (i + 1);
      if (t <= threshold) {
        lo = i + 1;
        break;
      }
    }
    if (lo === 0) return 0;
    const partialTtr = new Set(factorsRun.slice(0, lo)).size / lo;
    return 1 - (partialTtr - threshold) / (1 - threshold);
  };
  // Forward pass
  const forward: string[] = [];
  for (const t of tokens) {
    forward.push(t);
    if (new Set(forward).size / forward.length <= threshold) {
      factors += 1;
      forward.length = 0;
    }
  }
  factors += mtldPartial(forward);
  // Backward pass
  let factorsB = 0;
  const backward: string[] = [];
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    backward.push(tokens[i]);
    if (new Set(backward).size / backward.length <= threshold) {
      factorsB += 1;
      backward.length = 0;
    }
  }
  factorsB += mtldPartial(backward);
  const mean = (factors + factorsB) / 2;
  return Number((tokens.length / Math.max(mean, 0.5)).toFixed(2));
}

function mtldPartial(run: string[]): number {
  if (run.length === 0) return 0;
  const threshold = 0.72;
  const ttrRun = new Set(run).size / run.length;
  if (ttrRun <= threshold) return 1;
  let lo = 0;
  const seen = new Set<string>();
  for (let i = 0; i < run.length; i += 1) {
    seen.add(run[i]);
    if (seen.size / (i + 1) <= threshold) {
      lo = i + 1;
      break;
    }
  }
  if (lo === 0) return 0;
  const partialTtr = new Set(run.slice(0, lo)).size / lo;
  return 1 - (partialTtr - threshold) / (1 - threshold);
}

export function sentenceStats(text: string): SentenceStats {
  const sentences = splitSentences(text);
  if (sentences.length === 0) {
    return { count: 0, meanLength: 0, sdLength: 0, longest: 0 };
  }
  const lengths = sentences.map((s) => wordCount(s));
  const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
  const variance = lengths.reduce((a, b) => a + (b - mean) ** 2, 0) / lengths.length;
  return {
    count: sentences.length,
    meanLength: Number(mean.toFixed(2)),
    sdLength: Number(Math.sqrt(variance).toFixed(2)),
    longest: Math.max(...lengths),
  };
}

export function paragraphStats(text: string): ParagraphStats {
  const paragraphs = text
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length === 0) return { count: 0, meanSentencesPerParagraph: 0 };
  const total = paragraphs.reduce((sum, p) => sum + splitSentences(p).length, 0);
  return {
    count: paragraphs.length,
    meanSentencesPerParagraph: Number((total / paragraphs.length).toFixed(2)),
  };
}

export function countCohesiveDevices(text: string): number {
  const lower = text.toLowerCase();
  let count = 0;
  for (const device of COHESIVE_DEVICES) {
    let from = 0;
    for (;;) {
      const idx = lower.indexOf(device, from);
      if (idx === -1) break;
      // Require word boundary before/after for single-word devices.
      const beforeOk = idx === 0 || /[\s,;:.!?]/.test(lower[idx - 1]);
      const after = idx + device.length;
      const afterOk = after >= lower.length || /[\s,;:.!?]/.test(lower[after]);
      if (beforeOk && afterOk) count += 1;
      from = idx + device.length;
    }
  }
  return count;
}

/** Longest verbatim word-span shared between the essay and any source text. */
export function longestSourceOverlapWords(essayTokens: string[], sourceContent: string): number {
  const sourceTokens = new Set(tokenize(sourceContent));
  let longest = 0;
  let current = 0;
  for (const t of essayTokens) {
    if (sourceTokens.has(t) && t.length > 2) {
      current += 1;
      longest = Math.max(longest, current);
    } else {
      current = 0;
    }
  }
  return longest;
}

/** Containment-style overlap: share of essay 3-grams that appear in the sources. */
export function sourceOverlapRatio(essayText: string, sources: { content: string }[]): number | null {
  if (!sources || sources.length === 0) return null;
  const essayTokens = tokenize(essayText);
  if (essayTokens.length < 6) return 0;
  const sourceGrams = new Set<string>();
  for (const s of sources) {
    const toks = tokenize(s.content);
    for (let i = 0; i + 3 <= toks.length; i += 1) {
      sourceGrams.add(toks.slice(i, i + 3).join(' '));
    }
  }
  if (sourceGrams.size === 0) return 0;
  let hits = 0;
  let total = 0;
  for (let i = 0; i + 3 <= essayTokens.length; i += 1) {
    total += 1;
    if (sourceGrams.has(essayTokens.slice(i, i + 3).join(' '))) hits += 1;
  }
  return total === 0 ? 0 : Number((hits / total).toFixed(4));
}

/** Cosine similarity between token-frequency vectors (topic relevance). */
export function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [, v] of a) na += v * v;
  for (const [k, v] of b) {
    nb += v * v;
    if (a.has(k)) dot += v * a.get(k)!;
  }
  if (na === 0 || nb === 0) return 0;
  return Number((dot / (Math.sqrt(na) * Math.sqrt(nb))).toFixed(4));
}

function frequencyVector(text: string): Map<string, number> {
  // Content tokens only: common English words dominate raw frequency vectors
  // and wash out topical overlap (the off-topic gate would never fire).
  const vec = new Map<string, number>();
  for (const t of tokenize(text)) {
    if (COMMON_WORDS.has(t) || t.length < 3) continue;
    vec.set(t, (vec.get(t) ?? 0) + 1);
  }
  return vec;
}

export function analyzeEssay(
  input: AnalyzerInput,
  spellcheck?: ((word: string) => boolean) | null
): AnalyzerFeatures {
  const { text, targetWordCount, topic, sourceTexts } = input;
  const tokens = tokenize(text);
  const wc = tokens.length;

  let wordCountOk: boolean | null = null;
  let wordCountDirection: 'within' | 'below' | 'above' | null = null;
  let percentOfIdeal: number | null = null;
  if (targetWordCount) {
    percentOfIdeal = targetWordCount.ideal > 0 ? Number((wc / targetWordCount.ideal).toFixed(3)) : null;
    if (wc < targetWordCount.min) {
      wordCountOk = false;
      wordCountDirection = 'below';
    } else if (wc > targetWordCount.max) {
      wordCountOk = false;
      wordCountDirection = 'above';
    } else {
      wordCountOk = true;
      wordCountDirection = 'within';
    }
  }

  const unique = new Set(tokens);
  const ttr = wc > 0 ? Number((unique.size / wc).toFixed(4)) : 0;
  const devices = countCohesiveDevices(text);
  const sentences = sentenceStats(text);
  const paragraphs = paragraphStats(text);

  let spellingErrorRate: number | null = null;
  if (spellcheck) {
    const checkable = tokens.filter((t) => t.length >= 3 && /^[a-z'-]+$/.test(t));
    if (checkable.length > 0) {
      let errors = 0;
      for (const t of checkable) {
        if (!spellcheck(t.replace(/^'|'$/g, ''))) errors += 1;
      }
      spellingErrorRate = Number((errors / checkable.length).toFixed(4));
    }
  }

  const overlap = sourceTexts?.length ? sourceOverlapRatio(text, sourceTexts) : null;
  const longestSpan = sourceTexts?.length
    ? Math.max(...sourceTexts.map((s) => longestSourceOverlapWords(tokens, s.content)))
    : null;

  let topicRelevance: number | null = null;
  if ((topic && topic.trim()) || (sourceTexts && sourceTexts.length > 0)) {
    const referenceParts: string[] = [];
    if (topic) referenceParts.push(topic);
    for (const s of sourceTexts ?? []) referenceParts.push(s.content);
    topicRelevance = cosineSimilarity(frequencyVector(text), frequencyVector(referenceParts.join(' ')));
  }

  const outsideCommon = tokens.filter((t) => !COMMON_WORDS.has(t)).length;
  const lexicalBandShare = wc > 0 ? Number((outsideCommon / wc).toFixed(4)) : 0;

  return {
    wordCount: wc,
    wordCountOk,
    wordCountDirection,
    percentOfIdeal,
    typeTokenRatio: ttr,
    mtld: mtld(tokens),
    sentences,
    paragraphs,
    cohesiveDeviceCount: devices,
    cohesiveDeviceDensity: wc > 0 ? Number(((devices / wc) * 100).toFixed(2)) : 0,
    spellingErrorRate,
    sourceOverlapRatio: overlap,
    longestVerbatimSpanWords: longestSpan,
    topicRelevance,
    lexicalBandShare,
  };
}

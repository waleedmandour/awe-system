'use client';

/**
 * ─── AWE System — en-GB spelling checker (audit M7 + risk 2 fix) ─────────────
 *
 * SQU uses British English; a US dictionary would flag "colour"/"organise"
 * as errors and corrupt the spelling-error-rate feature (which feeds the
 * analyzer band and the grammar rubric). This module lazy-loads the vendored
 * Hunspell en_GB dictionary (public/dicts/en-gb/, MIT+BSD licences from the
 * `dictionary-en-gb` npm package) and returns a cheap `check(word)` function
 * for `analyzeEssay`. The nspell instance is built once and reused.
 *
 * Without a dictionary, `spellingErrorRate` stays null — the analyzers,
 * combination rules and feedback all treat null honestly (no invented 8 %
 * default is used to *display* anything; only the rules ablation assumes a
 * band mid).
 */

import nspell from 'nspell';

export type SpellcheckFn = (word: string) => boolean;

let cached: Promise<SpellcheckFn | null> | null = null;

async function loadDictionary(): Promise<SpellcheckFn | null> {
  try {
    const [affRes, dicRes] = await Promise.all([
      fetch('/dicts/en-gb/en-gb.aff'),
      fetch('/dicts/en-gb/en-gb.dic'),
    ]);
    if (!affRes.ok || !dicRes.ok) return null;
    const [aff, dic] = await Promise.all([affRes.text(), dicRes.text()]);
    const spell = nspell(aff, dic);
    return (word: string) => spell.correct(word);
  } catch {
    // Dictionary unavailable (offline before first full cache) — spelling
    // rate stays null; everything downstream handles null honestly.
    return null;
  }
}

/** Get the shared en-GB spellchecker (cached). Returns null when unavailable. */
export function getEnGbSpellchecker(): Promise<SpellcheckFn | null> {
  if (!cached) cached = loadDictionary();
  return cached;
}

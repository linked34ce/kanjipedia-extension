import { readingKey } from './core.js';
import {
  isKanjiGrapheme,
  safeKanjiPath,
  chooseKanjiCandidate,
} from './kanji.js';

export function validateKanjiContexts(value, dictionary) {
  if (
    !value ||
    value.schemaVersion !== 1 ||
    !Array.isArray(value.entries) ||
    Object.keys(value).some(
      (key) => !['schemaVersion', 'entries'].includes(key),
    )
  )
    throw new Error('字形衝突の文脈対応表が不正です');

  const seen = new Set();

  for (const entry of value.entries) {
    if (
      !entry ||
      Object.keys(entry).sort().join(',') !==
        'character,heading,index,path,reading' ||
      typeof entry.heading !== 'string' ||
      !entry.heading.trim() ||
      entry.heading !== entry.heading.trim() ||
      typeof entry.reading !== 'string' ||
      !entry.reading ||
      readingKey(entry.reading) !== entry.reading ||
      !/^(?:[ァ-ヺー]|\u3099|\u309a)+$/u.test(entry.reading) ||
      !Number.isSafeInteger(entry.index) ||
      entry.index < 0 ||
      !isKanjiGrapheme(entry.character) ||
      safeKanjiPath(entry.path) !== entry.path
    )
      throw new Error('字形衝突の文脈候補が不正です');

    const candidates = dictionary.entries[entry.character];
    const boundaries = [
      ...new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(
        entry.heading,
      ),
    ];

    if (
      !Array.isArray(candidates) ||
      new Set(candidates.map((item) => item.path)).size < 2 ||
      !candidates.some((item) => item.path === entry.path) ||
      !boundaries.some(
        (item) =>
          item.index === entry.index && item.segment === entry.character,
      )
    )
      throw new Error('字形衝突の文脈と漢字候補が一致しません');

    const key = JSON.stringify([
      entry.heading,
      entry.reading,
      entry.index,
      entry.character,
      entry.path,
    ]);
    if (seen.has(key)) throw new Error('字形衝突の文脈候補が重複しています');
    seen.add(key);
  }

  return value;
}

export function chooseContextualKanji(
  dictionary,
  character,
  { heading, reading, index, contexts, firstPath } = {},
) {
  const single = chooseKanjiCandidate(dictionary, character);
  if (single) return single;

  const candidates = dictionary.entries[character];
  if (
    !Array.isArray(candidates) ||
    candidates.some((item) => !safeKanjiPath(item.path))
  )
    return null;
  const allowed = new Set(candidates.map((item) => safeKanjiPath(item.path)));
  if (allowed.size < 2) return null;

  const paths = new Set();
  if (firstPath !== undefined) {
    if (!allowed.has(firstPath)) return null;
    paths.add(firstPath);
  }

  if (Array.isArray(contexts?.entries) && typeof reading === 'string')
    for (const entry of contexts.entries)
      if (
        entry.character === character &&
        entry.heading === heading &&
        entry.index === index &&
        entry.reading === readingKey(reading)
      ) {
        if (!allowed.has(entry.path)) return null;
        paths.add(entry.path);
      }

  return paths.size === 1 ? [...paths][0] : null;
}

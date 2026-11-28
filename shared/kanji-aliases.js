import { isKanjiGrapheme, safeKanjiPath } from './kanji.js';

export function validateKanjiAliases(value, dictionary) {
  if (
    !value ||
    value.schemaVersion !== 1 ||
    !value.entries ||
    typeof value.entries !== 'object' ||
    Array.isArray(value.entries) ||
    Object.keys(value).sort().join(',') !== 'entries,schemaVersion'
  )
    throw new Error('別表記対応表の構造が不正です');

  const known = new Set(
    [
      ...Object.values(dictionary.entries),
      ...Object.values(dictionary.images ?? {}),
    ]
      .flat()
      .map((c) => c.path),
  );
  for (const [character, candidates] of Object.entries(value.entries)) {
    if (
      !isKanjiGrapheme(character) ||
      !Array.isArray(candidates) ||
      !candidates.length
    )
      throw new Error('別表記の文字または候補配列が不正です');
    const paths = new Set();
    for (const candidate of candidates) {
      if (
        !candidate ||
        Object.keys(candidate).join(',') !== 'path' ||
        safeKanjiPath(candidate.path) !== candidate.path ||
        !known.has(candidate.path) ||
        paths.has(candidate.path)
      )
        throw new Error('別表記の候補が収集済み親字と一致しません');
      paths.add(candidate.path);
    }
  }
  return value;
}

export function mergeKanjiAliases(dictionary, aliases) {
  const entries = new Map(
    Object.entries(dictionary.entries).map(([c, items]) => [
      c,
      new Set(items.map((i) => i.path)),
    ]),
  );
  for (const [character, candidates] of Object.entries(
    aliases?.entries ?? {},
  )) {
    if (!entries.has(character)) entries.set(character, new Set());
    for (const { path } of candidates) entries.get(character).add(path);
  }
  return {
    ...dictionary,
    entries: Object.fromEntries(
      [...entries]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([c, paths]) => [c, [...paths].sort().map((path) => ({ path }))]),
    ),
  };
}

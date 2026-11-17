export const KANJI_PARSER_VERSION = '1.0.0';

// 互換漢字・補助平面・異体字セレクターを正規化せずに照合する。
export function isKanjiGrapheme(value) {
  if (typeof value !== 'string') return false;

  const match =
    /^(?:\p{Unified_Ideograph}|(?=\p{Script=Han})[\uF900-\uFAFF\u{2F800}-\u{2FA1F}])[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]?$/u.exec(
      value,
    );

  return match?.[0] === value;
}

export function safeKanjiPath(value) {
  if (typeof value !== 'string') return null;

  const match = /^(?:https:\/\/www\.kanjipedia\.jp)?(\/kanji\/[0-9]{10})$/.exec(
    value,
  );

  return match?.[0] === value ? match[1] : null;
}

export function chooseKanjiCandidate(dictionary, character) {
  if (
    !isKanjiGrapheme(character) ||
    !Object.hasOwn(dictionary.entries, character)
  )
    return null;

  const candidates = dictionary.entries[character];

  if (
    !Array.isArray(candidates) ||
    candidates.some((item) => !safeKanjiPath(item?.path))
  )
    return null;

  const paths = new Set(candidates.map((item) => safeKanjiPath(item.path)));

  return paths.size === 1 ? [...paths][0] : null;
}

export function stableKanjiDictionary(records) {
  const entries = new Map();
  const owners = new Map();

  for (const { character, path: value } of records) {
    const path = safeKanjiPath(value);

    if (!isKanjiGrapheme(character) || !path)
      throw new Error('漢字対応表の文字またはURLが不正です');

    if (owners.has(path) && owners.get(path) !== character)
      throw new Error(`漢字URLに異なる文字があります: ${path}`);

    owners.set(path, character);

    if (!entries.has(character)) entries.set(character, new Set());

    entries.get(character).add(path);
  }

  return {
    schemaVersion: 1,
    entries: Object.fromEntries(
      [...entries]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([character, paths]) => [
          character,
          [...paths].sort().map((path) => ({ path })),
        ]),
    ),
  };
}

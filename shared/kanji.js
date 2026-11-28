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

  return uniquePath(dictionary.entries[character]);
}

export function isGlyphImageKey(value) {
  return (
    typeof value === 'string' &&
    /^(?:std_[A-Za-z0-9_]{1,64}|nw_[0-9]{4})\.png$/.exec(value)?.[0] === value
  );
}

// 識別子は不透明な名前として扱い、Unicodeへ変換しない。
// 16・60・120・180は検索結果・言葉見出し・先頭漢字欄・漢字本文で確認した表示サイズ。
export function glyphImageKey(value) {
  if (typeof value !== 'string') return null;

  const match =
    /^(?:https:\/\/www\.kanjipedia\.jp)?\/common\/images\/kanji\/(16|60|120|180)\/((?:std_[A-Za-z0-9_]{1,64}|nw_[0-9]{4})\.png)$/.exec(
      value,
    );

  // nw形式は読み検索で確認した60だけを採用する。
  return match?.[0] === value &&
    (match[1] === '60' || match[2].startsWith('std_'))
    ? match[2]
    : null;
}

// 旧字・異体字画像はサイズを含む実URLで照合し、未観測のサイズへ流用しない。
export function variantGlyphImagePath(value) {
  if (typeof value !== 'string') return null;

  const match =
    /^(?:https:\/\/www\.kanjipedia\.jp)?(\/common\/images\/kanji\/(?:16|30|60)\/(?:pr|skj)_[0-9A-F]{4,6}(?:_0[12])?\.png)$/.exec(
      value,
    );

  return match?.[0] === value ? match[1] : null;
}

function uniquePath(candidates) {
  if (
    !Array.isArray(candidates) ||
    candidates.some((item) => !safeKanjiPath(item?.path))
  )
    return null;

  const paths = new Set(candidates.map((item) => safeKanjiPath(item.path)));

  return paths.size === 1 ? [...paths][0] : null;
}

export function chooseKanjiImageCandidate(dictionary, source) {
  const key = glyphImageKey(source);
  if (key && dictionary.images && Object.hasOwn(dictionary.images, key))
    return uniquePath(dictionary.images[key]);

  const path = variantGlyphImagePath(source);
  if (
    !path ||
    !dictionary.imageAliases ||
    !Object.hasOwn(dictionary.imageAliases, path)
  )
    return null;

  return uniquePath(dictionary.imageAliases[path]);
}

export function kanjiRecordIdentity(record) {
  return {
    kind: record.imageKey === undefined ? 'text' : 'image',
    key: record.imageKey ?? record.character,
  };
}

export function stableKanjiDictionary(records) {
  const entries = new Map();
  const images = new Map();
  const owners = new Map();

  for (const record of records) {
    const { kind, key } = kanjiRecordIdentity(record);
    const path = safeKanjiPath(record.path);
    const table = kind === 'image' ? images : entries;

    if (
      !path ||
      (record.character !== undefined && record.imageKey !== undefined) ||
      !(kind === 'image' ? isGlyphImageKey(key) : isKanjiGrapheme(key))
    )
      throw new Error('漢字対応表の文字またはURLが不正です');

    const owner = `${path}\0${kind}`;

    if (owners.has(owner) && owners.get(owner) !== key)
      throw new Error(`漢字URLに異なる文字または画像があります: ${path}`);

    owners.set(owner, key);

    if (!table.has(key)) table.set(key, new Set());

    table.get(key).add(path);
  }

  const sorted = (table) =>
    Object.fromEntries(
      [...table]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([character, paths]) => [
          character,
          [...paths].sort().map((path) => ({ path })),
        ]),
    );

  return {
    schemaVersion: images.size ? 2 : 1,
    entries: sorted(entries),
    ...(images.size ? { images: sorted(images) } : {}),
  };
}

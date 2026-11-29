import { hash } from '../collector/store.js';
import { safeKanjiPath } from '../shared/kanji.js';
import { publicCoverageAudit } from '../shared/kanji-coverage.js';

function summarizeExcludedPages(prefix) {
  if (prefix.excludedPages === undefined) return undefined;

  if (
    !Array.isArray(prefix.excludedPages) ||
    prefix.excludedPages.length !== 1 ||
    !prefix.consistent ||
    prefix.missingPages.length ||
    prefix.excludedPages.some(
      (item) =>
        item.page !== prefix.pages ||
        item.page <= 1 ||
        item.duplicateOf !== 1 ||
        item.kind !== 'nonexistent-tail' ||
        item.confirmedBy !== 'user' ||
        typeof item.reason !== 'string' ||
        !item.reason.trim() ||
        item.reason.length > 500 ||
        typeof item.confirmedAt !== 'string' ||
        !Number.isFinite(Date.parse(item.confirmedAt)) ||
        !/^[a-f0-9]{64}$/.test(item.bodyHash) ||
        prefix.failedPages?.includes(item.page),
    )
  )
    throw new Error('漢字manifestの除外ページが不正です');

  return prefix.excludedPages.map((item) =>
    Object.fromEntries(
      [
        'page',
        'kind',
        'duplicateOf',
        'confirmedBy',
        'confirmedAt',
        'reason',
        'bodyHash',
      ].map((key) => [key, item[key]]),
    ),
  );
}

function summarizePrefix(prefix, countPolicy) {
  if (
    !/^[ぁ-ゖ]{1,16}$/u.test(prefix.prefix) ||
    ['status', 'verification', 'reason'].some(
      (key) => prefix[key] !== undefined && typeof prefix[key] !== 'string',
    ) ||
    !Array.isArray(prefix.missingPages) ||
    !prefix.missingPages.every(
      (page) => Number.isSafeInteger(page) && page > 0,
    ) ||
    typeof prefix.consistent !== 'boolean' ||
    ![
      'total',
      'pages',
      'rows',
      'uniqueURLs',
      'duplicateRows',
      'unresolved',
    ].every(
      (key) =>
        prefix[key] === null ||
        (Number.isSafeInteger(prefix[key]) && prefix[key] >= 0),
    )
  )
    throw new Error('漢字manifestの検索範囲が不正です');

  for (const key of [
    'observedRows',
    'observedUniqueURLs',
    'observedUnresolved',
  ])
    if (
      prefix[key] !== undefined &&
      (!Number.isSafeInteger(prefix[key]) || prefix[key] < 0)
    )
      throw new Error('漢字manifestの観測件数が不正です');

  for (const key of ['failedPages', 'unfetchedPages'])
    if (
      prefix[key] !== undefined &&
      (!Array.isArray(prefix[key]) ||
        !prefix[key].every((page) => Number.isSafeInteger(page) && page > 0))
    )
      throw new Error('漢字manifestの未受入ページが不正です');

  const excludedPages = summarizeExcludedPages(prefix);

  if (
    (prefix.actualTotal !== undefined &&
      prefix.actualTotal !== null &&
      (!Number.isSafeInteger(prefix.actualTotal) || prefix.actualTotal < 0)) ||
    (prefix.countDifference !== undefined &&
      prefix.countDifference !== null &&
      !Number.isSafeInteger(prefix.countDifference))
  )
    throw new Error('漢字manifestの実件数または表示との差が不正です');

  if (
    countPolicy === 'listed-rows' &&
    (prefix.consistent
      ? !Number.isSafeInteger(prefix.actualTotal) ||
        !Number.isSafeInteger(prefix.total) ||
        !Number.isSafeInteger(prefix.pages) ||
        prefix.pages < 1 ||
        prefix.actualTotal !== prefix.rows ||
        prefix.uniqueURLs !== prefix.rows ||
        prefix.duplicateRows !== 0 ||
        prefix.missingPages.length !== 0 ||
        prefix.countDifference !== prefix.rows - prefix.total
      : prefix.actualTotal !== null || prefix.countDifference !== null)
  )
    throw new Error('漢字manifestの実件数と収集状態が一致しません');

  return {
    ...Object.fromEntries(
      [
        'prefix',
        'status',
        'verification',
        'reason',
        'total',
        'pages',
        'rows',
        'uniqueURLs',
        'duplicateRows',
        'missingPages',
        'consistent',
        'unresolved',
        'observedRows',
        'observedUniqueURLs',
        'observedUnresolved',
        'failedPages',
        'unfetchedPages',
        'actualTotal',
        'countDifference',
      ].map((key) => [key, prefix[key]]),
    ),
    ...(excludedPages ? { excludedPages } : {}),
  };
}

function kanjiCollectionSummary(source) {
  const result = {};

  if (source.countPolicy !== undefined) {
    if (source.countPolicy !== 'listed-rows')
      throw new Error('漢字manifestの件数採用方針が不正です');

    result.countPolicy = source.countPolicy;
  }

  if (
    (source.schemaVersion !== undefined &&
      ![1, 2].includes(source.schemaVersion)) ||
    typeof source.parserVersion !== 'string' ||
    typeof source.runId !== 'string' ||
    typeof source.complete !== 'boolean' ||
    ['records', 'uniqueURLs', 'unresolved'].some(
      (key) => !Number.isSafeInteger(source[key]) || source[key] < 0,
    )
  )
    throw new Error('漢字manifestの基本情報が不正です');

  for (const key of ['startedAt', 'finishedAt', 'generatedAt', 'runCreatedAt'])
    if (
      source[key] !== undefined &&
      source[key] !== null &&
      (typeof source[key] !== 'string' ||
        !Number.isFinite(Date.parse(source[key])))
    )
      throw new Error('漢字manifestの日時が不正です');

  if (source.prefixes !== undefined) {
    if (!Array.isArray(source.prefixes))
      throw new Error('漢字manifestの検索範囲が不正です');

    result.prefixes = source.prefixes.map((prefix) =>
      summarizePrefix(prefix, source.countPolicy),
    );
  }

  if (
    source.coverage?.kind === 'reading-prefixes' &&
    (!result.prefixes?.length ||
      (source.complete === true &&
        result.prefixes.some(
          (prefix) => prefix.missingPages.length || !prefix.consistent,
        )))
  )
    throw new Error('漢字manifestの完了状態と検索範囲が一致しません');

  if (source.base) {
    if (
      typeof source.base.runId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(source.base.sha256) ||
      !Number.isSafeInteger(source.base.dictionaryKeys) ||
      source.base.dictionaryKeys < 0
    )
      throw new Error('漢字manifestの基準世代が不正です');

    result.base = {
      runId: source.base.runId,
      sha256: source.base.sha256,
      dictionaryKeys: source.base.dictionaryKeys,
    };
    if (source.base.imageKeys !== undefined) {
      if (
        !Number.isSafeInteger(source.base.imageKeys) ||
        source.base.imageKeys < 0
      )
        throw new Error('漢字manifestの基準世代の画像数が不正です');

      result.base.imageKeys = source.base.imageKeys;
    }
  }

  for (const key of [
    'ambiguousCharacters',
    'unresolvedPages',
    'imageKeys',
    'ambiguousImages',
  ])
    if (source[key] !== undefined) {
      if (!Number.isSafeInteger(source[key]) || source[key] < 0)
        throw new Error('漢字manifestの集計値が不正です');

      result[key] = source[key];
    }

  if (
    !Array.isArray(source.conflicts) ||
    source.conflicts.some((value) => safeKanjiPath(value) !== value)
  )
    throw new Error('漢字manifestの矛盾URLが不正です');

  return result;
}

export function publishedKanjiManifest(kanjiSource, kanji) {
  const { contexts, aliases } = kanji;
  const coverage = kanjiSource.coverage;

  if (
    !coverage ||
    !['characters', 'missing', 'pending'].every(
      (key) =>
        Array.isArray(coverage[key]) &&
        coverage[key].every((value) => typeof value === 'string'),
    )
  )
    throw new Error('漢字manifestの収集範囲が不正です');

  return {
    schemaVersion: kanji.dictionary.schemaVersion,
    parserVersion: kanjiSource.parserVersion,
    runId: kanjiSource.runId,
    generatedAt: kanjiSource.generatedAt,
    runCreatedAt: kanjiSource.runCreatedAt,
    startedAt: kanjiSource.startedAt,
    finishedAt: kanjiSource.finishedAt,
    complete: kanjiSource.complete === true,
    records: kanjiSource.records,
    uniqueURLs: kanjiSource.uniqueURLs,
    unresolved: kanjiSource.unresolved,
    conflicts: kanjiSource.conflicts,
    ...kanjiCollectionSummary(kanjiSource),
    coverage: {
      kind: coverage.kind,
      searchType: coverage.searchType,
      condition: coverage.condition,
      characters: coverage.characters,
      missing: coverage.missing,
      pending: coverage.pending,
      ...(coverage.audit
        ? {
            audit: publicCoverageAudit(
              coverage.audit,
              hash(kanji.body),
              aliases.body ? hash(aliases.body) : undefined,
            ),
          }
        : {}),
    },
    dictionaryKeys: Object.keys(kanji.dictionary.entries).length,
    sha256: hash(kanji.body),
    source: 'https://www.kanjipedia.jp',
    redistribution: 'github-only-user-approved',
    ...(contexts.body
      ? {
          contextsSha256: hash(contexts.body),
          contextRecords: contexts.dictionary.entries.length,
        }
      : {}),
    ...(aliases.body
      ? {
          aliasesSha256: hash(aliases.body),
          aliasCharacters: Object.keys(aliases.dictionary.entries).length,
          aliasImages: Object.keys(aliases.dictionary.images ?? {}).length,
        }
      : {}),
  };
}

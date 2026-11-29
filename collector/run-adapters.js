import { extractSearch, searchURL, searchPage } from './extract.js';
import {
  extractKanjiReading,
  kanjiReadingURL,
  kanjiReadingPage,
  KANJI_READING_PARSER_VERSION,
} from './kanji-extract.js';
import { stableDictionary, PARSER_VERSION } from '../shared/core.js';
import { stableKanjiDictionary, kanjiRecordIdentity } from '../shared/kanji.js';
import { Stop } from './http.js';
import { hash } from './store.js';
import { publicCoverageAudit } from '../shared/kanji-coverage.js';

const adapters = {
  kotoba: {
    kind: 'kotoba',
    version: PARSER_VERSION,
    conditions: 'wy=1&sk=leftHand',
    extract: extractSearch,
    url: searchURL,
    page: searchPage,
    dictionary: stableDictionary,
    signature: (record) => JSON.stringify([record.variants, record.reading]),
  },
  kanji: {
    kind: 'kanji',
    version: KANJI_READING_PARSER_VERSION,
    conditions: 'ky=1&sk=leftHand',
    extract: extractKanjiReading,
    url: kanjiReadingURL,
    page: kanjiReadingPage,
    dictionary: stableKanjiDictionary,
    signature: (record) => kanjiRecordIdentity(record).key,
    conflictKey: (record) =>
      `${record.path}\0${kanjiRecordIdentity(record).kind}`,
    validation: { kanji: true },
  },
};

export function runAdapter(run) {
  const kind = run.kind ?? 'kotoba';

  if (!Object.hasOwn(adapters, kind)) throw new Stop('不明な収集種別です');

  return adapters[kind];
}

export function baseRecords(run) {
  return run.kind === 'kanji' ? (run.baseRecords ?? []) : [];
}

export function acceptedRecords(run) {
  return [
    ...baseRecords(run),
    ...run.queue
      .filter((job) => job.state === 'done')
      .flatMap((job) => job.parsed.records),
  ];
}

export function kanjiManifestDetails(run, report, dictionary) {
  if (run.kind !== 'kanji') return {};

  const diagnostics = run.queue
    .filter((job) => job.state === 'done')
    .flatMap((job) => job.parsed?.diagnostics ?? []);
  const counts = new Map();

  for (const { diagnostic } of diagnostics)
    counts.set(diagnostic, (counts.get(diagnostic) ?? 0) + 1);

  const dictionarySha256 = hash(`${JSON.stringify(dictionary, null, 2)}\n`);
  const aliasesSha256 = run.aliases
    ? hash(`${JSON.stringify(run.aliases, null, 2)}\n`)
    : undefined;
  const audit =
    run.coverageAudit?.dictionarySha256 === dictionarySha256 &&
    run.coverageAudit.aliasesSha256 === aliasesSha256
      ? publicCoverageAudit(run.coverageAudit, dictionarySha256, aliasesSha256)
      : undefined;

  return {
    coverage: {
      kind: 'reading-prefixes',
      searchType: 'ky',
      condition: 'leftHand',
      characters: Object.keys(dictionary.entries),
      missing: [
        ...(run.full ? [] : ['指定外の読み接頭辞']),
        ...(audit
          ? audit.missing
          : [
              '読み検索に現れない項目と全収録範囲の根拠',
              '配当漢字一覧の出典・版と集合照合',
              '許容字体・異体字・IVSの網羅性',
            ]),
      ],
      ...(audit ? { audit } : {}),
      pending: [...counts]
        .sort()
        .map(([reason, count]) => `${reason}: ${count}行`)
        .concat(
          report.prefixes
            .filter((prefix) => prefix.failedPages?.length)
            .map(
              (prefix) =>
                `${prefix.prefix}の未受入ページ: ${prefix.failedPages.join(',')}`,
            ),
        ),
    },
    base: run.base
      ? {
          runId: run.base.runId,
          sha256: run.base.sha256,
          dictionaryKeys: run.base.dictionaryKeys,
          ...(run.base.imageKeys === undefined
            ? {}
            : { imageKeys: run.base.imageKeys }),
        }
      : null,
    ambiguousCharacters: Object.values(dictionary.entries).filter(
      (items) => items.length > 1,
    ).length,
    imageKeys: Object.keys(dictionary.images ?? {}).length,
    ambiguousImages: Object.values(dictionary.images ?? {}).filter(
      (items) => items.length > 1,
    ).length,
    unresolvedPages: report.prefixes.reduce(
      (count, prefix) => count + prefix.missingPages.length,
      0,
    ),
  };
}

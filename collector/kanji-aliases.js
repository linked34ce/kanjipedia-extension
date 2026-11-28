import path from 'node:path';
import { promises as fs } from 'node:fs';
import { readJSON, hash } from './store.js';
import {
  stableKanjiDictionary,
  variantGlyphImagePath,
} from '../shared/kanji.js';
import {
  validateKanjiAliases,
  mergeKanjiAliases,
} from '../shared/kanji-aliases.js';
import { auditSummary } from './kanji-audit.js';
import { enrichCoverageAudit } from './kanji-coverage.js';
import { extractArticleAliases } from './kanji-article-aliases.js';

export function aliasesFromRelations(dictionary, relations, previous) {
  if (previous) validateKanjiAliases(previous, dictionary);
  const entries = new Map(
    Object.entries(previous?.entries ?? {}).map(([c, items]) => [
      c,
      new Set(items.map((i) => i.path)),
    ]),
  );
  const images = new Map(
    Object.entries(previous?.images ?? {}).map(([source, items]) => [
      source,
      new Set(items.map((i) => i.path)),
    ]),
  );
  for (const { character, image, parentPath } of relations) {
    if (character === undefined) {
      const source = variantGlyphImagePath(image);
      if (!source) continue;
      if (!images.has(source)) images.set(source, new Set());
      images.get(source).add(parentPath);
      continue;
    }
    if (dictionary.entries[character]?.some((c) => c.path === parentPath))
      continue;
    if (!entries.has(character)) entries.set(character, new Set());
    entries.get(character).add(parentPath);
  }
  const sorted = (table) =>
    Object.fromEntries(
      [...table]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, paths]) => [
          key,
          [...paths].sort().map((path) => ({ path })),
        ]),
    );
  return validateKanjiAliases(
    {
      schemaVersion: images.size ? 2 : 1,
      entries: sorted(entries),
      ...(images.size ? { images: sorted(images) } : {}),
    },
    dictionary,
  );
}

export async function enrichKanjiAliases(run, local) {
  // 対応付けの採用前に、全索引・転送先・記事の保存証跡を共通の照合で再検証する。
  await enrichCoverageAudit(run, local);
  const dictionary = stableKanjiDictionary([
    ...(run.baseRecords ?? []),
    ...run.queue
      .filter((j) => j.state === 'done')
      .flatMap((j) => j.parsed.records),
  ]);
  const index = await readJSON(
    path.join(local, 'kanji-audits/stroke-coverage-20261128/run.json'),
  );
  const summary = auditSummary(index, dictionary);
  const references = await readJSON(
    path.join(local, 'kanji-audits/stroke-coverage-20261128/references.json'),
  );
  const grade = await readJSON(
    path.join(local, 'kanji-audits/grade-reference-2020.json'),
  );
  const relations = [
    ...summary.resolvedOldReferences,
    ...references.queue
      .filter((j) => j.state === 'done')
      .map((j) => ({ ...j.record, parentPath: j.parentPath })),
    ...grade.equivalents.map((r) => ({
      character: r.character,
      parentPath: r.path,
    })),
  ];
  const articleSources = [],
    articlePending = [];
  for (const name of (await fs.readdir(path.join(local, 'survey'))).filter(
    (n) => n.endsWith('.json'),
  )) {
    const source = await readJSON(path.join(local, 'survey', name));
    const match = /^https:\/\/www\.kanjipedia\.jp(\/kanji\/[0-9]{10})$/.exec(
      source.url ?? '',
    );
    if (!match || source.status !== 200) continue;
    const stem = hash(source.url);
    if (name !== `${stem}.json` || source.bodyFile !== `${stem}.html`)
      throw new Error('別表記記事の保存名が一致しません');
    const html = await fs.readFile(
      path.join(local, 'survey', source.bodyFile),
      'utf8',
    );
    if (hash(html) !== source.bodyHash)
      throw new Error('別表記記事の本文ハッシュが一致しません');
    const parsed = extractArticleAliases(html, match[1], dictionary);
    relations.push(...parsed.relations);
    articlePending.push(
      ...parsed.pending.map((p) => ({ ...p, url: source.url })),
    );
    articleSources.push({
      url: source.url,
      bodyHash: source.bodyHash,
      fetchedAt: source.fetchedAt,
    });
  }
  run.aliases = aliasesFromRelations(dictionary, relations, run.aliases);
  run.aliasSources = {
    indexRun: index.id,
    indexImagesWithoutUnicode: summary.resolvedOldReferences.filter(
      (r) => r.image,
    ).length,
    gradeSource: grade.source,
    articleSources,
    articlePending,
  };
  await enrichCoverageAudit(run, local);
  const supplement = await readJSON(
    path.join(local, 'kanji-audits/supplement-lists.json'),
  );
  return {
    aliasCharacters: Object.keys(run.aliases.entries).length,
    aliasImages: Object.keys(run.aliases.images ?? {}).length,
    effectiveCharacters: Object.keys(
      mergeKanjiAliases(dictionary, run.aliases).entries,
    ).length,
    indexImagesWithoutUnicode: run.aliasSources.indexImagesWithoutUnicode,
    unmappedSupplementCharacters: supplement.unmapped.length,
  };
}

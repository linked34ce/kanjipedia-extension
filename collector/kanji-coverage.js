import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readJSON, hash } from './store.js';
import { auditSummary, extractStrokeIndex } from './kanji-audit.js';
import { stableKanjiDictionary } from '../shared/kanji.js';
import { publicCoverageAudit } from '../shared/kanji-coverage.js';
import { auditGradeReference } from '../scripts/audit-grade-reference.js';
import { auditSupplementLists } from './kanji-supplement.js';
import {
  validateKanjiAliases,
  mergeKanjiAliases,
} from '../shared/kanji-aliases.js';
import {
  referenceTarget,
  verifyReferenceEvidence,
} from './kanji-reference-targets.js';

export async function enrichCoverageAudit(run, local) {
  if (run.kind !== 'kanji') throw new Error('網羅性の補完は漢字run専用です');
  const dictionary = stableKanjiDictionary([
    ...(run.baseRecords ?? []),
    ...run.queue
      .filter((j) => j.state === 'done')
      .flatMap((j) => j.parsed.records),
  ]);
  const dictionarySha256 = hash(`${JSON.stringify(dictionary, null, 2)}\n`);
  const aliases = run.aliases
    ? validateKanjiAliases(run.aliases, dictionary)
    : undefined;
  const aliasesSha256 = aliases
    ? hash(`${JSON.stringify(aliases, null, 2)}\n`)
    : undefined;
  const effectiveDictionary = mergeKanjiAliases(dictionary, aliases);
  const supplement = await auditSupplementLists({
    local,
    dictionary: effectiveDictionary,
    dictionarySha256,
  });
  const index = await readJSON(
    path.join(local, 'kanji-audits/stroke-coverage-20261128/run.json'),
  );
  for (const job of index.queue) {
    if (job.state !== 'done')
      throw new Error('総画数索引の未受入ページがあります');
    const stem = hash(job.url),
      evidence = await readJSON(path.join(local, 'survey', `${stem}.json`));
    const html = await fs.readFile(
      path.join(local, 'survey', `${stem}.html`),
      'utf8',
    );
    if (
      evidence.status !== 200 ||
      evidence.url !== job.url ||
      evidence.bodyFile !== `${stem}.html` ||
      evidence.bodyHash !== hash(html) ||
      job.bodyHash !== evidence.bodyHash ||
      JSON.stringify(extractStrokeIndex(html, job.url)) !==
        JSON.stringify(job.parsed)
    )
      throw new Error('総画数索引の受入証跡が一致しません');
  }
  const summary = auditSummary(index, dictionary);
  if (!summary.complete)
    throw new Error('総画数索引のページ範囲を確認できません');
  const references = await readJSON(
    path.join(local, 'kanji-audits/stroke-coverage-20261128/references.json'),
    { queue: [] },
  );
  const unresolvedPaths = new Set(
    [...summary.unresolvedOldReferences, ...summary.missingVariantURLs].map(
      (r) => r.path,
    ),
  );
  const confirmed = new Set();
  for (const job of references.queue) {
    if (job.state !== 'done') continue;
    if (
      !unresolvedPaths.has(job.record.path) ||
      job.response.url !== `https://www.kanjipedia.jp${job.record.path}/` ||
      referenceTarget(job.response, dictionary) !== job.parentPath
    )
      throw new Error('旧字参照の対応先が一致しません');
    await verifyReferenceEvidence(local, job.response);
    confirmed.add(job.record.path);
  }
  const matchedReferences =
    summary.resolvedOldReferences.length + confirmed.size;
  const grade = await auditGradeReference({
    local,
    dictionaryData: {
      dictionary,
      body: `${JSON.stringify(dictionary, null, 2)}\n`,
    },
  });
  if (grade.dictionarySha256 !== dictionarySha256)
    throw new Error('配当表の照合に用いた辞書とrunの内容が異なります');
  const parentMissing = summary.missingParentURLs.length,
    additional = summary.readingOnlyURLs.length;
  const observedIVS = index.queue
    .flatMap((j) => j.parsed.records)
    .filter((r) =>
      /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u.test(r.character ?? ''),
    ).length;
  const checks = [
    {
      scope: 'parent-index',
      status: parentMissing || additional ? 'incomplete' : 'verified',
      source: 'https://www.kanjipedia.jp/include/popup_soukakusu.html',
      referenceItems: summary.parentURLs,
      matchedItems: summary.parentURLs - parentMissing,
      unresolvedItems: parentMissing,
      additionalItems: additional,
      note: `総画数索引${summary.acceptedPages}ページ・全39画数と読み検索の親字URLを照合。`,
    },
    {
      scope: 'grade-2-10',
      status: grade.unresolved.length ? 'incomplete' : 'verified',
      source: grade.source.url,
      edition: grade.source.edition,
      referenceItems: grade.referenceCharacters,
      matchedItems: grade.referenceCharacters - grade.unresolved.length,
      unresolvedItems: grade.unresolved.length,
      note: `通常文字${grade.matched.length}字と、記事の異体字関係で確認した${grade.equivalents.length}字の親字URLが収集済み。`,
    },
    {
      scope: 'grade-1-pre1',
      status: 'incomplete',
      source: 'https://kanji.jitenon.jp/cat/kyu01',
      referenceItems:
        supplement.groups[0].characters.length +
        supplement.groups[1].characters.length,
      matchedItems:
        supplement.groups[0].matched.length +
        supplement.groups[1].matched.length,
      unresolvedItems:
        supplement.groups[0].unmapped.length +
        supplement.groups[1].unmapped.length,
      note: '利用者指定の非公式1級・準1級一覧を、採用済み別表記を含むUnicodeキーで照合。未対応を親字の取得漏れとは断定しない。',
    },
    {
      scope: 'variant-spellings',
      status: 'incomplete',
      source: 'https://www.kanjipedia.jp/include/popup_kanji.html',
      referenceItems: summary.oldURLs + summary.variantURLs,
      matchedItems: matchedReferences,
      unresolvedItems:
        summary.oldURLs + summary.variantURLs - matchedReferences,
      note: `索引の添字と転送先で${matchedReferences}件の参照を照合。文字別表記${Object.keys(aliases?.entries ?? {}).length}文字・画像別表記${Object.keys(aliases?.images ?? {}).length}URLを採用。画像のUnicode・全記事の異体字欄・許容字体の確認は未完了。`,
    },
    {
      scope: 'ivs',
      status: 'unverified',
      source: 'https://www.kanjipedia.jp/howto/about.html',
      observedIVS,
      note: '索引の文字列で観測したIVS件数。画像の文字コードや、全記事・全字体でのIVSの有無は推定しない。',
    },
  ];
  const missing = [
    ...(parentMissing || additional
      ? ['総画数索引と読み検索の親字URL差分']
      : []),
    '利用者指定の1級・準1級一覧にある未対応表記の確認・採用',
    '画像表記とUnicodeの照合・未採用の別表記の確認',
    '索引外の異体字・許容字体・IVSの網羅性',
  ];
  const audit = publicCoverageAudit(
    {
      dictionarySha256,
      ...(aliasesSha256 ? { aliasesSha256 } : {}),
      checkedAt: new Date().toISOString(),
      checks,
      missing,
    },
    dictionarySha256,
    aliasesSha256,
  );
  run.coverageAudit = audit;
  return audit;
}

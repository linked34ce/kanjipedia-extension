import { promises as fs } from 'node:fs';
import path from 'node:path';
import { loadDictionary } from '../scripts/dictionary.js';
import { Stop } from './http.js';
import { createRun, addPage, jobStem } from './run.js';
import { PREFIXES } from './prefixes.js';
import { searchPage } from './extract.js';
import { kanjiReadingPage } from './kanji-extract.js';
import { atomicWrite, hash, readJSON, writeJSON } from './store.js';

export async function initializeRun({
  local,
  values,
  kanjiCommand,
  runDirectory,
  print,
}) {
  const requested = (values.prefixes ?? (values.full ? '' : 'あ'))
    .split(',')
    .filter(Boolean);

  if (requested.some((prefix) => !/^[ぁ-ゖ]{1,16}$/u.test(prefix)))
    throw new Error('Prefix must be 1..16 hiragana');

  const selected = [...(values.full ? PREFIXES : [])];

  for (const prefix of new Set(requested))
    if (!selected.some((p) => p.prefix === prefix))
      selected.push(
        PREFIXES.find((p) => p.prefix === prefix) ?? {
          prefix,
          status: 'target',
          verification: 'unconfirmed',
          reason: '明示された検索範囲',
        },
      );

  if (!selected.length) throw new Error('Provide at least one prefix');

  const seedPage = Number(values['seed-page'] ?? 1);

  if (!Number.isSafeInteger(seedPage) || seedPage < 1)
    throw new Error('Invalid seed page');
  if (kanjiCommand && seedPage !== 1)
    throw new Error('漢字収集はページ1から開始してください');

  const run = createRun(selected, {
    full: Boolean(values.full),
    seedPage,
    kind: kanjiCommand ? 'kanji' : 'kotoba',
  });
  const directory = runDirectory(run.runId);
  const runFile = path.join(directory, 'run.json');

  if (kanjiCommand) {
    if (values.base) await attachKanjiBase(run, values.base);

    // 証跡の取り込みで中断しても同じ漢字runを再開できるよう、先にIDを確定する。
    await writeJSON(runFile, run);
    print({ runId: run.runId, kind: 'kanji' });
  } else {
    if (values.base) throw new Error('--baseは漢字収集専用です');

    run.verifiedVariants = await readJSON(
      path.join(local, 'verified-variants.json'),
      [],
    );
  }

  if (values['from-survey']) await importSurveyPages(run, local, directory);

  await writeJSON(runFile, run);
  if (!kanjiCommand) print({ runId: run.runId });

  return run;
}

async function attachKanjiBase(run, input) {
  const base = await loadDictionary(input, { kanji: true });
  const source = await readJSON(
    path.join(path.dirname(input), 'manifest.json'),
  );

  if (source.sha256 !== hash(base.body))
    throw new Error('漢字基準辞書のハッシュが一致しません');

  run.base = {
    runId: source.runId,
    sha256: source.sha256,
    dictionaryKeys: Object.keys(base.dictionary.entries).length,
    imageKeys: Object.keys(base.dictionary.images ?? {}).length,
  };
  const { contexts, aliases } = base;
  if (contexts.body) run.contexts = contexts.dictionary;
  if (aliases.body) run.aliases = aliases.dictionary;
  if (source.coverage?.audit) run.coverageAudit = source.coverage.audit;
  run.baseRecords = Object.entries(base.dictionary.entries).flatMap(
    ([character, candidates]) =>
      candidates.map(({ path }) => ({
        character,
        path,
        rawDisplay: character,
        source: { kind: 'published-snapshot', ...run.base },
      })),
  );
  run.baseRecords.push(
    ...Object.entries(base.dictionary.images ?? {}).flatMap(
      ([imageKey, candidates]) =>
        candidates.map(({ path }) => ({
          imageKey,
          path,
          source: { kind: 'published-snapshot', ...run.base },
        })),
    ),
  );
}

async function importSurveyPages(run, local, directory) {
  const surveyDirectory = path.join(local, 'survey');
  const kanji = run.kind === 'kanji';
  const searchType = kanji ? 'ky' : 'wy';
  const pageNumber = kanji ? kanjiReadingPage : searchPage;

  for (const file of await fs.readdir(surveyDirectory)) {
    if (!file.endsWith('.json')) continue;

    const evidence = await readJSON(path.join(surveyDirectory, file));
    const url = new URL(evidence.url);

    if (
      url.pathname !== '/search' ||
      evidence.status !== 200 ||
      url.searchParams.get(searchType) !== '1'
    )
      continue;

    const prefix = url.searchParams.get('k');

    if (!run.prefixPlan.some((p) => p.prefix === prefix)) continue;

    const page = pageNumber(url, prefix);

    addPage(run, prefix, page);

    const stem = jobStem(prefix, page);
    const html = await fs.readFile(
      path.join(surveyDirectory, evidence.bodyFile),
      'utf8',
    );

    if (hash(html) !== evidence.bodyHash)
      throw new Error('Survey hash mismatch');

    const job = run.queue.find((j) => j.prefix === prefix && j.page === page);

    if (job.bodyHash) {
      if (job.bodyHash !== evidence.bodyHash)
        throw new Stop('同じ検索ページの保存応答が一致しません');

      continue;
    }

    await writeJSON(path.join(directory, `${stem}.response.json`), {
      ...evidence,
      body: html,
    });
    await atomicWrite(path.join(directory, `${stem}.html`), html);
    Object.assign(job, {
      state: 'inflight',
      bodyFile: `${stem}.html`,
      bodyHash: evidence.bodyHash,
    });
    if (kanji) await writeJSON(path.join(directory, 'run.json'), run);
  }

  // 要求枠を消費する前に、取り込んだ証跡をすべてオフラインで処理する。
  run.queue.sort(
    (a, b) => Number(Boolean(b.bodyFile)) - Number(Boolean(a.bodyFile)),
  );
}

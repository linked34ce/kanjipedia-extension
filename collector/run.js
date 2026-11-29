import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite, readJSON, writeJSON, hash } from './store.js';
import { Stop, scheduleRetry } from './http.js';
import { validateDictionary } from '../scripts/dictionary.js';
import { validateKanjiContexts } from '../shared/kanji-contexts.js';
import {
  validateKanjiAliases,
  mergeKanjiAliases,
} from '../shared/kanji-aliases.js';
import {
  runAdapter,
  baseRecords,
  acceptedRecords,
  kanjiManifestDetails,
} from './run-adapters.js';

export function createRun(
  prefixes,
  { full = false, seedPage = 1, kind = 'kotoba' } = {},
) {
  const adapter = runAdapter({ kind });

  return {
    ...(kind === 'kanji' ? { kind, baseRecords: [] } : {}),
    runId: randomUUID(),
    createdAt: new Date().toISOString(),
    parserVersion: adapter.version,
    full,
    prefixPlan: prefixes,
    queue: prefixes.map(({ prefix }) => ({
      prefix,
      page: seedPage,
      conditions: adapter.conditions,
      state: 'pending',
      attempts: 0,
    })),
    diagnostics: [],
    complete: false,
  };
}

export const jobStem = (prefix, page) =>
  `${[...prefix].map((c) => c.codePointAt(0).toString(16)).join('_')}-${page}`;

function pageFiles(directory, job) {
  const stem = jobStem(job.prefix, job.page);

  return {
    bodyFile: `${stem}.html`,
    html: path.join(directory, `${stem}.html`),
    evidence: path.join(directory, `${stem}.response.json`),
  };
}

async function restorePage(files, acceptedHash) {
  const evidence = await readJSON(files.evidence, null);

  if (!evidence) return null;
  if (acceptedHash && evidence.bodyHash !== acceptedHash)
    throw new Stop('受入済みページの保存応答のハッシュが一致しません');

  let html;

  try {
    html = await fs.readFile(files.html, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT' || typeof evidence.body !== 'string')
      throw error;

    html = evidence.body;

    if (hash(html) !== evidence.bodyHash)
      throw new Stop('Saved envelope hash mismatch');

    await atomicWrite(files.html, html);
  }

  if (hash(html) !== evidence.bodyHash)
    throw new Stop('Saved HTML hash mismatch');

  return { html, evidence };
}

async function fetchPage(job, files, gate, save, adapter) {
  await gate.ensureRobots('https://www.kanjipedia.jp');
  job.state = 'inflight';
  await save();

  for (;;) {
    const usedBefore = gate.used;
    let result;

    try {
      result = await gate.get(adapter.url(job.prefix, job.page));
    } catch (error) {
      if (gate.used > usedBefore) job.attempts++;

      job.httpAttempts = (job.httpAttempts ?? 0) + gate.used - usedBefore;
      job.error = error.message;
      job.status = error.response?.status;
      if (error.response) {
        job.fetchedAt = error.response.fetchedAt;
        job.failureHash = hash(error.response.body);
        job.failureFile = `${files.bodyFile}.failure.json`;
        await writeJSON(path.join(path.dirname(files.html), job.failureFile), {
          ...error.response,
          bodyHash: job.failureHash,
        });
      }
      await save();

      if (!error.retryable || job.attempts >= 3) throw error;

      await scheduleRetry(gate, job.attempts);

      continue;
    }

    job.attempts++;
    job.httpAttempts = (job.httpAttempts ?? 0) + gate.used - usedBefore;

    const html = result.body;
    const evidence = { ...result, body: undefined, bodyHash: hash(html) };

    // HTMLだけでは応答のメタデータを復元できないため、応答一式を先に原子的に保存する。
    await writeJSON(files.evidence, { ...evidence, body: html });
    await atomicWrite(files.html, html);

    return { html, evidence };
  }
}

function parsePage(run, job, { html, evidence }) {
  try {
    const adapter = runAdapter(run);

    if (
      run.kind === 'kanji' &&
      (evidence.status !== 200 ||
        adapter.page(evidence.url, job.prefix) !== job.page)
    )
      throw new Error('漢字検索の保存応答条件が一致しません');

    return adapter.extract(html, {
      prefix: job.prefix,
      page: job.page,
      verifiedVariants: run.verifiedVariants ?? [],
      searchURL: evidence.url,
      fetchedAt: evidence.fetchedAt,
      bodyHash: evidence.bodyHash,
    });
  } catch (error) {
    throw new Stop(`Extraction stopped: ${error.message}`);
  }
}

export function addPage(run, prefix, page) {
  if (!run.queue.some((job) => job.prefix === prefix && job.page === page))
    run.queue.push({
      prefix,
      page,
      conditions: runAdapter(run).conditions,
      state: 'pending',
      attempts: 0,
    });
}

function tailPredecessors(run, job) {
  return run.queue.filter((j) => j.prefix === job.prefix && j.page < job.page);
}

function listedPaths({ records, diagnostics }) {
  return [...records, ...diagnostics].map((record) => record.path);
}

function reviewedTail(run, job, prior) {
  if (run.kind !== 'kanji' || job.state !== 'excluded') return false;
  prior ??= tailPredecessors(run, job);

  const review = job.exclusion;
  const first = prior.find((j) => j.page === 1);
  const previous = prior.find((j) => j.page === job.page - 1);
  const conditions = runAdapter(run).conditions;

  return (
    review?.kind === 'nonexistent-tail' &&
    review.confirmedBy === 'user' &&
    review.duplicateOf === 1 &&
    typeof review.reason === 'string' &&
    review.reason.trim().length > 0 &&
    review.reason.length <= 500 &&
    typeof review.confirmedAt === 'string' &&
    Number.isFinite(Date.parse(review.confirmedAt)) &&
    job.status === 200 &&
    /^[a-f0-9]{64}$/.test(review.bodyHash) &&
    review.bodyHash === job.bodyHash &&
    job.bodyHash === first?.bodyHash &&
    !job.parsed &&
    job.page > 1 &&
    first?.parsed?.lastPage === job.page &&
    prior.length === job.page - 1 &&
    new Set(prior.map((j) => j.page)).size === prior.length &&
    prior.every(
      (j) =>
        j.state === 'done' &&
        j.status === 200 &&
        j.conditions === conditions &&
        j.parsed?.lastPage === job.page &&
        j.parsed.total === first.parsed.total,
    ) &&
    previous?.parsed?.rowCount > 0 &&
    previous.parsed.rowCount < 100
  );
}

async function restoreTailPage(run, directory, job) {
  const saved = await restorePage(
    pageFiles(directory, job),
    job.reparseAcceptedHash,
  );

  if (
    !saved ||
    saved.evidence.status !== 200 ||
    saved.evidence.bodyHash !== job.bodyHash ||
    runAdapter(run).page(saved.evidence.url, job.prefix) !== job.page
  )
    throw new Stop('末尾ページの除外証跡が一致しません');

  return saved;
}

async function verifyTailEvidence(run, directory, job, recovered) {
  const prior = tailPredecessors(run, job);
  const checked = [];

  // 再解析で消えた解析結果は、保存応答で復元してから除外の成立条件を照合する。
  for (const previous of prior) {
    if (
      recovered &&
      (previous.reparseAcceptedHash ||
        (previous.state === 'inflight' && previous.bodyFile))
    ) {
      const saved = await restoreTailPage(run, directory, previous);
      const parsed = parsePage(run, previous, saved);

      recovered.set(previous, { saved, parsed });
      checked.push({ ...previous, state: 'done', parsed });
    } else checked.push(previous);
  }

  if (!reviewedTail(run, job, checked))
    throw new Stop('末尾ページの除外記録が不正です');

  const first = prior.find((j) => j.page === 1);
  const original =
    recovered?.get(first)?.saved ??
    (await restoreTailPage(run, directory, first));
  const repeated = await restoreTailPage(run, directory, job);

  if (original.html !== repeated.html)
    throw new Stop('末尾ページが先頭ページの反復ではありません');

  if (!recovered?.has(first)) parsePage(run, first, original);
}

// 利用者が確認した、先頭へ戻る実在しない末尾だけを受入対象から外す。
export async function excludeKanjiTail(
  run,
  directory,
  { prefix, page, reason },
) {
  const job = run.queue.find((j) => j.prefix === prefix && j.page === page);

  if (!job || !['failed', 'excluded'].includes(job.state))
    throw new Stop('除外対象の失敗ページがありません');

  const candidate = {
    ...job,
    state: 'excluded',
    exclusion: job.exclusion ?? {
      kind: 'nonexistent-tail',
      confirmedBy: 'user',
      confirmedAt: new Date().toISOString(),
      reason,
      duplicateOf: 1,
      bodyHash: job.bodyHash,
    },
  };

  await verifyTailEvidence(run, directory, candidate);
  Object.assign(job, candidate);
  run.complete = reportRun(run).complete;
  await writeJSON(path.join(directory, 'run.json'), run);

  return reportRun(run);
}

export function acceptPage(run, job, parsed) {
  if (run.kind === 'kanji') job.parsed = parsed;

  const others = run.queue.filter(
    (j) => j !== job && j.prefix === job.prefix && j.state === 'done',
  );

  if (others.some((j) => j.bodyHash === job.bodyHash))
    throw new Stop('Repeated page body');

  if (others.some((j) => j.parsed.total !== parsed.total))
    throw new Stop('Result total changed; create a new run');

  const lastPage =
    run.kind !== 'kanji' && parsed.page < parsed.lastPage
      ? Math.max(parsed.lastPage, Math.ceil(parsed.total / parsed.rowCount))
      : parsed.lastPage;

  if (lastPage > 100_000) throw new Stop('Implausible page range');

  if (others.some((j) => j.parsed.lastPage !== lastPage))
    throw new Stop('Page range changed');

  parsed.lastPage = lastPage;

  if (
    run.kind !== 'kanji' &&
    job.page < lastPage &&
    others.some(
      (j) => j.page < lastPage && j.parsed.rowCount !== parsed.rowCount,
    )
  )
    throw new Stop('Page size changed');

  job.parsed = parsed;
  job.state = 'done';
  job.parserVersion = runAdapter(run).version;

  for (let page = 1; page <= lastPage; page++) addPage(run, job.prefix, page);

  const report = reportRun(run);
  const current = report.prefixes.find((p) => p.prefix === job.prefix);

  if (run.kind === 'kanji') {
    if (report.conflicts.length)
      throw new Stop(`Conflicting item data: ${report.conflicts.join(', ')}`);

    const paths = new Set(listedPaths(parsed));

    if (
      others.some((other) =>
        listedPaths(other.parsed).some((path) => paths.has(path)),
      )
    )
      throw new Stop('漢字検索の別ページで項目URLが反復しています');
  }

  if (!current.missingPages.length && !current.consistent) {
    job.state = 'failed';

    throw new Stop('Page rows/unique URLs are inconsistent');
  }

  if (report.conflicts.length) {
    job.state = 'failed';
    run.complete = false;

    throw new Stop(`Conflicting item data: ${report.conflicts.join(', ')}`);
  }

  run.complete = report.complete;
}

export async function processRun(
  run,
  directory,
  gate,
  {
    reparse = false,
    acceptedOnly = false,
    prefixes,
    cancelled = () => false,
    progress = () => {},
  } = {},
) {
  const save = () => writeJSON(path.join(directory, 'run.json'), run);
  const adapter = runAdapter(run);

  if (acceptedOnly && (!reparse || run.kind !== 'kanji'))
    throw new Error('受入済みページの再解析は漢字run専用です');

  if (
    prefixes !== undefined &&
    (run.kind !== 'kanji' ||
      reparse ||
      !Array.isArray(prefixes) ||
      !prefixes.length ||
      prefixes.some(
        (prefix) => !run.prefixPlan.some((plan) => plan.prefix === prefix),
      ))
  )
    throw new Error('再開する漢字の読み範囲が不正です');

  const excluded = run.queue.filter((job) => job.state === 'excluded');
  const recovered = new Map();

  for (const job of excluded)
    await verifyTailEvidence(run, directory, job, recovered);

  const selected = acceptedOnly
    ? new Set(
        run.queue.filter(
          (job) =>
            job.state === 'done' ||
            job.reparseAcceptedHash ||
            recovered.has(job),
        ),
      )
    : null;

  if (reparse) {
    run.parserVersion = adapter.version;
    // 保存済みの証跡全体を1つの世代として、現在のパーサーで再検証する。
    for (const job of run.queue)
      if (
        job.state !== 'excluded' &&
        (selected ? selected.has(job) : job.bodyFile)
      ) {
        // 解析結果を外しても、中断前の受入範囲と根拠のハッシュはキューに残す。
        if (
          run.kind === 'kanji' &&
          (job.state === 'done' || recovered.has(job))
        )
          job.reparseAcceptedHash ??= job.bodyHash;

        job.state = 'inflight';
        delete job.parsed;
      }
  }

  const conflicts = reportRun(run).conflicts;

  if (conflicts.length) {
    run.complete = false;
    await save();

    throw new Stop(`Conflicting item data: ${conflicts.join(', ')}`);
  }

  for (let index = 0; index < run.queue.length; index++) {
    const job = run.queue[index];

    if (selected && !selected.has(job)) continue;
    if (prefixes && !prefixes.includes(job.prefix)) continue;

    if (cancelled()) throw new Stop('Interrupted; queue saved', 2);

    if (job.state === 'done' || job.state === 'excluded') continue;

    const acceptedHash = job.reparseAcceptedHash;

    try {
      if (run.kind === 'kanji' && job.conditions !== adapter.conditions)
        throw new Stop('漢字キューの検索条件が一致しません');

      // run.jsonの更新前に中断しても応答を復元できるよう、ファイル名をジョブごとに固定する。
      const files = pageFiles(directory, job);
      const restored = recovered.get(job);
      let page = restored?.saved ?? (await restorePage(files, acceptedHash));

      if (!page) {
        if (acceptedOnly || acceptedHash)
          throw new Stop('受入済みページの保存応答がありません');

        if (reparse) {
          job.state = 'pending';

          continue;
        }

        // 試行上限は新しいHTTP要求に適用し、保存済みの成功応答の復元は妨げない。
        if (job.attempts >= 3)
          throw new Stop('Exhausted page; investigate before a new run');

        page = await fetchPage(job, files, gate, save, adapter);
      }

      const { evidence } = page;

      Object.assign(job, {
        bodyFile: files.bodyFile,
        bodyHash: evidence.bodyHash,
        fetchedAt: evidence.fetchedAt,
        status: evidence.status,
        url: evidence.url,
      });

      const parsed = restored?.parsed ?? parsePage(run, job, page);

      acceptPage(run, job, parsed);
      delete job.error;
      delete job.reparseAcceptedHash;
      await save();
      progress({
        prefix: job.prefix,
        page: job.page,
        lastPage: parsed.lastPage,
        rows: parsed.rowCount,
        done: run.queue.filter((j) => j.state === 'done').length,
        queued: run.queue.length,
      });
    } catch (error) {
      job.state =
        error instanceof Stop && error.code === 2 ? 'pending' : 'failed';
      job.error = error.message;
      if (acceptedHash) job.reparseAcceptedHash = acceptedHash;
      run.complete = false;
      await save();

      throw error;
    }
  }

  for (const job of excluded)
    if ((!prefixes || prefixes.includes(job.prefix)) && !reviewedTail(run, job))
      throw new Stop('末尾ページの除外記録が不正です');

  run.complete = reportRun(run).complete;
  await save();

  return reportRun(run);
}

function reportPrefix(run, plan) {
  const jobs = run.queue.filter((j) => j.prefix === plan.prefix);
  const done = jobs.filter((j) => j.state === 'done');
  const excluded = jobs.filter((job) => reviewedTail(run, job));
  const total = done[0]?.parsed.total ?? null;
  const pages = done[0]?.parsed.lastPage ?? null;
  const rows = done.reduce((n, j) => n + j.parsed.rowCount, 0);
  const paths = done.flatMap((job) => listedPaths(job.parsed));
  const uniqueURLs = new Set(paths).size;
  const observed = jobs.filter((job) => job.parsed);
  const missingPages = pages
    ? Array.from({ length: pages }, (_, i) => i + 1).filter(
        (page) => ![...done, ...excluded].some((j) => j.page === page),
      )
    : [1];
  const listedConsistent =
    !missingPages.length &&
    rows === uniqueURLs &&
    paths.length === rows &&
    done.every(
      (job) =>
        job.page <= pages &&
        job.parsed.rowCount <= 100 &&
        (pages === 1 || job.parsed.rowCount > 0),
    );

  return {
    ...plan,
    ...(run.kind === 'kanji'
      ? {
          observedRows: observed.reduce(
            (count, job) => count + job.parsed.rowCount,
            0,
          ),
          observedUniqueURLs: new Set(
            observed.flatMap((job) => listedPaths(job.parsed)),
          ).size,
          observedUnresolved: observed.reduce(
            (count, job) => count + job.parsed.diagnostics.length,
            0,
          ),
          failedPages: jobs
            .filter((job) => job.state === 'failed')
            .map((job) => job.page)
            .sort((a, b) => a - b),
          unfetchedPages: jobs
            .filter((job) => !job.bodyFile)
            .map((job) => job.page)
            .sort((a, b) => a - b),
          actualTotal: listedConsistent ? rows : null,
          countDifference: listedConsistent ? rows - total : null,
          ...(excluded.length
            ? {
                excludedPages: excluded.map(({ page, exclusion }) => ({
                  page,
                  ...exclusion,
                })),
              }
            : {}),
        }
      : {}),
    verification:
      !missingPages.length && (run.kind !== 'kanji' || listedConsistent)
        ? 'verified'
        : 'unconfirmed',
    total,
    pages,
    rows,
    uniqueURLs,
    duplicateRows: paths.length - uniqueURLs,
    missingPages,
    consistent:
      total !== null &&
      (run.kind === 'kanji'
        ? listedConsistent
        : rows === total && uniqueURLs === total) &&
      done.every(
        (j) => j.parsed.total === total && j.parsed.lastPage === pages,
      ),
    unresolved: done.reduce((n, j) => n + j.parsed.diagnostics.length, 0),
  };
}

function findRecordConflicts(run) {
  const byPath = new Map(),
    conflicts = [];

  // 停止したページの解析結果も照合し、再開や部分出力で矛盾の記録を失わないようにする。
  const conflictRecords = [
    ...baseRecords(run),
    ...run.queue.flatMap((j) => j.parsed?.records ?? []),
  ];

  for (const record of conflictRecords) {
    const adapter = runAdapter(run);
    const signature = adapter.signature(record);
    const key = adapter.conflictKey?.(record) ?? record.path;

    if (
      byPath.has(key) &&
      byPath.get(key) !== signature &&
      !conflicts.includes(record.path)
    )
      conflicts.push(record.path);

    byPath.set(key, signature);
  }

  return conflicts;
}

export function reportRun(run) {
  const prefixes = run.prefixPlan.map((plan) => reportPrefix(run, plan));
  const records = acceptedRecords(run);
  const conflicts = findRecordConflicts(run);

  return {
    runId: run.runId,
    ...(run.kind === 'kanji' ? { countPolicy: 'listed-rows' } : {}),
    complete:
      prefixes.length > 0 &&
      prefixes.every((p) => !p.missingPages.length && p.consistent) &&
      run.queue.every((j) => j.state === 'done' || reviewedTail(run, j)) &&
      !conflicts.length,
    prefixes,
    records: records.length,
    uniqueURLs: new Set(records.map((r) => r.path)).size,
    conflicts,
    unresolved: prefixes.reduce((n, p) => n + p.unresolved, 0),
  };
}

export async function exportRun(run, outputRoot, { partial = false } = {}) {
  const report = reportRun(run);

  if (!report.complete && !partial)
    throw new Stop(
      'Incomplete run; use --partial for a separate local output',
      2,
    );

  const adapter = runAdapter(run);
  const records = acceptedRecords(run);
  const excluded = new Set(report.conflicts);
  const dictionary = adapter.dictionary(
    records.filter((r) => !excluded.has(r.path)),
  );

  await validateDictionary(dictionary, adapter.validation);

  const aliases =
    run.kind === 'kanji' && run.aliases
      ? validateKanjiAliases(run.aliases, dictionary)
      : null;
  const aliasesBody = aliases ? `${JSON.stringify(aliases, null, 2)}\n` : null;
  const effectiveDictionary = aliases
    ? mergeKanjiAliases(dictionary, aliases)
    : dictionary;
  const contextsBody =
    run.kind === 'kanji' && run.contexts
      ? `${JSON.stringify(validateKanjiContexts(run.contexts, effectiveDictionary), null, 2)}\n`
      : null;

  const body = `${JSON.stringify(dictionary, null, 2)}\n`;
  const directory = path.join(
    outputRoot,
    partial ? 'partial' : 'generations',
    run.runId,
  );
  const fetchedTimes = run.queue
    .filter((j) => run.kind === 'kanji' || j.state === 'done')
    .map((j) => j.fetchedAt)
    .filter(Boolean)
    .sort();
  const manifest = {
    ...report,
    schemaVersion: dictionary.schemaVersion,
    parserVersion: adapter.version,
    sha256: hash(body),
    generatedAt: new Date().toISOString(),
    runCreatedAt: run.createdAt,
    startedAt: fetchedTimes[0] ?? null,
    finishedAt: fetchedTimes.at(-1) ?? null,
    dictionaryKeys: Object.keys(dictionary.entries).length,
    ...kanjiManifestDetails(run, report, dictionary),
    redistribution: 'github-only-user-approved',
    ...(contextsBody
      ? {
          contextsSha256: hash(contextsBody),
          contextRecords: run.contexts.entries.length,
        }
      : {}),
    ...(aliasesBody
      ? {
          aliasesSha256: hash(aliasesBody),
          aliasCharacters: Object.keys(aliases.entries).length,
          aliasImages: Object.keys(aliases.images ?? {}).length,
        }
      : {}),
  };

  await atomicWrite(path.join(directory, 'dictionary.json'), body);
  if (contextsBody)
    await atomicWrite(path.join(directory, 'contexts.json'), contextsBody);
  else await fs.rm(path.join(directory, 'contexts.json'), { force: true });
  if (aliasesBody)
    await atomicWrite(path.join(directory, 'aliases.json'), aliasesBody);
  else await fs.rm(path.join(directory, 'aliases.json'), { force: true });
  await writeJSON(path.join(directory, 'manifest.json'), manifest);

  // 辞書とmanifestの保存が確定するまで、完成世代への参照を更新しない。
  if (!partial)
    await writeJSON(path.join(outputRoot, 'current.json'), {
      directory: path.join('generations', run.runId),
      sha256: manifest.sha256,
    });

  return { directory, ...manifest };
}

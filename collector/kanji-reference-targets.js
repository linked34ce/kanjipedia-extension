import path from 'node:path';
import { promises as fs } from 'node:fs';
import { ORIGIN } from '../shared/core.js';
import { safeKanjiPath } from '../shared/kanji.js';
import { readJSON, writeJSON, hash } from './store.js';
import { auditSummary } from './kanji-audit.js';
import { Stop } from './http.js';

export function referenceTarget(response, dictionary) {
  if (
    !/^https:\/\/www\.kanjipedia\.jp\/kanji\/other\/[0-9]{10,11}\/$/.test(
      response.url ?? '',
    )
  )
    throw new Error('旧字参照の取得URLが不正です');
  if (
    ![301, 302, 303, 307, 308].includes(response.status) ||
    !response.headers?.location
  )
    throw new Error('旧字参照の転送先を確認できません');
  const target = new URL(response.headers.location, response.url);
  const canonical = safeKanjiPath(target.pathname);
  const known = new Set(
    [
      ...Object.values(dictionary.entries),
      ...Object.values(dictionary.images ?? {}),
    ]
      .flat()
      .map((r) => r.path),
  );
  if (
    !['http:', 'https:'].includes(target.protocol) ||
    target.hostname !== 'www.kanjipedia.jp' ||
    target.port ||
    target.username ||
    target.password ||
    target.search ||
    target.hash ||
    !canonical ||
    !known.has(canonical)
  )
    throw new Error('旧字参照の転送先が収集済みの親字URLと一致しません');
  // Locationを証拠として読むだけで、HTTPへの降格や別オリジンへの転送は追わない。
  return canonical;
}

export async function verifyReferenceEvidence(local, response) {
  const suffix = `-${hash(response.url).slice(0, 16)}.json`;
  for (const name of (await fs.readdir(path.join(local, 'http'))).filter((n) =>
    n.endsWith(suffix),
  )) {
    const evidence = await readJSON(path.join(local, 'http', name));
    if (
      evidence.url !== response.url ||
      evidence.fetchedAt !== response.fetchedAt
    )
      continue;
    const body = await fs.readFile(
      path.join(local, 'http', name.replace(/\.json$/, '.html')),
      'utf8',
    );
    if (
      evidence.status !== response.status ||
      evidence.headers.location !== response.headers.location ||
      evidence.bodyHash !== response.bodyHash ||
      hash(body) !== response.bodyHash
    )
      throw new Error('旧字参照のHTTP証跡が一致しません');
    return true;
  }
  throw new Error('旧字参照の保存HTTP証跡がありません');
}

export async function auditReferenceTargets({
  local,
  id,
  gate,
  dictionary,
  refresh = false,
  print = () => {},
}) {
  if (!/^[A-Za-z0-9-]+$/.test(id))
    throw new Error('参照先照合のrun IDが不正です');
  const directory = path.join(local, 'kanji-audits', id);
  const index = await readJSON(path.join(directory, 'run.json'));
  const summary = auditSummary(index, dictionary);
  if (!summary.complete) throw new Error('総画数索引が未完了です');
  const file = path.join(directory, 'references.json');
  const state = await readJSON(file, { schemaVersion: 1, queue: [] });
  for (const record of [
    ...summary.unresolvedOldReferences,
    ...summary.missingVariantURLs,
  ])
    if (!state.queue.some((j) => j.record.path === record.path))
      state.queue.push({ record, state: 'pending' });
  const save = () => writeJSON(file, state);
  await save();
  for (const job of state.queue) {
    if (
      ![...summary.unresolvedOldReferences, ...summary.missingVariantURLs].some(
        (r) => r.path === job.record.path,
      )
    )
      throw new Error('索引にない旧字参照です');
    const url = `${ORIGIN}${job.record.path}/`;
    if (refresh) job.response = undefined;
    const cached = Boolean(job.response);
    try {
      if (!job.response) {
        if (job.state === 'failed' && !refresh)
          throw new Error(
            '前回の参照取得が失敗しています。証跡を確認して--refreshで再調査してください',
          );
        await gate.ensureRobots(ORIGIN);
        let response;
        try {
          response = await gate.get(url, { followRedirects: false });
        } catch (error) {
          if (error.response) {
            job.response = {
              url: error.response.url,
              status: error.response.status,
              headers: { location: error.response.headers.location },
              fetchedAt: error.response.fetchedAt,
              bodyHash: hash(error.response.body),
            };
            await save();
          }
          throw error;
        }
        job.response = {
          url: response.url,
          status: response.status,
          headers: { location: response.headers.location },
          fetchedAt: response.fetchedAt,
          bodyHash: hash(response.body),
        };
        await save();
      }
      if (job.response.url !== url)
        throw new Error('旧字参照の取得URLが一致しません');
      const parentPath = referenceTarget(job.response, dictionary);
      await verifyReferenceEvidence(local, job.response);
      job.parentPath = parentPath;
      job.state = 'done';
      job.error = undefined;
      await save();
      print({ path: job.record.path, parentPath: job.parentPath, cached });
    } catch (error) {
      job.state = error.code === 2 ? 'pending' : 'failed';
      job.error = error.message;
      await save();
      if (error instanceof Stop || !job.response) throw error;
      throw new Error(
        `旧字参照を確認できません: ${job.record.path}: ${error.message}`,
        { cause: error },
      );
    }
  }
  return {
    references: state.queue.length,
    accepted: state.queue.filter((j) => j.state === 'done').length,
  };
}

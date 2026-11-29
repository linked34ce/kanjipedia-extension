import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Stop } from './http.js';
import { atomicWrite, hash, readJSON, writeJSON } from './store.js';

export const jobStem = (prefix, page) =>
  `${[...prefix].map((c) => c.codePointAt(0).toString(16)).join('_')}-${page}`;

// run.jsonの更新前に中断した場合も、ジョブの識別子から保存応答を探せるようにする。
export function pageFiles(directory, job) {
  const stem = jobStem(job.prefix, job.page);

  return {
    bodyFile: `${stem}.html`,
    html: path.join(directory, `${stem}.html`),
    evidence: path.join(directory, `${stem}.response.json`),
  };
}

export async function restorePage(files, acceptedHash) {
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

// HTMLだけでは応答のメタデータを復元できないため、応答一式を先に原子的に保存する。
export async function savePage(files, evidence, html) {
  await writeJSON(files.evidence, { ...evidence, body: html });
  await atomicWrite(files.html, html);
}

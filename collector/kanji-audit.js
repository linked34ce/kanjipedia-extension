import { promises as fs } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { ORIGIN } from '../shared/core.js';
import { isKanjiGrapheme } from '../shared/kanji.js';
import { hash, readJSON, writeJSON, atomicWrite } from './store.js';
import { Stop, scheduleRetry } from './http.js';

export function strokeLocation(value) {
  const url = new URL(value, ORIGIN);
  const match = /^\/sakuin\/soukakusu\/([1-9][0-9]?)(?:\/([1-9][0-9]*))?$/.exec(
    url.pathname,
  );
  if (
    url.origin !== ORIGIN ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !match ||
    Number(match[1]) > 39 ||
    Number(match[2] ?? 1) > 200
  )
    throw new Error('総画数索引のURLが不正です');
  return {
    stroke: Number(match[1]),
    page: Number(match[2] ?? 1),
    url: url.href,
  };
}

export function extractStrokeIndex(html, value) {
  const location = strokeLocation(value);
  const dom = new JSDOM(html);
  try {
    const d = dom.window.document;
    const lists = d.querySelectorAll('#soukakusuResultList');
    const selected = d.querySelectorAll(
      '#soukakusuChildList > li.current > a[href]',
    );
    const wrapper = d.querySelector('#contentsWrapper');
    const empty =
      lists.length === 0 &&
      location.page === 1 &&
      d.querySelectorAll('#contentsWrapper').length === 1 &&
      JSON.stringify(
        [...(wrapper?.children ?? [])].map(
          (n) =>
            `${n.tagName}${n.id ? `#${n.id}` : n.classList.contains('pagerSection') ? '.pagerSection' : ''}`,
        ),
      ) ===
        JSON.stringify([
          'UL#soukakusuList',
          'UL#soukakusuChildList',
          'P#questionBtn',
          'H3',
          'DIV.pagerSection',
          'DIV#jumpSection',
        ]) &&
      wrapper.querySelector(':scope > h3').textContent.trim() ===
        selected[0]?.textContent.trim() &&
      wrapper.querySelector('.pagerSection').children.length === 1 &&
      wrapper.querySelector('.pagerSection').firstElementChild.tagName ===
        'UL' &&
      !wrapper.querySelector('.pagerSection').firstElementChild.children
        .length &&
      !wrapper.querySelector('.pagerSection').textContent.trim();
    if (
      (lists.length !== 1 && !empty) ||
      selected.length !== 1 ||
      strokeLocation(selected[0].getAttribute('href')).stroke !==
        location.stroke ||
      !d.title.endsWith(' | 総画数索引 | 漢字ペディア')
    )
      throw new Error('総画数索引の構造・画数が一致しません');
    const navigation = [
      ...d.querySelectorAll(
        '#soukakusuList a[href], #soukakusuChildList a[href]',
      ),
    ].map((n) => strokeLocation(n.getAttribute('href')).url);
    const pageLinks = [...d.querySelectorAll('.pagerSection a[href]')].map(
      (n) => strokeLocation(n.getAttribute('href')),
    );
    const currents = [...d.querySelectorAll('.pagerSection .pageOn.current')];
    if (
      pageLinks.some((p) => p.stroke !== location.stroke) ||
      (pageLinks.length &&
        (currents.length !== 1 ||
          currents[0].textContent.trim() !== String(location.page))) ||
      (!pageLinks.length && location.page !== 1)
    )
      throw new Error('総画数索引の現在ページが一致しません');
    const lastPage = Math.max(location.page, ...pageLinks.map((p) => p.page));
    const last = [...d.querySelectorAll('.pagerSection a[rel="last"]')];
    if (
      location.page < lastPage &&
      !last.some(
        (n) => strokeLocation(n.getAttribute('href')).page === lastPage,
      )
    )
      throw new Error('総画数索引の末尾が確認できません');
    const rows = empty
      ? []
      : [...lists[0].querySelectorAll(':scope > dd > ul > li')];
    if (
      (!empty &&
        (lists[0].querySelectorAll('li').length !== rows.length ||
          !rows.length)) ||
      (empty && (pageLinks.length || currents.length))
    )
      throw new Error('総画数索引の項目構造が不正です');
    const records = rows.map((row) => {
      const anchors = row.querySelectorAll(':scope > a[href]');
      const a = anchors[0];
      const rawPath = a?.getAttribute('href');
      const match = /^\/kanji\/(?:(other\/)[0-9]{10,11}|[0-9]{10})\/$/.exec(
        rawPath ?? '',
      );
      if (
        anchors.length !== 1 ||
        !match ||
        row.children.length !== 1 ||
        [...a.children].some((n) => !['SUP', 'SUB', 'IMG'].includes(n.tagName))
      )
        throw new Error('総画数索引の漢字リンクが不正です');
      const other = Boolean(match[1]);
      const supers = a.querySelectorAll(':scope > sup');
      const subs = a.querySelectorAll(':scope > sub');
      const old = other && supers.length > 0;
      if (
        old
          ? supers.length !== 1 ||
            supers[0].textContent !== '▼' ||
            subs.length !== 1
          : supers.length || subs.length
      )
        throw new Error('総画数索引の旧字注記が不正です');
      const copy = a.cloneNode(true);
      copy.querySelectorAll('sup,sub').forEach((n) => n.remove());
      const images = copy.querySelectorAll('img');
      const character = copy.textContent.trim();
      if (
        images.length > 1 ||
        (images.length
          ? character ||
            !/^\/common\/images\/kanji\/30\/[A-Za-z0-9_]+\.png$/.test(
              images[0].getAttribute('src') ?? '',
            )
          : !isKanjiGrapheme(character))
      )
        throw new Error('総画数索引の字形が不正です');
      return {
        path: rawPath.replace(/\/$/, ''),
        kind: old ? 'old' : other ? 'variant' : 'parent',
        ...(character
          ? { character }
          : { image: images[0].getAttribute('src') }),
        ...(old
          ? {
              parentDisplay: subs[0].textContent.trim(),
              parentImages: [...subs[0].querySelectorAll('img')].map((n) =>
                n.getAttribute('src'),
              ),
            }
          : {}),
      };
    });
    if (new Set(records.map((r) => r.path)).size !== records.length)
      throw new Error('総画数索引の同一ページにURL重複があります');
    return {
      ...location,
      lastPage,
      navigation: [...new Set(navigation)],
      records,
    };
  } finally {
    dom.window.close();
  }
}

export function resolveOldReferences(records) {
  const parents = records.filter((r) => r.kind === 'parent');
  const resolved = [],
    unresolved = [];
  for (const record of new Map(
    records.filter((r) => r.kind === 'old').map((r) => [r.path, r]),
  ).values()) {
    // 案内に明示された添字の親字だけを照合し、旧字の読みや画像名から推定しない。
    const candidates = new Set(
      parents
        .filter((parent) =>
          record.parentImages?.length === 0 &&
          isKanjiGrapheme(record.parentDisplay)
            ? parent.character === record.parentDisplay
            : !record.parentDisplay &&
              record.parentImages?.length === 1 &&
              parent.image === record.parentImages[0],
        )
        .map((r) => r.path),
    );
    if (candidates.size === 1)
      resolved.push({ ...record, parentPath: [...candidates][0] });
    else
      unresolved.push({
        ...record,
        reason: candidates.size
          ? '添字の親字に複数URLがある'
          : '添字の親字を一意に照合できない',
      });
  }
  return { resolved, unresolved };
}

export function auditSummary(run, dictionary) {
  const done = run.queue.filter((j) => j.state === 'done');
  const records = done.flatMap((j) => j.parsed.records);
  const parents = new Set(
    records.filter((r) => r.kind === 'parent').map((r) => r.path),
  );
  const old = new Set(
    records.filter((r) => r.kind === 'old').map((r) => r.path),
  );
  const variants = new Set(
    records.filter((r) => r.kind === 'variant').map((r) => r.path),
  );
  const collected = new Set(
    [
      ...Object.values(dictionary.entries),
      ...Object.values(dictionary.images ?? {}),
    ]
      .flat()
      .map((r) => r.path),
  );
  const byPath = new Map(records.map((r) => [r.path, r]));
  const oldRelations = resolveOldReferences(records);
  const pagesComplete = Array.from({ length: 39 }, (_, i) => i + 1).every(
    (stroke) => {
      const jobs = done.filter((j) => j.parsed.stroke === stroke);
      const first = jobs.find((j) => j.parsed.page === 1)?.parsed;
      return (
        first &&
        Number.isSafeInteger(first.lastPage) &&
        jobs.length === first.lastPage &&
        new Set(jobs.map((j) => j.parsed.page)).size === first.lastPage &&
        jobs.every(
          (j) =>
            j.parsed.lastPage === first.lastPage &&
            j.parsed.page >= 1 &&
            j.parsed.page <= first.lastPage,
        )
      );
    },
  );
  return {
    complete:
      run.queue.length > 0 && done.length === run.queue.length && pagesComplete,
    pages: run.queue.length,
    acceptedPages: done.length,
    parentURLs: parents.size,
    oldURLs: old.size,
    variantURLs: variants.size,
    resolvedOldReferences: oldRelations.resolved,
    unresolvedOldReferences: oldRelations.unresolved,
    missingParentURLs: [...parents]
      .filter((p) => !collected.has(p))
      .sort()
      .map((p) => byPath.get(p)),
    readingOnlyURLs: [...collected].filter((p) => !parents.has(p)).sort(),
    missingOldURLs: [...old]
      .filter((p) => !collected.has(p))
      .sort()
      .map((p) => byPath.get(p)),
    missingVariantURLs: [...variants]
      .filter((p) => !collected.has(p))
      .sort()
      .map((p) => byPath.get(p)),
  };
}

export async function auditStrokeIndex({
  local,
  id,
  gate,
  dictionary,
  cancelled = () => false,
  print = () => {},
}) {
  if (!/^[A-Za-z0-9-]+$/.test(id))
    throw new Error('索引照合のrun IDが不正です');
  const file = path.join(local, 'kanji-audits', id, 'run.json');
  const run = await readJSON(file, {
    schemaVersion: 1,
    id,
    createdAt: new Date().toISOString(),
    queue: [
      { url: `${ORIGIN}/sakuin/soukakusu/1`, state: 'pending', attempts: 0 },
    ],
  });
  const save = () => writeJSON(file, run);
  await save();
  let activeJob;
  try {
    for (const job of run.queue) {
      activeJob = job;
      if (cancelled()) throw new Stop('Interrupted', 2);
      const stem = hash(job.url);
      let evidence = await readJSON(
        path.join(local, 'survey', `${stem}.json`),
        null,
      );
      if (job.state === 'done') {
        const saved = await fs.readFile(
          path.join(local, 'survey', `${stem}.html`),
          'utf8',
        );
        if (
          !evidence ||
          evidence.url !== job.url ||
          evidence.status !== 200 ||
          evidence.bodyFile !== `${stem}.html` ||
          evidence.bodyHash !== hash(saved) ||
          job.bodyHash !== evidence.bodyHash
        )
          throw new Error('受入済み索引の保存証跡が一致しません');
        const reparsed = extractStrokeIndex(saved, job.url);
        if (JSON.stringify(reparsed) !== JSON.stringify(job.parsed))
          throw new Error('受入済み索引の解析結果が一致しません');
        continue;
      }
      if (!evidence) {
        if (job.blocked)
          throw new Stop(`索引の拒否応答を保持しています: ${job.error}`);
        await gate.ensureRobots(ORIGIN);
        if (job.attempts >= 3) throw new Stop('索引取得の試行上限です');
        job.state = 'inflight';
        await save();
        const used = gate.used;
        try {
          const response = await gate.get(job.url);
          evidence = {
            ...response,
            body: undefined,
            bodyFile: `${stem}.html`,
            bodyHash: hash(response.body),
          };
          await atomicWrite(
            path.join(local, 'survey', evidence.bodyFile),
            response.body,
          );
          await writeJSON(path.join(local, 'survey', `${stem}.json`), evidence);
        } catch (error) {
          if (gate.used > used) job.attempts++;
          job.state = error.code === 2 ? 'pending' : 'failed';
          job.error = error.message;
          job.blocked = error.code === 3 && !error.retryable;
          await save();
          if (error.retryable && job.attempts < 3)
            await scheduleRetry(gate, job.attempts);
          throw error;
        }
        job.attempts++;
      }
      const body = await fs.readFile(
        path.join(local, 'survey', `${stem}.html`),
        'utf8',
      );
      if (
        evidence.status !== 200 ||
        evidence.url !== job.url ||
        evidence.bodyFile !== `${stem}.html` ||
        evidence.bodyHash !== hash(body)
      )
        throw new Error('索引の保存証跡が一致しません');
      job.parsed = extractStrokeIndex(body, job.url);
      for (const previous of run.queue.filter(
        (j) => j.state === 'done' && j.parsed.stroke === job.parsed.stroke,
      )) {
        if (
          previous.parsed.lastPage !== job.parsed.lastPage ||
          previous.parsed.records.some((r) =>
            job.parsed.records.some((s) => r.path === s.path),
          )
        )
          throw new Error('索引のページ範囲が変化したか、結果が反復しています');
      }
      Object.assign(job, {
        state: 'done',
        bodyHash: evidence.bodyHash,
        fetchedAt: evidence.fetchedAt,
        error: undefined,
      });
      const urls = [
        ...job.parsed.navigation,
        ...Array.from(
          { length: job.parsed.lastPage },
          (_, i) =>
            `${ORIGIN}/sakuin/soukakusu/${job.parsed.stroke}${i ? `/${i + 1}` : ''}`,
        ),
      ];
      for (const url of urls)
        if (!run.queue.some((j) => j.url === url))
          run.queue.push({ url, state: 'pending', attempts: 0 });
      await save();
      print({
        url: job.url,
        rows: job.parsed.records.length,
        done: run.queue.filter((j) => j.state === 'done').length,
        queued: run.queue.length,
      });
    }
    run.stopped = undefined;
  } catch (error) {
    if (activeJob && error.code !== 2) {
      activeJob.state = 'failed';
      activeJob.error = error.message;
    }
    run.stopped = { reason: error.message, at: new Date().toISOString() };
    await save();
    throw error;
  } finally {
    run.summary = auditSummary(run, dictionary);
    await save();
  }
  return run.summary;
}

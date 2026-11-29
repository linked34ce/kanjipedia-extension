import assert from 'node:assert/strict';
import test from 'node:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  extractAliasSearch,
  loadAliasProbeTargets,
} from '../collector/kanji-alias-probes.js';
import { hash, writeJSON } from '../collector/store.js';
import { kanjiSearchURL } from '../collector/kanji-seed.js';

const dictionary = {
  schemaVersion: 2,
  entries: { 俱: [{ path: '/kanji/0001663800' }] },
  images: { 'nw_0006.png': [{ path: '/kanji/0002189900' }] },
};
const html = (c, body, count = 1) =>
  `<ul id="resultCondition"><li>検索ワード：${c}</li><li>絞り込み：「漢字一字」</li><li>検索条件：「～と一致する」</li></ul><p id="resultCount">漢字一字：${count}件</p>${body}`;
const row =
  '<ul id="resultKanjiList"><li><a href="/kanji/0001663800">俱</a></li></ul>';

test('別表記の検索は原本内の候補記事だけを返し、検索語を対応表へ採用しない', () => {
  assert.deepEqual(extractAliasSearch(html('倶', row, 2), '倶', dictionary), {
    character: '倶',
    declared: 2,
    rows: 1,
    targets: ['/kanji/0001663800'],
  });
  const image =
    '<ul id="resultKanjiList"><li><a href="/kanji/0002189900"><img src="/common/images/kanji/60/nw_0006.png"></a></li></ul>';
  assert.deepEqual(
    extractAliasSearch(html('肓', image), '肓', dictionary).targets,
    ['/kanji/0002189900'],
  );
  for (const bad of [
    html('具', row),
    html('倶', row.replace('0001663800', '0000000000')),
    html('倶', row.replace('>俱<', '>倶<')),
    html('倶', image.replace('60/', '30/')),
    html('倶', row + '<div class="pagerSection"><a href="?page=2">2</a></div>'),
  ])
    assert.throws(() => extractAliasSearch(bad, '倶', dictionary), /別表記/);
});

test('エラー本文や一覧欠落を0件と扱わず、所定の正常0件だけを記録する', () => {
  const empty =
    '<p class="searchHit0">検索内容に一致するデータがありません。</p>';
  assert.deepEqual(extractAliasSearch(html('內', empty, 0), '內', dictionary), {
    character: '內',
    declared: 0,
    rows: 0,
    targets: [],
  });
  for (const bad of [
    '<h1>エラー</h1>',
    html('內', '', 0),
    html('內', row + empty, 0),
    html('內', '', 1),
  ])
    assert.throws(() => extractAliasSearch(bad, '內', dictionary), /別表記/);
});

test('保存検索のハッシュを検査し、候補記事を重複取得しない', async (t) => {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'kanjipedia-alias-probes-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'survey'));
  for (const character of ['倶', '俱']) {
    const url = kanjiSearchURL(character),
      stem = hash(url),
      body = html(character, row);
    await fs.writeFile(path.join(dir, 'survey', `${stem}.html`), body);
    await writeJSON(path.join(dir, 'survey', `${stem}.json`), {
      url,
      status: 200,
      bodyFile: `${stem}.html`,
      bodyHash: hash(body),
      fetchedAt: '2026-11-28T10:00:00Z',
    });
  }
  const result = await loadAliasProbeTargets(dir, dictionary, ['倶', '俱']);
  assert.deepEqual(result.urls, ['https://www.kanjipedia.jp/kanji/0001663800']);
  assert.equal(result.records.length, 2);
  const failedURL = kanjiSearchURL('葫'),
    failedStem = hash(failedURL),
    failedBody = '<h1>エラー</h1>';
  await fs.writeFile(
    path.join(dir, 'survey', `${failedStem}.html`),
    failedBody,
  );
  await writeJSON(path.join(dir, 'survey', `${failedStem}.json`), {
    url: failedURL,
    status: 500,
    bodyFile: `${failedStem}.html`,
    bodyHash: hash(failedBody),
    fetchedAt: '2026-11-28T10:00:00Z',
  });
  const failed = await loadAliasProbeTargets(dir, dictionary, ['葫']);
  assert.deepEqual(failed.urls, []);
  assert.equal(failed.records[0].state, 'http-error');
  assert.equal(
    failed.records[0].rows,
    undefined,
    '取得失敗を正常0件の記録へ変換しない',
  );
  await fs.appendFile(
    path.join(dir, 'survey', `${hash(kanjiSearchURL('倶'))}.html`),
    '破損',
  );
  await assert.rejects(
    loadAliasProbeTargets(dir, dictionary, ['倶']),
    /ハッシュ/,
  );
});

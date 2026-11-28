import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  extractStrokeIndex,
  strokeLocation,
  auditSummary,
  auditStrokeIndex,
} from '../collector/kanji-audit.js';
import { temporaryDirectory } from './helpers/files.js';
import { atomicWrite, hash, writeJSON } from '../collector/store.js';
import { confirmGradeVariant } from '../scripts/audit-grade-reference.js';

test('配当表の別字体は記事の異体字欄で確認し、本文での言及だけでは採用しない', () => {
  const html =
    '<p id="kanjiOyaji">𠮟</p><ul class="kanjiType"><li><div><ul><li><img alt="異体字"></li></ul><div class="kanjiSubArea"><p class="subKanji">叱</p></div></div></li></ul>';
  assert.equal(confirmGradeVariant(html, '𠮟', '叱'), true);
  assert.throws(() => confirmGradeVariant(html, '叱', '𠮟'), /見出し/);
  assert.throws(
    () =>
      confirmGradeVariant(
        html.replace('alt="異体字"', 'alt="旧字"'),
        '𠮟',
        '叱',
      ),
    /異体字関係/,
  );
  assert.throws(
    () =>
      confirmGradeVariant(
        '<p id="kanjiOyaji">𠮟</p><p>叱という文字もある</p>',
        '𠮟',
        '叱',
      ),
    /異体字関係/,
  );
});

const url = 'https://www.kanjipedia.jp/sakuin/soukakusu/1';
const fixture = (rows, pager = '') =>
  `<title>一画 | 総画数索引 | 漢字ペディア</title><ul id="soukakusuList"><li><a href="/sakuin/soukakusu/1">一画～九画</a></li></ul><ul id="soukakusuChildList"><li class="current"><a href="/sakuin/soukakusu/1">一画</a></li></ul><dl id="soukakusuResultList"><dt>部首</dt><dd><ul>${rows}</ul></dd></dl>${pager}`;
const row = '<li><a href="/kanji/0000209400/">一</a></li>';

test('総画数索引は親字と旧字を分離し、注記や添字を字の一部にしない', () => {
  const parsed = extractStrokeIndex(
    fixture(
      row +
        '<li><a href="/kanji/other/0003504400/"><sup>▼</sup>剩<sub>剰</sub></a></li>',
    ),
    url,
  );
  assert.deepEqual(parsed.records, [
    { path: '/kanji/0000209400', kind: 'parent', character: '一' },
    {
      path: '/kanji/other/0003504400',
      kind: 'old',
      character: '剩',
      parentDisplay: '剰',
      parentImages: [],
    },
  ]);
  const empty =
    fixture('')
      .replace(
        /<dl[^]*<\/dl>/,
        '<p id="questionBtn"></p><h3>一画</h3><div class="pagerSection"><ul></ul></div><div id="jumpSection"></div>',
      )
      .replace(
        '<ul id="soukakusuList">',
        '<div id="contentsWrapper"><ul id="soukakusuList">',
      ) + '</div>';
  assert.equal(extractStrokeIndex(empty, url).records.length, 0);
  assert.throws(
    () =>
      extractStrokeIndex(
        empty.replace('<ul></ul>', '<ul></ul><p>エラー</p>'),
        url,
      ),
    /構造/,
  );
  assert.throws(() => extractStrokeIndex(fixture(''), url), /項目構造/);
  for (const bad of [
    'https://evil.test/sakuin/soukakusu/1',
    '/sakuin/soukakusu/40',
    '/sakuin/soukakusu/1?x=1',
  ])
    assert.throws(() => strokeLocation(bad), /URL/);
  for (const html of [
    '<title>エラー</title>',
    fixture(row + row),
    fixture('<li><a href="https://evil.test/kanji/0000209400/">一</a></li>'),
    fixture('<li><a href="/kanji/other/0003504400/"><sup>▼</sup>剩</a></li>'),
  ])
    assert.throws(() => extractStrokeIndex(html, url), /索引/);
});

test('索引の反復ページを現在ページ表示で拒否し、画像文字を文字コードへ変換しない', () => {
  const html = fixture(
    '<li><a href="/kanji/other/0001876000/"><sup>▼</sup><img src="/common/images/kanji/30/pr_6770.png"><sub>傑</sub></a></li>',
    '<div class="pagerSection"><li class="pageOn current">1</li><a href="/sakuin/soukakusu/1/2" rel="last">最後</a></div>',
  );
  const parsed = extractStrokeIndex(html, url);
  assert.equal(parsed.lastPage, 2);
  assert.equal(parsed.records[0].image, '/common/images/kanji/30/pr_6770.png');
  assert.equal(parsed.records[0].character, undefined);
  assert.throws(() => extractStrokeIndex(html, url + '/2'), /現在ページ/);
});

test('索引と読み検索の差分はURL集合で求め、未取得範囲を完了にしない', () => {
  const summary = auditSummary(
    {
      queue: [
        {
          state: 'done',
          parsed: {
            stroke: 1,
            page: 1,
            records: [
              { kind: 'parent', path: '/kanji/0000209400' },
              { kind: 'parent', path: '/kanji/0000578500' },
              { kind: 'old', path: '/kanji/other/0003504400' },
            ],
          },
        },
      ],
    },
    {
      entries: {
        一: [{ path: '/kanji/0000209400' }],
        別: [{ path: '/kanji/0000000001' }],
      },
    },
  );
  assert.equal(summary.complete, false);
  assert.deepEqual(summary.missingParentURLs, [
    { kind: 'parent', path: '/kanji/0000578500' },
  ]);
  assert.deepEqual(summary.readingOnlyURLs, ['/kanji/0000000001']);
  assert.equal(summary.missingOldURLs.length, 1);
});

test('保存済み索引を追加要求なしで再利用し、本文改変時は停止する', async (t) => {
  const local = await temporaryDirectory(t);
  const stem = hash(url),
    body = fixture(row);
  await atomicWrite(path.join(local, 'survey', stem + '.html'), body);
  await writeJSON(path.join(local, 'survey', stem + '.json'), {
    url,
    status: 200,
    bodyFile: stem + '.html',
    bodyHash: hash(body),
  });
  const options = {
    local,
    id: 'test',
    dictionary: { entries: {} },
    gate: { ensureRobots: () => assert.fail('保存済み索引では要求しない') },
  };
  const result = await auditStrokeIndex(options);
  assert.equal(result.parentURLs, 1);
  await atomicWrite(path.join(local, 'survey', stem + '.html'), body + '改変');
  await assert.rejects(auditStrokeIndex(options), /保存証跡/);
});

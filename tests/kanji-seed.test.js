import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { temporaryDirectory } from './helpers/files.js';
import {
  kanjiSearchURL,
  extractKanjiExact,
  verifyKanjiSeed,
  exportKanjiSeed,
} from '../collector/kanji-seed.js';
import { hash, writeJSON, readJSON } from '../collector/store.js';

// 実サイトの断片を複製せず、検証対象の構造を合成する。
const search = (character, entryPath) =>
  `<ul id="resultCondition"><li>検索ワード：${character}</li><li>絞り込み：「漢字一字」</li><li>検索条件：「～と一致する」</li></ul><p id="resultCount">漢字一字：1件</p><ul id="resultKanjiList"><li><a href="${entryPath}">${character}</a><ul><li>読み</li></ul></li></ul><div class="pagerSection"><ul></ul></div>`;
const origin = 'https://www.kanjipedia.jp';
const wordURL = `${origin}/kotoba/0007016000`;

async function saveEvidence(directory, url, body, overrides = {}) {
  const id = hash(url);

  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, `${id}.html`), body);
  await writeJSON(path.join(directory, `${id}.json`), {
    url,
    status: 200,
    bodyFile: `${id}.html`,
    bodyHash: hash(body),
    fetchedAt: '2026-11-18T00:00:00.000Z',
    ...overrides,
  });
}

async function fixture(t) {
  const directory = await temporaryDirectory(t);
  const local = path.join(directory, 'local');
  const survey = path.join(local, 'survey');

  await saveEvidence(
    survey,
    wordURL,
    '<div id="kotobaArea"><p><sup>▲</sup>螺旋</p><p class="kotobaYomi">ラセン</p></div><p id="kotobaOyaji"><a href="/kanji/0007015300">螺</a></p>',
  );

  for (const [character, entryPath] of [
    ['螺', '/kanji/0007015300'],
    ['旋', '/kanji/0004072600'],
  ]) {
    await saveEvidence(
      survey,
      kanjiSearchURL(character),
      search(character, entryPath),
    );
    await saveEvidence(
      survey,
      `${origin}${entryPath}`,
      `<p id="kanjiOyaji">${character}</p>`,
    );
  }

  return { directory, local, survey };
}

test('確認済みの単一漢字結果から文字とURLだけを抽出する', () => {
  assert.deepEqual(extractKanjiExact(search('螺', '/kanji/0007015300'), '螺'), {
    character: '螺',
    path: '/kanji/0007015300',
    rawDisplay: '螺',
  });

  for (const [label, html, reason] of [
    ['条件違い', search('旋', '/kanji/0004072600'), /条件/],
    ['空本文', '', /条件/],
    [
      '未確認の0件',
      search('螺', '/kanji/0007015300').replace('：1件', '：0件'),
      /単一結果/,
    ],
    [
      '未確認の複数件',
      search('螺', '/kanji/0007015300').replace('：1件', '：2件'),
      /単一結果/,
    ],
    [
      '外部URL',
      search('螺', 'https://evil.test/kanji/0007015300'),
      /文字またはURL/,
    ],
    [
      '未知の画像表記',
      search('螺', '/kanji/0007015300').replace(
        '>螺</a>',
        '><img alt="螺"></a>',
      ),
      /文字またはURL/,
    ],
    [
      '件数にないページャー',
      search('螺', '/kanji/0007015300').replace(
        '<ul></ul>',
        '<a href="?page=2">2</a>',
      ),
      /単一結果/,
    ],
    ['未知の項目URL', search('螺', '/kanji/00070153000'), /文字またはURL/],
  ])
    assert.throws(() => extractKanjiExact(html, '螺'), reason, label);
});

test('検索・漢字本文・先頭漢字を照合し、原本と出典を専用の部分世代へ保存する', async (t) => {
  const { directory, local, survey } = await fixture(t);
  const records = await verifyKanjiSeed(survey);

  assert.deepEqual(
    records.map(({ character, path }) => [character, path]),
    [
      ['螺', '/kanji/0007015300'],
      ['旋', '/kanji/0004072600'],
    ],
  );

  const result = await exportKanjiSeed({
    local,
    dataDirectory: path.join(directory, 'data'),
  });
  const manifest = await readJSON(path.join(result.directory, 'manifest.json'));
  const body = await fs.readFile(
    path.join(result.directory, 'dictionary.json'),
  );

  assert.equal(manifest.complete, false);
  assert.equal(manifest.sha256, hash(body));
  assert.equal(manifest.uniqueURLs, 2);
  assert.deepEqual(manifest.coverage.characters, ['螺', '旋']);
  assert.ok(manifest.coverage.missing.length);
  assert.ok(manifest.coverage.pending.length);
  assert.deepEqual(await fs.readdir(path.join(directory, 'data')), ['partial']);
  assert.equal(
    (
      await readJSON(
        path.join(local, 'kanji-runs', result.runId, 'records.json'),
      )
    )[0].sources.length,
    3,
  );
});

for (const [label, url, replacement, overrides, reason] of [
  ['本文改変', kanjiSearchURL('螺'), '改変', null, /ハッシュ/],
  ['失敗応答', kanjiSearchURL('螺'), null, { status: 503 }, /正常応答/],
  [
    '項目の別字',
    `${origin}/kanji/0004072600`,
    '<p id="kanjiOyaji">施</p>',
    {},
    /項目文字/,
  ],
  [
    '先頭リンクの矛盾',
    wordURL,
    '<div id="kotobaArea"><p>▲螺旋</p></div><p id="kotobaOyaji"><a href="/kanji/0000000001">螺</a></p>',
    {},
    /先頭漢字リンク/,
  ],
])
  test(`保存資料の${label}を拒否して出力を作らない`, async (t) => {
    const { directory, local, survey } = await fixture(t);
    const id = hash(url);
    const original = await fs.readFile(path.join(survey, `${id}.html`), 'utf8');

    if (overrides)
      await saveEvidence(survey, url, replacement ?? original, overrides);
    else await fs.writeFile(path.join(survey, `${id}.html`), replacement);

    const dataDirectory = path.join(directory, 'data');

    await assert.rejects(exportKanjiSeed({ local, dataDirectory }), reason);
    await assert.rejects(fs.access(dataDirectory), { code: 'ENOENT' });
    await assert.rejects(fs.access(path.join(local, 'kanji-runs')), {
      code: 'ENOENT',
    });
  });

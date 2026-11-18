import test from 'node:test';
import assert from 'node:assert/strict';
import {
  glyphImageKey,
  chooseKanjiImageCandidate,
  stableKanjiDictionary,
  chooseKanjiCandidate,
} from '../shared/kanji.js';
import { validateDictionary } from '../scripts/dictionary.js';
import { extractKanjiReading } from '../collector/kanji-extract.js';
import { kanjiRow, kanjiSearchFixture } from './fixtures/kanji-search.js';
import {
  createRun,
  reportRun,
  processRun,
  exportRun,
} from '../collector/run.js';
import { temporaryDirectory } from './helpers/files.js';
import { writeJSON, readJSON, hash } from '../collector/store.js';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { linkKotobaDocument } from '../extension/kotoba-source.js';

const image = '<img src="/common/images/kanji/60/std_8D0F.png">';
const record = { imageKey: 'std_8D0F.png', path: '/kanji/0000408700' };
const dictionary = {
  schemaVersion: 2,
  entries: {},
  images: { 'std_8D0F.png': [{ path: '/kanji/0000408700' }] },
};

test('確認したサイズの標準字体画像を同じ不透明な識別子として扱い、Unicodeへ変換しない', () => {
  for (const size of [16, 60, 120, 180])
    assert.equal(
      glyphImageKey(
        `https://www.kanjipedia.jp/common/images/kanji/${size}/std_8D0F.png`,
      ),
      'std_8D0F.png',
    );

  for (const source of [
    '/common/images/kanji/99/std_8D0F.png',
    '/common/images/kanji/60/std_8D0F.png?x=1',
    '/common/images/kanji/60/std_8D0F.png#',
    '/common/images/kanji/60/std_8D0F.png\n',
    '/common/images/kanji/60/../std_8D0F.png',
    'https://evil.test/common/images/kanji/60/std_8D0F.png',
    'data:image/png;base64,AAAA',
    'std_8D0F.png',
    null,
  ])
    assert.equal(glyphImageKey(source), null, String(source));

  assert.equal(
    chooseKanjiImageCandidate(
      dictionary,
      '/common/images/kanji/60/std_8D0F.png',
    ),
    '/kanji/0000408700',
  );
  assert.equal(chooseKanjiCandidate(dictionary, '贏'), null);
  assert.equal(
    chooseKanjiImageCandidate(
      dictionary,
      '/common/images/kanji/60/std_E598.png',
    ),
    null,
  );
});

test('画像の単一URLだけを選び、同じ識別子の複数URLと危険URLは保留する', () => {
  const ambiguous = {
    ...dictionary,
    images: {
      'std_8D0F.png': [
        { path: '/kanji/0000408700' },
        { path: '/kanji/0000000001' },
      ],
    },
  };

  assert.equal(
    chooseKanjiImageCandidate(
      ambiguous,
      '/common/images/kanji/60/std_8D0F.png',
    ),
    null,
  );
  assert.equal(
    chooseKanjiImageCandidate(
      {
        ...dictionary,
        images: {
          'std_8D0F.png': [{ path: 'https://evil.test/kanji/0000408700' }],
        },
      },
      '/common/images/kanji/60/std_8D0F.png',
    ),
    null,
  );
});

test('読み検索で確認したnw画像を不透明な識別子で保存し、元の画像をリンク化する', async (t) => {
  const markup = '<img src="/common/images/kanji/60/nw_0002.png">';
  const parsed = extractKanjiReading(
    kanjiSearchFixture({ prefix: 'と', rows: kanjiRow(markup, '0001806600') }),
    { prefix: 'と', page: 1 },
  );
  const data = stableKanjiDictionary(parsed.records);

  assert.deepEqual(data, {
    schemaVersion: 2,
    entries: {},
    images: { 'nw_0002.png': [{ path: '/kanji/0001806600' }] },
  });
  assert.deepEqual(parsed.diagnostics, []);
  await validateDictionary(data, { kanji: true });

  const document = imagePage(t, markup);
  const original = document.querySelector('img');

  assert.equal(linkKotobaDocument(document, data), 1);
  assert.equal(
    document.querySelector('a').href,
    'https://www.kanjipedia.jp/kanji/0001806600',
  );
  assert.equal(document.querySelector('a').firstElementChild, original);
});

test('nw画像の未知サイズ・不正な番号・外部URL・クエリーは採用しない', () => {
  assert.equal(
    glyphImageKey(
      'https://www.kanjipedia.jp/common/images/kanji/60/nw_0004.png',
    ),
    'nw_0004.png',
  );

  for (const source of [
    '/common/images/kanji/120/nw_0002.png',
    '/common/images/kanji/60/nw_002.png',
    '/common/images/kanji/60/nw_00002.png',
    '/common/images/kanji/60/nw_0002.png?x=1',
    '/common/images/kanji/60/nw_0002.png\n',
    'https://evil.test/common/images/kanji/60/nw_0002.png',
  ])
    assert.equal(glyphImageKey(source), null, source);
});

test('通常字と画像を別表で安定生成し、確認済みの同じURLの両表現を保持する', async () => {
  const records = [
    record,
    { character: '贏', path: '/kanji/0000408700' },
    record,
  ];
  const result = stableKanjiDictionary(records);

  assert.deepEqual(result, {
    schemaVersion: 2,
    entries: { 贏: [{ path: '/kanji/0000408700' }] },
    images: dictionary.images,
  });
  assert.equal(
    JSON.stringify(result),
    JSON.stringify(stableKanjiDictionary(records.toReversed())),
  );
  await validateDictionary(result, { kanji: true });
  await validateDictionary({ schemaVersion: 1, entries: {} }, { kanji: true });
  assert.throws(
    () =>
      stableKanjiDictionary([
        record,
        { imageKey: 'std_8DEB.png', path: '/kanji/0000408700' },
      ]),
    /異なる文字または画像/,
  );
});

test('画像用スキーマは識別子・候補とバージョンを検証する', async () => {
  for (const invalid of [
    { schemaVersion: 1, entries: {}, images: dictionary.images },
    { schemaVersion: 2, entries: {} },
    {
      schemaVersion: 2,
      entries: {},
      images: { '../8D0F.png': [{ path: '/kanji/0000408700' }] },
    },
    {
      schemaVersion: 2,
      entries: {},
      images: { 'std_8D0F.png': [{ path: '/kotoba/0000409200' }] },
    },
    { schemaVersion: 2, entries: {}, images: { 'std_8D0F.png': [] } },
  ])
    await assert.rejects(
      validateDictionary(invalid, { kanji: true }),
      /schema|画像のキー/,
    );

  await assert.rejects(
    validateDictionary(
      {
        ...dictionary,
        images: {
          ...dictionary.images,
          'std_8DEB.png': [{ path: '/kanji/0000408700' }],
        },
      },
      { kanji: true },
    ),
    /異なる画像/,
  );
});

test('検索の画像アンカーから確認済みの画像識別子とURLを抽出する', () => {
  const parsed = extractKanjiReading(
    kanjiSearchFixture({ rows: kanjiRow(image, '0000408700') }),
    { prefix: 'あ', page: 1 },
  );

  assert.deepEqual(
    parsed.records.map(({ imageKey, imagePath, path }) => ({
      imageKey,
      imagePath,
      path,
    })),
    [
      {
        imageKey: 'std_8D0F.png',
        imagePath: '/common/images/kanji/60/std_8D0F.png',
        path: '/kanji/0000408700',
      },
    ],
  );
  assert.deepEqual(parsed.diagnostics, []);
  assert.equal(parsed.rowCount, 1);
});

test('未知画像・外部画像・画像と文字の混在・入れ子・srcsetは元の診断を残す', () => {
  for (const markup of [
    '<img alt="贏">',
    '<img src="https://evil.test/common/images/kanji/60/std_8D0F.png">',
    `${image}贏`,
    `<span>${image}</span>`,
    '<img src="/common/images/kanji/60/std_8D0F.png" srcset="other.png 2x">',
  ]) {
    const parsed = extractKanjiReading(
      kanjiSearchFixture({ rows: kanjiRow(markup, '0000408700') }),
      { prefix: 'あ', page: 1 },
    );

    assert.deepEqual(parsed.records, []);
    assert.equal(parsed.diagnostics.length, 1);
    assert.equal(parsed.diagnostics[0].path, '/kanji/0000408700');
  }
});

test('同じURLの画像同士の矛盾を検出し、通常字と確認済み画像の併存は許す', () => {
  const run = createRun([{ prefix: 'あ' }], { kind: 'kanji' });
  const job = run.queue[0];

  job.parsed = {
    total: 2,
    lastPage: 1,
    rowCount: 2,
    diagnostics: [],
    records: [record, { character: '贏', path: record.path }],
  };
  assert.deepEqual(reportRun(run).conflicts, []);
  job.parsed.records.push({ imageKey: 'std_8DEB.png', path: record.path });
  assert.deepEqual(reportRun(run).conflicts, [record.path]);
});

test('保存した検索から画像候補を追加HTTPなしで復元し、画像付き原本とmanifestを出力する', async (t) => {
  const directory = await temporaryDirectory(t);
  const run = createRun([{ prefix: 'あ' }], { kind: 'kanji' });
  const body = kanjiSearchFixture({ rows: kanjiRow(image, '0000408700') });

  await writeJSON(path.join(directory, 'run/3042-1.response.json'), {
    body,
    bodyHash: hash(body),
    status: 200,
    url: 'https://www.kanjipedia.jp/search?k=あ&ky=1&sk=leftHand',
    fetchedAt: '2026-11-18T00:00:00Z',
  });
  assert.equal(
    (await processRun(run, path.join(directory, 'run'), null)).complete,
    true,
  );

  const result = await exportRun(run, path.join(directory, 'data'));

  assert.deepEqual(
    await readJSON(path.join(result.directory, 'dictionary.json')),
    dictionary,
  );
  assert.equal(result.schemaVersion, 2);
  assert.equal(result.imageKeys, 1);
  assert.equal(result.ambiguousImages, 0);
  assert.equal(result.unresolved, 0);
});

test('受入済みページだけの再解析で画像候補を復元し、保留ページと未完了状態は保つ', async (t) => {
  const directory = await temporaryDirectory(t);
  const run = createRun([{ prefix: 'あ' }], { kind: 'kanji' });
  const body = kanjiSearchFixture({
    total: 4,
    last: 2,
    rows: kanjiRow(image, '0000408700') + kanjiRow('螺', '0007015300'),
  });

  Object.assign(run.queue[0], {
    state: 'done',
    bodyFile: '3042-1.html',
    bodyHash: hash(body),
    parsed: {
      total: 4,
      lastPage: 2,
      rowCount: 2,
      records: [],
      diagnostics: [{ path: record.path, diagnostic: 'image-glyph' }],
    },
  });
  run.queue.push({
    prefix: 'あ',
    page: 2,
    conditions: 'ky=1&sk=leftHand',
    state: 'failed',
    bodyFile: '3042-2.html',
    attempts: 1,
    error: '以前からの保留',
    parsed: {
      total: 4,
      lastPage: 2,
      rowCount: 1,
      records: [],
      diagnostics: [{ path: '/kanji/0000000001', diagnostic: 'image-glyph' }],
    },
  });
  const held = structuredClone(run.queue[1]);

  await writeJSON(path.join(directory, '3042-1.response.json'), {
    body,
    bodyHash: hash(body),
    status: 200,
    url: 'https://www.kanjipedia.jp/search?k=あ&ky=1&sk=leftHand',
    fetchedAt: '2026-11-18T00:00:00Z',
  });

  const report = await processRun(run, directory, null, {
    reparse: true,
    acceptedOnly: true,
  });

  assert.equal(report.complete, false);
  assert.deepEqual(run.queue[1], held);
  assert.equal(report.unresolved, 0);
  assert.equal(run.queue[0].parsed.records[0].imageKey, 'std_8D0F.png');
  assert.deepEqual(report.prefixes[0].failedPages, [2]);
});

function imagePage(t, markup, head = '') {
  const dom = new JSDOM(
    `${head}<div id="kotobaArea"><p id="heading">${markup}</p><p class="kotobaYomi">あまる</p></div>`,
    { url: 'https://www.kanjipedia.jp/kotoba/0000409200' },
  );

  t.after(() => dom.window.close());

  return dom.window.document;
}

test('画像の字形・属性・要素とイベントを保持して一字分を同一タブのリンクにする', (t) => {
  const document = imagePage(t, `<sup>▲</sup>${image}る`);
  const img = document.querySelector('img');
  const before = img.outerHTML;
  let events = 0;

  img.addEventListener('proof', () => events++);
  assert.equal(linkKotobaDocument(document, dictionary), 1);
  const anchor = document.querySelector('a');

  assert.equal(anchor.href, 'https://www.kanjipedia.jp/kanji/0000408700');
  assert.equal(anchor.target, '');
  assert.equal(anchor.firstElementChild, img);
  assert.equal(img.outerHTML, before);
  assert.equal(anchor.getAttribute('aria-label'), '漢字項目を開く');
  assert.equal(document.getElementById('heading').textContent, '▲る');
  img.dispatchEvent(new document.defaultView.Event('proof'));
  assert.equal(events, 1);
  assert.equal(linkKotobaDocument(document, dictionary), 0);
  assert.equal(document.querySelectorAll('a a').length, 0);
});

test('同じ画像の反復と既存リンクを区別し、altをURLの根拠にしない', (t) => {
  const document = imagePage(
    t,
    `${image}${image}<a href="/existing">${image}</a><img alt="贏" src="unknown.png">`,
  );
  const original = document.querySelector('a');

  assert.equal(linkKotobaDocument(document, dictionary), 2);
  assert.equal(document.querySelector('a[href="/existing"]'), original);
  assert.equal(document.querySelectorAll('a[data-kanjipedia-image]').length, 2);
  assert.equal(
    document.querySelector('img[alt="贏"]').parentElement.id,
    'heading',
  );
});

test('曖昧な画像・srcset・外部base・未知の入れ子は変更しない', (t) => {
  const ambiguous = {
    ...dictionary,
    images: {
      'std_8D0F.png': [
        { path: '/kanji/0000408700' },
        { path: '/kanji/0000000001' },
      ],
    },
  };
  const cases = [
    [image, ambiguous, ''],
    [image.replace('>', ' srcset="other.png 2x">'), dictionary, ''],
    [image, dictionary, '<base href="https://evil.test/">'],
    [`<ruby>${image}</ruby>`, dictionary, ''],
    ['<img src="/common/images/kanji/99/std_8D0F.png">', dictionary, ''],
  ];

  for (const [markup, data, head] of cases) {
    const document = imagePage(t, markup, head);
    const before = document.body.innerHTML;

    assert.equal(linkKotobaDocument(document, data), 0);
    assert.equal(document.body.innerHTML, before);
  }
});

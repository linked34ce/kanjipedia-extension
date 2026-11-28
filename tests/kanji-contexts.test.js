import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import {
  chooseContextualKanji,
  validateKanjiContexts,
} from '../shared/kanji-contexts.js';
import { linkKotobaDocument } from '../extension/kotoba-source.js';
import {
  articleContexts,
  reviewedWordContexts,
} from '../collector/kanji-contexts.js';
import { temporaryDirectory } from './helpers/files.js';
import { writeJSON, readJSON, hash } from '../collector/store.js';
import { buildExtension } from '../scripts/build.js';
import { loadDictionary } from '../scripts/dictionary.js';
import { createRun, exportRun } from '../collector/run.js';

const gei = '/kanji/0001828800';
const un = '/kanji/0000365500';
const dictionary = {
  schemaVersion: 1,
  entries: {
    芸: [{ path: un }, { path: gei }],
    園: [{ path: '/kanji/0000462400' }],
    閣: [{ path: '/kanji/0000910200' }],
  },
};
const contexts = {
  schemaVersion: 1,
  entries: [
    {
      heading: '園芸',
      reading: 'エンゲイ',
      character: '芸',
      index: 1,
      path: gei,
    },
    {
      heading: '芸閣',
      reading: 'ウンカク',
      character: '芸',
      index: 0,
      path: un,
    },
  ],
};

function page(t, heading, reading, sidebar = '') {
  const dom = new JSDOM(
    `<div id="kotobaArea"><p>${heading}</p><p class="kotobaYomi">${reading}</p></div>${sidebar}`,
    { url: 'https://www.kanjipedia.jp/kotoba/0000462900' },
  );
  t.after(() => dom.window.close());
  return dom.window.document;
}
const sidebar = (target) =>
  `<div id="kotobaOyajiSection"><p id="kotobaOyaji"><a href="${target}">芸</a></p></div>`;

test('字形衝突は表記・読み・出現位置に一致した候補と先頭漢字の根拠だけで解決する', () => {
  assert.equal(
    chooseContextualKanji(dictionary, '芸', {
      heading: '園芸',
      reading: 'えんげい',
      index: 1,
      contexts,
    }),
    gei,
  );
  assert.equal(
    chooseContextualKanji(dictionary, '芸', {
      heading: '芸閣',
      reading: 'ウンカク',
      index: 0,
      contexts,
    }),
    un,
  );
  assert.equal(
    chooseContextualKanji(dictionary, '芸', { firstPath: gei }),
    gei,
  );
  assert.equal(
    chooseContextualKanji(dictionary, '芸', {
      heading: '未知芸',
      reading: 'ゲイ',
      index: 2,
      contexts,
    }),
    null,
  );
  assert.equal(
    chooseContextualKanji(dictionary, '芸', {
      heading: '園芸',
      reading: 'ウンゲイ',
      index: 1,
      contexts,
    }),
    null,
  );
  assert.equal(
    chooseContextualKanji(dictionary, '芸', {
      heading: '園芸',
      reading: 'エンゲイ',
      index: 0,
      contexts,
    }),
    null,
  );
  assert.equal(
    chooseContextualKanji(dictionary, '芸', {
      heading: '園芸',
      reading: 'エンゲイ',
      index: 1,
      contexts,
      firstPath: un,
    }),
    null,
  );
  assert.equal(
    chooseContextualKanji(dictionary, '芸', {
      firstPath: 'https://evil.test/kanji/0001828800',
    }),
    null,
  );
});

test('園芸の2字目と注記付き芸閣の1字目を別項目へリンクし、注記と既存要素を保つ', (t) => {
  for (const [heading, reading, target, index] of [
    ['園芸', 'エンゲイ', gei, 1],
    ['<sup>▲</sup>芸閣', 'ウンカク', un, 0],
  ]) {
    const d = page(t, heading, reading);
    const original = d.querySelector('sup');
    assert.equal(linkKotobaDocument(d, dictionary, contexts), 2);
    assert.equal(
      d.querySelectorAll('a[data-kanjipedia-kanji]')[index].pathname,
      target,
    );
    assert.equal(d.querySelector('sup'), original);
    assert.equal(linkKotobaDocument(d, dictionary, contexts), 0);
  }
});

test('同じ語の2つの芸を位置で分け、未登録の先頭字は既存参照だけで解決する', (t) => {
  const records = {
    schemaVersion: 1,
    entries: [
      {
        heading: '芸芸',
        reading: 'ウンゲイ',
        character: '芸',
        index: 0,
        path: un,
      },
      {
        heading: '芸芸',
        reading: 'ウンゲイ',
        character: '芸',
        index: 1,
        path: gei,
      },
    ],
  };
  const d = page(t, '<sup>▲</sup>芸芸', 'ウンゲイ', sidebar(un));
  assert.equal(linkKotobaDocument(d, dictionary, records), 2);
  assert.deepEqual(
    [...d.querySelectorAll('#kotobaArea a')].map((a) => a.pathname),
    [un, gei],
  );
  const unknown = page(t, '芸未登録', 'ゲイ', sidebar(gei));
  assert.equal(linkKotobaDocument(unknown, dictionary), 1);
  assert.equal(unknown.querySelector('#kotobaArea a').pathname, gei);
  const conflict = page(t, '芸閣', 'ウンカク', sidebar(gei));
  linkKotobaDocument(conflict, dictionary, contexts);
  assert.equal(conflict.querySelector('#kotobaArea a').textContent, '閣');
});

test('文脈対応表は候補にないURL・位置の不一致・余分な本文・重複を拒否する', () => {
  assert.equal(validateKanjiContexts(contexts, dictionary), contexts);
  for (const patch of [
    { path: '/kanji/0000000001' },
    { path: 'https://evil.test/kanji/0001828800' },
    { index: 0 },
    { body: '本文' },
    { character: '園' },
  ])
    assert.throws(
      () =>
        validateKanjiContexts(
          { schemaVersion: 1, entries: [{ ...contexts.entries[0], ...patch }] },
          dictionary,
        ),
      /文脈/,
    );
  assert.throws(
    () =>
      validateKanjiContexts(
        {
          schemaVersion: 1,
          entries: [contexts.entries[0], contexts.entries[0]],
        },
        dictionary,
      ),
    /重複/,
  );
});

test('記事の明示された掲載語と下つきから文脈を抽出し、無関係なリンクを拾わない', () => {
  const html =
    '<p id="kanjiOyaji">芸</p><div id="additionalInformation"><dd><ul><li><a href="/kotoba/0000365800"><sup>▲</sup>芸閣(ウンカク)</a></li></ul></dd></div><a href="/kotoba/0000000001">芸偽(ゲイニセ)</a><ul><li><h4><img alt="下つき"></h4><div><p>園芸(エンゲイ)</p></div></li></ul>';
  assert.deepEqual(
    articleContexts(html, '芸', gei).map((r) => r.heading),
    ['芸閣', '園芸'],
  );
  assert.deepEqual(
    reviewedWordContexts(
      '<div id="kotobaArea"><p>多芸は無芸</p><p class="kotobaYomi">タゲイはムゲイ</p></div>',
      '芸',
      gei,
    ).map((r) => r.index),
    [1, 4],
  );
  assert.throws(() => articleContexts(html, '別', gei), /見出し/);
});

test('文脈表を同梱JSへ復元し、ハッシュ不一致や不正候補で既存生成物を変更しない', async (t) => {
  const dir = await temporaryDirectory(t);
  const word = path.join(dir, 'word/dictionary.json');
  const input = path.join(dir, 'kanji/dictionary.json');
  const contextual = path.join(dir, 'kanji/contexts.json');
  const manifest = path.join(dir, 'kanji/manifest.json');
  await writeJSON(word, { schemaVersion: 1, entries: {} });
  await writeJSON(input, dictionary);
  await writeJSON(contextual, contexts);
  await writeJSON(manifest, {
    sha256: hash(await fs.readFile(input)),
    contextsSha256: hash(await fs.readFile(contextual)),
  });
  const output = path.join(dir, 'extension');
  await buildExtension({ input: word, kanjiInput: input, output });
  const bytes = await fs.readFile(path.join(output, 'kanji-data.js'));
  const sandbox = vm.createContext({});
  vm.runInContext(bytes.toString(), sandbox);
  assert.deepEqual(
    JSON.parse(JSON.stringify(sandbox.__KANJIPEDIA_KANJI_CONTEXTS__)),
    contexts,
  );
  await writeJSON(contextual, { ...contexts, entries: [] });
  await assert.rejects(
    buildExtension({ input: word, kanjiInput: input, output }),
    /文脈.*ハッシュ/,
  );
  assert.deepEqual(
    await fs.readFile(path.join(output, 'kanji-data.js')),
    bytes,
  );
});

test('漢字runの出力は文脈表とハッシュを保持して基準世代として再読込できる', async (t) => {
  const dir = await temporaryDirectory(t);
  const run = createRun([{ prefix: 'げ' }], { kind: 'kanji' });
  run.baseRecords = [{ character: '芸', path: un }];
  Object.assign(run.queue[0], {
    state: 'done',
    parsed: {
      total: 1,
      page: 1,
      lastPage: 1,
      rowCount: 1,
      records: [{ character: '芸', path: gei }],
      diagnostics: [],
    },
  });
  run.contexts = { schemaVersion: 1, entries: [contexts.entries[1]] };
  const result = await exportRun(run, dir);
  const stored = await readJSON(path.join(result.directory, 'contexts.json'));
  assert.deepEqual(stored, run.contexts);
  assert.equal(
    result.contextsSha256,
    hash(await fs.readFile(path.join(result.directory, 'contexts.json'))),
  );
  assert.equal(
    (
      await loadDictionary(path.join(result.directory, 'dictionary.json'), {
        kanji: true,
      })
    ).dictionary.entries.芸.length,
    2,
  );
});

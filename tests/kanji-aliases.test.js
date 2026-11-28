import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { temporaryDirectory } from './helpers/files.js';
import { hash, writeJSON, readJSON } from '../collector/store.js';
import {
  validateKanjiAliases,
  mergeKanjiAliases,
} from '../shared/kanji-aliases.js';
import { aliasesFromRelations } from '../collector/kanji-aliases.js';
import {
  chooseKanjiCandidate,
  chooseKanjiImageCandidate,
} from '../shared/kanji.js';
import { linkKotobaDocument } from '../extension/kotoba-source.js';
import { buildExtension } from '../scripts/build.js';
import { packageData } from '../scripts/package-data.js';
import { createRun, exportRun } from '../collector/run.js';
import { loadDictionary } from '../scripts/dictionary.js';

const dictionary = {
  schemaVersion: 1,
  entries: {
    国: [{ path: '/kanji/0002320100' }],
    芸: [{ path: '/kanji/0000365500' }, { path: '/kanji/0001828800' }],
  },
};
const aliases = {
  schemaVersion: 2,
  entries: {
    國: [{ path: '/kanji/0002320100' }],
    藝: [{ path: '/kanji/0001828800' }],
  },
  images: {
    '/common/images/kanji/30/pr_570B.png': [{ path: '/kanji/0002320100' }],
  },
};

test('確認済み別表記を候補へ統合し、同じ字の別URLは上書きせず曖昧に保つ', () => {
  const merged = mergeKanjiAliases(dictionary, aliases);
  assert.equal(chooseKanjiCandidate(merged, '國'), '/kanji/0002320100');
  assert.equal(chooseKanjiCandidate(merged, '藝'), '/kanji/0001828800');
  assert.equal(chooseKanjiCandidate(merged, '芸'), null);
  const collision = mergeKanjiAliases(dictionary, {
    schemaVersion: 1,
    entries: { 国: [{ path: '/kanji/0000365500' }] },
  });
  assert.equal(chooseKanjiCandidate(collision, '国'), null);
  assert.equal(dictionary.entries.國, undefined);
  assert.equal(chooseKanjiCandidate(merged, '國󠄀'), null);
});

test('別表記は原本に存在する安全な親字URLだけを採用し、本文や不正なキーを拒否する', () => {
  assert.equal(validateKanjiAliases(aliases, dictionary), aliases);
  assert.doesNotThrow(
    () =>
      validateKanjiAliases(
        { schemaVersion: 1, entries: aliases.entries },
        dictionary,
      ),
    '従来の文字別表記だけの形式も受け付ける',
  );
  for (const value of [
    { ...aliases, body: '本文' },
    { schemaVersion: 1, entries: { 國: [{ path: '/kanji/0000000001' }] } },
    {
      schemaVersion: 1,
      entries: { 國: [{ path: 'https://evil.test/kanji/0002320100' }] },
    },
    {
      schemaVersion: 1,
      entries: { 國: [{ path: '/kanji/0002320100', body: '本文' }] },
    },
    { schemaVersion: 1, entries: { 國國: [{ path: '/kanji/0002320100' }] } },
    {
      schemaVersion: 1,
      entries: {
        國: [{ path: '/kanji/0002320100' }, { path: '/kanji/0002320100' }],
      },
    },
  ])
    assert.throws(() => validateKanjiAliases(value, dictionary), /別表記/);
});

test('旧字の確認結果から別表記を採用し、画像や既存と同じ候補を文字へ変換しない', () => {
  const result = aliasesFromRelations(dictionary, [
    { character: '國', parentPath: '/kanji/0002320100' },
    { character: '国', parentPath: '/kanji/0002320100' },
    {
      image: '/common/images/kanji/30/pr_570B.png',
      parentPath: '/kanji/0002320100',
    },
  ]);
  assert.deepEqual(result, {
    schemaVersion: 2,
    entries: { 國: [{ path: '/kanji/0002320100' }] },
    images: {
      '/common/images/kanji/30/pr_570B.png': [{ path: '/kanji/0002320100' }],
    },
  });
});

test('画像別表記は登録したサイズ込みURLだけを採用し、同じ画像の別候補を曖昧に保つ', () => {
  const source = '/common/images/kanji/30/pr_2F83F_01.png';
  const table = {
    schemaVersion: 2,
    entries: {},
    images: { [source]: [{ path: '/kanji/0002320100' }] },
  };
  validateKanjiAliases(table, dictionary);
  const merged = mergeKanjiAliases(dictionary, table);
  assert.equal(chooseKanjiImageCandidate(merged, source), '/kanji/0002320100');
  assert.equal(
    chooseKanjiImageCandidate(merged, `https://www.kanjipedia.jp${source}`),
    '/kanji/0002320100',
  );
  for (const bad of [
    source.replace('/30/', '/60/'),
    source.replace('_01', '_02'),
    source + '?v=1',
    source + '#x',
    `https://evil.test${source}`,
    source.replace('/30/', '/../30/'),
  ])
    assert.equal(chooseKanjiImageCandidate(merged, bad), null, bad);
  const collision = mergeKanjiAliases(dictionary, {
    ...table,
    images: {
      [source]: [{ path: '/kanji/0002320100' }, { path: '/kanji/0000365500' }],
    },
  });
  assert.equal(chooseKanjiImageCandidate(collision, source), null);
  assert.equal(dictionary.imageAliases, undefined);
  for (const patch of [
    { images: { [source]: [{ path: '/kanji/0000000000' }] } },
    { images: { [source]: [{ path: '/kanji/0002320100', alt: '國' }] } },
    {
      images: {
        [source.replace('/30/', '/120/')]: [{ path: '/kanji/0002320100' }],
      },
    },
    { schemaVersion: 1 },
    { images: [] },
    { images: null },
  ])
    assert.throws(
      () => validateKanjiAliases({ ...table, ...patch }, dictionary),
      /別表記/,
    );
});

test('画像別表記を元要素のままリンクし、未登録サイズ・srcset・混在するbaseを保留する', () => {
  const source = '/common/images/kanji/60/pr_6770.png';
  const merged = mergeKanjiAliases(dictionary, {
    schemaVersion: 2,
    entries: {},
    images: { [source]: [{ path: '/kanji/0002320100' }] },
  });
  for (const [head, markup, count] of [
    ['', `<img src="${source}">`, 1],
    ['', `<img src="${source.replace('/60/', '/30/')}">`, 0],
    ['', `<img src="${source}" srcset="${source} 1x">`, 0],
    ['<base href="https://evil.test/">', `<img src="${source}">`, 0],
  ]) {
    const dom = new JSDOM(
      `${head}<div id="kotobaArea"><p><sup>▲</sup>${markup}</p><p class="kotobaYomi">読み</p></div>`,
      { url: 'https://www.kanjipedia.jp/kotoba/0000000001' },
    );
    try {
      const d = dom.window.document,
        img = d.querySelector('img'),
        original = img.outerHTML;
      assert.equal(linkKotobaDocument(d, merged), count);
      assert.equal(d.querySelector('img'), img);
      assert.equal(img.outerHTML, original);
      assert.equal(linkKotobaDocument(d, merged), 0);
    } finally {
      dom.window.close();
    }
  }
});

test('同じ基底名の画像でも枝番が違えば別の親字へリンクする', () => {
  const primary = {
    schemaVersion: 1,
    entries: {
      周: [{ path: '/kanji/0003102000' }],
      週: [{ path: '/kanji/0003129900' }],
    },
  };
  const variants = {
    schemaVersion: 2,
    entries: {},
    images: {
      '/common/images/kanji/30/pr_2F83F_01.png': [
        { path: '/kanji/0003102000' },
      ],
      '/common/images/kanji/30/pr_2F83F_02.png': [
        { path: '/kanji/0003129900' },
      ],
    },
  };
  const merged = mergeKanjiAliases(
    primary,
    validateKanjiAliases(variants, primary),
  );
  assert.equal(
    chooseKanjiImageCandidate(
      merged,
      '/common/images/kanji/30/pr_2F83F_01.png',
    ),
    '/kanji/0003102000',
  );
  assert.equal(
    chooseKanjiImageCandidate(
      merged,
      '/common/images/kanji/30/pr_2F83F_02.png',
    ),
    '/kanji/0003129900',
  );
});

test('旧字を元の文字列のままリンクし、別表記の字形衝突でも根拠がなければ保留する', () => {
  const dom = new JSDOM(
    '<div id="kotobaArea"><p><sup>▲</sup>國藝</p><p class="kotobaYomi">コクゲイ</p></div>',
    { url: 'https://www.kanjipedia.jp/kotoba/0000000001' },
  );
  try {
    const d = dom.window.document,
      original = d.querySelector('sup');
    assert.equal(
      linkKotobaDocument(d, mergeKanjiAliases(dictionary, aliases)),
      2,
    );
    assert.equal(d.querySelector('#kotobaArea p').textContent, '▲國藝');
    assert.equal(d.querySelector('sup'), original);
    assert.deepEqual(
      [...d.querySelectorAll('#kotobaArea a')].map((a) => a.pathname),
      ['/kanji/0002320100', '/kanji/0001828800'],
    );
    assert.equal(
      linkKotobaDocument(d, mergeKanjiAliases(dictionary, aliases)),
      0,
    );
  } finally {
    dom.window.close();
  }
});

test('別表記を公開用ファイルから同梱し、ハッシュ・候補の破損で既存公開物を保持する', async (t) => {
  const dir = await temporaryDirectory(t),
    input = path.join(dir, 'word/dictionary.json'),
    kanjiInput = path.join(dir, 'kanji/dictionary.json');
  await writeJSON(input, { schemaVersion: 1, entries: {} });
  await writeJSON(path.join(dir, 'word/manifest.json'), {
    sha256: hash(await fs.readFile(input)),
    complete: false,
  });
  await writeJSON(kanjiInput, dictionary);
  const aliasFile = path.join(dir, 'kanji/aliases.json'),
    manifestFile = path.join(dir, 'kanji/manifest.json');
  await writeJSON(aliasFile, aliases);
  const manifest = {
    sha256: hash(await fs.readFile(kanjiInput)),
    aliasesSha256: hash(await fs.readFile(aliasFile)),
    parserVersion: '1.0.0',
    runId: 'test',
    complete: false,
    records: 3,
    uniqueURLs: 3,
    unresolved: 0,
    conflicts: [],
    coverage: {
      kind: 'verified-seed',
      characters: ['国', '芸'],
      missing: ['全字体'],
      pending: [],
    },
  };
  await writeJSON(manifestFile, manifest);
  const options = {
    kanjiInput,
    directory: path.join(dir, 'published'),
    kanjiDirectory: path.join(dir, 'kanji-published'),
    extensionOutput: path.join(dir, 'extension'),
  };
  await packageData(input, options);
  assert.deepEqual(
    await readJSON(path.join(options.kanjiDirectory, 'aliases.json')),
    aliases,
  );
  assert.equal(
    (await readJSON(path.join(options.kanjiDirectory, 'manifest.json')))
      .aliasCharacters,
    2,
  );
  const bytes = await fs.readFile(
    path.join(options.extensionOutput, 'kanji-data.js'),
  );
  const sandbox = vm.createContext({});
  vm.runInContext(bytes.toString(), sandbox);
  assert.equal(
    sandbox.__KANJIPEDIA_KANJI_DATA__.entries.國[0].path,
    '/kanji/0002320100',
  );
  assert.equal(
    sandbox.__KANJIPEDIA_KANJI_DATA__.imageAliases[
      '/common/images/kanji/30/pr_570B.png'
    ][0].path,
    '/kanji/0002320100',
  );
  assert.equal(
    (await readJSON(path.join(options.kanjiDirectory, 'manifest.json')))
      .aliasImages,
    1,
  );
  const files = [
    path.join(options.kanjiDirectory, 'aliases.json'),
    path.join(options.kanjiDirectory, 'manifest.json'),
    path.join(options.extensionOutput, 'kanji-data.js'),
  ];
  const before = await Promise.all(files.map((f) => fs.readFile(f)));
  await writeJSON(aliasFile, {
    schemaVersion: 1,
    entries: { 國: [{ path: '/kanji/0000000001' }] },
  });
  await assert.rejects(
    buildExtension({ input, kanjiInput, output: options.extensionOutput }),
    /別表記.*ハッシュ/,
  );
  await writeJSON(manifestFile, {
    ...manifest,
    aliasesSha256: hash(await fs.readFile(aliasFile)),
  });
  await assert.rejects(packageData(input, options), /別表記/);
  assert.deepEqual(await Promise.all(files.map((f) => fs.readFile(f))), before);
});

test('漢字runの出力と基準世代の再読込でも別表記を保持する', async (t) => {
  const dir = await temporaryDirectory(t),
    run = createRun([{ prefix: 'こ' }], { kind: 'kanji' });
  run.baseRecords = Object.entries(dictionary.entries).flatMap(
    ([character, items]) => items.map((c) => ({ character, path: c.path })),
  );
  Object.assign(run.queue[0], {
    state: 'done',
    parsed: {
      total: 0,
      page: 1,
      lastPage: 1,
      rowCount: 0,
      records: [],
      diagnostics: [],
    },
  });
  run.aliases = aliases;
  const result = await exportRun(run, dir),
    loaded = await loadDictionary(
      path.join(result.directory, 'dictionary.json'),
      { kanji: true },
    );
  assert.deepEqual(loaded.aliases.dictionary, aliases);
  assert.deepEqual(loaded.effectiveDictionary.imageAliases, aliases.images);
  assert.equal(
    loaded.effectiveDictionary.entries.藝[0].path,
    '/kanji/0001828800',
  );
});

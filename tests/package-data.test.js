import { temporaryDirectory } from './helpers/files.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { packageData } from '../scripts/package-data.js';
import { hash, readJSON, writeJSON } from '../collector/store.js';

test('字形衝突の文脈表を公開・同梱し、不正な表で公開物を上書きしない', async (t) => {
  const { temporary, input, kanjiInput } = await packageInput(t);
  const dictionary = await readJSON(kanjiInput);
  dictionary.entries.芸 = [
    { path: '/kanji/0000365500' },
    { path: '/kanji/0001828800' },
  ];
  await writeJSON(kanjiInput, dictionary);
  const contextsFile = path.join(path.dirname(kanjiInput), 'contexts.json');
  const manifestFile = path.join(path.dirname(kanjiInput), 'manifest.json');
  const contexts = {
    schemaVersion: 1,
    entries: [
      {
        heading: '園芸',
        reading: 'エンゲイ',
        character: '芸',
        index: 1,
        path: '/kanji/0001828800',
      },
    ],
  };
  await writeJSON(contextsFile, contexts);
  const source = {
    ...(await readJSON(manifestFile)),
    sha256: hash(await fs.readFile(kanjiInput)),
    contextsSha256: hash(await fs.readFile(contextsFile)),
    contextSources: [{ body: '非公開の証跡' }],
  };
  await writeJSON(manifestFile, source);
  const options = {
    directory: path.join(temporary, 'published'),
    kanjiDirectory: path.join(temporary, 'kanji-published'),
    extensionOutput: path.join(temporary, 'extension'),
    kanjiInput,
  };
  await packageData(input, options);
  const publicFile = path.join(options.kanjiDirectory, 'manifest.json');
  const published = await readJSON(publicFile);
  assert.equal(published.contextsSha256, source.contextsSha256);
  assert.equal(published.contextRecords, 1);
  assert.equal(published.contextSources, undefined);
  assert.deepEqual(
    await readJSON(path.join(options.kanjiDirectory, 'contexts.json')),
    contexts,
  );
  assert.match(
    await fs.readFile(
      path.join(options.extensionOutput, 'kanji-data.js'),
      'utf8',
    ),
    /__KANJIPEDIA_KANJI_CONTEXTS__/,
  );
  const files = [];
  for (const directory of [
    options.directory,
    options.kanjiDirectory,
    options.extensionOutput,
  ])
    for (const file of await fs.readdir(directory))
      files.push(path.join(directory, file));
  const before = await Promise.all(files.map((file) => fs.readFile(file)));

  for (const patch of [{ path: '/kanji/0000000001' }, { body: '本文' }]) {
    await writeJSON(contextsFile, {
      schemaVersion: 1,
      entries: [{ ...contexts.entries[0], ...patch }],
    });
    await writeJSON(manifestFile, {
      ...source,
      contextsSha256: hash(await fs.readFile(contextsFile)),
    });
    await assert.rejects(packageData(input, options), /文脈/);
    assert.deepEqual(
      await Promise.all(files.map((file) => fs.readFile(file))),
      before,
    );
  }

  await fs.rm(contextsFile);
  await writeJSON(manifestFile, { ...source, contextsSha256: undefined });
  await packageData(input, options);
  await assert.rejects(
    fs.access(path.join(options.kanjiDirectory, 'contexts.json')),
    { code: 'ENOENT' },
  );
  assert.equal((await readJSON(publicFile)).contextsSha256, undefined);
  assert.doesNotMatch(
    await fs.readFile(
      path.join(options.extensionOutput, 'kanji-data.js'),
      'utf8',
    ),
    /__KANJIPEDIA_KANJI_CONTEXTS__/,
  );
});

async function packageInput(t) {
  const temporary = await temporaryDirectory(t);
  const input = path.join(temporary, 'dictionary.json');

  await writeJSON(input, {
    schemaVersion: 1,
    entries: {
      白亜: [{ path: '/kotoba/0005614200', reading: 'ハクア' }],
    },
  });

  const manifest = {
    parserVersion: '1.0.0',
    runId: 'test-run',
    complete: false,
    prefixes: [{ prefix: 'はくあ', missingPages: [2] }],
    records: 1,
    uniqueURLs: 1,
    unresolved: 1,
    conflicts: [],
    sha256: hash(await fs.readFile(input)),
    body: '<html>private raw evidence</html>',
    bodyFile: 'C:/private/file.html',
    headers: { cookie: 'private-cookie' },
  };

  await writeJSON(path.join(temporary, 'manifest.json'), manifest);

  const kanjiInput = path.join(temporary, 'kanji-source/dictionary.json');

  await writeJSON(kanjiInput, {
    schemaVersion: 1,
    entries: { 螺: [{ path: '/kanji/0007015300' }] },
  });
  await writeJSON(path.join(temporary, 'kanji-source/manifest.json'), {
    parserVersion: '1.0.0',
    runId: 'kanji-test-run',
    complete: false,
    records: 1,
    uniqueURLs: 1,
    unresolved: 0,
    conflicts: [],
    coverage: {
      kind: 'verified-seed',
      searchType: 'kt',
      condition: 'perfect',
      characters: ['螺'],
      missing: ['全収録漢字'],
      pending: ['読み検索'],
      body: '<html>private</html>',
    },
    sha256: hash(await fs.readFile(kanjiInput)),
    body: '<html>private raw evidence</html>',
  });

  return { temporary, input, manifest, kanjiInput };
}

test('網羅性の要約を公開パッケージへ残し、本文混入と辞書が異なる証明を拒否する', async (t) => {
  const { temporary, input, kanjiInput } = await packageInput(t);
  const file = path.join(path.dirname(kanjiInput), 'manifest.json');
  const source = await readJSON(file);
  source.coverage.audit = {
    dictionarySha256: source.sha256,
    checkedAt: '2026-11-28T09:00:00Z',
    checks: [
      {
        scope: 'grade-2-10',
        status: 'verified',
        source: 'https://www.kanken.or.jp/kanken/grades/overview/',
        referenceItems: 1,
        matchedItems: 1,
        unresolvedItems: 0,
        body: '非公開',
      },
    ],
    missing: ['1級・準1級の照合'],
    headers: { cookie: '非公開' },
  };
  await writeJSON(file, source);
  const options = {
    directory: path.join(temporary, 'published'),
    kanjiDirectory: path.join(temporary, 'kanji-published'),
    extensionOutput: path.join(temporary, 'extension'),
    kanjiInput,
  };
  await packageData(input, options);
  const publicFile = path.join(options.kanjiDirectory, 'manifest.json');
  const before = await fs.readFile(publicFile);
  const audit = JSON.parse(before).coverage.audit;
  assert.equal(audit.checks[0].referenceItems, 1);
  assert.equal(audit.checks[0].body, undefined);
  assert.equal(audit.headers, undefined);
  source.coverage.audit.dictionarySha256 = 'a'.repeat(64);
  await writeJSON(file, source);
  await assert.rejects(packageData(input, options), /網羅性/);
  assert.deepEqual(await fs.readFile(publicFile), before);
});

test('実件数を採用した漢字manifestの表示件数と符号付き差を公開し、不整合は拒否する', async (t) => {
  const { temporary, input, kanjiInput } = await packageInput(t);
  const sourceFile = path.join(path.dirname(kanjiInput), 'manifest.json');
  const source = await readJSON(sourceFile);
  const prefix = {
    prefix: 'あ',
    verification: 'verified',
    total: 5,
    actualTotal: 1,
    countDifference: -4,
    pages: 1,
    rows: 1,
    uniqueURLs: 1,
    duplicateRows: 0,
    missingPages: [],
    consistent: true,
    unresolved: 0,
  };

  Object.assign(source, {
    complete: true,
    countPolicy: 'listed-rows',
    prefixes: [prefix],
  });
  source.coverage.kind = 'reading-prefixes';
  await writeJSON(sourceFile, source);
  const options = {
    directory: path.join(temporary, 'published'),
    kanjiDirectory: path.join(temporary, 'kanji-published'),
    extensionOutput: path.join(temporary, 'extension'),
    kanjiInput,
  };

  await packageData(input, options);
  const publicFile = path.join(options.kanjiDirectory, 'manifest.json');
  const before = await fs.readFile(publicFile);
  const published = JSON.parse(before);

  assert.equal(published.countPolicy, 'listed-rows');
  assert.equal(published.prefixes[0].total, 5);
  assert.equal(published.prefixes[0].actualTotal, 1);
  assert.equal(published.prefixes[0].countDifference, -4);

  for (const patch of [
    { actualTotal: 5 },
    { actualTotal: null, rows: null, uniqueURLs: null },
    { total: null, countDifference: 1 },
    { pages: null },
    { countDifference: 4 },
    { countDifference: '-4' },
    { missingPages: [1] },
    { duplicateRows: 1 },
  ]) {
    source.prefixes = [{ ...prefix, ...patch }];
    await writeJSON(sourceFile, source);
    await assert.rejects(packageData(input, options), /実件数/);
    assert.deepEqual(await fs.readFile(publicFile), before);
  }
});

test('確認済みの末尾除外を公開manifestへ残し、生本文と不正な除外を公開しない', async (t) => {
  const { temporary, input, kanjiInput } = await packageInput(t);
  const file = path.join(path.dirname(kanjiInput), 'manifest.json');
  const source = await readJSON(file);
  const exclusion = {
    page: 2,
    kind: 'nonexistent-tail',
    duplicateOf: 1,
    confirmedBy: 'user',
    confirmedAt: '2026-11-28T00:00:00Z',
    reason: '範囲外の先頭反復を確認',
    bodyHash: 'a'.repeat(64),
    body: '非公開の本文',
  };

  Object.assign(source, {
    complete: true,
    countPolicy: 'listed-rows',
    prefixes: [
      {
        prefix: 'ら',
        total: 2,
        pages: 2,
        rows: 1,
        uniqueURLs: 1,
        duplicateRows: 0,
        missingPages: [],
        failedPages: [],
        consistent: true,
        unresolved: 0,
        actualTotal: 1,
        countDifference: -1,
        excludedPages: [exclusion],
      },
    ],
  });
  source.coverage.kind = 'reading-prefixes';
  await writeJSON(file, source);
  const options = {
    directory: path.join(temporary, 'published'),
    kanjiDirectory: path.join(temporary, 'kanji-published'),
    extensionOutput: path.join(temporary, 'extension'),
    kanjiInput,
  };

  await packageData(input, options);
  const publicFile = path.join(options.kanjiDirectory, 'manifest.json');
  const before = await fs.readFile(publicFile);
  const published = JSON.parse(before);

  assert.equal(published.complete, true);
  assert.equal(published.prefixes[0].excludedPages[0].page, 2);
  assert.equal(published.prefixes[0].excludedPages[0].body, undefined);
  source.prefixes[0].excludedPages[0].duplicateOf = 2;
  await writeJSON(file, source);
  await assert.rejects(packageData(input, options), /除外ページ/);
  assert.deepEqual(await fs.readFile(publicFile), before);
});

test('GitHub向けパッケージは対応表と収集範囲だけを公開し、生の証跡を含めない', async (t) => {
  const { temporary, input, manifest, kanjiInput } = await packageInput(t);

  const directory = path.join(temporary, 'published'),
    extensionOutput = path.join(temporary, 'extension'),
    kanjiDirectory = path.join(temporary, 'kanji-published');
  const result = await packageData(input, {
    directory,
    extensionOutput,
    kanjiDirectory,
    kanjiInput,
  });
  const published = await readJSON(path.join(directory, 'manifest.json'));

  assert.equal(result.complete, false);
  assert.equal(result.sha256, manifest.sha256);
  assert.deepEqual(
    await fs.readFile(path.join(directory, 'dictionary.json')),
    await fs.readFile(input),
  );
  assert.deepEqual(published, {
    schemaVersion: 1,
    parserVersion: '1.0.0',
    runId: 'test-run',
    complete: false,
    prefixes: [{ prefix: 'はくあ', missingPages: [2] }],
    records: 1,
    uniqueURLs: 1,
    unresolved: 1,
    conflicts: [],
    dictionaryKeys: 1,
    sha256: manifest.sha256,
    source: 'https://www.kanjipedia.jp',
    redistribution: 'github-only-user-approved',
  });
  assert.deepEqual((await fs.readdir(directory)).sort(), [
    'dictionary.json',
    'manifest.json',
  ]);
  assert.deepEqual((await fs.readdir(extensionOutput)).sort(), [
    'content.css',
    'content.js',
    'data.js',
    'kanji-data.js',
    'kotoba.js',
    'manifest.json',
  ]);

  const kanjiManifest = await readJSON(
    path.join(kanjiDirectory, 'manifest.json'),
  );

  assert.deepEqual(kanjiManifest.coverage, {
    kind: 'verified-seed',
    searchType: 'kt',
    condition: 'perfect',
    characters: ['螺'],
    missing: ['全収録漢字'],
    pending: ['読み検索'],
  });
  assert.equal(kanjiManifest.body, undefined);
  assert.equal(kanjiManifest.complete, false);
  assert.equal(
    kanjiManifest.sha256,
    hash(await fs.readFile(path.join(kanjiDirectory, 'dictionary.json'))),
  );
  assert.deepEqual((await fs.readdir(kanjiDirectory)).sort(), [
    'dictionary.json',
    'manifest.json',
  ]);
});

test('画像付き原本と画像数を公開要約へ保存し、画像ファイルや生証跡を含めない', async (t) => {
  const { temporary, input, kanjiInput } = await packageInput(t);
  const dictionary = await readJSON(kanjiInput);

  dictionary.schemaVersion = 2;
  dictionary.images = { 'std_8D0F.png': [{ path: '/kanji/0000408700' }] };
  await writeJSON(kanjiInput, dictionary);
  const sourceFile = path.join(path.dirname(kanjiInput), 'manifest.json');
  const source = await readJSON(sourceFile);

  await writeJSON(sourceFile, {
    ...source,
    schemaVersion: 2,
    sha256: hash(await fs.readFile(kanjiInput)),
    imageKeys: 1,
    ambiguousImages: 0,
    imageBody: '非公開の画像データ',
  });
  const options = {
    directory: path.join(temporary, 'published'),
    kanjiDirectory: path.join(temporary, 'kanji-published'),
    extensionOutput: path.join(temporary, 'extension'),
    kanjiInput,
  };

  await packageData(input, options);
  const published = await readJSON(
    path.join(options.kanjiDirectory, 'manifest.json'),
  );

  assert.equal(published.schemaVersion, 2);
  assert.equal(published.imageKeys, 1);
  assert.equal(published.ambiguousImages, 0);
  assert.equal(published.imageBody, undefined);
  assert.deepEqual(
    await readJSON(path.join(options.kanjiDirectory, 'dictionary.json')),
    dictionary,
  );
  assert.deepEqual((await fs.readdir(options.kanjiDirectory)).sort(), [
    'dictionary.json',
    'manifest.json',
  ]);
});

test('入力ハッシュが不一致なら公開済み辞書・manifest・生成JSを上書きしない', async (t) => {
  const { temporary, input, manifest, kanjiInput } = await packageInput(t);
  const directory = path.join(temporary, 'published');
  const extensionOutput = path.join(temporary, 'extension');
  const kanjiDirectory = path.join(temporary, 'kanji-published');

  await packageData(input, {
    directory,
    extensionOutput,
    kanjiDirectory,
    kanjiInput,
  });
  const files = [
    path.join(directory, 'dictionary.json'),
    path.join(directory, 'manifest.json'),
    path.join(extensionOutput, 'data.js'),
  ];
  const before = await Promise.all(files.map((file) => fs.readFile(file)));

  await writeJSON(path.join(temporary, 'manifest.json'), {
    ...manifest,
    sha256: 'wrong',
  });

  await assert.rejects(
    packageData(input, {
      directory,
      extensionOutput,
      kanjiDirectory,
      kanjiInput,
    }),
    /hash mismatch/,
  );
  assert.deepEqual(
    await Promise.all(files.map((file) => fs.readFile(file))),
    before,
  );
});

test('漢字の未受入範囲と基準世代を公開要約に残し、完了状態の偽装と生証跡の混入を拒否する', async (t) => {
  const { temporary, input, kanjiInput } = await packageInput(t);
  const sourceFile = path.join(path.dirname(kanjiInput), 'manifest.json');
  const source = await readJSON(sourceFile);

  source.coverage.kind = 'reading-prefixes';
  source.prefixes = [
    {
      prefix: 'あ',
      total: 2,
      pages: 2,
      rows: 1,
      uniqueURLs: 1,
      duplicateRows: 0,
      missingPages: [2],
      consistent: false,
      unresolved: 0,
      observedRows: 1,
      observedUniqueURLs: 1,
      observedUnresolved: 0,
      failedPages: [],
      unfetchedPages: [2],
      body: '<html>private</html>',
      headers: { cookie: 'private' },
    },
  ];
  source.base = {
    runId: 'previous-run',
    sha256: 'a'.repeat(64),
    dictionaryKeys: 1,
    records: [{ body: 'private' }],
  };
  source.ambiguousCharacters = 0;
  source.unresolvedPages = 1;
  await writeJSON(sourceFile, source);

  const options = {
    directory: path.join(temporary, 'published'),
    kanjiDirectory: path.join(temporary, 'kanji-published'),
    extensionOutput: path.join(temporary, 'extension'),
    kanjiInput,
  };

  await packageData(input, options);

  const publicFile = path.join(options.kanjiDirectory, 'manifest.json');
  const before = await fs.readFile(publicFile);
  const published = JSON.parse(before);

  assert.equal(published.complete, false);
  assert.deepEqual(published.prefixes[0].missingPages, [2]);
  assert.deepEqual(published.prefixes[0].unfetchedPages, [2]);
  assert.equal(published.prefixes[0].observedRows, 1);
  assert.equal(published.prefixes[0].body, undefined);
  assert.equal(published.prefixes[0].headers, undefined);
  assert.deepEqual(published.base, {
    runId: 'previous-run',
    sha256: 'a'.repeat(64),
    dictionaryKeys: 1,
  });

  await writeJSON(sourceFile, { ...source, complete: true });
  await assert.rejects(packageData(input, options), /完了状態と検索範囲/);
  assert.deepEqual(await fs.readFile(publicFile), before);
});

for (const [label, change, reason] of [
  [
    '漢字ハッシュの不一致',
    (source) => ({ ...source, sha256: 'wrong' }),
    /hash mismatch/,
  ],
  [
    '漢字manifestの不足',
    (source) => ({ ...source, coverage: null }),
    /収集範囲/,
  ],
])
  test(`${label}なら両方の公開辞書とすべての生成物を保持する`, async (t) => {
    const { temporary, input, kanjiInput } = await packageInput(t);
    const options = {
      directory: path.join(temporary, 'published'),
      kanjiDirectory: path.join(temporary, 'kanji-published'),
      extensionOutput: path.join(temporary, 'extension'),
      kanjiInput,
    };

    await packageData(input, options);

    const files = [];

    for (const directory of [
      options.directory,
      options.kanjiDirectory,
      options.extensionOutput,
    ])
      for (const file of await fs.readdir(directory))
        files.push(path.join(directory, file));

    const before = await Promise.all(files.map((file) => fs.readFile(file)));
    const sourceFile = path.join(path.dirname(kanjiInput), 'manifest.json');

    await writeJSON(sourceFile, change(await readJSON(sourceFile)));
    await assert.rejects(packageData(input, options), reason);
    assert.deepEqual(
      await Promise.all(files.map((file) => fs.readFile(file))),
      before,
    );
  });

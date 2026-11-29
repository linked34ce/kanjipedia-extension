import { temporaryDirectory } from './helpers/files.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { buildExtension } from '../scripts/build.js';
import { hash, writeJSON } from '../collector/store.js';

test('生成JSで特殊文字列とプロトタイプ名のキーを安全に復元し、MV3を最小権限で読み込む', async (t) => {
  const directory = await temporaryDirectory(t);
  const input = path.join(directory, 'dictionary.json');
  const dictionary = {
    schemaVersion: 1,
    entries: Object.fromEntries([
      ['__proto__', [{ path: '/kotoba/0000000001', reading: 'ア' }]],
      [
        '</script>\u2028\u2029',
        [{ path: '/kotoba/0000000002', reading: 'イ' }],
      ],
    ]),
  };

  await writeJSON(input, dictionary);

  const bodyHash = hash(await fs.readFile(input));

  await writeJSON(path.join(directory, 'manifest.json'), { sha256: bodyHash });

  const output = path.join(directory, 'extension');
  const kanjiInput = path.join(directory, 'kanji/dictionary.json');

  await writeJSON(kanjiInput, {
    schemaVersion: 1,
    entries: {
      旋: [{ path: '/kanji/0004072600' }],
      螺: [{ path: '/kanji/0007015300' }],
    },
  });

  const result = await buildExtension({ input, kanjiInput, output });

  assert.equal(result.sha256, bodyHash);

  const script = await fs.readFile(path.join(output, 'data.js'), 'utf8');

  assert.ok(!script.includes('</script>'));

  const context = vm.createContext({});

  vm.runInContext(script, context);

  assert.equal(
    JSON.stringify(context.__KANJIPEDIA_DATA__),
    JSON.stringify(dictionary),
  );

  const manifest = JSON.parse(
    await fs.readFile(path.join(output, 'manifest.json'), 'utf8'),
  );

  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.content_scripts[0].js, ['data.js', 'content.js']);
  assert.equal(manifest.permissions, undefined);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.web_accessible_resources, undefined);
  assert.equal(manifest.background, undefined);
  assert.deepEqual(manifest.content_scripts[0].matches, [
    'https://www.kanjipedia.jp/kanji/*',
  ]);
  assert.equal(manifest.content_scripts[0].all_frames, false);
  assert.equal(manifest.content_scripts[0].run_at, 'document_idle');
  assert.deepEqual(manifest.content_scripts[1], {
    matches: ['https://www.kanjipedia.jp/kotoba/*'],
    js: ['kanji-data.js', 'kotoba.js'],
    css: ['content.css'],
    all_frames: false,
    run_at: 'document_idle',
  });

  const kanjiContext = vm.createContext({});

  vm.runInContext(
    await fs.readFile(path.join(output, 'kanji-data.js'), 'utf8'),
    kanjiContext,
  );
  assert.equal(kanjiContext.__KANJIPEDIA_DATA__, undefined);
  assert.deepEqual(
    JSON.parse(JSON.stringify(kanjiContext.__KANJIPEDIA_KANJI_DATA__)),
    {
      schemaVersion: 1,
      entries: {
        旋: [{ path: '/kanji/0004072600' }],
        螺: [{ path: '/kanji/0007015300' }],
      },
    },
  );
});

for (const [label, dictionary, manifestHash, reason] of [
  [
    '漢字ハッシュの不一致',
    { schemaVersion: 1, entries: {} },
    'wrong',
    /hash mismatch/,
  ],
  [
    '漢字URLの不正',
    { schemaVersion: 1, entries: { 螺: [{ path: '/kotoba/0007015300' }] } },
    null,
    /schema/,
  ],
  [
    '漢字キーの不正',
    { schemaVersion: 1, entries: { 螺旋: [{ path: '/kanji/0007015300' }] } },
    null,
    /書記素/,
  ],
])
  test(`${label}なら両機能の既存生成物を保持する`, async (t) => {
    const directory = await temporaryDirectory(t);
    const input = path.join(directory, 'word/dictionary.json');
    const kanjiInput = path.join(directory, 'kanji/dictionary.json');
    const output = path.join(directory, 'extension');

    await writeJSON(input, { schemaVersion: 1, entries: {} });
    await buildExtension({ input, output });

    const files = await fs.readdir(output);
    const before = await Promise.all(
      files.map((file) => fs.readFile(path.join(output, file))),
    );

    await writeJSON(kanjiInput, dictionary);
    await writeJSON(path.join(directory, 'kanji/manifest.json'), {
      sha256: manifestHash ?? hash(await fs.readFile(kanjiInput)),
    });
    await assert.rejects(buildExtension({ input, kanjiInput, output }), reason);
    assert.deepEqual(await fs.readdir(output), files);
    assert.deepEqual(
      await Promise.all(
        files.map((file) => fs.readFile(path.join(output, file))),
      ),
      before,
    );
  });

test('入力manifestのハッシュ不一致でビルドを拒否し、既存生成物を保持する', async (t) => {
  const directory = await temporaryDirectory(t);
  const input = path.join(directory, 'dictionary.json');
  const output = path.join(directory, 'extension');
  await writeJSON(input, { schemaVersion: 1, entries: {} });
  await fs.mkdir(output);
  await fs.writeFile(path.join(output, 'data.js'), '確定済みの生成物');

  await writeJSON(path.join(directory, 'manifest.json'), { sha256: 'wrong' });

  await assert.rejects(buildExtension({ input, output }), /hash mismatch/);
  assert.deepEqual(await fs.readdir(output), ['data.js']);
  assert.equal(
    await fs.readFile(path.join(output, 'data.js'), 'utf8'),
    '確定済みの生成物',
  );
});

test('画像付き辞書を安全に生成し、不正な画像表やmanifestでは既存生成物を保持する', async (t) => {
  const directory = await temporaryDirectory(t);
  const input = path.join(directory, 'word/dictionary.json');
  const kanjiInput = path.join(directory, 'kanji/dictionary.json');
  const manifest = path.join(directory, 'kanji/manifest.json');
  const output = path.join(directory, 'extension');
  const dictionary = {
    schemaVersion: 2,
    entries: {},
    images: { 'std_8D0F.png': [{ path: '/kanji/0000408700' }] },
  };

  await writeJSON(input, { schemaVersion: 1, entries: {} });
  await writeJSON(kanjiInput, dictionary);
  await writeJSON(manifest, {
    schemaVersion: 2,
    sha256: hash(await fs.readFile(kanjiInput)),
  });
  const result = await buildExtension({ input, kanjiInput, output });
  const context = vm.createContext({});

  vm.runInContext(
    await fs.readFile(path.join(output, 'kanji-data.js'), 'utf8'),
    context,
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(context.__KANJIPEDIA_KANJI_DATA__)),
    dictionary,
  );
  assert.equal(result.kanji.imageKeys, 1);
  assert.equal(context.__KANJIPEDIA_DATA__, undefined);
  const files = await fs.readdir(output);
  const before = await Promise.all(
    files.map((file) => fs.readFile(path.join(output, file))),
  );

  await writeJSON(manifest, {
    schemaVersion: 1,
    sha256: hash(await fs.readFile(kanjiInput)),
  });
  await assert.rejects(
    buildExtension({ input, kanjiInput, output }),
    /スキーマバージョン/,
  );
  await writeJSON(kanjiInput, {
    ...dictionary,
    images: { '../std_8D0F.png': [{ path: '/kanji/0000408700' }] },
  });
  await writeJSON(manifest, {
    schemaVersion: 2,
    sha256: hash(await fs.readFile(kanjiInput)),
  });
  await assert.rejects(
    buildExtension({ input, kanjiInput, output }),
    /画像のキー/,
  );
  assert.deepEqual(
    await Promise.all(
      files.map((file) => fs.readFile(path.join(output, file))),
    ),
    before,
  );
});

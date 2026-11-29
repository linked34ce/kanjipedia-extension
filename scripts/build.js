import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { atomicWrite, hash } from '../collector/store.js';
import { root, loadDictionary } from './dictionary.js';

export { root, validateDictionary } from './dictionary.js';

export async function buildExtension({
  input = path.join(root, 'data/published/dictionary.json'),
  kanjiInput = path.join(root, 'data/kanji/published/dictionary.json'),
  output = path.join(root, 'extension'),
} = {}) {
  const { body, dictionary } = await loadDictionary(input);
  const kanji = await loadDictionary(kanjiInput, { kanji: true });
  const { contexts } = kanji;

  // 両辞書とバンドルを検証・生成してから既存の配布物へ書き込む。
  const entries = [
    { source: 'source.js', filename: 'content.js' },
    { source: 'kotoba-source.js', filename: 'kotoba.js' },
  ];
  const bundles = await Promise.all(
    entries.map(async ({ source, filename }) => {
      const { outputFiles } = await build({
        entryPoints: [path.join(root, 'extension', source)],
        bundle: true,
        format: 'iife',
        target: 'chrome120',
        write: false,
      });

      return { filename, text: outputFiles[0].text };
    }),
  );

  await fs.mkdir(output, { recursive: true });

  if (path.resolve(output) !== path.resolve(root, 'extension')) {
    for (const file of ['manifest.json', 'content.css'])
      await fs.copyFile(
        path.join(root, 'extension', file),
        path.join(output, file),
      );
  }

  const serialize = (value) =>
    JSON.stringify(JSON.stringify(value))
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');

  await atomicWrite(
    path.join(output, 'data.js'),
    `globalThis.__KANJIPEDIA_DATA__ = JSON.parse(${serialize(dictionary)});\n`,
  );
  await atomicWrite(
    path.join(output, 'kanji-data.js'),
    `globalThis.__KANJIPEDIA_KANJI_DATA__ = JSON.parse(${serialize(kanji.effectiveDictionary)});\n` +
      (contexts.body
        ? `globalThis.__KANJIPEDIA_KANJI_CONTEXTS__ = JSON.parse(${serialize(contexts.dictionary)});\n`
        : ''),
  );
  for (const { filename, text } of bundles)
    await atomicWrite(path.join(output, filename), text);

  return {
    bytes: Buffer.byteLength(body),
    sha256: hash(body),
    keys: Object.keys(dictionary.entries).length,
    kanji: {
      bytes: Buffer.byteLength(kanji.body),
      sha256: hash(kanji.body),
      keys: Object.keys(kanji.dictionary.entries).length,
      imageKeys: Object.keys(kanji.dictionary.images ?? {}).length,
      aliasKeys: Object.keys(kanji.aliases.dictionary.entries).length,
      aliasImages: Object.keys(kanji.aliases.dictionary.images ?? {}).length,
      effectiveKeys: Object.keys(kanji.effectiveDictionary.entries).length,
    },
  };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    console.log(JSON.stringify(await buildExtension(), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

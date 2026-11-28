import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import { hash, readJSON } from '../collector/store.js';
import { isKanjiGrapheme, isGlyphImageKey } from '../shared/kanji.js';
import { validateKanjiContexts } from '../shared/kanji-contexts.js';
import { publicCoverageAudit } from '../shared/kanji-coverage.js';
import {
  validateKanjiAliases,
  mergeKanjiAliases,
} from '../shared/kanji-aliases.js';

export const root = fileURLToPath(new URL('../', import.meta.url));

export async function validateDictionary(dictionary, { kanji = false } = {}) {
  const schema = JSON.parse(
    await fs.readFile(
      path.join(
        root,
        kanji ? 'data/kanji.schema.json' : 'data/dictionary.schema.json',
      ),
      'utf8',
    ),
  );
  const validate = new Ajv({ allErrors: true, ownProperties: true }).compile(
    schema,
  );

  if (!validate(dictionary))
    throw new Error(`Dictionary schema: ${JSON.stringify(validate.errors)}`);

  if (kanji) {
    const owners = new Map();

    for (const [character, candidates] of Object.entries(dictionary.entries)) {
      if (!isKanjiGrapheme(character))
        throw new Error(`漢字1書記素ではないキーです: ${character}`);

      for (const { path } of candidates) {
        if (owners.has(path) && owners.get(path) !== character)
          throw new Error(`漢字URLに異なる文字があります: ${path}`);

        owners.set(path, character);
      }
    }
  }

  if (kanji) {
    const owners = new Map();

    for (const [key, candidates] of Object.entries(dictionary.images ?? {})) {
      if (!isGlyphImageKey(key))
        throw new Error(`標準字体画像のキーが不正です: ${key}`);

      for (const { path } of candidates) {
        if (owners.has(path) && owners.get(path) !== key)
          throw new Error(`漢字URLに異なる画像があります: ${path}`);

        owners.set(path, key);
      }
    }
  }

  return dictionary;
}

export async function loadDictionary(input, options) {
  const body = await fs.readFile(input, 'utf8');
  const dictionary = await validateDictionary(JSON.parse(body), options);
  const absent = Symbol('manifest未提供');
  const manifest = await readJSON(
    path.join(path.dirname(input), 'manifest.json'),
    absent,
  );

  if (
    manifest !== absent &&
    (!manifest ||
      typeof manifest !== 'object' ||
      Array.isArray(manifest) ||
      manifest.sha256 !== hash(body))
  )
    throw new Error('Dictionary manifest hash mismatch');

  if (
    options?.kanji &&
    manifest !== absent &&
    manifest.schemaVersion !== undefined &&
    manifest.schemaVersion !== dictionary.schemaVersion
  )
    throw new Error('漢字manifestのスキーマバージョンが一致しません');

  let supplements;
  if (options?.kanji) {
    const aliases = await loadKanjiAliases(input, dictionary);
    const effectiveDictionary = mergeKanjiAliases(
      dictionary,
      aliases.dictionary,
    );
    const contexts = await loadKanjiContexts(input, effectiveDictionary);
    supplements = { aliases, effectiveDictionary, contexts };
  }
  if (options?.kanji && manifest?.coverage?.audit)
    publicCoverageAudit(
      manifest.coverage.audit,
      hash(body),
      manifest.aliasesSha256,
    );

  return { body, dictionary, ...supplements };
}

export async function loadKanjiAliases(input, dictionary) {
  const directory = path.dirname(input),
    manifest = await readJSON(path.join(directory, 'manifest.json'), {});
  let body;
  try {
    body = await fs.readFile(path.join(directory, 'aliases.json'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (body === undefined && manifest?.aliasesSha256 === undefined)
    return { body: null, dictionary: { schemaVersion: 1, entries: {} } };
  if (body === undefined || manifest?.aliasesSha256 !== hash(body))
    throw new Error('別表記対応表のハッシュが一致しません');
  return {
    body,
    dictionary: validateKanjiAliases(JSON.parse(body), dictionary),
  };
}

export async function loadKanjiContexts(input, dictionary) {
  const directory = path.dirname(input);
  const manifest = await readJSON(path.join(directory, 'manifest.json'), {});
  let body;

  try {
    body = await fs.readFile(path.join(directory, 'contexts.json'), 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  if (body === undefined && manifest?.contextsSha256 === undefined)
    return { body: null, dictionary: { schemaVersion: 1, entries: [] } };
  if (body === undefined || manifest?.contextsSha256 !== hash(body))
    throw new Error('字形衝突の文脈対応表のハッシュが一致しません');

  return {
    body,
    dictionary: validateKanjiContexts(JSON.parse(body), dictionary),
  };
}

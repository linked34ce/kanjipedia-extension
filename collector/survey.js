import { promises as fs } from 'node:fs';
import path from 'node:path';
import { root, loadDictionary } from '../scripts/dictionary.js';
import { readJSON, writeJSON, atomicWrite, hash } from './store.js';
import { Stop } from './http.js';
import { searchURL, extractSearch, searchPage } from './extract.js';
import {
  wordAliasProbeCharacters,
  loadAliasProbeTargets,
} from './kanji-alias-probes.js';
import { kanjiSearchURL } from './kanji-seed.js';
import {
  kanjiReadingURL,
  kanjiReadingPage,
  extractKanjiReading,
} from './kanji-extract.js';

export async function survey({
  local,
  gate,
  group,
  kanjiInput,
  refresh,
  cancelled,
  print,
}) {
  const groups = {
    'kanji-alias-zou': [
      'https://www.kanjipedia.jp/kanji/0004233000',
      'https://www.kanjipedia.jp/kotoba/0000120200',
      'https://www.kanjipedia.jp/kotoba/0000120300',
    ],
    'kanji-alias-word-probes': wordAliasProbeCharacters.map(kanjiSearchURL),
    'kanji-alias-words': ['0001857000', '0002306400'].map(
      (id) => `https://www.kanjipedia.jp/kotoba/${id}`,
    ),
    'kanji-alias-articles': [
      '0001663800',
      '0002189900',
      '0002360100',
      '0003697000',
    ].map((id) => `https://www.kanjipedia.jp/kanji/${id}`),
    'kanji-alias-probes': ['內', '戶', '倶', '肓', '噛', '仭'].map(
      kanjiSearchURL,
    ),
    'kanji-grade-supplement': [
      'https://kanji.jitenon.jp/cat/kyu01',
      'https://kanji.jitenon.jp/cat/kyu01j',
      'https://kanji.jitenon.jp/cat/kyu0101j',
    ],
    'kanji-grade-reference': [
      'https://faq-kanken.dga.jp/dantai-sprt/faq_detail.html?id=1010040',
      'https://www.kanken.or.jp/kanken/outline/data/outline_degree_national_list20200217.pdf',
    ],
    'kanji-variants': [
      'https://www.kanjipedia.jp/kanji/0001875800',
      'https://www.kanjipedia.jp/kanji/0002920800',
      'https://www.kanjipedia.jp/kanji/0005071500',
      'https://www.kanjipedia.jp/kanji/0006464900',
      'https://www.kanjipedia.jp/kanji/0005630600',
    ],
    'kanji-coverage': [
      'https://www.kanjipedia.jp/include/popup_soukakusu.html',
      'https://www.kanjipedia.jp/sakuin/soukakusu/1',
      'https://www.kanjipedia.jp/sakuin/soukakusu/12',
      'https://www.kanjipedia.jp/include/popup_kanji.html',
      'https://www.kanken.or.jp/kanken/grades/overview/',
    ],
    terms: [
      'https://www.kanjipedia.jp/howto/about.html',
      'https://www.kanjipedia.jp/include/menu.html',
      'https://www.kanken.or.jp/policy/',
      'https://www.kanken.or.jp/sitelink/',
    ],
    search: [searchURL('あ'), searchURL('あ', 1, true), searchURL('あ', 2)],
    kana: ['か', 'が', 'は', 'ば', 'ぱ'].map((k) => searchURL(k)),
    article: [
      'https://www.kanjipedia.jp/kanji/0000000500',
      'https://www.kanjipedia.jp/kotoba/0005614200',
    ],
    target: [searchURL('はくあ')],
    'kotoba-kanji': [
      'https://www.kanjipedia.jp/kotoba/0007016000',
      ...['螺', '旋'].map(kanjiSearchURL),
    ],
    'kanji-articles': [
      'https://www.kanjipedia.jp/kanji/0007015300',
      'https://www.kanjipedia.jp/kanji/0004072600',
    ],
    'kanji-collisions': [
      'https://www.kanjipedia.jp/kotoba/0000462900',
      'https://www.kanjipedia.jp/kotoba/0000365800',
      'https://www.kanjipedia.jp/kanji/0000365500',
      'https://www.kanjipedia.jp/kanji/0001828800',
    ],
    'kanji-collision-words': [
      '0001829400',
      '0000211800',
      '0001180700',
      '0001180800',
      '0007381300',
      '0004397800',
      '0000098300',
      '0006184300',
      '0003090000',
      '0006642200',
      '0003071100',
      '0006117400',
      '0002738900',
      '0005933900',
      '0007090200',
      '0006876700',
      '0005196100',
    ].map((id) => `https://www.kanjipedia.jp/kotoba/${id}`),
    'kotoba-style': ['reset', 'common', 'pages', 'sp'].map(
      (name) => `https://www.kanjipedia.jp/common/css/${name}.css`,
    ),
    'kanji-reading': [
      kanjiReadingURL('あ'),
      kanjiReadingURL('あ', 1, true),
      kanjiReadingURL('ゔ'),
      kanjiReadingURL('ら'),
      kanjiReadingURL('あ', 2),
    ],
  };
  if (
    ['kanji-alias-word-articles', 'kanji-alias-word-failed'].includes(group)
  ) {
    const { dictionary } = await loadDictionary(
      kanjiInput ?? path.join(root, 'data/kanji/published/dictionary.json'),
      { kanji: true },
    );
    const probes = await loadAliasProbeTargets(local, dictionary);
    await writeJSON(
      path.join(local, 'kanji-audits/word-alias-probes.json'),
      probes,
    );
    groups[group] =
      group === 'kanji-alias-word-articles'
        ? probes.urls
        : probes.records
            .filter((r) => r.state === 'http-error')
            .map((r) => r.source.url);
  }
  const urls = groups[group ?? 'terms'];

  if (!urls) throw new Error('Unknown survey group');

  const refreshedOrigins = new Set();
  const describe = async (evidence) => {
    const url = new URL(evidence.url);

    if (
      url.pathname !== '/search' ||
      (!url.searchParams.has('wy') && !url.searchParams.has('ky')) ||
      evidence.status !== 200
    )
      return;

    const html = await fs.readFile(
      path.join(local, 'survey', evidence.bodyFile),
      'utf8',
    );

    if (hash(html) !== evidence.bodyHash)
      throw new Error('Survey hash mismatch');

    const prefix = url.searchParams.get('k');
    const kanji = url.searchParams.get('ky') === '1';
    const parsed = (kanji ? extractKanjiReading : extractSearch)(html, {
      prefix,
      page: (kanji ? kanjiReadingPage : searchPage)(url, prefix),
    });

    print({
      prefix,
      page: parsed.page,
      total: parsed.total,
      lastPage: parsed.lastPage,
      rowCount: parsed.rowCount,
      unresolved: parsed.diagnostics.length,
    });

    if (
      ['search', 'kanji-reading'].includes(group ?? 'terms') &&
      !urls.includes(
        (kanji ? kanjiReadingURL : searchURL)(prefix, parsed.lastPage),
      )
    )
      urls.push((kanji ? kanjiReadingURL : searchURL)(prefix, parsed.lastPage));
  };

  for (const url of urls) {
    if (cancelled()) throw new Stop('Interrupted', 2);

    const evidenceId = hash(url);
    const file = path.join(local, 'survey', `${evidenceId}.json`);

    if (!refresh) {
      try {
        const existing = await readJSON(file);

        print({ cached: true, ...existing });
        await describe(existing);

        continue;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }

    const origin = new URL(url).origin;

    await gate.ensureRobots(origin, {
      force: Boolean(refresh) && !refreshedOrigins.has(origin),
    });
    refreshedOrigins.add(origin);

    let result;

    try {
      result = await gate.get(url, {
        binary: new URL(url).pathname.endsWith('.pdf'),
      });
    } catch (error) {
      if (!error.retryable || !error.response) throw error;

      result = error.response; // 調査では5xxを再試行せず、一度だけ記録する
    }

    const bodyFile = `${evidenceId}.${result.bodyEncoding === 'base64' ? 'base64' : 'html'}`;

    await atomicWrite(path.join(local, 'survey', bodyFile), result.body);

    const evidence = {
      ...result,
      body: undefined,
      bodyFile,
      bodyHash: hash(result.body),
    };

    await writeJSON(file, evidence);
    print(evidence);
    await describe(evidence);
  }
}

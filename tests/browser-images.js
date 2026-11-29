import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { JSDOM } from 'jsdom';
import { buildExtension } from '../scripts/build.js';
import { root } from '../scripts/dictionary.js';
import { hash, readJSON, writeJSON } from '../collector/store.js';
import { highlightPixels } from './helpers/highlight.js';

const origin = 'https://www.kanjipedia.jp';
const evidence = process.argv.includes('--evidence');
const temporary = await fs.mkdtemp(
  path.join(os.tmpdir(), 'kanjipedia-image-browser-'),
);
const cases = [
  {
    path: '/kotoba/0000409200',
    key: 'std_8D0F.png',
    target: '/kanji/0000408700',
    suffix: 'る',
  },
  {
    path: '/kotoba/0001533900',
    key: 'std_8DEB.png',
    target: '/kanji/0001533500',
    suffix: '',
  },
];

if (!evidence) {
  cases.push({
    path: '/kotoba/0000000006',
    key: 'nw_0002.png',
    target: '/kanji/0001806600',
    suffix: '',
  });
  for (const [id, size] of [
    ['0000000007', '30'],
    ['0000000008', '60'],
  ])
    cases.push({
      path: `/kotoba/${id}`,
      key: 'pr_6770.png',
      source: `/common/images/kanji/${size}/pr_6770.png`,
      target: '/kanji/0001875800',
      suffix: '',
    });
  for (const [id, key, target] of [
    ['0000000009', 'pr_2F83F_01.png', '/kanji/0003102000'],
    ['0000000010', 'pr_2F83F_02.png', '/kanji/0003129900'],
  ])
    cases.push({
      path: `/kotoba/${id}`,
      key,
      source: `/common/images/kanji/30/${key}`,
      target,
      suffix: '',
    });
}

function assertPixel(actual, expected) {
  // 乗算合成の描画で生じる1階調までの丸め差を許容する。
  assert.ok(
    actual.every((value, index) => Math.abs(value - expected[index]) <= 1),
    `画素の色が一致する: 実際=${actual} 期待=${expected}`,
  );
}
async function saved(url) {
  const id = hash(url);
  const meta = await readJSON(path.join(root, '.local/survey', `${id}.json`));
  const body = await fs.readFile(
    path.join(root, '.local/survey', meta.bodyFile),
    'utf8',
  );

  assert.equal(meta.status, 200);
  assert.equal(hash(body), meta.bodyHash);

  return body;
}

try {
  const extension = path.join(temporary, 'extension');
  const build = await buildExtension({ output: extension });
  const styles = new Map();

  if (evidence)
    for (const name of ['reset', 'common', 'pages', 'sp']) {
      const url = `${origin}/common/css/${name}.css`;

      styles.set(url, await saved(url));
    }

  for (const item of cases) {
    const source = evidence
      ? await saved(`${origin}${item.path}`)
      : `<html><meta charset="utf-8"><style>body{font:20px serif}#kotobaArea>p{font-size:60px;line-height:1.2;letter-spacing:.2em}#kotobaArea>p.kotobaYomi{font-size:20px}#kotobaArea img{width:60px;margin-right:10px;vertical-align:-.13em}sup{font-size:45%}</style><body><h3>別見出し</h3><div id="kotobaArea"><p><sup>▲</sup><img src="${item.source ?? `/common/images/kanji/60/${item.key}`}">${item.suffix}</p><p class="kotobaYomi">合成の読み</p></div><div id="kotobaOyajiSection"><a href="${item.target}"><img src="${item.source ?? `/common/images/kanji/120/${item.key}`}"></a></div></body></html>`;
    const dom = new JSDOM(source);

    try {
      const d = dom.window.document;

      d.querySelectorAll('script,iframe,object,embed').forEach((node) =>
        node.remove(),
      );
      const instrument = d.createElement('script');

      // document_idleの拡張処理より前に、元の画像要素とイベントを捕捉する。
      instrument.textContent = `window.__glyphProof = { nodes: [...document.querySelectorAll('#kotobaArea > p:not(.kotobaYomi) img')], events: 0 }; for (const node of window.__glyphProof.nodes) node.addEventListener('glyph-proof', () => window.__glyphProof.events++);`;
      d.body.append(instrument);
      item.html = dom.serialize();
    } finally {
      dom.window.close();
    }
  }

  async function check(enabled) {
    const context = await chromium.launchPersistentContext(
      path.join(temporary, enabled ? 'enabled' : 'baseline'),
      {
        channel: 'chromium',
        headless: true,
        viewport: { width: 1100, height: 800 },
        args: [
          '--disable-background-networking',
          '--host-resolver-rules=MAP * ~NOTFOUND',
          ...(enabled
            ? [
                `--disable-extensions-except=${extension}`,
                `--load-extension=${extension}`,
              ]
            : ['--disable-extensions']),
        ],
      },
    );

    try {
      const requests = [],
        errors = [],
        observations = [];

      // 実画像を複製せず、白背景・黒字形の不透明PNGで合成を確認する。
      const raster = await context.newPage();
      const png = await raster.evaluate(() => {
        const canvas = document.createElement('canvas');

        canvas.width = canvas.height = 60;
        const context = canvas.getContext('2d', { alpha: false });

        context.fillStyle = 'white';
        context.fillRect(0, 0, 60, 60);
        context.strokeStyle = 'black';
        context.lineWidth = 3;
        context.beginPath();
        context.moveTo(10, 15);
        context.lineTo(50, 15);
        context.moveTo(30, 5);
        context.lineTo(30, 55);
        context.moveTo(10, 45);
        context.lineTo(50, 45);
        context.stroke();

        return canvas.toDataURL('image/png').split(',')[1];
      });
      const placeholder = Buffer.from(png, 'base64');

      await raster.close();

      await context.route('**/*', (route) => {
        const url = route.request().url();

        requests.push(url);
        const item = cases.find((entry) => `${origin}${entry.path}` === url);

        if (item)
          return route.fulfill({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body: item.html,
          });
        if (styles.has(url))
          return route.fulfill({
            status: 200,
            contentType: 'text/css',
            body: styles.get(url),
          });
        if (url.startsWith(`${origin}/common/images/kanji/`))
          return route.fulfill({
            status: 200,
            contentType: 'image/png',
            body: placeholder,
          });
        if (cases.some((entry) => `${origin}${entry.target}` === url))
          return route.fulfill({
            status: 200,
            contentType: 'text/html',
            body: '<title>合成の漢字遷移先</title>',
          });

        return route.abort();
      });

      for (const [index, item] of cases.entries()) {
        const page = await context.newPage();
        const cdp = await context.newCDPSession(page);
        const contexts = new Map();

        cdp.on('Runtime.executionContextCreated', ({ context }) =>
          contexts.set(context.id, context),
        );
        cdp.on('Runtime.executionContextsCleared', () => contexts.clear());
        cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }) =>
          errors.push(exceptionDetails.text),
        );
        page.on('pageerror', (error) => errors.push(error.message));
        await cdp.send('Runtime.enable');
        requests.length = 0;
        await page.goto(`${origin}${item.path}`);
        if (enabled) await page.locator('a[data-kanjipedia-image]').waitFor();
        await page.waitForLoadState('networkidle');

        const state = await page.evaluate(() => {
          const heading = document.querySelector(
            '#kotobaArea > p:not(.kotobaYomi)',
          );
          const images = [...heading.querySelectorAll('img')];
          const proof = window.__glyphProof;

          for (const node of images)
            node.dispatchEvent(new Event('glyph-proof'));

          return {
            text: heading.textContent,
            height: heading.getBoundingClientRect().height,
            images: images.map((node) => {
              const style = getComputedStyle(node),
                rect = node.getBoundingClientRect();

              return {
                html: node.outerHTML,
                box: {
                  x: rect.x,
                  y: rect.y,
                  width: rect.width,
                  height: rect.height,
                },
                styles: Object.fromEntries(
                  [
                    'width',
                    'height',
                    'marginLeft',
                    'marginRight',
                    'verticalAlign',
                    'fontSize',
                    'lineHeight',
                  ].map((key) => [key, style[key]]),
                ),
                loaded: node.complete && node.naturalWidth > 0,
              };
            }),
            sameNodes: images.every((node, i) => node === proof.nodes[i]),
            events: proof.events,
            other: [
              ...document.querySelectorAll(
                'h3, .kotobaYomi, #kotobaOyajiSection, #additionalInformation',
              ),
            ].map((node) => node.outerHTML),
            links: [
              ...heading.querySelectorAll('a[data-kanjipedia-image]'),
            ].map((node) => ({
              href: node.href,
              source: node.firstElementChild.getAttribute('src'),
              label: node.getAttribute('aria-label'),
            })),
          };
        });
        const initialRequests = [...requests].sort();
        const pixels = await highlightPixels(page);

        assert.equal(pixels.readingColorPixels, 0);
        for (const image of pixels.images) {
          assertPixel(
            image.background,
            enabled ? [214, 233, 250] : [255, 255, 255],
          );
          assert.ok(image.blackPixels > 0);
        }

        assert.equal(state.sameNodes, true);
        assert.equal(state.events, state.images.length);
        assert.ok(state.images.every((entry) => entry.loaded));
        assert.deepEqual(
          state.links,
          enabled
            ? [
                {
                  href: `${origin}${item.target}`,
                  source: item.source ?? `/common/images/kanji/60/${item.key}`,
                  label: '漢字項目を開く',
                },
              ]
            : [],
        );
        await page.screenshot({
          path: path.join(
            root,
            'artifacts',
            `images-${evidence ? 'evidence' : 'synthetic'}-${index}-${enabled ? 'enabled' : 'baseline'}.png`,
          ),
          fullPage: true,
        });

        if (enabled) {
          const isolated = [...contexts.values()].find((entry) =>
            entry.origin.startsWith('chrome-extension://'),
          );

          assert.ok(isolated);
          const result = await cdp.send('Runtime.evaluate', {
            expression: await fs.readFile(
              path.join(extension, 'kotoba.js'),
              'utf8',
            ),
            contextId: isolated.id,
          });
          assert.equal(result.exceptionDetails, undefined);
          const repeated = await cdp.send('Runtime.evaluate', {
            expression: 'globalThis.__KANJIPEDIA_KANJI_METRICS__.count',
            contextId: isolated.id,
            returnByValue: true,
          });

          assert.equal(repeated.result.value, 0);
          const link = page.locator('a[data-kanjipedia-image]');

          await link.hover();
          const hover = await highlightPixels(page);

          assert.equal(hover.readingColorPixels, 0);
          assertPixel(hover.images[0].background, [190, 218, 243]);
          assert.equal(
            hover.images[0].blackPixels,
            pixels.images[0].blackPixels,
          );
          const pageCount = context.pages().length;
          await Promise.all([
            page.waitForURL(`${origin}${item.target}`),
            link.click(),
          ]);
          assert.equal(context.pages().length, pageCount);
          await page.goto(`${origin}${item.path}`);
          await page.locator('a[data-kanjipedia-image]').waitFor();
          await page.locator('a[data-kanjipedia-image]').focus();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Shift+Tab');
          assert.equal(
            await page.evaluate(
              () => document.activeElement.dataset.kanjipediaImage,
            ),
            '1',
          );
          const focus = await highlightPixels(page);

          assert.equal(focus.readingColorPixels, 0);
          assertPixel(focus.images[0].background, [190, 218, 243]);
          assertPixel(focus.images[0].edge, [78, 124, 166]);

          await page.emulateMedia({ forcedColors: 'active' });
          assert.deepEqual(
            await link.evaluate((node) => ({
              outline: getComputedStyle(node).outlineStyle,
              underline: getComputedStyle(node, '::before').borderBottomStyle,
            })),
            { outline: 'solid', underline: 'solid' },
            '強制カラー時も画像リンクに下線とフォーカス枠を表示する',
          );
          await page.emulateMedia({ forcedColors: 'none' });

          await Promise.all([
            page.waitForURL(`${origin}${item.target}`),
            page.keyboard.press('Enter'),
          ]);
          assert.equal(context.pages().length, pageCount);
        }

        observations.push({ state, pixels, requests: initialRequests });
        await page.close();
      }

      assert.deepEqual(errors, []);

      return { observations, errors };
    } finally {
      await context.close();
    }
  }

  await fs.mkdir(path.join(root, 'artifacts'), { recursive: true });
  const baseline = await check(false),
    enabled = await check(true);

  for (let i = 0; i < cases.length; i++) {
    assert.deepEqual(
      enabled.observations[i].pixels.images.map((image) => image.blackPixels),
      baseline.observations[i].pixels.images.map((image) => image.blackPixels),
      '画像の黒い字形を保持する',
    );
    for (const key of [
      'text',
      'height',
      'images',
      'sameNodes',
      'events',
      'other',
    ])
      assert.deepEqual(
        enabled.observations[i].state[key],
        baseline.observations[i].state[key],
        `${key}を保持する`,
      );
    assert.deepEqual(
      enabled.observations[i].requests,
      baseline.observations[i].requests,
      '画像の再取得・先読みを含めて追加HTTPを作らない',
    );
  }

  const report = {
    build,
    evidence,
    imageResponse: 'opaque synthetic PNG; original font image not downloaded',
    baseline,
    enabled,
    addedHTTP: 0,
    manualLiveCheck: false,
  };

  await writeJSON(
    path.join(
      root,
      'artifacts',
      `images-${evidence ? 'evidence' : 'synthetic'}-report.json`,
    ),
    report,
  );
  console.log(
    JSON.stringify(
      {
        cases: cases.map(({ path, target }) => ({ path, target })),
        evidence,
        imageResponse: report.imageResponse,
        addedHTTP: 0,
        errors: enabled.errors,
      },
      null,
      2,
    ),
  );
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}

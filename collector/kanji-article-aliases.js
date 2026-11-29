import { JSDOM } from 'jsdom';
import {
  isKanjiGrapheme,
  safeKanjiPath,
  variantGlyphImagePath,
} from '../shared/kanji.js';

export function extractArticleAliases(html, articlePath, dictionary) {
  if (safeKanjiPath(articlePath) !== articlePath)
    throw new Error('別表記記事のURLが不正です');
  const dom = new JSDOM(html);
  try {
    const d = dom.window.document,
      headings = d.querySelectorAll('#kanjiOyaji'),
      heading = headings[0];
    if (headings.length !== 1)
      throw new Error('別表記記事の親字見出しが不正です');
    const text = heading.textContent.trim();
    if (!heading.children.length) {
      if (
        !isKanjiGrapheme(text) ||
        !dictionary.entries[text]?.some((c) => c.path === articlePath)
      )
        throw new Error('別表記記事の親字が原本と一致しません');
    } else {
      const image = heading.firstElementChild;
      const match =
        /^\/common\/images\/kanji\/(?:120|180)\/((?:std_[A-Za-z0-9_]{1,64}|nw_[0-9]{4})\.png)$/.exec(
          image?.getAttribute('src') ?? '',
        );
      if (
        heading.children.length !== 1 ||
        image.tagName !== 'IMG' ||
        text ||
        !match ||
        !dictionary.images?.[match[1]]?.some((c) => c.path === articlePath)
      )
        throw new Error('別表記記事の画像親字が原本と一致しません');
    }

    const relations = [],
      pending = [];
    for (const row of d.querySelectorAll(
      '#kanjiLeftSection > ul.kanjiType > li',
    )) {
      const labels = [
        ...row.querySelectorAll(':scope > div > ul img[alt]'),
      ].map((n) => n.alt);
      const glyphs = row.querySelectorAll(
        ':scope > div > .kanjiSubArea > p.subKanji',
      );
      if (
        !labels.some((s) => ['旧字', '異体字'].includes(s)) ||
        glyphs.length !== 1
      ) {
        pending.push({ reason: '未確認の別表記欄の構造' });
        continue;
      }
      const glyph = glyphs[0],
        character = glyph.textContent.trim();
      if (!glyph.children.length && isKanjiGrapheme(character))
        relations.push({ character, parentPath: articlePath });
      else {
        const image = glyph.firstElementChild;
        const source = variantGlyphImagePath(image?.getAttribute('src'));
        if (
          glyph.children.length === 1 &&
          image.tagName === 'IMG' &&
          !character &&
          source &&
          !image.hasAttribute('srcset') &&
          !image.hasAttribute('sizes')
        )
          relations.push({ image: source, parentPath: articlePath });
        pending.push({
          reason: glyph.querySelector('img')
            ? '画像表記の文字コードは未確定'
            : '別表記が漢字1書記素ではない',
          ...(glyph.querySelector('img')
            ? { image: glyph.querySelector('img').getAttribute('src') }
            : {}),
        });
      }
    }
    return { relations, pending };
  } finally {
    dom.window.close();
  }
}

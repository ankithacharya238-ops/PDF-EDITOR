import fontkit from '@pdf-lib/fontkit';
import { StandardFonts } from 'pdf-lib';
import { resolveFontOption } from '../config/editorConfig.js';

const TTF_FONT_FILES = {
  'Times New Roman': {
    normal: 'Tinos-Regular.ttf',
    bold: 'Tinos-Bold.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  Arial: {
    normal: 'Arimo-Regular.ttf',
    bold: 'Arimo-Bold.ttf',
    italic: 'Arimo-Italic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  Helvetica: {
    normal: 'Arimo-Regular.ttf',
    bold: 'Arimo-Bold.ttf',
    italic: 'Arimo-Italic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  Inter: {
    normal: 'Inter-Regular.ttf',
    bold: 'Inter-Bold.ttf',
    italic: 'Arimo-Italic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  Roboto: {
    normal: 'Roboto-Regular.ttf',
    bold: 'Roboto-Bold.ttf',
    italic: 'Roboto-Italic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  Poppins: {
    normal: 'Poppins-Regular.ttf',
    bold: 'Poppins-Bold.ttf',
    italic: 'Poppins-Italic.ttf',
    boldItalic: 'Poppins-Bold.ttf',
  },
  'Open Sans': {
    normal: 'OpenSans-Regular.ttf',
    bold: 'OpenSans-Bold.ttf',
    italic: 'Arimo-Italic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  Montserrat: {
    normal: 'Montserrat-Regular.ttf',
    bold: 'Montserrat-Bold.ttf',
    italic: 'Arimo-Italic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  'Plus Jakarta Sans': {
    normal: 'Inter-Regular.ttf',
    bold: 'Inter-Bold.ttf',
    italic: 'Arimo-Italic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  'Space Grotesk': {
    normal: 'Inter-Regular.ttf',
    bold: 'Inter-Bold.ttf',
    italic: 'Arimo-Italic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  'DM Sans': {
    normal: 'OpenSans-Regular.ttf',
    bold: 'OpenSans-Bold.ttf',
    italic: 'Arimo-Italic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  Outfit: {
    normal: 'Poppins-Regular.ttf',
    bold: 'Poppins-Bold.ttf',
    italic: 'Poppins-Italic.ttf',
    boldItalic: 'Poppins-Bold.ttf',
  },
  Georgia: {
    normal: 'Tinos-Regular.ttf',
    bold: 'Tinos-Bold.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  'Playfair Display': {
    normal: 'PlayfairDisplay-Regular.ttf',
    bold: 'Tinos-Bold.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  Lora: {
    normal: 'Lora-Regular.ttf',
    bold: 'Tinos-Bold.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  Merriweather: {
    normal: 'Merriweather-Regular.ttf',
    bold: 'Merriweather-Bold.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  'Cormorant Garamond': {
    normal: 'Lora-Regular.ttf',
    bold: 'Tinos-Bold.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  Cinzel: {
    normal: 'PlayfairDisplay-Regular.ttf',
    bold: 'Tinos-Bold.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  'Courier New': {
    normal: 'Cousine-Regular.ttf',
    bold: 'Cousine-Bold.ttf',
    italic: 'Cousine-Italic.ttf',
    boldItalic: 'Cousine-BoldItalic.ttf',
  },
  'JetBrains Mono': {
    normal: 'JetBrainsMono-Regular.ttf',
    bold: 'Cousine-Bold.ttf',
    italic: 'Cousine-Italic.ttf',
    boldItalic: 'Cousine-BoldItalic.ttf',
  },
  'Fira Code': {
    normal: 'JetBrainsMono-Regular.ttf',
    bold: 'Cousine-Bold.ttf',
    italic: 'Cousine-Italic.ttf',
    boldItalic: 'Cousine-BoldItalic.ttf',
  },
  'Roboto Mono': {
    normal: 'Cousine-Regular.ttf',
    bold: 'Cousine-Bold.ttf',
    italic: 'Cousine-Italic.ttf',
    boldItalic: 'Cousine-BoldItalic.ttf',
  },
  Caveat: {
    normal: 'Caveat-Regular.ttf',
    bold: 'Caveat-Regular.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  'Dancing Script': {
    normal: 'Caveat-Regular.ttf',
    bold: 'Caveat-Regular.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  Pacifico: {
    normal: 'Caveat-Regular.ttf',
    bold: 'Caveat-Regular.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  'Great Vibes': {
    normal: 'Caveat-Regular.ttf',
    bold: 'Caveat-Regular.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  'Indie Flower': {
    normal: 'Caveat-Regular.ttf',
    bold: 'Caveat-Regular.ttf',
    italic: 'Tinos-Italic.ttf',
    boldItalic: 'Tinos-BoldItalic.ttf',
  },
  Orbitron: {
    normal: 'Montserrat-Regular.ttf',
    bold: 'Montserrat-Bold.ttf',
    italic: 'Arimo-Italic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  'Bebas Neue': {
    normal: 'Montserrat-Bold.ttf',
    bold: 'Montserrat-Bold.ttf',
    italic: 'Arimo-BoldItalic.ttf',
    boldItalic: 'Arimo-BoldItalic.ttf',
  },
  Syne: {
    normal: 'Poppins-Bold.ttf',
    bold: 'Poppins-Bold.ttf',
    italic: 'Poppins-Italic.ttf',
    boldItalic: 'Poppins-Bold.ttf',
  },
};

const ttfBytesPromiseCache = new Map();

function looksLikeFontBinary(bytes) {
  if (!bytes || bytes.byteLength < 64) return false;
  // SFNT TrueType/OpenType headers: 0x00010000, 'OTTO', 'true', 'typ1'
  const b0 = bytes[0];
  const b1 = bytes[1];
  const b2 = bytes[2];
  const b3 = bytes[3];
  return (
    (b0 === 0x00 && b1 === 0x01 && b2 === 0x00 && b3 === 0x00) ||
    (b0 === 0x4f && b1 === 0x54 && b2 === 0x54 && b3 === 0x4f) ||
    (b0 === 0x74 && b1 === 0x72 && b2 === 0x75 && b3 === 0x65)
  );
}

async function loadTtfFontBytes(fileName) {
  if (!fileName) return null;
  if (ttfBytesPromiseCache.has(fileName)) {
    return ttfBytesPromiseCache.get(fileName);
  }

  const promise = (async () => {
    try {
      if (typeof window !== 'undefined' && typeof fetch === 'function') {
        const res = await fetch(`./fonts/${fileName}`);
        if (res.ok) {
          const buf = await res.arrayBuffer();
          const bytes = new Uint8Array(buf);
          if (looksLikeFontBinary(bytes)) return bytes;
        }
      }
    } catch {
      // ignore browser fetch failure and try Node fallback if applicable
    }

    try {
      if (typeof process !== 'undefined' && process.versions?.node) {
        const fsPkg = ['node', 'fs', 'promises'].join(':').replace('node:fs:', 'node:fs/');
        const pathPkg = ['node', 'path'].join(':');
        const fs = await import(/* @vite-ignore */ fsPkg);
        const path = await import(/* @vite-ignore */ pathPkg);
        const fullPath = path.resolve(process.cwd(), 'public', 'fonts', fileName);
        const buf = await fs.readFile(fullPath);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        if (looksLikeFontBinary(bytes)) return bytes;
      }
    } catch {
      // fallback to StandardFonts when .ttf file is unavailable
    }
    return null;
  })();

  ttfBytesPromiseCache.set(fileName, promise);
  return promise;
}

function getFontVariantKey(isBold, isItalic) {
  if (isBold && isItalic) return 'boldItalic';
  if (isBold) return 'bold';
  if (isItalic) return 'italic';
  return 'normal';
}

function collectUsedFontSpecs(pagesState) {
  const specs = new Map();
  const addSpec = (rawFontId, weight, style) => {
    const def = resolveFontOption(rawFontId || 'Helvetica');
    const isBold = weight === 'bold' || Number(weight) >= 600;
    const isItalic = style === 'italic';
    const variant = getFontVariantKey(isBold, isItalic);
    const key = `${def.id}::${variant}`;
    if (!specs.has(key)) {
      specs.set(key, { fontId: def.id, variant, isBold, isItalic, def });
    }
  };

  for (const page of pagesState || []) {
    for (const obj of page?.fabricJson?.objects || []) {
      if (!obj || (obj.type !== 'textbox' && obj.type !== 'i-text' && obj.type !== 'text')) continue;
      const baseFontId = obj.nexFontId || (obj.fontFamily ? resolveFontOption(obj.fontFamily).id : 'Helvetica');
      const baseWeight = obj.fontWeight ?? '400';
      const baseStyle = obj.fontStyle ?? 'normal';
      addSpec(baseFontId, baseWeight, baseStyle);

      if (Array.isArray(obj.styles)) {
        for (const span of obj.styles) {
          if (!span?.style) continue;
          const st = span.style;
          const stFont = st.nexFontId || (st.fontFamily ? resolveFontOption(st.fontFamily).id : baseFontId);
          addSpec(stFont, st.fontWeight ?? baseWeight, st.fontStyle ?? baseStyle);
        }
      } else if (obj.styles && typeof obj.styles === 'object') {
        for (const lineMap of Object.values(obj.styles)) {
          if (!lineMap || typeof lineMap !== 'object') continue;
          for (const st of Object.values(lineMap)) {
            if (!st || typeof st !== 'object') continue;
            const stFont = st.nexFontId || (st.fontFamily ? resolveFontOption(st.fontFamily).id : baseFontId);
            addSpec(stFont, st.fontWeight ?? baseWeight, st.fontStyle ?? baseStyle);
          }
        }
      }
    }
  }

  return Array.from(specs.values());
}

/**
 * Registers fontkit and embeds TrueType font subsets for all typography variants
 * present in `pagesState`, falling back gracefully to StandardFonts if unavailable.
 */
export async function prepareDocumentFonts(outDoc, pagesState) {
  outDoc.registerFontkit(fontkit);

  const stdCache = {};
  const ttfCache = {};
  const usedSpecs = collectUsedFontSpecs(pagesState);

  for (const spec of usedSpecs) {
    const cacheKey = `${spec.fontId}::${spec.variant}`;
    if (ttfCache[cacheKey]) continue;

    const familyFiles = TTF_FONT_FILES[spec.fontId] || TTF_FONT_FILES.Helvetica;
    const fileName = familyFiles[spec.variant] || familyFiles.normal;
    if (fileName) {
      try {
        const bytes = await loadTtfFontBytes(fileName);
        if (bytes) {
          const embedded = await outDoc.embedFont(bytes, { subset: true });
          ttfCache[cacheKey] = { font: embedded, isTrueType: true };
          continue;
        }
      } catch (err) {
        console.warn(`TrueType embed fallback for ${spec.fontId} (${spec.variant}):`, err);
      }
    }
  }

  // Always pre-embed Helvetica fallback; lazily embed other StandardFonts only if needed
  stdCache[StandardFonts.Helvetica] = await outDoc.embedFont(StandardFonts.Helvetica);

  for (const spec of usedSpecs) {
    const cacheKey = `${spec.fontId}::${spec.variant}`;
    if (ttfCache[cacheKey]) continue;
    const stdFontName = spec.def.pdfStandard[spec.variant] || StandardFonts.Helvetica;
    if (!stdCache[stdFontName]) {
      stdCache[stdFontName] = await outDoc.embedFont(stdFontName);
    }
  }

  const getPdfFontInfoSync = (fontId = 'Helvetica', isBold = false, isItalic = false) => {
    const def = resolveFontOption(fontId);
    const variant = getFontVariantKey(isBold, isItalic);
    const ttfHit = ttfCache[`${def.id}::${variant}`];
    if (ttfHit) return ttfHit;
    const stdFont = def.pdfStandard[variant] || StandardFonts.Helvetica;
    return {
      font: stdCache[stdFont] || stdCache[StandardFonts.Helvetica],
      isTrueType: false,
    };
  };

  return { getPdfFontInfoSync };
}

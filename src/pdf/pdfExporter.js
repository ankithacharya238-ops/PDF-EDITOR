import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts, degrees, rgb, LineCapStyle } from 'pdf-lib';
import { resolveFontOption } from '../config/editorConfig.js';
import { editPageContentStream, getHiddenOcgRefSet, getHiddenPropertyNamesForPage, isOcDictHidden } from './pdfStreamEditor.js';

function finiteNum(value, fallback = 0) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function positiveNum(value, fallback = 1, min = 0.01) {
  const n = finiteNum(value, fallback);
  return n >= min ? n : fallback;
}

function hexToRgbTuple(hex = '#0f172a') {
  if (!hex || typeof hex !== 'string') return null;
  let clean = hex.trim().toLowerCase();
  if (!clean || clean === 'transparent' || clean === 'none' || clean === 'inherit' || clean === 'initial' || clean === 'unset') {
    return null;
  }
  if (clean.startsWith('rgb')) {
    const nums = clean.match(/[\d.]+/g);
    if (nums && nums.length >= 3) {
      if (nums.length >= 4 && parseFloat(nums[3]) <= 0.01) {
        return null;
      }
      return rgb(
        Math.min(1, parseFloat(nums[0]) / 255),
        Math.min(1, parseFloat(nums[1]) / 255),
        Math.min(1, parseFloat(nums[2]) / 255)
      );
    }
  }
  clean = clean.replace('#', '');
  if (clean.length === 3) {
    clean = clean
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (clean.length === 8) {
    // RRGGBBAA hex with 00 alpha is transparent
    if (parseInt(clean.slice(6, 8), 16) <= 2) return null;
    clean = clean.slice(0, 6);
  }
  if (!/^[0-9a-f]{6}$/.test(clean)) return null;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return rgb(r, g, b);
}

function sanitizeHighlightColor(color) {
  if (!color || typeof color !== 'string') return '';
  const trimmed = color.trim();
  if (!hexToRgbTuple(trimmed)) return '';
  return trimmed;
}

function isYellowPdfColorArray(cArr) {
  if (!(cArr instanceof PDFArray)) return false;
  if (cArr.size() === 3) {
    const r = cArr.lookup(0)?.asNumber?.() ?? 0;
    const g = cArr.lookup(1)?.asNumber?.() ?? 0;
    const b = cArr.lookup(2)?.asNumber?.() ?? 1;
    return r >= 0.7 && g >= 0.68 && b <= 0.45 && r - b >= 0.35 && g - b >= 0.3;
  }
  if (cArr.size() === 4) {
    const c = cArr.lookup(0)?.asNumber?.() ?? 1;
    const m = cArr.lookup(1)?.asNumber?.() ?? 1;
    const y = cArr.lookup(2)?.asNumber?.() ?? 0;
    const k = cArr.lookup(3)?.asNumber?.() ?? 1;
    return c <= 0.25 && m <= 0.3 && y >= 0.45 && k <= 0.25;
  }
  return false;
}

function getAnnotPdfRect(dict) {
  try {
    const rectArr = dict.lookup(PDFName.of('Rect'));
    if (!(rectArr instanceof PDFArray) || rectArr.size() < 4) return null;
    const x1 = rectArr.lookup(0)?.asNumber?.();
    const y1 = rectArr.lookup(1)?.asNumber?.();
    const x2 = rectArr.lookup(2)?.asNumber?.();
    const y2 = rectArr.lookup(3)?.asNumber?.();
    if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
    return {
      minX: Math.min(x1, x2),
      minY: Math.min(y1, y2),
      maxX: Math.max(x1, x2),
      maxY: Math.max(y1, y2),
    };
  } catch {
    return null;
  }
}

function pdfRectsOverlap(a, b, pad = 3) {
  if (!a || !b) return false;
  return (
    a.minX <= b.maxX + pad &&
    a.maxX >= b.minX - pad &&
    a.minY <= b.maxY + pad &&
    a.maxY >= b.minY - pad
  );
}

function isApAppearanceHiddenOrEmpty(dict, ap) {
  if (!(ap instanceof PDFDict)) return true;
  const apN = ap.lookup(PDFName.of('N'));
  if (!apN) return true;
  if (apN instanceof PDFRawStream) {
    return (apN.getContents()?.length ?? 0) === 0;
  }
  if (apN instanceof PDFDict) {
    const asObj = dict.lookup(PDFName.of('AS'));
    const asName = asObj instanceof PDFName ? asObj.asString() : '';
    if (asName === '/Off') return true;
    if (asName) {
      const stateStream = apN.lookup(PDFName.of(asName.slice(1)));
      if (!stateStream) return true;
    }
  }
  return false;
}

/**
 * Strips ONLY hidden/NoView/Invisible/OFF-layer annotations and unwanted yellow
 * highlights (hidden, empty-appearance, zero-opacity, or overlapping edited/deleted areas)
 * while preserving all intentional red markings, underlines, inks, and borders.
 */
function stripHiddenPageAnnotations(outPage, srcPage, hiddenOcgRefs, removedHighlightAreas = []) {
  try {
    const outAnnots = outPage.node.lookup(PDFName.of('Annots'));
    const srcAnnots = srcPage?.node?.lookup(PDFName.of('Annots'));
    if (!(outAnnots instanceof PDFArray)) return;

    const kept = [];
    let removedAny = false;

    for (let i = 0; i < outAnnots.size(); i++) {
      const refOrDict = outAnnots.get(i);
      const dict = outAnnots.lookup(i);
      const srcDict = srcAnnots instanceof PDFArray && i < srcAnnots.size() ? srcAnnots.lookup(i) : dict;
      if (!(dict instanceof PDFDict)) {
        kept.push(refOrDict);
        continue;
      }

      const flagsObj = dict.lookup(PDFName.of('F'));
      const flags = typeof flagsObj?.asNumber === 'function' ? flagsObj.asNumber() : 0;
      // Bit 1 (Invisible), Bit 2 (Hidden), Bit 32 (NoView), Bit 64 (ToggleNoView)
      const isHiddenFlag = (flags & (1 | 2 | 32 | 64)) !== 0;

      const srcOcRaw = srcDict instanceof PDFDict ? srcDict.get(PDFName.of('OC')) : null;
      const srcOcResolved = srcDict instanceof PDFDict ? srcDict.lookup(PDFName.of('OC')) : null;
      const isHiddenOcg =
        isOcDictHidden(srcOcRaw, hiddenOcgRefs) || isOcDictHidden(srcOcResolved, hiddenOcgRefs);

      const caObj = dict.lookup(PDFName.of('CA'));
      const ca = typeof caObj?.asNumber === 'function' ? caObj.asNumber() : 1;
      const asObj = dict.lookup(PDFName.of('AS'));
      const isAsOff = asObj instanceof PDFName && asObj.asString() === '/Off';

      const subtype = dict.lookup(PDFName.of('Subtype'));
      const subtypeStr = subtype instanceof PDFName ? subtype.asString() : '';

      let stripYellowHighlight = false;
      if (subtypeStr === '/Highlight') {
        const ap = dict.lookup(PDFName.of('AP'));
        const cArr = dict.lookup(PDFName.of('C'));
        const isYellowOrDefault = !(cArr instanceof PDFArray) || isYellowPdfColorArray(cArr);
        if (isYellowOrDefault) {
          const apEmpty = isApAppearanceHiddenOrEmpty(dict, ap);
          const rect = getAnnotPdfRect(dict);
          const overlapsRemoved =
            rect && removedHighlightAreas.some((area) => pdfRectsOverlap(rect, area, 4));
          if (apEmpty || ca <= 0.02 || isAsOff || overlapsRemoved) {
            stripYellowHighlight = true;
          }
        }
      }

      if (isHiddenFlag || isHiddenOcg || ca <= 0.02 || isAsOff || stripYellowHighlight) {
        removedAny = true;
      } else {
        kept.push(refOrDict);
      }
    }

    if (removedAny) {
      if (kept.length === 0) {
        outPage.node.delete(PDFName.of('Annots'));
      } else {
        const nextArr = outPage.doc.context.obj(kept);
        outPage.node.set(PDFName.of('Annots'), nextArr);
      }
    }
  } catch {
    // ignore malformed Annots
  }
}

async function dataUrlToBytesAndMime(dataUrl) {
  if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx !== -1) {
      const header = dataUrl.slice(5, commaIdx);
      const mime = header.split(';')[0] || 'image/png';
      const payload = dataUrl.slice(commaIdx + 1);
      if (header.includes(';base64')) {
        const binStr = atob(payload);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) {
          bytes[i] = binStr.charCodeAt(i);
        }
        return { bytes, mime };
      }
      const decoded = decodeURIComponent(payload);
      return { bytes: new TextEncoder().encode(decoded), mime };
    }
  }
  const res = await fetch(dataUrl);
  const buf = await res.arrayBuffer();
  const mime = res.headers?.get('content-type') || 'image/png';
  return { bytes: new Uint8Array(buf), mime };
}

async function convertWebpOrAnyToPngBytes(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (!w || !h) return reject(new Error('Image has zero dimensions'));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      if (!ctx) return reject(new Error('Canvas context unavailable'));
      ctx.drawImage(img, 0, 0);
      c.toBlob(async (blob) => {
        if (!blob) return reject(new Error('PNG conversion failed'));
        const arr = new Uint8Array(await blob.arrayBuffer());
        resolve(arr);
      }, 'image/png');
    };
    img.onerror = reject;
    img.src = dataUrl;
  });
}

async function embedFabricImage(pdfDoc, src) {
  const { bytes, mime } = await dataUrlToBytesAndMime(src);
  if (mime === 'image/png') {
    try {
      return await pdfDoc.embedPng(bytes);
    } catch {
      const pngBytes = await convertWebpOrAnyToPngBytes(src);
      return pdfDoc.embedPng(pngBytes);
    }
  }
  if (mime === 'image/jpeg' || mime === 'image/jpg') {
    try {
      return await pdfDoc.embedJpg(bytes);
    } catch {
      const pngBytes = await convertWebpOrAnyToPngBytes(src);
      return pdfDoc.embedPng(pngBytes);
    }
  }
  const pngBytes = await convertWebpOrAnyToPngBytes(src);
  return pdfDoc.embedPng(pngBytes);
}

function getFontVariantKey(isBold, isItalic) {
  if (isBold && isItalic) return 'boldItalic';
  if (isBold) return 'bold';
  if (isItalic) return 'italic';
  return 'normal';
}

const SAFE_WINANSI_CONTROL = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g;

function sanitizeWinAnsi(text = '') {
  return String(text ?? '')
    .replace(/\t/g, ' ')
    .replace(/\r/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '')
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2014/g, '--')
    .replace(/[\u2013\u2212]/g, '-')
    .replace(/[\u2022\u25CF\u25AA\u2023\u2043\u2713\u2714]/g, '*')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(SAFE_WINANSI_CONTROL, ' ')
    .replace(/[^\x0A\x20-\xFF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u201A\u201E\u2020\u2021\u2026\u2030\u2039\u203A\u20AC\u2122]/g, '?');
}

function measureCharSafe(font, ch, fontSize) {
  if (!ch) return { ch: '', w: 0 };
  const safeSize = positiveNum(fontSize, 12, 0.5);
  try {
    return { ch, w: font.widthOfTextAtSize(ch, safeSize) };
  } catch {
    let safeStr = '';
    for (const unit of ch) {
      try {
        font.widthOfTextAtSize(unit, safeSize);
        safeStr += unit;
      } catch {
        safeStr += '?';
      }
    }
    try {
      return { ch: safeStr, w: font.widthOfTextAtSize(safeStr, safeSize) };
    } catch {
      return { ch: '?', w: font.widthOfTextAtSize('?', safeSize) };
    }
  }
}

/**
 * Resolves per-character style overrides from either Fabric's serialized
 * [{ start, end, style }] array or 2D { lineIdx: { charIdx: style } } map.
 */
function buildCharStyleLookup(obj) {
  const text = obj.text || '';
  const perChar = new Array(text.length).fill(null);

  if (Array.isArray(obj.styles)) {
    for (const span of obj.styles) {
      if (!span || !span.style) continue;
      const s = Math.max(0, span.start || 0);
      const e = Math.min(text.length, span.end ?? s);
      for (let i = s; i < e; i++) {
        perChar[i] = { ...(perChar[i] || {}), ...span.style };
      }
    }
  } else if (obj.styles && typeof obj.styles === 'object') {
    const rawLines = text.split('\n');
    let offset = 0;
    for (let li = 0; li < rawLines.length; li++) {
      const lineMap = obj.styles[li];
      if (lineMap && typeof lineMap === 'object') {
        for (const [ciStr, st] of Object.entries(lineMap)) {
          const ci = Number(ciStr);
          if (!Number.isNaN(ci) && offset + ci < text.length) {
            perChar[offset + ci] = { ...(perChar[offset + ci] || {}), ...st };
          }
        }
      }
      offset += rawLines[li].length + 1;
    }
  }

  return (charIdx) => {
    const st = perChar[charIdx] || {};
    const scaleY = positiveNum(Math.abs(finiteNum(obj.scaleY, 1)), 1, 0.01);
    const rawSize = positiveNum(st.fontSize ?? obj.fontSize, 16, 1);
    const fontWeight = st.fontWeight ?? obj.fontWeight ?? '400';
    const fontStyle = st.fontStyle ?? obj.fontStyle ?? 'normal';
    const isBold = fontWeight === 'bold' || Number(fontWeight) >= 600;
    const isItalic = fontStyle === 'italic';
    const fontId = st.nexFontId || (st.fontFamily ? resolveFontOption(st.fontFamily).id : obj.nexFontId || 'Helvetica');

    const rawHighlight =
      st.nexHighlightApplied === false
        ? ''
        : st.nexHighlightApplied === true
        ? st.textBackgroundColor
        : obj.nexHighlightApplied === true && st.textBackgroundColor === undefined
        ? obj.textBackgroundColor
        : '';

    return {
      fontId,
      fontSize: positiveNum(rawSize * scaleY, 16, 1),
      isBold,
      isItalic,
      underline: Boolean(st.underline !== undefined ? st.underline : obj.underline),
      fill: st.fill || obj.fill || '#0f172a',
      textBackgroundColor: sanitizeHighlightColor(rawHighlight),
    };
  };
}

function wrapStyledTextToWidth(text, getCharStyle, getPdfFontSync, maxWidth, charSpacingPt = 0) {
  const lines = [];
  let cursor = 0;
  const paragraphs = (text || '').split('\n');
  const safeMaxWidth = positiveNum(maxWidth, 240, 1);
  const safeSpacing = finiteNum(charSpacingPt, 0);

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const rawPara = paragraphs[pIdx];
    const para = rawPara.endsWith('\r') ? rawPara.slice(0, -1) : rawPara;
    if (!para) {
      lines.push({ chars: [], isLastInPara: true });
      cursor += rawPara.length + 1;
      continue;
    }

    const tokens = [];
    let pos = 0;
    while (pos < para.length) {
      const isSpace = para[pos] === ' ' || para[pos] === '\t';
      let end = pos + 1;
      while (end < para.length && (para[end] === ' ' || para[end] === '\t') === isSpace) end++;
      const chars = [];
      for (let k = pos; k < end; k++) {
        const sanitized = sanitizeWinAnsi(para[k]);
        const style = getCharStyle(cursor + k);
        const font = getPdfFontSync(style.fontId, style.isBold, style.isItalic);
        const { ch, w: rawW } = measureCharSafe(font, sanitized, style.fontSize);
        const w = ch ? rawW + safeSpacing : 0;
        chars.push({ ch, style, font, w });
      }
      tokens.push({ isSpace, chars, width: chars.reduce((a, c) => a + c.w, 0) });
      pos = end;
    }

    let currentChars = [];
    let currentWidth = 0;
    for (const tok of tokens) {
      if (currentChars.length === 0 && tok.isSpace) continue;
      if (currentWidth + tok.width <= safeMaxWidth + 4 || currentChars.length === 0) {
        currentChars.push(...tok.chars);
        currentWidth += tok.width;
      } else {
        // Trim trailing spaces on wrap
        while (currentChars.length > 0 && currentChars[currentChars.length - 1].ch === ' ') {
          currentChars.pop();
        }
        lines.push({ chars: currentChars, isLastInPara: false });
        currentChars = tok.isSpace ? [] : [...tok.chars];
        currentWidth = tok.isSpace ? 0 : tok.width;
      }
    }
    if (currentChars.length > 0) {
      lines.push({ chars: currentChars, isLastInPara: true });
    }
    cursor += rawPara.length + 1;
  }

  return lines;
}

function visualPointToMediaBox(vx, vy, mediaW, mediaH, totalRotDeg) {
  const rot = ((totalRotDeg % 360) + 360) % 360;
  if (rot === 90) return { x: vy, y: vx };
  if (rot === 180) return { x: mediaW - vx, y: vy };
  if (rot === 270) return { x: mediaW - vy, y: mediaH - vx };
  return { x: vx, y: mediaH - vy };
}

function rotatePointAround(px, py, ox, oy, angleDeg) {
  if (!angleDeg) return { x: px, y: py };
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = px - ox;
  const dy = py - oy;
  return {
    x: ox + dx * cos - dy * sin,
    y: oy + dx * sin + dy * cos,
  };
}

function computePathOffsetFallback(path) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const cmd of path) {
    for (let i = 1; i + 1 < cmd.length; i += 2) {
      const x = cmd[i];
      const y = cmd[i + 1];
      if (typeof x === 'number' && typeof y === 'number') {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0 };
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

function roundedRectSvgPath(w, h, rx, ry) {
  const rX = Math.min(rx || 0, w / 2);
  const rY = Math.min(ry || rx || 0, h / 2);
  return `M ${rX} 0 L ${w - rX} 0 Q ${w} 0 ${w} ${rY} L ${w} ${h - rY} Q ${w} ${h} ${w - rX} ${h} L ${rX} ${h} Q 0 ${h} 0 ${h - rY} L 0 ${rY} Q 0 0 ${rX} 0 Z`;
}

/**
 * Exports the full edited PDF document using pdf-lib, preserving selective per-run
 * typography, inline text highlighting, alignment, stream removals, images, and pages.
 */
export async function exportEditedPdf({ originalPdfBytes, pagesState, pageMetadataMap = {} }) {
  if (!originalPdfBytes || originalPdfBytes.byteLength === 0) {
    throw new Error('Original PDF data is missing or empty. Please re-open the PDF and try again.');
  }
  if (!Array.isArray(pagesState) || pagesState.length === 0) {
    throw new Error('There are no pages available to export.');
  }

  let srcDoc;
  try {
    srcDoc = await PDFDocument.load(originalPdfBytes, { ignoreEncryption: true });
  } catch (err) {
    throw new Error(`Could not read source PDF structure: ${err?.message || 'Unsupported PDF file'}`);
  }
  const outDoc = await PDFDocument.create();
  const hiddenOcgRefs = getHiddenOcgRefSet(srcDoc);

  // Pre-embed all standard font variants so styled wrapping can query synchronously
  const fontCache = {};
  const allStdFonts = [
    StandardFonts.Helvetica,
    StandardFonts.HelveticaBold,
    StandardFonts.HelveticaOblique,
    StandardFonts.HelveticaBoldOblique,
    StandardFonts.TimesRoman,
    StandardFonts.TimesRomanBold,
    StandardFonts.TimesRomanItalic,
    StandardFonts.TimesRomanBoldItalic,
    StandardFonts.Courier,
    StandardFonts.CourierBold,
    StandardFonts.CourierOblique,
    StandardFonts.CourierBoldOblique,
  ];
  for (const sf of allStdFonts) {
    fontCache[sf] = await outDoc.embedFont(sf);
  }

  const getPdfFontSync = (fontId = 'Helvetica', isBold = false, isItalic = false) => {
    const def = resolveFontOption(fontId);
    const variant = getFontVariantKey(isBold, isItalic);
    const stdFont = def.pdfStandard[variant] || StandardFonts.Helvetica;
    return fontCache[stdFont];
  };

  const stats = {
    totalPages: pagesState.length,
    streamRemovedText: 0,
    streamRemovedImages: 0,
    fallbackMaskedItems: 0,
    drawnObjects: 0,
  };

  for (let pIdx = 0; pIdx < pagesState.length; pIdx++) {
    const pageSpec = pagesState[pIdx];
    let outPage;
    let totalRotation = 0;

    if (pageSpec.isBlank) {
      outPage = outDoc.addPage([positiveNum(pageSpec.width, 612, 72), positiveNum(pageSpec.height, 792, 72)]);
      if (pageSpec.rotationDelta) {
        totalRotation = pageSpec.rotationDelta % 360;
        outPage.setRotation(degrees(totalRotation));
      }
    } else {
      const srcIdx = pageSpec.sourcePageIndex;
      if (!Number.isInteger(srcIdx) || srcIdx < 0 || srcIdx >= srcDoc.getPageCount()) {
        throw new Error(`Invalid source page reference (${srcIdx}) on page ${pIdx + 1}`);
      }
      const [copied] = await outDoc.copyPages(srcDoc, [srcIdx]);
      outPage = outDoc.addPage(copied);
      const existingRot = outPage.getRotation().angle || 0;
      totalRotation = ((existingRot + (pageSpec.rotationDelta || 0)) % 360 + 360) % 360;
      if (pageSpec.rotationDelta) {
        outPage.setRotation(degrees(totalRotation));
      }
    }

    const { width: mediaW, height: mediaH } = outPage.getSize();
    const meta = pageSpec.isBlank ? null : pageMetadataMap?.[pageSpec.sourcePageIndex];

    if (!pageSpec.isBlank) {
      const srcPage = srcDoc.getPage(pageSpec.sourcePageIndex);
      const hiddenPropNames = getHiddenPropertyNamesForPage(srcPage.node, hiddenOcgRefs);
      const removedTextIds = new Set(pageSpec.removedTextIds || []);
      const removedImageIds = new Set(pageSpec.removedImageIds || []);
      const removedHighlightIds = new Set(pageSpec.removedHighlightIds || []);

      const removedRawItems = [];
      const removedHighlightAreas = [];
      for (const block of meta?.textBlocks || []) {
        if (removedTextIds.has(block.id)) {
          for (let r = 0; r < (block.rawItems || []).length; r++) {
            const ri = block.rawItems[r];
            removedRawItems.push({ ...ri, _blockId: block.id, _uid: `${block.id}-${r}` });
            if (Number.isFinite(ri.pdfX) && Number.isFinite(ri.pdfY)) {
              const rw = positiveNum(ri.pdfWidth, 24, 1);
              const rh = positiveNum(ri.pdfFontSize, 12, 1);
              removedHighlightAreas.push({
                id: `${block.id}-${r}`,
                minX: ri.pdfX,
                minY: ri.pdfY - rh * 0.25,
                maxX: ri.pdfX + rw,
                maxY: ri.pdfY + rh * 0.95,
              });
            }
          }
        }
      }
      for (const hl of meta?.highlights || []) {
        if (removedHighlightIds.has(hl.id) && Number.isFinite(hl.pdfX) && Number.isFinite(hl.pdfY)) {
          removedHighlightAreas.push({
            id: hl.id,
            minX: hl.pdfX,
            minY: hl.pdfY,
            maxX: hl.pdfX + positiveNum(hl.pdfWidth, 20, 1),
            maxY: hl.pdfY + positiveNum(hl.pdfHeight, 12, 1),
          });
        }
      }

      stripHiddenPageAnnotations(outPage, srcPage, hiddenOcgRefs, removedHighlightAreas);
      const removedImages = (meta?.images || []).filter((img) => removedImageIds.has(img.id));

      let streamRes = {
        matchedTextCount: 0,
        unmatchedTextItems: removedRawItems,
        matchedImageCount: 0,
        unmatchedImages: removedImages,
      };
      try {
        streamRes = editPageContentStream(outDoc, outPage, {
          removedRawTextItems: removedRawItems,
          removedImages,
          removedHighlightAreas,
          hiddenOcgRefs,
          hiddenPropNames,
        });
      } catch (err) {
        console.warn(`Content stream editing fallback on page ${pIdx + 1}:`, err);
      }

      stats.streamRemovedText += streamRes.matchedTextCount;
      stats.streamRemovedImages += streamRes.matchedImageCount;

      for (const fallbackText of streamRes.unmatchedTextItems) {
        const fx = finiteNum(fallbackText.pdfX, NaN);
        const fy = finiteNum(fallbackText.pdfY, NaN);
        const fw = finiteNum(fallbackText.pdfWidth, NaN);
        const ffs = positiveNum(fallbackText.pdfFontSize, 12, 1);
        if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fw) || fw <= 0) continue;
        stats.fallbackMaskedItems++;
        const block = meta?.textBlocks?.find((b) => b.id === fallbackText._blockId);
        const bgColor = hexToRgbTuple(block?.bgSampleColor || '#ffffff') || rgb(1, 1, 1);
        outPage.drawRectangle({
          x: Math.max(0, fx - 1),
          y: Math.max(0, fy - ffs * 0.08),
          width: fw + 3,
          height: ffs * 1.02,
          color: bgColor,
        });
      }
      for (const fallbackImg of streamRes.unmatchedImages) {
        const ix = finiteNum(fallbackImg.pdfX, NaN);
        const iy = finiteNum(fallbackImg.pdfY, NaN);
        const iw = finiteNum(fallbackImg.pdfWidth, NaN);
        const ih = finiteNum(fallbackImg.pdfHeight, NaN);
        if (!Number.isFinite(ix) || !Number.isFinite(iy) || !Number.isFinite(iw) || !Number.isFinite(ih) || iw <= 0 || ih <= 0) continue;
        stats.fallbackMaskedItems++;
        outPage.drawRectangle({
          x: ix,
          y: iy,
          width: iw,
          height: ih,
          color: rgb(1, 1, 1),
        });
      }
    }

    const toMedia = (vx, vy) => visualPointToMediaBox(vx, vy, mediaW, mediaH, totalRotation);
    const objAngleInMedia = (fabricAngle = 0) => -(fabricAngle || 0) + totalRotation;

    const fabricObjects = pageSpec.fabricJson?.objects || [];
    for (const obj of fabricObjects) {
      if (!obj || obj.visible === false) continue;
      const scaleX = positiveNum(Math.abs(finiteNum(obj.scaleX, 1)), 1, 0.01);
      const scaleY = positiveNum(Math.abs(finiteNum(obj.scaleY, 1)), 1, 0.01);
      const angle = finiteNum(obj.angle, 0);
      const opacity = Math.min(1, Math.max(0, finiteNum(obj.opacity, 1)));
      if (opacity <= 0.01) continue;

      if (obj.type === 'textbox' || obj.type === 'i-text' || obj.type === 'text') {
        const baseFontSize = positiveNum(finiteNum(obj.fontSize, 16) * scaleY, 16, 1);
        const charSpacingPt = (finiteNum(obj.charSpacing, 0) / 1000) * baseFontSize;
        const boxWidth = positiveNum(finiteNum(obj.width, 240) * scaleX, 240, 2);
        const lineHeightMult = positiveNum(obj.lineHeight, 1.2, 0.5);
        const getCharStyle = buildCharStyleLookup(obj);

        const lines = wrapStyledTextToWidth(
          obj.text || '',
          getCharStyle,
          getPdfFontSync,
          boxWidth,
          charSpacingPt
        );

        const baseLeft = finiteNum(obj.left, 0);
        const baseTop = finiteNum(obj.top, 0);
        let currentVy = baseTop;

        lines.forEach((lineObj) => {
          const chars = lineObj.chars;
          const maxLineFontSize =
            chars.length > 0
              ? Math.max(...chars.map((c) => c.style.fontSize))
              : baseFontSize;

          if (chars.length === 0) {
            currentVy += maxLineFontSize * lineHeightMult;
            return;
          }

          const rawLineWidth = chars.reduce((acc, c) => acc + c.w, 0) - charSpacingPt;
          let startVx = baseLeft;
          if (obj.textAlign === 'center') {
            startVx = baseLeft + Math.max(0, (boxWidth - rawLineWidth) / 2);
          } else if (obj.textAlign === 'right') {
            startVx = baseLeft + Math.max(0, boxWidth - rawLineWidth);
          }

          const spaceCount = chars.filter((c) => c.ch === ' ').length;
          const extraSpacePerGap =
            obj.textAlign === 'justify' && !lineObj.isLastInPara && spaceCount > 0
              ? Math.max(0, (boxWidth - rawLineWidth) / spaceCount)
              : 0;

          const baselineVy = currentVy + maxLineFontSize * 0.88;

          // Group consecutive characters with matching styles into runs
          const runs = [];
          let cursorVx = startVx;
          for (const c of chars) {
            const advance = c.w + (c.ch === ' ' ? extraSpacePerGap : 0);
            const prev = runs[runs.length - 1];
            const sameRun =
              prev &&
              prev.style.fontId === c.style.fontId &&
              prev.style.fontSize === c.style.fontSize &&
              prev.style.isBold === c.style.isBold &&
              prev.style.isItalic === c.style.isItalic &&
              prev.style.fill === c.style.fill &&
              prev.style.underline === c.style.underline &&
              prev.style.textBackgroundColor === c.style.textBackgroundColor &&
              c.ch !== ' '; // split spaces cleanly when justifying

            if (sameRun && extraSpacePerGap === 0) {
              prev.text += c.ch;
              prev.width += advance;
            } else {
              runs.push({
                text: c.ch,
                startVx: cursorVx,
                width: advance,
                style: c.style,
                font: c.font,
              });
            }
            cursorVx += advance;
          }

          // Merge adjacent runs with identical styles when not justified (cleaner PDF text streams)
          const mergedRuns = [];
          for (const r of runs) {
            const prev = mergedRuns[mergedRuns.length - 1];
            if (
              prev &&
              extraSpacePerGap === 0 &&
              prev.style.fontId === r.style.fontId &&
              prev.style.fontSize === r.style.fontSize &&
              prev.style.isBold === r.style.isBold &&
              prev.style.isItalic === r.style.isItalic &&
              prev.style.fill === r.style.fill &&
              prev.style.underline === r.style.underline &&
              prev.style.textBackgroundColor === r.style.textBackgroundColor
            ) {
              prev.text += r.text;
              prev.width += r.width;
            } else {
              mergedRuns.push(r);
            }
          }

          for (const run of mergedRuns) {
            if (!run.text) continue;
            const rSize = positiveNum(run.style.fontSize, 12, 1);
            const runWidth = positiveNum(run.width, rSize * 0.4, 0);
            const rColor = hexToRgbTuple(run.style.fill) || rgb(0.06, 0.09, 0.16);

            // 1. Inline text highlight rectangle behind text (never changes font or size)
            if (run.style.textBackgroundColor && run.style.textBackgroundColor !== 'transparent') {
              const hlCol = hexToRgbTuple(run.style.textBackgroundColor);
              if (hlCol) {
                const hlHeight = rSize * 1.14;
                const hlBl = rotatePointAround(
                  run.startVx,
                  baselineVy + rSize * 0.22,
                  baseLeft,
                  baseTop,
                  angle
                );
                const hlMedia = toMedia(hlBl.x, hlBl.y);
                outPage.drawRectangle({
                  x: hlMedia.x,
                  y: hlMedia.y,
                  width: Math.max(2, runWidth),
                  height: hlHeight,
                  color: hlCol,
                  opacity: opacity * 0.85,
                  rotate: degrees(objAngleInMedia(angle)),
                });
              }
            }

            // 2. Text run drawing
            if (Math.abs(charSpacingPt) > 0.05) {
              let chVx = run.startVx;
              for (const rawCh of run.text) {
                const safe = measureCharSafe(run.font, rawCh, rSize);
                const rv = rotatePointAround(chVx, baselineVy, baseLeft, baseTop, angle);
                const mp = toMedia(rv.x, rv.y);
                outPage.drawText(safe.ch, {
                  x: mp.x,
                  y: mp.y,
                  size: rSize,
                  font: run.font,
                  color: rColor,
                  opacity,
                  rotate: degrees(objAngleInMedia(angle)),
                });
                chVx += safe.w + charSpacingPt;
              }
            } else {
              const safeRun = measureCharSafe(run.font, run.text, rSize);
              const rv = rotatePointAround(run.startVx, baselineVy, baseLeft, baseTop, angle);
              const mp = toMedia(rv.x, rv.y);
              outPage.drawText(safeRun.ch, {
                x: mp.x,
                y: mp.y,
                size: rSize,
                font: run.font,
                color: rColor,
                opacity,
                rotate: degrees(objAngleInMedia(angle)),
              });
            }

            // 3. Underline
            if (run.style.underline && run.text.trim().length > 0) {
              const ulY = baselineVy + Math.max(1.5, rSize * 0.12);
              const rs = rotatePointAround(run.startVx, ulY, baseLeft, baseTop, angle);
              const re = rotatePointAround(run.startVx + runWidth, ulY, baseLeft, baseTop, angle);
              outPage.drawLine({
                start: toMedia(rs.x, rs.y),
                end: toMedia(re.x, re.y),
                thickness: Math.max(0.8, rSize * 0.06),
                color: rColor,
                opacity,
              });
            }
          }

          currentVy += maxLineFontSize * lineHeightMult;
        });
        stats.drawnObjects++;
      } else if (obj.type === 'image' && obj.src) {
        try {
          const embedded = await embedFabricImage(outDoc, obj.src);
          const w = positiveNum(finiteNum(obj.width, embedded.width) * scaleX, embedded.width || 60, 1);
          const h = positiveNum(finiteNum(obj.height, embedded.height) * scaleY, embedded.height || 60, 1);
          const left = finiteNum(obj.left, 0);
          const top = finiteNum(obj.top, 0);
          const blVis = rotatePointAround(left, top + h, left, top, angle);
          const blMedia = toMedia(blVis.x, blVis.y);

          outPage.drawImage(embedded, {
            x: blMedia.x,
            y: blMedia.y,
            width: w,
            height: h,
            opacity,
            rotate: degrees(objAngleInMedia(angle)),
          });
          stats.drawnObjects++;
        } catch (err) {
          console.warn('Skipped image during export:', err);
        }
      } else if (obj.type === 'rect') {
        const w = Math.abs(finiteNum(obj.width, 0)) * scaleX;
        const h = Math.abs(finiteNum(obj.height, 0)) * scaleY;
        if (w < 0.5 || h < 0.5) continue;
        if (obj.nexKind === 'highlight' && (w < 4 || h < 4)) continue;
        const left = finiteNum(obj.left, 0);
        const top = finiteNum(obj.top, 0);
        const fillCol = hexToRgbTuple(obj.fill);
        const strokeCol = hexToRgbTuple(obj.stroke);
        if (!fillCol && !strokeCol) continue;
        const strokeWidth = Math.max(0, finiteNum(obj.strokeWidth, 0) * Math.max(scaleX, scaleY));

        if (finiteNum(obj.rx, 0) > 0 && totalRotation === 0 && !angle) {
          const svgPath = roundedRectSvgPath(
            w,
            h,
            finiteNum(obj.rx, 0) * scaleX,
            finiteNum(obj.ry ?? obj.rx, 0) * scaleY
          );
          outPage.drawSvgPath(svgPath, {
            x: left,
            y: mediaH - top,
            color: fillCol || undefined,
            borderColor: strokeCol || undefined,
            borderWidth: strokeCol ? strokeWidth : 0,
            opacity,
            borderOpacity: opacity,
          });
        } else {
          const blVis = rotatePointAround(left, top + h, left, top, angle);
          const blMedia = toMedia(blVis.x, blVis.y);
          outPage.drawRectangle({
            x: blMedia.x,
            y: blMedia.y,
            width: w,
            height: h,
            color: fillCol || undefined,
            borderColor: strokeCol || undefined,
            borderWidth: strokeCol ? strokeWidth : 0,
            opacity,
            borderOpacity: opacity,
            rotate: degrees(objAngleInMedia(angle)),
          });
        }
        stats.drawnObjects++;
      } else if (obj.type === 'circle' || obj.type === 'ellipse') {
        const rx = positiveNum(finiteNum(obj.radius ?? obj.rx ?? finiteNum(obj.width, 40) / 2, 20) * scaleX, 20, 0.5);
        const ry = positiveNum(finiteNum(obj.radius ?? obj.ry ?? finiteNum(obj.height, 40) / 2, 20) * scaleY, 20, 0.5);
        const left = finiteNum(obj.left, 0);
        const top = finiteNum(obj.top, 0);
        const centerVis = rotatePointAround(left + rx, top + ry, left, top, angle);
        const centerMedia = toMedia(centerVis.x, centerVis.y);
        const fillCol = hexToRgbTuple(obj.fill);
        const strokeCol = hexToRgbTuple(obj.stroke);
        if (!fillCol && !strokeCol) continue;
        const strokeWidth = Math.max(0, finiteNum(obj.strokeWidth, 0) * Math.max(scaleX, scaleY));

        outPage.drawEllipse({
          x: centerMedia.x,
          y: centerMedia.y,
          xScale: rx,
          yScale: ry,
          color: fillCol || undefined,
          borderColor: strokeCol || undefined,
          borderWidth: strokeCol ? strokeWidth : 0,
          opacity,
          borderOpacity: opacity,
          rotate: degrees(objAngleInMedia(angle)),
        });
        stats.drawnObjects++;
      } else if (obj.type === 'triangle') {
        const w = positiveNum(finiteNum(obj.width, 60) * scaleX, 60, 1);
        const h = positiveNum(finiteNum(obj.height, 60) * scaleY, 60, 1);
        const left = finiteNum(obj.left, 0);
        const top = finiteNum(obj.top, 0);
        const fillCol = hexToRgbTuple(obj.fill);
        const strokeCol = hexToRgbTuple(obj.stroke);
        if (!fillCol && !strokeCol) continue;
        const sw = Math.max(0.5, finiteNum(obj.strokeWidth, 2) * Math.max(scaleX, scaleY));

        const rp1 = rotatePointAround(left + w / 2, top, left, top, angle);
        const rp2 = rotatePointAround(left + w, top + h, left, top, angle);
        const rp3 = rotatePointAround(left, top + h, left, top, angle);
        const p1 = toMedia(rp1.x, rp1.y);
        const p2 = toMedia(rp2.x, rp2.y);
        const p3 = toMedia(rp3.x, rp3.y);

        if (totalRotation === 0 && !angle) {
          const svgPath = `M ${w / 2} 0 L ${w} ${h} L 0 ${h} Z`;
          outPage.drawSvgPath(svgPath, {
            x: left,
            y: mediaH - top,
            color: fillCol || undefined,
            borderColor: strokeCol || undefined,
            borderWidth: strokeCol ? sw : 0,
            opacity,
            borderOpacity: opacity,
          });
        } else {
          const col = strokeCol || fillCol || rgb(0.22, 0.74, 0.97);
          outPage.drawLine({ start: p1, end: p2, thickness: sw, color: col, opacity });
          outPage.drawLine({ start: p2, end: p3, thickness: sw, color: col, opacity });
          outPage.drawLine({ start: p3, end: p1, thickness: sw, color: col, opacity });
        }
        stats.drawnObjects++;
      } else if (obj.type === 'line') {
        const left = finiteNum(obj.left, 0);
        const top = finiteNum(obj.top, 0);
        const w = finiteNum(obj.width, 0) * scaleX;
        const h = finiteNum(obj.height, 0) * scaleY;
        const useBounds = obj.x1 === undefined;
        const vStartX = useBounds ? left : left + (finiteNum(obj.x1, 0) <= finiteNum(obj.x2, 0) ? 0 : w);
        const vStartY = useBounds ? top : top + (finiteNum(obj.y1, 0) <= finiteNum(obj.y2, 0) ? 0 : h);
        const vEndX = useBounds ? left + w : left + (finiteNum(obj.x1, 0) <= finiteNum(obj.x2, 0) ? w : 0);
        const vEndY = useBounds ? top + h : top + (finiteNum(obj.y1, 0) <= finiteNum(obj.y2, 0) ? h : 0);

        const rStart = rotatePointAround(vStartX, vStartY, left, top, angle);
        const rEnd = rotatePointAround(vEndX, vEndY, left, top, angle);

        outPage.drawLine({
          start: toMedia(rStart.x, rStart.y),
          end: toMedia(rEnd.x, rEnd.y),
          thickness: Math.max(1, finiteNum(obj.strokeWidth, 2) * Math.max(scaleX, scaleY)),
          color: hexToRgbTuple(obj.stroke || '#38bdf8') || rgb(0.22, 0.74, 0.97),
          opacity,
          lineCap: LineCapStyle.Round,
        });
        stats.drawnObjects++;
      } else if (obj.type === 'path' && Array.isArray(obj.path)) {
        const strokeCol = hexToRgbTuple(obj.stroke || '#0f172a');
        const fillCol = hexToRgbTuple(obj.fill);
        const sw = Math.max(0.8, finiteNum(obj.strokeWidth, 2) * Math.max(scaleX, scaleY));
        const offset = obj.pathOffset || computePathOffsetFallback(obj.path);
        const ox = finiteNum(offset.x, 0);
        const oy = finiteNum(offset.y, 0);
        const left = finiteNum(obj.left, 0);
        const top = finiteNum(obj.top, 0);
        const cx = left + (finiteNum(obj.width, 0) + finiteNum(obj.strokeWidth, 0)) * scaleX * 0.5;
        const cy = top + (finiteNum(obj.height, 0) + finiteNum(obj.strokeWidth, 0)) * scaleY * 0.5;

        const mapCmdPt = (px, py) => {
          const nx = finiteNum(px, NaN);
          const ny = finiteNum(py, NaN);
          if (!Number.isFinite(nx) || !Number.isFinite(ny)) return null;
          const vx = cx + (nx - ox) * scaleX;
          const vy = cy + (ny - oy) * scaleY;
          const rotVis = rotatePointAround(vx, vy, left, top, angle);
          return toMedia(rotVis.x, rotVis.y);
        };

        let lastPt = null;
        let firstPt = null;
        const lineCol = strokeCol || fillCol || rgb(0.06, 0.09, 0.16);

        for (const cmd of obj.path) {
          if (!Array.isArray(cmd) || cmd.length === 0) continue;
          const t = String(cmd[0]).toUpperCase();
          if (t === 'M') {
            const pt = mapCmdPt(cmd[1], cmd[2]);
            if (pt) {
              lastPt = pt;
              if (!firstPt) firstPt = pt;
            }
          } else if (t === 'L' && lastPt) {
            const nextPt = mapCmdPt(cmd[1], cmd[2]);
            if (nextPt) {
              outPage.drawLine({
                start: lastPt,
                end: nextPt,
                thickness: sw,
                color: lineCol,
                opacity,
                lineCap: LineCapStyle.Round,
              });
              lastPt = nextPt;
            }
          } else if (t === 'Q' && lastPt) {
            const cPt = mapCmdPt(cmd[1], cmd[2]);
            const endPt = mapCmdPt(cmd[3], cmd[4]);
            if (cPt && endPt) {
              outPage.drawLine({ start: lastPt, end: cPt, thickness: sw, color: lineCol, opacity, lineCap: LineCapStyle.Round });
              outPage.drawLine({ start: cPt, end: endPt, thickness: sw, color: lineCol, opacity, lineCap: LineCapStyle.Round });
              lastPt = endPt;
            }
          } else if (t === 'C' && lastPt) {
            const p1 = mapCmdPt(cmd[1], cmd[2]);
            const p2 = mapCmdPt(cmd[3], cmd[4]);
            const endPt = mapCmdPt(cmd[5], cmd[6]);
            if (p1 && p2 && endPt) {
              outPage.drawLine({ start: lastPt, end: p1, thickness: sw, color: lineCol, opacity, lineCap: LineCapStyle.Round });
              outPage.drawLine({ start: p1, end: p2, thickness: sw, color: lineCol, opacity, lineCap: LineCapStyle.Round });
              outPage.drawLine({ start: p2, end: endPt, thickness: sw, color: lineCol, opacity, lineCap: LineCapStyle.Round });
              lastPt = endPt;
            }
          } else if (t === 'Z' && lastPt && firstPt) {
            outPage.drawLine({
              start: lastPt,
              end: firstPt,
              thickness: sw,
              color: lineCol,
              opacity,
              lineCap: LineCapStyle.Round,
            });
          }
        }
        stats.drawnObjects++;
      } else if (obj.type === 'group' && Array.isArray(obj.objects)) {
        const groupLeft = finiteNum(obj.left, 0);
        const groupTop = finiteNum(obj.top, 0);
        const gw = finiteNum(obj.width, 0) * scaleX;
        const gh = finiteNum(obj.height, 0) * scaleY;
        const strokeCol = hexToRgbTuple(obj.objects[0]?.stroke || '#38bdf8') || rgb(0.22, 0.74, 0.97);
        const sw = Math.max(1.5, finiteNum(obj.objects[0]?.strokeWidth, 2.5) * Math.max(scaleX, scaleY));

        const midVy = groupTop + gh / 2;
        const rs = rotatePointAround(groupLeft, midVy, groupLeft, groupTop, angle);
        const re = rotatePointAround(groupLeft + gw, midVy, groupLeft, groupTop, angle);
        outPage.drawLine({
          start: toMedia(rs.x, rs.y),
          end: toMedia(re.x, re.y),
          thickness: sw,
          color: strokeCol,
          opacity,
          lineCap: LineCapStyle.Round,
        });
        stats.drawnObjects++;
      }
    }
  }

  let bytes;
  try {
    bytes = await outDoc.save();
  } catch {
    bytes = await outDoc.save({ useObjectStreams: false });
  }
  return { bytes, stats };
}

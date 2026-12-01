import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';
import pako from 'pako';

function bytesToLatin1(bytes) {
  let out = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return out;
}

function latin1ToBytes(str) {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

function multiplyMatrices(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function decodePdfLiteralString(token) {
  const inner = token.slice(1, -1);
  let res = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\') {
      const next = inner[i + 1];
      if (next === 'n') {
        res += '\n';
        i++;
      } else if (next === 'r') {
        res += '\r';
        i++;
      } else if (next === 't') {
        res += '\t';
        i++;
      } else if (next === '(' || next === ')' || next === '\\') {
        res += next;
        i++;
      } else if (/[0-7]/.test(next || '')) {
        const oct = inner.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0];
        res += String.fromCharCode(parseInt(oct, 8));
        i += oct.length;
      } else {
        i++;
      }
    } else {
      res += ch;
    }
  }
  return res;
}

function decodePdfHexString(token) {
  const hex = token.slice(1, -1).replace(/\s+/g, '');
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  let ascii = '';
  const bytes = [];
  for (let i = 0; i < padded.length; i += 2) {
    bytes.push(parseInt(padded.slice(i, i + 2), 16));
  }
  const looksTwoByte = bytes.length >= 4 && bytes.length % 2 === 0 && bytes[0] === 0 && bytes[2] === 0;
  if (looksTwoByte) {
    for (let i = 0; i < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1];
      if (code >= 32 && code <= 126) ascii += String.fromCharCode(code);
    }
  } else {
    for (const b of bytes) {
      if (b >= 32 && b <= 126) ascii += String.fromCharCode(b);
    }
  }
  return ascii;
}

/**
 * Tokenizes a PDF content stream into atomic tokens with exact character offsets.
 */
function tokenizeContentStream(src) {
  const tokens = [];
  const len = src.length;
  let i = 0;

  while (i < len) {
    const ch = src[i];

    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\0') {
      i++;
      continue;
    }

    if (ch === '%') {
      const start = i;
      while (i < len && src[i] !== '\n' && src[i] !== '\r') i++;
      tokens.push({ type: 'comment', value: src.slice(start, i), start, end: i });
      continue;
    }

    if (ch === '(') {
      const start = i;
      let depth = 1;
      i++;
      while (i < len && depth > 0) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === '(') depth++;
        else if (src[i] === ')') depth--;
        i++;
      }
      const value = src.slice(start, i);
      tokens.push({ type: 'string', value, decoded: decodePdfLiteralString(value), start, end: i });
      continue;
    }

    if (ch === '<') {
      if (src[i + 1] === '<') {
        tokens.push({ type: 'dictStart', value: '<<', start: i, end: i + 2 });
        i += 2;
      } else {
        const start = i;
        i++;
        while (i < len && src[i] !== '>') i++;
        if (i < len) i++;
        const value = src.slice(start, i);
        tokens.push({ type: 'hex', value, decoded: decodePdfHexString(value), start, end: i });
      }
      continue;
    }

    if (ch === '>') {
      if (src[i + 1] === '>') {
        tokens.push({ type: 'dictEnd', value: '>>', start: i, end: i + 2 });
        i += 2;
      } else {
        i++;
      }
      continue;
    }

    if (ch === '[' || ch === ']') {
      tokens.push({ type: 'bracket', value: ch, start: i, end: i + 1 });
      i++;
      continue;
    }

    if (ch === '/') {
      const start = i;
      i++;
      while (i < len && !/[\s()<>[\]{}/%]/.test(src[i])) i++;
      tokens.push({ type: 'name', value: src.slice(start, i), start, end: i });
      continue;
    }

    const start = i;
    while (i < len && !/[\s()<>[\]{}/%]/.test(src[i])) i++;
    if (i === start) {
      i++;
      continue;
    }
    const word = src.slice(start, i);
    const isNum = /^[+-]?(\d+\.?\d*|\.\d+)$/.test(word);
    tokens.push({
      type: isNum ? 'number' : 'op',
      value: word,
      num: isNum ? parseFloat(word) : undefined,
      start,
      end: i,
    });

    if (!isNum && word === 'ID') {
      const eiMatch = src.slice(i).search(/\sEI(?:\s|$)/);
      if (eiMatch !== -1) {
        i = i + eiMatch + 3;
      }
    }
  }

  return tokens;
}

function decodeRawStreamString(streamObj) {
  try {
    return bytesToLatin1(decodePDFRawStream(streamObj).decode());
  } catch {
    const raw = streamObj.getContents();
    const hasFilter = streamObj.dict?.has?.(PDFName.of('Filter'));
    try {
      return bytesToLatin1(pako.inflate(raw));
    } catch {
      // Never treat undecodable filtered/encrypted binary data as a content stream
      return hasFilter ? null : bytesToLatin1(raw);
    }
  }
}

function collectStreams(item, out = []) {
  if (item instanceof PDFRawStream) {
    out.push(item);
  } else if (item instanceof PDFArray) {
    for (let i = 0; i < item.size(); i++) {
      collectStreams(item.lookup(i), out);
    }
  }
  return out;
}

function getDecodedPageContentString(page) {
  const contents = page.node.Contents();
  if (!contents) return '';
  const streams = collectStreams(contents);
  const decodedParts = [];
  for (const s of streams) {
    const part = decodeRawStreamString(s);
    if (part === null) return '';
    decodedParts.push(part);
  }
  return decodedParts.join('\n');
}

/**
 * Evaluates whether an OCG or OCMD dictionary is hidden given `hiddenOcgRefs`.
 */
function isOcDictHidden(ocObj, hiddenOcgRefs) {
  if (!ocObj || !hiddenOcgRefs || hiddenOcgRefs.size === 0) return false;
  if (ocObj instanceof PDFRef) {
    return hiddenOcgRefs.has(ocObj.toString());
  }
  if (!(ocObj instanceof PDFDict)) return false;

  const type = ocObj.lookup(PDFName.of('Type'));
  const typeStr = type instanceof PDFName ? type.asString() : '';
  if (typeStr === '/OCMD') {
    const policy = ocObj.lookup(PDFName.of('P'));
    const policyStr = policy instanceof PDFName ? policy.asString() : '/AnyOn';
    const refs = [];
    const ocgsVal = ocObj.get(PDFName.of('OCGs'));
    if (ocgsVal instanceof PDFRef) {
      refs.push(ocgsVal.toString());
    } else {
      const ocgsArr = ocObj.lookup(PDFName.of('OCGs'));
      if (ocgsArr instanceof PDFArray) {
        for (let i = 0; i < ocgsArr.size(); i++) {
          const r = ocgsArr.get(i);
          if (r instanceof PDFRef) refs.push(r.toString());
        }
      }
    }
    if (refs.length === 0) return false;
    const anyHidden = refs.some((tag) => hiddenOcgRefs.has(tag));
    const allHidden = refs.every((tag) => hiddenOcgRefs.has(tag));
    const anyVisible = refs.some((tag) => !hiddenOcgRefs.has(tag));
    const allVisible = refs.every((tag) => !hiddenOcgRefs.has(tag));

    if (policyStr === '/AllOn') return !allVisible;
    if (policyStr === '/AnyOff') return anyHidden;
    if (policyStr === '/AllOff') return allVisible ? false : anyVisible === false;
    // Default /AnyOn
    return !anyVisible;
  }
  return false;
}

export { isOcDictHidden };

/**
 * Returns a Set of PDFRef tags (`.toString()`) for Optional Content Groups (OCGs)
 * that are turned OFF in the source document's OCProperties so hidden layers don't
 * unexpectedly become visible after copyPages().
 */
export function getHiddenOcgRefSet(srcDoc) {
  const hiddenRefs = new Set();
  try {
    const ocProps = srcDoc.catalog.lookup(PDFName.of('OCProperties'));
    if (!(ocProps instanceof PDFDict)) return hiddenRefs;

    const allOcgRefs = [];
    const ocgsArr = ocProps.lookup(PDFName.of('OCGs'));
    if (ocgsArr instanceof PDFArray) {
      for (let i = 0; i < ocgsArr.size(); i++) {
        const ref = ocgsArr.get(i);
        if (ref instanceof PDFRef) allOcgRefs.push(ref);
      }
    }

    const defaultCfg = ocProps.lookup(PDFName.of('D'));
    if (!(defaultCfg instanceof PDFDict)) return hiddenRefs;

    const baseState = defaultCfg.lookup(PDFName.of('BaseState'));
    const baseOff = baseState instanceof PDFName && baseState.asString() === '/OFF';

    const onSet = new Set();
    const onArr = defaultCfg.lookup(PDFName.of('ON'));
    if (onArr instanceof PDFArray) {
      for (let i = 0; i < onArr.size(); i++) {
        const ref = onArr.get(i);
        if (ref instanceof PDFRef) onSet.add(ref.toString());
      }
    }

    const offArr = defaultCfg.lookup(PDFName.of('OFF'));
    if (offArr instanceof PDFArray) {
      for (let i = 0; i < offArr.size(); i++) {
        const ref = offArr.get(i);
        if (ref instanceof PDFRef) hiddenRefs.add(ref.toString());
      }
    }

    // Usage Application dictionaries (/AS) with /Event /View overriding /OFF
    const asArr = defaultCfg.lookup(PDFName.of('AS'));
    if (asArr instanceof PDFArray) {
      for (let i = 0; i < asArr.size(); i++) {
        const usage = asArr.lookup(i);
        if (!(usage instanceof PDFDict)) continue;
        const ev = usage.lookup(PDFName.of('Event'));
        const evStr = ev instanceof PDFName ? ev.asString() : '';
        if (evStr === '/Print' || evStr === '/Export') {
          // Print/Export-only OCGs should not appear when not visible in View
          const uOcgs = usage.lookup(PDFName.of('OCGs'));
          if (uOcgs instanceof PDFArray) {
            for (let j = 0; j < uOcgs.size(); j++) {
              const r = uOcgs.get(j);
              if (r instanceof PDFRef && !onSet.has(r.toString())) {
                hiddenRefs.add(r.toString());
              }
            }
          }
        }
      }
    }

    if (baseOff) {
      for (const ref of allOcgRefs) {
        if (!onSet.has(ref.toString())) hiddenRefs.add(ref.toString());
      }
    }
  } catch {
    // ignore malformed OCProperties
  }
  return hiddenRefs;
}

export function getHiddenPropertyNamesForPage(pageNode, hiddenOcgRefs) {
  const hiddenPropNames = new Set();
  if (!hiddenOcgRefs || hiddenOcgRefs.size === 0) return hiddenPropNames;
  try {
    const res = pageNode.lookup(PDFName.of('Resources'));
    if (!(res instanceof PDFDict)) return hiddenPropNames;
    const props = res.lookup(PDFName.of('Properties'));
    if (!(props instanceof PDFDict)) return hiddenPropNames;
    for (const [k, v] of props.entries()) {
      const resolved = props.lookup(k);
      if (isOcDictHidden(v, hiddenOcgRefs) || isOcDictHidden(resolved, hiddenOcgRefs)) {
        hiddenPropNames.add(k.asString());
      }
    }
  } catch {
    // ignore
  }
  return hiddenPropNames;
}

function isYellowRgbTuple(r, g, b) {
  return r >= 0.72 && g >= 0.68 && b <= 0.45 && r - b >= 0.35 && g - b >= 0.3;
}

function isYellowCmykTuple(c, m, y, k) {
  return c <= 0.25 && m <= 0.3 && y >= 0.45 && k <= 0.25;
}

function buildExtGStateMap(resourcesDict) {
  const map = new Map();
  try {
    if (!(resourcesDict instanceof PDFDict)) return map;
    const gsDict = resourcesDict.lookup(PDFName.of('ExtGState'));
    if (!(gsDict instanceof PDFDict)) return map;
    for (const [k] of gsDict.entries()) {
      const entry = gsDict.lookup(k);
      if (!(entry instanceof PDFDict)) continue;
      const caObj = entry.lookup(PDFName.of('ca'));
      const CAObj = entry.lookup(PDFName.of('CA'));
      const bmObj = entry.lookup(PDFName.of('BM'));
      map.set(k.asString(), {
        ca: typeof caObj?.asNumber === 'function' ? caObj.asNumber() : undefined,
        CA: typeof CAObj?.asNumber === 'function' ? CAObj.asNumber() : undefined,
        bm: bmObj instanceof PDFName ? bmObj.asString() : '',
      });
    }
  } catch {
    // ignore malformed ExtGState
  }
  return map;
}

function transformPoint(ctm, x, y) {
  return [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
}

function rectsOverlap(a, b, pad = 3) {
  if (!a || !b) return false;
  return (
    a.minX <= b.maxX + pad &&
    a.maxX >= b.minX - pad &&
    a.minY <= b.maxY + pad &&
    a.maxY >= b.minY - pad
  );
}

function processStreamTextAndImages({
  src,
  resourcesDict,
  initialCtm = [1, 0, 0, 1, 0, 0],
  removedRawTextItems,
  removedImages,
  removedHighlightAreas = [],
  matchedTextIds,
  matchedImageIds,
  matchedHighlightIds = new Set(),
  hiddenPropNames,
  depth = 0,
  pdfDoc,
  hiddenOcgRefs,
}) {
  const tokens = tokenizeContentStream(src);
  const removals = [];
  const extGStateMap = buildExtGStateMap(resourcesDict);

  let gsState = {
    ctm: [...initialCtm],
    fillYellow: false,
    strokeYellow: false,
    fillAlpha: 1,
    strokeAlpha: 1,
    lineWidth: 1,
  };
  const gsStack = [];

  let inText = false;
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = [1, 0, 0, 1, 0, 0];
  let leading = 0;

  let pathStartOffset = null;
  let pathPoints = [];
  let clipPending = false;

  let operandStack = [];
  const mcStack = []; // track BDC/BMC/EMC nesting for hidden OC layers

  const recordPoint = (ux, uy) => {
    const [px, py] = transformPoint(gsState.ctm, ux, uy);
    if (Number.isFinite(px) && Number.isFinite(py)) {
      pathPoints.push([px, py]);
    }
  };

  const resetPath = () => {
    pathStartOffset = null;
    pathPoints = [];
    clipPending = false;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type === 'comment') continue;

    if (tok.type !== 'op') {
      operandStack.push(tok);
      continue;
    }

    const op = tok.value;

    if (op === 'BI') {
      operandStack = [];
      continue;
    }

    // Track Optional Content marked content (/OC /PropName BDC ... EMC)
    if (op === 'BDC' || op === 'BMC') {
      let hiddenStart = null;
      if (op === 'BDC' && operandStack.length >= 2 && hiddenPropNames?.size > 0) {
        const tagTok = operandStack[operandStack.length - 2];
        const propTok = operandStack[operandStack.length - 1];
        if (
          tagTok?.type === 'name' &&
          tagTok.value === '/OC' &&
          propTok?.type === 'name' &&
          hiddenPropNames.has(propTok.value)
        ) {
          hiddenStart = tagTok.start;
        }
      }
      mcStack.push({ hiddenStart });
      operandStack = [];
      continue;
    }

    if (op === 'EMC') {
      const topMc = mcStack.pop();
      if (topMc?.hiddenStart !== null && topMc?.hiddenStart !== undefined) {
        removals.push({ start: topMc.hiddenStart, end: tok.end, replacement: ' ' });
      }
      operandStack = [];
      continue;
    }

    if (op === 'q') {
      gsStack.push({ ...gsState, ctm: [...gsState.ctm] });
    } else if (op === 'Q') {
      gsState = gsStack.pop() || {
        ctm: [...initialCtm],
        fillYellow: false,
        strokeYellow: false,
        fillAlpha: 1,
        strokeAlpha: 1,
        lineWidth: 1,
      };
    } else if (op === 'cm' && operandStack.length >= 6) {
      const m = operandStack.slice(-6).map((t) => t.num ?? 0);
      gsState.ctm = multiplyMatrices(gsState.ctm, m);
    } else if (op === 'gs' && operandStack.length >= 1) {
      const nameTok = operandStack[operandStack.length - 1];
      if (nameTok?.type === 'name') {
        const gsEntry = extGStateMap.get(nameTok.value);
        if (gsEntry) {
          if (gsEntry.ca !== undefined) gsState.fillAlpha = gsEntry.ca;
          if (gsEntry.CA !== undefined) gsState.strokeAlpha = gsEntry.CA;
        }
      }
    } else if (op === 'rg' && operandStack.length >= 3) {
      const [r, g, b] = operandStack.slice(-3).map((t) => t.num ?? 0);
      gsState.fillYellow = isYellowRgbTuple(r, g, b);
    } else if (op === 'RG' && operandStack.length >= 3) {
      const [r, g, b] = operandStack.slice(-3).map((t) => t.num ?? 0);
      gsState.strokeYellow = isYellowRgbTuple(r, g, b);
    } else if (op === 'k' && operandStack.length >= 4) {
      const [c, m, y, k] = operandStack.slice(-4).map((t) => t.num ?? 0);
      gsState.fillYellow = isYellowCmykTuple(c, m, y, k);
    } else if (op === 'K' && operandStack.length >= 4) {
      const [c, m, y, k] = operandStack.slice(-4).map((t) => t.num ?? 0);
      gsState.strokeYellow = isYellowCmykTuple(c, m, y, k);
    } else if (op === 'g' || op === 'G') {
      if (op === 'g') gsState.fillYellow = false;
      else gsState.strokeYellow = false;
    } else if ((op === 'sc' || op === 'scn') && operandStack.length >= 3) {
      const nums = operandStack.filter((t) => t.type === 'number').map((t) => t.num ?? 0);
      if (nums.length === 3) gsState.fillYellow = isYellowRgbTuple(nums[0], nums[1], nums[2]);
      else if (nums.length === 4) gsState.fillYellow = isYellowCmykTuple(nums[0], nums[1], nums[2], nums[3]);
      else gsState.fillYellow = false;
    } else if ((op === 'SC' || op === 'SCN') && operandStack.length >= 3) {
      const nums = operandStack.filter((t) => t.type === 'number').map((t) => t.num ?? 0);
      if (nums.length === 3) gsState.strokeYellow = isYellowRgbTuple(nums[0], nums[1], nums[2]);
      else if (nums.length === 4) gsState.strokeYellow = isYellowCmykTuple(nums[0], nums[1], nums[2], nums[3]);
      else gsState.strokeYellow = false;
    } else if (op === 'w' && operandStack.length >= 1) {
      gsState.lineWidth = operandStack[operandStack.length - 1].num ?? 1;
    } else if (op === 're' && operandStack.length >= 4) {
      if (pathStartOffset === null) pathStartOffset = operandStack[operandStack.length - 4].start;
      const rx = operandStack[operandStack.length - 4].num ?? 0;
      const ry = operandStack[operandStack.length - 3].num ?? 0;
      const rw = operandStack[operandStack.length - 2].num ?? 0;
      const rh = operandStack[operandStack.length - 1].num ?? 0;
      recordPoint(rx, ry);
      recordPoint(rx + rw, ry);
      recordPoint(rx + rw, ry + rh);
      recordPoint(rx, ry + rh);
    } else if ((op === 'm' || op === 'l') && operandStack.length >= 2) {
      if (pathStartOffset === null) pathStartOffset = operandStack[operandStack.length - 2].start;
      const px = operandStack[operandStack.length - 2].num ?? 0;
      const py = operandStack[operandStack.length - 1].num ?? 0;
      recordPoint(px, py);
    } else if (op === 'W' || op === 'W*') {
      clipPending = true;
    } else if (op === 'n') {
      resetPath();
    } else if (
      op === 'f' ||
      op === 'F' ||
      op === 'f*' ||
      op === 'B' ||
      op === 'B*' ||
      op === 'b' ||
      op === 'b*' ||
      op === 'S' ||
      op === 's'
    ) {
      const isFillOp = op !== 'S' && op !== 's';
      const isStrokeOp = op !== 'f' && op !== 'F' && op !== 'f*';
      const isYellowDraw =
        (isFillOp && gsState.fillYellow) ||
        (isStrokeOp && gsState.strokeYellow && gsState.lineWidth >= 4);
      const isHiddenZeroAlpha =
        (isFillOp && gsState.fillYellow && gsState.fillAlpha <= 0.02) ||
        (isStrokeOp && gsState.strokeYellow && gsState.strokeAlpha <= 0.02);

      if (!clipPending && isYellowDraw && pathStartOffset !== null && pathPoints.length >= 2) {
        const xs = pathPoints.map((p) => p[0]);
        const ys = pathPoints.map((p) => p[1]);
        const minX = Math.min(...xs);
        const maxX = Math.max(...xs);
        const minY = Math.min(...ys);
        const maxY = Math.max(...ys);
        const bw = maxX - minX;
        const bh = maxY - minY;
        const pathBox = {
          minX,
          minY: minY - (isStrokeOp && !isFillOp ? gsState.lineWidth * 0.5 : 0),
          maxX,
          maxY: maxY + (isStrokeOp && !isFillOp ? gsState.lineWidth * 0.5 : 0),
        };

        // Avoid stripping full-page backgrounds (> 75% of letter height and width)
        const isHighlightSized = bw > 2 && bw < 560 && (bh < 95 || !isFillOp);
        const overlapsRemoved = removedHighlightAreas.find((area) => rectsOverlap(pathBox, area, 4));
        if (isHiddenZeroAlpha || (isHighlightSized && overlapsRemoved)) {
          if (overlapsRemoved?.id) matchedHighlightIds.add(overlapsRemoved.id);
          removals.push({ start: pathStartOffset, end: tok.end, replacement: ' ' });
        }
      }
      resetPath();
    } else if (op === 'BT') {
      inText = true;
      tm = [1, 0, 0, 1, 0, 0];
      tlm = [1, 0, 0, 1, 0, 0];
    } else if (op === 'ET') {
      inText = false;
    } else if (inText && op === 'TL' && operandStack.length >= 1) {
      leading = operandStack[operandStack.length - 1].num ?? 0;
    } else if (inText && op === 'Tm' && operandStack.length >= 6) {
      const m = operandStack.slice(-6).map((t) => t.num ?? 0);
      tm = [...m];
      tlm = [...m];
    } else if (inText && (op === 'Td' || op === 'TD') && operandStack.length >= 2) {
      const tx = operandStack[operandStack.length - 2].num ?? 0;
      const ty = operandStack[operandStack.length - 1].num ?? 0;
      if (op === 'TD') leading = -ty;
      tlm = multiplyMatrices(tlm, [1, 0, 0, 1, tx, ty]);
      tm = [...tlm];
    } else if (inText && op === 'T*') {
      tlm = multiplyMatrices(tlm, [1, 0, 0, 1, 0, -leading]);
      tm = [...tlm];
    } else if (inText && (op === 'Tj' || op === 'TJ' || op === "'" || op === '"')) {
      if (op === "'" || op === '"') {
        tlm = multiplyMatrices(tlm, [1, 0, 0, 1, 0, -leading]);
        tm = [...tlm];
      }

      const fullMatrix = multiplyMatrices(gsState.ctm, tm);
      const curX = fullMatrix[4];
      const curY = fullMatrix[5];

      let opStart = tok.start;
      let decodedPieces = '';

      if (op === 'TJ') {
        let openIdx = -1;
        for (let k = operandStack.length - 1; k >= 0; k--) {
          if (operandStack[k].type === 'bracket' && operandStack[k].value === '[') {
            openIdx = k;
            break;
          }
        }
        if (openIdx !== -1) {
          opStart = operandStack[openIdx].start;
          for (let k = openIdx + 1; k < operandStack.length; k++) {
            if (operandStack[k].type === 'string' || operandStack[k].type === 'hex') {
              decodedPieces += operandStack[k].decoded || '';
            }
          }
        }
      } else if (op === 'Tj' && operandStack.length >= 1) {
        const strTok = operandStack[operandStack.length - 1];
        opStart = strTok.start;
        decodedPieces = strTok.decoded || '';
      } else if (op === "'" && operandStack.length >= 1) {
        const strTok = operandStack[operandStack.length - 1];
        opStart = strTok.start;
        decodedPieces = strTok.decoded || '';
      } else if (op === '"' && operandStack.length >= 3) {
        opStart = operandStack[operandStack.length - 3].start;
        decodedPieces = operandStack[operandStack.length - 1].decoded || '';
      }

      const hits = removedRawTextItems.filter((item) => {
        const dx = Math.abs(curX - item.pdfX);
        const dy = Math.abs(curY - item.pdfY);
        const coordClose = dx <= Math.max(10, item.pdfWidth * 0.25) && dy <= Math.max(5, item.pdfFontSize * 0.45);
        const textClose =
          decodedPieces &&
          item.str &&
          (decodedPieces.includes(item.str.trim()) || item.str.trim().includes(decodedPieces.trim()));
        const insideTjRun =
          op === 'TJ' &&
          dy <= Math.max(5, item.pdfFontSize * 0.45) &&
          item.pdfX >= curX - 6 &&
          decodedPieces &&
          item.str &&
          decodedPieces.includes(item.str.trim());
        return (coordClose && (textClose || !decodedPieces)) || (dy <= 3 && dx <= 8) || insideTjRun;
      });

      if (hits.length > 0) {
        hits.forEach((h) => matchedTextIds.add(h._uid));
        const replacement = op === "'" || op === '"' ? ' T* ' : ' ';
        removals.push({ start: opStart, end: tok.end, replacement });
      }
    } else if (op === 'Do' && operandStack.length >= 1) {
      const nameTok = operandStack[operandStack.length - 1];
      if (nameTok.type === 'name') {
        const resName = nameTok.value.slice(1);
        let handledAsForm = false;

        // Check if this XObject is a Form XObject (recurse up to depth 3 or strip if hidden OC)
        if (resourcesDict instanceof PDFDict && depth < 3) {
          const xObjs = resourcesDict.lookup(PDFName.of('XObject'));
          if (xObjs instanceof PDFDict) {
            const xObj = xObjs.lookup(PDFName.of(resName));
            if (xObj instanceof PDFRawStream) {
              const subtype = xObj.dict.lookup(PDFName.of('Subtype'));
              if (subtype instanceof PDFName && subtype.asString() === '/Form') {
                handledAsForm = true;
                const ocRef = xObj.dict.get(PDFName.of('OC'));
                const ocResolved = xObj.dict.lookup(PDFName.of('OC'));
                if (isOcDictHidden(ocRef, hiddenOcgRefs) || isOcDictHidden(ocResolved, hiddenOcgRefs)) {
                  removals.push({ start: nameTok.start, end: tok.end, replacement: ' ' });
                } else {
                  let formMatrix = [1, 0, 0, 1, 0, 0];
                  const matArr = xObj.dict.lookup(PDFName.of('Matrix'));
                  if (matArr instanceof PDFArray && matArr.size() === 6) {
                    formMatrix = Array.from({ length: 6 }, (_, idx) => {
                      const numObj = matArr.lookup(idx);
                      return typeof numObj?.asNumber === 'function' ? numObj.asNumber() : 0;
                    });
                  }
                  const formRes = xObj.dict.lookup(PDFName.of('Resources')) || resourcesDict;
                  const formSrc = decodeRawStreamString(xObj);
                  const formHiddenProps = getHiddenPropertyNamesForPage(xObj.dict, hiddenOcgRefs);
                  const updatedFormSrc =
                    formSrc === null
                      ? null
                      : processStreamTextAndImages({
                          src: formSrc,
                          resourcesDict: formRes,
                          initialCtm: multiplyMatrices(gsState.ctm, formMatrix),
                          removedRawTextItems,
                          removedImages,
                          removedHighlightAreas,
                          matchedTextIds,
                          matchedImageIds,
                          matchedHighlightIds,
                          hiddenPropNames: formHiddenProps,
                          depth: depth + 1,
                          pdfDoc,
                          hiddenOcgRefs,
                        });
                  if (updatedFormSrc !== null) {
                    const formDict = xObj.dict.clone(pdfDoc.context);
                    const compressed = pako.deflate(latin1ToBytes(updatedFormSrc));
                    formDict.delete(PDFName.of('DecodeParms'));
                    formDict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
                    formDict.set(PDFName.of('Length'), PDFNumber.of(compressed.length));
                    const newForm = PDFRawStream.of(formDict, compressed);
                    const formRef = pdfDoc.context.register(newForm);
                    xObjs.set(PDFName.of(resName), formRef);
                  }
                }
              }
            }
          }
        }

        if (!handledAsForm) {
          const corners = [
            [0, 0],
            [1, 0],
            [0, 1],
            [1, 1],
          ].map(([ux, uy]) => [
            gsState.ctm[0] * ux + gsState.ctm[2] * uy + gsState.ctm[4],
            gsState.ctm[1] * ux + gsState.ctm[3] * uy + gsState.ctm[5],
          ]);
          const minX = Math.min(...corners.map((c) => c[0]));
          const minY = Math.min(...corners.map((c) => c[1]));
          const w = Math.max(...corners.map((c) => c[0])) - minX;
          const h = Math.max(...corners.map((c) => c[1])) - minY;

          const hitImg = removedImages.find((img) => {
            if (matchedImageIds.has(img.id)) return false;
            const sameName = img.resourceName && img.resourceName === resName;
            const posClose =
              Math.abs(minX - img.pdfX) <= 12 &&
              Math.abs(minY - img.pdfY) <= 12 &&
              Math.abs(w - img.pdfWidth) <= 18 &&
              Math.abs(h - img.pdfHeight) <= 18;
            return posClose || (sameName && Math.abs(minY - img.pdfY) <= 30);
          });

          if (hitImg) {
            matchedImageIds.add(hitImg.id);
            removals.push({ start: nameTok.start, end: tok.end, replacement: ' ' });
          }
        }
      }
    }

    operandStack = [];
  }

  if (removals.length === 0) return null;

  removals.sort((a, b) => b.start - a.start);
  let updated = src;
  for (const r of removals) {
    updated = updated.slice(0, r.start) + r.replacement + updated.slice(r.end);
  }
  return updated;
}

/**
 * Surgically strips matched text operators (Tj, TJ, ', "), image Do operators,
 * and hidden Optional Content (OFF) layers from the PDF page's content stream & Form XObjects.
 */
export function editPageContentStream(
  pdfDoc,
  page,
  {
    removedRawTextItems = [],
    removedImages = [],
    removedHighlightAreas = [],
    hiddenOcgRefs = new Set(),
    hiddenPropNames: precomputedHiddenProps = null,
  }
) {
  const hiddenPropNames = precomputedHiddenProps || getHiddenPropertyNamesForPage(page.node, hiddenOcgRefs);
  const src = getDecodedPageContentString(page);
  if (!src) {
    return {
      matchedTextCount: 0,
      unmatchedTextItems: removedRawTextItems,
      matchedImageCount: 0,
      unmatchedImages: removedImages,
      matchedHighlightCount: 0,
    };
  }

  const matchedTextIds = new Set();
  const matchedImageIds = new Set();
  const matchedHighlightIds = new Set();
  const resDict = page.node.lookup(PDFName.of('Resources'));

  const updated = processStreamTextAndImages({
    src,
    resourcesDict: resDict,
    removedRawTextItems,
    removedImages,
    removedHighlightAreas,
    matchedTextIds,
    matchedImageIds,
    matchedHighlightIds,
    hiddenPropNames,
    pdfDoc,
    hiddenOcgRefs,
  });

  if (updated !== null) {
    const newStream = pdfDoc.context.flateStream(latin1ToBytes(updated));
    const streamRef = pdfDoc.context.register(newStream);
    page.node.set(PDFName.of('Contents'), streamRef);
  }

  return {
    matchedTextCount: matchedTextIds.size,
    unmatchedTextItems: removedRawTextItems.filter((item) => !matchedTextIds.has(item._uid)),
    matchedImageCount: matchedImageIds.size,
    unmatchedImages: removedImages.filter((img) => !matchedImageIds.has(img.id)),
    matchedHighlightCount: matchedHighlightIds.size,
  };
}

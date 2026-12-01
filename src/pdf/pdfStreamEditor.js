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
      if (v instanceof PDFRef && hiddenOcgRefs.has(v.toString())) {
        hiddenPropNames.add(k.asString());
      }
    }
  } catch {
    // ignore
  }
  return hiddenPropNames;
}

function processStreamTextAndImages({
  src,
  resourcesDict,
  initialCtm = [1, 0, 0, 1, 0, 0],
  removedRawTextItems,
  removedImages,
  matchedTextIds,
  matchedImageIds,
  hiddenPropNames,
  depth = 0,
  pdfDoc,
  hiddenOcgRefs,
}) {
  const tokens = tokenizeContentStream(src);
  const removals = [];

  let ctm = [...initialCtm];
  const ctmStack = [];
  let inText = false;
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = [1, 0, 0, 1, 0, 0];
  let leading = 0;

  let operandStack = [];
  const mcStack = []; // track BDC/BMC/EMC nesting for hidden OC layers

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
      ctmStack.push([...ctm]);
    } else if (op === 'Q') {
      ctm = ctmStack.pop() || [...initialCtm];
    } else if (op === 'cm' && operandStack.length >= 6) {
      const m = operandStack.slice(-6).map((t) => t.num ?? 0);
      ctm = multiplyMatrices(ctm, m);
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

      const fullMatrix = multiplyMatrices(ctm, tm);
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
                if (ocRef instanceof PDFRef && hiddenOcgRefs?.has(ocRef.toString())) {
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
                          initialCtm: multiplyMatrices(ctm, formMatrix),
                          removedRawTextItems,
                          removedImages,
                          matchedTextIds,
                          matchedImageIds,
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
            ctm[0] * ux + ctm[2] * uy + ctm[4],
            ctm[1] * ux + ctm[3] * uy + ctm[5],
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
  { removedRawTextItems = [], removedImages = [], hiddenOcgRefs = new Set(), hiddenPropNames: precomputedHiddenProps = null }
) {
  const hiddenPropNames = precomputedHiddenProps || getHiddenPropertyNamesForPage(page.node, hiddenOcgRefs);
  if (removedRawTextItems.length === 0 && removedImages.length === 0 && hiddenPropNames.size === 0) {
    return { matchedTextCount: 0, unmatchedTextItems: [], matchedImageCount: 0, unmatchedImages: [] };
  }

  const src = getDecodedPageContentString(page);
  if (!src) {
    return {
      matchedTextCount: 0,
      unmatchedTextItems: removedRawTextItems,
      matchedImageCount: 0,
      unmatchedImages: removedImages,
    };
  }

  const matchedTextIds = new Set();
  const matchedImageIds = new Set();
  const resDict = page.node.lookup(PDFName.of('Resources'));

  const updated = processStreamTextAndImages({
    src,
    resourcesDict: resDict,
    removedRawTextItems,
    removedImages,
    matchedTextIds,
    matchedImageIds,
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
  };
}

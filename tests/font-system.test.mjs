import assert from 'node:assert/strict';
import { fabric } from 'fabric';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  DEFAULT_TEXT_STYLE,
  FONT_CATEGORIES,
  FONT_OPTIONS,
  FONT_WEIGHT_OPTIONS,
  SHARPENING_PRESETS,
  resolveFontOption,
} from '../src/config/editorConfig.js';
import { guessFontInfo } from '../src/pdf/fontUtils.js';
import { exportEditedPdf } from '../src/pdf/pdfExporter.js';

async function runFontTests() {
  console.log('1. Verifying complete categorized font library...');
  const requiredCategories = ['sans-serif', 'modern', 'serif', 'monospace', 'handwritten', 'fantasy'];
  for (const cat of requiredCategories) {
    assert.ok(FONT_CATEGORIES.some((c) => c.id === cat), `Missing category ${cat}`);
    const inCat = FONT_OPTIONS.filter((f) => f.category === cat);
    assert.ok(inCat.length >= 3, `Expected at least 3 fonts in ${cat}, found ${inCat.length}`);
  }

  const requiredFamilies = [
    'Times New Roman',
    'Arial',
    'Roboto',
    'Poppins',
    'Inter',
    'Helvetica',
    'Georgia',
    'Courier New',
    'JetBrains Mono',
    'Caveat',
    'Dancing Script',
    'Orbitron',
    'Playfair Display',
  ];
  for (const name of requiredFamilies) {
    const resolved = resolveFontOption(name);
    assert.equal(resolved.id, name, `Expected resolveFontOption(${name}) to match`);
    assert.ok(resolved.cssFamily.length > 0);
    assert.ok(resolved.pdfStandard.normal && resolved.pdfStandard.bold && resolved.pdfStandard.italic && resolved.pdfStandard.boldItalic);
  }
  assert.ok(FONT_WEIGHT_OPTIONS.length >= 8, 'Expected 8 font weight options (100-900)');

  console.log('2. Verifying font sharpening presets...');
  const off = SHARPENING_PRESETS.find((s) => s.id === 'off');
  const crisp = SHARPENING_PRESETS.find((s) => s.id === 'crisp');
  const ultra = SHARPENING_PRESETS.find((s) => s.id === 'ultra');
  assert.equal(off.disableCache, false);
  assert.equal(crisp.disableCache, true);
  assert.equal(crisp.scale, 2);
  assert.equal(ultra.disableCache, true);
  assert.equal(ultra.scale, 3);

  console.log('3. Verifying PDF font & weight detection (guessFontInfo)...');
  const f1 = guessFontInfo('ABCDEF+Roboto-BoldItalic');
  assert.equal(f1.mappedFamily, 'Roboto');
  assert.equal(f1.fontWeight, '700');
  assert.equal(f1.isBold, true);
  assert.equal(f1.isItalic, true);
  assert.equal(f1.isEmbeddedSubset, true);

  const f2 = guessFontInfo('GHIJKL+Poppins-SemiBold');
  assert.equal(f2.mappedFamily, 'Poppins');
  assert.equal(f2.fontWeight, '600');
  assert.equal(f2.isBold, true);

  const f3 = guessFontInfo('TimesNewRomanPS-BoldMT');
  assert.equal(f3.mappedFamily, 'Times New Roman');
  assert.equal(f3.fontWeight, '700');

  console.log('4. Verifying formatting preservation during Fabric.Textbox text edit & Reset...');
  // Provide minimal 2D text measuring context for Node JSDOM
  fabric.Textbox.prototype.getMeasuringContext = function () {
    return {
      font: '',
      textBaseline: 'alphabetic',
      measureText: (txt = '') => ({ width: txt.length * 8 }),
      save: () => {},
      restore: () => {},
    };
  };
  const poppins = resolveFontOption('Poppins');
  const originalFmt = {
    nexFontId: 'Poppins',
    fontSize: 22,
    fontWeight: '600',
    fontStyle: 'italic',
    underline: true,
    fill: '#7c3aed',
    textAlign: 'center',
    lineHeight: 1.35,
    charSpacing: 40,
  };

  const tb = new fabric.Textbox('Original Heading', {
    left: 50,
    top: 60,
    width: 240,
    fontFamily: poppins.cssFamily,
    nexFontId: poppins.id,
    fontSize: originalFmt.fontSize,
    fontWeight: originalFmt.fontWeight,
    fontStyle: originalFmt.fontStyle,
    underline: originalFmt.underline,
    fill: originalFmt.fill,
    textAlign: originalFmt.textAlign,
    lineHeight: originalFmt.lineHeight,
    charSpacing: originalFmt.charSpacing,
    nexOriginalFormat: originalFmt,
    objectCaching: !ultra.disableCache,
  });

  // Simulate editing text content — formatting must NOT reset to default
  tb.styles = {};
  tb.set({ text: 'Edited Heading Without Losing Style' });
  assert.equal(tb.nexFontId, 'Poppins');
  assert.equal(tb.fontFamily, poppins.cssFamily);
  assert.equal(tb.fontSize, 22);
  assert.equal(tb.fontWeight, '600');
  assert.equal(tb.fontStyle, 'italic');
  assert.equal(tb.fill, '#7c3aed');
  assert.equal(tb.objectCaching, false, 'Sharpening must keep objectCaching disabled');

  // Mutate and test Reset to Original/Default
  tb.set({ fontSize: 40, fill: '#ef4444', fontWeight: '900' });
  const resetBase = tb.nexOriginalFormat || DEFAULT_TEXT_STYLE;
  tb.set({
    nexFontId: resetBase.nexFontId,
    fontFamily: resolveFontOption(resetBase.nexFontId).cssFamily,
    fontSize: resetBase.fontSize,
    fontWeight: resetBase.fontWeight,
    fontStyle: resetBase.fontStyle,
    underline: resetBase.underline,
    fill: resetBase.fill,
  });
  assert.equal(tb.text, 'Edited Heading Without Losing Style', 'Reset formatting keeps edited text');
  assert.equal(tb.fontSize, 22);
  assert.equal(tb.fill, '#7c3aed');
  assert.equal(tb.fontWeight, '600');

  console.log(`5. Testing PDF export across all ${FONT_OPTIONS.length} font families...`);
  const blankDoc = await PDFDocument.create();
  blankDoc.addPage([612, 792]);
  const baseBytes = await blankDoc.save();

  const fabricObjects = FONT_OPTIONS.map((fontOpt, idx) => ({
    type: 'textbox',
    text: `Font_${idx}_${fontOpt.id}`,
    left: 40 + (idx % 2) * 280,
    top: 30 + Math.floor(idx / 2) * 44,
    width: 240,
    fontSize: 12,
    fontWeight: idx % 2 === 0 ? '700' : '400',
    fontStyle: idx % 3 === 0 ? 'italic' : 'normal',
    scaleX: 1,
    scaleY: 1,
    fill: '#1e293b',
    nexFontId: fontOpt.id,
  }));

  const { bytes: exportedBytes, stats } = await exportEditedPdf({
    originalPdfBytes: baseBytes,
    pagesState: [
      {
        id: 'p1',
        isBlank: false,
        sourcePageIndex: 0,
        width: 612,
        height: 792,
        rotationDelta: 0,
        removedTextIds: [],
        removedImageIds: [],
        fabricJson: { version: '5.3.0', objects: fabricObjects },
      },
    ],
    pageMetadataMap: { 0: { width: 612, height: 792, textBlocks: [], images: [] } },
  });

  assert.equal(stats.drawnObjects, FONT_OPTIONS.length);

  const parsedDoc = await pdfjsLib.getDocument({ data: exportedBytes.slice(), verbosity: 0 }).promise;
  const page1 = await parsedDoc.getPage(1);
  const tc = await page1.getTextContent();
  const extracted = tc.items.map((i) => i.str).join(' ');
  for (let i = 0; i < FONT_OPTIONS.length; i++) {
    assert.ok(extracted.includes(`Font_${i}_`), `Exported PDF missing text for font ${FONT_OPTIONS[i].id}`);
  }

  console.log('6. Verifying exact font family resolution & fractional size preservation across Times New Roman, Courier, Helvetica...');
  for (const fontOpt of FONT_OPTIONS) {
    assert.equal(
      resolveFontOption(fontOpt.cssFamily).id,
      fontOpt.id,
      `cssFamily resolution drifted for ${fontOpt.id}`
    );
  }

  const opaqueSerif = guessFontInfo('g_d0_f9', { fallbackFontFamily: 'serif', bold: true, italic: true });
  assert.equal(opaqueSerif.mappedFamily, 'Times New Roman');
  assert.equal(opaqueSerif.isBold, true);
  assert.equal(opaqueSerif.isItalic, true);
  const opaqueMono = guessFontInfo('F4', { fallbackFontFamily: 'monospace' });
  assert.equal(opaqueMono.mappedFamily, 'Courier New');

  // Generate PDF with Times-Roman 13.5pt and Courier 10.5pt, verify exact extraction and re-export
  const { StandardFonts } = await import('pdf-lib');
  const multiFontDoc = await PDFDocument.create();
  const mfPage = multiFontDoc.addPage([612, 792]);
  const timesFont = await multiFontDoc.embedFont(StandardFonts.TimesRoman);
  const courierFont = await multiFontDoc.embedFont(StandardFonts.CourierBold);
  mfPage.drawText('Times New Roman 13.5pt Sample', { x: 50, y: 700, size: 13.5, font: timesFont });
  mfPage.drawText('Courier Bold 10.5pt Sample', { x: 50, y: 660, size: 10.5, font: courierFont });
  const mfBytes = await multiFontDoc.save();

  const mfParsed = await pdfjsLib.getDocument({ data: mfBytes.slice(), verbosity: 0 }).promise;
  const mfP1 = await mfParsed.getPage(1);
  await mfP1.getOperatorList();
  const mfTc = await mfP1.getTextContent();
  const timesItem = mfTc.items.find((it) => it.str.includes('Times New Roman'));
  const courierItem = mfTc.items.find((it) => it.str.includes('Courier Bold'));
  assert.ok(timesItem && courierItem);

  const tFontObj = mfP1.commonObjs.get(timesItem.fontName);
  const tGuessed = guessFontInfo(tFontObj?.name || timesItem.fontName, {
    fallbackFontFamily: mfTc.styles?.[timesItem.fontName]?.fontFamily,
  });
  assert.equal(tGuessed.mappedFamily, 'Times New Roman');
  const tSize = Math.round((Math.hypot(timesItem.transform[2], timesItem.transform[3]) || timesItem.transform[0]) * 100) / 100;
  assert.equal(tSize, 13.5);

  const cFontObj = mfP1.commonObjs.get(courierItem.fontName);
  const cGuessed = guessFontInfo(cFontObj?.name || courierItem.fontName, {
    fallbackFontFamily: mfTc.styles?.[courierItem.fontName]?.fontFamily,
  });
  assert.equal(cGuessed.mappedFamily, 'Courier New');
  assert.equal(cGuessed.isBold, true);
  const cSize = Math.round((Math.hypot(courierItem.transform[2], courierItem.transform[3]) || courierItem.transform[0]) * 100) / 100;
  assert.equal(cSize, 10.5);

  // Edit text keeping preserved font family + exact fractional size and export
  const { bytes: mfOut } = await exportEditedPdf({
    originalPdfBytes: mfBytes,
    pagesState: [
      {
        id: 'mfp1',
        isBlank: false,
        sourcePageIndex: 0,
        width: 612,
        height: 792,
        rotationDelta: 0,
        removedTextIds: [],
        removedImageIds: [],
        fabricJson: {
          version: '5.3.0',
          objects: [
            {
              type: 'textbox',
              left: 50,
              top: 160,
              width: 300,
              fontSize: tSize,
              fontFamily: resolveFontOption(tGuessed.mappedFamily).cssFamily,
              nexFontId: tGuessed.mappedFamily,
              fontWeight: tGuessed.fontWeight,
              fontStyle: 'normal',
              fill: '#0f172a',
              text: 'Edited Times New Roman 13.5pt',
            },
            {
              type: 'textbox',
              left: 50,
              top: 210,
              width: 300,
              fontSize: cSize,
              fontFamily: resolveFontOption(cGuessed.mappedFamily).cssFamily,
              nexFontId: cGuessed.mappedFamily,
              fontWeight: cGuessed.fontWeight,
              fontStyle: 'normal',
              fill: '#0f172a',
              text: 'Edited Courier 10.5pt',
            },
          ],
        },
      },
    ],
    pageMetadataMap: { 0: { width: 612, height: 792, textBlocks: [], images: [] } },
  });

  const mfOutParsed = await pdfjsLib.getDocument({ data: mfOut.slice(), verbosity: 0 }).promise;
  const mfOutP1 = await mfOutParsed.getPage(1);
  await mfOutP1.getOperatorList();
  const mfOutTc = await mfOutP1.getTextContent();
  const editedTimes = mfOutTc.items.find((it) => it.str.includes('Edited Times New Roman'));
  const editedCourier = mfOutTc.items.find((it) => it.str.includes('Courier'));
  const mfOutAllText = mfOutTc.items.map((it) => it.str).join('');
  assert.ok(editedTimes && editedCourier && mfOutAllText.includes('Edited Courier 10.5pt'));
  assert.equal(Math.round(editedTimes.transform[0] * 100) / 100, 13.5);
  assert.equal(Math.round(editedCourier.transform[0] * 100) / 100, 10.5);
  const editedTimesName = mfOutP1.commonObjs.get(editedTimes.fontName)?.name || '';
  const editedCourierName = mfOutP1.commonObjs.get(editedCourier.fontName)?.name || '';
  assert.equal(guessFontInfo(editedTimesName).mappedFamily, 'Times New Roman');
  assert.equal(guessFontInfo(editedCourierName).mappedFamily, 'Courier New');

  console.log('7. Verifying real TrueType font subset embedding for Times New Roman & numbers 2025 - 2026 / 0123456789...');
  const { PDFName, PDFDict } = await import('pdf-lib');
  const numDoc = await PDFDocument.create();
  numDoc.addPage([612, 792]);
  const numBase = await numDoc.save();

  const { bytes: numExported } = await exportEditedPdf({
    originalPdfBytes: numBase,
    pagesState: [
      {
        id: 'np1',
        isBlank: false,
        sourcePageIndex: 0,
        width: 612,
        height: 792,
        rotationDelta: 0,
        removedTextIds: [],
        removedImageIds: [],
        fabricJson: {
          version: '5.3.0',
          objects: [
            {
              type: 'textbox',
              left: 60,
              top: 80,
              width: 360,
              fontSize: 16,
              fontFamily: resolveFontOption('Times New Roman').cssFamily,
              nexFontId: 'Times New Roman',
              fontWeight: '400',
              fontStyle: 'normal',
              fill: '#0f172a',
              text: 'Session 2025 - 2026 (0123456789) – Report!',
            },
            {
              type: 'textbox',
              left: 60,
              top: 130,
              width: 360,
              fontSize: 14,
              fontFamily: resolveFontOption('Roboto').cssFamily,
              nexFontId: 'Roboto',
              fontWeight: '700',
              fontStyle: 'normal',
              fill: '#1e293b',
              text: 'Roboto Bold 2025 - 2026',
            },
          ],
        },
      },
    ],
    pageMetadataMap: { 0: { width: 612, height: 792, textBlocks: [], images: [] } },
  });

  const numPdf = await PDFDocument.load(numExported);
  const numFontDict = numPdf.getPage(0).node.Resources().lookup(PDFName.of('Font'));
  const embeddedFontNames = [];
  for (const [k] of numFontDict.entries()) {
    const fDict = numFontDict.lookup(k);
    if (fDict instanceof PDFDict) {
      const subtype = fDict.lookup(PDFName.of('Subtype'))?.toString();
      const baseFont = fDict.lookup(PDFName.of('BaseFont'))?.toString() || '';
      if (subtype === '/Type0') embeddedFontNames.push(baseFont);
    }
  }
  assert.ok(embeddedFontNames.some((n) => /Tinos/i.test(n)), `Expected embedded Tinos (Times New Roman) Type0 subset, got: ${embeddedFontNames.join(', ')}`);
  assert.ok(embeddedFontNames.some((n) => /Roboto/i.test(n)), `Expected embedded Roboto Type0 subset, got: ${embeddedFontNames.join(', ')}`);

  const numParsed = await pdfjsLib.getDocument({ data: numExported.slice(), verbosity: 0 }).promise;
  const numP1 = await numParsed.getPage(1);
  await numP1.getOperatorList();
  const numTc = await numP1.getTextContent();
  const numItems = numTc.items.filter((it) => it.str.includes('2025'));
  assert.ok(numItems.length >= 2, 'Expected exported text items containing 2025');
  const timesNumItem = numTc.items.find((it) => it.str.includes('Session') || it.str.includes('0123456789'));
  assert.ok(timesNumItem, 'Expected Times New Roman numeric string in exported PDF');
  assert.equal(guessFontInfo(numP1.commonObjs.get(timesNumItem.fontName)?.name || '').mappedFamily, 'Times New Roman');
  const fullNumText = numTc.items.map((it) => it.str).join('');
  assert.ok(fullNumText.includes('2025 - 2026'), 'Numbers 2025 - 2026 must be preserved');
  assert.ok(fullNumText.includes('0123456789'), 'All digits 0-9 must be preserved');

  console.log(`All font library (${FONT_OPTIONS.length} fonts), sharpening, formatting preservation, and PDF export tests passed!`);
}

runFontTests().catch((err) => {
  console.error('Font test failed:', err);
  process.exit(1);
});

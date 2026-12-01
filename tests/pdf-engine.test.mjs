import assert from 'node:assert/strict';
import { PDFDocument, PDFName, StandardFonts, decodePDFRawStream, PDFRawStream, PDFArray, rgb } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { editPageContentStream } from '../src/pdf/pdfStreamEditor.js';
import { exportEditedPdf } from '../src/pdf/pdfExporter.js';

function decodeAllPageStreams(page) {
  const contents = page.node.Contents();
  const streams = [];
  if (contents instanceof PDFRawStream) streams.push(contents);
  else if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const item = contents.lookup(i);
      if (item instanceof PDFRawStream) streams.push(item);
    }
  }
  return streams
    .map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1'))
    .join('\n');
}

function streamContainsText(stream, str) {
  if (stream.includes(str)) return true;
  const hex = Buffer.from(str, 'ascii').toString('hex').toUpperCase();
  return stream.toUpperCase().includes(hex);
}

async function extractPdfJsText(pdfBytes) {
  const doc = await pdfjsLib.getDocument({ data: pdfBytes.slice(), verbosity: 0 }).promise;
  const pagesText = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    pagesText.push(tc.items.map((it) => it.str).join(' '));
  }
  return { numPages: doc.numPages, pagesText };
}

async function runTests() {
  console.log('1. Creating synthetic multi-page PDF with text and 1x1 PNG image...');
  const srcDoc = await PDFDocument.create();
  const font = await srcDoc.embedFont(StandardFonts.Helvetica);

  const tinyPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const pngBytes = Buffer.from(tinyPngBase64, 'base64');
  const embeddedImg = await srcDoc.embedPng(pngBytes);

  const p1 = srcDoc.addPage([612, 792]);
  p1.drawText('REMOVE_THIS_LINE', { x: 72, y: 700, size: 16, font, color: rgb(0, 0, 0) });
  p1.drawText('KEEP_THIS_ORIGINAL_TEXT', { x: 72, y: 660, size: 14, font, color: rgb(0, 0, 0) });
  p1.drawImage(embeddedImg, { x: 72, y: 500, width: 120, height: 80 });

  const p2 = srcDoc.addPage([612, 792]);
  p2.drawText('SECOND_PAGE_INTACT', { x: 72, y: 700, size: 14, font });

  const originalBytes = await srcDoc.save();

  console.log('2. Testing direct content-stream removal via editPageContentStream...');
  const testDoc = await PDFDocument.load(originalBytes);
  const testPage1 = testDoc.getPage(0);
  const streamResult = editPageContentStream(testDoc, testPage1, {
    removedRawTextItems: [
      {
        _uid: 'txt-0',
        str: 'REMOVE_THIS_LINE',
        pdfX: 72,
        pdfY: 700,
        pdfWidth: 160,
        pdfFontSize: 16,
      },
    ],
    removedImages: [
      {
        id: 'img-0',
        resourceName: '',
        pdfX: 72,
        pdfY: 500,
        pdfWidth: 120,
        pdfHeight: 80,
      },
    ],
  });

  assert.equal(streamResult.matchedTextCount, 1, 'Expected 1 matched text operator in stream');
  assert.equal(streamResult.matchedImageCount, 1, 'Expected 1 matched image Do operator in stream');

  const modifiedStream = decodeAllPageStreams(testPage1);
  assert.ok(!streamContainsText(modifiedStream, 'REMOVE_THIS_LINE'), 'Removed text must not remain in content stream');
  assert.ok(streamContainsText(modifiedStream, 'KEEP_THIS_ORIGINAL_TEXT'), 'Untouched text must stay in content stream');
  assert.ok(!/\bDo\b/.test(modifiedStream), 'Removed image Do operator must not remain in content stream');

  console.log('3. Testing full exportEditedPdf (text, shapes, rounded rect, path w/ pathOffset, rotated page, blank page)...');
  const pageMetadataMap = {
    0: {
      width: 612,
      height: 792,
      textBlocks: [
        {
          id: 'block-0',
          rawItems: [
            {
              str: 'REMOVE_THIS_LINE',
              pdfX: 72,
              pdfY: 700,
              pdfWidth: 160,
              pdfFontSize: 16,
            },
          ],
        },
      ],
      images: [
        {
          id: 'img-0',
          resourceName: '',
          pdfX: 72,
          pdfY: 500,
          pdfWidth: 120,
          pdfHeight: 80,
        },
      ],
    },
    1: { width: 612, height: 792, textBlocks: [], images: [] },
  };

  const pagesState = [
    {
      id: 'p1',
      isBlank: false,
      sourcePageIndex: 0,
      width: 612,
      height: 792,
      rotationDelta: 0,
      removedTextIds: ['block-0'],
      removedImageIds: ['img-0'],
      fabricJson: {
        version: '5.3.0',
        objects: [
          {
            type: 'textbox',
            text: 'GENUINELY_REPLACED_TEXT',
            left: 72,
            top: 76,
            width: 260,
            fontSize: 16,
            scaleX: 1,
            scaleY: 1,
            fill: '#1e293b',
            nexFontId: 'Helvetica',
            fontWeight: 'bold',
            underline: true,
          },
          {
            type: 'textbox',
            text: 'Justified multi word line wrapping across the full width box',
            left: 72,
            top: 130,
            width: 150,
            fontSize: 12,
            scaleX: 1,
            scaleY: 1,
            fill: '#0f172a',
            nexFontId: 'Times',
            textAlign: 'justify',
          },
          {
            type: 'image',
            src: `data:image/png;base64,${tinyPngBase64}`,
            left: 200,
            top: 220,
            width: 1,
            height: 1,
            scaleX: 100,
            scaleY: 60,
            opacity: 0.9,
          },
          {
            type: 'rect',
            left: 50,
            top: 320,
            width: 120,
            height: 40,
            rx: 12,
            ry: 12,
            scaleX: 1,
            scaleY: 1,
            fill: '#facc15',
            stroke: '#3b82f6',
            strokeWidth: 2,
            opacity: 0.5,
          },
          {
            type: 'ellipse',
            left: 220,
            top: 320,
            rx: 40,
            ry: 25,
            scaleX: 1,
            scaleY: 1,
            fill: 'transparent',
            stroke: '#8b5cf6',
            strokeWidth: 2,
          },
          {
            type: 'triangle',
            left: 330,
            top: 320,
            width: 60,
            height: 55,
            scaleX: 1,
            scaleY: 1,
            fill: '#22d3ee',
            stroke: '#0f172a',
            strokeWidth: 1.5,
          },
          {
            type: 'path',
            left: 8,
            top: 18,
            width: 100,
            height: 50,
            scaleX: 1,
            scaleY: 1,
            stroke: '#ec4899',
            strokeWidth: 4,
            fill: 'transparent',
            pathOffset: { x: 60, y: 45 },
            path: [['M', 10, 20], ['L', 110, 20], ['L', 110, 70]],
          },
        ],
      },
    },
    {
      id: 'blank-mid',
      isBlank: true,
      sourcePageIndex: -1,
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
            text: 'BLANK_PAGE_CONTENT',
            left: 100,
            top: 100,
            width: 200,
            fontSize: 14,
            scaleX: 1,
            scaleY: 1,
            fill: '#0f172a',
            nexFontId: 'Courier',
          },
        ],
      },
    },
    {
      id: 'p2',
      isBlank: false,
      sourcePageIndex: 1,
      width: 612,
      height: 792,
      rotationDelta: 90,
      removedTextIds: [],
      removedImageIds: [],
      fabricJson: {
        version: '5.3.0',
        objects: [
          {
            type: 'textbox',
            text: 'ROTATED_PAGE_NOTE',
            left: 100,
            top: 80,
            width: 200,
            fontSize: 14,
            scaleX: 1,
            scaleY: 1,
            fill: '#3b82f6',
            nexFontId: 'Helvetica',
          },
        ],
      },
    },
  ];

  const { bytes: exportedBytes, stats } = await exportEditedPdf({
    originalPdfBytes: originalBytes,
    pagesState,
    pageMetadataMap,
  });

  assert.equal(stats.totalPages, 3);
  assert.equal(stats.streamRemovedText, 1);
  assert.equal(stats.streamRemovedImages, 1);
  assert.equal(stats.fallbackMaskedItems, 0);
  assert.equal(stats.drawnObjects, 9);

  const reloaded = await PDFDocument.load(exportedBytes);
  assert.equal(reloaded.getPageCount(), 3, 'Exported PDF should have 3 pages');
  assert.equal(reloaded.getPage(2).getRotation().angle, 90, 'Page 3 rotation should be 90 degrees');

  console.log('4. Re-parsing exported PDF with PDF.js to confirm visual text fidelity...');
  const parsed = await extractPdfJsText(exportedBytes);
  assert.equal(parsed.numPages, 3);
  assert.ok(!parsed.pagesText[0].includes('REMOVE_THIS_LINE'), 'PDF.js must NOT find deleted original text');
  assert.ok(parsed.pagesText[0].includes('KEEP_THIS_ORIGINAL_TEXT'), 'PDF.js must still find untouched original text');
  assert.ok(parsed.pagesText[0].includes('GENUINELY_REPLACED_TEXT'), 'PDF.js must extract newly replaced text');
  assert.ok(parsed.pagesText[1].includes('BLANK_PAGE_CONTENT'), 'PDF.js must extract blank page text');
  assert.ok(parsed.pagesText[2].includes('SECOND_PAGE_INTACT'), 'PDF.js must extract page 3 original text');
  assert.ok(parsed.pagesText[2].includes('ROTATED_PAGE_NOTE'), 'PDF.js must extract text added on rotated page');

  console.log('5. Testing hidden OFF-layer yellow highlights & NoView yellow /Highlight annotations are stripped while red markings are preserved...');
  const hiddenDoc = await PDFDocument.create();
  const hf = await hiddenDoc.embedFont(StandardFonts.Helvetica);
  const hp = hiddenDoc.addPage([612, 792]);
  hp.drawText('VISIBLE_TEXT', { x: 72, y: 700, size: 14, font: hf });
  // Intentional red underline in content stream
  hp.drawLine({ start: { x: 72, y: 694 }, end: { x: 170, y: 694 }, thickness: 2, color: rgb(0.95, 0.1, 0.1) });

  // Hidden OCG layer containing a yellow rectangle in content stream
  const ocgDict = hiddenDoc.context.obj({ Type: 'OCG', Name: 'HiddenYellowLayer' });
  const ocgRef = hiddenDoc.context.register(ocgDict);
  const ocProps = hiddenDoc.context.obj({
    OCGs: [ocgRef],
    D: { BaseState: 'ON', OFF: [ocgRef] },
  });
  hiddenDoc.catalog.set(PDFName.of('OCProperties'), ocProps);
  hp.node.set(
    PDFName.of('Resources'),
    hiddenDoc.context.obj({
      Font: hp.node.lookup(PDFName.of('Resources')).lookup(PDFName.of('Font')),
      Properties: { L0: ocgRef },
    })
  );
  const hiddenStream = hiddenDoc.context.flateStream(
    Buffer.from('q /OC /L0 BDC 1 1 0 rg 72 680 120 18 re f EMC Q\n', 'latin1')
  );
  const existingContents = hp.node.Contents();
  const prevRefs = existingContents instanceof PDFArray
    ? Array.from({ length: existingContents.size() }, (_, idx) => existingContents.get(idx))
    : [existingContents];
  hp.node.set(
    PDFName.of('Contents'),
    hiddenDoc.context.obj([...prevRefs, hiddenDoc.context.register(hiddenStream)])
  );

  // Hidden NoView yellow Highlight annotation + Intentional visible Red Underline annotation
  const hiddenYellowAnnot = hiddenDoc.context.register(
    hiddenDoc.context.obj({
      Type: 'Annot',
      Subtype: 'Highlight',
      Rect: [70, 695, 160, 718],
      QuadPoints: [70, 718, 160, 718, 70, 695, 160, 695],
      C: [1, 1, 0],
      F: 32, // NoView
    })
  );
  const redUnderlineAnnot = hiddenDoc.context.register(
    hiddenDoc.context.obj({
      Type: 'Annot',
      Subtype: 'Underline',
      Rect: [70, 695, 160, 718],
      QuadPoints: [70, 718, 160, 718, 70, 695, 160, 695],
      C: [1, 0, 0],
      F: 4,
    })
  );
  hp.node.set(PDFName.of('Annots'), hiddenDoc.context.obj([hiddenYellowAnnot, redUnderlineAnnot]));

  const hiddenBytes = await hiddenDoc.save();
  const { bytes: cleanExportBytes } = await exportEditedPdf({
    originalPdfBytes: hiddenBytes,
    pagesState: [
      {
        id: 'hp1',
        isBlank: false,
        sourcePageIndex: 0,
        width: 612,
        height: 792,
        rotationDelta: 0,
        removedTextIds: [],
        removedImageIds: [],
        fabricJson: { version: '5.3.0', objects: [] },
      },
    ],
    pageMetadataMap: { 0: { width: 612, height: 792, textBlocks: [], images: [] } },
  });

  const reloadedClean = await PDFDocument.load(cleanExportBytes);
  const cleanPage = reloadedClean.getPage(0);
  const cleanStream = decodeAllPageStreams(cleanPage);
  assert.ok(!cleanStream.includes('1 1 0 rg'), 'Hidden OFF-layer yellow fill must be stripped on export');
  assert.ok(/0\.95\d*\s+0\.1\d*\s+0\.1\d*\s+RG/.test(cleanStream), 'Intentional red line marking must remain preserved');

  const outAnnots = cleanPage.node.lookup(PDFName.of('Annots'));
  assert.ok(outAnnots instanceof PDFArray && outAnnots.size() === 1, 'Only intentional red annotation should remain');
  const keptAnnot = outAnnots.lookup(0);
  assert.equal(keptAnnot.lookup(PDFName.of('Subtype')).asString(), '/Underline', 'Red underline annotation must be preserved');

  console.log('6. Testing Form XObject dict integrity, WinAnsi-unsafe chars, { } braces, and NaN metric resilience...');
  const formDoc = await PDFDocument.create();
  const fFont = await formDoc.embedFont(StandardFonts.Helvetica);
  const fResRef = formDoc.context.register(formDoc.context.obj({ Font: { F1: fFont.ref } }));
  const formXObj = formDoc.context.flateStream(
    Buffer.from('BT /F1 12 Tf 50 700 Td (FORM_REMOVE_TEXT) Tj ET\nBT /F1 12 Tf 50 660 Td (FORM_KEEP_TEXT) Tj ET', 'latin1'),
    { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 612, 792], Resources: fResRef }
  );
  const formXObjRef = formDoc.context.register(formXObj);
  const fp1 = formDoc.addPage([612, 792]);
  fp1.node.Resources().set(PDFName.of('XObject'), formDoc.context.obj({ Fm1: formXObjRef }));
  fp1.node.set(
    PDFName.of('Contents'),
    formDoc.context.register(formDoc.context.flateStream(Buffer.from('{ } q /Fm1 Do Q', 'latin1')))
  );
  const fp2 = formDoc.addPage([612, 792]);
  fp2.drawText('Page two untouched', { x: 60, y: 700, size: 12, font: fFont });
  const formBytes = await formDoc.save();

  const { bytes: formOutBytes } = await exportEditedPdf({
    originalPdfBytes: formBytes,
    pagesState: [
      {
        id: 'fp1',
        isBlank: false,
        sourcePageIndex: 0,
        width: 612,
        height: 792,
        rotationDelta: 0,
        removedTextIds: ['fb0'],
        removedImageIds: [],
        fabricJson: {
          version: '5.3.0',
          objects: [
            {
              type: 'textbox',
              left: 50,
              top: 72,
              width: 300,
              fontSize: 12,
              nexFontId: 'Roboto',
              fill: '#0f172a',
              text: 'Edited\twith\r\x7f\x81\x9d ﬁle → ﬂow 😀 & €',
            },
            {
              type: 'rect',
              left: 40,
              top: 40,
              width: NaN,
              height: 20,
              fill: '#ff0000',
            },
            {
              type: 'path',
              left: 50,
              top: 120,
              width: 40,
              height: 40,
              stroke: '#ef4444',
              strokeWidth: 2,
              path: [['m', 0, 0], ['l', 40, 20], ['l', NaN, 10]],
            },
          ],
        },
      },
      {
        id: 'fp2',
        isBlank: false,
        sourcePageIndex: 1,
        width: 612,
        height: 792,
        rotationDelta: 0,
        removedTextIds: [],
        removedImageIds: [],
        fabricJson: { version: '5.3.0', objects: [] },
      },
    ],
    pageMetadataMap: {
      0: {
        width: 612,
        height: 792,
        textBlocks: [
          {
            id: 'fb0',
            rawItems: [
              { str: 'FORM_REMOVE_TEXT', pdfX: 50, pdfY: 700, pdfWidth: 120, pdfFontSize: 12 },
            ],
          },
        ],
        images: [],
      },
      1: { width: 612, height: 792, textBlocks: [], images: [] },
    },
  });

  const checkFormDoc = await PDFDocument.load(formOutBytes);
  const outFm1 = checkFormDoc.getPage(0).node.Resources().lookup(PDFName.of('XObject')).lookup(PDFName.of('Fm1'));
  assert.equal(outFm1.dict.lookup(PDFName.of('Subtype'))?.toString(), '/Form', 'Modified Form XObject must keep /Subtype /Form');
  assert.ok(outFm1.dict.lookup(PDFName.of('BBox')), 'Modified Form XObject must keep /BBox');
  const formParsed = await extractPdfJsText(formOutBytes);
  assert.equal(formParsed.numPages, 2, 'Exported multi-page Form XObject PDF must have 2 pages');
  assert.ok(!formParsed.pagesText[0].includes('FORM_REMOVE_TEXT'), 'Removed Form XObject text must be gone');
  assert.ok(formParsed.pagesText[0].includes('FORM_KEEP_TEXT'), 'Untouched Form XObject text must remain');
  assert.ok(formParsed.pagesText[0].includes('file -> flow'), 'Ligatures & arrows must export cleanly without WinAnsi errors');

  await assert.rejects(
    () => exportEditedPdf({ originalPdfBytes: new Uint8Array(0), pagesState: [] }),
    /missing or empty/i
  );

  console.log('7. Testing permanent removal of OCMD/zero-alpha/AS-Off/removed-area yellow highlights while preserving red markings...');
  const hlDoc = await PDFDocument.create();
  const hlFont = await hlDoc.embedFont(StandardFonts.Helvetica);
  const hlp1 = hlDoc.addPage([612, 792]);
  // Visible text + red line + yellow stream highlight rect behind EDITED_TEXT + zero-alpha yellow rect
  hlp1.drawText('EDITED_TEXT', { x: 72, y: 700, size: 14, font: hlFont });
  hlp1.drawText('KEEP_PAGE_ONE_TEXT', { x: 72, y: 650, size: 14, font: hlFont });
  hlp1.drawLine({ start: { x: 72, y: 610 }, end: { x: 220, y: 610 }, thickness: 2, color: rgb(0.95, 0.1, 0.1) });

  const gsZeroRef = hlDoc.context.register(hlDoc.context.obj({ Type: 'ExtGState', ca: 0 }));
  const offOcg = hlDoc.context.register(hlDoc.context.obj({ Type: 'OCG', Name: 'HiddenOCG' }));
  const ocmdDict = hlDoc.context.register(
    hlDoc.context.obj({ Type: 'OCMD', OCGs: [offOcg], P: 'AnyOn' })
  );
  hlDoc.catalog.set(
    PDFName.of('OCProperties'),
    hlDoc.context.obj({ OCGs: [offOcg], D: { BaseState: 'ON', OFF: [offOcg] } })
  );
  const hlRes = hlp1.node.lookup(PDFName.of('Resources'));
  hlRes.set(PDFName.of('ExtGState'), hlDoc.context.obj({ GS0: gsZeroRef }));
  hlRes.set(PDFName.of('Properties'), hlDoc.context.obj({ M0: ocmdDict }));

  const yellowRectStream = hlDoc.context.flateStream(
    Buffer.from(
      'q 1 1 0 rg 70 695 110 20 re f Q\n' +
        'q /GS0 gs 1 1 0 rg 70 500 120 18 re f Q\n' +
        'q /OC /M0 BDC 1 1 0 rg 70 460 120 18 re f EMC Q\n',
      'latin1'
    )
  );
  const baseHlContents = hlp1.node.Contents();
  hlp1.node.set(
    PDFName.of('Contents'),
    hlDoc.context.obj([baseHlContents, hlDoc.context.register(yellowRectStream)])
  );

  // Annotations: OCMD yellow highlight, zero-CA yellow highlight, AS=/Off yellow highlight, ToggleNoView yellow, and intentional Red Highlight + Red Ink
  const aOcmd = hlDoc.context.register(
    hlDoc.context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [60, 400, 180, 420], C: [1, 1, 0], OC: ocmdDict, F: 4 })
  );
  const aZeroCa = hlDoc.context.register(
    hlDoc.context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [60, 360, 180, 380], C: [1, 1, 0], CA: 0, F: 4 })
  );
  const emptyApStream = hlDoc.context.register(hlDoc.context.flateStream(Buffer.from('1 1 0 rg 0 0 10 10 re f', 'latin1')));
  const aAsOff = hlDoc.context.register(
    hlDoc.context.obj({
      Type: 'Annot',
      Subtype: 'Highlight',
      Rect: [60, 320, 180, 340],
      C: [1, 1, 0],
      AP: { N: { On: emptyApStream, Off: emptyApStream } },
      AS: 'Off',
      F: 4,
    })
  );
  const aToggleNoView = hlDoc.context.register(
    hlDoc.context.obj({ Type: 'Annot', Subtype: 'Highlight', Rect: [60, 280, 180, 300], C: [1, 1, 0], F: 64 })
  );
  const aRemovedExplicit = hlDoc.context.register(
    hlDoc.context.obj({
      Type: 'Annot',
      Subtype: 'Highlight',
      Rect: [200, 645, 340, 668],
      C: [1, 1, 0],
      AP: { N: emptyApStream },
      F: 4,
    })
  );
  const aRedIntentional = hlDoc.context.register(
    hlDoc.context.obj({
      Type: 'Annot',
      Subtype: 'Ink',
      Rect: [70, 590, 220, 620],
      C: [1, 0, 0],
      F: 4,
    })
  );
  hlp1.node.set(
    PDFName.of('Annots'),
    hlDoc.context.obj([aOcmd, aZeroCa, aAsOff, aToggleNoView, aRemovedExplicit, aRedIntentional])
  );

  const hlOrigBytes = await hlDoc.save();
  const { bytes: hlOutBytes } = await exportEditedPdf({
    originalPdfBytes: hlOrigBytes,
    pagesState: [
      {
        id: 'hlp1',
        isBlank: false,
        sourcePageIndex: 0,
        width: 612,
        height: 792,
        rotationDelta: 0,
        removedTextIds: ['hb0'],
        removedImageIds: [],
        removedHighlightIds: ['hl-explicit-0'],
        fabricJson: {
          version: '5.3.0',
          objects: [
            {
              type: 'textbox',
              left: 72,
              top: 78,
              width: 220,
              fontSize: 14,
              nexFontId: 'Helvetica',
              fill: '#0f172a',
              text: 'UPDATED_CLEAN_TEXT',
            },
          ],
        },
      },
    ],
    pageMetadataMap: {
      0: {
        width: 612,
        height: 792,
        textBlocks: [
          {
            id: 'hb0',
            rawItems: [{ str: 'EDITED_TEXT', pdfX: 72, pdfY: 700, pdfWidth: 96, pdfFontSize: 14 }],
          },
        ],
        images: [],
        highlights: [
          { id: 'hl-explicit-0', pdfX: 200, pdfY: 645, pdfWidth: 140, pdfHeight: 23 },
        ],
      },
    },
  });

  const hlReloaded = await PDFDocument.load(hlOutBytes);
  const hlOutPage = hlReloaded.getPage(0);
  const hlOutStream = decodeAllPageStreams(hlOutPage);
  assert.ok(
    !hlOutStream.includes('70 695 110 20 re f') &&
      !hlOutStream.includes('70 500 120 18 re f') &&
      !hlOutStream.includes('70 460 120 18 re f'),
    'All hidden/removed yellow highlight stream paths must be permanently deleted'
  );
  assert.ok(/0\.95\d*\s+0\.1\d*\s+0\.1\d*\s+RG/.test(hlOutStream), 'Intentional red line in stream must stay');
  const hlOutAnnots = hlOutPage.node.lookup(PDFName.of('Annots'));
  assert.ok(hlOutAnnots instanceof PDFArray && hlOutAnnots.size() === 1, 'Only intentional red Ink annotation must remain');
  assert.equal(hlOutAnnots.lookup(0).lookup(PDFName.of('Subtype')).asString(), '/Ink');

  const hlParsed = await extractPdfJsText(hlOutBytes);
  assert.ok(!hlParsed.pagesText[0].includes('EDITED_TEXT'));
  assert.ok(hlParsed.pagesText[0].includes('UPDATED_CLEAN_TEXT'));
  assert.ok(hlParsed.pagesText[0].includes('KEEP_PAGE_ONE_TEXT'));

  console.log('All NexPDF end-to-end engine + PDF.js round-trip tests passed:', stats);
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});

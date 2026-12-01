export function guessFontInfo(rawFontName = '', fallbackMeta = {}) {
  const cleaned = String(rawFontName || '').replace(/^[A-Z]{6}\+/, '');
  const lower = cleaned.toLowerCase();

  let fontWeight = '400';
  if (/black|heavy|900/.test(lower)) fontWeight = '900';
  else if (/extrabold|ultrabold|800/.test(lower)) fontWeight = '800';
  else if (/semibold|demibold|demi|600/.test(lower)) fontWeight = '600';
  else if (/bold|700/.test(lower) || fallbackMeta?.bold) fontWeight = '700';
  else if (/medium|500/.test(lower)) fontWeight = '500';
  else if (/light|300/.test(lower)) fontWeight = '300';
  else if (/thin|hairline|100/.test(lower)) fontWeight = '100';

  const isBold = Number(fontWeight) >= 600;
  const isItalic = /italic|oblique|slant/.test(lower) || Boolean(fallbackMeta?.italic);
  const isEmbeddedSubset =
    /^[A-Z]{6}\+/.test(rawFontName) ||
    (!/helvetica|arial|times|courier|sans|serif|mono/.test(lower) && rawFontName.length > 0);

  let mappedFamily = '';
  if (/arial|arimo|liberation\s*sans|nimbus\s*sans/.test(lower)) mappedFamily = 'Arial';
  else if (/calibri|carlito|segoe\s*ui|aptos|helvetica/.test(lower)) mappedFamily = 'Helvetica';
  else if (/roboto\s*mono|robotomono/.test(lower)) mappedFamily = 'Roboto Mono';
  else if (/roboto/.test(lower)) mappedFamily = 'Roboto';
  else if (/poppins/.test(lower)) mappedFamily = 'Poppins';
  else if (/inter/.test(lower)) mappedFamily = 'Inter';
  else if (/open\s*sans|opensans|verdana|tahoma|trebuchet|lato|nunito|source\s*sans/.test(lower)) mappedFamily = 'Open Sans';
  else if (/montserrat/.test(lower)) mappedFamily = 'Montserrat';
  else if (/plus\s*jakarta|jakarta/.test(lower)) mappedFamily = 'Plus Jakarta Sans';
  else if (/space\s*grotesk/.test(lower)) mappedFamily = 'Space Grotesk';
  else if (/dm\s*sans/.test(lower)) mappedFamily = 'DM Sans';
  else if (/outfit/.test(lower)) mappedFamily = 'Outfit';
  else if (
    /times|tinos|timesnr|cgtimes|dutch801|noto\s*serif|pt\s*serif|dejavu\s*serif|free\s*serif|source\s*serif|cambria|caladea|liberation\s*serif|nimbus\s*rom/.test(
      lower
    )
  ) {
    mappedFamily = 'Times New Roman';
  } else if (/georgia|palatino|book\s*antiqua/.test(lower)) mappedFamily = 'Georgia';
  else if (/playfair/.test(lower)) mappedFamily = 'Playfair Display';
  else if (/lora|century|baskerville/.test(lower)) mappedFamily = 'Lora';
  else if (/merriweather/.test(lower)) mappedFamily = 'Merriweather';
  else if (/garamond|cormorant/.test(lower)) mappedFamily = 'Cormorant Garamond';
  else if (/cinzel/.test(lower)) mappedFamily = 'Cinzel';
  else if (/jetbrains/.test(lower)) mappedFamily = 'JetBrains Mono';
  else if (/fira\s*code|firacode/.test(lower)) mappedFamily = 'Fira Code';
  else if (/courier|cousine|consolas|menlo|monaco|dejavu\s*sans\s*mono|liberation\s*mono|inconsolata/.test(lower)) mappedFamily = 'Courier New';
  else if (/caveat/.test(lower)) mappedFamily = 'Caveat';
  else if (/dancing/.test(lower)) mappedFamily = 'Dancing Script';
  else if (/pacifico/.test(lower)) mappedFamily = 'Pacifico';
  else if (/serif/.test(lower)) mappedFamily = 'Times New Roman';
  else if (/mono|code/.test(lower)) mappedFamily = 'Courier New';

  if (!mappedFamily) {
    const fb = String(fallbackMeta?.fallbackFontFamily || '').toLowerCase();
    if (fb.includes('serif') && !fb.includes('sans-serif')) mappedFamily = 'Times New Roman';
    else if (fb.includes('mono')) mappedFamily = 'Courier New';
    else if (fb.includes('cursive')) mappedFamily = 'Caveat';
    else mappedFamily = 'Helvetica';
  }

  return {
    rawFontName,
    mappedFamily,
    fontWeight,
    isBold,
    isItalic,
    isEmbeddedSubset,
  };
}

/**
 * Arabic is typed with many small spelling differences. Folding makes them equal for matching:
 * no vowel marks or stretching, one form of alef, ya and ta marbuta, and digits 0-9.
 */
export const foldArabic = (s: string) =>
  s
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));

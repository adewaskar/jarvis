// Praise words: shared by the claims check (claims.mjs) and the lead details
// check (leads.mjs), kept apart so neither imports the other.

/** Praise a builder adds on its own: fine only when the facts say it too. */
export const PRAISE = [
  // Indonesian
  'terbaik', 'berkualitas', 'kualitas terbaik', 'nomor satu', 'nomor 1', 'terpercaya', 'terkenal',
  'legendaris', 'paling enak', 'terenak', 'termurah', 'terlengkap', 'premium', 'juara', 'favorit nomor',
  'penghargaan', 'pelanggan setia', 'ribuan pelanggan',
  // English
  'best', 'finest', 'top-rated', 'top rated', 'award', 'award-winning', 'number one', 'no. 1', '#1',
  'famous', 'legendary', 'world-class', 'world class', 'premium', 'high quality', 'high-quality',
  'trusted by', 'loved by', 'thousands of', 'renowned', 'authentic', 'artisan', 'handcrafted',
  // Arabic
  'الأفضل', 'أفضل', 'جودة عالية', 'رقم واحد', 'مشهور', 'الأشهر', 'جائزة', 'فاخر', 'أصيل',
]

/** A test for one praise word: whole words only for Latin script ("best" is not in "bestseller"). */
export function praiseTest(word) {
  const w = String(word).normalize('NFKC').toLowerCase()
  if (!/^[a-z#]/.test(w)) return (t) => t.includes(w)
  // "#1" and "nomor 1" end in a digit: "#181615" (a colour) and "nomor 10" are not them.
  const re = new RegExp(`(^|[^a-z])${w.replace(/[.#+]/g, '\\$&')}($|[^a-z${/\d$/.test(w) ? '0-9' : ''}])`)
  return (t) => re.test(t)
}

/** The first praise word in `text`, or null. */
export function praiseIn(text) {
  const t = String(text ?? '').normalize('NFKC').toLowerCase()
  return PRAISE.find((word) => praiseTest(word)(t)) ?? null
}

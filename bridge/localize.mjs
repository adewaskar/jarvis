/**
 * Google Maps often shows a listing's hours, amenities, category and city in
 * English, even for a café in Riyadh or Bandung. A demo is in the client's
 * language, so the common ones are put into Indonesian or Arabic here.
 * Only fixed, known phrases are translated; anything else is kept as Maps
 * wrote it, never guessed.
 */

const DAYS = {
  id: { monday: 'Senin', tuesday: 'Selasa', wednesday: 'Rabu', thursday: 'Kamis', friday: 'Jumat', saturday: 'Sabtu', sunday: 'Minggu' },
  ar: { monday: 'الاثنين', tuesday: 'الثلاثاء', wednesday: 'الأربعاء', thursday: 'الخميس', friday: 'الجمعة', saturday: 'السبت', sunday: 'الأحد' },
}
const SHORT = { mon: 'monday', tue: 'tuesday', tues: 'tuesday', wed: 'wednesday', thu: 'thursday', thur: 'thursday', thurs: 'thursday', fri: 'friday', sat: 'saturday', sun: 'sunday' }
const HOUR_WORDS = {
  id: [[/open 24 hours/gi, 'Buka 24 jam'], [/\bclosed\b/gi, 'Tutup'], [/\bevery day\b|\bdaily\b/gi, 'Setiap hari']],
  ar: [[/open 24 hours/gi, 'مفتوح 24 ساعة'], [/\bclosed\b/gi, 'مغلق'], [/\bevery day\b|\bdaily\b/gi, 'يوميًا']],
}

/** The weekly hours with English day names and words in the client's language. */
export function localHours(hours, language) {
  const days = DAYS[language]
  if (!hours || !days) return hours
  let s = String(hours).replace(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)\b\.?/gi, (w) => {
    const key = w.toLowerCase().replace(/\.$/, '')
    return days[SHORT[key] ?? key] ?? w
  })
  for (const [re, word] of HOUR_WORDS[language]) s = s.replace(re, word)
  if (language === 'ar') s = s.replace(/,\s*/g, '، ')
  return s
}

/** Amenity labels as Google Maps writes them in English. */
const FEATURES = {
  'dine-in': { id: 'Makan di tempat', ar: 'تناول الطعام في المكان' },
  takeout: { id: 'Bawa pulang', ar: 'طلبات سفري' },
  takeaway: { id: 'Bawa pulang', ar: 'طلبات سفري' },
  delivery: { id: 'Pesan antar', ar: 'توصيل' },
  'no-contact delivery': { id: 'Pengantaran tanpa kontak langsung', ar: 'توصيل دون تلامس' },
  'drive-through': { id: 'Drive-through', ar: 'خدمة السيارات' },
  'curbside pickup': { id: 'Ambil di pinggir jalan', ar: 'الاستلام من السيارة' },
  'outdoor seating': { id: 'Area duduk outdoor', ar: 'جلسات خارجية' },
  'indoor seating': { id: 'Area duduk indoor', ar: 'جلسات داخلية' },
  wifi: { id: 'Wi-Fi', ar: 'واي فاي' },
  'wi-fi': { id: 'Wi-Fi', ar: 'واي فاي' },
  'free wi-fi': { id: 'Wi-Fi gratis', ar: 'واي فاي مجاني' },
  'wheelchair accessible entrance': { id: 'Pintu masuk ramah kursi roda', ar: 'مدخل مناسب للكراسي المتحركة' },
  'wheelchair accessible seating': { id: 'Tempat duduk ramah kursi roda', ar: 'جلسات مناسبة للكراسي المتحركة' },
  'wheelchair accessible restroom': { id: 'Toilet ramah kursi roda', ar: 'دورة مياه مناسبة للكراسي المتحركة' },
  'wheelchair accessible parking lot': { id: 'Parkir ramah kursi roda', ar: 'مواقف مناسبة للكراسي المتحركة' },
  'free parking lot': { id: 'Parkir gratis', ar: 'مواقف مجانية' },
  parking: { id: 'Parkir', ar: 'مواقف سيارات' },
  restroom: { id: 'Toilet', ar: 'دورة مياه' },
  'prayer room': { id: 'Musala', ar: 'مصلى' },
  'good for kids': { id: 'Cocok untuk anak-anak', ar: 'مناسب للأطفال' },
  'good for working on laptop': { id: 'Cocok untuk bekerja dengan laptop', ar: 'مناسب للعمل على اللابتوب' },
  'live music': { id: 'Live music', ar: 'موسيقى حية' },
  'family-friendly': { id: 'Ramah keluarga', ar: 'مناسب للعائلات' },
  'smoking area': { id: 'Area merokok', ar: 'منطقة تدخين' },
  'accepts credit cards': { id: 'Menerima kartu kredit', ar: 'يقبل البطاقات الائتمانية' },
  'debit cards': { id: 'Kartu debit', ar: 'بطاقات الخصم' },
  'nfc mobile payments': { id: 'Pembayaran NFC', ar: 'الدفع عبر الجوال' },
  reservations: { id: 'Bisa reservasi', ar: 'يقبل الحجز' },
  'accepts reservations': { id: 'Bisa reservasi', ar: 'يقبل الحجز' },
  breakfast: { id: 'Sarapan', ar: 'فطور' },
  brunch: { id: 'Brunch', ar: 'برانش' },
  desserts: { id: 'Hidangan penutup', ar: 'حلويات' },
  coffee: { id: 'Kopi', ar: 'قهوة' },
}

/** One amenity in the client's language when it is a known Maps label. */
export function localFeature(feature, language) {
  if (language === 'en') return feature
  const entry = FEATURES[String(feature).trim().toLowerCase()]
  return entry?.[language] ?? feature
}

const CATEGORIES = {
  cafe: { id: 'Kafe', ar: 'مقهى' },
  café: { id: 'Kafe', ar: 'مقهى' },
  'coffee shop': { id: 'Kedai kopi', ar: 'مقهى' },
  'coffee roastery': { id: 'Roastery kopi', ar: 'محمصة قهوة' },
  'coffee roasters': { id: 'Roastery kopi', ar: 'محمصة قهوة' },
  'specialty coffee shop': { id: 'Kedai kopi spesialti', ar: 'مقهى قهوة مختصة' },
  restaurant: { id: 'Restoran', ar: 'مطعم' },
  bakery: { id: 'Toko roti', ar: 'مخبز' },
  'dessert shop': { id: 'Toko makanan penutup', ar: 'محل حلويات' },
  'tea house': { id: 'Rumah teh', ar: 'بيت شاي' },
  'juice shop': { id: 'Kedai jus', ar: 'محل عصائر' },
}

const CITIES = {
  riyadh: 'الرياض', jeddah: 'جدة', dammam: 'الدمام', khobar: 'الخبر', 'al khobar': 'الخبر', mecca: 'مكة', makkah: 'مكة',
  medina: 'المدينة المنورة', madinah: 'المدينة المنورة', taif: 'الطائف', abha: 'أبها', dubai: 'دبي', 'abu dhabi': 'أبوظبي',
  sharjah: 'الشارقة', doha: 'الدوحة', 'kuwait city': 'مدينة الكويت', kuwait: 'الكويت', manama: 'المنامة', muscat: 'مسقط',
  cairo: 'القاهرة', alexandria: 'الإسكندرية', amman: 'عمّان',
}

/** The business category in the client's language when it is a common one. */
export function localCategory(category, language) {
  if (!category || language === 'en') return category
  return CATEGORIES[String(category).trim().toLowerCase()]?.[language] ?? category
}

/** The city in Arabic when it is a known Arab city (Indonesian city names need no change). */
export function localCity(city, language) {
  if (!city || language !== 'ar') return city
  return CITIES[String(city).trim().toLowerCase()] ?? city
}

/**
 * A name or other run of text kept in its own direction inside a sentence of
 * the other direction, so "لديك سؤال لـ Qahwa Example؟" keeps its question
 * mark at the end (Unicode first-strong isolate … pop directional isolate).
 */
export const isolate = (text) => `⁨${text}⁩`

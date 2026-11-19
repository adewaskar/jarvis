import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isolate, localCategory, localCity, localFeature, localHours } from '../bridge/localize.mjs'
import { renderDemo } from '../bridge/builder.mjs'

test('weekly hours from Maps are shown in the client\'s language', () => {
  assert.equal(
    localHours('Sunday–Wednesday 06.00–24.00, Thursday 06.00–02.00, Friday Closed', 'ar'),
    'الأحد–الأربعاء 06.00–24.00، الخميس 06.00–02.00، الجمعة مغلق',
  )
  assert.equal(localHours('Mon–Fri 08.00–22.00, Sat Open 24 hours', 'id'), 'Senin–Jumat 08.00–22.00, Sabtu Buka 24 jam')
  // Already in the client's language: unchanged.
  assert.equal(localHours('Setiap hari (Rabu–Selasa) 09.00–18.00', 'id'), 'Setiap hari (Rabu–Selasa) 09.00–18.00')
  assert.equal(localHours('Monday 9–5', 'en'), 'Monday 9–5')
})

test('known Maps amenities, categories and cities are translated; unknown ones are kept as they are', () => {
  assert.equal(localFeature('Wheelchair accessible entrance', 'ar'), 'مدخل مناسب للكراسي المتحركة')
  assert.equal(localFeature('Dine-in', 'id'), 'Makan di tempat')
  assert.equal(localFeature('Rooftop with a view of the river', 'ar'), 'Rooftop with a view of the river')
  assert.equal(localCategory('Cafe', 'ar'), 'مقهى')
  assert.equal(localCity('Riyadh', 'ar'), 'الرياض')
  assert.equal(localCity('Bandung', 'id'), 'Bandung')
})

test('an Arabic demo has no English hours, amenities, category or city, and isolates a Latin name', () => {
  const { files } = renderDemo({
    id: 7, name: 'Qahwa Example', language: 'ar', category: 'Cafe', city: 'Riyadh', phone: '+966 50 000 1234',
    hours: 'Sunday–Wednesday 06.00–24.00, Thursday 06.00–02.00',
    details: JSON.stringify({ features: ['Wheelchair accessible entrance', 'Dine-in'] }),
  })
  const home = files['index.html']
  for (const english of ['Sunday', 'Thursday', 'Wheelchair', 'Dine-in', '>Riyadh<', 'Cafe في']) assert.ok(!home.includes(english), english)
  assert.ok(home.includes('مقهى في الرياض'))
  assert.ok(home.includes(`لديك سؤال لـ ${isolate('Qahwa Example')}؟`))
  assert.match(home, /body\{padding-bottom:80px\}/)
})

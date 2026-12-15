import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.NECMI_DIR = mkdtempSync(join(tmpdir(), 'necmi-sk-'))
const { calculate, evaluate, format } = await import('../bridge/calc.mjs')
const s = await import('../bridge/skills.mjs')
const { folderProblem } = await import('../bridge/necmi.mjs')
const { checkToolUse } = await import('../bridge/policy.mjs')

test('calculate is exact, rounds once and reads its own labels', () => {
  assert.equal(format(evaluate('0.1 + 0.2'), 2), '0,30')
  assert.equal(format(evaluate('1.005 * 100'), 0), '101')
  assert.equal(format(evaluate('-(2 + 3) * 20%')), '-1,00')
  const r = calculate([
    { label: 'matrah', expression: '1000000' },
    { label: 'kdv', expression: 'matrah * 20%' },
    { label: 'toplam', expression: 'matrah + kdv' },
  ])
  assert.deepEqual(r.map((x) => x.value), ['1.000.000,00', '200.000,00', '1.200.000,00'])
})

test('calculate refuses anything that is not arithmetic', () => {
  for (const e of ['process', 'constructor', '__proto__', '1/0', '1,5', '2**3', '(1', '', '1;2', '1.000.000']) {
    assert.throws(() => evaluate(e, Object.create(null)), Error, e)
  }
})

test('skills are copied as text only and opened by name', () => {
  const root = mkdtempSync(join(tmpdir(), 'sk-src-'))
  const dir = join(root, 'skills', 'deneme')
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: deneme\ndescription: >\n  hakediş\n  kontrolü\n---\nGövde')
  writeFileSync(join(dir, 'scripts', 'a.py'), 'x')
  writeFileSync(join(dir, '.env'), 'x')
  const ws = mkdtempSync(join(tmpdir(), 'sk-ws-'))
  const [skill] = s.syncSkills(ws, [root])
  assert.equal(skill.description, 'hakediş kontrolü')
  assert.equal(skill.limited, true)
  assert.equal(existsSync(join(skill.dir, 'scripts', 'a.py')), false)
  assert.equal(existsSync(join(skill.dir, '.env')), false)
  assert.match(s.openSkill(skill), /Gövde/)
  assert.equal(s.openSkill(skill, '../../x'), null)
  assert.equal(s.findSkills([skill], 'HAKEDİŞ').length, 1)
  assert.equal(s.findSkills([skill], 'zebra').length, 0)
})

test('every agent gets reading tools only', () => {
  const agents = s.loadAgents([])
  assert.ok(agents.arastirma)
  for (const a of Object.values(agents)) {
    assert.ok(!a.tools.some((t) => /Bash|Write|Edit|whatsapp|open_app|Agent/.test(t)))
  }
})

test('the readable folder cannot be, hold or sit in a protected one', () => {
  for (const f of [homedir(), join(homedir(), '..'), 'C:\\', join(homedir(), '.claude'), join(homedir(), '.ssh', 'x'), 'C:\\yok-boyle']) {
    assert.ok(folderProblem(f), f)
  }
  assert.equal(folderProblem(mkdtempSync(join(tmpdir(), 'necmi-ok-'))), null)
})

test('the Hakediş folder stays refused even inside an allowed root', () => {
  const o = { cwd: homedir(), roots: [homedir()] }
  const p = join(homedir(), 'Claude Code', 'x.pdf')
  assert.equal(checkToolUse('Read', { file_path: p }, o).allow, false)
  assert.equal(checkToolUse('Grep', { pattern: 'x', path: join(homedir(), 'Claude Code') }, o).allow, false)
})

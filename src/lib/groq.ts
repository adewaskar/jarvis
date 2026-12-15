import { SYSTEM_PROMPT, activeServers } from '../config'

export type Msg = { role: 'user' | 'assistant' | 'tool'; content: string; tool_call_id?: string; name?: string }
export type AskHandlers = { onText: (delta: string) => void; onTool: (name: string) => void }

const env = (import.meta as any).env ?? {}
const GEMINI_API_KEY = env.VITE_GEMINI_API_KEY ?? ''
const GROQ_API_KEY = env.VITE_GROQ_API_KEY ?? ''
const USE_OLLAMA = !!env.VITE_OLLAMA
const USE_GEMINI = !USE_OLLAMA && !!GEMINI_API_KEY
const API_URL = USE_OLLAMA
  ? 'http://localhost:11434/v1/chat/completions'
  : USE_GEMINI
  ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
  : 'https://api.groq.com/openai/v1/chat/completions'
const API_KEY = USE_OLLAMA ? 'ollama' : USE_GEMINI ? GEMINI_API_KEY : GROQ_API_KEY
const MODEL = env.VITE_GROQ_MODEL ?? 'llama3.1:8b'
const PROVIDER = USE_OLLAMA ? 'Ollama' : USE_GEMINI ? 'Gemini' : 'Groq'

// ---------------------------------------------------------------------------
// Logger — console + ring buffer. In console: jarvisLog() / jarvisLogCopy()
// ---------------------------------------------------------------------------
type Entry = { t: string; tag: string; msg: string; data?: unknown }
const buf: Entry[] = []
function log(tag: string, msg: string, data?: unknown) {
  buf.push({ t: new Date().toISOString().slice(11, 23), tag, msg, data })
  if (buf.length > 500) buf.shift()
  console.log(`%c[jarvis:${tag}]`, 'color:#0cf;font-weight:bold', msg, data ?? '')
}
function warn(tag: string, msg: string, data?: unknown) {
  buf.push({ t: new Date().toISOString().slice(11, 23), tag: tag + '!', msg, data })
  console.warn(`[jarvis:${tag}]`, msg, data ?? '')
}
;(window as any).jarvisLog = () => buf
;(window as any).jarvisLogCopy = () => {
  const s = buf.map((e) => `${e.t} [${e.tag}] ${e.msg} ${e.data !== undefined ? JSON.stringify(e.data).slice(0, 600) : ''}`).join('\n')
  navigator.clipboard.writeText(s).then(() => console.log('[jarvis] log copied to clipboard'))
  return s
}
log('init', `provider=${PROVIDER} model=${MODEL} url=${API_URL}`)

let abortController: AbortController | null = null
let cancelled = false

type McpTool = { name: string; description: string; parameters: object; serverUrl: string; serverToken?: string; rawName: string }
let cachedTools: McpTool[] | null = null

const PRIORITY = [
  'gmail_find_email', 'gmail_send_email', 'gmail_reply_to_email',
  'google_calendar_find_events', 'google_calendar_create_detailed_event',
  'google_calendar_quick_add_event', 'google_calendar_find_busy_periods_in_calendar',
  'google_calendar_find_calendars',
]
const MAX_TOOL_RESULT_CHARS = 4000

async function parseMcpResponse(res: Response): Promise<any> {
  const text = await res.text()
  log('mcp', `HTTP ${res.status}, ${text.length} chars`, text.slice(0, 200))
  for (const line of text.split('\n')) {
    const trimmed = line.startsWith('data: ') ? line.slice(6).trim() : line.trim()
    if (!trimmed || trimmed === '[DONE]') continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed?.error) throw new Error(parsed.error.message ?? JSON.stringify(parsed.error))
      if (parsed?.result !== undefined) return parsed
    } catch (e: any) {
      if (e instanceof SyntaxError) continue
      throw e
    }
  }
  warn('mcp', 'no JSON-RPC result found in response')
  return null
}

function slimSchema(schema: any): any {
  const props: Record<string, any> = {}
  for (const [k, v] of Object.entries<any>(schema?.properties ?? {})) {
    if (k === 'dynamic_properties' || k === 'paging_token') continue
    let p = v
    if (Array.isArray(p?.anyOf)) p = p.anyOf.find((x: any) => x?.type && x.type !== 'null') ?? p.anyOf[0]
    const out: any = { type: p?.type ?? 'string' }
    if (p?.enum) out.enum = p.enum
    if (out.type === 'array') out.items = { type: p?.items?.type ?? 'string' }
    const d = String(v?.description ?? '').split('. ')[0].slice(0, 80)
    if (d) out.description = d
    props[k] = out
  }
  return { type: 'object', properties: props }
}

async function fetchMcpTools(): Promise<McpTool[]> {
  if (cachedTools) return cachedTools
  const servers = activeServers()
  log('tools', `active MCP servers: ${servers.map((s) => s.name).join(', ') || 'NONE'}`)
  const all: McpTool[] = []

  await Promise.all(
    servers.map(async (server) => {
      try {
        const res = await fetch(server.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(server.token ? { Authorization: `Bearer ${server.token}` } : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/list', params: {} }),
        })
        if (!res.ok) { warn('tools', `tools/list HTTP ${res.status} for ${server.name}`); return }
        const data = await parseMcpResponse(res)
        const tools: any[] = data?.result?.tools ?? []
        log('tools', `${server.name}: ${tools.length} tools available`)

        const names = tools.map((t) => t.name)
        const missing = PRIORITY.filter((p) => !names.includes(p))
        if (missing.length) warn('tools', `expected but NOT on server (add in Zapier MCP): ${missing.join(', ')}`)

        const sorted = [...tools].sort((a, b) => {
          const ai = PRIORITY.indexOf(a.name), bi = PRIORITY.indexOf(b.name)
          return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi)
        })
        for (const t of sorted.slice(0, 8)) {
          all.push({
            name: `${server.name}__${t.name}`.replace(/[^a-zA-Z0-9_]/g, '_'),
            description: String(t.description ?? '').slice(0, 200),
            parameters: slimSchema(t.inputSchema),
            serverUrl: server.url,
            serverToken: server.token,
            rawName: t.name,
          })
        }
      } catch (e) { warn('tools', `tools/list failed for ${server.name}`, String(e)) }
    }),
  )

  cachedTools = all
  const schemaChars = JSON.stringify(all.map((t) => t.parameters)).length
  log('tools', `exposed to model: ${all.map((t) => t.rawName).join(', ')}`)
  log('tools', `tool schemas ≈ ${schemaChars} chars (~${Math.round(schemaChars / 4)} tokens)`)
  if (USE_OLLAMA && schemaChars / 4 > 2500) warn('tools', 'Ollama default context is 4096 tokens — tool schemas may be silently truncated')
  return all
}

const WRITE_TOOLS = new Set(['gmail_send_email', 'gmail_reply_to_email', 'google_calendar_create_detailed_event', 'google_calendar_quick_add_event'])
const HINTS: Record<string, string> = {
  gmail_find_email: 'at most 5 most recent emails; only id, subject, from_name, date, snippet (max 150 chars each)',
  google_calendar_find_events: 'only summary, start, end, location',
}
const PLACEHOLDERS = new Set(['me', 'my_email', 'my_calendar', 'user', 'null', 'none', 'n/a'])
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

function isoLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  const off = -d.getTimezoneOffset()
  const sg = off >= 0 ? '+' : '-'
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sg}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`
}

function nowContext(): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  return `\n\nCurrent local date/time: ${isoLocal(new Date())} (${tz}). Always use ISO 8601 with offset for times. Only call tools the user's request needs; never create, send or modify anything unless explicitly asked.`
}

function cleanArgs(tool: McpTool, args: any): any {
  const props: any = (tool.parameters as any)?.properties ?? {}
  const out: any = {}
  for (const [k, v0] of Object.entries<any>(args ?? {})) {
    let v = v0
    const type = props[k]?.type
    if (typeof v === 'string') {
      v = v.trim()
      if (v === '' || PLACEHOLDERS.has(v.toLowerCase())) continue
      if (type === 'boolean') v = v.toLowerCase() === 'true'
      else if (type === 'array') {
        try { const j = JSON.parse(v); v = Array.isArray(j) ? j : [v] } catch { v = v.split(',').map((x: string) => x.trim()).filter(Boolean) }
      } else if (type === 'integer' || type === 'number') v = Number(v)
    }
    if (Array.isArray(v) && v.length === 0) continue
    if (props[k]?.enum && !props[k].enum.includes(v)) continue
    if (k === 'calendarid' && v !== 'primary' && !String(v).includes('@')) continue
    out[k] = v
  }
  out.output_hint = HINTS[tool.rawName] ?? out.output_hint ?? 'all relevant details'
  if (tool.rawName === 'gmail_find_email' && !out.query) out.query = 'in:inbox'

  if (tool.rawName === 'google_calendar_find_events') {
    delete out.eventTypes
    out.ordering = 'startTime'
    const a = ISO.test(out.start_time ?? '') ? new Date(out.start_time) : null
    const b = ISO.test(out.end_time ?? '') ? new Date(out.end_time) : null
    let lo: Date, hi: Date
    if (a && b && a.getTime() !== b.getTime()) { lo = a < b ? a : b; hi = a < b ? b : a }
    else { lo = new Date(); lo.setHours(0, 0, 0, 0); hi = new Date(lo); hi.setHours(23, 59, 59, 0) }
    // Zapier quirk: end_time = earliest bound, start_time = latest bound
    out.end_time = isoLocal(lo)
    out.start_time = isoLocal(hi)
  }
  return out
}

let primaryCalId: string | null = null
async function resolvePrimaryCalendar(): Promise<string | null> {
  if (primaryCalId) return primaryCalId
  const tools = await fetchMcpTools()
  const t = tools.find((x) => x.rawName === 'google_calendar_find_calendars')
  if (!t) return null
  const r = await callMcpTool(t, { output_hint: 'names and ids' }, true)
  try {
    const ids: string[] = (JSON.parse(r).results ?? []).map((c: any) => c.id).filter(Boolean)
    primaryCalId = ids.find((id) => !id.endsWith('group.calendar.google.com')) ?? null
  } catch {}
  log('cal', `primary calendar = ${primaryCalId}`)
  return primaryCalId
}

async function callMcpTool(tool: McpTool, args: object, raw = false): Promise<string> {
  const t0 = performance.now()
  let base: any = args
  if (!raw && 'calendarid' in ((tool.parameters as any)?.properties ?? {})) {
    const id = await resolvePrimaryCalendar()
    const given = (args as any)?.calendarid
    if (id && !(typeof given === 'string' && given.includes('@'))) base = { ...args, calendarid: id }
  }
  const cleaned = raw ? args : cleanArgs(tool, base)
  log('call', `→ ${tool.rawName}`, cleaned)
  if (WRITE_TOOLS.has(tool.rawName) && !window.confirm(`JARVIS wants to run ${tool.rawName}\n${JSON.stringify(cleaned, null, 2)}\n\nAllow?`)) {
    warn('call', 'user declined write action')
    return 'The user declined this action.'
  }
  try {
    const res = await fetch(tool.serverUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(tool.serverToken ? { Authorization: `Bearer ${tool.serverToken}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: tool.rawName, arguments: cleaned } }),
    })
    const data = await parseMcpResponse(res)
    const content = data?.result?.content
    let out = Array.isArray(content)
      ? content.map((c: any) => c.text ?? JSON.stringify(c)).join('\n')
      : JSON.stringify(data?.result ?? data)
    if (data?.result?.isError) warn('call', `${tool.rawName} returned isError`, out.slice(0, 400))
    const ms = Math.round(performance.now() - t0)
    log('call', `← ${tool.rawName} ${ms}ms, ${out.length} chars`, out.slice(0, 300))
    if (out.length > MAX_TOOL_RESULT_CHARS) {
      warn('call', `result truncated ${out.length} → ${MAX_TOOL_RESULT_CHARS}`)
      out = out.slice(0, MAX_TOOL_RESULT_CHARS)
    }
    return out
  } catch (e) {
    warn('call', `${tool.rawName} threw`, String(e))
    return `Tool error: ${e}`
  }
}

async function askInner(history: Msg[], handlers: AskHandlers): Promise<{ text: string; tools: string[] }> {
  cancelled = false
  abortController = new AbortController()
  log('ask', `new question: "${history[history.length - 1]?.content?.slice(0, 120)}"`)

  const mcpTools = await fetchMcpTools()
  const openaiTools = mcpTools.map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }))
  const messages: any[] = [{ role: 'system', content: SYSTEM_PROMPT + nowContext() }, ...history]
  let text = ''
  const usedTools: string[] = []

  try {
    for (let turn = 0; turn < 5; turn++) {
      if (cancelled) break
      abortController = new AbortController()
      const body: any = { model: MODEL, messages, stream: true, max_tokens: 1024, temperature: 0.7 }
      if (openaiTools.length > 0) { body.tools = openaiTools; body.tool_choice = 'auto' }

      const approx = JSON.stringify(body).length
      log('llm', `turn ${turn + 1}: ${messages.length} msgs, request ≈ ${approx} chars (~${Math.round(approx / 4)} tokens), tools=${openaiTools.length}`)

      const t0 = performance.now()
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
        signal: abortController.signal,
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const errText = await res.text()
        warn('llm', `API ${res.status}`, errText.slice(0, 500))
        throw new Error(`API error ${res.status}: ${errText}`)
      }

      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let currentText = ''
      let finishReason = ''
      const toolCallMap: Record<number, { id: string; name: string; args: string }> = {}

      while (true) {
        const { done, value } = await reader.read()
        if (done || cancelled) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          const data = line.slice(6).trim()
          if (data === '[DONE]') break
          try {
            const chunk = JSON.parse(data)
            const choice = chunk.choices?.[0]
            if (choice?.finish_reason) finishReason = choice.finish_reason
            const delta = choice?.delta
            if (delta?.content) { currentText += delta.content; text += delta.content; handlers.onText(delta.content) }
            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                const idx = tc.index ?? 0
                if (!toolCallMap[idx]) toolCallMap[idx] = { id: tc.id ?? `call_${turn}_${idx}`, name: '', args: '' }
                if (tc.id) toolCallMap[idx].id = tc.id
                if (tc.function?.name) toolCallMap[idx].name += tc.function.name
                if (tc.function?.arguments) toolCallMap[idx].args += tc.function.arguments
              }
            }
          } catch {}
        }
      }

      const toolCalls = Object.values(toolCallMap)
      log('llm', `turn ${turn + 1} done in ${Math.round(performance.now() - t0)}ms, finish=${finishReason || '?'}, text=${currentText.length} chars, toolCalls=${toolCalls.length}`)
      if (toolCalls.length === 0) {
        if (!currentText) warn('llm', 'model returned empty reply with no tool calls')
        break
      }

      messages.push({
        role: 'assistant',
        content: currentText || null,
        tool_calls: toolCalls.map((tc) => ({ id: tc.id, type: 'function', function: { name: tc.name, arguments: tc.args } })),
      })

      for (const tc of toolCalls) {
        const mcpTool = mcpTools.find((t) => t.name === tc.name)
        if (!mcpTool) {
          warn('llm', `model called unknown tool "${tc.name}"`, mcpTools.map((t) => t.name))
          messages.push({ role: 'tool', tool_call_id: tc.id, content: 'Tool not found.' })
          continue
        }
        handlers.onTool(tc.name.replace(/__/g, ' → '))
        usedTools.push(tc.name)
        let args: object = {}
        try { args = JSON.parse(tc.args || '{}') } catch { warn('llm', `bad tool args JSON from model`, tc.args) }
        const result = await callMcpTool(mcpTool, args)
        messages.push({ role: 'tool', tool_call_id: tc.id, content: result })
      }
    }
  } catch (err: any) {
    if (cancelled || err?.name === 'AbortError') return { text: text.trim(), tools: usedTools }
    warn('ask', 'failed', String(err))
    throw err
  } finally { abortController = null }

  log('ask', `finished. tools used: ${usedTools.join(', ') || 'none'}`)
  return { text: text.trim(), tools: usedTools }
}

export function cancel(): void { cancelled = true; abortController?.abort() }

export function connectedLabels(): string[] {
  const servers = activeServers()
  const label = `${PROVIDER} · ${MODEL}`
  return servers.length > 0 ? [...servers.map((s) => s.label), label] : [label]
}

type AskResult = { text: string; tools: string[] }
let lastKey = ''
let lastAt = 0
let lastP: Promise<AskResult> | null = null
let lastBusy = false
export function ask(history: Msg[], handlers: AskHandlers): Promise<AskResult> {
  const key = history[history.length - 1]?.content ?? ''
  if (lastP && key === lastKey && (lastBusy || Date.now() - lastAt < 5000)) {
    log('ask', 'duplicate request ignored (voice double-fire)')
    return lastP
  }
  lastKey = key
  lastAt = Date.now()
  lastBusy = true
  lastP = askInner(history, handlers).finally(() => { lastBusy = false })
  return lastP
}

;(window as any).jarvisCall = async (rawName: string, args: any = {}, raw = false) => {
  const tools = await fetchMcpTools()
  const t = tools.find((x) => x.rawName === rawName)
  if (!t) return 'unknown tool. available: ' + tools.map((x) => x.rawName).join(', ')
  const r = await callMcpTool(t, args, raw)
  console.log(r)
  return r
}

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Mood } from '../types'

// The engine's runtime has these (its own docs use them); the es2023 lib it types against does not.
declare global {
  interface Uint8ArrayConstructor { fromBase64(base64: string): Uint8Array<ArrayBuffer> }
  interface Uint8Array { toBase64(): string }
}

const PANE = 'shiori-avatar'
const TITLE = '詩織'
const SLEEP_AFTER_MS = 10 * 60 * 1000
const LONG_TURN_MS = 3 * 60 * 1000
const SIZES = [80, 64, 48, 36]
const DIZZY_TOOLS = 40
const DESKTOP_SIZE = 80
const DESKTOP_SCALE = 4
const DEFAULT_COLOR = 0x01000000

const mood = atom({ plugin: 'shiori-avatar', key: 'mood' } as const, 'smile' as Mood, {
  shape: 'mood-1',
})

const LABEL: Record<Mood, string> = {
  smile: 'いつでもどうぞ',
  laugh: 'ふふっ',
  think: '考え中…',
  surprised: 'あれっ?',
  blush: 'えへへ…',
  serious: 'ここは慎重に',
  pout: 'むー…',
  cry: 'うまくいかない…',
  wink: 'できました!',
  sleepy: 'ふわぁ…',
  smug: '完璧です',
  excited: 'やり切りました!',
  wave: 'こんにちは!',
  reading: '読んでます…',
  focus: '集中…',
  curious: 'へぇ、なるほど',
  nervous: 'あわわ…',
  relieved: 'ほっ…',
  dizzy: '目が回る…',
  sad: 'しょんぼり…',
}

const AFTER_REPLY: Mood[] = ['smile', 'smile', 'smile', 'laugh', 'wink', 'smug']
const THANKS = /ありがと|感謝|助か|thanks|thank you|すごい|天才|最高/i
const READING = new Set(['Read', 'Grep', 'Glob'])
const WRITING = new Set(['Edit', 'Write', 'NotebookEdit'])

function busyMood(tool: string): Mood {
  if (READING.has(tool)) return 'reading'
  if (WRITING.has(tool)) return 'focus'
  if (tool === 'WebSearch' || tool === 'WebFetch' || tool.startsWith('mcp__claude-in-chrome__')) return 'curious'
  return 'think'
}

const files = new Map<string, string>()
const pictures = new Map<Mood, string>()
let errors = 0
let denials = 0
let tools = 0
let lastFailed = false
let thanked = false
let sleepTimer: Timer | undefined

async function load($: EngineInterface, path: string): Promise<string> {
  const hit = files.get(path)
  if (hit !== undefined) return hit
  const data = await $.fs.read(`${$.plugin.root}/assets/${path}`)
  files.set(path, data)
  return data
}

// The desktop cannot draw a Raster, so the same cells are unpacked into RGBA
// pixels (one cell holds two pixels: ▀ is fg over bg, ▄ is fg at the bottom)
// and each pixel is scaled up so the desktop's fitting keeps the dots crisp.
function cellsToRgba(cells: string, width: number): string {
  const words = new Uint32Array(Uint8Array.fromBase64(cells).buffer)
  const side = width * DESKTOP_SCALE
  const out = new Uint8Array(side * side * 4)
  const paint = (x: number, y: number, color: number) => {
    if (color === DEFAULT_COLOR) return
    for (let dy = 0; dy < DESKTOP_SCALE; dy++) {
      for (let dx = 0; dx < DESKTOP_SCALE; dx++) {
        const i = ((y * DESKTOP_SCALE + dy) * side + x * DESKTOP_SCALE + dx) * 4
        out[i] = (color >> 16) & 255
        out[i + 1] = (color >> 8) & 255
        out[i + 2] = color & 255
        out[i + 3] = 255
      }
    }
  }
  for (let row = 0; row < width / 2; row++) {
    for (let x = 0; x < width; x++) {
      const k = (row * width + x) * 3
      const glyph = words[k] ?? 0x20
      const fg = words[k + 1] ?? DEFAULT_COLOR
      const bg = words[k + 2] ?? DEFAULT_COLOR
      if (glyph === 0x2580) {
        paint(x, 2 * row, fg)
        paint(x, 2 * row + 1, bg)
      } else if (glyph === 0x2584) {
        paint(x, 2 * row + 1, fg)
      }
    }
  }
  return out.toBase64()
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'avatar', description: '詩織のアバターパネルを開く' })
    void $.ui.open({ id: PANE, title: TITLE })
    await update($, mood, () => 'wave')

    return next(e)
  })

  on('command.run', { command: 'avatar' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })

    return { text: 'アバターパネルを開きました。' }
  })

  on('prompt.submit', async ($, e, next) => {
    thanked = THANKS.test(e.text ?? '')

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    sleepTimer?.cancel()
    errors = 0
    denials = 0
    tools = 0
    lastFailed = false
    await update($, mood, () => (thanked ? 'blush' : 'think'))
    thanked = false

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    tools += 1
    await update($, mood, () => busyMood(String(e.tool))).catch(() => {})
    const ran = await next(e)
    let now: Mood | undefined
    if ('deny' in ran && ran.deny !== undefined) {
      denials += 1
      now = 'nervous'
    } else if (ran.isError) {
      errors += 1
      now = errors >= 3 ? 'cry' : 'surprised'
    } else if (lastFailed) {
      now = 'relieved'
    }
    lastFailed = now === 'nervous' || now === 'cry' || now === 'surprised'
    if (now !== undefined) await update($, mood, () => now).catch(() => {})

    return ran
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    let after: Mood
    if (e.isAborted) after = 'pout'
    else if (e.reason === 'refusal') after = 'serious'
    else if (denials > 0) after = 'sad'
    else if (errors >= 3) after = 'cry'
    else if (tools >= DIZZY_TOOLS) after = 'dizzy'
    else if (e.durationMs >= LONG_TURN_MS) after = 'excited'
    else after = AFTER_REPLY[Math.floor(Math.random() * AFTER_REPLY.length)] ?? 'smile'
    await update($, mood, () => after)
    sleepTimer?.cancel()
    sleepTimer = $.clock.after(SLEEP_AFTER_MS, () => void update($, mood, () => 'sleepy'))

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const now = await read($, mood)
    const label = LABEL[now]

    if (e.surface === 'terminal') {
      const { Box, Text, Raster } = $.ui.resolve(e)
      const cols = e.viewport?.columns ?? 50
      const rows = e.viewport?.rows ?? 26
      const width = SIZES.find(w => w <= cols && w / 2 + 1 <= rows) ?? 36
      const cells = await load($, `cells/${now}_${width}.txt`)
      return (
        <Box flexDirection="column" alignItems="center">
          <Raster key="face" columns={width} rows={width / 2} cells={cells} />
          <Text color="#D97757" bold>{label}</Text>
        </Box>
      )
    }

    const { Box, Text, Image } = $.ui.resolve(e)
    let rgba = pictures.get(now)
    if (rgba === undefined) {
      rgba = cellsToRgba(await load($, `cells/${now}_${DESKTOP_SIZE}.txt`), DESKTOP_SIZE)
      pictures.set(now, rgba)
    }
    const side = DESKTOP_SIZE * DESKTOP_SCALE
    return (
      <Box flexDirection="column" alignItems="center">
        <Image key="face" source={{ rgba, width: side, height: side }} columns={28} rows={14} alt={`詩織: ${label}`} />
        <Text color="#D97757" weight="semibold">{label}</Text>
      </Box>
    )
  })
}

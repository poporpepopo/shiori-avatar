import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Face, Mood, Special } from '../types'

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
const SMALLEST = 36
// The dock's width asked for in the terminal. A width Claude Code keeps for
// docked panes (the person's own, shared by every pane) wins over it.
const DOCK_COLUMNS = 48
const DIZZY_TOOLS = 40
const DESKTOP_SIZE = 80
const DESKTOP_SCALE = 4
const DEFAULT_COLOR = 0x01000000
const BLINK_MS = 140
const SPECIAL_AFTER_REPLY = 1 / 20
const SPECIAL_INSTEAD = 1 / 3
// Voice: off until `/avatar voice on`. A line after a plain reply is said now
// and then, not every time; lines keep apart and each is said once a turn.
const VOICE_AFTER_REPLY = 1 / 3
const VOICE_GAP_MS = 4000
const VOICE_TIMEOUT_MS = 20_000

const face = atom(
  { plugin: 'shiori-avatar', key: 'face' } as const,
  { picture: 'smile_0', label: 'いつでもどうぞ', blink: true } as Face,
  { shape: 'face-3' },
)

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

const SPECIAL_LABEL: Record<Special, string> = {
  tea: 'ひと休みです',
  cat: 'ねこさん、かわいい',
  cookie: 'おやつタイム',
  flower: 'いい香り…',
  stretch: 'んーっ…',
  nap: 'すぅ…',
}
const BREAKS: Special[] = ['tea', 'cat', 'cookie', 'flower']

const AFTER_REPLY: Mood[] = ['smile', 'smile', 'smile', 'laugh', 'wink', 'smug']
const THANKS = /ありがと|感謝|助か|thanks|thank you|すごい|天才|最高/i
// The voice files a mood says: <stem>*.wav in the person's own voice folder
// (see VOICE_DIR). Moods missing here (reading, thinking, ...) change too
// often to speak.
const VOICE_OF: Partial<Record<Mood, string>> = {
  smile: 'smile_',
  laugh: 'smile_',
  wink: 'smile_',
  smug: 'smile_',
  excited: 'excited_',
  surprised: 'surprised_',
  cry: 'cry_',
  relieved: 'relieved_',
  nervous: 'nervous_',
  sad: 'sad_',
  dizzy: 'dizzy_',
  pout: 'pout_',
  blush: 'blush_',
  sleepy: 'sleepy_',
}
const AFTER_REPLY_VOICE = 'smile_'
const VOICE_DIR = '~/.claude/shiori-avatar/voice'

// One file matching SHIORI_VOICE (a -Filter pattern), picked at random and
// played to its end; nothing when there is none.
const PLAY_WINDOWS = [
  "$d = Join-Path $env:USERPROFILE '.claude\\shiori-avatar\\voice'",
  '$f = Get-ChildItem -LiteralPath $d -Filter $env:SHIORI_VOICE -File -ErrorAction SilentlyContinue | Get-Random',
  'if ($f) { (New-Object System.Media.SoundPlayer $f.FullName).PlaySync() }',
].join('; ')
const COUNT_WINDOWS = [
  "$d = Join-Path $env:USERPROFILE '.claude\\shiori-avatar\\voice'",
  '@(Get-ChildItem -LiteralPath $d -Filter *.wav -File -ErrorAction SilentlyContinue).Count',
].join('; ')
const PLAY_MACOS = 'f=$(ls "$HOME/.claude/shiori-avatar/voice/"$SHIORI_VOICE 2>/dev/null | sort -R | head -n 1); [ -n "$f" ] && afplay "$f"'
const COUNT_MACOS = 'ls "$HOME/.claude/shiori-avatar/voice/"*.wav 2>/dev/null | wc -l'

const READING = new Set(['Read', 'Grep', 'Glob'])
const WRITING = new Set(['Edit', 'Write', 'NotebookEdit'])

function busyMood(tool: string): Mood {
  if (READING.has(tool)) return 'reading'
  if (WRITING.has(tool)) return 'focus'
  if (tool === 'WebSearch' || tool === 'WebFetch' || tool.startsWith('mcp__claude-in-chrome__')) return 'curious'
  return 'think'
}

// assets/cells/manifest.json, written with the cells: how many pictures each
// mood has (<mood>_<index>_<width>.txt) and which of them have a blink frame
// (<mood>_<index>b_<width>.txt).
type Manifest = { counts: Record<Mood, number>; blinks?: Partial<Record<Mood, number[]>> }

const files = new Map<string, string>()
const pictures = new Map<string, string>()
const picked = new Map<Mood, number>()
let manifest: Manifest | undefined
let shown: Mood | undefined
let mounted: { picture: string; width: number; blink: boolean } | undefined
let errors = 0
let denials = 0
let tools = 0
let lastFailed = false
let thanked = false
let sleepTimer: Timer | undefined
let blinkTimer: Timer | undefined
let voiceOn = false
let speaking = false
let lastVoiceAt = 0
let platform: string | undefined
const voiced = new Set<string>()

async function load($: EngineInterface, path: string): Promise<string> {
  const hit = files.get(path)
  if (hit !== undefined) return hit
  const data = await $.fs.read(`${$.plugin.root}/assets/${path}`)
  files.set(path, data)
  return data
}

// Each cell is a quadrant block: 2×2 dots, those the glyph covers in fg and
// the rest in bg (bits: 1 upper left, 2 upper right, 4 lower left, 8 lower right).
const QUAD_MASK = new Map<number, number>([
  [0x2598, 1], [0x259d, 2], [0x2580, 3], [0x2596, 4], [0x258c, 5], [0x259e, 6], [0x259b, 7], [0x2597, 8],
  [0x259a, 9], [0x2590, 10], [0x259c, 11], [0x2584, 12], [0x2599, 13], [0x259f, 14], [0x2588, 15],
])

// The desktop cannot draw a Raster, so the same cells are unpacked into RGBA
// pixels: a cell DESKTOP_SCALE pixels wide and twice that tall, so each of
// its dots is half as wide as it is tall, as in the terminal.
function cellsToRgba(cells: string, width: number): string {
  const words = new Uint32Array(Uint8Array.fromBase64(cells).buffer)
  const side = width * DESKTOP_SCALE
  const dotW = DESKTOP_SCALE / 2
  const dotH = DESKTOP_SCALE
  const out = new Uint8Array(side * side * 4)
  const paint = (left: number, top: number, color: number) => {
    if (color === DEFAULT_COLOR) return
    for (let y = top; y < top + dotH; y++) {
      for (let x = left; x < left + dotW; x++) {
        const i = (y * side + x) * 4
        out[i] = (color >> 16) & 255
        out[i + 1] = (color >> 8) & 255
        out[i + 2] = color & 255
        out[i + 3] = 255
      }
    }
  }
  for (let row = 0; row < width / 2; row++) {
    for (let col = 0; col < width; col++) {
      const k = (row * width + col) * 3
      const mask = QUAD_MASK.get(words[k] ?? 0x20)
      if (mask === undefined) continue
      const fg = words[k + 1] ?? DEFAULT_COLOR
      const bg = words[k + 2] ?? DEFAULT_COLOR
      for (let dot = 0; dot < 4; dot++) {
        paint(col * DESKTOP_SCALE + (dot % 2) * dotW, row * 2 * DESKTOP_SCALE + Math.floor(dot / 2) * dotH, (mask >> dot) & 1 ? fg : bg)
      }
    }
  }
  return out.toBase64()
}

async function getManifest($: EngineInterface): Promise<Manifest> {
  manifest ??= JSON.parse(await load($, 'cells/manifest.json')) as Manifest
  return manifest
}

const chance = (p: number) => Math.random() < p
const pick = <T,>(list: T[]): T => list[Math.floor(Math.random() * list.length)] as T

// The voice files are the person's own, made on their machine and never in
// this repository: played by PowerShell on Windows (the engine's own player
// plays nothing in a Windows terminal) and by afplay on macOS.
async function voiceCommand($: EngineInterface, windows: string, macos: string): Promise<string[] | undefined> {
  platform ??= (await $.session.info()).platform ?? 'unknown'
  if (platform === 'windows') return ['powershell', '-NoProfile', '-NonInteractive', '-Command', windows]
  if (platform === 'macos') return ['/bin/sh', '-c', macos]
  return undefined
}

// How many voice files there are; undefined where no voice can be played.
async function countVoices($: EngineInterface): Promise<number | undefined> {
  const argv = await voiceCommand($, COUNT_WINDOWS, COUNT_MACOS)
  if (argv === undefined) return undefined
  const { stdout } = await $.process.run(argv, { timeoutMs: VOICE_TIMEOUT_MS })
  return Number.parseInt(stdout.trim(), 10) || 0
}

// Says one of the files <stem>*.wav without waiting for it, unless the voice
// is off, a line is still playing or has just played, or this one was said
// this turn.
function say($: EngineInterface, stem: string): void {
  if (!voiceOn || speaking || voiced.has(stem)) return
  if (Date.now() - lastVoiceAt < VOICE_GAP_MS) return
  voiced.add(stem)
  speaking = true
  lastVoiceAt = Date.now()
  void (async () => {
    const argv = await voiceCommand($, PLAY_WINDOWS, PLAY_MACOS)
    if (argv !== undefined) await $.process.run(argv, { env: { SHIORI_VOICE: `${stem}*.wav` }, timeoutMs: VOICE_TIMEOUT_MS })
  })()
    .catch(() => {})
    .finally(() => {
      speaking = false
    })
}

function greeting(): string {
  const hour = new Date().getHours()
  if (hour >= 4 && hour < 11) return 'wave_morning'
  if (hour >= 11 && hour < 18) return 'wave_day'
  return 'wave_evening'
}

// A new picture is drawn only when the mood changes, never the same one twice
// in a row for that mood; a special picture now and then stands in for it.
// A changed mood says its line, if it has one.
async function setMood($: EngineInterface, next: Mood, special?: Special): Promise<void> {
  if (special !== undefined) {
    shown = undefined
    say($, special)
    await update($, face, () => ({ picture: `sp_${special}`, label: SPECIAL_LABEL[special], blink: false }))
    return
  }
  if (next === shown) return
  const stem = next === 'wave' ? greeting() : VOICE_OF[next]
  if (stem !== undefined && (stem !== AFTER_REPLY_VOICE || chance(VOICE_AFTER_REPLY))) say($, stem)
  const m = await getManifest($)
  const count = m.counts[next] ?? 1
  const last = picked.get(next)
  let index = Math.floor(Math.random() * count)
  if (count > 1 && index === last) index = (index + 1 + Math.floor(Math.random() * (count - 1))) % count
  picked.set(next, index)
  shown = next
  const blink = (m.blinks?.[next] ?? []).includes(index)
  await update($, face, () => ({ picture: `${next}_${index}`, label: LABEL[next], blink }))
}

// Blinks by repainting the mounted Raster (terminal only): closed for a moment,
// then open again, unless a redraw has put another picture there meanwhile.
async function blink($: EngineInterface): Promise<void> {
  const at = mounted
  if (at === undefined || !at.blink) return
  const closed = await load($, `cells/${at.picture}b_${at.width}.txt`)
  const open = await load($, `cells/${at.picture}_${at.width}.txt`)
  const times = chance(1 / 6) ? 2 : 1
  for (let i = 0; i < times; i++) {
    if (mounted !== at) return
    const r = await $.ui.blit({ requestId: PANE, key: 'face', cells: closed })
    if (r.deny !== undefined) return
    await $.clock.sleep(BLINK_MS)
    if (mounted !== at) return
    await $.ui.blit({ requestId: PANE, key: 'face', cells: open })
    if (i + 1 < times) await $.clock.sleep(BLINK_MS * 1.5)
  }
}

async function openPane($: EngineInterface) {
  return $.ui.open({ id: PANE, title: TITLE, columns: DOCK_COLUMNS })
}

function scheduleBlink($: EngineInterface): void {
  blinkTimer?.cancel()
  blinkTimer = $.clock.after(2500 + Math.random() * 4500, () => {
    void blink($).catch(() => {}).finally(() => scheduleBlink($))
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'avatar',
      description: '詩織のアバターパネルを開く。voice で声のオン・オフ',
      argumentHint: '[voice [on|off]]',
    })
    void openPane($)
    voiceOn = (await $.store.get('voice')) === true
    voiced.clear()
    shown = undefined
    await setMood($, 'wave')
    scheduleBlink($)

    return next(e)
  })

  on('command.run', { command: 'avatar' }, async ($, e) => {
    const [sub, value] = e.args.trim().split(/\s+/)
    if (sub === 'voice') {
      voiceOn = value === 'on' ? true : value === 'off' ? false : !voiceOn
      await $.store.set('voice', voiceOn)
      if (!voiceOn) return { text: '声をオフにしました。' }
      const count = await countVoices($).catch(() => undefined)
      if (count === undefined) return { text: '声をオンにしましたが、この環境では声を出せません(Windows と macOS のみ)。' }
      if (count === 0) return { text: `声をオンにしましたが、${VOICE_DIR} に音声ファイル(.wav)がありません。` }
      voiced.delete(AFTER_REPLY_VOICE)
      lastVoiceAt = 0
      say($, AFTER_REPLY_VOICE)
      return { text: `声をオンにしました(音声 ${count} 本)。` }
    }
    const opened = await openPane($)
    if (!opened.isPlaced) return { text: `アバターパネルはまだ表示できません(${opened.reason})。` }

    return { text: 'アバターパネルを開きました。' }
  })

  on('prompt.submit', async ($, e, next) => {
    thanked = THANKS.test(e.text ?? '')

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    sleepTimer?.cancel()
    voiced.clear()
    errors = 0
    denials = 0
    tools = 0
    lastFailed = false
    await setMood($, thanked ? 'blush' : 'think')
    thanked = false

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    tools += 1
    await setMood($, busyMood(String(e.tool))).catch(() => {})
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
    if (now !== undefined) await setMood($, now).catch(() => {})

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
    else after = pick(AFTER_REPLY)
    let special: Special | undefined
    if (after === 'excited' && chance(SPECIAL_INSTEAD)) special = 'stretch'
    else if (AFTER_REPLY.includes(after) && chance(SPECIAL_AFTER_REPLY)) special = pick(BREAKS)
    await setMood($, after, special)
    sleepTimer?.cancel()
    sleepTimer = $.clock.after(SLEEP_AFTER_MS, () => {
      void setMood($, 'sleepy', chance(SPECIAL_INSTEAD) ? 'nap' : undefined)
    })

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { picture: name, label, blink } = await read($, face)

    if (e.surface === 'terminal') {
      const { Box, Text, Raster } = $.ui.resolve(e)
      // The pane's own body, not the whole terminal: a picture wider than the
      // body is clipped away. The label takes one row under the picture.
      const cols = e.props.bodyColumns ?? e.viewport?.columns ?? 50
      const rows = e.props.scroll?.bodyRows ?? e.viewport?.rows ?? 26
      const width = SIZES.find(w => w <= cols && w / 2 + 1 <= rows) ?? SMALLEST
      try {
        let picture = name
        let cells: string
        try {
          cells = await load($, `cells/${picture}_${width}.txt`)
        } catch {
          picture = 'smile_0'
          cells = await load($, `cells/${picture}_${width}.txt`)
        }
        mounted = { picture, width, blink: blink && picture === name }
        return (
          <Box flexDirection="column" alignItems="center">
            <Raster key="face" columns={width} rows={width / 2} cells={cells} />
            <Text color="#D97757" bold>{label}</Text>
          </Box>
        )
      } catch (err) {
        mounted = undefined
        return <Text color="#D97757">絵を読み込めませんでした: {String(err)}</Text>
      }
    }

    const { Box, Text, Image } = $.ui.resolve(e)
    mounted = undefined
    let rgba = pictures.get(name)
    if (rgba === undefined) {
      rgba = cellsToRgba(await load($, `cells/${name}_${DESKTOP_SIZE}.txt`), DESKTOP_SIZE)
      pictures.set(name, rgba)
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

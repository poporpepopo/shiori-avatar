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
const GALLERY = 'shiori-gallery'
const GALLERY_TITLE = '詩織の絵'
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
// The gallery (`/avatar all`) draws every picture at the smallest size, in
// steps of a picture and a gap across, and a picture, its name and a gap down.
const THUMB_STEP = { columns: SMALLEST + 2, rows: SMALLEST / 2 + 2 }
const THUMB_SCALE = 2
// How many a Raster can hold (512 columns by 256 rows).
const SHEET_MAX = { across: 13, down: 12 }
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
// What `/avatar <picture>` takes beside the file's own name.
const NAME: Record<Mood | Special, string> = {
  smile: '微笑み',
  laugh: '笑顔',
  think: '考え中',
  surprised: '驚き',
  blush: '照れ',
  serious: '真剣',
  pout: 'むくれ',
  cry: '泣き',
  wink: 'ウインク',
  sleepy: '眠そう',
  smug: 'ドヤ顔',
  excited: 'キラキラ',
  wave: '手を振る',
  reading: '読書中',
  focus: '集中',
  curious: '興味津々',
  nervous: '焦り',
  relieved: 'ほっ',
  dizzy: '目が回る',
  sad: 'しょんぼり',
  tea: '紅茶',
  cat: 'ねこ',
  cookie: 'クッキー',
  flower: '花の香り',
  stretch: '伸び',
  nap: '居眠り',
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
// (<mood>_<index>b_<width>.txt). `palette` is the gallery's shared colours.
type Manifest = { counts: Record<Mood, number>; blinks?: Partial<Record<Mood, number[]>>; palette?: string[] }

// One picture as the person names it: `think_2`, or `cat` for a special one.
type Picture = { name: string; file: string; label: string; blink: boolean }

const files = new Map<string, string>()
const pictures = new Map<string, string>()
const thumbs = new Map<string, Uint32Array<ArrayBuffer>>()
const nearest = new Map<number, number>()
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
// A space covers none.
const QUAD_MASK = new Map<number, number>([
  [0x20, 0],
  [0x2598, 1], [0x259d, 2], [0x2580, 3], [0x2596, 4], [0x258c, 5], [0x259e, 6], [0x259b, 7], [0x2597, 8],
  [0x259a, 9], [0x2590, 10], [0x259c, 11], [0x2584, 12], [0x2599, 13], [0x259f, 14], [0x2588, 15],
])
const GLYPH_OF = new Map([...QUAD_MASK].map(([glyph, mask]) => [mask, glyph]))

// Some terminals (macOS Terminal among them) draw a quadrant glyph from the
// font, which leaves a strip at the top of the cell (a sixth of it with SF
// Mono) in the background colour; only the background fills the whole cell.
// So a cell is written the way round that puts its upper dots' colour in the
// background where they share one, and a cell of one colour is a space on it.
// The dots are the same either way round (the glyph and its opposite are the
// same cell with the colours swapped), so other terminals show no change. A
// tie goes to the lower colour, so a pair is written one way round.
function fitCell(mask: number, fg: number, bg: number): [number, number, number] {
  const dots = [0, 1, 2, 3].map(dot => ((mask >> dot) & 1 ? fg : bg))
  const [first, second] = [...new Set(dots)]
  if (first === undefined || second === undefined) return [0x20, DEFAULT_COLOR, first ?? DEFAULT_COLOR]
  let under: number
  if (first === DEFAULT_COLOR || second === DEFAULT_COLOR) under = DEFAULT_COLOR
  else if (dots[0] === dots[1]) under = dots[0] ?? first
  else {
    const firsts = dots.filter(c => c === first).length
    under = firsts === 2 ? Math.min(first, second) : firsts > 2 ? first : second
  }
  const over = under === first ? second : first
  const covered = dots.reduce((m, c, dot) => (c === over ? m | (1 << dot) : m), 0)
  return [GLYPH_OF.get(covered) ?? 0x2588, over, under]
}

// A picture's cells, each written as fitCell puts it.
async function loadCells($: EngineInterface, file: string): Promise<string> {
  const path = `cells/${file}.txt`
  const hit = files.get(path)
  if (hit !== undefined) return hit
  const words = new Uint32Array(Uint8Array.fromBase64(await $.fs.read(`${$.plugin.root}/assets/${path}`)).buffer)
  for (let k = 0; k < words.length; k += 3) {
    const mask = QUAD_MASK.get(words[k] ?? 0x20)
    if (mask !== undefined) words.set(fitCell(mask, words[k + 1] ?? DEFAULT_COLOR, words[k + 2] ?? DEFAULT_COLOR), k)
  }
  const cells = new Uint8Array(words.buffer).toBase64()
  files.set(path, cells)
  return cells
}

// The desktop cannot draw a Raster, so the same cells are unpacked into RGBA
// pixels: a cell `scale` pixels wide and twice that tall, so each of
// its dots is half as wide as it is tall, as in the terminal.
function wordsToRgba(words: Uint32Array, width: number, scale: number): string {
  const side = width * scale
  const dotW = scale / 2
  const dotH = scale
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
        paint(col * scale + (dot % 2) * dotW, row * 2 * scale + Math.floor(dot / 2) * dotH, (mask >> dot) & 1 ? fg : bg)
      }
    }
  }
  return out.toBase64()
}

async function getManifest($: EngineInterface): Promise<Manifest> {
  manifest ??= JSON.parse(await load($, 'cells/manifest.json')) as Manifest
  return manifest
}

// A terminal paints at most 1024 colour pairs at once in its Rasters, and
// counts each Raster's own, shared or not. So the gallery maps every colour to
// the nearest of the manifest's 24, writes each cell again as fitCell puts it,
// and draws the pictures as one large Raster: some 500 pairs for all of them.
function thumbWords(cells: string, palette: number[]): Uint32Array<ArrayBuffer> {
  const words = new Uint32Array(Uint8Array.fromBase64(cells).buffer)
  if (palette.length === 0) return words
  const shared = (color: number): number => {
    if (color === DEFAULT_COLOR) return color
    const hit = nearest.get(color)
    if (hit !== undefined) return hit
    let best = color
    let least = Infinity
    for (const p of palette) {
      const r = ((p >> 16) & 255) - ((color >> 16) & 255)
      const g = ((p >> 8) & 255) - ((color >> 8) & 255)
      const b = (p & 255) - (color & 255)
      const far = r * r + g * g + b * b
      if (far < least) {
        least = far
        best = p
      }
    }
    nearest.set(color, best)
    return best
  }
  for (let k = 0; k < words.length; k += 3) {
    const mask = QUAD_MASK.get(words[k] ?? 0x20)
    if (mask === undefined) continue
    words.set(fitCell(mask, shared(words[k + 1] ?? DEFAULT_COLOR), shared(words[k + 2] ?? DEFAULT_COLOR)), k)
  }
  return words
}

// Pictures side by side in one Raster's cells, the row for each name left blank.
function sheetCells(list: Uint32Array[], across: number): { columns: number; rows: number; cells: string } {
  const columns = Math.min(across, list.length) * THUMB_STEP.columns
  const rows = Math.ceil(list.length / across) * THUMB_STEP.rows
  const words = new Uint32Array(columns * rows * 3)
  for (let k = 0; k < words.length; k += 3) words.set([0x20, DEFAULT_COLOR, DEFAULT_COLOR], k)
  list.forEach((picture, i) => {
    const left = (i % across) * THUMB_STEP.columns
    const top = Math.floor(i / across) * THUMB_STEP.rows
    for (let row = 0; row < SMALLEST / 2; row++) {
      const from = row * SMALLEST * 3
      words.set(picture.subarray(from, from + SMALLEST * 3), ((top + row) * columns + left) * 3)
    }
  })
  return { columns, rows, cells: new Uint8Array(words.buffer).toBase64() }
}

// Every picture there is, in the order the gallery and its buttons walk.
function listPictures(m: Manifest): Picture[] {
  const moods = (Object.keys(m.counts) as Mood[]).flatMap(mood =>
    Array.from({ length: m.counts[mood] }, (_, i) => {
      const name = `${mood}_${i}`
      return { name, file: name, label: `${name} ${NAME[mood]}`, blink: (m.blinks?.[mood] ?? []).includes(i) }
    }),
  )
  const specials = (Object.keys(SPECIAL_LABEL) as Special[]).map(name => (
    { name, file: `sp_${name}`, label: `${name} ${NAME[name]}`, blink: false }
  ))
  return [...moods, ...specials]
}

// `think_2`, `think 2`, `考え中 2`, `cat`, `ねこ`: the picture, or why there is
// none. A mood without a number is its first picture.
function findPicture(m: Manifest, asked: string): Picture | string {
  const [, word = '', digits] = /^(?:sp_)?(.*?)(?:[\s_]*(\d+))?$/.exec(asked.normalize('NFKC').trim().toLowerCase()) ?? []
  const key = (Object.keys(NAME) as (Mood | Special)[]).find(k => k === word || NAME[k].normalize('NFKC') === word)
  if (key === undefined) return `「${asked}」という絵はありません。\n${nameList(m)}`
  const count = key in SPECIAL_LABEL ? undefined : m.counts[key as Mood]
  const name = count === undefined ? key : `${key}_${Number(digits ?? 0)}`
  return listPictures(m).find(p => p.name === name) ?? `${key}(${NAME[key]})の番号は 0〜${(count ?? 1) - 1} です。`
}

function nameList(m: Manifest): string {
  const moods = (Object.keys(m.counts) as Mood[]).map(k => `${k}_0〜${m.counts[k] - 1}(${NAME[k]})`)
  const specials = (Object.keys(SPECIAL_LABEL) as Special[]).map(k => `${k}(${NAME[k]})`)
  return `使える名前: ${[...moods, ...specials].join('、')}`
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

// Puts one picture in the panel for the person to look at. It stays until the
// next turn changes the mood.
async function showPicture($: EngineInterface, picture: Picture): Promise<void> {
  sleepTimer?.cancel()
  shown = undefined
  await update($, face, () => ({ picture: picture.file, label: picture.label, blink: picture.blink, isViewed: true }))
}

// The picture before or after the one in the panel, round the ends.
async function stepPicture($: EngineInterface, file: string, step: 1 | -1): Promise<void> {
  const list = listPictures(await getManifest($))
  const at = list.findIndex(p => p.file === file)
  const next = list[(at + step + list.length) % list.length]
  if (next !== undefined) await showPicture($, next)
}

async function loadThumb($: EngineInterface, m: Manifest, file: string): Promise<Uint32Array<ArrayBuffer>> {
  const hit = thumbs.get(file)
  if (hit !== undefined) return hit
  const words = thumbWords(await loadCells($, `${file}_${SMALLEST}`), (m.palette ?? []).map(c => Number.parseInt(c, 16)))
  thumbs.set(file, words)
  return words
}

// Blinks by repainting the mounted Raster (terminal only): closed for a moment,
// then open again, unless a redraw has put another picture there meanwhile.
async function blink($: EngineInterface): Promise<void> {
  const at = mounted
  if (at === undefined || !at.blink) return
  const closed = await loadCells($, `${at.picture}b_${at.width}`)
  const open = await loadCells($, `${at.picture}_${at.width}`)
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
      description: '詩織のアバターパネルを開く。all で全部の絵、絵の名前でその絵を表示。voice で声のオン・オフ',
      argumentHint: '[all | 絵の名前 (think_2 など) | voice [on|off]]',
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
    const asked = e.args.trim()
    const [sub, value] = asked.split(/\s+/)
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
    if (sub === 'all') {
      const gallery = await $.ui.open({ id: GALLERY, title: GALLERY_TITLE, placement: 'full', focus: true, closeOnEscape: true })
      if (!gallery.isPlaced) return { text: `絵の一覧はまだ表示できません(${gallery.reason})。` }
      return { text: `絵の一覧を開きました(${listPictures(await getManifest($)).length} 枚)。` }
    }
    const picture = asked === '' ? undefined : findPicture(await getManifest($), asked)
    if (typeof picture === 'string') return { text: picture }
    const opened = await openPane($)
    if (!opened.isPlaced) return { text: `アバターパネルはまだ表示できません(${opened.reason})。` }
    if (picture !== undefined) {
      await showPicture($, picture)
      return { text: `${picture.label} を表示しました。次のやり取りが始まると、いつもの表情に戻ります。` }
    }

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
    const { picture: name, label, blink, isViewed } = await read($, face)

    if (e.surface === 'terminal') {
      const { Box, Text, Button, Raster } = $.ui.resolve(e)
      // The pane's own body, not the whole terminal: a picture wider than the
      // body is clipped away. The label takes one row under the picture.
      const cols = e.props.bodyColumns ?? e.viewport?.columns ?? 50
      const rows = e.props.scroll?.bodyRows ?? e.viewport?.rows ?? 26
      const width = SIZES.find(w => w <= cols && w / 2 + 1 <= rows) ?? SMALLEST
      try {
        let picture = name
        let cells: string
        try {
          cells = await loadCells($, `${picture}_${width}`)
        } catch {
          picture = 'smile_0'
          cells = await loadCells($, `${picture}_${width}`)
        }
        mounted = { picture, width, blink: blink && picture === name }
        return (
          <Box flexDirection="column" alignItems="center">
            <Raster key="face" columns={width} rows={width / 2} cells={cells} />
            <Box gap={1}>
              {isViewed && <Button key="prev" onPress={() => stepPicture($, name, -1)}>前へ</Button>}
              <Text color="#D97757" bold>{label}</Text>
              {isViewed && <Button key="next" onPress={() => stepPicture($, name, 1)}>次へ</Button>}
            </Box>
          </Box>
        )
      } catch (err) {
        mounted = undefined
        return <Text color="#D97757">絵を読み込めませんでした: {String(err)}</Text>
      }
    }

    const { Box, Text, Button, Image } = $.ui.resolve(e)
    mounted = undefined
    let rgba = pictures.get(name)
    if (rgba === undefined) {
      const cells = await loadCells($, `${name}_${DESKTOP_SIZE}`)
      rgba = wordsToRgba(new Uint32Array(Uint8Array.fromBase64(cells).buffer), DESKTOP_SIZE, DESKTOP_SCALE)
      pictures.set(name, rgba)
    }
    const side = DESKTOP_SIZE * DESKTOP_SCALE
    return (
      <Box flexDirection="column" alignItems="center">
        <Image key="face" source={{ rgba, width: side, height: side }} columns={28} rows={14} alt={`詩織: ${label}`} />
        <Box gap={1} alignItems="center">
          {isViewed && <Button key="prev" onPress={() => stepPicture($, name, -1)}>前へ</Button>}
          <Text color="#D97757" weight="semibold">{label}</Text>
          {isViewed && <Button key="next" onPress={() => stepPicture($, name, 1)}>次へ</Button>}
        </Box>
      </Box>
    )
  })

  // Every picture, as many to a row as fit. A name under one is a button that
  // puts it in the panel at full size and closes the gallery.
  on('ui.render', { component: 'Pane', requestId: GALLERY }, async ($, e) => {
    const m = await getManifest($)
    const list = listPictures(m)
    const drawn = await Promise.all(list.map(p => loadThumb($, m, p.file)))
    const choose = async (picture: Picture) => {
      await showPicture($, picture)
      await $.ui.close({ id: GALLERY })
      await openPane($)
    }
    const title = `${GALLERY_TITLE}(${list.length} 枚)`
    const hint = '名前を押すとパネルに大きく表示'

    if (e.surface === 'terminal') {
      const { Box, Text, Button, Raster } = $.ui.resolve(e)
      const across = Math.min(SHEET_MAX.across, Math.max(1, Math.floor(e.props.bodyColumns / THUMB_STEP.columns)))
      const size = across * SHEET_MAX.down
      const starts = Array.from({ length: Math.ceil(list.length / size) }, (_, i) => i * size)
      return (
        <Box flexDirection="column">
          <Box gap={1}>
            <Text color="#D97757" bold>{title}</Text>
            <Button key="close" role="dismiss" onPress={() => $.ui.close({ id: GALLERY })}>閉じる</Button>
            <Text dimColor wrap="truncate">{hint}</Text>
          </Box>
          <Box flexDirection="column" overflowY="scroll">
            {starts.map(start => {
              const sheet = sheetCells(drawn.slice(start, start + size), across)
              return (
                <Box flexDirection="column" width={sheet.columns} height={sheet.rows} flexShrink={0}>
                  <Raster key={`sheet-${start}`} {...sheet} />
                  {list.slice(start, start + size).map((p, i) => (
                    <Box
                      position="absolute"
                      left={(i % across) * THUMB_STEP.columns}
                      top={Math.floor(i / across) * THUMB_STEP.rows + SMALLEST / 2}
                      width={SMALLEST}
                      justifyContent="center"
                    >
                      <Button key={`show-${p.file}`} plain onPress={() => choose(p)}>{p.label}</Button>
                    </Box>
                  ))}
                </Box>
              )
            })}
          </Box>
        </Box>
      )
    }

    const { Box, Text, Button, Image } = $.ui.resolve(e)
    const side = SMALLEST * THUMB_SCALE
    return (
      <Box flexDirection="column" gap={1}>
        <Text color="#D97757" weight="semibold">{title}</Text>
        <Text dimColor>{hint}</Text>
        <Box flexWrap="wrap" gap={1}>
          {list.map((p, i) => (
            <Box flexDirection="column" alignItems="center">
              <Image key={p.file} source={{ rgba: wordsToRgba(drawn[i] ?? new Uint32Array(), SMALLEST, THUMB_SCALE), width: side, height: side }} columns={16} rows={8} alt={p.label} />
              <Button key={`show-${p.file}`} plain onPress={() => choose(p)}>{p.label}</Button>
            </Box>
          ))}
        </Box>
      </Box>
    )
  })
}

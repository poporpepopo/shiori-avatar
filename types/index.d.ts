export type Mood =
  | 'smile' | 'laugh' | 'think' | 'surprised' | 'blush' | 'serious'
  | 'pout' | 'cry' | 'wink' | 'sleepy' | 'smug' | 'excited'
  | 'wave' | 'reading' | 'focus' | 'curious' | 'nervous' | 'relieved' | 'dizzy' | 'sad'

/** A rare picture that stands in for a mood now and then. */
export type Special = 'tea' | 'cat' | 'cookie' | 'flower' | 'stretch' | 'nap'

/** What the pane shows: the cells file stem and the line under it. */
export type Face = { picture: string; label: string }

declare module 'claude-code' {
  interface PluginState {
    'shiori-avatar': { face: Shaped<Face> }
  }
}

export type Mood =
  | 'smile' | 'laugh' | 'think' | 'surprised' | 'blush' | 'serious'
  | 'pout' | 'cry' | 'wink' | 'sleepy' | 'smug' | 'excited'
  | 'wave' | 'reading' | 'focus' | 'curious' | 'nervous' | 'relieved' | 'dizzy' | 'sad'

/** A rare picture that stands in for a mood now and then. */
export type Special = 'tea' | 'cat' | 'cookie' | 'flower' | 'stretch' | 'nap'

/**
 * What the pane shows: the cells file stem, the line under it, whether it has a blink frame,
 * and whether the person asked for it by name (then buttons step through the pictures).
 */
export type Face = { picture: string; label: string; blink: boolean; isViewed?: boolean }

declare module 'claude-code' {
  interface PluginState {
    'shiori-avatar': { face: Shaped<Face> }
  }
}

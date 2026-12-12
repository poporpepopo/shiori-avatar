export type Mood =
  | 'smile' | 'laugh' | 'think' | 'surprised' | 'blush' | 'serious'
  | 'pout' | 'cry' | 'wink' | 'sleepy' | 'smug' | 'excited'
  | 'wave' | 'reading' | 'focus' | 'curious' | 'nervous' | 'relieved' | 'dizzy' | 'sad'

declare module 'claude-code' {
  interface PluginState {
    'shiori-avatar': { mood: Shaped<Mood> }
  }
}

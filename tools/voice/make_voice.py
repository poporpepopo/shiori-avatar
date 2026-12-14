# Makes Shiori's voice lines with Irodori-TTS (https://github.com/Aratako/Irodori-TTS).
#
#   cd <Irodori-TTS>
#   uv run --no-sync python <this repo>/tools/voice/make_voice.py [--only FILE ...] [--deess DB]
#
# lines.json (next to this file) holds everything that makes the voice:
# - voice: the Voice caption, Style caption, text and seed that design her
#   voice. The result is kept as the reference recording (by default
#   ~/.claude/shiori-avatar/reference.wav) and made only when it is missing;
#   every line is then spoken in that voice.
# - lines: one WAV each, with the file stem the mod plays it under, the text
#   (delivery tags in [brackets]), the seed, and which of the candidates to keep.
# - deess_db: how far the sibilant bands are lowered where they stand out.
#
# Writes <out>/<file>.wav, by default ~/.claude/shiori-avatar/voice, where the
# mod looks for them. Generation is random: the same seed gives the same take
# on the same setup, but another GPU or version may give another.

import argparse
import json
import os
import sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile
from scipy.signal import istft, stft

HERE = Path(__file__).resolve().parent
HOME = Path.home() / '.claude' / 'shiori-avatar'

# The bands her sibilants peak in (measured on the voice), lowered only in the
# frames where they outweigh the voice body (200 Hz to 3.5 kHz).
SIBILANT_BANDS = [(3900, 4800), (5300, 7000), (8000, 9800)]
DEESS_RATIO = 3.0


def deess(x, sr, max_cut_db):
    if max_cut_db <= 0:
        return x
    f, _, z = stft(x, fs=sr, nperseg=1024, noverlap=768)
    power = np.abs(z) ** 2
    in_band = np.zeros_like(f, dtype=bool)
    weight = np.zeros_like(f)
    for lo, hi in SIBILANT_BANDS:
        in_band |= (f >= lo) & (f < hi)
        weight = np.maximum(weight, np.clip(np.minimum(f - lo + 300, hi + 300 - f) / 300, 0, 1))
    body = (f >= 200) & (f < 3500)
    over = 10 * np.log10(power[in_band].sum(axis=0) + 1e-12) - 10 * np.log10(power[body].sum(axis=0) + 1e-12)
    cut = np.clip(over * (1 - 1 / DEESS_RATIO), 0, max_cut_db)
    smooth = np.zeros_like(cut)
    for i, c in enumerate(cut):   # fast attack, slower release
        prev = smooth[i - 1] if i else 0.0
        smooth[i] = c if c > prev else prev * 0.7 + c * 0.3
    gain = 10 ** (-(weight[:, None] * smooth[None, :]) / 20)
    _, y = istft(z * gain, fs=sr, nperseg=1024, noverlap=768)
    return y[: len(x)]


def write_wav(path, audio, sr):
    pcm = np.clip(np.round(audio * 32768), -32768, 32767).astype(np.int16)
    wavfile.write(path, sr, pcm)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--irodori', default=os.getcwd(), help='the Irodori-TTS checkout (default: the current folder)')
    ap.add_argument('--lines', default=str(HERE / 'lines.json'))
    ap.add_argument('--out', default=str(HOME / 'voice'))
    ap.add_argument('--reference', default=str(HOME / 'reference.wav'))
    ap.add_argument('--only', nargs='*', help='file stems to make (default: all)')
    ap.add_argument('--deess', type=float, help='max sibilant cut in dB (default: deess_db in lines.json)')
    args = ap.parse_args()

    sys.path.insert(0, args.irodori)
    from irodori_tts.inference_runtime import (
        InferenceRuntime, RuntimeKey, SamplingRequest, download_hf_checkpoint, save_wav,
    )

    spec = json.loads(Path(args.lines).read_text(encoding='utf-8'))
    deess_db = spec.get('deess_db', 0) if args.deess is None else args.deess
    runtime = InferenceRuntime.from_key(
        RuntimeKey(checkpoint=download_hf_checkpoint(spec['model']), model_device='cuda'))

    reference = Path(args.reference)
    if not reference.exists():
        v = spec['voice']
        r = runtime.synthesize(SamplingRequest(
            text=v['text'], voice_caption=v['caption'], style_caption=v['style'], seed=v['seed']), log_fn=None)
        reference.parent.mkdir(parents=True, exist_ok=True)
        save_wav(reference, r.audio, r.sample_rate)
        print(f'reference: {reference}')

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for line in spec['lines']:
        if args.only and line['file'] not in args.only:
            continue
        r = runtime.synthesize(SamplingRequest(
            text=line['text'], ref_wav=str(reference), style_caption=spec['style'],
            cfg_scale_speaker=spec['speaker_scale'], num_candidates=spec['candidates'], seed=line['seed']), log_fn=None)
        audio = r.audios[line['take'] - 1].detach().cpu().float().numpy().reshape(-1)
        audio = deess(audio.astype(np.float64), r.sample_rate, deess_db)
        write_wav(out / f"{line['file']}.wav", audio, r.sample_rate)
        print(f"{line['file']:14s} {len(audio) / r.sample_rate:4.1f}s  {line['text']}", flush=True)


if __name__ == '__main__':
    main()

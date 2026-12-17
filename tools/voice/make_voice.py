# Makes Shiori's voice lines with a running VOICEVOX Engine
# (https://github.com/VOICEVOX/voicevox_engine).
#
#   python make_voice.py [--only FILE ...] [--speaker NAME] [--out DIR]
#
# lines.json (next to this file) holds everything that makes the voice:
# - speaker: the VOICEVOX character, as the engine's /speakers lists it, and
#   credit: the credit its terms ask for wherever the voice is used.
# - defaults: style, speed, pitch, intonation and volume for every line, and
#   optionally consonant (how much longer every consonant is said, for a
#   voice whose consonants come out too soft to make out) and pre / post (the
#   silence before and after, in seconds; the engine's own is 0.1).
# - lines: one WAV each, with the file stem the mod plays it under, the text,
#   and anything that differs from defaults. "phrases" ([[moras, accent], ...],
#   moras in katakana as the engine spells them, without punctuation; accent =
#   the last high mora, counted from 1) regroups the words and fixes accents
#   the engine's dictionary gets wrong. A third value makes that phrase
#   longer or shorter ([moras, accent, 0.7] says it in 70% of the time). The
#   script prints each line's accents (ヨロ↘シク: the pitch falls after ロ) to
#   check them against.
#
# Writes <out>/<file>.wav, by default ~/.claude/shiori-avatar/voice, where the
# mod looks for them. The engine is deterministic: the same lines give the
# same sound. Standard library only; the engine listens on 127.0.0.1:50021.

import argparse
import io
import json
import sys
import urllib.parse
import urllib.request
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
HOME = Path.home() / '.claude' / 'shiori-avatar'

# lines.json keys -> the audio query's fields
SCALES = {'speed': 'speedScale', 'pitch': 'pitchScale', 'intonation': 'intonationScale', 'volume': 'volumeScale',
          'pre': 'prePhonemeLength', 'post': 'postPhonemeLength'}


def post(api, path, params, body=None):
    url = api + path + '?' + urllib.parse.urlencode(params)
    data = json.dumps(body).encode() if body is not None else b''
    req = urllib.request.Request(url, data=data, method='POST', headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(req, timeout=300) as res:
        return res.read()


def rephrase(phrases, spec):
    """Regroups the query's moras into the phrases spec names, with its accents.

    A phrase that ends where one of the query's phrases ended keeps that
    phrase's pause (、。) and question rise."""
    moras, ends = [], {}
    for p in phrases:
        moras += p['moras']
        ends[len(moras)] = p
    out, i = [], 0
    for text, accent, *_ in spec:
        got, taken = '', []
        while got != text:
            if i >= len(moras) or not text.startswith(got + moras[i]['text']):
                found = moras[i]['text'] if i < len(moras) else 'the end'
                sys.exit(f'phrases do not match the moras: wanted {text}, have {got} then {found}')
            got += moras[i]['text']
            taken.append(moras[i])
            i += 1
        end = ends.get(i)
        out.append({'moras': taken, 'accent': accent,
                    'pause_mora': end['pause_mora'] if end else None,
                    'is_interrogative': end['is_interrogative'] if end else False})
    if i != len(moras):
        sys.exit('phrases leave moras over: ' + ''.join(m['text'] for m in moras[i:]))
    return out


def shape(phrase):
    texts = [m['text'] for m in phrase['moras']]
    a = phrase['accent']
    return ''.join(texts[:a]) + '↘' + ''.join(texts[a:])


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--lines', default=str(HERE / 'lines.json'))
    ap.add_argument('--speaker', help='another VOICEVOX character to try (default: speaker in lines.json); '
                                      'styles it lacks are said in its first style')
    ap.add_argument('--out', default=str(HOME / 'voice'))
    ap.add_argument('--only', nargs='*', help='file stems to make (default: all)')
    ap.add_argument('--api', default='http://127.0.0.1:50021')
    args = ap.parse_args()

    spec = json.loads(Path(args.lines).read_text(encoding='utf-8'))
    speaker = args.speaker or spec['speaker']
    with urllib.request.urlopen(args.api + '/speakers') as res:
        speakers = json.load(res)
    styles = {st['name']: st['id'] for s in speakers if s['name'] == speaker for st in s['styles']}
    if not styles:
        sys.exit(f'no speaker named {speaker}: ' + ', '.join(s['name'] for s in speakers))

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    for line in spec['lines']:
        if args.only and line['file'] not in args.only:
            continue
        opts = {**spec.get('defaults', {}), **line}
        if opts['style'] not in styles:
            if not args.speaker:
                sys.exit(f"{speaker} has no style {opts['style']}: " + ', '.join(styles))
            opts['style'] = next(iter(styles))   # trying another speaker: say it in its first style
        style = styles[opts['style']]
        query = json.loads(post(args.api, '/audio_query', {'text': line['text'], 'speaker': style}))
        for key, field in SCALES.items():
            if key in opts:
                query[field] = opts[key]
        if 'phrases' in line:
            # The engine says each mora at the pitch the query gives it, so the
            # new accents need their pitches and lengths worked out again.
            phrases = rephrase(query['accent_phrases'], line['phrases'])
            query['accent_phrases'] = json.loads(post(args.api, '/mora_data', {'speaker': style}, phrases))
        lengths = [p[2] if len(p) > 2 else 1.0 for p in line.get('phrases', [])]
        for n, p in enumerate(query['accent_phrases']):
            length = lengths[n] if n < len(lengths) else 1.0
            for m in p['moras']:
                m['vowel_length'] *= length
                if m['consonant_length']:
                    m['consonant_length'] *= opts.get('consonant', 1.0) * length
        audio = post(args.api, '/synthesis', {'speaker': style}, query)
        (out / f"{line['file']}.wav").write_bytes(audio)
        w = wave.open(io.BytesIO(audio))
        seconds = w.getnframes() / w.getframerate()
        accents = ' / '.join(shape(p) for p in query['accent_phrases'])
        print(f"{line['file']:14s} {seconds:4.1f}s  {opts['style']:6s} {line['text']}  {accents}", flush=True)


if __name__ == '__main__':
    main()

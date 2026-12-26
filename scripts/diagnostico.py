# Diagnóstico temporário: mostra o que o Whisper ouve no fim de alguns áudios, com probabilidade por palavra.
import json, sys
from faster_whisper import WhisperModel
frases = {f['audio']: f['frase'] for f in json.load(open('app/frases.json'))}
alvos = sys.argv[2:]
for modelo_nome in sys.argv[1].split(','):
    m = WhisperModel(modelo_nome, device='cpu', compute_type='int8')
    print(f'===== modelo {modelo_nome}')
    for nome, frase in frases.items():
        if not any(a in nome for a in alvos): continue
        segs, _ = m.transcribe('app/audios/' + nome, language='pt', beam_size=1, word_timestamps=True, condition_on_previous_text=False)
        palavras = [w for s in segs for w in s.words]
        fim = ' '.join(f'{w.word.strip()}[{w.start:.2f}-{w.end:.2f} p={w.probability:.2f}]' for w in palavras[-4:])
        print(f'{frase[-35:]!r:40} → {fim}')

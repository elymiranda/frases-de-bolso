# Diagnóstico temporário: o Whisper "completa" palavras que não foram ditas?
# Corta o fim de alguns áudios em 0, 0,3, 0,6 e 0,9 s antes do fim da fala e vê o que ele ouve.
import json, sys, subprocess, numpy
from faster_whisper import WhisperModel
def carregar(a):
    pcm = subprocess.run(['ffmpeg','-v','error','-i',a,'-f','s16le','-ac','1','-ar','16000','-'],capture_output=True,check=True).stdout
    return numpy.frombuffer(pcm, numpy.int16).astype(numpy.float32)/32768
frases = {f['audio']: f['frase'] for f in json.load(open('app/frases.json'))}
m = WhisperModel(sys.argv[1], device='cpu', compute_type='int8')
for nome, frase in frases.items():
    if not any(a in nome for a in sys.argv[2:]): continue
    x = carregar('app/audios/' + nome)
    fim = numpy.nonzero(numpy.abs(x) > 0.01)[0][-1]
    print(f'## {frase[-40:]}  (fala termina em {fim/16000:.2f}s)')
    for corte in (0, 0.3, 0.6, 0.9):
        y = numpy.concatenate([x[:fim - int(corte*16000)], numpy.zeros(8000, numpy.float32)])
        segs, _ = m.transcribe(y, language='pt', beam_size=1, word_timestamps=True, condition_on_previous_text=False)
        w = [w for s in segs for w in s.words][-3:]
        print(f'   cortando {corte:.1f}s → ' + ' '.join(f'{v.word.strip()}[{v.start:.2f}-{v.end:.2f} p={v.probability:.2f}]' for v in w))

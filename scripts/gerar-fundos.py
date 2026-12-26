#!/usr/bin/env python3
"""Gera os sons de fundo do app (chuva, mar, pássaros, música meditativa) por síntese.

Tudo é montado de forma "circular" (o fim emenda no começo), para o som repetir em loop sem
emenda audível. Saída: app/fundos/<nome>.ogg (Opus) e .mp3 (para aparelhos sem Opus).
Uso: python3 scripts/gerar-fundos.py
"""
import os
import subprocess
import numpy as np

SR = 32000
DUR = 180  # segundos por loop
N = SR * DUR
t = np.arange(N) / SR
rng = np.random.default_rng(7)
PASTA = os.path.join(os.path.dirname(__file__), '..', 'app', 'fundos')


def ruido(ganho):
    """Ruído branco filtrado no domínio da frequência (circular: emenda perfeita)."""
    f = np.fft.rfftfreq(N, 1 / SR)
    espectro = np.fft.rfft(rng.standard_normal(N)) * ganho(np.maximum(f, 1.0))
    x = np.fft.irfft(espectro, N)
    return x / (np.std(x) + 1e-12)


def conv_circular(x, ir):
    h = np.zeros(N)
    h[:len(ir)] = ir
    return np.fft.irfft(np.fft.rfft(x) * np.fft.rfft(h), N)


def reverb(x, segundos, molhado):
    n = int(SR * segundos)
    ir = rng.standard_normal(n) * np.exp(-np.arange(n) / (SR * segundos / 5))
    ir /= np.sqrt(np.sum(ir ** 2))
    return (1 - molhado) * x + molhado * conv_circular(x, ir)


def colocar(destino, som, pos):
    """Soma `som` em `destino` a partir de `pos`, dando a volta no fim (loop)."""
    idx = (pos + np.arange(len(som))) % N
    np.add.at(destino, idx, som)


def periodico(ciclos, fase=0.0):
    """Senoide com número inteiro de ciclos no loop (repete sem emenda)."""
    return np.sin(2 * np.pi * ciclos * t / DUR + fase)


def passa_faixa(baixo, alto, ordem=2):
    return lambda f: (f / baixo) ** ordem / (1 + (f / baixo) ** ordem) / (1 + (f / alto) ** ordem)


def tom(freqs, sr=SR):
    """Oscilador com frequência variável (array em Hz)."""
    return np.sin(2 * np.pi * np.cumsum(freqs) / sr)


def envelope(n, ataque, soltura):
    e = np.ones(n)
    a, s = max(1, int(ataque * SR)), max(1, int(soltura * SR))
    e[:a] = np.linspace(0, 1, a) ** 2
    e[-s:] *= np.linspace(1, 0, s) ** 2
    return e


def normalizar(x, rms_db):
    x = x - np.mean(x)
    x *= 10 ** (rms_db / 20) / (np.sqrt(np.mean(x ** 2)) + 1e-12)
    pico = np.max(np.abs(x))
    if pico > 0.95:  # limitador suave
        x = np.tanh(x / 0.95) * 0.95
    return x


# ---------- Chuva ----------
def chuva():
    base = ruido(lambda f: passa_faixa(500, 7000)(f) / f ** 0.15)
    ronco = ruido(lambda f: 1 / f / (1 + (f / 250) ** 2)) * 0.35
    intensidade = 1 + 0.12 * periodico(3, 1.0) + 0.08 * periodico(7, 2.0) + 0.05 * periodico(17)
    x = base * intensidade + ronco
    gotas = np.zeros(N)
    for _ in range(int(22 * DUR)):  # gotas batendo
        dur = rng.uniform(0.008, 0.035)
        n = int(dur * SR)
        f0 = rng.uniform(1800, 6500)
        som = tom(np.full(n, f0) * np.linspace(1, 0.85, n)) * np.exp(-np.arange(n) / (n / 4))
        colocar(gotas, som * rng.lognormal(-1.2, 0.6), rng.integers(N))
    for _ in range(int(2.5 * DUR)):  # pingos mais graves (calha, folhas)
        n = int(rng.uniform(0.05, 0.12) * SR)
        som = tom(np.full(n, rng.uniform(700, 1600))) * np.exp(-np.arange(n) / (n / 5))
        colocar(gotas, som * rng.lognormal(-1.0, 0.5), rng.integers(N))
    x = x + 0.6 * gotas / (np.std(gotas) + 1e-12)
    return normalizar(reverb(x, 1.2, 0.25), -22)


# ---------- Mar ----------
def mar():
    grave = ruido(lambda f: 1 / f / (1 + (f / 900) ** 2))
    espuma = ruido(passa_faixa(1200, 9000))
    onda = np.zeros(N)
    n_ondas = DUR // 11
    centros = (np.arange(n_ondas) * DUR / n_ondas + rng.uniform(-2, 2, n_ondas)) * SR
    for c in centros:
        subida, descida = rng.uniform(2.5, 4.0), rng.uniform(5.0, 8.0)
        tt = np.arange(int((subida + descida) * SR)) / SR
        env = np.where(tt < subida, np.sin(np.pi / 2 * tt / subida) ** 2,
                       np.exp(-(tt - subida) / (descida / 3)))
        colocar(onda, env * rng.uniform(0.6, 1.0), int(c - subida * SR))
    onda = onda / onda.max()
    crista = np.roll(onda, int(0.4 * SR)) ** 2.5
    x = grave * (0.3 + 0.7 * onda) + 0.55 * espuma * (0.08 + crista)
    return normalizar(reverb(x, 1.5, 0.2), -22)


# ---------- Pássaros ----------
def chamado_assobio(base):
    partes = []
    for _ in range(2):
        n = int(rng.uniform(0.10, 0.16) * SR)
        partes += [tom(np.linspace(base, base * 1.35, n)) * envelope(n, 0.01, 0.03), np.zeros(int(0.08 * SR))]
    return np.concatenate(partes)


def chamado_trinado(base):
    partes = []
    for _ in range(rng.integers(8, 16)):
        n = int(0.028 * SR)
        partes += [tom(np.linspace(base * 1.1, base * 0.9, n)) * envelope(n, 0.003, 0.008), np.zeros(int(0.025 * SR))]
    return np.concatenate(partes)


def chamado_descendo(base):
    partes = []
    for k in range(5):
        n = int(0.07 * SR)
        f = base * (1.6 - 0.12 * k)
        partes += [tom(np.linspace(f, f * 0.95, n)) * envelope(n, 0.005, 0.02), np.zeros(int(0.04 * SR))]
    return np.concatenate(partes)


def chamado_melodia(base):
    escala = base * np.array([1, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 2])
    partes = []
    for _ in range(rng.integers(3, 7)):
        n = int(rng.uniform(0.14, 0.26) * SR)
        f = rng.choice(escala) * (1 + 0.01 * np.sin(2 * np.pi * 7 * np.arange(n) / SR))
        partes += [tom(f) * envelope(n, 0.015, 0.05), np.zeros(int(rng.uniform(0.03, 0.12) * SR))]
    return np.concatenate(partes)


def passaros():
    vento = ruido(lambda f: 1 / f / (1 + (f / 400) ** 2)) * (0.7 + 0.3 * periodico(5))
    folhas = ruido(passa_faixa(2500, 7000)) * (0.5 + 0.5 * periodico(9, 1.3) ** 2)
    cantos = np.zeros(N)
    especies = [(chamado_assobio, 2600), (chamado_trinado, 4300), (chamado_descendo, 3000),
                (chamado_melodia, 2200), (chamado_melodia, 2900), (chamado_assobio, 3300)]
    for _ in range(int(0.55 * DUR)):
        func, base = especies[rng.integers(len(especies))]
        som = func(base * rng.uniform(0.97, 1.03))
        som = som + 0.12 * np.sin(2 * np.arcsin(np.clip(som, -1, 1)))  # leve harmônico
        colocar(cantos, som * rng.uniform(0.25, 1.0), rng.integers(N))
    x = 0.25 * vento + 0.06 * folhas + 1.0 * reverb(cantos, 0.8, 0.3)
    return normalizar(x, -25)


# ---------- Música meditativa ----------
def nota(nome_oitava):
    nomes = {'C': -9, 'D': -7, 'E': -5, 'F': -4, 'F#': -3, 'G': -2, 'A': 0, 'B': 2}
    nome, oitava = nome_oitava[:-1], int(nome_oitava[-1])
    return 440 * 2 ** ((nomes[nome] + 12 * (oitava - 4)) / 12)


def voz_pad(freq):
    x = np.zeros(N)
    for det in (-0.0018, 0.0, 0.0021):
        for h, a in ((1, 1.0), (2, 0.25), (3, 0.08)):
            x += a * np.sin(2 * np.pi * freq * (1 + det) * h * t + rng.uniform(0, 6.28))
    return x


def musica():
    drone = (voz_pad(nota('D2')) + 0.7 * voz_pad(nota('A2'))) * (0.8 + 0.2 * periodico(6))
    acordes = [['D3', 'F#3', 'A3', 'E4'], ['B2', 'D3', 'F#3', 'A3'],
               ['G2', 'B2', 'D3', 'F#3'], ['E3', 'G3', 'B3', 'F#4']]
    tempo_acorde = DUR / 12  # 4 acordes, 3 voltas
    pads = np.zeros(N)
    vozes = {n: voz_pad(nota(n)) for a in acordes for n in a}
    for k in range(12):
        env = np.zeros(N)
        janela = np.sin(np.linspace(0, np.pi, int(tempo_acorde * 1.6 * SR))) ** 2
        colocar(env, janela, int((k * tempo_acorde - tempo_acorde * 0.3) * SR) % N)
        for n in acordes[k % 4]:
            pads += env * vozes[n]
    sinos = np.zeros(N)
    escala = [nota(n) for n in ('D5', 'E5', 'F#5', 'A5', 'B5', 'D6', 'A4', 'B4')]
    pos = 0.0
    while pos < DUR:
        pos += rng.uniform(3.0, 7.5)
        n = int(5 * SR)
        tt = np.arange(n) / SR
        f = rng.choice(escala)
        som = (np.sin(2 * np.pi * f * tt) + 0.2 * np.sin(2 * np.pi * f * 2.76 * tt) * np.exp(-tt / 0.4))
        som *= np.exp(-tt / 1.4) * envelope(n, 0.004, 0.2)
        colocar(sinos, som * rng.uniform(0.4, 1.0), int(pos * SR) % N)
    x = 0.5 * drone / np.std(drone) + 0.7 * pads / np.std(pads) + 0.45 * sinos / (np.std(sinos) + 1e-12)
    return normalizar(reverb(x, 4.0, 0.45), -24)


def salvar(nome, x):
    os.makedirs(PASTA, exist_ok=True)
    pcm = (np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes()
    base = os.path.join(PASTA, nome)
    entrada = ['-f', 's16le', '-ar', str(SR), '-ac', '1', '-i', '-']
    subprocess.run(['ffmpeg', '-y', '-v', 'error', *entrada, '-c:a', 'libopus', '-b:a', '40k', base + '.ogg'], input=pcm, check=True)
    subprocess.run(['ffmpeg', '-y', '-v', 'error', *entrada, '-c:a', 'libmp3lame', '-b:a', '48k', base + '.mp3'], input=pcm, check=True)
    emenda = abs(float(x[0]) - float(x[-1]))
    print(f'{nome}: pico {np.max(np.abs(x)):.2f}, salto na emenda {emenda:.4f}')


if __name__ == '__main__':
    for nome, gerar in (('chuva', chuva), ('mar', mar), ('passaros', passaros), ('musica', musica)):
        salvar(nome, gerar())

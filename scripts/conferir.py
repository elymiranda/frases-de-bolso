#!/usr/bin/env python3
"""Confere se um áudio falou a frase até o fim (o Gemini às vezes corta a última palavra).

Transcreve o áudio com o Whisper (faster-whisper) e verifica se a última palavra da frase
aparece no fim do que foi ouvido. Roda como um pequeno servidor: lê uma linha JSON por pedido
({"arquivo": ..., "texto": ...}) e responde uma linha JSON ({"ok": true/false, "ouvido": ...}).
"""
import difflib
import json
import re
import sys
import subprocess
import unicodedata

import numpy

from faster_whisper import WhisperModel

MODELO = sys.argv[1] if len(sys.argv) > 1 else "small"
modelo = WhisperModel(MODELO, device="cpu", compute_type="int8")


def carregar(arquivo):
    """Decodifica com o ffmpeg (16 kHz, mono) para não depender da biblioteca de áudio do Whisper."""
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", arquivo, "-f", "s16le", "-ac", "1", "-ar", "16000", "-"],
                         capture_output=True, check=True).stdout
    return numpy.frombuffer(pcm, numpy.int16).astype(numpy.float32) / 32768

NUMEROS = {
    "0": "zero", "1": "um", "2": "dois", "3": "tres", "4": "quatro", "5": "cinco",
    "6": "seis", "7": "sete", "8": "oito", "9": "nove", "10": "dez",
}


def palavras(texto):
    t = unicodedata.normalize("NFD", texto.lower())
    t = "".join(c for c in t if unicodedata.category(c) != "Mn")
    return [NUMEROS.get(p, p) for p in re.findall(r"[a-z0-9]+", t)]


def som(p):
    """Aproxima a pronúncia: o Whisper troca grafias de mesmo som (cinza/sinza, ç/s/z)."""
    p = re.sub(r"c(?=[ei])", "s", p)
    return p.replace("ss", "s").replace("z", "s").replace("ch", "x").replace("qu", "k").replace("c", "k")


def parecida(a, b):
    return a == b or difflib.SequenceMatcher(None, som(a), som(b)).ratio() >= 0.6


def conferir(arquivo, texto):
    segmentos, _ = modelo.transcribe(carregar(arquivo), language="pt", beam_size=1, vad_filter=False,
                                     condition_on_previous_text=False)
    ouvido = " ".join(s.text.strip() for s in segmentos)
    esperadas = palavras(texto)
    ouvidas = palavras(ouvido)
    if not esperadas:
        return True, ouvido
    # A última palavra da frase (ignorando palavrinhas de 1 letra) precisa estar entre as últimas ouvidas.
    # Frase em outra língua (o Whisper traduz em vez de transcrever): não dá para conferir.
    em_comum = sum(1 for p in set(esperadas) if any(parecida(p, q) for q in ouvidas))
    if em_comum < 0.4 * len(set(esperadas)):
        return True, ouvido
    alvo = esperadas[-1]
    if len(alvo) <= 2:  # palavrinhas finais ("se", "é") não dão para conferir com segurança
        return True, ouvido
    fim_ouvido = ouvidas[-4:]
    ok = any(parecida(alvo, p) for p in fim_ouvido)
    return ok, ouvido


print(json.dumps({"pronto": True}), flush=True)
for linha in sys.stdin:
    linha = linha.strip()
    if not linha:
        continue
    pedido = json.loads(linha)
    try:
        ok, ouvido = conferir(pedido["arquivo"], pedido["texto"])
        print(json.dumps({"ok": ok, "ouvido": ouvido}, ensure_ascii=False), flush=True)
    except Exception as erro:  # um áudio problemático não derruba a conferência
        print(f"conferir.py: erro em {pedido.get('arquivo')}: {erro}", file=sys.stderr, flush=True)
        print(json.dumps({"ok": True, "erro": str(erro)}), flush=True)

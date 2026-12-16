"""
A minimal local Piper voice server for the JARVIS bridge (see piper.mjs).

    python piper_server.py --port 5911 --voice nl=/path/nl_BE-nathalie-medium.onnx \
                                       --voice en=/path/en_GB-jenny_dioco-medium.onnx

GET  /health            -> {"voices": ["nl", "en"]}
POST /speak {text,lang} -> audio/wav

Loads every voice once at startup and binds 127.0.0.1 only. Standard library
apart from Piper itself, so the bridge does not depend on Piper's own HTTP
server, whose routes have changed between releases.
"""

import argparse
import io
import json
import sys
import threading
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    from piper_tts import PiperVoice, SynthesisConfig
except ImportError:  # Piper before 1.9 named its package `piper`
    from piper import PiperVoice, SynthesisConfig

MAX_TEXT = 4000

parser = argparse.ArgumentParser()
parser.add_argument("--port", type=int, required=True)
parser.add_argument("--voice", action="append", default=[], help="lang=path/to/model.onnx")
parser.add_argument("--length-scale", type=float, default=None, help="> 1 speaks slower")
args = parser.parse_args()

voices = {}
for spec in args.voice:
    lang, _, model = spec.partition("=")
    voices[lang] = PiperVoice.load(model)
    print(f"loaded {lang}: {model.replace(chr(92), '/').rsplit('/', 1)[-1]}", flush=True)
if not voices:
    sys.exit("no voices given")

# ONNX sessions can run concurrently, but one sentence at a time is plenty for
# one listener and keeps memory flat.
lock = threading.Lock()
config = SynthesisConfig(length_scale=args.length_scale)


def pick(lang):
    if lang in voices:
        return voices[lang]
    return next(iter(voices.values()))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):  # the bridge logs what matters
        pass

    def reply(self, status, body, kind="text/plain; charset=utf-8"):
        self.send_response(status)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            return self.reply(200, json.dumps({"voices": list(voices)}).encode(), "application/json")
        self.reply(404, b"not found")

    def do_POST(self):
        if self.path != "/speak":
            return self.reply(404, b"not found")
        try:
            length = int(self.headers.get("content-length") or 0)
            if length > 64 * 1024:
                return self.reply(413, b"body too large")
            data = json.loads(self.rfile.read(length) or b"{}")
            text = str(data.get("text") or "").strip()
            if not text:
                return self.reply(400, b"no text")
            # Refuse rather than cut: half a sentence played back with a 200
            # gives the page no reason to fall back to a voice that reads it all.
            if len(text) > MAX_TEXT:
                return self.reply(413, b"text too long")
            buf = io.BytesIO()
            with lock, wave.open(buf, "wb") as wav:
                pick(str(data.get("lang") or "")).synthesize_wav(text, wav, syn_config=config)
            self.reply(200, buf.getvalue(), "audio/wav")
        except Exception as err:  # one bad sentence must not stop the server
            self.reply(500, str(err).encode())


def leave_with_parent():
    # The bridge holds our stdin open. When it goes — even killed outright,
    # which on Windows takes no children with it — the pipe closes and so do we.
    try:
        while sys.stdin.buffer.read(1024):
            pass
    finally:
        server.shutdown()


server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
threading.Thread(target=leave_with_parent, daemon=True).start()
print(f"listening on 127.0.0.1:{args.port}", flush=True)
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass

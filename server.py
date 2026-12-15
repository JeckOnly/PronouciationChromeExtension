"""Loopback-only adapter around Pronunciada's HTTP handler."""
import os
import sys
from pathlib import Path
from http.server import ThreadingHTTPServer
from urllib.parse import urlsplit

os.environ.setdefault("PRONUNCIADA_CACHE", str(Path(__file__).parent / ".cache" / "pronunciada"))

from pronunciada.server import App, make_handler


class PracticeApp(App):
    def native(self, body, ctype, query):
        result = super().native(body, ctype, query)
        words = result["words"]
        # The panel posts a raw WAV. Keep the existing scoring API for other clients.
        if ctype.partition(";")[0].strip().lower() != "audio/wav" or all(w["omitted"] for w in words):
            return result
        try:
            # Share the upstream scorer and its inference lock across panel windows.
            with self._lock:
                timing = self.scorer(result["lang"]).timings(body, result["text"])
        except Exception as error:
            # A failed alignment should never discard a valid score or log the sentence.
            print(f"单词切片不可用 ({type(error).__name__})", file=sys.stderr)
            return result
        if not timing.fits or [w.text for w in timing.words] != [w["text"] for w in words]:
            return result
        for word, span in zip(words, timing.words):
            if span.found and not word["omitted"]:
                word.update(clip_start=span.clip_start, clip_end=span.clip_end, clip_words=span.clip_words)
        return result


def allowed_origin(origin):
    if not origin:
        return True
    parsed = urlsplit(origin)
    return (parsed.scheme == "chrome-extension" and len(parsed.netloc) == 32
            or origin == "http://127.0.0.1:4173")


def make_local_handler(app):
    class Handler(make_handler(app)):
        def end_headers(self):
            origin = self.headers.get("Origin")
            if origin and allowed_origin(origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            super().end_headers()

        def do_OPTIONS(self):
            if not allowed_origin(self.headers.get("Origin")):
                self.send_error(403)
                return
            self.send_response(204)
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Pronunciada-Client")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.end_headers()

        def do_POST(self):
            if (self.headers.get("Host") != "127.0.0.1:8765"
                    or not allowed_origin(self.headers.get("Origin"))
                    or self.headers.get("X-Pronunciada-Client") != "1"):
                self.send_error(403)
                self.close_connection = True
                return
            super().do_POST()

        def log_message(self, format, *args):
            # Avoid writing the reference sentence from the query string to disk.
            pass

    return Handler


def load_app():
    app = PracticeApp(max_bytes=4_000_000, threads=4)
    print("正在加载英文评分模型，首次运行会下载约 52 MB…", flush=True)
    app.scorer("en")
    return app


def make_server(app, use_launchd):
    address = ("127.0.0.1", 8765)
    handler = make_local_handler(app)
    if not use_launchd:
        return ThreadingHTTPServer(address, handler)

    from macos_autostart import launchd_listener

    listener = launchd_listener()
    server = ThreadingHTTPServer(address, handler, bind_and_activate=False)
    server.socket.close()
    server.socket = listener
    server.server_name, server.server_port = listener.getsockname()
    return server


if __name__ == "__main__":
    server = make_server(load_app(), sys.argv[1:] == ["--launchd"])
    print("Pronunciada 评分服务就绪 http://127.0.0.1:8765 · 按 Ctrl+C 停止", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

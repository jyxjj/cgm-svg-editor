"""Local CGM parse service for the illustration editor."""

from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from cgm_parse import parse_cgm

HOST = "127.0.0.1"
PORT = 8765


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        print("[cgm-backend]", fmt % args)

    def _send(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self) -> None:
        if self.path.split("?", 1)[0] == "/api/health":
            self._send(200, {"ok": True, "service": "cgm-python-backend"})
            return
        self._send(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.path.split("?", 1)[0] != "/api/cgm/parse":
            self._send(404, {"error": "not found"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        data = self.rfile.read(length)
        try:
            doc = parse_cgm(data)
        except Exception as exc:  # noqa: BLE001
            self._send(400, {"error": str(exc)})
            return
        self._send(200, doc)


def main() -> None:
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"CGM Python backend http://{HOST}:{PORT}")
    server.serve_forever()


if __name__ == "__main__":
    main()

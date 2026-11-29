#!/usr/bin/env python3
"""ChinaCiv 本地静态服务器（零 Node 依赖，双击即玩链路的开发态）。

用途：
  python3 tools/serve.py            # 起在 http://localhost:8137
  python3 tools/serve.py 9000       # 指定端口

零依赖：只用 Python 标准库。带正确 Content-Type（ES module 需要 text/javascript）。
"""
import http.server
import socketserver
import sys
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8137

CT = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".geojson": "application/json; charset=utf-8",
    ".bin": "application/octet-stream",
}


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, **CT}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        sys.stderr.write("[serve] %s\n" % (fmt % args))


class TS(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


if __name__ == "__main__":
    with TS(("127.0.0.1", PORT), Handler) as httpd:
        url = f"http://localhost:{PORT}/src/index.html"
        print(f"ChinaCiv dev server: {url}   (Ctrl+C 退出)")
        print(f"六边形原型:          http://localhost:{PORT}/src/hex-prototype.html")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass

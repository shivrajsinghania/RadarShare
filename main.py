"""
RadarShare Local Test Server
Run this file in VS Code (or via `python main.py`) to open and test RadarShare.
"""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket
import threading
import webbrowser

ROOT_DIR = Path(__file__).resolve().parent
DEFAULT_PORT = 8080


class RadarShareHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
        ".svg": "image/svg+xml",
        ".json": "application/json; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
    }

    def end_headers(self):
        # Prevent stale caching while developing and testing locally
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.send_header("Service-Worker-Allowed", "/")
        super().end_headers()


def find_free_port(start_port: int) -> int:
    port = start_port
    while port < start_port + 50:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            if sock.connect_ex(("127.0.0.1", port)) != 0:
                return port
        port += 1
    return 0


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.connect(("8.8.8.8", 80))
            return sock.getsockname()[0]
    except OSError:
        return "127.0.0.1"


def main():
    port = find_free_port(DEFAULT_PORT)
    handler = partial(RadarShareHandler, directory=str(ROOT_DIR))
    server = ThreadingHTTPServer(("0.0.0.0", port), handler)
    actual_port = server.server_address[1]

    local_url = f"http://localhost:{actual_port}"
    lan_url = f"http://{get_lan_ip()}:{actual_port}"

    print("=" * 52)
    print("  RadarShare is running!")
    print(f"  PC Browser : {local_url}")
    print(f"  Same Wi-Fi : {lan_url}")
    print("  Press Ctrl+C to stop.")
    print("=" * 52)

    threading.Timer(0.4, lambda: webbrowser.open(local_url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping RadarShare server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

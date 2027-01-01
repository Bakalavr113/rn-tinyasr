# Stands in for the server of the models. Writes `archives` ("name sha256 size" a line) and then `port`.
#   /ok/x     the archive x.gz               /half/x   half of it, then the connection drops
#   /held/x   half of it, the rest after /go /encoded/x with Content-Encoding: gzip, as some CDNs label archives
#   /moved/x  a redirect to /ok/x            /count    how many archives were asked for
import gzip, hashlib, os, random, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

go, lock, count = threading.Event(), threading.Lock(), 0
random.seed(1)
plain = random.randbytes(300_000) + bytes(300_000)
# `text` is no gzip file, `cut` ends early, `big` unpacks to one byte more than 128 MiB.
archives = {'model': gzip.compress(plain), 'big': gzip.compress(bytes(128 * 1024 * 1024 + 1), 1),
            'text': b'not an archive', 'cut': gzip.compress(plain)[:-9]}
with open('plain', 'wb') as f: f.write(plain)
with open('archives', 'w') as f:
    for name, data in archives.items(): f.write(f'{name} {hashlib.sha256(data).hexdigest()} {len(data)}\n')

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def reply(self, body, **headers):
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        for name, value in headers.items(): self.send_header(name.replace('_', '-'), value)
        self.end_headers()
    def do_GET(self):
        global count
        _, kind, *name = self.path.split('/')
        if kind in ('count', 'go', 'hold'):
            if kind == 'go': go.set()
            if kind == 'hold': go.clear()
            body = str(count).encode()
            self.reply(body)
            self.wfile.write(body)
            return
        if kind != 'moved':
            with lock: count += 1
        body = archives.get(name[0] if name else '')
        if kind == 'moved':
            self.send_response(302)
            self.send_header('Location', '/ok/' + name[0])
            self.send_header('Content-Length', '0')
            self.end_headers()
        elif kind not in ('ok', 'half', 'held', 'encoded') or body is None:
            self.send_error(404)
        else:
            self.reply(body, **({'Content_Encoding': 'gzip'} if kind == 'encoded' else {}))
            half = len(body) // 2
            try:
                self.wfile.write(body[:half])
                self.wfile.flush()
                if kind == 'half':
                    self.close_connection = True
                    return
                if kind == 'held' and not go.wait(8): return
                self.wfile.write(body[half:])
            except OSError: pass  # the client has gone

server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
server.daemon_threads = True
with open('port.new', 'w') as f: f.write(str(server.server_port))
os.rename('port.new', 'port')
server.serve_forever()

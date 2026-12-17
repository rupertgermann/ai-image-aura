#!/usr/bin/env python3
"""Origin allowlist for older local servers and the launcher smoke checks."""

import argparse
import base64
import http.client
import ipaddress
import json
import os
import re
import secrets
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


MAX_BODY = 512 * 1024 * 1024
HOP_HEADERS = {
    'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
    'te', 'trailer', 'transfer-encoding', 'upgrade',
}
PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'


def browser_origins(value):
    result = []
    for origin in filter(None, map(str.strip, value.split(','))):
        url = urllib.parse.urlsplit(origin)
        if url.scheme not in ('http', 'https') or not url.netloc or url.path or url.query or url.fragment or url.username:
            raise argparse.ArgumentTypeError(f'Use a complete browser origin such as http://localhost:5173, got {origin!r}')
        result.append(origin)
    return result


def host_literal(host):
    return f'[{host}]' if ':' in host else host


def unused_port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def model_ports(count, avoid):
    # Keep llama-swap's consecutive model ports below the usual ephemeral port range.
    for _ in range(50):
        first = 20000 + secrets.randbelow(10000 - count)
        ports = range(first, first + count)
        if avoid in ports:
            continue
        try:
            with ExitStack() as stack:
                for port in ports:
                    sock = stack.enter_context(socket.socket())
                    sock.bind(('127.0.0.1', port))
            return first
        except OSError:
            continue
    raise ValueError('Could not allocate private llama-swap model ports')


class RequestBody:
    def __init__(self, stream, length):
        self.stream = stream
        self.remaining = length

    def read(self, length):
        part = self.stream.read(min(length, self.remaining))
        self.remaining -= len(part)
        return part


class LoopbackServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, args, upstream_port):
        self.args = args
        self.upstream_port = upstream_port
        self.model = {**json.loads(args.metadata), 'routing': 'direct'} if args.model else None
        if ':' in args.host:
            self.address_family = socket.AF_INET6
        super().__init__((args.host, args.port), LocalRequest)


class LocalRequest(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        if len(args) > 1 and str(args[1]).startswith(('4', '5')):
            super().log_message(fmt, *args)

    def send_cors(self, origin):
        if origin:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
            if self.headers.get('Access-Control-Request-Private-Network') == 'true':
                self.send_header('Access-Control-Allow-Private-Network', 'true')

    def is_allowed(self, origin):
        host = self.server.args.host
        local_ip = self.connection.getsockname()[0]
        port = self.server.server_port
        allowed_hosts = {f'{host_literal(local_ip)}:{port}', f'{host_literal(host)}:{port}'}
        if ipaddress.ip_address(local_ip).is_loopback:
            allowed_hosts.add(f'localhost:{port}')
        authority = self.headers.get('Host', '').lower()
        return (
            authority in allowed_hosts
            and len(self.headers.get_all('Origin') or []) <= 1
            and (origin in self.server.args.origins or origin == f'http://{authority}'
                 if origin else self.headers.get('Sec-Fetch-Site') != 'cross-site')
        )

    def forward(self):
        origin = self.headers.get('Origin')
        if not self.is_allowed(origin):
            self.send_error(403, 'Host or browser origin is not allowed')
            return
        if self.command == 'OPTIONS':
            self.send_response(204)
            self.send_cors(origin)
            self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'content-type, authorization')
            self.end_headers()
            return
        if not self.path.startswith('/') or self.headers.get('Transfer-Encoding'):
            self.send_error(400, 'Expected a local path and Content-Length')
            return
        try:
            lengths = self.headers.get_all('Content-Length') or ['0']
            length = int(lengths[0])
            if len(lengths) != 1 or length < 0:
                raise ValueError()
        except ValueError:
            self.send_error(400, 'Invalid Content-Length')
            return
        if length > MAX_BODY:
            self.send_error(413, 'Image request exceeds 512 MiB')
            return
        connection_headers = set(self.headers.get('Connection', '').lower().replace(' ', '').split(','))
        headers = {
            name: value for name, value in self.headers.items()
            if name.lower() not in HOP_HEADERS | connection_headers | {'host', 'origin'}
            and not name.lower().startswith(('sec-fetch-', 'access-control-'))
        }
        upstream = http.client.HTTPConnection('127.0.0.1', self.server.upstream_port, timeout=3600)
        try:
            for attempt in range(3):
                try:
                    upstream.connect()
                    break
                except (ConnectionRefusedError, PermissionError):
                    if attempt == 2:
                        raise
                    time.sleep(0.2)
            upstream.request(self.command, self.path, RequestBody(self.rfile, length) if length else None, headers)
            response = upstream.getresponse()
        except (OSError, http.client.HTTPException) as error:
            upstream.close()
            print(f'Local image backend connection: {error}', file=sys.stderr, flush=True)
            self.send_response(502)
            self.send_cors(origin)
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(b'{"error":"The local image backend is still starting or has exited"}')
            return
        try:
            if self.server.model and self.command == 'GET' and self.path == '/v1/models' and response.status == 200:
                item = {'id': self.server.args.model, 'object': 'model', 'owned_by': 'local',
                        'meta': {'llamaswap': {'aura_model': self.server.model}}}
                data = json.dumps({'object': 'list', 'data': [item]}).encode()
                self.send_response(200)
                self.send_cors(origin)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            self.send_response(response.status)
            self.send_cors(origin)
            skip = HOP_HEADERS | {'server', 'date'} | set(response.getheader('Connection', '').lower().replace(' ', '').split(','))
            for name, value in response.getheaders():
                if name.lower() not in skip and not name.lower().startswith('access-control-'):
                    if name.lower() == 'location' and (not value.startswith('/') or value.startswith('//') or '\\' in value):
                        continue
                    self.send_header(name, value)
            self.end_headers()
            if self.command != 'HEAD':
                shutil.copyfileobj(response, self.wfile, length=64 * 1024)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            upstream.close()

    do_GET = do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = forward


def stop_process(process):
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()


def serve(args):
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if '{port}' not in ' '.join(command):
        raise ValueError('The backend command requires a {port} argument')
    port = unused_port()
    command = [part.replace('{port}', str(port)) for part in command]
    with LoopbackServer(args, port) as server:
        with subprocess.Popen(command, start_new_session=True) as process:
            def stop(*_):
                raise KeyboardInterrupt
            signal.signal(signal.SIGTERM, stop)
            server.timeout = 0.25
            try:
                while process.poll() is None:
                    server.handle_request()
                return process.returncode
            except KeyboardInterrupt:
                return 0
            finally:
                stop_process(process)


class LocalRedirectsOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(req.full_url)[:2] == urllib.parse.urlsplit(newurl)[:2]:
            return super().redirect_request(req, fp, code, msg, headers, newurl)
        return None


class Smoke:
    def __init__(self, args):
        self.url = f'http://{host_literal(args.host)}:{args.port}'
        self.origin = args.origins[0] if args.origins else None
        self.model = args.model
        self.output = Path(tempfile.mkdtemp(prefix='aura-image-smoke-'))
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), LocalRedirectsOnly())

    def request(self, path, *, method=None, body=None, headers=None, origin=None):
        req = urllib.request.Request(self.url + path, data=body, method=method)
        for name, value in (headers or {}).items():
            req.add_header(name, value)
        if origin is not None:
            req.add_header('Origin', origin)
        try:
            return self.opener.open(req, timeout=3600)
        except urllib.error.HTTPError as error:
            raise ValueError(f'{path} HTTP {error.code}: {error.read(512).decode(errors="replace")}') from error

    def json_call(self, path, payload=None):
        body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
        with self.request(path, body=body, origin=self.origin, headers={'Content-Type': 'application/json'}) as response:
            return json.load(response)

    def record(self, name, data):
        (self.output / (name + '.json')).write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

    def save_images(self, name, images, size, *, count=1, rgba_from=None):
        if len(images) != count:
            raise ValueError(f'{name} returned {len(images)} images, expected {count}')
        saved = []
        for index, image in enumerate(images):
            data = base64.b64decode(image['b64_json'], validate=True)
            if not data.startswith(PNG_SIGNATURE) or len(data) < 33 or struct.unpack_from('!II', data, 16) != size:
                raise ValueError(f'{name} image {index} is not a {size[0]} by {size[1]} PNG')
            if rgba_from is not None and index >= rgba_from and data[25] != 6:
                raise ValueError(f'{name} image {index} lacks an RGBA alpha channel')
            path = self.output / f'{name}-{index}.png'
            path.write_bytes(data)
            saved.append(path)
            print(path, flush=True)
        return saved

    def generate(self, name, prompt, size, *, alpha=False):
        payload = {'model': self.model, 'prompt': prompt, 'n': 1, 'size': f'{size[0]}x{size[1]}', 'output_format': 'png'}
        self.record(name + '-request', payload)
        start = time.monotonic()
        reply = self.json_call('/v1/images/generations', payload)
        print(f'{name} took {time.monotonic() - start:.1f} s', flush=True)
        return self.save_images(name, reply.get('data', []), size, rgba_from=0 if alpha else None)[0]

    def edit(self, paths, size):
        if self.model == 'ideogram-4.6-dev':
            prompt = 'Replace the red subject in the first image with a blue subject. Preserve the background.'
        elif self.model == 'minimax-h3-image':
            prompt = 'Edit <Picture 1>. Use the shape from <Picture 2> and preserve the background.'
        else:
            prompt = 'Make the red subject blue and preserve its position. <sd_cpp_extra_args>{"init_image":null}</sd_cpp_extra_args>'
        values = {'model': self.model, 'prompt': prompt, 'n': '1', 'size': f'{size[0]}x{size[1]}', 'output_format': 'png'}
        self.record('edit-request', values | {'image[]': [p.name for p in paths]})
        boundary = 'aura-smoke-' + os.urandom(8).hex()
        parts = [f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in values.items()]
        for path in paths:
            parts += [f'--{boundary}\r\nContent-Disposition: form-data; name="image[]"; filename="{path.name}"\r\nContent-Type: image/png\r\n\r\n'.encode(), path.read_bytes(), b'\r\n']
        parts.append(f'--{boundary}--\r\n'.encode())
        begin = time.monotonic()
        with self.request('/v1/images/edits', body=b''.join(parts), origin=self.origin,
                          headers={'Content-Type': 'multipart/form-data; boundary=' + boundary}) as response:
            result = json.load(response)
        print(f'edit took {time.monotonic() - begin:.1f} s', flush=True)
        self.save_images('edit', result.get('data', []), size)

    def fixture(self, name, size):
        width, height = size
        def chunk(kind, data):
            return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))
        red, cream = b'\xe1\x34\x46', b'\xff\xf5\xe5'
        frame = b''.join(
            b'\0' + (cream * width if not height // 4 <= y < 3 * height // 4
                     else cream * (width // 3) + red * (width // 3) + cream * (width - 2 * (width // 3)))
            for y in range(height)
        )
        path = self.output / name
        path.write_bytes(PNG_SIGNATURE + chunk(b'IHDR', struct.pack('!IIBBBBB', width, height, 8, 2, 0, 0, 0))
                         + chunk(b'IDAT', zlib.compress(frame)) + chunk(b'IEND', b''))
        return path

    def decompose(self, prefix):
        size = (384, 256)
        source = self.fixture('source.png', size)
        payload = {'prompt': 'A red rectangle on a pale cream background', 'width': size[0], 'height': size[1],
                   'seed': 42, 'qwen_image_layers': 2, 'batch_count': 1, 'output_format': 'png',
                   'ref_images': [base64.b64encode(source.read_bytes()).decode()]}
        images = self.native_images(prefix, 'layers', payload)
        if [item.get('index') for item in images] != [0, 1, 2]:
            raise ValueError('Expected reconstruction and two ordered editable images')
        self.save_images('layers', images, size, count=3, rgba_from=1)

    def native_images(self, prefix, name, payload):
        self.record(name + '-request', payload)
        start = time.monotonic()
        job = self.json_call(prefix + '/sdcpp/v1/img_gen', payload)
        path = job.get('poll_url', '')
        if not re.fullmatch(r'/sdcpp/v1/jobs/[A-Za-z0-9_-]+', path):
            raise ValueError(f'Unexpected poll URL: {path!r}')
        for _ in range(1800):
            state = self.json_call(prefix + path)
            if state['status'] == 'completed':
                print(f'{name} took {time.monotonic() - start:.1f} s', flush=True)
                return state.get('result', {}).get('images', [])
            if state['status'] not in ('queued', 'generating'):
                raise ValueError(f'{name} job did not complete: {state}')
            time.sleep(1)
        raise ValueError(f'{name} job did not finish in 30 minutes')

    def moss_layout(self, prefix, size):
        # Reproduce #228 at 640 × 448. Mirror both boxes without changing their shape.
        width, height = size
        for name, direction in [('layout', 1), ('layout-swapped', -1)]:
            def box(top, left, bottom, right):
                if direction == -1:
                    left, right = -right, -left
                return [round(top * height / 448), round(left * width / 640),
                        round(bottom * height / 448), round(right * width / 640)]

            layout = {'summary': {'meta': ['poster'], 'canvas': 'single',
                                  'caption': 'A cream event teaser with dark navy RADTAG lettering and a red bicycle.'},
                      'items': [{'label': 'text', 'caption': 'Bold uppercase letters', 'text': 'RADTAG', 'bbox': box(-140, -300, 140, -40)},
                                {'label': 'object', 'caption': 'A red bicycle, seen from the side', 'bbox': box(-155, 30, 155, 300)}],
                      'bbox_coord_space': 'abs_centralized', 'bbox_format': 'yxyx'}
            payload = {'prompt': json.dumps(layout, ensure_ascii=False), 'width': width, 'height': height,
                       'seed': 42, 'batch_count': 1, 'output_format': 'png'}
            self.save_images(name, self.native_images(prefix, name, payload), size)

    def run(self):
        print(f'Smoke outputs and repeatable requests in {self.output}', flush=True)
        models = self.json_call('/v1/models')
        self.record('models', models)
        print(json.dumps(models, ensure_ascii=False), flush=True)
        entries = models.get('data', [])
        model = next((entry for entry in entries if entry.get('id') == self.model), None)
        if model is None and not any(entry.get('id') == 'sd-cpp-local' for entry in entries):
            raise ValueError(f'{self.model} is not listed at {self.url}/v1/models')
        if self.origin:
            headers = {'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type'}
            with self.request('/v1/images/generations', method='OPTIONS', headers=headers, origin=self.origin) as response:
                allow = response.headers.get('Access-Control-Allow-Origin')
            managed = model and model.get('meta', {}).get('llamaswap', {}).get('aura_model')
            if managed and allow != self.origin:
                raise ValueError(f'Browser origin {self.origin} is not allowed')
            if allow not in (self.origin, '*'):
                print(f'Browser preflight for {self.origin} did not return the configured origin', flush=True)
        prefix = '/upstream/' + self.model if model and model.get('owned_by') == 'llama-swap' else ''
        if self.model == 'qwen-image-layered':
            self.record('capabilities', self.json_call(prefix + '/sdcpp/v1/capabilities'))
            self.decompose(prefix)
        else:
            default_size = '640x448' if self.model == 'moss-image-sft' else '1024x1024'
            size = tuple(int(side) for side in os.environ.get('SD_TEST_SIZE', default_size).split('x'))
            prompts = {
                'z-image-turbo': 'A clean front-facing museum sign. Print exactly GARDEN on the first line and 花园 on the second line. White paper with large black text.',
                'krea-2-turbo': 'Vintage travel poster with textured red and orange ink, a mountain tram, and a warm paper grain.',
            }
            prompt = prompts.get(self.model, 'A vivid red ceramic vase on a pale cream table, soft studio daylight.')
            image = self.generate('generation', prompt, size)
            if self.model == 'moss-image-sft':
                self.moss_layout(prefix, size)
            if self.model == 'qwen-image-2.1':
                self.generate('rgba', 'This is an RGBA image with transparency. A ceramic mug with a transparent background.', size, alpha=True)
            if self.model in ('qwen-image-2.1', 'flux-2-klein-4b', 'flux-3-image-klein', 'minimax-h3-image', 'ideogram-4.6-dev'):
                paths = [image]
                if self.model in ('flux-3-image-klein', 'minimax-h3-image', 'ideogram-4.6-dev'):
                    paths.append(self.fixture('second-reference.png', size))
                self.edit(paths, size)
        print(f'All requests succeeded. Outputs in {self.output}', flush=True)
        if os.uname().sysname == 'Darwin' and not os.environ.get('NO_OPEN'):
            subprocess.run(['open', str(self.output)], check=False)
        return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='operation', required=True)
    ports = commands.add_parser('ports')
    ports.add_argument('--count', type=int, required=True)
    ports.add_argument('--avoid', type=int, required=True)
    server = commands.add_parser('serve')
    smoke = commands.add_parser('test')
    for command in (server, smoke):
        command.add_argument('--host', required=True)
        command.add_argument('--port', type=int, required=True)
        command.add_argument('--origins', type=browser_origins, required=True)
        command.add_argument('--model')
    server.add_argument('--metadata')
    server.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.operation == 'ports':
        if not 1 <= args.count <= 100:
            parser.error('model count must be 1–100')
        print(model_ports(args.count, args.avoid))
        return 0
    if not 1 <= args.port <= 65535:
        parser.error('port must be 1–65535')
    try:
        return serve(args) if args.operation == 'serve' else Smoke(args).run()
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f'error: {error}\n')


if __name__ == '__main__':
    raise SystemExit(main())

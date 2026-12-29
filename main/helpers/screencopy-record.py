#!/usr/bin/env python3
# Screen recording without wf-recorder (FreeTNU and other systems that don't package it): reads one monitor, or an
# area of it, through the compositor's wlr-screencopy protocol and hands the frames to ffmpeg, which encodes them
# (and records the sound). main/session/recorder.js runs it when wf-recorder isn't installed.
#
#   screencopy-record.py OUTPUT X Y W H FPS -- FFMPEG-OUTPUT-ARGS…
#     OUTPUT       the monitor's name (DP-1, HEADLESS-1…); X Y W H: the area, in that monitor's own logical coordinates
#     after --     everything ffmpeg needs after its video input: sound inputs, encoders, the file
#
# It speaks the Wayland wire protocol itself (Python's standard library only: a socket, memfd and mmap), so it needs
# nothing installed beyond Python and ffmpeg. Frames go to ffmpeg's stdin as raw pixels at a steady FPS: when the
# screen doesn't change, or a copy comes late, the last frame is repeated so the video keeps real time.
# SIGINT / SIGTERM: stop, let ffmpeg finish the file, and exit with ffmpeg's status.
# Protocol facts from the published XML: wayland.xml (wl_display, wl_registry, wl_shm, wl_output) and
# wlr-protocols' wlr-screencopy-unstable-v1.xml.
import ctypes
import mmap
import os
import signal
import socket
import struct
import subprocess
import sys
import time

# wl_shm formats: 0 and 1 are special, the rest are DRM fourccs. ffmpeg's names for the same byte order.
FOURCC = lambda s: struct.unpack('<I', s.encode())[0]
PIX_FMT = {0: 'bgra', 1: 'bgr0', FOURCC('AB24'): 'rgba', FOURCC('XB24'): 'rgb0', FOURCC('AR24'): 'bgra', FOURCC('XR24'): 'bgr0'}


def die_with_parent():
    # (in ffmpeg, before it starts: if this helper is killed, ffmpeg is told to stop too instead of running on)
    try:
        ctypes.CDLL(None, use_errno=True).prctl(1, signal.SIGINT)   # PR_SET_PDEATHSIG
    except (OSError, AttributeError):
        pass


def fail(msg, code=1):
    print(f'screencopy-record: {msg}', file=sys.stderr, flush=True)
    sys.exit(code)


class Wayland:
    """Just enough of a Wayland client: send requests, read events, give out object ids."""

    def __init__(self):
        name = os.environ.get('WAYLAND_DISPLAY', 'wayland-0')
        path = name if name.startswith('/') else os.path.join(os.environ.get('XDG_RUNTIME_DIR', '/tmp'), name)
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(path)
        self.buf = b''
        self.next_id = 2
        self.handlers = {}   # object id → function(opcode, payload)

    def new_id(self, handler=None):
        i = self.next_id
        self.next_id += 1
        if handler:
            self.handlers[i] = handler
        return i

    def send(self, obj, opcode, payload=b'', fds=()):
        msg = struct.pack('<II', obj, ((8 + len(payload)) << 16) | opcode) + payload
        if fds:
            self.sock.sendmsg([msg], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, struct.pack(f'{len(fds)}i', *fds))])
        else:
            self.sock.sendall(msg)

    def dispatch(self):
        """Reads at least one event and runs its handler."""
        data = self.sock.recv(65536)
        if not data:
            fail('the compositor closed the connection')
        self.buf += data
        while len(self.buf) >= 8:
            obj, word = struct.unpack_from('<II', self.buf)
            size, opcode = word >> 16, word & 0xffff
            if len(self.buf) < size:
                break
            payload, self.buf = self.buf[8:size], self.buf[size:]
            h = self.handlers.get(obj)
            if h:
                h(opcode, payload)

    def roundtrip(self):
        done = []
        cb = self.new_id(lambda op, p: done.append(True))
        self.send(1, 0, struct.pack('<I', cb))   # wl_display.sync
        while not done:
            self.dispatch()


def string(payload, at=0):
    n, = struct.unpack_from('<I', payload, at)
    s = payload[at + 4:at + 4 + n - 1].decode('utf-8', 'replace')
    return s, at + 4 + ((n + 3) & ~3)


def wl_str(s):
    b = s.encode() + b'\0'
    return struct.pack('<I', len(b)) + b + b'\0' * (-len(b) % 4)


def main(argv):
    if '--' not in argv or argv.index('--') < 6:
        fail('usage: screencopy-record.py OUTPUT X Y W H FPS -- FFMPEG-OUTPUT-ARGS…', 2)
    sep = argv.index('--')
    out_name = argv[0]
    rx, ry, rw, rh, fps = (int(float(a)) for a in argv[1:6])
    ff_out = argv[sep + 1:]
    fps = max(1, min(fps, 120))

    try:
        wl = Wayland()
    except OSError as e:
        fail(f'can’t reach the compositor ({e})')

    # wl_display.error: say what went wrong
    def display_event(op, p):
        if op == 0:
            _, code = struct.unpack_from('<II', p)
            fail(f'protocol error {code}: {string(p, 8)[0]}')
    wl.handlers[1] = display_event

    globals_ = {}
    registry = wl.new_id()

    outputs = []   # (name, version) of each wl_output global, in order

    def registry_event(op, p):
        if op != 0:
            return
        name, = struct.unpack_from('<I', p)
        iface, at = string(p, 4)
        ver, = struct.unpack_from('<I', p, at)
        if iface == 'wl_output':
            outputs.append((name, ver))
        else:
            globals_[iface] = (name, ver)
    wl.handlers[registry] = registry_event
    wl.send(1, 1, struct.pack('<I', registry))   # wl_display.get_registry
    wl.roundtrip()

    if 'zwlr_screencopy_manager_v1' not in globals_ or 'wl_shm' not in globals_:
        fail('the compositor doesn’t offer screen copying (wlr-screencopy)')

    def bind(name, iface, ver, handler=None):
        i = wl.new_id(handler)
        wl.send(registry, 0, struct.pack('<I', name) + wl_str(iface) + struct.pack('<II', ver, i))
        return i

    shm = bind(globals_['wl_shm'][0], 'wl_shm', 1)
    sc_ver = min(globals_['zwlr_screencopy_manager_v1'][1], 3)
    manager = bind(globals_['zwlr_screencopy_manager_v1'][0], 'zwlr_screencopy_manager_v1', sc_ver)

    # find the monitor by name (wl_output version 4 tells it)
    names = {}
    for gname, ver in outputs:
        if ver < 4:
            continue
        holder = {}

        def out_event(op, p, holder=holder):
            if op == 4:
                holder['name'] = string(p)[0]
        oid = bind(gname, 'wl_output', 4, out_event)
        holder['id'] = oid
        names[oid] = holder
    wl.roundtrip()
    output = next((h['id'] for h in names.values() if h.get('name') == out_name), None)
    if output is None:
        if len(outputs) == 1 and not names:
            output = bind(outputs[0][0], 'wl_output', 1)
        else:
            fail(f'no monitor called “{out_name}”')

    state = {'stop': False}

    def on_signal(*_):
        state['stop'] = True
    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGTERM, on_signal)

    pool = {'size': 0}

    def buffer_for(w, h, stride, fmt):
        need = stride * h
        if pool.get('key') == (w, h, stride, fmt):
            return pool['buffer']
        if pool.get('buffer'):
            wl.send(pool['buffer'], 0)    # wl_buffer.destroy
            wl.send(pool['pool'], 1)      # wl_shm_pool.destroy
            pool['map'].close()
            os.close(pool['fd'])
        fd = os.memfd_create('liquid-screencopy', os.MFD_CLOEXEC)
        os.ftruncate(fd, need)
        p = wl.new_id()
        wl.send(shm, 0, struct.pack('<Ii', p, need), fds=[fd])                     # wl_shm.create_pool
        b = wl.new_id()
        wl.send(p, 0, struct.pack('<IiiiiI', b, 0, w, h, stride, fmt))             # wl_shm_pool.create_buffer
        pool.update(key=(w, h, stride, fmt), fd=fd, pool=p, buffer=b, map=mmap.mmap(fd, need))
        return b

    def capture():
        """One frame: (bytes of w*h*4 pixels, w, h, format), top row first. None if it failed."""
        info = {}

        def frame_event(op, p):
            if op == 0:   # buffer: format, width, height, stride (shared memory)
                fmt, w, h, stride = struct.unpack_from('<IIII', p)
                if fmt in PIX_FMT and 'shm' not in info:
                    info['shm'] = (fmt, w, h, stride)
                if sc_ver < 3:
                    info['go'] = True
            elif op == 1:
                info['flags'], = struct.unpack_from('<I', p)
            elif op == 2:
                info['ready'] = True
            elif op == 3:
                info['failed'] = True
            elif op == 6:   # buffer_done (version 3): every buffer type has been offered
                info['go'] = True
        frame = wl.new_id(frame_event)
        # capture_output_region(frame, overlay_cursor = 1, output, x, y, width, height)
        wl.send(manager, 1, struct.pack('<IiIiiii', frame, 1, output, rx, ry, rw, rh))
        while not (info.get('go') or info.get('failed')):
            wl.dispatch()
        if info.get('failed') or 'shm' not in info:
            wl.send(frame, 1)
            return None
        fmt, w, h, stride = info['shm']
        wl.send(frame, 0, struct.pack('<I', buffer_for(w, h, stride, fmt)))      # copy
        while not (info.get('ready') or info.get('failed')):
            wl.dispatch()
        wl.send(frame, 1)                                                           # destroy
        del wl.handlers[frame]
        if info.get('failed'):
            return None
        m = pool['map']
        rows = [m[y * stride:y * stride + w * 4] for y in range(h)]
        if info.get('flags', 0) & 1:   # y_invert
            rows.reverse()
        return b''.join(rows), w, h, fmt

    first = None
    for _ in range(20):
        first = capture()
        if first:
            break
        time.sleep(0.05)
    if not first:
        fail('the compositor couldn’t copy the screen')
    frame, w, h, fmt = first

    ff = subprocess.Popen(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-stats', '-y',
                           '-f', 'rawvideo', '-pix_fmt', PIX_FMT[fmt], '-s', f'{w}x{h}', '-framerate', str(fps),
                           '-thread_queue_size', '64', '-i', 'pipe:0', *ff_out],
                          stdin=subprocess.PIPE, start_new_session=True, preexec_fn=die_with_parent)
    # (no "Recording" here: ffmpeg's own progress lines say it's working, and an encoder that can't start makes
    # ffmpeg, and so this, exit at once, so the recorder tries the next one)

    start, written = time.monotonic(), 0
    try:
        while not state['stop'] and ff.poll() is None:
            # write the latest frame as often as needed to keep the video in step with the clock
            due = int((time.monotonic() - start) * fps) + 1
            if due - written > fps * 2:   # far behind (a stall): skip ahead rather than fill seconds with one frame
                written = due - 1
            while written < due:
                ff.stdin.write(frame)
                written += 1
            nxt = start + written / fps
            got = capture()
            if got and got[1:3] == (w, h):
                frame = got[0]
            wait = nxt - time.monotonic()
            if wait > 0:
                time.sleep(wait)
    except (BrokenPipeError, OSError):
        pass
    try:
        ff.stdin.close()
    except OSError:
        pass
    # the end of the video ends ffmpeg, unless it's also recording sound (that never ends by itself): then SIGINT,
    # on which ffmpeg finishes the file properly
    try:
        sys.exit(ff.wait(timeout=0.3))
    except subprocess.TimeoutExpired:
        ff.send_signal(signal.SIGINT)
    try:
        sys.exit(ff.wait(timeout=8))
    except subprocess.TimeoutExpired:
        ff.kill()
        sys.exit(ff.wait())


if __name__ == '__main__':
    main(sys.argv[1:])

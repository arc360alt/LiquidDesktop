#!/usr/bin/env python3
# A pipe between main/connectivity/airpods.js and a pair of AirPods (or Beats): Apple's accessory protocol (AAP) runs over an
# L2CAP channel (PSM 0x1001), which Node can't open, but Python's socket module can. This only carries packets:
#   stdin   one packet per line, as hex          → sent to the AirPods
#   stdout  "open" once connected, "rx <hex>" for each packet the AirPods send, "error <text>", "closed"
# All the understanding of what the packets mean is in main/connectivity/airpods.js.
#   python3 -I aap-bridge.py AA:BB:CC:DD:EE:FF
import os
import select
import socket
import sys

PSM = 0x1001


def say(line):
    sys.stdout.write(line + '\n')
    sys.stdout.flush()


def main():
    if len(sys.argv) < 2:
        say('error no address')
        return 2
    if not hasattr(socket, 'AF_BLUETOOTH'):
        say('error this Python has no Bluetooth sockets')
        return 2
    s = socket.socket(socket.AF_BLUETOOTH, socket.SOCK_SEQPACKET, socket.BTPROTO_L2CAP)
    s.settimeout(10)
    try:
        s.connect((sys.argv[1], PSM))
    except OSError as e:
        say('error ' + str(e))
        return 1
    s.settimeout(None)
    say('open')
    fd = sys.stdin.fileno()
    pending = b''
    while True:
        ready, _, _ = select.select([s, fd], [], [])
        if s in ready:
            try:
                data = s.recv(4096)
            except OSError as e:
                say('error ' + str(e))
                break
            if not data:
                break
            say('rx ' + data.hex())
        if fd in ready:
            chunk = os.read(fd, 4096)
            if not chunk:   # LiquidDesktop let go of us
                break
            pending += chunk
            while b'\n' in pending:
                line, pending = pending.split(b'\n', 1)
                line = line.strip()
                if not line:
                    continue
                try:
                    s.send(bytes.fromhex(line.decode('ascii')))
                except (OSError, ValueError) as e:
                    say('error ' + str(e))
    try:
        s.close()
    except OSError:
        pass
    say('closed')
    return 0


if __name__ == '__main__':
    sys.exit(main())

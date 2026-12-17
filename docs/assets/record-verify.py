# Records one real run of the built CLI in a pseudo terminal and writes an asciicast v2 file.
#
#   python3 docs/assets/record-verify.py docs/assets/verify-guarded.cast
#
# Run it from anywhere after `npm run build`. It asks the public Pharos Atlantic endpoint (about 40
# read requests), needs no key and sends nothing. The command line is typed on screen with simulated
# keystrokes; the output and its timing are the real run's, except that a wait longer than
# MAX_GAP seconds is shortened to MAX_GAP and the last screen is held for HOLD seconds.
# `python3 docs/assets/record-verify.py --shorten in.cast out.cast` only applies that shortening.
import fcntl
import json
import os
import pty
import select
import struct
import sys
import termios
import time

COLS, ROWS = 166, 24
MAX_GAP, HOLD = 8.0, 5.0
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CMD = ['node', 'dist/cli/main.js', 'verify', 'evidence/rehearsal/faucet-race-guarded']
SHOWN = ' '.join(CMD)


def shorten(events):
    out, shift, last = [], 0.0, 0.0
    for t, kind, text in events:
        if t - last > MAX_GAP:
            shift += (t - last) - MAX_GAP
        last = t
        out.append([round(t - shift, 3), kind, text])
    out[-1][0] = round(out[-2][0] + HOLD, 3)
    return out


def write(path, events, started):
    header = {'version': 2, 'width': COLS, 'height': ROWS, 'timestamp': started,
              'env': {'SHELL': '/bin/bash', 'TERM': 'xterm-256color'}}
    with open(path, 'w', newline='\n') as f:
        f.write(json.dumps(header) + '\n')
        for e in events:
            f.write(json.dumps(e) + '\n')


def record():
    events, t = [], 0.0

    def emit(text, dt):
        nonlocal t
        t += dt
        events.append([round(t, 3), 'o', text])

    emit('$ ', 0.4)
    for ch in SHOWN:
        emit(ch, 0.035 if ch != ' ' else 0.06)
    emit('\r\n', 0.5)
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(ROOT)
        env = {'PATH': os.environ['PATH'], 'TERM': 'xterm-256color', 'HOME': '/tmp', 'LANG': 'C.UTF-8'}
        os.execvpe(CMD[0], CMD, env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', ROWS, COLS, 0, 0))
    start = time.time()
    while True:
        ready, _, _ = select.select([fd], [], [], 0.2)
        if ready:
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            events.append([round(t + (time.time() - start), 3), 'o', data.decode('utf-8', 'replace')])
        elif os.waitpid(pid, os.WNOHANG)[0]:
            break
    end = t + (time.time() - start)
    events.append([round(end + 0.6, 3), 'o', '\r\n$ '])
    events.append([round(end + 3.0, 3), 'o', ''])
    return events


if __name__ == '__main__':
    if sys.argv[1] == '--shorten':
        lines = [json.loads(line) for line in open(sys.argv[2])]
        write(sys.argv[3], shorten(lines[1:]), lines[0]['timestamp'])
    else:
        write(sys.argv[1], shorten(record()), int(time.time()))

"""Read-only ADB companion to the browser trace. Emits only time and event type."""
import argparse
import json
from pathlib import Path
import re
import subprocess
from threading import Thread
from time import monotonic, sleep

ROOT = Path(__file__).resolve().parents[3]


def focus_event(displays, windows):
    focus = re.search(r'mCurrentFocus=Window\{(\w+) u\d+ ([^}]+)', displays)
    if not focus:
        return 'no-window'
    surface, package = focus.groups()
    if 'com.pvr.roomcapture' in package:
        return 'room-capture'
    if 'com.picoxr.browser' in package:
        return 'xr-focus' if 'XrHostActivity' in package else 'browser-focus'
    if 'com.picoxr.systemui' in package:
        for block in re.split(r'Window #\d+ Window\{', windows):
            if (block.startswith(surface + ' ') and 'name=gpu_warning-' in block
                    and 'modalPopupWindow=true' in block and 'isVisible=true' in block):
                return 'gpu-warning-has-focus'
        return 'system-ui-focus'
    return 'other-focus'


def log_event(line):
    for signature, event in (
        ('Start room capture!', 'start-room-capture'),
        ('F2 dialog requested', 'system-low-fps' if 'signal=low_fps' in line else 'system-dialog'),
        ('F2 shown accepted', 'system-window-shown'),
        ('F2 request cleared', 'system-window-cleared'),
        ('PowerManagerService: Sleeping', 'sleep'),
        ('PowerManagerService: Waking up', 'wake'),
    ):
        if signature in line:
            return event


def capture(seconds):
    folder = ROOT / 'test-results/lumina-v2/pico'
    folder.mkdir(parents=True, exist_ok=True)

    def read(*args):
        return subprocess.check_output(['adb', 'shell', *args], timeout=6,
                                       encoding='utf-8', errors='replace')

    def device_time():
        return int(read('date', '+%s%3N').strip())

    path = folder / f'focus-{device_time()}.jsonl'
    print(path, flush=True)
    with path.open('x', encoding='utf-8') as out:
        def emit(stamp, event):
            print(json.dumps({'at': stamp, 'event': event}), file=out, flush=True)

        stream = subprocess.Popen(['adb', 'logcat', '-T', '1', '-v', 'epoch',
                                   'MixedSpaceF2Policy:I', 'PowerManagerService:I',
                                   'PxrSenseServer:I', '*:S'], stdout=subprocess.PIPE,
                                  encoding='utf-8', errors='replace')

        def consume():
            for line in stream.stdout:
                event = log_event(line)
                if event and re.match(r'^\d+\.\d+ ', line):
                    emit(round(float(line.split()[0]) * 1000), event)

        reader = Thread(target=consume, daemon=True)
        reader.start()
        end = monotonic() + seconds
        try:
            while monotonic() < end:
                stamp = device_time()
                displays = read('dumpsys', 'window', 'displays')
                windows = read('dumpsys', 'window', 'windows') if 'com.picoxr.systemui' in displays else ''
                emit(stamp, focus_event(displays, windows))
                sleep(1)
        finally:
            stream.terminate()
            stream.wait(timeout=5)
            reader.join(timeout=2)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--seconds', type=int, default=60)
    capture(parser.parse_args().seconds)

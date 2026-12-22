#!/usr/bin/env python3
"""Read-only Chrome bridge. It cannot open planner data, run arbitrary commands, or grant access.

While a Discord tab is open it may start the bundled Frank thread-ID refresh, at most every 30 seconds."""
import fcntl
import json
import os
from pathlib import Path
import stat
import re
import struct
import subprocess
import sys
import time

STATUS = Path.home() / '.local/share/balance-situate/status.json'
def read_status(path=STATUS):
    flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
    with os.fdopen(os.open(path, flags), 'rb') as source:
        metadata = os.fstat(source.fileno())
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != os.getuid() or metadata.st_mode & 0o077:
            raise ValueError('Insecure status file')
        raw = source.read(512_001)
        if len(raw) > 512_000:
            raise ValueError('Status too large')
        value = json.loads(raw)
        # Allowlist the public contract even if the file is accidentally replaced.
        return {key: value[key] for key in ('version','modes','aiBlocked','countdownUntil','refreshAt','enabled','quizUrl') if key in value}

def with_frank(status, path=None):
    path = path or STATUS.with_name('frank-threads.json')
    try:
        flags = os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)
        with os.fdopen(os.open(path,flags),'rb') as source:
            metadata=os.fstat(source.fileno())
            if not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != os.getuid() or metadata.st_mode & 0o077: return status
            raw=source.read(300001)
            if len(raw)>300000: return status
            value=json.loads(raw)
        if value.get('version') != 1 or not isinstance(value.get('threads'),list) or len(value['threads'])>10000: return status
        ids=[i for i in value['threads'] if isinstance(i,str) and re.fullmatch(r'[0-9]{15,22}',i)]
        status['frankThreads']=sorted(set(ids))
    except (ValueError,OSError,AttributeError): pass
    return status

REFRESH_SECONDS = 30
def refresh_frank(root=None, now=None):
    """Start one detached Frank refresh if configured and none was attempted in the last 30 seconds."""
    root = root or STATUS.parent
    config, script = root/'frank-sync.json', root/'sync-frank.py'
    try:
        metadata = os.stat(config, follow_symlinks=False)
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != os.getuid() or metadata.st_mode & 0o077: return False
        if not script.is_file(): return False
        stamp = os.open(root/'.frank-attempt', os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0), 0o600)
        with os.fdopen(stamp, 'rb+') as handle:
            try: fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError: return False
            now = time.time() if now is None else now
            if os.fstat(handle.fileno()).st_size and now - os.fstat(handle.fileno()).st_mtime < REFRESH_SECONDS: return False
            handle.truncate(0); handle.write(b'1'); handle.flush(); os.utime(handle.fileno(), (now, now))
        subprocess.Popen([sys.executable, str(script), '--config', str(config)], stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)
        return True
    except OSError: return False

def main():
    while True:
        header = sys.stdin.buffer.read(4)
        if not header: return
        if len(header) != 4: return
        length, = struct.unpack('=I', header)
        if length > 1024: return
        raw = sys.stdin.buffer.read(length)
        if len(raw) != length: return
        try:
            message = json.loads(raw)
            if message not in ({'type':'status'}, {'type':'status','discord':True}): raise ValueError('Unsupported request')
            if message.get('discord'): refresh_frank()
            response = with_frank(read_status())
        except (ValueError, OSError):
            response = {'error':'Open Balance to enable Situate.'}
        encoded=json.dumps(response,separators=(',',':')).encode()
        sys.stdout.buffer.write(struct.pack('=I',len(encoded))+encoded)
        sys.stdout.buffer.flush()
if __name__ == '__main__': main()

#!/usr/bin/env python3
"""
Check the shell integration scripts (src/components/terminal/shell-integration.ts)
against real interactive shells in a pty: after injection, running commands
must report exactly those commands (OSC 633;E) and the new cwd (633;P;Cwd=).

bash runs with an Arch/Fedora-style PROMPT_COMMAND whose entry contains a
quoted ';', the case electerm's original script got wrong.

usage: scripts/check-shell-integration.py   (needs node; skips missing shells)
"""
import os
import pty
import re
import select
import shutil
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def integration(shell):
    js = ("import('./src/components/terminal/shell-integration.ts')"
          ".then(m => process.stdout.write(m.integrationCommand(process.argv[1])))")
    return subprocess.check_output(['node', '-e', js, shell], cwd=ROOT, text=True)


def run(argv, env, lines):
    pid, fd = pty.fork()
    if pid == 0:
        os.execvpe(argv[0], argv, env)
    out = b''
    answered = 0

    def read(secs):
        nonlocal out, answered
        end = time.time() + secs
        while time.time() < end:
            r, _, _ = select.select([fd], [], [], 0.05)
            if r:
                try:
                    out += os.read(fd, 65536)
                except OSError:
                    return
            # fish 4 waits for the terminal to answer its queries (DA1, cursor position)
            queries = re.findall(rb'\x1b\[0c|\x1b\[6n', out)
            for q in queries[answered:]:
                os.write(fd, b'\x1b[?62;22c' if q.endswith(b'c') else b'\x1b[1;1R')
            answered = len(queries)
    read(1.5)
    for line in lines:
        os.write(fd, line.encode())
        read(0.8)
    os.kill(pid, 9)
    os.waitpid(pid, 0)
    return out.decode('utf-8', 'replace')


def check(shell, argv, env):
    if not shutil.which(argv[0]):
        print(f'skip {shell}: not installed')
        return True
    out = run(argv, env, [integration(shell), 'echo one-1\r', 'cd /tmp\r', 'true; echo two\r'])
    cmds = [unescape(x) for x in re.findall(r'\x1b\]633;E;([^\x07]*)\x07', out)]
    cwds = [unescape(x) for x in re.findall(r'\x1b\]633;P;Cwd=([^\x07]*)\x07', out)]
    # bash's DEBUG trap sees the first simple command of a list
    want = ['echo one-1', 'cd /tmp', 'true' if shell == 'bash' else 'true; echo two']
    ok = cmds == want and cwds and cwds[-1] == '/tmp'
    print(f"{'ok' if ok else 'FAIL'} {shell}: commands={cmds} last cwd={cwds[-1:]}")
    if not ok:
        print(repr(out[-1500:]))
    return ok


def unescape(v):
    return re.sub(r'\\(\\|x[0-9a-fA-F]{2})', lambda m: '\\' if m[1] == '\\' else chr(int(m[1][1:], 16)), v)


env = {'PATH': os.environ['PATH'], 'HOME': os.environ.get('HOME', '/tmp'), 'TERM': 'xterm-256color'}
bash_rc = os.path.join(ROOT, 'target', 'check-bashrc')
os.makedirs(os.path.dirname(bash_rc), exist_ok=True)
with open(bash_rc, 'w') as f:
    f.write('PS1="$ "\n')
    f.write('''PROMPT_COMMAND+=('printf "\\033]0;%s@%s:%s\\007" "${USER}" "${HOSTNAME%%.*}" "${PWD/#$HOME/\\~}"')\n''')

results = [
    check('bash', ['bash', '--rcfile', bash_rc, '-i'], env),
    check('zsh', ['zsh', '-f', '-i'], env),
    check('fish', ['fish', '--no-config', '-i'], env),
]
sys.exit(0 if all(results) else 1)

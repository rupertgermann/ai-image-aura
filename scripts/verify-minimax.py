"""Run #227 through the launcher with a disposable home, tiny weights and no network or servers."""

import fcntl
import json
import os
import pty
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import termios
from pathlib import Path

MODEL = "minimax-h3-image"
HERE = Path(__file__).resolve().parent


def executable(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/usr/bin/env bash\nset -eu\n" + body)
    path.chmod(0o755)


def verify_picker(home):
    launcher = home / "picker-catalog"
    executable(launcher, """[[ "$1" == _catalog ]] || exit 99
echo 'klein missing
--diffusion-model|klein.gguf|none|4|abc
minimax-h3-image missing
--diffusion-model|minimax.bin|none|4|abc
--vae|vae.bin|none|4|abc'
""")
    checkpoint = home / "models/minimax.bin"

    def pick(keys, answer=None):
        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))
        process = subprocess.Popen([sys.executable, "-B", HERE / "local-image-models.py", launcher, home],
                                   stdin=slave, stdout=slave, stderr=slave, env={"TERM": "xterm", "HOME": str(home)})

        def until(marker):
            output = b""
            while marker not in output:
                assert select.select([master], [], [], 5)[0], output
                output += os.read(master, 8192)
            return output

        try:
            until(b"Enter: review")
            os.write(master, keys + b"\n")
            review = until(b"Apply changes?" if answer else b"No changes.")
            if answer:
                os.write(master, answer + b"\n")
            assert process.wait(timeout=5) == 0
            return review
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            os.close(slave)
            os.close(master)

    assert b"minimax-h3-image" not in pick(b"a", b"n")
    assert b"minimax-h3-image" in pick(b"j ", b"n")
    checkpoint.write_bytes(b"test")  # Partial install, no VAE.
    assert b"minimax-h3-image" not in pick(b"a", b"n")
    pick(b"n")
    assert b"Remove: minimax-h3-image" in pick(b"j ", b"n")
    assert checkpoint.read_bytes() == b"test"
    pick(b"j ", b"y")
    assert not checkpoint.exists()


def verify(home):
    launcher = home / "local-image-server.sh"
    shutil.copy(HERE / launcher.name, launcher)
    tools = home / "bin"
    ref = "0" * 40
    env = dict(PATH=f"{tools}:{os.environ['PATH']}", HOME=str(home), SD_HOME=str(home),
               SD_CPP_REF=ref, SD_CPP_NEW_REF=ref, BACKEND="cpu", LC_ALL="C")
    log = home / "requests"
    log.touch()
    executable(tools / "llama-swap", "exit 99")
    executable(home / "builds" / ref / "cpu/bin/sd-server", "exit 99")
    executable(home / "ideogram/venv/bin/python", "exit 0")
    executable(home / "ideogram-local/setup.sh", "exit 0")
    executable(tools / "git", "exit 99")
    (home / "local-image-loopback.py").write_text(
        "import sys\nprint(12345 if sys.argv[1] == 'ports' else 'MOCK ' + ' '.join(sys.argv[1:]))\n")
    # stat reports the catalog size stored in each tiny placeholder.
    executable(tools / "stat", 'cat "${!#}"')
    executable(tools / "curl", 'echo "$*" >> "$HOME/requests"\nwhile [[ "$1" != --output ]]; do shift; done\n'
               'grep -F "|$3|" "$HOME/catalog" | head -1 | cut -d"|" -f4 > "$2"')
    executable(tools / "hf", 'echo "$*" >> "$HOME/requests"\nfile="$7/$3"\nmkdir -p "$(dirname "$file")"\n'
               'grep -F "|hf:$2:$3|" "$HOME/catalog" | head -1 | cut -d"|" -f4 > "$file"')
    (home / "catalog").write_bytes(subprocess.check_output([launcher, "_catalog"], env=env))

    def run(*args, answer=None, success=True):
        master, slave = pty.openpty()
        try:
            if answer is not None:
                os.write(master, (answer + "\n").encode())
            result = subprocess.run([launcher, *args], env=env, text=True, timeout=60,
                                    stdin=slave if answer is not None else subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        finally:
            os.close(slave)
            os.close(master)
        assert (result.returncode == 0) == success, (args, result.stdout)
        if MODEL in args:
            assert "https://huggingface.co/MiniMaxAI/MiniMax-H3-Image/blob/main/LICENSE" in result.stdout
            assert "https://platform.minimax.io/console/license" in result.stdout
            assert all(place in result.stdout for place in ("EU", "UK", "South Korea", "US"))
        return result.stdout

    run("download")
    assert "Krea-2-Turbo" in log.read_text() and "minimax" not in log.read_text().lower()
    run("download", "all")
    assert "z_image_turbo" in log.read_text() and "minimax" not in log.read_text().lower()
    log.write_text("")
    for action in ("download", "_download", "setup", "start", "serve", "test"):
        for answer in (None, "", "no"):
            assert "MOCK" not in run(action, MODEL, answer=answer, success=False)
    assert not log.read_text() and not (home / "llama-swap.1234.yaml").exists()

    run("download", MODEL, answer="AUTHORIZED")
    assert log.read_text().count("Comfy-Org/MiniMax-H3-Image") == 3
    # Preinstalled files in the unmanaged directory must stay untouched.
    weights = home / "models"
    for path in (weights / ".cache").glob("*/*minimax*"):
        path.rename(weights / path.name)
    before = {p: p.read_bytes() for p in weights.glob("*minimax*")}
    assert len(before) == 3
    log.write_text("")
    run("setup", MODEL, answer="AUTHORIZED")
    run("download", "all")
    assert not log.read_text()
    config = home / "llama-swap.1234.yaml"
    run("serve")
    default = config.read_text()
    assert default.count("aura_model:") == 8 and MODEL not in default and "flux-2-klein-4b" in default
    for action in ("start", "serve", "test"):
        assert "MOCK" not in run(action, MODEL, answer="no", success=False)
    assert config.read_text() == default
    run("serve", "klein", MODEL, answer="AUTHORIZED")
    assert MODEL in config.read_text() and "flux-2-klein-4b" in config.read_text()
    assert "MOCK serve" in run("start", MODEL, answer="AUTHORIZED")
    assert "MOCK test" in run("test", MODEL, answer="AUTHORIZED")
    run("serve")
    assert MODEL not in config.read_text() and before == {p: p.read_bytes() for p in before}
    verify_picker(home)
    print(json.dumps({"default_routes": 8, "opt_in_files": len(before), "automatic_minimax_downloads": 0,
                      "picker_bulk_skip_and_explicit_removal": True,
                      "declined_commands_blocked": True, "manual_files_unchanged": True}))


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        verify(Path(directory))

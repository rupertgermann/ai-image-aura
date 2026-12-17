"""Interactive weight selection for local-image-server.sh manage."""

import curses
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

import single_frame_vae

MINIMAX = "minimax-h3-image"


@dataclass(frozen=True)
class Weight:
    name: str
    revision: str
    size: int
    source: str

    def files(self, root):
        for path in (root / ".cache" / self.revision / self.name, root / self.name):
            if not path.is_file():
                continue
            size = path.stat().st_size
            if size and (size == self.size or (not self.size and not Path(f"{path}.part").exists())):
                yield path


def catalog(launcher):
    models = {}
    ready = set()
    for line in subprocess.check_output([launcher, "_catalog"], text=True).splitlines():
        if "|" not in line:
            name, status = line.split()
            weights = models[name] = []
            if status == "ready":
                ready.add(name)
        else:
            _, name, source, size, revision = line.split("|")
            weights.append(Weight(name, revision, int(size), source))
    return models, ready


def label(preset):
    return {
        "qwen": "Qwen Image 2.1 (base)", "turbo": "Qwen Image 2.1 (Turbo)",
        "klein": "FLUX.2 klein 4B", "flux-3-image-klein": "FLUX 3 Image Klein",
        "krea-2-turbo": "Krea 2 Turbo", MINIMAX: "MiniMax H3 Image (opt-in)",
        "moss-image-sft": "MOSS Image SFT", "z-image-turbo": "Z-Image Turbo",
        "qwen-image-layered": "Qwen Image Layered", "ideogram-4.6-dev": "Ideogram 4.6 Dev (native)",
    }.get(preset, preset)


def choose(screen, names, installed, incomplete):
    selected = installed.copy()
    cursor = 0
    curses.curs_set(0)
    while True:
        height, width = screen.getmaxyx()
        screen.erase()
        rows = max(1, height - 5)
        first = max(0, cursor - rows + 1)
        if height < 6 or width < 32:
            screen.addnstr(0, 0, "Enlarge terminal or press q", max(0, width - 1))
        else:
            screen.addnstr(0, 0, "AURA   Local image models", width - 1, curses.A_BOLD)
            for i, name in enumerate(names[first:first + rows], first):
                state = "installed" if name in installed else ""
                if name in installed and name not in selected:
                    state = "- remove"
                elif name in incomplete:
                    state = "repair via CLI" if name == MINIMAX else "+ repair"
                elif name in selected and name not in installed:
                    state = "+ install"
                mark = "x" if name in selected else " "
                row = f" [{mark}] {label(name):<28} {state}"
                screen.addnstr(2 + i - first, 0, row, width - 1, curses.A_REVERSE if cursor == i else 0)
            screen.addnstr(height - 2, 0, "Up/down: move   Space: toggle   a/n: all/none except MiniMax", width - 1)
            screen.addnstr(height - 1, 0, "Enter: review   q/Esc: cancel", width - 1)
        key = screen.getch()
        if key in (27, ord("q")):
            return None
        if key in (curses.KEY_UP, ord("k")):
            cursor = (cursor - 1) % len(names)
        elif key in (curses.KEY_DOWN, ord("j")):
            cursor = (cursor + 1) % len(names)
        elif key == ord(" "):
            selected ^= {names[cursor]}
        elif key == ord("a"):
            selected.update(set(names) - {MINIMAX})
        elif key == ord("n"):
            selected.difference_update(set(names) - {MINIMAX})
        elif key in (10, 13, curses.KEY_ENTER):
            return selected


def weight_set(models, names):
    return {weight for name in names for weight in models[name]}


def deletion_plan(root, models, removed, retained):
    """Only enumerate exact known files. Never follow links outside the old downloader layout."""
    keep = weight_set(models, retained)
    protected = {path.resolve() for w in keep for path in w.files(root)}
    paths = set()
    for weight in weight_set(models, removed) - keep:
        if weight.name in single_frame_vae.CHECKSUMS:
            cached = single_frame_vae.cache_path(root / ".cache" / weight.revision, weight.name)
            if cached.is_file():
                paths.add(cached)
        for path in weight.files(root):
            paths.add(path)
            if path.is_symlink() and weight.source.startswith("hf:"):
                # The original download script linked these specific files into models/.
                old = root / ".downloads" / weight.revision / weight.source.split(":", 2)[2]
                if path.resolve() == old and not old.is_symlink():
                    paths.add(old)
    plan = {}
    for path in sorted(paths):
        if path.parent.resolve() != path.parent or path in protected:
            raise SystemExit(f"Cannot safely remove {path}. No files deleted.")
        stat = path.lstat()
        plan[path] = (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns)
    return plan


def manage(launcher, home):
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise SystemExit("Run manage in an interactive terminal.")
    root = home / "models"
    models, ready = catalog(launcher)
    # The first weight is each preset's diffusion checkpoint. A shared VAE alone
    # must never mark another preset as installed.
    installed = {name for name, weights in models.items() if any(weights[0].files(root))}
    incomplete = installed - ready
    selected = curses.wrapper(choose, list(models), installed, incomplete)
    if selected is None:
        print("No changes.")
        return
    # Keeping an incomplete MiniMax installation must not trigger an implicit repair.
    added = selected - ready - (installed & {MINIMAX})
    removed = installed - selected
    if not added and not removed:
        print("No changes.")
        return

    plan = deletion_plan(root, models, removed, selected)
    if added:
        missing = [w for w in weight_set(models, added) if not any(w.files(root))]
        print(f"Install or repair ({sum(w.size for w in missing) / 1e9:.1f} GB of missing weights):", ", ".join(sorted(added)))
    if removed:
        print("Remove:", ", ".join(sorted(removed)))
        print("Permanently delete these files and links (stop any running image server first):")
        for path in plan:
            print("  ", path, "(link)" if path.is_symlink() else "")
    if input("Apply changes? [y/N] ").strip().lower() not in ("y", "yes"):
        print("No changes.")
        return
    if added:
        result = subprocess.run([launcher, "download", *(name for name in models if name in added)])
        if result.returncode:
            raise SystemExit("Installation failed. No models were removed.")
    if removed:
        lock = home / ".setup-lock"
        try:
            lock.mkdir()
        except FileExistsError:
            raise SystemExit("Another setup is running. No files deleted.")
        try:
            current = {name for name, weights in models.items() if any(weights[0].files(root))}
            if current != installed | added or plan != deletion_plan(root, models, removed, selected):
                raise SystemExit("Model files changed. Run manage again. No files deleted.")
            for path in plan:
                path.unlink()
                print("Removed", path)
        finally:
            lock.rmdir()
    print(f"Restart {launcher.name} serve, then select Test connection in Settings.")
    if MINIMAX in added:
        print(f"To serve MiniMax, explicitly include {MINIMAX} and confirm authorization again.")


if __name__ == "__main__":
    try:
        manage(Path(sys.argv[1]), Path(sys.argv[2]).resolve())
    except (KeyboardInterrupt, EOFError):
        sys.exit("Cancelled.")
    except (OSError, curses.error, subprocess.CalledProcessError) as error:
        sys.exit(str(error))

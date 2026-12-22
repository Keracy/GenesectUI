"""Keep a local Git snapshot for each build and publish it only on confirmation."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
REPO = "Keracy/genesect"
URL = f"https://github.com/{REPO}.git"
MAIN = "refs/heads/main"


def git(*args, index=None, gh_path=None):
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    if index is not None:
        env["GIT_INDEX_FILE"] = str(index)
        args = ("-c", "core.safecrlf=false", *args)
    if gh_path:
        env["PATH"] = str(Path(gh_path).parent) + os.pathsep + env["PATH"]
        args = ("-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", *args)
    return subprocess.check_output(["git", *args], cwd=ROOT, env=env, encoding="utf-8").rstrip("\n")


def main_head():
    if Path(git("rev-parse", "--show-toplevel")).resolve() != ROOT or git("symbolic-ref", "-q", "HEAD") != MAIN:
        raise ValueError("Запустите сборку из рабочей копии Genesect на ветке main.")
    if git("ls-files", "-u") or (ROOT / git("rev-parse", "--git-path", "MERGE_HEAD")).exists():
        raise ValueError("Завершите слияние в Git до сборки.")
    return git("rev-parse", "HEAD")


def source_tree():
    # Never stage the portable installation in the user's index. Only pick up
    # new source files in addition to the ones already tracked by Git.
    with tempfile.TemporaryDirectory() as tmp:
        index = Path(tmp) / "index"
        git("read-tree", "HEAD", index=index)
        git("add", "-u", "--", ".", index=index)
        others = git("ls-files", "--others", "--exclude-standard", "-z", index=index)
        new = []
        for name in filter(None, others.split("\0")):
            path = Path(name)
            if not (name.startswith(("desktop/", "installer/")) or len(path.parts) == 1):
                raise ValueError("Проверьте .gitignore для файла " + name)
            preview = re.fullmatch(r"desktop/genesect/styles/[a-z0-9-]+\.webp", name)
            if (not preview and path.suffix.lower() not in {
                ".py", ".js", ".mjs", ".html", ".css", ".svg", ".png", ".ico", ".rs", ".toml",
                ".lock", ".cs", ".json", ".cmd", ".md", ".txt", ".ts", ".tsx", ".jsx", ".ps1",
            }) or (ROOT / path).is_symlink():
                raise ValueError("Проверьте новый файл и сделайте коммит или добавьте его в .gitignore: " + name)
            new.append(name)
        if new:
            git("--literal-pathspecs", "add", "--", *new, index=index)
        return git("write-tree", index=index)


def snapshot(version, parent, tree):
    if main_head() != parent or source_tree() != tree:
        raise ValueError("Исходники изменились во время сборки. Соберите выпуск заново.")
    commit = parent
    if tree != git("rev-parse", parent + "^{tree}"):
        commit = git("commit-tree", tree, "-p", parent, "-m", "Genesect " + version)
    # Retain the commit across Git garbage collection until --prepared runs.
    git("update-ref", "refs/genesect/builds/v" + version, commit)
    print(f"Исходники v{version} · {commit[:12]}")
    changes = git("-c", "core.quotepath=false", "diff", "--name-status", parent, commit)
    if changes:
        print(changes)
    return commit


def publish(release, gh, gh_path):
    version = release["version"]
    commit = release.get("source_commit", "")
    if not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("В сборке нет подписанного снимка исходников. Соберите выпуск заново.")
    head = main_head()
    if git("remote", "get-url", "--push", "--all", "origin") != URL:
        raise ValueError("Адрес отправки origin должен быть " + URL)
    repo = json.loads(gh("api", "repos/" + REPO, "--hostname", "github.com", capture=True))
    if repo["full_name"] != REPO or repo["visibility"] != "private":
        raise ValueError("Отправка отменена. Проверьте приватность и имя " + REPO)
    tag = "refs/tags/v" + version
    current_tag = git("for-each-ref", "--format=%(objectname)", tag)
    if current_tag and git("rev-parse", tag + "^{commit}") != commit:
        raise ValueError("Локальный тег v" + version + " уже указывает на другой коммит.")
    if head != commit:
        if git("rev-parse", commit + "^") != head:
            raise ValueError("Ветка main изменилась после сборки. Соберите выпуск заново.")
        # Two-tree merge updates only the index, preserving later working
        # edits. Git refuses overlapping staged changes instead of losing them.
        try:
            git("read-tree", "-i", "-m", head, commit)
        except subprocess.CalledProcessError as error:
            raise ValueError("Проверьте индекс Git. Есть конфликт с исходниками сборки.") from error
        git("update-ref", "-m", "Genesect " + version, MAIN, commit, head)
    print(f"Отправка исходников в {REPO} · main и v{version}", flush=True)
    try:
        git("push", "--atomic", "--no-follow-tags", "origin", commit + ":" + MAIN,
            (current_tag or commit) + ":" + tag, gh_path=gh_path)
    except subprocess.CalledProcessError as error:
        raise RuntimeError(f"Исходники не отправлены. Публичный выпуск не создан. "
                           f"После устранения ошибки повторите Release.cmd --prepared {version}") from error
    if not current_tag:
        git("update-ref", tag, commit, "0" * 40)

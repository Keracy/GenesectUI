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
PUBLIC_REPO = "Keracy/GenesectUI"
PUBLIC_URL = f"https://github.com/{PUBLIC_REPO}.git"
PUBLIC_MAIN = "refs/remotes/public/main"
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


def check_path(name):
    path = Path(name)
    if name in (".gitignore", ".editorconfig", ".github/workflows/check.yml", "desktop/genesect_nodes.yaml"):
        return
    if re.fullmatch(r"assets/[a-z0-9-]+\.(png|jpg|svg)", name):
        return
    if re.fullmatch(r"assets/showcase/[a-z0-9-]+\.jpg", name):
        return
    if re.fullmatch(r"desktop/genesect/styles/[a-z0-9-]+\.webp", name):
        return
    if ((len(path.parts) > 1 and not name.startswith(("desktop/", "installer/")))
            or any(part.startswith(".") for part in path.parts)
            or name.startswith(("desktop/dist/", "desktop/node_modules/", "desktop/src-tauri/target/",
                                "desktop/src-tauri/gen/", "installer/out/"))
            or path.name.lower() == "credentials.json" or name.lower().endswith(".secrets.json")
            or path.suffix.lower() not in {
                ".py", ".js", ".mjs", ".html", ".css", ".svg", ".png", ".ico", ".rs", ".toml",
                ".lock", ".cs", ".json", ".cmd", ".md", ".txt", ".ts", ".tsx", ".jsx", ".ps1",
            }):
        raise ValueError("Проверьте файл перед публичной отправкой: " + name)


def check_tree(tree):
    # Tracked files (including files added with git add -f) bypass .gitignore.
    for entry in filter(None, git("ls-tree", "-r", "-z", tree).split("\0")):
        info, name = entry.split("\t", 1)
        if not info.startswith(("100644 blob ", "100755 blob ")):
            raise ValueError("Недопустимый объект в исходниках: " + name)
        check_path(name)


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
            check_path(name)
            new.append(name)
        if new:
            git("--literal-pathspecs", "add", "--", *new, index=index)
        tree = git("write-tree", index=index)
        check_tree(tree)
        return tree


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


def public_commit(tree, message, gh_path):
    # Only the public branch can be a parent. Never push private commit ancestry.
    git("fetch", "--no-tags", "--no-write-fetch-head", PUBLIC_URL, MAIN + ":" + PUBLIC_MAIN, gh_path=gh_path)
    parent = git("rev-parse", PUBLIC_MAIN)
    if git("rev-parse", parent + "^{tree}") == tree and git("show", "-s", "--format=%s", parent) == message:
        return parent  # --prepared retry after a successful push
    return git("-c", "user.name=Keracy", "-c", "user.email=30895419+Keracy@users.noreply.github.com",
               "commit-tree", tree, "-p", parent, "-m", message)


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
    public = json.loads(gh("api", "repos/" + PUBLIC_REPO, "--hostname", "github.com", capture=True))
    if (public["full_name"] != PUBLIC_REPO or public["visibility"] != "public"
            or public["id"] != 1504441531 or public["default_branch"] != "main"):
        raise ValueError("Проверьте публичный репозиторий " + PUBLIC_REPO)
    tree = git("rev-parse", commit + "^{tree}")
    check_tree(tree)
    tag = "refs/tags/v" + version
    current_tag = git("for-each-ref", "--format=%(objectname)", tag)
    if current_tag and git("rev-parse", tag + "^{commit}") != commit:
        raise ValueError("Локальный тег v" + version + " уже указывает на другой коммит.")
    public_head = public_commit(tree, "Genesect " + version, gh_path)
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
    print(f"Публикация исходников в {PUBLIC_REPO} · main и v{version}", flush=True)
    try:
        git("push", "--atomic", "--no-follow-tags", PUBLIC_URL, public_head + ":" + MAIN,
            public_head + ":" + tag, gh_path=gh_path)
    except subprocess.CalledProcessError as error:
        raise RuntimeError(f"Публичные исходники не отправлены. Проверьте main и тег v{version}, "
                           f"затем повторите Release.cmd --prepared {version}") from error

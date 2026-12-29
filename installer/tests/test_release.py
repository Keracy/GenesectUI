"""No real GitHub calls. Exercise the exact publication routes and asset policy."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import release as r
import release_sources as sources


class PublishTests(unittest.TestCase):
    def test_showcase_allows_only_flat_jpg_paths(self):
        sources.check_path("assets/showcase/fox-a.jpg")
        for path in ("assets/showcase/other/file.jpg", "assets/showcase/.env", "assets/showcase/a.py",
                     "assets/showcase/../other.jpg", "assets/private/file.jpg"):
            with self.assertRaises(ValueError):
                sources.check_path(path)

    def test_check_files_are_allowed_individually(self):
        for path in (".editorconfig", ".github/workflows/check.yml", "Check.cmd"):
            sources.check_path(path)
        for path in (".github/workflows/other.yml", ".github/token.txt", ".env", "desktop/.env.py"):
            with self.assertRaises(ValueError):
                sources.check_path(path)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.out = Path(tmp.name)
        self.asset = self.out/"app.zip"
        self.asset.write_bytes(b"example")
        (self.out/"notes.txt").write_text("Notes",encoding="utf-8")
        self.config = {"repository":r.UPDATE_ID, "download_repository":r.REPO}
        self.calls = []
        self.tags = []
        send = patch.object(sources, "publish", side_effect=lambda *args: self.calls.append(("sources", "push")))
        self.push = send.start()
        self.addCleanup(send.stop)

    def gh(self,*args,**kwargs):
        self.calls.append(args)
        if args[:2]==("api","user"):
            return "Keracy\n"
        self.assertIn(r.REPO,args)
        if args[1]=="list":
            return json.dumps([{"tagName":v} for v in self.tags])
        if args[1]=="view":
            return '{"assets":[]}'

    def publish(self,v):
        release = dict(version=v,notes="Notes",date="2026-12-20",channel="beta" if "-" in v else "stable",
                       app=r.descriptor(self.asset,v))
        with patch.object(r,"gh",self.gh),patch.object(r,"sign",return_value={"payload":"test"}):
            r.publish(self.out,self.config,release,[self.asset])

    def test_first_stable(self):
        self.publish("0.1.0")
        self.assertEqual(self.calls[-3], ("sources", "push"))
        create,feed = self.calls[-2:]
        self.assertIn("--latest",create)
        self.assertIn("--verify-tag",create)
        self.assertIn("Keracy/GenesectUI",create)
        self.assertIn(self.asset,create)
        self.assertIn(self.out/"stable.json",feed)
        self.assertIn("--prerelease",feed)
        self.assertEqual(feed[:3],("release","create","updates"))

    def test_beta_does_not_replace_stable(self):
        self.tags=["updates","v0.1.0"]
        self.publish("0.2.0-beta.1")
        self.push.assert_called_once()
        create,feed = self.calls[-2:]
        self.assertIn("--prerelease",create)
        self.assertIn(self.out/"beta.json",feed)
        self.assertEqual(feed[:3],("release","upload","updates"))
        self.assertNotIn(self.out/"stable.json",feed)

    def test_notes_and_asset_hash_must_match(self):
        meta = dict(notes="Notes",version="0.1.0",app=r.descriptor(self.asset,"0.1.0"))
        self.asset.write_bytes(b"tampered")
        with self.assertRaises(ValueError):
            r.verify_assets(self.out,meta,[self.asset])

    def test_existing_tag_not_overwritten(self):
        self.tags=["v0.1.0"]
        with self.assertRaises(ValueError):
            self.publish("0.1.0")
        self.assertFalse(any(args[1]=="create" for args in self.calls))
        self.push.assert_not_called()

    def test_source_error_stops_public_release(self):
        self.push.side_effect = ValueError("source push failed")
        with self.assertRaisesRegex(ValueError, "source push failed"):
            self.publish("0.1.1")
        self.assertFalse(any(args[1] in ("create", "upload") for args in self.calls))

    def test_prepared_local_and_decline_are_offline(self):
        out = self.out / "out" / "v0.1.1"
        out.mkdir(parents=True)
        asset = out / "app.zip"
        asset.write_bytes(b"example")
        (out / "notes.txt").write_text("Notes")
        release = dict(version="0.1.1", notes="Notes", app=r.descriptor(asset, "0.1.1"),
                       source_commit="a"*40, channel="stable")
        with patch.object(r, "HERE", self.out), patch.object(r.updates, "verify", return_value=release), \
                patch.object(r, "gh", self.gh), patch.object(r, "sign", return_value={}):
            for flag in (["--local"], []):
                with patch.object(sys, "argv", ["release", "--prepared", "0.1.1", *flag]), \
                        patch("builtins.input", return_value="NO"):
                    r.main()
            self.assertFalse(self.calls)
            with patch.object(sys, "argv", ["release", "--prepared", "0.1.1", "--publish"]):
                r.main()
            self.push.assert_called_once_with(release, self.gh, r.GH)

    def test_runtime_accepts_public_ca_store_but_rejects_private_keys(self):
        cert="Backend/python_embeded/Lib/site-packages/certifi/cacert.pem"
        path=self.out/cert
        path.parent.mkdir(parents=True)
        path.write_text("test")
        with patch.object(r,"ROOT",self.out),patch.object(r.build,"runtime",return_value=[cert]):
            r.package(self.out/"runtime.zip","runtime","0.1.0")
        with patch.object(r.build,"runtime",return_value=["Backend/client/private.pem"]):
            with self.assertRaises(ValueError):
                r.package(self.out/"runtime.zip","runtime","0.1.0")


class SourceTests(unittest.TestCase):
    """Run real Git operations against a single disposable, offline origin."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / "work"
        self.root.mkdir()
        self.remote = (Path(tmp.name) / "public.git").as_posix()
        for attr, value in (("ROOT", self.root), ("URL", self.remote)):
            p = patch.object(sources, attr, value)
            p.start()
            self.addCleanup(p.stop)
        self.git = sources.git
        self.git("init", "-q", "-b", "main")
        self.git("config", "user.name", "Test")
        self.git("config", "user.email", "test@example.org")
        self.git("config", "core.autocrlf", "false")
        self.git("init", "--bare", "-q", "-b", "main", self.remote)
        self.git("remote", "add", "origin", self.remote)
        (self.root / ".gitignore").write_bytes((r.ROOT / ".gitignore").read_bytes())
        self.file = self.root / "example.py"
        self.file.write_text("before")
        self.git("add", ".")
        self.git("commit", "-qm", "base")
        self.base = sources.main_head()
        self.git("push", "-q", "origin", "main")
        self.before = self.git("ls-remote", "origin")
        self.file.write_text("build")
        self.release = {"version":"0.1.1"}

    def prepare(self):
        self.release["source_commit"] = sources.snapshot("0.1.1", self.base, sources.source_tree())

    def publish(self, **overrides):
        def gh(*args, **kwargs):
            self.assertEqual(args, ("api", "repos/Keracy/GenesectUI", "--hostname", "github.com"))
            repo = dict(full_name="Keracy/GenesectUI", visibility="public", default_branch="main", id=1504441531)
            return json.dumps({**repo, **overrides})
        sources.publish(self.release, gh, r.GH)

    def test_delayed_snapshot_and_atomic_retry(self):
        for name in ("desktop/new.js", "desktop/genesect/styles/cel.webp", "assets/workspace.png",
                     "desktop/.env.local", "installer/out/app.zip",
                     "desktop/dist/app.js", "AI_Models/key.json", "desktop/secret.dpapi"):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("test")
        self.prepare()
        self.assertEqual(self.git("rev-parse", "HEAD"), self.base)
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")
        self.assertEqual(self.git("ls-remote", "origin"), self.before)
        self.file.write_text("later edits")
        with patch.object(sources, "git", wraps=self.git) as commands:
            self.publish()
        pushes = [call.args for call in commands.call_args_list if call.args[0] == "push"]
        commit = self.release["source_commit"]
        self.assertEqual(pushes, [("push", "--atomic", "--no-follow-tags", "origin",
                                   commit + ":refs/heads/main", commit + ":refs/tags/v0.1.1")])
        self.publish()
        self.assertEqual(sources.main_head(), commit)
        self.assertEqual(self.git("rev-parse", "refs/genesect/builds/v0.1.1"), commit)
        self.assertEqual(self.git("rev-parse", "refs/tags/v0.1.1"), commit)
        self.assertEqual(self.git("show", "-s", "--format=%P", commit), self.base)
        self.assertEqual(self.git("show", "-s", "--format=%ae", commit), "30895419+Keracy@users.noreply.github.com")
        self.assertEqual(self.file.read_text(), "later edits")
        self.assertEqual(self.git("diff", "--cached", "--name-only"), "")
        self.assertEqual(self.git("status", "--short"), " M example.py")
        for ref in ("refs/heads/main", "refs/tags/v0.1.1"):
            remote = ("--git-dir=" + self.remote,)
            self.assertEqual(self.git(*remote, "rev-parse", ref), self.release["source_commit"])
            self.assertEqual(self.git(*remote, "show", ref + ":example.py"), "build")
            self.assertEqual(self.git(*remote, "ls-tree", "-r", "--name-only", ref).splitlines(),
                             [".gitignore", "assets/workspace.png", "desktop/genesect/styles/cel.webp",
                              "desktop/new.js", "example.py"])

    def test_wrong_repository_or_extra_push_url_blocked(self):
        self.prepare()
        for wrong in (dict(visibility="private"), dict(id=1), dict(default_branch="other"),
                      dict(full_name="other/GenesectUI")):
            with self.subTest(**wrong), self.assertRaises(ValueError):
                self.publish(**wrong)
        with patch.object(sources, "URL", "wrong"), self.assertRaises(ValueError):
            self.publish()
        self.git("remote", "set-url", "--add", "--push", "origin", self.remote)
        self.git("remote", "set-url", "--add", "--push", "origin", self.remote + "-other")
        with self.assertRaisesRegex(ValueError, "origin"):
            self.publish()
        self.assertEqual(sources.main_head(), self.base)
        self.assertEqual(self.git("ls-remote", "origin"), self.before)

    def test_conflicting_tag_does_not_push_branch(self):
        self.prepare()
        self.git("push", "-q", "origin", self.base + ":refs/tags/v0.1.1")
        with self.assertRaisesRegex(RuntimeError, "--prepared 0.1.1"):
            self.publish()
        self.assertEqual(self.git("--git-dir=" + self.remote, "rev-parse", "main"), self.base)

    def test_remote_main_advanced_does_not_push_tag(self):
        self.prepare()
        other = self.git("commit-tree", self.git("write-tree"), "-p", self.base, "-m", "Concurrent change")
        self.git("push", "-q", "origin", other + ":refs/heads/main")
        with self.assertRaisesRegex(RuntimeError, "--prepared 0.1.1"):
            self.publish()
        self.assertEqual(self.git("--git-dir=" + self.remote, "rev-parse", "main"), other)
        self.assertEqual(self.git("ls-remote", "origin", "refs/tags/v0.1.1"), "")

    def test_prepared_commit_cannot_publish_force_added_credentials(self):
        (self.root / "credentials.json").write_text("{}")
        self.git("add", "-f", "credentials.json")
        self.git("commit", "-qm", "ignored file")
        self.release["source_commit"] = sources.main_head()
        with self.assertRaisesRegex(ValueError, "credentials.json"):
            self.publish()
        self.assertEqual(self.git("ls-remote", "origin"), self.before)

    def test_staged_changes_not_overwritten(self):
        self.prepare()
        self.file.write_text("staged later")
        self.git("add", "example.py")
        with self.assertRaisesRegex(ValueError, "индекс Git"):
            self.publish()
        self.assertEqual(self.git("show", ":example.py"), "staged later")
        self.assertEqual(sources.main_head(), self.base)

    def test_changed_during_build(self):
        tree = sources.source_tree()
        self.file.write_text("after")
        with self.assertRaisesRegex(ValueError, "во время сборки"):
            sources.snapshot("0.1.1", self.base, tree)

    def test_version_sync_including_rust_lock(self):
        desktop = self.root / "desktop"
        for name in ("package.json", "package-lock.json", "src-tauri/tauri.conf.json",
                     "src-tauri/Cargo.toml", "src-tauri/Cargo.lock"):
            target = desktop / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((r.DESKTOP / name).read_bytes())
        with patch.object(r, "DESKTOP", desktop):
            r.sync_version("1.2.3-beta.1")
        for name in ("package.json", "package-lock.json", "src-tauri/tauri.conf.json"):
            self.assertEqual(r.updates.read_json(desktop / name)["version"], "1.2.3-beta.1")
        for name in ("Cargo.toml", "Cargo.lock"):
            contents = (desktop / "src-tauri" / name).read_text(encoding="utf-8")
            self.assertIn('name = "genesect"\nversion = "1.2.3-beta.1"', contents)

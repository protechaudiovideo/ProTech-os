"""Install a pinned, verified Feedback worker for this login. No stored secrets."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import tempfile

LABEL = "com.protech.feedback-codex"
REMOTE = "https://github.com/protechaudiovideo/ProTech-os.git"
FILES = ["scripts/release-tree.sh", ".github/workflows/release.yml"] + [
    "scripts/feedback-codex/" + name + ".mjs" for name in ("runner", "codex", "transport", "workspace", "publish")
]
HOME = Path.home()
BASE = HOME / "Library" / "Application Support" / "ProTech" / "FeedbackWorker"
PLIST = HOME / "Library" / "LaunchAgents" / (LABEL + ".plist")
DOMAIN = "gui/" + str(os.getuid())


def output(*args, cwd=None):
    return subprocess.check_output(args, cwd=cwd, stdin=subprocess.DEVNULL, timeout=45).decode().strip()


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def binary(tool):
    found = shutil.which(tool)
    require(found, "Missing required program " + tool)
    return Path(found).resolve()


def configuration(node, codex, pg, browser, directory):
    paths = [node.parent, HOME / ".local/bin", codex.parent, pg.parent, "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
    return {
        "Label": LABEL, "RunAtLoad": True, "KeepAlive": True, "ThrottleInterval": 60,
        # A background-priority launchd job throttles the browser and disk
        # traffic enough to exceed normal navigation and sign-in timeouts.
        # The idle worker sleeps between checks. Use normal priority on a job.
        "ProcessType": "Standard", "LimitLoadToSessionType": "Aqua", "Umask": 0o077,
        "WorkingDirectory": str(directory),
        "ProgramArguments": [str(node), str(directory / "scripts/feedback-codex/runner.mjs"),
                             "--repo", str(directory), "--root", str(BASE / "state")],
        "EnvironmentVariables": {
            "HOME": str(HOME), "USER": HOME.name, "PATH": os.pathsep.join(map(str, paths)),
            "PW_CHROMIUM_PATH": str(browser),
            "PLAYWRIGHT_BROWSERS_PATH": str(HOME / "Library/Caches/ms-playwright"),
            "GIT_TERMINAL_PROMPT": "0", "LANG": "en_US.UTF-8",
        },
        "StandardOutPath": str(BASE / "events.log"), "StandardErrorPath": str(BASE / "errors.log"),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install", action="store_true", help="Install from a clean, verified main checkout.")
    args = parser.parse_args()
    os.umask(0o077)
    repo = Path(__file__).resolve().parents[2]
    require(os.uname().sysname == "Darwin" and os.getuid() > 0, "Run as the signed-in Mac user.")
    node, codex, pg = map(binary, ("node", "codex", "initdb"))
    require(output(node, "--version").startswith("v22."), "Select Node 22.")
    require(all(binary(t).parent == pg.parent for t in ("pg_ctl", "postgres")), "Select one PostgreSQL toolchain.")
    browser = Path(os.getenv("PW_CHROMIUM_PATH", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
    require(browser.is_file(), "Install a local Chromium browser for test fixtures.")
    check = subprocess.run([codex, "login", "status"], capture_output=True, timeout=20)
    require(check.returncode == 0 and b"Logged in using ChatGPT" in check.stdout+check.stderr, "Sign in to Codex with ChatGPT.")
    helper = HOME / ".codex/protech-os/ProTechLogin.app/Contents/MacOS/ProTechLogin"
    require(subprocess.run([helper, "--check"], capture_output=True, timeout=10).returncode == 0, "Connect the existing ProTech OS Keychain helper.")
    for path in FILES[2:]:
        subprocess.run([node, "--check", repo / path], check=True)
    require(codex == (HOME / ".local/bin/codex").resolve(), "Use the signed-in Codex CLI.")
    output(node, "--input-type=module", "-e",
           "import {withGitHub} from './scripts/feedback-codex/publish.mjs'; await withGitHub(async()=>{},new AbortController().signal)",cwd=repo)
    sha = output("git", "rev-parse", "HEAD", cwd=repo)
    require(re.fullmatch("[a-f0-9]{40}", sha), "Expected a Git revision.")
    pinned = BASE / "versions" / sha
    plist = plistlib.dumps(configuration(node, codex, pg, browser, pinned))
    if not args.install:
        print("Worker prerequisites and configuration passed. No service installed.")
        return
    require(not PLIST.exists() and not PLIST.is_symlink(), "Stop and retire the existing worker before replacing it.")
    require(not subprocess.run(["launchctl","print",DOMAIN+"/"+LABEL],capture_output=True).returncode == 0, "A worker is already loaded.")
    require(output("git", "remote", "get-url", "origin", cwd=repo).removesuffix(".git") == REMOTE.removesuffix(".git"), "Unexpected origin.")
    require(output("git", "ls-remote", "--heads", REMOTE, "main", cwd=repo).split()[0] == sha, "Install only from the current main revision.")
    require(re.fullmatch("Release verified demo [a-f0-9]{40}", output("git", "log","-1","--format=%s",cwd=repo)), "Install a verified release.")
    # Read-only connection check before enabling a process capable of claiming work.
    health = json.loads(output(node, "--input-type=module", "-e",
        "const r=await fetch('https://os.protechaudiovideo.com/api/health',{redirect:'error'});"
        "console.log(JSON.stringify([r.ok&&(await r.json()).ok,r.headers.get('X-ProTech-Commit')]))",cwd=repo))
    require(health == [True,sha], "The intended production revision is not serving live requests.")
    require(not output("git","status","--porcelain","--",*FILES,cwd=repo), "Use a clean worker checkout.")
    output(node,"--input-type=module","-e",
           "import {createTransport} from './scripts/feedback-codex/transport.mjs'; await createTransport().pending()",cwd=repo)
    BASE.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(not BASE.is_symlink() and BASE.stat().st_uid == os.getuid() and BASE.stat().st_mode & 0o077 == 0,"Use a private worker folder.")
    pinned.parent.mkdir(mode=0o700,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=pinned.parent) as tmp:
        work = Path(tmp) / "service"
        output("git","init","--quiet","--template=",work)
        output("git","remote","add","origin",REMOTE,cwd=work)
        for item in FILES:
            dest = work / item
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(subprocess.check_output(["git","show",sha+":"+item],cwd=repo))
        if not pinned.exists():
            work.rename(pinned)
        else:
            require(all((work/f).read_bytes() == (pinned/f).read_bytes() for f in FILES), "A different worker is already installed.")
    PLIST.parent.mkdir(parents=True,exist_ok=True)
    with PLIST.open("xb") as stream:
        stream.write(plist)
    try:
        output("plutil","-lint",PLIST)
        output("launchctl","bootstrap",DOMAIN,PLIST)
    except Exception:
        PLIST.unlink()
        raise
    print("Loaded " + LABEL + " for the signed-in user. Verify the service and read a real job back.")


if __name__ == "__main__":
    main()

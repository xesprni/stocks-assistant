"""受限本地工具的 OS 进程入口。"""

import os
import shutil
import sys
from pathlib import Path


def sandboxed_argv(argv: list[str], cwd: str) -> list[str]:
    if os.geteuid() == 0:
        raise PermissionError("Local tools require an unprivileged service account")
    if sys.platform == "darwin" and Path("/usr/bin/sandbox-exec").is_file():
        profile = """(version 1)(deny default)(import "dyld-support.sb")(allow mach-bootstrap)(allow process-exec process-fork)(allow signal (target self))
            (allow file-read-metadata)(allow file-read* file-map-executable (subpath "/usr/bin") (subpath "/bin") (subpath "/usr/lib")
                (subpath "/System/Library") (literal "/dev/null") (subpath (param "WORKSPACE")))
            (allow sysctl-read)(allow file-write* (subpath (param "WORKSPACE")) (literal "/dev/null"))"""
        return ["/usr/bin/sandbox-exec", "-D", f"WORKSPACE={cwd}", "-p", profile, *argv]
    bwrap = shutil.which("bwrap", path="/usr/bin:/bin")
    if sys.platform == "linux" and bwrap:
        args = [bwrap, "--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL"]
        for path in ("/usr", "/bin", "/lib", "/lib64"):
            if os.path.exists(path):
                args += ["--ro-bind", path, path]
        return [
            *args,
            "--tmpfs",
            "/tmp",
            "--dev",
            "/dev",
            "--bind",
            cwd,
            cwd,
            "--chdir",
            cwd,
            "--setenv",
            "HOME",
            cwd,
            "--",
            *argv,
        ]
    raise PermissionError("No supported process sandbox available")

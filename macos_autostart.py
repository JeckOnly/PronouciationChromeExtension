"""Register and consume the macOS per-user, on-demand scoring socket."""
import ctypes
import os
import plistlib
import socket
import subprocess
from pathlib import Path
from tempfile import NamedTemporaryFile

ROOT = Path(__file__).resolve().parent
LABEL = "local.pronunciada.scoring"
SOCKET_NAME = "Scoring"
ADDRESS = ("127.0.0.1", 8765)


def launchd_listener():
    # launch_activate_socket returns an allocated array of owned file descriptors.
    lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
    int_ptr = ctypes.POINTER(ctypes.c_int)
    lib.launch_activate_socket.argtypes = [
        ctypes.c_char_p, ctypes.POINTER(int_ptr), ctypes.POINTER(ctypes.c_size_t),
    ]
    lib.free.argtypes = [ctypes.c_void_p]
    lib.free.restype = None
    fds, count = int_ptr(), ctypes.c_size_t()
    error = lib.launch_activate_socket(SOCKET_NAME.encode(), ctypes.byref(fds), ctypes.byref(count))
    if error:
        raise OSError(error, os.strerror(error))
    try:
        if count.value != 1:
            for index in range(count.value):
                os.close(fds[index])
            raise RuntimeError("launchd 必须提供一个本机评分端口")
        listener = socket.socket(fileno=fds[0])
    finally:
        lib.free(fds)
    if listener.getsockname() != ADDRESS:
        listener.close()
        raise RuntimeError("launchd 提供的评分服务地址不正确")
    listener.setblocking(True)
    return listener


def install():
    from server import load_app

    domain = f"gui/{os.getuid()}"
    service = f"{domain}/{LABEL}"
    plist = Path.home() / "Library" / "LaunchAgents" / f"{LABEL}.plist"
    config = plistlib.dumps({
        "Label": LABEL,
        "ProgramArguments": [str(ROOT / ".venv/bin/python"), str(ROOT / "server.py"), "--launchd"],
        "Sockets": {SOCKET_NAME: {
            "SockFamily": "IPv4", "SockNodeName": ADDRESS[0], "SockServiceName": str(ADDRESS[1]),
        }},
        "StandardErrorPath": str(ROOT / ".cache/autostart.log"),
    })
    loaded = subprocess.run(["launchctl", "print", service], capture_output=True).returncode == 0
    if loaded and plist.exists() and plist.read_bytes() == config:
        # A running process may still have the previous library and handler in memory.
        subprocess.run(["launchctl", "kickstart", "-k", service], check=True)
        print("已重新加载按需启动的评分服务。")
        return
    if not loaded:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                probe.bind(ADDRESS)
            except OSError as error:
                raise SystemExit(f"无法使用本机评分端口 8765（{error}）。如果手动评分服务正在运行，请先停止再安装。")
    # Finish downloads in the installer, where the user can see progress or retry.
    load_app()
    plist.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=plist.parent, delete=False) as tmp:
        tmp.write(config)
    try:
        if loaded:
            subprocess.run(["launchctl", "bootout", service], check=True)
        os.replace(tmp.name, plist)
        subprocess.run(["launchctl", "bootstrap", domain, str(plist)], check=True)
    finally:
        Path(tmp.name).unlink(missing_ok=True)
    print("按需启动已安装。打开扩展侧边栏即可使用评分服务。")


if __name__ == "__main__":
    install()

import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from xml.etree import ElementTree as ET

TASK_NAME = "B-feed Collector"
NS = "http://schemas.microsoft.com/windows/2004/02/mit/task"


def run_windows(command, *arguments):
    executable = shutil.which(command)
    if not executable:
        raise RuntimeError(f"{command} を見つけられません")
    process = subprocess.run(
        [executable, *arguments], stdin=subprocess.DEVNULL, capture_output=True, check=False,
    )
    if process.returncode:
        details = process.stderr or process.stdout
        raise RuntimeError(details.decode("cp932", errors="replace").strip() or f"{command} の実行に失敗しました")
    return process.stdout


def task_xml(sid, distribution, root, interpreter, data, interval, windows_wsl, embeddings=False):
    now = datetime.now().astimezone() + timedelta(minutes=1)
    command = [
        "--distribution", distribution, "--cd", str(root), "--exec", str(interpreter),
        "-m", "b_feed", "--data-dir", str(data), "collect", "--min-interval", str(interval * 60),
    ]
    if embeddings:
        command.append("--embeddings")

    def add(parent, tag, value=None, **attrs):
        node = ET.SubElement(parent, tag, attrs)
        node.text = value
        return node

    task = ET.Element("Task", version="1.2", xmlns=NS)
    add(add(task, "RegistrationInfo"), "Description", "WSL 内で B-feed の公開情報を収集します。")
    triggers = add(task, "Triggers")
    logon = add(triggers, "LogonTrigger")
    add(logon, "UserId", sid)
    periodic = add(triggers, "TimeTrigger")
    add(add(periodic, "Repetition"), "Interval", f"PT{interval}H")
    add(periodic, "StartBoundary", now.isoformat(timespec="seconds"))
    principal = add(add(task, "Principals"), "Principal", id="Collector")
    add(principal, "UserId", sid)
    add(principal, "LogonType", "InteractiveToken")
    add(principal, "RunLevel", "LeastPrivilege")
    settings = add(task, "Settings")
    add(settings, "MultipleInstancesPolicy", "IgnoreNew")
    add(settings, "StartWhenAvailable", "true")
    add(settings, "ExecutionTimeLimit", "PT1H")
    execution = add(add(task, "Actions", Context="Collector"), "Exec")
    add(execution, "Command", windows_wsl)
    add(execution, "Arguments", subprocess.list2cmdline(command))
    return ET.tostring(task, encoding="utf-16", xml_declaration=True)


def schedule(data, distribution, interval, embeddings, register, output):
    distribution = distribution or os.environ.get("WSL_DISTRO_NAME")
    if not distribution:
        raise RuntimeError("WSL のディストリビューション名を --distribution で指定してください")
    if not 1 <= interval <= 24:
        raise RuntimeError("収集間隔は１〜24時間の範囲で指定してください")
    sid_match = re.search(rb"S-1-[0-9-]+", run_windows("whoami.exe", "/user", "/fo", "csv", "/nh"))
    if sid_match is None:
        raise RuntimeError("Windows ユーザーの SID を確認できません")
    sid = sid_match.group().decode("ascii")
    executable = shutil.which("wsl.exe")
    if not executable:
        raise RuntimeError("wsl.exe を見つけられません")
    windows_wsl = run_windows("wslpath", "-w", executable).decode().strip()
    xml = task_xml(
        sid, distribution, Path(__file__).resolve().parent.parent,
        Path(sys.executable).absolute(), data.resolve(), interval, windows_wsl, embeddings,
    )
    if output:
        output.write_bytes(xml)
    if register:
        with tempfile.TemporaryDirectory(prefix="b-feed-task-") as directory:
            path = Path(directory) / "collector.xml"
            path.write_bytes(xml)
            windows_path = run_windows("wslpath", "-w", str(path)).decode().strip()
            run_windows("schtasks.exe", "/Create", "/TN", TASK_NAME, "/XML", windows_path)
        print(f"Windows 自動収集タスク「{TASK_NAME}」を登録しました。")
    else:
        print("自動収集の設定を確認しました。登録は --register を付けて実行してください。")
    return 0

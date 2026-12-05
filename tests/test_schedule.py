from pathlib import Path
from xml.etree import ElementTree as ET

from b_feed.schedule import NS, task_xml


def test_task_wakes_wsl_independently_of_web_server():
    root = Path("/home/test/B feed")
    document = ET.fromstring(task_xml(
        "S-1-1-0", "Ubuntu-24.04", root, root / ".venv/bin/python",
        root / "data", 3, r"C:\Windows\System32\wsl.exe",
    ))
    ns = {"t": NS}
    assert document.findtext("t:Principals/t:Principal/t:LogonType", namespaces=ns) == "InteractiveToken"
    assert document.findtext("t:Triggers/t:LogonTrigger/t:UserId", namespaces=ns) == "S-1-1-0"
    assert document.findtext("t:Triggers/t:TimeTrigger/t:Repetition/t:Interval", namespaces=ns) == "PT3H"
    assert document.findtext("t:Settings/t:StartWhenAvailable", namespaces=ns) == "true"
    arguments = document.findtext("t:Actions/t:Exec/t:Arguments", namespaces=ns)
    assert '--cd "/home/test/B feed"' in arguments
    assert "collect --min-interval 180" in arguments
    assert "--embeddings" not in arguments

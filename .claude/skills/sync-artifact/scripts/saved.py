"""Saves the .xlsx export of a Sheet, for when the connector answers with its bytes and saves no file.
Claude Code keeps every tool answer in the log of the session, so the bytes are copied from there.
Nothing else in the log is printed or kept. Usage: python3 -I saved.py SHEET_URL REVISION OUT.xlsx"""
import base64, glob, io, json, os, re, sys, zipfile

if len(sys.argv) != 4:
    sys.exit(__doc__)
url, revision, out = sys.argv[1:]


def sheet_id(link):
    found = re.search(r"/artifact/(?:[^/?#]*-)?([A-Za-z0-9]+)/?(?:[?#].*)?$", link or "")
    return found and found[1]


def exports(value):
    """Every export of this Sheet at this revision, wherever it is in a tool's answer."""
    if isinstance(value, str) and "bytes_b64" in value and value.lstrip().startswith("{"):
        try:
            value = json.loads(value)
        except ValueError:
            return
    if isinstance(value, dict):
        data, frame = value.get("data"), value.get("frame")
        if isinstance(data, dict) and isinstance(frame, dict) and data.get("format") == "xlsx" and "bytes_b64" in data:
            if sheet_id(frame.get("url")) == wanted and str(value.get("rev")) == revision:
                yield data
        value = list(value.values())
    if isinstance(value, list):
        for part in value:
            yield from exports(part)


wanted = sheet_id(url) or sys.exit(f"This is not a link to a Claude artifact: {url}")
home = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
root = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../.."))
logs = glob.glob(os.path.join(glob.escape(home), "projects", re.sub(r"[^A-Za-z0-9]", "-", root), "*.jsonl"))
session = os.environ.get("CLAUDE_CODE_SESSION_ID")
own = [log for log in logs if session and os.path.basename(log) == f"{session}.jsonl"]
# Without the session's ID, the log that was written last is the one of this session.
log = (own or sorted(logs, key=os.path.getmtime)[-1:] or [None])[0] or sys.exit("There is no session log for this folder.")

last = None
with open(log, encoding="utf8") as lines:
    for line in lines:
        if "bytes_b64" not in line:
            continue
        try:
            message = json.loads(line).get("message")
        except ValueError:
            continue
        for last in exports(message.get("content") if isinstance(message, dict) else None):
            pass
if not last:
    sys.exit(f"The session log has no export of this Sheet at revision {revision}. Export it first.")
try:
    raw = base64.b64decode(last["bytes_b64"], validate=True)
    whole = len(raw) == last["bytes"] and zipfile.ZipFile(io.BytesIO(raw)).testzip() is None
except (ValueError, zipfile.BadZipFile):
    whole = False
if not whole:
    sys.exit("The export in the session log is not whole. Ask the user to download the Sheet as .xlsx.")
with open(out, "wb") as file:
    file.write(raw)
print(f"Saved {out}, revision {revision}, {len(raw)} bytes")

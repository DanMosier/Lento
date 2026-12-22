"""Uploads library.json straight to Google Drive, so the app sees a rebuild within seconds instead of waiting for
Google Drive for Desktop, which can fall far behind on a large file that changes often.

Once the PC is signed in (`lento-library drive-login`, once), every rebuild goes like this:

- the index is kept on the PC in app_dir()/library.json (the tray icon reads it for piece names);
- it is uploaded to a file the watcher made itself, "library.json" in a Drive folder "Lento app data". The
  sign-in asks only for drive.file, so it can reach the files it made and nothing else in your Drive;
- Drive's checksum of the upload is compared with the PC's copy; a mismatch is uploaded once more, and if it
  still doesn't match the old way is used for that rebuild (library.json in the library folder, through Drive for
  Desktop);
- requests/_live_index.json in the library folder says which Drive file it is, so the app can find it. The app
  reads whichever of the two library files is newer.

Not signed in, nothing changes: library.json is written into the library folder as before.

Only the Python standard library is used: the watcher updates itself with git pull, which doesn't install new
packages.
"""

from __future__ import annotations

import base64
import hashlib
import http.server
import json
import os
import secrets
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
from pathlib import Path

SCOPE = "https://www.googleapis.com/auth/drive.file"
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
FILES_URL = "https://www.googleapis.com/drive/v3/files"
UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files"
FOLDER_NAME = "Lento app data"
FILE_NAME = "library.json"
POINTER = "_live_index.json"  # in requests/: which Drive file the live index is, for the app
CLIENT = "drive-client.json"  # the "Desktop app" OAuth client downloaded from Google Cloud Console
TOKEN = "drive-token.json"  # the refresh token from drive-login; stays on this PC
STATE = "drive-state.json"  # the Drive ids of the folder and file this PC made
TIMEOUT = 60  # seconds for one request to Google


class DriveError(Exception):
    pass


def app_dir() -> Path:
    """Where this PC keeps its own Lento files, outside Google Drive: %LOCALAPPDATA%\\Lento on Windows.
    LENTO_APP_DIR overrides it (tests)."""
    if os.environ.get("LENTO_APP_DIR"):
        return Path(os.environ["LENTO_APP_DIR"])
    base = os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(base) / "Lento"


def local_index() -> Path:
    return app_dir() / FILE_NAME


def _read(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=1) + "\n", encoding="utf-8")
    tmp.replace(path)


def signed_in() -> bool:
    """drive-login has been done on this PC (a refresh token and the client it belongs to are there)."""
    return bool(_read(app_dir() / TOKEN).get("refresh_token")) and bool(_client())


def _client() -> dict:
    """{"client_id", "client_secret"} from the downloaded client file (its "installed" section)."""
    data = _read(app_dir() / CLIENT)
    sec = data.get("installed") or data.get("web") or data
    if isinstance(sec, dict) and sec.get("client_id"):
        return {"client_id": str(sec["client_id"]), "client_secret": str(sec.get("client_secret", ""))}
    return {}


def _post_form(url: str, fields: dict) -> dict:
    body = urllib.parse.urlencode(fields).encode()
    req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
            return json.loads(res.read().decode())
    except urllib.error.HTTPError as e:
        raise DriveError(f"Google sign-in answered {e.code}: {e.read().decode(errors='replace')[:300]}") from e
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise DriveError(f"couldn't reach Google sign-in: {e}") from e


# ---- signing in (once) ----


def login(client_file: Path | None = None, open_browser: bool = True) -> str:
    """Signs this PC in to Google Drive for the live index: opens the browser at Google's consent page, waits for
    the answer on a local port and keeps the refresh token in app_dir(). `client_file` is the OAuth client JSON
    downloaded from Google Cloud Console (type "Desktop app"); it is copied to app_dir() the first time."""
    d = app_dir()
    d.mkdir(parents=True, exist_ok=True)
    if client_file:
        data = _read(Path(client_file))
        if not data:
            raise DriveError(f"{client_file} isn't an OAuth client file (download it from Google Cloud Console)")
        _write(d / CLIENT, data)
    client = _client()
    if not client:
        raise DriveError("no OAuth client yet: run drive-login with --client <the JSON you downloaded>")
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(48)).rstrip(b"=").decode()
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    state = secrets.token_urlsafe(16)
    got: dict = {}

    class Answer(http.server.BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # the name http.server calls
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            if "code" in q or "error" in q:
                got.update({k: v[0] for k, v in q.items()})
            ok = "code" in q and q.get("state", [""])[0] == state
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            msg = "Lento is signed in to Google Drive. You can close this tab." if ok else "Sign-in didn't work: go back to the PC window."
            self.wfile.write(f"<!doctype html><p style='font:18px sans-serif'>{msg}</p>".encode())

        def log_message(self, *args) -> None:
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Answer)
    redirect = f"http://127.0.0.1:{server.server_port}/"
    url = AUTH_URL + "?" + urllib.parse.urlencode({
        "client_id": client["client_id"], "redirect_uri": redirect, "response_type": "code", "scope": SCOPE,
        "state": state, "code_challenge": challenge, "code_challenge_method": "S256",
        "access_type": "offline", "prompt": "consent",
    })
    print("Opening your browser to sign in to Google Drive. If it doesn't open, paste this address into it:")
    print(url, flush=True)
    if open_browser:
        webbrowser.open(url)
    t = threading.Thread(target=lambda: [server.handle_request() for _ in range(5) if not got], daemon=True)
    t.start()
    t.join(timeout=300)
    server.server_close()
    if got.get("state") != state or "code" not in got:
        raise DriveError(f"sign-in didn't finish: {got.get('error') or 'no answer within 5 minutes'}")
    tok = _post_form(TOKEN_URL, {
        "code": got["code"], "client_id": client["client_id"], "client_secret": client["client_secret"],
        "redirect_uri": redirect, "grant_type": "authorization_code", "code_verifier": verifier,
    })
    if not tok.get("refresh_token"):
        raise DriveError("Google gave no refresh token; run drive-login again")
    _write(d / TOKEN, {"refresh_token": tok["refresh_token"], "scope": tok.get("scope", SCOPE)})
    _access.update(token=tok.get("access_token", ""), until=time.time() + float(tok.get("expires_in", 0)) - 60)
    return f"signed in: the watcher now uploads library.json to Drive itself ({d / TOKEN} stays on this PC)"


def logout() -> str:
    for name in (TOKEN, STATE):
        (app_dir() / name).unlink(missing_ok=True)
    return "signed out: library.json goes through Google Drive for Desktop again"


# ---- using Drive ----

_access: dict = {"token": "", "until": 0.0}


def _token() -> str:
    if _access["token"] and time.time() < _access["until"]:
        return _access["token"]
    client, saved = _client(), _read(app_dir() / TOKEN)
    if not client or not saved.get("refresh_token"):
        raise DriveError("not signed in (run lento-library drive-login)")
    try:
        tok = _post_form(TOKEN_URL, {"client_id": client["client_id"], "client_secret": client["client_secret"],
                                     "refresh_token": saved["refresh_token"], "grant_type": "refresh_token"})
    except DriveError as e:
        if "invalid_grant" in str(e):  # revoked, or expired (a Cloud project left in "Testing" ends them after 7 days)
            raise DriveError("the PC's Google sign-in has expired; run lento-library drive-login again") from e
        raise
    if not tok.get("access_token"):
        raise DriveError("Google refused the saved sign-in; run lento-library drive-login again")
    _access.update(token=tok["access_token"], until=time.time() + float(tok.get("expires_in", 3600)) - 60)
    return _access["token"]


def _call(method: str, url: str, body: bytes | None = None, ctype: str | None = None) -> dict:
    headers = {"Authorization": f"Bearer {_token()}"}
    if ctype:
        headers["Content-Type"] = ctype
    req = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
            raw = res.read()
            return json.loads(raw.decode()) if raw else {}
    except urllib.error.HTTPError as e:
        if e.code == 401:
            _access.update(token="", until=0.0)  # expired early: the next call signs in again
        raise DriveError(f"Drive answered {e.code}: {e.read().decode(errors='replace')[:300]}") from e
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise DriveError(f"couldn't reach Drive: {e}") from e


def _exists(file_id: str) -> bool:
    try:
        f = _call("GET", f"{FILES_URL}/{file_id}?fields=id,trashed")
    except DriveError as e:
        if " 404" in str(e) or "answered 404" in str(e):
            return False
        raise
    return not f.get("trashed")


def _multipart(meta: dict, data: bytes) -> tuple[bytes, str]:
    boundary = "lento-" + uuid.uuid4().hex
    body = (f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{json.dumps(meta)}\r\n"
            f"--{boundary}\r\nContent-Type: application/json\r\n\r\n").encode() + data + f"\r\n--{boundary}--\r\n".encode()
    return body, f"multipart/related; boundary={boundary}"


def upload(data: bytes, name: str = FILE_NAME, state_name: str = STATE) -> dict:
    """Puts `data` in the live file `name` on Drive (making its folder and file the first time) and checks Drive's
    checksum against it, trying once more on a mismatch. Returns {"id", "md5", "modified", "seconds"}. Each live file
    keeps its Drive ids in its own `state_name`, as different processes upload them (drive_status.py)."""
    started = time.monotonic()
    state_path = app_dir() / state_name
    state = _read(state_path)
    if state_name != STATE and not state.get("folder_id"):  # share the folder library.json is in
        state["folder_id"] = _read(app_dir() / STATE).get("folder_id")
    folder = state.get("folder_id")
    if not folder or not _exists(folder):
        meta = {"name": FOLDER_NAME, "mimeType": "application/vnd.google-apps.folder",
                "description": "Made by Lento's PC watcher: the library index the app reads. Safe to leave alone."}
        folder = _call("POST", f"{FILES_URL}?fields=id", json.dumps(meta).encode(), "application/json")["id"]
        state = {"folder_id": folder}
        _write(state_path, state)
    want = hashlib.md5(data).hexdigest()  # Drive's checksum, not for security
    fields = "id,md5Checksum,modifiedTime"
    got: dict = {}
    for _ in range(2):
        file_id = state.get("file_id")
        if file_id:
            body, ctype = _multipart({}, data)
            try:
                got = _call("PATCH", f"{UPLOAD_URL}/{file_id}?uploadType=multipart&fields={fields}", body, ctype)
            except DriveError as e:
                if "answered 404" not in str(e):
                    raise
                file_id = None  # deleted in Drive: make it again
        if not file_id:
            body, ctype = _multipart({"name": name, "parents": [folder], "mimeType": "application/json"}, data)
            got = _call("POST", f"{UPLOAD_URL}?uploadType=multipart&fields={fields}", body, ctype)
            state["file_id"] = got.get("id")
            _write(state_path, state)
        if got.get("md5Checksum") == want:
            return {"id": got["id"], "md5": want, "modified": got.get("modifiedTime", ""),
                    "seconds": time.monotonic() - started}
    raise DriveError(f"Drive's copy doesn't match the PC's (checksum {got.get('md5Checksum')} instead of {want})")


def write_pointer(requests_dir: Path, info: dict, pointer: str = POINTER, name: str = FILE_NAME) -> None:
    """requests/_live_index.json: which Drive file the app should also look at. Rewritten only when the file
    changes (a new id), so Drive for Desktop has nothing to upload on ordinary rebuilds."""
    path = requests_dir / pointer
    if _read(path).get("file_id") == info["id"]:
        return
    requests_dir.mkdir(parents=True, exist_ok=True)
    _write(path, {"format": "lento-live-index", "file_id": info["id"], "name": f"{FOLDER_NAME}/{name}"})


def main_login(args) -> int:
    try:
        if args.logout:
            print(logout())
        else:
            print(login(Path(args.client) if args.client else None, open_browser=not args.no_browser))
    except DriveError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    return 0

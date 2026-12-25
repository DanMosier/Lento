# Setting up the PC

The PC does two jobs the phone can't: it converts PDFs to MusicXML with homr (which needs an NVIDIA graphics card),
and it keeps the library's index, `library.json`, up to date. Both are done by the **watcher**, a small program that
starts when you sign in to Windows and runs quietly in the background, with an icon in the system tray.

You set this up once. After that, updates arrive by themselves (see [Updating](#updating)).

This guide assumes no programming experience. Every command goes into **PowerShell** (press Start, type
`PowerShell`, open it). Copy one block at a time and press Enter.

## What you need

| Thing | Why | Where to get it |
| --- | --- | --- |
| Windows 10 or 11 with an **NVIDIA graphics card** | homr reads music on the graphics card (GPU) | |
| **Google Drive for Desktop** | Shows your Drive library folder as a normal folder (usually `G:\My Drive\...`), so the PC can read and write it | https://www.google.com/drive/download/ |
| **Git** | Downloads Lento's code, and lets the watcher update itself | https://git-scm.com/download/win |
| **uv** | Installs Python and Lento's Python packages | https://docs.astral.sh/uv/ (or run `winget install astral-sh.uv`) |
| **Poetry** | Installs homr's own packages | `uv tool install poetry` |
| MuseScore 4 (optional) | For MuseScore files (`.mscz`) in the library, and the nicest-looking PDFs made from MusicXML (without it, Lento uses Verovio and Edge) | https://musescore.org/ |

After installing Git and uv, close PowerShell and open it again, so it finds them.

## Words used in this guide

- **Repository (repo):** the folder of Lento's code, copied from GitHub with `git clone`.
- **Virtual environment (venv):** a private copy of Python inside the repo folder (`.venv\`), holding exactly the
  packages Lento needs, so nothing else on the PC is affected. Lento's venv is made with `uv`, so it has no `pip.exe`:
  install packages with `uv pip install`, not `pip install`.
- **Library folder:** your score folder in Google Drive, as the PC sees it, for example
  `G:\My Drive\Lento Library`. Its layout is described in [library.md](library.md).

## 1. Download Lento and homr

Pick a folder for code. This guide uses `C:\Code`; any folder works, as long as Lento and homr sit side by side in it.

```powershell
mkdir C:\Code -Force
cd C:\Code
git clone https://github.com/DanMosier/Lento.git
git clone https://github.com/liebharc/homr.git
```

You now have `C:\Code\Lento` and `C:\Code\homr`.

## 2. Install homr (once, about 10 minutes)

homr gets its own environment because it needs different packages from Lento.

```powershell
cd C:\Code\homr
$env:POETRY_VIRTUALENVS_IN_PROJECT = 'true'
poetry env use (uv python find 3.12)
poetry install --only main --extras cuda
poetry run homr --gpu force --init
```

The last line downloads homr's models and checks that the graphics card works. No separate CUDA install is needed;
the `cuda` extra brings it.

## 3. Install Lento

```powershell
cd C:\Code\Lento
uv venv --python 3.12
uv pip install -e ".[dev]"
uv pip install winrt-runtime winrt-Windows.Foundation winrt-Windows.Foundation.Collections winrt-Windows.Globalization winrt-Windows.Graphics.Imaging winrt-Windows.Media.Ocr winrt-Windows.Storage.Streams
```

- `uv venv` makes the virtual environment in `.venv\`.
- `-e ".[dev]"` installs Lento from this folder in "editable" mode: when the code changes (for example after an
  update), the installed commands use the new code straight away.
- The `winrt` packages give the converter Windows' own text recognition, used to read instrument names on a score.

Check that it worked:

```powershell
.venv\Scripts\lento-library.exe --help
```

It should print the list of `lento-library` commands. (If homr is not beside Lento, set the `HOMR_PYTHON`
environment variable to homr's Python, or choose it in Lento_ConvertPDF's window.)

## 4. Point Lento at your library folder

Make sure Google Drive for Desktop is running and you can open your library folder in File Explorer. Then build the
first index (replace the path with your own library folder):

```powershell
cd "G:\My Drive\Lento Library"
C:\Code\Lento\.venv\Scripts\lento-library.exe build
```

`build` reads the folders and `catalog.csv` and writes `library.json`, the list of pieces the app shows. If your
folder isn't in the library layout yet, see [Filing an existing folder](library.md#filing-an-existing-folder) first.

## 5. Start the watcher

Still in the library folder:

```powershell
C:\Code\Lento\.venv\Scripts\lento-library.exe watch --install
```

This adds a small file to your Windows Startup folder, so the watcher starts hidden every time you sign in. To start
it now without signing out:

```powershell
Start-Process wscript.exe "`"$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup\Lento library watcher.vbs`""
```
 You should see a round icon with a note by the clock (Windows may hide it
under the **^** arrow):

| Icon | Meaning |
| --- | --- |
| Teal | Ready, waiting for work (hover: "last check 19:30:04", renewed every 10 seconds) |
| Amber | Converting (hover to see the piece, the page and the time left) |
| Grey | Waiting for Google Drive to start |

Right-click it to open the library folder, the log, or the app, or to quit the watcher.

**Is it really working?** While it waits for work the watcher checks in every 10 seconds. You can see it in three places:
the tray icon's hover text ("Ready, waiting for work (last check 19:30:04)"), a console window if you started it by hand
(one line that updates in place), and the app's **Settings > Your PC**, where a green line counts the seconds since
the last check. The log file itself only gets a "Ready" line when the watcher goes quiet and one an hour after that,
so it stays short.

**Four lanes.** The watcher runs its work in four separate programs side by side, so a conversion batch of hours
never holds anything else up, and if one of them stops the others carry on (the watcher starts it again by itself):

| Lane | What it does |
| --- | --- |
| Conversions | the PDF → MusicXML queue: homr and the other engines, Pause, Cancel, Prioritize, Watch live |
| Importing | filing new PDFs from `inbox/`, MuseScore files, Soundslice readings, looking new downloads up online |
| Editing data | Library Edit and Details, deletes and moves, tempo saves and Review fixes, Readable names, Start fresh; the only lane that writes `library.json` |
| Housekeeping | the slow jobs, at the lowest priority: grading scans, cleaned copies, finding PDFs to split, Batch import data, score headers, PDFs from MusicXML, learning from corrections |

Each line of the log says which lane wrote it (`[Conversions] 2 PDF(s) queued`), and Settings > Your PC shows a line
per lane. A delete or move of the one piece converting right now waits until that PDF is done; every other piece goes
ahead at once. Readable names and Start fresh ask the other lanes to stop after what they're doing, then run alone.
**Restart PC watcher** restarts the quick lanes at once and the conversions once the PDF converting now is done (press
it again to stop that PDF too). Updates from GitHub are picked up the same way, so a long batch no longer keeps
running old code. To run everything in one program as before, add `--single` to the watch command.

What each lane does, every 30 seconds (the diagram shows them as one loop):

```mermaid
flowchart TD
    Look["Look in requests/"] --> Any{"PDFs queued from the app?"}
    Any -- yes --> Conv["Run Lento_ConvertPDF (homr) on them"]
    Conv --> Save["Save each MusicXML beside its PDF, set failures aside"]
    Save --> Build["Rebuild library.json"]
    Any -- no --> Changed{"Files changed by hand?"}
    Changed -- yes --> Build
    Changed -- no --> Status
    Build --> Status["Write requests/_status.json for the app"]
    Status --> Idle{"Idle and 5 minutes since the last update check?"}
    Idle -- yes --> Update["Check GitHub for updates"]
    Idle -- no --> Wait["Wait 30 s"]
    Update --> Wait
    Wait --> Look
```

## 6. Connect the app

On each phone, tablet or PC browser, open the app, go to **Settings > Google Drive library**, paste the Drive link
of the library folder and press **Connect to Google Drive**. Details: [library.md, In the app](library.md#in-the-app).

To test the whole chain, open **Import** in the app, queue one PDF, and watch the tray icon turn amber.

## 7. Fast library updates (optional, once)

Without this step the app still gets every library update, through Google Drive for Desktop, which can fall far behind
on the big `library.json`. With it, the watcher uploads `library.json` to Drive itself, checks Drive's copy against
its own (a checksum), and the app shows a rebuild within about half a minute. Drive for Desktop then no longer syncs
`library.json` at all.

**a. Make a sign-in for the PC** (in the same Google Cloud project as the app's sign-in):

1. Open [console.cloud.google.com/apis/credentials](https://console.cloud.google.com/apis/credentials) and pick
   that project at the top.
2. **Create credentials > OAuth client ID**. Application type: **Desktop app**. Name: `Lento PC`. **Create**.
3. **Download JSON** and save it, for example as `Downloads\lento-pc-client.json`.
4. Under **OAuth consent screen** (Audience), if the publishing status says **Testing**, Google ends the PC's sign-in
   after 7 days. Press **Publish app** to keep it. It asks only for `drive.file`: access to the files it makes itself,
   nothing else in your Drive.

**b. Sign the PC in**, in PowerShell:

```powershell
C:\Code\Lento\.venv\Scripts\lento-library.exe drive-login --client "$env:USERPROFILE\Downloads\lento-pc-client.json"
```

Your browser opens Google's page. Choose your account and allow it. The PC keeps the sign-in in
`%LOCALAPPDATA%\Lento` (never in Drive). The watcher picks it up at its next rebuild; nothing needs restarting.
It makes a folder **Lento app data** in My Drive with its own `library.json`; leave it there. The app reads whichever
library file is newer.

Each rebuild then logs one line, such as
`library.json rebuilt: 1,432 pieces in 12.4 s, uploaded to Drive in 2.1 s, checksum matches`. If an upload fails
(offline, or the sign-in expired), that rebuild goes through Drive for Desktop as before and the line says why. To
undo it all: `lento-library drive-login --logout`.

**When the library is rebuilt:** right after a conversion batch and whenever score files change; during a long batch
after each finished piece (at most every 5 minutes); and at once when you press **Rebuild now** in the Library (it
waits for the new list and shows it) or **Rebuild library now** in Settings > Your PC. The watcher looks for that
request every 10 seconds, even while it converts.

## Updating

The installed watcher updates itself. Every five minutes while it is idle it asks GitHub whether anything new has been
merged. If so, it fast-forwards the repo to the new code (never merging or overwriting anything), reinstalls if the package list in `pyproject.toml`
changed, and restarts; the tray icon says so. It never overwrites your own changes: if you have edited files in the
repo folder, it leaves everything alone and writes the reason in the log.

To update by hand instead:

```powershell
cd C:\Code\Lento
git pull --ff-only
uv pip install -e ".[dev]"
```

then quit the watcher from its tray menu and start it again (step 5).

## When something goes wrong

The watcher's log is `Lento App Data\requests\_watch.log` in the library folder. It says what it did and why something failed.
Three ways to read it:

- **On your phone:** the app's Settings > Your PC shows its last 200 lines in a small box, newest at the bottom.
  Tap **Open log in Drive** for the whole file.
- **On the PC:** right-click the tray icon > Open log.
- **In any text editor:** open the file from the Drive folder.

How to read it:

- Every line starts with the date and time on your PC, for example
  `2026-12-02 06:52:40  done: 2 converted, 0 failed`. Lines written before timestamps were added have none.
- Read from the bottom up. When something fails, the lines just above say what the watcher was working on.
- In the app, lines about a problem are red (words like *failed*, *couldn't*, *error*). A Python error starts with
  `Traceback (most recent call last):` and its **last** line names the error, which is the part to search for or
  send to Claude.
- Once the log passes about 1 MB it starts afresh, and the previous one is kept as `_watch.old.log` beside it.

| Problem | What to do |
| --- | --- |
| Tray icon stays grey | Google Drive for Desktop isn't running or the library folder isn't there. Start Drive; the watcher continues by itself. |
| No tray icon at all | The watcher isn't running. Run step 5 again, including the line that starts it now. |
| The app says "Waiting for Google Drive" | The watcher is probably fine, but Google Drive for Desktop on the PC hasn't uploaded its newest `_status.json` yet (it can fall hours behind while the watcher is busy). Once the PC is signed in with `lento-library drive-login`, the watcher sends its status straight to Drive and this shouldn't happen. Click the Drive icon by the clock to see if it's still syncing; quitting and reopening Drive gets a stuck upload going. **Settings → Your PC → Restart PC watcher** asks a running watcher to start afresh and report in. |
| The app says the PC is offline | No word for 45 minutes: the PC is off, asleep, or the watcher stopped. Start it again with the `Start-Process` line in step 5. The app decides from the heartbeat in `_status.json`, renewed every 10 seconds while idle and during a conversion. |
| The log says "the PC's Google sign-in has expired" | Run step 7b again. Until then library updates go through Google Drive for Desktop (slower, but nothing is lost). If it happens every week, publish the app on the OAuth consent screen (step 7a.4). |
| The log says "The last run crashed inside native code" | The watcher died inside a library written in C (PDF drawing, the tray icon, onnx), where Python can't log an error. The lines under it say exactly where; send them to Claude. The full report is in `%LOCALAPPDATA%\Lento\watch-crash.old.log`. |
| Restart PC watcher seems to do nothing | The watcher looks for it every 10 seconds. Idle, it restarts at once; while converting, it finishes the PDF it is on, stops the batch there (the rest stay queued) and restarts. The log says "restart asked from the app" when it sees the request. If nothing appears, the watcher isn't running: start it with the `Start-Process` line in step 5. |
| The log says "the last run ended unexpectedly" | The watcher was stopped from outside without a chance to log anything: Windows restarted or shut down (often for an update), you signed out, or it was ended in Task Manager. The line says when it was last heard from and what it was doing. A homr crash doesn't do this: homr runs as a separate program, so its file just fails and the watcher carries on. Anything it was converting is still queued and runs again. |
| A PDF shows "last try failed" | homr couldn't read it. The reason is in the app, the log and `requests\failed__<name>.json`. Queue it again to retry once. |
| `homr` says CUDA or the GPU is missing | Update the NVIDIA driver, then run `poetry run homr --gpu force --init` in the homr folder again. |
| The log says an update was skipped | The repo folder has local changes. Run `git status` in it; undo or commit them. |
| `pip` is not recognised | Use `uv pip install ...` (the venv has no pip). |
| After moving the repo folder, nothing starts | A venv can't be moved. Delete `.venv`, repeat step 3, then step 5. |

More on the watcher (MuseScore files, page progress, removing items from the queue): [library.md](library.md).

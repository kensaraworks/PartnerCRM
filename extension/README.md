# Partner CRM Recorder (Chrome extension)

Records a **Google Meet**, **Microsoft Teams (web)** or **Zoom (web client)** call from your browser with one click (no bot joins, no screen picker), transcribes it **on this computer** with Whisper, and opens it in Partner CRM's **Log meeting** form, organised.

## Install (once per computer)
1. In PowerShell, in your copy of the PartnerCRM project:
   ```powershell
   cd extension
   node build.js
   ```
   This downloads Whisper's runtime into `extension/vendor/` (about 24 MB).
2. In Chrome (or Edge) open `chrome://extensions`, switch on **Developer mode** (top right), click **Load unpacked** and choose the `extension` folder.
3. Pin it: puzzle-piece icon → pin **Partner CRM Recorder**.
4. Click the icon → **Allow microphone** → **Allow**. This is needed once so your own voice is included.

## Use
1. Join the call in Chrome: Google Meet, Teams at teams.microsoft.com (or teams.live.com), or Zoom via **Join from your browser**. Tell the others you're taking AI notes.
2. On the meeting tab (or any tab whose sound you want transcribed: the button is always there), click the extension icon → **● Record this meeting**. The icon shows **REC**; you hear the call as normal (headphones are fine).
3. Click the icon any time to see the timer and the latest transcript; **Stop & log** when done.
4. The CRM opens (or comes to the front) with **Log meeting** filled in from the transcript, linked to the Schedule entry with the same Meet or Zoom link (Teams: the meeting nearest in time). Check it and **Save**.

The first recording downloads the Whisper model once (about 75 MB, from Hugging Face). Audio is never uploaded or stored; only the transcript text goes to the CRM.

## Not covered
The **Teams and Zoom desktop apps** aren't browser tabs, so no extension can hear them: use **● Record** inside the CRM for those (SETUP.md section 6).

## Update
After `git pull`: `node build.js` (needed when the runtime changed, e.g. for 1.4.0), then press **Reload** on the extension in `chrome://extensions`.

## Where it runs
Whisper runs on your own computer, inside the extension's hidden page. If the computer has a graphics chip Chrome can use (WebGPU, most laptops from the last few years), it runs there: several times faster than the processor. Otherwise it runs on the processor (WebAssembly, one core), which can fall behind a long call; the popup shows how many pieces are still waiting. Nothing runs on Vercel or any server.

The first recording on the graphics chip downloads a version of Whisper suited to it (about 130 MB, once); the processor version is about 75 MB.

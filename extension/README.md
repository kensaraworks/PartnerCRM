# Partner CRM Recorder (Chrome extension)

Records a **Google Meet** call from your browser with one click (no bot joins, no screen picker), transcribes it **on this computer** with Whisper, and opens it in Partner CRM's **Log meeting** form, organised.

## Install (once per computer)
1. In PowerShell, in your copy of the PartnerCRM project:
   ```powershell
   cd extension
   node build.js
   ```
   This downloads Whisper's runtime into `extension/vendor/` (about 14 MB).
2. In Chrome (or Edge) open `chrome://extensions`, switch on **Developer mode** (top right), click **Load unpacked** and choose the `extension` folder.
3. Pin it: puzzle-piece icon → pin **Partner CRM Recorder**.
4. Click the icon → **Allow microphone** → **Allow**. This is needed once so your own voice is included.

## Use
1. Join the Meet call. Tell the others you're taking AI notes.
2. On the Meet tab, click the extension icon → **● Record this meeting**. The icon shows **REC**; you hear the call as normal (headphones are fine).
3. Click the icon any time to see the timer and the latest transcript; **Stop & log** when done.
4. The CRM opens (or comes to the front) with **Log meeting** filled in from the transcript, linked to the Schedule entry with the same Meet link. Check it and **Save**.

The first recording downloads the Whisper model once (about 75 MB, from Hugging Face). Audio is never uploaded or stored; only the transcript text goes to the CRM.

## Update
After `git pull`: `node build.js` (only if the build changed), then press **Reload** on the extension in `chrome://extensions`.

## Where it runs
Whisper runs on your computer's processor, inside the extension's hidden page (WebAssembly, one CPU core). A 30-second piece takes roughly 10–15 seconds on a typical laptop, so it keeps up with the call. Nothing runs on Vercel or any server.
